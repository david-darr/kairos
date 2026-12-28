"""What Settings > Connectors says about bots, proved on the Codex and API tool path (core/mcp_bridge.py): a bot ignores
a tool's Allowed and Ask and follows its own approval level; Off refuses it. A chat still gets the tool's mode."""
import asyncio
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
fixture = tempfile.TemporaryDirectory(prefix="kairos-connector-bots-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = str(Path(fixture.name) / "data")

from core import app_spend, connector_modes, mcp_bridge, permissions  # noqa: E402


class BotsIgnoreAllowedAndAsk(unittest.TestCase):
    def call(self, mode, agent_id):
        seen = []

        async def decide(**kwargs):
            seen.append(kwargs["connector_mode"])
            return permissions.Decision("deny", "stop here")

        spec = {"server": "Mail", "name": "send_message", "description": "", "config": {"type": "http", "url": "u"}}
        ctx = types.SimpleNamespace(read_only=False, session_id="s", turn_taint=None, agent_id=agent_id,
                                    permission_surface="chat:s", is_admin=True, invocation_id=None)
        with patch.object(mcp_bridge.integrations, "list_mcp_servers_runtime", return_value={"Mail": spec["config"]}), \
                patch.object(mcp_bridge.bot_grants, "mcp_refusal", return_value=None), \
                patch.object(mcp_bridge.bot_grants, "mcp_ident", return_value="Mail"), \
                patch.object(mcp_bridge.tool_registry, "session_read_only", return_value=False), \
                patch.object(connector_modes, "mode_for", return_value=mode), \
                patch.object(permissions, "decide", decide):
            answer = asyncio.run(mcp_bridge.call_tool("send_message", {}, spec, None, ctx))
        return answer, seen

    def test_a_chat_gets_the_tools_mode_and_a_bot_does_not(self):
        for mode in (connector_modes.ASK, connector_modes.ALLOW):
            with patch.object(app_spend, "spends", return_value=False):       # an app whose tools are known to cost nothing
                self.assertEqual(self.call(mode, None)[1], [mode])
                self.assertEqual(self.call(mode, "b-1")[1], [None])
            # specs/connector-results.md, what is paid for asks: "No list, or an app nobody knows: it asks". This made-up app has none, so its Allowed asks in a chat.
            self.assertEqual(self.call(mode, None)[1], [connector_modes.ASK])

    def test_off_applies_to_a_bot_too(self):
        answer, seen = self.call(connector_modes.OFF, "b-1")
        self.assertIn("turned off in Settings > Connectors", answer)
        self.assertEqual(seen, [], "nobody is asked")


if __name__ == "__main__":
    unittest.main(verbosity=2)
