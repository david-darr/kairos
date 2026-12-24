"""The call setup card's "Stop download" (2.4.0; host feature chat_calls, off by default): a speech model's download
can be stopped, what has arrived is kept, and the next start carries on from there. No network: the download is a fake.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_speech_download_stop.py
"""
import asyncio
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch

DATA = tempfile.TemporaryDirectory(prefix="kairos-speech-stop-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import httpx  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from core import host_features, speech  # noqa: E402
from core.middleware import require_admin, require_user  # noqa: E402
from routes.speech_routes import router  # noqa: E402

app = FastAPI()
app.include_router(router)
app.dependency_overrides[require_user] = lambda: "david"
app.dependency_overrides[require_admin] = lambda: "david"

NAME = speech.CATALOG[0]["name"]
BODY = bytes(range(256)) * 40          # 10 240 bytes, in 1 024-byte pieces
PIECE = 1024


class FakeServer:
    """One file served in pieces. `ranges` False is a server that ignores Range and sends everything again."""
    def __init__(self, ranges=True, fail_at=None):
        self.ranges, self.fail_at, self.asked, self.gate = ranges, fail_at, [], None

    def client(self, **_):
        server = self

        class Response:
            def __init__(self, start): self.start = start; self.status_code = 206 if start else 200; self.headers = {"content-length": str(len(BODY) - start)}
            def raise_for_status(self): pass
            async def aiter_bytes(self, _size):
                for at in range(self.start, len(BODY), PIECE):
                    if server.fail_at is not None and at >= server.fail_at: raise OSError("connection lost")
                    if server.gate: await server.gate(at)
                    yield BODY[at:at + PIECE]

        class Stream:
            def __init__(self, headers): self.headers = headers or {}
            async def __aenter__(self):
                server.asked.append(self.headers.get("Range"))
                start = int(self.headers["Range"][6:-1]) if server.ranges and self.headers.get("Range") else 0
                return Response(start)
            async def __aexit__(self, *_): return False

        class Client:
            async def __aenter__(self): return self
            async def __aexit__(self, *_): return False
            def stream(self, _method, _url, headers=None): return Stream(headers)

        return Client()


def fake(server):
    return patch.object(speech, "httpx", types.SimpleNamespace(AsyncClient=server.client))


async def settle(name=NAME):
    for _ in range(400):
        if speech.get_download_progress(name).get("status") != "downloading": return speech.get_download_progress(name)
        await asyncio.sleep(0.005)
    raise AssertionError("the download never settled")


class StopTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.target = speech.model_path(NAME); self.part = self.target + ".part"
        for path in (self.target, self.part):
            if os.path.exists(path): os.remove(path)
        speech._download_progress.clear(); speech._stop_requested.clear()

    async def stop_after(self, server, pieces):
        async def gate(at):
            if at == pieces * PIECE: speech.stop_download(NAME)
            await asyncio.sleep(0)
        server.gate = gate
        with fake(server):
            speech.start_download(NAME)
            return await settle()

    async def test_a_download_with_no_stop_is_as_before(self):
        server = FakeServer()
        with fake(server):
            speech.start_download(NAME)
            done = await settle()
        self.assertEqual((done["status"], done["done"], done["completed"], done["total"]), ("done", True, len(BODY), len(BODY)))
        self.assertEqual(server.asked, [None], "a first download asks for the whole file")
        self.assertEqual(Path(self.target).read_bytes(), BODY); self.assertFalse(os.path.exists(self.part))

    async def test_stop_keeps_what_has_arrived_and_the_model_is_not_usable(self):
        stopped = await self.stop_after(FakeServer(), 3)
        self.assertEqual((stopped["status"], stopped.get("stopped"), stopped["done"], stopped["error"]), ("stopped", True, False, None))
        self.assertEqual(os.path.getsize(self.part), 3 * PIECE, "what arrived is kept in the .part file")
        self.assertFalse(os.path.exists(self.target), "a stopped download is never mistaken for a model")
        self.assertFalse(next(m for m in speech.list_models() if m["name"] == NAME)["downloaded"])

    async def test_the_next_start_carries_on_from_there(self):
        await self.stop_after(FakeServer(), 3)
        server = FakeServer()
        with fake(server):
            speech.start_download(NAME)
            first = speech.get_download_progress(NAME)
            self.assertEqual(first["status"], "downloading")
            done = await settle()
        self.assertEqual(server.asked, [f"bytes={3 * PIECE}-"], "only the rest is asked for")
        self.assertEqual((done["status"], done["completed"], done["total"]), ("done", len(BODY), len(BODY)), "progress counts the kept part")
        self.assertEqual(Path(self.target).read_bytes(), BODY, "the file is whole and in order")
        self.assertFalse(os.path.exists(self.part))

    async def test_a_server_that_ignores_ranges_starts_over(self):
        await self.stop_after(FakeServer(), 3)
        with fake(FakeServer(ranges=False)):
            speech.start_download(NAME)
            done = await settle()
        self.assertEqual((done["status"], done["completed"]), ("done", len(BODY)))
        self.assertEqual(Path(self.target).read_bytes(), BODY, "never the kept part followed by the whole file")

    async def test_a_failure_still_removes_the_part_and_stop_then_does_nothing(self):
        with fake(FakeServer(fail_at=2 * PIECE)):
            speech.start_download(NAME)
            failed = await settle()
        self.assertEqual(failed["status"], "error"); self.assertFalse(os.path.exists(self.part), "a failed download leaves nothing behind")
        self.assertFalse(speech.stop_download(NAME), "nothing is running")
        self.assertFalse(speech.stop_download("no-such-model"))
        self.assertEqual(speech._stop_requested, set(), "a stop with nothing running does not stop the next download")

    async def test_a_stop_does_not_reach_the_next_download(self):
        await self.stop_after(FakeServer(), 2)
        with fake(FakeServer()):
            speech.start_download(NAME)
            self.assertEqual((await settle())["status"], "done")


class RouteTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        speech._download_progress.clear(); speech._stop_requested.clear()

    async def asyncTearDown(self): await self.client.aclose()

    async def test_off_the_route_is_not_there(self):
        with patch.object(host_features, "enabled", lambda name: False):
            speech._download_progress[NAME] = {"status": "downloading", "completed": 0, "total": 0, "done": False, "error": None}
            answer = await self.client.post(f"/api/speech/models/{NAME}/stop")
            self.assertEqual((answer.status_code, answer.json()), (404, {"detail": "Not available on this Kairos."}))
            self.assertEqual(speech._stop_requested, set(), "and nothing is stopped")

    async def test_on_it_stops_a_running_download_and_says_whether_one_was_running(self):
        with patch.object(host_features, "enabled", lambda name: name == "chat_calls"):
            self.assertEqual((await self.client.post(f"/api/speech/models/{NAME}/stop")).json(), {"ok": True, "stopped": False})
            speech._download_progress[NAME] = {"status": "downloading", "completed": 0, "total": 0, "done": False, "error": None}
            self.assertEqual((await self.client.post(f"/api/speech/models/{NAME}/stop")).json(), {"ok": True, "stopped": True})
            self.assertEqual(speech._stop_requested, {NAME})

    async def test_only_an_administrator_may_stop_it(self):
        from fastapi import HTTPException
        def refuse(): raise HTTPException(403, "Administrators only.")
        app.dependency_overrides[require_admin] = refuse
        try:
            with patch.object(host_features, "enabled", lambda name: True):
                self.assertEqual((await self.client.post(f"/api/speech/models/{NAME}/stop")).status_code, 403)
        finally: app.dependency_overrides[require_admin] = lambda: "david"


if __name__ == "__main__":
    unittest.main()
