"""The person's own pages for the 2.4.0 field-report items (routes/field_report_routes.py): standing rules, scheduled
emails and connection chips; each 404 while its host feature is off, and each scoped to the signed-in person.

No email is sent and no model is called. Run: python scripts/test_field_report_routes.py
"""
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-field-routes-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi.testclient import TestClient  # noqa: E402

import app as app_module  # noqa: E402
from core import model_endpoints, settings  # noqa: E402
from core.auth import SINGLE_USER  # noqa: E402
from services import email_batches, limit_watch, standing_rules  # noqa: E402
from feature_isolation import one_feature_at_a_time  # noqa: E402

one_feature_at_a_time()

FLAGS = {"standing_rules": True, "email_batches": True, "limit_watch": True}


class Routes(unittest.TestCase):
    def setUp(self):
        for path in (standing_rules._file(), email_batches._file()):
            if os.path.exists(path):
                os.remove(path)
        settings.update_settings(host_features=dict(FLAGS))
        self.auth = patch("core.auth.auth_enabled", return_value=False)
        self.auth.start()
        self.client = TestClient(app_module.app)

    def tearDown(self):
        self.auth.stop()
        settings.update_settings(host_features={})

    def test_off_every_route_is_404(self):
        settings.update_settings(host_features={})
        for method, url in (("get", "/api/field/standing-rules"), ("get", "/api/field/email-batches"),
                            ("get", "/api/field/connection-status")):
            self.assertEqual(getattr(self.client, method)(url).status_code, 404, url)

    def test_features_names_only_what_is_on(self):
        def on():
            return sorted(self.client.get("/api/field/features").json()["on"])
        new = ["bot_model_choice", "chat_app_results", "chat_archive", "chat_archive_from_chat", "chat_bot", "home_scenes", "know_how", "learning_offer", "skill_sharing_by_level"]  # on by default
        self.assertEqual(on(), sorted([*new, "email_batches", "limit_watch", "standing_rules"]))
        settings.update_settings(host_features={})
        self.assertEqual(on(), new)
        settings.update_settings(host_features=dict.fromkeys(new, False))
        self.assertEqual(on(), [])

    def test_every_screen_the_page_asks_about_is_named_when_it_is_on(self):
        """A feature the web app asks this route about and the route does not know stays hidden though it is on (F124)."""
        import re
        from core import host_features
        root = Path(__file__).resolve().parent.parent / "static" / "js"
        asked = {name for path in root.rglob("*.js") if "vendor" not in path.parts
                 for name in re.findall(r"fieldFeatureOn\(['\"](\w+)['\"]", path.read_text(encoding="utf-8"))}
        self.assertLessEqual({"chat_archive", "chat_bot"}, asked)
        for name in sorted(asked | {"chat_archive_from_chat", "bot_model_choice"}):
            with self.subTest(name):
                self.assertIn(name, host_features.FEATURES)
                settings.update_settings(host_features={name: True})
                self.assertIn(name, self.client.get("/api/field/features").json()["on"])

    def test_rules_add_edit_remove_and_undo(self):
        added = self.client.post("/api/field/standing-rules", json={"text": "Use metric units"}).json()
        self.assertEqual((added["kind"], added["source"]), ("rule", "here"))
        standing_rules.add(SINGLE_USER, "The invoice day is the 5th", "correction", source="chat:abc")
        rows = self.client.get("/api/field/standing-rules").json()["rules"]
        self.assertEqual([r["source"] for r in rows], ["here", "chat"])
        self.assertEqual(rows[1]["session_id"], "abc")
        edited = self.client.patch(f"/api/field/standing-rules/{added['id']}", json={"text": "Use metric units only"})
        self.assertEqual(edited.json()["text"], "Use metric units only")
        self.assertEqual(self.client.patch("/api/field/standing-rules/nope", json={"text": "x"}).status_code, 404)
        removed = self.client.delete(f"/api/field/standing-rules/{added['id']}").json()
        self.assertIsNone(removed["owner"])
        self.assertEqual(len(standing_rules.list_for(SINGLE_USER)), 1)
        back = self.client.post("/api/field/standing-rules/restore", json=removed).json()
        self.assertEqual((back["id"], back["text"]), (added["id"], "Use metric units only"))
        self.assertEqual(self.client.post("/api/field/standing-rules", json={"text": ""}).status_code, 422)

    def batch(self, owner=SINGLE_USER, ahead=3600):
        now = time.time()
        planned = {"from": "me@mine.com", "hash": "h", "spacing": 60, "skip_if_replied": False,
                   "messages": [{"to": [f"p{i}@example.com"], "subject": "Hello", "body": "b", "status": "pending",
                                 "send_at": now + ahead + i * 60} for i in range(3)]}
        return email_batches.save(owner, planned, approved_by=owner, agent_id="bot-1")

    def test_batches_list_cancel_one_undo_and_cancel_the_rest(self):
        batch = self.batch()
        self.batch(owner="someone-else")
        listed = self.client.get("/api/field/email-batches").json()["batches"]
        self.assertEqual([b["id"] for b in listed], [batch["id"]], "only the person's own")
        self.assertEqual(listed[0]["agent_id"], "bot-1")
        url = f"/api/field/email-batches/{batch['id']}"
        self.assertEqual(self.client.post(url + "/cancel", json={"recipient": "p0@example.com"}).json()["cancelled"], 1)
        self.assertEqual(self.client.post(url + "/undo-cancel", json={"recipient": "p0@example.com"}).json()["restored"], 1)
        self.assertEqual(self.client.post(url + "/undo-cancel", json={}).status_code, 400)
        self.assertEqual(self.client.post(url + "/cancel", json={}).json()["cancelled"], 3)
        self.assertEqual(self.client.post("/api/field/email-batches/nope/cancel", json={}).status_code, 404)

    def test_a_finished_batch_drops_off_after_a_week(self):
        batch = self.batch(ahead=60)
        email_batches.cancel(SINGLE_USER, batch["id"])
        self.assertEqual(len(email_batches.list_for(SINGLE_USER, now=time.time() + 6 * 86400)), 1)
        self.assertEqual(email_batches.list_for(SINGLE_USER, now=time.time() + 8 * 86400), [])
        self.batch(ahead=60)
        self.assertEqual(len(email_batches.list_for(SINGLE_USER, now=time.time() + 8 * 86400)), 1, "a waiting one stays")

    def test_undo_does_not_bring_back_a_message_whose_time_passed(self):
        batch = self.batch(ahead=-600)
        email_batches.cancel(SINGLE_USER, batch["id"], "p0@example.com")
        self.assertEqual(email_batches.undo_cancel(SINGLE_USER, batch["id"], "p0@example.com")["restored"], 0)

    def test_connection_chips(self):
        endpoints = [{"id": "e1"}, {"id": "e2"}, {"id": "e3"}, {"id": "e4"}]
        windows = [{"endpoint_id": "e2", "blocked": False, "windows": [{"used_percent": 92.4, "resets_at": 1000}]},
                   {"endpoint_id": "e3", "blocked": True, "resets_at": 2000, "windows": []},
                   {"endpoint_id": "e4", "blocked": False, "windows": [{"used_percent": 40}]}]
        with patch.object(model_endpoints, "list_endpoints", lambda: endpoints), \
                patch.object(limit_watch, "windows", lambda: windows), \
                patch.object(limit_watch, "sign_in_problem", lambda e: "its sign-in has run out" if e == "e1" else None):
            chips = {c["endpoint_id"]: c for c in self.client.get("/api/field/connection-status").json()["connections"]}
        self.assertEqual(chips["e1"]["state"], "signed_out")
        self.assertEqual((chips["e2"]["state"], chips["e2"]["used_percent"], chips["e2"]["resets_at"]), ("near", 92, 1000))
        self.assertEqual(chips["e3"]["state"], "blocked")
        self.assertEqual(chips["e4"], {"endpoint_id": "e4", "state": "working"})


if __name__ == "__main__":
    unittest.main()
