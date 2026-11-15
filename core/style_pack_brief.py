"""From a written brief to style pack data (Video Styles, user-made style packs).

The person (or a bot) writes a brief in their own words, like a director's notes. A model turns it into pack fields:
the bots do it themselves through content_studio_propose_style_pack, and Studio's "New from a brief" asks one of the
account's own model connections here (draft()). Either way the result goes through core/style_pack_store.validate, so
nothing the model writes is trusted, and the brief stays attached to the pack as its director brief and origin.

A reference video (Reference Video Styles, 2026-11-14): core/style_reference.py measures a video the person attaches
(cuts, palette, camera, transitions, captions, speech pace, sound) into a report; propose(reference=...) maps it to pack
fields under the model's own (which come from looking at the keyframes), adds its measurements to the director brief and
records origin "reference" with the match level and what was matched. `match` is "inspired" (the default: the same
treatment with original characters) or "exact" (the person asked to match it exactly or closely: the cast follows the
reference as closely as the kits draw). Either way nothing of the reference's own is carried over: a pack name, summary or
cast name that uses a name from the reference (its speech, its file name, or on-screen text the model read, `seen_text`)
is refused, and those names are taken out of the director brief.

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
    "or bald (also afro, ponytail, spiky, bob), top, top_style: hoodie, tee, jacket or sweater, detail (hood lining, collar or "
    "inner shirt), pants, shoes, shoe_style: sneakers or boots, eyes}, for a robot {shell, belly (front plate), screen (the visor), "
    "glow (eyes and mouth on the visor), joints, feet}, colours as #rrggbb, and optionally shape (optional, to follow a reference closely): a person {head_shape pill|round|oval|square, head_size 0.8-1.4, eye_style dot|oval|none, nose_style dot|line|round|none, mouth_style curve|wide|small, top_cut regular|boxy|fitted, bottom_style pants|shorts|skirt, limb_thickness 0.6-1.6, hand_style mitten|round}, a robot {head_shape box|round|dome, head_size, eye_style pill|dot|bar|none, mouth_style glow|grille|none, antenna ball|none|twin, body_shape rounded|box|barrel, limb_thickness, hand_style mitten|claw|round}}. When the brief says no outlines, set look.outline to 0 (only with a flat "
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


def _under(measured: dict, given: dict) -> dict:
    """The model's fields over the measured ones: objects merge key by key (a palette or a list is the model's whole)."""
    out = {**measured}
    for key, value in given.items():
        if isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = {**out[key], **value}
        else:
            out[key] = value
    return out


def _scrub(text: str, names) -> str:
    """The text with the reference's own names taken out."""
    for name in sorted(names, key=len, reverse=True):
        if name.startswith("="):            # a short capitals mark: only as written
            text = re.sub(r"(?<![A-Za-z0-9])" + re.escape(name[1:]) + r"(?![A-Za-z0-9])", "[a name from the reference]", text)
        else:
            pattern = r"\s+".join(re.escape(part) for part in name.split())
            text = re.sub(r"(?<![A-Za-z0-9])" + pattern + r"(?![A-Za-z0-9])", "[a name from the reference]", text, flags=re.I)
    return text


def from_reference(reference_id, fields: dict, brief: str, designs, match: str = "inspired", seen_text=None):
    """(fields, brief, extra cannot_match, the origin's reference record) for a pack made from a reference report. Raises
    ValueError when a name, summary or cast name carries a name over from the reference."""
    from core import style_reference
    if match not in style_reference.MATCHES:
        raise ValueError("match: choose inspired (the default) or exact.")
    report = style_reference.get(reference_id)                    # this account's reports only
    measured, matched, ref_limits = style_reference.map_fields(report)
    style_reference.remember_marks(report["id"], seen_text)
    names = style_reference.names_in(report, seen_text)
    texts = [fields.get("name"), fields.get("summary")] + [d.get("name") for d in designs or [] if isinstance(d, dict)]
    taken = style_reference.carried_over(texts, names)
    if taken:
        raise ValueError("names: " + ", ".join(taken) + " come from the reference (its speech, file name or on-screen text); "
                         "give the style and its characters our own names.")
    if designs:
        matched.append("characters, as close as the kits draw" if match == "exact" else "characters: original designs in the reference's treatment")
    brief = _scrub(brief or "A video style from a reference video.", names)
    brief = (brief + "\n\nFrom the reference video (measured by Kairos; " + ("matched as closely as the kits draw" if match == "exact"
             else "inspired by it, with original characters") + "):\n" + style_reference.measured_text(report))[:style_pack_store.BRIEF_LIMIT]
    record = {"id": report["id"], "match": match, "matched": matched, "notice": match == "exact"}
    return _under(measured, fields), brief, ref_limits, record, names


