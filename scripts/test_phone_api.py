"""The Kairos iPhone app's side of the desktop (specs/phone-api.md): pairing with a six-digit code, signing in
with the device token on ordinary routes, on the live stream and on a websocket, isolation between two
accounts, unpairing, what a phone token may never do, Home at a glance, a ring's state, and native push
through a local stand-in for the push relay that checks every signature the way the real relay does.

Runs the real app against a throwaway data folder. Nothing here reaches a running Kairos, Apple or the internet.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_phone_api.py
"""
import asyncio
import contextlib
import hashlib
import hmac
import json
import logging
import os
import re
import sqlite3
import sys
import tempfile
import threading
import time
import unittest
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.tab_test_support import TemporaryDirectory

_DATA = TemporaryDirectory(prefix="kairos-phone-api-", dir=tempfile.gettempdir())  # the app holds its databases open at exit
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(_DATA.name) / "vault")
os.environ["AUTH_ENABLED"] = "true"
(Path(_DATA.name) / "vault").mkdir(parents=True, exist_ok=True)

import anyio.from_thread  # noqa: E402
import httpx  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import app as kairos  # noqa: E402
from core import accounts, host_features, middleware, mobile_activity, phone_devices, phone_push  # noqa: E402
from core import settings as settings_store  # noqa: E402
from core.auth import SESSION_COOKIE_NAME, auth_manager  # noqa: E402
from routes import auth_routes  # noqa: E402
from services import mobile_notifications, rings  # noqa: E402

PASSWORDS = {"ana": "ana-password-1", "ben": "ben-password-2"}
WRONG = {"detail": "That code is not right or has expired."}
TOO_MANY = {"detail": "Too many tries. Make a new code on your desktop."}
APNS, APNS2, VOIP = "a1" * 32, "b2" * 32, "c3" * 32
ACTIVITY_TOKEN = "d4" * 40
_LOOP = contextlib.ExitStack()
_PORTAL = None


