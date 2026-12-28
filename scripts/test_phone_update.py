"""Restart to update from the paired iPhone (host feature phone_update_restart; routes/remote_update_routes.py). The real app
on a throwaway folder; nothing is downloaded, installed or restarted. What this proves: a phone token alone is never enough,
the account's own password (and two-step code) is, only for an admin's phone, under the same wrong-try limits as confirming a
password in the browser; and nothing else on the never-from-a-phone list opened because of it.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_phone_update.py
"""
import sys
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import test_phone_api as base  # noqa: E402
from core import host_features, phone_devices, phone_tab_routing  # noqa: E402
from core.auth import auth_manager  # noqa: E402
from routes import auth_routes  # noqa: E402
from services import chat_live, remote_update  # noqa: E402

PATH, AWAY = "/api/phone/update", ("100.64.0.9", 1)
TOKENS = {}


def setUpModule():
    base.setUpModule()
    for name in ("ana", "ben"):
        TOKENS[name] = base.pair(name)[0]


tearDownModule = base.tearDownModule


class PhoneUpdate(unittest.TestCase):
    def setUp(self):
        base.reset_limits()
        self.addCleanup(base.reset_limits)
        flags = patch.dict(host_features.FEATURES, {"phone_update_restart": True, "remote_update": True})
        flags.start()
        self.addCleanup(flags.stop)
        remote_update._ready.update(version=None, heard=0.0)
        remote_update._request.update(version=None, at=0.0)
        self.assertIsNone(remote_update.from_shell("9.9.0"))

    def phone(self, name="ana", address=AWAY):
        return base.phone(TOKENS[name], address)

    def ask(self, name="ana", address=AWAY, version="9.9.0", **body):
        return self.phone(name, address).post(PATH, json={"version": version, **body})

    def test_an_admins_phone_restarts_with_the_accounts_password(self):
        state = self.phone().get(PATH).json()
        self.assertEqual((state["ready"], state["requested"], state["busy"], state["two_step"]), ("9.9.0", None, [], False))
        reply = self.ask(password=base.PASSWORDS["ana"])
        self.assertEqual((reply.status_code, reply.json()), (200, {"ok": True, "version": "9.9.0"}))
        self.assertEqual(self.phone().get(PATH).json()["requested"], "9.9.0")
        self.assertEqual(remote_update.from_shell("9.9.0"), "9.9.0", "the shell is told, once")
        self.assertIsNone(remote_update.from_shell("9.9.0"))

    def test_the_token_alone_is_never_enough(self):
        for body, status in (({}, 422), ({"password": ""}, 422), ({"password": "wrong-password"}, 403), ({"password": base.PASSWORDS["ben"]}, 403)):
            self.assertEqual(self.ask(**body).status_code, status, body)
        proof = base.proof("ana")   # a proof made in a browser belongs to that browser
        self.assertEqual(self.phone().post(PATH, json={"version": "9.9.0"}, headers=proof).status_code, 422)
        self.assertIsNone(remote_update.requested())
        self.assertIsNone(remote_update.from_shell("9.9.0"))
        self.assertEqual(self.ask(password=base.PASSWORDS["ana"]).status_code, 200)
        self.assertEqual(self.ask(password="wrong-password").status_code, 403, "a right password is not remembered for the next time")

    def test_two_step_sign_in_needs_its_code_too_and_a_code_works_once(self):
        with patch.object(auth_manager, "totp_enabled", return_value=True), \
                patch.object(auth_manager, "verify_totp", side_effect=lambda user, code: (user, code) == ("ana", "123456")):
            self.assertTrue(self.phone().get(PATH).json()["two_step"])
            missing, wrong = self.ask(password=base.PASSWORDS["ana"]), self.ask(password=base.PASSWORDS["ana"], totp_code="000000")
            guess = self.ask(password="wrong-password", totp_code="123456")
            self.assertEqual([r.status_code for r in (missing, wrong, guess)], [403] * 3)
            self.assertEqual(missing.json(), guess.json(), "the answer does not say which part was wrong")
            self.assertIsNone(remote_update.requested())
            self.assertEqual(self.ask(password=base.PASSWORDS["ana"], totp_code="123456").status_code, 200)

    def test_wrong_tries_share_the_browsers_limits_even_sent_together(self):
        limit = auth_routes.LOGIN_TRIES_PER_USERNAME
        with ThreadPoolExecutor(4) as pool:
            statuses = list(pool.map(lambda n: self.ask(address=(f"100.64.1.{n}", 1), password=f"wrong-{n}").status_code, range(limit + 4)))
        self.assertEqual((statuses.count(403), statuses.count(429)), (limit, 4))
        locked = self.ask(password=base.PASSWORDS["ana"])
        self.assertEqual((locked.status_code, locked.json()["detail"]), (429, auth_routes.LOGIN_LOCKED))
        self.assertGreater(int(locked.headers["retry-after"]), 0)
        self.assertIsNone(remote_update.requested())
        away = base.browser("ana", ("100.64.2.1", 1))
        self.assertEqual(away.post("/api/auth/reauth", json={"password": base.PASSWORDS["ana"]}).status_code, 429, "one count for both ways")

    def test_a_refusal_for_another_reason_spends_no_try(self):
        with patch.object(chat_live, "running_count", return_value=1):
            busy = self.ask(password="wrong-password")
        self.assertEqual(busy.status_code, 409)
        self.assertIn("1 chat reply is being written", busy.json()["detail"])
        self.assertEqual(self.ask(version="9.9.1", password="wrong-password").status_code, 409)
        self.assertEqual(auth_routes._reauth_by_address.count(auth_routes.try_limits.address_key(AWAY[0])), 0)

    def test_work_that_starts_while_the_password_is_checked_stops_it(self):
        with patch.object(chat_live, "running_count", side_effect=[0, 1]):
            self.assertEqual(self.ask(password=base.PASSWORDS["ana"]).status_code, 409)
        self.assertIsNone(remote_update.requested())

    def test_only_an_admins_paired_phone(self):
        self.assertEqual(self.phone("ben").get(PATH).status_code, 403)
        self.assertEqual(self.ask("ben", password=base.PASSWORDS["ben"]).status_code, 403, "a member, with their own password")
        self.assertEqual(self.ask("ben", password=base.PASSWORDS["ana"]).status_code, 403)
        body = {"version": "9.9.0", "password": base.PASSWORDS["ana"]}
        self.assertEqual(base.browser().post(PATH, json=body).status_code, 401, "nobody signed in")
        self.assertEqual(base.phone("kph_made-up", AWAY).post(PATH, json=body).status_code, 401)
        self.assertEqual(base.BROWSERS["ana"].post(PATH, json=body).status_code, 403, "a browser has its own way")
        real = phone_devices.device_for
        for kind in ("mac", "desktop"):
            with patch.object(phone_devices, "device_for", lambda request, kind=kind: {**real(request), "kind": kind}):
                self.assertEqual(self.ask(password=base.PASSWORDS["ana"]).status_code, 403, kind)
        self.assertIsNone(remote_update.requested())

    def test_off_by_default_and_off_is_not_there(self):
        source = (Path(host_features.__file__)).read_text(encoding="utf-8")
        self.assertIn('"phone_update_restart": False,', source)
        for flag in ("phone_update_restart", "remote_update"):
            with patch.dict(host_features.FEATURES, {flag: False}):
                self.assertEqual(self.phone().get(PATH).status_code, 404, flag)
                self.assertEqual(self.ask(password=base.PASSWORDS["ana"]).status_code, 404, flag)
        self.assertIsNone(remote_update.requested())

    def test_nothing_else_opened_to_a_phone(self):
        phone = self.phone()
        self.assertEqual(self.ask(password=base.PASSWORDS["ana"]).status_code, 200)
        remote_update._request.update(version=None, at=0.0)
        self.assertEqual(phone.get("/api/update/status").status_code, 403)
        self.assertEqual(phone.post("/api/update/restart", json={"version": "9.9.0"}).status_code, 403)
        self.assertIsNone(remote_update.requested())
        for method, path in (("POST", "/api/system/wipe"), ("GET", "/api/system/backup"), ("GET", "/api/auth/users"), ("GET", "/api/remote"),
                             ("POST", "/api/phone/pair/start"), ("POST", "/api/phone/push/relay"), ("GET", "/api/browse/passwords")):
            self.assertEqual(phone.request(method, path).status_code, 403, path)
        mine = [pattern for methods, pattern in phone_devices.DEVICE_ADMIN if pattern.fullmatch(PATH)]
        self.assertEqual(len(mine), 2, "GET and POST")
        paths = {route.path for route in phone_tab_routing.route_catalog(base.kairos.app)}
        for pattern in mine:
            self.assertEqual([path for path in paths if pattern.fullmatch(path)], [PATH])
        for method in ("PUT", "PATCH", "DELETE"):
            self.assertFalse(phone_devices.device_may_admin(PATH, method))
        for path in (PATH + "/x", PATH + "s", "/api/phone/update/../restart"):
            self.assertFalse(phone_devices.device_may_admin(path, "POST"), path)


if __name__ == "__main__":
    unittest.main()
