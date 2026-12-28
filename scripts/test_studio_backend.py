"""2.4.0 Studio D to G backend, behind off-by-default host features: a reference's style one trait at a time with the
person's locks winning (core/style_traits.py), one clock and the sound mix's own key (core/video_clock.py), the job
drawer's typed state machines, leases, restart and retry (core/studio_jobs.py), and what a second device reads
(/api/videos/{id}/sync). No network, no model, no render."""
import os
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.test_data_support import TestDataDirectory
fixture = TestDataDirectory(prefix="kairos-studio-backend-")
os.environ["JARVIS_DATA_DIR"] = fixture.name

from core import accounts, host_features, style_reference, studio_jobs, style_traits, video_clock, video_store  # noqa: E402
from core.atomic_io import write_json_atomic  # noqa: E402
from scripts.feature_isolation import start_off  # noqa: E402
start_off("studio_style_traits", "studio_clock", "studio_jobs", "studio_sync")  # on for everyone; each test here switches on what it checks


def flags(*names):
    return patch.object(host_features, "enabled", side_effect=lambda name: name in names)


def report(**changes):
    base = {
        "palette": {"colours": [{"hex": h, "share": .2} for h in ("#101820", "#f2aa4c", "#2d6a4f", "#e9e9e9")],
                    "bands": {}, "flat_share": .2},
        "look": {"flat_share": .2, "drawn": False},
        "shots": {"seconds": {"mean": 2.0, "median": 1.8, "min": 1.0, "max": 3.5, "p10": 1.1, "p90": 3.2},
                  "lengths": [1.5, 2.0, 2.5], "per_minute": 30.0},
        "camera": {"per_shot": ["pan", "still"], "counts": {"pan": 1, "still": 1}},
        "transitions": {"guesses": [], "counts": {"dissolve": 1}},
        "captions": {"placement": "top"},
        "audio": {"present": True, "loudness_dbfs": -20.0, "music": True, "speech": {"words_per_second": 2.6}},
    }
    base.update(changes)
    return base


def project(**changes):
    return {"id": "0123456789ab", "title": "Clock", "look": "sport", "bpm": 120, "fps": 30, "aspects": ["16:9"],
            "version": 3,
            "beats": [{"id": "hook", "kind": "title", "bars": 2, "text": "Start", "say": "Hello there"},
                      {"id": "mid", "kind": "statement", "seconds": 1.01, "text": "Middle"},
                      {"id": "end", "kind": "end", "bars": 2, "text": "Bye"}],
            "music": {"mood": "calm", "volume": .6}, **changes}


SOUND = "assets/" + "b" * 64 + ".wav"


def with_sound(p, **clip):
    p = dict(p)
    p["tracks"] = [{"id": "t1", "kind": "overlay", "name": "Titles", "clips": [
                        {"id": "k1", "kind": "text", "start": 0, "in": 0, "out": 1, "text": "Hi", "color": "#ffffff"}]},
                   {"id": "a1", "kind": "audio", "name": "Sound", "clips": [
                        {"id": "s1", "kind": "sound", "start": 1, "in": 0, "out": 2, "volume": .8, "audio": SOUND,
                         **clip}]}]
    return p


class StyleTraits(unittest.TestCase):
    def test_each_trait_says_what_it_is_based_on(self):
        basis = {t: v["basis"] for t, v in style_traits.traits(report()).items()}
        self.assertEqual(basis, {"colour": "measured", "pacing": "measured", "camera": "estimated",
                                 "transitions": "estimated", "captions": "estimated", "sound": "measured"})
        silent = style_traits.traits(report(audio={"present": False}))
        self.assertEqual(silent["sound"]["basis"], "unknown")

    def test_only_switched_on_traits_reach_the_fields_and_their_limits(self):
        all_on = style_traits.select(report())
        self.assertEqual(set(all_on["fields"]), {"look", "pacing", "voice", "scenes", "captions", "music"})
        self.assertTrue(any("Captions" in line for line in all_on["cannot_match"]))
        self.assertTrue(any("dissolve" in line.lower() for line in all_on["cannot_match"]))
        some = style_traits.select(report(), on={"captions": False, "transitions": False, "colour": False,
                                                 "camera": False})
        self.assertNotIn("captions", some["fields"])
        self.assertNotIn("look", some["fields"])
        self.assertNotIn("scenes", some["fields"])
        self.assertEqual(some["cannot_match"], [])
        self.assertEqual(set(some["basis"]), {"pacing", "sound"})

    def test_a_lock_wins_over_the_reference(self):
        out = style_traits.select(report(), locks={"music": {"volume": 0}, "secret": {"x": 1}})
        self.assertEqual(out["fields"]["music"]["volume"], 0)
        self.assertEqual(out["locked"], ["music"])
        self.assertNotIn("secret", out["fields"])

    def test_the_same_file_is_reused_in_one_account_only(self):
        clip = Path(fixture.name) / "ref.mp4"
        clip.write_bytes(b"not really a video" * 100)
        with accounts.as_account("alpha"):
            self.assertIsNone(style_traits.reuse_or_none(clip))
            folder = style_reference.root() / "a1b2c3d4e5f6"
            folder.mkdir(parents=True, exist_ok=True)
            write_json_atomic(str(folder / "report.json"), {**report(), "id": "a1b2c3d4e5f6"})
            style_traits.remember(clip, "a1b2c3d4e5f6")
            self.assertEqual(style_traits.reuse_or_none(clip)["id"], "a1b2c3d4e5f6")
        with accounts.as_account("beta"):
            self.assertIsNone(style_traits.reuse_or_none(clip))


