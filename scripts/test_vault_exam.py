"""The made-up vault and its questions (fixtures/vault_exam.py) stay fair, and the exam (vault_exam.py) counts what it says."""
import importlib.util
import re
import statistics
import sys
import unittest
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "scripts")]
import test_data_support  # noqa: E402,F401  temp data, and no real models

_spec = importlib.util.spec_from_file_location("vault_exam_run", ROOT / "scripts" / "vault_exam.py")
run = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(run)
exam = run.exam


class Fixture(unittest.TestCase):
    def setUp(self):
        self.notes = exam.notes()

    def test_two_hundred_notes_as_long_as_real_ones_the_same_each_time(self):
        self.assertEqual(len(self.notes), 200)
        self.assertEqual(self.notes, exam.notes())
        self.assertGreater(statistics.median(map(len, self.notes.values())), 3_500)

    def test_every_link_leads_to_a_note(self):
        names = {Path(p).stem for p in self.notes}
        self.assertEqual([], [(p, t) for p, text in self.notes.items() for t in re.findall(r"\[\[([^\]]+)\]\]", text) if t not in names])

    def test_sixty_questions_ten_of_each_kind(self):
        self.assertEqual(Counter(q["kind"] for q in exam.QUESTIONS), {k: 10 for k in (*run.KINDS, "absent")})
        for q in exam.QUESTIONS:
            self.assertEqual(len(q["gold"]), {"absent": 0, "linked": 2}.get(q["kind"], 1), q["ask"])

    def test_the_fresh_ones_are_others_and_each_has_a_model_s_words(self):
        asked = {q["ask"] for q in exam.QUESTIONS}
        self.assertEqual(Counter(q["kind"] for q in run.FRESH), {k: 10 for k in ("named", "other", "linked", "date", "absent")})
        self.assertFalse(asked & {q["ask"] for q in run.FRESH})
        self.assertEqual([], [a for a in asked | {q["ask"] for q in run.FRESH} if not run.CALLS[a]["query"]])

    def test_an_answer_stands_in_one_place(self):
        for q in exam.QUESTIONS + run.FRESH:
            for path, heading in q["gold"]:
                text = exam.passage(path, heading)
                self.assertEqual([p for p, t in self.notes.items() if text in t], [path], q["ask"])

    def test_a_question_over_two_notes_goes_along_a_link(self):
        for q in exam.QUESTIONS:
            if q["kind"] == "linked":
                first, second = q["gold"]
                self.assertIn(f"[[{Path(second[0]).stem}]]", exam.passage(*first), q["ask"])

    def test_other_words_means_other_words(self):
        stems = lambda text: {w[:5] for w in run.small_words_out(text.lower()).split()}
        for q in exam.QUESTIONS:
            if q["kind"] == "other":
                path, heading = q["gold"][0]
                self.assertEqual(set(), stems(q["ask"]) & stems(f"{path} {heading} {exam.passage(path, heading)}"), q["ask"])


class Counting(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        run.prepare()

    def test_a_way_that_shows_the_passage_needs_no_reading(self):
        q = next(q for q in exam.QUESTIONS if q["kind"] == "named")
        got = run.sit(q, lambda words, other: (exam.passage(*q["gold"][0]), [q["gold"][0][0]]), run.SAID)
        self.assertEqual((got["place"], got["answered"], got["reads"]), (1, True, 0))

    def test_a_way_that_finds_nothing_has_no_answer(self):
        rows = [{**run.sit(q, lambda words, other: ("", []), run.SAID), "kind": q["kind"]} for q in exam.QUESTIONS]
        self.assertEqual((run.line(rows)["first5"], run.line(rows)["answered"], run.line(rows)["most"]), (0, 0, 0))

    def test_it_reads_three_notes_at_most_and_one_more_along_the_link(self):
        q = next(q for q in exam.QUESTIONS if q["kind"] == "linked")
        wrong = [p for p in self.order() if p not in dict(q["gold"])][:9]
        self.assertEqual(run.sit(q, lambda words, other: ("", wrong), run.SAID)["reads"], 3)
        got = run.sit(q, lambda words, other: ("", [q["gold"][0][0]]), run.SAID)
        self.assertEqual((got["reads"], got["answered"]), (2, True))

    @staticmethod
    def order():
        return sorted(run.NOTES)


if __name__ == "__main__":
    unittest.main()
