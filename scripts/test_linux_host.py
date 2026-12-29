"""Kairos on Linux: the Python side, checked on any computer with the platform passed in. No Linux, no network, no window.

What this proves: which runtime a Linux build takes, and what it refuses; that a started program can open a window there;
which terminal the sign-in opens; and what a person reads when Docker, Tailscale or FFmpeg is missing. That Windows and a Mac
get exactly what they got before is checked beside each. Not proved here: that any of it runs on a real Linux.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_linux_host.py
"""
import asyncio
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "scripts"), str(ROOT)]
import test_data_support  # noqa: E402,F401
import build_runtime as br  # noqa: E402
from core import ffmpeg_tools, remote_access, sandbox  # noqa: E402
from services import forge_apps, model_setup  # noqa: E402

DESKTOP = {"DISPLAY": ":0", "WAYLAND_DISPLAY": "wayland-0", "XDG_RUNTIME_DIR": "/run/user/1000",
           "DBUS_SESSION_BUS_ADDRESS": "unix:path=/run/user/1000/bus"}


class Runtime(unittest.TestCase):
    def build(self, system, machine, libc=("glibc", "2.39")):
        with patch.multiple(br, IS_LINUX=system == "linux", IS_MACOS=system == "darwin", IS_WINDOWS=False), \
             patch.object(br.platform, "machine", return_value=machine), patch.object(br.platform, "libc_ver", return_value=libc):
            return br._pbs_url(), br.PBS_SHA256[br._pbs_build()]

    def test_each_processor_gets_its_own_pinned_file(self):
        seen = set()
        for system, machine, ending in (("linux", "x86_64", "x86_64-unknown-linux-gnu-install_only_stripped"),
                                        ("linux", "aarch64", "aarch64-unknown-linux-gnu-install_only_stripped"),
                                        ("darwin", "arm64", "aarch64-apple-darwin-install_only"),
                                        ("darwin", "x86_64", "x86_64-apple-darwin-install_only")):
            url, digest = self.build(system, machine)
            self.assertTrue(url.endswith(f"/20260901/cpython-3.12.14+20260901-{ending}.tar.gz"), url)
            self.assertRegex(digest, r"^[0-9a-f]{64}$")
            seen.add(digest)
        self.assertEqual(len(seen), 4)
        self.assertEqual(self.build("darwin", "arm64")[1], "3ee3ee547cedfeb7c2b16b2b7156039f7b470bb8f857e226fd3d2eb11db83c76", "the Mac's file stays")

    def test_a_linux_that_cannot_run_kairos_is_refused_with_the_reason(self):
        for machine, libc, words in (("x86_64", ("", ""), "musl"), ("x86_64", ("glibc", "2.27"), "too old"),
                                     ("i686", ("glibc", "2.39"), "i686"), ("armv7l", ("glibc", "2.39"), "armv7l")):
            with self.assertRaisesRegex(RuntimeError, words):
                self.build("linux", machine, libc)
        self.build("linux", "x86_64", ("glibc", "2.28"))

    def test_a_build_on_a_new_linux_still_makes_an_app_for_an_old_one(self):
        rule = {}
        exec(br.oldest_glibc_module(), rule)
        asked = rule["manylinux_compatible"]
        self.assertEqual([asked(2, 28, "x86_64"), asked(2, 17, "aarch64")], [None, None], "pip decides by itself")
        self.assertEqual([asked(2, 29, "x86_64"), asked(2, 34, "x86_64"), asked(3, 0, "x86_64")], [False] * 3)
        with tempfile.TemporaryDirectory() as folder:
            for name, tags in (("pure-1", ["py3-none-any"]), ("old-1", ["cp312-cp312-manylinux_2_17_x86_64.manylinux2014_x86_64"]),
                               ("edge-1", ["cp312-abi3-manylinux_2_28_x86_64"]), ("new-1", ["cp312-abi3-manylinux_2_34_x86_64"]),
                               ("compiled_here-1", ["cp312-cp312-linux_x86_64"])):
                (Path(folder) / f"{name}.dist-info").mkdir()
                (Path(folder) / f"{name}.dist-info" / "WHEEL").write_text("Wheel-Version: 1.0\n" + "".join(f"Tag: {t}\n" for t in tags), encoding="utf-8")
            self.assertEqual(br.too_new_for_linux(folder), ["compiled_here-1 (linux_x86_64)", "new-1 (manylinux_2_34_x86_64)"])

    def test_every_locked_package_can_be_installed_there(self):
        """Nothing a Linux build needs is left out of the lock by its marker."""
        from packaging.markers import Marker
        env = {"sys_platform": "linux", "platform_system": "Linux", "os_name": "posix", "platform_python_implementation": "CPython",
               "implementation_name": "cpython", "python_version": "3.12", "python_full_version": "3.12.14"}
        locked = set()
        for line in (ROOT / "requirements.lock").read_text(encoding="utf-8").splitlines():
            found = re.match(r"^([A-Za-z0-9_.\-]+)(?:\[[^\]]*\])?(?:==| @ )[^;\\]*(?:;([^\\]*))?", line)
            if found and (not found[2] or Marker(found[2].strip()).evaluate({**env, "platform_machine": "x86_64"})):
                locked.add(br._normalise(found[1]))
        wanted = {name for name, marker in br.required_with_markers() if not marker or Marker(marker).evaluate({**env, "platform_machine": "x86_64"})}
        self.assertGreater(len(wanted), 20)
        self.assertEqual(wanted - locked, set())


