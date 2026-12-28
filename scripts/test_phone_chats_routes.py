"""The routes the redesigned iPhone Chats screens read (routes/phone_chats_routes.py, specs/phone-api.md "Phone Chats"):
each one off (404) until its host feature is on, classed for the public address, the account's own, and shaped as the
phone expects. Also step times on live and saved tool steps, and Home's words matching the desktop's list.

Runs the real app against a throwaway data folder, with two accounts and a paired phone. The website preview is a
local stand-in server on 127.0.0.1; no model, provider or other network is used.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_phone_chats_routes.py
"""
import ast
import contextlib
import json
import logging
import os
import re
import sys
import tempfile
import threading
import time
import unittest
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.tab_test_support import TemporaryDirectory

_DATA = TemporaryDirectory(prefix="kairos-phone-chats-", dir=tempfile.gettempdir())
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(_DATA.name) / "vault")
os.environ["AUTH_ENABLED"] = "true"
(Path(_DATA.name) / "vault").mkdir(parents=True, exist_ok=True)

import anyio.from_thread  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import app as kairos  # noqa: E402
from core import home_words, phone_devices, route_access, runs, work_steps  # noqa: E402
from core import settings as settings_store  # noqa: E402
from core.auth import auth_manager  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes import auth_routes, phone_chats_routes  # noqa: E402
from services import chat_service  # noqa: E402
from core import host_features  # noqa: E402
from feature_isolation import start_off  # noqa: E402

PASSWORDS = {"ana": "ana-password-1", "ben": "ben-password-2"}
_LOOP = contextlib.ExitStack()
_PORTAL = None
BROWSERS, PHONES = {}, {}
ALL = ("phone_chats_reads", "phone_website_preview", "phone_connector_reconnect", "step_times", "phone_chat_files", "phone_workspace_read")
# What a new Kairos has, kept before each check here switches on only its own (ShippedDefaults reads it).
SHIPPED = {name: host_features.FEATURES[name] for name in ALL}
start_off(*ALL)


class Client(TestClient):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.portal = _PORTAL


def browser(name) -> Client:
    client = Client(kairos.app)
    r = client.post("/api/auth/login", json={"username": name, "password": PASSWORDS[name]})
    assert r.status_code == 200, r.text
    return client


def pair(name) -> Client:
    proof = BROWSERS[name].post("/api/auth/reauth", json={"password": PASSWORDS[name]}).json()["proof"]
    started = BROWSERS[name].post("/api/phone/pair/start", headers={"X-Kairos-Reauth": proof})
    assert started.status_code == 200, started.text
    claimed = Client(kairos.app).post("/api/phone/pair/claim", json={"code": started.json()["code"], "device_name": "iPhone"})
    assert claimed.status_code == 200, claimed.text
    return Client(kairos.app, headers={"Authorization": f"Bearer {claimed.json()['token']}"})


def features(*names):
    settings_store.update_settings(host_features={name: True for name in names})


def setUpModule():
    global _PORTAL
    _PORTAL = _LOOP.enter_context(anyio.from_thread.start_blocking_portal())
    auth_manager._users = {"users": {}}
    auth_manager._sessions = {}
    setup = Client(kairos.app)
    assert setup.post("/api/auth/setup", json={"username": "ana", "password": PASSWORDS["ana"]}).status_code == 200
    assert setup.post("/api/auth/users", json={"username": "ben", "password": PASSWORDS["ben"]}).status_code == 200
    BROWSERS["ana"], BROWSERS["ben"] = browser("ana"), browser("ben")
    for limits in (phone_devices._codes, phone_devices._claim_tries, auth_routes._reauth_by_address,
                   auth_routes._reauth_by_username):
        limits.clear()
    PHONES["ana"] = pair("ana")
    PHONES["ben"] = pair("ben")


def tearDownModule():
    settings_store.update_settings(host_features={})
    _LOOP.close()
    from core import session_manager_store
    session_manager_store.close()
    for logger in [logging.getLogger()] + [logging.getLogger(n) for n in logging.root.manager.loggerDict]:
        for handler in list(getattr(logger, "handlers", [])):
            if isinstance(handler, logging.FileHandler):
                handler.close()
                logger.removeHandler(handler)


