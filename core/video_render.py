"""Serialize video captures and stream frames into an external encoder.

Only contact-sheet frames and a thumbnail stay in memory. A project version
is pinned in its signed player URL so edits during capture cannot change it.
"""
from __future__ import annotations
import asyncio
import io
import math
import secrets
import time
from urllib.parse import quote
import weakref
from PIL import Image
from core import (accounts, design_render, design_render_bridge, ffmpeg_tools, video_audio, video_blender, video_checks, video_delivery, video_direction, video_drawn, video_filmed, video_screen,
                  video_longform, video_narration, video_plan, video_store, video_world)

_jobs = {}
_owners = {}  # job id -> the account that started it; a job is only visible to that account
_tasks = {}
_locks = weakref.WeakKeyDictionary()
_last_preview = {}


def _machine():
    loop = asyncio.get_running_loop()
    return _locks.setdefault(loop, asyncio.Lock())


def outline(project):
    start, out = 0., []
    for beat in project["beats"]:
        end = start + video_store.beat_seconds(beat, project["bpm"])
        out.append({**beat, "start": start, "end": end})
        start = end
    return out


def thumb_frame(project, fps=30):
    """The thumbnail frame: the middle of the beat playing a quarter of the way in, where its text has settled.
    A flat quarter-way frame can land on a transition and come out blank (2026-11-05 pass)."""
    beats = outline(project)
    quarter = beats[-1]["end"] * .25
    beat = next((b for b in beats if b["start"] <= quarter < b["end"]), beats[0])
    if beat["kind"] == "end" and len(beats) > 1:
        beat = beats[0]
    return int((beat["start"] + beat["end"]) / 2 * fps)


def _aspect(project, aspect):
    if aspect not in project["aspects"]:
        raise ValueError("aspect: choose one of this video's aspects: " + ", ".join(project["aspects"]))
    return video_store.ASPECTS[aspect]


LAYOUT_SAMPLES = 120   # the most layout samples the render worker takes (electron/designRender.js)
# Workprint then master (Studio Film and Video Upgrade, step S2). A workprint is the whole film at half size with its real
# soundtrack and full motion, made fast and kept as the baseline (<aspect>-wN.mp4): the worker hands each frame over at
# half size, 3D shots draw without supersampling and with three.js whatever the video's renderer, and FFmpeg encodes at
# its fastest setting. The master is the full render (<aspect>-vN.mp4). Both end with the delivery checks.
MODES = ("master", "workprint")
WORKPRINT_SCALE = .5
WORKPRINT_CHUNK = 14400     # frames one worker job captures; a longer workprint is several jobs into one encoder


def workprint_size(aspect):
    w, h = video_store.ASPECTS[aspect]
    return int(w * WORKPRINT_SCALE), int(h * WORKPRINT_SCALE)


def _mode(mode):
    if mode not in MODES:
        raise ValueError("mode: choose workprint or master.")
    return mode


# Unsaved projects a capture draws (2.4.0 Studio E, core/video_compare.py): key -> (account, project). The worker's
# player request names the key next to its signed token; the slot lives only while that capture runs.
_drafts = {}


def lend_draft(project) -> str:
    key = secrets.token_urlsafe(16)
    _drafts[key] = (accounts.effective_account(), project)
    return key


def return_draft(key) -> None:
    _drafts.pop(key, None)


def draft_for(key, video_id):
    """The lent draft for this video in the current account, or None."""
    held = _drafts.get(key) if isinstance(key, str) else None
    if held is None or held[0] != accounts.effective_account() or held[1].get("id") != video_id:
        return None
    return held[1]


