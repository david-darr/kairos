"""What a bot is told under full_autonomy, and what is written down afterwards: the prompt never tells a Full bot or Kip
to ask before acting, each action carries why it was done, a parked step says it waits, and a change with an Undo carries
its receipt. With the feature off every sentence is today's.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_full_autonomy_words.py"""
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_full_autonomy_gate as base  # noqa: E402

from core import bot_policy, front_desk_tools, full_autonomy as fa, tool_registry  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from services import (chat_service, front_desk, front_desk_onboarding, front_desk_panel, front_desk_tasks,  # noqa: E402
                      front_desk_watch, kip_full_access)
from services.agent_service import agent_service, identity_block  # noqa: E402

ASKS = ("agent_ask when you need a decision", "ask first, even here", "always asks", "let the person approve it",
        "approval card is the confirmation", "cannot start or route it", "a step that asks may not run")


class WordsCase(base.GateCase):
    def setUp(self):
        super().setUp()
        for item in (patch.object(front_desk_watch, "DIRECTORY", base.os.path.join(self.dir.name, "watch")),):
            item.start()
            self.addCleanup(item.stop)
        self.kip = front_desk.ensure()["id"]
        self.main = front_desk.main_thread_id()


class Words(WordsCase):
    def block(self, bot, sid=None, **kw):
        return identity_block(agent_service.get(bot), "", session_id=sid, **kw)

    def test_no_line_tells_a_full_bot_or_kip_to_ask(self):
        for text in (self.block(self.bot, self.sid, chat=True), self.block(self.bot, unattended=True),
                     self.block(self.kip, self.main, chat=True), self.block(self.kip, unattended=True)):
            self.assertIn("Decide, do it, then say what you did", text)
            for line in ASKS:
                self.assertNotIn(line, text)

    def test_every_kip_line_is_really_in_his_instructions(self):
        for old, new in fa.KIP_LINES:
            self.assertIn(old, front_desk.FRONT_DESK_SOUL)
            self.assertIn(new, self.block(self.kip, self.main, chat=True))

    def test_the_other_levels_and_a_read_and_draft_run_are_told_what_they_were(self):
        told = {}
        for on in (False, True):
            self.on = on
            told[on] = []
            for mode in ("ask", "edits", "auto", "custom"):
                base.set_mode(self.bot, mode)
                told[on] += [self.block(self.bot, self.sid, chat=True), self.block(self.bot, unattended=True)]
            base.set_mode(self.bot, "full")
            told[on].append(self.block(self.bot, unattended=True, access="read-and-draft"))
        self.assertEqual(told[False], told[True])

    def test_off_everything_reads_as_before(self):
        self.on = False
        self.assertIn("ask first, even here", self.block(self.bot, self.sid, chat=True))
        self.assertIn("let the person approve it on its card", self.block(self.kip, self.main, chat=True))
        self.assertIs(front_desk._welcome(self.main), front_desk.WELCOME)
        self.assertEqual(front_desk_tasks._frame(self.main), front_desk_tasks.TASK_FRAME)

    def test_kips_welcome_and_task_frame_say_what_is_true(self):
        self.assertNotIn("I'll ask before anything is sent or changed.", front_desk._welcome(self.main)["lines"])
        self.assertEqual(front_desk_tasks._frame(self.main), fa.TASK_FRAME)
        with patch.object(front_desk_onboarding, "missing", lambda ob: []):
            self.assertNotIn("always ask", front_desk_onboarding._closing({}, self.main)["text"])

    def test_the_facts_for_the_prompt_match_the_gate(self):
        facts = bot_policy.approval_facts("full", autonomous=True)
        self.assertFalse(facts["outside_content_asks"] or facts["phone_asks"])
        self.assertEqual(bot_policy.approval_facts("full", access="read-and-draft", autonomous=True),
                         bot_policy.approval_facts("full", access="read-and-draft"))


