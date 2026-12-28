"""The style chosen on New video changes the video that is made: a built-in style, a reference the person uploaded, and
"What to take" from it (core/studio_style_start.py, tabs/studio/drafts.py). The model and the reading are stand-ins."""
import json
import os
import sys
import time
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.test_data_support import TestDataDirectory
DATA = TestDataDirectory(prefix="studio-style-start-")
os.environ["JARVIS_DATA_DIR"] = DATA.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(DATA.name, "vault"))

from fastapi import FastAPI
from fastapi.testclient import TestClient
from core import custom_tabs, settings, studio_style_start, style_pack_store, style_packs, style_reference, tab_api, video_agent, video_drawn, video_store, video_author, video_lookfix
from core.atomic_io import write_json_atomic
from core.middleware import require_user
settings.update_settings(enabled_tab_templates=["studio"])
custom_tabs.discover()
from kairos_tabs.studio import routes as tab_routes

REPORT = {"id": "abcdef012345", "palette": {"colours": [{"hex": "#101418", "share": .6}, {"hex": "#e8e8e8", "share": .2}, {"hex": "#22d3ee", "share": .2}], "bands": {}},
          "look": {"drawn": True}, "camera": {"counts": {"push": 3, "pan": 1}}, "transitions": {"counts": {"whip": 2}},
          "shots": {"count": 9, "per_minute": 30, "lengths": [2.0, 1.8], "seconds": {"mean": 1.9, "median": 1.8, "min": 1, "max": 4, "p10": 1.2, "p90": 3.1}},
          "captions": {"placement": "none"},
          "audio": {"present": True, "loudness_dbfs": -14, "music": True, "speech": {"words_per_second": 3.0}}}
ALL = ("colour", "pacing", "camera", "transitions", "captions", "sound")


