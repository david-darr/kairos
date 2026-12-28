"""Queue a context rebuild, with Undo (E16; services/chat_context_queue.py; host feature context_rebuild_queue).
Fake models only: no network, no model call.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_context_queue.py
"""
import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-context-queue-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ.pop("AUTH_ENABLED", None)
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import scripts.no_real_models  # noqa: E402,F401  (a real model's program is refused)

import httpx  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from core import chat_tasks, host_features, model_endpoints  # noqa: E402
from core.middleware import require_user  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from core import session_manager_store as store  # noqa: E402
from routes import session_routes  # noqa: E402
from services import chat_context_queue as queue, chat_service  # noqa: E402

app = FastAPI()
app.include_router(session_routes.router)
API = {"id": "api-1", "kind": "api", "name": "Api", "model": "gpt-test", "base_url": "http://x"}
LOCAL = {"id": "local-1", "kind": "local", "name": "Local", "model": "small", "num_ctx": 8192}
CLIS = [({"id": "claude", "kind": "claude_cli", "name": "Claude", "model": "sonnet"}, "claude_session_id"),
        ({"id": "codex", "kind": "codex_cli", "name": "Codex", "model": "gpt-test"}, "codex_thread_id"),
        ({"id": "agy", "kind": "antigravity_cli", "name": "Antigravity", "model": "gemini-test"}, "antigravity_conversation_id")]
RESULT = "old log line " * 400


class Engine:
    """A connected model that answers and keeps what it was sent."""
    def __init__(self): self.closed = False
    async def disconnect(self): self.closed = True


class Base(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)
        self.addCleanup(app.dependency_overrides.clear)
        self.on = {queue.FEATURE}
        real = host_features.enabled
        flags = patch.object(host_features, "enabled", side_effect=lambda n: n in self.on or (n != queue.FEATURE and real(n)))
        flags.start(); self.addCleanup(flags.stop)
        found = {e["id"]: e for e in (API, LOCAL, *[c for c, _ in CLIS])}
        ends = patch.object(model_endpoints, "get_endpoint", side_effect=found.get)
        ends.start(); self.addCleanup(ends.stop)
        # Any summary or model call is a failure: a queued rebuild makes none.
        for built in ("_build_brain", "_words_only"):
            calls = patch.object(chat_service, built, side_effect=AssertionError("a model was called"))
            calls.start(); self.addCleanup(calls.stop)
        chat_service._brains.clear(); self.addCleanup(chat_service._brains.clear)

    def chat(self, endpoint, thread=None, turns=8, used=40000, results=True, owner=None):
        sid = session_manager.create_session("queue", owner_user=owner)["id"]
        session_manager.set_model_endpoint(sid, endpoint["id"])
        for i in range(turns):
            session_manager.append_message(sid, "user", f"question {i}")
            rounds = {"tool_rounds": {"endpoint_id": endpoint["id"], "messages": [
                {"role": "assistant", "content": None, "tool_calls": [{"id": f"c{i}", "function": {"name": "read_file", "arguments": "{}"}}]},
                {"role": "tool", "tool_call_id": f"c{i}", "content": RESULT}]}} if results else None
            session_manager.append_message(sid, "assistant", f"answer {i}", extra=rounds)
        doc = store.get_session(sid)
        doc["context_state"] = {"used_tokens": used, "capacity_tokens": 200000, "percent": used / 2000}
        if thread:
            doc[thread] = "thread-1"
        store.save_session(doc)
        return sid

    def url(self, sid): return f"/api/sessions/{sid}/context/rebuild"
    async def get(self, sid): return (await self.client.get(self.url(sid))).json()
    async def confirm(self, sid, revision=None):
        return await self.client.post(self.url(sid), json={"revision": revision or (await self.get(sid))["revision"]})

    def sent(self, sid): return str(chat_service.ExternalBrain._seed(session_manager.effective_messages(sid), API["id"]))


