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
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
fixture_path = ROOT / "data" / f"test-chat-workspace-{os.getpid()}"
shutil.rmtree(fixture_path, ignore_errors=True)   # of an ended run whose process number came round again
fixture_path.mkdir(parents=True, exist_ok=True)
os.environ["JARVIS_DATA_DIR"] = str(fixture_path)
os.environ.pop("AUTH_ENABLED", None)

from fastapi import FastAPI  # noqa: E402
from core import accounts, file_checkpoints as cp, runs  # noqa: E402
from core import session_manager_store as store  # noqa: E402
from core.middleware import SecurityHeadersMiddleware, require_user  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes import chat_workspace_routes  # noqa: E402
from services import chat_live, chat_service, chat_workspace as ws, confined_files  # noqa: E402
from test_data_support import (TestDataDirectory, make_test_directory_link, remove_test_directory_link,
                               short_test_name)

app = FastAPI()
app.add_middleware(SecurityHeadersMiddleware)
app.include_router(chat_workspace_routes.router)


def tearDownModule():
    store.close()
    shutil.rmtree(fixture_path, ignore_errors=True)


class WorkspaceTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = TestDataDirectory("workspace-read-")
        self.addCleanup(self.temp.cleanup)
        base = Path(self.temp.name)
        self.vault, self.folder, self.source = base / "vault", base / "project", base / "source"
        for item in (self.vault, self.folder, self.source):
            item.mkdir()
        (self.source / ".git").write_text("marker")
        self.patches = [patch.object(cp, "STORE", base / "archive"), patch.object(cp, "BASE_DIR", str(self.source)),
                        patch.object(cp, "resolve_vault_dir", return_value=str(self.vault)),
                        patch.object(ws, "chosen_vault_dir", return_value=str(self.vault))]
        for item in self.patches:
            item.start()
            self.addCleanup(item.stop)
        ws._meta.clear()
        ws._touched.clear()
        self.addCleanup(store.delete_all_sessions)
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:8000")   # at the Kairos computer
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

    def turn(self, session_id, workspace, edits, *targets):
        """One finished reply: snapshot, make the edits, finish (what around_turn does around a model turn)."""
        event = cp._start(f"chat:{session_id}", workspace)
        edits()
        ws.note_write(session_id, event['id'], list(targets), checkpoint_id=event['id'])
        cp._finish(event)
        ws.forget(session_id)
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
        if make_test_directory_link(link, self.vault):
            self.addCleanup(remove_test_directory_link, link)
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

    async def test_a_large_file_reads_as_ranges_of_lines_while_on(self):
        # 2.4.0, Chat §2 (workspace_line_ranges): a file too large to read whole opens as 2,000 lines at a time.
        from core import settings
        lines = [f"line {n} " + "y" * 600 for n in range(1, 4502)]
        (self.folder / "big.log").write_text("\n".join(lines) + "\n", newline="\n")
        (self.folder / "one.min.js").write_text("z" * (ws.RANGE_BYTES * 3))
        (self.folder / "blob.dat").write_bytes(b"a\n" * 10 + b"\0" * (confined_files.TEXT_CAP + 10))
        sid = self.chat(pinned=True)
        settings.update_settings(host_features={"workspace_line_ranges": False})
        self.addCleanup(settings.update_settings, host_features={})
        self.assertEqual((await self.get(sid, "file/lines", path="big.log")).status_code, 404, "not while it is off")
        settings.update_settings(host_features={})      # as a new Kairos has it
        self.assertTrue((await self.get(sid, "file", path="big.log")).json()["too_large"])
        first = (await self.get(sid, "file/lines", path="big.log")).json()
        self.assertEqual(first["range"], {"start": 1, "end": 2000 if 2000 * 607 < ws.RANGE_BYTES else first["range"]["end"],
                                          "more": True, "total": 4501}, "the file's lines are counted, for \"of N\"")
        shown = first["content"].split("\n")
        self.assertEqual(shown[0], lines[0])
        self.assertEqual(len(shown), first["range"]["end"])
        self.assertEqual(shown[-1], lines[first["range"]["end"] - 1], "whole lines only")
        self.assertLessEqual(len(first["content"].encode()), ws.RANGE_BYTES)
        self.assertFalse(first["cut"])
        following = (await self.get(sid, "file/lines", path="big.log", start=first["range"]["end"] + 1)).json()
        self.assertEqual(following["content"].split("\n")[0], lines[first["range"]["end"]], "the next range starts where it ended")
        last = (await self.get(sid, "file/lines", path="big.log", start=4401)).json()
        self.assertEqual(last["range"], {"start": 4401, "end": 4501, "more": False, "total": 4501})
        self.assertEqual(last["content"].split("\n")[-1], lines[-1])
        self.assertEqual((await self.get(sid, "file/lines", path="big.log", start=4502)).status_code, 400, "past the end")
        long_line = (await self.get(sid, "file/lines", path="one.min.js")).json()
        self.assertEqual((long_line["cut"], long_line["range"]["more"], long_line["range"]["end"]), (True, True, 1))
        self.assertEqual(len(long_line["content"]), ws.RANGE_BYTES, "a line longer than a range shows its start")
        self.assertEqual(long_line["range"]["total"], 1, "one line with no newline at the end")
        from unittest.mock import patch
        with patch.object(ws, "RANGE_SCAN_BYTES", 600_000):
            far = (await self.get(sid, "file/lines", path="big.log")).json()
        self.assertEqual((far["range"]["more"], far["range"]["total"]), (True, None), "past the scan limit the total is unknown")
        self.assertTrue((await self.get(sid, "file/lines", path="blob.dat")).json()["binary"])
        self.assertEqual((await self.get(sid, "file/lines", path="../outside.txt")).status_code, 400)
        app.dependency_overrides[require_user] = lambda: "someone-else"
        self.assertEqual((await self.get(sid, "file/lines", path="big.log")).status_code, 404, "owner only")

    async def test_preview_serves_local_images_with_a_restrictive_policy(self):
        assets = self.folder / "site" / "assets"
        assets.mkdir(parents=True)
        svg = b'<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>'
        (assets / "logo.svg").write_bytes(svg)
        (assets / "script.html").write_text("<script>alert(1)</script>")
        sid = self.chat(pinned=True)
        image = await self.get(sid, "preview-image", root="folder", path="site/assets/logo.svg")
        self.assertEqual((image.status_code, image.content, image.headers["Content-Type"]), (200, svg, "image/svg+xml"))
        self.assertEqual(image.headers["Content-Security-Policy"], "sandbox; default-src 'none'")
        self.assertEqual(image.headers["X-Content-Type-Options"], "nosniff")
        self.assertEqual(image.headers["Cache-Control"], "no-store")
        for path in ("https://example.test/logo.svg", "//example.test/logo.svg", "../vault/logo.svg",
                     "site/assets/script.html", ".env/logo.svg"):
            self.assertEqual((await self.get(sid, "preview-image", path=path)).status_code, 400, path)
        self.assertEqual((await self.get(sid, "preview-image", path="site/assets/missing.svg")).status_code, 404)
        self.assertEqual((await self.get(sid, "preview-image", root="p000000000000", path="site/assets/logo.svg")).status_code, 404)
        with patch.object(ws, "MAX_PREVIEW_IMAGE_BYTES", 4):
            self.assertEqual((await self.get(sid, "preview-image", path="site/assets/logo.svg")).status_code, 400)
        (self.vault / "logo.svg").write_bytes(svg)
        link = self.folder / "link"
        if make_test_directory_link(link, self.vault):
            self.addCleanup(remove_test_directory_link, link)
            self.assertEqual((await self.get(sid, "preview-image", path="link/logo.svg")).status_code, 400)
        app.dependency_overrides[require_user] = lambda: "other-owner"
        self.assertEqual((await self.get(sid, "preview-image", path="site/assets/logo.svg")).status_code, 404)

    # -- the vault chat (no pinned folder) ----------------------------------------------------------------------
    async def test_vault_chat_opens_at_the_common_parent_of_its_changes(self):
        (self.vault / "12 - Northwind" / "Week 1").mkdir(parents=True)
        (self.vault / "12 - Northwind" / "Capstone").mkdir()
        (self.vault / "Unrelated").mkdir()
        (self.vault / "Unrelated" / "x.md").write_text("x")
        sid = self.chat()
        before = (await self.get(sid, "roots")).json()
        self.assertEqual((before["roots"][0]["kind"], before["roots"][0]["start"], before["changed"]), ("vault", "", 0))
        self.assertTrue(before["can_pin"])

        def edits():
            (self.vault / "12 - Northwind" / "Week 1" / "lesson.md").write_text("# Lesson\n")
            (self.vault / "12 - Northwind" / "Capstone" / "plan.md").write_text("# Plan\n")
        self.turn(sid, None, edits, "12 - Northwind/Week 1/lesson.md", "12 - Northwind/Capstone/plan.md")
        after = (await self.get(sid, "roots")).json()
        self.assertEqual((after["roots"][0]["start"], after["changed"]), ("12 - Northwind", 2))
        listed = (await self.get(sid, "tree", path="12 - Northwind")).json()["entries"]
        self.assertEqual([(e["name"], e["changed"]) for e in listed], [("Capstone", "modified"), ("Week 1", "modified")])
        leaf = (await self.get(sid, "tree", path="12 - Northwind/Week 1")).json()["entries"]
        self.assertEqual([(e["name"], e["changed"]) for e in leaf], [("lesson.md", "added")])
        self.assertEqual([e["name"] for e in (await self.get(sid, "tree")).json()["entries"]],
                         ["12 - Northwind", "Unrelated"], "the top of the vault is one folder level, never a walk")

    # -- whether a chat has a workspace at all (2026-12-04) --------------------------------------------------------
    async def test_a_chat_has_a_workspace_only_with_a_reason(self):
        why = lambda sid: ws.reason(session_manager.get_session(sid))
        self.assertEqual(why(self.chat()), dict(show=False, why=[], made=0), "a plain question-and-answer chat has none")
        self.assertEqual(why(self.chat(pinned=True))["why"], ["folder"])
        made = self.chat(chat_files=[dict(id="a", origin="attachment"), dict(id="b", origin="created")])
        self.assertEqual(why(made), dict(show=True, why=["files"], made=1))
        self.assertFalse(why(self.chat(chat_files=[dict(id="a", origin="attachment")]))["show"], "an upload alone is no reason")
        # A reply that changed a file that was already there leaves its mark on the chat's own record.
        (self.vault / "note.md").write_text("one")
        edited = self.chat()
        self.turn(edited, None, lambda: (self.vault / "note.md").write_text("two"), "note.md")
        self.assertTrue(session_manager.get_session(edited).get("workspace_touched"))
        self.assertEqual(why(edited)["why"], ["files"])
        quiet = self.chat()
        self.turn(quiet, None, lambda: None)
        self.assertFalse(why(quiet)["show"], "a reply that changed nothing is no reason")
        # A file being written now is a reason before the reply ends.
        live = self.chat()
        event = cp._start(f"chat:{live}", None)
        (self.vault / "new.txt").write_text("x")
        ws.note_write(live, "t", ["new.txt"], checkpoint_id=event["id"])
        self.assertTrue(why(live)["show"])
        cp._finish(event)

    async def test_the_roots_answer_names_the_branch_of_a_pinned_repo_only(self):
        sid = self.chat(pinned=True)
        self.assertIsNone((await self.get(sid, "roots")).json()["roots"][0]["branch"], "a folder that is no repo")
        from services import chat_rail
        with patch.object(chat_rail, "_branch", return_value="feature/enrollments") as branch:
            self.assertEqual((await self.get(sid, "roots")).json()["roots"][0]["branch"], "feature/enrollments")
            self.assertIsNone((await self.get(self.chat(), "roots")).json()["roots"][0]["branch"], "the vault shows no branch")
            self.assertEqual(branch.call_count, 1)

    # -- roots follow the files (2026-12-04) ---------------------------------------------------------------------
    async def test_roots_follow_the_files_a_chat_wrote_outside_its_folder(self):
        base = Path(self.temp.name)
        repo, loose = base / "deliverables", base / "loose"
        (repo / ".git").mkdir(parents=True)
        (repo / "docs").mkdir()
        (repo / "secret.txt").write_text("in the repo, never written")
        loose.mkdir()
        week = self.vault / "12 - Northwind" / "Week 1"
        week.mkdir(parents=True)
        sid = self.chat(pinned=True)
        self.assertFalse(ws.reason(session_manager.get_session(sid))["why"] == ["folder", "files"])
        self.turn(sid, str(self.folder), lambda: ((repo / "docs" / "plan.md").write_text("# Plan"),
                                                 (loose / "a.txt").write_text("a"),
                                                 (week / "W1 Deliverable - Fix the Checkout.md").write_text("week 1")),
                  str(repo / "docs" / "plan.md"), str(loose / "a.txt"), str(week / "W1 Deliverable - Fix the Checkout.md"))
        self.assertEqual(ws.reason(session_manager.get_session(sid))["why"], ["folder", "files"], "outside edits count")
        roots = (await self.get(sid, "roots")).json()["roots"]
        by_label = {r["label"]: r for r in roots}
        self.assertEqual(roots[0]["id"], "vault", "the root of the newest file first")
        self.assertEqual(set(by_label), {"Vault", "loose", "deliverables", "project"}, "a git repo, a plain folder, the vault, its own folder")
        self.assertEqual(by_label["Vault"]["start"], "12 - Northwind/Week 1", "the vault opens where the chat worked")
        self.assertEqual(by_label["deliverables"]["changed"], 1)
        rid = by_label["deliverables"]["id"]
        self.assertRegex(rid, r"^p[0-9a-f]{12}$")
        self.assertEqual([e["name"] for e in (await self.get(sid, "tree", root=rid)).json()["entries"]], ["docs", "secret.txt"],
                         "the whole repo, read only")
        self.assertEqual((await self.get(sid, "file", root=rid, path="docs/plan.md")).json()["content"], "# Plan")
        self.assertEqual([f["path"] for f in (await self.get(sid, "changes", root=rid)).json()["files"]], ["docs/plan.md"])
        # A file card names a file whole, relative or clipped for display: it opens in its own root.
        found = (await self.get(sid, "locate", path=str(repo / "docs" / "plan.md"))).json()
        self.assertEqual(found, dict(root=rid, path="docs/plan.md"))
        clipped = str(week / "W1 Deliverable - Fix the Ch") + " … " + "xyz"
        self.assertEqual((await self.get(sid, "locate", path=clipped)).json(),
                         dict(root="vault", path="12 - Northwind/Week 1/W1 Deliverable - Fix the Checkout.md"))
        # Nothing the chat never touched becomes browsable: no root outside these, no way out of one.
        self.assertEqual((await self.get(sid, "locate", path=str(base / "elsewhere" / "x.txt"))).status_code, 404)
        self.assertEqual((await self.get(sid, "tree", root="p000000000000")).status_code, 404, "a made-up root")
        self.assertEqual((await self.get(sid, "file", root=rid, path="../loose/a.txt")).status_code, 400)
        self.assertEqual((await self.get(sid, "file", root=rid, path="docs/../../loose/a.txt")).status_code, 400)
        self.assertEqual((await self.get(sid, "tree", root=rid, path="..")).status_code, 400)
        link = repo / "out"
        if make_test_directory_link(link, base):
            self.addCleanup(remove_test_directory_link, link)
            self.assertEqual((await self.get(sid, "file", root=rid, path="out/loose/a.txt")).status_code, 400)
        other = self.chat()
        self.assertEqual((await self.get(other, "tree", root=rid)).status_code, 404, "another chat does not get this root")

    async def test_an_older_chat_finds_its_roots_in_its_replies_edit_steps(self):
        base = Path(self.temp.name)
        repo = base / "northwind"
        (repo / ".git").mkdir(parents=True)
        (repo / "Deliverable - Fix the Checkout That Oversold the Sale.md").write_text("old")
        target = str(repo / "Deliverable - Fix the Checkout That Ov") + " … rin"   # clipped for display, as kept
        sid = self.chat(messages=[dict(role="user", content="go"), dict(role="assistant", content="done", work=dict(steps=[
            dict(name="Read", kind="read", target=str(repo / "README.md"), ok=True),
            dict(name="Edit", kind="edit", target=target, ok=True),
            dict(name="Edit", kind="edit", target=str(base / "failed.md"), ok=False)]))])
        self.assertEqual(ws.reason(session_manager.get_session(sid)), dict(show=True, why=["files"], made=0))
        roots = (await self.get(sid, "roots")).json()["roots"]
        self.assertEqual([(r["label"], r["changed"]) for r in roots], [("northwind", 1)], "no vault: the chat never worked there")
        self.assertEqual((await self.get(sid, "locate", path=target)).json(),
                         dict(root=roots[0]["id"], path="Deliverable - Fix the Checkout That Oversold the Sale.md"))
        self.assertEqual(ws.reason(session_manager.get_session(self.chat(messages=[dict(role="assistant", content="x", work=dict(steps=[
            dict(name="Read", kind="read", target=str(repo / "a.md"), ok=True)]))])))["show"], False, "reading is no reason")

    async def test_an_edit_only_reply_resolves_relative_paths_in_the_vault(self):
        note = self.vault / "Course" / "note.md"
        note.parent.mkdir()
        note.write_text("updated")
        sid = self.chat(messages=[dict(role="assistant", content="Updated", work=dict(steps=[
            dict(name="Edit", kind="edit", target="Course/note.md", ok=True)]))])
        self.assertEqual(ws.reason(session_manager.get_session(sid)), dict(show=True, why=["files"], made=0))
        roots = (await self.get(sid, "roots")).json()["roots"]
        self.assertEqual([(r["id"], r["start"], r["changed"]) for r in roots], [("vault", "Course", 1)])

    async def test_a_download_only_reply_opens_its_generated_files_root(self):
        from core import image_gen
        generated = Path(self.temp.name) / "generated_files"
        generated.mkdir()
        (generated / "my notes.txt").write_text("done")
        with patch.object(image_gen, "GENERATED_FILES_DIR", str(generated)):
            url = "/generated-files/my%20notes.txt"
            for fields in (dict(messages=[dict(role="assistant", content=f"[Download]({url})")]),
                           dict(messages=[dict(role="assistant", content=url)]),
                           dict(artifact_urls=[url])):
                sid = self.chat(**fields)
                self.assertEqual(ws.reason(session_manager.get_session(sid)), dict(show=True, why=["files"], made=0))
                roots = (await self.get(sid, "roots")).json()["roots"]
                self.assertEqual([(r["label"], r["changed"]) for r in roots], [("Generated files", 1)])
                self.assertEqual((await self.get(sid, "file", root=roots[0]["id"], path="my notes.txt")).json()["content"],
                                 "done")
            for role, target in (("user", url), ("assistant", "/generated-files/..%2Foutside.txt"),
                                 ("assistant", "https://elsewhere.test" + url)):
                sid = self.chat(messages=[dict(role=role, content=f"[Download]({target})")])
                self.assertFalse(ws.reason(session_manager.get_session(sid))["show"])

    async def test_a_non_machine_account_can_open_its_own_generated_download(self):
        from core import image_gen
        generated = Path(accounts.account_dir()) / "generated_files"
        generated.mkdir(exist_ok=True)
        (generated / "notes.txt").write_text("done")
        with patch.object(image_gen, "GENERATED_FILES_DIR", str(generated)), \
             patch.object(accounts, "has_machine_access", return_value=False):
            sid = self.chat(artifact_urls=["/generated-files/notes.txt"])
            roots = (await self.get(sid, "roots")).json()["roots"]
            self.assertEqual([r["label"] for r in roots], ["Generated files"])
            self.assertEqual((await self.get(sid, "file", root=roots[0]["id"], path="notes.txt")).json()["content"],
                             "done")

    async def test_a_generated_file_opens_in_the_workspace_and_can_be_published(self):
        """CS-477 (2026-12-04): Codex built two .kt files in the generated files folder; the publisher refused that
        folder, the reply linked them by local path, and their cards opened an empty Chat files."""
        from core import chat_artifacts, image_gen
        gen = Path(self.temp.name) / "generated_files"
        gen.mkdir()
        (gen / "MainActivity.kt").write_text("class MainActivity")
        with patch.object(image_gen, "GENERATED_FILES_DIR", str(gen)):
            sid = self.chat(messages=[dict(role="assistant", content="done", work=dict(steps=[
                dict(name="apply_patch", kind="edit", target=str(gen / "MainActivity.kt"), ok=True)]))])
            roots = (await self.get(sid, "roots")).json()["roots"]
            self.assertEqual([(r["label"], r["changed"]) for r in roots], [("Generated files", 1)])
            found = (await self.get(sid, "locate", path=str(gen / "MainActivity.kt"))).json()
            self.assertEqual(found["path"], "MainActivity.kt")
            self.assertEqual((await self.get(sid, "file", root=found["root"], path="MainActivity.kt")).json()["content"],
                             "class MainActivity")
            published = chat_artifacts.publish(sid, str(gen / "MainActivity.kt"))
            self.assertTrue(published["url"].startswith("/generated-files/"))
            with self.assertRaises(Exception):
                chat_artifacts.publish(sid, str(Path(self.temp.name) / "elsewhere.kt"))

    # -- changes ------------------------------------------------------------------------------------------------
    async def test_changes_across_three_turns(self):
        (self.folder / "keep.txt").write_text("untouched\n")
        (self.folder / "gone.txt").write_text("temporary\n")
        sid = self.chat(pinned=True)
        pin = str(self.folder)
        self.turn(sid, pin, lambda: ((self.folder / "a.py").write_text("one\ntwo\nthree\n"),
                                     (self.folder / "gone.txt").write_text("temporary, edited\n")), "a.py", "gone.txt")
        self.turn(sid, pin, lambda: ((self.folder / "a.py").write_text("one\nTWO\nthree\nfour\n"),
                                     (self.folder / "b.md").write_text("# B\n"), (self.folder / "gone.txt").unlink()),
                  "a.py", "b.md", "gone.txt")
        self.turn(sid, pin, lambda: (self.folder / "b.md").write_text("# B\nmore\n"), "b.md")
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

    # -- 2.4.0, Chat §2: one turn's changes and line comments (host features) ---------------------
    def features(self, **on):
        from core import host_features
        return patch.object(host_features, "enabled", side_effect=lambda name: on.get(name, False))

    async def test_one_turns_changes_with_blob_ids_and_the_packet_names_its_checkpoint(self):
        sid = self.chat(pinned=True)
        pin = str(self.folder)
        first = self.turn(sid, pin, lambda: (self.folder / "a.py").write_bytes(b"one\n"), "a.py")
        second = self.turn(sid, pin, lambda: ((self.folder / "a.py").write_bytes(b"one\ntwo\n"),
                                              (self.folder / "b.md").write_text("# B\n")), "a.py", "b.md")
        with self.features():
            self.assertEqual((await self.get(sid, "changes", turn=first["id"])).status_code, 404, "not while it is off")
        self.assertEqual((await self.get(sid, "changes", turn=first["id"])).status_code, 200, "a new Kairos has it")
        with self.features(workspace_turn_changes=True):
            body = (await self.get(sid, "changes", turn=first["id"])).json()
            later = (await self.get(sid, "changes", turn=second["id"])).json()
            missing = (await self.get(sid, "changes", turn="no-such-turn")).json()
        self.assertTrue(body["found"])
        self.assertEqual([f["path"] for f in body["turn"]["files"]], ["a.py"])
        row = body["turn"]["files"][0]
        self.assertEqual((row["before"], row["after"]), (None, cp.blob_oid(b"one\n")))
        a2 = next(f for f in later["turn"]["files"] if f["path"] == "a.py")
        self.assertEqual((a2["before"], a2["after"]), (cp.blob_oid(b"one\n"), cp.blob_oid(b"one\ntwo\n")))
        self.assertEqual(later["totals"]["files"], 2)
        self.assertEqual(missing, {"root": body["root"], "found": False, "turn": None, "running": False})
        event = cp._start(f"chat:{sid}", pin)
        (self.folder / "c.txt").write_bytes(b"c\n")
        with self.features():
            plain = ws.note_write(sid, "t9", ["c.txt"], checkpoint_id=event["id"])
        self.assertNotIn("checkpoint", plain)
        self.assertNotIn("revision", plain["paths"][0])
        (self.folder / "c.txt").write_bytes(b"c2\n")
        with self.features(workspace_turn_changes=True):
            packet = ws.note_write(sid, "t9", ["c.txt"], checkpoint_id=event["id"])
        cp._finish(event)
        self.assertEqual(packet["checkpoint"], event["id"])
        self.assertEqual(packet["paths"][0]["revision"], cp.blob_oid(b"c2\n"))

    async def test_changes_since_a_cursor_in_at_most_six_areas(self):
        """Token §3: a changed-since cursor (host feature workspace_changes_cursor)."""
        sid = self.chat(pinned=True)
        pin = str(self.folder)
        first = self.turn(sid, pin, lambda: (self.folder / "a.py").write_bytes(b"one\n"), "a.py")
        self.assertEqual((await self.get(sid, "changes", since="none")).status_code, 404, "off by default")
        with self.features(workspace_changes_cursor=True, workspace_turn_changes=True):
            start = (await self.get(sid, "changes", since="none")).json()
            self.assertEqual((start["cursor"], start["reset"], [f["path"] for f in start["files"]]),
                             (first["id"], False, ["a.py"]))
            self.assertNotIn("patch", start["files"][0])
            with patch.object(ws, "changes", side_effect=AssertionError("an unchanged chat reads no diff")):
                same = (await self.get(sid, "changes", since=first["id"])).json()
            self.assertEqual((same["cursor"], same["files"], same["areas"], same["reset"]), (first["id"], [], [], False))

            def many():
                for folder in ("api", "web", "docs", "ops", "lib", "cli", "db"):
                    (self.folder / folder).mkdir()
                    (self.folder / folder / "x.txt").write_text(folder)
                (self.folder / "api" / "y.txt").write_text("y")
                (self.folder / "top.txt").write_text("t")
            names = [f"{f}/x.txt" for f in ("api", "web", "docs", "ops", "lib", "cli", "db")] + ["api/y.txt", "top.txt"]
            second = self.turn(sid, pin, many, *names)
            later = (await self.get(sid, "changes", since=first["id"])).json()
            self.assertEqual(later["cursor"], second["id"])
            self.assertEqual(sorted(f["path"] for f in later["files"]), sorted(names), "only what changed since")
            self.assertNotIn("a.py", [f["path"] for f in later["files"]])
            self.assertEqual(len(later["areas"]), 6)
            self.assertEqual((later["areas"][0]["area"], later["areas"][0]["files"]), ("api", 2))
            self.assertEqual(later["areas"][-1]["area"], "other")
            self.assertEqual(sum(a["files"] for a in later["areas"]), 9)
            self.assertEqual({f["area"] for f in later["files"]}, {a["area"] for a in later["areas"]})
            self.assertEqual(next(f for f in later["files"] if f["path"] == "top.txt")["area"], ".")
            self.assertTrue(all(f["turn"] == second["id"] for f in later["files"]))

            lost = (await self.get(sid, "changes", since="gone-turn")).json()
            self.assertTrue(lost["reset"], "a cursor this chat does not hold answers with everything, marked")
            self.assertEqual(len(lost["files"]), 10)
            self.assertEqual((await self.get(sid, "changes", since=first["id"], turn=first["id"])).status_code, 422)

            event = cp._start(f"chat:{sid}", pin)       # a turn in progress shows as live, the cursor stays
            (self.folder / "a.py").write_bytes(b"one\nlive\n")
            ws.note_write(sid, "t-live", ["a.py"], checkpoint_id=event["id"])
            with patch.object(ws, "_processing", return_value=True):
                live = (await self.get(sid, "changes", since=second["id"])).json()
            cp._finish(event)
            ws.forget(sid)
            self.assertEqual((live["cursor"], [(f["path"], f["live"]) for f in live["files"]]),
                             (second["id"], [("a.py", True)]))
            app.dependency_overrides[require_user] = lambda: "someone-else"
            other = await self.get(sid, "changes", since="none")
        self.assertEqual(other.status_code, 404, "another person's chat is not found")

    async def test_line_comments_follow_moved_lines_and_never_guess(self):
        (self.folder / "f.py").write_text("a\nb\nc\nd\ne\nf\ng\n")
        sid = self.chat(pinned=True)
        url = f"/api/sessions/{sid}/workspace/comments"
        with self.features():
            self.assertEqual((await self.client.post(url + "/anchor", json={"path": "f.py", "start": 3, "end": 4})).status_code, 404)
        with self.features(line_comment_anchors=True):
            made = await self.client.post(url + "/anchor", json={"path": "f.py", "start": 3, "end": 4})
            self.assertEqual(made.status_code, 200)
            found = made.json()
            self.assertEqual((found["selected"], found["before"], found["after"]), (["c", "d"], ["a", "b"], ["e", "f", "g"]))
            check = lambda: self.client.post(url + "/check", json={"anchors": [found]})
            self.assertEqual((await check()).json()["results"][0], {"status": "same", "start": 3, "end": 4})
            (self.folder / "f.py").write_text("new\nlines\na\nb\nc\nd\ne\nf\ng\n")
            self.assertEqual((await check()).json()["results"][0], {"status": "moved", "start": 5, "end": 6})
            (self.folder / "f.py").write_text("a\nb\nC\nd\ne\nf\ng\n")
            self.assertEqual((await check()).json()["results"][0]["status"], "changed")
            (self.folder / "f.py").write_text("a\nb\nc\nd\ne\nf\ng\nx\na\nb\nc\nd\ne\nf\ng\n")
            twice = (await check()).json()["results"][0]
            self.assertEqual((twice["status"], twice["reason"]), ("changed", "more than one place matches"))
            (self.folder / "f.py").unlink()
            self.assertEqual((await check()).json()["results"][0], {"status": "changed", "reason": "the file is gone"})
            self.assertEqual((await self.client.post(url + "/anchor", json={"path": "../x", "start": 1, "end": 1})).status_code, 400)
            self.assertEqual((await self.client.post(url + "/anchor", json={"path": "f.py", "start": 1, "end": 1})).status_code, 400)
            # Another folder under the same id, with the same file: a note of the first one is neither made nor checked there.
            (self.folder / "f.py").write_text("a\nb\nc\nd\ne\nf\ng\n")
            shown = (await self.get(sid, "file", path="f.py")).json()["folder"]
            other = Path(self.temp.name) / "another"
            shutil.copytree(self.folder, other)
            at = {"path": "f.py", "start": 3, "end": 4}
            for folder, code in ((shown, 200), (str(other), 409)):
                self.assertEqual((await self.client.post(url + "/anchor", json={**at, "folder": folder})).status_code, code)
                self.assertEqual((await self.client.post(url + "/check", json={"anchors": [found], "folder": folder})).status_code, code)
            session = session_manager.get_session(sid)
            session["workspace_dir"] = str(other)
            store.save_session(session)
            self.assertEqual((await self.client.post(url + "/anchor", json={**at, "folder": shown})).status_code, 409)
            self.assertEqual((await self.client.post(url + "/check", json={"anchors": [found], "folder": shown})).status_code, 409)
            (other / "f.py").unlink()
            self.assertEqual((await self.client.post(url + "/check", json={"anchors": [found], "folder": shown})).status_code, 409)
            for bad in ({**found, "selected": [], "end": found["start"] - 1}, {**found, "end": found["end"] + 1},
                        {**found, "selected": ["x" * 5000, "d"]}):
                self.assertEqual((await self.client.post(url + "/check", json={"anchors": [bad]})).status_code, 422)
            app.dependency_overrides[require_user] = lambda: "someone-else"
            other = await self.client.post(url + "/check", json={"anchors": [found]})
        self.assertEqual(other.status_code, 404, "another person's chat is not found")

    async def test_a_file_that_ends_where_it_began_or_was_made_and_removed_is_not_a_change(self):
        (self.folder / "same.txt").write_text("original\n")
        sid = self.chat(pinned=True)
        pin = str(self.folder)
        self.turn(sid, pin, lambda: ((self.folder / "same.txt").write_text("changed\n"), (self.folder / "tmp.txt").write_text("t")),
                  "same.txt", "tmp.txt")
        self.turn(sid, pin, lambda: ((self.folder / "same.txt").write_text("original\n"), (self.folder / "tmp.txt").unlink()),
                  "same.txt", "tmp.txt")
        body = (await self.get(sid, "changes")).json()
        self.assertEqual(body["files"], [])
        self.assertEqual(len(body["turns"]), 2, "each reply still shows what it did")

    async def test_the_viewer_gets_green_and_red_lines(self):
        (self.folder / "f.txt").write_text("a\nb\nc\n")
        sid = self.chat(pinned=True)
        self.turn(sid, str(self.folder), lambda: (self.folder / "f.txt").write_text("a\nB\nc\nd\n"), "f.txt")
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
                                     (self.vault / "unrelated.md").write_text("unrelated"),
                                     (self.folder / "in.txt").write_text("in")),
                  "in.txt", str(self.vault / "elsewhere.md"))
        body = (await self.get(sid, "changes")).json()
        self.assertEqual([f["path"] for f in body["files"]], ["in.txt"])
        self.assertEqual(len(body["outside"]), 1)
        self.assertEqual(body["outside"][0]["outside"], True)
        self.assertEqual(body["outside"][0]["name"], "elsewhere.md")
        self.assertNotIn("unrelated.md", str(body))
        self.assertEqual(set(body["outside"][0]), {"name", "outside"}, "a name, never contents")
        self.assertNotIn("secret vault note", (await self.get(sid, "changes")).text)
        self.assertEqual((await self.get(sid, "file", path="elsewhere.md")).status_code, 404)

    async def test_shell_create_modify_delete_on_the_pinned_folder_or_vault(self):
        for pinned, root in ((True, self.folder), (False, self.vault)):
            with self.subTest(pinned=pinned):
                sid = self.chat(pinned=pinned)
                (root / "modified.txt").write_text("before\n")
                (root / "deleted.txt").write_text("remove me\n")
                command = (["powershell.exe", "-NoProfile", "-Command",
                            "Set-Content added.txt new; Set-Content modified.txt after; Remove-Item deleted.txt"]
                           if os.name == "nt" else
                           ["bash", "-c", "printf 'new\\n' > added.txt; printf 'after\\n' > modified.txt; rm deleted.txt"])
                async with cp.around_turn(f"chat:{sid}", str(root) if pinned else None) as event:
                    subprocess.run(command, cwd=root, check=True, capture_output=True)
                    (root / "structured.txt").write_text("tool output\n")
                    ws.note_write(sid, event['id'], ["structured.txt"], checkpoint_id=event['id'])
                body = (await self.get(sid, "changes")).json()
                for rows in (body["files"], body["turns"][0]["files"]):
                    actual = {row["path"]: (row["status"], row.get("via_shell", False)) for row in rows}
                    self.assertEqual(actual, {"added.txt": ("added", True), "modified.txt": ("modified", True),
                                              "deleted.txt": ("deleted", True), "structured.txt": ("added", False)})

    async def test_turn_completion_sends_a_workspace_refresh_to_the_owner(self):
        sid = self.chat(pinned=True, owner="amy")
        self.addCleanup(chat_live._runs.pop, sid, None)
        endpoint = {"id": "e", "name": "E", "kind": "claude_cli"}

        class Brain:
            async def events(self_brain, prompt, stream=True):
                if prompt in ("structured", "same contents"):
                    yield runs.tool_started("write", "Write", {"file_path": str(self.folder / "tool.txt")})
                    (self.folder / "tool.txt").write_text("structured change")
                    yield runs.tool_finished("write", True, "written")
                elif prompt == "shell":
                    (self.folder / "shell.txt").write_text("unstructured change")
                elif prompt == "other root":
                    (self.vault / "other.txt").write_text("outside the pinned workspace")
                yield runs.text("reply")
                yield runs.result(True)

        for prompt in ("unchanged", "structured", "same contents", "shell", "other root"):
            with self.subTest(prompt=prompt):
                with (patch.object(chat_service, "_get_brain", AsyncMock(return_value=(Brain(), False))),
                      patch.object(chat_service, "_resolve_endpoint", return_value=endpoint),
                      patch.object(chat_service, "_compact_if_nearly_full", AsyncMock()),
                      patch.object(chat_service, "_reply_hook"),
                      patch.object(chat_service, "_record_turn_telemetry"),
                      patch.object(chat_live, "_ensure_ticker"),
                      patch.object(chat_live, "_broadcast"),
                      patch.object(chat_live, "broadcast_owner") as emit):
                    chat_live.start(sid, prompt, [], True, "", [], user="amy")
                    await chat_live._tasks[sid]
                self.assertEqual(chat_live.current_turn(sid)["status"], "done")
                packets = [call.args[0] for call in emit.call_args_list]
                changed = [p for p in packets if p["type"] == "workspace_changed"]
                self.assertEqual([p.get("finished", False) for p in changed],
                                 {"structured": [False, True], "shell": [True]}.get(prompt, []))
                # chat_file_status: a write step says writing, then saved, or unchanged when the disk already had it.
                status = [p for p in packets if p["type"] == "file_status"]
                self.assertEqual([row["status"] for p in status for row in p["files"]],
                                 {"structured": ["writing", "saved"], "same contents": ["writing", "unchanged"]}.get(prompt, []))
                self.assertEqual(len(changed) + len(status), len(packets), "and nothing else goes to the owner")
                for packet in packets:
                    self.assertEqual(chat_live.visible_packet(packet, "amy"), packet)
                    with patch("core.auth.auth_manager.is_admin", return_value=True):
                        self.assertIsNone(chat_live.visible_packet(packet, "bea"))

    async def test_shell_changes_exclude_private_names_and_other_checkpoint_roots(self):
        sid = self.chat(pinned=True)
        for name in (".git", ".aws"):
            (self.folder / name).mkdir()
        (self.folder / "credentials.json").write_text("old secret")

        def edits():
            for name in (".git/config", ".aws/credentials", ".env.production", "safe.txt"):
                (self.folder / name).write_text("generated")
            (self.folder / "credentials.json").unlink()
            (self.vault / "external.txt").write_text("vault content")
            (self.source / "external.txt").write_text("app checkout content")

        self.turn(sid, str(self.folder), edits)
        body = (await self.get(sid, "changes")).json()
        self.assertEqual([row['path'] for row in body['files']], ['safe.txt'])
        self.assertFalse(body['outside'])

    async def test_shell_changes_are_uncertain_for_both_overlapping_turns(self):
        one, two, three = self.chat(pinned=True), self.chat(pinned=True), self.chat()
        pin = str(self.folder)
        async with cp.around_turn(f"chat:{one}", pin):
            (self.folder / "first.txt").write_text("first")
            async with cp.around_turn(f"chat:{two}", pin):
                (self.folder / "overlap.txt").write_text("overlap")
                async with cp.around_turn(f"chat:{three}"):
                    (self.vault / "vault.txt").write_text("separate root")
        for sid, expected in ((one, {"first.txt", "overlap.txt"}), (two, {"overlap.txt"})):
            body = (await self.get(sid, "changes")).json()
            for rows in (body['files'], body['turns'][0]['files']):
                self.assertEqual({row['path'] for row in rows}, expected)
                self.assertTrue(all(row.get('uncertain') and not row.get('via_shell') for row in rows))
        separate = (await self.get(three, "changes")).json()['files']
        self.assertEqual([row['path'] for row in separate], ['vault.txt'])
        self.assertTrue(separate[0]['via_shell'])

    async def test_shell_file_must_still_match_the_after_checkpoint(self):
        sid = self.chat(pinned=True)
        recreated = self.folder / "recreated.txt"
        replaced = self.folder / "replaced.txt"
        recreated.write_text("original")
        event = cp._start(f"chat:{sid}", str(self.folder))
        recreated.unlink()
        replaced.write_text("checkpoint content")
        snapshot_all = cp._snapshot_all

        def snapshot_then_edit(roots):
            snapshots = snapshot_all(roots)
            recreated.write_text("back on disk")
            replaced.write_text("new content on disk")
            return snapshots

        with patch.object(cp, "_snapshot_all", side_effect=snapshot_then_edit):
            cp._finish(event)
        self.assertEqual((await self.get(sid, "changes")).json()['files'], [])

    # -- the live feed ------------------------------------------------------------------------------------------
    def test_a_finished_write_step_makes_a_paths_only_packet(self):
        sid = self.chat(pinned=True)
        def note(tool, arguments):
            event = runs.tool_started("t1", tool, arguments)
            return ws.note_write(sid, "turn1", event.data.get("write_paths", []))

        new = {"file_path": str(self.folder / "src" / "new.py"), "content": "SECRET OUTPUT"}
        with self.features():
            packet = note("Write", new)
            self.assertEqual(packet, {"type": "workspace_changed", "sessionId": sid, "turnId": "turn1",
                                      "paths": [{"root": "folder", "path": "src/new.py"}], "outside": []})
            relative = note("Edit", {"file_path": "notes.md"})
            self.assertEqual(relative["paths"], [{"root": "folder", "path": "notes.md"}])
        # As a new Kairos has it (workspace_turn_changes): the revision and checkpoint too, none for a file not on disk.
        packet = note("Write", new)
        self.assertEqual(packet, {"type": "workspace_changed", "sessionId": sid, "turnId": "turn1", "checkpoint": None,
                                  "paths": [{"root": "folder", "path": "src/new.py", "revision": None}], "outside": []})
        many = note("apply_patch", {"changes": [{"path": "a.py"}, {"path": "b.py"}]})
        self.assertEqual([p["path"] for p in many["paths"]], ["a.py", "b.py"])
        far = note("Write", {"path": str(self.vault / "far.md")})
        self.assertEqual((far["paths"], far["outside"]), ([], ["far.md"]))
        for tool, target in (("Bash", "ls"), ("Read", "notes.md"), ("Write", ".env"), ("Write", "../up.txt")):
            self.assertIsNone(note(tool, {"path": target}))
        self.assertNotIn("SECRET OUTPUT", str(packet))

    async def test_during_a_turn_a_written_file_is_diffed_against_the_turns_start(self):
        (self.folder / "f.txt").write_text("one\ntwo\n")
        sid = self.chat(pinned=True)
        pin = str(self.folder)
        event = cp._start(f"chat:{sid}", pin)
        with patch.object(ws, "_processing", return_value=True):
            (self.folder / "f.txt").write_text("one\nTWO\nthree\n")
            (self.folder / "new.txt").write_text("fresh\n")
            ws.note_write(sid, "t", ["f.txt", "new.txt"], checkpoint_id=event["id"])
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
            ws.note_write(sid, "t", ["f.txt"])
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

    async def test_a_save_names_the_folder_its_text_was_read_from(self):
        """AR41: "folder" and "vault" are ids of a role. The same file in another folder takes no text from the first."""
        base = Path(self.temp.name)
        one, two, first, second = base / "one", base / "two", base / "vault one", base / "vault two"
        for item in (one, first, second):
            (item / "src").mkdir(parents=True)
            (item / "src" / "a.txt").write_bytes(b"same\n")
        def git(folder, *args):
            subprocess.run(["git", "-c", "user.name=T", "-c", "user.email=t@t", "-c", "core.autocrlf=false", *args],
                           cwd=folder, check=True, capture_output=True)
        git(one, "init", "-q"), git(one, "add", "."), git(one, "commit", "-qm", "one"), git(one, "worktree", "add", "-q", str(two))
        copy = base / "copy"
        shutil.copytree(one / "src", copy / "src")
        name = "src/a.txt"

        async def save(sid, root, text, base_id, **more):
            return await self.client.put(f"/api/sessions/{sid}/workspace/file", params={"root": root},
                                         json={"path": name, "text": text, "base": base_id, **more})

        for other in (two, copy):   # another worktree of the same repository, then a plain copy
            (one / name).write_bytes(b"same\n")
            sid = self.chat(workspace_dir=str(one))
            read = (await self.get(sid, "file", path=name)).json()
            self.assertEqual(read["folder"], (await self.get(sid, "roots")).json()["roots"][0]["path"])
            session = session_manager.get_session(sid)
            session["workspace_dir"] = str(other)
            store.save_session(session)
            refused = await save(sid, "folder", "typed in one\n", read["base"], folder=read["folder"])
            self.assertEqual(refused.status_code, 409, refused.text)
            self.assertNotIn(str(other), refused.text)
            self.assertEqual((other / name).read_bytes(), b"same\n")
            self.assertEqual((one / name).read_bytes(), b"same\n", "the name is compared, it never chooses a file")
            now = (await self.get(sid, "file", path=name)).json()
            self.assertEqual((await save(sid, "folder", "typed in it\n", now["base"], folder=now["folder"])).status_code, 200)
            self.assertEqual((other / name).read_bytes(), b"typed in it\n")
            # A page from before this names no folder: the version alone decides, as it did.
            self.assertEqual((await save(sid, "folder", "older page\n", now["base"])).status_code, 409)
            now = (await self.get(sid, "file", path=name)).json()
            self.assertEqual((await save(sid, "folder", "older page\n", now["base"])).status_code, 200)

        # The vault, after another one was chosen; and two accounts, each with its own vault and the same file in it.
        vaults = {"amy": first, "bea": second}
        app.dependency_overrides[require_user] = lambda: self.who
        with patch.object(ws, "chosen_vault_dir", side_effect=lambda account=None: str(vaults[self.who])), \
                patch.object(accounts, "effective_account", side_effect=lambda *a, **k: self.who), \
                patch.object(accounts, "has_machine_access", return_value=True):
            self.who = "amy"
            hers = self.chat(owner="amy")
            read = (await self.get(hers, "file", path=name)).json()
            self.who = "bea"
            theirs = self.chat(owner="bea")
            self.assertEqual((await save(hers, "vault", "x\n", read["base"], folder=read["folder"])).status_code, 404)
            self.assertEqual((await save(theirs, "vault", "x\n", read["base"], folder=read["folder"])).status_code, 409)
            self.assertEqual((second / name).read_bytes(), b"same\n")
            self.who = "amy"
            vaults["amy"] = second
            self.assertEqual((await save(hers, "vault", "x\n", read["base"], folder=read["folder"])).status_code, 409)
            self.assertEqual([(v / name).read_bytes() for v in (first, second)], [b"same\n"] * 2)
            vaults["amy"] = first
            self.assertEqual((await save(hers, "vault", "x\n", read["base"], folder=read["folder"])).status_code, 200)
            self.assertEqual([(v / name).read_bytes() for v in (first, second)], [b"x\n", b"same\n"])

    async def test_nothing_here_writes(self):
        (self.folder / "a.txt").write_text("keep\n")
        sid = self.chat(pinned=True)
        self.turn(sid, str(self.folder), lambda: (self.folder / "b.txt").write_text("b\n"), "b.txt")
        def listing():
            return sorted((p.relative_to(self.folder).as_posix(), p.stat().st_mtime_ns, p.stat().st_size)
                          for p in self.folder.rglob("*") if p.is_file())
        before = listing()
        for what, params in (("roots", {}), ("tree", {}), ("file", {"path": "a.txt"}), ("changes", {})):
            await self.get(sid, what, **params)
        self.assertEqual(listing(), before)
        async def refuse(file):
            for method in ("post", "put", "delete", "patch"):
                for what in ("roots", "tree", "file", "changes"):
                    reply = await getattr(self.client, method)(f"/api/sessions/{sid}/workspace/{what}")
                    self.assertEqual(reply.status_code, file if what == "file" and method in ("post", "put") else 405,
                                     f"{method} {what}")
        # Saving and creating a file are the repository actions (workspace_repo_actions; scripts/test_workspace_repo.py):
        # they need a body that names the file, and are not there at all while the feature is off.
        await refuse(file=422)
        with self.features():
            await refuse(file=404)
        self.assertEqual(listing(), before)

    async def test_pin_requires_current_machine_grant_and_excludes_private_storage(self):
        sid = self.chat(pinned=True)
        (self.folder / "x.txt").write_text("mine")
        routes = [("roots", {}), ("tree", {}), ("file", {"path": "x.txt"}), ("changes", {})]
        with patch.object(accounts, "has_machine_access", return_value=False):
            for route, params in routes:
                self.assertEqual((await self.get(sid, route, **params)).status_code, 400)
            self.assertIsNone(ws.note_write(sid, "t", ["x.txt"]))
        private = self.folder / "accounts" / "another"
        private.mkdir(parents=True)
        (private / "x.txt").write_text("another account")
        private_sid = self.chat(workspace_dir=str(private))
        with patch.object(accounts, "ACCOUNTS_DIR", str(private.parent)), \
             patch.object(accounts, "effective_account", return_value="local"):
            for route, params in routes:
                self.assertEqual((await self.get(private_sid, route, **params)).status_code, 400)
            self.assertNotIn("accounts", [r["name"] for r in (await self.get(sid, "tree")).json()["entries"]])
            self.assertEqual((await self.get(sid, "file", path="accounts/another/x.txt")).status_code, 400)

    async def test_forge_pin_is_revalidated_at_each_entry_point(self):
        from services.forge_sessions import forge_sessions
        sid = self.chat(pinned=True, forge={"worktree": str(self.folder)})
        with patch.object(type(forge_sessions), "workspace", return_value=self.folder) as verified:
            self.assertEqual((await self.get(sid, "roots")).status_code, 200)
            self.assertEqual((await self.get(sid, "tree")).status_code, 200)
            self.assertEqual(verified.call_count, 2)
            verified.side_effect = ValueError("Forge worktree no longer registered")
            self.assertEqual((await self.get(sid, "changes")).status_code, 400)

    async def test_link_swapped_in_after_root_validation_cannot_be_opened_or_listed(self):
        sid = self.chat(pinned=True)
        sub = self.folder / "inside"
        sub.mkdir()
        (self.vault / "marker.txt").write_text("outside root")
        real = confined_files._open_child
        trial = self.folder / "trial-link"
        if not make_test_directory_link(trial, self.vault):
            if os.name == "nt":
                with patch.object(confined_files.win, "attributes", return_value=0x410):
                    self.assertEqual((await self.get(sid, "tree", path="inside")).status_code, 400)
            else:
                with patch.object(os, "open", side_effect=OSError(40, "no follow")):
                    self.assertEqual((await self.get(sid, "tree", path="inside")).status_code, 400)
            return
        remove_test_directory_link(trial)
        for route, name in (("file", "inside/marker.txt"), ("tree", "inside")):
            moved = self.folder / "saved"

            def swap(stack, parent, part, *args):
                if part == sub.name and not moved.exists():
                    sub.rename(moved)
                    self.assertTrue(make_test_directory_link(sub, self.vault))
                return real(stack, parent, part, *args)

            try:
                with patch.object(confined_files, "_open_child", side_effect=swap):
                    response = await self.get(sid, route, path=name)
                self.assertTrue(moved.exists(), "swap ran after opening the root")
                self.assertIn(response.status_code, (400, 404))
                self.assertNotIn("outside root", response.text)
            finally:
                if moved.exists():
                    remove_test_directory_link(sub)
                    moved.rename(sub)

    async def test_credentials_use_one_policy_for_tree_file_and_history(self):
        sid = self.chat(pinned=True)
        git = self.folder / ".git"
        store_path = self.folder / "credentials.json"
        env = self.folder / ".env.production"
        git.mkdir()
        (git / "config").write_text("git-private")
        self.turn(sid, str(self.folder), lambda: (env.write_text("env-private"), store_path.write_text("key-private")),
                  env.name, store_path.name)
        self.assertFalse((await self.get(sid, "tree")).json()["entries"])
        self.assertFalse((await self.get(sid, "changes")).json()["turns"])
        for path in (git, store_path, env):
            alias = short_test_name(path)
            requested = (alias or path.name) + ("/config" if path == git else "")
            self.assertEqual((await self.get(sid, "file", path=requested)).status_code, 400)
            if os.name == "nt" and not alias:
                disguise = self.folder / ("safe" if path == git else "safe.txt")
                if path == git:
                    disguise.mkdir()
                else:
                    disguise.write_text("canonical policy blocks this")
                canonical = confined_files.win.canonical

                def canonical_name(handle):
                    opened = Path(canonical(handle))
                    return str(path if opened == disguise else opened)

                with patch.object(confined_files.win, "canonical", side_effect=canonical_name):
                    self.assertEqual((await self.get(sid, "file", path=disguise.name)).status_code, 400)
                disguise.rmdir() if disguise.is_dir() else disguise.unlink()

    async def test_same_spelling_replacement_and_case_distinct_roots_cannot_inherit_history(self):
        sid = self.chat(pinned=True)
        pin = str(self.folder)
        event = self.turn(sid, pin, lambda: (self.folder / "f.txt").write_text("historical"), "f.txt")
        self.assertIn("historical", (await self.get(sid, "changes")).text)
        old_id = next(r["identity"] for r in event["roots"] if r["path"] == pin)
        self.folder.rename(self.folder.with_name("old-project"))
        self.folder.mkdir()
        (self.folder / "f.txt").write_text("new root")
        with confined_files.anchor(self.folder) as replacement:
            self.assertNotEqual(replacement.identity, old_id)
        self.assertEqual((await self.get(sid, "changes")).json()["turns"], [])
        self.assertEqual((await self.get(sid, "file", path="f.txt")).json()["content"], "new root")

        parent = self.folder / "case"
        parent.mkdir()
        if os.name == "nt":
            if subprocess.run(["fsutil", "file", "setCaseSensitiveInfo", str(parent), "enable"],
                              capture_output=True).returncode:
                return  # verified distinct identity at the same spelling above
        lower, upper = parent / "project", parent / "PROJECT"
        lower.mkdir()
        upper.mkdir()
        self.assertNotEqual(cp._repo(lower, create=False), cp._repo(upper, create=False))
        session_manager.set_workspace(sid, str(lower))
        self.turn(sid, str(lower), lambda: (lower / "visible.txt").write_text("lower-root bytes"), "visible.txt")
        self.assertIn("lower-root bytes", (await self.get(sid, "changes")).text)
        session_manager.set_workspace(sid, str(upper))
        (upper / "visible.txt").write_text("upper-root bytes")
        self.assertEqual((await self.get(sid, "changes")).json()["turns"], [])
        self.assertEqual((await self.get(sid, "file", path="visible.txt")).json()["content"], "upper-root bytes")

    async def test_metadata_cache_is_source_independent_in_both_directions(self):
        one, two = self.chat(pinned=True), self.chat(pinned=True)
        self.turn(one, str(self.folder), lambda: (self.folder / "one").write_text("first"), "one")
        self.turn(two, str(self.folder), lambda: (self.folder / "two").write_text("second"), "two")
        for sid, expected in ((one, "one"), (two, "two"), (one, "one")):
            self.assertEqual([row["path"] for row in (await self.get(sid, "changes")).json()["files"]], [expected])

    async def test_concurrent_change_to_a_written_file_is_not_attributed_after_the_step(self):
        sid = self.chat(pinned=True)
        event = cp._start(f"chat:{sid}", str(self.folder))
        written = self.folder / "same.txt"
        written.write_text("tool output")
        ws.note_write(sid, "t", ["same.txt"], checkpoint_id=event["id"])
        written.write_text("concurrent content")
        with patch.object(ws, "_processing", return_value=True):
            live = await self.get(sid, "changes")
            self.assertNotIn("concurrent content", live.text)
        cp._finish(event)
        self.assertEqual((await self.get(sid, "changes")).json()["turns"], [])

    async def test_requests_bound_scan_diff_blob_and_response_sizes(self):
        sid = self.chat(pinned=True)
        for i in range(12):
            (self.folder / f"{i}.txt").write_text("before\n")
        with patch.object(ws, "MAX_SCAN", 4):
            listed = (await self.get(sid, "tree")).json()
            self.assertTrue(listed["truncated"])
            self.assertLessEqual(len(listed["entries"]), 4)
        paths = [f"{i}.txt" for i in range(12)]

        def edits():
            for name in paths:
                (self.folder / name).write_text("after\n" * 500 + "x" * 80_000)
            (self.folder / "lines").write_text("\n" * (ws.MAX_DIFF_LINES + 1))
            (self.folder / "large").write_bytes(b"x" * (confined_files.TEXT_CAP + 1))

        self.turn(sid, str(self.folder), edits, *paths, "lines", "large")
        with patch.object(ws, "MAX_RESPONSE_BYTES", 600_000):
            reply = await self.get(sid, "changes")
        self.assertLessEqual(len(reply.content), 600_000)
        self.assertTrue(reply.json()["truncated"])
        files = {row["path"]: row for row in reply.json()["files"]}
        self.assertTrue(files["lines"]["too_large"])
        self.assertTrue(files["large"]["too_large"])
        with patch.object(ws, "MAX_EVENT_BYTES", 10):
            self.assertTrue((await self.get(sid, "changes")).json()["truncated"])

    async def test_cold_gets_do_not_seed_vault_or_create_checkpoint_repo_and_are_no_store(self):
        self.vault.rmdir()
        sid = self.chat()
        for what, params in (("roots", {}), ("tree", {}), ("file", {"path": "not-created"}), ("changes", {})):
            response = await self.get(sid, what, **params)
            self.assertEqual(response.headers["Cache-Control"], "no-store")
        self.assertEqual((await self.get(sid, "file")).headers["Cache-Control"], "no-store")
        self.assertFalse(self.vault.exists())
        self.assertFalse(cp.store().exists())
        (self.vault).mkdir()
        with self.assertRaises(FileNotFoundError):
            cp.read_blob(self.vault, "0" * 40)
        self.assertFalse(cp.store().exists())


