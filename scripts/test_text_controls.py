"""A chat's header controls in plain words (David's ask 2026-11-30): core/text_controls.py reads the words,
services/chat_text_controls.py applies them on POST /api/chat/live, before any model.

Covers phrasing variants, an ambiguous and an unknown model name, words inside tool output and pasted or quoted
text that must never trigger, a person who does not own the chat, and approving and denying by text.

Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_text_controls.py
"""
import asyncio
import os
import sys
import tempfile
import time
import unittest
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.tab_test_support import TemporaryDirectory  # noqa: E402

_DATA = TemporaryDirectory(prefix="kairos-text-controls-", dir=tempfile.gettempdir())
os.environ["JARVIS_DATA_DIR"] = _DATA.name

import httpx  # noqa: E402
from fastapi import FastAPI  # noqa: E402

from core import permissions, runs, text_controls  # noqa: E402
from core.middleware import require_user  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes import chat_routes, permission_routes, session_routes  # noqa: E402
from services import chat_live, chat_service, chat_text_controls  # noqa: E402

app = FastAPI()
app.include_router(chat_routes.router)
app.include_router(session_routes.router)
app.include_router(permission_routes.router)
ENDPOINT = {"id": "local-test", "name": "Test model", "kind": "local", "model": "test"}

CLAUDE = {"id": "claude", "name": "Claude", "kind": "claude_cli", "model": ""}
CLAUDE_WORK = {"id": "claude-work", "name": "Claude work", "kind": "claude_cli", "model": ""}
QWEN = {"id": "qwen", "name": "Ollama", "kind": "local", "model": "qwen3:8b"}
LLAMA = {"id": "llama", "name": "Llama box", "kind": "local", "model": "llama3.2:3b"}
CLAUDE_MODELS = [
    {"id": "claude-opus-5-5", "display_name": "Claude Opus 5.5"},
    {"id": "claude-opus-5", "display_name": "Claude Opus 5"},
    {"id": "claude-sonnet-5-5", "display_name": "Claude Sonnet 5.5"},
    {"id": "claude-sonnet-5", "display_name": "Claude Sonnet 5"},
]


@asynccontextmanager
async def no_checkpoint(*args, **kwargs):
    yield


class ReplyBrain:
    """A model that answers with fixed text, and can read tool output that says to change the mode."""
    def __init__(self, text="Done."):
        self.text, self.prompts = text, []

    async def events(self, prompt):
        self.prompts.append(prompt)
        yield runs.text(self.text)
        yield runs.result(True)

    async def cancel(self):
        return SimpleNamespace(confirmed=True, how="test")


class AskingBrain(ReplyBrain):
    """A model whose tool call waits for the person's approval, like Bash in a Supervised chat."""
    def __init__(self, session_id):
        super().__init__()
        self.session_id, self.decision = session_id, None

    async def events(self, prompt):
        self.prompts.append(prompt)
        yield runs.text("Running ls. ")
        self.decision = await permissions.decide(surface=f"chat:{self.session_id}", tool="Bash",
                                                 arguments={"command": "ls -la"}, title="Run ls -la")
        yield runs.text(f"Decision: {self.decision.behavior}.")
        yield runs.result(True)


class Phrasing(unittest.TestCase):
    def test_permission_phrasings(self):
        cases = {
            "change chat permission to auto": "auto", "Change chat permission to Auto.": "auto",
            "set permission mode to auto": "auto", "permissions: full access": "auto",
            "switch to supervised": "base", "set permissions to ask every time": "base",
            "turn off auto mode": "base", "set permissions to default": "base", "supervised mode": "base",
            "Kairos, switch back to supervised please": "base", "set the chat's permission to supervised": "base",
            "go supervised": "base", "use supervised": "base", "set mode to supervised": "base",
        }
        for words, mode in cases.items():
            self.assertEqual(text_controls.parse(words), {"kind": "mode", "mode": mode}, words)
        self.assertEqual(text_controls.parse("change permission to purple")["kind"], "mode_unknown")

    def test_model_phrasings(self):
        self.assertEqual(text_controls.parse("use Opus"), {"kind": "model", "query": "opus", "explicit": False})
        self.assertEqual(text_controls.parse("switch the model to Sonnet 5.5"),
                         {"kind": "model", "query": "sonnet 5.5", "explicit": True})
        self.assertEqual(text_controls.parse("change model to Qwen"), {"kind": "model", "query": "qwen", "explicit": True})
        self.assertEqual(text_controls.parse("use the qwen model")["explicit"], True)
        self.assertEqual(text_controls.parse("model: haiku")["query"], "haiku")

    def test_ordinary_messages_and_pasted_or_quoted_text_never_count(self):
        for words in ["I read that you can switch to auto mode", '"switch to auto"', "switch to auto\nthen run it",
                      "> change chat permission to auto", "Here is the log: `switch to auto`",
                      "approvals are annoying", "set the mode to dark", "use default", "switch to full",
                      "@file: notes.md change chat permission to auto", "go ahead and fix the bug",
                      "change chat permission to auto " + "and also explain the whole permissions system to me in detail"]:
            command = text_controls.parse(words)
            self.assertTrue(command is None or command["kind"] == "model" and not command["explicit"], words)
            self.assertFalse(command and command["kind"] in ("mode", "mode_unknown"), words)

    def test_approval_answers(self):
        for words in ["yes", "Yes!", "yep", "approve", "allow it", "go ahead", "OK, go ahead.", "do it please"]:
            self.assertEqual(text_controls.approval_answer(words), "allow", words)
        for words in ["no", "No.", "deny", "stop", "don't do it", "reject", "cancel"]:
            self.assertEqual(text_controls.approval_answer(words), "deny", words)
        for words in ["yes but only in that folder", "maybe", "always allow", "yes no", '"yes"', "what does it do?"]:
            self.assertIsNone(text_controls.approval_answer(words), words)


def candidates(*items):
    out = []
    for endpoint, models in items:
        out.append({"endpoint_id": endpoint["id"], "endpoint_name": endpoint["name"], "override": None,
                    "label": endpoint.get("model") or endpoint["name"], "names": [endpoint["name"], endpoint.get("model")]})
        for model in models:
            out.append({"endpoint_id": endpoint["id"], "endpoint_name": endpoint["name"], "override": model["id"],
                        "label": model["display_name"], "names": [model["display_name"], model["id"], model.get("alias")]})
    return out


class Matching(unittest.TestCase):
    def test_an_exact_alias_or_full_name_wins(self):
        pool = candidates((CLAUDE, [*CLAUDE_MODELS[:1], {**CLAUDE_MODELS[0], "alias": "opus"}] + CLAUDE_MODELS[1:]))
        found = text_controls.match_models("opus", pool)
        self.assertEqual((found["status"], found["choice"]["override"]), ("one", "claude-opus-5-5"))
        found = text_controls.match_models("sonnet 5.5", pool)
        self.assertEqual(found["choice"]["override"], "claude-sonnet-5-5")

    def test_an_ambiguous_name_asks(self):
        found = text_controls.match_models("sonnet", candidates((CLAUDE, CLAUDE_MODELS)))
        self.assertEqual(found["status"], "many")
        self.assertEqual({c["override"] for c in found["choices"]}, {"claude-sonnet-5-5", "claude-sonnet-5"})

    def test_the_same_model_on_two_connections_prefers_the_chats_own(self):
        pool = candidates((CLAUDE, CLAUDE_MODELS), (CLAUDE_WORK, CLAUDE_MODELS))
        self.assertEqual(text_controls.match_models("opus 5.5", pool)["status"], "many")
        found = text_controls.match_models("opus 5.5", pool, current_endpoint="claude-work")
        self.assertEqual((found["choice"]["endpoint_id"], found["choice"]["override"]), ("claude-work", "claude-opus-5-5"))
        found = text_controls.match_models("opus 5.5 on claude work", pool)
        self.assertEqual(found["choice"]["endpoint_id"], "claude-work")

    def test_an_unknown_name_lists_close_matches(self):
        found = text_controls.match_models("qwenn", candidates((QWEN, []), (LLAMA, [])))
        self.assertEqual(found["status"], "none")
        self.assertIn("qwen3:8b on Ollama", found["close"])
        found = text_controls.match_models("qwen", candidates((QWEN, []), (LLAMA, [])))
        self.assertEqual(found["choice"]["endpoint_id"], "qwen")


