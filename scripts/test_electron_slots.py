"""test_changed.py's side of the Electron test slots (scripts/electron-slots.cjs, 2026-12-10), on a temporary lock
folder, never the real data/electron.lock: the shared default and serial-only list, which plans hold every slot, one
slot taken in order, a stale slot cleared, a waiting serial-only run left the free slots, and release_lock removing
only this process's own slot; and that its time limits leave every ui-smoke part its own (ui-smoke-parts.cjs).
scripts/test_electron_slots.cjs covers the Node side.

Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_electron_slots.py
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

_TMP = tempfile.mkdtemp(prefix="kairos-slots-py-")
os.environ["KAIROS_ELECTRON_LOCK"] = str(Path(_TMP) / "data" / "electron.lock")
os.environ.pop("KAIROS_ELECTRON_SLOTS", None)
sys.path.insert(0, str(Path(__file__).resolve().parent))

import test_changed as tc  # noqa: E402


class Slots(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # A live process that is not this one, and a process id that is gone.
        cls.sleeper = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(120)"])
        done = subprocess.run([sys.executable, "-c", "import os; print(os.getpid())"], capture_output=True, text=True)
        cls.dead = int(done.stdout)

    @classmethod
    def tearDownClass(cls):
        cls.sleeper.kill()
        cls.sleeper.wait()
        shutil.rmtree(_TMP, ignore_errors=True)

    def tearDown(self):
        tc.release_lock()
        for n in range(1, 4):
            shutil.rmtree(tc.slot_path(n), ignore_errors=True)

    def plant(self, slot, **extra):
        path = tc.slot_path(slot)
        path.mkdir(parents=True, exist_ok=True)
        (path / "owner.json").write_text(json.dumps({"pid": self.sleeper.pid, "started": "x", **extra}), encoding="utf-8")

    def test_shared_config(self):
        self.assertEqual(tc.slot_count(), 2)
        os.environ["KAIROS_ELECTRON_SLOTS"] = "3"
        try:
            self.assertEqual(tc.slot_count(), 3)
        finally:
            os.environ.pop("KAIROS_ELECTRON_SLOTS")
        self.assertEqual(tc.LOCK, Path(os.environ["KAIROS_ELECTRON_LOCK"]))
        self.assertEqual(tc.slot_path(1).name, "electron.lock")
        self.assertEqual(tc.slot_path(2).name, "electron.lock.2")

    def test_python_and_node_find_the_same_slots_from_any_checkout(self):
        """Without the override, test_changed.py and electron-slots.cjs agree on the lock (2.4.0 stage 0.5): from a
        .claude worktree both use the main checkout's data/, so every worktree shares the machine's slots. Reads only:
        nothing is taken."""
        env = {k: v for k, v in os.environ.items() if k not in ("KAIROS_ELECTRON_LOCK",)}
        scripts = Path(__file__).resolve().parent
        python = subprocess.check_output([sys.executable, "-B", "-c", "import test_changed as t; print(t.LOCK)"],
                                         cwd=scripts, env=env, encoding="utf-8").strip()
        node = subprocess.check_output(["node", "-e", "console.log(require('./electron-slots.cjs').lockBase())"],
                                       cwd=scripts, env=env, encoding="utf-8").strip()
        self.assertEqual(Path(python).resolve(), Path(node).resolve())
        common = subprocess.check_output(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"],
                                         cwd=scripts, encoding="utf-8").strip()
        self.assertEqual(Path(python).resolve(), (Path(common).parent / "data" / "electron.lock").resolve())

    def test_serial_only(self):
        for suite in ("usage-overlay-smoke", "electron-main-checks", "chat-speed-checks", "chat-typing-latency-checks",
                      "motion-engine-checks", "video-render-smoke"):
            self.assertTrue(tc.serial_only([suite]), suite)
        self.assertTrue(tc.serial_only(["ui-smoke"]), "the full run")
        self.assertTrue(tc.serial_only(["ui-smoke", "--part=2"]), "a part")
        self.assertFalse(tc.serial_only(["ui-smoke", "--boot-only"]))
        self.assertFalse(tc.serial_only(["ui-smoke", "--makes-only", "--record-coverage=x.json"]))
        self.assertFalse(tc.serial_only(["context-menu-checks"]))

    def test_one_slot_in_order_and_own_release(self):
        self.plant(1)
        tc.take_lock()
        self.assertEqual(tc.HELD_SLOTS, [2], "slot 1 taken: slot 2")
        owner = tc.lock_owner(2)
        self.assertEqual((owner["pid"], owner["serial"], owner["worktree"]), (os.getpid(), False, str(tc.ROOT)))
        tc.release_lock()
        self.assertFalse(tc.slot_path(2).exists())
        self.assertEqual(tc.lock_owner(1)["pid"], self.sleeper.pid, "another run's slot is left alone")

    def test_release_skips_a_slot_someone_else_now_owns(self):
        tc.take_lock()
        self.assertEqual(tc.HELD_SLOTS, [1])
        (tc.slot_path(1) / "owner.json").write_text(json.dumps({"pid": self.sleeper.pid}), encoding="utf-8")
        tc.release_lock()
        self.assertTrue(tc.slot_path(1).exists())

    def test_stale_slot_cleared(self):
        self.plant(1, pid=self.dead)
        self.assertTrue(tc.lock_is_stale(1))
        tc.take_lock()
        self.assertEqual(tc.HELD_SLOTS, [1])
        self.assertEqual(tc.lock_owner(1)["pid"], os.getpid())

    def test_all_slots_for_a_serial_plan(self):
        tc.take_lock(True, "test")
        self.assertEqual(tc.HELD_SLOTS, [1, 2])
        self.assertTrue(all(tc.lock_owner(n)["serial"] for n in (1, 2)))
        tc.release_lock()
        self.assertFalse(tc.slot_path(1).exists() or tc.slot_path(2).exists())

    def test_waiting_serial_run_gets_the_free_slots_first(self):
        self.plant(1, serial=True)
        # take_lock would wait; one pass of its rule: a live serial-only owner means no slot is taken.
        serial = [n for n in (1, 2) if (o := tc.lock_owner(n)) and o.get("serial") and tc.pid_alive(int(o["pid"]))]
        self.assertEqual(serial, [1])
        code = subprocess.run([sys.executable, "-X", "utf8", "-c",
                               "import sys, threading, os; sys.path.insert(0, r'%s'); import test_changed as tc; "
                               "threading.Timer(4, lambda: os._exit(3)).start(); tc.take_lock(); os._exit(0)" % tc.SCRIPTS],
                              capture_output=True, text=True, env={**os.environ}, timeout=60)
        self.assertEqual(code.returncode, 3, "still waiting after 4 s: " + code.stdout)
        self.assertIn("serial-only run, which gets every slot first", code.stdout)
        self.assertFalse(tc.slot_path(2).exists())


class Limits(unittest.TestCase):
    """test_changed.py's own time limit never ends a ui-smoke part before the part's limit in ui-smoke-parts.cjs does."""

    def given(self, args):
        """The seconds a command gets when it is started as the plans start it; nothing is run."""
        old, seen = tc.run, []
        tc.run = lambda cmd, timeout=None: seen.append(timeout) or (0, "", 0)
        env = {k: os.environ.get(k) for k in ("JARVIS_ELECTRON_LOCK_HELD", "JARVIS_ELECTRON_SLOT")}
        try:
            tc.electron(args)
        finally:
            tc.run = old
            for key, value in env.items():
                os.environ.pop(key, None) if value is None else os.environ.__setitem__(key, value)
        return seen[0]

    def test_the_parts_limits_fit(self):
        said = subprocess.run(["node", "-p", "JSON.stringify(require('./scripts/ui-smoke-parts.cjs').PARTS)"], cwd=tc.ROOT, capture_output=True, text=True, check=True)
        parts = json.loads(said.stdout)
        self.assertGreaterEqual(len(parts), 4)
        for part in parts:
            for args in (["--part", str(part["part"])], [f"--part={part['part']}"]):
                over = self.given(["ui-smoke", *args]) - part["limit"] * 60
                self.assertTrue(120 <= over <= 600, f"part {part['part']}: {over} s after its own limit")
        whole = sum(part["limit"] * 60 for part in parts)
        for args in ([], ["--mascot-off"]):
            self.assertTrue(whole + 120 * len(parts) <= self.given(["ui-smoke", *args]) <= whole + 600 * len(parts), "the full run has room for every part's limit")

    def test_other_runs_keep_theirs(self):
        self.assertEqual(self.given(["ui-smoke", "--boot-only"]), 2400)
        self.assertEqual(self.given(["chat-smoke"]), 2400)

    def test_no_plan_names_a_limit_of_its_own(self):
        for name in ("test_changed.py", "feature_testing.py"):
            source = (tc.SCRIPTS / name).read_text(encoding="utf-8")
            calls = [line.strip() for line in source.splitlines() if "electron(cmd" in line]
            self.assertTrue(calls, name)
            self.assertTrue(all(re.search(r"electron\(cmd\)$", line) for line in calls), f"{name}: {calls}")


if __name__ == "__main__":
    unittest.main(verbosity=2)
