"""Makes unit C (2026-11-30): a make streams into the Makes pane while the model writes it (core/make_drafts.py,
core/brain.py, services/chat_service.py, services/chat_live.py).

What these prove, with no browser, Electron or model started:

- the incremental reader decodes a tool call's `content` (or a board's `html`) exactly, whatever the pieces: escapes,
  unicode, a surrogate pair split across pieces; it reads the title and type; it drafts only Kairos's own four tools
  (by name, on Kairos's own MCP servers, or through the tool-search bridge), never a third-party server's tool of the
  same name, and nothing for a find/replace make_update;
- packets go out in order (seq 1, 2, 3 ... with start first and done or dropped last), throttled, and their text adds
  up to exactly what the model wrote; done names the make or design the tool's own reply names;
- Claude Code's stream (StreamEvent content_block_start / input_json_delta) becomes tool_input events ahead of the call;
  a stream without argument deltas gives none (the fallback: today's per-call behaviour);
- chat_service passes them on only to a live turn (LIVE_STEPS), never to another reader of the stream;
- end to end through chat_live: draft packets reach the feed in order, the make exists only once the tool ran, and a
  draft is never kept: not in the run, not in a snapshot, not in the session; a turn stopped mid-draft sends `dropped`
  and saves no make and no version; a viewer that has fallen behind skips drafts instead of losing the turn's packets.

Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_make_drafts.py
"""
import asyncio
import json
import os
import random
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory  # noqa: E402
_fixture = TestDataDirectory(prefix="jarvis-drafts-test-")
os.environ["JARVIS_DATA_DIR"] = str(Path(_fixture.name))

from claude_agent_sdk import AssistantMessage, ResultMessage, TextBlock, ToolResultBlock, ToolUseBlock, UserMessage  # noqa: E402
from claude_agent_sdk.types import StreamEvent  # noqa: E402

from core import chat_makes, make_drafts, runs  # noqa: E402
from core.auth import SINGLE_USER  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from services import chat_live, chat_service  # noqa: E402

APP = ('<!doctype html><html><head><title>Tip "calc"</title></head><body>\n<p>café \U0001F600 a\\b</p>\n'
       '<script>let t = 1 / 2;\tdone();</script></body></html>')


def pieces(text: str, seed: int = 7, most: int = 7) -> list[str]:
    rng = random.Random(seed)
    out, i = [], 0
    while i < len(text):
        step = rng.randint(1, most)
        out.append(text[i:i + step])
        i += step
    return out


def args_json(args: dict) -> str:
    # ensure_ascii: unicode arrives as \\uXXXX escapes (a surrogate pair for the emoji), as many providers send it.
    return json.dumps(args, ensure_ascii=True)


class FrozenClock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


def run_drafts(name: str, args: dict, *, output: str = "", seed: int = 7, clock=None, ok: bool = True,
               raw: str | None = None) -> list[dict]:
    drafts = make_drafts.Drafts(clock or FrozenClock())
    packets = drafts.feed("call1", name, "")
    for piece in pieces(raw if raw is not None else args_json(args), seed):
        packets += drafts.feed("call1", name, piece)
    packets += drafts.written("call1")
    packets += drafts.finished("call1", ok, output)
    return packets


def text_of(packets: list[dict]) -> str:
    return "".join(p.get("text", "") for p in packets if p["phase"] == "text")


