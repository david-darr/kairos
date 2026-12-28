"""Unattended connectors (2.4.0 field runs, field report item 2).

- connector_space_names is on by default: a Kairos connector named "My Server" is the task's own server.
- task_connectors_unattended: a tool set to Allowed in Settings > Connectors runs in a plain scheduled task without
  asking only when the feature is on and the task's owner switched on connectors_run_unattended. A send or a delete
  still asks; Ask still asks; a bot's task never takes the path; only the owner's own edit sets the option.

No model or network: the gate only. Run: python scripts/test_field_runs_connectors.py
"""
import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-fr-conn-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import connector_modes, host_features, permissions, settings  # noqa: E402
from core.brain import mcp_server  # noqa: E402
from services.task_service import task_service  # noqa: E402
from feature_isolation import one_feature_at_a_time  # noqa: E402

one_feature_at_a_time()


async def decide(task_id, tool, mode, force=False):
    # A short timeout: a call that is not allowed straight away would wait for the owner; here it times out and denies.
    return await permissions.decide(surface=f"task:{task_id}", tool=tool, arguments={"q": "x"}, connector_mode=mode,
                                    timeout=0.05, force_prompt=force)


class Unattended(unittest.TestCase):
    def setUp(self):
        self._wait = patch.object(permissions, "_unattended_wait", lambda: 0.05)
        self._wait.start()
        self.task = task_service.create_task("Sync", "sync the board", "interval", interval_seconds=3600)

    def tearDown(self):
        self._wait.stop()
        settings.update_settings(host_features={})
        task_service.delete_task(self.task["id"])

    def on(self):
        settings.update_settings(host_features={"task_connectors_unattended": True})

    def test_space_names_on_by_default(self):
        self.assertTrue(host_features.enabled("connector_space_names"))
        self.assertEqual(mcp_server("mcp__My_Server__list_items", {"My Server"}), "My Server")

    def test_off_an_allowed_tool_still_asks(self):
        task_service.update_task(self.task["id"], as_person=True, connectors_run_unattended=True)
        decision = asyncio.run(decide(self.task["id"], "mcp__Board__update_card", "allow"))
        self.assertNotEqual(decision.behavior, "allow")

    def test_on_but_task_option_off_still_asks(self):
        self.on()
        decision = asyncio.run(decide(self.task["id"], "mcp__Board__update_card", "allow"))
        self.assertNotEqual(decision.behavior, "allow")

    def test_on_with_option_allowed_runs(self):
        self.on()
        task_service.update_task(self.task["id"], as_person=True, connectors_run_unattended=True)
        decision = asyncio.run(decide(self.task["id"], "mcp__Board__update_card", "allow"))
        self.assertEqual(decision.behavior, "allow")
        self.assertIn("unattended", decision.reason)

    def test_sends_and_deletes_still_ask(self):
        self.on()
        task_service.update_task(self.task["id"], as_person=True, connectors_run_unattended=True)
        for tool in ("mcp__Board__send_message", "mcp__Board__share_doc", "mcp__Board__delete_card",
                     "mcp__Board__post_update", "mcp__Board__forward"):
            self.assertNotEqual(asyncio.run(decide(self.task["id"], tool, "allow")).behavior, "allow", tool)

    def test_ask_and_tainted_still_ask(self):
        self.on()
        task_service.update_task(self.task["id"], as_person=True, connectors_run_unattended=True)
        self.assertNotEqual(asyncio.run(decide(self.task["id"], "mcp__Board__update_card", "ask")).behavior, "allow")
        self.assertEqual(connector_modes.effective("allow", "update_card", tainted=True), "ask",
                         "the caller turns Allowed into Ask once the run read outside text")
        self.assertNotEqual(asyncio.run(decide(self.task["id"], "mcp__Board__update_card", "allow", force=True)).behavior,
                            "allow")

    def test_only_the_owners_edit_sets_it(self):
        with self.assertRaises(ValueError):
            task_service.update_task(self.task["id"], connectors_run_unattended=True)
        task_service.update_task(self.task["id"], as_person=True, connectors_run_unattended=True)
        self.assertTrue(task_service.get_task(self.task["id"])["connectors_run_unattended"])
        task_service.update_task(self.task["id"], as_person=True, connectors_run_unattended=False)
        self.assertNotIn("connectors_run_unattended", task_service.get_task(self.task["id"]))

    def test_sends_or_removes(self):
        self.assertTrue(connector_modes.sends_or_removes("sendMessage"))
        self.assertTrue(connector_modes.sends_or_removes("delete_item"))
        self.assertFalse(connector_modes.sends_or_removes("update_card"))
        self.assertFalse(connector_modes.sends_or_removes("create_note"))


if __name__ == "__main__":
    unittest.main()
