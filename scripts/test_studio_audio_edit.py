"""Studio render builder, audio as a first-class edit (core/studio_audio_edit.py, host feature studio_audio_edit):
solo, a fade linked to a beat that moves with it, snapping to a narrated word, the short-sound prompt, splitting a sound
clip, the exact source sample. No network, no model, no render."""
import copy
import os
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.test_data_support import TestDataDirectory
fixture = TestDataDirectory(prefix="studio-audio-edit-")
os.environ["JARVIS_DATA_DIR"] = fixture.name

import numpy as np
from fastapi import FastAPI
from fastapi.testclient import TestClient
from core import host_features, settings, studio_audio_edit as ae, video_audio, video_store, video_tools, video_tracks
from core.middleware import require_user
from routes import video_routes
from scripts.studio_render_support import RATE, put_wav
from scripts.feature_isolation import start_off
start_off("studio_audio_edit")  # on for everyone; each test here switches on what it checks


def flags(**on):
    settings.update_settings(host_features=on)


def make(**changes):
    p = {"title": "Audio", "look": "sport", "bpm": 120, "fps": 30, "aspects": ["16:9"],
         "beats": [{"id": "hook", "kind": "title", "bars": 2, "text": "Start here"},
                   {"id": "mid", "kind": "statement", "bars": 2, "text": "The middle"},
                   {"id": "logo", "kind": "end", "bars": 2, "text": "Try it now"}],
         "music": {"mood": "calm", "volume": 0}, **changes}
    return video_store.create(**p, owner="alice", chat_key_="chat-alice")


def sound(audio, **extra):
    return {"id": "s1", "kind": "sound", "start": 0, "in": 0, "out": 12, "volume": 1, "fade_in": 0, "fade_out": 0, "audio": audio, **extra}


def with_clips(video, *clips):
    p = video_store.get(video["id"])
    p["tracks"] = [{"id": "a1", "kind": "audio", "name": "Sound", "clips": list(clips)}]
    return video_store.save(video["id"], p)


