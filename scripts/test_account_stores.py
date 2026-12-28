"""Stores that name nobody in their rows are kept in each account's own folder (core/accounts.py own).

Two people on one install: what one writes about their contacts, how things are read aloud, what they were alerted to and
who watches their routines is never read, changed or used for the other. What an earlier beta kept in the shared folder goes
to the first account, once.

Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_account_stores.py
"""
import asyncio
import json
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory  # noqa: E402
_fixture = TestDataDirectory(prefix="kairos-account-stores-")
os.environ["JARVIS_DATA_DIR"] = str(Path(_fixture.name))

from core import accounts, contacts_store, voice_natural  # noqa: E402
from core.constants import DATA_DIR  # noqa: E402
from services import field_alerts, key_consent, routine_access, watchdog  # noqa: E402

FIRST, OTHER = accounts.LOCAL_ID, "b" * 12
FILES = ("contact_details.json", "voice_guide.json", "field_alerts.json", "watch_roles.json", "watch_backup.json",
         "watch_alerts.json", "routine_access_before.json", "unattended_keys.json")


class Apart(unittest.TestCase):
    def setUp(self):
        self.addCleanup(self.clear)
        self.clear()

    def clear(self):
        for folder in (Path(DATA_DIR), Path(accounts.account_dir(FIRST)), Path(accounts.account_dir(OTHER))):
            for name in FILES:
                (folder / name).unlink(missing_ok=True)

    def test_one_persons_people_voice_alerts_and_watchers_are_not_the_others(self):
        with patch.object(field_alerts, "tell_owner_soon"):
            with accounts.as_account(FIRST):
                contacts_store.set_details("Robin Example", "they/them", "Landlord")
                voice_natural.save_guide({"words": {"Kairos": "kye ross"}})
                watchdog.set_role("bot1", "manager")
                watchdog.set_backup_contact("friend@example.com", 30)
                watchdog._raise("late:t1", "Pay the rent is late.")
            with accounts.as_account(OTHER):
                self.assertEqual(contacts_store.people(), [])
                self.assertNotIn("Robin", contacts_store.prompt_block())
                self.assertEqual(voice_natural.load_guide(), {})
                self.assertEqual((watchdog.roles(), watchdog.watch_alerts()), ({}, []))
                self.assertEqual(watchdog.backup_contact()["email"], "")
                contacts_store.set_details("Robin Example", "she/her")
                self.assertIsNotNone(watchdog._raise("late:t1", "Water the plants is late."), "the same key is another person's alert")
        with accounts.as_account(FIRST):
            self.assertEqual(contacts_store.details()["robin example"]["pronouns"], "they/them")
            self.assertEqual([r["text"] for r in watchdog.watch_alerts()], ["Pay the rent is late."])
        self.assertEqual([n for n in FILES if (Path(DATA_DIR) / n).exists()], [], "nothing is in the shared folder")

    def test_an_alert_told_to_one_person_is_still_told_to_the_other(self):
        from services import reach_me
        with patch.object(reach_me, "message_me", AsyncMock(return_value="Sent.")):
            for account in (FIRST, OTHER):
                with accounts.as_account(account):
                    self.assertFalse(field_alerts.sent("signin:x"))
                    asyncio.run(field_alerts.tell_owner("signin:x", f"Sign in again, {account}."))
                    self.assertEqual([r["text"] for r in field_alerts.history()], [f"Sign in again, {account}."])

    def test_one_persons_yes_to_an_api_key_is_not_the_others(self):
        """A key can be shared; the yes to spend on it by itself, and the question, are each person's own."""
        from core import default_model
        from services import reach_me
        key = {"id": "k1", "kind": "api", "name": "Work key"}
        with patch.object(default_model, "for_tasks", return_value=key), patch.object(reach_me, "message_me", AsyncMock(return_value="Sent.")):
            for account in (FIRST, OTHER):
                with accounts.as_account(account):
                    self.assertEqual(key_consent.asks({"id": "t"}), key, account)
                    routine_access._tell_of_key({"name": "Report"}, {"target": "k1", "what": "Work key"}, "in Automations")
                    self.assertEqual(len(field_alerts.history()), 1, "each of them is asked")
                    key_consent.allow("k1")
                    self.assertIsNone(key_consent.asks({"id": "t"}))
        self.assertFalse((Path(DATA_DIR) / "unattended_keys.json").exists())

    def test_the_access_checks_first_look_is_made_for_every_account(self):
        with patch.object(accounts, "all_accounts", lambda: [FIRST, OTHER]):
            routine_access.first_start()
        for account in (FIRST, OTHER):
            self.assertTrue((Path(accounts.account_dir(account)) / "routine_access_before.json").exists(), account)

    def test_what_an_earlier_beta_kept_goes_to_the_first_account_once(self):
        old = Path(DATA_DIR) / "contact_details.json"
        old.write_text(json.dumps({"robin example": {"name": "Robin Example", "pronouns": "they/them", "role": ""}}), encoding="utf-8")
        with accounts.as_account(OTHER):
            self.assertEqual(contacts_store.details(), {})
        self.assertTrue(old.exists())
        with accounts.as_account(FIRST):
            self.assertIn("robin example", contacts_store.details())
            self.assertFalse(old.exists())
            contacts_store.set_details("Robin Example")
            old.write_text(json.dumps({"someone": {"name": "Someone"}}), encoding="utf-8")
            self.assertEqual(contacts_store.details(), {}, "what the account has is never replaced")

    def test_a_file_in_use_is_read_where_it_is_until_it_can_move(self):
        old = Path(DATA_DIR) / "contact_details.json"
        old.write_text(json.dumps({"robin example": {"name": "Robin Example"}}), encoding="utf-8")
        with accounts.as_account(FIRST):
            with patch.object(accounts.os, "replace", side_effect=PermissionError("in use")):
                self.assertIn("robin example", contacts_store.details())
            self.assertIn("robin example", contacts_store.details())
            self.assertFalse(old.exists())


if __name__ == "__main__":
    unittest.main()
