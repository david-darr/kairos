"""Studio's shot list (Studio Film and Video Upgrade plan, S7): where each shot sits, what a shot's picture depends on,
one shot drawn alone as a short workprint with its stretch of the soundtrack, the preview's real sound and the render
route. A stand-in render worker and the real encoder; no Electron, no network.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_video_shots.py
"""
import asyncio
import base64
import io
import json
import os
import sys
import unittest
import wave
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.test_data_support import TestDataDirectory
fixture = TestDataDirectory(prefix="video-shots-test-")
os.environ["JARVIS_DATA_DIR"] = fixture.name
import numpy as np
from PIL import Image, ImageDraw
from fastapi import FastAPI
from fastapi.testclient import TestClient
from core import (design_render_bridge as bridge, ffmpeg_tools, tab_api, video_audio, video_narration, video_render, video_shotcache, video_shots,
                  video_store)
from core.middleware import require_user
from routes import video_routes

READY = bool(ffmpeg_tools.find() and ffmpeg_tools.ffprobe())


def make(**changes):
    p = {"title": "Three shots", "look": "sport", "bpm": 120, "fps": 30, "aspects": ["16:9", "9:16"],
         "beats": [{"id": "hook", "kind": "title", "bars": 1, "text": "Start here", "transition": "whip"},
                   {"id": "middle", "kind": "statement", "bars": .5, "text": "Then this"},
                   {"id": "end", "kind": "end", "bars": 1, "text": "Try it now"}],
         "music": {"mood": "energetic", "volume": .7}, **changes}
    return video_store.create(**p, owner="alice", chat_key_="chat-alice")


