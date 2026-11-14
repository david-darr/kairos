"""From a written brief to style pack data (Video Styles, user-made style packs).

The person (or a bot) writes a brief in their own words, like a director's notes. A model turns it into pack fields:
the bots do it themselves through content_studio_propose_style_pack, and Studio's "New from a brief" asks one of the
account's own model connections here (draft()). Either way the result goes through core/style_pack_store.validate, so
nothing the model writes is trusted, and the brief stays attached to the pack as its director brief and origin.

A reference-video analysis (palette, pacing, scene breakdown and motion notes from a video the person points at) is a
later step. It will produce the same fields and call from_fields() with its notes as the brief; style_pack_store
already names the origin "reference" for it.

Flat people (2026-11-14): a brief that wants people or robots in a flat-vector look gets a flat cast. The model may return
`cast`, up to three flat character designs (kind person or robot, build, outfit colours and styles); make_cast() makes them
as draft characters (core/character_store.py, form flat) and puts them in the pack, and "no outlines" is look.outline 0.

Honest limits (unit 5): the model also returns `cannot_match`, what the brief asks for that no kit can draw, and limits()
adds what a fixed list of phrases catches (photo-real people, AI-generated images, furnished interiors...). The list goes
back to the person as is (Studio shows it; the propose tools tell the model to say it), never approximated silently.
"""
from __future__ import annotations

import json
import re

from core import character_store, style_pack_store

FIELDS = ("name", "summary", "renderer", "base", "look", "characters", "scenes", "pacing", "captions", "music", "voice")
SYSTEM = (
    "You turn a person's written brief for a video style into a Kairos style pack, as one JSON object and nothing else. "
    "Fields: name (up to 60 characters, our own words; never a real channel's or brand's name), summary (one or two sentences), "
    "renderer \"2d-engine\", base (\"flat-2d\" for original geometric characters in layered scenes, \"motion-type\" for kinetic "
    "type and numbers), look {design_look: one of academic, botanical, brutalist, counsel, editorial, fintech-mint, gallery, "
    "headline, luxury, newsprint, nocturne, nordic, pastel, playful, pop-color, retro-pixel, signal, sport, swiss-grid, tech-dark, "
    "terminal, terracotta, warm-minimal; palette: {sky: [top, bottom], far, mid, near, ground, prop, ink, glow} as #rrggbb hex, "
    "with mid-tone layers that are not close to near-black so dark character outlines read; families: any of round, square, "
    "triangle; outline: 4 to 14; lighting: flat, soft or glow}, scenes {settings: any of meadow, city, space, room, ocean, lab; "
    "shots: any of wide, medium, close; props: any of sun, moon, star, cloud, lightbulb, heart, book, planet, drop, leaf, gear, "
    "arrow, question, coin, clock, rocket, tree, house, magnifier, atom; cameras: any of still, push, pull, pan, shake; "
    "transitions: any of cut, whip, zoom, flip, dither, mosaic, wipe}, pacing {words_per_second 1.5 to 4, shot_seconds "
    "[shortest, longest] 1 to 30, hook_seconds 1 to 15}, captions {on: true or false, case: sentence or upper}, music {mood: "
    "energetic, calm, warm, dark or playful; volume 0 to 1}, voice {voice: a Kokoro voice id such as af_heart, am_michael, "
    "bf_emma or bm_george}. "
    "Characters on flat-2d come from two kits. The geometric mascots: round, square and triangle bodies with dot eyes and an "
    "outline of 4 to 14. Flat people: flat-vector people and robots in solid fills with one flat shade, no gradient and no "
    "outline. When the brief wants people, humans, robots or a flat vector look, use flat people: give cast, up to 3 designs, "
    "each {name (our own, 1 to 40 letters), family (round, square or triangle: only a slot, each once), kind: person or robot, "
    "build: slim, average, broad or round, outfit: for a person {skin, hair, hair_style: short, messy, curly, long, bun, buzz "
    "or bald, top, top_style: hoodie, tee, jacket or sweater, detail (hood lining, collar or inner shirt), pants, shoes, "
    "shoe_style: sneakers or boots, eyes}, for a robot {shell, belly (front plate), screen (the visor), glow (eyes and mouth on "
    "the visor), joints, feet}, colours as #rrggbb}. When the brief says no outlines, set look.outline to 0 (only with a flat "
    "people cast). Design the cast from what the brief describes, in our own design; never describe or copy another "
    "channel's or game's characters, mascots, logos, artwork or scenes. "
    "Also give cannot_match: a list of short plain sentences naming each thing the brief asks for that these kits cannot draw "
    "(for example photo-real people, AI-generated images or backgrounds, furnished interiors such as a sofa, lamps and framed "
    "pictures, a spotlit stage, 3D lighting, textures), or [] when everything fits. Do not approximate silently. "
    "Leave out what the brief does not say.")

