"""The screen shot of a Studio film: a beat of kind `screen` that shows one of the film's recordings (core/video_recordings.py).

`screen` is {source, view, steps, recording, in, out, speed, frame, cursor, clicks, zoom, chapter_line}. The first three say what is
to be recorded (core/video_screen_steps.py), the rest how the recording is shown. Without a recording the shot waits for one:
it may be saved and is drawn as an empty place, but a film with it is not rendered. The drawing is static/motion/screenshot.js,
the arithmetic of the pointer and the zoom static/motion/screen.js. `zoom` is one value
for every shape of the film, or one for each: {"16:9": "auto", "9:16": "none"}; a shape it does not name chooses for itself. Host feature `studio_screen_recordings`.
"""
from __future__ import annotations

import math

from core import host_features, video_recordings
from core.video_screen_recorder import FEATURE

FRAMES, CURSORS = ("full", "window"), ("off", "small", "large")
SPEED, SCALE, MAX_ZOOMS, SHORTEST = (.5, 4), (1, 2), 20, .2
WAITING = 4.            # seconds a shot without a recording takes on the timeline
FIELDS = ("source", "view", "steps", "recording", "in", "out", "speed", "frame", "cursor", "clicks", "zoom", "chapter_line")


def _error(path, message):
    from core import video_store
    video_store._error(path, message)


def _number(value, path, low, high):
    from core import video_store
    video_store._number(value, path, low, high)


def allowed(beat) -> bool:
    """May this beat be a screen shot: with the feature on, or because it already shows a recording."""
    screen = beat.get("screen")
    return host_features.enabled(FEATURE) or (isinstance(screen, dict) and bool(screen.get("recording")))


def places(rec) -> dict:
    """The parts of a recording a zoom may name, each with where it is: its marks, then what was clicked or typed in."""
    out = {}
    for name, box in [(m["name"], m.get("box")) for m in rec.get("marks") or ()] + \
                     [((e.get("target") or {}).get("name"), (e.get("target") or {}).get("box")) for e in rec.get("events") or ()]:
        if name and box:
            out.setdefault(name, box)
    return out


def validate(beat, path, video_id):
    """Check `beat["screen"]` and fill in what was left out."""
    screen = beat.get("screen")
    if not isinstance(screen, dict):
        _error(path, "give the screen shot as an object; {} waits for a recording.")
    for key in screen.keys() - set(FIELDS):
        _error(f"{path}.{key}", "unknown field; use " + ", ".join(FIELDS) + ".")
    _asked(screen, path)
    rec = None
    if screen.get("recording") is None:
        screen.pop("recording", None)
    else:
        try:
            rec = video_recordings._get(video_id, screen["recording"])
        except (LookupError, TypeError):
            _error(path + ".recording", "this video has no such recording.")
    for key, value in (("in", 0), ("out", rec["seconds"] if rec else None), ("speed", 1), ("frame", "window"), ("cursor", "small"), ("clicks", True),
                       ("zoom", "auto"), ("chapter_line", True)):
        if value is not None:
            screen.setdefault(key, value)
    _number(screen["in"], path + ".in", 0, video_recordings.MAX_SECONDS)
    if rec:
        _number(screen["out"], path + ".out", 0, rec["seconds"])
        if screen["out"] - screen["in"] < SHORTEST:
            _error(path + ".out", f"end at least {SHORTEST} seconds after in.")
    else:
        screen.pop("out", None)
    _number(screen["speed"], path + ".speed", *SPEED)
    for key, choices in (("frame", FRAMES), ("cursor", CURSORS)):
        if screen[key] not in choices:
            _error(f"{path}.{key}", "choose " + ", ".join(choices) + ".")
    for key in ("clicks", "chapter_line"):
        if not isinstance(screen[key], bool):
            _error(f"{path}.{key}", "give true or false.")
    _zoom(screen, path + ".zoom", rec)


def _asked(screen, path):
    """What the shot is to record: checked by its shape here, and against the chat's own apps when it is recorded."""
    from core import video_screen_steps as rules
    for key, check in (("source", rules.source), ("steps", lambda given: rules.check(given)[0])):
        if screen.get(key) is None:
            screen.pop(key, None)
            continue
        try:
            screen[key] = check(screen[key])
        except ValueError as error:
            _error(f"{path}.{key}", str(error))
    if screen.setdefault("view", "wide") not in rules.VIEWS:
        _error(path + ".view", "choose " + " or ".join(rules.VIEWS) + ".")
    if screen["view"] == "wide":
        del screen["view"]


def for_new_recording(zoom):
    """What a shot's zoom keeps when another recording is shown: a list made for the old one starts again, in every shape."""
    if isinstance(zoom, dict):
        return {shape: for_new_recording(value) for shape, value in zoom.items()}
    return "auto" if isinstance(zoom, list) else zoom


def _zoom(screen, path, rec):
    from core import video_store
    zoom = screen["zoom"]
    if not isinstance(zoom, dict):
        return _zooms(zoom, path, rec)
    if not zoom or zoom.keys() - set(video_store.ASPECTS):
        _error(path, "for each shape of the film use " + ", ".join(video_store.ASPECTS) + ", or give one zoom for all of them.")
    for shape, value in zoom.items():
        _zooms(value, f"{path}.{shape}", rec)


