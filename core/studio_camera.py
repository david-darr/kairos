"""Camera continuity at each join, and a 9:16 composition per shot (2.4.0 Studio, plan section 4 "Quality controls with
editorial consequences"; host feature `studio_camera_checks`, off). Offline and numeric: no render, no model.

At every join between two shots it compares what the camera does on each side of the cut:

- projected target bounds: where the shot's target (its copy, picture, cast or film subject) sits after the camera's
  scale and shift, against the title-safe area;
- direction of screen travel: a push that meets a pull, or a subject that leaves frame right and enters frame right
  again (a reversal a viewer feels as a jump);
- abrupt change of scale: how much bigger or smaller the target is the instant after the cut;
- hold length: how long the complete title stays up (the same arithmetic as static/motion/layout.js `titleReveal`,
  including the editor's Hold title);
- text contrast, when a rendered layout sample measured it.

An intentional cut (the beat names `transition: "cut"` itself) is kept: the numbers are still reported, as notes.

The 2D camera is a mirror of static/motion/layout.js `cameraAt` (scale and shift of a push, pull, pan and shake, and the
shot's own Push in); a film shot's camera is a pinhole through its first and last keys (static/motion/film.js; the
endpoints of its spline are exact), looking at the environment's anchor. Targets come from layout samples a render
already measured (`layouts`, as core/video_checks.py reads them); without them a join is reported as not measured
rather than guessed.

`portrait_plan` composes each shot for 9:16 from the wide frame: a crop of the same height around the shot's anchor,
scaled uniformly (never stretched), with the title-safe and caption guides in portrait pixels. A target that does not
fit proposes other framings (recentre, bring the target in, stack the copy, recompose for portrait) instead of squeezing
the wide picture into the tall frame.
"""
from __future__ import annotations

import math

FEATURE = "studio_camera_checks"
SCALE_JUMP = .06             # a 2D target this much bigger or smaller across a cut is a jump
FILM_SCALE_JUMP = 1.7        # a film subject's apparent size across a cut (a ratio)
MATCH_SHIFT = .12            # a match cut: the subject may sit this far (share of the half frame) from where it was
TRAVEL_MIN = .06             # screen travel smaller than this is not a direction
MIN_HOLD = 1.0               # seconds the complete title stays up (the acceptance film's line)
CONTRAST = 4.5
SAFE = {"16:9": (.05, .05, .90, .90), "1:1": (.05, .05, .90, .90), "9:16": (.05, .13, .90, .70)}   # layout.js safeArea
CAPTION = {"16:9": (.05, .80, .90, .15), "1:1": (.05, .77, .90, .18), "9:16": (.05, .70, .90, .13)}   # layout.js captionBand

# static/motion/film.js DEFAULTS: each environment's anchor and its default camera keys (a test keeps these equal).
FILM = {"mist": {"anchor": (.02, .03, 0), "radius": .09, "camera": (((.07, -.03, .95), (-.01, -.03, 0), 65), ((.13, .03, .7), (.03, .04, 0), 70))},
        "mountains": {"anchor": (0, 560, -4300), "radius": 420, "camera": (((-40, 330, 1100), (0, 250, -1400), 24), ((40, 300, -500), (0, 330, -3600), 26))},
        "clouds": {"anchor": (300, 1300, -6000), "radius": 600, "camera": (((0, 240, 0), (260, 700, -3000), 32), ((40, 255, -160), (300, 730, -3000), 34))},
        "galaxy": {"anchor": (0, 0, 0), "radius": .55, "camera": (((-.6, 1.5, 8.4), (0, 0, 0), 40), ((.5, 1.1, 6.6), (0, .05, 0), 42))},
        "eye": {"anchor": (0, 0, .0105), "radius": .0062, "camera": (((.006, .003, .150), (0, 0, .0105), 100), ((.002, .001, .082), (0, 0, .0105), 100))},
        "river": {"anchor": (0, 7, -900), "radius": 70, "camera": (((0, 1.7, 70), (0, 5, -300), 28), ((1.5, 2.1, 22), (0, 6, -300), 28))},
        "void": {"anchor": (0, 0, 0), "radius": .5, "camera": (((0, 0, 5), (0, 0, 0), 50), ((0, 0, 4.8), (0, 0, 0), 50))}}
