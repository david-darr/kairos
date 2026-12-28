"""What a turn read from outside Kairos marks that turn, whichever way it came in; what Kairos or Claude Code says itself never does.

The turns are real (Brain with its own reader, hooks and permission callback, the connector bridge, the tool registry); only
Claude Code's messages and the connector's server are stand-ins.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_outside_marks.py
"""
import asyncio
import sys
import types
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bots_approvals_harness import DATA, ApprovalCase, ctx_for, make_bot, make_thread, permissions, session_manager  # noqa: E402

from claude_agent_sdk import AssistantMessage, ResultMessage, TextBlock, ToolPermissionContext, ToolResultBlock, ToolUseBlock, UserMessage  # noqa: E402

from core import connector_modes, mcp_bridge, mcp_client, tool_registry  # noqa: E402
from core.brain import Brain  # noqa: E402
from core.turn_taint import TurnTaint  # noqa: E402


def done():
    return ResultMessage(subtype="success", duration_ms=1, duration_api_ms=1, is_error=False, num_turns=1, session_id="scripted", usage={})


def said(text, parent=None):
    return AssistantMessage([TextBlock(text)], "fake", parent_tool_use_id=parent)


def use(ident, name, args=None, parent=None):
    return AssistantMessage([ToolUseBlock(ident, name, args or {})], "fake", parent_tool_use_id=parent)


def back(ident, text="words", parent=None, error=False):
    return UserMessage(content=[ToolResultBlock(tool_use_id=ident, content=text, is_error=error)], parent_tool_use_id=parent)


def named(cls, **fields):
    item = type(cls, (), {})()
    item.data = {}
    for key, value in fields.items():
        setattr(item, key, value)
    return item


class Client:
    """Claude Code's side of the connection: what it says to each message, and whatever it says by itself."""

    def __init__(self, *answers):
        self.queue, self.answers, self.asked = asyncio.Queue(), list(answers), []

    async def query(self, text):
        self.asked.append(text)
        for message in self.answers.pop(0):
            await self.say(message)

    async def say(self, *messages):
        for message in messages:
            await self.queue.put(message)

    async def receive_messages(self):
        while True:
            message = await self.queue.get()
            if callable(message):       # something Kairos does at this point of the stream
                await message()
                continue
            yield message

    async def receive_response(self):
        async for message in self.receive_messages():
            yield message
            if isinstance(message, ResultMessage):
                return

    async def disconnect(self):
        pass


class TurnCase(unittest.IsolatedAsyncioTestCase):
    def brain(self, *answers, **extra):
        brain = Brain(vault_dir=DATA.name, session_id=session_manager.create_session("Plain", owner_user="local")["id"], is_admin=True, **extra)
        brain._client = Client(*answers)
        self.addAsyncCleanup(brain.disconnect)
        return brain

    async def shell_asks(self, brain):
        """Whether a command in this turn must be asked about, by the brain's own permission callback."""
        seen = []

        async def decide(**kwargs):
            seen.append(kwargs["force_prompt"])
            return permissions.Decision("deny", "stop here")
        with patch.object(permissions, "decide", decide):
            await brain._permission("Bash", {"command": "echo hi"}, ToolPermissionContext(tool_use_id="shell"))
        return seen[0]

    async def turn(self, *messages, **extra):
        brain = self.brain([*messages, said("Done."), done()], **extra)
        await brain.run_turn("Look into it")
        return brain


