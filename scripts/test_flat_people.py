"""Flat people (Flat People Characters build spec, units 1 to 6): the `flat` character form (people and robots, outfit,
build, the derived palette, outline 0 only for flat), its starters, the sheet-match measurement on a flat figure, the
flat-2d pack rules (cast 2d or flat; outline 0 only with a whole flat cast), the brief mapping to a flat cast with its
honest list of what no kit can draw, and the general style tools any chat can use (they propose drafts; nothing
approves). The JavaScript geometry is compared with core/character_checks.flat_body through Node.

Two real accounts on a throwaway data folder, through the services, the tools and the real routes.
"""
import asyncio
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.tab_test_support import TemporaryDirectory

_DATA = TemporaryDirectory(prefix="kairos-flat-people-", dir=tempfile.gettempdir())
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(_DATA.name) / "vault")
os.environ["AUTH_ENABLED"] = "true"
(Path(_DATA.name) / "vault").mkdir(parents=True, exist_ok=True)

from fastapi.testclient import TestClient  # noqa: E402
from PIL import Image, ImageDraw  # noqa: E402

import app as kairos  # noqa: E402
from core import (accounts, bot_policy, character_checks, character_sheet, character_store as cs, style_pack_brief,  # noqa: E402
                  style_pack_store as store, tool_registry, video_store)
from core.auth import auth_manager  # noqa: E402
from core.tool_registry import ToolContext  # noqa: E402
from core.turn_taint import TurnTaint  # noqa: E402
import atexit  # noqa: E402


def _let_go():
    import logging
    from core import bot_rooms_store
    from services.content_studio import close_all
    close_all()
    bot_rooms_store.close()
    for logger in [logging.getLogger()] + [logging.getLogger(n) for n in logging.root.manager.loggerDict]:
        for handler in list(getattr(logger, "handlers", [])):
            if isinstance(handler, logging.FileHandler):
                handler.close()
                logger.removeHandler(handler)


atexit.register(_let_go)
NODE = shutil.which("node")


def run(coro):
    return asyncio.run(coro)


