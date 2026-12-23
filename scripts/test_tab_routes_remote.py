"""A tab a person made is never served over the Kairos web address without signing in (2.3.4).

The gate (core/remote_tunnel.py) used to go by the class of the address alone, so such a tab's route outside its own
/api/tab-<slug>/ could answer there with nobody signed in. Now the tab that would answer is what counts
(`user_tab_answering`, `_tab_may_answer`). On this computer nothing changes.

The real app behind the real gate, a throwaway data folder, no Cloudflare and no network.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_tab_routes_remote.py
"""
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import test_phone_tabs as base  # noqa: E402  (sets the throwaway data folder, builds the app and its tabs)

from starlette.websockets import WebSocketDisconnect  # noqa: E402

from core import custom_tabs, remote_tunnel, route_access  # noqa: E402
from core.auth import auth_manager  # noqa: E402

PUBLIC = "home-k7q2.kairos-agents.com"
ORIGIN = f"https://{PUBLIC}"

GARDEN = '''from fastapi import APIRouter, WebSocket
router = APIRouter()

@router.get("/api/tab-garden/plants")
def plants():
    return {"opened": "own"}

@router.get("/garden-page")
def outside_api():
    return {"opened": "outside"}

@router.post("/api/documents/garden/change")
def change():
    return {"opened": "change"}

@router.get("/api/documents/garden/opened")
def under_account():
    return {"opened": "account"}

@router.get("/api/system/garden")
def in_system():
    return {"opened": "system"}

@router.websocket("/garden-live")
async def outside_live(socket: WebSocket):
    await socket.accept()
    await socket.close()

@router.websocket("/api/documents/garden/live")
async def account_live(socket: WebSocket):
    await socket.accept()
    await socket.close()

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

# A person's own version of a tab Kairos ships: its /api/tab-crm/ is served over the web address.
CRM = '''from fastapi import APIRouter, Depends
from core.middleware import require_admin
router = APIRouter()

@router.get("/api/tab-crm/mine")
def mine():
    return {"mine": True}

@router.get("/api/tab-crm/admin", dependencies=[Depends(require_admin)])
def admin():
    return {"admin": True}