def _job(project, aspect, job_id, times=None, frame_times=(), frames=None, workprint=False, draft=None):
    """The worker's job. Layout is sampled a quarter, half and three quarters into each beat, and at every frame
    kept for the checks (`frame_times`), so a sampled frame can be compared with what the rig drew there.
    `frames` = (first, count) renders only those frames of the video: one chapter of a long video
    (core/video_longform.py); its layout samples stay inside the chapter."""
    w, h = _aspect(project, aspect)
    version = project["version"]
    duration = video_store.duration(project)
    fps = video_store.fps(project)
    total = video_store.frame_count(project)
    first, count = frames or (0, total)
    # A chapter can take longer than a short video; the token outlives the capture.
    token = design_render.sign(project["id"], f"video:{aspect}:{version}", 900 if frames is None else max(900, 600 + int(count * .5)))
    low, high = first / fps, (first + count) / fps
    kept = sorted({round(t, 6) for t in list(frame_times) + list(times or []) if 0 <= t < duration})
    beats = sorted({round(b["start"] + (b["end"] - b["start"]) * f, 6)
                    for b in outline(project) for f in (.25, .5, .75)} - set(kept))
    if frames is not None:
        beats = [t for t in beats if low <= t < high]
    room = max(0, LAYOUT_SAMPLES - len(kept))
    if len(beats) > room:   # a long video: an even spread of the beat samples (100 beats would be 300)
        beats = [beats[round(i * (len(beats) - 1) / max(1, room - 1))] for i in range(room)] if room else []
    samples = sorted(set(kept[:LAYOUT_SAMPLES]) | set(beats))
    job = {"id": job_id, "kind": "video", "path": f"/api/videos/{project['id']}/player?aspect={quote(aspect, safe='')}&rt={token}&v={version}",
           "w": w, "h": h, "look": video_direction.font_look(project), "fps": fps, "frames": total,
           "preview": times is not None, "times": times or [], "layoutTimes": samples}
    if frames is not None:
        job.update(first=first, count=count)
    if draft:
        job["path"] += "&d=" + quote(draft, safe="")
    if workprint:
        job["path"] += "&ss=1"
        job["scale"] = WORKPRINT_SCALE
    return job


def cast_problems(project):
    """Check that shared-library pins are approved and not retired. Project designs render directly (a retired flat
    person's design is drawn as its role figure; character_notes says so). A library flat person (retired 2026-12-08) is
    refused with how to convert it."""
    from core import character_store
    out = []
    for entry in project.get("cast", []):
        if "design" in entry:
            continue
        try:
            meta = character_store.get(entry["character"])
            status = character_store.version_of(meta, entry["version"])["status"]
            retired = character_store.is_retired(character_store.spec(entry["character"], entry["version"]))
        except LookupError as error:
            out.append(str(error).strip("'"))
            continue
        if retired:
            out.append(character_store.RETIRED_MESSAGE.format(name=meta["name"]))
        elif status != "approved":
            out.append(f"{meta['name']} version {entry['version']} is {status.replace('_', ' ')}; a video may only use an approved "
                       "version. Approve its sheet in Studio > Content > Characters, or cast an approved version.")
    return out


def pack_problems(project, sample_of=None):
    """Why a video cannot render in its style pack: the pack is missing, or the version is not approved. The pack's own
    sample (core/style_pack_sample.py, `sample_of` = (id, version)) renders before approval: it is what the person
    approves."""
    from core import style_pack_store
    pin = project.get("style_pack")
    if not pin:
        return []
    try:
        meta = style_pack_store.get(pin["id"])
        status = style_pack_store.version_of(meta, pin["version"])["status"]
    except LookupError as error:
        return [str(error).strip("'")]
    if status == "approved" or sample_of == (pin["id"], pin["version"]):
        return []
    return [f"The style pack {meta['name']} version {pin['version']} is {status.replace('_', ' ')}; a video renders only in an approved "
            "version. Approve it in Studio > Content > Styles, or use an approved version."]


def pack_notes(project):
    """Where the video strays from its style pack's scene rules and pacing."""
    from core import style_pack_store
    pin = project.get("style_pack")
    if not pin:
        return []
    try:
        return style_pack_store.rule_notes(project, style_pack_store.spec(pin["id"], pin["version"]))
    except LookupError as error:
        return [str(error).strip("'")]


