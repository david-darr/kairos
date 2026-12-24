"""Video-local casting and motion defaults for Illustrated Stories."""
from __future__ import annotations

import copy
import random
import re

from core import character_store, style_packs

ROLES = ("lead", "support", "extra")
OUTFITS = (
    ("#ac4035", "#752b26"), ("#e8d8b8", "#ad9981"), ("#48756a", "#2b534d"),
    ("#5d6f9a", "#374766"), ("#c3854d", "#8c5234"), ("#825978", "#593b57"),
)
HAIR = ("#4b372e", "#362b28", "#76503a", "#996844")
HAIRSTYLES = ("curly", "short", "long", "side", "bun", "tuft")
# The story's own people are role figures (flat people are retired, 2026-12-08): everyday roles in plain clothes.
EVERYDAY = (("citizen", "shirt"), ("teacher", "cardigan"), ("office", "suit"))


def mascot_pin(value):
    """Resolve a saved channel mascot to the approved 2D library version it names (a 2D mascot or a role figure)."""
    match = re.fullmatch(r"([a-f0-9]{12}):([1-9][0-9]{0,3})", value or "")
    if not match:
        raise ValueError("Choose an approved 2D mascot version.")
    character, version = match[1], int(match[2])
    if not character_store.is_approved(character, version):
        raise ValueError("Choose an approved 2D mascot version.")
    spec = character_store.spec(character, version)
    if character_store.form_of(spec) not in ("role", "2d"):
        raise ValueError("Illustrated Stories uses 2D mascots.")
    return {"character": character, "version": version}


def mascot_options():
    options = []
    for meta in character_store.list_all():
        for item in meta["versions"]:
            if item["status"] != "approved":
                continue
            version = item["version"]
            try:
                design = character_store.spec(meta["id"], version)
            except LookupError:
                continue
            if character_store.form_of(design) in ("role", "2d"):
                options.append({"id": meta["id"], "name": meta["name"], "version": version})
    return options


def episode_cast(video_id, title, beats, library=None, *, preset=style_packs.ILLUSTRATED):
    """Prepare scene roles before the store assigns their project-local IDs."""
    beats = copy.deepcopy(beats)
    library = [] if library is None else library
    if not isinstance(library, list) or len(library) > len(ROLES):
        raise ValueError("cast: choose up to three recurring library characters.")
    for pin in library:
        if (not isinstance(pin, dict) or set(pin) != {"character", "version"}
                or not character_store.is_approved(pin["character"], pin["version"])):
            raise ValueError("cast: recurring characters need an approved library version.")
    recurring = {role: pin["character"] for role, pin in zip(ROLES, library)}
    used = set()
    for beat in beats if isinstance(beats, list) else []:
        if not isinstance(beat, dict):
            continue
        beat["camera"] = "still"
        beat["transition"] = "cut"
        if beat.get("kind") != "scene" or not isinstance(beat.get("scene"), dict):
            continue
        scene = beat["scene"]
        default = [] if scene.get("setting") == "paper" else [{"character": "lead", "speaking": bool(beat.get("say"))}]
        members = scene.setdefault("cast", default)
        for member in members if isinstance(members, list) else []:
            role = member.get("character") if isinstance(member, dict) else None
            if role in ROLES:
                used.add(role)
                member["character"] = recurring.get(role, role)
    randomizer = random.Random(f"{video_id}:{title}")
    clothes = randomizer.sample(OUTFITS, len(ROLES))
    hair_styles = randomizer.sample(HAIRSTYLES, len(ROLES))
    skin = random.Random(video_id).sample(("#f5dbb5", "#bd8b66", "#e4b898", "#f7e7d5", "#996a50"), len(ROLES))
    cast = list(library)
    for i, role in enumerate(ROLES):
        if role in used and role not in recurring:
            main, shade = clothes[i]
            kind, costume = EVERYDAY[i]
            cast.append({"character": role, "design": {
                "name": role.title(), "form": "role", "family": character_store.FAMILIES[i], "role": kind,
                "build": ("average", "slim", "round")[i], "outline": 9,
                "outfit": {"skin": skin[i] if preset == style_packs.CRAYON else "#fffaf2",
                           "hair": randomizer.choice(HAIR), "hair_style": hair_styles[i], "costume": costume,
                           "top": main, "detail": shade, "pants": "#82674b", "shoes": "#493831",
                           "eyes": "#29201c", "prop": "none"},
            }})
    return beats, cast
