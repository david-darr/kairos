"""A signed Mac host (mac-plan-v2 unit H1, 2026-12-09): the backend fixes that keep Kairos working when it runs from a
signed Kairos.app, checked on Windows with the platform mocked. What these prove:

- bytecode: app.py's backstop sends .pyc files outside a Mac app bundle, and leaves a source checkout alone;
- app-folder writes: write_repo_file refuses Kairos's own source in an installed app (user tabs still work), and
  run_shell starts in the chat's working folder there, the repo root in a checkout;
- Codex's prompt line is PowerShell on Windows (unchanged) and a quoted POSIX line on a Mac;
- stopping a Codex turn on a Mac kills its whole process group, never this backend's own group, and every Codex
  spawn starts a session of its own;
- the Quit question's route answers counts only, and only to the desktop shell (loopback plus its secret);
- the CI helpers: latest-mac.yml refresh and check, and the Mach-O finder;
- a data folder under a linked folder (macOS /var -> /private/var; a junction here) works: skill, add-on and skill
  reference paths are checked for links only from their root down, a link inside the tree is still refused, and a
  failing one-time skill import cannot stop the backend's start (CI run 48451451020);
- Home's Claude usage reads the sign-in Claude Code keeps in a Mac's login Keychain (the Keychain read mocked), falls back
  to .credentials.json, never asks the Keychain on Windows, and the token goes only to the usage request.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_mac_host.py
"""
import ast
import asyncio
import base64
import hashlib
import importlib.util
import os
import json
import struct
import subprocess
import sys
import time
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.test_data_support import (TestDataDirectory, make_test_directory_link,  # noqa: E402
                                        remove_test_directory_link)
fixture = TestDataDirectory(prefix='mac-host-test-')
os.environ["JARVIS_DATA_DIR"] = str(Path(fixture.name))

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from core import addons, cli_env, codex_brain, links, model_discovery, quota_usage, memory_tools, phone_devices, system_prompt, task_scheduler, tool_registry  # noqa: E402
from routes import bot_approval_routes, desktop_shell_routes  # noqa: E402
from services import bot_skills, chat_live, skills_service  # noqa: E402


def load(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), ROOT / "scripts" / "mac-ci" / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


latest_mac_yml = load("latest_mac_yml")
macho_files = load("macho_files")


class BytecodeBackstop(unittest.TestCase):
    """The block at the top of app.py, run on its own with a pretend file location and environment."""

    def block(self):
        text = (ROOT / "app.py").read_text(encoding="utf-8")
        start, end = text.index("# --- bytecode outside a Mac app"), text.index("# --- end bytecode ---")
        return text[start:end]

    def run_block(self, file, data_dir, prefix=None):
        fake_sys = SimpleNamespace(pycache_prefix=prefix)
        env = {"JARVIS_DATA_DIR": data_dir} if data_dir else {}
        with patch.dict(os.environ, env, clear=False):
            if not data_dir:
                os.environ.pop("JARVIS_DATA_DIR", None)
            scope = {"os": os, "sys": fake_sys, "__file__": file}
            exec(compile(self.block(), "app.py", "exec"), scope)
            return fake_sys.pycache_prefix, os.environ.get("PYTHONPYCACHEPREFIX")

    def test_inside_a_mac_app_bytecode_goes_beside_the_data_folder(self):
        saved = os.environ.get("JARVIS_DATA_DIR"), os.environ.get("PYTHONPYCACHEPREFIX")
        try:
            data = os.path.join(fixture.name, "JARVIS", "data")
            prefix, env = self.run_block("/Applications/Kairos.app/Contents/Resources/backend/app.py", data)
            self.assertEqual(prefix, os.path.join(os.path.abspath(os.path.join(fixture.name, "JARVIS")), "pycache"))
            self.assertEqual(env, prefix, "the Python processes the backend starts get the same folder")
            self.assertNotIn("Kairos.app", prefix)
        finally:
            os.environ["JARVIS_DATA_DIR"] = saved[0]
            if saved[1] is None:
                os.environ.pop("PYTHONPYCACHEPREFIX", None)

    def test_a_checkout_windows_or_a_prefix_already_set_is_left_alone(self):
        saved = os.environ.get("JARVIS_DATA_DIR")
        try:
            data = os.path.join(fixture.name, "data")
            self.assertEqual(self.run_block(str(ROOT / "app.py"), data)[0], None)
            self.assertEqual(self.run_block(r"C:\Program Files\Kairos\resources\backend\app.py", data)[0], None)
            self.assertEqual(self.run_block("/Applications/Kairos.app/Contents/Resources/backend/app.py", None)[0], None)
            self.assertEqual(self.run_block("/Applications/Kairos.app/Contents/Resources/backend/app.py", data,
                                            prefix="/tmp/x")[0], "/tmp/x")
        finally:
            os.environ["JARVIS_DATA_DIR"] = saved
            os.environ.pop("PYTHONPYCACHEPREFIX", None)


