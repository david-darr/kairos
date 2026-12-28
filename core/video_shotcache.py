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
import hashlib
import io
import json
import math
import os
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


def keyed() -> bool:
    """Host feature studio_cache_keys: the key names every visible dependency, parts are leased while a job reads them and
    only unleased ones are pruned, and the soundtrack is kept under its own key (module notes below)."""
    from core import host_features
    return host_features.enabled("studio_cache_keys")


def keys(project, aspect, codec) -> list[str]:
    """Each shot part's key (see the module notes). With studio_cache_keys the key also names the quality tier, the look's
    typography and the digest of every picture or video file the shot shows (the renderer's files, the look, the aspect,
    the shot's own data with the beats either side of it, the camera and the overlay clips are in it already)."""
    extra = {"workprint": video_render.WORKPRINT_SCALE, "codec": codec}
    if not keyed():
        return video_longform.chapter_keys(project, aspect, "threejs", spans(project), extra)
    extra.update(tier="workprint", typography=typography(project))
    shot_spans = spans(project)
    base = video_longform.chapter_keys(project, aspect, "threejs", shot_spans, extra)
    return [hashlib.sha256(json.dumps([key, sources(project, span)], sort_keys=True).encode("utf-8")).hexdigest()[:24]
            for key, span in zip(base, shot_spans)]


# -- what a shot part depends on that its beat data does not say (studio_cache_keys) ------------------------------------

def typography(project) -> str:
    """The look's type: its font faces and font tokens, and the caption style, which sets how words are drawn."""
    from core import video_direction
    system = video_direction.system(project) or {}
    tokens = system.get("tokens") or {}
    body = {"fonts": system.get("fonts") or [], "tokens": {k: v for k, v in tokens.items() if "font" in str(k).lower() or "type" in str(k).lower()},
            "caption_style": (project.get("narration") or {}).get("caption_style"), "captions": (project.get("narration") or {}).get("captions", True)}
    return hashlib.sha256(json.dumps(body, sort_keys=True, default=str).encode("utf-8")).hexdigest()[:16]


_DIGESTS: dict = {}


def _digest(path: Path) -> str | None:
    try:
        stat = path.stat()
    except OSError:
        return None
    if path.is_dir():       # a video file's decoded frames (core/video_media.py): their names and sizes; reading them all would take long
        with os.scandir(path) as frames:
            listed = sorted((f.name, f.stat().st_size) for f in frames)
        return hashlib.sha256(json.dumps(listed).encode("utf-8")).hexdigest()
    mark = (str(path), stat.st_size, stat.st_mtime_ns)
    if mark not in _DIGESTS:
        _DIGESTS[mark] = hashlib.sha256(path.read_bytes()).hexdigest()
    return _DIGESTS[mark]


def sources(project, span) -> dict:
    """{asset name: the sha256 of the file on disk} for every picture or video file this shot shows: its own image and the
    image and video clips over it. A file that is gone or was swapped under its name changes the key, never the name."""
    from core import video_tracks
    names = {b.get("image") for b in project["beats"][span["first"]:span["last"]] if b.get("image")}
    rate = video_store.fps(project)
    for clip in video_tracks.clips_in(project, span["start"] - 1 / rate, span["end"] + 1 / rate):
        names |= {clip.get(k) for k in ("image", "video") if clip.get(k)}
    folder = video_store._folder(project["id"])
    out = {}
    for name in sorted(n for n in names if isinstance(n, str)):
        out[name] = _digest(folder / name) if name.startswith("assets/") else _digest(folder / "media" / name.split("/", 1)[-1]) if name.startswith("media/") else None
    return out