class Clock(unittest.TestCase):
    def test_beats_hold_every_frame_once_half_open(self):
        p = project()
        c = video_clock.clock(p)
        self.assertEqual(c["fps"], 30)
        self.assertEqual(c["frames"], video_store.frame_count(p))
        frames = [f for b in c["beats"] for f in range(b["first_frame"], b["end_frame"])]
        self.assertEqual(frames, list(range(c["frames"])))
        self.assertEqual(video_clock.beat_at(p, c["beats"][1]["first_frame"]), "mid")
        self.assertEqual(video_clock.beat_at(p, c["beats"][1]["first_frame"] - 1), "hook")
        self.assertIsNone(video_clock.beat_at(p, c["frames"]))
        self.assertEqual(video_clock.frame_at(p, 999), c["frames"] - 1)
        self.assertEqual(video_clock.frame_at(p, 0), 0)

    def test_sound_keeps_its_own_sample_clock(self):
        self.assertEqual(video_clock.sample_of(96.5), 4_632_000)
        self.assertEqual(video_clock.sample_of(1 / 48000), 1)

    def test_the_mix_key_moves_with_sound_and_not_with_pictures(self):
        p = with_sound(project())
        key = video_clock.mix_key(p)
        picture = with_sound(project(look="other"))
        picture["tracks"][0]["clips"][0]["color"] = "#000000"
        picture["narration"] = {"caption_style": "punch"}
        self.assertEqual(video_clock.mix_key(picture), key)
        self.assertNotEqual(video_clock.mix_key(with_sound(project(), volume=.5)), key)
        self.assertNotEqual(video_clock.mix_key(with_sound(project(), start=1.5)), key)
        said = project()
        said["beats"] = [dict(said["beats"][0], say="Hello again")] + said["beats"][1:]
        self.assertNotEqual(video_clock.mix_key(with_sound(said)), key)
        retimed = project()
        retimed["beats"] = [said["beats"][0] | {"say": "Hello there", "bars": 3}] + retimed["beats"][1:]
        self.assertNotEqual(video_clock.mix_key(with_sound(retimed)), key)


class Jobs(unittest.TestCase):
    def setUp(self):
        self.scope = accounts.as_account("jobs")
        self.scope.__enter__()
        self.addCleanup(self.scope.__exit__, None, None, None)

    def test_a_create_job_walks_its_states_and_a_decision_is_its_own_state(self):
        job = studio_jobs.start("create", "p1", expected_revision=4, mode="draft", now=100)
        self.assertTrue(job["id"].startswith("job_"))
        for state in ("preparing", "planning", "needs_input"):
            job = studio_jobs.move(job["id"], state, verified=True, now=101)
        self.assertIsNone(job["lease"])
        self.assertEqual(studio_jobs.reconcile(now=10_000), [])
        for state in ("planning", "proposed", "applying", "ready"):
            job = studio_jobs.move(job["id"], state, now=102)
        with self.assertRaises(ValueError):
            studio_jobs.move(job["id"], "failed")

    def test_a_move_the_machine_does_not_allow_is_refused(self):
        job = studio_jobs.start("render", "p1", now=100)
        with self.assertRaises(ValueError):
            studio_jobs.move(job["id"], "checking")
        with self.assertRaises(ValueError):
            studio_jobs.move(job["id"], "planning")
        failed = studio_jobs.move(job["id"], "failed", error="disk full", error_class="storage")
        self.assertEqual(failed["error"], {"class": "storage", "detail": "disk full"})

    def test_a_restart_interrupts_only_jobs_whose_lease_ran_out_and_retry_resumes(self):
        old = studio_jobs.start("create", "p2", now=100)
        studio_jobs.move(old["id"], "preparing", verified=True, now=100)
        studio_jobs.move(old["id"], "planning", verified=True, now=100)
        fresh = studio_jobs.start("render", "p2", now=1_000)
        hit = studio_jobs.reconcile(now=1_050)
        self.assertEqual(hit, [old["id"]])
        self.assertEqual(studio_jobs.get(old["id"])["state"], "interrupted")
        self.assertEqual(studio_jobs.get(fresh["id"])["state"], "queued")
        again = studio_jobs.retry(old["id"], now=1_060)
        self.assertEqual((again["repeats"], again["resume_from"]), (old["id"], "preparing"))
        self.assertTrue(again["costs_provider_call"])
        with self.assertRaises(ValueError):
            studio_jobs.retry(fresh["id"])

    def test_eta_needs_three_finished_jobs_of_the_kind_and_mode(self):
        for i, took in enumerate((10, 20, 30)):
            job = studio_jobs.start("render", "p3", mode="workprint", now=1_000 * i)
            for state in ("workprint", "checking"):
                studio_jobs.move(job["id"], state, now=1_000 * i)
            self.assertIsNone(studio_jobs.eta("render", "workprint") if i < 2 else None)
            studio_jobs.move(job["id"], "ready", now=1_000 * i + took)
        self.assertEqual(studio_jobs.eta("render", "workprint")["from"], 3)
        self.assertIsNone(studio_jobs.eta("render", "final"))
        listed = studio_jobs.drawer("p3")
        self.assertEqual(len(listed), 3)
        self.assertNotIn("prompt", listed[0])

    def test_jobs_are_per_account(self):
        job = studio_jobs.start("render", "p4")
        with accounts.as_account("other"):
            self.assertIsNone(studio_jobs.get(job["id"]))
            self.assertEqual(studio_jobs.drawer(), [])


