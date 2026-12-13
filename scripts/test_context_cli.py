"""Context readout for Claude Code and Codex chats (R2 open point, 2026-12-06). No provider CLI, network or model.

What these prove, from recorded fixtures (scripts/fixtures/context_cli/):
- Claude Code: the Agent SDK's get_context_usage() answer (claude_get_context_usage.json, shaped by the installed
  SDK's ContextUsageResponse and the bundled CLI's schema; a model call was not made to record it) gives the parts
  as the engine reports them, without the free space, the compaction buffer or deferred tools, and Kairos's own tool
  server's tokens from the same answer; the brain asks after a turn and stores the reading with the chat's context
  state beside Kairos's measured instructions;
- Codex: token_count events (codex_rollout.jsonl) give the last request, the window and no parts; the chat stores
  the total, the window and Kairos's measured instructions, and never an engine split;
- the honest case: a Claude Code reading that cannot be taken (error, timeout, an answer of the wrong shape) leaves
  no engine parts, and Codex never has any, so only the total and what Kairos sends are shown;
- /context and /rail carry the same fields.
"""
import asyncio
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "scripts"))
from scripts.tab_test_support import TemporaryDirectory  # noqa: E402

_DATA = TemporaryDirectory(prefix="kairos-context-cli-", dir=tempfile.gettempdir())
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(_DATA.name) / "vault")
os.environ["AUTH_ENABLED"] = "true"
(Path(_DATA.name) / "vault").mkdir(parents=True, exist_ok=True)

import app as kairos  # noqa: E402  (first, so the account layout settles before any store opens)
from claude_agent_sdk import AssistantMessage, ResultMessage  # noqa: E402
from core import brain as brain_module, context_report  # noqa: E402
from core.brain import Brain  # noqa: E402
from core.codex_brain import CodexBrain  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from services import chat_service  # noqa: E402

FIXTURES = ROOT / "scripts" / "fixtures" / "context_cli"
THREAD = "8f41417f-4cc8-4242-896b-ba8ed8340f48"
CLAUDE = {"id": "claude-1", "name": "Claude Code", "kind": "claude_cli", "model": "claude-sonnet-5-5"}
CODEX = {"id": "codex-1", "name": "Codex", "kind": "codex_cli", "model": "gpt-5.5"}
LAST_REQUEST = {"input_tokens": 6, "cache_read_input_tokens": 47_100, "cache_creation_input_tokens": 1_900,
                "output_tokens": 212}


def claude_answer():
    return json.loads((FIXTURES / "claude_get_context_usage.json").read_text(encoding="utf-8"))


class Client:
    """Stands in for ClaudeSDKClient: the one call the brain makes after a turn."""
    def __init__(self, answer=None, error=None, hang=False):
        self.answer, self.error, self.hang, self.calls = answer, error, hang, 0

    async def get_context_usage(self):
        self.calls += 1
        if self.hang:
            await asyncio.sleep(60)
        if self.error:
            raise self.error
        return self.answer


async def claude_turn(client):
    """One Claude Code turn through the brain's own message reader, then the chat's post-turn bookkeeping."""
    async def messages():
        yield AssistantMessage([], "claude-sonnet-5-5", message_id="msg-1", usage=LAST_REQUEST)
        yield ResultMessage("success", 1, 1, False, 1, "cli-1", usage=LAST_REQUEST)

    sid = session_manager.create_session("claude readout")["id"]
    brain = Brain(vault_dir=_DATA.name, session_id=sid)
    brain._client = client
    _ = [event async for event in brain._message_events(messages())]
    capacity = {"effective": 400_000, "estimated": False, "source": "test"}
    with patch("core.model_catalog.context_capacity", return_value=capacity):
        chat_service._record_turn_telemetry(sid, CLAUDE, brain, None)
    return sid, brain, session_manager.get_session(sid)["context_state"]


def codex_turn():
    """One Codex turn: its rollout's token_count events, read the way the brain reads them."""
    path = FIXTURES / "codex_rollout.jsonl"
    sid = session_manager.create_session("codex readout")["id"]
    brain = CodexBrain(vault_dir=_DATA.name, session_id=sid)
    brain.thread_id = THREAD
    brain._rollout_file = str(path)
    with patch.object(brain, "_rollout_progress", return_value=(path.stat().st_size, 0)):
        brain._read_turn_usage(fresh=True)
    with patch("core.model_catalog.context_capacity", return_value=None):
        chat_service._record_turn_telemetry(sid, CODEX, brain, None)
    return sid, brain, session_manager.get_session(sid)["context_state"]


