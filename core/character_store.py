"""Character specs and their reference sheets (Video Styles build spec, section 3 "Character sheet", unit 3).

A character is data, not a prompt: a versioned spec (proportions, palette hex values, parts, outline weight, the four
views, five expressions and six mouth shapes) that the 2D rig (static/motion/rig.js) draws every frame from. Because
every frame is drawn from the same numbers, a character cannot drift between shots or videos.

Versions never change once written: any change is a new version. Each version moves draft -> awaiting_approval (its
reference sheet was rendered and sent to the person) -> approved or rejected. Only the person approves (the route in
routes/character_routes.py; no model tool can). A video pins each character to a version (`cast` on the project) and
renders only an approved one (core/video_render.py).

Stored per account under <account>/characters/<id>/: meta.json (name, versions with status and sheet metrics),
v<N>.json (the spec) and sheet-v<N>.png (the rendered sheet). Nothing here draws; the sheet is rendered by the
desktop app's render worker through core/design_render_bridge.sheet.
"""
from __future__ import annotations

import copy
import os
import re
import secrets
import time
from pathlib import Path

from core import accounts, design_store
from core.atomic_io import read_json, write_json_atomic

CHARACTERS_DIR = None  # test override; normally the current account's characters folder

FAMILIES = ("round", "square", "triangle")
PARTS = ("head", "body", "arm_left", "arm_right", "leg_left", "leg_right")   # arms and legs are two bones each
VIEWS = ("front", "three_quarter", "side", "back")
EXPRESSIONS = ("neutral", "happy", "surprised", "worried", "thinking")
MOUTHS = ("rest", "A", "E", "O", "MBP", "FV")
ACCESSORIES = ("none", "scarf", "antenna", "leaf", "cap", "bow")
PALETTE_KEYS = ("body", "body_shade", "head", "limb", "eye", "mouth", "outline", "accent", "cheek")
PROPORTIONS = {"head": (.30, .55), "body_width": (.35, .80), "limb_length": (.18, .40), "limb_width": (.03, .09),
               "eye_size": (.02, .06)}
OUTLINE = (4, 14)          # outline weight in thousandths of the character's height
STATES = ("draft", "awaiting_approval", "approved", "rejected")
SPEC_FIELDS = {"name", "family", "proportions", "palette", "outline", "accessory", "parts", "views", "expressions", "mouths", "form",
               "outfit", "colour", "voice", "kind", "build", "shape", "role"}
# A character is drawn flat by the 2D rig (Pack A), built in 3D by static/motion/stage.js (Pack B), or built from boxes by
# static/motion/voxel.js (Pack C, `voxel`, the pastel look) or static/motion/classic.js (Pack C classic, `block`: the
# classic box proportions, per-face pixel textures drawn in code from its `outfit`). The form is part of the spec, so each
# form is its own approved sheet: approving the flat Pip does not approve a 3D or a blocky Pip. A spec without `form` is
# 2D (every spec before Pack B).
# Role figures (`role`, David 2026-12-08; static/motion/rolefigures.js) replace flat people: the 2.5D explainer genre's
# people, a big round white head with a bold ink outline and a simple face, a short costume body that says the role, thin
# stick limbs and a prop in the hand. Flat people (`flat`) are retired the same day: no video ever uses them. Their data is
# kept, so old versions still read, but no new flat character or version is made, nothing offers them for a video, a
# video that casts one is refused (or, for a video's own design, drawn as its role figure), and role_from_flat converts one.
FORMS = ("2d", "3d", "voxel", "block", "flat", "role")
RETIRED_FORMS = ("flat",)
RETIRED_MESSAGE = ("{name} is a flat person. Flat people are retired (2026-12-08) and no video uses them. Convert {name} to a "
                   "role figure in Studio > Content > Characters (one click), approve its sheet, and cast that version.")
# Pack C classic (David, 2026-11-10): a block character's outfit, drawn as pixel textures on every box face
# (static/motion/blocks.js): skin, hair and its style, shirt and its front detail, pants, shoes and eye colour. Its palette
# is derived from the outfit (body = shirt, body_shade = detail, head = skin, limb = pants, eye = eyes, outline = hair,
# accent = its speaker colour, cheek = shoes), so the sheet and frame checks read the same colours.
OUTFIT_COLOURS = ("skin", "hair", "shirt", "detail", "pants", "shoes", "eyes")
HAIR_STYLES = ("short", "long", "tuft", "bald")
DETAIL_STYLES = ("none", "zip", "stripe", "heart", "star", "pocket")
MOUTH_COLOUR = "#481e1c"
# Flat people (`flat`, David 2026-11-14; static/motion/flatpeople.js): a modern flat-vector explainer look, drawn in code
# with solid fills, one flat darker shade per part and no gradient. A flat character is a person or a robot (`kind`), with
# an outfit like a block character's and a `build` that sets its proportions. Its palette is derived from the outfit, so the
# sheet and frame checks read the same keys: a person's body = top, body_shade = detail, head = skin, limb = pants,
# eye = eyes, outline = hair, accent = shoes, cheek = a blush from the skin; a robot's body = shell, body_shade = belly,
# head = screen (the visor), limb = joints, eye and mouth = glow, outline = a dark tone of the shell, accent = feet,
# cheek = the glow over the screen. Its outline may be 0 (no outline, the default) or 4 to 14 like the other forms.
FLAT_KINDS = ("person", "robot")
FLAT_BUILDS = ("slim", "average", "broad", "round")
PERSON_COLOURS = ("skin", "hair", "top", "detail", "pants", "shoes", "eyes")
PERSON_STYLES = {"hair_style": ("short", "messy", "curly", "long", "bun", "buzz", "bald", "afro", "ponytail", "spiky", "bob"),
                 "top_style": ("hoodie", "tee", "jacket", "sweater"), "shoe_style": ("sneakers", "boots")}
