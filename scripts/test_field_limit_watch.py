"""Sign-in expiry and usage limits for scheduled work: warn early, alert, re-run after the reset, never repeat work
(2.4.0, a user's field report; host feature limit_watch, services/limit_watch.py).

No provider, model or phone is reached: usage windows, sign-ins and the alert are fakes. Run:
python scripts/test_field_limit_watch.py
"""
import inspect
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-limits-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import settings, task_scheduler  # noqa: E402
from services import field_alerts, limit_watch, task_recovery  # noqa: E402
from services.task_service import task_service  # noqa: E402


def row(blocked=False, near=False, used=50, resets=None):
    resets = resets or time.time() + 3600
    return {"endpoint_id": "ep1", "name": "Claude", "blocked": blocked, "near_limit": near, "resets_at": resets,
            "windows": [{"name": "5-hour", "used_percent": used, "resets_at": resets, "near_limit": near,
                         "blocked": blocked}]}


class Limits(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.task = task_service.create_task("Morning brief", "write the brief", "interval", interval_seconds=3600)
        self.told, self.keys = [], set()
        self.rows = []
        self.blocked = None

        async def fake_tell(key, text, level="warning"):
            if key in self.keys:
                return None
            self.keys.add(key)
            self.told.append(text)
            return "sent"
        self.patches = [
            patch.object(field_alerts, "tell_owner", fake_tell),
            patch.object(task_scheduler, "task_endpoint_id", lambda task: "ep1"),
            patch.object(limit_watch, "windows", lambda: self.rows),
            patch.object(limit_watch, "blocked_until", lambda endpoint: self.blocked),
            patch.object(limit_watch, "sign_in_problem", lambda endpoint: None),
        ]
        for p in self.patches:
            p.start()
        limit_watch._last_sweep.clear()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        settings.update_settings(host_features={})
        task_service.delete_task(self.task["id"])

    def on(self, *more):
        settings.update_settings(host_features={"limit_watch": True, **{m: True for m in more}})

    async def test_off_nothing_is_told_or_held(self):
        self.rows = [row(blocked=True, near=True, used=100)]
        self.blocked = time.time() + 600
        self.assertEqual(await limit_watch.sweep(), [])
        self.assertIsNone(limit_watch.hold(task_service.get_task(self.task["id"])))
        self.assertFalse(limit_watch.sweep_due("acct"))

    async def test_warns_early_once_then_alerts_when_blocked(self):
        self.on()
        self.rows = [row(near=True, used=92)]
        await limit_watch.sweep()
        await limit_watch.sweep()
        self.assertEqual(len(self.told), 1, "once per window")
        self.assertIn("92%", self.told[0])
        self.assertIn("Morning brief", self.told[0])
        self.rows = [row(blocked=True, near=True, used=100)]
        await limit_watch.sweep()
        self.assertEqual(len(self.told), 2)
        self.assertIn("reached its usage limit", self.told[1])

    async def test_a_lost_sign_in_is_told(self):
        self.on()
        with patch.object(limit_watch, "sign_in_problem", lambda endpoint: "its sign-in has run out"):
            await limit_watch.sweep()
        self.assertEqual(len(self.told), 1)
        self.assertIn("sign in again", self.told[0])

    async def test_no_scheduled_work_no_alert(self):
        self.on()
        task_service._tasks[self.task["id"]]["enabled"] = False
        self.rows = [row(blocked=True, used=100)]
        self.assertEqual(await limit_watch.sweep(), [])

    def test_sweeps_are_spaced(self):
        self.on()
        self.assertTrue(limit_watch.sweep_due("acct", now=1000))
        self.assertFalse(limit_watch.sweep_due("acct", now=1000 + 60))
        self.assertTrue(limit_watch.sweep_due("acct", now=1000 + limit_watch.SWEEP_SECONDS + 1))

    async def test_a_blocked_run_is_held_and_runs_once_after_the_reset(self):
        self.on()
        self.blocked = time.time() + 1800
        ran = []

        async def fake_complete(brain, prompt, task, surface, used=None):
            ran.append(prompt)
            return "done"
        with patch.object(task_scheduler, "complete", fake_complete), \
                patch.object(task_scheduler, "_task_brain", lambda task, session_id=None: _Brain()):
            await task_scheduler._run_task_tagged(task_service.get_task(self.task["id"]), "manual")
            self.assertEqual(ran, [], "nothing started while blocked")
            run = task_service.list_runs(self.task["id"])[0]
            self.assertIn("Held", run["error"])
            stored = task_service._tasks[self.task["id"]]
            self.assertAlmostEqual(stored["after_reset_at"], self.blocked + limit_watch.AFTER_RESET, delta=1)
            self.assertEqual(limit_watch.due_after_reset(), [])
            due = limit_watch.due_after_reset(now=stored["after_reset_at"] + 1)
            self.assertEqual([t["id"] for t in due], [self.task["id"]])
            again = limit_watch.after_reset_run(due[0])
            self.assertEqual(limit_watch.due_after_reset(now=time.time() + 99999), [], "taken once")
            await task_scheduler._run_task_tagged(again, "after_reset")
        self.assertEqual(len(ran), 1, "the after-reset run is not held again")
        self.assertIn("after the reset", ran[0])

    def test_a_usage_limit_failure_retries_at_the_reset(self):
        self.on("task_run_recovery")
        reset = time.time() + 5 * 3600
        with patch.object(limit_watch, "reset_at", lambda endpoint: reset), \
                patch("core.bot_assignments.evidence", lambda run_id, card_id=None: {}):
            decided = task_recovery.on_failure(self.task["id"], "You've hit your limit")
        self.assertEqual(decided["failure_cause"], "usage_limit")
        stored = task_service._tasks[self.task["id"]]
        self.assertAlmostEqual(stored["retry_at"], reset + limit_watch.AFTER_RESET, delta=2)

    def test_retries_and_held_runs_wake_the_lane_on_their_own(self):
        source = inspect.getsource(task_scheduler._tick_account)
        self.assertIn("recovery.due_retries()", source)
        self.assertIn("limit_watch.due_after_reset()", source)


class _Brain:
    session_id = None
    model = None

    async def connect(self):
        pass

    async def disconnect(self):
        pass


if __name__ == "__main__":
    unittest.main()
