"""Device credentials and install identity (security review H7, 2026-12-11), the desktop's side.

- a paired device's token ends after 90 days without use, and using it keeps it alive; devices paired before the rule
  count their 90 days from the rule's start, so nobody already paired is cut off by it;
- a device can rotate its token: the old one keeps working until the new one is first used or a week passes, streams
  opened with the old one are not cut, and a second rotation or a removal ends the old one at once;
- GET /api/phone/identity answers a signature, with this install's own key, over the caller's nonce, and nothing else
  can be made to sign.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_device_credentials.py
"""
import base64
import hashlib
import json
import logging
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
_DATA = tempfile.TemporaryDirectory(prefix="kairos-device-cred-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(_DATA.name) / "vault")
os.environ["AUTH_ENABLED"] = "true"
(Path(_DATA.name) / "vault").mkdir(parents=True, exist_ok=True)

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from fastapi.testclient import TestClient

import app as kairos
from core import phone_devices, remote_address
from core.auth import auth_manager

logging.disable(logging.CRITICAL)
DAY = 24 * 3600


def b64d(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def pair(username="ana", now=None, kind="phone") -> tuple:
    code, _ = phone_devices.start_pairing(username, now)
    made = phone_devices.claim(code, "203.0.113.5", "Test", "m", "1", now, kind=kind)
    return made["token"], made["device"]["id"]


class Base(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        auth_manager._users = {"users": {}}
        auth_manager._sessions = {}
        auth_manager.create_user("ana", "ana-password-1", is_admin=True)

    def setUp(self):
        phone_devices._store.devices.clear()
        phone_devices._store.by_hash.clear()
        phone_devices._codes.clear()
        phone_devices._claim_tries.clear()
        phone_devices._saved_seen.clear()
        phone_devices._store.policy_started_at = time.time() - 365 * DAY    # the rule has been in force for a year


class Expiry(Base):
    def test_a_token_unused_for_90_days_ends(self):
        token, device_id = pair(now=time.time() - 91 * DAY)
        self.assertIsNone(phone_devices.resolve(token))
        self.assertNotIn(device_id, phone_devices._store.devices, "the device is gone, not just refused")
        self.assertIsNone(phone_devices.resolve(token), "and stays refused")

    def test_a_token_used_within_90_days_lives_on(self):
        start = time.time() - 200 * DAY
        token, device_id = pair(now=start)
        for weeks in range(1, 28):    # used every ten weeks or so, never idle for 90 days: still good after 200 days
            self.assertIsNotNone(phone_devices.resolve(token, now=start + weeks * 7 * DAY), weeks)
        self.assertIn(device_id, phone_devices._store.devices)

    def test_use_slides_the_window(self):
        now = time.time()
        token, _ = pair(now=now - 80 * DAY)
        self.assertIsNotNone(phone_devices.resolve(token, now=now - 10 * DAY))
        self.assertIsNotNone(phone_devices.resolve(token, now=now + 70 * DAY), "80 days after the last use")
        self.assertIsNone(phone_devices.resolve(token, now=now + 70 * DAY + 91 * DAY))

    def test_devices_paired_before_the_rule_count_from_the_rules_start(self):
        old, device_id = pair(now=time.time() - 400 * DAY)    # last seen 400 days ago
        phone_devices._store.policy_started_at = time.time() - 5 * DAY
        self.assertIsNotNone(phone_devices.resolve(old), "not cut off the day the rule arrives")
        phone_devices._store.devices[device_id]["last_seen_at"] = time.time() - 400 * DAY
        self.assertIsNone(phone_devices.resolve(old, now=time.time() + 86 * DAY), "but 90 days after it, it ends")

    def test_the_first_start_with_the_rule_writes_its_start_for_existing_devices(self):
        token, device_id = pair()
        path = Path(phone_devices.DEVICES_FILE)
        data = json.loads(path.read_text())
        data.pop("policy_started_at", None)
        path.write_text(json.dumps(data))
        phone_devices.reload()
        self.assertAlmostEqual(phone_devices._store.policy_started_at, time.time(), delta=60)
        self.assertIn("policy_started_at", json.loads(path.read_text()))
        self.assertIsNotNone(phone_devices.resolve(token))

    def test_the_list_does_not_show_a_device_that_expired(self):
        token, device_id = pair(now=time.time() - 120 * DAY)
        self.assertEqual(phone_devices.devices_for("ana"), [])

    def test_devices_that_expired_do_not_hold_the_accounts_places(self):
        old = time.time() - 120 * DAY
        for _ in range(phone_devices.MAX_DEVICES_PER_ACCOUNT):
            pair(now=old)
        self.assertEqual(len(phone_devices._owned("ana")), phone_devices.MAX_DEVICES_PER_ACCOUNT)
        token, _ = pair()    # nothing listed the devices since: pairing itself clears the dead ones
        self.assertIsNotNone(phone_devices.resolve(token))
        self.assertEqual(len(phone_devices._owned("ana")), 1)

    def test_a_mac_unused_for_90_days_does_not_block_a_new_mac(self):
        pair(now=time.time() - 120 * DAY, kind="mac")
        code, _ = phone_devices.start_pairing("ana")
        made = phone_devices.claim(code, "203.0.113.5", "New Mac", "m", "1", kind="mac")    # no 409 source_mac_taken
        self.assertTrue(made["token"])

    def test_a_removed_account_still_ends_its_tokens(self):
        token, _ = pair()
        phone_devices.revoke_account("ana")
        self.assertIsNone(phone_devices.resolve(token))


class Rotation(Base):
    def test_the_new_token_works_and_the_old_one_works_until_the_new_is_used(self):
        old, device_id = pair()
        made = phone_devices.rotate(device_id)
        new = made["token"]
        self.assertNotEqual(new, old)
        self.assertEqual(made["device_id"], device_id)
        self.assertEqual(phone_devices.resolve(old)["id"], device_id, "a client that has not saved the new one yet")
        self.assertEqual(phone_devices.resolve(new)["id"], device_id)
        self.assertIsNone(phone_devices.resolve(old), "the new one is in use: the old one is done")
        self.assertEqual(phone_devices.resolve(new)["id"], device_id)

    def test_the_old_token_ends_after_its_grace(self):
        old, device_id = pair()
        phone_devices.rotate(device_id, now=time.time())
        self.assertIsNotNone(phone_devices.resolve(old, now=time.time() + 6 * DAY))
        self.assertIsNone(phone_devices.resolve(old, now=time.time() + 8 * DAY))

    def test_a_second_rotation_ends_the_first_old_token(self):
        first, device_id = pair()
        second = phone_devices.rotate(device_id)["token"]
        third = phone_devices.rotate(device_id)["token"]
        self.assertIsNone(phone_devices.resolve(first))
        self.assertIsNotNone(phone_devices.resolve(second), "the previous one is still in its grace")
        self.assertIsNotNone(phone_devices.resolve(third))

    def test_the_file_never_holds_a_token_and_survives_a_restart(self):
        old, device_id = pair()
        new = phone_devices.rotate(device_id)["token"]
        text = Path(phone_devices.DEVICES_FILE).read_text()
        self.assertNotIn(old, text)
        self.assertNotIn(new, text)
        phone_devices.reload()
        self.assertIsNotNone(phone_devices.resolve(old))
        self.assertIsNotNone(phone_devices.resolve(new))

    def test_streams_opened_with_the_old_token_are_not_cut_by_the_rotation(self):
        old, device_id = pair()
        old_hash = phone_devices.token_hash(old)
        self.assertTrue(phone_devices.still_valid(device_id, old_hash))
        new = phone_devices.rotate(device_id)["token"]
        self.assertTrue(phone_devices.still_valid(device_id, old_hash), "in its grace")
        self.assertTrue(phone_devices.still_valid(device_id, phone_devices.token_hash(new)))
        phone_devices.resolve(new)
        self.assertFalse(phone_devices.still_valid(device_id, old_hash), "once the new one is in use")

    def test_removing_the_device_ends_both_tokens(self):
        old, device_id = pair()
        new = phone_devices.rotate(device_id)["token"]
        self.assertTrue(phone_devices.revoke("ana", device_id))
        self.assertIsNone(phone_devices.resolve(old))
        self.assertIsNone(phone_devices.resolve(new))
        self.assertEqual(phone_devices._store.by_hash, {})

    def test_an_unknown_device_cannot_rotate(self):
        self.assertIsNone(phone_devices.rotate("d_" + "0" * 24))

    def test_a_desktop_rotates_like_a_phone(self):
        from unittest.mock import patch
        with patch.object(auth_manager, "allows_desktop_sign_in", return_value=True):
            made = phone_devices.sign_in_desktop("ana", "Mac studio", "Kairos desktop", "1")
            new = phone_devices.rotate(made["device"]["id"])["token"]
            self.assertEqual(phone_devices.resolve(new)["kind"], "desktop")


class Routes(Base):
    def setUp(self):
        super().setUp()
        self.client = TestClient(kairos.app, base_url="https://kairos.test", client=("203.0.113.9", 50000))

    def test_rotate_over_http(self):
        old, device_id = pair()
        reply = self.client.post("/api/phone/token/rotate", headers={"Authorization": f"Bearer {old}"})
        self.assertEqual(reply.status_code, 200, reply.text)
        self.assertEqual(reply.headers["cache-control"], "no-store")
        new = reply.json()["token"]
        self.assertEqual(reply.json()["device_id"], device_id)
        session = self.client.get("/api/phone/session", headers={"Authorization": f"Bearer {new}"})
        self.assertEqual(session.status_code, 200)
        self.assertEqual(session.json()["device_id"], device_id)
        self.assertEqual(self.client.get("/api/phone/session", headers={"Authorization": f"Bearer {old}"}).status_code, 401)

    def test_a_browser_session_or_a_stranger_cannot_rotate(self):
        self.assertEqual(self.client.post("/api/phone/token/rotate").status_code, 401)
        self.assertEqual(self.client.post("/api/phone/token/rotate", headers={"Authorization": "Bearer kph_" + "x" * 43}).status_code, 401)
        login = self.client.post("/api/auth/login", json={"username": "ana", "password": "ana-password-1"})
        self.assertEqual(login.status_code, 200, login.text)
        self.assertEqual(self.client.post("/api/phone/token/rotate").status_code, 401, "a cookie is not a device")


class Identity(Base):
    def setUp(self):
        super().setUp()
        self.client = TestClient(kairos.app, base_url="https://kairos.test", client=("203.0.113.9", 50000))

    def verify(self, nonce, answer):
        raw = b64d(answer["public_key"])
        Ed25519PublicKey.from_public_bytes(raw).verify(b64d(answer["signature"]), ("kairos-identity-v1:" + nonce).encode())
        self.assertEqual(hashlib.sha256(raw).hexdigest(), answer["install"])

    def test_the_answer_is_a_signature_over_the_nonce_with_the_install_key(self):
        nonce = "A" * 16 + "-_" + "b" * 10
        reply = self.client.get("/api/phone/identity", params={"nonce": nonce})   # no sign-in at all
        self.assertEqual(reply.status_code, 200, reply.text)
        self.assertEqual(reply.headers["cache-control"], "no-store")
        self.verify(nonce, reply.json())
        self.assertEqual(reply.json()["install"], remote_address.identity_fingerprint())

    def test_the_fingerprint_is_stable_across_calls_and_address_changes(self):
        first = self.client.get("/api/phone/identity", params={"nonce": "n" * 20}).json()["install"]
        remote_address._update(name="new-name", hostname="new-name.kairos-agents.com")
        remote_address.forget()
        second = self.client.get("/api/phone/identity", params={"nonce": "m" * 20}).json()["install"]
        self.assertEqual(first, second, "the install key survives a released address")

    def test_different_nonces_give_different_signatures(self):
        a = self.client.get("/api/phone/identity", params={"nonce": "a" * 20}).json()["signature"]
        b = self.client.get("/api/phone/identity", params={"nonce": "b" * 20}).json()["signature"]
        self.assertNotEqual(a, b)

    def test_only_a_plain_nonce_is_signed(self):
        for nonce in ("short", "x" * 65, "bad nonce with spaces 1234", "line\nbreak" + "x" * 16, "kairos-connect-v1:" + "x" * 8):
            self.assertEqual(self.client.get("/api/phone/identity", params={"nonce": nonce}).status_code, 400, repr(nonce))
        self.assertEqual(self.client.get("/api/phone/identity").status_code, 400)

    def test_the_signature_cannot_be_used_for_the_address_service(self):
        """The identity prefix differs from the service's (kairos-connect-v1), so one signature never stands for the other."""
        nonce = "q" * 24
        answer = self.client.get("/api/phone/identity", params={"nonce": nonce}).json()
        key = Ed25519PublicKey.from_public_bytes(b64d(answer["public_key"]))
        with self.assertRaises(Exception):
            key.verify(b64d(answer["signature"]), nonce.encode())


if __name__ == "__main__":
    unittest.main()
