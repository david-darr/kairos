"""2.4.0 Chats Workspace row 13 (host feature workspace_large_repos): the server's half and the wiring.

What these prove: desktop-states names large_repos only when the feature is on; the tree, the diff and the change events reach the
window of rows and the batcher only through that flag; the server still bounds a diff (a 10,000-line rewrite is "too large", never
read line by line). The rules themselves: scripts/test_large_repos.cjs; the numbers: scripts/bench_large_repos.py.

Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_workspace_large_repos.py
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
fixture = tempfile.TemporaryDirectory(prefix="kairos-large-repos-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = str(Path(fixture.name) / "data")

from core import host_features  # noqa: E402
from routes import chat_workspace_routes as routes  # noqa: E402
from services import chat_workspace as ws  # noqa: E402


class Flag(unittest.TestCase):
    def read(self, *on):
        async def go():
            async def call(session_id, user, fn):
                return fn({})
            with patch.object(host_features, "enabled", side_effect=lambda name: name in on), patch.object(routes, "_call", call):
                return await routes.workspace_desktop_states("s1", user="u")
        return asyncio.run(go())

    def test_named_only_when_on(self):
        self.assertNotIn("large_repos", self.read())
        self.assertTrue(self.read("workspace_large_repos")["large_repos"])


class Wiring(unittest.TestCase):
    def source(self, *parts):
        return (ROOT.joinpath(*parts)).read_text(encoding="utf-8")

    def test_every_use_is_behind_the_flag(self):
        self.assertIn("virtual: () => !!desktopStateNow(sessionId).large_repos", self.source("static", "js", "chatWorkspacePane.js"))
        self.assertIn("desktopStateNow(sessionId).large_repos && worthWindowing", self.source("static", "js", "chatWorkspacePane.js"))
        self.assertIn("desktopStateNow(packet.sessionId).large_repos", self.source("static", "js", "chatWorkingFiles.js"))
        self.assertIn("virtual() && worthWindowing(nodes.length)", self.source("static", "js", "chatWorkspaceTree.js"))

    def test_a_ten_thousand_line_rewrite_is_not_diffed_line_by_line(self):
        old = "".join(f"line {i} old\n" for i in range(10000)).encode()
        new = "".join(f"line {i} new\n" for i in range(10000)).encode()
        row = ws.DiffBudget().diff(dict(path="x", status="modified", added=None, removed=None, binary=False, too_large=False, patch="", hunks=[]), old, new)
        self.assertTrue(row["too_large"])
        self.assertEqual(row["patch"], "")


if __name__ == "__main__":
    unittest.main(verbosity=2)
