"""The screen shot of a Studio film (core/video_screen.py): what a shot may say about its recording, how long it lasts, what
the player is given and that its pictures are served only with the video. Made-up pictures; no browser, no model, no network.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_video_screen.py
"""
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import test_video_recordings as tape  # noqa: E402  (its temp data, made-up pictures and recorder)
from core import host_features, video_recordings, video_render, video_screen, video_shots, video_smooth, video_store  # noqa: E402
from core.middleware import require_user  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from routes import video_routes  # noqa: E402

KEY, VIEW = tape.KEY, tape.VIEW


class Case(unittest.TestCase):
    def setUp(self):
        on = patch.dict(host_features.FEATURES, {video_screen.FEATURE: True})
        on.start()
        self.addCleanup(on.stop)
        self.p = tape.base.make()
        self.id = self.p["id"]
        self.rec = self.record()

    def record(self, frames=60, kind="demo", video=None):
        with video_recordings.begin(video or self.id, key=KEY, title="Plants", source={"kind": kind, "name": "Sprigbook"}, view=VIEW, fps=30) as new:
            for i in range(frames):
                new.frame(tape.picture(i // 10), (10 + i, 20))
            return new.finish(events=[{"t": 1, "kind": "down", "x": 12, "y": 20, "target": {"name": "Search", "role": "searchbox", "box": [0, 0, 400, 40]}}],
                              marks=[{"name": "First plant", "t": 1.2, "box": [10, 60, 300, 60]}])

    def project(self, screen=None, **beat):
        p = video_store.get(self.id)
        p["beats"][1] = {"id": "mid", "kind": "screen", "text": "Plants", "sub": "Find it, then water it",
                         "screen": {"recording": self.rec["id"], **(screen or {})}, **beat}
        return p

    def checked(self, screen=None, **beat):
        return video_store.validate(self.project(screen, **beat))["beats"][1]


class Shape(Case):
    def test_what_is_left_out_is_plain_and_whole(self):
        b = self.checked()
        self.assertEqual(b["screen"], {"recording": self.rec["id"], "in": 0, "out": 2.0, "speed": 1, "frame": "window",
                                       "cursor": "small", "clicks": True, "zoom": "auto", "chapter_line": True})
        self.assertEqual(b["seconds"], 2.0)

    def test_its_length_is_the_part_shown_at_its_speed(self):
        self.assertAlmostEqual(self.checked({"in": .5, "out": 1.5, "speed": 2})["seconds"], .5)
        self.assertAlmostEqual(self.checked({"in": .5, "out": 1.5, "speed": .5})["seconds"], 2.0)
        said = self.checked(say="Type a few letters. There it is.")
        self.assertNotAlmostEqual(said["seconds"], 2.0, msg="a spoken shot lasts as long as its line")

    def test_a_shot_may_wait_for_its_recording(self):
        p = self.project()
        p["beats"][1]["screen"] = {}
        b = video_store.validate(p)["beats"][1]
        self.assertNotIn("recording", b["screen"])
        self.assertEqual(b["seconds"], video_screen.WAITING)
        with self.assertRaisesRegex(ValueError, "nothing is recorded"):
            video_screen.ready(video_store.validate(p))

    def test_what_does_not_fit_is_named(self):
        for screen, word in (({"recording": "rec-000000000000"}, "recording"), ({"recording": "../x"}, "recording"), ({"in": 1, "out": .5}, "out"),
                             ({"out": 9}, "out"), ({"in": float("nan")}, "in"), ({"in": True}, "in"), ({"speed": 9}, "speed"), ({"frame": "round"}, "frame"),
                             ({"cursor": "huge"}, "cursor"), ({"clicks": 1}, "clicks"), ({"chapter_line": "yes"}, "chapter_line"), ({"zoom": "wild"}, "zoom"),
                             ({"zoom": [{"to": "Search"}]}, "at"), ({"zoom": [{"to": "Nowhere", "at": 0, "until": 1}]}, "Search"),
                             ({"zoom": [{"to": [0, 0, 5000, 10], "at": 0, "until": 1}]}, "to"), ({"zoom": [{"to": "Search", "at": 0, "until": 1, "scale": 7}]}, "scale"),
                             ({"zoom": [{"to": "Search", "at": 0, "until": 1}] * 21}, "zoom"), ({"path": "C:/x"}, "path")):
            with self.subTest(screen=str(screen)[:60]):
                with self.assertRaisesRegex(ValueError, word):
                    self.checked(screen)
        with self.assertRaisesRegex(ValueError, "only a screen"):
            p = self.project()
            p["beats"][0]["screen"] = {}
            video_store.validate(p)

    def test_own_zooms_name_a_part_or_a_place(self):
        b = self.checked({"zoom": [{"to": "First plant", "at": 1.2, "until": 1.9}, {"to": [10, 10, 200, 100], "at": .1, "until": 1, "scale": 2}]})
        self.assertEqual([z["at"] for z in b["screen"]["zoom"]], [.1, 1.2], "in the order they come")
        with self.assertRaisesRegex(ValueError, "overlap"):
            self.checked({"zoom": [{"to": "Search", "at": 0, "until": 1}, {"to": "First plant", "at": .5, "until": 1.5}]})

    def test_each_shape_may_have_its_own_zoom(self):
        zoom = {"16:9": [{"to": "Search", "at": 0, "until": 1}], "9:16": "none"}
        self.assertEqual(self.checked({"zoom": zoom})["screen"]["zoom"], zoom)
        self.assertEqual(video_screen.for_new_recording(zoom), {"16:9": "auto", "9:16": "none"})
        for bad, said in (({}, "9:16"), ({"4:3": "none"}, "9:16"), ({"9:16": "wild"}, "9:16"), ({"9:16": {"16:9": "none"}}, "auto"),
                          ({"16:9": [{"to": "Nowhere", "at": 0, "until": 1}]}, "Search")):
            with self.assertRaises(ValueError) as caught:
                self.checked({"zoom": bad})
            self.assertIn(said, str(caught.exception))

    def test_kairos_is_told_to_leave_the_app_alone_and_to_let_the_words_follow(self):
        from core import tool_registry, video_agent, video_tools  # noqa: F401
        words = tool_registry._REGISTRY["video_record_screen"].description
        for part in ("Filming never changes the app", "make_update", "waits, off the film", "screen.in", "offer the change", "only when the person says so", "a mark before each thing"):
            self.assertIn(part, words)
        self.assertIn("a mark before each thing", video_agent.SCREEN)
        self.assertIn('"9:16"', video_agent.SCREEN)

    def test_a_shot_without_a_recording_of_this_film_is_refused(self):
        other = tape.base.make()
        theirs = self.record(video=other["id"])
        with self.assertRaisesRegex(ValueError, "recording"):
            self.checked({"recording": theirs["id"]})

    def test_two_recordings_after_one_another_are_not_one_layout(self):
        p = video_store.validate(self.project())
        beats = [p["beats"][1], {**p["beats"][1], "id": "x", "screen": {**p["beats"][1]["screen"], "recording": "rec-aaaaaaaaaaaa"}}]
        self.assertNotEqual(*[video_smooth.layout_of(b)[0] for b in beats])

    def test_off_it_is_not_a_kind(self):
        p = self.project()
        p["beats"][1]["screen"] = {}
        with patch.dict(host_features.FEATURES, {video_screen.FEATURE: False}):
            with self.assertRaisesRegex(ValueError, "kind: choose (?!.*screen)"):
                video_store.validate(p)

    def test_switched_off_later_a_film_that_has_one_still_saves(self):
        with patch.dict(host_features.FEATURES, {video_screen.FEATURE: False}):
            self.assertEqual(self.checked()["kind"], "screen")


class Bookends(Case):
    """A title or an end that shows the film's app (`show`): offers, never filled in by themselves."""
    def film(self, title=None, end=None):
        p = self.project()
        p["beats"][0] = {"id": "first", "kind": "title", "bars": 2, "text": "Sprigbook", "sub": "Your garden, planned", **({"show": title} if title is not None else {})}
        p["beats"][2:] = [{"id": "last", "kind": "end", "bars": 2, "text": "Sprigbook", "sub": "sprigbook.example", **({"show": end} if end is not None else {})}]
        return p

    def test_nothing_is_chosen_by_itself(self):
        self.assertFalse([b for b in video_store.validate(self.film())["beats"] if "show" in b])

    def test_a_style_takes_the_films_own_recordings(self):
        beats = video_store.validate(self.film({"style": "close"}, {"style": "scenes"}))["beats"]
        self.assertEqual([beats[0]["show"], beats[-1]["show"]], [{"style": "close", "recordings": [self.rec["id"]]}, {"style": "scenes", "recordings": [self.rec["id"]]}])

    def test_what_does_not_fit_is_named(self):
        for title, end, word in (({"style": "press"}, None, "close, layers, name"), (None, {"style": "close"}, "scenes, two, press"), ({"style": "close", "speed": 1}, None, "style, recordings"),
                                 ({"style": "close", "recordings": ["rec-000000000000"]}, None, "no such recording"), ({"style": "close", "recordings": ["../x"]}, None, "no such recording"),
                                 ({"style": "close", "recordings": []}, None, "record a screen shot"), (None, {"style": "two"}, "phone"), ([], None, "style")):
            with self.subTest(title=title, end=end), self.assertRaisesRegex(ValueError, word):
                video_store.validate(self.film(title, end))
        p = self.film()
        p["beats"][1] = {"id": "mid", "kind": "statement", "text": "Plain", "bars": 2, "show": {"style": "close"}}
        with self.assertRaisesRegex(ValueError, "only a title or an end"):
            video_store.validate(p)

    def test_one_press_needs_no_recording(self):
        p = self.film(None, {"style": "press"})
        p["beats"][1] = {"id": "mid", "kind": "statement", "text": "Plain", "bars": 2}
        self.assertEqual(video_store.validate(p)["beats"][-1]["show"], {"style": "press", "recordings": []})
        p["beats"][-1]["show"] = {"style": "scenes"}
        with self.assertRaisesRegex(ValueError, "record a screen shot"):
            video_store.validate(p)

    def test_desk_and_phone_takes_one_of_each(self):
        with patch.dict(VIEW, {"width": 390, "height": 844}):
            phone = self.record()
        p = self.film(None, {"style": "two"})
        p["beats"].insert(2, {"id": "small", "kind": "screen", "text": "Phone", "screen": {"recording": phone["id"], "view": "phone"}})
        self.assertEqual(video_store.validate(p)["beats"][-1]["show"]["recordings"], [self.rec["id"], phone["id"]])

    def test_what_a_card_shows_is_kept_and_comes_with_the_film(self):
        video_store.save(self.id, self.film({"style": "layers"}))
        p = video_store.get(self.id)
        p["beats"][1] = {"id": "mid", "kind": "statement", "text": "Plain", "bars": 2}
        video_store.save(self.id, p)
        with self.assertRaisesRegex(ValueError, "still shows it"):
            video_recordings.delete(self.id, self.rec["id"], key=KEY)
        self.assertEqual(list(video_screen.player_recordings(video_store.get(self.id))), [self.rec["id"]])

    def test_switched_off_later_it_still_saves(self):
        video_store.save(self.id, self.film({"style": "name"}))
        with patch.dict(host_features.FEATURES, {video_screen.FEATURE: False}):
            self.assertEqual(video_store.save(self.id, video_store.get(self.id))["beats"][0]["show"]["style"], "name")
            with self.assertRaisesRegex(ValueError, "switched off"):
                video_store.validate(self.film({"style": "name"}))


class Player(Case):
    def test_the_player_gets_what_it_draws_and_no_more(self):
        given = video_screen.player_recordings(video_store.validate(self.project()))
        self.assertEqual(set(given), {self.rec["id"]})
        self.assertEqual(set(given[self.rec["id"]]), {"view", "size", "fps", "seconds", "index", "pointer", "events", "marks", "sample"})
        self.assertTrue(given[self.rec["id"]]["sample"], "Kairos with made-up data says so")

    def test_pictures_and_places_come_with_the_video_only(self):
        app = FastAPI()
        app.include_router(video_routes.router)
        app.dependency_overrides[require_user] = lambda: "alice"
        web, home = TestClient(app), f"/api/videos/{self.id}/assets/recording/{self.rec['id']}"
        picture = web.get(home + "/3.jpg")
        self.assertEqual((picture.status_code, picture.content), (200, tape.picture(3)))
        self.assertEqual(web.get(home).json()["index"][:11], [0] * 10 + [1])
        for wrong in (home + "/99.jpg", home + "/..%2Frecording.json", home + "/recording.json", home[:-1], home + "/3.jpg?rt=made-up", home + "?rt=made-up"):
            self.assertEqual(web.get(wrong).status_code, 404, wrong)
        other = tape.base.make()
        self.assertEqual(web.get(f"/api/videos/{other['id']}/assets/recording/{self.rec['id']}/3.jpg").status_code, 404)

    def test_the_page_carries_the_recording_and_a_waiting_film_is_not_rendered(self):
        video_store.save(self.id, self.project())
        page = video_routes.player_page(video_store.get(self.id))
        self.assertIn(self.rec["id"], page)
        self.assertIn('"recordings"', page)
        p = video_store.get(self.id)
        p["beats"][1]["screen"] = {}
        video_store.save(self.id, p)
        with self.assertRaisesRegex(ValueError, "nothing is recorded yet for shot 02"):
            video_render.start(self.id, "16:9")
        with self.assertRaisesRegex(ValueError, "nothing is recorded yet"):
            video_shots.start_segment(self.id, "16:9", "mid")

    def test_an_app_made_in_the_chat_has_no_label(self):
        self.rec = self.record(kind="make")
        self.assertFalse(video_screen.player_recordings(video_store.validate(self.project()))[self.rec["id"]]["sample"])


if __name__ == "__main__":
    unittest.main()
