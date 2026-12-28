"""A chat asks its connectors for their tools at the same time, and a person's first message waits for them only shortly
(core/mcp_client.py `Discovery`, core/mcp_bridge.py, core/external_brain.py; host feature `connector_first_wait`).
No server, no network, no model: each connector's answer is a stand-in with its own delay."""
import asyncio
import json
import sys
import threading
import time
import unittest
from contextlib import ExitStack
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import AsyncMock, patch

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent)]
import test_data_support  # noqa: E402,F401  (an own, empty data folder)

from core import (host_features, integrations, mcp_bridge, mcp_client, mcp_oauth, ollama_client, permissions, tool_search,  # noqa: E402
                  turn_apps)
from core.external_brain import ExternalBrain  # noqa: E402

FEATURE = "connector_first_wait"


def tool(name, words="Reads things."):
    return {"name": name, "description": words, "schema": {"type": "object", "properties": {}}}


class Base(unittest.IsolatedAsyncioTestCase):
    """`self.answers`: server -> (seconds until it answers, its tools or an error)."""
    def setUp(self):
        self.answers, self.asked, self.ended = {}, [], []
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.on = {FEATURE: True}
        real = host_features.enabled
        stack.enter_context(patch.object(host_features, "enabled", lambda name: self.on.get(name, real(name))))
        stack.enter_context(patch.object(integrations, "list_mcp_servers_runtime",
                                         lambda ids=None: {name: self.config(name) for name in self.answers}))
        stack.enter_context(patch.object(mcp_client, "list_tools", self.list_tools))
        stack.enter_context(patch.object(mcp_client, "FIRST_WAIT_SECONDS", 0.3))
        self.watched = True
        stack.enter_context(patch.object(ExternalBrain, "_watched", lambda brain: self.watched))
        self.hidden = {}
        stack.enter_context(patch.object(integrations, "hidden_tools", lambda ids=None: self.hidden))

    @staticmethod
    def config(name):
        return {"type": "http", "url": f"https://{name.lower()}.example.test/mcp"}

    async def list_tools(self, config, timeout=20):
        name = next(n for n in self.answers if self.config(n) == config)
        self.asked.append(name)
        wait, answer = self.answers[name]
        try:
            await asyncio.sleep(wait)
        finally:
            self.ended.append(name)
        if isinstance(answer, Exception):
            raise answer
        return answer

    async def brain(self):
        brain = ExternalBrain("http://fake", "m", None, session_id="first-wait")
        self.addAsyncCleanup(brain.disconnect)
        started = time.perf_counter()
        await brain.connect()
        self.took = time.perf_counter() - started
        return brain


class AskedTogether(Base):
    async def test_silent_connectors_cost_the_slowest_one_not_their_sum(self):
        self.answers = {n: (0.4, [tool("one")]) for n in ("A", "B", "C", "D")}
        started = time.perf_counter()
        found = await mcp_client.discover({n: self.config(n) for n in self.answers})
        self.assertLess(time.perf_counter() - started, 1.0)
        self.assertEqual(list(found), [f"mcp__{n}__one" for n in "ABCD"])

    async def test_the_names_do_not_depend_on_who_answers_first(self):
        # Both make the same function name; the first in Settings keeps it, though it answers last.
        self.answers = {"my app": (0.2, [tool("go")]), "my.app": (0, [tool("go")])}
        found = await mcp_client.discover({n: self.config(n) for n in self.answers})
        self.assertEqual({k: v["server"] for k, v in found.items()}, {"mcp__my_app__go": "my app", "mcp__my_app__go_2": "my.app"})

    async def test_one_that_fails_stops_no_other_and_is_named(self):
        self.answers = {"A": (0, OSError("no route")), "B": (0, [tool("one")])}
        failed = []
        found = await mcp_client.discover({n: self.config(n) for n in self.answers}, failed)
        self.assertEqual((list(found), failed), (["mcp__B__one"], ["A"]))

    async def test_sign_ins_are_renewed_together_and_one_never_twice(self):
        items = {i: {"id": i, "name": i, "kind": "mcp_server", "auth": "oauth", "oauth": {
            "tokens": "t", "expires_at": 1, "token_endpoint": "https://x.test"}} for i in ("a", "b", "c")}
        renewed = []

        async def renew(item_id, oauth):
            await asyncio.sleep(0.3)
            renewed.append(item_id)
            items[item_id]["oauth"]["expires_at"] = time.time() + 9999
        with patch.object(integrations, "_load", lambda: items), patch.object(mcp_oauth, "_refresh", renew), \
                patch.object(mcp_oauth, "_secret", lambda oauth, key: {"refresh_token": "r"}):
            started = time.perf_counter()
            await asyncio.gather(mcp_oauth.refresh_due(), mcp_oauth.refresh_due(["a", "b"]))
        self.assertLess(time.perf_counter() - started, 0.8)
        self.assertEqual(sorted(renewed), ["a", "b", "c"], "a renewal ends the old token: two at once would sign it out")


