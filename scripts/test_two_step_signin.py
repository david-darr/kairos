"""2.4.0 two-step sign-in for Remote access (Designs/Two-factor/spec.md, host feature two_step_signin, off): recovery
codes shown once, stored as hashes, each used once; the app's code inside its window and never twice; tries left
after a wrong code, then the lockout's Retry-After; the Kairos computer itself never asks; 30 days on this browser
only when ticked; turning it off with the password and a code; the routes 404 while the feature is off.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_two_step_signin.py"""
import json
import os
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.tab_test_support import TemporaryDirectory

_DATA = TemporaryDirectory(prefix=".tab-test-two-step-", dir=str(Path(__file__).resolve().parent))
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["AUTH_ENABLED"] = "true"

import pyotp  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from core import auth as auth_module, host_features  # noqa: E402
from core.auth import auth_manager  # noqa: E402
from routes import auth_routes  # noqa: E402

REMOTE = ("10.0.4.1", 1)
HERE = ("127.0.0.1", 1)


def client(address=("testclient", 50000)):
    app = FastAPI()
    app.include_router(auth_routes.router)
    return TestClient(app, client=address)


class TwoStep(unittest.TestCase):
    on = True

    def setUp(self):
        auth_manager._users = {"users": {}}
        auth_manager._sessions = {}
        auth_manager._resets = {}
        auth_manager._fresh_proofs.clear()
        auth_manager._totp_enrollments.clear()
        auth_manager._recovery_pending.clear()
        for limit in (auth_routes._login_by_address, auth_routes._login_by_username, auth_routes._reauth_by_address,
                      auth_routes._reauth_by_username):
            limit.clear()
        real = host_features.enabled
        p = patch.object(host_features, "enabled",
                         side_effect=lambda name: self.on if name == "two_step_signin" else real(name))
        p.start()
        self.addCleanup(p.stop)
        self.desk = client()
        self.assertEqual(self.desk.post("/api/auth/setup", json={"username": "david", "password": "first-password"}).status_code, 200)

    def proof(self, code=None):
        r = self.desk.post("/api/auth/reauth", json={"password": "first-password", "totp_code": code})
        self.assertEqual(r.status_code, 200, r.text)
        return {"X-Kairos-Reauth": r.json()["proof"]}

    def turn_on(self):
        uri = self.desk.post("/api/auth/totp/enroll", headers=self.proof()).json()["provisioning_uri"]
        totp = pyotp.TOTP(parse_qs(urlparse(uri).query)["secret"][0])
        body = self.desk.post("/api/auth/totp/confirm", json={"code": totp.now()}).json()
        return totp, body.get("recovery_codes")

    def next_code(self, totp):
        auth_manager._users["users"]["david"].pop("totp_last_step", None)     # as if the next 30 seconds came
        return totp.now()

    def sign_in(self, address=REMOTE, http=None, **body):
        http = http or client(address)
        return http, http.post("/api/auth/login", json={"username": "david", "password": "first-password", **body})

    def test_set_up_shows_ten_recovery_codes_once_and_keeps_only_hashes(self):
        totp, codes = self.turn_on()
        self.assertEqual(len(codes), 10)
        self.assertTrue(all(len(c) == 9 and c[4] == "-" for c in codes))
        stored = json.dumps(auth_manager._users)
        self.assertFalse(any(c.replace("-", "") in stored for c in codes), "only hashes are stored")
        status = self.desk.get("/api/auth/two-step").json()
        self.assertEqual((status["on"], status["recovery_left"], status["this_computer"]), (True, 10, False))
        self.assertIsInstance(status["since"], float)

    def test_a_recovery_code_works_once_in_any_case_or_spacing(self):
        totp, codes = self.turn_on()
        messy = " " + codes[0].lower().replace("-", " ") + " "
        _, first = self.sign_in(recovery_code=messy)
        self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual((first.json()["recovery_used"], first.json()["recovery_left"]), (True, 9))
        _, again = self.sign_in(recovery_code=codes[0])
        self.assertEqual(again.status_code, 401, "a used recovery code never works again")

    def test_the_apps_code_inside_its_window_and_never_twice(self):
        totp, _ = self.turn_on()
        code = self.next_code(totp)
        self.assertEqual(self.sign_in(totp_code=code)[1].status_code, 200)
        self.assertEqual(self.sign_in(totp_code=code)[1].status_code, 401, "a replayed code is refused")
        auth_manager._users["users"]["david"].pop("totp_last_step", None)
        previous = totp.at(time.time() - 30)
        self.assertEqual(self.sign_in(totp_code=previous)[1].status_code, 200, "the step before still counts")
        auth_manager._users["users"]["david"].pop("totp_last_step", None)
        old = totp.at(time.time() - 90)
        if old not in (totp.now(), previous):
            self.assertEqual(self.sign_in(totp_code=old)[1].status_code, 401, "older than the window")

    def test_wrong_codes_count_down_then_lock_with_retry_after(self):
        self.turn_on()
        missing = self.sign_in()[1]
        self.assertEqual((missing.status_code, missing.headers.get("X-Kairos-Tries-Left")), (401, None),
                         "the password alone is not a wrong try")
        lefts = []
        for _ in range(auth_routes.LOGIN_TRIES_PER_ADDRESS):
            r = self.sign_in(totp_code="000000")[1]
            lefts.append(r.headers.get("X-Kairos-Tries-Left"))
        self.assertEqual(lefts[-2:], ["1", "0"])
        locked = self.sign_in(totp_code="111111")[1]
        self.assertEqual(locked.status_code, 429)
        self.assertGreater(int(locked.headers["Retry-After"]), 0)

    def test_the_kairos_computer_itself_never_asks_for_a_code(self):
        self.turn_on()
        self.assertEqual(self.sign_in(address=HERE)[1].status_code, 200)
        with patch.object(auth_routes.remote_tunnel, "is_tunnel", return_value=True):
            self.assertEqual(self.sign_in(address=HERE)[1].status_code, 401, "the public address arrives on loopback")

    def test_thirty_days_on_this_browser_only_when_ticked(self):
        totp, _ = self.turn_on()
        browser, first = self.sign_in(totp_code=self.next_code(totp))
        self.assertNotIn(auth_routes.TRUSTED_COOKIE, first.cookies, "off unless ticked")
        browser, ticked = self.sign_in(http=browser, totp_code=self.next_code(totp), remember_browser=True)
        self.assertIn(auth_routes.TRUSTED_COOKIE, ticked.cookies)
        self.assertEqual(self.sign_in(http=browser)[1].status_code, 200, "the trusted browser is not asked")
        self.assertEqual(self.sign_in()[1].status_code, 401, "another browser still is")
        record = auth_manager._users["users"]["david"]["trusted_browsers"][0]
        record["until"] = time.time() - 1
        self.assertEqual(self.sign_in(http=browser)[1].status_code, 401, "after 30 days it asks again")

    def test_new_codes_replace_the_old_and_need_the_password(self):
        totp, old = self.turn_on()
        self.assertEqual(self.desk.post("/api/auth/two-step/recovery-codes").status_code, 403)
        new = self.desk.post("/api/auth/two-step/recovery-codes", headers=self.proof(self.next_code(totp))).json()["recovery_codes"]
        self.assertEqual(self.sign_in(recovery_code=old[1])[1].status_code, 401)
        self.assertEqual(self.sign_in(recovery_code=new[1])[1].status_code, 200)

    def test_turning_it_off_takes_the_password_and_a_code(self):
        totp, codes = self.turn_on()
        bad = self.desk.post("/api/auth/two-step/disable", json={"password": "wrong-password", "code": self.next_code(totp)})
        self.assertEqual(bad.status_code, 403)
        self.assertTrue(auth_manager.totp_enabled("david"))
        ok = self.desk.post("/api/auth/two-step/disable", json={"password": "first-password", "code": codes[3]})
        self.assertEqual(ok.json(), {"ok": True})
        self.assertFalse(auth_manager.totp_enabled("david"))
        self.assertEqual(auth_manager.recovery_codes_left("david"), 0, "the recovery codes stop working")
        self.assertEqual(self.sign_in()[1].status_code, 200)


class Off(TwoStep):
    on = False

    def test_off_the_routes_are_not_found_and_sign_in_is_as_before(self):
        totp, codes = self.turn_on()
        self.assertIsNone(codes, "no recovery codes while the feature is off")
        self.assertEqual(self.desk.get("/api/auth/two-step").status_code, 404)
        self.assertEqual(self.sign_in(address=HERE)[1].status_code, 401, "today the computer itself asks too")
        self.assertEqual(self.sign_in(totp_code=self.next_code(totp))[1].status_code, 200)


for name in [n for n in dir(TwoStep) if n.startswith("test_")]:     # the Off class runs only its own test
    setattr(Off, name, None)


if __name__ == "__main__":
    unittest.main(verbosity=2)
