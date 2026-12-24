"""The public address (Cloudflare plan units U1 and U2): the tunnel listener's gate, and the sign-in hardening.

ASGI tests drive the real app (app.py) through core/remote_tunnel.py's TunnelGate, the way cloudflared's requests
arrive on the tunnel port; the listener tests bind a real socket on 127.0.0.1. Loopback, the Tailscale listener and
the desktop window are checked to behave as before: the same app without the gate, with a loopback client.
No Cloudflare, cloudflared or network is touched.

MANUAL (not covered): signing in from Safari and Chrome on a real public address; that cloudflared keeps the
browser's Host header (the Origin checks compare with it).

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_remote_tunnel.py
"""
import asyncio
import json
import logging
import os
import re
import socket
import subprocess
import sys
import tempfile
import threading
import time
import types
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

_DATA = tempfile.TemporaryDirectory(prefix="cf-tunnel-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ.pop("AUTH_ENABLED", None)

import httpx
import pyotp
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app import app
from core import auth as auth_module, middleware, phone_devices, remote_tunnel, route_access, settings as settings_store, tunnel_guard
from core.auth import DEVICE_COOKIE_NAME, SESSION_COOKIE_NAME, auth_manager
from routes import auth_routes
from services.email_service import email_service

logging.disable(logging.CRITICAL)

PUBLIC = "david-k7q2.kairos-agents.com"
ORIGIN = f"https://{PUBLIC}"
STRANGER = "203.0.113.7"


def tunnel_client(ip=STRANGER, app_=None, browser=True) -> TestClient:
    """A browser on the public address: https to the public name, through the gate, as cloudflared delivers it. A
    browser's own page marks its requests same-origin (Sec-Fetch-Site) and names its Origin; browser=False is a
    client that sends neither."""
    headers = {"CF-Connecting-IP": ip} if ip else {}
    if browser:
        headers.update({"Sec-Fetch-Site": "same-origin", "Origin": ORIGIN})
    return TestClient(remote_tunnel.TunnelGate(app_ or app, hosts=[PUBLIC]), base_url=ORIGIN, headers=headers)


def local_client() -> TestClient:
    """The desktop window or a local browser: plain http on loopback, no gate."""
    return TestClient(app, base_url="http://127.0.0.1:8421", client=("127.0.0.1", 50001))


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


async def echo_app(scope, receive, send):
    """Answers what the app would see: client, scheme, the mark, the headers and cookies."""
    if scope["type"] == "websocket":
        await receive()
        await send({"type": "websocket.accept"})
        await send({"type": "websocket.send", "text": json.dumps({"scheme": scope["scheme"], "client": scope["client"][0],
                                                                  "via": scope.get(remote_tunnel.TUNNEL_MARK)})})
        await send({"type": "websocket.close", "code": 1000})
        return
    body = json.dumps({
        "client": list(scope["client"]) if scope.get("client") else None,
        "scheme": scope["scheme"],
        "via": scope.get(remote_tunnel.TUNNEL_MARK),
        "headers": {k.decode().lower(): v.decode() for k, v in scope["headers"]},
    }).encode()
    await send({"type": "http.response.start", "status": 200, "headers": [
        (b"content-type", b"application/json"), (b"cache-control", b"public, max-age=86400"),
        (b"set-cookie", b"jarvis_session=abc; HttpOnly; Max-Age=60; Path=/; SameSite=lax"),
        (b"set-cookie", b"other=1; Domain=kairos-agents.com; Path=/x")]})
    await send({"type": "http.response.body", "body": body})


class Base(unittest.TestCase):
    def setUp(self):
        auth_manager._users = {"users": {}}
        auth_manager._sessions = {}
        auth_manager._resets = {}
        auth_routes._login_by_address.clear()
        auth_routes._login_by_username.clear()
        phone_devices._claim_tries.clear()
        phone_devices._codes.clear()
        settings_store.update_settings(auth_enabled=True)
        self.addCleanup(patch.stopall)
        self.sent = []
        patch.object(email_service, "list_accounts", return_value=[{"id": "acct1", "smtp_security": "ssl"}]).start()
        patch.object(email_service, "send_message", side_effect=lambda *a, **k: self.sent.append(k)).start()

    def make_owner(self, two_step=True):
        """David, an admin, with two-step sign-in on (the public address needs it). Answers his TOTP."""
        auth_manager.create_user("david", "first-password", is_admin=True)
        if not two_step:
            return None
        auth_manager.start_totp_enrollment("david")
        secret = auth_manager._users["users"]["david"]["totp_pending_secret"]
        totp = pyotp.TOTP(secret)
        self.assertTrue(auth_manager.confirm_totp_enrollment("david", totp.now()))
        return totp

    def code(self, totp, username="david"):
        """A code that has not been used yet: each works once, so a test signing in twice inside 30 seconds forgets
        the last one (the replay rule has its own tests)."""
        auth_manager._users["users"][username].pop("totp_last_step", None)
        return totp.now()

    def public_sign_in(self, totp, client=None, password="first-password"):
        client = client or tunnel_client()
        answer = client.post("/api/auth/login", json={"username": "david", "password": password,
                                                      "totp_code": self.code(totp) if totp else None})
        return client, answer

    def proof(self, client, totp):
        result = client.post("/api/auth/reauth", json={"password": "first-password", "totp_code": self.code(totp)})
        self.assertEqual(result.status_code, 200)
        return {"X-Kairos-Reauth": result.json()["proof"]}


# -- U1: the gate ----------------------------------------------------------------------------------------------------

class GateTests(Base):
    def test_no_cf_connecting_ip_is_403(self):
        self.make_owner()
        for headers in ({}, {"CF-Connecting-IP": "not-an-address"}, {"CF-Connecting-IP": "127.0.0.1"},
                        {"CF-Connecting-IP": "::1"}, {"CF-Connecting-IP": "0.0.0.0"}, {"CF-Connecting-IP": "::ffff:127.0.0.1"}):
            with self.subTest(headers=headers):
                client = TestClient(remote_tunnel.TunnelGate(app, hosts=[PUBLIC]), base_url=ORIGIN, headers=headers)
                answer = client.get("/api/health")
                self.assertEqual(answer.status_code, 403)
                self.assertEqual(answer.headers["cache-control"], "no-store")
        doubled = TestClient(remote_tunnel.TunnelGate(app, hosts=[PUBLIC]), base_url=ORIGIN)
        answer = doubled.get("/api/health", headers=[("CF-Connecting-IP", STRANGER), ("CF-Connecting-IP", "198.51.100.1")])
        self.assertEqual(answer.status_code, 403, "two client addresses: neither is believed")
        self.assertEqual(tunnel_client().get("/api/health").status_code, 200)

    def test_accounts_are_checked_on_every_request(self):
        self.assertEqual(tunnel_client().get("/api/health").status_code, 503, "accounts on, but no account yet")
        self.make_owner()
        client = tunnel_client()
        self.assertEqual(client.get("/api/health").status_code, 200)
        settings_store.update_settings(auth_enabled=False)
        # With accounts off every request would be the local admin; the gate never lets one reach the app.
        for path in ("/api/health", "/api/auth/status", "/api/system/backup/full", "/"):
            self.assertEqual(client.get(path).status_code, 503, path)
        settings_store.update_settings(auth_enabled=True)
        self.assertEqual(client.get("/api/health").status_code, 200)

    def test_the_admission_list(self):
        self.make_owner()
        client = tunnel_client()
        refused = ["/api/tools/read_file", "/api/tools/_mcp/call", "/api/internal/bots-approvals/approve",
                   "/api/content-studio/desktop/prepared/1", "/api/content-trash/internal/act",
                   "/api/style-packs/internal/exact-choice", "/api/tools/", "/API/tools/x",
                   "/api/%74ools/x",
                   "/api/design-render/jobs", "/api/content-studio/page-reads/jobs", "/api/bots/b1/memory/open",
                   "/api/browse/passwords/desktop/fill", "/api/auth/setup", "/api/auth/ui-code", "/api/auth/ui-handoff",
                   "/api/auth/cli-pair", "/api/auth/cli-pair/r1/claim", "/api/auth/cli/heartbeat", "/api/cli/local-path",
                   "/api/phone/twilio/voice", "/api/phone/telnyx/events", "/docs", "/redoc", "/openapi.json",
                   "/static", "/api", "/favicon.ico", "/docs/oauth2-redirect"]
        for path in refused:
            with self.subTest(path=path):
                answer = client.post(path) if path.startswith("/api/") else client.get(path)
                self.assertEqual(answer.status_code, 404)
        # Let through (plan 2.4): the web client and its files, sign-in, the pairing claim, health, the rest of the API.
        self.assertEqual(client.get("/").status_code, 200)
        self.assertEqual(client.get("/static/js/auth.js").status_code, 200)
        self.assertEqual(client.get("/sw.js").status_code, 200)
        self.assertEqual(client.get("/api/health").json(), {"status": "ok"})
        self.assertEqual(client.get("/api/auth/status").status_code, 200)
        self.assertEqual(client.post("/api/phone/pair/claim", json={"code": "000000"}).status_code, 400)
        self.assertEqual(client.get("/api/sessions").status_code, 401, "the API is there, behind its own sign-in")

    def test_page_addresses_open_the_app(self):
        """Every page has its own address (routes plan 2026-12-09); a browser on the public address opening or
        reloading one gets the app page, as for "/". Only GET: anything else at a page address is still refused."""
        self.make_owner()
        client = tunnel_client()
        home = client.get("/").text
        for path in ["/chats", "/chats/abc123", "/settings/remote-access", "/calendar/2026-12-12", "/library/makes/x1",
                     "/bots/team/d1", "/kip/chats/s1", "/somewhere-else"]:
            with self.subTest(path=path):
                answer = client.get(path)
                self.assertEqual(answer.status_code, 200)
                self.assertEqual(answer.text, home)
        self.assertIn(client.post("/chats/abc123").status_code, (403, 404))
        # The test client reads "//api/tools/x" as host "api", path "/tools/x": a page address, so only the app page.
        self.assertEqual(client.get("//api/tools/x").text, home)
        self.assertEqual(client.get("/chats/x.js").status_code, 404, "a file name is not a page")

    def test_no_server_route_hides_behind_a_page_address(self):
        """A server route outside the reserved prefixes would become public as a "page". Any new one must be
        reserved (static/reserved-paths.json) or named in route_access._NOT_PAGES."""
        from core import route_access
        for route in app.routes:
            path = getattr(route, "path", "")
            if path == "/" or not path.startswith("/"):
                continue
            probe = path.replace("{", "x").replace("}", "")
            with self.subTest(path=path):
                self.assertFalse(route_access.is_page_address(probe), f"{path} would be served as a public page")

    def test_a_models_tool_token_never_passes(self):
        self.make_owner()
        answer = tunnel_client().get("/api/health", headers={"X-JARVIS-Tool-Token": "anything"})
        self.assertEqual(answer.status_code, 403)

    def test_loopback_only_routes_refuse_even_without_the_list(self):
        """The rewrite alone already makes the loopback checks say no: with the admission list switched off, the
        tool route and the notebook opener still refuse a tunnel caller."""
        totp = self.make_owner()
        client, signed = self.public_sign_in(totp)
        self.assertEqual(signed.status_code, 200, signed.text)
        with patch.object(remote_tunnel, "refused_path", return_value=False), \
                patch.object(remote_tunnel.route_access, "allowed_on_tunnel", return_value=True):
            tool = client.post("/api/tools/read_file", headers={"Origin": ORIGIN}, json={})
            self.assertEqual(tool.status_code, 403)
            self.assertIn("only from this computer", tool.text)
            from routes import tool_routes  # noqa: F401 - the route answered above is this one
            from routes import bot_memory_routes
            with patch.object(bot_memory_routes, "_bot", return_value={"id": "b1"}), \
                    patch.object(bot_memory_routes, "opener", side_effect=AssertionError("must not open")):
                opened = client.post("/api/bots/b1/memory/open", json={"target": "folder"})
            self.assertEqual(opened.status_code, 403, opened.text)
            self.assertIn("computer it is stored on", opened.text)

    def test_the_scope_is_rewritten(self):
        self.make_owner()
        client = tunnel_client(app_=echo_app)
        seen = client.get("/api/notes", headers={"X-Forwarded-For": "127.0.0.1", "X-Forwarded-Proto": "http",
                                             "Forwarded": "for=127.0.0.1", "X-Real-IP": "127.0.0.1",
                                             "Cookie": "jarvis_session=tossed; __Host-jarvis_session=mine; __Host-kairos_device=dev"}).json()
        self.assertEqual(seen["client"], [STRANGER, 0])
        self.assertEqual((seen["scheme"], seen["via"]), ("https", "tunnel"))
        for name in ("x-forwarded-for", "x-forwarded-proto", "forwarded", "x-real-ip", "cf-connecting-ip"):
            if name == "cf-connecting-ip":
                self.assertIn(name, seen["headers"])
            else:
                self.assertNotIn(name, seen["headers"], name)
        self.assertEqual(seen["headers"]["cookie"], "jarvis_session=mine; kairos_device=dev",
                         "only __Host- cookies, read under the app's own names; a tossed plain cookie is dropped")
        several = tunnel_client(app_=echo_app).get("/api/notes", headers=[
            ("Cookie", "__Host-a=1; junk; =novalue; __Host-=empty"), ("Cookie", '__Host-b="quoted value"; c=3')]).json()
        # A quoted value with a space is dropped: every Kairos cookie is a plain token, and the app must read exactly
        # what the gate judged (security review 2026-12-13).
        self.assertEqual(several["headers"]["cookie"], "a=1", "every Cookie header, only __Host- names, plain values")
        none_kept = tunnel_client(app_=echo_app).get("/api/notes", headers={"Cookie": "jarvis_session=x"}).json()
        self.assertNotIn("cookie", none_kept["headers"])
        ipv6 = tunnel_client(ip="2001:DB8::1", app_=echo_app).get("/api/notes").json()
        self.assertEqual(ipv6["client"], ["2001:db8::1", 0])

    def test_a_websocket_is_wss_and_marked(self):
        self.make_owner()
        url = f"wss://{PUBLIC}/api/agent-calls/x/realtime"
        with tunnel_client(app_=echo_app).websocket_connect(url) as ws:
            seen = json.loads(ws.receive_text())
        self.assertEqual(seen, {"scheme": "wss", "client": STRANGER, "via": "tunnel"})
        with tunnel_client(app_=echo_app, browser=False).websocket_connect(url) as ws:
            self.assertEqual(json.loads(ws.receive_text())["via"], "tunnel", "a client that names no Origin (the phone)")

    def test_a_websocket_is_refused_like_a_request(self):
        self.make_owner()
        url = f"wss://{PUBLIC}/api/agent-calls/x/realtime"
        cases = {
            "no client address": (TestClient(remote_tunnel.TunnelGate(echo_app, hosts=[PUBLIC]), base_url=ORIGIN), url, {}),
            "a refused path": (tunnel_client(app_=echo_app), f"wss://{PUBLIC}/api/tools/x", {}),
            "a sibling's page": (tunnel_client(app_=echo_app), url, {"Origin": "https://evil.kairos-agents.com"}),
            "plain http origin": (tunnel_client(app_=echo_app), url, {"Origin": f"http://{PUBLIC}"}),
        }
        for label, (client, target, headers) in cases.items():
            with self.subTest(label):
                with self.assertRaises(WebSocketDisconnect):
                    with client.websocket_connect(target, headers=headers):
                        pass
        settings_store.update_settings(auth_enabled=False)
        with self.assertRaises(WebSocketDisconnect):
            with tunnel_client(app_=echo_app).websocket_connect(url):
                pass

    def test_every_answer_is_no_store_and_cookies_are_host_only(self):
        self.make_owner()
        answer = tunnel_client(app_=echo_app).get("/api/notes")
        self.assertEqual(answer.headers.get_list("cache-control"), ["no-store"])
        cookies = answer.headers.get_list("set-cookie")
        self.assertEqual(len(cookies), 2)
        self.assertTrue(cookies[0].startswith("__Host-jarvis_session=abc;"), cookies[0])
        for cookie in cookies:
            parts = [p.strip().lower() for p in cookie.split(";")]
            self.assertIn("secure", parts)
            self.assertIn("path=/", parts)
            self.assertFalse(any(p.startswith("domain") for p in parts), cookie)
        self.assertIn("httponly", cookies[0].lower())
        self.assertIn("max-age=60", cookies[0].lower())

    def test_signed_in_images_are_never_cacheable(self):
        totp = self.make_owner()
        client, _ = self.public_sign_in(totp)
        from core import accounts, image_gen
        with accounts.as_account(auth_manager.account_id("david")):
            folder = image_gen.generated_dir()
        os.makedirs(folder, exist_ok=True)
        Path(folder, "pic.png").write_bytes(b"\x89PNG\r\n\x1a\n")
        answer = client.get("/generated-images/pic.png")
        self.assertEqual(answer.status_code, 200)
        self.assertEqual(answer.headers.get_list("cache-control"), ["no-store"])
        for path in ("/", "/static/js/auth.js", "/api/auth/status", "/api/health"):
            self.assertEqual(client.get(path).headers.get_list("cache-control"), ["no-store"], path)

    def test_origin_checks_pass_with_the_rewrite(self):
        totp = self.make_owner()
        client, signed = self.public_sign_in(totp)
        self.assertEqual(signed.status_code, 200, signed.text)
        same = {"Origin": ORIGIN, "X-Kairos-Switch": "1", "Sec-Fetch-Site": "same-origin"}
        self.assertEqual(client.put("/api/auth/account/color", json={"color": "blue"}, headers=same).status_code, 200)
        self.assertEqual(client.post("/api/phone/pair/start", headers={"Origin": ORIGIN, **self.proof(client, totp)}).status_code, 200)
        other = {**same, "Origin": f"http://{PUBLIC}"}
        self.assertEqual(client.put("/api/auth/account/color", json={"color": "red"}, headers=other).status_code, 403)
        self.assertEqual(client.post("/api/phone/pair/start", headers={"Origin": "https://evil.kairos-agents.com"}).status_code, 403)

    def test_a_sibling_address_cannot_forge_requests(self):
        """kairos-agents.com is not a public suffix: evil.kairos-agents.com is the same site, so the browser sends
        this address's cookies with requests its pages start. The gate refuses them (security review M1)."""
        totp = self.make_owner()
        client, _ = self.public_sign_in(totp)
        cookie = client.cookies.get("__Host-" + SESSION_COOKIE_NAME)
        sibling = {"Origin": "https://evil.kairos-agents.com", "Sec-Fetch-Site": "same-site"}
        attempts = [
            ("POST", "/api/auth/totp/disable", {}, sibling),                                    # a plain form post
            ("POST", "/api/auth/totp/disable", {}, {"Origin": "https://evil.kairos-agents.com"}),  # an older browser
            ("POST", "/api/auth/totp/disable", {}, {"Origin": "null"}),                          # a sandboxed frame
            ("POST", "/api/remote/disable", {}, sibling),                                        # no body at all
            ("DELETE", "/api/system/backup/restore", {}, sibling),
            ("POST", "/api/system/backup/restore", {"files": {"file": ("b.zip", b"PK", "application/zip")}}, sibling),
            ("POST", "/api/system/tabs/install", {"files": {"file": ("t.zip", b"PK", "application/zip")}}, sibling),
            ("POST", "/api/auth/totp/disable", {}, {"Sec-Fetch-Site": "cross-site", "Origin": ORIGIN}),
        ]
        for method, path, extra, headers in attempts:
            with self.subTest(path=path, headers=headers):
                forger = tunnel_client(browser=False)
                forger.cookies.set("__Host-" + SESSION_COOKIE_NAME, cookie, domain=PUBLIC)
                answer = forger.request(method, path, headers=headers, **extra)
                self.assertEqual(answer.status_code, 403, answer.text)
                self.assertEqual(answer.headers["cache-control"], "no-store")
        bare = tunnel_client(browser=False)
        bare.cookies.set("__Host-" + SESSION_COOKIE_NAME, cookie, domain=PUBLIC)
        self.assertEqual(bare.post("/api/auth/totp/disable").status_code, 403, "a change that names neither is refused")
        self.assertTrue(auth_manager.totp_enabled("david"), "two-step sign-in is still on")
        # Reading is not a change: a GET from anywhere is answered (and the page cannot read the answer anyway).
        self.assertEqual(bare.get("/api/auth/status").json()["username"], "david")
        # The app's own page is answered, with either header.
        self.assertEqual(client.post("/api/auth/totp/disable", headers={"Sec-Fetch-Site": "same-origin", **self.proof(client, totp)}).status_code, 200)

    def test_a_paired_device_and_the_pairing_claim_need_no_browser_headers(self):
        totp = self.make_owner()
        browser, _ = self.public_sign_in(totp)
        code = browser.post("/api/phone/pair/start", headers=self.proof(browser, totp)).json()["code"]
        phone = tunnel_client(ip="198.51.100.200", browser=False)
        claimed = phone.post("/api/phone/pair/claim", json={"code": code, "device_name": "Phone"})
        self.assertEqual(claimed.status_code, 200, claimed.text)
        token = claimed.json()["token"]
        signed = phone.post("/api/auth/logout", headers={"Authorization": f"Bearer {token}"})
        self.assertEqual(signed.json()["detail"], phone_devices.DESKTOP_ONLY_MESSAGE,
                         "a token request is not judged as a browser's: it reached the app's own phone rules")
        self.assertEqual(phone.get("/api/phone/session", headers={"Authorization": f"Bearer {token}"}).status_code, 200)

    def test_the_codex_callback_port_is_never_learned_from_the_tunnel(self):
        self.make_owner()
        middleware._loopback_port = None
        self.addCleanup(setattr, middleware, "_loopback_port", None)
        tunnel_client().get("/api/health")
        self.assertIsNone(middleware._loopback_port)
        local_client().get("/api/health")
        self.assertIsNotNone(middleware._loopback_port, "control: a plain loopback request still sets it")

    def test_pairing_limits_count_the_real_caller(self):
        totp = self.make_owner()
        for _ in range(phone_devices.CLAIM_TRIES):
            tunnel_client(ip="198.51.100.9").post("/api/phone/pair/claim", json={"code": "000001"})
        self.assertEqual(tunnel_client(ip="198.51.100.9").post("/api/phone/pair/claim", json={"code": "000001"}).status_code, 429)
        self.assertNotEqual(tunnel_client(ip="198.51.100.10").post("/api/phone/pair/claim", json={"code": "000001"}).status_code, 429,
                            "another caller on the internet is not locked by the first one's tries")
        self.assertNotEqual(local_client().post("/api/phone/pair/claim", json={"code": "000001"}).status_code, 429,
                            "nor is this computer")
        del totp


# -- U1: the listener and the main port --------------------------------------------------------------------------

class ListenerTests(Base):
    def run_async(self, coro):
        return asyncio.run(coro)

    def test_start_needs_accounts_and_two_step_for_admins(self):
        settings_store.update_settings(auth_enabled=False)
        self.assertIn("Create an account", remote_tunnel.start_refusal())
        settings_store.update_settings(auth_enabled=True)
        self.assertIn("Create an account", remote_tunnel.start_refusal())
        self.make_owner(two_step=False)
        self.assertIn("david", remote_tunnel.start_refusal())
        result = self.run_async(remote_tunnel.start(port=free_port(), app=echo_app))
        self.assertFalse(result["ok"])
        self.assertIn("two-step", result["error"])
        self.assertFalse(remote_tunnel.is_running())
        auth_manager.create_user("member", "member-password")
        auth_manager._users["users"]["david"]["totp_enabled"] = True
        self.assertIsNone(remote_tunnel.start_refusal(), "members without two-step do not hold it back")
        auth_manager.create_user("second-admin", "admin-password", is_admin=True)
        self.assertIn("second-admin", remote_tunnel.start_refusal())

    def test_the_listener_binds_loopback_and_trusts_only_cf_connecting_ip(self):
        self.make_owner()
        port = free_port()
        patch.object(remote_tunnel, "authorized_hosts", return_value=frozenset({PUBLIC})).start()

        async def scenario():
            started = await remote_tunnel.start(port=port, app=echo_app)
            self.assertEqual(started, {"ok": True, "port": port})
            self.assertTrue(remote_tunnel.is_running())
            again = await remote_tunnel.start(port=port, app=echo_app)
            self.assertEqual(again, {"ok": True, "port": port}, "already running: no second bind")
            try:
                async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}") as http:
                    bare = await http.get("/api/notes", headers={"Host": PUBLIC, "X-Forwarded-For": "198.51.100.2"})
                    seen = (await http.get("/api/notes", headers={"Host": PUBLIC, "CF-Connecting-IP": STRANGER, "X-Forwarded-For": "198.51.100.2",
                                                              "X-Forwarded-Proto": "https"})).json()
                return bare, seen
            finally:
                await remote_tunnel.stop()

        bare, seen = self.run_async(scenario())
        self.assertEqual(bare.status_code, 403, "X-Forwarded-For alone is no client address")
        self.assertEqual(seen["client"], [STRANGER, 0])
        self.assertNotIn("x-forwarded-for", seen["headers"])
        self.assertFalse(remote_tunnel.is_running())
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", port))  # stop() let the port go

    def test_the_listener_leaves_the_process_signal_handlers_alone(self):
        import signal
        self.make_owner()
        port = free_port()

        async def scenario():
            before = {sig: signal.getsignal(sig) for sig in (signal.SIGINT, signal.SIGTERM)}
            await remote_tunnel.start(port=port, app=echo_app)
            during = {sig: signal.getsignal(sig) for sig in before}
            await remote_tunnel.stop()
            after = {sig: signal.getsignal(sig) for sig in before}
            return before, during, after

        before, during, after = self.run_async(scenario())
        self.assertEqual(during, before)
        self.assertEqual(after, before)

    def test_a_failed_start_is_an_error_not_an_exit(self):
        self.make_owner()

        async def scenario():
            with patch("uvicorn.Server.startup", side_effect=SystemExit(1)):
                result = await remote_tunnel.start(port=free_port(), app=echo_app)
            await asyncio.sleep(0.1)  # the event loop is still here
            return result

        result = self.run_async(scenario())
        self.assertFalse(result["ok"])
        self.assertIn("exited", result["error"])
        self.assertFalse(remote_tunnel.is_running())

    def test_two_starts_at_once_bind_once(self):
        self.make_owner()
        port = free_port()

        async def scenario():
            try:
                return await asyncio.gather(remote_tunnel.start(port=port, app=echo_app),
                                            remote_tunnel.start(port=port, app=echo_app))
            finally:
                await remote_tunnel.stop()

        self.assertEqual(self.run_async(scenario()), [{"ok": True, "port": port}, {"ok": True, "port": port}])

    def test_a_taken_port_is_an_error_not_a_crash(self):
        self.make_owner()
        with socket.socket() as holder:
            holder.bind(("127.0.0.1", 0))
            holder.listen()
            port = holder.getsockname()[1]
            result = self.run_async(remote_tunnel.start(port=port, app=echo_app))
        self.assertFalse(result["ok"])
        self.assertIn("already in use", result["error"])


