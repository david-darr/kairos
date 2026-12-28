"""A turn that starts with outside text, or read some, is marked for every tool it calls, on each way a model reaches Kairos's
tools: the token of a Codex or Antigravity turn (core/codex_brain.py, core/antigravity_brain.py), and a Claude bot's connector
proxy (core/tool_access.py ProxyTaint), also after the proxy's token was renewed. A clean turn stays clean.

Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_turn_marks.py
"""
import asyncio
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from bots_approvals_harness import ApprovalCase, make_bot, make_thread, set_mode
from core import antigravity_brain, codex_brain, runs, tool_access
from core.turn_taint import TurnTaint
from routes import tool_routes


class CommandLines(ApprovalCase):
    """What the token given to the program says, for each program start."""

    def setUp(self):
        super().setUp()
        self.bot = make_bot("Ada")
        set_mode(self.bot, "full")
        self.sid = make_thread(self.bot)
        self.starts = []

    async def turn(self, brain, reads=(), rounds=1, fails=False):
        """Run brain.events with a stand-in for the program: `reads` marks the token's record while the program runs."""
        async def start(*_args, env=None, **_kwargs):
            taint = tool_access.resolve(env["JARVIS_TOOL_TOKEN"]).turn_taint
            self.starts.append((taint.tainted, taint.looked_outside, list(taint.sources)))
            if fails:
                raise FileNotFoundError("no program")
            for source in reads[len(self.starts) - 1:len(self.starts)]:
                if source == "own web search":
                    taint.looked_outside = True
                else:
                    taint.mark(source)
            pipe = SimpleNamespace(write=lambda *_: None, write_eof=lambda: None, close=lambda: None, drain=AsyncMock())
            return SimpleNamespace(stdin=pipe, stderr=SimpleNamespace(read=AsyncMock(return_value=b"")), pid=0, returncode=0)

        async def consumed(*_args, **_kwargs):
            yield runs.result(True)

        async def answer():
            return SimpleNamespace(status="answered", answers={"Which": "this"})
        waiting = [[asyncio.ensure_future(answer())] for _ in range(rounds - 1)] + [[]]
        with patch.object(asyncio, "create_subprocess_exec", start), patch.object(brain, "_build_args", lambda *_a, **_k: ["program"]), \
                patch.object(brain, "_consume_process", consumed), patch.object(brain, "_consume_agy", consumed, create=True), \
                patch.object(codex_brain, "_kill_process_tree", AsyncMock(return_value=True)), \
                patch.object(antigravity_brain, "kill_tree", AsyncMock(return_value=True)), \
                patch.object(antigravity_brain.antigravity_cli, "find_antigravity", lambda: "agy"), \
                patch.object(codex_brain.codex_questions, "take", lambda _sid: waiting.pop(0)):
            async for _ in brain.events("Do the work"):
                pass

    def brains(self):
        return (codex_brain.CodexBrain(session_id=self.sid, is_admin=True, agent_id=self.bot),
                antigravity_brain.AntigravityBrain(session_id=self.sid, is_admin=True, agent_id=self.bot))

    async def test_a_turn_given_outside_text_starts_marked_and_the_next_one_clean(self):
        for brain in self.brains():
            with self.subTest(type(brain).__name__):
                self.assertFalse(brain._uses_tool_broker(), "a bot at Full goes the plain way")
                self.starts.clear()
                brain.pending_reference_taint = "result of another card"
                await self.turn(brain)
                self.assertFalse(brain.pending_reference_taint, "taken once")
                await self.turn(brain)
                self.assertEqual(self.starts, [(True, False, ["result of another card"]), (False, False, [])])

    async def test_a_reference_without_a_name_marks_too(self):
        brain = self.brains()[0]
        brain.pending_reference_taint = True
        await self.turn(brain)
        self.assertEqual(self.starts, [(True, False, ["selected reference"])])

    async def test_the_mark_lasts_over_a_question_to_the_person(self):
        for brain in self.brains():
            with self.subTest(type(brain).__name__):
                self.starts.clear()
                await self.turn(brain, reads=["an email"], rounds=2)      # read in the first round
                await self.turn(brain, rounds=2)
                self.assertEqual([s[0] for s in self.starts], [False, True, False, False])
                self.starts.clear()
                await self.turn(brain, reads=["own web search"], rounds=2)
                self.assertEqual([s[:2] for s in self.starts], [(False, False), (False, True)])

    async def test_a_backup_model_starts_with_the_mark_the_first_one_took(self):
        from services import bot_model_turn
        first, second = self.brains()
        first.pending_reference_taint = "result of another card"
        chosen = next(kind for kind in vars(bot_model_turn).values() if isinstance(kind, type) and "_next" in vars(kind))
        wrapper = chosen.__new__(chosen)
        wrapper.actual, wrapper._started = first, False
        seen = []

        async def opened(_entry):
            wrapper.actual = second

        async def begins(*_a, **_k):
            seen.append(second.pending_reference_taint)
            yield runs.result(True)

        async def fails(*_a, **_k):
            codex_brain.take_input_mark(first, TurnTaint())
            raise FileNotFoundError("no program")
            yield
        with patch.object(chosen, "_next", lambda *_: {"key": "second"}), patch.object(chosen, "_open", lambda _self, entry: opened(entry)), \
                patch.object(first, "events", fails), patch.object(second, "events", begins), patch.object(first, "disconnect", AsyncMock()), \
                patch.object(bot_model_turn, "not_started", lambda _e: True):
            async for _ in wrapper.events("Do the work"):
                pass
        self.assertEqual(seen, ["result of another card"])