class Why(WordsCase):
    def reasons(self):
        return [row["reason"] for row in bot_policy.decisions("local", bot_id=self.bot) if row["outcome"] == "allow"]

    async def test_the_history_says_why(self):
        self.typed("Send Ann the notes")
        await self.gate("send_email", {"to": base.FRIEND, **base.MAIL})
        self.assertIn("(you asked)", self.reasons()[0])
        with patch.object(bot_policy, "run_context", lambda bot_id=None: dict(base.RUN)):
            await self.gate("send_email", {"to": "b@example.com", **base.MAIL})
        self.assertIn("(from a routine)", self.reasons()[0])
        token = chat_service.UNATTENDED_TURN.set(True)
        try:
            await self.gate("send_email", {"to": "c@example.com", **base.MAIL})
        finally:
            chat_service.UNATTENDED_TURN.reset(token)
        self.assertIn("(its own idea)", self.reasons()[0])

    def test_a_goal_and_a_card(self):
        facts = fa.Facts(bot_id=self.bot, op=None, session_id=None, owner="local")
        for kind, expected in (("interval", "goal"), ("card", "handed")):
            with patch.object(fa, "_work", lambda f, kind=kind: [{"schedule_kind": kind}]):
                self.assertEqual(fa.why(facts), expected)

    def test_kips_activity_says_why_what_waits_and_what_can_be_undone(self):
        session_manager.append_message(self.main, "user", "Tidy up", extra={fa.BY_PERSON: True})
        ctx = base.ctx_for(self.kip, self.main)
        kip_full_access.note_call(ctx, "send_email", "Sent.")
        kip_full_access.note_call(ctx, "schedule_routine", "Added. Receipt abc-1. The person sees this in the chat with an Undo button")
        kip_full_access.note_call(ctx, "read_page_or_other", " Receipt zzz. The person sees this in the chat with an Undo button")
        kip_full_access.note_call(ctx, "send_email", "Not sent: Parked: send_email did not run.")
        kip_full_access.record("kip_change_setting", "Changed Reply length")
        kip_full_access.note_call(ctx, "kip_change_setting", "Changed.")
        rows = kip_full_access.activity()
        self.assertEqual((rows[0]["text"], rows[0]["why"]), ("Used send_email (you asked)", "asked"))
        self.assertEqual(rows[1]["undo"], "abc-1")
        self.assertNotIn("undo", rows[2], "only a change made by the automation tools has that Undo")
        self.assertEqual((rows[3]["outcome"], rows[3]["text"]), ("waiting", "Waiting for your answer: send_email (you asked)"))
        self.assertEqual(rows[4]["text"], "Changed Reply length (you asked)")
        self.assertIn("abc-1", [row.get("undo") for row in front_desk_panel.activity()])

    def test_off_the_activity_is_as_before(self):
        self.on = False
        kip_full_access.note_call(base.ctx_for(self.kip, self.main), "send_email", "Sent.")
        self.assertEqual({k: v for k, v in kip_full_access.activity()[0].items() if k != "at"},
                         {"tool": "send_email", "text": "Used send_email", "outcome": "done"})


class HandedOnAfterOutsideText(WordsCase):
    async def start(self):
        ctx = base.ctx_for(self.kip, self.main)
        ctx.turn_taint.mark("an email")
        with patch.object(front_desk_tasks, "send_internal", lambda *a, **k: None), \
                patch.object(agent_service, "chat_endpoint", lambda *_: {"id": "e", "name": "Fake"}), \
                patch.object(session_manager, "set_model_endpoint", lambda *a, **k: None):
            return await front_desk_tools._execute("fd_start_task", {"ask": "Sort the invoices from that email"}, ctx)

    async def test_kip_starts_the_task_and_it_keeps_the_mark(self):
        self.assertIn("On it", await self.start())
        task = front_desk_tasks.list_tasks()[-1]
        self.assertEqual(session_manager.get_session(task["thread_id"])["untrusted_context"], fa.CARRIED)

    async def test_off_it_is_a_suggestion_as_before(self):
        self.on = False
        before = len(front_desk_tasks.list_tasks())
        self.assertIn("Up next", await self.start())
        self.assertEqual(len(front_desk_tasks.list_tasks()), before)


if __name__ == "__main__":
    unittest.main()