SENSOR = 36.0


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _clamp(v, a=0., b=1.):
    return max(a, min(b, v))


def _in_out(p):
    p = _clamp(p)
    return 4 * p ** 3 if p < .5 else 1 - (-2 * p + 2) ** 3 / 2


# -- the 2D camera ---------------------------------------------------------------------------------------------------

def camera_state(beat: dict, p: float) -> dict:
    """layout.js cameraAt at progress p (0 to 1): the scale and the shift (shares of the frame) of the beat's camera. The
    shake's tiny wobble is zero at both ends of a beat, so a join never sees it."""
    camera, push = beat.get("camera", "still"), float(beat.get("push") or 0)
    k, share = _in_out(p), push if push > 0 else .075
    if camera == "push" or (push > 0 and camera == "still"):
        scale = 1 + share * k
    elif camera == "pull":
        scale = 1.075 - .075 * k
    elif camera in ("pan", "shake"):
        scale = 1.04
    else:
        scale = 1.
    return {"scale": scale, "dx": (k - .5) * .035 if camera == "pan" else 0., "dy": 0.}


def travel(beat: dict) -> str:
    """How the camera moves through the beat on screen: in, out, right, left or none."""
    s0, s1 = camera_state(beat, 0), camera_state(beat, 1)
    if abs(s1["scale"] - s0["scale"]) > 1e-6:
        return "in" if s1["scale"] > s0["scale"] else "out"
    if abs(s1["dx"] - s0["dx"]) > 1e-6:
        return "right" if s1["dx"] > s0["dx"] else "left"
    return "none"


def project_box(box: dict, size: tuple, state: dict) -> dict:
    """A box (pixels) as the camera shows it: scaled about the frame's centre, then shifted."""
    w, h = size
    cx, cy = w / 2, h / 2
    return {"x": cx + (box["x"] - cx) * state["scale"] + state["dx"] * w, "y": cy + (box["y"] - cy) * state["scale"] + state["dy"] * h,
            "w": box["w"] * state["scale"], "h": box["h"] * state["scale"]}


def unproject_box(box: dict, size: tuple, state: dict) -> dict:
    w, h = size
    cx, cy = w / 2, h / 2
    s = state["scale"] or 1
    return {"x": cx + (box["x"] - state["dx"] * w - cx) / s, "y": cy + (box["y"] - state["dy"] * h - cy) / s, "w": box["w"] / s, "h": box["h"] / s}


def union(boxes: list) -> dict | None:
    boxes = [b for b in boxes if b and b.get("w", 0) > 0 and b.get("h", 0) > 0]
    if not boxes:
        return None
    x0, y0 = min(b["x"] for b in boxes), min(b["y"] for b in boxes)
    x1, y1 = max(b["x"] + b["w"] for b in boxes), max(b["y"] + b["h"] for b in boxes)
    return {"x": x0, "y": y0, "w": x1 - x0, "h": y1 - y0}


def safe_rect(aspect: str, size: tuple) -> dict:
    x, y, w, h = SAFE[aspect]
    return {"x": x * size[0], "y": y * size[1], "w": w * size[0], "h": h * size[1]}


def inside(box: dict, rect: dict, tolerance: float = 1.) -> bool:
    return (box["x"] >= rect["x"] - tolerance and box["y"] >= rect["y"] - tolerance
            and box["x"] + box["w"] <= rect["x"] + rect["w"] + tolerance and box["y"] + box["h"] <= rect["y"] + rect["h"] + tolerance)


# -- a film shot's camera --------------------------------------------------------------------------------------------

def _film_keys(beat: dict) -> tuple:
    shot = beat.get("shot") or {}
    env = shot.get("environment", "mist")
    base = FILM.get(env, FILM["mist"])
    keys = shot.get("camera")
    if isinstance(keys, list) and len(keys) >= 2:
        first, last = keys[0], keys[-1]
        pick = lambda k, i: (tuple(k.get("pos", base["camera"][min(i, 1)][0])), tuple(k.get("look", base["camera"][min(i, 1)][1])),  # noqa: E731
                             float(k.get("lens", base["camera"][min(i, 1)][2])))
        return pick(first, 0), pick(last, 1), base, shot
    return base["camera"][0], base["camera"][1], base, shot


def _sub(a, b):
    return tuple(x - y for x, y in zip(a, b))