def character_notes(project, layouts, frames, times):
    """Sheet-match checks (section 5) on sampled frames: each character the layout reports at a frame's time."""
    from core import character_checks, character_store
    if not project.get("cast") or not frames:
        return []
    try:
        cast = character_store.resolve(project["cast"])
    except LookupError as error:
        return [str(error).strip("'")]
    by_time = {round(s.get("time", -1), 6): s.get("elements", []) for s in layouts or []}
    notes, measured = [], 0
    for frame, t in zip(frames, times):
        boxes = [b for b in by_time.get(round(t, 6), []) if b.get("kind") in ("character", "prop", "text")]
        if any(b.get("kind") == "character" for b in boxes):
            measured += 1
            notes += character_checks.frame_notes(frame, boxes, cast)
    for key, entry in cast.items():
        if entry.get("retired") and entry.get("project_local"):
            notes.append(f"{entry['name']} was designed as a flat person; flat people are retired, so it is drawn as its role figure.")
        elif entry.get("retired"):
            notes.append(character_store.RETIRED_MESSAGE.format(name=entry["name"]))
        elif not entry["approved"]:
            notes.append(f"{entry['name']} version {entry['version']} is not approved yet; this preview cannot be rendered.")
    return list(dict.fromkeys(notes))


def wait_seconds(project):
    """How long a caller waits for one render: the capture budget plus narration and encoding."""
    frames = video_store.frame_count(project)
    return design_render_bridge.video_seconds({"frames": frames}) + 120


def status(job_id):
    if job_id not in _jobs or _owners.get(job_id) != accounts.effective_account():
        raise LookupError("No such video job.")
    return dict(_jobs[job_id])


def dependencies(project, before=None) -> dict:
    """What a render needs to stay in place until it finishes: its style packs [{id, version}] (none for a built-in) and
    every library character it casts [{character, version}]. Stored on the job when it registers, so the delete guard
    (core/content_trash.py) never has to read the revision back from history. With `before` (the job's list so far) the
    result is the union: a running job's needs never shrink."""
    pin = project.get("style_pack")
    packs = [{"id": pin["id"], "version": pin["version"]}] if isinstance(pin, dict) and pin.get("id") else []
    cast = [{"character": e["character"], "version": e.get("version")} for e in project.get("cast") or []
            if isinstance(e, dict) and "design" not in e and isinstance(e.get("character"), str)]
    if isinstance(before, dict):
        packs = list(before.get("style_packs") or []) + packs
        cast = list(before.get("cast") or []) + cast
    unique = lambda items: list({repr(sorted(i.items())): i for i in items}.values())    # noqa: E731
    return {"style_packs": unique(packs), "cast": unique(cast)}


def adopt(state, project) -> None:
    """A job moving to a newer revision of its video after it registered (the narration pass saves one; a long render
    re-reads it): under the account's content lock, that revision's characters and style must still be there, and its
    needs join the job's list together with the version change, so a delete either sees them or the job is refused."""
    from core import content_lock
    with content_lock.held():
        problems = cast_problems(project) + pack_problems(project, state.get("sample_of"))
        if problems:
            raise ValueError(" ".join(problems))
        state["uses"] = dependencies(project, state.get("uses"))
        state["version"] = project["version"]


def running_count() -> int:
    """Renders and other jobs that hold the renderer, going or queued right now, every account together (what a restart would cut off)."""
    states = [str(job.get("status", "")) for job in [*list(_jobs.values()), *list(_held.values())]]
    return sum(state not in ("ready", "paused") and not state.startswith("failed:") for state in states)


def live_jobs():
    """The current account's render jobs still queued or running (not ready, paused or failed), and its held captures
    (previews and character sheets, hold())."""
    me = accounts.effective_account()
    return [dict(job) for job_id, job in list(_jobs.items()) if _owners.get(job_id) == me
            and job.get("status") not in ("ready", "paused") and not str(job.get("status", "")).startswith("failed:")] \
        + [dict(held) for key, held in list(_held.items()) if _held_owners.get(key) == me]


