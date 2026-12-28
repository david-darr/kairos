"""test_changed.py --feature (feature_testing.py). No installed app; the slot tests use real worker processes and real
slot folders in a temp directory, with a stand-in for Electron. Ported from the Codex pilot (2026-12-14), without
the tests of the narrowing shortcuts 2.4.0 left out, plus checks that a feature plan never selects less than the
default plan and that every runner finds the same slots."""
import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import feature_testing as ft  # noqa: E402
import test_changed as tc  # noqa: E402


def slot_probe(directory, name):
    """A worker that waits until both parallel workers are inside their slots at once."""
    folder = Path(directory)

    def probe(cmd, timeout=None):
        (folder / name).touch()
        deadline = time.monotonic() + 10
        while not all((folder / n).exists() for n in ("first", "second")):
            if time.monotonic() > deadline:
                raise TimeoutError("Two independent workers did not overlap")
            time.sleep(.05)
        return 0, list(tc.HELD_SLOTS), 0

    with patch.object(tc, "electron", probe), patch.dict(os.environ, KAIROS_ELECTRON_SLOTS="2"):
        cmd = ["chat-speed-checks"] if name == "exclusive" else ["chat-smoke"]
        return ft.electron_worker((name, cmd, str(folder / "slot")))[1]


class FeatureTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)

    def test_requires_its_own_validated_base(self):
        for options in ([], ["--base", "HEAD", "--full"], ["--commit", "HEAD", "--base", "HEAD"]):
            p = subprocess.run([sys.executable, "-B", str(tc.SCRIPTS / "test_changed.py"),
                                "--feature", "--list", *options], capture_output=True, text=True)
            self.assertEqual(p.returncode, 2)
            self.assertIn("--feature --base", p.stderr)
        p = subprocess.run([sys.executable, "-B", str(tc.SCRIPTS / "test_changed.py"), "--list", "--json"],
                           capture_output=True, text=True)
        self.assertEqual(p.returncode, 2)
        self.assertIn("--json requires", p.stderr)

    def test_snapshot_includes_committed_staged_removed_and_new(self):
        with patch.object(ft, "ROOT", self.root), patch.object(ft, "git") as git:
            git.side_effect = ["a", "b", "a", "", "old file.py\0new name.py\0", "staged.py\0",
                               "edited.py\0", "untracked.py\0docs/demo/a.js\0"]
            state = ft.snapshot("a")
            self.assertEqual(state[2], ["edited.py", "new name.py", "old file.py", "staged.py", "untracked.py"])
            self.assertEqual(state[3], ["docs/demo/a.js"])
            self.assertIn("--no-renames", git.call_args_list[4].args)
            git.side_effect = ["a", "a", "a", "", "", "", "", ""]
            with self.assertRaisesRegex(ValueError, "Empty"):
                ft.snapshot("HEAD")
            git.side_effect = ["a", "b", "c"]
            with self.assertRaisesRegex(ValueError, "ancestor"):
                ft.snapshot("a")

    def test_no_narrowing_shortcuts(self):
        """2.4.0 left out the pilot's rules that ran fewer checks than the default."""
        for name in ("RENDERERS", "card_css", "scoped_card", "version_only"):
            self.assertFalse(hasattr(ft, name), name)

    def test_unmapped_and_deleted_never_green(self):
        with patch.object(tc, "python_tests", return_value={}), patch.object(tc, "node_tests", return_value={}):
            p = ft.select(tc, ("a", "b", ["missing.py"], [], "x"), False)
            self.assertTrue(any("deleted" in r for r in p["needs_review"]))
            self.assertFalse(p["release_gate"])

    def test_team_card_adds_creation_checks_and_runs_the_demo_once(self):
        with patch.object(tc, "python_tests", return_value={"test_site_demo.py": ["demo"]}), \
                patch.object(tc, "node_tests", return_value={"test_site_demo_live.cjs": ["demo"]}):
            p = ft.select(tc, ("a", "b", ["static/js/botTeamDraftCard.js"], [], "x"), True)
            self.assertIn("chat-team-maker-checks", p["electron"])
            self.assertIn("test_bot_team_flow.py", p["python"])
            self.assertTrue(p["demo"])
            self.assertNotIn("test_site_demo.py", p["python"])
            self.assertNotIn("test_site_demo_live.cjs", p["node"])
            self.assertIn("Electron checks explicitly omitted", p["needs_review"])

    def test_a_full_ui_run_is_kept_and_runs_alone(self):
        with patch.object(tc, "python_tests", return_value={}), patch.object(tc, "node_tests", return_value={}), \
                patch.object(tc, "ui_selection", return_value=({"chat-rail": ["x"]}, True)), \
                patch.object(tc, "electron_selection", return_value={}):
            p = ft.select(tc, ("a", "b", ["static/js/app.js"], [], "x"), False)
        self.assertIn(ft.FULL_UI, p["ui"])
        batches = [[name for name, cmd in batch] for batch in ft.batches(tc, p)]
        self.assertEqual(batches, [["boot"], ["chat-rail"], [ft.FULL_UI]])

    def test_parallel_slots_then_exclusive(self):
        p = dict(boot=True, ui={"bots-chat": [], "part-1": []},
                 electron={"chat-speed-checks": [], "chat-smoke": []})
        batches = [[name for name, cmd in batch] for batch in ft.batches(tc, p)]
        self.assertEqual(batches, [["boot"], ["bots-chat", "chat-smoke"], ["part-1"], ["chat-speed-checks"]])

    def test_spawned_workers_overlap_then_release_for_exclusive(self):
        with ft.ProcessPoolExecutor(2, mp_context=ft.multiprocessing.get_context("spawn")) as pool:
            jobs = [pool.submit(slot_probe, str(self.root), n) for n in ("first", "second")]
            self.assertEqual(sorted(j.result() for j in jobs), [[1], [2]])
            self.assertEqual(pool.submit(slot_probe, str(self.root), "exclusive").result(), [1, 2])
        self.assertFalse(list(self.root.glob("slot*")))

    def test_slot_released_when_a_worker_fails(self):
        lock = self.root / "electron.lock"
        with patch.dict(os.environ, KAIROS_ELECTRON_SLOTS="2"), patch.object(tc, "LOCK", lock), \
                patch.object(tc, "PY", Path(sys.executable)), patch.object(tc, "electron", side_effect=RuntimeError):
            with self.assertRaises(RuntimeError):
                ft.electron_worker(("speed", ["chat-speed-checks"], str(lock)))
            self.assertEqual(tc.HELD_SLOTS, [])
            self.assertFalse(lock.exists() or tc.slot_path(2).exists())

    def test_electron_workers_get_the_runners_own_lock(self):
        """execute() hands workers test_changed.LOCK; it never works the path out again (49d6e0b5)."""
        seen = []
        p = dict(python={}, node={}, demo=False, boot=True, no_ui=False, ui={}, electron={})

        class Pool:
            def __init__(self, *a, **k): pass
            def __enter__(self): return self
            def __exit__(self, *a): return False
            def submit(self, fn, job):
                seen.append(job[2])
                from concurrent.futures import Future
                f = Future()
                f.set_result((0, "", 0, 0))
                return f

        sentinel = self.root / "shared" / "electron.lock"
        with patch.object(tc, "LOCK", sentinel), patch.object(ft, "ProcessPoolExecutor", Pool), \
                contextlib.redirect_stdout(io.StringIO()):
            ft.execute(tc, p)
        self.assertEqual(seen, [str(sentinel)])

    def test_every_runner_finds_the_same_slots(self):
        """test_changed.py, this runner's workers and electron-slots.cjs: the main checkout's data/electron.lock,
        also from a .claude worktree."""
        common = subprocess.check_output(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"],
                                         cwd=tc.ROOT, encoding="utf-8").strip()
        expected = Path(common).parent / "data" / "electron.lock"
        env = {k: v for k, v in os.environ.items() if k != "KAIROS_ELECTRON_LOCK"}
        py = subprocess.check_output([sys.executable, "-B", "-c", "import test_changed as t; print(t.LOCK)"],
                                     cwd=tc.SCRIPTS, env=env, encoding="utf-8").strip()
        js = subprocess.check_output(["node", "-e", "console.log(require('./electron-slots.cjs').lockBase())"],
                                     cwd=tc.SCRIPTS, env=env, encoding="utf-8").strip()
        self.assertEqual(Path(py), expected)
        self.assertEqual(Path(js).resolve(), expected.resolve())

    def test_duplicate_rejected_then_released(self):
        with patch.object(ft, "ROOT", self.root):
            with ft.single_run():
                with self.assertRaises(ValueError), ft.single_run():
                    self.fail("second run got lock")
            with ft.single_run():
                pass

    def test_import_cache_invalidated_on_change_or_damage(self):
        a, b = self.root / "a.py", self.root / "b.py"
        a.write_text("import b")
        b.write_text("")
        mods = {"a": a, "b": b}
        with patch.object(ft, "ROOT", self.root), patch.object(tc, "ROOT", self.root), \
                patch.object(tc, "imports_of", wraps=tc.imports_of) as parse:
            self.assertEqual(ft.dependency_index(tc, mods)["a"][0], {"b"})
            ft.dependency_index(tc, mods)
            self.assertEqual(parse.call_count, 2)
            a.write_text("import c")
            self.assertFalse(ft.dependency_index(tc, mods)["a"][0])
            self.assertEqual(parse.call_count, 3)
            c = self.root / "c.py"
            c.write_text("")
            mods["c"] = c
            self.assertEqual(ft.dependency_index(tc, mods)["a"][0], {"c"})
            (self.root / "data/test-changed/feature-imports.json").write_text("{")
            self.assertEqual(ft.dependency_index(tc, mods)["a"][0], {"c"})

    def test_cached_edges_match_a_fresh_parse(self):
        mods = tc.python_modules()
        with tempfile.TemporaryDirectory() as d, patch.object(ft, "ROOT", Path(d)):
            ft.dependency_index(tc, mods)
            cached = ft.dependency_index(tc, mods)
        fresh = {n: tc.imports_of(p, mods) for n, p in mods.items()}
        self.assertEqual(cached, fresh)

    def test_inputs_changing_during_run_invalidates_result(self):
        p = dict(base="a", head="b", changed=["a"], python={}, node={}, ui={}, electron={},
                 demo=False, boot=False, no_ui=False, skipped=[], needs_review=[])
        args = SimpleNamespace(base="a", no_ui=False, list=False, json=False)
        with patch.object(ft, "ROOT", self.root), patch.dict(os.environ), \
                patch.object(ft, "select", return_value=p), patch.object(ft, "execute", return_value=[]), \
                patch.object(ft, "snapshot", side_effect=["aaaaa", "aaaaa", "aaaab"]), \
                contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()) as err:
            self.assertEqual(ft.main(tc, args), 2)
            self.assertIn("Discard", err.getvalue())


