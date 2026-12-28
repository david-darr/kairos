"""Studio render builder: the delivery read's status label (core/video_delivery.status_label, host feature
studio_delivery_status): Ready to preview, Master checked, Review incomplete, Posting blocked. A missing reviewer is a
limitation, never a pass; sound is never reported as heard. No render, no network."""
import os
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.test_data_support import TestDataDirectory
fixture = TestDataDirectory(prefix="studio-delivery-status-")
os.environ["JARVIS_DATA_DIR"] = fixture.name

from fastapi import FastAPI
from fastapi.testclient import TestClient
from core import settings, video_delivery as vd, video_lookfix, video_store
from core.middleware import require_user
from routes import video_routes
from scripts.feature_isolation import start_off
start_off("studio_delivery_status")  # on for everyone; each test here switches on what it checks


def make():
    return video_store.create(title="Status", look="sport", bpm=120, fps=30, aspects=["16:9"],
                              beats=[{"id": "a", "kind": "title", "bars": 1, "text": "Hi"}, {"id": "b", "kind": "end", "bars": 1, "text": "Bye"}],
                              music={"mood": "calm", "volume": .5}, owner="alice", chat_key_="chat-alice")


def render(video_id, name, kind, fail=False):
    folder = video_store._folder(video_id) / "renders"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / name
    path.write_bytes(b"not a real video")
    checks = [{"key": "decode", "label": "It decodes", "ok": not fail, "message": "It does not decode." if fail else "It decodes."}]
    vd._finish(path, kind, checks, {"seconds": 4.0}, {})
    return path


class Labels(unittest.TestCase):
    def setUp(self):
        self.p = make()
        self.id = self.p["id"]

    def label(self, path):
        return vd.status_label(vd.load(path), self.id, path)

    def test_a_clean_workprint_is_ready_to_preview(self):
        self.assertEqual(self.label(render(self.id, "16-9-w1.mp4", "workprint")), {"label": "Ready to preview", "reasons": []})

    def test_a_clean_master_is_master_checked(self):
        self.assertEqual(self.label(render(self.id, "16-9.mp4", "master"))["label"], "Master checked")

    def test_a_master_with_a_failed_check_is_posting_blocked_and_says_why(self):
        got = self.label(render(self.id, "16-9.mp4", "master", fail=True))
        self.assertEqual((got["label"], got["reasons"]), ("Posting blocked", ["It does not decode."]))

    def test_a_master_changed_since_its_report_is_posting_blocked(self):
        path = render(self.id, "16-9.mp4", "master")
        report = vd.load(path)
        vd.write_json_atomic(str(vd.report_path(path)), {**report, "checked_at": report["checked_at"] - 100})
        self.assertEqual(self.label(path)["label"], "Posting blocked")

    def test_a_draft_that_failed_a_check_is_review_incomplete(self):
        self.assertEqual(self.label(render(self.id, "16-9-w1.mp4", "workprint", fail=True))["label"], "Review incomplete")

    def test_a_missing_reviewer_is_a_limitation_not_a_pass(self):
        path = render(self.id, "16-9-w2.mp4", "workprint")
        video_lookfix._store(self.id, {"id": "l1", "video_id": self.id, "status": "done", "vision": False, "final_workprint": path.name,
                                       "passes": [{"n": 1, "looked": False}]})
        got = self.label(path)
        self.assertEqual(got["label"], "Review incomplete")
        self.assertIn("No model that can look at pictures", got["reasons"][0])

    def test_pictures_left_out_or_a_failed_look_are_named(self):
        path = render(self.id, "16-9-w3.mp4", "workprint")
        video_lookfix._store(self.id, {"id": "l2", "video_id": self.id, "status": "done", "vision": True, "final_workprint": path.name,
                                       "passes": [{"n": 1, "looked": True, "skipped": ["Contact sheets after 240.0 s were not looked at (a look reads 8 at most)."]},
                                                  {"n": 2, "error": "timeout"}]})
        got = self.label(path)
        self.assertEqual(got["label"], "Review incomplete")
        self.assertEqual(len(got["reasons"]), 2)

    def test_a_finished_look_with_a_reviewer_leaves_the_label_alone(self):
        path = render(self.id, "16-9-w4.mp4", "workprint")
        video_lookfix._store(self.id, {"id": "l3", "video_id": self.id, "status": "done", "vision": True, "final_workprint": path.name,
                                       "passes": [{"n": 1, "looked": True, "skipped": []}]})
        self.assertEqual(self.label(path)["label"], "Ready to preview")

    def test_a_run_that_ended_on_another_file_does_not_limit_this_one(self):
        path = render(self.id, "16-9-w5.mp4", "workprint")
        video_lookfix._store(self.id, {"id": "l4", "video_id": self.id, "status": "done", "vision": False, "final_workprint": "other.mp4", "passes": []})
        self.assertEqual(self.label(path)["label"], "Ready to preview")


class Route(unittest.TestCase):
    def tearDown(self):
        settings.update_settings(host_features={})

    def test_the_delivery_read_carries_the_label_only_with_the_feature_on(self):
        app = FastAPI()
        app.include_router(video_routes.router)
        app.dependency_overrides[require_user] = lambda: "alice"
        http = TestClient(app)
        p = make()
        render(p["id"], "16-9-v1.mp4", "master")
        url = f"/api/videos/{p['id']}/renders/16-9-v1.mp4/delivery"
        off = http.get(url)
        self.assertEqual(off.status_code, 200)
        self.assertNotIn("status_label", off.json())
        settings.update_settings(host_features={"studio_delivery_status": True})
        on = http.get(url).json()
        self.assertEqual((on["status_label"], on["status_reasons"]), ("Master checked", []))
        self.assertIn("not_checked", on, "sound is still reported as not heard")
        self.assertIn(on["status_label"], vd.STATUS_LABELS)


if __name__ == "__main__":
    unittest.main()