class AppFolderWrites(unittest.TestCase):
    def test_source_checkout_reads_the_git_marker(self):
        with patch.object(memory_tools.os.path, "exists", return_value=True) as exists:
            self.assertTrue(memory_tools.source_checkout())
        exists.assert_called_once_with(os.path.join(memory_tools.BASE_DIR, ".git"))
        with patch.object(memory_tools.os.path, "exists", return_value=False):
            self.assertFalse(memory_tools.source_checkout())

    def test_write_repo_file_refuses_app_source_in_an_installed_app(self):
        target = os.path.join(memory_tools.REPO_CODE_DIRS[0], "never_written_by_this_test.py")
        with patch.object(memory_tools, "source_checkout", return_value=False):
            with self.assertRaisesRegex(ValueError, "source checkout"):
                memory_tools.write_repo_file(os.path.relpath(target, memory_tools.BASE_DIR), "x = 1\n")
        self.assertFalse(os.path.exists(target))

    def test_write_repo_file_still_writes_user_tabs_in_an_installed_app(self):
        folder = Path(fixture.name) / "tab-source"
        with patch.object(memory_tools, "source_checkout", return_value=False), \
                patch.object(memory_tools, "_resolve_repo_path", return_value=str(folder / "tab.py")):
            self.assertIn("Wrote", memory_tools.write_repo_file("custom-tabs/demo/tab.py", "x = 1\n"))
        self.assertEqual((folder / "tab.py").read_text(encoding="utf-8"), "x = 1\n")

    def test_no_brain_gets_app_source_in_an_installed_app(self):
        from core import constants
        with patch.object(constants, "source_checkout", return_value=False):
            self.assertEqual(constants.repo_code_grants(), [])
        with patch.object(constants, "source_checkout", return_value=True):
            self.assertEqual(constants.repo_code_grants(), constants.REPO_CODE_DIRS)
        # Claude's add_dirs, Codex's --add-dir and Antigravity's roots all come from repo_code_grants.
        for name, needle in (("core/brain.py", "add_dirs=repo_code_grants()"),
                             ("core/codex_brain.py", "for extra_dir in repo_code_grants():"),
                             ("core/antigravity_brain.py", "roots += repo_code_grants()")):
            text = (ROOT / name).read_text(encoding="utf-8")
            self.assertIn(needle, text, name)
        for name in ("core/codex_brain.py", "core/antigravity_brain.py"):
            self.assertNotIn("import BASE_DIR, REPO_CODE_DIRS", (ROOT / name).read_text(encoding="utf-8"))
            self.assertNotIn("import REPO_CODE_DIRS", (ROOT / name).read_text(encoding="utf-8"))

    def test_shell_cwd(self):
        workspace = fixture.name
        with patch.object(memory_tools, "source_checkout", return_value=True):
            self.assertEqual(memory_tools.shell_cwd(None, workspace), memory_tools.BASE_DIR)
            self.assertEqual(memory_tools.shell_cwd("/given", workspace), "/given")
        with patch.object(memory_tools, "source_checkout", return_value=False):
            self.assertEqual(memory_tools.shell_cwd(None, workspace), workspace)
            self.assertEqual(memory_tools.shell_cwd("/given", workspace), "/given")
            self.assertEqual(memory_tools.shell_cwd(None, os.path.join(workspace, "missing")), os.path.expanduser("~"))
            self.assertEqual(memory_tools.shell_cwd(None, None), os.path.expanduser("~"))

    def test_run_shell_starts_in_the_workspace_in_an_installed_app(self):
        seen = {}

        async def fake_shell(command, **kwargs):
            seen.update(kwargs)
            proc = SimpleNamespace(returncode=0)
            proc.communicate = AsyncMock(return_value=(b"ok", b""))
            return proc

        with patch.object(memory_tools, "source_checkout", return_value=False), \
                patch.object(memory_tools.asyncio, "create_subprocess_shell", new=fake_shell):
            result = asyncio.run(memory_tools.run_shell("echo ok", workspace=fixture.name))
        self.assertEqual(result["exit_code"], 0)
        self.assertEqual(seen["cwd"], fixture.name)

    def test_the_tool_passes_the_chats_working_folder(self):
        ctx = SimpleNamespace(session_id="s1")
        with patch("core.session_manager.session_manager.get_session", return_value={"workspace_dir": "/work"}):
            self.assertEqual(tool_registry._shell_workspace(ctx), "/work")
        with patch("core.session_manager.session_manager.get_session", return_value={}), \
                patch("core.vault.resolve_vault_dir", return_value="/vault"):
            self.assertEqual(tool_registry._shell_workspace(ctx), "/vault")
        with patch("core.session_manager.session_manager.get_session", side_effect=RuntimeError("x")):
            self.assertIsNone(tool_registry._shell_workspace(ctx))


