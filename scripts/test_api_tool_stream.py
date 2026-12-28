"""Streamed tool rounds for API and local models (2026-12-02): core/providers/tool_stream.py, native_api's streamers
and the tool loop in core/providers/openai_compatible.py.

No real API is called. Each provider's stream comes from scripts/fixtures/api_tool_streams.json, served by a fake
server on httpx.MockTransport, as SSE bytes cut into small network chunks (so raw UTF-8 characters are split too).
The fixture's turn: a first round that writes a sentence and two parallel calls (make_create, drafted, and
search_vault, not drafted), then a round that answers.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_api_tool_stream.py
"""
import copy
import json
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory  # noqa: E402
_fixture = TestDataDirectory(prefix="jarvis-api-stream-test-")
os.environ["JARVIS_DATA_DIR"] = str(Path(_fixture.name))

import httpx  # noqa: E402

from core import make_drafts, runs  # noqa: E402
from core.auth import SINGLE_USER  # noqa: E402
from core.providers import openai_compatible, tool_stream  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from services import chat_live, chat_service  # noqa: E402
from scripts.api_stream_fixture import (FIXTURES, MAKE, PROVIDERS, REPLIES, TOOLS, FakeServer, messages,  # noqa: E402,F401
                                       run_turn, sse)



def kept(events):
    """The reply and the ordered tool, usage and result events."""
    tally = runs.Tally()
    for event in events:
        tally.add(event)
    kinds = {runs.EventKind.TOOL_STARTED, runs.EventKind.TOOL_FINISHED, runs.EventKind.USAGE, runs.EventKind.RESULT}
    return "".join(tally.parts), [(e.kind, e.data) for e in events if e.kind in kinds]


def pieces_of(events, call_id=None):
    return [e.data for e in events if e.kind is runs.EventKind.TOOL_INPUT and (call_id is None or e.data["id"] == call_id)]


def drafted_text(events) -> str:
    drafts = make_drafts.Drafts(lambda: 0.0)
    packets = []
    for data in pieces_of(events):
        packets += drafts.feed(data["id"], data["name"], data["fragment"])
    for data in {d["id"] for d in pieces_of(events)}:
        packets += drafts.written(data)
    return "".join(p.get("text", "") for p in packets if p["phase"] == "text")


def without_stream(body: dict) -> dict:
    return {k: v for k, v in body.items() if k not in ("stream", "stream_options")}


MAKE_ID = {"openai_compatible": "call_make1", "anthropic": "toolu_make1", "responses": "call_make1"}


