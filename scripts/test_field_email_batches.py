"""Scheduled email and batch mailing: approve the exact list once, send it spaced out, skip repliers, cancel, never
twice (2.4.0, a user's field report; host feature email_batches, services/email_batches.py).

Nothing is sent: the account check, the inbox, the sender and the gate are fakes. Run:
python scripts/test_field_email_batches.py
"""
import asyncio
import os
import sys
import tempfile
import time
import types
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-batches-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import email_read, email_send, permissions, settings, tool_registry  # noqa: E402
from core.permissions import Decision  # noqa: E402
from services import email_batches, field_alerts, send_guard  # noqa: E402

OWNER = "owner-1"


def fake_validate(args, user):
    to = [a.strip() for a in str(args.get("to") or "").split(",") if a.strip()]
    if not to:
        raise ValueError("Enter at least one recipient")
    if any(a.endswith("@blocked.com") for a in to):
        raise ValueError("blocked-recipient list: " + to[0])
    return {"from": args["from_account"], "via": "Google", "account_id": "g1", "to": to, "cc": [],
            "subject": args.get("subject"), "body": args.get("body"), "in_reply_to": None}


def msgs(n):
    return [{"to": f"p{i}@example.com", "subject": f"Hello {i}", "body": f"Hi {i}, a quick note."} for i in range(n)]