class Accounts(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        auth_manager._users = {"users": {}}
        auth_manager._sessions = {}
        auth_manager.create_user("david", "first-password-1", is_admin=True)
        auth_manager.create_user("bea", "second-password-2")
        cls.david, cls.bea = auth_manager.account_id("david"), auth_manager.account_id("bea")
        cls.clients = {}
        for name, password in (("david", "first-password-1"), ("bea", "second-password-2")):
            client = TestClient(kairos.app)
            r = client.post("/api/auth/login", json={"username": name, "password": password})
            assert r.status_code == 200, r.text
            cls.clients[name] = client

    def setUp(self):
        self._scope = accounts.as_account(self.david)
        self._scope.__enter__()

    def tearDown(self):
        self._scope.__exit__(None, None, None)


class FlatSpec(unittest.TestCase):
    def test_starters_are_two_people_and_a_robot_of_our_own(self):
        specs = {f: cs.starter_flat(f) for f in cs.FAMILIES}
        self.assertEqual(sorted(s["kind"] for s in specs.values()), ["person", "person", "robot"])
        self.assertEqual({s["name"] for s in specs.values()}, {"Mara", "Theo", "Rivet"})
        for spec in specs.values():
            self.assertEqual((spec["form"], spec["outline"], spec["accessory"]), ("flat", 0, "none"))
            self.assertEqual(cs.form_of(spec), "flat")
            self.assertEqual(spec["proportions"], cs.FLAT_PROPORTIONS[spec["kind"]][spec["build"]])
            self.assertEqual(cs.validate(spec), spec, "a starter is already a clean spec")
        names = {s["name"] for s in list(cs.STARTERS.values()) + list(cs.STARTERS_BLOCK.values())}
        self.assertFalse(names & {"Mara", "Theo", "Rivet"}, "names apart from the other forms' starters")
        self.assertEqual(cs.starter_for("flat", "square")["kind"], "robot")

    def test_the_palette_is_derived_from_the_outfit(self):
        mara = cs.starter_flat("round", outfit={"top": "#123456", "pants": "#654321"})
        o = mara["outfit"]
        self.assertEqual({k: mara["palette"][k] for k in ("body", "body_shade", "head", "limb", "eye", "outline", "accent")},
                         {"body": "#123456", "body_shade": o["detail"], "head": o["skin"], "limb": "#654321", "eye": o["eyes"],
                          "outline": o["hair"], "accent": o["shoes"]})
        self.assertEqual(mara["palette"]["cheek"], cs.mix(o["skin"], "#e8505b", .35))
        rivet = cs.starter_flat("square")
        r = rivet["outfit"]
        self.assertEqual((rivet["palette"]["body"], rivet["palette"]["head"], rivet["palette"]["eye"], rivet["palette"]["mouth"]),
                         (r["shell"], r["screen"], r["glow"], r["glow"]))
        self.assertEqual(rivet["palette"]["outline"], cs.shade(r["shell"], .45))
        # A palette given by hand never wins over the outfit.
        self.assertEqual(cs.merged(mara, {"palette": {"body": "#ffffff"}})["palette"]["body"], "#123456")
        self.assertEqual(cs.shade("#ff8000"), "#cc6600")

    def test_validation_names_the_field(self):
        mara = cs.starter_flat("round")
        for bad, path in [({"kind": "alien"}, "kind"), ({"build": "tall"}, "build"), ({"outfit": {"top": "orange"}}, "outfit.top"),
                          ({"outfit": {"hair_style": "mohawk"}}, "outfit.hair_style"), ({"outfit": {"shell": "#ffffff"}}, "outfit.shell"),
                          ({"accessory": "leaf"}, "accessory"), ({"colour": "#ffffff"}, "colour"), ({"outline": 2}, "outline"),
                          ({"outline": 20}, "outline")]:
            with self.subTest(path=path), self.assertRaisesRegex(ValueError, "^" + re.escape(path)):
                cs.merged(mara, bad)
        self.assertEqual(cs.merged(mara, {"outline": 6})["outline"], 6)
        robot = cs.starter_flat("round", kind="robot")
        self.assertEqual((robot["family"], robot["kind"], set(robot["outfit"])), ("round", "robot", set(cs.ROBOT_COLOURS)))
        with self.assertRaisesRegex(ValueError, "^kind"):
            cs.starter("round", kind="person")

    def test_outline_zero_is_for_flat_only(self):
        for form in ("2d", "3d", "voxel"):
            with self.subTest(form=form), self.assertRaisesRegex(ValueError, "^outline"):
                cs.starter_for(form, "round", outline=0)
        self.assertEqual(cs.starter_flat("round")["outline"], 0)


def flat_figure(spec, height=500, size=(1200, 800), feet=(600, 760), background="#fff1df"):
    """A synthetic flat figure as flatpeople.js lays it out: torso in its top colours, legs, head; no outline."""
    im = Image.new("RGB", size, background)
    d = ImageDraw.Draw(im)
    pal = spec["palette"]
    centre, body_h = character_checks.flat_body(spec, height)
    cx, cy = feet[0], feet[1] + centre
    bw = spec["proportions"]["body_width"] * height
    d.rectangle((cx - bw * .3, cy, cx - bw * .1, feet[1]), fill=pal["limb"])
    d.rectangle((cx + bw * .1, cy, cx + bw * .3, feet[1]), fill=pal["limb"])
    d.rounded_rectangle((cx - bw / 2, cy - body_h / 2, cx + bw / 2, cy + body_h / 2), 20, fill=pal["body"])
    d.rectangle((cx - bw * .2, cy, cx + bw * .2, cy + body_h * .3), fill=cs.shade(pal["body"]))
    head = spec["proportions"]["head"] * height
    d.ellipse((cx - head * .4, feet[1] - height, cx + head * .4, feet[1] - height + head), fill=pal["head"])
    out = io.BytesIO()
    im.save(out, "PNG")
    box = {"kind": "character", "beat": "talk", "character": "c1", "shot": "medium", "view": "front", "x": cx - bw, "y": feet[1] - height * 1.05,
           "w": bw * 2, "h": height * 1.1, "height": height, "body": {"cx": cx, "cy": cy, "w": bw, "h": body_h}, "short": size[1] * 1.35}
    return out.getvalue(), box


class FlatChecks(unittest.TestCase):
    def test_a_flat_figure_passes_without_an_outline_and_drift_is_named(self):
        spec = cs.starter_flat("round")
        frame, box = flat_figure(spec)
        cast = {"c1": {"spec": spec, "name": "Mara", "metrics": {"body_ratio": round(character_checks.flat_body(spec, 1)[1] / 2, 3)}}}
        self.assertEqual(character_checks.frame_notes(frame, [box], cast), [], "no outline is expected, so none is missed")
        wrong = {"c1": {**cast["c1"], "spec": cs.merged(spec, {"outfit": {"top": "#00ff00", "detail": "#00dd00"}})}}
        self.assertTrue(any("body colour is off" in n for n in character_checks.frame_notes(frame, [box], wrong)))
        short, _ = flat_figure(spec, height=380)
        self.assertTrue(any("body size is off" in n for n in character_checks.frame_notes(short, [box], cast)))

    def test_the_sheet_metrics_measure_a_flat_front_view(self):
        spec = cs.starter_flat("triangle")
        layout = character_sheet.LAYOUT
        cell = next(c for c in layout["views"] if c["view"] == "front")
        im = Image.new("RGB", (layout["w"], layout["h"]), layout["background"])
        frame, _ = flat_figure(spec, height=cell["height"], size=(cell["w"], cell["h"]), feet=(cell["w"] // 2, cell["feet"] - cell["y"]),
                               background=layout["background"])
        im.paste(Image.open(io.BytesIO(frame)), (cell["x"], cell["y"]))
        out = io.BytesIO()
        im.save(out, "PNG")
        metrics = character_checks.sheet_metrics(out.getvalue(), spec, layout)
        self.assertTrue(metrics["ok"], metrics["problems"])
        self.assertEqual(metrics["outline_ratio"], 0)
        self.assertIs(character_sheet.layout_for(spec), layout, "a flat sheet is the 2D sheet, drawn through rig.js")

    @unittest.skipUnless(NODE, "node is not installed")
    def test_the_javascript_geometry_matches_the_checks(self):
        specs = [cs.starter_flat(f) for f in cs.FAMILIES] + [cs.starter_flat("round", build=b) for b in cs.FLAT_BUILDS]
        code = ("import { flatGeometry } from './static/motion/flatpeople.js';"
                f"const specs = {json.dumps(specs)};"
                "console.log(JSON.stringify(specs.map(s => { const g = flatGeometry(s, 1000); return [g.bodyCY, g.bodyH]; })));")
        out = subprocess.run([NODE, "--input-type=module", "-e", code], capture_output=True, text=True, check=True, cwd=ROOT).stdout
        for spec, (cy, h) in zip(specs, json.loads(out)):
            centre, body_h = character_checks.flat_body(spec, 1000)
            self.assertAlmostEqual(cy, centre, 6)
            self.assertAlmostEqual(h, body_h, 6)


class RenderWorker(unittest.TestCase):
    @unittest.skipUnless(NODE, "node is not installed")
    def test_the_render_worker_loads_every_module_the_sheet_and_player_import(self):
        # The desktop app's render worker (electron/designRender.js) allows only listed /static/motion modules: rig.js now
        # imports flatpeople.js, so a sheet or video without it in the list would fail to draw.
        motion = ROOT / "static" / "motion"

        def imports(entry):
            seen, todo = set(), [entry]
            while todo:
                name = todo.pop()
                if name in seen:
                    continue
                seen.add(name)
                text = (motion / name).read_text(encoding="utf-8")
                todo += re.findall(r"""(?:from|import\()\s*['"]\./([a-z0-9]+\.js)['"]""", text)
            return seen
        sheet, player = sorted(imports("sheet.js")), sorted(imports("engine.js"))
        self.assertIn("flatpeople.js", sheet)
        self.assertIn("flatpeople.js", player)
        code = r"""
const fs = require('fs'), vm = require('vm');
const sandbox = { require: () => ({}), module: { exports: {} }, URL };
vm.runInNewContext(fs.readFileSync('electron/designRender.js', 'utf8'), sandbox);
const { allowedRequest } = sandbox.module.exports, origin = 'http://localhost:9999', id = '012345abcdef';
const [sheet, player] = JSON.parse(process.argv[1]);
const blocked = [...sheet.filter(n => !allowedRequest(`${origin}/static/motion/${n}`, origin, '', '', '/x', '', id)),
  ...player.filter(n => !allowedRequest(`${origin}/static/motion/${n}`, origin, '', id, '/x', 'sport'))];
console.log(JSON.stringify(blocked));"""
        out = subprocess.run([NODE, "-e", code, json.dumps([sheet, player])], capture_output=True, text=True, check=True, cwd=ROOT).stdout
        self.assertEqual(json.loads(out), [], "every module the sheet and the player import is allowed in the render worker")
        from core import video_longform
        self.assertIn("flatpeople.js", video_longform.ENGINE_FILES, "a change to the flat drawing renders long videos' parts again")


class FlatPacks(Accounts):
    def flat_cast(self):
        return [store._character_for(cs.starter_flat(f), "test") for f in ("round", "square")]

    def test_a_flat_2d_pack_casts_2d_or_flat_and_outline_zero_needs_a_flat_cast(self):
        base = {"name": "Flat folk", "base": "flat-2d", "look": {"outline": 0}}
        data = store.validate({**base, "characters": self.flat_cast()})
        self.assertEqual(store.check_characters(data), [])
        mascot = store._character_for(cs.starter("round"), "test")
        mixed = store.validate({**base, "characters": self.flat_cast() + [mascot]})
        self.assertTrue(any("no outlines" in p for p in store.check_characters(mixed)))
        with self.assertRaisesRegex(ValueError, "characters:"):
            store.create(mixed)
        outlined = store.validate({**base, "look": {"outline": 6}, "characters": self.flat_cast() + [mascot]})
        self.assertEqual(store.check_characters(outlined), [], "with an outline, a flat-2d pack casts mascots and flat people together")
        for name, extra in (("glossy", {"renderer": "threejs", "base": "glossy-3d"}), ("type", {"base": "motion-type"})):
            with self.subTest(name), self.assertRaisesRegex(ValueError, "^look.outline"):
                store.validate({"name": name, "look": {"outline": 0}, **extra})
        glossy = store.validate({"name": "Glossy", "renderer": "threejs", "base": "glossy-3d", "characters": self.flat_cast()[:1]})
        self.assertTrue(any("flat people character" in p for p in store.check_characters(glossy)))
        # No cast and no outlines: the default cast is Kairos's flat people.
        cast = store.default_cast(store.validate(base), by="test")["characters"]
        self.assertEqual(sorted(cs.spec(e["character"], e["version"])["form"] for e in cast), ["flat", "flat", "flat"])

    def test_a_flat_person_plays_scene_beats_only(self):
        mara = cs.create(cs.starter_flat("round", name="Scene Mara"))
        cast = [{"character": mara["id"], "version": 1}]
        project = video_store.create("Flat talk", look="nordic", owner="david", cast=cast, beats=[
            {"id": "a", "kind": "scene", "say": "Hello.", "scene": {"setting": "room", "cast": [{"character": mara["id"], "speaking": True}]}},
            {"id": "end", "kind": "end", "bars": 1, "text": "Bye"}])
        self.assertEqual(project["cast"], cast)
        with self.assertRaisesRegex(ValueError, "stage beat casts 3D"):
            video_store.create("Wrong", look="nordic", owner="david", cast=cast, beats=[{"id": "a", "kind": "stage", "bars": 1, "stage": {"cast": [{"character": mara["id"]}]}}])


BRIEF = ("Infographic explainers with flat vector people, no outlines: a young woman in a hoodie and a friendly robot with a "
         "dark visor. A cosy living room with a sofa and framed pictures, and AI-generated backgrounds.")


def reply(**extra):
    return json.dumps({"name": "Flat infographic", "base": "flat-2d", "summary": "Flat vector people explain things.",
                       "look": {"outline": 0, "palette": "paper", "lighting": "flat"},
                       "cast": [{"name": "Ivy", "kind": "person", "build": "slim",
                                 "outfit": {"skin": "#e8b996", "hair": "#3b2416", "hair_style": "bun", "top": "#f06292",
                                            "top_style": "hoodie", "detail": "#fce4ec", "pants": "#37474f", "shoes": "#ffffff",
                                            "shoe_style": "sneakers", "eyes": "#1d1d1d"}},
                                {"name": "Bleep", "kind": "robot", "outfit": {"shell": "#ffffff", "belly": "#ffb74d", "screen": "#263238",
                                                                              "glow": "#80deea", "joints": "#78909c", "feet": "#5c6bc0"}}],
                       "cannot_match": ["A furnished living room with a sofa and framed pictures."], **extra})


class FlatBriefs(Accounts):
    def test_flat_vector_people_with_no_outlines_become_a_flat_cast_with_outline_zero(self):
        drafted = run(style_pack_brief.draft_full(BRIEF, ask=AsyncMock(return_value=reply())))
        self.assertEqual(drafted["pack"]["look"]["outline"], 0)
        self.assertEqual([(s["name"], s["kind"], s["form"]) for s in drafted["cast"]], [("Ivy", "person", "flat"), ("Bleep", "robot", "flat")])
        self.assertEqual([s["family"] for s in drafted["cast"]], ["round", "square"], "each design takes a free family slot")
        limits = drafted["cannot_match"]
        self.assertEqual(limits[0], "A furnished living room with a sofa and framed pictures.", "the model's own list comes first")
        self.assertTrue(any("AI-generated" in t for t in limits), "the fixed phrases catch AI-generated images")
        self.assertTrue(any("Furnished interiors" in t for t in limits))
        data = style_pack_brief.make_cast(drafted["pack"], drafted["cast"], by="test")
        self.assertEqual(store.check_characters(data), [])
        self.assertEqual(run(style_pack_brief.draft(BRIEF, ask=AsyncMock(return_value=reply())))["look"]["outline"], 0)
        with self.assertRaisesRegex(ValueError, r"cast\[0\]\.outfit\.top"):
            bad = json.loads(reply())
            bad["cast"][0]["outfit"]["top"] = "pink"
            run(style_pack_brief.draft_full(BRIEF, ask=AsyncMock(return_value=json.dumps(bad))))
        self.assertIn("Flat people", style_pack_brief.SYSTEM)
        self.assertIn("cannot_match", style_pack_brief.SYSTEM)

    def test_limits_are_plain_and_bounded(self):
        self.assertEqual(style_pack_brief.limits("Calm ocean explainers.", []), [])
        found = style_pack_brief.limits("Photo-realistic people", ["x\x00y" * 200] + [f"thing {n}" for n in range(20)])
        self.assertLessEqual(len(found), 10)
        self.assertNotIn("\x00", found[0])
        self.assertLessEqual(len(found[0]), 200)

    def test_the_brief_route_makes_the_cast_and_says_what_it_cannot_match(self):
        with patch.object(style_pack_brief, "ask_model", AsyncMock(return_value=reply())):
            r = self.clients["david"].post("/api/style-packs", json={"source": "brief", "brief": BRIEF})
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertTrue(body["cannot_match"])
        self.assertEqual(body["origin"]["cannot_match"], body["cannot_match"])
        with accounts.as_account(self.david):
            spec = store.spec(body["id"], 1)
            names = sorted(cs.get(e["character"])["name"] for e in spec["characters"])
        self.assertIn("Ivy", names)
        self.assertIn("Bleep", names)
        self.assertEqual(spec["look"]["outline"], 0)
        listed = self.clients["david"].get("/api/style-packs").json()
        self.assertTrue(any(p["id"] == body["id"] and p["origin"]["cannot_match"] for p in listed["packs"]))


class GeneralStyleTools(Accounts):
    def call(self, name, args, agent_id=None):
        ctx = ToolContext(session_id="flat-" + self._testMethodName, agent_id=agent_id, turn_taint=TurnTaint())
        return run(tool_registry._REGISTRY[name].handler(args, ctx))

    def test_the_tools_are_general_and_follow_character_makes_policy(self):
        for name, effect in (("style_list", "read"), ("style_propose", "write"), ("style_sample", "write")):
            spec = tool_registry._REGISTRY[name]
            self.assertEqual((spec.effect, spec.agent_only, spec.admin_only, spec.surfaces), (effect, False, False, tool_registry.ALL), name)
            self.assertEqual(bot_policy.classify(name, {}).kind, bot_policy.classify("character_make" if effect == "write" else "character_list", {}).kind)
            self.assertNotIn(name, bot_policy.CONTENT_STUDIO_INTERNAL_TOOLS, "a general write still asks like character_make")
        self.assertIn("content_studio_style_pack_sample", bot_policy.CONTENT_STUDIO_ASKS, "the team's sample still asks")
        self.assertFalse([n for n in tool_registry._REGISTRY if re.search(r"(style|character).*approve|approve.*(style|character)", n)],
                         "no tool approves a style or a character")
        for name in ("style_propose", "content_studio_propose_style_pack"):
            text = tool_registry._REGISTRY[name].description
            self.assertIn("cannot_match", text)
            self.assertIn("tell the person", text)

    def test_any_chat_proposes_a_flat_style_and_nobody_can_approve_it(self):
        design = json.loads(reply())
        out = self.call("style_propose", {"brief": BRIEF, "name": "Chat infographic", "base": "flat-2d", "look": {"outline": 0},
                                          "cast": design["cast"], "cannot_match": design["cannot_match"]})
        self.assertIn("Version 1 is a draft", out)
        self.assertIn("tell the person plainly", out)
        self.assertIn("furnished living room", out)
        meta = next(m for m in store.list_all() if m["name"] == "Chat infographic")
        self.assertEqual(meta["versions"][0]["status"], "draft")
        spec = store.spec(meta["id"], 1)
        forms = [cs.spec(e["character"], e["version"])["form"] for e in spec["characters"]]
        self.assertEqual(forms, ["flat", "flat"])
        # The flat cast is made as draft characters; their sheets wait for the person too.
        self.assertTrue(all(cs.get(e["character"])["versions"][0]["status"] == "draft" for e in spec["characters"]))
        listed = self.call("style_list", {"pack_id": meta["id"]})
        self.assertIn("Chat infographic", listed)
        self.assertIn("furnished living room", listed)
        # A duplicate and a new version are drafts too.
        out = self.call("style_propose", {"duplicate_of": meta["id"], "name": "Chat infographic two", "look": {"lighting": "glow"}})
        self.assertIn("Version 2 is a draft", out)
        out = self.call("style_propose", {"pack_id": meta["id"], "summary": "Softer now.", "note": "softer"})
        self.assertIn("Version 2 is a draft", out)
        self.assertIn("Not run", self.call("style_propose", {"name": "No brief"}))
        # Only the person approves: the approve route needs a signed-in person of this account.
        self.assertEqual(TestClient(kairos.app).post(f"/api/style-packs/{meta['id']}/versions/1/approve").status_code, 401)
        self.assertEqual(self.clients["bea"].post(f"/api/style-packs/{meta['id']}/versions/1/approve").status_code, 404,
                         "another account cannot see it, let alone approve it")
        with accounts.as_account(self.bea):
            self.assertNotIn("Chat infographic", self.call("style_list", {}))

    def test_a_bot_off_the_team_proposes_with_the_general_tool_but_not_the_teams(self):
        from services.agent_service import agent_service
        bot = {"id": "bot-kip", "name": "Kip"}
        with patch.object(agent_service, "get", return_value=bot), \
                patch("core.bot_content_studio_tools.team.role_of", return_value=None):
            team = self.call("content_studio_propose_style_pack", {"brief": "Calm flat people."}, agent_id="bot-kip")
            general = self.call("style_propose", {"brief": "Calm flat people explainers, no outlines.", "name": "Kip calm",
                                                  "base": "flat-2d", "look": {"outline": 0}}, agent_id="bot-kip")
        self.assertIn("Not run: This bot is not on the Content Studio team", team)
        self.assertIn("is a draft", general)
        meta = next(m for m in store.list_all() if m["name"] == "Kip calm")
        forms = sorted(cs.spec(e["character"], e["version"])["form"] for e in store.spec(meta["id"], 1)["characters"])
        self.assertEqual(forms, ["flat", "flat", "flat"], "no outlines and no cast: Kairos's own flat people")

    def test_the_sample_tool_sends_unapproved_sheets_first(self):
        meta = store.create(store.default_cast(store.validate({"name": "Sample flat", "base": "flat-2d", "look": {"outline": 0},
                                                               "director_brief": "Flat people."}), by="test"))
        from core import style_pack_sample
        with patch.object(style_pack_sample.character_sheet, "submit", AsyncMock()) as sheets:
            out = self.call("style_sample", {"pack_id": meta["id"], "version": 1})
        self.assertEqual(sheets.await_count, 3)
        self.assertIn("waits for the person to approve the character sheets", str(out.text if hasattr(out, "text") else out))
        self.assertEqual(store.get(meta["id"])["versions"][0]["status"], "draft")


    def test_a_team_cannot_make_style_sample_internal(self):
        # Review finding (2026-11-14): style_sample renders the same sample as content_studio_style_pack_sample,
        # which always asks; a team template must not be able to make the any-chat alias skip that.
        from core import bot_policy
        self.assertIsNotNone(bot_policy.internal_tool_problem("style_sample"))
        self.assertIsNotNone(bot_policy.internal_tool_problem("content_studio_style_pack_sample"))


class CharacterRoutes(Accounts):
    def test_studio_makes_a_flat_character_and_changes_its_outfit(self):
        client = self.clients["david"]
        r = client.post("/api/characters", json={"form": "flat", "family": "square", "name": "Route Rivet"})
        self.assertEqual(r.status_code, 200, r.text)
        cid = r.json()["id"]
        r = client.post(f"/api/characters/{cid}/versions", json={"changes": {"outfit": {"glow": "#ff66aa"}}, "note": "pink eyes"})
        self.assertEqual(r.status_code, 200, r.text)
        spec = client.get(f"/api/characters/{cid}").json()["spec"]
        self.assertEqual((spec["form"], spec["kind"], spec["palette"]["eye"]), ("flat", "robot", "#ff66aa"))
        self.assertEqual(client.post("/api/characters", json={"form": "paper", "family": "round"}).status_code, 422)
        self.assertIn("starters_flat", client.get("/api/characters").json())

    def test_character_make_designs_a_flat_person(self):
        ctx = ToolContext(session_id="flat-make", agent_id=None, turn_taint=TurnTaint())
        made = run(tool_registry._REGISTRY["character_make"].handler(
            {"family": "triangle", "form": "flat", "name": "Tool Theo", "changes": {"outfit": {"top_style": "tee"}}}, ctx))
        self.assertIn("flat people, for scene beats", made)
        listing = run(tool_registry._REGISTRY["character_list"].handler({}, ctx))
        self.assertIn("Rivet, a robot", listing)


if __name__ == "__main__":
    unittest.main()
