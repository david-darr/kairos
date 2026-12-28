"""Studio render builder, R3: plan_approval_hash is on by default. An old client that names no plan gets a 409 that
still reads as plain text and carries the current hash and `refresh_plan`, never a silent decision; a matching hash
passes; a stale hash is refused and the last valid record stays. No render, no network."""
import os
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.test_data_support import TestDataDirectory
fixture = TestDataDirectory(prefix="studio-plan-hash-")
os.environ["JARVIS_DATA_DIR"] = fixture.name

from fastapi import FastAPI
from fastapi.testclient import TestClient
from core import host_features, settings, video_plan, video_store
from core.middleware import require_user
from routes import video_routes
from scripts.test_video import make_long


class PlanHash(unittest.TestCase):
    def setUp(self):
        app = FastAPI()
        app.include_router(video_routes.router)
        app.dependency_overrides[require_user] = lambda: "alice"
        self.http = TestClient(app)
        self.addCleanup(lambda: settings.update_settings(host_features={}))
        self.p = make_long()
        self.id = self.p["id"]

    def url(self, tail):
        return f"/api/videos/{self.id}/plan/{tail}"

    def current(self):
        return self.http.get(f"/api/videos/{self.id}/plan").json()["current_hash"]

    def test_it_is_on_by_default(self):
        self.assertTrue(host_features.FEATURES["plan_approval_hash"])
        self.assertTrue(host_features.enabled("plan_approval_hash"))

    def test_an_old_client_with_no_hash_is_told_to_refresh_and_nothing_is_decided(self):
        for tail, body in (("approve", None), ("approve", {}), ("reject", {"reason": "no"}), ("reject", {})):
            got = self.http.post(self.url(tail), **({"json": body} if body is not None else {}))
            self.assertEqual(got.status_code, 409, (tail, body))
            data = got.json()
            self.assertIsInstance(data["detail"], str, "an older client shows `detail` as text, never [object Object]")
            self.assertIn("Read the current shot plan", data["detail"])
            self.assertEqual((data["action"], data["current_hash"]), ("refresh_plan", self.current()))
        self.assertEqual(video_plan.state(video_store.get(self.id))["status"], "none", "no silent decision")
        self.assertEqual(video_plan.record(self.id), {})

    def test_a_matching_hash_passes_and_a_retry_of_the_landed_decision_is_harmless(self):
        seen = self.current()
        first = self.http.post(self.url("approve"), json={"expected_hash": seen})
        self.assertEqual((first.status_code, first.json()["status"], first.json()["hash"]), (200, "approved", seen))
        again = self.http.post(self.url("approve"), json={"expected_hash": seen})
        self.assertEqual((again.status_code, again.json()["status"]), (200, "approved"))

    def test_a_stale_hash_is_refused_with_the_current_one_and_the_last_valid_record_stays(self):
        seen = self.current()
        self.assertEqual(self.http.post(self.url("approve"), json={"expected_hash": seen}).status_code, 200)
        kept = video_plan.record(self.id)
        changed = video_store.get(self.id)
        changed["beats"][0]["say"] = "A line the person never read."
        video_store.save(self.id, changed)
        fresh = self.current()
        self.assertNotEqual(seen, fresh)
        for tail in ("approve", "reject"):
            refused = self.http.post(self.url(tail), json={"expected_hash": seen})
            self.assertEqual(refused.status_code, 409)
            self.assertEqual((refused.json()["action"], refused.json()["current_hash"]), ("refresh_plan", fresh))
            self.assertIsInstance(refused.json()["detail"], str)
        after = video_plan.record(self.id)
        self.assertEqual(after, kept, "the last valid approval record was not deleted or changed")
        self.assertEqual(after["status"], "approved")
        self.assertEqual(video_plan.state(video_store.get(self.id))["status"], "changed", "an approval of the old plan covers nothing new")
        self.assertEqual(self.http.post(self.url("approve"), json={"expected_hash": fresh}).status_code, 200)

    def test_switched_off_an_older_install_still_decides_as_before(self):
        settings.update_settings(host_features={"plan_approval_hash": False})
        self.assertEqual(self.http.post(self.url("approve")).json()["status"], "approved")

    def test_a_video_with_no_chapters_has_no_hash_to_offer(self):
        from scripts.test_video import make
        short = make()
        got = self.http.post(f"/api/videos/{short['id']}/plan/approve")
        self.assertEqual(got.status_code, 409)
        self.assertIsNone(got.json()["current_hash"])


if __name__ == "__main__":
    unittest.main()
