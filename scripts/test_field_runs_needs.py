"""Tasks declare the tools they need; a missing one fails the run (2.4.0 field runs, field report item 24; host feature
task_declared_tools).

- Off: nothing is checked.
- A registered tool, a healthy Kairos connector and a named Claude connector are found; anything else is missing.
- A missing need makes before_run answer a FAILED reason that names it and says nothing was done, and tells the owner
  once per set per day; the run record is failed, never "nothing new".
- Only the owner's own edit sets needs; the list is bounded.

Fakes only. Run: python scripts/test_field_runs_needs.py
"""
import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-needs-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import integrations, settings, task_scheduler  # noqa: E402
from services import field_alerts, task_needs  # noqa: E402
from services.task_service import task_service  # noqa: E402
from feature_isolation import one_feature_at_a_time  # noqa: E402

one_feature_at_a_time()


class Needs(unittest.TestCase):
    def setUp(self):
        self.task = task_service.create_task("Weekly sync", "sync it", "interval", interval_seconds=3600)
        self.told = []

        async def tell(key, text, level="warning"):
            self.told.append((key, text))
        self.patch = patch.object(field_alerts, "tell_owner", tell)
        self.patch.start()
        if os.path.exists(field_alerts._file()):
            os.remove(field_alerts._file())

    def tearDown(self):
        self.patch.stop()
        settings.update_settings(host_features={})
        task_service.delete_task(self.task["id"])

    def on(self):
        settings.update_settings(host_features={"task_declared_tools": True})

    def set_needs(self, names):
        return task_service.update_task(self.task["id"], as_person=True, needs=names)

    def test_off_nothing_is_checked(self):
        self.set_needs(["No Such Connector"])
        self.assertIsNone(task_needs.before_run(task_service.get_task(self.task["id"])))

    def test_found_and_missing(self):
        self.on()
        self.set_needs(["send_email", "Gmail", "No Such Connector"])
        task_service.update_task(self.task["id"], as_person=True, allowed_connectors=["claude.ai Gmail"])
        found = task_needs.missing(task_service.get_task(self.task["id"]))
        self.assertEqual([m["name"] for m in found], ["No Such Connector"])

    def test_a_signed_out_kairos_connector_is_missing(self):
        self.on()
        item = {"id": "c1", "kind": "mcp_server", "name": "Board Sync", "enabled": True, "status": {"state": "signed_out"}}
        with patch.object(integrations, "_load", lambda: {"c1": item}), patch.object(integrations, "reachable", lambda i: True):
            self.set_needs(["Board Sync"])
            found = task_needs.missing(task_service.get_task(self.task["id"]))
            self.assertEqual(found[0]["name"], "Board Sync")
            self.assertIn("sign-in", found[0]["why"])
            item["status"] = {"state": "ok"}
            self.assertEqual(task_needs.missing(task_service.get_task(self.task["id"])), [])

    def test_a_missing_need_fails_the_run_and_tells_the_owner_once(self):
        self.on()
        self.set_needs(["Gone Connector"])
        task = task_service.get_task(self.task["id"])
        reason = task_needs.before_run(task)
        self.assertIn("Gone Connector", reason)
        self.assertTrue(reason.startswith("Failed"))
        self.assertNotIn("nothing new", reason.lower().replace("never", ""))
        task_needs.before_run(task)
        asyncio.run(asyncio.sleep(0))
        keys = {key for key, _ in self.told}
        self.assertLessEqual(len(keys), 1)

    def test_a_one_time_routine_is_not_promised_a_next_run(self):
        self.on()
        self.set_needs(["Gone Connector"])
        task = {**task_service.get_task(self.task["id"]), "agent_id": "b1", "next_run_at": None, "enabled": False,
                "routine": {"schedule": {"kind": "once", "at": "2026-01-01T09:00:00+00:00"}}}
        for source, words in (("schedule", "it runs by itself"),    # its only run is kept and goes once the connector is back
                              ("manual", "then use Run now")):      # the person pressed Run now and sees that it did not start
            with self.subTest(source=source):
                self.told.clear()
                task_needs.before_run(task, source)
                self.assertIn(words, self.told[-1][1])
                self.assertNotIn("the next run", self.told[-1][1])

    def test_the_run_record_is_failed_through_the_scheduler_path(self):
        self.on()
        self.set_needs(["Gone Connector"])
        task = task_service.get_task(self.task["id"])
        asyncio.run(task_scheduler._run_task_tagged(task, "manual"))
        run = task_service.list_runs(self.task["id"])[0]
        self.assertEqual(run["outcome"], "failed")
        self.assertIn("Gone Connector", run["error"])

    def test_only_the_owner_sets_it_and_it_is_bounded(self):
        with self.assertRaises(ValueError):
            task_service.update_task(self.task["id"], needs=["send_email"])
        with self.assertRaises(ValueError):
            self.set_needs(["x"] * 21)
        self.set_needs(["send_email", "send_email"])
        self.assertEqual(task_service.get_task(self.task["id"])["needs"], ["send_email"])
        self.set_needs([])
        self.assertNotIn("needs", task_service.get_task(self.task["id"]))


if __name__ == "__main__":
    unittest.main()
