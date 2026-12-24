"""Token §6 baseline harness (scripts/token_baselines.py): a live run refuses without David's recorded yes, the plan
prints without running anything, the scheduled-check workload pairs off and on through the routine engine's own rule,
and percentiles are read from sorted values. The chat workloads take minutes and are not run here."""
import contextlib
import io
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import token_baselines as tb  # noqa: E402


class Harness(unittest.TestCase):
    def test_live_refuses_without_the_recorded_yes_and_the_plan_runs_nothing(self):
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop(tb.LIVE_OK, None)
            with contextlib.redirect_stdout(io.StringIO()) as said:
                self.assertEqual(tb.main(["--live"]), 3)
            self.assertIn("Refused", said.getvalue())
            with patch.object(tb, "run", side_effect=AssertionError("ran")), \
                    contextlib.redirect_stdout(io.StringIO()) as said:
                self.assertEqual(tb.main(["--live", "--plan"]), 0)
            self.assertIn('"pairs_per_cohort": 30', said.getvalue())

    def test_the_scheduled_check_wakes_the_model_only_for_a_new_revision(self):
        off, on = tb._scheduled(False, 3), tb._scheduled(True, 3)
        self.assertEqual(off["requests"], 96)
        self.assertEqual(on["requests"], 3)          # the first round, then the two changes
        self.assertEqual(tb._scheduled(True, 3), on)  # seeded: the same run twice

    def test_percentiles(self):
        self.assertEqual(tb.percentile([5, 1, 3], .5), 3)
        self.assertAlmostEqual(tb.percentile([1, 2, 3, 4], .95), 3.85)
        self.assertIsNone(tb.percentile([], .5))




class Live(unittest.TestCase):
    """scripts/token_baselines_live.py: refuses without the recorded yes; its summary pairs off and on."""

    def test_refuses_without_the_recorded_yes(self):
        import subprocess
        env = {k: v for k, v in os.environ.items() if k != "KAIROS_TOKEN_BASELINE_LIVE_APPROVED"}
        script = Path(__file__).resolve().parent / "token_baselines_live.py"
        done = subprocess.run([sys.executable, "-B", str(script), "--route", "claude", "--out", os.devnull],
                              env=env, capture_output=True, text=True, timeout=60)
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("Refused", done.stderr)

    def test_summary_compares_resumed_turns_off_and_on(self):
        from scripts import token_baselines_live as live

        def run(on, injected):
            return {"delta": on, "completed": True, "turns": [
                {"turn": 1, "injected_chars": 9000, "input_tokens": 10, "cache_read_tokens": 0, "cache_write_tokens": 40,
                 "output_tokens": 5, "seconds": 3.0, "cost_usd": 0.004, "settled": True, "status": "finished"},
                *({"turn": n, "injected_chars": injected, "input_tokens": 10, "cache_read_tokens": 40,
                   "cache_write_tokens": 0, "output_tokens": 5, "seconds": 2.0, "cost_usd": 0.001, "settled": True,
                   "status": "finished"} for n in (2, 3))]}
        summary = live.summarize([run(False, 8000), run(True, 2000)])
        self.assertEqual((summary["off"]["resumed_injected_chars_p50"], summary["on"]["resumed_injected_chars_p50"]),
                         (8000, 2000))
        self.assertEqual(summary["injected_change_p50"], -0.75)
        self.assertAlmostEqual(summary["off"]["cost_per_run_usd_p50"], 0.006)


class OfflineReplays(unittest.TestCase):
    """Audit row 28: the three workloads that used to be listed as live-only replay offline through the real policy
    code. They show what Kairos sends, never cache, latency or answer quality (that part stays "needs a live run")."""

    def test_each_replay_sends_less_with_its_policy_on_and_completes_the_same(self):
        from scripts import token_baselines as tb
        for name, replay in tb.OFFLINE_EXTRA.items():
            for seed in range(5):
                off, on = replay(False, seed), replay(True, seed)
                self.assertLess(on["input_chars"], off["input_chars"], name)
                self.assertEqual(on["completed"], off["completed"], name)

    def test_replays_are_reproducible_and_the_flags_are_restored(self):
        from scripts import token_baselines as tb
        from core import host_features
        before = host_features.enabled("skip_exact_screenshots")
        first = tb.OFFLINE_EXTRA["long_visual_edit"](True, 3)
        self.assertEqual(first, tb.OFFLINE_EXTRA["long_visual_edit"](True, 3))
        self.assertEqual(host_features.enabled("skip_exact_screenshots"), before)

    def test_what_needs_a_live_run_is_still_listed(self):
        from scripts import token_baselines as tb
        self.assertIn("long_visual_edit", tb.NOT_OFFLINE)


if __name__ == "__main__":
    unittest.main()
