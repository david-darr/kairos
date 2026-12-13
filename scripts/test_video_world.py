"""The 2.5D World pack (core/video_world.py): the world beat's validation, word times, the word-timed sound effects mixed
from the existing effect kinds, and the rule check's maths. No Electron; the frames are checked by
scripts/test_world_engine.cjs (world.js, pure) and video-render-smoke --world (real frames, two mounts compared)."""
import copy
import os
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.test_data_support import TestDataDirectory
fixture = TestDataDirectory(prefix="video-world-test-")
os.environ["JARVIS_DATA_DIR"] = fixture.name
import numpy as np
from core import character_store, style_packs, video_audio, video_store, video_world

A, B, C, D = "a00000000001", "b00000000002", "c00000000003", "d00000000004"


def world(**changes):
    return {"set": "street", "cast": [{"character": A}, {"character": B}, {"character": C}], **changes}


def project(beats, **changes):
    cast = [{"character": cid, "version": 1, "design": character_store.starter_role(fam)}
            for cid, fam in ((A, "round"), (B, "triangle"), (C, "square"))]
    cast.append({"character": D, "version": 1, "design": character_store.starter_3d("round")})
    return {"id": "0123456789ab", "title": "World", "look": "sport", "bpm": 120, "fps": 30, "aspects": ["9:16"], "cast": cast,
            "music": {"mood": "playful", "volume": .5}, "beats": beats, **changes}


def beat(bid="w", say=None, **wchanges):
    b = {"id": bid, "kind": "world", "bars": 2, "world": world(**wchanges)}
    if say:
        b["say"] = say
    return b


class Validation(unittest.TestCase):
    def bad(self, p, path, *words):
        with self.assertRaises(ValueError) as caught:
            video_store.validate(copy.deepcopy(p))
        self.assertIn(path, str(caught.exception))
        for word in words:
            self.assertIn(word, str(caught.exception))

    def test_defaults_are_filled_and_the_beat_validates(self):
        p = video_store.validate(project([beat(say="Three friends meet at the market today.")]))
        w = p["beats"][0]["world"]
        self.assertEqual((w["time"], w["seed"], w["faces"], w["extras"], w["ambient"]), ("day", 1, "white", 3, True))
        self.assertEqual([m["x"] for m in w["cast"]], [-.6, 0, .6])
        self.assertEqual(w["camera"], [{"shot": "wide", "move": "push", "on": "all", "side": 0, "cut": False}])
        self.assertEqual(style_packs.BUILT_IN["world-25d"]["renderers"], ["threejs"])

    def test_every_set_time_shot_move_prop_and_sound(self):
        for s in video_world.SETS:
            for t in video_world.TIMES:
                video_store.validate(project([beat(set=s, time=t)]))
        keys = [{"shot": "wide", "move": "push"}] + [{"at": {"t": i * .2 + .1}, "shot": s, "move": m}
                                                     for i, (s, m) in enumerate(zip(video_world.SHOTS, video_world.MOVES))]
        props = [{"kind": k, "x": .1, "y": .5} for k in video_world.PROPS]
        actions = [{"at": {"t": .1}, "sfx": s} for s in video_world.SFX]
        video_store.validate(project([beat(camera=keys[:8], props=props, actions=actions)]))

    def test_wrong_fields_are_named(self):
        say = "One two three four."
        self.bad(project([beat(set="moon")]), "beats[0].world.set", "street")
        self.bad(project([beat(colour="red")]), "beats[0].world.colour", "unknown world field")
        self.bad(project([beat(cast=[{"character": A, "facing": 0}])]), "beats[0].world.cast[0].facing", "cannot face itself")
        self.bad(project([beat(cast=[{"character": A, "speaking": True}, {"character": B, "speaking": True}])]), "beats[0].world.cast", "one narrator")
        self.bad(project([beat(cast=[{"character": A}, {"character": A}])]), "beats[0].world.cast[1].character", "once per beat")
        self.bad(project([beat(say=say, camera=[{"shot": "wide", "at": {"word": 1}}])]), "beats[0].world.camera[0].at", "first camera key")
        self.bad(project([beat(say=say, camera=[{"shot": "wide"}, {"at": {"word": 9}}])]), "beats[0].world.camera[1].at.word", "0 to 3")
        self.bad(project([beat(camera=[{"shot": "wide"}, {"at": {"word": 0}}])]), "beats[0].world.camera[1].at.word", "no line")
        self.bad(project([beat(say=say, actions=[{"at": {"word": 1}, "action": "wave"}])]), "beats[0].world.actions[0].on", "who does it")
        self.bad(project([beat(say=say, actions=[{"at": {"word": 1}}])]), "beats[0].world.actions[0]", "at least one")
        self.bad(project([beat(say=say, actions=[{"at": {"word": 1}, "sfx": "laser"}])]), "beats[0].world.actions[0].sfx", "boom")
        self.bad(project([beat(cast=[{"character": A, "move": {"y": .5}}])]), "beats[0].world.cast[0].move", "walks to")
        self.bad(project([beat(extras=9)]), "beats[0].world.extras", "0 to 8")

    def test_world_beats_cast_drawn_characters_only_and_render_with_three_js(self):
        self.bad(project([beat(cast=[{"character": D}])]), "beats[0].world.cast[0].character", "role figure")
        self.bad(project([beat(cast=[{"character": "e00000000005"}])]), "beats[0].world.cast[0].character", "cast with its version")
        self.bad(project([beat()], renderer="blender"), "renderer", "three.js only")
        self.bad(project([{"id": "t", "kind": "title", "bars": 1, "text": "Hi", "world": world()}]), "beats[0].world", "only a world beat")
        p = video_store.validate(project([beat()]))
        from core import video_blender
        self.assertEqual(video_blender.effective(p), "threejs")

    def test_punch_captions_are_a_caption_style(self):
        p = video_store.validate(project([beat(say="Hello there.")], narration={"voice": "af_heart", "captions": True, "caption_style": "punch"}))
        self.assertEqual(p["narration"]["caption_style"], "punch")


