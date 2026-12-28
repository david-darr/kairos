"""Studio render builder: shot cache keys that name every visible dependency, soundtrack kept under its own mix key, and
leases (core/video_shotcache.py, core/studio_leases.py, host feature studio_cache_keys). A local text colour change draws
only the shots it can touch and keeps the audio render; typography, a swapped source file, the tier and the mix inputs
each re-key what they touch; a leased part is never pruned. No render, no network."""
import os
import sys
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.test_data_support import TestDataDirectory
fixture = TestDataDirectory(prefix="studio-cache-keys-")
os.environ["JARVIS_DATA_DIR"] = fixture.name

import asyncio
from fastapi import FastAPI
from fastapi.testclient import TestClient
from core import settings, studio_leases, video_audio, video_shotcache as cache, video_store
from core.middleware import require_user
from routes import video_routes
from scripts.studio_render_support import put_wav
from scripts.feature_isolation import start_off
start_off("studio_cache_keys")  # on for everyone; each test here switches on what it checks

OVERLAY = {"id": "over", "kind": "overlay", "name": "Overlay", "hidden": False, "locked": False,
           "clips": [{"id": "title", "kind": "text", "start": 0, "in": 0, "out": 1.5, "text": "Hello", "color": "white"}]}


def make(**changes):
    p = {"title": "Three shots", "look": "sport", "bpm": 120, "fps": 30, "aspects": ["16:9", "9:16"],
         "beats": [{"id": "hook", "kind": "title", "bars": 1, "text": "Start here", "transition": "whip"},
                   {"id": "middle", "kind": "statement", "bars": .5, "text": "Then this"},
                   {"id": "end", "kind": "end", "bars": 1, "text": "Try it now"}],
         "music": {"mood": "energetic", "volume": .7}, "tracks": [OVERLAY], **changes}
    return video_store.create(**p, owner="alice", chat_key_="chat-alice")


def keys(p, codec="libx264"):
    return dict(zip([s["id"] for s in cache.spans(p)], cache.keys(p, "16:9", codec)))


def edit(p, change):
    q = video_store.get(p["id"])
    change(q)
    return video_store.save(q["id"], q)


class Keys(unittest.TestCase):
    def setUp(self):
        settings.update_settings(host_features={"studio_cache_keys": True})

    def tearDown(self):
        settings.update_settings(host_features={})
        studio_leases.reset()

    def test_a_local_text_colour_change_draws_its_shot_and_neighbour_and_keeps_the_audio(self):
        p = make()
        before, mix = keys(p), cache.mix_key(p)
        q = edit(p, lambda x: x["tracks"][0]["clips"][0].update(color="accent"))
        after = keys(q)
        self.assertNotEqual(before["hook"], after["hook"])
        self.assertEqual(before["end"], after["end"], "an unrelated shot keeps its picture")
        self.assertEqual(mix, cache.mix_key(q), "a text colour is not in the mix: the audio render is kept")

    def test_a_flag_off_key_is_the_old_key(self):
        p = make()
        on = keys(p)
        settings.update_settings(host_features={})
        off = keys(p)
        self.assertNotEqual(on["hook"], off["hook"])
        self.assertEqual(off, keys(p), "the old key is stable")

    def test_typography_the_tier_and_the_renderer_are_in_the_key(self):
        p = make()
        base = keys(p)
        self.assertEqual(cache.typography(p), cache.typography(video_store.get(p["id"])))
        self.assertEqual(len(base), 3)
        import core.design_systems as ds
        real = ds.get
        try:
            ds.get = lambda i: {**(real(i) or {}), "fonts": [{"family": "Other", "file": "other.ttf"}]}
            changed = keys(p)
        finally:
            ds.get = real
        self.assertNotEqual(base["hook"], changed["hook"])
        self.assertNotEqual(base["end"], changed["end"], "a font change redraws every shot")

    def test_a_source_file_swapped_under_its_name_changes_its_shots_key(self):
        p = make()
        name = put_wav(p["id"], 1, .1, "x")
        folder = video_store._folder(p["id"])
        asset = "assets/" + "d" * 64 + ".png"
        picture = folder / asset
        picture.parent.mkdir(parents=True, exist_ok=True)
        picture.write_bytes(b"one")
        q = edit(p, lambda x: x["beats"][2].update(image=asset))
        first = keys(q)
        self.assertEqual(cache.sources(q, cache.spans(q)[2]), {asset: cache._digest(picture)})
        picture.write_bytes(b"two!")
        time.sleep(.01)
        second = keys(q)
        self.assertNotEqual(first["end"], second["end"])
        self.assertEqual(first["hook"], second["hook"], "other shots are unmoved")

    def test_the_mix_key_names_voice_cues_gain_and_music(self):
        p = make()
        base = cache.mix_key(p)
        self.assertEqual(base, cache.mix_key(video_store.get(p["id"])))
        for label, change in [("gain", lambda x: x["music"].update(volume=.4)),
                              ("music", lambda x: x["music"].update(mood="calm")),
                              ("cue map", lambda x: x["beats"][1].update(sound={"ambience": "room", "level": .5})),
                              ("timing", lambda x: x["beats"][1].update(bars=1))]:
            self.assertNotEqual(base, cache.mix_key(edit(p, change)), label)
            edit(p, lambda x: None)
            p = video_store.get(p["id"])
            base = cache.mix_key(p)

    def test_a_change_to_a_sound_clips_link_or_solo_changes_the_mix(self):
        p = make()
        audio = put_wav(p["id"], 5, .3, "m")
        q = edit(p, lambda x: x.update(tracks=[OVERLAY, {"id": "sound", "kind": "audio", "name": "Sound", "hidden": False, "locked": False,
                                                          "clips": [{"id": "m", "kind": "sound", "start": 0, "in": 0, "out": 4, "volume": .5, "audio": audio}]}]))
        a = cache.mix_key(q)
        r = edit(q, lambda x: x["tracks"][1]["clips"][0].update(solo=True))
        self.assertNotEqual(a, cache.mix_key(r))


