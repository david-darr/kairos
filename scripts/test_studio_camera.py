"""Studio render builder: camera continuity at each join and the 9:16 composition per shot (core/studio_camera.py,
host feature studio_camera_checks). Offline and numeric: no render, no model."""
import copy
import math
import os
import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.test_data_support import TestDataDirectory
fixture = TestDataDirectory(prefix="studio-camera-")
os.environ["JARVIS_DATA_DIR"] = fixture.name

from fastapi import FastAPI
from fastapi.testclient import TestClient
from core import settings, studio_camera as cam, video_store
from core.middleware import require_user
from routes import video_routes
from scripts.feature_isolation import start_off
start_off("studio_camera_checks")  # on for everyone; each test here switches on what it checks


def project(*beats, **changes):
    return {"id": "0123456789ab", "title": "Camera", "look": "sport", "bpm": 120, "fps": 30, "aspects": ["16:9", "9:16"],
            "beats": list(beats), "music": {"mood": "calm", "volume": .5}, **changes}


def beat(i, kind="statement", bars=2, **extra):
    return {"id": i, "kind": kind, "bars": bars, "text": "Meet the new way", **extra}


def element(beat_id, t, x, y, w, h, kind="text", **extra):
    return {"time": t, "elements": [{"beat": beat_id, "kind": kind, "x": x, "y": y, "w": w, "h": h, **extra}]}


def findings(report, kind):
    return [f for f in report["findings"] if f["kind"] == kind]


class Camera2D(unittest.TestCase):
    def test_the_camera_mirrors_the_motion_engine(self):
        self.assertEqual(cam.camera_state({"camera": "push"}, 1)["scale"], 1.075)
        self.assertEqual(cam.camera_state({"camera": "push"}, 0)["scale"], 1)
        self.assertAlmostEqual(cam.camera_state({"camera": "push", "push": .25}, 1)["scale"], 1.25)
        self.assertAlmostEqual(cam.camera_state({"camera": "still", "push": .12}, 1)["scale"], 1.12, msg="a Push in pushes a still shot")
        self.assertEqual(cam.camera_state({"camera": "pull", "push": .3}, 0)["scale"], 1.075)
        self.assertEqual(cam.camera_state({"camera": "pull"}, 1)["scale"], 1)
        self.assertEqual(cam.camera_state({"camera": "pan"}, 0)["scale"], 1.04)
        self.assertAlmostEqual(cam.camera_state({"camera": "pan"}, 1)["dx"], .0175)
        self.assertEqual([cam.travel({"camera": c}) for c in ("push", "pull", "pan", "still", "shake")], ["in", "out", "right", "none", "none"])

    def test_the_same_numbers_as_layout_js(self):
        text = (ROOT / "static/motion/layout.js").read_text(encoding="utf-8")
        self.assertIn("share = push > 0 ? push : .075", text)
        self.assertIn("1 + share * k", text)
        self.assertIn("1.075 - .075 * k", text)
        self.assertIn("(k - .5) * .035", text)
        self.assertEqual(cam.SAFE["16:9"], (.05, .05, .90, .90))
        self.assertIn("y: h * (portrait ? .13 : .05)", text)
        self.assertIn("h: h * (portrait ? .70 : .90)", text)

    def test_film_defaults_equal_film_js(self):
        text = (ROOT / "static/motion/film.js").read_text(encoding="utf-8")
        block = text[text.index("export const DEFAULTS"):text.index("function normalizeKeys")]
        for name, row in cam.FILM.items():
            body = block[block.index(f"  {name}: {{"):]
            body = body[:body.index("atmosphere:")]
            anchor = [float(x) for x in re.search(r"anchor: \[([^\]]+)\]", body).group(1).split(",")]
            self.assertEqual(tuple(anchor), tuple(row["anchor"]), name)
            self.assertEqual(float(re.search(r"radius: ([\d.]+)", body).group(1)), row["radius"], name)
            keys = re.findall(r"\{ pos: \[([^\]]+)\], look: \[([^\]]+)\], lens: (\d+)", body)
            self.assertEqual(len(keys), 2, name)
            for (pos, look, lens), want in zip(keys, row["camera"]):
                self.assertEqual((tuple(float(x) for x in pos.split(",")), tuple(float(x) for x in look.split(",")), float(lens)), want, name)

    def test_project_and_unproject_are_inverses(self):
        box, state = {"x": 400, "y": 300, "w": 500, "h": 200}, {"scale": 1.2, "dx": .02, "dy": 0}
        moved = cam.project_box(box, (1920, 1080), state)
        self.assertAlmostEqual(moved["w"], 600)
        back = cam.unproject_box(moved, (1920, 1080), state)
        for k in box:
            self.assertAlmostEqual(back[k], box[k], places=6)
        self.assertEqual(cam.project_box(box, (1920, 1080), {"scale": 1, "dx": 0, "dy": 0}), box)