ROBOT_COLOURS = ("shell", "belly", "screen", "glow", "joints", "feet")
# Closer character matching (Reference Video Styles unit 3, 2026-11-14): a flat character's optional `shape`, the controls
# a reference's people and robots need. Each choice's first option, and each size's 1, is how the kit drew before shapes
# existed, so a spec without `shape` (every flat spec before this) draws exactly as it did; validate() keeps only the
# fields that differ from those defaults, so an old spec validates to itself. head_size and limb_thickness scale the
# derived proportions (head and limb_width), so core/character_checks.flat_body and flatpeople.js stay in step.
FLAT_SHAPE_CHOICES = {
    "person": {"head_shape": ("pill", "round", "oval", "square"), "eye_style": ("dot", "oval", "none"),
               "nose_style": ("dot", "line", "round", "none"), "mouth_style": ("curve", "wide", "small"),
               "top_cut": ("regular", "boxy", "fitted"), "bottom_style": ("pants", "shorts", "skirt"),
               "hand_style": ("mitten", "round")},
    "robot": {"head_shape": ("box", "round", "dome"), "eye_style": ("pill", "dot", "bar", "none"),
              "mouth_style": ("glow", "grille", "none"), "antenna": ("ball", "none", "twin"),
              "body_shape": ("rounded", "box", "barrel"), "hand_style": ("mitten", "claw", "round")},
}
FLAT_SHAPE_SIZES = {"head_size": (.8, 1.4), "limb_thickness": (.6, 1.6)}
# The proportion ranges a flat character may reach through its shape (the other forms keep PROPORTIONS).
FLAT_PROPORTION_RANGES = {**PROPORTIONS, "head": (.22, .55), "limb_width": (.02, .1)}
# Proportions per kind and build, as shares of the height (the head includes the hair or the head box, not the antenna).
# static/motion/flatpeople.js reads them from the spec; core/character_checks.flat_body places the body from them.
FLAT_PROPORTIONS = {
    "person": {"slim": {"head": .31, "body_width": .36, "limb_length": .36, "limb_width": .046, "eye_size": .021},
               "average": {"head": .31, "body_width": .42, "limb_length": .34, "limb_width": .052, "eye_size": .021},
               "broad": {"head": .30, "body_width": .5, "limb_length": .33, "limb_width": .06, "eye_size": .021},
               "round": {"head": .31, "body_width": .54, "limb_length": .31, "limb_width": .058, "eye_size": .022}},
    "robot": {"slim": {"head": .36, "body_width": .38, "limb_length": .3, "limb_width": .034, "eye_size": .03},
              "average": {"head": .36, "body_width": .44, "limb_length": .29, "limb_width": .036, "eye_size": .03},
              "broad": {"head": .35, "body_width": .52, "limb_length": .28, "limb_width": .04, "eye_size": .03},
              "round": {"head": .36, "body_width": .56, "limb_length": .27, "limb_width": .04, "eye_size": .031}},
}
FLAT_OUTLINE = (0, 14)

# Role figures (form role): a role from ROLE_PRESETS (costume, headwear, hair, facial hair, glasses, default prop, build and
# colours), with any field of its outfit changed. Mirrored in static/motion/rolefigures.js ROLES (scripts/test_role_figures.cjs
# checks they match). The palette and proportions are derived from the outfit, the build and the role. Our own designs.
ROLE_COSTUMES = ("shirt", "royal", "armour", "gown", "lab_coat", "vest", "overalls", "tunic", "chef", "uniform", "trench", "suit",
                 "cardigan", "tee", "robe", "sailor", "tool_belt", "jersey", "smock", "robot")
ROLE_HEADWEAR = ("none", "crown", "laurel", "helmet", "hard_hat", "straw_hat", "chef_hat", "pilot_cap", "brim_hat", "cap", "beret",
                 "sailor_cap", "mortarboard", "hood", "headband", "head_mirror", "soft_cap")
ROLE_HAIR = ("short", "tuft", "side", "curly", "long", "bun", "ponytail", "none")
ROLE_FACIAL_HAIR = ("none", "moustache", "beard", "goatee", "long_beard")
ROLE_GLASSES = ("none", "round", "square")
ROLE_PROPS = ("none", "magnifier", "briefcase", "flask", "clipboard", "phone", "scroll", "sword", "spear", "lantern", "cup", "wrench",
              "book", "coin_bag", "hammer", "paintbrush", "pitchfork", "ladle", "ball", "staff", "telescope", "pointer", "trophy")
ROLE_COLOURS = ("skin", "hair", "top", "detail", "pants", "shoes", "eyes", "hat")
ROLE_STYLES = {"costume": ROLE_COSTUMES, "headwear": ROLE_HEADWEAR, "hair_style": ROLE_HAIR, "facial_hair": ROLE_FACIAL_HAIR,
               "glasses": ROLE_GLASSES, "prop": ROLE_PROPS}
_ROLE_BASE = {"skin": "#ffffff", "hair": "#3a2a22", "top": "#4f9fd8", "detail": "#f4f1e6", "pants": "#34406b", "shoes": "#3b3a46",
              "eyes": "#1f1a24", "hat": "#3b3a46"}


def _role(costume, headwear, hair_style, facial_hair, glasses, prop, colours, build="average"):
    return {"costume": costume, "headwear": headwear, "hair_style": hair_style, "facial_hair": facial_hair, "glasses": glasses,
            "prop": prop, "build": build, "colours": {**_ROLE_BASE, **colours}}


