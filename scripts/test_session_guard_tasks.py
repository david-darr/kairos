"""A connection opened with a sign-in (core/middleware.py _SessionGuard) leaves no waiting task behind when its reader goes away, and
loses no message by it. Signing out ends it exactly as before.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_session_guard_tasks.py"""
import asyncio, gc, os, sys, tempfile, unittest
from pathlib import Path

os.environ["JARVIS_DATA_DIR"] = tempfile.mkdtemp(prefix="kairos-guard-")
os.environ["AUTH_ENABLED"] = "true"
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from core import middleware  # noqa: E402


class Guards(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.lost = []
        asyncio.get_running_loop().set_exception_handler(lambda _loop, info: self.lost.append(info["message"]))
        self.queue, self.sent = asyncio.Queue(), []

    def guard(self, kind="websocket", receive=None, hold=True):
        async def send(message): self.sent.append(message)
        made = middleware._SessionGuard({"type": kind}, receive or self.queue.get, send, "token", lambda: True)
        if hold: self.addCleanup(made.close)
        return made

    async def leave(self, guard):
        """The reader is stopped from outside, as when a page leaves in the middle of a streamed reply."""
        reader = asyncio.ensure_future(guard.receive()); await asyncio.sleep(.01)
        reader.cancel()
        with self.assertRaises(asyncio.CancelledError): await reader

    async def test_a_reader_that_goes_away_leaves_no_task_waiting(self):
        for kind in ("http", "websocket"):
            before = asyncio.all_tasks(); guard = self.guard(kind, hold=False); await self.leave(guard)
            guard.close(); await asyncio.sleep(0); await asyncio.sleep(0)
            self.assertEqual(asyncio.all_tasks() - before, set(), kind)
            del guard; gc.collect(); await asyncio.sleep(0)
        self.assertEqual(self.lost, [], "no 'Task was destroyed but it is pending!'")

    async def test_the_next_message_is_not_taken_by_a_reader_that_left(self):
        guard = self.guard(); await self.leave(guard)
        self.queue.put_nowait({"type": "websocket.receive", "text": "stop"})
        await asyncio.sleep(.01)
        self.assertEqual((await asyncio.wait_for(guard.receive(), 1))["text"], "stop")

    async def test_a_message_that_arrives_in_the_moment_of_leaving_is_kept_and_in_order(self):
        # Every place between "arrived" and "handed over" at which the reader can be stopped.
        for steps in range(6):
            guard = self.guard(); reader = asyncio.ensure_future(guard.receive()); await asyncio.sleep(.01)
            self.queue.put_nowait({"text": "one"}); self.queue.put_nowait({"text": "two"})
            for _ in range(steps): await asyncio.sleep(0)
            reader.cancel()
            got = [] if (await asyncio.gather(reader, return_exceptions=True))[0].__class__ is asyncio.CancelledError else [reader.result()["text"]]
            while len(got) < 2: got.append((await asyncio.wait_for(guard.receive(), 1))["text"])
            self.assertEqual(got, ["one", "two"], f"stopped after {steps} steps")

    async def test_signing_out_ends_it_as_before_and_a_kept_message_is_not_served(self):
        guard = self.guard(); reader = asyncio.ensure_future(guard.receive()); await asyncio.sleep(.01)
        middleware._sessions_ended(["token"])
        self.assertEqual(await asyncio.wait_for(reader, 1), {"type": "websocket.disconnect", "code": 4401})
        self.assertEqual([m["code"] for m in self.sent], [4401])
        self.queue.put_nowait({"text": "late"})
        self.assertEqual((await guard.receive())["type"], "websocket.disconnect")
        kept = 0
        for steps in range(6):
            guard = self.guard(receive=(queue := asyncio.Queue()).get); reader = asyncio.ensure_future(guard.receive()); await asyncio.sleep(.01)
            queue.put_nowait({"text": "one"})
            for _ in range(steps): await asyncio.sleep(0)
            reader.cancel(); await asyncio.gather(reader, return_exceptions=True)
            kept += guard.kept is not None
            middleware._sessions_ended(["token"]); await asyncio.sleep(.01)
            self.assertEqual((await guard.receive())["type"], "websocket.disconnect", "signed out comes before anything kept")
        self.assertGreater(kept, 0, "one of these really kept a message")

    async def test_an_answer_that_is_no_stream_still_goes_out_whole(self):
        guard = self.guard("http"); reader = asyncio.ensure_future(guard.receive()); await asyncio.sleep(.01)
        middleware._sessions_ended(["token"]); await asyncio.sleep(.02)
        self.assertFalse(reader.done(), "it waits for the connection, not for the sign-in")
        self.queue.put_nowait({"type": "http.disconnect"}); self.assertEqual((await asyncio.wait_for(reader, 1))["type"], "http.disconnect")
        stream = self.guard("http"); stream.streaming = True; reader = asyncio.ensure_future(stream.receive()); await asyncio.sleep(.01)
        middleware._sessions_ended(["token"]); self.assertEqual((await asyncio.wait_for(reader, 1))["type"], "http.disconnect")

    async def test_a_receive_that_fails_says_so(self):
        async def broken(): raise RuntimeError("gone")
        with self.assertRaisesRegex(RuntimeError, "gone"): await self.guard(receive=broken).receive()
        self.assertEqual(self.lost, [])


class OnARealServer(unittest.TestCase):
    """The same through uvicorn, signed in: pages that leave in the middle of a streamed reply."""

    def test_pages_that_leave_a_streamed_reply_leave_nothing_behind(self):
        import socket, threading, time
        import uvicorn
        from fastapi import FastAPI
        from fastapi.responses import StreamingResponse
        from core.auth import SESSION_COOKIE_NAME, auth_manager
        auth_manager.create_user("ana", "made-up-password-1", is_admin=True, first=True)
        token, lost, signed_in, loops = auth_manager.create_session("ana"), [], [], []
        app = FastAPI(); app.add_middleware(middleware.AccountContextMiddleware)

        @app.post("/stream")
        async def stream():
            loops.append(asyncio.get_running_loop()); loops[0].set_exception_handler(lambda _loop, info: lost.append(info["message"]))
            signed_in.append(bool(middleware._live_sessions.get(token)))

            async def lines():
                for _ in range(200):
                    yield b"{}\n"; await asyncio.sleep(.01)
            return StreamingResponse(lines(), media_type="application/x-ndjson")

        @app.get("/tidy")
        async def tidy(): return gc.collect() and len(lost)
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0)); port = probe.getsockname()[1]
        server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error", lifespan="off"))
        thread = threading.Thread(target=server.run, daemon=True); thread.start()
        try:
            while not server.started: time.sleep(.02)
            import httpx
            with httpx.Client(base_url=f"http://127.0.0.1:{port}", cookies={SESSION_COOKIE_NAME: token}) as page:
                for whole in (False, False, False, True, False):
                    with page.stream("POST", "/stream") as reply:
                        for n, _ in enumerate(reply.iter_lines()):
                            if n > 3 and not whole: break
                time.sleep(.3); page.get("/tidy"); page.get("/tidy")
        finally:
            server.should_exit = True; thread.join(10)
        self.assertEqual(signed_in, [True] * 5, "each one was a guarded connection")
        self.assertEqual(lost, [])


if __name__ == "__main__":
    unittest.main()
