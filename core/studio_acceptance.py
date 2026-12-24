"""The acceptance film's offline harness (2.4.0 Studio, plan section 4 "Acceptance film | 900 frames at 30 fps", and
the acceptance and verification notes).

A fixture project of exactly 900 frames at 30 fps, laid out as the plan's time table, and the checks that can be made
with no render and no listening: the frame ranges, that the joins are half-open (every frame belongs to one shot),
that "start at 1:36.5" is source sample 4,632,000 at 48 kHz, that the music's fade begins at frame 780 and lasts four
seconds and ends with the film, that the title is held, and that nothing is black or silent at the end.

What needs a real run is named in `LIVE_ONLY` and never reported as passed: the real workprint and master through the
desktop renderer, the delivery checks on those files, the encoded audio against its source markers and the loudness
target, and the listening on speaker and headphones (a person logs whether they listened). `report()` carries both
lists, so an offline pass can never be read as the acceptance.

Time ranges are half-open: [first_frame, end_frame).
"""
from __future__ import annotations

FPS = 30
FRAMES = 900
SOURCE_IN = 96.5            # "start at 1:36.5"
SOURCE_IN_SAMPLE = 4_632_000
FADE_FRAME = 780
FADE_SECONDS = 4.0
LOGO_BEAT = "lockup"
MUSIC_SECONDS = 130.0       # the cleared test sound's length: 1:36.5 plus the film's 30 s fits inside it

# (beat id, first frame, end frame, what the plan asks of it)
TIME_TABLE = [
    ("macro", 0, 120, "Start in a macro phone shot and pull out to show every screen corner inside the title-safe view"),
    ("desktop", 120, 240, "Continue the same idea onto desktop and match a recognisable control across screens"),
    ("typing", 240, 360, "Track the line as it is typed, ease to a stop before Send, hold the complete line for at least one second"),
    ("chat", 360, 480, "Reveal the chat with website and film previews; one visible state change proves the output"),
    ("kip-call", 480, 600, "Call Kip on iOS and align touch, visual feedback and cue"),
    ("crowd", 600, 780, "Follow Kip into the bot crowd with a visual match into and out of the scene"),
    ("lockup", 780, 900, "Resolve the group into the brand lockup, fade the music from the first logo frame, hold, no black tail"),
]

LIVE_ONLY = [
    "A real workprint and a checked master rendered by the desktop app for this project (needs the Kairos desktop renderer).",
    "The delivery checks on those two files: decodes, length, frame count, loudness, contact sheets and join stills.",
    "The encoded audio measured against its source markers (sample 4,632,000 at the first frame, the fade at 26 s) and the loudness target.",
    "Listening to the real mix on speaker and headphones, logged by the person who listened (the harness never claims it was heard).",
    "The real captures (the macro phone, the desktop, the iOS call and the bot crowd) in place of the placeholder copy.",
]


def _beat(i, kind, bars, text, **extra):
    return {"id": i, "kind": kind, "bars": bars, "text": text, **extra}


def fixture(audio: str = "assets/" + "c" * 64 + ".wav", with_link: bool = True) -> dict:
    """The acceptance film as a project (not saved). `audio` is the music's asset name; at bpm 120 a bar is two seconds, so
    2, 2, 2, 2, 2, 3 and 2 bars are the table's 4, 4, 4, 4, 4, 6 and 4 seconds. The music starts at source second 96.5
    with the timeline start at zero, runs the whole film and fades for the last four seconds, anchored to the lockup when
    the audio edit is on (the clip's own fade_out holds the same four seconds without it)."""
    clip = {"id": "music", "kind": "sound", "start": 0, "in": SOURCE_IN, "out": SOURCE_IN + FRAMES / FPS, "volume": .8,
            "fade_in": 0, "fade_out": FADE_SECONDS, "audio": audio}
    if with_link:
        clip["link"] = {"to": LOGO_BEAT, "edge": "start", "fade": "out"}
    return {"id": "0123456789ab", "title": "Acceptance film", "look": "sport", "bpm": 120, "fps": FPS, "aspects": ["16:9", "9:16"],
            "music": {"mood": "calm", "volume": 0},
            "beats": [
                _beat("macro", "statement", 2, "Start close, then pull out", camera="pull"),
                _beat("desktop", "statement", 2, "The same idea on desktop", camera="still"),
                _beat("typing", "title", 2, "Make an ad and website for Kairos", camera="push", push=.12, hold_title=1.0, transition="zoom"),
                _beat("chat", "statement", 2, "The chat shows a website and a film", camera="still"),
                _beat("kip-call", "statement", 2, "Call Kip", camera="still"),
                _beat("crowd", "statement", 3, "Follow Kip into the crowd", camera="pan", transition="zoom"),
                _beat(LOGO_BEAT, "end", 2, "Kairos", sub="Ads and websites", camera="still"),
            ],
            "tracks": [{"id": "sound", "kind": "audio", "name": "Sound", "hidden": False, "locked": False, "clips": [clip]}]}


def fade_gain(clip: dict, t: float) -> float:
    """The music's gain at timeline second t (the mixer's own rule: linear fades from the clip's edges)."""
    length = clip["out"] - clip["in"]
    local = t - clip["start"]
    gain = 1.
    if clip["fade_in"] > 0:
        gain = min(gain, local / clip["fade_in"])
    if clip["fade_out"] > 0:
        gain = min(gain, (length - local) / clip["fade_out"])
    return max(0., min(1., gain))


def _check(name, ok, detail):
    return {"id": name, "ok": bool(ok), "detail": detail}


