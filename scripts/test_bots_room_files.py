"""Files on a room's messages (services/bot_room_files.py; host feature bot_room_files).

Real seat sessions, real staging and real turn handling, a scripted model (scripts/bots_chat_harness.py).
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_bots_room_files.py
"""
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_bots_room_turns as base  # noqa: E402  (it points JARVIS_DATA_DIR at a temp folder first)

from fastapi import FastAPI, HTTPException  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from core import attachments, bot_rooms_store as store, host_features  # noqa: E402
from core.middleware import require_user  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes import bot_room_routes  # noqa: E402
from services import bot_room_files as files, bot_rooms as rooms, chat_service  # noqa: E402

PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 64


class Case(base.Case):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.on = True
        real = host_features.enabled
        patcher = patch.object(host_features, "enabled", lambda name: self.on if name == files.FEATURE else real(name))
        patcher.start()
        self.addCleanup(patcher.stop)

    def put(self, name="brief.txt", content=b"Friday at noon"):
        return attachments.stage_file(name, content)["id"]

    def post(self, room, text, ids):
        self.sent += 1
        return base.turns.submit(room["id"], room["threads"][0]["id"], text, f"send-{id(self)}-{self.sent:05d}", "text",
                                 base.OWNER, None, ids)

    def refused(self, fn, words):
        with self.assertRaises(HTTPException) as caught:
            fn()
        self.assertEqual(caught.exception.status_code, 422)
        said = caught.exception.detail
        self.assertIn(words, said if isinstance(said, str) else said["message"])
        return said


class Turns(Case):
    async def test_the_answering_bot_gets_the_file_and_the_row_shows_it(self):
        room = self.room(responder={"kind": "member", "bot_id": self.a["id"]})
        item = self.put()
        sent = self.post(room, "What is the time?", [item])["message"]
        await self.settle(room)
        self.assertEqual(sent["attachments"][0]["name"], "brief.txt")
        self.assertEqual(sent["attachments"][0]["url"], f"/api/bot-rooms/{room['id']}/files/{item}")
        again = rooms.messages(base.OWNER, room["id"])["messages"][0]
        self.assertEqual(again["attachments"], sent["attachments"], "a later read shows it too")
        self.assertIn("What is the time? [attached: brief.txt]", self.h.prompts[0])
        self.assertIn("Attached file(s), read with your file tools", self.h.prompts[0], "the seat was given the file itself")
        seat = store.member(room["id"], self.a["id"])["seat_session_id"]
        row = [m for m in session_manager.get_session(seat)["messages"] if m["role"] == "user"][-1]
        self.assertEqual([a["id"] for a in row["attachments"]], [item])

    async def test_files_alone_are_a_message_and_a_goal_still_needs_words(self):
        room = self.room(responder={"kind": "member", "bot_id": self.a["id"]})
        sent = self.post(room, "", [self.put()])["message"]
        await self.settle(room)
        self.assertEqual((sent["text"], len(sent["attachments"]), len(self.says(room))), ("", 1, 1))
        self.refused(lambda: self.post(room, " ", []), "Write a message")
        self.refused(lambda: base.turns.submit(room["id"], None, "", "send-goal-0001", "goal", base.OWNER, None, [self.put()]), "Write a message")

    async def test_a_warm_seat_is_not_given_the_same_file_twice(self):
        room = self.room(responder={"kind": "member", "bot_id": self.a["id"]})
        self.post(room, "one", [self.put()])
        await self.settle(room)
        self.post(room, "two", [])
        await self.settle(room)
        self.assertNotIn("Attached file(s)", self.h.prompts[-1])

    async def test_every_bot_that_answers_gets_the_file(self):
        room = self.room(responder={"kind": "everyone"})
        self.post(room, "look", [self.put()])
        await self.settle(room)
        self.assertEqual(sum("Attached file(s)" in p for p in self.h.prompts), 2)

    async def test_a_model_that_takes_no_pictures_is_told_so_and_still_answers(self):
        room = self.room(responder={"kind": "member", "bot_id": self.a["id"]})
        seat = rooms.ensure_seat(room["id"], self.a["id"])
        picture, note = self.put("cover.png", PNG), self.put()
        self.post(room, "look", [picture, note])
        rows = store.messages(room["id"], room["threads"][0]["id"])
        with patch.object(chat_service, "_resolve_endpoint", return_value={"kind": "local", "supports_images": False}):
            given, words = files.for_turn(rows, seat)
        self.assertEqual(given, [note])
        self.assertIn("cover.png (this model does not take pictures)", words)
        self.assertEqual(files.for_turn(rows, seat)[0], [picture, note])
        await self.settle(room)

    async def test_what_cannot_go_is_refused_before_anything_is_stored(self):
        room = self.room()
        self.refused(lambda: self.post(room, "x", ["0123456789ab"]), "no longer available")
        self.refused(lambda: self.post(room, "x", ["../secrets"]), "no longer available")
        kept = self.put()
        said = self.refused(lambda: self.post(room, "x", ["0123456789ab", kept, "ba9876543210"]), "2 attachments are no longer available")
        self.assertEqual(said["lost"], ["0123456789ab", "ba9876543210"], "every lost file, and not the one that is there")
        self.refused(lambda: self.post(room, "x", [self.put(f"{n}.png", PNG) for n in range(5)]), "at most four images")
        self.on = False
        self.refused(lambda: self.post(room, "x", [self.put()]), "cannot take files")
        self.assertEqual(self.rows(room), [])


class Serving(Case):
    async def test_only_the_rooms_owner_and_only_its_own_files(self):
        user = {"name": base.OWNER}
        app = FastAPI()
        app.include_router(bot_room_routes.router)
        app.dependency_overrides[require_user] = lambda: user["name"]
        web = TestClient(app)
        room, other = self.room(), self.room(name="Other")
        page = self.put("page.html", b"<script>1</script>")
        picture = self.put("cover.png", PNG)
        self.post(room, "look", [picture, page])
        base_url = f"/api/bot-rooms/{room['id']}/files"
        shown = web.get(f"{base_url}/{picture}")
        self.assertEqual((shown.status_code, shown.content, shown.headers["content-type"]), (200, PNG, "image/png"))
        download = web.get(f"{base_url}/{page}")
        self.assertIn("attachment", download.headers["content-disposition"], "a page never opens inside Kairos")
        self.assertEqual(download.headers["content-type"], "application/octet-stream")
        self.assertEqual(web.get(f"{base_url}/{self.put()}").status_code, 404, "a file no message carries")
        self.assertEqual(web.get(f"/api/bot-rooms/{other['id']}/files/{picture}").status_code, 404, "another room's file")
        user["name"] = "someone-else"
        self.assertEqual(web.get(f"{base_url}/{picture}").status_code, 404)


if __name__ == "__main__":
    unittest.main(verbosity=1)
