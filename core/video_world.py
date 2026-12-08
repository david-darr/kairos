"""The 2.5D World pack's own module (world beats): flat characters with ink outlines in 3D sets, a camera that keeps
moving, word-timed actions and sound effects (static/motion/world.js draws the data; world3d.js renders it).

Here: the beat's validation (called by core/video_store.validate), when a word-timed moment happens, the sound effects
mixed into the soundtrack (the sounds themselves are core/video_audio.sfx, unchanged), and the pack's rule check: how
much of the video moves, how long it ever holds still, how often the picture and the action change, how often three or
more characters share the frame. The rule check reads the timeline and the plan, not pixels, and reports as render notes.
"""
import math
import re

SETS = ("street", "office", "hall", "market", "countryside")
TIMES = ("day", "dusk", "night")
SHOTS = ("wide", "medium", "close", "low", "high", "top")
MOVES = ("push", "orbit", "dolly", "crane", "pull", "hold")
PROPS = ("lamp", "coins", "box", "papers", "tree", "smoke", "barrel", "sign", "bench", "lantern")
FACINGS = ("camera", "left", "right", "away")
FACES = ("white", "own")
ACTIONS = ("idle", "wave", "point", "walk", "jump", "shrug", "think", "nod")
EXPRESSIONS = ("neutral", "happy", "surprised", "worried", "thinking")
SFX = ("boom", "splat", "sting", "riser", "pop", "whoosh", "impact", "steps", "gasp")
MAX_CAST, MAX_EXTRAS, MAX_PROPS, MAX_CAMERA, MAX_ACTIONS = 6, 8, 10, 8, 24
# Sets whose passers-by walk through the picture (the others stand at their spots).
WALKING_SETS = ("street", "market", "countryside")
LEAD, TAIL = .25, .45            # as core/video_store: picture before a line starts and after it ends
TRAVEL = 1.1                     # seconds the camera takes to travel to a new key (world.js TRAVEL)
TRANSITION = .175                # half a transition's window (layout.js transitionWindows)
SFX_DB = -26.0                   # an effect's level (RMS over its loud part): 6 dB under the speaking voice
# What the pack aims for (from the reference style's measured numbers, with room).
TARGETS = {"motion_share": .9, "camera_share": .75, "longest_hold": 1.5, "picture_gap": 2.5, "event_gap": 1.2,
           "three_plus": .25, "sfx_per_10s": 6.0}


def _error(path, message):
    raise ValueError(f"{path}: {message}")


def _number(value, path, low, high):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or not low <= value <= high:
        _error(path, f"give a number from {low} to {high}.")


def _choice(holder, key, choices, default, path):
    holder.setdefault(key, default)
    if not isinstance(holder[key], str) or holder[key] not in choices:
        _error(f"{path}.{key}", "choose " + ", ".join(choices) + ".")


def _index(value, path, count, what):
    if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value < count:
        _error(path, f"give the number of {what} in this beat's cast, from 0 to {max(0, count - 1)}.")


