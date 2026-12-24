"""Audio as a first-class edit (2.4.0 Studio, plan section 4 "Audio is a first-class edit"; host feature
`studio_audio_edit`, off).

The sound clip's own properties stay as they were (core/video_tracks.py: start, in, out, volume, fade_in, fade_out).
This adds, on a sound clip:

- `solo`: in the editor's preview mix only the soloed clips are heard (video_audio.synthesize(solo=True)). The final
  render never solos, so a forgotten solo can never ship a film with only one sound in it.
- `link`: a fade anchored to a beat, {to: beat id, edge: start|end, fade: in|out, offset: seconds}. A fade out ends at
  the clip's end and begins at the anchor, so its length is `end - anchor`; a fade in begins at the clip's start and
  ends at the anchor. Moving the beat moves the fade: `relink` recomputes the length after any edit. A link to a beat
  that is gone keeps the fade as it was and says so (it never blocks a save).
- snapping to a word of the narration or to a cut (`snap`): the narration's own word times, as the captions use them.
- the prompt for a sound that runs short (`short_source`, `resolve_short`): replace the file, shorten, leave silence, or
  loop on purpose. There is no default: a sound never repeats by accident (`repeats` names a repeat nobody asked for).
- `tail: "silence"` and `loop_of: <clip id>` mark the answers, so the checks can tell a chosen silence or a chosen loop
  from a mistake.

A source position is exact: "start at 1:36.5" is `in` = 96.5 and source sample `sample_of(96.5)` = 4,632,000 at 48 kHz.
Stored fields are always accepted (a project saved with the feature on still opens with it off, the fields simply do not
act); changing them through an edit needs the feature on.
"""
from __future__ import annotations

import math
import re

FEATURE = "studio_audio_edit"
SAMPLE_RATE = 48000
SNAP_SECONDS = .25
LINK_EDGES = ("start", "end")
LINK_FADES = ("in", "out")
SHORT_CHOICES = ("replace", "shorten", "silence", "loop")
CLOSING_FADE = 1.5          # a shortened sound ends with this fade at most
MAX_LOOPS = 12
BEAT_ID = re.compile(r"[a-zA-Z][a-zA-Z0-9_-]{0,47}")
SETTABLE = ("solo", "link", "tail", "loop_of")


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def sample_of(seconds: float, rate: int = SAMPLE_RATE) -> int:
    """The source sample a time names, exactly (the mixer rounds the same way)."""
    return int(round(float(seconds) * rate))


# -- the stored fields -----------------------------------------------------------------------------------------------

def check_link(link, path: str) -> dict:
    """A fade link's shape (a beat that does not exist is not an error here: see `relink`)."""
    if not isinstance(link, dict) or not {"to", "edge", "fade"} <= set(link) or set(link) - {"to", "edge", "fade", "offset"}:
        raise ValueError(f"{path}: give {{to (a beat id), edge (start or end), fade (in or out), offset (seconds, optional)}}.")
    if not isinstance(link["to"], str) or not BEAT_ID.fullmatch(link["to"]):
        raise ValueError(f"{path}.to: give a beat id.")
    for key, choices in (("edge", LINK_EDGES), ("fade", LINK_FADES)):
        if link[key] not in choices:
            raise ValueError(f"{path}.{key}: choose " + " or ".join(choices) + ".")
    offset = link.get("offset", 0)
    if isinstance(offset, bool) or not isinstance(offset, (int, float)) or not math.isfinite(offset) or not -60 <= offset <= 60:
        raise ValueError(f"{path}.offset: give seconds from -60 to 60.")
    return {"to": link["to"], "edge": link["edge"], "fade": link["fade"], **({"offset": round(float(offset), 4)} if offset else {})}


