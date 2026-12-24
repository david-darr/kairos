"""2.4.0 Token §4: a failed read is not run again with the same arguments in the same turn (core/repeat_reads.py,
host feature repeat_read_guard). A registered stand-in read tool; no model, no network."""
import asyncio
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory

DATA = TestDataDirectory(prefix="repeat-reads-test-")
os.environ["JARVIS_DATA_DIR"] = DATA.name
from core import tool_registry
from core.turn_taint import TurnTaint

CALLS = []


async def _stand_in(args, ctx):
    CALLS.append(dict(args))
    if args.get("path") == "missing.md" and not CREATED:
        raise FileNotFoundError("no such file")
    if args.get("path") == "log.txt":
        return "Error: Cannot find module x (a log line, not a failure)"
    return "contents of " + args.get("path", "")


CREATED = []


async def _stand_in_write(args, ctx):
    CREATED.append(args.get("path"))
    return "Saved."

NAME = "repeat_reads_stand_in"
if NAME not in tool_registry._REGISTRY:
    tool_registry.register(NAME, "A stand-in read for tests.", {"type": "object", "properties": {"path": {"type": "string"}}},
                           surfaces=tool_registry.ALL, effect=tool_registry.READ)(_stand_in)
WRITE = "repeat_reads_stand_in_write"
if WRITE not in tool_registry._REGISTRY:
    tool_registry.register(WRITE, "A stand-in write for tests.", {"type": "object", "properties": {"path": {"type": "string"}}},
                           surfaces=tool_registry.ALL, effect=tool_registry.WRITE)(_stand_in_write)


def call(args, taint, name=NAME):
    ctx = tool_registry.ToolContext(session_id=None, turn_taint=taint)
    result = asyncio.run(tool_registry.call(name, args, ctx, tool_registry.OPENAI))
    return getattr(result, "text", result)


async def _allow(ctx, name, args):
    from types import SimpleNamespace
    return SimpleNamespace(behavior="allow", reason="")


class RepeatReadTests(unittest.TestCase):
    def setUp(self):
        CALLS.clear()
        CREATED.clear()
        flag = patch("core.host_features.enabled", side_effect=lambda name: name == "repeat_read_guard")
        flag.start()
        self.addCleanup(flag.stop)

    def test_the_same_failed_read_is_answered_with_the_earlier_failure(self):
        taint = TurnTaint()
        self.assertTrue(call({"path": "missing.md"}, taint).startswith("Tool error"))
        again = call({"path": "missing.md"}, taint)
        self.assertTrue(again.startswith("Not run again"), again)
        self.assertIn("no such file", again)
        self.assertEqual(len(CALLS), 1, "the repeat never ran")

    def test_other_arguments_a_success_and_a_new_turn_run_normally(self):
        taint = TurnTaint()
        call({"path": "missing.md"}, taint)
        self.assertEqual(call({"path": "notes.md"}, taint), "contents of notes.md")
        self.assertEqual(call({"path": "notes.md"}, taint), "contents of notes.md", "a successful read may repeat")
        taint.reset()                       # the next turn: the person's retry runs
        self.assertTrue(call({"path": "missing.md"}, taint).startswith("Tool error"))
        self.assertEqual(len(CALLS), 4)

    def test_a_change_in_between_lets_the_read_run_again(self):
        taint = TurnTaint()
        call({"path": "missing.md"}, taint)
        with patch("core.permissions.gate_bot_call", new=_allow):
            self.assertEqual(call({"path": "missing.md"}, taint, WRITE), "Saved.")
        self.assertEqual(call({"path": "missing.md"}, taint), "contents of missing.md")

    def test_content_that_starts_with_error_is_not_a_failure(self):
        taint = TurnTaint()
        call({"path": "log.txt"}, taint)
        self.assertTrue(call({"path": "log.txt"}, taint).startswith("Error: Cannot find module"))
        self.assertEqual(len(CALLS), 2)

    def test_a_proxy_grant_starts_each_turn_clean(self):
        from core import tool_access
        token = tool_access.issue(None, False, None, None)
        grant = tool_access.resolve(token)
        call({"path": "missing.md"}, grant.turn_taint)
        tool_access.new_turn(token)
        self.assertTrue(call({"path": "missing.md"}, grant.turn_taint).startswith("Tool error"))
        tool_access.revoke(token)

    def test_off_every_call_runs(self):
        taint = TurnTaint()
        with patch("core.host_features.enabled", return_value=False):
            call({"path": "missing.md"}, taint)
            self.assertTrue(call({"path": "missing.md"}, taint).startswith("Tool error"))
        self.assertEqual(len(CALLS), 2)


if __name__ == "__main__":
    unittest.main()