class Joins(unittest.TestCase):
    def test_a_push_that_meets_a_still_jumps_and_a_dissolve_free_cut_is_named(self):
        p = project(beat("a", camera="push"), beat("b", camera="still"))
        report = cam.join_checks(p)
        jump = findings(report, "scale_jump")
        self.assertEqual(len(jump), 1)
        self.assertEqual(jump[0]["severity"], "noticeable")
        self.assertAlmostEqual(jump[0]["evidence"]["ratio"], 1 / 1.075, places=3)
        self.assertEqual(report["joins"][0]["frame"], 120, "a 4 s beat at 30 fps ends at frame 120: the join is half-open")

    def test_matching_scales_and_an_intentional_cut(self):
        ok = cam.join_checks(project(beat("a", camera="push"), beat("b", camera="pull")))
        self.assertEqual(findings(ok, "scale_jump"), [], "a push ending at 1.075 meets a pull starting at 1.075")
        self.assertEqual(len(findings(ok, "direction_reversal")), 1, "but in, then straight out, turns the camera round at the cut")
        kept = cam.join_checks(project(beat("a", camera="push", transition="cut"), beat("b", camera="still")))
        jump = findings(kept, "scale_jump")[0]
        self.assertEqual(jump["severity"], "note")
        self.assertIn("Kept", jump["message"])
        self.assertTrue(kept["joins"][0]["intentional"])

    def test_a_transition_covers_a_jump_and_is_said(self):
        covered = cam.join_checks(project(beat("a", camera="push", transition="zoom"), beat("b", camera="still")))
        jump = findings(covered, "scale_jump")[0]
        self.assertEqual(jump["severity"], "note")
        self.assertIn("zoom transition covers it", jump["message"])
        self.assertEqual((covered["noticeable"], covered["major"]), (0, 0))
        self.assertFalse(covered["joins"][0]["intentional"], "not an intentional cut: a transition")

    def test_a_reversal_of_direction(self):
        # a pull that ends at scale 1 against a push: a pull travels out, so out then in is flagged
        report = cam.join_checks(project(beat("a", camera="pull"), beat("b", camera="push")))
        self.assertEqual(len(findings(report, "direction_reversal")), 1)
        self.assertEqual(findings(report, "direction_reversal")[0]["evidence"], {"before": "out", "after": "in"})

    def test_target_bounds_are_projected_through_the_camera(self):
        # a picture reported at progress .75 of a push; at the cut its scale is 1.075 and it leaves the safe area
        p = project(beat("a", "image", camera="push"), beat("b", "statement", camera="still"))
        sample = element("a", 3.0, x=80, y=100, w=1760, h=880, kind="image")
        report = cam.join_checks(p, "16:9", [sample])
        out = report["joins"][0]["out"]
        self.assertTrue(out["measured"])
        self.assertFalse(out["bounds_ok"])
        self.assertTrue(findings(report, "target_outside_safe"))
        self.assertGreater(out["target"]["w"], 1760, "pushed in, the picture is wider than measured at .75")
        # the same picture inside the safe area stays inside
        small = element("a", 3.0, x=500, y=300, w=900, h=400, kind="image")
        ok = cam.join_checks(p, "16:9", [small])
        self.assertTrue(ok["joins"][0]["out"]["bounds_ok"])
        self.assertEqual(findings(ok, "target_outside_safe"), [])
        self.assertTrue(any("b: no rendered layout sample" in m for m in ok["unmeasured"]), "what was not measured is said")

    def test_text_does_not_move_with_the_camera_and_low_contrast_is_found(self):
        p = project(beat("a", camera="push"), beat("b"))
        sample = element("a", 3.0, x=200, y=300, w=900, h=200, color="#777777", bg="#808080")
        report = cam.join_checks(p, "16:9", [sample])
        self.assertEqual(report["joins"][0]["out"]["target"]["x"], 200.0, "copy stays on its grid")
        low = findings(report, "low_contrast")
        self.assertEqual(len(low), 1)
        self.assertEqual(low[0]["severity"], "major")
        good = cam.join_checks(p, "16:9", [element("a", 3.0, x=200, y=300, w=900, h=200, color="#ffffff", bg="#000000")])
        self.assertEqual(findings(good, "low_contrast"), [])

    def test_hold_length_and_the_editors_hold_title(self):
        free = cam.title_hold({"bars": 2}, 120)
        self.assertEqual((free["span"], free["held"], free["met"]), (1.5, 2.12, True))
        three = cam.title_hold({"bars": 2, "hold_title": 3}, 120)
        self.assertEqual((three["span"], three["held"]), (.62, 3.0))
        self.assertFalse(cam.title_hold({"bars": 2, "hold_title": 4}, 120)["met"], "longer than the shot: said, not faked")
        short = cam.join_checks(project(beat("a", bars=.5), beat("b", bars=2, hold_title=4)))
        kinds = [(f["kind"], f["evidence"]["beat"]) for f in short["findings"] if f["kind"] == "short_hold"]
        self.assertEqual(kinds, [("short_hold", "a"), ("short_hold", "b")])
        self.assertEqual(short["joins"][0]["holds"]["a"], .34)
        self.assertEqual(findings(cam.join_checks(project(beat("a"), beat("b"))), "short_hold"), [])


