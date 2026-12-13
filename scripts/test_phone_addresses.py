"""The address list in `GET /api/phone/session` and `POST /api/phone/pair/start` (Cloudflare plan unit U8).

What is announced in each state, in what order, and that nothing is announced for an address that is down. The
Cloudflare address is judged from the real stored state with cloudflared and the listener mocked; Tailscale's url is
mocked.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_phone_addresses.py
"""
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
_DATA = tempfile.TemporaryDirectory(prefix="phone-addr-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name

import logging

from core import phone_addresses, remote_access, remote_address

logging.disable(logging.CRITICAL)

HOST = "example.kairos-agents.com"
TAILNET = "https://pc.tail1234.ts.net:8422"


class Base(unittest.TestCase):
    def setUp(self):
        self.addCleanup(patch.stopall)
        if os.path.exists(remote_address.STATE_FILE):
            os.remove(remote_address.STATE_FILE)
        self.listener, self.process, self.health, self.tailnet = True, True, "live", None
        patch.object(remote_address.remote_tunnel, "is_running", lambda: self.listener).start()
        patch.object(remote_address.cloudflared, "is_running", lambda: self.process).start()
        patch.object(remote_address.cloudflared, "health", lambda: {"state": self.health}).start()
        patch.object(remote_access, "current_url", lambda: self.tailnet).start()

    def cloudflare_on(self, **extra):
        remote_address._update(enabled=True, hostname=HOST, **extra)


class Contents(Base):
    def test_nothing_is_announced_when_nothing_is_up(self):
        self.assertEqual(phone_addresses.addresses(), [])

    def test_cloudflare_alone(self):
        self.cloudflare_on()
        self.assertEqual(phone_addresses.addresses(), [{"kind": "cloudflare", "url": f"https://{HOST}"}])

    def test_tailscale_alone(self):
        self.tailnet = TAILNET
        self.assertEqual(phone_addresses.addresses(), [{"kind": "tailscale", "url": TAILNET}])

    def test_both_are_listed_cloudflare_first(self):
        self.cloudflare_on()
        self.tailnet = TAILNET
        self.assertEqual([a["kind"] for a in phone_addresses.addresses()], ["cloudflare", "tailscale"])
        self.assertEqual([a["url"] for a in phone_addresses.addresses()], [f"https://{HOST}", TAILNET])

    def test_the_hostname_is_lower_cased(self):
        remote_address._update(enabled=True, hostname="Example.Kairos-Agents.com")
        self.assertEqual(phone_addresses.addresses()[0]["url"], f"https://{HOST}")

    def test_no_home_entry_until_the_shortcut_exists(self):
        self.cloudflare_on()
        self.tailnet = TAILNET
        self.assertNotIn("home", [a["kind"] for a in phone_addresses.addresses()])

    def test_a_home_entry_goes_first_when_the_shortcut_builds_one(self):
        self.cloudflare_on()
        self.tailnet = TAILNET
        entry = {"kind": "home", "url": "https://192.168.1.5:8424", "fingerprint": "ab" * 32}
        patch.object(phone_addresses, "_home", lambda: entry).start()
        self.assertEqual([a["kind"] for a in phone_addresses.addresses()], ["home", "cloudflare", "tailscale"])
        self.assertEqual(phone_addresses.addresses()[0], entry)


class OnlyWhatIsUp(Base):
    def test_cloudflare_off_announces_nothing_of_it(self):
        remote_address._update(enabled=None, hostname=HOST)
        self.assertEqual(phone_addresses.addresses(), [])

    def test_a_listener_that_is_down_announces_nothing(self):
        self.cloudflare_on()
        self.listener = False
        self.assertEqual(phone_addresses.addresses(), [])

    def test_cloudflared_not_running_announces_nothing(self):
        self.cloudflare_on()
        self.process = False
        self.assertEqual(phone_addresses.addresses(), [])

    def test_cloudflared_not_connected_announces_nothing(self):
        self.cloudflare_on()
        for state in ("off", "starting", "waiting", "reconnecting"):
            self.health = state
            self.assertEqual(phone_addresses.addresses(), [], state)

    def test_a_revoked_address_announces_nothing(self):
        self.cloudflare_on(revoked=True)
        self.assertEqual(phone_addresses.addresses(), [])
        remote_address._update(revoked=None, revocation_state="revocation_pending")
        self.assertEqual(phone_addresses.addresses(), [])

    def test_a_missing_tunnel_announces_nothing(self):
        self.cloudflare_on(tunnel_missing=True)
        self.assertEqual(phone_addresses.addresses(), [])

    def test_no_hostname_announces_nothing(self):
        remote_address._update(enabled=True)
        self.assertEqual(phone_addresses.addresses(), [])

    def test_tailscale_down_leaves_only_cloudflare(self):
        self.cloudflare_on()
        self.tailnet = None
        self.assertEqual([a["kind"] for a in phone_addresses.addresses()], ["cloudflare"])

    def test_cloudflare_down_leaves_only_tailscale(self):
        self.cloudflare_on()
        self.health = "reconnecting"
        self.tailnet = TAILNET
        self.assertEqual([a["kind"] for a in phone_addresses.addresses()], ["tailscale"])

    def test_a_damaged_state_file_announces_nothing_and_does_not_raise(self):
        Path(remote_address.STATE_FILE).write_text("{not json", encoding="utf-8")
        self.tailnet = TAILNET
        self.assertEqual([a["kind"] for a in phone_addresses.addresses()], ["tailscale"])

    def test_one_source_failing_does_not_hide_the_other(self):
        self.tailnet = TAILNET
        patch.object(phone_addresses, "_cloudflare", side_effect=RuntimeError("boom")).start()
        self.assertEqual([a["kind"] for a in phone_addresses.addresses()], ["tailscale"])


class Identity(Base):
    def test_identity_is_the_installs_fingerprint_and_key(self):
        found = phone_addresses.identity()
        self.assertEqual(found["install"], remote_address.identity_fingerprint())
        self.assertEqual(found["public_key"], remote_address.public_key())

    def test_identity_is_none_when_it_cannot_be_read(self):
        Path(remote_address.STATE_FILE).write_text("{not json", encoding="utf-8")
        self.assertIsNone(phone_addresses.identity())


if __name__ == "__main__":
    unittest.main()
