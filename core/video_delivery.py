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
_DIGESTS: dict = {}   # (path, size, mtime_ns) -> sha256, so a listing hashes each unchanged file once


def _bound() -> bool:
    """2.4.0 Studio F, host feature delivery_digest: a report certifies the exact bytes it checked."""
    from core import host_features
    return host_features.enabled("delivery_digest")


def fingerprint(file, fresh=False) -> dict:
    """{bytes, sha256} of a file, streamed; cached while its size and modification time stay the same, unless fresh
    (posting always reads the bytes again: a file rewritten with its old size and time would fool the cache)."""
    import hashlib
    path = Path(file)
    stat = path.stat()
    key = (str(path.resolve()), stat.st_size, stat.st_mtime_ns)
    known = None if fresh else _DIGESTS.get(key)
    if known is None:
        digest = hashlib.sha256()
        with open(path, "rb") as handle:
            for block in iter(lambda: handle.read(1 << 20), b""):
                digest.update(block)
        known = digest.hexdigest()
        while len(_DIGESTS) >= 1024:                    # drop the oldest, never the whole cache
            _DIGESTS.pop(next(iter(_DIGESTS)), None)
        _DIGESTS[key] = known
    return {"bytes": stat.st_size, "sha256": known}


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


def why(error, file) -> str:
    """An error in a few words for a report or a message: never the folder the file is in."""
    file = Path(file)
    text = str(error).replace(str(file), file.name).replace(str(file.parent), "").replace(file.parent.as_posix(), "")
    return " ".join(text.split())[:200]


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


SHORT_CLIP_SECONDS = 10     # under this, integrated loudness is not a reliable reading: a miss is a note, not a failure


def loudness_checks(measured, lufs=-16, seconds=None, silent=False) -> list[dict]:
    """Loudness and true peak against the target, from core/ffmpeg_tools.loudness's reading. On a clip under ten seconds
    (`seconds`) a loudness miss is a note, not a failure: integrated loudness needs more sound than that to be reliable.
    The peak level is a failure at any length. `silent`: nothing in the film makes a sound (video_audio.silent), so none to measure is right."""
    short = seconds is not None and seconds < SHORT_CLIP_SECONDS
    i, tp = (measured or {}).get("input_i"), (measured or {}).get("input_tp")
    out = []
    if silent and not any(x is not None and math.isfinite(x) for x in (i, tp)):
        return [_result("loudness", "Loudness", True, "This film has no music, voice or sounds, so it is silent."),
                _result("true_peak", "Peak level", True, "There is no sound to measure.")]
    if i is None or not math.isfinite(i):
        out.append(_result("loudness", "Loudness", False, "The loudness could not be measured (the sound may be silent)."))
    else:
        ok = abs(i - lufs) <= LU_TOLERANCE
        if not ok and short:
            out.append(_result("loudness", "Loudness", True,
                               f"Loudness reads {i:.1f} LUFS against a target of {lufs:g}. This clip is under {SHORT_CLIP_SECONDS} seconds, "
                               "too short to measure loudness reliably, so this is a note, not a failure.",
                               note=True, lufs=round(i, 2), target=lufs))
        else:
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
        pick = "select='" + "+".join(f"eq(n,{n})" for n in numbers) + "'," + f"scale={ffmpeg_tools.JPEG_COLOUR}"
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
              "passes": [c["message"] for c in checks if c["ok"] and not c.get("note")], "failures": failures,
              "notes": [c["message"] for c in checks if c.get("note")],
              "folder": str(folder) if (sheets or kept) else None,
              "sheets": [{"name": p.name, "path": str(p), "from": round(i * SHEET_SECONDS, 2),
                          "to": round(min((i + 1) * SHEET_SECONDS, expected.get("seconds") or (i + 1) * SHEET_SECONDS), 2)}
                         for i, p in enumerate(sheets)],
              "stills": [{**s, "path": str(folder / s["name"])} for s in kept],
              "audio_note": NOT_HEARD, "not_checked": [NOT_HEARD, *not_checked]}
    if _bound():
        try:
            report.update(fingerprint(file))
        except OSError:
            pass
    write_json_atomic(str(report_path(file)), report)
    return report