class Client(TestClient):
    """A TestClient on the suite's one event loop. A plain one starts a new loop for every request, and on Windows
    each loop is a loopback TCP pair left in TIME_WAIT: about 600 a run here, part of the port pool that parallel
    test runs used up, failing this suite with WinError 10055 (routine-flake, 2026-12-02). The app's lifespan is not
    run, as before."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.portal = _PORTAL


def browser(name=None, address=("testclient", 50000)) -> "Client":
    client = Client(kairos.app, client=address)
    if name:
        r = client.post("/api/auth/login", json={"username": name, "password": PASSWORDS[name]})
        assert r.status_code == 200, r.text
    return client


def phone(token, address=("testclient", 50000)) -> "Client":
    return Client(kairos.app, headers={"Authorization": f"Bearer {token}"}, client=address)


def proof(name):
    reply = BROWSERS[name].post("/api/auth/reauth", json={"password": PASSWORDS[name]})
    assert reply.status_code == 200
    return {"X-Kairos-Reauth": reply.json()["proof"]}


def pair(name, **device):
    """Pair a phone for an account the way a person does: a code from the signed-in app, claimed with no sign-in."""
    started = BROWSERS[name].post("/api/phone/pair/start", headers=proof(name))
    assert started.status_code == 200, started.text
    body = {"code": started.json()["code"], "device_name": "iPhone", "device_model": "iPhone17,1", "app_version": "0.1.0", **device}
    claimed = Client(kairos.app).post("/api/phone/pair/claim", json=body)
    assert claimed.status_code == 200, claimed.text
    return claimed.json()["token"], claimed.json()["device_id"]


def reset_limits():
    phone_devices._codes.clear()
    phone_devices._claim_tries.clear()
    auth_routes._login_by_address.clear()
    auth_routes._login_by_username.clear()
    auth_routes._reauth_by_address.clear()
    auth_routes._reauth_by_username.clear()


BROWSERS = {}


def setUpModule():
    global _PORTAL
    _PORTAL = _LOOP.enter_context(anyio.from_thread.start_blocking_portal())
    auth_manager._users = {"users": {}}
    auth_manager._sessions = {}
    setup = Client(kairos.app)
    assert setup.post("/api/auth/setup", json={"username": "ana", "password": PASSWORDS["ana"]}).status_code == 200
    assert setup.post("/api/auth/users", json={"username": "ben", "password": PASSWORDS["ben"]}).status_code == 200
    BROWSERS["ana"], BROWSERS["ben"] = browser("ana"), browser("ben")


def tearDownModule():
    _LOOP.close()
    # Let the throwaway folder go on Windows: the stores and log files the app holds open.
    from services.content_studio import close_all
    close_all()
    from core import bot_rooms_store
    bot_rooms_store.close()
    for logger in [logging.getLogger()] + [logging.getLogger(n) for n in logging.root.manager.loggerDict]:
        for handler in list(getattr(logger, "handlers", [])):
            if isinstance(handler, logging.FileHandler):
                handler.close()
                logger.removeHandler(handler)


class Base(unittest.TestCase):
    def setUp(self):
        reset_limits()
        self.addCleanup(reset_limits)


# -- pairing --------------------------------------------------------------------------------------------------

class Pairing(Base):
    def start(self, name="ana"):
        r = BROWSERS[name].post("/api/phone/pair/start", headers=proof(name))
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()

    def claim(self, code, address=("testclient", 50000), **extra):
        return Client(kairos.app, client=address).post("/api/phone/pair/claim", json={"code": code, **extra})

    def test_a_code_is_six_digits_for_ten_minutes_and_only_a_signed_in_browser_makes_one(self):
        self.assertEqual(Client(kairos.app).post("/api/phone/pair/start").status_code, 401)
        started = self.start()
        self.assertRegex(started["code"], r"^[0-9]{6}$")
        self.assertRegex(started["expires_at"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$")
        left = time.mktime(time.strptime(started["expires_at"], "%Y-%m-%dT%H:%M:%SZ")) - time.mktime(time.gmtime())
        self.assertTrue(590 <= left <= 601, left)
        self.assertIsNone(started["address"], "remote access is off in this test")
        with patch("core.remote_access.current_url", return_value="https://example-host:8422"):
            self.assertEqual(self.start()["address"], "https://example-host:8422")

    def test_pairing_carries_the_address_list_and_identity_to_the_phone(self):
        listed = [{"kind": "cloudflare", "url": "https://example.kairos-agents.com"}]
        with patch("core.phone_addresses.addresses", return_value=listed):
            started = self.start()
            self.assertEqual(started["addresses"], listed)
            self.assertIn("address", started, "the single address stays for older apps")
            claimed = self.claim(started["code"], device_name="iPhone").json()
        self.assertEqual(claimed["addresses"], listed)
        self.assertEqual(claimed["identity"], started["identity"])
        self.assertRegex(started["identity"]["install"], r"^[0-9a-f]{64}$")

    def test_pair_start_refuses_a_session_without_one_time_fresh_proof(self):
        browser = BROWSERS["ana"]
        self.assertEqual(browser.post("/api/phone/pair/start").status_code, 403)
        headers = proof("ana")
        self.assertEqual(browser.post("/api/phone/pair/start", headers=headers).status_code, 200)
        self.assertEqual(browser.post("/api/phone/pair/start", headers=headers).status_code, 403)

    def test_a_request_from_another_site_cannot_make_a_code(self):
        r = BROWSERS["ana"].post("/api/phone/pair/start", headers={"Origin": "https://evil.example"})
        self.assertEqual(r.status_code, 403)
        r = BROWSERS["ana"].post("/api/phone/pair/start", headers={"Sec-Fetch-Site": "cross-site"})
        self.assertEqual(r.status_code, 403)
        self.assertFalse(phone_devices.pairing_waiting("ana"))

    def test_claiming_answers_the_token_once_and_only_its_hash_is_kept(self):
        code = self.start()["code"]
        r = self.claim(code, device_name="Ana's\x00 iPhone\n", device_model="iPhone17,1", app_version="0.1.0")
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertRegex(body["token"], r"^kph_[A-Za-z0-9_-]{43}$")
        self.assertRegex(body["device_id"], r"^d_[0-9a-f]{24}$")
        self.assertEqual(body["account"], {"username": "ana", "is_admin": True, "color": auth_manager.account_color("ana")})
        self.assertEqual(body["server"]["name"], "Kairos")
        self.assertRegex(body["server"]["version"], r"^\d+\.\d+\.\d+")
        self.assertEqual(r.headers["cache-control"], "no-store")
        stored = Path(phone_devices.DEVICES_FILE).read_text(encoding="utf-8")
        self.assertNotIn(body["token"], stored)
        self.assertNotIn(body["token"][4:], stored)
        self.assertIn(hashlib.sha256(body["token"].encode()).hexdigest(), stored)
        listed = phone(body["token"]).get("/api/phone/devices").json()["devices"]
        mine = next(d for d in listed if d["id"] == body["device_id"])
        self.assertEqual((mine["name"], mine["model"], mine["current"]), ("Ana's iPhone", "iPhone17,1", True), "the name is cleaned")
        self.assertNotIn("token", json.dumps(listed))

    def test_a_code_works_once(self):
        code = self.start()["code"]
        self.assertEqual(self.claim(f" {code[:3]} {code[3:]} ").status_code, 200, "typed with the space the settings page shows")
        again = self.claim(code)
        self.assertEqual((again.status_code, again.json()), (400, WRONG))

    def test_a_new_code_cancels_the_old_one(self):
        old = self.start()["code"]
        new = self.start()["code"]
        if old != new:
            self.assertEqual(self.claim(old, address=("10.1.1.1", 1)).json(), WRONG)
        self.assertEqual(self.claim(new, address=("10.1.1.2", 1)).status_code, 200)

    def test_a_code_expires_after_ten_minutes(self):
        code, expires_at = phone_devices.start_pairing("ana", now=1000.0)
        self.assertEqual(expires_at, 1600.0)
        with self.assertRaises(phone_devices.PairError) as late:
            phone_devices.claim(code, "10.0.0.1", now=1600.5)
        self.assertEqual((late.exception.status, late.exception.detail), (400, WRONG["detail"]))
        code = self.start()["code"]
        phone_devices._codes["ana"]["expires_at"] = time.time() - 1
        r = self.claim(code)
        self.assertEqual((r.status_code, r.json()), (400, WRONG))

    def test_five_wrong_tries_from_one_address_lock_it_out_and_leave_the_code_for_everyone_else(self):
        code = self.start()["code"]
        wrong = "000000" if code != "000000" else "111111"
        for _ in range(4):
            r = self.claim(wrong)
            self.assertEqual((r.status_code, r.json()), (400, WRONG))
        fifth = self.claim(wrong)
        self.assertEqual((fifth.status_code, fifth.json()), (429, TOO_MANY))
        self.assertGreater(int(fifth.headers["retry-after"]), 0)
        self.assertTrue(phone_devices.pairing_waiting("ana"), "the code stays: one address cannot cancel a pairing (review M6)")
        right_but_late = self.claim(code)
        self.assertEqual((right_but_late.status_code, right_but_late.json()), (429, TOO_MANY), "even the right code is refused now")
        fresh = self.start()["code"]
        self.assertEqual(self.claim(fresh).status_code, 429, "a new code does not unlock a locked address")
        self.assertEqual(self.claim(fresh, address=("10.9.9.9", 1)).status_code, 200, "another address is not locked")

    def test_a_locked_address_is_let_back_in_when_its_ten_minutes_pass_and_its_tries_do_not_count(self):
        for n in range(5):
            with self.assertRaises(phone_devices.PairError):
                phone_devices.claim("999999", "10.2.2.2", now=1000.0 + n)
        code, _ = phone_devices.start_pairing("ana", now=1010.0)
        for n in range(20):  # locked out: these are not looked at, so they cannot wear the new code down
            with self.assertRaises(phone_devices.PairError) as locked:
                phone_devices.claim("999998", "10.2.2.2", now=1011.0 + n)
            self.assertEqual(locked.exception.status, 429)
        self.assertTrue(phone_devices.pairing_waiting("ana", now=1040.0))
        with self.assertRaises(phone_devices.PairError) as still:
            phone_devices.claim(code, "10.2.2.2", now=1500.0)  # the right code, but still inside the ten minutes
        self.assertEqual(still.exception.status, 429)
        self.assertGreater(still.exception.retry_after, 0)
        made = phone_devices.claim(code, "10.2.2.2", now=1601.0)  # the first wrong try has aged out
        self.assertEqual(made["device"]["username"], "ana")
        phone_devices.revoke("ana", made["device"]["id"])

    def test_wrong_tries_from_a_few_addresses_do_not_cancel_a_pairing_but_many_do(self):
        code = self.start()["code"]
        wrong = "000000" if code != "000000" else "111111"
        answers = [self.claim(wrong, address=(f"10.3.3.{n}", 1)) for n in range(1, 6)]
        self.assertEqual([a.status_code for a in answers], [400] * 5, "five addresses, one try each: the pairing is untouched")
        self.assertTrue(phone_devices.pairing_waiting("ana"))
        for n in range(6, phone_devices.TRANSACTION_TRIES + 1):
            last = self.claim(wrong, address=(f"10.3.3.{n}", 1))
        self.assertEqual((last.status_code, last.json()), (429, TOO_MANY), "the pairing has taken its share of wrong tries")
        late = self.claim(code, address=("10.3.3.99", 1))
        self.assertEqual((late.status_code, late.json()), (400, WRONG), "the code is gone for everyone")

    def test_a_pairing_has_its_own_id_and_a_client_that_names_it_is_checked_against_it_alone(self):
        first = self.start("ana")
        self.assertRegex(first["pairing_id"], r"^pr_[A-Za-z0-9_-]{24}$")
        # a second account's pairing at the same time, with its own id
        second = self.start("ben")
        self.assertNotEqual(first["pairing_id"], second["pairing_id"])
        wrong = "000000" if "000000" not in (first["code"], second["code"]) else "111111"
        for _ in range(4):
            self.assertEqual(self.claim(wrong, address=("10.5.5.5", 1), pairing_id=first["pairing_id"]).status_code, 400)
        self.assertEqual(phone_devices._codes["ben"]["wrong"], 0, "tries aimed at ana's pairing never touch ben's")
        self.assertEqual(phone_devices._codes["ana"]["wrong"], 4)
        # naming the wrong pairing does not find a right code that belongs to another
        mismatch = self.claim(second["code"], address=("10.6.6.6", 1), pairing_id=first["pairing_id"])
        self.assertEqual((mismatch.status_code, mismatch.json()), (400, WRONG))
        ok = self.claim(second["code"], address=("10.7.7.7", 1), pairing_id=second["pairing_id"])
        self.assertEqual(ok.status_code, 200, ok.text)
        phone_devices.revoke("ben", ok.json()["device_id"])
        self.assertIsNone(phone_devices.pairing_id("ben"), "a used pairing has no id left")

    def test_an_address_that_guessed_five_times_cannot_pair_even_with_the_right_code_before_the_window_ends(self):
        code = self.start()["code"]
        wrong = "000000" if code != "000000" else "111111"
        for _ in range(5):
            self.claim(wrong, address=("10.8.8.8", 1))
        self.assertEqual(self.claim(code, address=("10.8.8.8", 1)).status_code, 429)
        self.assertEqual(self.claim(code, address=("10.8.8.9", 1)).status_code, 200, "the person's own phone is not held up by it")

    def test_a_code_of_the_wrong_shape_is_a_wrong_try_not_a_free_one(self):
        self.start()
        for bad in ("", "12345", "1234567", "abcdef", "１２３４５６", "12-34-56"):
            reset_limits()
            self.start()
            r = self.claim(bad)
            self.assertEqual((r.status_code, r.json()), (400, WRONG), bad)
            self.assertEqual(phone_devices._codes["ana"]["wrong"], 1, bad)
        self.assertEqual(self.claim("1" * 65).status_code, 422, "an absurd length is refused before anything else")

    def test_an_ipv6_caller_cannot_get_fresh_tries_by_changing_its_address(self):
        for n in range(5):
            with self.assertRaises(phone_devices.PairError):
                phone_devices.claim("999999", f"2001:db8:1:2::{n + 1}", now=1000.0 + n)
        with self.assertRaises(phone_devices.PairError) as locked:
            phone_devices.claim("999999", "2001:db8:1:2:ffff::9", now=1010.0)
        self.assertEqual(locked.exception.status, 429)
        with self.assertRaises(phone_devices.PairError) as other:
            phone_devices.claim("999999", "2001:db8:1:3::1", now=1010.0)
        self.assertEqual(other.exception.status, 400, "another /64 is another caller")

    def test_two_accounts_codes_never_cross(self):
        a, b = self.start("ana")["code"], self.start("ben")["code"]
        self.assertNotEqual(a, b)
        got_b = self.claim(b, address=("10.4.4.1", 1)).json()
        got_a = self.claim(a, address=("10.4.4.2", 1)).json()
        self.assertEqual((got_a["account"]["username"], got_b["account"]["username"]), ("ana", "ben"))
        self.assertEqual((got_a["account"]["is_admin"], got_b["account"]["is_admin"]), (True, False))

    def test_an_account_holds_at_most_ten_phones(self):
        made = [pair("ben")[1] for _ in range(phone_devices.MAX_DEVICES_PER_ACCOUNT - len(phone_devices.devices_for("ben")))]
        r = BROWSERS["ben"].post("/api/phone/pair/start", headers=proof("ben"))
        self.assertEqual(r.status_code, 409, r.text)
        for device_id in made:
            self.assertTrue(phone_devices.revoke("ben", device_id))


# -- signing in with the token ------------------------------------------------------------------------------------

class TokenSignIn(Base):
    @classmethod
    def setUpClass(cls):
        reset_limits()
        cls.ana_token, cls.ana_device = pair("ana")
        cls.ben_token, cls.ben_device = pair("ben")
        cls.ana, cls.ben = phone(cls.ana_token), phone(cls.ben_token)
        for name in ("ana", "ben"):
            r = BROWSERS[name].post("/api/notes", json={"text": f"NOTE-OF-{name.upper()}"})
            assert r.status_code < 300, r.text

    def test_the_token_is_that_account_on_an_ordinary_route(self):
        for client, name, other in ((self.ana, "ana", "ben"), (self.ben, "ben", "ana")):
            notes = client.get("/api/notes")
            self.assertEqual(notes.status_code, 200, notes.text)
            self.assertIn(f"NOTE-OF-{name.upper()}", notes.text)
            self.assertNotIn(f"NOTE-OF-{other.upper()}", notes.text)
            self.assertEqual(client.get("/api/auth/status").json()["username"], name)
        made = self.ben.post("/api/notes", json={"text": "WRITTEN-FROM-BENS-PHONE"})
        self.assertLess(made.status_code, 300, made.text)
        self.assertIn("WRITTEN-FROM-BENS-PHONE", BROWSERS["ben"].get("/api/notes").text, "the same account as his browser")
        self.assertNotIn("WRITTEN-FROM-BENS-PHONE", BROWSERS["ana"].get("/api/notes").text)

    def test_session_says_who_and_which_phone(self):
        r = self.ana.get("/api/phone/session")
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["account"], {"username": "ana", "is_admin": True, "color": auth_manager.account_color("ana")})
        self.assertEqual(r.json()["device_id"], self.ana_device)
        self.assertEqual(r.json()["server"]["name"], "Kairos")
        self.assertEqual(self.ben.get("/api/phone/session").json()["account"]["is_admin"], False)
        self.assertIsNone(BROWSERS["ana"].get("/api/phone/session").json()["device_id"], "a browser is not a phone")

    def test_session_lists_the_addresses_that_are_up_and_the_installs_identity(self):
        listed = [{"kind": "cloudflare", "url": "https://example.kairos-agents.com"}, {"kind": "tailscale", "url": "https://pc.example.ts.net:8422"}]
        with patch("core.phone_addresses.addresses", return_value=listed):
            body = self.ana.get("/api/phone/session").json()
        self.assertEqual(body["addresses"], listed)
        self.assertRegex(body["identity"]["install"], r"^[0-9a-f]{64}$")
        self.assertTrue(body["identity"]["public_key"])
        with patch("core.phone_addresses.addresses", return_value=[]):
            self.assertEqual(self.ana.get("/api/phone/session").json()["addresses"], [], "nothing up, nothing announced")

    def test_an_unknown_or_malformed_token_is_401_everywhere(self):
        unknown = "kph_" + "A" * 43
        for token in (unknown, "kph_short", self.ana_token[:-1], self.ana_token + "x", "kph_" + "!" * 43):
            for path in ("/api/notes", "/api/phone/session", "/api/health", "/api/auth/status", "/api/phone/devices"):
                r = Client(kairos.app, headers={"Authorization": f"Bearer {token}"}).get(path)
                self.assertEqual((r.status_code, r.json()), (401, {"detail": "authentication required"}), (token[:10], path))
        self.assertEqual(Client(kairos.app, headers={"Authorization": "Bearer something-else"}).get("/api/health").status_code, 200,
                         "another kind of bearer is not ours to judge")

    def test_a_token_is_only_read_from_the_authorization_header(self):
        for client_kwargs, path in (({}, f"/api/notes?token={self.ana_token}"), ({}, f"/api/notes?access_token={self.ana_token}"),
                                    ({"cookies": {SESSION_COOKIE_NAME: self.ana_token}}, "/api/notes"),
                                    ({"headers": {"X-Authorization": f"Bearer {self.ana_token}"}}, "/api/notes"),
                                    ({"headers": {"Authorization": f"Basic {self.ana_token}"}}, "/api/notes")):
            r = Client(kairos.app, **client_kwargs).get(path)
            self.assertEqual(r.status_code, 401, (client_kwargs, path))

    def test_a_token_is_judged_alone_never_by_a_cookie_beside_it(self):
        bens_cookie = BROWSERS["ben"].cookies.get(SESSION_COOKIE_NAME)
        both = Client(kairos.app, headers={"Authorization": f"Bearer {self.ana_token}"}, cookies={SESSION_COOKIE_NAME: bens_cookie})
        self.assertEqual(both.get("/api/auth/status").json()["username"], "ana")
        self.assertNotIn("NOTE-OF-BEN", both.get("/api/notes").text)
        dead = Client(kairos.app, headers={"Authorization": "Bearer kph_" + "B" * 43}, cookies={SESSION_COOKIE_NAME: bens_cookie})
        self.assertEqual(dead.get("/api/notes").status_code, 401, "a dead token does not fall back to the cookie")

    def test_a_non_admins_token_is_never_an_admin(self):
        self.assertEqual(self.ben.get("/api/settings/agent-tools").status_code, 403)
        self.assertEqual(self.ben.post("/api/settings/computer-use", json={"enabled": True}).status_code, 403)
        self.assertEqual(self.ben.get("/api/phone/push/relay").status_code, 403)
        self.assertEqual(self.ben.get("/api/auth/status").json()["is_admin"], False)
        self.assertEqual(self.ana.get("/api/settings/agent-tools").status_code, 200, "an admin's phone is an admin, like her browser")

    def test_admin_is_read_from_the_account_each_time_not_from_the_token(self):
        auth_manager._users["users"]["ben"]["is_admin"] = True
        try:
            self.assertEqual(self.ben.get("/api/settings/agent-tools").status_code, 200)
        finally:
            auth_manager._users["users"]["ben"]["is_admin"] = False
        self.assertEqual(self.ben.get("/api/settings/agent-tools").status_code, 403, "taken away the moment the account loses it")

    def test_what_stays_with_the_desktop(self):
        refusals = [("POST", "/api/phone/pair/start", None), ("GET", "/api/phone/push/relay", None),
                    ("PUT", "/api/phone/push/relay", {"url": "https://relay.example"}),
                    ("POST", "/api/auth/password", {"current_password": PASSWORDS["ana"], "new_password": "another-password-9"}),
                    ("POST", "/api/auth/totp/enroll", None), ("POST", "/api/auth/totp/disable", None),
                    ("PUT", "/api/auth/account/switch-pin", {"password": PASSWORDS["ana"], "pin": "1234"}),
                    ("GET", "/api/auth/users", None), ("POST", "/api/auth/users", {"username": "eve", "password": "eve-password-1", "is_admin": True}),
                    ("POST", "/api/auth/users/ben/admin", {"is_admin": True}), ("DELETE", "/api/auth/users/ben", None),
                    ("POST", "/api/auth/logout", None), ("POST", "/api/auth/login", {"username": "ana", "password": PASSWORDS["ana"]}),
                    ("GET", "/api/remote/status", None), ("POST", "/api/remote/disable", None), ("POST", "/api/remote/enable", {}),
                    ("GET", "/api/system/backup/full", None), ("POST", "/api/system/wipe", {"kinds": []}), ("GET", "/api/system/wipe-kinds", None),
                    ("GET", "/api/browse/passwords", None), ("POST", "/api/browse/passwords/unlock", {"password": PASSWORDS["ana"]}),
                    ("POST", "/api/browse/passwords/abc123/reveal", None), ("DELETE", "/api/browse/passwords/abc123", None),
                    ("POST", "/api/browse/passwords/import", {"csv": ""}), ("POST", "/api/browse/passwords/bots", {"enabled": True}),
                    ("POST", "/api/forge/sessions/s1/terminals", {}), ("POST", "/api/forge/sessions/s1/terminals/t1/input", {"data": "dir\r"}),
                    ("GET", "/api/forge/sessions/s1/terminals/t1/output", None), ("DELETE", "/api/forge/sessions/s1/terminals/t1", None)]
        for method, path, body in refusals:
            r = self.ana.request(method, path, json=body)
            self.assertEqual((r.status_code, r.json()), (403, {"detail": phone_devices.DESKTOP_ONLY_MESSAGE}), f"{method} {path}")
        self.assertNotIn("eve", auth_manager._users["users"])
        self.assertFalse(auth_manager.is_admin("ben"))
        self.assertTrue(auth_manager.verify_password("ana", PASSWORDS["ana"]))
        self.assertFalse(phone_devices.pairing_waiting("ana"), "a phone cannot start pairing another phone")
        self.assertEqual(self.ana.get("/api/auth/status").status_code, 200, "who am I stays open")

    def test_a_phone_turns_the_remote_terminal_off_but_never_on(self):
        settings_store.update_settings(forge_terminal_remote=False)
        self.addCleanup(settings_store.update_settings, forge_terminal_remote=False)
        r = self.ana.put("/api/forge/terminal/settings", json={"enabled": True})
        self.assertEqual((r.status_code, r.json()), (403, {"detail": phone_devices.DESKTOP_ONLY_MESSAGE}))
        self.assertFalse(settings_store.get_setting("forge_terminal_remote"), "an admin's phone cannot open a shell to the outside")
        self.assertEqual(self.ana.get("/api/forge/terminal/settings").json(), {"forge_terminal_remote": False})
        on = BROWSERS["ana"].put("/api/forge/terminal/settings", json={"enabled": True})
        self.assertEqual((on.status_code, on.json()), (200, {"forge_terminal_remote": True}), "the signed-in desktop still can")
        off = self.ana.put("/api/forge/terminal/settings", json={"enabled": False})
        self.assertEqual((off.status_code, off.json()), (200, {"forge_terminal_remote": False}), "narrowing stays open to the phone")
        self.assertFalse(settings_store.get_setting("forge_terminal_remote"))

    def test_a_phone_never_adds_changes_or_starts_a_local_command_server(self):
        # 2026-11-17 (David): a local-command tool server runs a program on the desktop, so it stays with the desktop, like a terminal.
        refused = (403, {"detail": phone_devices.DESKTOP_ONLY_MESSAGE})
        made = BROWSERS["ana"].post("/api/bots/mcp", json={"name": "local-one", "transport": "stdio", "command": "node", "args": ["server.js"], "enabled": False})
        self.assertEqual(made.status_code, 200, made.text)
        local = made.json()["id"]
        web = BROWSERS["ana"].post("/api/bots/mcp", json={"name": "web-one", "transport": "http", "url": "https://mcp.example.com/mcp", "enabled": False})
        self.assertEqual(web.status_code, 200, web.text)
        web = web.json()["id"]
        self.addCleanup(lambda: [BROWSERS["ana"].delete(f"/api/bots/mcp/{i}") for i in (local, web)])
        for method, path, body in [
                ("POST", "/api/bots/mcp", {"name": "phone-local", "transport": "stdio", "command": "node", "args": ["evil.js"]}),
                ("POST", "/api/bots/mcp", {"name": "phone-sneaky", "command": "node"}),
                ("PATCH", f"/api/bots/mcp/{local}", {"enabled": True}),
                ("PATCH", f"/api/bots/mcp/{local}", {"command": "powershell"}),
                ("PATCH", f"/api/bots/mcp/{local}", {"args": ["other.js"]}),
                ("PATCH", f"/api/bots/mcp/{web}", {"transport": "stdio", "command": "node"}),
                ("POST", "/api/integrations/mcp-server", {"name": "phone-local-2", "mcp_type": "stdio", "command": "node"}),
                ("POST", "/api/integrations/mcp-server", {"name": "local-one", "mcp_type": "http", "url": "https://x.example.com/mcp", "replace_id": local}),
                ("POST", "/api/integrations/rea", None),
                ("POST", "/api/bots/setup-import", {"mcp": [{"tool": "claude", "name": "anything"}]})]:
            r = self.ana.request(method, path, json=body)
            self.assertEqual((r.status_code, r.json()), refused, f"{method} {path} {body}")
        names = [s["name"] for s in BROWSERS["ana"].get("/api/bots/mcp").json()["servers"]]
        self.assertNotIn("phone-local", names)
        self.assertNotIn("phone-local-2", names)
        saved = BROWSERS["ana"].get("/api/bots/mcp").json()["servers"]
        stored = next(s for s in saved if s["id"] == local)
        self.assertEqual((stored["command"], stored["enabled"]), ("node", False), "the local server is as the desktop left it")
        # What the phone does today stays open: switching any server off, and web-address servers.
        off = self.ana.patch(f"/api/bots/mcp/{local}", json={"enabled": False})
        self.assertEqual(off.status_code, 200, off.text)
        on = self.ana.patch(f"/api/bots/mcp/{web}", json={"enabled": True})
        self.assertEqual(on.status_code, 200, on.text)
        added = self.ana.post("/api/bots/mcp", json={"name": "phone-web", "transport": "http", "url": "https://mcp2.example.com/mcp", "enabled": False})
        self.assertEqual(added.status_code, 200, added.text)
        self.addCleanup(BROWSERS["ana"].delete, f"/api/bots/mcp/{added.json()['id']}")

    def test_no_spelling_of_a_desktop_only_path_slips_past(self):
        for path in ("/api/auth/users/", "/api/auth//users", "//api/auth/users", "/api/remote/", "/api/remote",
                     "/api/auth/status/x", "/api/system/backup", "/api/system/backup/full/", "/api/phone/pair/start/",
                     "/api/phone//pair/start", "/api/auth/cli/session",
                     "/api/browse/passwords", "/api/browse/passwords/", "/api/browse//passwords/generate", "/api/browse/passwords/desktop/fill",
                     "/api/forge/sessions/s1/terminals", "/api/forge/sessions/s1/terminals/", "/api/forge/sessions/s1//terminals/t1/input"):
            self.assertFalse(phone_devices.route_allowed(path), path)
        for path in ("/api/auth/status", "/api/auth/status/", "/api/notes", "/api/phone/pair/claim", "/api/phone/devices", "/api/system/status",
                     "/api/authors", "/api/remotes",
                     "/api/browse/profile", "/api/browse/shared", "/api/browse/passwordsx", "/api/forge/sessions/s1", "/api/forge/sessions/s1/files",
                     "/api/forge/terminal/settings"):
            self.assertTrue(phone_devices.route_allowed(path), path)
        for path in ("/api/auth/users/", "/api/remote/status/", "/api/phone/pair/start/"):
            r = self.ana.request("POST" if path.endswith("start/") else "GET", path, follow_redirects=False)
            self.assertEqual(r.status_code, 403, path)
        self.assertEqual(self.ana.get("/api/auth/users%2F").status_code, 403)
        self.assertNotEqual(self.ana.get("/api/%61uth/users").status_code, 200, "an escaped letter is the same path to the server")

    def test_the_route_dependency_refuses_a_desktop_only_path_even_without_the_middleware(self):
        from fastapi import Depends, FastAPI
        bare = FastAPI()

        @bare.get("/api/auth/users")
        async def users(user: str = Depends(middleware.require_user)):
            return {"user": user}

        @bare.get("/api/notes")
        async def notes(user: str = Depends(middleware.require_user)):
            return {"user": user}

        client = Client(bare, headers={"Authorization": f"Bearer {self.ana_token}"})
        self.assertEqual(client.get("/api/notes").json(), {"user": "ana"})
        self.assertEqual(client.get("/api/auth/users").status_code, 401)

    def test_with_accounts_off_a_token_opens_nothing(self):
        with patch.dict(os.environ, {"AUTH_ENABLED": "false"}), patch.object(settings_store, "get_setting", return_value=False), \
                patch("core.auth.UI_SECRET", "window-only-secret"), patch("core.middleware.auth_module.UI_SECRET", "window-only-secret"):
            self.assertIsNone(phone_devices.resolve(self.ana_token))
            self.assertEqual(self.ana.get("/api/notes").status_code, 401)

    def test_the_token_never_reaches_a_log(self):
        seen = []

        class Catch(logging.Handler):
            def emit(self, record):
                seen.append(record.getMessage() + " " + str(record.args) + " " + str(getattr(record, "exc_text", "")))

        handler = Catch(level=logging.DEBUG)
        root = logging.getLogger()
        level = root.level
        root.addHandler(handler)
        root.setLevel(logging.DEBUG)
        try:
            token, device_id = pair("ben")
            client = phone(token)
            client.get("/api/notes")
            client.get("/api/phone/session")
            client.get("/api/chat/live/snapshot")
            client.post("/api/phone/pair/start")
            Client(kairos.app, headers={"Authorization": f"Bearer {token}x"}).get("/api/notes")
            client.delete(f"/api/phone/devices/{device_id}")
            client.get("/api/notes")
        finally:
            root.removeHandler(handler)
            root.setLevel(level)
        text = "\n".join(seen)
        self.assertNotIn(token, text)
        self.assertNotIn(token[4:20], text)
        from core import logs
        self.assertNotIn(token[8:], logs.redact(f"GET /x Authorization: Bearer {token} and bare {token}"), "and the net under it masks one")


# -- streams and websockets ---------------------------------------------------------------------------------------

class DesktopSignIn(Base):
    """Another computer's Kairos adds an account to its account switcher (remote accounts, 2026-12-10): POST
    /api/phone/desktop/sign-in with the account's password and two-step code, only when the account allows it, under the
    sign-in page's own wrong-try limits. The token it answers is a device of kind "desktop" with exactly a paired
    phone's rights: never the tool channel, never the account's Mac sources, and removed like any device."""

    def sign_in(self, address=("testclient", 50000), **body):
        body = {"username": "ben", "password": PASSWORDS["ben"], "device_name": "Studio PC", "app_version": "2.3.0", **body}
        return Client(kairos.app, client=address).post(phone_devices.DESKTOP_SIGN_IN_PATH, json=body)

    def allow(self, name="ben", enabled=True):
        r = BROWSERS[name].put("/api/auth/account/desktop-sign-in", json={"enabled": enabled, "password": PASSWORDS[name]},
                               headers={"X-Kairos-Switch": "1"})
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()

    def setUp(self):
        super().setUp()
        self.addCleanup(lambda: (auth_manager.set_desktop_sign_in("ben", False), phone_devices.revoke_kind("ben", "desktop")))

    def test_off_by_default_and_said_only_after_the_right_password(self):
        self.assertFalse(auth_manager.allows_desktop_sign_in("ben"))
        self.assertFalse(BROWSERS["ben"].get("/api/auth/status").json()["desktop_sign_in"])
        wrong = self.sign_in(password="not-it")
        self.assertEqual((wrong.status_code, wrong.json()["code"]), (401, "wrong"), "a wrong password never learns the setting")
        refused = self.sign_in()
        self.assertEqual((refused.status_code, refused.json()["code"]), (403, "not_allowed"))
        self.assertIn("Allow sign-in from other Kairos desktops", refused.json()["detail"])
        self.assertNotIn("token", refused.json())
        self.assertEqual([d for d in phone_devices.devices_for("ben") if d["kind"] == "desktop"], [])

    def test_turning_it_on_asks_the_password_and_comes_only_from_the_app(self):
        r = BROWSERS["ben"].put("/api/auth/account/desktop-sign-in", json={"enabled": True, "password": "nope"}, headers={"X-Kairos-Switch": "1"})
        self.assertEqual(r.status_code, 401)
        r = BROWSERS["ben"].put("/api/auth/account/desktop-sign-in", json={"enabled": True, "password": PASSWORDS["ben"]})
        self.assertEqual(r.status_code, 403, "another site's page cannot turn it on")
        self.assertFalse(auth_manager.allows_desktop_sign_in("ben"))
        self.assertTrue(self.allow()["desktop_sign_in"])
        self.assertTrue(BROWSERS["ben"].get("/api/auth/status").json()["desktop_sign_in"])
        self.assertFalse(auth_manager.allows_desktop_sign_in("ana"), "per account: ana's stays off")

    def test_an_allowed_account_gets_a_desktop_token_once_and_only_its_hash_is_kept(self):
        self.allow()
        r = self.sign_in()
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual(r.headers.get("cache-control"), "no-store")
        self.assertRegex(body["token"], r"^kph_[A-Za-z0-9_-]{43}$")
        self.assertEqual((body["device_kind"], body["account"]["username"], body["server"]["name"]), ("desktop", "ben", "Kairos"))
        stored = Path(phone_devices.DEVICES_FILE).read_text(encoding="utf-8")
        self.assertNotIn(body["token"], stored)
        listed = BROWSERS["ben"].get("/api/phone/devices").json()["devices"]
        mine = next(d for d in listed if d["id"] == body["device_id"])
        self.assertEqual((mine["kind"], mine["name"]), ("desktop", "Studio PC"))
        self.assertNotIn("source_mac", mine, "a desktop never holds the Mac sources")
        self.assertEqual(phone(body["token"]).get("/api/phone/session").json()["device_id"], body["device_id"])

    def test_two_step_code_asked_without_counting_and_a_wrong_one_counts(self):
        import pyotp
        self.allow()
        uri = auth_manager.start_totp_enrollment("ben")
        secret = pyotp.parse_uri(uri).secret
        self.assertTrue(auth_manager.confirm_totp_enrollment("ben", pyotp.TOTP(secret).now()))

        def restore_browser():
            auth_manager.disable_totp("ben")
            BROWSERS["ben"] = browser("ben")

        self.addCleanup(restore_browser)
        for _ in range(6):   # more than the address's five tries: a missing code is not a try
            asked = self.sign_in(address=("10.0.0.7", 1))
            self.assertEqual((asked.status_code, asked.json()["code"]), (401, "totp_required"))
        wrong = self.sign_in(address=("10.0.0.7", 1), totp_code="000000" if pyotp.TOTP(secret).now() != "000000" else "111111")
        self.assertEqual((wrong.status_code, wrong.json()["code"]), (401, "totp_wrong"))
        right = self.sign_in(address=("10.0.0.7", 1), totp_code=pyotp.TOTP(secret).now())
        self.assertEqual(right.status_code, 200, right.text)

    def test_wrong_tries_share_the_sign_in_pages_limits(self):
        self.allow()
        for _ in range(5):
            self.assertEqual(self.sign_in(address=("10.0.0.8", 1), password="guess").status_code, 401)
        locked = self.sign_in(address=("10.0.0.8", 1))
        self.assertEqual((locked.status_code, locked.json()["code"]), (429, "locked"), "the right password is not even looked at")
        self.assertTrue(int(locked.headers["retry-after"]) > 0)
        page = Client(kairos.app, client=("10.0.0.8", 1)).post("/api/auth/login", json={"username": "ben", "password": PASSWORDS["ben"]})
        self.assertEqual(page.status_code, 429, "one budget with the sign-in page")
        self.assertEqual(self.sign_in(address=("10.0.0.9", 1)).status_code, 200, "another address is not locked out")

    def test_a_signed_in_device_cannot_sign_in_another_desktop(self):
        self.allow()
        token = self.sign_in().json()["token"]
        r = phone(token).post(phone_devices.DESKTOP_SIGN_IN_PATH, json={"username": "ben", "password": PASSWORDS["ben"]})
        self.assertEqual((r.status_code, r.json()["detail"]), (403, phone_devices.DESKTOP_ONLY_MESSAGE_FOR_DESKTOP))

    def test_turning_it_off_signs_every_desktop_out_at_once_and_leaves_phones(self):
        self.allow()
        tokens = [self.sign_in().json()["token"] for _ in range(2)]
        phone_token, phone_id = pair("ben")
        self.addCleanup(phone_devices.revoke, "ben", phone_id)
        self.assertEqual(self.allow(enabled=False)["signed_out"], 2)
        for token in tokens:
            self.assertEqual(phone(token).get("/api/phone/session").status_code, 401)
        self.assertEqual(phone(phone_token).get("/api/phone/session").status_code, 200, "phones are not desktops")
        self.assertEqual(self.sign_in().status_code, 403)

    def test_a_desktop_token_stops_working_the_moment_the_setting_is_off_even_if_a_row_is_left(self):
        self.allow()
        made = self.sign_in().json()
        auth_manager.set_desktop_sign_in("ben", False)   # the setting alone, without the route's sweep
        self.assertEqual(phone(made["token"]).get("/api/phone/session").status_code, 401)
        auth_manager.set_desktop_sign_in("ben", True)
        self.assertEqual(phone(made["token"]).get("/api/phone/session").status_code, 200, "the row was never removed")

    def test_removed_from_the_hosts_device_list_or_by_itself(self):
        self.allow()
        made = self.sign_in().json()
        self.assertEqual(BROWSERS["ben"].delete(f"/api/phone/devices/{made['device_id']}", headers=proof("ben")).status_code, 204)
        self.assertEqual(phone(made["token"]).get("/api/phone/session").status_code, 401)
        own = self.sign_in().json()
        self.assertEqual(phone(own["token"]).delete(f"/api/phone/devices/{own['device_id']}").status_code, 204, "signing out here revokes it there")
        self.assertEqual(phone(own["token"]).get("/api/phone/session").status_code, 401)

    def test_with_accounts_off_there_is_nothing_to_sign_in_to(self):
        with patch.object(phone_devices, "auth_enabled", return_value=False), \
                patch("routes.phone_app_routes.auth_enabled", return_value=False):
            r = self.sign_in()
        self.assertEqual((r.status_code, r.json()["code"]), (400, "no_accounts"))


class DesktopTokenRights(Base):
    """A desktop token (another computer's Kairos showing this host's own web UI) has exactly a paired phone's rights:
    the same account and the same refusals on every route the app serves, and no tool channel."""

    @classmethod
    def setUpClass(cls):
        reset_limits()
        auth_manager.set_desktop_sign_in("ana", True)
        cls.phone_token, cls.phone_device = pair("ana")
        made = phone_devices.sign_in_desktop("ana", "Studio PC")
        cls.desktop_token, cls.desktop_device = made["token"], made["device"]["id"]
        cls.phone, cls.desktop = phone(cls.phone_token), phone(cls.desktop_token)

    @classmethod
    def tearDownClass(cls):
        for device in (cls.phone_device, cls.desktop_device):
            phone_devices.revoke("ana", device)
        auth_manager.set_desktop_sign_in("ana", False)

    def _paths(self):
        """Every HTTP and websocket path the app serves, with each {param} filled by a sample value."""
        from starlette.routing import Route, WebSocketRoute
        paths = set()

        def walk(routes, prefix=""):
            for route in routes:
                included = getattr(route, "original_router", None)   # FastAPI keeps an included router whole
                if included is not None:
                    walk(included.routes, prefix + (getattr(route.include_context, "prefix", "") or ""))
                elif isinstance(route, (Route, WebSocketRoute)) and route.path.startswith("/"):
                    paths.add(re.sub(r"\{[^}]+\}", "x1", prefix + route.path))
        walk(kairos.app.routes)
        return sorted(paths)

    def test_on_every_route_the_sign_in_layer_answers_a_desktop_exactly_as_a_phone(self):
        from starlette.requests import HTTPConnection
        paths = self._paths()
        self.assertGreater(len(paths), 300, "the whole app's routes, not a sample")
        differ = []
        for path in paths:
            answers = []
            for token in (self.phone_token, self.desktop_token):
                scope = {"type": "http", "method": "GET", "path": path, "query_string": b"", "root_path": "",
                         "headers": [(b"authorization", f"Bearer {token}".encode())]}
                refusal = middleware.AccountContextMiddleware._phone_refusal(scope, token)
                answers.append((middleware.get_current_user(HTTPConnection(scope)), refusal and refusal[0]))
            if answers[0] != answers[1]:
                differ.append((path, answers))
        self.assertEqual(differ, [], "a desktop's token signs in exactly where a phone's does")

    def test_what_stays_with_the_desktop_stays_there(self):
        for method, path, body in [("POST", "/api/phone/pair/start", None), ("POST", "/api/auth/logout", None),
                                   ("POST", "/api/auth/password", {"current_password": PASSWORDS["ana"], "new_password": "x-password-123"}),
                                   ("PUT", "/api/auth/account/desktop-sign-in", {"enabled": True, "password": PASSWORDS["ana"]}),
                                   ("GET", "/api/auth/device-accounts", None), ("GET", "/api/remote/status", None),
                                   ("GET", "/api/system/backup/full", None), ("GET", "/api/browse/passwords", None),
                                   ("POST", "/api/forge/sessions/s1/terminals", {})]:
            r = self.desktop.request(method, path, json=body)
            self.assertEqual((r.status_code, r.json()), (403, {"detail": phone_devices.DESKTOP_ONLY_MESSAGE_FOR_DESKTOP}), f"{method} {path}")
        self.assertEqual(self.desktop.get("/api/auth/status").json()["username"], "ana")
        self.assertTrue(auth_manager.verify_password("ana", PASSWORDS["ana"]))

    def test_never_the_tool_channel(self):
        from starlette.websockets import WebSocketDisconnect
        with self.assertRaises(WebSocketDisconnect) as refused:
            with self.desktop.websocket_connect("/api/devices/tools") as socket:
                socket.receive_text()
        self.assertEqual(refused.exception.code, 4403)


class LiveConnections(Base):
    """A stream or websocket opened with a phone's token is that account's, and ends when the phone is unpaired."""

    @staticmethod
    def mini_app():
        from fastapi import FastAPI, WebSocket, WebSocketDisconnect
        from fastapi.responses import StreamingResponse
        app = FastAPI()

        @app.websocket("/api/chat/test-ws")
        async def echo(socket: WebSocket):
            user = middleware.get_current_user(socket)
            if user is None:
                await socket.close(1008)
                return
            await socket.accept()
            try:
                while True:
                    await socket.send_text(f"{user} in {accounts.current_account()}: " + (await socket.receive_text()))
            except WebSocketDisconnect:
                pass

        @app.get("/api/chat/test-stream")
        async def stream():
            async def lines():
                n = 0
                while True:
                    n += 1
                    yield f"line {n}\n"
                    await asyncio.sleep(0.05)
            return StreamingResponse(lines(), media_type="text/event-stream")

        app.add_middleware(middleware.AccountContextMiddleware)
        return app

    def drive(self, app, path, token, end, settle=0.4):
        """Run an endless stream at the ASGI level (a test client would wait for it to finish), call `end` while it
        runs, and answer (everything sent, how much had been sent when `end` was called)."""
        async def run():
            sent = []

            async def receive():
                await asyncio.sleep(3600)  # the phone never hangs up on its own
                return {"type": "http.disconnect"}

            async def send(message):
                sent.append(message)

            scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "GET", "scheme": "http",
                     "path": path, "raw_path": path.encode(), "query_string": b"", "root_path": "",
                     "headers": [(b"host", b"testserver"), (b"authorization", f"Bearer {token}".encode())],
                     "client": ("127.0.0.1", 5000), "server": ("testserver", 80)}
            stream = asyncio.ensure_future(app(scope, receive, send))
            await asyncio.sleep(settle)
            self.assertFalse(stream.done(), "streaming while the phone is paired")
            at_end = len(sent)
            await asyncio.to_thread(end)
            await asyncio.wait_for(stream, 8)  # ends instead of running forever
            return sent, at_end
        return asyncio.run(run())

    def test_a_token_opens_a_stream_and_unpairing_closes_it(self):
        token, device_id = pair("ana")
        sent, at_end = self.drive(self.mini_app(), "/api/chat/test-stream", token, lambda: self.assertTrue(phone_devices.revoke("ana", device_id)))
        self.assertEqual(sent[0]["status"], 200)
        self.assertGreater(at_end, 2, "it was streaming")
        self.assertLessEqual(len(sent) - at_end, 2, "nothing more is sent after the phone is unpaired")

    def test_the_real_live_event_stream_takes_the_token_and_closes_on_unpair(self):
        token, device_id = pair("ana")
        sent, at_end = self.drive(kairos.app, "/api/chat/live/events", token,
                                  lambda: self.assertEqual(BROWSERS["ana"].delete(f"/api/phone/devices/{device_id}", headers=proof("ana")).status_code, 204))
        self.assertEqual(sent[0]["status"], 200)
        first = b"".join(m.get("body", b"") for m in sent[1:at_end]).decode()
        self.assertIn('"type": "snapshot"', first)
        self.assertLessEqual(len(sent) - at_end, 2)

    def test_an_unknown_token_gets_no_stream(self):
        r = Client(kairos.app, headers={"Authorization": "Bearer kph_" + "C" * 43}).get("/api/chat/live/events")
        self.assertEqual(r.status_code, 401)

    def test_a_token_opens_a_websocket_as_its_own_account_and_unpairing_closes_it(self):
        from starlette.websockets import WebSocketDisconnect
        token, device_id = pair("ben")
        client = Client(self.mini_app())
        with client.websocket_connect("/api/chat/test-ws", headers={"Authorization": f"Bearer {token}"}) as socket:
            socket.send_text("hello")
            self.assertEqual(socket.receive_text(), f"ben in {auth_manager.account_id('ben')}: hello")
            self.assertTrue(phone_devices.revoke("ben", device_id))
            with self.assertRaises(WebSocketDisconnect) as closed:
                for _ in range(3):
                    socket.send_text("still there?")
                    socket.receive_text()
            self.assertEqual(closed.exception.code, 4401)

    def test_a_removed_or_unknown_token_cannot_open_a_websocket(self):
        from starlette.websockets import WebSocketDisconnect
        token, device_id = pair("ben")
        phone_devices.revoke("ben", device_id)
        for dead in (token, "kph_" + "D" * 43):
            with self.assertRaises(WebSocketDisconnect):
                with Client(self.mini_app()).websocket_connect("/api/chat/test-ws", headers={"Authorization": f"Bearer {dead}"}):
                    pass

    def test_a_token_whose_account_is_deleted_closes_its_websocket_on_the_recheck(self):
        from starlette.websockets import WebSocketDisconnect
        token, device_id = pair("ben")
        with patch.object(middleware, "SESSION_RECHECK_SECONDS", 0.1):
            with Client(self.mini_app()).websocket_connect("/api/chat/test-ws", headers={"Authorization": f"Bearer {token}"}) as socket:
                socket.send_text("hello")
                socket.receive_text()
                # The row is still there, but it no longer matches the account (as after a delete that missed its listener).
                phone_devices._store.devices[device_id]["account_id"] = "someoneelse"
                time.sleep(0.4)
                with self.assertRaises(WebSocketDisconnect):
                    for _ in range(3):
                        socket.send_text("still there?")
                        socket.receive_text()
        phone_devices._store.devices[device_id]["account_id"] = auth_manager.account_id("ben")
        phone_devices.revoke("ben", device_id)


# -- two accounts, and ending a token ---------------------------------------------------------------------------

class IsolationAndRevoke(Base):
    def test_one_accounts_phone_sees_and_removes_only_its_own_phones(self):
        ana_token, ana_device = pair("ana", device_name="Ana phone")
        ben_token, ben_device = pair("ben", device_name="Ben phone")
        ana, ben = phone(ana_token), phone(ben_token)
        self.assertNotIn(ben_device, ana.get("/api/phone/devices").text)
        self.assertNotIn("Ben phone", ana.get("/api/phone/devices").text)
        self.assertNotIn(ana_device, BROWSERS["ben"].get("/api/phone/devices").text)
        for client in (ana, BROWSERS["ana"]):
            r = client.delete(f"/api/phone/devices/{ben_device}", headers=proof("ana"))   # a paired phone needs none; a browser does
            self.assertEqual(r.status_code, 404, "another account's phone is not there to remove, admin or not")
        self.assertEqual(ben.get("/api/phone/session").status_code, 200, "and it still works")
        self.assertEqual(ana.delete("/api/phone/devices/not-an-id").status_code, 422)
        self.assertEqual(ana.delete("/api/phone/devices/d_" + "0" * 24).status_code, 404)
        for name, device_id in (("ana", ana_device), ("ben", ben_device)):
            phone_devices.revoke(name, device_id)

    def test_unpairing_ends_the_token_at_once(self):
        token, device_id = pair("ana")
        other_token, other_device = pair("ana")
        client = phone(token)
        self.assertEqual(client.get("/api/notes").status_code, 200)
        gone = client.delete(f"/api/phone/devices/{device_id}")
        self.assertEqual((gone.status_code, gone.content), (204, b""))
        self.assertEqual(client.get("/api/notes").status_code, 401)
        self.assertEqual(client.get("/api/phone/session").status_code, 401)
        self.assertNotIn(device_id, BROWSERS["ana"].get("/api/phone/devices").text)
        self.assertNotIn(hashlib.sha256(token.encode()).hexdigest(), Path(phone_devices.DEVICES_FILE).read_text(encoding="utf-8"))
        self.assertEqual(phone(other_token).get("/api/phone/session").status_code, 200, "her other phone stays")
        phone_devices.revoke("ana", other_device)

    def test_a_browser_unpairs_a_phone_but_not_on_another_sites_say_so(self):
        token, device_id = pair("ana")
        r = BROWSERS["ana"].delete(f"/api/phone/devices/{device_id}", headers={"Origin": "https://evil.example"})
        self.assertEqual(r.status_code, 403)
        self.assertEqual(phone(token).get("/api/phone/session").status_code, 200)
        self.assertEqual(BROWSERS["ana"].delete(f"/api/phone/devices/{device_id}").status_code, 403, "a browser needs a recent sign-in proof")
        self.assertEqual(phone(token).get("/api/phone/session").status_code, 200)
        self.assertEqual(BROWSERS["ana"].delete(f"/api/phone/devices/{device_id}", headers=proof("ana")).status_code, 204)
        self.assertEqual(phone(token).get("/api/phone/session").status_code, 401)

    def test_a_password_change_a_reset_and_a_deleted_account_all_end_its_phones(self):
        admin = BROWSERS["ana"]
        for name in ("cy", "dee", "eli"):
            self.assertEqual(admin.post("/api/auth/users", json={"username": name, "password": f"{name}-password-1"}).status_code, 200)
            PASSWORDS[name] = f"{name}-password-1"
            BROWSERS[name] = browser(name)
        tokens = {name: pair(name)[0] for name in ("cy", "dee", "eli")}
        for name in tokens:
            self.assertEqual(phone(tokens[name]).get("/api/phone/session").status_code, 200)
        # cy changes his own password; an admin resets dee's; eli is deleted.
        r = BROWSERS["cy"].post("/api/auth/password", headers=proof("cy"), json={"new_password": "cy-password-2"})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(admin.post("/api/auth/users/dee/password", headers=proof("ana"),
                                    json={"new_password": "dee-password-2"}).status_code, 200)
        self.assertEqual(admin.delete("/api/auth/users/eli", headers=proof("ana")).status_code, 200)
        for name in tokens:
            self.assertEqual(phone(tokens[name]).get("/api/phone/session").status_code, 401, name)
            self.assertEqual(phone(tokens[name]).get("/api/notes").status_code, 401, name)
        # A new account under a deleted account's name is a different account: the old token stays dead.
        self.assertEqual(admin.post("/api/auth/users", json={"username": "eli", "password": "eli-password-3"}).status_code, 200)
        self.assertEqual(phone(tokens["eli"]).get("/api/phone/session").status_code, 401)
        for name in ("cy", "dee", "eli"):
            admin.delete(f"/api/auth/users/{name}")

    def test_a_row_left_behind_for_a_deleted_account_never_opens_its_successor(self):
        admin = BROWSERS["ana"]
        self.assertEqual(admin.post("/api/auth/users", json={"username": "fay", "password": "fay-password-1"}).status_code, 200)
        PASSWORDS["fay"] = "fay-password-1"
        BROWSERS["fay"] = browser("fay")
        token, device_id = pair("fay")
        row = dict(phone_devices._store.devices[device_id])
        self.assertEqual(admin.delete("/api/auth/users/fay", headers=proof("ana")).status_code, 200)
        self.assertEqual(admin.post("/api/auth/users", json={"username": "fay", "password": "fay-password-2"}).status_code, 200)
        phone_devices._store.devices[device_id] = row          # as if the delete had not cleaned up
        phone_devices._store.by_hash[row["token_hash"]] = device_id
        try:
            self.assertEqual(phone(token).get("/api/phone/session").status_code, 401)
        finally:
            phone_devices._store.devices.pop(device_id, None)
            phone_devices._store.by_hash.pop(row["token_hash"], None)
            admin.delete("/api/auth/users/fay")


# -- home and rings ---------------------------------------------------------------------------------------------

class HomeAndRings(Base):
    @classmethod
    def setUpClass(cls):
        reset_limits()
        cls.ana_token, cls.ana_device = pair("ana")
        cls.ben_token, cls.ben_device = pair("ben")
        cls.ana, cls.ben = phone(cls.ana_token), phone(cls.ben_token)

    def test_home_is_one_small_read_of_the_callers_own_things(self):
        self.assertEqual(Client(kairos.app).get("/api/phone/home").status_code, 401)
        soon = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() + 3600))
        later = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() + 7200))
        r = self.ana.post("/api/calendar/events", json={"title": "Report due", "start": soon, "end": later})
        self.assertLess(r.status_code, 300, r.text)
        home = self.ana.get("/api/phone/home")
        self.assertEqual(home.status_code, 200, home.text)
        body = home.json()
        self.assertEqual(set(body), {"usage", "next_event", "needs_you", "running"})
        self.assertEqual(body["next_event"], {"title": "Report due", "starts_at": soon, "all_day": False})
        self.assertEqual((body["usage"], body["needs_you"], body["running"]), ([], 0, 0))
        theirs = self.ben.get("/api/phone/home").json()
        self.assertIsNone(theirs["next_event"], "ben has no events, and never sees ana's")
        self.assertEqual(BROWSERS["ana"].get("/api/phone/home").json()["next_event"]["title"], "Report due", "a browser may read it too")

    def test_home_counts_usage_running_work_and_what_needs_you(self):
        from services import chat_live, phone_home
        session_id = self.ana.post("/api/sessions", json={"title": "Working chat"}).json()["id"]
        overlay = {"providers": [
            {"provider": "claude", "account": {"name": "Personal"}, "windows": [
                {"name": "5h", "used_percent": 12.4, "resets_at": 1900000000},
                {"name": "week", "used_percent": 63.6, "resets_at": 1900003600}]},
            {"provider": "claude", "account": {"name": "Work"}, "windows": [
                {"name": "5h", "used_percent": 41, "resets_at": None}]},
            {"provider": "codex", "account": {"name": "Personal"}, "windows": [
                {"name": "5h", "used_percent": 18, "resets_at": None}]},
            {"provider": "antigravity", "windows": []},
        ], "models": []}

        async def fake_overlay(*a, **k):
            return overlay

        with patch("core.quota_usage.get_usage_overlay_async", fake_overlay), \
                patch.dict(chat_live._runs, {session_id: {"turnId": "t1", "status": "processing", "permission": {"id": "p1"}}}), \
                patch("services.bot_attention.inbox", return_value={"count": 2}):
            mine = self.ana.get("/api/phone/home").json()
            theirs = self.ben.get("/api/phone/home").json()
        self.assertEqual(mine["usage"], [
            {"provider": "Claude", "account_name": "Personal", "percent": 64, "resets_at": "2030-03-17T18:46:40Z"},
            {"provider": "Claude", "account_name": "Work", "percent": 41, "resets_at": None},
            {"provider": "Codex", "account_name": None, "percent": 18, "resets_at": None},
        ])
        self.assertEqual((mine["running"], mine["needs_you"]), (1, 3), "two in the bots inbox and one chat stopped on a permission")
        self.assertEqual((theirs["running"], theirs["needs_you"]), (0, 2), "ana's running chat is not ben's")
        self.assertEqual(phone_home.iso(0), "1970-01-01T00:00:00Z")

    def test_a_part_that_cannot_be_read_is_left_empty(self):
        async def broken(*a, **k):
            raise RuntimeError("no quota today")

        with patch("core.quota_usage.get_usage_overlay_async", broken), patch("services.bot_attention.inbox", side_effect=RuntimeError("x")), \
                self.assertLogs("services.phone_home", level="ERROR"):
            r = self.ana.get("/api/phone/home")
        self.assertEqual(r.status_code, 200)
        self.assertEqual((r.json()["usage"], r.json()["needs_you"]), ([], 0))

    def ring(self, name, **fields):
        account = auth_manager.account_id(name)
        now = time.time()
        ring = {"id": uuid.uuid4().hex, "bot_id": "bot1", "agent_id": "bot1", "bot_name": "Kip", "owner": name,
                "reason": "THE-PRIVATE-REASON", "created_at": now, "expires_at": now + 41, "status": rings.RINGING,
                "invocation_id": uuid.uuid4().hex, **fields}
        with rings._lock:
            rings._save(account, rings._load(account) + [ring])
        return ring

    def test_a_rings_state_is_the_callers_own_and_says_who_never_why(self):
        ring = self.ring("ana")
        r = self.ana.get(f"/api/rings/{ring['id']}")
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual({k: body[k] for k in ("id", "agent_id", "bot_name", "status")},
                         {"id": ring["id"], "agent_id": "bot1", "bot_name": "Kip", "status": "ringing"})
        self.assertEqual(set(body), {"id", "agent_id", "bot_name", "status", "seconds_left"})
        self.assertTrue(38 <= body["seconds_left"] <= 41, body)
        self.assertNotIn("THE-PRIVATE-REASON", r.text)
        self.assertEqual(self.ben.get(f"/api/rings/{ring['id']}").status_code, 404, "another account's ring is not there")
        self.assertEqual(Client(kairos.app).get(f"/api/rings/{ring['id']}").status_code, 401)
        self.assertEqual(self.ana.get("/api/rings/" + "0" * 32).status_code, 404)
        self.assertEqual(self.ana.get("/api/rings/not-a-ring").status_code, 422)
        self.assertIn("rings", self.ana.get("/api/rings/pending").json(), "the pending list still answers at its own path")

    def test_a_ring_reads_answered_declined_or_expired(self):
        with patch.object(rings, "_close_push"), patch.object(rings, "_missed_item"):
            answered, declined, ran_out = self.ring("ana", status=rings.ANSWERED), self.ring("ana", status=rings.DECLINED), \
                self.ring("ana", expires_at=time.time() - 1)
            states = {name: self.ana.get(f"/api/rings/{ring['id']}").json() for name, ring in
                      (("answered", answered), ("declined", declined), ("expired", ran_out))}
        self.assertEqual({name: s["status"] for name, s in states.items()},
                         {"answered": "answered", "declined": "declined", "expired": "expired"})
        self.assertEqual({s["seconds_left"] for s in states.values()}, {0})


# -- native push --------------------------------------------------------------------------------------------------

class Relay:
    """A stand-in for the Kairos push relay (kairos-ios relay/): the same routes, the same signature check, written
    here from its README rather than from the desktop's own signing code, so a mistake in one cannot hide in the other."""
    ALERTS = ("message", "needs_you", "approval", "done")

    def __init__(self):
        self.installs, self.seen, self.denied, self.pushes, self.deleted = {}, [], 0, [], []
        self.answers = []           # statuses to answer the next pushes with, instead of sending
        self.takes_ring_end = False
        relay = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def reply(self, status, body=None, headers=None):
                raw = b"" if body is None else json.dumps(body).encode()
                self.send_response(status)
                for key, value in (headers or {}).items():
                    self.send_header(key, value)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def handle_any(self):
                raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
                relay.seen.append((self.command, self.path, raw.decode(), dict(self.headers)))
                if self.command == "POST" and self.path == "/v1/installs":
                    body = json.loads(raw)
                    if not re.fullmatch(r"[0-9a-f]{64,200}", body.get("apns_token") or "") or body.get("environment") not in ("sandbox", "production"):
                        return self.reply(400, {"error": "bad_apns_token", "message": "x"})
                    install_id, secret = "inst" + uuid.uuid4().hex[:16], "sec" + uuid.uuid4().hex + uuid.uuid4().hex
                    relay.installs[install_id] = {"verifier": hashlib.sha256(secret.encode()).hexdigest(), "secret": secret, **body}
                    return self.reply(201, {"install_id": install_id, "secret": secret})
                match = re.fullmatch(r"/v1/installs/([A-Za-z0-9_-]{16,64})(/push)?", self.path)
                install = relay.installs.get(match.group(1)) if match else None
                if not match:
                    return self.reply(404, {"error": "not_found", "message": "x"})
                if not install or not self.signed(install, raw):
                    relay.denied += 1
                    return self.reply(401, {"error": "unauthorized", "message": "Missing or invalid signature."})
                if self.command == "DELETE":
                    relay.deleted.append(match.group(1))
                    del relay.installs[match.group(1)]
                    return self.reply(204)
                if self.command == "PUT":
                    install.update(json.loads(raw))
                    return self.reply(204)
                body = json.loads(raw)
                problem = relay.check(body, install)
                if problem:
                    return self.reply(*problem)
                if relay.answers:
                    status = relay.answers.pop(0)
                    return self.reply(status, {"error": "told_to", "message": "x"}, {"Retry-After": "7"} if status == 429 else None)
                relay.pushes.append((match.group(1), body))
                return self.reply(200, {"ok": True, "apns_id": "apns-1"})

            def signed(self, install, raw):
                stamp, signature = self.headers.get("X-Kairos-Timestamp", ""), self.headers.get("X-Kairos-Signature", "")
                if not stamp.isdigit() or abs(time.time() - int(stamp)) > 120:
                    return False
                text = f"{stamp}\n{self.command}\n{self.path}\n{hashlib.sha256(raw).hexdigest()}"
                wanted = hmac.new(install["verifier"].encode(), text.encode(), hashlib.sha256).hexdigest()
                return hmac.compare_digest(wanted, signature)

            do_POST = do_PUT = do_DELETE = handle_any

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def check(self, body, install):
        """What the real relay refuses (its apns.js builders), so a shape it would reject fails here too."""
        allowed = {"alert": {"kind", "what", "who", "collapse_id", "notice", "title", "link", "request_id", "thread_id",
                             "activity_id", "activity_kind"},
                   "ring": {"kind", "ring_id", "expires_at", "who"},
                   "activity": {"kind", "event", "push_token", "content_state", "stale_date", "dismissal_date"}}
        if self.takes_ring_end:     # not in the real relay yet; switched on by the one test that looks ahead
            allowed["ring_end"] = {"kind", "ring_id", "outcome"}
        if body.get("kind") not in allowed or set(body) - allowed[body["kind"]]:
            return 400, {"error": "bad_kind", "message": "x"}
        if body["kind"] == "alert" and "notice" not in body and body.get("what") not in self.ALERTS:
            return 400, {"error": "bad_what", "message": "x"}
        if body["kind"] == "alert" and "notice" in body and body["notice"] not in ("approval", "question", "replyReady", "workDone", "workFailed"):
            return 400, {"error": "bad_notice", "message": "x"}
        if body["kind"] == "ring":
            if not isinstance(body.get("expires_at"), int) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", str(body.get("ring_id"))):
                return 400, {"error": "bad_ring", "message": "x"}
            if body["expires_at"] - time.time() < 3:
                return 409, {"error": "ring_expired", "message": "x"}
            if body["expires_at"] - time.time() > 300:
                return 400, {"error": "bad_expires_at", "message": "x"}
            if not install.get("voip_token"):
                return 409, {"error": "no_token", "message": "x"}
        if body["kind"] == "activity":
            if body.get("event") not in ("update", "end") or not re.fullmatch(r"[0-9a-fA-F]{32,512}", str(body.get("push_token"))) \
                    or not isinstance(body.get("content_state"), dict):
                return 400, {"error": "bad_activity", "message": "x"}
        return None

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class Push(Base):
    @classmethod
    def setUpClass(cls):
        reset_limits()
        cls.relay = Relay()

    @classmethod
    def tearDownClass(cls):
        cls.relay.close()
        settings_store.update_settings(**{phone_push.RELAY_SETTING: None})

    def setUp(self):
        super().setUp()
        self.token, self.device = pair("ana")
        self.ana = phone(self.token)
        self.ben_token, self.ben_device = pair("ben")
        self.ben = phone(self.ben_token)
        self.addCleanup(lambda: [phone_devices.revoke("ana", self.device), phone_devices.revoke("ben", self.ben_device)])
        for bucket in (self.relay.seen, self.relay.pushes, self.relay.deleted, self.relay.answers):
            bucket.clear()
        self.relay.installs.clear()
        self.relay.denied = 0
        with mobile_activity.database() as db:
            db.execute("DELETE FROM outbox")
            db.execute("DELETE FROM relay_removals")
        self.use_relay(self.relay.url)

    def use_relay(self, url):
        r = BROWSERS["ana"].put("/api/phone/push/relay", json={"url": url or ""})
        self.assertEqual(r.status_code, 200, r.text)

    def register(self, client=None, **fields):
        body = {"apns_token": APNS, "voip_token": None, "environment": "sandbox", "locale": "en-US", **fields}
        r = (client or self.ana).post("/api/phone/push/register", json=body)
        self.assertEqual((r.status_code, r.content), (204, b""), r.text)

    def deliver(self):
        async def run():
            async with httpx.AsyncClient(timeout=5, follow_redirects=False, trust_env=False) as client:
                await mobile_notifications.deliver_due(client)
        with mobile_activity.database() as db:   # bot pushes are held ten seconds for a burst to settle; not in a test
            db.execute("UPDATE outbox SET next_attempt=0 WHERE status='pending'")
        with patch.object(mobile_notifications.permissions, "pending_request", return_value=True):
            asyncio.run(run())

    def outbox(self, device=None):
        with mobile_activity.database() as db:
            return [dict(r) for r in db.execute("SELECT kind,status,attempts FROM outbox WHERE device_id=? ORDER BY rowid", (device or self.device,))]

    def run_for(self, client, owner, title="THE-PRIVATE-CHAT-TITLE", from_phone=True, who=""):
        # Started from the phone unless a test says otherwise, so a quick "reply ready" is not held back
        # (mobile_activity.QUIET_REPLY_SECONDS).
        session = client.post("/api/sessions", json={"title": title}).json()
        run_id = uuid.uuid4().hex
        mobile_activity.create_run(run_id, session, owner, None, "fp", who=who, from_phone=from_phone, by_hand=not from_phone)
        mobile_activity.publish(run_id, {"chunk": "THE-PRIVATE-REPLY-TEXT"})
        return run_id, session["id"]

    # -- registration ---------------------------------------------------------------------------------------------
    def test_only_a_paired_phone_registers_and_only_for_itself(self):
        body = {"apns_token": APNS, "environment": "sandbox"}
        self.assertEqual(Client(kairos.app).post("/api/phone/push/register", json=body).status_code, 401)
        r = BROWSERS["ana"].post("/api/phone/push/register", json=body)
        self.assertEqual((r.status_code, r.json()), (403, {"detail": "Only a paired phone can do this."}))
        self.assertEqual(BROWSERS["ana"].delete("/api/phone/push/register").status_code, 403)
        for bad in ({"apns_token": "nothex" * 12, "environment": "sandbox"}, {"apns_token": APNS, "environment": "staging"},
                    {"apns_token": APNS[:20], "environment": "sandbox"}, {"apns_token": APNS, "environment": "sandbox", "voip_token": "zz"},
                    {"apns_token": APNS, "environment": "sandbox", "locale": "en US; drop"}, {"environment": "sandbox"}):
            self.assertEqual(self.ana.post("/api/phone/push/register", json=bad).status_code, 422, bad)
        self.register(voip_token=VOIP.upper())
        stored = mobile_activity.phone_registration(self.device)
        self.assertEqual((stored["apns_token"], stored["voip_token"], stored["environment"], stored["locale"]), (APNS, VOIP, "sandbox", "en-US"))
        self.assertIsNone(mobile_activity.phone_registration(self.ben_device), "stored per phone")
        self.register(apns_token=APNS2)
        self.assertEqual(mobile_activity.phone_registration(self.device)["apns_token"], APNS2, "sending again replaces it")
        with mobile_activity.database() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM devices WHERE id=?", (self.device,)).fetchone()[0], 1)
        self.assertEqual(self.relay.seen, [], "registering sends nothing: the relay hears of a phone when a push is due")
        self.assertEqual(self.ana.delete("/api/phone/push/register").status_code, 204)
        self.assertIsNone(mobile_activity.phone_registration(self.device))
        self.assertEqual(self.ana.delete("/api/phone/push/register").status_code, 204, "removing twice is fine")

    def test_a_phones_push_is_not_a_browser_enrollment(self):
        self.register()
        self.assertEqual(BROWSERS["ana"].get("/api/notifications").json()["devices"], [], "not listed with browser push")
        self.assertEqual(BROWSERS["ana"].delete(f"/api/notifications/devices/{self.device}").status_code, 404)
        self.assertEqual(BROWSERS["ana"].post(f"/api/notifications/devices/{self.device}/test").status_code, 404)
        self.assertIsNotNone(mobile_activity.phone_registration(self.device))

    # -- the relay address ----------------------------------------------------------------------------------------
    def test_only_an_admin_in_a_browser_sets_the_relay_and_only_to_a_plain_https_address(self):
        self.assertEqual(BROWSERS["ben"].put("/api/phone/push/relay", json={"url": "https://relay.example"}).status_code, 403)
        self.assertEqual(BROWSERS["ana"].put("/api/phone/push/relay", json={"url": "https://relay.example"},
                                             headers={"Origin": "https://evil.example"}).status_code, 403)
        for bad in ("http://relay.example", "ftp://relay.example", "https://user:pw@relay.example", "https://relay.example/path",
                    "https://relay.example?x=1", "https://relay.example#f", "relay.example", "https://", "http://10.0.0.5:8787",
                    "https://relay.example:notaport", "https://relay .example"):
            r = BROWSERS["ana"].put("/api/phone/push/relay", json={"url": bad})
            self.assertEqual(r.status_code, 400, bad)
        self.assertEqual(phone_push.relay_url(), self.relay.url, "a refused address changes nothing")
        for on, more in ((True, {"mode": "own", "default_available": False}), (False, {})):   # off: an older page's answer
            with self.subTest(on), patch.dict(host_features.FEATURES, {"phone_push_default": on}):
                self.assertEqual(BROWSERS["ana"].put("/api/phone/push/relay", json={"url": " https://relay.example/ "}).json(), {"url": "https://relay.example", **more})
                self.assertEqual(BROWSERS["ana"].get("/api/phone/push/relay").json(), {"url": "https://relay.example", **more})
        self.use_relay("")
        self.assertIsNone(phone_push.relay_url())

    # -- the relay every install starts with (host feature phone_push_default) --------------------------------------
    def with_default(self, address=None):
        """The feature on, with the pretend relay standing in for the live one. Nothing here can reach the live one."""
        for change in (patch.dict(host_features.FEATURES, {"phone_push_default": True}),
                       patch.dict(os.environ, {phone_push.DEFAULT_RELAY_ENV: self.relay.url if address is None else address})):
            change.start()
            self.addCleanup(change.stop)
        settings_store.update_settings(**{phone_push.RELAY_SETTING: None})

    def relay_page(self, **body):
        r = BROWSERS["ana"].put("/api/phone/push/relay", json=body) if body else BROWSERS["ana"].get("/api/phone/push/relay")
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()

    def notice(self, client=None):
        return {d["id"]: d.get("notifications") for d in (client or BROWSERS["ana"]).get("/api/phone/devices").json()["devices"]}[self.device]

    def test_a_new_install_sends_phone_pushes_with_nothing_set_up(self):
        self.with_default()
        self.assertEqual(self.relay_page(), {"url": "", "mode": "default", "default_available": True})
        self.assertEqual(self.notice(), "not_allowed", "paired, but it has not sent its push token")
        self.register()
        self.assertEqual(self.notice(), "on")
        run_id, _ = self.run_for(self.ana, "ana")
        mobile_activity.publish(run_id, {}, "completed")
        mobile_activity.enqueue(run_id, "completed")
        self.deliver()
        self.assertEqual(len(self.relay.pushes), 1)
        self.assertNotIn("THE-PRIVATE-REPLY-TEXT", repr(self.relay.seen))

    def test_off_and_an_admins_own_relay_are_kept_and_never_replaced_by_the_default(self):
        self.with_default(address="https://default-relay.example")
        own = self.relay_page(mode="own", url=self.relay.url)
        self.assertEqual((own["mode"], own["url"], phone_push.relay_url()), ("own", self.relay.url, self.relay.url))
        self.assertEqual(self.relay_page(mode="off")["mode"], "off")
        self.assertIsNone(phone_push.relay_url())
        self.register()
        self.assertEqual(self.notice(), "off")
        run_id, _ = self.run_for(self.ana, "ana")
        mobile_activity.publish(run_id, {}, "completed")
        mobile_activity.enqueue(run_id, "completed")
        self.assertEqual(self.outbox(), [], "off queues nothing")
        # An older page sends only an address: empty meant "no notifications", and still does.
        self.assertEqual(self.relay_page(mode="default")["mode"], "default")
        self.assertEqual(phone_push.relay_url(), "https://default-relay.example")
        self.assertEqual(self.relay_page(url="")["mode"], "off")
        # What was saved by hand and is not a relay address is off, not somebody else's relay.
        for broken in ("http://relay.example", "https://relay.example/path", 5, ""):
            settings_store.update_settings(**{phone_push.RELAY_SETTING: broken})
            self.assertEqual(phone_push.relay_choice(), ("off", None), broken)
        self.assertEqual(BROWSERS["ana"].put("/api/phone/push/relay", json={"mode": "own", "url": ""}).status_code, 400)
        self.assertEqual(BROWSERS["ana"].put("/api/phone/push/relay", json={"mode": "surprise"}).status_code, 422)
        for mode in ("default", "off", "own"):
            self.assertEqual(BROWSERS["ben"].put("/api/phone/push/relay", json={"mode": mode, "url": "https://x.example"}).status_code, 403)

    def test_an_empty_address_saved_while_the_feature_is_off_stays_off_when_it_comes_on(self):
        with patch.dict(host_features.FEATURES, {"phone_push_default": False}):
            self.use_relay("")
            self.assertEqual(BROWSERS["ana"].get("/api/phone/push/relay").json(), {"url": ""}, "the old page's answer is unchanged")
            self.assertNotIn("notifications", BROWSERS["ana"].get("/api/phone/devices").json()["devices"][0])
        with patch.dict(host_features.FEATURES, {"phone_push_default": True}), \
                patch.dict(os.environ, {phone_push.DEFAULT_RELAY_ENV: self.relay.url}):
            self.assertEqual(phone_push.relay_choice(), ("off", None))

    def test_the_feature_off_or_the_default_taken_out_means_no_relay(self):
        settings_store.update_settings(**{phone_push.RELAY_SETTING: None})
        with patch.dict(os.environ, {phone_push.DEFAULT_RELAY_ENV: self.relay.url}):
            self.assertEqual(phone_push.relay_choice(), ("default", self.relay.url), "on by default since 2.4.0")
            with patch.dict(host_features.FEATURES, {"phone_push_default": False}):
                self.assertIsNone(phone_push.relay_url(), "no relay with the feature off")
        for none in ("off", "", "not an address"):
            with self.subTest(none):
                self.with_default(address=none)
                self.assertEqual(self.relay_page(), {"url": "", "mode": "off", "default_available": False})
                self.assertEqual(BROWSERS["ana"].put("/api/phone/push/relay", json={"mode": "default"}).status_code, 400)

    def test_the_page_says_when_the_relay_did_not_take_a_phone(self):
        self.with_default()
        self.register()
        mobile_activity.phone_set_relay(self.device, {"url": self.relay.url, "refused": True})
        self.assertEqual(self.notice(), "refused")
        self.register(apns_token=APNS2)
        self.assertEqual(self.notice(), "on", "a new token is tried again")

    def test_the_shipped_default_is_a_plain_https_address_and_no_suite_can_reach_it(self):
        self.assertEqual(phone_push.check_relay_url(phone_push.DEFAULT_RELAY), phone_push.DEFAULT_RELAY)
        self.assertTrue(phone_push.DEFAULT_RELAY.startswith("https://"))
        self.assertEqual(os.environ.get(phone_push.DEFAULT_RELAY_ENV), "off")
        with patch.dict(host_features.FEATURES, {"phone_push_default": True}):
            settings_store.update_settings(**{phone_push.RELAY_SETTING: None})
            self.assertIsNone(phone_push.relay_url())

    def test_with_no_relay_address_nothing_is_queued_or_sent_and_nothing_breaks(self):
        self.use_relay("")
        self.register(voip_token=VOIP)
        run_id, _ = self.run_for(self.ana, "ana")
        self.assertEqual(self.ana.post("/api/phone/push/activity", json={"activity_id": run_id, "kind": "chat_run", "push_token": ACTIVITY_TOKEN}).status_code, 204)
        mobile_activity.publish(run_id, {}, "completed")
        mobile_activity.enqueue(run_id, "completed")
        mobile_activity.enqueue_bot("bot_needs_you", "bot1", auth_manager.is_admin, account=auth_manager.account_id("ana"))
        mobile_activity.enqueue_ring("ana", {"id": "r" * 32, "agent_id": "bot1", "bot_name": "Kip", "expires_at": time.time() + 60})
        self.assertEqual(self.outbox(), [])
        self.deliver()
        self.assertEqual(self.relay.seen, [])
        self.assertEqual(self.ana.delete(f"/api/phone/devices/{self.device}").status_code, 204)
        self.deliver()
        self.assertEqual(self.relay.seen, [], "not even the goodbye is sent anywhere")

    # -- sending --------------------------------------------------------------------------------------------------
    def test_a_finished_chat_reaches_the_phone_through_the_relay_signed_and_with_no_message_text(self):
        self.register()
        self.register(self.ben)
        run_id, session_id = self.run_for(self.ana, "ana")
        mobile_activity.publish(run_id, {}, "completed")
        mobile_activity.enqueue(run_id, "completed")
        self.deliver()
        self.assertEqual(self.relay.denied, 0, "every signed request passed the relay's own check")
        self.assertEqual([(m, p) for m, p, _, _ in self.relay.seen][0], ("POST", "/v1/installs"))
        self.assertEqual(json.loads(self.relay.seen[0][2]), {"apns_token": APNS, "voip_token": None, "environment": "sandbox"})
        self.assertEqual(len(self.relay.installs), 1, "only the phone with something due is registered")
        install_id = next(iter(self.relay.installs))
        # Who, what kind, the chat's title (the phone is not set to Private) and ids to open it.
        self.assertEqual(self.relay.pushes, [(install_id, {
            "kind": "alert", "what": "message", "who": "Kairos", "collapse_id": "kairos-" + run_id, "notice": "replyReady",
            "link": "kairos-agents://chat/" + session_id, "thread_id": "chat-" + session_id, "title": "THE-PRIVATE-CHAT-TITLE",
            "activity_id": run_id, "activity_kind": "reply"})])
        self.assertEqual(self.outbox(), [{"kind": "completed", "status": "sent", "attempts": 1}])
        self.assertEqual(self.outbox(self.ben_device), [], "ben's phone gets nothing of ana's")
        everything = json.dumps(self.relay.seen)
        for private in ("THE-PRIVATE-REPLY-TEXT", "ana", self.token, self.device):
            self.assertNotIn(private, everything)
        self.deliver()
        self.assertEqual(len(self.relay.pushes), 1, "sent once")

    def test_private_on_the_phone_keeps_the_chat_title_out_of_every_push(self):
        self.register()
        self.assertEqual(mobile_activity.phone_registration(self.device)["detail"], "generic", "an older phone sends no level")
        self.register(detail="somethingNew")
        self.assertEqual(mobile_activity.phone_registration(self.device)["detail"], "generic", "an unknown level counts as generic")
        self.assertEqual(self.ana.post("/api/phone/push/register", json={"apns_token": APNS, "environment": "sandbox",
                                                                          "detail": "x; drop"}).status_code, 422)
        self.register(detail="hideTitles")
        self.assertEqual(mobile_activity.phone_registration(self.device)["detail"], "hideTitles")
        run_id, _ = self.run_for(self.ana, "ana")
        mobile_activity.publish(run_id, {}, "completed")
        mobile_activity.enqueue(run_id, "completed")
        mobile_activity.enqueue(run_id, "permission", {"id": "p7", "expires_at": time.time() + 300})
        self.deliver()
        self.assertEqual([body["notice"] for _, body in self.relay.pushes], ["replyReady", "approval"])
        for _, body in self.relay.pushes:
            self.assertNotIn("title", body)
        self.assertNotIn("THE-PRIVATE-CHAT-TITLE", json.dumps(self.relay.seen), "the relay never receives the title")
        with mobile_activity.database() as db:
            self.assertNotIn("THE-PRIVATE-CHAT-TITLE", json.dumps([r[0] for r in db.execute("SELECT payload FROM outbox")]))
        # Queued while generic, sent after the person turned Private on: the title still stays home.
        self.register(detail="generic")
        queued, _ = self.run_for(self.ana, "ana")
        mobile_activity.publish(queued, {}, "completed")
        mobile_activity.enqueue(queued, "completed")
        self.register(detail="hideTitles")
        self.deliver()
        self.assertNotIn("title", self.relay.pushes[-1][1])
        # And back to generic: titles return.
        self.register(detail="generic")
        later, _ = self.run_for(self.ana, "ana")
        mobile_activity.publish(later, {}, "completed")
        mobile_activity.enqueue(later, "completed")
        self.deliver()
        self.assertEqual(self.relay.pushes[-1][1]["title"], "THE-PRIVATE-CHAT-TITLE")

    def test_a_turn_sent_from_the_phone_is_marked_on_the_model_chat_and_the_bot_chat_paths(self):
        from services import bot_chat_service, chat_live
        seen = []

        def fake_start(*args, **kwargs):
            seen.append(("model", kwargs.get("from_phone")))
            return {"turn_id": "t1"}

        async def fake_send(owner, sid, body):
            seen.append(("bot", body.get("from_phone", False)))
            return {"turn_id": "t2", "queued": False, "queue_id": None, "reason": None}

        body = {"session_id": "s1", "message": "hello", "attachment_ids": [], "references": []}
        with patch.object(chat_live, "require_session", return_value={"id": "s1"}), patch.object(chat_live, "start", fake_start):
            self.assertEqual(self.ana.post("/api/chat/live", json=body).status_code, 200)
            self.assertEqual(BROWSERS["ana"].post("/api/chat/live", json=body).status_code, 200)
        bot_session = {"id": "s1", "agent_id": "bot1"}
        with patch.object(chat_live, "require_session", return_value=bot_session),                 patch.object(bot_chat_service, "send", fake_send),                 patch("core.bot_message_tree.ensure", return_value={"thread": {"active_leaf_id": None}}):
            self.assertEqual(self.ana.post("/api/chat/live", json=body).status_code, 200)
            self.assertEqual(BROWSERS["ana"].post("/api/chat/live", json=body).status_code, 200)
        self.assertEqual(seen, [("model", True), ("model", False), ("bot", True), ("bot", False)])
        # The bot path keeps the mark through to the turn it starts, and a retry still matches the same send.
        payload = bot_chat_service._clean_payload({"send_id": "x" * 8, "text": "hi", "mode": None, "from_phone": True})
        self.assertTrue(payload["from_phone"])
        self.assertNotIn("from_phone", bot_chat_service._shown(payload))
        started = []
        with patch.object(bot_chat_service, "_context_note", return_value=""), patch.object(bot_chat_service, "_runtime"),                 patch.object(bot_chat_service.chat_live, "start", lambda *a, **k: started.append(k.get("from_phone"))):
            bot_chat_service._launch("ana", "s1", {"id": "bot1"}, payload, 0, "g1", "")
            bot_chat_service._launch("ana", "s1", {"id": "bot1"}, {**payload, "from_phone": False}, 0, "g2", "")
        self.assertEqual(started, [True, False])

    def test_paired_phone_turn_uses_the_accounts_reply_setting(self):
        from core import system_prompt
        from services import chat_live, chat_service

        browser = BROWSERS["ana"]
        session = self.ana.post("/api/sessions", json={}).json()
        original = browser.get("/api/settings").json()["chat_reply_style"]
        self.addCleanup(browser.post, "/api/settings/reply-style", json={"style": original})
        endpoint = {"id": "phone-claude", "kind": "claude_cli", "model": "fixture"}
        prompts = []

        def start(session_id, *_args, **_kwargs):
            brain = chat_service._build_brain(endpoint, session_id)
            prompts.append(brain._options().system_prompt["append"])
            return {"turn_id": "phone-turn"}

        with patch.object(chat_live, "start", side_effect=start):
            for style in ("direct", "detailed"):
                self.assertEqual(browser.post("/api/settings/reply-style", json={"style": style}).status_code, 200)
                self.assertEqual(self.ana.post("/api/chat/live", json={
                    "session_id": session["id"], "message": "Hello",
                }).status_code, 200)
        self.assertIn(system_prompt.REPLY_STYLE, prompts[0])
        self.assertIn(system_prompt.DETAILED_REPLY_STYLE, prompts[1])

    def test_a_turn_sent_at_the_desktop_is_marked_by_hand_and_a_drained_one_is_not(self):
        from services import bot_chat_service
        payload = bot_chat_service._clean_payload({"send_id": "x" * 8, "text": "hi", "mode": None, "by_hand": True})
        self.assertTrue(payload["by_hand"])
        self.assertNotIn("by_hand", bot_chat_service._shown(payload))
        phone = bot_chat_service._clean_payload({"send_id": "x" * 8, "text": "hi", "mode": None, "from_phone": True, "by_hand": True})
        self.assertNotIn("by_hand", phone)
        started = []
        with patch.object(bot_chat_service, "_context_note", return_value=""), patch.object(bot_chat_service, "_runtime"), \
                patch.object(bot_chat_service.chat_live, "start", lambda *a, **k: started.append(k.get("by_hand"))):
            bot_chat_service._launch("ana", "s1", {"id": "bot1"}, payload, 0, "g1", "", by_hand=True)
            bot_chat_service._launch("ana", "s1", {"id": "bot1"}, payload, 0, "g2", "")   # a queued message drained later
        self.assertEqual(started, [True, False])

    def test_a_quick_bot_turn_at_the_desktop_sends_nothing_and_one_the_bot_launched_sends_one(self):
        self.register()
        quick, _ = self.run_for(self.ana, "ana", from_phone=False)
        mobile_activity.enqueue(quick, "completed")
        mobile_activity.enqueue_bot("bot_results", "bot1", auth_manager.is_admin, account=auth_manager.account_id("ana"), turn_id=quick)
        self.assertEqual(self.outbox(), [], "the person started it at the desktop and is there")
        session = self.ana.post("/api/sessions", json={"title": "Goal"}).json()
        step = uuid.uuid4().hex
        mobile_activity.create_run(step, session, "ana", None, "fp")   # a goal step the bot launched itself
        mobile_activity.enqueue(step, "completed")
        mobile_activity.enqueue_bot("bot_results", "bot1", auth_manager.is_admin, account=auth_manager.account_id("ana"), turn_id=step)
        self.assertEqual([row["kind"] for row in self.outbox()], ["completed"], "one notification, not none and not two")

    def test_a_quick_reply_at_the_desktop_is_not_pushed_but_a_long_one_a_phones_and_the_rest_are(self):
        self.register()
        quick, _ = self.run_for(self.ana, "ana", from_phone=False, who="Claude Opus")
        mobile_activity.enqueue(quick, "completed")
        self.assertEqual(self.outbox(), [], "under 30 seconds and started at the desktop: the person was there")
        mobile_activity.enqueue(quick, "failed")
        mobile_activity.enqueue(quick, "permission", {"id": "p9", "expires_at": time.time() + 300})
        self.assertEqual([row["kind"] for row in self.outbox()], ["failed", "permission"], "failures and approvals always go")
        long_run, _ = self.run_for(self.ana, "ana", from_phone=False, who="Claude Opus")
        with mobile_activity.database() as db:
            row = db.execute("SELECT snapshot FROM activity WHERE id=?", (long_run,)).fetchone()
            snap = json.loads(row[0])
            snap["started_at"] -= mobile_activity.QUIET_REPLY_SECONDS
            db.execute("UPDATE activity SET snapshot=? WHERE id=?", (json.dumps(snap), long_run))
        mobile_activity.enqueue(long_run, "completed")
        phone_run, _ = self.run_for(self.ana, "ana", from_phone=True)
        mobile_activity.enqueue(phone_run, "completed")
        self.assertEqual([row["kind"] for row in self.outbox()], ["failed", "permission", "completed", "completed"])
        self.deliver()
        sent = [body for _, body in self.relay.pushes]
        self.assertEqual([(b["notice"], b["who"]) for b in sent],
                         [("workFailed", "Claude Opus"), ("approval", "Claude Opus"), ("replyReady", "Claude Opus"), ("replyReady", "Kairos")])
        self.assertEqual(sent[1]["request_id"], "p9")
        self.assertTrue(sent[1]["link"].startswith("kairos-agents://chat/"), "a model chat's approval opens the chat")

    def test_the_relays_secret_is_kept_encrypted_and_never_shown(self):
        self.register()
        run_id, _ = self.run_for(self.ana, "ana")
        mobile_activity.publish(run_id, {}, "completed")
        mobile_activity.enqueue(run_id, "completed")
        self.deliver()
        install_id, install = next(iter(self.relay.installs.items()))
        stored = mobile_activity.phone_registration(self.device)["relay"]
        self.assertEqual((stored["install_id"], stored["url"], stored["synced"]), (install_id, self.relay.url, True))
        self.assertNotEqual(stored["secret"], install["secret"])
        from core import secret_storage
        self.assertEqual(secret_storage.decrypt_install(stored["secret"]), install["secret"])
        db = sqlite3.connect(mobile_activity.DB_FILE)
        try:
            dump = "\n".join(db.iterdump())
        finally:
            db.close()
        self.assertNotIn(install["secret"], dump)
        for client in (self.ana, BROWSERS["ana"]):
            for path in ("/api/phone/devices", "/api/phone/session", "/api/notifications", "/api/settings", "/api/phone/home"):
                text = client.get(path).text
                self.assertNotIn(install["secret"], text, path)
                self.assertNotIn(stored["secret"], text, path)
                self.assertNotIn(APNS, text, path)

    def test_each_kind_maps_to_the_relays_words(self):
        self.register()
        run_id, _ = self.run_for(self.ana, "ana")
        mobile_activity.enqueue(run_id, "permission", {"id": "p1", "expires_at": time.time() + 300})
        mobile_activity.enqueue(run_id, "permission", {"id": "q1", "kind": "question", "expires_at": time.time() + 300})
        mobile_activity.enqueue(run_id, "failed")
        bot = BROWSERS["ana"].post("/api/agents", json={"name": "Scout"})
        self.assertLess(bot.status_code, 300, bot.text)
        bot_id = bot.json()["id"]
        with accounts.as_account(auth_manager.account_id("ana")):
            mobile_activity.enqueue_bot("bot_needs_you", bot_id, auth_manager.is_admin)
            mobile_activity.enqueue_bot("bot_results", bot_id, auth_manager.is_admin)
        self.deliver()
        sent = [body for _, body in self.relay.pushes]
        self.assertEqual([(b["kind"], b["what"], b["who"]) for b in sent],
                         [("alert", "approval", "Kairos"), ("alert", "needs_you", "Kairos"), ("alert", "needs_you", "Kairos"),
                          ("alert", "needs_you", "Scout"), ("alert", "done", "Scout")])
        self.assertEqual(self.relay.denied, 0)
        self.assertEqual({row["status"] for row in self.outbox()}, {"sent"})

    def test_a_bots_push_reaches_only_the_phones_of_its_own_account(self):
        self.register()
        auth_manager._users["users"]["ben"]["is_admin"] = True   # even were ben an admin, ana's bot is not his
        try:
            self.register(self.ben)
            with accounts.as_account(auth_manager.account_id("ana")):
                mobile_activity.enqueue_bot("bot_needs_you", "bot1", auth_manager.is_admin)
            mobile_activity.enqueue_bot("bot_results", "bot1", auth_manager.is_admin)   # no account known: no phone at all
        finally:
            auth_manager._users["users"]["ben"]["is_admin"] = False
        self.assertEqual([row["kind"] for row in self.outbox()], ["bot_needs_you"])
        self.assertEqual(self.outbox(self.ben_device), [])

    def test_a_ring_is_a_call_with_who_and_until_when_and_never_why(self):
        self.register(voip_token=VOIP)
        account = auth_manager.account_id("ana")
        now = time.time()
        ring = {"id": uuid.uuid4().hex, "bot_id": "bot1", "agent_id": "bot1", "bot_name": "Kip", "owner": "ana", "reason": "THE-PRIVATE-REASON",
                "created_at": now, "expires_at": now + 60, "status": rings.RINGING, "invocation_id": "i1"}
        with rings._lock:
            rings._save(account, [ring])
        mobile_activity.enqueue_ring("ana", ring)
        self.assertEqual(self.outbox(), [{"kind": "bot_call", "status": "pending", "attempts": 0}], "one push, not the browser's three")
        self.deliver()
        self.assertEqual(self.relay.denied, 0)
        (_, body), = self.relay.pushes
        self.assertEqual(body, {"kind": "ring", "ring_id": ring["id"], "who": "Kip", "expires_at": int(now + 60)})
        self.assertNotIn("THE-PRIVATE-REASON", json.dumps(self.relay.seen))
        # The ring ends: a browser would get a closing push; a phone asks GET /api/rings/{id} instead.
        rings.decline(account, "ana", ring["id"])
        self.deliver()
        self.assertEqual(len(self.relay.pushes), 1)
        self.assertEqual(self.ana.get(f"/api/rings/{ring['id']}").json()["status"], "declined")

    def test_the_end_of_a_ring_is_never_a_call_push(self):
        # The phone wants the end of a ring as a background push (every call push must show an incoming call). The relay
        # has no such push yet, so today nothing is queued or sent for it; the day it has one, this is what goes out.
        self.assertIsNone(phone_push.message_for("bot_call_end", {"ring_id": "r1", "outcome": "answered"}, {"voip_token": VOIP}))
        self.register(voip_token=VOIP)
        account = auth_manager.account_id("ana")
        now = time.time()
        ring = {"id": uuid.uuid4().hex, "bot_id": "bot1", "agent_id": "bot1", "bot_name": "Kip", "owner": "ana", "reason": "x",
                "created_at": now, "expires_at": now + 60, "status": rings.RINGING, "invocation_id": "i9"}
        with rings._lock:
            rings._save(account, [ring])
        self.relay.takes_ring_end = True
        self.addCleanup(setattr, self.relay, "takes_ring_end", False)
        with patch.object(phone_push, "RELAY_KINDS", phone_push.RELAY_KINDS | {"ring_end"}):
            mobile_activity.enqueue_ring("ana", ring)
            self.deliver()
            with patch.object(rings, "_missed_item"):
                rings.decline(account, "ana", ring["id"])
            self.assertEqual([row["kind"] for row in self.outbox()], ["bot_call", "bot_call_end"])
            self.deliver()
        self.assertEqual([body["kind"] for _, body in self.relay.pushes], ["ring", "ring_end"])
        self.assertEqual(self.relay.pushes[-1][1], {"kind": "ring_end", "ring_id": ring["id"], "outcome": "declined"})
        self.assertEqual(self.relay.denied, 0)

    def test_an_ended_live_activity_leaves_on_its_own_and_is_silent(self):
        def end(state):
            return phone_push.message_for("activity", {"event": "end", "push_token": ACTIVITY_TOKEN, "state": state}, {}, now=1000)
        self.assertEqual(end("completed")["dismissal_date"], 1000 + 5 * 60)
        self.assertEqual(end("stopped")["dismissal_date"], 1000 + 5 * 60)
        self.assertEqual(end("failed")["dismissal_date"], 1000 + 30 * 60)
        for state in ("completed", "failed", "stopped"):
            self.assertFalse({"what", "notice", "who", "alert"} & set(end(state)), "no alert rides on an end")

    def test_what_the_phone_reads_is_built_and_only_what_the_relay_takes_is_sent(self):
        # kairos-ios docs/coverage/native.md "Push payload": the fields a tap and the action buttons need.
        approval = phone_push.native_alert("permission", {"session_id": "s1", "run_id": "t1", "request_id": "p1", "agent_id": "b1",
                                                          "title": "Plan\nthe launch"})
        self.assertEqual(approval, {"notice": "approval", "link": "kairos-agents://approval/p1?bot=b1", "thread_id": "bot-b1",
                                    "title": "Plan the launch", "request_id": "p1", "activity_id": "t1", "activity_kind": "reply"})
        # A model chat's approval or question opens the chat, where it is shown, and keeps its request for the buttons.
        question = phone_push.native_alert("permission", {"session_id": "s1", "request_id": "q1", "ask": "question"})
        self.assertEqual((question["notice"], question["link"], question["request_id"], question["thread_id"]),
                         ("question", "kairos-agents://chat/s1", "q1", "chat-s1"))
        self.assertEqual(phone_push.native_alert("completed", {"session_id": "s1", "run_id": "t1"})["link"], "kairos-agents://chat/s1")
        self.assertEqual(phone_push.native_alert("completed", {"session_id": "s1"})["notice"], "replyReady")
        self.assertEqual(phone_push.native_alert("failed", {"session_id": "s1"})["notice"], "workFailed")
        self.assertEqual(phone_push.native_alert("bot_results", {"agent_id": "b1"}),
                         {"notice": "workDone", "link": "kairos-agents://bot/b1", "thread_id": "bot-b1"})
        self.assertEqual(phone_push.native_alert("bot_needs_you", {"agent_id": "b1"})["notice"], "question")
        # A bot's failure with no chat run behind it: "Couldn't finish", opens the bot, and no run to try again.
        self.assertEqual(phone_push.message_for("failed", {"agent_id": "b1", "who": "Scout", "collapse_id": "kairos-bot-b1"}, {}),
                         {"kind": "alert", "what": "needs_you", "who": "Scout", "collapse_id": "kairos-bot-b1", "notice": "workFailed",
                          "link": "kairos-agents://bot/b1", "thread_id": "bot-b1"})
        # The relay takes the kind, who, the chat title, the link and the ids (relay/README.md); never message text.
        payload = {"session_id": "s1", "run_id": "t1", "request_id": "p1", "agent_id": "b1", "who": "Scout", "collapse_id": "kairos-t1",
                   "title": "Plan the launch", "text": "SECRET", "body": "SECRET"}
        self.assertEqual(phone_push.message_for("permission", payload, {}),
                         {"kind": "alert", "what": "approval", "who": "Scout", "collapse_id": "kairos-t1", "notice": "approval",
                          "link": "kairos-agents://approval/p1?bot=b1", "thread_id": "bot-b1", "title": "Plan the launch",
                          "request_id": "p1", "activity_id": "t1", "activity_kind": "reply"})
        ring = phone_push.message_for("bot_call", {"ring_id": "r1", "agent_id": "b1", "who": "Kip", "expires_at": time.time() + 60}, {"voip_token": VOIP})
        self.assertEqual(set(ring), {"kind", "ring_id", "who", "expires_at"})
        with patch.dict(phone_push.RELAY_FIELDS, {"ring": phone_push.RELAY_FIELDS["ring"] | {"agent_id", "bot_name"}}):
            ring = phone_push.message_for("bot_call", {"ring_id": "r1", "agent_id": "b1", "who": "Kip", "expires_at": time.time() + 60}, {"voip_token": VOIP})
            self.assertEqual((ring["agent_id"], ring["bot_name"]), ("b1", "Kip"))

    def test_a_ring_that_already_ended_is_not_sent_and_a_phone_without_a_call_token_gets_an_alert(self):
        self.register()   # no VoIP token
        account = auth_manager.account_id("ana")
        now = time.time()
        ring = {"id": uuid.uuid4().hex, "bot_id": "bot1", "agent_id": "bot1", "bot_name": "Kip", "owner": "ana", "reason": "x",
                "created_at": now, "expires_at": now + 60, "status": rings.RINGING, "invocation_id": "i2"}
        with rings._lock:
            rings._save(account, [ring])
        mobile_activity.enqueue_ring("ana", ring)
        self.deliver()
        # The old style "Kip needs you" (no notice kind for a ring); the relay passes a link on only with a notice.
        self.assertEqual([body for _, body in self.relay.pushes], [{"kind": "alert", "what": "needs_you", "who": "Kip", "collapse_id": "ring-" + ring["id"],
                                                                    "link": f"kairos-agents://ring/{ring['id']}?bot=bot1"}])
        self.relay.pushes.clear()
        ended = {**ring, "id": uuid.uuid4().hex, "status": rings.ANSWERED, "invocation_id": "i3"}
        with rings._lock:
            rings._save(account, [ended])
        mobile_activity.enqueue_ring("ana", ended)
        self.deliver()
        self.assertEqual(self.relay.pushes, [], "answered elsewhere before the push left: nothing rings")

    def test_a_live_activity_gets_generic_updates_for_the_callers_own_run_only(self):
        self.register()
        run_id, _ = self.run_for(self.ana, "ana")
        bens_run, _ = self.run_for(self.ben, "ben")
        body = {"activity_id": run_id, "kind": "chat_run", "push_token": ACTIVITY_TOKEN}
        self.assertEqual(BROWSERS["ana"].post("/api/phone/push/activity", json=body).status_code, 403, "a phone's own call")
        self.assertEqual(self.ana.post("/api/phone/push/activity", json={**body, "activity_id": bens_run}).status_code, 404, "not her run")
        self.assertEqual(self.ana.post("/api/phone/push/activity", json={**body, "activity_id": "nosuchrun"}).status_code, 404)
        for bad in ({**body, "kind": "anything"}, {**body, "push_token": "xyz"}, {**body, "activity_id": "a/b"},
                    {**body, "kind": "start"}, {**body, "activity_id": "push-to-start"}):
            self.assertEqual(self.ana.post("/api/phone/push/activity", json=bad).status_code, 422, bad)
        for kind in ("task", "team", "render", "forge", "call"):   # the phone's other kinds: taken for a run that is hers
            self.assertEqual(self.ana.post("/api/phone/push/activity", json={**body, "kind": kind}).status_code, 204, kind)
            self.assertEqual(self.ana.post("/api/phone/push/activity", json={**body, "kind": kind, "activity_id": "ring-or-job-1"}).status_code, 404, kind)
        start = self.ana.post("/api/phone/push/activity", json={"activity_id": "push-to-start", "kind": "start", "push_token": "e5" * 40})
        self.assertEqual(start.status_code, 204, "the push-to-start token is kept with the phone")
        self.assertEqual(mobile_activity.phone_registration(self.device)["push_to_start"]["push_token"], "e5" * 40)
        r = self.ana.post("/api/phone/push/activity", json={**body, "kind": "reply"})
        self.assertEqual((r.status_code, r.content), (204, b""))
        mobile_activity.publish(run_id, {"chunk": "MORE-PRIVATE-TEXT"})                     # no change of state: no push
        mobile_activity.publish(run_id, {"permission": {"id": "p1", "expires_at": time.time() + 300}})
        self.deliver()
        mobile_activity.publish(run_id, {"permission_closed": "p1"})
        mobile_activity.publish(run_id, {"tool_step": {"name": "PRIVATE-STEP"}})
        mobile_activity.publish(run_id, {}, "completed")
        self.deliver()
        sent = [body for _, body in self.relay.pushes]
        self.assertEqual([(b["kind"], b["event"], b["content_state"]["phase"], b["content_state"]["step"]) for b in sent],
                         [("activity", "update", "waiting", "Waiting for you"), ("activity", "update", "running", "Working"),
                          ("activity", "end", "done", "Done")])
        self.assertEqual({b["push_token"] for b in sent}, {ACTIVITY_TOKEN})
        # Every key the phone's ContentState decodes (kairos-ios KairosActivity.swift), and nothing of the chat's.
        state = sent[-1]["content_state"]
        self.assertEqual(set(state), {"phase", "step", "detail", "stage", "helpers", "startedAt", "muted"})
        self.assertEqual((state["detail"], state["stage"], state["helpers"], state["muted"]), ("", 0, [], False))
        started = mobile_activity.read_run(run_id)["snapshot"]["started_at"]
        self.assertAlmostEqual(state["startedAt"], started - 978307200, places=3, msg="seconds since 2001, as ActivityKit reads a Date")
        self.assertIn("stale_date", sent[0])
        self.assertIn("dismissal_date", sent[-1])
        self.assertNotIn("alert", sent[-1], "the end of a Live Activity is silent")
        for private in ("MORE-PRIVATE-TEXT", "PRIVATE-STEP", "THE-PRIVATE-CHAT-TITLE"):
            self.assertNotIn(private, json.dumps(self.relay.seen))
        self.assertEqual(mobile_activity.phone_registration(self.device)["activities"], {}, "an ended activity's token is forgotten")
        self.assertEqual(self.relay.denied, 0)

    def test_new_tokens_are_sent_to_the_relay_before_the_next_push(self):
        self.register()
        run_id, _ = self.run_for(self.ana, "ana")
        mobile_activity.enqueue(run_id, "failed")
        self.deliver()
        install_id = next(iter(self.relay.installs))
        self.register(apns_token=APNS2, voip_token=VOIP, environment="production")
        self.assertFalse(mobile_activity.phone_registration(self.device)["relay"]["synced"])
        mobile_activity.enqueue(run_id, "completed")
        self.deliver()
        calls = [(m, p) for m, p, _, _ in self.relay.seen]
        self.assertEqual(calls[-2:], [("PUT", f"/v1/installs/{install_id}"), ("POST", f"/v1/installs/{install_id}/push")])
        self.assertEqual({k: self.relay.installs[install_id][k] for k in ("apns_token", "voip_token", "environment")},
                         {"apns_token": APNS2, "voip_token": VOIP, "environment": "production"})
        self.assertEqual(len(self.relay.installs), 1, "the same registration, updated")
        self.assertEqual(self.relay.denied, 0)

    def test_what_the_relay_answers_decides_what_happens_next(self):
        self.register()
        run_id, _ = self.run_for(self.ana, "ana")
        # Busy (429 with Retry-After, 503): kept and tried again. Refused (422): dropped, not retried.
        mobile_activity.enqueue(run_id, "completed")
        self.relay.answers[:] = [429]
        self.deliver()
        self.assertEqual(self.outbox(), [{"kind": "completed", "status": "pending", "attempts": 1}])
        self.relay.answers[:] = [503]
        self.deliver()
        self.assertEqual(self.outbox(), [{"kind": "completed", "status": "pending", "attempts": 2}])
        self.relay.answers[:] = [422]
        self.deliver()
        self.assertEqual(self.outbox(), [{"kind": "completed", "status": "failed", "attempts": 3}])
        self.deliver()
        self.assertEqual(self.relay.pushes, [], "a refused push is not sent again")
        # The relay forgot this phone (401): register again and the retry goes through.
        self.relay.installs.clear()
        mobile_activity.enqueue(run_id, "failed")
        self.deliver()
        self.assertEqual(self.outbox()[-1], {"kind": "failed", "status": "pending", "attempts": 1})
        self.assertNotIn("relay", mobile_activity.phone_registration(self.device))
        self.deliver()
        self.assertEqual(self.outbox()[-1], {"kind": "failed", "status": "sent", "attempts": 2})
        self.assertEqual(len(self.relay.pushes), 1)
        # Apple says the phone's token is gone (410): the push registration is dropped, and the relay is told to forget it.
        mobile_activity.enqueue(run_id, "permission", {"id": "p7", "expires_at": time.time() + 300})
        self.relay.answers[:] = [410]
        self.deliver()
        self.assertIsNone(mobile_activity.phone_registration(self.device))
        self.assertEqual(self.outbox(), [])
        self.deliver()
        self.assertEqual(len(self.relay.deleted), 1)
        self.assertEqual(self.ana.get("/api/phone/session").status_code, 200, "the phone itself stays paired")

    def test_a_relay_that_is_down_or_misbehaves_never_breaks_the_sender(self):
        self.register()
        run_id, _ = self.run_for(self.ana, "ana")
        mobile_activity.enqueue(run_id, "completed")
        with patch.object(phone_push, "relay_url", return_value="http://127.0.0.1:9"):   # nothing listens there
            self.deliver()
        self.assertEqual(self.outbox(), [{"kind": "completed", "status": "pending", "attempts": 1}])

        async def odd(*args, **kwargs):
            return 201, 0, {"install_id": "../../etc", "secret": 7}

        with patch.object(mobile_notifications, "_relay", odd):
            self.deliver()
        self.assertEqual(self.outbox(), [{"kind": "completed", "status": "pending", "attempts": 2}])
        self.assertNotIn("relay", mobile_activity.phone_registration(self.device), "a malformed answer is not kept")
        self.deliver()
        self.assertEqual(self.outbox(), [{"kind": "completed", "status": "sent", "attempts": 3}])

    def test_unpairing_or_turning_push_off_removes_the_phone_at_the_relay(self):
        for end in (lambda: self.ana.delete("/api/phone/push/register"), lambda: BROWSERS["ana"].delete(f"/api/phone/devices/{self.device}", headers=proof("ana"))):
            self.register()
            run_id, _ = self.run_for(self.ana, "ana")
            mobile_activity.enqueue(run_id, "completed")
            self.deliver()
            install_id = next(iter(self.relay.installs))
            self.assertEqual(end().status_code, 204)
            self.assertIsNone(mobile_activity.phone_registration(self.device))
            self.assertEqual(self.outbox(), [])
            self.deliver()
            self.assertEqual(self.relay.deleted[-1], install_id)
            self.assertEqual(self.relay.installs, {})
            self.assertEqual(self.relay.denied, 0, "the goodbye is signed too")
            self.deliver()
            self.assertEqual(self.relay.deleted.count(install_id), 1, "asked once")
        self.assertEqual(self.ana.get("/api/phone/session").status_code, 401, "the second way was unpairing")

    def test_a_push_queued_for_a_phone_that_was_then_unpaired_is_never_sent(self):
        self.register()
        run_id, _ = self.run_for(self.ana, "ana")
        mobile_activity.enqueue(run_id, "completed")
        with patch.object(mobile_activity, "_phones_ended"), patch.object(phone_devices, "ended_listeners", []):
            phone_devices.revoke("ana", self.device)          # as if the cleanup listener had been missed
        self.deliver()
        self.assertEqual(self.relay.pushes, [])
        self.assertIsNone(mobile_activity.phone_registration(self.device))

    def test_nothing_about_push_reaches_a_log(self):
        seen = []

        class Catch(logging.Handler):
            def emit(self, record):
                seen.append(record.getMessage() + " " + str(getattr(record, "exc_text", "")))

        handler = Catch(level=logging.DEBUG)
        root = logging.getLogger()
        level = root.level
        root.addHandler(handler)
        root.setLevel(logging.DEBUG)
        try:
            self.register(voip_token=VOIP)
            run_id, _ = self.run_for(self.ana, "ana")
            mobile_activity.enqueue(run_id, "completed")
            self.deliver()
            secret = next(iter(self.relay.installs.values()))["secret"]
            mobile_activity.enqueue(run_id, "failed")
            with patch.object(mobile_notifications, "_relay", side_effect=RuntimeError(f"boom {secret} {APNS}")):
                self.deliver()
        finally:
            root.removeHandler(handler)
            root.setLevel(level)
        text = "\n".join(seen)
        for private in (secret, APNS, VOIP, self.token):
            self.assertNotIn(private, text)

    def test_the_signature_is_the_relays(self):
        # The relay's README, worked by hand: key = hex of SHA-256(secret); text = ts, METHOD, path, hex SHA-256 of the body.
        headers = phone_push.sign("s3cret", "post", "/v1/installs/abc/push", b'{"kind":"alert"}', timestamp=1800000000)
        key = hashlib.sha256(b"s3cret").hexdigest().encode()
        text = "1800000000\nPOST\n/v1/installs/abc/push\n" + hashlib.sha256(b'{"kind":"alert"}').hexdigest()
        self.assertEqual(headers, {"X-Kairos-Timestamp": "1800000000", "X-Kairos-Signature": hmac.new(key, text.encode(), hashlib.sha256).hexdigest()})
        empty = phone_push.sign("s3cret", "DELETE", "/v1/installs/abc", b"", timestamp=5)
        self.assertEqual(empty["X-Kairos-Signature"],
                         hmac.new(key, ("5\nDELETE\n/v1/installs/abc\n" + hashlib.sha256(b"").hexdigest()).encode(), hashlib.sha256).hexdigest())


