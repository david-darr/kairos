"""2.4.0 two-step sign-in for Remote access (Designs/Two-factor/spec.md, host feature two_step_signin): recovery
codes shown once, stored as hashes, each used once; the app's code inside its window and never twice; tries left
after a wrong code, then the lockout's Retry-After; the Kairos computer itself asks too; 30 days on this browser
only when ticked; the routes 404 while the feature is off; a recovery code signs in, pairs the iPhone app (F68) and,
with the password, resets two-step sign-in (off, or a new authenticator; David, 2026-12-23), and confirms nothing else;
for five minutes after signing in with the very last one, that session may begin a new app's set-up with the password alone (F108).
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
        auth_manager._last_code_resets.clear()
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
        self.assertEqual((status["on"], status["recovery_left"]), (True, 10))
        self.assertNotIn("this_computer", status, "there is no exception for this computer to tell of")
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

    def test_the_kairos_computer_itself_asks_for_the_code_too(self):
        totp, codes = self.turn_on()
        for here in (HERE, ("::1", 1)):
            asked = self.sign_in(address=here)[1]
            self.assertEqual((asked.status_code, asked.headers.get("X-Kairos-Two-Step")), (401, "code"), "the password alone is not enough")
            self.assertNotIn(auth_routes.SESSION_COOKIE_NAME, asked.cookies)
        wrong = self.sign_in(address=HERE, totp_code="000000")[1]
        self.assertEqual((wrong.status_code, wrong.headers.get("X-Kairos-Tries-Left")), (401, "4"), "and its wrong codes count")
        self.assertEqual(self.sign_in(address=HERE, totp_code=self.next_code(totp))[1].status_code, 200)
        self.assertEqual(self.sign_in(address=HERE, recovery_code=codes[0])[1].status_code, 200)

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

    def test_off_and_on_again_in_an_older_kairos_ends_the_old_codes_and_browsers(self):
        """2.3.5 knows neither: turning two-step off there leaves both in the account's record."""
        totp, codes = self.turn_on()
        browser, _ = self.sign_in(totp_code=self.next_code(totp), remember_browser=True)
        self.assertEqual(self.sign_in(http=browser)[1].status_code, 200)
        user = auth_manager._users["users"]["david"]
        app = pyotp.TOTP(pyotp.random_base32())
        user.update(totp_secret=app.secret, totp_enabled=True)
        user.pop("totp_last_step", None)
        self.assertEqual(self.sign_in(http=browser)[1].status_code, 401, "trusted under the key that was turned off")
        self.assertEqual(self.sign_in(recovery_code=codes[0])[1].status_code, 401, "a code of the key that was turned off")
        self.assertEqual(auth_manager.recovery_codes_left("david"), 0, "none that work, so new ones are offered")
        self.assertEqual(self.sign_in(totp_code=self.next_code(app))[1].status_code, 200)

    def test_codes_and_browsers_kept_before_they_named_their_key_still_work(self):
        totp, codes = self.turn_on()
        browser, _ = self.sign_in(totp_code=self.next_code(totp), remember_browser=True)
        user = auth_manager._users["users"]["david"]
        user["recovery"].pop("key")
        for row in user["trusted_browsers"]:
            row.pop("key")
        self.assertEqual(self.sign_in(http=browser)[1].status_code, 200)
        self.assertEqual(self.sign_in(recovery_code=codes[0])[1].status_code, 200)

    def test_a_trusted_browser_renews_its_thirty_days_only_with_a_code_that_was_checked(self):
        totp, codes = self.turn_on()
        browser, _ = self.sign_in(totp_code=self.next_code(totp), remember_browser=True)
        rows = lambda: [(r["digest"], r["until"]) for r in auth_manager._users["users"]["david"]["trusted_browsers"]]
        kept, cookie = rows(), browser.cookies.get(auth_routes.TRUSTED_COOKIE)
        for sent in ({"totp_code": "000000"}, {"totp_code": "anything"}, {"totp_code": " "}, {"recovery_code": "AAAA-AAAA"}):
            auth_routes._login_by_address.clear()
            refused = self.sign_in(http=browser, remember_browser=True, **sent)[1]
            self.assertEqual((refused.status_code, auth_routes.TRUSTED_COOKIE in refused.cookies), (401, False), sent)
        alone = self.sign_in(http=browser, remember_browser=True)[1]
        self.assertEqual((alone.status_code, auth_routes.TRUSTED_COOKIE in alone.cookies), (200, False), "trusted, and not renewed")
        self.assertEqual((rows(), browser.cookies.get(auth_routes.TRUSTED_COOKIE)), (kept, cookie))
        for sent in ({"totp_code": self.next_code(totp)}, {"recovery_code": codes[0]}):
            before = len(rows())
            real = self.sign_in(http=browser, remember_browser=True, **sent)[1]
            self.assertEqual((real.status_code, auth_routes.TRUSTED_COOKIE in real.cookies), (200, True), "a real code renews it")
            self.assertEqual(len(rows()), before + 1)

    def test_new_codes_replace_the_old_and_need_the_password(self):
        totp, old = self.turn_on()
        self.assertEqual(self.desk.post("/api/auth/two-step/recovery-codes").status_code, 403)
        new = self.desk.post("/api/auth/two-step/recovery-codes", headers=self.proof(self.next_code(totp))).json()["recovery_codes"]
        self.assertEqual(self.sign_in(recovery_code=old[1])[1].status_code, 401)
        self.assertEqual(self.sign_in(recovery_code=new[1])[1].status_code, 200)

    def test_turning_it_off_takes_the_password_and_the_apps_code(self):
        totp, codes = self.turn_on()
        bad = self.desk.post("/api/auth/two-step/disable", json={"password": "wrong-password", "code": self.next_code(totp)})
        self.assertEqual(bad.status_code, 403)
        self.assertTrue(auth_manager.totp_enabled("david"))
        ok = self.desk.post("/api/auth/two-step/disable", json={"password": "first-password", "code": self.next_code(totp)})
        self.assertEqual(ok.json(), {"ok": True})
        self.assertFalse(auth_manager.totp_enabled("david"))
        self.assertEqual(auth_manager.recovery_codes_left("david"), 0, "the recovery codes stop working")
        self.assertEqual(self.sign_in()[1].status_code, 200)


