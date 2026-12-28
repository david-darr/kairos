"""Combined check 08 of the 2.4.0 matrix: a video is asked for on a route that cannot make it, and on an older paired
computer. Nothing changes the route by itself, the draft and the chosen model stay until the person picks another, an
older computer refuses a preview instead of making it the final film, and the finished file's own frames and sound are
read back. Stand-in models, a made-up clip through the real encoder, no render window, no network.

GATE_08_KEEP=<folder> keeps the frames it read, to look at."""
import asyncio
import base64
import io
import json
import os
import re
import subprocess
import sys
import unittest
import uuid
import wave
from pathlib import Path
from typing import Optional
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.test_data_support import TestDataDirectory
fixture = TestDataDirectory(prefix="gate-08-")
os.environ["JARVIS_DATA_DIR"] = fixture.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(fixture.name, "vault"))

import numpy as np
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw
from pydantic import BaseModel, ConfigDict
from core import (blender_tools, custom_tabs, design_render_bridge as bridge, ffmpeg_tools, model_endpoints, settings, studio_jobs,
                  video_agent, video_blender, video_delivery, video_export, video_lookfix, video_render, video_store)
from core.middleware import require_user
from routes import video_routes
from scripts.studio_render_support import put_wav
settings.update_settings(enabled_tab_templates=["studio"])
custom_tabs.discover()
from kairos_tabs.studio import routes as tab_routes

READY = bool(ffmpeg_tools.find() and ffmpeg_tools.ffprobe())
COLOURS = {"red": (200, 40, 40), "green": (40, 160, 60), "blue": (40, 60, 200), "yellow": (220, 200, 40)}
PLAN = json.dumps({"version": 1, "shots": [{"id": "open", "kind": "title", "seconds": 6, "text": "Meet Kairos"},
                                           {"id": "close", "kind": "end", "seconds": 6, "text": "Try it"}]})


def client():
    app = FastAPI()
    app.include_router(video_routes.router)
    app.include_router(tab_routes.router)
    app.dependency_overrides[require_user] = lambda: "alice"
    return TestClient(app)


def make(**changes):
    beats = [{"id": n, "kind": "title", "bars": .5, "text": n} for n in ("red", "green", "blue")]
    return video_store.create(**{"title": "Four colours", "look": "sport", "bpm": 120, "fps": 30, "aspects": ["16:9"],
                                 "beats": [*beats, {"id": "yellow", "kind": "end", "bars": .5, "text": "yellow"}],
                                 "music": {"mood": "calm", "volume": 0}, "owner": "alice", "chat_key_": "chat-alice", **changes})


