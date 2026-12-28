"""What a Studio change may touch: this shot, a selected range, or the whole film (2.4.0, Studio change set E).

The person picks the scope with the request. The model's operations are tried on a copy as before
(core/video_agent.py); this module then checks every changed item against the scope. A change outside it fails
the run and saves nothing, naming what it would have touched. A whole-film change never saves on its own: it waits
for the person's Apply with a review of the timing, the changed shots, new pictures and the render estimate.

Behind the host feature `studio_scoped_edits`; with it off, a request has no scope and behaves as in 2.3.
"""
from core import video_store, video_tracks

KINDS = ("shot", "range", "film")


def _times(project) -> dict:
    out, at = {}, 0.
    for b in project["beats"]:
        seconds = video_store.beat_seconds(b, project.get("bpm", 120))
        out[b["id"]] = (at, at + seconds)
        at += seconds
    return out


def resolve(project, kind, selection) -> dict:
    """The scope as stored on the run: kind, the beat ids inside it and its time span. A shot or range scope needs
    something selected, so the scope is never wider than what the person pointed at."""
    if kind not in KINDS:
        raise ValueError("scope: choose shot, range or film.")
    if kind == "film":
        return {"kind": "film"}
    selection = selection if isinstance(selection, dict) else {}
    times = _times(project)
    if kind == "shot":
        beats = [b for b in dict.fromkeys(selection.get("beats") or []) if b in times][:10]
        if not beats:
            raise ValueError("scope: select the shot to change first.")
        start, end = min(times[b][0] for b in beats), max(times[b][1] for b in beats)
    else:
        region = selection.get("region")
        if not (isinstance(region, dict) and all(isinstance(region.get(k), (int, float)) for k in ("start", "end"))
                and region["end"] > region["start"]):
            raise ValueError("scope: select a range on the timeline first.")
        start, end = float(region["start"]), float(region["end"])
        beats = [b for b, (s, e) in times.items() if s < end and e > start]
        if not beats:
            raise ValueError("scope: the selected range holds no shot.")
    return {"kind": kind, "beats": beats, "start": round(start, 3), "end": round(end, 3)}


def describe(scope) -> str:
    if not scope:
        return ""
    if scope["kind"] == "film":
        return "Scope: the whole film. Any part may change; the person reviews the whole change before it is saved."
    what = "these shots only" if scope["kind"] == "shot" else "the selected range only"
    return (f"Scope: {what}: beats {', '.join(scope['beats'])} ({video_tracks.clock(scope['start'])} to "
            f"{video_tracks.clock(scope['end'])}). Change nothing else: no other beat, no project setting, no beat order, "
            "and only clips that overlap this stretch. A change outside it is refused.")


def _clip_inside(entry, scope) -> bool:
    for side in ("before", "after"):
        value = (entry.get(side) or {}).get("value")
        if value is not None and not (value["start"] < scope["end"] and video_tracks.end(value) > scope["start"]):
            return False
    return True


def _next_to(after, beat_id, inside, new) -> bool:
    """Whether an added beat sits next to the selection in `after`: its nearest neighbours that are not also new
    (on either side) include a selected beat."""
    if after is None:
        return False
    ids = [b["id"] for b in after["beats"]]
    if beat_id not in ids:
        return False
    i = ids.index(beat_id)
    for step in (-1, 1):
        j = i + step
        while 0 <= j < len(ids) and ids[j] not in inside and ids[j] in new:
            j += step
        if 0 <= j < len(ids) and ids[j] in inside:
            return True
    return False


def outside(scope, changes, after=None) -> list[str]:
    """The plain-words lines of every change the scope does not allow (none for the whole film). `after` is the
    changed project: a beat added in range scope must land next to the selected beats in it."""
    if not scope or scope["kind"] == "film":
        return []
    inside = set(scope["beats"])
    out = []
    new = {c["id"] for c in changes if c["type"] == "beat" and c["change"] == "added"}
    for c in changes:
        if c["type"] == "beat":
            ok = c["id"] in inside or (c["change"] == "added" and scope["kind"] == "range" and _next_to(after, c["id"], inside, new))
        elif c["type"] == "clip":
            ok = _clip_inside(c, scope)
        else:                                   # project fields, tracks and the order of beats or tracks
            ok = False
        if not ok:
            out.append(c["words"])
    return out


def review(before, after, changes, estimate=None) -> dict:
    """What a whole-film change does, for the person to read before Apply."""
    shots = [c["id"] for c in changes if c["type"] == "beat"]
    pictures = sorted({b["image"] for b in after["beats"] if b.get("image")} - {b["image"] for b in before["beats"] if b.get("image")})
    return {"seconds_before": round(video_store.duration(before), 3), "seconds_after": round(video_store.duration(after), 3),
            "changed_shots": shots, "added_shots": [c["id"] for c in changes if c["type"] == "beat" and c["change"] == "added"],
            "removed_shots": [c["id"] for c in changes if c["type"] == "beat" and c["change"] == "removed"],
            "settings": [c["id"] for c in changes if c["type"] == "project"], "new_pictures": pictures,
            "reordered": any(c["type"] == "order" for c in changes), "estimate": estimate}
