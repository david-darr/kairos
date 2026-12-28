"""One shot at a time, for Studio's shot list (Studio Film and Video Upgrade plan, S7).

`spans` places every beat on the timeline in seconds and frames. `render_segment` makes one shot alone as a short
workprint MP4 with its stretch of the real soundtrack: the picture is that shot's part from core/video_shotcache.py
(the one place a shot is drawn and keyed by its content, shared with the look-and-fix workprint, so either reuses the
other's part when the settings match), and the sound is the shot's slice of the whole mix. Studio starts it with
`start_segment`; the file is renders/shots/<aspect>-<beat id>.mp4, beside a JSON that records the part key and a hash
of the sound slice it was made from, so the card says when either has changed. A segment is a draft for looking at
one shot: it is never posted, never joined into a master and never replaces the workprint.

Two more things Studio's editor needs from the render pipeline live here so they stay in one place:
- `preview_sound`: the real soundtrack (voice, score, sound plan, sound clips) of the saved version, for the preview
  to play in sync with picture. A line not spoken yet is left silent and named, never invented. Cached by what the
  sound depends on; an AAC file when FFmpeg is here, else a WAV.
- `render_route`: which route a workprint and a master will take on this computer (size, what draws the 3D shots,
  the encoder). The quality tier of three.js shots is measured by the player on this machine, so Studio adds it.
"""
from __future__ import annotations

import asyncio
import contextlib
import hashlib
import json
import re
import secrets
import time
import wave
from pathlib import Path

import numpy as np

from core import (design_render_bridge, ffmpeg_tools, video_audio, video_blender, video_drawn, video_narration, video_render, video_screen, video_shotcache,
                  video_store)
from core.atomic_io import read_json, write_json_atomic

THREE_D = ("stage", "voxel", "story", "shot", "world")
SEGMENT = re.compile(r"(16-9|9-16|1-1)-([a-zA-Z][a-zA-Z0-9_-]{0,47})\.mp4")
SOUND = re.compile(r"sound-[0-9a-f]{16}\.(?:m4a|wav)")
SLICES = re.compile(r"slices-[0-9a-f]{16}\.json")
KEEP_SOUNDS = 3      # preview soundtracks kept per video (the newest)


# -- where each shot sits ------------------------------------------------------------------------------------------------

def spans(project) -> list[dict]:
    """Every beat as a shot: {id, kind, index, start, end, seconds, first, count, into}. `first` and `count` are its
    frames as core/video_shotcache.spans places them (frame f shows time f / fps; a shot starts on the first frame at
    or after its start); a beat shorter than one frame has count 0. `into` is how it hands to the next shot (a film
    shot's own hand-off, else the beat's transition); the last shot's is None."""
    bpm, beats = project.get("bpm", 120), project["beats"]
    placed = {s["id"]: s for s in video_shotcache.spans(project)}
    out, at, nxt = [], 0., video_store.frame_count(project)
    for i, b in enumerate(beats):
        seconds = video_store.beat_seconds(b, bpm)
        into = None
        if i < len(beats) - 1:
            into = (b.get("shot") or {}).get("into_next", "cut") if b["kind"] == "shot" else b.get("transition", "cut")
        out.append({"id": b["id"], "kind": b["kind"], "index": i, "start": round(at, 6), "end": round(at + seconds, 6),
                    "seconds": round(seconds, 6), "first": None, "count": 0, "into": into})
        at += seconds
    for span in reversed(out):      # a beat with no frame of its own sits where the next one starts
        own = placed.get(span["id"])
        span["first"], span["count"] = (own["first_frame"], own["frames"]) if own else (nxt, 0)
        nxt = span["first"]
    return out


def span_of(project, beat_id) -> dict:
    for span in spans(project):
        if span["id"] == beat_id:
            return span
    raise LookupError("No such shot in this video.")


# -- one shot as a short workprint ---------------------------------------------------------------------------------------

def folder(video_id) -> Path:
    return video_store._folder(video_id) / "renders" / "shots"


def segment_name(aspect, beat_id) -> str:
    return f"{aspect.replace(':', '-')}-{beat_id}.mp4"


def segment_file(video_id, name) -> Path:
    if not SEGMENT.fullmatch(name):
        raise LookupError("No such shot video.")
    path = folder(video_id) / name
    if not path.is_file():
        raise LookupError("No such shot video.")
    return path


