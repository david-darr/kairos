"""2.4.0 Bots home briefing backend (services/bots_briefing.py, host feature bots_briefing, off): Later on a needs-you
row, Stop all of the person's own bots only, a working bot's progress, a review's picture from its run, and a team's
proposed fact as an inbox row with Save fact and Dismiss. Throwaway data, stand-in sources.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_bots_briefing.py"""
import contextvars
import json
import os
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-bots-briefing-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from core import bot_attention_store as store, host_features  # noqa: E402
from core.middleware import require_admin, require_user  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes import agent_routes, bot_attention_routes  # noqa: E402
from services import bot_departments, bot_team_memory, bots_briefing  # noqa: E402
from services.agent_service import agent_service  # noqa: E402
from services.task_service import task_service  # noqa: E402

CURRENT = {"user": "david"}
app = FastAPI()
app.include_router(bot_attention_routes.router)
app.include_router(agent_routes.router)
app.dependency_overrides[require_admin] = lambda: CURRENT["user"]
app.dependency_overrides[require_user] = lambda: CURRENT["user"]
web = TestClient(app)
BASE = "/api/bot-attention"


class Case(unittest.TestCase):
    on = True

    def setUp(self):
        CURRENT["user"] = "david"
        real = host_features.enabled
        for patcher in (patch.dict(agent_service._agents, {}, clear=True), patch.object(agent_service, "_inbox", []),
                        patch.dict(task_service._tasks, {}, clear=True),
                        patch("core.auth.auth_manager.is_admin", return_value=True),
                        patch.object(host_features, "enabled",
                                     side_effect=lambda n: self.on if n == "bots_briefing" else real(n))):
            patcher.start()
            self.addCleanup(patcher.stop)
        with store.database() as db:
            for table in ("receipts", "notifications", "inbox_state", "observations", "inbox_later", "inbox_outcomes"):
                db.execute(f"DELETE FROM {table}")
        self.bot = agent_service.create("Scout", role="Watches postings")
        self.bot["owner_user"] = "david"
        self.session = session_manager.create_session("Main", owner_user="david")["id"]
        session_manager.set_agent(self.session, self.bot["id"], "frozen")
        session_manager.set_thread(self.session, main=True)
        self.addCleanup(lambda: session_manager.get_session(self.session) and session_manager.delete_session(self.session))

    def question(self):
        item = agent_service.add_item(self.bot["id"], "question", "Which slot?", "Pick one")
        item["session_id"] = self.session
        return "item:" + item["id"]

    def inbox(self):
        return web.get(f"{BASE}/inbox").json()

    def row(self, ident):
        return next((r for r in self.inbox()["rows"] if r["id"] == ident), None)


class Later(Case):
    def test_a_later_row_leaves_needs_you_and_comes_back_unread(self):
        ident = self.question()
        web.post(f"{BASE}/inbox/{ident}/read")
        until = time.time() + 3600
        self.assertEqual(web.post(f"{BASE}/inbox/{ident}/later", json={"until": until}).status_code, 200)
        data = self.inbox()
        self.assertEqual((self.row(ident)["bucket"], data["counts"]["later"], data["counts"]["needs-you"]), ("later", 1, 0))
        rows = data["rows"]
        bots_briefing.apply_later("david", rows, now=until + 1)
        back = self.row(ident)
        self.assertEqual((back["bucket"], back["read"]), ("needs-you", False), "back, unread")
        self.assertEqual(web.post(f"{BASE}/inbox/{ident}/later", json={"until": time.time() + 30 * 86400}).status_code, 422)
        self.assertEqual(web.post(f"{BASE}/inbox/nope/later", json={"until": until}).status_code, 404)


class StopAll(Case):
    def test_stops_only_this_persons_bots(self):
        other = agent_service.create("Theirs")
        other["owner_user"] = "someone"
        stopped = []
        with patch("services.chat_live.running_threads", lambda aid: ["s-" + aid]), \
                patch("services.chat_live.stop", lambda sid, reason="person": stopped.append(sid) or True):
            result = web.post(f"{BASE}/stop-all").json()
        self.assertEqual((result["turns"], stopped), (1, ["s-" + self.bot["id"]]))


    def test_a_stop_is_written_down_once_the_file_is_free(self):
        """Another program holds the file at that moment: the stop is tried again, as from every other button."""
        from core import store_writer, task_scheduler
        card = task_service.create_task("Watch", "Look.", "card", status="ready", agent_id=self.bot["id"])
        task_service._tasks[card["id"]].update(status="running", active_run_id="run-1")
        work = Mock(done=Mock(return_value=False), get_context=contextvars.copy_context)
        free, replace = threading.Event(), store_writer._replace

        def held(tmp, path, *args, **kwargs):
            if path == task_service._file and not free.is_set():
                raise PermissionError(13, "Permission denied", path)
            return replace(tmp, path, *args, **kwargs)
        self.addCleanup(task_scheduler._stopped.discard, card["id"])
        with patch.dict(task_scheduler._running, {card["id"]: work}), patch.object(store_writer, "_replace", held), \
                patch.object(store_writer, "RETRY_SECONDS", 0.1), TestClient(app) as web:
            self.assertEqual(web.post(f"{BASE}/stop-all").json()["runs"], 1)
            time.sleep(0.4)
            free.set()
            for _ in range(100):
                with open(task_service._file, encoding="utf-8") as kept:
                    asked = (json.load(kept).get(card["id"]) or {}).get("stop_asked")
                if asked:
                    break
                time.sleep(0.05)
        self.assertEqual((asked or {}).get("run"), "run-1")


