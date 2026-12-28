"""Focused tests for file checkpoints and rollback."""
import asyncio
from contextlib import ExitStack
import hashlib
import hmac
import json
import os
from pathlib import Path
import subprocess
import sys
import threading
import time
import unittest
import zlib
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import accounts, file_checkpoints as cp
from services import confined_files
_REAL_MAC_KEY = cp._mac_key  # the tests below patch it with a fixed key, except where they test it
from test_data_support import TestDataDirectory, make_test_directory_link, remove_test_directory_link


class FileCheckpointTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        fixture_dir = Path(__file__).resolve().parents[1] / "data"
        fixture_dir.mkdir(exist_ok=True)
        self.temp = TestDataDirectory("checkpoint-tests-")
        self.addCleanup(self.temp.cleanup)
        base = Path(self.temp.name)
        self.vault = base / "vault"
        self.repo = base / "source"
        self.work = base / "work"
        for folder in (self.vault, self.repo, self.work):
            folder.mkdir()
        (self.repo / ".git").write_text("test worktree marker")
        self.patches = [patch.object(cp, "STORE", base / "archive"),
                        patch.object(cp, "_mac_key", return_value=b"k" * 32),
                        patch.object(cp, "BASE_DIR", str(self.repo)),
                        patch.object(cp, "resolve_vault_dir", return_value=str(self.vault))]
        for item in self.patches:
            item.start()
            self.addCleanup(item.stop)

    def _write_event(self, folder, event_id, root, created, finished):
        record = {"id": event_id, "created": created, "finished": finished, "source": "chat:x", "status": "changed",
                  "roots": [{"path": root, "changes": [{"path": "a.md"}]}]}
        path = folder / f"{event_id}.json"
        path.write_text(json.dumps(record))
        return path

    def test_list_events_reads_each_record_once_until_it_changes(self):
        # 2026-12-08: every vault note open re-read all 1,492 records (170 MB) and froze the backend.
        folder = cp.store() / "events"
        folder.mkdir(parents=True)
        paths = {e: self._write_event(folder, e, root, created, finished) for e, root, created, finished in [
            ("a", "X", 1, 5), ("b", "X", 3, 8), ("c", "Y", 4, 6), ("d", "X", 10, 12)]}
        (folder / "broken.json").write_text("{not json")
        with patch.object(cp, "_read_event_file", wraps=cp._read_event_file) as reads:
            first = {e["id"]: e for e in cp.list_events()}
            self.assertEqual(reads.call_count, 5)
            self.assertEqual({k: v["overlap"] for k, v in first.items()}, {"a": True, "b": True, "c": False, "d": False},
                             "Overlap: another event on a shared root whose time span crosses this one")
            first["a"]["status"] = "edited by a caller"
            reads.reset_mock()
            again = {e["id"]: e for e in cp.list_events()}
            self.assertEqual(reads.call_count, 0, "Unchanged records, and the broken one, are not read again")
            self.assertEqual(again["a"]["status"], "changed", "A caller's edit never reaches the cache")
            stamp = paths["c"].stat().st_mtime_ns + 5_000_000_000
            self._write_event(folder, "c", "X", 4, 6)
            os.utime(paths["c"], ns=(stamp, stamp))
            reads.reset_mock()
            changed = {e["id"]: e for e in cp.list_events()}
            self.assertEqual(reads.call_count, 1)
            self.assertTrue(changed["c"]["overlap"], "The re-read record now shares root X with a and b")
            paths["d"].unlink()
            self.assertEqual({e["id"] for e in cp.list_events()}, {"a", "b", "c"})

    def test_capped_read_never_reserves_the_whole_limit(self):
        class Stream:
            def __init__(self, data):
                self.data, self.sizes = data, []

            def read(self, size):
                self.sizes.append(size)
                block, self.data = self.data[:size], self.data[size:]
                return block
        small = Stream(b"x" * 10)
        self.assertEqual(confined_files.read_capped(small, 256 * 1024 * 1024), b"x" * 10)
        self.assertLessEqual(max(small.sizes), confined_files.READ_CHUNK)
        big = Stream(b"y" * (3 * confined_files.READ_CHUNK))
        self.assertEqual(len(confined_files.read_capped(big, 2 * confined_files.READ_CHUNK)), 2 * confined_files.READ_CHUNK + 1,
                         "One byte past the limit, so the caller can tell the file is too large")

    async def test_git_objects_and_restore_added_modified_deleted_files(self):
        (self.vault / "changed.md").write_text("original\n")
        (self.work / "deleted.txt").write_text("remove me\n")
        async with cp.around_turn("chat:abc", str(self.work)):
            (self.vault / "changed.md").write_text("edited\n")
            (self.work / "deleted.txt").unlink()
            (self.repo / "added.py").write_text("print('new')\n")
        events = cp.list_events()
        self.assertEqual(len(events), 1)
        event = events[0]
        self.assertEqual(event["status"], "changed")
        self.assertEqual(len(event["roots"]), 3)
        full = cp.get_event(event["id"])
        self.assertIn("-original", full["roots"][0]["changes"][0]["diff"])
        vault_root = next(r for r in full["roots"] if r["path"] == str(self.vault))
        result = subprocess.run(["git", f"--git-dir={cp._repo(self.vault)}", "cat-file", "-t", vault_root["before"]],
                                capture_output=True, text=True, check=True)
        self.assertEqual(result.stdout.strip(), "commit")
        tree = subprocess.run(["git", f"--git-dir={cp._repo(self.vault)}", "ls-tree", "-r", vault_root["after"]],
                              capture_output=True, text=True, check=True)
        self.assertIn("changed.md", tree.stdout)
        choices = [{"root": root["path"], "path": change["path"]}
                   for root in full["roots"] for change in root["changes"]]
        with self.assertRaises(cp.Conflict):
            cp.restore(event["id"], choices + choices[:1])
        self.assertTrue((self.repo / "added.py").exists())
        self.assertEqual(len(cp.restore(event["id"], choices)), 3)
        self.assertEqual((self.vault / "changed.md").read_text(), "original\n")
        self.assertEqual((self.work / "deleted.txt").read_text(), "remove me\n")
        self.assertFalse((self.repo / "added.py").exists())
        reviewed = cp.get_event(event["id"])
        self.assertTrue(all(change["restored_at"] for root in reviewed["roots"] for change in root["changes"]))
        self.assertTrue(all(change["restore_state"] == "restored" for root in reviewed["roots"] for change in root["changes"]))
        with self.assertRaisesRegex(cp.Conflict, "Already restored"):
            cp.restore(event["id"], choices[:1])

    async def test_details_by_ids_match_each_detail_read_on_its_own(self):
        # A Forge chat reads every turn's checkpoint detail in one request (2026-12-18).
        import httpx
        from fastapi import FastAPI
        from core import middleware
        from routes import checkpoint_routes
        for text in ("one\n", "two\n"):
            async with cp.around_turn("chat:abc", str(self.work)):
                (self.vault / "changed.md").write_text(text)
        ids = [event["id"] for event in cp.list_events()]
        self.assertEqual(len(ids), 2)
        app = FastAPI(); app.include_router(checkpoint_routes.router)
        app.dependency_overrides[middleware.require_user] = lambda: "admin"
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://fixture") as client:
            single = [(await client.get("/api/file-checkpoints/" + i)).json() for i in ids]
            batched = (await client.get("/api/file-checkpoints", params={"ids": ",".join(ids + ids[:1] + ["missing"])})).json()
            self.assertEqual(batched, single)
            self.assertEqual(len((await client.get("/api/file-checkpoints")).json()), 2)

    async def test_a_bot_turn_watches_only_its_working_folder_never_the_app(self):
        # 100-bot scale test, 2026-11-10: every bot turn in a source checkout snapshotted the whole tree.
        data = Path(self.temp.name) / "appdata"
        (data / "agents" / "bot1").mkdir(parents=True)
        (self.repo / "app.py").write_text("print('app')\n")
        (self.vault / "note.md").write_text("note\n")
        with patch.object(cp, "DATA_DIR", str(data)):
            self.assertEqual(cp._roots(None, bot=True), [self.vault.resolve()])
            self.assertEqual(cp._roots(str(self.work), bot=True), [self.work.resolve()])
            for inside in (self.repo, data, data / "agents" / "bot1", self.repo.parent):
                self.assertEqual(cp._roots(str(inside), bot=True), [], inside)
            # The default vault lives in the data folder: still the bot's folder.
            default_vault = data / "accounts" / "local" / "vault"
            default_vault.mkdir(parents=True)
            with patch.object(cp, "resolve_vault_dir", return_value=str(default_vault)):
                self.assertEqual(cp._roots(None, bot=True), [default_vault.resolve()])
            # A person's own chat in a source checkout keeps watching the source, as before.
            self.assertIn(self.repo.resolve(), cp._roots(None))
            async with cp.around_turn("chat:bot", bot=True):
                (self.vault / "note.md").write_text("bot edit\n")
                (self.repo / "app.py").write_text("print('changed')\n")
            async with cp.around_turn("task:nothing", str(data), bot=True):
                pass
        events = cp.list_events()
        self.assertEqual(len(events), 1, "a turn with nothing to watch records no checkpoint")
        self.assertEqual([r["path"] for r in events[0]["roots"]], [str(self.vault.resolve())])
        self.assertEqual([c["path"] for c in events[0]["roots"][0]["changes"]], ["note.md"])

    def test_turns_writing_the_same_objects_at_once_lose_nothing(self):
        # Two turns snapshotting one folder write the same objects; on Windows the loser's replace failed with
        # WinError 5 and the file was dropped from its checkpoint (100-bot scale test, 2026-11-10).
        for n in range(20):
            (self.vault / f"n{n}.md").write_text(f"note {n}\n")
        real = os.replace

        def contended(src, dst):
            if "objects" in str(dst) and not os.path.exists(dst):
                with open(dst, "wb") as other:  # the other turn's identical object lands first
                    other.write(Path(src).read_bytes())
                raise PermissionError(5, "Access is denied")
            return real(src, dst)
        with patch.object(cp.os, "replace", contended), self.assertNoLogs("core.file_checkpoints", level="WARNING"):
            tree, manifest, skipped = cp._snapshot(self.vault.resolve())
        self.assertEqual(len(manifest), 20)
        self.assertEqual(skipped, [])
        self.assertEqual([p.name for p in Path(cp._repo(self.vault.resolve()) / "objects").rglob("tmp*")], [],
                         "no temp files are left behind")
        import concurrent.futures
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            events = list(pool.map(lambda _: cp._start("chat:many", None, True), range(8)))
        self.assertTrue(all(e and e["roots"][0]["before_skipped"] == [] for e in events))

    async def test_existing_restore_is_recognized_without_saved_status(self):
        async with cp.around_turn("chat:abc"):
            (self.vault / "note.md").write_text("test")
        event = cp.list_events()[0]
        (self.vault / "note.md").unlink()  # simulates a restore done by the earlier version
        reviewed = cp.get_event(event["id"])
        self.assertEqual(reviewed["roots"][0]["changes"][0]["restore_state"], "at_before")
        with self.assertRaisesRegex(cp.Conflict, "Already at previous state"):
            cp.restore(event["id"], [{"root": str(self.vault), "path": "note.md"}])

    async def test_partial_restore_leaves_other_files_available(self):
        async with cp.around_turn("chat:abc"):
            (self.vault / "first.md").write_text("one")
            (self.vault / "second.md").write_text("two")
        event = cp.list_events()[0]
        cp.restore(event["id"], [{"root": str(self.vault), "path": "first.md"}])
        changes = {c["path"]: c for c in cp.get_event(event["id"])["roots"][0]["changes"]}
        self.assertEqual(changes["first.md"]["restore_state"], "restored")
        self.assertEqual(changes["second.md"]["restore_state"], "available")

    async def test_later_edit_blocks_entire_selection(self):
        async with cp.around_turn("chat:abc"):
            (self.vault / "note.md").write_text("model wrote this")
            (self.repo / "file.py").write_text("model wrote this")
        event = cp.list_events()[0]
        (self.vault / "note.md").write_text("later edit")
        choices = [{"root": root["path"], "path": change["path"]}
                   for root in event["roots"] for change in root["changes"]]
        with self.assertRaises(cp.Conflict):
            cp.restore(event["id"], choices)
        self.assertTrue((self.repo / "file.py").exists())
        self.assertEqual((self.vault / "note.md").read_text(), "later edit")

    async def test_cancelled_turn_saves_after_image(self):
        with self.assertRaises(asyncio.CancelledError):
            async with cp.around_turn("chat:stopped"):
                (self.vault / "partial.md").write_text("partial")
                raise asyncio.CancelledError()
        event = cp.list_events()[0]
        self.assertEqual(event["status"], "changed")
        self.assertEqual(event["roots"][0]["changes"][0]["path"], "partial.md")

    async def test_oversize_is_reported_without_false_deletion(self):
        (self.vault / "large.bin").write_bytes(b"old")
        with patch.object(cp, "MAX_FILE", 4):
            async with cp.around_turn("chat:abc"):
                (self.vault / "large.bin").write_bytes(b"new content")
        event = cp.list_events()[0]
        vault = next(r for r in event["roots"] if r["path"] == str(self.vault))
        self.assertEqual(vault["changes"], [])
        self.assertEqual(vault["skipped"], ["large.bin"])

    def test_git_listing_does_not_inherit_stdin(self):
        subprocess.run(["git", "init", "-q", str(self.work)], check=True)
        (self.work / "tracked.md").write_text("x")
        seen = []
        real_popen = subprocess.Popen
        def recording(*args, **kwargs):
            seen.append(kwargs.get("stdin"))
            return real_popen(*args, **kwargs)
        with patch.object(cp.subprocess, "Popen", side_effect=recording):
            listed = cp._git_paths(self.work)
        self.assertEqual(listed, ["tracked.md"])
        self.assertEqual(seen, [subprocess.DEVNULL])

    def test_git_timeout_kills_the_whole_tree_and_falls_back_to_the_walk(self):
        # Stand-in for Git for Windows: a launcher whose child keeps the output pipes open.
        (self.repo / "kept.md").write_text("x")
        hang = [sys.executable, "-c",
                "import subprocess, sys, time; subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'], "
                "stdout=sys.stdout, stderr=sys.stderr); time.sleep(60)"]
        real_popen = subprocess.Popen
        def launcher(args, **kwargs):
            return real_popen(hang if args[0] == "git" else args, **kwargs)
        started = asyncio.get_event_loop().time()
        with patch.object(cp, "GIT_TIMEOUT", 1), patch.object(cp.subprocess, "Popen", side_effect=launcher):
            self.assertIsNone(cp._git_paths(self.repo))
            with confined_files.anchor(self.repo) as opened:
                files = list(cp._files(self.repo, opened, None))
        self.assertLess(asyncio.get_event_loop().time() - started, 20)
        self.assertIn("kept.md", files)