class CodexPromptLine(unittest.TestCase):
    def test_windows_keeps_its_powershell_line(self):
        self.assertEqual(system_prompt._cli_line("C:\\py.exe", "C:\\cli.py", "win32"),
                         'In PowerShell:\n& "C:\\py.exe" "C:\\cli.py" <command> [flags...]')

    def test_a_mac_gets_a_posix_line_with_quoted_paths(self):
        line = system_prompt._cli_line("/Applications/Kairos.app/Contents/Resources/backend/runtime/bin/python3",
                                       "/Users/d/Library/Application Support/x/hive_mind_cli.py", "darwin")
        self.assertEqual(line, "In a shell:\n/Applications/Kairos.app/Contents/Resources/backend/runtime/bin/python3 "
                               "'/Users/d/Library/Application Support/x/hive_mind_cli.py' <command> [flags...]")
        self.assertNotIn("&", line)

    def test_the_whole_codex_prompt_follows_the_platform(self):
        with patch.object(system_prompt.sys, "platform", "darwin"):
            mac = system_prompt.for_codex("/py", "/cli.py", integration_ids=[])
        with patch.object(system_prompt.sys, "platform", "win32"):
            windows = system_prompt.for_codex("py", "cli.py", integration_ids=[])
        self.assertIn("In a shell:\n/py /cli.py <command>", mac)
        self.assertNotIn("PowerShell", mac)
        self.assertIn('In PowerShell:\n& "py" "cli.py" <command>', windows)


class CodexProcessGroups(unittest.IsolatedAsyncioTestCase):
    class Proc:
        def __init__(self):
            self.pid, self.returncode, self.killed = 4242, None, False

        def kill(self):
            self.killed = True

        async def wait(self):
            self.returncode = -9
            return -9

    async def stop(self, pgid, killpg_error=None):
        proc = self.Proc()
        killpg = patch.object(codex_brain.os, "killpg", create=True,
                              side_effect=killpg_error) if killpg_error else patch.object(codex_brain.os, "killpg", create=True)
        getpgid = (patch.object(codex_brain.os, "getpgid", create=True, side_effect=ProcessLookupError) if pgid is None
                   else patch.object(codex_brain.os, "getpgid", create=True, return_value=pgid))
        with patch.object(codex_brain.sys, "platform", "darwin"), getpgid, killpg as group_kill:
            stopped = await codex_brain._kill_process_tree(proc)
        return stopped, proc, group_kill

    async def test_a_group_leader_is_killed_with_its_whole_group(self):
        stopped, proc, group_kill = await self.stop(pgid=4242)
        self.assertTrue(stopped)
        group_kill.assert_called_once_with(4242, getattr(codex_brain.signal, "SIGKILL", 9))

    async def test_a_process_in_the_backends_own_group_is_never_signalled_as_a_group(self):
        stopped, proc, group_kill = await self.stop(pgid=1)
        self.assertFalse(stopped, "only the parent was killed: the stop is not confirmed")
        group_kill.assert_not_called()
        self.assertTrue(proc.killed)

    async def test_a_leader_that_already_exited_still_has_its_group_ended(self):
        stopped, _proc, group_kill = await self.stop(pgid=None)
        self.assertTrue(stopped)
        group_kill.assert_called_once()
        stopped, _proc, _ = await self.stop(pgid=4242, killpg_error=ProcessLookupError)
        self.assertTrue(stopped, "an empty group is a finished stop")
        stopped, _proc, _ = await self.stop(pgid=4242, killpg_error=PermissionError)
        self.assertFalse(stopped)

    def test_every_codex_spawn_starts_its_own_session(self):
        for name in ("core/codex_brain.py", "core/codex_compaction.py"):
            tree = ast.parse((ROOT / name).read_text(encoding="utf-8"))
            calls = [node for node in ast.walk(tree) if isinstance(node, ast.Call)
                     and getattr(node.func, "attr", "") == "create_subprocess_exec"
                     and not (node.args and isinstance(node.args[0], ast.Constant) and node.args[0].value == "taskkill")]
            self.assertTrue(calls, name)
            for call in calls:
                self.assertIn("start_new_session", [k.arg for k in call.keywords], f"{name}:{call.lineno}")