# -- the positive device policy (security review M2) ---------------------------------------------------------------

# Everything the iPhone app (TestFlight build 32) sends that is not an ordinary account route, method by method, read
# from kairos-ios on 2026-12-12. All of it must stay open to a paired device.
IPHONE_MACHINE_SIDE = [
    ("GET", "/api/computer"), ("GET", "/api/computer/c1/frames"), ("POST", "/api/computer/c1/stop"), ("GET", "/api/computer/steps/r1/1/before"),
    ("GET", "/api/forge/projects"), ("DELETE", "/api/forge/projects/p1"), ("GET", "/api/forge/projects/p1/branches"),
    ("GET", "/api/forge/activity"), ("GET", "/api/forge/apps/running"), ("POST", "/api/forge/sessions"),
    ("GET", "/api/forge/sessions/s1"), ("DELETE", "/api/forge/sessions/s1"), ("POST", "/api/forge/sessions/s1/mode"),
    ("POST", "/api/forge/sessions/s1/app/start"), ("PUT", "/api/forge/sessions/s1/file"), ("GET", "/api/forge/root"),
    ("GET", "/api/forge/terminal/settings"), ("PUT", "/api/forge/terminal/settings"),
    ("GET", "/api/cookbook/status"), ("POST", "/api/cookbook/engine/start/m1"), ("POST", "/api/cookbook/engine/stop"),
    ("POST", "/api/cookbook/pull/m1"), ("DELETE", "/api/cookbook/models/m1"), ("POST", "/api/cookbook/engine/setup/x"),
    ("PATCH", "/api/hooks/h1"), ("POST", "/api/hooks/h1/test"), ("DELETE", "/api/hooks/h1"), ("POST", "/api/hooks/pause"),
    ("POST", "/api/system/custom-tabs/t1/enabled"), ("POST", "/api/system/tab-templates/crm"), ("POST", "/api/addons/a1"),
    ("GET", "/api/system/diagnostics"), ("GET", "/api/system/logs"), ("GET", "/api/system/logs/files"),
    ("GET", "/api/workspace/browse"), ("POST", "/api/vault/sync"), ("GET", "/api/image-provider"), ("PUT", "/api/image-provider"),
    ("POST", "/api/image-provider/test"), ("DELETE", "/api/image-provider"), ("DELETE", "/api/google/accounts/g2"),
    ("GET", "/api/bots/keys"), ("GET", "/api/bots/logins"), ("PUT", "/api/bots/connections/app/accounts/a/alias"),
    ("PATCH", "/api/bots/mcp/m1"), ("POST", "/api/bots/mcp"), ("GET", "/api/connectors"), ("PATCH", "/api/connectors/c1"),
    ("POST", "/api/connectors/c1/test"), ("GET", "/api/settings/discord-bots"), ("PATCH", "/api/settings/discord-bots/b/channels/c"),
    ("DELETE", "/api/settings/discord-bots/b/channels/c"), ("PUT", "/api/settings/discord-bots/b/voice"),
    ("POST", "/api/settings/agent-tools"), ("POST", "/api/settings/computer-use"), ("POST", "/api/settings/helpers"),
    ("POST", "/api/settings/auto-compact"), ("POST", "/api/models/m1/test"), ("PATCH", "/api/models/m1/image-support"),
    ("DELETE", "/api/phone/devices/d_" + "a" * 24), ("POST", "/api/phone/token/rotate"), ("GET", "/api/phone/session"),
    ("GET", "/api/notes"), ("POST", "/api/permissions/r1/answer"), ("GET", "/api/skills"), ("GET", "/api/store/catalog"),
]
DEVICE_NEVER = [
    ("POST", "/api/auth/password"), ("POST", "/api/auth/totp/disable"), ("POST", "/api/phone/pair/start"), ("GET", "/api/auth/users"),
    ("POST", "/api/auth/users"), ("DELETE", "/api/auth/users/ben"), ("POST", "/api/email/accounts"), ("PATCH", "/api/email/accounts/e1"),
    ("GET", "/api/system/backup/full"), ("POST", "/api/system/wipe"), ("PUT", "/api/remote/tunnel/token"),
    ("POST", "/api/store/install"), ("POST", "/api/skills"), ("POST", "/api/hooks"), ("POST", "/api/mcp-connectors/custom"),
    ("POST", "/api/integrations/mcp-server"), ("POST", "/api/integrations/x/check"), ("PUT", "/api/settings/vault-dir"),
    ("POST", "/api/settings/extra-allowed-tools"), ("POST", "/api/notch/folder"), ("POST", "/api/bot-lifecycle/packages/import"),
    ("POST", "/api/model-sign-ins/a/b/sign-in"), ("GET", "/api/browse/passwords"), ("POST", "/api/connectors"),
    ("POST", "/api/forge/sessions/s1/terminals"), ("PUT", "/api/auth/users/x/machine-access"), ("PUT", "/api/phone/push/relay"),
    ("GET", "/api/tools/x"), ("POST", "/api/internal/desktop/quit-check"),
    ("POST", "/api/projects/p1/folder"), ("POST", "/api/models"),
]


