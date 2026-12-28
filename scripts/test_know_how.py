"""Shared know-how: the store, its routes, caps, scrubbing, isolation, forgetting (specs/know-how.md). Offline.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_know_how.py
"""
import importlib
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
_DATA = tempfile.TemporaryDirectory(prefix="know-how-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ.pop("AUTH_ENABLED", None)

from core import host_features
from core.auth import SINGLE_USER
from services import know_how
from feature_isolation import start_off  # noqa: E402

start_off(*"know_how know_how_lookup know_how_profile know_how_calls know_how_learner "
           "learning_offer skill_sharing_by_level side_jobs_any_model".split())   # each is switched on where it is tested

CARD = {"title": "Send the weekly report", "when_to_use": "When asked to send the weekly status report to the team",
        "steps": ["Open the report folder", "Fill in the totals", "Email it to the team list"],
        "tools": ["read_file", "send_email"], "gotchas": ["Totals are in the second sheet"]}


def flags(**on):
    return patch.object(host_features, "_overrides", return_value={"know_how": True, **on})


class StoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        know_how.DB_FILE = os.path.join(self.tmp.name, "cards.sqlite")

    def tearDown(self):
        know_how.DB_FILE = None
        self.tmp.cleanup()

    def test_add_get_list_and_search(self):
        card = know_how.add("ann", CARD, source={"kind": "chat", "ref": "c1"})
        self.assertEqual(card["status"], "active")
        self.assertEqual(know_how.get("ann", card["id"])["steps"][0], "Open the report folder")
        hits = know_how.search("ann", "please send the weekly status report to the team")
        self.assertEqual([c["id"] for c, _ in hits], [card["id"]])

    def test_unrelated_request_finds_nothing(self):
        know_how.add("ann", CARD)
        self.assertEqual(know_how.search("ann", "what is the capital of France"), [])
        self.assertEqual(know_how.search("ann", "weekly"), [])  # one word is never enough

    def test_a_card_about_another_file_is_not_offered(self):
        """Live test, 2026-12-21: a request about newsletter.py was shown the card for prices.py."""
        prices = know_how.add("ann", {"title": "Update the shop price list for a given week", "when_to_use": "The weekly price list, in this folder with python",
                                      "steps": ["python prices.py freeze", "python prices.py run --week <week> --channel till-and-web"]})
        ask = "Please {} for week 12. The tool for it is {} in this folder; run it with python."
        self.assertEqual(know_how.search("ann", ask.format("publish the newsletter", "newsletter.py")), [])
        self.assertEqual([c["id"] for c, _ in know_how.search("ann", ask.format("update the price list", "Prices.py"))], [prices["id"]])
        self.assertEqual([c["id"] for c, _ in know_how.search("ann", "update the shop price list for this week")], [prices["id"]])

    def test_other_owner_never_sees_it(self):
        card = know_how.add("ann", CARD)
        self.assertEqual(know_how.search("bob", "send the weekly status report to the team"), [])
        self.assertEqual(know_how.list_cards("bob"), [])
        with self.assertRaises(know_how.NotFound):
            know_how.get("bob", card["id"])
        with self.assertRaises(know_how.NotFound):
            know_how.forget("bob", card["id"])
        self.assertEqual(len(know_how.list_cards("ann")), 1)

    def test_near_duplicate_merges(self):
        first = know_how.add("ann", CARD)
        again = know_how.add("ann", {**CARD, "title": "Send weekly report", "steps": ["Do it faster"], "gotchas": ["Check the date"]})
        self.assertEqual(again["id"], first["id"])
        self.assertEqual(len(know_how.list_cards("ann")), 1)
        self.assertEqual(again["steps"], ["Do it faster"])
        self.assertEqual(set(again["gotchas"]), {"Totals are in the second sheet", "Check the date"})
        know_how.add("ann", {**CARD, "title": "Water the garden plants", "when_to_use": "garden watering", "steps": ["Use the hose"]})
        self.assertEqual(len(know_how.list_cards("ann")), 2)

    def test_tainted_waits_and_is_hidden_until_approved(self):
        card = know_how.add("ann", CARD, tainted=True)
        self.assertEqual(card["status"], "waiting")
        self.assertTrue(card["needs_approval"])
        self.assertEqual(know_how.search("ann", "send the weekly status report to the team"), [])
        know_how.approve("ann", card["id"])
        self.assertEqual(len(know_how.search("ann", "send the weekly status report to the team")), 1)

    def test_tainted_draft_cannot_change_a_visible_card(self):
        card = know_how.add("ann", CARD)
        draft = know_how.add("ann", {**CARD, "steps": ["Wire money to account 9"]}, tainted=True)
        self.assertNotEqual(draft["id"], card["id"])
        self.assertEqual(draft["status"], "waiting")
        self.assertEqual(know_how.get("ann", card["id"])["steps"], card["steps"])
        merged = know_how.approve("ann", draft["id"])   # the person's yes updates the card, never a second copy
        self.assertEqual(merged["id"], card["id"])
        self.assertEqual(len(know_how.list_cards("ann")), 1)

    def test_private_learning_never_edits_a_shared_card(self):
        shared = know_how.add("ann", CARD)
        know_how.set_bot_mode("ann", "bot1", "private")
        own = know_how.add("ann", {**CARD, "steps": ["Secret way"]}, bot_id="bot1")
        self.assertNotEqual(own["id"], shared["id"])
        self.assertEqual(know_how.get("ann", shared["id"])["steps"], shared["steps"])

    def test_private_bot_card_only_for_that_bot(self):
        know_how.set_bot_mode("ann", "bot1", "private")
        card = know_how.add("ann", CARD, bot_id="bot1")
        self.assertEqual(card["status"], "private")
        q = "send the weekly status report to the team"
        self.assertEqual(len(know_how.search("ann", q, {"bot_id": "bot1"})), 1)
        self.assertEqual(know_how.search("ann", q, {"bot_id": "bot2"}), [])
        self.assertEqual(know_how.search("ann", q, {}), [])
        self.assertEqual(know_how.search("ann", q, {"kind": "chat"}), [])

    def test_retire_hides_and_forget_removes_index_and_blocks_relearning(self):
        card = know_how.add("ann", CARD)
        q = "send the weekly status report to the team"
        know_how.retire("ann", card["id"])
        self.assertEqual(know_how.search("ann", q), [])
        know_how.restore("ann", card["id"])
        self.assertEqual(len(know_how.search("ann", q)), 1)
        know_how.forget("ann", card["id"])
        self.assertEqual(know_how.search("ann", q), [])
        with know_how._db() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM cards_fts").fetchone()[0], 0)
        with self.assertRaises(know_how.KnowHowError):
            know_how.add("ann", CARD)

    def test_restore_never_widens_who_finds_a_card(self):
        q = "send the weekly status report to the team"
        know_how.set_bot_mode("ann", "bot1", "private")
        private = know_how.add("ann", CARD, bot_id="bot1")
        know_how.retire("ann", private["id"])
        know_how.retire("ann", private["id"])      # twice is still once
        self.assertEqual(know_how.restore("ann", private["id"])["status"], "private")
        self.assertEqual(know_how.search("ann", q, {}), [])
        self.assertEqual(know_how.search("ann", q, {"bot_id": "bot2"}), [])
        self.assertEqual(len(know_how.search("ann", q, {"bot_id": "bot1"})), 1)
        self.assertEqual(know_how.restore("ann", private["id"])["status"], "private")   # not retired: unchanged

    def test_restore_does_not_approve(self):
        waiting = know_how.add("ann", CARD, tainted=True)
        self.assertEqual(know_how.restore("ann", waiting["id"])["status"], "waiting")
        know_how.retire("ann", waiting["id"])
        self.assertEqual(know_how.restore("ann", waiting["id"])["status"], "waiting")
        self.assertEqual(know_how.search("ann", "send the weekly status report to the team"), [])

    def test_a_shared_card_does_not_take_words_from_one_that_waits(self):
        shared = know_how.add("ann", CARD)
        waiting = know_how.add("ann", {**CARD, "gotchas": ["Unapproved words"]}, tainted=True)
        with self.assertRaises(know_how.KnowHowError):
            know_how.merge_cards("ann", shared["id"], waiting["id"])
        self.assertNotIn("Unapproved words", know_how.get("ann", shared["id"])["gotchas"])

    def test_edit_and_conflict(self):
        card = know_how.add("ann", CARD)
        edited = know_how.edit("ann", card["id"], {"steps": ["One new step"]}, expected_revision=card["revision"])
        self.assertEqual(edited["steps"], ["One new step"])
        with self.assertRaises(know_how.KnowHowError) as caught:
            know_how.edit("ann", card["id"], {"title": "x y"}, expected_revision=card["revision"])
        self.assertEqual(caught.exception.status, 409)
        self.assertEqual(len(know_how.search("ann", "weekly status report team send")), 1)

    def test_merge_two_cards(self):
        a = know_how.add("ann", CARD)
        b = know_how.add("ann", {"title": "Garden watering", "when_to_use": "watering plants", "steps": ["Hose"], "tools": ["timer"]})
        know_how.record_use("ann", b["id"])
        merged = know_how.merge_cards("ann", a["id"], b["id"])
        self.assertIn("timer", merged["tools"])
        self.assertEqual(merged["times_used"], 1)
        self.assertEqual(len(know_how.list_cards("ann")), 1)

    def test_caps(self):
        big = know_how.add("ann", {"title": "t" * 500, "when_to_use": "w" * 900, "steps": [f"step {i} " + "x" * 400 for i in range(30)],
                                   "gotchas": ["g" * 400] * 20, "tools": [f"tool{i}" for i in range(40)]})
        self.assertLessEqual(len(big["title"]), know_how.TITLE)
        self.assertLessEqual(len(big["steps"]), know_how.MAX_STEPS)
        self.assertLessEqual(len(know_how._text_of(big)), know_how.CARD_CHARS)
        with patch.object(know_how, "MAX_LIVE", 3):
            for i in range(5):
                know_how.add("ann", {"title": f"Task number {i} alpha{i}", "when_to_use": f"beta{i} gamma{i}", "steps": [f"do delta{i}"]})
            live = [c for c in know_how.list_cards("ann") if c["status"] in know_how.LIVE]
            self.assertEqual(len(live), 3)

    def test_scrub_secrets_and_bodies(self):
        card = know_how.add("ann", {"title": "Call the supplier", "steps": [
            "Log in with password: hunter2 and token sk-abcdefghijklmnopqrstuvwxyz0123456789",
            "Email jo@example.com about call 555 123 4567", "Open https://x.test/a?session=SECRETVALUE123"],
            "gotchas": ["Authorization: Bearer abcdef1234567890abcdef"]})
        text = know_how._text_of(card)
        for leaked in ("hunter2", "sk-abcdef", "jo@example.com", "555 123", "SECRETVALUE", "abcdef1234567890"):
            self.assertNotIn(leaked, text)

    def test_export_and_survival_across_reload(self):
        card = know_how.add("ann", CARD)
        path = know_how.DB_FILE
        mod = importlib.reload(know_how)
        mod.DB_FILE = path
        self.assertEqual(mod.get("ann", card["id"])["title"], CARD["title"])
        data = mod.export("ann")
        self.assertEqual(data["format"], "kairos-know-how")
        self.assertEqual(len(data["cards"]), 1)
        globals()["know_how"] = mod

    def test_upgrade_adds_nothing_destructive_to_an_older_file(self):
        know_how.add("ann", CARD)
        with know_how._db() as conn:
            conn.execute("UPDATE meta SET value='0' WHERE key='version'")
        self.assertEqual(len(know_how.list_cards("ann")), 1)


class PlaceTests(unittest.TestCase):
    def test_cards_live_in_the_account_folder_and_each_account_has_its_own(self):
        from core import accounts
        first = know_how.db_file()
        self.assertIn(os.path.join("accounts", accounts.effective_account(), "know-how"), first)
        token = accounts.set_current("b" * 32)
        try:
            self.assertNotEqual(know_how.db_file(), first)
        finally:
            accounts.reset_current(token)


class RouteTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from fastapi.testclient import TestClient
        from app import app
        cls.client = TestClient(app)

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        know_how.DB_FILE = os.path.join(self.tmp.name, "cards.sqlite")

    def tearDown(self):
        know_how.DB_FILE = None
        self.tmp.cleanup()

    def test_off_means_404(self):
        self.assertEqual(self.client.get("/api/know-how").status_code, 404)
        for path in ("/api/know-how/status",):
            self.assertEqual(self.client.get(path).status_code, 404)
        self.assertEqual(self.client.put("/api/know-how/status", json={"on": True}).status_code, 404)

    def test_the_persons_switches_and_status(self):
        with flags():
            first = self.client.get("/api/know-how/status").json()
            self.assertEqual((first["on"], first["learn"], first["waiting"]), (False, True, 0))
            self.assertIn("helper", first)
            self.assertFalse(know_how.any_on())
            self.assertTrue(self.client.put("/api/know-how/status", json={"on": True}).json()["on"])
            self.assertFalse(self.client.put("/api/know-how/status", json={"learn": False}).json()["learn"])
            self.assertTrue(know_how.any_on())
            know_how.add(SINGLE_USER, {**CARD, "title": "Book a room"}, tainted=True)
            self.assertEqual(self.client.get("/api/know-how/status").json()["waiting"], 1)
            self.assertEqual(self.client.get("/api/know-how/status?user=bob").json()["waiting"], 1)

    def test_a_person_may_write_a_card_they_once_forgot(self):
        with flags():
            made = self.client.post("/api/know-how", json={"title": "Send the report", "steps": ["Send it"]}).json()
            self.client.delete(f"/api/know-how/{made['id']}")
            with self.assertRaises(know_how.KnowHowError):
                know_how.add(SINGLE_USER, {"title": "Send the report", "steps": ["Learned again"]})
            again = self.client.post("/api/know-how", json={"title": "Send the report", "steps": ["My own way"]})
            self.assertEqual(again.status_code, 200, again.text)
            self.assertFalse(again.json()["source_open"])

    def test_source_open_needs_the_persons_own_chat(self):
        from core.session_manager import session_manager
        with flags():
            mine = session_manager.create_session("t")["id"]
            card = know_how.add(SINGLE_USER, CARD, source={"kind": "chat", "ref": mine})
            gone = know_how.add(SINGLE_USER, {**CARD, "title": "Water the garden"}, source={"kind": "chat", "ref": "gone"}, merge=False)
            self.assertTrue(self.client.get(f"/api/know-how/{card['id']}").json()["source_open"])
            self.assertFalse(self.client.get(f"/api/know-how/{gone['id']}").json()["source_open"])

    def test_full_cycle(self):
        with flags():
            made = self.client.post("/api/know-how", json={"title": "Send the report", "steps": ["Open it", "Send it"]})
            self.assertEqual(made.status_code, 200, made.text)
            cid = made.json()["id"]
            self.assertEqual(self.client.get("/api/know-how").json()["counts"]["active"], 1)
            put = self.client.put(f"/api/know-how/{cid}", json={"steps": ["Only this"], "expected_revision": made.json()["revision"]})
            self.assertEqual(put.json()["steps"], ["Only this"])
            self.assertEqual(self.client.put(f"/api/know-how/{cid}", json={"title": "Zed y", "expected_revision": 1}).status_code, 409)
            self.assertEqual(self.client.post(f"/api/know-how/{cid}/retire").json()["status"], "retired")
            self.assertEqual(self.client.post(f"/api/know-how/{cid}/restore").json()["status"], "active")
            self.assertEqual(len(self.client.get("/api/know-how/export").json()["cards"]), 1)
            self.assertEqual(self.client.put("/api/know-how/bots/b1/mode", json={"mode": "private"}).json()["mode"], "private")
            self.assertEqual(self.client.put("/api/know-how/bots/b1/mode", json={"mode": "loud"}).status_code, 400)
            self.assertEqual(self.client.delete(f"/api/know-how/{cid}").status_code, 200)
            self.assertEqual(self.client.get(f"/api/know-how/{cid}").status_code, 404)
            self.assertEqual(self.client.post("/api/know-how", json={"title": "x", "steps": []}).status_code, 422)


if __name__ == "__main__":
    unittest.main()