ROLE_PRESETS = {
    "citizen": _role("shirt", "none", "short", "none", "none", "none", {}),
    "ruler": _role("royal", "crown", "short", "beard", "none", "scroll", {"hair": "#6b3f22", "top": "#7a3fb0", "detail": "#f2b233", "pants": "#4a2a6e", "shoes": "#3b2a1e", "hat": "#f2b233"}, "round"),
    "guard": _role("armour", "helmet", "short", "moustache", "none", "spear", {"hair": "#2a1b16", "top": "#a9b4c2", "detail": "#c8493f", "pants": "#5b4636", "shoes": "#3b2a1e", "hat": "#a9b4c2"}, "broad"),
    "scholar": _role("gown", "mortarboard", "side", "none", "round", "book", {"hair": "#8c8c94", "top": "#2f3a57", "detail": "#f4f1e6", "pants": "#3d3d45", "shoes": "#2a2833", "hat": "#23283a"}),
    "scientist": _role("lab_coat", "none", "tuft", "none", "square", "flask", {"hair": "#c9a04e", "top": "#f4f6f8", "detail": "#7fc4e8", "pants": "#3c4a6b", "shoes": "#2a2833"}, "slim"),
    "worker": _role("vest", "hard_hat", "short", "none", "none", "wrench", {"hair": "#2a1b16", "top": "#d4e83a", "detail": "#3f6fb0", "pants": "#34406b", "shoes": "#5b4636", "hat": "#f4f6f8"}),
    "farmer": _role("overalls", "straw_hat", "short", "none", "none", "pitchfork", {"hair": "#a44a2a", "top": "#3f6fb0", "detail": "#e2574c", "pants": "#3f6fb0", "shoes": "#6b4a2e", "hat": "#e6c46a"}),
    "merchant": _role("tunic", "soft_cap", "short", "moustache", "none", "coin_bag", {"hair": "#2a1b16", "top": "#2f8f83", "detail": "#f2b233", "pants": "#7a5236", "shoes": "#4a3322", "hat": "#c8493f"}, "round"),
    "doctor": _role("lab_coat", "head_mirror", "short", "none", "none", "clipboard", {"hair": "#1d1d24", "top": "#f4f6f8", "detail": "#4fb3bf", "pants": "#4fb3bf", "shoes": "#2a2833"}),
    "chef": _role("chef", "chef_hat", "short", "moustache", "none", "ladle", {"hair": "#2a1b16", "top": "#f4f6f8", "detail": "#e2574c", "pants": "#3d3d45", "shoes": "#2a2833", "hat": "#f4f6f8"}, "round"),
    "pilot": _role("uniform", "pilot_cap", "short", "none", "none", "cup", {"hair": "#6b3f22", "top": "#23345c", "detail": "#f2b233", "pants": "#23345c", "shoes": "#1d1d24", "hat": "#23345c"}),
    "detective": _role("trench", "brim_hat", "short", "none", "none", "magnifier", {"hair": "#3a2a22", "top": "#c9a777", "detail": "#8d6a55", "pants": "#5b4636", "shoes": "#3b2a1e", "hat": "#6b5646"}),
    "office": _role("suit", "none", "short", "none", "none", "briefcase", {"hair": "#2a1b16", "top": "#3c4a6b", "detail": "#e2574c", "pants": "#3c4a6b", "shoes": "#1d1d24"}, "slim"),
    "teacher": _role("cardigan", "none", "bun", "none", "round", "pointer", {"hair": "#8d5a3b", "top": "#d9588e", "detail": "#f4f1e6", "pants": "#3d3d45", "shoes": "#5b4636"}),
    "child": _role("tee", "cap", "tuft", "none", "none", "ball", {"hair": "#6b3f22", "top": "#f2b233", "detail": "#e2574c", "pants": "#3f8fd6", "shoes": "#e2574c", "hat": "#3f8fd6"}),
    "elder": _role("robe", "laurel", "side", "long_beard", "none", "staff", {"hair": "#d9d6de", "top": "#f1ead8", "detail": "#3f8fd6", "pants": "#c9bfa5", "shoes": "#8d6a55", "hat": "#5fa757"}, "slim"),
    "sailor": _role("sailor", "sailor_cap", "short", "beard", "none", "telescope", {"hair": "#2a1b16", "top": "#f4f6f8", "detail": "#23345c", "pants": "#23345c", "shoes": "#1d1d24", "hat": "#f4f6f8"}),
    "monk": _role("robe", "hood", "none", "none", "none", "lantern", {"hair": "#3a2a22", "top": "#b8743c", "detail": "#6b4a2e", "pants": "#9a5f30", "shoes": "#6b4a2e", "hat": "#a3652f"}),
    "builder": _role("tool_belt", "hard_hat", "short", "beard", "none", "hammer", {"hair": "#a44a2a", "top": "#c8493f", "detail": "#8d6a55", "pants": "#34406b", "shoes": "#6b4a2e", "hat": "#f2b233"}, "broad"),
    "athlete": _role("jersey", "headband", "short", "none", "none", "trophy", {"hair": "#1d1d24", "top": "#4bae7c", "detail": "#f4f6f8", "pants": "#2f3a57", "shoes": "#f4f6f8", "hat": "#e2574c"}, "slim"),
    "artist": _role("smock", "beret", "short", "moustache", "none", "paintbrush", {"hair": "#2a1b16", "top": "#8fb8d8", "detail": "#f4f1e6", "pants": "#3d3d45", "shoes": "#5b4636", "hat": "#c8493f"}),
    "robot": _role("robot", "none", "none", "none", "none", "phone", {"skin": "#e9edf2", "hair": "#7ff0d2", "top": "#e9edf2", "detail": "#7fc4e8", "pants": "#5d6b80", "shoes": "#f2a03d", "eyes": "#1f2a3d", "hat": "#5d6b80"}),
}
ROLES = tuple(ROLE_PRESETS)
ROLE_BUILDS = FLAT_BUILDS
ROLE_OUTLINE = (0, 24)
ROLE_PROPORTION_RANGES = {"head": (.3, .55), "body_width": (.2, .6), "limb_length": (.18, .4), "limb_width": (.015, .06), "eye_size": (.02, .06)}
INK = "#17141c"


def role_proportions(build: str = "average", role: str = "citizen") -> dict:
    """A role figure's proportions as shares of its height, as rolefigures.js roleProportions."""
    width = {"slim": .29, "average": .34, "broad": .4, "round": .44}.get(build, .34)
    if role == "child":
        return {"head": .46, "body_width": round(width * .9, 4), "limb_length": .25, "limb_width": .026, "eye_size": .038}
    if role == "robot":
        return {"head": .38, "body_width": width, "limb_length": .28, "limb_width": .026, "eye_size": .036}
    return {"head": .4, "body_width": width, "limb_length": .29, "limb_width": .025, "eye_size": .034}


def role_palette(o: dict) -> dict:
    """A role figure's palette from its outfit, as rolefigures.js rolePalette."""
    return {"body": o["top"], "body_shade": o["detail"], "head": o["skin"], "limb": o["pants"], "eye": o["eyes"], "mouth": MOUTH_COLOUR,
            "outline": INK, "accent": o["shoes"], "cheek": _mix_half_up(o["skin"], "#e8505b", .3)}


def _mix_half_up(a: str, b: str, k: float) -> str:
    """mix() rounding halves up, as JavaScript's Math.round in rolefigures.js mix() (Python's round() goes to even)."""
    return "#" + "".join(f"{min(255, int(int(a[i:i + 2], 16) * (1 - k) + int(b[i:i + 2], 16) * k + .5)):02x}" for i in (1, 3, 5))


def role_outfit(role: str) -> dict:
    """A role's own outfit: its colours and its costume, headwear, hair, facial hair, glasses and prop."""
    preset = ROLE_PRESETS[role]
    return {**preset["colours"], **{key: preset[key] for key in ROLE_STYLES}}
# A character's own voice (any form; the Story Short gives each speaker one): a Kokoro voice id, a speed for Kokoro and a
# pitch shift in semitones (a rate change, then the tempo back, so the speed holds; core/video_narration.py).
VOICE_SPEED, VOICE_PITCH = (.8, 1.35), (-4.0, 6.0)
HEX = re.compile(r"#[0-9a-f]{6}")
NAME = re.compile(r"[A-Za-z][A-Za-z0-9 '-]{0,39}")
MAX_VERSIONS = 50
_lock = design_store._lock

# Kairos's own starting family for Pack A: round, square and triangle-bodied figures with dot eyes. Original designs;
# a new character starts from one of these and changes its name, palette, proportions and accessory.
STARTERS = {
    "round": {"name": "Pip", "family": "round", "accessory": "leaf", "outline": 7,
              "proportions": {"head": .42, "body_width": .62, "limb_length": .26, "limb_width": .055, "eye_size": .036},
              "palette": {"body": "#f4a259", "body_shade": "#e0843d", "head": "#f7c08a", "limb": "#5b4a6b", "eye": "#231b2e",
                          "mouth": "#8c3b4a", "outline": "#2e2438", "accent": "#7cc6a4", "cheek": "#f08a8a"}},
    "square": {"name": "Bo", "family": "square", "accessory": "antenna", "outline": 7,
               "proportions": {"head": .40, "body_width": .58, "limb_length": .27, "limb_width": .06, "eye_size": .034},
               "palette": {"body": "#4fb3bf", "body_shade": "#3a919c", "head": "#a9dde3", "limb": "#2f4858", "eye": "#14222b",
                           "mouth": "#7a3346", "outline": "#1d2f3a", "accent": "#f6c85f", "cheek": "#f29b9b"}},
    "triangle": {"name": "Tilly", "family": "triangle", "accessory": "bow", "outline": 7,
                 "proportions": {"head": .40, "body_width": .66, "limb_length": .25, "limb_width": .05, "eye_size": .035},
                 "palette": {"body": "#9b7fd1", "body_shade": "#7f63b8", "head": "#f3d6c4", "limb": "#3e3159", "eye": "#1f1830",
                             "mouth": "#8a3550", "outline": "#2a2140", "accent": "#ff9f80", "cheek": "#f4978e"}},
}


