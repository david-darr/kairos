"""Kairos working on files (2.4.0 Chats, approved by David 2026-12-17): the backend parts of its four screens.

- GET /api/sessions/{id}/workspace/working-files: which screens are on. Each needs its own flag and the backend it reads;
  all off by default; owner only.
- GET .../workspace/changes?turn=: the turn's areas (at most six), each file row naming its area.

Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_chat_working_files.py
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
fixture_path = ROOT / "data" / f"test-chat-working-files-{os.getpid()}"
shutil.rmtree(fixture_path, ignore_errors=True)   # of an ended run whose process number came round again
fixture_path.mkdir(parents=True, exist_ok=True)
os.environ["JARVIS_DATA_DIR"] = str(fixture_path)
os.environ.pop("AUTH_ENABLED", None)

from fastapi import FastAPI  # noqa: E402
from core import file_checkpoints as cp  # noqa: E402
from core import session_manager_store as store  # noqa: E402
from core.middleware import SecurityHeadersMiddleware, require_user  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes import chat_workspace_routes  # noqa: E402
from services import chat_workspace as ws  # noqa: E402
from test_data_support import TestDataDirectory  # noqa: E402

app = FastAPI()
app.add_middleware(SecurityHeadersMiddleware)
app.include_router(chat_workspace_routes.router)

SCREENS = {"turn_card": "chat_turn_card", "following": "workspace_following", "file_marks": "workspace_file_marks",
           "line_notes": "workspace_line_notes"}
NEEDS = {"turn_card": "workspace_turn_changes", "following": "chat_file_status", "file_marks": "chat_file_status",
         "line_notes": "line_comment_anchors"}


def tearDownModule():
    store.close()
    shutil.rmtree(fixture_path, ignore_errors=True)


class WorkingFilesTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = TestDataDirectory("working-files-")
        self.addCleanup(self.temp.cleanup)
        base = Path(self.temp.name)
        self.vault, self.folder, self.source = base / "vault", base / "project", base / "source"
        for item in (self.vault, self.folder, self.source):
            item.mkdir()
        (self.source / ".git").write_text("marker")
        for item in [patch.object(cp, "STORE", base / "archive"), patch.object(cp, "BASE_DIR", str(self.source)),
                     patch.object(cp, "resolve_vault_dir", return_value=str(self.vault)),
                     patch.object(ws, "chosen_vault_dir", return_value=str(self.vault))]:
            item.start()
            self.addCleanup(item.stop)
        ws._meta.clear()
        ws._touched.clear()
        self.addCleanup(store.delete_all_sessions)
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)
        self.addCleanup(app.dependency_overrides.clear)

    def chat(self, owner=None):
        session = session_manager.create_session("Working files", owner_user=owner)
        session["workspace_dir"] = str(self.folder)
        return store.save_session(session)["id"]

    def features(self, **on):
        from core import host_features
        return patch.object(host_features, "enabled", side_effect=lambda name: on.get(name, False))

    async def screens(self, sid):
        answer = await self.client.get(f"/api/sessions/{sid}/workspace/working-files")
        self.assertEqual(answer.status_code, 200)
        return answer.json()

    async def test_every_screen_off_and_registered(self):
        from core import host_features
        for flag in SCREENS.values():
            self.assertIn(flag, host_features.FEATURES)
        sid = self.chat()
        with self.features():
            self.assertEqual(await self.screens(sid), dict.fromkeys(SCREENS, False))

    async def test_a_screen_needs_its_own_flag_and_the_backend_it_reads(self):
        sid = self.chat()
        for screen, flag in SCREENS.items():
            with self.features(**{flag: True}):
                self.assertFalse((await self.screens(sid))[screen], f"{screen} without {NEEDS[screen]}")
            with self.features(**{NEEDS[screen]: True}):
                self.assertFalse((await self.screens(sid))[screen], f"{screen} without its own flag")
            with self.features(**{flag: True, NEEDS[screen]: True}):
                found = await self.screens(sid)
            self.assertEqual(found, {name: name == screen for name in SCREENS}, "each screen has its own flag")

    async def test_only_the_owner_reads_it(self):
        sid = self.chat(owner="alice")
        app.dependency_overrides[require_user] = lambda: "bob"
        answer = await self.client.get(f"/api/sessions/{sid}/workspace/working-files")
        self.assertEqual(answer.status_code, 404)

    async def test_one_turn_comes_with_its_areas(self):
        sid = self.chat()
        pin = str(self.folder)
        event = cp._start(f"chat:{sid}", pin)
        for name in ["src/a.jsx", "src/b.jsx", "src/c.jsx", "styles/a.css", "tests/a.test.js", "README.md"]:
            target = self.folder / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text("one\n")
        ws.note_write(sid, event["id"], ["src/a.jsx"], checkpoint_id=event["id"])
        cp._finish(event)
        ws.forget(sid)
        with self.features(workspace_turn_changes=True):
            body = (await self.client.get(f"/api/sessions/{sid}/workspace/changes", params={"turn": event["id"]})).json()
        self.assertTrue(body["found"])
        self.assertEqual([(a["area"], a["files"]) for a in body["areas"]],
                         [("src", 3), (".", 1), ("styles", 1), ("tests", 1)])
        self.assertEqual({f["path"]: f["area"] for f in body["turn"]["files"]}["styles/a.css"], "styles")
        self.assertEqual(sum(a["files"] for a in body["areas"]), body["totals"]["files"])

    async def test_a_turn_with_many_folders_keeps_six_areas(self):
        sid = self.chat()
        event = cp._start(f"chat:{sid}", str(self.folder))
        for index in range(9):
            target = self.folder / f"part{index}" / "x.txt"
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text("x\n")
        cp._finish(event)
        ws.forget(sid)
        with self.features(workspace_turn_changes=True):
            body = (await self.client.get(f"/api/sessions/{sid}/workspace/changes", params={"turn": event["id"]})).json()
        self.assertEqual(len(body["areas"]), 6)
        self.assertEqual(body["areas"][-1]["area"], "other")
        self.assertEqual(body["areas"][-1]["files"], 4)


if __name__ == "__main__":
    unittest.main(verbosity=2)
