"""Archiving ordinary chats (core/chat_archive.py, services/chat_archive_batches.py, core/chat_archive_tools.py,
routes/chat_archive_routes.py; host features `chat_archive`, `chat_archive_from_chat`).

- An archived chat leaves the lists only: opening it, search, its schedule and its files work, and nothing expires.
- Families go and come back together; a child restored alone nests again when its parent is back.
- A working chat goes when its whole family is idle, after a restart too; the person's message keeps or brings it back,
  a schedule's run does not.
- One act is one group: Undo restores exactly that.
- The tool only shows a card below Full; at Full it goes ahead through the one gate. Another account never sees a chat.

Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_chat_archive.py
"""
import asyncio
import atexit
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.tab_test_support import TemporaryDirectory

_DATA = TemporaryDirectory(prefix="kairos-chat-archive-", dir=tempfile.gettempdir())
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(_DATA.name) / "vault")
os.environ["AUTH_ENABLED"] = "true"
(Path(_DATA.name) / "vault").mkdir(parents=True, exist_ok=True)

from fastapi.testclient import TestClient  # noqa: E402

import app as kairos  # noqa: E402
from core import accounts, bot_policy, chat_archive, chat_archive_tools, permissions, projects, settings, tool_registry  # noqa: E402
from core import session_manager_store as store  # noqa: E402
from core.auth import auth_manager  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from services import chat_archive_batches as batches, chat_family, chat_live, chat_service  # noqa: E402
from services.task_service import task_service  # noqa: E402
from scripts.test_chat_trash import _let_go  # noqa: E402

atexit.register(_let_go)
APP = {"content-type": "application/json"}


