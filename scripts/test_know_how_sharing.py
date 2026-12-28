"""Sharing to the library reaches the audience the person chose, or says it reaches no one yet (keeps the approval).
Offline: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_know_how_sharing.py
"""
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="know-how-share-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from services import bot_skill_sharing as sharing, bot_skills  # noqa: E402
from services.agent_service import agent_service  # noqa: E402
from services.bot_skills import SkillError  # noqa: E402
from feature_isolation import start_off  # noqa: E402

start_off(*"know_how know_how_lookup know_how_profile know_how_calls know_how_learner "
           "learning_offer skill_sharing_by_level side_jobs_any_model".split())   # each is switched on where it is tested

SKILL = "---\nname: {n}\ndescription: Does it\n---\n\n# {n}\n\nStep one.\n"


class SharingTests(unittest.TestCase):
    def setUp(self):
        roster = patch.dict(agent_service._agents, {}, clear=True)
        roster.start()
        self.addCleanup(roster.stop)
        self.bot = agent_service.create("Scout", role="Watches")["id"]
        self.other = agent_service.create("Archivist")["id"]
        self.name = f"skill-{self.bot[:6].lower()}"
        value = bot_skills.install(self.bot, self.name, SKILL.format(n=self.name))
        bot_skills.set_enabled(self.bot, self.name, True, expected_revision=value["storage_revision"], reviewed_sha256=value["sha256"])

    def resolved(self, bot):
        return [s["name"] for s in bot_skills.resolve(bot)]

    def test_library_share_says_it_reaches_no_bot_yet(self):
        out = sharing.share(self.bot, self.name, audience="library", actor="person")
        self.assertEqual((out["status"], out["reaches"], out["assigned"]), ("published", "library", []))
        self.assertIn("No bot has it yet", out["message"])
        self.assertNotIn(self.name, self.resolved(self.other))

    def test_every_bot_reaches_other_bots(self):
        out = sharing.share(self.bot, self.name, audience="every", actor="person")
        self.assertEqual(out["reaches"], "every_bot")
        self.assertIn(self.name, self.resolved(self.other))

    def test_a_model_cannot_share_with_every_bot_without_the_person(self):
        sharing.set_mode(self.bot, "auto")
        out = sharing.share(self.bot, self.name, audience="every", actor="model")
        self.assertEqual(out["status"], "pending")
        self.assertNotIn(self.name, self.resolved(self.other))
        done = sharing.decide(out["request"], True)
        self.assertEqual(done["reaches"], "every_bot")
        self.assertIn(self.name, self.resolved(self.other))

    def test_ask_mode_still_waits_and_denial_shares_nothing(self):
        out = sharing.share(self.bot, self.name, actor="model")
        self.assertEqual(out["status"], "pending")
        self.assertEqual(sharing.decide(out["request"], False), {"status": "denied"})
        self.assertNotIn(self.name, self.resolved(self.other))

    def test_unknown_audience_is_still_refused(self):
        with self.assertRaises(SkillError):
            sharing.share(self.bot, self.name, audience="department:x", actor="person")


class ShareRouteTests(SharingTests):
    def setUp(self):
        super().setUp()
        from fastapi.testclient import TestClient
        from app import app
        self.client = TestClient(app)

    def on(self):
        from core import host_features
        return patch.object(host_features, "_overrides", return_value={"know_how": True})

    def test_the_share_control_behind_the_flag(self):
        url = f"/api/bots/{self.bot}/skills/{self.name}/share"
        self.assertEqual(self.client.post(url, json={"audience": "every"}).status_code, 404)
        self.assertNotIn("pending_shares", self.client.get(f"/api/bots/{self.bot}/skills").json())
        with self.on():
            self.assertEqual(self.client.post(url, json={"audience": "room:x"}).status_code, 400)
            kept = self.client.post(url, json={"audience": "library"}).json()
            self.assertEqual(kept["reaches"], "library")
            self.assertNotIn(self.name, self.resolved(self.other))
            out = self.client.post(url, json={"audience": "every"}).json()
            self.assertEqual((out["reaches"], out["message"]), ("every_bot", "Shared with every bot."))
            self.assertIn(self.name, self.resolved(self.other))

    def test_the_bots_waiting_share_is_listed_for_that_bot_only(self):
        sharing.share(self.bot, self.name, audience="every", actor="model")
        with self.on():
            mine = self.client.get(f"/api/bots/{self.bot}/skills").json()["pending_shares"]
            self.assertEqual([(r["name"], r["audience"]) for r in mine], [(self.name, "every")])
            self.assertEqual(self.client.get(f"/api/bots/{self.other}/skills").json()["pending_shares"], [])


if __name__ == "__main__":
    unittest.main()
