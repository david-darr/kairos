"""Studio narration in the eight Kairos voices (host feature `video_kairos_voices`; core/narrator_voices.py).

The voice engine is a stand-in that makes a tone (no model file, no download). With KAIROS_POCKET_FILES set to a folder that
holds the real files, one test narrates a two-line video in Eve.
"""
import os
import shutil
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.test_data_support import TestDataDirectory

DATA = TestDataDirectory(prefix="narrator-voices-")
os.environ["JARVIS_DATA_DIR"] = DATA.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(DATA.name, "vault"))

import numpy as np
from core import (character_store, ffmpeg_tools, host_features, kokoro_voice, narrator_voices, pocket_voice, speech_optional,
                  style_pack_store, video_narration, video_store)

REAL = os.environ.get("KAIROS_POCKET_FILES")
LINES = ["Clouds are heavy.", "They hold a lot of water, and they float."]


class Tone:
    """The engine's stream(): a tenth of a second of tone a word, after some silence the way the model starts."""
    said: list = []

    def __init__(self, *paths):
        pass

    def stream(self, text, voice, stopped=lambda: False):
        Tone.said.append((text, voice))
        yield np.zeros(4800, dtype=np.float32)
        t = np.arange(2400 * len(text.split())) / 24000
        yield (np.sin(2 * np.pi * 220 * t) * .3).astype(np.float32)


class Base(unittest.TestCase):
    on = ("video_kairos_voices", "pocket_voice")

    def setUp(self):
        self.files = Path(DATA.name, "voices-" + self._testMethodName)
        self.files.mkdir()
        self.flags = set(self.on)
        for p in (patch.object(speech_optional, "OPTIONAL_DIR", str(self.files)), patch.object(pocket_voice, "ENGINE_FACTORY", Tone),
                  patch.object(host_features, "enabled", lambda name: name in self.flags)):
            p.start()
            self.addCleanup(p.stop)
        Tone.said = []
        pocket_voice.reset()
        self.addCleanup(pocket_voice.reset)

    def install(self):
        for spec in speech_optional.entry("pocket")["files"]:
            (self.files / spec["file"]).write_bytes(b"x")

    def video(self, voice="eve", **narration):
        return video_store.create("Clouds", look="sport", owner="david", narration={"voice": voice, **narration},
                                  beats=[{"id": f"b{i}", "kind": "statement", "text": "Clouds", "say": say} for i, say in enumerate(LINES)])


class Narration(Base):
    def test_a_video_is_narrated_in_a_kairos_voice(self):
        self.install()
        with patch.object(kokoro_voice, "synthesize", side_effect=AssertionError("Kokoro must not speak")):
            saved = video_narration.prepare(self.video()["id"])
        self.assertEqual({voice for _, voice in Tone.said}, {"eve"})
        self.assertEqual(video_narration.missing(saved), [])
        first = saved["beats"][0]["spoken"]
        self.assertAlmostEqual(first["seconds"], .3, delta=.06, msg="three words; the silence before them is trimmed")
        voice, report = video_narration.track(saved)
        self.assertEqual(report["lines"], 2)
        self.assertGreater(float(np.abs(voice).max()), .1)
        said = len(Tone.said)
        video_narration.prepare(saved["id"])
        self.assertEqual(len(Tone.said), said, "a line already spoken is reused")

    def test_a_voice_change_speaks_again_and_two_engines_never_share_a_line(self):
        self.assertNotEqual(video_store.speech_key("eve", LINES[0]), video_store.speech_key("anna", LINES[0]))
        import hashlib
        self.assertEqual(video_store.speech_key("af_heart", "Hello."), hashlib.sha256(b"kokoro|af_heart|Hello.").hexdigest()[:16],
                         "Kokoro's lines keep the key they had")

    @unittest.skipUnless(ffmpeg_tools.find(), "FFmpeg is not here")
    def test_a_speed_shortens_the_line(self):
        self.install()
        plain = narrator_voices.synthesize("One two three four five six seven eight nine ten", "eve")
        fast = narrator_voices.synthesize("One two three four five six seven eight nine ten", "eve", 1.25)
        self.assertAlmostEqual(len(fast) / len(plain), .8, delta=.06)

    def test_a_computer_too_slow_for_a_call_can_still_narrate(self):
        self.install()
        with patch.object(pocket_voice, "too_slow", return_value=True):
            self.assertFalse(pocket_voice.ready()[0])
            self.assertTrue(narrator_voices.ready()[0])
            video_narration.prepare(self.video()["id"])
        self.assertTrue(Tone.said)

    def test_it_says_why_when_it_cannot(self):
        project = self.video()
        with self.assertRaisesRegex(video_narration.NarrationUnavailable, "not downloaded"):
            video_narration.prepare(project["id"])
        self.install()
        for off in self.on:
            self.flags = set(self.on) - {off}
            with self.assertRaisesRegex(video_narration.NarrationUnavailable, "switched off"):
                video_narration.prepare(project["id"])
        self.assertEqual(Tone.said, [])
        self.assertEqual(video_store.get(project["id"])["narration"]["voice"], "eve", "the video keeps its voice")

    def test_an_engine_failure_is_said_in_words(self):
        self.install()
        with patch.object(Tone, "stream", side_effect=RuntimeError("boom")), self.assertRaisesRegex(pocket_voice.PocketUnavailable, "could not speak"):
            narrator_voices.synthesize("Hello.", "eve")


class Choosing(Base):
    def test_every_place_that_holds_a_voice_takes_a_kairos_one_and_refuses_an_unknown_name(self):
        from services.content_studio import StudioError, studio
        self.assertEqual(character_store._voice({"id": "javert"})["id"], "javert")
        with self.assertRaisesRegex(ValueError, "eve, azelma"):
            character_store._voice({"id": "zorba"})
        with self.assertRaisesRegex(ValueError, "eve, azelma"):
            self.video("zorba")
        niche = studio.create_niche("Clouds")
        channel = studio.create_channel(niche["id"], "youtube", "@clouds")
        self.assertEqual(studio.edit_channel(channel["id"], voice="anna")["voice"], "anna")
        with self.assertRaises(StudioError):
            studio.edit_channel(channel["id"], voice="zorba")

    def test_nothing_is_offered_while_off(self):
        self.install()
        self.flags = set()
        self.assertEqual((narrator_voices.note(), narrator_voices.catalog()["kairos"]), ("", []))
        self.assertNotIn("eve", narrator_voices.expected())
        self.flags = set(self.on)
        self.assertIn("eve, azelma", narrator_voices.note())
        self.assertEqual(len(narrator_voices.catalog()["kairos"]), 8)


@unittest.skipUnless(REAL, "KAIROS_POCKET_FILES is not set")
class RealModel(Base):
    def test_eve_narrates(self):
        pocket_voice.ENGINE_FACTORY = None
        for spec in speech_optional.entry("pocket")["files"]:
            shutil.copy(os.path.join(REAL, spec["file"]), self.files)
        saved = video_narration.prepare(self.video()["id"])
        voice, report = video_narration.track(saved)
        print("\nspoken:", [b["spoken"]["seconds"] for b in saved["beats"]], report)
        self.assertEqual((report["lines"], report["clipped_samples"]), (2, 0))
        self.assertGreater(report["peak"], .05)
        if os.environ.get("KAIROS_POCKET_OUT"):
            shutil.copy(video_narration.clip_path(saved["id"], saved["beats"][1]["spoken"]["key"]), os.environ["KAIROS_POCKET_OUT"])


if __name__ == "__main__":
    unittest.main()
