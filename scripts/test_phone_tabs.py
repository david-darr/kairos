"""The iPhone app's tab list and the page a tab runs in (routes/phone_tab_routes.py, unit 2a of the iOS platforms
plan): the list is this account's tabs that are on, approved and mounted; the page is the desktop's own CSS and the
tab's own view behind one small module; off, unapproved, changed and unknown tabs are refused in the tab routes'
plain words; and nothing is opened to a phone token beyond these two reads. Also records what answers a phone token
among the files a tab's page loads: /static/** and /tab-files/**.

Runs the real app against a throwaway data folder. Nothing here reaches a running Kairos or the internet.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_phone_tabs.py
"""
import contextlib
import json
import logging
import os
import re
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.tab_test_support import TemporaryDirectory

_DATA = TemporaryDirectory(prefix="kairos-phone-tabs-", dir=tempfile.gettempdir())
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(_DATA.name) / "vault")
os.environ["AUTH_ENABLED"] = "true"
(Path(_DATA.name) / "vault").mkdir(parents=True, exist_ok=True)

import anyio.from_thread  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import app as kairos  # noqa: E402
from core import accounts, custom_tabs, phone_devices, tab_folders  # noqa: E402
from core.auth import auth_manager  # noqa: E402
from routes import auth_routes, phone_tab_routes  # noqa: E402

PASSWORDS = {"ana": "ana-password-1", "ben": "ben-password-2"}
_LOOP = contextlib.ExitStack()
_PORTAL = None
BROWSERS, TOKENS = {}, {}
ICON = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg>'


