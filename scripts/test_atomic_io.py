"""core/atomic_io.py: a JSON store that is being replaced, or held for a moment, is never read as empty,
and a folder that takes no new files is an error soon, never a wait without end.

Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_atomic_io.py
"""
import builtins
import logging
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from core import atomic_io  # noqa: E402


class ReadJson(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.path = os.path.join(self.dir.name, "store.json")
        atomic_io.write_json_atomic(self.path, {"kept": 1})
        logging.disable(logging.CRITICAL)
        self.addCleanup(logging.disable, logging.NOTSET)

    def refusing(self, times):
        """open() that refuses this store so many times, as Windows does while the file is replaced."""
        real, left = builtins.open, [times]

        def opened(file, *args, **kwargs):
            if file == self.path and left[0]:
                left[0] -= 1
                raise PermissionError(13, "Permission denied", file)
            return real(file, *args, **kwargs)
        return patch.object(builtins, "open", opened)

    @unittest.skipUnless(os.name == "nt", "Windows only: elsewhere a refusal is no passing state")
    def test_a_store_refused_for_a_moment_is_read_not_taken_for_empty(self):
        with self.refusing(5):
            self.assertEqual(atomic_io.read_json(self.path, {}), {"kept": 1})

    def test_a_store_that_stays_refused_gives_the_default_soon(self):
        started = time.monotonic()
        with self.refusing(10 ** 6):
            self.assertEqual(atomic_io.read_json(self.path, {"empty": 1}), {"empty": 1})
        self.assertLess(time.monotonic() - started, 3)

    def test_a_missing_store_and_a_broken_one_are_as_before(self):
        self.assertEqual(atomic_io.read_json(self.path + ".none", 5), 5)
        for text, encoding in (("{broken", "utf-8"), ('{"kept": "\u00e9"}', "latin-1")):
            Path(self.path).write_text(text, encoding=encoding)
            self.assertEqual(atomic_io.read_json(self.path, 5), 5)
        self.assertTrue([name for name in os.listdir(self.dir.name) if ".corrupt-" in name], "a copy of the broken one is kept")
        Path(self.path).write_text('{"kept": 2}', encoding="utf-8-sig")
        self.assertEqual(atomic_io.read_json(self.path, 5), {"kept": 2})

    def test_readers_beside_a_writer_never_see_an_empty_store(self):
        stop, empty, reads = time.monotonic() + 3, [], [0]

        def write():
            while time.monotonic() < stop:
                try:
                    atomic_io.write_json_atomic(self.path, {"kept": 1, "more": "x" * 4000})
                except PermissionError:     # the readers here never let go: a write may give up, a read may not lie
                    pass
                time.sleep(0.002)

        def read():
            while time.monotonic() < stop:
                reads[0] += 1
                if atomic_io.read_json(self.path, None) is None:
                    empty.append(reads[0])
        threads = [threading.Thread(target=write)] + [threading.Thread(target=read) for _ in range(3)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertGreater(reads[0], 100)
        self.assertEqual(empty, [])


# Asked in a process of its own, with a time limit: a write that never comes back must fail this test, not hang it.
ASK = """
import logging, os, sys, time
sys.path.insert(0, sys.argv[1])
logging.disable(logging.CRITICAL)
from core import atomic_io, store_writer
started = time.monotonic()
for write in (lambda: atomic_io.temp_beside(sys.argv[2]), lambda: atomic_io.write_json_atomic(sys.argv[2], {"new": 1}),
              lambda: store_writer._write(sys.argv[2], 1, b"{}")):
    try:
        write()
        print("written")
    except PermissionError:
        print("refused")
print(round(time.monotonic() - started, 2))
"""


class TempBeside(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.path = os.path.join(self.dir.name, "store.json")

    def test_a_new_file_of_its_own_beside_the_path(self):
        made = [atomic_io.temp_beside(self.path, ".x-", ".tmp") for _ in range(3)]
        for handle, name in made:
            with os.fdopen(handle, "wb") as stream:
                stream.write(b"a\nb\r\n\x1a")
            self.assertEqual(Path(name).read_bytes(), b"a\nb\r\n\x1a", "bytes stay as they are")
            self.assertEqual(os.path.dirname(name), self.dir.name)
            self.assertTrue(os.path.basename(name).startswith(".x-") and name.endswith(".tmp"))
        self.assertEqual(len({name for _, name in made}), 3)

    def test_a_name_that_exists_is_left_alone_and_only_a_few_are_tried(self):
        with patch.object(atomic_io.secrets, "token_hex", side_effect=["taken", "taken", "free"]):
            handle, first = atomic_io.temp_beside(self.path)
            os.close(handle)
            Path(first).write_text("kept", encoding="utf-8")
            handle, second = atomic_io.temp_beside(self.path)
            os.close(handle)
        self.assertEqual((Path(first).read_text(encoding="utf-8"), Path(second).name), ("kept", ".tmp_free.json"))
        with patch.object(atomic_io.secrets, "token_hex", return_value="taken") as names, self.assertRaises(FileExistsError):
            atomic_io.temp_beside(self.path)
        self.assertLess(names.call_count, 10)

    def test_a_folder_that_is_gone_is_an_error_at_once(self):
        with self.assertRaises(FileNotFoundError):
            atomic_io.temp_beside(os.path.join(self.dir.name, "none", "store.json"))

    @unittest.skipUnless(os.name == "nt", "Windows only: elsewhere a refusal always ended the search")
    def test_a_folder_that_refuses_new_files_answers_soon(self):
        Path(self.path).write_text('{"kept": 1}', encoding="utf-8")
        who = os.environ["USERNAME"]
        subprocess.run(["icacls", self.dir.name, "/deny", f"{who}:(WD)"], check=True, capture_output=True)
        try:
            root = str(Path(__file__).resolve().parent.parent)
            with tempfile.TemporaryDirectory() as data:
                asked = subprocess.run([sys.executable, "-B", "-c", ASK, root, self.path], capture_output=True, text=True, timeout=20,
                                       env={**os.environ, "JARVIS_DATA_DIR": data})
        finally:
            subprocess.run(["icacls", self.dir.name, "/remove:d", who], check=True, capture_output=True)
        said = asked.stdout.split()
        self.assertEqual(said[:3], ["refused"] * 3, asked.stderr)
        self.assertLess(float(said[3]), 3)
        self.assertEqual(os.listdir(self.dir.name), ["store.json"])
        self.assertEqual(atomic_io.read_json(self.path, {}), {"kept": 1})


if __name__ == "__main__":
    unittest.main()
