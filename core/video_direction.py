"""How a Studio film is directed, kept with the film as `direction` (host feature `studio_free_direction`).

- no `direction`: as before; a look, a built-in style or a saved style carries it.
- `{way: "own"}`: nobody named a style. The model invents the direction from the subject and writes it down (`idea`) before it
  makes a shot. Kairos's looks and styles are offers it may ask for (creative_direction), never a frame it fills.
- `{way: "free"}`: the person asked for freedom. Nothing of ours steers it: no list, look, palette, example or shape is sent.

In both, nothing is filled in silently: a film without a chosen music has none, without a chosen colour it is black on white, and the
engine adds no ornament of its own (static/motion/engine.js `plain`). What the model does choose, it may choose freely: `colours`
{bg, text, accent} and `type`, one of the typefaces Kairos ships, for the engine's own kinds of shot; a drawn shot
(core/video_drawn.py) brings everything itself. Craft and safety are not taste and hold in every film.
"""
from __future__ import annotations

import re

from core import design_looks, design_systems, host_features

FEATURE = "studio_free_direction"
WAYS = ("own", "free")
LOOK = "own"                # `look` of a film that has none of ours
FIELDS = ("way", "idea", "colours", "type")
COLOURS = ("bg", "text", "accent")
MAX_IDEA = 1500
SILENT = {"mood": "calm", "volume": 0}
_HEX = re.compile(r"#[0-9a-fA-F]{6}")


def on() -> bool:
    return host_features.enabled(FEATURE)


def way(project) -> str | None:
    return (project.get("direction") or {}).get("way")


def _kept(video_id) -> bool:
    from core import video_store
    return video_store.held(video_id, lambda film: bool(film.get("direction")))


def validate(project) -> None:
    """Check `direction` and leave out what nobody chose. A film that has one keeps it when the feature is off."""
    from core.video_store import _error, _text
    d = project.get("direction")
    if d is None:
        project.pop("direction", None)
        if project.get("look") == LOOK:
            _error("look", "use a look id from creative_direction.")
        return
    if not on() and not _kept(project["id"]):
        _error("direction", "unknown project field.")
    if not isinstance(d, dict):
        _error("direction", "give {way, idea}.")
    for key in d.keys() - set(FIELDS):
        _error("direction." + key, "unknown field; use " + ", ".join(FIELDS) + ".")
    if d.get("way") not in WAYS:
        _error("direction.way", "choose own or free; a film with a picked style has no direction.")
    if "idea" in d:
        _text(d["idea"], "direction.idea", MAX_IDEA, False)
    colours = d.get("colours")
    if colours is not None and (not isinstance(colours, dict) or set(colours) - set(COLOURS) or not {"bg", "text"} <= set(colours)
                                or any(not isinstance(v, str) or not _HEX.fullmatch(v) for v in colours.values())):
        _error("direction.colours", "give bg and text, and accent if there is one, as #rrggbb.")
    if "type" in d and d["type"] not in families():
        _error("direction.type", "choose one of the typefaces: " + ", ".join(families()) + ".")
    if project.get("look") not in (None, LOOK) or project.get("style_pack") or project.get("style_preset"):
        _error("direction", "a film with a picked look or style has none; leave one of them out.")
    project.setdefault("look", LOOK)
    project.setdefault("music", dict(SILENT))


def families() -> list[str]:
    return sorted(family for family, _ in design_looks.FAMILIES.values())


def _key(family) -> str | None:
    return next((key for key, (name, _) in design_looks.FAMILIES.items() if name == family), None)


def system(project) -> dict | None:
    """The colours and type the engine's own kinds of shot are drawn with: the film's look, or what its direction chose."""
    if project.get("look") != LOOK:
        return design_systems.get(project.get("look"))
    d = project.get("direction") or {}
    colours = {"bg": "#FFFFFF", "text": "#111111", **(d.get("colours") or {})}
    ink = colours["text"]
    dim = design_looks.readable(design_looks.mix(ink, colours["bg"], .3), colours["bg"])
    accent = colours.get("accent") or ink
    value = lambda kind, v: {"$type": kind, "$value": v}  # noqa: E731
    key = _key(d.get("type"))
    stack = design_looks._stack(key) if key else "system-ui, sans-serif"
    colour = {"bg": colours["bg"], "surface": colours["bg"], "text": ink, "text-dim": dim, "accent": accent, "accent-2": accent,
              "on-accent": design_looks.readable(colours["bg"], accent)}
    return {"id": LOOK, "name": "Its own", "tokens": {"color": {k: value("color", v) for k, v in colour.items()},
                                                    "font": {k: value("fontFamily", stack) for k in ("sans", "display")}}}