class Mix(unittest.TestCase):
    def setUp(self):
        settings.update_settings(host_features={"studio_cache_keys": True})

    def tearDown(self):
        settings.update_settings(host_features={})

    def test_the_mix_is_written_once_and_reused_after_a_picture_only_change(self):
        p = make()
        voice = {}
        wav, reused = cache.mix(p, voice)
        self.assertFalse(reused)
        self.assertTrue(wav.is_file() and wav.name == f"{cache.mix_key(p)}.wav")
        stamp = wav.stat().st_mtime_ns
        q = edit(p, lambda x: x["tracks"][0]["clips"][0].update(color="accent-2"))
        again, reused = cache.mix(q, {})
        self.assertTrue(reused)
        self.assertEqual((again, again.stat().st_mtime_ns), (wav, stamp), "the audio render was not made again")
        r = edit(q, lambda x: x["music"].update(volume=.3))
        other, reused = cache.mix(r, {})
        self.assertFalse(reused)
        self.assertNotEqual(other, wav)

    def test_only_the_newest_few_unleased_mixes_are_pruned(self):
        p = make()
        made = []
        for level in (.1, .2, .3, .4, .5):
            q = edit(p, lambda x, v=level: x["music"].update(volume=v))
            wav, _ = cache.mix(q, {})
            os.utime(wav, (time.time() + level * 100, time.time() + level * 100))
            made.append((cache.mix_key(q), wav))
        oldest = made[0][0]
        token = studio_leases.acquire(p["id"], [oldest])
        gone = cache.prune_mixes(p["id"], {made[-1][0]})
        self.assertNotIn(oldest, gone, "a mix a job reads stays")
        self.assertTrue(made[0][1].is_file())
        self.assertTrue(made[-1][1].is_file())
        self.assertGreaterEqual(len(gone), 1)
        studio_leases.release(token)
        cache.KEEP_MIXES = 1
        try:
            cache.prune_mixes(p["id"], {made[-1][0]})
        finally:
            cache.KEEP_MIXES = 3
        self.assertFalse(made[0][1].is_file(), "released, it can go")


