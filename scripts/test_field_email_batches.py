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
from feature_isolation import one_feature_at_a_time  # noqa: E402

one_feature_at_a_time()

OWNER = "owner-1"


def fake_validate(args, user):
    to = [a.strip() for a in str(args.get("to") or "").split(",") if a.strip()]
    if not to:
        raise ValueError("Enter at least one recipient")
    if any(a.endswith("@blocked.com") for a in to):
        raise ValueError("blocked-recipient list: " + to[0])
    return {"from": args["from_account"], "via": "Google", "account_id": "g1", "to": to, "cc": [a.strip() for a in str(args.get("cc") or "").split(",") if a.strip()],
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

    async def test_the_card_names_every_copy_and_opens_every_text(self):
        list_ = msgs(3)
        list_[1]["cc"] = "copy@example.com"
        list_[2]["body"] = "Something quite different. " * 100
        await self.batch(messages=list_)
        card = self.asked[-1]
        self.assertIn("2. p1@example.com (Cc copy@example.com): Hello 1", card["description"])
        self.assertIn("different texts", card["description"])
        self.assertEqual([entry["value"] for entry in card["whole"]], [m["body"] for m in list_])
        self.assertIn("Cc copy@example.com", card["whole"][1]["label"])
        self.assertEqual(email_batches.list_for(OWNER)[0]["messages"][1]["cc"], ["copy@example.com"], "and on the Scheduled list")

    async def test_one_short_text_for_all_needs_nothing_more(self):
        same = [{**m, "body": "The office is closed on Friday."} for m in msgs(3)]
        await self.batch(messages=same)
        self.assertNotIn("different texts", self.asked[-1]["description"])
        self.assertIsNone(self.asked[-1]["whole"])

    async def test_what_the_card_had_to_shorten_can_be_opened(self):
        same = [{"to": f"p{i}@example.com", "cc": f"c{i}@example.com", "subject": "News", "body": "x" * 1300} for i in range(60)]
        await self.batch(messages=same)
        whole = self.asked[-1]["whole"]
        self.assertIn("60. p59@example.com (Cc c59@example.com): News", whole[0]["value"])
        self.assertEqual(whole[1]["value"], "x" * 1300)
        huge = [{**m, "body": f"{i}" + "y" * 9000} for i, m in enumerate(same)]
        await self.batch(messages=huge)
        self.assertIn("not shown", self.asked[-1]["whole"][-1]["value"], "what cannot be opened is said")
        self.assertLess(sum(len(e["value"]) for e in self.asked[-1]["whole"]), 220_000)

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

    async def test_a_reply_check_that_fails_is_made_again(self):
        """An inbox out of reach for a minute held the message for good."""
        await self.batch(3)
        self.replied.add("p1@example.com")
        now = time.time()
        works = email_read.list_messages

        async def broken(*args, **kwargs):
            raise RuntimeError("inbox out of reach")
        with patch.object(email_read, "list_messages", broken):
            for after in (1, 60, 302):
                await email_batches.send_due(now=now + after)
        self.assertEqual(self.sent, [], "nothing goes unchecked")
        rows = email_batches.list_for(OWNER)[0]["messages"]
        self.assertEqual({m["status"] for m in rows}, {"pending"})
        self.assertIn("checked again", rows[0]["note"])
        self.assertIs(email_read.list_messages, works)
        for after in range(900, 905):
            await email_batches.send_due(now=now + after)
        self.assertEqual([s[0] for s in self.sent], ["p0@example.com", "p2@example.com"])
        self.assertEqual([m["status"] for m in email_batches.list_for(OWNER)[0]["messages"]], ["sent", "skipped", "sent"])

    async def test_a_reply_check_that_keeps_failing_holds_it_and_says_so(self):
        await self.batch(2)
        now = time.time()

        async def broken(*args, **kwargs):
            raise RuntimeError("inbox out of reach")
        with patch.object(email_read, "list_messages", broken):
            for minute in range(0, email_batches.REPLY_CHECK_HOURS * 60, 30):
                await email_batches.send_due(now=now + 1 + minute * 60)
                self.assertEqual(self.told, [])
            await email_batches.send_due(now=now + email_batches.REPLY_CHECK_HOURS * 3600 + 5)
        first = email_batches.list_for(OWNER)[0]["messages"][0]
        self.assertEqual(first["status"], "held")
        self.assertEqual(len(self.told), 1)
        self.assertIn("p0@example.com", self.told[0])
        self.assertIn("25 tries", self.told[0])
        await email_batches.send_due(now=now + email_batches.REPLY_CHECK_HOURS * 3600 + 6)
        self.assertNotIn("p0@example.com", [s[0] for s in self.sent])

    async def test_one_due_while_the_computer_was_off_is_not_held_after_one_look(self):
        """Due in the evening, the computer on again next morning and the network not up yet: one try, held for good, and
        the owner read that the inbox could not be read for 12 hours."""
        await self.batch(2)
        morning = time.time() + 14 * 3600

        async def broken(*args, **kwargs):
            raise RuntimeError("inbox out of reach")
        with patch.object(email_read, "list_messages", broken):
            await email_batches.send_due(now=morning)
            await email_batches.send_due(now=morning + email_batches.REPLY_CHECK_WAIT + 1)
            # Off again until the next day: the hours it was off are no tries.
            await email_batches.send_due(now=morning + 20 * 3600)
        self.assertEqual((self.told, self.sent), ([], []))
        self.assertEqual(email_batches.list_for(OWNER)[0]["messages"][0]["status"], "pending")
        await email_batches.send_due(now=morning + 21 * 3600)
        self.assertEqual([s[0] for s in self.sent], ["p0@example.com"])

    async def test_an_approved_batch_is_kept_however_many_came_after(self):
        await self.batch(2)
        waiting = email_batches.list_for(OWNER)[0]["id"]
        done = [{"id": f"d{i}", "owner": OWNER, "status": "done", "created_at": i, "messages": []} for i in range(260)]
        email_batches._save(email_batches._load() + done)
        kept = [b["id"] for b in email_batches._load()]
        self.assertEqual((kept[0], len(kept), kept[-1]), (waiting, 201, "d259"))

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

    async def test_cancelled_while_it_is_being_checked_does_not_go(self):
        """The checks before a send wait for the inbox and the rules; a cancel answered in that time holds."""
        from core import send_rules

        async def cancels(*args, **kwargs):
            who = self.recipient
            self.answers.append(email_batches.cancel(OWNER, self.batch_id, who)["cancelled"])
        for place, name in ((email_batches, "_replied"), (send_rules, "refusal")):
            for who, count, batch in (("p0@example.com", 1, "approved"), (None, 2, "cancelled")):
                with self.subTest(step=name, recipient=who):
                    self.answers, self.recipient, self.sent = [], who, []
                    await self.batch(2)
                    self.batch_id = email_batches.list_for(OWNER)[0]["id"]
                    with patch.object(place, name, cancels), patch.object(send_rules, "after_allow", lambda *a, **k: self.fail("counted as sent")):
                        await email_batches.send_due(now=time.time() + 1)
                    self.assertEqual((self.answers, self.sent), ([count], []))
                    row = email_batches.list_for(OWNER)[0]
                    self.assertEqual((row["messages"][0]["status"], row["status"]), ("cancelled", batch))
                    email_batches.cancel(OWNER, self.batch_id)

    async def test_what_the_checks_find_does_not_undo_a_cancel(self):
        """A check that ends in "held" or "skipped" says nothing about a message cancelled meanwhile."""
        for outcome in (True, RuntimeError("no inbox")):
            async def cancelled_first(*args):
                email_batches.cancel(OWNER, self.batch_id)
                if outcome is True:
                    return True
                raise outcome
            await self.batch(2)
            self.batch_id = email_batches.list_for(OWNER)[0]["id"]
            with patch.object(email_batches, "_replied", cancelled_first):
                await email_batches.send_due(now=time.time() + 1)
            row = email_batches.list_for(OWNER)[0]
            self.assertEqual([row["status"]] + [m["status"] for m in row["messages"]], ["cancelled"] * 3)

    async def test_two_passes_at_once_send_one_message_once(self):
        gate = asyncio.Event()

        async def slow(*args):
            await gate.wait()
            return False
        await self.batch(2)
        with patch.object(email_batches, "_replied", slow):
            passes = [asyncio.create_task(email_batches.send_due(now=time.time() + 1)) for _ in range(2)]
            await asyncio.sleep(0)
            gate.set()
            await asyncio.gather(*passes)
        self.assertEqual([s[0] for s in self.sent], ["p0@example.com"])

    async def test_a_send_that_ended_is_not_called_unsure(self):
        """The list was read while it was going; it has gone since, so nobody is told to check Sent."""
        await self.batch(2)
        batch_id = email_batches._load()[0]["id"]
        email_batches._mark(batch_id, 0, "sending", "")
        seen = email_batches._load()[0]
        email_batches._mark(batch_id, 0, "sent", "")
        email_batches._next_due(seen, time.time() + email_batches.STUCK_SECONDS + 5)
        self.assertEqual(email_batches._load()[0]["messages"][0]["status"], "sent")
        self.assertEqual(self.told, [])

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

    async def test_one_cut_off_mid_send_is_told_though_its_batch_was_cancelled(self):
        await self.batch(2)
        batch_id = email_batches._load()[0]["id"]
        email_batches._mark(batch_id, 0, "sending", "")
        email_batches.cancel(OWNER, batch_id)
        now = time.time()
        await email_batches.send_due(now=now + 1)
        self.assertEqual(self.told, [], "it may still be on its way")
        for later in (5, 400):
            await email_batches.send_due(now=now + email_batches.STUCK_SECONDS + later)
        row = email_batches.list_for(OWNER)[0]
        self.assertEqual([row["status"]] + [m["status"] for m in row["messages"]], ["cancelled", "unsure", "cancelled"])
        self.assertEqual(len(self.told), 1)
        self.assertIn("Check Sent", self.told[0])
        self.assertEqual(self.sent, [])

    async def test_no_answer_is_not_a_failure(self):
        """AH2: it may be out, so it is "unsure" in the batch and in the ledger, and the same email again is held."""
        async def silent(message, user):
            raise email_send.Unconfirmed("no answer")
        await self.batch(1)
        with patch.object(email_send, "send", silent):
            await email_batches.send_due(now=time.time() + 1)
        batch = email_batches.list_for(OWNER)[0]
        self.assertEqual([m["status"] for m in batch["messages"]], ["unsure"])
        self.assertEqual([row["outcome"] for row in send_guard._ledger()][-1], "unsure")
        self.assertIn("Check Sent", self.told[0])
        await email_batches.send_due(now=time.time() + 900)
        self.assertEqual(self.sent, [], "never sent again by itself")
        settings.update_settings(host_features={"email_batches": True, "send_guard": True})
        message = email_batches._load()[0]["messages"][0]
        self.assertTrue(any("they may already have it" in line for line in send_guard.check({**message, "from": "me@mine.com"}, OWNER)))

    async def test_the_card_says_when_the_same_email_may_already_be_out(self):
        settings.update_settings(host_features={"email_batches": True, "send_guard": True})
        await self.batch(2)
        self.assertIsNone(self.asked[-1]["bot_context"])
        first, second = email_batches._load()[0]["messages"]
        send_guard.record(first, OWNER, "unsure")
        send_guard.record(second, "someone-else", "sent")
        await self.batch(2)
        self.assertEqual(len(self.asked), 2, "a yes covers what its card showed")
        self.assertIn("so they may already have it", self.asked[-1]["description"])
        self.assertIn("so they may already have it", self.asked[-1]["bot_context"]["hold"])
        self.assertNotIn(second["to"][0] + " already", self.asked[-1]["description"], "another person's sends are their own")
        send_guard.record(second, OWNER, "sent")
        await self.batch(2)
        self.assertIn(f"The same email to {second['to'][0]} already went on", self.asked[-1]["description"])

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
