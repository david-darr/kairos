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
from services import chat_workspace as ws  # noqa: E402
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
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)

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
        for what, body in (("repo/commit", {"message": "m"}), ("repo/discard", {"path": "f.txt"}),
                           ("repo/discard-all", {"confirm": True})):
            self.assertEqual((await self.client.post(self.url(sid, what), json=body)).status_code, 400, what)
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
        self.assertEqual((await self.client.post(self.url(sid, "repo/discard"), json={"path": "a.txt"})).status_code, 200)
        self.assertEqual((self.folder / "a.txt").read_text(), "one\ntwo\nthree\n")
        self.assertEqual((self.folder / "b.txt").read_text(), "also edited\n")
        self.assertEqual((await self.client.post(self.url(sid, "repo/discard"), json={"path": "new.txt"})).status_code, 200)
        self.assertFalse((self.folder / "new.txt").exists())
        self.assertEqual((await self.client.post(self.url(sid, "repo/discard"), json={"path": "a.txt"})).status_code, 400)
        self.assertEqual((self.outside / "o.txt").read_text(), "outside edit\n")
        (self.folder / "staged.txt").write_text("s\n")
        git(self.repo, "add", "project/staged.txt")
        self.assertEqual((await self.client.post(self.url(sid, "repo/discard"), json={"path": "staged.txt"})).status_code, 200)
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
        done = await self.client.post(self.url(sid, "repo/discard-all"), json={"confirm": True})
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
