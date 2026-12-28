"""Phase 1-3 host wiring against the merged services, without a model or network."""
import asyncio
import dataclasses
import json
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory

DATA = TestDataDirectory("kairos-bots-integration-")
os.environ["JARVIS_DATA_DIR"] = DATA.name

from fastapi import FastAPI
from fastapi.testclient import TestClient
from core import bot_policy, permissions, tool_registry
from core.middleware import require_admin
from core.session_manager import session_manager
from core.turn_taint import TurnTaint
from routes import agent_routes, bot_resources_routes
from services import bot_automation_changes, bot_memory, bot_memory_recall, bot_routines
from services.agent_service import agent_service


class Integration(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.bot = agent_service.create("Integration " + os.urandom(4).hex())
        self.sid = session_manager.create_session(owner_user="local")["id"]
        session_manager.set_agent(self.sid, self.bot["id"], "Bot identity")
        self.ctx = tool_registry.ToolContext(agent_id=self.bot["id"], session_id=self.sid,
                                             owner_user="local", is_admin=True, turn_taint=TurnTaint())
        self.addCleanup(lambda: session_manager.get_session(self.sid) and session_manager.delete_session(self.sid))
        self.addCleanup(lambda: agent_service.get(self.bot["id"]) and agent_service.delete(self.bot["id"]))

    async def call(self, name, args):
        return await tool_registry.call(name, args, self.ctx, tool_registry.OPENAI)

    def test_router_aggregate_and_static_order(self):
        import app
        def flatten(routes):
            for route in routes:
                if hasattr(route, "original_router"):
                    yield from flatten(route.original_router.routes)
                elif hasattr(route, "methods"):
                    yield route
        paths = [(r.path, method) for r in flatten(app.app.routes) for method in r.methods]
        resources = list(flatten(bot_resources_routes.router.routes))
        for route in resources:
            for method in route.methods:
                self.assertEqual(paths.count((route.path, method)), 1, (method, route.path))
        ordered = [r.path for r in resources]
        self.assertLess(ordered.index("/api/bots/profile"), ordered.index("/api/bots/{bot_id}/memory"))
        for name in ("bot_card_routes", "bot_event_routes"):
            self.assertIn(name, bot_resources_routes.included)
        self.assertEqual(paths.count(("/api/bots-approvals/{bot_id}", "GET")), 1)
        self.assertEqual(paths.count(("/api/bot-routines", "GET")), 1)

    async def test_ask_reaches_one_gate_and_deny_never_runs_the_handler(self):
        bot_policy.change_mode(self.bot["id"], "ask", user="local")
        surface = self.ctx.permission_surface
        queue = permissions.open_channel(surface)
        self.addCleanup(permissions.close_channel, surface)
        handler = AsyncMock(return_value="Changed")
        spec = dataclasses.replace(tool_registry._REGISTRY["notebook_action"], handler=handler)
        with patch.dict(tool_registry._REGISTRY, {"notebook_action": spec}):
            work = asyncio.create_task(self.call("notebook_action", {"path": "MEMORY.md", "action": "append"}))
            request = await asyncio.wait_for(queue.get(), 2)
            self.assertTrue(permissions.answer(request["id"], "reject", "local"))
            self.assertTrue((await asyncio.wait_for(work, 2)).startswith("Not run:"))
            handler.assert_not_awaited()

    async def test_notebook_scope_and_memory_off_are_enforced(self):
        before = bot_memory.read_file(self.bot["id"], "MEMORY.md")
        result = await self.call("notebook_action", {"path": "MEMORY.md", "action": "append", "section": "Notes",
                                "body": "Integration note", "expected_hash": before["hash"], "bot_id": "foreign"})
        self.assertNotIn("Not run:", result)
        self.assertNotIn("Tool error:", result, "it saved the note and said that it had failed")
        self.assertIn("Integration note", bot_memory.read_file(self.bot["id"], "MEMORY.md")["text"])
        agent_service.update(self.bot["id"], memory_enabled=False)
        self.assertTrue((await self.call("recall_search", {"q": "Integration"})).startswith("Not allowed:"))
        self.assertTrue((await self.call("agent_remember", {"section": "Notes", "text": "Blocked"})).startswith("Not allowed:"))

    async def test_every_notebook_and_connection_tool_answers(self):
        """Each is run to its last line: a handler that breaks there comes back as "Tool error:"."""
        from core import bot_tool_results, computer
        from services import bot_highlevel, bot_turn_context, bot_x_research
        said = json.loads(self.plain(await self.call("notebook_read", {"path": "MEMORY.md"})))
        done = json.loads(await self.call("notebook_action", {"path": "MEMORY.md", "action": "append", "section": "Notes",
                                                              "body": "The lantern is blue", "expected_hash": said["hash"]}))
        self.assertIsInstance(done, dict)
        self.assertIn("The lantern is blue", bot_memory.read_file(self.bot["id"], "MEMORY.md")["text"])
        self.assertIsInstance(json.loads(self.plain(await self.call("recall_search", {"q": "lantern"})))["results"], list)
        with patch.object(bot_turn_context, "read_message", return_value={"text": "It is blue."}):
            self.assertEqual(json.loads(self.plain(await self.call("recall_read", {"message_ref": "m1"}))), {"text": "It is blue."})

        async def direct(name, args):   # past the grants and the person's yes, which have tests of their own
            return await tool_registry._REGISTRY[name].handler(args, self.ctx)
        with patch.object(computer.manager, "fill_login", AsyncMock(return_value={"filled": True})) as fill:
            self.assertEqual(json.loads(await direct("fill_login", {"login_id": "l1"})), {"filled": True})
        self.assertEqual(fill.await_args.args[:3], (f"agent:{self.bot['id']}", self.bot["id"], "l1"))
        with patch.object(bot_tool_results, "run_query_tool", return_value="found") as query:
            self.assertEqual(await direct("query_tool_result", {"result_id": "r1", "query": "."}), "found")
        self.assertEqual(query.call_args.args[:5], ("local", self.bot["id"], self.sid, "r1", "."))
        for module in (bot_highlevel, bot_x_research):
            with patch.object(module, "call", AsyncMock(return_value="ok")) as asked:
                for name in module.TOOLS:
                    self.assertEqual(await direct(name, {}), "ok")
                    self.assertEqual(asked.await_args.args[0], name)

    @staticmethod
    def plain(wrapped):
        return wrapped[wrapped.index("{"):wrapped.rindex("}") + 1]

    def test_no_module_uses_a_name_it_never_defines(self):
        """Python finds that only when the line runs."""
        import builtins
        import symtable
        root = Path(__file__).resolve().parents[1]
        given = {*dir(builtins), "__file__", "__name__", "__doc__", "__spec__", "__path__", "__package__"}
        missing = []

        def look(table, have, path):
            missing.extend(f"{path}: {name.get_name()} in {table.get_name()}" for name in table.get_symbols()
                           if name.is_referenced() and name.is_global() and name.get_name() not in have)
            for child in table.get_children():
                look(child, have, path)
        files = [root / "app.py", *(p for folder in ("cli", "core", "mcp_servers", "routes", "services", "tabs") for p in (root / folder).rglob("*.py"))]
        self.assertGreater(len(files), 500)
        for path in files:
            table = symtable.symtable(path.read_text(encoding="utf-8"), str(path), "exec")
            look(table, given | {n.get_name() for n in table.get_symbols() if n.is_assigned() or n.is_imported() or n.is_namespace()}, path.relative_to(root))
        self.assertEqual(missing, [])

    async def test_real_routine_backend_and_undo(self):
        bot_automation_changes.set_backend("routine", None)
        text = await self.call("schedule_routine", {"name": "Integrated routine", "instructions": "Read my notes",
                               "schedule": {"kind": "cron", "expression": "0 9 * * 1", "time_zone": "UTC"}})
        self.assertTrue(text.startswith("Added routine"), text)
        rows = bot_routines.list_routines("local", True, self.bot["id"])
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["schedule"]["kind"], "cron")
        self.assertEqual(bot_routines.routine_summaries("local", True)[0]["routine"]["revision"], rows[0]["revision"])
        receipt = bot_automation_changes.store().list_receipts("local", bot_id=self.bot["id"])[0]
        bot_automation_changes.store().undo(receipt["id"], "local")
        self.assertEqual(bot_routines.list_routines("local", True, self.bot["id"]), [])

    def test_resource_fields_survive_the_api(self):
        app = FastAPI()
        app.include_router(agent_routes.router)
        app.dependency_overrides[require_admin] = lambda: "local"
        with TestClient(app) as client:
            fields = {"memory_enabled": False, "helper_model": False, "connector_tools": {}, "grants_version": 1}
            response = client.patch(f"/api/agents/{self.bot['id']}", json=fields)
            self.assertEqual(response.status_code, 200, response.text)
            for name, value in fields.items():
                self.assertEqual(response.json()[name], value)


if __name__ == "__main__":
    unittest.main()
