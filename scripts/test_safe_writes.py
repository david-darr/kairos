"""A file of the person is never written straight over: a full disk or a crash in the middle leaves the old one whole.

Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_safe_writes.py
"""
import builtins
import json
import logging
import os
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from scripts.test_data_support import TestDataDirectory  # noqa: E402

_DATA = TestDataDirectory(prefix="kairos-safe-writes-")
os.environ["JARVIS_DATA_DIR"] = _DATA.name
VAULT = Path(_DATA.name) / "vault"
VAULT.mkdir()
os.environ["JARVIS_VAULT_DIR"] = str(VAULT)

from core import atomic_io, bot_policy, vault_graph, vault_sync  # noqa: E402
from services import skills_service  # noqa: E402

LATIN = "sch\u00f6n"


class Half:
    """A file on a disk that is full: half of what is new arrives. What only changes bytes that are there needs no space."""
    def __init__(self, handle, new):
        self.handle, self.new = handle, new

    def truncate(self, *size):
        self.new = True
        return self.handle.truncate(*size)

    def write(self, data):
        if not self.new:
            return self.handle.write(data)
        self.handle.write(data[:len(data) // 2])
        raise OSError(28, "No space left on device")

    def writelines(self, lines):
        lines = list(lines)
        self.write((b"" if lines and isinstance(lines[0], bytes) else "").join(lines))

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.handle.close()

    def __getattr__(self, name):
        return getattr(self.handle, name)


def full_disk():
    """Every file opened for writing, by path or by descriptor, is on a full disk."""
    real_open, real_fdopen = builtins.open, os.fdopen

    def writes(mode):
        return "w" in mode or "x" in mode or "+" in mode

    def opened(file, mode="r", *args, **kwargs):
        handle = real_open(file, mode, *args, **kwargs)
        return Half(handle, "+" not in mode) if writes(mode) else handle

    def fdopened(fd, mode="r", *args, **kwargs):
        handle = real_fdopen(fd, mode, *args, **kwargs)
        return Half(handle, "+" not in mode) if writes(mode) else handle
    both = (patch.object(builtins, "open", opened), patch.object(os, "fdopen", fdopened))

    class Both:
        def __enter__(self):
            for one in both:
                one.start()

        def __exit__(self, *_):
            for one in both:
                one.stop()
    return Both()


def refused(path, times, name="replace"):
    """os.replace onto `path` refused so many times, as while a scanner or a sync program holds it."""
    real, left = os.replace, [times]

    def replace(source, target, **kwargs):
        if os.path.normcase(str(target)) == os.path.normcase(str(path)) and left[0]:
            left[0] -= 1
            raise PermissionError(13, "Access is denied", str(target))
        return real(source, target, **kwargs)
    return patch.object(os, name, replace)


class Quiet(unittest.TestCase):
    def setUp(self):
        logging.disable(logging.CRITICAL)
        self.addCleanup(logging.disable, logging.NOTSET)

    def only(self, folder, *names):
        self.assertEqual(sorted(os.listdir(folder)), sorted(names), "nothing is left lying beside it")


class VaultNote(Quiet):
    TEXT = f"\ufeff## Now\r\n- [ ] {LATIN} ship it\r\n- [ ] other\nlast line without an end"
    TICKED = TEXT.replace("[ ]", "[x]", 1).encode("utf-8")

    def setUp(self):
        super().setUp()
        self.file = VAULT / "Priorities.md"
        self.file.write_bytes(self.TEXT.encode("utf-8"))
        self.addCleanup(self.file.unlink)
        self.note = {"id": "n1", "vault_source": {"file": self.file.name, "line": f"- [ ] {LATIN} ship it"}}
        kept = patch.object(vault_sync.notes_service, "update_note")
        kept.start()
        self.addCleanup(kept.stop)

    def tick(self):
        return vault_sync.write_back_completion(self.note, True)

    def test_a_full_disk_leaves_the_note_whole(self):
        with full_disk(), self.assertRaises(OSError):
            vault_graph.write_vault_note(self.file.name, "again")
        self.assertEqual(self.file.read_bytes(), self.TEXT.encode("utf-8"))
        with full_disk():
            self.assertTrue(self.tick(), "a tick needs no space")
        self.assertEqual(self.file.read_bytes(), self.TICKED)
        self.only(VAULT, self.file.name)

    def test_only_the_box_changes_line_endings_and_encoding_stay(self):
        self.assertTrue(self.tick())
        self.assertEqual(self.file.read_bytes(), self.TICKED)
        self.note["vault_source"]["line"] = f"- [x] {LATIN} ship it"
        self.assertTrue(vault_sync.write_back_completion(self.note, False))
        self.assertEqual(self.file.read_bytes(), self.TEXT.encode("utf-8"))
        self.only(VAULT, self.file.name)

    @unittest.skipUnless(hasattr(os.stat(__file__), "st_birthtime"), "this system keeps no creation date")
    def test_the_note_keeps_its_creation_date_and_is_changed_now(self):
        for write in (self.tick, lambda: vault_graph.write_vault_note(self.file.name, "again")):
            before = os.stat(self.file)
            time.sleep(1.1)
            self.assertTrue(write())
            after = os.stat(self.file)
            self.assertAlmostEqual(after.st_birthtime, before.st_birthtime, places=3)
            self.assertGreater(after.st_mtime, before.st_mtime + 1)

    @unittest.skipIf(os.name == "nt", "POSIX rights")
    def test_the_note_keeps_its_rights(self):
        os.chmod(self.file, 0o664)
        self.assertTrue(self.tick())
        self.assertEqual(os.stat(self.file).st_mode & 0o777, 0o664)

    def test_a_note_held_for_a_moment_is_saved(self):
        with refused(self.file, 3):
            self.assertTrue(vault_graph.write_vault_note(self.file.name, "again"))
        self.assertEqual(self.file.read_bytes().strip(b"\xef\xbb\xbf"), b"again")

    def test_what_another_program_saves_while_kairos_waits_is_not_written_over(self):
        real = os.replace

        def replace(source, target):
            if not self.file.read_bytes().startswith(b"Mine"):
                self.file.write_bytes(b"Mine\r\n" + self.TEXT.encode("utf-8"))
                raise PermissionError(13, "Access is denied")
            return real(source, target)
        with patch.object(os, "replace", replace), self.assertRaises(vault_graph.VersionConflict):
            vault_graph.write_vault_note(self.file.name, "again")
        self.assertEqual(self.file.read_bytes(), b"Mine\r\n" + self.TEXT.encode("utf-8"))
        self.assertTrue(self.tick(), "a tick goes into what is there now")
        self.assertEqual(self.file.read_bytes(), b"Mine\r\n" + self.TICKED)
        self.only(VAULT, self.file.name)

    def in_time(self, call, seconds=5):
        """call()'s answer or error, or a failure when it does not end: a hang must not hang the suite."""
        out = []

        def run():
            try:
                out.append((call(), None))
            except Exception as error:
                out.append((None, error))
        worker = threading.Thread(target=run, daemon=True)
        worker.start()
        worker.join(seconds)
        self.assertTrue(out, f"it had not ended after {seconds} seconds")
        return out[0]

    def test_a_folder_that_refuses_new_files(self):
        if os.name == "nt":
            subprocess.run(["icacls", str(VAULT), "/deny", "*S-1-1-0:(WD)"], check=True, capture_output=True)
            self.addCleanup(subprocess.run, ["icacls", str(VAULT), "/remove:d", "*S-1-1-0"], check=True, capture_output=True)
        else:
            os.chmod(VAULT, 0o500)
            self.addCleanup(os.chmod, VAULT, 0o700)
        with self.assertRaises(OSError):
            (VAULT / "new.md").write_text("x")
        self.assertEqual(self.in_time(self.tick), (True, None), "the note itself can be written")
        self.assertEqual(self.file.read_bytes(), self.TICKED)
        _, error = self.in_time(lambda: vault_graph.write_vault_note(self.file.name, "again"))
        self.assertIsInstance(error, atomic_io.StoreBusy)
        self.assertIn("folder", str(error))
        self.assertEqual(self.file.read_bytes(), self.TICKED)

    def test_a_note_another_program_keeps_open_is_ticked(self):
        with open(self.file, "rb"):
            self.assertTrue(self.tick())
        self.assertEqual(self.file.read_bytes(), self.TICKED)

    def test_a_note_marked_read_only_is_left_alone(self):
        os.chmod(self.file, 0o444)
        self.addCleanup(lambda: self.file.exists() and os.chmod(self.file, 0o644))
        for write in (self.tick, lambda: vault_graph.write_vault_note(self.file.name, "again")):
            started = time.monotonic()
            with self.assertRaisesRegex(atomic_io.StoreBusy, "read-only"):
                write()
            self.assertLess(time.monotonic() - started, 0.4, "waiting does not help")
        self.assertEqual(self.file.read_bytes(), self.TEXT.encode("utf-8"))
        self.only(VAULT, self.file.name)
        os.chmod(self.file, 0o644)

    @unittest.skipUnless(os.name == "nt", "Windows marks, rights and streams")
    def test_what_the_note_carries_stays(self):
        other = VAULT / "other name.md"
        os.link(self.file, other)
        self.addCleanup(lambda: other.unlink(missing_ok=True))
        with open(f"{self.file}:tag", "w") as stream:
            stream.write("kept")
        subprocess.run(["icacls", str(self.file), "/grant", "*S-1-5-32-546:(R)"], check=True, capture_output=True)
        subprocess.run(["attrib", "+h", str(self.file)], check=True)

        def carried():
            rights = subprocess.run(["icacls", str(self.file)], capture_output=True, text=True).stdout
            with open(f"{self.file}:tag") as stream:
                return stream.read(), os.stat(self.file).st_file_attributes & stat.FILE_ATTRIBUTE_HIDDEN, rights
        before = carried()
        self.assertTrue(before[1])
        self.assertTrue(self.tick())
        self.assertEqual(carried(), before)
        self.assertEqual(other.read_bytes(), self.TICKED, "the other name is the same file")
        self.assertTrue(vault_graph.write_vault_note(self.file.name, "again"))
        self.assertEqual(carried(), before)
        self.assertIn(b"again", self.file.read_bytes())

    def test_a_linked_note_stays_a_link(self):
        real = Path(_DATA.name) / "elsewhere.md"
        real.write_bytes(self.file.read_bytes())
        self.addCleanup(real.unlink)
        self.file.unlink()
        try:
            os.symlink(real, self.file)
        except OSError:
            self.file.write_bytes(b"")
            self.skipTest("this account may not make links")
        self.assertTrue(self.tick())
        self.assertTrue(self.file.is_symlink())
        self.assertIn("[x]", real.read_text(encoding="utf-8"))


class TickInKairos(Quiet):
    """The whole way: a tick on a card, the note in the vault, and the next look at the vault."""
    def setUp(self):
        super().setUp()
        self.file = VAULT / vault_sync.TASK_FILES[0]
        self.file.write_bytes(b"## Now\r\n- [ ] ship it\r\n")
        self.addCleanup(lambda: self.file.unlink(missing_ok=True))
        vault_sync.sync_from_vault()
        self.notes = vault_sync.notes_service
        self.id = next(n["id"] for n in self.notes.list_notes() if n["text"] == "ship it")
        self.addCleanup(self.notes.delete_note, self.id)

    def done(self):
        return self.notes.get_note(self.id)["completed"]

    def test_a_tick_stays_after_the_next_look_while_the_note_is_open_elsewhere(self):
        with open(self.file, "rb"):
            self.notes.update_note(self.id, completed=True)
        vault_sync.sync_from_vault()
        self.assertTrue(self.done())

    @unittest.skipUnless(os.name == "nt", "only Windows lets a program shut others out")
    def test_a_note_held_for_two_seconds_says_so_and_the_tick_goes_back(self):
        import _winapi
        handle = _winapi.CreateFile(str(self.file), _winapi.GENERIC_READ, 0, 0, _winapi.OPEN_EXISTING, 0, 0)
        free = threading.Timer(2, _winapi.CloseHandle, [handle])
        free.start()
        with self.assertRaisesRegex(atomic_io.StoreBusy, "in use by another program.*tick was not saved"):
            self.notes.update_note(self.id, completed=True, due_date="2026-12-30")
        note = self.notes.get_note(self.id)
        self.assertEqual((note["completed"], note["due_date"]), (False, "2026-12-30"), "only the tick goes back")
        free.join()
        self.assertIn(b"[ ]", self.file.read_bytes())
        self.notes.update_note(self.id, completed=True)
        vault_sync.sync_from_vault()
        self.assertTrue(self.done())
        self.assertIn(b"[x]", self.file.read_bytes())


    def card(self, text, nth=0):
        """The card of the nth such line, by where that line stands in the note."""
        found = [n for n in self.notes.list_notes() if n["text"] == text]
        return sorted(found, key=lambda n: n["vault_source"].get("nth", 0))[nth]["id"]

    def test_of_equal_lines_the_right_one_is_ticked(self):
        same = b"## Now\r\n- [ ] ship it\r\n## Later\r\n- [ ] call\r\n- [ ] call\r\n- [ ] ship it\r\n- [ ] call\r\n"
        self.file.write_bytes(same)
        vault_sync.sync_from_vault()
        mine = self.card("call", 1)
        self.notes.update_note(mine, completed=True)
        lines = self.file.read_bytes().split(b"\r\n")
        self.assertEqual([n for n, line in enumerate(lines) if b"[x]" in line], [4], "the second of the three")
        for _ in range(2):
            vault_sync.sync_from_vault()
            self.assertEqual([n["id"] for n in self.notes.list_notes() if n["completed"]], [mine], "the same card stays ticked")
        self.notes.update_note(mine, completed=False)
        self.assertEqual(self.file.read_bytes(), same)
        later = next(n["id"] for n in self.notes.list_notes() if n["text"] == "ship it" and n["project"] == "Later")
        self.notes.update_note(later, completed=True)
        self.assertEqual(self.file.read_bytes().split(b"\r\n")[5], b"- [x] ship it", "the one under its own heading")

    def test_a_line_under_a_renamed_heading_is_ticked_when_it_is_the_only_one(self):
        self.file.write_bytes(b"## Today\n- [ ] ship it\n")
        self.notes.update_note(self.id, completed=True)
        self.assertEqual(self.file.read_bytes(), b"## Today\n- [x] ship it\n")
        self.notes.update_note(self.id, completed=False)
        twice = b"## Today\n- [ ] ship it\n## Soon\n- [ ] ship it\n"
        self.file.write_bytes(twice)
        with self.assertRaisesRegex(atomic_io.StoreBusy, "more than once.*tick was not saved"):
            self.notes.update_note(self.id, completed=True)
        self.assertFalse(self.done())
        self.assertEqual(self.file.read_bytes(), twice)

    def test_a_note_that_is_not_utf8_says_so_and_the_tick_goes_back(self):
        for data in ("## Now\n- [ ] ship it\n- [ ] sch\u00f6n\n".encode("cp1252"), "## Now\n- [ ] ship it\n".encode("utf-16")):
            self.file.write_bytes(data)
            with self.assertRaisesRegex(atomic_io.StoreBusy, "UTF-8.*tick was not saved"):
                self.notes.update_note(self.id, completed=True)
            self.assertFalse(self.done())
            self.assertEqual(self.file.read_bytes(), data)


class LibraryHeld(Quiet):
    """The Library while another program holds the note and lets nobody else read it."""
    def setUp(self):
        super().setUp()
        self.file = VAULT / "Plan.md"
        self.file.write_bytes(b"one\r\n")
        self.addCleanup(lambda: self.file.unlink(missing_ok=True))
        self.version = vault_graph.read_vault_note_full("Plan.md")["version"]

    def hold(self, seconds=None):
        import _winapi
        handle = _winapi.CreateFile(str(self.file), _winapi.GENERIC_READ, 0, 0, _winapi.OPEN_EXISTING, 0, 0)
        let_go = threading.Timer(seconds, _winapi.CloseHandle, [handle]) if seconds else None
        if let_go:
            let_go.start()
            self.addCleanup(let_go.join)
        else:
            self.addCleanup(_winapi.CloseHandle, handle)

    @unittest.skipUnless(os.name == "nt", "only Windows lets a program shut others out")
    def test_a_save_and_a_look_say_which_note_is_in_use(self):
        self.hold()
        for call in (lambda: vault_graph.save_vault_note("Plan.md", "two", self.version, "local"),
                     lambda: vault_graph.write_vault_note("Plan.md", "two"),
                     lambda: vault_graph.read_vault_note_full("Plan.md")):
            with self.assertRaisesRegex(atomic_io.StoreBusy, "Plan.md is in use by another program"):
                call()

    @unittest.skipUnless(os.name == "nt", "only Windows lets a program shut others out")
    def test_a_moments_hold_is_waited_for(self):
        self.hold(0.2)
        self.assertEqual(vault_graph.save_vault_note("Plan.md", "two", self.version, "local")["content"], "two")
        self.assertEqual(self.file.read_bytes(), b"two")

    @unittest.skipUnless(os.name == "nt", "only Windows lets a program shut others out")
    def test_todays_note_is_made_while_its_index_is_held(self):
        self.hold()
        with patch.object(vault_graph, "_vault_real_path", return_value=str(self.file)):
            self.assertIsNone(vault_graph.index_proposal("Daily", "Daily/2026-12-24.md"))

    def test_a_saved_note_is_answered_even_when_it_is_held_right_after(self):
        with patch.object(vault_graph, "read_vault_note_full", side_effect=AssertionError("it is not read again")):
            saved = vault_graph.save_vault_note("Plan.md", "two", self.version, "local")
        self.assertEqual(saved, vault_graph.read_vault_note_full("Plan.md"))


class Skill(Quiet):
    TEXT = "---\nname: tidy\ndescription: Old\nlicense: MIT\n---\n\nThe old body.\n"

    def setUp(self):
        super().setUp()
        self.file = Path(skills_service._skill_path("tidy"))
        self.file.parent.mkdir(parents=True, exist_ok=True)
        self.file.write_text(self.TEXT, encoding="utf-8")
        self.addCleanup(lambda: self.file.unlink(missing_ok=True))

    def test_a_full_disk_leaves_the_skill_whole(self):
        with full_disk(), self.assertRaises(OSError):
            skills_service.update_skill("tidy", "New", "The new body.")
        self.assertEqual(self.file.read_text(encoding="utf-8"), self.TEXT)
        self.only(self.file.parent, "SKILL.md")

    def test_a_skill_that_could_not_be_written_is_not_there(self):
        with full_disk(), self.assertRaises(OSError):
            skills_service.create_skill("Half made", "d", "b")
        self.assertIsNone(skills_service.get_skill("half-made"), "or the name is taken by half a file")

    def test_a_refused_read_never_drops_the_header(self):
        real = builtins.open

        def opened(file, mode="r", *args, **kwargs):
            if str(file) == str(self.file) and "r" in mode:
                raise PermissionError(13, "Permission denied", str(file))
            return real(file, mode, *args, **kwargs)
        with patch.object(builtins, "open", opened), self.assertRaises(ValueError):
            skills_service.update_skill("tidy", "New", "The new body.")
        self.assertEqual(self.file.read_text(encoding="utf-8"), self.TEXT)

    @unittest.skipUnless(os.name == "nt", "Windows only: elsewhere a refusal is no passing state")
    def test_a_moments_refusal_does_not_fail_the_save(self):
        real, left = builtins.open, [3]

        def opened(file, mode="r", *args, **kwargs):
            if str(file) == str(self.file) and "r" in mode and left[0]:
                left[0] -= 1
                raise PermissionError(13, "Permission denied", str(file))
            return real(file, mode, *args, **kwargs)
        with patch.object(builtins, "open", opened):
            skills_service.update_skill("tidy", "New", "The new body.")
        self.assertIn("license: MIT", self.file.read_text(encoding="utf-8"))

    def test_saving_over_one_that_is_no_text_is_still_how_it_is_fixed(self):
        self.file.write_bytes(b"\xff\xfe\x00bad")
        skills_service.update_skill("tidy", "New", "The new body.")
        self.assertEqual(skills_service.get_skill("tidy")["body"], "The new body.")

    def test_an_edit_keeps_the_header(self):
        skills_service.update_skill("tidy", "New", "The new body.")
        text = self.file.read_text(encoding="utf-8")
        for part in ("license: MIT", "New", "The new body."):
            self.assertIn(part, text)
        self.only(self.file.parent, "SKILL.md")


class Decisions(Quiet):
    def setUp(self):
        super().setUp()
        self.folder = Path(bot_policy.decisions_dir())
        self.folder.mkdir(parents=True, exist_ok=True)
        self.file = self.folder / (datetime.now(timezone.utc).strftime("%Y-%m") + ".ndjson")
        self.file.write_text("".join(json.dumps({"at": at, "tool": LATIN}) + "\n" for at in (1, 2, 100, 101)), encoding="utf-8")
        self.addCleanup(self.file.unlink)

    def test_a_full_disk_leaves_the_month_whole(self):
        before = self.file.read_bytes()
        with full_disk():
            bot_policy._trim_month(str(self.file), 50)
        self.assertEqual(self.file.read_bytes(), before)
        self.only(self.folder, self.file.name)

    def test_only_the_old_rows_go(self):
        bot_policy._trim_month(str(self.file), 50)
        self.assertEqual([json.loads(line)["at"] for line in self.file.read_text(encoding="utf-8").splitlines()], [100, 101])


if __name__ == "__main__":
    unittest.main(verbosity=1)
