"""The Kairos address on the desktop (Cloudflare plan unit U6): the pinned cloudflared download, the process manager,
the encrypted token, the kairos-connect client and the /api/remote/tunnel routes.

Nothing here contacts Cloudflare or GitHub. The download is served by a local http.server; cloudflared is the
stand-in scripts/cloudflared_stand_in.py; the kairos-connect Worker is a fake that checks every signature the way
the Worker does (kairos-ios connect/src/auth.js).

MANUAL (not covered): a real download from GitHub; Gatekeeper on the Mac; a real tunnel; Turnstile in a Kairos
window.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_cloudflared_manager.py
"""
import asyncio
import base64
import hashlib
import http.server
import io
import json
import os
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

_DATA = tempfile.TemporaryDirectory(prefix="cf-oneclick-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ.pop("AUTH_ENABLED", None)

import logging

import pyotp
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from fastapi.testclient import TestClient

from app import app
from core import auth as auth_module, cloudflared, phone_devices, remote_address, remote_tunnel, secret_storage
from core import settings as settings_store, tunnel_binary
from core.auth import auth_manager
from routes import auth_routes

logging.disable(logging.CRITICAL)
cloudflared.EXTRA_ENV_PREFIXES = ("STANDIN_",)  # the stand-in reads its own settings from the environment

STAND_IN = [sys.executable, str(ROOT / "scripts" / "cloudflared_stand_in.py")]
FAKE_TOKEN = base64.b64encode(json.dumps({"a": "acct-for-tests", "t": "tunnel-for-tests", "s": "c2VjcmV0LWZvci10ZXN0cw=="}).encode()).decode()


# The pinned cloudflared release, recorded by hand from the release and a download (see BinaryTests).
PINNED_RELEASE = {
    "version": "2026.12.0",
    "files": {
        ("windows", "amd64"): ("cloudflared-windows-amd64.exe", "d0e5ea55d46d0d28e5b55029f5a960b08751594634eb75e43652aeeb0082bcba", "notes, github, download"),
        ("windows", "386"): ("cloudflared-windows-386.exe", "77b5d4ca359c6672b8a4904777cdb073f868cad23c52d5bedf7d245ed545e7c4", "notes, github, download"),
        ("darwin", "arm64"): ("cloudflared-darwin-arm64.tgz", "898c3fbb9660b56c1badc03e9cb978e9c503c206dc9ce611126da681de726d60", "github, download (19,979,778 bytes)"),
        ("darwin", "amd64"): ("cloudflared-darwin-amd64.tgz", "09d1bf18ac1659e14d008e4111be2e312b0227173ace39f96219c8e1fa3bf5a7", "github, download (21,901,409 bytes)"),
        ("linux", "amd64"): ("cloudflared-linux-amd64", "55a73f40dfac9bee4a3bde83d8e8ff9364ba35816c4921adca949dc4fb9ba3ef", "notes, github, download"),
        ("linux", "arm64"): ("cloudflared-linux-arm64", "113022beb797eb4bb1fa4a32f451aac7ea013dbfad1a55ee22b59c424bf2d373", "notes, github, download"),
    },
    "programs": {
        "cloudflared-darwin-arm64.tgz": ("95b34a85e06aa1d11e3b62fc305fa41078f33db0774f9c6ef5a298f52b1ba9dc", "notes, inner (Mach-O arm64)"),
        "cloudflared-darwin-amd64.tgz": ("0a36e20797f48bf8db09baa95a99a5f1293ebdc027b46ad9bc82b3166e0d791b", "notes, inner (Mach-O x86-64)"),
    },
}


def run(coro):
    return asyncio.run(coro)


def wait_for(check, seconds=10.0):
    end = time.time() + seconds
    while time.time() < end:
        if check():
            return True
        time.sleep(0.1)
    return False


# -- the pinned download ---------------------------------------------------------------------------------------------

class Served:
    """A local http.server for one file, standing in for GitHub's release download."""

    def __init__(self, files: dict):
        files_ = files

        class H(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                name = self.path.rsplit("/", 1)[-1]
                body = files_.get(name)
                if body is None:
                    self.send_response(404); self.end_headers(); return
                self.send_response(200)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *a):
                pass

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.base = f"http://127.0.0.1:{self.server.server_port}/dl/"

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class BinaryTests(unittest.TestCase):
    def setUp(self):
        self.key = tunnel_binary.platform_key()
        self.assertIsNotNone(self.key, "the test computer is a supported kind")
        for name in os.listdir(tunnel_binary.BIN_DIR) if os.path.isdir(tunnel_binary.BIN_DIR) else []:
            os.remove(os.path.join(tunnel_binary.BIN_DIR, name))

    def pin(self, name, data):
        return patch.dict(tunnel_binary.ASSETS, {self.key: (name, hashlib.sha256(data).hexdigest())})

    def test_every_supported_platform_is_pinned_to_one_version_with_a_full_hash(self):
        self.assertIn("2026.12.0", tunnel_binary.RELEASE_BASE)
        self.assertTrue(tunnel_binary.RELEASE_BASE.startswith("https://github.com/cloudflare/cloudflared/releases/download/"))
        for (system, cpu), (name, digest) in tunnel_binary.ASSETS.items():
            self.assertRegex(digest, r"^[0-9a-f]{64}$", name)
            self.assertIn(system, name)
        self.assertEqual(len({d for _, d in tunnel_binary.ASSETS.values()}), len(tunnel_binary.ASSETS))

    def test_the_right_bytes_are_kept_and_checked_again_before_each_start(self):
        data = b"MZ pretend cloudflared " * 1000
        served = Served({"cloudflared-test": data})
        try:
            with self.pin("cloudflared-test", data):
                self.assertEqual(tunnel_binary.install(base_url=served.base), {"ok": True})
                self.assertTrue(tunnel_binary.status()["installed"])
                path = tunnel_binary.checked_program()
                self.assertTrue(path and path.startswith(tunnel_binary.BIN_DIR))
                # Changed on disk after the download: refused, never run.
                with open(path, "ab") as f:
                    f.write(b"tampered")
                self.assertIsNone(tunnel_binary.checked_program())
                self.assertFalse(tunnel_binary.status()["installed"])
        finally:
            served.close()

    def test_wrong_bytes_are_deleted_and_refused(self):
        served = Served({"cloudflared-test": b"not the release"})
        try:
            with self.pin("cloudflared-test", b"the real release"):
                result = tunnel_binary.install(base_url=served.base)
                self.assertFalse(result["ok"])
                self.assertIn("did not match", result["error"])
                self.assertEqual([n for n in os.listdir(tunnel_binary.BIN_DIR) if n.startswith("cloudflared-test")], [])
                self.assertIsNone(tunnel_binary.checked_program())
        finally:
            served.close()

    def test_a_download_larger_than_cloudflared_is_stopped(self):
        served = Served({"cloudflared-test": b"x" * 2048})
        try:
            with self.pin("cloudflared-test", b"x" * 2048), patch.object(tunnel_binary, "MAX_BYTES", 1024):
                result = tunnel_binary.install(base_url=served.base)
            self.assertFalse(result["ok"])
            self.assertFalse(os.path.exists(os.path.join(tunnel_binary.BIN_DIR, "cloudflared-test.part")))
        finally:
            served.close()

    def test_the_mac_archive_gives_only_its_cloudflared_file(self):
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w:gz") as tar:
            for name, body in (("../escape", b"evil"), ("cloudflared", b"the program"), ("README", b"text")):
                info = tarfile.TarInfo(name); info.size = len(body)
                tar.addfile(info, io.BytesIO(body))
        archive = buf.getvalue()
        served = Served({"cloudflared-test.tgz": archive})
        try:
            with self.pin("cloudflared-test.tgz", archive), self.program_pin("cloudflared-test.tgz", b"the program"):
                self.assertTrue(tunnel_binary.install(base_url=served.base)["ok"])
                path = tunnel_binary.checked_program()
                self.assertEqual(Path(path).read_bytes(), b"the program")
                self.assertFalse(os.path.exists(os.path.join(os.path.dirname(tunnel_binary.BIN_DIR), "escape")))
        finally:
            served.close()

    @staticmethod
    def program_pin(name, program):
        return patch.dict(tunnel_binary.ARCHIVE_PROGRAMS, {name: hashlib.sha256(program).hexdigest()})

    @staticmethod
    def mac_archive(program):
        """The layout of Cloudflare's Mac release: one regular file named cloudflared at the top, mode 755."""
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w:gz") as tar:
            info = tarfile.TarInfo("cloudflared"); info.size = len(program); info.mode = 0o755
            tar.addfile(info, io.BytesIO(program))
        return buf.getvalue()

    def test_a_mac_archive_pinned_by_its_programs_hash_is_deleted(self):
        # Kairos 2.3.1: the .tgz was compared with the release notes' value, the hash of the program inside it.
        program = b"\xcf\xfa\xed\xfe pretend Mach-O"
        archive = self.mac_archive(program)
        served = Served({"cloudflared-test.tgz": archive})
        try:
            with self.pin("cloudflared-test.tgz", program):
                result = tunnel_binary.install(base_url=served.base)
                self.assertFalse(result["ok"])
                self.assertIn("did not match", result["error"])
                self.assertEqual([n for n in os.listdir(tunnel_binary.BIN_DIR) if n.startswith("cloudflared-test")], [])
                self.assertIsNone(tunnel_binary.checked_program())
        finally:
            served.close()

    def test_a_mac_archive_whose_program_does_not_match_is_not_unpacked(self):
        archive = self.mac_archive(b"some other program")
        served = Served({"cloudflared-test.tgz": archive})
        try:
            with self.pin("cloudflared-test.tgz", archive), self.program_pin("cloudflared-test.tgz", b"the program"):
                self.assertTrue(tunnel_binary.install(base_url=served.base)["ok"])
                self.assertIsNone(tunnel_binary.checked_program())
                self.assertFalse(os.path.exists(tunnel_binary.program_path()))
        finally:
            served.close()

    def test_a_mac_archive_without_a_program_pin_is_not_unpacked(self):
        archive = self.mac_archive(b"the program")
        served = Served({"cloudflared-test.tgz": archive})
        try:
            with self.pin("cloudflared-test.tgz", archive), patch.dict(tunnel_binary.ARCHIVE_PROGRAMS, {}, clear=True):
                self.assertTrue(tunnel_binary.install(base_url=served.base)["ok"])
                self.assertIsNone(tunnel_binary.checked_program())
                self.assertFalse(os.path.exists(tunnel_binary.program_path()))
        finally:
            served.close()

    def test_the_pins_are_the_recorded_values(self):
        """Each value below was checked on 2026-12-15 against a download of the file from
        github.com/cloudflare/cloudflared/releases/tag/2026.12.0. "notes" is the release notes' SHA256 list,
        "github" is GitHub's asset digest for the file, "inner" is the program inside the Mac .tgz. Changing a pin
        means checking the new value the same way and changing this table with it."""
        self.assertEqual(tunnel_binary.PINNED_VERSION, PINNED_RELEASE["version"])
        files = {key: (name, digest) for key, (name, digest, _src) in PINNED_RELEASE["files"].items()}
        self.assertEqual(tunnel_binary.ASSETS, files)
        programs = {name: digest for name, (digest, _src) in PINNED_RELEASE["programs"].items()}
        self.assertEqual(tunnel_binary.ARCHIVE_PROGRAMS, programs)

    def test_every_mac_archive_has_its_own_pin_and_a_program_pin(self):
        archives = [name for name, _ in tunnel_binary.ASSETS.values() if name.endswith(".tgz")]
        self.assertEqual(sorted(archives), sorted(tunnel_binary.ARCHIVE_PROGRAMS))
        for (system, _cpu), (name, digest) in tunnel_binary.ASSETS.items():
            self.assertEqual(name.endswith(".tgz"), system == "darwin", name)
            if name.endswith(".tgz"):
                self.assertRegex(tunnel_binary.ARCHIVE_PROGRAMS[name], r"^[0-9a-f]{64}$")
                self.assertNotEqual(digest, tunnel_binary.ARCHIVE_PROGRAMS[name], f"{name}: the archive and the program are different bytes")

    def test_the_real_address_is_only_cloudflares(self):
        with patch.object(tunnel_binary, "RELEASE_BASE", "https://example.com/"):
            self.assertFalse(tunnel_binary.install()["ok"])


# -- the process -----------------------------------------------------------------------------------------------------

class ProcessTests(unittest.TestCase):
    def setUp(self):
        self.report = os.path.join(_DATA.name, f"report-{time.time_ns()}.json")
        os.environ["STANDIN_REPORT"] = self.report
        os.environ["STANDIN_READY"] = "1"
        os.environ.pop("STANDIN_DIE_AFTER", None)
        cloudflared.reset_health("off")
        self.addCleanup(cloudflared.terminate)

    def read_report(self):
        self.assertTrue(wait_for(lambda: os.path.exists(self.report) and os.path.getsize(self.report) > 0))
        time.sleep(0.1)
        return json.loads(Path(self.report).read_text())

    def test_the_token_goes_in_the_environment_never_the_command_line(self):
        self.assertTrue(cloudflared.spawn(STAND_IN, FAKE_TOKEN)["ok"])
        report = self.read_report()
        self.assertEqual(report["token_sha256"], hashlib.sha256(FAKE_TOKEN.encode()).hexdigest())
        argv = report["argv"]
        self.assertNotIn(FAKE_TOKEN, " ".join(argv))
        for part in ("tunnel", "--no-autoupdate", "run"):
            self.assertIn(part, argv)
        self.assertEqual(argv[argv.index("--loglevel") + 1], "info")
        self.assertRegex(argv[argv.index("--metrics") + 1], r"^127\.0\.0\.1:2024[1-5]$")
        self.assertNotIn("--token", argv)
        # A TUNNEL_* variable already in Kairos's own environment does not leak in.
        with patch.dict(os.environ, {"TUNNEL_ORIGIN_CERT": "/somewhere"}):
            self.assertNotIn("TUNNEL_ORIGIN_CERT", cloudflared.child_env("x"))

    def test_its_output_is_logged_with_token_shaped_text_masked(self):
        # Logging is off for this file (above), so turn it on here. Only what is written from now on counts: the crash test's
        # own Kairos writes to the same log, and used to be the only reason this passed.
        logging.disable(logging.NOTSET)
        self.addCleanup(logging.disable, logging.CRITICAL)
        log = Path(cloudflared.LOG_FILE)
        before = len(log.read_text()) if log.exists() else 0
        self.assertTrue(cloudflared.spawn(STAND_IN, FAKE_TOKEN)["ok"])
        self.assertTrue(wait_for(lambda: log.exists() and "seen" in log.read_text()[before:], 30))
        text = log.read_text()[before:]
        self.assertIn("[hidden] seen", text)
        self.assertNotIn("eyJhIjoi", text)
        self.assertNotIn(FAKE_TOKEN, text)

    def test_health_goes_starting_then_live_and_restarts_a_dead_process(self):
        program = lambda: STAND_IN
        token = lambda: FAKE_TOKEN

        async def ok():
            return None

        run(cloudflared.check_once(program, token, ok))
        self.assertEqual(cloudflared.health()["state"], "starting")
        self.assertTrue(wait_for(lambda: cloudflared.ready_connections() == 1))
        run(cloudflared.check_once(program, token, ok))
        self.assertEqual(cloudflared.health()["state"], "live")
        self.assertEqual(cloudflared.health()["connections"], 1)
        first = cloudflared.pid()
        cloudflared._proc.kill()
        cloudflared._proc.wait(5)
        with patch.object(cloudflared.events, "emit") as emit:
            run(cloudflared.check_once(program, token, ok))
        self.assertEqual(cloudflared.health()["state"], "reconnecting")
        self.assertEqual(cloudflared.health()["restarts"], 1)
        self.assertNotEqual(cloudflared.pid(), first)
        self.assertEqual(emit.call_args[0][0], "remote.dropped")
        self.assertTrue(wait_for(lambda: cloudflared.ready_connections() == 1))
        with patch.object(cloudflared.events, "emit") as emit:
            run(cloudflared.check_once(program, token, ok))
        self.assertEqual(cloudflared.health()["state"], "live")
        self.assertEqual(emit.call_args[0][0], "remote.recovered")

    def test_no_connection_after_the_grace_reads_reconnecting(self):
        os.environ["STANDIN_READY"] = "0"

        async def ok():
            return None

        run(cloudflared.check_once(lambda: STAND_IN, lambda: FAKE_TOKEN, ok))
        self.assertTrue(wait_for(lambda: cloudflared.ready_connections() == 0))
        with patch.object(cloudflared, "_started_at", time.time() - cloudflared.START_GRACE - 1):
            run(cloudflared.check_once(lambda: STAND_IN, lambda: FAKE_TOKEN, ok))
        self.assertEqual(cloudflared.health()["state"], "reconnecting")

    def test_waiting_says_why(self):
        async def ok():
            return None

        async def gate():
            return "Create an account first."

        run(cloudflared.check_once(lambda: None, lambda: FAKE_TOKEN, ok))
        self.assertEqual(cloudflared.health()["state"], "waiting")
        self.assertIn("not downloaded", cloudflared.health()["last_error"])
        run(cloudflared.check_once(lambda: STAND_IN, lambda: None, ok))
        self.assertIn("No tunnel token", cloudflared.health()["last_error"])
        self.assertTrue(cloudflared.spawn(STAND_IN, FAKE_TOKEN)["ok"])
        run(cloudflared.check_once(lambda: STAND_IN, lambda: FAKE_TOKEN, gate))
        self.assertEqual(cloudflared.health()["state"], "waiting")
        self.assertFalse(cloudflared.is_running(), "a gate that closes stops cloudflared")

    def test_stop_ends_it_and_removes_the_pid_file(self):
        self.assertTrue(cloudflared.spawn(STAND_IN, FAKE_TOKEN)["ok"])
        child = cloudflared._proc
        self.assertTrue(os.path.exists(cloudflared.PID_FILE))
        cloudflared.terminate()
        self.assertIsNotNone(child.poll())
        self.assertFalse(os.path.exists(cloudflared.PID_FILE))

    def test_a_copy_left_by_a_crash_is_stopped_on_start_but_an_unrelated_process_is_not(self):
        env = {**os.environ, "STANDIN_REPORT": ""}
        # Never on the runner's output (a copy that outlives the test would hold its pipe open), always cleaned up, and
        # only judged once its command line can be read: under a loaded gate a just-started process can't be yet.
        leftover = subprocess.Popen([*STAND_IN, "tunnel", "--metrics", "127.0.0.1:20245", "run"], env=env,
                                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.addCleanup(lambda: (leftover.poll() is None and leftover.kill(), leftover.wait(10)))
        import psutil
        ready = time.time() + 20
        while time.time() < ready:
            try:
                if STAND_IN[-1] in " ".join(psutil.Process(leftover.pid).cmdline()):
                    break
            except psutil.Error:
                pass
            time.sleep(0.1)
        os.makedirs(os.path.dirname(cloudflared.PID_FILE), exist_ok=True)
        Path(cloudflared.PID_FILE).write_text(json.dumps({"pid": leftover.pid, "exe": os.path.normcase(os.path.realpath(STAND_IN[0])), "program": os.path.normcase(os.path.realpath(STAND_IN[-1]))}))
        self.assertTrue(cloudflared.kill_orphan())
        self.assertIsNotNone(leftover.wait(10))
        other = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"],
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            Path(cloudflared.PID_FILE).write_text(json.dumps({"pid": other.pid, "exe": os.path.normcase(os.path.realpath(STAND_IN[0])), "program": os.path.normcase(os.path.realpath(STAND_IN[-1]))}))
            self.assertFalse(cloudflared.kill_orphan())
            self.assertIsNone(other.poll(), "a reused pid belonging to something else is left alone")
        finally:
            other.kill()
            other.wait(5)

    @unittest.skipUnless(sys.platform == "win32", "the job object is Windows only")
    def test_it_dies_with_kairos_even_when_kairos_crashes(self):
        """A separate Python starts the stand-in through core/cloudflared.py and then exits without cleaning up,
        the way a crash would. The job object must take the stand-in with it."""
        report = os.path.join(_DATA.name, "crash-report.json")
        code = (
            "import os, sys, time, json\n"
            f"sys.path.insert(0, {str(ROOT)!r})\n"
            "from core import cloudflared\n"
            "cloudflared.EXTRA_ENV_PREFIXES = ('STANDIN_',)\n"
            f"r = cloudflared.spawn({STAND_IN!r}, 'x' * 50)\n"
            f"end = time.time() + 10\n"
            f"while not os.path.exists({report!r}) and time.time() < end: time.sleep(0.1)\n"
            "os._exit(0)\n"
        )
        env = {**os.environ, "STANDIN_REPORT": report}
        subprocess.run([sys.executable, "-c", code], env=env, timeout=30)
        self.assertTrue(wait_for(lambda: os.path.exists(report) and os.path.getsize(report) > 0))
        child_pid = json.loads(Path(report).read_text())["pid"]
        import psutil
        self.assertTrue(wait_for(lambda: not psutil.pid_exists(child_pid) or psutil.Process(child_pid).status() == psutil.STATUS_ZOMBIE),
                        "cloudflared outlived the Kairos that started it")


# -- the Worker client and the routes --------------------------------------------------------------------------------

class FakeWorker:
    """kairos-connect, as far as the desktop can tell: it checks each signature the way connect/src/auth.js does."""

    HOST = "connect.kairos-agents.com"

    def __init__(self):
        self.calls = []
        self.public_key = None
        self.verified = False
        self.verified_after = None   # say so from this many polls on
        self.seen = set()
        self.revoked = False
        self.issued = []

    def __call__(self, method, url, body, headers):
        path = url.split(self.HOST, 1)[1]
        self.calls.append((method, path))
        payload = json.loads(body) if body else {}
        if method == "POST" and path == "/v1/claims":
            self.public_key = payload["public_key"]
        self.check(method, path, body, headers)
        if self.revoked:
            return 403, {"error": "revoked", "message": "This install's address was turned off by Kairos."}
        if method == "POST" and path == "/v1/claims":
            return 201, {"claim_id": "C" * 22, "verify_url": f"https://{self.HOST}/v1/claims/{'C' * 22}/verify", "expires_at": int(time.time()) + 900}
        if method == "GET" and path.startswith("/v1/claims/"):
            polls = sum(c[0] == "GET" and c[1].startswith("/v1/claims/") for c in self.calls)
            if self.verified_after is not None and polls >= self.verified_after:
                self.verified = True
            return 200, {"verified": self.verified, "expires_at": int(time.time()) + 600}
        if method == "POST" and path == "/v1/installs":
            if payload["name"] == "taken-name":
                return 409, {"error": "name_taken", "message": "That name is taken. Choose another."}
            token = base64.b64encode(json.dumps({"a": "acct", "t": "tun", "s": f"secret-{len(self.issued)}"}).encode()).decode()
            self.issued.append(token)
            return 201, {"install_id": "I" * 22, "name": payload["name"], "hostname": f"{payload['name']}.kairos-agents.com",
                         "origin_port": payload["origin_port"], "tunnel_missing": False, "tunnel_token": token}
        if method == "POST" and path.endswith("/rotate"):
            token = base64.b64encode(json.dumps({"a": "acct", "t": "tun", "s": f"secret-{len(self.issued)}"}).encode()).decode()
            self.issued.append(token)
            return 200, {"tunnel_token": token}
        if method == "PATCH":
            return 200, {"install_id": "I" * 22, "name": payload["name"], "hostname": f"{payload['name']}.kairos-agents.com"}
        if method == "GET":
            return 200, {"install_id": "I" * 22, "tunnel_missing": False}
        if method == "DELETE":
            return 204, {}
        return 404, {"error": "not_found", "message": "No such route."}

    def check(self, method, path, body, headers):
        ts, nonce, sig = headers["X-Kairos-Timestamp"], headers["X-Kairos-Nonce"], headers["X-Kairos-Signature"]
        assert abs(int(ts) - time.time()) < 120
        assert nonce not in self.seen, "nonce reused"
        self.seen.add(nonce)
        text = "\n".join(["kairos-connect-v1", ts, nonce, method, self.HOST, path, hashlib.sha256(body).hexdigest()])
        raw = base64.urlsafe_b64decode(self.public_key + "=" * (-len(self.public_key) % 4))
        Ed25519PublicKey.from_public_bytes(raw).verify(base64.urlsafe_b64decode(sig + "=" * (-len(sig) % 4)), text.encode())


def local_client() -> TestClient:
    return TestClient(app, base_url="http://127.0.0.1:8421", client=("127.0.0.1", 50001))


APP_HEADERS = {"X-Kairos-Remote": "1", "Origin": "http://127.0.0.1:8421", "Sec-Fetch-Site": "same-origin"}


class RouteTests(unittest.TestCase):
    def setUp(self):
        auth_manager._users = {"users": {}}
        auth_manager._sessions = {}
        auth_routes._login_by_address.clear()
        auth_routes._login_by_username.clear()
        settings_store.update_settings(auth_enabled=True)
        remote_address._update(enabled=None, port=None)
        remote_address.forget()
        if os.path.exists(remote_address.STATE_FILE):
            os.remove(remote_address.STATE_FILE)
        self.worker = FakeWorker()
        patch.object(remote_address, "send", self.worker).start()
        # Nothing is started for real in these tests: enable() is checked on its own above and below.
        patch.object(remote_address, "enable", side_effect=self.fake_enable).start()
        self.enabled = 0
        from routes import remote_routes
        patch.object(remote_routes, "CHECK_EVERY_SECONDS", 0.01).start()
        patch.object(tunnel_binary, "status", return_value={"supported": True, "installed": True, "version": "t"}).start()
        remote_routes._grants.clear()
        remote_address.set_create_phase(None)
        self.addCleanup(patch.stopall)

    async def fake_enable(self):
        self.enabled += 1
        return {"ok": True}

    def admin(self, two_step=True):
        auth_manager.create_user("david", "first-password", is_admin=True)
        code = None
        if two_step:
            auth_manager.start_totp_enrollment("david")
            secret = auth_manager._users["users"]["david"]["totp_pending_secret"]
            totp = pyotp.TOTP(secret)
            self.assertTrue(auth_manager.confirm_totp_enrollment("david", totp.now()))
            auth_manager._users["users"]["david"].pop("totp_last_step", None)
            code = totp.now()
        client = local_client()
        answer = client.post("/api/auth/login", json={"username": "david", "password": "first-password", "totp_code": code})
        self.assertEqual(answer.status_code, 200, answer.text)
        return client

    def test_the_one_click_flow_and_the_token_never_comes_back(self):
        client = self.admin()
        status = client.get("/api/remote/tunnel/status").json()
        self.assertFalse(status["token_saved"])
        self.assertRegex(status["suggestion"], r"^david-[a-z0-9]{4}$")
        started = client.post("/api/remote/tunnel/claim", json={"invite_code": "invite-code-123"}, headers=APP_HEADERS)
        self.assertEqual(started.status_code, 200, started.text)
        self.assertTrue(started.json()["verify_url"].startswith("https://connect.kairos-agents.com/v1/claims/"))
        self.assertFalse(client.get("/api/remote/tunnel/claim").json()["checked"])
        self.worker.verified = True
        self.assertTrue(client.get("/api/remote/tunnel/claim").json()["checked"])
        taken = client.post("/api/remote/tunnel/finish", json={"name": "taken-name"}, headers=APP_HEADERS)
        self.assertEqual(taken.status_code, 409)
        self.assertIn("taken", taken.json()["detail"])
        done = client.post("/api/remote/tunnel/finish", json={"name": "david-k7q2"}, headers=APP_HEADERS)
        self.assertEqual(done.status_code, 200, done.text)
        self.assertEqual(done.json()["hostname"], "david-k7q2.kairos-agents.com")
        self.assertEqual(self.enabled, 1)
        token = self.worker.issued[-1]
        self.assertEqual(remote_address.token(), token)
        # Never in an answer, never in the file unencrypted.
        status = client.get("/api/remote/tunnel/status")
        self.assertTrue(status.json()["token_saved"])
        self.assertNotIn(token, status.text)
        self.assertNotIn(token, Path(remote_address.STATE_FILE).read_text())
        self.assertNotIn(token, done.text)
        self.assertEqual([c for c in self.worker.calls if c[0] == "POST" and c[1] == "/v1/installs"][-1], ("POST", "/v1/installs"))
        # The port the Worker routes to is the tunnel listener's.
        rotated = client.post("/api/remote/tunnel/rotate", headers=APP_HEADERS)
        self.assertEqual(rotated.status_code, 200)
        self.assertNotIn(self.worker.issued[-1], rotated.text)
        self.assertEqual(remote_address.token(), self.worker.issued[-1])
        renamed = client.post("/api/remote/tunnel/rename", json={"name": "garden-path"}, headers=APP_HEADERS)
        self.assertEqual(renamed.json()["hostname"], "garden-path.kairos-agents.com")
        gone = client.post("/api/remote/tunnel/disable", json={"release": True}, headers=APP_HEADERS)
        self.assertEqual(gone.status_code, 200)
        self.assertEqual(self.worker.calls[-1], ("DELETE", "/v1/installs/" + "I" * 22))
        self.assertIsNone(remote_address.token())
        self.assertFalse(client.get("/api/remote/tunnel/status").json()["token_saved"])

    def test_the_install_key_is_kept_encrypted_and_survives_a_release(self):
        self.admin()
        first = remote_address.public_key()
        text = Path(remote_address.STATE_FILE).read_text()
        self.assertNotIn(first, text)
        raw_key = json.loads(text)["key"]
        self.assertTrue(secret_storage.decrypt_install(raw_key))
        remote_address.forget()
        self.assertEqual(remote_address.public_key(), first)

    def test_a_hand_made_tunnel_token_is_checked_and_never_returned(self):
        client = self.admin()
        bad = client.put("/api/remote/tunnel/token", json={"token": "not a token"}, headers=APP_HEADERS)
        self.assertEqual(bad.status_code, 400)
        good = client.put("/api/remote/tunnel/token", json={"token": FAKE_TOKEN, "hostname": "kairos.example.com"}, headers=APP_HEADERS)
        self.assertEqual(good.status_code, 200)
        self.assertNotIn(FAKE_TOKEN, good.text)
        status = client.get("/api/remote/tunnel/status").json()
        self.assertTrue(status["manual"])
        self.assertEqual(status["hostname"], "kairos.example.com")
        self.assertNotIn(FAKE_TOKEN, json.dumps(status))

    def test_only_an_admins_browser_on_this_computer_may_change_it(self):
        client = self.admin()
        self.assertEqual(client.post("/api/remote/tunnel/enable").status_code, 403, "no app header")
        self.assertEqual(client.post("/api/remote/tunnel/enable", headers={**APP_HEADERS, "Origin": "https://evil.example"}).status_code, 403)
        self.assertEqual(client.post("/api/remote/tunnel/enable", headers={**APP_HEADERS, "Sec-Fetch-Site": "cross-site"}).status_code, 403)
        self.assertEqual(client.post("/api/remote/tunnel/enable", headers={**APP_HEADERS, "X-Jarvis-Tool-Token": "t"}).status_code, 403)
        self.assertEqual(local_client().get("/api/remote/tunnel/status").status_code, 401, "signed out")
        auth_manager.create_user("member", "member-password", is_admin=False)
        member = local_client()
        member.post("/api/auth/login", json={"username": "member", "password": "member-password"})
        self.assertEqual(member.get("/api/remote/tunnel/status").status_code, 403)
        phone = local_client()
        self.assertIn(phone.get("/api/remote/tunnel/status", headers={"Authorization": "Bearer kph_" + "a" * 40}).status_code, (401, 403))
        # Through the public address itself: refused even for the admin.
        public = TestClient(remote_tunnel.TunnelGate(app, hosts=["david-k7q2.kairos-agents.com"]), base_url="https://david-k7q2.kairos-agents.com",
                            headers={"CF-Connecting-IP": "203.0.113.7", "Sec-Fetch-Site": "same-origin"})
        self.assertIn(public.get("/api/remote/tunnel/status").status_code, (401, 403))

    def test_the_gates_are_the_same_as_tailscales(self):
        client = self.admin(two_step=False)
        refused = client.post("/api/remote/tunnel/claim", json={}, headers=APP_HEADERS)
        self.assertEqual(refused.status_code, 400)
        self.assertIn("two-step", refused.json()["detail"])
        self.assertEqual(self.worker.calls, [], "nothing sent to the Worker")

    def test_a_revoked_address_shows_as_revoked(self):
        client = self.admin()
        remote_address._update(install_id="I" * 22, name="x-name", hostname="x-name.kairos-agents.com")
        remote_address.public_key()
        self.worker.public_key = remote_address.public_key()
        self.worker.revoked = True
        with patch.object(remote_address.events, "emit"):
            remote_address.refresh(force=True)
        self.assertTrue(client.get("/api/remote/tunnel/status").json()["revoked"])

    def test_a_paired_terminal_and_a_gate_that_is_closed_are_refused(self):
        client = self.admin()
        self.assertEqual(client.post("/api/remote/tunnel/enable", headers={**APP_HEADERS, "X-Kairos-CLI-Token": "kcli_x"}).status_code, 403)
        with patch.object(remote_tunnel, "start_refusal", return_value="Turn on two-step sign-in first."):
            self.assertEqual(client.put("/api/remote/tunnel/token", json={"token": FAKE_TOKEN}, headers=APP_HEADERS).status_code, 400)
            self.assertEqual(client.post("/api/remote/tunnel/install", headers=APP_HEADERS).status_code, 400)
            self.assertEqual(client.post("/api/remote/tunnel/disable", json={}, headers=APP_HEADERS).status_code, 200,
                             "turning it off is always allowed")

    def test_the_suggestion_follows_the_workers_name_rules(self):
        import re
        for user in ("david", "Dávid Darr!", "", "x", "ab--cd", "a" * 50):
            name = remote_address.suggest_name(user)
            self.assertRegex(name, r"^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$", user)
            self.assertTrue(3 <= len(name) <= 32, name)
            self.assertNotEqual(name[2:4], "--")

    # -- Create: name, password, done (routes/remote_routes.py tunnel_create) --

    CREATE = "/api/remote/tunnel/create"

    def create(self, client, name="david-k7q2", password="first-password"):
        body = {"name": name}
        if password is not None:
            body["password"] = password
        return client.post(self.CREATE, json=body, headers=APP_HEADERS)

    def test_two_step_off_is_refused_before_anything_is_asked_or_sent(self):
        client = self.admin(two_step=False)
        refused = self.create(client)
        self.assertEqual(refused.status_code, 403)
        self.assertIn("two-step", refused.json()["detail"])
        self.assertEqual(self.worker.calls, [])
        self.assertFalse(client.get("/api/remote/tunnel/status").json()["two_step"])

    def test_a_wrong_password_is_refused_and_counts_against_the_sign_in_limits(self):
        client = self.admin()
        self.assertTrue(client.get("/api/remote/tunnel/status").json()["two_step"])
        for _ in range(auth_routes.LOGIN_TRIES_PER_ADDRESS):
            wrong = self.create(client, password="not-it")
            self.assertEqual(wrong.status_code, 403)
            self.assertIn("password", wrong.json()["detail"])
        self.assertEqual(self.worker.calls, [], "a wrong password reaches nothing")
        # The same count the login page uses is now full: even the right password waits.
        held = self.create(client)
        self.assertEqual(held.status_code, 429)
        self.assertEqual(self.worker.calls, [])

    def test_the_whole_setup_in_one_request(self):
        client = self.admin()
        self.worker.verified = True
        done = self.create(client)
        self.assertEqual(done.status_code, 200, done.text)
        self.assertEqual(done.json()["hostname"], "david-k7q2.kairos-agents.com")
        self.assertTrue(done.json()["started"])
        self.assertEqual(self.enabled, 1)
        token = self.worker.issued[-1]
        self.assertEqual(remote_address.token(), token)
        self.assertNotIn(token, done.text)
        self.assertNotIn(token, client.get("/api/remote/tunnel/status").text)
        order = [c for c in self.worker.calls if c[1] in ("/v1/claims", "/v1/installs") or c[1].startswith("/v1/claims/")]
        self.assertEqual(order[0], ("POST", "/v1/claims"))
        self.assertEqual(order[-1], ("POST", "/v1/installs"))
        self.assertIsNone(client.get("/api/remote/tunnel/status").json()["creating"])
        # With an address already there, a second Create is refused.
        again = self.create(client, name="another-one")
        self.assertEqual(again.status_code, 409)

    def test_it_waits_for_the_worker_to_say_the_check_passed(self):
        client = self.admin()
        self.worker.verified_after = 3
        done = self.create(client)
        self.assertEqual(done.status_code, 200, done.text)
        polls = [c for c in self.worker.calls if c[0] == "GET" and c[1].startswith("/v1/claims/")]
        self.assertGreater(len(polls), 2, "kept asking until the Worker said so")

    def test_a_check_that_never_passes_times_out_and_keeps_the_password_grant(self):
        from routes import remote_routes
        client = self.admin()
        with patch.object(remote_routes, "CHECK_WAIT_SECONDS", 0.2):
            late = self.create(client)
        self.assertEqual(late.status_code, 408)
        self.assertIn("did not finish", late.json()["detail"])
        self.worker.verified = True
        retry = self.create(client, password=None)
        self.assertEqual(retry.status_code, 200, retry.text)

    def test_a_taken_name_can_be_changed_without_typing_the_password_again(self):
        client = self.admin()
        self.worker.verified = True
        taken = self.create(client, name="taken-name")
        self.assertEqual(taken.status_code, 409)
        self.assertIn("taken", taken.json()["detail"])
        self.assertFalse(remote_address.status()["token_saved"])
        claims_started = len([c for c in self.worker.calls if c == ("POST", "/v1/claims")])
        retry = self.create(client, name="garden-path", password=None)
        self.assertEqual(retry.status_code, 200, retry.text)
        self.assertEqual(retry.json()["name"], "garden-path")
        self.assertEqual(len([c for c in self.worker.calls if c == ("POST", "/v1/claims")]), claims_started,
                         "the passed check was kept: no second check")

    def test_without_the_password_or_a_grant_it_asks_for_the_password(self):
        client = self.admin()
        self.worker.verified = True
        refused = self.create(client, password=None)
        self.assertEqual(refused.status_code, 403)
        self.assertIn("password", refused.json()["detail"])
        self.assertEqual(self.worker.calls, [])

    def test_a_plainly_bad_name_is_refused_before_the_password(self):
        client = self.admin()
        for bad in ("ab", "-abc", "abc-", "has space", "x" * 33, "under_score"):
            answer = self.create(client, name=bad, password="not-it")
            self.assertEqual(answer.status_code, 400, bad)
        self.assertEqual(self.worker.calls, [])
        self.assertEqual(auth_routes._login_by_address._tries, {}, "a bad name is not a wrong password")

    def test_only_the_apps_own_browser_may_ask(self):
        client = self.admin()
        self.assertEqual(client.post(self.CREATE, json={"name": "david-k7q2", "password": "first-password"}).status_code, 403, "no app header")
        self.assertEqual(local_client().post(self.CREATE, json={"name": "david-k7q2"}, headers=APP_HEADERS).status_code, 401)


class ReviewFixTests(unittest.TestCase):
    """What the security review of this unit asked for."""

    def setUp(self):
        os.environ["STANDIN_REPORT"] = ""
        os.environ["STANDIN_READY"] = "0"
        cloudflared.reset_health("off")
        self.addCleanup(cloudflared.terminate)

    def test_a_stop_during_a_start_leaves_nothing_running(self):
        started = threading.Event()
        real = cloudflared.kill_orphan

        def slow_orphan_check():
            started.set()
            time.sleep(1.0)
            return real()

        with patch.object(cloudflared, "kill_orphan", slow_orphan_check):
            t = threading.Thread(target=cloudflared.spawn, args=(STAND_IN, FAKE_TOKEN))
            t.start()
            self.assertTrue(started.wait(5))
            cloudflared.terminate()  # waits for the start, then stops what it started
            t.join(10)
        self.assertFalse(cloudflared.is_running())

    def test_a_process_that_never_connected_is_restarted_after_five_minutes(self):
        async def ok():
            return None

        run(cloudflared.check_once(lambda: STAND_IN, lambda: FAKE_TOKEN, ok))
        self.assertTrue(cloudflared.is_running())
        self.assertIsNone(cloudflared.health()["last_ok"])
        with patch.object(cloudflared, "_started_at", time.time() - cloudflared.STUCK_RESTART - 1):
            run(cloudflared.check_once(lambda: STAND_IN, lambda: FAKE_TOKEN, ok))
        self.assertFalse(cloudflared.is_running())

    def test_cloudflared_gets_only_what_it_needs_from_the_environment(self):
        with patch.dict(os.environ, {"ANTHROPIC_API_KEY": "sk-not-for-cloudflared", "PATH": os.environ.get("PATH", "")}):
            env = cloudflared.child_env("tok")
        self.assertNotIn("ANTHROPIC_API_KEY", env)
        self.assertIn("PATH", env)
        self.assertEqual(env["TUNNEL_TOKEN"], "tok")

    def test_the_log_masks_a_bare_or_percent_encoded_secret(self):
        secret = base64.b64encode(b"x" * 32).decode()
        self.assertNotIn(secret, cloudflared.mask(f"secret {secret} here"))
        encoded = FAKE_TOKEN.replace("=", "%3D").replace("+", "%2B")
        self.assertNotIn(encoded[:30], cloudflared.mask(f"url ?t={encoded}"))

    def test_a_redirect_from_the_worker_is_refused(self):
        class R(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(302); self.send_header("Location", "http://127.0.0.1:1/x"); self.end_headers()

            def log_message(self, *a):
                pass

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), R)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            status, _ = remote_address._urllib_send("GET", f"http://127.0.0.1:{server.server_port}/v1/x", b"", {})
            self.assertEqual(status, 302)
        finally:
            server.shutdown(); server.server_close()

    def test_an_unreadable_state_file_is_never_written_over(self):
        remote_address.forget()
        remote_address.public_key()
        before = Path(remote_address.STATE_FILE).read_bytes()
        with patch("builtins.open", side_effect=PermissionError("locked")), patch.object(remote_address.time, "sleep"):
            with self.assertRaises(Exception):
                remote_address._update(name="other")
        self.assertEqual(Path(remote_address.STATE_FILE).read_bytes(), before)
        Path(remote_address.STATE_FILE).write_text("{not json")
        with self.assertRaises(remote_address.StateUnreadable):
            remote_address._update(name="other")
        self.assertEqual(Path(remote_address.STATE_FILE).read_text(), "{not json")
        Path(remote_address.STATE_FILE).write_bytes(before)

    def test_status_does_not_hash_the_program_every_time(self):
        key = tunnel_binary.platform_key()
        os.makedirs(tunnel_binary.BIN_DIR, exist_ok=True)
        data = b"program bytes"
        Path(tunnel_binary.BIN_DIR, "cloudflared-cache-test").write_bytes(data)
        with patch.dict(tunnel_binary.ASSETS, {key: ("cloudflared-cache-test", hashlib.sha256(data).hexdigest())}):
            with patch.object(tunnel_binary, "_sha256", wraps=tunnel_binary._sha256) as hashing:
                for _ in range(5):
                    self.assertTrue(tunnel_binary.status()["installed"])
            self.assertLessEqual(hashing.call_count, 1)


class EnableTests(unittest.TestCase):
    """enable() with the real listener and a stand-in cloudflared."""

    def setUp(self):
        auth_manager._users = {"users": {}}
        settings_store.update_settings(auth_enabled=True)
        remote_address._update(enabled=None, port=None)
        self.addCleanup(lambda: run(remote_address.disable()))

    def test_enable_refuses_without_accounts_a_token_or_the_program(self):
        self.assertIn("account", run(remote_address.enable())["error"])
        auth_manager.create_user("david", "pw-for-tests", is_admin=True)
        auth_manager.start_totp_enrollment("david")
        totp = pyotp.TOTP(auth_manager._users["users"]["david"]["totp_pending_secret"])
        auth_manager.confirm_totp_enrollment("david", totp.now())
        remote_address.forget()
        self.assertIn("Kairos address first", run(remote_address.enable())["error"])
        remote_address._save_token(FAKE_TOKEN)
        with patch.object(tunnel_binary, "checked_program", return_value=None):
            self.assertIn("Download", run(remote_address.enable())["error"])
        port = remote_tunnel.DEFAULT_PORT + 37
        remote_address.set_port(port)
        os.environ["STANDIN_REPORT"] = ""
        os.environ["STANDIN_READY"] = "1"
        with patch.object(remote_address, "_program", return_value=STAND_IN):
            async def go():
                result = await remote_address.enable()
                running = cloudflared.is_running(), remote_tunnel.bound_port()
                await remote_address.disable()
                return result, running, cloudflared.is_running(), remote_tunnel.is_running()
            result, running, after, listener_after = run(go())
        self.assertEqual(result, {"ok": True})
        self.assertEqual(running, (True, port))
        self.assertFalse(after)
        self.assertFalse(listener_after)
        self.assertFalse(remote_address.is_enabled())


if __name__ == "__main__":
    unittest.main()