def check_final(names, data, characters=True) -> None:
    """Refuse a pack, as it will be saved, that carries a name from the reference (second review, 2026-11-14): its name,
    summary and director brief, and the name of every character in its cast, the ones it already had included. Checked on
    the merged pack, so an update that leaves a field out cannot keep a forbidden value."""
    from core import style_reference
    if not names:
        return
    fields = [("name", data.get("name")), ("summary", data.get("summary")), ("director brief", data.get("director_brief"))]
    if characters:
        for entry in data.get("characters") or []:
            try:
                fields.append(("a character's name", character_store.spec(entry["character"], entry["version"])["name"]))
            except LookupError:
                continue
    for label, text in fields:
        taken = style_reference.carried_over([text], names)
        if taken:
            raise ValueError(f"names: the style's {label} carries " + ", ".join(taken) + " from the reference (its speech, file "
                             "name or on-screen text); give it our own words" + (", or a new brief" if label == "director brief"
                                                                                  else "") + ".")


def propose(fields: dict, brief: str = "", designs=None, reported=None, pack_id=None, duplicate_of=None, note: str = "",
            by: str = "", reference=None, match: str = "inspired", seen_text=None, exact_requested: bool = False) -> tuple[dict, list[str]]:
    """A draft pack from a chat: new from a brief (the model turned it into `fields`), a duplicate of a pack with changes,
    or a new version of one. `designs` is an optional flat cast (made as draft characters, replacing the cast) and
    `reported` the model's own cannot_match list. `reference` is a reference report id (core/style_reference.py) whose
    measurements go under the fields, with `match` inspired or exact (the caller checks the person asked for exact).
    Returns (the pack's meta, what no kit can draw). Never approves."""
    brief = (brief or "").strip()
    fields = {k: v for k, v in (fields or {}).items() if k in FIELDS}
    record, extra, asked_for, names, held = None, [], brief, set(), []
    if exact_requested:
        # Never made here (third review, 2026-11-14): the version is made inspired with original characters, and the cast
        # drawn close to the reference waits for the person's own choice in the app (style_pack_store.request_exact).
        if not reference:
            raise ValueError("match: exact needs a reference (style_reference first).")
        held, designs, match = cast_designs(designs), None, "inspired"
    if reference:
        fields, brief, extra, record, names = from_reference(reference, fields, brief, designs, match, seen_text)
    # A change to a pack made from a reference is held to that reference's names and marks, with or without `reference`
    # in this call (third review, 2026-11-14).
    from core import style_reference
    for existing in (pack_id, duplicate_of):
        if existing:
            names = names | style_reference.pack_names(style_pack_store.get(existing))
    if names and not reference:
        taken = style_reference.carried_over([fields.get("name"), fields.get("summary")]
                                             + [d.get("name") for d in designs or [] if isinstance(d, dict)], names)
        if taken:
            raise ValueError("names: " + ", ".join(taken) + " come from the reference this style was made from; give the "
                             "style and its characters our own names.")
        if brief:
            brief = _scrub(brief, names)
    found = list(dict.fromkeys(limits(asked_for, reported) + extra))[:10]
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
        base = {**fields, **({"director_brief": brief} if brief else {})}
        # The pack as it will be saved is checked before any character is made (a new cast is checked as designs).
        check_final(names, style_pack_store.merged(current, base), characters=not cast)
        changes = with_cast(base, current)
        meta = style_pack_store.new_version(pack_id, changes, by=by, note=note, reference=record)
    elif duplicate_of:
        source = style_pack_store.get(duplicate_of)
        source_spec = style_pack_store.spec(duplicate_of, style_pack_store.latest(source)["version"])
        name = fields.pop("name", "")
        base = {**fields, **({"director_brief": brief} if brief else {})}
        check_final(names, style_pack_store.merged(source_spec, {**base, "name": (name or f"{source_spec['name'][:52]} copy").strip()}),
                    characters=not cast)
        meta = style_pack_store.duplicate(duplicate_of, name=name, by=by)
        current = style_pack_store.spec(meta["id"], 1)
        changes = with_cast(base, current)
        if changes:
            meta = style_pack_store.new_version(meta["id"], changes, by=by, note=note, reference=record)
    else:
        if not brief:
            raise ValueError("brief: a new pack starts from a written brief, or duplicate_of an existing pack.")
        if cast:
            fields.setdefault("base", "flat-2d")
        if record:
            # A reference's look is drawn in scenes with flat people and no outlines, unless the model says otherwise.
            fields.setdefault("base", "flat-2d")
            if fields["base"] == "flat-2d":
                fields["look"] = {"outline": 0, **(fields.get("look") or {})}
        draft = from_fields(brief, fields)
        check_final(names, draft, characters=not cast)
        data = make_cast(draft, cast, by)
        data = style_pack_store.default_cast(data, by=by)
        check_final(names, data)
        origin = {"kind": "reference" if record else "brief", "from": by, "brief": brief, "cannot_match": found}
        if record:
            origin["reference"] = record
        meta = style_pack_store.create(data, by=by, note=note or ("From a reference video." if record else "From a brief."), origin=origin)
    if exact_requested:
        meta = style_pack_store.request_exact(meta["id"], style_pack_store.latest(meta)["version"], reference, held, by=by)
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
                   "detail, pants, shoes, shoe_style sneakers|boots, eyes} (hair_style also afro|ponytail|spiky|bob); robot {shell, belly, screen, "
                   "glow, joints, feet}; hex colours; optional shape (optional, to follow a reference closely): a person {head_shape pill|round|oval|square, head_size 0.8-1.4, eye_style dot|oval|none, nose_style dot|line|round|none, mouth_style curve|wide|small, top_cut regular|boxy|fitted, bottom_style pants|shorts|skirt, limb_thickness 0.6-1.6, hand_style mitten|round}, a robot {head_shape box|round|dome, head_size, eye_style pill|dot|bar|none, mouth_style glow|grille|none, antenna ball|none|twin, body_shape rounded|box|barrel, limb_thickness, hand_style mitten|claw|round}}. Use with look.outline 0 for no outlines. Design from the "
                   "person's references in our own design (or, when they asked to match a reference exactly, as close to it as the kit draws).",
    "items": {"type": "object"}}
LIMITS_SCHEMA = {"type": "array", "maxItems": 10, "items": {"type": "string", "maxLength": 200},
                 "description": "Plain sentences naming what the brief or the references ask for that the kits cannot draw "
                                "(photo-real people, AI images, furnished interiors, effects the renderer lacks); [] when all fits"}

# A reference video's report and how closely to follow it (Reference Video Styles unit 2): style_propose and the Content
# Studio team's propose tool.
REFERENCE_SCHEMA = {
    "reference": {"type": "string", "description": "A reference report id from style_reference: its measured palette, pacing, captions, camera, "
                                "transitions and sound go under your own fields"},
    "match": {"type": "string", "enum": ["inspired", "exact"],
              "description": "inspired (default): the reference's treatment with original characters. exact: when the person asks to "
                             "match it exactly, 1 to 1 or closely; requests it (give the cast drawn as close as the kits allow), and the "
                             "person chooses in the app; until then the style is inspired"},
    "seen_text": {"type": "array", "maxItems": 20, "items": {"type": "string", "maxLength": 120},
                  "description": "Names, logos, watermarks, channel marks and on-screen text you read in the reference's keyframes, so "
                                 "Kairos keeps every one of them out of the style"}}
