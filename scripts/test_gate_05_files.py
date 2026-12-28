"""Combined check 05 (F69), the server's half: 284 files change in six areas during one turn.

The real workspace over a real folder and real checkpoints: what the turn card, "This turn" and the marks are told while
the turn writes and once it is over. The page's half: scripts/test_gate_05_page.cjs; the window's: gate-05-checks.cjs.

Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_gate_05_files.py
"""
import os
import shutil
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
fixture_path = ROOT / "data" / f"test-gate-05-{os.getpid()}"
shutil.rmtree(fixture_path, ignore_errors=True)   # of an ended run whose process number came round again
fixture_path.mkdir(parents=True, exist_ok=True)
os.environ["JARVIS_DATA_DIR"] = str(fixture_path)
os.environ.pop("AUTH_ENABLED", None)

from fastapi import FastAPI  # noqa: E402
from core import file_checkpoints as cp  # noqa: E402
from core import session_manager_store as store  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes import chat_workspace_routes  # noqa: E402
from services import chat_file_status as fs, chat_workspace as ws  # noqa: E402
from test_data_support import TestDataDirectory  # noqa: E402

app = FastAPI()
app.include_router(chat_workspace_routes.router)

SIZES = {"src": 120, "styles": 60, "tests": 44, "docs": 30, "assets": 20, "tools": 10}      # 284 files, six areas
NAMES = [f"{area}/f{index:03}.txt" for area, count in SIZES.items() for index in range(count)]
AREAS = list(SIZES.items())


def tearDownModule():
    store.close()
    shutil.rmtree(fixture_path, ignore_errors=True)


class Case(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = TestDataDirectory("gate-05-")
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
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:8000")
        self.addAsyncCleanup(self.client.aclose)
        for name in NAMES:
            path = self.folder / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("one\ntwo\n")
        session = session_manager.create_session("Gate 05", owner_user=None)
        session["workspace_dir"] = str(self.folder)
        self.sid = store.save_session(session)["id"]

    async def turn_view(self, turn):
        started = time.perf_counter()
        answer = await self.client.get(f"/api/sessions/{self.sid}/workspace/changes", params={"turn": turn})
        self.took = time.perf_counter() - started
        self.assertEqual(answer.status_code, 200, answer.text)
        self.size = len(answer.content)
        return answer.json()

    def start(self):
        return cp._start(f"chat:{self.sid}", str(self.folder))

    def write(self, name, body, event=None):
        (self.folder / name).write_text(body)
        if event:
            ws.note_write(self.sid, "t1", [name], checkpoint_id=event["id"], checkpoint=event)

    def finish(self, event):
        cp._finish(event)
        ws.forget(self.sid)

    def whole(self, view, added=1, removed=1):
        self.assertTrue(view["found"])
        self.assertEqual(view["totals"], {"files": 284, "added": 284 * added, "removed": 284 * removed})
        self.assertEqual([(area["area"], area["files"]) for area in view["areas"]], AREAS)


class ServerFiles(Case):
    async def test_284_files_written_one_by_one_are_all_counted_while_it_runs_and_after(self):
        event = self.start()
        with patch.object(ws, "_processing", return_value=True):
            for name in NAMES:
                self.write(name, "one\nTWO\n", event)
            view = await self.turn_view("running")
            self.whole(view)
            self.assertTrue(view["turn"]["running"])
        self.finish(event)
        view = await self.turn_view(event["id"])
        self.whole(view)
        self.assertEqual(len(view["turn"]["files"]), 284)
        self.assertFalse(view["truncated"])
        whole = (await self.client.get(f"/api/sessions/{self.sid}/workspace/changes")).json()
        self.assertEqual(whole["totals"]["files"], 284)

    async def test_284_files_changed_by_one_command_are_counted_too(self):
        event = self.start()
        for name in NAMES:
            self.write(name, "one\nTWO\n")
        self.finish(event)
        self.whole(await self.turn_view(event["id"]))

    async def test_what_does_not_fit_in_the_answer_is_counted_and_the_answer_says_so(self):
        event = self.start()
        for name in NAMES:
            self.write(name, "one\nTWO\n", event)
        self.finish(event)
        with patch.object(ws, "MAX_RESPONSE_BYTES", 60_000):
            view = await self.turn_view(event["id"])
        self.assertLess(len(view["turn"]["files"]), 284)
        self.assertTrue(view["truncated"])
        self.assertEqual(view["totals"]["files"], 284)
        self.assertEqual([(area["area"], area["files"]) for area in view["areas"]], AREAS)

    async def test_long_changes_give_up_their_lines_before_a_file(self):
        event = self.start()
        for name in NAMES:
            self.write(name, "one\n" + "a longer line of made-up text\n" * 200, event)
        self.finish(event)
        view = await self.turn_view(event["id"])
        self.whole(view, added=200)
        self.assertFalse(view["truncated"])
        self.assertLessEqual(self.size, ws.MAX_RESPONSE_BYTES)
        self.assertTrue(any(row.get("patch_truncated") for row in view["turn"]["files"]))

    async def test_the_turns_before_a_large_one_are_still_found(self):
        """A saved reply finds its turn by its time, among the turns the answer names."""
        first = self.start()
        self.write(NAMES[0], "zero\n", first)
        self.finish(first)
        event = self.start()
        for name in NAMES:
            self.write(name, "one\n" + "a longer line of made-up text\n" * 200, event)
        self.finish(event)
        whole = (await self.client.get(f"/api/sessions/{self.sid}/workspace/changes")).json()
        self.assertEqual([turn["id"] for turn in whole["index"]], [event["id"], first["id"]])
        self.assertEqual([turn["running"] for turn in whole["index"]], [False, False])
        view = await self.turn_view(first["id"])
        self.assertEqual((view["found"], view["totals"]["files"]), (True, 1))


class Marks(unittest.TestCase):
    """What the marks, "Now editing", Following and the jump control's notice are read from."""
    def test_every_one_of_284_files_has_its_state_and_is_followed(self):
        tracker = fs.Tracker()
        for index, name in enumerate(NAMES):
            tracker.step({"phase": "started", "id": f"c{index}", "name": "Write", "kind": "edit", "summary": f"/p/{name}"})
            packet = tracker.saved([{"root": "folder", "path": name}])
            self.assertEqual(packet["reveal"], {"root": "folder", "path": name})
        rows = tracker.snapshot()["files"]
        self.assertEqual([row["path"] for row in rows], NAMES)
        tracker.step({"phase": "started", "id": "check", "name": "Bash", "kind": "terminal", "summary": "npm test"})
        packet = tracker.step({"phase": "finished", "id": "check", "name": "Bash", "kind": "terminal", "ok": False})
        self.assertEqual({row["status"] for row in packet["files"]}, {"failed"})
        self.assertEqual(len(packet["files"]), 284, "a failed check marks the last file as well as the first")


if __name__ == "__main__":
    unittest.main(verbosity=1)