def segments(video_id, aspect) -> dict:
    """Each shot's video for one aspect: {beat id: {file, url, part, current, seconds, frames, made, encoder_label,
    renderer, version}}. `current` says whether it still shows the shot as the saved version has it: its picture part's
    key (with the encoder it was made with) and its slice of the sound are both unchanged."""
    project = video_store.get(video_id)
    video_render._aspect(project, aspect)
    found = {}
    for span in spans(project):
        path = folder(video_id) / segment_name(aspect, span["id"])
        meta = read_json(str(path.with_suffix(".json")), None)
        if path.is_file() and isinstance(meta, dict):
            found[span["id"]] = (path, meta)
    if not found:
        return {}
    ids = [s["id"] for s in video_shotcache.spans(project)]
    part_keys = {codec: dict(zip(ids, video_shotcache.keys(project, aspect, codec)))
                 for codec in {meta.get("encoder") for _, meta in found.values()}}
    sounds = slice_hashes(project)
    out = {}
    for beat_id, (path, meta) in found.items():
        current = (meta.get("part") is not None and part_keys[meta.get("encoder")].get(beat_id) == meta.get("part")
                   and sounds.get(beat_id) == meta.get("sound"))
        out[beat_id] = {**{k: meta.get(k) for k in ("part", "seconds", "frames", "made", "encoder_label", "renderer", "version")},
                        "file": path.name, "url": f"/api/videos/{video_id}/shots/{path.name}?m={int(path.stat().st_mtime)}",
                        "current": current}
    return out


def start_segment(video_id, aspect, beat_id):
    """Queue one shot's video and return its job at once (polled at /api/video-jobs/<id> like any render). A shot
    already being made for this aspect returns that job."""
    from core import content_lock
    with content_lock.held():
        project = video_store.get(video_id)
        video_render._aspect(project, aspect)
        if beat_id in {b["id"] for b in project["beats"] if b["kind"] == "screen"}:
            video_screen.ready({"beats": [b if b["id"] == beat_id else {"kind": ""} for b in project["beats"]]})
        try:
            span = span_of(project, beat_id)
        except LookupError:
            raise ValueError("beat: this video has no shot with that id.") from None
        if not span["count"]:
            raise ValueError("beat: this shot is shorter than one frame, so it has no picture of its own.")
        problems = video_render.cast_problems(project) + video_render.pack_problems(project)
        if problems:
            raise ValueError("cast: " + " ".join(problems))
        running = [j for j in video_render.jobs_for(video_id) if j.get("kind") == "shot" and j.get("beat") == beat_id and j["aspect"] == aspect
                   and j["status"] != "ready" and not j["status"].startswith("failed:")]
        if running:
            return running[-1]
        if not ffmpeg_tools.find():
            raise RuntimeError(ffmpeg_tools.MISSING)
        if not design_render_bridge.available():
            raise design_render_bridge.Unavailable("Shot videos need the Kairos desktop app. Open the desktop app and try again.")
        job_id = secrets.token_hex(8)
        state = {"id": job_id, "video_id": video_id, "aspect": aspect, "version": project["version"], "status": "queued", "kind": "shot",
                 "mode": "workprint", "beat": beat_id, "uses": video_render.dependencies(project), "sample_of": None}
        return video_render._register(job_id, state, _segment(project, aspect, beat_id, job_id))


def _slice(samples, project, span):
    """The shot's frames' stretch of the whole soundtrack (the same mix the render makes), as 16-bit stereo PCM."""
    fps, rate = video_store.fps(project), video_audio.SR
    a, b = round(span["first"] / fps * rate), round((span["first"] + span["count"]) / fps * rate)
    piece = samples[a:b]
    piece = np.pad(piece, ((0, max(0, b - a - len(piece))), (0, 0)))
    return np.rint(np.clip(piece, -1, 1) * 32767).astype("<i2")


def _sound_hash(pcm) -> str:
    return hashlib.sha256(pcm.tobytes()).hexdigest()[:16]


def slice_hashes(project) -> dict:
    """{beat id: hash of its slice of the sound} for the saved version (lines not spoken yet are silent), made once per
    sound key and kept beside the preview sound."""
    missing = video_narration.missing(project) if video_store.narrated(project) else []
    key = sound_key(project, missing)
    where = video_store._folder(project["id"]) / "renders" / "preview"
    cached = read_json(str(where / f"slices-{key}.json"), None)
    if isinstance(cached, dict):
        return cached
    with video_narration.skipping_missing():
        samples = video_audio.synthesize(project)
    out = {s["id"]: _sound_hash(_slice(samples, project, s)) for s in spans(project) if s["count"]}
    where.mkdir(parents=True, exist_ok=True)
    write_json_atomic(str(where / f"slices-{key}.json"), out)
    for old in sorted((p for p in where.iterdir() if SLICES.fullmatch(p.name)), key=lambda p: p.stat().st_mtime_ns)[:-KEEP_SOUNDS]:
        with contextlib.suppress(OSError):
            old.unlink()
    return out


