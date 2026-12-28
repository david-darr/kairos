"""2.4.0, stage 6, Voice §1: per-turn voice timing (services/voice_trace.py, host feature voice_trace, off by default).
No model, no audio. Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_voice_trace.py
"""
import asyncio
import os
import sys
import tempfile
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

DATA = tempfile.TemporaryDirectory(prefix="kairos-voice-trace-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import httpx  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from core import host_features  # noqa: E402
from core.middleware import require_user  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes.call_routes import router  # noqa: E402
from services import agent_calls as calls, voice_trace  # noqa: E402
from services.agent_service import agent_service  # noqa: E402

app = FastAPI()
app.include_router(router)
app.dependency_overrides[require_user] = lambda: "david"


class FakeConversation:
    gate = None

    def __init__(self, *args): pass
    async def close(self): pass

    async def stream(self, messages, max_tokens=320):
        yield "East Hall is open. "
        if FakeConversation.gate:
            await FakeConversation.gate.wait()
        yield "I've updated the draft."


class Harness(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        calls._calls.clear(); calls._locks.clear(); calls._turns.clear(); calls._conversations.clear()
        FakeConversation.gate = None
        self.temp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        for p in (patch.object(calls, "ROOT", Path(self.temp.name)), patch.object(calls, "Conversation", FakeConversation),
                  patch.object(calls, "schedule_summary", lambda call: None)):
            p.start(); self.addCleanup(p.stop)
        voice_trace._path(voice_trace._account("david")).unlink(missing_ok=True)
        agent = agent_service.create("Voice " + uuid.uuid4().hex[:8], endpoint_id=None)
        parent = session_manager.create_session(owner_user="david")["id"]
        from core import session_manager_store as store
        value = session_manager.get_session(parent); value["agent_id"] = agent["id"]; store.save_session(value)
        self.call = calls.require(calls.start(parent, agent["id"], "fast", "small", "david")["id"], "david")
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)

    def on(self, on=True):
        return patch.object(host_features, "enabled", side_effect=lambda name: on and name == "voice_trace")

    async def speak(self, text, request_id):
        return [event async for event in calls.turn(self.call, text, request_id)]


class TraceTests(Harness):
    async def test_off_nothing_is_recorded_and_the_summary_is_not_found(self):
        await self.speak("Is East Hall open?", "t1")
        self.assertFalse(voice_trace._path(voice_trace._account('david')).exists())
        self.assertEqual((await self.client.get("/api/agent-calls/voice-trace")).status_code, 404)

    async def test_a_turn_keeps_server_and_screen_marks_on_one_record_without_words(self):
        with self.on():
            await self.speak("Is East Hall open?", "t1")
            posted = await self.client.post(f"/api/agent-calls/{self.call['id']}/timing", json={
                "request_id": "t1", "device": "phone", "route": "bluetooth", "end_to_audio_ms": 640,
                "trace": {"speech_end": 0, "first_buffer": 590, "first_audible": 640, "made_up": 5, "drained": 900}})
            self.assertEqual(posted.status_code, 200)
            summary = (await self.client.get("/api/agent-calls/voice-trace")).json()
        rows = voice_trace._load(voice_trace._account('david'))
        self.assertEqual(len(rows), 1, "server and screen marks land on the same turn")
        row = rows[0]
        marks = row["marks"]
        self.assertTrue(0 == marks["received"] <= marks["model_start"] <= marks["first_output"] <= marks["end"])
        self.assertEqual((row["ending"], row["surface"], row["transport"], row["device"], row["route"], row["warm"]),
                         ("done", "in_app", "turns", "phone", "bluetooth", False))
        self.assertEqual(row["client"], {"speech_end": 0, "first_buffer": 590, "first_audible": 640, "drained": 900},
                         "unknown mark names are dropped")
        self.assertNotIn(self.call["id"], row["call"], "the call id is kept only as a digest")
        stored = voice_trace._path(voice_trace._account('david')).read_text(encoding="utf-8")
        for words in ("East Hall", "updated the draft", "t1", self.call["id"]):
            self.assertNotIn(words, stored)
        group = summary["groups"][0]
        self.assertEqual((group["device"], group["route"], group["start"], group["turns"]), ("phone", "bluetooth", "cold", 1))
        self.assertEqual(group["intervals"]["speech_end_to_audible_ms"], {"n": 1, "p50": 640, "p95": 640})
        self.assertEqual(group["intervals"]["buffer_to_audible_ms"]["p50"], 50)

    async def test_an_interrupted_turn_says_so_and_the_next_is_warm(self):
        with self.on():
            FakeConversation.gate = asyncio.Event()
            stream = calls.turn(self.call, "Is East Hall open?", "t1")
            await anext(stream)
            calls.interrupt(self.call, spoken=True, heard=["East Hall is open."])
            FakeConversation.gate.set()
            [event async for event in stream]
            FakeConversation.gate = None
            await self.speak("And the draft?", "t2")
        first, second = voice_trace._load(voice_trace._account('david'))
        self.assertEqual((first["ending"], second["ending"]), ("interrupted", "done"))
        self.assertEqual((first["generation"], second["generation"]), (1, 3), "each reply and the interruption move it on")
        self.assertTrue(second["warm"])

    async def test_p50_and_p95_are_kept_apart_per_route(self):
        with self.on():
            for i, (route, gap) in enumerate([("speaker", 300), ("speaker", 500), ("bluetooth", 900)]):
                await self.speak(f"turn {i}", f"r{i}")
                voice_trace.client(self.call, f"r{i}", {"speech_end": 0, "first_audible": gap}, "phone", route)
            groups = {(g["route"], g["start"]): g for g in voice_trace.summary("david")["groups"]}
        self.assertEqual(set(groups), {("speaker", "cold"), ("speaker", "warm"), ("bluetooth", "warm")},
                         "warm and cold turns are kept apart too")
        self.assertEqual(groups[("bluetooth", "warm")]["intervals"]["speech_end_to_audible_ms"]["p50"], 900)
        self.assertEqual(groups[("speaker", "warm")]["intervals"]["speech_end_to_audible_ms"]["p50"], 500)

    async def test_each_turn_goes_to_its_owners_account_and_the_summary_reads_only_the_asker(self):
        from core import accounts
        seen = []
        real = voice_trace._path
        with self.on(), patch.object(accounts, "account_for_owner", side_effect=lambda owner: f"acct-{owner}"), \
                patch.object(voice_trace, "_path", side_effect=lambda account: seen.append(account) or real(accounts.effective_account())):
            await self.speak("Is East Hall open?", "t1")
            voice_trace.summary("bea")
        self.assertEqual(seen[0], "acct-david", "the call owner's account, not whoever runs the process")
        self.assertEqual(seen[-1], "acct-bea", "the summary reads the asker's own account")

    async def test_marks_that_cannot_be_saved_do_not_fail_the_timing_route(self):
        with self.on(), patch.object(voice_trace, "_store", side_effect=PermissionError("in use")):
            posted = await self.client.post(f"/api/agent-calls/{self.call['id']}/timing", json={
                "request_id": "t1", "end_to_audio_ms": 300, "trace": {"speech_end": 0, "first_audible": 300}})
        self.assertEqual(posted.status_code, 200)
        self.assertNotIn("request_id", self.call["last_audio_timing"], "the saved call keeps its old fields only")

    async def test_a_broken_store_never_breaks_the_call(self):
        with self.on(), patch.object(voice_trace, "_store", side_effect=OSError("disk full")):
            events = await self.speak("Is East Hall open?", "t1")
        self.assertEqual(events[-1]["type"], "done")



class TurnOwnerTests(Harness):
    """Voice §2 (host feature voice_turn_state): one turn owner per call, and late interrupts that change nothing."""

    def state_on(self, on=True):
        return patch.object(host_features, "enabled", side_effect=lambda name: on and name == "voice_turn_state")

    async def test_off_the_view_is_unchanged(self):
        with self.state_on(False):
            self.assertNotIn("voice", calls.view(self.call))

    async def test_one_primary_state_from_listening_to_speaking_to_ended(self):
        with self.state_on():
            self.assertEqual(calls.view(self.call)["voice"], {"generation": 0, "state": "listening", "turn_id": None,
                                                             "floor": None, "tools": {"running": 0}, "ended_reason": None})
            FakeConversation.gate = asyncio.Event()
            stream = calls.turn(self.call, "Is East Hall open?", "t1")
            await anext(stream)
            voice = calls.view(self.call)["voice"]
            self.assertEqual((voice["state"], voice["turn_id"], voice["floor"]), ("speaking", "t1", self.call["agent_id"]))
            FakeConversation.gate.set()
            [event async for event in stream]
            self.assertEqual(calls.view(self.call)["voice"]["state"], "listening")
            calls.end(self.call)
            voice = calls.view(self.call)["voice"]
            self.assertEqual((voice["state"], voice["generation"]), ("ended", 2), "one reply, then the end")

    async def test_a_late_interrupt_from_an_older_generation_does_not_cut_the_new_reply(self):
        await self.speak("first", "t1")
        old = self.call["generation"]                    # the screen heard the first reply at this generation
        FakeConversation.gate = asyncio.Event()
        stream = calls.turn(self.call, "second", "t2")
        await anext(stream)
        late = await self.client.post(f"/api/agent-calls/{self.call['id']}/interrupt", json={"generation": old})
        self.assertEqual(late.json(), {"ok": True, "stale": True})
        FakeConversation.gate.set()
        events = [event async for event in stream]
        self.assertEqual(events[-1]["type"], "done", "the newer reply finished")
        self.assertFalse(self.call["messages"][-1].get("interrupted"))
        now = await self.client.post(f"/api/agent-calls/{self.call['id']}/interrupt", json={"generation": self.call["generation"]})
        self.assertEqual(now.json(), {"ok": True})
        plain = await self.client.post(f"/api/agent-calls/{self.call['id']}/interrupt", json={})
        self.assertEqual(plain.json(), {"ok": True}, "a client that sends no generation interrupts as before")

    async def test_a_reconnect_starts_a_new_generation_and_replays_nothing(self):
        url = f"/api/agent-calls/{self.call['id']}/reconnect"
        with self.state_on(False):
            self.assertEqual((await self.client.post(url)).status_code, 404, "not there with the feature off")
        await self.speak("Is East Hall open?", "t1")
        saved = list(self.call["messages"])
        with self.state_on():
            FakeConversation.gate = asyncio.Event()
            stream = calls.turn(self.call, "and the draft?", "t2")
            await anext(stream)
            before = self.call["generation"]
            body = (await self.client.post(url)).json()
            FakeConversation.gate.set()
            [event async for event in stream]
            self.assertEqual(body["voice"]["generation"], before + 1)
            self.assertEqual(self.call["messages"][:2], saved, "the earlier reply is kept, not redone")
            self.assertTrue(self.call["messages"][-1].get("interrupted"), "the old connection's reply stopped")
            again = [e async for e in calls.turn(self.call, "Is East Hall open?", "t1")]
            self.assertTrue(again[-1].get("replayed"), "a retried request is answered from the record, not run again")
            calls.end(self.call)
            self.assertEqual((await self.client.post(url)).status_code, 409, "an ended call cannot come back")

class GenerationOnEventsTests(Harness):
    async def test_every_reply_event_names_its_generation_from_the_first_audio(self):
        events = await self.speak("Is East Hall open?", "t1")
        first = self.call["generation"]
        self.assertTrue(all(e.get("generation") == first for e in events if e["type"] in ("text", "done")), events)
        events = await self.speak("And the draft?", "t2")
        self.assertEqual(events[0]["generation"], first + 1)


class CaptureAndTranscriptTests(Harness):
    """Voice §2 and §4 (host features voice_capture_state, voice_transcript_control): mute, route loss, End releases,
    and what is kept of a call's words."""

    def on(self, *names):
        return patch.object(host_features, "enabled", side_effect=lambda name: name in names)

    async def test_off_the_routes_are_not_found_and_the_view_is_unchanged(self):
        base = f"/api/agent-calls/{self.call['id']}"
        with self.on():
            self.assertEqual((await self.client.post(base + "/capture", json={"state": "muted"})).status_code, 404)
            self.assertEqual((await self.client.post(base + "/route", json={"event": "lost"})).status_code, 404)
            self.assertEqual((await self.client.delete(base + "/transcript")).status_code, 404)
            self.assertNotIn("transcript", calls.view(self.call))
        with self.on("voice_turn_state"):
            self.assertNotIn("capture", calls.view(self.call)["voice"])

    async def test_muted_outranks_listening_refuses_spoken_turns_and_end_releases(self):
        base = f"/api/agent-calls/{self.call['id']}"
        with self.on("voice_turn_state", "voice_capture_state"):
            voice = (await self.client.post(base + "/capture", json={"state": "muted"})).json()
            self.assertEqual((voice["state"], voice["capture"]), ("muted", "muted"))
            with self.assertRaises(Exception) as refused:
                await self.speak("Is East Hall open?", "t1")
            self.assertIn("Muted", str(getattr(refused.exception, "detail", refused.exception)))
            typed = [e async for e in calls.turn(self.call, "typed while muted", "t2", typed=True)]
            self.assertEqual(typed[-1]["type"], "done", "typing still works while muted")
            voice = (await self.client.post(base + "/route", json={"event": "lost"})).json()
            self.assertEqual(voice["playback"], "paused")
            self.assertEqual(calls.view(self.call)["voice"]["playback"], "paused", "nothing resumes on its own")
            self.assertEqual((await self.client.post(base + "/route", json={"event": "resume"})).json()["playback"],
                             "playing")
            self.assertEqual((await self.client.post(base + "/capture", json={"state": "loud"})).status_code, 422)
            calls.end(self.call)
            voice = calls.view(self.call)["voice"]
            self.assertEqual((voice["state"], voice["capture"], voice["playback"]), ("ended", "released", "released"))
            self.assertEqual((await self.client.post(base + "/capture", json={"state": "open"})).status_code, 409,
                             "an ended call's microphone never opens again")

    async def test_the_transcript_is_shown_as_kept_and_deleted_only_after_the_end(self):
        base = f"/api/agent-calls/{self.call['id']}"
        await self.speak("Is East Hall open?", "t1")
        with self.on("voice_transcript_control"):
            self.assertEqual(calls.view(self.call)["transcript"]["stored"], True)
            self.assertEqual((await self.client.delete(base + "/transcript")).status_code, 409)
            self.call["transcript_md"] = "you: Is East Hall open?"
            calls.end(self.call)
            info = (await self.client.delete(base + "/transcript")).json()
            self.assertEqual((info["stored"], info["kept"]), (False, "deleted"))
            self.assertNotIn("transcript_md", self.call)
            self.assertTrue(all(m["content"] == "" for m in self.call["messages"]))
            self.assertFalse(calls.view(self.call)["transcript"]["stored"])

    async def test_save_the_transcript_off_keeps_no_words_after_the_summary(self):
        base = f"/api/agent-calls/{self.call['id']}"
        await self.speak("Is East Hall open?", "t1")
        with self.on():
            self.assertEqual((await self.client.post(base + "/transcript", json={"keep": False})).status_code, 404)
        saved = []

        async def summary(call_, messages, max_tokens):
            yield "Asked whether East Hall is open."
        with self.on("voice_transcript_control"), patch.object(calls, "_summary_stream", summary), \
                patch.object(calls.session_manager, "upsert_call_summary",
                             lambda parent, ident, text, details=None: saved.append(details)):
            self.assertTrue(calls.view(self.call)["transcript"]["keep"], "kept unless switched off")
            info = (await self.client.post(base + "/transcript", json={"keep": False})).json()
            self.assertFalse(info["keep"])
            calls.end(self.call)
            self.assertEqual((await self.client.post(base + "/transcript", json={"keep": True})).status_code, 409)
            await calls.finalize(self.call)
            self.assertEqual(self.call["summary_state"], "saved")
            self.assertNotIn("transcript", saved[0])
            self.assertNotIn("lines", saved[0])
            self.assertIn("latency", saved[0])
            self.assertNotIn("transcript_md", self.call)
            self.assertNotIn("dialogue", self.call)
            self.assertFalse(calls.view(self.call)["transcript"]["stored"])
            await calls.finalize(self.call)          # a later update keeps the summary it had
            self.assertIn("East Hall", self.call["summary"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