class AudioEdit(unittest.TestCase):
    def tearDown(self):
        flags()

    def test_off_nothing_new_can_be_set_and_stored_fields_never_act(self):
        flags()
        v = make()
        a = put_wav(v["id"], 12)
        p = with_clips(v, sound(a))
        with self.assertRaises(ValueError) as caught:
            video_tools.edit(p, [{"op": "clip_set", "id": "s1", "field": "solo", "value": True}])
        self.assertIn("not available", str(caught.exception))
        # a project saved with the feature on still opens and saves with it off; the link does not move the fade
        flags(studio_audio_edit=True)
        p = with_clips(v, sound(a, link={"to": "logo", "edge": "start", "fade": "out"}, solo=True))
        self.assertEqual(p["tracks"][0]["clips"][0]["fade_out"], 4)
        flags()
        p = video_store.get(v["id"])
        p["beats"][1]["bars"] = 3
        p = video_store.save(v["id"], p)
        clip = p["tracks"][0]["clips"][0]
        self.assertEqual((clip["fade_out"], clip["solo"], clip["link"]["to"]), (4, True, "logo"), "kept, and not acting")
        self.assertFalse(ae.has_solo(p))

    def test_a_fade_linked_to_a_beat_moves_when_the_beat_moves(self):
        flags(studio_audio_edit=True)
        v = make()
        p = with_clips(v, sound(put_wav(v["id"], 20), link={"to": "logo", "edge": "start", "fade": "out"}))
        self.assertEqual(p["tracks"][0]["clips"][0]["fade_out"], 4, "the logo starts at 8 s of a 12 s clip")
        p["beats"][1]["bars"] = 3                                  # the middle grows by two seconds: the logo starts at 10 s
        p["tracks"][0]["clips"][0]["out"] = 14
        p = video_store.save(v["id"], p)
        self.assertEqual(video_store.duration(p), 14)
        self.assertEqual(p["tracks"][0]["clips"][0]["fade_out"], 4, "the clip grew with the film; the logo is 4 s from its end")
        p["beats"][0]["bars"] = 1                                  # the hook loses two seconds: the logo starts at 8 s again
        p["tracks"][0]["clips"][0]["out"] = 12
        p = video_store.save(v["id"], p)
        self.assertEqual(p["tracks"][0]["clips"][0]["fade_out"], 4)
        p["beats"][1]["bars"] = 1                                  # now it starts at 4 s of a 12 s clip: the fade lengthens
        p = video_store.save(v["id"], p)
        self.assertEqual(p["tracks"][0]["clips"][0]["fade_out"], 8)
        self.assertEqual(ae.view(p)[0]["fade_out_starts"], 4.0)

    def test_a_link_to_a_beat_that_is_gone_keeps_the_fade_and_says_so(self):
        flags(studio_audio_edit=True)
        v = make()
        p = with_clips(v, sound(put_wav(v["id"], 12), fade_out=2.5, link={"to": "gone", "edge": "start", "fade": "out"}))
        self.assertEqual(p["tracks"][0]["clips"][0]["fade_out"], 2.5)
        self.assertTrue(ae.view(p)[0]["link_broken"])
        self.assertIn("gone", ae.relink(copy.deepcopy(p))[0])

    def test_link_shapes_are_checked(self):
        flags(studio_audio_edit=True)
        v = make()
        a = put_wav(v["id"], 12)
        for bad in ({"to": "logo"}, {"to": "logo", "edge": "middle", "fade": "out"}, {"to": "logo", "edge": "start", "fade": "up"},
                    {"to": "logo", "edge": "start", "fade": "out", "offset": 999}, {"to": "x y", "edge": "start", "fade": "out"}):
            with self.assertRaises(ValueError, msg=str(bad)):
                with_clips(v, sound(a, link=bad))
        with self.assertRaises(ValueError):
            with_clips(v, sound(a, solo="yes"))

    def test_splitting_a_sound_keeps_the_source_position_and_the_outer_fades(self):
        flags(studio_audio_edit=True)
        v = make()
        clip = sound(put_wav(v["id"], 12), **{"in": 2.5, "out": 12, "fade_in": 1, "fade_out": 3, "link": {"to": "logo", "edge": "start", "fade": "out"}})
        clip["start"] = 0
        clip["out"] = 12
        p = with_clips(v, {**clip, "out": 11.5})
        first = p["tracks"][0]["clips"][0]
        second = video_tracks.split(first, 5, "s1-b")
        self.assertEqual((first["in"], first["out"], first["fade_in"], first["fade_out"]), (2.5, 7.5, 1, 0))
        self.assertEqual((second["in"], second["out"], second["fade_in"], second["start"]), (7.5, 11.5, 0, 5))
        self.assertEqual(second["fade_out"], 1, "the closing fade (linked to the logo at 8 s of a 9 s clip) belongs to the second part")
        self.assertNotIn("link", first)
        self.assertIn("link", second, "the fade linked to the logo stays with the part that has that fade")
        self.assertEqual(ae.sample_of(first["in"]) + (second["start"] - first["start"]) * RATE, ae.sample_of(second["in"]),
                         "the second part picks up exactly where the first stopped")

    def test_a_start_at_96_5_seconds_is_sample_4632000(self):
        self.assertEqual(ae.sample_of(96.5), 4_632_000)
        self.assertEqual(ae.sample_of(0), 0)
        self.assertEqual(ae.sample_of(96.5 + 1 / RATE), 4_632_001)

    def test_snap_to_a_narrated_word_or_a_cut(self):
        flags(studio_audio_edit=True)
        v = make()
        p = video_store.get(v["id"])
        p["beats"][1]["say"] = "Make an ad today"
        p["beats"][1]["spoken"] = {"words": [[.3, .6], [.7, 1.0], [1.1, 1.3], [1.5, 2.0]], "parts": [[0, 2.0, "Make an ad today"]]}
        points = ae.snap_points(p)
        self.assertEqual([x["t"] for x in points if x["kind"] == "cut"], [0, 4, 8])
        near = ae.snap(p, 4.72)
        self.assertEqual((near["snapped"], near["t"], near["to"]["kind"], near["to"]["word"], near["to"]["edge"]), (True, 4.7, "word", 1, "start"))
        self.assertEqual(ae.snap(p, 4.08)["to"]["kind"], "cut", "a cut is near enough")
        self.assertFalse(ae.snap(p, 6.5)["snapped"], "nothing within a quarter second: unchanged")
        self.assertEqual(ae.snap(p, 6.5)["t"], 6.5)
        self.assertEqual(ae.snap(p, 4.31, kinds=("cut",))["snapped"], False)
        self.assertEqual(ae.snap(p, 4.32, kinds=("word",))["to"]["t"], 4.3)
        self.assertEqual(ae.snap(p, 4.3, tolerance=0)["to"]["t"], 4.3)

    def test_a_short_sound_asks_and_never_repeats_by_accident(self):
        flags(studio_audio_edit=True)
        v = make()
        a = put_wav(v["id"], 5)
        p = with_clips(v, sound(a, out=5))
        state = ae.short_source(p, p["tracks"][0]["clips"][0], 5)
        self.assertTrue(state["short"])
        self.assertEqual((state["need"], state["have"], state["short_by"], state["default"]), (12, 5, 7, None), "no default answer")
        self.assertEqual([o["choice"] for o in state["options"]], ["replace", "shorten", "silence", "loop"])
        self.assertIn("nothing repeats unless you choose loop", state["message"])
        # shorten: the sound ends at its own end with a short fade
        out = video_tools.edit(p, ae.resolve_short(p, "s1", "shorten", source_seconds=5))
        clip = out["tracks"][0]["clips"][0]
        self.assertEqual((clip["out"], clip["fade_out"]), (5, 1.5))
        # silence: it ends and the quiet is marked as chosen
        out = video_tools.edit(p, ae.resolve_short(p, "s1", "silence", source_seconds=5))
        self.assertEqual(out["tracks"][0]["clips"][0]["tail"], "silence")
        # loop: explicit repeats, each marked, covering the film exactly
        out = video_tools.edit(p, ae.resolve_short(p, "s1", "loop", source_seconds=5))
        clips = out["tracks"][0]["clips"]
        self.assertEqual([c["id"] for c in clips], ["s1", "s1-loop2", "s1-loop3"])
        self.assertEqual([c.get("loop_of") for c in clips], [None, "s1", "s1"])
        self.assertEqual((clips[1]["start"], clips[2]["start"], clips[2]["out"]), (5, 10, 2), "the last play stops at the film's end")
        video_store.validate(out)
        self.assertEqual(ae.repeats(out), [], "a chosen loop is not an accident")
        # replace needs a sound that is long enough
        longer = put_wav(v["id"], 12.5, label="long")
        with self.assertRaises(ValueError):
            ae.resolve_short(p, "s1", "replace", source_seconds=5, replacement=longer, replacement_seconds=8)
        with self.assertRaises(ValueError):
            ae.resolve_short(p, "s1", "replace", source_seconds=5)
        out = video_tools.edit(p, ae.resolve_short(p, "s1", "replace", source_seconds=5, replacement=longer, replacement_seconds=12.5))
        self.assertEqual((out["tracks"][0]["clips"][0]["audio"], out["tracks"][0]["clips"][0]["out"]), (longer, 12))
        with self.assertRaises(ValueError):
            ae.resolve_short(p, "s1", "bounce", source_seconds=5)
        # a covering sound has nothing to answer
        full = with_clips(v, sound(put_wav(v["id"], 12, label="full")))
        self.assertFalse(ae.short_source(full, full["tracks"][0]["clips"][0], 12)["short"])
        with self.assertRaises(ValueError):
            ae.resolve_short(full, "s1", "loop", source_seconds=12)

    def test_the_same_part_twice_by_accident_is_named(self):
        flags(studio_audio_edit=True)
        v = make()
        a = put_wav(v["id"], 12)
        p = video_store.get(v["id"])
        p["tracks"] = [{"id": "a1", "kind": "audio", "name": "One", "clips": [sound(a, id="s1", out=6)]},
                       {"id": "a2", "kind": "audio", "name": "Two", "clips": [sound(a, id="s2", out=6, start=6)]}]
        p = video_store.save(v["id"], p)
        self.assertEqual(len(ae.repeats(p)), 1)
        self.assertIn("choose loop", ae.repeats(p)[0])

    def test_solo_plays_only_the_soloed_clips_and_only_in_the_preview(self):
        flags(studio_audio_edit=True)
        v = make()
        loud, quiet = put_wav(v["id"], 12, amplitude=.8, label="loud"), put_wav(v["id"], 12, amplitude=.2, label="quiet")
        p = video_store.get(v["id"])
        p["tracks"] = [{"id": "a1", "kind": "audio", "name": "One", "clips": [sound(loud, id="s1", volume=1)]},
                       {"id": "a2", "kind": "audio", "name": "Two", "clips": [sound(quiet, id="s2", volume=1, solo=True)]}]
        p = video_store.save(v["id"], p)
        self.assertTrue(ae.has_solo(p))
        mid = RATE * 3
        render = video_audio.synthesize(p)
        preview = video_audio.synthesize(p, solo=True)
        self.assertAlmostEqual(float(preview[mid, 0]), .2 * 32767 / 32768, places=2, msg="only the soloed clip")
        self.assertGreater(float(render[mid, 0]), .2 + .5 * .8, "the final render mixes every clip: a solo never ships")
        self.assertEqual([c["id"] for c in ae.audible(p, solo=True)], ["s2"])
        self.assertEqual([c["id"] for c in ae.audible(p)], ["s1", "s2"])
        flags()
        self.assertFalse(ae.has_solo(video_store.get(v["id"])))
        self.assertEqual(len(video_audio.synthesize(video_store.get(v["id"]), solo=True)), len(render))
        self.assertGreater(float(video_audio.synthesize(video_store.get(v["id"]), solo=True)[mid, 0]), .5, "off: solo does nothing")