class Times(unittest.TestCase):
    def test_words_share_the_line_by_letters_before_alignment_then_use_the_aligned_times(self):
        b = {"say": "ab abcd", "seconds": 2.7}
        # speech = 2.7 - .25 - .45 = 2.0 s over (2 + 1) + (4 + 1) = 8 letters: the second word starts .25 + .75 s in.
        self.assertEqual([round(t, 6) for t in video_world.word_times(b)], [.25, 1.0])
        b["spoken"] = {"seconds": 1.2, "words": [[.3, .6], [.7, 1.4]]}
        self.assertEqual(video_world.word_times(b), [.3, .7])
        self.assertAlmostEqual(video_world.event_time(b, {"word": 1, "after": .2}), .9)
        self.assertEqual(video_world.event_time(b, {"word": 5}), .7)          # past the line's end: its last word
        self.assertEqual(video_world.event_time(b, {"t": 9}), 2.7)            # held inside the beat

    def test_sound_effects_land_on_their_words_across_beats(self):
        first = beat("a", say="One two.", actions=[{"at": {"word": 1}, "sfx": "pop"}])
        second = beat("b", say="Three four.", actions=[{"at": {"t": .5}, "sfx": "boom"}, {"at": {"word": 0}, "sfx": "whoosh"}])
        p = video_store.validate(project([first, second]))
        p["beats"][0]["spoken"] = {"seconds": 1, "words": [[.25, .6], [.7, 1.2]]}
        events = [(round(t, 3), k) for t, k in video_world.sfx_events(p)]
        # The first beat's word 1 at its aligned .7 s; the second beat (after the first beat's narrated length) has no word
        # times yet: its first word starts after the .25 s lead.
        second_start = video_store.beat_seconds(p["beats"][0], 120)
        self.assertEqual(events, [(.7, "pop"), (round(second_start + .25, 3), "whoosh"), (round(second_start + .5, 3), "boom")])

    def test_the_mix_uses_the_existing_effects_and_keeps_headroom(self):
        p = video_store.validate(project([beat(actions=[{"at": {"t": .5}, "sfx": k} for k in video_world.SFX])]))
        quiet = np.zeros((round(4 * video_audio.SR), 2), dtype=np.float32)
        report = {}
        out = video_world.mix_sfx(p, quiet.copy(), report)
        self.assertEqual(sorted(report["world_sfx"]), sorted(video_world.SFX))
        self.assertLessEqual(float(np.max(np.abs(out))), video_audio.MIX_PEAK + 1e-6)
        start = round(.5 * video_audio.SR)
        self.assertGreater(float(np.max(np.abs(out[start:start + 4800]))), .01, "the effects start on their moment")
        # Every kind the pack offers is one video_audio already makes: the synthesis is not the pack's.
        rng = np.random.default_rng(1)
        for kind in video_world.SFX:
            self.assertGreater(len(video_audio.sfx(kind, rng)), 0)
        self.assertIs(video_world.mix_sfx(video_store.validate(project([beat()])), quiet), quiet, "no effects: the mix is untouched")


