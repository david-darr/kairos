"""Reading a project's state uses only Kairos's own Git settings and the person's: a harmless marker is set in each place a
project's settings can name a program, and no read leaves it (core/git_read.py). What a
person presses still uses the project's settings, and a git-lfs project shows its files right. Real git, made-up projects
in a temporary folder, no network.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_git_read.py
"""
import asyncio
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "cli")]
from scripts.tab_test_support import TemporaryDirectory

_DATA = TemporaryDirectory(prefix="kairos-gitread-", dir=tempfile.gettempdir())
os.environ.update(JARVIS_DATA_DIR=str(Path(_DATA.name) / "data"), JARVIS_VAULT_DIR=str(Path(_DATA.name) / "vault"), AUTH_ENABLED="false")
for part in ("data", "vault"):
    (Path(_DATA.name) / part).mkdir()

from cli.kairos_cli import model as cli_model
from core import accounts, file_checkpoints, git_read, sandbox
from services import forge_git, workspace_repo
from services.forge_sessions import ForgeSessions

HAS_LFS = shutil.which("git-lfs") is not None


def git(folder, *args, check=True, env=None):
    done = subprocess.run(["git", "-c", "core.autocrlf=false", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test",
                           "-c", "commit.gpgsign=false", "-c", "protocol.file.allow=always", *args], cwd=folder, stdin=subprocess.DEVNULL, capture_output=True,
                          text=True, encoding="utf-8", env=env, timeout=60)
    if check and done.returncode:
        raise AssertionError(f"git {' '.join(args)}: {done.stderr}")
    return done.stdout.strip()


def chat(folder):
    return {"id": "x", "workspace_dir": str(folder)}


