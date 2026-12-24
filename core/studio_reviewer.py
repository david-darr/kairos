"""The reviewer packet (2.4.0 Studio, plan section 4 "Quality controls"; host feature `studio_reviewer_packet`, off).

What a reviewing model is shown of a finished file, and what it is not. Contact sheets are 2 frames a second and a look reads
at most `video_lookfix.MAX_SHEETS` (8) of them; a longer film is read a page at a time. The packet adds short motion loops
for the intervals a still frame cannot judge: the fastest motion and both sides of each cut. It reports which seconds each
page covers, which it leaves out, and says in words that not every frame was inspected. It never claims a full look.

`plan()` is offline and cheap (the report, the project and the layouts the last workprint kept). `make_loops()` cuts the
loops with FFmpeg; where FFmpeg or the file is missing the loops stay planned and the packet says "needs a live run"
for them, never that they were made.
"""
from __future__ import annotations

import math
import re
from pathlib import Path

from core import ffmpeg_tools, video_delivery, video_lookfix, video_store

FEATURE = "studio_reviewer_packet"
LOOP_SECONDS = 1.6            # one loop: long enough to see a move start and land, short enough to read
LOOP_FPS = 12
LOOP_WIDTH = 480
MAX_LOOPS_PER_PAGE = 6
CUT_HALF = LOOP_SECONDS / 2   # a cut's loop runs this far before and after the join
LOOP_NAME = re.compile(r"loop-[0-9]{3}\.mp4")
NOT_EVERY_FRAME = ("Not every frame was inspected: contact sheets show {sheet_fps} frames a second and the loops cover only the "
                   "intervals named here. Anything between them was not looked at.")
TRANSITION_WEIGHT = {"whip": 3., "zoom": 2.5, "particles": 2., "match": 1.5, "dissolve": .5, "fade": .3, "cut": 0.}
CAMERA_WEIGHT = {"shake": 3., "push": 1.5, "pull": 1.5, "pan": 1.2, "still": 0.}


def _round(x):
    return round(float(x), 3)


# -- where the motion is ------------------------------------------------------------------------------------------------

def _beat_times(project) -> list[tuple[float, float, dict]]:
    out, at = [], 0.
    for beat in project["beats"]:
        seconds = video_store.beat_seconds(beat, project.get("bpm", 120))
        out.append((at, at + seconds, beat))
        at += seconds
    return out


def motion_from_layouts(layouts) -> list[dict]:
    """[{t, speed}] from consecutive layout samples of the same element: pixels moved per second, mean over the elements."""
    samples = sorted((s for s in layouts if isinstance(s, dict) and isinstance(s.get("time"), (int, float))), key=lambda s: s["time"])
    out = []
    for before, after in zip(samples, samples[1:]):
        dt = after["time"] - before["time"]
        if dt <= 0:
            continue
        old = {(e.get("beat"), e.get("kind"), e.get("role")): e for e in before.get("elements") or [] if isinstance(e, dict)}
        moved = []
        for e in after.get("elements") or []:
            prior = old.get((e.get("beat"), e.get("kind"), e.get("role")))
            if not prior or not all(isinstance(e.get(k), (int, float)) and isinstance(prior.get(k), (int, float)) for k in ("x", "y", "w", "h")):
                continue
            dx = (e["x"] + e["w"] / 2) - (prior["x"] + prior["w"] / 2)
            dy = (e["y"] + e["h"] / 2) - (prior["y"] + prior["h"] / 2)
            grow = abs(math.log(max(1e-3, e["w"] * e["h"]) / max(1e-3, prior["w"] * prior["h"]))) * 200   # a scale change reads as motion
            moved.append((math.hypot(dx, dy) + grow) / dt)
        if moved:
            out.append({"t": _round((before["time"] + after["time"]) / 2), "speed": _round(sum(moved) / len(moved))})
    return out


