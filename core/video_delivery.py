"""Delivery checks on a finished video file (Studio Film and Video Upgrade, step S1). FFmpeg and FFprobe only.

Every render ends here, on the file the person gets, not on what the renderer meant to make:
1. It decodes: every frame and all the sound, with FFmpeg told to stop at the first error. Silence means it plays.
2. It is the right length: the file's duration equals the timeline's within one frame, and the picture has exactly the
   timeline's frames (FFprobe, counted packet by packet).
3. Sound and picture are the same length, within one frame.
4. Loudness and true peak: within 1.5 LU of the target and at or under -1.0 dBTP (the measurement every render
   already takes, core/ffmpeg_tools.loudness).
5. Contact sheets across the WHOLE film, two frames a second, thirty to a sheet, as many sheets as it takes.
6. Stills where films break: the first frame, the last frame, and the frame before and after every beat join.

The result is a report next to the render (<file>.delivery.json, pictures in <file>.delivery/): what passed, what
failed in plain words, where the sheets and stills are, and always the line that the audio was measured, not listened
to. A failed check is an error, not a note: the file is kept, the job says "delivered with problems" and lists them.
Other formats made from a master (core/video_export.py) get the file checks against that master.
"""
from __future__ import annotations

import math
import re
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

from core import ffmpeg_tools
from core.atomic_io import read_json, write_json_atomic

NOT_HEARD = "The audio was measured, not listened to."
LU_TOLERANCE = 1.5          # loudness may sit this far either side of the target
TRUE_PEAK_MAX = -1.0        # dBTP
SHEET_FPS, SHEET_COLS, SHEET_ROWS = 2, 6, 5
SHEET_FILTER = f"fps={SHEET_FPS},scale=480:-1,tile={SHEET_COLS}x{SHEET_ROWS}"
SHEET_SECONDS = SHEET_COLS * SHEET_ROWS / SHEET_FPS     # one sheet covers this much of the film
DELIVERED, PROBLEMS = "delivered", "delivered with problems"
PICTURE = re.compile(r"(?:sheet-\d{3}\.png|first\.jpg|last\.jpg|join-\d{3}-(?:before|after)\.jpg)")
_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def report_path(file) -> Path:
    file = Path(file)
    return file.with_name(file.name + ".delivery.json")


def folder_of(file) -> Path:
    file = Path(file)
    return file.with_name(file.name + ".delivery")


def _exe():
    exe = ffmpeg_tools.find()
    if not exe:
        raise RuntimeError(ffmpeg_tools.MISSING)
    return exe


def _budget(seconds):
    """How long one pass over the file may take: generous, and longer for a longer film."""
    return max(180, int((seconds or 0) * 6) + 120)


def _result(key, label, ok, message, **extra):
    return {"id": key, "label": label, "ok": bool(ok), "message": message, **extra}


# -- the checks --------------------------------------------------------------------------------------------------------

def decode(path, seconds=None) -> dict:
    """Decode all of the picture and the sound, stopping at the first error. Nothing printed and exit 0 is a pass."""
    with tempfile.TemporaryFile() as err:
        try:
            code = subprocess.run([_exe(), "-v", "error", "-xerror", "-i", str(path), "-map", "0:v:0", "-map", "0:a:0?", "-f", "null", "-"],
                                  stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=err, timeout=_budget(seconds),
                                  creationflags=_NO_WINDOW).returncode
        except subprocess.TimeoutExpired:
            return _result("decode", "Plays through", False, "The file took too long to decode, so it could not be checked from start to end.")
        err.seek(0)
        text = err.read(8000).decode("utf-8", "replace").strip()
    if code == 0 and not text:
        return _result("decode", "Plays through", True, "Every frame and all the sound decode without an error.")
    first = re.sub(r"^\[[^\]]*\]\s*", "", (text.splitlines() or ["no message"])[0])[:200]
    return _result("decode", "Plays through", False,
                   f"The file does not play through cleanly: FFmpeg stopped on an error while decoding it ({first}).", detail=text[:1500])


