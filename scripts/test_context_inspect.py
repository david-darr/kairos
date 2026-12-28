"""2.4.0, stage 3: the context inspector data (services/chat_context_inspect.py, GET /api/sessions/{id}/context/inspect,
host feature context_inspector, off by default). No model, no network.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_context_inspect.py
"""
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-inspect-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ.pop("AUTH_ENABLED", None)
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import httpx  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from core import host_features, model_endpoints  # noqa: E402
from core.middleware import require_user  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes import session_routes  # noqa: E402
from services import bot_context_plan, chat_context_inspect, chat_service  # noqa: E402

app = FastAPI()
app.include_router(session_routes.router)
API = {"id": "api-1", "kind": "api", "name": "Api", "model": "gpt-test", "base_url": "http://x"}
CLI = {"id": "claude", "kind": "claude_cli", "name": "Claude", "model": "sonnet"}


class InspectTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)
        self.addCleanup(app.dependency_overrides.clear)

    def chat(self, endpoint, owner=None, messages=3):
        session = session_manager.create_session("inspect", owner_user=owner)
        sid = session["id"]
        session_manager.set_model_endpoint(sid, endpoint["id"])
        for i in range(messages):
            session_manager.append_message(sid, "user" if i % 2 == 0 else "assistant", f"message {i} " + "x" * 100)
        return sid

    def endpoints(self, endpoint):
        return patch.object(model_endpoints, "get_endpoint", side_effect=lambda eid: endpoint if eid == endpoint["id"] else None)

    def on(self):
        return patch.object(host_features, "enabled", side_effect=lambda name: name == "context_inspector")

    async def get(self, sid):
        return await self.client.get(f"/api/sessions/{sid}/context/inspect")

    async def test_off(self):
        sid = self.chat(API)
        self.enterContext(patch.dict(host_features.FEATURES, {"context_inspector": False}))
        self.assertEqual((await self.get(sid)).status_code, 404)

    async def test_an_api_chat_lists_its_parts_as_estimates(self):
        sid = self.chat(API)
        with self.on(), self.endpoints(API), patch.object(chat_service, "_model_window_tokens", return_value=8000), \
                patch.object(chat_service, "_fixed_prompt_chars", return_value=4000):
            body = (await self.get(sid)).json()
        self.assertEqual(body["model"], {"kind": "api", "model": "gpt-test", "window_tokens": 8000})
        parts = {p["part"]: p for p in body["parts"]}
        self.assertEqual(parts["system prompt and tools"]["size"], {"chars": 4000, "tokens": 1000, "estimated": True})
        convo = parts["conversation"]
        self.assertEqual(convo["messages"], 3)
        self.assertEqual(convo["left_out_if_replayed"], 0)
        self.assertEqual(convo["replay_budget"]["chars"], 8000 * 4 // 3)
        self.assertNotIn("provider thread", parts, "an API model keeps no thread of its own")
        self.assertTrue(body["estimated"])

    async def test_an_unmeasured_part_says_why_instead_of_zero(self):
        sid = self.chat(API)
        with self.on(), self.endpoints(API), patch.object(chat_service, "_fixed_prompt_chars", return_value=0):
            part = (await self.get(sid)).json()["parts"][0]
        self.assertEqual((part["size"], part["measured"]), (None, False))
        self.assertIn("while an API or local model is connected", part["reason"])

    async def test_a_long_chat_shows_what_a_fresh_connection_would_leave_out(self):
        sid = self.chat(CLI, messages=40)
        with self.on(), self.endpoints(CLI), patch.object(chat_service, "_model_window_tokens", return_value=600):
            parts = {p["part"]: p for p in (await self.get(sid)).json()["parts"]}
        self.assertGreater(parts["conversation"]["left_out_if_replayed"], 0)
        self.assertEqual(parts["provider thread"]["resumes"], False)

    async def test_a_bot_chat_shows_its_last_resources_plan(self):
        sid = self.chat(API)
        from core import session_manager_store as store
        session = session_manager.get_session(sid)
        session["agent_id"] = "bot-1"
        store.save_session(session)
        bot_context_plan.forget()
        with self.on(), self.endpoints(API):
            part = next(p for p in (await self.get(sid)).json()["parts"] if p["part"] == "bot resources")
        self.assertEqual(part["reason"], "the per-section plan is off on this Kairos")
        with patch.object(bot_context_plan, "enabled", return_value=True):
            bot_context_plan.observe(sid, ["Your team, Ops:\na"], thread="api:api-1", stateless=True,
                                     just_created=False, sent=True)
        with self.on(), self.endpoints(API):
            part = next(p for p in (await self.get(sid)).json()["parts"] if p["part"] == "bot resources")
        self.assertEqual((part["last_plan"]["mode"], part["last_plan"]["reason"]), ("full", "stateless brain"))

    async def test_a_bot_chat_not_yet_upgraded_is_left_unmeasured_and_not_saved(self):
        from core import bot_message_tree, session_manager_store as store
        sid = self.chat(API)
        session = session_manager.get_session(sid)
        session["agent_id"] = "bot-1"
        store.save_session(session)
        self.assertTrue(bot_message_tree.upgrade(session_manager.get_session(sid)), "a legacy bot chat")
        with self.on(), self.endpoints(API), patch.object(store, "save_session", side_effect=AssertionError("wrote")):
            part = next(p for p in (await self.get(sid)).json()["parts"] if p["part"] == "conversation")
        self.assertEqual((part["measured"], part["messages"], part["size"]), (False, None, None))
        self.assertIn("next turn", part["reason"])

    async def test_row7_a_cli_route_shows_kairos_added_text_apart_from_provider_totals(self):
        sid = self.chat(CLI, messages=2)
        session_manager.record_sent_text(sid, 0, "message 0 " + "x" * 100, "message 0 " + "x" * 100 + "\n[Attached: notes.txt]" + "n" * 200)
        on = lambda name: name in ("context_inspector", "cli_added_context")
        with patch.object(host_features, "enabled", side_effect=on), self.endpoints(CLI), \
                patch.object(chat_service, "_model_window_tokens", return_value=200000):
            parts = {p["part"]: p for p in (await self.get(sid)).json()["parts"]}
        added = parts["added by Kairos"]
        self.assertGreaterEqual(added["size"]["chars"], 200)
        self.assertTrue(added["size"]["estimated"])
        self.assertEqual(added["messages_with_additions"], 1)
        self.assertIsNone(added["provider_reported"]["input_tokens"], "no run reported: unknown, never zero")
        self.assertIn("not reduced", added["note"])

    async def test_row7_off_or_on_an_api_route_there_is_no_such_part(self):
        sid = self.chat(CLI, messages=2)
        with self.on(), self.endpoints(CLI), patch.object(chat_service, "_model_window_tokens", return_value=1):
            parts = {p["part"] for p in (await self.get(sid)).json()["parts"]}
        self.assertNotIn("added by Kairos", parts)

    async def test_only_the_owner_reads_it_and_nothing_is_written(self):
        sid = self.chat(API, owner="amy")
        before = dict(session_manager.get_session(sid))
        with self.on(), self.endpoints(API):
            app.dependency_overrides[require_user] = lambda: "amy"
            self.assertEqual((await self.get(sid)).status_code, 200)
            app.dependency_overrides[require_user] = lambda: "bea"
            self.assertEqual((await self.get(sid)).status_code, 404)
        self.assertEqual(session_manager.get_session(sid)["messages"], before["messages"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