class Base(unittest.TestCase):
    def setUp(self):
        features(*ALL)
        self.addCleanup(features)

    def chat(self, owner="ana", title="Garden site", messages=0, **kwargs):
        session = session_manager.create_session(title, owner_user=owner, **kwargs)
        for n in range(messages):
            session_manager.append_message(session["id"], "user" if n % 2 == 0 else "assistant", "x" * 1000)
        return session["id"]


# -- access ---------------------------------------------------------------------------------------------------------

ROUTES = [("GET", "/api/sessions/{id}/workspace/summary"), ("GET", "/api/sessions/{id}/workspace/website"),
          ("GET", "/api/sessions/{id}/workspace/website/preview/index.html"),
          ("GET", "/api/sessions/{id}/workspace/phone/file"),
          ("GET", "/api/sessions/{id}/context/compact-estimate"), ("GET", "/api/sessions/{id}/limit"),
          ("GET", "/api/sessions/{id}/phone/library"), ("GET", "/api/chat/suggestions"), ("GET", "/api/home/words"), ("POST", "/api/mcp-connectors/{id}/reconnect")]


class Access(Base):
    def test_every_new_route_is_an_account_route_and_the_desktop_ones_stay_desktop_only(self):
        for method, path in ROUTES:
            self.assertEqual(route_access.classify(path.replace("{id}", "abc"), method), route_access.REMOTE_ACCOUNT, path)
            self.assertTrue(phone_devices.device_may_open(path.replace("{id}", "abc"), method), path)
        for method, path in [("GET", "/api/sessions/abc/workspace/roots"), ("POST", "/api/sessions/abc/workspace/app/start"),
                             ("POST", "/api/sessions/abc/workspace/app/stop"), ("POST", "/api/mcp-connectors/custom"),
                             ("POST", "/api/mcp-connectors/abc/accounts"), ("PUT", "/api/mcp-connectors/abc/tools"),
                             ("POST", "/api/mcp-connectors/abc/refresh"), ("POST", "/api/mcp-connectors/abc/reconnect/x")]:
            self.assertEqual(route_access.classify(path, method), route_access.DESKTOP_ONLY, path)

    def test_a_phone_token_cannot_change_a_chats_repository_or_files(self):
        """The admin's own phone, on the admin's own chat: refused before the route runs, so nothing is written."""
        sid = self.chat()
        base = f"/api/sessions/{sid}/workspace"
        with patch.dict(host_features.FEATURES, {"workspace_repo_actions": True, "workspace_desktop_app": True,
                                                 "workspace_reconnect": True}), \
                patch("services.workspace_repo._git", side_effect=AssertionError("git ran")):
            for method, path, body in (("POST", "/open", {"path": _DATA.name}), ("DELETE", "/open?root=folder", None),
                                       ("POST", "/reconnect", {"path": _DATA.name}),
                                       ("PUT", "/file", {"path": "a.txt", "text": "x", "base": "b"}),
                                       ("POST", "/file", {"path": ".git/hooks/pre-commit", "text": "x"}),
                                       ("GET", "/repo", None), ("GET", "/repo/diff?path=a.txt", None),
                                       ("POST", "/repo/commit", {"message": "x"}), ("POST", "/repo/discard", {"path": "a.txt"}),
                                       ("POST", "/repo/discard-all", {"confirm": True}), ("POST", "/app/show-window", None)):
                r = PHONES["ana"].request(method, base + path, json=body)
                self.assertEqual((r.status_code, r.json().get("detail")), (403, phone_devices.DESKTOP_ONLY_MESSAGE), (method, path, r.text))

    def test_each_route_is_404_while_its_feature_is_off(self):
        sid = self.chat()
        features()
        for method, path in ROUTES:
            r = PHONES["ana"].request(method, path.replace("{id}", sid))
            self.assertEqual(r.status_code, 404, (path, r.text))
            self.assertEqual(r.headers.get("cache-control"), "no-store", path)

    def test_another_accounts_chat_is_not_found(self):
        sid = self.chat(owner="ana", messages=2)
        for path in ("/api/sessions/{id}/workspace/summary", "/api/sessions/{id}/context/compact-estimate",
                     "/api/sessions/{id}/limit"):
            self.assertEqual(PHONES["ben"].get(path.replace("{id}", sid)).status_code, 404, path)

    def test_a_new_kairos_answers_every_one_of_them(self):
        self.assertEqual(SHIPPED, dict.fromkeys(ALL, True))
        sid = self.chat()
        features()
        self.addCleanup(features)
        with patch.dict(host_features.FEATURES, SHIPPED):
            for method, path in ROUTES:
                r = PHONES["ana"].request(method, path.replace("{id}", sid))
                self.assertNotIn("Not available on this Kairos.", r.text, path)
            # Still the account's own: no chat of another account, and no preview for a chat with no website.
            self.assertEqual(PHONES["ben"].get(f"/api/sessions/{sid}/workspace/summary").status_code, 404)
            self.assertIn(PHONES["ana"].get(f"/api/sessions/{sid}/workspace/website/preview/").status_code, (400, 409))