def validate_world(value, path, say=None):
    """A world beat's `world`: the set and time of day, the cast with where they stand and what they do, passers-by,
    props, the camera path and the word-timed actions. Defaults are filled in place; the first wrong field is named."""
    from core.video_store import _ref
    if not isinstance(value, dict):
        _error(path, "give set, cast, camera and actions.")
    fields = ("set", "time", "seed", "faces", "cast", "extras", "props", "camera", "actions", "ambient")
    for key in value.keys() - set(fields):
        _error(f"{path}.{key}", "unknown world field; use " + ", ".join(fields) + ".")
    _choice(value, "set", SETS, "street", path)
    _choice(value, "time", TIMES, "day", path)
    _choice(value, "faces", FACES, "white", path)
    value.setdefault("seed", 1)
    if isinstance(value["seed"], bool) or not isinstance(value["seed"], int) or not 0 <= value["seed"] <= 9999:
        _error(path + ".seed", "give a whole number from 0 to 9999; the same seed builds the same set.")
    value.setdefault("extras", 3)
    if isinstance(value["extras"], bool) or not isinstance(value["extras"], int) or not 0 <= value["extras"] <= MAX_EXTRAS:
        _error(path + ".extras", f"give how many passers-by fill the background, from 0 to {MAX_EXTRAS}.")
    value.setdefault("ambient", True)
    if not isinstance(value["ambient"], bool):
        _error(path + ".ambient", "use true or false (smoke, dust, birds and swaying leaves).")
    cast = value.setdefault("cast", [])
    if not isinstance(cast, list) or len(cast) > MAX_CAST:
        _error(path + ".cast", f"give at most {MAX_CAST} characters.")
    seen, speaking = set(), 0
    for i, m in enumerate(cast):
        where = f"{path}.cast[{i}]"
        allowed = ("character", "x", "y", "facing", "expression", "action", "speaking", "scale", "move")
        if not isinstance(m, dict):
            _error(where, "give {character, x, y, facing, expression, action, speaking}.")
        for key in m.keys() - set(allowed):
            _error(f"{where}.{key}", "unknown cast field; use " + ", ".join(allowed) + ".")
        if not isinstance(m.get("character"), str) or not re.fullmatch(r"[a-f0-9]{12}", m["character"]):
            _error(where + ".character", "use a character id from the project's cast.")
        if m["character"] in seen:
            _error(where + ".character", "a character appears once per beat.")
        seen.add(m["character"])
        m.setdefault("x", round(-.6 + 1.2 * i / (len(cast) - 1), 3) if len(cast) > 1 else 0)
        m.setdefault("y", .45 if i % 2 else .25)
        _number(m["x"], where + ".x", -1, 1)
        _number(m["y"], where + ".y", 0, 1)
        m.setdefault("facing", "camera")
        if isinstance(m["facing"], int) and not isinstance(m["facing"], bool):
            _index(m["facing"], where + ".facing", len(cast), "the character to face")
            if m["facing"] == i:
                _error(where + ".facing", "a character cannot face itself; give another cast number or camera, left, right, away.")
        elif m["facing"] not in FACINGS:
            _error(where + ".facing", "choose " + ", ".join(FACINGS) + ", or the cast number of the character to face.")
        _choice(m, "expression", EXPRESSIONS, "neutral", where)
        _choice(m, "action", ACTIONS, "idle", where)
        m.setdefault("speaking", False)
        if not isinstance(m["speaking"], bool):
            _error(where + ".speaking", "use true or false.")
        speaking += m["speaking"]
        if "scale" in m:
            _number(m["scale"], where + ".scale", .6, 1.4)
        if "move" in m:
            move = m["move"]
            if not isinstance(move, dict) or not move.keys() <= {"x", "y", "at", "seconds"} or "x" not in move:
                _error(where + ".move", "give {x, y, at, seconds}: where the character walks to, when it sets off and how long it takes.")
            move.setdefault("y", m["y"])
            move.setdefault("at", {"t": 0})
            move.setdefault("seconds", 2)
            _number(move["x"], where + ".move.x", -1, 1)
            _number(move["y"], where + ".move.y", 0, 1)
            _number(move["seconds"], where + ".move.seconds", .3, 20)
            _ref(move["at"], where + ".move.at", say)
    if speaking > 1:
        _error(path + ".cast", "one narrator voice speaks at a time: mark at most one character speaking.")
    props = value.setdefault("props", [])
    if not isinstance(props, list) or len(props) > MAX_PROPS:
        _error(path + ".props", f"give at most {MAX_PROPS} props.")
    for i, prop in enumerate(props):
        where = f"{path}.props[{i}]"
        if not isinstance(prop, dict) or not prop.keys() <= {"kind", "x", "y", "size"}:
            _error(where, "give {kind, x, y, size}.")
        if prop.get("kind") not in PROPS:
            _error(where + ".kind", "choose " + ", ".join(PROPS) + ".")
        prop.setdefault("x", 0)
        prop.setdefault("y", .5)
        prop.setdefault("size", 1)
        _number(prop["x"], where + ".x", -1, 1)
        _number(prop["y"], where + ".y", 0, 1)
        _number(prop["size"], where + ".size", .5, 2)
    camera = value.setdefault("camera", [{"shot": "wide", "move": "push"}])
    if not isinstance(camera, list) or not 1 <= len(camera) <= MAX_CAMERA:
        _error(path + ".camera", f"give 1 to {MAX_CAMERA} camera keys, each {{at, shot, on, side, move}}.")
    for i, key in enumerate(camera):
        where = f"{path}.camera[{i}]"
        if not isinstance(key, dict):
            _error(where, "give {at, shot, on, side, move}.")
        for name in key.keys() - {"at", "shot", "on", "side", "move", "cut"}:
            _error(f"{where}.{name}", "unknown camera field; use at, shot, on, side, move or cut.")
        if i == 0:
            if key.get("at", {"t": 0}) != {"t": 0}:
                _error(where + ".at", "the first camera key starts the beat; leave its at out.")
            key.pop("at", None)
        else:
            _ref(key.get("at"), where + ".at", say)
        _choice(key, "shot", SHOTS, "medium" if i else "wide", where)
        _choice(key, "move", MOVES, MOVES[i % 4], where)
        key.setdefault("on", "all")
        if key["on"] != "all":
            _index(key["on"], where + ".on", len(cast), "the character the camera frames (or \"all\")")
        key.setdefault("side", 0)
        _number(key["side"], where + ".side", -1, 1)
        key.setdefault("cut", False)
        if not isinstance(key["cut"], bool):
            _error(where + ".cut", "use true to cut to this key, false (the default) to travel to it.")
    actions = value.setdefault("actions", [])
    if not isinstance(actions, list) or len(actions) > MAX_ACTIONS:
        _error(path + ".actions", f"give at most {MAX_ACTIONS} word-timed actions.")
    for i, a in enumerate(actions):
        where = f"{path}.actions[{i}]"
        if not isinstance(a, dict):
            _error(where, "give {at, on, action, expression, sfx}.")
        for name in a.keys() - {"at", "on", "action", "expression", "sfx", "seconds"}:
            _error(f"{where}.{name}", "unknown action field; use at, on, action, expression, sfx or seconds.")
        _ref(a.get("at"), where + ".at", say)
        if not any(k in a for k in ("action", "expression", "sfx")):
            _error(where, "give at least one of action, expression or sfx to happen at that moment.")
        if "on" in a:
            _index(a["on"], where + ".on", len(cast), "the character who does it")
        elif "action" in a or "expression" in a:
            _error(where + ".on", "say who does it: the character's number in this beat's cast.")
        for name, choices in (("action", ACTIONS), ("expression", EXPRESSIONS), ("sfx", SFX)):
            if name in a and a[name] not in choices:
                _error(f"{where}.{name}", "choose " + ", ".join(choices) + ".")
        if "seconds" in a:
            _number(a["seconds"], where + ".seconds", .3, 20)
    return value


