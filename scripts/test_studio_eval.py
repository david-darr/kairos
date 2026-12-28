"""2.4.0 Studio H: the offline contract suite and its reports (scripts/studio_eval.py). No network, no model."""
import json
import os
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory

DATA = TestDataDirectory(prefix="studio-eval-test-")
os.environ["JARVIS_DATA_DIR"] = DATA.name
from scripts import studio_eval


class EvalTests(unittest.TestCase):
    def test_every_replayable_cell_passes_and_live_cells_are_not_claimed(self):
        cells = studio_eval.run_offline()
        failed = [c for c in cells if c["result"] == "fail"]
        self.assertEqual(failed, [])
        self.assertEqual(len(cells), (len(studio_eval.SCENARIOS) + len(studio_eval.LIVE_ONLY)) * len(studio_eval.TRANSPORTS))
        live = [c for c in cells if c["scenario"] in studio_eval.LIVE_ONLY]
        self.assertTrue(live and all(c["result"] == "needs a live run" for c in live))
        self.assertTrue(all(c["usage"] == "unknown" for c in cells), "usage is unknown, never an invented zero")

    def test_a_broken_contract_fails_its_cell_only(self):
        broken = dict(studio_eval.SCENARIOS)
        broken["plain_idea"] = lambda transport: (_ for _ in ()).throw(AssertionError("runtime 9 s, not 12"))
        original = studio_eval.SCENARIOS
        studio_eval.SCENARIOS = broken
        try:
            cells = studio_eval.run_offline()
        finally:
            studio_eval.SCENARIOS = original
        failed = [c for c in cells if c["result"] == "fail"]
        self.assertEqual({c["scenario"] for c in failed}, {"plain_idea"})
        self.assertIn("FAIL plain_idea", studio_eval.matrix_markdown(cells))

    def test_reports_and_a_blind_sheet(self):
        out = Path(DATA.name) / "report"
        studio_eval.write(out, studio_eval.run_offline(), seed=7)
        self.assertIn("| plain_idea | pass | pass | pass | pass |", (out / "parity.md").read_text(encoding="utf-8"))
        sheet = (out / "review-sheet.csv").read_text(encoding="utf-8")
        for transport in studio_eval.TRANSPORTS:
            self.assertNotIn(transport, sheet, "reviewers see letters, not providers")
        key = json.loads((out / "review-key.json").read_text(encoding="utf-8"))
        self.assertEqual(sorted(key.values()), sorted(studio_eval.TRANSPORTS))

    def test_live_needs_endpoints_and_a_budget(self):
        with self.assertRaises(SystemExit):
            studio_eval.run_live([], 5)
        with self.assertRaises(SystemExit):
            studio_eval.run_live(["endpoint"], 0)


if __name__ == "__main__":
    unittest.main()