from pathlib import Path
router.frontend("/api/tab-crm/ui", directory=Path(__file__).resolve().parent / "ui")
'''


def setUpModule():
    base.setUpModule()
    for slug, source in (("garden", GARDEN), ("crm", CRM)):
        folder = base.folder_tab(slug)
        (folder / "routes.py").write_text(source, encoding="utf-8")
        (folder / "ui").mkdir()
        (folder / "ui" / "index.html").write_text("<p>opened: a folder of pages</p>", encoding="utf-8")
        base.approve_and_mount(slug)


tearDownModule = base.tearDownModule


class TabRoutesOverTheWebAddress(unittest.TestCase):
    def setUp(self):
        self.addCleanup(patch.stopall)

    def web(self, **headers):
        """The public address, as cloudflared delivers a browser's own page."""
        return base.Client(remote_tunnel.TunnelGate(base.kairos.app, hosts=[PUBLIC]), base_url=ORIGIN,
                           headers={"CF-Connecting-IP": "203.0.113.7", "Sec-Fetch-Site": "same-origin", "Origin": ORIGIN, **headers})

    def signed_in(self, name, two_step=False):
        if two_step:
            patch.object(auth_manager, "totp_enabled", lambda user: True).start()
        client = self.web()
        client.cookies.set("__Host-" + remote_tunnel.SESSION_COOKIE_NAME, auth_manager.create_session(name), domain=PUBLIC, path="/")
        return client

    def callers(self):
        return {"signed out": self.web(), "member": self.signed_in("ben"), "admin": self.signed_in("ana", two_step=True),
                "paired phone": self.web(Authorization=f"Bearer {base.TOKENS['ana']}")}

    def refused(self, reply, why=""):
        self.assertEqual(reply.status_code, 403, f"{why}: {reply.text}")
        self.assertEqual(reply.json()["detail"], route_access.DESKTOP_ONLY_MESSAGE, why)

    def test_a_route_outside_the_tabs_own_area_answers_nobody(self):
        routes = (("GET", "/garden-page"), ("POST", "/api/documents/garden/change"), ("GET", "/api/documents/garden/opened"),
                  ("GET", "/api/system/garden"), ("GET", "/api/tab-garden/plants"))
        for method, path in routes:
            self.assertEqual(base.BROWSERS["ana"].request(method, path).status_code, 200, f"{path} still answers on this computer")
        for who, client in self.callers().items():
            for method, path in routes:
                with self.subTest(who=who, path=path):
                    self.refused(client.request(method, path), f"{who} {method} {path}")

    def test_the_wrong_method_at_a_tabs_address_is_refused(self):
        self.refused(self.web().post("/garden-page"), "the tab has the address, not the method")

    def test_a_websocket_outside_the_tabs_own_area_opens_for_nobody(self):
        for path in ("/garden-live", "/api/documents/garden/live"):
            with base.BROWSERS["ana"].websocket_connect(path):
                pass   # still opens on this computer
            for who, client in self.callers().items():
                with self.subTest(who=who, path=path), self.assertRaises(WebSocketDisconnect):
                    # The full address: a bare path goes to "testserver", which the gate refuses whatever the route.
                    with client.websocket_connect(f"wss://{PUBLIC}{path}"):
                        pass

    def test_a_tabs_folder_of_pages_answers_nobody(self):
        """router.frontend(): the gate did not see these folders, so it went by the address."""
        paths = ("/garden-ui", "/garden-ui/index.html", "/garden-ui/deep/page", "/api/documents/garden-ui/index.html",
                 "/garden-inner/index.html", "/garden-inner/deep/page", "/api/documents/garden-inner/index.html")
        for path in ("/garden-ui/index.html", "/api/documents/garden-ui/index.html", "/garden-inner/index.html"):
            self.assertEqual(base.BROWSERS["ana"].get(path).status_code, 200, f"{path} still answers on this computer")
        for who, client in self.callers().items():
            for path in paths:
                for method in ("GET", "HEAD", "POST"):
                    with self.subTest(who=who, path=path, method=method):
                        reply = client.request(method, path)
                        # 404 is the gate's own answer for an address it never serves to anyone, tab or not.
                        self.assertEqual(reply.status_code, 404 if remote_tunnel.refused_path(path) else 403)
                        self.assertNotIn("opened", reply.text)

    def test_a_folder_in_a_persons_version_of_a_shipped_tab_opens_only_signed_in(self):
        for who, client in self.callers().items():
            with self.subTest(who=who):
                reply = client.get("/api/tab-crm/ui/index.html")
                if who == "signed out":
                    self.refused(reply, who)
                else:
                    self.assertEqual((reply.status_code, "opened" in reply.text), (200, True), who)

    def test_kairos_own_pages_and_routes_are_untouched(self):
        web = self.web()
        for path, status in (("/", 200), ("/calendar", 200), ("/api/auth/status", 200), ("/api/documents", 401)):
            self.assertEqual(web.get(path).status_code, status, path)
        self.assertEqual(self.signed_in("ben").get("/api/documents").status_code, 200)
        self.assertEqual(web.get("/api/system/backup/full").status_code, 403)

    def test_a_persons_version_of_a_shipped_tab_works_only_signed_in(self):
        for who, client in self.callers().items():
            if who == "signed out":
                self.refused(client.get("/api/tab-crm/mine"), who)
            else:
                self.assertEqual(client.get("/api/tab-crm/mine").json(), {"mine": True}, who)
        self.refused(self.web(Authorization="Bearer kph_not-a-real-token").get("/api/tab-crm/mine"), "a made-up phone token")
        patch.stopall()   # two-step off again
        self.refused(self.signed_in("ana").get("/api/tab-crm/mine"), "an admin without two-step")

    def test_the_tabs_own_checks_still_run(self):
        reply = self.signed_in("ben").get("/api/tab-crm/admin")
        self.assertEqual(reply.status_code, 403)
        self.assertNotEqual(reply.json()["detail"], route_access.DESKTOP_ONLY_MESSAGE, "the route's own refusal, not the gate's")
        self.assertEqual(self.signed_in("ana", two_step=True).get("/api/tab-crm/admin").json(), {"admin": True})

    def test_an_off_tab_is_refused(self):
        custom_tabs.set_user_tab_enabled("crm", False)
        try:
            self.refused(self.signed_in("ben").get("/api/tab-crm/mine"), "off")
        finally:
            with patch("core.accounts.has_machine_access", return_value=True):
                custom_tabs.set_user_tab_enabled("crm", True)
        self.assertEqual(self.signed_in("ben").get("/api/tab-crm/mine").json(), {"mine": True})


if __name__ == "__main__":
    unittest.main()