class ApprovalError(ValueError):
    """A version is not in the state the step needs."""


def root() -> Path:
    return Path(CHARACTERS_DIR or os.path.join(accounts.account_dir(), "characters"))


def _folder(character_id) -> Path:
    if not isinstance(character_id, str) or not re.fullmatch(r"[a-f0-9]{12}", character_id):
        raise LookupError("No such character.")
    return root() / character_id


def _error(path, message):
    raise ValueError(f"{path}: {message}")


def _number(value, path, low, high):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value or not low <= value <= high:
        _error(path, f"give a number from {low} to {high}.")


def validate(spec: dict) -> dict:
    """A complete character spec, or a ValueError naming the field to fix. Returns a clean copy."""
    if not isinstance(spec, dict):
        _error("spec", "give an object.")
    s = copy.deepcopy(spec)
    s.setdefault("parts", list(PARTS))
    s.setdefault("views", list(VIEWS))
    s.setdefault("expressions", list(EXPRESSIONS))
    s.setdefault("mouths", list(MOUTHS))
    s.setdefault("accessory", "none")
    for key in s.keys() - SPEC_FIELDS:
        _error(key, "unknown character field; fields are " + ", ".join(sorted(SPEC_FIELDS)) + ".")
    if not isinstance(s.get("name"), str) or not NAME.fullmatch(s["name"].strip()):
        _error("name", "a name of 1 to 40 letters, numbers, spaces, apostrophes or dashes, starting with a letter.")
    s["name"] = s["name"].strip()
    if s.get("family") not in FAMILIES:
        _error("family", "choose " + ", ".join(FAMILIES) + ".")
    form = s.pop("form", "2d")
    if form not in FORMS:
        _error("form", "choose 2d (the geometric mascots), 3d (the glossy 3D studio), voxel (the pastel blocky world), block (the classic "
                       "block world) or role (role figures: people and robots by role, ink outlined).")
    if form in ("3d", "voxel", "block", "flat", "role"):
        s["form"] = form
    for key in ("kind", "shape"):
        if key in s and form != "flat":
            _error(key, "only a flat character (form flat, retired) has a kind and a shape.")
    if "build" in s and form not in ("flat", "role"):
        _error("build", "only a role figure (form role) has a build.")
    if "role" in s and form != "role":
        _error("role", "only a role figure (form role) has a role.")
    if form == "flat":
        _flat(s)
    elif form == "role":
        _role_figure(s)
    elif form == "block":
        s["outfit"] = _outfit(s.get("outfit"))
        o = s["outfit"]
        s.setdefault("colour", "#b05aff")
        if not isinstance(s["colour"], str) or not HEX.fullmatch(s["colour"].lower()):
            _error("colour", "the speaker colour, a hex like #b05aff (the avatar's border, headset and LEDs, and key caption words).")
        s["colour"] = s["colour"].lower()
        s["palette"] = {"body": o["shirt"], "body_shade": o["detail"], "head": o["skin"], "limb": o["pants"], "eye": o["eyes"],
                        "mouth": MOUTH_COLOUR, "outline": o["hair"], "accent": s["colour"], "cheek": o["shoes"]}
    else:
        for key in ("outfit", "colour"):
            if key in s:
                _error(key, "only a block character (form block, Pack C classic) has a speaker colour, and only a block or role "
                            "character (form role) has an outfit.")
    if "voice" in s:
        s["voice"] = _voice(s["voice"])
    if s["accessory"] not in ACCESSORIES:
        _error("accessory", "choose " + ", ".join(ACCESSORIES) + ".")
    props = s.get("proportions")
    if not isinstance(props, dict) or set(props) != set(PROPORTIONS):
        _error("proportions", "give " + ", ".join(PROPORTIONS) + ".")
    for key, (low, high) in (FLAT_PROPORTION_RANGES if form == "flat" else ROLE_PROPORTION_RANGES if form == "role" else PROPORTIONS).items():
        _number(props[key], f"proportions.{key}", low, high)
    palette = s.get("palette")
    if not isinstance(palette, dict) or set(palette) != set(PALETTE_KEYS):
        _error("palette", "give hex colours for " + ", ".join(PALETTE_KEYS) + ".")
    for key in PALETTE_KEYS:
        value = palette[key].lower() if isinstance(palette[key], str) else palette[key]
        if not isinstance(value, str) or not HEX.fullmatch(value):
            _error(f"palette.{key}", "a colour like #f4a259.")
        palette[key] = value
    if len(set(palette.values())) < 6 and form != "role":
        _error("palette", "use at least 6 different colours so the parts read apart.")
    if form == "role":
        _number(s.get("outline"), "outline", *ROLE_OUTLINE)
        if 0 < s["outline"] < OUTLINE[0]:
            _error("outline", f"a role figure has no outline (0) or one of {OUTLINE[0]} to {ROLE_OUTLINE[1]} thousandths of its height.")
    elif form == "flat":
        _number(s.get("outline"), "outline", *FLAT_OUTLINE)
        if 0 < s["outline"] < OUTLINE[0]:
            _error("outline", f"a flat character has no outline (0) or one of {OUTLINE[0]} to {OUTLINE[1]} thousandths of its height.")
    else:
        _number(s.get("outline"), "outline", *OUTLINE)
    for key, allowed in (("parts", PARTS), ("views", VIEWS), ("expressions", EXPRESSIONS), ("mouths", MOUTHS)):
        if s[key] != list(allowed):
            _error(key, "the rig draws exactly " + ", ".join(allowed) + "; keep this list as it is.")
    return s


def shade(colour: str, k: float = .8) -> str:
    """The one flat darker shade of a colour, as static/motion/flatpeople.js shade() draws it (each channel times k)."""
    return "#" + "".join(f"{min(255, round(int(colour[i:i + 2], 16) * k)):02x}" for i in (1, 3, 5))


def mix(a: str, b: str, k: float) -> str:
    """Colour a blended toward b by k, as flatpeople.js mix() does."""
    return "#" + "".join(f"{round(int(a[i:i + 2], 16) * (1 - k) + int(b[i:i + 2], 16) * k):02x}" for i in (1, 3, 5))