MAX_CAST = 3
# Phrases a brief can use for things no kit draws, and the plain sentence each one adds to cannot_match.
LIMITS = (
    (re.compile(r"photo[- ]?real|realistic (?:people|humans?|faces?|person)|live[- ]action|real footage|stock footage", re.I),
     "Photo-real people or live footage: every character is drawn in code as a flat or geometric figure."),
    (re.compile(r"\bai[- ]generated|midjourney|stable diffusion|dall[- ]?e|image model|generated (?:images?|plates?|backgrounds?|art)", re.I),
     "AI-generated images or plates: every frame is drawn in code from the pack's numbers, with no image model."),
    (re.compile(r"\binteriors?\b|living room|sofa|couch|furniture|\blamps?\b|framed (?:pictures?|photos?)|bookshel", re.I),
     "Furnished interiors (sofas, lamps, framed pictures): scenes are layered settings with icon props, not furnished rooms."),
    (re.compile(r"spotlight|spot-lit|spotlit|stage lights?", re.I),
     "A spotlit stage: scenes have flat, soft or glow lighting over layered settings, not stage lights."),
    (re.compile(r"\btextures?\b|grainy? paper|watercolou?r|hand[- ]painted|brush strokes?", re.I),
     "Painted textures: the flat look is solid fills; a pack's pattern is a faint drifting background only."),
)
CONTROL = re.compile(r"[\x00-\x1f\x7f]+")


def _default_name(brief: str) -> str:
    words = re.findall(r"[A-Za-z0-9][A-Za-z0-9'-]*", brief)[:5]
    name = " ".join(words)[:60].strip()
    return name if name and style_pack_store.NAME.fullmatch(name) else "New style pack"


def limits(brief: str, reported=None) -> list[str]:
    """What the brief asks for that no kit can draw: the model's own list (plain sentences) and the fixed phrases above."""
    out = []
    for item in reported if isinstance(reported, list) else []:
        if isinstance(item, str) and item.strip():
            out.append(CONTROL.sub(" ", item).strip()[:200])
    for pattern, sentence in LIMITS:
        if isinstance(brief, str) and pattern.search(brief):
            out.append(sentence)
    return list(dict.fromkeys(out))[:10]


def cast_designs(designs) -> list[dict]:
    """Checked flat character specs from a model's cast designs (a ValueError names the design and field to fix)."""
    if designs is None:
        return []
    if not isinstance(designs, list) or len(designs) > MAX_CAST:
        raise ValueError(f"cast: give at most {MAX_CAST} flat character designs.")
    out, families = [], set()
    for i, design in enumerate(designs):
        if not isinstance(design, dict):
            raise ValueError(f"cast[{i}]: give a design object.")
        base = {k: v for k, v in character_store.STARTERS_FLAT["square" if design.get("kind") == "robot" else "round"].items()
                if k != "outfit"}
        # A design without a family takes the first free slot.
        base["family"] = next((f for f in character_store.FAMILIES if f not in families), base["family"])
        try:
            spec = character_store.validate({**base, **{k: v for k, v in design.items() if k != "form"}, "form": "flat"})
        except ValueError as error:
            raise ValueError(f"cast[{i}].{error}") from None
        if spec["family"] in families:
            raise ValueError(f"cast[{i}].family: each design takes its own family slot (round, square or triangle).")
        families.add(spec["family"])
        out.append(spec)
    return out


