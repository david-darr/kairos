"""Gmail Sent is looked at before a failed run that sent email is tried again (2.4.0 field runs, field report item 33;
host feature sent_check_before_retry).

- Off: a run that acted outside Kairos is never retried (as before).
- Sent empty since the run began: the retry is planned and its note says so.
- Sent holds a message from the window: no retry, and the run record says it already went out.
- Sent cannot be read, no Google account, or another outside action (a post): no retry.
- Only a looked-up list is read; nothing is sent or changed.

Fakes only. Run: python scripts/test_field_runs_sent_check.py
"""
import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-sent-check-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import google_workspace as google, settings  # noqa: E402
from services import sent_check, task_recovery  # noqa: E402
from services.task_service import task_service  # noqa: E402

SEND = [{"tool": "send_email", "detail": "to a person"}]


class SentCheck(unittest.TestCase):
    def setUp(self):
        settings.update_settings(host_features={"task_run_recovery": True, "sent_check_before_retry": True})
        self.task = task_service.create_task("Daily note", "send it", "interval", interval_seconds=3600)
        self.listed = []
        self.rows = []
        self.fail = False

        async def fake_list(account, **kwargs):
            self.listed.append((account, kwargs))
            if self.fail:
                raise RuntimeError("offline")
            return self.rows
        self.patches = [patch.object(google, "gmail_list", fake_list),
                        patch.object(google, "accounts_for", lambda user: [{"id": "g1", "email": "a@x.test", "youtube_only": False, "error": None}]),
                        patch.object(task_recovery, "_steps", lambda run_id: {"tools": ["send_email"], "files_changed": [], "outward_actions": self.outward})]
        for p in self.patches:
            p.start()
        self.outward = SEND

    def tearDown(self):
        for p in self.patches:
            p.stop()
        settings.update_settings(host_features={})
        task_service.delete_task(self.task["id"])

    def fail_run(self, error="connection timed out"):
        asyncio.run(sent_check.prepare(self.task["id"]))
        return task_recovery.on_failure(self.task["id"], RuntimeError(error))

    def test_empty_sent_allows_the_retry(self):
        decided = self.fail_run()
        self.assertTrue(decided["retry"].startswith("in "), decided)
        self.assertIn("Sent held nothing", task_service._tasks[self.task["id"]]["retry_note"])
        self.assertIn("in:sent after:", self.listed[0][1]["query"])

    def test_a_message_in_sent_stops_the_retry(self):
        self.rows = [{"id": "m1"}]
        decided = self.fail_run()
        self.assertIn("already went out", decided["retry"])
        self.assertNotIn("retry_at", task_service._tasks[self.task["id"]])

    def test_no_answer_means_no_retry(self):
        self.fail = True
        self.assertTrue(self.fail_run()["retry"].startswith("no"))
        self.fail = False
        self.outward = SEND + [{"tool": "delete_file", "detail": "x"}]
        self.assertTrue(self.fail_run()["retry"].startswith("no"))
        self.assertEqual(len(self.listed), 1, "a non-email outside action is not looked up")

    def test_no_google_account(self):
        with patch.object(google, "accounts_for", lambda user: []):
            self.assertTrue(self.fail_run()["retry"].startswith("no"))

    def test_off_nothing_changes(self):
        settings.update_settings(host_features={"task_run_recovery": True})
        self.assertTrue(self.fail_run()["retry"].startswith("no: it already acted"))
        self.assertEqual(self.listed, [])


if __name__ == "__main__":
    unittest.main()
