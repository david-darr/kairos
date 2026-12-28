"""Kip reaching the person under full_autonomy (services/kip_contact.py): a contact goes out through the one gate with no
card, and only a row of core/full_autonomy.py's table makes a decision card, which is then the one question. Reach me is
a stand-in: nothing leaves. Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_full_autonomy_kip.py"""
import os
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_full_autonomy_gate as base  # noqa: E402

from core import full_autonomy as fa, host_features  # noqa: E402
from services import front_desk, front_desk_watch as store, kip_contact, kip_opportunities, parked_steps, reach_me  # noqa: E402

ON = {"full_autonomy", "standing_rules", "kip_contact_intents", "kip_outreach_live"}
TEXT = "Your flight moved to 9:40"


class Contact(base.GateCase):
    def setUp(self):
        super().setUp()
        self.flags = set(ON)
        self.stop_for = None
        self.kip = front_desk.ensure()["id"]
        front_desk.main_thread_id()
        self.sent = AsyncMock(return_value="Sent to the person: SMS.")
        self.rang = AsyncMock(return_value="Called the person.")
        self.preview = {"held": None, "channel": "sms"}
        real_judge = fa.judge
        for item in (patch.object(host_features, "enabled", lambda name: name in self.flags),
                     patch.object(store, "DIRECTORY", os.path.join(self.dir.name, "watch")),
                     patch.object(fa, "judge", lambda facts: fa.verdict(self.stop_for) if self.stop_for else real_judge(facts)),
                     patch.object(kip_opportunities, "preview", lambda *a, **k: self.preview),
                     patch.object(reach_me, "message_me", self.sent), patch.object(reach_me, "call_me", self.rang),
                     patch.object(reach_me, "_owner", lambda account: "local")):
            item.start()
            self.addCleanup(item.stop)
        with store.LOCK:
            data = kip_opportunities._read()
            data.setdefault("items", {})["o1"] = {"id": "o1", "occurrence": "f1", "source_revision": "r1", "state": "observed",
                                                  "counts": {"drafted": 0, "delivered": 0, "acted": 0}}
            store.write("opportunities", data)
        self.key = kip_contact.intent(data["items"]["o1"], urgent=True)["key"]

    async def send(self, text=TEXT, **kw):
        return await kip_contact.dispatch(self.key, text, account="local", **kw)

    def card(self):
        return kip_contact.decisions()[0]

    def answer(self, yes, **changes):
        card = self.card()
        return kip_contact.decide(card["id"], yes, **{"preview": card["preview"], "recipients": card["recipients"],
                                                      "actor": "local", **changes})

    async def test_a_contact_that_passes_goes_out_with_no_card(self):
        row = await self.send()
        self.assertEqual((row["state"], kip_contact.decisions(), self.waiting()), ("sent", [], []))
        self.assertEqual(self.sent.await_args.args[3], self.key)

    async def test_a_row_makes_the_one_card_and_a_yes_sends_exactly_that(self):
        self.stop_for = "asked-first"
        row = await self.send()
        self.sent.assert_not_called()
        self.assertEqual((row["state"], row["reason"], row["decision"]), ("held", "waiting for your answer", self.card()["id"]))
        self.assertEqual((self.card()["preview"], self.card()["recipients"]), (TEXT, ["local"]))
        self.assertEqual((self.waiting(), self.told), ([], []), "his own card is the one question")
        self.assertTrue(self.answer(True)["ok"])
        self.assertEqual(kip_contact.listing()[0]["state"], "planned")
        self.assertEqual((await self.send())["state"], "sent")
        self.assertEqual((await self.send())["state"], "sent")
        self.assertEqual((self.sent.await_count, len(kip_contact.decisions())), (1, 1))

    async def test_a_no_cancels_it(self):
        self.stop_for = "asked-first"
        await self.send()
        self.answer(False)
        self.assertEqual((await self.send())["state"], "cancelled")
        self.sent.assert_not_called()

    async def test_a_changed_card_text_or_time_needs_a_new_yes(self):
        self.stop_for = "asked-first"
        await self.send()
        self.assertEqual(self.answer(True, preview="Something else")["reason"], "changed")
        self.assertEqual((await self.send())["state"], "held")
        kip_contact._set(self.key, time.time(), state="planned")
        await self.send()
        self.assertTrue(self.answer(True)["ok"])
        self.assertEqual((await self.send("Another text"))["state"], "held", "the yes was for the first text")
        self.sent.assert_not_called()

    async def test_a_yes_that_ran_out_is_asked_again(self):
        self.stop_for = "asked-first"
        await self.send()
        self.answer(True)
        self.assertEqual((await self.send(now=time.time() + 2 * 86400))["state"], "held")
        self.sent.assert_not_called()

    async def test_quiet_hours_and_stop_still_hold_after_the_yes(self):
        self.stop_for = "asked-first"
        await self.send()
        self.answer(True)
        self.preview = {"held": "Quiet hours", "channel": "sms"}
        self.assertEqual((await self.send())["reason"], "Quiet hours")
        kip_contact.cancel_for(stop=True)
        self.preview = {"held": None, "channel": "sms"}
        self.assertEqual((await self.send())["state"], "cancelled")
        self.sent.assert_not_called()

    async def test_stop_before_the_yes_stays_stopped(self):
        self.stop_for = "asked-first"
        await self.send()
        kip_contact.cancel_for(stop=True)
        self.answer(True)
        self.assertEqual(kip_contact.listing()[0]["state"], "cancelled")

    async def test_the_urgent_call_asks_once_and_rings_once(self):
        kip_contact._set(self.key, 100, state="sent")
        self.stop_for = "asked-first"

        async def call(at):
            return await kip_contact.urgent_call(self.key, "Flight moved", now=at, due_at=at + 5000, account="local")
        now = time.time()
        self.assertFalse((await call(now))["called"])
        self.assertFalse((await call(now + 60))["called"])
        self.assertEqual(len(kip_contact.decisions()), 1)
        self.answer(True)
        kip_contact._set(self.key, 100)
        self.assertTrue((await call(now + 120))["called"])
        self.assertEqual(self.rang.await_count, 1)

    async def test_without_the_feature_no_card_is_ever_made(self):
        self.flags.discard("full_autonomy")
        self.stop_for = "asked-first"
        self.assertEqual((await self.send())["state"], "sent")      # reaching only the person, as before
        self.assertEqual((kip_contact.decisions(), parked_steps._load()), ([], []))

    async def test_live_stays_off_in_code(self):
        self.assertIs(host_features.FEATURES["kip_outreach_live"], False)
        self.flags.discard("kip_outreach_live")
        self.assertEqual((await self.send())["state"], "dry_run")
        self.sent.assert_not_called()


if __name__ == "__main__":
    unittest.main()