def length_checks(probed, seconds, frames, fps, audio=True, against="the timeline") -> list[dict]:
    """Duration, frame count and sound-against-picture length, from what FFprobe read."""
    out, frame = [], 1 / fps
    video, sound = probed.get("video"), probed.get("audio")
    if not video:
        return [_result("duration", "Length", False, "The file has no picture.")]
    total = probed.get("seconds") if probed.get("seconds") is not None else video.get("seconds")
    if total is None:
        out.append(_result("duration", "Length", False, "The file does not say how long it is."))
    else:
        off = abs(total - seconds)
        ok = off <= frame + 1e-3
        out.append(_result("duration", "Length", ok,
                           f"The file runs {total:.2f} s, the same as {against} ({seconds:.2f} s)." if ok else
                           f"The file runs {total:.2f} s but {against} runs {seconds:.2f} s: {off:.2f} s apart, and one frame ({frame:.3f} s) is the limit.",
                           seconds=round(total, 4), expected=round(seconds, 4)))
    if frames is not None:
        counted = video.get("frames")
        ok = counted == frames
        out.append(_result("frames", "Frame count", ok,
                           f"The picture has {counted} frames, as {against} needs." if ok else
                           f"The picture has {counted if counted is not None else 'an unknown number of'} frames; {against} needs {frames}.",
                           frames=counted, expected=frames))
    if not audio:
        return out
    if not sound:
        out.append(_result("av_length", "Sound and picture length", False, "The file has no sound."))
    elif sound.get("seconds") is None or video.get("seconds") is None:
        out.append(_result("av_length", "Sound and picture length", False, "The file does not say how long its sound or its picture is."))
    else:
        off = abs(sound["seconds"] - video["seconds"])
        ok = off <= frame + 1e-3
        out.append(_result("av_length", "Sound and picture length", ok,
                           f"Sound and picture are the same length (sound {sound['seconds']:.2f} s, picture {video['seconds']:.2f} s)." if ok else
                           f"The sound runs {sound['seconds']:.2f} s and the picture {video['seconds']:.2f} s: {off:.2f} s apart, "
                           f"and one frame ({frame:.3f} s) is the limit.",
                           audio_seconds=round(sound["seconds"], 4), video_seconds=round(video["seconds"], 4)))
    return out


def loudness_checks(measured, lufs=-16) -> list[dict]:
    """Loudness and true peak against the target, from core/ffmpeg_tools.loudness's reading."""
    i, tp = (measured or {}).get("input_i"), (measured or {}).get("input_tp")
    out = []
    if i is None or not math.isfinite(i):
        out.append(_result("loudness", "Loudness", False, "The loudness could not be measured (the sound may be silent)."))
    else:
        ok = abs(i - lufs) <= LU_TOLERANCE
        out.append(_result("loudness", "Loudness", ok,
                           f"Loudness is {i:.1f} LUFS; the target is {lufs:g}, give or take {LU_TOLERANCE:g}." if ok else
                           f"Loudness is {i:.1f} LUFS but the target is {lufs:g}, give or take {LU_TOLERANCE:g}: it will sound "
                           f"{'quieter' if i < lufs else 'louder'} than other videos.", lufs=round(i, 2), target=lufs))
    if tp is None or not math.isfinite(tp):
        out.append(_result("true_peak", "Peak level", False, "The peak level could not be measured."))
    else:
        ok = tp <= TRUE_PEAK_MAX + 1e-9
        out.append(_result("true_peak", "Peak level", ok,
                           f"The loudest peak is {tp:.1f} dBTP; the limit is {TRUE_PEAK_MAX:g}." if ok else
                           f"The loudest peak is {tp:.1f} dBTP, over the {TRUE_PEAK_MAX:g} dBTP limit: it can crackle on some players.",
                           dbtp=round(tp, 2), limit=TRUE_PEAK_MAX))
    return out