class Progress(Case):
    def test_progress_counts_the_steps_handed_on(self):
        card = {"id": "c1", "name": "Launch film", "agent_id": self.bot["id"], "schedule_kind": "card",
                "status": "running", "assignment_id": "a1", "created_at": time.time(), "owner_user": "david"}
        task_service._tasks["c1"] = card
        nodes = [{"id": "a1", "root_id": "a1", "parent_id": None, "status": "running"},
                 {"id": "a2", "root_id": "a1", "parent_id": "a1", "status": "completed"},
                 {"id": "a3", "root_id": "a1", "parent_id": "a1", "status": "completed"},
                 {"id": "a4", "root_id": "a1", "parent_id": "a1", "status": "running"}]
        with patch("core.bot_assignments.get", lambda aid: next(n for n in nodes if n["id"] == aid)), \
                patch("core.bot_assignments.tree", lambda root=None, **k: nodes):
            self.assertEqual(bots_briefing.progress(card), {"title": "Launch film", "done": 2, "total": 3})
            mine = next(a for a in web.get("/api/agents").json() if a["id"] == self.bot["id"])
        self.assertEqual(mine["progress"]["total"], 3)
        self.assertIsNone(bots_briefing.progress({"id": "c2"}))


class Picture(Case):
    def test_a_review_shows_the_image_its_run_made_to_its_owner_only(self):
        card = {"id": "c9", "name": "Cover", "agent_id": self.bot["id"], "schedule_kind": "card", "status": "review",
                "created_at": time.time(), "updated_at": time.time(), "comments": [], "owner_user": "david"}
        task_service._tasks["c9"] = card
        events = [{"created": time.time(), "roots": [{"path": "C:/work", "changes": [
            {"path": "notes.md", "after": "a" * 40}, {"path": "cover.png", "after": "b" * 40}]}]}]
        with patch("core.file_checkpoints.list_events", lambda limit=20, source=None: events), \
                patch.object(task_service, "list_runs", lambda cid: [{"started_at": 0}]), \
                patch("core.file_checkpoints.read_blob", lambda root, oid, cap=0: b"\x89PNG..."):
            row = self.row("review:c9")
            self.assertEqual(row["picture"], {"url": f"{BASE}/inbox/review:c9/picture", "alt": "cover.png"})
            got = web.get(f"{BASE}/inbox/review:c9/picture")
            self.assertEqual((got.status_code, got.headers["content-type"]), (200, "image/png"))
            CURRENT["user"] = "someone"
            self.assertEqual(web.get(f"{BASE}/inbox/review:c9/picture").status_code, 404)


class Memory(Case):
    def test_a_proposed_fact_is_a_row_saved_or_dismissed_once(self):
        team = bot_departments.create("Launch", [self.bot["id"]], "david")
        entry = bot_team_memory.propose(team["id"], {"kind": "decision", "name": "Keep the ring clear",
                                                     "detail": "Keep the ring clear in every cover"},
                                        self.bot["id"], user="david")
        ident = f"memory:{team['id']}:{entry['id']}"
        row = self.row(ident)
        self.assertEqual((row["kind"], row["actions"], row["sender"]["members"]), ("memory", ["save", "dismiss"],
                                                                                  [self.bot["id"]]))
        saved = web.post(f"{BASE}/inbox/{ident}/respond", json={"action": "save", "expected_revision": row["revision"]})
        self.assertEqual(saved.json()["result"], "saved")
        self.assertIsNone(self.row(ident), "an accepted fact is no longer a proposal")
        listed = bot_team_memory.listing(team["id"], "david")["entries"]
        self.assertEqual(listed[0]["status"], "accepted")


class Outcome(Case):
    def test_a_done_line_says_what_happened(self):
        ident = self.question()
        row = self.row(ident)
        self.assertIsNone(row["outcome_label"], "open rows have none")
        with patch.object(agent_service, "answer_item", lambda i, c, t="": agent_service.resolve(i, "dismissed") or "closed"):
            done = web.post(f"{BASE}/inbox/{ident}/respond", json={"action": "close", "expected_revision": row["revision"]})
        self.assertEqual(done.status_code, 200, done.text)
        self.assertEqual((self.row(ident)["bucket"], self.row(ident)["outcome_label"]), ("done", "Dismissed"))
        other = self.question()
        agent_service.resolve(other.split(":", 1)[1], "answered", "Tuesday")
        self.assertEqual(self.row(other)["outcome_label"], "Answered", "read from the source when not recorded")


class Off(Case):
    on = False

    def test_off_nothing_changes(self):
        ident = self.question()
        self.assertEqual(web.post(f"{BASE}/inbox/{ident}/later", json={"until": time.time() + 60}).status_code, 404)
        self.assertEqual(web.post(f"{BASE}/stop-all").status_code, 404)
        data = self.inbox()
        self.assertNotIn("later", data["counts"])
        self.assertNotIn("picture", self.row(ident))
        self.assertNotIn("outcome_label", self.row(ident))
        self.assertNotIn("progress", web.get("/api/agents").json()[0])


if __name__ == "__main__":
    unittest.main(verbosity=2)
