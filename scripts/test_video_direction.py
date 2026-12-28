"""How a film is directed when nobody picked a style (core/video_direction.py): its own direction, or full freedom, or a picked style as
before. What a model is told, what is filled in for it (nothing), the shot plan, the shots it writes afterwards (core/video_author.py),
and that a picked style and every film from before keep all they had.

Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_video_direction.py
"""
import asyncio
import json
import re
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import test_video_drawn as base  # noqa: E402  (its temp data, film and stand-in window)
from core import (accounts, creative_direction, design_looks, design_systems, host_features, studio_job_bridge, studio_jobs, style_packs, studio_style_start, system_prompt,  # noqa: E402
                  tab_api, tool_registry, video_agent, video_author, video_checks, video_direction, video_drawn, video_lookfix, video_narration, video_longform,
                  video_smooth, video_storyboard, video_store, video_tools)

IDEA = "One lamp in a dark room; every sentence lights a little more of it."
# Words that say how our own films usually look or go: none of them may reach a model for a film that did not ask for them.
OURS = re.compile(r"\b(hook|payoff|call to action|cta|kinetic|editorial|pastel|crayon|glossy|voxel|mascot|vary them|every scene causes|punch captions|energetic)\b", re.I)


class Case(base.Case):
    def own(self, way="own", **more):
        given = {"way": way, **({"idea": IDEA} if way == "own" else {}), **more}
        kept = {k: v for k, v in video_store.get(self.video["id"]).items() if k not in ("look", "music")}
        return video_store.save(self.video["id"], {**kept, "direction": given})


class Film(Case):
    def test_nothing_nobody_chose_is_filled_in(self):
        film = self.own()
        self.assertEqual((film["look"], film["music"]["volume"]), ("own", 0))
        colours = {k: v["$value"] for k, v in video_direction.system(film)["tokens"]["color"].items()}
        self.assertEqual((colours["bg"], colours["text"], colours["accent"]), ("#FFFFFF", "#111111", "#111111"))
        self.assertEqual(video_direction.faces(film, "/f"), "")

    def test_what_the_model_chose_is_what_the_engine_draws_with(self):
        film = self.own(colours={"bg": "#102030", "text": "#F0E0D0", "accent": "#FF8800"}, type="Syne")
        colours = {k: v["$value"] for k, v in video_direction.system(film)["tokens"]["color"].items()}
        self.assertEqual((colours["bg"], colours["text"], colours["accent"]), ("#102030", "#F0E0D0", "#FF8800"))
        self.assertIn("Syne", video_direction.faces(film, "/f"))
        self.assertIn(f"/f/{video_direction.font_look(film)}/", video_direction.faces(film, "/f"), "the render window lets this look's fonts through")
        self.assertIn("Syne", tab_api.video_look_tokens("own", None, film["direction"])["font_css"])

    def test_what_is_wrong_is_said_with_its_place(self):
        for given, words in (({"way": "wild"}, "direction.way"), ({"way": "own", "look": "x"}, "direction.look"), ({"way": "own", "colours": {"bg": "red", "text": "#000000"}}, "direction.colours"),
                             ({"way": "own", "type": "Comic Sans"}, "direction.type"), ("own", "direction"), ({"way": "own", "idea": "x" * 1501}, "direction.idea"),
                             ({"way": "free"}, "picked look or style")):
            with self.subTest(given=str(given)[:40]), self.assertRaisesRegex(ValueError, words):
                video_store.save(self.video["id"], {**video_store.get(self.video["id"]), "direction": given})
        with self.assertRaisesRegex(ValueError, "look"):
            video_store.save(self.video["id"], {**video_store.get(self.video["id"]), "look": "own"})

    def test_off_there_is_no_such_field_but_a_film_that_has_one_stays(self):
        film = self.own()
        self.on.clear()
        self.assertEqual(video_store.save(film["id"], {**film, "title": "Other"})["direction"]["way"], "own")
        fresh = base.base.make()
        with self.assertRaisesRegex(ValueError, "direction: unknown"):
            video_store.save(fresh["id"], {**fresh, "direction": {"way": "own"}})

    def test_the_shot_cache_and_long_renders_follow_the_chosen_colours(self):
        one, two = self.own(colours={"bg": "#000000", "text": "#FFFFFF"}), self.own(colours={"bg": "#101010", "text": "#FFFFFF"})
        self.assertNotEqual(video_longform._look(one), video_longform._look(two))

    def test_only_craft_is_judged(self):
        beats = [{"id": f"s{i}", "kind": "statement", "bars": 1, "text": f"Line {i}"} for i in range(6)] + [{"id": "e", "kind": "end", "bars": .5, "text": "See it now"}]
        before = {**video_store.get(self.video["id"]), "beats": beats}
        self.assertTrue(video_checks.variety(before))
        film = {**self.own(), "beats": beats}
        self.assertEqual(video_checks.variety(film), [])
        rules = video_lookfix.pack_rules(film)
        self.assertIn(IDEA, rules)
        self.assertIn("craft only", rules)
        self.assertNotRegex(rules, OURS)