def mix_dependencies(project) -> dict:
    """What the soundtrack depends on (apart from any picture): the clock's mix key (narration text, voice and speed, every
    sound clip's file, in, out, start, volume and fades, the music and the beat timing), the cue map the sound design reads
    (the beats' sound, story and world data, the transitions that make sounds, the sound plan itself) and the gain."""
    from core import video_clock, video_sound, video_tracks
    cues = [[b["id"], b.get("sound"), b.get("sfx"), b.get("story"), b.get("world"), b.get("flashback"), b.get("transition")] for b in project["beats"]]
    plan = video_sound.plan(project) if video_sound.designed(project) else None
    sounds = [[c.get(k) for k in ("id", "solo", "link", "tail", "loop_of")] for t in video_tracks.tracks_of(project) if t.get("kind") == "audio"
              for c in t.get("clips") or []]
    return {"mix": video_clock.mix_key(project), "clips": sounds, "cues": hashlib.sha256(json.dumps(cues, sort_keys=True, default=str).encode()).hexdigest()[:16],
            "plan": hashlib.sha256(json.dumps(plan, sort_keys=True, default=str).encode()).hexdigest()[:16] if plan else None,
            "seed": video_sound.seed_of(project) if plan else None, "gain": (project.get("music") or {}).get("volume"),
            "lufs": video_audio.STORY_LUFS if video_audio.is_story(project) else -16}


def mix_key(project) -> str:
    return hashlib.sha256(json.dumps(mix_dependencies(project), sort_keys=True, default=str).encode()).hexdigest()[:24]


def mixes_folder(video_id) -> Path:
    return video_store._folder(video_id) / "renders" / "mixes"


def mix(project, voice) -> tuple[Path, bool]:
    """The soundtrack wav of `project` under its own mix key: (path, reused). A reused mix fills `voice` (the narration levels
    the checks read) from the report kept beside it, so a change that touches only pictures (a text colour) never makes the
    audio again. A new mix is written whole under a temporary name and promoted."""
    key = mix_key(project)
    folder = mixes_folder(project["id"])
    folder.mkdir(parents=True, exist_ok=True)
    wav, note = folder / f"{key}.wav", folder / f"{key}.json"
    kept = read_json(str(note), None)
    if wav.is_file() and isinstance(kept, dict):
        voice.update(kept.get("voice") or {})
        return wav, True
    temp = folder / f"{key}.partial.wav"
    try:
        video_audio.write_wav(temp, project, voice)
        temp.replace(wav)
    finally:
        temp.unlink(missing_ok=True)
    write_json_atomic(str(note), {"voice": {k: v for k, v in voice.items() if isinstance(v, (int, float, str, bool, type(None)))}, "at": time.time()})
    return wav, False


KEEP_MIXES = 3


def prune_mixes(video_id, keep) -> list[str]:
    """Keep the newest few mixes and every one a job is reading; remove the rest."""
    from core import studio_leases
    folder = mixes_folder(video_id)
    if not folder.is_dir():
        return []
    held = studio_leases.leased(video_id)
    found = sorted({p.name.split(".")[0] for p in folder.glob("*.wav") if ".partial" not in p.name}, key=lambda k: (folder / f"{k}.wav").stat().st_mtime, reverse=True)
    spare = [k for k in found if k not in keep and k not in held][max(0, KEEP_MIXES - len(keep) - len(held)):]
    gone = []
    for key in spare:
        for suffix in (".wav", ".json"):
            (folder / f"{key}{suffix}").unlink(missing_ok=True)
        gone.append(key)
    return gone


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
        # studio_cache_keys: the caller (a single shot's job) holds this lease while it reads the part and releases it
        # (`made["lease"]`); a failure here releases it before the error leaves.
        token = None
        if keyed():
            from core import studio_leases
            token = studio_leases.acquire(project["id"], (key,), holder=str(state.get("id") or ""))
        handed = False
        try:
            if _part_ok(parts, key, span["frames"]):
                handed = True
                return {"path": parts / f"{key}.mp4", "key": key, "span": span, "codec": route["codec"], "encoder_label": route["label"],
                        "meta": read_json(str(parts / f"{key}.json"), {}), "drawn": False, "lease": token}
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
                handed = True
                return {"path": parts / f"{key}.mp4", "key": key, "span": span, "codec": route["codec"], "encoder_label": route["label"],
                        "meta": read_json(str(parts / f"{key}.json"), {}), "drawn": True, "lease": token}
        finally:
            if token and not handed:
                studio_leases.release(token)
        await asyncio.to_thread(ffmpeg_tools.encoder_failed, "h264_nvenc", failed)
        state["encoder_retry"] = ffmpeg_tools.FAILED_NOTE


def _clean_stale(parts, keep, video_id=None):
    if video_id and keyed():      # studio_cache_keys: only parts no running job holds
        from core import studio_leases
        studio_leases.prune(parts, video_id, keep)
        return
    for path in parts.iterdir():
        if path.is_file() and path.name.split(".")[0].split("-")[0] not in keep:
            path.unlink(missing_ok=True)


