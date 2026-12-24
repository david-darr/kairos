"""Kip's notices: Inbox, unread, snooze and hide (2.4.0 Kip spec; host feature kip_notices, off by default).
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_kip_notices.py"""
import asyncio
import tempfile
import unittest
from datetime import datetime
from unittest.mock import patch
from zoneinfo import ZoneInfo

import test_bots_fdbot as lifecycle
import httpx
from fastapi import FastAPI

from core import front_desk_watch_adapter as adapter, host_features, middleware
from core.session_manager import session_manager
from routes import front_desk_routes
from services import front_desk, front_desk_cards as cards, front_desk_watch as store, kip_notices as notices

ZONE = ZoneInfo("America/New_York")
NOW = datetime(2026, 12, 16, 10, 0, tzinfo=ZONE).timestamp()   # a Wednesday


def on(name):
    return name == "kip_notices"


class NoticesCase(unittest.TestCase):
    clean_sessions = lifecycle.FrontDeskCase.clean_sessions

    def setUp(self):
        lifecycle.FrontDeskCase.setUp(self)
        folder = tempfile.TemporaryDirectory(prefix="kairos-kip-notices-")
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
        self.clock = NOW - 3600

    def post(self, kind, data, key, at):
        with patch("core.session_manager.time.time", return_value=at):
            cards.post_card(self.sid, kind, data, key=key)

    def seed(self):
        self.post("reminder", {"title": "The press kit", "when_label": "9:00 AM", "lines": [], "reminder_id": "rem_1"}, "r1", NOW - 3600)
        self.post("suggestion", {"suggestion_id": "s1", "title": "Tidy the shared drive", "detail": "d", "source_label": "Drive"}, "i1", NOW - 3000)
        self.post("chips", {"options": ["Yes", "No"]}, "c1", NOW - 2500)          # not a notice
        self.post("prep", {"title": "Venue call prep", "when_label": "11:00 AM", "lines": []}, "u1", NOW - 2000)
        self.post("prep", {"title": "Dana needs an answer", "when_label": "noon", "lines": [], "notice": "needs"}, "n1", NOW - 1000)

    def flag(self):
        return patch.object(host_features, "enabled", side_effect=on)

    def request(self, method, path, **kwargs):
        async def go():
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://test") as client:
                return await client.request(method, "/api/front-desk/notices" + path, **kwargs)
        return asyncio.run(go())

    def test_off_by_default(self):
        self.assertFalse(host_features.FEATURES["kip_notices"])
        self.assertEqual(self.request("GET", "").status_code, 404)
        self.assertEqual(self.request("POST", "/read").status_code, 404)
        self.seed()
        with self.flag():
            notices.snooze("r1", minutes=5, now=NOW)
        self.assertEqual(notices.wake(now=NOW + 600), [], "the tick wakes nothing while off")

    def test_inbox_kinds_filters_and_labels(self):
        self.seed()
        box = notices.inbox(now=NOW)
        self.assertEqual([(n["key"], n["label"]) for n in box["notices"]],
                         [("n1", "Needs you"), ("u1", "Update"), ("i1", "An idea"), ("r1", "Reminder")])
        self.assertEqual(box["counts"], {"all": 4, "needs": 1, "reminders": 1, "ideas": 1})
        self.assertEqual((box["unread"], box["new_from"]), (4, "r1"))
        self.assertEqual(box["notices"][0]["time_label"], "9:43 AM · today")
        self.assertEqual(box["notices"][-1]["reminder_id"], "rem_1")
        self.assertEqual(box["notices"][-1]["detail"], "", "a card without a line under its title has none")
        self.assertEqual([n["key"] for n in notices.inbox("ideas", now=NOW)["notices"]], ["i1"])
        with self.assertRaises(ValueError):
            notices.inbox("mail", now=NOW)

    def test_read_one_then_all_and_the_new_line(self):
        self.seed()
        box = notices.mark_read(["r1"], now=NOW)
        self.assertEqual((box["unread"], box["new_from"]), (3, "i1"))
        with self.assertRaises(KeyError):
            notices.mark_read(["c1"], now=NOW)            # chips are not a notice
        box = notices.mark_read(now=NOW)
        self.assertEqual((box["unread"], box["new_from"]), (0, None))
        self.post("checkin", {"at": "10:05", "summary": "The sync moved"}, "u2", NOW + 300)
        box = notices.inbox(now=NOW + 400)
        self.assertEqual((box["unread"], box["new_from"], box["notices"][0]["title"]), (1, "u2", "The sync moved"))

    def test_snooze_leaves_then_returns_unread_with_one_notice(self):
        self.seed()
        notices.mark_read(now=NOW)
        with self.flag():
            put = notices.snooze("u1", until="2026-12-17 09:00", now=NOW)
            self.assertEqual(put["until_label"], "tomorrow 9:00 AM")
            self.assertNotIn("u1", [n["key"] for n in notices.inbox(now=NOW)["notices"]])
            for bad in ({"minutes": 5, "until": "2026-12-17 09:00"}, {}, {"until": "2027-03-01 09:00"}):
                with self.subTest(bad=bad), self.assertRaises(ValueError):
                    notices.snooze("i1", now=NOW, **bad)
            sent = []
            with patch.object(adapter, "notify", side_effect=lambda *a: sent.append(a)):
                self.assertEqual(notices.wake(now=NOW + 3600), [])
                back = datetime(2026, 12, 17, 9, 0, 30, tzinfo=ZONE).timestamp()
                self.assertEqual(notices.wake(now=back), ["u1"])
                self.assertEqual(notices.wake(now=back + 60), [], "it comes back once")
            self.assertEqual([(s[1], s[2]) for s in sent], [("Update", "Venue call prep")])
            box = notices.inbox(now=back)
            self.assertEqual((box["unread"], box["new_from"], box["notices"][0]["key"]), (1, "u1", "n1"))

    def test_undo_a_put_off(self):
        self.seed()
        notices.snooze("u1", minutes=60, now=NOW)
        box = notices.unsnooze("u1", now=NOW + 5)
        row = next(n for n in box["notices"] if n["key"] == "u1")
        self.assertFalse(row["unread"])
        with patch.object(adapter, "notify") as sent, self.flag():
            self.assertEqual(notices.wake(now=NOW + 7200), [])
            sent.assert_not_called()

    def test_hide_removes_from_inbox_and_marks_the_card(self):
        self.seed()
        notices.hide("i1")
        self.assertNotIn("i1", [n["key"] for n in notices.inbox(now=NOW)["notices"]])
        self.assertEqual(cards.card(self.sid, "i1")["fd_status"], "hidden")
        with self.assertRaises(KeyError):
            notices.hide("missing")

    def test_routes_are_the_owners_only(self):
        self.seed()
        with self.flag(), patch.object(notices.time, "time", return_value=NOW):
            box = self.request("GET", "?filter=needs")
            self.assertEqual(box.status_code, 200, box.text)
            self.assertEqual([n["key"] for n in box.json()["notices"]], ["n1"])
            self.assertEqual(self.request("GET", "?filter=mail").status_code, 422)
            self.assertEqual(self.request("POST", "/read", json={"keys": ["n1"]}).json()["unread"], 3)
            self.assertEqual(self.request("POST", "/u1/snooze", json={"minutes": 30}).json()["until_label"], "10:30 AM · today")
            self.assertEqual(self.request("POST", "/u1/snooze", json={"minutes": 30, "until": "2026-12-17 09:00"}).status_code, 400)
            self.assertEqual(self.request("POST", "/nope/hide").status_code, 404)
            self.assertEqual(self.request("POST", "/read", json={"keys": ["n1"], "owner": "x"}).status_code, 422)
            self.user = "mallory"
            for method, path in [("GET", ""), ("POST", "/read"), ("POST", "/i1/hide")]:
                self.assertIn(self.request(method, path).status_code, (403, 404), (method, path))
            self.user = "david"
            self.request("POST", "/n1/snooze", json={"minutes": 5})
            self.assertIn("n1", [n["key"] for n in self.request("POST", "/n1/unsnooze").json()["notices"]])
            self.assertEqual(self.request("POST", "/i1/hide").json()["status"], "hidden")
            self.assertEqual(self.request("POST", "/read").json()["unread"], 0)


if __name__ == "__main__":
    unittest.main()
