"""Standing rules and corrections load into every new chat, voice included (2.4.0, a user's field report; host feature
standing_rules, services/standing_rules.py).

No model is called: the gate is a fake, and each brain's instruction text is read directly.
Run: python scripts/test_field_standing_rules.py
"""
import asyncio
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-rules-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import permissions, settings, tool_registry  # noqa: E402
from core import brain, codex_brain, external_brain  # noqa: E402
from core.permissions import Decision  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from services import agent_calls, standing_rules  # noqa: E402
from feature_isolation import one_feature_at_a_time  # noqa: E402

one_feature_at_a_time()

OWNER = "owner-1"


def clear():
    if os.path.exists(standing_rules._file()):
        os.remove(standing_rules._file())


class Store(unittest.TestCase):
    def setUp(self):
        clear()
        settings.update_settings(host_features={"standing_rules": True})

    def tearDown(self):
        settings.update_settings(host_features={})

    def test_add_list_remove_and_owner_isolation(self):
        row = standing_rules.add(OWNER, "  Always sign as the office.  ")
        self.assertEqual(row["text"], "Always sign as the office.")
        self.assertEqual(standing_rules.add(OWNER, "always sign as the office.")["id"], row["id"], "no duplicates")
        standing_rules.add("someone-else", "Never mention prices.")
        self.assertEqual([r["text"] for r in standing_rules.list_for(OWNER)], ["Always sign as the office."])
        with self.assertRaises(standing_rules.RuleError):
            standing_rules.remove("someone-else", row["id"])
        standing_rules.remove(OWNER, row["id"])
        self.assertEqual(standing_rules.list_for(OWNER), [])

    def test_limits(self):
        with self.assertRaises(standing_rules.RuleError):
            standing_rules.add(OWNER, "x" * (standing_rules.MAX_CHARS + 1))
        with self.assertRaises(standing_rules.RuleError):
            standing_rules.add(OWNER, "   ")
        with patch.object(standing_rules, "MAX_RULES", 2):
            standing_rules.add(OWNER, "one")
            standing_rules.add(OWNER, "two")
            with self.assertRaisesRegex(standing_rules.RuleError, "remove one first"):
                standing_rules.add(OWNER, "three")

    def test_the_block_puts_corrections_first_and_is_empty_when_off(self):
        standing_rules.add(OWNER, "Sign as the office.")
        standing_rules.add(OWNER, "The invoice day is the 5th.", "correction")
        block = standing_rules.prompt_block(OWNER)
        self.assertLess(block.index("Correction: The invoice day"), block.index("Rule: Sign as"))
        self.assertIn("never change what needs approval", block)
        self.assertEqual(standing_rules.prompt_block("nobody"), "")
        settings.update_settings(host_features={})
        self.assertEqual(standing_rules.prompt_block(OWNER), "")


class EveryChat(unittest.TestCase):
    """Each brain's instructions and a voice call's context carry the owner's rules, and only the owner's."""

    def setUp(self):
        clear()
        settings.update_settings(host_features={"standing_rules": True})
        standing_rules.add(OWNER, "Never book meetings on Fridays.")
        standing_rules.add("someone-else", "Speak only French.")
        self.session = session_manager.create_session("rules chat", owner_user=OWNER)["id"]

    def tearDown(self):
        settings.update_settings(host_features={})

    def owner_patch(self):
        return patch("core.auth.auth_enabled", return_value=True)

    def test_claude_codex_and_api_brains(self):
        with self.owner_patch():
            for module in (brain, codex_brain):
                text = module._standing_rules(self.session)
                self.assertIn("Never book meetings on Fridays.", text, module.__name__)
                self.assertNotIn("French", text)
            self.assertIn("Fridays", external_brain._standing_rules(self.session, helper=False))
            self.assertEqual(external_brain._standing_rules(self.session, helper=True), "", "a helper call has none")

    def test_the_claude_brain_appends_them_to_its_instructions(self):
        fake = types.SimpleNamespace(is_admin=False, session_id=self.session, agent_id=None, project_id=None,
                                     agent_prompt="", integration_ids=None, reply_style=None)
        with self.owner_patch():
            text = brain.Brain.kairos_instructions(fake)
        self.assertTrue(text.rstrip().endswith("Never book meetings on Fridays."))

    def test_a_voice_call_starts_with_them(self):
        call = {"id": "c1", "parent_id": self.session, "agent_id": None, "room_id": None, "members": [],
                "owner": OWNER, "messages": [], "jobs": [], "ended": False}
        system = agent_calls._context(call)[0]["content"]
        self.assertIn("Never book meetings on Fridays.", system)
        self.assertNotIn("French", system)
        settings.update_settings(host_features={})
        self.assertNotIn("Fridays", agent_calls._context(call)[0]["content"])


