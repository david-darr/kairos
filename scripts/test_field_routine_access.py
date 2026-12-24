"""A routine's access check when it is turned on, and a pause with one alert when it loses access later (2.4.0, a
user's field report; host feature routine_access_check, services/routine_access.py).

No model, connector or phone is reached: connector records and the alert are fakes. Run:
python scripts/test_field_routine_access.py
"""
import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-access-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import integrations, settings, task_scheduler  # noqa: E402
from services import field_alerts, routine_access  # noqa: E402
from services.task_service import task_service  # noqa: E402

SERVER = {"id": "srv1", "kind": "mcp_server", "name": "Billing Tool", "enabled": True, "mcp_type": "http",
          "url": "https://billing.example.com/mcp", "status": {"state": "working"}}


class Access(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.task = task_service.create_task("Invoices", "check invoices", "interval", interval_seconds=3600)
        task_service._tasks[self.task["id"]]["allowed_connectors"] = ["Billing Tool"]
        self.server = dict(SERVER, status=dict(SERVER["status"]))
        self.told = []
        self.patches = [
            patch.object(integrations, "_load", lambda: {"srv1": self.server}),
            patch.object(integrations, "reachable", lambda item: True),
            patch.object(field_alerts, "tell_owner_soon", lambda key, text, level="warning": self.told.append((key, text))),
        ]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        settings.update_settings(host_features={})
        task_service.delete_task(self.task["id"])

    def on(self):
        settings.update_settings(host_features={"routine_access_check": True})

    def test_off_nothing_is_checked(self):
        self.server["status"]["state"] = "signed_out"
        self.assertIsNone(routine_access.on_enable(self.task["id"]))
        self.assertIsNone(routine_access.before_run(task_service.get_task(self.task["id"])))

    def test_turning_on_says_what_it_cannot_reach(self):
        self.on()
        self.assertEqual(routine_access.on_enable(self.task["id"])["problems"], [])
        self.server["status"]["state"] = "signed_out"
        check = routine_access.on_enable(self.task["id"])
        self.assertFalse(check["ok"])
        self.assertEqual(check["problems"][0]["what"], "Billing Tool")
        self.assertIn("Sign in", check["problems"][0]["fix"])
        self.assertEqual(task_service.get_task(self.task["id"])["access_check"], check)
        self.assertEqual((check["problems"][0]["fix_kind"], check["problems"][0]["target"]), ("sign_in", "srv1"))
        stored = task_service.get_task(self.task["id"])
        self.assertFalse(stored["enabled"], "not switched on with problems: the switch springs back")
        self.assertTrue(stored["access_paused"])
        self.assertEqual(self.told, [], "said on the task, not as an alert")

    def test_check_again_turns_a_fixed_routine_back_on(self):
        self.on()
        self.server["status"]["state"] = "signed_out"
        routine_access.on_enable(self.task["id"])
        again = routine_access.check_again(self.task["id"])
        self.assertFalse(again["turned_on"])
        self.server["status"]["state"] = "working"
        again = routine_access.check_again(self.task["id"])
        self.assertTrue(again["turned_on"])
        self.assertIn("Billing Tool", again["passed"])
        stored = task_service.get_task(self.task["id"])
        self.assertTrue(stored["enabled"])
        self.assertNotIn("access_paused", stored)
        self.assertFalse(routine_access.check_again(self.task["id"])["turned_on"], "already on")

    def test_the_sweep_turns_fixed_routines_back_on_and_says_so(self):
        self.on()
        self.server["status"]["state"] = "signed_out"
        routine_access.on_enable(self.task["id"])
        self.assertEqual(routine_access.sweep_paused(), [])
        self.server["status"]["state"] = "working"
        self.assertEqual(routine_access.sweep_paused(), [self.task["id"]])
        self.assertIn("on again", self.told[-1][1])
        routine_access._last_sweep.clear()
        self.assertTrue(routine_access.sweep_due("a", now=10_000))
        self.assertFalse(routine_access.sweep_due("a", now=10_001))

    def test_the_check_again_route(self):
        from fastapi.testclient import TestClient
        import app as app_module
        task_service._tasks[self.task["id"]]["allowed_connectors"] = ["Billing Tool"]   # the app's import reloads tasks
        self.on()
        self.server["status"]["state"] = "signed_out"
        routine_access.on_enable(self.task["id"])
        self.server["status"]["state"] = "working"
        with patch("core.auth.auth_enabled", return_value=False):
            answer = TestClient(app_module.app).post(f"/api/tasks/{self.task['id']}/access-check")
        self.assertEqual(answer.status_code, 200, answer.text)
        self.assertTrue(answer.json()["turned_on"], answer.json())
        self.assertTrue(answer.json()["task"]["enabled"])

    def test_each_kind_of_problem(self):
        self.on()
        task = task_service.get_task(self.task["id"])
        for change, words in ((dict(enabled=False), "turned off"), (dict(status={"state": "down"}), "did not answer"),
                              (dict(auth="oauth", oauth={}), "not signed in")):
            self.server = {**SERVER, "status": {"state": "working"}, **change}
            self.assertIn(words, routine_access.problems(task)[0]["why"])
        with patch.object(integrations, "reachable", lambda item: False):
            self.server = dict(SERVER)
            self.assertIn("may not reach", routine_access.problems(task)[0]["why"])
        task_service._tasks[self.task["id"]]["endpoint_id"] = "gone"
        self.assertTrue(any(p["what"] == "its model" for p in routine_access.problems(task)))

    async def test_a_run_that_lost_access_pauses_and_tells_the_owner_once(self):
        self.on()
        routine_access.on_enable(self.task["id"])
        self.server["status"]["state"] = "signed_out"
        ran = []

        async def fake_complete(*a, **k):
            ran.append(1)
            return "x"
        with patch.object(task_scheduler, "complete", fake_complete):
            await task_scheduler._run_task_tagged(task_service.get_task(self.task["id"]), "manual")
        self.assertEqual(ran, [], "the blocked run did not start")
        stored = task_service.get_task(self.task["id"])
        self.assertFalse(stored["enabled"], "paused, so the blocked run is not repeated")
        self.assertTrue(stored["access_paused"])
        run = task_service.list_runs(self.task["id"])[0]
        self.assertIn("cannot reach Billing Tool", run["error"])
        self.assertEqual(len(self.told), 1)
        self.assertIn("paused", self.told[0][1])
        routine_access.before_run(stored)
        self.assertEqual(len({k for k, _ in self.told}), 1, "the same problem is told once")
        self.server["status"]["state"] = "working"
        stored["enabled"] = True
        task_service._tasks[self.task["id"]]["enabled"] = True
        self.assertTrue(routine_access.on_enable(self.task["id"])["ok"])
        self.assertNotIn("access_paused", task_service.get_task(self.task["id"]))

    def test_a_routine_view_carries_the_check(self):
        from services import bot_routines
        import inspect
        self.assertIn('"access_check"', inspect.getsource(bot_routines.view))


if __name__ == "__main__":
    unittest.main()