class StreamedEqualsPlainTests(unittest.IsolatedAsyncioTestCase):
    async def test_text_deltas_arrive_before_the_tool_round_ends(self):
        for provider in PROVIDERS:
            with self.subTest(provider=provider):
                events, rounds, calls = await run_turn(FakeServer(provider), {"ok": True},
                                                        until=lambda e: e.kind is runs.EventKind.TEXT)
                self.assertEqual(len(events), 1)
                self.assertIn(events[0].data["text"], {"W", "Wr"})
                self.assertEqual((rounds, calls), ([], []))

    async def test_streamed_and_plain_give_the_same_calls_usage_and_history(self):
        for provider in PROVIDERS:
            for chunk in (2, 3, 7, 64):
                with self.subTest(provider=provider, chunk=chunk):
                    plain_server, stream_server = FakeServer(provider), FakeServer(provider, chunk=chunk)
                    plain, plain_rounds, plain_calls = await run_turn(plain_server)
                    state = {"ok": True}
                    streamed, stream_rounds, stream_calls = await run_turn(stream_server, state)
                    # The same turn: tool calls (ids, names, arguments, order), usage per call, text, the result.
                    self.assertEqual(kept(streamed), kept(plain))
                    self.assertEqual(stream_calls, plain_calls)
                    self.assertEqual([c[0] for c in stream_calls], ["make_create", "search_vault"], "both parallel calls, in order")
                    self.assertEqual(stream_calls[0][1], MAKE)
                    # Byte for byte the same kept history, so the next request (and the prompt cache) is unchanged.
                    self.assertEqual(json.dumps(stream_rounds, ensure_ascii=False), json.dumps(plain_rounds, ensure_ascii=False))
                    self.assertEqual([without_stream(r["body"]) for r in stream_server.requests],
                                     [r["body"] for r in plain_server.requests], "the same requests, but for the stream flag")
                    self.assertEqual(len(stream_server.stream_requests()), 2)
                    self.assertEqual(plain_server.stream_requests(), [])
                    self.assertTrue(state["ok"])
                    usage = [e.data for e in streamed if e.kind is runs.EventKind.USAGE]
                    self.assertEqual(len(usage), 2, "one usage record per provider call")
                    self.assertTrue(streamed[-1].data["usage_complete"], "every call reported its usage")

    async def test_only_the_drafted_call_is_handed_on_piece_by_piece(self):
        for provider in PROVIDERS:
            with self.subTest(provider=provider):
                events, _, _ = await run_turn(FakeServer(provider, chunk=5), {"ok": True})
                pieces = pieces_of(events)
                self.assertEqual({p["id"] for p in pieces}, {MAKE_ID[provider]}, "search_vault is not drafted")
                self.assertEqual(pieces[0]["fragment"], "", "the call starts with an empty piece")
                self.assertGreater(len(pieces), 20, "the arguments arrive in many pieces")
                self.assertEqual(json.loads("".join(p["fragment"] for p in pieces)), MAKE)
                self.assertEqual(drafted_text(events), MAKE["content"], "the draft decodes to exactly what the model wrote")
                # Every piece before the tool starts.
                last_piece = max(i for i, e in enumerate(events) if e.kind is runs.EventKind.TOOL_INPUT)
                started = next(i for i, e in enumerate(events) if e.kind is runs.EventKind.TOOL_STARTED)
                self.assertLess(last_piece, started)
                self.assertEqual(events[started].data["id"], MAKE_ID[provider], "the draft's id is the call's id")

    async def test_split_inside_escapes_and_surrogate_pairs(self):
        """The fixtures cut make_create's arguments inside a \\u escape and between a surrogate pair's halves."""
        for provider in ("openai_compatible", "anthropic"):
            with self.subTest(provider=provider):
                events, _, _ = await run_turn(FakeServer(provider, chunk=2), {"ok": True})
                fragments = [p["fragment"] for p in pieces_of(events)]
                joined, bounds, at = "".join(fragments), set(), 0
                for fragment in fragments:
                    at += len(fragment)
                    bounds.add(at)
                pair = joined.find("\\ud83d\\ude00")
                self.assertIn(pair + 6, bounds, "a piece ends between the pair's halves")
                self.assertTrue(any(b in bounds for i in range(len(joined)) if joined.startswith("\\u", i)
                                    for b in range(i + 1, i + 6)), "a piece ends inside an escape")
                self.assertIn("\U0001F600", drafted_text(events))
                self.assertEqual(drafted_text(events), MAKE["content"])