def check_fields(clip: dict, path: str) -> None:
    """Validate and tidy the new sound-clip fields in place (called from core/video_tracks.py)."""
    if "solo" in clip:
        if not isinstance(clip["solo"], bool):
            raise ValueError(f"{path}.solo: use true or false.")
        if not clip["solo"]:
            clip.pop("solo")        # the plain value is not stored, so an untouched clip stays as it was
    if "link" in clip:
        clip["link"] = check_link(clip["link"], path + ".link")
    if "tail" in clip and clip["tail"] != "silence":
        raise ValueError(f"{path}.tail: the only choice is silence.")
    if "loop_of" in clip and (not isinstance(clip["loop_of"], str) or not BEAT_ID.fullmatch(clip["loop_of"])):
        raise ValueError(f"{path}.loop_of: give the id of the clip this one repeats on purpose.")


def refuse_unless_on(field: str, n) -> None:
    """An edit that sets one of the new fields needs the feature (stored ones are always readable)."""
    if field in SETTABLE and not enabled():
        raise ValueError(f"ops[{n}].field: {field} is not available on this Kairos yet.")


# -- time on the timeline --------------------------------------------------------------------------------------------

def beat_times(project: dict) -> dict:
    """{beat id: (start, end)} in seconds, the same sums the clock and the renderer use."""
    from core import video_store
    out, at = {}, 0.
    for beat in project["beats"]:
        seconds = video_store.beat_seconds(beat, project.get("bpm", 120))
        out[beat["id"]] = (at, at + seconds)
        at += seconds
    return out


def anchor_time(project: dict, link: dict):
    """The timeline second a link is anchored to, or None when its beat is gone."""
    times = beat_times(project)
    if link["to"] not in times:
        return None
    start, end = times[link["to"]]
    return (start if link["edge"] == "start" else end) + link.get("offset", 0)


def sound_clips(project: dict) -> list:
    return [c for t in project.get("tracks") or [] if t["kind"] == "audio" for c in t["clips"]]


def relink(project: dict) -> list[str]:
    """Recompute every linked fade from where its beat is now (in place). Returns plain notes for the links that could
    not hold: the beat is gone, or the anchor is outside the clip (the fade is then as long as the clip allows)."""
    from core import video_tracks
    notes = []
    for clip in sound_clips(project):
        link = clip.get("link")
        if not link:
            continue
        anchor = anchor_time(project, link)
        if anchor is None:
            notes.append(f"Clip {clip['id']}: its fade was linked to {link['to']}, which is gone; the fade stays as it was.")
            continue
        length, start = video_tracks.length(clip), clip["start"]
        if link["fade"] == "out":
            want, other = clip["start"] + length - anchor, clip.get("fade_in", 0)
            key = "fade_out"
        else:
            want, other = anchor - start, clip.get("fade_out", 0)
            key = "fade_in"
        if not 0 <= want <= length:
            notes.append(f"Clip {clip['id']}: {link['to']} is outside this clip, so its linked fade is as long as the clip allows.")
        want = max(0., min(want, video_tracks.FADE_MAX, max(0., length - other)))
        clip[key] = round(want, 4)
    return notes


def link_fade(clip: dict, project: dict, to: str, edge: str, fade: str, offset: float = 0) -> dict:
    """Anchor a clip's fade to a beat (the clip is changed in place and its fade set from the beat now)."""
    clip["link"] = check_link({"to": to, "edge": edge, "fade": fade, **({"offset": offset} if offset else {})}, "link")
    relink(project)
    return clip


# -- snapping --------------------------------------------------------------------------------------------------------

def snap_points(project: dict, kinds=("word", "cut")) -> list[dict]:
    """Where a clip edge can snap: each narrated word's start and end (beat start + the word's time in its line, as the
    captions place it) and each cut (a beat's start). Sorted by time."""
    points = []
    for beat in project["beats"]:
        start, _ = beat_times(project)[beat["id"]]
        if "cut" in kinds:
            points.append({"t": round(start, 4), "kind": "cut", "beat": beat["id"]})
        words = (beat.get("spoken") or {}).get("words")
        if "word" in kinds and isinstance(words, list):
            for n, pair in enumerate(words):
                if isinstance(pair, (list, tuple)) and len(pair) >= 2 and all(isinstance(v, (int, float)) for v in pair[:2]):
                    points.append({"t": round(start + pair[0], 4), "kind": "word", "edge": "start", "beat": beat["id"], "word": n})
                    points.append({"t": round(start + pair[1], 4), "kind": "word", "edge": "end", "beat": beat["id"], "word": n})
    points.sort(key=lambda p: p["t"])
    return points


