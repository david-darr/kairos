"""Restart to update from another device (host feature remote_update; services/remote_update.py). All fakes: nothing is
downloaded, installed or restarted. What this proves: off, the routes say so and nothing is handed to the shell; only an
admin asks; the version must be the one the shell reported; replies, tasks and calls refuse it by name; the restart is
handed out once, waits while work is going, and is forgotten after a while; the shell's route needs this computer and the
shell's secret.

Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_remote_update.py"""
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
fixture = tempfile.TemporaryDirectory(prefix="kairos-remote-update-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = str(Path(fixture.name) / "data")
os.environ["KAIROS_VERSION"] = "2.4.0"
os.environ.pop("AUTH_ENABLED", None)

from fastapi import FastAPI  # noqa: E402
from core import host_features, middleware, task_scheduler  # noqa: E402
from routes import bot_approval_routes, remote_update_routes  # noqa: E402
from services import agent_calls, chat_live, remote_update  # noqa: E402

SECRET = "shell-secret-for-tests"


class RemoteUpdate(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        remote_update._ready.update(version=None, heard=0.0)
        remote_update._request.update(version=None, at=0.0)
        self.on, self.proofs = True, []
        for p in (patch.object(host_features, "enabled", lambda name: self.on and name == "remote_update"),
                  patch.object(middleware.auth_manager, "consume_recent_auth", self.proof),
                  patch.object(middleware, "get_current_user", lambda request: "ann"),
                  patch.object(middleware.auth_manager, "is_admin", return_value=True),
                  patch.object(bot_approval_routes, "DESKTOP_SECRET", SECRET)):
            p.start()
            self.addCleanup(p.stop)
        app = FastAPI()
        app.include_router(remote_update_routes.router)
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app, client=("127.0.0.1", 1)), base_url="http://k")
        self.away = httpx.AsyncClient(transport=httpx.ASGITransport(app=app, client=("100.64.0.9", 1)), base_url="http://k")
        self.addAsyncCleanup(self.client.aclose)
        self.addAsyncCleanup(self.away.aclose)

    def proof(self, user, session, proof):
        self.proofs.append(proof)
        return 1.0 if user == "ann" and proof == "good" else None

    async def shell(self, version="2.5.0"):
        answer = await self.client.post("/api/internal/desktop/update", json={"ready": version},
                                        headers={bot_approval_routes.DESKTOP_HEADER: SECRET})
        self.assertEqual(answer.status_code, 200)
        return answer.json()["restart"]

    async def ask(self, version="2.5.0", proof="good"):
        return await self.away.post("/api/update/restart", json={"version": version}, headers={"X-Kairos-Reauth": proof})

    async def test_the_restart_needs_the_password_again(self):
        await self.shell()
        for proof in ("", "wrong"):
            self.assertEqual((await self.ask(proof=proof)).status_code, 403)
            self.assertIsNone(await self.shell(), "nothing is handed to the shell")
        # Accounts off: no password exists, so nothing is restarted from another device.
        with patch.object(middleware, "get_current_user", lambda request: middleware.SINGLE_USER):
            self.assertEqual((await self.ask()).status_code, 403)
        self.proofs.clear()
        with patch.object(chat_live, "running_count", return_value=1):
            self.assertEqual((await self.ask()).status_code, 409)
        self.assertEqual(self.proofs, [], "a busy refusal does not use the proof up")
        self.assertEqual((await self.ask()).status_code, 200)

    async def test_switched_off_nothing_is_handed_out(self):
        self.assertTrue(host_features.FEATURES["remote_update"], "on since beta 2")
        self.on = False
        self.assertIsNone(await self.shell())
        self.assertEqual((await self.away.get("/api/update/status")).json(), {"enabled": False})
        self.assertEqual((await self.ask()).status_code, 404)

    async def test_the_downloaded_version_is_named_and_restarted_once(self):
        self.assertEqual((await self.ask()).status_code, 409, "nothing downloaded")
        await self.shell()
        state = (await self.away.get("/api/update/status")).json()
        self.assertEqual((state["current"], state["ready"], state["busy"]), ("2.4.0", "2.5.0", []))
        self.assertEqual((await self.ask("9.9.9")).status_code, 409, "never a version the shell did not report")
        self.assertIsNone(await self.shell(), "a refused request hands nothing out")
        self.assertEqual((await self.ask()).status_code, 200)
        self.assertEqual(await self.shell(), "2.5.0")
        self.assertIsNone(await self.shell(), "once")

    async def test_work_in_progress_refuses_and_says_which(self):
        await self.shell()
        with patch.object(chat_live, "running_count", return_value=2), \
                patch.object(task_scheduler, "running_count", return_value=1), \
                patch.dict(agent_calls._calls, {"c": {"ended": False}, "d": {"ended": True}}, clear=True):
            answer = await self.ask()
        self.assertEqual(answer.status_code, 409)
        self.assertEqual(answer.json()["detail"], "Not restarting yet: 2 chat replies are being written, 1 task is running, "
                                                  "1 call is on. Try again when that is done.")

    async def test_a_video_render_is_never_cut_off(self):
        from core import video_render
        await self.shell()
        jobs = {"a": {"status": "rendering 3/90"}, "b": {"status": "ready"}, "c": {"status": "failed: cancelled"}, "d": {"status": "paused"}}
        with patch.dict(video_render._jobs, jobs, clear=True), patch.dict(video_render._held, {}, clear=True):
            answer = await self.ask()
        self.assertEqual(answer.status_code, 409)
        self.assertIn("1 video is rendering", answer.json()["detail"])

    async def test_work_that_starts_after_the_request_keeps_it_waiting(self):
        await self.shell()
        self.assertEqual((await self.ask()).status_code, 200)
        with patch.object(chat_live, "running_count", return_value=1):
            self.assertIsNone(await self.shell())
        self.assertEqual(await self.shell(), "2.5.0")

    async def test_a_request_and_a_silent_shell_both_expire(self):
        await self.shell()
        await self.ask()
        remote_update._request["at"] -= remote_update.REQUEST_FOR + 1
        self.assertIsNone(await self.shell())
        remote_update._ready["heard"] -= remote_update.HEARD_FOR + 1
        self.assertIsNone((await self.away.get("/api/update/status")).json()["ready"])

    async def test_a_newer_download_is_not_restarted_on_an_old_yes(self):
        await self.shell()
        await self.ask()
        self.assertIsNone(await self.shell("2.6.0"))

    async def test_only_an_admin_asks(self):
        await self.shell()
        with patch.object(middleware, "get_current_user", return_value="bea"), \
                patch.object(middleware.auth_manager, "is_admin", return_value=False):
            self.assertEqual((await self.ask()).status_code, 403)
            self.assertEqual((await self.away.get("/api/update/status")).status_code, 403)
        with patch.object(middleware, "get_current_user", return_value=None):
            self.assertEqual((await self.ask()).status_code, 401)

    async def test_the_shells_route_needs_this_computer_and_its_secret(self):
        body = {"ready": "2.5.0"}
        header = {bot_approval_routes.DESKTOP_HEADER: SECRET}
        self.assertEqual((await self.away.post("/api/internal/desktop/update", json=body, headers=header)).status_code, 403)
        self.assertEqual((await self.client.post("/api/internal/desktop/update", json=body)).status_code, 404)
        self.assertIsNone(remote_update.ready_version())


if __name__ == "__main__":
    unittest.main()
