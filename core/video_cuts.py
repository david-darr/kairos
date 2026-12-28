"""Which cut of a video each finished file shows, and what changed since (host feature studio_file_cuts).

A cut is a project version, as History numbers it. The number in a file's own name counts the renders of its format, so only
the record beside the files can say which cut it shows (video_store.mark_rendered for a master, mark_workprint for a
workprint). A MOV or WebM shows what the MP4 of its name shows, while that MP4 is there and is not newer.

A file is
- `current`: made from the video as it is now;
- `same`: made from an earlier cut that looks and sounds the same (changed and changed back, or only a name changed);
- `older`: made from an earlier cut that differs. `changed` says where; None when that cut is no longer in History;
- `unknown`: nothing says which cut it shows. It is never called current.

`filmed`: the numbers of the shots an AI camera filmed, in the cut the file shows; only where there are some, as the file itself
carries no mark.

Read only, and only about the project: a look's own fonts or colours changed outside the video are not seen here.
"""
from __future__ import annotations

import json
import re

from core import video_filmed, video_store

FILE = re.compile(r"(16-9|9-16|1-1)-([vw])[1-9][0-9]*\.(mp4|mov|webm|gif)")
NOTES = ("name", "direction")              # words about a shot for the person and Kip; the player draws neither
SPOKEN = ("say", "spoken")                 # a shot that differs only here differs in its narration
# Each other part that can change a finished file, in the order it is told. "aspects", "title" and "chapters" are left out:
# they change which files there are, a name, and the list for the description.
PARTS = (("look", ("look", "style_pack", "style_preset", "palette")), ("characters", ("cast",)), ("tempo", ("bpm",)),
         ("frame_rate", ("fps",)), ("renderer", ("renderer",)), ("music", ("music",)))
VOICE, CAPTIONS = ("voice", "speed"), ("captions", "caption_style")     # the two halves of a project's narration


def _plain(value) -> str:
    return json.dumps(value, sort_keys=True, ensure_ascii=False, default=str)


def _shot(beat, leave=()) -> str:
    return _plain({k: v for k, v in beat.items() if k not in NOTES and k not in leave})


def _layers(project, sound) -> str:
    """The clips over the picture, or the added sounds: what is hidden is not drawn, a track's name or lock changes nothing."""
    return _plain([track.get("clips") for track in project.get("tracks") or []
                   if (track.get("kind") == "audio") is sound and not track.get("hidden") and track.get("clips")])


def _checked(before, after):
    """Both as this Kairos would save them, so a cut saved before a default existed is not called different for that. One that
    today's rules refuse leaves both as they are."""
    try:
        return video_store.validate(before), video_store.validate(after)
    except (ValueError, KeyError, TypeError):
        return before, after


def changes(before: dict, after: dict) -> dict:
    """What differs in what the two cuts show and sound like: {shots, added, narration: shot numbers in `after`,
    removed: how many, order: bool, parts: names from PARTS, "overlays" and "sounds"}. All empty when nothing does."""
    before, after = _checked(before, after)
    old, new = {b["id"]: b for b in before["beats"]}, {b["id"]: b for b in after["beats"]}
    out = {"shots": [], "added": [], "narration": [], "removed": len([i for i in old if i not in new]), "order": False, "parts": []}
    for number, beat in enumerate(after["beats"], 1):
        if beat["id"] not in old:
            out["added"].append(number)
        elif _shot(old[beat["id"]]) != _shot(beat):
            out["narration" if _shot(old[beat["id"]], SPOKEN) == _shot(beat, SPOKEN) else "shots"].append(number)
    out["order"] = [i for i in old if i in new] != [i for i in new if i in old]
    for name, keys in PARTS:
        if _plain([before.get(k) for k in keys]) != _plain([after.get(k) for k in keys]):
            out["parts"].append(name)
    if any("say" in b for b in after["beats"]):
        for name, keys in (("voice", VOICE), ("captions", CAPTIONS)):
            if _plain([(before.get("narration") or {}).get(k) for k in keys]) != _plain([(after.get("narration") or {}).get(k) for k in keys]):
                out["parts"].append(name)
    if "voice" in out["parts"]:     # another voice speaks every line again; only the lines that say something else are named
        out["narration"] = [n for n in out["narration"] if old[after["beats"][n - 1]["id"]].get("say") != after["beats"][n - 1].get("say")]
    out["parts"] += [name for name, sound in (("overlays", False), ("sounds", True)) if _layers(before, sound) != _layers(after, sound)]
    return out


def differs(found: dict) -> bool:
    return any(found.values())


def _versions(video_id) -> dict:
    """{file name: the cut it shows} for the finished files on disk, None where nothing says so."""
    renders = video_store._folder(video_id) / "renders"
    files = {p.name: p for p in renders.iterdir() if p.is_file() and FILE.fullmatch(p.name)} if renders.is_dir() else {}
    known = {**video_store.rendered_versions(renders), **video_store.workprint_versions(renders)}
    out = {}
    for name, path in files.items():
        source = files.get(path.stem + ".mp4")
        made_from = source is not None and (source is path or path.stat().st_mtime_ns >= source.stat().st_mtime_ns)
        out[name] = known.get(path.stem + ".mp4") if made_from else None
    return out


def saved_name(title, file, cut) -> str:
    """The name a finished file is saved under: "Kairos launch 16x9 cut 3.mp4". Its own name when no cut is known."""
    match = re.fullmatch(r"(16-9|9-16|1-1)-([vw])[0-9]+\.(mp4|mov|webm|gif)", file)
    if not match or not cut:
        return file
    words = " ".join(re.sub(r'[\x00-\x1f<>:"/\\|?*]+', " ", str(title or "")).split())[:80].strip(" .") or "Video"
    return f"{words} {match[1].replace('-', 'x')} cut {cut}{' workprint' if match[2] == 'w' else ''}.{match[3]}"


def name_for(video_id, file) -> str:
    """saved_name of one file of a video, from the record beside it."""
    return saved_name(video_store.get(video_id).get("title"), file, _versions(video_id).get(file))


def cuts(video_id) -> dict:
    """{"now": this video's cut, "files": {name: {"cut", "state", "changed", "name"}}} for every finished file; `name` is what
    it is saved as."""
    now, compared, files, filmed = video_store.get(video_id), {}, {}, {}
    for name, version in sorted(_versions(video_id).items()):
        if version is not None and version not in compared:
            shown = now if version == now["version"] else video_store.revision(video_id, version)
            compared[version] = changes(shown, now) if shown else None
            filmed[version] = [n for n, beat in enumerate(shown["beats"], 1) if beat["kind"] == "drawn" and video_filmed.clip_of(beat)] if shown else []
        found = compared.get(version)
        state = ("unknown" if version is None or version > now["version"] else "current" if version == now["version"]
                 else "older" if found is None or differs(found) else "same")
        files[name] = {"cut": None if state == "unknown" else version, "state": state, "changed": found if state == "older" else None,
                       "name": saved_name(now.get("title"), name, None if state == "unknown" else version),
                       **({"filmed": filmed[version]} if state != "unknown" and filmed.get(version) else {})}
    return {"now": now["version"], "files": files}
