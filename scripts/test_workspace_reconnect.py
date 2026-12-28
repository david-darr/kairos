"""2.4.0 Workspace §2 (host feature workspace_reconnect): a chat whose pinned folder was deleted says so and offers
Reconnect: a folder the admin names, vetted as pinning always is. What this proves:
the state names the folder by its last name only; Reconnect refuses while the folder is there, refuses a folder that
cannot be used, re-pins to a named one and to the old place when it returns, and forgets the app record the old pin
had; the routes are 404 while the feature is off.

Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_workspace_reconnect.py
"""
import asyncio
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
fixture = tempfile.TemporaryDirectory(prefix="kairos-reconnect-")
os.environ["JARVIS_DATA_DIR"] = str(Path(fixture.name) / "data")
os.environ.pop("AUTH_ENABLED", None)

from fastapi import FastAPI  # noqa: E402
from core import host_features, middleware, settings  # noqa: E402
from core import session_manager_store as store  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes import chat_workspace_routes  # noqa: E402
from services import chat_service, chat_workspace as ws  # noqa: E402

from core.auth import SINGLE_USER as USER  # noqa: E402


def tearDownModule():
    store.close()
    fixture.cleanup()


class Reconnect(unittest.TestCase):
    def setUp(self):
        base = Path(tempfile.mkdtemp(prefix="project-", dir=fixture.name))
        self.addCleanup(shutil.rmtree, base, True)
        self.old, self.new = base / "garden-site", base / "moved-site"
        self.old.mkdir()
        self.new.mkdir()
        self.sid = session_manager.create_session("Garden")["id"]
        self.addCleanup(session_manager.delete_session, self.sid)
        session_manager.set_workspace(self.sid, str(self.old))
        settings.update_settings(host_features={"workspace_reconnect": True})
        self.addCleanup(settings.update_settings, host_features={})
        self.app = FastAPI()
        self.app.include_router(chat_workspace_routes.router)
        self.app.dependency_overrides[middleware.require_user] = lambda: USER
        self.app.dependency_overrides[middleware.require_admin] = lambda: USER
        close = patch.object(chat_service, "close_session_brain", AsyncMock())
        close.start()
        self.addCleanup(close.stop)
        self.base = f"/api/sessions/{self.sid}/workspace"

    def call(self, method, action, peer="127.0.0.1", **kwargs):
        async def run():
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app, client=(peer, 50000)), base_url=f"http://{peer}:8000") as client:
                return await client.request(method, f"{self.base}/{action}", **kwargs)
        return asyncio.run(run())

    def test_a_present_folder_is_ok_and_cannot_be_reconnected(self):
        self.assertEqual(self.call("GET", "root-state").json(),
                         {"state": "ok", "name": "garden-site", "can_reconnect": False})
        refused = self.call("POST", "reconnect", json={})
        self.assertEqual(refused.status_code, 400)
        self.assertIn("still there", refused.json()["detail"])

    def test_a_deleted_folder_is_missing_and_named_without_its_path(self):
        shutil.rmtree(self.old)
        response = self.call("GET", "root-state")
        self.assertEqual(response.json(), {"state": "missing", "name": "garden-site", "can_reconnect": True})
        self.assertNotIn(str(self.old.parent), response.text)

    def test_reconnect_to_a_named_folder_then_the_state_is_ok(self):
        shutil.rmtree(self.old)
        answer = self.call("POST", "reconnect", json={"path": str(self.new)})
        self.assertEqual(answer.status_code, 200, answer.text)
        self.assertEqual(answer.json()["state"], "ok")
        self.assertEqual(session_manager.get_session(self.sid)["workspace_dir"], os.path.realpath(self.new))
        self.assertEqual(self.call("GET", "root-state").json()["name"], "moved-site")

    def test_the_old_place_coming_back_needs_no_reconnect(self):
        shutil.rmtree(self.old)
        self.assertEqual(self.call("GET", "root-state").json()["state"], "missing")
        self.old.mkdir()
        self.assertEqual(self.call("GET", "root-state").json()["state"], "ok", "the pin was never changed")
        self.assertEqual(self.call("POST", "reconnect", json={}).status_code, 400, "nothing to reconnect")

    def test_a_folder_that_cannot_be_used_is_refused_and_the_pin_is_unchanged(self):
        shutil.rmtree(self.old)
        pinned = session_manager.get_session(self.sid)["workspace_dir"]
        bad = self.call("POST", "reconnect", json={"path": str(self.new / "nowhere")})
        self.assertEqual(bad.status_code, 400)
        self.assertEqual(session_manager.get_session(self.sid)["workspace_dir"], pinned)

    def test_another_computer_over_tailscale_cannot_reconnect_it(self):
        shutil.rmtree(self.old)
        pinned = session_manager.get_session(self.sid)["workspace_dir"]
        refused = self.call("POST", "reconnect", peer="100.64.0.7", json={"path": str(self.new)})
        self.assertEqual((refused.status_code, refused.json()["detail"]), (403, "This can only be done on the computer Kairos runs on."))
        self.assertEqual(session_manager.get_session(self.sid)["workspace_dir"], pinned)
        self.assertEqual(self.call("GET", "root-state", peer="100.64.0.7").json()["state"], "missing", "reading stays")

    def test_the_old_pins_app_record_is_forgotten(self):
        from services.forge_apps import forge_apps
        shutil.rmtree(self.old)
        with patch.object(forge_apps, "forget") as forget:
            self.call("POST", "reconnect", json={"path": str(self.new)})
        forget.assert_called_once_with(self.sid)

    def test_a_chat_with_no_folder_has_none(self):
        other = session_manager.create_session("Plain")["id"]
        self.addCleanup(session_manager.delete_session, other)
        response = asyncio.run(self._get(other))
        self.assertEqual(response.json(), {"state": "none", "name": None, "can_reconnect": False})

    async def _get(self, sid):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://test") as client:
            return await client.get(f"/api/sessions/{sid}/workspace/root-state")

    def test_the_screen_is_told_only_when_the_feature_is_on(self):
        self.assertIs(self.call("GET", "desktop-states").json()["reconnect"], True)
        settings.update_settings(host_features={"workspace_reconnect": False})
        self.assertNotIn("reconnect", self.call("GET", "desktop-states").json())

    def test_off_both_routes_are_404(self):
        settings.update_settings(host_features={"workspace_reconnect": False})
        self.assertEqual(self.call("GET", "root-state").status_code, 404)
        self.assertEqual(self.call("POST", "reconnect", json={}).status_code, 404)


if __name__ == "__main__":
    unittest.main(verbosity=2)