class Start(unittest.TestCase):
    def setUp(self):
        app = FastAPI()
        app.include_router(tab_routes.router)
        app.dependency_overrides[require_user] = lambda: "alice"
        self.http = TestClient(app)
        self.asked, self.said = [], []

        async def model(text, endpoint_id=None):
            self.asked.append(text)
            return json.dumps({"version": 1, "shots": [{"id": "open", "kind": "title", "seconds": 6, "text": "Meet"}, {"id": "close", "kind": "end", "seconds": 6, "text": "Bye"}]})

        def report(report_id):
            if report_id != REPORT["id"]:
                raise LookupError("No such reference report in this account.")
            return REPORT
        for p in (patch.object(tab_api, "is_admin", return_value=False), patch.object(video_agent, "ask_model", model),
                  patch.object(style_reference, "get", report),
                  patch.object(tab_api, "chat_attach_files", lambda session, ids, text: self.said.append(text))):
            p.start()
            self.addCleanup(p.stop)
        settings.update_settings(host_features={"studio_drafts": True, "studio_storyboard": True})
        self.addCleanup(lambda: settings.update_settings(host_features={}))
        self.base = "/api/tab-studio/drafts/draft-" + uuid.uuid4().hex[:12]

    def make(self, ok=200, **draft):
        saved = self.http.put(self.base, json={"expected_revision": 0, "idea": "A 12-second film", "targets": [{"aspect": "16:9", "seconds": 12}], **draft})
        self.assertEqual(saved.status_code, 200, saved.text)
        started = self.http.post(self.base + "/start", json={"request_id": "request-0001"})
        self.assertEqual(started.status_code, ok, started.text)
        return (saved.json(), started.json(), video_store.get(started.json()["video_id"])) if ok == 200 else started.json()

    def plan(self):
        return self.http.post(self.base + "/plan", json={"request_id": "plan-0001"}).json()

    def test_without_a_style_the_film_is_the_models_own_from_idea_to_drawn_shot(self):
        """Host feature studio_free_direction: nothing of ours in the project, the plan or what the model reads; its shot is written once
        the person approves the plan."""
        settings.update_settings(host_features={"studio_drafts": True, "studio_storyboard": True, "studio_free_direction": True})
        plan = {"version": 1, "idea": "One line that grows.", "shots": [{"id": "s1", "kind": "drawn", "seconds": 12, "text": "The line", "action": "It grows."}]}

        async def model(text, endpoint_id=None):
            self.asked.append(text)
            return "<body><svg></svg></body>" if text.startswith("You draw one shot") else json.dumps(plan)
        tried = []

        async def ensure(project, aspect, only=None):
            tried.append(only)
            return {}
        with patch.object(video_agent, "ask_model", model), patch.object(video_agent, "endpoint", lambda ident=None: {"id": "e", "kind": "claude_cli"}), \
             patch.object(video_drawn, "ensure", ensure), TestClient(self.http.app) as http:
            self.http = http
            _, _, video = self.make(targets=[{"aspect": "9:16", "seconds": 12}])
            self.assertEqual((video["look"], video["direction"], video["aspects"], video["music"]["volume"], [b["kind"] for b in video["beats"]], self.said),
                             ("own", {"way": "own"}, ["9:16"], 0, ["drawn"], []))
            self.assertEqual(self.plan()["status"], "proposed")
            applied = http.post(self.base + "/plans/plan-0001/apply")
            self.assertEqual(applied.status_code, 200, applied.text)
            for _ in range(200):
                film = video_store.get(video["id"])
                if film["beats"][0]["drawn"].get("page"):
                    break
                time.sleep(.02)
            self.assertEqual((film["direction"]["idea"], [b["id"] for b in film["beats"]], film["beats"][0]["direction"]), ("One line that grows.", ["s1"], "It grows."))
            self.assertIn("<svg>", video_drawn.read(film["id"], film["beats"][0]["drawn"]["page"]))
            self.assertIn("One line that grows.", self.asked[-1])
            tokens = http.get(f"/api/tab-studio/films/{film['id']}/tokens").json()
            self.assertEqual(tokens["variables"]["--ds-bg"], "#FFFFFF")

    def test_free_is_a_choice_only_with_the_feature(self):
        body = {"expected_revision": 0, "idea": "A film", "targets": [{"aspect": "16:9"}], "style": {"kind": "free"}}
        settings.update_settings(host_features={"studio_drafts": True, "studio_storyboard": True, "studio_free_direction": False})
        self.assertEqual(self.http.put(self.base, json=body).status_code, 422)
        settings.update_settings(host_features={})          # what a person has who set nothing
        _, _, video = self.make(style={"kind": "free"})
        self.assertEqual((video["direction"], self.said), ({"way": "free"}, []))

    def test_a_kept_free_breaks_nothing_once_the_feature_is_off(self):
        on = {"studio_drafts": True, "studio_storyboard": True, "studio_free_direction": True}
        settings.update_settings(host_features=on)
        body = {"expected_revision": 0, "idea": "A film", "targets": [{"aspect": "16:9", "seconds": 12}], "style": {"kind": "free"}}
        self.assertEqual(self.http.put(self.base, json=body).json()["style"], {"kind": "free"})
        self.assertEqual(self.http.get(self.base).json()["style"], {"kind": "free"})
        settings.update_settings(host_features={**on, "studio_free_direction": False})
        self.assertEqual(self.http.get(self.base).json()["style"], {"kind": "auto"})        # what the page holds, and so saves
        started = self.http.post(self.base + "/start", json={"request_id": "request-0001"})
        self.assertEqual(started.status_code, 200, started.text)
        self.assertNotIn("direction", video_store.get(started.json()["video_id"]))
        self.assertEqual(self.plan()["status"], "proposed")
        settings.update_settings(host_features=on)
        self.base = "/api/tab-studio/drafts/draft-" + uuid.uuid4().hex[:12]
        self.make(style={"kind": "free"})
        settings.update_settings(host_features={**on, "studio_free_direction": False})
        self.asked.clear()
        self.plan()
        self.assertTrue(self.asked, "a film begun in freedom still gets its plan")

    def test_the_pressed_tile_counts_over_a_style_named_in_the_words(self):
        settings.update_settings(host_features={"studio_drafts": True, "studio_storyboard": True, "studio_free_direction": True})
        idea, named = "Bees, in the Crayon Explainers style", "Crayon Explainers"
        reply = {"version": 1, "idea": "One dot.", "shots": [{"id": "s1", "kind": "statement", "seconds": 12, "text": "Bees"}]}

        async def model(text, endpoint_id=None):
            self.asked.append(text)
            return json.dumps(reply)
        heard = patch.object(video_agent, "ask_model", model)
        heard.start()
        self.addCleanup(heard.stop)
        for style, way, preset, says in (({"kind": "free"}, {"way": "free"}, None, "You pressed Free, so this film follows no style."),
                                         ({"kind": "builtin", "pack_id": "illustrated-stories"}, None, "illustrated-stories", "You picked Illustrated Stories, so this film follows that."),
                                         ({"kind": "builtin", "pack_id": "crayon-explainers"}, None, "crayon-explainers", None), ({"kind": "auto"}, None, "crayon-explainers", None)):
            with self.subTest(style):
                self.asked.clear(), self.said.clear()
                self.base = "/api/tab-studio/drafts/draft-" + uuid.uuid4().hex[:12]
                _, _, video = self.make(idea=idea, style=style)
                self.assertEqual((video.get("direction"), video.get("style_preset")), (way, preset))
                plan = self.plan()
                self.assertEqual(plan["status"], "proposed", plan)
                told = [w for w in plan.get("warnings") or [] if "in your idea" in w]
                self.assertEqual(told, [f"{says} The {named} style in your idea was left aside."] if says else [])
                for heard in (self.asked[0], "\n".join(self.said)):
                    self.assertEqual("That choice counts" in heard, bool(says), heard)
        # Whoever draws a shot reads the idea too: the choice stands beside it there as well.
        plan = {"version": 1, "idea": "One dot.", "shots": [{"id": "s1", "kind": "drawn", "seconds": 12, "text": "The dot", "action": "It grows."}]}

        async def model(text, endpoint_id=None):
            return json.dumps(plan)
        self.base = "/api/tab-studio/drafts/draft-" + uuid.uuid4().hex[:12]
        with patch.object(video_agent, "ask_model", model), patch.object(video_agent, "endpoint", lambda ident=None: {"id": "e", "kind": "claude_cli"}):
            self.make(idea=idea + ". " + "b" * 3950, style={"kind": "free"})
            asked = self.plan()["asked"]["idea"]
        self.assertTrue(asked.startswith(idea) and len(asked) <= 4000 and asked.endswith("take nothing from it."), asked[-200:])

    def test_a_style_or_freedom_asked_for_in_words_holds(self):
        settings.update_settings(host_features={"studio_drafts": True, "studio_storyboard": True, "studio_free_direction": True})
        for idea, preset in (("Bees, in the Crayon Explainers style", "crayon-explainers"), ("Bees. Style: crayon explainers.", "crayon-explainers"),
                             ("Bees, in the style of Crayon Explainers", "crayon-explainers"), ("Bees. The style should be Crayon Explainers", "crayon-explainers"),
                             ("Bees, with the look of the 'Crayon Explainers'", "crayon-explainers"), ("Bienen, im Stil von Crayon Explainers", "crayon-explainers"),
                             ("No music, in the Crayon Explainers style", "crayon-explainers"), ("Not too long. Crayon Explainers style.", "crayon-explainers"),
                             ("Bees, no words in the Crayon Explainers style", None),
                             ("It should not look like the Crayon Explainers style", None), ("Bees, never again in the style of Crayon Explainers", None),
                             ("I'm tired of the Crayon Explainers style", None), ("The Crayon Explainers style is not what I want", None),
                             ("Bees. I have had enough of the Crayon Explainers look", None), ("Bienen, bitte nie wieder im Stil von Crayon Explainers", None),
                             ("I don't want music, use the Crayon Explainers style", "crayon-explainers"),
                             ("Bees, not in the Crayon Explainers style", None), ("Bees, without the Crayon Explainers look", None), ("Bees, no Cinematic film style", None),
                             ("Bees. Don't make it in the style of Crayon Explainers", None), ("Bees, anything but the Crayon Explainers style", None),
                             ("Bienen, nicht im Stil von Crayon Explainers", None), ("Not the Crayon Explainers style but the Illustrated Stories style", "illustrated-stories"),
                             ("A cinematic film look at how rain forms", None), ("A cinematic film about rain", None),
                             ("A cinematic film about crayon explainers", None), ("Crayon Explainers style, or Illustrated Stories style?", None)):
            with self.subTest(idea):
                self.base = "/api/tab-studio/drafts/draft-" + uuid.uuid4().hex[:12]
                _, _, video = self.make(idea=idea)
                self.assertEqual((video.get("style_preset"), "direction" in video), (preset, preset is None))
        plan = {"version": 1, "idea": "Only sound and one dot.", "free": True, "shots": [{"id": "s1", "kind": "statement", "seconds": 4, "text": "Bees"}]}

        async def model(text, endpoint_id=None):
            self.asked.append(text)
            return json.dumps(plan)
        self.base = "/api/tab-studio/drafts/draft-" + uuid.uuid4().hex[:12]
        with patch.object(video_agent, "ask_model", model), patch.object(video_agent, "endpoint", lambda ident=None: {"id": "e", "kind": "claude_cli"}):
            _, _, video = self.make(idea="Bees. Surprise me!")
            self.assertEqual(self.plan()["status"], "proposed")
            self.http.post(self.base + "/plans/plan-0001/apply")
        self.assertEqual(video_store.get(video["id"])["direction"], {"way": "free", "idea": "Only sound and one dot."})

    def test_a_picked_style_stays_the_direction_with_the_feature_too(self):
        settings.update_settings(host_features={"studio_drafts": True, "studio_storyboard": True, "studio_free_direction": True})
        _, _, video = self.make(style={"kind": "builtin", "pack_id": "crayon-explainers"})
        self.assertEqual((video["style_preset"], "direction" in video), ("crayon-explainers", False))

    def test_a_hand_drawn_style_is_drawn_whole_in_its_own_line_and_colours(self):
        """Its engine scenes are flat figures with stock icons: a viewer saw no crayon in Crayon Explainers."""
        settings.update_settings(host_features={"studio_drafts": True, "studio_storyboard": True, "studio_free_direction": True})
        shots = [{"id": f"d{n}", "kind": "drawn", "seconds": 4, "text": f"Shot {n}", "action": "x" * 280, "say": "Look at the sea."} for n in (1, 2, 3)]

        async def model(text, endpoint_id=None):
            self.asked.append(text)
            return json.dumps({"version": 1, "shots": [*shots, {"id": "e", "kind": "end", "seconds": 2, "text": "The end"}]})
        with patch.object(video_agent, "ask_model", model), patch.object(video_agent, "endpoint", lambda ident=None: {"id": "e", "kind": "claude_cli"}):
            _, _, video = self.make(style={"kind": "builtin", "pack_id": "crayon-explainers"}, idea="How tides work. Our colours are navy and orange.", locks=["Never a face"])
            planned = self.plan()
            self.assertEqual((planned["status"], len(self.asked)), ("proposed", 1), planned)
            self.assertFalse(any("notes for now" in w or "Words and pictures only" in w for w in planned["warnings"]), planned["warnings"])
            self.assertEqual((planned["drawing"]["shots"], planned["drawing"]["from"]), (3, 0), "how long drawing takes is said before the person uses the plan")
            self.assertLess(0, planned["drawing"]["low"] < planned["drawing"]["high"])
            with patch.object(tab_api, "video_write_shots") as write:
                self.assertEqual(self.http.post(self.base + "/plans/plan-0001/apply").status_code, 200)
                write.assert_called_once()
        film = video_store.get(video["id"])
        self.assertEqual(([b["kind"] for b in film["beats"]], film["style_preset"], "direction" in film), (["drawn"] * 3 + ["end"], "crayon-explainers", False))
        said = video_author.prompt(film, film["beats"][0], film["aspects"][0])
        for word in ("The person picked the style Crayon Explainers", "wax crayon", "#e8bc62", "#282e32", "Outfit"):
            self.assertIn(word, said)
        self.assertNotIn("Nobody picked", said)
        # What the person asked for goes to everyone who draws, changes or judges a shot, and holds over the style's own colours.
        self.assertEqual(film["asked"], {"idea": "How tides work. Our colours are navy and orange.", "locks": ["Never a face"]})
        for who, words in (("whoever draws a shot", said), ("Ask Kairos", video_agent.prompt(film, "Add a shot", {}, [], {})), ("Look and fix", video_lookfix.pack_rules(film))):
            with self.subTest(who):
                self.assertIn("The person picked the style Crayon Explainers", words)
                for word in ("Our colours are navy and orange", "Never a face", "over the style's own colours"):
                    self.assertIn(word, words)
                self.assertLess(words.index("navy and orange"), words.index("The person picked the style"), "read before the style")
        self.assertEqual(video_store.save(film["id"], film)["asked"], film["asked"], "the editor's save keeps it")
        for wrong in ("navy", {"idea": 1}, {"locks": "navy"}, {"locks": ["x"] * 13}, {"more": "x"}):
            with self.assertRaisesRegex(ValueError, "asked"):
                video_store.validate({**film, "asked": wrong})
        self.assertIn("wax crayon", video_lookfix.pack_rules(film), "whoever looks at it judges it in the picked style")

    def test_the_editor_saves_a_film_whose_shots_are_drawn(self):
        """The person's words came with the film and went back with every change; the route knew no such field and refused them all."""
        from routes import video_routes
        app = FastAPI()
        app.include_router(video_routes.router)
        app.dependency_overrides[require_user] = lambda: "alice"
        page = TestClient(app)
        on = {"studio_drafts": True, "studio_storyboard": True, "studio_free_direction": True}
        first = self.base

        async def model(text, endpoint_id=None):
            return json.dumps({"version": 1, "idea": "One line that grows.", "shots": [{"id": f"d{n}", "kind": "drawn", "seconds": 4, "text": f"Shot {n}", "action": "A tide."} for n in (1, 2, 3)]})
        for name, style in (("its own", {"kind": "auto"}), ("crayon", {"kind": "builtin", "pack_id": "crayon-explainers"}), ("free", {"kind": "free"})):
            with self.subTest(name), patch.object(video_agent, "ask_model", model), patch.object(video_agent, "endpoint", lambda ident=None: {"id": "e", "kind": "claude_cli"}):
                settings.update_settings(host_features=on)
                self.base = first[:-12] + uuid.uuid4().hex[:12]
                _, _, video = self.make(style=style, idea="How tides work, in navy.", locks=["Never a face"])
                self.assertEqual(self.plan()["status"], "proposed")
                with patch.object(tab_api, "video_write_shots"):
                    self.assertEqual(self.http.post(self.base + "/plans/plan-0001/apply").status_code, 200)
                url, words = f"/api/videos/{video['id']}", {"idea": "How tides work, in navy.", "locks": ["Never a face"]}
                for features in (on, {}):
                    settings.update_settings(host_features=features)
                    film = page.get(url).json()
                    self.assertEqual(film["asked"], words)
                    title = f"Tides {len(features)}"
                    saved = page.put(url, json={**film, "title": title})
                    self.assertEqual(saved.status_code, 200, saved.text)
                    again = page.get(url).json()
                    self.assertEqual({k: v for k, v in again.items() if k not in ("version", "updated")}, {**{k: v for k, v in film.items() if k not in ("version", "updated")}, "title": title})
                    # The words lead every model that draws the film, so they are the ones the server kept, whatever comes back.
                    for given in ({"idea": "Something else."}, {"more": "x"}, None):
                        saved = page.put(url, json={**page.get(url).json(), "asked": given})
                        self.assertEqual((saved.status_code, saved.json().get("asked")), (200, words), given)
        made = page.post("/api/videos", json={"title": "New", "look": "nordic", "beats": [{"id": "a", "kind": "title", "text": "Hi", "bars": 2}], "asked": words})
        self.assertEqual((made.status_code, "asked" in made.json()), (200, False), made.text)

    def test_every_field_a_film_can_have_comes_back_through_the_editors_save(self):
        from routes import video_routes
        self.assertEqual((video_store.FIELDS | video_store.META) - set(video_routes.VideoBody.model_fields), set(), "the route refuses what it does not know")
        plain = video_routes.VideoBody(title="A", look="plain", beats=[{"id": "a"}]).project()
        self.assertNotIn(None, plain.values(), "and a field the film does not have stays away")

    def test_a_picked_style_plans_its_own_kind_of_shot(self):
        """Host feature studio_free_direction, with a model that cannot draw a page: each built-in style's shots can be planned, with characters made for the film."""
        settings.update_settings(host_features={"studio_drafts": True, "studio_storyboard": True, "studio_free_direction": True})
        hero = lambda form: [{"character": "gardener", "design": {"name": "Wren", "form": form, "family": "round"}}]
        cases = {"crayon-explainers": ("scene", {"setting": "room", "shot": "wide", "cast": [{"character": "lead"}]}, None),
                 "illustrated-stories": ("scene", {"setting": "city", "shot": "close"}, None),
                 "flat-2d": ("scene", {"setting": "meadow", "cast": [{"character": "gardener", "x": .5}]}, hero("role")),
                 "glossy-3d": ("stage", {"set": "mint", "cast": [{"character": "gardener", "x": 0}]}, hero("3d")),
                 "voxel-3d": ("voxel", {"world": "meadow", "cast": [{"character": "gardener", "x": 0}]}, hero("voxel")),
                 "world-25d": ("world", {"set": "street", "cast": [{"character": "gardener", "x": 0}]}, hero("role")),
                 "block-classic": ("story", {"place": "meadow", "cast": [{"character": "gardener", "x": 0, "y": 0}]}, hero("block")),
                 "cinematic-film": ("shot", {"environment": "mist"}, None)}
        self.assertEqual(set(cases) | {"motion-type"}, set(style_packs.BUILT_IN))
        for pack_id, (kind, field, cast) in cases.items():
            with self.subTest(pack_id):
                shot = {"id": "own", "kind": kind, "seconds": 4, kind: field, **({} if kind == "shot" else {"say": "Look at this garden."}),
                        **({"speaker": "gardener"} if kind == "story" else {})}
                plan = {"version": 1, "shots": [shot], **({"cast": cast} if cast else {})}

                async def model(text, endpoint_id=None):
                    self.asked.append(text)
                    return json.dumps(plan)
                self.base = "/api/tab-studio/drafts/draft-" + uuid.uuid4().hex[:12]
                with patch.object(video_agent, "ask_model", model), patch.object(video_author, "can_draw", return_value=False):
                    _, _, video = self.make(style={"kind": "builtin", "pack_id": pack_id}, targets=[{"aspect": "9:16", "seconds": 12}])
                    if kind == "story":
                        video_store.save(video["id"], {**video, "aspects": ["9:16"]})
                    planned = self.plan()
                self.assertEqual((planned["status"], planned.get("errors")), ("proposed", None), planned)
                self.assertIn(f"kind {kind}, with a field {kind}", self.asked[-1])
                self.assertFalse(any("Studio chat" in w for w in planned["warnings"]), planned["warnings"])
                applied = self.http.post(self.base + "/plans/plan-0001/apply")
                self.assertEqual(applied.status_code, 200, applied.text)
                film = video_store.get(video["id"])
                self.assertEqual([b["kind"] for b in film["beats"]], [kind])
                self.assertEqual(bool(film.get("cast")), pack_id != "cinematic-film")
                if kind == "shot":
                    self.assertEqual(film["beats"][0]["shot"]["seconds"], 4)

    def test_the_one_repair_of_a_styled_plan_names_every_shot_that_is_wrong(self):
        """The words asked for a palette, which no planned scene takes, and only the first wrong shot was named: every Crayon film
        was planned as plain words."""
        settings.update_settings(host_features={"studio_drafts": True, "studio_storyboard": True, "studio_free_direction": True})
        shot = lambda n, **more: {"id": f"s{n}", "kind": "scene", "seconds": 4, "say": "Look at the sea.", "scene": {"setting": "city", **more}}  # noqa: E731
        bad, good = [json.dumps({"version": 1, "shots": [shot(n, **({"palette": "night"} if wrong and n != 2 else {})) for n in (1, 2, 3)]}) for wrong in (True, False)]

        async def model(text, endpoint_id=None):
            self.asked.append(text)
            return good if len(self.asked) == 2 else bad
        with patch.object(video_agent, "ask_model", model), patch.object(video_author, "can_draw", return_value=False):
            self.make(style={"kind": "builtin", "pack_id": "crayon-explainers"})
            planned = self.plan()
        self.assertNotRegex(self.asked[0], "(?i)set palette")
        self.assertEqual((planned["status"], [s["kind"] for s in planned["shots"]]), ("proposed", ["scene"] * 3))
        fixes = self.asked[1].split("Your previous answer:")[0]
        self.assertIn("beats[0].scene.palette", fixes)
        self.assertIn("beats[2].scene.palette", fixes)
        self.assertNotIn("beats[1]", fixes)

    def test_a_picked_style_fills_most_of_its_film(self):
        settings.update_settings(host_features={"studio_drafts": True, "studio_storyboard": True, "studio_free_direction": True})
        words = lambda n: {"id": f"w{n}", "kind": "statement", "seconds": 3, "text": "Words"}  # noqa: E731
        scene = lambda n: {"id": f"s{n}", "kind": "scene", "seconds": 4, "say": "Look at the city.", "scene": {"setting": "city"}}  # noqa: E731
        answers = [[words(1), words(2), scene(3), words(4)], [words(1), scene(2), scene(3), scene(4)]]

        async def model(text, endpoint_id=None):
            self.asked.append(text)
            return json.dumps({"version": 1, "shots": answers[len(self.asked) - 1]})
        with patch.object(video_agent, "ask_model", model), patch.object(video_author, "can_draw", return_value=False):
            self.make(style={"kind": "builtin", "pack_id": "crayon-explainers"})
            planned = self.plan()
        self.assertEqual((planned["status"], [s["kind"] for s in planned["shots"]]), ("proposed", ["statement", "scene", "scene", "scene"]))
        self.assertIn("only 1 of 4 shots is a scene", self.asked[1])

    def test_a_model_that_cannot_plan_the_styles_shots_plans_plain_ones_and_says_so(self):
        settings.update_settings(host_features={"studio_drafts": True, "studio_storyboard": True, "studio_free_direction": True})
        bad = json.dumps({"version": 1, "shots": [{"id": "own", "kind": "stage", "seconds": 4, "stage": {"set": "mint", "cast": [{"character": "nobody"}]}}]})
        plain = json.dumps({"version": 1, "shots": [{"id": "a", "kind": "title", "seconds": 6, "text": "Meet"}]})

        async def model(text, endpoint_id=None):
            self.asked.append(text)
            return bad if "The picked style draws its own shots" in text else plain
        with patch.object(video_agent, "ask_model", model):
            self.make(style={"kind": "builtin", "pack_id": "glossy-3d"})
            planned = self.plan()
        self.assertEqual((planned["status"], len(self.asked)), ("proposed", 4), "a styled plan is mended twice before plain words take its place")
        self.assertIn("a design for nobody", self.asked[1])
        self.assertIn("Words and pictures only", planned["warnings"][0], "said first, before the film is made")
        self.assertIn("Plan again", planned["warnings"][0])
        self.assertTrue(any("Studio chat" in w for w in planned["warnings"]))

    def test_auto_is_as_before(self):
        settings.update_settings(host_features={"studio_drafts": True, "studio_storyboard": True, "studio_free_direction": False})
        _, receipt, video = self.make()
        self.assertEqual((video["look"], self.said), (tab_api.video_looks("alice")["default"], []))
        self.assertNotIn("note", receipt)
        self.assertEqual(self.plan()["warnings"], [])

    def test_auto_as_a_person_has_it(self):
        """Nothing set: the film has its own direction, and a model that answers with shots alone still gives the person a plan to use."""
        settings.update_settings(host_features={})
        _, receipt, video = self.make()
        self.assertEqual((video["look"], video["direction"], self.said), ("own", {"way": "own"}, []))
        self.assertNotIn("note", receipt)
        planned = self.plan()
        self.assertEqual((planned["status"], planned["warnings"], len(self.asked)), ("proposed", [], 1))
        self.assertEqual(self.http.post(self.base + "/plans/plan-0001/apply").status_code, 200)
        film = video_store.get(video["id"])
        self.assertEqual(([b["text"] for b in film["beats"]], film["direction"]), (["Meet", "Bye"], {"way": "own"}))

    def test_every_built_in_style_starts_and_reaches_the_chat_and_the_plan(self):
        for pack_id, pack in style_packs.BUILT_IN.items():
            with self.subTest(pack_id):
                self.setUp()
                _, _, video = self.make(style={"kind": "builtin", "pack_id": pack_id})
                self.assertIn(pack["name"], self.said[0])
                planned = self.plan()
                self.assertEqual(planned["status"], "proposed", planned)
                self.assertIn(pack["name"], self.asked[0])
                self.assertEqual(any("Studio chat" in w for w in planned["warnings"]), pack_id != "motion-type")
                preset = style_packs.SCENE_PRESETS.get(pack_id)
                self.assertEqual(video.get("style_preset"), pack_id if preset else None)
                if preset:
                    self.assertEqual((video["look"], video["music"]["mood"]), (preset["look"], preset["mood"]))
                applied = self.http.post(self.base + "/plans/plan-0001/apply")
                self.assertEqual(applied.status_code, 200, applied.text)
                self.assertEqual(video_store.get(video["id"]).get("style_preset"), pack_id if preset else None, "the plan keeps the style")

    def test_a_saved_style_sets_what_it_holds_and_reaches_the_chat_and_the_plan(self):
        meta = style_pack_store.create({"name": "Harbour calm", "look": {"design_look": "nocturne"}, "music": {"mood": "calm", "volume": .3}, "voice": {"voice": "jane", "speed": 1.1},
                                        "captions": {"on": False}, "scenes": {"cameras": ["still", "push"], "transitions": ["cut", "wipe"]},
                                        "pacing": {"hook_seconds": 2, "shot_seconds": [2, 6], "words_per_second": 2.4}})
        meta["versions"][0]["status"] = "approved"                       # as decide() leaves it
        write_json_atomic(str(style_pack_store.folder(meta["id"]) / "meta.json"), meta)
        saved, _, video = self.make(style={"kind": "saved", "pack_id": meta["id"], "version": 1})
        self.assertEqual((video["look"], video["music"], video["narration"]["voice"], video["narration"]["speed"], video["narration"]["captions"]), ("nocturne", {"mood": "calm", "volume": .3}, "jane", 1.1, False))
        self.assertEqual(video["style_pack"], {"id": meta["id"], "version": 1})
        self.assertNotIn("cast", video, "its sample's cast stays with the style")
        self.plan()
        for heard in (self.said[0], self.asked[0]):
            for words in ("Harbour calm", "still, push", "cut, wipe", "2 to 6 seconds"):
                self.assertIn(words, heard)

    def test_an_unknown_built_in_style_is_refused_before_anything_is_made(self):
        before = len(video_store.list_videos()) if hasattr(video_store, "list_videos") else None
        self.assertIn("not available", self.make(422, style={"kind": "builtin", "pack_id": "nope"})["detail"]["message"])
        if before is not None:
            self.assertEqual(len(video_store.list_videos()), before)

    def test_a_reference_sets_what_was_taken(self):
        _, _, video = self.make(style={"kind": "reference", "report_id": REPORT["id"]})
        self.assertEqual((video["look"], video["music"]), ("fintech-mint", {"mood": "energetic", "volume": .6}))
        self.assertEqual((video["narration"]["captions"], "speed" in video["narration"]), (False, True))
        self.plan()
        for words in ("#22d3ee", "1.2 to 3.1 seconds", "still, push, pan", "cut, whip", "No captions"):
            self.assertIn(words, self.asked[0])

    def test_what_to_take_is_kept_and_used(self):
        take = {k: k == "sound" for k in ALL}
        saved, _, video = self.make(references=[{"kind": "file", "id": "a1b2c3d4e5f6", "filename": "clip.mp4", "report_id": REPORT["id"], "take": take}])
        self.assertEqual(saved["references"][0]["take"], take)
        self.assertEqual(self.http.get(self.base).json()["references"][0]["take"], take)
        self.assertEqual((video["look"], video["music"]["mood"]), (tab_api.video_looks("alice")["default"], "energetic"))
        self.assertNotIn("#22d3ee", self.said[0])
        self.assertIn("left out on purpose", self.said[0])

    def test_take_on_the_style_itself_as_the_phone_sends_it(self):
        _, _, video = self.make(style={"kind": "reference", "report_id": REPORT["id"], "take": {k: k == "colour" for k in ALL}})
        self.assertEqual(video["look"], "fintech-mint")
        self.assertNotIn("Music", self.said[0])

    def test_a_built_in_style_wins_over_a_reference(self):
        _, _, video = self.make(style={"kind": "builtin", "pack_id": style_packs.CRAYON},
                                references=[{"kind": "file", "id": "a1b2c3d4e5f6", "filename": "clip.mp4", "report_id": REPORT["id"]}])
        self.assertEqual((video["look"], video["music"]["mood"]), ("nordic", "calm"))

    def test_a_reading_that_is_gone_is_said_and_does_not_stop_the_video(self):
        _, receipt, _ = self.make(references=[{"kind": "file", "id": "a1b2c3d4e5f6", "filename": "clip.mp4", "report_id": "0" * 12}])
        self.assertIn("could not be used", receipt["note"])
        self.setUp()
        self.assertIn("no longer here", self.make(422, style={"kind": "reference", "report_id": "0" * 12})["detail"]["message"])

    def test_bad_values_are_refused(self):
        for bad in ({"style": {"kind": "reference", "take": {"colour": "yes"}}}, {"style": {"kind": "reference", "take": ["colour"]}},
                    {"references": [{"kind": "file", "id": "a1b2c3d4e5f6", "report_id": "../x"}]}):
            self.assertEqual(self.http.put(self.base, json={"expected_revision": 0, "idea": "x", **bad}).status_code, 422, bad)

    def test_nearest_look(self):
        looks = [{"id": "dark", "bg": "#0b0d10", "accent": "#00ffcc"}, {"id": "light", "bg": "#fff", "accent": "#c00"}, {"id": "odd", "bg": "rgba(0,0,0,.5)", "accent": None}]
        self.assertEqual(studio_style_start.nearest_look([{"hex": "#111", "share": .7}, {"hex": "#0fc", "share": .1}], looks), "dark")
        self.assertEqual(studio_style_start.nearest_look([{"hex": "#fafafa", "share": .7}, {"hex": "#b11", "share": .1}], looks), "light")
        self.assertIsNone(studio_style_start.nearest_look([], looks))


if __name__ == "__main__":
    unittest.main()
