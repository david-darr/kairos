"""Role figures (David, 2026-12-08): the `role` character form that replaced flat people in every video. Its roles and
choices (the same in core/character_store.py and static/motion/rolefigures.js, checked through Node), its starters,
validation that names the field, the derived palette and proportions, outline 0 or 4 to 24; flat people retired (no new
one is made, a library flat person is refused at render with how to convert it, a video's own flat design is drawn as its
role figure, the one-click conversion keeps colours, hair, build and voice); the packs (2.5D World casts role figures,
Flat 2D casts 2d or role, outline 0 only with a role cast), briefs designing role casts (an old flat design is made as
its role figure), the general style tools any chat can use (they propose drafts; nothing approves), Studio's routes,
and the render worker allowing every module the sheet and the player import.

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

_DATA = TemporaryDirectory(prefix="kairos-role-figures-", dir=tempfile.gettempdir())
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(_DATA.name) / "vault")
os.environ["AUTH_ENABLED"] = "true"
(Path(_DATA.name) / "vault").mkdir(parents=True, exist_ok=True)

from fastapi.testclient import TestClient  # noqa: E402
from PIL import Image, ImageDraw  # noqa: E402

import app as kairos  # noqa: E402
from core import (accounts, bot_policy, character_checks, character_sheet, character_store as cs, style_pack_brief,  # noqa: E402
                  style_pack_store as store, tool_registry, video_render, video_store)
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


def node(code):
    """The JSON a Node module script prints (static/motion modules imported from the repo root)."""
    out = subprocess.run([NODE, "--input-type=module", "-e", code], capture_output=True, text=True, check=True, cwd=ROOT).stdout
    return json.loads(out)


def legacy_flat(name, family="round", approved=False):
    """A flat person saved before flat people were retired (create refuses a new one): its version file written as it
    was, approved on its sheet when `approved`."""
    meta = cs.create(cs.starter_role(family, name=name), by="test")
    folder = cs._folder(meta["id"])
    (folder / "v1.json").write_text(json.dumps(cs.validate(cs.starter_flat(family, name=name))), encoding="utf-8")
    if approved:
        meta = cs.get(meta["id"])
        meta["versions"][0].update(status="approved", sheet=True)
        (folder / "meta.json").write_text(json.dumps(meta), encoding="utf-8")
    return meta["id"]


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


class RoleSpec(unittest.TestCase):
    def test_about_twenty_roles_a_dozen_props_and_a_robot(self):
        self.assertGreaterEqual(len(cs.ROLES), 20)
        self.assertGreaterEqual(len(cs.ROLE_PROPS) - 1, 12)
        self.assertIn("robot", cs.ROLES)
        for name in cs.ROLES:
            with self.subTest(role=name):
                spec = cs.starter_role("square" if name != "robot" else "round", role=name)
                self.assertEqual((spec["form"], spec["role"], spec["build"]), ("role", name, cs.ROLE_PRESETS[name]["build"]))
                self.assertEqual(spec["outfit"], cs.role_outfit(name), "a new role starts from that role's own outfit")
                self.assertEqual(spec["proportions"], cs.role_proportions(spec["build"], name))
                self.assertEqual(spec["palette"], cs.role_palette(spec["outfit"]))
                self.assertEqual(cs.validate(spec), spec, "a role figure is already a clean spec")
        # Every role is its own: no two share costume, headwear and prop.
        looks = {(p["costume"], p["headwear"], p["prop"]) for p in cs.ROLE_PRESETS.values()}
        self.assertEqual(len(looks), len(cs.ROLES))

    def test_starters_are_a_farmer_a_merchant_and_a_robot(self):
        specs = {f: cs.starter_role(f) for f in cs.FAMILIES}
        self.assertEqual({f: (s["name"], s["role"]) for f, s in specs.items()},
                         {"round": ("Mara", "farmer"), "triangle": ("Theo", "merchant"), "square": ("Rivet", "robot")})
        for spec in specs.values():
            self.assertEqual((spec["form"], spec["outline"], spec["accessory"]), ("role", 12, "none"))
            self.assertEqual(cs.form_of(spec), "role")
            self.assertEqual(cs.validate(spec), spec)
        self.assertEqual(cs.starter_for("role", "square")["role"], "robot")
        # A request for a flat person gets the role figure; a flat person's own changes are made as its role figure.
        self.assertEqual(cs.starter_for("flat", "round")["form"], "role")
        made = cs.starter_for("flat", "round", outfit={"top_style": "jacket", "top": "#123456"})
        self.assertEqual((made["form"], made["outfit"]["costume"], made["outfit"]["top"]), ("role", "suit", "#123456"))

    def test_the_palette_and_proportions_are_derived(self):
        mara = cs.starter_role("round", outfit={"top": "#123456", "pants": "#654321"})
        o = mara["outfit"]
        self.assertEqual({k: mara["palette"][k] for k in ("body", "body_shade", "head", "limb", "eye", "outline", "accent")},
                         {"body": "#123456", "body_shade": o["detail"], "head": o["skin"], "limb": "#654321", "eye": o["eyes"],
                          "outline": cs.INK, "accent": o["shoes"]})
        self.assertEqual(cs.merged(mara, {"palette": {"body": "#ffffff"}})["palette"]["body"], "#123456", "the outfit wins")
        self.assertEqual(cs.merged(mara, {"proportions": {"head": .5}})["proportions"], mara["proportions"], "proportions follow the build")
        self.assertGreater(cs.merged(mara, {"build": "round"})["proportions"]["body_width"], mara["proportions"]["body_width"])
        child = cs.starter_role("round", role="child")
        self.assertGreater(child["proportions"]["head"], mara["proportions"]["head"])
        # A new role takes that role's outfit, with the change's own fields on top.
        guard = cs.merged(mara, {"role": "guard", "outfit": {"top": "#abcdef"}})
        self.assertEqual((guard["outfit"]["costume"], guard["outfit"]["headwear"], guard["outfit"]["top"]), ("armour", "helmet", "#abcdef"))

    def test_validation_names_the_field(self):
        mara = cs.starter_role("round")
        for bad, path in [({"role": "pirate"}, "role"), ({"build": "tall"}, "build"), ({"outfit": {"top": "orange"}}, "outfit.top"),
                          ({"outfit": {"costume": "cape"}}, "outfit.costume"), ({"outfit": {"prop": "laser"}}, "outfit.prop"),
                          ({"outfit": {"headwear": "tiara"}}, "outfit.headwear"), ({"outfit": {"shell": "#ffffff"}}, "outfit.shell"),
                          ({"accessory": "leaf"}, "accessory"), ({"kind": "person"}, "kind"), ({"outline": 2}, "outline"),
                          ({"outline": 30}, "outline")]:
            with self.subTest(path=path), self.assertRaisesRegex(ValueError, "^" + re.escape(path)):
                cs.merged(mara, bad)
        self.assertEqual(cs.merged(mara, {"outline": 0})["outline"], 0, "a role figure may have no outline")
        self.assertEqual(cs.merged(mara, {"outline": 24})["outline"], 24)
        with self.assertRaisesRegex(ValueError, "^role"):
            cs.starter("round", role="farmer")
        for form in ("2d", "3d", "voxel"):
            with self.subTest(form=form), self.assertRaisesRegex(ValueError, "^outline"):
                cs.starter_for(form, "round", outline=0)

    @unittest.skipUnless(NODE, "node is not installed")
    def test_the_javascript_kit_matches_the_store(self):
        got = node("import * as F from './static/motion/rolefigures.js';"
                   "const builds = F.BUILDS, names = F.ROLE_NAMES;"
                   "console.log(JSON.stringify({ roles: F.ROLES, lists: [F.COSTUMES, F.HEADWEAR, F.HAIR_STYLES, F.FACIAL_HAIR, F.GLASSES, F.PROPS, F.BUILDS, F.OUTFIT_COLOURS],"
                   " props: Object.fromEntries(names.flatMap(n => builds.map(b => [n + ':' + b, F.roleProportions(b, n)]))),"
                   " palettes: Object.fromEntries(names.map(n => [n, F.rolePalette(F.roleSpec(n).outfit)])) }));")
        self.assertEqual(got["roles"], {k: {**{s: v[s] for s in ("costume", "headwear", "hair_style", "facial_hair", "glasses", "prop", "build")},
                                            "colours": v["colours"]} for k, v in cs.ROLE_PRESETS.items()})
        self.assertEqual(got["lists"], [list(cs.ROLE_COSTUMES), list(cs.ROLE_HEADWEAR), list(cs.ROLE_HAIR), list(cs.ROLE_FACIAL_HAIR),
                                        list(cs.ROLE_GLASSES), list(cs.ROLE_PROPS), list(cs.ROLE_BUILDS), list(cs.ROLE_COLOURS)])
        for key, value in got["props"].items():
            name, build = key.split(":")
            self.assertEqual(value, cs.role_proportions(build, name), key)
        for name, palette in got["palettes"].items():
            self.assertEqual(palette, cs.role_palette(cs.role_outfit(name)), name)


class Retired(Accounts):
    def test_no_new_flat_person_is_made_or_changed(self):
        with self.assertRaisesRegex(ValueError, "^form: flat people are retired"):
            cs.create(cs.starter_flat("round", name="New flat"))
        flat = legacy_flat("Old Flat")
        with self.assertRaisesRegex(ValueError, "Convert it to a role figure"):
            cs.new_version(flat, {"outfit": {"top": "#123456"}})
        self.assertTrue(cs.is_retired(cs.spec(flat, 1)))
        with self.assertRaisesRegex(cs.ApprovalError, "Flat people are retired"):
            run(character_sheet.submit(flat, 1, png=b"\x89PNG not drawn"))

    def test_one_click_makes_a_role_figure_and_keeps_the_flat_version(self):
        flat = legacy_flat("Keep Flat", approved=True)
        old = cs.spec(flat, 1)
        meta = cs.to_role(flat, by="test")
        self.assertEqual([v["status"] for v in meta["versions"]], ["approved", "draft"], "the role figure waits for its own sheet")
        new = cs.spec(flat, 2)
        self.assertEqual((new["form"], new["role"], new["name"], new["build"]), ("role", "citizen", "Keep Flat", old["build"]))
        self.assertEqual((new["outfit"]["skin"], new["outfit"]["hair"], new["outfit"]["top"], new["outfit"]["pants"]),
                         (old["outfit"]["skin"], old["outfit"]["hair"], old["outfit"]["top"], old["outfit"]["pants"]))
        self.assertEqual(cs.spec(flat, 1), old, "the flat version stays as it was")
        with self.assertRaises(cs.ApprovalError):
            cs.to_role(flat)
        robot = cs.spec(cs.to_role(legacy_flat("Old Robot", "square"))["id"], 2)
        self.assertEqual((robot["role"], robot["outfit"]["costume"]), ("robot", "robot"))
        voiced = cs.role_from_flat({**cs.starter_flat("round", name="V"), "voice": {"id": "af_heart", "speed": 1.1}})
        self.assertEqual((voiced["voice"]["id"], voiced["voice"]["speed"]), ("af_heart", 1.1), "the voice carries over")

    @unittest.skipUnless(NODE, "node is not installed")
    def test_the_engine_converts_a_flat_spec_the_same_way(self):
        specs = [cs.starter_flat(f) for f in cs.FAMILIES] + [cs.starter_flat("round", build="broad", outfit={"hair_style": h})
                                                             for h in ("messy", "bald", "afro", "bob")]
        got = node("import { roleFromFlat } from './static/motion/rolefigures.js';"
                   f"console.log(JSON.stringify({json.dumps(specs)}.map(roleFromFlat)));")
        for spec, js in zip(specs, got):
            py = cs.role_from_flat(spec)        # validated: it also lists the sheet's views, mouths, expressions and parts
            self.assertEqual(js, {k: py[k] for k in js}, spec["name"])

    def test_a_video_refuses_a_library_flat_person_and_draws_its_own_flat_design_as_a_role_figure(self):
        flat = legacy_flat("Pinned Flat", approved=True)
        project = {"cast": [{"character": flat, "version": 1}]}
        problems = video_render.cast_problems(project)
        self.assertEqual(problems, [cs.RETIRED_MESSAGE.format(name="Pinned Flat")])
        self.assertIn("Convert Pinned Flat to a role figure", problems[0])
        entry = cs.resolve(project["cast"])[flat]
        self.assertEqual((entry["approved"], entry["retired"], entry["spec"]["form"]), (False, True, "role"))
        # A video's own flat design (made before the retirement) renders, drawn as its role figure.
        own = [{"character": "c0ffee000001", "version": 1, "design": cs.starter_flat("round", name="Own Flat")}]
        self.assertEqual(video_render.cast_problems({"cast": own}), [])
        entry = cs.resolve(own)["c0ffee000001"]
        self.assertEqual((entry["approved"], entry["retired"], entry["spec"]["form"]), (True, True, "role"))
        # A new video's cast design asked as a flat person is made as a role figure.
        made = video_store._new_cast([], [{"character": "farmer", "design": {"name": "Asked Flat", "form": "flat", "family": "round"}}])
        self.assertEqual(made[1][0]["design"]["form"], "role")

    def test_the_routes_mark_retired_characters_and_convert_them(self):
        client = self.clients["david"]
        flat = legacy_flat("Route Flat", approved=True)
        listed = {c["id"]: c for c in client.get("/api/characters").json()["characters"]}
        self.assertEqual((listed[flat]["retired"], listed[flat]["form"], listed[flat]["approved_version"]), (True, "flat", None))
        r = client.post(f"/api/characters/{flat}/to-role")
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual((r.json()["retired"], r.json()["form"], [v["form"] for v in r.json()["versions"]]), (False, "role", ["flat", "role"]))
        self.assertEqual(client.post(f"/api/characters/{flat}/to-role").status_code, 409)
        self.assertEqual(self.clients["bea"].post(f"/api/characters/{flat}/to-role").status_code, 404, "another account cannot see it")


def role_figure(spec, height=500, size=(1200, 800), feet=(600, 760), background="#fff1df"):
    """A synthetic role figure: a costume torso in its top colour, legs in its pants colour, a white head, an ink line."""
    im = Image.new("RGB", size, background)
    d = ImageDraw.Draw(im)
    pal = spec["palette"]
    cx, H = feet[0], height
    bw, head = spec["proportions"]["body_width"] * H, spec["proportions"]["head"] * H
    ink, o = pal["outline"], max(2, int(spec["outline"] * H / 1000))
    top, hip = feet[1] - H + head * .95, feet[1] - spec["proportions"]["limb_length"] * H
    leg = spec["proportions"]["limb_width"] * H * 1.3          # rolefigures.js legs: a little thicker than the arms
    for sx in (-1, 1):
        d.rectangle((cx + sx * bw * .22 - leg / 2, hip, cx + sx * bw * .22 + leg / 2, feet[1]), fill=pal["limb"], outline=ink, width=o)
    d.rounded_rectangle((cx - bw / 2, top, cx + bw / 2, hip + 10), 24, fill=pal["body"], outline=ink, width=o)
    d.rectangle((cx - bw * .12, top + 10, cx + bw * .12, hip), fill=pal["body_shade"])
    d.ellipse((cx - head / 2, feet[1] - H, cx + head / 2, feet[1] - H + head), fill=pal["head"], outline=ink, width=o)
    out = io.BytesIO()
    im.save(out, "PNG")
    box = {"kind": "character", "beat": "talk", "character": "c1", "shot": "medium", "view": "front", "x": cx - bw, "y": feet[1] - H * 1.1,
           "w": bw * 2, "h": H * 1.16, "height": H, "body": {"cx": cx, "cy": (top + hip) / 2, "w": bw, "h": hip - top}, "short": size[1] * 1.35}
    return out.getvalue(), box


class RoleChecks(unittest.TestCase):
    def test_the_sheet_metrics_measure_a_role_front_view(self):
        spec = cs.starter_role("triangle")
        layout = character_sheet.LAYOUT
        cell = next(c for c in layout["views"] if c["view"] == "front")
        im = Image.new("RGB", (layout["w"], layout["h"]), layout["background"])
        frame, _ = role_figure(spec, height=cell["height"], size=(cell["w"], cell["h"]), feet=(cell["w"] // 2, cell["feet"] - cell["y"]),
                               background=layout["background"])
        im.paste(Image.open(io.BytesIO(frame)), (cell["x"], cell["y"]))
        out = io.BytesIO()
        im.save(out, "PNG")
        metrics = character_checks.sheet_metrics(out.getvalue(), spec, layout)
        self.assertTrue(metrics["ok"], metrics["problems"])
        self.assertIs(character_sheet.layout_for(spec), layout, "a role sheet is the 2D sheet, drawn through rig.js")
        blank = io.BytesIO()
        Image.new("RGB", (layout["w"], layout["h"]), layout["background"]).save(blank, "PNG")
        self.assertFalse(character_checks.sheet_metrics(blank.getvalue(), spec, layout)["ok"], "a sheet without the figure fails")

    def test_frame_notes_pass_a_role_figure_and_name_a_wrong_colour(self):
        spec = cs.starter_role("round")
        frame, box = role_figure(spec)
        cast = {"c1": {"spec": spec, "name": "Mara", "metrics": None}}
        self.assertEqual(character_checks.frame_notes(frame, [box], cast), [])
        wrong = {"c1": {**cast["c1"], "spec": cs.merged(spec, {"outfit": {"top": "#00ff00", "detail": "#00dd00"}})}}
        self.assertTrue(character_checks.frame_notes(frame, [box], wrong), "a body in the wrong colour is named")


class RenderWorker(unittest.TestCase):
    @unittest.skipUnless(NODE, "node is not installed")
    def test_the_render_worker_loads_every_module_the_sheet_and_player_import(self):
        # The desktop app's render worker (electron/designRender.js) allows only listed /static/motion modules: rig.js
        # imports rolefigures.js, so a sheet or video without it in the list would fail to draw.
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
        self.assertIn("rolefigures.js", sheet)
        self.assertIn("rolefigures.js", player)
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
        for name in ("bookends.js", "screenshot.js", "screen.js"):
            self.assertIn(name, video_longform.ENGINE_FILES, "and so does a change to how recorded shots are drawn")
        self.assertIn("rolefigures.js", video_longform.ENGINE_FILES, "a change to the role drawing renders long videos' parts again")


class RolePacks(Accounts):
    def role_cast(self):
        return [store._character_for(cs.starter_role(f), "test") for f in ("round", "square")]

    def test_a_flat_2d_pack_casts_2d_or_role_and_outline_zero_needs_a_role_cast(self):
        base = {"name": "Role folk", "base": "flat-2d", "look": {"outline": 0}}
        data = store.validate({**base, "characters": self.role_cast()})
        self.assertEqual(store.check_characters(data), [])
        mascot = store._character_for(cs.starter("round"), "test")
        mixed = store.validate({**base, "characters": self.role_cast() + [mascot]})
        self.assertTrue(any("no outlines" in p and "role figures" in p for p in store.check_characters(mixed)))
        with self.assertRaisesRegex(ValueError, "characters:"):
            store.create(mixed)
        outlined = store.validate({**base, "look": {"outline": 6}, "characters": self.role_cast() + [mascot]})
        self.assertEqual(store.check_characters(outlined), [], "with an outline, a flat-2d pack casts mascots and role figures together")
        glossy = store.validate({"name": "Glossy", "renderer": "threejs", "base": "glossy-3d", "characters": self.role_cast()[:1]})
        self.assertTrue(any("role figure character" in p for p in store.check_characters(glossy)))
        # A pack that still pins a flat person is told it is retired and how to convert it.
        flat = legacy_flat("Pack Flat", approved=True)
        old = store.validate({**base, "look": {"outline": 6}, "characters": [{"character": flat, "version": 1}]})
        self.assertEqual(store.check_characters(old), [cs.RETIRED_MESSAGE.format(name="Pack Flat")])
        # No cast and no outlines: the default cast is Kairos's role figures, with no outline either.
        cast = store.default_cast(store.validate(base), by="test")["characters"]
        specs = [cs.spec(e["character"], e["version"]) for e in cast]
        self.assertEqual(sorted((s["form"], s["outline"]) for s in specs), [("role", 0)] * 3)

    def test_the_world_starter_installs_role_figures(self):
        meta = store.install_starter(store.STARTER_WORLD_ID, by="test")
        spec = store.spec(meta["id"], 1)
        roles = sorted(cs.spec(e["character"], e["version"])["role"] for e in spec["characters"])
        self.assertEqual(roles, ["farmer", "merchant", "robot"])
        self.assertEqual(store.check_characters(spec), [])
        self.assertNotIn("flat character", store.STARTER_WORLD["director_brief"])
        self.assertEqual((store.FORM_OF_BASE["world-25d"], store.FORMS_OF_BASE["flat-2d"]), ("role", ("2d", "role")))

    def test_a_role_figure_plays_scene_and_world_beats_not_stage_beats(self):
        mara = cs.create(cs.starter_role("round", name="Scene Mara"))
        cast = [{"character": mara["id"], "version": 1}]
        project = video_store.create("Role talk", look="nordic", owner="david", cast=cast, beats=[
            {"id": "a", "kind": "scene", "say": "Hello.", "scene": {"setting": "room", "cast": [{"character": mara["id"], "speaking": True}]}},
            {"id": "end", "kind": "end", "bars": 1, "text": "Bye"}])
        self.assertEqual(project["cast"], cast)
        with self.assertRaisesRegex(ValueError, "stage beat casts 3D"):
            video_store.create("Wrong", look="nordic", owner="david", cast=cast, beats=[{"id": "a", "kind": "stage", "bars": 1, "stage": {"cast": [{"character": mara["id"]}]}}])


BRIEF = ("Infographic explainers with people and a friendly robot, no outlines: a scientist with a flask and a robot helper. "
         "A cosy living room with a sofa and framed pictures, and AI-generated backgrounds.")


def reply(**extra):
    return json.dumps({"name": "Role infographic", "base": "flat-2d", "summary": "Role figures explain things.",
                       "look": {"outline": 0, "palette": "paper", "lighting": "flat"},
                       "cast": [{"name": "Ivy", "role": "scientist", "build": "slim", "outfit": {"hair": "#3b2416", "hair_style": "bun", "top": "#f06292"}},
                                {"name": "Bleep", "role": "robot", "outfit": {"shoes": "#5c6bc0"}}],
                       "cannot_match": ["A furnished living room with a sofa and framed pictures."], **extra})


class RoleBriefs(Accounts):
    def test_a_brief_makes_a_role_cast_with_outline_zero(self):
        drafted = run(style_pack_brief.draft_full(BRIEF, ask=AsyncMock(return_value=reply())))
        self.assertEqual(drafted["pack"]["look"]["outline"], 0)
        self.assertEqual([(s["name"], s["role"], s["form"]) for s in drafted["cast"]], [("Ivy", "scientist", "role"), ("Bleep", "robot", "role")])
        self.assertEqual([s["family"] for s in drafted["cast"]], ["round", "square"], "each design takes a free family slot")
        self.assertEqual(drafted["cast"][0]["outfit"]["prop"], "flask", "a role keeps its own prop unless the design changes it")
        limits = drafted["cannot_match"]
        self.assertEqual(limits[0], "A furnished living room with a sofa and framed pictures.", "the model's own list comes first")
        self.assertTrue(any("AI-generated" in t for t in limits))
        data = style_pack_brief.make_cast(drafted["pack"], drafted["cast"], by="test")
        self.assertEqual(store.check_characters(data), [])
        self.assertEqual({cs.spec(e["character"], e["version"])["outline"] for e in data["characters"]}, {0}, "no outlines: none on the cast")
        with self.assertRaisesRegex(ValueError, r"cast\[0\]\.outfit\.top"):
            bad = json.loads(reply())
            bad["cast"][0]["outfit"]["top"] = "pink"
            run(style_pack_brief.draft_full(BRIEF, ask=AsyncMock(return_value=json.dumps(bad))))
        with self.assertRaisesRegex(ValueError, r"cast\[0\]\.role"):
            bad = json.loads(reply())
            bad["cast"][0]["role"] = "wizard"
            run(style_pack_brief.draft_full(BRIEF, ask=AsyncMock(return_value=json.dumps(bad))))
        self.assertIn("Role figures", style_pack_brief.SYSTEM)
        self.assertNotIn("Flat people", style_pack_brief.SYSTEM)
        self.assertIn("cannot_match", style_pack_brief.SYSTEM)

    def test_an_old_flat_design_is_made_as_its_role_figure(self):
        old = [{"name": "Oldie", "kind": "person", "build": "slim",
                "outfit": {"skin": "#e8b996", "hair": "#3b2416", "hair_style": "bun", "top": "#f06292", "top_style": "hoodie", "detail": "#fce4ec",
                           "pants": "#37474f", "shoes": "#ffffff", "shoe_style": "sneakers", "eyes": "#1d1d1d"}}]
        cast = style_pack_brief.cast_designs(old)
        self.assertEqual((cast[0]["form"], cast[0]["role"], cast[0]["outfit"]["top"], cast[0]["outfit"]["hair_style"]), ("role", "citizen", "#f06292", "bun"))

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


class GeneralStyleTools(Accounts):
    def call(self, name, args, agent_id=None):
        ctx = ToolContext(session_id="role-" + self._testMethodName, agent_id=agent_id, turn_taint=TurnTaint())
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
            self.assertIn("role figures", text.lower())
        for name in ("character_make", "style_list", "style_propose", "video_create"):
            text = tool_registry._REGISTRY[name].description if name in tool_registry._REGISTRY else ""
            self.assertNotRegex(text, r"(?i)flat people (?!\(form flat\) are retired|are retired)", name)

    def test_any_chat_proposes_a_role_style_and_nobody_can_approve_it(self):
        design = json.loads(reply())
        out = self.call("style_propose", {"brief": BRIEF, "name": "Chat infographic", "base": "flat-2d", "look": {"outline": 0},
                                          "cast": design["cast"], "cannot_match": design["cannot_match"]})
        self.assertIn("Version 1 is a draft", out)
        self.assertIn("tell the person plainly", out)
        meta = next(m for m in store.list_all() if m["name"] == "Chat infographic")
        self.assertEqual(meta["versions"][0]["status"], "draft")
        spec = store.spec(meta["id"], 1)
        self.assertEqual([cs.spec(e["character"], e["version"])["form"] for e in spec["characters"]], ["role", "role"])
        self.assertTrue(all(cs.get(e["character"])["versions"][0]["status"] == "draft" for e in spec["characters"]))
        out = self.call("style_propose", {"duplicate_of": meta["id"], "name": "Chat infographic two", "look": {"lighting": "glow"}})
        self.assertIn("Version 2 is a draft", out)
        self.assertEqual(TestClient(kairos.app).post(f"/api/style-packs/{meta['id']}/versions/1/approve").status_code, 401)
        self.assertEqual(self.clients["bea"].post(f"/api/style-packs/{meta['id']}/versions/1/approve").status_code, 404)

    def test_a_bot_off_the_team_proposes_with_the_general_tool_but_not_the_teams(self):
        from services.agent_service import agent_service
        bot = {"id": "bot-kip", "name": "Kip"}
        with patch.object(agent_service, "get", return_value=bot), \
                patch("core.bot_content_studio_tools.team.role_of", return_value=None):
            team = self.call("content_studio_propose_style_pack", {"brief": "Calm role figures."}, agent_id="bot-kip")
            general = self.call("style_propose", {"brief": "Calm explainers with people, no outlines.", "name": "Kip calm",
                                                  "base": "flat-2d", "look": {"outline": 0}}, agent_id="bot-kip")
        self.assertIn("Not run: This bot is not on the Content Studio team", team)
        self.assertIn("is a draft", general)
        meta = next(m for m in store.list_all() if m["name"] == "Kip calm")
        forms = sorted(cs.spec(e["character"], e["version"])["form"] for e in store.spec(meta["id"], 1)["characters"])
        self.assertEqual(forms, ["role", "role", "role"], "no outlines and no cast: Kairos's own role figures")

    def test_the_sample_tool_sends_unapproved_sheets_first(self):
        meta = store.create(store.default_cast(store.validate({"name": "Sample role", "base": "flat-2d", "look": {"outline": 0},
                                                               "director_brief": "Role figures."}), by="test"))
        from core import style_pack_sample
        with patch.object(style_pack_sample.character_sheet, "submit", AsyncMock()) as sheets:
            out = self.call("style_sample", {"pack_id": meta["id"], "version": 1})
        self.assertEqual(sheets.await_count, 3)
        self.assertIn("waits for the person to approve the character sheets", str(out.text if hasattr(out, "text") else out))
        self.assertEqual(store.get(meta["id"])["versions"][0]["status"], "draft")


class CharacterRoutes(Accounts):
    def test_studio_makes_a_role_figure_picks_its_role_and_changes_its_outfit(self):
        client = self.clients["david"]
        r = client.post("/api/characters", json={"form": "role", "family": "round", "name": "Route Ada", "changes": {"role": "detective"}})
        self.assertEqual(r.status_code, 200, r.text)
        cid = r.json()["id"]
        spec = client.get(f"/api/characters/{cid}").json()["spec"]
        self.assertEqual((spec["role"], spec["outfit"]["prop"]), ("detective", "magnifier"))
        r = client.post(f"/api/characters/{cid}/versions", json={"changes": {"outfit": {"prop": "lantern", "top": "#ff66aa"}}, "note": "lantern"})
        self.assertEqual(r.status_code, 200, r.text)
        spec = client.get(f"/api/characters/{cid}").json()["spec"]
        self.assertEqual((spec["form"], spec["outfit"]["prop"], spec["palette"]["body"]), ("role", "lantern", "#ff66aa"))
        self.assertEqual(client.post("/api/characters", json={"form": "paper", "family": "round"}).status_code, 422)
        listing = client.get("/api/characters").json()
        self.assertEqual(listing["starters_role"]["square"]["role"], "robot")
        self.assertEqual(sorted(listing["roles"]), sorted(cs.ROLES))
        self.assertNotIn("starters_flat", listing)

    def test_character_make_designs_a_role_figure(self):
        ctx = ToolContext(session_id="role-make", agent_id=None, turn_taint=TurnTaint())
        made = run(tool_registry._REGISTRY["character_make"].handler(
            {"family": "triangle", "form": "role", "name": "Tool Theo", "changes": {"role": "chef"}}, ctx))
        self.assertIn("role figure, for scene and world beats", made)
        listing = run(tool_registry._REGISTRY["character_list"].handler({}, ctx))
        self.assertIn("Rivet, a robot", listing)
        self.assertIn("detective", listing)
        old = run(tool_registry._REGISTRY["character_make"].handler({"family": "round", "form": "flat", "name": "Tool Flat"}, ctx))
        self.assertIn("role figure", old, "a request for a flat person makes a role figure")


if __name__ == "__main__":
    unittest.main()
