"""What the style chosen on New video does to the video that is made (Studio's creation drafts, tabs/studio/drafts.py).

Each choice sets the project's fields and goes to the Studio chat and to the shot plan as words:

- **Saved** (core/style_pack_store.py): its look, music, voice and captions, as in a video made in a chat; its shots as
  words. The pinned version (style_pack) holds the render to it. Its sample's cast stays with the style.
- **Built in** (core/style_packs.py BUILT_IN): the two illustrated styles set the project's `style_preset`, look and music,
  as a video made in a chat does (core/video_tools.py). The others have no project field, their pictures come from the
  kinds of shot, so the style and its direction go to the Studio chat and to the shot plan as words.
- **From a reference** the person uploaded, only the traits they left switched on ("What to take"): colour picks the
  nearest of the account's own looks, sound the music's mood and volume, captions and pace the narration. Camera moves,
  transitions, shot lengths and the measured colours go to the chat and the plan as words. A style of exact colours is a
  style pack, which the person approves from its sample (Content > Styles); nothing here approves one.

A picked style wins where a reference speaks too. Only the style's name, numbers and names reach the words: never text read from the video.
"""
from __future__ import annotations

import re

PLANNED_KINDS_ONLY = "motion-type"      # the one built-in style whose shots the shot plan can lay out itself


def _rgb(value):
    value = str(value or "").strip().lstrip("#")
    if len(value) == 3:
        value = "".join(c * 2 for c in value)
    try:
        return [int(value[i:i + 2], 16) for i in (0, 2, 4)] if len(value) == 6 else None
    except ValueError:
        return None


def _apart(a, b) -> float:
    """How different two colours look (the "redmean" distance), 0 to about 765."""
    red = (a[0] + b[0]) / 2
    r, g, b_ = (x - y for x, y in zip(a, b))
    return ((2 + red / 256) * r * r + 4 * g * g + (2 + (255 - red) / 256) * b_ * b_) ** .5


def nearest_look(colours: list, looks: list) -> str | None:
    """The look whose background is nearest the video's largest colour and whose accent is nearest its strongest one.
    `colours`: [{hex, share}]; `looks`: [{id, bg, accent}]."""
    seen = [(c.get("share") or 0, _rgb(c.get("hex"))) for c in colours or []]
    seen = [(share, rgb) for share, rgb in seen if rgb]
    if not seen:
        return None
    ground = max(seen, key=lambda c: c[0])[1]
    strong = max((rgb for _, rgb in seen), key=lambda c: max(c) - min(c))
    ranked = [(_apart(ground, bg) + .5 * _apart(strong, accent), look["id"]) for look in looks
              if (bg := _rgb(look.get("bg"))) and (accent := _rgb(look.get("accent")))]
    return min(ranked)[1] if ranked else None


def _built_in(pack_id) -> dict:
    from core import style_packs
    pack = style_packs.BUILT_IN.get(pack_id)
    if not pack or not pack.get("available"):
        raise ValueError("style: that built-in style is not available. Choose another.")
    preset = style_packs.SCENE_PRESETS.get(pack_id)
    project = {"style_preset": pack_id, "look": preset["look"], "music": {"mood": preset["mood"], "volume": .18}} if preset else {}
    words = [f"Style for this video, chosen by the person: {pack['name']} (built in, style_pack {pack_id}).", pack["note"]]
    if preset:
        words.append(preset["direction"])
    note = None if pack_id == PLANNED_KINDS_ONLY else (
        f"This plan lays out words and pictures. For {pack['name']}'s own drawn scenes, ask for them in the Studio chat once the plan is in the project.")
    return {"project": project, "brief": "\n".join(words), "plan_note": note, "shots": pack_id}


def _saved(pack_id, version) -> dict:
    from core import style_pack_store
    data = style_pack_store.spec(pack_id, version)
    project = {k: v for k, v in style_pack_store.video_defaults(data).items() if k in ("look", "music", "narration")}
    scenes, pacing, music = data["scenes"], data["pacing"], data["music"]
    words = [f"Style for this video, chosen by the person: {data['name']} (saved, style_pack {pack_id} version {version}). The video has its look, music, voice and captions already.",
             "Camera, only: " + ", ".join(scenes["cameras"]) + ".", "Transitions, only: " + ", ".join(scenes["transitions"]) + ".",
             "Shots last {:g} to {:g} seconds; the first at most {:g}. Narration at about {:g} words a second.".format(*pacing["shot_seconds"], pacing["hook_seconds"], pacing["words_per_second"]),
             f"Music: {music['mood']}." if music["volume"] else "No music."]
    note = None if data["base"] == PLANNED_KINDS_ONLY else (
        f"This plan lays out words and pictures. For {data['name']}'s own drawn scenes, ask for them in the Studio chat once the plan is in the project.")
    return {"project": project, "brief": "\n".join(words), "plan_note": note, "shots": data["base"]}