class MainPortTests(unittest.TestCase):
    """electron/main.js starts the backend with --no-proxy-headers (plan 2.5): a local program's X-Forwarded-For no
    longer changes the client the app sees. Run with the exact arguments main.js passes, on a stand-in app."""

    def main_js_args(self):
        text = (ROOT / "electron" / "main.js").read_text(encoding="utf-8")
        match = re.search(r'\[("-m", "uvicorn", "app:app"[^\]]*)\]', text)
        self.assertIsNotNone(match, "the backend's spawn arguments in electron/main.js")
        return [part.strip().strip('"') for part in match.group(1).split(",")]

    def serve(self, args):
        port = free_port()
        args = [str(port) if a == "String(INSTANCE.port)" else a for a in args]
        args = ["tunnel_echo_fixture:app" if a == "app:app" else a for a in args]
        process = subprocess.Popen([sys.executable, *args[:2], "--app-dir", str(ROOT / "scripts"), *args[2:]],
                                   cwd=str(ROOT), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.addCleanup(process.wait, 10)
        self.addCleanup(process.terminate)
        deadline = time.time() + 20
        while time.time() < deadline:
            try:
                return httpx.get(f"http://127.0.0.1:{port}/", headers={"X-Forwarded-For": "198.51.100.3",
                                                                       "X-Forwarded-Proto": "https"}, timeout=2).json()
            except httpx.HTTPError:
                time.sleep(0.2)
        self.fail("the stand-in backend did not start")

    def test_a_local_x_forwarded_for_no_longer_changes_the_client(self):
        args = self.main_js_args()
        self.assertIn("--no-proxy-headers", args)
        self.assertEqual(args[args.index("--host") + 1], "127.0.0.1")
        seen = self.serve(args)
        self.assertEqual((seen["client"], seen["scheme"]), ("127.0.0.1", "http"))
        before = self.serve([a for a in args if a != "--no-proxy-headers"])
        self.assertEqual((before["client"], before["scheme"]), ("198.51.100.3", "https"),
                         "control: without the flag uvicorn believed the header")


# -- U2: sign-in on the public address ---------------------------------------------------------------------------

class PublicSignInTests(Base):
    def test_cookies_on_the_public_address_are_secure_and_host_only(self):
        totp = self.make_owner()
        client, signed = self.public_sign_in(totp)
        self.assertEqual(signed.status_code, 200, signed.text)
        cookies = signed.headers.get_list("set-cookie")
        names = sorted(c.split("=", 1)[0] for c in cookies)
        self.assertIn("__Host-" + SESSION_COOKIE_NAME, names)
        self.assertIn("__Host-" + DEVICE_COOKIE_NAME, names)
        for cookie in cookies:
            parts = [p.strip().lower() for p in cookie.split(";")]
            self.assertTrue("secure" in parts and "path=/" in parts and not any(p.startswith("domain") for p in parts), cookie)
        self.assertEqual(client.get("/api/auth/status").json()["username"], "david")
        # Cookie tossing: a sibling address sets a plain jarvis_session for the whole domain. It is never read here.
        session = client.cookies.get("__Host-" + SESSION_COOKIE_NAME)
        tossed = tunnel_client()
        tossed.cookies.set(SESSION_COOKIE_NAME, session, domain=PUBLIC)
        self.assertIsNone(tossed.get("/api/auth/status").json()["username"])
        logout = client.post("/api/auth/logout")
        self.assertTrue(any(c.startswith("__Host-" + SESSION_COOKIE_NAME + "=") and "secure" in c.lower()
                            for c in logout.headers.get_list("set-cookie")), "signing out clears the __Host- cookie")
        self.assertIsNone(client.get("/api/auth/status").json()["username"])

    def test_a_stranger_cannot_lock_the_owner_out_of_a_remembered_browser(self):
        totp = self.make_owner()
        owner, signed = self.public_sign_in(totp, client=tunnel_client(ip="198.51.100.50"))
        self.assertEqual(signed.status_code, 200)
        # A week later: the session and the remembered sign-in have run out, and the browser shows "sign in again".
        for row in auth_manager._sessions.values():
            row["expires_at"] = time.time() - 1
        self.assertIsNone(owner.get("/api/auth/status").json()["username"])
        self.assertEqual([a["username"] for a in owner.get("/api/auth/device-accounts").json()["accounts"]], ["david"])
        for n in range(auth_routes.LOGIN_TRIES_PER_USERNAME):
            self.assertEqual(tunnel_client(ip=f"203.0.113.{n + 1}").post(
                "/api/auth/login", json={"username": "david", "password": "nope"}).status_code, 401)
        new_browser = tunnel_client(ip="203.0.113.200")
        locked = new_browser.post("/api/auth/login", json={"username": "david", "password": "first-password"})
        self.assertEqual((locked.status_code, locked.json()["detail"]), (429, auth_routes.LOGIN_NAME_LOCKED),
                         "a new browser is held: the password alone does not get in")
        again = owner.post("/api/auth/login", json={"username": "david", "password": "first-password"})
        self.assertEqual((again.status_code, again.json()["detail"]), (401, "invalid or missing 2FA code"),
                         "the owner's remembered browser is not held: it goes on to ask for the code as usual")
        self.assertEqual(self.public_sign_in(totp, client=owner)[1].status_code, 200)

    def test_a_held_name_slows_a_new_browser_but_password_and_code_still_get_in(self):
        totp = self.make_owner()
        for n in range(auth_routes.LOGIN_TRIES_PER_USERNAME):
            tunnel_client(ip=f"203.0.113.{n + 1}").post("/api/auth/login", json={"username": "david", "password": "nope"})
        held = lambda client, password, code: client.post("/api/auth/login", json={  # noqa: E731
            "username": "david", "password": password, "totp_code": code})
        wrong_code = "000000" if totp.now() != "000000" else "111111"
        answers = [held(tunnel_client(ip="198.51.100.140"), "nope", self.code(totp)),
                   held(tunnel_client(ip="198.51.100.141"), "first-password", wrong_code),
                   held(tunnel_client(ip="198.51.100.142"), "first-password", None)]
        for answer in answers:
            self.assertEqual((answer.status_code, answer.json()), (429, {"detail": auth_routes.LOGIN_NAME_LOCKED}),
                             "every miss looks the same: a held name confirms no password")
        self.assertNotIn("set-cookie", answers[1].headers)
        browser = tunnel_client(ip="198.51.100.143")
        self.assertEqual(held(browser, "first-password", self.code(totp)).status_code, 200,
                         "the owner on a new phone: password and code together")
        self.assertEqual(browser.get("/api/auth/status").json()["username"], "david")
        # A wrong pair counts against the caller's own address.
        caller = tunnel_client(ip="198.51.100.150")
        for _ in range(auth_routes.LOGIN_TRIES_PER_ADDRESS):
            held(caller, "first-password", wrong_code)
        self.assertEqual(held(caller, "first-password", self.code(totp)).json()["detail"], auth_routes.LOGIN_LOCKED)

    def test_a_held_name_without_two_step_stays_held(self):
        self.make_owner()
        auth_manager.create_user("member", "member-password")
        for n in range(auth_routes.LOGIN_TRIES_PER_USERNAME):
            tunnel_client(ip=f"203.0.113.{n + 1}").post("/api/auth/login", json={"username": "member", "password": "nope"})
        answer = tunnel_client(ip="198.51.100.160").post("/api/auth/login", json={
            "username": "member", "password": "member-password", "totp_code": "123456"})
        self.assertEqual(answer.status_code, 429)

    def test_a_remembered_browsers_wrong_tries_do_not_count_against_the_name(self):
        totp = self.make_owner()
        owner, _ = self.public_sign_in(totp, client=tunnel_client(ip="198.51.100.60"))
        for n in range(auth_routes.LOGIN_TRIES_PER_USERNAME):
            # Each from a new address, so only the per-name count could add up.
            owner.headers["CF-Connecting-IP"] = f"198.51.100.{70 + n}"
            self.assertEqual(owner.post("/api/auth/login", json={"username": "david", "password": "nope"}).status_code, 401)
        fresh = self.public_sign_in(totp, client=tunnel_client(ip="198.51.100.99"))[1]
        self.assertEqual(fresh.status_code, 200, "the name was never locked by the owner's own typos")
        owner.headers["CF-Connecting-IP"] = "198.51.100.70"
        for _ in range(auth_routes.LOGIN_TRIES_PER_ADDRESS - 1):
            owner.post("/api/auth/login", json={"username": "david", "password": "nope"})
        self.assertEqual(self.public_sign_in(totp, client=owner)[1].status_code, 429, "its per-address count still holds")

    def test_a_device_cookie_for_another_account_is_no_pass(self):
        totp = self.make_owner()
        auth_manager.create_user("member", "member-password")
        member = tunnel_client(ip="198.51.100.80")
        self.assertEqual(member.post("/api/auth/login", json={"username": "member", "password": "member-password"}).status_code, 200)
        for n in range(auth_routes.LOGIN_TRIES_PER_USERNAME):
            member.headers["CF-Connecting-IP"] = f"198.51.100.{81 + n}"
            member.post("/api/auth/login", json={"username": "david", "password": "nope"})
        held = tunnel_client(ip="198.51.100.120").post("/api/auth/login", json={"username": "david", "password": "first-password"})
        self.assertEqual(held.status_code, 429, "remembering one account does not free a browser to guess another's password")
        member.headers["CF-Connecting-IP"] = "198.51.100.121"
        self.assertEqual(member.post("/api/auth/login", json={"username": "david", "password": "first-password"}).status_code,
                         429, "not even that browser")

    def test_admins_need_two_step_on_the_public_address(self):
        self.make_owner(two_step=False)
        answer = tunnel_client().post("/api/auth/login", json={"username": "david", "password": "first-password"})
        self.assertEqual((answer.status_code, answer.json()["detail"]), (403, auth_routes.ADMIN_NEEDS_TWO_STEP))
        self.assertNotIn("set-cookie", answer.headers)
        wrong = tunnel_client(ip="198.51.100.5").post("/api/auth/login", json={"username": "david", "password": "nope"})
        self.assertEqual(wrong.status_code, 401, "a wrong password learns nothing about two-step")
        auth_manager.create_user("member", "member-password")
        self.assertEqual(tunnel_client().post("/api/auth/login", json={"username": "member", "password": "member-password"}).status_code,
                         200, "members may sign in without it")
        local = local_client().post("/api/auth/login", json={"username": "david", "password": "first-password"})
        self.assertEqual(local.status_code, 200, "this computer is unchanged")

    def test_an_admin_session_ends_there_when_two_step_goes_off(self):
        totp = self.make_owner()
        client, _ = self.public_sign_in(totp)
        self.assertEqual(client.get("/api/auth/status").json()["username"], "david")
        local, signed = self.public_sign_in(totp, client=local_client())
        self.assertEqual(signed.status_code, 200)
        self.assertEqual(local.post("/api/auth/totp/disable", headers=self.proof(local, totp)).status_code, 200)
        self.assertEqual(local.get("/api/auth/status").json()["username"], "david")
        self.assertIsNone(client.get("/api/auth/status").json()["username"], "a password-only admin session is no session")
        self.assertEqual(client.get("/api/auth/users").status_code, 401)
        session = client.cookies.get("__Host-" + SESSION_COOKIE_NAME)
        tailnet = TestClient(app, base_url="https://box.tail1234.ts.net:8422", client=("100.101.102.103", 5000))
        tailnet.cookies.set(SESSION_COOKIE_NAME, session)
        self.assertIsNone(tailnet.get("/api/auth/status").json()["username"], "the factor change revoked the session")
        # A member made admin without two-step: the same.
        auth_manager.create_user("member", "member-password")
        member = tunnel_client(ip="198.51.100.90")
        member.post("/api/auth/login", json={"username": "member", "password": "member-password"})
        self.assertEqual(member.get("/api/auth/status").json()["username"], "member")
        auth_manager.set_admin("member", True)
        self.assertIsNone(member.get("/api/auth/status").json()["username"])

    def test_switch_does_not_tell_strangers_who_is_an_admin(self):
        self.make_owner(two_step=False)
        anyone = tunnel_client()
        answer = anyone.post("/api/auth/switch", json={"username": "david"}, headers={"X-Kairos-Switch": "1"})
        self.assertEqual(answer.status_code, 404, "the same answer as for any name not on this device")

    def test_switching_into_an_admin_without_two_step_is_refused_on_the_public_address(self):
        totp = self.make_owner()
        auth_manager.create_user("member", "member-password")
        browser, _ = self.public_sign_in(totp)
        browser.post("/api/auth/login", json={"username": "member", "password": "member-password"})
        auth_manager.set_admin("member", True)
        browser.post("/api/auth/login", json={"username": "david", "password": "first-password", "totp_code": self.code(totp)})
        switch = browser.post("/api/auth/switch", json={"username": "member"},
                              headers={"Origin": ORIGIN, "X-Kairos-Switch": "1", "Sec-Fetch-Site": "same-origin"})
        self.assertEqual(switch.status_code, 403)
        self.assertEqual(browser.get("/api/auth/status").json()["username"], "david")


class ResetCodeTests(Base):
    def make_owner(self, two_step=True):
        totp = super().make_owner(two_step)
        session = auth_manager.create_session("david")
        code = auth_manager.start_recovery_verification("david", session, "me@example.com", time.monotonic() + 60)
        self.assertTrue(auth_manager.confirm_recovery_address("david", session, code))
        auth_manager.delete_session(session)
        return totp

    def ask(self, client=None):
        return (client or tunnel_client()).post("/api/auth/forgot-password", json={"username": "david", "email": "me@example.com"})

    def sent_code(self):
        return self.sent[-1]["body"].split("code is: ")[1].split()[0]

    def test_the_code_is_longer(self):
        self.make_owner()
        self.ask()
        code = self.sent_code()
        self.assertEqual(len(code), auth_module.RESET_CODE_DIGITS)
        self.assertEqual(auth_module.RESET_CODE_DIGITS, 10)
        self.assertTrue(code.isdigit())
        grouped = " ".join([code[:3], code[3:6], code[6:]])
        ok = tunnel_client().post("/api/auth/reset-password", json={"username": "david", "code": grouped,
                                                                    "new_password": "brand-new-password"})
        self.assertEqual(ok.json(), {"ok": True}, "a code typed in groups still works")
        self.assertEqual(tunnel_client().post("/api/auth/reset-password", json={
            "username": "david", "code": code, "new_password": "again-password"}).status_code, 400, "single use")
        self.assertEqual(tunnel_client().post("/api/auth/reset-password", json={
            "username": "david", "code": "é" * 10, "new_password": "again-password"}).status_code, 400)

    def test_three_codes_an_hour_and_ten_a_day(self):
        self.make_owner()
        now = [1_000_000.0]
        with patch.object(auth_module.time, "time", side_effect=lambda: now[0]):
            for _ in range(5):
                self.ask()
                now[0] += auth_module.RESET_REQUEST_COOLDOWN_SECONDS + 1
            self.assertEqual(len(self.sent), 3, "three an hour, whatever the cooldown allows")
            for _ in range(30):
                now[0] += 21 * 60
                self.ask()
            self.assertEqual(len(self.sent), 10, "ten in any 24 hours")
            now[0] += 24 * 3600
            self.ask()
            self.assertEqual(len(self.sent), 11, "a day later it may ask again")
        # Guesses a day at most: codes a day x tries per code, against 10^10 codes.
        self.assertLessEqual(auth_module.RESET_REQUESTS_PER_DAY * auth_module.RESET_MAX_ATTEMPTS, 50)

    def test_the_limits_survive_using_the_code_and_a_restart(self):
        self.make_owner()
        for _ in range(3):
            self.ask()
            auth_manager._resets["david"]["requested_at"] -= auth_module.RESET_REQUEST_COOLDOWN_SECONDS + 1
            code = self.sent_code()
            tunnel_client().post("/api/auth/reset-password", json={"username": "david", "code": code,
                                                                   "new_password": "brand-new-password"})
        self.assertEqual(len(self.sent), 3)
        reloaded = auth_module.AuthManager()
        self.assertEqual(len(reloaded._resets["david"]["requests"]), 3, "kept on disk")
        self.assertIsNone(reloaded.create_password_reset("david", "me@example.com"), "a restart does not reset the hourly count")
        self.assertFalse(reloaded.redeem_password_reset("david", "0" * 10, "x" * 12), "no code is waiting")

    def test_an_expired_or_spent_code_keeps_the_history(self):
        self.make_owner()
        self.ask()
        auth_manager._resets["david"]["expires_at"] = time.time() - 1
        self.assertEqual(tunnel_client().post("/api/auth/reset-password", json={
            "username": "david", "code": self.sent_code(), "new_password": "too-late-password"}).status_code, 400)
        self.assertNotIn("digest", auth_manager._resets["david"])
        self.assertEqual(len(auth_manager._resets["david"]["requests"]), 1)


class TwoStepReplayTests(Base):
    def test_a_code_works_once(self):
        totp = self.make_owner()
        code = self.code(totp)
        first = tunnel_client(ip="198.51.100.31").post("/api/auth/login", json={
            "username": "david", "password": "first-password", "totp_code": code})
        self.assertEqual(first.status_code, 200)
        replay = tunnel_client(ip="198.51.100.32").post("/api/auth/login", json={
            "username": "david", "password": "first-password", "totp_code": code})
        self.assertEqual(replay.status_code, 401, "the same code again inside its 30 seconds")
        self.assertFalse(auth_manager.verify_totp("david", code))

    def test_the_next_step_works_and_an_older_one_does_not(self):
        totp = self.make_owner()
        base = time.time()
        clock = [base]

        class Clock(auth_module.datetime.datetime):
            @classmethod
            def now(cls, tz=None):
                return auth_module.datetime.datetime.fromtimestamp(clock[0], tz)

        with patch.object(auth_module, "datetime", types.SimpleNamespace(datetime=Clock)):
            self.assertTrue(auth_manager.verify_totp("david", totp.at(base)))
            clock[0] = base + 30
            self.assertFalse(auth_manager.verify_totp("david", totp.at(base)), "the window before, but already used")
            self.assertTrue(auth_manager.verify_totp("david", totp.at(base + 30)))
            clock[0] = base + 60
            self.assertFalse(auth_manager.verify_totp("david", totp.at(base + 30)), "the window before, but already used")
            clock[0] = base + 90
            self.assertTrue(auth_manager.verify_totp("david", totp.at(base + 60)),
                            "an unused code from the window before still works (typed as the 30 seconds turned over)")
            clock[0] = base + 150
            self.assertFalse(auth_manager.verify_totp("david", totp.at(base + 90)), "two windows old")
            self.assertFalse(auth_manager.verify_totp("david", "000000" if totp.at(base + 150) != "000000" else "111111"))
        self.assertEqual(auth_manager._users["users"]["david"]["totp_last_step"], totp.timecode(
            auth_module.datetime.datetime.fromtimestamp(base + 60)))
        reloaded = auth_module.AuthManager()
        self.assertIn("totp_last_step", reloaded._users["users"]["david"], "kept across a restart")

    def test_turning_two_step_off_and_on_starts_fresh(self):
        totp = self.make_owner()
        self.assertTrue(auth_manager.verify_totp("david", self.code(totp)))
        auth_manager.disable_totp("david")
        self.assertNotIn("totp_last_step", auth_manager._users["users"]["david"])


# -- H4 on the public address: every sensitive route wants a fresh proof ---------------------------------------------

def _served(app_):
    """(method, path template, endpoint) of every HTTP route the app serves."""
    from fastapi import routing
    found = []

    def walk(items):
        for item in items:
            if isinstance(item, routing._IncludedRouter):
                walk(item.effective_candidates())
                continue
            route = item if getattr(item, "path", None) else getattr(item, "starlette_route", item)
            if hasattr(route, "routes") and not hasattr(route, "methods"):
                walk(route.routes)
                continue
            for method in (getattr(route, "methods", None) or ()):
                if method != "HEAD" and getattr(route, "path", ""):
                    found.append((method, route.path, route))
    walk(app_.routes)
    return found


# What each remote_sensitive route is sent, so that its sensitive branch is the one taken (a new account or an
# administrator change only asks for a proof when the change makes an administrator). A route of that class with no
# line here fails test_every_sensitive_route_is_covered.
SENSITIVE_REQUESTS = {
    ("POST", "/api/auth/password"): {"new_password": "another-password-1"},
    ("POST", "/api/auth/totp/enroll"): None,
    ("POST", "/api/auth/totp/disable"): None,
    ("POST", "/api/auth/two-step/recovery-codes"): None,
    ("POST", "/api/auth/recovery"): {"email": "me@example.com"},
    ("DELETE", "/api/auth/recovery"): None,
    ("POST", "/api/auth/users"): {"username": "newadmin", "password": "a-long-password-1", "is_admin": True},
    ("POST", "/api/auth/users/{username}/admin"): {"is_admin": True},
    ("POST", "/api/auth/users/{username}/password"): {"new_password": "another-password-1"},
    ("POST", "/api/phone/pair/start"): None,
    ("DELETE", "/api/auth/users/{username}"): None,
    ("DELETE", "/api/phone/devices/{device_id}"): None,
    ("POST", "/api/email/accounts"): {"email": "me@example.com", "password": "mail-password", "imap_host": "imap.example.com",
                                      "imap_port": 993, "smtp_host": "smtp.example.com", "smtp_port": 465},
    ("PATCH", "/api/email/accounts/{account_id}"): {"send_enabled": True},
    ("DELETE", "/api/email/accounts/{account_id}"): None,
}


def _asks_for_proof(route) -> bool:
    """Does this route's handler, or a dependency it runs, call require_recent_auth?"""
    import inspect

    def walk(dependant):
        yield dependant.call
        for sub in dependant.dependencies:
            yield from walk(sub)
    return any("require_recent_auth" in inspect.getsource(call) for call in walk(route.dependant) if call is not None)


class SensitiveRoutesNeedProofTests(Base):
    REFUSAL = "Confirm your password and authenticator code, if enabled, to continue."

    def sensitive_routes(self):
        from core import route_access
        found = {(m, p): r for m, p, r in _served(app)
                 if route_access.classify(re.sub(r"\{[^}/]+\}", "x", p), m) == route_access.REMOTE_SENSITIVE}
        return [(m, p, found[(m, p)]) for m, p in sorted(found, key=lambda k: (k[1], k[0]))]

    def test_every_sensitive_route_is_covered(self):
        routes = self.sensitive_routes()
        self.assertGreaterEqual(len(routes), len(SENSITIVE_REQUESTS))
        self.assertEqual({(m, p) for m, p, _ in routes}, set(SENSITIVE_REQUESTS),
                         "a remote_sensitive route needs a line in SENSITIVE_REQUESTS (and a require_recent_auth in its handler)")

    def test_every_sensitive_handler_asks_for_the_proof(self):
        for method, path, route in self.sensitive_routes():
            self.assertTrue(_asks_for_proof(route), f"{method} {path}")

    def test_without_a_fresh_proof_the_public_address_refuses_every_sensitive_route(self):
        totp = self.make_owner()
        client, signed = self.public_sign_in(totp)
        self.assertEqual(signed.status_code, 200, signed.text)
        auth_manager.create_user("ghost", "ghost-password-1")
        before = json.dumps(auth_manager._users, sort_keys=True, default=str)
        from unittest.mock import patch as _patch
        from core import host_features
        real = host_features.enabled
        flagged = _patch.object(host_features, "enabled", side_effect=lambda n: True if n == "two_step_signin" else real(n))
        flagged.start()   # the flagged sensitive routes (two-step sign-in's new codes) answer as when turned on
        self.addCleanup(flagged.stop)
        for method, path, _ in self.sensitive_routes():
            url = path.replace("{username}", "ghost").replace("{device_id}", "d_" + "0" * 24).replace("{account_id}", "acct1")
            body = SENSITIVE_REQUESTS[(method, path)]
            for label, headers in (("no proof", {}), ("a made-up proof", {"X-Kairos-Reauth": "x" * 43}),
                                   ("an empty proof", {"X-Kairos-Reauth": ""})):
                with self.subTest(route=f"{method} {path}", sent=label):
                    answer = client.request(method, url, json=body, headers=headers)
                    self.assertEqual(answer.status_code, 403, answer.text)
                    self.assertEqual(answer.json()["detail"], self.REFUSAL)
        self.assertEqual(json.dumps(auth_manager._users, sort_keys=True, default=str), before, "nothing changed")
        self.assertNotIn("newadmin", auth_manager._users["users"])

    def test_a_signed_out_caller_gets_no_way_round(self):
        totp = self.make_owner()
        client, signed = self.public_sign_in(totp)
        self.assertEqual(signed.status_code, 200, signed.text)
        for method, path, _ in self.sensitive_routes():
            with self.subTest(route=f"{method} {path}"):
                anonymous = tunnel_client().request(method, path.replace("{username}", "ghost").replace("{device_id}", "d_" + "0" * 24)
                                                    .replace("{account_id}", "acct1"),
                                                    json=SENSITIVE_REQUESTS[(method, path)])
                self.assertIn(anonymous.status_code, (401, 403))

    def test_a_proof_is_good_once_and_only_for_its_own_session(self):
        totp = self.make_owner()
        client, signed = self.public_sign_in(totp)
        self.assertEqual(signed.status_code, 200, signed.text)
        proof = self.proof(client, totp)
        other, signed_again = self.public_sign_in(totp, client=tunnel_client())
        self.assertEqual(signed_again.status_code, 200, signed_again.text)
        elsewhere = other.post("/api/phone/pair/start", headers=proof)
        self.assertEqual(elsewhere.status_code, 403, "another session cannot spend this session's proof")
        first = client.post("/api/phone/pair/start", headers=proof)
        self.assertEqual(first.status_code, 200, first.text)
        again = client.post("/api/phone/pair/start", headers=proof)
        self.assertEqual(again.status_code, 403, "a proof is spent by the request that uses it")

    def test_the_proof_routes_themselves_are_not_sensitive(self):
        from core import route_access
        for method, path in (("POST", "/api/auth/reauth"), ("GET", "/api/auth/recovery"), ("POST", "/api/auth/recovery/confirm"),
                             ("POST", "/api/auth/totp/confirm"), ("POST", "/api/phone/token/rotate"), ("GET", "/api/phone/identity")):
            self.assertIn(route_access.classify(path, method), (route_access.REMOTE_ACCOUNT, route_access.PUBLIC), f"{method} {path}")
            self.assertTrue(route_access.allowed_on_tunnel(path, method), f"{method} {path}")
        self.assertEqual(route_access.classify("/api/auth/users/x/machine-access", "PUT"), route_access.DESKTOP_ONLY)


# -- loopback, Tailscale and the desktop window are unchanged ----------------------------------------------------

class ForgeUnlockTests(Base):
    """David 2026-12-13: Forge works on the public address once this browser session confirms its password and code."""

    def test_forge_is_locked_until_this_session_confirms_it(self):
        totp = self.make_owner()
        client, signed = self.public_sign_in(totp)
        self.assertEqual(signed.status_code, 200, signed.text)
        locked = client.get("/api/forge/projects")
        self.assertEqual(locked.status_code, 403)
        self.assertEqual(locked.headers.get("x-kairos-locked"), "forge")
        self.assertEqual(client.post("/api/forge/remote-unlock").status_code, 403, "the unlock itself needs the proof")
        self.assertEqual(client.post("/api/forge/remote-unlock", headers={"X-Kairos-Reauth": "x" * 43}).status_code, 403)
        opened = client.post("/api/forge/remote-unlock", headers=self.proof(client, totp))
        self.assertEqual(opened.status_code, 200, opened.text)
        self.assertNotEqual(client.get("/api/forge/projects").status_code, 403)
        # Another session of the same account is still locked.
        other, again = self.public_sign_in(totp, client=tunnel_client())
        self.assertEqual(again.status_code, 200, again.text)
        self.assertEqual(other.get("/api/forge/projects").headers.get("x-kairos-locked"), "forge")
        # The machine settings stay at this computer, unlocked or not.
        self.assertEqual(client.put("/api/forge/terminal/settings", json={"enabled": True}).json()["detail"],
                         route_access.DESKTOP_ONLY_MESSAGE)
        self.assertFalse(settings_store.get_setting("forge_terminal_remote"))
        # 30 idle minutes, and it locks again.
        from core import auth as auth_module
        later = time.monotonic() + auth_module.FORGE_UNLOCK_IDLE_SECONDS + 1
        with patch.object(auth_module.time, "monotonic", return_value=later):
            self.assertEqual(client.get("/api/forge/projects").headers.get("x-kairos-locked"), "forge")

    def test_the_gate_reads_the_cookie_the_way_the_app_does(self):
        """Security review 2026-12-13: a quoted, padded or repeated session cookie must not read one way at the gate
        and another way in the app (it let a second session ride on an unlocked one, and skipped the two-step rule)."""
        S, T = "s" * 43, "t" * 43
        name = "__Host-" + SESSION_COOKIE_NAME
        for header, expected in ((f"{name}={S}; {name} ={T}", T), (f'{name}="{T}"', T), (f"{name}={S}; {name}= {T}", T),
                                 (f"{name}={S}; other=1", S)):
            with self.subTest(header=header):
                rebuilt = remote_tunnel._inbound_cookies([header.encode()])
                self.assertEqual(remote_tunnel._session_of(rebuilt), expected)
                self.assertEqual(rebuilt.decode().count(SESSION_COOKIE_NAME), 1, "the app sees one session cookie")
        self.assertIsNone(remote_tunnel._inbound_cookies([f'{name}="a b"'.encode()]), "no value with a space gets through")

    def test_an_admin_without_two_step_cannot_slip_in_with_a_quoted_cookie(self):
        self.make_owner(two_step=False)
        session = auth_manager.create_session("david")
        client = tunnel_client()
        answer = client.get("/api/auth/status", headers={"cookie": f'__Host-{SESSION_COOKIE_NAME}="{session}"'})
        self.assertIsNone(answer.json().get("username"), "the two-step rule still drops it")

    def test_only_an_admins_session_is_asked_to_unlock(self):
        totp = self.make_owner()
        auth_manager.create_user("pat", "pat-password-11")
        pat = tunnel_client()
        pat.cookies.set("__Host-" + SESSION_COOKIE_NAME, auth_manager.create_session("pat"), domain=PUBLIC)
        refused = pat.get("/api/forge/projects")
        self.assertEqual(refused.status_code, 403)
        self.assertIsNone(refused.headers.get("x-kairos-locked"), "a non-admin is never asked for a password here")
        self.assertEqual(refused.json()["detail"], route_access.DESKTOP_ONLY_MESSAGE)
        # A paired device's token never reaches the Forge here, even beside an unlocked admin cookie.
        client, _ = self.public_sign_in(totp)
        self.assertEqual(client.post("/api/forge/remote-unlock", headers=self.proof(client, totp)).status_code, 200)
        with_device = client.get("/api/forge/sessions", headers={"Authorization": "Bearer kph_" + "x" * 40})
        self.assertEqual(with_device.status_code, 403)
        self.assertEqual(with_device.json()["detail"], route_access.DESKTOP_ONLY_MESSAGE)

    def test_background_polls_do_not_keep_it_open_and_a_role_change_ends_it(self):
        totp = self.make_owner()
        client, _ = self.public_sign_in(totp)
        self.assertEqual(client.post("/api/forge/remote-unlock", headers=self.proof(client, totp)).status_code, 200)
        from core import auth as auth_module
        start = time.monotonic()
        with patch.object(auth_module.time, "monotonic", return_value=start + 20 * 60):
            self.assertNotEqual(client.get("/api/forge/projects").status_code, 403)
        with patch.object(auth_module.time, "monotonic", return_value=start + auth_module.FORGE_UNLOCK_IDLE_SECONDS + 5):
            self.assertEqual(client.get("/api/forge/projects").headers.get("x-kairos-locked"), "forge",
                             "reads alone never extend the 30 minutes")
        client.post("/api/forge/remote-unlock", headers=self.proof(client, totp))
        auth_manager.create_user("second", "second-password-1", is_admin=True)
        auth_manager.set_admin("david", False)
        auth_manager.set_admin("david", True)
        self.assertEqual(client.get("/api/forge/projects").headers.get("x-kairos-locked"), "forge")

    def test_a_forge_sessions_turn_and_approvals_need_the_unlock_too(self):
        """Security re-check 2026-12-13: a Forge session's agent runs through /api/chat and /api/permissions, not
        /api/forge, so those check the unlock for Forge's own sessions and approvals."""
        from types import SimpleNamespace
        from core import permissions
        from services import chat_live
        totp = self.make_owner()
        client, _ = self.public_sign_in(totp)
        patch.object(chat_live, "require_session", return_value={"id": "s1", "forge": {"project_id": "p1"}, "owner_user": "david"}).start()
        patch.object(chat_live, "start", return_value={"started": True}).start()
        waiting = SimpleNamespace(surface="forge-git:s1", tool="git", arguments={}, background=False, owner="david",
                                  kind="approval", choices=[{"id": "allow", "behavior": "allow"}])
        patch.object(permissions, "pending_request", return_value=waiting).start()
        patch.object(permissions, "answer", return_value=True).start()
        turn = {"session_id": "s1", "message": "run the build"}
        for method, path, body in (("post", "/api/chat/live", turn), ("post", "/api/chat", turn), ("post", "/api/chat/stream", turn),
                                   ("post", "/api/permissions/r1/answer", {"choice": "allow"})):
            with self.subTest(path=path):
                locked = getattr(client, method)(path, json=body)
                self.assertEqual(locked.status_code, 403, locked.text)
                self.assertEqual(locked.headers.get("x-kairos-locked"), "forge")
        self.assertEqual(client.post("/api/forge/remote-unlock", headers=self.proof(client, totp)).status_code, 200)
        opened = client.post("/api/chat/live", json=turn)
        self.assertIsNone(opened.headers.get("x-kairos-locked"), opened.text)
        self.assertIsNone(client.post("/api/permissions/r1/answer", json={"choice": "allow"}).headers.get("x-kairos-locked"))

    def test_an_ordinary_chat_never_asks_for_the_forge_unlock(self):
        from services import chat_live
        totp = self.make_owner()
        client, _ = self.public_sign_in(totp)
        patch.object(chat_live, "require_session", return_value={"id": "c1", "owner_user": "david"}).start()
        patch.object(chat_live, "start", return_value={"started": True}).start()
        reply = client.post("/api/chat/live", json={"session_id": "c1", "message": "hello"})
        self.assertIsNone(reply.headers.get("x-kairos-locked"), reply.text)

    def test_signing_out_ends_the_unlock(self):
        totp = self.make_owner()
        client, _ = self.public_sign_in(totp)
        self.assertEqual(client.post("/api/forge/remote-unlock", headers=self.proof(client, totp)).status_code, 200)
        auth_manager.drop_sessions("david")
        self.assertIn(client.get("/api/forge/projects").status_code, (401, 403))

    def test_the_sidebar_lists_installed_tabs_on_the_public_address(self):
        totp = self.make_owner()
        client, _ = self.public_sign_in(totp)
        listed = client.get("/api/system/custom-tabs")
        self.assertEqual(listed.status_code, 200, listed.text)
        self.assertIsInstance(listed.json(), list)
        self.assertEqual(client.post("/api/system/custom-tabs/x/enabled", json={"enabled": False}).json()["detail"],
                         route_access.DESKTOP_ONLY_MESSAGE)


class UnchangedTests(Base):
    def test_loopback_sign_in_keeps_its_cookies_and_headers(self):
        self.make_owner(two_step=False)
        client = local_client()
        answer = client.post("/api/auth/login", json={"username": "david", "password": "first-password"})
        self.assertEqual(answer.status_code, 200)
        cookies = answer.headers.get_list("set-cookie")
        names = sorted(c.split("=", 1)[0] for c in cookies)
        self.assertEqual(names, sorted([DEVICE_COOKIE_NAME, SESSION_COOKIE_NAME, "kairos_accounts"]))
        self.assertFalse(any("secure" in [p.strip().lower() for p in c.split(";")] for c in cookies),
                         "plain http on loopback: no Secure flag, as before")
        self.assertEqual(client.get("/api/auth/status").json()["username"], "david")
        self.assertNotIn("cache-control", client.get("/api/health").headers, "no blanket no-store off the tunnel")
        self.assertIsNone(client.get("/api/auth/status").headers.get("cache-control"))

    def test_the_owner_at_this_computer_is_never_locked_by_name(self):
        self.make_owner(two_step=False)
        for n in range(auth_routes.LOGIN_TRIES_PER_USERNAME):
            tunnel_client(ip=f"203.0.113.{n + 1}").post("/api/auth/login", json={"username": "david", "password": "nope"})
        self.assertEqual(local_client().post("/api/auth/login", json={"username": "david", "password": "first-password"}).status_code, 200)

    def test_the_tailscale_listener_serves_the_app_without_the_gate(self):
        """core/remote_access.py hands uvicorn the app itself: no tunnel mark, no cookie renaming there."""
        import inspect
        from core import remote_access
        source = inspect.getsource(remote_access._start_listener)
        self.assertIn("fastapi_app,", source)
        self.assertNotIn("TunnelGate", source)
        tailnet = TestClient(app, base_url="https://box.tail1234.ts.net:8422", client=("100.101.102.103", 5000))
        self.make_owner(two_step=False)
        answer = tailnet.post("/api/auth/login", json={"username": "david", "password": "first-password"})
        self.assertEqual(answer.status_code, 200, "an admin without two-step still signs in over Tailscale")
        self.assertIn(SESSION_COOKIE_NAME + "=", answer.headers["set-cookie"])
        self.assertNotIn("__Host-", answer.headers["set-cookie"])

    def test_accounts_off_desktop_window_is_untouched(self):
        settings_store.update_settings(auth_enabled=False)
        with patch.object(auth_module, "UI_SECRET", "window-secret"):
            window = local_client()
            window.cookies.set(auth_module.UI_COOKIE_NAME, "window-secret")
            self.assertEqual(window.get("/api/auth/status").json()["username"], auth_module.SINGLE_USER)
            self.assertIsNone(local_client().get("/api/auth/status").json()["username"])
            self.assertEqual(tunnel_client().get("/api/auth/status").status_code, 503, "and never on the public address")


# -- security review M1, M3, M4, M5: host, size, concurrency, logs, the desktop sign-in --------------------------------

def raw_scope(path="/api/health", method="GET", headers=None, query=b""):
    base = [(b"host", PUBLIC.encode()), (b"cf-connecting-ip", STRANGER.encode()), (b"sec-fetch-site", b"same-origin"),
            (b"origin", ORIGIN.encode())]
    return {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": method, "scheme": "http", "path": path,
            "raw_path": path.encode(), "query_string": query, "root_path": "", "headers": headers if headers is not None else base,
            "client": ("127.0.0.1", 1), "server": ("127.0.0.1", 8423)}


async def drive(gate, scope, chunks=(b"",), gap=0.0):
    """Run one request through the gate at the ASGI level; answers (status, headers, body)."""
    queue = list(chunks)
    sent = []

    async def receive():
        if gap:
            await asyncio.sleep(gap)
        if queue:
            body = queue.pop(0)
            return {"type": "http.request", "body": body, "more_body": bool(queue)}
        return {"type": "http.disconnect"}

    async def send(message):
        sent.append(message)

    await gate(scope, receive, send)
    start = next((m for m in sent if m["type"] == "http.response.start"), {"status": None, "headers": []})
    return start["status"], dict((k.decode(), v.decode()) for k, v in start["headers"]), b"".join(m.get("body", b"") for m in sent if m["type"] == "http.response.body")


class HostTests(Base):
    """M1: exactly one valid Host, among the addresses this install serves; the app sees the normalised name."""

    def setUp(self):
        super().setUp()
        self.make_owner()
        self.seen = []

        async def recording(scope, receive, send):
            self.seen.append(scope)
            await echo_app(scope, receive, send)

        self.gate = remote_tunnel.TunnelGate(recording, hosts=[PUBLIC])

    def ask(self, host_headers):
        headers = [(n, v) for n, v in raw_scope()["headers"] if n != b"host"] + [(b"host", h.encode()) for h in host_headers]
        return asyncio.run(drive(self.gate, raw_scope("/api/notes", headers=headers)))

    def test_the_configured_host_is_served_in_any_spelling_and_the_app_sees_it_normalised(self):
        for spelling in (PUBLIC, PUBLIC.upper(), PUBLIC + ".", PUBLIC + ":443"):
            self.seen.clear()
            status, _, body = self.ask([spelling])
            self.assertEqual(status, 200, spelling)
            host = [v for n, v in self.seen[0]["headers"] if n == b"host"]
            self.assertEqual(host, [PUBLIC.encode()], f"the app sees the configured name, not {spelling!r}")

    def test_another_host_none_or_several_or_a_malformed_one_is_refused_and_not_echoed(self):
        for hosts in (["evil.kairos-agents.com"], [PUBLIC + ":8423"], ["127.0.0.1"], ["[::1]"], [""], [], [PUBLIC, PUBLIC],
                      [PUBLIC, "evil.example.com"], [PUBLIC + "@evil.example.com"], [PUBLIC + "/x"], ["bad host.example.com"]):
            self.seen.clear()
            status, _, body = self.ask(hosts)
            self.assertEqual(status, 421, hosts)
            self.assertEqual(self.seen, [], f"the app was never reached for {hosts}")
            self.assertNotIn(b"evil", body)

    def test_with_no_authorized_host_nothing_is_served(self):
        gate = remote_tunnel.TunnelGate(echo_app, hosts=[])
        self.assertEqual(asyncio.run(drive(gate, raw_scope("/api/notes")))[0], 421)

    def test_the_authorized_host_comes_from_the_installs_saved_address(self):
        from core import remote_address
        with tempfile.TemporaryDirectory() as folder:
            state = Path(folder) / "remote_address.json"
            with patch.object(remote_address, "STATE_FILE", str(state)):
                remote_tunnel._hosts_cache = (None, frozenset())
                self.assertEqual(remote_tunnel.authorized_hosts(), frozenset(), "no file, no address")
                state.write_text(json.dumps({"hostname": "David-K7Q2.Kairos-Agents.com."}))
                self.assertEqual(remote_tunnel.authorized_hosts(), frozenset({PUBLIC}))
                state.write_text(json.dumps({"hostname": "other-1234.kairos-agents.com"}))
                self.assertEqual(remote_tunnel.authorized_hosts(), frozenset({"other-1234.kairos-agents.com"}), "a change is seen")
                state.write_text("{not json")
                self.assertEqual(remote_tunnel.authorized_hosts(), frozenset(), "an unreadable file authorizes nothing")
            remote_tunnel._hosts_cache = (None, frozenset())

    def test_the_websocket_origin_check_uses_the_configured_name(self):
        scope = raw_scope("/api/agent-calls/c1/realtime")
        scope["type"] = "websocket"
        scope["scheme"] = "ws"
        scope["headers"] = [(b"host", PUBLIC.upper().encode()), (b"cf-connecting-ip", STRANGER.encode()), (b"origin", ORIGIN.encode())]
        closed = []

        async def go():
            async def receive():
                return {"type": "websocket.connect"}

            async def send(message):
                closed.append(message)

            await self.gate(scope, receive, send)

        asyncio.run(go())
        self.assertFalse([m for m in closed if m["type"] == "websocket.close" and m.get("code") == 1008], "a right Origin in another spelling of the host")

    def test_public_origin_is_built_from_the_configured_host(self):
        self.ask([PUBLIC.upper()])
        self.assertEqual(remote_tunnel.public_origin(self.seen[0]), ORIGIN)
        self.assertIsNone(remote_tunnel.public_origin({"type": "http"}))


class SizeAndConcurrencyTests(Base):
    """M3: an outer body limit (streamed bodies too) with route allowances, and a limit on what is open at once."""

    def setUp(self):
        super().setUp()
        self.make_owner()
        self.reads = []

        async def reader(scope, receive, send):
            total = 0
            while True:
                message = await receive()
                if message["type"] == "http.disconnect":
                    raise RuntimeError("the sender went away")
                total += len(message.get("body", b""))
                self.reads.append(total)
                if not message.get("more_body"):
                    break
            await send({"type": "http.response.start", "status": 200, "headers": [(b"content-type", b"text/plain")]})
            await send({"type": "http.response.body", "body": str(total).encode()})

        self.gate = remote_tunnel.TunnelGate(reader, hosts=[PUBLIC])

    def post(self, path, chunks, declared=None):
        headers = raw_scope()["headers"] + ([(b"content-length", str(declared).encode())] if declared is not None else [])
        return asyncio.run(drive(self.gate, raw_scope(path, "POST", headers), chunks))

    def test_a_declared_size_over_the_limit_is_refused_before_a_byte_is_read(self):
        status, headers, body = self.post("/api/notes", [b"x"], declared=tunnel_guard_limit("/api/notes") + 1)
        self.assertEqual(status, 413)
        self.assertEqual(self.reads, [], "nothing was read")
        self.assertEqual(self.post("/api/notes", [b"x"], declared="abc")[0], 413, "a length that is not a number")

    def test_a_streamed_body_with_no_declared_size_is_stopped_at_the_limit(self):
        limit = tunnel_guard_limit("/api/notes")
        chunks = [b"x" * (1024 * 1024)] * 8
        status, headers, body = self.post("/api/notes", chunks)
        self.assertEqual(status, 413)
        self.assertLessEqual(max(self.reads or [0]), limit + 1024 * 1024, "it stopped reading soon after the limit")
        self.assertTrue(headers["x-request-id"])
        self.assertEqual(headers["cache-control"], "no-store")

    def test_a_body_inside_the_limit_gets_through(self):
        status, _, body = self.post("/api/notes", [b"x" * 1000, b"y" * 1000], declared=2000)
        self.assertEqual((status, body), (200, b"2000"))

    def test_speech_and_documents_get_their_own_larger_allowance(self):
        self.assertEqual(tunnel_guard_limit("/api/speech/transcribe", "POST"), 26 * 1024 * 1024)
        self.assertEqual(tunnel_guard_limit("/api/chat/attachments", "POST"), 26 * 1024 * 1024)
        self.assertGreater(tunnel_guard_limit("/api/speech/transcribe", "POST"), tunnel_guard_limit("/api/notes", "POST"))
        self.assertEqual(self.post("/api/speech/transcribe", [b"a" * 1000], declared=20 * 1024 * 1024)[0], 200,
                         "20 MiB of audio is inside the speech allowance")
        self.assertEqual(self.post("/api/notes", [b"a"], declared=20 * 1024 * 1024)[0], 413)
        self.assertEqual(self.post("/api/triggers/t1", [b"a"], declared=3 * 1024 * 1024)[0], 413, "a public webhook gets only the small one")

    def test_a_caller_holding_too_many_open_is_told_to_wait_and_the_places_come_back(self):
        from core import remote_tunnel as rt
        gate_open = threading.Event()

        async def slow(scope, receive, send):
            while not gate_open.is_set():
                await asyncio.sleep(0.01)
            await send({"type": "http.response.start", "status": 200, "headers": []})
            await send({"type": "http.response.body", "body": b"ok"})

        gate = remote_tunnel.TunnelGate(slow, hosts=[PUBLIC])

        async def scenario():
            first = asyncio.ensure_future(drive(gate, raw_scope("/api/notes")))
            second = asyncio.ensure_future(drive(gate, raw_scope("/api/notes")))
            await asyncio.sleep(0.1)
            third = await drive(gate, raw_scope("/api/notes"))
            other_caller = asyncio.ensure_future(drive(gate, raw_scope("/api/notes", headers=[
                (n, b"198.51.100.9" if n == b"cf-connecting-ip" else v) for n, v in raw_scope()["headers"]])))
            await asyncio.sleep(0.1)
            gate_open.set()
            return third, await first, await second, await other_caller

        with patch.object(rt, "_http_open", tunnel_guard.Occupancy(2, 10)):
            third, first, second, other = asyncio.run(scenario())
            self.assertEqual((first[0], second[0], other[0]), (200, 200, 200))
            self.assertEqual(third[0], 503)
            self.assertEqual(third[1]["retry-after"], "2")
            self.assertEqual(rt._http_open.open, 0, "every place was given back")
            self.assertEqual(asyncio.run(drive(gate, raw_scope("/api/notes")))[0], 200)

    def test_the_total_is_limited_too(self):
        occupancy = tunnel_guard.Occupancy(100, 2)
        places = [occupancy.enter("a"), occupancy.enter("b")]
        self.assertIsNone(occupancy.enter("c"))
        occupancy.leave(places[0])
        self.assertIsNotNone(occupancy.enter("c"))

    def test_a_body_read_by_a_webhook_is_bounded_as_it_streams(self):
        class Fake:
            headers = {}

            def __init__(self, chunks):
                self.chunks, self.pulled = chunks, 0

            async def stream(self):
                for chunk in self.chunks:
                    self.pulled += 1
                    yield chunk

        fake = Fake([b"x" * 600_000] * 10)
        self.assertIsNone(asyncio.run(tunnel_guard.read_limited(fake, 2_000_000)))
        self.assertLessEqual(fake.pulled, 4, "it stopped pulling once the limit was passed, not after reading all ten")
        small = Fake([b"abc", b"def"])
        self.assertEqual(asyncio.run(tunnel_guard.read_limited(small, 100)), b"abcdef")
        declared = Fake([b"x"])
        declared.headers = {"content-length": "5000000"}
        self.assertIsNone(asyncio.run(tunnel_guard.read_limited(declared, 2_000_000)))
        self.assertEqual(declared.pulled, 0, "a declared size over the limit reads nothing")

    def test_the_connector_webhook_and_trigger_routes_use_the_bounded_read(self):
        import inspect
        from routes import connector_routes, trigger_routes
        for module in (connector_routes, trigger_routes):
            source = inspect.getsource(module)
            self.assertIn("tunnel_guard.read_limited", source)
            self.assertNotIn("await request.body()", source)

    def test_password_checks_and_mail_run_off_the_event_loop(self):
        calls = []

        async def spy(function, *args, **kwargs):
            calls.append(getattr(function, "__name__", str(function)))
            return function(*args, **kwargs)

        with patch.object(auth_routes, "run_in_threadpool", spy):
            auth_manager.create_user("member", "member-password-1")
            local_client().post("/api/auth/login", json={"username": "member", "password": "member-password-1"})
        self.assertIn("verify_password", calls)


def tunnel_guard_limit(path, method="POST"):
    return tunnel_guard.body_limit(method, path)


class AccessLogTests(Base):
    """M4: no query string, credential or raw path in the tunnel's logs, and no default uvicorn access log."""

    def setUp(self):
        super().setUp()
        self.make_owner()
        logging.disable(logging.NOTSET)
        self.addCleanup(logging.disable, logging.CRITICAL)
        self.records = []

        class Catch(logging.Handler):
            def emit(handler, record):
                self.records.append(record.getMessage())

        self.handler = Catch(level=logging.DEBUG)
        for name in ("kairos.tunnel.access", "core.remote_tunnel"):
            logging.getLogger(name).addHandler(self.handler)
            logging.getLogger(name).setLevel(logging.DEBUG)
            self.addCleanup(logging.getLogger(name).removeHandler, self.handler)
        self.gate = remote_tunnel.TunnelGate(echo_app, hosts=[PUBLIC])

    def test_the_access_line_has_the_id_the_route_the_status_and_the_time_and_nothing_secret(self):
        secret = "S3cretCapability9f8e7d6c"
        status, headers, _ = asyncio.run(drive(self.gate, raw_scope(f"/api/triggers/{secret}", "POST",
                                                                    raw_scope()["headers"], query=f"token={secret}&x=1".encode())))
        line = next(r for r in self.records if r.startswith("tunnel req="))
        self.assertIn(headers["x-request-id"], line)
        self.assertIn("POST /api/triggers/{} -> 200", line)
        self.assertRegex(line, r"\d+ms")
        self.assertNotIn(secret, "\n".join(self.records))
        self.assertNotIn("token=", "\n".join(self.records))

    def test_a_refused_request_is_logged_by_shape_too(self):
        secret = "AbCdEf0123456789SeCrEt"
        asyncio.run(drive(self.gate, raw_scope(f"/api/system/new-thing/{secret}", "GET", query=b"k=" + secret.encode())))
        asyncio.run(drive(self.gate, raw_scope(f"/not-served/{secret}", "GET")))
        text = "\n".join(self.records)
        self.assertNotIn(secret, text)
        self.assertTrue(any("403" in r or "404" in r for r in self.records))

    def test_log_path_keeps_words_and_drops_everything_else(self):
        self.assertEqual(tunnel_guard.log_path("/api/sessions/s_12ab/messages"), "/api/sessions/{}/messages")
        self.assertEqual(tunnel_guard.log_path("/api/bot-webhooks/in/abc123/TOKEN"), "/api/bot-webhooks/in/{}/{}")
        self.assertEqual(tunnel_guard.log_path("/generated-files/report.pdf?sig=zzz"), "/generated-files/{}")
        self.assertEqual(tunnel_guard.log_path("/api/x\r\nforged line"), "/api/{}")
        self.assertEqual(tunnel_guard.log_path("/raw", template="/api/sessions/{session_id}"), "/api/sessions/{session_id}")

    def test_the_listener_turns_the_uvicorn_access_log_off(self):
        import uvicorn
        made = []
        real = uvicorn.Config

        def spy(*args, **kwargs):
            made.append(kwargs)
            return real(*args, **kwargs)

        async def go():
            with patch.object(uvicorn, "Config", spy):
                result = await remote_tunnel.start(port=free_port(), app=echo_app)
                await remote_tunnel.stop()
            return result

        loop = asyncio.new_event_loop()
        try:
            self.assertTrue(loop.run_until_complete(go())["ok"])
        finally:
            loop.close()
        self.assertEqual(made[0]["access_log"], False)


class DesktopSignInThroughTheGate(Base):
    """M5: another computer's Kairos signs in with no Origin and no Sec-Fetch-Site (it is not a page); the gate lets it
    reach the route, which has its own limits, while a cookie route with the same headers is still refused."""

    def test_the_desktop_sign_in_passes_the_cross_site_check_without_browser_headers(self):
        self.make_owner()
        auth_manager.set_desktop_sign_in("david", True)
        bare = tunnel_client(browser=False)
        answer = bare.post("/api/phone/desktop/sign-in", json={"username": "david", "password": "not-it"})
        self.assertEqual(answer.status_code, 401, answer.text)
        self.assertEqual(answer.json()["code"], "wrong", "it reached the route and was judged there")
        refused = bare.post("/api/auth/login", json={"username": "david", "password": "x"})
        self.assertEqual((refused.status_code, refused.json()["detail"]), (403, "This request must come from the Kairos app."))

    def test_the_desktop_sign_in_shares_the_sign_in_pages_limits(self):
        self.make_owner()
        auth_manager.set_desktop_sign_in("david", True)
        bare = tunnel_client(browser=False)
        for _ in range(5):
            bare.post("/api/phone/desktop/sign-in", json={"username": "david", "password": "not-it"})
        locked = bare.post("/api/auth/login", json={"username": "david", "password": "not-it"}, headers={"Sec-Fetch-Site": "same-origin", "Origin": ORIGIN})
        self.assertEqual(locked.status_code, 429, "five wrong passwords here lock the sign-in page's address too")


if __name__ == "__main__":
    unittest.main()
