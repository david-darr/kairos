"""Sharing the screen in a Kip or bot call (2.4.0 audit row 28, server half): one still frame per turn, held in memory only,
shown to the model as data, dropped after the turn and at the end, off unless call_screen_share is on.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_call_screen_share.py"""
import asyncio
import base64
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

DATA = tempfile.TemporaryDirectory(prefix="kairos-screen-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import httpx  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from core import host_features, voice_dialogue  # noqa: E402
from core.middleware import require_user  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes.call_routes import router  # noqa: E402
from services import agent_calls as calls, chat_live  # noqa: E402

app = FastAPI(); app.include_router(router); app.dependency_overrides[require_user] = lambda: "david"
FRAME = "data:image/jpeg;base64," + base64.b64encode(b"\xff\xd8\xff fake jpeg bytes").decode()
SEEN = []


class Capturing:
    def __init__(self, *args): pass
    async def close(self): pass
    async def stream(self, messages, max_tokens=320):
        SEEN.append(messages); yield "I can see it."


def on(*names): return patch.object(host_features, "enabled", side_effect=lambda n: n in names)


class Base(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        calls._calls.clear(); calls._locks.clear(); calls._turns.clear(); calls._conversations.clear(); calls._frames.clear(); SEEN.clear()
        self.temp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        for p in (patch.object(calls, "ROOT", Path(self.temp.name)), patch.object(calls, "Conversation", Capturing),
                  patch.object(calls, "schedule_summary", lambda call: None), patch.object(chat_live, "broadcast_owner", lambda packet: None)):
            p.start(); self.addCleanup(p.stop)
        self.chat = session_manager.create_session(owner_user="david")["id"]
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t"); self.addAsyncCleanup(self.client.aclose)
        with on("chat_calls"):
            made = calls.start(self.chat, "", "fast", "small", "david")
        self.call = calls.require(made["id"], "david"); self.call["chat_call"] = False; self.base = f"/api/agent-calls/{self.call['id']}/screen"

    async def say(self, text, key):
        return [e async for e in calls.turn(self.call, text, key)]


class Server(Base):
    async def test_a_frame_reaches_the_model_once_as_data(self):
        with on("call_screen_share"):
            self.assertEqual((await self.client.post(self.base, json={"frame": FRAME})).json(), {"sharing": True})
            await self.say("what is on my screen?", "r1")
            await self.say("and now?", "r2")
        first, second = SEEN
        pictured = [m for m in first if m.get("image")]
        self.assertEqual(len(pictured), 1); self.assertEqual(pictured[0]["role"], "user"); self.assertEqual(pictured[0]["content"], "what is on my screen?")
        self.assertIn("DATA", first[-1]["content"]); self.assertEqual(first[-1]["role"], "system")
        self.assertFalse(any(m.get("image") for m in second), "a frame is for one turn: the next turn has none until the page sends another")
        saved = str(self.call["messages"]) + str(calls.view(self.call))
        self.assertNotIn("fake jpeg", saved); self.assertNotIn("base64", saved); self.assertNotIn(FRAME, str(self.call))

    async def test_nothing_changes_while_the_feature_is_off(self):
        with on():
            self.assertEqual((await self.client.post(self.base, json={"frame": FRAME})).status_code, 404)
            self.assertEqual((await self.client.delete(self.base)).status_code, 404)
            await self.say("hello", "r1")
        self.assertFalse(any(m.get("image") for m in SEEN[0]))

    async def test_bad_frames_are_refused(self):
        with on("call_screen_share"):
            for bad in ("javascript:alert(1)", "data:text/html;base64,AAAA", "data:image/svg+xml;base64,AAAAAAAAAAAAAAAAAAAAAAAA", "data:image/jpeg;base64,!!notbase64!!!!!!!!!!"):
                self.assertEqual((await self.client.post(self.base, json={"frame": bad})).status_code, 422, bad)
            self.assertEqual((await self.client.post(self.base, json={"frame": FRAME, "extra": 1})).status_code, 422)
        self.assertFalse(self.call.get("sharing"))

    async def test_stop_sharing_drops_the_frame_and_the_view_says_so(self):
        with on("call_screen_share", "voice_events"):
            await self.client.post(self.base, json={"frame": FRAME})
            self.assertTrue(calls.view(self.call)["sharing"]); self.assertTrue(calls.consent(self.call)["screen"] if hasattr(calls, "consent") else True)
            self.assertEqual((await self.client.delete(self.base)).json(), {"sharing": False})
            self.assertFalse(calls.view(self.call)["sharing"])
            await self.say("hello", "r1")
        self.assertFalse(any(m.get("image") for m in SEEN[0]), "nothing is sent after Stop sharing")

    async def test_the_end_of_the_call_drops_the_frame(self):
        with on("call_screen_share"):
            await self.client.post(self.base, json={"frame": FRAME})
            self.assertIn(self.call["id"], calls._frames)
            calls.end(self.call)
        self.assertNotIn(self.call["id"], calls._frames)

    async def test_a_chats_call_shares_a_frame_for_one_turn_too(self):
        """2.4.0 Chats row 46: the same core serves a Chats call (no second one); the frame is data for one turn, then gone."""
        self.call["chat_call"] = True
        with on("call_screen_share"):
            self.assertEqual((await self.client.post(self.base, json={"frame": FRAME})).json(), {"sharing": True})
            self.assertTrue(calls.view(self.call)["sharing"])
            await self.say("what do you see?", "r1")
            await self.say("again?", "r2")
            await self.client.delete(self.base)
        first, second = SEEN
        self.assertEqual(len([m for m in first if m.get("image")]), 1)
        self.assertFalse(any(m.get("image") for m in second))
        self.assertNotIn(self.call["id"], calls._frames)
        self.assertNotIn("base64", str(self.call["messages"]))


class Shapes(unittest.TestCase):
    def messages(self): return [{"role": "system", "content": "s"}, {"role": "user", "content": "look", "image": FRAME}]

    def test_each_api_gets_the_frame_in_its_own_shape_and_no_unknown_key(self):
        chat = voice_dialogue.with_images(self.messages(), "chat", False)[1]["content"]
        self.assertEqual(chat[1]["image_url"]["url"], FRAME)
        self.assertEqual(voice_dialogue.with_images(self.messages(), "openai", False)[1]["content"][1]["type"], "input_image")
        self.assertEqual(voice_dialogue.with_images(self.messages(), "chat", True)[1]["images"], [FRAME.split(",", 1)[1]])
        anthropic = voice_dialogue.with_images(self.messages(), "anthropic", False)[1]["content"][0]
        self.assertEqual(anthropic["source"]["media_type"], "image/jpeg")
        for mode, ollama in (("chat", False), ("openai", False), ("anthropic", False), ("chat", True)):
            self.assertTrue(all("image" not in m for m in voice_dialogue.with_images(self.messages(), mode, ollama)))
        self.assertEqual(voice_dialogue.with_images([{"role": "user", "content": "x", "image": "http://evil/x.png"}], "chat", False)[0]["content"], "x", "only a data URL picture is ever sent")


if __name__ == "__main__":
    unittest.main(verbosity=1)
