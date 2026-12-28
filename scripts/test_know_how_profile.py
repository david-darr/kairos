"""About you reaches ordinary chats and Kip, capped, only while on, and only the one profile.
Offline: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_know_how_profile.py
"""
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
_DATA = tempfile.TemporaryDirectory(prefix="know-how-profile-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ.pop("AUTH_ENABLED", None)

from core import host_features
from core.auth import SINGLE_USER
from core.session_manager import session_manager
from services import bot_profile, bot_turn_context, standing_rules
from services.agent_service import agent_service
from feature_isolation import start_off  # noqa: E402

start_off(*"know_how know_how_lookup know_how_profile know_how_calls know_how_learner "
           "learning_offer skill_sharing_by_level side_jobs_any_model".split())   # each is switched on where it is tested


def flags(value):
    return patch.object(host_features, "_overrides", return_value=dict(value))


class ProfileTests(unittest.TestCase):
    def setUp(self):
        bot_profile.ROOT = tempfile.mkdtemp(dir=_DATA.name)
        roster = patch.dict(agent_service._agents, {}, clear=True)
        roster.start()
        self.addCleanup(roster.stop)

    def tearDown(self):
        bot_profile.ROOT = None

    def write(self, text):
        bot_profile.put_about(SINGLE_USER, text, bot_profile.get_about(SINGLE_USER)["hash"])

    def chat(self):
        return session_manager.create_session("t")["id"]

    def test_off_is_identical_and_on_adds_it_after_rules_capped_and_stable(self):
        sid = self.chat()
        with flags({}):
            before = standing_rules.for_session(sid)
        self.write("I run a bakery in Leeds. " * 200)
        with flags({}):
            self.assertEqual(standing_rules.for_session(sid), before)
        with flags({"know_how_profile": True, "standing_rules": True}):
            standing_rules.add(SINGLE_USER, "Answer in British English")
            first = standing_rules.for_session(sid)
            self.assertEqual(first, standing_rules.for_session(sid))
            self.assertLess(first.index("British English"), first.index("About the person"))
            self.assertIn("bakery", first)
            self.assertLessEqual(len(bot_profile.chat_block(SINGLE_USER)),
                                 bot_profile.CHAT_CHARS + len(bot_profile.CHAT_HEADER) + 4)

    def test_no_profile_adds_nothing(self):
        with flags({"know_how_profile": True}):
            self.assertNotIn("About the person", standing_rules.for_session(self.chat()))

    def test_bot_and_kip_chats_keep_their_one_copy(self):
        self.write("I like short answers.")
        bot = agent_service.create("Kip")["id"]
        sid = self.chat()
        session_manager.set_agent(sid, bot, "Kip")
        with flags({"know_how_profile": True}):
            self.assertNotIn("About the person", standing_rules.for_session(sid))
        scope = bot_turn_context.scope_for_session(sid)
        prepared = bot_turn_context.prepare(scope, "hello")
        self.assertIn("I like short answers.", prepared.context)


if __name__ == "__main__":
    unittest.main()