def make_cast(data: dict, designs: list[dict], by: str = "") -> dict:
    """A pack with its flat cast made as draft characters in this account (an identical existing version is reused)."""
    if not designs:
        return data
    cast = [style_pack_store._character_for(spec, by) for spec in designs]
    families = list(dict.fromkeys(data["look"]["families"] + [spec["family"] for spec in designs]))
    return style_pack_store.validate({**data, "characters": cast, "look": {**data["look"], "families": families}})


def from_fields(brief: str, fields: dict) -> dict:
    """Pack data from a brief and the fields a model derived from it. The brief becomes the director brief."""
    if not isinstance(brief, str) or not brief.strip():
        raise ValueError("brief: write the brief first.")
    if not isinstance(fields, dict):
        raise ValueError("The model did not return pack fields.")
    data = {k: fields[k] for k in FIELDS if k in fields}
    data.setdefault("name", _default_name(brief))
    if "base" not in data and "renderer" not in data:
        data["base"] = "flat-2d" if data.get("characters") else "motion-type"
    data["director_brief"] = brief.strip()
    return style_pack_store.validate(data)


def parse_reply(text: str) -> dict:
    """The first JSON object in a model's reply."""
    if not isinstance(text, str):
        raise ValueError("The model gave no answer.")
    start = text.find("{")
    if start < 0:
        raise ValueError("The model did not return pack data. Try again, or duplicate a pack and edit it.")
    try:
        value, _ = json.JSONDecoder().raw_decode(text[start:])
    except ValueError:
        raise ValueError("The model's pack data was not readable. Try again, or duplicate a pack and edit it.") from None
    if not isinstance(value, dict):
        raise ValueError("The model did not return pack data.")
    return value


def _endpoint(endpoint_id=None):
    from core import model_endpoints
    if endpoint_id:
        endpoint = model_endpoints.get_endpoint(endpoint_id)
        if endpoint is None:
            raise LookupError("No such model connection.")
        return endpoint
    for endpoint in model_endpoints.list_endpoints():
        if endpoint.get("kind") not in ("codex_cli", "antigravity_cli"):
            return model_endpoints.get_endpoint(endpoint["id"]) or endpoint
    raise LookupError("Turning a brief into a pack needs a model connection. Add one in Settings > Models, or duplicate a pack and edit it.")


async def ask_model(brief: str, endpoint_id=None) -> str:
    """One plain completion from the account's own model connection, recorded as a side run."""
    from core import runs
    from services.chat_service import _build_brain
    endpoint = _endpoint(endpoint_id)
    brain = _build_brain(endpoint, session_id=None, is_admin=False)
    try:
        await brain.connect()
        return await runs.side_call(brain, SYSTEM + "\n\nThe brief:\n" + brief, "style_pack_brief", endpoint=endpoint)
    finally:
        try:
            await brain.disconnect()
        except Exception:
            pass


async def draft_full(brief: str, endpoint_id=None, ask=None) -> dict:
    """{pack, cast, cannot_match} from a written brief, through a model: the pack data, the flat cast designs (checked
    specs, not yet made) and what the brief asks for that no kit can draw. `ask` replaces the model call in tests."""
    if not isinstance(brief, str) or not brief.strip():
        raise ValueError("brief: write the brief first.")
    if len(brief) > style_pack_store.BRIEF_LIMIT:
        raise ValueError(f"brief: keep it under {style_pack_store.BRIEF_LIMIT} characters.")
    reply = await (ask or ask_model)(brief, endpoint_id)
    fields = parse_reply(reply)
    fields.pop("characters", None)    # a model cannot name this account's characters; the person adds them
    designs, reported = fields.pop("cast", None), fields.pop("cannot_match", None)
    try:
        cast = cast_designs(designs)
        if cast:
            fields.setdefault("base", "flat-2d")
        return {"pack": from_fields(brief, fields), "cast": cast, "cannot_match": limits(brief, reported)}
    except ValueError as error:
        raise ValueError(f"The model's pack data did not pass the checks ({error}). Try again, or duplicate a pack and edit it.") from None


