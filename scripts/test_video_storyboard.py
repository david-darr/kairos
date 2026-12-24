"""2.4.0 Studio E: the storyboard contract, its checks, the half-bar compiler and the one repair (core/video_storyboard.py).
A stand-in model only; no network, no real model."""
import asyncio
import json
import os
import sys
import unittest
from unittest.mock import patch
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory

DATA = TestDataDirectory(prefix="video-storyboard-test-")
os.environ["JARVIS_DATA_DIR"] = DATA.name
from core import video_store, video_storyboard as sb


def project(**changes):
    return {"id": "0123456789ab", "title": "Plan", "look": "sport", "bpm": 120, "fps": 30, "aspects": ["16:9"],
            "beats": [{"id": "title", "kind": "title", "bars": 1, "text": "Start"}, {"id": "end", "kind": "end", "bars": 1, "text": "End"}],
            **changes}


def shots(*lengths, **extra):
    return [{"id": f"s{i}", "kind": "statement", "seconds": s, "text": f"Shot {i}", **extra} for i, s in enumerate(lengths, 1)]


class StandIn:
    def __init__(self, *answers):
        self.answers, self.prompts = list(answers), []

    async def __call__(self, text, endpoint_id=None):
        self.prompts.append(text)
        answer = self.answers.pop(0)
        return answer if isinstance(answer, str) else json.dumps(answer)


def plan(model, **kw):
    return asyncio.run(sb.plan("A 12-second launch film", project(), seconds=kw.pop("seconds", 12), aspect="16:9", model=model, **kw))


class ContractTests(unittest.TestCase):
    def test_a_good_plan_compiles_to_valid_beats_in_half_bars(self):
        model = StandIn({"version": 1, "shots": shots(4, 4, 4, camera="push")})
        result = plan(model)
        self.assertEqual([b["bars"] for b in result["beats"]], [2, 2, 2])
        self.assertEqual(result["seconds"], 12)
        self.assertEqual(len(model.prompts), 1, "no repair needed")
        self.assertIn("A 12-second launch film", model.prompts[0])
        video_store.validate({**project(), "beats": result["beats"]})

    def test_rounding_goes_to_unlocked_shots_and_reaches_the_target(self):
        model = StandIn({"version": 1, "shots": shots(3.2, 3.2, 3.2)})   # 3 s each after rounding: 9 against 12
        result = plan(model, locked_shots=("s1",))
        self.assertEqual(result["seconds"], 12)
        self.assertEqual(result["beats"][0]["bars"], 1.5, "the locked shot keeps its length")
        self.assertTrue(any("half-bar" in w for w in result["warnings"]))

    def test_an_impossible_target_is_named_not_hidden(self):
        model = StandIn({"version": 1, "shots": shots(2, say="A spoken line keeps its own length")})
        result = plan(model, seconds=60)
        self.assertTrue(any("against a 60 s target" in w for w in result["warnings"]))

    def test_one_repair_with_the_field_errors(self):
        bad = {"version": 1, "shots": [{"id": "s1", "kind": "explosion", "seconds": 4, "text": "x"}]}
        good = {"version": 1, "shots": shots(6, 6)}
        model = StandIn(bad, good)
        result = plan(model)
        self.assertEqual(len(model.prompts), 2)
        self.assertIn("shots[0].kind: choose", model.prompts[1])
        self.assertEqual([s["id"] for s in result["shots"]], ["s1", "s2"])

    def test_a_second_failure_raises_and_names_the_errors(self):
        model = StandIn("no json here", {"version": 2, "shots": []})
        with self.assertRaises(sb.PlanError) as caught:
            plan(model)
        self.assertTrue(any("version" in e for e in caught.exception.errors))
        self.assertEqual(len(model.prompts), 2, "at most one repair")

    def test_pictures_must_be_supplied_handles(self):
        handle = "assets/" + "b" * 64 + ".png"
        answer = {"version": 1, "shots": [{"id": "s1", "kind": "image", "seconds": 6, "image": "assets/" + "c" * 64 + ".png"},
                                          {"id": "s2", "kind": "end", "seconds": 6, "text": "End"}]}
        self.assertIn("shots[0].image: use a picture handle from the list, or leave it out", sb.check(answer, [handle]))
        self.assertEqual(sb.check({**answer, "shots": [{**answer["shots"][0], "image": handle}, answer["shots"][1]]}, [handle]), [])

    def test_ids_clash_with_the_project_and_ops_replace_its_beats(self):
        answer = {"version": 1, "shots": [{"id": "title", "kind": "title", "seconds": 6, "text": "New"}, *shots(6)]}
        result = plan(StandIn(answer))
        self.assertEqual(result["beats"][0]["id"], "title-p")
        ops = sb.ops_for(project(), result["beats"])
        # old beats out first but one kept to insert before, then the new ones, then that last old one
        self.assertEqual([(o["op"], o.get("id") or o["beat"]["id"]) for o in ops],
                         [("remove", "end"), ("insert", "title-p"), ("insert", "s1"), ("remove", "title")])

    def test_plan_only_fields_stay_out_of_the_beats(self):
        result = plan(StandIn({"version": 1, "shots": shots(6, 6, takeaway="Why it matters", action="Kip waves", sound_cue="swell")}))
        self.assertNotIn("takeaway", result["beats"][0])
        self.assertEqual(result["shots"][0]["takeaway"], "Why it matters")
        self.assertTrue(any("notes for now" in w for w in result["warnings"]))