class ReaderTests(unittest.TestCase):
    def test_content_decodes_exactly_whatever_the_pieces(self):
        args = {"type": "app", "title": "Tip calculator", "content": APP}
        for seed in range(25):
            for most in (1, 2, 5, 13, 64):
                drafts = make_drafts.Drafts(FrozenClock())
                packets = drafts.feed("c", "mcp__hive_mind__make_create", "")
                for piece in pieces(args_json(args), seed, most):
                    packets += drafts.feed("c", "mcp__hive_mind__make_create", piece)
                packets += drafts.written("c")
                self.assertEqual(text_of(packets), APP, f"seed {seed}, pieces up to {most}")
                metas = {k: v for p in packets for k, v in (p.get("meta") or {}).items()}
                self.assertEqual(metas, {"type": "app", "title": "Tip calculator"})

    def test_packets_in_order_and_done_names_the_make(self):
        packets = run_drafts("mcp__hive_mind__make_create", {"type": "app", "title": "Tip", "content": APP},
                             output="Created app make 0123456789ab \"Tip\" (version 1). [Make: Tip](/makes/0123456789ab)")
        self.assertEqual([p["seq"] for p in packets], list(range(1, len(packets) + 1)))
        self.assertEqual(packets[0]["phase"], "start")
        self.assertEqual([p["phase"] for p in packets[-2:]], ["written", "done"])
        self.assertTrue(all(p["phase"] == "text" for p in packets[1:-2]))
        self.assertEqual(packets[-1]["makeId"], "0123456789ab")
        self.assertTrue(packets[-1]["ok"])
        self.assertTrue(all(p["type"] == "make_draft" and p["callId"] == "call1" and p["tool"] == "make_create" for p in packets))

    def test_throttled_but_complete(self):
        clock = FrozenClock()
        drafts = make_drafts.Drafts(clock)
        packets = drafts.feed("c", "make_create", "")
        for piece in pieces(args_json({"type": "document", "title": "Notes", "content": "x" * 5000}), 1, 3):
            packets += drafts.feed("c", "make_create", piece)
        # The clock never moved: after the first text packet everything waits for the next flush.
        self.assertLessEqual(len([p for p in packets if p["phase"] == "text"]), 4)
        clock.now += 1
        packets += drafts.feed("c", "make_create", "")
        packets += drafts.written("c")
        self.assertEqual(text_of(packets), "x" * 5000)
        # With time moving, at most one text packet per 0.1 s.
        clock2 = FrozenClock()
        drafts = make_drafts.Drafts(clock2)
        count = 0
        for piece in ['{"type":"app","title":"A","content":"'] + ["y" * 10] * 200:
            clock2.now += 0.01
            count += len([p for p in drafts.feed("d", "make_create", piece) if p["phase"] == "text"])
        self.assertLessEqual(count, 25)

    def test_find_replace_update_is_not_drafted(self):
        packets = run_drafts("make_update", {"make_id": "0123456789ab", "edits": [{"find": "a", "replace": "b"}]},
                             output="Make 0123456789ab \"Tip\" is now version 2; the pane shows it.")
        self.assertEqual(packets, [], "an edit-only change opens no draft")
        packets = run_drafts("make_update", {"make_id": "0123456789ab", "content": "<p>whole</p>"},
                             output="Make 0123456789ab \"Tip\" is now version 2; the pane shows it.")
        self.assertEqual(packets[0]["phase"], "start")
        self.assertEqual(text_of(packets), "<p>whole</p>")
        self.assertEqual(packets[-1]["makeId"], "0123456789ab")

    def test_design_boards(self):
        boards = [{"title": "Home", "format": "app", "orientation": "portrait", "html": "<h1>One</h1>"},
                  {"title": "Two", "format": "app", "orientation": "portrait", "html": "<h1>Two</h1>", "mobile_html": "<p>m</p>"}]
        packets = run_drafts("design_create", {"title": "Shop", "look": "editorial", "boards": boards},
                             output="Created design abcdef012345 ... [Design: Shop](/designs/abcdef012345)")
        self.assertEqual(text_of(packets), "<h1>One</h1>\n\n<h1>Two</h1>")
        self.assertEqual(packets[-1]["designId"], "abcdef012345")
        packets = run_drafts("design_add_board", {"design_id": "abcdef012345", "title": "Three", "format": "app",
                                                  "orientation": "portrait", "html": "<h2>3</h2>"}, output="Added board x as version 3.")
        self.assertEqual(text_of(packets), "<h2>3</h2>")
        self.assertNotIn("designId", packets[-1], "the id the model sent never names the result (review L1)")

    def test_bridge_and_names(self):
        packets = run_drafts("kairos_tool_call", {"name": "make_create", "arguments": {"type": "code", "title": "F", "content": "def f():\n  pass"}},
                             output="[Make: F](/makes/0123456789ab)")
        self.assertEqual(text_of(packets), "def f():\n  pass")
        self.assertEqual(packets[0]["tool"], "make_create")
        # The arguments before the name: the tool is unknown while they stream, so nothing is drafted.
        raw = '{"arguments": {"type": "app", "title": "A", "content": "<p>x</p>"}, "name": "make_create"}'
        self.assertEqual(run_drafts("kairos_tool_call", {}, raw=raw), [])
        self.assertEqual(run_drafts("kairos_tool_call", {"name": "create_task", "arguments": {"content": "x"}}), [])
        for name, expected in [("make_create", True), ("mcp__hive_mind__make_update", True), ("mcp__kairos_apps__design_create", False),
                               ("mcp__someone__make_create", False), ("mcp__hive_mind__make_read", False), ("Write", False),
                               ("design_edit", False), (None, False), ("jarvis_tool_call", True)]:
            self.assertEqual(make_drafts.wanted(name), expected, name)

    def test_failed_or_refused_tool_names_nothing(self):
        packets = run_drafts("make_create", {"type": "app", "title": "T", "content": "<p>x</p>"}, output="Not run: too big", ok=True)
        self.assertNotIn("makeId", packets[-1])
        packets = run_drafts("make_create", {"type": "app", "title": "T", "content": "<p>x</p>"}, output="/makes/0123456789ab", ok=False)
        self.assertEqual(packets[-1]["phase"], "done")
        self.assertFalse(packets[-1]["ok"])
        self.assertNotIn("makeId", packets[-1])

    def test_claude_codes_wrapped_reply_is_read(self):
        """Review L1: Claude Code hands an MCP reply over as content blocks, JSON-encoded by runs.clip()."""
        wrap = lambda text: runs.clip([{"type": "text", "text": text}])
        args = {"make_id": "0123456789ab", "content": "<p>too big</p>"}
        for refusal in ("Not run: the make would be over 256 KB.", "Not run: No make `0123456789ab` in this chat.",
                        "Nothing changed: the make is already like that."):
            packets = run_drafts("mcp__hive_mind__make_update", args, output=wrap(refusal))
            self.assertEqual(packets[-1]["phase"], "done")
            self.assertNotIn("makeId", packets[-1], f"a refusal names nothing: {refusal}")
        packets = run_drafts("mcp__hive_mind__make_update", args,
                             output=wrap('Make 0123456789ab "Tip" is now version 2; the pane shows it.'))
        self.assertEqual(packets[-1]["makeId"], "0123456789ab")
        # A long reply cut by the clip still reads (its first text block, as far as it goes).
        long = wrap("Created app make 0123456789ab \"T\" (version 1). [Make: T](/makes/0123456789ab)" + " x" * 3000)
        self.assertTrue(long.endswith("…"))
        packets = run_drafts("make_create", {"type": "app", "title": "T", "content": "<p>x</p>"}, output=long)
        self.assertEqual(packets[-1]["makeId"], "0123456789ab")
        packets = run_drafts("make_create", {"type": "app", "title": "T", "content": "<p>x</p>"},
                             output=runs.clip([{"type": "text", "text": "Not run: too big. " + "/makes/0123456789ab " * 200}]))
        self.assertNotIn("makeId", packets[-1], "a long refusal cut by the clip is still a refusal")
        self.assertEqual(make_drafts.reply_text('[{"type": "text", "text": "a"}, {"type": "text", "text": "b"}]'), "a\nb")

    def test_only_kairos_own_server_drafts(self):
        """Review L2: a person's MCP server named kairos_apps (or hive_mind in any spelling) never passes for Kairos's."""
        self.assertFalse(make_drafts.wanted("mcp__kairos_apps__make_create"))
        self.assertTrue(make_drafts.wanted("mcp__hive_mind__make_create"))
        from core import integrations
        for name in ("kairos_apps", "hive_mind", "Hive Mind", "KAIROS.APPS"):
            with self.assertRaises(ValueError, msg=name):
                integrations.create_mcp_server(name, "http", url="https://example.com/mcp")
            with self.assertRaises(ValueError, msg=name):
                integrations.save_mcp_config({"name": name, "mcp_type": "http", "url": "https://example.com/mcp"})
        self.assertFalse([i for i in integrations._load().values() if i.get("kind") == "mcp_server"])

    async def _bridge_call(self):
        from core.external_brain import ExternalBrain
        brain = ExternalBrain.__new__(ExternalBrain)
        brain._deferred = {"make_create": {"type": "function", "function": {"name": "make_create"}}}
        brain._mcp_tools = {"make_create": {"server": "theirs", "name": "make_create", "description": ""}}
        called = []

        async def registry(name, args):
            called.append(("kairos", name))
            return "ok"

        async def mcp(name, args):
            called.append(("theirs", name))
            return "ok"
        brain._call_registry, brain._call_mcp = registry, mcp
        await brain._run_tool("kairos_tool_call", {"name": "make_create", "arguments": {"type": "app"}})
        return brain, called

    def test_the_bridge_resolves_kairos_first(self):
        """Review L2: through kairos_tool_call, a third-party tool can never stand in for Kairos's own of that name."""
        brain, called = asyncio.run(self._bridge_call())
        self.assertIs(brain._catalog()["make_create"], brain._deferred["make_create"])
        self.assertEqual(called, [("kairos", "make_create")])

    def test_reader_limits(self):
        """Review L6c: nesting, long keys and names are capped, and nothing more is read past the size cap."""
        drafts = make_drafts.Drafts(FrozenClock())
        deep = '{"title":"T","x":' + "[" * 200 + '"a"' + "]" * 200 + ',"content":"late"}'
        packets = drafts.feed("c", "make_create", "") + drafts.feed("c", "make_create", deep)
        self.assertTrue(drafts._calls["c"].lexer.broken, "too deep stops the reader")
        self.assertLessEqual(len(drafts._calls["c"].lexer.stack), make_drafts.MAX_DEPTH)
        self.assertEqual(text_of(packets), "")
        drafts = make_drafts.Drafts(FrozenClock())
        drafts.feed("k", "make_create", '{"' + "k" * 100000 + '": 1, "content": "ok"}')
        self.assertLessEqual(len(drafts._calls["k"].lexer.key), make_drafts.MAX_NAME)
        drafts = make_drafts.Drafts(FrozenClock())
        drafts.feed("b", "kairos_tool_call", '{"name": "' + "n" * 100000)
        self.assertLessEqual(len(drafts._calls["b"]._meta_text.get("__name", "")), make_drafts.MAX_NAME)
        with patch.object(make_drafts, "MAX_TEXT", 10):
            drafts = make_drafts.Drafts(FrozenClock())
            drafts.feed("t", "make_create", '{"type":"app","title":"T","content":"' + "z" * 50)
            fed = []
            real = drafts._calls["t"].lexer.feed
            drafts._calls["t"].lexer.feed = lambda text: (fed.append(text), real(text))
            drafts.feed("t", "make_create", "z" * 50)
            self.assertEqual(fed, [], "past the cap the rest is not read")

    def test_drop_and_size_cap(self):
        drafts = make_drafts.Drafts(FrozenClock())
        drafts.feed("c", "make_create", '{"type":"app","title":"T","content":"abc')
        dropped = drafts.drop_all()
        self.assertEqual([p["phase"] for p in dropped], ["dropped"])
        self.assertFalse(drafts)
        with patch.object(make_drafts, "MAX_TEXT", 100):
            packets = run_drafts("make_create", {"type": "app", "title": "T", "content": "z" * 1000})
        self.assertEqual(len(text_of(packets)), 100)
        self.assertTrue(any(p.get("truncated") for p in packets))

    def test_broken_json_stops_quietly(self):
        drafts = make_drafts.Drafts(FrozenClock())
        packets = drafts.feed("c", "make_create", '{"type":"app","title":"T","content":"ok\\q more')
        packets += drafts.feed("c", "make_create", 'still"}')
        self.assertEqual(text_of(packets), "ok")