class Batches(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        for path in (email_batches._file(), send_guard._file()):
            if os.path.exists(path):
                os.remove(path)
        settings.update_settings(host_features={"email_batches": True})
        self.asked, self.sent, self.replied, self.told = [], [], set(), []
        self.answer = Decision("allow", "")

        async def fake_decide(**kwargs):
            self.asked.append(kwargs)
            return self.answer

        async def fake_send(message, user):
            self.sent.append((message["to"][0], user))
            return {"from": message["from"], "id": "x"}

        async def fake_list(user, account=None, folder="inbox", query="", since=None, unread_only=False, limit=20):
            who = query.removeprefix("from:")
            return {"account": account, "rows": [{"from": who}] if who in self.replied else []}
        self.patches = [patch.object(permissions, "decide", fake_decide), patch.object(email_send, "send", fake_send),
                        patch.object(email_send, "validate", fake_validate),
                        patch.object(email_read, "list_messages", fake_list),
                        patch.object(tool_registry, "_tab_task_owner", lambda ctx: OWNER),
                        patch.object(field_alerts, "tell_owner_soon",
                                     lambda key, text, level="warning": self.told.append(text))]
        for p in self.patches:
            p.start()
        self.ctx = types.SimpleNamespace(permission_surface="chat:s1", is_admin=False, turn_taint=None)

    def tearDown(self):
        for p in self.patches:
            p.stop()
        settings.update_settings(host_features={})

    async def batch(self, n=3, **more):
        args = {"from_account": "me@mine.com", "messages": msgs(n), "spacing_minutes": 5, **more}
        return await tool_registry._send_email_batch(args, self.ctx)

    def test_off_the_tools_are_not_listed(self):
        names = {s.name for s in tool_registry.specs(tool_registry.CLAUDE)}
        self.assertTrue(email_batches.TOOL_NAMES <= names)
        settings.update_settings(host_features={})
        names = {s.name for s in tool_registry.specs(tool_registry.CLAUDE)}
        self.assertFalse(email_batches.TOOL_NAMES & names)

    async def test_one_approval_for_the_exact_list(self):
        text = await self.batch()
        self.assertIn("Approved and scheduled", text)
        self.assertEqual(len(self.asked), 1, "one approval for the whole batch")
        self.assertTrue(self.asked[0]["force_prompt"], "always asked")
        self.assertIn("Send 3 emails", self.asked[0]["title"])
        self.assertIn("p2@example.com", self.asked[0]["description"])
        self.assertEqual(self.sent, [], "nothing goes at approval")

    async def test_a_refused_or_invalid_batch_is_not_saved(self):
        self.answer = Decision("deny", "No.")
        self.assertIn("Not scheduled", await self.batch())
        self.answer = Decision("allow", "")
        bad = await tool_registry._send_email_batch(
            {"from_account": "me@mine.com", "messages": [{"to": "a@blocked.com", "subject": "s", "body": "b"}]}, self.ctx)
        self.assertIn("Message 1", bad)
        self.assertIn("blocked-recipient", bad)
        self.assertEqual(email_batches.list_for(OWNER), [])

    async def test_sent_spaced_one_at_a_time(self):
        await self.batch(3)
        now = time.time()
        await email_batches.send_due(now=now + 1)
        await email_batches.send_due(now=now + 2)
        self.assertEqual([s[0] for s in self.sent], ["p0@example.com"], "the next waits for its time")
        await email_batches.send_due(now=now + 301)
        await email_batches.send_due(now=now + 601)
        self.assertEqual([s[0] for s in self.sent], ["p0@example.com", "p1@example.com", "p2@example.com"])
        self.assertTrue(all(user == OWNER for _, user in self.sent), "sent as its owner")
        self.assertEqual(email_batches.list_for(OWNER)[0]["status"], "done")
        self.assertEqual([r["outcome"] for r in send_guard._ledger()], ["sent"] * 3, "in the send ledger")

    async def test_anyone_who_replied_is_skipped(self):
        await self.batch(2)
        self.replied.add("p1@example.com")
        now = time.time()
        await email_batches.send_due(now=now + 1)
        await email_batches.send_due(now=now + 301)
        self.assertEqual([s[0] for s in self.sent], ["p0@example.com"])
        states = [m["status"] for m in email_batches.list_for(OWNER)[0]["messages"]]
        self.assertEqual(states, ["sent", "skipped"])

    async def test_cancel_a_recipient_or_the_whole_batch(self):
        await self.batch(3)
        batch_id = email_batches.list_for(OWNER)[0]["id"]
        text = await tool_registry._cancel_email_batch({"batch_id": batch_id, "recipient": "p1@example.com"}, self.ctx)
        self.assertIn("Cancelled 1", text)
        self.assertEqual(self.asked[-1]["tool"], "cancel_email_batch", "through the gate")
        with self.assertRaises(email_batches.BatchError):
            email_batches.cancel("someone-else", batch_id)
        now = time.time()
        for step in (1, 301, 601):
            await email_batches.send_due(now=now + step)
        self.assertEqual([s[0] for s in self.sent], ["p0@example.com", "p2@example.com"])
        await self.batch(2)
        second = email_batches.list_for(OWNER)[0]["id"]
        email_batches.cancel(OWNER, second)
        await email_batches.send_due(now=now + 9999)
        self.assertEqual(len(self.sent), 2)
        self.assertEqual(email_batches.list_for(OWNER)[0]["status"], "cancelled")

    async def test_a_changed_batch_is_held_not_sent(self):
        await self.batch(2)
        rows = email_batches._load()
        rows[0]["messages"][0]["body"] = "Something else entirely."
        email_batches._save(rows)
        await email_batches.send_due(now=time.time() + 1)
        self.assertEqual(self.sent, [])
        self.assertEqual(email_batches.list_for(OWNER)[0]["status"], "held")

    async def test_one_cut_off_mid_send_is_never_sent_again(self):
        await self.batch(2)
        email_batches._mark(email_batches._load()[0]["id"], 0, "sending", "")
        now = time.time()
        await email_batches.send_due(now=now + 1)
        self.assertEqual(self.sent, [], "nothing else goes while one is in flight")
        await email_batches.send_due(now=now + email_batches.STUCK_SECONDS + 5)
        states = [m["status"] for m in email_batches.list_for(OWNER)[0]["messages"]]
        self.assertEqual(states[0], "unsure")
        self.assertEqual(len(self.told), 1)
        self.assertIn("Check Sent", self.told[0])
        await email_batches.send_due(now=now + email_batches.STUCK_SECONDS + 400)
        self.assertEqual([s[0] for s in self.sent], ["p1@example.com"], "the unsure one is not sent again")

    async def test_a_scheduled_single_email(self):
        when = "2030-01-01T09:00"
        text = await tool_registry._schedule_email({"from_account": "me@mine.com", "to": "pat@example.com",
                                                    "subject": "Later", "body": "Hi.", "send_at": when}, self.ctx)
        self.assertIn("Not scheduled", text, "more than 60 days ahead is refused")
        soon = time.strftime("%Y-%m-%dT%H:%M", time.localtime(time.time() + 3600))
        text = await tool_registry._schedule_email({"from_account": "me@mine.com", "to": "pat@example.com",
                                                    "subject": "Later", "body": "Hi.", "send_at": soon}, self.ctx)
        self.assertIn("Approved and scheduled", text)
        self.assertIn("Send an email", self.asked[-1]["title"])
        await email_batches.send_due(now=time.time() + 60)
        self.assertEqual(self.sent, [])
        await email_batches.send_due(now=time.time() + 3700)
        self.assertEqual([s[0] for s in self.sent], ["pat@example.com"])

    async def test_off_nothing_is_sent(self):
        await self.batch(1)
        settings.update_settings(host_features={})
        self.assertEqual(await email_batches.send_due(now=time.time() + 10), [])
        self.assertEqual(self.sent, [])


if __name__ == "__main__":
    unittest.main()