class Client(TestClient):
    """One shared event loop for every client (see test_phone_api.Client)."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.portal = _PORTAL


def browser(name):
    client = Client(kairos.app)
    assert client.post("/api/auth/login", json={"username": name, "password": PASSWORDS[name]}).status_code == 200
    return client


def phone(token):
    return Client(kairos.app, headers={"Authorization": f"Bearer {token}"})


def pair(name):
    started = BROWSERS[name].post("/api/phone/pair/start")
    claimed = Client(kairos.app).post("/api/phone/pair/claim", json={
        "code": started.json()["code"], "device_name": "iPhone", "device_model": "iPhone17,1", "app_version": "0.1.0"})
    assert claimed.status_code == 200, claimed.text
    return claimed.json()["token"]


def folder_tab(slug, *, view=True, own_style=False, name=None):
    """A user folder tab with one GET route, approved and mounted in the real app."""
    folder = Path(custom_tabs.USER_TABS_DIR) / slug
    folder.mkdir(parents=True)
    meta = dict(slug=slug, name=name or slug.title(), version="1.0.0", description="Fixture tab", api=1, hooks=[],
                icon_svg=ICON, blurb="A blurb", detail="Some detail")
    if own_style:
        meta["style"] = "own"
    (folder / "tab.json").write_text(json.dumps(meta), encoding="utf-8")
    (folder / "routes.py").write_text(
        'from fastapi import APIRouter, Depends\nfrom core.middleware import require_user\nrouter = APIRouter(prefix="/api/tab-%s", dependencies=[Depends(require_user)])\n\n@router.get("/ping")\ndef ping():\n    return {"pong": 1}\n\n'
        '@router.get("/item/{item_id}")\ndef item(item_id: str):\n    return {"id": item_id}\n' % slug, encoding="utf-8")
    if view:
        (folder / "view.js").write_text("export function render(container) { container.textContent = 'hello'; }\n", encoding="utf-8")
        (folder / "view.css").write_text(".fixture { color: blue; }\n", encoding="utf-8")
    tab_folders.invalidate_scans()
    return folder


def approve_and_mount(slug):
    pending = next(e for e in custom_tabs.pending_approvals() if e["id"] == slug)
    with patch.object(accounts, "has_machine_access", return_value=True):
        custom_tabs.approve_user_tab(slug, pending["fingerprint"])
    assert custom_tabs.mount_one(kairos.app, slug), slug


def setUpModule():
    global _PORTAL
    _PORTAL = _LOOP.enter_context(anyio.from_thread.start_blocking_portal())
    auth_manager._users = {"users": {}}
    auth_manager._sessions = {}
    setup = Client(kairos.app)
    assert setup.post("/api/auth/setup", json={"username": "ana", "password": PASSWORDS["ana"]}).status_code == 200
    assert setup.post("/api/auth/users", json={"username": "ben", "password": PASSWORDS["ben"]}).status_code == 200
    BROWSERS["ana"], BROWSERS["ben"] = browser("ana"), browser("ben")
    TOKENS["ana"], TOKENS["ben"] = pair("ana"), pair("ben")
    folder_tab("alpha", name="Alpha Tab")
    approve_and_mount("alpha")
    # An old-format tab (routes, view and a manifest in the legacy folders): one copy of its data for the whole install,
    # so only the first admin's account may open it.
    custom_tabs.ensure_user_tab_dirs()
    (Path(custom_tabs.USER_ROUTES_DIR) / "tab_oldtab.py").write_text(
        'from fastapi import APIRouter, Depends\nfrom core.middleware import require_user\nTAB_MANIFEST = {"id": "oldtab", "label": "Old Tab", "icon_svg": "<svg/>"}\n'
        'router = APIRouter(prefix="/api/oldtab", dependencies=[Depends(require_user)])\n\n@router.get("/ping")\ndef ping():\n    return {"pong": 1}\n', encoding="utf-8")
    (Path(custom_tabs.USER_VIEWS_DIR) / "oldtab.js").write_text("export function render(c) {}\n", encoding="utf-8")
    approve_and_mount("oldtab")


def tearDownModule():
    _LOOP.close()
    from services.content_studio import close_all
    close_all()
    from core import bot_rooms_store
    bot_rooms_store.close()
    for logger in [logging.getLogger()] + [logging.getLogger(n) for n in logging.root.manager.loggerDict]:
        for handler in list(getattr(logger, "handlers", [])):
            if isinstance(handler, logging.FileHandler):
                handler.close()
                logger.removeHandler(handler)


def slugs(response):
    assert response.status_code == 200, response.text
    return [t["slug"] for t in response.json()]


class TabList(unittest.TestCase):
    def test_a_phone_sees_the_accounts_tabs_with_their_own_routes(self):
        r = phone(TOKENS["ana"]).get("/api/phone/tabs")
        self.assertEqual(r.status_code, 200, r.text)
        tab = next(t for t in r.json() if t["slug"] == "alpha")
        self.assertEqual({k: tab[k] for k in ("name", "icon_svg", "kind", "has_view", "style")},
                         {"name": "Alpha Tab", "icon_svg": ICON, "kind": "user", "has_view": True, "style": "shared"})
        self.assertEqual(tab["routes"], ["/api/tab-alpha/item/{item_id}", "/api/tab-alpha/ping"])
        self.assertEqual(set(tab), {"slug", "name", "icon_svg", "kind", "has_view", "style", "routes"})
        self.assertEqual(r.json(), sorted(r.json(), key=lambda t: t["slug"]))

    def test_the_list_needs_a_sign_in_and_a_removed_phone_is_signed_out(self):
        self.assertEqual(Client(kairos.app).get("/api/phone/tabs").status_code, 401)
        self.assertEqual(phone("kph_" + "A" * 43).get("/api/phone/tabs").status_code, 401)
        token = pair("ben")
        device = phone_devices.resolve(token)
        self.assertEqual(phone(token).get("/api/phone/tabs").status_code, 200)
        self.assertEqual(BROWSERS["ben"].delete(f"/api/phone/devices/{device['id']}").status_code, 204)
        self.assertEqual(phone(token).get("/api/phone/tabs").status_code, 401)
        self.assertEqual(phone(token).get("/api/phone/tabs/alpha/page").status_code, 401)

    def test_an_old_format_tab_is_listed_for_the_first_admin_and_hidden_from_a_second_account(self):
        self.assertIn("oldtab", slugs(phone(TOKENS["ana"]).get("/api/phone/tabs")))
        self.assertNotIn("oldtab", slugs(phone(TOKENS["ben"]).get("/api/phone/tabs")))
        self.assertIn("alpha", slugs(phone(TOKENS["ben"]).get("/api/phone/tabs")))  # a folder tab is the install's, like on the desktop
        self.assertEqual(phone(TOKENS["ana"]).get("/api/phone/tabs/oldtab/page").status_code, 200)
        refused = phone(TOKENS["ben"]).get("/api/phone/tabs/oldtab/page")
        self.assertEqual((refused.status_code, refused.json()), (404, {"detail": "This tab is not available in this account."}))
        self.assertEqual(phone(TOKENS["ben"]).get("/api/oldtab/ping").status_code, 404)  # the tab's own route says the same

    def test_an_off_tab_is_left_out_and_refused_in_the_routes_words(self):
        folder_tab("gamma")
        approve_and_mount("gamma")
        self.assertIn("gamma", slugs(phone(TOKENS["ana"]).get("/api/phone/tabs")))
        custom_tabs.set_user_tab_enabled("gamma", False)
        self.assertNotIn("gamma", slugs(phone(TOKENS["ana"]).get("/api/phone/tabs")))
        page = phone(TOKENS["ana"]).get("/api/phone/tabs/gamma/page")
        route = phone(TOKENS["ana"]).get("/api/tab-gamma/ping")
        self.assertEqual((page.status_code, page.json()), (409, {"detail": "This tab is off."}))
        self.assertEqual((route.status_code, route.json()), (page.status_code, page.json()))

    def test_an_unapproved_tab_is_left_out_and_a_tab_changed_since_approval_needs_approving_again(self):
        folder_tab("delta")
        self.assertNotIn("delta", slugs(phone(TOKENS["ana"]).get("/api/phone/tabs")))
        refused = phone(TOKENS["ana"]).get("/api/phone/tabs/delta/page")
        self.assertEqual((refused.status_code, refused.json()), (409, {"detail": "This tab needs your approval on the desktop."}))
        folder_tab("epsilon")
        approve_and_mount("epsilon")
        self.assertEqual(phone(TOKENS["ana"]).get("/api/phone/tabs/epsilon/page").status_code, 200)
        (Path(custom_tabs.USER_TABS_DIR) / "epsilon" / "view.js").write_text("export function render() { /* edited */ }\n", encoding="utf-8")
        tab_folders.invalidate_scans()
        self.assertNotIn("epsilon", slugs(phone(TOKENS["ana"]).get("/api/phone/tabs")))
        changed = phone(TOKENS["ana"]).get("/api/phone/tabs/epsilon/page")
        self.assertEqual((changed.status_code, changed.json()), (409, {"detail": "This tab needs your approval on the desktop."}))

    def test_a_tab_without_a_screen_is_listed_but_has_no_page(self):
        folder_tab("zeta", view=False)
        approve_and_mount("zeta")
        tab = next(t for t in phone(TOKENS["ana"]).get("/api/phone/tabs").json() if t["slug"] == "zeta")
        self.assertFalse(tab["has_view"])
        r = phone(TOKENS["ana"]).get("/api/phone/tabs/zeta/page")
        self.assertEqual((r.status_code, r.json()), (404, {"detail": "This tab has no screen of its own."}))

    def test_a_prebuilt_tab_is_listed_as_prebuilt_once_it_is_on(self):
        self.assertNotIn("school", slugs(phone(TOKENS["ana"]).get("/api/phone/tabs")))
        custom_tabs.set_template_enabled("school", True)
        self.assertTrue(custom_tabs.mount_one(kairos.app, "school"))
        tab = next(t for t in phone(TOKENS["ana"]).get("/api/phone/tabs").json() if t["slug"] == "school")
        self.assertEqual((tab["kind"], tab["name"], tab["has_view"]), ("prebuilt", "School", True))
        self.assertTrue(all(p.startswith("/api/tab-school") for p in tab["routes"]) and tab["routes"])
        self.assertEqual(phone(TOKENS["ana"]).get("/api/phone/tabs/school/page").status_code, 200)


class TabPage(unittest.TestCase):
    def get(self, slug="alpha", look=None, token="ana"):
        suffix = f"?look={look}" if look else ""
        return phone(TOKENS[token]).get(f"/api/phone/tabs/{slug}/page{suffix}")

    def test_the_page_loads_the_apps_own_styles_then_the_tabs_and_imports_the_view_without_inline_script(self):
        r = self.get()
        self.assertEqual(r.status_code, 200, r.text)
        self.assertTrue(r.headers["content-type"].startswith("text/html"))
        self.assertEqual(r.headers["cache-control"], "no-store")
        sheets = re.findall(r'<link rel="stylesheet" href="([^"]+)"', r.text)
        index = (ROOT / "static" / "index.html").read_text(encoding="utf-8")
        self.assertEqual(sheets[:-1], re.findall(r'<link rel="stylesheet" href="(/static/css/[^"]+)"', index))
        self.assertGreater(len(sheets), 20)
        self.assertEqual(sheets[-1], "/tab-files/alpha/view.css")
        self.assertIn('data-view-url="/tab-files/alpha/view.js"', r.text)
        self.assertIn('data-tab-slug="alpha"', r.text)
        self.assertIn('id="view-content" data-view="alpha" data-custom-tab="true"', r.text)
        self.assertEqual(re.findall(r"<script\b([^>]*)>(.*?)</script>", r.text, re.S),
                         [(' type="module" src="/static/phone/phoneTabHost.js"', "")])
        self.assertIn("script-src 'self'", r.headers["content-security-policy"])
        self.assertNotIn("'unsafe-inline'", r.headers["content-security-policy"].split("script-src")[1].split(";")[0])
        self.assertNotIn(TOKENS["ana"], r.text)
        self.assertNotIn("kph_", r.text)

    def test_the_look_is_night_by_default_and_light_is_the_apps_parchment(self):
        self.assertIn('data-appearance="night"', self.get().text)
        self.assertIn('data-appearance="night"', self.get(look="night").text)
        self.assertIn('data-appearance="default"', self.get(look="light").text)
        self.assertEqual(self.get(look="sepia").status_code, 422)

    def test_an_own_style_tab_says_so_on_its_root(self):
        folder_tab("eta", own_style=True)
        approve_and_mount("eta")
        self.assertIn('data-custom-tab="true" data-tab-style="own"', self.get("eta").text)
        self.assertNotIn("data-tab-style", self.get().text)

    def test_unknown_and_oddly_shaped_slugs_are_the_same_plain_404(self):
        for slug in ("nothere", "a b", "1alpha", "alpha.js", "alpha-"):
            r = self.get(slug)
            self.assertEqual((r.status_code, r.json()), (404, {"detail": "This tab is not available in this account."}), slug)

    def test_a_tab_name_cannot_inject_markup(self):
        folder_tab("theta", name="<script>alert(1)</script>")
        approve_and_mount("theta")
        r = self.get("theta")
        self.assertNotIn("<script>alert", r.text)
        self.assertIn("&lt;script&gt;alert(1)&lt;/script&gt;", r.text)

    def test_the_host_module_is_the_apps_own_static_file(self):
        host = (ROOT / "static" / "phone" / "phoneTabHost.js").read_text(encoding="utf-8")
        self.assertIn("mod.render(container, slug", host)
        self.assertNotIn("kph_", host)
        self.assertNotIn("Authorization", host)


class WhatAPhoneTokenOpens(unittest.TestCase):
    """The page loads /static/** and the tab's own files. Recorded here: what answers a phone token, and that
    these two reads add nothing else to what a phone may call."""

    def test_static_files_answer_a_phone_token_and_need_no_sign_in_at_all(self):
        for path in ("/static/js/api.js", "/static/js/sessionChat.js", "/static/phone/phoneTabHost.js",
                     "/static/css/kairos-theme.css", "/static/fonts/Jost-Variable.woff2"):
            with_token = phone(TOKENS["ana"]).get(path)
            self.assertEqual(with_token.status_code, 200, path)
            self.assertEqual(Client(kairos.app).get(path).status_code, 200, path)  # public, as for a browser
            self.assertEqual(phone("kph_" + "B" * 43).get(path).status_code, 200, path)  # judged by nothing: not a sign-in route
            self.assertEqual(with_token.content, Client(kairos.app).get(path).content, path)

    def test_a_tabs_own_files_and_routes_answer_a_phone_token_only_while_the_tab_is_approved_and_on(self):
        p = phone(TOKENS["ana"])
        self.assertEqual(p.get("/tab-files/alpha/view.js").status_code, 200)
        self.assertEqual(p.get("/tab-files/alpha/view.css").status_code, 200)
        self.assertEqual(p.get("/api/tab-alpha/ping").json(), {"pong": 1})
        self.assertEqual(Client(kairos.app).get("/tab-files/alpha/view.js").status_code, 401)
        self.assertEqual(Client(kairos.app).get("/api/tab-alpha/ping").status_code, 401)
        self.assertEqual(phone(TOKENS["ben"]).get("/custom-views/oldtab.js").status_code, 200)  # the legacy view file: same as a browser
        self.assertEqual(p.get("/tab-files/nothere/view.js").status_code, 404)

    def test_the_two_new_routes_are_plain_reads_and_nothing_else_is_registered_under_them(self):
        routes = [r for r in phone_tab_routes.router.routes]
        self.assertEqual(sorted((r.path, tuple(sorted(r.methods))) for r in routes),
                         [("/api/phone/tabs", ("GET",)), ("/api/phone/tabs/{slug}/page", ("GET",))])
        self.assertTrue(any(getattr(r, "original_router", None) is phone_tab_routes.router for r in kairos.app.router.routes),
                        "the router is mounted in the app")
        self.assertEqual(phone(TOKENS["ana"]).post("/api/phone/tabs").status_code, 405)
        self.assertEqual(phone(TOKENS["ana"]).delete("/api/phone/tabs/alpha/page").status_code, 405)
        self.assertEqual(phone(TOKENS["ana"]).put("/api/phone/tabs/alpha/page").status_code, 405)

    def test_what_a_phone_token_may_never_do_is_unchanged(self):
        self.assertTrue(phone_devices.route_allowed("/api/phone/tabs"))
        self.assertTrue(phone_devices.route_allowed("/api/phone/tabs/alpha/page"))
        for path in ("/api/phone/pair/start", "/api/phone/push/relay", "/api/auth/users", "/api/remote", "/api/system/backup",
                     "/api/system/wipe", "/api/browse/passwords", "/api/forge/sessions/s1/terminals"):
            self.assertFalse(phone_devices.route_allowed(path), path)
        self.assertEqual(len(phone_devices.DESKTOP_ONLY), 10)
        self.assertEqual(phone(TOKENS["ana"]).post("/api/phone/pair/start").status_code, 403)
        self.assertEqual(phone(TOKENS["ana"]).get("/api/auth/users").status_code, 403)

    def test_a_phone_cannot_reach_a_tab_admin_route_through_the_new_routes(self):
        # Turning a tab on, approving and deleting stay admin-and-desktop: the phone's token is an admin account's token, but
        # the new routes offer none of them, and an ordinary account's phone is refused by the route itself.
        for method, path, body in (("post", "/api/system/custom-tabs/alpha/approve", {"fingerprint": "x"}),
                                   ("post", "/api/system/custom-tabs/alpha/enabled", {"enabled": True}),
                                   ("delete", "/api/system/custom-tabs/alpha", None)):
            r = getattr(phone(TOKENS["ben"]), method)(path, **({"json": body} if body else {}))
            self.assertIn(r.status_code, (403, 404), (path, r.status_code))


if __name__ == "__main__":
    unittest.main()
