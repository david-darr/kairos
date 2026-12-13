"""A damaged Kairos address settings file must not stop the app starting, and saves must reach the disk.

Regression for 2026-12-12: a sudden PC restart left remote_address.json as 715 zero bytes, and the backend
refused to start because start_if_enabled() read the file outside its own safety net.
"""
import asyncio
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
_DATA = tempfile.TemporaryDirectory(prefix="kairos-address-boot-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(_DATA.name) / "vault")
(Path(_DATA.name) / "vault").mkdir(parents=True, exist_ok=True)

from core import remote_address  # noqa: E402


class AddressBootTests(unittest.TestCase):
    def setUp(self):
        if os.path.exists(remote_address.STATE_FILE):
            os.remove(remote_address.STATE_FILE)

    def test_zeroed_file_does_not_stop_start_up(self):
        os.makedirs(os.path.dirname(remote_address.STATE_FILE), exist_ok=True)
        with open(remote_address.STATE_FILE, "wb") as f:
            f.write(b"\x00" * 715)
        with mock.patch.object(remote_address.cloudflared, "ensure_watchdog") as watchdog:
            with self.assertLogs("core.remote_address", level="ERROR"):
                asyncio.run(remote_address.start_if_enabled())  # must not raise
        watchdog.assert_not_called()
        # The damaged file is left exactly as it was, never written over.
        with open(remote_address.STATE_FILE, "rb") as f:
            self.assertEqual(f.read(), b"\x00" * 715)
        # Everything else still reports it plainly.
        with self.assertRaises(remote_address.StateUnreadable):
            remote_address.is_enabled()

    def test_save_flushes_to_disk_before_the_swap(self):
        calls = []
        real_fsync, real_replace = os.fsync, os.replace
        with mock.patch.object(remote_address.os, "fsync", side_effect=lambda fd: (calls.append("fsync"), real_fsync(fd))), \
             mock.patch.object(remote_address.os, "replace", side_effect=lambda a, b: (calls.append("replace"), real_replace(a, b))):
            remote_address._update(name="demo")
        self.assertEqual(calls, ["fsync", "replace"])
        with open(remote_address.STATE_FILE, encoding="utf-8") as f:
            self.assertEqual(json.load(f).get("name"), "demo")

    def test_missing_file_still_starts_quietly(self):
        with mock.patch.object(remote_address.cloudflared, "ensure_watchdog") as watchdog:
            asyncio.run(remote_address.start_if_enabled())
        watchdog.assert_not_called()


if __name__ == "__main__":
    unittest.main()
