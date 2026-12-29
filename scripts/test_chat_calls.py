"""2.4.0 step D: a call in a Chats session on the bot call engine (host feature chat_calls).
No model, no audio. Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_chat_calls.py
"""
import asyncio
import os
import sys
import tempfile
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

DATA = tempfile.TemporaryDirectory(prefix="kairos-chat-calls-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import httpx  # noqa: E402
from fastapi import FastAPI, HTTPException  # noqa: E402
from core import host_features  # noqa: E402
from core.middleware import require_user  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes.call_routes import router  # noqa: E402
from services import agent_calls as calls, chat_live  # noqa: E402
from services.agent_service import agent_service  # noqa: E402

app = FastAPI()
app.include_router(router)
app.dependency_overrides[require_user] = lambda: "david"


class FakeConversation:
    reply = "East Hall is open."

    def __init__(self, *args): pass
    async def close(self): pass

    async def stream(self, messages, max_tokens=320):
        FakeConversation.seen = messages
        yield FakeConversation.reply


def flag(on=True):
    return patch.object(host_features, "enabled", side_effect=lambda name: on and name == "chat_calls")


class Harness(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        calls._calls.clear(); calls._locks.clear(); calls._turns.clear(); calls._conversations.clear()
        FakeConversation.reply = "East Hall is open."
        self.temp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.packets = []
        for p in (patch.object(calls, "ROOT", Path(self.temp.name)), patch.object(calls, "Conversation", FakeConversation),
                  patch.object(calls, "schedule_summary", lambda call: None),
                  patch.object(chat_live, "broadcast_owner", lambda packet: self.packets.append(packet))):
            p.start(); self.addCleanup(p.stop)
        self.chat = session_manager.create_session(owner_user="david")["id"]
        session_manager.append_message(self.chat, "user", "Earlier typed question")
        session_manager.append_message(self.chat, "assistant", "Earlier typed answer")
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)

    def start(self):
        return calls.require(calls.start(self.chat, "", "fast", "small", "david")["id"], "david")

    async def speak(self, call, text, request_id, typed=False):
        return [event async for event in calls.turn(call, text, request_id, typed=typed)]


class StartTests(Harness):
    async def test_off_a_chats_call_is_refused_as_before(self):
        with flag(False):
            with self.assertRaises(HTTPException) as refused:
                calls.start(self.chat, "", "fast", "small", "david")
        self.assertEqual(refused.exception.status_code, 404)

    async def test_off_the_route_refuses_a_call_with_no_bot(self):
        with flag(False):
            answer = await self.client.post("/api/agent-calls", json={"parent_id": self.chat, "endpoint_id": "fast"})
        self.assertEqual(answer.status_code, 404)

    async def test_on_a_chats_call_starts_as_kairos(self):
        with flag():
            answer = await self.client.post("/api/agent-calls", json={"parent_id": self.chat, "endpoint_id": "fast", "model": "small"})
        self.assertEqual(answer.status_code, 200, answer.text)
        call = calls.require(answer.json()["id"], "david")
        self.assertTrue(call["chat_call"])
        self.assertEqual(call["agent_id"], "")

    async def test_on_a_bot_chat_still_needs_its_own_bot(self):
        agent = agent_service.create("Voice " + uuid.uuid4().hex[:8], endpoint_id=None)
        from core import session_manager_store as store
        value = session_manager.get_session(self.chat); value["agent_id"] = agent["id"]; store.save_session(value)
        with flag():
            with self.assertRaises(HTTPException):
                calls.start(self.chat, "", "fast", "small", "david")
            other = agent_service.create("Other " + uuid.uuid4().hex[:8], endpoint_id=None)
            with self.assertRaises(HTTPException):
                calls.start(self.chat, other["id"], "fast", "small", "david")
            self.assertFalse(calls.start(self.chat, agent["id"], "fast", "small", "david").get("chat_call"))

    async def test_on_a_chats_call_cannot_answer_a_ring(self):
        with flag():
            with self.assertRaises(HTTPException) as refused:
                calls.start(self.chat, "", "fast", "small", "david", ring_id="a" * 32)
        self.assertEqual(refused.exception.status_code, 409)

    async def test_another_persons_chat_is_not_found(self):
        with flag():
            with self.assertRaises(HTTPException) as refused:
                calls.start(self.chat, "", "fast", "small", "someone-else")
        self.assertEqual(refused.exception.status_code, 404)


class LineTests(Harness):
    async def test_what_is_said_is_written_into_the_chat_as_it_is_said(self):
        with flag():
            call = self.start()
            events = await self.speak(call, "Is East Hall open?", "t1")
        self.assertEqual(events[-1]["type"], "done")
        messages = session_manager.get_session(self.chat)["messages"]
        said = [m for m in messages if m.get("call_id") == call["id"]]
        self.assertEqual([(m["role"], m["content"]) for m in said],
                         [("user", "Is East Hall open?"), ("assistant", "East Hall is open.")])
        self.assertTrue(all(m.get("call_line") for m in said))
        lines = [p for p in self.packets if p["type"] == "call_line"]
        self.assertEqual([p["message"]["role"] for p in lines], ["user", "assistant"])
        self.assertEqual(lines[0]["sessionId"], self.chat)
        self.assertEqual(lines[0]["callId"], call["id"])

    async def test_a_line_that_repeats_finished_work_says_so(self):
        """The chat's own answer shows the work; the spoken line is saved for the model and marked, so no screen lists both."""
        with flag():
            call = self.start()
            line = "That's done: Garden list. Beans go in the second bed."
            events = [e async for e in calls.announce(call, line, "work:x", work_result=True)]
            await self.speak(call, "Thank you", "t1")
        self.assertTrue(events[0]["work_result"])
        said = [m for m in session_manager.get_session(self.chat)["messages"] if m.get("call_id") == call["id"]]
        self.assertEqual([(m["role"], bool(m.get("work_result"))) for m in said], [("assistant", True), ("user", False), ("assistant", False)])
        sent = [p["message"] for p in self.packets if p["type"] == "call_line"]
        self.assertEqual([bool(m.get("work_result")) for m in sent], [True, False, False])

    async def test_the_voice_hears_the_chat_but_not_its_own_lines_twice(self):
        with flag():
            call = self.start()
            await self.speak(call, "First thing", "t1")
            await self.speak(call, "Second thing", "t2")
        system = FakeConversation.seen[0]["content"]
        self.assertIn("Your name: Kairos.", system)
        self.assertIn("Earlier typed answer", system)
        self.assertNotIn("First thing", system)   # in the call's own recent turns, not repeated as chat context

    async def test_a_typed_line_is_marked_typed(self):
        with flag():
            call = self.start()
            answer = await self.client.post(f"/api/agent-calls/{call['id']}/turn", json={"text": "Look at the draft", "request_id": "t9", "typed": True})
        self.assertEqual(answer.status_code, 200)
        said = [m for m in session_manager.get_session(self.chat)["messages"] if m.get("call_id") == call["id"]]
        self.assertTrue(said[0].get("typed"))
        self.assertTrue(call["messages"][0].get("typed"))
        self.assertIn("(typed)", calls.transcript_markdown(call))

    async def test_a_bot_call_writes_no_lines_into_its_chat(self):
        agent = agent_service.create("Voice " + uuid.uuid4().hex[:8], endpoint_id=None)
        from core import session_manager_store as store
        value = session_manager.get_session(self.chat); value["agent_id"] = agent["id"]; store.save_session(value)
        with flag():
            call = calls.require(calls.start(self.chat, agent["id"], "fast", "small", "david")["id"], "david")
            await self.speak(call, "Hello", "t1")
        self.assertFalse([m for m in session_manager.get_session(self.chat)["messages"] if m.get("call_id")])

    async def test_transcript_lines_carry_time_who_and_typed_and_survive_the_summary(self):
        with flag():
            call = self.start()
            await self.speak(call, "Is East Hall open?", "t1")
            await self.speak(call, "Thanks", "t2", typed=True)
        lines = calls.transcript_lines(call)
        self.assertEqual([l["who"] for l in lines], ["you", "kairos", "you", "kairos"])
        self.assertTrue(lines[2]["typed"])
        self.assertTrue(all(isinstance(l["at"], int) for l in lines))
        call["messages"] = []
        self.assertEqual(len(calls.transcript_lines(call)), 4)
        self.assertEqual(len(calls.call_details(call, [])["lines"]), 4)

    async def test_the_summary_is_one_call_ended_card_in_the_chat(self):
        with flag():
            call = self.start()
            await self.speak(call, "Is East Hall open?", "t1")
            calls.end(call)
        with patch.object(calls, "_summary_stream", lambda call, messages, max_tokens: _agen("We checked East Hall. It is open.")):
            await calls.finalize(call)
        cards = [m for m in session_manager.get_session(self.chat)["messages"] if m.get("call_summary_id") == call["id"]]
        self.assertEqual(len(cards), 1)
        details = cards[0]["call_details"]
        self.assertIn("lines", details)
        self.assertIsNotNone(details["seconds"])
        self.assertIn("**Kairos:**", details["transcript"])


async def _agen(text):
    yield text


class WorkTests(Harness):
    async def test_work_runs_as_the_chats_own_turn_on_the_spoken_message(self):
        started = {}
        def fake_start(session_id, text, attachment_ids, is_admin, reference_context, references, **kw):
            started.update(session_id=session_id, text=text, **kw)
            return {"turn_id": "turnone"}
        with flag(), patch.object(chat_live, "start", fake_start), patch.object(chat_live, "is_processing", lambda sid: False), \
                patch.object(calls, "_watch_chat_turn", lambda call, job: asyncio.sleep(0)):
            call = self.start()
            FakeConversation.reply = 'On it. <kairos-work>{"title":"Fix the draft","request":"Fix the draft heading"}</kairos-work>'
            events = await self.speak(call, "Please fix the draft heading", "t1")
        jobs = [e for e in events if e["type"] == "job"]
        self.assertEqual(len(jobs), 1, events)
        self.assertEqual(started["session_id"], self.chat)
        self.assertEqual(started["user"], "david")
        spoken = next(i for i, m in enumerate(session_manager.get_session(self.chat)["messages"])
                      if m.get("call_id") == call["id"] and m["role"] == "user")
        self.assertEqual(started["accepted_index"], spoken)
        self.assertIs(started["question_shown"], True, "their own words stand in the chat, so no window draws the request")
        self.assertIn("voice call", started["turn_note"])
        self.assertEqual(jobs[0]["job"]["kind"], "chat_turn")

    async def test_work_is_refused_while_the_chat_is_busy(self):
        with flag(), patch.object(chat_live, "is_processing", lambda sid: True):
            call = self.start()
            with self.assertRaises(HTTPException) as refused:
                calls.delegate(call, "Fix", "Fix it", "k1")
        self.assertEqual(refused.exception.status_code, 409)
        self.assertEqual(call.get("silent_tools"), 0)

    async def test_a_chat_turn_job_reads_its_status_and_result_from_the_chat(self):
        with flag():
            call = self.start()
        job = {"task_id": "turn-x", "turn_id": "x", "kind": "chat_turn", "title": "Fix", "key": "k",
               "after": len(session_manager.get_session(self.chat)["messages"])}
        call["jobs"].append(job)
        with patch.object(chat_live, "current_turn", lambda sid: {"turn_id": "x", "status": "processing"}):
            self.assertEqual(calls.view(call)["jobs"][0]["status"], "running")
        session_manager.append_message(self.chat, "assistant", "Fixed the heading.")
        with patch.object(chat_live, "current_turn", lambda sid: None):
            done = calls.view(call)["jobs"][0]
        self.assertEqual(done["status"], "done")
        self.assertEqual(done["result"], "Fixed the heading.")
        with patch.object(chat_live, "stop_turn", lambda sid, tid: "stopping"), \
                patch.object(chat_live, "current_turn", lambda sid: None):
            self.assertTrue(calls.stop_work(call, "turn-x")["stopping"])

    async def test_the_transcript_has_one_quiet_line_for_the_work_where_it_started(self):
        with flag():
            call = self.start()
            await self.speak(call, "Please fix the draft heading", "t1")
        job = {"task_id": "turn-x", "turn_id": "x", "kind": "chat_turn", "title": "Fix the draft", "key": "k", "at": 0,
               "after": len(session_manager.get_session(self.chat)["messages"])}
        call["jobs"].append(job)
        session_manager.append_message(self.chat, "assistant", "Fixed.", extra={"work": {"steps": [
            {"kind": "terminal", "title": "git diff"}, {"kind": "read", "title": "draft.md"}, {"kind": "terminal", "title": "npm test"}]}})
        with patch.object(chat_live, "current_turn", lambda sid: None):
            lines = calls.transcript_lines(call)
        self.assertEqual([line["who"] for line in lines], ["you", "kairos", "work"], lines)
        work = lines[-1]
        self.assertEqual((work["title"], work["status"], work["commands"], work["steps"]), ("Fix the draft", "done", 2, 3))
        self.assertTrue(all(isinstance(line["at"], int) for line in lines), lines)


class FeatureTests(Harness):
    async def test_the_page_reads_whether_a_chat_can_take_a_call(self):
        with flag(False):
            self.assertEqual((await self.client.get("/api/agent-calls/features")).json(), {"chat_calls": False})
        with flag():
            self.assertEqual((await self.client.get("/api/agent-calls/features")).json(), {"chat_calls": True})


if __name__ == "__main__":
    unittest.main()