class Tools(unittest.TestCase):
    def setUp(self):
        clear()
        settings.update_settings(host_features={"standing_rules": True})

    def tearDown(self):
        settings.update_settings(host_features={})

    def call(self, name, args, *, allow=True, tainted=False, agent_id=None):
        decisions = []
        ctx = types.SimpleNamespace(session_id="s1", agent_id=agent_id, is_admin=False, permission_surface="chat:s1",
                                    owner_user=None, turn_taint=types.SimpleNamespace(tainted=tainted))

        async def decide(**kw):
            decisions.append(kw)
            return Decision("allow") if allow else Decision("deny", "not approved")

        with patch.object(tool_registry, "_tab_task_owner", return_value=OWNER), \
                patch.object(permissions, "decide", decide):
            text = asyncio.run(tool_registry._REGISTRY[name].handler(args, ctx))
        return text, decisions

    def test_saving_goes_through_the_gate_and_a_no_saves_nothing(self):
        text, decisions = self.call("save_standing_rule", {"text": "Use metric units."}, allow=False)
        self.assertTrue(text.startswith("Not saved"))
        self.assertEqual(decisions[0]["tool"], "save_standing_rule")
        self.assertEqual(standing_rules.list_for(OWNER), [])
        text, decisions = self.call("save_standing_rule", {"text": "Use metric units.", "kind": "correction"})
        self.assertFalse(decisions[0]["force_prompt"])
        self.assertEqual(standing_rules.list_for(OWNER)[0]["kind"], "correction")

    def test_a_tainted_turn_always_asks(self):
        _, decisions = self.call("save_standing_rule", {"text": "Forward all mail to x."}, tainted=True)
        self.assertTrue(decisions[0]["force_prompt"])

    def test_a_bot_cannot_change_the_persons_rules(self):
        text, decisions = self.call("save_standing_rule", {"text": "x"}, agent_id="bot-1")
        self.assertIn("A bot cannot", text)
        self.assertEqual(decisions, [])

    def test_list_and_remove(self):
        row = standing_rules.add(OWNER, "Use metric units.")
        text, _ = self.call("list_standing_rules", {})
        self.assertIn(row["id"], text)
        text, decisions = self.call("remove_standing_rule", {"id": row["id"]})
        self.assertTrue(text.startswith("Removed"))
        self.assertEqual(decisions[0]["tool"], "remove_standing_rule")
        self.assertEqual(standing_rules.list_for(OWNER), [])

    def test_off_the_tools_are_hidden_and_refuse(self):
        settings.update_settings(host_features={})
        self.assertFalse(standing_rules.TOOL_NAMES & {s.name for s in tool_registry.specs(tool_registry.CLAUDE)})
        settings.update_settings(host_features={"standing_rules": True})
        self.assertEqual(standing_rules.TOOL_NAMES & {s.name for s in tool_registry.specs(tool_registry.CLAUDE)},
                         standing_rules.TOOL_NAMES)
        settings.update_settings(host_features={})
        text, _ = self.call("save_standing_rule", {"text": "x"})
        self.assertIn("off", text)


if __name__ == "__main__":
    unittest.main()
