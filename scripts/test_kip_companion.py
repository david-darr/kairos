"""Kip's identity across accounts (Kip companion update K1, 2026-12-03): every account has its own Kip, name, look and
setup state; one account's changes never reach another's.

Runs on a throwaway data folder with two accounts, as scripts/test_accounts.py does.

    .venv/Scripts/python.exe -B -X utf8 scripts/test_kip_companion.py
"""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.tab_test_support import TemporaryDirectory

_DATA = TemporaryDirectory(prefix="kairos-kip-companion-", dir=tempfile.gettempdir())
os.environ["JARVIS_DATA_DIR"] = _DATA.name

from core import account_migration, accounts  # noqa: E402
from core.auth import auth_manager  # noqa: E402


class KipPerAccount(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        account_migration.run(_DATA.name)

    def setUp(self):
        from core import session_manager_store
        self.addCleanup(session_manager_store.close)
        auth_manager._users = {"users": {}}
        auth_manager._sessions = {}
        auth_manager.create_user("david-darr", "password-one-1", is_admin=True)
        auth_manager.create_user("bea", "password-two-2")
        self.first, self.second = (auth_manager.account_id(n) for n in ("david-darr", "bea"))
        from services import front_desk
        self.front_desk = front_desk
        for p in (patch("services.front_desk_cards.post_card"), patch.object(front_desk, "connections", return_value={})):
            p.start()
            self.addCleanup(p.stop)
        front_desk.ensure_all()

    def test_each_account_starts_unnamed_with_the_ink_look_and_its_own_setup_state(self):
        for account_id in (self.first, self.second):
            with accounts.as_account(account_id):
                state = self.front_desk.read_state()
                self.assertFalse(state["named"])
                self.assertEqual((state["onboarding"]["step"], state["onboarding"]["done_at"], state["onboarding"]["mode"]), ("start", None, "new"))
                companion = self.front_desk.companion("x")
                self.assertEqual((companion["display_name"], companion["look"]["color"]), ("Your Kip", "ink"))
                state_file = Path(accounts.account_dir(account_id)) / "front_desk" / "state.json"
                self.assertEqual(json.loads(state_file.read_text(encoding="utf-8"))["named"], False)

    def test_one_accounts_name_and_look_never_reach_the_other(self):
        look = {"version": 4, "character": "ajar", "shape": "hex", "color": "#C9A08A", "eyes": "bright", "glasses": "visor",
                "extra": "sprig", "texture": "retro"}
        with accounts.as_account(self.first):
            saved = self.front_desk.save_companion(name="Pip", look=look, user="david-darr")
            first_id = saved["bot_id"]
        with accounts.as_account(self.second):
            other = self.front_desk.companion("bea")
            self.assertNotEqual(other["bot_id"], first_id)
            self.assertEqual((other["name"], other["named"], other["display_name"]), ("Kip", False, "Your Kip"))
            self.assertEqual(other["look"], self.front_desk.DEFAULT_LOOK)
            from services.agent_service import agent_service
            self.assertEqual(agent_service.get(other["bot_id"])["soul"], self.front_desk.FRONT_DESK_SOUL, "its instructions are untouched")
            self.assertIsNone(agent_service.get(first_id), "it cannot even see the other account's Kip")
            # The same name is free here: names are per account.
            second = self.front_desk.save_companion(name="Pip", user="bea")
            self.assertEqual(second["name"], "Pip")
            self.assertTrue(self.front_desk.read_state()["named"])
        with accounts.as_account(self.first):
            again = self.front_desk.companion("david-darr")
            self.assertEqual((again["name"], again["look"]), ("Pip", look))

    def test_each_accounts_setup_cards_and_progress_are_its_own(self):
        # Kip K6: the scripted first run (services/front_desk_onboarding.py). post_card is stubbed here, so only the state moves.
        from services import front_desk_onboarding as onboarding
        with accounts.as_account(self.first):
            onboarding.act("begin")
            onboarding.act("name", name="Pip", user="david-darr")
            self.assertEqual(onboarding.view()["step"], "look")
        with accounts.as_account(self.second):
            self.assertEqual(onboarding.view()["step"], "start", "the other account has not moved")
            self.assertEqual(onboarding.view()["answered"], {})
            self.assertEqual(self.front_desk.companion("bea")["display_name"], "Your Kip")
            onboarding.act("skip_all")
            self.assertEqual(onboarding.view()["missing"], ["name", "look", "access"])
        with accounts.as_account(self.first):
            self.assertEqual(onboarding.view()["missing"], ["look", "access"], "skipping in one account is not skipping in the other")

    def test_the_lines_a_person_reads_use_the_name_they_gave(self):
        from services import front_desk_watch, kip_contact, kip_flow, kip_full_access, kip_opportunities, kip_settings
        def lines():
            rules = [line for on in (False, True) for line in (kip_contact.save_rules({"sms": on, "urgent_call": on}) and
                                                               kip_contact.rule_preview()["lines"]) if line]
            with patch.object(kip_settings, "safety", return_value={"never_spend": True, "never_delete": True, "ask_before_send": True}), \
                    patch.object(kip_settings, "enabled", return_value=True), patch.object(kip_settings, "kind_of", side_effect=lambda op: op):
                held = [kip_settings.judge(front_desk_watch.bot_id(), op, "full", "first")[1] for op in ("spend_money", "delete_forever", "send_messages")]
            return [*rules, *held, kip_flow.outgoing_text("sms", "x"), kip_flow.outgoing_text("app", "Dentist"),
                    kip_full_access._alert_text({"title": "Book it", "next_step": "Say yes."}),
                    kip_opportunities.preview({"id": "o", "state": "open"}, 1.0)["note"]]
        with accounts.as_account(self.first):
            self.assertEqual(self.front_desk.called(), "Kip", "unnamed: the feature's name, not \"Your Kip\"")
            before = lines()
            self.assertIn("The urgent call is off: Kip never calls.", before)
            self.front_desk.save_companion(name="Juniper", user="david-darr")
            after = lines()
            self.assertEqual(after, [line.replace("Kip", "Juniper") for line in before])
            self.assertIn("The urgent call is off: Juniper never calls.", after)
            with patch.object(self.front_desk, "read_state", side_effect=RuntimeError("unreadable")):
                self.assertEqual(self.front_desk.called(), "Kip", "a word never stops the permission gate")
        with accounts.as_account(self.second):
            self.assertEqual(self.front_desk.called(), "Kip", "another account's Kip keeps its own name")

    def test_the_companion_of_an_account_without_a_kip_is_none(self):
        with accounts.as_account(self.first):
            self.front_desk.update_state({"bot_id": None})
            self.assertIsNone(self.front_desk.companion("x"))

    def test_the_page_reads_its_host_features_from_the_companion_record(self):
        # 2.4.0 Kip page as designed (host feature kip_page): the page reads which parts are on from the record, never on its own.
        from core import host_features
        with accounts.as_account(self.first), patch.object(host_features, "enabled", return_value=False):
            self.assertEqual(self.front_desk.companion("x")["page"], {"designed": False, "notices": False, "reminders": False, "quiet_hours": False, "contact_rules": False, "prep_status": False})
        with accounts.as_account(self.first), patch.object(host_features, "enabled", side_effect=lambda name: name in {"kip_page", "kip_reminders"}):
            self.assertEqual(self.front_desk.companion("x")["page"], {"designed": True, "notices": False, "reminders": True, "quiet_hours": False, "contact_rules": False, "prep_status": False})


if __name__ == "__main__":
    unittest.main()
