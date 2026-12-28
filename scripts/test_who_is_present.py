"""Whether the person is there for a tool call (services/chat_settings.py watched): they sent the message that this very
turn answers, in their own chat. The server knows it from where the turn began (services/chat_live.py start `person_here`)
and keeps it on the run, so the answer is the same for every model, however its tool calls come back: in the turn itself (an
API or local model), from a Claude connection opened in an earlier turn, through a Codex app turn, or with a command line's
token (Codex, Antigravity). Not known is not present. Whole turns with a pretend model; no model is called.

Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_who_is_present.py
"""
import asyncio
import contextvars
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_chat_bot import Turns as WholeTurns  # noqa: E402

from core import codex_app_turn, external_brain, job_origin, runs, session_manager_store as store, task_scope, tool_access, tool_registry  # noqa: E402
from core.bot_automation_tools import trusted_context  # noqa: E402
from routes import chat_routes, tool_routes  # noqa: E402
from services import agent_calls, bot_chat_service, chat_family, chat_live, chat_service, chat_settings  # noqa: E402
from services.agent_service import agent_service  # noqa: E402

for name in [n for n in dir(WholeTurns) if n.startswith("test_")]:
    setattr(WholeTurns, name, None)      # its own suite runs those

BRAINS = ("API", "Claude", "Codex app", "Codex or Antigravity command line")


def contexts(sid, agent_id=None):
    """The context of a tool call as each kind of model's own path makes it."""
    brain = SimpleNamespace(session_id=sid, is_admin=True, agent_id=agent_id, model="m", read_only=False, integration_ids=None,
                            allow_user_tab_source=False, turn_taint=None, helper=False)
    token = tool_access.issue(sid, True, agent_id, "m")
    request = SimpleNamespace(client=SimpleNamespace(host="127.0.0.1"), headers={"X-JARVIS-Tool-Token": token})
    made = (external_brain.ExternalBrain._context(brain), tool_registry.ToolContext(session_id=sid, is_admin=True, agent_id=agent_id),
            codex_app_turn.Broker(brain).ctx, tool_routes._context(request))
    return dict(zip(BRAINS, made))


