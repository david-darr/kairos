"""Checks before an email goes (new address, a domain slip, an earlier bounce, a newer message or a reply already in
Sent) and bounces flagged after (2.4.0, a user's field report; host feature email_reply_checks, services/email_checks.py).

Nothing is sent and no mailbox is reached: the inbox reads, the sender, the alert and the gate are fakes.
Run: python scripts/test_field_email_checks.py
"""
import asyncio
import os
import sys
import tempfile
import time
import types
import unittest
from email.utils import formatdate
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-checks-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import email_read, email_send, permissions, settings, tool_registry  # noqa: E402
from core.permissions import Decision  # noqa: E402
from services import email_checks, field_alerts, send_guard  # noqa: E402
from core import send_rules  # noqa: E402
from feature_isolation import one_feature_at_a_time  # noqa: E402

one_feature_at_a_time()

OWNER = "owner-1"
NOW = time.time()


def message(**over):
    return {"from": "me@mine.com", "via": "Google", "account_id": "g1", "to": ["pat@example.com"], "cc": [],
            "subject": "Notes", "body": "Here are my notes.", "in_reply_to": None, **over}


def row(ref, sender, subject, ago_hours, folder="inbox"):
    return {"ref": ref, "from": sender, "to": "", "subject": subject, "date": formatdate(NOW - ago_hours * 3600),
            "unread": False, "snippet": "", "folder": folder}


class Mailbox:
    """A fake inbox: rows per searched address, and one message read back."""

    def __init__(self, rows=None, latest_id="<m1@x>", refuse=False):
        self.rows, self.latest_id, self.refuse, self.queries, self.reads = rows or {}, latest_id, refuse, [], []

    async def list_messages(self, user, *, account=None, folder="inbox", query="", since=None, unread_only=False,
                            limit=20):
        assert user == OWNER
        if self.refuse:
            raise email_read.ReadRefused("Reading is off for this inbox.")
        self.queries.append((folder, query))
        rows = self.rows.get(query, [])
        return {"account": account, "rows": [r for r in rows if folder == "all" or r["folder"] == folder][:limit]}

    async def read_message(self, user, ref, *, account=None, thread=False):
        self.reads.append(ref)
        return {"account": account, "messages": [{"message_id": self.latest_id, "body": "secret words"}]}

    def __enter__(self):
        self._patches = [patch.object(email_read, "list_messages", self.list_messages),
                         patch.object(email_read, "read_message", self.read_message)]
        for item in self._patches:
            item.start()
        return self

    def __exit__(self, *exc):
        for item in self._patches:
            item.stop()


def check(msg, mailbox):
    with mailbox:
        return asyncio.run(email_checks.findings(msg, OWNER))


KNOWN = {"pat@example.com": [row("g.1", "Pat <pat@example.com>", "Notes", 48)]}


class Findings(unittest.TestCase):
    def setUp(self):
        if os.path.exists(send_guard._file()):
            os.remove(send_guard._file())
        settings.update_settings(host_features={"email_reply_checks": True})
        send_rules.save_settings({"new_person_check": True}, user=OWNER)

    def tearDown(self):
        settings.update_settings(host_features={})

    def test_off_nothing_is_read(self):
        settings.update_settings(host_features={})
        box = Mailbox()
        self.assertEqual(check(message(), box), [])
        self.assertEqual(box.queries, [])

    def test_a_known_address_passes(self):
        self.assertEqual(check(message(), Mailbox(KNOWN)), [])

    def test_a_new_address_is_flagged_unless_sent_to_before(self):
        found = check(message(), Mailbox())
        self.assertTrue(any("new address" in f for f in found))
        send_guard.record(message(), OWNER, "sent")
        self.assertEqual(check(message(), Mailbox()), [], "the send ledger counts as known")

    def test_a_domain_slip(self):
        self.assertEqual(email_checks.domain_typo("a@gmial.com"), "gmail.com")
        self.assertIsNone(email_checks.domain_typo("a@gmail.com"))
        self.assertIsNone(email_checks.domain_typo("a@example.com"))
        found = check(message(to=["ann@gmial.com"]), Mailbox({"ann@gmial.com": KNOWN["pat@example.com"]}))
        self.assertTrue(any("slip for gmail.com" in f for f in found))

    def test_an_earlier_bounce(self):
        rows = {"pat@example.com": [row("g.2", "Mail Delivery Subsystem <mailer-daemon@googlemail.com>",
                                        "Delivery Status Notification (Failure)", 5)] + KNOWN["pat@example.com"]}
        found = check(message(), Mailbox(rows))
        self.assertTrue(any("bounced" in f for f in found))

    def test_a_reply_with_a_newer_message_or_one_already_sent(self):
        rows = {"pat@example.com": [row("g.3", "Pat <pat@example.com>", "Re: Notes", 1)] + KNOWN["pat@example.com"]}
        box = Mailbox(rows, latest_id="<m2@x>")
        found = check(message(subject="Re: Notes", in_reply_to="<m1@x>"), box)
        self.assertTrue(any("newer message" in f for f in found))
        self.assertEqual(box.reads, ["g.3"])
        self.assertFalse(any("secret" in f for f in found), "no message body reaches the findings")
        self.assertEqual(check(message(subject="Re: Notes", in_reply_to="<m2@x>"), Mailbox(rows, latest_id="<m2@x>")),
                         [])
        sent = {"pat@example.com": [row("g.4", "me@mine.com", "RE: Notes", 0.5, folder="sent")] + rows["pat@example.com"]}
        found = check(message(subject="Re: Notes", in_reply_to="<m2@x>"), Mailbox(sent))
        self.assertTrue(any("already in Sent" in f for f in found))

    def test_with_the_switch_off_as_it_starts_neither_holds_a_send(self):
        self.assertFalse(send_rules.DEFAULTS["new_person_check"])
        send_rules.save_settings({"new_person_check": False}, user=OWNER)
        self.assertEqual(check(message(), Mailbox()), [])
        self.assertEqual(check(message(), Mailbox(refuse=True)), [])

    def test_an_unreadable_inbox_is_said_not_passed(self):
        found = check(message(), Mailbox(refuse=True))
        self.assertTrue(any("could not check" in f for f in found))


