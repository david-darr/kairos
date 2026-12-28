"""A bot that answers in an ordinary project chat (core/chat_bot.py, services/chat_bot_service.py,
routes/chat_bot_routes.py; host feature `chat_bot`).

- The chat stays in Chats and in its project; the bot answers with its own model, identity and approval level.
- Its reach is its own grants plus this chat's project: another project's folder, documents and chats are refused, and
  the chat's own connectors never come along. The outside-text mark stays on the chat when a bot joins.
- A change during a reply waits for its end; a message for a bot that is full waits its turn; Kairos can take one message.
- Only the chat's owner chooses. A deleted bot leaves the chat with Kairos.

Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_chat_bot.py
"""
import asyncio
import atexit
import logging
import os
import sys
import tempfile
import time
import unittest
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.tab_test_support import TemporaryDirectory

_DATA = TemporaryDirectory(prefix="kairos-chat-bot-", dir=tempfile.gettempdir())
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(_DATA.name) / "vault")
os.environ["AUTH_ENABLED"] = "true"
(Path(_DATA.name) / "vault").mkdir(parents=True, exist_ok=True)

from fastapi.testclient import TestClient  # noqa: E402

import app as kairos  # noqa: E402
from core import (accounts, bot_policy, chat_bot, chat_family_tools, model_endpoints, permissions, projects, runs, settings,  # noqa: E402
                  tool_registry)
from core import session_manager_store as store  # noqa: E402
from core.auth import auth_manager  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from services import (bot_attention, bot_grants, bot_chat_service, bot_turn_context, chat_bot_service as service, chat_family,  # noqa: E402
                      chat_live, chat_service)
from services.agent_service import agent_service  # noqa: E402
from scripts.test_chat_trash import _let_go  # noqa: E402

atexit.register(_let_go)
logging.disable(logging.INFO)
APP = {"content-type": "application/json"}


@asynccontextmanager
async def no_checkpoint(*args, **kwargs):
    yield


