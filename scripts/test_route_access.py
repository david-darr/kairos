"""Route access classes (security review H3, 2026-12-11): core/route_access.py and the public address's use of it.

- every route the app really serves has a class, so a new route cannot quietly become reachable from the internet;
- the gate refuses desktop-only routes (and a route nobody classified) on the public address, with the app behind it
  untouched, and the same routes still work on the local listener;
- what the browser app and the iPhone app use stays reachable remotely.

No Cloudflare, cloudflared or network is touched.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_route_access.py
"""
import asyncio
import json
import os
import re
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import scripts.no_real_models  # noqa: E402,F401  (a real model's program is refused)

_DATA = tempfile.TemporaryDirectory(prefix="route-access-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ.pop("AUTH_ENABLED", None)

from fastapi import routing
from fastapi.testclient import TestClient

from app import app
from core import remote_tunnel, route_access
from core.route_access import DESKTOP_ONLY, INTERNAL, PUBLIC, REMOTE_ACCOUNT, REMOTE_SENSITIVE

ORIGIN = "https://david-k7q2.kairos-agents.com"


def served_routes() -> set:
    """(method, path template) for every HTTP and websocket route the app serves."""
    found = set()

    def walk(items):
        for item in items:
            if isinstance(item, routing._IncludedRouter):
                walk(item.effective_candidates())
                continue
            route = item if getattr(item, "path", None) else getattr(item, "starlette_route", item)
            if hasattr(route, "routes") and not hasattr(route, "methods"):
                walk(route.routes)
                continue
            path = getattr(route, "path", "")
            if not path:
                continue   # the framework's own empty websocket stub
            methods = (getattr(route, "methods", None) or {"WS"}) - {"HEAD"}
            for method in methods:
                found.add((method, path))
    walk(app.routes)
    return found


def sample(template: str) -> str:
    """A concrete path for a route template."""
    return re.sub(r"\{[^}:]+:path\}", "a/b", re.sub(r"\{[^}/]+\}", "x", template))


async def ok_app(scope, receive, send):
    """Stands in for the app behind the gate: any request that gets through answers 200."""
    if scope["type"] == "websocket":
        await receive()
        await send({"type": "websocket.accept"})
        await send({"type": "websocket.close", "code": 1000})
        return
    body = b'{"through": true}'
    await send({"type": "http.response.start", "status": 200,
                "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())]})
    await send({"type": "http.response.body", "body": body})


def tunnel_client(inner=ok_app) -> TestClient:
    return TestClient(remote_tunnel.TunnelGate(inner, hosts=[ORIGIN.removeprefix("https://")]), base_url=ORIGIN,
                      headers={"CF-Connecting-IP": "203.0.113.7", "Sec-Fetch-Site": "same-origin", "Origin": ORIGIN})


class EveryRouteIsClassified(unittest.TestCase):
    def test_no_route_the_app_serves_is_unclassified(self):
        routes = served_routes()
        self.assertGreater(len(routes), 1000, "the walk should find the app's whole API")
        missing = sorted(f"{m} {p}" for m, p in routes if route_access.classify(sample(p), m) is None)
        self.assertEqual(missing, [], "classify these in core/route_access.py (they are desktop-only until then)")

    def test_a_route_nobody_named_is_desktop_only(self):
        self.assertIsNone(route_access.classify("/api/brand-new-admin-thing", "POST"))
        self.assertEqual(route_access.effective_class("/api/brand-new-admin-thing", "POST"), DESKTOP_ONLY)
        self.assertFalse(route_access.allowed_on_tunnel("/api/brand-new-admin-thing", "GET"))
        # an unknown sub-route of a prefix that has only explicit entries
        for path, method in (("/api/system/new-admin-thing", "POST"), ("/api/settings/new-thing", "POST"),
                             ("/api/integrations/new-thing", "POST"), ("/api/auth/new-thing", "POST")):
            self.assertIsNone(route_access.classify(path, method), f"{method} {path}")
            self.assertFalse(route_access.allowed_on_tunnel(path, method), f"{method} {path}")

    def test_every_class_is_used_and_known(self):
        used = {route_access.classify(sample(p), m) for m, p in served_routes()}
        self.assertEqual(used, set(route_access.CLASSES))

    def test_the_internal_routes_are_not_served_publicly(self):
        for path in ("/api/tools/x", "/api/internal/desktop/quit-check", "/api/design-render/jobs",
                     "/api/auth/setup", "/api/cli/local-path", "/api/phone/twilio/voice"):
            self.assertEqual(route_access.classify(path, "POST"), INTERNAL, path)
            self.assertTrue(remote_tunnel.refused_path(path), path)


DESKTOP_ONLY_ROUTES = [
    # backup, restore, wipe
    ("GET", "/api/system/backup/export"), ("GET", "/api/system/backup/full"), ("POST", "/api/system/backup/import"),
    ("POST", "/api/system/backup/restore"), ("GET", "/api/system/backup/restore"), ("DELETE", "/api/system/backup/restore"),
    ("POST", "/api/system/wipe"), ("GET", "/api/system/wipe-kinds"),
    ("POST", "/api/bot-lifecycle/backups/export"), ("POST", "/api/bot-lifecycle/backups/restore"),
    # remote-access configuration
    ("GET", "/api/remote/status"), ("POST", "/api/remote/enable"), ("POST", "/api/remote/disable"),
    ("POST", "/api/remote/firewall"), ("POST", "/api/remote/port"), ("POST", "/api/remote/create-account"),
    ("POST", "/api/remote/tunnel/enable"), ("PUT", "/api/remote/tunnel/token"), ("POST", "/api/remote/tunnel/rotate"),
    ("POST", "/api/remote/tunnel/create"),
    # the Forge
    ("GET", "/api/forge/terminal/settings"), ("PUT", "/api/forge/terminal/settings"),
    ("GET", "/api/forge/root"), ("PUT", "/api/forge/root"),
    ("POST", "/api/system/custom-tabs/x/enabled"), ("DELETE", "/api/system/custom-tabs/x"),
    ("GET", "/api/system/custom-tabs/pending-approvals"),
    # software and integration management
    ("POST", "/api/store/install"), ("DELETE", "/api/store/installed/skill/x"), ("POST", "/api/addons/x"),
    ("POST", "/api/skills/install-url"), ("POST", "/api/skills/x/approve"), ("POST", "/api/hooks"),
    ("POST", "/api/integrations/mcp-server"), ("POST", "/api/integrations/api-service"), ("POST", "/api/integrations/rea"),
    ("POST", "/api/integrations/x/check"), ("POST", "/api/integrations/x/oauth/start"),
    ("POST", "/api/mcp-connectors/custom"), ("POST", "/api/bots/mcp"), ("PATCH", "/api/connectors/x"),
    ("POST", "/api/system/custom-tabs/x/approve"), ("POST", "/api/system/tabs/install"),
    # opening and browsing this computer's folders
    ("POST", "/api/notch/folder"), ("POST", "/api/bot-lifecycle/reports/open-folder"), ("GET", "/api/workspace/browse"),
    ("PUT", "/api/projects/p1/folder"), ("POST", "/api/vault/sync"),
    ("POST", "/api/sessions/s1/workspace/app/start"), ("POST", "/api/sessions/s1/workspace/app/restart"),
    ("POST", "/api/sessions/s1/workspace/app/stop"), ("POST", "/api/sessions/s1/workspace/app/show-window"),
    ("POST", "/api/sessions/s1/workspace"), ("GET", "/api/sessions/s1/workspace/roots"), ("GET", "/api/sessions/s1/workspace/locate"),
    ("POST", "/api/sessions/s1/workspace/terminals"), ("POST", "/api/sessions/s1/workspace/terminals/t1/input"),
    # a chat's repository, folders and files: a commit runs the repository's hooks, which these routes could write
    ("POST", "/api/sessions/s1/workspace/open"), ("DELETE", "/api/sessions/s1/workspace/open"),
    ("POST", "/api/sessions/s1/workspace/reconnect"),
    ("PUT", "/api/sessions/s1/workspace/file"), ("POST", "/api/sessions/s1/workspace/file"),
    ("GET", "/api/sessions/s1/workspace/repo"), ("GET", "/api/sessions/s1/workspace/repo/diff"),
    ("POST", "/api/sessions/s1/workspace/repo/commit"), ("POST", "/api/sessions/s1/workspace/repo/discard"),
    ("POST", "/api/sessions/s1/workspace/repo/discard-all"),
    # machine administration, credentials and execution policy
    ("GET", "/api/system/diagnostics"), ("GET", "/api/system/logs"), ("POST", "/api/computer/o/input"),
    ("GET", "/api/browse/passwords"), ("POST", "/api/browse/passwords/x/reveal"),
    ("PUT", "/api/bots/keys/slot"), ("POST", "/api/bots/logins"), ("POST", "/api/models"),
    ("POST", "/api/model-setup/connections"), ("POST", "/api/settings/extra-allowed-tools"),
    ("POST", "/api/settings/computer-use"), ("PUT", "/api/auth/users/x/machine-access"),
    ("PUT", "/api/auth/account/desktop-sign-in"), ("POST", "/api/cookbook/pull/x"),
]

REMOTE_ROUTES = [
    # chats, calls, Library, notes, calendar
    ("POST", "/api/chat/stream"), ("GET", "/api/sessions"), ("POST", "/api/sessions/s1/messages"),
    ("GET", "/api/sessions/s1/workspace/tree"), ("POST", "/api/agent-calls/c1/opening"),
    # reading a chat's workspace, as the iPhone does
    ("GET", "/api/sessions/s1/workspace/summary"), ("GET", "/api/sessions/s1/workspace/website"),
    ("GET", "/api/sessions/s1/workspace/phone/file"), ("GET", "/api/sessions/s1/workspace/file"),
    ("POST", "/api/sessions/s1/workspace/comments/anchor"), ("POST", "/api/sessions/s1/workspace/comments/check"),
    ("GET", "/api/library/x"), ("POST", "/api/library/share"), ("GET", "/api/notes"), ("POST", "/api/notes"), ("GET", "/api/calendar/events"),
    ("GET", "/api/google/calendar/events"), ("GET", "/api/google/status"), ("GET", "/api/vault/note"), ("GET", "/api/system/status"),
    ("GET", "/api/system/tabs"), ("GET", "/api/settings"), ("POST", "/api/settings/reply-style"),
    ("POST", "/api/integrations/caldav"), ("POST", "/api/integrations/carddav"), ("POST", "/api/integrations/ical"),
    ("POST", "/api/integrations/x/sync"), ("POST", "/api/integrations/sync-all"), ("GET", "/api/integrations/contacts"),
    ("GET", "/api/skills"), ("GET", "/api/hooks"), ("POST", "/api/hooks/pause"), ("POST", "/api/safety/kill-switch"),
    ("GET", "/api/models/choices"), ("GET", "/api/models/tasks-default"), ("GET", "/api/models/quotas"), ("GET", "/api/models/usage"),
    ("POST", "/api/permissions/r1/answer"), ("GET", "/api/rings/pending"),
    # the iPhone app
    ("GET", "/api/phone/session"), ("GET", "/api/phone/home"), ("GET", "/api/phone/tabs"),
    ("GET", "/api/phone/tabs/x/page"), ("POST", "/api/phone/push/register"), ("DELETE", "/api/phone/push/register"),
    ("POST", "/api/phone/push/activity"), ("GET", "/api/phone/outbound"), ("POST", "/api/phone/outbound/c/answer"),
    ("GET", "/api/phone/devices"), ("POST", "/api/notifications/devices"),
    ("GET", "/api/chat/runs"), ("GET", "/api/auth/status"),
    # sign-in and pairing
    ("POST", "/api/auth/login"), ("POST", "/api/auth/forgot-password"), ("POST", "/api/auth/reset-password"),
    ("POST", "/api/auth/logout"), ("POST", "/api/phone/pair/claim"), ("POST", "/api/phone/desktop/sign-in"),
    ("GET", "/api/phone/identity"), ("POST", "/api/phone/token/rotate"),
    ("GET", "/api/health"), ("GET", "/"), ("GET", "/sw.js"), ("GET", "/static/app.js"),
    ("GET", "/generated-images/x.png"), ("WS", "/api/agent-calls/c1/realtime"), ("WS", "/api/devices/tools"),
]


class TheClassesAreRight(unittest.TestCase):
    def test_the_forge_opens_remotely_only_after_an_unlock(self):
        """David 2026-12-13: Forge on the public address behind a password-and-code unlock; its machine settings stay here."""
        for method, path in (("GET", "/api/forge/projects"), ("POST", "/api/forge/sessions/s1/terminals"),
                             ("PUT", "/api/forge/sessions/s1/file"), ("POST", "/api/forge/remote-unlock")):
            self.assertEqual(route_access.classify(path, method), route_access.REMOTE_UNLOCKED, f"{method} {path}")
        self.assertEqual(route_access.classify("/api/system/custom-tabs", "GET"), route_access.REMOTE_ACCOUNT,
                         "the sidebar's list of installed tabs is an account read")

    def test_desktop_only_routes(self):
        for method, path in DESKTOP_ONLY_ROUTES:
            self.assertEqual(route_access.classify(path, method), DESKTOP_ONLY, f"{method} {path}")

    def test_every_write_under_a_chats_workspace_is_desktop_only(self):
        """One added later too. The three left out change nothing on the computer: two read a file for a line note, one
        keeps the chat's own Follow choice."""
        reads = {"comments/anchor", "comments/check", "follow"}
        prefix = "/api/sessions/{session_id}/workspace"
        writes = {(m, p) for m, p in served_routes() if p.startswith(prefix) and m not in ("GET", "WS")}
        self.assertGreater(len(writes), 15)
        opened = {(m, p) for m, p in writes if route_access.classify(sample(p), m) != DESKTOP_ONLY}
        self.assertEqual({p.removeprefix(prefix + "/") for _, p in opened}, reads)
        self.assertEqual(route_access.classify("/api/sessions/s1/workspace/repo/push", "POST"), DESKTOP_ONLY)
        self.assertEqual(route_access.classify("/api/sessions/s1/workspace/something-new", "POST"), DESKTOP_ONLY)

    def test_a_paired_phone_opens_none_of_a_chats_workspace_writes(self):
        from core import phone_devices
        for method, path in DESKTOP_ONLY_ROUTES:
            if "/workspace" not in path or path == "/api/workspace/browse":
                continue
            self.assertFalse(phone_devices.device_may_open(path, method), f"{method} {path}")
            self.assertFalse(phone_devices.device_may_admin(path, method), f"{method} {path}")
            self.assertFalse(phone_devices.device_may_open(path.replace("/workspace", "//workspace") + "/", method), path)
        for method, path in REMOTE_ROUTES:
            if "/workspace/" in path:
                self.assertTrue(phone_devices.device_may_open(path, method), f"{method} {path}")

    def test_remote_routes(self):
        for method, path in REMOTE_ROUTES:
            if path == "/api/chat/runs":
                continue   # named by the iPhone shell but not a route this build serves: unclassified, so refused
            self.assertTrue(route_access.allowed_on_tunnel(path, method), f"{method} {path}")

    def test_the_listed_desktop_routes_exist_or_are_patterns_of_real_ones(self):
        """A route in DESKTOP_ONLY_ROUTES must match a route the app serves, so the list cannot rot."""
        real = served_routes()
        matchers = []
        for method, template in real:
            matchers.append((method, re.compile(re.sub(r"\\\{[^}]+\\\}", "[^/]+", re.escape(template)))))
        for method, path in DESKTOP_ONLY_ROUTES + REMOTE_ROUTES:
            if path in ("/api/chat/runs", "/static/app.js"):
                continue   # not a route of this build / a mounted static folder
            self.assertTrue(any(m == method and rx.fullmatch(path) for m, rx in matchers), f"no such route: {method} {path}")

    def test_every_route_the_phone_files_declare_is_remote_unless_a_provider_hook(self):
        from routes import phone_app_routes, phone_tab_routes
        provider = re.compile(r"/api/phone/(twilio|telnyx)/.*|/api/phone/[^/]+/stream")
        for module in (phone_app_routes, phone_tab_routes):
            for route in module.router.routes:
                for method in (getattr(route, "methods", None) or {"WS"}) - {"HEAD"}:
                    path = sample(route.path)
                    if provider.fullmatch(path) or (method, path) == ("PUT", "/api/phone/push/relay"):
                        continue   # provider hooks are a separate decision; the push relay address is machine config
                    self.assertTrue(route_access.allowed_on_tunnel(path, method), f"{method} {route.path}")

    def test_sensitive_class_passes_the_gate_but_is_distinct(self):
        self.assertEqual(route_access.classify("/api/auth/password", "POST"), REMOTE_SENSITIVE)
        self.assertEqual(route_access.classify("/api/phone/pair/start", "POST"), REMOTE_SENSITIVE)
        self.assertTrue(route_access.allowed_on_tunnel("/api/auth/password", "POST"))
        self.assertEqual(route_access.classify("/api/auth/login", "POST"), PUBLIC)
        self.assertEqual(route_access.classify("/api/notes", "GET"), REMOTE_ACCOUNT)

    def test_a_method_the_rule_does_not_name_falls_through(self):
        # reading the skills list is fine remotely; writing one is software management
        self.assertEqual(route_access.classify("/api/skills", "GET"), REMOTE_ACCOUNT)
        self.assertEqual(route_access.classify("/api/skills", "POST"), DESKTOP_ONLY)
        self.assertEqual(route_access.classify("/api/hooks/pause", "POST"), REMOTE_ACCOUNT)
        self.assertEqual(route_access.classify("/api/hooks/h1/test", "POST"), DESKTOP_ONLY)


class TheGate(unittest.TestCase):
    def setUp(self):
        self.addCleanup(patch.stopall)
        patch.object(remote_tunnel, "accounts_ready", return_value=True).start()

    def test_desktop_only_routes_are_refused_on_the_public_address(self):
        client = tunnel_client()
        for method, path in DESKTOP_ONLY_ROUTES:
            reply = client.request(method, path)
            self.assertEqual(reply.status_code, 403, f"{method} {path}")
            self.assertEqual(reply.json()["detail"], route_access.DESKTOP_ONLY_MESSAGE)

    def test_an_unclassified_route_is_refused_on_the_public_address(self):
        client = tunnel_client()
        for path in ("/api/brand-new-admin-thing", "/api/system/new-thing", "/api/tab-evil/run"):
            self.assertEqual(client.get(path).status_code, 403, path)

    def test_remote_routes_get_through(self):
        client = tunnel_client()
        for method, path in REMOTE_ROUTES:
            if method == "WS" or path == "/api/chat/runs":
                continue
            self.assertEqual(client.request(method, path).status_code, 200, f"{method} {path}")

    def test_the_internal_routes_still_answer_404(self):
        self.assertEqual(tunnel_client().post("/api/tools/x").status_code, 404)

    def test_a_desktop_only_websocket_is_closed(self):
        from starlette.websockets import WebSocketDisconnect
        with self.assertRaises(WebSocketDisconnect):
            with tunnel_client().websocket_connect("/api/phone/x/stream"):
                pass

    def test_the_real_app_through_the_gate_refuses_wipe_and_backup(self):
        client = tunnel_client(app)
        for method, path in (("POST", "/api/system/wipe"), ("GET", "/api/system/backup/full"),
                             ("PUT", "/api/forge/terminal/settings"), ("POST", "/api/remote/tunnel/enable")):
            reply = client.request(method, path)
            self.assertEqual(reply.status_code, 403, path)
            self.assertEqual(reply.json()["detail"], route_access.DESKTOP_ONLY_MESSAGE)

    def test_the_local_listener_still_serves_them(self):
        """No gate on loopback: the route answers for itself (here, accounts off, so the local user is admin)."""
        local = TestClient(app, base_url="http://127.0.0.1:8421", client=("127.0.0.1", 50001))
        for path in ("/api/system/wipe-kinds", "/api/forge/terminal/settings"):
            reply = local.get(path)
            self.assertNotEqual(reply.status_code, 403, path)
            self.assertNotEqual(reply.json().get("detail") if reply.headers.get("content-type", "").startswith("application/json")
                                and isinstance(reply.json(), dict) else None, route_access.DESKTOP_ONLY_MESSAGE, path)
            self.assertLess(reply.status_code, 500, path)


class IntegrationDeleteOnThePublicAddress(unittest.TestCase):
    def test_only_calendar_and_contact_sources_can_be_deleted_remotely(self):
        from core import integrations
        from routes import integrations_routes as routes

        class Req:
            scope = {remote_tunnel.TUNNEL_MARK: remote_tunnel.TUNNEL_VALUE}

        with patch.object(integrations, "get_integration", return_value={"id": "m1", "kind": "mcp_server"}), \
             patch.object(integrations, "delete_integration") as deleted:
            with self.assertRaises(routes.HTTPException) as caught:
                asyncio.run(routes.delete_integration("m1", Req(), "david"))
            self.assertEqual(caught.exception.status_code, 403)
            deleted.assert_not_called()


if __name__ == "__main__":
    unittest.main()