def _flat(s: dict) -> None:
    """A flat character's kind, build, outfit, derived proportions and palette (in place)."""
    s.setdefault("kind", "person")
    s.setdefault("build", "average")
    s.setdefault("outline", 0)
    if s["kind"] not in FLAT_KINDS:
        _error("kind", "choose person or robot.")
    if s["build"] not in FLAT_BUILDS:
        _error("build", "choose " + ", ".join(FLAT_BUILDS) + ".")
    if s.get("accessory", "none") != "none":
        _error("accessory", "a flat character's look is its outfit; keep accessory none.")
    if "colour" in s:
        _error("colour", "only a block character has a speaker colour.")
    value, robot = s.get("outfit"), s["kind"] == "robot"
    colours, styles = (ROBOT_COLOURS, {}) if robot else (PERSON_COLOURS, PERSON_STYLES)
    fields = ", ".join(colours + tuple(styles))
    if not isinstance(value, dict):
        _error("outfit", f"give a {s['kind']}'s {fields}.")
    for key in value.keys() - set(colours) - set(styles):
        _error(f"outfit.{key}", f"unknown {s['kind']} outfit field; use {fields}.")
    o = {}
    for key in colours:
        colour = value.get(key)
        if not isinstance(colour, str) or not HEX.fullmatch(colour.lower()):
            _error(f"outfit.{key}", "a colour like #5e2b8c.")
        o[key] = colour.lower()
    for key, choices in styles.items():
        o[key] = value.get(key, choices[0])
        if o[key] not in choices:
            _error(f"outfit.{key}", "choose " + ", ".join(choices) + ".")
    s["outfit"] = o
    shape = _shape(s.pop("shape", None), s["kind"])
    if shape:
        s["shape"] = shape
    s["proportions"] = dict(FLAT_PROPORTIONS[s["kind"]][s["build"]])
    s["proportions"]["head"] = round(s["proportions"]["head"] * shape.get("head_size", 1), 4)
    s["proportions"]["limb_width"] = round(s["proportions"]["limb_width"] * shape.get("limb_thickness", 1), 4)
    if robot:
        s["palette"] = {"body": o["shell"], "body_shade": o["belly"], "head": o["screen"], "limb": o["joints"], "eye": o["glow"],
                        "mouth": o["glow"], "outline": shade(o["shell"], .45), "accent": o["feet"], "cheek": mix(o["screen"], o["glow"], .35)}
    else:
        s["palette"] = {"body": o["top"], "body_shade": o["detail"], "head": o["skin"], "limb": o["pants"], "eye": o["eyes"],
                        "mouth": MOUTH_COLOUR, "outline": o["hair"], "accent": o["shoes"], "cheek": mix(o["skin"], "#e8505b", .35)}


def _role_figure(s: dict) -> None:
    """A role figure's role, build, outfit (any field left out is the role's own), derived proportions and palette (in place)."""
    s.setdefault("role", "citizen")
    if s["role"] not in ROLE_PRESETS:
        _error("role", "choose " + ", ".join(ROLES) + ".")
    s.setdefault("build", ROLE_PRESETS[s["role"]]["build"])
    s.setdefault("outline", 12)
    if s["build"] not in ROLE_BUILDS:
        _error("build", "choose " + ", ".join(ROLE_BUILDS) + ".")
    if s.get("accessory", "none") != "none":
        _error("accessory", "a role figure's look is its outfit; keep accessory none.")
    if "colour" in s:
        _error("colour", "only a block character has a speaker colour.")
    value = s.get("outfit", {})
    fields = ", ".join(ROLE_COLOURS + tuple(ROLE_STYLES))
    if not isinstance(value, dict):
        _error("outfit", f"give any of a role figure's {fields}.")
    for key in value.keys() - set(ROLE_COLOURS) - set(ROLE_STYLES):
        _error(f"outfit.{key}", f"unknown role figure outfit field; use {fields}.")
    own, o = role_outfit(s["role"]), {}
    for key in ROLE_COLOURS:
        colour = value.get(key, own[key])
        if not isinstance(colour, str) or not HEX.fullmatch(colour.lower()):
            _error(f"outfit.{key}", "a colour like #5e2b8c.")
        o[key] = colour.lower()
    for key, choices in ROLE_STYLES.items():
        o[key] = value.get(key, own[key])
        if o[key] not in choices:
            _error(f"outfit.{key}", "choose " + ", ".join(choices) + ".")
    s["outfit"] = o
    s["proportions"] = role_proportions(s["build"], s["role"])
    s["palette"] = role_palette(o)


# A retired flat person as a role figure (as static/motion/rolefigures.js roleFromFlat): its colours, hair and build carried
# over, a person as a citizen in the costume nearest its top, a robot as a robot.
FLAT_HAIR_TO_ROLE = {"short": "short", "messy": "tuft", "curly": "curly", "long": "long", "bun": "bun", "buzz": "short", "bald": "none",
                     "afro": "curly", "ponytail": "ponytail", "spiky": "tuft", "bob": "long"}
FLAT_TOP_TO_COSTUME = {"jacket": "suit", "sweater": "cardigan", "tee": "tee", "hoodie": "shirt"}


def role_from_flat(spec: dict) -> dict:
    """The role figure spec of a flat person (validated)."""
    o, robot = spec.get("outfit") or {}, spec.get("kind") == "robot"
    name = "robot" if robot else "citizen"
    own = ROLE_PRESETS[name]["colours"]
    if robot:
        outfit = {**own, "skin": o.get("shell"), "top": o.get("shell"), "detail": o.get("glow"), "pants": o.get("joints"),
                  "shoes": o.get("feet"), "eyes": o.get("screen"), "hair": o.get("glow"), "hat": o.get("joints"),
                  "costume": "robot", "headwear": "none", "hair_style": "none", "facial_hair": "none", "glasses": "none", "prop": "none"}
    else:
        outfit = {**own, "skin": o.get("skin"), "hair": o.get("hair"), "top": o.get("top"), "detail": o.get("detail"), "pants": o.get("pants"),
                  "shoes": o.get("shoes"), "eyes": own["eyes"], "hat": o.get("hair"), "costume": FLAT_TOP_TO_COSTUME.get(o.get("top_style"), "shirt"),
                  "headwear": "none", "hair_style": FLAT_HAIR_TO_ROLE.get(o.get("hair_style"), "short"), "facial_hair": "none",
                  "glasses": "none", "prop": "none"}
    for key in ROLE_COLOURS:
        if not isinstance(outfit[key], str) or not HEX.fullmatch(outfit[key]):
            outfit[key] = own[key]
    build = spec.get("build") if spec.get("build") in ROLE_BUILDS else "average"
    out = {"name": spec["name"], "family": spec.get("family", "round"), "form": "role", "role": name, "build": build, "accessory": "none",
           "outline": max(10, spec.get("outline") or 0), "outfit": outfit, "proportions": role_proportions(build, name),
           "palette": role_palette(outfit)}
    if spec.get("voice"):
        out["voice"] = spec["voice"]
    return validate(out)


def drawable(spec: dict) -> dict:
    """The spec a video draws: a retired flat person becomes its role figure; every other form is itself."""
    return role_from_flat(spec) if form_of(spec) in RETIRED_FORMS else spec


def is_retired(spec: dict) -> bool:
    return form_of(spec) in RETIRED_FORMS


def shape_defaults(kind: str) -> dict:
    """A flat character's shape with every field at its default (how the kit drew before shapes existed)."""
    return {**{key: choices[0] for key, choices in FLAT_SHAPE_CHOICES[kind].items()}, **{key: 1 for key in FLAT_SHAPE_SIZES}}