def _dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def _norm(a):
    n = math.sqrt(_dot(a, a)) or 1.
    return tuple(x / n for x in a)


def _cross(a, b):
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def film_subject(beat: dict, u: float, size: tuple = (1920, 1080)) -> dict:
    """Where a film shot's subject sits at u (0 start, 1 end), through a pinhole at the shot's first or last camera key:
    x and y as shares of the half frame (-1 left/bottom to 1 right/top), and `r`, its apparent radius as a share of the
    half frame's width. Only the ends of the path are used; the spline passes through them exactly."""
    start, stop, base, _ = _film_keys(beat)
    pos, look, lens = start if u <= 0 else stop
    forward = _norm(_sub(look, pos))
    right = _norm(_cross(forward, (0, 1, 0))) if abs(forward[1]) < .999 else (1, 0, 0)
    up = _cross(right, forward)
    v = _sub(base["anchor"], pos)
    depth = max(1e-9, _dot(v, forward))
    w, h = size
    tan_x = (SENSOR / 2) / lens if w >= h else (SENSOR / 2) / lens * w / h     # the sensor's long side lies along the longer frame side
    tan_y = tan_x * h / w
    return {"x": _dot(v, right) / (depth * tan_x), "y": _dot(v, up) / (depth * tan_y), "r": base["radius"] / (depth * tan_x), "depth": depth}


# -- holds -----------------------------------------------------------------------------------------------------------

def title_hold(beat: dict, bpm: float = 120.) -> dict:
    """layout.js titleReveal in Python: how long a beat takes to bring in its copy, and the seconds the complete title then
    stays up. `met` says the Hold title the editor asked for fits the shot."""
    from core import video_store
    duration = max(.01, video_store.beat_seconds(beat, bpm))
    bar = 240 / bpm
    length = min(.38, max(.05, duration * .18))
    span = min(duration * .48, bar * .75)
    requested = float(beat.get("hold_title") or 0)
    if requested > 0:
        span = max(.05, min(span, duration - requested - length))
    revealed = span + length
    held = max(0., duration - revealed)
    return {"span": round(span, 4), "revealed_by": round(revealed, 4), "held": round(held, 4), "requested": requested,
            "met": requested == 0 or duration - revealed >= requested - 1e-9}


def _has_copy(beat: dict) -> bool:
    return bool(str(beat.get("text") or "").strip() or beat.get("items") or str(beat.get("number") or "").strip())


# -- layout samples --------------------------------------------------------------------------------------------------

def _elements(sample: dict, beat_id: str) -> list:
    out = []
    for e in sample.get("elements", []):
        if e.get("beat") != beat_id or e.get("role") == "caption" or e.get("clip") or e.get("story"):
            continue
        if all(k in e for k in ("x", "y", "w", "h")) and e.get("kind") in ("text", "image", "character"):
            out.append(e)
    return out


def measured_targets(layouts, beat: dict, start: float, end: float) -> dict | None:
    """The beat's target un-projected from its camera at the sample's time, so it can be re-projected at the join:
    {"base": box, "contrast": [ratios]} from the sample nearest the beat's middle; None when no sample covers it."""
    best = None
    for sample in layouts or []:
        t = sample.get("time")
        if not isinstance(t, (int, float)) or not start <= t < end:
            continue
        items = _elements(sample, beat["id"])
        if items and (best is None or abs(t - (start + end) / 2) < abs(best[0] - (start + end) / 2)):
            best = (t, items)
    if best is None:
        return None
    t, items = best
    return {"time": t, "items": items, "progress": _clamp((t - start) / max(1e-9, end - start))}


def _ratio(fg, bg):
    from core import video_checks
    a, b = video_checks._luminance(fg), video_checks._luminance(bg)
    if a is None or b is None:
        return None
    return round((max(a, b) + .05) / (min(a, b) + .05), 2)


# -- the joins -------------------------------------------------------------------------------------------------------

def _finding(kind, severity, message, intentional=False, covered="", **evidence):
    if intentional and severity in ("noticeable", "major") and kind in ("scale_jump", "direction_reversal", "target_outside_safe"):
        severity, message = "note", message + " Kept: this cut was chosen."
    elif covered and severity == "noticeable" and kind in ("scale_jump", "direction_reversal"):
        severity, message = "note", message + f" A {covered} transition covers it."
    return {"kind": kind, "severity": severity, "message": message, "evidence": evidence}


