"""Whether a step of Kip's or a bot's counts as asked for by the person: the allow that Kip's full access gives to what they ask
(services/kip_full_access.py person_asked), the reason kept beside a step (core/full_autonomy.py why), and whether a turn starts
as one that read outside content (earlier_outside). The same on every model, however its tool calls come back; a command line
(Codex, Antigravity) calls through a web request of its own, which knows nothing of the turn but its token. Whole turns with a
pretend model that uses a tool; no model is called.

Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_who_asked_for_a_step.py
"""
import asyncio
import dataclasses
import contextvars
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import test_who_is_present as present  # noqa: E402

from core import bot_policy, full_autonomy, host_features, job_origin, permissions, runs, session_manager_store as store, tool_access, tool_registry  # noqa: E402
from core.channels import agent_routing  # noqa: E402
from core.turn_taint import TurnTaint  # noqa: E402
from routes import tool_routes  # noqa: E402
from services import chat_family, chat_live, chat_service, front_desk, kip_full_access  # noqa: E402
from services.agent_service import agent_service  # noqa: E402

COMMAND_LINE = present.BRAINS[-1]


class Case(present.WholeTurns):
    turn = present.Present.turn
    read_outside = False        # whether the pretend model has read a web page before its step

    def setUp(self):
        super().setUp()
        self.kip = front_desk.ensure()["id"]
        agent_service.mutate_bot(self.kip, lambda bot: bot.update(approval_mode="ask"))
        front_desk.save_full_access(True)
        self.main = front_desk.main_thread_id()
        store.update_document(self.main, lambda doc: doc.update(owner_user="rowan"))
        self.said, case = {}, self

        class Brain:
            async def events(self, prompt, **_):
                case.said = await case.use_a_tool(case.answering)
                yield runs.text("Done.")
                yield runs.result(True)

            async def cancel(self):
                return SimpleNamespace(confirmed=True, how="test")

        async def get_brain(session_id, endpoint, is_admin=False):
            self.answering = session_id
            return Brain(), False
        decide = permissions.decide     # nobody answers a card: it waits a moment and is put away
        for item in (patch.object(chat_service, "_get_brain", get_brain),
                     patch.object(permissions, "decide", lambda **how: decide(**{**how, "timeout": 0.05}))):
            item.start()
            self.addCleanup(item.stop)

    async def use_a_tool(self, sid):
        """{brain: whether the step went ahead without a card}, each in the way its calls come back."""
        agent, went = chat_service._turn_session(sid).get("agent_id"), {}
        for name, ctx in present.contexts(sid, agent).items():
            args = {"text": f"By {name}"}
            if name == COMMAND_LINE:
                token = self.token(sid, agent)
                if self.read_outside:
                    tool_access._record(token).mark("a web page")
                request = SimpleNamespace(client=SimpleNamespace(host="127.0.0.1"), headers={"X-JARVIS-Tool-Token": token},
                                          is_disconnected=self.connected)
                work = asyncio.get_running_loop().create_task(tool_routes.call_tool("create_note", request, {"arguments": args}),
                                                              context=contextvars.Context())
                said = str(await work)
            else:
                ctx = dataclasses.replace(ctx, turn_taint=ctx.turn_taint or TurnTaint())
                if self.read_outside:
                    ctx.turn_taint.mark("a web page")
                said = str(await tool_registry.call("create_note", args, ctx, tool_registry.OPENAI))
            went[name] = said
        return {name: "Not run" not in text for name, text in went.items()}

    @staticmethod
    async def connected():
        return False

    @staticmethod
    def token(sid, agent):
        return tool_access.issue(sid, True, agent, "m")

    def start(self, sid=None, **how):
        """One turn of Kip's conversation: {brain: whether its step went ahead without a card}."""
        self.said = {}
        self.turn(lambda: chat_live.start(sid or self.main, "Write it down", [], True, "", [], user="rowan", **how))
        return self.said

    @staticmethod
    def all_say(value):
        return dict.fromkeys(present.BRAINS, value)