# -- time ----------------------------------------------------------------------------------------------------------------

def _seconds(beat, bpm):
    return beat["seconds"] if "seconds" in beat else beat["bars"] * 240 / bpm


def word_times(beat):
    """Each word of the beat's line, in seconds into the beat: its aligned start, or before alignment its share of the
    line by letters (as static/motion/world.js wordTimes)."""
    spoken = beat.get("spoken") or {}
    if spoken.get("words"):
        return [w[0] for w in spoken["words"]]
    words = [w for w in str(beat.get("say", "")).split() if re.search(r"\w", w)]
    speech = spoken.get("seconds") or max(.2, beat.get("seconds", 1) - LEAD - TAIL)
    total = sum(len(w) + 1 for w in words) or 1
    out, at = [], LEAD
    for w in words:
        out.append(at)
        at += speech * (len(w) + 1) / total
    return out


def event_time(beat, ref, length=None):
    """When a {word: n} or {t: seconds} moment happens, in seconds into the beat."""
    length = beat.get("seconds", 1e9) if length is None else length
    if "t" in ref:
        return max(0., min(float(ref["t"]), length))
    starts = word_times(beat)
    at = starts[min(ref["word"], len(starts) - 1)] if starts else 0.
    return max(0., min(at + ref.get("after", 0), length))


def _starts(project):
    out, at = [], 0.
    for b in project["beats"]:
        out.append(at)
        at += _seconds(b, project.get("bpm", 120))
    return out, at


def has_world(project) -> bool:
    return any(b.get("kind") == "world" for b in project.get("beats", []))


# -- sound effects --------------------------------------------------------------------------------------------------------

def sfx_events(project):
    """Every word-timed sound effect on the timeline: [(seconds, kind)], in order."""
    starts, _ = _starts(project)
    out = []
    for b, start in zip(project["beats"], starts):
        if b["kind"] != "world":
            continue
        length = _seconds(b, project.get("bpm", 120))
        out += [(start + event_time(b, a["at"], length), a["sfx"]) for a in b["world"].get("actions", []) if "sfx" in a]
    return sorted(out)


def mix_sfx(project, mix, report=None):
    """Add the world beats' sound effects to the soundtrack (stereo float32 at 48 kHz), each on its exact moment, and
    keep the mix under the same headroom as before."""
    import numpy as np
    from core import video_audio
    events = sfx_events(project)
    if not events:
        return mix
    count, rng, placed = len(mix), np.random.default_rng(29), []
    for when, kind in events:
        sound = video_audio.sfx(kind, rng)
        sound = sound * 10 ** ((SFX_DB - video_audio._rms_db(sound)) / 20)
        # A riser leads into its moment; every other effect starts on it.
        a = max(0, round((when - (1.1 if kind == "riser" else 0)) * video_audio.SR))
        n = min(len(sound), count - a)
        if n > 0:
            pan = .15 if kind in ("steps", "whoosh") else 0
            mix[a:a + n, 0] += (sound[:n] * (1 - pan)).astype(np.float32)
            mix[a:a + n, 1] += (sound[:n] * (1 + pan)).astype(np.float32)
            placed.append(kind)
    peak = float(np.max(np.abs(mix))) if count else 0.
    if peak > video_audio.MIX_PEAK:
        mix *= video_audio.MIX_PEAK / peak
    if report is not None:
        report["world_sfx"] = placed
    return mix