def _shape(value, kind) -> dict:
    """The fields of a flat character's shape that differ from the defaults (an empty dict draws the original kit)."""
    if value is None:
        return {}
    choices = FLAT_SHAPE_CHOICES[kind]
    fields = ", ".join(list(choices) + list(FLAT_SHAPE_SIZES))
    if not isinstance(value, dict):
        _error("shape", f"give a {kind}'s {fields}.")
    for key in value.keys() - set(choices) - set(FLAT_SHAPE_SIZES):
        _error(f"shape.{key}", f"unknown {kind} shape field; use {fields}.")
    out = {}
    for key, allowed in choices.items():
        if key in value:
            if value[key] not in allowed:
                _error(f"shape.{key}", "choose " + ", ".join(allowed) + ".")
            if value[key] != allowed[0]:
                out[key] = value[key]
    for key, (low, high) in FLAT_SHAPE_SIZES.items():
        if key in value:
            _number(value[key], f"shape.{key}", low, high)
            if round(float(value[key]), 3) != 1:
                out[key] = round(float(value[key]), 3)
    return out


def _outfit(value) -> dict:
    if not isinstance(value, dict):
        _error("outfit", "give skin, hair, hair_style, shirt, detail, detail_style, pants, shoes and eyes.")
    for key in value.keys() - set(OUTFIT_COLOURS) - {"hair_style", "detail_style"}:
        _error(f"outfit.{key}", "unknown outfit field; use skin, hair, hair_style, shirt, detail, detail_style, pants, shoes or eyes.")
    out = {}
    for key in OUTFIT_COLOURS:
        colour = value.get(key)
        if not isinstance(colour, str) or not HEX.fullmatch(colour.lower()):
            _error(f"outfit.{key}", "a colour like #5e2b8c.")
        out[key] = colour.lower()
    for key, choices, default in (("hair_style", HAIR_STYLES, "short"), ("detail_style", DETAIL_STYLES, "none")):
        out[key] = value.get(key, default)
        if out[key] not in choices:
            _error(f"outfit.{key}", "choose " + ", ".join(choices) + ".")
    return out


def _voice(value) -> dict:
    if not isinstance(value, dict) or value.keys() - {"id", "speed", "pitch"} or not isinstance(value.get("id"), str) \
            or not re.fullmatch(r"[a-z]{2}_[a-z0-9]{1,30}", value["id"]):
        _error("voice", "give {id, speed, pitch}: a Kokoro voice id such as af_heart, a speed of 0.8 to 1.35 and a pitch shift of -4 to 6 semitones.")
    out = {"id": value["id"], "speed": value.get("speed", 1.0), "pitch": value.get("pitch", 0.0)}
    _number(out["speed"], "voice.speed", *VOICE_SPEED)
    _number(out["pitch"], "voice.pitch", *VOICE_PITCH)
    out["speed"], out["pitch"] = round(float(out["speed"]), 3), round(float(out["pitch"]), 2)
    return out


def voice_of(spec) -> dict | None:
    return spec.get("voice")


def starter(family: str, **changes) -> dict:
    """A spec from Kairos's own starting family, with any fields changed."""
    if family not in STARTERS:
        _error("family", "choose " + ", ".join(FAMILIES) + ".")
    return merged(STARTERS[family], changes)


# Pack B's mascots: the same family rebuilt in 3D from the same numbers (static/motion/stage.js builds the body and head
# as one form, the leaf as a folded blade, the arms in front of the body). Named apart from the flat ones, since a
# character's name is unique in an account and the 3D version is approved on its own sheet.
STARTERS_3D = {family: {**spec, "name": spec["name"] + " 3D", "form": "3d"} for family, spec in STARTERS.items()}


def starter_3d(family: str, **changes) -> dict:
    if family not in STARTERS_3D:
        _error("family", "choose " + ", ".join(FAMILIES) + ".")
    return merged(STARTERS_3D[family], changes)


# Pack C's blocky characters: the family built from boxes (static/motion/voxel.js): a big head (about 40% of the height),
# stubby limbs, rounded edges and a small pixel face drawn in code. Bo Block's limbs are coral instead of Bo's dark slate,
# so a teal body over dark legs never reads as a well-known block game's default player.
STARTERS_VOXEL = {family: {**spec, "name": spec["name"] + " Block", "form": "voxel"} for family, spec in STARTERS.items()}
STARTERS_VOXEL["square"] = {**STARTERS_VOXEL["square"], "palette": {**STARTERS_VOXEL["square"]["palette"], "limb": "#e8735f"}}


def starter_voxel(family: str, **changes) -> dict:
    if family not in STARTERS_VOXEL:
        _error("family", "choose " + ", ".join(FAMILIES) + ".")
    return merged(STARTERS_VOXEL[family], changes)


# Pack C classic's own cast (David, 2026-11-10): three original block characters for the Story Short, each with an outfit,
# a speaker colour and a voice (the reference's voices and colours). Their looks are our own: no default skin of any game
# (no cyan shirt over blue pants, no green shirt with orange hair), nothing of any channel's characters (no blue hoodie,
# no green turtle shell). Their family only places them in a pack's families (Rook square, Fenn round, Juno triangle).
STARTERS_BLOCK = {
    "square": {"name": "Rook", "family": "square", "accessory": "none", "outline": 7, "form": "block",
               "proportions": {"head": .32, "body_width": .5, "limb_length": .38, "limb_width": .06, "eye_size": .03},
               "palette": STARTERS["square"]["palette"], "colour": "#b05aff",
               "outfit": {"skin": "#f0c8a8", "hair": "#1d1a22", "hair_style": "tuft", "shirt": "#5e2b8c", "detail": "#e8e3f0",
                          "detail_style": "zip", "pants": "#2a2833", "shoes": "#ececec", "eyes": "#2d2140"},
               "voice": {"id": "af_heart", "speed": 1.14, "pitch": 1.5}},
    "round": {"name": "Fenn", "family": "round", "accessory": "none", "outline": 7, "form": "block",
              "proportions": {"head": .32, "body_width": .5, "limb_length": .38, "limb_width": .06, "eye_size": .03},
              "palette": STARTERS["round"]["palette"], "colour": "#ffa028",
              "outfit": {"skin": "#7a4b2e", "hair": "#16110e", "hair_style": "short", "shirt": "#e2592c", "detail": "#f6c945",
                         "detail_style": "stripe", "pants": "#b39b6a", "shoes": "#4a3322", "eyes": "#1b130e"},
              "voice": {"id": "am_echo", "speed": 1.08, "pitch": 3.0}},
    "triangle": {"name": "Juno", "family": "triangle", "accessory": "none", "outline": 7, "form": "block",
                 "proportions": {"head": .32, "body_width": .5, "limb_length": .38, "limb_width": .06, "eye_size": .03},
                 "palette": STARTERS["triangle"]["palette"], "colour": "#ff64aa",
                 "outfit": {"skin": "#f3cfb3", "hair": "#1c1420", "hair_style": "long", "shirt": "#f5d35c", "detail": "#ff4f8b",
                            "detail_style": "heart", "pants": "#6b3d78", "shoes": "#f0f0f0", "eyes": "#3b2a50"},
                 "voice": {"id": "af_bella", "speed": 1.1, "pitch": 2.5}},
}


