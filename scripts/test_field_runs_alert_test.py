"""Delivery self-test for phone alerts (2.4.0 field runs, field report item 4; host feature alert_self_test).

- Off: the routes answer 404.
- No phone paired and no phone way set up: a plain status line, nothing sent.
- A paired phone with the app way taking it: reached_phone, the channel named.
- App way with no phone notifications: sent, but says only this computer has it.
- A named way (Telegram) that took it: reached_phone and the label; skipped ways are listed.
- Nothing took it: ok false with the reasons. Back-to-back presses are held.

No phone, network or model: reach_me.deliver is faked. Run: python scripts/test_field_runs_alert_test.py
"""
import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-alert-test-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi import HTTPException  # noqa: E402

from core import settings  # noqa: E402
from routes import reach_me_routes  # noqa: E402
from services import alert_test, front_desk, reach_me  # noqa: E402
from feature_isolation import one_feature_at_a_time  # noqa: E402

one_feature_at_a_time()


def status_rows(**ready):
    return [{"id": c, "label": c.title(), "ready": bool(ready.get(c)), "detail": ""}
            for c in ("app", "telegram", "whatsapp", "sms", "discord")]


class SelfTest(unittest.TestCase):
    def setUp(self):
        alert_test._LAST.clear()
        settings.update_settings(host_features={"alert_self_test": True})
        self.patches = [patch.object(front_desk, "bot_id", lambda: "kip")]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        settings.update_settings(host_features={})

    def run_with(self, *, paired=0, push=0, rows=None, deliver=None):
        from core import mobile_activity, phone_devices
        with patch.object(phone_devices, "devices_for", lambda owner: [{"kind": "phone"}] * paired), \
                patch.object(mobile_activity, "devices", lambda owner: [{"preferences": {}}] * push), \
                patch.object(reach_me, "message_status", lambda account=None: rows or status_rows()), \
                patch.object(reach_me, "deliver", deliver or (lambda *a, **k: self._never())):
            return asyncio.run(alert_test.send_test())

    async def _never(self):
        raise AssertionError("nothing should be sent with no phone")

    def test_off_the_routes_are_not_there(self):
        settings.update_settings(host_features={})
        with self.assertRaises(HTTPException) as caught:
            asyncio.run(reach_me_routes.send_test(user="owner"))
        self.assertEqual(caught.exception.status_code, 404)

    def test_no_phone_says_so_and_sends_nothing(self):
        result = self.run_with()
        self.assertFalse(result["ok"])
        self.assertIn("No phone is paired", result["line"])
        self.assertNotIn("Remote Control", result["line"])
        self.assertFalse(result["status"]["ready"])

    def test_a_paired_phone_reached_through_the_app(self):
        async def deliver(account, bot_id, text, via=None):
            return {"ok": True, "channel": "app", "note": "", "tried": []}
        result = self.run_with(paired=1, push=1, rows=status_rows(app=True), deliver=deliver)
        self.assertTrue(result["ok"])
        self.assertTrue(result["reached_phone"])
        self.assertEqual(result["channel"], "app")
        self.assertIn("In the Kairos app", result["line"])

    def test_the_app_without_a_phone_is_not_called_a_phone(self):
        async def deliver(account, bot_id, text, via=None):
            return {"ok": True, "channel": "app", "note": "", "tried": []}
        result = self.run_with(rows=status_rows(telegram=True), deliver=deliver)
        self.assertTrue(result["status"]["ready"], "a Telegram way is a phone way")
        self.assertFalse(result["reached_phone"])
        self.assertIn("only this computer", result["line"])

    def test_a_named_way_and_the_skipped_ones(self):
        async def deliver(account, bot_id, text, via=None):
            return {"ok": True, "channel": "telegram", "note": "",
                    "tried": [{"channel": "app", "reason": "No phone has Kairos notifications on"}]}
        result = self.run_with(rows=status_rows(telegram=True), deliver=deliver)
        self.assertTrue(result["reached_phone"])
        self.assertEqual(result["channel"], "telegram")
        self.assertIn("Skipped first", result["line"])

    def test_nothing_took_it(self):
        async def deliver(account, bot_id, text, via=None):
            return {"ok": False, "channel": None, "note": "",
                    "tried": [{"channel": "telegram", "reason": "refused"}]}
        result = self.run_with(rows=status_rows(telegram=True), deliver=deliver)
        self.assertFalse(result["ok"])
        self.assertIn("refused", result["line"])

    def test_presses_back_to_back_are_held(self):
        async def deliver(account, bot_id, text, via=None):
            return {"ok": True, "channel": "app", "note": "", "tried": []}
        self.run_with(paired=1, rows=status_rows(app=True), deliver=deliver)
        second = self.run_with(paired=1, rows=status_rows(app=True), deliver=deliver)
        self.assertFalse(second["ok"])
        self.assertIn("Wait", second["line"])


if __name__ == "__main__":
    unittest.main()