class NoSilentRoute(unittest.TestCase):
    def setUp(self):
        model_endpoints.ENDPOINTS_FILE = str(Path(fixture.name) / f"endpoints-{self._testMethodName}.json")
        self.addCleanup(lambda: setattr(model_endpoints, "ENDPOINTS_FILE", None))
        self.web = client()
        self.draft = f"/api/tab-studio/drafts/draft-{uuid.uuid4().hex[:12]}"
        self.gone = model_endpoints.create_endpoint("First pick", "https://one.example.test/v1", "m1", api_key="k", kind="api")
        self.works = model_endpoints.create_endpoint("Second pick", "https://two.example.test/v1", "m2", api_key="k", kind="api", supports_images=True)
        self.asked = []

    def model(self, fails):
        """Every model call Studio makes, by connection; the ones in `fails` cannot make a video plan."""
        async def answer(text, endpoint_id=None, **_):
            self.asked.append(endpoint_id)
            if endpoint_id in fails:
                raise RuntimeError("this model cannot do that")
            return PLAN
        return patch.object(video_agent, "ask_model", answer)

    def put(self, revision, pick):
        got = self.web.put(self.draft, json={"expected_revision": revision, "idea": "A launch film", "binding": pick,
                                             "targets": [{"aspect": "16:9", "seconds": 12}]})
        self.assertEqual(got.status_code, 200, got.text)
        return got.json()

    def test_a_removed_model_makes_nothing_and_keeps_the_draft_until_the_person_picks(self):
        saved = self.put(0, {"endpoint_id": self.gone["id"], "model_id": "m1"})
        model_endpoints.delete_endpoint(self.gone["id"])
        videos = len(video_store.list_for_user("alice", False))
        with self.model(()):
            refused = self.web.post(self.draft + "/start", json={"request_id": "request-0001"})
        self.assertEqual(refused.status_code, 409, refused.text)
        self.assertEqual((refused.json()["detail"]["state"], refused.json()["detail"]["action"]), ("endpoint_unavailable", "reconnect_or_switch"))
        self.assertEqual((len(video_store.list_for_user("alice", False)), self.asked), (videos, []), "no video, and no other model was asked")
        kept = self.web.get(self.draft).json()
        self.assertEqual((kept["idea"], kept["binding"], kept["revision"]), ("A launch film", saved["binding"], saved["revision"]))
        self.put(saved["revision"], {"endpoint_id": self.works["id"]})
        started = self.web.post(self.draft + "/start", json={"request_id": "request-0002"})
        self.assertEqual(started.status_code, 200, started.text)
        self.assertEqual(started.json()["binding"]["endpoint_id"], self.works["id"])

    def test_a_model_that_cannot_plan_is_the_only_one_asked_until_the_person_picks(self):
        saved = self.put(0, {"endpoint_id": self.gone["id"]})
        video = self.web.post(self.draft + "/start", json={"request_id": "request-0001"}).json()["video_id"]
        before = video_store.get(video)
        with self.model({self.gone["id"]}):
            failed = self.web.post(self.draft + "/plan", json={"request_id": "plan-0001"}).json()
        self.assertEqual((failed["status"], set(self.asked)), ("failed", {self.gone["id"]}), "the second connection was not tried")
        self.assertEqual(video_store.get(video), before)
        kept = self.web.get(self.draft).json()
        self.assertEqual((kept["idea"], kept["binding"]), ("A launch film", saved["binding"]))
        self.put(kept["revision"], {"endpoint_id": self.works["id"]})
        self.asked.clear()
        with self.model({self.gone["id"]}):
            planned = self.web.post(self.draft + "/plan", json={"request_id": "plan-0002"}).json()
        self.assertEqual((planned["status"], self.asked), ("proposed", [self.works["id"]]), planned)

    def test_a_model_that_cannot_see_does_not_hand_the_look_to_another(self):
        """Then only the mechanical checks run, the page's button says so, and the run names no model as having looked."""
        p, begun = make(), []

        def register(job_id, state, work):
            work.close()
            begun.append((state["route"], work.cr_code.co_name))
            return {"id": job_id}
        info = self.web.get(f"/api/videos/{p['id']}/lookfix", params={"aspect": "16:9", "endpoint_id": self.gone["id"]}).json()["estimate"]
        self.assertFalse(info["connection"]["ok"], info)
        with patch.object(bridge, "available", return_value=True), patch.object(ffmpeg_tools, "find", return_value="ffmpeg"), \
                patch.object(video_render, "_register", register), patch.object(video_lookfix, "_job", wraps=video_lookfix._job) as job:
            self.assertEqual(self.web.post(f"/api/videos/{p['id']}/lookfix", json={"aspect": "16:9", "endpoint_id": self.gone["id"]}).status_code, 200)
            self.assertEqual((begun[0][0], job.call_args.args[3]), (None, None), "no model looks, so none is asked")
            self.web.post(f"/api/videos/{p['id']}/lookfix", json={"aspect": "16:9", "endpoint_id": self.works["id"]})
            self.assertEqual(begun[1][0]["name"], "Second pick")
            self.assertIsNotNone(job.call_args.args[3])
        self.assertIn("'Run the checks only'", (ROOT / "static/js/studioLookFix.js").read_text(encoding="utf-8"))
        picked = video_lookfix.route(self.gone["id"])
        self.assertEqual((picked["ok"], picked["others"]), (False, ["Second pick"]), "the other is named for the person, not used")
        self.assertEqual(video_lookfix.load(p["id"])["runs"], [])
        self.assertEqual(video_lookfix.route(self.works["id"])["id"], self.works["id"])

    def test_no_desktop_renderer_is_said_and_nothing_is_made(self):
        p = make()
        with patch.object(bridge, "available", return_value=False), patch.object(ffmpeg_tools, "find", return_value="ffmpeg"):
            for mode in ("workprint", "master"):
                refused = self.web.post(f"/api/videos/{p['id']}/render", json={"aspect": "16:9", "mode": mode})
                self.assertEqual(refused.status_code, 503, refused.text)
                self.assertIn("desktop app", str(refused.json()["detail"]))
        self.assertEqual(video_render.jobs_for(p["id"]), [])
        self.assertEqual({(j["state"], j["mode"]) for j in studio_jobs.drawer(p["id"])}, {("failed", "workprint"), ("failed", "master")})
        self.assertEqual(video_store.get(p["id"]), p)
        self.assertEqual(self.web.post(f"/api/videos/{p['id']}/render", json={"aspect": "16:9", "mode": "workprint", "format": "webm"}).status_code, 422)

    def test_blender_picked_but_missing_is_said_before_and_the_pick_stays(self):
        p = make(renderer="blender", beats=[{"id": "red", "kind": "stage", "bars": 1, "stage": {"set": "sky", "props": [{"shape": "ball"}]}},
                                            {"id": "yellow", "kind": "end", "bars": .5, "text": "yellow"}])
        with patch.object(blender_tools, "find", return_value=None):
            self.assertTrue(any("Blender" in note for note in video_blender.renderer_note(p)), video_blender.renderer_note(p))
        self.assertEqual(video_store.get(p["id"])["renderer"], "blender")