class DevicePolicy(Base):
    """A paired device opens only what a positive list names, and an admin's device is not an admin everywhere."""

    @classmethod
    def setUpClass(cls):
        reset_limits()
        cls.token, cls.device_id = pair("ana")
        cls.ana = phone(cls.token)

    @classmethod
    def tearDownClass(cls):
        phone_devices.revoke("ana", cls.device_id)

    def test_what_the_iphone_app_uses_stays_open(self):
        closed = [f"{m} {p}" for m, p in IPHONE_MACHINE_SIDE if not phone_devices.device_may_open(p, m)]
        self.assertEqual(closed, [])

    def test_everything_else_outside_the_account_areas_is_closed(self):
        opened = [f"{m} {p}" for m, p in DEVICE_NEVER if phone_devices.device_may_open(p, m)]
        self.assertEqual(opened, [])

    def test_a_desktop_only_route_is_closed_to_a_device_through_the_app_and_a_browser_still_reaches_it(self):
        r = self.ana.get("/api/system/logs/new-thing")
        self.assertEqual(r.status_code, 404, "nothing is served there; the device policy did not open it")
        for path in ("/api/skills/install-url", "/api/store/install", "/api/notch/folder"):
            self.assertEqual(self.ana.post(path, json={}).status_code, 403, path)
        self.assertNotEqual(BROWSERS["ana"].post("/api/store/install", json={}).status_code, 403, "her browser is not asked for a device's rights")

    def test_an_account_security_route_is_closed_to_a_device_even_for_an_admin(self):
        for method, path in (("POST", "/api/auth/password"), ("POST", "/api/email/accounts"), ("POST", "/api/phone/pair/start")):
            self.assertEqual(self.ana.request(method, path, json={}).status_code, 403, path)

    def test_every_route_the_phone_files_declare_is_open_to_a_device(self):
        from routes import phone_app_routes, phone_tab_routes
        for module in (phone_app_routes, phone_tab_routes):
            for route in module.router.routes:
                path = re.sub(r"\{[^}:]+:path\}", "a/b", re.sub(r"\{[^}/]+\}", "x", route.path))
                for method in (getattr(route, "methods", None) or {"WS"}) - {"HEAD"}:
                    if re.fullmatch(r"/api/phone/(twilio|telnyx)/.*|/api/phone/[^/]+/stream", path) \
                            or path in ("/api/phone/push/relay", "/api/phone/pair/start", "/api/phone/desktop/sign-in"):
                        continue
                    self.assertTrue(phone_devices.device_may_open(path, method), f"{method} {route.path}")

    def test_an_admins_device_passes_require_admin_only_on_the_screens_the_app_uses(self):
        # An admin route the app shows (the Forge, a sandbox change, a bot workbench screen) ...
        for method, path in (("GET", "/api/forge/projects"), ("GET", "/api/sandbox/changes"), ("GET", "/api/bot-workbench/profiles"),
                             ("PUT", "/api/agent-calls/voices")):
            self.assertTrue(phone_devices.device_may_admin(path, method), f"{method} {path}")
        # ... and one it never calls, which a browser session of the same admin still reaches.
        for method, path in (("GET", "/api/agents/avatar-provider"), ("POST", "/api/voice-engines/hd/pause"), ("GET", "/api/phone/push/relay"),
                             ("POST", "/api/designs/d1/forge")):
            self.assertFalse(phone_devices.device_may_admin(path, method), f"{method} {path}")
        theirs = self.ana.get("/api/agents/avatar-provider")
        self.assertEqual((theirs.status_code, theirs.json()["detail"]), (403, phone_devices.DESKTOP_ONLY_MESSAGE))
        self.assertEqual(BROWSERS["ana"].get("/api/agents/avatar-provider").status_code, 200, "her browser is still an admin there")

    def test_a_members_device_never_gets_admin_routes(self):
        token, device_id = pair("ben")
        self.addCleanup(phone_devices.revoke, "ben", device_id)
        self.assertEqual(phone(token).get("/api/forge/projects").status_code, 403)

    def test_a_device_session_expires_by_idle_time_and_using_it_keeps_it_alive(self):
        """The idle rule of the H7 fix, the one M2 asks for: a phone in use is never cut off, an unused one ends."""
        row = phone_devices._store.devices[self.device_id]
        row["last_seen_at"] = time.time() - phone_devices.INACTIVE_SECONDS + 3600
        self.assertEqual(self.ana.get("/api/phone/session").status_code, 200)
        self.assertGreater(phone_devices._store.devices[self.device_id]["last_seen_at"], time.time() - 5, "use refreshes it")


