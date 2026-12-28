"""The watchdog route, its token, and the late-skip alert (2.4.0 field runs, field report items 5 and 6; host features
watchdog_status and late_skip_alert).

- Off: the route and the token screen answer 404.
- A token is shown once, stored only as a hash, limited in number, and revocable at once.
- GET /api/system/watchdog needs a valid bearer token; wrong ones are counted and then refused (429).
- The answer holds the scheduler's last tick, each task's and routine's last run, the failures and stalls: no
  prompts or outputs. A stale scheduler or a task running too long is a stall.
- The route is PUBLIC in core/route_access.py, the token screen DESKTOP_ONLY.
- A run skipped for being more than 12 hours late tells the owner once, for a plain task and for a routine.

Fakes only. Run: python scripts/test_field_runs_watchdog.py
"""
import asyncio
import json
import os
import sys
import tempfile
import time
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-watchdog-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from core import route_access, settings  # noqa: E402
from core.middleware import require_user  # noqa: E402
from routes import watchdog_routes  # noqa: E402
from services import field_alerts, watchdog  # noqa: E402
from services.task_service import task_service  # noqa: E402
from feature_isolation import one_feature_at_a_time  # noqa: E402

one_feature_at_a_time()

app = FastAPI()
app.include_router(watchdog_routes.router)
app.dependency_overrides[require_user] = lambda: "owner"
client = TestClient(app)


def clean():
    for path in (watchdog._file(), field_alerts._file()):
        if os.path.exists(path):
            os.remove(path)
    watchdog_routes._wrong.clear()
    watchdog._tick["at"] = None


