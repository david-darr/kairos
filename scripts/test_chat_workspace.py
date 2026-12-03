"""A chat's workspace (services/chat_workspace.py, routes/chat_workspace_routes.py, 2026-12-03).

Read only, owner only, confined to what the chat's file tools reach (its pinned folder, else the vault). Changes
come from the chat's checkpoint events, with no Git. No model, no network.

Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_chat_workspace.py
"""
import asyncio
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
fixture_path = ROOT / "data" / f"test-chat-workspace-{os.getpid()}"
fixture_path.mkdir(parents=True, exist_ok=True)
os.environ["JARVIS_DATA_DIR"] = str(fixture_path)
os.environ.pop("AUTH_ENABLED", None)

from fastapi import FastAPI  # noqa: E402
from core import file_checkpoints as cp  # noqa: E402
from core import session_manager_store as store  # noqa: E402
from core.middleware import require_user  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes import chat_workspace_routes  # noqa: E402
from services import chat_live, chat_workspace as ws, confined_files  # noqa: E402

app = FastAPI()
app.include_router(chat_workspace_routes.router)


def tearDownModule():
    store.close()
    shutil.rmtree(fixture_path, ignore_errors=True)


class WorkspaceTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=ROOT / "data")
        self.addCleanup(self.temp.cleanup)
        base = Path(self.temp.name)
        self.vault, self.folder, self.source = base / "vault", base / "project", base / "source"
        for item in (self.vault, self.folder, self.source):
            item.mkdir()
        (self.source / ".git").write_text("marker")
        self.patches = [patch.object(cp, "STORE", base / "archive"), patch.object(cp, "BASE_DIR", str(self.source)),
                        patch.object(cp, "resolve_vault_dir", return_value=str(self.vault)),
                        patch.object(ws, "resolve_vault_dir", return_value=str(self.vault))]
        for item in self.patches:
            item.start()
            self.addCleanup(item.stop)
        ws._meta.clear(), ws._diffs.clear(), ws._touched.clear(), ws._outside.clear()
        self.addCleanup(store.delete_all_sessions)
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)
        self.addCleanup(app.dependency_overrides.clear)

    # -- helpers ------------------------------------------------------------------------------------------------
    def chat(self, pinned=False, owner=None, **fields):
        session = session_manager.create_session("Workspace chat", owner_user=owner)
        session.update(fields)
        if pinned:
            session["workspace_dir"] = str(self.folder)
        return store.save_session(session)["id"]

    @property
    def home(self):
        return self.folder if self.pinned else self.vault

    def turn(self, session_id, workspace, edits):
        """One finished reply: snapshot, make the edits, finish (what around_turn does around a model turn)."""
        event = cp._start(f"chat:{session_id}", workspace)
        edits()
        cp._finish(event)
        return event

    async def get(self, session_id, what, **params):
        return await self.client.get(f"/api/sessions/{session_id}/workspace/{what}", params=params)

    # -- pinned folder ------------------------------------------------------------------------------------------
    async def test_pinned_folder_roots_tree_and_file(self):
        (self.folder / "src").mkdir()
        (self.folder / "src" / "app.py").write_bytes(b"print('hi')\n")
        (self.folder / "README.md").write_text("# Title\n")
        (self.folder / "node_modules").mkdir()
        (self.folder / ".git").mkdir()
        (self.folder / ".env").write_text("SECRET=1\n")
        sid = self.chat(pinned=True)
        roots = (await self.get(sid, "roots")).json()
        self.assertEqual([(r["id"], r["kind"], r["label"], r["start"]) for r in roots["roots"]],
                         [("folder", "folder", "project", "")])
        self.assertFalse(roots["can_pin"])
        top = (await self.get(sid, "tree")).json()
        names = [(e["name"], e["directory"]) for e in top["entries"]]
        self.assertEqual(names, [("src", True), ("README.md", False)], "folders first; service folders and .env left out")
        inside = (await self.get(sid, "tree", path="src")).json()
        self.assertEqual([e["path"] for e in inside["entries"]], ["src/app.py"])
        opened = (await self.get(sid, "file", path="src/app.py")).json()
        self.assertEqual((opened["content"], opened["language"], opened["binary"], opened["too_large"]),
                         ("print('hi')\n", "python", False, False))

    async def test_paths_cannot_escape_or_reach_secrets_or_links(self):
        (self.folder / "ok.txt").write_text("fine")
        (self.vault / "outside.txt").write_text("not in this chat's folder")
        (self.folder / ".env").write_text("SECRET=1\n")
        sid = self.chat(pinned=True)
        for bad in ("../vault/outside.txt", "..", "a/../../vault/outside.txt", "/etc/passwd", "C:/Windows/win.ini",
                    "back\\slash", ".git/config", ".env", "nul"):
            self.assertIn((await self.get(sid, "file", path=bad)).status_code, (400, 404), bad)
        self.assertEqual((await self.get(sid, "tree", path="../vault")).status_code, 400)
        link = self.folder / "link"
        made = False
        try:
            os.symlink(self.vault, link, target_is_directory=True)
            made = True
        except OSError:
            made = subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(self.vault)],
                                  capture_output=True).returncode == 0
        if made:
            self.assertEqual((await self.get(sid, "file", path="link/outside.txt")).status_code, 400)
            self.assertEqual((await self.get(sid, "tree", path="link")).status_code, 400)
            listed = (await self.get(sid, "tree")).json()["entries"]
            self.assertNotIn("link", [e["name"] for e in listed], "a link is not listed")
        self.assertEqual((await self.get(sid, "file", path="missing.txt")).status_code, 404)
        self.assertEqual((await self.get(sid, "file", path="ok.txt", root="vault")).status_code, 404, "not this chat's root")

    async def test_big_and_binary_files_are_named_not_sent(self):
        (self.folder / "big.txt").write_text("x" * (confined_files.TEXT_CAP + 10))
        (self.folder / "pic.bin").write_bytes(b"\x89PNG\0\0data")
        (self.folder / "latin.txt").write_bytes("caf\xe9".encode("latin-1"))
        sid = self.chat(pinned=True)
        big = (await self.get(sid, "file", path="big.txt")).json()
        self.assertEqual((big["too_large"], big["content"], big["size"] > confined_files.TEXT_CAP), (True, "", True))
        pic = (await self.get(sid, "file", path="pic.bin")).json()
        self.assertEqual((pic["binary"], pic["content"], pic["name"]), (True, "", "pic.bin"))
        self.assertTrue((await self.get(sid, "file", path="latin.txt")).json()["binary"])

    # -- the vault chat (no pinned folder) ----------------------------------------------------------------------
    async def test_vault_chat_opens_at_the_common_parent_of_its_changes(self):
        (self.vault / "12 - Fedstack" / "Week 1").mkdir(parents=True)
        (self.vault / "12 - Fedstack" / "Capstone").mkdir()
        (self.vault / "Unrelated").mkdir()
        (self.vault / "Unrelated" / "x.md").write_text("x")
        sid = self.chat()
        before = (await self.get(sid, "roots")).json()
        self.assertEqual((before["roots"][0]["kind"], before["roots"][0]["start"], before["changed"]), ("vault", "", 0))
        self.assertTrue(before["can_pin"])

        def edits():
            (self.vault / "12 - Fedstack" / "Week 1" / "lesson.md").write_text("# Lesson\n")
            (self.vault / "12 - Fedstack" / "Capstone" / "plan.md").write_text("# Plan\n")
        self.turn(sid, None, edits)
        after = (await self.get(sid, "roots")).json()
        self.assertEqual((after["roots"][0]["start"], after["changed"]), ("12 - Fedstack", 2))
        listed = (await self.get(sid, "tree", path="12 - Fedstack")).json()["entries"]
        self.assertEqual([(e["name"], e["changed"]) for e in listed], [("Capstone", "modified"), ("Week 1", "modified")])
        leaf = (await self.get(sid, "tree", path="12 - Fedstack/Week 1")).json()["entries"]
        self.assertEqual([(e["name"], e["changed"]) for e in leaf], [("lesson.md", "added")])
        self.assertEqual([e["name"] for e in (await self.get(sid, "tree")).json()["entries"]],
                         ["12 - Fedstack", "Unrelated"], "the top of the vault is one folder level, never a walk")

    # -- changes ------------------------------------------------------------------------------------------------
    async def test_changes_across_three_turns(self):
        (self.folder / "keep.txt").write_text("untouched\n")
        (self.folder / "gone.txt").write_text("temporary\n")
        sid = self.chat(pinned=True)
        pin = str(self.folder)
        self.turn(sid, pin, lambda: ((self.folder / "a.py").write_text("one\ntwo\nthree\n"),
                                     (self.folder / "gone.txt").write_text("temporary, edited\n")))
        self.turn(sid, pin, lambda: ((self.folder / "a.py").write_text("one\nTWO\nthree\nfour\n"),
                                     (self.folder / "b.md").write_text("# B\n"), (self.folder / "gone.txt").unlink()))
        self.turn(sid, pin, lambda: (self.folder / "b.md").write_text("# B\nmore\n"))
        self.turn(sid, pin, lambda: None)  # a reply that changed nothing is not listed
        body = (await self.get(sid, "changes")).json()
        self.assertEqual(len(body["turns"]), 3)
        newest, middle, oldest = body["turns"]
        self.assertEqual([f["path"] for f in newest["files"]], ["b.md"])
        self.assertEqual((newest["files"][0]["status"], newest["files"][0]["added"], newest["files"][0]["removed"]),
                         ("modified", 1, 0))
        self.assertEqual(sorted(f["path"] for f in middle["files"]), ["a.py", "b.md", "gone.txt"])
        a2 = next(f for f in middle["files"] if f["path"] == "a.py")
        self.assertEqual((a2["added"], a2["removed"]), (2, 1))
        self.assertIn("-two", a2["patch"])
        self.assertEqual(a2["hunks"][0]["new_start"], 1)
        self.assertNotIn("patch", a2["hunks"][0], "hunk ranges only; the patch is carried once")
        self.assertEqual({f["path"]: f["status"] for f in oldest["files"]}, {"a.py": "added", "gone.txt": "modified"})
        whole = {f["path"]: f for f in body["files"]}
        self.assertEqual(sorted(whole), ["a.py", "b.md", "gone.txt"], "keep.txt was never touched")
        self.assertEqual((whole["a.py"]["status"], whole["a.py"]["added"], whole["a.py"]["turns"]), ("added", 4, 2))
        self.assertEqual((whole["b.md"]["status"], whole["b.md"]["added"]), ("added", 2))
        self.assertEqual(whole["gone.txt"]["status"], "deleted")
        self.assertEqual(body["totals"], dict(files=3, added=6, removed=1))
        self.assertEqual(body["outside"], [])
        self.assertFalse(body["running"])

    async def test_a_file_that_ends_where_it_began_or_was_made_and_removed_is_not_a_change(self):
        (self.folder / "same.txt").write_text("original\n")
        sid = self.chat(pinned=True)
        pin = str(self.folder)
        self.turn(sid, pin, lambda: ((self.folder / "same.txt").write_text("changed\n"), (self.folder / "tmp.txt").write_text("t")))
        self.turn(sid, pin, lambda: ((self.folder / "same.txt").write_text("original\n"), (self.folder / "tmp.txt").unlink()))
        body = (await self.get(sid, "changes")).json()
        self.assertEqual(body["files"], [])
        self.assertEqual(len(body["turns"]), 2, "each reply still shows what it did")

    async def test_the_viewer_gets_green_and_red_lines(self):
        (self.folder / "f.txt").write_text("a\nb\nc\n")
        sid = self.chat(pinned=True)
        self.turn(sid, str(self.folder), lambda: (self.folder / "f.txt").write_text("a\nB\nc\nd\n"))
        opened = (await self.get(sid, "file", path="f.txt")).json()
        self.assertEqual(opened["changed"], "modified")
        self.assertEqual(opened["added_lines"], [2, 4])
        self.assertEqual(opened["removed_lines"], [{"at": 2, "text": "b"}])
        (self.folder / "other.txt").write_text("not changed by the chat\n")
        plain = (await self.get(sid, "file", path="other.txt")).json()
        self.assertNotIn("changed", plain)

    async def test_writes_outside_the_root_come_back_as_names_only(self):
        sid = self.chat(pinned=True)
        pin = str(self.folder)
        self.turn(sid, pin, lambda: ((self.vault / "elsewhere.md").write_text("secret vault note"),
                                     (self.folder / "in.txt").write_text("in")))
        body = (await self.get(sid, "changes")).json()
        self.assertEqual([f["path"] for f in body["files"]], ["in.txt"])
        self.assertEqual(len(body["outside"]), 1)
        self.assertEqual(body["outside"][0]["outside"], True)
        self.assertTrue(body["outside"][0]["name"].endswith("elsewhere.md"))
        self.assertEqual(set(body["outside"][0]), {"name", "outside"}, "a name, never contents")
        self.assertNotIn("secret vault note", (await self.get(sid, "changes")).text)
        self.assertEqual((await self.get(sid, "file", path="elsewhere.md")).status_code, 404)

    # -- the live feed ------------------------------------------------------------------------------------------
    def test_a_finished_write_step_makes_a_paths_only_packet(self):
        sid = self.chat(pinned=True)
        step = lambda name, summary, **kw: {"phase": "finished", "id": "t1", "name": name, "summary": summary,
                                            "ok": True, "output": "SECRET OUTPUT", **kw}
        packet = ws.note_step(sid, "turn1", step("Write", str(self.folder / "src" / "new.py")))
        self.assertEqual(packet, {"type": "workspace_changed", "sessionId": sid, "turnId": "turn1",
                                  "paths": [{"root": "folder", "path": "src/new.py"}], "outside": []})
        relative = ws.note_step(sid, "turn1", step("Edit", "notes.md"))
        self.assertEqual(relative["paths"], [{"root": "folder", "path": "notes.md"}])
        many = ws.note_step(sid, "turn1", step("apply_patch", "a.py, b.py"))
        self.assertEqual([p["path"] for p in many["paths"]], ["a.py", "b.py"])
        far = ws.note_step(sid, "turn1", step("Write", str(self.vault / "far.md")))
        self.assertEqual((far["paths"], far["outside"]), ([], [str((self.vault / "far.md").resolve())]))
        for ignored in (step("Bash", "ls"), step("Read", "notes.md"), step("Write", "x.py", ok=False),
                        {**step("Write", "x.py"), "phase": "started"}, step("Write", ".env"), step("Write", "../up.txt")):
            self.assertIsNone(ws.note_step(sid, "turn1", ignored), ignored)
        self.assertNotIn("SECRET OUTPUT", str(packet))
        self.assertEqual(sorted(name for _, name in ws._touched[sid]["paths"]), ["a.py", "b.py", "notes.md", "src/new.py"])

    async def test_during_a_turn_a_written_file_is_diffed_against_the_turns_start(self):
        (self.folder / "f.txt").write_text("one\ntwo\n")
        sid = self.chat(pinned=True)
        pin = str(self.folder)
        event = cp._start(f"chat:{sid}", pin)
        with patch.object(ws, "_processing", return_value=True):
            (self.folder / "f.txt").write_text("one\nTWO\nthree\n")
            (self.folder / "new.txt").write_text("fresh\n")
            ws.note_step(sid, "t", {"phase": "finished", "name": "Edit", "summary": str(self.folder / "f.txt"), "ok": True})
            ws.note_step(sid, "t", {"phase": "finished", "name": "Write", "summary": "new.txt", "ok": True})
            body = (await self.get(sid, "changes")).json()
            self.assertTrue(body["running"])
            live = body["turns"][0]
            self.assertTrue(live["running"])
            rows = {f["path"]: f for f in live["files"]}
            self.assertEqual((rows["f.txt"]["added"], rows["f.txt"]["removed"], rows["f.txt"]["base"]), (2, 1, "turn"))
            self.assertEqual((rows["new.txt"]["status"], rows["new.txt"]["added"]), ("added", 1))
            self.assertEqual({f["path"] for f in body["files"]}, {"f.txt", "new.txt"})
            opened = (await self.get(sid, "file", path="f.txt")).json()
            self.assertEqual(opened["added_lines"], [2, 3], "tinted while the turn is still running")
        cp._finish(event)
        ws.forget(sid)
        done = (await self.get(sid, "changes")).json()
        self.assertFalse(done["running"])
        self.assertEqual([t["running"] for t in done["turns"]], [False])
        self.assertEqual(sorted(f["path"] for f in done["turns"][0]["files"]), ["f.txt", "new.txt"])

    async def test_with_no_stored_start_the_file_is_marked_changed_without_lines(self):
        (self.folder / "f.txt").write_text("one\n")
        sid = self.chat(pinned=True)
        with patch.object(ws, "_processing", return_value=True):
            (self.folder / "f.txt").write_text("two\n")
            ws.note_step(sid, "t", {"phase": "finished", "name": "Write", "summary": "f.txt", "ok": True})
            row = (await self.get(sid, "changes")).json()["turns"][0]["files"][0]
        self.assertEqual((row["path"], row["base"], row["added"], row["hunks"]), ("f.txt", "none", None, []))

    # -- who may ask --------------------------------------------------------------------------------------------
    async def test_another_owner_gets_404_on_every_route_and_an_admin_flag_is_not_ownership(self):
        (self.folder / "a.txt").write_text("private\n")
        sid = self.chat(pinned=True, owner="amy")
        calls = [("roots", {}), ("tree", {}), ("file", {"path": "a.txt"}), ("changes", {})]
        app.dependency_overrides[require_user] = lambda: "amy"
        for what, params in calls:
            self.assertEqual((await self.get(sid, what, **params)).status_code, 200, what)
        app.dependency_overrides[require_user] = lambda: "bea"
        for what, params in calls:
            self.assertEqual((await self.get(sid, what, **params)).status_code, 404, what)
        with patch("core.auth.auth_manager.is_admin", return_value=True):
            for what, params in calls:
                self.assertEqual((await self.get(sid, what, **params)).status_code, 404, f"admin: {what}")
        self.assertEqual((await self.get("nosuchchat", "roots")).status_code, 404)

    async def test_a_non_admin_cannot_open_a_forge_chat(self):
        sid = self.chat(pinned=True, owner="bea", forge={"worktree": str(self.folder), "mode": "build"})
        app.dependency_overrides[require_user] = lambda: "bea"
        self.assertEqual((await self.get(sid, "roots")).status_code, 404)

    async def test_the_local_user_reaches_a_chat_with_no_owner(self):
        sid = self.chat(pinned=True)
        self.assertEqual((await self.get(sid, "roots")).status_code, 200)

    async def test_nothing_here_writes(self):
        (self.folder / "a.txt").write_text("keep\n")
        sid = self.chat(pinned=True)
        self.turn(sid, str(self.folder), lambda: (self.folder / "b.txt").write_text("b\n"))
        def listing():
            return sorted((p.relative_to(self.folder).as_posix(), p.stat().st_mtime_ns, p.stat().st_size)
                          for p in self.folder.rglob("*") if p.is_file())
        before = listing()
        for what, params in (("roots", {}), ("tree", {}), ("file", {"path": "a.txt"}), ("changes", {})):
            await self.get(sid, what, **params)
        self.assertEqual(listing(), before)
        for method in ("post", "put", "delete", "patch"):
            for what in ("roots", "tree", "file", "changes"):
                reply = await getattr(self.client, method)(f"/api/sessions/{sid}/workspace/{what}")
                self.assertEqual(reply.status_code, 405, f"{method} {what}")


class LivePacketVisibilityTests(unittest.TestCase):
    def test_the_packet_reaches_only_its_chats_owner(self):
        sid = None
        try:
            session = session_manager.create_session("Mine", owner_user="amy")
            sid = session["id"]
            packet = {"type": "workspace_changed", "sessionId": sid, "turnId": "t", "paths": [], "outside": []}
            self.assertEqual(chat_live.visible_packet(packet, "amy"), packet)
            self.assertIsNone(chat_live.visible_packet(packet, "bea"))
        finally:
            if sid:
                store.delete_all_sessions()


if __name__ == "__main__":
    unittest.main()