def _upscaled(raw, size):
    with Image.open(io.BytesIO(raw)) as image:
        out = io.BytesIO()
        image.convert("RGB").resize(size, Image.BILINEAR).save(out, "JPEG", quality=90)
        return out.getvalue()


async def workprint(project, aspect, state) -> dict:
    """The workprint (below). With studio_cache_keys the job holds a lease on every part and the mix it reads until it ends, so
    another job's clean-up never removes a file this one is joining."""
    if not keyed():
        return await _workprint(project, aspect, state)
    from core import studio_leases
    token = studio_leases.acquire(project["id"], (), holder=str(state.get("id") or ""))
    try:
        return await _workprint(project, aspect, state, token)
    finally:
        studio_leases.release(token)


async def _workprint(project, aspect, state, token=None) -> dict:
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
    if token:
        from core import studio_leases
        studio_leases.extend(token, [*shot_keys, mix_key(project)])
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
                return await _workprint(project, aspect, state, token)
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
            if token:     # studio_cache_keys: the mix is kept under its own key, so a picture-only change never makes it again
                wav, mix_reused = await video_render._thread_done(mix, project, voice)
                state["mix_reused"] = mix_reused
            else:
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
        video_store.mark_workprint(video_id, project["version"], out.name)
        w, h = video_render.workprint_size(aspect)
        checked = await video_render.deliver(state, project, out, lufs=lufs, kind="workprint", loudness=measured, made_with={
            "encoder": route["codec"], "encoder_label": route["label"], "renderer": "threejs", "width": w, "height": h,
            **({"encoder_note": route["note"]} if route.get("note") else {})})
    finally:
        temp.unlink(missing_ok=True)
    _clean_stale(parts, set(shot_keys), video_id)
    if token:
        prune_mixes(video_id, {mix_key(project)})
    return {**checked, "file": out.name, "path": str(out), "seconds": round(video_store.duration(project), 2), "frames": total,
            "rendered": rendered, "reused": reused, **({"mix_reused": state.get("mix_reused")} if token else {}), "render_seconds": round(spent, 2), "notes": list(dict.fromkeys(notes)),
            "loudness": measured, "encoder": route["codec"], "encoder_label": route["label"], "width": w, "height": h,
            "url": f"/api/videos/{video_id}/renders/{out.name}"}


def clean(video_id) -> int:
    """Remove every saved shot part of a video (all aspects). The next look-and-fix workprint draws every shot."""
    freed = 0
    held = set()
    if keyed():       # studio_cache_keys: a part a running job reads stays
        from core import studio_leases
        held = studio_leases.leased(video_id)
    for aspect in video_store.ASPECTS:
        root = folder(video_id, aspect).parent
        if root.is_dir():
            if held:
                for path in (root / "parts").glob("*") if (root / "parts").is_dir() else ():
                    if path.is_file() and path.name.split(".")[0].split("-")[0] not in held:
                        freed += path.stat().st_size
                        path.unlink(missing_ok=True)
                continue
            freed += sum(p.stat().st_size for p in root.rglob("*") if p.is_file())
            shutil.rmtree(root, ignore_errors=True)
    return freed


def cache_report(project, aspect, codec=None) -> dict:
    """What a workprint would reuse and draw, which parts and mix are held by a running job, and the mix's own key
    (host feature studio_cache_keys). `codec` defaults to this computer's workprint encoder."""
    from core import studio_leases
    if codec is None:
        try:
            codec = ffmpeg_tools.workprint_encoder()["codec"] if ffmpeg_tools.find() else "libx264"
        except RuntimeError:
            codec = "libx264"
    key = mix_key(project)
    held = studio_leases.leased(project["id"])
    shots = [{**item, "leased": item["key"] in held} for item in plan(project, aspect, codec)]
    return {"aspect": aspect, "codec": codec, "shots": shots, "draw": [s["id"] for s in shots if not s["reuse"]],
            "mix": {"key": key, "reuse": (mixes_folder(project["id"]) / f"{key}.wav").is_file(), "leased": key in held},
            "held_by": [h["holder"] for h in studio_leases.holders(project["id"])]}