def deliver(file, *, seconds, frames, fps, lufs=-16, joins=(), kind="master", loudness=None, made_with=None, not_checked=(), silent=False) -> dict:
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
        checks.append(_result("duration", "Length", False, f"The file could not be read to check its length ({why(error, file)})."))
    try:
        if loudness is None:
            loudness = ffmpeg_tools.loudness(file, lufs)
        measured["loudness"] = loudness
        checks += loudness_checks(loudness, lufs, seconds, silent)
    except Exception as error:
        checks.append(_result("loudness", "Loudness", False, f"The loudness could not be measured ({why(error, file)})."))
    try:
        sheets = contact_sheets(file, folder, seconds)
        need = max(1, math.ceil(max(1, round(seconds * SHEET_FPS)) / (SHEET_COLS * SHEET_ROWS)))
        ok = bool(sheets) and abs(len(sheets) - need) <= 1
        checks.append(_result("sheets", "Contact sheets", ok,
                              f"Contact sheets cover the whole film: {len(sheets)} sheet{'s' if len(sheets) != 1 else ''}, "
                              f"{SHEET_FPS} frames a second." if ok else
                              f"The contact sheets do not cover the whole film: {len(sheets)} made, {need} needed.", count=len(sheets)))
    except Exception as error:
        checks.append(_result("sheets", "Contact sheets", False, f"The contact sheets could not be made ({why(error, file)})."))
    try:
        kept = stills(file, folder, frames, fps, joins, seconds)
        count = len({s["join"] for s in kept if "join" in s})
        checks.append(_result("stills", "Stills at the joins", True,
                              "Saved the first frame, the last frame" + (f" and both sides of {count} join{'s' if count != 1 else ''}." if count else "."),
                              count=len(kept)))
    except Exception as error:
        checks.append(_result("stills", "Stills at the joins", False,
                              f"The first, last and join frames could not all be saved ({why(error, file)})."))
        kept = []
    return _finish(file, kind, checks, {"seconds": round(seconds, 4), "frames": frames, "fps": fps, "lufs": lufs}, measured, sheets, kept,
                   ["The picture was checked by measurement only: look at the contact sheets and the join stills.", *not_checked], made_with)


def _silent_master(master, lufs) -> bool:
    """The MP4 an export was made from has no sound to hear either; its own checks say whether that is meant."""
    return all(x is not None and not math.isfinite(x) for x in map(ffmpeg_tools.loudness(master, lufs).get, ("input_i", "input_tp")))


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
            still = not math.isfinite(loud.get("input_i") if loud.get("input_i") is not None else math.nan)
            checks += loudness_checks(loud, lufs, source["seconds"], still and _silent_master(master, lufs))
        else:
            not_checked.append("Loudness: the sound is the master's, copied bit for bit.")
    except Exception as error:
        checks.append(_result("duration", "Length", False, f"The file could not be read to check it ({why(error, file)})."))
    expected = {"seconds": round(measured["master"]["seconds"], 4) if measured.get("master") and measured["master"]["seconds"] else None,
                "master": master.name, "lufs": lufs}
    return _finish(file, "export", checks, expected, measured, not_checked=not_checked)


WORKPRINT_NAME = re.compile(r"(?:16-9|9-16|1-1)-w[1-9][0-9]*\.mp4")


def target_lufs(project) -> float:
    """The loudness a video's renders aim for: a Story Short has its own target."""
    from core import video_audio
    return video_audio.STORY_LUFS if video_audio.is_story(project) else -16


def check_existing(file, project=None, lufs=None) -> dict:
    """The delivery checks on a file that is already on disk (Studio's "Check this file"): a render made before Kairos
    checked finished files, or any file a post names. A Studio MP4 is checked against its video's timeline when the two
    still have the same number of frames; when the video was edited since, or the file is not a Studio render, it is
    checked on its own (plays through, sound and picture the same length, loudness, sheets and stills) and the report
    says the length was not compared. Another format (WebM, MOV, GIF) is checked against the MP4 beside it."""
    file = Path(file)
    fmt = file.suffix.lower().lstrip(".")
    if lufs is None:
        lufs = target_lufs(project) if project is not None else -16
    # A file FFprobe cannot read at all (or no FFprobe on this computer) raises here and stays unchecked, the same for
    # every format: no report is written that a later check would have to overwrite.
    probed = ffmpeg_tools.probe(file)
    if fmt != "mp4":
        master = file.with_suffix(".mp4")
        ffmpeg_tools.probe(master)
        return deliver_export(file, master, fmt, lufs=lufs, seconds=probed["seconds"] if fmt == "gif" else None)
    kind = "workprint" if WORKPRINT_NAME.fullmatch(file.name) else "master"
    video = probed.get("video") or {}
    if project is not None:
        from core import video_audio, video_store
        if video.get("frames") == video_store.frame_count(project):
            return deliver(file, seconds=video_store.duration(project), frames=video_store.frame_count(project), fps=video_store.fps(project),
                           lufs=lufs, joins=joins_of(project), kind=kind, silent=video_audio.silent(project))
    fps = video.get("fps") or 30
    frames = video.get("frames") or max(1, round((probed.get("seconds") or 0) * fps))
    reason = ("the video was edited after this file was rendered" if project is not None else "this file has no Studio timeline to compare with")
    return deliver(file, seconds=probed.get("seconds") or frames / fps, frames=frames, fps=fps, lufs=lufs, kind=kind,
                   not_checked=[f"Length against the timeline: {reason}, so the file was checked on its own."])


UNCHECKED = ("This video file has not had its delivery checks, so it cannot be posted yet (it was made before Kairos checked "
             "finished files, or it changed since). Press Check this file, in Publishing or in Studio's Render tab, or render it again.")