class Told(Case):
    """What a model reads."""

    def tools(self, **more):
        return {s.name: s for s in tool_registry.specs(tool_registry.OPENAI, True, session_id="", **more)}

    def test_the_tools_offer_no_style_and_no_shape_of_film(self):
        tools = self.tools()
        for name in ("video_create", "video_preview", "video_render", "video_draw_shot"):
            with self.subTest(name=name):
                self.assertNotRegex(tools[name].description, OURS)
        create = tools["video_create"]
        self.assertEqual(create.schema["properties"]["direction"]["properties"]["way"]["enum"], ["own", "free"])
        for name in [k for k in design_looks.load()] + [v["name"] for v in style_packs.BUILT_IN.values()]:
            self.assertNotRegex(create.description, rf"\b{re.escape(name)}\b")
        self.on.clear()
        self.assertEqual(self.tools()["video_create"], tool_registry._REGISTRY["video_create"])

    def test_the_system_prompt_sends_nobody_to_a_look_first(self):
        for text in (system_prompt.for_claude(), system_prompt.for_external()):
            self.assertNotIn("To make a video, pick a look", text)
            self.assertIn("comes from its subject", text)
        self.on.clear()
        self.assertIn("To make a video, pick a look", system_prompt.for_claude())

    def test_the_motion_skill_tells_how_and_not_what(self):
        text = (Path(__file__).resolve().parents[1] / "skill_templates/motion-video/SKILL.md").read_text(encoding="utf-8")
        told = video_direction.skill(text)
        self.assertNotRegex(told.split("## Custom animation")[0], OURS)
        self.assertIn("## Custom animation", told)
        self.assertEqual(video_direction.skill(text.replace("Hook the viewer", "Whisper")), text.replace("Hook the viewer", "Whisper"))
        self.on.clear()
        self.assertEqual(video_direction.skill(text), text)

    def test_the_styles_are_offers_for_who_asks(self):
        said = creative_direction.describe("a film about a lamp", "video")
        self.assertIn("If nobody did, use none of these", said)
        self.assertIn("Crayon Explainers", said)
        self.assertIn("Three directions", creative_direction.describe("a poster about a lamp", "poster"))

    def test_a_film_is_made_with_its_own_direction_or_a_picked_look(self):
        call = lambda **a: asyncio.run(tool_registry.call("video_create", a, tool_registry.ToolContext(owner_user="admin", is_admin=True, session_id="c1"), tool_registry.OPENAI))  # noqa: E731
        beats = [{"id": "a", "kind": "drawn", "text": "The lamp", "drawn": {"seconds": 3}}]
        with patch.object(video_tools, "_owner", lambda ctx: "admin"):
            self.assertIn("pass direction", str(call(title="Lamp", beats=beats)))
            self.assertIn("direction.idea", str(call(title="Lamp", beats=beats, direction={"way": "own"})))
            self.assertIn("one or the other", str(call(title="Lamp", beats=beats, look="editorial", direction={"way": "free"})))
            made = str(call(title="Lamp", beats=beats, direction={"way": "own", "idea": IDEA}))
            self.assertIn("not drawn yet: video_draw_shot", made)
            film = max(video_store.list_all("admin") if hasattr(video_store, "list_all") else [video_store.get(re.search(r"\b[0-9a-f]{12}\b", made)[0])], key=lambda p: p["created"])
            self.assertEqual((film["look"], film["direction"]["idea"], film["music"]["volume"]), ("own", IDEA, 0))
            picked = str(call(title="Lamp two", beats=[{"id": "a", "kind": "title", "bars": 1, "text": "Lamp"}], look="editorial"))
            film = video_store.get(re.search(r"\b[0-9a-f]{12}\b", picked)[0])
            self.assertEqual(film["look"], "editorial")
            self.assertNotIn("direction", film)

    def test_a_picked_look_takes_the_place_of_the_direction_and_back(self):
        film = self.own()
        styled = video_tools.edit(film, [{"op": "project", "field": "look", "value": "editorial"}])
        self.assertNotIn("direction", styled)
        back = video_tools.edit(styled, [{"op": "project", "field": "direction", "value": {"way": "free"}}])
        self.assertEqual(back["look"], "own")

    def test_ask_kairos_knows_the_direction_and_can_draw_a_shot(self):
        film = self.film(self.shot(1))
        film = self.own()
        text = video_agent.prompt(film, "Make the lamp warmer", {"beats": ["d1"]}, [], {})
        for words in (IDEA, "op: draw", "the page of beat d1", "canvas id=c"):
            self.assertIn(words, text)
        self.assertNotRegex(text, OURS)
        changed = video_tools.edit(film, [{"op": "draw", "id": "d1", "edits": [{"find": "canvas id=c", "replace": "section id=c"}], "seconds": 2}], agent=True)
        beat = changed["beats"][1]
        self.assertIn("<section", video_drawn.read(film["id"], beat["drawn"]["page"]))
        self.assertEqual(beat["drawn"]["seconds"], 2)
        with self.assertRaisesRegex(ValueError, r"ops\[0\]\.id"):
            video_tools.edit(film, [{"op": "draw", "id": "t", "html": "<body>x</body>"}])