class FilmShots(unittest.TestCase):
    def shot(self, i, env="mountains", **shot):
        return {"id": i, "kind": "shot", "seconds": 4, "shot": {"environment": env, **shot}}

    def test_a_subject_projects_through_the_pinhole(self):
        s = cam.film_subject(self.shot("a", "void"), 0)
        self.assertAlmostEqual(s["x"], 0, places=6)
        self.assertAlmostEqual(s["y"], 0, places=6)
        self.assertAlmostEqual(s["depth"], 5)
        self.assertAlmostEqual(s["r"], .5 / (5 * (18 / 50)), places=6)
        self.assertGreater(cam.film_subject(self.shot("a", "void"), 1)["r"], s["r"], "the void's camera creeps in")

    def test_a_film_cut_that_changes_the_subject_size_a_lot_and_a_bad_match(self):
        wide = {"id": "w", "kind": "shot", "seconds": 4, "shot": {"environment": "mist", "camera": [
            {"pos": [.07, -.03, .95], "look": [-.01, -.03, 0], "lens": 24}, {"pos": [.13, .03, .7], "look": [.03, .04, 0], "lens": 24}]}}
        close = {"id": "c", "kind": "shot", "seconds": 4, "shot": {"environment": "mist", "camera": [
            {"pos": [.07, -.03, .25], "look": [-.01, -.03, 0], "lens": 100}, {"pos": [.13, .03, .2], "look": [.03, .04, 0], "lens": 100}]}}
        report = cam.join_checks(project(wide, close))
        jump = findings(report, "scale_jump")
        self.assertEqual(len(jump), 1)
        self.assertGreater(jump[0]["evidence"]["ratio"], cam.FILM_SCALE_JUMP)
        matched = copy.deepcopy(wide)
        matched["shot"]["into_next"] = "match"
        report = cam.join_checks(project(matched, close))
        self.assertEqual(findings(report, "scale_jump"), [], "a match cut is judged on position, not size")

    def test_screen_travel_that_reverses_across_a_film_cut(self):
        left = {"id": "l", "kind": "shot", "seconds": 4, "shot": {"environment": "void", "camera": [
            {"pos": [-1, 0, 5], "look": [-1, 0, 0], "lens": 50}, {"pos": [1, 0, 5], "look": [1, 0, 0], "lens": 50}]}}
        right = {"id": "r", "kind": "shot", "seconds": 4, "shot": {"environment": "void", "camera": [
            {"pos": [1, 0, 5], "look": [1, 0, 0], "lens": 50}, {"pos": [-1, 0, 5], "look": [-1, 0, 0], "lens": 50}]}}
        self.assertEqual(len(findings(cam.join_checks(project(left, right)), "direction_reversal")), 1)
        self.assertEqual(findings(cam.join_checks(project(left, copy.deepcopy(left))), "direction_reversal"), [])


