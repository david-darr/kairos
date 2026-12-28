"""A picked style's own kind of shot in a shot plan (Studio Create, with host feature studio_free_direction).

The planner (core/video_storyboard.py) knew only the plain kinds, so a film with a style of drawn scenes was planned as words
and pictures. For a built-in style, or a saved one based on it, offer() adds the style's own kind, told in the same words a
chat gets (core/video_tools.py SCENES); cast() turns the plan's named characters into the project's own, as a new video does.
"""
import copy
import re

from core.video_illustrated import ROLES

KINDS = {"crayon-explainers": "scene", "illustrated-stories": "scene", "flat-2d": "scene", "glossy-3d": "stage", "voxel-3d": "voxel",
         "block-classic": "story", "world-25d": "world", "cinematic-film": "shot"}
_START = {"scene": "Pack A: ", "stage": "Pack B (", "voxel": "Pack C (", "story": "Pack C classic, ", "world": "The 2.5D World pack (", "shot": "Cinematic film ("}
CAST = ("Its characters: give the plan \"cast\": [{\"character\": a role key such as messenger, \"design\": {name, form, family, outfit, shape}}] and use the same "
        "role key in each shot's cast. Give every film its own characters. ")


def _words(kind) -> str:
    from core import video_tools
    text = video_tools.SCENES
    starts = sorted(text.index(s) for s in _START.values())
    at = text.index(_START[kind])
    # The palette is the film's, and the style brings it; a planned shot has no such field.
    return re.sub(r"Set palette \([^)]*\)\.\s*", "", text[at:next((s for s in starts if s > at), len(text))].strip())


# A hand-drawn style as a page a model draws whole (core/video_author.py): its line, its people, its movement. The colours come from the style.
DRAWN_AS = {
    "crayon-explainers": "Everything is drawn by hand with wax crayon on warm paper: thick, slightly shaky lines whose edge crumbles, areas filled with visible strokes that overlap and leave "
                         "paper showing, the paper's own grain through every colour, and lines that redraw themselves a few times a second as in a hand-made film. Never clean flat shapes. "
                         "Its people are round-headed stick figures with a few plain features and held, readable expressions, new ones for every film and the same ones through it; its places are "
                         "muted streets, rooms, coasts or whatever the subject needs; explanations are paper cutaways and drawn diagrams of the real thing, never a stock symbol in its place. "
                         "One purposeful gesture at a time, calm framing. Words are lettered in the picture beside what they name, never over a face, and never in a box.",
    "illustrated-stories": "Everything is an ink and gouache illustration: dark outlines of living width, two or three painted tones with soft shading on every form, layered places with light and depth. "
                           "Its people are ink-outlined figures with deliberate gestures and clear faces, new ones for every film and the same ones through it. Steady framing, wide, medium and close. "
                           "Diagrams are drawn in the same hand, of the real thing and never a stock symbol. Words are lettered in the picture beside what they name, never over a face, and never in a box.",
}
FACES = {"nordic": "Outfit", "nocturne": "DM Serif Display, with DM Sans for small words"}


def drawn_words(style) -> str:
    """The picked hand-drawn style, told to whoever draws a shot of it or looks at one. "" for the others."""
    if style not in DRAWN_AS:
        return ""
    from core import style_packs
    preset = style_packs.SCENE_PRESETS[style]
    colours = ", ".join(f"{k} {' to '.join(v) if isinstance(v, list) else v}" for k, v in preset["render_look"]["palette"].items())
    return (f"The person picked the style {style_packs.BUILT_IN[style]['name']}: the film is that, in every shot. {DRAWN_AS[style]} Its colours: {colours}. "
            f"The film's own typeface is {FACES[preset['look']]}, for words that are not lettered by hand.")


def offer(style, aspects, draws=False) -> dict | None:
    """{kind, alone, words} for the style, or None when its shots are the plain ones. A Story Short is 9:16 only, so in another
    shape Classic block draws its world as voxel shots. `draws`: the model can draw a page, so a hand-drawn style is drawn whole."""
    kind = KINDS.get(style)
    if not kind:
        return None
    if draws and style in DRAWN_AS:
        words = (drawn_words(style) + " Make nearly the whole film with shots of kind drawn: you draw each one afterwards, whole, as a page of its own. It takes any length; text is only its name in the "
                 "plan; action (300 characters) says what is seen from its first moment to how it hands over, with the few words that stand in the picture. Name the same people in each action. "
                 "Where the style's description speaks of scene beats, settings, props or a cast, that is another way of making it: draw it instead, and give no cast in the plan.")
        return {"kind": "drawn", "alone": False, "words": words, "roles": ()}
    classic = kind == "story" and list(aspects) != ["9:16"]
    kind = "voxel" if classic else kind
    from core import style_packs
    own_cast = style in style_packs.SCENE_PRESETS
    words = (f"The picked style draws its own shots: kind {kind}, with a field {kind} beside text, seconds and say. "
             + ("Every shot of this film is one. " if kind == "story" else "Make most of the film with them and use the other kinds between them where they say more. ")
             + ("Give each voxel the look classic, and its characters the form block. " if classic else "")
             + ("" if kind == "shot" else "The roles lead, support and extra are cast for you: name them in a shot's cast and give no cast in the plan. " if own_cast else CAST)
             + _words(kind))
    return {"kind": kind, "alone": kind == "story", "words": words, "roles": ROLES if own_cast else ()}


def too_few(shots, offered) -> list[str]:
    """A picked style is what the film looks like: plain words are the exception in it, one of them or fewer than half the shots."""
    kind, own = offered["kind"], sum(s.get("kind") == offered["kind"] for s in shots)
    if not shots or own and (own >= len(shots) - 1 or own * 2 > len(shots)):
        return []
    return [f"shots: the person picked this style for its drawn shots, and only {own} of {len(shots)} shots {'is' if own == 1 else 'are'} a {kind}. Make most of them kind {kind}."]


def unknown(shot, plan, offered) -> list[str]:
    """The role keys a shot casts that the plan does not design."""
    if shot["kind"] == "drawn":
        return []
    named = {c.get("character") for c in plan.get("cast") or [] if isinstance(c, dict)} | set(offered["roles"])
    members = shot[shot["kind"]].get("cast")
    asked = [m.get("character") for m in members if isinstance(m, dict)] if isinstance(members, list) else []
    return sorted({str(x) for x in [*asked, *([shot["speaker"]] if shot["kind"] == "story" and "speaker" in shot else [])]} - {str(x) for x in named})


def beat_fields(shot) -> dict:
    """The style's own fields of one planned shot, as the beat holds them."""
    kind = shot["kind"]
    out = {kind: copy.deepcopy(shot[kind])}
    if kind == "shot":
        out["shot"]["seconds"] = shot["seconds"]
    elif kind == "story":
        out.update({k: shot[k] for k in ("speaker", "flashback", "gap") if k in shot})
        if not shot.get("say"):
            out["hold"] = min(4, max(.4, shot["seconds"]))
    return out


def cast(project, beats, named) -> tuple[list, list]:
    """(beats, cast) with the plan's role keys made into project characters."""
    from core import style_packs, video_store
    if any(b["kind"] == "drawn" for b in beats):
        return beats, None              # who is in it is drawn, not cast
    named = copy.deepcopy(named or [])
    if project.get("style_preset") in style_packs.SCENE_PRESETS:
        from core.video_illustrated import episode_cast
        beats, named = episode_cast(project["id"], project["title"], copy.deepcopy(beats), named, preset=project["style_preset"])
    return video_store._new_cast(beats, named)