# -- 1. workspace header --------------------------------------------------------------------------------------------

class WorkspaceHeader(Base):
    def test_the_header_names_the_folder_and_never_its_path(self):
        folder = Path(_DATA.name) / "projects" / "garden-site"
        folder.mkdir(parents=True, exist_ok=True)
        sid = self.chat(initial_workspace=str(folder), allow_workspace=True)
        r = PHONES["ana"].get(f"/api/sessions/{sid}/workspace/summary")
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual(body["folder"], "garden-site")
        self.assertEqual(body["files_changed"], 0)
        self.assertNotIn(str(folder.parent), r.text)
        self.assertNotIn(_DATA.name.replace("\\", "\\\\"), r.text)
        self.assertEqual(set(body), {"folder", "kind", "branch", "files_changed", "folders"})

    def test_a_chat_with_no_folder_answers_the_vault(self):
        sid = self.chat()
        body = PHONES["ana"].get(f"/api/sessions/{sid}/workspace/summary").json()
        self.assertEqual((body["folder"], body["kind"]), ("Vault", "vault"))


# -- 2. website --------------------------------------------------------------------------------------------------------

class Site(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/old":
            self.send_response(302)
            self.send_header("Location", f"http://127.0.0.1:{self.server.server_port}/new?x=1")
            self.end_headers()
            return
        body = f"<h1>garden</h1><p>{self.path}</p>".encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("Set-Cookie", "site=1")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


class Website(Base):
    def setUp(self):
        super().setUp()
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Site)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.sid = self.chat()
        status = dict(session_id=self.sid, running=True, ready=True, port=self.server.server_port,
                      ports=[self.server.server_port], url=f"http://127.0.0.1:{self.server.server_port}/",
                      exit_code=None, started_at=1766100000.0, command="npm run dev", auto_reload=False)
        swap = patch("services.forge_apps.forge_apps.status", return_value=status)
        swap.start()
        self.addCleanup(swap.stop)

    def test_status_has_the_preview_path_and_not_the_computers_address(self):
        r = PHONES["ana"].get(f"/api/sessions/{self.sid}/workspace/website")
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual(body["preview"], f"/api/sessions/{self.sid}/workspace/website/preview/")
        self.assertTrue(body["running"] and body["ready"])
        self.assertNotIn("127.0.0.1", r.text)
        features("phone_chats_reads")
        self.assertIsNone(PHONES["ana"].get(f"/api/sessions/{self.sid}/workspace/website").json()["preview"])

    def test_a_member_is_refused_as_on_the_desktop(self):
        self.assertEqual(PHONES["ben"].get(f"/api/sessions/{self.sid}/workspace/website").status_code, 403)

    def test_the_preview_is_proxied_sandboxed_and_without_the_sites_cookies(self):
        r = PHONES["ana"].get(f"/api/sessions/{self.sid}/workspace/website/preview/about?tab=2")
        self.assertEqual(r.status_code, 200, r.text)
        self.assertIn("<p>/about?tab=2</p>", r.text)
        self.assertTrue(r.headers["content-security-policy"].startswith("sandbox"))
        self.assertNotIn("allow-same-origin", r.headers["content-security-policy"])
        self.assertNotIn("set-cookie", r.headers)
        self.assertNotIn("access-control-allow-origin", r.headers)
        self.assertEqual(r.headers["cache-control"], "no-store")

    def test_the_preview_says_when_it_was_captured(self):
        import time as _time
        before = int(_time.time())
        r = PHONES["ana"].get(f"/api/sessions/{self.sid}/workspace/website/preview/")
        after = int(_time.time())
        self.assertEqual(r.status_code, 200, r.text)
        self.assertTrue(before <= int(r.headers["x-captured-at"]) <= after, r.headers["x-captured-at"])
        again = PHONES["ana"].get(f"/api/sessions/{self.sid}/workspace/website/preview/about")
        self.assertGreaterEqual(int(again.headers["x-captured-at"]), int(r.headers["x-captured-at"]))

    def test_a_redirect_stays_inside_the_preview(self):
        r = PHONES["ana"].get(f"/api/sessions/{self.sid}/workspace/website/preview/old", follow_redirects=False)
        self.assertEqual(r.status_code, 302)
        self.assertEqual(r.headers["location"], f"/api/sessions/{self.sid}/workspace/website/preview/new?x=1")

    def test_only_a_paired_phone_opens_the_preview(self):
        r = BROWSERS["ana"].get(f"/api/sessions/{self.sid}/workspace/website/preview/")
        self.assertEqual(r.status_code, 403)

    def test_only_get_is_proxied(self):
        """Two locks: a paired phone may send nothing under a chat's workspace, and the route itself takes only GET."""
        path = f"/api/sessions/{self.sid}/workspace/website/preview/form"
        for method in ("POST", "PUT", "PATCH", "DELETE"):
            r = PHONES["ana"].request(method, path)
            self.assertEqual((r.status_code, r.json().get("detail")), (403, phone_devices.DESKTOP_ONLY_MESSAGE), method)
            self.assertEqual(BROWSERS["ana"].request(method, path).status_code, 405, method)

    def test_a_stopped_site_is_a_conflict(self):
        with patch("services.forge_apps.forge_apps.status",
                   return_value=dict(session_id=self.sid, running=False, ready=False, ports=[])):
            r = PHONES["ana"].get(f"/api/sessions/{self.sid}/workspace/website/preview/")
        self.assertEqual(r.status_code, 409)


