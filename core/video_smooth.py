"""Clips at their own frame rate and size, 60 frames a second where a film really moves, and a word about one layout shown
again and again (Studio, host feature `studio_smooth_film`).

A person's video file used to be kept at 30 frames a second and 1280 px whatever it was, so in a 1080p60 film every frame of
a recording stood twice and was enlarged. With the feature on, core/video_media.py keeps it at its own rate up to 60 and at
its own size up to 1920 px. That takes about four times the room, so such files have a limit of their own: together at most ROOM,
and FREE stays on the disk. One past that is kept as before. Only files kept as before count for the video's 1 GB
(video_media.MAX_BYTES), so whatever fitted before still fits. The size is judged from a few pictures before the file is decoded.
A file added earlier stays as it was.

`moves` in a file's entry is the most new pictures any one second of it shows. A recording at 60 of something that stands
still, or of a 30-frame film, does not move faster than 30 and asks for nothing.

Off: nothing here says or changes anything.
"""
from __future__ import annotations

import json
import re
import shutil
import subprocess

from core import video_filmed

MOST_FPS, LONG_SIDE = 60, 1920
ROOM = 4 * 1024 ** 3          # what one video's files (and screen recordings) may take on the disk together
FREE = 5 * 1024 ** 3          # what stays free on the disk
LOOKS = 3                     # pictures a file's size is judged by
FAST = 36                     # new pictures in one second above this need a film of 60 to be seen
CAMERA_KINDS = ("shot", "stage", "voxel", "world")      # a camera moves through a built scene
IN_A_ROW = 3                  # as many shots with one layout, one after the other, are worth a word


def on() -> bool:
    from core import host_features
    return host_features.enabled("studio_smooth_film")


def own_rate(said: bytes) -> int:
    """The rate to keep a file at, from what FFmpeg says of its stream ("60 fps, 59.94 tbr"). `tbr` is the rate its moments
    fit on; the plain fps is an average, which is low for a recording that saves nothing while the screen stands still."""
    from core import video_media
    found = re.search(rb"Stream #[^\n]*Video:[^\n]*?([\d.]+)(k?) tbr", said)
    rate = round(float(found[1]) * (1000 if found[2] else 1)) if found else video_media.FPS
    return video_media.FPS if rate < 24 else min(MOST_FPS, rate)


def try_sharp(exe, source, demuxer, temp, folder, held, length):
    """(the decoded pictures, what its entry says of them), or None when the file is better kept as before: it would not fit, or
    this did not work. Nothing of a try that ended stays."""
    from core import video_media
    frames, looks = temp / "sharp", temp / "looks"
    done = False
    try:
        rate = own_rate(video_media._streams(exe, source, demuxer).stderr)
        seconds = min(length or video_media.MAX_SECONDS, video_media.MAX_SECONDS)
        room = min(ROOM - held, shutil.disk_usage(folder).free - FREE)
        looks.mkdir()
        made = video_media._decode(exe, source, demuxer, looks, rate, LONG_SIDE, looks=(LOOKS, seconds))
        if sum(p.stat().st_size for p in made) / len(made) * rate * seconds > room:
            return None
        frames.mkdir()
        made = video_media._decode(exe, source, demuxer, frames, rate, LONG_SIDE)
        if sum(p.stat().st_size for p in made) > room:
            return None
        said = {"fps": rate, "moves": most_new(made, rate)}
        done = True
        return made, said
    except (OSError, ValueError, subprocess.SubprocessError):
        return None
    finally:
        shutil.rmtree(looks, ignore_errors=True)
        if not done:
            shutil.rmtree(frames, ignore_errors=True)


def most_new(frames, rate) -> int:
    """The most different pictures in any one second of the decoded files; a repeated picture is the same file, byte for byte."""
    before, new, best = None, 0, 0
    for n, path in enumerate(frames):
        if n % rate == 0:
            best, new = max(best, new), 0
        raw = path.read_bytes()
        new += raw != before
        before = raw
    return max(best, new)


def film_rate(beats, options) -> int | None:
    """60 for a new film nobody gave a rate, when a camera moves through a built scene in it. Not for Blender or a long video:
    those take many minutes at 30 already."""
    if not on() or "fps" in options or options.get("renderer") == "blender" or options.get("chapters"):
        return None
    return MOST_FPS if any(isinstance(b, dict) and b.get("kind") in CAMERA_KINDS for b in beats or []) else None


def at_sixty(project) -> str:
    """What setting the film to 60 means for this one."""
    from core import video_store
    if project.get("renderer") == "blender":
        return "60 would show it, at about twice the render time, which is long with Blender"
    if video_store.chaptered(project):
        return "60 would show it, but every finished chapter is rendered again, at about twice the time"
    return "set the film to 60 to show it, at about twice the render time"


def needs_sixty(project, entry) -> bool:
    return on() and project.get("fps", 30) < MOST_FPS and int((entry or {}).get("moves") or 0) > FAST


# -- one layout again and again ------------------------------------------------------------------------------------------

def layout_of(beat):
    """(what tells two shots' layouts apart, its name). Kinds that look alike share one: a statement, a quote and a title are
    words alone. A drawn or built scene is its own place and framing, so another place or camera is another layout."""
    kind = beat["kind"]
    if kind in ("title", "statement", "quote"):
        return "words", "words alone"
    if kind == "screen":       # each recording shows an app doing something else
        return (kind, (beat.get("screen") or {}).get("recording") or beat["id"]), "the same recording"
    if kind == "drawn":
        return (kind, video_filmed.clip_of(beat) or (beat.get("drawn") or {}).get("page") or beat["id"]), "the same drawing"
    if kind == "split":
        return "split", "words beside a picture"
    if kind in ("scene", "stage", "voxel", "story", "shot", "world"):
        scene = beat.get(kind) if isinstance(beat.get(kind), dict) else {}
        places = tuple(str(scene.get(k)) for k in ("place", "set", "setting", "world", "environment", "time") if scene.get(k))
        frame = json.dumps([scene.get(k) for k in ("shot", "camera", "shots")], sort_keys=True, default=str)
        return (kind, places, frame), "the same place and framing"
    names = {"big-number": "a big figure", "list": "a list", "image": "one picture", "logo": "the logo", "end": "the end card"}
    return kind, names.get(kind, kind)


def layout_notes(project) -> list[str]:
    beats, out, first = project["beats"], [], 0
    layouts = [layout_of(b) for b in beats]
    for i in range(1, len(beats) + 1):
        if i < len(beats) and layouts[i][0] == layouts[first][0]:
            continue
        if i - first >= IN_A_ROW:
            out.append(f"Beats {beats[first]['id']} to {beats[i - 1]['id']} show the same layout {i - first} times in a row "
                       f"({layouts[first][1]}). Change one or two of them: a full picture or a clip over the whole frame, a figure, a list, a quote.")
        first = i
    return out


def notes(project) -> list[str]:
    """What the plan check and the render's checks add while the feature is on."""
    if not on():
        return []
    from core import video_media, video_tracks
    out = [] if project.get("direction") else layout_notes(project)
    try:
        known = video_media.info(project["id"])
    except (LookupError, KeyError):
        known = {}
    used = {c.get("video") for t in video_tracks.tracks_of(project) for c in t["clips"] if c.get("kind") == "video"}
    fast = sorted(known[name].get("title") or "Video" for name in used if name in known and needs_sixty(project, known[name]))
    if fast:
        out.append(f"{', '.join(fast)} moves faster than this film's {project.get('fps', 30)} frames a second can show; {at_sixty(project)}.")
    return out
