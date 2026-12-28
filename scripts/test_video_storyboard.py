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

    def test_a_small_models_way_of_writing_a_plan_is_read(self):
        """How llama3.2 and phi3 really answered, 2026-12-25: every plan was refused, nearly always for its form."""
        one, two = shots(6, 6)
        said = {"shots": [{**one, "kind": "Quote (text, sub)", "seconds": "6", "camera": "zoom", "transition": "pull", "say": "", "sub": "", "image": "", "locked": "true", "id": 1,
                           "action": [{"text": "Ferry docks", "seconds": 0}, {"text": "Signs appear", "seconds": 5}]},
                          {**two, "kind": "big_number", "seconds": "6 seconds", "number": 9, "image": "wheel_chart", "locked": "yes"},
                          {**two, "id": "s2", "kind": "list", "seconds": 2, "text": ["Moon's gravity", "Ocean currents"], "items": ""}]}
        model = StandIn(said)
        result = plan(model, seconds=14)
        self.assertEqual(len(model.prompts), 1, "nothing to ask again")
        a, b, c = result["shots"]
        self.assertEqual(a, {"id": a["id"], "kind": "quote", "seconds": 6, "text": "Shot 1", "action": "Ferry docks; Signs appear", "locked": True})
        self.assertEqual((b["kind"], b["seconds"], result["beats"][1]["number"]), ("big-number", 6, 9))
        self.assertEqual((c["kind"], result["beats"][2]["items"]), ("list", ["Moon's gravity", "Ocean currents"]))
        self.assertEqual(len({s["id"] for s in result["shots"]}), 3)
        self.assertEqual(plan(StandIn({**said, "version": "1"}), seconds=14)["version"], 1)
        whole = json.dumps({"version": 1, "shots": shots(6, 6)})
        self.assertEqual(len(plan(StandIn(whole[:-1]))["shots"]), 2, "only the last bracket is missing")
        self.assertEqual(plan(StandIn({"version": 1, "shots": shots(8, 8, 8, locked=True)}))["seconds"], 12, "all locked and no lock from the person: none is")

    def test_a_picture_nobody_has_or_a_missing_length_is_asked_for_once_and_then_said(self):
        picture = {"id": "s1", "kind": "image", "seconds": 6, "text": "Pot in the kitchen", "image": "street_at_dusk"}
        right = {"version": 1, "shots": shots(6, 6)}
        model = StandIn({"version": 1, "shots": [picture, *shots(6, 6)[1:]]}, right)
        self.assertEqual((plan(model)["shots"][0]["text"], len(model.prompts)), ("Shot 1", 2), "a mended plan counts")
        self.assertIn("so plan no shot of kind image or split", model.prompts[0])
        self.assertIn("shots[0].kind: there is no picture to show; choose title, statement", model.prompts[1])
        model = StandIn({"version": 1, "shots": [picture, *shots(6, 6)[1:]]}, right)
        plan(model, handles=["assets/" + "b" * 64 + ".png"])
        self.assertIn("shots[0].image: use a picture handle from the list", model.prompts[1])
        for second in ({"version": 1, "shots": [picture, *shots(6, 6)[1:]]}, "no", {"version": 1, "shots": []}):
            with self.subTest(str(second)[:30]):
                result = plan(StandIn({"version": 1, "shots": [picture, *shots(6, 6)[1:]]}, second))
                self.assertEqual((result["beats"][0]["kind"], result["beats"][0]["text"]), ("statement", "Pot in the kitchen"), "its own words, nothing invented")
                self.assertNotIn("image", result["beats"][0])
                self.assertTrue(any(w.startswith("s1: ") and "picture" in w for w in result["warnings"]), result["warnings"])
        bare = {"version": 1, "shots": [{k: v for k, v in s.items() if k != "seconds"} for s in shots(1, 1, 1)]}
        result = plan(StandIn(bare, bare))
        self.assertEqual((result["seconds"], [s["seconds"] for s in result["shots"]]), (12, [4, 4, 4]))
        self.assertTrue(any("length" in w for w in result["warnings"]))

    def test_a_shot_with_nothing_on_it_is_left_out_and_a_film_of_them_refused(self):
        blank = [{"id": f"b{n}", "kind": kind, "seconds": 4, "takeaway": "Hope", "sound_cue": 30} for n, kind in enumerate(("title", "statement", "quote", "logo", "end"))]
        with self.assertRaises(sb.PlanError):
            plan(StandIn(*[{"version": 1, "shots": blank}] * 2))
        said = {"version": 1, "shots": [blank[0], *shots(6, 0), {"id": "n", "kind": "big-number", "seconds": 3, "text": "9 May 20:00"}]}
        model = StandIn(said, said)
        result = plan(model)
        self.assertEqual([(s["id"], s["kind"], s["seconds"]) for s in result["shots"]], [("s1", "statement", 6), ("s2", "statement", 3), ("n", "statement", 3)])
        for asked in ("shots[0].text: the words of this shot", "shots[2].seconds: a length", "shots[3].number: a big-number shot needs its number"):
            self.assertIn(asked, model.prompts[1])
        told = " ".join(result["warnings"])
        for word in ("Left out, because they had no words to show: b0.", "n: the number was missing", "No length was given for s2, so each lasts 3 s."):
            self.assertIn(word, told)

    def test_a_second_answer_with_fewer_shots_never_replaces_a_plan_that_works(self):
        six = shots(2, 2, 2, 2, 2, 2)
        six[3] = {"id": "s4", "kind": "image", "seconds": 2, "text": "Pot in the kitchen", "image": "street_at_dusk"}
        mended = {"id": "s4", "kind": "statement", "seconds": 2, "text": "One pot"}
        words = lambda *second: (lambda r: ([s["text"] for s in r["shots"]], r["warnings"]))(plan(StandIn({"version": 1, "shots": six}, *second)))  # noqa: E731
        kept, told = words({"version": 1, "shots": [{**mended, "id": "s1"}]})
        self.assertEqual(kept, ["Shot 1", "Shot 2", "Shot 3", "Pot in the kitchen", "Shot 5", "Shot 6"], "not named plainly: the first plan stays")
        self.assertEqual(told, ["s4: there is no such picture, so this shot shows its words."])
        for second in ([mended], [mended, {**mended, "id": "s5"}], [{**mended, "kind": "poem"}], six[:3], [mended, mended]):
            with self.subTest(second):
                got, told = words({"version": 1, "shots": second})
                self.assertEqual(len(got), 6)
                self.assertEqual((got[3], bool(told)), ("One pot", False) if second in ([mended], [mended, {**mended, "id": "s5"}]) else ("Pot in the kitchen", True))
                self.assertEqual(got[4], "Shot 5", "nobody asked for it")
        # A plan that was refused is mended the same way: only one shot of it was asked for.
        broken = [*shots(4, 4), {**shots(4, 4, 4)[2], "text": "x" * 141}]
        result = plan(StandIn({"version": 1, "shots": broken}, {"shots": [{**broken[2], "text": "Short"}]}))
        self.assertEqual([s["text"] for s in result["shots"]], ["Shot 1", "Shot 2", "Short"])

    def test_part_of_a_plan_after_a_refused_one_is_put_back_or_said(self):
        said = lambda first, second, **k: (lambda r: ([s["text"] for s in r["shots"]], [w for w in r["warnings"] if "first answer" in w]))(plan(StandIn({"version": 1, "shots": first}, {"shots": second}), **k))  # noqa: E731
        # Refused by the film's own check, whose numbers leave out a shot with nothing on it.
        count = {"id": "s4", "kind": "big-number", "seconds": 3, "text": "Tonight", "number": float("inf")}
        first = [{"id": "s1", "kind": "statement", "seconds": 3}, *shots(3, 3, 3)[1:], count]
        model = StandIn({"version": 1, "shots": first}, {"shots": [{**count, "number": 40}]})
        result = plan(model)
        self.assertIn("- beats[3]", model.prompts[1], "the number the model gave it")
        self.assertEqual([s["text"] for s in result["shots"]], ["Shot 2", "Shot 3", "Tonight"])
        self.assertIn("Left out, because they had no words to show: s1.", result["warnings"], "only a wish: the plan was not refused for it")
        six = shots(2, 2, 2, 2, 2, 2)
        for i in (1, 4):
            six[i]["text"] = "x" * 141
        two, five = {**six[1], "text": "Two"}, {**six[4], "text": "Five"}
        whole = ["Shot 1", "Two", "Shot 3", "Shot 4", "Five", "Shot 6"]
        self.assertEqual(said(six, [two, five]), (whole, []))
        self.assertEqual(said(six, [two]), (["Two"], ["The model's first answer had 6 shots and did not fit; this plan has 1."]))
        self.assertEqual(said(six, [two, {**six[2], "text": "Changed unasked"}, five]), (whole, []))
        self.assertEqual(said(six, [two, five, {**two, "id": "new"}])[1], ["The model's first answer had 6 shots and did not fit; this plan has 3."])
        kept = {**shots(2)[0], "text": "Keep me", "locked": True}
        self.assertEqual(said(six, [kept, two, five], kept=[(0, kept)]), (["Keep me", *whole[1:]], []))
        self.assertEqual(said([{**s, "kind": "poem"} for s in six], shots(*[2] * 6))[1], [], "as many shots: nothing to say")

    def test_a_mended_shot_brings_the_cast_it_needs(self):
        first = {"version": 1, "cast": [{"character": "cook", "design": 1}, {"character": "guest", "design": 1}], "shots": shots(4, 4, 4)}
        answer = {"cast": [{"character": "cook", "design": 2}, {"character": "driver", "design": 2}], "shots": [{**shots(4, 4)[1], "text": "Mended"}]}
        whole = sb._put_back(answer, first, ["shots[1]: give the plan's cast a design for driver"])
        self.assertEqual([s["text"] for s in whole["shots"]], ["Shot 1", "Mended", "Shot 3"])
        self.assertEqual({c["character"]: c["design"] for c in whole["cast"]}, {"cook": 2, "driver": 2, "guest": 1})
        self.assertEqual(sb._put_back({"shots": answer["shots"]}, first, ["shots[1].text: words"])["cast"], first["cast"])

    def test_a_number_stays_a_number(self):
        big = lambda number: {"version": 1, "shots": [{"id": "s1", "kind": "big-number", "seconds": 6, "number": number, "text": "bowls"}, *shots(6, 6)[1:]]}  # noqa: E731
        for number in (1e6, 40.0, 9, "9", "1,200"):
            with self.subTest(number):
                shown = plan(StandIn(big(number)))["beats"][0]["number"]
                self.assertEqual((shown, type(shown)), (number, type(number)))
        for number in (float("inf"), float("nan")):
            with self.subTest(number), self.assertRaises(sb.PlanError):
                plan(StandIn(big(number), big(number)))

    def test_a_logo_without_its_picture_is_asked_for_and_never_an_empty_frame(self):
        for logo, left, line in (({"text": "Loam & Ladle"}, "statement", "s1: there is no such picture, so this shot shows its words."),
                                 ({"say": "Come by."}, "statement", "s1: there is no such picture, so this shot shows its spoken words."),
                                 ({"say": "Come by. " * 20}, "statement", "s1: there is no such picture, so this shot has only its spoken words."),
                                 ({}, None, "Left out, because they had no words to show: s1.")):
            with self.subTest(logo):
                answer = {"version": 1, "shots": [{"id": "s1", "kind": "logo", "seconds": 6, "image": "logo.png", **logo}, *shots(6, 6)[1:]]}
                model = StandIn(answer, answer)
                result = plan(model)
                self.assertIn("shots[0].kind: there is no picture to show", model.prompts[1])
                self.assertIn(line, result["warnings"])
                self.assertEqual([s["kind"] for s in result["shots"]], [*([left] if left else []), "statement"])
        # One that names no picture at all is the same empty place, also in the second answer.
        plain = {"version": 1, "shots": [{"id": "s1", "kind": "logo", "seconds": 6, "text": "Loam & Ladle"}, *shots(6, 6)[1:]]}
        named = {"version": 1, "shots": [{**plain["shots"][0], "image": "logo.png"}, *shots(6, 6)[1:]]}
        for first in (plain, named):
            result = plan(StandIn(first, plain))
            self.assertEqual((result["shots"][0]["kind"], result["warnings"]), ("statement", ["s1: it has no picture, so this shot shows its words."]))
        handle = "assets/" + "b" * 64 + ".png"
        model = StandIn(plain, plain)
        plan(model, handles=[handle])
        self.assertIn("shots[0].image: a logo shot needs a picture handle from the list; without one choose another kind", model.prompts[1])
        good = {"version": 1, "shots": [{"id": "s1", "kind": "logo", "seconds": 6, "image": handle}, *shots(6, 6)[1:]]}
        with patch.object(video_store, "validate", lambda p: p):
            model = StandIn(good)
            self.assertEqual((plan(model, handles=[handle])["shots"][0]["image"], len(model.prompts)), (handle, 1))

    def test_an_odd_length_is_asked_for_again_and_never_a_program_message(self):
        no_length = {k: v for k, v in shots(6, 6)[1].items() if k != "seconds"}
        for odd in (float("nan"), float("inf"), float("-inf"), "9" * 5000, "9" * 400, "1e9", 10 ** 400, "1234", "1.1234567", "\u0663"):
            with self.subTest(str(odd)[:12] if not isinstance(odd, int) else "int"):
                model = StandIn(*[{"version": 1, "shots": [{**shots(6)[0], "seconds": odd}, no_length]}] * 2)
                with self.assertRaises(sb.PlanError) as caught:
                    plan(model)
                self.assertEqual(len(model.prompts), 2)
                self.assertIn("shots[0].seconds: a length from 0.5 to 30", caught.exception.errors)
        for deep in ("{\"shots\": " + "[" * 100000, '{"version": 1, "shots": ' + "9" * 5000 + "}"):
            with self.subTest(deep[:14]), self.assertRaises(sb.PlanError) as caught:
                plan(StandIn(deep, deep))
            self.assertEqual(caught.exception.errors, ["the answer was not readable JSON"])

    def test_every_shot_a_line_is_about_is_named_or_counted(self):
        blank = [{"id": f"b{n}", "kind": "statement", "seconds": 1} for n in range(12)]
        answer = {"version": 1, "shots": [*blank, *shots(6, 6)]}
        self.assertIn("Left out, because they had no words to show: b0, b1, b2, b3, b4, b5, b6, b7 and 4 more.", plan(StandIn(answer, answer))["warnings"])
        bare = {"version": 1, "shots": [{k: v for k, v in s.items() if k != "seconds"} for s in shots(*[1] * 10)]}
        self.assertIn("No length was given for s1, s2, s3, s4, s5, s6, s7, s8 and 2 more, so each lasts 1 s.", plan(StandIn(bare, bare))["warnings"])

    def test_only_a_drawn_shot_is_said_to_show_less(self):
        long = "The street wakes up. " * 20
        answer = {"version": 1, "idea": "Ink on paper", "shots": [{**shots(6)[0], "action": long}, {"id": "s2", "kind": "drawn", "seconds": 6, "text": "Ink", "action": long}]}
        told = sb.shortened(answer, "own")[2]
        self.assertEqual([x[:30] for x in told], ["s2: what this shot shows was l"])

    def test_what_a_shot_cannot_be_drawn_from_is_still_refused(self):
        good = shots(6)[0]
        for wrong in ({"kind": "time"}, {"kind": None}, {"kind": "image", "text": "", "image": "nowhere"}, {"kind": "big-number", "text": ""}, {"text": "x" * 141}, {"seconds": "soon"},
                      {"seconds": -2}, {"seconds": True}, {"text": {"a": 1}}, {"kind": "statement", "text": ""}):
            with self.subTest(wrong), self.assertRaises(sb.PlanError):
                plan(StandIn(*[{"version": 1, "shots": [{**good, **wrong}]}] * 2))
        whole = json.dumps({"version": 1, "shots": shots(6, 6)})
        for cut in (whole[:-2], whole[:-30], whole[:60]):
            with self.subTest(cut=cut[-20:]), self.assertRaises(sb.PlanError):
                plan(StandIn(cut, cut))

    def test_a_kept_shot_is_never_reread(self):
        kept = {"id": "s1", "kind": "title", "seconds": 3, "text": "Keep me", "locked": True}
        result = plan(StandIn({"shots": [{"id": "s1", "kind": "image", "seconds": "9"}, *shots(4, 4)[1:]]}), kept=[(0, kept)])
        self.assertEqual(result["shots"][0], kept)
        quiet = {"id": "s1", "kind": "title", "seconds": 3, "locked": True}
        self.assertEqual(plan(StandIn({"version": 1, "shots": shots(4, 4)}), kept=[(0, quiet)])["shots"][0], quiet, "not even one without words")

    def test_a_model_that_draws_is_not_told_what_kind_of_shot_to_leave(self):
        """Told so, Opus 5.6 split four of ten films that it otherwise plans as one drawn shot (one of twenty-one), 2026-12-25."""
        last = lambda **k: sb.prompt("A film about a lamp", seconds=12, aspect="16:9", **k).rsplit("\n\n", 1)[-1]  # noqa: E731
        words = "none, so plan no shot of kind image or split"
        self.assertEqual([last(way=way) for way in ("own", "free")], ["Picture handles you may use: none"] * 2)
        self.assertEqual(last(style={"kind": "drawn", "alone": True, "words": ""}), "Picture handles you may use: none")
        self.assertEqual([last(way="own", draws=False), last(way="free", draws=False), last()], ["Picture handles you may use: " + words] * 3)
        self.assertEqual(last(way="own", draws=False, handles=["assets/a.png"]), "Picture handles you may use: assets/a.png")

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