def contact_sheets(path, folder, seconds=None) -> list[Path]:
    """Contact sheets across the whole film: two frames a second, thirty to a sheet (sheet-001.png, sheet-002.png, ...)."""
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    for old in folder.glob("sheet-*.png"):
        old.unlink(missing_ok=True)
    ffmpeg_tools._run([_exe(), "-v", "error", "-y", "-i", str(path), "-map", "0:v:0", "-an", "-vf", SHEET_FILTER,
                       str(folder / "sheet-%03d.png")], _budget(seconds), "make the contact sheets")
    return sorted(folder.glob("sheet-*.png"))


def joins_of(project) -> list[dict]:
    """Every beat join of a video: the first frame of the later beat, and the two beats' ids."""
    from core import video_store
    fps, total = video_store.fps(project), video_store.frame_count(project)
    out, at, beats = [], 0., project["beats"]
    for before, after in zip(beats, beats[1:]):
        at += video_store.beat_seconds(before, project.get("bpm", 120))
        frame = math.ceil(at * fps - 1e-7)
        if 0 < frame < total:
            out.append({"frame": frame, "before": before["id"], "after": after["id"]})
    return out


def stills(path, folder, frames, fps, joins=(), seconds=None) -> list[dict]:
    """Save the first frame, the last frame and both sides of every join, in one pass over the file.
    Returns [{name, what, frame, time, ...}] for the frames that were saved."""
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    for old in list(folder.glob("*.jpg")):
        old.unlink(missing_ok=True)
    wanted = [{"name": "first.jpg", "what": "first frame", "frame": 0}]
    for n, join in enumerate(joins, 1):
        if not 0 < join["frame"] < frames:
            continue
        label = {k: join[k] for k in ("before", "after") if k in join}
        wanted.append({"name": f"join-{n:03d}-before.jpg", "what": "before a join", "frame": join["frame"] - 1, "join": n, **label})
        wanted.append({"name": f"join-{n:03d}-after.jpg", "what": "after a join", "frame": join["frame"], "join": n, **label})
    wanted.append({"name": "last.jpg", "what": "last frame", "frame": frames - 1})
    numbers = sorted({w["frame"] for w in wanted})
    with tempfile.TemporaryDirectory(dir=str(folder)) as scratch:
        # One pass picks every wanted frame by its number. The longest video (400 beats, 800 frames) is about 11,000
        # characters of expression, inside every system's command-line limit.
        pick = "select='" + "+".join(f"eq(n,{n})" for n in numbers) + "'"
        ffmpeg_tools._run([_exe(), "-v", "error", "-y", "-i", str(path), "-map", "0:v:0", "-an", "-vf", pick,
                           "-fps_mode", "passthrough", "-q:v", "3", str(Path(scratch) / "s-%06d.jpg")], _budget(seconds), "save the still frames")
        made = sorted(Path(scratch).glob("s-*.jpg"))
        by_frame = dict(zip(numbers, made))
        saved = []
        for item in wanted:
            source = by_frame.get(item["frame"])
            if source is None:
                continue
            shutil.copyfile(source, folder / item["name"])
            saved.append({**item, "time": round(item["frame"] / fps, 4)})
    if len(made) != len(numbers):
        raise RuntimeError(f"{len(numbers)} still frames were asked for and {len(made)} came back")
    return saved


# -- the report --------------------------------------------------------------------------------------------------------

