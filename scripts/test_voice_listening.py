"""The listening-protocol harness (audit row 40), offline. Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_voice_listening.py"""
import json
import sys
import tempfile
import unittest
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import voice_listening as vl  # noqa: E402


def answers_for(plan, prefer_condition=None, listeners=None):
    out = []
    for row in plan["rows"]:
        if listeners and row["listener"] not in listeners:
            continue
        prefer = "tie" if prefer_condition is None else ("x" if row["x"] == prefer_condition else "y")
        out.append({"listener": row["listener"], "item": row["item"], "prefer": prefer,
                    "x": {"natural": 4 if row["x"] == prefer_condition else 3, "clear": 4, "pace": 3},
                    "y": {"natural": 4 if row["y"] == prefer_condition else 3, "clear": 4, "pace": 3}})
    return out


class Sheet(unittest.TestCase):
    def test_every_listener_hears_every_item_once_and_silence_is_left_out(self):
        plan = vl.sheet("baseline", "natural", 4, seed=1)
        per = Counter(r["listener"] for r in plan["rows"])
        self.assertEqual(set(per), {1, 2, 3, 4}); self.assertEqual(len(set(per.values())), 1)
        for number in per:
            items = [r["item"] for r in plan["rows"] if r["listener"] == number]
            self.assertEqual(len(items), len(set(items))); self.assertNotIn("silence", items)

    def test_the_order_is_balanced_per_listener_and_per_item(self):
        plan = vl.sheet("baseline", "natural", 4, seed=3)
        for number in range(1, 5):
            firsts = Counter(r["x"] for r in plan["rows"] if r["listener"] == number)
            self.assertLessEqual(abs(firsts["baseline"] - firsts["natural"]), 1, "each listener hears each first about equally")
        for item in {r["item"] for r in plan["rows"]}:
            firsts = Counter(r["x"] for r in plan["rows"] if r["item"] == item)
            self.assertEqual(firsts["baseline"], firsts["natural"], "each item is first equally often across four listeners")

    def test_the_sheet_is_repeatable_and_names_the_audio(self):
        self.assertEqual(vl.sheet("a", "b", 2, seed=5), vl.sheet("a", "b", 2, seed=5))
        self.assertNotEqual(vl.sheet("a", "b", 2, seed=5)["rows"], vl.sheet("a", "b", 2, seed=6)["rows"])
        row = vl.sheet("a", "b", 1)["rows"][0]
        self.assertEqual(row["x_file"], vl.audio_name(row["item"], row["x"]))
        with self.assertRaises(ValueError): vl.sheet("a", "a", 2)
        with self.assertRaises(ValueError): vl.sheet("a", "b", 0)


class Summary(unittest.TestCase):
    def test_a_clear_preference_is_reported_with_enough_listeners(self):
        plan = vl.sheet("baseline", "natural", 4, seed=2)
        result = vl.summary(plan, answers_for(plan, "natural"))
        self.assertEqual(result["verdict"], "natural preferred"); self.assertEqual(result["listeners"], 4)
        self.assertEqual(result["counts"]["overall"]["baseline"], 0)
        self.assertGreater(result["means"]["natural"]["natural"], result["means"]["baseline"]["natural"])

    def test_too_few_listeners_say_no_result_not_a_winner(self):
        plan = vl.sheet("baseline", "natural", 4, seed=2)
        result = vl.summary(plan, answers_for(plan, "natural", listeners={1, 2}))
        self.assertEqual(result["verdict"], "no result"); self.assertIn("at least 4", result["why"])

    def test_all_ties_say_no_difference(self):
        plan = vl.sheet("baseline", "natural", 4, seed=2)
        self.assertEqual(vl.summary(plan, answers_for(plan, None))["verdict"], "no difference heard")

    def test_bad_answers_are_refused_with_the_reason(self):
        plan = vl.sheet("baseline", "natural", 4)
        good = answers_for(plan, "natural")
        for bad, text in (({**good[0], "prefer": "z"}, "x, y or tie"), ({**good[0], "item": "nope"}, "not on the sheet"),
                          ({**good[0], "x": {"natural": 9, "clear": 4, "pace": 3}}, "1 to 5")):
            with self.assertRaisesRegex(ValueError, text): vl.summary(plan, [bad])
        with self.assertRaisesRegex(ValueError, "twice"): vl.summary(plan, [good[0], good[0]])

    def test_the_command_line_writes_a_sheet_and_reads_answers(self):
        with tempfile.TemporaryDirectory() as folder:
            sheet_path, answers_path = Path(folder) / "s.json", Path(folder) / "a.json"
            self.assertEqual(vl.main(["sheet", "--a", "baseline", "--b", "natural", "--out", str(sheet_path)]), 0)
            plan = json.loads(sheet_path.read_text()); answers_path.write_text(json.dumps(answers_for(plan, "natural")))
            self.assertEqual(vl.main(["summary", "--sheet", str(sheet_path), "--answers", str(answers_path)]), 0)


if __name__ == "__main__":
    unittest.main(verbosity=1)