def _write_slice(path, project, span) -> str:
    """Write the shot's slice of the sound as a 48 kHz stereo WAV; returns its hash."""
    pcm = _slice(video_audio.synthesize(project), project, span)
    with wave.open(str(path), "wb") as out:
        out.setnchannels(2)
        out.setsampwidth(2)
        out.setframerate(video_audio.SR)
        out.writeframes(pcm.tobytes())
    return _sound_hash(pcm)


def _mux(picture, sound, out, seconds):
    ffmpeg_tools._run([ffmpeg_tools.find(), "-v", "error", "-y", "-i", str(picture), "-i", str(sound), "-map", "0:v:0", "-map", "1:a:0",
                       "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-shortest", "-movflags", "+faststart", str(out)],
                      max(60, seconds * 4), "join the shot's picture and sound")


async def render_segment(project, aspect, beat_id, state):
    """Make one shot's video: speak its lines if needed, take its picture part from core/video_shotcache.part (drawn
    at workprint size, three.js, no supersampling, unless a part with the same key is on disk), and lay its slice of
    the soundtrack under it. Returns the output path. `state` (a job record) gets its progress."""
    if video_store.narrated(project):
        async with video_render._machine():
            state["status"] = "narrating"      # a line's length sets its shot's place: speak first, as a render does
            project = await video_render._thread_done(video_narration.prepare, project["id"])
        video_render.adopt(state, project)
    if beat_id in {b["id"] for b in video_drawn.missing(project, aspect)}:
        state["status"] = "drawing the shot"
        await video_drawn.ready({**project, "beats": [b if b["id"] == beat_id else {**b, "kind": ""} for b in project["beats"]]}, aspect)
    made = await video_shotcache.part(project, aspect, beat_id, state)
    span = span_of(project, beat_id)
    fps = video_store.fps(project)
    where = folder(project["id"])
    where.mkdir(parents=True, exist_ok=True)
    out = where / segment_name(aspect, beat_id)
    sound, temp = out.with_name(out.stem + ".partial.wav"), out.with_name(out.stem + ".partial.mp4")
    try:
        state["status"] = "adding the sound"
        heard = await video_render._thread_done(_write_slice, sound, project, span)
        await video_render._thread_done(_mux, made["path"], sound, temp, span["count"] / fps)
        temp.replace(out)
    finally:
        for leftover in (sound, temp):
            leftover.unlink(missing_ok=True)
        if made.get("lease"):       # studio_cache_keys: the part was held while this job read it
            from core import studio_leases
            studio_leases.release(made["lease"])
    tier = (video_render._stage_info(project, made["meta"].get("layouts") or []) or {}).get("tier")
    meta = {"part": made["key"], "sound": heard, "beat": beat_id, "aspect": aspect, "version": project["version"],
            "seconds": round(span["count"] / fps, 4), "frames": span["count"], "first": span["first"], "made": time.time(),
            "reused": not made["drawn"], "encoder": made["codec"], "encoder_label": made["encoder_label"],
            "renderer": "threejs" if any(b["kind"] in THREE_D for b in project["beats"]) else "2d-engine", **({"tier": tier} if tier else {})}
    write_json_atomic(str(out.with_suffix(".json")), meta)
    state.update(meta)
    return out


async def _segment(project, aspect, beat_id, job_id):
    state = video_render._jobs[job_id]
    try:
        out = await render_segment(project, aspect, beat_id, state)
        state.update(status="ready", file=out.name, url=f"/api/videos/{project['id']}/shots/{out.name}?m={int(out.stat().st_mtime)}")
    except asyncio.CancelledError:
        state["status"] = "failed: cancelled"
    except Exception as error:
        state["status"] = "failed: " + str(error)[:1500]


# -- the preview's sound -------------------------------------------------------------------------------------------------

def sound_key(project, missing=()) -> str:
    """What the soundtrack depends on: the whole saved project but its name and bookkeeping, and which lines are spoken."""
    keep = {k: v for k, v in project.items() if k not in ("title", "version", "updated", "created", "owner", "chat_ids", "visible_to")}
    return hashlib.sha256(json.dumps([keep, sorted(missing)], sort_keys=True, separators=(",", ":"), default=str).encode()).hexdigest()[:16]