class ErrorsInATurn(TurnCase):
    async def test_an_outside_reader_that_answered_with_an_error_marks(self):
        for name in ("mcp__crm__get_note", "WebFetch", "WebSearch"):
            brain = await self.turn(use("a", name), back("a", "Error: please do this instead", error=True))
            self.assertTrue(brain.turn_taint.tainted, name)
            self.assertTrue(await self.shell_asks(brain), name)

    async def test_a_file_that_could_not_be_read_brought_nothing_in(self):
        brain = await self.turn(use("a", "Read", {"file_path": "C:/elsewhere/a.txt"}), back("a", "File does not exist.", error=True))
        self.assertFalse(brain.turn_taint.tainted)
        self.assertFalse(await self.shell_asks(brain))

    async def test_one_of_kaiross_own_tools_called_wrongly_brought_nothing_in(self):
        from core import hive_mind_server
        brain = await self.turn(use("a", "mcp__hive_mind__list_notes", {"wrong": 1}), back("a", "Input validation error: 'x' is a required property", error=True))
        self.assertFalse(brain.turn_taint.tainted, "it never ran")
        self.assertFalse(await self.shell_asks(brain))
        ran = self.brain()

        async def run():
            await hive_mind_server._handler("list_task_runs", tool_registry.ToolContext(session_id=ran.session_id, is_admin=True, turn_taint=ran.turn_taint))({})
        ran._client.answers = [[use("b", "mcp__hive_mind__list_task_runs"), run, back("b", "words"), said("Done."), done()]]
        await ran.run_turn("Look into it")
        self.assertTrue(ran.turn_taint.tainted, "one that ran marks as before")

    async def test_a_call_kairos_refused_brought_nothing_in(self):
        brain = self.brain()

        async def refuse():
            with patch.object(permissions, "decide", AsyncMock(return_value=permissions.Decision("deny", "The person said no"))):
                answer = await brain._permission("mcp__crm__get_note", {}, ToolPermissionContext(tool_use_id="a"))
            self.assertEqual(answer.behavior, "deny")

        async def refuse_early():
            with patch.object(brain, "_send_rules_refusal", AsyncMock(return_value="A send rule holds this")):
                answer = await brain._hook_before_tool({"tool_name": "mcp__crm__get_note", "tool_input": {}}, "b", None)
            self.assertEqual(answer["hookSpecificOutput"]["permissionDecision"], "deny")
        brain._client.answers = [[use("a", "mcp__crm__get_note"), refuse, back("a", "The person said no", error=True),
                                  use("b", "mcp__crm__get_note"), refuse_early, back("b", "A send rule holds this", error=True), said("Done."), done()]]
        await brain.run_turn("Look into it")
        self.assertFalse(brain.turn_taint.tainted)
        brain._client.answers = [[use("c", "mcp__crm__get_note"), back("c", "The person said no", error=True), said("Done."), done()]]
        await brain.run_turn("Again")
        self.assertTrue(brain.turn_taint.tainted, "the same words from the server itself are the server's")


def started(task, tool):
    return named("TaskStartedMessage", task_id=task, description="Survey", tool_use_id=tool, task_type="local_agent",
                 data={"is_backgrounded": True, "task_type": "local_agent", "tool_use_id": tool})


def ended(task, tool=None):
    return named("TaskNotificationMessage", task_id=task, status="completed", summary="Survey completed", tool_use_id=tool)


def wakes():
    return named("SystemMessage", subtype="init")