def _finish(file, kind, checks, expected, measured, sheets=(), kept=(), not_checked=(), made_with=None):
    failures = [c["message"] for c in checks if not c["ok"]]
    folder = folder_of(file)
    report = {"file": Path(file).name, "kind": kind, "checked_at": time.time(), "ok": not failures,
              "status": PROBLEMS if failures else DELIVERED, "made_with": made_with or None, "expected": expected, "measured": measured, "checks": checks,
              "passes": [c["message"] for c in checks if c["ok"]], "failures": failures,
              "folder": str(folder) if (sheets or kept) else None,
              "sheets": [{"name": p.name, "path": str(p), "from": round(i * SHEET_SECONDS, 2),
                          "to": round(min((i + 1) * SHEET_SECONDS, expected.get("seconds") or (i + 1) * SHEET_SECONDS), 2)}
                         for i, p in enumerate(sheets)],
              "stills": [{**s, "path": str(folder / s["name"])} for s in kept],
              "audio_note": NOT_HEARD, "not_checked": [NOT_HEARD, *not_checked]}
    write_json_atomic(str(report_path(file)), report)
    return report


def deliver(file, *, seconds, frames, fps, lufs=-16, joins=(), kind="master", loudness=None, made_with=None) -> dict:
    """Run every delivery check on a finished render and write its report next to it. Never raises for a bad file:
    a check that cannot run is a failed check. `made_with` ({encoder, encoder_label, renderer, width, height}) is kept
    in the report, so Studio can say which route made the file."""
    file = Path(file)
    folder = folder_of(file)
    shutil.rmtree(folder, ignore_errors=True)
    checks, measured, sheets, kept = [], {}, [], []
    checks.append(decode(file, seconds))
    try:
        probed = ffmpeg_tools.probe(file, _budget(seconds))
        measured["probe"] = probed
        checks += length_checks(probed, seconds, frames, fps)
    except Exception as error:
        checks.append(_result("duration", "Length", False, f"The file could not be read to check its length ({str(error)[:200]})."))
    try:
        if loudness is None:
            loudness = ffmpeg_tools.loudness(file, lufs)
        measured["loudness"] = loudness
        checks += loudness_checks(loudness, lufs)
    except Exception as error:
        checks.append(_result("loudness", "Loudness", False, f"The loudness could not be measured ({str(error)[:200]})."))
    try:
        sheets = contact_sheets(file, folder, seconds)
        need = max(1, math.ceil(max(1, round(seconds * SHEET_FPS)) / (SHEET_COLS * SHEET_ROWS)))
        ok = bool(sheets) and abs(len(sheets) - need) <= 1
        checks.append(_result("sheets", "Contact sheets", ok,
                              f"Contact sheets cover the whole film: {len(sheets)} sheet{'s' if len(sheets) != 1 else ''}, "
                              f"{SHEET_FPS} frames a second." if ok else
                              f"The contact sheets do not cover the whole film: {len(sheets)} made, {need} needed.", count=len(sheets)))
    except Exception as error:
        checks.append(_result("sheets", "Contact sheets", False, f"The contact sheets could not be made ({str(error)[:200]})."))
    try:
        kept = stills(file, folder, frames, fps, joins, seconds)
        count = len({s["join"] for s in kept if "join" in s})
        checks.append(_result("stills", "Stills at the joins", True,
                              "Saved the first frame, the last frame" + (f" and both sides of {count} join{'s' if count != 1 else ''}." if count else "."),
                              count=len(kept)))
    except Exception as error:
        checks.append(_result("stills", "Stills at the joins", False,
                              f"The first, last and join frames could not all be saved ({str(error)[:200]})."))
        kept = []
    return _finish(file, kind, checks, {"seconds": round(seconds, 4), "frames": frames, "fps": fps, "lufs": lufs}, measured, sheets, kept,
                   ["The picture was checked by measurement only: look at the contact sheets and the join stills."], made_with)


