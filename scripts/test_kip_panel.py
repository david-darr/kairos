"""Kip's Details panel read model (Kip K4, 2026-12-04): what it shows, that it is read only and holds no token, and that
one account's accounts, devices, quiet hours and activity never reach another's.

Runs on a throwaway data folder with two accounts, as scripts/test_kip_companion.py does. The route (owner only, read only) is
checked in scripts/test_bots_fdbot.py.

    .venv/Scripts/python.exe -B -X utf8 scripts/test_kip_panel.py
"""
import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.tab_test_support import TemporaryDirectory

_DATA = TemporaryDirectory(prefix="kairos-kip-panel-", dir=tempfile.gettempdir())
os.environ["JARVIS_DATA_DIR"] = _DATA.name

from core import account_migration, accounts  # noqa: E402
from core.auth import auth_manager  # noqa: E402

GOOGLE = {"ada": [{"id": "g-ada", "email": "ada@example.com", "error": None, "can_read_email": True, "calendar_connected": True}],
          "bea": [{"id": "g-bea", "email": "bea@example.com", "error": None, "can_read_email": False, "calendar_connected": False}]}
MICROSOFT = {"ada": [{"id": "m-ada", "email": "ada@school.example", "error": None, "needs_admin": None,
                      "switches": {"mail_read": {"on": True, "granted": True}, "calendar_read": {"on": False, "granted": True},
                                   "files_read": {"on": False, "granted": False}, "contacts_read": {"on": False, "granted": False}}}],
             "bea": []}
PHONES = {"ada": [{"id": "p-ada", "name": "Ada's iPhone", "last_seen_at": time.time() - 3600}], "bea": []}


def fake_google_status(user):
    return {"accounts": GOOGLE.get(user, [])}


def fake_google_watch(user):
    return [{"id": row["id"], "address": row["email"], "error": row["error"],
             "read": {"mail": row["can_read_email"], "calendar": row["calendar_connected"],
                      "files": True, "contacts": False}} for row in GOOGLE.get(user, ())]


def fake_microsoft_status(user):
    return {"accounts": MICROSOFT.get(user, [])}


