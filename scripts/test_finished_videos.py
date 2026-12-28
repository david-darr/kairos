"""Finished videos from chats in Studio (host feature studio_chat_videos; services/finished_videos.py,
GET /api/videos/finished): the real app with two accounts and made-up films. No model, no network."""
import logging
import os
import shutil
import subprocess
import sys
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.tab_test_support import TemporaryDirectory

_DATA = TemporaryDirectory(prefix="kairos-finished-videos-")
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(_DATA.name) / "vault")
os.environ["AUTH_ENABLED"] = "true"
(Path(_DATA.name) / "vault").mkdir(parents=True, exist_ok=True)

from fastapi.testclient import TestClient  # noqa: E402

import app as kairos  # noqa: E402
from core import accounts, ffmpeg_tools, host_features, image_gen, session_manager_store as store, video_store  # noqa: E402
from core.auth import auth_manager  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from services import finished_videos  # noqa: E402

FFMPEG = ffmpeg_tools.find()
LIST = "/api/videos/finished"


class FinishedVideos(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        auth_manager._users, auth_manager._sessions = {"users": {}}, {}
        setup = TestClient(kairos.app)
        assert setup.post("/api/auth/setup", json={"username": "ann", "password": "first-password-1"}).status_code == 200
        assert setup.post("/api/auth/users", json={"username": "ben", "password": "second-password-2", "is_admin": False}).status_code == 200
        cls.clients = {}
        for name, password in (("ann", "first-password-1"), ("ben", "second-password-2")):
            client = TestClient(kairos.app)
            assert client.post("/api/auth/login", json={"username": name, "password": password}).status_code == 200
            cls.clients[name] = client
        cls.film = b"\x00\x00\x00\x18ftypmp42 not a real film "
        cls.real = None
        if FFMPEG:
            path = Path(_DATA.name) / "real.mp4"
            subprocess.run([FFMPEG, "-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=10:duration=3", "-pix_fmt", "yuv420p",
                            "-y", str(path)], check=True, timeout=60)
            cls.real = path.read_bytes()

    @classmethod
    def tearDownClass(cls):
        from core import bot_rooms_store
        cls.settle()
        store.close(); bot_rooms_store.close()
        for logger in [logging.getLogger()] + [logging.getLogger(n) for n in logging.root.manager.loggerDict]:
            for handler in list(getattr(logger, "handlers", [])):       # the app's log files, or the folder cannot be deleted
                if isinstance(handler, logging.FileHandler):
                    handler.close(); logger.removeHandler(handler)

    def setUp(self):
        for name in ("ann", "ben"):
            with self.account(name):
                for chat in store.chat_marks():
                    session_manager.delete_session(chat["id"])
                for folder in (finished_videos._folder(), Path(image_gen.generated_files_dir()), Path(video_store.videos_dir())):
                    self.settle()
                    shutil.rmtree(folder, ignore_errors=True)

    def account(self, name):
        return accounts.as_account(auth_manager.account_id(name))

    @staticmethod
    def settle():
        until = time.time() + 40
        while finished_videos._working and time.time() < until:
            time.sleep(.02)
        assert not finished_videos._working, "the background work never ended"

    def film_in(self, name, filename="", data=None):
        """A made-up film handed over the way save_generated_file does it; returns its address."""
        with self.account(name):
            source = Path(_DATA.name) / (filename or "launch_film-final.mp4")
            source.write_bytes(data if data is not None else self.film + os.urandom(8))
            return image_gen.register_generated_file(str(source))["url"]

    def chat(self, name, *answers, title="A chat", **create):
        with self.account(name):
            session = session_manager.create_session(title, owner_user=name, **create)
            session_manager.append_message(session["id"], "user", "Make me a film")
            for answer in answers:
                session_manager.append_message(session["id"], "assistant", answer)
            return session["id"]

    def read(self, name="ann", settled=True):
        found = self.clients[name].get(LIST)
        self.assertEqual(found.status_code, 200, found.text)
        if settled:
            self.settle()
            found = self.clients[name].get(LIST)
        return found.json()["videos"]

    def test_a_film_an_answer_links_is_listed_with_its_chat(self):
        url = self.film_in("ann")
        chat = self.chat("ann", f"Done.\n\n[The harbour at dawn]({url})", title="Harbour")
        [film] = self.read()
        self.assertEqual((film["title"], film["url"], film["filename"], film["type"]), ("The harbour at dawn", url, "launch_film-final.mp4", "video/mp4"))
        self.assertEqual(film["chat"], {"id": chat, "title": "Harbour", "agent_id": None, "room_id": None, "forge": False})
        self.assertGreater(film["bytes"], 20)
        self.assertLess(abs(film["created"] - time.time()), 60)
        self.assertEqual(self.clients["ann"].get(film["url"]).status_code, 200)
        self.assertEqual([v for v in self.clients["ann"].get("/api/videos").json()], [], "the projects stay projects only")

    def test_only_videos_answers_link_and_newest_first(self):
        first, second = self.film_in("ann", "one.webm"), self.film_in("ann", "two.mov")
        note, typed = self.film_in("ann", "notes.pdf"), self.film_in("ann", "typed.mp4")
        loose = self.film_in("ann", "loose.mp4")
        chat = self.chat("ann", f"[One film]({first})", f"[Notes]({note}) and {loose} without a link")
        with self.account("ann"):
            session_manager.append_message(chat, "user", f"[typed by the person]({typed})")
            session_manager.append_message(chat, "assistant", f"[Two film]({second}) [elsewhere](https://example.invalid/generated-files/x.mp4)")
        self.assertEqual([v["title"] for v in self.read()], ["Two film", "One film"])

    def test_the_title_is_the_links_text_or_the_cleaned_file_name(self):
        name = "0123456789ab_spring-sale_v2.mp4"
        for text, title in (("Spring sale, 30 s", "Spring sale, 30 s"), ("**Spring** `cut`", "Spring cut"), ("Download the video", "Spring sale v2"),
                            ("", "Spring sale v2"), (name, "Spring sale v2"), ("Watch", "Spring sale v2")):
            self.assertEqual(finished_videos.title_of(text, name), title, text)

    def test_nobody_sees_another_accounts_films(self):
        url = self.film_in("ann", data=self.real)
        self.chat("ann", f"[Private film]({url})")
        [film] = self.read("ann")
        self.assertEqual(self.read("ben"), [])
        self.assertEqual(self.clients["ben"].get(f"{LIST}/{film['id']}/picture").status_code, 404)
        self.assertEqual(self.clients["ben"].get(url).status_code, 404)
        # Ben's own answer naming Ann's address gives him nothing either.
        self.chat("ben", f"[Taken]({url})")
        self.assertEqual(self.read("ben"), [])
        # An owner in the request changes nothing, and signed out there is no answer.
        self.assertEqual(self.clients["ben"].get(LIST, params={"user": "ann", "owner_user": "ann"}).json()["videos"], [])
        self.assertEqual(TestClient(kairos.app).get(LIST).status_code, 401)

    def test_each_account_has_its_own_index(self):
        """One account's reading neither mixes with another's index nor throws it away."""
        self.chat("ann", f"[Private film]({self.film_in('ann')})")
        self.chat("ben", f"[Ben's film]({self.film_in('ben')})")
        self.read("ann"); self.read("ben")
        indexes = {}
        for name in ("ann", "ben"):
            with self.account(name):
                self.assertTrue(finished_videos._folder().is_relative_to(accounts.account_dir()))
                indexes[name] = (finished_videos._folder() / "index.json").read_text(encoding="utf-8")
        self.assertIn("Private film", indexes["ann"]); self.assertNotIn("Private film", indexes["ben"])
        self.assertIn("Ben's film", indexes["ben"]); self.assertNotIn("Ben's film", indexes["ann"])
        with patch.object(store, "replies_containing", side_effect=AssertionError("read again")):
            self.assertEqual([v["title"] for v in self.read("ann")], ["Private film"])

    def test_a_shared_chat_store_still_shows_each_person_their_own(self):
        mine = {"owner_user": "ann", "forge": 0}
        self.assertTrue(finished_videos._may_see(mine, "ann", False))
        self.assertFalse(finished_videos._may_see(mine, "ben", False))
        self.assertFalse(finished_videos._may_see({"owner_user": None, "forge": 0}, "ben", False))
        self.assertFalse(finished_videos._may_see({"owner_user": "ben", "forge": 1}, "ben", False))

    def test_a_chat_in_the_trash_a_changed_chat_and_a_file_that_is_gone(self):
        from core import chat_trash
        kept, trashed = self.film_in("ann", "kept.mp4"), self.film_in("ann", "trashed.mp4")
        first = self.chat("ann", f"[Kept]({kept})")
        second = self.chat("ann", f"[Trashed]({trashed})")
        self.assertEqual({v["title"] for v in self.read()}, {"Kept", "Trashed"})
        self.assertEqual(self.clients["ann"].delete(f"/api/sessions/{second}").status_code, 200)
        self.assertEqual([v["title"] for v in self.read()], ["Kept"])
        with self.account("ann"):
            self.assertTrue(store.trash_info(second), "the chat is in Recently deleted, not gone")
            chat_trash.restore(second, "ann")
        self.assertEqual({v["title"] for v in self.read()}, {"Kept", "Trashed"})
        # A new answer in a chat that was read before is found.
        later = self.film_in("ann", "later.mp4")
        with self.account("ann"):
            session_manager.append_message(first, "assistant", f"[Later]({later})")
        self.assertEqual(self.read()[0]["title"], "Later")
        with self.account("ann"):
            Path(image_gen.served_file(image_gen.generated_files_dir(), later.rsplit("/", 1)[-1])).unlink()
        self.assertEqual({v["title"] for v in self.read()}, {"Kept", "Trashed"})

    def test_no_way_out_of_the_generated_files(self):
        outside = Path(_DATA.name) / "outside.mp4"
        outside.write_bytes(self.film)
        for link in ("/generated-files/../outside.mp4", "/generated-files/..%2F..%2Foutside.mp4", "/generated-files/%2e%2e/%2e%2e/outside.mp4",
                     f"/generated-files/{outside.as_posix().replace(':', '%3A')}", "/generated-files/a%5C..%5Coutside.mp4"):
            self.chat("ann", f"[Way out]({link})")
        self.assertEqual(self.read(), [])

    def test_a_link_inside_the_folder_leads_nowhere_else(self):
        """A symbolic link, and a Windows folder junction (which needs no special right), to a film outside."""
        outside = Path(_DATA.name) / "elsewhere"
        outside.mkdir(exist_ok=True)
        (outside / "secret.mp4").write_bytes(self.film)
        with self.account("ann"):
            root = Path(image_gen.generated_files_dir())
            root.mkdir(parents=True, exist_ok=True)
        made = []
        try:
            os.symlink(outside / "secret.mp4", root / "linked.mp4"); made.append("linked.mp4")
        except OSError as error:
            print(f"\nno symbolic link here ({type(error).__name__}); the junction is tried")
        if sys.platform == "win32":
            import _winapi
            _winapi.CreateJunction(str(outside), str(root / "folder")); made.append("folder/secret.mp4")
        self.assertTrue(made)
        try:
            for name in made:
                self.assertTrue((root / name).is_file(), "the link itself works")
                self.chat("ann", f"[Linked](/generated-files/{name})")
                self.assertEqual(self.clients["ann"].get(f"/generated-files/{name}").status_code, 404)
            self.assertEqual(self.read(), [])
        finally:
            if (root / "folder").exists():
                os.rmdir(root / "folder")       # the junction, not what it leads to
        self.assertTrue((outside / "secret.mp4").is_file())

    def test_a_very_long_line_is_read_once(self):
        """AR82: the time grows with the line, not with its square, whatever stands in it."""
        url = "/generated-files/0123456789ab_film.mp4"
        for name, piece in (("brackets", "["), ("texts", "[a "), ("ends", "]("), ("half links", "[a](/generated-files/"),
                            ("open links", f"[a]({url} "), ("letters", "a"), ("addresses", "](/generated-files/" + "a" * 500)):
            line = (piece * (100_000 // len(piece) + 1))[:100_000]
            started = time.perf_counter()
            found = finished_videos._links(f"{line}\n[The film]({url})")
            took = time.perf_counter() - started
            self.assertIn(["0123456789ab_film.mp4", "The film"], found, name)
            self.assertLess(took, .5, f"{name}: {took:.2f} s")
        self.assertEqual(finished_videos._links("[" * 100_000 + f"The film]({url})"), [["0123456789ab_film.mp4", "The film"]])
        self.assertEqual(finished_videos._links(f"[{'long ' * 100}]({url})"), [["0123456789ab_film.mp4", "Film"]])
        self.assertEqual(finished_videos._links(f"no link]({url})"), [])

    def test_one_accounts_reading_never_holds_up_another(self):
        self.chat("ann", f"[Film]({self.film_in('ann')})")
        self.chat("ben", f"[His]({self.film_in('ben')})")
        self.read("ben")
        inside, go = threading.Event(), threading.Event()
        real = store.replies_containing

        def slow(ids, text):
            if str(finished_videos._folder()) == hers:
                inside.set(); go.wait(20)
            return real(ids, text)
        with self.account("ann"):
            hers = str(finished_videos._folder())
        with patch.object(store, "replies_containing", side_effect=slow):
            waiting = threading.Thread(target=lambda: self.clients["ann"].get(LIST)); waiting.start()
            try:
                self.assertTrue(inside.wait(10))
                answer = []
                other = threading.Thread(target=lambda: answer.append(self.clients["ben"].get(LIST).json()), daemon=True)
                other.start(); other.join(5)
                self.assertEqual([v["title"] for v in answer[0]["videos"]] if answer else "still waiting", ["His"])
            finally:
                go.set(); waiting.join(20); other.join(20)

    def test_a_file_that_cannot_be_read_is_not_waited_for_for_ever(self):
        """AR84: two files of one size, one of them locked: shown, and the list says it is done."""
        data = self.film + b"the same size"
        self.chat("ann", f"[One]({self.film_in('ann', 'one.mp4', data)})", f"[Two]({self.film_in('ann', 'two.mp4', data[:-1] + b'E')})")
        real, tries = finished_videos._digest, []

        def locked(path):
            if path.endswith("one.mp4"):
                tries.append(path)
                raise PermissionError("in use")
            return real(path)
        with patch.object(finished_videos, "_digest", side_effect=locked):
            for _ in range(8):
                found = self.clients["ann"].get(LIST).json()
                self.settle()
        self.assertFalse(found["pending"])
        self.assertEqual({v["title"] for v in found["videos"]}, {"One", "Two"})
        self.assertEqual(len(tries), finished_videos.TRIES)

    def test_a_bots_and_a_rooms_film_say_where_they_open(self):
        url, seat_url = self.film_in("ann", "bot.mp4"), self.film_in("ann", "room.mp4")
        with self.account("ann"):
            for bot, link in (("bot-one", url), ("bot-two", seat_url)):
                session = session_manager.create_session("With a bot", owner_user="ann")
                session_manager.set_agent(session["id"], bot, "x")
                session_manager.append_message(session["id"], "assistant", f"[By {bot}]({link})")
        with patch("core.bot_rooms_store.room_for_seat", side_effect=lambda sid: ("room-1", "bot-two") if sid == session["id"] else None):
            films = {v["title"]: v["chat"] for v in self.read()}
        self.assertEqual((films["By bot-one"]["agent_id"], films["By bot-one"]["room_id"]), ("bot-one", None))
        self.assertEqual((films["By bot-two"]["agent_id"], films["By bot-two"]["room_id"]), ("bot-two", "room-1"))

    def test_a_studio_render_and_a_second_copy_are_not_listed_twice(self):
        with self.account("ann"):
            project = video_store.create("A project", look="kairos", owner="ann", beats=[{"id": "a", "kind": "title", "text": "Hi", "bars": 1},
                                                                                     {"id": "b", "kind": "end", "text": "Bye", "bars": 1}])
            render = video_store._folder(project["id"]) / "renders" / "16-9-v1.mp4"
            render.parent.mkdir(parents=True, exist_ok=True)
            data = self.film + b"the render"
            render.write_bytes(data)
        self.chat("ann", f"[16-9-v1.mp4]({self.film_in('ann', '16-9-v1.mp4', data)})")
        # The same size, but another film: it is shown once it was read.
        self.chat("ann", f"[Another film]({self.film_in('ann', 'other.mp4', data[:-1] + b'R')})")
        twice = self.film + b"handed over twice"
        self.chat("ann", f"[Twice]({self.film_in('ann', 'twice.mp4', twice)})", f"[Twice, again]({self.film_in('ann', 'twice.mp4', twice)})")
        for _ in range(4):
            films = self.read()
        self.assertEqual([v["title"] for v in films], ["Twice, again", "Another film"])
        # The project is gone: its film is now found through the chat.
        with self.account("ann"):
            video_store.delete(project["id"])
        self.assertIn("16 9 v1", [v["title"] for v in self.read()])

    def test_only_chats_that_changed_are_read_again(self):
        url = self.film_in("ann")
        chats = [self.chat("ann", "No film here", title=f"Chat {i}") for i in range(130)] + [self.chat("ann", f"[Film]({url})")]
        asked = []
        real = store.replies_containing
        with patch.object(store, "replies_containing", side_effect=lambda ids, text: asked.append(list(ids)) or real(ids, text)):
            self.assertEqual(len(self.read()), 1)
            self.assertEqual(sorted(len(a) for a in asked), [31, 50, 50], "read in parts, so the chat database is never held for long")
            asked.clear()
            self.assertEqual(len(self.read()), 1)
            self.assertEqual(asked, [])
            with self.account("ann"):
                session_manager.append_message(chats[5], "assistant", "Still none")
            self.read()
            self.assertEqual(asked, [[chats[5]]])

    def test_thousands_of_messages_open_fast(self):
        url = self.film_in("ann")
        with self.account("ann"):
            for i in range(300):
                doc = session_manager.create_session(f"Long {i}", owner_user="ann")
                doc["messages"] = [{"role": "assistant" if n % 2 else "user", "content": "word " * 150, "ts": 1.0 + n} for n in range(40)]
                store.save_session(doc)
        self.chat("ann", f"[Film]({url})")
        started = time.perf_counter()
        self.assertEqual(len(self.read(settled=False)), 1)
        first = time.perf_counter() - started
        self.settle()
        started = time.perf_counter()
        self.assertEqual(len(self.read(settled=False)), 1)
        again = time.perf_counter() - started
        print(f"\n12,000 messages in 301 chats: first {first * 1000:.0f} ms, then {again * 1000:.0f} ms")
        self.assertLess(again, 1.0)

    @unittest.skipUnless(FFMPEG, "FFmpeg is not installed here")
    def test_the_length_and_the_picture_are_made_once_in_the_background(self):
        url, broken = self.film_in("ann", "real.mp4", self.real), self.film_in("ann", "broken.mp4")
        self.chat("ann", f"[Real]({url})", f"[Broken]({broken})")
        looks = []
        real = finished_videos._look
        with patch.object(finished_videos, "_look", side_effect=lambda name, path: looks.append(name) or real(name, path)):
            first = self.clients["ann"].get(LIST).json()
            self.assertTrue(first["pending"])
            self.assertEqual({v["title"]: (v["picture"], v["seconds"]) for v in first["videos"]}, {"Real": (None, None), "Broken": (None, None)})
            self.settle()
            for _ in range(2):
                now = self.clients["ann"].get(LIST).json()
                self.settle()
        self.assertEqual(len(looks), 2, "each file once, the broken one too")
        self.assertFalse(now["pending"])
        films = {v["title"]: v for v in now["videos"]}
        self.assertAlmostEqual(films["Real"]["seconds"], 3, delta=.2)
        self.assertEqual((films["Broken"]["seconds"], films["Broken"]["picture"]), (None, None))
        shown = self.clients["ann"].get(films["Real"]["picture"])
        self.assertEqual((shown.status_code, shown.headers["content-type"]), (200, "image/jpeg"))
        self.assertTrue(shown.content.startswith(b"\xff\xd8"))
        # In Recently deleted, its picture is not served either.
        self.clients["ann"].delete(f"/api/sessions/{films['Real']['chat']['id']}")
        self.assertEqual(self.clients["ann"].get(films["Real"]["picture"]).status_code, 404)

    @unittest.skipUnless(FFMPEG, "FFmpeg is not installed here")
    def test_a_small_file_with_a_huge_frame_is_not_decoded(self):
        """AR81: 50 million pixels in a few kilobytes: listed, without a picture; every FFmpeg call has the limit."""
        huge = Path(_DATA.name) / "huge.mp4"
        subprocess.run([FFMPEG, "-v", "error", "-f", "lavfi", "-i", "color=c=red:size=10000x5000:rate=1:duration=1", "-c:v", "libx264", "-preset", "ultrafast",
                        "-pix_fmt", "yuv420p", "-y", str(huge)], check=True, timeout=120)
        self.assertGreater(10000 * 5000, finished_videos.MAX_PIXELS)
        self.chat("ann", f"[Huge]({self.film_in('ann', 'claims.mp4', huge.read_bytes())})")
        calls, real = [], subprocess.run
        with patch.object(subprocess, "run", side_effect=lambda args, **more: calls.append(list(args)) or real(args, **more)):
            [film] = self.read()
        self.assertEqual((film["title"], film["picture"]), ("Huge", None))
        self.assertEqual(len(calls), 2)
        for args in calls:
            self.assertEqual(args[args.index("-max_pixels") + 1], str(finished_videos.MAX_PIXELS))
            self.assertLess(args.index("-max_pixels"), args.index("-i"), "a limit on what is read")

    @unittest.skipUnless(FFMPEG, "FFmpeg is not installed here")
    def test_the_picture_goes_with_its_film(self):
        """AR83: the file is deleted; its picture is not served, before any tidying up."""
        url = self.film_in("ann", "going.mp4", self.real)
        self.chat("ann", f"[Going]({url})")
        [film] = self.read()
        self.assertEqual(self.clients["ann"].get(film["picture"]).status_code, 200)
        with self.account("ann"):
            Path(image_gen.served_file(image_gen.generated_files_dir(), url.rsplit("/", 1)[-1])).unlink()
            self.assertTrue((finished_videos._folder() / "pictures" / f"{film['id']}.jpg").is_file())
        self.assertEqual(self.clients["ann"].get(film["picture"]).status_code, 404)

    def test_without_ffmpeg_the_film_is_there_without_a_picture(self):
        self.chat("ann", f"[Film]({self.film_in('ann')})")
        with patch.object(ffmpeg_tools, "find", return_value=None):
            found = self.clients["ann"].get(LIST).json()
        self.assertFalse(found["pending"], "nothing is waited for that cannot come")
        self.assertEqual([(v["title"], v["picture"], v["seconds"]) for v in found["videos"]], [("Film", None, None)])

    def test_off_there_is_no_such_route(self):
        real = host_features.enabled
        with patch.object(host_features, "enabled", side_effect=lambda name: False if name == "studio_chat_videos" else real(name)):
            self.assertEqual(self.clients["ann"].get(LIST).status_code, 404)
            self.assertEqual(self.clients["ann"].get(f"{LIST}/{'a' * 24}/picture").status_code, 404)
        self.assertEqual(self.clients["ann"].get(f"{LIST}/not-an-id/picture").status_code, 404)


if __name__ == "__main__":
    unittest.main(verbosity=2)