def _from_reference(report_id, take, looks) -> dict:
    from core import style_reference, style_traits
    report = style_reference.get(report_id)
    chosen = style_traits.select(report, take)
    fields, on, project, words = chosen["fields"], chosen["on"], {}, []
    colours = (report.get("palette") or {}).get("colours") or []
    if on["colour"] and colours:
        look = nearest_look(colours, looks)
        if look:
            project["look"] = look
        words.append("Colours: " + ", ".join(c["hex"] for c in colours[:6] if _rgb(c.get("hex"))) + ".")
    if on["sound"] and fields.get("music"):
        project["music"] = dict(fields["music"])
        words.append(f"Music: {fields['music']['mood']}." if fields["music"]["volume"] else "No music.")
    narration = {}
    if on["captions"] and "captions" in fields:
        narration["captions"] = bool(fields["captions"].get("on", True))
        words.append("Captions on." if narration["captions"] else "No captions.")
    pacing = fields.get("pacing") or {}
    if (fields.get("voice") or {}).get("speed"):
        narration["speed"] = fields["voice"]["speed"]
    if narration:
        project["narration"] = narration
    if pacing.get("shot_seconds"):
        words.append("Most shots last {:g} to {:g} seconds; the first at most {:g}.".format(*pacing["shot_seconds"], pacing["hook_seconds"]))
    if pacing.get("words_per_second"):
        words.append(f"Narration at about {pacing['words_per_second']:g} words a second.")
    scenes = fields.get("scenes") or {}
    if scenes.get("cameras"):
        words.append("Camera, only: " + ", ".join(scenes["cameras"]) + ".")
    if scenes.get("transitions"):
        words.append("Transitions, only: " + ", ".join(scenes["transitions"]) + ".")
    left = [t for t in style_traits.TRAITS if not on[t]]
    if left:
        words.append("Take nothing else from it: its " + ", ".join(left) + " are left out on purpose.")
    if not words:
        return {}
    return {"project": project, "brief": "Style measured from the person's reference video:\n" + "\n".join("- " + w for w in words)}


_STYLE = r"(?:style|look|stil|estilo|stile)"
# A refusing word anywhere in the clause that names the style: "it should not look like the X style", "I'm tired of the X style". The
# clause may mean something else by it ("no words in the X style"); then nothing is picked here and the model weighs the words.
_REFUSED = re.compile(r"\b(?:not|no|never|cannot|without|avoid|anything but|instead of|rather than|unlike|except|dont|\w+n['\u2019]t|tired of|sick of|fed up|"
                      r"bored (?:of|with|by)|enough of|hates?|dislikes?|stop|skip|leave out|nicht|nie|niemals|kein\w*|ohne|statt|satt)\b", re.I)
_CLAUSE = re.compile(r"[.,;:!?\n]|\s[-\u2013\u2014]\s|(?<!anything )\bbut\b|\bsondern\b|\baber\b", re.I)


def _clause(text, found) -> str:
    """What stands around a found style in its own clause."""
    before, after = _CLAUSE.split(text[:found.start()])[-1], _CLAUSE.split(text[found.end():])[0]
    return before + " \n " + after


def _styles() -> list:
    """(the choice New video would hold, its name) for every style that can be picked."""
    from core import style_pack_store, style_packs
    rows = [({"kind": "builtin", "pack_id": k}, v["name"]) for k, v in style_packs.BUILT_IN.items() if v.get("available")]
    for meta in style_pack_store.list_all():
        version = style_pack_store.approved_version(meta)
        if version:
            rows.append(({"kind": "saved", "pack_id": meta["id"], "version": version}, meta["name"]))
    return rows


