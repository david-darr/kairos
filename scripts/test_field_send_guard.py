"""The email send guard: duplicates, daily totals, money or legal wording, wrong dates; a held send asks the person and
is never dropped silently (2.4.0, a user's field report; host feature send_guard, services/send_guard.py).

Nothing is sent: the sender, the account check and the gate are fakes. Run: python scripts/test_field_send_guard.py
"""
import asyncio
import os
import sys
import tempfile
import time
import types
import unittest
from datetime import date
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-guard-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import email_send, permissions, settings, tool_registry  # noqa: E402
from core.permissions import Decision  # noqa: E402
from services import send_guard  # noqa: E402
from core import send_rules  # noqa: E402
from feature_isolation import one_feature_at_a_time  # noqa: E402

one_feature_at_a_time()

OWNER = "owner-1"


def message(**over):
    return {"from": "me@mine.com", "via": "Google", "account_id": "g1", "to": ["pat@example.com"], "cc": [],
            "subject": "Notes from today", "body": "Thanks for the chat, here are my notes.", "in_reply_to": None,
            **over}


class Checks(unittest.TestCase):
    def setUp(self):
        if os.path.exists(send_guard._file()):
            os.remove(send_guard._file())
        settings.update_settings(host_features={"send_guard": True})
        send_rules.save_settings({"money_check": True}, user=OWNER)

    def tearDown(self):
        settings.update_settings(host_features={})

    def test_off_nothing_is_found(self):
        settings.update_settings(host_features={})
        self.assertEqual(send_guard.check(message(body="Invoice $500, wire transfer"), OWNER), [])

    def test_a_plain_message_passes(self):
        self.assertEqual(send_guard.check(message(), OWNER), [])

    def test_a_duplicate_within_a_day(self):
        send_guard.record(message(), OWNER, "sent")
        found = send_guard.check(message(), OWNER)
        self.assertTrue(any("same email" in f for f in found))
        self.assertEqual(send_guard.check(message(), "someone-else"), [], "the owner's own ledger only")
        self.assertFalse(any("same email" in f for f in send_guard.check(message(), OWNER, now=time.time() + 25 * 3600)))
        self.assertFalse(any("same email" in f for f in send_guard.check(message(subject="Other"), OWNER)))

    def test_daily_totals(self):
        for i in range(send_guard.PER_RECIPIENT_DAILY):
            send_guard.record(message(subject=f"m{i}"), OWNER, "sent")
        self.assertTrue(any("already had 3 emails today" in f for f in send_guard.check(message(subject="new"), OWNER)))
        with patch.object(send_guard, "DAILY_LIMIT", 3):
            self.assertTrue(any("email 4 sent today" in f
                                for f in send_guard.check(message(subject="new", to=["x@y.com"]), OWNER)))
        send_guard.record(message(subject="held one"), OWNER, "held")
        self.assertFalse(any("4 emails" in f for f in send_guard.check(message(subject="n"), OWNER)),
                         "only sends count")

    def test_money_and_legal_wording(self):
        for body in ("Your invoice is attached.", "Please pay $1,200 by Friday.", "Our bank details changed.",
                     "We will wire transfer it."):
            self.assertTrue(any("money" in f for f in send_guard.check(message(body=body), OWNER)), body)
        for body in ("The contract is signed.", "This is a notice of termination.", "Our lawyer will call."):
            self.assertTrue(any("legal" in f for f in send_guard.check(message(body=body), OWNER)), body)

    def test_money_legal_and_past_dates_start_off(self):
        self.assertFalse(send_rules.DEFAULTS["money_check"])
        send_rules.save_settings({"money_check": False}, user=OWNER)
        self.assertEqual(send_guard.check(message(body="The invoice and contract from January 5, 2024."), OWNER), [])
        self.assertTrue(send_guard.check(message(body="See you Monday, December 22, 2026."), OWNER), "a slip still holds")

    def test_wrong_dates(self):
        today = date(2026, 12, 18)   # a Friday
        self.assertEqual(send_guard.date_problems("See you Monday, December 21.", today), [])
        self.assertIn("Tuesday", send_guard.date_problems("See you Monday, December 22.", today)[0])
        self.assertIn("Tuesday", send_guard.date_problems("Meet Mon 22 Dec", today)[0])
        self.assertIn("passed", send_guard.date_problems("Due on December 1, 2026.", today)[0])
        self.assertIn("passed", send_guard.date_problems("Deadline 2026-11-30", today)[0])
        self.assertEqual(send_guard.date_problems("Kickoff is Friday, January 8.", today), [], "next year's")
        self.assertIn("not a real date", send_guard.date_problems("Thursday, February 30", today)[0])
        self.assertEqual(send_guard.date_problems("Deadline 2027-01-05", today), [])