def starter_block(family: str, **changes) -> dict:
    if family not in STARTERS_BLOCK:
        _error("family", "choose " + ", ".join(FAMILIES) + ".")
    return merged(STARTERS_BLOCK[family], changes)


# Flat people's own cast (2026-11-14): two original people and one robot, our own designs (not the references' people or
# robot, and no channel's or game's characters). Their family only places them in a pack's families (Mara round, Theo
# triangle, Rivet square). Palette and proportions are derived from the outfit and build when validated.
_FLAT_BASE = {"accessory": "none", "outline": 0, "form": "flat", "palette": STARTERS["round"]["palette"],
              "proportions": STARTERS["round"]["proportions"]}
STARTERS_FLAT = {
    "round": {**_FLAT_BASE, "name": "Mara", "family": "round", "kind": "person", "build": "average",
              "outfit": {"skin": "#c98a62", "hair": "#2a1b16", "hair_style": "curly", "top": "#ef8a3c", "top_style": "hoodie",
                         "detail": "#ffd9a8", "pants": "#34406b", "shoes": "#4a9fd8", "shoe_style": "sneakers", "eyes": "#22160f"}},
    "triangle": {**_FLAT_BASE, "name": "Theo", "family": "triangle", "kind": "person", "build": "slim",
                 "outfit": {"skin": "#f2cfb1", "hair": "#6b3f22", "hair_style": "messy", "top": "#3fa58b", "top_style": "jacket",
                            "detail": "#f4f1e6", "pants": "#c9a777", "shoes": "#3b3a46", "shoe_style": "sneakers", "eyes": "#2b2421"}},
    "square": {**_FLAT_BASE, "name": "Rivet", "family": "square", "kind": "robot", "build": "average",
               "outfit": {"shell": "#e9edf2", "belly": "#7fc4e8", "screen": "#1f2a3d", "glow": "#7ff0d2", "joints": "#5d6b80",
                          "feet": "#f2a03d"}},
}


def starter_flat(family: str, **changes) -> dict:
    if family not in STARTERS_FLAT:
        _error("family", "choose " + ", ".join(FAMILIES) + ".")
    base = STARTERS_FLAT[family]
    if isinstance(changes.get("kind"), str) and changes["kind"] != base["kind"]:
        # A robot in the round slot (or a person in the square one) starts from that kind's own design.
        other = next((s for s in STARTERS_FLAT.values() if s["kind"] == changes["kind"]), None)
        if other:
            base = {**other, "family": family}
    return merged(base, changes)


# Role figures' own cast (2026-12-08): two original people and a robot, our own designs. Mara a farmer (round), Theo a
# merchant (triangle), Rivet a robot (square); a new role figure starts from its family's design and may take any role.
# Palette and proportions are derived when validated.
_ROLE_BASE_SPEC = {"accessory": "none", "form": "role", "palette": STARTERS["round"]["palette"], "proportions": STARTERS["round"]["proportions"]}
STARTERS_ROLE = {
    "round": {**_ROLE_BASE_SPEC, "name": "Mara", "family": "round", "role": "farmer", "build": "average", "outline": 12,
              "outfit": {**role_outfit("farmer"), "hair": "#2a1b16", "hair_style": "curly"}},
    "triangle": {**_ROLE_BASE_SPEC, "name": "Theo", "family": "triangle", "role": "merchant", "build": "average", "outline": 12,
                 "outfit": {**role_outfit("merchant"), "hair": "#6b3f22"}},
    "square": {**_ROLE_BASE_SPEC, "name": "Rivet", "family": "square", "role": "robot", "build": "average", "outline": 12,
               "outfit": role_outfit("robot")},
}


def starter_role(family: str, **changes) -> dict:
    """A role figure from a family's starting design; a different `role` starts from that role's own outfit."""
    if family not in STARTERS_ROLE:
        _error("family", "choose " + ", ".join(FAMILIES) + ".")
    base = copy.deepcopy(STARTERS_ROLE[family])
    role = changes.get("role")
    if isinstance(role, str) and role != base["role"] and role in ROLE_PRESETS:
        base.update(role=role, build=ROLE_PRESETS[role]["build"], outfit=role_outfit(role))
    return merged(base, changes)


def starter_for(form: str, family: str, **changes) -> dict:
    """Kairos's starting design of a family in a form (2d, 3d, voxel, block or role). Flat people are retired: no new one is
    started (a request for one gets the role figure instead)."""
    return {"3d": starter_3d, "voxel": starter_voxel, "block": starter_block, "role": starter_role, "flat": _flat_as_role}.get(form, starter)(family, **changes)


def _flat_as_role(family: str, **changes) -> dict:
    """A request for a flat person: the family's role figure, or, when the changes are a flat person's (an outfit with a
    top style, a robot's shell...), that flat person made as its role figure."""
    try:
        return starter_role(family, **changes)
    except ValueError:
        return role_from_flat(starter_flat(family, **changes))


def form_of(spec: dict) -> str:
    return spec.get("form") if spec.get("form") in ("3d", "voxel", "block", "flat", "role") else "2d"


def merged(base: dict, changes: dict) -> dict:
    """Changes over a spec: proportions and palette merge key by key; other fields replace."""
    if not isinstance(changes, dict):
        _error("changes", "give an object.")
    out = copy.deepcopy(base)
    if out.get("form") == "role" and changes.get("role") in ROLE_PRESETS and changes["role"] != out.get("role"):
        # A new role starts from that role's own outfit and build; the changes' own outfit fields still apply over it.
        out.update(outfit=role_outfit(changes["role"]), build=ROLE_PRESETS[changes["role"]]["build"])
    for key, value in changes.items():
        if key in ("proportions", "palette", "outfit", "voice", "shape") and isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = {**out[key], **value}
        else:
            out[key] = copy.deepcopy(value)
    return validate(out)


def get(character_id) -> dict:
    meta = read_json(str(_folder(character_id) / "meta.json"), None)
    if not isinstance(meta, dict):
        raise LookupError("No such character.")
    return meta


def spec(character_id, version) -> dict:
    meta = get(character_id)
    if not any(v["version"] == version for v in meta["versions"]):
        raise LookupError(f"Character {meta['name']} has no version {version}.")
    data = read_json(str(_folder(character_id) / f"v{int(version)}.json"), None)
    if not isinstance(data, dict):
        raise LookupError(f"Character {meta['name']} has no version {version}.")
    return data


def version_of(meta, version) -> dict:
    for v in meta["versions"]:
        if v["version"] == version:
            return v
    raise LookupError(f"Character {meta['name']} has no version {version}.")


def latest(meta) -> dict:
    return meta["versions"][-1]


def approved_version(meta):
    """The newest approved version number, or None."""
    done = [v["version"] for v in meta["versions"] if v["status"] == "approved"]
    return done[-1] if done else None


def list_all() -> list[dict]:
    out = []
    folder = root()
    if not folder.is_dir():
        return out
    for path in folder.glob("????????????/meta.json"):
        try:
            out.append(get(path.parent.name))
        except LookupError:
            continue
    return sorted(out, key=lambda m: m["updated"], reverse=True)


