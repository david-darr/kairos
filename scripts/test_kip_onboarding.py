"""Kip's scripted first run (Kip K6, 2026-12-05): the step machine, the cards it posts, a restart in the middle, an account whose
Kip is already named, skipping and continuing, the name rules, and and the checks that two accounts never touch each other live in test_kip_companion.py.

Real stores on a throwaway data folder; nothing calls a model.

    .venv/Scripts/python.exe -B -X utf8 scripts/test_kip_onboarding.py
"""
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory

_DATA = TestDataDirectory("kairos-kip-onboarding-")
os.environ["JARVIS_DATA_DIR"] = _DATA.name
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from core.middleware import require_admin, require_user  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes import agent_routes, front_desk_routes  # noqa: E402
from services import front_desk, front_desk_onboarding as onboarding  # noqa: E402
from services.agent_service import agent_service  # noqa: E402
from services.task_service import task_service  # noqa: E402

app = FastAPI()
app.include_router(front_desk_routes.router)
app.include_router(agent_routes.router)
app.dependency_overrides[require_admin] = lambda: "david"
app.dependency_overrides[require_user] = lambda: "david"
web = TestClient(app)


def cards_of(session_id):
    return [m for m in session_manager.get_session(session_id)["messages"] if m.get("fd_kind") == "onboarding"]