class _CacheCase(unittest.TestCase):
    """A work folder and an isolated store, with a stat-cache that trusts every stamp unless a test says not."""

    def setUp(self):
        fixture_dir = Path(__file__).resolve().parents[1] / "data"
        fixture_dir.mkdir(exist_ok=True)
        self.temp = TestDataDirectory("snapshot-tests-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve() / "work"
        self.root.mkdir()
        patcher = patch.object(cp, "STORE", Path(self.temp.name) / "archive")
        patcher.start()
        self.addCleanup(patcher.stop)
        self.enterContext(patch.object(cp, "_watches", {}))
        self.enterContext(patch.object(cp, "_mac_key", return_value=b"k" * 32))
        # Files written a moment ago have a fresh change time even after `age`. A negative window makes every
        # stamp settled; the tests of the racy rule restore the real one with `self.real_window()`.
        self.enterContext(patch.object(cp, "RACY_NS", -60_000_000_000))

    def real_window(self):
        return patch.object(cp, "RACY_NS", 2_000_000_000)

    def forged(self, file, usn=True):
        """Make `file` keep its change time (and its USN, unless `usn` is False) through an edit: stands in for
        an edit that no stamp shows."""
        with open(file, "rb") as stream:
            info = os.fstat(stream.fileno())
            original, journal, inode = cp._change_ns(stream, info), cp._usn(stream), info.st_ino
        real_change, real_usn = cp._change_ns, cp._usn
        change = patch.object(cp, "_change_ns", lambda stream, info: original if info.st_ino == inode else real_change(stream, info))
        number = patch.object(cp, "_usn", lambda stream: journal if os.fstat(stream.fileno()).st_ino == inode else real_usn(stream))
        stack = ExitStack()
        stack.enter_context(change)
        if usn:
            stack.enter_context(number)
        return stack

    def age(self, path, seconds=30):
        old = path.stat().st_mtime_ns - seconds * 1_000_000_000
        os.utime(path, ns=(old, old))

    def blob_writes(self):
        calls = []
        real = cp._object
        def counting(repo, kind, body):
            if kind == "blob":
                calls.append(1)
            return real(repo, kind, body)
        return calls, patch.object(cp, "_object", side_effect=counting)



class SnapshotCacheTests(_CacheCase):
    """Efficiency (E1): unchanged files are not read again; edits are still caught."""

    def test_second_snapshot_reuses_hashes_and_matches_first(self):
        for n in range(20):
            file = self.root / "dir" / f"f{n}.txt"
            file.parent.mkdir(exist_ok=True)
            file.write_text(f"body {n}")
            self.age(file)
        first = cp._snapshot(self.root)
        calls, hook = self.blob_writes()
        with hook:
            second = cp._snapshot(self.root)
        self.assertEqual(first, second)
        self.assertEqual(calls, [])

    def test_source_warmup_reuses_blobs_and_the_before_snapshot_picks_up_edits(self):
        (self.root / ".git").write_text("test worktree marker")
        kept = self.root / "kept.txt"
        kept.write_text("stays")
        self.age(kept)
        changed = self.root / "changed.txt"
        changed.write_text("at startup")
        self.age(changed)
        with patch.object(cp, "BASE_DIR", str(self.root)), patch.object(cp, "resolve_vault_dir", return_value=str(self.root)):
            cp.warm_source(threading.Event())
            self.assertFalse((cp.store() / "events").exists())
            changed.write_text("before turn")
            calls, hook = self.blob_writes()
            with hook:
                event = cp._start("chat:warm", None)
        self.assertEqual(calls, [1])
        blobs = event["roots"][0]["before_files"]
        self.assertEqual(cp._read_object(cp._repo(self.root), blobs["changed.txt"]), ("blob", b"before turn"))

    def test_send_during_warmup_reuses_disk_cache_and_takes_its_own_before_snapshot(self):
        (self.root / ".git").write_text("test worktree marker")
        for n in range(5):
            (self.root / f"f{n}.txt").write_text(f"body {n}")
            self.age(self.root / f"f{n}.txt")
        edited = self.root / "f0.txt"
        cp._snapshot(self.root)
        cp._watches.clear()
        warming, release = threading.Event(), threading.Event()
        real_files = cp._files
        def slow_files(root, opened, policy):
            if threading.current_thread().name == "warmup":
                warming.set()
                release.wait(5)
            return real_files(root, opened, policy)
        calls, hook = self.blob_writes()
        with patch.object(cp, "BASE_DIR", str(self.root)), patch.object(cp, "_files", slow_files), \
                patch.object(cp, "resolve_vault_dir", return_value=str(self.root)), hook:
            self.assertTrue(cp.claim_source_warmup())
            warm = threading.Thread(target=cp.warm_source, args=(threading.Event(),), name="warmup")
            warm.start()
            try:
                self.assertTrue(warming.wait(5))
                edited.write_text("edited during warmup")
                results = []
                turn = threading.Thread(target=lambda: results.append(cp._start("chat:early", None)))
                turn.start()
                turn.join(2)
                self.assertFalse(turn.is_alive(), "the send should finish while warmup is paused")
            finally:
                release.set()
                warm.join(5)
        self.assertEqual(calls, [1])
        before = results[0]["roots"][0]["before_files"]
        self.assertEqual(cp._read_object(cp._repo(self.root), before["f0.txt"]), ("blob", b"edited during warmup"))
        self.assertIsNone(cp._source_claim)

    def test_packaged_install_does_not_claim_a_warmup(self):
        with patch.object(cp, "BASE_DIR", str(self.root)):
            self.assertFalse(cp.claim_source_warmup())
        self.assertIsNone(cp._source_claim)

    def test_recent_edit_with_same_size_and_restored_mtime_is_still_seen(self):
        file = self.root / "note.txt"
        file.write_text("aaaa")
        stamp = file.stat().st_mtime_ns
        before = cp._snapshot(self.root)[1]["note.txt"]
        file.write_text("bbbb")
        os.utime(file, ns=(stamp, stamp))
        self.assertNotEqual(cp._snapshot(self.root)[1]["note.txt"], before)

    def test_edit_after_cached_snapshot_is_seen(self):
        file = self.root / "note.txt"
        file.write_text("aaaa")
        self.age(file)
        before = cp._snapshot(self.root)[1]["note.txt"]
        file.write_text("longer text")
        self.assertNotEqual(cp._snapshot(self.root)[1]["note.txt"], before)

    def test_cached_entry_with_missing_blob_is_read_again(self):
        file = self.root / "note.txt"
        file.write_text("keep me")
        self.age(file)
        oid = cp._snapshot(self.root)[1]["note.txt"]
        blob = cp._repo(self.root) / "objects" / oid[:2] / oid[2:]
        blob.unlink()
        self.assertEqual(cp._snapshot(self.root)[1]["note.txt"], oid)
        self.assertTrue(blob.exists())

    def test_disk_cache_survives_restart(self):
        file = self.root / "note.txt"
        file.write_text("keep me")
        self.age(file)
        first = cp._snapshot(self.root)
        cp._watches.clear()
        calls, hook = self.blob_writes()
        with hook:
            self.assertEqual(cp._snapshot(self.root), first)
        self.assertEqual(calls, [])

    def test_corrupt_disk_cache_is_ignored_and_replaced(self):
        file = self.root / "note.txt"
        file.write_text("keep me")
        self.age(file)
        first = cp._snapshot(self.root)
        cache = cp._repo(self.root) / "stat-cache"
        cache.write_bytes(cache.read_bytes()[:-1])
        cp._watches.clear()
        calls, hook = self.blob_writes()
        with hook:
            self.assertEqual(cp._snapshot(self.root), first)
            cp._watches.clear()
            self.assertEqual(cp._snapshot(self.root), first)
        self.assertEqual(len(calls), 1)

    def test_disk_cache_is_bound_to_the_store_and_root_identity(self):
        file = self.root / "note.txt"
        file.write_text("keep me")
        self.age(file)
        first = cp._snapshot(self.root)
        cache = cp._repo(self.root) / "stat-cache"
        other_root = self.root.with_name("other")
        other_root.mkdir()
        with confined_files.anchor(other_root) as opened:
            self.assertIsNone(cp._load_index(cache.parent, opened.identity))
        calls, hook = self.blob_writes()
        with hook, patch.object(cp, "STORE", self.root.with_name("other-account-archive")):
            self.assertEqual(cp._snapshot(self.root), first)
        self.assertEqual(calls, [1])

    def test_periodic_full_rehash_finds_an_edit_no_stamp_shows_while_idle(self):
        file = self.root / "note.txt"
        file.write_bytes(b"aaaa")
        self.age(file)
        stamp = file.stat().st_mtime_ns
        before = cp._snapshot(self.root)[1]["note.txt"]
        forged = self.forged(file)
        file.write_bytes(b"bbbb")
        os.utime(file, ns=(stamp, stamp))
        with forged:
            self.assertEqual(cp._snapshot(self.root)[1]["note.txt"], before)
            with patch.object(cp, "FULL_REHASH_SECONDS", 0):
                self.assertTrue(cp._refresh_due(threading.Event()))
            cp._watches.clear()
            after = cp._snapshot(self.root)[1]["note.txt"]
        self.assertEqual(cp.read_blob(self.root, after), b"bbbb")

    def test_an_edit_that_restores_size_and_mtime_is_seen_by_its_change_time(self):
        file = self.root / "note.txt"
        file.write_bytes(b"aaaa")
        self.age(file)
        stamp = file.stat().st_mtime_ns
        before = cp._snapshot(self.root)[1]["note.txt"]
        with open(file, "rb") as stream:
            if not cp._change_ns(stream, os.fstat(stream.fileno())):
                self.skipTest("this volume keeps no change time")
        time.sleep(0.02)
        file.write_bytes(b"bbbb")
        os.utime(file, ns=(stamp, stamp))
        self.assertNotEqual(cp._snapshot(self.root)[1]["note.txt"], before)

    def test_turn_snapshots_finish_while_periodic_rehash_is_paused(self):
        file = self.root / "note.txt"
        file.write_text("keep me")
        self.age(file)
        before = cp._snapshot(self.root)
        started, stop, release = threading.Event(), threading.Event(), threading.Event()
        real_files = cp._files

        def slow_files(root, opened, policy):
            if threading.current_thread().name == "rehash":
                started.set()
                release.wait(5)
            yield from real_files(root, opened, policy)

        with patch.object(cp, "FULL_REHASH_SECONDS", 0), patch.object(cp, "_files", slow_files):
            refresh = threading.Thread(target=cp.maintain, args=(stop, False), name="rehash")
            refresh.start()
            try:
                self.assertTrue(started.wait(5))
                results = []
                calls, hook = self.blob_writes()
                with hook:
                    turn = threading.Thread(target=lambda: results.append(cp._snapshot(self.root)))
                    turn.start()
                    turn.join(2)
                    self.assertFalse(turn.is_alive(), "the snapshot should finish while rehash is paused")
                self.assertEqual(results, [before])
                self.assertEqual(calls, [])
            finally:
                stop.set()
                release.set()
                refresh.join(5)
        self.assertFalse(refresh.is_alive())

    def test_turn_finishing_after_a_rehash_cannot_republish_old_hashes(self):
        file = self.root / "note.txt"
        file.write_bytes(b"aaaa")
        self.age(file)
        stamp = file.stat().st_mtime_ns
        before = cp._snapshot(self.root)
        forged = self.forged(file)
        file.write_bytes(b"bbbb")
        os.utime(file, ns=(stamp, stamp))
        # Force the turn to publish if it can, by adding another cache entry.
        extra = self.root / "extra.txt"
        extra.write_bytes(b"extra")
        self.age(extra)
        started, release = threading.Event(), threading.Event()
        real_files = cp._files

        def paused_files(*args):
            yield from real_files(*args)
            if threading.current_thread().name == "foreground":
                started.set()
                release.wait(5)

        results = []
        with forged, patch.object(cp, "_files", paused_files), patch.object(cp, "FULL_REHASH_SECONDS", 0):
            turn = threading.Thread(target=lambda: results.append(cp._snapshot(self.root)), name="foreground")
            turn.start()
            try:
                self.assertTrue(started.wait(5))
                self.assertTrue(cp._refresh_due(threading.Event()))
            finally:
                release.set()
                turn.join(5)
            self.assertEqual(results[0][1]["note.txt"], before[1]["note.txt"])
            cp._watches.clear()
            after = cp._snapshot(self.root)[1]["note.txt"]
        self.assertEqual(cp.read_blob(self.root, after), b"bbbb")

    def test_deleted_file_leaves_manifest_and_unlisted_names_are_dropped(self):
        for name in ("a.txt", "b.txt"):
            (self.root / name).write_text(name)
            self.age(self.root / name)
        cp._snapshot(self.root)
        (self.root / "b.txt").unlink()
        manifest = cp._snapshot(self.root)[1]
        self.assertEqual(list(manifest), ["a.txt"])
        self.assertEqual(list(cp._watches[cp._repo(self.root)].index.entries), ["a.txt"])

    def test_total_limit_skips_the_same_files_cached_or_not(self):
        for name in ("a.txt", "b.txt", "c.txt"):
            (self.root / name).write_text("x" * 100)
            self.age(self.root / name)
        with patch.object(cp, "MAX_TOTAL", 250):
            first = cp._snapshot(self.root)
            second = cp._snapshot(self.root)
        self.assertEqual(first, second)
        self.assertEqual(len(first[2]), 1)

    def test_symlinked_folder_and_escape_are_skipped(self):
        outside = Path(self.temp.name) / "outside"
        outside.mkdir()
        (outside / "secret.txt").write_text("nope")
        (self.root / "ok.txt").write_text("ok")
        try:
            os.symlink(outside, self.root / "link", target_is_directory=True)
        except (OSError, NotImplementedError):
            self.skipTest("symlinks not permitted here")
        for _ in range(2):
            self.assertEqual(list(cp._snapshot(self.root)[1]), ["ok.txt"])

    def test_snapshot_validates_the_file_after_a_directory_swap(self):
        outside = self.root.parent / "outside"
        outside.mkdir()
        (outside / "readme.txt").write_text("outside")
        inside = self.root / "nested"
        inside.mkdir()
        (inside / "readme.txt").write_text("inside")
        moved = self.root / "saved"
        probe = self.root / "probe"
        can_link = make_test_directory_link(probe, outside)
        if can_link:
            remove_test_directory_link(probe)

        def names(*_):
            if can_link:
                inside.rename(moved)
                self.assertTrue(make_test_directory_link(inside, outside))
            yield "nested/readme.txt"

        try:
            with patch.object(cp, "_files", side_effect=names):
                if can_link:
                    self.assertEqual(cp._snapshot(self.root)[1], {})
                    self.assertTrue(moved.exists())
                else:
                    real_open = confined_files._open_child

                    def blocked(stack, parent, name, directory, *args):
                        if name == "nested":
                            raise ValueError("Linked directory")
                        return real_open(stack, parent, name, directory, *args)

                    with patch.object(confined_files, "_open_child", side_effect=blocked):
                        self.assertEqual(cp._snapshot(self.root)[1], {})
        finally:
            if moved.exists():
                remove_test_directory_link(inside)

    def test_blob_lookup_is_read_only_and_rejects_inflation_past_the_cap(self):
        with self.assertRaises(FileNotFoundError):
            cp.read_blob(self.root, "a" * 40, cap=1024)
        self.assertFalse(cp.store().exists())
        oid = "a" * 40
        repo = cp._repo(self.root)
        blob = repo / "objects" / oid[:2] / oid[2:]
        blob.parent.mkdir(parents=True)
        blob.write_bytes(zlib.compress(b"blob 2000000\0" + b"x" * 2_000_000))
        with self.assertRaises(cp.ObjectTooLarge):
            cp.read_blob(self.root, oid, cap=1024)

    def test_warm_snapshot_of_many_files_reads_nothing_and_is_fast(self):
        for n in range(600):
            file = self.root / f"d{n % 10}" / f"f{n}.txt"
            file.parent.mkdir(exist_ok=True)
            file.write_text(f"body {n}")
            self.age(file)
        cp._snapshot(self.root)
        calls, hook = self.blob_writes()
        started = time.perf_counter()
        with hook:
            cp._snapshot(self.root)
        elapsed = time.perf_counter() - started
        self.assertEqual(calls, [])
        self.assertLess(elapsed, 1.5, f"warm snapshot of 600 files took {elapsed:.2f}s")

    def test_start_and_finish_share_the_cache(self):
        vault = self.root / "vault"
        vault.mkdir()
        (vault / "n.md").write_text("one")
        self.age(vault / "n.md")
        with patch.object(cp, "resolve_vault_dir", return_value=str(vault)),              patch.object(cp, "BASE_DIR", str(self.root / "nosource")):
            event = cp._start("chat:x", None)
            calls, hook = self.blob_writes()
            with hook:
                cp._finish(event)
        self.assertEqual(calls, [])
        self.assertEqual(event["status"], "unchanged")


class ReviewFixTests(_CacheCase):
    """The nine review findings of fix/checkpoint-speed, one group of tests each."""

    def one_file(self, text="aaaa", name="note.txt"):
        file = self.root / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text)
        self.age(file)
        return file

    def index_path(self):
        return cp._repo(self.root, create=False) / "stat-cache"

    def signed(self, data, key=b"k" * 32):
        body = json.dumps(data, separators=(",", ":")).encode()
        return hmac.new(key, body, hashlib.sha256).hexdigest().encode() + b"\n" + body

    def turn_patches(self):
        return (patch.object(cp, "resolve_vault_dir", return_value=str(self.root)),
                patch.object(cp, "BASE_DIR", str(self.root / "nosource")))

    def changed_event(self, name="note.txt"):
        file = self.one_file("original", name)
        first, second = self.turn_patches()
        with first, second:
            event = cp._start("chat:turn", None)
            file.write_text("edited!!")
            cp._finish(event)
        return cp.list_events()[0]["id"], file

    # Finding 1: a refresh during a turn must not turn a no-op turn into an undo of an earlier edit.
    def test_a_refresh_during_a_turn_cannot_make_a_noop_turn_undo_an_earlier_edit(self):
        file = self.one_file("aaaa")
        stamp = file.stat().st_mtime_ns
        cp._snapshot(self.root)  # the index says A
        forged = self.forged(file)
        file.write_text("bbbb")  # an earlier edit: same size, and nothing stamps it
        os.utime(file, ns=(stamp, stamp))
        first, second = self.turn_patches()
        with forged, first, second:
            event = cp._start("chat:noop", None)  # the before-image comes from the stale cache: A
            with patch.object(cp, "FULL_REHASH_SECONDS", 0):
                self.assertTrue(cp._refresh_due(threading.Event()))  # the re-read publishes B during the turn
            cp._finish(event)
        info = event["roots"][0]
        self.assertEqual(info["changes"], [], "the turn changed nothing, so it has nothing to undo")
        self.assertIn("note.txt", info["before_skipped"])
        self.assertEqual(event["status"], "unchanged")
        self.assertEqual(file.read_text(), "bbbb")

    # Finding 2: the file-to-blob mapping is authenticated, and entries are validated strictly.
    def test_a_rewritten_index_with_a_recomputed_checksum_is_not_trusted(self):
        self.one_file("keep me")
        self.one_file("other body", "other.txt")
        manifest = cp._snapshot(self.root)[1]
        path = self.index_path()
        data = json.loads(path.read_bytes().split(b"\n", 1)[1])
        data[5]["note.txt"][6] = manifest["other.txt"]  # another file's blob, which exists in the store
        body = json.dumps(data, separators=(",", ":")).encode()
        for line in (hashlib.sha256(body).hexdigest().encode(),  # the unkeyed checksum an attacker can compute
                     hmac.new(b"x" * 32, body, hashlib.sha256).hexdigest().encode()):  # a key from elsewhere
            path.write_bytes(line + b"\n" + body)
            cp._watches.clear()
            self.assertIsNone(cp._load_index(path.parent, data[1]))
            self.assertEqual(cp._snapshot(self.root)[1], manifest, "the real bytes are read, not the forged blob")

    def test_malformed_entries_with_a_valid_mac_are_a_cache_miss_not_a_crash(self):
        self.one_file("keep me")
        manifest = cp._snapshot(self.root)[1]
        path = self.index_path()
        good = json.loads(path.read_bytes().split(b"\n", 1)[1])
        identity = good[1]

        def variant(change):
            data = json.loads(json.dumps(good))
            change(data)
            return data

        bad = [variant(lambda d: d[5]["note.txt"].__setitem__(6, None)),
               variant(lambda d: d[5]["note.txt"].__setitem__(6, 7)),
               variant(lambda d: d[5]["note.txt"].__setitem__(6, "A" * 40)),
               variant(lambda d: d[5]["note.txt"].__setitem__(6, "z" * 40)),
               variant(lambda d: d[5]["note.txt"].__setitem__(0, -1)),
               variant(lambda d: d[5]["note.txt"].__setitem__(1, True)),
               variant(lambda d: d[5]["note.txt"].__setitem__(1, "1")),
               variant(lambda d: d[5].__setitem__("note.txt", [1, 2, 3])),
               variant(lambda d: d[5].__setitem__("", d[5]["note.txt"])),
               variant(lambda d: d.__setitem__(5, [])),
               variant(lambda d: d[5]["note.txt"].__setitem__(3, -5)),
               variant(lambda d: d.__setitem__(4, "yes")),
               variant(lambda d: d.__setitem__(3, "now")),
               variant(lambda d: d.__setitem__(2, "another-repo"))]
        for data in bad:
            path.write_bytes(self.signed(data))
            cp._watches.clear()
            self.assertIsNone(cp._load_index(path.parent, identity), data)
            self.assertEqual(cp._snapshot(self.root)[1], manifest)  # creating a checkpoint still works
        path.write_bytes(self.signed(good))
        self.assertIsNotNone(cp._load_index(path.parent, identity))

    def test_the_mac_key_is_derived_from_the_install_key_outside_the_store(self):
        from core import secret_storage
        key_file = os.path.join(self.temp.name, "install", ".secret_key")
        with patch.object(secret_storage, "_KEY_FILE", key_file), patch.object(secret_storage, "_fernet", None),                 patch.object(cp, "_mac_cache", None), patch.object(cp, "_mac_failed", False):
            self.assertIsNone(_REAL_MAC_KEY(), "a turn never makes the key file")
            self.assertFalse(os.path.exists(key_file))
            key = _REAL_MAC_KEY(create=True)  # maintenance does
            self.assertEqual(key, _REAL_MAC_KEY())
            with open(key_file, "rb") as stream:
                install_key = stream.read()
            self.assertEqual(key, hmac.new(install_key, b"kairos/file-checkpoints-stat-cache", hashlib.sha256).digest())
            self.assertEqual(len(key), 32)
            self.assertNotIn(install_key.strip(), key)  # a derived key, never the install key itself
        self.assertFalse(Path(key_file).is_relative_to(cp.store()), "the key lives outside the checkpoint store")

    def test_without_a_key_nothing_is_persisted_or_trusted(self):
        self.one_file("keep me")
        with patch.object(cp, "_mac_key", return_value=None):
            first = cp._snapshot(self.root)
            self.assertFalse(self.index_path().exists())
            cp._watches.clear()
            self.assertEqual(cp._snapshot(self.root), first)

    # Finding 3: no link below the store's trusted folder is followed, by a turn or by maintenance.
    def test_a_junction_in_place_of_repos_is_never_followed_or_written_through(self):
        self.one_file("keep me")
        victim = Path(self.temp.name) / "victim-store"
        mine = cp.store()
        with patch.object(cp, "STORE", victim):
            cp._snapshot(self.root)
            victim_repo = cp._repo(self.root, create=False)
            before = {p: p.read_bytes() for p in victim.rglob("*") if p.is_file()}
        cp._snapshot(self.root)
        watch = cp._watches[cp._repo(self.root, create=False)]
        (mine / "repos").rename(mine / "repos-real")
        if not make_test_directory_link(mine / "repos", victim / "repos"):
            self.skipTest("directory links not permitted here")
        self.addCleanup(lambda: remove_test_directory_link(mine / "repos") if os.path.lexists(mine / "repos") else None)
        with self.assertRaises(ValueError):
            cp._repo(self.root, create=False)
        with self.assertRaises(ValueError):
            cp._snapshot(self.root)
        watch.generation += 1
        cp._save_index(watch.repo, watch)  # a pending save through the watch
        with patch.object(cp, "FULL_REHASH_SECONDS", 0):
            cp._refresh_due(threading.Event())  # and a maintenance pass
        after = {p: p.read_bytes() for p in victim.rglob("*") if p.is_file()}
        self.assertEqual(after, before, f"the other store changed: {victim_repo}")

    def test_an_events_folder_that_is_a_link_is_not_followed(self):
        self.changed_event()
        victim = Path(self.temp.name) / "victim-events"
        victim.mkdir()
        events = cp.store() / "events"
        events.rename(cp.store() / "events-real")
        if not make_test_directory_link(events, victim):
            self.skipTest("directory links not permitted here")
        self.addCleanup(lambda: remove_test_directory_link(events))
        self.assertEqual(cp.list_events(), [])
        with self.assertRaises(ValueError):
            cp._save({"id": "a" * 32})
        self.assertEqual(list(victim.iterdir()), [])

    # Finding 4: restore keeps its root and parents open, resolves nothing, and applies the privacy policy.
    def test_restore_creates_a_removed_folder_again_and_restores_exactly(self):
        nested = self.one_file("original text", "sub/deep/inner.txt")
        first, second = self.turn_patches()
        with first, second:
            event = cp._start("chat:remove", None)
            import shutil
            shutil.rmtree(self.root / "sub")
            cp._finish(event)
            event_id = cp.list_events()[0]["id"]
            cp.restore(event_id, [{"root": str(self.root), "path": "sub/deep/inner.txt"}])
        self.assertEqual(nested.read_text(), "original text")

    def test_restore_refuses_a_root_moved_into_another_accounts_folder_behind_a_junction(self):
        event_id, file = self.changed_event()
        accounts_root = Path(self.temp.name) / "accounts"
        moved = accounts_root / "someone-else" / "work"
        moved.parent.mkdir(parents=True)
        with patch.object(accounts, "ACCOUNTS_DIR", str(accounts_root)):
            original = self.root
            original.rename(moved)
            if not make_test_directory_link(original, moved):
                original_back = moved.rename(original)
                self.skipTest("directory links not permitted here")
            try:
                with self.assertRaises(cp.Conflict):
                    cp.restore(event_id, [{"root": str(original), "path": "note.txt"}])
                self.assertEqual((moved / "note.txt").read_text(), "edited!!", "nothing was written through the link")
                reviewed = cp.get_event(event_id)
                self.assertEqual(reviewed["roots"][0]["changes"][0]["restore_state"], "changed_since")
            finally:
                remove_test_directory_link(original)
                moved.rename(original)

    def test_restore_applies_the_privacy_policy_to_the_root(self):
        event_id, file = self.changed_event()
        accounts_root = Path(self.temp.name) / "accounts"
        moved = accounts_root / "someone-else" / "work"
        moved.parent.mkdir(parents=True)
        event_file = cp._event_path(event_id)
        data = json.loads(event_file.read_text())
        self.root.rename(moved)
        self.addCleanup(lambda: moved.rename(self.root) if moved.exists() else None)
        data["roots"][0]["path"] = str(moved)
        event_file.write_text(json.dumps(data))
        with patch.object(accounts, "ACCOUNTS_DIR", str(accounts_root)):
            with self.assertRaises(cp.Conflict):
                cp.restore(event_id, [{"root": str(moved), "path": "note.txt"}])
        self.assertEqual((moved / "note.txt").read_text(), "edited!!")

    def test_restore_checks_every_file_before_it_writes_any(self):
        event_id, file = self.changed_event()
        other = self.one_file("second", "second.txt")
        first, second = self.turn_patches()
        with first, second:
            event = cp._start("chat:two", None)
            file.write_text("again!!!")
            other.write_text("changed")
            cp._finish(event)
            two = cp.list_events()[0]["id"]
        other.write_text("someone else edited this")
        with self.assertRaises(cp.Conflict):
            cp.restore(two, [{"root": str(self.root), "path": "note.txt"},
                             {"root": str(self.root), "path": "second.txt"}])
        self.assertEqual(file.read_text(), "again!!!")

    # Finding 5: a publication that overlaps a save is written, and shutdown drains what is pending.
    def test_a_publication_that_overlaps_a_save_is_written_when_the_save_ends(self):
        self.one_file("keep me")
        cp._snapshot(self.root)
        repo = cp._repo(self.root, create=False)
        watch = cp._watches[repo]
        base = watch.index
        older = cp._Index(base.verified_ns + 1, dict(base.entries))
        newer = cp._Index(base.verified_ns + 2, dict(base.entries))
        inside, gate = threading.Event(), threading.Event()
        real = cp._write_index

        def slow(repo_, watch_, index):
            if not inside.is_set():
                inside.set()
                gate.wait(5)
            return real(repo_, watch_, index)

        with patch.object(cp, "_write_index", slow):
            with cp._cache_lock:
                watch.index, watch.generation = older, watch.generation + 1
            saver = threading.Thread(target=cp._save_index, args=(repo, watch))
            saver.start()
            self.assertTrue(inside.wait(5))
            with cp._cache_lock:
                watch.index, watch.generation = newer, watch.generation + 1
            started = time.monotonic()
            cp._save_index(repo, watch)  # a foreground snapshot does not wait for the write under way
            self.assertLess(time.monotonic() - started, 1)
            gate.set()
            saver.join(5)
        self.assertEqual(cp._load_index(repo, watch.identity).verified_ns, newer.verified_ns)

    def test_shutdown_writes_the_index_still_pending(self):
        self.one_file("keep me")
        cp._snapshot(self.root)
        repo = cp._repo(self.root, create=False)
        watch = cp._watches[repo]
        newer = cp._Index(watch.index.verified_ns + 5, dict(watch.index.entries))
        with cp._cache_lock:
            watch.index, watch.generation = newer, watch.generation + 1
        stop = threading.Event()
        worker = threading.Thread(target=cp.maintain, args=(stop, False))
        worker.start()
        stop.set()
        worker.join(10)
        self.assertFalse(worker.is_alive())
        self.assertEqual(cp._load_index(repo, watch.identity).verified_ns, newer.verified_ns)

    # Finding 6: loading the index is confined and bounded, and anything odd is a cache miss.
    def test_a_hostile_index_file_is_a_cache_miss(self):
        self.one_file("keep me")
        cp._snapshot(self.root)
        path = self.index_path()
        good = path.read_bytes()
        identity = json.loads(good.split(b"\n", 1)[1])[1]
        self.assertIsNotNone(cp._load_index(path.parent, identity))
        with patch.object(cp, "INDEX_MAX_BYTES", len(good) - 1):
            self.assertIsNone(cp._load_index(path.parent, identity))
        with patch.object(cp, "INDEX_MAX_ENTRIES", 0):
            self.assertIsNone(cp._load_index(path.parent, identity))
        path.write_bytes(self.signed(None)[:-4] + b"[" * 100_000)  # deeply nested JSON, wrong MAC anyway
        self.assertIsNone(cp._load_index(path.parent, identity))
        deep = b"[" * 100_000 + b"]" * 100_000
        path.write_bytes(hmac.new(b"k" * 32, deep, hashlib.sha256).hexdigest().encode() + b"\n" + deep)
        self.assertIsNone(cp._load_index(path.parent, identity))
        path.unlink()
        path.mkdir()  # a folder where the file belongs
        self.assertIsNone(cp._load_index(path.parent, identity))
        path.rmdir()
        big = Path(self.temp.name) / "big.bin"
        big.write_bytes(good)
        try:
            os.symlink(big, path)
        except (OSError, NotImplementedError):
            return
        self.assertIsNone(cp._load_index(path.parent, identity), "a link in place of the cache is not opened")

    @unittest.skipUnless(hasattr(os, "mkfifo"), "needs POSIX named pipes")
    def test_a_fifo_in_place_of_the_index_does_not_hold_the_snapshot(self):
        self.one_file("keep me")
        cp._snapshot(self.root)
        path = self.index_path()
        identity = json.loads(path.read_bytes().split(b"\n", 1)[1])[1]
        path.unlink()
        os.mkfifo(path)
        results = []
        reader = threading.Thread(target=lambda: results.append(cp._load_index(path.parent, identity)), daemon=True)
        reader.start()
        reader.join(5)
        self.assertFalse(reader.is_alive())
        self.assertEqual(results, [None])

    # Finding 7: a deleted account's watches end, and eligibility never seeds a vault.
    def test_a_deleted_accounts_watch_is_dropped_without_a_scan(self):
        self.one_file("keep me")
        cp._snapshot(self.root)
        repo = cp._repo(self.root, create=False)
        with patch("core.accounts.all_accounts", return_value=["someone-else"]), \
                patch.object(cp, "FULL_REHASH_SECONDS", 0), patch.object(cp, "_snapshot") as scan:
            self.assertTrue(cp._refresh_due(threading.Event()))
        scan.assert_not_called()
        self.assertNotIn(repo, cp._watches)

    def test_eligibility_uses_the_vault_choice_without_seeding_anything(self):
        self.one_file("keep me")
        cp._snapshot(self.root)
        repo = cp._repo(self.root, create=False)
        elsewhere = Path(self.temp.name) / "never-created-vault"
        with patch("core.accounts.has_machine_access", return_value=False), \
                patch.object(cp, "resolve_vault_dir", side_effect=AssertionError("seeded a vault")), \
                patch("core.vault.chosen_vault_dir", return_value=str(elsewhere)), \
                patch.object(cp, "FULL_REHASH_SECONDS", 0), patch.object(cp, "_snapshot") as scan:
            cp._refresh_due(threading.Event())
        scan.assert_not_called()
        self.assertIn(repo, cp._watches, "the watch stays; the account may be granted access again")
        self.assertFalse(elsewhere.exists())
        with patch("core.accounts.has_machine_access", return_value=False), \
                patch("core.vault.chosen_vault_dir", return_value=str(self.root)), \
                patch.object(cp, "FULL_REHASH_SECONDS", 0), patch.object(cp, "_snapshot") as scan:
            cp._refresh_due(threading.Event())
        scan.assert_called_once()  # the account's own vault is eligible without machine access

    # Finding 8: a turn that takes over a cold warmup reuses what the warmup had already read.
    def test_a_turn_during_a_cold_warmup_reuses_what_the_warmup_read(self):
        (self.root / ".git").write_text("test worktree marker")
        for n in range(40):
            self.age(self.one_file(f"body {n}", f"f{n}.txt"))
        warming, release = threading.Event(), threading.Event()
        real_files = cp._files

        def paused(root, opened, policy):
            for index, name in enumerate(real_files(root, opened, policy)):
                if index == 25 and threading.current_thread().name == "warmup":
                    warming.set()
                    release.wait(5)
                yield name

        reads = {}
        real_object = cp._object

        def counting(repo, kind, body):
            if kind == "blob":
                name = threading.current_thread().name
                reads[name] = reads.get(name, 0) + 1
            return real_object(repo, kind, body)

        with patch.object(cp, "BASE_DIR", str(self.root)), patch.object(cp, "_files", paused), \
                patch.object(cp, "PARTIAL_FIRST", 8), patch.object(cp, "_object", counting), \
                patch.object(cp, "resolve_vault_dir", return_value=str(self.root)):
            self.assertTrue(cp.claim_source_warmup())
            warm = threading.Thread(target=cp.warm_source, args=(threading.Event(),), name="warmup")
            warm.start()
            results = []
            turn = threading.Thread(target=lambda: results.append(cp._start("chat:early", None)), name="turn")
            try:
                self.assertTrue(warming.wait(5))
                turn.start()
                turn.join(10)
                self.assertFalse(turn.is_alive(), "the send finishes while the warmup is paused")
            finally:
                release.set()
                warm.join(5)
        self.assertLess(reads["turn"], 40, "the turn reread the whole tree")
        self.assertLessEqual(reads["turn"], 40 - 16)
        before = results[0]["roots"][0]["before_files"]
        self.assertEqual(len(before), 40)
        self.assertEqual(cp.read_blob(self.root, before["f7.txt"]), b"body 7")
        index = cp._watches[cp._repo(self.root, create=False)].index
        self.assertFalse(index.partial)
        self.assertEqual(len(index.entries), 40)
        self.assertIsNone(cp._source_claim)

    def test_the_vault_is_read_ahead_of_the_first_turn_which_then_reads_nothing(self):
        # 2026-12-22: the first message waited over 20 s while 1,500 notes were read for the first time.
        for n in range(12):
            self.age(self.one_file(f"body {n}", f"f{n}.txt"))
        stop = threading.Event()
        with patch("core.vault.chosen_vault_dir", return_value=str(self.root)), \
                patch.object(cp, "resolve_vault_dir", return_value=str(self.root)), \
                patch.object(cp, "BASE_DIR", self.temp.name), patch.object(cp, "VAULT_WARM_DELAY", 0):
            worker = threading.Thread(target=cp.maintain, args=(stop, False, True))
            worker.start()
            try:
                deadline = time.monotonic() + 10
                while not any(w.index and not w.index.partial for w in list(cp._watches.values())):
                    self.assertLess(time.monotonic(), deadline, "the vault was never read")
                    time.sleep(0.01)
                calls, hook = self.blob_writes()
                with hook:
                    event = cp._start("chat:first", None)
            finally:
                stop.set()
                worker.join(10)
        self.assertEqual(calls, [])
        self.assertEqual(len(event["roots"][0]["before_files"]), 12)
        self.assertEqual(cp._vault_claims, {})

    def test_the_vault_waits_for_the_window_but_the_source_does_not(self):
        # 2026-12-22: read at once the vault slowed the window opening; a source made to wait slowed the first message.
        order, source_read, stop = [], threading.Event(), threading.Event()
        with patch.object(cp, "BASE_DIR", self.temp.name), patch.object(cp, "VAULT_WARM_DELAY", 60), \
                patch.object(cp, "warm_source", side_effect=lambda _stop: (order.append("source"), source_read.set())), \
                patch.object(cp, "warm_vaults", side_effect=lambda _stop: order.append("vault")):
            worker = threading.Thread(target=cp.maintain, args=(stop, True, True))
            worker.start()
            try:
                self.assertTrue(source_read.wait(10), "the source waited for the vault's delay")
            finally:
                stop.set()
                worker.join(10)
        self.assertFalse(worker.is_alive())
        self.assertEqual(order, ["source"])

    def test_a_turn_takes_over_from_the_vault_being_read_ahead(self):
        for n in range(40):
            self.age(self.one_file(f"body {n}", f"f{n:02}.txt"))
        warming, release = threading.Event(), threading.Event()
        real_files, warm_thread, after = cp._files, [], []

        def paused(root, opened, policy):
            mine = not warm_thread
            if mine:
                warm_thread.append(threading.current_thread())
            for index, name in enumerate(real_files(root, opened, policy)):
                if mine and index == 25:
                    warming.set()
                    release.wait(5)
                elif mine and index > 25:
                    after.append(name)
                yield name

        with patch("core.vault.chosen_vault_dir", return_value=str(self.root)), patch.object(cp, "_files", paused), \
                patch.object(cp, "PARTIAL_FIRST", 8):
            warm = threading.Thread(target=cp.warm_vaults, args=(threading.Event(),))
            warm.start()
            try:
                self.assertTrue(warming.wait(5))
                calls, hook = self.blob_writes()
                with hook:
                    manifest = cp._snapshot(self.root)[1]  # a turn: it is not held up, and keeps what was read
            finally:
                release.set()
                warm.join(5)
        self.assertEqual(len(manifest), 40)
        self.assertLessEqual(len(calls), 40 - 16)
        self.assertEqual(after, [], "the reading ahead stops once a turn has started")

    def test_a_small_file_is_read_at_its_own_size(self):
        # 2026-12-26: each file was read with room for the 50 MB limit, 8 ms a file: 6,000 files took over a minute.
        import tracemalloc
        for n in range(5):
            self.one_file(f"body {n}", f"f{n}.txt")
        cp._snapshot(self.root)      # what the first pass loads is not counted
        for n in range(5):
            self.one_file(f"new body {n}", f"f{n}.txt")
        tracemalloc.start()
        try:
            manifest = cp._snapshot(self.root)[1]
            peak = tracemalloc.get_traced_memory()[1]
        finally:
            tracemalloc.stop()
        self.assertEqual(cp.read_blob(self.root, manifest["f3.txt"]), b"new body 3")
        self.assertLess(peak, 8 * 1024 * 1024)

    def test_reading_ahead_makes_no_vault(self):
        missing = Path(self.temp.name) / "no-vault-yet"
        with patch("core.vault.chosen_vault_dir", return_value=str(missing)):
            cp.warm_vaults(threading.Event())
        self.assertFalse(missing.exists())
        self.assertEqual(cp._watches, {})

    def test_a_stopped_cold_pass_keeps_what_it_read_for_the_next_pass(self):
        for n in range(12):
            self.age(self.one_file(f"body {n}", f"f{n}.txt"))
        count = []
        real_files = cp._files

        def counting(root, opened, policy):
            for name in real_files(root, opened, policy):
                count.append(name)
                yield name

        with patch.object(cp, "_files", counting):
            self.assertIsNone(cp._snapshot(self.root, interrupted=lambda: len(count) > 8))
        index = cp._watches[cp._repo(self.root, create=False)].index
        self.assertTrue(index.partial)
        self.assertGreaterEqual(len(index.entries), 8)
        calls, hook = self.blob_writes()
        with hook:
            manifest = cp._snapshot(self.root)[1]
        self.assertEqual(len(manifest), 12)
        self.assertLessEqual(len(calls), 12 - len(index.entries))

    # Finding 9: a stop reaches Git, and a scan stuck in the filesystem cannot hold shutdown.
    def test_a_stop_ends_the_git_listing_and_reaps_it(self):
        (self.root / ".git").write_text("test worktree marker")
        hang = [sys.executable, "-c",
                "import subprocess, sys, time; subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'], "
                "stdout=sys.stdout, stderr=sys.stderr); time.sleep(60)"]
        real_popen = subprocess.Popen
        started = []

        def launcher(args, **kwargs):
            process = real_popen(hang if args[0] == "git" else args, **kwargs)
            started.append(process)
            return process

        stop = threading.Event()
        timer = threading.Timer(0.5, stop.set)
        timer.start()
        began = time.monotonic()
        with patch.object(cp.subprocess, "Popen", side_effect=launcher):
            self.assertIsNone(cp._snapshot(self.root, interrupted=stop.is_set))
        timer.join()
        self.assertLess(time.monotonic() - began, 15, "the stop waited out Git's 20 second timeout")
        self.assertIsNotNone(started[0].poll(), "Git was killed and reaped")

    def test_a_scan_stuck_in_the_filesystem_is_abandoned_at_shutdown(self):
        stop, block = threading.Event(), threading.Event()
        timer = threading.Timer(0.3, stop.set)
        timer.start()
        began = time.monotonic()
        try:
            with patch.object(cp, "SCAN_GRACE", 0.3):
                self.assertIsNone(cp._run_scan(lambda: block.wait(30) and "late", stop))
        finally:
            block.set()
            timer.join()
        self.assertLess(time.monotonic() - began, 5)

    def test_a_finished_scan_returns_its_result_and_its_error(self):
        self.assertEqual(cp._run_scan(lambda: "done", threading.Event()), "done")
        with self.assertRaises(KeyError):
            cp._run_scan(lambda: {}["missing"], threading.Event())

    # Review round 2 (verify.md): A, B, C, D, E, F and nits 1-7.
    def test_a_rolled_back_change_time_is_still_caught_by_the_usn(self):
        file = self.one_file("aaaa")
        stamp = file.stat().st_mtime_ns
        before = cp._snapshot(self.root)[1]["note.txt"]
        number = [7]
        with patch.object(cp, "_usn", lambda stream: number[0]):
            cp._watches.clear()
            first = cp._snapshot(self.root)[1]["note.txt"]
            forged = self.forged(file, usn=False)  # size, mtime, inode and ChangeTime all put back
            file.write_text("bbbb")
            os.utime(file, ns=(stamp, stamp))
            number[0] = 8  # the journal moved: user mode cannot undo that
            with forged:
                self.assertNotEqual(cp._snapshot(self.root)[1]["note.txt"], first)
            number[0] = 7
        self.assertEqual(first, before)

    def test_on_this_volume_the_real_usn_moves_with_a_write_when_there_is_a_journal(self):
        file = self.one_file("aaaa")
        with open(file, "rb") as stream:
            first = cp._usn(stream)
        if not first:
            self.skipTest("no change journal here")
        time.sleep(0.05)
        file.write_text("bbbb")
        with open(file, "rb") as stream:
            self.assertGreater(cp._usn(stream), first)

    def test_a_correction_and_its_publication_are_one_step_for_a_starting_turn(self):
        file = self.one_file("aaaa")
        stamp = file.stat().st_mtime_ns
        cp._snapshot(self.root)
        watch = cp._watches[cp._repo(self.root, create=False)]
        forged = self.forged(file)
        file.write_text("bbbb")
        os.utime(file, ns=(stamp, stamp))
        seen = []
        real = cp._record_corrections

        def recording(repo, names):
            seen.append(cp._cache_lock.locked())
            return real(repo, names)

        with forged, patch.object(cp, "_record_corrections", recording), patch.object(cp, "FULL_REHASH_SECONDS", 0):
            cp._refresh_due(threading.Event())
        self.assertEqual(seen, [True], "recorded inside the section that publishes the index")
        self.assertNotEqual(watch.index.entries["note.txt"][5], cp.blob_oid(b"aaaa"))

    def test_a_stamp_that_moves_during_the_read_drops_the_entry_and_records_no_correction(self):
        self.one_file("aaaa")
        cp._snapshot(self.root)
        repo = cp._repo(self.root, create=False)
        watch = cp._watches[repo]
        entry = watch.index.entries["note.txt"]
        wrong = {"note.txt": (*entry[:5], "a" * 40)}  # a cached id that is wrong although every stamp matches
        real_usn = cp._usn

        def run(unstable):
            watch.index, watch.retry_at = cp._Index(1, dict(wrong)), 0
            reads = {"n": 0}

            def usn(stream):
                reads["n"] += 1
                return real_usn(stream) + (1 if unstable and reads["n"] > 1 else 0)  # the second look: changed

            before = cp._epoch_now()
            with patch.object(cp, "_usn", usn), patch.object(cp, "FULL_REHASH_SECONDS", 0):
                cp._refresh_due(threading.Event())
            return cp._corrected_since(repo, before), cp._watches[repo].index.entries

        corrected, entries = run(unstable=True)
        self.assertEqual(corrected, set())
        self.assertNotIn("note.txt", entries, "an unstable read is not cached")
        corrected, entries = run(unstable=False)
        self.assertEqual(corrected, {"note.txt"})
        self.assertEqual(entries["note.txt"][5], cp.blob_oid(b"aaaa"))

    @unittest.skipUnless(os.name == "nt", "Windows folder handles")
    def test_windows_writes_refuse_a_folder_that_moved_or_is_not_allowed(self):
        folder = self.root / "held"
        folder.mkdir()
        with confined_files.anchor(folder) as opened:
            cp._replace_file(opened.handle, "ok.txt", b"1", expected=opened.path)
            self.assertEqual((folder / "ok.txt").read_bytes(), b"1")
            with self.assertRaises(ValueError):
                cp._replace_file(opened.handle, "no.txt", b"2", expected=opened.path / "elsewhere")
            with self.assertRaises(ValueError):
                cp._unlink_in(opened.handle, "ok.txt", expected=self.root, guard=None)
            def deny(path):
                raise ValueError("private")
            with self.assertRaises(ValueError):
                cp._mkdir_in(opened.handle, "sub", expected=opened.path, guard=deny)
        self.assertFalse((folder / "no.txt").exists())
        self.assertTrue((folder / "ok.txt").exists())
        self.assertFalse((folder / "sub").exists())

    def test_objects_folders_are_checked_for_links(self):
        self.one_file("keep me")
        cp._snapshot(self.root)
        repo = cp._repo(self.root, create=False)
        oid = cp._snapshot(self.root)[1]["note.txt"]
        victim = Path(self.temp.name) / "victim-objects"
        victim.mkdir()
        objects = repo / "objects"
        objects.rename(repo / "objects-real")
        if not make_test_directory_link(objects, victim):
            self.skipTest("directory links not permitted here")
        self.addCleanup(lambda: remove_test_directory_link(objects) if os.path.lexists(objects) else None)
        with self.assertRaises(ValueError):
            cp._read_object(repo, oid)
        cp._watches.clear()
        with self.assertRaises(ValueError):
            cp._snapshot(self.root)
        self.assertEqual(list(victim.iterdir()), [])

    def test_an_objects_prefix_folder_that_is_a_link_is_not_written_through(self):
        self.one_file("keep me")
        repo = cp._repo(self.root)
        oid = cp.blob_oid(b"keep me\n") if False else cp.blob_oid(b"keep me")
        victim = Path(self.temp.name) / "victim-prefix"
        victim.mkdir()
        (repo / "objects").mkdir(exist_ok=True)
        if not make_test_directory_link(repo / "objects" / oid[:2], victim):
            self.skipTest("directory links not permitted here")
        self.addCleanup(lambda: remove_test_directory_link(repo / "objects" / oid[:2]))
        with self.assertRaises(ValueError):
            cp._object(repo, "blob", b"keep me")
        self.assertEqual(list(victim.iterdir()), [])

    def test_a_volume_with_no_change_time_still_reuses_hashes_and_the_rehash_guards_it(self):
        file = self.one_file("aaaa")
        stamp = file.stat().st_mtime_ns
        with patch.object(cp, "_change_ns", return_value=0), patch.object(cp, "_usn", return_value=0):
            first = cp._snapshot(self.root)
            calls, hook = self.blob_writes()
            with hook:
                self.assertEqual(cp._snapshot(self.root), first)
            self.assertEqual(calls, [], "no change time must not mean a full read every turn")
            file.write_text("bbbb")
            os.utime(file, ns=(stamp, stamp))
            self.assertEqual(cp._snapshot(self.root), first, "nothing stamps this edit")
            with patch.object(cp, "FULL_REHASH_SECONDS", 0):
                self.assertTrue(cp._refresh_due(threading.Event()))
            cp._watches.clear()
            self.assertEqual(cp.read_blob(self.root, cp._snapshot(self.root)[1]["note.txt"]), b"bbbb")

    def test_a_partial_index_is_still_partial_after_a_restart(self):
        for n in range(12):
            self.one_file(f"body {n}", f"f{n}.txt")
        count = []
        real_files = cp._files

        def counting(root, opened, policy):
            for name in real_files(root, opened, policy):
                count.append(name)
                yield name

        with patch.object(cp, "_files", counting):
            cp._snapshot(self.root, interrupted=lambda: len(count) > 8)
        repo = cp._repo(self.root, create=False)
        identity = cp._watches[repo].identity
        self.assertTrue(cp._load_index(repo, identity).partial)

    def test_a_turn_makes_no_key_file_and_a_failed_key_is_remembered(self):
        from core import secret_storage
        key_file = os.path.join(self.temp.name, "no-key-here", ".secret_key")
        with patch.object(secret_storage, "_KEY_FILE", key_file), patch.object(secret_storage, "_fernet", None), \
                patch.object(cp, "_mac_cache", None), patch.object(cp, "_mac_failed", False):
            self.assertIsNone(_REAL_MAC_KEY())
            self.assertFalse(os.path.exists(key_file))
            with patch.object(secret_storage, "_install_key_bytes", side_effect=OSError("denied")) as attempt:
                self.assertIsNone(_REAL_MAC_KEY(create=True))
                self.assertIsNone(_REAL_MAC_KEY(create=True))
            attempt.assert_called_once()

    def test_while_maintenance_runs_a_turn_leaves_the_index_write_to_it(self):
        self.one_file("keep me")
        stop = threading.Event()
        worker = threading.Thread(target=cp.maintain, args=(stop, False))
        with patch.object(cp, "_worker_active", True):
            cp._snapshot(self.root)
            self.assertFalse(self.index_path().exists(), "the turn did not write the index")
        cp._flush_dirty()
        self.assertTrue(self.index_path().exists())
        stop.set()
        worker.start()
        worker.join(10)
        self.assertFalse(cp._worker_active)

    def test_a_scan_that_stalls_is_abandoned_without_a_stop(self):
        block = threading.Event()
        began = time.monotonic()
        try:
            with patch.object(cp, "STALL_SECONDS", 0.4):
                self.assertIsNone(cp._run_scan(lambda: block.wait(30) and "late", threading.Event()))
        finally:
            block.set()
        self.assertLess(time.monotonic() - began, 5)

    def test_no_account_is_a_conflict_not_a_crash(self):
        event_id, file = self.changed_event()
        with patch("core.accounts.effective_account", side_effect=accounts.NoAccount("nobody")):
            with self.assertRaises(cp.Conflict):
                cp._current_blob_oid(self.root, "note.txt")
            with self.assertRaises(cp.Conflict):
                cp.restore(event_id, [{"root": str(self.root), "path": "note.txt"}])

    def test_an_event_file_that_is_a_link_is_not_followed(self):
        event_id, file = self.changed_event()
        real = cp._event_path(event_id)
        outside = Path(self.temp.name) / "outside.json"
        outside.write_bytes(real.read_bytes())
        real.unlink()
        try:
            os.symlink(outside, real)
        except (OSError, NotImplementedError):
            self.skipTest("file links not permitted here")
        with self.assertRaises(KeyError):
            cp._load_event(event_id)
        self.assertEqual(cp.list_events(), [])

    # Walker review: S1 (a held directory moved mid-walk), N1, N2.
    @unittest.skipUnless(os.name == "nt", "the two-call check of an unchanged file is Windows only")
    def test_an_unchanged_file_is_recognised_without_a_second_handle_or_a_stream(self):
        # 2026-12-22: 1,500 unchanged notes cost 0.32 s before the model was asked, most of it in opening a stream per file.
        for n in range(40):
            self.one_file(f"body {n}", f"d{n % 4}/F{n}.txt")
        first = cp._snapshot(self.root)
        full = []
        real = cp._Walker.file

        def opened(walker, name):
            full.append(name)
            return real(walker, name)

        with patch.object(cp._Walker, "file", opened):
            self.assertEqual(cp._snapshot(self.root), first)
            if not full:
                stamp = (self.root / "d1" / "F1.txt").stat().st_mtime_ns
                (self.root / "d1" / "F1.txt").write_text("BODY 1")   # same size, its modified time put back
                os.utime(self.root / "d1" / "F1.txt", ns=(stamp, stamp))
                changed = cp._snapshot(self.root)[1]
                self.assertEqual(full, ["d1/F1.txt"], "only the edited file is opened in full")
                self.assertEqual(cp.read_blob(self.root, changed["d1/F1.txt"]), b"BODY 1")
                full.clear()
        self.assertEqual(full, [], "an unchanged file needs only the short check")

    @unittest.skipUnless(os.name == "nt", "the two-call check of an unchanged file is Windows only")
    def test_the_short_check_needs_every_part_of_the_stamp(self):
        self.one_file("aaaa")
        cp._snapshot(self.root)
        index = next(iter(cp._watches.values())).index
        row = index.entries["note.txt"]
        with confined_files.anchor(self.root) as opened:
            walker = cp._Walker(opened)
            try:
                later = time.time_ns()
                self.assertEqual(walker.unchanged("note.txt", index.entries, later), ("note.txt", row))
                self.assertEqual(walker.unchanged("NOTE.TXT", index.entries, later), ("note.txt", row), "the name on disk")
                for at in range(4):
                    other = list(row)
                    other[at] += 1
                    self.assertIsNone(walker.unchanged("note.txt", {"note.txt": tuple(other)}, later), f"part {at}")
                for ident in ((row[4][0] + 1, row[4][1]), (row[4][0], row[4][1] + 1)):
                    self.assertIsNone(walker.unchanged("note.txt", {"note.txt": (*row[:4], ident, row[5])}, later))
                self.assertIsNone(walker.unchanged("note.txt", index.entries, max(row[1], row[2])), "touched too recently")
            finally:
                walker.close()

    def test_a_linked_objects_prefix_folder_never_counts_as_holding_a_blob(self):
        self.one_file("keep me")
        oid = cp._snapshot(self.root)[1]["note.txt"]
        folder = cp._repo(self.root, create=False) / "objects" / oid[:2]
        real = Path(self.temp.name) / "elsewhere"
        folder.rename(real)
        if not make_test_directory_link(folder, real):
            self.skipTest("directory links not permitted here")
        self.addCleanup(lambda: remove_test_directory_link(folder))
        self.assertFalse(cp._blob_stored({}, str(folder.parent), oid))

    def test_a_directory_renamed_during_the_walk_is_reopened_by_name(self):
        for n in (1, 2, 3):
            self.one_file(f"old {n}", f"d/a{n}.txt")
        names = ["d/a1.txt", "d/a2.txt", "d/a3.txt"]

        def listing(root, opened, policy):
            yield names[0]
            try:
                os.rename(self.root / "d", self.root / "d-moved")
            except OSError:
                self.skipTest("a held directory cannot be renamed here")
            (self.root / "d").mkdir()
            (self.root / "d" / "a2.txt").write_text("new 2")
            yield names[1]
            yield names[2]

        with patch.object(cp, "_files", listing):
            manifest = cp._snapshot(self.root)[1]
        self.assertEqual(cp.read_blob(self.root, manifest["d/a1.txt"]), b"old 1")
        self.assertEqual(cp.read_blob(self.root, manifest["d/a2.txt"]), b"new 2", "not the moved directory's file")
        self.assertNotIn("d/a3.txt", manifest, "that file is gone from the directory now at that name")

    def test_a_directory_named_like_an_excluded_one_is_refused_before_it_is_opened(self):
        self.one_file("x", "node_modules/pkg.txt")
        opened_names = []
        real = confined_files._open_child

        def recording(stack, parent, name, directory, *args):
            opened_names.append(name)
            return real(stack, parent, name, directory, *args)

        with patch.object(cp, "_files", lambda *a: iter(["node_modules/pkg.txt"])), \
                patch.object(confined_files, "_open_child", recording):
            manifest = cp._snapshot(self.root)[1]
        self.assertEqual(manifest, {})
        self.assertNotIn("node_modules", opened_names)

    @unittest.skipUnless(os.name == "nt", "Windows canonical names")
    def test_a_hard_linked_file_is_recorded_under_the_walked_name(self):
        self.one_file("shared", "d1/x.txt")
        (self.root / "d2").mkdir()
        try:
            os.link(self.root / "d1" / "x.txt", self.root / "d2" / "y.txt")
        except OSError:
            self.skipTest("hard links not permitted here")
        for name in ("d2/y.txt", "d1/x.txt"):
            with patch.object(cp, "_files", lambda *a, name=name: iter([name])):
                self.assertEqual(list(cp._snapshot(self.root)[1]), [name])


if __name__ == "__main__":
    unittest.main()