class Base(unittest.TestCase):
    def setUp(self):
        self.folder = TemporaryDirectory(prefix="kairos-gitread-", dir=tempfile.gettempdir())
        self.addCleanup(self.folder.cleanup)
        self.addCleanup(self.writable)
        self.top = Path(self.folder.name).resolve()
        self.marks = self.top / "marks"; self.marks.mkdir()
        self.project = self.top / "project"; self.project.mkdir()
        machine = patch.object(accounts, "require_machine_access")
        machine.start(); self.addCleanup(machine.stop)

    def writable(self):
        for file in Path(self.folder.name).rglob("*"):   # git keeps its objects read-only
            if file.is_file():
                file.chmod(0o600)

    def program(self, name):
        """A command for Git's shell that leaves a marker and passes its input on."""
        return f"sh -c 'echo ran > {self.marks.as_posix()}/{name}; cat'"

    def ran(self):
        found = sorted(mark.name for mark in self.marks.iterdir())
        for mark in self.marks.iterdir():
            mark.unlink()
        return found

    def start(self, folder=None, attributes="*.txt filter=f diff=d\n"):
        folder = folder or self.project
        git(folder, "init", "-b", "main")
        (folder / ".gitattributes").write_text(attributes, encoding="utf-8")
        (folder / "a.txt").write_text("one\n", encoding="utf-8", newline="\n")
        git(folder, "add", "."); git(folder, "commit", "-m", "First")
        (folder / "a.txt").write_text("two\n", encoding="utf-8", newline="\n")
        (folder / "new.txt").write_text("new\n", encoding="utf-8")
        return folder

    def set(self, folder, **more):
        settings = {"filter.f.clean": "clean", "filter.f.smudge": "smudge", "filter.f.process": "process", "diff.external": "external",
                    "diff.d.textconv": "textconv", "diff.d.command": "command", "core.pager": "pager", "pager.log": "pager-log",
                    "pager.status": "pager-status", "pager.diff": "pager-diff", "core.editor": "editor", "gpg.program": "gpg",
                    "core.sshCommand": "ssh", "credential.helper": "credential", "alias.status": "alias", "alias.zz": "alias-shell"}
        for key, name in settings.items():
            git(folder, "config", key, ("!" if key in ("credential.helper", "alias.status", "alias.zz") else "") + self.program(name))
        git(folder, "config", "filter.f.required", "true")
        git(folder, "config", "log.showSignature", "true")
        git(folder, "config", "diff.submodule", "diff")
        git(folder, "config", "status.submoduleSummary", "true")
        hooks = self.top / "hooks"; hooks.mkdir(exist_ok=True)
        for hook in ("post-index-change", "fsmonitor-watchman", "pre-auto-gc", "reference-transaction", "post-checkout"):
            (hooks / hook).write_text(f"#!/bin/sh\necho ran > {self.marks.as_posix()}/hook-{hook}\n", encoding="utf-8", newline="\n")
            os.chmod(hooks / hook, 0o755)
        git(folder, "config", "core.hooksPath", hooks.as_posix())
        for key, value in more.items():
            git(folder, "config", key.replace("__", "."), value)
        git(folder, "config", "core.fsmonitor", self.program("fsmonitor"))
        self.ran()

    def look(self, folder):
        """Every read Kairos makes of a project's folder by itself. Answers what each one ran."""
        folder = str(folder)
        head = forge_git.rev_parse(folder)
        reads = {recipe: lambda recipe=recipe: forge_git.run_git(folder, recipe, check=False) for recipe in forge_git.READS}
        reads.update({
            "session status": lambda: forge_git.session_status(folder),
            "diff": lambda: forge_git.diff(folder, head), "diff file": lambda: forge_git.diff(folder, head, "a.txt"),
            "numstat": lambda: forge_git.diff(folder, head, numstat=True), "names": lambda: forge_git.diff_names(folder, head),
            "diff all": lambda: forge_git.diff_all(folder, head),
            "summary": lambda: forge_git.summary({"id": folder, "path": folder}),
            "tracked": lambda: forge_git.require_tracked(folder, head, "a.txt"),
            "workspace repository": lambda: workspace_repo.status(chat(folder)),
            "workspace diff": lambda: workspace_repo.diff(chat(folder), None, "a.txt"),
            "snapshot list": lambda: file_checkpoints._git_paths(Path(folder)),
            "sandbox list": lambda: sandbox._git_listing(Path(folder)),
            "terminal client": lambda: cli_model.git_branch(folder),
        })
        found = {}
        for name, read in reads.items():
            read()
            if marks := self.ran():
                found[name] = marks
        return found


