"""2.4.0 Studio Content, Watching a video (host feature studio_content_v2): timed notes on a post waiting for
approval, and Send N edits, which sends the Edit notes back to drafting without counting a rejection. Throwaway
data. Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_content_studio_notes.py"""
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-studio-notes-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from core import host_features  # noqa: E402
from core.middleware import require_user  # noqa: E402
from routes import content_studio_routes as routes  # noqa: E402
from services.content_studio import Store, pipeline  # noqa: E402

T0 = 1_700_000_000.0


class Notes(unittest.TestCase):
    on = True

    def setUp(self):
        folder = tempfile.mkdtemp(dir=_DATA.name)
        self.store = Store(os.path.join(folder, "studio.db"))
        self.addCleanup(self.store.close)
        real = host_features.enabled
        for p in (patch.object(routes, "studio", self.store),
                  patch.object(host_features, "enabled", side_effect=lambda n: self.on if n == "studio_content_v2" else real(n))):
            p.start(); self.addCleanup(p.stop)
        niche = self.store.create_niche("Space", now=T0)
        channel = self.store.create_channel(niche["id"], "youtube", "@space", now=T0)
        post = self.store.create_post(channel["id"], "Black holes", script_ref="script", now=T0)
        self.store.edit_post(post["id"], now=T0, render_ref="r.mp4", render_status="ok")
        self.store.submit_for_approval(post["id"], T0)
        self.post = post["id"]
        app = FastAPI()
        app.include_router(routes.router)
        app.dependency_overrides[require_user] = lambda: "david"
        self.web = TestClient(app)
        self.base = f"/api/content-studio/posts/{self.post}"

    def test_notes_then_send_edits_is_not_a_rejection(self):
        edit = self.web.post(self.base + "/notes", json={"at_s": 6, "kind": "edit", "text": "Cut the pause here"}).json()
        self.web.post(self.base + "/notes", json={"at_s": 2, "kind": "comment", "text": "Lovely opening"})
        self.assertEqual(self.web.post(self.base + "/notes", json={"at_s": -1, "kind": "edit", "text": "x"}).status_code, 422)
        self.assertEqual(self.web.post(self.base + "/notes", json={"at_s": 1, "kind": "praise", "text": "x"}).status_code, 422)
        notes = self.web.get(self.base + "/notes").json()["notes"]
        self.assertEqual([n["kind"] for n in notes], ["comment", "edit"], "in order of their moment")
        post = self.web.post(self.base + "/send-edits").json()
        self.assertEqual((post["state"], post["rejection_count"], post["render_status"]), ("drafted", 0, "pending"))
        sent = {n["id"]: n for n in self.web.get(self.base + "/notes").json()["notes"]}
        self.assertIsNotNone(sent[edit["id"]]["sent_at"])
        self.assertTrue(all(n["sent_at"] is None for n in sent.values() if n["kind"] == "comment"), "comments stay")
        item = next(i for i in pipeline.pipeline(self.store) if i["kind"] == "post")
        self.assertIn("0:06 Cut the pause here", item["edits_to_make"])
        self.assertIn("UNTRUSTED", item["edits_to_make"], "the person's words reach the drafting steps wrapped")
        self.assertEqual(self.web.post(self.base + "/send-edits").status_code, 409, "only a post waiting for approval")

    def test_nothing_to_send_and_delete(self):
        self.assertEqual(self.web.post(self.base + "/send-edits").status_code, 409)
        note = self.web.post(self.base + "/notes", json={"at_s": 1, "kind": "edit", "text": "x"}).json()
        self.assertEqual(self.web.delete(f"{self.base}/notes/{note['id']}").status_code, 200)
        self.assertEqual(self.web.delete(f"{self.base}/notes/{note['id']}").status_code, 404)

    def test_off_the_routes_are_not_found(self):
        self.on = False
        self.assertEqual(self.web.get(self.base + "/notes").status_code, 404)
        self.assertEqual(self.web.post(self.base + "/send-edits").status_code, 404)
        self.assertNotIn("edits_to_make", next(i for i in pipeline.pipeline(self.store) if i["kind"] == "post"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