# -- the rule check -------------------------------------------------------------------------------------------------------

def _spread(times, gap=.1):
    """Moments in order, those closer than `gap` to the one before counted once."""
    out = []
    for t in sorted(times):
        if not out or t - out[-1] >= gap:
            out.append(t)
    return out


def _gaps(times, total):
    marks = _spread(times)
    edges = [0.] + [t for t in marks if 0 < t < total] + [total]
    spans = [b - a for a, b in zip(edges, edges[1:]) if b - a > 1e-9]
    return (total / max(1, len(marks)), max(spans) if spans else total)


def _intervals_share(spans, total):
    """How much of 0..total the (possibly overlapping) spans cover, and the longest stretch they leave uncovered."""
    spans = sorted((max(0., a), min(total, b)) for a, b in spans if b > a)
    covered, hold, at = 0., 0., 0.
    for a, b in spans:
        if a > at:
            hold = max(hold, a - at)
        if b > at:
            covered += b - max(a, at)
            at = b
    hold = max(hold, total - at)
    return (covered / total if total else 0.), hold


def rule_check(project) -> dict:
    """The pack's numbers for a (validated) project, from its timeline and plan: the share of the video in motion and
    with the camera moving, the longest still hold, the mean and longest time between new pictures and between new
    events, the share with three or more characters, and sound effects per ten seconds."""
    bpm = project.get("bpm", 120)
    starts, total = _starts(project)
    beats = project["beats"]
    camera, motion, pictures, events, three_cast, three_all, alive, world_seconds = [], [], [], [], 0., 0., 0., 0.
    for i, (b, start) in enumerate(zip(beats, starts)):
        length = _seconds(b, bpm)
        end = start + length
        pictures.append(start)
        if i < len(beats) - 1 and b.get("transition", "cut") != "cut":
            camera.append((end - TRANSITION, end + TRANSITION))
        if b["kind"] != "world":
            if b.get("camera", "still") != "still":
                camera.append((start, end))
            continue
        w = b["world"]
        world_seconds += length
        keys = sorted(((event_time(b, k["at"], length) if "at" in k else 0.), k) for k in w["camera"]) if w.get("camera") else []
        keys = sorted(keys, key=lambda item: item[0])
        prior = beats[i - 1] if i else None
        same_world = bool(prior and prior["kind"] == "world" and prior.get("transition", "cut") == "cut"
                          and all(prior["world"].get(k) == w.get(k) for k in ("set", "time", "seed", "props")))
        for n, (at, key) in enumerate(keys):
            until = keys[n + 1][0] if n + 1 < len(keys) else length
            pictures.append(start + at)
            if key["move"] != "hold":
                camera.append((start + at, start + until))
            elif not key.get("cut") and (n > 0 or same_world):
                camera.append((start + at, start + min(until, at + min(TRAVEL, max(.3, (until - at) * .6)))))
        # The cast moves while it speaks, walks or does anything but stand.
        speech = (b.get("spoken") or {}).get("seconds")
        for m in w["cast"]:
            if m["action"] != "idle":
                motion.append((start, end))
            if m["speaking"] and "say" in b:
                motion.append((start + LEAD, start + LEAD + (speech or max(.2, length - LEAD - TAIL))))
            if "move" in m:
                at = event_time(b, m["move"]["at"], length)
                motion.append((start + at, start + at + m["move"]["seconds"]))
                events.append(start + at)
        for a in w["actions"]:
            at = event_time(b, a["at"], length)
            events.append(start + at)
            if a.get("action") in ("walk", "think"):
                motion.append((start + at, end))
            elif a.get("action") and a["action"] != "idle":
                motion.append((start + at, start + at + a.get("seconds", 1.5)))
            elif "expression" in a:
                motion.append((start + at, start + at + .4))
        if len(w["cast"]) >= 3:
            three_cast += length
        if len(w["cast"]) + w["extras"] >= 3:
            three_all += length
        if w["ambient"] or w["extras"]:
            alive += length
    camera_share, _ = _intervals_share(camera, total)
    motion_share, hold = _intervals_share(camera + motion, total)
    picture_gap, picture_max = _gaps(pictures, total)
    event_gap, event_max = _gaps(pictures + events, total)
    sounds = sfx_events(project)
    share = lambda v: round(v / total, 3) if total else 0.
    return {"seconds": round(total, 3), "world_share": share(world_seconds), "motion_share": round(motion_share, 3),
            "camera_share": round(camera_share, 3), "longest_hold": round(hold, 2), "picture_gap": round(picture_gap, 2),
            "picture_gap_max": round(picture_max, 2), "event_gap": round(event_gap, 2), "event_gap_max": round(event_max, 2),
            "three_plus_cast": share(three_cast), "three_plus": share(three_all), "alive_share": share(alive),
            "sfx": len(sounds), "sfx_per_10s": round(len(sounds) * 10 / total, 1) if total else 0.}


