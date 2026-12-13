"""A workprint made shot by shot, so a later workprint re-renders only the shots that changed (Studio Film and Video
Upgrade, step S6: the look-and-fix loop re-renders only what it edited).

A normal workprint (core/video_render.py, mode "workprint") draws the whole film in one worker job. This one draws each
beat (a shot) as its own picture-only part, at the workprint's size and settings, and keeps the parts on disk named by
a key over everything that draws their frames: the long-video chapter key (core/video_longform.chapter_keys: the motion
engine's files, the look, the aspect, the cast and pack pins, the beat as measured, the beat on each side of it, the
kinds and ids before it, its sub-frame offset and frame count, the overlay clips over it), plus the workprint's size and
encoder. A part whose key is on disk is reused; the rest are drawn. The parts are joined by copying the pictures
(core/ffmpeg_tools.join, one encoder setting for all of them), the whole video's soundtrack goes under them with one
loudness pass, and the finished file gets the delivery checks (core/video_delivery.py) like any workprint.

Because a shot's key names the beats on each side (transitions and captions cross a join), an edit to one shot draws
that shot and its two neighbours again. Inserting, removing or changing the kind of a beat draws every later shot again
(the layout's composition order). A change to the whole video (look, cast, style, frame rate, captions) draws them all.

Studio's shot list draws one shot alone through `part` (core/video_shots.py lays that shot's stretch of the sound
under it), so a shot made from its card and a look-and-fix workprint share parts when their settings match.

The file is an ordinary workprint (<aspect>-wN.mp4) beside the others in Studio. Parts no longer used by the latest
workprint are removed when it finishes. They live in renders/shots-<aspect>/parts, counted as saved parts on Studio's
disk line.
"""
from __future__ import annotations

import asyncio
import io
import math
import secrets
import shutil
import time
from pathlib import Path

from PIL import Image

from core import (design_render_bridge, ffmpeg_tools, video_audio, video_checks, video_longform, video_render, video_store,
                  video_world)
from core.atomic_io import read_json, write_json_atomic


def folder(video_id, aspect) -> Path:
    return video_store._folder(video_id) / "renders" / f"shots-{aspect.replace(':', '-')}" / "parts"


def spans(project) -> list[dict]:
    """One span per beat with at least one frame: {id, title, first, last (beat indexes, last exclusive), start, end,
    first_frame, frames}. Frame f shows time f / fps; together the spans hold every frame of the video exactly once."""
    beats, rate = project["beats"], video_store.fps(project)
    total = video_store.frame_count(project)
    starts, at = [], 0.
    for beat in beats:
        starts.append(at)
        at += video_store.beat_seconds(beat, project.get("bpm", 120))
    firsts = [min(total, math.ceil(s * rate - 1e-7)) for s in starts] + [total]
    out = []
    for i, beat in enumerate(beats):
        frames = firsts[i + 1] - firsts[i]
        if frames > 0:
            out.append({"id": beat["id"], "title": beat["id"], "first": i, "last": i + 1, "start": starts[i],
                        "end": starts[i + 1] if i + 1 < len(beats) else at, "first_frame": firsts[i], "frames": frames})
    return out


def keys(project, aspect, codec) -> list[str]:
    """Each shot part's key (see the module notes)."""
    extra = {"workprint": video_render.WORKPRINT_SCALE, "codec": codec}
    return video_longform.chapter_keys(project, aspect, "threejs", spans(project), extra)


def plan(project, aspect, codec) -> list[dict]:
    """Which shots a workprint would draw and which it would reuse: [{id, key, frames, reuse}]."""
    parts = folder(project["id"], aspect)
    return [{"id": s["id"], "key": k, "frames": s["frames"], "reuse": _part_ok(parts, k, s["frames"])}
            for s, k in zip(spans(project), keys(project, aspect, codec))]


def _part_ok(parts, key, frames) -> bool:
    meta = read_json(str(parts / f"{key}.json"), None)
    return (parts / f"{key}.mp4").is_file() and isinstance(meta, dict) and meta.get("frames") == frames


