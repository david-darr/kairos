"""2.4.0 Bots §3: a brief change invalidates only the checks that depend on it, with a receipt
(services/bot_brief_changes.py, host feature brief_invalidation). Real cards in a temp data folder; no model.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_bot_brief_changes.py"""
import os
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory

DATA = TestDataDirectory(prefix="brief-changes-test-")
os.environ["JARVIS_DATA_DIR"] = DATA.name
from services import bot_brief_changes as briefs  # noqa: E402
from services.task_service import task_service  # noqa: E402


def card(name, status="review", depends_on=()):
    c = task_service.create_task(name=name, prompt=name, schedule_kind="card", depends_on=list(depends_on))
    task_service._tasks[c["id"]]["status"] = status
    return c["id"]


class BriefChanges(unittest.TestCase):
    def test_launch_example_date_change_redoes_date_check_and_comparison_keeps_cover(self):
        date = card("Milo: verify date and place")
        cover = card("Pia: prepare the cover", status="done")
        compare = card("Nora: compare cover with date", depends_on=[date, cover])
        briefs.set_brief("job1", {"date": "May 3", "place": "East Hall", "title": "Launch"})
        briefs.declare("job1", date, ["date", "place"])
        briefs.declare("job1", cover, ["title"])
        briefs.declare("job1", compare, ["date"])
        receipt = briefs.change("job1", {"date": "May 10", "place": "East Hall", "title": "Launch"},
                                [date, cover, compare], by="david", reviewed_by="nora", choice="move the date")
        self.assertEqual(receipt["changed"], ["date"])
        self.assertEqual(sorted(receipt["invalidated"]), sorted([date, compare]))
        self.assertEqual([k["card_id"] for k in receipt["kept"]], [cover])
        self.assertEqual(task_service.get_task(cover)["status"], "done")
        self.assertEqual(task_service.get_task(date)["status"], "ready")
        self.assertEqual((receipt["by"], receipt["reviewed_by"], receipt["choice"]), ("david", "nora", "move the date"))
        self.assertEqual(len(briefs.receipts("job1")), 1)

    def test_dependents_follow_an_invalidated_card_and_undeclared_cards_depend_on_everything(self):
        a = card("a")
        b = card("b", depends_on=[a])
        loose = card("loose")
        briefs.set_brief("job2", {"x": 1, "y": 2})
        briefs.declare("job2", a, ["x"])
        briefs.declare("job2", b, ["y"])
        receipt = briefs.change("job2", {"x": 9, "y": 2}, [a, b, loose], by="lead")
        self.assertEqual(sorted(receipt["invalidated"]), sorted([a, b, loose]))

    def test_a_running_card_is_marked_to_redo_and_nothing_changes_when_nothing_changed(self):
        run = card("run", status="running")
        briefs.set_brief("job3", {"x": 1})
        briefs.declare("job3", run, ["x"])
        same = briefs.change("job3", {"x": 1}, [run], by="lead")
        self.assertEqual((same["changed"], same["invalidated"], same["redo_when_finished"]), ([], [], []))
        moved = briefs.change("job3", {"x": 2}, [run], by="lead")
        self.assertEqual(moved["redo_when_finished"], [run])
        self.assertTrue(briefs.must_redo("job3", run))
        self.assertEqual(task_service.get_task(run)["status"], "running")

    def test_no_fact_text_is_stored(self):
        briefs.set_brief("job4", {"secret": "the launch is in Paris"})
        self.assertNotIn("Paris", Path(briefs._path()).read_text(encoding="utf-8"))

    def test_bad_briefs_are_refused(self):
        for bad in ({}, {"": 1}, "text"):
            with self.assertRaises(ValueError):
                briefs.set_brief("job5", bad)
        with self.assertRaises(KeyError):
            briefs.change("nope", {"x": 1}, [], by="x")


class BriefRoutes(unittest.TestCase):
    def test_off_is_404_on_sets_changes_and_reads_receipts_for_the_owner(self):
        from unittest.mock import patch
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from core.middleware import require_user
        from routes import bot_peer_routes as routes
        app = FastAPI()
        app.include_router(routes.router)
        app.dependency_overrides[require_user] = lambda: "david"
        http = TestClient(app)
        c = card("route card")
        node = {"id": "as1", "root_id": "as1", "card_id": c}
        flags = set()
        with patch("core.host_features.enabled", side_effect=lambda n: n in flags), \
                patch.object(routes, "owned_assignment", lambda aid, user: node), \
                patch.object(routes.bot_assignments, "tree", lambda root: [node]):
            self.assertEqual(http.put("/api/bot-assignments/as1/brief", json={"facts": {"x": 1}}).status_code, 404)
            flags.add("brief_invalidation")
            self.assertEqual(http.post("/api/bot-assignments/as1/brief/change", json={"facts": {"x": 2}}).status_code, 409)
            self.assertEqual(http.put("/api/bot-assignments/as1/brief", json={"facts": {"x": 1}}).json()["revision"], 1)
            got = http.post("/api/bot-assignments/as1/brief/change", json={"facts": {"x": 2}, "choice": "new date"}).json()
            self.assertEqual((got["changed"], got["invalidated"], got["by"]), (["x"], [c], "david"))
            self.assertEqual(len(http.get("/api/bot-assignments/as1/brief/receipts").json()["receipts"]), 1)


if __name__ == "__main__":
    unittest.main()