class RuleCheck(unittest.TestCase):
    def two_beats(self, **second):
        a = beat("a", camera=[{"shot": "wide", "move": "hold"}, {"at": {"t": 2}, "shot": "medium", "move": "push"}], extras=0, ambient=False)
        b = beat("b", **{"camera": [{"shot": "medium", "move": "hold"}], "extras": 0, "ambient": False,
                         "actions": [{"at": {"t": 1}, "on": 0, "action": "wave"}], **second})
        return video_store.validate(project([a, b]))

    def test_the_numbers_from_a_known_plan(self):
        r = video_world.rule_check(self.two_beats())
        # Camera: the push from 2 to 4 s, then the second beat's held key travels on from the first beat's move for
        # min(1.1, 4 x .6) = 1.1 s: 3.1 of 8 s. Motion adds the wave from 5 to 6.5 s: 2 to 6.5 s covered.
        self.assertEqual(r["seconds"], 8)
        self.assertAlmostEqual(r["camera_share"], 3.1 / 8, places=2)
        self.assertAlmostEqual(r["motion_share"], 4.5 / 8, places=2)
        self.assertEqual(r["longest_hold"], 2.0)
        # Pictures at 0, 2 and 4 s: one every 8 / 3 s, the longest gap 4 s; with the wave at 5 s, something new every 2 s.
        self.assertAlmostEqual(r["picture_gap"], 2.67, places=2)
        self.assertEqual((r["picture_gap_max"], r["event_gap"], r["event_gap_max"]), (4.0, 2.0, 3.0))
        self.assertEqual((r["three_plus_cast"], r["three_plus"], r["alive_share"], r["world_share"], r["sfx"]), (1.0, 1.0, 0.0, 1.0, 0))

    def test_a_cut_into_the_next_beat_does_not_travel_and_another_set_does_not_either(self):
        cut = video_world.rule_check(self.two_beats(camera=[{"shot": "medium", "move": "hold", "cut": True}]))
        self.assertAlmostEqual(cut["camera_share"], 2 / 8, places=3)
        other = video_world.rule_check(self.two_beats(set="market"))
        self.assertAlmostEqual(other["camera_share"], 2 / 8, places=3)
        self.assertEqual(other["longest_hold"], 2.0)

    def test_moving_transitions_and_beat_cameras_count_as_camera_motion(self):
        p = self.two_beats()
        p["beats"][0]["transition"] = "whip"
        r = video_world.rule_check(p)
        # The whip's window (.175 s each side of 4 s) moves the picture from 3.825 to 4.175 s; a beat entered on a whip
        # starts its own camera (no travel on from the last beat), so the held key adds nothing.
        self.assertAlmostEqual(r["camera_share"], (2 + .175) / 8, places=2)
        title = video_store.validate(project([{"id": "t", "kind": "title", "bars": 1, "text": "Hi", "camera": "push"}, beat()]))
        self.assertAlmostEqual(video_world.rule_check(title)["camera_share"], 1.0, places=3)

    def test_the_notes_name_each_missed_target_and_a_good_plan_has_none(self):
        notes = video_world.rule_notes(self.two_beats())
        self.assertTrue(notes[0].startswith("2.5D World rule check:"))
        self.assertTrue(any("camera moves in 39%" in n for n in notes[1:]), notes)
        self.assertTrue(any("holds still for 2.0 s" in n for n in notes[1:]), notes)
        self.assertTrue(any("sound effects per 10 s" in n for n in notes[1:]), notes)
        self.assertEqual(video_world.rule_notes(video_store.validate(project([{"id": "t", "kind": "title", "bars": 1, "text": "Hi"}]))), [])
        say = "Every word here gets a move and a sound."
        keys = [{"shot": "wide", "move": "dolly"}] + [{"at": {"word": n}, "shot": s, "move": m} for n, s, m in
                                                     ((2, "medium", "orbit"), (4, "close", "push"), (6, "wide", "crane"))]
        acts = [{"at": {"word": n}, "on": n % 3, "action": "nod", "sfx": "pop", "seconds": .5} for n in range(8)]
        good = video_store.validate(project([beat(say=say, camera=keys, actions=acts)]))
        self.assertEqual(len(video_world.rule_notes(good)), 1, video_world.rule_notes(good))
        layouts = [{"elements": [{"kind": "world", "visible": 3, "tier": "standard"}]}, {"elements": [{"kind": "world", "visible": 2, "tier": "standard"}]}]
        line = video_world.rule_notes(good, layouts)[0]
        self.assertIn("In the 2 sampled world frames, 1 really show three or more figures", line)
        self.assertIn("standard quality tier", line)
        self.assertIn("plain 2D painter", video_world.rule_notes(good, [{"elements": [{"kind": "world", "visible": 0, "plain": True}]}])[0])


