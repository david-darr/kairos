"""The hard send rules (2.4.0 field reports 7, 8, 9, 12, 20, 21, 22; core/send_rules.py): the blocked list takes phone
numbers, per-bot allow-lists, daily limits, quiet hours, the blocking guard, draft means draft, no deletes after a send.
Every rule refuses and fails closed. Nothing is sent and no model is called.
Run: python scripts/test_field_send_rules.py
"""
import asyncio
import os
import sys
import tempfile
import time
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-sendrules-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import email_read, safety_controls, send_rules, settings  # noqa: E402
from services import send_guard  # noqa: E402

ALL = {name: True for name in send_rules.FLAGS}
NOON = datetime(2026, 12, 21, 12, 0).timestamp()
NIGHT = datetime(2026, 12, 21, 23, 30).timestamp()


def run(coro):
    return asyncio.run(coro)


def email(**over):
    return {"to": "pat@example.com", "subject": "Notes", "body": "Thanks for today.", "from_account": "me@mine.com", **over}


async def no_gmail(owner, address, now):
    return None


class Base(unittest.TestCase):
    def setUp(self):
        settings.update_settings(host_features=dict(ALL))
        for name in (send_rules.SETTINGS_FILE, send_rules.COUNTS_FILE, "send_ledger.json", "safety_controls.json"):
            path = os.path.join(os.path.dirname(send_rules._settings_path()), name)
            if os.path.exists(path):
                os.remove(path)
        send_rules._turn_sends.clear()
        safety_controls._cache.clear()
        self.patches = [patch.object(send_guard, "_recent_in_gmail", no_gmail),
                        patch.object(send_guard, "_owner_addresses", lambda owner: {"me@mine.com"})]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        settings.update_settings(host_features={})

    def ask(self, tool="send_email", args=None, now=NOON, **kw):
        return run(send_rules.refusal("none", tool, args or email(), now=now, **kw))

    def allow(self, tool="send_email", args=None, now=NOON, **kw):
        return send_rules.after_allow("none", tool, args or email(), now=now, **kw)


class Phones(Base):
    def test_numbers_are_e164(self):
        self.assertEqual(send_rules.normalize_phone("(555) 010-0199"), "+15550100199")
        self.assertEqual(send_rules.normalize_phone("+44 20 7946 0000"), "+442079460000")
        for bad in ("12345", "abc", "+0123456789", "555"):
            with self.assertRaises(ValueError):
                send_rules.normalize_phone(bad)

    def test_blocked_list_takes_a_number_and_refuses_a_text(self):
        safety_controls.set_blocked(["(555) 010-0199", "x@bad.com"], by="t")
        self.assertIn("+15550100199", safety_controls.blocked_lists()["account"])
        why = self.ask("mac_messages_send", {"chat": "c1", "text": "hi"}, facts={"handle": "+1 555 010 0199"})
        self.assertIn("blocked list", why or "")
        self.assertIsNone(self.ask("mac_messages_send", {"chat": "c1", "text": "hi"}, facts={"handle": "+15550100100"}))

    def test_off_a_phone_is_not_a_list_entry(self):
        settings.update_settings(host_features={})
        with self.assertRaises(ValueError):
            safety_controls.normalize_entry("(555) 010-0199")


class OnlyThese(Base):
    def setUp(self):
        super().setUp()
        send_rules.save_settings({"only_these": {"bot1": {"on": True, "people": ["pat@example.com", "@team.org", "+15550100199"]}}}, user="t")

    def test_listed_people_pass_and_others_are_refused(self):
        self.assertIsNone(self.ask(args=email(), agent_id="bot1"))
        self.assertIsNone(self.ask(args=email(to="ann@sub.team.org"), agent_id="bot1"))
        self.assertIn("not on it", self.ask(args=email(to="eve@example.com"), agent_id="bot1"))
        self.assertIsNone(self.ask(args=email(to="eve@example.com"), agent_id="bot2"), "another bot has no list")

    def test_a_send_nobody_can_read_is_refused(self):
        self.assertIn("could not read", self.ask("mac_messages_send", {"chat": "c", "text": "hi"}, agent_id="bot1"))

    def test_connector_text_by_number(self):
        why = self.ask("mcp__messages__send_sms", {"to": "+15550100777", "body": "hi"}, agent_id="bot1")
        self.assertIn("not on it", why or "")
        self.assertIsNone(self.ask("mcp__messages__send_sms", {"to": "+15550100199", "body": "hi"}, agent_id="bot1"))

    def test_off_nothing_changes(self):
        settings.update_settings(host_features={})
        self.assertIsNone(self.ask(args=email(to="eve@example.com"), agent_id="bot1"))

    def test_broken_settings_fail_closed(self):
        Path(send_rules._settings_path()).write_text("{not json", encoding="utf-8")
        self.assertIn("could not read", self.ask())


