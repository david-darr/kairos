"""Two changes to accounts in the same moment: the file ends as memory has it, whoever writes last.

One change is stopped with its text ready and not yet in place, while another runs. Real files in a throwaway data folder;
made-up names only.

Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_accounts_at_once.py
"""
import copy
import json
import os
import re
import sys
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.tab_test_support import TemporaryDirectory  # noqa: E402

_DATA = TemporaryDirectory(prefix=".tab-test-at-once-", dir=str(Path(__file__).resolve().parent))
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["AUTH_ENABLED"] = "true"

import pyotp  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from core import atomic_io, auth, phone_devices  # noqa: E402
from core.auth import auth_manager as am  # noqa: E402
from routes import auth_routes, remote_routes  # noqa: E402

FILES = (auth.AUTH_FILE, auth.SESSIONS_FILE, auth.PASSWORD_RESETS_FILE, phone_devices.DEVICES_FILE)
PASSWORD = "their-password-1"
PAUSE = 0.25        # how long the first change waits for the second, which with the lock cannot run


def confirm_app():
    secret = am._users["users"]["eli"]["totp_pending_secret"]
    assert am.confirm_totp_enrollment("eli", pyotp.TOTP(secret).now())


def confirm_address():
    session = am.create_session("dana")
    code = am.start_recovery_verification("dana", session, "new@example.com", time.monotonic() + 60)
    assert am.confirm_recovery_address("dana", session, code)


# Every way the accounts file is written, by the method that writes it. dana has everything on, eli nothing.
WRITERS = {
    "create_user": lambda: am.create_user("new", PASSWORD),
    "account_color": lambda: am.account_color("dana"),
    "set_account_color": lambda: am.set_account_color("dana", auth.ACCOUNT_COLORS[3]),
    "set_desktop_sign_in": lambda: am.set_desktop_sign_in("dana", True),
    "set_switch_pin": lambda: am.set_switch_pin("eli", "4321"),
    "check_switch_pin": lambda: am.check_switch_pin("dana", "0000"),
    "account_id": lambda: am.account_id("dana"),
    "set_machine_access": lambda: am.set_machine_access("dana", True),
    "change_password": lambda: am.change_password("dana", "their-password-2"),
    "set_admin": lambda: am.set_admin("dana", True),
    "delete_user": lambda: am.delete_user("finn"),
    "disable_totp": lambda: am.disable_totp("dana"),
    "make_recovery_codes": lambda: am.make_recovery_codes("dana"),
    "use_recovery_code": lambda: am.use_recovery_code("dana", CODES[0]),
    "trust_browser": lambda: am.trust_browser("dana"),
    "start_totp_enrollment": lambda: am.start_totp_enrollment("dana"),
    "confirm_totp_enrollment": confirm_app,
    "verify_totp": lambda: am.verify_totp("dana", pyotp.TOTP(SECRET).now()),
    "confirm_recovery_address": confirm_address,
    "remove_recovery_address": lambda: am.remove_recovery_address("dana", "s"),
}
SECRET, CODES = pyotp.random_base32(), []