def _starts(project: dict) -> list:
    from core import video_store
    at, out = 0., []
    for beat in project["beats"]:
        seconds = video_store.beat_seconds(beat, project.get("bpm", 120))
        out.append((at, at + seconds))
        at += seconds
    return out


def _edge(project, beats, times, index, side, aspect, size, layouts):
    """One side of a join: the camera at that end of the beat and the target as projected there."""
    beat, (start, end) = beats[index], times[index]
    p = 1. if side == "out" else 0.
    if beat["kind"] == "shot":
        s = film_subject(beat, p, size)
        return {"beat": beat["id"], "film": True, "subject": {k: round(v, 4) for k, v in s.items()}, "target": None, "bounds_ok": None,
                "measured": True, "state": None}
    state = camera_state(beat, p)
    found = measured_targets(layouts, beat, start, end)
    target, ok, contrast = None, None, []
    if found:
        sampled = camera_state(beat, found["progress"])
        boxes = []
        for e in found["items"]:
            box = {k: float(e[k]) for k in ("x", "y", "w", "h")}
            if e.get("kind") == "image":               # only a picture moves with the camera (layout.js)
                box = project_box(unproject_box(box, size, sampled), size, state)
            boxes.append(box)
            if e.get("kind") == "text" and e.get("color") and e.get("bg"):
                ratio = _ratio(e["color"], e["bg"])
                if ratio is not None:
                    contrast.append(ratio)
        target = union(boxes)
        ok = inside(target, safe_rect(aspect, size)) if target else None
    return {"beat": beat["id"], "film": False, "state": {k: round(v, 5) for k, v in state.items()}, "travel": travel(beat),
            "target": None if target is None else {k: round(v, 1) for k, v in target.items()}, "bounds_ok": ok,
            "measured": found is not None, "contrast": contrast}