def seen_three_plus(layouts):
    """From the render's sampled layouts: (frames with three or more figures really in frame, world frames sampled)."""
    seen = hits = 0
    for sample in layouts or []:
        for box in sample.get("elements", []):
            if box.get("kind") == "world":
                seen += 1
                hits += box.get("visible", 0) >= 3
    return hits, seen


def tier_of(layouts):
    """The quality tier the world shots were drawn on (world3d.js: high, standard, low) or plain (no WebGL2), from the
    sampled layouts; None when no world frame was sampled."""
    for sample in layouts or []:
        for box in sample.get("elements", []):
            if box.get("kind") == "world":
                return "plain" if box.get("plain") else box.get("tier")
    return None


def rule_notes(project, layouts=None) -> list[str]:
    """The rule check as render notes: one line with the numbers, then one line for each target the plan misses, saying
    what to change. A video without world beats gets none."""
    if not has_world(project):
        return []
    r = rule_check(project)
    pct = lambda v: f"{round(v * 100)}%"
    line = (f"2.5D World rule check: something moves in {pct(r['motion_share'])} of the video and the camera moves in "
            f"{pct(r['camera_share'])}; the longest still hold is {r['longest_hold']:.1f} s; a new picture every "
            f"{r['picture_gap']:.1f} s and something new every {r['event_gap']:.1f} s on average; three or more characters "
            f"share the frame in {pct(r['three_plus'])} (the cast alone in {pct(r['three_plus_cast'])}); "
            f"{r['sfx_per_10s']:g} sound effects per 10 s; the background is alive in {pct(r['alive_share'])}.")
    hits, seen = seen_three_plus(layouts)
    if seen:
        line += f" In the {seen} sampled world frames, {hits} really show three or more figures in frame."
    route = tier_of(layouts)
    if route:
        line += (" Drawn with the plain 2D painter: this machine has no WebGL2, so there is no shading or shadow." if route == "plain"
                 else f" Drawn with three.js on the {route} quality tier, measured on this machine.")
    notes = [line]
    t = TARGETS
    if r["motion_share"] < t["motion_share"]:
        notes.append(f"2.5D World: only {pct(r['motion_share'])} of the video moves (aim for {pct(t['motion_share'])}); give held camera keys a move, or the cast an action.")
    if r["camera_share"] < t["camera_share"]:
        notes.append(f"2.5D World: the camera moves in {pct(r['camera_share'])} of the video (aim for {pct(t['camera_share'])}); change hold keys to push, orbit, dolly or crane.")
    if r["longest_hold"] > t["longest_hold"]:
        notes.append(f"2.5D World: the picture holds still for {r['longest_hold']:.1f} s at one point (keep it under {t['longest_hold']} s); add a camera move or an action there.")
    if r["picture_gap"] > t["picture_gap"]:
        notes.append(f"2.5D World: a new picture comes every {r['picture_gap']:.1f} s (aim for {t['picture_gap']} s or less); add camera keys on the line's words.")
    if r["event_gap"] > t["event_gap"]:
        notes.append(f"2.5D World: something new happens every {r['event_gap']:.1f} s (aim for {t['event_gap']} s or less); add word-timed actions, expressions or sounds.")
    if r["three_plus"] < t["three_plus"]:
        notes.append(f"2.5D World: three or more characters share the frame in {pct(r['three_plus'])} of the video (aim for at least {pct(t['three_plus'])}); add cast or passers-by.")
    if r["sfx_per_10s"] < t["sfx_per_10s"]:
        notes.append(f"2.5D World: {r['sfx_per_10s']:g} sound effects per 10 s (aim for about 8, at least {t['sfx_per_10s']:g}); put a sound on more actions.")
    return notes