class ReviewFixTests(unittest.TestCase):
    def test_a_list_id_is_a_field_error_not_a_crash(self):
        errors = sb.check({"version": 1, "shots": [{"id": ["a"], "kind": "title", "seconds": 4}, {"id": {"x": 1}, "kind": "end", "seconds": 4}]})
        self.assertTrue(all(".id:" in e for e in errors[:2]))

    def test_a_locked_shot_keeps_its_length(self):
        answer = {"version": 1, "shots": [{"id": "title", "kind": "title", "seconds": 3, "text": "Intro", "locked": True},
                                          *shots(3, 3)]}
        result = plan(StandIn(answer))                     # 9 s against 12: the rounding goes elsewhere
        self.assertEqual(result["beats"][0]["id"], "title-p", "renamed, and still locked")
        self.assertEqual(result["beats"][0]["bars"], 1.5)
        self.assertEqual(result["seconds"], 12)
        self.assertIn("locked", sb.SYSTEM)

    def test_kept_shots_come_back_exactly_and_hold_their_length(self):
        kept_open = {"id": "s1", "kind": "title", "seconds": 3, "text": "Keep me"}
        # The model rewrites the kept shot and drops nothing; then a reply that drops it altogether.
        model = StandIn({"version": 1, "shots": [{**kept_open, "text": "Rewritten", "seconds": 5}, *shots(4, 4)[1:]]})
        result = plan(model, kept=[(0, kept_open)])
        self.assertEqual(result["shots"][0]["text"], "Keep me", "a kept shot the model changed is put back")
        self.assertTrue(result["shots"][0]["locked"])
        self.assertEqual(result["beats"][0]["bars"], 1.5, "and the rounding never moves it")
        self.assertIn('"Keep me"', model.prompts[0], "the model is shown what was kept")
        dropped = plan(StandIn({"version": 1, "shots": [{"id": "s2", "kind": "statement", "seconds": 4, "text": "New"},
                                                        {"id": "s3", "kind": "end", "seconds": 5, "text": "End"}]}), kept=[(0, kept_open)])
        self.assertEqual([s["id"] for s in dropped["shots"]], ["s1", "s2", "s3"], "a dropped kept shot goes back at its place")

    def test_apply_batches_operations_for_a_large_project(self):
        made = video_store.create(**{k: v for k, v in project().items() if k != "id"}, owner="alice")
        result = plan(StandIn({"version": 1, "shots": shots(4, 4, 4)}))
        with patch.object(sb, "OPS_PER_EDIT", 2):
            saved = sb.apply(made["id"], result["beats"], made["version"])
        self.assertEqual([b["id"] for b in saved["beats"]], ["s1", "s2", "s3"])


class ApplyTests(unittest.TestCase):
    def test_apply_only_at_the_planned_version(self):
        made = video_store.create(**{k: v for k, v in project().items() if k != "id"}, owner="alice")
        result = plan(StandIn({"version": 1, "shots": shots(6, 6)}))
        saved = sb.apply(made["id"], result["beats"], made["version"])
        self.assertEqual([b["id"] for b in saved["beats"]], ["s1", "s2"])
        with self.assertRaises(video_store.VersionConflict):
            sb.apply(made["id"], result["beats"], made["version"])


if __name__ == "__main__":
    unittest.main()