class QuitCheckRoute(unittest.TestCase):
    SECRET = "desktop-secret-for-tests"

    def setUp(self):
        app = FastAPI()
        app.include_router(desktop_shell_routes.router)
        self.app = app
        patcher = patch.object(bot_approval_routes, "DESKTOP_SECRET", self.SECRET)
        patcher.start()
        self.addCleanup(patcher.stop)

    def get(self, headers=None, host="127.0.0.1"):
        return TestClient(self.app, client=(host, 50000)).get("/api/internal/desktop/quit-check", headers=headers or {})

    def test_only_the_desktop_shell_can_ask(self):
        self.assertEqual(self.get().status_code, 404)
        self.assertEqual(self.get({"X-Kairos-Desktop": "wrong"}).status_code, 404)
        self.assertEqual(self.get({"X-Kairos-Desktop": self.SECRET}, host="100.64.0.5").status_code, 403)
        self.assertEqual(self.get({"X-Kairos-Desktop": self.SECRET, "X-JARVIS-Tool-Token": "t"}).status_code, 403)
        with patch.object(bot_approval_routes, "DESKTOP_SECRET", None):
            self.assertEqual(self.get({"X-Kairos-Desktop": "anything"}).status_code, 404)

    def test_counts_only(self):
        with patch.object(phone_devices, "paired_count", return_value=2), \
                patch.object(chat_live, "running_count", return_value=1), \
                patch.object(task_scheduler, "running_count", return_value=3):
            answer = self.get({"X-Kairos-Desktop": self.SECRET})
        self.assertEqual(answer.status_code, 200)
        self.assertEqual(answer.json(), {"paired_devices": 2, "running": 4})

    def test_the_counts_come_from_the_real_stores(self):
        with patch.dict(phone_devices._store.devices, {"d_a": {"token_hash": "h"}, "d_b": {"token_hash": "i"}}, clear=True):
            self.assertEqual(phone_devices.paired_count(), 2)
        with patch.dict(chat_live._runs, {"s1": {"status": "processing"}, "s2": {"status": "done"}}, clear=True):
            self.assertEqual(chat_live.running_count(), 1)
        live, done = SimpleNamespace(done=lambda: False), SimpleNamespace(done=lambda: True)
        with patch.dict(task_scheduler._running, {"t1": live, "t2": done}, clear=True):
            self.assertEqual(task_scheduler.running_count(), 1)


FEED = """version: 2.3.0
files:
  - url: Kairos-2.3.0-arm64.zip
    sha512: {zip_sha}
    size: {zip_size}
    blockMapSize: 1000
  - url: Kairos-2.3.0-arm64.dmg
    sha512: OLD
    size: 1
path: Kairos-2.3.0-arm64.zip
sha512: {zip_sha}
releaseDate: '2026-12-09T00:00:00.000Z'
"""


