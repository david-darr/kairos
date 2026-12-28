"""Voice §2 and §4 on the call's event contract (2.4.0 audit rows 3, 10, 35): participant, sequence and consent scope on the
voice view, "reconnecting" as the primary state, audio stopped and job cancelled as two results, and model, transcription,
speaker and transport shown apart. Hosts features voice_events, voice_stop_results. No model, no audio.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_voice_events.py
"""
import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

DATA = tempfile.TemporaryDirectory(prefix="kairos-voice-events-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import httpx  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from core import host_features, task_scheduler  # noqa: E402
from core.middleware import require_user  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes.call_routes import router  # noqa: E402
from services import agent_calls as calls, chat_live  # noqa: E402
from services.task_service import task_service, STOPPED_NOTE  # noqa: E402

app = FastAPI()
app.include_router(router)
app.dependency_overrides[require_user] = lambda: "david"
ALL = {"chat_calls", "voice_turn_state", "voice_capture_state", "voice_events", "voice_stop_results"}


class FakeConversation:
    def __init__(self, *args): pass
    async def close(self): pass

    async def stream(self, messages, max_tokens=320):
        yield "East Hall is open. "
        await asyncio.sleep(0.2)
        yield "Anything else?"


def features(*names):
    return patch.object(host_features, "enabled", side_effect=lambda name: name in names)


class Base(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        calls._calls.clear(); calls._locks.clear(); calls._turns.clear(); calls._conversations.clear()
        self.temp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        for p in (patch.object(calls, "ROOT", Path(self.temp.name)), patch.object(calls, "Conversation", FakeConversation),
                  patch.object(calls, "schedule_summary", lambda call: None),
                  patch.object(chat_live, "broadcast_owner", lambda packet: None)):
            p.start(); self.addCleanup(p.stop)
        self.chat = session_manager.create_session(owner_user="david")["id"]
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)

    def start(self):
        with features(*ALL):
            call = calls.require(calls.start(self.chat, "", "fast", "small", "david")["id"], "david")
        self.base = f"/api/agent-calls/{call['id']}"
        return call


class EventFields(Base):
    async def test_off_the_view_has_none_of_the_new_fields(self):
        call = self.start()
        with features("voice_turn_state"):
            voice = calls.view(call)["voice"]
        for key in ("participant", "sequence", "consent_scope", "engines"):
            self.assertNotIn(key, voice)

    async def test_participant_sequence_and_consent_scope(self):
        call = self.start()
        with features(*ALL):
            voice = calls.view(call)["voice"]
            self.assertEqual(voice["participant"], {"kind": "person"})
            self.assertEqual(voice["consent_scope"], {"transcript": True, "keep_days": None, "audio_leaves_device": False, "screen": False})
            seen = [voice["sequence"]]
            task = asyncio.ensure_future(self.speak(call, "hello", "r1"))
            await asyncio.sleep(0.05)
            speaking = calls.view(call)["voice"]
            self.assertEqual(speaking["participant"]["kind"], "bot")
            seen.append(speaking["sequence"])
            await task
            calls.capture(call, "muted"); seen.append(calls.view(call)["voice"]["sequence"])
            calls.route(call, "lost"); seen.append(calls.view(call)["voice"]["sequence"])
            calls.interrupt(call); seen.append(calls.view(call)["voice"]["sequence"])
            self.assertEqual(seen, sorted(set(seen)), "the sequence only goes up, once for each change a client could act on")
            calls.keep_transcript(call, False)
            self.assertFalse(calls.view(call)["voice"]["consent_scope"]["transcript"])
            call["realtime"] = True
            self.assertTrue(calls.view(call)["voice"]["consent_scope"]["audio_leaves_device"])

    async def speak(self, call, text, request_id):
        return [event async for event in calls.turn(call, text, request_id)]


class Reconnecting(Base):
    async def test_reconnecting_outranks_muted_and_ends_with_the_reconnect(self):
        call = self.start()
        with features(*ALL):
            calls.capture(call, "muted")
            self.assertEqual(calls.view(call)["voice"]["state"], "muted")
            calls.connection(call, "lost")
            self.assertEqual(calls.view(call)["voice"]["state"], "reconnecting")
            self.assertEqual(calls.view(call)["voice"]["capture"], "muted", "mute still holds underneath")
            old = call.get("generation", 0)
            voice = calls.reconnect(call, "david")["voice"]
            self.assertEqual(voice["state"], "muted", "back on the call: the next state shows")
            self.assertGreater(voice["generation"], old, "the old generation is stale")
            calls.connection(call, "lost"); calls.connection(call, "back")
            self.assertEqual(calls.view(call)["voice"]["state"], "muted")

    async def test_ended_outranks_reconnecting_and_an_ended_call_has_no_link_to_lose(self):
        call = self.start()
        with features(*ALL):
            calls.connection(call, "lost")
            calls.end(call)
            self.assertEqual(calls.view(call)["voice"]["state"], "ended")
            with self.assertRaises(Exception) as caught:
                calls.connection(call, "lost")
            self.assertEqual(caught.exception.status_code, 409)

    async def test_the_routes_are_404_while_off(self):
        call = self.start()
        for path, body in (("/connection", {"state": "lost"}), ("/engines", {"speaker": "x"}), ("/stop", {})):
            with features(*(ALL - {"voice_events", "voice_stop_results"})):
                self.assertEqual((await self.client.post(self.base + path, json=body)).status_code, 404, path)
        with features(*ALL):
            self.assertEqual((await self.client.post(self.base + "/connection", json={"state": "lost"})).json()["state"], "reconnecting")
            self.assertEqual((await self.client.post(self.base + "/connection", json={"state": "later"})).status_code, 422)
        self.assertTrue(call["reconnecting"])


class Engines(Base):
    async def test_model_transcription_speaker_and_transport_are_four_things(self):
        call = self.start()
        with features(*ALL):
            first = (await self.client.post(self.base + "/engines", json={"transcription": "small.en on cuda", "speaker": "Kokoro af_heart"})).json()
            self.assertEqual(first["transcription"], "small.en on cuda"); self.assertEqual(first["speaker"], "Kokoro af_heart")
            self.assertEqual(first["transport"], "turns"); self.assertEqual(first["model"]["name"], "small")
            self.assertEqual(calls.view(call)["voice"]["engines"], first)
            call["realtime"] = True
            self.assertEqual(calls.engines(call)["transport"], "realtime")
            call["surface"] = "phone"
            self.assertEqual(calls.engines(call)["transport"], "phone")
            self.assertEqual((await self.client.post(self.base + "/engines", json={"speaker": "x" * 200})).status_code, 422)


class StopResults(Base):
    def job(self, call, status, comments=()):
        call["jobs"].append({"task_id": "task-1", "title": "Draft the note", "key": "k"})
        task = {"status": status, "comments": [{"kind": "error", "text": t} for t in comments]}
        return task

    async def test_audio_stops_at_once_and_a_job_still_running_is_not_called_cancelled(self):
        call = self.start()
        task = self.job(call, "running")
        with features(*ALL), patch.object(task_service, "get_task", lambda _id: task), patch.object(task_scheduler, "stop_run", lambda _id: True):
            result = await calls.stop(call, "task-1", wait=0.2)
        self.assertEqual(result["audio"]["stopped"], True)
        self.assertEqual(result["job"], {"task_id": "task-1", "result": "stopping", "acknowledged": False})

    async def test_the_job_is_cancelled_only_when_its_run_says_so(self):
        call = self.start()
        task = self.job(call, "running")

        def acknowledge():
            task["status"] = "blocked"; task["comments"].append({"kind": "error", "text": STOPPED_NOTE})
        with features(*ALL), patch.object(task_service, "get_task", lambda _id: task), patch.object(task_scheduler, "stop_run", lambda _id: True):
            asyncio.get_running_loop().call_later(0.1, acknowledge)
            result = await calls.stop(call, "task-1", wait=1.0)
        self.assertEqual(result["job"], {"task_id": "task-1", "result": "cancelled", "acknowledged": True})

    async def test_a_job_that_had_already_finished_is_finished_not_cancelled(self):
        call = self.start()
        task = self.job(call, "done")
        with features(*ALL), patch.object(task_service, "get_task", lambda _id: task), patch.object(task_scheduler, "stop_run", lambda _id: False):
            result = await calls.stop(call, "task-1", wait=0.1)
        self.assertEqual(result["job"]["result"], "finished"); self.assertFalse(result["job"]["acknowledged"])

    async def test_stop_with_no_job_only_stops_the_audio_and_the_route_says_the_same(self):
        call = self.start()
        with features(*ALL):
            body = (await self.client.post(self.base + "/stop", json={})).json()
            self.assertEqual(body["job"], None); self.assertTrue(body["audio"]["stopped"])
            self.assertEqual((await self.client.post(self.base + "/stop", json={"task_id": "nope"})).status_code, 404)

    async def test_voice_features_route_reports_every_flag_off_until_turned_on(self):
        with features():
            body = (await self.client.get("/api/agent-calls/voice-features")).json()
        self.assertTrue(body and not any(body.values()), "each voice feature the page is offered follows its own switch")
        self.assertIn("voice_duplex_fallback", body); self.assertIn("call_keep_alive", body)
        with features("voice_duplex_fallback"):
            self.assertTrue((await self.client.get("/api/agent-calls/voice-features")).json()["voice_duplex_fallback"])


if __name__ == "__main__":
    unittest.main(verbosity=1)