class RecoveryCodeElsewhere(TwoStep):
    """F68: a recovery code pairs the iPhone app and signs in from another computer's Kairos (Reset below: the third thing)."""

    def phone_app(self, http=None, address=("testclient", 50000)):
        """The same signed-in browser, on the app with the pairing routes."""
        from routes import phone_app_routes
        app = FastAPI()
        app.include_router(auth_routes.router)
        app.include_router(phone_app_routes.router)
        made = TestClient(app, client=address)
        if http is not None:
            made.cookies.update(http.cookies)
        return made

    def confirm(self, http, password="first-password", purpose="pairing", **body):
        return http.post("/api/auth/reauth", json={"password": password, "purpose": purpose, **body})

    def refused_elsewhere(self, browser, proof, *more):
        """Every other action the password box guards here refuses this confirmation."""
        for method, path, body in [
                ("POST", "/api/auth/totp/disable", None), ("POST", "/api/auth/two-step/recovery-codes", None),
                ("POST", "/api/auth/password", {"new_password": "second-password"}),
                ("POST", "/api/auth/users", {"username": "eve", "password": "third-password", "is_admin": True}),
                ("DELETE", "/api/phone/devices/d_" + "0" * 24, None), *more]:
            answer = browser.request(method, path, headers=proof, json=body)
            self.assertEqual(answer.status_code, 403, f"{path}: {answer.text}")
            self.assertIn("Confirm your password", answer.json()["detail"], path)

    def left(self):
        return auth_manager.recovery_codes_left("david")

    def test_a_recovery_code_pairs_the_iphone_app_and_is_spent(self):
        _, codes = self.turn_on()
        browser = self.phone_app(self.desk)
        self.assertEqual(browser.get("/api/auth/status").json()["recovery_codes_left"], 10)
        confirmed = self.confirm(browser, recovery_code=" " + codes[0].lower().replace("-", " "))
        self.assertEqual(confirmed.status_code, 200, confirmed.text)
        self.assertEqual(self.left(), 9)
        self.assertEqual((confirmed.json()["recovery_used"], confirmed.json()["recovery_left"]), (True, 9))
        proof = {"X-Kairos-Reauth": confirmed.json()["proof"]}
        paired = browser.post("/api/phone/pair/start", headers=proof)
        self.assertEqual(paired.status_code, 200, paired.text)
        self.assertRegex(paired.json()["code"], r"^\d{6}$")
        self.assertEqual(browser.post("/api/phone/pair/start", headers=proof).status_code, 403, "one code pairs once")
        again = self.confirm(browser, recovery_code=codes[0])
        self.assertEqual(again.status_code, 403, "a used recovery code never confirms again")
        self.assertIn("recovery code", again.json()["detail"])
        self.assertEqual(self.left(), 9)

    def test_with_no_purpose_a_recovery_code_confirms_nothing_and_is_not_spent(self):
        totp, codes = self.turn_on()
        refused = self.confirm(self.desk, purpose=None, recovery_code=codes[0])
        self.assertEqual(refused.status_code, 403)
        self.assertEqual(self.confirm(self.desk, purpose="backup", recovery_code=codes[0]).status_code, 422, "no other purpose exists")
        self.assertIn("authenticator code", refused.json()["detail"])
        self.assertEqual(self.left(), 10)
        self.assertEqual(self.confirm(self.desk, purpose=None, totp_code=self.next_code(totp)).status_code, 200, "the app's code does, as before")

    def test_a_confirmation_made_with_a_recovery_code_opens_pairing_only(self):
        _, codes = self.turn_on()
        browser = self.phone_app(self.desk)
        proof = {"X-Kairos-Reauth": self.confirm(browser, recovery_code=codes[0]).json()["proof"]}
        self.refused_elsewhere(browser, proof, ("POST", "/api/auth/totp/enroll", None))
        self.assertTrue(auth_manager.totp_enabled("david"))
        self.assertEqual(browser.post("/api/phone/pair/start", headers=proof).status_code, 200, "it was for this")

    def test_a_pairing_code_made_with_a_recovery_code_is_for_an_iphone_never_a_mac(self):
        totp, codes = self.turn_on()
        browser, device = self.phone_app(self.desk), self.phone_app(address=REMOTE)

        def pairing(**second):
            proof = self.confirm(browser, **second).json()["proof"]
            return browser.post("/api/phone/pair/start", headers={"X-Kairos-Reauth": proof}).json()["code"]
        code = pairing(recovery_code=codes[0])
        mac = device.post("/api/phone/pair/claim", json={"code": code, "device_kind": "mac"})
        self.assertEqual(mac.status_code, 403, mac.text)
        self.assertNotIn("token", mac.json())
        phone = device.post("/api/phone/pair/claim", json={"code": code})
        self.assertEqual((phone.status_code, phone.json().get("device_kind")), (200, "phone"), phone.text)
        mac = device.post("/api/phone/pair/claim", json={"code": pairing(totp_code=self.next_code(totp)), "device_kind": "mac"})
        self.assertEqual((mac.status_code, mac.json().get("device_kind")), (200, "mac"), "with the app's code a Mac pairs as before")

    def test_a_wrong_password_never_spends_a_recovery_code(self):
        _, codes = self.turn_on()
        self.assertEqual(self.confirm(self.desk, password="not-it", recovery_code=codes[0]).status_code, 403)
        self.assertEqual(self.left(), 10)
        self.assertEqual(self.confirm(self.desk).status_code, 403, "the password alone is not enough")
        self.assertEqual(self.confirm(self.desk, recovery_code=codes[0]).status_code, 200)

    def test_wrong_recovery_codes_count_as_wrong_authenticator_codes_do(self):
        totp, codes = self.turn_on()
        far = self.phone_app(self.desk, address=REMOTE)
        for turn in range(auth_routes.LOGIN_TRIES_PER_ADDRESS):   # both kinds in one count
            sent = {"recovery_code": "AAAA-AAAA"} if turn % 2 else {"totp_code": "000000"}
            self.assertEqual(self.confirm(far, **sent).status_code, 403)
        locked = self.confirm(far, recovery_code=codes[0])
        self.assertEqual(locked.status_code, 429)
        self.assertGreater(int(locked.headers["Retry-After"]), 0)
        self.assertEqual(self.left(), 10, "a locked try spends nothing")

    def test_two_at_once_with_one_recovery_code_let_only_one_through(self):
        from concurrent.futures import ThreadPoolExecutor
        _, codes = self.turn_on()
        session = self.desk.cookies.get(auth_routes.SESSION_COOKIE_NAME)
        with ThreadPoolExecutor(4) as pool:
            proofs = list(pool.map(lambda _: auth_manager.reauthenticate("david", session, "first-password", None, codes[0]), range(4)))
        self.assertEqual(sum(bool(p) for p in proofs), 1)
        self.assertEqual(self.left(), 9)

    def desktop(self, address=REMOTE, **body):
        return self.phone_app(address=address).post("/api/phone/desktop/sign-in", json={
            "username": "david", "password": "first-password", "device_name": "Studio PC", **body})

    def test_another_computers_kairos_takes_a_recovery_code_once(self):
        _, codes = self.turn_on()
        self.assertEqual(self.desktop(recovery_code=codes[0]).json()["code"], "not_allowed")
        self.assertEqual(self.left(), 10, "a sign-in that could not happen spends nothing")
        auth_manager.set_desktop_sign_in("david", True)
        self.assertEqual(self.desktop(password="not-it", recovery_code=codes[0]).json()["code"], "wrong")
        self.assertEqual(self.left(), 10)
        self.assertEqual(self.desktop().json()["code"], "totp_required")
        signed = self.desktop(recovery_code=codes[0])
        self.assertEqual((signed.status_code, signed.json().get("device_kind")), (200, "desktop"), signed.text)
        self.assertEqual(self.left(), 9)
        self.assertEqual(self.desktop(recovery_code=codes[0]).json()["code"], "totp_wrong")

    def test_wrong_recovery_codes_on_another_computer_lock_like_wrong_codes(self):
        _, codes = self.turn_on()
        auth_manager.set_desktop_sign_in("david", True)
        for _ in range(auth_routes.LOGIN_TRIES_PER_ADDRESS):
            self.assertEqual(self.desktop(recovery_code="AAAA-AAAA").json()["code"], "totp_wrong")
        self.assertEqual(self.desktop(recovery_code=codes[0]).status_code, 429)
        self.assertEqual(self.sign_in(recovery_code=codes[0])[1].status_code, 429, "one budget with the sign-in page")
        self.assertEqual(self.left(), 10)

    def test_a_held_name_gets_in_with_the_password_and_a_recovery_code_and_a_wrong_password_spends_none(self):
        _, codes = self.turn_on()
        auth_manager.set_desktop_sign_in("david", True)
        for n in range(auth_routes.LOGIN_TRIES_PER_USERNAME):
            auth_routes._login_by_username.add(auth_routes._login_caller(
                type("R", (), {"client": type("C", (), {"host": "10.0.9.9"})(), "scope": {}})(), "david")[1])
        for ask in (lambda **b: self.desktop(address=("10.0.7.1", 1), **b), lambda **b: self.sign_in(address=("10.0.7.2", 1), **b)[1]):
            before = self.left()
            self.assertEqual(ask(password="not-it", recovery_code=codes[-1]).status_code, 429)
            self.assertEqual(self.left(), before, "a mistyped password does not burn the code")
            self.assertEqual(ask(recovery_code="AAAA-AAAA").status_code, 429)
            self.assertEqual(ask(recovery_code=codes.pop()).status_code, 200)
            self.assertEqual(self.left(), before - 1)

    def test_off_a_recovery_code_confirms_nothing(self):
        _, codes = self.turn_on()
        auth_manager.set_desktop_sign_in("david", True)
        self.on = False
        self.assertEqual(self.confirm(self.desk, recovery_code=codes[0]).status_code, 403)
        self.assertEqual(self.desktop(recovery_code=codes[0]).json()["code"], "totp_required")
        self.assertEqual(self.desk.get("/api/auth/status").json()["recovery_codes_left"], 0)
        self.assertEqual(self.left(), 10)


