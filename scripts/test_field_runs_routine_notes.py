"""A routine writes its own notes without asking, at any level (2.4.0 field runs, field report item 31; host feature
routine_own_notes).

- Off: Ask and read-and-draft routines still ask or refuse a notebook write, as before.
- On: a routine run's notebook write goes ahead at Ask, Edits and read-and-draft.
- Only the two own-notebook tools, only a routine run: a chat's write at Ask still asks, and a send or another edit
  from the same routine still asks or is refused.

Fakes only. Run: python scripts/test_field_runs_routine_notes.py
"""
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-routine-notes-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import bot_policy, settings  # noqa: E402
from services.agent_service import agent_service  # noqa: E402
from feature_isolation import one_feature_at_a_time  # noqa: E402

one_feature_at_a_time()


class OwnNotes(unittest.TestCase):
    def setUp(self):
        self.bot = agent_service.create(name="Note Keeper", role="Keeps notes")

    def tearDown(self):
        settings.update_settings(host_features={})
        agent_service.delete(self.bot["id"])

    def decide(self, tool, mode, routine=True, access="work"):
        run = {"bot_id": self.bot["id"], "access": access, "routine_id": "r1"} if routine else None
        real = bot_policy.effective_policy

        def policy(*args, **kwargs):
            from dataclasses import replace
            return replace(real(*args, **kwargs), mode=mode)
        with patch.object(bot_policy, "run_context", lambda bot_id=None: run), patch.object(bot_policy, "effective_policy", policy):
            out = bot_policy.authorize_operation(bot_id=self.bot["id"], tool=tool, arguments={"action": "append"})
        return out.action

    def test_off_nothing_changes(self):
        self.assertEqual(self.decide("notebook_action", "ask"), "ask")
        self.assertEqual(self.decide("notebook_action", "ask", access="read-and-draft"), "deny")

    def test_on_a_routine_writes_its_notes_at_every_level(self):
        settings.update_settings(host_features={"routine_own_notes": True})
        for tool in ("notebook_action", "agent_remember"):
            for mode in ("ask", "edits"):
                self.assertEqual(self.decide(tool, mode), "allow", (tool, mode))
        self.assertEqual(self.decide("notebook_action", "ask", access="read-and-draft"), "allow")
        self.assertEqual(self.decide("notebook_action", "full"), "allow")

    def test_only_a_routine_and_only_notes(self):
        settings.update_settings(host_features={"routine_own_notes": True})
        self.assertEqual(self.decide("notebook_action", "ask", routine=False), "ask")
        self.assertNotEqual(self.decide("send_email", "ask"), "allow")
        self.assertEqual(self.decide("send_email", "ask", access="read-and-draft"), "deny")


if __name__ == "__main__":
    unittest.main()