# -- 4. workspace file and diff ---------------------------------------------------------------------------------------

class PhoneFile(Base):
    def setUp(self):
        super().setUp()
        import tempfile
        from pathlib import Path
        folder = tempfile.TemporaryDirectory(prefix="kairos-phone-file-")
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        (self.folder / "index.html").write_text("<h1>Garden</h1>\n<p>Hello</p>\n", encoding="utf-8")
        (self.folder / "logo.bin").write_bytes(b"\x00\x01\x02\xff" * 64)
        self.sid = self.chat()
        session_manager.set_workspace(self.sid, str(self.folder))
        self.url = f"/api/sessions/{self.sid}/workspace/phone/file"

    def test_a_file_reads_with_the_desktops_own_checks(self):
        r = PHONES["ana"].get(self.url, params={"path": "index.html"})
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertTrue(body["available"])
        self.assertEqual((body["name"], body["language"]), ("index.html", "html"))
        self.assertIn("<h1>Garden</h1>", body["content"])
        self.assertEqual(r.headers["cache-control"], "no-store")
        self.assertNotIn(str(self.folder), r.text, "never the computer's path")

    def test_the_diff_is_the_chats_own_change(self):
        from unittest.mock import patch as _patch
        row = {"path": "index.html", "status": "modified", "added": 1, "removed": 0, "binary": False, "too_large": False,
               "patch": "@@ -1 +1,2 @@\n <h1>Garden</h1>\n+<p>Hello</p>\n", "hunks": []}
        with _patch("services.chat_workspace.read_file", return_value={
                "path": "index.html", "name": "index.html", "size": 30, "language": "html", "root": "r1",
                "content": "<h1>Garden</h1>\n<p>Hello</p>\n", "lines": 2, "changed": "modified",
                "added_lines": [2], "removed_lines": []}), \
             _patch("services.chat_workspace.changes", return_value={"turns": [{"files": [row]}]}):
            body = PHONES["ana"].get(self.url, params={"path": "index.html"}).json()
        self.assertEqual(body["added_lines"], [2])
        self.assertEqual((body["diff"]["status"], body["diff"]["added"]), ("modified", 1))
        self.assertIn("+<p>Hello</p>", body["diff"]["patch"])

    def test_what_cannot_be_shown_says_why(self):
        binary = PHONES["ana"].get(self.url, params={"path": "logo.bin"}).json()
        self.assertEqual((binary["available"], binary["reason_code"]), (False, "binary"))
        self.assertIn("binary", binary["reason"])
        missing = PHONES["ana"].get(self.url, params={"path": "nothing.txt"}).json()
        self.assertEqual((missing["available"], missing["reason_code"]), (False, "missing"))
        escape = PHONES["ana"].get(self.url, params={"path": "../outside.txt"}).json()
        self.assertEqual((escape["available"], escape["reason_code"]), (False, "blocked"))

    def test_another_account_and_a_browser_session_rules(self):
        self.assertEqual(PHONES["ben"].get(self.url, params={"path": "index.html"}).status_code, 404, "not their chat")
        features("phone_chats_reads")
        self.assertEqual(PHONES["ana"].get(self.url, params={"path": "index.html"}).status_code, 404, "feature off")