class Routes(unittest.TestCase):
    def setUp(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from core.middleware import require_user
        from routes import video_routes
        app = FastAPI()
        app.include_router(video_routes.router)
        app.dependency_overrides[require_user] = lambda: "alice"
        self.client = TestClient(app)
        p = project()
        p["beats"] = [{k: v for k, v in b.items() if k != "seconds"} | ({"bars": 1} if "seconds" in b else {})
                      for b in p["beats"]]
        self.video = video_store.create(**{k: v for k, v in p.items() if k not in ("id", "version")}, owner="alice",
                                        chat_key_="chat-alice")

    def test_off_every_route_is_404(self):
        self.enterContext(patch.dict(host_features.FEATURES, {n: False for n in ("studio_clock", "studio_jobs", "studio_style_traits")}))
        vid = self.video["id"]
        for path in (f"/api/videos/{vid}/clock", "/api/studio/jobs", "/api/style-references/a1b2c3d4e5f6/traits"):
            self.assertEqual(self.client.get(path).status_code, 404, path)

    def test_clock_jobs_and_the_second_devices_read(self):
        vid = self.video["id"]
        with flags("studio_clock", "studio_jobs", "studio_sync"):
            clock = self.client.get(f"/api/videos/{vid}/clock").json()
            self.assertEqual(clock["frames"], sum(b["frames"] for b in clock["beats"]))
            self.assertEqual(len(clock["mix_key"]), 24)
            job = studio_jobs.start("render", vid, mode="workprint")
            listed = self.client.get("/api/studio/jobs", params={"project_id": vid}).json()["jobs"]
            self.assertEqual([j["id"] for j in listed], [job["id"]])
            sync = self.client.get(f"/api/videos/{vid}/sync").json()
            self.assertEqual(sync["mix_key"], clock["mix_key"])
            self.assertEqual([j["id"] for j in sync["jobs"]], [job["id"]])
            studio_jobs.move(job["id"], "cancelled")
            with patch("core.video_render.start", return_value={"id": "r1"}) as started, patch("core.studio_job_bridge.follow_render"):
                self.assertEqual(self.client.post(f"/api/studio/jobs/{job['id']}/retry").json()["repeats"], job["id"])
            started.assert_called_once_with(vid, "", None, "workprint")
            self.assertEqual(self.client.post("/api/studio/jobs/job_nope/retry").status_code, 404)
            self.assertEqual(self.client.get("/api/studio/jobs", params={"project_id": "ffffffffffff"}).status_code,
                             404)

    def test_traits_and_select(self):
        folder = style_reference.root() / "c1c2c3c4c5c6"
        folder.mkdir(parents=True, exist_ok=True)
        write_json_atomic(str(folder / "report.json"), {**report(), "id": "c1c2c3c4c5c6"})
        with flags("studio_style_traits"):
            traits = self.client.get("/api/style-references/c1c2c3c4c5c6/traits").json()["traits"]
            self.assertEqual(traits["camera"]["basis"], "estimated")
            chosen = self.client.post("/api/style-references/c1c2c3c4c5c6/select",
                                      json={"on": {"sound": False}, "locks": {"pacing": {"shot_seconds": [2, 4]}}}).json()
            self.assertNotIn("music", chosen["fields"])
            self.assertEqual(chosen["fields"]["pacing"]["shot_seconds"], [2, 4])
            self.assertEqual(self.client.get("/api/style-references/ffffffffffff/traits").status_code, 404)


class FlagsOff(unittest.TestCase):
    def test_each_studio_backend_feature_follows_its_own_switch(self):
        parts = {"studio_style_traits": style_traits, "studio_clock": video_clock, "studio_jobs": studio_jobs}
        self.assertFalse(any(part.enabled() for part in parts.values()))
        for name in parts:
            with patch.object(host_features, "_overrides", return_value={name: True}):
                self.assertEqual({n: part.enabled() for n, part in parts.items()}, {n: n == name for n in parts})


if __name__ == "__main__":
    unittest.main()