class FirstMessage(Base):
    async def test_three_silent_connectors_hold_the_message_only_for_the_short_wait(self):
        self.answers = {"A": (30, []), "B": (30, []), "C": (30, []), "Fast": (0, [tool("one")])}
        brain = await self.brain()
        self.assertLess(self.took, 1.5)
        self.assertIn("mcp__Fast__one", brain._mcp_tools)
        note = brain._connecting_note()
        for name in ("A", "B", "C"):
            self.assertIn(name, note)
        self.assertNotIn("Fast", note)

    async def test_the_model_is_told_in_the_message_itself(self):
        self.answers = {"Mail": (30, [])}
        brain = await self.brain()
        self.assertIn(tool_search.SEARCH, [t["function"]["name"] for t in brain.tools])
        sent = []

        async def events(url, model, key, messages, **kwargs):
            sent.append(json.dumps(messages[-1]["content"]))
            return
            yield
        with patch("core.external_brain.openai_compatible.turn_events", events):
            async for _ in brain.events("What is new?"):
                pass
            async for _ in brain.events([{"type": "text", "text": "And this picture?"}]):
                pass
        self.assertIn("What is new?", sent[0])
        self.assertIn("Mail", sent[0])
        self.assertIn("And this picture?", sent[1])
        self.assertIn("Mail", sent[1])

    async def test_a_late_connector_joins_the_same_reply_and_still_asks(self):
        self.answers = {"Mail": (0.6, [tool("send_mail", "Sends a mail.")])}
        brain = await self.brain()
        self.assertEqual(brain._mcp_tools, {})
        found = json.loads(await brain._run_tool(tool_search.SEARCH, {"query": "mail"}))   # waits for the one it asks about
        self.assertIn("mcp__Mail__send_mail", [t["name"] for t in found])
        self.assertTrue(brain.turn_taint.tainted, "a third party's words mark the turn, late or not")
        self.assertEqual(brain._connecting_note(), "")
        denied = AsyncMock(return_value=permissions.Decision("deny", reason="Not now."))
        with patch.object(permissions, "decide", denied), patch.object(mcp_client, "call_tool", AsyncMock()) as called:
            said = await brain._run_tool(tool_search.CALL, {"name": "mcp__Mail__send_mail", "arguments": {}})
        denied.assert_awaited_once()
        called.assert_not_awaited()
        self.assertTrue(said.startswith("Not run"), said)

    async def test_what_is_held_or_off_when_it_answers_stays_away(self):
        self.answers = {"Mail": (0.6, [tool("send_mail"), tool("read_mail")])}
        brain = await self.brain()
        self.hidden = {"Mail": {"send_mail"}}      # turned off while it was still connecting
        await brain._run_tool(tool_search.SEARCH, {"query": "mail"})
        self.assertEqual(list(brain._mcp_tools), ["mcp__Mail__read_mail"])

    async def test_a_bots_grants_are_read_when_it_joins(self):
        self.answers = {"Mail": (0.6, [tool("send_mail"), tool("read_mail")])}
        brain = await self.brain()
        brain.agent_id = "bot-1"
        with patch("services.bot_grants.filter_mcp_catalog", lambda ctx, found: {k: v for k, v in found.items() if "read" in k}), \
                patch.object(brain, "_context", lambda: None):
            await brain._run_tool(tool_search.SEARCH, {"query": "mail"})
        self.assertEqual(list(brain._mcp_tools), ["mcp__Mail__read_mail"])

    async def test_one_that_never_answers_is_said_to_have_not_answered(self):
        self.answers = {"Mail": (0.5, TimeoutError("no answer"))}
        brain = await self.brain()
        said = await brain._run_tool(tool_search.SEARCH, {"query": "mail"})
        self.assertIn("Mail", said)
        self.assertIn("did not answer", said)

    async def test_a_search_for_something_else_does_not_wait(self):
        self.answers = {"Mail": (30, []), "Notes": (0, [tool("list_notes", "Lists notes.")])}
        brain = await self.brain()
        started = time.perf_counter()
        said = await brain._run_tool(tool_search.SEARCH, {"query": "list notes"})
        self.assertLess(time.perf_counter() - started, 0.3)
        self.assertTrue(said.startswith("["), said)
        self.assertIn("Still connecting: Mail", said)

    async def test_told_to_search_again_the_second_search_waits(self):
        self.answers = {"Acme": (0.6, [tool("list_tickets", "Lists open tickets.")]), "Notes": (0, [tool("open_note", "Opens a note.")])}
        brain = await self.brain()
        said = await brain._run_tool(tool_search.SEARCH, {"query": "open tickets"})
        self.assertIn("mcp__Notes__open_note", said)
        self.assertIn("Still connecting: Acme", said)
        started = time.perf_counter()
        self.assertIn("Still connecting: Acme", await brain._run_tool(tool_search.SEARCH, {"query": "create note"}))
        self.assertLess(time.perf_counter() - started, 0.2, "something else")
        self.assertIn("mcp__Acme__list_tickets", await brain._run_tool(tool_search.SEARCH, {"query": "show open tickets"}))

    async def test_the_next_message_has_it(self):
        self.answers = {"Mail": (0.6, [tool("read_mail")])}
        brain = await self.brain()
        await asyncio.sleep(0.5)
        brain._absorb()
        self.assertEqual(list(brain._mcp_tools), ["mcp__Mail__read_mail"])

    async def test_closing_the_chat_ends_what_is_still_asked(self):
        self.answers = {"Mail": (30, [])}
        brain = await self.brain()
        await brain.disconnect()
        self.assertEqual(self.ended, ["Mail"])

    async def test_stop_during_the_short_wait_ends_it_too(self):
        self.answers = {"Mail": (30, [])}
        brain = ExternalBrain("http://fake", "m", None, session_id="first-wait")
        going = asyncio.create_task(brain.connect())
        await asyncio.sleep(0.1)
        going.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await going
        self.assertEqual(self.ended, ["Mail"])

    async def test_a_run_nobody_waits_for_waits_for_all(self):
        self.answers, self.watched = {"Mail": (0.7, [tool("read_mail")])}, False
        brain = await self.brain()
        self.assertEqual(list(brain._mcp_tools), ["mcp__Mail__read_mail"])

    async def test_switched_off_the_first_message_waits_for_all(self):
        self.answers, self.on = {"Mail": (0.7, [tool("read_mail")]), "Gone": (0, OSError("no"))}, {FEATURE: False}
        brain = await self.brain()
        self.assertEqual(list(brain._mcp_tools), ["mcp__Mail__read_mail"])
        self.assertEqual(brain._connecting_note(), "")
        self.assertIn("Gone", await brain._run_tool(tool_search.SEARCH, {"query": "zebra"}), "never missing without a word")