# Captures that are not render jobs (a preview of a video, a character's reference sheet) hold what they draw for as long
# as they are queued or running, checked and recorded under the account's content lock like a job (core/content_trash.py
# reads them through live_jobs).
_held = {}
_held_owners = {}


def missing(project) -> list[str]:
    """The library characters and style pack a revision uses that are no longer in this account."""
    from core import character_store, style_pack_store
    out = []
    for entry in dependencies(project)["cast"]:
        try:
            character_store.get(entry["character"])
        except LookupError as error:
            out.append(str(error).strip("'"))
    for pin in dependencies(project)["style_packs"]:
        try:
            style_pack_store.get(pin["id"])
        except LookupError as error:
            out.append(str(error).strip("'"))
    return out


def hold(kind, label, uses, video_id=None, version=None, check=None) -> str:
    """Hold what a capture draws: under the content lock, run `check` (raise to refuse), then record its needs."""
    from core import content_lock
    with content_lock.held():
        if check:
            check()
        key = "hold-" + secrets.token_hex(6)
        _held_owners[key] = accounts.effective_account()
        _held[key] = {"id": key, "kind": kind, "label": label, "video_id": video_id, "version": version, "status": "queued",
                      "uses": uses}
        return key


def adopt_held(key, project) -> None:
    """A held preview moving to a newer revision (the narration pass): its needs grow under the content lock."""
    from core import content_lock
    with content_lock.held():
        gone = missing(project)
        if gone:
            raise ValueError(" ".join(gone))
        _held[key]["uses"] = dependencies(project, _held[key]["uses"])
        _held[key]["version"] = project["version"]


def release(key) -> None:
    _held.pop(key, None)
    _held_owners.pop(key, None)


def jobs_for(video_id):
    """The current account's render jobs of one video."""
    me = accounts.effective_account()
    return [dict(job) for job_id, job in list(_jobs.items()) if _owners.get(job_id) == me and job["video_id"] == video_id]


def home_pictures(samples, thumb) -> dict:
    """A master's two pictures as PNG bytes, {"sheet", "thumb"}: the contact sheet and the home card's frame. Made before the
    film takes its place and written after it (save_pictures): they belong to the format, so a render that stops at the
    last step leaves the ones of the film that is still there."""
    made = {"sheet": ffmpeg_tools.contact_sheet(samples, 4)}
    if thumb:
        out = io.BytesIO()
        with Image.open(io.BytesIO(thumb)) as image:
            image.thumbnail((480, 480))
            image.save(out, "PNG")
        made["thumb"] = out.getvalue()
    return made


def keep_pictures(folder, slug, pictures) -> list[str]:
    """save_pictures once the film is in its place. Without them the film is still finished, so it is a note, not a failure."""
    try:
        save_pictures(folder, slug, pictures)
    except OSError as error:
        return [f"The film is finished, but its thumbnail and contact sheet could not be written ({error.strerror or error}); the ones before stay."]
    return []


def save_pictures(folder, slug, pictures):
    for kind, raw in pictures.items():
        (folder / f"{kind}-{slug}.png").write_bytes(raw)


async def wait_for_job(job_id, seconds):
    """Wait for a render without cancelling it when the caller leaves or times out."""
    status(job_id)
    task = _tasks.get(job_id)
    if task and not task.done():
        await asyncio.wait({task}, timeout=seconds)
    return status(job_id)


def cancel(job_id):
    """Stop a render. A long video's render pauses: its finished chapters stay, and rendering again resumes it."""
    status(job_id)
    task = _tasks.get(job_id)
    if task and not task.done() and not task.cancelling():
        task.cancel()
        _jobs[job_id]["status"] = "paused" if _jobs[job_id].get("kind") == "long" else "failed: cancelled"
    return status(job_id)


def _register(job_id, state, coro):
    _owners[job_id] = accounts.effective_account()
    _jobs[job_id] = state
    _tasks[job_id] = asyncio.create_task(coro)
    # Bound completed status records; live jobs are never evicted.
    for old in list(_jobs)[:-200]:
        if old in _tasks and _tasks[old].done():
            _jobs.pop(old, None)
            _owners.pop(old, None)
            _tasks.pop(old, None)
    return status(job_id)