async def draft(brief: str, endpoint_id=None, ask=None) -> dict:
    """Pack data from a written brief, through a model (draft_full's pack)."""
    return (await draft_full(brief, endpoint_id, ask))["pack"]


# -- proposing a pack from a chat (the Content Studio team's tool and the general style tools) -----------------------

def _made(designs, by):
    return [style_pack_store._character_for(spec, by) for spec in designs]


def propose(fields: dict, brief: str = "", designs=None, reported=None, pack_id=None, duplicate_of=None, note: str = "",
            by: str = "") -> tuple[dict, list[str]]:
    """A draft pack from a chat: new from a brief (the model turned it into `fields`), a duplicate of a pack with changes,
    or a new version of one. `designs` is an optional flat cast (made as draft characters, replacing the cast) and
    `reported` the model's own cannot_match list. Returns (the pack's meta, what no kit can draw). Never approves."""
    brief = (brief or "").strip()
    fields = {k: v for k, v in (fields or {}).items() if k in FIELDS}
    found = limits(brief, reported)
    cast = cast_designs(designs)

    def with_cast(changes, current):
        if not cast:
            return changes
        families = list(dict.fromkeys(list((changes.get("look") or {}).get("families") or current["look"]["families"])
                                      + [spec["family"] for spec in cast]))
        return {**changes, "characters": _made(cast, by), "look": {**(changes.get("look") or {}), "families": families}}

    if pack_id:
        meta = style_pack_store.get(pack_id)
        current = style_pack_store.spec(pack_id, style_pack_store.latest(meta)["version"])
        changes = with_cast({**fields, **({"director_brief": brief} if brief else {})}, current)
        meta = style_pack_store.new_version(pack_id, changes, by=by, note=note)
    elif duplicate_of:
        meta = style_pack_store.duplicate(duplicate_of, name=fields.pop("name", ""), by=by)
        current = style_pack_store.spec(meta["id"], 1)
        changes = with_cast({**fields, **({"director_brief": brief} if brief else {})}, current)
        if changes:
            meta = style_pack_store.new_version(meta["id"], changes, by=by, note=note)
    else:
        if not brief:
            raise ValueError("brief: a new pack starts from a written brief, or duplicate_of an existing pack.")
        if cast:
            fields.setdefault("base", "flat-2d")
        data = make_cast(from_fields(brief, fields), cast, by)
        data = style_pack_store.default_cast(data, by=by)
        meta = style_pack_store.create(data, by=by, note=note or "From a brief.",
                                       origin={"kind": "brief", "from": by, "brief": brief, "cannot_match": found})
    return meta, found


def limits_text(found: list[str]) -> str:
    """The plain note a propose tool adds, so the model tells the person what the pack cannot match."""
    if not found:
        return " Nothing in the brief is outside what the kits draw."
    return (" The brief asks for things no kit can draw; tell the person plainly, in your own words, before they review it "
            "(do not approximate silently):\n- " + "\n- ".join(found))


# The propose tools' extra arguments (JSON schema): the flat cast and the model's own list of what it cannot match.
CAST_SCHEMA = {
    "type": "array", "maxItems": MAX_CAST,
    "description": "Flat people (base flat-2d): up to 3 original designs made as draft characters for the pack's cast. Each {name, "
                   "family (round, square or triangle: a slot, each once), kind person|robot, build slim|average|broad|round, outfit: "
                   "person {skin, hair, hair_style short|messy|curly|long|bun|buzz|bald, top, top_style hoodie|tee|jacket|sweater, "
                   "detail, pants, shoes, shoe_style sneakers|boots, eyes}; robot {shell, belly, screen, glow, joints, feet}; hex "
                   "colours}. Use with look.outline 0 for no outlines. Design from the person's references in our own design.",
    "items": {"type": "object"}}
LIMITS_SCHEMA = {"type": "array", "maxItems": 10, "items": {"type": "string", "maxLength": 200},
                 "description": "Plain sentences naming what the brief or the references ask for that the kits cannot draw "
                                "(photo-real people, AI images, furnished interiors, effects the renderer lacks); [] when all fits"}
