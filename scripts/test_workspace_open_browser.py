"""2.4.0 Chats Workspace row 23 (host feature workspace_open_browser): the Website section's Open in the browser.

What these prove: the app status says `open_browser` only when the feature is on; the desktop app's bridge opens the chat site
in the system browser (it no longer refuses a chat preview), still through safeUrl (127.0.0.1, a port the chat's own app holds);
the page enables the button only when the status says so and the bridge exists, and the old line (off, "not available") is
unchanged with the feature off.

Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_workspace_open_browser.py
"""
import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
fixture = tempfile.TemporaryDirectory(prefix="kairos-open-browser-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = str(Path(fixture.name) / "data")

from core import host_features  # noqa: E402
from routes import chat_workspace_routes as routes  # noqa: E402


class Status(unittest.TestCase):
    def read(self, *on):
        async def go():
            with patch.object(host_features, "enabled", side_effect=lambda name: name in on), \
                 patch.object(routes.forge_apps, "status", return_value={"running": True, "ready": True}):
                return await routes.app_status("s1", user="u")
        return asyncio.run(go())

    def test_the_status_names_it_only_when_on(self):
        self.assertNotIn("open_browser", self.read())
        self.assertTrue(self.read("workspace_open_browser")["open_browser"])


class Source(unittest.TestCase):
    def test_the_bridge_and_the_button(self):
        main = (ROOT / "electron" / "forgePreview.js").read_text(encoding="utf-8")
        body = main[main.index("async function openExternal"):main.index("function close()")]
        self.assertNotIn("chatPreview ||", body, "a chat's site is no longer refused here")
        self.assertIn("safeUrl(view.webContents.getURL())", body, "the address is still vetted")
        site = (ROOT / "static" / "js" / "chatWorkspaceSite.js").read_text(encoding="utf-8")
        self.assertIn("status?.open_browser", site)
        self.assertIn("forgePreview.openExternal()", site)
        self.assertIn("OPEN_OFF", site, "the off wording is kept for the feature off")

    def test_the_safe_url_for_a_chat_preview_is_only_its_own_loopback_port(self):
        main = (ROOT / "electron" / "forgePreview.js").read_text(encoding="utf-8")
        self.assertIn("url.hostname === '127.0.0.1' && ['http:', 'ws:'].includes(url.protocol)", main)
        self.assertIn("port !== backendPort && ports.has(port)", main)


if __name__ == "__main__":
    unittest.main(verbosity=2)
