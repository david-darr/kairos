"""2.4.0 Bots Make page: a bot or a team drafted from one sentence (services/bot_make_draft.py, host feature
bots_make_page, off). A stand-in model; nothing is made, a team is only kept as a draft.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_bots_make_draft.py"""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-make-draft-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from core import host_features  # noqa: E402
from core.middleware import require_admin, require_user  # noqa: E402
from routes import agent_routes, bot_lifecycle_routes  # noqa: E402
from services import bot_make_draft  # noqa: E402
from services.agent_service import agent_service  # noqa: E402

app = FastAPI()
app.include_router(agent_routes.router)
app.include_router(bot_lifecycle_routes.router)
app.dependency_overrides[require_user] = lambda: "david"
app.dependency_overrides[require_admin] = lambda: "david"
web = TestClient(app)

BOT = {"kind": "bot", "profile": {"name": "Ledger", "role": "Tracks invoices", "soul": "Careful and brief.",
                                  "approval_mode": "auto"},
       "routines": [{"name": "Morning check", "prompt": "List unpaid invoices", "schedule_kind": "daily", "run_time": "08:00"}],
       "memory_seed": [{"section": "Preferences", "text": "Amounts in euros"}]}
TEAM = {"kind": "team", "team": {"team_name": "Research", "bots": [
    {"name": "Lead", "role": "Plans", "lead": True, "connections": ["GitHub"]},
    {"name": "Writer", "role": "Writes"}], "rooms": [{"name": "Drafts", "members": ["Lead", "Writer"]}],
    "monthly_cap_usd": 500}}


class Draft(unittest.TestCase):
    on = True

    def setUp(self):
        real = host_features.enabled
        self.asked = []
        self.answer = json.dumps(BOT)

        async def model(text, endpoint_id):
            self.asked.append((text, endpoint_id))
            return "Here it is:\n```json\n" + self.answer + "\n```"
        for patcher in (patch.object(host_features, "enabled", side_effect=lambda n: self.on if n == "bots_make_page" else real(n)),
                        patch.object(bot_make_draft, "ask_model", model)):
            patcher.start()
            self.addCleanup(patcher.stop)
        self.before = set(agent_service._agents)

    def test_one_bot_in_the_configured_shape_made_nowhere(self):
        got = web.post("/api/agents/draft", json={"description": "A bot that watches my invoices", "endpoint_id": "e1"})
        self.assertEqual(got.status_code, 200, got.text)
        body = got.json()
        self.assertEqual(body["kind"], "bot")
        self.assertEqual((body["draft"]["approval_mode"], body["draft"]["profile"]["name"]), ("ask", "Ledger"))
        self.assertNotIn("approval_mode", body["draft"]["profile"], "only known profile fields pass")
        self.assertEqual(body["draft"]["memory_seed"], [{"section": "Preferences", "text": "Amounts in euros"}])
        self.assertEqual(len(body["draft"]["routines"]), 1)
        self.assertIn("A bot that watches my invoices", self.asked[0][0])
        self.assertEqual(self.asked[0][1], "e1")
        self.assertEqual(set(agent_service._agents), self.before, "nothing is made")

    def test_a_team_is_kept_as_a_draft_with_connections_off(self):
        self.answer = json.dumps(TEAM)
        with patch("core.bot_team_maker._connections_by_name", return_value={}):
            body = web.post("/api/agents/draft", json={"description": "A research team"}).json()
        self.assertEqual(body["kind"], "team")
        from services import bot_team_drafts
        self.assertFalse(bot_team_drafts.get(body["draft_id"], "david").get("connections_on"))
        self.assertEqual([b["name"] for b in body["summary"]["bots"]], ["Lead", "Writer"])
        self.assertEqual(set(agent_service._agents), self.before)

    def test_the_person_changes_the_team_bots_before_install(self):
        self.answer = json.dumps(TEAM)
        with patch("core.bot_team_maker._connections_by_name", return_value={}):
            draft_id = web.post("/api/agents/draft", json={"description": "A research team"}).json()["draft_id"]
            url = f"/api/bot-lifecycle/team-drafts/{draft_id}"
            got = web.patch(url, json={"bots": [{"key": "bot-1", "name": "Boss", "avatar": {"color": "#B9D2E3"}},
                                                {"name": "Checker", "role": "Checks facts"}]})
            self.assertEqual(got.status_code, 200, got.text)
            summary = got.json()["summary"]
            self.assertEqual([(b["name"], b["lead"]) for b in summary["bots"]], [("Boss", True), ("Checker", False)])
            self.assertEqual(summary["bots"][0]["color"], "#b9d2e3")
            self.assertEqual(summary["rooms"][0]["members"], ["Boss"], "the room follows the rename and drops Writer")
            self.assertEqual(got.json()["id"], draft_id)
            self.assertEqual(web.patch(url, json={"bots": [{"key": "bot-9"}]}).status_code, 422)
            self.assertEqual(web.patch(url, json={"bots": [{"name": "A", "role": "x", "lead": True},
                                                           {"name": "B", "role": "y", "lead": True}]}).status_code, 422)
            self.assertEqual(web.patch(url, json={"bots": [{"name": "No role"}]}).status_code, 422)
        from services import bot_team_drafts
        old = bot_team_drafts.save(owner="david", session_id="chat-old", package={}, models={}, connections={},
                                   connections_on=False, summary={})
        self.assertEqual(web.patch(f"/api/bot-lifecycle/team-drafts/{old['id']}", json={"bots": [{"name": "A", "role": "x"}]}).status_code, 409)
        self.assertEqual(set(agent_service._agents), self.before, "nothing is made")

    def test_a_bad_answer_or_empty_description_is_refused(self):
        self.answer = "I cannot help"
        self.assertEqual(web.post("/api/agents/draft", json={"description": "x"}).status_code, 502)
        self.assertEqual(web.post("/api/agents/draft", json={"description": "   "}).status_code, 422)
        self.answer = json.dumps({**BOT, "memory_seed": [{"section": "Nope", "text": "x"}]})
        self.assertEqual(web.post("/api/agents/draft", json={"description": "x"}).status_code, 502)

    def test_off_is_404_and_asks_no_model(self):
        self.on = False
        self.assertEqual(web.post("/api/agents/draft", json={"description": "A bot"}).status_code, 404)
        self.assertEqual(self.asked, [])
        self.assertEqual(web.patch("/api/bot-lifecycle/team-drafts/x", json={"bots": [{"name": "A"}]}).status_code, 404)


if __name__ == "__main__":
    unittest.main(verbosity=2)