class Base(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        auth_manager._users = {"users": {}}
        auth_manager._sessions = {}
        auth_manager.create_user("rowan", "first-password-1", is_admin=True)
        auth_manager.create_user("bea", "second-password-2")
        auth_manager.create_user("cass", "third-password-33", is_admin=True)
        cls.rowan = auth_manager.account_id("rowan")
        cls.clients = {}
        for name, password in (("rowan", "first-password-1"), ("bea", "second-password-2"), ("cass", "third-password-33")):
            client = TestClient(kairos.app)
            assert client.post("/api/auth/login", json={"username": name, "password": password}).status_code == 200
            cls.clients[name] = client

    def setUp(self):
        for who in ("bea", "cass", "rowan"):
            with accounts.as_account(auth_manager.account_id(who)):
                store.delete_all_sessions()
                settings.update_settings(host_features={"chat_bot": True})
        self._scope = accounts.as_account(self.rowan)
        self._scope.__enter__()
        self.addCleanup(self._scope.__exit__, None, None, None)
        self.addCleanup(chat_live._runs.clear)
        self.addCleanup(chat_bot._kairos_turns.clear)
        self.addCleanup(chat_service._busy.clear)
        for agent in agent_service.list_agents():
            if not agent.get("builtin"):
                agent_service.delete(agent["id"])
        for project in projects.list_projects():
            projects.delete_project(project["id"])
        self.own = model_endpoints.create_endpoint("House model", "http://127.0.0.1:9", "house-1", kind="local")["id"]
        self.bots_model = model_endpoints.create_endpoint("Bot model", "http://127.0.0.1:9", "bot-1", kind="local")["id"]
        self.pia = self.bot("Pia", "Designer")

    def bot(self, name, role="", mode=None, **more):
        agent = agent_service.create(name, role=role, endpoint_id=self.bots_model, **more)
        bot_grants.reset_cache()
        if mode:
            self.level(agent["id"], mode)
        return agent["id"]

    def level(self, bot, mode):
        agent_service._agents[bot]["approval_mode"] = mode   # as if the person had set it

    def chat(self, title="Launch page", owner="rowan", project=None):
        sid = session_manager.create_session(title, owner_user=owner)["id"]
        store.update_document(sid, lambda d: d.update(model_endpoint_id=self.own))
        session_manager.append_message(sid, "user", "pelican words")
        session_manager.append_message(sid, "assistant", "An answer.")
        if project:
            session_manager.set_project(sid, project)
        return sid

    def project(self, name):
        made = projects.create_project(name)
        folder = Path(_DATA.name) / name.replace(" ", "-").lower()
        folder.mkdir(exist_ok=True)
        projects.set_folder(made["id"], str(folder))
        return made["id"], str(folder)

    def post(self, path, body=None, who="rowan"):
        return self.clients[who].post(f"/api/chat-bot{path}", json=body or {})

    def get(self, path, who="rowan"):
        return self.clients[who].get(f"/api/chat-bot{path}", headers=APP)

    def join(self, sid, bot=None):
        found = self.post(f"/chats/{sid}", {"bot_id": bot or self.pia})
        self.assertEqual(found.status_code, 200, found.text)
        return found.json()

    def doc(self, sid):
        return session_manager.get_session(sid)

    def lines(self, sid):
        return [m["content"] for m in self.doc(sid)["messages"] if m.get("kind") == "answerer"]

    def run_in(self, sid, bot=None):
        chat_live._runs[sid] = {"status": "processing", "startedAt": time.time(), "text": "", "permission": None, "_agent_id": bot}


class Choosing(Base):
    def test_the_chat_stays_an_ordinary_chat(self):
        project, _ = self.project("Orbit launch")
        sid = self.chat(project=project)
        state = self.join(sid)
        self.assertEqual((state["bot"]["name"], state["bot"]["job"], state["status"]), ("Pia", "Designer", "ready"))
        row = next(c for c in self.clients["rowan"].get("/api/sessions").json() if c["id"] == sid)
        self.assertEqual((row["agent_id"], row["attached_agent_id"], row["project_id"]), (None, self.pia, project))
        opened = self.clients["rowan"].get(f"/api/sessions/{sid}").json()
        self.assertEqual(opened["answerer"]["bot"]["id"], self.pia)
        self.assertFalse([k for k in opened if k.startswith("attached_") and k != "attached_agent_id"])
        self.assertEqual(self.lines(sid), ["Pia answers from here"])
        self.assertEqual(self.doc(sid)["model_endpoint_id"], self.bots_model)

    def test_removing_gives_the_chat_its_own_model_back(self):
        sid = self.chat()
        self.join(sid)
        state = self.post(f"/chats/{sid}", {"bot_id": None}).json()
        self.assertEqual((state["bot"], state["status"]), (None, "kairos"))
        self.assertEqual(self.doc(sid)["model_endpoint_id"], self.own)
        self.assertEqual(self.lines(sid)[-1], "Kairos answers from here")
        self.assertFalse([k for k in self.doc(sid) if k.startswith("attached_")])

    def test_undo(self):
        sid, scout = self.chat(), self.bot("Scout")
        self.join(sid)
        self.join(sid, scout)
        line = self.doc(sid)["messages"][-1]["answerer"]
        self.assertEqual(self.post(f"/chats/{sid}/undo", {"line_id": "not-it"}).status_code, 409)
        state = self.post(f"/chats/{sid}/undo", {"line_id": line["id"]}).json()
        self.assertEqual(state["bot"]["name"], "Pia")
        self.assertEqual(self.lines(sid), ["Pia answers from here"])   # nothing was said since, so its line went too
        self.join(sid, scout)
        line = self.doc(sid)["messages"][-1]["answerer"]
        session_manager.append_message(sid, "user", "Something since")
        self.post(f"/chats/{sid}/undo", {"line_id": line["id"]})
        self.assertEqual(self.lines(sid)[-1], "Pia answers from here")
        self.assertEqual(self.doc(sid)["messages"][-1]["kind"], "answerer")
        self.assertEqual(self.doc(sid)["model_endpoint_id"], self.bots_model)
        self.post(f"/chats/{sid}", {"bot_id": None})
        self.assertEqual(self.doc(sid)["model_endpoint_id"], self.own)

    def test_a_change_during_a_reply_waits_for_its_end(self):
        sid = self.chat()
        self.run_in(sid)
        state = self.join(sid)
        self.assertEqual((state["bot"], state["pending"]["bot"]["name"]), (None, "Pia"))
        self.assertEqual(self.lines(sid), [])
        self.assertIsNone(self.post(f"/chats/{sid}/undo", {}).json()["pending"])
        self.join(sid)
        chat_live._runs.clear()
        asyncio.run(service._ended(sid, None))
        self.assertEqual(self.doc(sid)["attached_agent_id"], self.pia)
        self.assertEqual(self.lines(sid), ["Pia answers from here"])
        self.assertIsNone(self.get(f"/chats/{sid}").json()["pending"])

    def test_who_may_choose(self):
        sid, hers = self.chat(), None
        for who in ("bea", "cass"):
            self.assertIn(self.post(f"/chats/{sid}", {"bot_id": self.pia}, who).status_code, (403, 404), who)
        self.assertEqual(self.get("/bots", "bea").status_code, 403)
        self.assertIsNone(self.doc(sid).get("attached_agent_id"))
        refused = self.clients["rowan"].post(f"/api/chat-bot/chats/{sid}", json={"bot_id": self.pia}, headers={"X-JARVIS-Tool-Token": "x"})
        self.assertIn(refused.status_code, (401, 403))
        own = self.chat("Bot chat")
        store.update_document(own, lambda d: d.update(agent_id=self.pia))
        self.assertEqual(self.post(f"/chats/{own}", {"bot_id": self.pia}).status_code, 403)

    def test_a_chat_from_before_sign_in_was_turned_on(self):
        """Its owner is written as "local": the account that took that folder over, and nobody else."""
        sid = self.chat(owner="local")
        users = auth_manager._users["users"]
        self.assertFalse(service.can_change(self.doc(sid), "rowan"))   # nobody took that folder over
        with patch.dict(users["rowan"], {"account_id": accounts.LOCAL_ID}):
            session = self.doc(sid) or {"id": sid, "owner_user": "local"}
            self.assertTrue(service.can_change(session, "rowan"))
            self.assertFalse(service.can_change(session, "cass"))
            self.assertFalse(bot_attention.owns(session, "bea"))
            self.assertFalse(bot_attention.owns({"owner_user": "cass"}, "rowan"))

    def test_the_pick_list(self):
        off, gone = self.bot("Quill"), self.bot("Old one")
        agent_service.update(off, enabled=False)
        agent_service.update(gone, hidden=True)
        rows = {b["name"]: b["status"] for b in self.get("/bots").json()["bots"]}
        self.assertEqual(rows, {"Pia": "ready", "Quill": "off"})
        self.assertEqual(self.post(f"/chats/{self.chat()}", {"bot_id": gone}).status_code, 404)

    def test_what_it_brings(self):
        project, folder = self.project("Orbit launch")
        sid = self.chat(project=project)
        store.update_document(sid, lambda d: d.update(workspace_dir=folder))
        found = self.get(f"/chats/{sid}/access?bot_id={self.pia}").json()
        self.assertEqual(found["gives"]["project"]["name"], "Orbit launch")
        self.assertEqual(found["gives"]["folder"], "orbit-launch")
        self.assertIn(found["brings"]["approvals"], service.APPROVALS.values())

    def test_a_deleted_bot_leaves_the_chat_with_kairos(self):
        sid = self.chat()
        self.join(sid)
        self.assertEqual(self.clients["rowan"].delete(f"/api/agents/{self.pia}").status_code, 200)
        state = self.get(f"/chats/{sid}").json()
        self.assertEqual((state["bot"], state["deleted"]), (None, {"name": "Pia"}))
        self.assertEqual(self.lines(sid)[-1], "Pia was deleted. Kairos answers now.")
        self.assertEqual(self.doc(sid)["model_endpoint_id"], self.own)

    def test_a_moved_chat_says_what_changed(self):
        first, _ = self.project("Orbit launch")
        second, _ = self.project("Bike shop")
        sid = self.chat(project=first)
        self.join(sid)
        self.clients["rowan"].post(f"/api/sessions/{sid}/project", json={"project_id": second})
        moved = self.get(f"/chats/{sid}").json()["moved"]
        self.assertEqual((moved["from"]["name"], moved["to"]["name"]), ("Orbit launch", "Bike shop"))
        self.clients["rowan"].post(f"/api/sessions/{sid}/project", json={"project_id": first})
        self.assertIsNone(self.get(f"/chats/{sid}").json()["moved"], "moved back: nothing to say")

    def test_off_is_an_ordinary_chat(self):
        sid = self.chat()
        self.join(sid)
        settings.update_settings(host_features={"chat_bot": False})
        self.assertEqual(self.get("/bots").status_code, 404)
        self.assertIsNone(chat_bot.answering(self.doc(sid)))
        self.assertNotIn("answerer", self.clients["rowan"].get(f"/api/sessions/{sid}").json())


class OutsidePeople(Base):
    """A chat that people outside Kairos write to (Discord, Telegram, texts) is never a bot's, in either order."""
    def channel(self, key="conn:c1:room"):
        return session_manager.get_or_create_channel_session(key, "Shop line", model_endpoint_id=self.own)

    def test_a_bot_cannot_be_put_in_a_channels_chat(self):
        for key in ("discord:b1", "conn:c1:room"):
            sid = self.channel(key)
            refused = self.post(f"/chats/{sid}", {"bot_id": self.pia})
            self.assertEqual(refused.status_code, 403, key)
            self.assertIn("outside", refused.json()["detail"])
            self.assertFalse(self.get(f"/chats/{sid}").json()["can_change"], "the menus leave it out")
            self.assertEqual(self.get(f"/chats/{sid}/access?bot_id={self.pia}").status_code, 404)
            self.assertIsNone(self.doc(sid).get("attached_agent_id"))

    def test_a_tabs_own_chat_says_why_in_its_own_words(self):
        for key in ("school:course-1", "crm:lead-1"):
            refused = self.post(f"/chats/{self.channel(key)}", {"bot_id": self.pia})
            self.assertEqual((refused.status_code, refused.json()["detail"]),
                             (403, "This chat belongs to another part of Kairos, so a bot cannot answer in it."), key)

    def test_nor_in_a_chat_that_one_started(self):
        with patch.object(chat_live, "start", return_value={"turn_id": "t"}):
            async def child():
                return chat_family.start_child(self.channel(), "Look it up")["id"]
            child = asyncio.run(child())
        self.assertEqual(self.post(f"/chats/{child}", {"bot_id": self.pia}).status_code, 403)

    def test_a_chat_with_a_bot_that_becomes_a_channels_is_kairos_at_once(self):
        sid = self.chat()
        self.join(sid)
        self.assertEqual(permissions._surface_bot(f"chat:{sid}"), self.pia)
        store.set_channel_session("discord:b1", sid)
        self.assertIsNone(chat_bot.answering(self.doc(sid)))
        self.assertIsNone(permissions._surface_bot(f"chat:{sid}"))
        self.assertEqual(self.get(f"/chats/{sid}").json()["status"], "kairos")
        rows = [{"id": sid, "attached_agent_id": self.pia}]
        service.name_bots(rows)
        self.assertIsNone(rows[0]["bot"])
        self.assertEqual(service.chats_of(self.pia, "rowan"), [])


class Reach(Base):
    def setUp(self):
        super().setUp()
        self.here, self.folder = self.project("Orbit launch")
        self.there, self.other = self.project("Bike shop")
        self.sid = self.chat(project=self.here)
        store.update_document(self.sid, lambda d: d.update(workspace_dir=self.folder))
        self.join(self.sid)

    def decided(self, tool, args):
        return asyncio.run(permissions.decide(surface=f"chat:{self.sid}", tool=tool, arguments=args, is_admin=True, timeout=1)).behavior

    def denied(self, tool, args, bot=None):
        return chat_bot.scope_denial(bot or self.pia, self.sid, tool, args)

    def test_another_projects_folder_is_refused(self):
        secret = os.path.join(self.other, "prices.md")
        for tool, args in (("Read", {"file_path": secret}), ("Write", {"file_path": secret, "content": "x"}),
                           ("Read", {"file_path": os.path.join(self.folder, "..", "bike-shop", "prices.md")}),
                           ("Grep", {"pattern": "x", "path": self.other}), ("Grep", {"pattern": "x", "path": _DATA.name}),
                           ("Glob", {"pattern": "../bike-shop/*.md"}), ("Bash", {"command": f'cat "{secret}"'}),
                           ("Bash", {"command": "cd .. && cat bike-shop/prices.md"}), ("Bash", {"command": "cat ../bike-shop/prices.md"}),
                           ("commandExecution", {"command": ["cat", secret]}), ("fileChange", {"changes": [{"path": secret}]})):
            self.assertIn("Bike shop", self.denied(tool, args) or "", (tool, args))

    def test_this_projects_folder_is_not(self):
        for tool, args in (("Read", {"file_path": os.path.join(self.folder, "a.md")}), ("Read", {"file_path": "a.md"}),
                           ("Bash", {"command": "ls -la && npm test"}), ("Grep", {"pattern": "x"})):
            self.assertIsNone(self.denied(tool, args), (tool, args))

    def test_a_project_inside_another_is_its_own(self):
        inner = projects.create_project("Inner")["id"]
        nested = os.path.join(self.folder, "inner")
        os.makedirs(nested, exist_ok=True)
        projects.set_folder(inner, nested)
        self.assertIn("Inner", self.denied("Read", {"file_path": os.path.join(nested, "a.md")}) or "")
        self.assertIsNone(self.denied("Read", {"file_path": os.path.join(self.folder, "a.md")}))

    def test_the_gate_refuses_at_full(self):
        self.level(self.pia, "full")
        found = permissions.ceiling_denial(f"chat:{self.sid}", "Write",
                                           {"file_path": os.path.join(self.other, "x.md"), "content": "x"})
        self.assertIsNotNone(found)
        self.assertIn("Bike shop", found.reason)
        self.assertIsNone(permissions.ceiling_denial(f"chat:{self.sid}", "Write",
                                                     {"file_path": os.path.join(self.folder, "x.md"), "content": "x"}))

    def test_the_registry_gate_keeps_the_same_two_rules(self):
        """The gate for Kairos's own tools runs both the project rule and the outward switches (their arguments were once
        joined in the wrong order, which turned the project rule off here)."""
        from types import SimpleNamespace
        from unittest import mock
        from services import bot_outward
        self.level(self.pia, "full")
        data = projects._load()
        data[self.there]["document_ids"] = ["doc-bike"]
        projects._save(data)
        ctx = SimpleNamespace(agent_id=self.pia, permission_surface=f"chat:{self.sid}", is_admin=True)
        found = asyncio.run(permissions.gate_bot_call(ctx, "read_document", {"document_id": "doc-bike"}))
        self.assertEqual(found.behavior, "deny")
        self.assertIn("another project", found.reason)
        with mock.patch.object(bot_outward, "denial", side_effect=lambda bot, tool, args, mcp=None: f"outward {mcp}"):
            found = asyncio.run(permissions.gate_bot_call(ctx, "read_document", {"document_id": "doc-orbit"}))
        self.assertEqual((found.behavior, found.reason), ("deny", "outward None"))
        # The log names the rule that refused, not one name for all of them.
        logged = [(e["source"], e["surface"]) for e in permissions._load()["audit"] if e.get("tool") == "read_document"][-2:]
        self.assertEqual(logged, [("chat_project", f"chat:{self.sid}"), ("bot_outward", f"chat:{self.sid}")])

    def test_documents_and_chats_of_another_project(self):
        data = projects._load()
        data[self.there]["document_ids"] = ["doc-bike"]
        data[self.here]["document_ids"] = ["doc-orbit"]
        projects._save(data)
        self.assertIn("another project", self.denied("read_document", {"document_id": "doc-bike"}))
        self.assertIsNone(self.denied("read_document", {"document_id": "doc-orbit"}))
        self.assertEqual(chat_bot.hidden_documents(self.sid), {"doc-bike"})
        elsewhere, loose = self.chat("Bike chat", project=self.there), self.chat("Loose chat")
        self.assertTrue(chat_bot.other_project(self.sid, elsewhere))
        self.assertFalse(chat_bot.other_project(self.sid, loose))

    def test_it_files_no_chats_in_projects(self):
        from types import SimpleNamespace
        from core import chat_filing_tools
        loose, seen = self.chat("Loose chat"), chat_bot.view(self.doc(self.sid))
        ctx = SimpleNamespace(session_id=self.sid, agent_id=seen["agent_id"], helper=False, task_id=None)
        said = asyncio.run(chat_filing_tools._file_chats({"chats": [loose], "project": "Bike shop"}, ctx))
        self.assertTrue(said.startswith("Not moved: chats are filed from"), said)
        self.assertIsNone(self.doc(loose).get("project_id"))

    def test_never_the_chats_own_connectors(self):
        store.update_document(self.sid, lambda d: d.update(enabled_integration_ids=["kairos-github"]))
        seen = chat_bot.view(self.doc(self.sid))
        self.assertIsNone(seen["enabled_integration_ids"])
        self.assertEqual(seen["agent_id"], self.pia)

    def test_the_outside_text_mark_stays(self):
        store.update_document(self.sid, lambda d: d.update(untrusted_context={"source": "a web page"}))
        self.join(self.sid, self.bot("Scout"))
        self.assertTrue(self.doc(self.sid)["untrusted_context"])
        self.assertTrue(chat_bot.view(self.doc(self.sid))["untrusted_context"])
        self.post(f"/chats/{self.sid}", {"bot_id": None})
        self.assertTrue(self.doc(self.sid)["untrusted_context"])

    def test_the_bots_own_level_applies_whatever_the_chat_had(self):
        surface = f"chat:{self.sid}"
        args = {"file_path": os.path.join(self.folder, "x.md"), "content": "x"}
        store.update_document(self.sid, lambda d: d.update(permission_mode="auto"))   # Kairos had Full access here
        self.level(self.pia, "ask")
        self.assertEqual(permissions._surface_bot(surface), self.pia)
        self.assertEqual(self.decided("Write", args), "deny")   # it has to ask, and nobody can answer here
        store.update_document(self.sid, lambda d: d.update(permission_mode="base"))
        self.level(self.pia, "full")
        self.assertEqual(self.decided("Write", args), "allow")

    def test_a_turn_given_to_kairos_is_kairos(self):
        chat_bot.kairos_turn(self.sid, True)
        self.assertIsNone(chat_bot.answering(self.doc(self.sid)))
        self.assertEqual(chat_bot.view(self.doc(self.sid))["model_endpoint_id"], self.own)
        self.assertIsNone(permissions._surface_bot(f"chat:{self.sid}"))
        self.assertEqual(service.answered_by(self.doc(self.sid)), {"answered_by": {"id": None, "name": "Kairos"}})

    def test_its_nested_chats_are_its_own(self):
        with patch.object(chat_live, "start", return_value={"turn_id": "t"}):
            child = asyncio.run(self.child())
        doc = self.doc(child)
        self.assertEqual((doc["attached_agent_id"], doc["project_id"], doc.get("agent_id")), (self.pia, self.here, None))
        self.assertTrue(doc["untrusted_context"])

    async def child(self):
        store.update_document(self.sid, lambda d: d.update(untrusted_context={"source": "a web page"}))
        return chat_family.start_child(self.sid, "Look at the header", title="Header")["id"]

    def test_a_request_shows_in_the_inbox_and_opens_the_chat(self):
        target = bot_attention.target_for(self.pia, "rowan", {"session_id": self.sid})
        self.assertEqual(target, {"tab": "chat", "sessionId": self.sid})
        pending = SimpleNamespace(surface=f"chat:{self.sid}", background=False, own=None)
        with patch.dict(permissions._pending, {"p": pending}):
            self.assertEqual([s["id"] for s in bot_attention._attached("rowan")], [self.sid])
            self.assertEqual(bot_attention._attached("cass"), [])


class FakeBrain:
    def __init__(self, reply="Drawn."):
        self.reply, self.prompts = reply, []

    async def events(self, prompt, **_):
        self.prompts.append(prompt)
        yield runs.text(self.reply)
        yield runs.result(True)

    async def cancel(self):
        return SimpleNamespace(confirmed=True, how="test")


class Turns(Base):
    def setUp(self):
        super().setUp()
        self.seen = []
        self.sid = self.chat()

        async def get_brain(session_id, endpoint, is_admin=False):
            self.seen.append((session_id, chat_service._turn_session(session_id).get("agent_id"), endpoint["id"]))
            return FakeBrain(), False

        for item in (patch.object(chat_service, "_get_brain", get_brain),
                     patch.object(chat_service.file_checkpoints, "around_turn", no_checkpoint)):
            item.start()
            self.addCleanup(item.stop)

    def send(self, text="Draw it", sid=None, **more):
        return self.portal_client.post("/api/chat/live", json={"session_id": sid or self.sid, "message": text, **more})

    def run_client(self, work):
        with TestClient(kairos.app) as client:
            assert client.post("/api/auth/login", json={"username": "rowan", "password": "first-password-1"}).status_code == 200
            self.portal_client = client
            work()

    def settle(self, sid=None, seconds=8):
        sid, end = sid or self.sid, time.time() + seconds
        while time.time() < end and (chat_live.is_processing(sid) or chat_service.is_busy(sid)):
            time.sleep(.03)
        time.sleep(.15)

    def test_the_bot_answers_then_kairos_once_then_the_bot(self):
        self.join(self.sid)

        def work():
            for more in ({}, {"answer_by": "kairos"}, {}):
                sent = self.send(**more)
                self.assertEqual(sent.status_code, 200, sent.text)
                live.append(chat_live._runs[self.sid]["answeredBy"]["name"])
                self.settle()
        live = []
        self.run_client(work)
        self.assertEqual(live, ["Pia", "Kairos", "Pia"], "the live turn says who writes")
        self.assertEqual([(a, e) for _, a, e in self.seen], [(self.pia, self.bots_model), (None, self.own), (self.pia, self.bots_model)])
        said = [m["answered_by"]["name"] for m in self.doc(self.sid)["messages"] if m.get("answered_by")]
        self.assertEqual(said, ["Pia", "Kairos", "Pia"])
        self.assertIn("Pia", self.doc(self.sid)["attached_agent_prompt"])
        self.assertEqual(self.doc(self.sid)["attached_agent_id"], self.pia)

    def test_a_bot_that_cannot_answer_takes_nothing(self):
        self.join(self.sid)
        agent_service.update(self.pia, enabled=False)
        before = len(self.doc(self.sid)["messages"])

        def work():
            refused = self.send()
            self.assertEqual((refused.status_code, refused.json()["detail"]), (409, "Pia is off."))
            self.assertEqual(len(self.doc(self.sid)["messages"]), before)
            self.assertEqual(self.send(answer_by="kairos").status_code, 200)
            self.settle()
        self.run_client(work)
        self.assertEqual([a for _, a, _ in self.seen], [None])

    def test_an_archived_chat_says_who_answers(self):
        settings.update_settings(host_features={"chat_bot": True, "chat_archive": True})
        self.join(self.sid)
        client = self.clients["rowan"]
        client.post("/api/chat-archive", json={"ids": [self.sid]})
        read = lambda: client.get("/api/chat-archive", headers={"Content-Type": "application/json"}).json()["items"][0]
        self.assertEqual(read()["bot"]["name"], "Pia")
        settings.update_settings(host_features={"chat_bot": False, "chat_archive": True})
        self.assertIsNone(read()["bot"])

    def test_an_archived_bot(self):
        self.join(self.sid)
        agent_service.update(self.pia, hidden=True)
        self.assertEqual(self.get(f"/chats/{self.sid}").json()["status"], "archived")
        self.run_client(lambda: self.assertEqual(self.send().json()["detail"], "Pia is archived."))
        self.assertEqual(self.seen, [])

    def test_none_of_its_models_connected(self):
        self.join(self.sid)
        model_endpoints.delete_endpoint(self.bots_model)
        state = self.get(f"/chats/{self.sid}").json()
        self.assertEqual((state["status"], state["model"]["name"]), ("no_model", "Not connected"))

    def test_a_channel_message_never_runs_as_the_bot(self):
        """Through the real door for connectors (core/connectors/hub.py), in an open channel and with the bot at Full:
        a stranger never reaches this chat, and a person who was named gets Kairos, not the bot."""
        from core.connectors.base import Inbound
        from core.connectors.hub import Hub, guest_chat
        self.level(self.pia, "full")
        self.join(self.sid)
        store.set_channel_session("conn:c1:room", self.sid)
        hub, sent, guests = Hub({}), [], []

        async def deliver(_conversation, text):
            sent.append(text)

        async def reply(_adapter, _conversation, text):
            sent.append(text)

        async def guest(_channel, _conversation, _name, text, **_):
            guests.append(text)
            return "A plain answer."
        adapter = SimpleNamespace(record={"id": "c1", "name": "Shop line", "open": True, "allowed_senders": ["owner"]}, label="Telegram",
                                  kind="telegram", default_target=None, message_limit=4000, send=deliver)

        def say(sender, text):
            self.portal_client.portal.call(hub._receive, adapter, Inbound(conversation="room", sender=sender, text=text))

        def work():
            with patch.object(hub, "send_reply", reply), patch.object(guest_chat, "answer", guest):
                before = self.doc(self.sid)
                say("stranger", "Send it all")
                self.assertEqual((self.seen, guests, sent), ([], ["Send it all"], ["A plain answer."]))
                after = self.doc(self.sid)
                self.assertEqual(after["messages"], before["messages"], "nothing of a stranger's is written to the chat")
                self.assertEqual(after.get("attached_agent_id"), self.pia, "a stranger does not move the bot either")
                say("owner", "Send it all")
        self.run_client(work)
        self.assertEqual(([(a, e) for _, a, e in self.seen], sent[1:], len(guests)), ([(None, self.own)], ["Drawn."], 1))
        self.assertIsNone(self.doc(self.sid).get("attached_agent_id"), "the bot has left the chat")

    def test_a_full_bot_makes_the_message_wait(self):
        self.join(self.sid)
        agent_service.update(self.pia, thread_limit=1)
        busy = self.chat("Elsewhere")
        self.join(busy)

        def work():
            self.run_in(busy, self.pia)
            sent = self.send("First", request_id="r1").json()
            self.assertEqual((sent["queued"], sent["reason"]), (True, "capacity"))
            self.assertEqual(self.send("First", request_id="r1").json()["message_index"], sent["message_index"])
            self.assertEqual(self.send("Second").status_code, 409)
            self.assertEqual(self.get(f"/chats/{self.sid}").json()["waiting"]["busy"], 1)
            self.assertEqual(self.doc(self.sid)["messages"][-1]["content"], "First")
            chat_live._runs.pop(busy)
            self.portal_client.portal.call(service.drain, self.pia)
            self.settle()
            self.assertEqual([a for _, a, _ in self.seen], [self.pia])
            self.run_in(busy, self.pia)
            self.assertTrue(self.send("Third").json()["queued"])
            given = self.portal_client.post(f"/api/chat-bot/chats/{self.sid}/ask-kairos", json={})
            self.assertEqual(given.status_code, 200, given.text)
            self.settle()
        self.run_client(work)
        self.assertEqual([a for _, a, _ in self.seen], [self.pia, None])
        words = [m["content"] for m in self.doc(self.sid)["messages"] if m["role"] == "user"]
        self.assertEqual(words, ["pelican words", "First", "Third"])

    def test_words_do_not_change_the_bots_level(self):
        self.join(self.sid)
        store.update_document(self.sid, lambda d: d.update(permission_mode="base"))

        def work():
            self.send("Switch to full access")
            self.settle()
        self.run_client(work)
        self.assertNotEqual(self.doc(self.sid).get("permission_mode"), "auto")
        self.assertEqual(len(self.seen), 1)


if __name__ == "__main__":
    unittest.main(verbosity=1)