def join_checks(project: dict, aspect: str | None = None, layouts=None) -> dict:
    """{aspect, joins: [{join, frame, before, after, ..., findings}], findings, measured, unmeasured}."""
    from core import video_store
    aspect = aspect if aspect in video_store.ASPECTS else project["aspects"][0]
    size = video_store.ASPECTS[aspect]
    beats, times, fps = project["beats"], _starts(project), video_store.fps(project)
    joins, all_findings, unmeasured = [], [], []
    for i in range(len(beats) - 1):
        a, b = beats[i], beats[i + 1]
        frame = math.ceil(times[i][1] * fps - 1e-7)
        intentional = a.get("transition") == "cut"
        covered = a.get("transition") if a.get("transition") not in (None, "cut") else ""     # a transition window hides a jump
        out = _edge(project, beats, times, i, "out", aspect, size, layouts)
        into = _edge(project, beats, times, i + 1, "in", aspect, size, layouts)
        findings = []
        where = f"{a['id']} to {b['id']}"
        for side in (out, into):
            if side["bounds_ok"] is False:
                findings.append(_finding("target_outside_safe", "noticeable", f"At the cut {where}, {side['beat']}'s target runs outside the title-safe area; "
                                         "shorten the move or lower the Push in.", intentional, beat=side["beat"], target=side["target"],
                                         safe=safe_rect(aspect, size)))
            if side["film"] and abs(side["subject"]["x"]) + side["subject"]["r"] > .9:
                findings.append(_finding("target_outside_safe", "noticeable", f"At the cut {where}, {side['beat']}'s subject sits outside the title-safe area.",
                                         intentional, beat=side["beat"], subject=side["subject"]))
        if not out["film"] and not into["film"]:
            ratio = into["state"]["scale"] / out["state"]["scale"]
            if abs(ratio - 1) > SCALE_JUMP:
                findings.append(_finding("scale_jump", "noticeable", f"At the cut {where} the picture jumps {abs(ratio - 1) * 100:.0f}% "
                                         f"{'bigger' if ratio > 1 else 'smaller'}; end the move at the next shot's scale or add a dissolve.",
                                         intentional, covered, ratio=round(ratio, 4)))
            opposite = {("in", "out"), ("out", "in"), ("right", "left"), ("left", "right")}
            if (out["travel"], into["travel"]) in opposite:
                findings.append(_finding("direction_reversal", "noticeable", f"At the cut {where} the camera {out['travel']}s and then goes the other way; "
                                         "keep one direction across a cut.", intentional, covered, before=out["travel"], after=into["travel"]))
        elif out["film"] and into["film"]:
            ra, rb = out["subject"]["r"], into["subject"]["r"]
            ratio = max(rb, 1e-9) / max(ra, 1e-9)
            matched = (a.get("shot") or {}).get("into_next") == "match"
            if matched and abs(out["subject"]["x"] - into["subject"]["x"]) > MATCH_SHIFT:
                findings.append(_finding("match_mismatch", "major", f"The match cut {where} does not match: the subject sits "
                                         f"{abs(out['subject']['x'] - into['subject']['x']):.2f} of the half frame away from where it was.",
                                         False, before=out["subject"]["x"], after=into["subject"]["x"]))
            if max(ratio, 1 / ratio) > FILM_SCALE_JUMP and not matched:
                findings.append(_finding("scale_jump", "noticeable", f"At the cut {where} the subject changes size {max(ratio, 1 / ratio):.1f} times; "
                                         "match their size or soften the cut.", intentional, ratio=round(ratio, 3)))
            sa = film_subject(beats[i], 1, size)["x"] - film_subject(beats[i], 0, size)["x"]
            sb = film_subject(beats[i + 1], 1, size)["x"] - film_subject(beats[i + 1], 0, size)["x"]
            if abs(sa) > TRAVEL_MIN and abs(sb) > TRAVEL_MIN and sa * sb < 0:
                findings.append(_finding("direction_reversal", "noticeable", f"At the cut {where} the subject crosses the frame one way and then the other.",
                                         intentional, before=round(sa, 3), after=round(sb, 3)))
        holds = {}
        for beat in (a, b):
            if beat["kind"] != "shot" and _has_copy(beat):
                hold = title_hold(beat, project.get("bpm", 120))
                holds[beat["id"]] = hold["held"]
                need = max(MIN_HOLD, hold["requested"])
                if hold["held"] < need - 1e-9:
                    findings.append(_finding("short_hold", "noticeable", f"{beat['id']} keeps its complete title up for {hold['held']:.1f} s; "
                                             f"give the shot more time or lower Hold title (it needs {need:.1f} s).", beat=beat["id"], held=hold["held"], needs=need))
        for side in (out, into):
            for ratio in side.get("contrast") or []:
                if ratio < CONTRAST:
                    findings.append(_finding("low_contrast", "major", f"Text in {side['beat']} has contrast {ratio}:1, under {CONTRAST}:1.", beat=side["beat"], ratio=ratio))
        for side in (out, into):
            if not side["measured"] and not side["film"]:
                unmeasured.append(f"{side['beat']}: no rendered layout sample, so its target bounds and text contrast were not measured.")
        joins.append({"join": i + 1, "frame": frame, "before": a["id"], "after": b["id"], "transition": a.get("transition", "cut"),
                      "intentional": intentional, "out": out, "in": into, "holds": holds, "findings": findings})
        all_findings += findings
    return {"aspect": aspect, "fps": fps, "joins": joins, "findings": all_findings, "unmeasured": sorted(set(unmeasured)),
            "measured": bool(layouts), "major": sum(1 for f in all_findings if f["severity"] == "major"),
            "noticeable": sum(1 for f in all_findings if f["severity"] == "noticeable")}


# -- 9:16 from the wide frame ----------------------------------------------------------------------------------------

def guides(size=(1080, 1920)) -> dict:
    """The portrait frame's title-safe area and caption band, in portrait pixels."""
    w, h = size
    box = lambda t: {"x": t[0] * w, "y": t[1] * h, "w": t[2] * w, "h": t[3] * h}    # noqa: E731
    return {"frame": {"x": 0, "y": 0, "w": w, "h": h}, "title_safe": box(SAFE["9:16"]), "caption_band": box(CAPTION["9:16"])}


