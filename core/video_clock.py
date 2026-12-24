"""One clock for a Studio project, and its sound's own keys (2.4.0 Studio E and F, host feature `studio_clock`, off).

The review cursor, the shot list, the inspector, a selected range, code-driven playback and the rendered file must
agree on time. They all read it from here, in the engine's own units: frame f shows time f / fps, ranges are
half-open [first, end), and the beats hold every frame exactly once (the same spans core/video_shotcache.py renders,
so a shot's frames here are the frames its part draws). Sound keeps its own sample clock (48 kHz) so a sound clip's
source position is exact and never rounded to a frame: "start at 1:36.5" is source sample 4,632,000.

`mix_key(project)` is the key of the sound mix: the narration (text, voice, speed), every sound clip (file, in, out,
start, volume, fades) and the beat timing they sit on. It leaves out what only draws pictures (look, palette, cast,
captions style, overlays), so a text colour change keeps the mix, and a gain change keeps every picture part.

A sound clip never asks for more of its file than it has: core/video_tracks.py refuses that when the clip is saved.
"""
from __future__ import annotations

import hashlib
import json
from typing import Optional

SAMPLE_RATE = 48000
FEATURE = "studio_clock"


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def clock(project: dict) -> dict:
    """Every beat's half-open frame range and times, the total, and the rates."""
    from core import video_shotcache, video_store
    rate = video_store.fps(project)
    spans = video_shotcache.spans(project)
    beats = [{"id": s["id"], "first_frame": s["first_frame"], "end_frame": s["first_frame"] + s["frames"],
              "frames": s["frames"], "start": round(s["start"], 6), "end": round(s["end"], 6)} for s in spans]
    total = video_store.frame_count(project)
    return {"fps": rate, "frames": total, "seconds": round(video_store.duration(project), 6),
            "sample_rate": SAMPLE_RATE, "beats": beats, "version": project.get("version")}


def frame_at(project: dict, seconds: float) -> int:
    from core import video_store
    total = video_store.frame_count(project)
    return max(0, min(total - 1, int(seconds * video_store.fps(project) + 1e-7))) if total else 0


def beat_at(project: dict, frame: int) -> Optional[str]:
    for beat in clock(project)["beats"]:
        if beat["first_frame"] <= frame < beat["end_frame"]:
            return beat["id"]
    return None


def sample_of(seconds: float, rate: int = SAMPLE_RATE) -> int:
    """The sample a time names, exactly (half a sample rounds to the nearest)."""
    return int(round(float(seconds) * rate))


def mix_key(project: dict) -> str:
    from core import video_store, video_tracks
    sounds = [clip for track in video_tracks.tracks_of(project) if track.get("kind") == "audio"
              for clip in track.get("clips") or []]
    narration = {k: v for k, v in (project.get("narration") or {}).items() if k != "caption_style"}   # a picture choice

    def spoken(beat):
        if "say" not in beat:
            return None
        return video_store.speech_key(video_store.voice_key(video_store.beat_voice(project, beat)), beat["say"])
    body = {"fps": video_store.fps(project), "bpm": project.get("bpm"),
            "timing": [[b.get("id"), b.get("kind"), video_store.beat_seconds(b, project.get("bpm", 120)), spoken(b)]
                       for b in project["beats"]],
            "narration": narration, "music": project.get("music"),
            "sounds": [{k: c.get(k) for k in ("id", "start", "in", "out", "volume", "fade_in", "fade_out", "audio")}
                       for c in sounds]}
    return hashlib.sha256(json.dumps(body, sort_keys=True, ensure_ascii=False, default=str).encode()).hexdigest()[:24]

