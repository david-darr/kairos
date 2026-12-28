"""What a message waits for before the model is asked: its folder, read so that the reply can be undone
(core/file_checkpoints.py). No reply starts before that copy exists; Stop ends the reading; the chat says what it waits for;
and with host feature `folder_read_ahead` the folder is read when the chat is opened. Small made-up folders, no model."""
import asyncio
import sys
import threading
import time
import unittest
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent)]
from test_data_support import TestDataDirectory  # noqa: E402

from core import file_checkpoints as cp, host_features  # noqa: E402

FEATURE = "folder_read_ahead"
FILES = 40


class Base(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temp = TestDataDirectory("first-message-")
        self.addCleanup(temp.cleanup)
        base = Path(temp.name).resolve()
        self.vault, self.work, self.other, source = (base / name for name in ("vault", "work", "other", "app"))
        for folder in (self.vault, self.work, self.other, source):
            folder.mkdir()
        for folder in (self.work, self.other):
            for n in range(FILES):
                (folder / f"f{n:02}.txt").write_text(f"{folder.name} {n}")
        self.on = {FEATURE: True}
        real = host_features.enabled
        self.reads, real_object = [], cp._object

        def counted(repo, kind, body):
            if kind == "blob":
                self.reads.append(body[:40].decode(errors="replace"))     # its start only: a test below measures the memory
            return real_object(repo, kind, body)
        for item in (patch.object(cp, "STORE", base / "archive"), patch.object(cp, "_mac_key", return_value=b"k" * 32),
                     patch.object(cp, "BASE_DIR", str(source)), patch.object(cp, "resolve_vault_dir", return_value=str(self.vault)),
                     patch.object(cp, "AHEAD_DELAY", 0), patch.object(cp, "RACY_NS", -60_000_000_000),   # files made just now count as settled
                     patch.object(cp, "_object", counted),
                     patch.object(host_features, "enabled", lambda name: self.on.get(name, real(name)))):
            item.start()
            self.addCleanup(item.stop)
        self.addCleanup(self.clear)
        self.clear()

    @staticmethod
    def clear():
        cp._ahead = cp._ahead_now = None
        cp._ahead_read.clear()

    def slow(self, folder, at=10):
        """The listing of `folder` stands still after `at` files until released (at most 10 s)."""
        reached, release, real = threading.Event(), threading.Event(), cp._files

        def files(root, opened, policy):
            for n, name in enumerate(real(root, opened, policy)):
                if n == at and Path(root) == folder and not release.is_set():
                    reached.set()
                    while not release.wait(0.02):       # as a slow drive: the reading looks up between two files
                        if (cp._given_up.get() is not None and cp._given_up.get().is_set()) or time.monotonic() > end:
                            break
                yield name
        end = time.monotonic() + 10
        item = patch.object(cp, "_files", files)
        item.start()
        self.addCleanup(item.stop)
        self.addCleanup(release.set)
        return reached, release

    async def until(self, true):
        end = time.monotonic() + 10
        while not true():
            self.assertLess(time.monotonic(), end, "it never came")
            await asyncio.sleep(0.01)


class TheCopyComesFirst(Base):
    async def test_no_reply_starts_before_the_copy_exists_and_the_wait_is_said(self):
        reached, release = self.slow(self.work)
        order, told = [], []
        cp.WAITING.set(lambda source, waiting: told.append((source, waiting)))

        async def turn():
            async with cp.around_turn("chat:one", str(self.work)) as event:
                order.append("reply")
                (self.work / "f00.txt").write_text("changed by the reply")
                return event
        with patch.object(cp, "SAY_AFTER", 0.2):
            going = asyncio.create_task(turn())
            await self.until(lambda: told)
            self.assertEqual((order, told), ([], [("chat:one", True)]))
            await asyncio.sleep(0.3)
            self.assertEqual(order, [], "however long it takes")
            release.set()
            event = await going
        self.assertEqual(told, [("chat:one", True), ("chat:one", False)])
        changed = next(root for root in cp.get_event(event["id"])["roots"] if root["path"] == str(self.work))["changes"]
        self.assertEqual([row["path"] for row in changed], ["f00.txt"])
        self.assertEqual(cp.read_blob(self.work, changed[0]["before"]), b"work 0")

    async def test_a_quick_one_says_nothing(self):
        told = []
        cp.WAITING.set(lambda *said: told.append(said))
        async with cp.around_turn("chat:one", str(self.work)):
            pass
        self.assertEqual(told, [])


class Stop(Base):
    async def test_stop_ends_the_reading_and_keeps_what_was_read(self):
        reached, release = self.slow(self.work)
        ran = []

        async def turn():
            async with cp.around_turn("chat:one", str(self.work)):
                ran.append(1)
        going = asyncio.create_task(turn())
        await self.until(reached.is_set)
        started = time.monotonic()
        going.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await going
        self.assertLess(time.monotonic() - started, 1.5)
        self.assertEqual((ran, cp.list_events(), cp._active_turns), ([], [], {}), "nothing ran, nothing to undo, nothing left")
        release.set()
        self.reads.clear()
        async with cp.around_turn("chat:one", str(self.work)) as event:
            pass
        self.assertEqual(len(next(r for r in event["roots"] if r["path"] == str(self.work))["before_skipped"]), 0)
        self.assertLessEqual(len([r for r in self.reads if r.startswith("work")]), FILES - 10)

    async def test_a_drive_that_hangs_does_not_hold_stop_and_leaves_nothing_behind(self):
        hang, real, inside = threading.Event(), cp._start, threading.Event()
        self.addCleanup(hang.set)

        def start(*args):
            inside.set()
            hang.wait(10)
            return real(*args)

        async def turn():
            async with cp.around_turn("chat:one", str(self.work)):
                self.fail("the reply was stopped")
        with patch.object(cp, "_start", start), patch.object(cp, "SCAN_GRACE", 0.2):
            going = asyncio.create_task(turn())
            await self.until(inside.is_set)
            started = time.monotonic()
            going.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await going
            self.assertLess(time.monotonic() - started, 1.0)
            hang.set()
            await asyncio.sleep(0.3)
        self.assertEqual((cp._active_turns, [e for e in cp.list_events() if e["status"] == "running"]), ({}, []))


class ReadAhead(Base):
    def worker(self):
        stop = threading.Event()
        thread = threading.Thread(target=cp.maintain, args=(stop, False))
        thread.start()

        def end():
            stop.set()
            thread.join(10)
        self.addCleanup(end)

    def key(self, folder):
        from core import accounts
        return cp.store(), accounts.effective_account(), str(folder)

    async def test_the_first_message_reads_no_file_of_a_folder_read_ahead(self):
        self.worker()
        cp.read_ahead(str(self.work))
        await self.until(lambda: self.key(self.work) in cp._ahead_read)
        self.assertEqual(len(self.reads), FILES)
        async with cp.around_turn("chat:one", str(self.work)):
            pass
        self.assertEqual(len(self.reads), FILES, "each file once, by the reading ahead")
        self.assertEqual(cp._vault_claims, {})

    async def test_a_message_takes_over_and_reads_no_file_twice(self):
        reached, release = self.slow(self.work, at=30)
        with patch.object(cp, "PARTIAL_FIRST", 8):
            self.worker()
            cp.read_ahead(str(self.work))
            await self.until(reached.is_set)
            threading.Timer(0.2, release.set).start()
            async with cp.around_turn("chat:one", str(self.work)) as event:
                pass
        self.assertEqual(len(next(r for r in event["roots"] if r["path"] == str(self.work))["before_skipped"]), 0)
        self.assertLess(len(self.reads), FILES + 25, "what had been read is taken over")

    async def test_the_chat_opened_last_goes_first(self):
        reached, release = self.slow(self.work)
        self.worker()
        cp.read_ahead(str(self.work))
        await self.until(reached.is_set)
        cp.read_ahead(str(self.other))
        release.set()
        await self.until(lambda: self.key(self.other) in cp._ahead_read)
        self.assertNotIn(self.key(self.work), cp._ahead_read, "one at a time; the first is read on when it is opened again")

    async def test_a_chat_without_a_folder_ends_the_reading_for_the_one_that_was_left(self):
        reached, release = self.slow(self.work)
        self.worker()
        cp.read_ahead(str(self.work))
        await self.until(reached.is_set)
        cp.read_ahead(None)
        release.set()
        await self.until(lambda: cp._ahead is None and cp._ahead_now is None)
        self.assertLess(len(self.reads), FILES, "the rest is not read for nobody")
        self.assertNotIn(self.key(self.work), cp._ahead_read)
        self.assertEqual(cp._vault_claims, {})
        cp.read_ahead(str(self.work))       # opened again: read on, nothing twice
        await self.until(lambda: self.key(self.work) in cp._ahead_read)
        self.assertLess(len(self.reads), FILES + 25)

    async def test_a_folder_only_looked_at_is_not_read_again_every_ten_minutes(self):
        self.worker()
        cp.read_ahead(str(self.work))
        await self.until(lambda: self.key(self.work) in cp._ahead_read)
        watch = next(w for w in cp._watches.values() if w.root == self.work)
        self.assertFalse(watch.used)
        async with cp.around_turn("chat:one", str(self.work)):
            pass
        self.assertTrue(watch.used)

    async def test_what_a_turn_would_not_read_is_not_read_ahead(self):
        self.worker()
        cp.read_ahead(cp.BASE_DIR, bot=True)     # a bot's turn never reads the app's own folder
        await self.until(lambda: cp._ahead is None and cp._ahead_now is None)
        with patch("core.accounts.has_machine_access", return_value=False):
            cp.read_ahead(str(self.work))
        self.assertIsNone(cp._ahead)
        cp.read_ahead(None)
        self.assertIsNone(cp._ahead)
        self.assertEqual(self.reads, [])

    async def test_switched_off_nothing_is_read_ahead(self):
        self.on[FEATURE] = False
        cp.read_ahead(str(self.work))
        self.assertIsNone(cp._ahead)


class SeveralAtOnce(Base):
    def setUp(self):
        super().setUp()
        self.big = self.work.parent / "big"
        for n in range(300):
            path = self.big / f"part {n % 7}" / f"deep {n % 3}" / f"f{n:03}.txt"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("the same" if n % 50 == 0 else f"body {n} " * (n % 40 + 1))
        (self.big / "empty.txt").write_text("")
        (self.big / "part 1" / "large.bin").write_bytes(b"x" * 40_000)      # over the limit for one file, below
        (self.big / "part 6" / "node_modules").mkdir()
        (self.big / "part 6" / "node_modules" / "left out.txt").write_text("left out")
        self.start_patch(patch.object(cp, "READERS", 8))        # whatever Kairos itself is set to
        self.start_patch(patch.object(cp, "_reading", threading.BoundedSemaphore(8)))
        self.start_patch(patch.object(cp, "MAX_FILE", 30_000))
        self.start_patch(patch.object(cp, "READ_AHEAD_FROM", 10))
        self.start_patch(patch.object(cp, "READ_AHEAD_FILES", 60))

    def start_patch(self, item):
        item.start()
        self.addCleanup(item.stop)

    def read(self, readers, store, folder=None, **limits):
        """The first reading of a folder in a store of its own: what the undo has, and what the index says."""
        folder = folder or self.big
        with patch.object(cp, "STORE", self.work.parent / store), patch.object(cp, "READERS", readers):
            for name, value in limits.items():
                self.start_patch(patch.object(cp, name, value))
            tree, files, skipped = cp._snapshot(folder)
            index = cp._watches[cp._repo(folder, create=False)].index
            bodies = {name: cp.read_blob(folder, oid) for name, oid in files.items()}
            return tree, list(files.items()), skipped, index.entries, index.partial, bodies

    def test_the_undo_is_the_same_file_for_file_as_one_by_one(self):
        one, many = self.read(0, "one"), self.read(8, "many")
        self.assertEqual(one, many)
        self.assertEqual(len(one[1]), 301)
        self.assertEqual(one[2], ["part 1/large.bin"])
        self.assertEqual(one[5]["part 1/deep 0/f015.txt"], (self.big / "part 1" / "deep 0" / "f015.txt").read_bytes())

    def test_the_limit_for_a_whole_folder_leaves_out_the_same_files(self):
        one = self.read(0, "one", MAX_TOTAL=20_000)
        many = self.read(8, "many", MAX_TOTAL=20_000)
        self.assertGreater(len(one[2]), 10)
        self.assertEqual(one, many)

    def test_past_the_limit_for_a_whole_folder_the_readers_read_no_more(self):
        folder = self.work.parent / "over"
        folder.mkdir()
        for n in range(400):
            (folder / f"{n:03}.txt").write_text(f"{n:03} " * 25)     # 100 bytes: 100 of them fit, and half of one more
        read, real = [], cp._Walker.file

        @contextmanager
        def seen(walker, name):
            with real(walker, name) as (posix, handle, info):
                if threading.current_thread().name != "checkpoint-reader":
                    time.sleep(0.003)      # the scan is the slower one
                    yield posix, handle, info
                    return
                yield posix, SimpleNamespace(read=lambda size: read.append(name) or handle.read(size)), info
        one = self.read(0, "one", folder, MAX_TOTAL=10_050)
        with patch.object(cp._Walker, "file", seen):
            many = self.read(8, "many", folder)
        self.assertEqual(one, many)
        self.assertEqual(len(many[1]), 100)
        self.assertGreater(len(read), 40)
        # What had been told to the readers before the scan came to the limit, and no more.
        self.assertLess(len(read), 100 + cp.READ_AHEAD_FILES + cp.READERS)

    async def test_without_a_thread_to_spare_the_turn_still_has_its_undo(self):
        one, real = self.read(0, "one"), threading.Thread.start
        for spare in (0, 3):
            begun = []

            def start(thread):
                if thread.name == "checkpoint-reader":
                    if len(begun) == spare:
                        raise RuntimeError("can't start new thread")
                    begun.append(thread)
                real(thread)
            with patch.object(threading.Thread, "start", start):
                with patch.object(cp, "STORE", self.work.parent / f"turn {spare}"):
                    async with cp.around_turn("chat:one", str(self.big)) as event:
                        self.assertIsNotNone(event, "a reply without its undo")
                self.assertEqual(len(begun), spare)
                begun.clear()
                self.assertEqual(self.read(8, f"spare {spare}"), one)
            self.assertEqual(len(begun), spare)
            self.nobody_left()

    def nobody_left(self):
        """No reader is left, and nobody has the folder open (Windows refuses to rename one that somebody has)."""
        end = time.monotonic() + 5      # for a slow computer; one that waits for ever is still there then
        while (left := [t for t in threading.enumerate() if t.name == "checkpoint-reader"]) and time.monotonic() < end:
            time.sleep(0.02)
        self.assertEqual(left, [])
        self.big.rename(self.big.with_name("renamed")).rename(self.big)

    def test_readers_with_nothing_to_do_end_too(self):
        """They mostly wait here: every name is one the scan already knows, and the names come one by one."""
        with cp.confined_files.anchor(self.big) as opened:
            identity = opened.identity

        def names():
            end = time.monotonic() + 1.5
            for n in range(10 ** 9):
                if time.monotonic() > end:
                    return
                yield "part 1/deep 0/f015.txt"
                if n % 3 == 0:
                    time.sleep(0.0005)
        for n in range(8):
            with self.subTest(n=n):
                readers = cp._Readers(self.big, identity, lambda path: None, lambda: False, lambda name: True, 8)
                for _ in readers.ahead(names()):
                    pass
                readers.close()
                self.nobody_left()

    def test_every_reader_ends_however_the_reading_ends(self):
        real_file, real_object = cp._Walker.file, cp._object
        for n in range(2):
            with self.subTest("all names read", n=n):
                self.read(8, f"all {n}")
                self.nobody_left()
            with self.subTest("the limit reached", n=n), patch.object(cp, "MAX_TOTAL", 5_000):
                self.read(8, f"limit {n}")
                self.nobody_left()
            with self.subTest("Stop", n=n), patch.object(cp, "STORE", self.work.parent / f"stop {n}"):
                looks = iter(range(10_000))
                self.assertIsNone(cp._snapshot(self.big, interrupted=lambda: next(looks) > 150 + 40 * n))
                self.nobody_left()
            with self.subTest("an error nobody expects, in some readers", n=n):
                def breaks(walker, name):
                    if threading.current_thread().name == "checkpoint-reader" and "f1" in name and name.endswith("1.txt"):
                        raise RuntimeError("made up")
                    return real_file(walker, name)
                with patch.object(cp._Walker, "file", breaks), patch.object(threading, "excepthook", lambda args: None):
                    self.assertEqual(len(self.read(8, f"error {n}")[1]), 301)
                self.nobody_left()
            with self.subTest("the reading itself fails", n=n), patch.object(cp, "STORE", self.work.parent / f"fails {n}"):
                kept = iter(range(10_000))

                def fails(repo, kind, body):
                    if next(kept) > 60:
                        raise RuntimeError("made up")
                    return real_object(repo, kind, body)
                with patch.object(cp, "_object", fails), self.assertRaises(RuntimeError):
                    cp._snapshot(self.big)
                self.nobody_left()
            with self.subTest("no reader ever gets its turn", n=n):
                for _ in range(cp.READERS):     # other readings have every place, and keep them until this one is over
                    self.assertTrue(cp._reading.acquire(blocking=False))
                try:
                    self.assertEqual(len(self.read(8, f"no turn {n}")[1]), 301)
                    self.nobody_left()
                finally:
                    cp._reading.release(cp.READERS)

    def count(self):
        """How many files the readers hold open at the same time, slowed so that they overlap."""
        now, most, lock, real = [0], [0], threading.Lock(), cp._Walker.file

        @contextmanager
        def held(walker, name):
            with real(walker, name) as got:
                if threading.current_thread().name != "checkpoint-reader":
                    yield got
                    return
                with lock:
                    now[0] += 1
                    most[0] = max(most[0], now[0])
                try:
                    time.sleep(0.01)
                    yield got
                finally:
                    with lock:
                        now[0] -= 1
        self.start_patch(patch.object(cp._Walker, "file", held))
        self.start_patch(patch.object(cp, "_object", lambda repo, kind, body, real=cp._object: (time.sleep(0.003), real(repo, kind, body))[1]))
        return most

    def test_two_chats_together_have_no_more_readers_than_one(self):
        import shutil
        shutil.copytree(self.big, self.work.parent / "big two")
        most = self.count()
        threads = [threading.Thread(target=cp._snapshot, args=(folder,)) for folder in (self.big, self.work.parent / "big two")]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(60)
        self.assertEqual(most, [cp.READERS])

    def test_in_the_background_there_are_two(self):
        most = self.count()
        cp._run_scan(lambda: cp._snapshot(self.big, interrupted=lambda: False), threading.Event())
        self.assertEqual(most, [cp.READERS_BEHIND])

    def test_large_files_are_read_one_at_a_time_and_little_is_held(self):
        import tracemalloc
        folder = self.work.parent / "large"
        folder.mkdir()
        for n in range(24):
            (folder / f"{n}.bin").write_bytes(bytes([n]) * 3_000_000)
        with patch.object(cp, "MAX_FILE", 50 * 1024 * 1024):
            tracemalloc.start()
            try:
                files = cp._snapshot(folder)[1]
                peak = tracemalloc.get_traced_memory()[1]
            finally:
                tracemalloc.stop()
        self.assertEqual(len(files), 24)
        self.assertLess(peak, 64 * 1024 * 1024)

    async def test_stop_ends_the_readers_too(self):
        self.count()

        async def turn():
            async with cp.around_turn("chat:one", str(self.big)):
                self.fail("the reply was stopped")
        going = asyncio.create_task(turn())
        await self.until(lambda: any(t.name == "checkpoint-reader" for t in threading.enumerate()))
        started = time.monotonic()
        going.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await going
        self.assertLess(time.monotonic() - started, 1.5)
        self.assertEqual([t for t in threading.enumerate() if t.name == "checkpoint-reader"], [])

    def test_a_folder_read_before_has_no_readers(self):
        cp._snapshot(self.big)
        with patch.object(cp, "_Readers", side_effect=AssertionError("only a first reading")):
            cp._snapshot(self.big)


class TheLine(unittest.TestCase):
    def test_only_the_turn_whose_folder_it_is_says_so(self):
        from services import chat_live
        run = {"status": "processing", "turnId": "t", "revision": 1}
        with patch.dict(chat_live._runs, {"one": run}), patch.object(chat_live, "_broadcast") as sent:
            chat_live._reads_folder("one", run, "handoff:two", True)
            sent.assert_not_called()
            chat_live._reads_folder("one", run, "chat:one", True)
            self.assertEqual(sent.call_args.args[0]["changes"], {"readingFolder": True})
            chat_live._reads_folder("one", run, "chat:one", False)
            self.assertIs(sent.call_args.args[0]["changes"]["readingFolder"], False)
            run["status"] = "stopped"
            sent.reset_mock()
            chat_live._reads_folder("one", run, "chat:one", True)
            sent.assert_not_called()


if __name__ == "__main__":
    unittest.main()