class Base(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        auth_manager._users = {"users": {}}
        auth_manager._sessions = {}
        auth_manager.create_user("rowan", "first-password-1", is_admin=True)
        auth_manager.create_user("bea", "second-password-2")
        cls.rowan, cls.bea = auth_manager.account_id("rowan"), auth_manager.account_id("bea")
        cls.clients = {}
        for name, password in (("rowan", "first-password-1"), ("bea", "second-password-2")):
            client = TestClient(kairos.app)
            assert client.post("/api/auth/login", json={"username": name, "password": password}).status_code == 200
            cls.clients[name] = client

    def setUp(self):
        for account in (self.bea, self.rowan):
            with accounts.as_account(account):
                store.delete_all_sessions()
                settings.update_settings(host_features={"chat_archive": True, "chat_archive_from_chat": True})
        self._scope = accounts.as_account(self.rowan)
        self._scope.__enter__()
        self.addCleanup(self._scope.__exit__, None, None, None)
        self.addCleanup(chat_live._runs.clear)

    def chat(self, title="A chat", owner="rowan", parent=None, root=None, **fields):
        sid = session_manager.create_session(title, owner_user=owner)["id"]
        session_manager.append_message(sid, "user", f"pelican words of {title}")
        session_manager.append_message(sid, "assistant", "An answer.")
        if parent:
            store.set_family(sid, parent, root or parent)
        for key, value in fields.items():
            store.update_document(sid, lambda d, k=key, v=value: d.__setitem__(k, v))
        return sid

    def post(self, path, body=None, who="rowan"):
        return self.clients[who].post(f"/api/chat-archive{path}", json=body or {})

    def get(self, path="", who="rowan"):
        return self.clients[who].get(f"/api/chat-archive{path}", headers=APP)

    def listed(self):
        return {c["id"] for c in self.clients["rowan"].get("/api/sessions").json()}

    def run_in(self, sid, status="processing", **more):
        chat_live._runs[sid] = {"status": status, "startedAt": time.time(), "text": "", "permission": None, **more}


class Archiving(Base):
    def test_archived_leaves_lists_only(self):
        sid, other = self.chat("Header colour"), self.chat("Stays")
        done = self.post("", {"ids": [sid]}).json()
        self.assertEqual([a["id"] for a in done["archived"]], [sid])
        self.assertEqual(self.listed(), {other})
        opened = self.clients["rowan"].get(f"/api/sessions/{sid}")
        self.assertEqual(opened.status_code, 200)
        self.assertTrue(opened.json()["archived_at"])
        hit = next(h for h in store.search_messages("pelican Header") if h["session_id"] == sid)
        self.assertTrue(hit["archived_at"])
        self.assertEqual([i["id"] for i in self.get("?q=pelican").json()["items"]], [sid])
        self.assertEqual(self.get("?q=nothinglikeit").json()["items"], [])
        self.assertEqual(self.get("/counts").json()["total"], 1)
        self.assertEqual(self.post("/restore", {"ids": [sid]}).json()["restored"][0]["title"], "Header colour")
        self.assertEqual(self.listed(), {sid, other})

    def test_a_later_save_keeps_the_mark(self):
        sid = self.chat()
        chat_archive.archive([sid], "rowan")
        session_manager.append_message(sid, "assistant", "A schedule's answer.")
        session_manager.rename_session(sid, "New name")
        self.assertNotIn(sid, self.listed())

    def test_project_count_and_a_deleted_project(self):
        project = projects.create_project("Orbit launch")["id"]
        sid = self.chat("Launch plan")
        session_manager.set_project(sid, project)
        chat_archive.archive([sid], "rowan")
        listing = self.get(f"?project={project}").json()
        self.assertEqual((listing["items"][0]["project"], listing["projects"][0]["count"]), ("Orbit launch", 1))
        self.assertEqual(self.get("/counts").json()["projects"], {project: 1})
        projects.delete_project(project)
        self.assertIsNone(self.post("/restore", {"ids": [sid]}).json()["restored"][0]["project_id"])

    def test_schedule_keeps_running_and_is_said(self):
        sid = self.chat("Stock check")
        task = task_service.create_task("Stock", "Check stock", "daily", run_time="08:00", weekdays=[0, 1, 2, 3, 4],
                                        origin_session_id=sid, owner_user="rowan")
        done = self.post("", {"ids": [sid]}).json()
        self.assertEqual(done["archived"][0]["schedule"], "weekdays at 8:00")
        self.assertTrue(task_service.get_task(task["id"])["enabled"])
        self.assertEqual(self.get().json()["items"][0]["schedule"], "weekdays at 8:00")

    def test_family_goes_and_returns_together(self):
        parent = self.chat("Parent")
        child = self.chat("Child", parent=parent)
        grand = self.chat("Grandchild", parent=child, root=parent)
        done = self.post("", {"ids": [parent]}).json()
        self.assertEqual(done["archived"][0]["with"], 2)
        self.assertEqual(self.listed(), set())
        self.assertEqual([(i["id"], i["with"]) for i in self.get().json()["items"]], [(parent, 2)])
        # One restored alone: listed, its parent link kept, so it nests again when the parent returns.
        self.post("/restore", {"ids": [child]})
        self.assertEqual(self.listed(), {child, grand})
        self.assertEqual(session_manager.get_session(child)["parent_id"], parent)
        self.post("/restore", {"ids": [parent]})
        self.assertEqual(self.listed(), {parent, child, grand})

    def test_undo_restores_exactly_its_group(self):
        a, b, c = self.chat("A"), self.chat("B"), self.chat("C")
        self.post("", {"ids": [c]})
        group = self.post("", {"ids": [a, b]}).json()["group"]
        self.post("/restore", {"ids": [a]})
        self.assertEqual(self.post("/undo", {"id": group}).json()["restored"], [b])
        self.assertEqual(self.listed(), {a, b})

    def test_working_chat_goes_when_the_family_is_idle(self):
        parent = self.chat("Parent")
        child = self.chat("Child", parent=parent)
        self.run_in(child)
        done = self.post("", {"ids": [parent]}).json()
        self.assertEqual((done["archived"], done["waiting"][0]["why"]), ([], "working"))
        self.assertIn(parent, self.listed())
        self.assertEqual(self.get("/counts").json()["waiting"], {parent: "working"})
        chat_live._runs[child]["status"] = "done"
        chat_archive.turn_ended()
        self.assertEqual(self.listed(), set())
        self.assertEqual(sorted(self.post("/undo", {"id": done["group"]}).json()["restored"]), sorted([parent, child]))

    def test_waiting_survives_a_restart_and_can_be_kept(self):
        a, b = self.chat("A"), self.chat("B")
        self.run_in(a), self.run_in(b, permission={"id": "x"})
        waiting = {w["id"]: w["why"] for w in self.post("", {"ids": [a, b]}).json()["waiting"]}
        self.assertEqual(waiting, {a: "working", b: "needs_you"})
        # What an open chat is told, in the shape the iPhone builds 45 to 47 can read: text or null, never true or false.
        shown = lambda sid: self.clients["rowan"].get(f"/api/sessions/{sid}").json()["archive_waiting"]  # noqa: E731
        ordinary = self.chat("Ordinary")
        self.assertEqual([shown(a), shown(ordinary)], ["working", None])
        self.assertTrue(self.post("/keep", {"id": b}).json()["kept"])
        chat_live._runs.clear()                       # Kairos stopped: no turn is running any more
        chat_archive.settle_all_accounts()
        self.assertEqual(self.listed(), {b, ordinary})

    def test_a_report_on_its_way_counts_as_working(self):
        parent = self.chat("Parent")
        with patch.object(chat_family, "pending_reports", lambda: [{"parent_id": parent}]):
            self.assertEqual(chat_archive.working([parent]), "working")

    def test_the_persons_message_restores_and_a_schedule_does_not(self):
        sid = self.chat("Quiet")
        child = self.chat("Child", parent=sid)
        chat_archive.archive([sid], "rowan")
        with patch.object(chat_live, "start", lambda *a, **k: {"turn_id": "t"}):
            r = self.clients["rowan"].post("/api/chat/live", json={"session_id": sid, "message": "hello again"})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(self.listed(), {sid, child})
        # A waiting parent stays when the person writes in the chat below it.
        self.run_in(sid)
        chat_archive.archive([sid], "rowan")
        chat_archive.person_wrote(child)
        self.assertEqual(chat_archive.counts("rowan")["waiting"], {})

    def test_a_chat_written_in_with_an_older_kairos_is_back_at_the_next_start(self):
        """2.3.5 shows archived chats as ordinary ones and never takes the mark off."""
        def older(sid, **extra):
            session_manager.append_message(sid, "user", "written in 2.3.5", extra=extra or None)
        used, quiet, child, kips, answered = (self.chat(t) for t in ("Used", "Quiet", "Child", "Kip's", "Answered"))
        chat_archive.archive([used, quiet, child, kips, answered], "rowan")
        older(used)
        older(child, child_report={"id": "x"})
        older(kips, from_kip={"bot_id": "k"})
        session_manager.append_message(answered, "assistant", "a schedule's reply")
        self.assertEqual(self.listed(), set())
        with store._LOCK:
            store.close()
            store._connect()
        self.assertEqual(self.listed(), {used})

    def test_bots_and_forge_chats_are_refused(self):
        bot, forge = self.chat("Bot chat", agent_id="bot-1"), self.chat("Forge", forge={"x": 1})
        skipped = self.post("", {"ids": [bot, forge]}).json()["skipped"]
        self.assertEqual([s["why"] for s in skipped], ["not_a_chat"] * 2)

    def test_delete_from_the_archive_and_restore_there(self):
        sid = self.chat("Old")
        chat_archive.archive([sid], "rowan")
        self.assertEqual(self.clients["rowan"].delete(f"/api/sessions/{sid}").status_code, 200)
        self.assertEqual(self.get().json()["total"], 0)
        self.clients["rowan"].post("/api/chat-trash/restore", json={"id": sid})
        self.assertEqual(self.get().json()["total"], 1)

    def test_nobody_else_and_no_model(self):
        sid = self.chat("Private")
        self.assertEqual(self.post("", {"ids": [sid]}, who="bea").json()["skipped"][0]["why"], "gone")
        chat_archive.archive([sid], "rowan")
        self.assertEqual(self.get(who="bea").json()["items"], [])
        self.assertEqual(self.post("/restore", {"ids": [sid]}, who="bea").status_code, 404)
        r = self.clients["rowan"].post("/api/chat-archive", json={"ids": [sid]}, headers={"X-JARVIS-Tool-Token": "x"})
        self.assertIn(r.status_code, (401, 403))

    def test_a_message_through_a_channel_restores(self):
        """A chat people write to on Discord, Telegram and the like (2026-12-23: it answered on while hidden)."""
        import asyncio
        from types import SimpleNamespace
        from core.connectors.hub import Hub
        sid = session_manager.get_or_create_channel_session("conn:c1:room", "Room", owner_user="rowan")
        session_manager.append_message(sid, "user", "hello")
        chat_archive.archive([sid], "rowan")
        self.assertNotIn(sid, self.listed())
        adapter = SimpleNamespace(record={"id": "c1", "name": "Room"}, label="Telegram", kind="telegram")
        inbound = SimpleNamespace(conversation="room", attachments=[], replying_to=None)
        async def turn(*_):
            return "ok"
        with patch("services.chat_service.send_message", turn):
            self.assertEqual(asyncio.run(Hub._reply(SimpleNamespace(_stage=lambda i: []), adapter, inbound, "hi", False)), "ok")
        self.assertIn(sid, self.listed())

    def test_switched_off_lists_what_was_archived(self):
        sid = self.chat("Kept")
        chat_archive.archive([sid], "rowan")
        self.assertEqual(self.listed(), set())
        settings.update_settings(host_features={"chat_archive": False})
        self.assertEqual(self.listed(), {sid}, "no page shows archived chats now, so the list does")

    def test_off_means_no_route(self):
        settings.update_settings(host_features={"chat_archive": False})
        self.assertEqual(self.get().status_code, 404)
        self.assertNotIn("archive_chats", {s.name for s in tool_registry.specs("openai", is_admin=True)})


class FromAChat(Base):
    def ctx(self, sid, **more):
        return tool_registry.ToolContext(surface=tool_registry.OPENAI, session_id=sid, is_admin=True, **more)

    def call(self, args, sid, **more):
        return asyncio.run(tool_registry.dispatch("archive_chats", args, self.ctx(sid, **more), tool_registry.OPENAI))

    def card(self, sid):
        return next(m for m in reversed(session_manager.get_session(sid)["messages"]) if m.get("type") == "chat_archive")["chat_archive"]["batch_id"]

    def old(self, *ids, days=90):
        conn = store._connect()
        for sid in ids:
            stamp = time.time() - days * 86400
            store.update_document(sid, lambda d: d.__setitem__("updated_at", stamp))
            conn.execute("UPDATE sessions SET updated_at = ? WHERE id = ?", (stamp, sid))
        conn.commit()

    def test_below_full_only_a_card(self):
        here, a, b, star = self.chat("Here", permission_mode="base"), self.chat("A"), self.chat("B"), self.chat("Star")
        session_manager.set_starred(star, True)
        self.old(here, a, b, star)
        fresh = self.chat("Fresh")
        text = self.call({"quiet_days": 60, "reason": "Not opened since October"}, here)
        self.assertIn("NOTHING is archived yet", text)
        view = self.get(f"/batches/{self.card(here)}").json()
        self.assertEqual({i["id"] for i in view["items"]}, {a, b})
        self.assertEqual((view["state"], view["reason"]), ("preview", "Not opened since October"))
        self.assertEqual(self.listed(), {here, a, b, star, fresh})
        done = self.post(f"/batches/{view['id']}/apply", {"leave": [b]}).json()
        self.assertEqual((done["state"], done["asked"], done["done"]), ("applied", 1, 1))
        self.assertEqual(self.listed(), {here, b, star, fresh})
        self.assertEqual(self.post(f"/batches/{view['id']}/apply").status_code, 409)
        self.assertEqual(self.post(f"/batches/{view['id']}/undo").json()["back"], 1)
        self.assertIn(a, self.listed())

    def test_every_chat_is_checked_again(self):
        here, a, b, c = self.chat("Here", permission_mode="base"), self.chat("Helmet returns"), self.chat("Button wording"), self.chat("Fine")
        self.call({"chats": [a, "Button wording", c], "reason": "Done"}, here)
        batch = self.card(here)
        time.sleep(0.01)
        session_manager.append_message(a, "user", "wait")
        self.clients["rowan"].delete(f"/api/sessions/{b}")
        done = self.post(f"/batches/{batch}/apply").json()
        self.assertEqual((done["done"], done["asked"]), (1, 3))
        self.assertEqual({p["title"]: p["why"] for p in done["problems"]},
                         {"Helmet returns": "you wrote in it just now.", "Button wording": "it was deleted."})
        self.clients["rowan"].delete(f"/api/sessions/{c}")
        undone = self.post(f"/batches/{batch}/undo").json()
        self.assertEqual((undone["back"], undone["missing"][0]["title"]), (0, "Fine"))

    def test_cancel_and_an_old_list(self):
        here, a = self.chat("Here", permission_mode="base"), self.chat("A")
        self.call({"chats": [a], "reason": "x"}, here)
        self.assertEqual(self.post(f"/batches/{self.card(here)}/cancel").json()["state"], "cancelled")
        self.call({"chats": [a], "reason": "x"}, here)
        with patch.object(batches, "OPEN_SECONDS", -1):
            self.assertEqual(self.get(f"/batches/{self.card(here)}").json()["state"], "gone")
            self.assertEqual(self.post(f"/batches/{self.card(here)}/apply").status_code, 409)
        self.assertEqual(self.get(f"/batches/{self.card(here)}", who="bea").status_code, 404)

    def test_more_than_a_card_holds(self):
        here = self.chat("Here", permission_mode="base")
        for n in range(4):
            self.chat(f"C{n}", updated_at=1)
        self.old(*[c for c in self.listed() if c != here])
        with patch.object(batches, "MAX_ITEMS", 3):
            text = self.call({"quiet_days": 10, "reason": "x"}, here)
        self.assertIn("1 more match", text)

    def test_auto_goes_ahead_through_the_gate(self):
        here, a = self.chat("Here", permission_mode="auto"), self.chat("A")
        with patch.object(permissions, "decide", wraps=permissions.decide) as gate:
            text = self.call({"chats": [a], "reason": "x"}, here)
        self.assertEqual(gate.call_args.kwargs["tool"], "archive_chats")
        self.assertIn("has Undo", text)
        view = self.get(f"/batches/{self.card(here)}").json()
        self.assertTrue(view["at_full"] and view["state"] == "applied")
        self.assertNotIn(a, self.listed())

    def test_outside_text_brings_the_card_back(self):
        here, a = self.chat("Here", permission_mode="auto", untrusted_context="email"), self.chat("A")
        self.assertIn("NOTHING is archived yet", self.call({"chats": [a], "reason": "x"}, here))

    def test_kip_at_full_and_below_and_other_bots(self):
        from services import front_desk, kip_full_access
        kip = front_desk.ensure()
        kip = kip["id"] if isinstance(kip, dict) else kip
        here, a, b = self.chat("Kip", agent_id=kip), self.chat("A"), self.chat("B")
        offered = {s.name for s in tool_registry.specs("openai", is_admin=True, agent=True, bot_id=kip)}
        self.assertIn("archive_chats", offered)
        with patch.object(chat_archive_tools, "_at_full", lambda *_: _false()):
            self.assertIn("NOTHING", self.call({"chats": [a], "reason": "x"}, here, agent_id=kip))
        settings.update_settings(host_features={"chat_archive": True, "chat_archive_from_chat": True, "full_autonomy": True})
        self.assertTrue(kip_full_access.enabled())
        text = self.call({"chats": [b], "reason": "x"}, here, agent_id=kip)
        self.assertIn("has Undo", text)
        self.assertEqual(self.get(f"/batches/{self.card(here)}").json()["by"], "Kip")
        from services.agent_service import agent_service
        other = agent_service.create("Pia", "Copywriter")
        there = self.chat("Pia", agent_id=other["id"])
        self.assertTrue(self.call({"chats": [a], "reason": "x"}, there, agent_id=other["id"]).startswith("Not "))
        self.assertIn(a, self.listed())


async def _false():
    return False


if __name__ == "__main__":
    unittest.main(verbosity=1)