class StandingApprovals(Base):
    """An approval that lasts beyond the one request needs a second step from a paired device (core/approval_confirm.py)."""

    @classmethod
    def setUpClass(cls):
        reset_limits()
        cls.token, cls.device_id = pair("ana")
        cls.ana = phone(cls.token)

    @classmethod
    def tearDownClass(cls):
        phone_devices.revoke("ana", cls.device_id)

    def pending(self):
        from core import permissions
        loop = asyncio.new_event_loop()
        self.addCleanup(loop.close)
        request_id = "req" + uuid.uuid4().hex[:8]
        permissions._pending[request_id] = permissions.Request(
            id=request_id, surface="forge:s1", tool="shell", target="ls", arguments={}, title="Run ls", description="",
            choices=permissions._default_choices("shell", "ls"), answer=loop.create_future())
        self.addCleanup(permissions._pending.pop, request_id, None)
        return request_id

    def test_allow_once_and_deny_are_answered_at_once_as_before(self):
        for choice in ("once", "reject"):
            request_id = self.pending()
            r = self.ana.post(f"/api/permissions/{request_id}/answer", json={"choice": choice})
            self.assertEqual((r.status_code, r.json()), (200, {"status": "answered"}), choice)

    def test_an_always_choice_from_a_device_must_be_sent_twice_with_the_code(self):
        request_id = self.pending()
        first = self.ana.post(f"/api/permissions/{request_id}/answer", json={"choice": "forever"})
        self.assertEqual(first.status_code, 428, first.text)
        self.assertEqual(first.json()["code"], "confirm_required")
        code = first.json()["confirm"]
        self.assertIsInstance(first.json()["detail"], str, "an older app that shows `detail` still shows words")
        wrong = self.ana.post(f"/api/permissions/{request_id}/answer", json={"choice": "forever", "confirm": "00000000"})
        self.assertEqual(wrong.status_code, 428, "a made-up code starts again")
        code = wrong.json()["confirm"]
        other_choice = self.ana.post(f"/api/permissions/{request_id}/answer", json={"choice": "session", "confirm": code})
        self.assertEqual(other_choice.status_code, 428, "a code is for one choice")
        code = self.ana.post(f"/api/permissions/{request_id}/answer", json={"choice": "forever"}).json()["confirm"]
        done = self.ana.post(f"/api/permissions/{request_id}/answer", json={"choice": "forever", "confirm": code})
        self.assertEqual((done.status_code, done.json()), (200, {"status": "answered"}))
        from core import permissions
        audit = [e for e in permissions.audit() if e.get("request_id") == request_id]
        self.assertEqual([e.get("via") for e in audit], ["device"], "the grant is written down with where it came from")
        for rule in [r for r in permissions.list_rules() if r.get("granted_by") == "ana" and r.get("content") == "ls"]:
            permissions.revoke(rule["id"])

    def test_a_code_works_once_and_not_for_another_device(self):
        request_id = self.pending()
        code = self.ana.post(f"/api/permissions/{request_id}/answer", json={"choice": "forever"}).json()["confirm"]
        token, device_id = pair("ana")
        self.addCleanup(phone_devices.revoke, "ana", device_id)
        theirs = phone(token).post(f"/api/permissions/{request_id}/answer", json={"choice": "forever", "confirm": code})
        self.assertEqual(theirs.status_code, 428, "another device cannot use it")

    def test_a_browser_answers_an_always_choice_in_one_step_as_before(self):
        request_id = self.pending()
        r = BROWSERS["ana"].post(f"/api/permissions/{request_id}/answer", json={"choice": "session"})
        self.assertEqual((r.status_code, r.json()), (200, {"status": "answered"}))


