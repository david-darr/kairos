"""Field report: "Task was destroyed but it is pending" logged after call replies (2.4.0 audit, Voice row 41).

asyncio keeps only a weak reference to a task; one started and never kept can be collected while it still waits, which
is exactly that message, and its work is lost. These tests start each call-path background task the way a call does,
drop every reference the test holds, collect garbage, and fail if asyncio reports a destroyed pending task.
No model, no audio. Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_call_tasks.py
"""
import asyncio
import gc
import logging
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

DATA = tempfile.TemporaryDirectory(prefix="kairos-call-tasks-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from services import agent_calls as calls, realtime_session  # noqa: E402


class Destroyed(logging.Handler):
    def __init__(self):
        super().__init__(); self.lines = []

    def emit(self, record):
        message = record.getMessage()
        if "Task was destroyed but it is pending" in message: self.lines.append(message[:300])


class Base(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.seen = Destroyed(); logging.getLogger("asyncio").addHandler(self.seen)
        self.addCleanup(logging.getLogger("asyncio").removeHandler, self.seen)

    async def collect(self):
        for _ in range(3):
            gc.collect(); await asyncio.sleep(0)


class WaitsForever:
    """A provider session whose send waits on something only the waiting task holds: collectable once nothing keeps it."""
    def __init__(self):
        self.started = 0

    async def push_text(self, text):
        self.started += 1
        await asyncio.get_running_loop().create_future()   # held only by this coroutine's own frame

    async def close(self):
        self.closed = True


class TypedIntoRealtimeCall(Base):
    async def test_a_typed_line_read_into_a_realtime_call_is_kept_until_it_is_said(self):
        call = {"id": "a" * 32, "realtime": True, "ended": False, "messages": [], "owner": "someone"}
        session = WaitsForever()
        with patch.dict(realtime_session.SESSIONS, {call["id"]: session}), patch.object(calls, "_save", lambda c: None):
            self.assertTrue(calls.text_into_call(call, "Move it to Thursday"))
            await asyncio.sleep(0)
            self.assertEqual(session.started, 1)
            await self.collect()
            self.assertEqual(self.seen.lines, [], "the push to the realtime voice was collected while pending")
            pending = [t for t in calls._jobs if not t.done()]
            self.assertTrue(pending, "the push is held by the call's own task set")
            for task in pending: task.cancel()
            await asyncio.sleep(0)
            self.assertFalse(any(not t.done() for t in calls._jobs))


class RealtimeSocketDrop(Base):
    async def test_closing_after_a_dropped_provider_socket_is_kept_until_it_finishes(self):
        session = realtime_session.RealtimeSession.__new__(realtime_session.RealtimeSession)
        session.tasks = set()
        gate = asyncio.get_running_loop().create_future()

        async def slow_close():
            await gate
        session.close = slow_close
        session._closing_after_drop()
        await self.collect()
        self.assertEqual(self.seen.lines, [])
        self.assertEqual(len(session.tasks), 1)
        gate.set_result(None); await asyncio.sleep(0); await asyncio.sleep(0)
        self.assertEqual(session.tasks, set())


class SpeechModelDownload(Base):
    async def test_a_voice_download_is_held_until_it_ends(self):
        from core import speech
        gate = asyncio.get_running_loop().create_future()

        async def slow(name, url):
            await gate
        name = speech.CATALOG[0]["name"]
        with patch.object(speech, "_run_download", slow):
            speech.start_download(name)
            await self.collect()
            self.assertEqual(self.seen.lines, [])
            self.assertEqual(len(speech._downloads), 1)
            gate.set_result(None); await asyncio.sleep(0); await asyncio.sleep(0)
            self.assertEqual(speech._downloads, set())
        speech._download_progress.pop(name, None)


if __name__ == "__main__":
    unittest.main(verbosity=2)
