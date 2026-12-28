"""2.4.0 Chats §4 (host feature makes_revisions): one revision model for a make (core/chat_makes.py, routes/make_routes.py).

What these prove: update() with a base revision that is still the latest is an ordinary new revision; with a base the
make has moved past, the person's change is kept as a BRANCH of that base (the latest does not move, nothing of the
other writer is overwritten, the branch is never pruned); adopting a branch makes a new revision on top; restoring makes
a NEW revision and leaves every earlier one and its export as it was; an export names the revision, its file name,
its format and its status; without the feature the routes behave as before (a stale edit is a 409).

Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_make_revisions.py
"""
import os
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory  # noqa: E402
_fixture = TestDataDirectory(prefix="jarvis-make-revisions-")
os.environ["JARVIS_DATA_DIR"] = str(Path(_fixture.name))

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from core import chat_makes, settings  # noqa: E402
from core.auth import SINGLE_USER  # noqa: E402
from core.middleware import require_user  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes import make_routes  # noqa: E402
from scripts.feature_isolation import start_off  # noqa: E402

start_off("makes_revisions", "makes_side_card", "makes_evict_hidden")   # each test switches on what it is about

DOC = "# Plan\n\nFirst paragraph.\n\nSecond paragraph.\n"


class Revisions(unittest.TestCase):
    def setUp(self):
        self.sid = session_manager.create_session("revisions", owner_user=SINGLE_USER)["id"]
        self.make, _ = chat_makes.create(self.sid, SINGLE_USER, "document", "Plan", DOC, by="Model")
        self.id = self.make["id"]
        settings.update_settings(host_features={"makes_revisions": True})
        self.addCleanup(settings.update_settings, host_features={})
        app = FastAPI()
        app.include_router(make_routes.router)
        app.dependency_overrides[require_user] = lambda: SINGLE_USER
        self.client = TestClient(app)

    def test_a_base_that_is_the_latest_is_an_ordinary_revision(self):
        result = chat_makes.update(self.id, self.sid, text=DOC + "Third.\n", by="You", base=1)
        self.assertEqual((result["version"], result.get("conflict")), (2, None))
        self.assertEqual(chat_makes.get(self.id)["latest"], 2)

    def test_a_stale_base_keeps_the_edit_as_a_branch(self):
        chat_makes.update(self.id, self.sid, edits=[{"find": "First paragraph.", "replace": "First, by the model."}], by="Model")
        mine = chat_makes.update(self.id, self.sid, edits=[{"find": "Second paragraph.", "replace": "Second, by me."}],
                                 by="You", base=1)
        self.assertTrue(mine["conflict"])
        self.assertEqual((mine["branch"], mine["base"], mine["latest"]), (3, 1, 2))
        data = chat_makes.get(self.id)
        self.assertEqual(data["latest"], 2, "the latest did not move")
        self.assertIn("First, by the model.", chat_makes.content(self.id), "the other writer's work is untouched")
        self.assertNotIn("by me", chat_makes.content(self.id))
        branch = chat_makes.content(self.id, 3)
        self.assertIn("Second, by me.", branch)
        self.assertIn("First paragraph.", branch, "the branch is built on its base, revision 1")
        row = next(v for v in data["versions"] if v["n"] == 3)
        self.assertEqual((row["parent"], row["branch"]), (1, True))

    def test_the_next_revision_never_reuses_a_branch_number(self):
        chat_makes.update(self.id, self.sid, text=DOC + "A.\n", by="Model")
        chat_makes.update(self.id, self.sid, text=DOC + "mine\n", by="You", base=1)           # branch 3
        later = chat_makes.update(self.id, self.sid, text=DOC + "A.\nB.\n", by="Model")
        self.assertEqual(later["version"], 4)
        self.assertIn("mine", chat_makes.content(self.id, 3))

    def test_a_kept_edit_survives_an_older_kairos_that_reuses_its_number(self):
        """2.3.5 knows no branches: it numbers its next version one after the latest and writes over that file."""
        import json
        chat_makes.update(self.id, self.sid, text=DOC + "A.\n", by="Model")
        chat_makes.update(self.id, self.sid, text=DOC + "mine\n", by="You", base=1)           # branch 3
        folder = chat_makes._folder(self.id)
        data = json.loads((folder / "make.json").read_text(encoding="utf-8"))
        (folder / "v" / "3.txt").write_text(DOC + "older Kairos\n", encoding="utf-8")
        data["versions"].append({"n": 3, "at": 1, "by": "Model", "bytes": 5, "name": None, "pinned": False})
        (folder / "make.json").write_text(json.dumps({**data, "latest": 3}), encoding="utf-8")
        data = chat_makes.get(self.id)
        self.assertEqual([v["n"] for v in data["versions"] if v.get("branch")], [4])
        self.assertEqual(sorted(v["n"] for v in data["versions"]), [1, 2, 3, 4])
        self.assertEqual(chat_makes.content(self.id, 4), DOC + "mine\n", "the person's edit is there again")
        self.assertEqual(chat_makes.content(self.id), DOC + "older Kairos\n")
        self.assertEqual(chat_makes.adopt_branch(self.id, self.sid, 4, by="You")["version"], 5)
        self.assertEqual(chat_makes.content(self.id), DOC + "mine\n")

    def test_a_branch_survives_pruning(self):
        chat_makes.update(self.id, self.sid, text=DOC + "A.\n", by="Model")
        chat_makes.update(self.id, self.sid, text=DOC + "mine\n", by="You", base=1)
        for number in range(chat_makes.VERSIONS_KEPT + 5):
            chat_makes.update(self.id, self.sid, text=DOC + f"line {number}\n", by="Model")
        kept = {v["n"] for v in chat_makes.get(self.id)["versions"]}
        self.assertIn(3, kept)
        self.assertEqual(chat_makes.content(self.id, 3), DOC + "mine\n")

    def test_adopting_a_branch_is_a_new_revision_on_top(self):
        chat_makes.update(self.id, self.sid, text=DOC + "A.\n", by="Model")
        chat_makes.update(self.id, self.sid, text=DOC + "mine\n", by="You", base=1)
        adopted = chat_makes.adopt_branch(self.id, self.sid, 3, by="You")
        self.assertEqual(adopted["version"], 4)
        data = chat_makes.get(self.id)
        self.assertEqual(data["latest"], 4)
        self.assertEqual(chat_makes.content(self.id), DOC + "mine\n")
        self.assertEqual(next(v for v in data["versions"] if v["n"] == 4)["restored_from"], 3)
        self.assertNotIn("branch", next(v for v in data["versions"] if v["n"] == 3))
        with self.assertRaises(LookupError):
            chat_makes.adopt_branch(self.id, self.sid, 2, by="You")

    def test_restore_makes_a_new_revision_and_earlier_exports_stay_valid(self):
        chat_makes.update(self.id, self.sid, text=DOC + "A.\n", by="Model")
        name, before = chat_makes.export_html(self.id, 1)
        restored = chat_makes.restore(self.id, self.sid, 1, by="You")
        self.assertEqual(restored["version"], 3)
        self.assertEqual(chat_makes.content(self.id), DOC)
        self.assertEqual(chat_makes.content(self.id, 2), DOC + "A.\n", "nothing earlier changed")
        self.assertEqual(chat_makes.export_html(self.id, 1), (name, before), "an export of r1 is the same file after")
        self.assertEqual(next(v for v in chat_makes.get(self.id)["versions"] if v["n"] == 3)["restored_from"], 1)

    def test_an_export_names_its_revision_format_and_status(self):
        chat_makes.update(self.id, self.sid, text=DOC + "A.\n", by="Model")
        chat_makes.update(self.id, self.sid, text=DOC + "mine\n", by="You", base=1)
        self.assertEqual(chat_makes.export_info(self.id), {"revision": 2, "filename": "Plan-v2.html", "format": "html", "status": "latest"})
        self.assertEqual(chat_makes.export_info(self.id, 1)["status"], "earlier")
        self.assertEqual(chat_makes.export_info(self.id, 3)["status"], "branch")
        with self.assertRaises(LookupError):
            chat_makes.export_info(self.id, 9)

    def test_routes_export_restore_and_adopt(self):
        chat_makes.update(self.id, self.sid, text=DOC + "A.\n", by="Model")
        export = self.client.get(f"/api/makes/{self.id}/export", params={"v": 1})
        self.assertEqual((export.status_code, export.headers["x-make-revision"], export.headers["x-make-export-status"]),
                         (200, "1", "earlier"))
        self.assertIn("Plan-v1.html", export.headers["content-disposition"])
        restored = self.client.post(f"/api/makes/{self.id}/versions/1/restore").json()
        self.assertEqual(restored["version"], 3)
        self.assertEqual(restored["make"]["versions"][-1]["restored_from"], 1)
        chat_makes.update(self.id, self.sid, text=DOC + "mine\n", by="You", base=1)
        adopted = self.client.post(f"/api/makes/{self.id}/branches/4/adopt")
        self.assertEqual(adopted.status_code, 200, adopted.text)
        self.assertEqual(self.client.post(f"/api/makes/{self.id}/branches/2/adopt").status_code, 404)

    def test_off_the_routes_are_as_before(self):
        settings.update_settings(host_features={})
        export = self.client.get(f"/api/makes/{self.id}/export", params={"v": 1})
        self.assertEqual(export.status_code, 200)
        self.assertNotIn("x-make-revision", export.headers)
        self.assertEqual(self.client.post(f"/api/makes/{self.id}/branches/1/adopt").status_code, 404)

    def test_the_features_answer_names_the_side_card_only_when_on(self):
        self.assertNotIn("side_card", self.client.get("/api/makes/features").json())
        settings.update_settings(host_features={"makes_side_card": True})
        self.assertTrue(self.client.get("/api/makes/features").json()["side_card"])
        self.assertNotIn("evict_hidden", self.client.get("/api/makes/features").json())
        settings.update_settings(host_features={"makes_evict_hidden": True})
        self.assertTrue(self.client.get("/api/makes/features").json()["evict_hidden"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