class ClaudeProxy(ApprovalCase):
    """A bot's connector calls on Claude: judged with the record of the turn the bot is in."""

    def setUp(self):
        super().setUp()
        self.bot = make_bot("Ada")
        self.sid = make_thread(self.bot)
        self.turn = TurnTaint(session_id=self.sid)
        self.first = tool_access.issue_proxy(self.sid, True, self.bot, "m", None, turn=self.turn)
        self.addCleanup(tool_access.end_proxy, self.first)
        self.token = self.first

    def request(self):
        return SimpleNamespace(client=SimpleNamespace(host="127.0.0.1"), headers={"X-JARVIS-Tool-Token": self.token})

    def judged(self):
        return tool_routes._context(self.request()).turn_taint

    async def renew(self):
        self.token = (await tool_routes.proxy_renew(self.request()))["token"]

    def new_turn(self):
        self.turn.reset()
        tool_access.new_turn(self.first)

    async def test_what_the_turn_read_counts_for_a_connector_call_also_after_a_renewal(self):
        self.assertFalse(self.judged().tainted)
        self.turn.mark("an email")
        self.turn.conversations["<m1>"] = {"pat@example.com"}
        self.assertTrue(self.judged().tainted)
        self.assertEqual(self.judged().conversations, {"<m1>": {"pat@example.com"}})
        await self.renew()
        self.assertTrue(self.judged().tainted)
        self.new_turn()
        self.assertFalse(self.judged().tainted, "the next turn is clean")
        self.turn.mark("a web page")
        self.assertTrue(self.judged().tainted)

    async def test_what_a_connector_returned_stays_with_the_turn_over_a_renewal(self):
        self.judged().mark("MCP result: list_issues")
        await self.renew()
        self.assertTrue(self.judged().tainted)
        self.new_turn()
        await self.renew()
        self.assertFalse(self.judged().tainted, "a renewal in a later, clean turn starts clean, as before")

    async def test_a_clean_turn_is_judged_as_before(self):
        self.judged().mark(tool_access.CATALOG)
        self.new_turn()
        self.assertTrue(self.judged().tainted, "as before: until the token is renewed")
        await self.renew()
        self.assertFalse(self.judged().tainted)

    async def test_reads_that_failed_may_run_again_in_the_next_turn_after_a_renewal(self):
        await self.renew()
        self.judged().failed_reads["x"] = "no"
        self.new_turn()
        self.assertEqual(self.judged().failed_reads, {})

    async def test_the_end_of_the_brain_ends_every_token_of_its_proxy(self):
        await self.renew()
        tool_access.end_proxy(self.first)
        self.assertIsNone(tool_access.resolve(self.token))

    async def test_the_brain_gives_its_own_record(self):
        from core import bot_tool_catalog
        from core.brain import Brain
        brain = Brain(agent_id=self.bot, session_id=self.sid, is_admin=True)
        given = {}
        config = ([], [], {bot_tool_catalog.PROXY_SERVER: {"command": "x"}})
        with patch.object(brain, "_tool_config", lambda: config), \
                patch.object(tool_access, "issue_proxy", lambda *a, **k: given.update(k) or "token"):
            brain._options()
        self.assertIs(given["turn"], brain.turn_taint)


if __name__ == "__main__":
    unittest.main()
