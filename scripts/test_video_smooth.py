"""Clips at their own rate and size, 60 frames where a film really moves, and one layout again and again (host feature
studio_smooth_film; core/video_smooth.py). Real FFmpeg on made-up pictures; no window, no model, no network.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_video_smooth.py
"""
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import test_video_motion_media as base  # noqa: E402  (its temp data, project and clip helpers)
from core import host_features, video_checks, video_media, video_smooth, video_store, video_tools  # noqa: E402

FFMPEG = base.FFMPEG


def switched(on=True):
    real = host_features.enabled
    return patch.object(host_features, "enabled", side_effect=lambda name: on if name == "studio_smooth_film" else real(name))


def beats(*kinds):
    extra = {"big-number": {"number": "5"}, "list": {"items": ["one", "two"]}, "scene": {"scene": {}}, "stage": {"stage": {}}}
    return [{"id": f"b{i + 1}", "kind": k, "text": f"Words {i}", "bars": 1, **extra.get(k, {})} for i, k in enumerate(kinds)]


class Rules(unittest.TestCase):
    def test_the_rate_a_file_is_kept_at(self):
        line = b"  Stream #0:0[0x1](und): Video: h264 (High), yuv420p, 1920x1080, 3000 kb/s, %s, 15360 tbn\n  Stream #0:1: Audio: aac\n"
        for said, rate in ((b"60 fps, 60 tbr", 60), (b"59.94 fps, 59.94 tbr", 60), (b"23.98 fps, 23.98 tbr", 24), (b"25 fps, 25 tbr", 25),
                           (b"50 fps, 50 tbr", 50), (b"120 fps, 120 tbr", 60), (b"9.5 fps, 60 tbr", 60), (b"1k fps, 1k tbr", 60), (b"10 fps, 10 tbr", 30)):
            self.assertEqual(video_smooth.own_rate(line % said), rate, said)
        self.assertEqual(video_smooth.own_rate(b"nothing about a picture"), 30)

    def test_a_new_film_runs_at_60_only_when_a_camera_moves_and_nobody_chose(self):
        flat, built = beats("title", "statement", "end"), beats("title", "stage", "end")
        self.assertIsNone(video_smooth.film_rate(built, {}), "off")
        with switched():
            self.assertEqual(video_smooth.film_rate(built, {}), 60)
            self.assertIsNone(video_smooth.film_rate(flat, {}))
            for options in ({"fps": 30}, {"renderer": "blender"}, {"chapters": [{}]}):
                self.assertIsNone(video_smooth.film_rate(built, options), options)
            self.assertIsNone(video_smooth.film_rate(None, {}))

    def layouts(self, *kinds):
        return video_smooth.layout_notes({"beats": beats(*kinds)})

    def test_one_layout_in_a_row_whatever_its_kind(self):
        self.assertEqual(self.layouts("title", "split", "split", "big-number", "split", "split", "end"), [])
        said = self.layouts("title", *["split"] * 13, "end")
        self.assertEqual(len(said), 1)
        self.assertIn("Beats b2 to b14 show the same layout 13 times in a row (words beside a picture)", said[0])
        self.assertIn("b1 to b3", self.layouts("title", "statement", "quote", "list", "end")[0], "three kinds, one layout: words alone")
        self.assertEqual(len(self.layouts(*["list"] * 3, *["split"] * 4)), 2)

    def test_a_drawn_scene_is_its_place_and_framing(self):
        def film(*scenes):
            return video_smooth.layout_notes({"beats": [{"id": f"b{i}", "kind": "scene", "scene": s} for i, s in enumerate(scenes)]})
        self.assertEqual(film({"setting": "meadow", "shot": "wide"}, {"setting": "meadow", "shot": "close"}, {"setting": "meadow", "shot": "wide"}), [])
        self.assertEqual(len(film(*[{"setting": "meadow", "shot": "wide"}] * 3)), 1)
        talk = [{"id": f"b{i}", "kind": "story", "story": {"place": "kitchen", "shots": [{"shot": "medium", "on": i % 2}]}} for i in range(6)]
        self.assertEqual(video_smooth.layout_notes({"beats": talk}), [], "two people talking in turn are two framings")

    def test_the_note_comes_with_the_checks_only_when_on(self):
        p = base.make(beats=beats("split", "split", "split", "end"))
        self.assertFalse(any("same layout" in n for n in video_checks.check(p)))
        with switched():
            self.assertTrue(any("same layout" in n for n in video_checks.check(p)))