class SendTool(unittest.TestCase):
    """send_email asks the gate with the findings, and a held send that is refused says so; nothing is sent here."""

    def setUp(self):
        if os.path.exists(send_guard._file()):
            os.remove(send_guard._file())
        settings.update_settings(host_features={"send_guard": True})
        send_rules.save_settings({"money_check": True}, user=OWNER)
        self.asked, self.sent = [], []
        self.answer = Decision("allow", "")

        async def fake_decide(**kwargs):
            self.asked.append(kwargs)
            return self.answer

        async def fake_send(msg, user):
            self.sent.append(msg)
            return {"from": msg["from"], "id": "m1"}

        async def no_files(args, ctx, owner, step, planned=None):
            return [], None
        self.patches = [patch.object(permissions, "decide", fake_decide), patch.object(email_send, "send", fake_send),
                        patch.object(email_send, "validate", lambda args, user: message(**args.get("_m", {}))),
                        patch.object(tool_registry, "_attachments_or_refusal", no_files),
                        patch.object(tool_registry, "_tab_task_owner", lambda ctx: OWNER)]
        for p in self.patches:
            p.start()
        self.ctx = types.SimpleNamespace(permission_surface="chat:s1", is_admin=False, turn_taint=None)

    def tearDown(self):
        for p in self.patches:
            p.stop()
        settings.update_settings(host_features={})

    def send(self, **m):
        return asyncio.run(tool_registry._send_email({"_m": m}, self.ctx))

    def test_a_clean_send_goes_through_unchanged_and_is_logged(self):
        result = self.send()
        self.assertTrue(result.startswith("Sent"))
        self.assertFalse(self.asked[0]["force_prompt"])
        self.assertTrue(self.asked[0]["title"].startswith("Send email"))
        self.assertEqual([r["outcome"] for r in send_guard._ledger()], ["sent"])
        self.assertNotIn("body", send_guard._ledger()[0], "the ledger keeps no body")

    def test_a_finding_holds_it_for_approval_with_the_reasons(self):
        self.send()
        self.answer = Decision("deny", "Not approved.")
        result = self.send()
        self.assertTrue(self.asked[1]["force_prompt"], "asks even where a rule would allow it")
        self.assertIn("Kairos held this send for a check", self.asked[1]["description"])
        self.assertIn("same email", self.asked[1]["description"])
        self.assertIn("Not sent", result)
        self.assertIn("held for a check", result)
        self.assertEqual(len(self.sent), 1, "the held one did not go")
        self.assertEqual([r["outcome"] for r in send_guard._ledger()], ["sent", "held", "not approved"])

    def test_an_approved_hold_is_sent(self):
        result = self.send(body="The invoice for $400 is attached.")
        self.assertTrue(self.asked[0]["force_prompt"])
        self.assertTrue(result.startswith("Sent"))
        self.assertEqual([r["outcome"] for r in send_guard._ledger()], ["held", "sent"])

    def test_off_nothing_changes(self):
        settings.update_settings(host_features={})
        self.send(body="The invoice for $400 is attached.")
        self.assertFalse(self.asked[0]["force_prompt"])
        self.assertEqual(send_guard._ledger(), [])


if __name__ == "__main__":
    unittest.main()