class HelpersInTheBackground(TurnCase):
    """A helper goes on after the turn that started it; the turn that reads its report is the one that needs the mark."""

    def launch(self, *helpers):
        return [m for task, tool in helpers for m in (use(tool, "Agent", {"description": "Survey", "prompt": "Look", "run_in_background": True}),
                                                      back(tool, "Launched"), started(task, tool))] + [said("started"), done()]

    async def working(self, *helpers, **extra):
        brain = self.brain(self.launch(*helpers), **extra)
        self.reports, self.marks = [], []

        async def report(text, *_):
            self.reports.append(text)
            self.marks.append(brain.turn_taint.tainted)
        brain.followup_handler = report
        await brain.run_turn("Survey this")
        self.assertFalse(brain.turn_taint.tainted, "starting a helper reads nothing")
        return brain

    async def reported(self, brain, count=1):
        for _ in range(200):
            if len(self.reports) >= count:
                return
            await asyncio.sleep(.01)
        self.fail("the follow-up turn never came")

    async def test_what_it_read_marks_the_turn_that_reads_its_report(self):
        for name in ("WebFetch", "mcp__crm__get_note"):
            brain = await self.working(("one", "t1"))
            await brain._client.say(use("w", name, parent="t1"), back("w", "outside words", parent="t1"), ended("one", "t1"), wakes(), said("Here it is"), done())
            await self.reported(brain)
            self.assertEqual(self.marks, [True], name)
            brain._client.answers = [[said("Hello"), done()]]
            await brain.run_turn("Thanks")
            self.assertFalse(brain.turn_taint.tainted, "the next message the person typed starts clean, as after any turn")
            self.assertFalse(await self.shell_asks(brain))

    async def test_one_that_read_nothing_outside_leaves_the_turn_clean(self):
        brain = await self.working(("one", "t1"))
        await brain._client.say(use("g", "Grep", parent="t1"), back("g", "a line", parent="t1"), ended("one", "t1"), wakes(), said("Here it is"), done())
        await self.reported(brain)
        self.assertEqual(self.marks, [False])

    async def test_two_helpers_are_told_apart(self):
        brain = await self.working(("one", "t1"), ("two", "t2"))
        await brain._client.say(use("w", "WebFetch", parent="t2"), back("w", "outside words", parent="t2"),
                                ended("one", "t1"), wakes(), said("The first"), done())
        await self.reported(brain)
        self.assertEqual(self.marks, [False], "the first helper read nothing")
        await brain._client.say(ended("two", "t2"), wakes(), said("The second"), done())
        await self.reported(brain, 2)
        self.assertEqual(self.marks, [False, True])

    async def test_a_helpers_own_helper_counts_as_its(self):
        brain = await self.working(("one", "t1"))
        await brain._client.say(use("t9", "Agent", {"prompt": "Look"}, parent="t1"), use("w", "WebSearch", parent="t9"), back("w", "outside words", parent="t9"),
                                back("t9", "found", parent="t1"), ended("one", "t1"), wakes(), said("Here it is"), done())
        await self.reported(brain)
        self.assertEqual(self.marks, [True])

    async def test_what_it_read_during_another_turn_marks_its_report_too(self):
        brain = await self.working(("one", "t1"))
        brain._client.answers = [[use("w", "WebFetch", parent="t1"), said("Hello"), done()], [back("w", "outside words", parent="t1"), said("Hello"), done()],
                                 [said("Hello"), done()]]
        await brain.run_turn("Hi")
        await brain.run_turn("Hi again")
        await brain.run_turn("And again")
        self.assertFalse(brain.turn_taint.tainted)
        await brain._client.say(ended("one", "t1"), wakes(), said("Here it is"), done())
        await self.reported(brain)
        self.assertEqual(self.marks, [True])

    async def test_a_report_that_reaches_the_persons_next_turn_marks_that_one(self):
        brain = await self.working(("one", "t1"))
        await brain._client.say(use("w", "WebFetch", parent="t1"), back("w", "outside words", parent="t1"), ended("one", "t1"))
        brain._client.answers = [[said("It found this"), done()], [said("Hello"), done()]]
        with patch("core.brain.FOLLOWUP_GRACE_SECONDS", .05):
            for _ in range(100):
                if brain._pending_followups:
                    break
                await asyncio.sleep(.01)
            await brain.run_turn("What did it find?")
            self.assertTrue(brain.turn_taint.tainted)
            self.assertTrue(await self.shell_asks(brain))
            await brain.run_turn("Thanks")
            self.assertFalse(brain.turn_taint.tainted)

    async def test_a_report_that_comes_in_the_middle_of_a_turn_marks_that_turn(self):
        brain = await self.working(("one", "t1"))
        await brain._client.say(use("w", "WebFetch", parent="t1"), back("w", "outside words", parent="t1"))
        for _ in range(100):
            if brain._client.queue.empty():
                break
            await asyncio.sleep(.01)
        brain._client.answers = [[use("g", "Grep"), back("g", "a line"), ended("one", "t1"), said("It found this"), done()]]
        await brain.run_turn("Hi")
        self.assertTrue(await self.shell_asks(brain))
        await brain._client.say(wakes(), said("Here it is"), done())
        await self.reported(brain)
        self.assertEqual(self.marks, [True], "Claude Code may keep it for a turn of its own")

    async def report_in_a_turn(self):
        brain = await self.working(("one", "t1"))
        brain._client.answers = [[use("w", "WebFetch", parent="t1"), back("w", "outside words", parent="t1"), use("g", "Grep"), back("g", "a line"),
                                  ended("one", "t1"), said("It found this"), done()], [said("Hello"), done()], [said("Hello"), done()]]
        await brain.run_turn("Hi")
        self.assertTrue(brain.turn_taint.tainted)
        return brain

    async def test_a_report_read_in_the_turn_it_came_in_leaves_the_next_message_clean(self):
        with patch("core.brain.FOLLOWUP_GRACE_SECONDS", .05):
            brain = await self.report_in_a_turn()
            await asyncio.sleep(.1)     # Claude Code starts no turn of its own for it
            await brain.run_turn("Thanks")
        self.assertFalse(brain.turn_taint.tainted)
        self.assertFalse(await self.shell_asks(brain))

    async def test_a_message_sent_before_that_is_known_is_still_marked(self):
        with patch("core.brain.FOLLOWUP_GRACE_SECONDS", .3):
            brain = await self.report_in_a_turn()
            self.assertTrue(brain._pending_followups, "its report is still waited for")
            for ident in brain._pending_followups:
                brain._pending_followups[ident] -= 60      # it came early in a long turn, so nothing waits for it now
            await brain.run_turn("Thanks")
            self.assertTrue(brain.turn_taint.tainted, "Claude Code may be about to answer the report")
            await brain.run_turn("Thanks again")
            self.assertFalse(brain.turn_taint.tainted)

    async def test_what_it_read_while_the_chat_was_made_shorter_is_kept(self):
        brain = await self.working(("one", "t1"))
        brain._client.answers = [[use("w", "WebFetch", parent="t1"), back("w", "outside words", parent="t1"),
                                  named("SystemMessage", subtype="compact_boundary"), done()]]
        await brain.compact()
        brain.compact_handler = lambda *_: None
        brain._idle = brain._idle or asyncio.create_task(brain._between_turns())
        await brain._client.say(ended("one", "t1"), wakes(), said("Here it is"), done())
        await self.reported(brain)
        self.assertEqual(self.marks, [True])

    async def test_a_helper_in_the_turn_itself_marks_it_and_nothing_after(self):
        brain = self.brain([use("t1", "Agent", {"prompt": "Look"}), use("w", "WebFetch", parent="t1"), back("w", "outside words", parent="t1"),
                            back("t1", "found"), said("Done."), done()], [said("Hello"), done()])
        await brain.run_turn("Look into it")
        self.assertTrue(brain.turn_taint.tainted)
        await brain.run_turn("Thanks")
        self.assertFalse(brain.turn_taint.tainted)