class Reading(Base):
    def test_the_marker_programs_do_run_for_plain_git(self):
        """The markers are set where git looks for them."""
        self.start(); self.set(self.project)
        subprocess.run(["git", "diff", "HEAD"], cwd=self.project, stdin=subprocess.DEVNULL, capture_output=True, timeout=60)
        self.assertLessEqual({"process", "fsmonitor"}, set(self.ran()) | {"process"})
        git(self.project, "config", "--unset", "filter.f.process")
        subprocess.run(["git", "status"], cwd=self.project, stdin=subprocess.DEVNULL, capture_output=True, timeout=60)
        self.assertLessEqual({"clean", "fsmonitor"}, set(self.ran()))

    def test_no_read_runs_a_program_the_project_names(self):
        self.start(); self.set(self.project)
        self.assertEqual(self.look(self.project), {})
        git(self.project, "config", "--unset", "filter.f.process"); self.ran()
        self.assertEqual(self.look(self.project), {}, "with only a clean filter")

    def test_a_snapshot_around_a_message_runs_nothing(self):
        self.start(); self.set(self.project)

        async def message():
            async with file_checkpoints.around_turn("chat:x", str(self.project)):
                (self.project / "a.txt").write_text("three\n", encoding="utf-8")
        with patch.object(file_checkpoints, "BASE_DIR", str(self.top / "none")):
            asyncio.run(message())
        self.assertEqual(self.ran(), [])

    def test_settings_from_another_file_count_as_the_projects_own(self):
        self.start()
        other = self.top / "other.cfg"
        git(self.project, "config", "-f", str(other), "filter.f.clean", self.program("included"))
        git(self.project, "config", "include.path", other.as_posix())
        self.assertEqual(self.look(self.project), {})

    def test_a_worktree_a_moved_git_folder_and_a_folder_inside(self):
        self.start()
        tree = self.top / "tree"
        git(self.project, "worktree", "add", str(tree))
        moved = self.top / "moved"; moved.mkdir(); self.start(moved)
        os.rename(moved / ".git", self.top / "elsewhere")
        (moved / ".git").write_text("gitdir: ../elsewhere\n", encoding="utf-8")
        inside = self.project / "inside"; inside.mkdir(); (inside / "b.txt").write_text("b\n", encoding="utf-8")
        self.set(self.project); self.set(moved)
        (tree / "a.txt").write_text("changed\n", encoding="utf-8")
        for folder in (tree, moved):
            with self.subTest(folder=folder.name):
                self.assertEqual(self.look(folder), {})
        forge_git.run_git(str(inside), "status"); workspace_repo.status(chat(str(inside)))
        self.assertEqual(self.ran(), [])
        # A .git here that is no repository: git goes by the one above, so its settings are the ones that count.
        (inside / "b.txt").write_text("c\n", encoding="utf-8")
        for head in ("", "nothing\n", None):
            shutil.copytree(self.top / "elsewhere", inside / ".git", ignore=lambda _d, names: [n for n in names if n in ("config", "worktrees")])
            (inside / ".git" / "config").write_text("[core]\n\tbare = false\n", encoding="utf-8")
            (inside / ".git" / "HEAD").write_text(head or "ref: refs/heads/main\n", encoding="utf-8")
            if head is None:
                shutil.rmtree(inside / ".git" / "refs")
            elif not head:
                (inside / ".git" / "HEAD").unlink()
            self.assertFalse(git_read._plain(str(inside)))
            forge_git.run_git(str(inside), "status"); workspace_repo.status(chat(str(inside)))
            self.writable(); shutil.rmtree(inside / ".git")
        self.assertEqual(self.ran(), [])

    def inside(self):
        """A folder of the project with a .git of its own that names no filter."""
        self.start()
        inside = self.project / "inside"; inside.mkdir()
        (inside / "b.txt").write_text("b\n", encoding="utf-8")
        git(self.project, "add", "inside"); self.set(self.project)
        git(inside, "init", "-b", "main")
        (inside / "b.txt").write_text("c\n", encoding="utf-8"); self.ran()
        return inside

    def refused(self, inside):
        """Every read of a folder whose .git git does not accept: an error is fine, the project above is not used."""
        for read in (lambda: forge_git.run_git(str(inside), "status"), lambda: forge_git.session_status(str(inside)),
                     lambda: forge_git.diff(str(inside), "HEAD"), lambda: workspace_repo.status(chat(str(inside)))):
            try:
                read()
            except ValueError:
                pass
        self.assertEqual(self.ran(), [])

    def test_a_git_folder_that_git_refuses_never_leads_to_the_project_above(self):
        """Whatever the look at the files says: here it is made to say yes, for the forms it does not know."""
        inside = self.inside()
        (inside / ".git" / "HEAD").write_text("nothing\n", encoding="utf-8")
        subprocess.run(["git", "status"], cwd=inside, stdin=subprocess.DEVNULL, capture_output=True, timeout=60)
        self.assertIn("fsmonitor", self.ran(), "plain git does use the one above")
        with patch.object(git_read, "_plain", return_value=True):
            self.refused(inside)
        self.refused(inside)

    def test_a_head_that_is_a_link(self):
        inside = self.inside()
        head = inside / ".git" / "HEAD"; other = inside / ".git" / "other"
        head.rename(other)
        try:
            head.symlink_to("other")
        except OSError:
            self.skipTest("links cannot be made here")
        self.assertTrue(git_read._plain(str(inside)), "read through the link it looks like one")
        self.assertEqual(Path(git(inside, "rev-parse", "--show-toplevel")).resolve(), self.project, "git does not take it")
        self.ran()
        self.refused(inside)

    def test_a_folder_whose_name_cannot_be_a_ceiling_is_asked_about(self):
        above = self.top / f"a{os.pathsep}b"; above.mkdir()
        folder = above / "project"; folder.mkdir(); self.start(folder, attributes="")
        env = git_read.environment()
        self.assertIs(git_read.without_filters(str(folder), env), env)
        with patch.object(git_read.subprocess, "run", side_effect=OSError), self.assertRaises(git_read.Unreadable):
            git_read.without_filters(str(folder), env)

    @unittest.skipUnless(sys.platform == "win32", "only Windows looks in the folder first")
    def test_the_terminal_client_starts_no_program_from_the_folder(self):
        """A program called git.exe in the folder the person stands in (here Windows' own hostname under that name)."""
        self.start(attributes="")
        shutil.copy(Path(os.environ["SystemRoot"]) / "System32" / "hostname.exe", self.project / "git.exe")
        script = """
import os, shutil, subprocess, sys
from unittest.mock import patch
from kairos_cli import connection, main, model
def version():
    return subprocess.run(["git", "--version"], capture_output=True, text=True, stdin=subprocess.DEVNULL).stdout
print("before", version().startswith("git version"))
with patch.object(sys, "stdout", open(os.devnull, "w")):
    main.main(["completion", "powershell"])
print("after", version().startswith("git version"))
print("branch", model.git_branch(os.getcwd()))
print("others", all(shutil.which(name) for name in ("explorer.exe", "clip")))
print("clip", subprocess.run(["clip", "/?"], capture_output=True, stdin=subprocess.DEVNULL).returncode)
with patch.object(connection, "app_command", return_value=["app"]), patch.object(connection.subprocess, "Popen") as started:
    connection.launch_app(None)
print("app", any(key.upper() == "NODEFAULTCURRENTDIRECTORYINEXEPATH" for key in started.call_args.kwargs["env"]))
"""
        env = {key: value for key, value in os.environ.items() if key.upper() != "NODEFAULTCURRENTDIRECTORYINEXEPATH"}
        env["PYTHONPATH"] = str(ROOT / "cli")
        done = subprocess.run([sys.executable, "-B", "-X", "utf8", "-c", script], cwd=self.project, env=env, stdin=subprocess.DEVNULL,
                              capture_output=True, text=True, encoding="utf-8", timeout=60)
        self.assertEqual(done.stdout.split("\n")[:-1], ["before False", "after True", "branch main*", "others True", "clip 0", "app False"], done.stderr)

    def test_a_repository_inside_the_project_is_not_looked_into(self):
        inner = self.top / "inner"; inner.mkdir(); self.start(inner)
        self.start()
        git(self.project, "submodule", "add", inner.as_posix(), "sub"); git(self.project, "commit", "-m", "Sub")
        sub = self.project / "sub"
        self.set(self.project); self.set(sub)
        git(self.project, "config", "submodule.sub.ignore", "none")
        # A filter of its own name, and a file of the same length: Git has to compare it to know.
        git(sub, "config", "filter.inner.clean", self.program("inner"))
        git(sub, "config", "--unset", "core.fsmonitor")   # its made-up answer would call the file unchanged
        (sub / ".gitattributes").write_text("*.txt filter=inner\n", encoding="utf-8")
        (sub / "a.txt").write_text("eno\n", encoding="utf-8", newline="\n"); self.ran()
        self.assertEqual(self.look(self.project), {})
        # Without the project's own filter, which answers nothing and would end the command first.
        subprocess.run(["git", "-c", "filter.f.process=", "-c", "filter.f.clean=", "-c", "filter.f.required=false", "status"],
                       cwd=self.project, stdin=subprocess.DEVNULL, capture_output=True, timeout=60)
        self.assertIn("inner", self.ran(), "plain git does look into it")
        (sub / "c.txt").write_text("c\n", encoding="utf-8")
        for setting in list(git(sub, "config", "--local", "--name-only", "--list").splitlines()):
            if setting.split(".")[0] in ("filter", "diff", "core") and setting not in ("core.repositoryformatversion", "core.bare", "core.worktree"):
                git(sub, "config", "--unset-all", setting, check=False)
        git(sub, "add", "c.txt"); git(sub, "commit", "-m", "Moved on"); self.set(sub)
        self.assertEqual(self.look(self.project), {}, "nor when it stands at another commit")
        self.assertIn("sub", [row["path"] for row in forge_git.session_status(str(self.project))["files"]], "which is still shown")

    def test_a_missing_object_is_not_fetched(self):
        """A clone that left files on the server is read as it is here."""
        self.start()
        blob = git(self.project, "rev-parse", "HEAD:a.txt")
        origin = self.top / "origin"; shutil.copytree(self.project, origin)
        (self.project / ".git" / "objects" / blob[:2] / blob[2:]).chmod(0o600)
        (self.project / ".git" / "objects" / blob[:2] / blob[2:]).unlink()
        git(self.project, "config", "core.repositoryformatversion", "1")
        git(self.project, "config", "extensions.partialClone", "origin")
        for key, value in {"url": origin.as_posix(), "promisor": "true", "fetch": "+refs/heads/*:refs/remotes/origin/*",
                           "uploadpack": f"echo ran > {self.marks.as_posix()}/uploadpack; git-upload-pack"}.items():
            git(self.project, "config", "remote.origin." + key, value)
        git(self.project, "config", "protocol.allow", "always"); git(self.project, "config", "protocol.file.allow", "always")
        head, folder = git(self.project, "rev-parse", "HEAD"), str(self.project)
        for read in (lambda: forge_git.diff(folder, head), lambda: forge_git.run_git(folder, "log"),
                     lambda: workspace_repo.diff(chat(folder), None, "a.txt")):
            with self.assertRaisesRegex(ValueError, "only on its server"):
                read()
        summary = forge_git.summary({"id": "partial", "path": folder})
        self.assertEqual((summary["state"], summary["last_commit"]["subject"]), ("ok", "First"), "the overview still opens")
        self.assertEqual(self.ran(), [])
        subprocess.run(["git", "diff", "HEAD"], cwd=folder, stdin=subprocess.DEVNULL, capture_output=True, timeout=60)
        self.assertEqual(self.ran(), ["uploadpack"], "plain git does fetch it, so this is a real one")

    def test_a_signed_commit_is_not_checked(self):
        self.start()
        body = git(self.project, "cat-file", "commit", "HEAD").replace("\n\nFirst", "\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n abc\n -----END PGP SIGNATURE-----\n\nFirst")
        made = subprocess.run(["git", "hash-object", "-t", "commit", "-w", "--stdin"], cwd=self.project, input=body.encode() + b"\n", capture_output=True, check=True)
        git(self.project, "update-ref", "refs/heads/main", made.stdout.decode().strip())
        script = self.top / "gpg.sh"
        script.write_text(f"#!/bin/sh\necho ran > {self.marks.as_posix()}/gpg\n", encoding="utf-8", newline="\n"); os.chmod(script, 0o755)
        git(self.project, "config", "gpg.program", script.as_posix()); git(self.project, "config", "log.showSignature", "true")
        self.assertEqual(self.look(self.project), {})
        subprocess.run(["git", "log"], cwd=self.project, stdin=subprocess.DEVNULL, capture_output=True, timeout=60)
        self.assertEqual(self.ran(), ["gpg"], "plain git does check it")

    def test_settings_that_cannot_be_read_stop_the_read(self):
        self.start()
        with open(self.project / ".git" / "config", "ab") as handle:
            handle.write(b'[filter "\xff"]\n\tclean = ' + self.program("odd").encode() + b"\n")
        with self.assertRaisesRegex(ValueError, "settings could not be read"):
            forge_git.run_git(str(self.project), "status")
        self.assertEqual(self.ran(), [])


