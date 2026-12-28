"""The defaults together (David, 2026-12-22): the field reports' features are on for everyone since beta 2, and beta 3 turns
on what is finished (feature_isolation.py BETA3, one area at a time). With them on Kairos still works as promised for a
person who set nothing up. Bots and Kip at Full act without asking; ordinary mail,
posts and texts go through; Kip's own watch and a busy bot's routines are not paused. Each feature is tested on its own
in its test_field_* suite; this one runs the product's real defaults. Nothing is sent and no model is called.
Run: python scripts/test_beta_defaults.py
"""
import sys
import unittest
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bots_approvals_harness import ApprovalCase, bot_policy, make_bot, make_thread, patch  # noqa: E402

from core import host_features, send_rules  # noqa: E402
from feature_isolation import BETA2, BETA3  # noqa: E402
from services import email_checks, routine_access, send_guard  # noqa: E402

NOON = datetime.now().replace(hour=12, minute=0, second=0).timestamp()


class Defaults(ApprovalCase):
    def setUp(self):
        super().setUp()
        # Noon, so the texts' quiet hours (8 PM to 8 AM) do not decide this suite.
        clock = patch.object(send_rules, "in_quiet_hours", lambda *a, **k: False)
        clock.start()
        self.addCleanup(clock.stop)

    def test_what_is_on(self):
        for name in BETA2:
            self.assertTrue(host_features.enabled(name), name)
        for area, names in BETA3.items():
            for name in names.split():
                self.assertTrue(host_features.enabled(name), f"{area}: {name}")
        for name in ("chat_bot", "bot_model_choice", "bot_accepted_results"):   # by name: BETA3 alone would not miss them
            self.assertTrue(host_features.enabled(name), name)
        self.assertFalse(host_features.enabled("full_tainted_sends"), "it would make Full ask")

    async def full(self, tool, args, **kw):
        bot = make_bot("At full " + tool)
        sid = make_thread(bot)
        self.assertEqual(bot_policy.effective_policy(bot, sid).mode, "full")
        return await self.decide(bot, sid, tool, args, timeout=1, bot_context={"tainted": False}, **kw)

    async def test_full_sends_posts_and_texts_without_asking(self):
        for tool, args in (("send_email", {"to": "ann@example.com", "subject": "Your invoice", "body": "The contract and the $400 invoice. Our AI plan is attached."}),
                           ("send_text", {"to": "+15551230001", "body": "Practice moved"})):
            answer = await self.full(tool, args)
            self.assertEqual(answer.behavior, "allow", (tool, answer.reason))
        # Decided 2026-12-23: a message through the Mac goes. A share with someone nobody named still waits in the Inbox.
        self.assertEqual((await self.full("mac_messages_send", {"chat": "c1", "text": "On my way"})).behavior, "allow")
        for tool, args in (("google_drive_share", {"action": "share", "permission_type": "user", "email": "ann@example.com", "file_id": "f"}),):
            answer = await self.full(tool, args)
            self.assertTrue(answer.behavior == "deny" and answer.parked, (tool, answer.reason))
        # A channel post names nobody (which connectors a bot may use is the Access page's own rule).
        self.assertIsNone(await send_rules.refusal("none", "mcp__slack__post_message", {"channel": "C01", "text": "Shipped"}, owner="local"))

    async def test_a_bots_outward_switches_follow_its_level(self):
        """On at Full, where they take nothing away; off below, where a public post is refused until the person allows it."""
        from bots_approvals_harness import set_mode
        from services import bot_outward
        post = ("mcp__LinkedIn__create_post", {"text": "Hello"}, ("LinkedIn", "create_post"))
        bot = make_bot("Outward")
        self.assertEqual(set(bot_outward.read(bot)["switches"].values()), {True})
        self.assertIsNone(bot_outward.denial(bot, *post))
        set_mode(bot, "ask")
        self.assertEqual(set(bot_outward.read(bot)["switches"].values()), {False})
        self.assertIn("Post publicly is off", bot_outward.denial(bot, *post))
        self.assertIsNone(bot_outward.denial(bot, "send_email", {"to": "ann@example.com", "body": "Hi"}), "mail follows Send messages")

    async def test_kip_at_full_sends_ordinary_mail_without_asking(self):
        from services import front_desk
        from services.agent_service import agent_service
        kip, main = front_desk.ensure()["id"], front_desk.main_thread_id()
        agent_service._agents[kip]["approval_mode"] = "full"      # as the person sets it; Kip starts lower
        self.assertEqual(bot_policy.effective_policy(kip, main).mode, "full")
        mail = {"to": "ann@example.com", "subject": "Friday", "body": "Friday at two works for me."}
        answer = await self.decide(kip, main, "send_email", mail, timeout=1, bot_context={"tainted": False})
        self.assertEqual(answer.behavior, "allow", answer.reason)

    async def test_the_checks_before_a_send_find_nothing_in_ordinary_mail(self):
        message = {"from": "me@example.com", "to": ["new@example.com"], "cc": [], "subject": "Invoice", "in_reply_to": None,
                   "body": "The $400 invoice and the contract from January 5, 2024 are attached."}
        self.assertEqual(send_guard.check(message, "local"), [])
        self.assertEqual(await email_checks.findings(message, "local"), [], "an inbox Kairos may not read holds nothing")

    async def test_ten_a_day_to_one_person_then_it_stops(self):
        bot = make_bot("Back and forth")
        sid = make_thread(bot)
        message = {"from": "me@example.com", "to": ["kim@example.com"], "cc": [], "subject": "Re: Friday", "in_reply_to": None}
        for i in range(10):
            self.assertEqual(send_guard.check({**message, "body": f"Note {i}"}, "local"), [], f"email {i + 1} asks nothing")
            answer = await self.decide(bot, sid, "send_email", {"to": "kim@example.com", "subject": "Re: Friday", "body": f"Note {i}"}, timeout=1,
                                       bot_context={"tainted": False, "invocation_id": f"n{i}"})
            self.assertEqual(answer.behavior, "allow", (i, answer.reason))
            send_guard.record({**message, "body": f"Note {i}"}, "local", "sent")
        answer = await self.decide(bot, sid, "send_email", {"to": "kim@example.com", "subject": "Re: Friday", "body": "One more"}, timeout=1)
        self.assertIn("daily limit of 10 per person", answer.reason)

    def test_a_reply_that_says_sent_is_left_alone(self):
        self.assertEqual(send_rules.proof_reply("chat:x", "The invoice was sent on Tuesday."), "The invoice was sent on Tuesday.")

    def test_kips_watch_needs_no_inbox_and_a_full_day_is_not_lost_access(self):
        from services import front_desk_watch
        watch = {"id": "w", "agent_id": None, "routine": {"checks": front_desk_watch.CHECKS}}
        self.assertEqual(routine_access.problems(watch), [])
        self.assertTrue(routine_access.problems({**watch, "routine": {"checks": ["mail"]}}), "a mail check alone does")
        bot = make_bot("Busy", daily_run_cap=1)
        from services.agent_service import agent_service
        with patch.object(agent_service, "_runs_today", lambda *a, **k: 5):
            self.assertFalse(agent_service.can_run(bot)[0])
            self.assertEqual(routine_access.problems({"id": "r", "agent_id": bot}), [])


if __name__ == "__main__":
    unittest.main()