class OlderComputer(unittest.TestCase):
    """The render request this version's Studio sends, given to the render route of the releases before the preview."""

    def older(self, tag):
        """RenderBody of a release, from its tag; without the tag, as 2.2.0 had it."""
        got = subprocess.run(["git", "show", f"{tag}:routes/video_routes.py"], cwd=ROOT, capture_output=True, text=True, encoding="utf-8")
        found = re.search(r"class RenderBody\(BaseModel\):\n(?:    .*\n|\n(?=    ))+", got.stdout or "")
        source = found[0] if found else 'class RenderBody(BaseModel):\n    model_config = ConfigDict(extra="forbid")\n    aspect: str = "16:9"\n'
        space = {"BaseModel": BaseModel, "ConfigDict": ConfigDict, "Optional": Optional, "Field": __import__("pydantic").Field}
        exec(source, space)     # noqa: S102 - this repository's own released source
        return space["RenderBody"]

    def test_the_page_always_names_the_mode_and_an_older_computer_refuses_it(self):
        page = (ROOT / "tabs/studio/view.js").read_text(encoding="utf-8")
        sent = re.findall(r"write\(endpoint \+ '/render', (\{.*\})\);", page)
        self.assertEqual(sent[0], "{ aspect: a, mode }")
        self.assertTrue(len(sent) == 2 and "format" in sent[1], sent)
        for tag in ("v2.2.0", "v2.2.2"):
            body = self.older(tag)
            self.assertNotIn("mode", body.model_fields)
            app, made = FastAPI(), []

            def render(body):
                made.append(body.aspect)       # all an older computer can make: the final film
                return {"mode": "master"}
            render.__annotations__["body"] = body
            app.post("/render")(render)
            web = TestClient(app)
            self.assertEqual(web.post("/render", json={"aspect": "16:9", "mode": "workprint"}).status_code, 422)
            self.assertEqual(made, [], f"{tag} never makes the final film out of a preview request")
            self.assertEqual(web.post("/render", json={"aspect": "16:9"}).status_code, 200)

    def test_a_request_from_an_older_client_is_the_final_film_and_a_made_up_mode_is_refused(self):
        self.assertEqual(video_routes.RenderBody(aspect="16:9").mode, "master")
        p, web = make(), client()
        for mode in ("proxy", "draft", "", None):
            self.assertEqual(web.post(f"/api/videos/{p['id']}/render", json={"aspect": "16:9", "mode": mode}).status_code, 422)