class UpdateFeed(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(dir=fixture.name)
        self.zip = Path(self.dir, "Kairos-2.3.0-arm64.zip")
        self.dmg = Path(self.dir, "Kairos-2.3.0-arm64.dmg")
        self.zip.write_bytes(b"zip bytes")
        self.dmg.write_bytes(b"stapled dmg bytes")
        self.yml = Path(self.dir, "latest-mac.yml")
        self.yml.write_text(FEED.format(zip_sha=latest_mac_yml.sha512(str(self.zip)), zip_size=self.zip.stat().st_size),
                            encoding="utf-8")

    def test_sha512_is_electron_updaters_base64(self):
        self.assertEqual(latest_mac_yml.sha512(str(self.zip)), base64.b64encode(hashlib.sha512(b"zip bytes").digest()).decode())

    def test_a_stale_dmg_entry_fails_until_refreshed(self):
        text = self.yml.read_text(encoding="utf-8")
        found = latest_mac_yml.problems(text, self.dir)
        self.assertTrue(any("dmg: sha512" in p for p in found) and any("dmg: size" in p for p in found), found)
        self.assertEqual(latest_mac_yml.main(["x", "refresh", str(self.yml), str(self.dmg)]), 0)
        text = self.yml.read_text(encoding="utf-8")
        self.assertEqual(latest_mac_yml.problems(text, self.dir), [])
        self.assertIn("blockMapSize: 1000", text, "other fields are kept")
        self.assertIn(f"sha512: {latest_mac_yml.sha512(str(self.zip))}\nreleaseDate", text, "the top hash stays the zip's")
        self.assertEqual(latest_mac_yml.main(["x", "check", str(self.yml), self.dir]), 0)

    def test_a_feed_that_updates_from_the_dmg_fails(self):
        text = self.yml.read_text(encoding="utf-8").replace("path: Kairos-2.3.0-arm64.zip", "path: Kairos-2.3.0-arm64.dmg")
        self.assertTrue(any("not the zip" in p for p in latest_mac_yml.problems(text, self.dir)))

    def test_a_feed_without_a_zip_or_with_a_missing_file_fails(self):
        no_zip = "version: 1\nfiles:\n  - url: a.dmg\n    sha512: x\n    size: 1\npath: a.dmg\nsha512: x\n"
        found = latest_mac_yml.problems(no_zip, self.dir)
        self.assertTrue(any("no zip" in p for p in found) and any("not built" in p for p in found), found)
        with self.assertRaises(ValueError):
            latest_mac_yml.refresh(no_zip, "missing.dmg", "y", 2)


class MachOFinder(unittest.TestCase):
    def test_finds_programs_by_magic_number(self):
        root = Path(tempfile.mkdtemp(dir=fixture.name), "Kairos.app")
        files = {
            "Contents/MacOS/Kairos": struct.pack("<I", 0xFEEDFACF) + b"\0" * 20,
            "Contents/Resources/backend/runtime/lib/x.so": struct.pack("<I", 0xFEEDFACF) + b"\0" * 20,
            "Contents/Resources/claude": struct.pack(">II", 0xCAFEBABE, 2) + b"\0" * 20,
            "Contents/Resources/Thing.class": struct.pack(">II", 0xCAFEBABE, 52) + b"\0" * 20,
            "Contents/Resources/app.py": b"print('hi')\n",
            "Contents/Resources/empty": b"",
        }
        for name, data in files.items():
            path = root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
        found = [Path(p).relative_to(root).as_posix() for p in macho_files.macho_files(str(root))]
        self.assertEqual(found, sorted(["Contents/MacOS/Kairos", "Contents/Resources/backend/runtime/lib/x.so",
                                        "Contents/Resources/claude"]))


class LinkedAncestors(unittest.TestCase):
    """The real folder lives at <tmp>/real; <tmp>/via is a link to it (a junction here, like macOS's /var). Every
    root below is reached through via, so it has a linked ancestor and no link of its own."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(dir=fixture.name))
        (self.tmp / "real" / "data").mkdir(parents=True)
        self.via = self.tmp / "via"
        if not make_test_directory_link(self.via, self.tmp / "real"):
            self.skipTest("this volume cannot make a directory link")
        self.addCleanup(remove_test_directory_link, self.via)
        self.root = self.via / "data"
        self.outside = self.tmp / "elsewhere"
        self.outside.mkdir()
        self.inner = []

    def tearDown(self):
        for link in self.inner:
            remove_test_directory_link(link)

    def link_inside(self, at):
        at.parent.mkdir(parents=True, exist_ok=True)
        self.assertTrue(make_test_directory_link(at, self.outside))
        self.inner.append(at)

    def test_link_within_looks_only_from_the_root_down(self):
        self.assertTrue(links.is_link(str(self.via)), "the ancestor really is a link")
        deep = self.root / "a" / "b" / "c.json"
        self.assertFalse(links.link_within(self.root, deep))
        self.assertFalse(links.link_within(self.root, self.root))
        self.link_inside(self.root / "a")
        self.assertTrue(links.link_within(self.root, deep), "a link inside the tree, at any depth")
        self.assertTrue(links.link_within(self.via, self.root), "the root itself is checked")
        with self.assertRaises(ValueError):
            links.link_within(self.root, self.tmp / "real" / "x")

    def test_skill_paths_under_a_linked_data_folder(self):
        with patch.object(bot_skills, "DATA_DIR", str(self.root)):
            ok = self.root / "bot-skill-state" / "b1" / "skills.json"
            self.assertEqual(bot_skills.checked(ok), ok.absolute())
            self.assertEqual(bot_skills.read_json(ok, {"x": 1}), {"x": 1})
            self.link_inside(self.root / "bot-skill-state")
            with self.assertRaises(bot_skills.SkillError) as refused:
                bot_skills.checked(ok)
            self.assertEqual(refused.exception.status, 403)
            with self.assertRaises(bot_skills.SkillError):
                bot_skills.checked(self.tmp / "real" / "other.json")

    def test_skill_references_under_a_linked_skills_folder(self):
        skills = self.root / "skills"
        (skills / "demo" / "references").mkdir(parents=True)
        (skills / "demo" / "SKILL.md").write_text("---\nname: demo\n---\n", encoding="utf-8")
        (skills / "demo" / "references" / "a.md").write_text("hello", encoding="utf-8")
        with patch.object(skills_service, "skills_dir", return_value=str(skills)):
            self.assertEqual(skills_service.read_supporting_file("demo", "references/a.md"), "hello")
            (self.outside / "b.md").write_text("outside", encoding="utf-8")
            self.link_inside(skills / "demo" / "linked")
            with self.assertRaisesRegex(ValueError, "links"):
                skills_service.read_supporting_file("demo", "linked/b.md")

    def test_add_on_files_under_a_linked_data_folder(self):
        package = self.root / "addons" / "demo"
        package.mkdir(parents=True)
        self.assertEqual(addons._safe_file(package, "lib/x.py"), package.absolute() / "lib" / "x.py")
        self.link_inside(package / "lib")
        with self.assertRaisesRegex(ValueError, "links"):
            addons._safe_file(package, "lib/x.py")

    def test_the_skill_import_cannot_stop_the_backend(self):
        tree = ast.parse((ROOT / "app.py").read_text(encoding="utf-8"))
        guarded = [node for node in ast.walk(tree) if isinstance(node, ast.Try)
                   and any(isinstance(n, ast.Attribute) and n.attr == "migrate_global" for n in ast.walk(node))]
        self.assertTrue(guarded, "migrate_global runs inside a try")
        handler = guarded[0].handlers[0]
        self.assertTrue(handler.type is not None and getattr(handler.type, "id", "") == "Exception")
        self.assertFalse(any(isinstance(n, ast.Raise) for n in ast.walk(handler)), "and the failure is logged, not raised")


class ClaudeUsageOnAMac(unittest.TestCase):
    """Claude Code keeps its sign-in in the login Keychain on a Mac (service "Claude Code-credentials"), not in
    ~/.claude/.credentials.json. Every read below is mocked: no real Keychain, no network."""

    def setUp(self):
        self.home = Path(tempfile.mkdtemp(dir=fixture.name))
        for patcher in (patch.object(cli_env, "claude_dir", return_value=str(self.home)),
                        patch.object(cli_env, "homes", return_value={})):
            patcher.start()
            self.addCleanup(patcher.stop)
        self.calls = []

    @staticmethod
    def saved(token, minutes=60):
        return json.dumps({"claudeAiOauth": {"accessToken": token, "expiresAt": (time.time() + minutes * 60) * 1000,
                                             "subscriptionType": "max"}})

    def keychain(self, answer=None, code=0, error=None):
        def run(args, **kwargs):
            self.calls.append((args, kwargs))
            if error:
                raise error
            return SimpleNamespace(returncode=code, stdout=answer or "")
        return patch.object(model_discovery.subprocess, "run", side_effect=run)

    def usage(self, token_seen):
        class Client:
            def __init__(self, **_): pass
            def __enter__(self): return self
            def __exit__(self, *_): return False
            def get(self, url, headers):
                token_seen.append((url, headers["Authorization"]))
                return SimpleNamespace(status_code=200, json=lambda: {"five_hour": {"utilization": 12}}, raise_for_status=lambda: None)
        return patch.object(quota_usage.httpx, "Client", Client)

    def test_a_mac_reads_the_keychain_and_sends_the_token_only_to_the_usage_request(self):
        seen = []
        with patch.object(model_discovery.platform, "system", return_value="Darwin"), self.keychain(self.saved("kc-token")), \
                self.usage(seen), self.assertNoLogs(level="DEBUG"):
            windows = quota_usage._claude_windows()
        self.assertEqual(windows[0]["used_percent"], 12)
        self.assertEqual(seen, [(quota_usage.CLAUDE_USAGE_URL, "Bearer kc-token")])
        args, kwargs = self.calls[0]
        self.assertEqual(args, ["security", "find-generic-password", "-s", "Claude Code-credentials", "-w"])
        self.assertEqual(kwargs["timeout"], 5)
        self.assertIs(kwargs["stdin"], model_discovery.subprocess.DEVNULL)

    def test_the_file_is_the_fallback_and_the_longer_lived_sign_in_wins(self):
        (self.home / ".credentials.json").write_text(self.saved("file-token", minutes=120), encoding="utf-8")
        with patch.object(model_discovery.platform, "system", return_value="Darwin"), \
                self.keychain(error=subprocess.TimeoutExpired("security", 5)):
            self.assertEqual(model_discovery._claude_cli_token(), "file-token", "a Keychain that does not answer in time")
        with patch.object(model_discovery.platform, "system", return_value="Darwin"), self.keychain(code=44):
            self.assertEqual(model_discovery._claude_cli_token(), "file-token", "no Keychain entry")
        with patch.object(model_discovery.platform, "system", return_value="Darwin"), self.keychain(self.saved("kc-token", 30)):
            self.assertEqual(model_discovery._claude_cli_token(), "file-token")

    def test_windows_never_asks_the_keychain_and_keeps_its_old_answers(self):
        with patch.object(model_discovery.platform, "system", return_value="Windows"), self.keychain(self.saved("kc")):
            with self.assertRaises(FileNotFoundError):
                quota_usage._claude_windows()   # nothing saved: "unavailable", as before
            (self.home / ".credentials.json").write_text(self.saved("old", minutes=-5), encoding="utf-8")
            with self.assertRaises(quota_usage.SignInNeeded):
                quota_usage._claude_windows()
            seen = []
            (self.home / ".credentials.json").write_text(self.saved("file-token"), encoding="utf-8")
            with self.usage(seen):
                quota_usage._claude_windows()
            self.assertEqual(seen, [(quota_usage.CLAUDE_USAGE_URL, "Bearer file-token")])
        self.assertEqual(self.calls, [])

    def test_the_sign_in_row_shows_the_keychain_sign_in_and_its_plan(self):
        from core import cli_sign_ins
        (self.home / ".claude.json").write_text(json.dumps({"oauthAccount": {"emailAddress": "d@example.com"}}), encoding="utf-8")
        with patch.object(model_discovery.platform, "system", return_value="Darwin"), self.keychain(self.saved("kc")), \
                patch.object(cli_env, "claude_json", return_value=str(self.home / ".claude.json")):
            found = cli_sign_ins.details("claude", cli_sign_ins.FIRST)
        self.assertEqual((found["signed_in"], found["email"]), (True, "d@example.com"))
        self.assertTrue(found["plan"], "the plan comes from the Keychain's sign-in too")
        self.assertEqual(len(self.calls), 1, "the Keychain is asked once per reading")

    def test_an_expired_keychain_sign_in_asks_to_sign_in(self):
        with patch.object(model_discovery.platform, "system", return_value="Darwin"), self.keychain(self.saved("kc", minutes=-1)):
            with self.assertRaises(quota_usage.SignInNeeded):
                quota_usage._claude_windows()


if __name__ == "__main__":
    unittest.main()
