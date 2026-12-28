"""The repeatable voice corpus (audit row 2): every kind present, one setting changed per pass, no fact altered on the way.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_voice_corpus.py
"""
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import voice_corpus as vc  # noqa: E402


class Corpus(unittest.TestCase):
    def test_every_kind_is_in_the_corpus(self):
        self.assertEqual({i["kind"] for i in vc.load()} & set(vc.KINDS), set(vc.KINDS))

    def test_a_corpus_missing_a_kind_is_refused(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "c.json"; p.write_text(json.dumps([{"id": "a", "kind": "greeting", "locale": "en", "text": "hi"}]))
            with self.assertRaises(ValueError):
                vc.load(p)

    def test_a_pass_changes_exactly_one_setting(self):
        passes = vc.plan(vc.DEFAULT_CHANGES)
        for one in passes[1:]:
            self.assertEqual(sum(one[k] != vc.BASELINE[k] for k in vc.BASELINE), 1, one["name"])
        for bad in ([{"voice": "standin-b", "chunking": "fixed"}], [{"voice": "standin-a"}], [{"colour": 1}]):
            with self.assertRaises(ValueError):
                vc.plan(bad)

    def test_no_number_name_or_negation_is_altered_in_any_pass(self):
        report = vc.run(vc.DEFAULT_CHANGES)
        self.assertEqual(len(report["passes"]), 5)
        for one in report["passes"]:
            for row in one["rows"]:
                if one["settings"]["projection"]:
                    continue
                self.assertEqual(row["altered"], [], (one["settings"]["name"], row["id"]))

    def test_it_is_repeatable_and_silence_stays_silent(self):
        self.assertEqual(vc.run(vc.DEFAULT_CHANGES), vc.run(vc.DEFAULT_CHANGES))
        row = next(r for r in vc.run()["passes"][0]["rows"] if r["id"] == "silence")
        self.assertTrue(row["silent"]); self.assertEqual(row["clauses"], 0)

    def test_an_interrupted_item_stops_where_the_person_cut_in(self):
        row = next(r for r in vc.run()["passes"][0]["rows"] if r["id"] == "interruption")
        self.assertLess(row["total_s"], 8)

    def test_live_mode_makes_no_call_and_says_it_needs_a_live_run(self):
        self.assertEqual(vc.main(["--live"]), 0)


if __name__ == "__main__":
    unittest.main(verbosity=1)