def _write_version(folder, meta, data, by, note):
    n = (meta["versions"][-1]["version"] + 1) if meta["versions"] else 1
    if n > MAX_VERSIONS:
        raise ValueError(f"A character keeps at most {MAX_VERSIONS} versions; make a new character instead.")
    write_json_atomic(str(folder / f"v{n}.json"), data)
    meta["versions"].append({"version": n, "status": "draft", "created": time.time(), "by": str(by or "")[:80],
                             "note": str(note or "")[:300], "sheet": False, "metrics": None,
                             "submitted_at": None, "decided_at": None, "decided_by": None, "reason": ""})
    meta["name"] = data["name"]
    meta["family"] = data["family"]
    meta["updated"] = time.time()
    write_json_atomic(str(folder / "meta.json"), meta)
    return meta


def create(data: dict, by: str = "", note: str = "") -> dict:
    """A new character. Its name is checked and taken under the account's content lock (core/content_lock.py), so two
    creates or a create and a restore from the trash never end with the same name."""
    from core import content_lock
    with content_lock.held():
        return _create(data, by, note)


def _create(data: dict, by: str, note: str) -> dict:
    data = validate(data)
    if is_retired(data):
        _error("form", "flat people are retired (2026-12-08); make a role figure (form role) instead.")
    names = {m["name"].lower() for m in list_all()}
    if data["name"].lower() in names:
        _error("name", f"this account already has a character named {data['name']}; make a new version of it instead.")
    character_id = secrets.token_hex(6)
    folder = _folder(character_id)
    folder.mkdir(parents=True, exist_ok=True)
    meta = {"id": character_id, "name": data["name"], "family": data["family"], "created": time.time(), "updated": time.time(),
            "versions": []}
    with _lock("character:" + character_id):
        return _write_version(folder, meta, data, by, note or "First version.")


def new_version(character_id, changes: dict, by: str = "", note: str = "") -> dict:
    """Any change to a character is a new version (a draft), from the latest one; older versions stay as they were.
    Under the account's content lock first (core/content_lock.py: its lock order), for the name check."""
    from core import content_lock
    with content_lock.held(), _lock("character:" + character_id):
        meta = get(character_id)
        if isinstance(changes, dict) and "name" not in changes and meta["name"] != spec(character_id, latest(meta)["version"])["name"]:
            changes = {**changes, "name": meta["name"]}     # renamed on a restore from the trash (core/content_trash.py)
        data = merged(spec(character_id, latest(meta)["version"]), changes)
        if is_retired(data):
            _error("form", f"{meta['name']} is a flat person, and flat people are retired (2026-12-08). Convert it to a role figure "
                           "first (to_role), then change that.")
        if data["name"].lower() != meta["name"].lower() and any(
                m["name"].lower() == data["name"].lower() for m in list_all() if m["id"] != character_id):
            _error("name", f"this account already has a character named {data['name']}.")
        if data == spec(character_id, latest(meta)["version"]):
            _error("changes", "nothing changed; a new version needs a change.")
        return _write_version(_folder(character_id), meta, data, by, note)


def to_role(character_id, by: str = "", note: str = "") -> dict:
    """Convert a retired flat person to a role figure: a new version (a draft, whose sheet the person approves) made from
    the latest version's colours, hair, build and voice. The flat versions stay as they were."""
    from core import content_lock
    with content_lock.held(), _lock("character:" + character_id):
        meta = get(character_id)
        current = spec(character_id, latest(meta)["version"])
        if not is_retired(current):
            raise ApprovalError(f"{meta['name']} is already a {form_of(current)} character; only a flat person is converted.")
        data = role_from_flat({**current, "name": meta["name"]})
        return _write_version(_folder(character_id), meta, data, by, note or "Converted from a flat person to a role figure.")


def sheet_path(character_id, version) -> Path:
    get(character_id)
    return _folder(character_id) / f"sheet-v{int(version)}.png"


def set_sheet(character_id, version, png: bytes, metrics: dict) -> dict:
    """Keep a version's rendered sheet and send it for approval. A rejected version can be re-sheeted; an approved
    one cannot change."""
    if not isinstance(png, bytes) or not png.startswith(b"\x89PNG"):
        raise ValueError("The sheet must be a PNG.")
    with _lock("character:" + character_id):
        meta = get(character_id)
        v = version_of(meta, version)
        if v["status"] == "approved":
            raise ApprovalError(f"Version {version} is approved and cannot change; make a new version.")
        path = _folder(character_id) / f"sheet-v{int(version)}.png"
        temp = path.with_suffix(".tmp")
        temp.write_bytes(png)
        temp.replace(path)
        v.update(sheet=True, metrics=metrics, status="awaiting_approval", submitted_at=time.time(),
                 decided_at=None, decided_by=None, reason="")
        meta["updated"] = time.time()
        write_json_atomic(str(_folder(character_id) / "meta.json"), meta)
        return meta


def decide(character_id, version, approve: bool, by: str, reason: str = "") -> dict:
    """The person's approval or rejection of a version's sheet. Only a version waiting for it can be decided."""
    with _lock("character:" + character_id):
        meta = get(character_id)
        v = version_of(meta, version)
        if v["status"] != "awaiting_approval":
            raise ApprovalError(f"Version {version} of {meta['name']} is {v['status'].replace('_', ' ')}, not waiting for approval.")
        v.update(status="approved" if approve else "rejected", decided_at=time.time(), decided_by=str(by)[:80],
                 reason=str(reason or "")[:500])
        meta["updated"] = time.time()
        write_json_atomic(str(_folder(character_id) / "meta.json"), meta)
        return meta


def is_approved(character_id, version) -> bool:
    try:
        return version_of(get(character_id), version)["status"] == "approved"
    except LookupError:
        return False


def pending() -> list[dict]:
    """Versions whose sheets wait for the person, newest first."""
    out = []
    for meta in list_all():
        for v in meta["versions"]:
            if v["status"] == "awaiting_approval":
                out.append({"id": meta["id"], "name": meta["name"], "family": meta["family"], **v})
    return sorted(out, key=lambda v: v["submitted_at"] or 0, reverse=True)


def cast_spec(entry):
    """Resolve a validated project design or a pin to the shared character library."""
    if "design" in entry:
        return entry["design"]
    return spec(entry["character"], entry["version"])


def resolve(cast) -> dict:
    """Resolve the rigs and render eligibility for a project's cast. A retired flat person is never drawn as one: its spec
    here is its role figure (drawable), and a library pin of one is not renderable (`retired`; video_render refuses it)."""
    out = {}
    for entry in cast or []:
        if "design" in entry:
            data = cast_spec(entry)
            out[entry["character"]] = {"version": entry["version"], "name": data["name"], "approved": True, "project_local": True,
                                       "metrics": None, "spec": drawable(data), "retired": is_retired(data)}
            continue
        meta = get(entry["character"])
        v = version_of(meta, entry["version"])
        data = cast_spec(entry)
        out[entry["character"]] = {"version": entry["version"], "name": meta["name"], "approved": v["status"] == "approved" and not is_retired(data),
                                   "metrics": None if is_retired(data) else v.get("metrics"), "spec": drawable(data), "retired": is_retired(data)}
    return out