class PanelReadModel(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        account_migration.run(_DATA.name)

    def setUp(self):
        from core import session_manager_store
        self.addCleanup(session_manager_store.close)
        auth_manager._users = {"users": {}}
        auth_manager._sessions = {}
        auth_manager.create_user("ada", "password-one-1", is_admin=True)
        auth_manager.create_user("bea", "password-two-2")
        self.ada, self.bea = (auth_manager.account_id(n) for n in ("ada", "bea"))
        from services import front_desk, front_desk_panel
        self.front_desk, self.panel = front_desk, front_desk_panel
        patches = [patch("services.front_desk_cards.post_card"), patch.object(front_desk, "connections", return_value={}),
                   patch("core.google_workspace.status", fake_google_status), patch("core.microsoft_graph.status", fake_microsoft_status),
                   patch("core.google_workspace.watch_accounts", fake_google_watch),
                   patch("core.google_workspace.configured", return_value=True), patch("core.microsoft_graph.configured", return_value=False),
                   patch("core.phone_devices.devices_for", lambda user: PHONES.get(user, []))]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)
        front_desk.ensure_all()

    def view(self, account_id, user):
        with accounts.as_account(account_id):
            return self.panel.view(user)

    def test_an_account_sees_its_own_accounts_with_read_permissions_only(self):
        view = self.view(self.ada, "ada")
        self.assertEqual([(a["provider"], a["address"]) for a in view["accounts"]], [("google", "ada@example.com"), ("microsoft", "ada@school.example")])
        self.assertEqual(view["accounts"][0]["read"], {"mail": True, "calendar": True, "files": True, "contacts": False})
        self.assertEqual(view["accounts"][1]["read"], {"mail": True, "calendar": False, "files": False, "contacts": False})
        self.assertEqual(view["setup"], {"google": True, "microsoft": False})

    def test_another_accounts_accounts_and_phones_never_appear(self):
        ada, bea = self.view(self.ada, "ada"), self.view(self.bea, "bea")
        self.assertEqual([a["address"] for a in bea["accounts"]], ["bea@example.com"])
        self.assertNotIn("ada@example.com", json.dumps(bea))
        self.assertNotIn("ada@school.example", json.dumps(bea))
        self.assertEqual([d["kind"] for d in bea["devices"]], ["computer"], "bea has no paired phone")
        self.assertEqual([d["name"] for d in ada["devices"] if d["kind"] == "phone"], ["Ada's iPhone"])
        self.assertNotIn("Ada's iPhone", json.dumps(bea))

    def test_nothing_in_the_panel_is_a_token(self):
        text = json.dumps(self.view(self.ada, "ada")).lower()
        for word in ("token", "secret", "refresh", "password", "bearer"):
            self.assertNotIn(word, text)

    def test_quiet_hours_and_activity_are_each_accounts_own(self):
        from core import reach_me
        from services import front_desk_ledger, front_desk_watch as store
        with accounts.as_account(self.ada):
            reach_me.save({"quiet": {"enabled": True, "start": "21:30", "end": "06:45"}})
            front_desk_ledger.record("sorted", 14, key="a")
            front_desk_ledger.record("drafted", 1, key="b")
            store.write("checks", {"last_check_at": time.time() - 600, "last_result": "Updated your brief"})
        ada, bea = self.view(self.ada, "ada"), self.view(self.bea, "bea")
        self.assertEqual(ada["quiet"], {"enabled": True, "start": "21:30", "end": "06:45"})
        self.assertEqual(bea["quiet"], {"enabled": False, "start": "22:00", "end": "07:00"})
        texts = [row["text"] for row in ada["activity"]]
        self.assertIn("Sorted 14 emails", texts)
        self.assertIn("Drafted 1 reply. Saved in Kairos, not sent.", texts)
        self.assertIn("Checked your day. Updated your brief", texts)
        self.assertEqual(bea["activity"], [])
        self.assertIsNone(bea["active_at"])
        self.assertAlmostEqual(ada["active_at"], time.time() - 600, delta=5)
        self.assertEqual([row["at"] for row in ada["activity"]], sorted((row["at"] for row in ada["activity"]), reverse=True), "newest first")

    def test_the_computer_says_whether_this_account_has_machine_access(self):
        ada = self.view(self.ada, "ada")["devices"][0]
        bea = self.view(self.bea, "bea")["devices"][0]
        self.assertEqual((ada["kind"], ada["current"], ada["access"]), ("computer", True, True), "an admin has machine access")
        self.assertEqual(bea["access"], False, "a member does not unless an admin gave it")

    def test_one_source_failing_leaves_the_rest(self):
        with patch("core.google_workspace.watch_accounts", side_effect=RuntimeError("down")):
            view = self.view(self.ada, "ada")
        self.assertEqual([row["provider"] for row in view["accounts"]], ["microsoft"])
        self.assertEqual(view["quiet"]["start"], "22:00")
        self.assertTrue(view["devices"])

    def test_activity_is_bounded_and_ignores_garbage_rows(self):
        from services import front_desk_watch as store
        with accounts.as_account(self.ada):
            rows = [{"kind": "sorted", "n": i + 1, "at": time.time() - i} for i in range(30)]
            rows += [{"kind": "mystery", "n": 1, "at": time.time()}, {"kind": "sorted", "n": "many", "at": time.time()}, {"kind": "sorted", "n": 2}]
            store.write("value", rows)
            activity = self.panel.activity()
        self.assertEqual(len(activity), self.panel.ACTIVITY_LIMIT)
        self.assertTrue(all(row["text"].startswith("Sorted ") for row in activity))


if __name__ == "__main__":
    unittest.main()