class Portrait(unittest.TestCase):
    def test_the_crop_is_a_uniform_scale_of_the_same_height_never_a_stretch(self):
        plan = cam.portrait_plan(project(beat("a"), beat("b")))
        self.assertEqual(plan["scale"], round(1920 / 1080, 4))
        self.assertEqual(plan["crop_width"], round(1080 / (1920 / 1080), 2))
        for row in plan["beats"]:
            self.assertFalse(row["stretch"])
            self.assertEqual(row["crop"]["h"], 1080)
            self.assertAlmostEqual(row["crop"]["w"] / row["crop"]["h"], 9 / 16, places=3, msg="the window has the portrait's own shape")
            self.assertEqual(row["anchor"]["source"], "default")
            self.assertIsNone(row["fits"], "no sample, no verdict")
        guides = plan["guides"]
        self.assertEqual({k: round(v, 1) for k, v in guides["title_safe"].items()}, {"x": 54, "y": 249.6, "w": 972, "h": 1344})
        self.assertEqual(guides["caption_band"]["y"], 1344)

    def test_a_narrow_target_fits_and_a_wide_one_proposes_other_framing(self):
        p = project(beat("narrow"), beat("wide"), beat("offcentre"))
        samples = [element("narrow", 2.0, x=800, y=400, w=320, h=200),
                   element("wide", 6.0, x=200, y=400, w=1500, h=200),
                   element("offcentre", 10.0, x=1500, y=300, w=300, h=300)]
        plan = cam.portrait_plan(p, samples)
        rows = {r["beat"]: r for r in plan["beats"]}
        self.assertTrue(rows["narrow"]["fits"])
        self.assertEqual(rows["narrow"]["proposals"], [])
        self.assertEqual(rows["narrow"]["anchor"]["source"], "measured")
        self.assertAlmostEqual(rows["narrow"]["anchor"]["x"], .5, places=3)
        self.assertTrue(rows["offcentre"]["fits"], "the crop follows the anchor to the target")
        self.assertFalse(rows["wide"]["fits"])
        kinds = [x["kind"] for x in rows["wide"]["proposals"]]
        self.assertEqual(kinds, ["bring_in", "stack_copy", "recompose_portrait"])
        self.assertNotIn("stretch", " ".join(x["message"].lower() for x in rows["wide"]["proposals"]).replace("never", ""))
        bring = rows["wide"]["proposals"][0]
        self.assertAlmostEqual(bring["target_scale"], 972 / (1500 * 1920 / 1080), places=2)
        self.assertGreaterEqual(rows["wide"]["proposals"][1]["lines"], 3)
        self.assertEqual(plan["failing"], ["wide"])

    def test_a_target_that_fits_across_but_sits_off_centre_is_recentred(self):
        p = project(beat("a"))
        plan = cam.portrait_plan(p, [element("a", 1.0, x=60, y=300, w=300, h=300)])
        row = plan["beats"][0]
        self.assertTrue(row["fits"] or row["proposals"][0]["kind"] == "recentre")


class Routes(unittest.TestCase):
    def setUp(self):
        app = FastAPI()
        app.include_router(video_routes.router)
        app.dependency_overrides[require_user] = lambda: "alice"
        self.client = TestClient(app)

    def tearDown(self):
        settings.update_settings(host_features={})

    def test_off_404_on_then_the_checks_with_nothing_rendered(self):
        v = video_store.create(title="Camera", look="sport", bpm=120, fps=30, aspects=["16:9", "9:16"], music={"mood": "calm", "volume": .5},
                               beats=[beat("a", camera="push"), beat("b")], owner="alice", chat_key_="chat-alice")
        self.assertEqual(self.client.get(f"/api/videos/{v['id']}/camera-checks").status_code, 404)
        settings.update_settings(host_features={"studio_camera_checks": True})
        got = self.client.get(f"/api/videos/{v['id']}/camera-checks")
        self.assertEqual(got.status_code, 200, got.text)
        body = got.json()
        self.assertFalse(body["joins"]["measured"])
        self.assertEqual(len(body["joins"]["joins"]), 1)
        self.assertEqual(body["portrait"]["beats"][0]["fits"], None)
        self.assertEqual(self.client.get(f"/api/videos/{v['id']}/camera-checks", params={"aspect": "9:16"}).json()["joins"]["aspect"], "9:16")


if __name__ == "__main__":
    unittest.main()