async def _shot(project, aspect, span, key, parts, route, state, done_before, total):
    """Draw one shot's frames into its part. Returns the seconds spent."""
    rate = video_store.fps(project)
    middle = span["first_frame"] + span["frames"] // 2
    temp = parts / f"{key}.partial.mp4"
    encoder = await asyncio.to_thread(lambda: ffmpeg_tools.Encoder(temp, None, fps=rate, video_args=route["args"]))
    seen, began, layouts, sample = 0, time.monotonic(), [], None
    try:
        job = video_render._job(project, aspect, secrets.token_hex(8), frame_times=[middle / rate],
                                frames=(span["first_frame"], span["frames"]), workprint=True)

        async def consume(frames, layout):
            nonlocal seen, sample
            layouts.extend(layout)

            def feed():
                for frame in frames:
                    encoder.write(frame)
            await asyncio.wait_for(asyncio.to_thread(feed), timeout=60)
            for frame in frames:
                if span["first_frame"] + seen == middle:
                    sample = frame
                seen += 1
            state["status"] = f"rendering {done_before + seen}/{total}"

        await design_render_bridge.video(job, consume)
        await asyncio.to_thread(encoder.finish)
        encoder = None
        spent = time.monotonic() - began
        counted = await asyncio.to_thread(ffmpeg_tools.count_frames, temp)
        if counted != span["frames"]:
            raise RuntimeError(f"shot {span['id']} has {counted} frames, not {span['frames']}")
        if sample:
            (parts / f"{key}-{middle}.jpg").write_bytes(sample)
        write_json_atomic(str(parts / f"{key}.json"), {"frames": span["frames"], "first_frame": span["first_frame"], "beat": span["id"],
                                                       "seconds": round(spent, 2), "samples": [middle] if sample else [],
                                                       "layouts": layouts[:40], "codec": route["codec"], "at": time.time()})
        temp.replace(parts / f"{key}.mp4")
        return spent
    finally:
        if encoder:
            await asyncio.to_thread(encoder.abort)
        temp.unlink(missing_ok=True)


async def part(project, aspect, beat_id, state) -> dict:
    """One shot's picture-only part (drawn now unless its key is on disk), for a single shot on its own: Studio's shot
    list (core/video_shots.py) lays the shot's sound under it. The same parts a workprint uses, so a shot made from its
    card and a look-and-fix workprint reuse each other's parts when the settings match. `project` is narrated and saved.
    Returns {path, key, span, codec, encoder_label, meta, drawn}. Holds the render machine while it draws."""
    shot_spans = spans(project)
    index = next((i for i, s in enumerate(shot_spans) if s["id"] == beat_id), None)
    if index is None:
        raise LookupError("This shot is shorter than one frame, so it has no picture of its own.")
    span, parts = shot_spans[index], folder(project["id"], aspect)
    parts.mkdir(parents=True, exist_ok=True)
    for retry in (False, True):
        route = await asyncio.to_thread(ffmpeg_tools.workprint_encoder)
        key = keys(project, aspect, route["codec"])[index]
        if _part_ok(parts, key, span["frames"]):
            return {"path": parts / f"{key}.mp4", "key": key, "span": span, "codec": route["codec"], "encoder_label": route["label"],
                    "meta": read_json(str(parts / f"{key}.json"), {}), "drawn": False}
        failed = None
        async with video_render._machine():
            state["status"] = f"rendering 0/{span['frames']} (shot {span['id']})"
            try:
                await _shot(project, aspect, span, key, parts, route, state, 0, span["frames"])
            except RuntimeError as error:
                # As in a workprint: the NVIDIA encoder failed in a real part, so this session moves to the processor.
                if retry or route["codec"] != "h264_nvenc" or not str(error).startswith("FFmpeg"):
                    raise
                failed = str(error)
        if failed is None:
            return {"path": parts / f"{key}.mp4", "key": key, "span": span, "codec": route["codec"], "encoder_label": route["label"],
                    "meta": read_json(str(parts / f"{key}.json"), {}), "drawn": True}
        await asyncio.to_thread(ffmpeg_tools.encoder_failed, "h264_nvenc", failed)
        state["encoder_retry"] = ffmpeg_tools.FAILED_NOTE


def _clean_stale(parts, keep):
    for path in parts.iterdir():
        if path.is_file() and path.name.split(".")[0].split("-")[0] not in keep:
            path.unlink(missing_ok=True)


def _upscaled(raw, size):
    with Image.open(io.BytesIO(raw)) as image:
        out = io.BytesIO()
        image.convert("RGB").resize(size, Image.BILINEAR).save(out, "JPEG", quality=90)
        return out.getvalue()