class LivePacketVisibilityTests(unittest.TestCase):
    def test_the_packet_reaches_only_its_chats_owner(self):
        sid = None
        try:
            session = session_manager.create_session("Mine", owner_user="amy")
            sid = session["id"]
            packet = {"type": "workspace_changed", "sessionId": sid, "turnId": "t", "paths": [], "outside": []}
            self.assertEqual(chat_live.visible_packet(packet, "amy"), packet)
            self.assertIsNone(chat_live.visible_packet(packet, "bea"))
            with patch("core.auth.auth_manager.is_admin", return_value=True):
                self.assertIsNone(chat_live.visible_packet(packet, "bea"))
        finally:
            if sid:
                store.delete_all_sessions()

    def test_legacy_ownerless_chat_uses_the_database_account(self):
        with accounts.as_account("legacy"), patch("core.auth.auth_manager.username_for_account", return_value="amy"):
            session = session_manager.create_session("Legacy")
            try:
                sid = session["id"]
                packet = {"type": "workspace_changed", "sessionId": sid}
                self.assertEqual(chat_live.visible_packet(packet, "amy"), packet)
                with patch("core.auth.auth_manager.is_admin", return_value=True):
                    self.assertIsNone(chat_live.visible_packet(packet, "bea"))
            finally:
                store.delete_all_sessions()


if __name__ == "__main__":
    unittest.main()
