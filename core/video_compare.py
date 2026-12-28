"""Test frames for one shot and before/after frames for a pending Kairos change (2.4.0, Studio change set E, host
feature studio_compare).

`shot_frames` samples one shot of the saved version a little after it starts, in its middle and a little before it
ends, through the same preview capture as everything else (core/video_render.py), so the person can look at that shot
alone before rendering anything. `compare` draws a pending proposal (core/video_agent.py, status pending) beside the
saved version without saving it: the proposal's operations are applied to the video as it is now, exactly as Apply
would, and each changed shot is sampled at its own middle in both versions, paired by shot id, so a shot that moved
in time is still compared with itself. An added shot has only an after frame, a removed one only a before frame.
Nothing here saves a project or writes a run.
"""
from __future__ import annotations

import secrets

from core import video_store

MAX_PAIRS = 6


def shot_times(project, beat_id) -> list[float]:
    """Three times inside one shot of `project`: a tenth in, its middle and a tenth before its end."""
    start = 0.
    for beat in project["beats"]:
        seconds = video_store.beat_seconds(beat, project.get("bpm", 120))
        if beat["id"] == beat_id:
            last = video_store.duration(project) - 1e-3
            return [round(min(last, start + seconds * f), 4) for f in (.1, .5, .9)]
        start += seconds
    raise LookupError(f"No shot {beat_id} in this video.")


def _middles(project) -> dict:
    out, start = {}, 0.
    for beat in project["beats"]:
        seconds = video_store.beat_seconds(beat, project.get("bpm", 120))
        out[beat["id"]] = round(start + seconds / 2, 4)
        start += seconds
    return out


def _clip_middle(project, clip_id):
    from core import video_tracks
    for track in project.get("tracks") or []:
        for clip in track.get("clips") or []:
            if clip.get("id") == clip_id:
                return round(min(video_store.duration(project) - 1e-3, clip["start"] + (video_tracks.end(clip) - clip["start"]) / 2), 4)
    return None


def pairs(before, after, changes) -> list[dict]:
    """Which moments to compare: {id, kind, before, after} with a time in each version, or None where the item is
    not in that version. Beats first, then clips, at most MAX_PAIRS. A change to the whole film (settings, order)
    with no shot of its own is compared at the film's middle."""
    b_mid, a_mid, out, seen = _middles(before), _middles(after), [], set()
    for change in changes:
        key = (change.get("type"), change.get("id"))
        if key in seen:
            continue
        seen.add(key)
        if change.get("type") == "beat":
            out.append({"id": change["id"], "kind": "shot", "before": b_mid.get(change["id"]), "after": a_mid.get(change["id"])})
        elif change.get("type") == "clip":
            out.append({"id": change["id"], "kind": "clip", "before": _clip_middle(before, change["id"]),
                        "after": _clip_middle(after, change["id"])})
    if not out and changes:
        out.append({"id": "film", "kind": "film", "before": round(video_store.duration(before) / 2, 4),
                    "after": round(video_store.duration(after) / 2, 4)})
    return out[:MAX_PAIRS]


async def shot_frames(video_id, aspect, beat_id) -> dict:
    from core import video_render
    project = video_store.get(video_id)
    times = shot_times(project, beat_id)
    frames = await video_render.preview(video_id, aspect, times)
    return {"beat": beat_id, "version": project["version"], "times": times, "frames": frames,
            "notes": video_render._last_preview.get(video_id, {}).get("notes", [])}


async def _draw(project, aspect, times, unsaved=False):
    """Frames of `project` under the same hold and capture lock as a preview. `unsaved` (a proposal's draft): the
    worker's player is lent this exact project for the capture (core/video_render.lend_draft), never the stored one."""
    from core import design_render_bridge, video_drawn, video_render
    video_render._aspect(project, aspect)

    def present():
        gone = video_render.missing(project)
        if gone:
            raise ValueError(" ".join(gone))
    key = video_render.hold("preview", f"a before/after compare of \"{project.get('title') or project['id']}\"",
                            video_render.dependencies(project), project["id"], project["version"], present)
    frames, lent = [], None

    async def consume(batch, samples):
        frames.extend(batch)
    try:
        await video_drawn.ensure(project, aspect)
        lent = video_render.lend_draft(project) if unsaved else None
        async with video_render._machine():
            video_render._held[key]["status"] = "capturing"
            await design_render_bridge.video(video_render._job(project, aspect, secrets.token_hex(8), times, draft=lent), consume)
    finally:
        video_render.release(key)
        if lent:
            video_render.return_draft(lent)
    return frames


async def compare(video_id, run_id, aspect) -> dict:
    """Before and after frames of one pending proposal. Saves nothing."""
    from core import video_agent, video_drawn, video_tools
    run = video_agent._find(video_agent.load(video_id), run_id)
    if run["status"] != "pending":
        raise ValueError("Only a change waiting to be applied can be compared.")
    from core import video_scope
    before = video_store.get(video_id)
    try:
        video_agent._guard_ops(before, run["ops"])
        after = video_tools.edit(before, run["ops"], agent=True)
        video_agent._check_assets(video_id, before, after)
    except (ValueError, LookupError) as error:
        raise ValueError("The video changed since Kairos proposed this, and it no longer fits: "
                         f"{str(error).strip(chr(39))}. Ask again.") from None
    after["id"], after["version"] = before["id"], before["version"]
    changes = video_agent.diff(before, after)
    moments = pairs(before, after, changes)
    notes = []
    # What Apply would refuse, said here so the person is not shown a change that cannot be saved.
    blocked = video_agent._overwrites(video_id, run.get("base_version"), before, after) + \
        video_agent._restyled(video_id, run.get("base_version"), before, after) + \
        video_scope.outside(run.get("scope"), changes, after)
    if blocked:
        notes.append("Apply would refuse this now: " + " ".join(blocked[:6]) + " Ask again.")
    if any(c.get("type") == "beat" and "say" in (next((b for b in after["beats"] if b["id"] == c["id"]), {})) for c in changes):
        notes.append("Changed narration is not spoken yet; the after frames use the planned timing.")
    b_times = [m["before"] for m in moments if m["before"] is not None]
    a_times = [m["after"] for m in moments if m["after"] is not None]
    b_frames = await _draw(before, aspect, b_times) if b_times else []
    a_frames = await _draw(after, aspect, a_times, unsaved=True) if a_times else []
    notes += [n for n in video_drawn.notes(after, aspect) if " could not be drawn: " in n]
    b_iter, a_iter = iter(b_frames), iter(a_frames)
    for m in moments:
        m["before_frame"] = next(b_iter, None) if m["before"] is not None else None
        m["after_frame"] = next(a_iter, None) if m["after"] is not None else None
    return {"run": run_id, "version": before["version"], "aspect": aspect, "pairs": moments,
            "seconds": {"before": round(video_store.duration(before), 3), "after": round(video_store.duration(after), 3)},
            "changes": [c["words"] for c in changes][:20], "notes": notes, "would_apply": not blocked}
