"""Several Claude and ChatGPT (Codex) sign-ins per Kairos profile (feat/model-accounts, 2026-12-02).

Covers core/cli_sign_ins.py, the SignInHome side of core/cli_env.py and routes/model_sign_in_routes.py: two
sign-ins each with its own folder and connection, the folder every turn and every reader uses, usage read
per sign-in, signing out with a fake CLI, removing, and the multi-account rules (a sign-in is one profile's).
Runs on a throwaway data folder; never touches a real ~/.claude or ~/.codex, never runs a real CLI.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_model_accounts.py
"""
import asyncio
import base64
import json
import os
import sys
import tempfile
import textwrap
import time
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import scripts.no_real_models  # noqa: E402,F401  (a real model's program is refused)
from scripts.tab_test_support import TemporaryDirectory  # noqa: E402

_DATA = TemporaryDirectory(prefix="kairos-model-accounts-", dir=tempfile.gettempdir())
os.environ["JARVIS_DATA_DIR"] = _DATA.name

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from core import account_migration, accounts, cli_env, cli_sign_ins, middleware, model_endpoints, quota_usage  # noqa: E402
from core.auth import SESSION_COOKIE_NAME, auth_manager  # noqa: E402

# The fence (review M1). The machine default (the first admin's first sign-in) and the home folder itself point at empty
# temp folders, never a real ~/.claude, ~/.claude.json or ~/.codex; anything that still reaches the real ones, or starts a
# real claude or codex, is recorded and fails the test (setUp below).
_REAL_HOME = Path(os.path.expanduser("~")).resolve()
_REAL_CLI = [(_REAL_HOME / ".claude").resolve(), (_REAL_HOME / ".claude.json").resolve(), (_REAL_HOME / ".codex").resolve()]
_FAKE_USER = os.path.join(_DATA.name, "home")
FAKE_HOME = {"CLAUDE_CONFIG_DIR": os.path.join(_DATA.name, "machine-claude"), "CODEX_HOME": os.path.join(_DATA.name, "machine-codex"),
             "HOME": _FAKE_USER, "USERPROFILE": _FAKE_USER}
os.makedirs(_FAKE_USER, exist_ok=True)


class FenceBreach(AssertionError):
    """A test reached David's real CLI folders or a real CLI."""


def _real_cli_path(path) -> bool:
    try:
        target = Path(os.fspath(path)).resolve()
    except (TypeError, ValueError, OSError):
        return False
    return any(target == real or real in target.parents for real in _REAL_CLI)


def _now_ms():
    return int(time.time() * 1000)


def _id_token(claims):
    body = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=")
    return f"e30.{body}.sig"