# -- 3. reconnect -----------------------------------------------------------------------------------------------------

class Reconnect(Base):
    def test_an_oauth_account_answers_its_sign_in_link(self):
        item = {"id": "c1", "kind": "mcp_server", "auth": "oauth", "name": "Tracker", "account_label": "Work"}
        started = []

        async def start(item_id, redirect_uri):
            started.append((item_id, redirect_uri))
            return {"url": "https://sign-in.example.test/authorize?state=1"}

        with patch("services.connector_page.connector", return_value=item), \
                patch("core.mcp_oauth.start_sign_in", side_effect=start):
            r = PHONES["ana"].post("/api/mcp-connectors/c1/reconnect")
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json(), {"connector": {"id": "c1", "name": "Tracker", "account_label": "Work"},
                                    "signed_in": False, "sign_in_url": "https://sign-in.example.test/authorize?state=1"})
        self.assertEqual(started[0][0], "c1")
        self.assertTrue(started[0][1].endswith("/api/integrations/oauth/callback"), "the same link adding it makes")

    def test_a_token_connector_and_an_unknown_one_are_refused(self):
        with patch("services.connector_page.connector", return_value={"id": "c2", "auth": "bearer"}):
            self.assertEqual(PHONES["ana"].post("/api/mcp-connectors/c2/reconnect").status_code, 400)
        self.assertEqual(PHONES["ana"].post("/api/mcp-connectors/nope/reconnect").status_code, 404)

    def test_other_connector_writes_stay_closed_to_a_phone(self):
        r = PHONES["ana"].post("/api/mcp-connectors/custom", json={"name": "x", "url": "https://x.example.test"})
        self.assertEqual(r.status_code, 403)


# -- 4. suggestions ---------------------------------------------------------------------------------------------------

