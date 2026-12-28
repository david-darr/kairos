"""Every host feature is registered once, with its default as a plain True or False (core/host_features.py). Python keeps
the last of two equal names without a word, so a second line could switch a feature on or off unseen.
Run: python scripts/test_host_features_names.py
"""
import ast
import sys
import unittest
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def registered(source: str) -> list[tuple[str, object]]:
    """Every name written in FEATURES, in order, duplicates included."""
    for node in ast.parse(source).body:
        if isinstance(node, ast.AnnAssign) and getattr(node.target, "id", "") == "FEATURES":
            return [(ast.literal_eval(key), ast.literal_eval(value)) for key, value in zip(node.value.keys, node.value.values)]
    raise AssertionError("FEATURES was not found")


class Names(unittest.TestCase):
    def setUp(self):
        self.names = registered((ROOT / "core" / "host_features.py").read_text(encoding="utf-8"))

    def test_no_name_is_listed_twice(self):
        self.assertEqual([name for name, count in Counter(name for name, _ in self.names).items() if count > 1], [])

    def test_defaults_are_plain_and_all_read(self):
        from core import host_features
        self.assertEqual([name for name, value in self.names if type(value) is not bool], [])
        self.assertEqual(host_features.FEATURES, dict(self.names))

    def test_the_check_sees_a_second_line(self):
        found = registered('FEATURES: dict[str, bool] = {"a": False, "b": True, "a": True}')
        self.assertEqual([name for name, count in Counter(name for name, _ in found).items() if count > 1], ["a"])


if __name__ == "__main__":
    unittest.main()
