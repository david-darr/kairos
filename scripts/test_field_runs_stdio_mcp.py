"""A local (stdio) MCP server added from chat (2.4.0 field runs, field report item 19; host feature
add_mcp_stdio_from_chat).

- Off: add_mcp_server with stdio is refused and nothing is asked or written.
- On: the owner's approval card shows the exact command and arguments, always prompted; a denial writes nothing; an
  approval adds the server and holds its tools.
- Never on a turn that read outside content, in an unattended task, or without a live chat.
- Bad commands (several lines, too many or too long arguments) are refused before any card.

Fakes only (no program is started). Run: python scripts/test_field_runs_stdio_mcp.py
"""
import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-stdio-mcp-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import integrations, permissions, settings, tool_registry  # noqa: E402
from core.turn_taint import TurnTaint  # noqa: E402
from routes import integrations_routes  # noqa: E402
from feature_isolation import one_feature_at_a_time  # noqa: E402

one_feature_at_a_time()

ARGS = {"name": "Notes Tool", "mcp_type": "stdio", "command": "npx", "command_args": ["-y", "some-notes-server", "--dir", "my notes"]}


def ctx(**kwargs):
    return tool_registry.ToolContext(session_id="s1", is_admin=True, **kwargs)


def call(args=None, context=None):
    return asyncio.run(tool_registry.call("add_mcp_server", args or ARGS, context or ctx(), tool_registry.OPENAI))


class Stdio(unittest.TestCase):
    def tearDown(self):
        settings.update_settings(host_features={})

    def test_off_refuses_without_asking(self):
        with patch.object(permissions, "decide", new=AsyncMock()) as ask:
            self.assertTrue(call().startswith("Not added: adding a local"))
            ask.assert_not_awaited()

    def test_the_card_shows_the_exact_command_and_a_denial_writes_nothing(self):
        settings.update_settings(host_features={"add_mcp_stdio_from_chat": True})
        before = integrations.list_integrations()
        with patch.object(permissions, "decide", new=AsyncMock(return_value=permissions.Decision("deny", "Declined"))) as ask:
            self.assertEqual(call(), "Not added: Declined")
        self.assertTrue(ask.await_args.kwargs["force_prompt"])
        shown = ask.await_args.kwargs["description"]
        self.assertIn("npx -y some-notes-server --dir 'my notes'", shown)
        self.assertEqual(integrations.list_integrations(), before)

    def test_an_approval_adds_it_through_the_one_add_path(self):
        settings.update_settings(host_features={"add_mcp_stdio_from_chat": True})
        done = {"id": "x", "status": {"state": "working"}, "held_tools": [{"name": "read_note"}]}
        with patch.object(permissions, "decide", new=AsyncMock(return_value=permissions.Decision("allow"))), \
             patch.object(integrations_routes, "add_mcp_server", new=AsyncMock(return_value=done)) as add:
            result = call()
        self.assertTrue(result.startswith("Added the local MCP server"), result)
        body = add.await_args.args[0]
        self.assertEqual((body.mcp_type, body.command, body.args), ("stdio", "npx", ARGS["command_args"]))
        self.assertIn("read_note", result)

    def test_refused_where_a_program_must_not_start(self):
        settings.update_settings(host_features={"add_mcp_stdio_from_chat": True})
        tainted = TurnTaint()
        tainted.mark("web")
        with patch.object(permissions, "decide", new=AsyncMock()) as ask:
            for context in (ctx(turn_taint=tainted), ctx(task_id="t1"), ctx(helper=True),
                            tool_registry.ToolContext(is_admin=True)):
                self.assertFalse(call(context=context).startswith("Added"), context)
            ask.assert_not_awaited()

    def test_bad_commands_are_refused_before_any_card(self):
        settings.update_settings(host_features={"add_mcp_stdio_from_chat": True})
        with patch.object(permissions, "decide", new=AsyncMock()) as ask:
            for bad in ({"command": "npx\nrm -rf /"}, {"command": ""}, {"command": " npx"}, {"command_args": ["x"] * 21},
                        {"command_args": ["x" * 501]}, {"command_args": "not a list"}):
                self.assertTrue(call({**ARGS, **bad}).startswith("Not added:"), bad)
            ask.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