class Suggestions(Base):
    def test_three_from_the_persons_own_calendar_and_chats(self):
        from core import session_manager_store
        session_manager_store.delete_all_sessions()
        for title in ("Budget review", "Garden site", "Trip plan", "Old one"):
            self.chat(title=title, messages=2)
        self.chat(title="New Chat", messages=2)
        self.chat(owner="ben", title="Ben's secret", messages=2)
        soon = (datetime.now(timezone.utc) + timedelta(hours=2)).isoformat()
        events = [{"id": "e1", "title": "Design sync", "start": soon, "end": soon, "all_day": False, "source": "calendar"},
                  {"id": "e2", "title": "Holiday", "start": soon, "end": soon, "all_day": True, "source": "calendar"}]
        with patch("services.calendar_service.calendar_service.list_range", return_value=events):
            r = PHONES["ana"].get("/api/chat/suggestions")
        self.assertEqual(r.status_code, 200, r.text)
        got = r.json()["suggestions"]
        self.assertEqual(len(got), 3)
        self.assertEqual(got[0], {"kind": "calendar", "text": "Get ready for Design sync", "event_id": "e1", "at": soon})
        self.assertTrue(all(s["kind"] == "chat" and s["text"].startswith("Pick up ") for s in got[1:]))
        self.assertNotIn("Ben's secret", r.text)
        self.assertNotIn("New Chat", r.text)
        with patch("services.calendar_service.calendar_service.list_range", return_value=[]):
            ben = PHONES["ben"].get("/api/chat/suggestions")
        self.assertEqual(ben.status_code, 200, ben.text)
        self.assertFalse(any("Garden site" in s["text"] or "Budget review" in s["text"] for s in ben.json()["suggestions"]))


# -- 5. compact estimate ----------------------------------------------------------------------------------------------