class Reset(RecoveryCodeElsewhere):
    """One recovery code and the password reset two-step sign-in: off, or a new authenticator (David, 2026-12-23)."""

    def setUp(self):
        super().setUp()
        from core import permissions
        self.kept = []
        p = patch.object(permissions, "record_event", side_effect=self.kept.append)
        p.start()
        self.addCleanup(p.stop)

    def off(self, http=None, password="first-password", **body):
        return (http or self.desk).post("/api/auth/two-step/disable", json={"password": password, **body})

    def start(self, code, http=None):
        """The new app's key, asked with the password and a recovery code."""
        http = http or self.desk
        confirmed = self.confirm(http, purpose="reset", recovery_code=code)
        self.assertEqual(confirmed.status_code, 200, confirmed.text)
        self.assertEqual(set(confirmed.json()), {"proof"}, "not spent yet, so it does not say so")
        answer = http.post("/api/auth/totp/enroll", headers={"X-Kairos-Reauth": confirmed.json()["proof"]})
        self.assertEqual(answer.status_code, 200, answer.text)
        return pyotp.TOTP(parse_qs(urlparse(answer.json()["provisioning_uri"]).query)["secret"][0])

    def finish(self, app, http=None):
        return (http or self.desk).post("/api/auth/totp/confirm", json={"code": app.now()})

    def trusted(self, totp):
        browser, ticked = self.sign_in(totp_code=self.next_code(totp), remember_browser=True)
        self.assertEqual(self.sign_in(http=browser)[1].status_code, 200, "a browser trusted for 30 days")
        return browser

    def logged(self, codes, log):
        """What was kept: one line, in words, with no code in it."""
        said = json.dumps(self.kept) + "".join(log.output)
        for code in codes:
            self.assertNotIn(code, said)
            self.assertNotIn(code.replace("-", ""), said)
        return [(row["decision"], row["by"]) for row in self.kept]

    def test_the_password_and_a_recovery_code_turn_it_off(self):
        totp, codes = self.turn_on()
        self.trusted(totp)
        with self.assertLogs(auth_routes.logger, "WARNING") as log:
            self.assertEqual(self.off(recovery_code=" " + codes[2].lower()).json(), {"ok": True})
        self.assertFalse(auth_manager.totp_enabled("david"))
        self.assertEqual((self.left(), auth_manager._users["users"]["david"].get("trusted_browsers")), (0, None))
        self.assertEqual(self.logged(codes, log), [("two-step sign-in: turned off with a recovery code", "david")])
        self.assertEqual(self.sign_in()[1].status_code, 200)

    def test_the_password_alone_or_a_code_alone_turns_nothing_off(self):
        _, codes = self.turn_on()
        for body in ({}, {"code": ""}, {"recovery_code": ""}, {"password": "", "recovery_code": codes[0]},
                     {"password": "not-it", "recovery_code": codes[0]}):
            auth_routes._reauth_by_address.clear()
            self.assertEqual(self.off(**body).status_code, 403, body)
        self.assertEqual(self.desk.post("/api/auth/two-step/disable", json={"recovery_code": codes[0]}).status_code, 422)
        self.assertEqual((auth_manager.totp_enabled("david"), self.left(), self.kept), (True, 10, []))

    def test_a_used_recovery_code_resets_nothing(self):
        _, codes = self.turn_on()
        self.assertEqual(self.sign_in(recovery_code=codes[0])[1].status_code, 200)
        self.assertEqual(self.off(recovery_code=codes[0]).status_code, 403)
        self.assertEqual(self.confirm(self.desk, purpose="reset", recovery_code=codes[0]).status_code, 403)
        self.assertTrue(auth_manager.totp_enabled("david"))

    def test_wrong_codes_for_a_reset_share_the_limit_of_every_other_wrong_code(self):
        _, codes = self.turn_on()
        far = self.phone_app(self.desk, address=REMOTE)
        for turn in range(auth_routes.LOGIN_TRIES_PER_ADDRESS):
            wrong = (lambda: self.off(far, recovery_code="AAAA-AAAA"), lambda: self.off(far, code="000000"),
                     lambda: self.confirm(far, purpose="reset", recovery_code="AAAA-AAAA"))[turn % 3]()
            self.assertEqual(wrong.status_code, 403)
        for locked in (self.off(far, recovery_code=codes[0]), self.confirm(far, purpose="reset", recovery_code=codes[0])):
            self.assertEqual(locked.status_code, 429)
            self.assertGreater(int(locked.headers["Retry-After"]), 0)
        self.assertEqual((auth_manager.totp_enabled("david"), self.left()), (True, 10))

    def test_a_new_app_ends_the_old_one_the_old_codes_and_the_trusted_browsers(self):
        totp, old = self.turn_on()
        browser = self.trusted(totp)
        app = self.start(old[0])
        with self.assertLogs(auth_routes.logger, "WARNING") as log:
            done = self.finish(app)
        new = done.json()["recovery_codes"]
        self.assertEqual((len(new), set(new) & set(old), self.left()), (10, set(), 10))
        self.assertEqual(self.logged(old + new, log), [("two-step sign-in: new authenticator app set up with a recovery code", "david")])
        self.assertEqual(self.sign_in(totp_code=self.next_code(totp))[1].status_code, 401, "the old app")
        auth_routes._login_by_address.clear()
        for code in old[:2]:
            self.assertEqual(self.sign_in(recovery_code=code)[1].status_code, 401, "an old code, used or not")
        self.assertEqual(self.sign_in(http=browser)[1].status_code, 401, "a browser trusted before asks again")
        self.assertEqual(self.sign_in(totp_code=self.next_code(app))[1].status_code, 200, "the new app")
        self.assertEqual(self.sign_in(recovery_code=new[0])[1].status_code, 200, "a new code")

    def test_given_up_halfway_the_old_app_and_even_the_last_code_still_work(self):
        totp, codes = self.turn_on()
        for code in codes[1:]:
            self.assertTrue(auth_manager.use_recovery_code("david", code))
        self.start(codes[0])
        wrong = self.desk.post("/api/auth/totp/confirm", json={"code": "000000"})
        self.assertEqual((wrong.status_code, self.left(), self.kept), (400, 1, []))
        self.assertEqual(self.sign_in(totp_code=self.next_code(totp))[1].status_code, 200, "the old app")
        self.assertEqual(self.finish(self.start(codes[0])).status_code, 200, "the same last code finishes a second start")

    def test_the_code_of_an_open_reset_used_elsewhere_ends_that_reset(self):
        totp, codes = self.turn_on()
        app = self.start(codes[0])
        self.assertEqual(self.sign_in(recovery_code=codes[0])[1].status_code, 200)
        self.assertEqual(self.finish(app).status_code, 400, "one code does one thing")
        self.assertEqual(self.sign_in(totp_code=self.next_code(totp))[1].status_code, 200, "nothing changed")

    def test_a_confirmation_for_a_reset_opens_the_new_app_only(self):
        _, codes = self.turn_on()
        browser = self.phone_app(self.desk)
        proof = {"X-Kairos-Reauth": self.confirm(browser, purpose="reset", recovery_code=codes[0]).json()["proof"]}
        self.refused_elsewhere(browser, proof, ("POST", "/api/phone/pair/start", None))
        self.assertEqual(browser.post("/api/auth/totp/enroll", headers=proof).status_code, 200, "it was for this")

    def test_changing_the_app_with_the_apps_own_code_keeps_the_recovery_codes(self):
        totp, codes = self.turn_on()
        uri = self.desk.post("/api/auth/totp/enroll", headers=self.proof(self.next_code(totp))).json()["provisioning_uri"]
        app = pyotp.TOTP(parse_qs(urlparse(uri).query)["secret"][0])
        self.assertEqual(self.finish(app).json(), {"ok": True})
        self.assertEqual((self.left(), self.kept), (10, []), "as before: no reset, nothing in the log")
        self.assertEqual(self.sign_in(recovery_code=codes[0])[1].status_code, 200)

    def test_off_a_recovery_code_resets_nothing(self):
        _, codes = self.turn_on()
        self.on = False
        self.assertEqual(self.off(recovery_code=codes[0]).status_code, 404)
        self.assertEqual(self.confirm(self.desk, purpose="reset", recovery_code=codes[0]).status_code, 403)
        self.assertEqual((auth_manager.totp_enabled("david"), self.left()), (True, 10))