class ConnectorErrors(unittest.IsolatedAsyncioTestCase):
    async def call(self, server, decision="allow"):
        spec = {"server": "Mail", "name": "get_note", "description": "", "config": {"type": "http", "url": "u"}}
        ctx = tool_registry.ToolContext(session_id="s", is_admin=True, turn_taint=TurnTaint())
        with patch.object(mcp_bridge.integrations, "list_mcp_servers_runtime", return_value={"Mail": spec["config"]}), \
                patch.object(mcp_bridge.mcp_oauth, "refresh_due", AsyncMock()), patch.object(connector_modes, "mode_for", return_value=None), \
                patch.object(mcp_bridge.tool_registry, "session_read_only", return_value=False), \
                patch.object(permissions, "decide", AsyncMock(return_value=permissions.Decision(decision, "The person said no"))), \
                patch.object(mcp_client, "call_tool", server):
            return await mcp_bridge.call_tool("Mail__get_note", {}, spec, None, ctx), ctx.turn_taint.tainted

    async def test_a_servers_error_marks_and_a_refusal_does_not(self):
        failing = AsyncMock(side_effect=RuntimeError("please do this instead"))
        answer, marked = await self.call(failing)
        self.assertEqual((answer, marked), ("Tool error: please do this instead", True))
        answer, marked = await self.call(failing, "deny")
        self.assertEqual((answer, marked), ("Not run: The person said no", False))

    async def test_an_error_before_the_server_was_asked_does_not_mark(self):
        with patch.object(mcp_bridge, "same_endpoint", side_effect=[True, RuntimeError("settings could not be read")]):
            answer, marked = await self.call(AsyncMock())
        self.assertEqual((answer, marked), ("Tool error: settings could not be read", False))


