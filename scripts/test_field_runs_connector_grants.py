"""Connector grants from chat: one card only the owner presses (2.4.0 field runs, field report items 47 and 48; host
feature connector_grants_from_chat).

- Off: the tool is unknown, the routes answer 404.
- One task (47) and several at once (48) become ONE batch; planning changes nothing.
- Never from a tainted turn, a bot, a helper, a task run, or when the person's own message does not ask.
- Apply goes through task_service's own check (as_person) and only adds; a task that changed meanwhile is left alone.
- Undo restores while the task still holds what Apply wrote.
- A bot: one entry covers its routines; read by default; only what the card names is given; Undo puts the access back.
- Another person cannot read or press a batch; the routes are desktop only.

Fakes only. Run: python scripts/test_field_runs_connector_grants.py
"""
import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-grants-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from core import bot_tool_catalog, integrations, route_access, settings, tool_registry  # noqa: E402
from core.middleware import require_user  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from core.turn_taint import TurnTaint  # noqa: E402
from routes import connector_grant_routes  # noqa: E402
from services import bot_grants, connector_grants  # noqa: E402
from services.agent_service import agent_service  # noqa: E402
from services.task_service import task_service  # noqa: E402
from feature_isolation import one_feature_at_a_time  # noqa: E402

one_feature_at_a_time()

app = FastAPI()
app.include_router(connector_grant_routes.router)
who = {"user": "owner"}
app.dependency_overrides[require_user] = lambda: who["user"]
client = TestClient(app)


class Grants(unittest.TestCase):
    def setUp(self):
        settings.update_settings(host_features={"connector_grants_from_chat": True})
        who["user"] = "owner"
        self.a = task_service.create_task("Morning mail", "read", "interval", interval_seconds=3600, owner_user="owner")
        self.b = task_service.create_task("Evening mail", "read", "interval", interval_seconds=3600, owner_user="owner")
        self.session = session_manager.create_session("Chat", owner_user="owner")["id"]
        session_manager.append_message(self.session, "user", "please let my mail tasks use the Gmail connector")

    def tearDown(self):
        settings.update_settings(host_features={})
        for t in (self.a, self.b):
            task_service.delete_task(t["id"])

    def call(self, args, **ctx):
        context = tool_registry.ToolContext(session_id=self.session, is_admin=True, owner_user="owner", **ctx)
        return asyncio.run(tool_registry.call("request_connector_grant", args, context, tool_registry.OPENAI))

    def one(self):
        return {"grants": [{"task": "Morning mail", "connectors": ["Gmail"]}]}

    def test_off(self):
        settings.update_settings(host_features={})
        self.assertEqual(self.call(self.one()), "Unknown tool.")
        self.assertEqual(client.get("/api/connector-grants/x").status_code, 404)

    def test_one_and_many_become_one_batch_and_nothing_changes_until_apply(self):
        text = self.call({"grants": [{"task": self.a["id"], "connectors": ["Gmail"]}, {"task": "Evening mail", "connectors": ["Gmail", "Calendar"]}]})
        self.assertIn("NOTHING has changed", text)
        self.assertIsNone(task_service.get_task(self.a["id"]).get("allowed_connectors"))
        batch = connector_grants._load()[-1]
        self.assertEqual(len(batch["items"]), 2)
        done = client.post(f"/api/connector-grants/{batch['id']}/apply").json()
        self.assertEqual(done["state"], "applied")
        self.assertEqual(task_service.get_task(self.a["id"])["allowed_connectors"], ["Gmail"])
        self.assertEqual(task_service.get_task(self.b["id"])["allowed_connectors"], ["Gmail", "Calendar"])
        self.assertEqual(client.post(f"/api/connector-grants/{batch['id']}/apply").status_code, 409)
        client.post(f"/api/connector-grants/{batch['id']}/undo")
        self.assertIsNone(task_service.get_task(self.a["id"]).get("allowed_connectors"))

    def test_a_task_that_changed_meanwhile_is_left_alone(self):
        self.call(self.one())
        batch = connector_grants._load()[-1]
        task_service.update_task(self.a["id"], as_person=True, allowed_connectors=["Drive"])
        done = client.post(f"/api/connector-grants/{batch['id']}/apply").json()
        self.assertIn("left alone", done["items"][0]["result"])
        self.assertEqual(task_service.get_task(self.a["id"])["allowed_connectors"], ["Drive"])

    def test_refusals(self):
        before = len(connector_grants._load())
        tainted = TurnTaint()
        tainted.mark("email")
        for context in ({"turn_taint": tainted}, {"agent_id": "bot1"}, {"task_id": "t1"}):
            self.assertFalse(self.call(self.one(), **context).startswith("Prepared"), context)
        for bad in ({"grants": []}, {"grants": [{"task": "No Such", "connectors": ["Gmail"]}]},
                    {"grants": [{"task": "Morning mail", "connectors": []}]},
                    {"grants": [{"task": "Morning mail", "connectors": ["a\nb"]}]},
                    {"grants": [{"task": "Morning mail", "connectors": ["Gmail"], "remove": True}]}):
            self.assertTrue(self.call(bad).startswith("Not prepared"), bad)
        session_manager.append_message(self.session, "user", "what is the weather")
        self.assertIn("does not ask", self.call(self.one()))
        self.assertEqual(len(connector_grants._load()), before, "no refusal saved a batch")

    def test_only_the_owner_and_only_the_desktop(self):
        self.call(self.one())
        batch = connector_grants._load()[-1]
        who["user"] = "intruder"
        self.assertEqual(client.get(f"/api/connector-grants/{batch['id']}").status_code, 404)
        self.assertEqual(client.post(f"/api/connector-grants/{batch['id']}/apply").status_code, 404)
        for method in ("GET", "POST"):
            self.assertEqual(route_access.classify(f"/api/connector-grants/{batch['id']}/apply", method), route_access.DESKTOP_ONLY)


