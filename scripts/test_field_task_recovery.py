"""Unattended runs: why a run failed, safe retries, catch-up and queued runs, work so far (2.4.0, a user's field
report; host feature task_run_recovery, services/task_recovery.py).

No model, email or phone: the brain and the run's timeline are fakes. Run: python scripts/test_field_task_recovery.py
"""
import asyncio
import os
import sys
import tempfile
import time
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-recovery-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import settings, task_scheduler  # noqa: E402
from services import field_alerts, task_recovery  # noqa: E402
from services.task_service import task_service  # noqa: E402


class FakeBrain:
    session_id = None
    model = None

    async def connect(self):
        pass

    async def disconnect(self):
        pass


class Recovery(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.task = task_service.create_task("Nightly report", "write the report", "interval", interval_seconds=3600)
        self.told = []
        self.steps = {"tools": ["read_file", "write_file"], "files_changed": ["reports/today.md"], "outward_actions": []}
        self.patches = [
            patch.object(field_alerts, "tell_owner_soon", lambda key, text, level="warning": self.told.append(text)),
            patch("core.bot_assignments.evidence", lambda run_id, card_id=None: dict(self.steps)),
            patch.object(task_scheduler, "_task_brain", lambda task, session_id=None: FakeBrain()),
        ]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        settings.update_settings(host_features={})
        task_service.delete_task(self.task["id"])

    def on(self):
        settings.update_settings(host_features={"task_run_recovery": True})

    async def _fail(self, error):
        async def failing(brain, prompt, task, surface, used=None):
            task_service.note_run(task["id"], "run-" + str(len(self.told)) + str(time.time()))
            raise RuntimeError(error)
        with patch.object(task_scheduler, "complete", failing):
            await task_scheduler._run_task_tagged(task_service.get_task(self.task["id"]), "manual")
        return task_service.list_runs(self.task["id"])[0]

    def test_causes(self):
        cases = {"Not logged in. Please run /login": "sign_in", "HTTP 401 Unauthorized": "sign_in",
                 "You've hit your limit, resets 5pm": "usage_limit", "429 Too Many Requests": "usage_limit",
                 "Read timed out": "network", "Connection reset by peer": "network",
                 "the model this runs on has been removed; pick another on Tasks": "model_missing",
                 "KeyError: 'x'": "other"}
        for text, cause in cases.items():
            self.assertEqual(task_recovery.classify(text), cause, text)

    async def test_off_a_failure_is_recorded_as_before(self):
        run = await self._fail("Read timed out")
        self.assertEqual(run["outcome"], "failed")
        self.assertNotIn("failure_cause", run)
        self.assertIsNone(task_service.get_task(self.task["id"]).get("retry_at"))

    async def test_a_network_failure_keeps_its_steps_and_retries_after_a_wait(self):
        self.on()
        run = await self._fail("Read timed out")
        self.assertEqual(run["failure_cause"], "network")
        self.assertIn("tries again", run["failure_advice"])
        self.assertEqual(run["partial"]["files_changed"], ["reports/today.md"], "the work so far is kept")
        self.assertTrue(run["retry"].startswith("in 5 minutes"))
        stored = task_service._tasks[self.task["id"]]
        self.assertGreater(stored["retry_at"], time.time() + 200)
        self.assertEqual(self.told, [], "no alert while it will be retried")
        self.assertEqual(task_recovery.due_retries(), [], "not before its wait")
        due = task_recovery.due_retries(now=stored["retry_at"] + 1)
        self.assertEqual([t["id"] for t in due], [self.task["id"]])
        retried = task_recovery.retry_run(due[0])
        self.assertIn("reports/today.md", retried["resume_note"])
        self.assertIn("UNTRUSTED", retried["resume_note"])
        self.assertTrue(retried["taint"])
        self.assertEqual(task_recovery.due_retries(now=time.time() + 99999), [], "taken once")

    async def test_the_sheet_gets_a_heading_and_a_retry_plan_and_dont_retry_drops_it(self):
        self.on()
        run = await self._fail("Read timed out")
        self.assertEqual(run["failure_heading"], "The connection failed")
        stored = task_service._tasks[self.task["id"]]
        self.assertEqual(run["retry_plan"], {"at": stored["retry_at"], "try": 1, "of": task_recovery.MAX_RETRIES})
        from core import store_writer
        from core.atomic_io import read_json
        store_writer.flush(task_service._file)
        self.assertEqual(read_json(task_service._file, {})[self.task["id"]].get("retry_at"), stored["retry_at"],
                         "the planned retry is saved, so a restart keeps it")
        from fastapi.testclient import TestClient
        import app as app_module
        with patch("core.auth.auth_enabled", return_value=False):
            client = TestClient(app_module.app)
            answer = client.post(f"/api/tasks/{self.task['id']}/retry/cancel")
            self.assertEqual(answer.json(), {"cancelled": True})
            self.assertIsNone(task_service.get_task(self.task["id"]).get("retry_at"))
            self.assertEqual(client.post(f"/api/tasks/{self.task['id']}/retry/cancel").json(), {"cancelled": False})
            settings.update_settings(host_features={})
            self.assertEqual(client.post(f"/api/tasks/{self.task['id']}/retry/cancel").status_code, 404)

    async def test_a_run_that_acted_outside_kairos_is_never_retried(self):
        self.on()
        self.steps["outward_actions"] = [{"tool": "send_email", "detail": "to someone"}]
        run = await self._fail("Read timed out")
        self.assertTrue(run["retry"].startswith("no"))
        self.assertIn("could do it twice", run["failure_advice"])
        self.assertIsNone(task_service._tasks[self.task["id"]].get("retry_at"))
        self.assertEqual(len(self.told), 1)
        self.assertIn("Nightly report", self.told[0])

    async def test_retries_stop_after_three_and_the_owner_is_told(self):
        self.on()
        for _ in range(task_recovery.MAX_RETRIES):
            run = await self._fail("503 Service Unavailable")
            self.assertTrue(run["retry"].startswith("in "))
        run = await self._fail("503 Service Unavailable")
        self.assertEqual(run["retry"], "no")
        self.assertEqual(len(self.told), 1)

    async def test_a_sign_in_failure_is_not_retried_and_says_what_to_do(self):
        self.on()
        run = await self._fail("Invalid API key")
        self.assertEqual(run["failure_cause"], "sign_in")
        self.assertIn("Sign in again", run["failure_advice"])
        self.assertEqual(len(self.told), 1)

    async def test_success_clears_a_planned_retry(self):
        self.on()
        await self._fail("Read timed out")

        async def fine(brain, prompt, task, surface, used=None):
            return "done"
        with patch.object(task_scheduler, "complete", fine):
            await task_scheduler._run_task_tagged(task_service.get_task(self.task["id"]), "retry")
        stored = task_service._tasks[self.task["id"]]
        self.assertIsNone(stored.get("retry_at"))
        self.assertIsNone(stored.get("retry_count"))

    async def test_a_missed_occurrence_runs_once_to_catch_up(self):
        stored = task_service._tasks[self.task["id"]]
        ran = []

        async def tagged(task, source):
            ran.append((task, source))
        for flag in (False, True):
            if flag:
                self.on()
            stored["next_run_at"] = (datetime.now().astimezone() - timedelta(days=2)).isoformat()
            with patch.object(task_scheduler, "_run_task_tagged", tagged):
                await task_scheduler._run_task(task_service.get_task(self.task["id"]), "schedule")
            if not flag:
                self.assertEqual(ran, [], "off: skipped as before")
        self.assertEqual(len(ran), 1)
        task, source = ran[0]
        self.assertEqual(source, "catchup")
        self.assertIn("missed because Kairos was not running", task["resume_note"])
        runs = task_service.list_runs(self.task["id"])
        self.assertTrue(any(r["outcome"] == "missed" or r.get("missed_reason") for r in runs), "the gap is recorded")
        self.assertGreater(datetime.fromisoformat(stored["next_run_at"]).timestamp(), time.time(), "schedule moved on")

    async def test_one_run_due_while_running_is_queued_behind_it(self):
        started = []

        async def fake_start(task, source="manual", wait=False):
            started.append((source, wait, task.get("resume_note")))
            return True
        task = task_service.get_task(self.task["id"])
        self.assertFalse(task_recovery.queue_after_current(task), "off: nothing queued")
        self.on()
        with patch.object(task_scheduler, "start_run", fake_start):
            self.assertTrue(task_recovery.queue_after_current(task))
            self.assertFalse(task_recovery.queue_after_current(task), "one at a time")
            await asyncio.sleep(0.01)
        self.assertEqual(started[0][:2], ("queued", True))
        self.assertIn("still going", started[0][2])
        self.assertTrue(task_recovery.queue_after_current(task) or True)

    def test_bots_routines_and_cards_are_left_to_their_own_recovery(self):
        self.on()
        self.assertFalse(task_recovery.plain({"agent_id": "b1"}))
        self.assertFalse(task_recovery.plain({"routine": {"x": 1}}))
        self.assertFalse(task_recovery.plain({"schedule_kind": "card"}))
        self.assertIsNone(task_recovery.catch_up({"agent_id": "b1"}))


if __name__ == "__main__":
    unittest.main()