def _zooms(zoom, path, rec):
    if not isinstance(zoom, list):
        if zoom not in ("auto", "none"):
            _error(path, "give auto, none, a list of {to, at, until, scale}, or one of these for each shape: {\"16:9\": ..., \"9:16\": ...}.")
        return
    if len(zoom) > MAX_ZOOMS:
        _error(path, f"zoom: give at most {MAX_ZOOMS}.")
    named = places(rec) if rec else {}
    view = rec["view"] if rec else {"width": 4000, "height": 4000}
    for i, z in enumerate(zoom):
        where = f"{path}[{i}]"
        if not isinstance(z, dict) or z.keys() - {"to", "at", "until", "scale"}:
            _error(where, "give {to, at, until, scale}; to is a part's name or [x, y, width, height].")
        to = z.get("to")
        if isinstance(to, list):
            if len(to) != 4:
                _error(where + ".to", "give a place as [x, y, width, height].")
            for n, most in zip(to, (view["width"], view["height"]) * 2):
                _number(n, where + ".to", 0, most)
            if min(to[2:]) <= 0 or to[0] + to[2] > view["width"] or to[1] + to[3] > view["height"]:
                _error(where + ".to", "the place must be inside the page.")
        elif not isinstance(to, str) or (rec and to not in named):
            _error(where + ".to", "name a part this recording has: " + (", ".join(list(named)[:20]) or "it names none, so give a place") + ".")
        for key in ("at", "until"):
            _number(z.get(key), f"{where}.{key}", 0, video_recordings.MAX_SECONDS)
        if z["until"] <= z["at"]:
            _error(where + ".until", "end after at.")
        if "scale" in z:
            _number(z["scale"], where + ".scale", *SCALE)
    zoom.sort(key=lambda z: z["at"])
    for before, after in zip(zoom, zoom[1:]):
        if after["at"] < before["until"]:
            _error(path, f"zoom: two overlap at {after['at']} seconds; end one before the next begins.")


# How a title may open and an end may close with the film's recorded app (static/motion/bookends.js): offers, never filled in by
# themselves. A card without `show` is the plain card.
SHOWS = {"title": ("close", "layers", "name"), "end": ("scenes", "two", "press")}
MAX_SHOWN = 6


def _phone(rec) -> bool:
    return rec["view"]["height"] > rec["view"]["width"] * 1.2


def shown_in(project) -> list[str]:
    """Every recording the film shows, in its order: its screen shots' and those a title or an end card opens or ends with."""
    return list(dict.fromkeys(name for b in project["beats"] for name in
                              [(b.get("screen") or {}).get("recording"), *((b.get("show") or {}).get("recordings") or [])] if name))


def validate_show(beat, path, project):
    """Check `beat["show"]`, {style, recordings}; without recordings it takes those of the film's screen shots."""
    show, choices = beat["show"], SHOWS.get(beat["kind"])
    if choices is None:
        _error(path, "only a title or an end shows the film's app this way; set kind to title or end, or remove it.")
    if not isinstance(show, dict) or show.keys() - {"style", "recordings"}:
        _error(path, "give {style, recordings}, or remove it for a plain card.")
    if show.get("style") not in choices:
        _error(path + ".style", "choose " + ", ".join(choices) + ", or remove show for a plain card.")
    names = show.get("recordings")
    if names is None:
        if not host_features.enabled(FEATURE):
            _error(path, "showing an app is switched off in this Kairos.")
        names = list(dict.fromkeys(b["screen"]["recording"] for b in project["beats"]
                                   if isinstance(b, dict) and b.get("kind") == "screen" and isinstance(b.get("screen"), dict) and b["screen"].get("recording")))
        chosen = True
    else:
        chosen = False
    if not isinstance(names, list) or len(names) > MAX_SHOWN and not chosen:
        _error(path + ".recordings", f"give at most {MAX_SHOWN} of this video's recordings.")
    try:
        recs = {n: video_recordings._get(project["id"], n) for n in names}
    except (LookupError, TypeError):
        _error(path + ".recordings", "this video has no such recording.")
    style = show["style"]
    if style == "two":
        wide, tall = [n for n in recs if not _phone(recs[n])], [n for n in recs if _phone(recs[n])]
        if not wide or not tall:
            _error(path + ".style", "two shows the app on a desk and on a phone: record a shot with view phone and one with view wide first.")
        names = [wide[0], tall[0]] if chosen else names
    elif not names and style != "press":
        _error(path + ".style", f"{style} shows the app: record a screen shot in this film first.")
    show["recordings"] = list(dict.fromkeys(names))[:MAX_SHOWN if style in ("scenes", "two") else 1]


def seconds(screen) -> float:
    """How long the shot lasts without a spoken line, on a whole frame."""
    if "recording" not in screen:
        return WAITING
    return math.ceil((screen["out"] - screen["in"]) / screen["speed"] * 30 - 1e-6) / 30


def ready(project):
    """ValueError when a shot still waits for its recording: such a film is not rendered."""
    waiting = [f"{i + 1:02d}" for i, b in enumerate(project["beats"]) if b["kind"] == "screen" and "recording" not in b["screen"]]
    if waiting:
        raise ValueError(f"beats: nothing is recorded yet for shot {', '.join(waiting)}. Record it or choose another kind of shot.")


def player_recordings(project) -> dict:
    """{recording id: what the player draws from} for the recordings the film's shots show. The caller has checked the video."""
    return {name: player_recording(project["id"], name)
            for name in shown_in(project)}


def player_recording(video_id, rec_id) -> dict:
    """`sample`: it shows Kairos with made-up data, and the film says so in a corner."""
    rec = video_recordings._get(video_id, rec_id)
    return {**{k: rec[k] for k in ("view", "size", "fps", "seconds", "index", "pointer", "events", "marks")},
            "sample": (rec.get("source") or {}).get("kind") == "demo"}
