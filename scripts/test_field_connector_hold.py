"""A newly added connector's tools are held until the owner accepts them (field report item 10; host feature
connector_tool_hold). Run: python scripts/test_field_connector_hold.py"""
import os
import sys
import tempfile
import unittest
from pathlib import Path

_DATA = tempfile.TemporaryDirectory(prefix="kairos-hold-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import integrations, settings  # noqa: E402
from feature_isolation import one_feature_at_a_time  # noqa: E402

one_feature_at_a_time()

TOOLS = [{"name": "list_things", "description": "Reads", "schema": {}}, {"name": "send_text", "description": "Texts", "schema": {}}]


class Hold(unittest.TestCase):
    def tearDown(self):
        settings.update_settings(host_features={})

    def add(self, name):
        return integrations.create_mcp_server(name, "http", None, None, "https://example.com/mcp-" + name, None, None)

    def test_off_the_first_check_pins_everything(self):
        item = self.add("pinned")
        masked = integrations.record_check(item["id"], tools=TOOLS)
        self.assertEqual(masked["held_tools"], [])

    def test_on_every_tool_is_held_with_its_description(self):
        settings.update_settings(host_features={"connector_tool_hold": True})
        item = self.add("held")
        masked = integrations.record_check(item["id"], tools=TOOLS)
        self.assertEqual([t["name"] for t in masked["held_tools"]], ["list_things", "send_text"])
        self.assertTrue(all(t["kind"] == "new" and t["description"] for t in masked["held_tools"]))
        self.assertEqual(integrations.hidden_tools([item["id"]])["held"], {"list_things", "send_text"})
        self.assertEqual(masked["status"]["tools"], 0)
        again = integrations.record_check(item["id"], tools=TOOLS)
        self.assertEqual(len(again["held_tools"]), 2, "a second check does not pin them")

    def test_accepting_releases_only_that_tool(self):
        settings.update_settings(host_features={"connector_tool_hold": True})
        item = self.add("accept")
        integrations.record_check(item["id"], tools=TOOLS)
        masked = integrations.accept_tools(item["id"], ["list_things"])
        self.assertEqual([t["name"] for t in masked["held_tools"]], ["send_text"])
        self.assertEqual(integrations.hidden_tools([item["id"]])["accept"], {"send_text"})


if __name__ == "__main__":
    unittest.main()