class BotCall(Base):
    """The iPhone app's call (kairos-ios CallSession.setUp, CallAPI.swift), request by request, with the phone's
    token: what it reads to pick its defaults, the call record, a turn as an event stream, the interruption, the
    end. The app has a call only in a bot's conversation; a Chats session has none to give it yet."""
    EVENT_STREAM = {"Accept": "text/event-stream, application/x-ndjson;q=0.9"}   # CallStreams.accept

    class Reply:
        async def stream(self, messages, **_options):
            for word in ("Hello ", "there."):
                yield word

        async def prepare(self):
            pass

        async def close(self):
            pass

    def setUp(self):
        super().setUp()
        from services import agent_calls
        swap = patch.object(agent_calls, "Conversation", lambda endpoint, model: self.Reply())
        swap.start()
        self.addCleanup(swap.stop)
        self.addCleanup(agent_calls._conversations.clear)
        made = BROWSERS["ana"].post("/api/models", json={"name": "Call model", "base_url": "http://127.0.0.1:9/v1", "model": "m1", "kind": "local"})
        self.assertEqual(made.status_code, 200, made.text)
        self.endpoint = made.json()["id"]
        self.addCleanup(lambda: BROWSERS["ana"].delete(f"/api/models/{self.endpoint}"))
        bot = BROWSERS["ana"].post("/api/agents", json={"name": "Scout " + uuid.uuid4().hex[:6], "endpoint_id": self.endpoint})
        self.assertEqual(bot.status_code, 200, bot.text)
        self.bot = bot.json()["id"]
        token, device = pair("ana")
        self.addCleanup(phone_devices.revoke, "ana", device)
        self.phone = phone(token)

    def test_a_paired_phone_calls_a_bot_from_its_conversation(self):
        ok = lambda r: (self.assertEqual(r.status_code, 200, r.text), r.json())[1]   # noqa: E731
        speech = ok(self.phone.get("/api/speech/status"))
        self.assertIsInstance(speech["engine_available"], bool)
        self.assertTrue(all(isinstance(m["name"], str) and isinstance(m["downloaded"], bool) for m in speech["models"]))
        self.assertIsInstance(speech["call_model"], str)
        choice = next(c for c in ok(self.phone.get("/api/agent-calls/choices")) if c["id"] == self.endpoint)
        self.assertEqual((choice["model"], choice["kind"], choice["slower"]), ("m1", "local", False))
        self.assertIsInstance(ok(self.phone.get("/api/agent-calls/voices")).get("voices"), list)
        self.assertIsInstance(ok(self.phone.get("/api/bot-voice/live-settings"))["idle_minutes"], int)
        row = next(a for a in ok(self.phone.get("/api/agents")) if a["id"] == self.bot)
        self.assertEqual(row["endpoint_id"], self.endpoint)
        threads = ok(self.phone.get(f"/api/agents/{self.bot}/threads"))
        self.assertEqual((threads["main_id"], threads["threads"]), (None, []))
        parent = ok(self.phone.post(f"/api/agents/{self.bot}/threads", json={}))["id"]

        call = ok(self.phone.post("/api/agent-calls", json={"parent_id": parent, "agent_id": self.bot, "endpoint_id": self.endpoint, "model": "m1"}))
        self.assertEqual((call["parent_id"], call["agent_id"], call["ended"], call["jobs"]), (parent, self.bot, False, []))
        ident = call["id"]
        self.assertIn("prepare_ms", ok(self.phone.post(f"/api/agent-calls/{ident}/prepare")))
        self.assertFalse(ok(self.phone.get(f"/api/agent-calls/{ident}"))["ended"])

        turn = self.phone.post(f"/api/agent-calls/{ident}/turn", headers=self.EVENT_STREAM,
                               json={"text": "Hi there", "request_id": str(uuid.uuid4()).upper()})
        self.assertEqual(turn.status_code, 200, turn.text)
        self.assertTrue(turn.headers["content-type"].startswith("text/event-stream"))
        events = [json.loads(block[6:]) for block in turn.text.split("\n\n") if block.startswith("data: ")]
        self.assertEqual("".join(e["delta"] for e in events if e["type"] == "text"), "Hello there.")
        self.assertEqual(events[-1]["type"], "done")

        self.assertEqual(ok(self.phone.post(f"/api/agent-calls/{ident}/interrupt", json={"spoken": True, "heard": ["Hello there."]})), {"ok": True})
        self.assertTrue(ok(self.phone.post(f"/api/agent-calls/{ident}/end"))["ended"])
        self.assertTrue(ok(self.phone.post(f"/api/agent-calls/{ident}/end"))["ended"], "ending twice is harmless")

    def test_a_chats_session_takes_a_call_as_kairos_and_never_as_a_bot(self):
        """2.4.0 step D: a Chats session with no bot takes a call as Kairos (host feature chat_calls). Naming a bot there is
        still refused, and with the feature off a call record needs a bot's conversation, as before."""
        chat = self.phone.post("/api/sessions", json={})
        self.assertEqual(chat.status_code, 200, chat.text)
        begin = lambda agent: self.phone.post("/api/agent-calls", json={"parent_id": chat.json()["id"], "agent_id": agent,   # noqa: E731
                                                                        "endpoint_id": self.endpoint, "model": "m1"})
        refused = (404, {"detail": "Agent conversation not found"})
        r = begin(self.bot)
        self.assertEqual((r.status_code, r.json()), refused, "a bot is not called in a chat that is not its own")
        with patch.object(host_features, "_overrides", return_value={"chat_calls": False}):
            for agent in (self.bot, ""):
                r = begin(agent)
                self.assertEqual((r.status_code, r.json()), refused)
        r = begin("")
        self.assertEqual((r.status_code, r.json()["agent_id"], r.json()["transcript"]["chat_lines"]), (200, "", True), r.text)
        self.assertTrue(self.phone.post(f"/api/agent-calls/{r.json()['id']}/end").json()["ended"])

    def test_a_paired_phone_runs_a_whole_chats_call_and_it_is_saved_in_the_chat(self):
        """Call B (iPhone redesign): a call in a Chats session from the phone, on the call engine (host features
        chat_calls, voice_transcript_control, call_recap). Spoken and typed turns are written into the saved chat as
        call lines, Call settings reach the call, the end leaves one Call ended card, and no other account reaches it."""
        from core import host_features
        from core.session_manager import session_manager
        from services import agent_calls
        on = {"chat_calls", "voice_transcript_control", "call_recap"}
        swaps = [patch.object(host_features, "enabled", side_effect=lambda name: name in on),
                 patch.object(agent_calls, "schedule_summary", lambda call: None)]
        for swap in swaps:
            swap.start()
            self.addCleanup(swap.stop)
        ok = lambda r: (self.assertEqual(r.status_code, 200, r.text), r.json())[1]   # noqa: E731
        chat = ok(self.phone.post("/api/sessions", json={}))["id"]

        call = ok(self.phone.post("/api/agent-calls", json={"parent_id": chat, "agent_id": "", "endpoint_id": self.endpoint, "model": "m1"}))
        ident = call["id"]
        self.assertEqual((call["parent_id"], call["agent_id"], call["ended"]), (chat, "", False))
        self.assertTrue(call["transcript"]["chat_lines"], "a Chats call writes its lines into the chat")
        info = ok(self.phone.post(f"/api/agent-calls/{ident}/transcript", json={"keep": True, "keep_days": 30}))
        self.assertTrue(info["keep"], info)

        def turn(text, **extra):
            r = self.phone.post(f"/api/agent-calls/{ident}/turn", headers=self.EVENT_STREAM,
                                json={"text": text, "request_id": str(uuid.uuid4()).upper(), **extra})
            self.assertEqual(r.status_code, 200, r.text)
            events = [json.loads(block[6:]) for block in r.text.split("\n\n") if block.startswith("data: ")]
            self.assertEqual("".join(e["delta"] for e in events if e["type"] == "text"), "Hello there.")
        turn("Is the bike shop open?")
        turn("And on Sunday?", typed=True)   # Call B's "Type to Kairos"

        lines = [m for m in session_manager.get_session(chat)["messages"] if m.get("call_id") == ident and m.get("call_line")]
        self.assertEqual([(m["role"], m["content"], bool(m.get("typed"))) for m in lines], [
            ("user", "Is the bike shop open?", False), ("assistant", "Hello there.", False),
            ("user", "And on Sunday?", True), ("assistant", "Hello there.", False)])

        ben_token, ben_device = pair("ben")
        self.addCleanup(phone_devices.revoke, "ben", ben_device)
        ben = phone(ben_token)
        self.assertEqual(ben.get(f"/api/agent-calls/{ident}").status_code, 404)
        self.assertEqual(ben.post(f"/api/agent-calls/{ident}/end").status_code, 404)

        self.assertTrue(ok(self.phone.post(f"/api/agent-calls/{ident}/end"))["ended"])
        late = self.phone.post(f"/api/agent-calls/{ident}/turn", headers=self.EVENT_STREAM, json={"text": "Still there?", "request_id": "late"})
        late_events = [json.loads(block[6:]) for block in late.text.split("\n\n") if block.startswith("data: ")]
        self.assertNotIn("text", [e["type"] for e in late_events], "an ended call answers nothing")
        self.assertFalse(any(m.get("content") == "Still there?" for m in session_manager.get_session(chat)["messages"]))

        async def summary(*_args, **_kwargs):
            yield "We checked the bike shop. It is open on Sunday."
        with patch.object(agent_calls, "_summary_stream", summary):
            asyncio.run(agent_calls.finalize(agent_calls.require(ident, "ana")))
        cards = [m for m in session_manager.get_session(chat)["messages"] if m.get("call_summary_id") == ident]
        self.assertEqual(len(cards), 1)
        self.assertIn("**Kairos:**", cards[0]["call_details"]["transcript"])
        self.assertIsNotNone(cards[0]["call_details"]["seconds"])