def jpeg(size):
    im = Image.new("RGB", size, "#172536")
    ImageDraw.Draw(im).rectangle((size[0] // 4, size[1] // 4, size[0] * 3 // 4, size[1] * 3 // 4), fill="white")
    out = io.BytesIO()
    im.save(out, "JPEG")
    return out.getvalue()


def client():
    app = FastAPI()
    app.include_router(video_routes.router)
    app.dependency_overrides[require_user] = lambda: "alice"
    return TestClient(app)


class Spans(unittest.TestCase):
    def test_every_beat_is_a_shot_on_whole_frames_that_meet(self):
        p = make()
        out = video_shots.spans(p)
        self.assertEqual([s["id"] for s in out], ["hook", "middle", "end"])
        self.assertEqual([(s["start"], s["end"]) for s in out], [(0, 2), (2, 3), (3, 5)])
        self.assertEqual([(s["first"], s["count"]) for s in out], [(0, 60), (60, 30), (90, 60)])
        self.assertEqual(sum(s["count"] for s in out), video_store.frame_count(p), "the shots cover every frame once")
        self.assertEqual([s["into"] for s in out], ["whip", "cut", None])

    def test_a_film_shot_hands_off_with_its_own_transition(self):
        p = make(beats=[{"id": "a", "kind": "shot", "bars": 1, "shot": {"seconds": 2.5, "environment": "galaxy", "into_next": "particles", "into_seconds": .6}},
                        {"id": "b", "kind": "shot", "bars": 1, "shot": {"seconds": 1.5, "environment": "river"}}])
        a, b = video_shots.spans(p)
        self.assertEqual((a["seconds"], a["into"], b["first"], b["count"]), (2.5, "particles", 75, 45))

    def test_a_beat_shorter_than_a_frame_is_a_shot_with_no_frames_of_its_own(self):
        p = json.loads(json.dumps(make()))
        p["beats"][0]["seconds"], p["beats"][1]["seconds"] = 2.01, .01   # too short to save, but the placing stays safe
        hook, middle, end = video_shots.spans(p)
        self.assertEqual((middle["first"], middle["count"]), (end["first"], 0))
        self.assertEqual(hook["count"] + end["count"], video_store.frame_count(p))

    def test_one_key_per_shot_and_it_covers_what_a_look_and_fix_pass_can_change(self):
        # The shot list keys a shot's picture through core/video_shotcache.keys, the workprint's own part key.
        p = make()
        key = lambda q, aspect="16:9": dict(zip([s["id"] for s in video_shotcache.spans(q)], video_shotcache.keys(q, aspect, "libx264")))
        before = key(p)
        self.assertEqual(key({**p, "title": "Renamed"}), before)
        self.assertNotEqual(key(p, "9:16")["middle"], before["middle"])
        changes = {"its own text": lambda q: q["beats"][1].update(text="Other"), "the hand-off into it": lambda q: q["beats"][0].update(transition="cut"),
                   "the next shot": lambda q: q["beats"][2].update(text="New end"), "the look": lambda q: q.update(look="kairos"),
                   "the palette": lambda q: q.update(palette={"accent": "#ff3366"}), "the tempo": lambda q: q.update(bpm=90),
                   "the caption style": lambda q: q.update(narration={"caption_style": "highlight"}),
                   "the captions": lambda q: q.update(narration={"captions": False})}
        for name, change in changes.items():
            q = json.loads(json.dumps(p))
            change(q)
            self.assertNotEqual(key(q)["middle"], before["middle"], f"changing {name} must make the shot out of date")
        # A later shot's length moves nothing before it.
        q = json.loads(json.dumps(p))
        q["beats"].append({"id": "extra", "kind": "statement", "bars": 2, "text": "More"})
        self.assertEqual(key(q)["hook"], before["hook"])


class PreviewSound(unittest.TestCase):
    def test_the_preview_plays_the_render_soundtrack_made_once_per_version_of_the_sound(self):
        p = make()
        first = video_shots.preview_sound(p["id"])
        self.assertEqual((first["missing"], first["seconds"], first["version"]), ([], 5.0, p["version"]))
        path = video_shots.preview_sound_file(p["id"], first["url"].rsplit("/", 1)[1])
        self.assertEqual(path.suffix, ".m4a" if ffmpeg_tools.find() else ".wav")
        self.assertEqual(video_shots.preview_sound(p["id"])["url"], first["url"], "the same sound is not made twice")
        # Renaming changes nothing you hear; the music does.
        video_store.save(p["id"], {**video_store.get(p["id"]), "title": "Renamed"})
        self.assertEqual(video_shots.preview_sound(p["id"])["key"], first["key"])
        video_store.save(p["id"], {**video_store.get(p["id"]), "music": {"mood": "calm", "volume": .4}})
        second = video_shots.preview_sound(p["id"])
        self.assertNotEqual(second["key"], first["key"])
        for bad in ("../project.json", "sound-0123.m4a", "sound-0123456789abcdef.mp3"):
            with self.assertRaises(LookupError):
                video_shots.preview_sound_file(p["id"], bad)

    def test_a_line_not_spoken_yet_is_silent_and_named_and_the_music_still_plays(self):
        p = make(beats=[{"id": "a", "kind": "statement", "bars": 1, "text": "One", "say": "This line has not been spoken."},
                        {"id": "b", "kind": "end", "bars": 1, "text": "Two"}], narration={"voice": "af_heart", "captions": True})
        with self.assertRaises(video_narration.NarrationUnavailable):
            video_audio.synthesize(p)       # a render still refuses: it narrates first
        with video_narration.skipping_missing():
            samples = video_audio.synthesize(p)
        self.assertFalse(video_narration.skipping(), "the skip ends with its block")
        self.assertGreater(float(np.sqrt(np.mean(samples ** 2))), 1e-3, "the music is heard while no line is spoken")
        sound = video_shots.preview_sound(p["id"])
        self.assertEqual(sound["missing"], ["a"])


class RenderRoute(unittest.TestCase):
    def test_three_js_by_default_and_the_encoder_this_computer_has(self):
        p = make(beats=[{"id": "a", "kind": "shot", "bars": 1, "shot": {"seconds": 2, "environment": "mist"}}])
        with patch.object(ffmpeg_tools, "find", return_value="ffmpeg"), patch.object(ffmpeg_tools, "_nvenc_works", return_value=False):
            ffmpeg_tools._encoders.clear()
            route = video_shots.render_route(video_store.get(p["id"]))
        ffmpeg_tools._encoders.clear()
        self.assertTrue(route["three_d"])
        self.assertEqual((route["workprint"]["width"], route["workprint"]["height"], route["workprint"]["renderer"]), (960, 540, "threejs"))
        self.assertEqual((route["master"]["width"], route["master"]["renderer"], route["master"]["supersampled"]), (1920, "threejs", True))
        self.assertFalse(route["workprint"]["supersampled"])
        self.assertEqual(route["workprint"]["encoder_label"], "this computer's processor (libx264)")
        self.assertEqual(route["master"]["encoder"], "libx264")
        self.assertFalse(route["blender"]["stage_shots"])
        tall = video_shots.render_route({**video_store.get(p["id"]), "aspects": ["16:9", "9:16"]}, "9:16")
        self.assertEqual((tall["workprint"]["width"], tall["workprint"]["height"]), (540, 960))

    def test_without_ffmpeg_it_says_so(self):
        p = make()
        with patch.object(ffmpeg_tools, "find", return_value=None):
            route = video_shots.render_route(video_store.get(p["id"]))
        self.assertEqual((route["ffmpeg"], route["workprint"]["encoder_label"], route["master"]["renderer"]), (False, None, "2d-engine"))


@unittest.skipUnless(READY, "FFmpeg and FFprobe are needed to make a shot's video")
class OneShot(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        bridge._queue = None
        bridge._pending.clear()
        bridge._video_parts.clear()
        ffmpeg_tools._encoders.clear()
        self.stream = bridge.worker_stream()
        await anext(self.stream)

    async def asyncTearDown(self):
        await self.stream.aclose()
        bridge._queue = None
        ffmpeg_tools._encoders.clear()

    async def worker(self, seen):
        packet = {}
        while packet.get("kind") != "video":
            line = await anext(self.stream)
            packet = json.loads(line.split("data: ")[1]) if "data: " in line else {}
        seen.append(packet)
        count = packet.get("count", packet["frames"])
        frame = base64.b64encode(jpeg((packet["w"] // 2, packet["h"] // 2))).decode()
        for part, offset in enumerate(range(0, count, 15)):
            self.assertTrue(await bridge.complete_video(packet["id"], json.dumps({"frames": [frame] * min(15, count - offset), "layouts": []}).encode(), part))
        self.assertTrue(await bridge.complete_video(packet["id"], json.dumps({"frames": count}).encode()))

    async def test_one_shot_is_drawn_alone_with_its_stretch_of_the_sound(self):
        p = make()
        api = client()
        self.assertEqual(api.post(f"/api/videos/{p['id']}/shots/nope/render", json={"aspect": "16:9"}).status_code, 422)
        self.assertEqual(api.post(f"/api/videos/{p['id']}/shots/middle/render", json={"aspect": "4:3"}).status_code, 422)
        with patch.object(bridge, "available", return_value=False):
            self.assertEqual(api.post(f"/api/videos/{p['id']}/shots/middle/render", json={"aspect": "16:9"}).status_code, 503)
        seen = []
        with patch.object(bridge, "available", return_value=True), patch.object(ffmpeg_tools, "_nvenc_works", return_value=False):
            work = asyncio.create_task(self.worker(seen))
            job = video_shots.start_segment(p["id"], "16:9", "middle")
            self.assertEqual((job["kind"], job["beat"], job["mode"]), ("shot", "middle", "workprint"))
            self.assertEqual(video_shots.start_segment(p["id"], "16:9", "middle")["id"], job["id"], "one job per shot at a time")
            await work
            await video_render._tasks[job["id"]]
        done = video_render.status(job["id"])
        self.assertEqual(done["status"], "ready", done)
        # Only the shot's frames, at workprint size and without supersampling.
        self.assertEqual((seen[0]["first"], seen[0]["count"], seen[0]["scale"]), (60, 30, .5))
        self.assertTrue(seen[0]["path"].endswith("&ss=1"))
        path = video_shots.folder(p["id"]) / "16-9-middle.mp4"
        probed = ffmpeg_tools.probe(path)
        self.assertEqual((probed["video"]["width"], probed["video"]["height"]), (960, 540))
        self.assertAlmostEqual(float(probed["seconds"]), 1.0, delta=.08)
        self.assertIsNotNone(probed["audio"], "the shot carries its stretch of the soundtrack")
        self.assertEqual(sorted(p.name for p in video_shots.folder(p["id"]).iterdir()), ["16-9-middle.json", "16-9-middle.mp4"], "no part files left")
        # The picture is the workprint's own part for that shot, keyed as a look-and-fix workprint keys it.
        part = video_shotcache.plan(video_store.get(p["id"]), "16:9", "libx264")
        self.assertEqual([(s["id"], s["reuse"]) for s in part], [("hook", False), ("middle", True), ("end", False)])
        made = json.loads((video_shots.folder(p["id"]) / "16-9-middle.json").read_text())
        self.assertEqual((made["part"], made["reused"]), (part[1]["key"], False))
        listed = video_shots.segments(p["id"], "16:9")
        self.assertEqual(list(listed), ["middle"])
        self.assertTrue(listed["middle"]["current"])
        self.assertEqual((listed["middle"]["frames"], listed["middle"]["encoder_label"]), (30, "this computer's processor (libx264)"))
        # Made again with nothing changed, it reuses the part: no frame goes to the worker.
        with patch.object(bridge, "available", return_value=True), patch.object(ffmpeg_tools, "_nvenc_works", return_value=False):
            again = video_shots.start_segment(p["id"], "16:9", "middle")
            await video_render._tasks[again["id"]]
        self.assertEqual((video_render.status(again["id"])["status"], video_render.status(again["id"])["reused"], len(seen)), ("ready", True, 1))
        # The route serves it, and a changed neighbour makes it out of date.
        shots = api.get(f"/api/videos/{p['id']}/shots?aspect=16:9").json()["shots"]
        self.assertEqual(api.get(shots["middle"]["url"]).status_code, 200)
        self.assertEqual(api.get(f"/api/videos/{p['id']}/shots/..%2Fproject.json").status_code, 404)
        self.assertEqual(api.get(f"/api/videos/{p['id']}/shots/16-9-end.mp4").status_code, 404)
        changed = video_store.get(p["id"])
        changed["beats"][2]["text"] = "A new ending"
        video_store.save(p["id"], changed)
        self.assertFalse(video_shots.segments(p["id"], "16:9")["middle"]["current"])
        self.assertEqual(video_shots.segments(p["id"], "9:16"), {})
        # A shot video is not a render: Studio's file list and publishing never see it.
        self.assertNotIn("16-9-middle.mp4", tab_api.video_resources(p["id"], "alice")["renders"])


class Routes(unittest.TestCase):
    def test_the_sound_route_and_the_route_info(self):
        p = make()
        api = client()
        sound = api.get(f"/api/videos/{p['id']}/preview-sound")
        self.assertEqual(sound.status_code, 200)
        played = api.get(sound.json()["url"])
        self.assertEqual(played.status_code, 200)
        self.assertIn(played.headers["content-type"], ("audio/mp4", "audio/wav"))
        self.assertEqual(api.get(f"/api/videos/{p['id']}/preview-sound/..%2Fproject.json").status_code, 404)
        route = api.get(f"/api/videos/{p['id']}/render-route").json()
        self.assertEqual((route["master"]["renderer"], route["three_d"]), ("2d-engine", False))
        self.assertEqual(api.get("/api/videos/ffffffffffff/shots").status_code, 404)

    def test_resources_say_whether_each_file_may_be_posted(self):
        p = make()
        folder = video_store._folder(p["id"]) / "renders"
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "16-9-v1.mp4").write_bytes(b"not checked")
        listed = tab_api.video_resources(p["id"], "alice")
        self.assertIn("has not had its delivery checks", listed["publish"]["16-9-v1.mp4"])


if __name__ == "__main__":
    try:
        unittest.main()
    finally:
        fixture.cleanup()
