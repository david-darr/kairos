"""2.4.0 Bots, third set: a room's work for the person (services/bot_room_review.py, host feature bots_room_review, off):
reassign with candidates, a room's finished work with files waiting for the person (not the delegating bot), pinned
notes, feedback back to the bot, approve releasing only the dependants, each file's revisions and their bytes.
Throwaway data, stand-in file checkpoints, no model.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_bots_room_review.py"""
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-room-review-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from core import bot_assignments, host_features  # noqa: E402
from core.middleware import require_user  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes import bot_peer_routes  # noqa: E402
from services import agent_handoff, bot_peers, bot_room_review, bot_rooms  # noqa: E402
from services.agent_service import agent_service  # noqa: E402
from services.task_service import task_service  # noqa: E402

app = FastAPI()
app.include_router(bot_peer_routes.router)
app.dependency_overrides[require_user] = lambda: "david"
web = TestClient(app)

EVENTS = [{"created": 10, "roots": [{"path": "/w", "changes": [{"path": "cover.png", "after": "b1"}]}]},
          {"created": 20, "roots": [{"path": "/w", "changes": [{"path": "cover.png", "after": "b2"},
                                                               {"path": "notes.bin", "after": "b9"}]}]}]


class Case(unittest.TestCase):
    on = True

    def setUp(self):
        real = host_features.enabled
        folder = tempfile.mkdtemp(dir=_DATA.name)
        for patcher in (patch.dict(agent_service._agents, {}, clear=True), patch.dict(task_service._tasks, {}, clear=True),
                        patch.object(task_service, "_save_tasks", lambda: None),
                        patch.object(bot_assignments, "PATH", os.path.join(folder, "a.sqlite3")),
                        patch.object(host_features, "enabled",
                                     side_effect=lambda n: self.on if n == "bots_room_review" else real(n)),
                        patch.object(bot_peers, "can_reach", lambda bot, target: target.get("name") != "Far"),
                        patch.object(agent_handoff, "_work_thread", lambda *a, **k: "ws-new"),
                        patch.object(bot_room_review, "_events", lambda node: EVENTS if node.get("card_id") else []),
                        patch.object(bot_rooms, "can_speak", lambda *a: True),
                        patch.object(bot_rooms, "thread_or_404", lambda room, thread: {"id": "t1"})):
            patcher.start()
            self.addCleanup(patcher.stop)
        self.posted = []
        p = patch.object(bot_rooms, "add_row", lambda *a, **k: self.posted.append((a, k)) or ({}, True))
        p.start(); self.addCleanup(p.stop)
        self.lead, self.maker, self.other, self.far = (self.bot(n) for n in ("Nora", "Indigo", "Kai", "Far"))
        self.session = session_manager.create_session("Room", owner_user="david")["id"]
        self.addCleanup(lambda: session_manager.delete_session(self.session))

    def bot(self, name):
        bot = agent_service.create(name, role="Team")
        agent_service._agents[bot["id"]]["owner_user"] = "david"
        return agent_service.get(bot["id"])

    def node(self, title="Cover", status="queued", card_status="ready", depends=()):
        card = task_service.create_task(title, "Make it", "card", status="ready", agent_id=self.maker["id"])
        card["status"] = card_status
        card["depends_on"] = list(depends)
        now = time.time()
        aid = os.urandom(8).hex()
        node = dict(id=aid, root_id=getattr(self, "root", aid), parent_id=None, depth=1, origin="room",
                    requester={"kind": "room", "bot_id": self.lead["id"], "session_id": self.session, "run_id": "r1",
                               "room_id": "room1"},
                    assignee_bot_id=self.maker["id"], destination="room_thread", mode="work", reply="resume",
                    brief="Make it", done_when="", reason="", title=title, card_id=card["id"], work_session_id=None,
                    room_lane=True, status=status, outcome=None, level_source="own", executions=0, restarts=0,
                    restart_marker=None, result="", evidence={}, rework=False, question=None, answer=None,
                    batch_key="r1", created_at=now, updated_at=now, fingerprint=aid, reported=False,
                    stale_continuations=0, identical_errors=0, review={"rounds": 0, "state": None, "notes": [],
                                                                       "failures": 0})
        self.root = node["root_id"]
        with bot_assignments._db() as db:
            bot_assignments._put(db, node, "admitted", now)
        card["assignment_id"] = aid
        return node, card


