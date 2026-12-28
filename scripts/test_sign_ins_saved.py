"""Sign-ins that ended stay ended, also when that could not be saved at once and Kairos restarts in between.

sessions.json and phone_devices.json go by the user name, so what is left in them could open a new account of that name, or
the same account after a password change. Real files in a throwaway data folder; made-up names only.

Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_sign_ins_saved.py
"""
import contextlib
import json
import os
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.tab_test_support import TemporaryDirectory  # noqa: E402

_DATA = TemporaryDirectory(prefix=".tab-test-sign-ins-", dir=str(Path(__file__).resolve().parent))
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["AUTH_ENABLED"] = "true"

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from core import atomic_io, auth, phone_devices  # noqa: E402
from core.auth import auth_manager  # noqa: E402
from routes import auth_routes, remote_routes  # noqa: E402

FILES = (auth.AUTH_FILE, auth.SESSIONS_FILE, auth.PASSWORD_RESETS_FILE, phone_devices.DEVICES_FILE)
OLD, NEW = "their-password-1", "their-password-2"


@contextlib.contextmanager
def held(path):
    """Another program holds this one file: it cannot be written."""
    replace = atomic_io._replace

    def refused(tmp, target, *args, **kwargs):
        if Path(target) == Path(path):
            raise PermissionError(13, "Permission denied", str(target))
        return replace(tmp, target, *args, **kwargs)
    with patch.object(atomic_io, "_replace", refused):
        yield


def restart():
    """Everything in memory goes; what is known is what the files say."""
    auth_manager.__init__()
    phone_devices.reload()


class SignIns(unittest.TestCase):
    def setUp(self):
        for path in FILES:
            Path(path).unlink(missing_ok=True)
        restart()
        auth_manager.create_user("rowan", "admin-password-1", is_admin=True)
        auth_manager.create_user("bea", OLD)
        self.device, self.session = auth_manager.device_sign_in(None, "bea")
        self.plain = auth_manager.create_session("bea")
        self.phone = self.pair("bea")

    @staticmethod
    def pair(name):
        return phone_devices._issue(name, "phone", "Phone", "", "", time.time())["token"]

    def opens(self):
        """Who each of the old sign-ins is."""
        by_session = {"session": auth_manager.validate_session(self.session), "plain": auth_manager.validate_session(self.plain)}
        switched = auth_manager.device_switch(self.device, "bea", None) if auth_manager.device_accounts(self.device) else {}
        phone = phone_devices.resolve(self.phone)
        return {**by_session, "device": bool(switched.get("ok")), "phone": bool(phone)}

    NOBODY = {"session": None, "plain": None, "device": False, "phone": False}

    def test_they_work_after_a_restart(self):
        restart()
        self.assertEqual(self.opens(), {"session": "bea", "plain": "bea", "device": True, "phone": True})

    def test_a_new_account_of_a_deleted_name(self):
        """Whichever file was held during the deletion, and whether Kairos restarts before or after the new account."""
        for path in FILES[1:]:
            for order in ("restart first", "account first", "no restart"):
                with self.subTest(Path(path).name, order=order):
                    self.setUp()
                    with held(path):
                        auth_manager.delete_user("bea")
                    if order == "restart first":
                        restart()
                    auth_manager.create_user("bea", NEW)
                    if order == "account first":
                        restart()
                    self.assertEqual(self.opens(), self.NOBODY)
                    self.assertNotIn(self.plain, json.loads(Path(auth.SESSIONS_FILE).read_text(encoding="utf-8")))

    def test_kairos_stops_right_after_the_account_is_gone(self):
        class Stopped(BaseException):
            pass
        with patch.object(auth_manager, "_factor_changing", side_effect=Stopped), self.assertRaises(Stopped):
            auth_manager.delete_user("bea")
        restart()
        self.assertNotIn("bea", auth_manager._users["users"])
        auth_manager.create_user("bea", NEW)
        self.assertEqual(self.opens(), self.NOBODY)
        restart()
        self.assertEqual(self.opens(), self.NOBODY)

    def test_a_password_change_that_worked_the_second_time(self):
        """The first try fails and says so, whichever file is held. After the second no old sign-in works, also after a restart."""
        for path in (auth.SESSIONS_FILE, phone_devices.DEVICES_FILE):
            for between in (False, True):
                with self.subTest(Path(path).name, restart_between=between):
                    self.setUp()
                    with held(path), self.assertRaises(OSError):
                        auth_manager.change_password("bea", NEW)
                    self.assertTrue(auth_manager.verify_password("bea", OLD))
                    if between:
                        restart()
                    auth_manager.change_password("bea", NEW)
                    self.assertEqual(self.opens(), self.NOBODY)
                    restart()
                    self.assertEqual(self.opens(), self.NOBODY)
                    self.assertTrue(auth_manager.verify_password("bea", NEW))

    def test_a_sign_out_and_an_unpairing_that_worked_the_second_time(self):
        with held(auth.SESSIONS_FILE), self.assertRaises(OSError):
            auth_manager.delete_session(self.plain)
        auth_manager.delete_session(self.plain)
        ident = phone_devices.devices_for("bea")[0]["id"]
        with held(phone_devices.DEVICES_FILE), self.assertRaises(OSError):
            phone_devices.revoke("bea", ident)
        phone_devices.revoke("bea", ident)
        restart()
        self.assertEqual((auth_manager.validate_session(self.plain), phone_devices.resolve(self.phone)), (None, None))

    def test_an_open_phone_is_cut_off_also_when_that_cannot_be_saved(self):
        ended = []
        with patch.object(phone_devices, "ended_listeners", [ended.extend]), held(phone_devices.DEVICES_FILE):
            auth_manager.delete_user("bea")
        self.assertEqual(len(ended), 1)
        self.assertIsNone(phone_devices.resolve(self.phone))


