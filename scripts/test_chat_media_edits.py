"""The viewer's picture tools (Designs/Chats "The viewer", approved 2026-12-18; services/chat_media_edits.py,
routes/chat_media_routes.py, core/image_edit.py). Host features chat_reply_media, chat_media_tools, chat_media_cutout.

Each tool asks through core/permissions.py before it does anything; Remove background, Erase and Resize make a new
picture and never change the original; Mark up and Comment stage the marked picture as an attachment. Owner only.
No model, no network.

Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_chat_media_edits.py
"""
import asyncio
import base64
import io
import json
import os
import shutil
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
fixture_path = ROOT / "data" / f"test-chat-media-edits-{os.getpid()}"
shutil.rmtree(fixture_path, ignore_errors=True)   # of an ended run whose process number came round again
fixture_path.mkdir(parents=True, exist_ok=True)
os.environ["JARVIS_DATA_DIR"] = str(fixture_path)
os.environ.pop("AUTH_ENABLED", None)
os.environ.pop("NO_COLOR", None)

from fastapi import FastAPI  # noqa: E402
from PIL import Image, ImageDraw  # noqa: E402
from core import attachments, chat_artifacts, host_features, image_edit, image_gen, permissions  # noqa: E402
from core import session_manager_store as store  # noqa: E402
from core.middleware import require_user  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes import chat_media_routes  # noqa: E402
from services import chat_media_edits  # noqa: E402

app = FastAPI()
app.include_router(chat_media_routes.router)
ALL = {"chat_reply_media", "chat_media_tools", "chat_media_cutout"}


def tearDownModule():
    store.close()
    shutil.rmtree(fixture_path, ignore_errors=True)


def png(size=(200, 120), background="white", box=(60, 30, 140, 90), fill="red"):
    image = Image.new("RGB", size, background)
    ImageDraw.Draw(image).rectangle(box, fill=fill)
    out = io.BytesIO()
    image.save(out, "PNG")
    return out.getvalue()


def packets(text):
    return [json.loads(line[6:]) for line in text.split("\n\n") if line.startswith("data: ")]


class ImageEditTests(unittest.TestCase):
    def test_remove_background_clears_a_plain_background_only(self):
        out, ext = image_edit.remove_background(png())
        picture = Image.open(io.BytesIO(out))
        self.assertEqual((ext, picture.mode), ("png", "RGBA"))
        self.assertEqual(picture.getpixel((2, 2))[3], 0)
        self.assertEqual(picture.getpixel((100, 60)), (255, 0, 0, 255))
        noise = Image.effect_noise((120, 120), 90).convert("RGB")
        buffer = io.BytesIO()
        noise.save(buffer, "PNG")
        with self.assertRaisesRegex(image_edit.EditRefused, "not one plain colour"):
            image_edit.remove_background(buffer.getvalue())

    def test_erase_fills_the_box_from_around_it(self):
        out, _ = image_edit.erase(png(), (55, 25, 145, 95))
        picture = Image.open(io.BytesIO(out)).convert("RGB")
        self.assertEqual(picture.getpixel((100, 60)), (255, 255, 255))
        self.assertEqual(picture.getpixel((5, 5)), (255, 255, 255))
        with self.assertRaisesRegex(image_edit.EditRefused, "Mark the area"):
            image_edit.erase(png(), (10, 10, 11, 11))
        with self.assertRaisesRegex(image_edit.EditRefused, "smaller area"):
            image_edit.erase(png(), (0, 0, 200, 120))

    def test_resize_keeps_the_format(self):
        out, ext = image_edit.resize(png(), 100, 60)
        self.assertEqual((ext, Image.open(io.BytesIO(out)).size), ("png", (100, 60)))
        with self.assertRaises(image_edit.EditRefused):
            image_edit.resize(png(), 0, 60)
        with self.assertRaisesRegex(image_edit.EditRefused, "not a picture"):
            image_edit.resize(b"not a picture", 10, 10)


class RouteTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        base = fixture_path / self.id().rsplit(".", 1)[-1]
        self.images, self.staging = base / "images", base / "staging"
        self.images.mkdir(parents=True)
        self.staging.mkdir()
        for target, value in ((image_gen, ("GENERATED_DIR", str(self.images))), (attachments, ("STAGING_DIR", str(self.staging)))):
            patcher = patch.object(target, value[0], value[1])
            patcher.start()
            self.addCleanup(patcher.stop)
        self.on = set(ALL)
        flag = patch.object(host_features, "enabled", side_effect=lambda name: name in self.on)
        flag.start()
        self.addCleanup(flag.stop)
        self.addCleanup(store.delete_all_sessions)
        self.original = png()
        (self.images / "0123456789ab_hall.png").write_bytes(self.original)
        self.session = session_manager.create_session("Pictures", owner_user="amy")["id"]
        session_manager.append_message(self.session, "user", "Make the hall.")
        session_manager.append_message(self.session, "assistant", "Here it is.\n\n![Hall](/generated-images/0123456789ab_hall.png)")
        self.url = "/generated-images/0123456789ab_hall.png"
        self.user = "amy"
        app.dependency_overrides[require_user] = lambda: self.user
        self.addCleanup(app.dependency_overrides.clear)
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)
        self.asked = []

    async def answer(self, choice):
        surface = chat_media_edits.surface(self.session)
        for _ in range(400):
            found = [r for r in list(permissions._pending.values()) if r.surface == surface]
            if found:
                self.asked.append(found[0])
                permissions.answer(found[0].id, choice, "amy")
                return
            await asyncio.sleep(0.01)
        raise AssertionError("nothing asked")

    async def post(self, path, body, choice="once"):
        """choice None: nothing should be asked (the request is refused before the gate)."""
        answering = asyncio.create_task(self.answer(choice)) if choice else None
        response = await self.client.post(f"/api/chat/media/{self.session}/{path}", json=body)
        if answering and response.status_code != 200:
            answering.cancel()
            return response, []
        if answering:
            await answering
        return response, packets(response.text)

    async def test_features_are_off_until_turned_on(self):
        self.on = set()
        self.assertEqual((await self.client.get("/api/chat/media/features")).json(), {"reply_media": False, "tools": False, "cutout": False,
                                                                                         "maths": False, "notes": False, "shapes": False})
        self.assertEqual((await self.client.get(f"/api/chat/media/{self.session}/copies")).status_code, 404)
        self.assertEqual((await self.client.post(f"/api/chat/media/{self.session}/edit", json={"tool": "resize", "url": self.url, "width": 10, "height": 10})).status_code, 404)
        self.on = {"chat_reply_media"}
        response, sent = await self.post("edit", {"tool": "resize", "url": self.url, "width": 10, "height": 10}, choice=None)
        # The feature check comes before the gate: nothing is asked, nothing is made.
        self.assertEqual(sent[-1], {"error": "This picture tool is not turned on."})
        self.assertEqual(sorted(p.name for p in self.images.iterdir()), ["0123456789ab_hall.png"])

    async def test_resize_asks_then_makes_a_new_copy_after_its_source(self):
        response, sent = await self.post("edit", {"tool": "resize", "url": self.url, "width": 100, "height": 60})
        self.assertEqual(response.headers["content-type"].split(";")[0], "text/event-stream")
        self.assertEqual(sent[0]["permission"]["tool"], "image_resize")
        self.assertEqual(sent[0]["permission"]["title"], "Resize the picture?")
        self.assertIn("The original stays as it is", sent[0]["permission"]["description"])
        copy = sent[-1]["status"]
        self.assertEqual((copy["source"], copy["tool"], copy["name"]), (self.url, "resize", "hall-resized.png"))
        self.assertEqual((self.images / "0123456789ab_hall.png").read_bytes(), self.original, "the original never changes")
        path, meta = chat_artifacts.resolve(self.session, copy["url"])
        self.assertEqual((Image.open(path).size, meta["kind"]), ((100, 60), "image"))
        listed = (await self.client.get(f"/api/chat/media/{self.session}/copies")).json()["copies"]
        self.assertEqual([c["url"] for c in listed], [copy["url"]])

    async def test_a_refusal_makes_nothing(self):
        response, sent = await self.post("edit", {"tool": "remove_background", "url": self.url}, choice="reject")
        self.assertIn("error", sent[-1])
        self.assertEqual(sorted(p.name for p in self.images.iterdir()), ["0123456789ab_hall.png"])
        self.assertEqual(chat_media_edits.copies(self.session), [])
        self.assertNotIn(chat_media_edits.surface(self.session), permissions._channels, "the surface closes after its answer")

    async def test_cutout_tools_follow_their_own_feature(self):
        self.on = {"chat_reply_media", "chat_media_tools"}
        _, sent = await self.post("edit", {"tool": "erase", "url": self.url, "box": [55, 25, 145, 95]}, choice=None)
        self.assertEqual(sent[-1], {"error": "This picture tool is not turned on."})
        self.on = set(ALL)
        _, sent = await self.post("edit", {"tool": "erase", "url": self.url, "box": [55, 25, 145, 95]})
        self.assertEqual(sent[0]["permission"]["tool"], "image_erase")
        path, _ = chat_artifacts.resolve(self.session, sent[-1]["status"]["url"])
        self.assertEqual(Image.open(path).convert("RGB").getpixel((100, 60)), (255, 255, 255))
        _, sent = await self.post("edit", {"tool": "remove_background", "url": self.url})
        self.assertEqual(sent[-1]["status"]["name"], "hall-cut-out.png")

    async def test_a_picture_the_tool_cannot_do_says_why(self):
        noise = Image.effect_noise((80, 80), 90).convert("RGB")
        buffer = io.BytesIO()
        noise.save(buffer, "PNG")
        (self.images / "0123456789ab_photo.png").write_bytes(buffer.getvalue())
        session_manager.append_message(self.session, "assistant", "![Photo](/generated-images/0123456789ab_photo.png)")
        _, sent = await self.post("edit", {"tool": "remove_background", "url": "/generated-images/0123456789ab_photo.png"})
        self.assertIn("plain backgrounds only", sent[-1]["error"])

    async def test_only_the_chats_own_pictures_and_only_its_owner(self):
        (self.images / "0123456789ab_other.png").write_bytes(self.original)
        _, sent = await self.post("edit", {"tool": "resize", "url": "/generated-images/0123456789ab_other.png", "width": 5, "height": 5}, choice=None)
        self.assertIn("error", sent[-1], "a picture this chat never showed is refused")
        self.assertEqual(self.asked, [], "and nothing was asked for it")
        self.user = "bob"
        response = await self.client.post(f"/api/chat/media/{self.session}/edit", json={"tool": "resize", "url": self.url, "width": 5, "height": 5})
        self.assertEqual(response.status_code, 404)
        self.assertEqual((await self.client.get(f"/api/chat/media/{self.session}/copies")).status_code, 404)

    async def test_marks_are_staged_as_an_attachment(self):
        image = "data:image/png;base64," + base64.b64encode(png(fill="gold")).decode()
        _, sent = await self.post("marks", {"tool": "comment", "url": self.url, "image": image, "label": "Hall · the area you marked", "note": "Rustier rails"})
        self.assertEqual(sent[0]["permission"]["tool"], "image_comment")
        self.assertIn("Rustier rails", sent[0]["permission"]["description"])
        staged = sent[-1]["status"]
        self.assertEqual((staged["filename"], staged["label"]), ("hall-area.png", "Hall · the area you marked"))
        self.assertTrue(attachments.staged_file_info(staged["id"]))
        bad = "data:image/png;base64," + base64.b64encode(b"x" * 40).decode()
        _, sent = await self.post("marks", {"tool": "markup", "url": self.url, "image": bad}, choice=None)
        self.assertEqual(sent[-1], {"error": "This file is not a picture these tools can read."})
        response = await self.client.post(f"/api/chat/media/{self.session}/marks", json={"tool": "markup", "url": self.url, "image": "data:image/jpeg;base64,AAAA" + "A" * 40})
        sent = packets(response.text)
        self.assertEqual(sent[-1], {"error": "The marked picture must be a PNG."})


if __name__ == "__main__":
    unittest.main()