class CoverageParity(unittest.TestCase):
    """On real change sets of this branch, a feature plan selects at least the default plan."""

    def plans(self, base, head):
        files = sorted(f for f in tc.git("diff", "--name-only", "--no-renames", f"{base}..{head}").split()
                       if not f.startswith(ft.EXCLUDED))
        units = tc.ui_units()
        coverage = json.loads(tc.COVERAGE.read_text(encoding="utf-8")) if tc.COVERAGE.exists() else {}
        default_ui, default_full = tc.ui_selection(files, units, coverage, base)
        default = dict(python=set(tc.python_tests(files)), node=set(tc.node_tests(files)),
                       ui=set(default_ui), electron=set(tc.electron_selection(files, units, base)))
        if any(f in tc.PY_TOOLING for f in files):
            default["python"] = {t.name for t in tc.python_suites()}
        feature = ft.select(tc, (base, head, files, [], "x"), False)
        return default, default_full, feature

    def test_feature_plans_cover_the_default_plans(self):
        pairs = [("dec10072", "d42a0a3a"), ("d42a0a3a", "4bd6b976")]
        checked = 0
        for base, head in pairs:
            if subprocess.run(["git", "cat-file", "-e", head + "^{commit}"], cwd=tc.ROOT).returncode:
                continue
            checked += 1
            default, full, feature = self.plans(base, head)
            demo = {"test_site_demo.py", "test_site_demo_live.cjs"} if feature["demo"] else set()
            with self.subTest(base=base, head=head):
                self.assertLessEqual(default["python"] - demo, set(feature["python"]))
                self.assertLessEqual(default["node"] - demo, set(feature["node"]))
                self.assertLessEqual(default["ui"], set(feature["ui"]))
                self.assertLessEqual(default["electron"], set(feature["electron"]))
                self.assertEqual(full, ft.FULL_UI in feature["ui"])
        if not checked:
            self.skipTest("neither change set is in this clone")


if __name__ == "__main__":
    unittest.main(verbosity=2)