class Started(unittest.TestCase):
    def test_a_started_program_can_open_a_window_on_linux_and_gets_no_secret(self):
        with patch.dict(os.environ, {**DESKTOP, "ANTHROPIC_API_KEY": "k", "JARVIS_UI_SECRET": "s"}):
            with patch.object(forge_apps.sys, "platform", "linux"):
                env = forge_apps.child_env()
                self.assertEqual({k: env.get(k) for k in DESKTOP}, DESKTOP)
                self.assertFalse({"ANTHROPIC_API_KEY", "JARVIS_UI_SECRET"} & set(env))
            for other in ("win32", "darwin"):
                with patch.object(forge_apps.sys, "platform", other):
                    self.assertFalse(set(DESKTOP) & set(forge_apps.child_env()), other)

    def opened(self, *installed, homes=None):
        from core import cli_env
        which = lambda name: f"/usr/bin/{name}" if name in installed else None
        with patch.object(model_setup, "find_codex", return_value="/usr/bin/codex"), patch.object(subprocess, "Popen") as popen, \
             patch.object(model_setup.platform, "system", return_value="Linux"), patch.object(model_setup.shutil, "which", side_effect=which), \
             patch.object(cli_env, "homes", return_value=homes or {}):
            model_setup.open_sign_in("codex")
        self.assertFalse(popen.call_args.kwargs["shell"])
        return popen.call_args.args[0]

    def test_the_sign_in_opens_in_the_terminal_each_desktop_has(self):
        login = ["/usr/bin/codex", "login"]
        for name, words in (("ptyxis", ["--new-window", "--"]), ("gnome-terminal", ["--"]), ("kgx", ["--"]), ("konsole", ["-e"]),
                            ("xfce4-terminal", ["-x"]), ("mate-terminal", ["-x"]), ("kitty", []), ("foot", []), ("xterm", ["-e"])):
            self.assertEqual(self.opened(name), [f"/usr/bin/{name}", *words, *login])
        self.assertEqual(self.opened("xterm", "konsole", "x-terminal-emulator")[0], "/usr/bin/x-terminal-emulator", "the person's own choice first")
        self.assertEqual(self.opened("xterm", "konsole")[0], "/usr/bin/konsole")
        self.assertEqual(self.opened("ptyxis", homes={"CODEX_HOME": "/d/a b"}), ["/usr/bin/ptyxis", "--new-window", "--", "env", "CODEX_HOME=/d/a b", *login])


class Words(unittest.TestCase):
    def test_docker_that_does_not_answer(self):
        with patch.object(sandbox, "_docker", AsyncMock(return_value=(1, "", "permission denied"))):
            with patch.object(sandbox.sys, "platform", "linux"):
                ok, why = asyncio.run(sandbox.available())
                self.assertFalse(ok)
                self.assertIn("docker group", why)
                self.assertNotIn("Docker Desktop", why)
            with patch.object(sandbox.sys, "platform", "win32"):
                self.assertEqual(asyncio.run(sandbox.available()), (False, "Docker is not running (start Docker Desktop)"))

    def test_tailscale_that_gives_this_account_no_certificate(self):
        denied = SimpleNamespace(returncode=1, stdout="", stderr="Access denied: cert access denied\n\nUse 'sudo tailscale cert'.")
        with patch.object(remote_access, "_run_tailscale", return_value=denied):
            with patch.object(remote_access.sys, "platform", "linux"):
                self.assertIn("sudo tailscale set --operator=$USER", remote_access._fetch_cert("pc.example.ts.net", "none.crt", "none.key"))
            with patch.object(remote_access.sys, "platform", "win32"):
                self.assertEqual(remote_access._fetch_cert("pc.example.ts.net", "none.crt", "none.key"), denied.stderr)

    def test_no_windows_firewall_is_claimed_on_linux(self):
        with patch.object(remote_access, "_tailnet", return_value={"hostname": None}), patch.object(remote_access, "firewall_rule_exists", return_value=True):
            for system, shown in (("linux", False), ("win32", True), ("darwin", True)):
                with patch.object(remote_access.sys, "platform", system):
                    self.assertIs(remote_access.detect()["firewall_step"], shown, system)
        page = (ROOT / "static" / "js" / "views" / "settings.js").read_text(encoding="utf-8")
        self.assertIn("...(s.firewall_step === false ? [] : [{ ok: s.firewall_ok,", page)

    def test_ffmpeg_says_where_fedora_gets_it(self):
        here = ffmpeg_tools.MISSING
        try:
            for system, more in (("linux", True), ("win32", False)):
                with patch.object(sys, "platform", system):
                    source = (ROOT / "core" / "ffmpeg_tools.py").read_text(encoding="utf-8")
                    start = source.index("MISSING = ")
                    scope = {"sys": sys}
                    exec(source[start:source.index("LOUDNORM", start)], scope)
                    self.assertEqual("RPM Fusion" in scope["MISSING"], more, system)
                    self.assertIn("sudo apt install ffmpeg", scope["MISSING"])
        finally:
            self.assertEqual(ffmpeg_tools.MISSING, here)


if __name__ == "__main__":
    unittest.main()