def named(idea) -> dict | None:
    """A style the idea names with the word style or look beside its name ("in the Crayon Explainers style", "in the style of Crayon
    Explainers"). The name alone is not enough: "a cinematic film about rain" picks nothing, and neither does a style it refuses."""
    found, text = [], str(idea or "")
    for choice, name in _styles():
        word = r"[\"'\u201c\u2018]?" + re.escape(name) + r"[\"'\u201d\u2019]?"
        beside = rf"(?<!\w)(?:{word}\s+{_STYLE}(?!\w)(?!\s+at\b)|{_STYLE}\s*:?\s+(?:(?:of|is|should be|must be|von|de|di)\s+)?(?:the\s+)?{word}(?!\w))"
        if any(not _REFUSED.search(_clause(text, m)) for m in re.finditer(beside, text, re.I)):
            found.append(choice)
    return found[0] if len(found) == 1 else None             # two named styles are for the model to weigh


def over(style, idea) -> dict | None:
    """The style tile the person pressed against another style their idea names: the tile counts. {words: for whoever plans, draws or
    changes the film, note: what the plan says}; None when nothing speaks against the choice."""
    kind, other = (style or {}).get("kind", "auto"), named(idea)
    if kind == "auto" or not other or (other["kind"], other["pack_id"]) == (kind, style.get("pack_id")):
        return None
    names = {(c["kind"], c["pack_id"]): name for c, name in _styles()}
    left, mine = names[other["kind"], other["pack_id"]], names.get((kind, style.get("pack_id")))
    picked = "Free: no style" if kind == "free" else mine or ("the look of their reference" if kind == "reference" else "a saved style")
    said = ("You pressed Free, so this film follows no style." if kind == "free" else
            f"You picked {mine or ('the look of your reference' if kind == 'reference' else 'a saved style')}, so this film follows that.")
    return {"words": f"The idea names the {left} style, but the person chose {picked}. That choice counts: leave {left} aside and take nothing from it.",
            "note": f"{said} The {left} style in your idea was left aside."}


def resolve(style: dict, references, looks, own=False) -> dict:
    """{project: fields for the new project, brief: words for the chat and the plan, plan_note, notes: what to tell the
    person}. `looks()` lists the account's looks as {id, bg, accent}. `own`: with no style picked the film has its own direction
    (core/video_direction.py), and with "free" nothing of ours is said about it at all. ValueError: the choice cannot be used at all."""
    style = style or {}
    kind = style.get("kind", "auto")
    out = {"project": {}, "brief": "", "plan_note": None, "notes": []}
    read = [r for r in references or [] if r.get("kind") == "file" and r.get("report_id")]
    report_id, take = style.get("report_id") if kind == "reference" else None, style.get("take")
    if kind == "reference" and not report_id and not read:
        raise ValueError("style: the reference has not been read yet. Wait until it is, or choose another style.")
    if not report_id and read:
        report_id = read[0]["report_id"]
    if take is None:
        take = next((r.get("take") for r in read if r["report_id"] == report_id), None)
    parts = []
    if report_id:
        try:
            parts.append(_from_reference(report_id, take, looks()))
        except LookupError:
            if kind == "reference":
                raise ValueError("style: that reference is no longer here. Add the video again.") from None
            out["notes"].append("The reference video's style could not be used: what was read from it is gone.")
    if kind == "builtin":
        parts.append(_built_in(style.get("pack_id")))
    if kind == "saved":
        parts.append(_saved(style.get("pack_id"), style.get("version")))
    for part in parts:                                       # the picked style last: it wins
        out["project"].update(part.get("project") or {})
        out["plan_note"] = part.get("plan_note") or out["plan_note"]
        if own and part.get("shots"):
            out["shots"] = part["shots"]                     # the plan may use the style's own kind of shot (core/video_style_shots.py)
            if out["plan_note"]:                             # said only when the model could not plan with them
                out["plan_note"] = ("Words and pictures only: this plan has none of the picked style's own drawn scenes, because the model did not plan them in a form that can be made. "
                                    "Plan again or choose another model before you make the film, or ask for the scenes in the Studio chat.")
    out["brief"] = "\n\n".join(p["brief"] for p in reversed(parts) if p.get("brief"))
    if own and (kind == "free" or kind == "auto" and not parts):
        out["project"] = {"look": "own", "direction": {"way": "free" if kind == "free" else "own"}}
    return out
