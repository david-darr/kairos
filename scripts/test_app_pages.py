"""Page addresses on the server (routes plan, 2026-12-09), proved from the real app.

  - every page address (/calendar, /chats/<id>, /library/makes/<id>, /settings/appearance, /tab/studio/<id>, an unknown
    word) answers the app page with 200, signed in or not (the page shows the sign-in; /api stays gated);
  - the reserved prefixes keep their real answers: /api/nope is a JSON 404, /static/nope.js, /generated-images/x,
    /tab-files/x/y, /custom-views/x.js and file-like paths (favicon.ico, robots.txt) a 404, never the page;
  - a POST to a page address is still a 404, not the page;
  - the page's security policy carries the three.js import map's hash (Studio's 3D preview) and no-store on every page
    address, exactly as on "/", and never on /api or /static;
  - the existing app routes ("/", /sw.js, /usage-overlay, /api/health) are untouched.

Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_app_pages.py
"""
import json
import logging
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

_DATA = tempfile.TemporaryDirectory(prefix="app-pages-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["AUTH_ENABLED"] = "true"
os.environ.pop("NO_COLOR", None)

from fastapi.testclient import TestClient  # noqa: E402

from app import app  # noqa: E402
from core import three_vendor  # noqa: E402
from core.app_pages import RESERVED_PREFIXES, is_app_page_path  # noqa: E402

logging.disable(logging.CRITICAL)
# The file exactly as the server sends it: read_text would turn a Windows checkout's CRLF endings into LF.
PAGE = (ROOT / "static" / "index.html").read_bytes().decode("utf-8")
PAGES = ("/", "/chats", "/chats/0123456789ab", "/chats/0123456789ab?window=chat", "/chats/0123456789ab?message=m1",
         "/projects/0123456789ab", "/notes", "/calendar", "/calendar/2026-12-09", "/email", "/mail", "/automations", "/tasks",
         "/tool-store?q=crm&category=Tabs", "/cookbook", "/library", "/library/makes", "/library/makes/0123456789ab",
         "/library/designs/0123456789ab", "/kip", "/kip/chats/t1", "/bots", "/bots/a1b2c3d4e5", "/bots/a1/chats/t1",
         "/bots/a1/settings/memory", "/bots/automations", "/bots/rooms/r1/threads/t1", "/bots/team/d1", "/forge",
         "/forge/sessions/0123456789ab", "/browse", "/settings", "/settings/appearance", "/tab/studio",
         "/tab/studio/0123456789ab", "/teams", "/no-such-page", "/calendar/", "/apix", "/staticky/page")
NOT_PAGES = ("/static/nope.js", "/static", "/static/js/none", "/generated-images/x.png", "/generated-files/a/b",
             "/custom-views/none.js", "/tab-files/none/view.js", "/favicon.ico", "/robots.txt", "/chats/x.map",
             "/.well-known/security.txt", "/usage-overlay/x", "/_mcp/list")


class PagePathRule(unittest.TestCase):
    def test_pages_and_reserved_paths(self):
        for path in PAGES:
            self.assertTrue(is_app_page_path(path.split("?")[0]), path)
        for path in NOT_PAGES + ("/api", "/api/x", "//evil.example/x", "/a\\b", "/a\x00b", "/x" * 400, "relative"):
            self.assertFalse(is_app_page_path(path), path)


class OneReservedList(unittest.TestCase):
    """static/reserved-paths.json is the one list of server paths that are never a page: the server, the desktop app's
    last address, the service worker and the test servers all read it, and none keeps a copy."""

    def test_everyone_reads_the_one_list(self):
        source = json.loads((ROOT / "static" / "reserved-paths.json").read_text(encoding="utf-8"))["prefixes"]
        self.assertEqual(list(RESERVED_PREFIXES), source)
        node = subprocess.run(["node", "-e", "const l = require('./electron/lastAddress.js');"
                               " console.log(JSON.stringify(l.reservedPrefixes(require('fs'), require('path'), '.')))"],
                              cwd=ROOT, capture_output=True, text=True, encoding="utf-8", check=True)
        electron = json.loads(node.stdout)
        self.assertEqual(electron, source, "electron/lastAddress.js reads the same list")
        for prefix in source:
            if prefix in ("/api", "/static"):
                continue
            path = prefix.rstrip("/") + "/x"
            self.assertFalse(is_app_page_path(path), path)
        # No copies: the list's distinctive entries appear in no other source file.
        for name in ("electron/lastAddress.js", "static/sw.js", "scripts/app-page-policy.cjs", "core/app_pages.py"):
            text = (ROOT / name).read_text(encoding="utf-8")
            self.assertIn("reserved-paths.json", text, name)
            self.assertIsNone(re.search(r"['\"]/generated-images['\"]|generated-images\|", text), f"{name} keeps its own copy")
        policy = subprocess.run(["node", "-e", "const p = require('./scripts/app-page-policy.cjs');"
                                 " console.log(JSON.stringify(['/usage-overlay', '/_mcp/x', '/calendar', '/tab-files/a'].map(p.isAppPagePath)))"],
                                cwd=ROOT, capture_output=True, text=True, encoding="utf-8", check=True)
        self.assertEqual(json.loads(policy.stdout), [False, False, True, False], "the test servers' rule agrees")


class PageAddresses(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)

    def test_every_page_address_gets_the_app_page(self):
        for path in PAGES:
            response = self.client.get(path)
            self.assertEqual(response.status_code, 200, path)
            self.assertEqual(response.text, PAGE, path)
            self.assertTrue(response.headers["content-type"].startswith("text/html"), path)
        self.assertEqual(self.client.head("/calendar").status_code, 200)

    def test_reserved_prefixes_keep_their_404s(self):
        api = self.client.get("/api/nope")
        self.assertEqual(api.status_code, 404)
        self.assertEqual(api.json(), {"detail": "Not Found"})
        self.assertEqual(self.client.get("/api/nope/deeper").status_code, 404)
        for path in NOT_PAGES:
            response = self.client.get(path)
            self.assertIn(response.status_code, (401, 404, 405), path)  # 401: a per-account folder asks for a sign-in first
            self.assertNotEqual(response.text, PAGE, path)
        self.assertEqual(self.client.post("/calendar").status_code, 404)
        self.assertNotEqual(self.client.post("/calendar").text, PAGE)

    def test_api_stays_gated_on_a_deep_link(self):
        # The page loads for anyone (it shows the sign-in); its data does not.
        self.assertEqual(self.client.get("/api/sessions").status_code, 401)
        self.assertEqual(self.client.get("/chats/0123456789ab").status_code, 200)

    def test_existing_routes_are_untouched(self):
        self.assertEqual(self.client.get("/api/health").json(), {"status": "ok"})
        self.assertIn("javascript", self.client.get("/sw.js").headers["content-type"])
        self.assertEqual(self.client.get("/usage-overlay").status_code, 200)
        self.assertEqual(self.client.get("/").text, PAGE)

    def test_policy_and_cache_on_every_page_address(self):
        root = self.client.get("/").headers
        for path in PAGES:
            headers = self.client.get(path).headers
            self.assertEqual(headers["Content-Security-Policy"], root["Content-Security-Policy"], path)
            self.assertIn(f"script-src 'self' {three_vendor.csp_hash()};", headers["Content-Security-Policy"], path)
            self.assertEqual(headers["Cache-Control"], "no-store", path)
            self.assertEqual(headers["X-Frame-Options"], "DENY", path)
        for path in ("/api/nope", "/static/nope.js", "/favicon.ico", "/api/health"):
            policy = self.client.get(path).headers["Content-Security-Policy"]
            self.assertIn("script-src 'self';", policy, path)
            self.assertNotIn("sha256", policy, path)


if __name__ == "__main__":
    unittest.main()