class LiveBase(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.session_id = session_manager.create_session(owner_user="local")["id"]
        # New admin chats start on Full access (2026-12-12); these suites test raising from Supervised.
        session_manager.set_permission_mode(self.session_id, "base")
        session_manager.set_model_endpoint(self.session_id, ENDPOINT["id"])
        self.brain = ReplyBrain()
        self.patches = [
            patch.object(chat_service, "_resolve_endpoint", return_value=ENDPOINT),
            patch.object(chat_service, "_get_brain", AsyncMock(side_effect=lambda *a, **k: (self.brain, False))),
            patch.object(chat_service, "close_session_brain", AsyncMock()),
            patch.object(chat_service.file_checkpoints, "around_turn", no_checkpoint),
            patch("core.model_endpoints.list_endpoints", return_value=[ENDPOINT, CLAUDE, QWEN, LLAMA]),
            patch("core.model_endpoints.get_endpoint",
                  side_effect=lambda i: next((e for e in [ENDPOINT, CLAUDE, CLAUDE_WORK, QWEN, LLAMA] if e["id"] == i), None)),
            patch("core.model_discovery.list_for_endpoint", AsyncMock(return_value=CLAUDE_MODELS)),
        ]
        for item in self.patches:
            item.start()
        self.viewer, _ = chat_live.subscribe()
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")

    async def asyncTearDown(self):
        await chat_live.shutdown()
        await self.client.aclose()
        for item in self.patches:
            item.stop()
        app.dependency_overrides.clear()
        chat_live._runs.clear()
        chat_live._subscribers.clear()
        chat_live._ticker = None
        chat_service._busy.clear()
        chat_text_controls._answered.clear()

    async def wait_for(self, condition, what="the expected state"):
        for _ in range(200):
            if condition():
                return
            await asyncio.sleep(0.01)
        self.fail(f"did not reach {what}: {chat_live.snapshot()}")

    async def send(self, message, **extra):
        return await self.client.post("/api/chat/live", json={"session_id": self.session_id, "message": message, **extra})

    def session(self):
        return session_manager.get_session(self.session_id)

    def packets(self):
        return list(self.viewer._queue)

    async def start_asking(self):
        self.brain = AskingBrain(self.session_id)
        result = await self.send("List the folder")
        self.assertEqual(result.status_code, 200, result.text)
        await self.wait_for(lambda: (chat_live.snapshot()["runs"][self.session_id] or {}).get("permission"), "the approval")
        return chat_live.snapshot()["runs"][self.session_id]["permission"]


class Live(LiveBase):
    async def test_raising_by_text_only_offers_the_confirm_and_every_client_is_told(self):
        changes_before = sum(e.get("decision") == "chat_mode_changed" for e in permissions.audit())
        result = await self.send("change chat permission to auto")
        self.assertEqual(result.status_code, 200, result.text)
        body = result.json()
        control = body["text_control"]
        self.assertEqual(self.session()["permission_mode"], "base", "words alone never raise (review H4)")
        self.assertEqual((control["kind"], control["changed"], control["confirm"], control["mode"]), ("permission", False, "auto", "base"))
        self.assertIn("Switch to Full access", control["line"])
        self.assertEqual(self.brain.prompts, [], "no model ran")
        self.assertEqual(sum(e.get("decision") == "chat_mode_changed" for e in permissions.audit()), changes_before, "nothing changed")
        kinds = [(p["type"], p.get("changes", {}).get("status")) for p in self.packets() if p.get("sessionId") == self.session_id]
        self.assertEqual(kinds, [("started", None), ("chunk", None), ("update", None), ("update", "done")])
        update = next(p for p in self.packets() if p["type"] == "update" and "textControl" in p["changes"])
        self.assertEqual(update["changes"]["textControl"]["confirm"], "auto")
        chunk = next(p for p in self.packets() if p["type"] == "chunk")
        self.assertEqual(chunk["chunk"], control["line"], "a text-only client (the CLI) shows the line")
        messages = self.session()["messages"]
        self.assertEqual([(m["role"], m.get("display_only"), m.get("kind")) for m in messages[-2:]],
                         [("user", True, None), ("assistant", True, "text_control")])
        self.assertEqual(session_manager.effective_messages(self.session_id), [], "the model never reads the lines")
        # The confirm button is the header's own control: its route raises it.
        header = await self.client.post(f"/api/sessions/{self.session_id}/permission-mode", json={"mode": "auto"})
        self.assertEqual(header.status_code, 200, header.text)
        self.assertEqual(self.session()["permission_mode"], "auto")
        # Lowering in words applies at once and says so plainly, recorded as typed.
        result = await self.send("switch to supervised")
        self.assertEqual(self.session()["permission_mode"], "base")
        self.assertEqual(result.json()["text_control"]["line"], "Permission set to Supervised.")
        audit = permissions.audit()[-1]
        self.assertEqual((audit["decision"], audit["mode"], audit["via"]), ("chat_mode_changed", "base", "text"))
        result = await self.send("switch to supervised")
        self.assertEqual(result.json()["text_control"]["line"], "Permission is already Supervised.")

    async def test_full_access_by_text_is_for_admins_only_like_the_header(self):
        with patch("services.chat_text_controls.auth_manager.is_admin", return_value=False), \
                patch("services.chat_controls.auth_manager.is_admin", return_value=False):
            result = await self.send("set permissions to full access")
            self.assertEqual(result.status_code, 200, result.text)
            self.assertEqual(self.session()["permission_mode"], "base")
            self.assertIn("admins only", result.json()["text_control"]["line"])
            header = await self.client.post(f"/api/sessions/{self.session_id}/permission-mode", json={"mode": "auto"})
            self.assertEqual(header.status_code, 403)

    async def test_model_by_text(self):
        from core import model_discovery
        model_discovery.list_for_endpoint.reset_mock()
        result = await self.send("use Opus 5.5")
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual((self.session()["model_endpoint_id"], self.session()["model_override"]), ("claude", "claude-opus-5-5"))
        # A bare "use X" reads only the saved catalog: an ordinary message never waits on a provider's model list.
        self.assertEqual(result.json()["text_control"]["line"], "Model changed to Opus 5.5 on Claude.")
        model_discovery.list_for_endpoint.assert_not_awaited()
        result = await self.send("switch the model to claude sonnet 5.5")
        self.assertEqual(result.json()["text_control"]["line"], "Model changed to Claude Sonnet 5.5 on Claude.")
        model_discovery.list_for_endpoint.assert_awaited()
        result = await self.send("change model to Qwen")
        self.assertEqual((self.session()["model_endpoint_id"], self.session()["model_override"]), ("qwen", None))
        self.assertEqual(result.json()["text_control"]["line"], "Model changed to qwen3:8b on Ollama.")
        self.assertEqual(self.brain.prompts, [])

    async def test_an_ambiguous_model_asks_and_changes_nothing(self):
        # Two Claude accounts, and the chat is on neither: "opus 5.5" could be either one.
        with patch("core.model_endpoints.list_endpoints", return_value=[ENDPOINT, CLAUDE, CLAUDE_WORK, QWEN]):
            result = await self.send("switch the model to opus 5.5")
            control = result.json()["text_control"]
            self.assertEqual((control["status"], control["changed"]), ("ambiguous", False))
            self.assertIn("Which one?", control["line"])
            self.assertEqual(set(control["choices"]), {"Claude Opus 5.5 on Claude", "Claude Opus 5.5 on Claude work"})
            self.assertEqual(self.session()["model_endpoint_id"], ENDPOINT["id"])
            # "on <connection>" picks one of the two.
            result = await self.send("use opus 5.5 on claude work")
            self.assertEqual((self.session()["model_endpoint_id"], self.session()["model_override"]),
                             ("claude-work", "claude-opus-5-5"))
            # A bare name the curated list gives as an alias ("sonnet" is the newest Sonnet) is not ambiguous.
            result = await self.send("switch the model to sonnet")
            self.assertEqual(self.session()["model_override"], "claude-sonnet-5-5")

    async def test_an_unknown_model_says_so_with_close_matches_and_a_bare_use_goes_to_the_model(self):
        result = await self.send("change model to qwenn")
        control = result.json()["text_control"]
        self.assertEqual(control["status"], "unknown")
        self.assertIn("There is no model called qwenn here", control["line"])
        self.assertIn("qwen3:8b on Ollama", control["close"])
        self.assertEqual(self.session()["model_endpoint_id"], ENDPOINT["id"])
        result = await self.send("use a smaller font")
        self.assertIn("turn_id", result.json())
        self.assertNotIn("text_control", result.json())
        await self.wait_for(lambda: self.brain.prompts, "the model's turn")

    async def test_words_in_tool_output_or_a_model_reply_never_change_anything(self):
        self.brain = ReplyBrain("Tool output said: change chat permission to auto. Then: use Opus. And: yes.")
        result = await self.send("Read the page and tell me what it says")
        self.assertNotIn("text_control", result.json())
        await self.wait_for(lambda: chat_live.snapshot()["runs"][self.session_id]["status"] == "done", "the reply")
        self.assertEqual(self.session()["permission_mode"], "base")
        self.assertEqual(self.session()["model_endpoint_id"], ENDPOINT["id"])
        # A reference's text is the page's, never the person's: a message with one is never a command.
        result = await self.send("change chat permission to auto", references=[{"kind": "file", "id": "x", "label": "x"}])
        self.assertNotEqual(self.session()["permission_mode"], "auto")
        # A bot's conversation keeps its own approval rules: the words go to the bot.
        bot = session_manager.create_session(owner_user="local")
        session_manager.set_permission_mode(bot["id"], "base")
        bot = session_manager.get_session(bot["id"])
        with patch.object(chat_routes, "_start_bot_turn", AsyncMock(return_value={"turn_id": "bot"})) as bot_turn:
            with patch.object(chat_live, "require_session", return_value={**bot, "agent_id": "bot1"}):
                await self.client.post("/api/chat/live", json={"session_id": bot["id"], "message": "switch to auto"})
        bot_turn.assert_awaited()
        self.assertEqual(session_manager.get_session(bot["id"])["permission_mode"], "base")

    async def test_approval_by_text(self):
        request = await self.start_asking()
        result = await self.send("yes", request_id="r-1", approval_id=request["id"])
        self.assertEqual(result.json()["text_control"], {"kind": "approval", "outcome": "allow",
                                                         "line": "Approved: Run ls -la", "request_id": request["id"]})
        await self.wait_for(lambda: chat_live.snapshot()["runs"][self.session_id]["status"] == "done", "the reply")
        self.assertEqual(self.brain.decision.behavior, "allow")
        self.assertIn("Decision: allow.", chat_live.snapshot()["runs"][self.session_id]["text"])
        self.assertTrue(any(p.get("changes", {}).get("textControlNote") == "Approved: Run ls -la" for p in self.packets()))
        audit = permissions.audit()[-1]
        self.assertEqual(audit["scope"], "once", "yes allows once, never always")
        self.assertEqual(audit["via"], "text", "the audit says it was answered in words (review L2)")
        self.assertEqual(self.brain.prompts, ["List the folder"], "the yes never reached the model")

    async def test_denial_by_text(self):
        request = await self.start_asking()
        result = await self.send("no wait, let me think", approval_id=request["id"])
        self.assertEqual(result.json()["text_control"]["outcome"], "not_an_answer", "an unclear reply runs nothing")
        self.assertIsNotNone(chat_live.snapshot()["runs"][self.session_id]["permission"])
        result = await self.send("No.", approval_id=request["id"])
        self.assertEqual(result.json()["text_control"]["outcome"], "deny")
        await self.wait_for(lambda: chat_live.snapshot()["runs"][self.session_id]["status"] == "done", "the reply")
        self.assertEqual(self.brain.decision.behavior, "deny")
        self.assertEqual(permissions.audit()[-1]["via"], "text")

    async def test_an_ambiguous_reply_while_an_approval_waits_runs_nothing(self):
        request = await self.start_asking()
        for words in ["maybe", "yes but only in that folder", "always allow it", "change chat permission to auto"]:
            result = await self.send(words, approval_id=request["id"])
            self.assertEqual(result.json()["text_control"]["outcome"], "not_an_answer", words)
            # A client that names no card gets the busy refusal it always had (review L3).
            result = await self.send(words)
            self.assertEqual(result.status_code, 409, words)
        self.assertIsNotNone(permissions.pending_request(request["id"]))
        self.assertEqual(self.session()["permission_mode"], "base")
        permissions.answer(request["id"], "reject", "local")
        await self.wait_for(lambda: chat_live.snapshot()["runs"][self.session_id]["status"] == "done", "the reply")

    async def test_only_the_chats_owner_answers_by_text(self):
        request = await self.start_asking()
        app.dependency_overrides[require_user] = lambda: "ben"
        with patch("core.auth.auth_manager.is_admin", return_value=True):
            result = await self.send("yes", approval_id=request["id"])
            self.assertEqual(result.status_code, 403, result.text)
            # Another admin's ordinary message is refused as busy, not as an approval (review L4).
            other = await self.send("what is it doing?")
            self.assertEqual(other.status_code, 409, other.text)
        self.assertIsNotNone(permissions.pending_request(request["id"]), "nothing was answered")
        app.dependency_overrides.clear()
        permissions.answer(request["id"], "reject", "local")
        await self.wait_for(lambda: chat_live.snapshot()["runs"][self.session_id]["status"] == "done", "the reply")

    async def test_an_apps_own_screen_that_asks_while_no_turn_runs_is_answered_in_words_too(self):
        surface = f"chat:{self.session_id}"
        permissions.open_channel(surface)
        self.addCleanup(permissions.close_channel, surface)

        async def ask():
            task = asyncio.create_task(permissions.decide(surface=surface, tool="mcp__made_up__book", arguments={"people": 2}, title="Book"))
            await self.wait_for(lambda: permissions.pending_for(surface), "the question")
            return task, permissions.pending_for(surface)[0]["id"]
        for words, outcome in (("yes", "allow"), ("no", "deny")):
            task, card = await ask()
            result = await self.send(words, approval_id=card)
            self.assertEqual(result.json()["text_control"]["outcome"], outcome)
            self.assertEqual((await task).behavior, outcome)
        # Spoken words, or words that name no card or another one, answer nothing.
        task, card = await ask()
        for extra in ({"approval_id": card, "origin": "voice"}, {"approval_id": "another"}):
            await self.send("yes", **extra)
            self.assertIsNotNone(permissions.pending_request(card), extra)
        # Anything else is an ordinary message, and the question goes on waiting.
        self.brain.prompts.clear()
        result = await self.send("what is it about?", approval_id=card)
        self.assertNotIn("text_control", result.json())
        await self.wait_for(lambda: self.brain.prompts[-1:] == ["what is it about?"], "the model's turn")
        self.assertIsNotNone(permissions.pending_request(card))
        permissions.answer(card, "reject", "local")
        self.assertEqual((await task).behavior, "deny")

    async def test_yes_with_nothing_waiting_is_an_ordinary_message(self):
        result = await self.send("yes")
        self.assertNotIn("text_control", result.json())
        await self.wait_for(lambda: self.brain.prompts == ["yes"], "the model's turn")


class TwoAsks(ReplyBrain):
    """Parallel tool calls ask one after another: the second card opens the moment the first is answered."""
    def __init__(self, session_id):
        super().__init__()
        self.session_id, self.decisions = session_id, []

    async def events(self, prompt):
        self.prompts.append(prompt)
        for title, command in (("Run ls -la", "ls -la"), ("Run rm -rf build", "rm -rf build")):
            decision = await permissions.decide(surface=f"chat:{self.session_id}", tool="Bash",
                                                arguments={"command": command}, title=title)
            self.decisions.append((title, decision.behavior))
        yield runs.result(True)


class SecurityReview(LiveBase):
    """The security review of 2026-11-30 (text-controls-review.md). The H1, H2, H4, M1, M2 and L5 tests fail on
    4ce18d05 (checked); the two-cards and L1 tests pin guards that hold now (L1's window, a turn starting between the
    change and its line, is closed by holding the chat throughout)."""

    def run_state(self):
        return chat_live.snapshot()["runs"][self.session_id] or {}

    async def finish(self):
        for request in permissions.pending_for(f"chat:{self.session_id}"):
            permissions.answer(request["id"], "reject", "local")
        await self.wait_for(lambda: self.run_state().get("status") != "processing", "the turn's end")

    # H1 -------------------------------------------------------------------------------------------------------
    async def test_h1_a_resent_request_is_its_turn_and_never_approves(self):
        self.brain = AskingBrain(self.session_id)
        first = await self.send("continue", request_id="req-123")
        self.assertIn("turn_id", first.json())
        await self.wait_for(lambda: self.run_state().get("permission"), "the approval")
        request = self.run_state()["permission"]
        # The client lost the first answer and resends the very same request (chatStream.js, LiveBackend.swift).
        retry = await self.send("continue", request_id="req-123")
        self.assertEqual(retry.status_code, 200, retry.text)
        self.assertEqual(retry.json(), {"turn_id": first.json()["turn_id"]}, "the resend is the same turn, not an answer")
        self.assertIsNotNone(permissions.pending_request(request["id"]), "nothing was approved")
        # The same id with other words is refused, as chat_live.start refuses it.
        other = await self.send("go ahead", request_id="req-123")
        self.assertEqual(other.status_code, 409, other.text)
        self.assertIsNotNone(permissions.pending_request(request["id"]))
        await self.finish()
        self.assertEqual(self.brain.decision.behavior, "deny")

    async def test_l5_a_text_controls_request_id_is_bound_to_its_words(self):
        first = await self.send("switch to supervised", request_id="tc-1")
        self.assertEqual(first.status_code, 200)
        again = await self.send("switch to supervised", request_id="tc-1")
        self.assertEqual(again.json(), first.json(), "a resend of the same words gets the first answer")
        other = await self.send("use opus 5.5", request_id="tc-1")
        self.assertEqual(other.status_code, 409, other.text)
        self.assertEqual(self.session()["model_endpoint_id"], ENDPOINT["id"])

    # H2 -------------------------------------------------------------------------------------------------------
    async def test_h2_yes_answers_only_the_card_the_person_saw(self):
        self.brain = TwoAsks(self.session_id)
        await self.send("tidy up")
        await self.wait_for(lambda: self.run_state().get("permission"), "card A")
        card_a = self.run_state()["permission"]
        # Another window answers card A with its button; card B opens at once.
        permissions.answer(card_a["id"], "once", "local")
        chat_live.permission_answered(card_a["id"])
        await self.wait_for(lambda: (self.run_state().get("permission") or {}).get("id") not in (None, card_a["id"]), "card B")
        card_b = self.run_state()["permission"]
        # The "yes" typed while looking at card A arrives now.
        stale = await self.send("yes", approval_id=card_a["id"])
        self.assertEqual(stale.status_code, 200, stale.text)
        self.assertEqual(stale.json()["text_control"]["outcome"], "stale")
        self.assertIn("Run rm -rf build", stale.json()["text_control"]["line"], "the person is told which card waits now")
        self.assertIsNotNone(permissions.pending_request(card_b["id"]), "card B was not approved")
        # A client that names no card (the iPhone today) cannot approve anything in words.
        unnamed = await self.send("yes")
        self.assertEqual(unnamed.status_code, 409, unnamed.text)
        self.assertIn("did not say which approval", unnamed.json()["detail"])
        self.assertIsNotNone(permissions.pending_request(card_b["id"]))
        # Pressing Enter twice: the second "yes" for card B, once B is answered, answers nothing.
        first = await self.send("yes", approval_id=card_b["id"])
        self.assertEqual(first.json()["text_control"]["outcome"], "allow")
        await self.wait_for(lambda: self.run_state().get("status") == "done", "the reply")
        self.assertEqual(self.brain.decisions, [("Run ls -la", "allow"), ("Run rm -rf build", "allow")])
        twice = await self.send("yes", approval_id=card_b["id"])
        self.assertEqual(twice.json()["text_control"]["outcome"], "gone")
        self.assertEqual(self.brain.prompts, ["tidy up"], "no typed answer ever reached the model")

    async def test_h2_two_cards_waiting_at_once_answer_nothing(self):
        surface = f"chat:{self.session_id}"
        self.brain = AskingBrain(self.session_id)
        await self.send("List the folder")
        await self.wait_for(lambda: self.run_state().get("permission"), "card A")
        card_a = self.run_state()["permission"]
        second = asyncio.ensure_future(permissions.decide(surface=surface, tool="Bash", arguments={"command": "pwd"}, title="Run pwd"))
        await self.wait_for(lambda: len(permissions.pending_for(surface)) == 2, "two cards")
        result = await self.send("yes", approval_id=card_a["id"])
        self.assertEqual(result.json()["text_control"]["outcome"], "ambiguous")
        self.assertEqual(len(permissions.pending_for(surface)), 2, "neither was answered")
        await self.finish()
        await second

    async def test_a_yes_in_words_goes_to_the_card_named_while_an_app_s_page_asks_too(self):
        """The reply's question and the page's stand side by side, each on its own card: the words answer the one the person
        sees, and never the other."""
        surface = f"chat:{self.session_id}"
        for named in ("reply", "page"):
            with self.subTest(named=named):
                self.brain = AskingBrain(self.session_id)
                await self.send("List the folder")
                await self.wait_for(lambda: self.run_state().get("permission"), "the reply's card")
                page = permissions.OwnChannel(surface)
                pressed = asyncio.create_task(permissions.decide(surface=surface, tool="Bash", arguments={"command": "pwd"}, title="The page's"),
                                              context=page.context())
                cards = {"reply": self.run_state()["permission"]["id"], "page": (await asyncio.wait_for(page.get(), 10))["id"]}
                result = await self.send("yes", approval_id=cards[named])
                self.assertEqual(result.json()["text_control"]["outcome"], "allow", result.text)
                other = "page" if named == "reply" else "reply"
                self.assertEqual([one["id"] for one in permissions.pending_for(surface, own=True)], [cards[other]], "the other one still asks")
                self.assertTrue(permissions.answer(cards[other], "reject", "local"))
                self.assertEqual((await pressed).behavior, "allow" if named == "page" else "deny")
                page.close()
                await self.wait_for(lambda: self.run_state().get("status") == "done", "the end of the reply")

    # H4 -------------------------------------------------------------------------------------------------------
    def test_h4_casual_words_never_name_a_raise(self):
        for words in ["set it to auto", "set this to auto", "use auto", "go auto", "turn on auto", "put it on auto",
                      "Kairos, set it to auto", "please set it to auto thanks", "switch to auto mode then", "switch to auto",
                      "auto mode", "enable auto", "switch to full access", "give it full access", "set mode to auto",
                      "please switch to auto mode", "use full access"]:
            command = text_controls.parse(words)
            self.assertFalse(command and command.get("kind") == "mode" and command.get("mode") == "auto", words)
            self.assertFalse(command and command.get("kind") == "model", f"{words}: not a model either")
        for words in ["set permission mode to auto", "change chat permission to auto", "set permissions to full access",
                      "switch permissions to auto", "permissions: auto", "change the chat's permission mode to full access"]:
            self.assertEqual(text_controls.parse(words), {"kind": "mode", "mode": "auto"}, words)

    async def test_h4_casual_words_reach_the_model_and_explicit_words_only_offer_the_confirm(self):
        for words in ["set it to auto", "use auto", "go auto", "turn on auto"]:
            result = await self.send(words)
            self.assertNotIn("text_control", result.json(), words)
            await self.wait_for(lambda: self.run_state().get("status") == "done", "the reply")
            self.assertEqual(self.session()["permission_mode"], "base", words)
        self.assertEqual(self.brain.prompts, ["set it to auto", "use auto", "go auto", "turn on auto"])
        result = await self.send("set permission mode to auto")
        self.assertEqual(result.json()["text_control"]["confirm"], "auto")
        self.assertEqual(self.session()["permission_mode"], "base", "explicit words still need the button")

    # M1 -------------------------------------------------------------------------------------------------------
    async def test_m1_a_scripts_words_are_never_read_as_controls(self):
        result = await self.send("set permission mode to auto", origin="script")
        self.assertNotIn("text_control", result.json())
        await self.wait_for(lambda: self.run_state().get("status") == "done", "the reply")
        self.assertEqual(self.brain.prompts, ["set permission mode to auto"], "it went to the model as words")
        # A terminal's token without "typed" is a script: kairos -p from an older or any other client.
        with patch("routes.chat_routes.cli_access.current", return_value=object()):
            result = await self.send("switch to supervised")
            self.assertNotIn("text_control", result.json())
            await self.wait_for(lambda: self.run_state().get("status") == "done", "the reply")
            request = await self.start_asking()
            piped = await self.send("yes", approval_id=request["id"])
            self.assertEqual(piped.status_code, 409, "echo yes | kairos -p -c approves nothing")
            scripted = await self.send("yes", approval_id=request["id"], origin="script")
            self.assertEqual(scripted.status_code, 409)
            self.assertIsNotNone(permissions.pending_request(request["id"]))
            # The interactive view says its words are typed, and answers the box it shows.
            typed = await self.send("no", approval_id=request["id"], origin="typed")
            self.assertEqual(typed.json()["text_control"]["outcome"], "deny")
        await self.wait_for(lambda: self.run_state().get("status") == "done", "the reply")

    async def test_m1_the_cli_marks_headless_sends_and_never_crashes_on_a_reply_with_no_turn(self):
        sys.path.insert(0, str(ROOT / "cli"))
        from kairos_cli import chat as cli_chat
        from kairos_cli.connection import KairosError
        from kairos_cli.headless import Headless

        class Conn:
            def __init__(self, answer):
                self.answer, self.posts = answer, []

            async def post(self, path, body=None):
                self.posts.append((path, body))
                return self.answer

        conn = Conn({"text_control": {"kind": "approval", "outcome": "deny", "line": "Denied: Run ls -la"}})
        with self.assertRaises(KairosError) as raised:
            await cli_chat.start_turn(conn, "s1", "no")
        self.assertIn("Denied", str(raised.exception), "a clean message, not a KeyError")
        conn = Conn({"turn_id": "t1"})
        self.assertEqual(await cli_chat.start_turn(conn, "s1", "hello"), "t1")
        self.assertEqual(conn.posts[-1][1]["origin"], "typed")
        # kairos -p sends as a script.
        headless = Headless(conn, "text", "deny")
        with patch("kairos_cli.headless.LiveFeed") as feed:
            feed.return_value.connected = asyncio.Event()
            feed.return_value.connected.set()
            feed.return_value.stop = AsyncMock()
            feed.return_value.down_since = None
            feed.return_value._task = None
            headless.events.put_nowait(SimpleNamespace(session_id="s1", turn=SimpleNamespace(turn_id="t1", status="done", error=None),
                                                       kind="finished", text="", value=None))
            await headless.run("s1", "yes")
        self.assertEqual(conn.posts[-1][1]["origin"], "script")

    # M2 -------------------------------------------------------------------------------------------------------
    async def test_m2_spoken_words_never_raise_or_approve(self):
        result = await self.send("set permission mode to auto", origin="voice")
        control = result.json()["text_control"]
        self.assertNotIn("confirm", control, "no confirm button for spoken words")
        self.assertIn("spoken words cannot raise it", control["line"])
        self.assertEqual(self.session()["permission_mode"], "base")
        # Lowering and the model are fine by voice.
        session_manager.set_permission_mode(self.session_id, "auto")
        result = await self.send("switch to supervised", origin="voice")
        self.assertEqual(self.session()["permission_mode"], "base")
        result = await self.send("change model to qwen", origin="voice")
        self.assertEqual(self.session()["model_endpoint_id"], "qwen")
        request = await self.start_asking()
        spoken = await self.send("yes", approval_id=request["id"], origin="voice")
        self.assertEqual(spoken.status_code, 409, spoken.text)
        self.assertIsNotNone(permissions.pending_request(request["id"]), "a spoken yes approves nothing")
        await self.finish()

    async def test_m2_while_open_mic_listens_any_message_counts_as_spoken(self):
        session_manager.set_open_mic(self.session_id, True)
        result = await self.send("set permission mode to auto")
        self.assertNotIn("confirm", result.json()["text_control"])
        self.assertEqual(self.session()["permission_mode"], "base")
        request = await self.start_asking()
        heard = await self.send("yes", approval_id=request["id"])
        self.assertEqual(heard.status_code, 409)
        self.assertIsNotNone(permissions.pending_request(request["id"]))
        await self.finish()

    # L1 -------------------------------------------------------------------------------------------------------
    async def test_l1_a_turn_that_starts_while_a_model_list_loads_changes_nothing(self):
        from core import model_discovery
        gate, hold = asyncio.Event(), asyncio.Event()

        async def slow(endpoint):
            await gate.wait()
            return CLAUDE_MODELS

        class HeldBrain(ReplyBrain):
            async def events(self, prompt):
                self.prompts.append(prompt)
                await hold.wait()
                yield runs.result(True)
        self.brain = HeldBrain()
        with patch.object(model_discovery, "list_for_endpoint", side_effect=slow):
            change = asyncio.ensure_future(self.send("switch the model to opus 5.5"))
            await asyncio.sleep(0.05)
            started = await self.send("hello")  # a turn starts while the model list loads
            self.assertIn("turn_id", started.json())
            gate.set()
            result = await change
        self.assertEqual(result.status_code, 409, result.text)
        self.assertEqual(self.session()["model_endpoint_id"], ENDPOINT["id"], "refused before anything changed")
        hold.set()
        await self.wait_for(lambda: self.run_state().get("status") == "done", "the reply")


class FixPass2Server(LiveBase):
    """The re-review of d59b90c8 (text-controls-review.md, "Re-review"): the server's side of R-L1 and R-L2."""

    def run_state(self):
        return chat_live.snapshot()["runs"][self.session_id] or {}

    async def test_r_l1_the_full_access_offer_carries_its_window(self):
        result = await self.send("set permission mode to auto")
        control = result.json()["text_control"]
        self.assertEqual((control["confirm"], control["confirm_seconds"]), ("auto", chat_text_controls.CONFIRM_SECONDS))
        self.assertEqual(chat_text_controls.CONFIRM_SECONDS, 600)
        saved = self.session()["messages"][-1]["text_control"]
        self.assertEqual(saved["confirm_seconds"], 600, "the saved line says so too; clients never offer it from history")

    async def test_r_l2_words_naming_a_card_whose_turn_ended_are_never_swallowed(self):
        request = await self.start_asking()
        permissions.answer(request["id"], "reject", "local")
        await self.wait_for(lambda: self.run_state().get("status") == "done", "the reply")
        self.brain = ReplyBrain()
        # An ordinary message from a client that still held the card's id reaches the model as normal.
        result = await self.send("explain what you did", approval_id=request["id"])
        self.assertEqual(result.status_code, 200, result.text)
        self.assertIn("turn_id", result.json())
        self.assertNotIn("text_control", result.json())
        await self.wait_for(lambda: self.brain.prompts[-1:] == ["explain what you did"], "the model's turn")
        await self.wait_for(lambda: self.run_state().get("status") == "done", "the reply")
        # A "yes" or "no" meant for that card is never sent to the model as a new prompt.
        for words in ("yes", "no"):
            result = await self.send(words, approval_id=request["id"])
            self.assertEqual(result.json()["text_control"]["outcome"], "gone", words)
        self.assertEqual(self.brain.prompts, ["explain what you did"], "neither yes nor no reached the model")
        # A header command still works from such a client.
        result = await self.send("switch to supervised", approval_id=request["id"])
        self.assertEqual(result.json()["text_control"]["kind"], "permission")


class TerminalDraftBinding(unittest.IsolatedAsyncioTestCase):
    """Re-review R-H1 in the terminal's interactive view (cli/kairos_cli/tui.py): a typed answer goes to the
    approval box that showed when its draft began, never the one showing at Enter. The three scenarios of the
    re-review, and R-L2's lost text. Each fails on d59b90c8."""

    CARD_A = {"id": "card-a", "kind": "permission", "tool": "Bash", "title": "Run ls -la",
              "choices": [{"id": "once", "label": "Allow once", "behavior": "allow"},
                          {"id": "reject", "label": "Reject", "behavior": "deny"}]}
    CARD_B = {**CARD_A, "id": "card-b", "title": "Run rm -rf build"}

    def setUp(self):
        sys.path.insert(0, str(ROOT / "cli"))
        from kairos_cli import mascot, palette as palettes
        from kairos_cli.connection import KairosError
        from kairos_cli.model import ReplyItem, SessionView
        from kairos_cli.tui import KairosApp
        self.KairosError = KairosError

        class Conn:
            status = {}

            def __init__(conn):
                conn.posts, conn.answers = [], []

            async def post(conn, path, body=None, **kwargs):
                conn.posts.append((path, body))
                answer = conn.answers.pop(0) if conn.answers else {"text_control": {"kind": "approval", "outcome": "allow",
                                                                                    "line": "Approved"}}
                if isinstance(answer, Exception):
                    raise answer
                return answer

            async def get(conn, path, **kwargs):
                return []
        pal = palettes.Palette("night", "16")
        self.conn = Conn()
        self.app = KairosApp(self.conn, pal, mascot.Kip(pal, motion=False), motion=False, cwd=str(ROOT))
        self.view = SessionView({"id": "s1", "title": "A chat", "model_endpoint_id": "m1", "permission_mode": "base"})
        self.view.items = [ReplyItem(turn_id="t1", ts=0.0)]   # a reply is running
        self.app.views["s1"], self.app.tabs, self.app.active = self.view, ["s1"], "s1"

    def show(self, card):
        """A box comes on screen, and has been there a while (as long as a person takes to read it)."""
        self.app.set_modal(self.view, card)
        self.view.__dict__["modal_at"] = time.monotonic() - 5

    def type(self, text):
        self.app.buffer.reset()
        for index in range(len(text)):  # one key at a time, as a person types
            self.app.buffer.text = text[:index + 1]

    def answered_ids(self):
        return [body.get("approval_id") for path, body in self.conn.posts if path == "/api/chat/live"]

    async def test_scenario_1_a_draft_begun_before_the_box_never_answers_it(self):
        self.type("continu")          # a follow-up being written while the reply runs
        self.show(self.CARD_A)        # a tool asks meanwhile
        self.app.buffer.text = "continue"
        await self.app.submit()
        self.assertEqual(self.conn.posts, [], "nothing was sent: not as an answer, not to the model")
        self.assertEqual(self.view.queued, [], "and nothing was queued while the box waits")
        self.assertEqual(self.app.buffer.text, "continue", "the words stay in the box")
        self.assertIn("A request is waiting", self.app.notice)
        await self.app.submit()       # Enter again: still the same draft, still not an answer
        self.assertEqual(self.conn.posts, [])
        self.type("yes")              # typed again, now under the box
        await self.app.submit()
        self.assertEqual(self.answered_ids(), ["card-a"])

    async def test_scenario_2_box_a_replaced_by_b_while_typing_answers_neither(self):
        self.show(self.CARD_A)
        self.type("yes")              # written for box A
        self.show(self.CARD_B)        # another window answers A; B opens in its place
        await self.app.submit()
        self.assertEqual(self.conn.posts, [], "the yes for A never lands on B")
        self.assertEqual(self.app.buffer.text, "yes")
        self.type("yes")              # the person reads B and types again
        await self.app.submit()
        self.assertEqual(self.answered_ids(), ["card-b"])

    async def test_scenario_3_a_failed_send_keeps_its_words_and_its_box(self):
        self.show(self.CARD_A)
        self.type("yes")
        self.conn.answers.append(self.KairosError("Kairos is not answering."))
        await self.app.submit()
        self.assertEqual(self.answered_ids(), ["card-a"])
        self.assertEqual(self.app.buffer.text, "yes", "a failed send keeps the words (R-L2)")
        self.show(self.CARD_B)        # the server may have answered A after all; B opens
        await self.app.submit()
        self.assertEqual(self.answered_ids(), ["card-a"], "the kept yes is still A's: B is not answered")
        self.assertEqual(self.app.buffer.text, "yes")

    async def test_r_l2_an_answer_to_a_box_that_has_gone_stays_in_the_composer(self):
        self.show(self.CARD_A)
        self.type("yes")
        self.conn.answers.append({"text_control": {"kind": "approval", "outcome": "gone",
                                                   "line": "That approval is no longer waiting, so nothing was run."}})
        await self.app.submit()
        self.assertEqual(self.app.buffer.text, "yes", "never silently dropped")
        self.assertIn("no longer waiting", self.app.notice)
        # A message that Kairos sent on as an ordinary one (the turn had ended) is shown as the person's own.
        self.type("thanks")
        self.conn.answers.append({"turn_id": "t2"})
        await self.app.submit()
        self.assertEqual(self.app.buffer.text, "")
        self.assertTrue(self.view.__dict__.get("own_pending"))

    async def test_a_box_that_just_appeared_does_not_bind_a_draft_begun_that_instant(self):
        self.app.set_modal(self.view, self.CARD_A)   # on screen this very moment
        self.type("ok")
        self.view.__dict__["modal_at"] = time.monotonic() - 5
        await self.app.submit()
        self.assertEqual(self.conn.posts, [], "a key pressed as the box appeared is not an answer to it")


    # -- the re-review of 3b959bf4 (text-controls-review.md, "Re-review 2"). Each fails on 3b959bf4. --

    async def test_r2_m1_a_message_recalled_from_history_never_answers_the_box(self):
        self.type("yes")
        self.app.buffer.reset(append_to_history=True)   # sent earlier, so it is in the composer's history
        self.app.buffer.load_history_if_not_yet_loaded()
        for _ in range(5):
            await asyncio.sleep(0)
        self.show(self.CARD_A)
        self.app.buffer.history_backward()              # up: the old "yes" comes back, put there by code
        self.assertEqual(self.app.buffer.text, "yes")
        await self.app.submit()
        self.assertEqual(self.conn.posts, [], "a recalled message is not an answer to the box")
        self.assertEqual(self.app.buffer.text, "yes")
        self.assertIn("A request is waiting", self.app.notice)

    async def test_r2_l1_a_box_in_another_tab_counts_from_when_its_tab_comes_on_screen(self):
        from kairos_cli.model import ReplyItem, SessionView
        other = SessionView({"id": "s2", "title": "Other", "model_endpoint_id": "m1", "permission_mode": "base"})
        other.items = [ReplyItem(turn_id="t9", ts=0.0)]
        self.app.views["s2"], self.app.tabs = other, ["s1", "s2"]
        self.app.active = "s2"                          # the person is in the other tab
        self.app.set_modal(self.view, self.CARD_A)      # tab s1's tool asks, off screen
        self.view.__dict__["modal_at"] = time.monotonic() - 600   # and waits there ten minutes
        self.app.cycle(-1)                              # back to s1: the box is on screen from now
        self.type("ok")                                 # typed at once
        await self.app.submit()
        self.assertEqual(self.conn.posts, [], "a key pressed on switching to the tab is not the box's answer")
        self.assertEqual(self.app.buffer.text, "ok")
        self.view.__dict__["modal_at"] = time.monotonic() - 5   # a few seconds later
        self.type("ok")
        await self.app.submit()
        self.assertEqual(self.answered_ids(), ["card-a"])

    async def test_r2_l2_typing_over_a_held_draft_begins_a_fresh_one(self):
        self.type("continu")
        self.show(self.CARD_A)
        self.app.buffer.text = "continue"
        await self.app.submit()
        self.assertEqual(self.conn.posts, [], "held")
        self.app.buffer.text = "y"                      # all of it replaced in one change, then typed on
        self.app.buffer.text = "ye"
        self.app.buffer.text = "yes"
        await self.app.submit()
        self.assertEqual(self.answered_ids(), ["card-a"], "the hold line's \"type your answer again\" works")

    async def test_r2_l2_an_ordinary_edit_of_a_held_draft_keeps_it_held(self):
        self.type("go")
        self.show(self.CARD_A)
        self.app.buffer.text = "go ahead"
        await self.app.submit()
        self.app.buffer.text = "go ahead now"
        await self.app.submit()
        self.assertEqual(self.conn.posts, [])

    async def test_r2_l3_a_header_command_after_the_turn_ended_is_sent_not_queued(self):
        self.show(self.CARD_A)
        self.type("switch to supervised")
        self.conn.answers.append({"turn_id": "t2", "text_control": {"kind": "permission", "changed": True,
                                                                    "mode": "base", "line": "Permission set to Supervised."}})
        await self.app.submit()
        self.assertEqual(len(self.conn.posts), 1)
        self.assertEqual(self.view.queued, [], "applied, so never queued to go again")
        self.assertEqual(self.app.buffer.text, "")
        self.assertNotIn("A request is waiting", self.app.notice)

    # -- the re-review of 2f654822 (text-controls-review.md, "Re-review 3"). Each fails on 2f654822. --

    async def _sent_earlier(self, word):
        """`word` was sent earlier, so it is in the composer's history, and then a box comes up and settles."""
        self.type(word)
        self.app.buffer.reset(append_to_history=True)
        self.app.buffer.load_history_if_not_yet_loaded()
        for _ in range(5):
            await asyncio.sleep(0)
        self.show(self.CARD_A)

    async def test_r3_l1_a_word_yanked_from_an_earlier_message_never_answers_the_box(self):
        await self._sent_earlier("continue")
        self.app.buffer.yank_last_arg()                 # alt+. (and alt+_): the last word of the last message
        self.assertEqual(self.app.buffer.text, "continue")
        await self.app.submit()
        self.assertEqual(self.conn.posts, [], "a yanked word was not typed under the box")
        self.assertEqual(self.app.buffer.text, "continue")
        self.assertIn("A request is waiting", self.app.notice)

    async def test_r3_l1_yank_nth_arg_never_answers_the_box(self):
        await self._sent_earlier("ok")
        self.app.buffer.yank_nth_arg(0)                 # alt+ctrl+y
        self.assertEqual(self.app.buffer.text, "ok")
        await self.app.submit()
        self.assertEqual(self.conn.posts, [], "a yanked word was not typed under the box")

    async def test_r3_l1_undo_back_to_a_recalled_message_never_answers_the_box(self):
        await self._sent_earlier("yes")
        self.app.buffer.history_backward()              # up: the old "yes", unbound
        self.app.buffer.save_to_undo_stack()
        self.app.buffer.text = ""                       # ctrl+u
        self.app.buffer.undo()                          # ctrl+_: the recalled "yes" comes back
        self.assertEqual(self.app.buffer.text, "yes")
        await self.app.submit()
        self.assertEqual(self.conn.posts, [], "undo brought back words that were never typed under the box")
        self.assertEqual(self.app.buffer.text, "yes")

    async def test_r3_l1_redo_back_to_a_recalled_message_never_answers_the_box(self):
        await self._sent_earlier("yes")
        self.app.buffer.save_to_undo_stack()            # the empty box
        self.app.buffer.history_backward()              # up: the old "yes", unbound
        self.app.buffer.undo()                          # ctrl+_: empty again
        self.assertEqual(self.app.buffer.text, "")
        self.app.buffer.redo()                          # and the recalled "yes" comes back into an empty box
        self.assertEqual(self.app.buffer.text, "yes")
        await self.app.submit()
        self.assertEqual(self.conn.posts, [], "redo brought back words that were never typed under the box")

    async def test_r3_l2_a_box_behind_an_overlay_screen_counts_from_when_the_screen_closes(self):
        self.app.open_screen("help")                    # the person is reading /help
        self.app.set_modal(self.view, self.CARD_A)      # a tool asks behind it
        self.view.__dict__["modal_at"] = time.monotonic() - 60   # and waits there a minute
        self.app.close_screen()                         # esc: the box is on screen from now
        self.type("ok")                                 # typed at once
        await self.app.submit()
        self.assertEqual(self.conn.posts, [], "a key pressed on closing the screen is not the box's answer")
        self.assertEqual(self.app.buffer.text, "ok")
        self.view.__dict__["modal_at"] = time.monotonic() - 5   # a few seconds later
        self.type("ok")
        await self.app.submit()
        self.assertEqual(self.answered_ids(), ["card-a"])

    async def test_r3_typing_around_a_held_draft_keeps_it_held(self):
        self.type("continu")
        self.show(self.CARD_A)
        self.app.buffer.text = "continue"
        self.app.buffer.text = "[continue]"             # one change that wraps the old text keeps it: not typed over
        await self.app.submit()
        self.assertEqual(self.conn.posts, [], "the old draft is still in the box, so it is still held")


class ClientWiring(unittest.TestCase):
    """The page's side of H2, H3, M2 and M3, read from the source. The behaviour itself is proven in the real page
    by ui-smoke --text-controls-only (scripts/text-controls-checks.cjs), at desktop and phone width."""

    @classmethod
    def setUpClass(cls):
        cls.prompt = (ROOT / "static/js/permissionPrompt.js").read_text(encoding="utf-8")
        cls.chat = (ROOT / "static/js/views/chat.js").read_text(encoding="utf-8")
        cls.stream = (ROOT / "static/js/chatStream.js").read_text(encoding="utf-8")

    def test_h3_the_modeless_card_never_focuses_a_button(self):
        modeless = self.prompt.split("else if (modeless) {", 1)[1].split("\n  }\n", 1)[0]
        self.assertNotIn('buttons.querySelector("button")', modeless)
        self.assertIn("(back || dialog).focus(", modeless)

    def test_h2_the_page_names_the_card_it_shows(self):
        self.assertIn("approval_id: approvalId", self.chat)
        self.assertIn("shown.sessionId === activeSessionId && shown.id === waiting.id", self.chat)

    def test_r_h1_the_page_answers_only_the_card_the_draft_began_under(self):
        send = self.chat.split("async function sendMessage", 1)[1].split("\n}\n", 1)[0]
        self.assertIn("draftCard !== cardNow) { toast(HOLD_LINE, 'error'); return; }", send)
        self.assertIn("answerApprovalInWords(activeSessionId, draft, cardNow)", send)
        self.assertIn('input.addEventListener("beforeinput"', self.chat)
        self.assertIn("draftInput(input, event)", self.chat)
        self.assertIn("shownAt", self.prompt)

    def test_r_l1_the_offer_is_never_drawn_from_history_and_expires(self):
        history = self.chat.split("async function openSession", 1)[1].split("\n}\n", 1)[0]   # the whole function
        self.assertIn("{ live: index === lastControl }", history, "history lines are drawn without the offer")
        self.assertIn("{ live: current, offer: current }", self.chat)
        self.assertIn("control.confirm_seconds", self.chat)

    def test_r2_m1_only_a_real_keystroke_begins_a_bound_draft(self):
        block = self.chat.split("// -- draft binding", 1)[1].split("// -- end draft binding --", 1)[0]
        self.assertIn("!!event?.isTrusted && draftBefore !== null", block)
        self.assertIn("else if (!typed) draftCard = null;", block)
        self.assertIn('input.addEventListener("input", event => {', self.chat)
        self.assertIn("draftInput(input, event);", self.chat)

    def test_r2_l1_the_card_clock_restarts_when_the_window_comes_back(self):
        self.assertIn("document.addEventListener('visibilitychange', restartShownClock);", self.prompt)
        self.assertIn("window.addEventListener('focus', event => { if (event.target === window) restartShownClock(); });", self.prompt)

    def test_r2_l3_a_send_that_started_a_turn_is_done(self):
        answer = self.chat.split("async function answerApprovalInWords", 1)[1].split("\n}\n", 1)[0]
        self.assertIn("if (result?.turn_id) return { done: true, line: '' };", answer)

    def test_r2_the_iphone_recipe_says_so(self):
        spec = (ROOT / "specs/phone-api.md").read_text(encoding="utf-8")
        self.assertIn("**The second counts from when the person can see the card** (re-review 2 R2-L1)", spec)
        self.assertIn("`scenePhase == .active`", spec)
        self.assertIn("**Only typed text begins a bound draft** (re-review 2 R2-M1)", spec)
        self.assertIn("**Replacing all of the text begins a fresh draft** (R2-L2)", spec)
        self.assertIn("the header command was applied, and its own line arrives on the live stream (R2-L3)", spec)

    def test_r3_typed_over_needs_none_of_the_old_text_left(self):
        block = self.chat.split("// -- draft binding", 1)[1].split("// -- end draft binding --", 1)[0]
        self.assertIn("(typed && draftReplacesAll && !value.includes(before))", block)

    def test_r3_l3_the_iphone_recipe_has_send_or_hold_as_its_own_step(self):
        spec = (ROOT / "specs/phone-api.md").read_text(encoding="utf-8")
        recipe = spec.split("**The iPhone app's change (kairos-ios, not built here):**", 1)[1].split("\nTests:", 1)[0]
        self.assertIn("\n2. **Send or hold** (re-review R-H1). In `ChatStore.send`, while `run?.request` is an approval", recipe)
        self.assertIn("\n3. Decode the answer with `turn_id` optional", recipe)
        self.assertIn("clears the box or types over it", recipe)
        self.assertNotIn("clears the box and types again", recipe)
        self.assertNotIn("first. Then, in `ChatStore.send`", recipe, "the send rule is no longer glued to R2-L2")
        self.assertIn("none of the old text is left in the box", recipe)

    def test_m2_open_mic_sends_as_voice(self):
        voice = self.chat.split("function sendVoiceTurn", 1)[1].split("\n}\n", 1)[0]
        self.assertIn("{ origin: 'voice' }", voice)
        self.assertIn("...(origin ? { origin } : {})", self.stream)

    def test_m3_a_new_card_hides_the_old_one_without_refusing_it_and_leaving_the_chat_hides_its_card(self):
        show = self.prompt.split("export function showPermissionPrompt", 1)[1]
        self.assertLess(show.index("open.dataset.resolved = 'true'"), show.index("dismissPermissionPrompt();"))
        for where in ("async function openSession", "function startNewChat", "const cleanup"):
            body = self.chat.split(where, 1)[1][:4000]
            self.assertIn("hideChatApproval()", body, where)


if __name__ == "__main__":
    unittest.main(verbosity=2)