class ClaudeCode(unittest.IsolatedAsyncioTestCase):
    def test_the_engines_categories_become_parts(self):
        report = context_report.claude_report(claude_answer())
        self.assertEqual([(p["label"], p["tokens"]) for p in report["parts"]],
                         [("System prompt", 8_200), ("System tools", 14_500), ("MCP tools", 3_100), ("Custom agents", 400),
                          ("Memory files", 1_900), ("Skills", 600), ("Messages", 21_300)])
        self.assertEqual(report["parts"][0]["key"], "system_prompt")
        self.assertFalse(any(p["estimated"] for p in report["parts"]), "the engine's own figures are not marked estimates")
        # Free space, the compaction buffer and the deferred tools are not content in the window.
        self.assertEqual(report["total_tokens"], 50_000)
        self.assertEqual(sum(p["tokens"] for p in report["parts"]), 50_000)
        # Only Kairos's own server, only the tools that are loaded.
        self.assertEqual(report["kairos_tool_tokens"], 2_000)

    def test_an_answer_of_another_shape_is_no_reading(self):
        for answer in (None, {}, {"categories": "x", "totalTokens": 5}, {"categories": [], "totalTokens": "5"},
                       {"categories": [], "totalTokens": -1}):
            self.assertIsNone(context_report.claude_report(answer), answer)
        # A category with no usable name or size is left out, never counted as 0.
        report = context_report.claude_report({"categories": [{"name": "", "tokens": 5}, {"name": "Messages", "tokens": None},
                                                              {"name": "Skills", "tokens": 7, "kind": "deferred"},
                                                              {"name": "Messages", "tokens": 9}], "totalTokens": 9})
        self.assertEqual([(p["label"], p["tokens"]) for p in report["parts"]], [("Messages", 9)])
        self.assertIsNone(report["kairos_tool_tokens"])

    async def test_a_turn_stores_what_the_engine_reports_and_what_kairos_sends(self):
        client = Client(claude_answer())
        _, brain, state = await claude_turn(client)
        self.assertEqual(client.calls, 1)
        # The total used is still the last request's, as before; the parts are the engine's.
        self.assertEqual(state["used_tokens"], 6 + 47_100 + 1_900)
        self.assertEqual(state["capacity_tokens"], 400_000)
        self.assertEqual(state["engine_total_tokens"], 50_000)
        self.assertEqual([p["label"] for p in state["engine_parts"]][:2], ["System prompt", "System tools"])
        self.assertNotIn("parts", state, "the estimated split for API chats is never made for Claude Code")
        sent = {p["key"]: p for p in state["kairos_parts"]}
        text = brain.kairos_instructions()
        self.assertEqual(sent["kairos_instructions"]["chars"], len(text))
        self.assertEqual(sent["kairos_instructions"]["tokens"], -(-len(text) // 4))
        self.assertTrue(sent["kairos_instructions"]["estimated"])
        self.assertEqual((sent["kairos_tools"]["tokens"], sent["kairos_tools"]["estimated"]), (2_000, False))

    async def test_the_instructions_measured_are_the_ones_sent(self):
        brain = Brain(vault_dir=_DATA.name, session_id="s-sent")
        self.assertEqual(brain._options().system_prompt["append"], brain.kairos_instructions())

    async def test_honest_case_when_the_engine_gives_no_breakdown(self):
        slow = Client(hang=True)
        with patch.object(brain_module, "CONTEXT_REPORT_SECONDS", 0.05):
            cases = [Client(error=RuntimeError("control request failed")), slow, Client({"unexpected": True}), None]
            for client in cases:
                _, brain, state = await claude_turn(client)
                self.assertIsNone(brain.context_report)
                self.assertEqual(state["used_tokens"], 6 + 47_100 + 1_900, "the total is still reported")
                self.assertNotIn("engine_parts", state)
                self.assertNotIn("engine_total_tokens", state)
                self.assertEqual([p["key"] for p in state["kairos_parts"]], ["kairos_instructions"])

    async def test_a_reading_does_not_outlive_its_turn(self):
        brain = Brain(vault_dir=_DATA.name, session_id="s-stale")
        brain.context_report = {"parts": [{"key": "messages", "label": "Messages", "tokens": 1, "estimated": False}]}
        brain._client = Client(error=RuntimeError("gone"))
        await brain._read_context_report()
        self.assertIsNone(brain.context_report)


class Codex(unittest.TestCase):
    def test_token_count_gives_the_total_and_window_and_no_parts(self):
        _, brain, state = codex_turn()
        self.assertEqual(brain.context_window, 258_400)
        self.assertEqual((state["used_tokens"], state["capacity_tokens"], state["capacity_source"]),
                         (31_200, 258_400, "provider_thread"))
        self.assertEqual(state["cache_read_tokens"], 29_800)
        for key in ("parts", "engine_parts", "engine_total_tokens"):
            self.assertNotIn(key, state, "Codex reports no split; none is made up")

    def test_what_kairos_sends_is_measured(self):
        _, brain, state = codex_turn()
        self.assertEqual([p["key"] for p in state["kairos_parts"]], ["kairos_instructions"])
        part = state["kairos_parts"][0]
        text = brain.kairos_instructions()
        self.assertEqual((part["chars"], part["tokens"]), (len(text), -(-len(text) // 4)))
        self.assertTrue(part["estimated"])
        self.assertGreater(part["chars"], 0)

    def test_other_brains_add_nothing(self):
        class Plain:
            context_report = None
        self.assertEqual(context_report.for_brain(Plain()), {})
        self.assertEqual(context_report.for_brain(object()), {})
        self.assertIsNone(context_report.instructions_part("  "))


class Routes(unittest.TestCase):
    """The rail and Chat details read the same fields from the same state (routes/session_routes.py)."""
    @classmethod
    def setUpClass(cls):
        from fastapi.testclient import TestClient
        from core.auth import auth_manager
        auth_manager._users = {"users": {}}
        auth_manager._sessions = {}
        setup = TestClient(kairos.app)
        assert setup.post("/api/auth/setup", json={"username": "david", "password": "first-password-1"}).status_code == 200
        cls.client = TestClient(kairos.app)
        assert cls.client.post("/api/auth/login", json={"username": "david", "password": "first-password-1"}).status_code == 200

    def _answers(self, kind, state):
        from core import accounts
        from core.auth import auth_manager
        chat = self.client.post("/api/sessions", json={"title": "readout"}).json()["id"]
        with accounts.as_account(auth_manager.account_id("david")):
            session_manager.set_context_state(chat, state)
        with patch("routes.session_routes.model_endpoints.get_endpoint", return_value={"kind": kind, "id": "e1"}):
            return (self.client.get(f"/api/sessions/{chat}/context").json(),
                    self.client.get(f"/api/sessions/{chat}/rail").json()["context"],
                    self.client.get(f"/api/sessions/{chat}/usage").json()["context"])

    def test_claude_code_parts_reach_context_rail_and_usage(self):
        report = context_report.claude_report(claude_answer())
        state = {"used_tokens": 49_006, "capacity_tokens": 400_000, "percent": 12.3, "measurement": "request",
                 "model": "claude-sonnet-5-5", "engine_parts": report["parts"], "engine_total_tokens": 50_000,
                 "kairos_parts": [context_report.instructions_part("x" * 4_000)]}
        context, rail, usage = self._answers("claude_cli", state)
        for answer in (context, rail, usage):
            self.assertEqual(answer["engine_parts"], report["parts"])
            self.assertEqual(answer["engine_total_tokens"], 50_000)
            self.assertEqual(answer["kairos_parts"][0]["tokens"], 1_000)
        self.assertEqual((context["until_compact_tokens"], rail["until_compact_tokens"]), (317_994, 317_994))

    def test_codex_has_the_total_the_window_and_what_kairos_sends(self):
        state = {"used_tokens": 31_200, "capacity_tokens": 258_400, "percent": 12.1, "measurement": "request",
                 "model": "gpt-5.5", "capacity_source": "provider_thread",
                 "kairos_parts": [context_report.instructions_part("y" * 800)]}
        context, rail, usage = self._answers("codex_cli", state)
        for answer in (context, rail, usage):
            self.assertIsNone(answer.get("engine_parts"), "no split from Codex")
            self.assertEqual(answer["kairos_parts"][0]["chars"], 800)
        self.assertEqual(rail["kind"], "codex_cli")
        self.assertIn("until_compact_tokens", rail)


if __name__ == "__main__":
    unittest.main(verbosity=2)