def deliver_export(file, master, fmt, *, lufs=-16, seconds=None, fps=None) -> dict:
    """The file checks for another format made from a master MP4 (which had the full delivery checks): it decodes, and
    its length, frames and sound match the master. A GIF is picture only, its own length (`seconds`) and frame rate."""
    file, master = Path(file), Path(master)
    checks, measured = [], {}
    not_checked = ["Contact sheets and join stills: the picture is the master's, checked there."]
    try:
        source = ffmpeg_tools.probe(master)
        probed = ffmpeg_tools.probe(file)
        measured.update(probe=probed, master=source)
        gif = fmt == "gif"
        want_seconds = seconds if gif and seconds is not None else source["seconds"]
        rate = (probed["video"] or {}).get("fps") if gif else (source["video"] or {}).get("fps")
        checks.append(decode(file, want_seconds))
        checks += length_checks(probed, want_seconds, None if gif else source["video"]["frames"], fps or rate or 30,
                                audio=not gif and source["audio"] is not None, against="the MP4 it was made from")
        if gif:
            not_checked.append("Sound: a GIF has none.")
        elif fmt == "webm":
            loud = ffmpeg_tools.loudness(file, lufs)
            measured["loudness"] = loud
            checks += loudness_checks(loud, lufs)
        else:
            not_checked.append("Loudness: the sound is the master's, copied bit for bit.")
    except Exception as error:
        checks.append(_result("duration", "Length", False, f"The file could not be read to check it ({str(error)[:200]})."))
    expected = {"seconds": round(measured["master"]["seconds"], 4) if measured.get("master") and measured["master"]["seconds"] else None,
                "master": master.name, "lufs": lufs}
    return _finish(file, "export", checks, expected, measured, not_checked=not_checked)


def load(file) -> dict | None:
    """A render's stored report, or None."""
    data = read_json(str(report_path(file)), None)
    return data if isinstance(data, dict) and isinstance(data.get("checks"), list) else None


def public(report, video_id) -> dict | None:
    """The report for Studio and the job routes: no disk paths, a link for each picture."""
    if not report:
        return None
    base = f"/api/videos/{video_id}/renders/{report['file']}/delivery/"
    return {**{k: v for k, v in report.items() if k not in ("folder", "measured")},
            "loudness": (report.get("measured") or {}).get("loudness"),
            "sheets": [{**{k: v for k, v in s.items() if k != "path"}, "url": base + s["name"]} for s in report.get("sheets") or []],
            "stills": [{**{k: v for k, v in s.items() if k != "path"}, "url": base + s["name"]} for s in report.get("stills") or []]}


def picture(file, name) -> Path:
    """One sheet or still of a render's report."""
    if not PICTURE.fullmatch(name):
        raise LookupError("No such delivery picture.")
    path = folder_of(file) / name
    if not path.is_file():
        raise LookupError("No such delivery picture.")
    return path


def frame_at(file, seconds, timeout=60) -> bytes:
    """The frame a finished render shows at a time, as a JPEG (Studio's workprint and master compare)."""
    result = subprocess.run([_exe(), "-v", "error", "-ss", f"{max(0., float(seconds)):.4f}", "-i", str(file), "-map", "0:v:0", "-frames:v", "1",
                             "-q:v", "3", "-f", "image2pipe", "-c:v", "mjpeg", "-"],
                            stdin=subprocess.DEVNULL, capture_output=True, timeout=timeout, creationflags=_NO_WINDOW)
    if result.returncode or not result.stdout.startswith(b"\xff\xd8"):
        raise LookupError("This render has no frame at that time.")
    return result.stdout


def summary_lines(report) -> list[str]:
    """The report in a few plain lines, for the model's render tools."""
    if not report:
        return []
    lines = ["Delivery checks: " + ("all passed." if report["ok"] else "DELIVERED WITH PROBLEMS. Fix these and render again:")]
    lines += ["- " + text for text in report["failures"]]
    if report.get("sheets"):
        lines.append(f"{len(report['sheets'])} contact sheet{'s' if len(report['sheets']) != 1 else ''} across the whole film and "
                     f"{len(report.get('stills') or [])} stills (first, last, both sides of every join) are in Studio's Render tab.")
    lines.append(report["audio_note"])
    return lines