@unittest.skipUnless(FFMPEG, "FFmpeg is not installed")
class Clips(unittest.TestCase):
    def setUp(self):
        self.p = base.make()
        self.folder = Path(base.tempfile.mkdtemp(prefix="smooth-"))

    def clip(self, picture, seconds=1, rate=60, name="clip.mp4"):
        out = self.folder / name
        subprocess.run([FFMPEG, "-v", "error", "-y", "-f", "lavfi", "-i", picture, "-t", str(seconds), "-r", str(rate), "-c:v", "libx264", "-qp", "0",
                        "-pix_fmt", "yuv420p", str(out)], check=True, capture_output=True)
        return out.read_bytes()

    def add(self, raw, on=True):
        with switched(on):
            return video_media.add_video(self.p["id"], raw, "mp4", "Recording")

    def test_off_it_is_as_before(self):
        made = self.add(self.clip("testsrc2=size=1920x1080:rate=60"), on=False)
        self.assertEqual((made["frames"], made["width"], made["height"], made["seconds"]), (30, 1280, 720, 1))
        self.assertNotIn("fps", made)
        self.assertNotIn("moves", made)

    def test_its_own_rate_and_size(self):
        made = self.add(self.clip("testsrc2=size=1920x1080:rate=60"))
        self.assertEqual((made["frames"], made["width"], made["height"], made["seconds"], made["fps"]), (60, 1920, 1080, 1, 60))
        self.assertGreater(made["moves"], 50)
        saved = self.lay(made)
        self.assertEqual(video_media.player_media(saved)[made["media"][6:]], {"frames": 60, "width": 1920, "height": 1080, "fps": 60})
        slow = self.add(self.clip("testsrc2=size=640x360:rate=24", seconds=2, rate=24, name="slow.mp4"))
        self.assertEqual((slow["frames"], slow["width"], slow["seconds"], slow["fps"]), (48, 640, 2, 24), "a small file is not made larger")

    def test_a_large_one_is_at_most_1920(self):
        made = self.add(self.clip("testsrc2=size=2560x1440:rate=30", rate=30))
        self.assertEqual((made["width"], made["height"]), (1920, 1080))

    def test_one_that_would_not_fit_is_kept_as_before(self):
        raw = self.clip("testsrc2=size=1920x1080:rate=60")
        with patch.object(video_smooth, "ROOM", 3 * 1024 * 1024):
            made = self.add(raw)
        self.assertEqual((made["frames"], made["width"], made["seconds"]), (30, 1280, 1))
        self.assertNotIn("fps", made)
        folder = video_store._folder(self.p["id"]) / made["media"]
        self.assertEqual(len(list(folder.glob("*.jpg"))), 30, "nothing of the first try stays")
        with patch.object(video_media, "MAX_BYTES", 1000), patch.object(video_smooth, "ROOM", 1000), self.assertRaisesRegex(ValueError, "more than 1 GB"):
            self.add(self.clip("testsrc2=size=1920x1080:rate=60", seconds=.5, name="b.mp4"))

    def test_what_fitted_before_always_fits(self):
        """AR99: eight clips that fit the old way fit with the feature on, however large the first ones became."""
        raws = [self.clip(f"testsrc2=size=1920x1080:rate=60,hue=h={n * 40}", seconds=.5, name=f"{n}.mp4") for n in range(8)]
        plain = [self.add(raw, on=False)["bytes"] for raw in raws]
        self.p = base.make()
        with patch.object(video_media, "MAX_BYTES", sum(plain) + 1000):
            made = [self.add(raw) for raw in raws]
        self.assertEqual(len(made), 8)
        self.assertGreater(sum(m["bytes"] for m in made), sum(plain) * 1.5, "and the sharper ones are kept while there is room")
        self.p = base.make()
        with patch.object(video_media, "MAX_BYTES", sum(plain) + 1000), patch.object(video_smooth, "ROOM", 9 * plain[0]):
            made = [self.add(raw) for raw in raws]
        kept = ["fps" in m for m in made]
        self.assertIn(True, kept)
        self.assertIn(False, kept, "past their own room the old way is used")
        with patch.object(video_media, "MAX_BYTES", sum(plain) + 1000), patch.object(video_smooth, "ROOM", 0):
            self.p = base.make()
            self.assertEqual([self.add(raw)["bytes"] for raw in raws], plain, "with no room for sharper ones it is exactly as before")

    def test_a_first_try_that_fails_falls_back(self):
        """AR102: a full disk or the time limit refuses the sharper copy, never the file."""
        real = video_media._decode
        for error in (OSError(28, "No space left on device"), subprocess.TimeoutExpired("ffmpeg", 600), ValueError("video: this video file could not be read.")):
            def decode(exe, source, demuxer, frames, rate, side, *more, error=error, **kw):
                if side == video_smooth.LONG_SIDE and not more and not kw.get("every"):
                    (frames / "000000.jpg").write_bytes(b"half")
                    raise error
                return real(exe, source, demuxer, frames, rate, side, *more, **kw)
            self.p = base.make()
            with patch.object(video_media, "_decode", side_effect=decode):
                made = self.add(self.clip("testsrc2=size=1920x1080:rate=60", seconds=.5))
            self.assertEqual((made["width"], made["frames"]), (1280, 15), error)
            self.assertNotIn("fps", made)

    def test_the_size_is_known_before_it_is_written(self):
        """AR102: no more than a few pictures of a file that would not fit are ever written at the larger size."""
        real, sides = video_media._decode, []
        def decode(exe, source, demuxer, frames, rate, side, **kw):  # noqa: E306
            made = real(exe, source, demuxer, frames, rate, side, **kw)
            sides.append((side, len(made)))
            return made
        with patch.object(video_media, "_decode", side_effect=decode), patch.object(video_smooth, "ROOM", 1000):
            made = self.add(self.clip("testsrc2=size=1920x1080:rate=60", seconds=2))
        self.assertNotIn("fps", made)
        self.assertLessEqual(sum(n for side, n in sides if side == video_smooth.LONG_SIDE), 3)
        with patch.object(video_media, "_decode", side_effect=decode), patch.object(video_media.shutil, "disk_usage", return_value=type("U", (), {"free": 10 ** 6})()):
            self.p = base.make()
            self.assertNotIn("fps", self.add(self.clip("testsrc2=size=1920x1080:rate=60", seconds=2)), "nor on a disk with little room")

    def test_60_a_second_that_hardly_moves_asks_for_nothing(self):
        still = self.add(self.clip("color=red:size=640x360:rate=60"))
        self.assertEqual((still["fps"], still["moves"]), (60, 1))
        doubled = self.add(self.clip("testsrc2=size=640x360:rate=30", name="doubled.mp4"))
        self.assertEqual(doubled["frames"], 60)
        self.assertLessEqual(doubled["moves"], 31, "a 30-frame film saved at 60")
        with switched():
            for made in (still, doubled):
                self.assertFalse(video_smooth.needs_sixty({"fps": 30}, made))

    def lay(self, made):
        clip = {"id": "v1", "kind": "video", "start": 0, "in": 0, "out": .5, "video": made["media"]}
        return video_store.save(self.p["id"], dict(video_store.get(self.p["id"]), tracks=[base.overlay(clip)]))

    def test_the_checks_name_a_clip_that_is_faster_than_the_film(self):
        saved = self.lay(self.add(self.clip("testsrc2=size=640x360:rate=60")))
        self.assertEqual(video_smooth.notes(saved), [], "off")
        with switched():
            self.assertEqual(video_smooth.notes(saved), ["Recording moves faster than this film's 30 frames a second can show; "
                                                           "set the film to 60 to show it, at about twice the render time."])
            self.assertEqual(video_smooth.notes({**saved, "fps": 60}), [])
            self.assertIn("every finished chapter is rendered again", video_smooth.notes({**saved, "chapters": [{"title": "One", "start": "hook"}]})[0])
            self.assertIn("Blender", video_smooth.notes({**saved, "renderer": "blender"})[0])

    def test_a_clip_from_the_chat_says_so_and_leaves_the_rate(self):
        """AR100: nothing records whether the person chose 30, and 60 renders every chapter again, so it is said, not done."""
        import threading
        path = self.folder / "clip.mp4"
        self.clip("testsrc2=size=640x360:rate=60")
        lay = lambda: video_tools._lay_clip(self.p["id"], {"path": path, "name": "clip.mp4"}, 0, None, True, False, threading.Event())  # noqa: E731
        with switched(False):
            self.assertNotIn("60 frames", lay())
        self.assertEqual(video_store.get(self.p["id"])["fps"], 30)
        self.p = base.make()
        with switched():
            said = lay()
        self.assertIn("moves faster than the film's 30 frames a second", said)
        self.assertIn("unless the person chose 30", said)
        self.assertEqual(video_store.get(self.p["id"])["fps"], 30)


if __name__ == "__main__":
    unittest.main()
