"""2.4.0 integration gates, the backend half that needs no screen (03 Integration gates.md): 06 interrupt, mute, a
lost audio route and a reconnect during a reply; 07 duplicate scheduled checks, a held contact in quiet hours,
recipients changed before approval and no redial; 10 a contact whose delivery is unknown, then its flag turned off.
Every 2.4.0 feature named here is on only inside its test. No model, no audio, no network, nothing sent.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_gates_backend.py"""
import asyncio
from types import SimpleNamespace
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_voice_trace import FakeConversation, Harness  # noqa: E402  (sets the test data folder)
from core import bot_routine_checks as checks, host_features  # noqa: E402
from services import agent_calls as calls, front_desk_watch as store, kip_contact, kip_opportunities  # noqa: E402


def features(*names):
    return patch.object(host_features, "enabled", side_effect=lambda name: name in names)


class Gate06(Harness):
    """Interrupt Kip mid-reply, mute, lose Bluetooth and reconnect: the old audio is stale, the microphone stays
    muted and the speaker stays paused until the person chooses, and nothing is replayed."""

    async def test_interrupt_mute_route_loss_and_reconnect(self):
        base = f"/api/agent-calls/{self.call['id']}"
        with features("voice_turn_state", "voice_capture_state"):
            FakeConversation.gate = asyncio.Event()
            stream = calls.turn(self.call, "Is the render done?", "t1")
            await anext(stream)
            heard = self.call["generation"]
            self.assertEqual((await self.client.post(base + "/interrupt", json={"generation": heard})).json(), {"ok": True})
            self.assertEqual((await self.client.post(base + "/capture", json={"state": "muted"})).status_code, 200)
            self.assertEqual((await self.client.post(base + "/route", json={"event": "lost"})).status_code, 200)
            voice = (await self.client.post(base + "/reconnect")).json()["voice"]
            FakeConversation.gate.set()
            [event async for event in stream]
            self.assertGreater(voice["generation"], heard + 1, "interrupt and reconnect each start a new generation")
            self.assertEqual((voice["state"], voice["capture"], voice["playback"]), ("muted", "muted", "paused"),
                             "no unintended microphone or speaker after the reconnect")
            stale = await self.client.post(base + "/interrupt", json={"generation": heard})
            self.assertEqual(stale.json(), {"ok": True, "stale": True}, "the old audio's late interrupt changes nothing")
            again = [e async for e in calls.turn(self.call, "Is the render done?", "t1")]
            self.assertTrue(again[-1].get("replayed"), "the request is answered from the record, not run again")


class KipStore(unittest.TestCase):
    flags: set = set()

    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix="kairos-gates-")
        self.addCleanup(folder.cleanup)
        for p in (patch.object(store, "DIRECTORY", folder.name), features(*self.flags)):
            p.start()
            self.addCleanup(p.stop)

    def opportunity(self):
        with store.LOCK:
            data = kip_opportunities._read()
            data.setdefault("items", {})["o1"] = {"id": "o1", "occurrence": "f1", "source_revision": "r1",
                                                  "state": "observed", "counts": {"drafted": 0, "delivered": 0, "acted": 0}}
            store.write("opportunities", data)
        return data["items"]["o1"]


class Gate07(KipStore):
    """Duplicate scheduled checks, a contact during quiet hours, recipients changed before approval, a missed call."""
    flags = {"kip_contact_intents", "kip_shadow", "scheduled_check_skip"}

    def test_only_unchanged_work_is_skipped_due_items_stay_and_nothing_is_sent_twice(self):
        kind = sorted(checks.CHECK_KINDS)[0]
        revision = {"value": "r1"}
        found = lambda ctx: checks.CheckResult(changed=True, summary="1 new", data={"revision": revision["value"]})
        with patch.dict(checks._checks, {kind: found}), patch.object(checks, "_BOOT", 0.0):
            first = asyncio.run(checks.run_checks("r", "b", None, [kind], {}, now=10_000, skip_unchanged=True))
            state = checks.checkpoint(first.state, first.revisions)
            twin = asyncio.run(checks.run_checks("r", "b", None, [kind], state, now=10_001, skip_unchanged=True))
            revision["value"] = "r2"
            changed = asyncio.run(checks.run_checks("r", "b", None, [kind], state, now=10_002, skip_unchanged=True))
        self.assertEqual((first.changed, twin.changed, twin.skip_reason, changed.changed),
                         (True, False, "unchanged_source", True), "only the unchanged duplicate is skipped")

        occurrence = self.opportunity()
        key = kip_contact.intent(occurrence, "first", urgent=True, now=0)["key"]
        with patch.object(kip_opportunities, "preview", lambda *a, **k: {"held": "Quiet hours", "channel": "app"}), \
                patch("services.reach_me.message_me", AsyncMock()) as sent:
            held = asyncio.run(kip_contact.dispatch(key, "Your 9:00 moved"))
        self.assertEqual(held["state"], "held")
        sent.assert_not_called()
        self.assertIn(key, [row["key"] for row in kip_contact.listing()], "the due item stays recorded")

        people = ["a@x.org"]
        approval = kip_contact.bind({"text": "Your 9:00 moved"}, people, "david", now=0)
        changed_people = kip_contact.check(approval["id"], {"text": "Your 9:00 moved"}, people + ["b@x.org"], "david",
                                           now=1)
        self.assertFalse(changed_people["ok"])
        self.assertTrue(changed_people["fresh_review"], "new recipients need a fresh review, not the old approval")

        kip_contact._set(key, 100, state="sent")
        self.assertTrue(kip_contact.call_rule(key, now=500, due_at=5_000)["allowed"])
        call = kip_contact.intent(occurrence, "urgent", urgent=True, now=600)["key"]
        kip_contact._set(call, 600, state="sent")       # the one call was placed and went unanswered
        self.assertFalse(kip_contact.call_rule(key, now=1_200, due_at=5_000)["allowed"], "a missed call is not redialled")


class Gate10(KipStore):
    """A send whose receipt never came, then the newest flag turned off and the store read again."""
    flags = {"kip_contact_intents", "kip_shadow", "kip_outreach_live"}

    def test_unknown_delivery_is_reconciled_once_and_survives_the_flag_going_off(self):
        key = kip_contact.intent(self.opportunity())["key"]
        with patch.object(kip_opportunities, "preview", lambda *a, **k: {"held": None, "channel": "app"}), \
                patch.object(store, "bot_id", lambda: "kip"), patch.object(store, "main_thread_id", lambda: None), \
                patch("core.permissions.decide", AsyncMock(return_value=SimpleNamespace(behavior="allow"))), \
                patch("core.permissions.finish_bot_call", lambda *a: None), \
                patch("services.reach_me.message_me", AsyncMock(side_effect=TimeoutError)) as sent:
            self.assertEqual(asyncio.run(kip_contact.dispatch(key, "hello"))["state"], "unknown")
            self.assertEqual(asyncio.run(kip_contact.dispatch(key, "hello"))["state"], "unknown")
        self.assertEqual(sent.await_count, 1, "no duplicate send")
        with features():
            from fastapi import FastAPI
            from fastapi.testclient import TestClient
            from routes import front_desk_watch_routes as routes
            app = FastAPI()
            app.include_router(routes.router)
            app.dependency_overrides[routes.owner] = lambda: "david"
            self.assertEqual(TestClient(app).get("/api/front-desk/contacts").status_code, 404, "new claims stop")
        self.assertEqual(kip_contact.listing()[0]["state"], "unknown", "the record is kept for when it comes back")


if __name__ == "__main__":
    unittest.main(verbosity=2)
