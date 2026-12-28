"""Which cut a finished file shows (host feature studio_file_cuts; core/video_cuts.py, GET /api/tab-studio/videos/{id}/cuts).
Real projects and records; stand-in files. The route: test_studio_tab.py. No render, no model, no network.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_studio_file_cuts.py
"""
import os
import sys
import unittest
from unittest.mock import patch
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import test_gate_02_post as gate  # noqa: E402  (its app, accounts, temp data and stand-in files)
from core import host_features, video_cuts, video_store  # noqa: E402


class FileCuts(gate.Cuts):
    def change(self, **fields):
        self.p = video_store.save(self.p["id"], {**self.p, **fields})

    def files(self):
        got = video_cuts.cuts(self.p["id"])["files"]
        return {n: {k: v for k, v in f.items() if k != "name"} for n, f in got.items()}

    def workprint(self, name):
        folder = video_store._folder(self.p["id"]) / "renders"
        folder.mkdir(parents=True, exist_ok=True)
        (folder / name).write_bytes(b"work")
        video_store.mark_workprint(self.p["id"], self.p["version"], name)

    def test_a_file_of_the_video_as_it_is_now(self):
        self.made("16-9-v1.mp4")
        self.assertEqual(video_cuts.cuts(self.p["id"]), {"now": 1, "files": {"16-9-v1.mp4": {"cut": 1, "state": "current", "changed": None, "name": "Sky 16x9 cut 1.mp4"}}})

    def test_the_name_a_file_is_saved_under(self):
        name = video_cuts.saved_name
        self.assertEqual(name("Kairos launch", "16-9-v1.mp4", 3), "Kairos launch 16x9 cut 3.mp4")
        self.assertEqual(name("Kairos launch", "9-16-w2.mp4", 3), "Kairos launch 9x16 cut 3 workprint.mp4")
        self.assertEqual(name('a/b\\c: "d"\n?.', "1-1-v1.mov", 2), "a b c d 1x1 cut 2.mov")
        self.assertEqual(name("..", "1-1-v1.mov", 2), "Video 1x1 cut 2.mov")
        self.assertEqual(name("Kairos launch", "16-9-v1.mp4", None), "16-9-v1.mp4", "no cut is claimed that nobody recorded")
        self.assertEqual(name("Kairos launch", "soundtrack.wav", 3), "soundtrack.wav")
        self.made("16-9-v1.mp4")
        path = f"/api/videos/{self.p['id']}/renders/16-9-v1.mp4"
        real = host_features.enabled
        with patch.object(host_features, "enabled", side_effect=lambda f: f != "studio_file_cuts" and real(f)):
            self.assertIn('filename="16-9-v1.mp4"', self.d.get(path).headers["content-disposition"], "off: its own name")
        with patch.object(host_features, "enabled", side_effect=lambda f: f == "studio_file_cuts" or real(f)):
            self.assertIn("Sky%2016x9%20cut%201.mp4", self.d.get(path).headers["content-disposition"])

    def test_an_edit_makes_it_older_and_says_where(self):
        self.made("16-9-v1.mp4", "9-16-v1.mp4")
        self.edit()
        self.change(music={"mood": "warm", "volume": .5})
        got = self.files()["9-16-v1.mp4"]
        self.assertEqual((got["cut"], got["state"]), (1, "older"))
        self.assertEqual((got["changed"]["shots"], got["changed"]["parts"]), ([1], ["music"]))

    def test_the_cut_is_the_version_never_the_files_own_number(self):
        self.edit()
        self.made("16-9-v1.mp4")
        self.assertEqual(self.files()["16-9-v1.mp4"]["cut"], 2)

    def test_only_the_format_rendered_again_is_current(self):
        self.four_steps()
        got = self.files()
        self.assertEqual({n: (f["cut"], f["state"]) for n, f in got.items()},
                         {"16-9-v1.mp4": (1, "older"), "9-16-v1.mp4": (1, "older"), "9-16-v2.mp4": (1, "older"), "16-9-v2.mp4": (2, "current")})

    def test_changed_and_changed_back_is_the_same(self):
        self.made("16-9-v1.mp4")
        self.edit()
        self.edit("old words")
        self.assertEqual(self.files()["16-9-v1.mp4"], {"cut": 1, "state": "same", "changed": None})

    def test_what_is_not_in_the_picture_or_the_sound_changes_nothing(self):
        self.made("16-9-v1.mp4")
        self.p["beats"][0].update(name="Opening", direction="Slower please")
        self.change(title="Another name", aspects=["16:9", "9:16", "1:1"])
        self.assertEqual(self.files()["16-9-v1.mp4"]["state"], "same")

    def test_no_record_is_unknown_never_current(self):
        self.made("16-9-v1.mp4", record=False)
        self.assertEqual(self.files()["16-9-v1.mp4"], {"cut": None, "state": "unknown", "changed": None})

    def test_a_number_used_twice_is_unknown(self):
        self.made("16-9-v1.mp4")
        self.edit()
        self.made("16-9-v1.mp4")
        self.assertEqual(self.files()["16-9-v1.mp4"]["state"], "unknown")

    def test_a_cut_no_longer_in_history_is_older_without_a_list(self):
        self.made("16-9-v1.mp4")
        self.edit()
        os.remove(video_store._folder(self.p["id"]) / "history" / "1.json")
        self.assertEqual(self.files()["16-9-v1.mp4"], {"cut": 1, "state": "older", "changed": None})

    def test_a_workprint_has_its_cut_and_is_no_finished_render(self):
        self.workprint("16-9-w1.mp4")
        self.assertEqual(self.files()["16-9-w1.mp4"]["state"], "current")
        self.assertEqual(video_store.rendered_versions(video_store._folder(self.p["id"]) / "renders"), {}, "only a master counts there")
        self.edit()
        self.made("16-9-v1.mp4")
        self.assertEqual({n: f["state"] for n, f in self.files().items()}, {"16-9-w1.mp4": "older", "16-9-v1.mp4": "current"})

    def test_a_workprints_number_used_again_shows_the_newest(self):
        self.workprint("16-9-w1.mp4")
        self.edit()
        self.workprint("16-9-w1.mp4")
        self.assertEqual(self.files()["16-9-w1.mp4"]["cut"], 2)

    def test_an_export_shows_its_masters_cut(self):
        folder = self.made("16-9-v1.mp4")
        (folder / "16-9-v1.mov").write_bytes(b"mov")
        (folder / "9-16-v4.webm").write_bytes(b"webm")
        old = folder / "16-9-v1.mp4"
        os.utime(old, ns=(old.stat().st_atime_ns, (folder / "16-9-v1.mov").stat().st_mtime_ns - 10))
        got = self.files()
        self.assertEqual(got["16-9-v1.mov"]["cut"], 1)
        self.assertEqual(got["9-16-v4.webm"]["state"], "unknown", "its master is gone")
        os.utime(old, ns=(old.stat().st_atime_ns, (folder / "16-9-v1.mov").stat().st_mtime_ns + 10 ** 9))
        self.assertEqual(self.files()["16-9-v1.mov"]["state"], "unknown", "the master was made after it")

    def test_every_kind_of_change_is_named(self):
        one = {**self.p, "beats": [{"id": i, "kind": "statement", "bars": 1, "text": i, "say": f"Line {i}."} for i in "abc"]}
        def diff(**fields):
            return video_cuts.changes(one, {**one, **fields})
        beats = one["beats"]
        self.assertFalse(video_cuts.differs(diff()))
        self.assertEqual(diff(beats=[beats[0], {**beats[1], "say": "Other words."}, beats[2]])["narration"], [2])
        self.assertEqual(diff(beats=[beats[0], {**beats[1], "say": "Other words.", "text": "x"}, beats[2]])["shots"], [2])
        self.assertEqual(diff(beats=beats[:2])["removed"], 1)
        self.assertEqual(diff(beats=[*beats, {"id": "d", "kind": "end", "bars": 1, "text": "d"}])["added"], [4])
        self.assertTrue(diff(beats=beats[::-1])["order"])
        for name, fields in (("look", {"look": "editorial"}), ("tempo", {"bpm": 90}), ("frame_rate", {"fps": 60}), ("renderer", {"renderer": "blender"}),
                             ("voice", {"narration": {"voice": "am_adam", "captions": True}}), ("captions", {"narration": {"voice": "af_heart", "captions": False}}),
                             ("music", {"music": {"mood": "warm", "volume": .5}})):
            self.assertEqual(diff(**fields)["parts"], [name], name)
        self.assertFalse(video_cuts.differs(diff(bpm=120.0)), "120 and 120.0 are one tempo")
        self.assertEqual(diff(look="No such look!")["parts"], ["look"], "a cut today's rules refuse is compared as it is")

    def test_layers_count_when_they_are_drawn(self):
        clip = {"id": "k1", "kind": "text", "start": 0, "in": 0, "out": 1, "text": "Hello"}
        track = {"id": "t1", "kind": "overlay", "name": "Text", "clips": [clip]}
        def diff(before, after):
            return video_cuts.changes({**self.p, "tracks": before}, {**self.p, "tracks": after})["parts"]
        self.assertEqual(diff([], [track]), ["overlays"])
        self.assertEqual(diff([], [{**track, "hidden": True}]), [])
        self.assertEqual(diff([track], [{**track, "name": "Titles", "locked": True}]), [])

    def test_another_voice_is_one_change_not_every_line(self):
        spoken = lambda key: [{"id": "a", "kind": "title", "bars": 1, "text": "a", "say": "Hello.", "spoken": {"key": key}}]  # noqa: E731
        got = video_cuts.changes({**self.p, "beats": spoken("1" * 24), "narration": {"voice": "af_heart", "captions": True}},
                                 {**self.p, "beats": spoken("2" * 24), "narration": {"voice": "am_adam", "captions": True}})
        self.assertEqual((got["parts"], got["narration"], got["shots"]), (["voice"], [], []))


if __name__ == "__main__":
    unittest.main()