def publish_block(file, fresh=False) -> str | None:
    """Why a finished file may not be posted, in plain words, or None when it may. A file with failed checks is refused
    and the failures are named; a file with no report, or one changed since its report, is unchecked and refused until
    it is checked or rendered again; a workprint is a draft. Notes (a short clip's loudness) never block.
    fresh (posting): with delivery_digest on, the file's bytes are hashed now, never taken from the listing cache."""
    file = Path(file)
    report = load(file)
    try:
        changed = report is not None and file.stat().st_mtime > float(report.get("checked_at") or 0) + 2
    except (OSError, TypeError, ValueError):
        changed = True
    if report is None or changed:
        return UNCHECKED
    if _bound():
        # The report certifies bytes, not a time: a file rewritten within the time allowance, or copied over with its
        # old time, is unchecked again. An older report with no digest is bound to the file on its first use here
        # (after the time check above passed).
        try:
            now = fingerprint(file, fresh=fresh)
        except OSError:
            return UNCHECKED
        if report.get("sha256"):
            if (report.get("bytes"), report["sha256"]) != (now["bytes"], now["sha256"]):
                return UNCHECKED
        else:
            current = load(file)
            # Bind only the report this check read: a newer report written meanwhile (deliver, Check this file) stays.
            if current is not None and current.get("checked_at") == report.get("checked_at") and not current.get("sha256"):
                write_json_atomic(str(report_path(file)), {**current, **now, "bound_later": True})
    if report.get("kind") == "workprint":
        return "This file is a workprint, a half-size draft. Make the master in Studio and post that."
    failures = [str(text) for text in report.get("failures") or []]
    if failures or not report.get("ok"):
        named = " ".join(failures[:6]) or "The delivery checks did not finish."
        more = f" And {len(failures) - 6} more." if len(failures) > 6 else ""
        return (f"This video was delivered with problems, so it cannot be posted. {named}{more} "
                "Fix this in Studio and render it again.")
    return None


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


# -- the status label a person reads first (host feature studio_delivery_status) -------------------------------------------

READY_TO_PREVIEW, MASTER_CHECKED, REVIEW_INCOMPLETE, POSTING_BLOCKED = "Ready to preview", "Master checked", "Review incomplete", "Posting blocked"
STATUS_LABELS = (READY_TO_PREVIEW, MASTER_CHECKED, REVIEW_INCOMPLETE, POSTING_BLOCKED)


def review_limits(video_id, file_name) -> list[str]:
    """What the look-and-fix reviewer could not do for this file, from the latest run that ended on it. A run with no model
    that could look, a look that failed, or pictures left out is a limitation named here, never a pass. A file no run
    ended on has none (it was only checked mechanically)."""
    from core import video_lookfix
    try:
        runs = [r for r in video_lookfix.load(video_id)["runs"] if r.get("final_workprint") == file_name]
    except (OSError, KeyError, TypeError):
        return []
    if not runs:
        return []
    run = runs[-1]
    out = []
    if not run.get("vision"):
        out.append("No model that can look at pictures was available, so only the mechanical checks ran.")
    if run.get("status") not in (None, "done"):
        out.append("The look-and-fix run did not finish (" + str(run.get("status")) + ").")
    for entry in run.get("passes") or []:
        if entry.get("error"):
            out.append("A look failed: " + str(entry["error"])[:160])
        out += [str(x) for x in entry.get("skipped") or []]
    return list(dict.fromkeys(out))


def status_label(report, video_id, file=None) -> dict:
    """One of four labels for a finished file and why: {label, reasons}.
    Posting blocked: a master that failed a check, has no current report, or whose bytes changed since it. Review incomplete:
    a draft that failed a check, or a file whose reviewer was missing, failed or left pictures out. Master checked: a master
    whose delivery checks all passed. Ready to preview: a workprint (a draft) that passed. Sound is never reported as heard."""
    path = Path(file) if file else None
    kind = (report or {}).get("kind") or "master"
    name = (report or {}).get("file") or (path.name if path else "")
    failures = [str(x) for x in (report or {}).get("failures") or []]
    limits = review_limits(video_id, name) if name else []
    if kind != "workprint":
        blocked = publish_block(path) if path is not None else (None if report and report.get("ok") else "failed")
        if blocked:
            return {"label": POSTING_BLOCKED, "reasons": failures[:6] or [str(blocked)]}
    elif failures:
        return {"label": REVIEW_INCOMPLETE, "reasons": failures[:6]}
    if limits:
        return {"label": REVIEW_INCOMPLETE, "reasons": limits}
    return {"label": READY_TO_PREVIEW if kind == "workprint" else MASTER_CHECKED, "reasons": []}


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
                             "-vf", f"scale={ffmpeg_tools.JPEG_COLOUR}",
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
    lines += ["Note: " + text for text in report.get("notes") or []]
    if (report.get("made_with") or {}).get("encoder_note"):
        lines.append(report["made_with"]["encoder_note"])
    if report.get("sheets"):
        lines.append(f"{len(report['sheets'])} contact sheet{'s' if len(report['sheets']) != 1 else ''} across the whole film and "
                     f"{len(report.get('stills') or [])} stills (first, last, both sides of every join) are in Studio's Render tab.")
    lines.append(report["audio_note"])
    return lines
