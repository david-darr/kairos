"""Kip's notices: Inbox, unread, snooze and hide (2.4.0 Kip spec; host feature kip_notices, on by default).
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_kip_notices.py"""
import asyncio
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch
from zoneinfo import ZoneInfo

import test_bots_fdbot as lifecycle
import httpx
from fastapi import FastAPI

from core import front_desk_watch_adapter as adapter, host_features, middleware, permissions, settings
from core.session_manager import session_manager
from routes import front_desk_routes
from services import (bot_attention, chat_card_inbox, field_alerts, front_desk, front_desk_cards as cards, front_desk_watch as store,
                      kip_notices as notices, parked_steps, task_park)
from services.agent_service import agent_service

ZONE = ZoneInfo("America/New_York")
NOW = datetime(2026, 12, 16, 10, 0, tzinfo=ZONE).timestamp()   # a Wednesday


def on(name):
    return name == "kip_notices"


class NoticesBase(unittest.TestCase):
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


class NoticesCase(NoticesBase):
    def test_off(self):
        self.enterContext(patch.dict(host_features.FEATURES, {"kip_notices": False}))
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


class WaitingSteps(NoticesBase):
    """A step that waits for the owner's answer is a "Needs you" notice, read from the waiting lists themselves."""

    def setUp(self):
        super().setUp()
        self.loop = asyncio.new_event_loop(); self.addCleanup(self.loop.close)
        settings.update_settings(host_features={"kip_notices": True, "task_approval_park": True, "chat_card_inbox": True})
        told = patch.object(field_alerts, "tell_owner_soon")
        self.told = told.start(); self.addCleanup(told.stop)
        permissions._pending.clear(); self.addCleanup(permissions._pending.clear)
        for path in (task_park._file(), parked_steps._file(), chat_card_inbox._file()):
            Path(path).unlink(missing_ok=True); self.addCleanup(Path(path).unlink, missing_ok=True)
        # What an answer sets going is each list's own suite's: here only that the notice leaves.
        for module, name in ((task_park, "_resume"), (parked_steps, "_carry_on"), (chat_card_inbox, "_carry_on")):
            stub = patch.object(module, name); stub.start(); self.addCleanup(stub.stop)

    def ask(self, ident, owner="david", background=True, kind="permission", surface="task:t1"):
        request = permissions.Request(id=ident, surface=surface, tool="send_email", target="someone@example.com", arguments={},
                                      title="Send an email", description="To someone@example.com", kind=kind,
                                      questions=[{"question": "Which one?", "options": []}] if kind == "question" else None,
                                      choices=permissions._default_choices("send_email", "someone@example.com"),
                                      background=background, owner=owner, origin="the task \"Weekly summary\"",
                                      answer=self.loop.create_future())
        permissions._pending[ident] = request
        return request

    def step(self, owner="david", bot=None):
        return parked_steps.park(owner=owner, bot_id=bot or self.other["id"], thread_id=None, tool="send_email", arguments={"to": owner},
                                 title="Send the invoice", description="To the client", row_id="r")[0]

    @property
    def other(self):
        found = next((a for a in agent_service._agents.values() if a.get("name") == "Pia"), None)
        return found or agent_service.create("Pia", "Writer")

    def keys(self, **kwargs):
        return [n["key"] for n in notices.inbox("needs", **kwargs)["notices"]]

    def every_kind(self):
        chat = session_manager.create_session("Trip plans", owner_user="david")["id"]
        self.addCleanup(session_manager.delete_session, chat)
        self.ask("live1")
        parked = task_park.park(task_id="t1", owner="david", tool="send_email", arguments={"to": "a"}, title="Send the summary", origin="the task \"Weekly summary\"")
        step = self.step()
        kept = chat_card_inbox.keep(session_id=chat, tool="send_email", arguments={"to": "b"}, title="Send the booking")
        return {"permission:live1": "Send an email", "parked:" + parked["id"]: "Send the summary",
                "step:" + step["id"]: "Send the invoice", "expired:" + kept["id"]: "Send the booking"}

    def test_each_kind_shows_once_and_leaves_when_it_is_answered(self):
        want = self.every_kind()
        box = notices.inbox("needs")
        self.assertEqual({n["key"]: n["title"] for n in box["notices"]}, want)
        self.assertEqual((len(box["notices"]), box["counts"]["needs"], box["unread"]), (4, 4, 4))
        for row in box["notices"]:
            self.assertTrue(row["waiting"] and row["unread"] and row["detail"], row)
            self.assertEqual((row["kind"], row["label"]), ("needs", "Needs you"))
        left = set(want)
        for ident in want:
            row = bot_attention.inbox_row("david", ident)
            if ident.startswith("permission:"):
                permissions._pending.pop("live1")          # what an answer, or running out of time, does to it
            else:
                source = {"parked": task_park, "step": parked_steps, "expired": chat_card_inbox}[ident.split(":")[0]]
                source.answer(row["id"].split(":")[1], False, "david")
            left.discard(ident)
            self.assertEqual(set(self.keys()), left, ident)

    def test_a_question_is_one_too_and_a_live_chats_approval_never(self):
        self.ask("q1", kind="question")
        self.ask("chat1", background=False, surface="chat:abc")
        self.assertEqual(self.keys(), ["permission:q1"])

    def test_another_accounts_steps_never_show(self):
        self.ask("theirs", owner="mallory")
        self.step(owner="mallory")
        task_park.park(task_id="t9", owner="mallory", tool="send_email", arguments={}, title="Theirs")
        self.assertEqual(self.keys(), [])
        for act in (lambda: notices.snooze("permission:theirs", minutes=5), lambda: notices.mark_read(["permission:theirs"])):
            with self.assertRaises(KeyError):
                act()

    def test_read_and_not_now_work_and_it_comes_back_without_a_second_alert(self):
        self.seed()
        key = "step:" + self.step()["id"]
        now = notices.time.time()
        self.assertEqual(self.told.call_count, 1, "the alert sent when it was parked")
        self.assertFalse(next(n for n in notices.mark_read([key], now=now)["notices"] if n["key"] == key)["unread"])
        notices.snooze(key, minutes=60, now=now)
        self.assertNotIn(key, self.keys(now=now + 60))
        with patch.object(adapter, "notify") as sent, patch("core.reach_me.quiet_until", return_value=None):
            self.assertEqual(notices.wake(now=now + 3500), [])
            self.assertEqual(notices.wake(now=now + 3700), [key])
            sent.assert_not_called()
        back = next(n for n in notices.inbox("needs", now=now + 3700)["notices"] if n["key"] == key)
        self.assertTrue(back["unread"])
        # Put off, then answered elsewhere: nothing comes back.
        notices.snooze(key, minutes=60, now=now)
        parked_steps.answer(key.split(":")[1], False, "david")
        with patch.object(adapter, "notify") as sent, patch("core.reach_me.quiet_until", return_value=None):
            self.assertEqual(notices.wake(now=now + 3700), [])
            sent.assert_not_called()
        self.assertNotIn(key, self.keys(now=now + 3700))

    def test_it_is_not_in_the_conversation(self):
        key = "step:" + self.step()["id"]
        box = notices.inbox()
        self.assertEqual((box["unread"], box["new_from"]), (1, None), "the New line cannot sit above it")
        self.assertEqual(notices.mark_read()["unread"], 1, "reading the conversation does not read it")
        self.assertEqual(notices.mark_read([key])["unread"], 0)
        self.assertEqual(notices.mark_read()["unread"], 0, "and does not bring back one that was read")

    def test_it_is_answered_never_hidden(self):
        key = "step:" + self.step()["id"]
        with patch.object(front_desk, "main_thread_id", return_value=self.sid):
            answer = self.request("POST", f"/{key}/hide")
        self.assertEqual(answer.status_code, 400, answer.text)
        self.assertIn(key, self.keys())
        self.assertEqual(self.request("POST", f"/{key}/snooze", json={"minutes": 60}).status_code, 200)
        self.assertEqual(self.keys(), [])
        self.user = "mallory"
        self.assertIn(self.request("GET", "?filter=needs").status_code, (403, 404))


if __name__ == "__main__":
    unittest.main()