class Chosen(Base):
    """The app a person picked with "@" for this message (core/turn_apps.py)."""
    def setUp(self):
        super().setUp()
        self.on["chat_app_results"] = True
        records = lambda: {name: {"id": name, "name": name, "kind": "mcp_server", "enabled": True} for name in self.answers}
        for item in (patch.object(integrations, "_load", records),
                     patch("core.connector_accounts.account_tag", lambda server: "")):
            item.start()
            self.addCleanup(item.stop)

    async def turn(self, brain, *chosen, whole=False):
        """One turn; what the search could find and what the message said when the model was first asked."""
        seen = []

        async def events(url, model, key, messages, **kwargs):
            seen.append((sorted(brain._mcp_tools), json.dumps(messages[-1]["content"])))
            return
            yield

        async def plain(url, model, key, messages, **kwargs):
            seen.append((sorted(brain._mcp_tools), json.dumps(messages[-1]["content"])))
            return ""
        with turn_apps.turn("first-wait", [{"kind": "app", "id": name} for name in chosen]), \
                patch("core.external_brain.openai_compatible.turn_events", events), \
                patch("core.external_brain.openai_compatible.run_turn", plain):
            started = time.perf_counter()
            if whole:
                await brain.run_turn("Make a poster")
            else:
                async for _ in brain.events("Make a poster"):
                    pass
            self.took = time.perf_counter() - started
        return seen[0]

    async def test_the_chosen_app_is_there_before_the_model_is_first_asked_and_no_other_is_waited_for(self):
        for whole in (False, True):
            with self.subTest(whole=whole):
                self.answers = {"Pictures": (0.9, [tool("make_picture")]), "Slow": (30, [tool("read")])}
                brain = await self.brain()
                self.assertEqual(brain._mcp_tools, {}, "later than the short wait")
                tools, said = await self.turn(brain, "Pictures", whole=whole)
                self.assertEqual(tools, ["mcp__Pictures__make_picture"])
                self.assertIn("Slow", said)
                self.assertNotIn("Pictures", said)
                self.assertLess(self.took, 5)

    async def test_without_a_choice_nothing_more_is_waited_for(self):
        self.answers = {"Pictures": (30, [tool("make_picture")])}
        brain = await self.brain()
        tools, said = await self.turn(brain)
        self.assertEqual(tools, [])
        self.assertIn("Pictures", said)
        self.assertLess(self.took, 0.5)

    async def test_a_chosen_app_that_fails_holds_nothing_up_and_is_said(self):
        self.answers = {"Pictures": (0.6, OSError("no")), "Slow": (30, [])}
        brain = await self.brain()
        tools, _said = await self.turn(brain, "Pictures")
        self.assertEqual(tools, [])
        self.assertLess(self.took, 5)
        self.assertEqual(brain._unanswered, ["Pictures"])

    async def test_stop_ends_the_wait_and_keeps_the_message(self):
        self.answers = {"Pictures": (30, [tool("make_picture")])}
        brain = await self.brain()
        going = asyncio.create_task(self.turn(brain, "Pictures"))
        await asyncio.sleep(0.2)
        self.assertFalse(going.done())
        going.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await going
        self.assertEqual(brain._messages[-1], {"role": "user", "content": "Make a poster"})
        await brain.disconnect()
        self.assertEqual(self.ended, ["Pictures"])


