"""Kip's reminders (2.4.0 Kip spec, "Reminders"; host feature kip_reminders, off by default).
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_kip_reminders.py"""
import asyncio
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import AsyncMock, patch
from zoneinfo import ZoneInfo

import test_bots_fdbot as lifecycle
import httpx
from fastapi import FastAPI

from core import front_desk_tools as tools, host_features, middleware, tool_registry as registry
from core.session_manager import session_manager
from core.turn_taint import TurnTaint
from routes import front_desk_routes
from services import front_desk, front_desk_watch as store, kip_reminders as reminders

if "fd_remind" not in registry._REGISTRY:
    tools.register_all(registry.register)

ZONE = ZoneInfo("America/New_York")
# Wednesday 2026-12-16, 10:00 in New York.
NOW = datetime(2026, 12, 16, 10, 0, tzinfo=ZONE).timestamp()


def on(name):
    return name == "kip_reminders"


class RemindersCase(unittest.TestCase):
    clean_sessions = lifecycle.FrontDeskCase.clean_sessions

    def setUp(self):
        lifecycle.FrontDeskCase.setUp(self)
        folder = tempfile.TemporaryDirectory(prefix="kairos-kip-reminders-")
        self.addCleanup(folder.cleanup)
        directory = patch.object(store, "DIRECTORY", folder.name)
        directory.start(); self.addCleanup(directory.stop)
        store.write("watch-settings", {"on": True, "time": "08:00", "zone": "America/New_York"})
        self.bot = front_desk.ensure()
        self.sid = front_desk.main_thread_id()
        self.user = "david"
        self.app = FastAPI()
        self.app.include_router(front_desk_routes.router)
        self.app.dependency_overrides[middleware.require_user] = lambda: self.user

    def flag(self, value=True):
        return patch.object(host_features, "enabled", side_effect=on if value else (lambda name: False))

    def request(self, method, path, **kwargs):
        async def go():
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://test") as client:
                return await client.request(method, "/api/front-desk/reminders" + path, **kwargs)
        return asyncio.run(go())

    def cards(self):
        return [m for m in session_manager.get_session(self.sid)["messages"] if m.get("fd_kind") == "reminder"]

    def test_off_no_tool_no_routes_no_tick(self):
        self.enterContext(patch.dict(host_features.FEATURES, {"kip_reminders": False}))
        names = [s.name for s in registry.specs(registry.OPENAI, is_admin=True, agent=True)]
        self.assertNotIn("fd_remind", names)
        self.assertIn("fd_chips", names)
        self.assertEqual(self.request("GET", "").status_code, 404)
        self.assertEqual(self.request("POST", "", json={"title": "Call", "when": "2026-12-16 15:00"}).status_code, 404)
        with self.flag():
            reminders.add("Press kit", NOW - 30, now=NOW - 60)
        self.assertEqual(reminders.due(now=NOW), [])
        self.assertEqual(self.cards(), [])
        with self.flag():
            self.assertIn("fd_remind", [s.name for s in registry.specs(registry.OPENAI, is_admin=True, agent=True)])

    def test_times_labels_and_bad_input(self):
        made = reminders.add("The press kit", "2026-12-16 15:00", now=NOW)
        self.assertEqual((made["when_label"], made["repeat"], made["fired"]), ("3:00 PM · today", "none", False))
        self.assertEqual(made["due_at"], datetime(2026, 12, 16, 15, 0, tzinfo=ZONE).timestamp())
        self.assertEqual(reminders.when_label(datetime(2026, 12, 17, 9, 0, tzinfo=ZONE).timestamp(), now=NOW), "tomorrow 9:00 AM")
        self.assertEqual(reminders.when_label(datetime(2026, 12, 18, 21, 30, tzinfo=ZONE).timestamp(), now=NOW), "Friday 9:30 PM")
        self.assertEqual(reminders.when_label(datetime(2027, 1, 4, 9, 0, tzinfo=ZONE).timestamp(), now=NOW), "Jan 4 9:00 AM")
        reminders.add("Earlier", "2026-12-16T11:15", now=NOW)
        self.assertEqual([r["title"] for r in reminders.listing(now=NOW)], ["Earlier", "The press kit"])
        for title, when, repeat, words in [("Late", "2026-12-16 09:00", "none", "already passed"),
                                           ("Shape", "tomorrow at 3", "none", "local date and time"),
                                           ("Far", "2028-12-16 09:00", "none", "next year"),
                                           ("", "2026-12-16 15:00", "none", "what to remind"),
                                           ("Odd", "2026-12-16 15:00", "hourly", "Repeat is")]:
            with self.subTest(title=title), self.assertRaisesRegex(ValueError, words):
                reminders.add(title, when, repeat, now=NOW)

    def test_due_posts_one_notice_once_and_repeats_move_on(self):
        once = reminders.add("The press kit", "2026-12-16 15:00", now=NOW)
        daily = reminders.add("Stand-up", "2026-12-16 15:00", "daily", now=NOW)
        weekday = reminders.add("Timesheet", "2026-12-18 17:00", "weekdays", now=NOW)   # a Friday
        with self.flag():
            self.assertEqual(reminders.due(now=NOW), [])
            at = datetime(2026, 12, 16, 15, 0, 30, tzinfo=ZONE).timestamp()
            self.assertEqual(sorted(reminders.due(now=at)), sorted([once["id"], daily["id"]]))
            self.assertEqual(reminders.due(now=at + 30), [], "each due time is posted once")
            cards = self.cards()
            self.assertEqual(sorted(c["fd_data"]["title"] for c in cards), ["Stand-up", "The press kit"])
            card = next(c for c in cards if c["fd_data"]["title"] == "The press kit")
            self.assertEqual((card["fd_data"]["when_label"], card["fd_data"]["reminder_id"]), ("3:00 PM", once["id"]))
            rows = {r["id"]: r for r in reminders.listing(now=at)}
            self.assertTrue(rows[once["id"]]["fired"], "a one-off stays in Today until Done")
            self.assertEqual(rows[daily["id"]]["when_label"], "tomorrow 3:00 PM")
            friday = datetime(2026, 12, 18, 17, 0, 5, tzinfo=ZONE).timestamp()
            self.assertIn(weekday["id"], reminders.due(now=friday))
            self.assertEqual(reminders.listing(now=friday)[-1]["when_label"], "Monday 5:00 PM", "weekdays skip the weekend")

    def test_quiet_hours_hold_reminders_unless_let_through(self):
        from core import reach_me
        made = reminders.add("The press kit", "2026-12-16 15:00", now=NOW)
        at = datetime(2026, 12, 16, 15, 0, 30, tzinfo=ZONE).timestamp()
        with self.flag(), patch.object(reach_me, "quiet_until", return_value=at + 3600) as quiet:
            self.assertEqual(reminders.due(now=at), [], "it waits for the end of quiet hours")
            quiet.assert_called_with(now=at, kind="reminders")
        self.assertEqual(self.cards(), [])
        with self.flag(), patch.object(reach_me, "quiet_until", return_value=None):
            self.assertEqual(reminders.due(now=at + 3600), [made["id"]])

    def test_done_snooze_and_remove(self):
        once = reminders.add("The press kit", "2026-12-16 15:00", now=NOW)
        weekly = reminders.add("Plan the week", "2026-12-16 12:00", "weekly", now=NOW)
        later = NOW + 6 * 3600
        snoozed = reminders.snooze(once["id"], 10, now=later)
        self.assertEqual(snoozed["due_at"], later + 600)
        self.assertEqual(snoozed["when_label"], "4:10 PM · today")
        with self.assertRaisesRegex(ValueError, "1 minute to 24 hours"):
            reminders.snooze(once["id"], 0, now=later)
        self.assertEqual(reminders.done(once["id"], now=later)["status"], "done")
        moved = reminders.done(weekly["id"], now=later)
        self.assertEqual((moved["status"], moved["next"]["when_label"]), ("open", "Dec 23 12:00 PM"))
        self.assertEqual([r["title"] for r in reminders.listing(now=later)], ["Plan the week"])
        with self.assertRaises(KeyError):
            reminders.done(once["id"], now=later)
        reminders.remove(weekly["id"])
        self.assertEqual(reminders.listing(now=later), [])

    def test_an_open_reminder_is_never_trimmed_away(self):
        daily = reminders.add("Stand-up", "2026-12-16 15:00", "daily", now=NOW)
        for n in range(reminders.MAX_OPEN * 2 + 20):
            made = reminders.add(f"Errand {n}", "2026-12-16 15:00", now=NOW)
            reminders.done(made["id"], now=NOW)
        self.assertEqual([r["id"] for r in reminders.listing(now=NOW)], [daily["id"]])
        rows = store.read(reminders.NAME, {})["items"]
        self.assertLessEqual(len(rows), reminders.MAX_OPEN * 2)
        self.assertEqual(rows[-1]["title"], f"Errand {reminders.MAX_OPEN * 2 + 19}", "the newest finished ones are kept")

    def test_snoozing_a_repeat_leaves_its_regular_time(self):
        at = lambda day, hour, minute=0: datetime(2026, 12, day, hour, minute, tzinfo=ZONE).timestamp()
        daily = reminders.add("Stand-up", "2026-12-17 09:00", "daily", now=NOW)["id"]
        label = lambda now: reminders.listing(now=now)[0]["when_label"]
        with self.flag():
            self.assertEqual(reminders.due(now=at(17, 9)), [daily])
            reminders.snooze(daily, 10, now=at(17, 9, 1))
            reminders.snooze(daily, 20, now=at(17, 9, 11))   # put off twice
            self.assertEqual(label(at(17, 9, 12)), "9:31 AM · today")
            self.assertEqual(reminders.due(now=at(17, 9, 31)), [daily], "the snoozed one comes")
            self.assertEqual(label(at(17, 9, 32)), "tomorrow 9:00 AM")
            self.assertEqual(reminders.due(now=at(18, 9)), [daily])
            # Done while it is put off: back to the regular time.
            reminders.snooze(daily, 30, now=at(18, 9, 1))
            self.assertEqual(reminders.done(daily, now=at(18, 9, 5))["next"]["when_label"], "tomorrow 9:00 AM")
            # Put off past the next regular time: one notice, then the regular time again.
            self.assertEqual(reminders.due(now=at(19, 9)), [daily])
            reminders.snooze(daily, 24 * 60, now=at(19, 9, 5))
            self.assertEqual(reminders.due(now=at(20, 9)), [])
            self.assertEqual(reminders.due(now=at(20, 9, 5)), [daily])
            self.assertEqual(label(at(20, 9, 6)), "tomorrow 9:00 AM")

    def test_routes_are_the_owners_only(self):
        with self.flag(), patch.object(reminders.time, "time", return_value=NOW):
            made = self.request("POST", "", json={"title": "The press kit", "when": "2026-12-16 15:00"})
            self.assertEqual(made.status_code, 200, made.text)
            ident = made.json()["id"]
            self.assertEqual([r["title"] for r in self.request("GET", "").json()["reminders"]], ["The press kit"])
            self.assertEqual(self.request("POST", f"/{ident}/snooze", json={"minutes": 10}).json()["when_label"], "10:10 AM · today")
            self.assertEqual(self.request("POST", "", json={"title": "Late", "when": "2026-12-16 08:00"}).status_code, 400)
            self.assertEqual(self.request("POST", "", json={"title": "x", "when": "2026-12-16 15:00", "owner": "other"}).status_code, 422)
            self.assertEqual(self.request("POST", "/rem_missing/done").status_code, 404)
            self.user = "mallory"
            for method, path in [("GET", ""), ("POST", f"/{ident}/done"), ("DELETE", f"/{ident}")]:
                self.assertIn(self.request(method, path).status_code, (403, 404), (method, path))
            self.user = "david"
            self.assertEqual(self.request("POST", f"/{ident}/done").json()["status"], "done")
            self.assertEqual(self.request("GET", "").json()["reminders"], [])

    def test_kip_sets_one_in_words(self):
        ctx = registry.ToolContext(session_id=self.sid, agent_id=self.bot["id"], is_admin=True, turn_taint=TurnTaint(), assignment_run_id="turn1")
        from core import permissions
        allow = patch.object(permissions, "decide", new=AsyncMock(return_value=permissions.Decision("allow")))
        with self.flag(), allow, patch.object(reminders.time, "time", return_value=NOW):
            result = asyncio.run(registry.call("fd_remind", {"what": "The press kit", "when": "2026-12-16 15:00"}, ctx, registry.OPENAI))
            self.assertIn("Set for 3:00 PM · today.", result)
            refused = asyncio.run(registry.call("fd_remind", {"what": "Late", "when": "2026-12-16 08:00"}, ctx, registry.OPENAI))
            self.assertTrue(refused.startswith("Not run:") and "already passed" in refused, refused)
        self.assertEqual([r["title"] for r in reminders.listing(now=NOW)], ["The press kit"])
        result = asyncio.run(registry.call("fd_remind", {"what": "Off", "when": "2026-12-16 15:00"}, ctx, registry.OPENAI))
        self.assertTrue(result.startswith("Not run:"), result)


if __name__ == "__main__":
    unittest.main()