def offline_checks(project: dict, source_seconds: float = MUSIC_SECONDS) -> list[dict]:
    """Every check that needs no render and no listening, as [{id, ok, detail}]. A failing check says what differs."""
    from core import studio_audio_edit, studio_camera, video_clock, video_delivery, video_store, video_tracks
    out = []
    clock = video_clock.clock(project)
    out.append(_check("frames", (clock["frames"], clock["fps"]) == (FRAMES, FPS) and abs(clock["seconds"] - FRAMES / FPS) < 1e-9,
                      f"{clock['frames']} frames at {clock['fps']} fps ({clock['seconds']} s); the plan asks for {FRAMES} at {FPS}"))
    got = [(b["id"], b["first_frame"], b["end_frame"]) for b in clock["beats"]]
    want = [(i, a, z) for i, a, z, _ in TIME_TABLE]
    out.append(_check("ranges", got == want, "each shot holds the table's frames" if got == want else f"got {got}, wanted {want}"))
    seen: dict = {}
    for b in clock["beats"]:
        for f in range(b["first_frame"], b["end_frame"]):
            seen[f] = seen.get(f, 0) + 1
    joins = [j["frame"] for j in video_delivery.joins_of(project)]
    half_open = (sorted(seen) == list(range(FRAMES)) and all(n == 1 for n in seen.values()) and all(a["end_frame"] == b["first_frame"] for a, b in zip(clock["beats"], clock["beats"][1:]))
                 and video_clock.beat_at(project, 119) == "macro" and video_clock.beat_at(project, 120) == "desktop"
                 and video_clock.beat_at(project, 899) == LOGO_BEAT and joins == [120, 240, 360, 480, 600, 780])
    out.append(_check("half_open_joins", half_open, f"every frame is in exactly one shot; the joins are at frames {joins}"))
    clips = [c for t in video_tracks.tracks_of(project) if t["kind"] == "audio" for c in t["clips"]]
    music = next((c for c in clips if c["id"] == "music"), None)
    if music is None:
        out.append(_check("source_in", False, "the music clip is missing"))
        return out
    first, last = studio_audio_edit.sample_of(music["in"]), studio_audio_edit.sample_of(music["out"])
    out.append(_check("source_in", music["in"] == SOURCE_IN and music["start"] == 0 and first == SOURCE_IN_SAMPLE
                      and last - first == FRAMES * 48000 // FPS,
                      f"source in {music['in']} s = sample {first:,} at 48 kHz, timeline start {music['start']}; the clip reads {last - first:,} samples"))
    out.append(_check("source_long_enough", source_seconds + 1 / FPS >= music["out"],
                      f"the music is {source_seconds:g} s long and the clip needs it to {music['out']:g} s: nothing repeats by accident"))
    length = music["out"] - music["in"]
    fade_start = music["start"] + length - music["fade_out"]
    fade_frame = round(fade_start * FPS)
    gains = {f: round(fade_gain(music, f / FPS), 4) for f in (FADE_FRAME - 1, FADE_FRAME, 840, 899)}
    out.append(_check("fade", fade_frame == FADE_FRAME and abs(music["fade_out"] - FADE_SECONDS) < 1e-9
                      and abs(music["start"] + length - FRAMES / FPS) < 1e-9 and gains[FADE_FRAME] == 1. and gains[840] == .5 and gains[899] < .01,
                      f"the fade begins at frame {fade_frame} and lasts {music['fade_out']:g} s to the film's end; gain {gains}"))
    link = music.get("link")
    if link:
        moved = {**project, "beats": [dict(b) for b in project["beats"]]}
        moved["beats"][5]["bars"] = 4        # the crowd grows by two seconds: the lockup starts at 28 s
        anchor, anchor_after = studio_audio_edit.anchor_time(project, link), studio_audio_edit.anchor_time(moved, link)
        out.append(_check("fade_follows_the_logo", anchor == FADE_FRAME / FPS and anchor_after == anchor + 2,
                          f"the fade is anchored to the lockup, which starts at {anchor} s and would start at {anchor_after} s if the crowd grew"))
    typing = next(b for b in project["beats"] if b["id"] == "typing")
    hold = studio_camera.title_hold(typing, project["bpm"])
    out.append(_check("hold_title", hold["met"] and hold["held"] >= 1.0, f"the typed line is complete for {hold['held']} s (needs at least 1.0 s)"))
    last_beat = project["beats"][-1]
    last_hold = video_store.beat_seconds(last_beat, project["bpm"])
    quiet_end = music["start"] + length >= FRAMES / FPS - 1e-9
    black = any((b.get("shot") or {}).get("into_next") == "fade-black" for b in project["beats"][-1:])
    out.append(_check("no_black_tail", last_beat["kind"] == "end" and bool(last_beat.get("text")) and last_hold >= 1.5 and not black and quiet_end,
                      f"the last shot is a lockup with copy held {last_hold:g} s, it does not fade to black, and the music runs to the last frame"))
    camera = studio_camera.join_checks(project)
    out.append(_check("camera_joins", camera["major"] == 0 and camera["noticeable"] == 0,
                      f"{len(camera['joins'])} joins checked, {camera['major']} major and {camera['noticeable']} noticeable findings; "
                      f"{len(camera['unmeasured'])} shot sides have no rendered layout sample"))
    return out


def report(project: dict, source_seconds: float = MUSIC_SECONDS) -> dict:
    """The offline checks and, apart, what still needs a real run. `accepted` is never true: acceptance is a live result."""
    checks = offline_checks(project, source_seconds)
    return {"offline": checks, "offline_ok": all(c["ok"] for c in checks), "needs_a_live_run": list(LIVE_ONLY), "accepted": False,
            "note": "Offline checks only. The acceptance film needs a live run: a real render, its delivery checks and listening."}
