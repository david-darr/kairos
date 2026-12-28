"""Studio render builder: the acceptance film's offline harness (core/studio_acceptance.py). 900 frames at 30 fps,
half-open ranges, the music's source-in at sample 4,632,000, the fade at frame 780 for four seconds, no black tail. The
real render and the listening need a live run and are listed as such, never passed. No network, no model, no render."""
import copy
import os
import sys
import unittest
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.test_data_support import TestDataDirectory
fixture = TestDataDirectory(prefix="studio-acceptance-")
os.environ["JARVIS_DATA_DIR"] = fixture.name

import numpy as np
from core import settings, studio_acceptance as acc, video_audio, video_clock, video_store
from scripts.studio_render_support import RATE, put_wav
from scripts.feature_isolation import start_off
start_off("studio_audio_edit")  # on for everyone; each test here switches on what it checks


def stored(source_seconds=130, silent_before=0, **flags):
    """The fixture saved as a real project with its music in the video's own assets."""
    settings.update_settings(host_features=flags)
    base = acc.fixture()
    made = video_store.create(**{k: v for k, v in base.items() if k not in ("id", "tracks")}, owner="alice", chat_key_="chat-alice")
    audio = put_wav(made["id"], source_seconds, .5, "music", silent_before)
    project = video_store.get(made["id"])
    project["tracks"] = acc.fixture(audio)["tracks"]
    return video_store.save(made["id"], project)


class Harness(unittest.TestCase):
    def tearDown(self):
        settings.update_settings(host_features={})

    def test_the_fixture_is_900_frames_at_30_fps_in_the_plans_ranges(self):
        p = acc.fixture()
        self.assertEqual((video_store.frame_count(p), video_store.fps(p), video_store.duration(p)), (900, 30, 30.0))
        clock = video_clock.clock(p)
        self.assertEqual([(b["id"], b["first_frame"], b["end_frame"]) for b in clock["beats"]],
                         [("macro", 0, 120), ("desktop", 120, 240), ("typing", 240, 360), ("chat", 360, 480),
                          ("kip-call", 480, 600), ("crowd", 600, 780), ("lockup", 780, 900)])
        self.assertEqual([(i, a, z) for i, a, z, _ in acc.TIME_TABLE], [(b["id"], b["first_frame"], b["end_frame"]) for b in clock["beats"]])

    def test_every_offline_check_passes_on_the_saved_fixture(self):
        p = stored(studio_audio_edit=True)
        checks = acc.offline_checks(p)
        self.assertEqual([c["id"] for c in checks], ["frames", "ranges", "half_open_joins", "source_in", "source_long_enough", "fade",
                                                       "fade_follows_the_logo", "hold_title", "no_black_tail", "camera_joins"])
        self.assertEqual([c["detail"] for c in checks if not c["ok"]], [])
        by = {c["id"]: c["detail"] for c in checks}
        self.assertIn("4,632,000", by["source_in"])
        self.assertIn("frame 780", by["fade"])
        self.assertIn("lasts 4", by["fade"])
        report = acc.report(p)
        self.assertTrue(report["offline_ok"])
        self.assertFalse(report["accepted"], "an offline pass is never the acceptance")
        self.assertEqual(len(report["needs_a_live_run"]), 5)
        self.assertTrue(any("Listening" in x for x in report["needs_a_live_run"]))
        self.assertIn("needs a live run", report["note"])

    def test_the_fixture_is_valid_with_the_audio_edit_off_too(self):
        p = stored()
        self.assertEqual(p["tracks"][0]["clips"][0]["fade_out"], 4.0)
        checks = {c["id"]: c["ok"] for c in acc.offline_checks(p)}
        self.assertTrue(all(checks.values()), checks)
        self.assertEqual(p["tracks"][0]["clips"][0]["in"], 96.5)

    def test_a_start_at_96_5_seconds_reads_from_sample_4632000_in_the_real_mixer(self):
        # silence for the first 4,631,999 samples of the sound, then a level: the mix must start on the level
        p = stored(silent_before=4_632_000)
        mix = video_audio._sounds(p, np.zeros((acc.FRAMES * RATE // acc.FPS, 2), dtype=np.float32))
        self.assertEqual(len(mix), 1_440_000)
        self.assertAlmostEqual(float(mix[0, 0]), .4, places=3, msg="the first output sample is source sample 4,632,000")
        shifted = stored(silent_before=4_632_001)
        mix = video_audio._sounds(shifted, np.zeros((1_440_000, 2), dtype=np.float32))
        self.assertEqual(float(mix[0, 0]), 0.0, "one sample later in the source is heard as one sample of silence")

    def test_the_fade_begins_at_frame_780_lasts_four_seconds_and_the_music_runs_to_the_last_frame(self):
        p = stored()
        mix = video_audio._sounds(p, np.zeros((1_440_000, 2), dtype=np.float32))
        level = lambda t: float(mix[int(round(t * RATE)), 0])     # noqa: E731
        self.assertAlmostEqual(level(25.99), .4, places=3)
        self.assertAlmostEqual(level(26.0), .4, places=3, msg="full level at frame 780")
        self.assertAlmostEqual(level(28.0), .2, places=3, msg="half way through the four seconds")
        self.assertLess(level(29.99), .0011)
        self.assertGreater(float(np.abs(mix[-RATE // 10:]).max()) + 1, 1)
        self.assertEqual(round(26.0 * acc.FPS), acc.FADE_FRAME)
        self.assertEqual(acc.fade_gain(p["tracks"][0]["clips"][0], 28.0), .5)
        # written as the film's soundtrack the file is exactly 30 s of 48 kHz stereo
        target = Path(fixture.name) / "acceptance.wav"
        video_audio.write_wav(target, p)
        with wave.open(str(target), "rb") as w:
            self.assertEqual((w.getframerate(), w.getnchannels(), w.getnframes()), (48000, 2, 1_440_000))

    def test_each_departure_from_the_plan_fails_its_own_check(self):
        base = stored(studio_audio_edit=True)

        def broken(change):
            p = copy.deepcopy(base)
            change(p)
            return {c["id"]: c["ok"] for c in acc.offline_checks(p)}

        def move_crowd(p): p["beats"][5]["bars"] = 4
        result = broken(move_crowd)
        self.assertFalse(result["frames"])
        self.assertFalse(result["ranges"])
        self.assertTrue(result["half_open_joins"] is False)
        result = broken(lambda p: p["tracks"][0]["clips"][0].update({"in": 96.0, "out": 126.0}))
        self.assertFalse(result["source_in"])
        result = broken(lambda p: p["tracks"][0]["clips"][0].update({"fade_out": 3.0}))
        self.assertFalse(result["fade"])
        result = broken(lambda p: p["tracks"][0]["clips"][0].update({"out": 120.0}))
        self.assertFalse(result["no_black_tail"], "the music ends before the last frame")
        self.assertFalse(result["fade"])
        result = broken(lambda p: p["beats"][-1].update({"kind": "statement"}))
        self.assertFalse(result["no_black_tail"])
        result = broken(lambda p: p["beats"][2].update({"hold_title": 4}))
        self.assertFalse(result["hold_title"])
        result = broken(lambda p: p.update(fps=60))
        self.assertFalse(result["frames"])
        self.assertFalse(acc.offline_checks(base, source_seconds=100.0)[4]["ok"], "a sound that is too short is said")
        result = broken(lambda p: p["tracks"][0]["clips"][0].update({"link": {"to": "lockup", "edge": "end", "fade": "out"}}))
        self.assertFalse(result["fade_follows_the_logo"])


if __name__ == "__main__":
    unittest.main()