class Leases(unittest.TestCase):
    def tearDown(self):
        settings.update_settings(host_features={})
        studio_leases.reset()

    def parts(self, p):
        folder = cache.folder(p["id"], "16:9")
        folder.mkdir(parents=True, exist_ok=True)
        for key in ("aaa", "bbb", "ccc"):
            (folder / f"{key}.mp4").write_bytes(b"x")
            (folder / f"{key}.json").write_text("{}")
            (folder / f"{key}-0001.jpg").write_bytes(b"x")
        return folder

    def test_prune_removes_only_unleased_unwanted_parts(self):
        settings.update_settings(host_features={"studio_cache_keys": True})
        p = make()
        folder = self.parts(p)
        token = studio_leases.acquire(p["id"], ["bbb"], holder="job-1")
        cache._clean_stale(folder, {"aaa"}, p["id"])
        self.assertEqual(sorted(x.name.split(".")[0].split("-")[0] for x in folder.iterdir()), ["aaa"] * 3 + ["bbb"] * 3, "ccc went; the leased bbb stayed")
        self.assertEqual(studio_leases.holders(p["id"])[0]["holder"], "job-1")
        studio_leases.release(token)
        cache._clean_stale(folder, {"aaa"}, p["id"])
        self.assertEqual({x.name.split(".")[0].split("-")[0] for x in folder.iterdir()}, {"aaa"})

    def test_with_the_flag_off_the_old_prune_runs(self):
        p = make()
        folder = self.parts(p)
        studio_leases.acquire(p["id"], ["bbb"])
        cache._clean_stale(folder, {"aaa"}, p["id"])
        self.assertEqual({x.name.split(".")[0].split("-")[0] for x in folder.iterdir()}, {"aaa"})

    def test_a_lease_expires_so_a_dead_job_never_pins_a_part(self):
        p = make()
        studio_leases.acquire(p["id"], ["bbb"], ttl=10, now=1000)
        self.assertEqual(studio_leases.leased(p["id"], now=1005), {"bbb"})
        self.assertEqual(studio_leases.leased(p["id"], now=1011), set())

    def test_clean_keeps_a_leased_part(self):
        settings.update_settings(host_features={"studio_cache_keys": True})
        p = make()
        folder = self.parts(p)
        token = studio_leases.acquire(p["id"], ["ccc"])
        cache.clean(p["id"])
        self.assertEqual({x.name.split(".")[0].split("-")[0] for x in folder.iterdir()}, {"ccc"})
        studio_leases.release(token)
        cache.clean(p["id"])
        self.assertFalse(folder.exists())

    def test_the_context_manager_releases_on_error(self):
        with self.assertRaises(RuntimeError):
            with studio_leases.lease("v1", ["k"]):
                self.assertEqual(studio_leases.leased("v1"), {"k"})
                raise RuntimeError("boom")
        self.assertEqual(studio_leases.leased("v1"), set())


class Route(unittest.TestCase):
    def tearDown(self):
        settings.update_settings(host_features={})

    def test_the_render_plan_is_off_until_the_flag_is_on_and_reports_reuse_and_leases(self):
        app = FastAPI()
        app.include_router(video_routes.router)
        app.dependency_overrides[require_user] = lambda: "alice"
        http = TestClient(app)
        p = make()
        self.assertEqual(http.get(f"/api/videos/{p['id']}/render-plan").status_code, 404)
        settings.update_settings(host_features={"studio_cache_keys": True})
        body = http.get(f"/api/videos/{p['id']}/render-plan", params={"aspect": "16:9"}).json()
        self.assertEqual([s["id"] for s in body["shots"]], ["hook", "middle", "end"])
        self.assertEqual(body["draw"], ["hook", "middle", "end"])
        self.assertFalse(body["mix"]["reuse"])
        token = studio_leases.acquire(p["id"], [body["shots"][0]["key"]], holder="job-9")
        again = http.get(f"/api/videos/{p['id']}/render-plan", params={"aspect": "16:9"}).json()
        self.assertTrue(again["shots"][0]["leased"])
        self.assertEqual(again["held_by"], ["job-9"])
        studio_leases.release(token)


if __name__ == "__main__":
    unittest.main()
