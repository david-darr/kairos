"""The five iPhone bot shapes on the desktop (unit 3b, 2026-11-17): validation, the bot maker's schema, and the two traps.

Trap 1: an old avatar's shape is picked by seed over the ORIGINAL three shapes, so growing the list changes no stored bot.
Trap 2: the old v1 forms "scallop" and "hexagon" are NOT mapped to the new Scallop and Hex (David, 2026-11-16).

    .venv\Scripts\python.exe -B -X utf8 scripts\test_bots_shapes.py
"""
import sys
import tempfile
import os
import unittest
from pathlib import Path

_DATA = tempfile.TemporaryDirectory(prefix="kairos-bots-shapes-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from core import bot_maker_tools as maker  # noqa: E402
from services import agent_service as svc  # noqa: E402

ORIGINAL = ("round", "squircle", "tall")
NEW = ("dome", "wide", "hex", "scallop", "ghost", "pebble", "capsule", "star", "cloud", "diamond", "sprout", "mochi", "shield", "cat", "octopus")
SPEC = {"version": 3, "character": "ajar", "color": "#D9B260", "acc": "none", "finish": "flat"}


class Shapes(unittest.TestCase):
    def test_the_vocabulary_is_the_original_three_then_the_five_new_ones(self):
        self.assertEqual(svc.AJAR_SHAPES, ORIGINAL + NEW)
        self.assertEqual(maker.SHAPES, ORIGINAL + NEW)

    def test_every_shape_validates_and_unknown_ones_do_not(self):
        for shape in ORIGINAL + NEW:
            self.assertEqual(svc.validate_avatar({**SPEC, "shape": shape}, "a1")["shape"], shape)
        for bad in ("hexagon", "Dome", "", "blob"):
            with self.assertRaises(ValueError):
                svc.validate_avatar({**SPEC, "shape": bad}, "a1")

    def test_old_avatars_keep_their_shape(self):
        # Shapes the ORIGINAL code gave: ORIGINAL[hash % 3]. The ids cover all three results.
        seen = set()
        for index in range(60):
            agent_id = f"agent-{index}"
            expected = ORIGINAL[svc._hash_id(agent_id) % 3]
            seen.add(expected)
            self.assertEqual(svc.ajar_from_legacy(None, agent_id)["shape"], expected, agent_id)
            self.assertEqual(svc.ajar_from_legacy({"form": "cloud"}, agent_id)["shape"], expected, agent_id)
        self.assertEqual(seen, set(ORIGINAL))

    def test_old_scallop_and_hexagon_forms_are_not_mapped_to_the_new_shapes(self):
        for form in ("scallop", "hexagon"):
            for index in range(30):
                agent_id = f"agent-{index}"
                shape = svc.ajar_from_legacy({"form": form}, agent_id)["shape"]
                self.assertEqual(shape, ORIGINAL[svc._hash_id(agent_id) % 3], (form, agent_id))
                self.assertIn(shape, ORIGINAL)

    def test_the_old_form_names_that_did_map_still_map(self):
        self.assertEqual(svc.ajar_from_legacy({"form": "pill"}, "x")["shape"], "tall")
        self.assertEqual(svc.ajar_from_legacy({"form": "bean"}, "x")["shape"], "tall")
        self.assertEqual(svc.ajar_from_legacy({"form": "squircle"}, "x")["shape"], "squircle")

    def test_the_bot_maker_accepts_each_shape_and_refuses_others(self):
        for shape in ORIGINAL + NEW:
            self.assertEqual(maker._look({"shape": shape}, "Nova")["shape"], shape)
        with self.assertRaises(maker.Refused):
            maker._look({"shape": "hexagon"}, "Nova")
        for name in ("Nova", "Echo", "Scout", "Inbox", "Ledger"):
            seed = sum(ord(c) for c in name)
            self.assertEqual(maker._look({"color": "gold"}, name)["shape"], ORIGINAL[seed % 3])
        self.assertEqual(tuple(maker._LOOK_PROPS["shape"]["enum"]), ORIGINAL + NEW)


if __name__ == "__main__":
    unittest.main()
