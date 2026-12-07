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

    def test_a_root_with_file_id_info_keeps_its_serial_id_and_creation_time(self):
        handle = self.opened("a")
        self.assertEqual(self.win.root_identity(handle),
                         self.win.info(handle, 18, 24).hex() + ":" + self.win.info(handle, 0, 40)[:8].hex())

    def test_a_fallback_root_is_told_apart_by_its_path_and_ignores_the_creation_time(self):
        # Measured on a live WSL 2 share (review S8, 2026-12-07): serial 0 everywhere, the inode number repeats
        # across distros and mounts (both distro roots are inode 2), and the creation time moves when a file is added.
        a, b = self.opened("a"), self.opened("b")
        real = self.win.info
        created = [b"\x01" * 8]

        def share(handle, kind, size):
            if kind == 18:
                raise ctypes.WinError(50)
            if kind == 0:
                return created[0] + real(handle, kind, size)[8:]
            return real(handle, kind, size)

        same_inode = "0" * 16 + "02" + "0" * 30
        with patch.object(self.win, "info", share), patch.object(self.win, "_legacy_identity", return_value=same_inode):
            first, other = self.win.root_identity(a), self.win.root_identity(b)
            created[0] = b"\x02" * 8
            self.assertEqual(self.win.root_identity(a), first)
            self.assertNotEqual(first, other)
            self.assertTrue(first.startswith(same_inode + ":path:"))
            with patch.object(self.win, "canonical", return_value="\\\\wsl.localhost\\Ubuntu\\home\\me\\repo"):
                ubuntu = self.win.root_identity(a)
            with patch.object(self.win, "canonical", return_value="\\\\WSL.LOCALHOST\\ubuntu\\home\\me\\repo"):
                self.assertEqual(self.win.root_identity(a), ubuntu)
            with patch.object(self.win, "canonical", return_value="\\\\wsl.localhost\\Ubuntu\\home\\me\\Repo"):
                self.assertNotEqual(self.win.root_identity(a), ubuntu)   # Linux names are case-sensitive
            with patch.object(self.win, "canonical", return_value="\\\\wsl.localhost\\Debian\\home\\me\\repo"):
                self.assertNotEqual(self.win.root_identity(a), ubuntu)
            from services import confined_files
            with confined_files.anchor(os.path.join(self.folder.name, "a")) as root:
                self.assertEqual(root.identity, first)


LIVE = os.environ.get("KAIROS_WSL_TEST_DIR")   # an empty scratch folder on a running distro's share, with ln -s there


@unittest.skipUnless(os.name == "nt" and LIVE, "Set KAIROS_WSL_TEST_DIR to a scratch folder on a \\\\wsl.localhost share")
class LiveWslShareTests(unittest.TestCase):
    """What services/confined_files.py relies on from the real share. Not run by default: it needs a started distro.

    Linux side, before the run:  mkdir -p DIR/root DIR/outside && echo secret > DIR/outside/secret.txt
                                 && echo hi > DIR/root/real.txt && ln -s ../outside/secret.txt DIR/root/link.txt
                                 && ln -s ../outside DIR/root/linkdir
    """

    def test_the_share_takes_the_fallback_and_the_root_identity_survives_new_files(self):
        from services import confined_files
        root = os.path.join(LIVE, "root")
        with confined_files.anchor(root) as opened:
            before = opened.identity
            with self.assertRaises(OSError):
                from core import windows_file_handles as win
                win.info(opened.handle, 18, 24)
        self.assertIn(":path:", before)
        for n in range(3):
            Path(root, f"added-{n}.txt").write_text("x")
            with confined_files.anchor(root) as opened:
                self.assertEqual(opened.identity, before)
        with confined_files.anchor(os.path.join(LIVE, "outside")) as opened:
            self.assertNotEqual(opened.identity, before)

    def test_linux_symlinks_are_refused_for_reading_writing_and_as_folders(self):
        from services import confined_files
        with confined_files.anchor(os.path.join(LIVE, "root")) as opened:
            with opened.file("real.txt") as (_, stream, _info):
                self.assertEqual(stream.read(), b"hi\n")
            for write in (False, True):
                with self.assertRaisesRegex(ValueError, "Links"):
                    with opened.file("link.txt", write=write):
                        pass
            with self.assertRaises((ValueError, OSError)):
                with opened.file("linkdir/secret.txt"):
                    pass
            with opened.scan("") as (_, entries):
                special = {name: flagged for name, _, _, flagged in entries}
            self.assertTrue(special["link.txt"] and special["linkdir"])
            self.assertFalse(special["real.txt"])
        with self.assertRaises((ValueError, OSError)):
            with confined_files.anchor(os.path.join(LIVE, "root", "linkdir")):
                pass


if __name__ == "__main__":
    unittest.main()