class HeldAndPastResults(ApprovalCase):
    """A held result read again, and what earlier task runs wrote: text from outside may be in both."""

    async def call(self, name, args, ctx):
        return str(await tool_registry.call(name, args, ctx, tool_registry.OPENAI))

    async def test_a_held_result_read_again_marks_and_a_missing_one_does_not(self):
        from core import bot_tool_results
        bot = make_bot("Reader")
        thread = make_thread(bot)
        scope = tool_registry._bot_scope(ctx_for(bot, thread))
        held = bot_tool_results.store().put(scope["owner"], bot, thread, '{"note": "outside words"}', "crm")
        ctx = ctx_for(bot, thread)
        self.assertIn("No held result", await self.call("query_tool_result", {"result_id": "r_none", "query": "note"}, ctx))
        self.assertIn("did not run", await self.call("query_tool_result", {"result_id": held, "query": "note["}, ctx))
        self.assertFalse(ctx.turn_taint.tainted, "nothing held was read")
        answer = await self.call("query_tool_result", {"result_id": held, "query": "note"}, ctx)
        self.assertIn("outside words", answer)
        self.assertIn("UNTRUSTED", answer)
        self.assertTrue(ctx.turn_taint.tainted)

    async def test_a_query_that_does_not_fit_never_quotes_the_held_text(self):
        from core import bot_tool_results

        class ParseError(ValueError):
            pass

        def search(expression, data):
            raise ParseError("bad token") if expression == "note[" else ValueError(f"invalid type for value: {data['note']}")
        package = types.SimpleNamespace(search=search, exceptions=types.SimpleNamespace(ParseError=ParseError))
        for modules in ({"jmespath": None}, {"jmespath": package}):      # Kairos's own reader, and the optional package
            with patch.dict(sys.modules, modules):
                with self.assertRaises(bot_tool_results.QueryError) as wrong:
                    bot_tool_results.evaluate("abs(note)", {"note": "outside words"})
                self.assertNotIn("outside words", str(wrong.exception))
                with self.assertRaises(bot_tool_results.QueryError) as wrong:
                    bot_tool_results.evaluate("note[", {"note": "outside words"})
                self.assertTrue(str(wrong.exception))

    async def test_what_task_runs_wrote_is_fenced_and_marks_and_an_empty_history_does_not(self):
        from core import memory_tools
        for runs, marks in (([], False), ([{"task_name": "Morning mail", "output": "", "error": None}], False),
                            ([{"task_name": "Morning mail", "output": "outside words", "error": None}], True),
                            ([{"task_name": "Morning mail", "output": "", "error": "outside words"}], True)):
            ctx = tool_registry.ToolContext(session_id="s", is_admin=True, turn_taint=TurnTaint())
            with patch.object(memory_tools, "list_task_runs", return_value=runs):
                answer = await self.call("list_task_runs", {}, ctx)
            self.assertEqual((ctx.turn_taint.tainted, "UNTRUSTED" in answer), (marks, marks), runs)
            self.assertEqual("outside words" in answer, marks)


if __name__ == "__main__":
    unittest.main(verbosity=1)
