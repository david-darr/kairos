"""Kip's look v4 on the backend (Kip companion update K0, 2026-12-03): the validator, the v3 read, the bot maker's parts.

A look is drawn from parts: {version: 4, character, shape, color, eyes, glasses, extra, texture}. The bite and the gold
point are not parts, so no field can turn them off. A look a v3 record can say is stored as v3 (the iPhone app keeps
working); a bot never gets Kairos's ink body or the three muted Kip colours.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_kip_look.py
"""
import os
import sys
import tempfile
import unittest
from pathlib import Path

_DATA = tempfile.TemporaryDirectory(prefix="kairos-kip-look-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from core import bot_maker_tools as maker  # noqa: E402
from services import agent_service as svc  # noqa: E402

GOOD = {"version": 4, "character": "ajar", "shape": "dome", "color": "#B5C7A5", "eyes": "wide", "glasses": "visor",
        "extra": "wings", "texture": "paper"}


class Vocabulary(unittest.TestCase):
    def test_retired_styles_preserve_parts(self):
        for texture in ("grain", "engraved", "halftone"):
            old = {**GOOD, "texture": texture}
            self.assertEqual(svc.validate_avatar(old), {**GOOD, "texture": "flat"})
            self.assertEqual(svc.avatar_as_v4(old), {**GOOD, "texture": "flat"})

    def test_materials_round_trip(self):
        for kind in ("soft3d", "fluffy", "clay", "plush", "glass"):
            look = {**GOOD, "texture": kind, "eyeFinish": "clay", "pointFinish": "glass", "trimFinish": "plush"}
            self.assertEqual(svc.validate_avatar(look), look)
            self.assertEqual(svc.avatar_as_v4(look), look)
            self.assertEqual(svc.validate_avatar({**look, "color": "ink"}, kip=True)["pointFinish"], "glass")
        for bad in ({**GOOD, "eyeFinish": "clay"}, {**look, "pointFinish": "hidden"}, {**look, "trimFinish": []}):
            with self.assertRaises(ValueError):
                svc.validate_avatar(bad)


    def test_the_parts_and_their_order(self):
        self.assertEqual(svc.AJAR_EYES, ("pill", "round", "wide", "bright", "level", "sleepy", "smiling", "small", "determined", "curious", "robotic"))
        self.assertEqual(svc.AJAR_GLASSES, ("none", "round", "half", "frames", "visor", "shades", "monocle", "square"))
        self.assertEqual(svc.AJAR_EXTRAS, ("none", "laurel", "quill", "rays", "scarf", "wings", "forelock", "sprig", "beanie", "crown", "headphones", "wizard", "halo", "bowtie", "cape", "backpack"))
        self.assertEqual(svc.AJAR_TEXTURES, ("flat", "pixel", "soft3d", "fluffy", "clay", "glass", "sketch", "plush", "neon", "paper", "retro", "mono"))
        self.assertEqual(svc.KIP_COLORS[:6], svc.AJAR_COLORS, "the six pastels stay first")
        self.assertEqual(svc.KIP_EXTRA_COLORS, ("#A9C9C2", "#C9A08A", "#A7A3C9"))
        self.assertEqual((maker.EYES, maker.GLASSES, maker.EXTRAS, maker.TEXTURES),
                         (svc.AJAR_EYES, svc.AJAR_GLASSES, svc.AJAR_EXTRAS, svc.AJAR_TEXTURES))


class Validator(unittest.TestCase):
    def test_every_part_validates_and_defaults_fill_in(self):
        for key, offered in (("eyes", svc.AJAR_EYES), ("glasses", svc.AJAR_GLASSES), ("extra", svc.AJAR_EXTRAS),
                             ("texture", svc.AJAR_TEXTURES)):
            for value in offered:
                self.assertTrue(svc.validate_avatar({**GOOD, key: value}))
        minimal = svc.validate_avatar({"version": 4, "shape": "round", "color": "#D9B260"})
        self.assertEqual(minimal["acc"], "none", "a bare v4 look is the plain v3 look")

    def test_unknown_parts_and_extra_fields_are_refused(self):
        for bad in ({**GOOD, "eyes": "x"}, {**GOOD, "glasses": "invalid"}, {**GOOD, "extra": "bow"},
                    {**GOOD, "texture": "plaid"}, {**GOOD, "eyes": ["pill"]}, {**GOOD, "character": "robot"},
                    {**GOOD, "shape": "blob"}, {"version": 4, "character": "ajar", "shape": "round"}):
            with self.assertRaises(ValueError, msg=str(bad)):
                svc.validate_avatar(bad)

    def test_the_bite_and_the_point_cannot_be_turned_off(self):
        for key in ("bite", "point", "gold", "gold_point", "no_bite", "hide_point"):
            for value in (False, None, 0, "off", "none"):
                with self.assertRaises(ValueError, msg=f"{key}={value!r}"):
                    svc.validate_avatar({**GOOD, key: value})

    def test_colours_ink_and_the_muted_three_belong_to_kip(self):
        for color in ("ink", "#A9C9C2", "#C9A08A", "#A7A3C9", "#a9c9c2"):
            with self.assertRaises(ValueError, msg=color):
                svc.validate_avatar({**GOOD, "color": color})
            self.assertEqual(svc.validate_avatar({**GOOD, "color": color}, kip=True)["color"], color.upper() if color != "ink" else "ink")
        for color in ("#123456", "red", "", None, 5):
            with self.assertRaises(ValueError):
                svc.validate_avatar({**GOOD, "color": color}, kip=True)
        for old in ({"version": 3, "character": "ajar", "shape": "round", "color": "ink", "acc": "none", "finish": "flat"},):
            with self.assertRaises(ValueError):
                svc.validate_avatar(old, kip=True)


class Storage(unittest.TestCase):
    def test_a_look_a_v3_record_can_say_is_stored_as_v3(self):
        plain = {**GOOD, "eyes": "pill", "glasses": "none", "extra": "scarf", "texture": "flat"}
        self.assertEqual(svc.validate_avatar(plain), {"version": 3, "character": "ajar", "shape": "dome", "color": "#B5C7A5",
                                                      "acc": "scarf", "finish": "flat"})
        specs = {**plain, "extra": "none", "glasses": "round", "texture": "flat"}
        self.assertEqual(svc.validate_avatar(specs)["acc"], "spectacles")

    def test_a_look_that_needs_v4_is_stored_as_v4(self):
        for change in ({"eyes": "round"}, {"glasses": "half"}, {"glasses": "round", "extra": "laurel"}, {"extra": "wings"},
                       {"texture": "pixel"}, {"texture": "retro"}):
            base = {**GOOD, "eyes": "pill", "glasses": "none", "extra": "none", "texture": "flat"}
            self.assertEqual(svc.validate_avatar({**base, **change})["version"], 4, str(change))
        self.assertEqual(svc.validate_avatar({**GOOD, "color": "ink"}, kip=True)["version"], 4)

    def test_v3_reads_as_v4(self):
        v3 = {"version": 3, "character": "ajar", "shape": "tall", "color": "#D99A92", "acc": "spectacles", "finish": "halftone"}
        self.assertEqual(svc.avatar_as_v4(v3), {"version": 4, "character": "ajar", "shape": "tall", "color": "#D99A92",
                                                "eyes": "pill", "glasses": "round", "extra": "none", "texture": "flat"})
        v3["acc"] = "quill"
        self.assertEqual(svc.avatar_as_v4(v3)["extra"], "quill")
        self.assertEqual(svc.avatar_as_v4(GOOD), GOOD)
        self.assertIsNone(svc.avatar_as_v4({"form": "round"}))
        self.assertIsNone(svc.avatar_as_v4(None))

    def test_a_round_trip_is_stable(self):
        for look in (GOOD, {**GOOD, "eyes": "pill", "glasses": "round", "extra": "none", "texture": "flat"}):
            once = svc.validate_avatar(look)
            self.assertEqual(svc.validate_avatar(svc.avatar_as_v4(once)), once)

    def test_v4_looks_are_not_taken_for_stale_by_the_upgrade(self):
        self.assertTrue(svc.is_ajar(GOOD))
        self.assertTrue(svc.is_ajar({"version": 3, "character": "ajar"}))
        self.assertFalse(svc.is_ajar({"version": 2, "character": "ajar"}))


class BotMaker(unittest.TestCase):
    def test_parts_by_name(self):
        look = maker._look({"shape": "hex", "eyes": "bright", "glasses": "frames", "extra": "sprig", "texture": "retro"}, "Nova")
        self.assertEqual((look["version"], look["eyes"], look["glasses"], look["extra"], look["texture"]), (4, "bright", "frames", "sprig", "retro"))

    def test_the_older_accessory_name_still_works(self):
        self.assertEqual(maker._look({"accessory": "spectacles"}, "Nova")["acc"], "spectacles")
        self.assertEqual(maker._look({"accessory": "laurel"}, "Nova")["acc"], "laurel")

    def test_unknown_parts_are_refused_and_unnamed_parts_are_kept(self):
        for key in ("eyes", "glasses", "extra", "texture"):
            with self.assertRaises(maker.Refused):
                maker._look({key: "bogus"}, "Nova")
        current = svc.validate_avatar(GOOD)
        self.assertIsNone(maker._look({}, "Nova", current))
        changed = maker._look({"eyes": "small"}, "Nova", current)
        self.assertEqual((changed["eyes"], changed["glasses"], changed["extra"], changed["texture"]), ("small", "visor", "wings", "paper"))
        again = maker._look({"color": "rose"}, "Nova", svc.validate_avatar({"version": 3, "character": "ajar", "shape": "tall", "color": "#D9B260", "acc": "scarf", "finish": "flat"}))
        self.assertEqual((again["acc"], again["color"]), ("scarf", "#D99A92"))

    def test_the_schema_lists_the_parts(self):
        for key, offered in (("eyes", svc.AJAR_EYES), ("glasses", svc.AJAR_GLASSES), ("extra", svc.AJAR_EXTRAS), ("texture", svc.AJAR_TEXTURES)):
            self.assertEqual(tuple(maker._LOOK_PROPS[key]["enum"]), offered)


if __name__ == "__main__":
    unittest.main()
