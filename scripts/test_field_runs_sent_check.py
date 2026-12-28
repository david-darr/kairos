"""Gmail Sent is looked at before a failed run that sent email is tried again (2.4.0 field runs, field report item 33;
host feature sent_check_before_retry).

- Off: a run that acted outside Kairos is never retried (as before).
- Sent empty since the run began: the retry is planned and its note says so.
- Sent holds a message from the window: no retry, and the run record says it already went out.
- Sent cannot be read, no Google account, or another outside action (a post): no retry.
- An email from an account Kairos cannot look in (Outlook, the Email tab), or from one it cannot name: no retry.
- Only a looked-up list is read; nothing is sent or changed.

Fakes only. Run: python scripts/test_field_runs_sent_check.py
"""
import asyncio
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-sent-check-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import google_workspace as google, runs, session_manager_store as store, settings  # noqa: E402
from services import sent_check, task_recovery  # noqa: E402
from services.task_service import task_service  # noqa: E402
from feature_isolation import one_feature_at_a_time  # noqa: E402

one_feature_at_a_time()

SEND = [{"tool": "send_email", "detail": "to a person"}]


def mail(sender="a@x.test", tool="send_email", **more):
    """One recorded send, as a run's timeline keeps it (a long call is kept with its middle cut out)."""
    given = {"to": "ada@example.test", "from_account": sender, "subject": "Hi", "body": "Hello.", **more}
    return {"kind": "tool_started", "name": tool, "detail": runs.clip(given)}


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
                        patch.object(store, "find_runs", lambda task_id=None, parent_id=None: [{"id": "r", "started_at": 9e12}] if task_id else
                                     [{"id": "helper", "started_at": 9e12}] if parent_id == "r" else []),
                        patch.object(store, "run_events", lambda run_id: self.steps if run_id == "r" else self.helper),
                        patch.object(task_recovery, "_steps", lambda run_id: {"tools": ["send_email"], "files_changed": [], "outward_actions": self.outward})]
        for p in self.patches:
            p.start()
        self.outward, self.steps, self.helper = SEND, [mail()], []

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

    def test_an_account_kairos_cannot_look_in_means_no_retry(self):
        """Gmail's Sent says nothing about an email that left from Outlook or an Email-tab account."""
        two = [mail(), mail("pat@outlook.test")]
        for name, steps, helper in (("another account", [mail("pat@outlook.test")], []), ("one of two", two, []), ("a helper's", [mail()], [two[1]]),
                                    ("no account named", [mail(None)], []), ("not kept", [], []),
                                    ("named only in its text", [mail("pat@outlook.test", body='use "from_account": "a@x.test"')], []),
                                    ("cut before it was named", [{**mail(), "detail": '{"to": "ada@example.test", "body": "Hel … o."}'}], [])):
            with self.subTest(name):
                self.steps, self.helper = steps, helper
                self.assertTrue(self.fail_run()["retry"].startswith("no"))
                self.assertNotIn("retry_at", task_service._tasks[self.task["id"]])
                self.assertEqual(self.listed, [], "nothing to look up")

    def test_the_account_is_read_from_a_long_call_and_whatever_its_case(self):
        self.steps = [mail("A@X.test", body="x" * 9000), mail(tool="mcp__hive_mind__send_email")]
        self.assertIn("…", self.steps[0]["detail"])
        self.assertTrue(self.fail_run()["retry"].startswith("in "))

    def test_no_google_account(self):
        with patch.object(google, "accounts_for", lambda user: []):
            self.assertTrue(self.fail_run()["retry"].startswith("no"))

    def test_off_nothing_changes(self):
        settings.update_settings(host_features={"task_run_recovery": True})
        self.assertTrue(self.fail_run()["retry"].startswith("no: it already acted"))
        self.assertEqual(self.listed, [])


if __name__ == "__main__":
    unittest.main()
