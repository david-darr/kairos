"""2.4.0 Kip §3/§4 live outreach (host feature kip_outreach_live, off by default; David's yes 2026-12-18): a live
send asks the one gate as Kip, checks a bound approval, rechecks just before it goes, leaves a receipt; the one urgent
call follows call_rule and is never made twice. Fake transports only: Reach me is replaced, nothing reaches a number.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_kip_outreach_live.py"""
import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory

DATA = TestDataDirectory(prefix="kip-live-test-")
os.environ["JARVIS_DATA_DIR"] = DATA.name
from core import permissions  # noqa: E402
from services import front_desk_watch as store, kip_contact, kip_opportunities, reach_me  # noqa: E402

FREE = {"held": None, "channel": "sms"}


class Live(unittest.TestCase):
    flags = {"kip_contact_intents", "kip_shadow", "kip_outreach_live"}

    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix="kairos-kip-live-")
        self.addCleanup(folder.cleanup)
        self.gate = AsyncMock(return_value=permissions.Decision("allow"))
        self.sent = AsyncMock(return_value="Sent to the person: SMS.")
        self.rang = AsyncMock(return_value="Called the person.")
        self.preview = {"value": FREE}
        for p in (patch.object(store, "DIRECTORY", folder.name),
                  patch("core.host_features.enabled", side_effect=lambda n: n in self.flags),
                  patch.object(store, "bot_id", lambda: "kip"), patch.object(store, "main_thread_id", lambda: "t1"),
                  patch.object(permissions, "decide", self.gate),
                  patch.object(permissions, "finish_bot_call", lambda *a: None),
                  patch.object(kip_opportunities, "preview", lambda *a, **k: self.preview["value"]),
                  patch.object(reach_me, "message_me", self.sent), patch.object(reach_me, "call_me", self.rang),
                  patch.object(reach_me, "_owner", lambda account: "david")):
            p.start()
            self.addCleanup(p.stop)
        with store.LOCK:
            data = kip_opportunities._read()
            data.setdefault("items", {})["o1"] = {"id": "o1", "occurrence": "f1", "source_revision": "r1",
                                                  "state": "observed", "counts": {"drafted": 0, "delivered": 0, "acted": 0}}
            store.write("opportunities", data)
        self.opp = data["items"]["o1"]

    def send(self, key, text="Your flight moved to 9:40", **kw):
        return asyncio.run(kip_contact.dispatch(key, text, account="david", **kw))

    def test_live_send_asks_the_gate_as_kip_and_leaves_a_verified_receipt(self):
        key = kip_contact.intent(self.opp)["key"]
        row = self.send(key)
        self.assertEqual(row["state"], "sent")
        asked = self.gate.await_args.kwargs
        self.assertEqual((asked["tool"], asked["agent_id"], asked["surface"]), ("message_me", "kip", "chat:t1"))
        self.assertEqual(self.sent.await_args.args[3], key, "the intent key is Reach me's idempotency key")
        self.assertEqual(kip_contact.receipts()[0]["state"], "done")

    def test_the_gate_refusing_holds_it_and_nothing_is_sent(self):
        self.gate.return_value = permissions.Decision("deny", "Stop everything is on")
        row = self.send(kip_contact.intent(self.opp)["key"])
        self.assertEqual(row["state"], "held")
        self.assertIn("Stop everything", row["reason"])
        self.sent.assert_not_called()

    def test_recheck_just_before_dispatch(self):
        key = kip_contact.intent(self.opp)["key"]

        async def quiet_while_asking(**kw):
            self.preview["value"] = {"held": "Quiet hours", "channel": "sms"}
            return permissions.Decision("allow")
        self.gate.side_effect = quiet_while_asking
        # preview is read twice: first free, then after the gate (quiet hours began while it waited)
        self.assertEqual(self.send(key)["state"], "held")
        self.sent.assert_not_called()

    def test_stop_while_the_gate_waits_cancels_it(self):
        key = kip_contact.intent(self.opp)["key"]

        async def stop(**kw):
            kip_contact.cancel_for(stop=True)
            return permissions.Decision("allow")
        self.gate.side_effect = stop
        self.assertEqual(self.send(key)["state"], "cancelled")
        self.sent.assert_not_called()

    def test_approval_bound_to_the_text_recipient_and_expiry(self):
        text = "Your flight moved to 9:40"
        ap = kip_contact.bind(text, ["david"], "david", ttl=60)
        changed = self.send(kip_contact.intent(self.opp)["key"], "Your flight moved to 10:40", approval_id=ap["id"])
        self.assertEqual(changed["state"], "held")
        self.assertIn("approval changed", changed["reason"])
        self.sent.assert_not_called()
        ap = kip_contact.bind(text, ["david"], "david", ttl=60)
        key = kip_contact.intent(self.opp, "reminder")["key"]
        self.assertEqual(self.send(key, text, approval_id=ap["id"])["state"], "sent")
        expired = kip_contact.bind(text, ["david"], "david", ttl=-1)
        urgent = kip_contact.intent(self.opp, "urgent")["key"]
        self.assertIn("approval expired", self.send(urgent, text, approval_id=expired["id"])["reason"])

    def test_not_delivered_is_partial_never_done(self):
        self.sent.return_value = "Not delivered: SMS: the number did not accept it."
        key = kip_contact.intent(self.opp)["key"]
        self.assertEqual(self.send(key)["state"], "failed")
        self.assertEqual(kip_contact.receipts()[0]["state"], "partial")

    def test_one_urgent_call_after_five_unanswered_minutes(self):
        key = kip_contact.intent(self.opp, "first", urgent=True, now=0)["key"]
        kip_contact._set(key, 100, state="sent")
        early = asyncio.run(kip_contact.urgent_call(key, "Flight moved", now=200, account="david"))
        self.assertFalse(early["called"])
        self.rang.assert_not_called()
        first = asyncio.run(kip_contact.urgent_call(key, "Flight moved", now=500, due_at=5000, account="david"))
        self.assertEqual((first["called"], first["answered"]), (True, True))
        self.assertEqual(self.gate.await_args.kwargs["tool"], "ring_me")
        again = asyncio.run(kip_contact.urgent_call(key, "Flight moved", now=900, due_at=5000, account="david"))
        self.assertEqual(again["reason"], "already called once for this")
        self.assertEqual(self.rang.await_count, 1)

    def test_off_nothing_goes_out(self):
        self.flags = {"kip_contact_intents", "kip_shadow"}
        key = kip_contact.intent(self.opp, "first", urgent=True, now=0)["key"]
        self.assertEqual(self.send(key)["state"], "dry_run")
        kip_contact._set(key, 100, state="sent")
        self.assertFalse(asyncio.run(kip_contact.urgent_call(key, "x", now=500, account="david"))["called"])
        self.gate.assert_not_called()
        self.sent.assert_not_called()
        self.rang.assert_not_called()


if __name__ == "__main__":
    unittest.main(verbosity=2)