class Bounces(unittest.TestCase):
    def setUp(self):
        if os.path.exists(send_guard._file()):
            os.remove(send_guard._file())
        settings.update_settings(host_features={"email_reply_checks": True})
        send_rules.save_settings({"new_person_check": True}, user=OWNER)

    def tearDown(self):
        settings.update_settings(host_features={})

    def test_a_bounce_after_a_send_tells_the_owner_once(self):
        send_guard.record(message(), OWNER, "sent")
        told = []

        async def tell(key, text, level="warning"):
            if key not in [k for k, _ in told]:
                told.append((key, text))

        bounce = [row("g.9", "MAILER-DAEMON <mailer-daemon@x>", "Undeliverable: Notes", 0)]
        with Mailbox({"pat@example.com": bounce}), patch.object(field_alerts, "tell_owner", tell):
            self.assertEqual(asyncio.run(email_checks.bounce_sweep()), ["pat@example.com"])
            asyncio.run(email_checks.bounce_sweep())
        self.assertEqual(len(told), 1)
        self.assertIn("bounced", told[0][1])
        with Mailbox({"pat@example.com": [row("g.8", "Pat <pat@example.com>", "Re: Notes", 0)]}), \
                patch.object(field_alerts, "tell_owner", tell):
            self.assertEqual(asyncio.run(email_checks.bounce_sweep()), [], "an ordinary reply is no bounce")

    def test_an_old_bounce_before_the_send_is_not_new(self):
        send_guard.record(message(), OWNER, "sent")
        with Mailbox({"pat@example.com": [row("g.9", "postmaster@x", "Returned mail", 30)]}), \
                patch.object(field_alerts, "tell_owner", lambda *a, **k: asyncio.sleep(0)):
            self.assertEqual(asyncio.run(email_checks.bounce_sweep()), [])

    def test_the_sweep_runs_on_its_interval_and_only_when_on(self):
        email_checks._last_sweep.clear()
        self.assertTrue(email_checks.sweep_due("acct", now=NOW))
        self.assertFalse(email_checks.sweep_due("acct", now=NOW + 60))
        self.assertTrue(email_checks.sweep_due("acct", now=NOW + email_checks.SWEEP_SECONDS))
        settings.update_settings(host_features={})
        self.assertFalse(email_checks.sweep_due("other", now=NOW))


class SendPath(unittest.TestCase):
    """send_email: a finding holds the send at the gate, the person's no sends nothing, and the turn is marked."""

    def setUp(self):
        if os.path.exists(send_guard._file()):
            os.remove(send_guard._file())
        settings.update_settings(host_features={"email_reply_checks": True})
        send_rules.save_settings({"new_person_check": True}, user=OWNER)

    def tearDown(self):
        settings.update_settings(host_features={})

    def send(self, allow, box):
        marks, decisions, sent = [], [], []
        ctx = types.SimpleNamespace(session_id="s1", agent_id=None, is_admin=False, permission_surface="chat:s1",
                                    turn_taint=types.SimpleNamespace(mark=marks.append, tainted=False))

        async def decide(**kw):
            decisions.append(kw)
            return Decision("allow") if allow else Decision("deny", "not approved")

        async def fake_send(msg, owner):
            sent.append(msg)
            return {"from": msg["from"], "id": "x1"}

        args = {"from_account": "me@mine.com", "to": "pat@example.com", "subject": "Notes", "body": "Here."}
        with box, patch.object(tool_registry, "_tab_task_owner", return_value=OWNER), \
                patch.object(email_send, "validate", return_value=message()), \
                patch.object(email_send, "send", fake_send), patch.object(permissions, "decide", decide):
            text = asyncio.run(tool_registry._REGISTRY["send_email"].handler(args, ctx))
        return text, marks, decisions, sent

    def test_a_new_address_holds_and_a_no_sends_nothing(self):
        text, marks, decisions, sent = self.send(False, Mailbox())
        self.assertEqual(sent, [])
        self.assertTrue(decisions[0]["force_prompt"])
        self.assertIn("new address", decisions[0]["description"])
        self.assertIn("held for a check", text)
        self.assertEqual(marks, ["email content"])
        self.assertEqual(send_guard._ledger()[-1]["outcome"], "not approved")

    def test_a_known_address_goes_through_and_is_recorded_for_the_bounce_sweep(self):
        text, marks, decisions, sent = self.send(True, Mailbox(KNOWN))
        self.assertEqual(len(sent), 1)
        self.assertFalse(decisions[0]["force_prompt"])
        self.assertEqual(marks, [])
        last = send_guard._ledger()[-1]
        self.assertEqual((last["outcome"], last["from"]), ("sent", "me@mine.com"))


if __name__ == "__main__":
    unittest.main()