def _shipped(project) -> tuple:
    """(the bundled look that ships this film's own typeface, its files), or (None, [])."""
    key = _key((project.get("direction") or {}).get("type"))
    if not key:
        return None, []
    files = {alias for alias, *_ in design_looks._face_files(key)}
    for look in design_looks.load().values():
        mine = [f for f in design_looks.fonts(look) if f.get("file") in files]
        if mine:
            return look["id"], mine
    return None, []


def font_look(project) -> str:
    """Whose fonts the render window lets through: the film's look, or the one that ships its own typeface."""
    return project["look"] if project.get("look") != LOOK else _shipped(project)[0] or LOOK


def faces(project, base) -> str:
    """The @font-face rules for `system`, through the design-font route of a bundled look that ships the typeface."""
    if project.get("look") != LOOK:
        return design_systems.font_faces(design_systems.get(project["look"])["id"], base)
    look, mine = _shipped(project)
    return design_systems.font_faces(look, base, mine) if look else ""


def visible(project, owner, is_admin) -> bool:
    """May this account make a film with this look; a film with its own direction needs none."""
    return project.get("look") == LOOK and bool(project.get("direction")) or design_systems.visible(design_systems.get(project.get("look")), owner, is_admin)


_SKILL = re.compile(r"## Tool workflow.*?(?=^## Custom animation)", re.S | re.M)
_OWN_SKILL = """## Tool workflow (every model, no shell)

1. Call `video_create`; it says how a film's direction and its shots are given. A style the person named holds.
2. Draw the shots you make yourself with `video_draw_shot` and look at the stills it returns.
3. Call `video_preview` and look: words readable and inside the frame, nothing cut off, contrast, nothing stuck.
   Preview needs the Kairos desktop app; FFmpeg is only required for the final encode.
4. Mend with `video_edit` or `video_draw_shot`, and look again.
5. Call `video_render` for one aspect or `all`. Return the exact download link, loudness and outstanding notes the
   tool provides. Watch the final film with sound before claiming a full audiovisual review.
   Kairos finds FFmpeg at runtime and never installs it for the person.

`image_generate` adds no style to a picture for such a film: say in its prompt how the picture should look. `image_pattern` uses the
film's own colours. Put a photo's credit line on screen where the photo is used, or at the end. When the person asks for a change after the
video exists, change that video; do not start a new one unless they ask for it.

"""


def skill(text: str) -> str:
    """The bundled Motion video skill as a model reads it while films have their own direction: how the tools are used, without how our
    films usually go. A skill the person changed there is theirs and stays."""
    from pathlib import Path
    try:
        ours = _SKILL.search((Path(__file__).parents[1] / "skill_templates/motion-video/SKILL.md").read_text(encoding="utf-8"))
    except OSError:
        return text
    return text.replace(ours[0], _OWN_SKILL) if on() and ours else text


def check_asked(value) -> None:
    """The person's own words for a film whose shots a model draws, kept with it when their plan is applied: {idea, locks}."""
    from core.video_store import _text
    if not isinstance(value, dict) or set(value) - {"idea", "locks"}:
        raise ValueError("asked: give {idea, locks}, the person's own words.")
    _text(value.get("idea", ""), "asked.idea", 4000, False)
    locks = value.get("locks", [])
    if not isinstance(locks, list) or len(locks) > 12:
        raise ValueError("asked.locks: give at most 12 lines.")
    for i, line in enumerate(locks):
        _text(line, f"asked.locks[{i}]", 200, True)


def told(project) -> str:
    """What whoever draws, changes or judges a shot of this film has to know of it: the person's own words first, then the film's own
    direction or the hand-drawn style they picked. "" for a film that has neither."""
    from core import video_style_shots
    asked = project.get("asked") or {}
    own = [*([asked["idea"]] if asked.get("idea") else []), *("Keep exactly: " + line for line in asked.get("locks") or [])]
    drawn = any(b["kind"] == "drawn" for b in project["beats"])
    parts = [("What the person asked for, in their own words. It holds over everything after it: over the style's own colours, type and people wherever "
              "they name theirs, in every shot alike. Only what they ask for later goes before it.\n" + "\n".join("- " + x for x in own)) if own and drawn else "",
             brief(project) or (video_style_shots.drawn_words(project.get("style_preset")) if drawn else "")]
    return "\n".join(p for p in parts if p)


def brief(project) -> str:
    """The film's direction as words for a model that changes the film or looks at it. "" for a film without one."""
    d = project.get("direction") or {}
    if not d:
        return ""
    said = ("Nobody picked a style for this film: its direction is its own, found from its subject." if d["way"] == "own" else
            "The person asked for freedom: this film's direction is entirely its own.")
    return (said + (" As it was written down: " + d["idea"] if d.get("idea") else "")
            + " Hold it to that and to craft (words readable, nothing cut off, contrast, sound in time, nothing stuck, true claims), never to a house style or a usual shape of film.")