def snap(project: dict, t: float, kinds=("word", "cut"), tolerance: float = SNAP_SECONDS) -> dict:
    """The nearest snap point within `tolerance` seconds of t, or t unchanged. On a tie a word wins over a cut."""
    best = None
    for point in snap_points(project, kinds):
        gap = abs(point["t"] - t)
        if gap <= tolerance + 1e-9 and (best is None or gap < best[0] - 1e-9 or (abs(gap - best[0]) <= 1e-9 and point["kind"] == "word")):
            best = (gap, point)
    if best is None:
        return {"t": round(float(t), 4), "snapped": False, "to": None}
    return {"t": best[1]["t"], "snapped": True, "to": best[1]}


# -- a sound that runs short -----------------------------------------------------------------------------------------

def short_source(project: dict, clip: dict, source_seconds: float, want_until=None) -> dict:
    """Whether a sound clip's file covers the stretch it is meant to fill (from its start to `want_until`, the end of the
    film unless given). When it does not, the four honest answers and no default."""
    from core import video_store
    until = float(want_until if want_until is not None else video_store.duration(project))
    need, have = until - clip["start"], float(source_seconds) - clip["in"]
    if have + 1e-6 >= need:
        return {"short": False, "need": round(need, 4), "have": round(have, 4)}
    gap = round(need - have, 4)
    return {"short": True, "need": round(need, 4), "have": round(have, 4), "short_by": gap, "default": None,
            "message": f"This sound has {have:.1f} seconds from where it starts, and the film needs {need:.1f}. "
                       f"Choose what happens for the last {gap:.1f} seconds; nothing repeats unless you choose loop.",
            "options": [
                {"choice": "replace", "label": "Use a longer sound", "needs": "a sound file of at least " + f"{clip['in'] + need:.1f} seconds"},
                {"choice": "shorten", "label": "End the sound early with a short fade", "result": f"the sound ends at {clip['start'] + have:.1f} s"},
                {"choice": "silence", "label": "Let it end and stay silent", "result": f"silence from {clip['start'] + have:.1f} s"},
                {"choice": "loop", "label": "Repeat it on purpose", "result": f"{math.ceil(need / max(have, 1e-6))} plays in all"}]}