def motion_from_beats(project) -> list[dict]:
    """With no layouts: a score per beat from what it asks of the picture (its camera, the transition out of the shot before it)."""
    out = []
    beats = _beat_times(project)
    for i, (start, stop, beat) in enumerate(beats):
        into = beats[i - 1][2].get("transition", "cut") if i else "cut"
        shot = beat.get("shot") or {}
        camera = beat.get("camera") or (shot.get("camera") or {}).get("move") or "still"
        score = TRANSITION_WEIGHT.get(str(into).split("-")[0], 1.) + CAMERA_WEIGHT.get(str(camera), 1.) + (2. if beat.get("push") else 0)
        if score > 0:
            out.append({"t": _round(start + min(stop - start, 1.0) / 2 if into != "cut" else (start + stop) / 2), "speed": _round(score)})
    return out


def fastest(project, layouts, count=MAX_LOOPS_PER_PAGE, seconds=None) -> tuple[list[dict], str]:
    """The `count` highest-motion moments, spread so no two loops overlap: [{at, speed}] and where the score came from."""
    scores = motion_from_layouts(layouts)
    source = "layouts"
    if not scores:
        scores, source = motion_from_beats(project), "beats"
    chosen = []
    for item in sorted(scores, key=lambda s: -s["speed"]):
        if item["speed"] <= 0:
            continue
        if all(abs(item["t"] - c["t"]) >= LOOP_SECONDS for c in chosen):
            chosen.append(item)
        if len(chosen) >= count:
            break
    return sorted(({"at": c["t"], "speed": c["speed"]} for c in chosen), key=lambda c: c["at"]), source


# -- the plan -----------------------------------------------------------------------------------------------------------

def _interval(at, why, total, **extra):
    start = max(0., min(at - CUT_HALF, max(0., total - LOOP_SECONDS)))
    return {"from": _round(start), "to": _round(min(total, start + LOOP_SECONDS)), "why": why, **extra}


def plan(project, report, layouts=(), page=1, per_page=video_lookfix.MAX_SHEETS) -> dict:
    """The packet for one page of a finished file. `report` is the file's delivery report (video_delivery.load), `page` counts
    from 1; a page reads at most `per_page` contact sheets (never more than MAX_SHEETS)."""
    per_page = max(1, min(int(per_page), video_lookfix.MAX_SHEETS))
    total = float((report.get("expected") or {}).get("seconds") or video_store.duration(project))
    sheets = report.get("sheets") or []
    pages = max(1, math.ceil(len(sheets) / per_page))
    page = max(1, min(int(page), pages))
    mine = sheets[(page - 1) * per_page: page * per_page]
    low, high = (mine[0]["from"], mine[-1]["to"]) if mine else (0., 0.)
    covered = [{"from": s["from"], "to": s["to"], "sheet": s["name"]} for s in mine]
    omitted = []
    if low > 0:
        omitted.append({"from": 0., "to": low, "why": "an earlier page"})
    if high < total and mine:
        omitted.append({"from": high, "to": _round(total), "why": "a later page"})
    if not mine:
        omitted.append({"from": 0., "to": _round(total), "why": "the file has no contact sheets"})
    moving, source = fastest(project, layouts, MAX_LOOPS_PER_PAGE, total)
    cuts = [{"at": _round(j["frame"] / video_store.fps(project)), "before": j["before"], "after": j["after"]} for j in video_delivery.joins_of(project)]
    wanted = [{**_interval(m["at"], "fastest motion", total), "speed": m["speed"]} for m in moving]
    wanted += [{**_interval(c["at"], "cut", total), "join": f"{c['before']} to {c['after']}", "at": c["at"]} for c in cuts]
    inside = [w for w in wanted if mine and w["from"] >= low - 1e-6 and w["to"] <= high + 1e-6]
    inside.sort(key=lambda w: (w["why"] == "cut", -w.get("speed", 0), w["from"]))      # the fastest motion first, then the cuts it does not cover
    kept, dropped = [], []
    for item in inside:
        if len(kept) < MAX_LOOPS_PER_PAGE and all(item["from"] >= k["to"] or item["to"] <= k["from"] for k in kept):
            kept.append(item)
        else:
            dropped.append(item)
    # A cut whose join falls inside a loop already planned is covered by it.
    dropped = [d for d in dropped if not (d.get("at") is not None and any(k["from"] <= d["at"] <= k["to"] for k in kept))]
    kept.sort(key=lambda w: w["from"])
    for n, item in enumerate(kept, 1):
        item["name"] = f"loop-{(page - 1) * MAX_LOOPS_PER_PAGE + n:03d}.mp4"
        item["status"] = "planned"
    loops_left_out = [{"from": w["from"], "to": w["to"], "why": w["why"]} for w in dropped] + \
        [{"from": w["from"], "to": w["to"], "why": w["why"] + " (on another page)"} for w in wanted if w not in inside]
    sheet_frames = sum(max(1, round((s["to"] - s["from"]) * video_delivery.SHEET_FPS)) for s in mine)
    all_frames = max(1, round(total * video_store.fps(project)))
    return {"file": report.get("file"), "kind": report.get("kind"), "seconds": _round(total), "page": page, "pages": pages,
            "next_page": page + 1 if page < pages else None,
            "sheets": {"limit": video_lookfix.MAX_SHEETS, "per_page": per_page, "total": len(sheets), "on_page": len(mine),
                       "omitted_from_this_page": len(sheets) - len(mine), "sample_fps": video_delivery.SHEET_FPS, "names": [s["name"] for s in mine]},
            "covered": covered, "omitted": omitted, "loops": kept, "loops_left_out": loops_left_out, "motion_from": source,
            "frames": {"sheet_frames_on_page": sheet_frames, "frames_in_film": all_frames, "inspected_all": False},
            "statement": NOT_EVERY_FRAME.format(sheet_fps=video_delivery.SHEET_FPS) + (
                f" This is page {page} of {pages}; the other {pages - 1} page{'s' if pages != 2 else ''} {'are' if pages != 2 else 'is'} read separately." if pages > 1 else ""),
            "loops_status": "planned: cut them with make_loops (FFmpeg); until then they are only planned"}