class KipsAllow(Case):
    """Kip does without asking what the person asks of him: every turn of a job they started (core/job_origin.py). In a turn that
    Kairos starts by itself he asks, as his level says."""

    THEIRS = (("typed", {"by_hand": True, "person_here": True}), ("from their phone", {"from_phone": True, "person_here": True}),
              ("it had waited", {"unattended": True, "persons_job": True}), ("a goal's step", {"persons_job": True}))
    NOT_THEIRS = (("Kairos starts it", {"unattended": True}), ("a failed turn tried again", {"persons_job": False}), ("not said", {}),
                  ("after a yes to one step", {"unattended": True, "persons_job": job_origin.STEP}))

    def test_only_in_a_job_they_started(self):
        for autonomy in (False, True):
            self.enterContext(patch.dict(host_features.FEATURES, {"full_autonomy": autonomy}))
            for kinds, goes in ((self.THEIRS, True), (self.NOT_THEIRS, False)):
                for name, how in kinds:
                    with self.subTest(name, autonomy=autonomy):
                        self.assertEqual(self.start(**how), self.all_say(goes))

    def test_a_turn_that_read_outside_text_asks_whoever_started_it(self):
        self.read_outside = True
        for name, how in self.THEIRS:
            with self.subTest(name):
                self.assertEqual(self.start(**how), self.all_say(False))

    def test_what_wakes_him(self):
        """A chat he prompted reports back, or an answer from the Inbox goes on: Kairos starts that turn, not the person."""
        self.said = {}
        self.turn(lambda: chat_family._start_turn(self.main, "(From Kairos) The chat has finished.", report_to=None, extra={}))
        self.assertEqual(self.said, self.all_say(False))

    def test_in_a_task_of_his_the_person_can_ask_too(self):
        store.update_document(self.main, lambda doc: doc.update(thread={**(doc.get("thread") or {}), "opened_by": "task"}))
        self.assertEqual(self.start(by_hand=True, person_here=True), self.all_say(True))
        self.assertEqual(self.start(), self.all_say(False))

    def test_a_call_from_somewhere_else(self):
        """No turn is known, it is another kind of work, or the call is left from an earlier turn of the same conversation."""
        from core.tool_registry import ToolContext
        outcome = SimpleNamespace(run=None, route=None, bot_id=self.kip)
        run = runs.RunContext("chat", session_id=self.main, by_hand=True)

        def asked(ctx, surface=None):
            with kip_full_access.turn_of(ctx):
                return kip_full_access.person_asked(outcome, surface or f"chat:{self.main}")
        ctx = ToolContext(session_id=self.main, agent_id=self.kip, turn_taint=TurnTaint())
        with patch.dict(runs._BY_SESSION, {self.main: run}):
            self.assertTrue(asked(ctx))
            self.assertTrue(asked(dataclasses.replace(ctx, assignment_run_id=run.run_id)))
            self.assertFalse(asked(dataclasses.replace(ctx, assignment_run_id="earlier")))
            self.assertFalse(asked(dataclasses.replace(ctx, session_id=self.sid)), "judged for another conversation")
            self.assertFalse(kip_full_access.person_asked(outcome, f"chat:{self.main}"), "outside the doors that judge a call")
        self.assertFalse(asked(ctx), "no turn is known")
        with patch.dict(runs._BY_SESSION, {self.main: runs.RunContext("task", session_id=self.main, by_hand=True)}):
            self.assertFalse(asked(ctx))


class FromAChannel(Case):
    """What the owner writes to Kip on Telegram or Discord. Nobody can answer a card there, so what is not theirs does not run."""

    def say(self, **how):
        self.said = {}
        with patch.object(agent_service, "chat_endpoint", return_value="e"), \
                patch.object(chat_service, "_resolve_endpoint", return_value={"id": "e", "name": "E", "kind": "local", "model": "m"}):
            asyncio.run(agent_routing.direct(agent_service.get(self.kip), "write it down", "conn:made-up", "Telegram", **how))
        return self.said

    def test_the_owners_own_message_goes_ahead_and_no_other(self):
        self.assertEqual(self.say(theirs=True), self.all_say(True))
        self.assertEqual(self.say(theirs=False), self.all_say(False))
        self.assertEqual(self.say(), self.all_say(False), "not said is not theirs")
        self.read_outside = True
        self.assertEqual(self.say(theirs=True), self.all_say(False), "it read a web page first")


class WhyAStepWasTaken(Case):
    """Beside a step in the history and in Kip's activity: "you asked", or that it was his own idea."""

    def test_the_same_word_on_every_model(self):
        async def reasons(sid):
            facts = full_autonomy.Facts(bot_id=self.kip, op=None, session_id=sid, owner="rowan")

            async def why():
                return full_autonomy.why(facts)
            loop = asyncio.get_running_loop()
            return {"in the turn": await why(), "a web request": await loop.create_task(why(), context=contextvars.Context())}
        self.use_a_tool = reasons
        for how, word in (({"unattended": True}, "own"), ({"persons_job": False}, "own"), ({"by_hand": True}, "asked"),
                          ({"unattended": True, "persons_job": True}, "asked")):
            with self.subTest(how):
                self.assertEqual(self.start(**how), {"in the turn": word, "a web request": word})


class OutsideContentEarlier(Case):
    """Asked only where a turn begins, never by a tool call, so every model gets the same answer: a turn nobody typed goes on as
    one that read outside content, in an ordinary chat (UNATTENDED_TURN) and in a bot's (the mark on the message)."""

    def test_a_turn_nobody_typed_keeps_the_mark(self):
        self.enterContext(patch.dict(host_features.FEATURES, {"full_autonomy": True}))
        seen, real = [], full_autonomy.earlier_outside

        def look(sid):
            seen.append(bool(real(sid)))
            return ""

        async def nothing(sid):
            return {}
        self.use_a_tool = nothing
        store.update_document(self.sid, lambda doc: doc.update(outside_read={"reason": "a web page", "messages": ["x"]}))

        class Brain(chat_service.ExternalBrain):
            def __init__(self):
                pass
        with patch.object(full_autonomy, "earlier_outside", look), \
                patch.object(chat_service, "ExternalBrain", object):    # the pretend model counts as one that takes the mark
            for how, marked in (({"unattended": True}, True), ({"person_here": True}, False)):
                with self.subTest(how):
                    self.start(self.sid, **how)
                    self.assertEqual(seen, [marked])
                    seen.clear()


if __name__ == "__main__":
    unittest.main()
