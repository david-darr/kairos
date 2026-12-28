"""Status tool for manager/security bots and the backup contact (2.4.0 field runs, field report item 13; host features
watch_status_tool and watch_backup_contact).

- automation_status is listed and runs only for a bot the owner marked manager or security; any other bot, a helper
  and a chat are refused; a bot cannot mark itself (no tool does, the route is the owner's).
- The code-only sweep raises a stalled scheduler or an overdue task once, tells the owner, and emails the backup
  contact in fixed words only after the owner's chosen time with no acknowledgment; an acknowledged alert is never
  emailed; at most 3 backup emails a day; no model is called.

Fakes only. Run: python scripts/test_field_runs_watch_status.py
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

_DATA = tempfile.TemporaryDirectory(prefix="kairos-watch-status-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from core import email_send, settings, tool_registry  # noqa: E402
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
    for path in (watchdog._roles_file(), watchdog._backup_file(), watchdog._alerts_file(), field_alerts._file()):
        if os.path.exists(path):
            os.remove(path)
    watchdog._tick["at"] = None


class Status(unittest.TestCase):
    def setUp(self):
        clean()
        settings.update_settings(host_features={"watch_status_tool": True, "watch_backup_contact": True})
        self.task = task_service.create_task("Nightly check", "PROMPT", "interval", interval_seconds=3600)
        self.told = []

        async def tell(key, text, level="warning"):
            self.told.append(text)
        self.patch = patch.object(field_alerts, "tell_owner", tell)
        self.patch.start()

    def tearDown(self):
        self.patch.stop()
        settings.update_settings(host_features={})
        task_service.delete_task(self.task["id"])
        clean()

    def test_only_a_marked_bot_may_call_it(self):
        ctx = lambda bot: tool_registry.ToolContext(agent_id=bot)
        self.assertFalse(watchdog.may_read_status("bot-a"))
        refused = asyncio.run(tool_registry.call("automation_status", {}, ctx("bot-a"), tool_registry.CLAUDE))
        self.assertIn("Unknown tool", str(refused))
        watchdog.set_role("bot-a", None)
        watchdog.set_role("bot-a", "security")
        self.assertTrue(watchdog.may_read_status("bot-a"))
        self.assertFalse(watchdog.may_read_status("bot-b"))
        self.assertNotIn("automation_status", watchdog.hidden_names("bot-a"))
        self.assertIn("automation_status", watchdog.hidden_names("bot-b"))
        self.assertIn("automation_status", watchdog.hidden_names(None))
        text = watchdog.status_text()
        self.assertIn("Nightly check", text)
        self.assertNotIn("PROMPT", text)

    def test_off_nobody_may(self):
        watchdog.set_role("bot-a", "manager")
        settings.update_settings(host_features={})
        self.assertFalse(watchdog.may_read_status("bot-a"))
        self.assertEqual(client.get("/api/system/watch-roles").status_code, 404)

    def test_a_role_is_only_manager_or_security(self):
        with self.assertRaises(ValueError):
            watchdog.set_role("bot-a", "admin")

    def _stall(self):
        watchdog.note_tick()
        past = (datetime.now().astimezone() - timedelta(hours=2)).isoformat()
        task_service._tasks[self.task["id"]]["next_run_at"] = past

    def test_the_sweep_raises_once_and_tells_the_owner(self):
        self._stall()
        first = asyncio.run(watchdog.sweep())
        second = asyncio.run(watchdog.sweep())
        self.assertEqual(first["raised"], 1)
        self.assertEqual(second["raised"], 0, "once per condition until acknowledged")
        self.assertEqual(len(watchdog.open_alerts()), 1)

    def test_the_backup_contact_hears_only_after_the_time_and_only_if_not_acknowledged(self):
        self._stall()
        watchdog.set_backup_contact("friend@example.com", 15)
        sent = []

        async def fake_send(message, user):
            sent.append(message)
            return {}
        with patch.object(email_send, "accounts", lambda user: [{"email": "me@example.com", "can_send": True, "via": "Email tab", "id": "a1", "note": ""}]), \
                patch.object(email_send, "send", fake_send):
            asyncio.run(watchdog.sweep())
            self.assertEqual(sent, [], "not before the time")
            now = time.time() + 16 * 60
            watchdog._tick["at"] = now
            out = asyncio.run(watchdog.sweep(now))
            self.assertEqual(out["backup"], 1)
            self.assertEqual(sent[0]["to"], ["friend@example.com"])
            self.assertNotIn("PROMPT", sent[0]["body"])
            watchdog._tick["at"] = now + 60
            again = asyncio.run(watchdog.sweep(now + 60))
            self.assertEqual(again["backup"], 0, "told once")

    def test_an_email_that_got_no_answer_is_told_once_and_counted(self):
        self._stall()
        watchdog.set_backup_contact("friend@example.com", 15)
        tries = []

        async def silent(message, user):
            tries.append(message)
            raise email_send.Unconfirmed("no answer")
        with patch.object(email_send, "accounts", lambda user: [{"email": "me@example.com", "can_send": True, "via": "Email tab", "id": "a1", "note": ""}]), \
                patch.object(email_send, "send", silent):
            asyncio.run(watchdog.sweep())
            now = time.time() + 16 * 60
            for later in (0, 300, 600):
                watchdog._tick["at"] = now + later
                asyncio.run(watchdog.sweep(now + later))
        self.assertEqual(len(tries), 1, "it may have reached them")
        self.assertEqual(len(watchdog.read_json(watchdog._backup_file(), {})["sent"]), 1)

    def test_an_acknowledged_alert_is_never_emailed(self):
        self._stall()
        watchdog.set_backup_contact("friend@example.com", 15)
        asyncio.run(watchdog.sweep())
        for alert in watchdog.open_alerts():
            self.assertEqual(client.post(f"/api/system/watch-alerts/{alert['id']}/ack").status_code, 200)
        sent = []

        async def fake_send(message, user):
            sent.append(message)
        with patch.object(email_send, "accounts", lambda user: [{"email": "me@example.com", "can_send": True, "via": "Email tab", "id": "a1", "note": ""}]), \
                patch.object(email_send, "send", fake_send):
            later = time.time() + 3600
            watchdog._tick["at"] = later
            out = asyncio.run(watchdog.sweep(later))
        self.assertEqual(sent, [])
        self.assertEqual(out["backup"], 0)

    def test_an_acknowledged_alert_is_not_raised_again_while_it_lasts_but_the_next_one_is(self):
        self._stall()
        self.assertEqual(asyncio.run(watchdog.sweep())["raised"], 1)
        self.assertTrue(watchdog.ack(watchdog.open_alerts()[0]["id"], "owner"))
        self.assertEqual(asyncio.run(watchdog.sweep())["raised"], 0, "the owner knows")
        self.assertEqual(watchdog.open_alerts(), [])
        task_service._tasks[self.task["id"]]["next_run_at"] = (datetime.now().astimezone() + timedelta(hours=1)).isoformat()
        asyncio.run(watchdog.sweep())
        self._stall()
        self.assertEqual(asyncio.run(watchdog.sweep())["raised"], 1, "stuck again after it ran: a new alert")

    def test_an_alert_acknowledged_while_another_is_sent_is_not_emailed(self):
        watchdog.note_tick()
        watchdog.set_backup_contact("friend@example.com", 15)
        long_ago = time.time() - 3600
        first, second = watchdog._raise("a", "one.", long_ago), watchdog._raise("b", "two.", long_ago)
        sent = []

        async def fake_send(message, user):
            sent.append(message)
            watchdog.ack(second["id"], "owner")
        with patch.object(email_send, "accounts", lambda user: [{"email": "me@example.com", "can_send": True, "via": "Email tab", "id": "a1", "note": ""}]), \
                patch.object(email_send, "send", fake_send):
            asyncio.run(watchdog.sweep())
        self.assertEqual(len(sent), 1)
        self.assertIn(first["text"], sent[0]["body"])

    def test_an_open_alert_is_kept_however_many_come_after_it(self):
        waiting = watchdog._raise("waits", "one.")
        for number in range(230):
            watchdog.ack(watchdog._raise(f"k{number}", "x")["id"], "owner")
            watchdog._over(set(), time.time())
        self.assertEqual([r["id"] for r in watchdog.open_alerts()], [waiting["id"]])
        self.assertLessEqual(len(watchdog.watch_alerts()), 201)

    def test_the_backup_settings_are_checked(self):
        self.assertEqual(client.put("/api/system/watch-backup", json={"email": "not an address", "after_minutes": 60}).status_code, 400)
        self.assertEqual(client.put("/api/system/watch-backup", json={"email": "a@example.com", "after_minutes": 5}).status_code, 400)
        ok = client.put("/api/system/watch-backup", json={"email": "a@example.com", "after_minutes": 30})
        self.assertEqual(ok.json()["email"], "a@example.com")

    def test_the_daily_limit(self):
        self._stall()
        watchdog.set_backup_contact("friend@example.com", 15)
        data = watchdog.read_json(watchdog._backup_file(), {})
        data["sent"] = [time.time()] * watchdog.BACKUP_PER_DAY
        watchdog.write_json_atomic(watchdog._backup_file(), data)
        asyncio.run(watchdog.sweep())
        sent = []

        async def fake_send(message, user):
            sent.append(message)
        with patch.object(email_send, "accounts", lambda user: [{"email": "me@example.com", "can_send": True, "via": "Email tab", "id": "a1", "note": ""}]), \
                patch.object(email_send, "send", fake_send):
            later = time.time() + 3600
            watchdog._tick["at"] = later
            asyncio.run(watchdog.sweep(later))
        self.assertEqual(sent, [])


if __name__ == "__main__":
    unittest.main()