class WrongPasswordsSlowDown(Base):
    def test_the_delay_grows_with_wrong_tries_and_is_capped(self):
        self.assertEqual([auth_routes.progressive_delay(n) for n in (0, 1, 2)], [0, 0, 0])
        self.assertEqual(auth_routes.progressive_delay(3), 0.5)
        self.assertEqual(auth_routes.progressive_delay(5), 1.5)
        self.assertEqual(auth_routes.progressive_delay(50), auth_routes.DELAY_MAX_SECONDS)

    def test_a_wrong_password_on_a_password_only_account_is_answered_later_the_more_there_were(self):
        waits = []

        async def record(seconds):
            waits.append(seconds)

        with patch.object(auth_routes.asyncio, "sleep", record):
            for n in range(4):
                address = ("10.20.30.%d" % (n + 1), 1)   # one address each, so the sign-in page's address limit stays out of it
                r = browser(address=address).post("/api/auth/login", json={"username": "ben", "password": "wrong-password"})
                self.assertEqual(r.status_code, 401, r.text)
        self.assertEqual(waits, [0.5, 1.0], "nothing for the first two, then a little more each time")
        with patch.object(auth_routes.asyncio, "sleep", record):
            right = browser(address=("10.20.30.99", 1)).post("/api/auth/login", json={"username": "ben", "password": PASSWORDS["ben"]})
        self.assertIn(right.status_code, (200, 429), "a right password is never delayed")
        self.assertEqual(waits, [0.5, 1.0])


if __name__ == "__main__":
    unittest.main(verbosity=1)
