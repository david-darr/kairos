"""Managing bots from chat: a batch, a preview card, Apply and Undo, and the owner's hourly cap (2.4.0 field runs, field
report item 28; host feature bot_manage_from_chat).

- Off: the tool is not listed, the routes answer 404, the cap stays 5.
- manage_bots only prepares a batch: no bot changes until Apply. Several changes in one batch; archive, unarchive, edit.
- Access, approval level, routines, connectors and the model are refused by name; built-in bots are refused.
- Apply changes each bot; Undo restores while the bot still holds what Apply wrote, and leaves a later edit alone.
- Another person cannot read or press a batch.
- The cap is the owner's (1 to 50), only through the admin route.

Fakes only. Run: python scripts/test_field_runs_bot_manage.py
"""
import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path

_DATA = tempfile.TemporaryDirectory(prefix="kairos-bot-manage-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from core import bot_maker_tools, settings, tool_registry  # noqa: E402
from core.middleware import require_user  # noqa: E402
from routes import bot_manage_routes  # noqa: E402
from services import bot_manage  # noqa: E402
from services.agent_service import agent_service  # noqa: E402

app = FastAPI()
app.include_router(bot_manage_routes.router)
who = {"user": "owner"}
app.dependency_overrides[require_user] = lambda: who["user"]
client = TestClient(app)


class Manage(unittest.TestCase):
    def setUp(self):
        settings.update_settings(host_features={"bot_manage_from_chat": True})
        who["user"] = "owner"
        self.visible = agent_service.create(name="Keeper", role="Stays visible")
        self.bot = agent_service.create(name="Old Scout", role="Looks things up")
        self.other = agent_service.create(name="Old Writer", role="Drafts text")

    def tearDown(self):
        settings.update_settings(host_features={}, bot_creation_cap_per_hour=None)
        for a in (self.visible, self.bot, self.other):
            try:
                agent_service.delete(a["id"])
            except Exception:
                pass

    def plan(self, changes):
        return bot_manage.plan(changes, session_id="s1", owner="owner")

    def test_planning_changes_nothing(self):
        batch = self.plan([{"bot": "Old Scout", "action": "archive"}, {"bot": self.other["id"], "action": "edit", "role": "Edits text"}])
        self.assertEqual(batch["state"], "preview")
        self.assertFalse(agent_service.get(self.bot["id"]).get("hidden"))
        self.assertEqual(agent_service.get(self.other["id"])["role"], "Drafts text")

    def test_refusals(self):
        for change, word in [({"bot": "Old Scout", "action": "edit", "approval_mode": "full"}, "approval"),
                             ({"bot": "Old Scout", "action": "edit", "access": "all"}, "access"),
                             ({"bot": "Old Scout", "action": "edit", "integration_ids": ["x"]}, "integration"),
                             ({"bot": "No Such Bot", "action": "archive"}, "no bot"),
                             ({"bot": "Old Scout", "action": "delete"}, "action is one of"),
                             ({"bot": "Old Scout", "action": "edit"}, "say what to edit"),
                             ({"bot": "Old Scout", "action": "unarchive"}, "already")]:
            with self.assertRaises(bot_manage.Refused) as caught:
                self.plan([change])
            self.assertIn(word, str(caught.exception).lower() if word != "action is one of" else str(caught.exception))
        with self.assertRaises(bot_manage.Refused):
            self.plan([{"bot": "Old Scout", "action": "archive"}] * 11)
        with self.assertRaises(bot_manage.Refused):
            self.plan([{"bot": "Old Scout", "action": "archive"}, {"bot": self.bot["id"], "action": "edit", "role": "x"}])

    def test_apply_then_undo(self):
        batch = self.plan([{"bot": "Old Scout", "action": "archive"}, {"bot": "Old Writer", "action": "edit", "role": "Edits text"}])
        shown = client.get(f"/api/bot-manage/{batch['id']}").json()
        self.assertEqual(shown["state"], "preview")
        self.assertEqual(client.post(f"/api/bot-manage/{batch['id']}/apply").json()["state"], "applied")
        self.assertTrue(agent_service.get(self.bot["id"])["hidden"])
        self.assertEqual(agent_service.get(self.other["id"])["role"], "Edits text")
        self.assertEqual(client.post(f"/api/bot-manage/{batch['id']}/apply").status_code, 409, "once")
        agent_service.update(self.other["id"], role="Changed by the person")
        done = client.post(f"/api/bot-manage/{batch['id']}/undo").json()
        self.assertFalse(agent_service.get(self.bot["id"]).get("hidden"))
        self.assertEqual(agent_service.get(self.other["id"])["role"], "Changed by the person", "a later edit is left alone")
        self.assertEqual(done["state"], "undone")
        results = {i["name"]: i["result"] for i in done["items"]}
        self.assertEqual(results["Old Scout"], "undone")
        self.assertIn("left it alone", results["Old Writer"])

    def test_cancel_and_other_people(self):
        batch = self.plan([{"bot": "Old Scout", "action": "archive"}])
        who["user"] = "intruder"
        self.assertEqual(client.get(f"/api/bot-manage/{batch['id']}").status_code, 404)
        self.assertEqual(client.post(f"/api/bot-manage/{batch['id']}/apply").status_code, 404)
        who["user"] = "owner"
        self.assertEqual(client.post(f"/api/bot-manage/{batch['id']}/cancel").json()["state"], "cancelled")
        self.assertEqual(client.post(f"/api/bot-manage/{batch['id']}/apply").status_code, 409)
        self.assertFalse(agent_service.get(self.bot["id"]).get("hidden"))

    def test_the_tool_prepares_a_card_and_is_hidden_when_off(self):
        ctx = tool_registry.ToolContext(session_id=None)
        text = asyncio.run(bot_maker_tools._manage_bots({"changes": [{"bot": "Old Scout", "action": "archive"}]}, ctx))
        self.assertIn("NOTHING has changed", text)
        self.assertFalse(agent_service.get(self.bot["id"]).get("hidden"))
        refused = asyncio.run(bot_maker_tools._manage_bots({"changes": [{"bot": "Old Scout", "action": "edit", "approval_mode": "full"}]}, ctx))
        self.assertTrue(refused.startswith("Not prepared"))
        settings.update_settings(host_features={})
        self.assertTrue(asyncio.run(bot_maker_tools._manage_bots({"changes": []}, ctx)).startswith("Not prepared"))
        self.assertEqual(client.get("/api/bot-manage/cap").status_code, 404)

    def test_the_cap_is_the_owners(self):
        from unittest.mock import patch
        from core.auth import auth_manager
        with patch.object(auth_manager, "is_admin", lambda user: user == "owner"):
            self._cap()
        settings.update_settings(host_features={"bot_manage_from_chat": True})
        who["user"] = "guest"
        with patch.object(auth_manager, "is_admin", lambda user: user == "owner"):
            self.assertEqual(client.put("/api/bot-manage/cap", json={"cap_per_hour": 9}).status_code, 403)

    def _cap(self):
        self.assertEqual(bot_manage.cap_per_hour(), 5)
        self.assertEqual(client.put("/api/bot-manage/cap", json={"cap_per_hour": 12}).json()["cap_per_hour"], 12)
        self.assertEqual(bot_manage.cap_per_hour(), 12)
        self.assertEqual(client.put("/api/bot-manage/cap", json={"cap_per_hour": 0}).status_code, 400)
        self.assertEqual(client.put("/api/bot-manage/cap", json={"cap_per_hour": 51}).status_code, 400)
        settings.update_settings(host_features={})
        self.assertEqual(bot_manage.cap_per_hour(), 5, "off: always 5")


if __name__ == "__main__":
    unittest.main()
