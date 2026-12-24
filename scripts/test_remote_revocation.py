"""The desktop side of address revocation (security review H6, 2026-12-11): while the Kairos address is on, the
desktop asks the address service how the address stands every few minutes (longer between tries while the service
cannot be reached), and shuts the tunnel down when the answer is "revoked" or "revocation_pending". It does not wait
for Settings to be opened.

The service is a fake (core/remote_address.py `_call` is patched); the tunnel and cloudflared are mocks.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_remote_revocation.py
"""
import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
_DATA = tempfile.TemporaryDirectory(prefix="cf-revoke-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name

import logging

from core import cloudflared, remote_address, remote_tunnel

logging.disable(logging.CRITICAL)


def run(coro):
    return asyncio.run(coro)


class Base(unittest.TestCase):
    def setUp(self):
        self.addCleanup(patch.stopall)
        if os.path.exists(remote_address.STATE_FILE):
            os.remove(remote_address.STATE_FILE)
        remote_address._update(install_id="I" * 22, name="x-name", hostname="x-name.kairos-agents.com", enabled=True)
        remote_address._watch_task = None
        self.emitted = []
        patch.object(remote_address.events, "emit", side_effect=lambda *a, **k: self.emitted.append(a)).start()

    def answers(self, *replies):
        """The service's next answers: a dict is a 200 body, an exception is raised."""
        queue = list(replies)

        def call(method, path, payload=None, *, signed=True):
            self.assertEqual((method, path), ("GET", "/v1/installs/" + "I" * 22))
            reply = queue.pop(0) if len(queue) > 1 else queue[0]
            if isinstance(reply, Exception):
                raise reply
            return reply
        patch.object(remote_address, "_call", side_effect=call).start()


class Status(Base):
    def test_a_live_address_is_ok(self):
        self.answers({"status": "active"})
        self.assertEqual(remote_address.check_status(), "ok")
        self.assertFalse(remote_address.status()["revoked"])

    def test_revoked_by_error_code_or_by_status(self):
        for reply in (remote_address.ConnectError("gone", "revoked", 403), {"status": "revoked"}):
            remote_address._update(revoked=None, revocation_state=None)
            self.answers(reply)
            self.assertEqual(remote_address.check_status(), "revoked")
            self.assertTrue(remote_address.status()["revoked"])
            self.assertFalse(remote_address.status()["revocation_pending"])

    def test_revocation_pending_counts_as_revoked_and_is_shown(self):
        for reply in ({"status": "revocation_pending"}, remote_address.ConnectError("x", "revocation_pending", 403)):
            remote_address._update(revoked=None, revocation_state=None)
            self.answers(reply)
            self.assertEqual(remote_address.check_status(), "revocation_pending")
            shown = remote_address.status()
            self.assertTrue(shown["revoked"] and shown["revocation_pending"])

    def test_an_unreachable_service_says_nothing_about_the_address(self):
        for error in (remote_address.ConnectError("no answer", "", 0), OSError("down")):
            self.answers(error)
            self.assertEqual(remote_address.check_status(), "unreachable")
            self.assertFalse(remote_address.status()["revoked"])

    def test_forgetting_the_address_clears_the_revocation(self):
        self.answers({"status": "revocation_pending"})
        remote_address.check_status()
        remote_address.forget()
        self.assertFalse(remote_address.status()["revocation_pending"])


class Watch(Base):
    def setUp(self):
        super().setUp()
        self.waits = []
        self.stopped = []
        patch.object(cloudflared, "stop_all", AsyncMock(side_effect=lambda: self.stopped.append("cloudflared"))).start()
        patch.object(remote_tunnel, "stop", AsyncMock(side_effect=lambda: self.stopped.append("listener"))).start()
        patch("random.uniform", return_value=1.0).start()

    def fast_sleep(self, then=None):
        async def sleep(seconds):
            self.waits.append(seconds)
            if then:
                then(len(self.waits))
        patch("asyncio.sleep", sleep).start()

    def test_the_tunnel_is_shut_down_when_the_address_is_revoked_without_settings_open(self):
        self.answers({"status": "active"}, {"status": "active"}, {"status": "revoked"})
        self.fast_sleep()
        run(remote_address._watch_revocation())
        self.assertEqual(self.stopped, ["cloudflared", "listener"])
        self.assertFalse(remote_address.is_enabled())
        self.assertTrue(remote_address.status()["revoked"])
        self.assertEqual(self.waits, [remote_address.WATCH_EVERY] * 2, "asked every few minutes, not every second")
        self.assertEqual(len(self.emitted), 1)

    def test_revocation_pending_also_shuts_it_down(self):
        self.answers({"status": "revocation_pending"})
        self.fast_sleep()
        run(remote_address._watch_revocation())
        self.assertEqual(self.stopped, ["cloudflared", "listener"])
        self.assertTrue(remote_address.status()["revocation_pending"])

    def test_it_backs_off_while_the_service_is_unreachable(self):
        self.answers(remote_address.ConnectError("no answer", "", 0))

        def then(count):
            if count == 8:
                remote_address._update(enabled=None)   # the person turned the address off: the loop ends
        self.fast_sleep(then)
        run(remote_address._watch_revocation())
        every = remote_address.WATCH_EVERY
        self.assertEqual(self.waits[:3], [every * 2, every * 4, remote_address.WATCH_BACKOFF_MAX])
        self.assertTrue(all(w <= remote_address.WATCH_BACKOFF_MAX for w in self.waits))
        self.assertEqual(self.waits[-1], remote_address.WATCH_BACKOFF_MAX)
        self.assertEqual(self.stopped, [], "an unreachable service never shuts the tunnel down")

    def test_it_stops_when_the_address_is_turned_off(self):
        self.answers({"status": "active"})
        self.fast_sleep(lambda count: remote_address._update(enabled=None))
        run(remote_address._watch_revocation())
        self.assertEqual(len(self.waits), 1)

    def test_a_hand_made_tunnel_has_nothing_to_ask(self):
        remote_address._update(install_id=None, manual=True)
        patch.object(remote_address, "_call", side_effect=AssertionError("must not ask")).start()
        self.fast_sleep()
        run(remote_address._watch_revocation())
        self.assertEqual(self.waits, [])

    def test_start_up_and_disable_start_and_stop_the_watch(self):
        async def scenario():
            patch.object(cloudflared, "ensure_watchdog").start()
            patch.object(cloudflared, "reset_health").start()
            patch.object(remote_address, "_watch_revocation", AsyncMock(side_effect=lambda: asyncio.sleep(60))).start()
            await remote_address.start_if_enabled()
            task = remote_address._watch_task
            self.assertIsNotNone(task)
            self.assertFalse(task.done())
            await remote_address.disable()
            self.assertTrue(task.done())
            self.assertIsNone(remote_address._watch_task)
        run(scenario())

    def test_it_is_not_started_when_the_address_is_off(self):
        remote_address._update(enabled=None)

        async def scenario():
            patch.object(cloudflared, "ensure_watchdog").start()
            await remote_address.start_if_enabled()
            self.assertIsNone(remote_address._watch_task)
        run(scenario())

    def test_the_settings_refresh_still_works_and_sees_a_revocation(self):
        self.answers({"status": "revocation_pending"})
        remote_address.refresh(force=True)
        self.assertTrue(remote_address.status()["revoked"])


if __name__ == "__main__":
    unittest.main()