class Queue(Base):
    async def test_on_by_default_and_off_changes_nothing(self):
        self.assertIs(host_features.FEATURES[queue.FEATURE], True)
        sid = self.chat(API)
        await self.confirm(sid)
        self.on.clear()
        for call in (self.client.get(self.url(sid)), self.client.delete(self.url(sid)),
                     self.client.post(self.url(sid), json={"revision": "x"})):
            self.assertEqual((await call).status_code, 404)
        before = self.sent(sid)
        self.assertFalse(await queue.apply(sid))
        self.assertEqual(self.sent(sid), before)

    async def test_preview_is_read_only_and_an_estimate(self):
        sid = self.chat(API)
        before = store.get_session(sid)
        got = await self.get(sid)
        self.assertEqual(store.get_session(sid), before)
        self.assertTrue(got["available"] and got["estimated"] and not got["queued"])
        self.assertEqual((got["kind"], got["current"], got["request"]), ("trim", 40000, "question 7"))
        self.assertLess(got["projected"], 40000)
        self.assertGreater(got["results"], 0)
        self.assertGreaterEqual(got["messages_kept"], 2)
        self.assertNotIn("old log line", str(got))

    async def test_queued_until_the_next_message_then_older_results_go_as_one_line(self):
        for endpoint in (API, LOCAL):
            with self.subTest(endpoint["kind"]):
                sid = self.chat(endpoint)
                saved = store.get_session(sid)["messages"]
                preview = await self.get(sid)
                answer = await self.confirm(sid, preview["revision"])
                self.assertEqual((answer.status_code, answer.json()["queued"]), (200, True))
                self.assertIsNone(store.get_session(sid).get("tool_prune_before_ts"), "nothing happens before the next message")
                engine = chat_service._brains[sid] = Engine()
                self.assertTrue(await queue.apply(sid))
                sent = str(session_manager.effective_messages(sid))
                self.assertEqual(sent.count("Older tool result cleared"), preview["results"])
                self.assertIn(RESULT, sent, "the recent results stay whole")
                self.assertEqual(store.get_session(sid)["messages"], saved, "what is saved is not changed")
                self.assertTrue(engine.closed)
                self.assertFalse((await self.get(sid))["queued"])
                self.assertIsNone(store.get_session(sid).get("context_state"), "the reply measures the new size")
                self.assertFalse(await queue.apply(sid), "one change, once")

    async def test_every_sign_in_tool_starts_from_the_saved_chat(self):
        for endpoint, thread in CLIS:
            with self.subTest(endpoint["kind"]):
                sid = self.chat(endpoint, thread)
                got = await self.get(sid)
                self.assertEqual((got["kind"], got["available"], got["projected"]), ("fresh", True, None))
                self.assertGreater(got["conversation_tokens"], 0)
                await self.confirm(sid)
                self.assertEqual(store.get_session(sid)[thread], "thread-1")
                self.assertTrue(await queue.apply(sid))
                self.assertIsNone(store.get_session(sid)[thread])
                self.assertFalse((await self.get(sid))["available"], "it starts fresh already")

    async def test_it_waits_for_a_command_still_running_in_the_chat(self):
        """The rebuild closes a Claude Code chat's session, and what the model left running there ends with it (AR17)."""
        endpoint, thread = CLIS[0]
        sid = self.chat(endpoint, thread)
        self.addCleanup(chat_tasks.forget, sid)
        engine = chat_service._brains[sid] = Engine()
        work = lambda *tasks: chat_tasks.claude_message(sid, SimpleNamespace(subtype="background_tasks_changed", data={"tasks": list(tasks)}))
        work({"task_id": "dev", "task_type": "local_bash", "description": "npm run dev"})
        self.assertEqual((await self.get(sid))["waits_for"], 1, "the preview says so")
        self.assertEqual((await self.confirm(sid)).json()["waits_for"], 1)
        self.assertFalse(await queue.apply(sid))
        self.assertFalse(engine.closed, "the command keeps its session")
        self.assertEqual(store.get_session(sid)[thread], "thread-1")
        self.assertTrue((await self.get(sid))["queued"], "it stays queued")
        self.assertEqual((await self.client.delete(self.url(sid))).json(), {"queued": False}, "Undo while it waits")
        self.assertFalse((await self.get(sid))["queued"])
        self.assertFalse(await queue.apply(sid))
        self.assertEqual((await self.confirm(sid)).json()["queued"], True, "and it can be queued again")
        work()                                                 # the command ended: Claude Code no longer names it
        self.assertEqual((await self.get(sid))["waits_for"], 0)
        self.assertTrue(await queue.apply(sid))
        self.assertTrue(engine.closed)
        self.assertIsNone(store.get_session(sid)[thread])

    async def test_it_waits_for_work_that_moved_to_the_background_later(self):
        sid = self.chat(*CLIS[0])
        self.addCleanup(chat_tasks.forget, sid)
        engine = chat_service._brains[sid] = Engine()
        await self.confirm(sid)
        started = type("TaskStartedMessage", (), {})()
        started.task_id, started.data = "helper", {"task_type": "local_agent", "description": "Survey"}
        chat_tasks.claude_message(sid, started)
        chat_tasks.claude_message(sid, SimpleNamespace(subtype="background_tasks_changed", data={"tasks": [
            {"task_id": "helper", "task_type": "local_agent", "description": "Survey"}]}))
        self.assertFalse(await queue.apply(sid))
        self.assertFalse(engine.closed)

    async def test_compact_keeps_the_session_until_its_running_work_is_done(self):
        """Compact saves its summary at once; closing the session, which would end that work, waits like a rebuild (AR20)."""
        endpoint, thread = CLIS[0]
        write = patch.object(chat_service, "_write_summary", return_value=("Notes so far.", None))
        write.start(); self.addCleanup(write.stop)
        def chat(task):
            sid = self.chat(endpoint, thread)
            self.addCleanup(chat_tasks.forget, sid)
            if task:
                list_work(sid, {"task_id": "dev", "task_type": "local_bash", "description": "npm run dev"})
            return sid, chat_service._brains.setdefault(sid, Engine())
        list_work = lambda sid, *tasks: chat_tasks.claude_message(sid, SimpleNamespace(subtype="background_tasks_changed", data={"tasks": list(tasks)}))
        sid, engine = chat(task=False)
        self.assertEqual((await chat_service.compact_session(sid))["waits_for"], 0)
        self.assertTrue(engine.closed, "nothing runs: at once, as before")
        self.assertFalse((await self.get(sid))["queued"])

        sid, engine = chat(task=True)
        self.assertEqual((await chat_service.compact_session(sid))["waits_for"], 1)
        self.assertFalse(engine.closed, "the command keeps its session")
        self.assertEqual(len(store.get_session(sid)["compactions"]), 1, "the summary is saved")
        self.assertFalse(await queue.apply(sid))
        session_manager.set_claude_session(sid, "thread-1", len(store.get_session(sid)["messages"]))   # a message in between
        list_work(sid)
        self.assertTrue(await queue.apply(sid))
        self.assertTrue(engine.closed)
        self.assertIsNone(store.get_session(sid)[thread], "the old thread, with everything in it, is not resumed")
        self.assertIn("Notes so far.", str(session_manager.effective_messages(sid)))

        # Another model was picked meanwhile: it starts from the summary anyway, and nothing else of the chat is trimmed.
        sid, engine = chat(task=True)
        await chat_service.compact_session(sid)
        list_work(sid)
        session_manager.set_model_endpoint(sid, API["id"])
        await queue.apply(sid)
        self.assertIsNone(store.get_session(sid).get("tool_prune_before_ts"))
        self.assertFalse((await self.get(sid))["queued"])

        # A rebuild the person queued before stays theirs; with the queue off, Compact closes the session as it always did.
        sid, engine = chat(task=True)
        await self.confirm(sid)
        mark = store.get_session(sid)[queue.KEY]
        await chat_service.compact_session(sid)
        self.assertEqual(store.get_session(sid)[queue.KEY], mark)
        self.on.clear()
        sid, engine = chat(task=True)
        self.assertEqual((await chat_service.compact_session(sid))["waits_for"], 0)
        self.assertTrue(engine.closed)

    async def test_undo_before_it_starts_and_not_after(self):
        sid = self.chat(API)
        await self.confirm(sid)
        self.assertEqual((await self.client.delete(self.url(sid))).json(), {"queued": False})
        before = self.sent(sid)
        self.assertFalse(await queue.apply(sid))
        self.assertEqual(self.sent(sid), before)
        await self.confirm(sid)
        await queue.apply(sid)
        late = await self.client.delete(self.url(sid))
        self.assertEqual(late.status_code, 409)
        self.assertIn("has started", late.json()["detail"])

    async def test_a_new_message_makes_the_preview_old(self):
        sid = self.chat(API)
        old = (await self.get(sid))["revision"]
        session_manager.append_message(sid, "user", "one more thing")
        self.assertEqual((await self.confirm(sid, old)).status_code, 409)
        self.assertFalse((await self.get(sid))["queued"])
        self.assertEqual((await self.confirm(sid)).status_code, 200)

    async def test_nothing_to_leave_out_is_not_offered(self):
        for sid in (self.chat(API, results=False), self.chat(CLIS[0][0]), self.chat(CLIS[0][0], CLIS[0][1], used=10)):
            self.assertFalse((await self.get(sid))["available"])
            self.assertEqual((await self.confirm(sid)).status_code, 409)
        empty = session_manager.create_session("empty")["id"]
        self.assertFalse((await self.get(empty))["available"])

    async def test_asking_twice_is_one_change_and_it_is_kept_on_disk(self):
        sid = self.chat(API)
        await self.confirm(sid)
        mark = store.get_session(sid)[queue.KEY]
        self.assertEqual((await self.confirm(sid, "anything")).status_code, 200)
        self.assertEqual(store.get_session(sid)[queue.KEY], mark)

    async def test_someone_elses_chat_is_not_found(self):
        from core.auth import auth_manager
        sid = self.chat(API, owner="ana")
        app.dependency_overrides[require_user] = lambda: "ben"
        with patch.object(auth_manager, "is_admin", return_value=False):
            for call in (self.client.get(self.url(sid)), self.client.delete(self.url(sid)),
                         self.client.post(self.url(sid), json={"revision": "x"})):
                self.assertEqual((await call).status_code, 404)

    async def test_a_failure_never_holds_the_message_up(self):
        sid = self.chat(API)
        await self.confirm(sid)
        with patch.object(session_manager, "prune_tool_results", side_effect=RuntimeError("disk")), self.assertLogs(queue.logger, "ERROR"):
            self.assertFalse(await queue.apply(sid))


class Turns(Base):
    """Both ways a message goes in apply it, before the model is connected."""
    async def test_both_kinds_of_turn(self):
        class Stop(Exception):
            pass
        for start in (lambda sid: chat_service._send_message(sid, "next"),
                      lambda sid: anext(chat_service._stream_message(sid, "next"))):
            sid = self.chat(CLIS[0][0], "claude_session_id")
            await self.confirm(sid)
            seen = {}

            async def connect(session_id, *args, **kwargs):
                seen["thread"] = store.get_session(session_id)["claude_session_id"]
                raise Stop

            with patch.object(chat_service, "_turn_brain", side_effect=connect):
                with self.assertRaises(Stop):
                    await start(sid)
            self.assertIsNone(seen["thread"])
            self.assertNotIn(queue.KEY, store.get_session(sid))


if __name__ == "__main__":
    unittest.main()