async def workprint(project, aspect, state) -> dict:
    """Make a workprint of `project` (already narrated, saved) shot by shot, reusing every part on disk whose key still
    matches. `state` is the calling job's record (status lines go there). Returns {file, path, seconds, frames,
    rendered: [shot ids drawn], reused: [shot ids reused], render_seconds, delivery, delivered, problems, notes,
    encoder, encoder_label, width, height}. Takes the render machine one shot at a time, so other renders can run
    between shots."""
    lock = video_render._machine()
    video_id = project["id"]
    parts = folder(video_id, aspect)
    parts.mkdir(parents=True, exist_ok=True)
    for leftover in parts.glob("*.partial.mp4"):
        leftover.unlink(missing_ok=True)
    route = await asyncio.to_thread(ffmpeg_tools.workprint_encoder)
    shot_spans, shot_keys = spans(project), keys(project, aspect, route["codec"])
    total = sum(s["frames"] for s in shot_spans)
    if total != video_store.frame_count(project):
        raise RuntimeError(f"the shots hold {total} frames, not the video's {video_store.frame_count(project)}")
    rendered, reused, spent, done = [], [], 0., 0
    for span, key in zip(shot_spans, shot_keys):
        if _part_ok(parts, key, span["frames"]):
            reused.append(span["id"])
        else:
            failed = None
            async with lock:
                state["status"] = f"rendering {done}/{total} (shot {span['id']})"
                try:
                    spent += await _shot(project, aspect, span, key, parts, route, state, done, total)
                except RuntimeError as error:
                    # The NVIDIA encoder passed its test and failed in a real part: this session moves to the processor,
                    # and every part of this workprint is drawn again with it (the parts must share one encoder setting).
                    if route["codec"] != "h264_nvenc" or not str(error).startswith("FFmpeg") or state.get("encoder_retry"):
                        raise
                    failed = str(error)
            if failed is not None:
                await asyncio.to_thread(ffmpeg_tools.encoder_failed, "h264_nvenc", failed)
                state["encoder_retry"] = ffmpeg_tools.FAILED_NOTE
                return await workprint(project, aspect, state)
            rendered.append(span["id"])
        done += span["frames"]
    renders = video_store._folder(video_id) / "renders"
    slug = aspect.replace(":", "-")
    wav, voice = renders / "soundtrack.wav", {}
    lufs = video_audio.STORY_LUFS if video_audio.is_story(project) else -16
    n = 1
    while (renders / f"{slug}-w{n}.mp4").exists():
        n += 1
    out = renders / f"{slug}-w{n}.mp4"
    temp = out.with_name(out.stem + ".partial.mp4")
    try:
        async with lock:
            state["status"] = "joining the shots"
            await video_render._thread_done(video_audio.write_wav, wav, project, voice)
            await video_render._thread_done(lambda: ffmpeg_tools.join([parts / f"{k}.mp4" for k in shot_keys], wav, temp, lufs=lufs))
            counted = await video_render._thread_done(ffmpeg_tools.count_frames, temp)
            if counted != total:
                raise RuntimeError(f"the joined workprint has {counted} frames, not {total}")
            measured = await video_render._thread_done(ffmpeg_tools.loudness, temp, *([lufs] if lufs != -16 else []))
        samples, layouts = [], []
        for key in shot_keys:
            meta = read_json(str(parts / f"{key}.json"), {})
            layouts += meta.get("layouts", [])
            for i in meta.get("samples", []):
                path = parts / f"{key}-{i}.jpg"
                if path.is_file():
                    samples.append((i, path.read_bytes()))
        samples.sort()
        size = video_store.ASPECTS[aspect]
        frames = await asyncio.to_thread(lambda: [_upscaled(raw, size) for _, raw in samples])
        times = [i / video_store.fps(project) for i, _ in samples]
        notes = video_checks.check(project, aspect, layouts, frames, measured, voice or None)
        notes += video_checks.overlay_notes(project, aspect, layouts, frames, times)
        notes += video_render.pack_notes(project)
        notes += video_world.rule_notes(project, layouts)
        temp.replace(out)
        w, h = video_render.workprint_size(aspect)
        checked = await video_render.deliver(state, project, out, lufs=lufs, kind="workprint", loudness=measured, made_with={
            "encoder": route["codec"], "encoder_label": route["label"], "renderer": "threejs", "width": w, "height": h,
            **({"encoder_note": route["note"]} if route.get("note") else {})})
    finally:
        temp.unlink(missing_ok=True)
    _clean_stale(parts, set(shot_keys))
    return {**checked, "file": out.name, "path": str(out), "seconds": round(video_store.duration(project), 2), "frames": total,
            "rendered": rendered, "reused": reused, "render_seconds": round(spent, 2), "notes": list(dict.fromkeys(notes)),
            "loudness": measured, "encoder": route["codec"], "encoder_label": route["label"], "width": w, "height": h,
            "url": f"/api/videos/{video_id}/renders/{out.name}"}


def clean(video_id) -> int:
    """Remove every saved shot part of a video (all aspects). The next look-and-fix workprint draws every shot."""
    freed = 0
    for aspect in video_store.ASPECTS:
        root = folder(video_id, aspect).parent
        if root.is_dir():
            freed += sum(p.stat().st_size for p in root.rglob("*") if p.is_file())
            shutil.rmtree(root, ignore_errors=True)
    return freed