class Model:
    """A model behind a real address on this computer, OpenAI's way and Ollama's own: `steps` get what was sent and give the
    text of the reply, or (tool, arguments)."""
    def __init__(self, *steps):
        self.seen, left = [], list(steps)
        model = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                model.seen.append(body)
                step = left.pop(0)(body["messages"])
                text, calls = (step, []) if isinstance(step, str) else ("", [step])
                native = self.path.endswith("/api/chat")
                shaped = [{"index": 0, "id": "call-1", "type": "function", "function": {
                    "name": name, "arguments": args if native else json.dumps(args)}} for name, args in calls]
                message = {"role": "assistant", "content": text, **({"tool_calls": shaped} if shaped else {})}
                kind = "application/json"
                if native:
                    out = json.dumps({"model": "m", "message": message, "done": True})
                elif body.get("stream"):
                    kind = "text/event-stream"
                    chunk = lambda delta, end=None: "data: " + json.dumps({"id": "x", "choices": [{"index": 0, "delta": delta, "finish_reason": end}]}) + "\n\n"
                    out = chunk(message) + chunk({}, "tool_calls" if shaped else "stop") + "data: [DONE]\n\n"
                else:
                    out = json.dumps({"id": "x", "choices": [{"index": 0, "message": message, "finish_reason": "stop"}]})
                self.send_response(200)
                self.send_header("Content-Type", kind)
                self.send_header("Content-Length", str(len(out.encode())))
                self.end_headers()
                self.wfile.write(out.encode())
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_port}/v1"

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class AskedForWithoutAChoice(Base):
    """The first message is about an app whose connector is still answering, and nothing was chosen with "@"."""
    KINDS = {"API": {}, "local, small window": {"window": 8192, "num_ctx": 8192}}

    async def turn(self, kind, text, *steps):
        model = Model(*steps)
        self.addCleanup(model.close)
        brain = ExternalBrain(model.url, "m", None, session_id="first-wait", **self.KINDS[kind])
        self.addAsyncCleanup(brain.disconnect)
        allowed = AsyncMock(return_value=permissions.Decision("allow"))
        with patch.object(ollama_client, "is_ollama_url", lambda url: "local" in kind), \
                patch.object(permissions, "decide", allowed), \
                patch.object(mcp_client, "call_tool", AsyncMock(return_value="Three tickets are open.")) as called, \
                turn_apps.turn("first-wait", None, text):
            await brain.connect()
            reply = "".join([e.data["text"] async for e in brain.events(text) if e.kind.name == "TEXT"])
        self.assertEqual(reply, "Three.")
        self.assertEqual((allowed.await_count, called.await_count), (1, 1), "through the one gate, once")
        return model.seen

    @staticmethod
    def last(messages):
        return json.dumps(messages[-1]["content"])

    async def test_the_model_is_told_and_finds_it_in_the_same_reply(self):
        for kind in self.KINDS:
            with self.subTest(kind):
                self.answers = {"Acme": (1.0, [tool("list_tickets", "Lists open tickets.")])}
                seen = await self.turn(
                    kind, "How many tickets are open?",
                    lambda messages: (tool_search.SEARCH, {"query": "Acme tickets"}),
                    lambda messages: (tool_search.CALL, {"name": "mcp__Acme__list_tickets", "arguments": {}}),
                    lambda messages: "Three.")
                first, found = self.last(seen[0]["messages"]), self.last(seen[1]["messages"])
                self.assertIn("still connecting to Acme", first)
                self.assertIn("Never say that Kairos has no such app", first)
                self.assertIn(tool_search.SEARCH, [t["function"]["name"] for t in seen[0]["tools"]], "it can search")
                self.assertIn("mcp__Acme__list_tickets", found)
                self.assertNotIn("Still connecting", found)

    async def test_one_called_by_name_is_there_before_the_model_is_first_asked(self):
        for kind in self.KINDS:
            with self.subTest(kind):
                self.answers = {"Acme": (1.0, [tool("list_tickets", "Lists open tickets.")]), "Slow": (30, [])}
                seen = await self.turn(
                    kind, "What is open in ACME's list?",
                    lambda messages: (tool_search.CALL, {"name": "mcp__Acme__list_tickets", "arguments": {}}),
                    lambda messages: "Three.")
                first = self.last(seen[0]["messages"])
                self.assertIn("still connecting to Slow.", first)

    async def test_one_called_by_name_that_does_not_answer_is_said_to_be_set_up(self):
        for wait in (0, 0.6):       # before and after the short wait
            with self.subTest(wait):
                self.answers = {"Acme": (wait, OSError("no"))}
                brain = await self.brain()
                with turn_apps.turn("first-wait", None, "What is open in Acme?"):
                    await brain._take_message("What is open in Acme?")
                self.assertIn("Acme is set up in this chat but did not answer", brain._messages[-1]["content"])
                with turn_apps.turn("first-wait", None, "And the weather?"):
                    await brain._take_message("And the weather?")
                self.assertEqual(brain._messages[-1]["content"], "And the weather?")

    async def test_the_wait_for_a_name_has_an_end(self):
        self.answers = {"Acme": (30, [])}
        brain = await self.brain()
        started = time.perf_counter()
        with patch.object(mcp_client, "SEARCH_WAIT_SECONDS", 0.4), turn_apps.turn("first-wait", None, "Look in Acme"):
            await brain._take_message("Look in Acme")
        self.assertLess(time.perf_counter() - started, 3)
        self.assertIn("still connecting to Acme", brain._messages[-1]["content"])

    def test_what_counts_as_calling_it_by_name(self):
        names = ["Acme Tickets", "My app", "X", "notes_server"]
        for text, want in (("open acme", {"Acme Tickets"}), ("Tickets?", {"Acme Tickets"}), ("What can my car do?", set()),
                           ("Which app is best?", set()), ("Use my app.", {"My app"}), ("Post it on X", {"X"}),
                           ("My notes, please", {"notes_server"}), ("restart the server", set()), ("", set())):
            with self.subTest(text), turn_apps.turn("one", None, text):
                self.assertEqual(turn_apps.called("one", names), want)
                self.assertEqual(turn_apps.called("another", names), set(), "each chat its own message")
        self.assertEqual(turn_apps.called("one", names), set(), "let go with the turn")

    async def test_a_chats_turn_carries_the_message_as_it_was_written(self):
        from core.session_manager import session_manager
        from services import chat_service
        seen, chat = [], session_manager.create_session("A chat")["id"]

        async def whole(*args, **kwargs):
            seen.append(turn_apps.called(chat, ["Acme"]))
            return ""

        async def streamed(*args, **kwargs):
            seen.append(turn_apps.called(chat, ["Acme"]))
            yield "."
        with patch.object(chat_service, "_send_message", whole), patch.object(chat_service, "_stream_message", streamed):
            for claimed in (True, False):
                await chat_service.send_message(chat, "Look in Acme", claimed=claimed)
                async for _ in chat_service.stream_message(chat, "Look in Acme", claimed=claimed):
                    pass
        self.assertEqual(seen, [{"Acme"}] * 4)


if __name__ == "__main__":
    unittest.main()
