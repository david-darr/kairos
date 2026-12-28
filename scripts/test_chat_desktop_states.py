"""Desktop states (2.4.0 Chats item 6, approved by David 2026-12-18): the backend part.

- GET /api/sessions/{id}/workspace/desktop-states: { peek, fill_window }, host features chat_peek and
  workspace_fill_window, each on by default with its own flag; the chat's owner only.

Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_chat_desktop_states.py
"""
import os
import shutil
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
fixture_path = ROOT / "data" / f"test-chat-desktop-states-{os.getpid()}"
shutil.rmtree(fixture_path, ignore_errors=True)   # of an ended run whose process number came round again
fixture_path.mkdir(parents=True, exist_ok=True)
os.environ["JARVIS_DATA_DIR"] = str(fixture_path)
os.environ.pop("AUTH_ENABLED", None)

from fastapi import FastAPI  # noqa: E402
from core import session_manager_store as store  # noqa: E402
from core.middleware import SecurityHeadersMiddleware, require_user  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes import chat_workspace_routes  # noqa: E402

app = FastAPI()
app.add_middleware(SecurityHeadersMiddleware)
app.include_router(chat_workspace_routes.router)
STATES = {"peek": "chat_peek", "fill_window": "workspace_fill_window"}


def tearDownModule():
    store.close()
    shutil.rmtree(fixture_path, ignore_errors=True)


class DesktopStatesTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)
        self.addCleanup(app.dependency_overrides.clear)
        self.addCleanup(store.delete_all_sessions)

    def chat(self, owner=None):
        return session_manager.create_session("Desktop states", owner_user=owner)["id"]

    async def states(self, sid):
        answer = await self.client.get(f"/api/sessions/{sid}/workspace/desktop-states")
        self.assertEqual(answer.status_code, 200)
        return answer.json()

    async def test_off_and_registered(self):
        from core import host_features
        for flag in STATES.values():
            self.assertIn(flag, host_features.FEATURES)
        with patch.object(host_features, "enabled", return_value=False):
            self.assertEqual(await self.states(self.chat()), dict.fromkeys(STATES, False))

    async def test_each_has_its_own_flag(self):
        from core import host_features
        sid = self.chat()
        for name, flag in STATES.items():
            with patch.object(host_features, "enabled", side_effect=lambda f, flag=flag: f == flag):
                self.assertEqual(await self.states(sid), {other: other == name for other in STATES})

    async def test_only_the_owner_reads_it(self):
        sid = self.chat(owner="alice")
        app.dependency_overrides[require_user] = lambda: "bob"
        answer = await self.client.get(f"/api/sessions/{sid}/workspace/desktop-states")
        self.assertEqual(answer.status_code, 404)


if __name__ == "__main__":
    unittest.main()