class UserPacks(unittest.TestCase):
    """User-made style packs on the 2.5D World base: three.js only, its own sets, shots, moves and times as the rules, role
    figures as the cast, punch captions, and a vertical sample that keeps to the pack's rules."""

    def test_the_world_base_takes_its_own_rules_on_three_js_only(self):
        from core import style_pack_store
        spec = style_pack_store.validate({"name": "World", "renderer": "threejs", "base": "world-25d"})
        self.assertEqual(spec["scenes"]["settings"], list(video_world.SETS))
        self.assertEqual(spec["scenes"]["cameras"], list(video_world.MOVES))
        self.assertEqual(spec["scenes"]["times"], list(video_world.TIMES))
        with self.assertRaises(ValueError):
            style_pack_store.validate({"name": "W", "renderer": "blender", "base": "world-25d"})
        with self.assertRaises(ValueError):
            style_pack_store.validate({"name": "W", "renderer": "threejs", "base": "world-25d", "scenes": {"settings": ["meadow"]}})
        with self.assertRaises(ValueError):
            style_pack_store.validate({"name": "W", "renderer": "threejs", "base": "world-25d", "scenes": {"cameras": ["still"]}})
        self.assertEqual(style_pack_store.cast_form(spec), "role")
        self.assertEqual(style_pack_store.video_defaults(spec)["narration"]["caption_style"], "punch")
        self.assertEqual(style_packs.SPEED_KEYS[("world-25d", "threejs")], "threejs-world")

    def test_a_world_pack_casts_role_figures_only(self):
        from core import style_pack_store
        glossy = character_store.create(character_store.starter_3d("round", name="Glossy W"), by="test")["id"]
        role = character_store.create(character_store.starter_role("round", name="Role W"), by="test")["id"]
        flat = legacy_flat("Flat W")
        spec = style_pack_store.validate({"name": "W", "renderer": "threejs", "base": "world-25d",
                                          "characters": [{"character": glossy, "version": 1}, {"character": role, "version": 1},
                                                         {"character": flat, "version": 1}]})
        problems = style_pack_store.check_characters(spec)
        self.assertEqual(len(problems), 2, problems)
        self.assertIn("2.5D world", problems[0])
        self.assertIn("role figure", problems[0])
        self.assertIn("Flat W is a flat person", problems[1])
        self.assertIn("retired", problems[1])

    def test_the_starter_and_its_sample_keep_the_rules(self):
        from core import style_pack_sample, style_pack_store
        spec = style_pack_store.validate(copy.deepcopy(style_pack_store.STARTER_WORLD))
        self.assertEqual((spec["renderer"], spec["base"]), ("threejs", "world-25d"))
        self.assertNotIn("\u2014", json_text(style_pack_store.STARTER_WORLD))
        ids = [character_store.create(character_store.starter_role(f, name=f"World {f}"), by="test")["id"] for f in ("round", "triangle", "square")]
        data = {**spec, "characters": [{"character": c, "version": 1} for c in ids]}
        beats = style_pack_sample.beats(data)
        self.assertEqual({b["kind"] for b in beats}, {"world"})
        self.assertEqual(style_pack_sample.aspect_of(data), "9:16")
        options = style_pack_sample.project_options(data, "aaaaaaaaaaaa", 1)
        self.assertEqual(options["narration"]["caption_style"], "punch")
        self.assertEqual([e["character"] for e in options["cast"]], ids)
        p = video_store.validate({"id": "0123456789ab", "title": style_pack_sample.TITLE_WORLD, "look": "nordic", "beats": beats,
                                  **{k: v for k, v in options.items() if k != "style_pack"}})
        self.assertTrue(all(len(b["world"]["cast"]) == 3 for b in p["beats"]))
        self.assertEqual([n for n in style_pack_store.rule_notes(p, data) if "lasts" not in n and "opening" not in n], [])
        # A narrower pack's sample stays inside its own sets and moves.
        narrow = style_pack_store.validate({**copy.deepcopy(style_pack_store.STARTER_WORLD), "characters": data["characters"],
                                            "scenes": {"settings": ["street"], "shots": ["wide", "medium"], "cameras": ["push"], "transitions": ["cut"], "times": ["night"], "props": []}})
        beats = style_pack_sample.beats(narrow)
        p = video_store.validate({"id": "0123456789ab", "title": "W", "look": "nordic", "beats": beats,
                                  **{k: v for k, v in style_pack_sample.project_options(narrow, "aaaaaaaaaaaa", 1).items() if k != "style_pack"}})
        self.assertEqual([n for n in style_pack_store.rule_notes(p, narrow) if "lasts" not in n and "opening" not in n], [])
        moved = copy.deepcopy(p)
        moved["beats"][0]["world"]["set"] = "office"
        moved["beats"][0]["world"]["camera"][0]["move"] = "orbit"
        notes = style_pack_store.rule_notes(moved, narrow)
        self.assertTrue(any("office" in n for n in notes) and any("orbit camera" in n for n in notes), notes)


def legacy_flat(name, family="round"):
    """A flat person saved before flat people were retired (create refuses a new one): its version file written as it was."""
    import json
    meta = character_store.create(character_store.starter_role(family, name=name), by="test")
    data = character_store.validate(character_store.starter_flat(family, name=name))
    (character_store._folder(meta["id"]) / "v1.json").write_text(json.dumps(data), encoding="utf-8")
    return meta["id"]


def json_text(value):
    import json
    return json.dumps(value, ensure_ascii=False)


if __name__ == "__main__":
    unittest.main()
