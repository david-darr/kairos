"""2026-12-18 call screens (host feature call_recap, off): Keep it 7 or 30 days or until deleted, the hourly sweep that
deletes an ended call's words (and the summary's copy), the recap on the summary, and the person's edits to it.
No model, no audio. Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_call_recap.py
"""
import json
import os
import sys
import tempfile
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

DATA = tempfile.TemporaryDirectory(prefix="kairos-call-recap-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import httpx  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from core import host_features  # noqa: E402
from core.middleware import require_user  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes.call_routes import router  # noqa: E402
from services import agent_calls as calls  # noqa: E402
from services.agent_service import agent_service  # noqa: E402

app = FastAPI()
app.include_router(router)
app.dependency_overrides[require_user] = lambda: "david"

RECAP = {"decided": ["Use East Hall"], "open": ["Book the room"], "sent": [],
         "links": [{"title": "Hall page", "url": "https://example.com/hall"}, {"title": "bad", "url": "javascript:x"}]}


class FakeConversation:
    def __init__(self, *args): pass
    async def close(self): pass

    async def stream(self, messages, max_tokens=320):
        yield "Fine."


async def model(call, messages, max_tokens):
    if messages[0]["content"].startswith("From this voice call"):
        yield "Here: " + json.dumps(RECAP)
    else:
        yield "Agreed to use East Hall; the room still needs booking."


class Case(unittest.IsolatedAsyncioTestCase):
    flags = ("voice_transcript_control", "call_recap")

    async def asyncSetUp(self):
        calls._calls.clear(); calls._locks.clear(); calls._turns.clear(); calls._conversations.clear()
        self.temp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        for p in (patch.object(calls, "ROOT", Path(self.temp.name)), patch.object(calls, "Conversation", FakeConversation),
                  patch.object(calls, "schedule_summary", lambda call: None),
                  patch.object(calls, "_summary_stream", model),
                  patch.object(host_features, "enabled", side_effect=lambda name: name in self.flags)):
            p.start(); self.addCleanup(p.stop)
        agent = agent_service.create("Voice " + uuid.uuid4().hex[:8], endpoint_id=None)
        self.parent = session_manager.create_session(owner_user="david")["id"]
        from core import session_manager_store as store
        value = session_manager.get_session(self.parent); value["agent_id"] = agent["id"]; store.save_session(value)
        self.call = calls.require(calls.start(self.parent, agent["id"], "fast", "small", "david")["id"], "david")
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)
        self.base = f"/api/agent-calls/{self.call['id']}"

    async def finished(self, keep_days=None):
        await self.client.post(self.base + "/transcript", json={"keep": True, "keep_days": keep_days})
        self.call["messages"] = [{"role": "user", "content": "Shall we use East Hall?"},
                                 {"role": "assistant", "content": "Yes, East Hall."}]
        calls.end(self.call)
        await calls.finalize(self.call)
        self.assertEqual(self.call["summary_state"], "saved")

    def details(self):
        message = next(m for m in session_manager.get_session(self.parent)["messages"]
                       if m.get("call_summary_id") == self.call["id"])
        return message, message["call_details"]


class Retention(Case):
    async def test_seven_days_then_the_sweep_deletes_the_words_and_the_summary_copy(self):
        info = (await self.client.post(self.base + "/transcript", json={"keep": True, "keep_days": 7})).json()
        self.assertEqual((info["keep_days"], info["delete_after"], info["kept"]), (7, None, "7 days"))
        self.assertEqual((await self.client.post(self.base + "/transcript", json={"keep": True, "keep_days": 9})).status_code, 422)
        await self.finished(7)
        info = calls.view(self.call)["transcript"]
        self.assertAlmostEqual(info["delete_after"], self.call["ended_at"] + 7 * 86400, places=3)
        self.assertIn("transcript", self.details()[1])
        self.assertEqual(calls.sweep_kept(self.call["ended_at"] + 6 * 86400), 0, "not before its time")
        self.assertEqual(calls.sweep_kept(self.call["ended_at"] + 8 * 86400), 1)
        self.assertNotIn("transcript_md", self.call)
        message, details = self.details()
        self.assertNotIn("transcript", details)
        self.assertIn("recap", details, "the recap and summary stay")
        self.assertIn("East Hall", message["content"])
        self.assertEqual(calls.view(self.call)["transcript"]["kept"], "deleted")
        self.assertEqual(calls.sweep_kept(self.call["ended_at"] + 9 * 86400), 0, "once")

    async def test_until_deleted_is_never_swept(self):
        await self.finished(None)
        self.assertEqual(calls.view(self.call)["transcript"]["keep_days"], None)
        self.assertEqual(calls.sweep_kept(self.call["ended_at"] + 400 * 86400), 0)

    async def test_delete_also_removes_the_summary_copy(self):
        await self.finished(None)
        self.assertEqual((await self.client.delete(self.base + "/transcript")).status_code, 200)
        self.assertNotIn("transcript", self.details()[1])


class Recap(Case):
    async def test_the_recap_rides_on_the_summary_and_never_quotes_the_call(self):
        self.call["jobs"] = []
        await self.finished()
        recap = self.details()[1]["recap"]
        self.assertEqual(recap["decided"], ["Use East Hall"])
        self.assertEqual(recap["open"], ["Book the room"])
        self.assertEqual(recap["links"], [{"title": "Hall page", "url": "https://example.com/hall"}], "the bad link is left out")
        self.assertEqual((recap["saved"], recap["sent"]), ([], []))
        self.assertNotIn("Shall we use East Hall?", json.dumps(recap))

    async def test_the_person_edits_it_after_the_end_only(self):
        self.assertEqual((await self.client.put(self.base + "/recap", json={"decided": ["x"]})).status_code, 409)
        await self.finished()
        bad = await self.client.put(self.base + "/recap", json={"links": [{"title": "x", "url": "ftp://x"}]})
        self.assertEqual(bad.status_code, 422)
        done = (await self.client.put(self.base + "/recap", json={
            "summary": "We chose East Hall.", "decided": ["East Hall, Friday"],
            "links": [{"title": "Hall", "url": "https://example.com/hall"}], "saved": [{"title": "Booking draft"}]})).json()
        self.assertEqual(done["summary"], "**Call summary.** We chose East Hall.")
        message, details = self.details()
        self.assertEqual(message["content"], "**Call summary.** We chose East Hall.")
        self.assertEqual(details["recap"]["decided"], ["East Hall, Friday"])
        self.assertEqual(details["recap"]["open"], ["Book the room"], "a list left out stays")
        self.assertEqual(details["recap"]["saved"], [{"title": "Booking draft"}])
        self.assertTrue(details["edited_at"])
        self.assertIn("transcript", details, "editing keeps the rest of the details")
        self.assertEqual((await self.client.put(self.base + "/recap", json={"summary": "   "})).status_code, 422)


class Off(Case):
    flags = ("voice_transcript_control",)

    async def test_off_the_shape_is_as_before(self):
        self.assertEqual((await self.client.post(self.base + "/transcript", json={"keep": True, "keep_days": 7})).status_code, 404)
        self.assertEqual((await self.client.post(self.base + "/transcript", json={"keep": True})).status_code, 200)
        self.assertNotIn("keep_days", calls.view(self.call)["transcript"])
        self.assertEqual((await self.client.put(self.base + "/recap", json={})).status_code, 404)
        self.call["messages"] = [{"role": "user", "content": "Hello"}]
        calls.end(self.call)
        await calls.finalize(self.call)
        self.assertNotIn("recap", self.details()[1])


if __name__ == "__main__":
    unittest.main(verbosity=2)