class Create(Case):
    def start(self, kind, **style):
        return studio_style_start.resolve({"kind": kind, **style}, [], lambda: [], own=True)

    def test_without_a_style_new_video_begins_with_nothing_of_ours(self):
        for kind, way in (("auto", "own"), ("free", "free")):
            out = self.start(kind)
            self.assertEqual((out["project"], out["brief"]), ({"look": "own", "direction": {"way": way}}, ""))
        self.assertEqual(self.start("builtin", pack_id="crayon-explainers")["project"]["style_preset"], "crayon-explainers")
        self.assertEqual(studio_style_start.resolve({"kind": "auto"}, [], lambda: [])["project"], {})

    def plan(self, reply, way="own", **more):
        asked = []

        async def model(text, _endpoint):
            asked.append(text)
            return json.dumps(reply)
        film = self.own(way)
        return asyncio.run(video_storyboard.plan("A film about a lamp", film, seconds=10, aspect="16:9", model=model, **more)), asked, film

    REPLY = {"version": 1, "idea": IDEA, "shots": [
        {"id": "s1", "kind": "drawn", "seconds": 7.3, "text": "The dark", "action": "Black; a filament warms.", "say": "There was a lamp."},
        {"id": "s2", "kind": "statement", "seconds": 2, "text": "Lit."}]}

    def test_the_plan_is_the_models_own(self):
        plan, asked, film = self.plan(self.REPLY)
        self.assertNotRegex(asked[0].split("The person's brief")[0], OURS)
        for ours in ("camera", "transition", "Order the shots"):
            self.assertNotIn(ours, asked[0])
        self.assertIn("find the direction in this subject", asked[0])
        self.assertEqual(plan["idea"], IDEA)
        self.assertEqual(plan["beats"][0], {"id": "s1", "kind": "drawn", "drawn": {"seconds": 7.3}, "text": "The dark", "say": "There was a lamp.", "direction": "Black; a filament warms."})
        saved = video_storyboard.apply(film["id"], plan["beats"], film["version"], plan["idea"])
        self.assertEqual(saved["direction"]["idea"], IDEA)
        self.assertEqual([b["id"] for b in video_author.waiting(saved)], ["s1"])

    def answers(self, *replies, way="own"):
        """The plan of a model that gives these answers in turn (an exception is raised), and how often it was asked."""
        left, film = list(replies), self.own(way)

        async def model(_text, _endpoint):
            reply = left.pop(0)
            if isinstance(reply, Exception):
                raise reply
            return reply if isinstance(reply, str) else json.dumps(reply)
        plan = asyncio.run(video_storyboard.plan("A film about a lamp", film, seconds=10, aspect="16:9", model=model))
        return plan, len(replies) - len(left), film

    def test_a_good_plan_without_a_written_direction_is_not_refused(self):
        """The rest of the plan is what it always was. Only a shot the model draws is drawn from the direction, so only then is it asked for
        once more; whatever comes back, the person gets the plan."""
        plain = {"version": 1, "shots": self.REPLY["shots"][1:]}
        drawn = {"version": 1, "shots": self.REPLY["shots"]}
        for more in ({}, {"idea": ""}, {"idea": None}, {"idea": 7}, {"idea": IDEA, "free": "true"}, {"idea": "x " * 900}):
            for way in ("own", "free"):
                with self.subTest(str(more)[:30], way=way):
                    plan, asked, film = self.answers({**plain, **more}, way=way)
                    self.assertEqual((asked, [b["kind"] for b in plan["beats"]], plan["free"]), (1, ["statement"], way == "free"))
                    saved = video_storyboard.apply(film["id"], plan["beats"], film["version"], plan.get("idea"), free=plan["free"])
                    self.assertEqual(saved["direction"]["way"], way)
        written, asked, _ = self.answers(drawn, self.REPLY)
        self.assertEqual((asked, written["idea"]), (2, IDEA), "a shot is drawn from it, so it is asked for once")
        for second in (drawn, "I cannot say.", RuntimeError("the connection ended"), {**drawn, "shots": []}):
            with self.subTest(second=str(second)[:30]):
                plan, asked, _ = self.answers(drawn, second)
                self.assertEqual((asked, [b["kind"] for b in plan["beats"]]), (2, ["drawn", "statement"]))
                self.assertNotIn("idea", plan)
        with self.assertRaisesRegex(video_storyboard.PlanError, "kind: choose"):       # a shot that does not fit is refused as ever
            self.answers(*[{"version": 1, "shots": [{"id": "s1", "kind": "poem", "seconds": 2}]}] * 2)

    def test_a_note_that_is_too_long_or_left_empty_costs_no_plan(self):
        """Seven of eight real films without a style had to be mended for a note a few letters too long. Notes are shortened; only what a
        shot is drawn from is asked for once more."""
        long = "The water rises, " * 20
        plain, drawn = self.REPLY["shots"][1], self.REPLY["shots"][0]
        reply = lambda *shots, **more: {"version": 1, "idea": IDEA, "shots": list(shots), **more}  # noqa: E731
        plan, asked, _ = self.answers(reply({**plain, "action": long, "sound_cue": long, "takeaway": long}))
        self.assertEqual((asked, [len(plan["shots"][0][k]) <= n for k, n in (("action", 300), ("sound_cue", 120), ("takeaway", 300))]), (1, [True] * 3))
        self.assertTrue(plan["shots"][0]["sound_cue"].endswith("rises"), "cut at the end of a word: " + plan["shots"][0]["sound_cue"])
        self.assertEqual(self.answers(reply({**drawn, "sound_cue": long}))[1], 1, "nobody draws from it")
        nothing = {k: None for k in ("sub", "say", "image", "number", "items", "camera", "transition", "sound_cue", "action", "locked")}
        for question in (None, ""):
            plan, asked, _ = self.answers(reply({**plain, **nothing}, question=question, free=None))
            self.assertEqual((asked, plan["question"], plan["shots"][0]), (1, None, plain), "nothing said is the same as left out")
        for second, words in ((reply(drawn), drawn["action"]), (reply({**drawn, "action": long}), None), ("no", None)):
            with self.subTest(second=str(second)[:40]):
                plan, asked, _ = self.answers(reply({**drawn, "action": long}), second)
                self.assertEqual(asked, 2)
                self.assertTrue(plan["beats"][0]["direction"] == words if words else long.startswith(plan["beats"][0]["direction"]))
        for wrong in ({"seconds": "soon"}, {"kind": None}, {"text": "x" * 141}, {"text": 5}):      # what is no note is refused as ever
            with self.subTest(wrong), self.assertRaises(video_storyboard.PlanError):
                self.answers(*[reply({**plain, **wrong})] * 2)

    def test_what_is_cut_from_a_drawn_shot_is_said(self):
        """Its action holds the words on the screen: when both answers are too long, the person hears that its end is gone."""
        drawn = self.REPLY["shots"][0]
        offer = "Slow water, a boat turning in the light. " * 7 + "Then the screen reads 'Save 40% until 3 May'"
        chinese = "Scene: " + "\u6d77\u6c34\u6162\u6162\u4e0a\u6da8" * 54
        for words, kept in ((offer, 280), (chinese, 300)):
            said = {"version": 1, "idea": IDEA, "shots": [{**drawn, "action": words}]}
            plan, asked, _ = self.answers(said, said)
            cut = plan["beats"][0]["direction"]
            self.assertTrue(asked == 2 and words.startswith(cut) and kept <= len(cut) <= 300, (asked, len(cut), cut[-30:]))
            told = [w for w in plan["warnings"] if w.startswith("s1: ") and "300 characters" in w]
            self.assertEqual(len(told), 1, plan["warnings"])
            self.assertIn("words meant for the screen", told[0])
        plan, _, _ = self.answers({"version": 1, "idea": IDEA, "shots": [drawn]})
        self.assertFalse([w for w in plan["warnings"] if "characters" in w], "nothing was cut")
        for idea, least in (("A quiet harbour film. " * 90, 1470), ("Idea: " + "\u6d77" * 1600, 1500)):
            plan, _, _ = self.answers({"version": 1, "idea": idea, "shots": [self.REPLY["shots"][1]]})
            self.assertTrue(least <= len(plan["idea"]) <= 1500, len(plan["idea"]))
            self.assertEqual(len([w for w in plan["warnings"] if "direction" in w and "1500 characters" in w]), 1, plan["warnings"])

    def test_with_freedom_it_is_told_only_that(self):
        _, asked, _ = self.plan(self.REPLY, "free")
        self.assertIn("full freedom", asked[0])
        self.assertNotIn("Find the direction", asked[0])

    def test_a_small_model_gets_the_engines_shots_and_is_not_told_of_others(self):
        plain = {**self.REPLY, "shots": self.REPLY["shots"][1:]}
        plan, asked, _ = self.plan(plain, draws=False)
        self.assertNotIn("drawn", asked[0])
        self.assertEqual([b["kind"] for b in plan["beats"]], ["statement"])
        with self.assertRaisesRegex(video_storyboard.PlanError, "kind: choose"):
            self.plan(self.REPLY, draws=False)
        self.assertFalse(video_author.can_draw({"kind": "local", "num_ctx": 8192}))
        self.assertTrue(video_author.can_draw({"kind": "local", "num_ctx": 131072}) and video_author.can_draw({"kind": "claude_cli"}))

    def test_a_picked_style_is_planned_as_before(self):
        self.assertEqual(video_storyboard.prompt("x", seconds=9, aspect="16:9").split("\n\nTarget")[0], video_storyboard.SYSTEM)