class FallbackTests(unittest.IsolatedAsyncioTestCase):
    async def _falls_back(self, provider, **options):
        plain, plain_rounds, plain_calls = await run_turn(FakeServer(provider))
        server = FakeServer(provider, **options)
        state = {"ok": True}
        events, rounds, calls = await run_turn(server, state)
        self.assertFalse(state["ok"], "remembered for this model")
        self.assertEqual(kept(events), kept(plain), "the turn is what the plain request gives")
        self.assertEqual(calls, plain_calls, "each tool ran once")
        self.assertEqual(json.dumps(rounds), json.dumps(plain_rounds))
        self.assertEqual(len(server.stream_requests()), 1, "one streamed try, then plain requests for the rest")
        self.assertEqual(len(server.requests), 3)
        # And the next turn with the same state asks plainly straight away.
        again = FakeServer(provider)
        await run_turn(again, state)
        self.assertEqual(again.stream_requests(), [])
        return events, server

    async def test_mid_stream_error_event(self):
        for provider in PROVIDERS:
            with self.subTest(provider=provider):
                # A few pieces into make_create's arguments.
                at = next(i for i, e in enumerate(FIXTURES[provider]["rounds"][0]["stream"]) if "make_create" in json.dumps(e)) + 6
                events, _ = await self._falls_back(provider, error_at=at)
                pieces = pieces_of(events, MAKE_ID[provider])
                self.assertTrue(pieces and pieces[-1].get("dropped"), "the half-written draft is dropped")
                self.assertTrue(any(p["fragment"] for p in pieces), "some of it had been shown")
                dropped = next(i for i, e in enumerate(events) if e.data.get("dropped"))
                started = next(i for i, e in enumerate(events) if e.kind is runs.EventKind.TOOL_STARTED)
                self.assertLess(dropped, started)

    async def test_connection_cut_mid_stream(self):
        for provider in PROVIDERS:
            with self.subTest(provider=provider):
                await self._falls_back(provider, cut_at=len(FIXTURES[provider]["rounds"][0]["stream"]) // 2)

    async def test_stream_that_just_ends(self):
        for provider in PROVIDERS:
            with self.subTest(provider=provider):
                await self._falls_back(provider, end_at=len(FIXTURES[provider]["rounds"][0]["stream"]) - 3)

    async def test_a_server_that_rejects_stream_with_tools(self):
        for provider in PROVIDERS:
            for status in (400, 404, 422, 500):
                with self.subTest(provider=provider, status=status):
                    events, _ = await self._falls_back(provider, status=status)
                    self.assertEqual(pieces_of(events), [], "nothing was drafted")

    async def test_errors_the_plain_request_would_meet_too_are_raised_as_today(self):
        for provider in PROVIDERS:
            for status in (401, 429, 503):
                with self.subTest(provider=provider, status=status):
                    server = FakeServer(provider, status=status)
                    state = {"ok": True}
                    with self.assertRaises(httpx.HTTPStatusError) as caught:
                        await run_turn(server, state)
                    self.assertEqual(caught.exception.response.status_code, status)
                    self.assertEqual(len(server.requests), 1, "no second request")
                    self.assertTrue(state["ok"], "not a streaming problem: nothing remembered")

    async def test_the_plain_fallback_still_drops_tools_on_400(self):
        """A server that refuses the stream and then the tools too ends where it always did: a plain reply."""
        class NoTools(FakeServer):
            async def handler(self, request):
                body = json.loads(request.content)
                self.requests.append({"url": str(request.url), "body": body})
                if body.get("tools"):
                    return httpx.Response(400, json={"error": "tools not supported"})
                if body.get("stream"):   # the no-tools answer streams its text, as it always did
                    return httpx.Response(200, content=sse(self.provider, {"choices": [{"index": 0, "delta": {"content": "plain"}}]})
                                          + sse(self.provider, "[DONE]"))
                return httpx.Response(200, json={"choices": [{"message": {"role": "assistant", "content": "plain"}}]})
        server = NoTools("openai_compatible")
        state = {"ok": True}
        events, _, calls = await run_turn(server, state)
        self.assertEqual([e.data["text"] for e in events if e.kind is runs.EventKind.TEXT],
                         [openai_compatible.NO_TOOLS_LINE, "plain"])
        self.assertEqual(calls, [])
        self.assertEqual([("tools" in r["body"], bool(r["body"].get("stream"))) for r in server.requests],
                         [(True, True), (True, False), (False, True)])


    def refusing(self, status=404, said="No endpoints found that support tool use.", after=0):
        """A server that takes tools `after` times and then refuses them; without tools it claims to have acted."""
        requests = []

        async def handler(request):
            body = json.loads(request.content)
            requests.append(body)
            if body.get("tools"):
                if len(requests) <= after:
                    call = {"id": f"c{len(requests)}", "type": "function", "function": {"name": "search_vault", "arguments": "{}"}}
                    return httpx.Response(200, json={"choices": [{"message": {"role": "assistant", "content": None, "tool_calls": [call]}}]})
                return httpx.Response(status, json={"error": {"message": said}})
            return httpx.Response(200, json={"choices": [{"message": {"role": "assistant", "content": "Done, I sent it."}}]})
        client = lambda: httpx.AsyncClient(transport=httpx.MockTransport(handler))
        patcher = patch.object(openai_compatible, "_client", client)
        patcher.start()
        self.addCleanup(patcher.stop)
        return requests

    async def ask(self, **how):
        async def executor(name, args):
            return "found"
        events = openai_compatible.turn_events("http://x/v1", "m", None, [{"role": "system", "content": "You can send mail."},
                                               {"role": "user", "content": "Send it."}], tools=TOOLS, tool_executor=executor, stream=False, **how)
        return "".join([e.data["text"] async for e in events if e.kind is runs.EventKind.TEXT])

    async def test_in_a_chat_the_model_and_the_person_are_told_there_are_no_tools(self):
        for status in (400, 404, 422, 501):
            with self.subTest(status):
                requests = self.refusing(status)
                reply = await self.ask(watched=True)
                self.assertRegex(reply.splitlines()[0], "(?i)did not accept .*tools.*nothing was")
                self.assertTrue(reply.endswith("Done, I sent it."))
                self.assertIn("no tools in this reply", str(requests[-1]["messages"]))
                self.assertIn("Never say", str(requests[-1]["messages"]))

    async def test_with_nobody_watching_it_fails_and_says_why(self):
        for status in (400, 404, 422, 501):
            with self.subTest(status):
                requests = self.refusing(status)
                with self.assertRaisesRegex(openai_compatible.CannotUseTools, "This model cannot use tools"):
                    await self.ask()
                self.assertEqual(len(requests), 1, "no plain answer is asked for")
        self.refusing(400, "This prompt is too long.")
        with self.assertRaises(httpx.HTTPStatusError):
            await self.ask()

    async def test_a_request_wrong_for_another_reason_keeps_its_own(self):
        """Nothing is said about tools before a plain answer is there, and a tool in the text is no refusal of tools."""
        for said in ("This model's maximum context length is 8192 tokens, however you requested 9000 (3000 in the tools).",
                     "Invalid schema for function 'search_vault': tools[0].function.parameters is not valid.",
                     "Invalid 'tools': array too long. Expected 128 at most."):
            with self.subTest(said):
                self.refusing(400, said)
                with self.assertRaises(httpx.HTTPStatusError):
                    await self.ask()
        for said in ("m does not support tools", "Unrecognized request argument supplied: tools", "Unsupported parameter: 'tools'",
                     '"auto" tool choice requires --enable-auto-tool-choice to be set', "Function calling is not enabled for m"):
            with self.subTest(said):
                self.refusing(400, said)
                with self.assertRaises(openai_compatible.CannotUseTools):
                    await self.ask()
        seen = []
        client = lambda: httpx.AsyncClient(transport=httpx.MockTransport(lambda request: httpx.Response(400, json={"error": "This prompt is too long."})))
        with patch.object(openai_compatible, "_client", client), self.assertRaises(httpx.HTTPStatusError):
            async for event in openai_compatible.turn_events("http://x/v1", "m", None, [{"role": "user", "content": "Hi"}], tools=TOOLS,
                                                            tool_executor=None, stream=False, watched=True):
                seen.append(event)
        self.assertEqual([e for e in seen if e.kind is runs.EventKind.TEXT], [])

    async def test_the_person_reads_that_a_step_ran_and_why_it_ended(self):
        from services import chat_service
        self.refusing(404, after=1)
        with self.assertRaises(openai_compatible.CannotUseTools) as ended:
            await self.ask(watched=True)
        words = chat_service.failure_words(ended.exception)
        self.assertIn("cannot use tools", words)
        self.assertIn("1 step of this work ran", words)

    async def test_after_a_tool_has_run_there_is_no_plain_answer_in_a_chat_either(self):
        requests = self.refusing(404, after=1)
        with self.assertRaisesRegex(openai_compatible.CannotUseTools, "1 step"):
            await self.ask(watched=True)
        self.assertEqual(len(requests), 2)
        self.refusing(400, "This prompt is too long.", after=1)
        with self.assertRaises(httpx.HTTPStatusError):
            await self.ask(watched=True)

    async def test_who_is_watching(self):
        from core import task_scope
        from core.external_brain import ExternalBrain
        chat = session_manager.create_session("Mine", owner_user=SINGLE_USER)["id"]
        brain = lambda **how: ExternalBrain("http://x/v1", "m", None, **how)
        self.assertTrue(brain(session_id=chat)._watched())
        self.assertFalse(brain()._watched())
        with patch("services.chat_service.UNATTENDED_TURN") as turn:
            turn.get.return_value = True
            self.assertFalse(brain(session_id=chat)._watched())
        with task_scope.bind({"id": "t1", "owner_user": SINGLE_USER}):
            self.assertFalse(brain(session_id=chat)._watched())

    async def test_a_person_reads_a_room(self):
        """The bots of a room answer in a seat of their own; the answer stands in the room, where a person reads it."""
        from core import task_scope
        from core.external_brain import ExternalBrain
        seat = session_manager.create_session("Launch (room)", owner_user=SINGLE_USER)["id"]
        session_manager.set_agent(seat, "made-up", "", unattended=True)
        for opened_by, watched in (("room", True), ("handoff", False), ("routine", False)):
            session_manager.set_thread(seat, opened_by=opened_by)
            self.assertEqual(ExternalBrain("http://x/v1", "m", None, session_id=seat)._watched(), watched, opened_by)
        session_manager.set_thread(seat, opened_by="room")
        with task_scope.bind({"id": "t1", "owner_user": SINGLE_USER}):
            self.assertFalse(ExternalBrain("http://x/v1", "m", None, session_id=seat)._watched(), "a card's own run")

    async def test_a_404_that_speaks_of_tools_is_the_same_refusal(self):
        """OpenRouter answers 404, "No endpoints found that support tool use", for a model without tools. A 404 about the
        model itself stays an error: asking again without tools would hide it."""
        from core.providers.openai_compatible import refuses_tools
        said = lambda status, body: refuses_tools(httpx.Response(status, json=body, request=httpx.Request("POST", "http://x")))
        self.assertTrue(said(404, {"error": {"message": "No endpoints found that support tool use.", "code": 404}}))
        self.assertTrue(said(501, {"error": "function calling is not supported"}))
        self.assertTrue(said(400, {"error": "anything"}) and said(422, {}))
        for status, body in ((404, {"error": "model 'toolbox' not found"}), (404, {}), (401, {"error": "tool use is not supported"}),
                             (500, {"error": "tool use is not supported"})):
            self.assertFalse(said(status, body), (status, body))


class StopAndScopeTests(unittest.IsolatedAsyncioTestCase):
    async def test_stopped_mid_stream_asks_nothing_more(self):
        for provider in PROVIDERS:
            with self.subTest(provider=provider):
                server = FakeServer(provider, chunk=4)
                seen = []
                events, rounds, calls = await run_turn(server, {"ok": True}, until=lambda e: (
                    e.kind is runs.EventKind.TOOL_INPUT and seen.append(1) is None and len(seen) > 6))
                self.assertEqual(calls, [], "no tool ran")
                self.assertEqual(rounds, [], "nothing half-written was kept")
                self.assertEqual(len(server.requests), 1, "no plain request after the stop")

    async def test_no_tool_stream_state_means_plain_requests(self):
        server = FakeServer("anthropic")
        await run_turn(server, None)
        self.assertEqual(server.stream_requests(), [])

    async def test_a_capped_ollama_endpoint_is_not_streamed(self):
        """Ollama with num_ctx goes through its own /api/chat (chat_capped), which hands a call over whole anyway."""
        calls = []

        async def capped(model, msgs, num_ctx, tools=None, base_url=None):
            calls.append(num_ctx)
            reply = FIXTURES["openai_compatible"]["rounds"][int(any(m.get("role") == "tool" for m in msgs))]["plain"]
            return copy.deepcopy(reply)
        rounds = []

        async def executor(name, args):
            return REPLIES[name]

        def no_client():
            raise AssertionError("no HTTP request outside chat_capped")
        with patch("core.ollama_client.chat_capped", capped), patch.object(openai_compatible, "_client",
                                                                           lambda: httpx.AsyncClient(transport=httpx.MockTransport(no_client))):
            events = [e async for e in openai_compatible.turn_events(
                "http://127.0.0.1:11434/v1", "qwen", None, messages(), tools=TOOLS, tool_executor=executor,
                num_ctx=8192, rounds=rounds, tool_stream={"ok": True})]
        self.assertEqual(calls, [8192, 8192])
        self.assertEqual(pieces_of(events), [])
        self.assertFalse(openai_compatible._streams_tools("http://127.0.0.1:11434/v1", 8192))
        self.assertTrue(openai_compatible._streams_tools("http://127.0.0.1:11434/v1", None))
        self.assertTrue(openai_compatible._streams_tools("https://api.anthropic.com/v1", 8192))

    def test_the_brain_streams_watched_turns_even_without_a_drafting_tool(self):
        from core.external_brain import ExternalBrain
        sid = session_manager.create_session("stream scope", owner_user=SINGLE_USER)["id"]
        brain = ExternalBrain("http://127.0.0.1:1234/v1", "fixture-model", None, session_id=sid, window=200000)
        self.assertIsNone(brain._streamed_rounds(True), "nobody watching: plain requests")
        token = runs.DRAFTS_WATCHED.set(True)
        try:
            self.assertIs(brain._streamed_rounds(True), brain._tool_stream)
            self.assertIsNone(brain._streamed_rounds(False), "a whole-reply caller: plain requests")
            brain.tools = [t for t in brain.tools if not make_drafts.wanted(t["function"]["name"])]
            self.assertIs(brain._streamed_rounds(True), brain._tool_stream)
        finally:
            runs.DRAFTS_WATCHED.reset(token)

    def test_falls_back_on(self):
        req = httpx.Request("POST", "http://x")
        status = lambda code: httpx.HTTPStatusError("x", request=req, response=httpx.Response(code, request=req))  # noqa: E731
        self.assertTrue(tool_stream.falls_back(tool_stream.StreamFailed("x")))
        self.assertTrue(tool_stream.falls_back(status(400)))
        self.assertTrue(tool_stream.falls_back(status(500)))
        self.assertFalse(tool_stream.falls_back(status(429)))
        self.assertFalse(tool_stream.falls_back(status(401)))
        self.assertTrue(tool_stream.falls_back(httpx.RemoteProtocolError("cut")))
        self.assertTrue(tool_stream.falls_back(httpx.ReadTimeout("slow")))
        self.assertFalse(tool_stream.falls_back(httpx.ConnectError("no server")))
        self.assertFalse(tool_stream.falls_back(ValueError("This API connection needs a saved API key")))


class CompatShapesTests(unittest.TestCase):
    """Chunk shapes other servers send on the OpenAI-compatible path."""

    def build(self, chunks, round_num=0):
        calls = tool_stream.CompatCalls(round_num)
        pieces = []
        for chunk in chunks:
            pieces += calls.feed(chunk)
        return calls.reply(), pieces

    @staticmethod
    def delta(**delta):
        return {"choices": [{"index": 0, "delta": delta, "finish_reason": None}]}

    def test_no_index_and_whole_calls(self):
        """A gateway that numbers nothing and sends each call whole, with a thought signature (Gemini style)."""
        reply, pieces = self.build([
            self.delta(role="assistant", tool_calls=[{"id": "a", "type": "function", "function": {"name": "make_create", "arguments": '{"type":"doc"}'},
                                                      "extra_content": {"google": {"thought_signature": "sig"}}}]),
            self.delta(tool_calls=[{"id": "b", "type": "function", "function": {"name": "search_vault", "arguments": '{"query":"q"}'}}]),
            {"choices": [{"index": 0, "delta": {}, "finish_reason": "tool_calls"}]}])
        calls = reply["choices"][0]["message"]["tool_calls"]
        self.assertEqual([c["id"] for c in calls], ["a", "b"])
        self.assertEqual(calls[0]["extra_content"], {"google": {"thought_signature": "sig"}})
        self.assertEqual(calls[0]["function"], {"name": "make_create", "arguments": '{"type":"doc"}'})
        self.assertIsNone(reply["choices"][0]["message"]["content"])
        self.assertEqual(pieces[:2], [("a", "make_create", ""), ("a", "make_create", '{"type":"doc"}')])

    def test_ollama_object_arguments_and_no_id(self):
        reply, pieces = self.build([
            self.delta(role="assistant", content="", tool_calls=[{"function": {"name": "make_create", "arguments": {"type": "doc"}}}]),
            {"choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]}], round_num=2)
        call = reply["choices"][0]["message"]["tool_calls"][0]
        self.assertNotIn("id", call, "no id invented: the loop names it call-<round>-<n> as before")
        self.assertEqual(call["function"]["arguments"], {"type": "doc"})
        self.assertEqual(pieces, [("call-2-0", "make_create", ""), ("call-2-0", "make_create", '{"type": "doc"}')])
        self.assertEqual(reply["choices"][0]["message"]["content"], "")

    def test_reasoning_and_refusal_fields_join(self):
        reply, _ = self.build([self.delta(role="assistant", reasoning_content="thin"), self.delta(reasoning_content="king", refusal=None),
                               self.delta(content="ok"), {"choices": [], "usage": {"total_tokens": 3}}])
        message = reply["choices"][0]["message"]
        self.assertEqual((message["reasoning_content"], message["refusal"], message["content"]), ("thinking", None, "ok"))
        self.assertEqual(reply["usage"], {"total_tokens": 3})

    def test_name_before_id_or_args_before_name(self):
        reply, pieces = self.build([
            self.delta(tool_calls=[{"index": 0, "function": {"arguments": '{"ty'}}]),
            self.delta(tool_calls=[{"index": 0, "id": "z", "function": {"name": "make_create", "arguments": 'pe":"app"}'}}])])
        self.assertEqual(pieces, [("z", "make_create", ""), ("z", "make_create", '{"type":"app"}')])
        self.assertEqual(reply["choices"][0]["message"]["tool_calls"][0]["function"]["arguments"], '{"type":"app"}')

    def test_an_error_chunk_or_a_nameless_call_fails_the_stream(self):
        with self.assertRaises(tool_stream.StreamFailed):
            self.build([{"error": {"message": "boom"}}])
        with self.assertRaises(tool_stream.StreamFailed):
            self.build([self.delta(tool_calls=[{"index": 0, "function": {"arguments": "{}"}}])])


class LiveDraftTests(unittest.IsolatedAsyncioTestCase):
    """End to end: chat_live runs a turn on a real ExternalBrain whose endpoint is the fake OpenAI-compatible server;
    the real make_create runs, and the live feed's make_draft packets carry exactly what the model wrote."""

    def setUp(self):
        self.session = session_manager.create_session("API drafts", owner_user=SINGLE_USER)["id"]
        self.queue, _ = chat_live.subscribe()
        chat_service._brains.clear()

    def tearDown(self):
        chat_live.unsubscribe(self.queue)
        chat_service._brains.clear()

    async def _turn(self, server):
        spec = server.spec
        endpoint = {"id": "fixture-api", "name": "Fixture", "kind": "api", "model": spec["model"], "base_url": spec["base_url"]}
        for patcher in (patch.object(chat_service, "_resolve_endpoint", lambda _sid: endpoint),
                        patch("core.model_endpoints.resolve_runtime", return_value=(spec["base_url"], spec["model"], "test-key", None)),
                        patch.object(openai_compatible, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(server.handler)))):
            patcher.start()
            self.addCleanup(patcher.stop)
        chat_live.start(self.session, "make me a café timer", [], True, "", [])
        await chat_live._tasks[self.session]
        out = []
        while not self.queue.empty():
            out.append(self.queue.get_nowait())
        return out

    async def test_an_api_models_make_streams_into_the_pane(self):
        from core import chat_makes, mobile_activity
        server = FakeServer("openai_compatible", chunk=9)
        packets = await self._turn(server)
        drafts = [p for p in packets if p["type"] == "make_draft"]
        self.assertTrue(drafts, [p["type"] for p in packets])
        self.assertEqual([p["seq"] for p in drafts], list(range(1, len(drafts) + 1)))
        self.assertEqual(drafts[0]["phase"], "start")
        self.assertEqual([p["phase"] for p in drafts[-2:]], ["written", "done"])
        self.assertEqual("".join(p.get("text", "") for p in drafts), MAKE["content"])
        made = chat_makes.for_session(self.session)
        self.assertEqual(len(made), 1, "the real tool saved the make once")
        self.assertEqual(drafts[-1].get("makeId"), made[0]["id"])
        self.assertEqual(len(server.stream_requests()), 2)
        self.assertIn("done", [p.get("changes", {}).get("status") for p in packets if p["type"] == "update"])
        boundary = next(i for i, packet in enumerate(packets) if packet["type"] == "interim")
        self.assertTrue(any(p["type"] == "chunk" for p in packets[:boundary]))
        answer = "".join(p["chunk"] for p in packets[boundary + 1:] if p["type"] == "chunk").strip()
        self.assertTrue(answer.startswith("Done:"))
        self.assertEqual(session_manager.get_session(self.session)["messages"][-1]["content"], answer)
        activity = mobile_activity.read_run(packets[boundary]["turnId"])
        self.assertEqual(activity["snapshot"]["text"].strip(), answer)
        self.assertIn({"type": "interim"}, [payload for _, payload in mobile_activity.replay(activity["id"], 0)])
        self.assertNotIn("_drafts", json.dumps(chat_live.snapshot()), "drafts are never in a snapshot")

    async def test_a_failed_stream_closes_its_draft_and_the_make_still_lands(self):
        from core import chat_makes
        at = len(FIXTURES["openai_compatible"]["rounds"][0]["stream"]) // 2
        server = FakeServer("openai_compatible", chunk=9, error_at=at)
        packets = await self._turn(server)
        drafts = [p for p in packets if p["type"] == "make_draft"]
        first = [p for p in drafts if p["callId"] == "call_make1"]
        self.assertEqual(first[0]["phase"], "start")
        self.assertEqual(first[-1]["phase"], "done")
        self.assertFalse(first[-1]["ok"], "the abandoned draft closes as a failed call's")
        self.assertNotIn("makeId", first[-1])
        self.assertEqual(len(chat_makes.for_session(self.session)), 1, "the plain request's call made it, once")
        self.assertEqual(len(server.stream_requests()), 1)


class ServiceTests(unittest.IsolatedAsyncioTestCase):
    async def test_a_dropped_call_reaches_chat_live_as_a_failed_one(self):
        class Brain:
            async def events(self, _text):
                yield runs.tool_input("c1", "make_create", "")
                yield runs.tool_input("c1", "make_create", '{"type":"app","title":"x","content":"ab')
                yield runs.tool_input_dropped("c1", "make_create")
                yield runs.text("ok")
        token = chat_service.LIVE_STEPS.set(True)
        try:
            items = [i async for i in chat_service._stream_with_permission_prompts("drop-service", Brain(), "x", runs.Tally())]
        finally:
            chat_service.LIVE_STEPS.reset(token)
        inputs = [i["tool_input"] for i in items if isinstance(i, dict) and "tool_input" in i]
        self.assertEqual(inputs[-1], {"id": "c1", "phase": "finished", "ok": False, "output": ""})
        drafts = make_drafts.Drafts(lambda: 0.0)
        packets = drafts.feed("c1", "make_create", "") + drafts.feed("c1", "make_create", inputs[1]["fragment"])
        packets += drafts.finished("c1", False, "")
        self.assertEqual(packets[-1]["phase"], "done")
        self.assertFalse(packets[-1]["ok"])
        tally = runs.Tally()
        tally.add(runs.tool_input_dropped("c1", "make_create"))
        self.assertEqual(tally.timeline, [], "never in the run's record")


if __name__ == "__main__":
    try:
        unittest.main()
    finally:
        _fixture.cleanup()