class StepMachine(unittest.TestCase):
    def setUp(self):
        self.state_file = Path(_DATA.name) / (self.id().split(".")[-1] + ".json")
        for p in (patch.object(front_desk, "STATE_FILE", self.state_file),
                  patch.dict(agent_service._agents, {}, clear=True),
                  patch.dict(task_service._tasks, {}, clear=True),
                  patch("core.model_endpoints.list_endpoints", return_value=[]),
                  patch("services.front_desk.connections", return_value={"mail": False, "calendar": False, "forge_projects": 0}),
                  patch("services.bot_attention.legacy_owner", return_value="david")):
            p.start()
            self.addCleanup(p.stop)
        self.addCleanup(lambda: [session_manager.delete_session(h["id"]) for h in session_manager.list_sessions(include_agents=True)])

    def start(self):
        front_desk.ensure()
        return front_desk.main_thread_id()

    def steps(self, sid):
        return [(m["fd_data"]["step"], m["fd_status"]) for m in cards_of(sid)]

    def test_a_new_kip_posts_only_the_greeting_and_posts_it_once(self):
        sid = self.start()
        for _ in range(3):
            front_desk.ensure()
        self.assertEqual(self.steps(sid), [("greeting", "open")])
        card = cards_of(sid)[0]
        self.assertEqual(card["fd_data"]["title"], "Hi David.", "the first name comes from the account name")
        self.assertEqual(front_desk.read_state()["onboarding"]["step"], "start")
        self.assertEqual(front_desk.read_state()["onboarding"]["mode"], "new")

    def test_the_whole_run_with_a_name_and_a_look(self):
        sid = self.start()
        self.assertEqual(web.post("/api/front-desk/onboarding", json={"action": "begin"}).json()["step"], "name")
        self.assertEqual(self.steps(sid), [("greeting", "done"), ("name", "open")])
        done = web.post("/api/front-desk/onboarding", json={"action": "name", "name": "  Juniper \n"})
        self.assertEqual((done.status_code, done.json()["step"]), (200, "look"), done.text)
        self.assertEqual(front_desk.companion("david")["name"], "Juniper")
        self.assertTrue(front_desk.read_state()["named"])
        look_card = cards_of(sid)[-1]
        self.assertTrue(look_card["fd_data"]["text"].startswith("Juniper it is."), "the look card says the name it was just given")
        # Saving a look anywhere (the picker) answers the look question and finishes the run.
        front_desk.save_companion(look={"version": 4, "character": "ajar", "shape": "dome", "color": "#D9B260", "eyes": "bright",
                                        "glasses": "none", "extra": "rays", "texture": "flat"}, user="david")
        view = onboarding.view()
        self.assertEqual((view["step"], view["missing"]), ("access", ["access"]))
        access = cards_of(sid)[-1]
        self.assertEqual((access["fd_data"]["step"], access["fd_data"]["title"]), ("access", "Let Juniper look, not touch"))
        self.assertEqual(web.post("/api/front-desk/onboarding", json={"action": "keep"}).status_code, 400, "access cannot be kept")
        self.assertEqual(web.post("/api/front-desk/onboarding", json={"action": "done"}).json()["step"], "done")
        view = onboarding.view()
        self.assertEqual((view["step"], view["missing"], view["answered"]["access"]), ("done", [], "chosen"))
        self.assertEqual(self.steps(sid), [("greeting", "done"), ("name", "done"), ("look", "done"), ("access", "done"), ("closing", "done")])
        self.assertIn("note about your day", cards_of(sid)[-1]["fd_data"]["text"])
        self.assertIsNotNone(front_desk.read_state()["onboarding"]["done_at"])
        for _ in range(2):
            front_desk.ensure()
        self.assertEqual(len(cards_of(sid)), 5, "nothing posts twice, however often it starts")

    def test_every_answer_can_be_kept_or_skipped(self):
        sid = self.start()
        web.post("/api/front-desk/onboarding", json={"action": "begin"})
        kept = web.post("/api/front-desk/onboarding", json={"action": "keep"}).json()
        self.assertEqual(kept["step"], "look")
        self.assertTrue(front_desk.read_state()["named"], "keeping the name settles it")
        self.assertEqual(front_desk.companion("david")["display_name"], "Kip")
        skipped = web.post("/api/front-desk/onboarding", json={"action": "skip"}).json()
        self.assertEqual((skipped["step"], skipped["missing"]), ("access", ["look", "access"]))
        skipped = web.post("/api/front-desk/onboarding", json={"action": "skip"}).json()
        self.assertEqual((skipped["step"], skipped["missing"]), ("done", ["look", "access"]))
        self.assertEqual(cards_of(sid)[-1]["fd_data"]["skipped"], True)
        self.assertEqual(self.steps(sid)[2], ("look", "dismissed"))
        self.assertEqual(self.steps(sid)[3], ("access", "dismissed"))
        resumed = web.post("/api/front-desk/onboarding", json={"action": "resume"}).json()
        self.assertEqual((resumed["step"], resumed["missing"]), ("look", ["look", "access"]), "Continue brings back the first open question")

    def test_skip_everything_then_continue_from_the_panel(self):
        sid = self.start()
        done = web.post("/api/front-desk/onboarding", json={"action": "skip_all"}).json()
        self.assertEqual((done["step"], done["missing"]), ("done", ["name", "look", "access"]))
        self.assertEqual(front_desk.companion("david")["display_name"], "Your Kip", "skipping never names Kip")
        resumed = web.post("/api/front-desk/onboarding", json={"action": "resume"}).json()
        self.assertEqual((resumed["step"], resumed["done_at"]), ("name", None))
        self.assertEqual(dict(self.steps(sid))["name"], "open", "the name card is open again, not posted twice")
        self.assertEqual(len([m for m in cards_of(sid) if m["fd_data"]["step"] == "name"]), 1)

    def test_a_restart_resumes_at_the_same_step_and_posts_a_lost_card_once(self):
        sid = self.start()
        # The state moved on but the card was never delivered (a crash between the two writes): the next start posts it, once.
        front_desk.update_state({"onboarding": {**front_desk.read_state()["onboarding"], "step": "name"}})
        self.assertEqual(self.steps(sid), [("greeting", "open")])
        front_desk.ensure()
        front_desk.ensure()
        self.assertEqual(self.steps(sid), [("greeting", "open"), ("name", "open")])
        self.assertEqual(front_desk.read_state()["onboarding"]["step"], "name", "the same step")

    def test_an_account_whose_kip_is_already_named_gets_only_the_questions(self):
        sid = self.start()
        # As an earlier build left it: seeded and named, the setup never started, no greeting card.
        front_desk.update_state({"named": True, "onboarding": {"step": "start", "done_at": None}})
        front_desk.ensure()
        state = front_desk.read_state()["onboarding"]
        self.assertEqual((state["mode"], state["step"]), ("existing", "name"))
        self.assertEqual(cards_of(sid)[-1]["fd_data"]["step"], "name")
        self.assertIn("I am called Kip right now", cards_of(sid)[-1]["fd_data"]["text"])

    def test_a_name_saved_in_the_panel_first_skips_that_question_later(self):
        sid = self.start()
        front_desk.save_companion(name="Pip", user="david")  # while the setup is still at its greeting
        self.assertEqual(onboarding.view()["answered"]["name"], "named")
        self.assertEqual(onboarding.view()["step"], "start", "it did not jump ahead")
        web.post("/api/front-desk/onboarding", json={"action": "begin"})
        self.assertEqual(onboarding.view()["step"], "look", "the name question is not asked again")
        self.assertEqual([s for s, _ in self.steps(sid)][-1], "look")

    def test_names_are_cleaned_and_limited(self):
        self.start()
        web.post("/api/front-desk/onboarding", json={"action": "begin"})
        for bad in ("", "   ", "\u0007\u0000", "x" * 41):
            answer = web.post("/api/front-desk/onboarding", json={"action": "name", "name": bad})
            self.assertEqual(answer.status_code, 400, repr(bad))
        self.assertEqual(onboarding.view()["step"], "name", "a refused name changes nothing")
        ok = web.post("/api/front-desk/onboarding", json={"action": "name", "name": "A\u0007\tB" + "c" * 30})
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(front_desk.companion("david")["name"], "A B" + "c" * 30)

    def test_bad_actions_and_extra_fields_are_refused(self):
        self.start()
        self.assertEqual(web.post("/api/front-desk/onboarding", json={"action": "explode"}).status_code, 422)
        self.assertEqual(web.post("/api/front-desk/onboarding", json={"action": "begin", "owner": "x"}).status_code, 422)
        self.assertEqual(web.post("/api/front-desk/onboarding", json={"action": "name", "name": "Pip"}).status_code, 400,
                         "the name question is not open yet")
        self.assertEqual(web.post("/api/front-desk/onboarding", json={"action": "skip"}).status_code, 400)

    def test_the_access_step_comes_after_the_look_and_can_be_skipped_and_resumed(self):
        self.assertTrue(onboarding.access_ready())
        sid = self.start()
        web.post("/api/front-desk/onboarding", json={"action": "begin"})
        web.post("/api/front-desk/onboarding", json={"action": "keep"})
        self.assertEqual(web.post("/api/front-desk/onboarding", json={"action": "keep"}).json()["step"], "access")
        self.assertEqual(web.post("/api/front-desk/onboarding", json={"action": "done"}).status_code, 200)
        self.assertEqual(web.post("/api/front-desk/onboarding", json={"action": "done"}).status_code, 400, "answered once")
        # Skipped instead: it stays open to resume, and nothing was granted by asking.
        front_desk.update_state({"onboarding": {**front_desk.read_state()["onboarding"], "step": "access", "done_at": None,
                                                "answered": {"name": "kept", "look": "kept"}}})
        skipped = web.post("/api/front-desk/onboarding", json={"action": "skip"}).json()
        self.assertEqual((skipped["step"], skipped["missing"]), ("done", ["access"]))
        again = web.post("/api/front-desk/onboarding", json={"action": "resume"}).json()
        self.assertEqual((again["step"], again["missing"]), ("access", ["access"]))
        self.assertEqual(len([m for m in cards_of(sid) if m["fd_data"]["step"] == "access"]), 1, "the access card is reused, not posted twice")

    def test_setup_cards_hold_plain_text_only(self):
        from services import front_desk_cards
        with self.assertRaises(ValueError):
            front_desk_cards.clean_data("onboarding", {"step": "payments"})
        value = front_desk_cards.clean_data("onboarding", {"step": "name", "title": "<b>Hi</b>\n\n there", "text": "x" * 900})
        self.assertEqual(len(value["text"]), 400)
        self.assertNotIn("\n", value["title"])

    def test_a_first_name_needs_letters(self):
        self.assertEqual(onboarding.first_name("david-darr"), "David")
        self.assertEqual(onboarding.first_name("bea"), "Bea")
        for none in ("", None, "local", "x", "1234", "admin"):
            self.assertEqual(onboarding.first_name(none), "", none)


if __name__ == "__main__":
    unittest.main()