class Limits(Base):
    def setUp(self):
        super().setUp()
        settings.update_settings(host_features={"send_daily_limits": True})

    def test_two_a_day_to_one_person(self):
        for i in range(2):
            self.assertIsNone(self.ask(args=email(body=f"m{i}")))
            self.allow(args=email(body=f"m{i}"))
        why = self.ask(args=email(body="m3"))
        self.assertIn("daily limit of 2 per person", why)
        self.assertIsNone(self.ask(args=email(to="ann@example.com", body="m3")))

    def test_the_same_send_judged_twice_counts_once(self):
        send_rules.save_settings({"per_person": 1}, user="t")
        self.assertIsNone(self.ask())
        self.allow()
        self.assertIsNone(self.ask(), "the registry gate and the tool's own card judge one send")
        self.assertIn("daily limit", self.ask(args=email(body="another")))

    def test_per_bot_limit_counts_texts_too(self):
        send_rules.save_settings({"per_bot": 3, "per_person": 20}, user="t")
        for i in range(3):
            args = {"to": f"+1555010{i:04d}", "body": f"hi{i}"}
            self.assertIsNone(self.ask("mcp__m__send_sms", args, agent_id="b"))
            self.allow("mcp__m__send_sms", args, agent_id="b")
        self.assertIn("limit of 3", self.ask(args=email(to="new@example.com"), agent_id="b"))
        self.assertIsNone(self.ask(args=email(to="new@example.com"), agent_id="other"), "each bot has its own count")

    def test_limits_are_the_owners_and_validated(self):
        with self.assertRaises(ValueError):
            send_rules.save_settings({"per_person": -1}, user="t")
        with self.assertRaises(ValueError):
            send_rules.save_settings({"per_bot": "lots"}, user="t")

    def test_an_unreadable_count_refuses(self):
        Path(send_rules._counts_path(None)).write_text("[oops", encoding="utf-8")
        self.assertIn("could not read", self.ask())

    def test_the_owner_reach_tools_are_never_counted(self):
        self.assertIsNone(send_rules.send_kind("message_me", {"text": "hi"}))


class Quiet(Base):
    def setUp(self):
        super().setUp()
        settings.update_settings(host_features={"text_quiet_hours": True})

    def test_texts_wait_until_morning_emails_do_not(self):
        text = ("mcp__m__send_sms", {"to": "+15550100199", "body": "hi"})
        self.assertIn("quiet hours", self.ask(*text, now=NIGHT))
        self.assertIsNone(self.ask(*text, now=NOON))
        self.assertIsNone(self.ask(args=email(), now=NIGHT))
        early = datetime(2026, 12, 21, 7, 59).timestamp()
        self.assertIn("quiet hours", self.ask(*text, now=early))

    def test_the_owner_sets_the_hours(self):
        send_rules.save_settings({"quiet_start": "22:00", "quiet_end": "06:00"}, user="t")
        self.assertIsNone(self.ask("mcp__m__send_sms", {"to": "+15550100199", "body": "hi"},
                                   now=datetime(2026, 12, 21, 21, 0).timestamp()))
        self.assertTrue(send_rules.in_quiet_hours("08:00", "20:00", NOON))
        self.assertFalse(send_rules.in_quiet_hours("08:00", "08:00", NOON))


class Blocking(Base):
    def setUp(self):
        super().setUp()
        settings.update_settings(host_features={"send_guard_block": True})
        send_rules.save_settings({"preferred_name": "Alexander", "other_names": ["Alex", "Xander"]}, user="t")

    def test_each_check_refuses(self):
        cases = {
            "weekday": email(body="See you Monday, December 22."),
            "nickname": email(body="Hi Alex, thanks."),
            "ai": email(body="This was written by Kairos."),
            "ai2": email(body="Our AI assistant noted this."),
            "placeholder": email(body="Dear [Name], hello"),
            "braces": email(body="Dear {{first}}, hello"),
            "dotless": email(to="pat@localhost"),
        }
        for label, args in cases.items():
            self.assertTrue(self.ask(args=args), label)
        self.assertIsNone(self.ask(args=email(body="See you Tuesday, December 22.")))

    def test_ai_wording_to_the_owner_is_fine_and_the_owner_can_turn_it_off(self):
        self.assertIsNone(self.ask(args=email(to="me@mine.com", body="Kairos drafted this.")))
        send_rules.save_settings({"ai_check": False}, user="t")
        self.assertIsNone(self.ask(args=email(body="Kairos drafted this.")))

    def test_the_owner_adds_words(self):
        send_rules.save_settings({"ai_words": ["our assistant"]}, user="t")
        self.assertTrue(self.ask(args=email(body="Per our assistant, yes.")))

    def test_no_name_is_hard_coded(self):
        send_rules.save_settings({"preferred_name": "", "other_names": []}, user="t")
        self.assertIsNone(self.ask(args=email(body="Hi Alex")))

    def test_someone_written_to_in_72_hours_by_the_ledger_or_gmail(self):
        self.allow(args=email(body="first"), now=NOON - 3600)
        self.assertIn("72 hours", self.ask(args=email(body="second")))
        self.assertIsNone(self.ask(args=email(body="second"), now=NOON + 80 * 3600))

        async def gmail(owner, address, now):
            return now - 5 * 3600
        with patch.object(send_guard, "_recent_in_gmail", gmail):
            self.assertIn("72 hours", self.ask(args=email(to="new@example.com")))

    def test_gmail_that_cannot_be_read_refuses(self):
        async def broken(owner, address, now):
            raise email_read.ReadRefused("sign in again")
        with patch.object(send_guard, "_recent_in_gmail", broken):
            self.assertIn("could not read Gmail Sent", self.ask())

    def test_texts_are_guarded_too(self):
        self.assertTrue(self.ask("mcp__m__send_sms", {"to": "+15550100199", "body": "Hi [Name]"}))


