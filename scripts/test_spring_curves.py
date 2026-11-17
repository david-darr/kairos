"""The motion springs in the stylesheet match their generator (iOS design audit, 2026-11-16).

static/css/redesign-motion.css holds the iPhone app's springs as CSS linear() curves, made by
scripts/spring_curves.py from Palette.swift's Motion values. This fails if someone edits one
without the other, and checks the curves still behave like the springs they stand for.

No app or browser is started.
Run: python scripts/test_spring_curves.py
"""
import re
import sys
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO / "scripts"))
import spring_curves  # noqa: E402

MOTION = (REPO / "static" / "css" / "redesign-motion.css").read_text(encoding="utf-8")


def declared(name: str) -> str:
    match = re.search(rf"{re.escape(name)}:\s*([^;]+);", MOTION)
    return match.group(1).strip() if match else ""


class SpringCurveTests(unittest.TestCase):
    def test_stylesheet_matches_the_generator(self):
        for line in spring_curves.css().splitlines():
            name, value = line.strip().rstrip(";").split(": ", 1)
            self.assertEqual(declared(name), value, f"{name}: run python scripts/spring_curves.py and paste")

    def test_curves_start_at_rest_and_end_at_one(self):
        for name in spring_curves.SPRINGS:
            points = [float(p) for p in declared(f"--rd-spring-{name}")[len("linear("):-1].split(",")]
            self.assertEqual((points[0], points[-1]), (0.0, 1.0), name)

    def test_bouncy_overshoots_more_than_snappy_and_sheet_barely(self):
        peak = {name: max(float(p) for p in declared(f"--rd-spring-{name}")[len("linear("):-1].split(","))
                for name in spring_curves.SPRINGS}
        self.assertGreater(peak["bouncy"], peak["snappy"])
        self.assertLess(peak["sheet"], 1.01)
        self.assertLess(peak["bouncy"], 1.05)


if __name__ == "__main__":
    unittest.main()