def start(video_id, aspect, sample_of=None, mode="master"):
    """Return a reviewable job id immediately; fail before queuing without FFmpeg. The cast and style are checked and the
    job registered under the account's content lock (core/content_lock.py), so a render either registers before a
    delete's guard looks (and holds the character or style as a running job) or is refused after the move.
    mode "workprint" makes the fast half-size baseline instead of the master (see MODES above)."""
    from core import content_lock
    _mode(mode)
    with content_lock.held():
        return _start(video_id, aspect, sample_of, mode)


def _start(video_id, aspect, sample_of, mode="master"):
    project = video_store.get(video_id)
    _aspect(project, aspect)
    video_screen.ready(project)
    problems = cast_problems(project)
    if problems:
        raise ValueError("cast: " + " ".join(problems))
    problems = pack_problems(project, sample_of)
    if problems:
        raise ValueError("style_pack: " + " ".join(problems))
    # Pack B with Blender (core/video_blender.py) renders in parts like a long video, chaptered or not.
    renderer = video_blender.effective(project)
    # A workprint is always one pass through the worker, drawn with three.js: no parts to keep, nothing to resume.
    in_parts = mode == "master" and (video_store.chaptered(project) or renderer == "blender")
    if video_store.chaptered(project):
        # A long video renders chapter by chapter, resumably, and only after the person approved its plan.
        problems = video_plan.problems(project)
        if problems:
            raise ValueError("plan: " + " ".join(problems))
    if in_parts:
        running = [j for j in jobs_for(video_id) if j.get("kind") == "long" and j["aspect"] == aspect
                   and j["status"] not in ("ready", "paused") and not j["status"].startswith("failed:")]
        if running:
            return running[-1]
    if not ffmpeg_tools.find():
        raise RuntimeError(ffmpeg_tools.MISSING)
    if not design_render_bridge.available():
        raise design_render_bridge.Unavailable("Video rendering needs the Kairos desktop app. Open the desktop app and try again.")
    if in_parts:
        job = video_longform.start(project, aspect, _register, renderer)
        _jobs[job["id"]]["sample_of"] = sample_of
        _jobs[job["id"]]["uses"] = dependencies(project)       # still under the content lock
        return status(job["id"])
    job_id = secrets.token_hex(8)
    state = {"id": job_id, "video_id": video_id, "aspect": aspect, "version": project["version"], "status": "queued", "mode": mode,
             # sample_of rides on every job, so adopt() lets the sample's own draft pack through (review finding)
             "uses": dependencies(project), "sample_of": sample_of}
    return _register(job_id, state, _render(project, aspect, job_id, mode))


async def render(video_id, aspect, sample_of=None, mode="master"):
    job = start(video_id, aspect, sample_of, mode)
    await _tasks[job["id"]]
    return status(job["id"])


async def _thread_done(function, *args):
    """Keep the queue slot until file-producing background work has released its handles."""
    task = asyncio.create_task(asyncio.to_thread(function, *args))
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        await asyncio.gather(task, return_exceptions=True)
        raise


async def deliver(state, project, out, *, lufs=-16, kind="master", loudness=None, made_with=None):
    """The delivery checks on a finished render (core/video_delivery.py), recorded on its job: the report, and the
    problems as errors. A render with problems is still kept and still "ready", marked "delivered with problems"."""
    state["status"] = "checking the finished file"
    try:
        report = await _thread_done(lambda: video_delivery.deliver(
            out, seconds=video_store.duration(project), frames=video_store.frame_count(project), fps=video_store.fps(project),
            lufs=lufs, joins=video_delivery.joins_of(project), kind=kind, loudness=loudness, made_with=made_with, silent=video_audio.silent(project)))
    except Exception as error:     # the checks themselves broke: say so as a problem, never as a pass
        report = {"file": out.name, "kind": kind, "ok": False, "status": video_delivery.PROBLEMS, "checks": [], "passes": [],
                  "failures": [f"The delivery checks could not run ({str(error)[:300]})."], "sheets": [], "stills": [],
                  "audio_note": video_delivery.NOT_HEARD, "not_checked": [video_delivery.NOT_HEARD]}
    return {"delivery": video_delivery.public(report, project["id"]), "delivered": report["status"], "problems": report["failures"]}