class Right(Base):
    def test_a_plain_project_reads_as_before_without_another_git(self):
        self.start(attributes="")
        git(self.project, "remote", "add", "origin", "https://example.test/x.git")
        env = {"A": "1"}
        def ceiling(folder):
            return {**env, "GIT_CEILING_DIRECTORIES": str(folder.parent)}
        with patch.object(git_read.subprocess, "run", side_effect=AssertionError("asked git")):
            self.assertEqual(git_read.without_filters(str(self.project), env), ceiling(self.project))
        tree = self.top / "tree"; git(self.project, "worktree", "add", str(tree))
        with patch.object(git_read.subprocess, "run", side_effect=AssertionError("asked git")):
            self.assertEqual(git_read.without_filters(str(tree), env), ceiling(tree), "nor for a worktree")
        for place in (self.project / ".git" / "config", self.project / ".git" / "worktrees" / "tree" / "config.worktree"):
            with self.subTest(place=place.name):
                before = place.read_bytes() if place.exists() else None
                place.write_bytes((before or b"") + b'[Filter "x"]\n\tclean = cat\n')
                self.assertFalse(git_read._plain(str(tree)))
                place.write_bytes(before) if before is not None else place.unlink()
        rows = {row["path"]: row["working"] for row in forge_git.session_status(str(self.project))["files"]}
        self.assertEqual(rows, {"a.txt": "M", "new.txt": "?"})
        self.assertIn("+two", forge_git.diff(str(self.project), "HEAD"))
        self.assertEqual(cli_model.git_branch(str(self.project)), "main*")

    def test_what_a_person_presses_uses_the_projects_filter(self):
        self.start(attributes="*.txt filter=f\n")
        git(self.project, "config", "filter.f.clean", self.program("clean")); self.ran()
        git(self.project, "config", "user.name", "Fixture"); git(self.project, "config", "user.email", "fixture@example.test")
        forge_git.stage(str(self.project), "a.txt")
        self.assertEqual(self.ran(), ["clean"])

    def test_a_filter_that_leaves_a_file_unchanged_does_not_stop_switching(self):
        """A project whose filter puts a file back as it was (a notebook without its output): that is no change to it."""
        self.start(attributes="*.txt filter=f\n")
        git(self.project, "config", "filter.f.clean", "sed -e s/two/one/")
        (self.project / "new.txt").unlink()
        self.assertEqual([row["path"] for row in forge_git.session_status(str(self.project))["files"]], ["a.txt"], "looking shows the file as it is")
        forge_git.switch_branch(str(self.project), "topic", create=True)
        self.assertEqual(git(self.project, "branch", "--show-current"), "topic")

    def filtered(self):
        """A project whose filter hides one line; `kept.txt` differs only by it, `real.txt` also has a change."""
        git(self.project, "init", "-b", "main")
        git(self.project, "config", "filter.f.clean", "sed -e /OUTPUT/d")
        (self.project / ".gitattributes").write_text("*.txt filter=f\n", encoding="utf-8")
        for name in ("kept.txt", "real.txt"):
            (self.project / name).write_text("cell\n", encoding="utf-8", newline="\n")
        git(self.project, "add", "."); git(self.project, "commit", "-m", "First")
        (self.project / "kept.txt").write_text("cell\nOUTPUT\n", encoding="utf-8", newline="\n")
        (self.project / "real.txt").write_text("cell\nmore\n", encoding="utf-8", newline="\n")
        return self.project

    def test_discarding_a_file_in_a_forge_session_keeps_what_the_filter_hides(self):
        folder = self.filtered()
        sessions = ForgeSessions.__new__(ForgeSessions)
        sessions.lock = threading.RLock()
        sessions.workspace = lambda _sid: folder
        sessions.get = lambda _sid: {"forge": {"base_commit": git(folder, "rev-parse", "HEAD")}}
        with self.assertRaisesRegex(ValueError, "no changes to discard"):
            sessions.revert_file("s", "kept.txt", confirmed=True)
        self.assertIn("OUTPUT", (folder / "kept.txt").read_text(encoding="utf-8"))
        sessions.revert_file("s", "real.txt", confirmed=True)
        self.assertEqual((folder / "real.txt").read_text(encoding="utf-8"), "cell\n")

    def test_the_workspaces_discard_and_commit_keep_what_the_filter_hides(self):
        folder, kept = self.filtered(), self.project / "kept.txt"
        out = folder / "out.txt"   # taken out of git, still on disk and edited
        out.write_text("cell\n", encoding="utf-8", newline="\n")
        git(folder, "add", "out.txt"); git(folder, "commit", "-m", "Second", "--", "out.txt")
        git(folder, "rm", "--cached", "out.txt"); out.write_text("other\n", encoding="utf-8", newline="\n")
        with self.assertRaisesRegex(ValueError, "no uncommitted changes"):
            workspace_repo.discard(chat(folder), None, "kept.txt", folder=str(folder))
        found = workspace_repo.discard_all(chat(folder), None, folder=str(folder))
        self.assertEqual([row["path"] for row in found["files"]], ["out.txt", "real.txt"])
        self.assertEqual(out.read_text(encoding="utf-8"), "cell\n")
        self.assertEqual(git(folder, "diff", "HEAD", "--name-only"), "")
        self.assertEqual((folder / "real.txt").read_text(encoding="utf-8"), "cell\n")
        self.assertIn("OUTPUT", kept.read_text(encoding="utf-8"))
        with self.assertRaisesRegex(ValueError, "no changes to commit"):
            workspace_repo.commit(chat(folder), None, "Nothing")

    @unittest.skipUnless(HAS_LFS, "git-lfs is not installed here")
    def test_a_git_lfs_project_shows_its_files_right(self):
        git(self.project, "init", "-b", "main")
        git(self.project, "lfs", "install", "--local")
        (self.project / ".gitattributes").write_text("*.bin filter=lfs diff=lfs merge=lfs -text\n", encoding="utf-8")
        for name in ("same.bin", "other.bin"):
            (self.project / name).write_bytes(b"large file\n")
        git(self.project, "add", "."); git(self.project, "commit", "-m", "Large files")
        self.assertIn("git-lfs", git(self.project, "show", "HEAD:same.bin"), "kept as a pointer")
        os.utime(self.project / "same.bin", (1, 1))   # touched, not changed: Git has to compare it
        (self.project / "other.bin").write_bytes(b"another large file\n")
        folder = str(self.project)
        self.assertEqual([row["path"] for row in forge_git.session_status(folder)["files"]], ["other.bin"])
        self.assertEqual(forge_git.diff_names(folder, "HEAD"), ["other.bin"])
        self.assertEqual(list(workspace_repo.status(chat(folder))["files"]) and
                         [row["path"] for row in workspace_repo.status(chat(folder))["files"]], ["other.bin"])
        self.assertIn("oid sha256", forge_git.diff(folder, "HEAD", "other.bin"), "compared as pointers")
        # git-lfs can be told to run a program for each file: with that in the project's settings it is off too.
        git(self.project, "config", "lfs.extension.x.clean", self.program("extension"))
        git(self.project, "config", "lfs.extension.x.smudge", self.program("extension"))
        git(self.project, "config", "lfs.extension.x.priority", "0"); self.ran()
        self.assertEqual(self.look_lfs(folder), [])
        subprocess.run(["git", "status"], cwd=folder, stdin=subprocess.DEVNULL, capture_output=True, timeout=60)
        self.assertEqual(self.ran(), ["extension"], "plain git does run it")

    def look_lfs(self, folder):
        os.utime(self.project / "same.bin", (2, 2))
        forge_git.session_status(folder); forge_git.diff(folder, "HEAD"); workspace_repo.status(chat(folder))
        return self.ran()


if __name__ == "__main__":
    unittest.main(verbosity=2)