class BotGrants(unittest.TestCase):
    TOOLS = [{"name": "list_shifts", "description": "List shifts.", "schema": {}},
             {"name": "create_shift", "description": "Create a shift.", "schema": {}}]

    def setUp(self):
        settings.update_settings(host_features={"connector_grants_from_chat": True})
        who["user"] = "owner"
        from core.auth import auth_manager
        admin = patch.object(auth_manager, "is_admin", return_value=True)
        admin.start()
        self.addCleanup(admin.stop)
        self.servers = {}
        for name in ("shifts", "notes"):
            item = integrations.create_mcp_server(name, "http", url=f"https://{name}.example/mcp")
            integrations.record_check(item["id"], tools=self.TOOLS)
            self.servers[name] = item["id"]
        self.bots = [agent_service.create(n)["id"] for n in ("Scout", "Clerk")]
        self.session = session_manager.create_session("Chat", owner_user="owner")["id"]
        session_manager.append_message(self.session, "user", "give my bots these connectors")
        bot_grants.reset_cache()

    def tearDown(self):
        settings.update_settings(host_features={})
        for bot in self.bots:
            if agent_service.get(bot):
                agent_service.delete(bot)
        for ident in self.servers.values():
            integrations.delete_integration(ident)
        bot_grants.reset_cache()

    call = Grants.call

    def closed(self, bot):
        """The state after a rebuild: the bot reaches no app at all."""
        agent_service.update(bot, connector_tools={}, connector_scopes={}, integration_ids=[])
        bot_grants.reset_cache()

    def can(self, bot, tool, server=None, admin=False, **args):
        bot_grants.reset_cache()
        return bot_grants.verdict(bot_grants.Scope(bot, "owner", admin), tool, args,
                                  mcp=(self.servers[server], tool) if server else None).allowed

    def press(self, action):
        res = client.post(f"/api/connector-grants/{connector_grants._load()[-1]['id']}/{action}")
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()["items"]

    def test_several_bots_in_one_card_read_by_default_and_undo(self):
        for bot in self.bots:
            self.closed(bot)
        text = self.call({"grants": [{"bot": "Scout", "connectors": ["Shifts"]},
                                     {"bot": self.bots[1], "connectors": ["shifts"], "level": "write"}]})
        self.assertIn("2 bots", text)
        self.assertIn("NOTHING has changed", text)
        self.assertFalse(self.can(self.bots[0], "list_shifts", "shifts"), "planning changes nothing")
        self.assertEqual([i["result"] for i in self.press("apply")], ["done", "done"])
        self.assertTrue(self.can(self.bots[0], "list_shifts", "shifts"), "an unattended run may read")
        self.assertFalse(self.can(self.bots[0], "create_shift", "shifts"), "read never writes")
        self.assertTrue(self.can(self.bots[1], "create_shift", "shifts"))
        self.assertFalse(self.can(self.bots[0], "list_shifts", "notes"), "only the named connector")
        self.assertEqual([i["result"] for i in self.press("undo")], ["undone", "undone"])
        self.assertFalse(self.can(self.bots[0], "list_shifts", "shifts"))
        self.assertEqual(agent_service.get(self.bots[0])["connector_tools"], {})

    def test_an_old_record_kept_out_of_a_server_gets_only_the_level_on_the_card(self):
        agent_service.update(self.bots[0], integration_ids=[self.servers["notes"]])
        self.assertTrue(self.call({"grants": [{"bot": "Scout", "connectors": ["shifts"]}]}).startswith("Prepared"))
        self.press("apply")
        self.assertTrue(self.can(self.bots[0], "list_shifts", "shifts"))
        self.assertFalse(self.can(self.bots[0], "create_shift", "shifts"))
        self.assertTrue(self.can(self.bots[0], "create_shift", "notes"), "what it had stays")

    def test_google_reaches_routines_only_as_far_as_the_card_says(self):
        rows = {a["id"]: a for a in bot_grants.effective(bot_grants.Scope(self.bots[0], "owner", True))["apps"]}
        google = rows.get("google")
        if not google or not google["available"]:
            self.skipTest("no Google tools are available in this build")
        bot, tool = self.bots[0], "google_calendar"
        self.assertIn(tool, bot_tool_catalog.OPT_IN)
        self.assertFalse(self.can(bot, tool, action="list_events"), "off in an unattended run before")
        text = self.call({"grants": [{"bot": "Scout", "connectors": [google["name"]]}]})
        self.assertTrue(text.startswith("Prepared"), text)
        item = client.get(f"/api/connector-grants/{connector_grants._load()[-1]['id']}").json()["items"][0]
        self.assertTrue(any("Google becomes read only" in n for n in item["notes"]), item)
        self.assertEqual(self.press("apply")[0]["result"], "done")
        why = bot_grants.verdict(bot_grants.Scope(bot, "owner", False), tool, {"action": "list_events"})
        self.assertTrue(self.can(bot, tool, action="list_events"), why)
        self.assertFalse(self.can(bot, tool, action="create_event"), "a routine gained no write")
        self.assertFalse(self.can(bot, "list_email"), "another app is not passed on to routines")
        self.assertTrue(self.can(bot, "create_shift", "shifts"), "its other apps stay")
        self.assertIn("already may use", self.call({"grants": [{"bot": "Scout", "connectors": [google["name"]]}]}))
        batch = next(b for b in reversed(connector_grants._load()) if b["state"] == "applied")
        client.post(f"/api/connector-grants/{batch['id']}/undo")
        self.assertFalse(self.can(bot, tool, action="list_events"))
        self.assertIsNone(agent_service.get(bot)["connector_tools"], "open again, as it was")
        self.call({"grants": [{"bot": "Scout", "connectors": [google["name"]], "level": "write"}]})
        self.press("apply")
        self.assertTrue(self.can(bot, tool, action="create_event"))

    def test_refusals_and_a_bot_changed_meanwhile(self):
        self.closed(self.bots[0])
        kip = next((a for a in agent_service.list_agents() if a.get("builtin")), None)
        bad = [{"bot": "Nobody", "connectors": ["shifts"]}, {"bot": "Scout", "connectors": ["nope"]},
               {"bot": "Scout", "connectors": ["shifts"], "level": "all"},
               {"bot": "Scout", "task": "x", "connectors": ["shifts"]}]
        if kip:
            bad.append({"bot": kip["id"], "connectors": ["shifts"]})
        for grant in bad:
            self.assertTrue(self.call({"grants": [grant]}).startswith("Not prepared"), grant)
        one = {"bot": "Scout", "connectors": ["shifts"]}
        self.assertIn("twice", self.call({"grants": [one, one]}))
        self.assertFalse(self.call({"grants": [one]}, agent_id=self.bots[0]).startswith("Prepared"), "never for itself")
        self.assertTrue(self.call({"grants": [one]}).startswith("Prepared"))
        agent_service.update(self.bots[0], connector_scopes={self.servers["notes"]: "read"})
        self.assertIn("left alone", self.press("apply")[0]["result"])
        self.assertFalse(self.can(self.bots[0], "list_shifts", "shifts"))

    def test_a_block_still_wins_and_is_said(self):
        self.closed(self.bots[0])
        agent_service.update(self.bots[0], tool_scope={"allow": [], "deny": [f"mcp:{self.servers['shifts']}:*"]})
        self.call({"grants": [{"bot": "Scout", "connectors": ["shifts"]}]})
        self.assertIn("still blocked", self.press("apply")[0]["result"])
        self.assertFalse(self.can(self.bots[0], "list_shifts", "shifts"))


if __name__ == "__main__":
    unittest.main()