def _upscaled(raw, size):
    """A workprint's kept frame at the master's size, so the checks that read pixels at layout positions still line up."""
    with Image.open(io.BytesIO(raw)) as image:
        out = io.BytesIO()
        image.convert("RGB").resize(size, Image.BILINEAR).save(out, "JPEG", quality=90)
        return out.getvalue()


async def _render(project, aspect, job_id, mode="master"):
    state = _jobs[job_id]
    workprint = mode == "workprint"
    encoder = None
    temp = None
    lock = _machine()
    acquired = False
    try:
        await lock.acquire()
        acquired = True
        if video_store.narrated(project):
            # Audio first: speak and measure the lines, which sets each shot's length, before any frame is drawn.
            state["status"] = "narrating"
            project = await _thread_done(video_narration.prepare, project["id"])
            if project["aspects"] and aspect not in project["aspects"]:
                raise ValueError("aspect: the video no longer has this aspect.")
            adopt(state, project)          # its needs and version change together, under the content lock
        if video_drawn.missing(project, aspect):
            state["status"] = "drawing the shots"
            await video_drawn.ready(project, aspect)
        folder = video_store._folder(project["id"]) / "renders"
        wav = folder / "soundtrack.wav"
        voice = {}
        await _thread_done(video_audio.write_wav, wav, project, voice)
        slug = aspect.replace(":", "-")
        letter = "w" if workprint else "v"
        n = 1
        while (folder / f"{slug}-{letter}{n}.mp4").exists():
            n += 1
        out = folder / f"{slug}-{letter}{n}.mp4"
        temp = out.with_name(out.stem + ".partial.mp4")
        fps = video_store.fps(project)
        lufs = video_audio.STORY_LUFS if video_audio.is_story(project) else -16
        loud = {"lufs": lufs} if lufs != -16 else {}      # only a Story Short changes the target
        # A workprint encodes with what this computer has (the NVIDIA card only when it really works, else the processor).
        route = await asyncio.to_thread(ffmpeg_tools.workprint_encoder) if workprint else dict(ffmpeg_tools.MASTER_ENCODER)
        encoder = ffmpeg_tools.Encoder(temp, wav, fps=fps, **loud, **({"video_args": route["args"]} if workprint else {}))
        total = video_store.frame_count(project)
        indices = {round(i * (total - 1) / 11) for i in range(12)}
        sheet_indices = set(indices)
        # Overlay text clips (Content Studio Editor step 3): one more kept frame inside each, for the contrast check.
        from core import video_tracks
        indices |= video_tracks.check_frames(project, 0, total - 1)
        seen = 0
        thumb_index = min(total - 1, thumb_frame(project, fps))
        samples, layouts, thumb = [], [], None
        state["status"] = f"rendering 0/{total}"

        async def consume(frames, layout):
            nonlocal seen, thumb
            layouts.extend(layout)
            def feed():
                for frame in frames:
                    encoder.write(frame)
            await asyncio.wait_for(asyncio.to_thread(feed), timeout=60)
            if state["status"].startswith("failed:"):
                return
            for frame in frames:
                if seen in indices:
                    samples.append((seen, frame))
                if seen == thumb_index:
                    thumb = frame
                seen += 1
            state["status"] = f"rendering {seen}/{total}"

        for attempt in (1, 2):
            captured = time.monotonic()
            try:
                if workprint:
                    # One worker job captures at most WORKPRINT_CHUNK frames; a long video's workprint is several, into one encoder.
                    for first in range(0, total, WORKPRINT_CHUNK):
                        count = min(WORKPRINT_CHUNK, total - first)
                        await design_render_bridge.video(
                            _job(project, aspect, job_id if first == 0 and attempt == 1 else secrets.token_hex(8),
                                 frame_times=[i / fps for i in indices if first <= i < first + count],
                                 frames=(first, count) if total > WORKPRINT_CHUNK else None, workprint=True), consume)
                else:
                    await design_render_bridge.video(_job(project, aspect, job_id, frame_times=[i / fps for i in indices]), consume)
                # The measured capture speed (frames a second through the render worker), for the render-speed estimates.
                state["capture_fps"] = round(total / max(1e-6, time.monotonic() - captured), 1)
                state["capture_seconds"] = round(time.monotonic() - captured, 2)
                state["status"] = "encoding"
                await asyncio.to_thread(encoder.finish)
                encoder = None
                break
            except RuntimeError as error:
                # The NVIDIA encoder passed its test encode and then failed in the middle of this workprint (a driver's
                # session limit, a card taken away): make the workprint once more on the processor, and keep this
                # session off the card (core/ffmpeg_tools.encoder_failed). Anything else is the render's own failure.
                if not (workprint and attempt == 1 and route["codec"] == "h264_nvenc" and str(error).startswith("FFmpeg")):
                    raise
                if encoder:
                    await asyncio.to_thread(encoder.abort)
                    encoder = None
                route = await asyncio.to_thread(ffmpeg_tools.encoder_failed, "h264_nvenc", str(error))
                seen, thumb = 0, None
                samples.clear()
                layouts.clear()
                state["encoder_retry"] = route["note"]
                state["status"] = f"rendering 0/{total}"
                encoder = ffmpeg_tools.Encoder(temp, wav, fps=fps, **loud, video_args=route["args"])
        measured = await _thread_done(ffmpeg_tools.loudness, temp, *loud.values())
        frames_kept, times_kept = [f for _, f in samples], [i / fps for i, _ in samples]
        if workprint:
            frames_kept = await asyncio.to_thread(lambda: [_upscaled(f, video_store.ASPECTS[aspect]) for f in frames_kept])
        notes = video_checks.check(project, aspect, layouts, frames_kept, measured, voice or None)
        if not workprint:     # the sheet-match check reads fine outlines: it runs on the master's full-size frames
            notes += character_notes(project, layouts, frames_kept, times_kept)
        notes += video_checks.overlay_notes(project, aspect, layouts, frames_kept, times_kept)
        notes += pack_notes(project)
        notes += video_world.rule_notes(project, layouts)      # the 2.5D World pack's rule check (world beats only)
        if workprint and video_blender.wants_blender(project):
            notes.append("Workprint drawn with three.js; the master uses Blender." if video_blender.effective(project) == "blender"
                         else video_blender.renderer_note(project)[0])
        elif not workprint:
            notes += video_blender.renderer_note(project)
        # The home card's picture and the 12-frame sheet belong to the master.
        pictures = {} if workprint else home_pictures([f for i, f in samples if i in sheet_indices], thumb)
        made = {} if workprint else {"sheet": f"sheet-{slug}.png", "thumbnail": f"thumb-{slug}.png"}
        temp.replace(out)
        if not workprint:     # only a master counts as this revision's finished render (exports and the delete guard read it)
            video_store.mark_rendered(project["id"], state["version"], out.name)
        else:
            video_store.mark_workprint(project["id"], state["version"], out.name)
        notes = [*notes, *keep_pictures(folder, slug, pictures)]
        size = workprint_size(aspect) if workprint else video_store.ASPECTS[aspect]
        renderer = "threejs" if workprint and video_blender.effective(project) == "blender" else video_blender.effective(project)
        checked = await deliver(state, project, out, lufs=lufs, kind=mode, loudness=measured, made_with={
            "encoder": route["codec"], "encoder_label": route["label"], "renderer": renderer, "width": size[0], "height": size[1],
            **({"encoder_note": route["note"]} if route.get("note") else {})})
        state.update(status="ready", file=out.name, path=str(out), loudness=measured, notes=notes, narration=voice or None, fps=fps, frames=total,
                     renderer=renderer, stage=_stage_info(project, layouts), seconds=round(video_store.duration(project), 2), width=size[0], height=size[1],
                     encoder=route["codec"], encoder_label=route["label"],
                     url=f"/api/videos/{project['id']}/renders/{out.name}", **made, **checked)
    except asyncio.CancelledError:
        state["status"] = "failed: cancelled"
    except Exception as error:
        state["status"] = "failed: " + str(error)[:1500]
    finally:
        try:
            if encoder:
                await asyncio.to_thread(encoder.abort)
            if temp:
                temp.unlink(missing_ok=True)
        finally:
            if acquired:
                lock.release()


