"""The small call window's card with real requests (static/js/callTopModel.js askView; F87, AK1): each one is asked through
core/permissions.py, taken off the window's channel as the page gets it, sent as the same JSON, and read by the window's own
rules in Node. Allow is there in one step only when the whole request is on the card; every value it holds is shown.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_call_top_requests.py"""
import asyncio
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
environment = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = environment.name

from core import permissions  # noqa: E402

READ = """const m = await import('data:text/javascript;base64,' + (await import('node:fs')).readFileSync(process.argv[1]).toString('base64'));
let text = ''; for await (const part of process.stdin) text += part; process.stdout.write(JSON.stringify(JSON.parse(text).map(m.askView)));"""


def window(requests):
    out = subprocess.run(["node", "--input-type=module", "-e", READ, str(ROOT / "static/js/callTopModel.js")],
                         input=json.dumps(requests), capture_output=True, encoding="utf-8", timeout=60)
    assert out.returncode == 0, out.stderr
    return json.loads(out.stdout)


class RealRequests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.file = patch.object(permissions, "PERMISSIONS_FILE", os.path.join(environment.name, "permissions.json"))
        self.file.start(); permissions._session_rules.clear(); permissions._channels.clear(); permissions._pending.clear()

    def tearDown(self):
        self.file.stop()

    async def asked(self, tool, arguments, **more):
        """What the page receives for this call: the live request's own payload."""
        queue = permissions.open_channel("chat:1")
        waiting = asyncio.ensure_future(permissions.decide(surface="chat:1", tool=tool, arguments=arguments, timeout=30, **more))
        request = await asyncio.wait_for(queue.get(), timeout=5)
        denied = next(c["id"] for c in request["choices"] if c["behavior"] == "deny")
        self.assertTrue(permissions.answer(request["id"], denied, "alice")); await waiting
        self.assertIsInstance(request["arguments"], str, "the server sends one text")
        return request

    async def test_one_command_is_the_small_card(self):
        request = await self.asked("Bash", {"command": "npm run build"}, title="Run a command?")
        self.assertEqual(request["target"], "npm run", "a standing yes would cover this much; the command itself is an argument")
        view, = window([request])
        self.assertEqual([view["title"], view["line"], view["full"], view["short"], view["here"], view["mono"]], ["Run a command?", "npm run build", ["npm run build"], True, True, True])
        self.assertEqual(view["allow"], next(c["id"] for c in request["choices"] if c["behavior"] == "allow" and c["scope"] == "once"))

    async def test_every_value_is_shown(self):
        cases = [
            ("mcp__shop__publish", {"notify": True, "public": True}, ["notify: true", "public: true"]),
            ("send_email", {"to": ["bob@x.com", "ann@x.com"], "bcc": ["b@x.com"], "subject": "Hello", "body": "Hi\nbcc: nobody", "note": ""},
             ["to.0: bob@x.com", "to.1: ann@x.com", "bcc.0: b@x.com", "subject: Hello", "body: Hi", "  bcc: nobody", "note: (empty)"]),
            ("mcp__bank__pay", {"amount": 100, "times": 10, "to": "bob"}, ["amount: 100", "times: 10", "to: bob"]),
            ("write_file", {"path": "C:\\work\\shop\\index.html", "content": "<p>Hi</p>"}, ["path: C:\\work\\shop\\index.html", "content: <p>Hi</p>"]),
            ("Bash", {"command": "ls", "timeout": None}, ["ls", "timeout: (empty)"]),
        ]
        requests = [await self.asked(tool, arguments, title="Do this?") for tool, arguments, _ in cases]
        for view, (tool, _, shown) in zip(window(requests), cases):
            self.assertEqual([line for line in view["full"] if line in shown], shown, tool); self.assertFalse(view["short"], f"{tool}: read in full before Allow")

    async def test_what_the_server_cut_is_answered_in_the_chat(self):
        view, = window([await self.asked("write_file", {"path": "a/b.txt", "content": "a" * 6000, "public": True}, title="Save?")])
        self.assertEqual([view["cut"], view["here"], view["short"]], [True, False, False])


if __name__ == "__main__":
    unittest.main()