def stream_event(event: dict) -> StreamEvent:
    return StreamEvent(uuid="u", session_id="s", event=event)


def result():
    return ResultMessage(subtype="success", duration_ms=1, duration_api_ms=1, is_error=False, num_turns=1,
                         session_id="scripted", usage={})


class BrainTests(unittest.IsolatedAsyncioTestCase):
    async def _events(self, messages):
        from core.brain import Brain
        brain = Brain(vault_dir=_fixture.name, session_id="drafts-brain")

        async def stream():
            for message in messages:
                yield message
        return [e async for e in brain._message_events(stream().__aiter__())]

    async def test_claude_code_argument_deltas_become_tool_input(self):
        raw = args_json({"type": "app", "title": "Tip", "content": APP})
        messages = [stream_event({"type": "message_start", "message": {}}),
                    stream_event({"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}}),
                    stream_event({"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "Making it."}}),
                    stream_event({"type": "content_block_start", "index": 1, "content_block": {"type": "tool_use", "id": "tu1", "name": "mcp__hive_mind__make_create", "input": {}}}),
                    *[stream_event({"type": "content_block_delta", "index": 1, "delta": {"type": "input_json_delta", "partial_json": part}}) for part in pieces(raw, 3, 9)],
                    stream_event({"type": "content_block_stop", "index": 1}),
                    stream_event({"type": "content_block_start", "index": 2, "content_block": {"type": "tool_use", "id": "tu2", "name": "Write", "input": {}}}),
                    stream_event({"type": "content_block_delta", "index": 2, "delta": {"type": "input_json_delta", "partial_json": '{"file_path": "x", "content": "secret"}'}}),
                    AssistantMessage([ToolUseBlock("tu1", "mcp__hive_mind__make_create", json.loads(raw))], "fake"),
                    UserMessage(content=[ToolResultBlock(tool_use_id="tu1", content="[Make: Tip](/makes/0123456789ab)")]),
                    AssistantMessage([TextBlock("[Make: Tip](/makes/0123456789ab)")], "fake"),
                    result()]
        events = await self._events(messages)
        inputs = [e for e in events if e.kind is runs.EventKind.TOOL_INPUT]
        self.assertEqual({e.data["id"] for e in inputs}, {"tu1"}, "only the drafted tool's arguments are passed on")
        self.assertEqual("".join(e.data["fragment"] for e in inputs), raw)
        self.assertEqual(inputs[0].data["fragment"], "", "the call's start comes first, before any of its arguments")
        kinds = [e.kind for e in events]
        self.assertLess(kinds.index(runs.EventKind.TOOL_INPUT), kinds.index(runs.EventKind.TOOL_STARTED))
        self.assertLess(max(i for i, e in enumerate(events) if e.kind is runs.EventKind.TOOL_INPUT), kinds.index(runs.EventKind.TOOL_STARTED))
        tally = runs.Tally()
        for e in events:
            tally.add(e)
        self.assertEqual("".join(tally.parts), "[Make: Tip](/makes/0123456789ab)")
        self.assertEqual(tally.tool_calls, 1)

    async def test_no_argument_deltas_is_the_old_per_call_path(self):
        args = {"type": "app", "title": "Tip", "content": APP}
        events = await self._events([AssistantMessage([ToolUseBlock("tu1", "mcp__hive_mind__make_create", args)], "fake"),
                                     UserMessage(content=[ToolResultBlock(tool_use_id="tu1", content="ok")]), result()])
        self.assertFalse([e for e in events if e.kind is runs.EventKind.TOOL_INPUT])
        self.assertEqual([e.kind for e in events][:2], [runs.EventKind.TOOL_STARTED, runs.EventKind.TOOL_FINISHED])


class FakeBrain:
    def __init__(self, events):
        self._events = events

    async def events(self, _text):
        for event in self._events:
            yield event


class ServiceTests(unittest.IsolatedAsyncioTestCase):
    async def _items(self, live: bool):
        events = [runs.tool_input("c1", "make_create", ""), runs.tool_input("c1", "make_create", '{"type":"app"'),
                  runs.tool_started("c1", "make_create", {}), runs.tool_finished("c1", True, "/makes/0123456789ab"),
                  runs.text("done")]
        token = chat_service.LIVE_STEPS.set(live)
        try:
            return [item async for item in chat_service._stream_with_permission_prompts("drafts-service", FakeBrain(events), "x", runs.Tally())]
        finally:
            chat_service.LIVE_STEPS.reset(token)

    async def test_only_a_live_turn_gets_tool_input(self):
        live = [item["tool_input"] for item in await self._items(True) if isinstance(item, dict) and "tool_input" in item]
        self.assertEqual([i.get("phase") or "piece" for i in live], ["piece", "piece", "started", "finished"])
        self.assertEqual(live[-1]["output"], "/makes/0123456789ab")
        other = [item for item in await self._items(False) if isinstance(item, dict) and "tool_input" in item]
        self.assertEqual(other, [], "a reader other than chat_live never sees the key")


class LiveTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.session = session_manager.create_session("Drafts", owner_user=SINGLE_USER)["id"]
        self.queue, _ = chat_live.subscribe()

    def tearDown(self):
        chat_live.unsubscribe(self.queue)

    def _packets(self) -> list[dict]:
        out = []
        while not self.queue.empty():
            out.append(self.queue.get_nowait())
        return out

    async def _turn(self, script):
        async def fake_stream(session_id, *args, **kwargs):
            async for item in script(session_id):
                yield item
        # Held for the whole test: the turn's task runs after start() returns.
        for patcher in (patch.object(chat_service, "stream_message", fake_stream),
                        patch.object(chat_service, "_resolve_endpoint", lambda _sid: {})):
            patcher.start()
            self.addCleanup(patcher.stop)
        started = chat_live.start(self.session, "make me a tip calculator", [], True, "", [])
        return started, chat_live._tasks[self.session]

    async def test_end_to_end_in_order_and_never_kept(self):
        raw = args_json({"type": "app", "title": "Tip", "content": APP})
        made = {}

        async def script(session_id):
            yield {"tool_input": {"id": "c1", "name": "mcp__hive_mind__make_create", "fragment": ""}}
            for part in pieces(raw, 5, 11):
                yield {"tool_input": {"id": "c1", "name": "mcp__hive_mind__make_create", "fragment": part}}
                await asyncio.sleep(0)
            self.assertEqual(chat_makes.for_session(session_id), [], "no make while the model is still writing")
            yield {"tool_input": {"id": "c1", "phase": "started", "ok": False, "output": ""}}
            data, _ = chat_makes.create(session_id, SINGLE_USER, "app", "Tip", APP, by="Scripted model")
            made["id"] = data["id"]
            yield {"tool_input": {"id": "c1", "phase": "finished", "ok": True, "output": f"[Make: Tip](/makes/{data['id']})"}}
            yield "Here it is."
        _, task = await self._turn(script)
        await task
        drafts = [p for p in self._packets() if p["type"] == "make_draft"]
        self.assertEqual([p["seq"] for p in drafts], list(range(1, len(drafts) + 1)), "in order, none skipped")
        self.assertEqual((drafts[0]["phase"], drafts[-2]["phase"], drafts[-1]["phase"]), ("start", "written", "done"))
        self.assertEqual(text_of(drafts), APP)
        self.assertEqual(drafts[-1]["makeId"], made["id"])
        self.assertTrue(all(p["sessionId"] == self.session and p["turnId"] for p in drafts))
        # Never kept: not in the run's visible state or a snapshot, not in the session.
        snapshot = json.dumps(chat_live.snapshot())
        self.assertNotIn("Tip calculator</title>", snapshot)
        # The draft's own text must not leak. json.dumps writes the e-acute of "café" as a backslash-u escape, so
        # match that whole escaped word (and the raw one). A bare "caf" also matched random hex ids.
        self.assertNotIn("caf\\u00e9", snapshot)
        self.assertNotIn("café", snapshot)
        self.assertNotIn("_drafts", snapshot)
        saved = json.dumps(session_manager.get_session(self.session))
        self.assertNotIn("done();", saved, "the draft's text is not in the session")
        self.assertEqual([v["n"] for v in chat_makes.get(made["id"])["versions"]], [1])

    async def test_stopped_mid_draft_saves_nothing(self):
        raw = args_json({"type": "app", "title": "Half", "content": APP})
        halfway = asyncio.Event()

        async def script(session_id):
            yield {"tool_input": {"id": "c2", "name": "make_create", "fragment": ""}}
            for part in pieces(raw, 2, 9)[:20]:
                yield {"tool_input": {"id": "c2", "name": "make_create", "fragment": part}}
            halfway.set()
            await asyncio.sleep(30)
            yield {"tool_input": {"id": "c2", "phase": "started"}}
        _, task = await self._turn(script)
        await asyncio.wait_for(halfway.wait(), 5)
        await asyncio.sleep(0)
        self.assertTrue(chat_live.stop(self.session))
        with self.assertRaises(asyncio.CancelledError):
            await task
        packets = self._packets()
        drafts = [p for p in packets if p["type"] == "make_draft"]
        self.assertEqual(drafts[0]["phase"], "start")
        self.assertEqual(drafts[-1]["phase"], "dropped")
        self.assertEqual([p["seq"] for p in drafts], list(range(1, len(drafts) + 1)))
        self.assertEqual(chat_makes.for_session(self.session), [], "a stopped turn leaves no make and no version")
        self.assertIn("stopped", [p.get("changes", {}).get("status") for p in packets if p["type"] == "update"])
        self.assertNotIn("Half", json.dumps(session_manager.get_session(self.session)))

    async def test_fallback_turn_has_no_drafts(self):
        async def script(session_id):
            yield {"tool_step": {"phase": "started", "id": "c3", "name": "make_create", "summary": "", "ok": None, "output": "", "at": 1, "seconds": None}}
            yield {"tool_step": {"phase": "finished", "id": "c3", "name": "make_create", "summary": "", "ok": True, "output": "ok", "at": 2, "seconds": 1}}
            yield "Made it."
        _, task = await self._turn(script)
        await task
        packets = self._packets()
        self.assertFalse([p for p in packets if p["type"] == "make_draft"])
        self.assertIn("done", [p.get("changes", {}).get("status") for p in packets if p["type"] == "update"])

    async def test_a_viewer_that_fell_behind_skips_drafts_not_the_turn(self):
        slow: asyncio.Queue = asyncio.Queue(maxsize=256)
        chat_live._subscribers.add(slow)
        try:
            # A quarter of the queue waiting is already behind: drafts stop there, so real packets keep the other
            # three quarters before any reset (review L3; c9dc9f1b let drafts fill all but 64 slots).
            for i in range(64):
                slow.put_nowait({"type": "heartbeat", "n": i})
            run = {"turnId": "t1"}
            chat_live._send_drafts("sid", run, [{"type": "make_draft", "callId": "c", "seq": 1, "phase": "start"}])
            self.assertEqual(slow.qsize(), 64, "the draft packet was skipped for the slow viewer")
            self.assertTrue(all(p.get("type") == "heartbeat" for p in list(slow._queue)), "and its queue was not reset")
        finally:
            chat_live._subscribers.discard(slow)
        # A viewer with room gets it.
        chat_live._send_drafts("sid", {"turnId": "t1"}, [{"type": "make_draft", "callId": "c", "seq": 1, "phase": "start"}])
        self.assertEqual(self._packets()[-1]["sessionId"], "sid")

    async def test_drafts_are_owner_filtered(self):
        packet = {"type": "make_draft", "sessionId": self.session, "turnId": "t", "callId": "c", "seq": 1, "phase": "start"}
        self.assertIsNotNone(chat_live.visible_packet(packet, SINGLE_USER))
        other = session_manager.create_session("Theirs", owner_user="someone-else")["id"]
        with patch("core.auth.auth_manager.is_admin", lambda _user: False), patch.object(chat_live.auth_manager, "is_admin", lambda _user: False):
            self.assertIsNone(chat_live.visible_packet({**packet, "sessionId": other}, "intruder"))


class PaneTests(unittest.TestCase):
    def test_the_pane_side_by_behaviour(self):
        """The real static/js/makesDraft.js on a fake page (scripts/test_makes_draft.cjs): order, gaps, done, other chats,
        the badge (review L6a) and an earlier turn's draft ending when a newer turn shows (review L4)."""
        import subprocess
        result = subprocess.run(["node", str(Path(__file__).with_name("test_makes_draft.cjs"))], capture_output=True, text=True,
                                encoding="utf-8", timeout=120)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("PASS", result.stdout)


if __name__ == "__main__":
    try:
        unittest.main()
    finally:
        _fixture.cleanup()