class Present(WholeTurns):
    def setUp(self):
        super().setUp()
        self.seen, self.kept, self.ask = [], [], chat_settings.watched
        for unattended in (True, False):
            context = contextvars.copy_context()
            context.run(chat_service.UNATTENDED_TURN.set, unattended)
            self.kept.append(context)

        case = self

        class Brain:
            async def events(self, prompt, **_):
                sid = case.answering
                made = contexts(sid, chat_service._turn_session(sid).get("agent_id"))
                said = {name: case.ask(ctx) for name, ctx in made.items() if name != "Claude"}
                claude = {context.run(case.ask, made["Claude"]) for context in case.kept}     # opened in a turn of either kind
                case.assertEqual(len(claude), 1, "a Claude connection answers for the turn that it is in")
                request = made["Codex or Antigravity command line"]
                said["Codex or Antigravity command line"] = contextvars.Context().run(case.ask, request)      # a web request of its own
                case.seen.append({**said, "Claude": claude.pop()})
                case.late = made
                yield runs.text("Done.")
                yield runs.result(True)

            async def cancel(self):
                return SimpleNamespace(confirmed=True, how="test")

        async def get_brain(session_id, endpoint, is_admin=False):
            self.answering = session_id
            return Brain(), False
        patcher = patch.object(chat_service, "_get_brain", get_brain)
        patcher.start()
        self.addCleanup(patcher.stop)

    def all_say(self, expected, turns=1):
        self.assertEqual(self.seen, [dict.fromkeys(BRAINS, expected)] * turns)
        self.seen.clear()

    def turn(self, start):
        """One turn from `start`, to its end."""
        async def whole():
            start()
            for _ in range(400):
                if not chat_live._tasks and not chat_family._delivering:
                    break
                await asyncio.sleep(.02)
        asyncio.run(whole())

    def test_their_own_message(self):
        def work():
            self.assertEqual(self.send().status_code, 200)
            self.settle()
            self.all_say(True)
            with patch.object(chat_routes, "phone_device", return_value={"id": "phone"}):
                self.send()
                self.settle()
            self.all_say(True)
            self.join(self.sid)     # a bot answers here
            self.send()
            self.settle()
            self.all_say(True)
        self.run_client(work)

    def test_a_turn_nobody_sent_just_now(self):
        self.turn(lambda: chat_family._start_turn(self.sid, "(From Kairos) Go on", report_to=None, extra={}))
        self.all_say(False)
        start = lambda **how: self.turn(lambda: chat_live.start(self.sid, "Go on", [], True, "", [], user="rowan", **how))     # noqa: E731
        for how in ({}, {"persons_job": True}, {"by_hand": True}, {"from_phone": True}, {"unattended": True, "person_here": True},
                    {"person_here": "yes"}):
            with self.subTest(how):
                start(**how)
                self.all_say(False)
        start(person_here=True)
        self.all_say(True)

    def test_a_chat_that_is_not_theirs_to_be_in(self):
        for mark in ({"agent_unattended": True}, {"thread": {"opened_by": "task"}}, {"thread": {"opened_by": "handoff"}},
                     {"thread": {"opened_by": "routine"}}, {"thread": {"opened_by": "room"}}):
            with self.subTest(mark):
                sid = self.chat()
                store.update_document(sid, lambda doc: doc.update(mark))
                self.turn(lambda: chat_live.start(sid, "Go on", [], True, "", [], user="rowan", person_here=True))
                self.all_say(False)

    def test_a_call_in_the_chat_once_they_have_spoken(self):
        for said, expected in ((["Make it longer"], True), ([], False)):
            with self.subTest(said):
                call = {"id": "c", "parent_id": self.sid, "owner": "rowan", "jobs": [], "ended": False,
                        "messages": [{"role": "user", "content": text} for text in said]}
                with patch.object(agent_calls, "_save"), patch.object(agent_calls, "_keep", lambda work: work.close()):
                    self.turn(lambda: agent_calls._delegate_to_chat(call, "Work", "Make replies longer", "k"))
                self.all_say(expected)

    def test_after_the_turn_and_in_another_one(self):
        """What is left of a turn (a program still running, a kept token) does not count, whoever writes next."""
        own = lambda **how: self.turn(lambda: chat_live.start(self.sid, "Hello", [], True, "", [], user="rowan", **how))    # noqa: E731
        own(person_here=True)
        self.all_say(True)
        old = self.late
        self.assertEqual([name for name, ctx in old.items() if self.ask(ctx)], [])
        ask, self.ask = self.ask, lambda ctx: ask(old["Codex app"]) or ask(old["Codex or Antigravity command line"])
        own(person_here=True)
        self.all_say(False)

    def test_work_that_is_not_the_chats_own_turn(self):
        run = runs.RunContext("chat", session_id=self.sid, person_here=True)
        there = lambda ctx: chat_settings.watched(ctx)      # noqa: E731
        ctx = tool_registry.ToolContext(session_id=self.sid)
        import dataclasses
        with patch.dict(runs._BY_SESSION, {self.sid: run}):
            self.assertTrue(there(ctx))
            for other in ({"task_id": "t"}, {"source_card_id": "c"}, {"helper": True}, {"session_id": None}, {"session_id": "gone"},
                          {"assignment_run_id": "another"}):
                self.assertFalse(there(dataclasses.replace(ctx, **other)), other)
            token = task_scope._current.set({"active": True})
            self.assertFalse(there(ctx), "inside a task")
            task_scope._current.reset(token)
        for surface in ("task", "handoff", ""):
            with patch.dict(runs._BY_SESSION, {self.sid: runs.RunContext(surface, session_id=self.sid, person_here=True)}):
                self.assertFalse(there(ctx), surface)
        self.assertFalse(there(ctx), "no run is known")

    def test_a_message_that_waited(self):
        """A chat's bot was busy, or a bot's conversation was: the person may have gone long since."""
        with patch.object(chat_live, "start", return_value={"turn_id": "t"}) as start, patch.object(bot_chat_service, "_runtime"):
            for payload in ({"by_hand": True}, {"from_phone": True}, {"persons_job": True}):
                bot_chat_service._launch("rowan", "s", {"id": "b"}, {"text": "Hi", **payload}, 0, "g", "")
                self.assertIsNot(start.call_args.kwargs.get("person_here"), True, payload)
            bot_chat_service._launch("rowan", "s", {"id": "b"}, {"text": "Hi"}, 0, "g", "", person_here=True)
            self.assertIs(start.call_args.kwargs["person_here"], True)

    def bots_chat(self):
        chat = self.chat()
        agent_service.make_agent_chat(chat, agent_service.get(self.pia))
        store.update_document(chat, lambda doc: doc.update(owner_user="rowan"))
        return chat

    @staticmethod
    def leaf(chat):
        from core import bot_message_tree
        return bot_message_tree.ensure(chat)["thread"]["active_leaf_id"]

    def test_a_bots_conversation(self):
        with patch.object(chat_live, "start", return_value={"turn_id": "t"}) as start, patch.object(bot_chat_service, "_runtime"):
            for n, (mark, expected) in enumerate((({"by_hand": True}, True), ({"by_phone": True}, True), ({"from_phone": True}, True),
                                                  ({}, False), ({"persons_job": True}, False))):
                with self.subTest(mark):
                    chat = self.bots_chat()
                    start.reset_mock()
                    body = {"text": "Hi", "send_id": f"send-{n}-1234", "expected_leaf_id": self.leaf(chat), **mark}
                    asyncio.run(bot_chat_service.send("rowan", chat, body))
                    start.assert_called_once()
                    self.assertIs(start.call_args.kwargs.get("person_here", False), expected)
                    chat_service.release_session(chat)
                    from core import bot_chat_store
                    bot_chat_store.fail_dispatch(chat, start.call_args.kwargs["turn_id"])

    def test_a_goals_next_step_and_what_kairos_sends_a_bot(self):
        chat = self.bots_chat()
        bot = agent_service.get(self.pia)
        with patch.object(chat_live, "start", return_value={"turn_id": "t"}) as start, patch.object(bot_chat_service, "_runtime"):
            payload = {**bot_chat_service._clean_payload({"text": "Go on", "send_id": "step-1234", "expected_leaf_id": self.leaf(chat),
                                                           "by_hand": True}), "mode": "goal-step"}
            bot_chat_service._admit("rowan", chat, bot, payload, "", direct_only=True)
            self.assertIsNot(start.call_args.kwargs.get("person_here"), True)
        chat_service.release_session(chat)


class RoutineTools(Present):
    """The bot's own routines are changed only in a conversation the person started or a job of theirs, on any model
    (core/bot_automation_tools.py): the run id that Codex and command lines carry is that of this very turn."""

    def test_same_answer_on_every_model(self):
        chat = self.bots_chat()
        self.ask = lambda ctx: trusted_context(ctx).unattended
        self.turn(lambda: chat_live.start(chat, "Hello", [], True, "", [], user="rowan", person_here=True))
        self.all_say(False)
        store.update_document(chat, lambda doc: doc.update(agent_unattended=True))
        self.turn(lambda: chat_live.start(chat, "Hello", [], True, "", [], user="rowan"))
        self.all_say(True)
        store.update_document(chat, lambda doc: doc.update(agent_unattended=False))
        old = self.late["Codex app"]
        self.assertTrue(trusted_context(old).unattended, "that turn is over")


for name in [n for n in dir(Present) if n.startswith("test_") and n in vars(Present)]:
    setattr(RoutineTools, name, None)


if __name__ == "__main__":
    unittest.main()
