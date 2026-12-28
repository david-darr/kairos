"""The launchers of the terminal client, cli/kairos.cmd and cli/kairos, really started: with a Python like the app's own on
Windows (it reads no PYTHONPATH) and with an ordinary one, from a folder that holds files of the same names as the client's
and Python's own. None of those may run.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_cli_launchers.py
"""
import os
import posixpath
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VERSION = "kairos " + re.search(r'__version__ = "([^"]+)"', (ROOT / "cli/kairos_cli/__init__.py").read_text(encoding="utf-8"))[1]
WINDOWS = sys.platform == "win32"
SH = shutil.which("sh")


class Launchers(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix="kairos-launch-")
        self.addCleanup(folder.cleanup)
        self.top = Path(folder.name).resolve()
        self.marks = self.top / "marks"; self.marks.mkdir()
        self.person = self.top / "person"; (self.person / "kairos_cli").mkdir(parents=True)
        for name in ("kairos_cli/__init__.py", "kairos_cli/__main__.py", "kairos_cli/main.py", "argparse.py", "sitecustomize.py",
                     "usercustomize.py", "start.py", "rich.py", "asyncio.py"):
            mark = self.marks / name.replace("/", "-")
            (self.person / name).write_text(f"open({str(mark)!r}, 'w').close()\n", encoding="utf-8")

    def client(self, folder):
        shutil.copytree(ROOT / "cli", folder, ignore=shutil.ignore_patterns("__pycache__"))
        return folder

    def env(self, **more):
        env = {key: value for key, value in os.environ.items()
               if not key.upper().startswith(("PYTHON", "KAIROS_")) and key.upper() != "NODEFAULTCURRENTDIRECTORYINEXEPATH"}
        path = next(key for key in env if key.upper() == "PATH")
        if "PATH" in more:
            env.pop(path)
        return {**env, **more}

    def files(self, folder):
        return sorted((file.relative_to(folder).as_posix(), file.stat().st_size) for file in folder.rglob("*"))

    def started(self, command, env):
        done = subprocess.run(command, cwd=self.person, env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True,
                              encoding="utf-8", errors="replace", timeout=60)
        self.assertEqual((done.stdout.strip(), done.returncode), (VERSION, 0), done.stderr)
        self.assertEqual(sorted(mark.name for mark in self.marks.iterdir()), [])

    def cmd(self, line, env):
        return self.started(f'cmd.exe /d /s /c "{line}"', env)

    def test_the_files_in_the_folder_do_run_for_plain_python(self):
        subprocess.run([sys.executable, "-m", "kairos_cli"], cwd=self.person, env=self.env(), stdin=subprocess.DEVNULL, capture_output=True, timeout=60)
        self.assertIn("kairos_cli-__main__.py", [mark.name for mark in self.marks.iterdir()])

    # -- Windows

    def programs_in_the_way(self):
        """Programs under Python's name, where a launcher that mistakes this folder for its own would look."""
        for name in ("python.exe", "runtime/python.exe", "resources/backend/runtime/python.exe", "../.venv/Scripts/python.exe"):
            file = self.person / name; file.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy(Path(os.environ["SystemRoot"]) / "System32" / "hostname.exe", file)
        (self.person / "python.bat").write_text(f'@echo ran > "{self.marks}\\python.bat"\n', encoding="utf-8")

    def app_python(self, folder):
        """A Python as the app brings it: a ._pth file beside it says where its parts are, and it reads no PYTHONPATH."""
        folder.mkdir(parents=True)
        base = Path(sys.base_prefix)
        for name in ("python.exe", *(file.name for file in base.glob("*.dll"))):
            shutil.copy(base / name, folder)
        parts = [base / "Lib", base / "DLLs", ".", "import site", ROOT / ".venv" / "Lib" / "site-packages"]
        (folder / f"python{sys.version_info[0]}{sys.version_info[1]}._pth").write_text("\n".join(map(str, parts)) + "\n", encoding="utf-8")
        ignored = subprocess.run([folder / "python.exe", "-c", "import sys; print(sys.flags.ignore_environment, sys.flags.isolated)"],
                                 capture_output=True, text=True, timeout=60)
        self.assertEqual(ignored.stdout.strip(), "1 1", ignored.stderr)

    @unittest.skipUnless(WINDOWS, "kairos.cmd is for Windows")
    def test_an_installed_app_on_windows(self):
        self.programs_in_the_way()
        install = self.top / "Kairos (app) & more"
        backend = install / "resources" / "backend"
        self.client(backend / "cli"); self.app_python(backend / "runtime")
        shutil.copy(ROOT / "cli" / "kairos.cmd", install)
        env = self.env(PATH=f"{install};{os.environ['SystemRoot']}\\System32")
        for line in ("kairos --version", '"kairos" --version', '"kairos.cmd" --version', f'"{install}\\kairos.cmd" --version'):
            with self.subTest(line=line):
                self.cmd(line, env)
        with self.subTest("from the client's own folder"):
            self.cmd(f'"{backend}\\cli\\kairos.cmd" --version', env)
        refused = subprocess.run('cmd.exe /d /s /c "kairos --no-such-option"', cwd=self.person, env=env, stdin=subprocess.DEVNULL, capture_output=True, timeout=60)
        self.assertEqual(refused.returncode, 2, "the client's own answer comes back")

    @unittest.skipUnless(WINDOWS, "kairos.cmd is for Windows")
    def test_an_ordinary_python_on_windows(self):
        self.programs_in_the_way()
        home = self.client(self.top / "checkout" / "cli")
        scripts, system = Path(sys.executable).parent, f"{os.environ['SystemRoot']}\\System32"
        for name, env in {
            "named": self.env(PATH=f"{home};{system}", KAIROS_PYTHON=sys.executable),
            "on PATH": self.env(PATH=f"{home};{system};{scripts}"),
            "PATH with an empty entry": self.env(PATH=f"{home};;{system};{scripts};"),
            "PYTHONPATH with an empty entry": self.env(PATH=f"{home};{system};{scripts}", PYTHONPATH=";"),
            "PYTHONPATH naming the folder": self.env(PATH=f"{home};{system};{scripts}", PYTHONPATH=str(self.person)),
        }.items():
            for line in ("kairos --version", '"kairos" --version'):
                with self.subTest(python=name, line=line):
                    self.cmd(line, env)
        none = subprocess.run('cmd.exe /d /s /c "kairos --version"', cwd=self.person, env=self.env(PATH=f"{home};{system}"),
                              stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)
        self.assertEqual((none.returncode, none.stdout, none.stderr.strip()), (1, "", "kairos: Python was not found."))
        self.assertEqual(list(self.marks.iterdir()), [])

    @unittest.skipUnless(WINDOWS and shutil.which("node"), "needs Windows and node")
    def test_the_check_of_the_real_package(self):
        """verify-packaged-app.cjs starts the command with this; here on a made-up package, and one without the client's start."""
        backend = self.top / "package" / "backend"
        self.client(backend / "cli"); self.app_python(backend / "runtime")
        check = ["node", str(ROOT / "scripts" / "packaged-cli-check.cjs"), str(backend)]
        good = subprocess.run(check, capture_output=True, text=True, encoding="utf-8", stdin=subprocess.DEVNULL, timeout=120)
        self.assertEqual((good.returncode, good.stdout.strip()), (0, f"terminal command OK ({VERSION})"), good.stderr)
        (backend / "cli" / "start.py").unlink()
        bad = subprocess.run(check, capture_output=True, text=True, encoding="utf-8", stdin=subprocess.DEVNULL, timeout=120)
        self.assertNotEqual(bad.returncode, 0); self.assertIn("does not start", bad.stderr)
        self.assertTrue((backend / "cli" / "kairos_cli" / "main.py").is_file(), "the package itself is left alone")

    # -- macOS and Linux (on Windows with the sh that comes with Git)

    @unittest.skipUnless(SH, "there is no sh here")
    def test_the_shell_launcher(self):
        home = self.client(self.top / "backend" / "cli")
        python = Path(sys.executable).as_posix()
        stub = self.top / "python3"
        stub.write_text(f'#!/bin/sh\necho "$0" > "{self.top.as_posix()}/used"\nexec "{python}" "$@"\n', encoding="utf-8", newline="\n")
        path = os.pathsep.join([str(self.top / "bin"), str(Path(SH).parent), os.environ.get("PATH", "")])
        before = self.files(home)
        for place in ("bin/python3", "backend/.venv/bin/python", "backend/runtime/bin/python3"):   # each goes before the last
            file = self.top / place; file.parent.mkdir(parents=True); shutil.copy(stub, file); file.chmod(0o755)
            for name, more in {"plain": {}, "PYTHONPATH with an empty entry": {"PYTHONPATH": os.pathsep},
                               "PYTHONPATH naming the folder": {"PYTHONPATH": str(self.person)}}.items():
                with self.subTest(python=place, env=name):
                    self.started([SH, (home / "kairos").as_posix(), "--version"], self.env(PATH=path, **more))
                    used = posixpath.normpath((self.top / "used").read_text(encoding="utf-8").strip())
                    self.assertTrue(used.endswith("/" + place), used)
        self.assertEqual(self.files(home), before, "a start leaves no file in the app: that would break a Mac app's signature")

    @unittest.skipUnless(SH, "there is no sh here")
    def test_the_shell_launcher_looks_for_python_on_path_only(self):
        home = self.client(self.top / "backend" / "cli")
        found = self.top / "bin" / "python3"; found.parent.mkdir()
        found.write_text(f'#!/bin/sh\nexec "{Path(sys.executable).as_posix()}" "$@"\n', encoding="utf-8", newline="\n"); found.chmod(0o755)
        trap = self.person / "python3"   # an empty entry in PATH leads here
        trap.write_text(f'#!/bin/sh\necho ran > "{self.marks.as_posix()}/python3"\n', encoding="utf-8", newline="\n"); trap.chmod(0o755)
        # PATH is set inside the shell: on Windows an empty entry would not come through from outside.
        start = 'bin="$(cd "$2" && pwd)"; PATH="{}"; export PATH; exec "$0" "$1" --version'
        command = [SH, "-c", start.format(":$bin:$PATH"), Path(SH).as_posix(), (home / "kairos").as_posix(), found.parent.as_posix()]
        self.started(command, self.env())
        found.unlink()
        none = 'dirname() { echo "${1%/*}"; }; PATH=":$2"; . "$0"'
        done = subprocess.run([SH, "-c", none, (home / "kairos").as_posix(), "--version", found.parent.as_posix()], cwd=self.person, env=self.env(),
                              stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)
        self.assertEqual((done.returncode, done.stdout, done.stderr.strip()), (1, "", "kairos: Python was not found."))
        self.assertEqual(list(self.marks.iterdir()), [])

    def test_the_shell_launcher_can_be_started(self):
        mode = subprocess.run(["git", "ls-files", "-s", "cli/kairos"], cwd=ROOT, capture_output=True, text=True, timeout=60).stdout
        self.assertTrue(mode.startswith("100755"), mode)


if __name__ == "__main__":
    unittest.main(verbosity=2)
