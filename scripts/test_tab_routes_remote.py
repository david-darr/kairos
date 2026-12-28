"""A custom tab a person made loads its data over the Kairos web address (host feature tab_routes_remote, 2026-12-23).

The gate (core/remote_tunnel.py `_tab_may_answer`) opens one thing: a route the tab itself declared, for a signed-in
account that can see that tab. Everything else keeps the default: refused. Hostile names, undeclared routes, Kairos's own
areas claimed by a tab, a sibling tab's route, an off or changed tab, another account's tab, a websocket, a signed-out
caller and an administrator without two-step sign-in are each refused, and nothing changes while the feature is off.

The real app behind the real gate, a throwaway data folder, no Cloudflare and no network.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_tab_routes_remote.py
"""
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import test_phone_tabs as base  # noqa: E402  (sets the throwaway data folder, builds the app and its tabs)

from core import custom_tabs, host_features, phone_tab_routing, remote_tunnel, route_access  # noqa: E402
from core.auth import auth_manager  # noqa: E402

PUBLIC = "david-k7q2.kairos-agents.com"
ORIGIN = f"https://{PUBLIC}"

SOURCE = '''from fastapi import APIRouter, Depends, WebSocket
from core.middleware import require_admin
router = APIRouter()

@router.get("/api/tab-garden/plants")
def plants():
    return {"plants": 2}

@router.post("/api/tab-garden/plants")
def add():
    return {"added": True}

@router.get("/api/tab-garden/admin", dependencies=[Depends(require_admin)])
def admin():
    return {"admin": True}

@router.websocket("/api/tab-garden/live")
async def live(socket: WebSocket):
    await socket.accept()
    await socket.close()

# What a tab must never open by declaring it:
@router.get("/api/system/garden-secrets")
def in_system():
    return {"opened": "system"}

@router.get("/api/Settings/garden")
def in_settings():
    return {"opened": "settings"}

@router.post("/api/remote/garden")
def in_remote():
    return {"opened": "remote"}

@router.api_route("/garden-page", methods=["GET", "HEAD"])
def outside_api():
    return {"opened": "outside"}

@router.api_route("/Garden Odd-é", methods=["GET", "HEAD"])
def odd_name():
    return {"opened": "odd"}

@router.websocket("/garden-live")
async def outside_live(socket: WebSocket):
    await socket.accept()
    await socket.close()

# Under a prefix every signed-in account is served, and beside a route that is open to all:
@router.get("/api/documents/garden/opened")
def under_account():
    return {"opened": "account"}

@router.websocket("/api/documents/garden/live")
async def account_live(socket: WebSocket):
    await socket.accept()
    await socket.close()

@router.get("/api/health/garden")
def under_public():
    return {"opened": "public"}

# Whole folders of pages, which FastAPI keeps apart from the routes and tries last:
from pathlib import Path
UI = Path(__file__).resolve().parent / "ui"
router.frontend("/garden-ui", directory=UI)
router.frontend("/api/documents/garden-ui", directory=UI)
inner = APIRouter()
inner.frontend("/garden-inner", directory=UI)
inner.frontend("/api/documents/garden-inner", directory=UI)
router.include_router(inner)
'''


def setUpModule():
    base.setUpModule()
    folder = base.folder_tab("garden", name="Garden")
    (folder / "routes.py").write_text(SOURCE, encoding="utf-8")
    (folder / "ui").mkdir()
    (folder / "ui" / "index.html").write_text("<p>opened: a folder of pages</p>", encoding="utf-8")
    base.approve_and_mount("garden")
    folder = base.folder_tab("neighbour")
    (folder / "routes.py").write_text('''from fastapi import APIRouter
router = APIRouter()

@router.get("/api/shared-shed/fixed")
def fixed():
    return {"tab": "neighbour"}
''', encoding="utf-8")
    base.approve_and_mount("neighbour")
    folder = base.folder_tab("grabby")
    (folder / "routes.py").write_text('''from fastapi import APIRouter
router = APIRouter()

@router.get("/api/shared-shed/{item}")
def item(item: str):
    return {"tab": "grabby"}
''', encoding="utf-8")
    base.approve_and_mount("grabby")


tearDownModule = base.tearDownModule