class Watchdog(unittest.TestCase):
    def setUp(self):
        clean()
        settings.update_settings(host_features={"watchdog_status": True, "late_skip_alert": True})
        self.task = task_service.create_task("Nightly check", "SECRET PROMPT TEXT", "interval", interval_seconds=3600)

    def tearDown(self):
        settings.update_settings(host_features={})
        task_service.delete_task(self.task["id"])
        clean()

    def token(self):
        return client.post("/api/system/watchdog-tokens", json={"label": "Home"}).json()

    def test_off_nothing_is_there(self):
        settings.update_settings(host_features={})
        self.assertEqual(client.get("/api/system/watchdog").status_code, 404)
        self.assertEqual(client.post("/api/system/watchdog-tokens", json={}).status_code, 404)

    def test_the_token_is_shown_once_and_kept_only_as_a_hash(self):
        made = self.token()
        self.assertTrue(made["token"].startswith("kwd_"))
        stored = Path(watchdog._file()).read_text(encoding="utf-8")
        self.assertNotIn(made["token"], stored)
        listed = client.get("/api/system/watchdog-tokens").json()["tokens"]
        self.assertEqual(len(listed), 1)
        self.assertNotIn("token", listed[0])
        self.assertNotIn("hash", listed[0])

    def test_a_valid_token_reads_status_and_a_revoked_one_does_not(self):
        made = self.token()
        auth = {"Authorization": f"Bearer {made['token']}"}
        self.assertEqual(client.get("/api/system/watchdog").status_code, 401)
        ok = client.get("/api/system/watchdog", headers=auth)
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(client.delete(f"/api/system/watchdog-tokens/{made['id']}").status_code, 200)
        self.assertEqual(client.get("/api/system/watchdog", headers=auth).status_code, 401)

    def test_wrong_tries_are_limited(self):
        for _ in range(10):
            self.assertEqual(client.get("/api/system/watchdog", headers={"Authorization": "Bearer kwd_nope"}).status_code, 401)
        self.assertEqual(client.get("/api/system/watchdog", headers={"Authorization": "Bearer kwd_nope"}).status_code, 429)

    def test_the_token_count_is_capped(self):
        for _ in range(watchdog.MAX_TOKENS):
            self.token()
        self.assertEqual(client.post("/api/system/watchdog-tokens", json={}).status_code, 400)

    def test_the_status_has_tick_runs_failures_and_stalls_and_no_prompts(self):
        made = self.token()
        auth = {"Authorization": f"Bearer {made['token']}"}
        before = client.get("/api/system/watchdog", headers=auth).json()
        self.assertFalse(before["scheduler"]["ok"], "no tick yet is a stall")
        self.assertFalse(before["ok"])
        watchdog.note_tick()
        task_service.record_run(self.task["id"], output="PRIVATE OUTPUT", error="boom")
        body = client.get("/api/system/watchdog", headers=auth).json()
        self.assertTrue(body["scheduler"]["ok"])
        row = next(r for r in body["tasks"] if r["id"] == self.task["id"])
        self.assertEqual(row["kind"], "task")
        self.assertEqual(row["last_result"], "failed")
        self.assertTrue(any(f["id"] == self.task["id"] for f in body["failures"]))
        text = json.dumps(body)
        self.assertNotIn("SECRET PROMPT", text)
        self.assertNotIn("PRIVATE OUTPUT", text)
        watchdog._tick["at"] = time.time() - 600
        self.assertFalse(client.get("/api/system/watchdog", headers=auth).json()["scheduler"]["ok"])

    def test_an_overdue_task_is_a_stall(self):
        watchdog.note_tick()
        past = (datetime.now().astimezone() - timedelta(hours=2)).isoformat()
        task_service._tasks[self.task["id"]]["next_run_at"] = past
        snapshot = watchdog.snapshot()
        self.assertTrue(any(s["id"] == self.task["id"] and "overdue" in s["reason"] for s in snapshot["stalls"]))
        self.assertFalse(snapshot["ok"])

    def test_route_classes(self):
        self.assertEqual(route_access.classify("/api/system/watchdog", "GET"), route_access.PUBLIC)
        self.assertEqual(route_access.classify("/api/system/watchdog-tokens", "POST"), route_access.DESKTOP_ONLY)
        self.assertEqual(route_access.classify("/api/system/watchdog-tokens/abc", "DELETE"), route_access.DESKTOP_ONLY)
        self.assertEqual(route_access.classify("/api/system/watchdog", "POST"), None, "only GET is the status route")

    def test_a_run_more_than_12_hours_late_that_is_skipped_tells_the_owner(self):
        told = []

        async def tell(key, text, level="warning"):
            told.append((key, text))
        due = (datetime.now().astimezone() - timedelta(hours=14)).isoformat()
        task_service._tasks[self.task["id"]]["next_run_at"] = due
        with patch.object(field_alerts, "tell_owner", tell):
            task_service.skip_occurrence(self.task["id"], "the app was not running")
        self.assertEqual(len(told), 1)
        self.assertIn("hours late", told[0][1])
        self.assertIn("Nightly check", told[0][1])

    def test_a_task_that_has_no_next_time_is_not_told_to_run_again(self):
        told = []

        async def tell(key, text, level="warning"):
            told.append(text)
        later = (datetime.now().astimezone() + timedelta(hours=1)).isoformat()
        once = task_service.create_task("One reminder", "x", "once", run_at=later)
        self.addCleanup(task_service.delete_task, once["id"])
        task_service._tasks[once["id"]]["next_run_at"] = (datetime.now().astimezone() - timedelta(hours=14)).isoformat()
        with patch.object(field_alerts, "tell_owner", tell):
            task_service.skip_occurrence(once["id"], "the app was not running")
        self.assertEqual(len(told), 1)
        self.assertNotIn("again at its next time", told[0])
        self.assertIn("does not run by itself any more", told[0])

    def test_under_12_hours_or_off_says_nothing(self):
        told = []

        async def tell(key, text, level="warning"):
            told.append(key)
        with patch.object(field_alerts, "tell_owner", tell):
            task_service._tasks[self.task["id"]]["next_run_at"] = (datetime.now().astimezone() - timedelta(hours=3)).isoformat()
            task_service.skip_occurrence(self.task["id"], "x")
            settings.update_settings(host_features={})
            task_service._tasks[self.task["id"]]["next_run_at"] = (datetime.now().astimezone() - timedelta(hours=20)).isoformat()
            task_service.skip_occurrence(self.task["id"], "x")
        self.assertEqual(told, [])


if __name__ == "__main__":
    unittest.main()
