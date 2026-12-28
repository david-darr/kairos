"""The Workspace card's repository actions (services/workspace_repo.py, routes/chat_workspace_routes.py, 2.4.0,
host feature workspace_repo_actions): uncommitted changes in the chosen root, one file's diff, save and create,
commit, discard one and discard all. Owner only, limited to the root folder, never outside it. No model, no network.

Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_workspace_repo.py
"""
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
fixture_path = ROOT / "data" / f"test-workspace-repo-{os.getpid()}"
shutil.rmtree(fixture_path, ignore_errors=True)   # of an ended run whose process number came round again
fixture_path.mkdir(parents=True, exist_ok=True)
os.environ["JARVIS_DATA_DIR"] = str(fixture_path)
os.environ.pop("AUTH_ENABLED", None)
os.environ.pop("NO_COLOR", None)

from fastapi import FastAPI  # noqa: E402
from core import host_features  # noqa: E402
from core import session_manager_store as store  # noqa: E402
from core.middleware import SecurityHeadersMiddleware, require_user  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes import chat_workspace_routes  # noqa: E402
from services import chat_workspace as ws, workspace_repo  # noqa: E402
from test_data_support import TestDataDirectory, make_test_directory_link, remove_test_directory_link  # noqa: E402

app = FastAPI()
app.add_middleware(SecurityHeadersMiddleware)
app.include_router(chat_workspace_routes.router)


def tearDownModule():
    store.close()
    shutil.rmtree(fixture_path, ignore_errors=True)


def git(folder, *args):
    env = dict(os.environ, GIT_AUTHOR_NAME="T", GIT_AUTHOR_EMAIL="t@t", GIT_COMMITTER_NAME="T", GIT_COMMITTER_EMAIL="t@t")
    done = subprocess.run(["git", "-c", "core.autocrlf=false", *args], cwd=folder, env=env, capture_output=True, text=True)
    if done.returncode:
        raise AssertionError(done.stderr)
    return done.stdout


class RepoTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = TestDataDirectory("workspace-repo-")
        self.addCleanup(self.temp.cleanup)
        base = Path(self.temp.name)
        self.repo, self.folder = base / "repo", base / "repo" / "project"
        self.outside = self.repo / "other"
        for item in (self.folder, self.outside):
            item.mkdir(parents=True)
        self.vault = base / "vault"
        self.vault.mkdir()
        patcher = patch.object(ws, "chosen_vault_dir", return_value=str(self.vault))
        patcher.start()
        self.addCleanup(patcher.stop)
        flag = patch.object(host_features, "enabled", side_effect=lambda name: name == "workspace_repo_actions")
        flag.start()
        self.addCleanup(flag.stop)
        self.addCleanup(store.delete_all_sessions)
        app.dependency_overrides[require_user] = lambda: "amy"
        self.addCleanup(app.dependency_overrides.clear)
        self.client = self.browser()

    def browser(self, peer="127.0.0.1", inner=app):
        """A signed-in browser at `peer`: the Kairos computer itself, or another one over Tailscale."""
        client = httpx.AsyncClient(transport=httpx.ASGITransport(app=inner, client=(peer, 50000)), base_url=f"http://{peer}:8000")
        self.addAsyncCleanup(client.aclose)
        return client

    def init(self, commit=True):
        git(self.repo, "init", "-q")
        git(self.repo, "config", "user.name", "T")  # the person's own identity: commits never get one from Kairos
        git(self.repo, "config", "user.email", "t@t")
        (self.repo / ".gitignore").write_text("*.log\n")
        (self.folder / "a.txt").write_text("one\ntwo\nthree\n")
        (self.folder / "b.txt").write_text("keep\n")
        (self.outside / "o.txt").write_text("outside\n")
        if commit:
            git(self.repo, "add", "-A")
            git(self.repo, "commit", "-q", "-m", "first")

    def chat(self, owner="amy"):
        session = session_manager.create_session("Repo chat", owner_user=owner)
        session["workspace_dir"] = str(self.folder)
        return store.save_session(session)["id"]

    def url(self, sid, what):
        return f"/api/sessions/{sid}/workspace/{what}"

    async def status(self, sid):
        return (await self.client.get(self.url(sid, "repo"))).json()

    async def discard(self, sid, **body):
        """Discard one file, or all with confirm=True, as the card does: naming the folder it last read."""
        what = "repo/discard" if "path" in body else "repo/discard-all"
        return await self.client.post(self.url(sid, what), json={"folder": (await self.status(sid))["folder"], **body})

    async def test_flag_off_answers_404_for_every_route(self):
        sid = self.chat()
        with patch.object(host_features, "enabled", return_value=False):
            c, u = self.client, self.url
            answers = [await c.get(u(sid, "repo")), await c.get(u(sid, "repo/diff"), params={"path": "a"}),
                       await c.put(u(sid, "file"), json={}), await c.post(u(sid, "file"), json={}),
                       await c.post(u(sid, "repo/commit"), json={}), await c.post(u(sid, "repo/discard"), json={}),
                       await c.post(u(sid, "repo/discard-all"), json={})]
        self.assertEqual([a.status_code for a in answers], [404] * 7)
        self.assertIn("not available", answers[0].json()["detail"])

    async def test_status_lists_changes_in_the_root_only_with_untracked_as_added(self):
        self.init()
        sid = self.chat()
        clean = await self.status(sid)
        self.assertEqual((clean["files"], clean["totals"]["files"]), ([], 0))
        self.assertEqual(clean["repo"]["name"], "repo")
        (self.folder / "a.txt").write_text("one\nTWO\nthree\nfour\n")
        (self.folder / "b.txt").unlink()
        (self.folder / "new.txt").write_text("x\ny\n")
        (self.folder / "bin.dat").write_bytes(b"\0\1\2")
        (self.folder / "x.log").write_text("ignored\n")
        (self.outside / "o.txt").write_text("changed outside\n")
        (self.outside / "more.txt").write_text("untracked outside\n")
        data = await self.status(sid)
        rows = {r["path"]: (r["status"], r["added"], r["removed"]) for r in data["files"]}
        self.assertEqual(rows, {"a.txt": ("M", 2, 1), "b.txt": ("D", 0, 1), "new.txt": ("A", 2, 0), "bin.dat": ("A", 0, 0)})
        self.assertEqual(data["totals"], dict(files=4, added=4, removed=2))
        self.assertTrue(data["repo"]["branch"])

    async def test_a_repository_with_no_commits_lists_everything_as_added(self):
        self.init(commit=False)
        sid = self.chat()
        data = await self.status(sid)
        rows = {r["path"]: (r["status"], r["added"]) for r in data["files"]}
        self.assertEqual(rows, {"a.txt": ("A", 3), "b.txt": ("A", 1)})
        shown = (await self.client.get(self.url(sid, "repo/diff"), params={"path": "a.txt"})).json()
        self.assertEqual([l["kind"] for l in shown["lines"]], ["+", "+", "+"])

    async def test_a_root_outside_any_repository_has_no_repo_and_refuses_git_actions(self):
        plain = Path(tempfile.mkdtemp(prefix="plain-root-"))
        self.addCleanup(shutil.rmtree, plain, True)
        (plain / "f.txt").write_text("x\n")
        session = session_manager.create_session("Plain", owner_user="amy")
        session["workspace_dir"] = str(plain)
        sid = store.save_session(session)["id"]
        self.assertIsNone((await self.status(sid))["repo"])
        folder = (await self.status(sid))["folder"]
        for what, body in (("repo/commit", {"message": "m"}), ("repo/discard", {"path": "f.txt"}),
                           ("repo/discard-all", {"confirm": True})):
            self.assertEqual((await self.client.post(self.url(sid, what), json={**body, "folder": folder})).status_code, 400, what)
        self.assertTrue((plain / "f.txt").exists())

    async def test_diff_shows_hunks_against_head_and_untracked_as_all_added(self):
        self.init()
        sid = self.chat()
        (self.folder / "a.txt").write_text("one\nTWO\nthree\n")
        (self.folder / "new.txt").write_text("x\ny\n")
        got = (await self.client.get(self.url(sid, "repo/diff"), params={"path": "a.txt"})).json()
        self.assertEqual([(l["kind"], l["old"], l["new"], l["text"]) for l in got["lines"]],
                         [(" ", 1, 1, "one"), ("-", 2, None, "two"), ("+", None, 2, "TWO"), (" ", 3, 3, "three")])
        fresh = (await self.client.get(self.url(sid, "repo/diff"), params={"path": "new.txt"})).json()
        self.assertEqual([(l["kind"], l["new"], l["text"]) for l in fresh["lines"]], [("+", 1, "x"), ("+", 2, "y")])
        for bad in ("../other/o.txt", ".git/config", "/etc/passwd", "a\\b"):
            self.assertEqual((await self.client.get(self.url(sid, "repo/diff"), params={"path": bad})).status_code, 400, bad)

    async def test_save_needs_the_base_it_was_read_with(self):
        self.init()
        sid = self.chat()
        opened = (await self.client.get(self.url(sid, "file"), params={"path": "a.txt"})).json()
        (self.folder / "a.txt").write_text("changed elsewhere\n")
        stale = await self.client.put(self.url(sid, "file"), json={"path": "a.txt", "text": "mine\n", "base": opened["base"]})
        self.assertEqual(stale.status_code, 409)
        self.assertEqual((self.folder / "a.txt").read_text(), "changed elsewhere\n")
        fresh = (await self.client.get(self.url(sid, "file"), params={"path": "a.txt"})).json()
        saved = await self.client.put(self.url(sid, "file"), json={"path": "a.txt", "text": "mine\n", "base": fresh["base"]})
        self.assertEqual(saved.status_code, 200)
        self.assertEqual((self.folder / "a.txt").read_bytes(), b"mine\n")
        self.assertEqual(saved.json()["base"], (await self.client.get(self.url(sid, "file"), params={"path": "a.txt"})).json()["base"])
        (self.folder / "bin.dat").write_bytes(b"\0\1")
        binary = await self.client.put(self.url(sid, "file"), json={"path": "bin.dat", "text": "x", "base": "0" * 40})
        self.assertEqual(binary.status_code, 400)
        self.assertEqual((await self.client.put(self.url(sid, "file"), json={"path": "nope.txt", "text": "x", "base": "0" * 40})).status_code, 404)

    async def test_a_save_that_fails_midway_leaves_the_file_as_it_was(self):
        self.init()
        sid = self.chat()
        opened = (await self.client.get(self.url(sid, "file"), params={"path": "a.txt"})).json()
        before = (self.folder / "a.txt").read_bytes()
        real, broke = os.fsync, []

        def full(number):
            if not broke:
                broke.append(number)
                raise OSError(28, "No space left on device")
            return real(number)
        with patch.object(workspace_repo.os, "fsync", full):
            failed = await self.client.put(self.url(sid, "file"), json={"path": "a.txt", "text": "mine, and longer than it was before\n", "base": opened["base"]})
        self.assertTrue(broke)
        self.assertGreaterEqual(failed.status_code, 400)
        self.assertEqual((self.folder / "a.txt").read_bytes(), before)

    async def test_a_new_file_that_exists_is_refused_and_folders_are_made_inside_the_root(self):
        self.init()
        sid = self.chat()
        again = await self.client.post(self.url(sid, "file"), json={"path": "a.txt", "text": "x"})
        self.assertEqual(again.status_code, 409)
        self.assertEqual((self.folder / "a.txt").read_text(), "one\ntwo\nthree\n")
        made = await self.client.post(self.url(sid, "file"), json={"path": "deep/er/n.txt", "text": "hi\n"})
        self.assertEqual(made.status_code, 200)
        self.assertEqual((self.folder / "deep" / "er" / "n.txt").read_bytes(), b"hi\n")
        empty = await self.client.post(self.url(sid, "file"), json={"path": "empty.txt"})
        self.assertEqual(empty.status_code, 200)
        self.assertEqual((self.folder / "empty.txt").read_bytes(), b"")

    async def test_paths_cannot_escape_the_root_or_reach_git(self):
        self.init()
        sid = self.chat()
        (self.vault / "target.txt").write_text("secret\n")
        for bad in ("../other/x.txt", "..", "a/../../x.txt", "/tmp/x.txt", "C:/x.txt", "back\\slash", ".git/config",
                    "sub/.git/hooks/pre-commit", ".env", "nul"):
            for method, body in (("post", {"path": bad, "text": "x"}), ("put", {"path": bad, "text": "x", "base": "0" * 40})):
                answer = await getattr(self.client, method)(self.url(sid, "file"), json=body)
                self.assertIn(answer.status_code, (400, 404), (method, bad))
            self.assertEqual((await self.client.post(self.url(sid, "repo/discard"), json={"path": bad})).status_code, 400, bad)
        self.assertFalse((self.outside / "x.txt").exists())
        link = self.folder / "link"
        if make_test_directory_link(link, self.vault):
            self.addCleanup(remove_test_directory_link, link)
            for method, body in (("post", {"path": "link/new.txt", "text": "x"}),
                                 ("put", {"path": "link/target.txt", "text": "x", "base": "0" * 40})):
                answer = await getattr(self.client, method)(self.url(sid, "file"), json=body)
                self.assertEqual(answer.status_code, 400, method)
            self.assertEqual((self.vault / "target.txt").read_text(), "secret\n")
            self.assertFalse((self.vault / "new.txt").exists())

    async def test_commit_commits_every_listed_file_only_within_the_root(self):
        self.init()
        sid = self.chat()
        (self.folder / "a.txt").write_text("edited\n")
        (self.folder / "new.txt").write_text("n\n")
        (self.folder / "b.txt").unlink()
        (self.outside / "o.txt").write_text("outside edit\n")
        git(self.repo, "add", "other/o.txt")  # staged outside the root: not part of this commit
        empty = await self.client.post(self.url(sid, "repo/commit"), json={"message": "   "})
        self.assertEqual(empty.status_code, 400)
        done = await self.client.post(self.url(sid, "repo/commit"), json={"message": "Save my work"})
        self.assertEqual(done.status_code, 200, done.text)
        self.assertEqual(done.json()["commit"], git(self.repo, "rev-parse", "--short", "HEAD").strip())
        self.assertEqual(git(self.repo, "log", "-1", "--format=%s").strip(), "Save my work")
        self.assertEqual(sorted(git(self.repo, "show", "--name-only", "--format=", "HEAD").split()),
                         ["project/a.txt", "project/b.txt", "project/new.txt"])
        self.assertEqual((await self.status(sid))["files"], [])
        self.assertIn("other/o.txt", git(self.repo, "diff", "--cached", "--name-only"))
        again = await self.client.post(self.url(sid, "repo/commit"), json={"message": "nothing"})
        self.assertEqual((again.status_code, "no changes" in again.json()["detail"].lower()), (400, True))

    async def test_commit_in_a_repository_with_no_commits(self):
        self.init(commit=False)
        sid = self.chat()
        done = await self.client.post(self.url(sid, "repo/commit"), json={"message": "First"})
        self.assertEqual(done.status_code, 200, done.text)
        self.assertEqual(sorted(git(self.repo, "show", "--name-only", "--format=", "HEAD").split()),
                         ["project/a.txt", "project/b.txt"])

    async def test_commit_without_the_persons_git_identity_is_refused(self):
        self.init()
        sid = self.chat()
        (self.folder / "a.txt").write_text("edited\n")
        from unittest import mock
        from services import workspace_repo
        real = workspace_repo._git
        def no_identity(path, *args, **options):
            return (1, "") if args[:2] == ("config", "--get") else real(path, *args, **options)
        with mock.patch.object(workspace_repo, "_git", no_identity), \
                mock.patch.dict(os.environ, {"GIT_AUTHOR_NAME": "", "GIT_AUTHOR_EMAIL": ""}):
            refused = await self.client.post(self.url(sid, "repo/commit"), json={"message": "Mine"})
        self.assertEqual(refused.status_code, 400)
        self.assertIn("name and email", refused.json()["detail"])
        self.assertEqual(git(self.repo, "log", "--format=%s").split(), ["first"], "nothing was committed")

    async def test_open_a_folder_changes_only_the_cards_view(self):
        self.init()
        sid = self.chat()
        elsewhere = Path(self.temp.name) / "elsewhere"
        elsewhere.mkdir()
        git(elsewhere, "init", "-q")
        (elsewhere / "e.txt").write_text("e\n")
        opened = await self.client.post(self.url(sid, "open"), json={"path": str(elsewhere)})
        self.assertEqual(opened.status_code, 200, opened.text)
        rid = opened.json()["root"]
        self.assertTrue(rid.startswith("o"))
        session = session_manager.get_session(sid)
        self.assertEqual(Path(session["workspace_dir"]), self.folder, "the chat's own tools keep their folder")
        roots = (await self.client.get(self.url(sid, "roots"))).json()["roots"]
        self.assertIn(rid, [r["id"] for r in roots], "it is in the card's list of repositories")
        listed = (await self.client.get(self.url(sid, "repo"), params={"root": rid})).json()
        self.assertEqual([f["path"] for f in listed["files"]], ["e.txt"])
        again = await self.client.post(self.url(sid, "open"), json={"path": str(elsewhere)})
        self.assertEqual(again.json()["root"], rid)
        self.assertEqual(len(session_manager.get_session(sid)["workspace_opened"]), 1, "opening it twice keeps one")
        self.assertEqual((await self.client.delete(self.url(sid, "open"), params={"root": "folder"})).status_code, 404,
                         "the chat's own folder cannot be closed here")
        self.assertEqual((await self.client.delete(self.url(sid, "open"), params={"root": rid})).status_code, 200)
        roots = (await self.client.get(self.url(sid, "roots"))).json()["roots"]
        self.assertNotIn(rid, [r["id"] for r in roots])
        self.assertEqual((await self.client.get(self.url(sid, "repo"), params={"root": rid})).status_code, 404)

    async def test_open_a_folder_refuses_what_a_chat_folder_would_refuse(self):
        sid = self.chat()
        for path in (str(Path(self.temp.name) / "missing"), os.path.abspath(os.sep)):
            refused = await self.client.post(self.url(sid, "open"), json={"path": path})
            self.assertEqual(refused.status_code, 400, path)
        from core import accounts
        with patch.object(accounts, "has_machine_access", return_value=False):
            denied = await self.client.post(self.url(sid, "open"), json={"path": str(self.outside)})
        self.assertEqual(denied.status_code, 400)
        self.assertNotIn("workspace_opened", session_manager.get_session(sid) or {})
        bob = self.chat(owner="bob")
        self.assertEqual((await self.client.post(self.url(bob, "open"), json={"path": str(self.outside)})).status_code, 404)

    async def test_discard_puts_one_file_back_and_deletes_an_untracked_one(self):
        self.init()
        sid = self.chat()
        (self.folder / "a.txt").write_text("edited\n")
        (self.folder / "b.txt").write_text("also edited\n")
        (self.folder / "new.txt").write_text("n\n")
        (self.outside / "o.txt").write_text("outside edit\n")
        self.assertEqual((await self.discard(sid, path="a.txt")).status_code, 200)
        self.assertEqual((self.folder / "a.txt").read_text(), "one\ntwo\nthree\n")
        self.assertEqual((self.folder / "b.txt").read_text(), "also edited\n")
        self.assertEqual((await self.discard(sid, path="new.txt")).status_code, 200)
        self.assertFalse((self.folder / "new.txt").exists())
        self.assertEqual((await self.discard(sid, path="a.txt")).status_code, 400)
        self.assertEqual((self.outside / "o.txt").read_text(), "outside edit\n")
        (self.folder / "staged.txt").write_text("s\n")
        git(self.repo, "add", "project/staged.txt")
        self.assertEqual((await self.discard(sid, path="staged.txt")).status_code, 200)
        self.assertFalse((self.folder / "staged.txt").exists())
        self.assertEqual(git(self.repo, "status", "--porcelain", "--", "project").rstrip().splitlines(), [" M project/b.txt"])

    async def test_discard_all_deletes_untracked_keeps_ignored_and_leaves_outside_alone(self):
        self.init()
        sid = self.chat()
        (self.folder / "a.txt").write_text("edited\n")
        (self.folder / "b.txt").unlink()
        (self.folder / "new.txt").write_text("n\n")
        (self.folder / "dir").mkdir()
        (self.folder / "dir" / "u.txt").write_text("u\n")
        (self.folder / "x.log").write_text("ignored\n")
        (self.folder / "staged.txt").write_text("s\n")
        git(self.repo, "add", "project/staged.txt")
        (self.outside / "o.txt").write_text("outside edit\n")
        (self.outside / "more.txt").write_text("untracked outside\n")
        (self.repo / "y.log").write_text("ignored outside\n")
        refused = await self.client.post(self.url(sid, "repo/discard-all"), json={"confirm": False})
        self.assertEqual(refused.status_code, 422)
        self.assertEqual((await self.client.post(self.url(sid, "repo/discard-all"), json={})).status_code, 422)
        self.assertTrue((self.folder / "new.txt").exists())
        done = await self.discard(sid, confirm=True)
        self.assertEqual(done.status_code, 200, done.text)
        self.assertEqual(done.json()["discarded"], 5)
        self.assertEqual((self.folder / "a.txt").read_text(), "one\ntwo\nthree\n")
        self.assertEqual((self.folder / "b.txt").read_text(), "keep\n")
        for gone in ("new.txt", "dir/u.txt", "dir", "staged.txt"):
            self.assertFalse((self.folder / gone).exists(), gone)
        self.assertEqual((self.folder / "x.log").read_text(), "ignored\n")
        self.assertEqual((self.outside / "o.txt").read_text(), "outside edit\n")
        self.assertTrue((self.outside / "more.txt").exists())
        self.assertTrue((self.repo / "y.log").exists())
        self.assertEqual((await self.status(sid))["files"], [])

    async def test_nothing_is_done_in_another_folder_than_the_card_last_read(self):
        """The root id "folder" stays when the chat gets another folder (here another worktree of the same repository,
        with the same files changed). A step asked for while the card showed the first one is refused, in both."""
        self.init()
        two = Path(self.temp.name) / "two"
        git(self.repo, "worktree", "add", "-q", "-b", "second", str(two))
        self.addCleanup(git, self.repo, "worktree", "prune")
        other = two / "project"
        for folder in (self.folder, other):
            (folder / "a.txt").write_text("edited\n")
            (folder / "new.txt").write_text("n\n")
        sid = self.chat()
        read = (await self.status(sid))["folder"]
        self.assertEqual(read, (await self.client.get(self.url(sid, "roots"))).json()["roots"][0]["path"])
        session = session_manager.get_session(sid)
        session["workspace_dir"] = str(other)
        store.save_session(session)

        def now():
            return [(git(f, "rev-parse", "HEAD"), git(f, "status", "--porcelain"),
                     {p.name: p.read_text() for p in f.iterdir()}) for f in (self.folder, other)]
        before = now()
        steps = [("repo/discard", {"path": "a.txt"}), ("repo/discard", {"path": "new.txt"}),
                 ("repo/discard-all", {"confirm": True}), ("repo/commit", {"message": "mine"}), ("file", {"path": "made.txt"})]
        for what, body in steps:
            refused = await self.client.post(self.url(sid, what), params={"root": "folder"}, json={**body, "folder": read})
            self.assertEqual(refused.status_code, 409, f"{what}: {refused.text}")
            self.assertNotIn(str(other), refused.text)
            self.assertEqual(now(), before, what)
        # An older page names no folder. What cannot be undone is refused; a commit and a new file go on as they did.
        for what, body in steps[:3]:
            for unnamed in ({}, {"folder": None}, {"folder": ""}):
                self.assertEqual((await self.client.post(self.url(sid, what), json={**body, **unnamed})).status_code, 409, what)
        self.assertEqual(now(), before)
        for what, body in reversed(steps[3:]):
            self.assertEqual((await self.client.post(self.url(sid, what), json=body)).status_code, 200, what)
        # Naming the folder shown now, each step is done there and only there.
        (other / "a.txt").write_text("again\n")
        self.assertEqual((await self.discard(sid, path="a.txt")).status_code, 200)
        self.assertEqual((other / "a.txt").read_text(), "edited\n")
        (other / "b.txt").write_text("again\n")
        self.assertEqual((await self.discard(sid, confirm=True)).json()["discarded"], 1)
        named = (await self.status(sid))["folder"]
        self.assertEqual((await self.client.post(self.url(sid, "file"), json={"path": "more.txt", "folder": named})).status_code, 200)
        self.assertEqual((await self.client.post(self.url(sid, "repo/commit"), json={"message": "more", "folder": named})).status_code, 200)
        self.assertEqual(now()[0], before[0], "the first folder was never touched")

    def test_every_step_in_a_root_names_the_folder_shown(self):
        """One added later too: a request that acts in one of the card's roots carries the folder's real path, or is
        named here with why it needs none."""
        without = {
            "PUT follow": "a preference of the chat", "POST open": "adds a folder to the card's list, by its path",
            "DELETE open": "takes a folder off the card's list", "POST reconnect": "gives the chat a folder, by its path",
            **{f"{method} terminals/{{terminal_id}}{more}": "a running terminal, which stays in its own folder" for method, more in
               (("POST", "/input"), ("POST", "/resize"), ("PATCH", ""), ("DELETE", ""))},
            "POST app/start": "asks each time, naming the exact command and folder (forge_apps)",
            "POST app/restart": "the same question; a run in another folder is forgotten first",
            "POST app/stop": "stops the chat's own running site", "POST app/show-window": "brings its window forward"}
        guarded, others = set(), set()
        for route in chat_workspace_routes.router.routes:
            for method in route.methods - {"GET", "HEAD"}:
                name = f"{method} {route.path.split('/workspace/')[1]}"
                body = route.body_field and next(iter(route.dependant.body_params), None)
                fields = getattr(getattr(body, "type_", None) or getattr(getattr(body, "field_info", None), "annotation", None), "model_fields", {})
                (guarded if "folder" in fields else others).add(name)
        self.assertEqual(guarded, {"PUT file", "POST file", "POST repo/commit", "POST repo/discard", "POST repo/discard-all",
                                   "POST terminals", "POST comments/anchor", "POST comments/check"})
        self.assertEqual(others, set(without))

    async def test_only_the_kairos_computer_saves_commits_or_opens_a_folder(self):
        """The chat's own owner, signed in from another computer over Tailscale or through the public address, is refused
        every repository action before anything runs or is written, and still reads the chat's files as in 2.3."""
        from core import remote_tunnel
        self.init()
        sid = self.chat()
        (self.folder / "a.txt").write_text("edited\n")
        head = git(self.repo, "rev-parse", "HEAD")

        async def public(scope, receive, send):
            await app({**scope, remote_tunnel.TUNNEL_MARK: remote_tunnel.TUNNEL_VALUE}, receive, send)
        for away in (self.browser("100.64.0.7"), self.browser(inner=public)):
            with patch("services.workspace_repo._git", side_effect=AssertionError("git ran")):
                for method, what, body in (("GET", "repo", None), ("GET", "repo/diff?path=a.txt", None),
                                           ("PUT", "file", {"path": "a.txt", "text": "x", "base": "0"}),
                                           ("POST", "file", {"path": ".git/hooks/pre-commit", "text": "x"}),
                                           ("POST", "file", {"path": "n.txt"}), ("POST", "repo/commit", {"message": "m"}),
                                           ("POST", "repo/discard", {"path": "a.txt"}),
                                           ("POST", "repo/discard-all", {"confirm": True}),
                                           ("POST", "open", {"path": str(self.outside)}), ("DELETE", "open?root=o123", None)):
                    answer = await away.request(method, self.url(sid, what), **({"json": body} if body is not None else {}))
                    self.assertEqual((answer.status_code, answer.json()["detail"]),
                                     (403, "This can only be done on the computer Kairos runs on."), f"{method} {what}")
            read = await away.get(self.url(sid, "file"), params={"path": "a.txt", "root": "folder"})
            self.assertEqual((read.status_code, (read.json().get("content") or "").strip()), (200, "edited"), read.text)
        self.assertEqual(git(self.repo, "rev-parse", "HEAD"), head)
        self.assertEqual((self.folder / "a.txt").read_text(), "edited\n")
        self.assertFalse((self.folder / "n.txt").exists())
        self.assertEqual((await self.client.get(self.url(sid, "repo"))).status_code, 200, "at the computer it works")

    def test_every_new_write_is_for_the_kairos_computer(self):
        """One added later too: a write under a chat's workspace asks whether the request was made on this computer,
        unless it is named here. Starting, restarting and stopping an app over Tailscale were in 2.3 (an admin's)."""
        import inspect
        named = {"comments/anchor", "comments/check", "follow", "app/start", "app/restart", "app/stop"}
        checks = {chat_workspace_routes._repo_flag, chat_workspace_routes.terminal_user}
        open_to_others = set()
        for route in chat_workspace_routes.router.routes:
            if route.methods <= {"GET", "HEAD"}:
                continue
            asked = {d.call for d in route.dependant.dependencies} & checks
            if not asked and "computer_only(request)" not in inspect.getsource(route.endpoint):
                open_to_others.add(route.path.split("/workspace/")[1])
        self.assertEqual(open_to_others, named)

    async def test_a_non_owner_gets_404_everywhere(self):
        self.init()
        sid = self.chat()
        (self.folder / "a.txt").write_text("edited\n")
        app.dependency_overrides[require_user] = lambda: "bea"
        c, u = self.client, self.url
        answers = [await c.get(u(sid, "repo")), await c.get(u(sid, "repo/diff"), params={"path": "a.txt"}),
                   await c.put(u(sid, "file"), json={"path": "a.txt", "text": "x", "base": "0"}),
                   await c.post(u(sid, "file"), json={"path": "n.txt"}),
                   await c.post(u(sid, "repo/commit"), json={"message": "m"}),
                   await c.post(u(sid, "repo/discard"), json={"path": "a.txt"}),
                   await c.post(u(sid, "repo/discard-all"), json={"confirm": True}),
                   await c.post(u(sid, "open"), json={"path": str(self.outside)}),
                   await c.delete(u(sid, "open"), params={"root": "o123"})]
        self.assertEqual([a.status_code for a in answers], [404] * 9)
        self.assertEqual((self.folder / "a.txt").read_text(), "edited\n")


if __name__ == "__main__":
    unittest.main()
