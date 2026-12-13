"""The six streamed call and bot-voice routes in both forms (Cloudflare plan U3, 2026-12-11).

A Cloudflare Tunnel holds back every answer that is not `text/event-stream` until it is complete. So a client that sends
`Accept: text/event-stream` gets the call's events as an event stream (`data: <json>` and a blank line each), and any
other client gets the same line-by-line JSON as before, byte for byte. Both forms must stream: the first event goes out
before the reply is finished.
Run: python scripts/test_call_streams.py
"""
import asyncio
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

DATA = tempfile.TemporaryDirectory(prefix="kairos-call-streams-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import httpx  # noqa: E402
from fastapi import FastAPI, Request  # noqa: E402

from core import call_streams  # noqa: E402
from core.middleware import require_user  # noqa: E402
from routes import bot_voice_routes, call_routes  # noqa: E402

SSE = "text/event-stream"
EVENTS = [{"type": "text", "text": "Hello there."}, {"type": "sentence", "text": "Hello there."}, {"type": "done"}]


def sse_events(body: str) -> list:
    """Read an event stream the way a client does: data lines, a blank line ends each event."""
    events, data = [], []
    for line in body.split("\n"):
        if not line:
            if data:
                events.append(json.loads("\n".join(data)))
            data = []
        elif line.startswith("data:"):
            data.append(line[6:] if line[5:6] == " " else line[5:])
    return events


def ndjson_events(body: str) -> list:
    return [json.loads(line) for line in body.split("\n") if line.strip()]


class AcceptTests(unittest.TestCase):
    def ask(self, accept):
        return call_streams.wants_event_stream(Request({"type": "http", "headers": [(b"accept", accept.encode())] if accept is not None else []}))

    def test_only_an_accept_that_lists_the_event_stream_gets_it(self):
        self.assertTrue(self.ask("text/event-stream"))
        self.assertTrue(self.ask("text/event-stream, application/x-ndjson;q=0.9"))
        self.assertTrue(self.ask("application/x-ndjson;q=0.9, TEXT/EVENT-STREAM"))
        self.assertFalse(self.ask("text/event-stream;q=0"))
        self.assertFalse(self.ask("application/x-ndjson"))
        self.assertFalse(self.ask("*/*"))
        self.assertFalse(self.ask(""))
        self.assertFalse(self.ask(None))


class RouteTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.call = {"id": "c1", "ended": False, "jobs": [{"task_id": "t1", "status": "done"}]}
        self.gate = asyncio.Event()

        async def events(*_args, **_kwargs):
            yield EVENTS[0]
            await self.gate.wait()        # the rest of the reply waits until the test has seen the first event
            for event in EVENTS[1:]:
                yield event

        async def pcm(*_args, **_kwargs):
            yield {"sample_rate": 24000}
            await self.gate.wait()
            yield {"audio": b"\x01\x00\x02\x00"}

        async def selection(_voice_id):
            return "kokoro", "af"

        app = FastAPI()
        app.include_router(call_routes.router)
        app.include_router(bot_voice_routes.router)
        app.dependency_overrides[require_user] = lambda: "david"
        self.patches = [
            patch.object(call_routes.calls, "require", lambda ident, user: self.call),
            patch.object(call_routes.calls, "turn", events),
            patch.object(call_routes.calls, "watch_events", events),
            patch.object(call_routes.calls, "open_with_reason", events),
            patch.object(call_routes.calls, "announce", events),
            patch.object(call_routes.calls, "view", lambda call: {"jobs": call["jobs"]}),
            patch.object(call_routes.calls, "work_line", lambda job: "The work is done."),
            patch.object(call_routes.call_voices, "pcm", pcm),
            patch.object(bot_voice_routes.voice, "selection", selection),
            patch.object(bot_voice_routes.voice, "private_text", lambda text: False),
            patch.object(bot_voice_routes.voice.call_voices, "pcm", pcm),
        ]
        for item in self.patches:
            item.start()
        self.app = app
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")

    async def asyncTearDown(self):
        await self.client.aclose()
        for item in self.patches:
            item.stop()

    ROUTES = [
        ("/api/agent-calls/c1/turn", {"text": "Hi", "request_id": "r1"}, "events"),
        ("/api/agent-calls/c1/watch", {}, "events"),
        ("/api/agent-calls/c1/opening", {}, "events"),
        ("/api/agent-calls/c1/work/t1/update", {}, "events"),
        ("/api/agent-calls/speak", {"text": "Hello there.", "model": "kokoro", "voice": "af"}, "audio"),
        ("/api/bot-voice/speak/block", {"text": "Hello there.", "voice_id": None}, "audio"),
    ]

    async def fetch(self, path, body, accept):
        """Drive the app's ASGI interface directly and watch each body chunk as it is sent. Returns the answer's status
        and headers, the body sent while the reply was still held open (proof it streams), and the whole body."""
        self.gate.clear()
        headers = [(b"content-type", b"application/json")] + ([(b"accept", accept.encode())] if accept else [])
        payload = json.dumps(body).encode()
        scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "POST", "scheme": "http",
                 "path": path, "raw_path": path.encode(), "query_string": b"", "headers": headers,
                 "client": ("127.0.0.1", 50000), "server": ("test", 80), "root_path": ""}
        sent, start, first, parts = asyncio.Event(), {}, [], []
        delivered = False

        async def receive():
            nonlocal delivered
            if not delivered:
                delivered = True
                return {"type": "http.request", "body": payload, "more_body": False}
            await asyncio.Event().wait()

        async def send(message):
            if message["type"] == "http.response.start":
                start.update(status=message["status"], headers={k.decode().lower(): v.decode() for k, v in message["headers"]})
            elif message["type"] == "http.response.body" and message.get("body"):
                parts.append(message["body"].decode())
                if not self.gate.is_set():
                    first.append(message["body"].decode())
                    sent.set()

        app_task = asyncio.create_task(self.app(scope, receive, send))
        await asyncio.wait_for(sent.wait(), 5)       # a body chunk went out while the reply is held
        self.gate.set()
        await asyncio.wait_for(app_task, 5)
        return start, "".join(first), "".join(parts)

    def expected(self, kind):
        if kind == "events":
            return EVENTS
        return [{"sample_rate": 24000}, {"audio": "AQACAA=="}, {"done": True}]

    async def test_old_clients_get_the_same_lines_as_before(self):
        for path, body, kind in self.ROUTES:
            for accept in (None, "application/x-ndjson", "*/*"):
                with self.subTest(path=path, accept=accept):
                    response, first, whole = await self.fetch(path, body, accept)
                    self.assertEqual(response["status"], 200)
                    self.assertEqual(response["headers"]["content-type"], "application/x-ndjson")
                    self.assertIn("no-store", response["headers"]["cache-control"])
                    expected = self.expected(kind)
                    # Byte for byte what the routes sent before U3: json.dumps per line (the voice routes write their own).
                    if kind == "events":
                        self.assertEqual(whole, "".join(json.dumps(e) + "\n" for e in expected))
                    self.assertEqual(ndjson_events(whole), expected)
                    self.assertEqual(ndjson_events(first), expected[:1], "the first line arrives before the reply ends")

    async def test_an_event_stream_when_asked(self):
        for path, body, kind in self.ROUTES:
            with self.subTest(path=path):
                response, first, whole = await self.fetch(path, body, call_streams.EVENT_STREAM + ", application/x-ndjson;q=0.9")
                self.assertEqual(response["status"], 200)
                self.assertTrue(response["headers"]["content-type"].startswith(SSE))
                self.assertEqual(response["headers"]["cache-control"], "no-store, no-transform")
                self.assertEqual(response["headers"]["x-accel-buffering"], "no")
                self.assertEqual(sse_events(whole), self.expected(kind))
                self.assertEqual(sse_events(first), self.expected(kind)[:1], "the first event arrives before the reply ends")
                self.assertTrue(all(line.startswith("data: ") for line in whole.split("\n") if line))

    async def test_errors_inside_the_stream_come_in_the_asked_form(self):
        async def failing(*_args, **_kwargs):
            raise RuntimeError("engine down")
            yield {}

        with patch.object(call_routes.call_voices, "pcm", failing):
            response = await self.client.post("/api/agent-calls/speak", json={"text": "Hi", "model": "m", "voice": "v"}, headers={"Accept": SSE})
            self.assertEqual(sse_events(response.text), [{"error": "Voice playback failed. Check the local voice engine and selected profile."}])
            response = await self.client.post("/api/agent-calls/speak", json={"text": "Hi", "model": "m", "voice": "v"})
            self.assertEqual(response.text, '{"error":"Voice playback failed. Check the local voice engine and selected profile."}\n')

    async def test_refusals_before_the_stream_stay_plain_json(self):
        self.call["ended"] = True
        response = await self.client.post("/api/agent-calls/c1/watch", json={}, headers={"Accept": SSE})
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.json()["detail"], "Call ended.")


if __name__ == "__main__":
    unittest.main()