@unittest.skipUnless(READY, "FFmpeg and FFprobe are needed to read the finished file back")
class TheFinishedFile(unittest.IsolatedAsyncioTestCase):
    """Both kinds of file, encoded for real: four one-second shots, a white bar that moves with every frame, and a
    440 Hz tone that starts at the third shot."""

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

    async def draw(self):
        packet = {}
        while packet.get("kind") != "video":
            line = await anext(self.stream)
            packet = json.loads(line.split("data: ")[1]) if "data: " in line else {}
        total, half = packet["frames"], packet.get("scale") == .5
        w, h = (packet["w"] // 2, packet["h"] // 2) if half else (packet["w"], packet["h"])
        for part, offset in enumerate(range(0, total, 15)):
            frames = []
            for n in range(offset, min(offset + 15, total)):
                im = Image.new("RGB", (w, h), list(COLOURS.values())[n // 30])
                ImageDraw.Draw(im).rectangle((w * n // total, h // 3, w * n // total + w // 100, h * 2 // 3), fill="white")
                out = io.BytesIO()
                im.save(out, "JPEG", quality=92)
                frames.append(base64.b64encode(out.getvalue()).decode())
            self.assertTrue(await bridge.complete_video(packet["id"], json.dumps({"frames": frames, "layouts": []}).encode(), part))
        self.assertTrue(await bridge.complete_video(packet["id"], json.dumps({"frames": total}).encode()))
        return packet

    def project(self):
        p = make()
        name = put_wav(p["id"], 2)
        rate = 48000
        tone = (np.sin(2 * np.pi * 440 * np.arange(2 * rate) / rate) * 12000).astype("<i2")
        with wave.open(str(video_store._folder(p["id"]) / name), "wb") as w:
            w.setnchannels(2)
            w.setsampwidth(2)
            w.setframerate(rate)
            w.writeframes(np.repeat(tone, 2).tobytes())
        p["tracks"] = [{"id": "snd", "kind": "audio", "name": "Tone", "clips": [{"id": "tone", "kind": "sound", "start": 2, "in": 0, "out": 2, "volume": 1, "audio": name}]}]
        return video_store.save(p["id"], p)

    def read_back(self, path, size):
        probed = ffmpeg_tools.probe(path)
        self.assertEqual((probed["video"]["width"], probed["video"]["height"]), size)
        self.assertEqual(ffmpeg_tools.count_frames(path), 120)
        for n in (5, 29, 31, 45, 75, 105, 118):
            raw = video_delivery.frame_at(path, (n - .5) / 30)      # FFmpeg gives the first frame from this moment on
            keep = os.environ.get("GATE_08_KEEP")
            if keep:
                Path(keep, f"{path.stem}-{n:03d}.jpg").write_bytes(raw)
            with Image.open(io.BytesIO(raw)) as im:
                pixels = np.asarray(im.convert("RGB")).astype(int)
            ground = pixels[size[1] // 10, size[0] // 2]
            wanted = list(COLOURS)[n // 30]
            self.assertLess(np.abs(ground - COLOURS[wanted]).max(), 12, f"frame {n} is the {wanted} shot: {ground}")
            bar = np.flatnonzero(pixels[size[1] // 2].min(axis=1) > 200)
            self.assertLessEqual(abs(bar.min() / size[0] * 120 - n), 1, f"frame {n} is in its place")
        pcm = subprocess.run([ffmpeg_tools.find(), "-v", "error", "-i", str(path), "-map", "0:a:0", "-ac", "1", "-ar", "48000", "-f", "f32le", "-"],
                             capture_output=True, check=True).stdout
        sound = np.frombuffer(pcm, dtype="<f4")
        self.assertAlmostEqual(len(sound) / 48000, 4, delta=.06)
        level = lambda a, b: float(np.sqrt(np.mean(sound[int(a * 48000):int(b * 48000)] ** 2)))      # noqa: E731
        self.assertLess(level(.2, 1.8), .001, "silent under the first two shots")
        self.assertGreater(level(2.2, 3.8), .05, "the tone is there under the last two")
        part = sound[int(2.5 * 48000):int(3.5 * 48000)]
        self.assertAlmostEqual(float(np.argmax(np.abs(np.fft.rfft(part)))), 440, delta=2)
        starts = np.flatnonzero(np.abs(sound) > .02)[0] / 48000
        self.assertAlmostEqual(starts, 2, delta=.04, msg="it starts with the third shot")

    async def test_the_preview_and_the_final_film_are_two_files_and_each_plays_what_was_drawn(self):
        p = self.project()
        folder = video_store._folder(p["id"]) / "renders"
        with patch.object(bridge, "available", return_value=True), patch.object(ffmpeg_tools, "_nvenc_works", return_value=False):
            drawing = asyncio.create_task(self.draw())
            work = await video_render.render(p["id"], "16:9", mode="workprint")
            packet = await drawing
            self.assertEqual((work["status"], work["mode"], work["file"], packet["scale"]), ("ready", "workprint", "16-9-w1.mp4", .5), work)
            await asyncio.to_thread(self.read_back, folder / work["file"], (960, 540))
            self.assertIsNotNone(video_delivery.publish_block(folder / work["file"], fresh=True), "a preview is never posted")
            self.assertEqual(video_export._ready_master(p["id"], "16:9", work["version"]), (None, None), "nor exported as the final film")
            drawing = asyncio.create_task(self.draw())
            film = await video_render.render(p["id"], "16:9")
            packet = await drawing
        self.assertEqual((film["status"], film["mode"], film["file"], packet.get("scale")), ("ready", "master", "16-9-v1.mp4", None), film)
        await asyncio.to_thread(self.read_back, folder / film["file"], (1920, 1080))
        for still in ("first.jpg", "last.jpg"):        # the delivery page's own pictures show the same colours
            with Image.open(folder / "16-9-v1.mp4.delivery" / still) as im:
                ground = np.asarray(im.convert("RGB").getpixel((960, 100))).astype(int)
            self.assertLess(np.abs(ground - COLOURS["red" if still == "first.jpg" else "yellow"]).max(), 12, f"{still}: {ground}")
        self.assertIsNone(video_delivery.publish_block(folder / film["file"], fresh=True))
        self.assertEqual(video_export._ready_master(p["id"], "16:9", film["version"])[0], folder / film["file"])


if __name__ == "__main__":
    unittest.main()