# -- the loops ----------------------------------------------------------------------------------------------------------

def loops_folder(file) -> Path:
    return video_delivery.folder_of(file) / "loops"


def make_loops(file, packet, timeout=120) -> dict:
    """Cut each planned loop from the finished file with FFmpeg and mark it made. Where FFmpeg, FFprobe or the file is not
    there, or a cut fails, that loop stays planned with the reason: it is never reported as made."""
    file = Path(file)
    exe = ffmpeg_tools.find()
    folder = loops_folder(file)
    loops = []
    for item in packet["loops"]:
        item = dict(item)
        if not exe or not file.is_file():
            item.update(status="needs a live run", why_not="FFmpeg or the file is not available here." if not exe else "The file is not on disk.")
        else:
            folder.mkdir(parents=True, exist_ok=True)
            out = folder / item["name"]
            temp = out.with_name(out.stem + ".partial.mp4")
            try:
                ffmpeg_tools._run([exe, "-v", "error", "-y", "-ss", str(item["from"]), "-t", str(round(item["to"] - item["from"], 3)), "-i", str(file),
                                   "-an", "-vf", f"fps={LOOP_FPS},scale={LOOP_WIDTH}:-2", "-c:v", "libx264", "-preset", "veryfast", "-crf", "30",
                                   "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(temp)], timeout, "cut a motion loop")
                temp.replace(out)
                item.update(status="made", bytes=out.stat().st_size)
            except Exception as error:      # FFmpeg said no: the loop stays planned, with why
                item.update(status="planned", why_not=str(error)[:200])
            finally:
                temp.unlink(missing_ok=True)
        loops.append(item)
    made = sum(1 for l in loops if l["status"] == "made")
    return {**packet, "loops": loops, "loops_status": f"{made} of {len(loops)} loops made" + ("; the rest need a live run" if made < len(loops) else "")}


def loop_path(file, name) -> Path:
    if not LOOP_NAME.fullmatch(name):
        raise LookupError("No such loop.")
    path = loops_folder(file) / name
    if not path.is_file():
        raise LookupError("No such loop.")
    return path


def public(packet, video_id, file_name) -> dict:
    base = f"/api/videos/{video_id}/renders/{file_name}/reviewer-packet/loops/"
    return {**packet, "loops": [{**l, **({"url": base + l["name"]} if l.get("status") == "made" else {})} for l in packet["loops"]]}