class Reassign(Case):
    def test_candidates_and_a_move_in_place(self):
        node, card = self.node()
        got = {c["name"]: c for c in web.get(f"/api/bot-assignments/{node['id']}/candidates").json()["candidates"]}
        self.assertEqual((got["Kai"]["state"], got["Far"]["state"]), ("available", "restricted"))
        self.assertEqual(got["Nora"]["reason"], "Already in this chain of work")
        self.assertNotIn("Indigo", got, "not the bot that has it now")
        refused = web.post(f"/api/bot-assignments/{node['id']}/reassign", json={"to_bot_id": self.far["id"]})
        self.assertEqual(refused.status_code, 409)
        moved = web.post(f"/api/bot-assignments/{node['id']}/reassign",
                         json={"to_bot_id": self.other["id"], "review_handoff": True}).json()
        self.assertEqual((moved["assignee_bot_id"], moved["review"]["by"], moved["reassigned"][0]["from"]),
                         (self.other["id"], "person", self.maker["id"]))
        self.assertEqual((task_service.get_task(card["id"])["agent_id"], moved["work_session_id"]), (self.other["id"], "ws-new"))

    def test_not_while_it_runs(self):
        node, _ = self.node(status="running", card_status="running")
        answer = web.post(f"/api/bot-assignments/{node['id']}/reassign", json={"to_bot_id": self.other["id"]})
        self.assertEqual(answer.status_code, 409)
        self.assertIn("Stop it first", answer.json()["detail"])


class Review(Case):
    def test_room_files_wait_for_the_person_then_feedback_then_approve_releases_dependants(self):
        node, card = self.node(card_status="review", status="running")
        later, later_card = self.node("Caption", depends=[card["id"]])
        card["comments"].append({"kind": "result", "text": "Cover ready", "at": 1, "by": "bot"})
        agent_handoff._sync_assignment(card)
        waiting = bot_assignments.get(node["id"])
        self.assertEqual((waiting["status"], waiting["review"]["state"]), ("needs_input", "awaiting_person"),
                         "the person reviews it, not the delegating bot")
        meta = self.posted[0][1]["meta"]
        self.assertEqual([(f["name"], f["revision"]) for f in meta["files"]], [("cover.png", 2), ("notes.bin", 1)])
        files = web.get(f"/api/bot-assignments/{node['id']}/files").json()
        self.assertTrue(files["assignment"]["awaiting_person"])
        cover = next(f for f in files["files"] if f["name"] == "cover.png")
        self.assertEqual([r["n"] for r in cover["revisions"]], [1, 2])
        with patch("core.file_checkpoints.read_blob", lambda root, oid, cap: oid.encode()):
            first = web.get(cover["revisions"][0]["url"])
            self.assertEqual((first.content, first.headers["content-type"]), (b"b1", "image/png"))
            self.assertIn("sandbox", first.headers["content-security-policy"])
            self.assertEqual(web.get(f"/api/bot-assignments/{node['id']}/files/1?path=notes.bin").status_code, 415)
        pin = web.post(f"/api/bot-assignments/{node['id']}/review/notes",
                       json={"x": 0.5, "y": 0.2, "text": "Title up a little", "revision": 2, "path": "cover.png"}).json()
        self.assertEqual(pin["n"], 1)
        self.assertEqual(web.post(f"/api/bot-assignments/{node['id']}/review/notes", json={"x": 2, "y": 0, "text": "x"}).status_code, 422)
        back = web.post(f"/api/bot-assignments/{node['id']}/review", json={"verdict": "feedback", "text": "Close"}).json()
        self.assertEqual((back["assignment"]["status"], task_service.get_task(card["id"])["status"]), ("revising", "ready"))
        self.assertIn("Title up a little", task_service.get_task(card["id"])["comments"][-1]["text"])
        self.assertTrue(web.get(f"/api/bot-assignments/{node['id']}/review/notes").json()["notes"][0]["sent"])
        self.assertEqual(web.post(f"/api/bot-assignments/{node['id']}/review", json={"verdict": "approve"}).status_code, 409,
                         "only while it waits for the person")
        task_service.get_task(card["id"])["status"] = "review"
        agent_handoff._sync_assignment(task_service.get_task(card["id"]))
        done = web.post(f"/api/bot-assignments/{node['id']}/review", json={"verdict": "approve"}).json()
        self.assertEqual(done["assignment"]["status"], "completed")
        self.assertEqual(task_service.get_task(card["id"])["status"], "done")
        self.assertEqual([r["assignment_id"] for r in done["released"]], [later["id"]], "only the dependants")
        self.assertEqual(web.get(f"/api/bot-assignments/{later['id']}/files").json()["assignment"]["depends_on"], [node["id"]])

    def test_off_nothing_changes(self):
        self.on = False
        node, card = self.node(card_status="review", status="running")
        self.assertEqual(web.get(f"/api/bot-assignments/{node['id']}/candidates").status_code, 404)
        self.assertFalse(bot_room_review.needs_person(bot_assignments.get(node["id"])))


if __name__ == "__main__":
    unittest.main(verbosity=2)