class LastCode(Reset):
    """F108: signed in with the password and the very last recovery code, five minutes to begin a new app's set-up with
    the password alone, which may finish within five minutes of that password."""

    def all_but(self, codes, keep=1):
        for code in codes[keep:]:
            self.assertTrue(auth_manager.use_recovery_code("david", code))

    def last_sign_in(self, codes, address=REMOTE):
        self.all_but(codes)
        browser = self.phone_app(address=address)
        _, answer = self.sign_in(http=browser, recovery_code=codes[0])
        self.assertEqual(answer.status_code, 200, answer.text)
        self.assertEqual((answer.json()["recovery_left"], answer.json()["last_code_reset"]), (0, 300))
        return browser

    def ask(self, http, password="first-password", **body):
        auth_routes._reauth_by_address.clear()
        auth_routes._reauth_by_username.clear()
        return http.post("/api/auth/reauth", json={"password": password, "purpose": "reset", **body})

    def key(self, http):
        proof = self.ask(http)
        self.assertEqual(proof.status_code, 200, proof.text)
        answer = http.post("/api/auth/totp/enroll", headers={"X-Kairos-Reauth": proof.json()["proof"]})
        self.assertEqual(answer.status_code, 200, answer.text)
        return pyotp.TOTP(parse_qs(urlparse(answer.json()["provisioning_uri"]).query)["secret"][0])

    def seconds(self, http):
        return http.get("/api/auth/two-step").json()["last_code_reset"]

    def refused(self, http, why):
        self.assertEqual(self.seconds(http), 0, why)
        self.assertEqual(self.ask(http).status_code, 403, why)
        self.assertEqual(self.off(http).status_code, 403, why)
        self.assertTrue(auth_manager.totp_enabled("david"), why)

    def later(self, seconds):
        now = time.monotonic()
        return patch.object(auth_module.time, "monotonic", side_effect=lambda: now + seconds)

    def test_after_the_last_code_the_password_alone_connects_a_new_app(self):
        totp, codes = self.turn_on()
        browser = self.last_sign_in(codes)
        self.assertGreater(self.seconds(browser), 290)
        app = self.key(browser)
        with self.assertLogs(auth_routes.logger, "WARNING") as log:
            done = self.finish(app, browser)
        new = done.json()["recovery_codes"]
        self.assertEqual((len(new), self.left()), (10, 10))
        self.assertEqual(self.logged(codes + new, log), [("two-step sign-in: new authenticator app set up with the password, just after "
                                                           "signing in with the last recovery code", "david")])
        self.assertEqual(self.desk.get("/api/auth/two-step").status_code, 401, "the account's other sessions end, as at any reset")
        self.assertEqual(self.sign_in(totp_code=self.next_code(totp))[1].status_code, 401, "the old app")
        self.assertEqual(self.sign_in(totp_code=self.next_code(app))[1].status_code, 200, "the new app")
        self.refused(browser, "used once")

    def test_it_never_turns_two_step_off(self):
        totp, codes = self.turn_on()
        browser = self.last_sign_in(codes)
        for body in ({}, {"code": ""}, {"recovery_code": ""}, {"recovery_code": codes[0]}):
            auth_routes._reauth_by_address.clear()
            refused = self.off(browser, **body)
            self.assertEqual(refused.status_code, 403, body)
        proof = {"X-Kairos-Reauth": self.ask(browser).json()["proof"]}
        self.assertEqual(browser.post("/api/auth/totp/disable", headers=proof).status_code, 403)
        self.assertEqual((auth_manager.totp_enabled("david"), self.kept), (True, []))
        self.assertGreater(self.seconds(browser), 0, "and a new app may still be connected")
        self.assertEqual(self.off(browser, code=self.next_code(totp)).json(), {"ok": True}, "the app's own code does, as ever")

    def test_only_the_very_last_code_counts(self):
        _, codes = self.turn_on()
        self.all_but(codes, keep=2)
        browser, answer = self.sign_in(recovery_code=codes[0])
        self.assertEqual((answer.json()["recovery_left"], "last_code_reset" in answer.json()), (1, False))
        self.refused(browser, "one code is left to reset with")

    def test_only_a_sign_in_with_that_code_counts(self):
        totp, codes = self.turn_on()
        trusted = self.trusted(totp)
        browser = self.last_sign_in(codes)
        self.refused(self.desk, "a session from before")
        _, again = self.sign_in(http=trusted)
        self.assertEqual((again.status_code, "last_code_reset" in again.json()), (200, False))
        self.refused(trusted, "a browser trusted for 30 days")
        with_app, answer = self.sign_in(totp_code=self.next_code(totp))
        self.assertNotIn("last_code_reset", answer.json())
        self.refused(with_app, "the app's code, after the last recovery code went")
        self.assertGreater(self.seconds(browser), 0, "the one that did still may")

    def test_the_last_code_spent_elsewhere_gives_no_session_anything(self):
        """Pairing the iPhone app, or another computer's Kairos, with the last code is not a sign-in in a browser."""
        _, codes = self.turn_on()
        self.all_but(codes)
        paired = self.phone_app(self.desk)
        self.assertEqual(self.confirm(paired, recovery_code=codes[0]).status_code, 200)
        self.assertEqual(self.left(), 0)
        self.refused(self.desk, "the browser that paired a phone")
        self.assertEqual(auth_manager._last_code_resets, {})

    def test_another_computers_kairos_with_the_last_code_gets_nothing(self):
        _, codes = self.turn_on()
        self.all_but(codes)
        auth_manager.set_desktop_sign_in("david", True)
        self.assertEqual(self.desktop(recovery_code=codes[0]).status_code, 200)
        self.assertEqual((self.left(), auth_manager._last_code_resets), (0, {}))

    def test_it_is_that_one_session_and_not_what_a_page_says(self):
        _, codes = self.turn_on()
        browser = self.last_sign_in(codes)
        for claim in ({"last_code_reset": 300}, {"after_last_code": True}, {"recovery_code": ""}, {"totp_code": ""}):
            self.assertEqual(self.ask(self.desk, **claim).status_code, 403, claim)
        proof = {"X-Kairos-Reauth": self.ask(browser).json()["proof"]}
        self.assertEqual(self.desk.post("/api/auth/totp/enroll", headers=proof).status_code, 403, "its confirmation, in another session")

    def begun_late(self):
        """Signed in at 0:00, the password given and the key opened at 4:50."""
        _, codes = self.turn_on()
        browser = self.last_sign_in(codes)
        with self.later(290):
            self.assertIn(self.seconds(browser), range(1, 11))
            return browser, self.key(browser)

    def test_begun_in_time_it_may_finish_within_five_minutes_of_the_password(self):
        browser, app = self.begun_late()
        with self.later(540):
            self.assertEqual(self.finish(app, browser).status_code, 200, "begun at 4:50, confirmed at 9:00")
        self.assertEqual(self.left(), 10)

    def test_and_not_later(self):
        browser, app = self.begun_late()
        with self.later(591):
            over = self.finish(app, browser)
            self.assertEqual((over.status_code, over.json()["detail"]), (403, auth_routes.SET_UP_OVER), "begun at 4:50, confirmed at 9:51")
            self.refused(browser, "over")

    def test_opening_the_key_starts_no_new_minutes(self):
        _, codes = self.turn_on()
        browser = self.last_sign_in(codes)
        proof = {"X-Kairos-Reauth": self.ask(browser).json()["proof"]}
        with self.later(280):
            uri = browser.post("/api/auth/totp/enroll", headers=proof).json()["provisioning_uri"]
        app = pyotp.TOTP(parse_qs(urlparse(uri).query)["secret"][0])
        with self.later(302):
            self.assertEqual(self.finish(app, browser).status_code, 403, "the password was given at 0:00")

    def test_after_the_five_minutes_nothing_new_is_begun(self):
        _, codes = self.turn_on()
        browser = self.last_sign_in(codes)
        with self.later(290):
            app = self.key(browser)
            waiting = {"X-Kairos-Reauth": self.ask(browser).json()["proof"]}
        with self.later(301):
            self.assertEqual(browser.post("/api/auth/totp/enroll", headers=waiting).status_code, 403, "a second start at 5:01, with a password given before")
            self.assertEqual(self.ask(browser).json()["detail"], auth_routes.LAST_CODE_OVER)
            self.refused(browser, "over")
            self.assertEqual(self.finish(app, browser).status_code, 200, "the one that was begun is still good")

    def test_what_ends_a_set_up_that_was_begun(self):
        token = lambda http: http.cookies.get(auth_module.SESSION_COOKIE_NAME)
        endings = {
            "a new password": lambda http: auth_manager.change_password("david", "first-password", token(http)),
            "a sign-out": lambda http: self.assertEqual(http.post("/api/auth/logout").status_code, 200),
            "new recovery codes": lambda http: auth_manager.make_recovery_codes("david"),
            "new recovery codes, all used": lambda http: self.all_but(auth_manager.make_recovery_codes("david"), keep=0),
            "two-step turned off": lambda http: auth_manager.disable_totp("david", token(http)),
            "a restart": lambda http: (auth_manager._last_code_resets.clear(), auth_manager._fresh_proofs.clear(), auth_manager._totp_enrollments.clear()),
            "the feature off": lambda http: setattr(self, "on", False),
        }
        for what, end in endings.items():
            with self.subTest(what):
                self.setUp()
                self.on = True
                browser, app = self.begun_late()
                before = auth_manager._users["users"]["david"]["totp_secret"]
                end(browser)
                self.assertIn(self.finish(app, browser).status_code, (400, 401, 403))
                self.assertIn(auth_manager._users["users"]["david"]["totp_secret"], (before, None), "no new app")
        self.on = True

    def test_the_last_step_itself_looks_for_codes_and_two_step(self):
        """Even if a set-up were left open, it is not confirmed with codes there again or two-step off."""
        for change in ({"recovery": {"salt": "s", "codes": ["made-up"]}}, {"totp_enabled": False}):
            self.setUp()
            browser, app = self.begun_late()
            auth_manager._users["users"]["david"].update(change)
            self.assertEqual(self.finish(app, browser).status_code, 400, change)

    def test_two_sign_ins_at_once_with_the_last_code_give_it_to_one(self):
        from concurrent.futures import ThreadPoolExecutor
        _, codes = self.turn_on()
        self.all_but(codes)
        browsers = [self.phone_app(address=REMOTE) for _ in range(2)]
        with ThreadPoolExecutor(2) as pool:
            answers = list(pool.map(lambda http: self.sign_in(http=http, recovery_code=codes[0])[1], browsers))
        self.assertEqual(sorted(a.status_code for a in answers), [200, 401])
        self.assertEqual(sorted(bool(a.json().get("last_code_reset")) for a in answers), [False, True])
        won = next(http for http, a in zip(browsers, answers) if a.status_code == 200)
        self.assertEqual(list(auth_manager._last_code_resets), [won.cookies.get(auth_module.SESSION_COOKIE_NAME)])

    def test_given_up_halfway_it_can_be_started_again(self):
        totp, codes = self.turn_on()
        browser = self.last_sign_in(codes)
        self.key(browser)
        self.assertEqual(browser.post("/api/auth/totp/confirm", json={"code": "000000"}).status_code, 400)
        self.assertEqual(self.finish(self.key(browser), browser).status_code, 200)

    def test_the_password_is_asked_and_wrong_ones_are_counted(self):
        _, codes = self.turn_on()
        browser = self.last_sign_in(codes)
        for turn in range(auth_routes.LOGIN_TRIES_PER_ADDRESS):
            wrong = self.off(browser, password="not-it") if turn % 2 else \
                browser.post("/api/auth/reauth", json={"password": "not-it", "purpose": "reset"})
            self.assertEqual((wrong.status_code, wrong.json()["detail"]), (403, "Check your password and code." if turn % 2 else "Check your password."))
        self.assertEqual(browser.post("/api/auth/reauth", json={"password": "first-password", "purpose": "reset"}).status_code, 429)
        self.assertEqual(self.off(browser).status_code, 429)
        self.assertTrue(auth_manager.totp_enabled("david"))

    def test_nothing_else_gets_easier(self):
        _, codes = self.turn_on()
        browser = self.last_sign_in(codes)
        for purpose in (None, "pairing"):
            auth_routes._reauth_by_address.clear()
            self.assertEqual(browser.post("/api/auth/reauth", json={"password": "first-password", "purpose": purpose}).status_code, 403, purpose)
        auth_routes._reauth_by_address.clear()
        self.refused_elsewhere(browser, {"X-Kairos-Reauth": self.ask(browser).json()["proof"]}, ("POST", "/api/phone/pair/start", None),
                               ("POST", "/api/auth/two-step/recovery-codes", None), ("POST", "/api/auth/totp/disable", None))

    def test_a_wrong_code_beside_the_password_is_a_wrong_code(self):
        _, codes = self.turn_on()
        browser = self.last_sign_in(codes)
        self.assertEqual(self.ask(browser, totp_code="000000").status_code, 403)
        self.assertEqual(self.ask(browser, recovery_code="AAAA-AAAA").status_code, 403)
        self.assertEqual(self.off(browser, code="000000").status_code, 403)
        self.assertTrue(auth_manager.totp_enabled("david"))

    def test_a_sign_out_or_a_new_password_ends_it(self):
        totp, codes = self.turn_on()
        browser = self.last_sign_in(codes)
        token = browser.cookies.get(auth_module.SESSION_COOKIE_NAME)
        self.assertIn(token, auth_manager._last_code_resets)
        self.assertEqual(browser.post("/api/auth/logout").status_code, 200)
        self.assertEqual(auth_manager._last_code_resets, {}, "a sign-out")
        fresh = auth_manager.make_recovery_codes("david")
        browser = self.last_sign_in(fresh)
        app = self.key(browser)
        auth_manager.change_password("david", "second-password", browser.cookies.get(auth_module.SESSION_COOKIE_NAME))
        self.assertEqual((auth_manager._last_code_resets, self.seconds(browser)), ({}, 0), "a new password, in that very session")
        self.assertEqual(self.finish(app, browser).status_code, 400, "and a reset begun before it")
        self.assertEqual(self.ask(browser, password="second-password").status_code, 403)

    def test_new_recovery_codes_end_the_need_for_it(self):
        _, codes = self.turn_on()
        browser = self.last_sign_in(codes)
        fresh = auth_manager.make_recovery_codes("david")
        self.refused(browser, "there is a code to reset with again")
        self.all_but(fresh, keep=0)
        self.refused(browser, "and it does not come back once those are used (AI1)")

    def test_a_held_name_that_gets_in_with_the_last_code_may_too(self):
        _, codes = self.turn_on()
        self.all_but(codes)
        for _ in range(auth_routes.LOGIN_TRIES_PER_USERNAME):
            auth_routes._login_by_username.add("david")
        browser, answer = self.sign_in(recovery_code=codes[0])
        self.assertEqual((answer.status_code, answer.json().get("last_code_reset")), (200, 300), answer.text)
        self.assertEqual(self.ask(browser).status_code, 200)

    def test_the_kairos_computer_asks_for_the_code_like_any_other(self):
        _, codes = self.turn_on()
        here = self.phone_app(address=HERE)
        self.assertEqual(self.sign_in(http=here)[1].status_code, 401)
        self.refused(self.desk, "the computer itself, with no such sign-in")

    def test_with_the_feature_off_it_is_not_there(self):
        _, codes = self.turn_on()
        browser = self.last_sign_in(codes)
        self.on = False
        self.assertEqual(self.ask(browser).status_code, 403)
        self.assertEqual(self.off(browser).status_code, 404)
        self.assertTrue(auth_manager.totp_enabled("david"))


class Off(TwoStep):
    on = False

    def test_off_the_routes_are_not_found_and_sign_in_is_as_before(self):
        totp, codes = self.turn_on()
        self.assertIsNone(codes, "no recovery codes while the feature is off")
        self.assertEqual(self.desk.get("/api/auth/two-step").status_code, 404)
        self.assertEqual(self.sign_in(address=HERE)[1].status_code, 401, "today the computer itself asks too")
        self.assertEqual(self.sign_in(totp_code=self.next_code(totp))[1].status_code, 200)


for name in [n for n in dir(TwoStep) if n.startswith("test_")]:     # the other classes run only their own tests
    setattr(Off, name, None)
    setattr(RecoveryCodeElsewhere, name, None)
for name in [n for n in vars(RecoveryCodeElsewhere) if n.startswith("test_")]:
    if name not in vars(Reset):
        setattr(Reset, name, None)
for name in [n for n in vars(Reset) if n.startswith("test_")]:
    if name not in vars(LastCode):
        setattr(LastCode, name, None)


if __name__ == "__main__":
    unittest.main(verbosity=2)
