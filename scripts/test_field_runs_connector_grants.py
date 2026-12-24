"""Connector grants from chat: one card only the owner presses (2.4.0 field runs, field report items 47 and 48; host
feature connector_grants_from_chat).

- Off: the tool is unknown, the routes answer 404.
- One task (47) and several at once (48) become ONE batch; planning changes nothing.
- Never from a tainted turn, a bot, a helper, a task run, or when the person's own message does not ask.
- Apply goes through task_service's own check (as_person) and only adds; a task that changed meanwhile is left alone.
- Undo restores while the task still holds what Apply wrote.
- Another person cannot read or press a batch; the routes are desktop only.

Fakes only. Run: python scripts/test_field_runs_connector_grants.py
"""
import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path

_DATA = tempfile.TemporaryDirectory(prefix="kairos-grants-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from core import route_access, settings, tool_registry  # noqa: E402
from core.middleware import require_user  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from core.turn_taint import TurnTaint  # noqa: E402
from routes import connector_grant_routes  # noqa: E402
from services import connector_grants  # noqa: E402
from services.task_service import task_service  # noqa: E402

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


if __name__ == "__main__":
    unittest.main()