class AtOnce(unittest.TestCase):
    def setUp(self):
        quick = auth.bcrypt.gensalt
        self.enterContext(patch.object(auth.bcrypt, "gensalt", lambda *_: quick(4)))
        for path in FILES:
            Path(path).unlink(missing_ok=True)
        am.__init__()
        phone_devices.reload()
        am.create_user("rowan", PASSWORD, is_admin=True)
        for name in ("dana", "eli", "finn"):
            am.create_user(name, PASSWORD)
        dana = am._users["users"]["dana"]
        dana.update(totp_secret=SECRET, totp_enabled=True, verified_recovery_address="dana@example.com")
        CODES[:] = am.make_recovery_codes("dana")
        am.set_switch_pin("dana", "1234")
        am.start_totp_enrollment("eli")
        dana.pop("color")
        dana.pop("account_id")

    def both(self, first, second):
        """`first` stands just before its file is put in place until `second` is done, or cannot get on."""
        replace, ready, done, wrong = atomic_io._replace, threading.Event(), threading.Event(), []

        def slow(tmp, target, *args, **kwargs):
            if Path(target) == Path(auth.AUTH_FILE) and threading.current_thread().name == "first" and not ready.is_set():
                ready.set()
                done.wait(PAUSE)
            return replace(tmp, target, *args, **kwargs)

        def run(what, after=None):
            try:
                what()
            except Exception as error:  # noqa: BLE001
                wrong.append(repr(error))
            if after:
                after.set()
        with patch.object(atomic_io, "_replace", slow):
            one = threading.Thread(target=run, args=(first,), name="first", daemon=True)
            two = threading.Thread(target=run, args=(second, done), name="second", daemon=True)
            one.start()
            self.assertTrue(ready.wait(10), "the first change writes the accounts file")
            two.start()
            for thread in (one, two):
                thread.join(20)
                self.assertFalse(thread.is_alive(), "they wait for each other")
        self.assertEqual(wrong, [])
        self.assertEqual(json.loads(Path(auth.AUTH_FILE).read_text(encoding="utf-8")), am._users)

    def test_every_writer_is_in_the_list(self):
        """A new method that writes the accounts file has to be added here."""
        source = (ROOT / "core/auth.py").read_text(encoding="utf-8")
        methods = re.split(r"\n    def (\w+)\(", source)
        writes = {name for name, body in zip(methods[1::2], methods[2::2])
                  if re.search(r"write_json_atomic\(AUTH_FILE|self\._save_users\(|self\._put_user\(|self\._remove_user\(", body)}
        self.assertIn("_pin_tried", writes)
        self.assertEqual(writes - {"_save_users", "_put_user", "_remove_user", "_pin_tried"} | {"check_switch_pin"}, set(WRITERS))

    def test_a_change_that_is_overtaken_does_not_bring_the_older_list_back(self):
        for name, change in WRITERS.items():
            for other, then in (("a new account", lambda: am.create_user("late", PASSWORD)), ("a deletion", lambda: am.delete_user("gone"))):
                with self.subTest(name, overtaken_by=other):
                    self.setUp()
                    am.create_user("gone", PASSWORD)
                    self.both(change, then)

    def test_a_new_account_a_deletion_or_a_password_that_is_overtaken_by_any_change(self):
        for first, slow in (("create_user", lambda: am.create_user("early", PASSWORD)), ("delete_user", lambda: am.delete_user("gone")),
                            ("change_password", lambda: am.change_password("rowan", "their-password-3"))):
            for name, change in WRITERS.items():
                with self.subTest(first, overtaken_by=name):
                    self.setUp()
                    am.create_user("gone", PASSWORD)
                    self.both(slow, change)

    def test_one_admin_is_always_left(self):
        count = am._count_admins
        for name, two in (("two role changes", lambda: am.set_admin("dana", False)), ("a role change and a deletion", lambda: am.delete_user("dana"))):
            with self.subTest(name):
                self.setUp()
                am.set_admin("dana", True)
                here = threading.Barrier(2)

                def counted():
                    found = count()
                    try:
                        here.wait(PAUSE)        # both have counted before either goes on
                    except threading.BrokenBarrierError:
                        pass
                    return found

                def run(what):
                    try:
                        what()
                    except ValueError:
                        pass
                with patch.object(am, "_count_admins", counted):
                    threads = [threading.Thread(target=run, args=(what,)) for what in (lambda: am.set_admin("rowan", False), two)]
                    for thread in threads:
                        thread.start()
                    for thread in threads:
                        thread.join(20)
                self.assertEqual(am._count_admins(), 1)

    def test_two_new_accounts_of_one_name_and_two_first_accounts(self):
        """Both were told that it is free. One is made."""
        app = FastAPI()
        app.include_router(auth_routes.router)
        app.include_router(remote_routes.router)
        from core.middleware import require_admin
        app.dependency_overrides[require_admin] = lambda: "local"
        for path in ("/api/auth/setup", remote_routes.router.prefix + "/create-account"):
            with self.subTest(path), patch.object(am, "has_any_users", return_value=False), patch.object(remote_routes, "settings_store"):
                answer = TestClient(app, raise_server_exceptions=False).post(path, json={"username": "late", "password": PASSWORD})
                self.assertEqual(answer.status_code, 400, answer.text)
                self.assertNotIn("late", am._users["users"])
        before = copy.deepcopy(am._users["users"])
        hashed = am._hash_password

        def meanwhile(password):
            with patch.object(am, "_hash_password", hashed):
                am.create_user("same", "the-other-password")
            return hashed(password)
        with patch.object(am, "_hash_password", meanwhile), self.assertRaises(ValueError):
            am.create_user("same", PASSWORD)
        self.assertEqual(set(am._users["users"]) - set(before), {"same"})
        self.assertTrue(am.verify_password("same", "the-other-password"))

    def together(self, method, *calls):
        """Runs the calls at once, each held after `method` until both have come through it, or cannot. What each gave."""
        real, here, given = getattr(am, method), threading.Barrier(len(calls)), []

        def held(*args, **kwargs):
            found = real(*args, **kwargs)
            try:
                here.wait(PAUSE)
            except threading.BrokenBarrierError:
                pass
            return found

        def run(what):
            try:
                given.append(what())
            except ValueError as error:
                given.append(error)
        with patch.object(am, method, held):
            threads = [threading.Thread(target=run, args=(what,), daemon=True) for what in calls]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join(20)
        self.assertEqual(len(given), len(calls))
        return given

    def test_two_accounts_of_one_name_both_past_the_first_look(self):
        given = self.together("drop_sessions", lambda: am.create_user("same", PASSWORD), lambda: am.create_user("same", "the-other-password"))
        self.assertEqual(sorted(type(one).__name__ for one in given), ["NoneType", "ValueError"], "one is told that it was made, the other not")

    def test_an_account_gets_one_folder_and_one_colour(self):
        """Asked for twice in the same moment by an account that has none yet."""
        for method, ask in (("_new_account_id", am.account_id), ("_next_color", am.account_color)):
            with self.subTest(method):
                made, real = [], getattr(am, method)
                with patch.object(am, method, lambda *args, **kwargs: made.append(real(*args, **kwargs)) or made[-1]):
                    given = self.together(method, lambda: ask("dana"), lambda: ask("dana"))
                self.assertEqual(len(made), 1, "the second one finds what the first was given")
                self.assertEqual(given, made * 2)

    def test_a_folder_or_a_colour_given_during_any_change_stays_in_the_file(self):
        """These two do not wait for the change under way, so its text can be older than what they saved."""
        for name, change in WRITERS.items():
            for what, ask in (("account_id", am.account_id), ("account_color", am.account_color)):
                if name != what:
                    with self.subTest(name, overtaken_by=what):
                        self.setUp()
                        self.both(change, lambda: ask("dana"))

    def test_every_change_but_those_two_waits_for_the_one_under_way(self):
        """A change that has looked at an account and not yet saved it: the account it holds may be another by then."""
        for name in sorted(set(WRITERS) - {"account_id", "account_color"}):
            with self.subTest(name):
                self.setUp()
                wrong = []

                def run():
                    try:
                        WRITERS[name]()
                    except Exception as error:  # noqa: BLE001
                        wrong.append(repr(error))
                before = copy.deepcopy(am._users)
                thread = threading.Thread(target=run, daemon=True)
                with am._lock:
                    thread.start()
                    thread.join(PAUSE)
                    self.assertTrue(thread.is_alive(), "it did not wait")
                    self.assertEqual(am._users, before)
                thread.join(20)
                self.assertFalse(thread.is_alive())
                self.assertEqual(wrong, [])
                self.assertNotEqual(am._users, before)

    def test_an_account_deleted_during_its_password_change_stays_deleted(self):
        real, deletion = am._factor_changing, threading.Thread(target=lambda: am.delete_user("dana"), daemon=True)

        def ended(username, *args, **kwargs):
            real(username, *args, **kwargs)
            if threading.current_thread() is not deletion:
                deletion.start()
                deletion.join(PAUSE)
        with patch.object(am, "_factor_changing", ended):
            am.change_password("dana", "their-password-2")
            deletion.join(20)
        self.assertNotIn("dana", am._users["users"])
        self.assertNotIn("dana", json.loads(Path(auth.AUTH_FILE).read_text(encoding="utf-8"))["users"])

    def test_an_account_is_looked_up_while_another_change_is_under_way(self):
        """Stores ask for an account's id under their own lock, and a deletion takes those locks: so it must not wait for one."""
        found = []
        with am._lock:
            thread = threading.Thread(target=lambda: found.extend([am.account_id("dana"), am.account_color("dana")]), daemon=True)
            thread.start()
            thread.join(5)
        self.assertEqual(len(found), 2)


if __name__ == "__main__":
    unittest.main(verbosity=1)