class ModelAccounts(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Python can run Windows' `ver` once to populate platform.uname().
        # Cache it before the tests install the subprocess fence.
        if os.name == "nt":
            import platform
            platform.uname()
        account_migration.run(_DATA.name)

    def setUp(self):
        auth_manager._users = {"users": {}}
        auth_manager._sessions = {}
        auth_manager.create_user("david-darr", "password-one-1", is_admin=True)
        auth_manager.create_user("bea", "password-two-2")
        auth_manager.create_user("cal", "password-three-3")
        self.first, self.bea, self.cal = (auth_manager.account_id(n) for n in ("david-darr", "bea", "cal"))
        quota_usage._cache.clear()
        quota_usage._retry_after.clear()

        def clean():
            for account in (self.first, self.bea, self.cal):
                folder = Path(accounts.ACCOUNTS_DIR, account)
                (folder / "model_endpoints.json").unlink(missing_ok=True)
                (folder / cli_sign_ins.FILE).unlink(missing_ok=True)
            Path(model_endpoints.shares_file()).unlink(missing_ok=True)
        clean()
        self.addCleanup(clean)
        env = patch.dict(os.environ, FAKE_HOME)
        env.start()
        self.addCleanup(env.stop)
        self.breaches = []
        self.addCleanup(lambda: self.assertEqual(self.breaches, [], "the test fence was crossed"))
        for target, attribute, guard in self._fence():
            fence = patch.object(target, attribute, guard)
            fence.start()
            self.addCleanup(fence.stop)

    def _fence(self):
        """Every process start and every file open in the suite goes through here: only this suite's own fake CLI
        (run with this Python) may start, and nothing may open a file in the real ~/.claude, ~/.claude.json or ~/.codex."""
        import builtins
        import io
        import subprocess
        real_popen, real_open, real_exec = subprocess.Popen, builtins.open, asyncio.create_subprocess_exec

        def breach(what):
            self.breaches.append(what)
            raise FenceBreach(what)

        class popen(real_popen):  # a subclass, so `subprocess.Popen[bytes]` in a library's annotations still works
            def __init__(self, args, *rest, **kwargs):
                if list(args if isinstance(args, (list, tuple)) else [args])[:1] != [sys.executable]:
                    breach(f"started a process: {args!r}")
                super().__init__(args, *rest, **kwargs)

        async def exec_(program, *args, **kwargs):
            if program != sys.executable:
                breach(f"started a process: {program!r}")
            return await real_exec(program, *args, **kwargs)

        def opener(file, *args, **kwargs):
            if not isinstance(file, int) and _real_cli_path(file):
                breach(f"opened a real CLI file: {file}")
            return real_open(file, *args, **kwargs)
        return [(subprocess, "Popen", popen), (asyncio, "create_subprocess_exec", exec_), (builtins, "open", opener),
                (io, "open", opener)]

    def _two_claude(self, account):
        with accounts.as_account(account):
            model_endpoints.create_endpoint("Claude Code", kind="claude_cli")
            work = cli_sign_ins.add("claude", "Work")
            personal = cli_sign_ins.add("claude", "Personal")
        return work, personal

    def _endpoint(self, account, row):
        with accounts.as_account(account):
            return model_endpoints.get_endpoint(row["endpoint_ids"][0])

    # -- the store ------------------------------------------------------------------------------------

    def test_two_sign_ins_get_their_own_folders_and_connections_and_the_first_is_untouched(self):
        work, personal = self._two_claude(self.first)
        with accounts.as_account(self.first):
            self.assertEqual(cli_env.homes(), {}, "the first admin's first sign-in is still the machine default")
            rows = cli_sign_ins.list_sign_ins("claude")
            self.assertEqual([r["name"] for r in rows], ["First sign-in", "Work", "Personal"])
            self.assertEqual([r["default"] for r in rows], [True, False, False])
            cli_root = Path(accounts.account_dir(), "cli")
            for row in (work, personal):
                folder = cli_root / f"claude-{row['id']}"
                self.assertTrue(folder.is_dir())
                self.assertEqual(len(row["endpoint_ids"]), 1)
                endpoint = model_endpoints.get_endpoint(row["endpoint_ids"][0])
                self.assertEqual(endpoint["cli_sign_in"], row["id"])
                self.assertEqual(endpoint["kind"], "claude_cli")
                self.assertEqual(Path(cli_sign_ins.folder_of("claude", row["id"])), folder)
            self.assertEqual(model_endpoints.get_endpoint(work["endpoint_ids"][0])["name"], "Claude Code (Work)")
            self.assertEqual(len(rows[0]["endpoint_ids"]), 1, "the existing connection is the first sign-in's")
            names = cli_sign_ins.names_by_endpoint()
            self.assertEqual(names[work["endpoint_ids"][0]], "Work")
            self.assertEqual(names[rows[0]["endpoint_ids"][0]], "First sign-in")
            with self.assertRaises(ValueError):
                cli_sign_ins.add("claude", "work")  # same name, any case
            with self.assertRaises(ValueError):
                cli_sign_ins.add("claude", "x" * 41)
            with self.assertRaises(ValueError):
                cli_sign_ins.add("gemini", "Work")

    def test_a_codex_sign_in_keeps_its_login_in_its_folder(self):
        with accounts.as_account(self.bea):
            row = cli_sign_ins.add("codex", "Work")
            folder = Path(cli_sign_ins.folder_of("codex", row["id"]))
            self.assertEqual(folder.name, f"codex-{row['id']}")
            self.assertIn('cli_auth_credentials_store = "file"', (folder / "config.toml").read_text(encoding="utf-8"))
            who = cli_sign_ins.who("codex", row["id"])
            homes = cli_env.homes(who)
            self.assertEqual(Path(homes["CODEX_HOME"]), folder)
            self.assertEqual(Path(homes["CLAUDE_CONFIG_DIR"]), Path(cli_env.homes()["CLAUDE_CONFIG_DIR"]),
                             "only Codex moves; Claude stays the profile's own")

    def test_adds_at_the_same_time_keep_both(self):
        import threading
        errors = []

        def add(name):
            try:
                with accounts.as_account(self.bea):
                    cli_sign_ins.add("claude", name)
            except Exception as error:  # noqa: BLE001
                errors.append(error)
        threads = [threading.Thread(target=add, args=(f"N{i}",)) for i in range(6)]
        [t.start() for t in threads]
        [t.join() for t in threads]
        self.assertEqual(errors, [])
        with accounts.as_account(self.bea):
            self.assertEqual(len(cli_sign_ins.list_sign_ins("claude")), 7)
            self.assertEqual(len([e for e in model_endpoints.list_endpoints() if e.get("cli_sign_in")]), 6)

    def test_rename_default_and_menu_names(self):
        work, _ = self._two_claude(self.bea)
        with accounts.as_account(self.bea):
            cli_sign_ins.rename("claude", work["id"], "Office")
            self.assertEqual(model_endpoints.get_endpoint(work["endpoint_ids"][0])["name"], "Claude Code (Office)")
            cli_sign_ins.rename("claude", cli_sign_ins.FIRST, "Home")
            with self.assertRaises(ValueError):
                cli_sign_ins.rename("claude", work["id"], "home")
            cli_sign_ins.set_default("claude", work["id"])
            rows = cli_sign_ins.list_sign_ins("claude")
            self.assertEqual((rows[0]["name"], rows[0]["default"]), ("Office", True), "the default is listed first")
            self.assertEqual(sum(r["default"] for r in rows), 1, "one default per profile")
            with self.assertRaises(KeyError):
                cli_sign_ins.set_default("claude", "0123456789")

    # -- every turn and every reader uses the chosen sign-in's folder --------------------------------------

    def test_each_turn_runs_in_its_sign_ins_folder_even_at_the_same_time(self):
        from services import chat_service, chat_summary
        work, personal = self._two_claude(self.bea)
        with accounts.as_account(self.bea):
            codex = cli_sign_ins.add("codex", "Work")
        captured = []

        class FakeClient:
            def __init__(self, options):
                self.env = options.env

            async def connect(self):
                await asyncio.sleep(0.02)  # both turns are open at once
                captured.append(self.env["CLAUDE_CONFIG_DIR"])
                raise RuntimeError("stop here")

            async def disconnect(self):
                pass

        async def fake_exec(*args, env=None, **kwargs):
            captured.append(env["CODEX_HOME"])
            raise RuntimeError("stop here")

        async def both(endpoints):
            return await asyncio.gather(*(chat_summary._model_summary(e, None, "hi") for e in endpoints),
                                        return_exceptions=True)

        with accounts.as_account(self.bea):
            endpoints = [model_endpoints.get_endpoint(r["endpoint_ids"][0]) for r in (work, personal, codex)]
            first = model_endpoints.get_endpoint(cli_sign_ins.list_sign_ins("claude")[0]["endpoint_ids"][0])
            brain = chat_service._build_brain(endpoints[0], session_id=None)
            self.assertEqual(brain.cli_account, cli_env.SignInHome(self.bea, "claude", work["id"]))
            from core import claude_cli
            with patch.object(claude_cli, "preferred_cli_path", return_value=None):
                env = brain._options().env
            self.assertEqual(Path(env["CLAUDE_CONFIG_DIR"]), Path(cli_sign_ins.folder_of("claude", work["id"])))
            self.assertEqual(chat_service._build_brain(endpoints[2], session_id=None).cli_account.sign_in, codex["id"])
            self.assertIsNone(chat_service._build_brain(first, session_id=None).cli_account, "the first: unchanged")
            with patch.object(chat_summary, "ClaudeSDKClient", FakeClient), \
                 patch("core.codex_cli.find_codex", return_value="codex"), \
                 patch.object(chat_summary.asyncio, "create_subprocess_exec", fake_exec):
                asyncio.run(both(endpoints))
        with accounts.as_account(self.bea):
            expected = {cli_sign_ins.folder_of("claude", work["id"]), cli_sign_ins.folder_of("claude", personal["id"]),
                        cli_sign_ins.folder_of("codex", codex["id"])}
        self.assertEqual(set(captured), expected, "three turns, three folders, none shared")

    def test_connectors_login_and_models_read_the_chosen_sign_ins_folder(self):
        from core import model_discovery
        work, personal = self._two_claude(self.bea)
        with accounts.as_account(self.bea):
            for row, token, email in ((work, "work-token", "me@work.example"), (personal, "home-token", "me@home.example")):
                folder = Path(cli_sign_ins.folder_of("claude", row["id"]))
                (folder / ".credentials.json").write_text(json.dumps({"claudeAiOauth": {
                    "accessToken": token, "refreshToken": "r", "expiresAt": _now_ms() + 3_600_000,
                    "subscriptionType": "max"}}), encoding="utf-8")
                (folder / ".claude.json").write_text(json.dumps({"oauthAccount": {"emailAddress": email}}), encoding="utf-8")
            with patch("platform.system", return_value="Linux"):
                ep = self._endpoint(self.bea, work)
                who = cli_env.account_for_endpoint(ep)
                self.assertEqual(Path(cli_env.claude_json(who)), Path(cli_sign_ins.folder_of("claude", work["id"])) / ".claude.json",
                                 "Claude Code's MCP and connector settings file is the sign-in's own")
                self.assertEqual(model_discovery._claude_cli_token(who), "work-token")
                self.assertEqual(model_discovery._claude_cli_token(cli_env.account_for_endpoint(self._endpoint(self.bea, personal))),
                                 "home-token")
                self.assertIsNone(model_discovery._claude_cli_token(), "the first sign-in is not signed in")
                details = cli_sign_ins.details("claude", work["id"])
            self.assertEqual(details, {"signed_in": True, "email": "me@work.example", "plan": "Max", "organization": None})
            self.assertNotIn("work-token", json.dumps(details))

    def test_codex_details_come_from_its_id_token_never_returned(self):
        with accounts.as_account(self.bea):
            row = cli_sign_ins.add("codex", "Work")
            folder = Path(cli_sign_ins.folder_of("codex", row["id"]))
            token = _id_token({"email": "me@work.example", "https://api.openai.com/auth": {"chatgpt_plan_type": "plus"}})
            (folder / "auth.json").write_text(json.dumps({"tokens": {"id_token": token, "access_token": "secret-a"}}), encoding="utf-8")
            details = cli_sign_ins.details("codex", row["id"])
            self.assertEqual((details["signed_in"], details["email"], details["plan"]), (True, "me@work.example", "Plus"))
            self.assertNotIn("secret-a", json.dumps(details))
            (folder / "auth.json").write_text("{not json", encoding="utf-8")
            self.assertFalse(cli_sign_ins.details("codex", row["id"])["signed_in"])

    def test_usage_lists_each_signed_in_account_with_the_default_first(self):
        percent = {"work-token": 70, "home-token": 10}

        class FakeResponse:
            def __init__(self, token):
                self.status_code, self.token = 200, token

            def raise_for_status(self):
                pass

            def json(self):
                return {"five_hour": {"utilization": percent[self.token], "resets_at": None}}

        class FakeClient:
            def __init__(self, *a, **k):
                pass

            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False

            def get(self, url, headers):
                return FakeResponse(headers["Authorization"].split()[1])

        with accounts.as_account(self.bea):
            personal = model_endpoints.create_endpoint("Claude Code", kind="claude_cli")
            cli_sign_ins.rename("claude", cli_sign_ins.FIRST, "Personal")
            work = cli_sign_ins.add("claude", "Work")
            cli_sign_ins.add("claude", "Signed out")
            for sign_in, token in ((cli_sign_ins.FIRST, "home-token"), (work["id"], "work-token")):
                (Path(cli_sign_ins.folder_of("claude", sign_in)) / ".credentials.json").write_text(json.dumps(
                    {"claudeAiOauth": {"accessToken": token, "expiresAt": _now_ms() + 3_600_000}}), encoding="utf-8")
            Path(cli_env.claude_json(cli_sign_ins.who("claude", work["id"]))).write_text(json.dumps(
                {"oauthAccount": {"emailAddress": "me@work.example"}}), encoding="utf-8")

            personal_account = {"sign_in": "first", "name": "Personal", "email": None, "default": True}
            work_account = {"sign_in": work["id"], "name": "Work", "email": "me@work.example", "default": False}
            with patch.object(quota_usage.httpx, "Client", FakeClient):
                overlay = quota_usage.get_usage_overlay()
                self.assertEqual([p["account"] for p in overlay["providers"]], [personal_account, work_account])
                self.assertEqual([p["windows"][0]["used_percent"] for p in overlay["providers"]], [10, 70])
                by_endpoint = {m["id"]: m for m in overlay["models"]}
                for endpoint_id, reading in zip((personal["id"], work["endpoint_ids"][0]), overlay["providers"]):
                    self.assertEqual(by_endpoint[endpoint_id]["account"], reading["account"])
                    self.assertEqual(by_endpoint[endpoint_id]["quota"]["windows"], reading["windows"])
                self.assertNotIn("-token", json.dumps(overlay))
                cli_sign_ins.set_default("claude", work["id"])
                providers = quota_usage.get_usage_overlay()["providers"]
                self.assertEqual([p["account"] for p in providers],
                                 [{**work_account, "default": True}, {**personal_account, "default": False}])

        with accounts.as_account(self.cal):
            model_endpoints.create_endpoint("Claude Code", kind="claude_cli")
            with patch.object(quota_usage.httpx, "Client", FakeClient):
                other = quota_usage.get_usage_overlay()
            self.assertEqual([p["account"] for p in other["providers"]],
                             [{"sign_in": "first", "name": "First sign-in", "email": None, "default": True}])
            self.assertEqual(other["providers"][0]["windows"], [])

    def test_davids_real_shape_lists_both_claude_sign_ins(self):
        """The shape of David's own profile (2026-12-04): the first Claude sign-in is named "Personal" (first_names), one
        added sign-in "Work" (sign_ins), the default is the first (nothing stored), and there is a first claude_cli
        connection plus the sign-in's own. Both must be in `providers` (Home and the notch read them), the first
        flagged default, and each model carries its own account."""
        percent = {"personal-token": 34, "work-token": 72}

        class FakeResponse:
            status_code = 200

            def __init__(self, token):
                self.token = token

            def raise_for_status(self):
                pass

            def json(self):
                return {"five_hour": {"utilization": percent[self.token], "resets_at": None},
                        "seven_day": {"utilization": percent[self.token] + 20, "resets_at": None}}

        class FakeClient:
            def __init__(self, *a, **k):
                pass

            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False

            def get(self, url, headers):
                return FakeResponse(headers["Authorization"].split()[1])

        with accounts.as_account(self.first):
            fed_id = "fe0d57ac01"
            # Written the way the app keeps it, not through add(): first_names.claude and one sign-in, no "default".
            (Path(accounts.account_dir()) / cli_sign_ins.FILE).write_text(json.dumps({
                "first_names": {"claude": "Personal"},
                "sign_ins": [{"id": fed_id, "kind": "claude", "name": "Work", "created_at": 1.0}]}), encoding="utf-8")
            first_endpoint = model_endpoints.create_endpoint("Claude Code", kind="claude_cli")
            fed_endpoint = model_endpoints.create_endpoint("Claude Code (Work)", kind="claude_cli", cli_sign_in=fed_id)
            for sign_in in (cli_sign_ins.FIRST, fed_id):
                os.makedirs(cli_sign_ins.folder_of("claude", sign_in), exist_ok=True)
            for sign_in, token in ((cli_sign_ins.FIRST, "personal-token"), (fed_id, "work-token")):
                (Path(cli_sign_ins.folder_of("claude", sign_in)) / ".credentials.json").write_text(json.dumps(
                    {"claudeAiOauth": {"accessToken": token, "expiresAt": _now_ms() + 3_600_000}}), encoding="utf-8")
            self.assertEqual([(r["id"], r["name"], r["default"]) for r in cli_sign_ins.list_sign_ins("claude")],
                             [("first", "Personal", True), (fed_id, "Work", False)])
            with patch.object(quota_usage.httpx, "Client", FakeClient):
                overlay = quota_usage.get_usage_overlay()
                quota_usage._bot_plan_cache.clear()
                plan = quota_usage.get_bot_plan()
            self.assertEqual([(p["provider"], p["account"]["name"], p["account"]["default"]) for p in overlay["providers"]],
                             [("claude", "Personal", True), ("claude", "Work", False)])
            self.assertEqual([p["windows"][0]["used_percent"] for p in overlay["providers"]], [34, 72])
            self.assertEqual([p["status"] for p in overlay["providers"]], ["ok", "ok"])
            by_id = {m["id"]: m for m in overlay["models"]}
            self.assertEqual(by_id[first_endpoint["id"]]["account"]["name"], "Personal")
            self.assertEqual(by_id[fed_endpoint["id"]]["account"]["name"], "Work")
            self.assertEqual(by_id[fed_endpoint["id"]]["quota"]["windows"][0]["used_percent"], 72)
            # The Bots plan (the Home card and the iOS panel read it) lists both too.
            self.assertEqual([p["account"]["name"] for p in plan["providers"] if p["provider"] == "claude"], ["Personal", "Work"])
            self.assertNotIn("-token", json.dumps(overlay))

    def test_signing_out_runs_the_cli_in_that_folder_only(self):
        work, personal = self._two_claude(self.bea)
        fake = Path(_DATA.name, "fake_claude_logout.py")
        fake.write_text(textwrap.dedent("""
            import os, pathlib, sys
            home = pathlib.Path(os.environ["CLAUDE_CONFIG_DIR"])
            (home / ".credentials.json").unlink(missing_ok=True)
            (home / "logout-args.txt").write_text(" ".join(sys.argv[1:]))
        """), encoding="utf-8")
        with accounts.as_account(self.bea):
            folders = {r["id"]: Path(cli_sign_ins.folder_of("claude", r["id"])) for r in (work, personal)}
            for folder in folders.values():
                (folder / ".credentials.json").write_text(json.dumps({"claudeAiOauth": {
                    "accessToken": "t", "refreshToken": "r", "expiresAt": _now_ms() + 3_600_000}}), encoding="utf-8")
            with patch.object(cli_sign_ins, "_logout_command", return_value=[sys.executable, str(fake), "auth", "logout"]), \
                 patch("platform.system", return_value="Linux"):
                result = cli_sign_ins.sign_out("claude", work["id"])
                self.assertTrue(result["ok"])
                self.assertFalse(result["signed_in"])
                self.assertTrue(cli_sign_ins.details("claude", personal["id"])["signed_in"], "the other sign-in stays")
            self.assertEqual((folders[work["id"]] / "logout-args.txt").read_text(), "auth logout")
            self.assertFalse((folders[personal["id"]] / "logout-args.txt").exists())

    def test_remove_forgets_the_sign_in_its_connection_and_its_folder(self):
        work, personal = self._two_claude(self.bea)
        with accounts.as_account(self.bea):
            folder = Path(cli_sign_ins.folder_of("claude", work["id"]))
            (folder / ".credentials.json").write_text("{}", encoding="utf-8")
            cli_sign_ins.set_default("claude", work["id"])
            result = cli_sign_ins.remove("claude", work["id"])
            self.assertEqual(result["removed_connections"], work["endpoint_ids"])
            self.assertFalse(folder.exists())
            self.assertIsNone(model_endpoints.get_endpoint(work["endpoint_ids"][0]))
            self.assertEqual(cli_sign_ins.default_of("claude"), cli_sign_ins.FIRST, "default falls back to the first")
            self.assertTrue(Path(cli_sign_ins.folder_of("claude", personal["id"])).is_dir(), "the other stays")
            with self.assertRaises(ValueError):
                cli_sign_ins.remove("claude", cli_sign_ins.FIRST)
            with self.assertRaises(KeyError):
                cli_sign_ins.remove("claude", work["id"])
            with self.assertRaises(cli_env.SignInUnavailable):
                cli_env.sign_in_folder(self.bea, "claude", "../../x")
            # a chat still on the removed connection: refused, never another folder
            with self.assertRaises(cli_env.SignInUnavailable):
                cli_env.account_for_endpoint({"id": "gone", "kind": "claude_cli", "cli_sign_in": work["id"]})

    # -- multi-account: a sign-in is one profile's ---------------------------------------------------------

    def test_another_profile_cannot_see_use_or_remove_a_sign_in(self):
        work, _ = self._two_claude(self.bea)
        bea_endpoint = self._endpoint(self.bea, work)
        with accounts.as_account(self.bea):
            with self.assertRaises(ValueError):
                model_endpoints.set_shares(bea_endpoint["id"], [self.cal, self.first])
        # even a share written by hand does not hand the connection over
        Path(model_endpoints.shares_file()).write_text(json.dumps({f"{self.bea}:{bea_endpoint['id']}": {
            "owner": self.bea, "endpoint_id": bea_endpoint["id"], "grantees": [self.cal, self.first]}}), encoding="utf-8")
        for other in (self.cal, self.first):  # the admin included
            with accounts.as_account(other):
                self.assertEqual([r["id"] for r in cli_sign_ins.list_sign_ins("claude")], [cli_sign_ins.FIRST])
                self.assertIsNone(model_endpoints.get_endpoint(bea_endpoint["id"]))
                self.assertNotIn(bea_endpoint["id"], [e["id"] for e in model_endpoints.list_endpoints()])
                with self.assertRaises(cli_env.SignInUnavailable):
                    cli_env.account_for_endpoint(bea_endpoint)  # a record carried over by hand
                with self.assertRaises(cli_env.SignInUnavailable):
                    cli_env.account_for_endpoint({**bea_endpoint, "shared": True, "owner_account": self.bea})
                with self.assertRaises(KeyError):
                    cli_sign_ins.remove("claude", work["id"])
                with self.assertRaises(ValueError):
                    model_endpoints.create_endpoint("Mine", kind="claude_cli", cli_sign_in=work["id"])
        with accounts.as_account(self.bea):
            self.assertTrue(Path(cli_sign_ins.folder_of("claude", work["id"])).is_dir(), "bea's folder untouched")

    def test_a_bot_on_another_profiles_connection_has_no_connection(self):
        from core import task_scheduler  # noqa: F401  (bots resolve their connection in their owner's account)
        work, _ = self._two_claude(self.bea)
        with accounts.as_account(self.cal):
            self.assertIsNone(model_endpoints.get_endpoint(work["endpoint_ids"][0]))

    def test_open_sign_in_points_the_window_at_the_sign_ins_folder(self):
        from services import model_setup
        with accounts.as_account(self.bea):
            row = cli_sign_ins.add("claude", "Work")
            calls = {}
            with patch.object(model_setup, "_claude_path", return_value=("claude-fake", "separate")), \
                 patch.object(model_setup.platform, "system", return_value="Windows"), \
                 patch.object(model_setup.subprocess, "CREATE_NEW_CONSOLE", 16, create=True), \
                 patch.object(model_setup.subprocess, "Popen", lambda args, **kw: calls.update(args=args, **kw)):  # fake
                model_setup.open_sign_in("claude", row["id"])
                self.assertEqual(Path(calls["env"]["CLAUDE_CONFIG_DIR"]), Path(cli_sign_ins.folder_of("claude", row["id"])))
                model_setup.open_sign_in("claude")
                self.assertEqual(Path(calls["env"]["CLAUDE_CONFIG_DIR"]), Path(cli_env.homes()["CLAUDE_CONFIG_DIR"]))
                with self.assertRaises(KeyError):
                    model_setup.open_sign_in("claude", "0123456789")

    # -- review fix pass ----------------------------------------------------------------------------------

    def test_the_fence_holds(self):
        """M1: the home folder is a temp one, claude_json() follows CLAUDE_CONFIG_DIR, and reaching a real CLI file or
        starting a real CLI is caught."""
        self.assertEqual(Path(os.path.expanduser("~")), Path(_FAKE_USER))
        self.assertEqual(Path.home(), Path(_FAKE_USER))
        with accounts.as_account(self.first):
            self.assertEqual(cli_env.homes(), {})
            self.assertEqual(Path(cli_env.claude_json()), Path(FAKE_HOME["CLAUDE_CONFIG_DIR"]) / ".claude.json")
            self.assertEqual(Path(cli_env.claude_dir()), Path(FAKE_HOME["CLAUDE_CONFIG_DIR"]))
            self.assertEqual(Path(cli_env.codex_dir()), Path(FAKE_HOME["CODEX_HOME"]))
            cli_sign_ins.details("claude", cli_sign_ins.FIRST)
            cli_sign_ins.details("codex", cli_sign_ins.FIRST)
        self.assertEqual(self.breaches, [], "the first admin's first sign-in reads only temp folders")
        import subprocess
        for attempt in (lambda: subprocess.run(["claude", "--version"]), lambda: subprocess.Popen(["codex", "logout"]),
                        lambda: open(_REAL_HOME / ".claude.json", encoding="utf-8"),
                        lambda: (_REAL_HOME / ".codex" / "auth.json").read_text(encoding="utf-8"),
                        lambda: asyncio.run(asyncio.create_subprocess_exec("claude", "auth", "status"))):
            with self.assertRaises(FenceBreach):
                attempt()
        self.assertEqual(len(self.breaches), 5)
        self.breaches.clear()  # these five were on purpose

    def test_a_removed_sign_in_is_never_brought_back_and_its_chats_close(self):
        """S1: an open chat on a removed sign-in is closed first, and nothing recreates its folder."""
        from services import chat_service
        work, _ = self._two_claude(self.bea)
        closed = []

        class OpenBrain:
            def __init__(self, who):
                self.cli_account = who

            async def disconnect(self):
                closed.append(self.cli_account)
        with accounts.as_account(self.bea):
            ep = self._endpoint(self.bea, work)
            who = cli_env.account_for_endpoint(ep)
            folder = Path(cli_sign_ins.folder_of("claude", work["id"]))
        chat_service._brains.update({"chat-on-work": OpenBrain(who), "chat-on-first": OpenBrain(None)})
        self.addCleanup(lambda: [chat_service._brains.pop(k, None) for k in ("chat-on-work", "chat-on-first")])
        client = self._client()
        self._as(client, "bea")
        self.assertTrue(client.post(f"/api/model-sign-ins/claude/{work['id']}/remove").json()["ok"])
        self.assertEqual(closed, [who], "only the chat on the removed sign-in")
        self.assertNotIn("chat-on-work", chat_service._brains)
        self.assertIn("chat-on-first", chat_service._brains)
        self.assertFalse(folder.exists())
        for call in (lambda: cli_env.homes(who), lambda: cli_env.env_for(who), lambda: cli_env.claude_dir(who)):
            with self.assertRaises(cli_env.SignInUnavailable):
                call()
        self.assertFalse(folder.exists(), "a brain built before the Remove can't bring the folder back")

    def test_imports_and_connectors_can_read_a_chosen_sign_in(self):
        """S2: homes_for_sign_in for the Connectors page; setup import of MCP servers and skills from one sign-in."""
        from services import bot_setup_import
        from services.bot_mcp_config import McpConfigError
        work, _ = self._two_claude(self.bea)
        with accounts.as_account(self.bea):
            folder = Path(cli_sign_ins.folder_of("claude", work["id"]))
            self.assertEqual(Path(cli_sign_ins.homes_for_sign_in(work["id"])["CLAUDE_CONFIG_DIR"]), folder)
            self.assertEqual(cli_sign_ins.homes_for_sign_in(cli_sign_ins.FIRST), cli_env.homes())
            (folder / ".claude.json").write_text(json.dumps({"mcpServers": {"work-docs": {
                "type": "http", "url": "https://docs.example.com/mcp"}}}), encoding="utf-8")
            (folder / "skills" / "work-notes").mkdir(parents=True)
            (folder / "skills" / "work-notes" / "SKILL.md").write_text(
                "---\nname: work-notes\ndescription: Notes.\n---\n\nWrite notes.\n", encoding="utf-8")
            found = bot_setup_import.scan(sign_in=work["id"])
            self.assertEqual([row["name"] for row in found["mcp"]], ["work-docs"])
            self.assertEqual([row["folder"] for row in found["skills"]], ["work-notes"])
            plain = bot_setup_import.scan(include_skills=False)
            self.assertNotIn("work-docs", [row["name"] for row in plain["mcp"]], "the usual import is the first sign-in's")
        with accounts.as_account(self.cal):
            with self.assertRaises(KeyError):
                cli_sign_ins.homes_for_sign_in(work["id"])
            with self.assertRaises(McpConfigError) as refused:
                bot_setup_import.scan(sign_in=work["id"])
            self.assertEqual(refused.exception.status, 404)

    def test_codex_models_are_read_from_each_sign_ins_own_cache(self):
        """S3: a pinned Codex connection's models and efforts come from its own folder's cache and live list."""
        from core import model_catalog
        model_catalog._codex_live.clear()
        self.addCleanup(model_catalog._codex_live.clear)

        def cache(folder, slug, effort):
            Path(folder).mkdir(parents=True, exist_ok=True)
            (Path(folder) / "models_cache.json").write_text(json.dumps({"models": [{"slug": slug, "display_name": slug,
                "supported_reasoning_levels": [{"effort": effort}], "context_window": 1000}]}), encoding="utf-8")
        with accounts.as_account(self.bea):
            row = cli_sign_ins.add("codex", "Work")
            who = cli_sign_ins.who("codex", row["id"])
            cache(cli_env.codex_dir(), "first-model", "low")
            cache(cli_env.codex_dir(who), "work-model", "xhigh")
            self.assertEqual([m["id"] for m in model_catalog.list_models("codex_cli")], ["first-model"])
            self.assertEqual([m["id"] for m in model_catalog.list_models("codex_cli", who)], ["work-model"])
            self.assertTrue(model_catalog.validate_effort("codex_cli", "work-model", "xhigh", who))
            self.assertFalse(model_catalog.validate_effort("codex_cli", "work-model", "xhigh"))
            live = [{"id": "work-live", "supported_efforts": [], "context_window": None}]
            model_catalog.remember_codex_live(live, 300, who)
            self.assertEqual(model_catalog.list_models("codex_cli", who), live)
            self.assertEqual([m["id"] for m in model_catalog.list_models("codex_cli")], ["first-model"],
                             "one sign-in's live list is never another's")

    def test_switching_codex_sign_in_starts_a_new_thread(self):
        """N1: a Codex thread is never resumed under another sign-in. Each sign-in is its own connection, and a chat
        moved to another connection forgets its thread, so the next turn starts a new one in the new folder."""
        from core.session_manager import session_manager
        from services import chat_service
        with accounts.as_account(self.bea):
            work, personal = cli_sign_ins.add("codex", "Work"), cli_sign_ins.add("codex", "Personal")
            work_ep, personal_ep = (model_endpoints.get_endpoint(r["endpoint_ids"][0]) for r in (work, personal))
            session = session_manager.create_session("Codex chat", owner_user="bea")
            self.addCleanup(lambda: session_manager.delete_session(session["id"]) if hasattr(session_manager, "delete_session") else None)
            session_manager.set_model_endpoint(session["id"], work_ep["id"])
            session_manager.set_codex_thread_id(session["id"], "thread-made-under-work")
            brain = chat_service._build_brain(work_ep, session_id=session["id"])
            self.assertEqual(brain.thread_id, "thread-made-under-work", "the same sign-in resumes its own thread")
            self.assertEqual(brain.cli_account.sign_in, work["id"])
            session_manager.set_model_endpoint(session["id"], work_ep["id"])
            self.assertEqual(session_manager.get_session(session["id"])["codex_thread_id"], "thread-made-under-work",
                             "choosing the same sign-in again keeps it")
            session_manager.set_model_endpoint(session["id"], personal_ep["id"])
            self.assertIsNone(session_manager.get_session(session["id"])["codex_thread_id"])
            brain = chat_service._build_brain(personal_ep, session_id=session["id"])
            self.assertIsNone(brain.thread_id, "a new thread under Personal")
            self.assertEqual(Path(cli_env.codex_dir(brain.cli_account)), Path(cli_sign_ins.folder_of("codex", personal["id"])))

    def test_remove_signs_the_sign_in_out_first(self):
        """N4: Remove runs the CLI's own logout in that sign-in's folder (a fake CLI here), then deletes the folder."""
        work, personal = self._two_claude(self.bea)
        marker = Path(_DATA.name, "logout-marker.txt")
        marker.unlink(missing_ok=True)
        fake = Path(_DATA.name, "fake_claude_logout_marker.py")
        fake.write_text(textwrap.dedent("""
            import os, pathlib
            home = pathlib.Path(os.environ["CLAUDE_CONFIG_DIR"])
            pathlib.Path(os.environ["KAIROS_TEST_LOGOUT_MARKER"]).write_text(str(home))
            (home / ".credentials.json").unlink(missing_ok=True)
        """), encoding="utf-8")
        with accounts.as_account(self.bea):
            folders = {r["id"]: Path(cli_sign_ins.folder_of("claude", r["id"])) for r in (work, personal)}
            for folder in folders.values():
                (folder / ".credentials.json").write_text(json.dumps({"claudeAiOauth": {
                    "accessToken": "t", "refreshToken": "r", "expiresAt": _now_ms() + 3_600_000}}), encoding="utf-8")
            with patch.object(cli_sign_ins, "_logout_command", return_value=[sys.executable, str(fake)]), \
                 patch.dict(os.environ, {"KAIROS_TEST_LOGOUT_MARKER": str(marker)}), patch("platform.system", return_value="Linux"):
                result = cli_sign_ins.remove("claude", work["id"])
                self.assertTrue(result["signed_out"])
                self.assertEqual(Path(marker.read_text()), folders[work["id"]], "logged out in that folder only")
                self.assertFalse(folders[work["id"]].exists(), "then its folder is gone")
                self.assertTrue(cli_sign_ins.details("claude", personal["id"])["signed_in"], "the other stays signed in")
                marker.unlink()
                # not signed in: nothing to log out of, nothing run
                (folders[personal["id"]] / ".credentials.json").unlink()
                self.assertIsNone(cli_sign_ins.remove("claude", personal["id"])["signed_out"])
                self.assertFalse(marker.exists())
            # no CLI on this computer: the Remove still goes through
            third = cli_sign_ins.add("claude", "Third")
            (Path(cli_sign_ins.folder_of("claude", third["id"])) / ".credentials.json").write_text(json.dumps(
                {"claudeAiOauth": {"refreshToken": "r"}}), encoding="utf-8")
            with patch.object(cli_sign_ins, "_logout_command", return_value=[]):
                self.assertTrue(cli_sign_ins.remove("claude", third["id"])["ok"])

    def test_a_paired_phone_cannot_add_a_sign_in(self):
        """N3: adding is desktop-only like sign in, sign out and remove; listing still works from a phone."""
        from routes import model_sign_in_routes
        client = self._client()
        self._as(client, "bea")
        with patch.object(model_sign_in_routes, "phone_device", return_value={"id": "d_" + "0" * 24, "account": self.bea}):
            refused = client.post("/api/model-sign-ins", json={"kind": "claude", "name": "Work"})
            self.assertEqual(refused.status_code, 403)
            self.assertEqual(client.get("/api/model-sign-ins").status_code, 200)
        with accounts.as_account(self.bea):
            self.assertEqual([r["id"] for r in cli_sign_ins.list_sign_ins("claude")], [cli_sign_ins.FIRST], "nothing was added")
        self.assertEqual(client.post("/api/model-sign-ins", json={"kind": "claude", "name": "Work"}).status_code, 200)

    # -- the routes ---------------------------------------------------------------------------------------

    def _client(self):
        from routes import model_sign_in_routes
        app = FastAPI()
        app.include_router(model_sign_in_routes.router)
        app.add_middleware(middleware.AccountContextMiddleware)
        patcher = patch.object(middleware, "auth_enabled", return_value=True)
        patcher.start()
        self.addCleanup(patcher.stop)
        return TestClient(app)

    def _as(self, client, name):
        client.cookies.clear()
        client.cookies.set(SESSION_COOKIE_NAME, auth_manager.create_session(name))

    def test_routes_are_the_callers_own(self):
        client = self._client()
        self._as(client, "bea")
        added = client.post("/api/model-sign-ins", json={"kind": "claude", "name": "Work"})
        self.assertEqual(added.status_code, 200, added.text)
        work = added.json()
        self.assertFalse(work["signed_in"])
        self.assertEqual(client.post("/api/model-sign-ins", json={"kind": "claude", "name": "Work"}).status_code, 400)
        self.assertEqual(client.post("/api/model-sign-ins", json={"kind": "claude", "name": "x", "home": "C:/"}).status_code, 422)
        changed = client.patch(f"/api/model-sign-ins/claude/{work['id']}", json={"name": "Office", "default": True})
        self.assertEqual((changed.json()["name"], changed.json()["default"]), ("Office", True))
        rows = client.get("/api/model-sign-ins").json()["sign_ins"]
        self.assertEqual([r["name"] for r in rows if r["kind"] == "claude"], ["Office", "First sign-in"])
        self.assertEqual(client.post(f"/api/model-sign-ins/claude/{'..%2F..'}/remove").status_code, 404)
        for name in ("cal", "david-darr"):
            self._as(client, name)
            self.assertNotIn(work["id"], json.dumps(client.get("/api/model-sign-ins").json()))
            self.assertEqual(client.post(f"/api/model-sign-ins/claude/{work['id']}/remove").status_code, 404)
            self.assertEqual(client.patch(f"/api/model-sign-ins/claude/{work['id']}", json={"default": True}).status_code, 404)
            self.assertEqual(client.get(f"/api/model-sign-ins/claude/{work['id']}/usage").status_code, 404)
        self._as(client, "bea")
        from services import model_setup
        opened = []
        with patch.object(model_setup, "open_sign_in", lambda kind, sign_in=None: opened.append((kind, sign_in)) or {"ok": True}):
            with patch.object(accounts, "has_machine_access", return_value=False):
                self.assertEqual(client.post(f"/api/model-sign-ins/claude/{work['id']}/sign-in").status_code, 403,
                                 "opening a sign-in window needs machine access")
                self.assertEqual(client.post(f"/api/model-sign-ins/claude/{work['id']}/sign-out").status_code, 403)
            with patch.object(accounts, "has_machine_access", return_value=True):
                self.assertEqual(client.post(f"/api/model-sign-ins/claude/{work['id']}/sign-in").status_code, 200)
                self.assertEqual(client.post("/api/model-sign-ins/claude/first/sign-in").status_code, 200)
        self.assertEqual(opened, [("claude", work["id"]), ("claude", None)])
        self.assertEqual(client.post("/api/model-sign-ins/claude/first/remove").status_code, 400)
        self.assertTrue(client.post(f"/api/model-sign-ins/claude/{work['id']}/remove").json()["ok"])

    def test_a_paired_phone_cannot_sign_in_out_or_remove(self):
        from core import phone_devices
        for path in ("/api/model-sign-ins/claude/0123456789/sign-in", "/api/model-sign-ins/codex/first/sign-out",
                     "/api/model-sign-ins/claude/0123456789/remove"):
            self.assertFalse(phone_devices.phone_may_open(path) if hasattr(phone_devices, "phone_may_open")
                             else not any(rule.fullmatch(path) for rule in phone_devices.DESKTOP_ONLY), path)
        self.assertFalse(any(rule.fullmatch("/api/model-sign-ins") for rule in phone_devices.DESKTOP_ONLY))

    def test_choices_name_the_sign_in_only_when_there_is_more_than_one(self):
        from routes import model_routes
        with accounts.as_account(self.bea):
            model_endpoints.create_endpoint("Claude Code", kind="claude_cli")
            self.assertEqual({c["sign_in"] for c in asyncio.run(model_routes.model_choices("bea"))}, {None})
            cli_sign_ins.add("claude", "Work")
            choices = asyncio.run(model_routes.model_choices("bea"))
            self.assertEqual(sorted(c["sign_in"] for c in choices), ["First sign-in", "Work"])


if __name__ == "__main__":
    unittest.main()