def portrait_plan(project: dict, layouts=None, wide: str | None = None) -> dict:
    """A 9:16 composition per shot: a window of the wide frame's full height around the shot's anchor, scaled evenly into
    1080 by 1920. {beats: [{beat, anchor, crop, scale, target, fits, stretch: False, proposals}], guides}. A shot whose
    target does not fit its safe area proposes another framing; none of them stretches the wide picture."""
    from core import video_store
    wide = wide if wide in video_store.ASPECTS and wide != "9:16" else next((a for a in project["aspects"] if a != "9:16"), "16:9")
    ww, wh = video_store.ASPECTS[wide]
    pw, ph = video_store.ASPECTS["9:16"]
    scale = ph / wh                                      # one uniform scale: the crop is as tall as the wide frame
    crop_w = pw / scale
    guide = guides((pw, ph))
    rows, times = [], _starts(project)
    for i, beat in enumerate(project["beats"]):
        start, end = times[i]
        found = measured_targets(layouts, beat, start, end)
        target = None
        if found:
            sampled = camera_state(beat, found["progress"])
            boxes = []
            for e in found["items"]:
                box = {k: float(e[k]) for k in ("x", "y", "w", "h")}
                boxes.append(unproject_box(box, (ww, wh), sampled) if e.get("kind") == "image" else box)
            target = union(boxes)
        if target:
            anchor = {"x": round((target["x"] + target["w"] / 2) / ww, 4), "y": round((target["y"] + target["h"] / 2) / wh, 4), "source": "measured"}
        else:
            anchor = {"x": .5, "y": .5, "source": "default"}
        crop_x = _clamp(anchor["x"] * ww - crop_w / 2, 0, ww - crop_w)
        crop = {"x": round(crop_x, 2), "y": 0, "w": round(crop_w, 2), "h": wh}
        row = {"beat": beat["id"], "anchor": anchor, "crop": crop, "scale": round(scale, 4), "stretch": False, "target": None, "fits": None, "proposals": []}
        if target:
            tp = {"x": (target["x"] - crop_x) * scale, "y": target["y"] * scale, "w": target["w"] * scale, "h": target["h"] * scale}
            row["target"] = {k: round(v, 1) for k, v in tp.items()}
            row["fits"] = inside(tp, guide["title_safe"])
            if not row["fits"]:
                row["proposals"] = _proposals(target, tp, guide["title_safe"], scale, (ww, wh), crop_x, crop_w)
        rows.append(row)
    return {"wide": wide, "portrait": "9:16", "scale": round(scale, 4), "crop_width": round(crop_w, 2), "guides": guide, "beats": rows,
            "measured": bool(layouts), "failing": [r["beat"] for r in rows if r["fits"] is False]}


def _proposals(target, tp, safe, scale, wide, crop_x, crop_w) -> list:
    """Other framings for a target that does not fit the portrait safe area. Every one keeps the wide picture's shape."""
    out = []
    fits_across = tp["w"] <= safe["w"] + 1
    if fits_across:
        left = target["x"] * 1.0
        want = _clamp(left - (safe["x"] / scale), 0, wide[0] - crop_w)
        out.append({"kind": "recentre", "message": "Move the crop onto the target: it fits across, it only sits off the middle.",
                    "crop_x": round(want, 2), "anchor_x": round((want + crop_w / 2) / wide[0], 4)})
    else:
        need = safe["w"] / tp["w"]
        out.append({"kind": "bring_in", "message": f"Show the target {need * 100:.0f}% as large (a wider framing of the same picture) so it fits the tall frame.",
                    "target_scale": round(need, 3)})
        lines = math.ceil(tp["w"] / safe["w"])
        out.append({"kind": "stack_copy", "message": f"Stack the copy on {lines} lines for portrait, each at most {safe['w'] / scale / wide[0] * 100:.0f}% of the wide frame across.",
                    "lines": lines, "max_line_share": round(safe["w"] / scale / wide[0], 3)})
    out.append({"kind": "recompose_portrait", "message": "Compose this shot for 9:16 in its own right (its own anchor and layout) rather than cropping the wide one."})
    return out


def saved_layouts(video_id: str, aspect: str) -> list:
    """The layout samples the latest shot-by-shot workprint measured and kept beside its parts (core/video_shotcache.py), or
    none. They may be a little older than the saved project: the checks say so through `measured`, never by guessing."""
    from core import video_shotcache
    from core.atomic_io import read_json
    out = []
    folder = video_shotcache.folder(video_id, aspect)
    if folder.is_dir():
        for path in sorted(folder.glob("*.json")):
            meta = read_json(str(path), None)
            if isinstance(meta, dict):
                out += [s for s in meta.get("layouts") or [] if isinstance(s, dict)]
    return out
