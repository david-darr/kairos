"""Folder identity on shares without FILE_ID_INFO (FedStack 2026-12-07: a WSL repo never reached the workspace sidebar)."""
import ctypes
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


@unittest.skipUnless(os.name == "nt", "Windows handles only")
class IdentityTests(unittest.TestCase):
    def setUp(self):
        from core import windows_file_handles as win
        self.win = win
        self.folder = tempfile.TemporaryDirectory(prefix="identity-")
        self.addCleanup(self.folder.cleanup)
        os.mkdir(os.path.join(self.folder.name, "a"))
        os.mkdir(os.path.join(self.folder.name, "b"))

    def opened(self, name):
        handle = self.win.drive(os.path.join(self.folder.name, name))
        self.addCleanup(self.win.close, handle)
        return handle

    def test_the_fallback_reads_the_same_file_index_as_file_id_info_on_ntfs(self):
        # NTFS's 128-bit ID is the 64-bit index widened; only the serial's width differs (32 vs 64 bits).
        handle = self.opened("a")
        legacy, modern = self.win._legacy_identity(handle), self.win.info(handle, 18, 24).hex()
        self.assertEqual(legacy[16:], modern[16:])
        self.assertEqual(legacy[:8], modern[:8])

    def test_a_share_without_file_id_info_falls_back(self):
        a, b = self.opened("a"), self.opened("b")
        real = self.win.info

        def unsupported(handle, kind, size):
            if kind == 18:
                raise ctypes.WinError(50)  # what the \\wsl.localhost share answers
            return real(handle, kind, size)

        with patch.object(self.win, "info", unsupported):
            first, again, other = self.win.identity(a), self.win.identity(a), self.win.identity(b)
        self.assertEqual(len(first), 48)
        self.assertEqual(first, again)
        self.assertNotEqual(first, other)

    def test_other_errors_still_raise(self):
        handle = self.opened("a")
        with patch.object(self.win, "info", side_effect=ctypes.WinError(5)):
            with self.assertRaises(PermissionError):
                self.win.identity(handle)

    def test_anchor_opens_a_root_without_file_id_info(self):
        from services import confined_files
        real = self.win.info

        def unsupported(handle, kind, size):
            if kind == 18:
                raise ctypes.WinError(50)
            return real(handle, kind, size)

        with patch.object(self.win, "info", unsupported):
            with confined_files.anchor(os.path.join(self.folder.name, "a")) as root:
                self.assertTrue(root.identity)


if __name__ == "__main__":
    unittest.main()