def _stage_info(project, layouts=()):
    if not any(b["kind"] in ("stage", "voxel", "story", "shot", "world") for b in project["beats"]):
        return None
    from core import style_packs
    info = {"renderer": video_blender.effective(project), "picked": project.get("renderer", "threejs")}
    # A film shot reports the quality tier the player drew it at on this machine (static/motion/film3d.js).
    tier = next((e.get("tier") for sample in layouts for e in sample.get("elements", [])
                 if isinstance(e, dict) and e.get("kind") == "shot" and e.get("tier") in style_packs.FILM_TIERS), None)
    if tier:
        info["tier"] = tier
    return info


async def preview(video_id, aspect, times=None):
    """Sample frames at `times`, or (None) at each shot's middle once the narration has set the timeline."""
    project = video_store.get(video_id)
    _aspect(project, aspect)

    def present():
        gone = missing(project)
        if gone:
            raise ValueError(" ".join(gone))
    # Held from here until its frames are captured: a delete either sees it or this preview is refused.
    key = hold("preview", f"a preview of the video project \"{project.get('title') or video_id}\"", dependencies(project),
               video_id, project["version"], present)
    try:
        return await _preview(project, video_id, aspect, times, key)
    finally:
        release(key)


async def _preview(project, video_id, aspect, times, key):
    if video_store.narrated(project):
        project = await asyncio.to_thread(video_narration.prepare, video_id)
        adopt_held(key, project)
    undrawn = await video_drawn.ensure(project, aspect)      # such a shot stays empty, and the notes say why
    if times is None:
        beats = outline(project)
        count = min(6, len(beats))
        picks = [round(i * (len(beats) - 1) / max(1, count - 1)) for i in range(count)]
        times = [(beats[i]["start"] + beats[i]["end"]) / 2 for i in picks]
    seconds = video_store.duration(project)
    if (not isinstance(times, list) or not 1 <= len(times) <= 12 or
            any(isinstance(t, bool) or not isinstance(t, (int, float)) or not math.isfinite(t) or not 0 <= t < seconds for t in times)):
        raise ValueError("times: give 1 to 12 times within this video's duration.")
    frames, layouts = [], []
    async def consume(batch, samples):
        frames.extend(batch)
        layouts.extend(samples)
    async with _machine():
        _held[key]["status"] = "capturing"
        await design_render_bridge.video(_job(project, aspect, secrets.token_hex(8), times), consume)
    notes = (video_checks.check(project, aspect, layouts, frames) + character_notes(project, layouts, frames, times)
             + video_checks.overlay_notes(project, aspect, layouts, frames, times) + pack_notes(project)
             + video_world.rule_notes(project, layouts) + (video_drawn.notes(project, aspect) if undrawn or video_drawn.names(project, aspect) else []))
    if video_blender.wants_blender(project):
        notes.append("Preview drawn with three.js; the render uses Blender." if video_blender.effective(project) == "blender"
                     else video_blender.renderer_note(project)[0])
    notes += [f"Preview only: {p}" for p in pack_problems(project)] + video_filmed.marks(project)
    _last_preview[video_id] = {"version": project["version"], "notes": list(dict.fromkeys(notes))}
    return frames