def resolve_short(project: dict, clip_id: str, choice: str, *, source_seconds: float, replacement: str = None,
                  replacement_seconds: float = None, want_until=None) -> list[dict]:
    """The edit operations (core/video_tracks.py, the same ones video_edit takes) for one answer to `short_source`."""
    from core import video_tracks
    if choice not in SHORT_CHOICES:
        raise ValueError("choice: choose " + ", ".join(SHORT_CHOICES) + ".")
    track, clip, _ = video_tracks.find_clip(project, clip_id)
    state = short_source(project, clip, source_seconds, want_until)
    if not state["short"]:
        raise ValueError(f"clip: {clip_id} already covers the film; there is nothing to answer.")
    need, have = state["need"], state["have"]
    if choice == "replace":
        if not replacement:
            raise ValueError("replacement: name the longer sound (assets/<sha256>.wav uploaded to this video).")
        if replacement_seconds is None or clip["in"] + need > float(replacement_seconds) + 1 / 30:
            raise ValueError(f"replacement: this sound is too short as well; it needs {clip['in'] + need:.1f} seconds.")
        return [{"op": "clip_set", "id": clip_id, "field": "audio", "value": replacement},
                {"op": "clip_trim", "id": clip_id, "end": round(clip["start"] + need, 4)}]
    ends = round(clip["start"] + have, 4)
    if choice == "shorten":
        fade = round(min(CLOSING_FADE, have), 4)
        return [{"op": "clip_trim", "id": clip_id, "end": ends}, {"op": "clip_set", "id": clip_id, "field": "fade_out", "value": fade}]
    if choice == "silence":
        return [{"op": "clip_trim", "id": clip_id, "end": ends}, {"op": "clip_set", "id": clip_id, "field": "tail", "value": "silence"}]
    plays = math.ceil(need / have)
    if plays > MAX_LOOPS:
        raise ValueError(f"loop: that would repeat the sound {plays} times (at most {MAX_LOOPS}); use a longer sound instead.")
    ops = [{"op": "clip_trim", "id": clip_id, "end": ends}]
    at = ends
    for n in range(2, plays + 1):
        left = round(clip["start"] + need - at, 4)
        part = min(have, left)
        ops.append({"op": "clip_add", "track": track["id"], "clip": {
            "id": f"{clip_id}-loop{n}", "kind": "sound", "start": at, "in": clip["in"], "out": round(clip["in"] + part, 4),
            "volume": clip.get("volume", .8), "audio": clip["audio"], "fade_in": 0, "fade_out": 0, "loop_of": clip_id}})
        at = round(at + part, 4)
    return ops


def repeats(project: dict) -> list[str]:
    """Sounds that play the same stretch of the same file twice and were not marked as a loop: a repeat nobody chose."""
    found, seen = [], []
    for clip in sound_clips(project):
        for other in seen:
            if (other["audio"] == clip["audio"] and clip.get("loop_of") != other["id"] and other.get("loop_of") != clip["id"]
                    and not (clip.get("loop_of") and clip.get("loop_of") == other.get("loop_of"))
                    and clip["in"] < other["out"] - 1e-6 and other["in"] < clip["out"] - 1e-6):
                found.append(f"Clips {other['id']} and {clip['id']} play the same part of one sound. "
                             "If you want it to repeat, choose loop; otherwise trim one.")
        seen.append(clip)
    return found


def audible(project: dict, solo: bool = False) -> list:
    """The sound clips a mix plays: every clip on a track that is not muted; with `solo`, only the soloed ones."""
    clips = [c for t in project.get("tracks") or [] if t["kind"] == "audio" and not t["hidden"] for c in t["clips"]]
    if solo and enabled():
        soloed = [c for c in clips if c.get("solo")]
        return soloed or clips
    return clips


def has_solo(project: dict) -> bool:
    return enabled() and any(c.get("solo") for c in sound_clips(project))


def view(project: dict) -> list[dict]:
    """What the editor draws for each sound clip: its source window in samples, its fades in seconds and frames, its link
    and where that link sits now."""
    from core import video_store, video_tracks
    fps = video_store.fps(project)
    out = []
    for clip in sound_clips(project):
        link = clip.get("link")
        anchor = anchor_time(project, link) if link else None
        end = clip["start"] + video_tracks.length(clip)
        out.append({"id": clip["id"], "solo": bool(clip.get("solo")), "start_frame": int(round(clip["start"] * fps)),
                    "source_first_sample": sample_of(clip["in"]), "source_end_sample": sample_of(clip["out"]),
                    "fade_in": clip["fade_in"], "fade_out": clip["fade_out"],
                    "fade_out_starts": round(end - clip["fade_out"], 4), "fade_out_frame": int(round((end - clip["fade_out"]) * fps)),
                    "link": link, "link_at": None if anchor is None else round(anchor, 4), "link_broken": bool(link) and anchor is None,
                    "tail": clip.get("tail"), "loop_of": clip.get("loop_of")})
    return out


def apply_all(draft: dict) -> dict:
    """What a save does with the feature on: fades follow their beats. (In place; returns the draft.)"""
    if enabled():
        relink(draft)
    return draft