class DraftMeansDraft(Base):
    def setUp(self):
        super().setUp()
        settings.update_settings(host_features={"draft_means_draft": True})

    def with_chat(self, *texts):
        messages = [{"role": "user", "content": t} for t in texts]
        return patch.object(send_rules, "_owner_messages", lambda sid: [m["content"] for m in messages])

    def test_a_draft_request_blocks_every_send_until_send_or_approve(self):
        for tool, args in (("send_email", email(to="me@mine.com")), ("mac_messages_send", {"chat": "c", "text": "x"}),
                           ("mcp__g__reply", {"to": "a@b.com", "body": "x"})):
            with self.with_chat("Draft a reply to Pat"):
                self.assertIn("draft", run(send_rules.refusal("chat:s1", tool, args, now=NOON)) or "", tool)
            with self.with_chat("Draft a reply to Pat", "ok, send it"):
                self.assertNotIn("draft or for review", run(send_rules.refusal("chat:s1", tool, args, now=NOON)) or "")
            with self.with_chat("Draft a reply to Pat", "looks good, approve"):
                self.assertNotIn("draft or for review", run(send_rules.refusal("chat:s1", tool, args, now=NOON)) or "")

    def test_for_review_and_dont_send(self):
        with self.with_chat("Write it up for review"):
            self.assertTrue(run(send_rules.refusal("chat:s1", "send_email", email(), now=NOON)))
        with self.with_chat("Write it but don't send it"):
            self.assertTrue(run(send_rules.refusal("chat:s1", "send_email", email(), now=NOON)))

    def test_saving_a_draft_is_not_blocked(self):
        with self.with_chat("Draft a reply"):
            self.assertIsNone(run(send_rules.refusal("chat:s1", "draft_email", email(), now=NOON)))

    def test_no_draft_word_no_hold(self):
        with self.with_chat("Email Pat the notes"):
            self.assertIsNone(run(send_rules.refusal("chat:s1", "send_email", email(), now=NOON)))


class DeleteAfterSend(Base):
    def setUp(self):
        super().setUp()
        settings.update_settings(host_features={"delete_after_send_guard": True})

    def test_delete_draft_waits_for_the_sent_id_read_back(self):
        self.assertIsNone(self.ask("mcp__g__delete_draft", {"id": "d1"}), "nothing sent yet")
        self.allow()
        send_rules.note_result("none", "send_email", email(), "Sent from me to pat: Notes (Gmail message 18c0ffee12ab)")
        self.assertIn("read back", self.ask("mcp__g__delete_draft", {"id": "d1"}))
        self.assertIn("read back", self.ask("mcp__g__trash_message", {"id": "m1"}))
        send_rules.note_result("none", "mcp__g__get_message", {"id": "x"}, '{"id": "18c0ffee12ab", "labels": ["SENT"]}')
        self.assertIsNone(self.ask("mcp__g__delete_draft", {"id": "d1"}))

    def test_a_send_with_no_id_is_never_proven(self):
        self.allow()
        send_rules.note_result("none", "send_email", email(), "Sent from me to pat")
        send_rules.note_result("none", "mcp__g__get_message", {}, "anything")
        self.assertIn("read back", self.ask("mcp__g__delete_draft", {"id": "d1"}))


class Gate(Base):
    """Through core/permissions.decide: a refusal never reaches a card, and Full cannot lift it."""
    def test_decide_refuses_without_asking(self):
        from core import permissions
        settings.update_settings(host_features={"send_daily_limits": True})
        send_rules.save_settings({"per_person": 0}, user="t")
        got = run(permissions.decide(surface="none", tool="send_email", arguments=email(), timeout=1))
        self.assertEqual(got.behavior, "deny")
        self.assertIn("daily limit", got.reason)


if __name__ == "__main__":
    unittest.main()