class CompactEstimate(Base):
    def test_the_percent_after_compacting_is_estimated_from_what_folds(self):
        sid = self.chat(messages=12)
        with patch("routes.session_routes._display_context",
                   return_value={"used_tokens": 50_000, "capacity_tokens": 200_000}):
            r = PHONES["ana"].get(f"/api/sessions/{sid}/context/compact-estimate")
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual(body["percent_now"], 25.0)
        self.assertTrue(body["can_compact"] and body["estimated"])
        # Six messages fold (the last six stay): 6 x 1002 characters out, a 2,000-character summary in.
        self.assertEqual(body["tokens_after"], 50_000 - 6012 // 4 + 2000 // 4)
        self.assertEqual(body["percent_after"], 24.5)

    def test_nothing_to_fold_and_nothing_measured(self):
        sid = self.chat(messages=2)
        with patch("routes.session_routes._display_context",
                   return_value={"used_tokens": 1000, "capacity_tokens": 200_000}):
            body = PHONES["ana"].get(f"/api/sessions/{sid}/context/compact-estimate").json()
        self.assertFalse(body["can_compact"])
        self.assertEqual(body["percent_after"], body["percent_now"])
        self.assertEqual(PHONES["ana"].get(f"/api/sessions/{sid}/context/compact-estimate").json(), {"available": False})


# -- 7. limit card ----------------------------------------------------------------------------------------------------

class LimitCard(Base):
    def test_other_models_not_at_their_limit_and_the_reset(self):
        sid = self.chat(messages=1)
        session_manager.set_model_endpoint(sid, "e1")
        session_manager.append_message(sid, "assistant", "", status="failed", extra={"failure_kind": "rate_limited"})
        endpoints = [{"id": "e1", "name": "Claude (home)", "kind": "claude_cli", "model": "opus"},
                     {"id": "e2", "name": "Claude (blocked)", "kind": "claude_cli", "model": "opus"},
                     {"id": "e3", "name": "Claude (work)", "kind": "claude_cli", "model": "sonnet"},
                     {"id": "e4", "name": "ChatGPT", "kind": "codex_cli", "model": "gpt"}]
        reset = time.time() + 3600
        rows = [{"endpoint_id": "e1", "blocked": True, "resets_at": reset, "windows": [], "near_limit": True},
                {"endpoint_id": "e2", "blocked": True, "resets_at": reset, "windows": [], "near_limit": True},
                {"endpoint_id": "e4", "blocked": False, "resets_at": None, "windows": [], "near_limit": True}]
        with patch("services.bot_limit_resets.windows", return_value=rows), \
                patch("core.model_endpoints.list_endpoints", return_value=endpoints), \
                patch("core.model_endpoints.get_endpoint", side_effect=lambda i: next((e for e in endpoints if e["id"] == i), None)):
            r = PHONES["ana"].get(f"/api/sessions/{sid}/limit")
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertTrue(body["limited"])
        self.assertEqual(body["resets_at"], reset)
        self.assertEqual([o["endpoint_id"] for o in body["switch_to"]], ["e3", "e4"])
        self.assertTrue(body["switch_to"][0]["same_kind"])
        self.assertTrue(body["switch_to"][1]["near_limit"])


# -- 6. step times ----------------------------------------------------------------------------------------------------

class StepTimes(unittest.IsolatedAsyncioTestCase):
    async def stream(self):
        session = session_manager.create_session("Steps", owner_user="ana")
        session_manager.set_forge(session["id"], {"mode": "build", "project_id": "fixture"})
        sequence = [runs.tool_started("read", "Read", {"file_path": "a.txt"}), runs.tool_finished("read", True, "ok"),
                    runs.text("done"), runs.result(True)]

        class Brain:
            async def events(self, prompt):
                for event in sequence:
                    yield event

        context = runs.RunContext("chat", session_id=session["id"])
        tally = runs.Tally()
        runs.enter(context)
        try:
            items = [item async for item in chat_service._stream_with_permission_prompts(session["id"], Brain(), "x", tally)]
        finally:
            runs.leave(context)
            runs.CURRENT.set(None)
        return [item["tool_step"] for item in items if isinstance(item, dict) and "tool_step" in item], tally

    async def test_live_steps_carry_times_only_with_the_feature(self):
        features()
        steps, _ = await self.stream()
        self.assertTrue(steps and all("started_at" not in s for s in steps))
        features("step_times")
        self.addCleanup(features)
        steps, _ = await self.stream()
        started, finished = steps
        self.assertIsNone(started["ended_at"])
        self.assertEqual(finished["started_at"], started["started_at"])
        self.assertGreaterEqual(finished["ended_at"], finished["started_at"])

    async def test_saved_steps_carry_times_only_with_the_feature(self):
        _, tally = await self.stream()
        plain = work_steps.build(tally.timeline, tally.chars_at, "done", lambda d: "", lambda n, d: None)
        self.assertNotIn("started_at", plain["steps"][0])
        timed = work_steps.build(tally.timeline, tally.chars_at, "done", lambda d: "", lambda n, d: None, times=True)
        step = timed["steps"][0]
        self.assertEqual(step["started_at"], step["at"])
        self.assertGreaterEqual(step["ended_at"], step["started_at"])


# -- 8. home words ----------------------------------------------------------------------------------------------------

class HomeWords(Base):
    def test_the_phones_list_is_the_desktops_list(self):
        js = (ROOT / "static" / "js" / "homeWords.js").read_text(encoding="utf-8")
        for name in ("HOME_HEADINGS", "HOME_PLACEHOLDERS"):
            listed = re.search(r"export const " + name + r" = (\[.*?\n\]);", js, re.S).group(1)
            self.assertEqual(ast.literal_eval(listed), getattr(home_words, name), f"{name}: change both lists together")
        self.assertIn("hour < 5 ? 'Up late?' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'", js)

    def test_the_route_serves_them(self):
        r = PHONES["ana"].get("/api/home/words")
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual(body["headings"], home_words.HOME_HEADINGS)
        self.assertEqual(body["placeholders"], home_words.HOME_PLACEHOLDERS)
        self.assertEqual(body["greetings"][0], {"from_hour": 0, "text": "Up late?"})


class ChatBots(Base):
    """F124: an administrator's paired phone reads the bots to pick from for a chat, as names and pictures."""
    JSON = {"content-type": "application/json"}   # as the app sends it on these reads too

    def setUp(self):
        super().setUp()
        features(*ALL, "chat_bot")
        from services.agent_service import agent_service
        made = agent_service.create("Pia", role="Designer", instructions="Never say the word pelican")
        self.bot = made["id"]
        self.addCleanup(agent_service.delete, self.bot)

    def test_the_phone_gets_names_and_pictures_and_nothing_else(self):
        r = PHONES["ana"].get("/api/chat-bot/bots", headers=self.JSON)
        self.assertEqual(r.status_code, 200, r.text)
        rows = r.json()["bots"]
        self.assertEqual([(b["id"], b["name"]) for b in rows], [(self.bot, "Pia")])
        self.assertLessEqual(set(rows[0]), {"id", "name", "color", "avatar", "avatar_image", "mascot", "mascot_expression"})
        elsewhere = next(a for a in PHONES["ana"].get("/api/agents").json() if a["id"] == self.bot)
        self.assertEqual({k: elsewhere.get(k) for k in rows[0]}, rows[0], "no more than the phone already reads of a bot")
        page = BROWSERS["ana"].get("/api/chat-bot/bots", headers=self.JSON).json()["bots"][0]
        self.assertEqual((page["job"], "status" in page, "model" in page), ("Designer", True, True), "the desktop's page as before")

    def test_an_administrators_phone_reads_a_bots_access_and_its_chats_and_changes_neither(self):
        """David, 2026-12-24: to look at, never to change. The same answer as the desktop's page; an ordinary account gets none of it."""
        sid = self.chat()
        access, chats = f"/api/chat-bot/chats/{sid}/access?bot_id={self.bot}", f"/api/chat-bot/bots/{self.bot}/chats"
        for path in (access, chats):
            phone = PHONES["ana"].get(path, headers=self.JSON)
            self.assertEqual(phone.status_code, 200, (path, phone.text))
            self.assertEqual(phone.json(), BROWSERS["ana"].get(path, headers=self.JSON).json(), path)
            self.assertEqual(PHONES["ben"].get(path, headers=self.JSON).status_code, 403, path)
            self.assertTrue(phone_devices.device_may_admin(path.split("?")[0], "GET"), path)
            self.assertNotIn("pelican", phone.text, "never its instructions")
            for method in ("POST", "PUT", "PATCH", "DELETE"):
                r = PHONES["ana"].request(method, path, headers=self.JSON, json={})
                self.assertIn(r.status_code, (403, 404, 405), (method, path, r.text))
                self.assertFalse(phone_devices.device_may_admin(path.split("?")[0], method), (method, path))

    def test_only_an_administrator_and_only_the_list(self):
        self.assertEqual(PHONES["ben"].get("/api/chat-bot/bots", headers=self.JSON).status_code, 403)
        for method, path in (("POST", "/api/chat-bot/bots"), ("GET", "/api/chat-bot/bots/")):
            r = PHONES["ana"].request(method, path, headers=self.JSON, follow_redirects=False)
            self.assertIn(r.status_code, (403, 404, 405, 307), (method, path, r.text))
            self.assertNotIn("Pia", r.text)


class ChatLibrary(Base):
    """Item 36 (field runs): a chat's files, images and drafts for the phone, read only, the owner's own."""

    def test_it_lists_files_images_and_drafts_and_names_the_routes_that_open_them(self):
        from core import chat_makes
        sid = self.chat()
        session_manager.append_message(sid, "user", "see this", extra={"image_attachment_ids": ["abcdef123456"]})
        made = chat_makes.create(sid, "ana", "document", "Letter", "Dear friend", by="model")
        r = PHONES["ana"].get(f"/api/sessions/{sid}/phone/library")
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.headers.get("cache-control"), "no-store")
        body = r.json()
        self.assertEqual(set(body), {"files", "images", "drafts"})
        self.assertEqual(body["images"][0]["url"], f"/api/chat/images/{sid}/abcdef123456")
        self.assertEqual(body["images"][0]["at"], session_manager.get_session(sid)["messages"][-1]["ts"], "when it was sent")
        self.assertEqual(body["drafts"][0]["title"], "Letter")
        self.assertTrue(body["drafts"][0]["url"].startswith("/makes/"))
        self.assertNotIn("Dear friend", r.text, "names and addresses only, never contents")

    def test_another_account_cannot_read_it(self):
        sid = self.chat(owner="ana")
        self.assertEqual(PHONES["ben"].get(f"/api/sessions/{sid}/phone/library").status_code, 404)

    def test_it_is_read_only(self):
        sid = self.chat()
        for method in ("POST", "PUT", "DELETE"):
            self.assertIn(PHONES["ana"].request(method, f"/api/sessions/{sid}/phone/library").status_code, (404, 405))


if __name__ == "__main__":
    unittest.main(verbosity=1)