class AudioEditRoutes(unittest.TestCase):
    def setUp(self):
        app = FastAPI()
        app.include_router(video_routes.router)
        app.dependency_overrides[require_user] = lambda: "alice"
        self.client = TestClient(app)

    def tearDown(self):
        flags()

    def test_off_404_on_reads_and_answers_a_short_sound(self):
        flags()
        v = make()
        self.assertEqual(self.client.get(f"/api/videos/{v['id']}/audio-edit").status_code, 404)
        flags(studio_audio_edit=True)
        a = put_wav(v["id"], 5)
        with_clips(v, sound(a, out=5))
        read = self.client.get(f"/api/videos/{v['id']}/audio-edit", params={"clip": "s1", "snap": 4.1}).json()
        self.assertTrue(read["short"]["short"])
        self.assertEqual(read["snap"]["to"]["kind"], "cut")
        self.assertEqual(read["clips"][0]["source_first_sample"], 0)
        bad = self.client.post(f"/api/videos/{v['id']}/audio-edit/short", json={"clip": "s1", "choice": "replace"})
        self.assertEqual(bad.status_code, 422)
        stale = self.client.post(f"/api/videos/{v['id']}/audio-edit/short", json={"clip": "s1", "choice": "loop", "base_version": 1})
        self.assertEqual(stale.status_code, 409)
        done = self.client.post(f"/api/videos/{v['id']}/audio-edit/short", json={"clip": "s1", "choice": "loop"})
        self.assertEqual(done.status_code, 200, done.text)
        self.assertEqual([c["id"] for c in video_store.get(v["id"])["tracks"][0]["clips"]], ["s1", "s1-loop2", "s1-loop3"])
        self.assertFalse(self.client.get(f"/api/videos/{v['id']}/audio-edit", params={"clip": "s1", "until": 5}).json()["short"]["short"], "still covers 5 of 5 s")


if __name__ == "__main__":
    unittest.main()