class NewAccounts(unittest.TestCase):
    def setUp(self):
        for path in FILES:
            Path(path).unlink(missing_ok=True)
        restart()
        app = FastAPI()
        app.include_router(auth_routes.router)
        app.include_router(remote_routes.router)
        self.client = TestClient(app, raise_server_exceptions=False)

    def refused_then_made(self, path, call, name):
        with held(path):
            answer = call()
        self.assertEqual(answer.status_code, 503, answer.text)
        self.assertRegex(answer.json()["detail"], "was not made.*Try again")
        self.assertNotIn(name, auth_manager._users["users"], "not in memory either")
        self.assertEqual(call().status_code, 200)
        restart()
        self.assertIn(name, auth_manager._users["users"])

    def test_a_password_that_could_not_be_changed(self):
        """Told so, by the person's own page and the admin's; the old one goes on working, before a restart too."""
        self.client.post("/api/auth/setup", json={"username": "rowan", "password": OLD})
        auth_manager.create_user("bea", OLD)
        with patch.object(auth_routes, "require_recent_auth"):
            for name, path in (("rowan", "/api/auth/password"), ("bea", "/api/auth/users/bea/password")):
                for file in (phone_devices.DEVICES_FILE, auth.AUTH_FILE):
                    with self.subTest(path, file=Path(file).name):
                        phone_devices._issue(name, "phone", "Phone", "", "", time.time())
                        with held(file):
                            answer = self.client.post(path, json={"new_password": NEW})
                        self.assertEqual(answer.status_code, 503, answer.text)
                        self.assertRegex(answer.json()["detail"], "was not changed.*Try again")
                        self.assertEqual((auth_manager.verify_password(name, OLD), auth_manager.verify_password(name, NEW)), (True, False))

    def test_the_first_account(self):
        self.refused_then_made(auth.AUTH_FILE, lambda: self.client.post("/api/auth/setup", json={"username": "rowan", "password": OLD}), "rowan")

    def test_an_account_an_admin_makes(self):
        self.client.post("/api/auth/setup", json={"username": "rowan", "password": OLD})
        make = lambda name: lambda: self.client.post("/api/auth/users", json={"username": name, "password": OLD})
        self.refused_then_made(auth.AUTH_FILE, make("bea"), "bea")
        auth_manager.create_session("cass")         # left from an account that is gone
        self.refused_then_made(auth.SESSIONS_FILE, make("cass"), "cass")

    def test_the_account_made_while_turning_remote_access_on(self):
        prefix = remote_routes.router.prefix
        from core.middleware import require_admin
        self.client.app.dependency_overrides[require_admin] = lambda: "local"
        with patch.object(remote_routes, "settings_store"):
            self.refused_then_made(auth.AUTH_FILE, lambda: self.client.post(prefix + "/create-account", json={"username": "rowan", "password": OLD}), "rowan")


if __name__ == "__main__":
    unittest.main(verbosity=1)
