"""One card for each thing Kairos makes (2.4.0 Chats item 5A, approved by David 2026-12-18): the backend part.

- GET /api/makes/features: whether the preview cards are on (host feature chat_deliverable_cards),
  signed-in only.

Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_chat_deliverable_cards.py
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
fixture_path = ROOT / "data" / f"test-chat-deliverable-cards-{os.getpid()}"
shutil.rmtree(fixture_path, ignore_errors=True)   # of an ended run whose process number came round again
fixture_path.mkdir(parents=True, exist_ok=True)
os.environ["JARVIS_DATA_DIR"] = str(fixture_path)
os.environ.pop("AUTH_ENABLED", None)

from fastapi import FastAPI, HTTPException  # noqa: E402
from core.middleware import SecurityHeadersMiddleware, require_user  # noqa: E402
from routes import make_routes  # noqa: E402

app = FastAPI()
app.add_middleware(SecurityHeadersMiddleware)
app.include_router(make_routes.router)


def tearDownModule():
    shutil.rmtree(fixture_path, ignore_errors=True)


class DeliverableCardTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)
        self.addCleanup(app.dependency_overrides.clear)

    async def test_off_and_registered(self):
        from core import host_features
        self.assertIn("chat_deliverable_cards", host_features.FEATURES)
        self.enterContext(patch.dict(host_features.FEATURES, {"chat_deliverable_cards": False, "makes_side_card": False, "makes_evict_hidden": False}))
        answer = await self.client.get("/api/makes/features")
        self.assertEqual(answer.status_code, 200)
        self.assertEqual(answer.json(), {"deliverable_cards": False})

    async def test_on_with_its_flag(self):
        from core import host_features
        with patch.object(host_features, "enabled", side_effect=lambda name: name == "chat_deliverable_cards"):
            answer = await self.client.get("/api/makes/features")
        self.assertEqual(answer.json(), {"deliverable_cards": True})

    async def test_not_a_make_id(self):
        # "features" is its own route, never read as a make's id.
        from core import host_features
        with patch.object(host_features, "enabled", return_value=False):
            answer = await self.client.get("/api/makes/features")
        self.assertEqual(answer.status_code, 200)

    async def test_signed_out_is_refused(self):
        def refuse():
            raise HTTPException(401, "Sign in")
        app.dependency_overrides[require_user] = refuse
        answer = await self.client.get("/api/makes/features")
        self.assertEqual(answer.status_code, 401)


if __name__ == "__main__":
    unittest.main()
