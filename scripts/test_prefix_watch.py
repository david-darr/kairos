"""2.4.0 Token §3: the stable request start and the deferred tool search, measured (core/prefix_watch.py, host
feature stable_prefix_watch). Pure module checks plus ExternalBrain's own hook; no model, no network."""
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory

DATA = TestDataDirectory(prefix="prefix-watch-test-")
os.environ["JARVIS_DATA_DIR"] = DATA.name
from core import prefix_watch, tool_search  # noqa: E402

T = [{"type": "function", "function": {"name": n, "parameters": {}}} for n in ("a", "b", "c")]


class PrefixWatchTests(unittest.TestCase):
    def setUp(self):
        prefix_watch.reset()

    def test_same_start_counts_no_break(self):
        for _ in range(3):
            prefix_watch.observe("s", "You are Kairos.", T)
        st = prefix_watch.stats("s")
        self.assertEqual((st["requests"], st["prefix_breaks"], st["tools_sent"]), (3, 0, 3))

    def test_system_change_and_tool_order_change_are_named(self):
        prefix_watch.observe("s", "You are Kairos.", T)
        prefix_watch.observe("s", "You are Kairos. Computer guidance.", T)
        self.assertEqual(prefix_watch.stats("s")["last_break"], {"part": "system", "request": 2})
        prefix_watch.observe("s", "You are Kairos. Computer guidance.", [T[0], T[2], T[1]])
        last = prefix_watch.stats("s")["last_break"]
        self.assertEqual((last["part"], last["tool_index"], last["appended"]), ("tools", 1, False))
        prefix_watch.observe("s", "You are Kairos. Computer guidance.", [T[0], T[2], T[1]] + tool_search.bridge_schemas())
        last = prefix_watch.stats("s")["last_break"]
        self.assertEqual((last["tool_index"], last["appended"]), (3, True), "an append keeps the earlier start")
        self.assertEqual(prefix_watch.stats("s")["prefix_breaks"], 3)

    def test_deferred_bytes_and_round_trips(self):
        catalog = {f"t{i}": {"server": "kairos", "description": "x" * 300, "schema": {"type": "object"}} for i in range(20)}
        prefix_watch.deferred("s", catalog, tool_search.bridge_schemas())
        for step in ("search", "describe", "call", "search", "bogus"):
            prefix_watch.discovery("s", step)
        d = prefix_watch.stats("s")["deferred"]
        self.assertEqual(d["count"], 20)
        self.assertGreater(d["kept_out_per_request"], 5000)
        self.assertEqual(d["round_trips"], {"search": 2, "describe": 1, "call": 1})

    def test_no_text_is_kept(self):
        prefix_watch.observe("s", "secret system words", T)
        self.assertNotIn("secret", repr(prefix_watch._chats["s"]))

    def test_external_brain_hook_only_with_the_flag(self):
        from core.external_brain import ExternalBrain

        class Fake:
            session_id = "chat-9"
            _messages = [{"role": "system", "content": "sys"}]
            tools = T
            _deferred = {}
            _mcp_tools = {}
        fake = Fake()
        with patch("core.host_features.enabled", return_value=False):
            ExternalBrain._watch_prefix(fake)
        self.assertIsNone(prefix_watch.stats("chat-9"))
        with patch("core.host_features.enabled", side_effect=lambda n: n == "stable_prefix_watch"):
            ExternalBrain._watch_prefix(fake)
            ExternalBrain._watch_prefix(fake)
        self.assertEqual(prefix_watch.stats("chat-9")["requests"], 2)


if __name__ == "__main__":
    unittest.main()
