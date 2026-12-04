"""Focused tests for file checkpoints and rollback."""
import asyncio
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

from core import file_checkpoints as cp
from services import confined_files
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
                        patch.object(cp, "BASE_DIR", str(self.repo)),
                        patch.object(cp, "resolve_vault_dir", return_value=str(self.vault))]
        for item in self.patches:
            item.start()
            self.addCleanup(item.stop)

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


class SnapshotCacheTests(unittest.TestCase):
    """Efficiency (E1): unchanged files are not read again; edits are still caught."""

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
        cp._seen.clear()
        cp._full_at.clear()
        self.addCleanup(cp._seen.clear)
        self.addCleanup(cp._full_at.clear)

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

    def test_send_during_warmup_waits_once_and_snapshots_its_own_before_state(self):
        (self.root / ".git").write_text("test worktree marker")
        for n in range(5):
            (self.root / f"f{n}.txt").write_text(f"body {n}")
            self.age(self.root / f"f{n}.txt")
        edited = self.root / "f0.txt"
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
            self.assertTrue(warming.wait(5))
            edited.write_text("edited during warmup")
            results = []
            turn = threading.Thread(target=lambda: results.append(cp._start("chat:early", None)))
            turn.start()
            turn.join(0.3)
            self.assertTrue(turn.is_alive(), "the send waits for the warmup instead of repeating it")
            release.set()
            warm.join(5)
            turn.join(5)
        # Every file once from the warmup; the turn re-reads only the fresh edit.
        self.assertLessEqual(len(calls), 5 + 1)
        before = results[0]["roots"][0]["before_files"]
        self.assertEqual(cp._read_object(cp._repo(self.root), before["f0.txt"]), ("blob", b"edited during warmup"))
        self.assertTrue(cp._source_warm_done.is_set())
        self.assertIsNone(cp._source_warming)

    def test_packaged_install_does_not_claim_a_warmup(self):
        with patch.object(cp, "BASE_DIR", str(self.root)):
            self.assertFalse(cp.claim_source_warmup())
        self.assertTrue(cp._source_warm_done.is_set())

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

    def test_periodic_full_rehash_reads_everything(self):
        file = self.root / "note.txt"
        file.write_text("keep me")
        self.age(file)
        cp._snapshot(self.root)
        calls, hook = self.blob_writes()
        with hook, patch.object(cp, "FULL_REHASH_SECONDS", 0):
            cp._snapshot(self.root)
        self.assertEqual(len(calls), 1)

    def test_deleted_file_leaves_manifest_and_unlisted_names_are_dropped(self):
        for name in ("a.txt", "b.txt"):
            (self.root / name).write_text(name)
            self.age(self.root / name)
        cp._snapshot(self.root)
        (self.root / "b.txt").unlink()
        manifest = cp._snapshot(self.root)[1]
        self.assertEqual(list(manifest), ["a.txt"])
        self.assertEqual(list(next(iter(cp._seen.values()))), ["a.txt"])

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


if __name__ == "__main__":
    unittest.main()
