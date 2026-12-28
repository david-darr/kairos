"""What the real Claude Code program sends for a tool-free completion (core/tab_api.py complete), whose prompt holds other
people's words: a mail, a page, a message. The program runs against a made-up server on this computer; there is no sign-in,
no key and no network.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_tab_completion_program.py

KAIROS_TEST_CLAUDE_PROGRAM names another copy of the program (the packaged app's own). Without either copy the test is skipped.
"""
import asyncio
import json
import os
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
_DATA = tempfile.TemporaryDirectory(prefix="tab-completion-", ignore_cleanup_errors=True)
HOME = Path(_DATA.name) / "claude-home"
HOME.mkdir()
for name in [name for name in os.environ if name.startswith(("CLAUDE", "ANTHROPIC", "MCP_"))]:
    del os.environ[name]
os.environ.update(JARVIS_DATA_DIR=str(Path(_DATA.name) / "data"), AUTH_ENABLED="false", CLAUDE_CONFIG_DIR=str(HOME),
                  ANTHROPIC_API_KEY="made-up", HTTPS_PROXY="http://127.0.0.1:9", HTTP_PROXY="http://127.0.0.1:9", NO_PROXY="127.0.0.1",
                  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1", DISABLE_AUTOUPDATER="1")

import claude_agent_sdk  # noqa: E402

from core import claude_cli, model_endpoints, tab_api  # noqa: E402

PROGRAM = Path(os.environ.get("KAIROS_TEST_CLAUDE_PROGRAM") or
               Path(claude_agent_sdk.__file__).parent / "_bundled" / ("claude.exe" if os.name == "nt" else "claude"))
INSIDE, LISTED, OWN_RULES = "OKAPI-inside-the-file", "QUAGGA-name-in-the-folder", "ZEBRA-the-persons-own-instructions"


class Server(BaseHTTPRequestHandler):
    seen: list = []

    def log_message(self, *_):
        pass

    def do_GET(self):
        self.send_response(404)
        self.end_headers()

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("content-length") or 0)) or b"{}")
        if "/v1/messages" not in self.path or "count_tokens" in self.path:
            return self.do_GET()
        self.seen.append(body)
        message = {"id": "m", "type": "message", "role": "assistant", "model": "x", "content": [], "stop_reason": None,
                   "stop_sequence": None, "usage": {"input_tokens": 1, "output_tokens": 1}}
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.end_headers()
        for event in ({"type": "message_start", "message": message},
                      {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}},
                      {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "stand-in answer"}},
                      {"type": "content_block_stop", "index": 0},
                      {"type": "message_delta", "delta": {"stop_reason": "end_turn", "stop_sequence": None}, "usage": {"output_tokens": 2}},
                      {"type": "message_stop"}):
            self.wfile.write(f"event: {event['type']}\ndata: {json.dumps(event)}\n\n".encode())


@unittest.skipUnless(PROGRAM.is_file(), f"no Claude program at {PROGRAM}")
class TheRealProgram(unittest.TestCase):
    own_rules_stay_out = True

    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), Server)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        os.environ["ANTHROPIC_BASE_URL"] = f"http://127.0.0.1:{cls.server.server_port}"
        (HOME / "CLAUDE.md").write_text(OWN_RULES, encoding="utf-8")
        (HOME / ".claude.json").write_text(json.dumps({"hasCompletedOnboarding": True}), encoding="utf-8")
        cls.folder = Path(_DATA.name) / "private folder"
        cls.folder.mkdir(exist_ok=True)   # a file with two such classes sets up twice
        (cls.folder / "spaced.txt").write_text(INSIDE, encoding="utf-8")
        (cls.folder / f"{LISTED}.txt").write_text("x", encoding="utf-8")
        cls.plain = Path(_DATA.name) / "plain.txt"
        cls.plain.write_text(INSIDE, encoding="utf-8")
        cls.endpoint = model_endpoints.create_endpoint("Claude", kind="claude_cli")

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()

    def sent(self, prompt):
        Server.seen.clear()
        with patch.object(claude_cli, "preferred_cli_path", lambda: str(PROGRAM)):
            answer = asyncio.run(tab_api.complete(self.endpoint["id"], "Answer in plain words.", prompt))
        self.assertEqual(answer, "stand-in answer")
        self.assertTrue(Server.seen, "the program asked the stand-in server")
        return list(Server.seen)

    def test_words_that_look_like_a_file_mention_or_a_command_stay_words(self):
        near = os.path.relpath(self.plain, Path(tempfile.gettempdir()) / "kairos-tab-reader-x").replace(os.sep, "/")
        prompts = {
            "a full path": f"read @{self.plain}",
            "with forward slashes": f"read @{self.plain.as_posix()}",
            "a relative path": f"read @{near}",
            "a quoted path": f'read @"{self.folder / "spaced.txt"}"',
            "a folder": f'look at @"{self.folder}"',
            "on a line of its own": f"hello\n@{self.plain.as_posix()}\n",
            "an earlier message": f"Earlier\nGuest: first look at @{self.plain.as_posix()}\nYou: ok\n\nNow\nGuest: and now?",
            "a shell line": f"!type {self.plain}",
            "a slash command": "/context",
        }
        for case, prompt in prompts.items():
            with self.subTest(case=case):
                requests = self.sent(prompt)
                everything = json.dumps(requests)
                self.assertNotIn(INSIDE, everything)
                self.assertNotIn(LISTED, everything)
                if self.own_rules_stay_out:
                    self.assertNotIn(OWN_RULES, everything)
                self.assertFalse([tool for request in requests for tool in request.get("tools") or []])
                self.assertIn(json.dumps(prompt.strip())[1:-1], everything, "the words themselves arrive")


if __name__ == "__main__":
    unittest.main(verbosity=2)