class Author(Case):
    def setUp(self):
        super().setUp()
        self.on.add("studio_jobs")
        studio_jobs._save({})

    def write(self, *replies, window=None):
        asked, left = [], list(replies)

        async def model(text, _endpoint):
            asked.append(text)
            return left.pop(0)

        async def ensure(project, aspect, only=None):
            return (window or (lambda _p, _o: {}))(project, only)
        with patch.object(video_drawn, "ensure", ensure):
            return asyncio.run(video_author.write(self.video["id"], None, model)), asked

    def planned(self, count=2):
        self.film(*[{"id": f"d{i}", "kind": "drawn", "text": f"Shot {i}", "direction": "It glows.", "drawn": {"seconds": 2}} for i in range(count)])
        return self.own()

    def test_each_shot_is_written_knowing_the_one_before(self):
        self.planned()
        bad, asked = self.write("```html\n<body>first</body>\n```", "Here it is: <main>second</main>")
        self.assertEqual(bad, {})
        self.assertIn(IDEA, asked[0])
        self.assertNotRegex(asked[0], OURS)
        self.assertNotIn("page of the shot before", asked[0])
        self.assertIn("first", asked[1])
        film = video_store.get(self.video["id"])
        self.assertEqual([video_drawn.read(film["id"], b["drawn"]["page"]) for b in film["beats"][1:]], ["<body>first</body>", "<main>second</main>"])

    def test_a_shot_is_shown_how_the_long_page_before_it_ends(self):
        self.planned()
        long = "<body><style>.shell{fill:#eee}</style><script>" + "/* waves */\n" * 3000 + "end({ground:'#c9a86a', disc:[330,430]})</script></body>"
        _, asked = self.write(long, "<main>second</main>")
        self.assertIn(".shell{fill:#eee}", asked[1])
        self.assertIn("end({ground:'#c9a86a', disc:[330,430]})", asked[1])
        self.assertIn("same place, size and colours", asked[1])
        self.planned()
        picture = "data:image/png;base64," + "QUJD" * 20000
        _, asked = self.write(f"<body><img src='{picture}'><script>{'x();' * 20000}last()</script></body>", "<main>second</main>")
        self.assertLess(len(asked[1]), video_author.LINK + 8000)
        self.assertNotIn("QUJDQUJD", asked[1], "a picture's own data says nothing to a model")
        self.assertIn("last()", asked[1])

    def test_the_voice_is_measured_before_the_page_is_written(self):
        say = "The Moon pulls the sea. Then the beach turns."
        self.film({"id": "d0", "kind": "drawn", "text": "Tide", "say": say, "drawn": {"seconds": 8}})
        self.own()
        tone = lambda text, voice, speed=1.: b"\1\0" * int(video_narration.RATE * len(text.split()) * .4)
        with patch.object(video_narration, "_ready", lambda voice: SimpleNamespace(synthesize=tone)):
            _, asked = self.write("<body>a</body>")
        parts = video_store.get(self.video["id"])["beats"][1]["spoken"]["parts"]
        self.assertEqual(len(parts), 2)
        for start, end, text in parts:
            self.assertIn(f"{start:g} to {end:g} s: {text}", asked[0])
        self.film({"id": "d0", "kind": "drawn", "text": "Tide", "say": say, "drawn": {"seconds": 8}})
        self.own()
        with patch.object(video_narration, "_ready", side_effect=RuntimeError("no voice here")):
            bad, asked = self.write("<body>a</body>")
        self.assertEqual((bad, "to be measured" in asked[0]), ({}, True), "without the voice's files the shot is written all the same")

    def test_captions_are_there_only_when_asked_for(self):
        shot = {"id": "d0", "kind": "drawn", "text": "Tide", "say": "The Moon pulls the sea.", "drawn": {"seconds": 8}}
        looked = self.film(shot)
        self.assertTrue(looked["narration"]["captions"], "a film with a look keeps them as before")
        kept = {k: v for k, v in looked.items() if k not in ("look", "music", "narration")}
        own = video_store.save(looked["id"], {**kept, "direction": {"way": "own", "idea": IDEA}})
        self.assertFalse(own["narration"]["captions"])
        for said, on in (({"voice": "bf_emma"}, False), ({"speed": 1.1}, False), ({"captions": True, "voice": "bf_emma"}, True), ({"caption_style": "punch"}, True)):
            with self.subTest(said):
                self.assertEqual(video_store.save(own["id"], {**video_store.get(own["id"]), "narration": said})["narration"]["captions"], on)
        asked = video_store.save(own["id"], {**own, "narration": {**own["narration"], "captions": True}})
        self.assertTrue(asked["narration"]["captions"])

    def test_one_repair_with_the_reason_then_the_film_stays(self):
        self.planned(1)
        bad, asked = self.write("<body>a</body>", "<body>b</body>", window=lambda p, only: {only[0]: "It shows nothing."} if "a</body" in video_drawn.read(p["id"], p["beats"][1]["drawn"]["page"]) else {})
        self.assertEqual((bad, len(asked)), ({}, 2))
        self.assertIn("It shows nothing.", asked[1])
        self.planned(1)
        bad, asked = self.write("no page", "still none")
        self.assertEqual((list(bad), len(asked)), (["d0"], 2))
        self.assertEqual(len(video_author.waiting(video_store.get(self.video["id"]))), 1)

    def test_what_the_person_did_meanwhile_stays(self):
        self.planned(1)
        mine = "<body>mine</body>"

        async def model(_text, _endpoint):
            film = video_store.get(self.video["id"])
            video_store.save(film["id"], video_tools.edit(film, [{"op": "draw", "id": "d0", "html": mine}]))
            return "<body>theirs</body>"
        asyncio.run(video_author.write(self.video["id"], None, model))
        film = video_store.get(self.video["id"])
        self.assertEqual(video_drawn.read(film["id"], film["beats"][1]["drawn"]["page"]), mine)

    def test_it_begins_once_and_a_lost_connection_is_said(self):
        self.planned(1)

        async def go():
            async def lost(*_a, **_k):
                await asyncio.sleep(0)
                raise RuntimeError("secret detail")
            with patch.object(video_agent, "ask_model", lost):
                self.assertTrue(video_author.start(self.video["id"]))
                self.assertFalse(video_author.start(self.video["id"]))
                return await video_author.finished(self.video["id"])
        said = asyncio.run(go())
        self.assertIn("could not be reached", said["d0"])
        self.assertNotIn("secret", str(said))
        self.on.clear()
        self.assertFalse(video_author.start(self.video["id"]))

    def job(self):
        return next(j for j in studio_jobs.drawer(self.video["id"]) if j["kind"] == "draw")

    def going(self, model, then):
        """Start writing with this model and a window that draws everything, and do `then` while it goes."""
        async def drawn(*_a, **_k):
            return {}

        async def go():
            with patch.object(video_agent, "ask_model", model), patch.object(video_drawn, "ensure", drawn), patch.object(video_agent, "endpoint", return_value={"kind": "claude_cli", "model": "m1"}):
                self.assertTrue(video_author.start(self.video["id"], "e1"))
                return await then()
        return asyncio.run(go())

    def test_the_job_list_says_which_shot_and_how_long_each_took(self):
        self.planned(3)
        seen = []

        async def model(_text, _endpoint):
            seen.append((self.job()["state"], self.job()["progress"], self.job()["eta"]["shots"]))
            return "<body>x</body>"
        self.assertEqual(self.going(model, lambda: video_author.finished(self.video["id"])), {})
        self.assertEqual(seen, [("drawing", {"shot": n, "of": 3}, 4 - n) for n in (1, 2, 3)])
        job = self.job()
        self.assertEqual((job["state"], len(job["each"]), job["model"]), ("ready", 3, "m1"))
        self.assertEqual(studio_jobs.draw_time("m1", 2)["from"], 3, "the next plan is told from what was measured here")
        self.assertEqual(studio_jobs.draw_time("other", 4), {"shots": 4, "low": 480, "high": 840, "from": 0})

    def test_stopping_ends_the_model_and_keeps_what_is_drawn(self):
        self.planned(3)
        ended, second = [], asyncio.Event()

        async def model(_text, _endpoint):
            if not video_drawn.names(video_store.get(self.video["id"])):
                return "<body>first</body>"
            second.set()
            try:
                await asyncio.sleep(60)
            finally:
                ended.append(True)

        async def stop():
            await second.wait()
            waits = asyncio.create_task(video_author.finished(self.video["id"]))
            await asyncio.sleep(0)
            studio_jobs.cancel(self.job()["id"])
            return await asyncio.wait_for(waits, 5)
        said = self.going(model, stop)
        self.assertEqual((ended, list(said), set(said.values())), ([True], ["d1", "d2"], {video_author.STOPPED}))
        self.assertEqual([b["id"] for b in video_author.waiting(video_store.get(self.video["id"]))], ["d1", "d2"])
        self.assertEqual((self.job()["state"], self.job()["progress"]), ("cancelled", {"shot": 2, "of": 3}))
        self.assertFalse(video_author.going(self.video["id"]))

        async def rest(_text, _endpoint):
            return "<body>rest</body>"

        old = self.job()

        async def again():      # Retry goes on where it stopped, once
            async def drawn(*_a, **_k):
                return {}
            with patch.object(video_agent, "ask_model", rest), patch.object(video_drawn, "ensure", drawn), patch.object(video_agent, "endpoint", return_value={"kind": "claude_cli", "model": "m1"}):
                new = video_author.again(old)
                with self.assertRaisesRegex(ValueError, "already drawing"):
                    video_author.again(old)
                await video_author.finished(self.video["id"])
                return new
        new = asyncio.run(again())
        self.assertEqual((new["repeats"], new["costs_provider_call"], studio_jobs.get(new["id"])["state"], studio_jobs.get(new["id"])["progress"]["of"]), (old["id"], True, "ready", 2))
        self.assertEqual(video_author.waiting(video_store.get(self.video["id"])), [])
        with self.assertRaisesRegex(ValueError, "No shot of this film waits"):
            video_author.again(old)

    def test_after_the_app_was_closed_the_film_waits_and_does_not_draw(self):
        self.planned(2)
        job = studio_jobs.start("draw", self.video["id"], model="m1")
        studio_jobs.move(job["id"], "drawing")
        studio_jobs.tell(job["id"], 1, 2)
        with patch("core.accounts.all_accounts", return_value=[accounts.effective_account()]):
            studio_job_bridge.interrupt_on_start()
        self.assertEqual((self.job()["state"], self.job()["eta"]), ("interrupted", None))
        self.assertEqual(asyncio.run(video_author.finished(self.video["id"])), {})
        film = video_store.get(self.video["id"])
        self.assertEqual(set(asyncio.run(video_drawn.ensure(film, film["aspects"][0])).values()), {video_drawn.WAITS})

    def test_a_shot_that_could_not_be_drawn_fails_the_job_with_its_number(self):
        self.planned(1)

        async def model(_text, _endpoint):
            return "no page"
        self.going(model, lambda: video_author.finished(self.video["id"]))
        self.assertEqual(self.job()["state"], "failed")
        self.assertRegex(self.job()["error"]["detail"], r"Shot 2 could not be drawn: ")
        self.assertEqual(self.job()["each"], [], "a shot that failed is no measure of how long one takes")


if __name__ == "__main__":
    unittest.main()