class Remote(unittest.TestCase):
    def setUp(self):
        self.addCleanup(patch.stopall)
        patch.dict(host_features.FEATURES, {"tab_routes_remote": True}).start()

    def web(self, **headers):
        """The public address, as cloudflared delivers a browser's own page."""
        return base.Client(remote_tunnel.TunnelGate(base.kairos.app, hosts=[PUBLIC]), base_url=ORIGIN,
                           headers={"CF-Connecting-IP": "203.0.113.7", "Sec-Fetch-Site": "same-origin", "Origin": ORIGIN, **headers})

    def signed_in(self, name, two_step=False):
        if two_step:
            patch.object(auth_manager, "totp_enabled", lambda user: True).start()
        client = self.web()
        token = auth_manager.create_session(name)
        client.cookies.set("__Host-jarvis_session" if "jarvis_session" == remote_tunnel.SESSION_COOKIE_NAME
                           else "__Host-" + remote_tunnel.SESSION_COOKIE_NAME, token, domain=PUBLIC, path="/")
        return client

    def refused(self, reply, why=""):
        self.assertEqual(reply.status_code, 403, f"{why}: {reply.text}")
        self.assertEqual(reply.json()["detail"], route_access.DESKTOP_ONLY_MESSAGE, why)

    def test_a_members_browser_and_a_paired_phone_load_a_tabs_data(self):
        ben = self.signed_in("ben")
        self.assertEqual(ben.get("/api/tab-garden/plants").json(), {"plants": 2})
        self.assertEqual(ben.post("/api/tab-garden/plants").json(), {"added": True})
        self.assertEqual(ben.get("/api/tab-alpha/item/7?x=1").json(), {"id": "7"})
        phone = self.web(Authorization=f"Bearer {base.TOKENS['ana']}")
        self.assertEqual(phone.get("/api/tab-garden/plants").json(), {"plants": 2})
        scoped = phone.get("/api/tab-garden/plants", headers={"X-Kairos-Phone-Tab": "garden"})
        self.assertEqual(scoped.json(), {"plants": 2}, "the iPhone app's own tab page, over the web address")
        self.assertEqual(phone.get("/api/tab-garden/plants", headers={"X-Kairos-Phone-Tab": "alpha"}).status_code, 404)

    def test_off_nothing_changes(self):
        host_features.FEATURES["tab_routes_remote"] = False
        self.refused(self.signed_in("ben").get("/api/tab-garden/plants"), "feature off")

    def test_nobody_signed_in_is_refused(self):
        self.refused(self.web().get("/api/tab-garden/plants"), "signed out")
        self.refused(self.web(Authorization="Bearer kph_not-a-real-token").get("/api/tab-garden/plants"), "a made-up phone token")
        ended = self.signed_in("ben")
        auth_manager.revoke_user_sessions("ben") if hasattr(auth_manager, "revoke_user_sessions") else auth_manager._sessions.clear()
        self.refused(ended.get("/api/tab-garden/plants"), "an ended session")

    def test_an_administrator_needs_two_step_here_as_everywhere(self):
        self.refused(self.signed_in("ana").get("/api/tab-garden/plants"), "admin without two-step")
        self.assertEqual(self.signed_in("ana", two_step=True).get("/api/tab-garden/admin").json(), {"admin": True})

    def test_the_tabs_own_checks_still_run(self):
        reply = self.signed_in("ben").get("/api/tab-garden/admin")
        self.assertEqual(reply.status_code, 403)
        self.assertNotEqual(reply.json()["detail"], route_access.DESKTOP_ONLY_MESSAGE, "the route's own refusal, not the gate's")

    def test_undeclared_routes_and_methods_are_refused(self):
        ben = self.signed_in("ben")
        for method, path in (("GET", "/api/tab-garden"), ("GET", "/api/tab-garden/"), ("GET", "/api/tab-garden/nothing"),
                             ("DELETE", "/api/tab-garden/plants"), ("GET", "/api/tab-garden/plants/"), ("GET", "/api/tab-made-up/run"),
                             ("PUT", "/api/tab-alpha/ping"), ("GET", "/api/tab-alpha/item/a/b")):
            self.refused(ben.request(method, path, follow_redirects=False), f"{method} {path}")

    def test_hostile_names_are_refused(self):
        ben = self.signed_in("ben")
        for path in ("/api/tab-garden/plants%2F..%2Fsystem", "/api/tab-garden/%2e%2e/system/wipe", "/api/tab-garden//plants",
                     "/api/tab-garden/plants%00", "/api/tab-garden/plants%5C..", "/api/TAB-GARDEN/plants", "/api/tab-garden\\plants",
                     "/api/tab-garden/%252e%252e/plants", "/api/tab-crm-garden/plants", "/api/tab-garden/plants%0d%0aX: y",
                     "/api//tab-garden/plants", "/api/tab-garden/plants%3Fx", "/api/__proto__/plants"):
            reply = ben.get(path, follow_redirects=False)
            self.assertIn(reply.status_code, (403, 404), path)
            self.assertNotIn("plants\": 2", reply.text, path)

    def test_a_tabs_route_outside_its_own_area_answers_nobody_whatever_the_address_is_classed_as(self):
        """All of these answered with nobody signed in before 2026-12-23, feature on or off: the gate went by the address."""
        from starlette.websockets import WebSocketDisconnect
        ana = self.signed_in("ana", two_step=True)
        paths = ("/garden-page", "/Garden%20Odd-%C3%A9", "/api/documents/garden/opened", "/api/health/garden")
        for path in paths:
            self.assertEqual(base.BROWSERS["ana"].get(path).status_code, 200, f"{path} does answer on this computer")
        self.assertEqual(base.BROWSERS["ana"].head("/Garden%20Odd-%C3%A9").status_code, 200)
        self.assertEqual(route_access.classify("/garden-page"), route_access.PUBLIC)
        self.assertEqual(route_access.classify("/api/documents/garden/opened"), route_access.REMOTE_ACCOUNT)
        for path in ("/garden-live", "/api/documents/garden/live"):
            with base.BROWSERS["ana"].websocket_connect(path):
                pass   # opens on this computer
        for on in (True, False):
            host_features.FEATURES["tab_routes_remote"] = on
            for client in (ana, self.web()):
                for path in paths:
                    reply = client.get(path)
                    self.assertEqual(reply.status_code, 403, path)
                    self.assertNotIn("opened", reply.text)
                    self.assertEqual(client.head(path).status_code, 403, f"HEAD {path}")
                # The full address: a bare path goes to "testserver", which the gate refuses whatever the route. The one
                # under /api/documents/ is the one that opened: a page address takes no websocket here anyway.
                for path in ("/garden-live", "/api/documents/garden/live"):
                    with self.subTest(on=on, websocket=path), self.assertRaises(WebSocketDisconnect):
                        with client.websocket_connect(f"wss://{PUBLIC}{path}"):
                            pass
        # Kairos's own pages and routes at those addresses are untouched.
        self.assertEqual(self.web().get("/calendar").status_code, 200)
        self.assertEqual(self.web().get("/").status_code, 200)
        self.assertEqual(self.web().get("/api/documents").status_code, 401)
        self.assertEqual(self.web().get("/api/auth/status").status_code, 200)

    def test_a_tabs_folder_of_pages_answers_nobody(self):
        """router.frontend(): served with nobody signed in until 2026-12-23, because the gate did not see these folders."""
        paths = ("/garden-ui", "/garden-ui/index.html", "/garden-ui/deep/page", "/api/documents/garden-ui/index.html",
                 "/garden-inner/index.html", "/garden-inner/deep/page", "/api/documents/garden-inner/index.html")
        self.assertEqual(base.BROWSERS["ana"].get("/garden-ui/index.html").status_code, 200, "it does answer on this computer")
        self.assertEqual(base.BROWSERS["ana"].get("/garden-inner/index.html").status_code, 200)
        callers = {"signed out": self.web(), "member": self.signed_in("ben"), "admin": self.signed_in("ana", two_step=True),
                   "paired phone": self.web(Authorization=f"Bearer {base.TOKENS['ana']}")}
        for on in (True, False):
            host_features.FEATURES["tab_routes_remote"] = on
            for who, client in callers.items():
                for path in paths:
                    for method in ("GET", "HEAD", "POST"):
                        with self.subTest(on=on, who=who, path=path, method=method):
                            reply = client.request(method, path)
                            # 404 is the gate's own answer for an address it never serves to anyone, tab or not.
                            self.assertEqual(reply.status_code, 404 if remote_tunnel.refused_path(path) else 403)
                            self.assertNotIn("opened", reply.text)
        self.assertEqual(self.web().get("/calendar").status_code, 200, "Kairos's own pages are untouched")
        self.assertEqual(self.web().get("/api/documents").status_code, 401)

    def test_a_persons_version_of_a_shipped_tab_still_works_but_only_signed_in(self):
        folder = base.folder_tab("crm", name="My CRM")
        (folder / "routes.py").write_text('''from fastapi import APIRouter
router = APIRouter()

@router.get("/api/tab-crm/mine")
def mine():
    return {"mine": True}
''', encoding="utf-8")
        base.approve_and_mount("crm")
        for on in (True, False):
            host_features.FEATURES["tab_routes_remote"] = on
            self.assertEqual(self.signed_in("ben").get("/api/tab-crm/mine").json(), {"mine": True})
            self.refused(self.web().get("/api/tab-crm/mine"), "signed out")

    def test_a_tab_cannot_open_kairos_own_areas_by_declaring_a_route_there(self):
        app, ana = base.kairos.app, self.signed_in("ana", two_step=True)
        self.assertEqual(base.BROWSERS["ana"].get("/api/system/garden-secrets").status_code, 200, "it does answer on this computer")
        for method, path in (("GET", "/api/system/garden-secrets"), ("GET", "/api/Settings/garden"), ("POST", "/api/remote/garden")):
            self.assertEqual(ana.request(method, path).status_code, 403, path)
        # Kairos's own desktop-only and internal routes are what they were.
        for method, path in (("POST", "/api/system/wipe"), ("GET", "/api/system/backup/full"), ("POST", "/api/remote/tunnel/enable"),
                             ("PUT", "/api/forge/terminal/settings"), ("GET", "/api/browse/state")):
            self.assertEqual(ana.request(method, path).status_code, 403, path)
        self.assertEqual(ana.post("/api/tools/x").status_code, 404)
        self.assertTrue(phone_tab_routing.route_catalog(app))

    def test_a_path_two_tabs_could_answer_is_refused(self):
        self.refused(self.signed_in("ben").get("/api/shared-shed/fixed"), "claimed by two tabs")

    def test_another_accounts_tab_is_refused(self):
        """An old-format tab has one copy of its data: the first admin's (custom_tabs._first_admin_only)."""
        self.refused(self.signed_in("ben").get("/api/oldtab/ping"), "the first admin's tab, asked by another account")
        self.assertEqual(self.signed_in("ana", two_step=True).get("/api/oldtab/ping").json(), {"pong": 1})
        self.assertEqual(self.signed_in("ben").get("/api/peraccount/ping").json(), {"pong": 1}, "a tab that keeps accounts apart")

    def test_an_off_or_changed_tab_is_refused(self):
        ben = self.signed_in("ben")
        custom_tabs.set_user_tab_enabled("alpha", False)
        try:
            self.refused(ben.get("/api/tab-alpha/ping"), "off")
        finally:
            with patch("core.accounts.has_machine_access", return_value=True):
                custom_tabs.set_user_tab_enabled("alpha", True)
        self.assertEqual(ben.get("/api/tab-alpha/ping").json(), {"pong": 1})
        source = Path(custom_tabs.USER_TABS_DIR) / "alpha" / "routes.py"
        before = source.read_text(encoding="utf-8")
        source.write_text(before + "\n# changed after it was approved\n", encoding="utf-8")
        try:
            self.refused(ben.get("/api/tab-alpha/ping"), "changed since approval")
        finally:
            source.write_text(before, encoding="utf-8")

    def test_a_tabs_websocket_stays_on_this_computer(self):
        from starlette.websockets import WebSocketDisconnect
        with self.assertRaises(WebSocketDisconnect):
            with self.signed_in("ben").websocket_connect(f"wss://{PUBLIC}/api/tab-garden/live"):
                pass

    def test_another_page_cannot_start_a_tabs_change(self):
        ben = self.signed_in("ben")
        reply = ben.post("/api/tab-garden/plants", headers={"Sec-Fetch-Site": "same-site", "Origin": "https://evil.kairos-agents.com"})
        self.assertEqual(reply.status_code, 403)
        self.assertIn("must come from the Kairos app", reply.json()["detail"])


if __name__ == "__main__":
    unittest.main()