def preview_sound(video_id, solo=False) -> dict:
    """The saved version's soundtrack for the editor's preview: {url, key, seconds, version, missing, format}. Lines not
    spoken yet are silent and listed in `missing` (Narrate speaks them). Made once per sound key."""
    project = video_store.get(video_id)
    missing = video_narration.missing(project) if video_store.narrated(project) else []
    from core import studio_audio_edit
    solo = bool(solo) and studio_audio_edit.has_solo(project)      # only with a clip soloed and studio_audio_edit on
    key = sound_key(project, missing)
    if solo:
        key = hashlib.sha256((key + ":solo").encode()).hexdigest()[:16]
    where = video_store._folder(video_id) / "renders" / "preview"
    where.mkdir(parents=True, exist_ok=True)
    have = [p for p in (where / f"sound-{key}.m4a", where / f"sound-{key}.wav") if p.is_file()]
    if not have:
        wav = where / f"sound-{key}.partial.wav"
        try:
            with video_narration.skipping_missing():
                video_audio.write_wav(wav, project, solo=True) if solo else video_audio.write_wav(wav, project)
            if ffmpeg_tools.find():
                made = where / f"sound-{key}.m4a"
                part = where / f"sound-{key}.partial.m4a"
                ffmpeg_tools._run([ffmpeg_tools.find(), "-v", "error", "-y", "-i", str(wav), "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart",
                                   str(part)], max(60, video_store.duration(project)), "encode the preview's sound")
                part.replace(made)
            else:
                made = where / f"sound-{key}.wav"
                wav.replace(made)
            have = [made]
        finally:
            for leftover in where.glob(f"sound-{key}.partial.*"):
                leftover.unlink(missing_ok=True)
        # Keep the newest few: the editor asks again after every saved edit.
        for old in sorted((p for p in where.iterdir() if SOUND.fullmatch(p.name)), key=lambda p: p.stat().st_mtime_ns)[:-KEEP_SOUNDS]:
            with contextlib.suppress(OSError):
                old.unlink()
    made = have[0]
    return {"url": f"/api/videos/{video_id}/preview-sound/{made.name}", "key": key, "seconds": round(video_store.duration(project), 4),
            "version": project["version"], "missing": missing, "format": made.suffix[1:], **({"solo": True} if solo else {})}


def preview_sound_file(video_id, name) -> Path:
    if not SOUND.fullmatch(name):
        raise LookupError("No such preview sound.")
    path = video_store._folder(video_id) / "renders" / "preview" / name
    if not path.is_file():
        raise LookupError("No such preview sound.")
    return path


# -- which route a workprint and a master take on this computer ----------------------------------------------------------

RENDERER_LABELS = {"threejs": "three.js (built in)", "2d-engine": "Kairos's 2D engine", "blender": "Blender Eevee"}


def render_route(project, aspect=None) -> dict:
    """{fps, three_d, ffmpeg, workprint: {...}, master: {...}, blender: {...}}, each route with its width, height, renderer,
    renderer_label, supersampling and encoder_label. Blender is named only when this computer has it (never a
    dependency); a film or world shot always draws with three.js."""
    from core import blender_tools
    has3d = any(b["kind"] in THREE_D for b in project["beats"])
    master_renderer = video_blender.effective(project)
    found = ffmpeg_tools.find()
    try:
        work_encoder = ffmpeg_tools.workprint_encoder() if found else None
    except RuntimeError:
        work_encoder = None
    blender = blender_tools.detect() if any(b["kind"] == "stage" for b in project["beats"]) else {"supported": False, "version": None}
    aspect = aspect if aspect in project["aspects"] else project["aspects"][0]
    route = lambda size, renderer, encoder, ss: {"width": size[0], "height": size[1], "renderer": renderer,     # noqa: E731
                                                 "renderer_label": RENDERER_LABELS.get(renderer, renderer) + (f" {blender['version']}" if renderer == "blender" and blender.get("version") else ""),
                                                 "supersampled": ss and renderer != "2d-engine", "encoder": encoder and encoder["codec"],
                                                 "encoder_label": encoder["label"] if encoder else None}
    return {"fps": video_store.fps(project), "three_d": has3d, "ffmpeg": bool(found), "aspect": aspect,
            "workprint": route(video_render.workprint_size(aspect), "threejs" if master_renderer == "blender" else master_renderer, work_encoder, False),
            "master": route(video_store.ASPECTS[aspect], master_renderer, dict(ffmpeg_tools.MASTER_ENCODER) if found else None, True),
            "blender": {"stage_shots": any(b["kind"] == "stage" for b in project["beats"]), "installed": bool(blender.get("supported")),
                        "version": blender.get("version"), "picked": project.get("renderer") == "blender"},
            "notes": video_blender.renderer_note(project)}
