"""Versioned video beat sheets, isolated by owner and explicit chat links.

Validation returns a copy so failed edits never change the stored project.

Narration (Video Styles build spec, unit 1): a beat's `say` is the line the narrator speaks over it. The timeline is
audio-first: core/video_narration.py speaks each line with Kokoro and writes the measurement into the beat's
`spoken` (the speech key, its length and the caption parts with their times). `seconds` is never taken from the
caller: validation derives it, from the measured speech when `spoken` matches the line and voice, else from an
estimate that the next narration pass replaces. A beat without `say` keeps its length in bars.
"""
from __future__ import annotations

import copy
import hashlib
import io
import math
import os
import re
import secrets
import shutil
import time
from pathlib import Path

from PIL import Image
from core import accounts, design_store
from core.atomic_io import read_json, write_json_atomic
from core.constants import DATA_DIR

VIDEOS_DIR = None  # test override; normally the current account's videos folder


def videos_dir() -> str:
    return VIDEOS_DIR or accounts.path("videos")


ASPECTS = {"16:9": (1920, 1080), "9:16": (1080, 1920), "1:1": (1080, 1080)}
KINDS = ("title", "statement", "big-number", "list", "image", "quote", "split", "logo", "end", "scene", "stage", "voxel", "story", "shot", "world", "screen", "drawn")
CAMERAS = ("still", "push", "pull", "pan", "shake")
TRANSITIONS = ("cut", "whip", "zoom", "flip", "dither", "mosaic", "wipe")
MOODS = ("energetic", "calm", "warm", "dark", "playful", "cinematic")   # cinematic: the score in core/video_sound.py
ASSET = re.compile(r"assets/[a-f0-9]{64}\.(?:png|jpg|gif|webp)")
FIELDS = {"id", "title", "look", "bpm", "fps", "aspects", "beats", "music", "narration", "cast", "palette", "style_pack", "chapters",
          "renderer", "tracks", "style_preset", "direction", "samples", "asked"}
# Sound files the person uploads for audio clips (Content Studio Editor step 3): decoded once by FFmpeg into 48 kHz
# stereo WAV, named by that WAV's hash, so mixing needs no decoder and the same file always mixes the same.
AUDIO_ASSET = re.compile(r"assets/[a-f0-9]{64}\.wav")
AUDIO_TYPES = {"wav": "wav", "mp3": "mp3", "ogg": "ogg", "oga": "ogg", "m4a": "mov", "aac": "aac", "flac": "flac"}
AUDIO_UPLOAD_LIMIT = 50 * 1024 * 1024
# What draws a video's 3D stage beats (Pack B): three.js, built in (the default), or Blender when it is installed
# (core/blender_tools.py); a Blender video falls back to three.js with a note when Blender is not found.
RENDERERS_3D = ("threejs", "blender")
ACTIONS = ("idle", "wave", "point", "walk", "jump", "shrug", "think", "nod")
MAX_CAST, MAX_ON_SCREEN, MAX_PROPS = 6, 3, 6
MAX_SECONDS = 120               # a video with music only
NARRATED_MAX_SECONDS = 480      # a narrated Short or mid-length video, rendered in one part
MAX_BEATS, NARRATED_MAX_BEATS = 40, 100
# Long-form (Video Styles unit 4): a narrated video in chapters, each rendered as its own part and joined without
# re-encoding (core/video_longform.py). The 20-minute bound was set from a measured render on the machine it was built on.
CHAPTERED_MAX_SECONDS = 1200
CHAPTERED_MAX_BEATS = 400
CHAPTER_MAX_SECONDS = 480       # one part is one render worker job (at most 14,400 frames)
MIN_CHAPTERS, MAX_CHAPTERS = 2, 30
CHAPTER_TITLE_LIMIT = 80
LEAD, TAIL = .25, .45           # seconds of picture before a line starts and after it ends
# The Story Short (Pack C classic, David 2026-11-10): pure dialogue, each line spoken by its character's own voice, trimmed,
# with a gap after it set by the action (0.2 to 0.45 s, longer where the action needs room); a cut lands 0.06 s before
# the word it hangs on, so a line starts 0.06 s into its shot. A shot without a line holds for `hold` seconds.
STORY_LEAD, STORY_GAP, STORY_TAIL = .06, .3, .9
STORY_GAP_RANGE, STORY_HOLD_RANGE = (.1, 1.6), (.4, 4.0)
# Frame rates (Content Studio Editor step 6): 30, or 60 for smoother motion at about twice the render time and frames.
FPS_CHOICES = (30, 60)
# Caption styles (step 7): the whole line, or the line with the word being said lit (highlight) or on a box (box). The
# word styles use word times aligned from the narration (core/video_align.py); a line without them keeps line captions.
CAPTION_STYLES = ("line", "highlight", "box", "punch")
SAY_LIMIT, CLAUSE_LIMIT = 400, 100
DEFAULT_VOICE = "af_heart"
META = {"owner", "chat_ids", "visible_to", "version", "created", "updated"}
AccessError = design_store.AccessError
chat_key = design_store.chat_key
visible_to = design_store.visible_to
_lock = design_store._lock


def _folder(video_id: str) -> Path:
    if not isinstance(video_id, str) or not re.fullmatch(r"[a-f0-9]{12}", video_id):
        raise LookupError("No such video.")
    return Path(videos_dir(), video_id)


def _error(path, message):
    raise ValueError(f"{path}: {message}")


def _text(value, path, limit, required=False):
    if not isinstance(value, str) or len(value) > limit or (required and not value.strip()):
        _error(path, f"give {'non-empty ' if required else ''}text of at most {limit} characters.")


def _number(value, path, low, high):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or not low <= value <= high:
        _error(path, f"give a number from {low} to {high}.")


def validate(project: dict) -> dict:
    """Check the shared player schema and name the exact field needing repair."""
    if not isinstance(project, dict):
        _error("project", "give an object.")
    p = copy.deepcopy(project)
    for key in p.keys() - FIELDS - META:
        _error(key, "unknown project field.")
    if not isinstance(p.get("id"), str) or not re.fullmatch(r"[a-f0-9]{12}", p["id"]):
        _error("id", "use the video's 12 hexadecimal character id.")
    if "style_preset" in p:
        from core.style_packs import SCENE_PRESETS
        if not isinstance(p["style_preset"], str) or p["style_preset"] not in SCENE_PRESETS or p.get("style_pack"):
            _error("style_preset", "choose one built-in scene preset on its own.")
    _text(p.get("title"), "title", 120, True)
    from core import video_direction
    video_direction.validate(p)
    if "asked" in p:
        video_direction.check_asked(p["asked"])
    _text(p.get("look"), "look", 60, True)
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,59}", p["look"]):
        _error("look", "use a look id from creative_direction.")
    p.setdefault("bpm", 120)
    _number(p["bpm"], "bpm", 60, 180)
    if p["bpm"] == int(p["bpm"]):
        p["bpm"] = int(p["bpm"])    # one spelling: the page sends 120.0, a tool 120, and every shot's key names the tempo
    p.setdefault("fps", 30)
    if isinstance(p["fps"], bool) or p["fps"] not in FPS_CHOICES:
        _error("fps", "use 30 or 60 frames per second.")
    p.setdefault("aspects", ["16:9"])
    if (not isinstance(p["aspects"], list) or not p["aspects"] or
            any(not isinstance(a, str) or a not in ASPECTS for a in p["aspects"]) or
            len(set(p["aspects"])) != len(p["aspects"])):
        _error("aspects", "choose a non-empty subset of 16:9, 9:16, 1:1 without duplicates.")
    beats = p.get("beats")
    is_narrated = isinstance(beats, list) and any(isinstance(b, dict) and "say" in b for b in beats)
    has_chapters = p.get("chapters") not in (None, [])
    if not has_chapters:
        p.pop("chapters", None)
    most = CHAPTERED_MAX_BEATS if has_chapters and is_narrated else NARRATED_MAX_BEATS if is_narrated else MAX_BEATS
    if not isinstance(beats, list) or not 1 <= len(beats) <= most:
        _error("beats", f"give 1 to {most} beats.")
    from core import video_drawn, video_screen
    ids = set()
    may = {"screen": video_screen.allowed, "drawn": video_drawn.allowed}      # kinds that are there only with their feature on, or because the film has one
    allowed = {"id", "kind", "bars", "text", "sub", "number", "items", "image", "camera", "transition", "treatment",
               "say", "spoken", "seconds", "scene", "stage", "voxel", "story", "speaker", "flashback", "gap", "hold", "sound", "shot",
               "world", "name", "direction", "push", "hold_title", "screen", "show", "drawn"}
    for i, b in enumerate(beats):
        path = f"beats[{i}]"
        if not isinstance(b, dict):
            _error(path, "give a beat object.")
        # Near-miss names models use (Phase 4 benchmark: "subtitle"); the error names the right field.
        aliases = {"subtitle": "sub", "subtext": "sub", "caption": "sub", "headline": "text", "title": "text",
                   "duration": "bars", "type": "kind", "list": "items", "bullets": "items", "value": "number", "stat": "number"}
        for key in sorted(b.keys() - allowed):
            _error(f"{path}.{key}", f"unknown beat field; use {aliases[key]}." if key in aliases
                   else "unknown beat field; beat fields are " + ", ".join(sorted(allowed)) + ".")
        if not isinstance(b.get("id"), str) or not re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_-]{0,47}", b["id"]):
            _error(path + ".id", "use a letter followed by up to 47 letters, numbers, dashes or underscores.")
        if b["id"] in ids:
            _error(path + ".id", "each beat needs a unique id.")
        ids.add(b["id"])
        if b.get("kind") not in KINDS or not may.get(b["kind"], bool)(b):
            if not (b.get("kind") in may and held(p["id"], lambda film: any(x.get("id") == b["id"] and x.get("kind") == b["kind"] for x in film.get("beats") or []))):
                _error(path + ".kind", "choose " + ", ".join(k for k in KINDS if k not in may or may[k]({})) + ".")
        if b["kind"] == "big-number" and str(b.get("number", "")).strip() == "":
            _error(path + ".number", 'a big-number beat needs its number, e.g. "312" or "30s"; or use kind statement.')
        if "say" in b:
            _say(b["say"], path + ".say")
            b.setdefault("bars", 1)   # a narrated beat lasts as long as its line; bars only matter without one
        elif b.get("kind") in ("story", "shot", "screen", "drawn"):
            b.setdefault("bars", 1)   # a story shot without a line lasts its hold, a film shot its own seconds
        _number(b.get("bars"), path + ".bars", .5, 8)
        if b["bars"] * 2 != int(b["bars"] * 2):
            _error(path + ".bars", "use half-bar steps (0.5, 1, 1.5...).")
        # 2.4.0 Studio Editor (Designs/Studio - Editor/spec.md): a shot's own name and direction, and its Push in
        # (a share of the frame, 0 to 0.5) and Hold title (seconds the title holds, 0 to 4). Stored with the shot.
        for field, limit in (("text", 140), ("sub", 100), ("treatment", 80), ("name", 60), ("direction", 300)):
            if field in b:
                _text(b[field], path + "." + field, limit)
        if "number" in b:
            if isinstance(b["number"], str):
                _text(b["number"], path + ".number", 140)
            else:
                _number(b["number"], path + ".number", -1e15, 1e15)
        if "items" in b:
            if not isinstance(b["items"], list) or len(b["items"]) > 5:
                _error(path + ".items", "give at most 5 text items.")
            for j, item in enumerate(b["items"]):
                _text(item, f"{path}.items[{j}]", 60)
        if "push" in b:
            _number(b["push"], path + ".push", 0, .5)
        if "hold_title" in b:
            _number(b["hold_title"], path + ".hold_title", 0, 4)
        if "image" in b and (not isinstance(b["image"], str) or not ASSET.fullmatch(b["image"])):
            _error(path + ".image", "use assets/<sha256>.png, .jpg, .gif or .webp from video_add_image.")
        for field, choices in (("camera", CAMERAS), ("transition", TRANSITIONS)):
            if field in b and b[field] not in choices:
                _error(path + "." + field, "choose " + ", ".join(choices) + ".")
        if b["kind"] == "scene":
            _scene(b.get("scene"), path + ".scene")
        elif "scene" in b:
            _error(path + ".scene", "only a scene beat has a scene; set kind to scene or remove it.")
        if b["kind"] == "stage":
            _stage(b.get("stage"), path + ".stage")
        elif "stage" in b:
            _error(path + ".stage", "only a stage beat (Pack B, 3D) has a stage; set kind to stage or remove it.")
        if b["kind"] == "voxel":
            _voxel(b.get("voxel"), path + ".voxel")
        elif "voxel" in b:
            _error(path + ".voxel", "only a voxel beat (Pack C, blocky world) has a voxel; set kind to voxel or remove it.")
        if "sound" in b:
            _sound(b, path + ".sound")
        if b["kind"] == "shot":
            _shot(b.get("shot"), path + ".shot")
        elif "shot" in b:
            _error(path + ".shot", "only a shot beat (the Cinematic film pack) has a shot; set kind to shot or remove it.")
        if b["kind"] == "screen":
            video_screen.validate(b, path + ".screen", p["id"])
        elif "screen" in b:
            _error(path + ".screen", "only a screen beat (a recording) has a screen; set kind to screen or remove it.")
        if b["kind"] == "drawn":
            video_drawn.validate(b, path + ".drawn", p["id"])
        elif "drawn" in b:
            _error(path + ".drawn", "only a drawn beat has a page; set kind to drawn or remove it.")
        if "show" in b:
            video_screen.validate_show(b, path + ".show", p)
        if b["kind"] == "world":
            # The 2.5D World pack (core/video_world.py): role figures in a 3D set, a moving camera, word-timed actions.
            from core import video_world
            video_world.validate_world(b.get("world"), path + ".world", b.get("say"))
        elif "world" in b:
            _error(path + ".world", "only a world beat (the 2.5D World pack) has a world; set kind to world or remove it.")
        if b["kind"] == "story":
            _story_beat(b, path)
        else:
            for key in ("story", "speaker", "flashback", "gap", "hold"):
                if key in b:
                    _error(f"{path}.{key}", "only a story beat (the Story Short format, Pack C classic) has this; set kind to story or remove it.")
    if any(b["kind"] == "story" for b in beats):
        # The Story Short is its own format: every shot a story beat, 1080 x 1920 only.
        if not all(b["kind"] == "story" for b in beats):
            _error("beats", "a Story Short is all story beats; make the other beats story beats or put them in another video.")
        if p["aspects"] != ["9:16"]:
            _error("aspects", "a Story Short is 9:16 only (1080 x 1920, the avatar strip over the block scene).")
        if p.get("chapters"):
            _error("chapters", "a Story Short is a Short (25 to 60 seconds); it has no chapters.")
    _cast(p, beats)
    _style_pack(p)
    if "renderer" in p:
        if p["renderer"] is None:
            p.pop("renderer")
        elif p["renderer"] not in RENDERERS_3D:
            _error("renderer", "choose threejs (built in) or blender (only when Blender is installed); it draws the 3D stage beats.")
        elif p["renderer"] == "blender" and any(b["kind"] == "shot" for b in beats):
            _error("renderer", "a video with film shots (kind shot) renders with three.js: the Blender Cycles route for film shots is "
                               "designed but not built yet. Leave renderer out or use threejs.")
        elif p["renderer"] == "blender" and any(b["kind"] in ("voxel", "story") for b in beats):
            _error("renderer", "a video with blocky world beats (voxel, pastel or classic) or a Story Short renders with three.js only: "
                               "Blender is not built for Pack C (its pixel faces change every frame, and a Story Short draws two pictures "
                               "a frame and grades its flashbacks). Leave renderer out or use threejs.")
        elif p["renderer"] == "blender" and any(b["kind"] == "world" for b in beats):
            _error("renderer", "a video with world beats (the 2.5D World pack) renders with three.js only: its characters are "
                               "flat drawings redrawn every frame. Leave renderer out or use threejs.")
    # Tracks and clips over the beats (core/video_tracks.py); a video without them is unchanged.
    from core import video_tracks
    from core import video_media
    video_tracks.validate(p, _audio_lookup(p["id"]), video_media.lookup(p["id"]))
    if is_narrated or "narration" in p:
        # A film with its own direction shows captions when someone asks for them (or for how they look), not because nobody did.
        said = p.get("narration")
        if p.get("direction") and (not said or isinstance(said, dict)):
            said = {"captions": "caption_style" in (said or {}), **(said or {})}
        p["narration"] = _narration(said)
    for i, b in enumerate(beats):
        _timing(b, p.get("narration"), f"beats[{i}]", beat_voice(p, b))
    if has_chapters:
        if not is_narrated:
            _error("chapters", "chapters are for narrated long videos; give the beats say lines, or remove chapters.")
        p["chapters"] = _chapters(p["chapters"], beats)
    limit = CHAPTERED_MAX_SECONDS if has_chapters else NARRATED_MAX_SECONDS if is_narrated else MAX_SECONDS
    if duration(p) > limit:
        _error("beats", f"total duration must be at most {limit} seconds; " +
               ("shorten or remove narration lines." if is_narrated else "reduce bars or raise bpm.")
               + (" A longer narrated video can be split into chapters (up to 20 minutes)." if is_narrated and not has_chapters else ""))
    if has_chapters:
        for span in chapter_spans(p):
            if span["end"] - span["start"] > CHAPTER_MAX_SECONDS:
                _error("chapters", f"chapter {span['id']} runs {span['end'] - span['start']:.0f} seconds; a chapter is at most "
                                   f"{CHAPTER_MAX_SECONDS} seconds, so split it.")
    p.setdefault("music", {"mood": "energetic", "volume": .7})
    music = p["music"]
    if not isinstance(music, dict):
        _error("music", "give mood and volume.")
    for key in music.keys() - {"mood", "volume"}:
        _error("music." + key, "unknown music field.")
    if music.get("mood") not in MOODS:
        _error("music.mood", "choose " + ", ".join(MOODS) + ".")
    _number(music.get("volume"), "music.volume", 0, 1)
    video_drawn.settle(p)
    _name_samples(p)
    return p


def _sound(b, path):
    """A beat's sound design (core/video_sound.py), all optional: the ambience bed under the shot and its level, hits at
    times in the shot, whether the score builds to this shot's start (mark), and the sound of the cut to the next shot
    when it should differ from the picture's transition. A beat without `sound` is untouched."""
    from core import video_sound
    v = b["sound"]
    if b.get("kind") == "story":
        _error(path, "a story beat's sounds go in story.sfx; remove sound.")
    if not isinstance(v, dict):
        _error(path, "give ambience, level, events, mark or transition.")
    for key in sorted(v.keys() - {"ambience", "level", "events", "mark", "transition"}):
        _error(f"{path}.{key}", "unknown sound field; use ambience, level, events, mark or transition.")
    v.setdefault("ambience", "none")
    if v["ambience"] not in video_sound.AMBIENCES:
        _error(path + ".ambience", "choose " + ", ".join(video_sound.AMBIENCES) + ".")
    v.setdefault("level", .5)
    _number(v["level"], path + ".level", 0, 1)
    events = v.setdefault("events", [])
    if not isinstance(events, list) or len(events) > video_sound.MAX_EVENTS:
        _error(path + ".events", f"give at most {video_sound.MAX_EVENTS} events, each {{t, kind, level}}.")
    for j, e in enumerate(events):
        where = f"{path}.events[{j}]"
        if not isinstance(e, dict) or e.keys() - {"t", "kind", "level"}:
            _error(where, "give {t, kind, level}: the seconds into the shot the sound hits, what it is, and how loud (0 to 1).")
        if e.get("kind") not in video_sound.EVENT_KINDS:
            _error(where + ".kind", "choose " + ", ".join(video_sound.EVENT_KINDS) + ".")
        e.setdefault("t", 0)
        _number(e["t"], where + ".t", 0, 120)
        e.setdefault("level", .7)
        _number(e["level"], where + ".level", 0, 1)
    if "mark" in v:
        if not isinstance(v["mark"], bool):
            _error(path + ".mark", "use true or false.")
        if not v["mark"]:
            v.pop("mark")
    if "transition" in v and v["transition"] not in video_sound.TRANSITION_SOUNDS:
        _error(path + ".transition", "choose " + ", ".join(video_sound.TRANSITION_SOUNDS) + ".")


def _scene(value, path):
    """A Pack A scene: a setting drawn as parallax layers, a shot size, up to three cast members and a few props."""
    from core import character_store, style_packs
    if not isinstance(value, dict):
        _error(path, "give setting, shot, cast and props.")
    for key in value.keys() - {"setting", "shot", "cast", "props"}:
        _error(f"{path}.{key}", "unknown scene field; use setting, shot, cast or props.")
    value.setdefault("setting", "meadow")
    value.setdefault("shot", "medium")
    value.setdefault("cast", [])
    value.setdefault("props", [])
    if value["setting"] not in style_packs.SETTINGS:
        _error(path + ".setting", "choose " + ", ".join(style_packs.SETTINGS) + ".")
    if value["shot"] not in style_packs.SHOTS:
        _error(path + ".shot", "choose " + ", ".join(style_packs.SHOTS) + ".")
    if not isinstance(value["cast"], list) or len(value["cast"]) > MAX_ON_SCREEN:
        _error(path + ".cast", f"give at most {MAX_ON_SCREEN} characters on screen.")
    seen, speaking = set(), 0
    for i, member in enumerate(value["cast"]):
        where = f"{path}.cast[{i}]"
        if not isinstance(member, dict):
            _error(where, "give {character, x, view, expression, action, speaking}.")
        for key in member.keys() - {"character", "x", "view", "expression", "action", "speaking", "facing", "turn"}:
            _error(f"{where}.{key}", "unknown cast field; use character, x, view, expression, action, speaking, facing or turn.")
        if not isinstance(member.get("character"), str) or not re.fullmatch(r"[a-f0-9]{12}", member["character"]):
            _error(where + ".character", "use a character id from the project's cast.")
        if member["character"] in seen:
            _error(where + ".character", "a character appears once per scene.")
        seen.add(member["character"])
        member.setdefault("x", round((i + 1) / (len(value["cast"]) + 1), 3))
        _number(member["x"], where + ".x", 0, 1)
        for key, choices, default in (("view", character_store.VIEWS, "front"), ("expression", character_store.EXPRESSIONS, "neutral"),
                                      ("action", ACTIONS, "idle"), ("facing", ("left", "right"), "right")):
            member.setdefault(key, default)
            if member[key] not in choices:
                _error(f"{where}.{key}", "choose " + ", ".join(choices) + ".")
        if "turn" in member and member["turn"] not in character_store.VIEWS:
            _error(where + ".turn", "the view the head turns to: " + ", ".join(character_store.VIEWS) + ".")
        member.setdefault("speaking", False)
        if not isinstance(member["speaking"], bool):
            _error(where + ".speaking", "use true or false.")
        speaking += member["speaking"]
    if speaking > 1:
        _error(path + ".cast", "one narrator voice speaks at a time: mark at most one character speaking.")
    if not isinstance(value["props"], list) or len(value["props"]) > MAX_PROPS:
        _error(path + ".props", f"give at most {MAX_PROPS} props.")
    for i, prop in enumerate(value["props"]):
        where = f"{path}.props[{i}]"
        if not isinstance(prop, dict):
            _error(where, "give {icon, x, y, size}.")
        for key in prop.keys() - {"icon", "x", "y", "size", "float"}:
            _error(f"{where}.{key}", "unknown prop field; use icon, x, y, size or float.")
        if prop.get("icon") not in style_packs.PROPS:
            _error(where + ".icon", "choose " + ", ".join(style_packs.PROPS) + ".")
        prop.setdefault("x", .5)
        prop.setdefault("y", .3)
        prop.setdefault("size", .1)
        prop.setdefault("float", False)
        _number(prop["x"], where + ".x", 0, 1)
        _number(prop["y"], where + ".y", 0, 1)
        _number(prop["size"], where + ".size", .03, .35)
        if not isinstance(prop["float"], bool):
            _error(where + ".float", "use true or false.")


def _stage(value, path):
    """A Pack B stage shot: the studio set's tone, a shot size, up to three mascots, stand-in people, glossy props and
    floating labels over heads (static/motion/stage.js builds it in 3D)."""
    from core import style_packs
    if not isinstance(value, dict):
        _error(path, "give set, shot, cast, people, props and labels.")
    for key in value.keys() - {"set", "shot", "pedestal", "cast", "people", "props", "labels"}:
        _error(f"{path}.{key}", "unknown stage field; use set, shot, pedestal, cast, people, props or labels.")
    value.setdefault("set", "lavender")
    value.setdefault("shot", "medium")
    value.setdefault("pedestal", False)
    value.setdefault("cast", [])
    value.setdefault("people", {"count": 0})
    value.setdefault("props", [])
    value.setdefault("labels", [])
    if value["set"] not in style_packs.STAGE_SETS:
        _error(path + ".set", "choose " + ", ".join(style_packs.STAGE_SETS) + ".")
    if value["shot"] not in style_packs.SHOTS:
        _error(path + ".shot", "choose " + ", ".join(style_packs.SHOTS) + ".")
    if not isinstance(value["pedestal"], bool):
        _error(path + ".pedestal", "use true or false.")
    _shot_cast(value, path)
    _shot_people(value, path, style_packs.MAX_PEOPLE)
    if not isinstance(value["props"], list) or len(value["props"]) > MAX_PROPS:
        _error(path + ".props", f"give at most {MAX_PROPS} props.")
    for i, prop in enumerate(value["props"]):
        where = f"{path}.props[{i}]"
        if not isinstance(prop, dict):
            _error(where, "give {shape, x, depth, size, color}.")
        for key in prop.keys() - {"shape", "x", "depth", "size", "color"}:
            _error(f"{where}.{key}", "unknown prop field; use shape, x, depth, size or color.")
        if prop.get("shape") not in style_packs.STAGE_PROPS:
            _error(where + ".shape", "choose " + ", ".join(style_packs.STAGE_PROPS) + ".")
        prop.setdefault("x", .7 if i % 2 else -.7)
        prop.setdefault("depth", .5)
        prop.setdefault("size", .4)
        prop.setdefault("color", i % 5)
        _number(prop["x"], where + ".x", -1, 1)
        _number(prop["depth"], where + ".depth", 0, 1)
        _number(prop["size"], where + ".size", .1, 1)
        if isinstance(prop["color"], bool) or not isinstance(prop["color"], int) or not 0 <= prop["color"] <= 4:
            _error(where + ".color", "give 0 to 4 (mint, violet, gold, coral, blue).")
    _shot_labels(value, path)


def _shot_cast(value, path):
    """A 3D shot's cast (Pack B stage, Pack C voxel): up to three members, one speaking at a time."""
    from core import character_store, style_packs
    if not isinstance(value["cast"], list) or len(value["cast"]) > MAX_ON_SCREEN:
        _error(path + ".cast", f"give at most {MAX_ON_SCREEN} characters on screen.")
    seen, speaking = set(), 0
    for i, member in enumerate(value["cast"]):
        where = f"{path}.cast[{i}]"
        if not isinstance(member, dict):
            _error(where, "give {character, x, expression, action, speaking, facing, react}.")
        for key in member.keys() - {"character", "x", "expression", "action", "speaking", "facing", "react"}:
            _error(f"{where}.{key}", "unknown cast field; use character, x, expression, action, speaking, facing or react.")
        if not isinstance(member.get("character"), str) or not re.fullmatch(r"[a-f0-9]{12}", member["character"]):
            _error(where + ".character", "use a character id from the project's cast.")
        if member["character"] in seen:
            _error(where + ".character", "a character appears once per shot.")
        seen.add(member["character"])
        count = len(value["cast"])
        member.setdefault("x", 0 if count == 1 else round(-.6 + 1.2 * i / (count - 1), 3))
        _number(member["x"], where + ".x", -1, 1)
        for key, choices, default in (("expression", character_store.EXPRESSIONS, "neutral"), ("action", ACTIONS, "idle"),
                                      ("facing", style_packs.STAGE_FACINGS, "camera")):
            member.setdefault(key, default)
            if member[key] not in choices:
                _error(f"{where}.{key}", "choose " + ", ".join(choices) + ".")
        member.setdefault("speaking", False)
        if not isinstance(member["speaking"], bool):
            _error(where + ".speaking", "use true or false.")
        speaking += member["speaking"]
        if "react" in member:
            react = member["react"]
            if not isinstance(react, dict) or set(react) - {"at", "expression"}:
                _error(where + ".react", "give {at, expression}: the seconds into the shot and the expression it changes to.")
            react.setdefault("expression", "surprised")
            _number(react.get("at"), where + ".react.at", 0, 60)
            if react["expression"] not in character_store.EXPRESSIONS:
                _error(where + ".react.expression", "choose " + ", ".join(character_store.EXPRESSIONS) + ".")
    if speaking > 1:
        _error(path + ".cast", "one narrator voice speaks at a time: mark at most one character speaking.")


def _shot_people(value, path, most):
    """A 3D shot's faceless stand-in people: {count, seed}."""
    people = value["people"]
    if not isinstance(people, dict) or people.keys() - {"count", "seed"}:
        _error(path + ".people", f"give {{count, seed}}: how many stand-in people (0 to {most}) and a number that varies them.")
    people.setdefault("count", 0)
    people.setdefault("seed", 0)
    for key, high in (("count", most), ("seed", 999)):
        if isinstance(people[key], bool) or not isinstance(people[key], int) or not 0 <= people[key] <= high:
            _error(f"{path}.people.{key}", f"give a whole number from 0 to {high}.")


def _shot_labels(value, path):
    """Floating labels over heads in a 3D shot: who each floats over, its number or word, a line under it, its time."""
    from core import style_packs
    people = value["people"]
    if not isinstance(value["labels"], list) or len(value["labels"]) > style_packs.MAX_LABELS:
        _error(path + ".labels", f"give at most {style_packs.MAX_LABELS} labels.")
    for i, label in enumerate(value["labels"]):
        where = f"{path}.labels[{i}]"
        if not isinstance(label, dict) or label.keys() - {"over", "text", "sub", "at"}:
            _error(where, "give {over, text, sub, at}: who it floats over (c0 for the first cast member, p0 for the first person), "
                          "the number or word, a short line under it, and the seconds into the shot it appears.")
        over = label.get("over")
        if not isinstance(over, str) or not re.fullmatch(r"[cp][0-9]", over) or \
                int(over[1]) >= (len(value["cast"]) if over[0] == "c" else people["count"]):
            _error(where + ".over", "name a cast member on this shot (c0, c1, c2) or a stand-in person (p0 to p7).")
        _text(label.get("text"), where + ".text", 16, True)
        label.setdefault("sub", "")
        _text(label["sub"], where + ".sub", 32)
        label.setdefault("at", 0)
        _number(label["at"], where + ".at", 0, 60)


def _voxel(value, path):
    """A Pack C voxel shot: the world (meadow, cave, village, sky island, ocean), the time of day, a shot size, a seed that
    varies the world, up to three blocky characters, stand-in people, props and floating labels (static/motion/voxel.js).
    `look` pastel (the default, our soft toy blocks) or classic (the classic block world, static/motion/classic.js)."""
    from core import style_packs
    if not isinstance(value, dict):
        _error(path, "give world, time, shot, seed, cast, people, props and labels.")
    for key in value.keys() - {"world", "time", "shot", "seed", "cast", "people", "props", "labels", "look"}:
        _error(f"{path}.{key}", "unknown voxel field; use world, time, shot, seed, cast, people, props, labels or look.")
    if value.get("look", "pastel") not in style_packs.VOXEL_LOOKS:
        _error(path + ".look", "choose " + ", ".join(style_packs.VOXEL_LOOKS) + ".")
    if value.get("look") == "pastel":
        value.pop("look")      # the default is not stored, so older videos stay as they were
    value.setdefault("world", "meadow")
    value.setdefault("time", "day")
    value.setdefault("shot", "medium")
    value.setdefault("seed", 0)
    value.setdefault("cast", [])
    value.setdefault("people", {"count": 0})
    value.setdefault("props", [])
    value.setdefault("labels", [])
    for key, choices in (("world", style_packs.VOXEL_WORLDS), ("time", style_packs.VOXEL_TIMES), ("shot", style_packs.SHOTS)):
        if value[key] not in choices:
            _error(f"{path}.{key}", "choose " + ", ".join(choices) + ".")
    if isinstance(value["seed"], bool) or not isinstance(value["seed"], int) or not 0 <= value["seed"] <= 999:
        _error(path + ".seed", "give a whole number from 0 to 999; it varies the world's hills, trees and clouds.")
    _shot_cast(value, path)
    _shot_people(value, path, style_packs.VOXEL_MAX_PEOPLE)
    if not isinstance(value["props"], list) or len(value["props"]) > MAX_PROPS:
        _error(path + ".props", f"give at most {MAX_PROPS} props.")
    for i, prop in enumerate(value["props"]):
        where = f"{path}.props[{i}]"
        if not isinstance(prop, dict):
            _error(where, "give {kind, x, depth}.")
        for key in prop.keys() - {"kind", "x", "depth"}:
            _error(f"{where}.{key}", "unknown prop field; use kind, x or depth.")
        if prop.get("kind") not in style_packs.VOXEL_PROPS:
            _error(where + ".kind", "choose " + ", ".join(style_packs.VOXEL_PROPS) + ".")
        prop.setdefault("x", .7 if i % 2 else -.7)
        prop.setdefault("depth", .5)
        _number(prop["x"], where + ".x", -1, 1)
        _number(prop["depth"], where + ".depth", 0, 1)
    _shot_labels(value, path)


def _hex(value, path):
    if not isinstance(value, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", value):
        _error(path, "give a colour as #rrggbb.")


def _shot(value, path):
    """A film shot (the Cinematic film pack; static/motion/film.js is the same schema in the player, film3d.js draws it):
    seconds, a built-in environment, an optional subject, a keyframed camera path of 2 to 4 keys (position, look-at, lens
    in mm, focus distance in metres, f-stop, each with an ease), a lighting preset, the air (mist, fog, rain, snow, dust as
    amounts from 0 to 1), the grade (tone curve, exposure, grain, bloom with a hard cap, vignette) and how it hands to the
    next beat. Distances are metres in every environment. Whatever is left out takes the environment's own default."""
    from core import style_packs as sp
    if not isinstance(value, dict):
        _error(path, "give seconds, environment, subject, camera, lighting, atmosphere, grade and into_next.")
    known = {"seconds", "environment", "seed", "tint", "subject", "camera", "lighting", "atmosphere", "grade", "into_next", "into_seconds", "text_at"}
    for key in sorted(value.keys() - known):
        _error(f"{path}.{key}", "unknown shot field; use " + ", ".join(sorted(known)) + ".")
    value.setdefault("seconds", 4)
    _number(value["seconds"], path + ".seconds", *sp.FILM_SECONDS)
    value.setdefault("environment", "mist")
    if value["environment"] not in sp.FILM_ENVIRONMENTS:
        _error(path + ".environment", "choose " + ", ".join(sp.FILM_ENVIRONMENTS) + ".")
    value.setdefault("seed", 0)
    if isinstance(value["seed"], bool) or not isinstance(value["seed"], int) or not 0 <= value["seed"] <= 999:
        _error(path + ".seed", "give a whole number from 0 to 999; it varies the environment.")
    if "tint" in value:
        _hex(value["tint"], path + ".tint")
    if "subject" in value:
        subject = value["subject"]
        if not isinstance(subject, dict):
            _error(path + ".subject", "give {kind, color, scale}.")
        for key in sorted(subject.keys() - {"kind", "color", "scale"}):
            _error(f"{path}.subject.{key}", "unknown subject field; use kind, color or scale.")
        if subject.get("kind") not in sp.FILM_SUBJECTS:
            _error(path + ".subject.kind", "choose " + ", ".join(sp.FILM_SUBJECTS) + ".")
        if "color" in subject:
            _hex(subject["color"], path + ".subject.color")
        subject.setdefault("scale", 1)
        _number(subject["scale"], path + ".subject.scale", *sp.FILM_SUBJECT_SCALE)
    if "camera" in value:
        keys = value["camera"]
        low, high = sp.FILM_CAMERA_KEYS
        if not isinstance(keys, list) or not low <= len(keys) <= high:
            _error(path + ".camera", f"give {low} to {high} camera keys, each {{at, pos, look, lens, focus, fstop, ease}}; "
                                     "leave camera out for the environment's own move.")
        last = -1.
        for i, key in enumerate(keys):
            where = f"{path}.camera[{i}]"
            if not isinstance(key, dict):
                _error(where, "give {at, pos, look, lens, focus, fstop, ease}.")
            for name in sorted(key.keys() - {"at", "pos", "look", "lens", "focus", "fstop", "ease"}):
                _error(f"{where}.{name}", "unknown camera key field; use at, pos, look, lens, focus, fstop or ease.")
            key.setdefault("at", round(i / (len(keys) - 1), 4))
            _number(key["at"], where + ".at", 0, 1)
            if key["at"] <= last:
                _error(where + ".at", "camera keys go in order: each at (0 to 1 along the shot) is later than the one before.")
            last = key["at"]
            for name in ("pos", "look"):
                point = key.get(name)
                if not isinstance(point, list) or len(point) != 3:
                    _error(f"{where}.{name}", "give [x, y, z] in metres (y is up; the default camera looks along -z).")
                for j, n in enumerate(point):
                    _number(n, f"{where}.{name}[{j}]", -sp.FILM_REACH, sp.FILM_REACH)
            if key["pos"] == key["look"]:
                _error(where + ".look", "the camera cannot look at the point it stands on.")
            key.setdefault("lens", 35)
            _number(key["lens"], where + ".lens", *sp.FILM_LENS)
            if "focus" in key:
                _number(key["focus"], where + ".focus", *sp.FILM_FOCUS)
            key.setdefault("fstop", 4)
            _number(key["fstop"], where + ".fstop", *sp.FILM_FSTOP)
            key.setdefault("ease", "linear")
            if key["ease"] not in sp.FILM_EASES:
                _error(where + ".ease", "choose " + ", ".join(sp.FILM_EASES) + ".")
        if keys[0]["at"] != 0 or keys[-1]["at"] != 1:
            _error(path + ".camera", "the first camera key is at 0 and the last at 1.")
    value.setdefault("lighting", "natural")
    if value["lighting"] not in sp.FILM_LIGHTING:
        _error(path + ".lighting", "choose " + ", ".join(sp.FILM_LIGHTING) + ".")
    if "atmosphere" in value:
        air = value["atmosphere"]
        if not isinstance(air, dict):
            _error(path + ".atmosphere", "give amounts from 0 to 1 for any of " + ", ".join(sp.FILM_ATMOSPHERE) + ".")
        for key in sorted(air.keys() - set(sp.FILM_ATMOSPHERE)):
            _error(f"{path}.atmosphere.{key}", "unknown kind of air; use " + ", ".join(sp.FILM_ATMOSPHERE) + ".")
        for key, amount in air.items():
            _number(amount, f"{path}.atmosphere.{key}", 0, 1)
    if "grade" in value:
        grade = value["grade"]
        if not isinstance(grade, dict):
            _error(path + ".grade", "give tone, exposure, grain, bloom and vignette.")
        for key in sorted(grade.keys() - {"tone", "exposure", "grain", "bloom", "vignette"}):
            _error(f"{path}.grade.{key}", "unknown grade field; use tone, exposure, grain, bloom or vignette.")
        if "tone" in grade and grade["tone"] not in sp.FILM_TONES:
            _error(path + ".grade.tone", "choose " + ", ".join(sp.FILM_TONES) + ".")
        for key, (low, high) in (("exposure", sp.FILM_EXPOSURE), ("grain", (0, sp.FILM_GRAIN_MAX)), ("bloom", (0, sp.FILM_BLOOM_MAX)),
                                 ("vignette", (0, sp.FILM_VIGNETTE_MAX))):
            if key in grade:
                _number(grade[key], f"{path}.grade.{key}", low, high)
    value.setdefault("into_next", "cut")
    if value["into_next"] not in sp.FILM_INTO:
        _error(path + ".into_next", "choose " + ", ".join(sp.FILM_INTO) + ".")
    if "into_seconds" in value:
        _number(value["into_seconds"], path + ".into_seconds", *sp.FILM_INTO_SECONDS)
    if "text_at" in value:
        _number(value["text_at"], path + ".text_at", 0, sp.FILM_SECONDS[1])


def _ref(value, path, say, most=60):
    """A moment in a story shot: {word: n} (the n-th word of its line) or {t: seconds into the shot}."""
    if not isinstance(value, dict) or not value or not value.keys() <= {"word", "t", "after"} or ("word" in value) == ("t" in value)             or ("after" in value and "word" not in value):
        _error(path, "give {word: n} (the n-th word of the line, from 0; after: seconds later, up to 3) or {t: seconds into the shot}.")
    if "after" in value:
        _number(value["after"], path + ".after", 0, 3)
    if "word" in value:
        n = len(clause_words(say)) if say else 0
        if isinstance(value["word"], bool) or not isinstance(value["word"], int) or not 0 <= value["word"] < max(1, n) or not n:
            _error(path + ".word", f"give a word number from 0 to {max(0, n - 1)} of this shot's line" if n else
                   "this shot has no line; give {t: seconds} instead.")
    else:
        _number(value["t"], path + ".t", 0, most)


def clause_words(say):
    """The words of a line as the captions show them (one a frame of the word captions)."""
    return [w for w in str(say).split() if re.search(r"\w", w)]


def _story_beat(b, path):
    """A Story Short shot (Pack C classic, static/motion/classic.js and story.js): who speaks its line (the dialogue has no
    narrator), whether it is in a flashback, the gap after the line (or how long a shot without a line holds), and the
    scene: the place, the cast with their poses, moods and moves, up to three shots cut on words, effects, props and the
    sounds that hang on words."""
    from core import style_packs
    say = b.get("say")
    if "say" in b:
        if not isinstance(b.get("speaker"), str) or not re.fullmatch(r"[a-f0-9]{12}", b["speaker"]):
            _error(path + ".speaker", "a story beat's line is spoken by a character: give its id (from the project's cast).")
        if "hold" in b:
            _error(path + ".hold", "a shot with a line lasts as long as the line and its gap; use gap, not hold.")
        b.setdefault("gap", STORY_GAP)
        _number(b["gap"], path + ".gap", *STORY_GAP_RANGE)
    else:
        if "speaker" in b or "gap" in b:
            _error(path + ".say", "a shot without a line has no speaker or gap; give hold (seconds) instead, or add the line.")
        b.setdefault("hold", 1.2)
        _number(b["hold"], path + ".hold", *STORY_HOLD_RANGE)
    b.setdefault("flashback", False)
    if not isinstance(b["flashback"], bool):
        _error(path + ".flashback", "use true or false.")
    v = b.get("story")
    where = path + ".story"
    if not isinstance(v, dict):
        _error(where, "give place, cast and shots (and fx, props, sfx, keys as needed).")
    for key in v.keys() - {"place", "seed", "time", "cast", "shots", "fx", "props", "sfx", "keys"}:
        _error(f"{where}.{key}", "unknown story field; use place, seed, time, cast, shots, fx, props, sfx or keys.")
    v.setdefault("place", "meadow")
    v.setdefault("seed", 0)
    v.setdefault("time", "day")
    for key, choices in (("place", style_packs.STORY_PLACES), ("time", style_packs.STORY_TIMES)):
        if v[key] not in choices:
            _error(f"{where}.{key}", "choose " + ", ".join(choices) + ".")
    if isinstance(v["seed"], bool) or not isinstance(v["seed"], int) or not 0 <= v["seed"] <= 999:
        _error(where + ".seed", "give a whole number from 0 to 999.")
    cast = v.setdefault("cast", [])
    if not isinstance(cast, list) or len(cast) > style_packs.STORY_MAX_CAST:
        _error(where + ".cast", f"give at most {style_packs.STORY_MAX_CAST} characters on screen.")
    seen = set()
    for i, m in enumerate(cast):
        w = f"{where}.cast[{i}]"
        if not isinstance(m, dict):
            _error(w, "give {character, x, y, pose, mood, face, changes, move, leave}.")
        for key in m.keys() - {"character", "x", "y", "pose", "mood", "face", "changes", "move", "leave"}:
            _error(f"{w}.{key}", "unknown cast field; use character, x, y, pose, mood, face, changes, move or leave.")
        if not isinstance(m.get("character"), str) or not re.fullmatch(r"[a-f0-9]{12}", m["character"]) or m["character"] in seen:
            _error(w + ".character", "a character id from the project's cast, once per shot.")
        seen.add(m["character"])
        m.setdefault("x", 0 if len(cast) == 1 else round(-1.6 + 3.2 * i / (len(cast) - 1), 3))
        m.setdefault("y", 0)
        _number(m["x"], w + ".x", -12, 12)
        _number(m["y"], w + ".y", -6, 12)
        for key, choices, default in (("pose", style_packs.STORY_POSES, "idle"), ("mood", style_packs.STORY_MOODS, "neutral")):
            m.setdefault(key, default)
            if m[key] not in choices:
                _error(f"{w}.{key}", "choose " + ", ".join(choices) + ".")
        m.setdefault("face", "camera")
        _face(m["face"], w + ".face", len(cast))
        changes = m.setdefault("changes", [])
        if not isinstance(changes, list) or len(changes) > 6:
            _error(w + ".changes", "give at most 6 changes, each {at, pose, mood, face}.")
        for j, c in enumerate(changes):
            cw = f"{w}.changes[{j}]"
            if not isinstance(c, dict) or c.keys() - {"at", "pose", "mood", "face"} or "at" not in c or len(c) < 2:
                _error(cw, "give {at, pose, mood or face}: when (a word or a time) and what changes.")
            _ref(c["at"], cw + ".at", say)
            if "pose" in c and c["pose"] not in style_packs.STORY_POSES:
                _error(cw + ".pose", "choose " + ", ".join(style_packs.STORY_POSES) + ".")
            if "mood" in c and c["mood"] not in style_packs.STORY_MOODS:
                _error(cw + ".mood", "choose " + ", ".join(style_packs.STORY_MOODS) + ".")
            if "face" in c:
                _face(c["face"], cw + ".face", len(cast))
        if "move" in m:
            mv = m["move"]
            if not isinstance(mv, dict) or mv.keys() - {"to", "at", "run"} or not isinstance(mv.get("to"), list) or len(mv["to"]) != 2:
                _error(w + ".move", "give {to: [x, y], at, run}: where it walks to, when it starts, and run true to run.")
            _number(mv["to"][0], w + ".move.to[0]", -14, 14)
            _number(mv["to"][1], w + ".move.to[1]", -8, 14)
            mv.setdefault("at", {"t": 0})
            _ref(mv["at"], w + ".move.at", say)
            mv.setdefault("run", False)
            if not isinstance(mv["run"], bool):
                _error(w + ".move.run", "use true or false.")
        if "leave" in m:
            if not isinstance(m["leave"], dict) or set(m["leave"]) != {"at"}:
                _error(w + ".leave", "give {at}: when it turns and walks away (a word or a time).")
            _ref(m["leave"]["at"], w + ".leave.at", say)
    if "say" in b and b["speaker"] not in seen and cast:
        pass      # an off-screen speaker is allowed (the avatar strip still shows who talks)
    shots = v.setdefault("shots", [{"shot": "medium", "on": 0}])
    if not isinstance(shots, list) or not 1 <= len(shots) <= style_packs.STORY_MAX_SHOTS:
        _error(where + ".shots", f"give 1 to {style_packs.STORY_MAX_SHOTS} shots; a cut lands just before the word it hangs on.")
    for j, s in enumerate(shots):
        sw = f"{where}.shots[{j}]"
        if not isinstance(s, dict) or s.keys() - {"shot", "on", "with", "at", "push", "shake", "side"}:
            _error(sw, "give {shot, on, with, at, push, shake, side}.")
        s.setdefault("shot", "medium")
        if s["shot"] not in style_packs.STORY_SHOTS:
            _error(sw + ".shot", "choose " + ", ".join(style_packs.STORY_SHOTS) + ".")
        s.setdefault("on", 0)
        for key in ("on", "with"):
            if key in s and (isinstance(s[key], bool) or not isinstance(s[key], int) or not 0 <= s[key] < max(1, len(cast))):
                _error(f"{sw}.{key}", f"give the cast member's number on this shot (0 to {max(0, len(cast) - 1)}).")
        if j == 0 and "at" in s:
            _error(sw + ".at", "the first shot starts the beat; only later shots give at.")
        if j > 0:
            if "at" not in s:
                _error(sw + ".at", "a later shot cuts at a word or a time: give at.")
            _ref(s["at"], sw + ".at", say)
        s.setdefault("push", .3)
        _number(s["push"], sw + ".push", 0, .6)
        s.setdefault("shake", False)
        if not isinstance(s["shake"], bool):
            _error(sw + ".shake", "use true or false.")
        if "side" in s and s["side"] not in ("left", "right"):
            _error(sw + ".side", "choose left or right.")
    for key, most, fields, choices in (("fx", 4, {"kind", "at", "on", "x", "y", "radius", "seconds"}, style_packs.STORY_FX),
                                       ("props", 6, {"kind", "x", "y", "colour"}, style_packs.STORY_PROPS),
                                       ("sfx", 6, {"kind", "at"}, style_packs.STORY_SFX)):
        items = v.setdefault(key, [])
        if not isinstance(items, list) or len(items) > most:
            _error(f"{where}.{key}", f"give at most {most}.")
        for j, item in enumerate(items):
            iw = f"{where}.{key}[{j}]"
            if not isinstance(item, dict) or item.keys() - fields:
                _error(iw, "give " + ", ".join(sorted(fields)) + ".")
            if item.get("kind") not in choices:
                _error(iw + ".kind", "choose " + ", ".join(choices) + ".")
            if "at" in fields:
                item.setdefault("at", {"t": 0})
                _ref(item["at"], iw + ".at", say)
            if "on" in item and (isinstance(item["on"], bool) or not isinstance(item["on"], int) or not 0 <= item["on"] < max(1, len(cast))):
                _error(iw + ".on", "give the cast member's number on this shot.")
            if key == "fx" and item["kind"] in ("fall", "splat") and "on" not in item:
                _error(iw + ".on", f"a {item['kind']} happens to a cast member: give on.")
            for field, lo, hi in (("x", -14, 14), ("y", -8, 16), ("radius", 1, 5), ("seconds", .3, 4)):
                if field in item:
                    _number(item[field], f"{iw}.{field}", lo, hi)
            if "colour" in item and (not isinstance(item["colour"], str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", item["colour"])):
                _error(iw + ".colour", "a colour like #e8434e.")
    keys = v.setdefault("keys", [])
    if not isinstance(keys, list) or len(keys) > 8 or any(not isinstance(k, str) or not 0 < len(k) <= 24 for k in keys):
        _error(where + ".keys", "give at most 8 key words (shown in the speaker's colour).")


def _face(value, path, count):
    ok = value in ("camera", "left", "right", "away") or (isinstance(value, str) and re.fullmatch(r"c[0-3]", value) and int(value[1]) < count) \
        or (not isinstance(value, bool) and isinstance(value, (int, float)) and -180 <= value <= 180)
    if not ok:
        _error(path, "choose camera, left, right, away, a cast member (c0, c1...) to face, or an angle in degrees.")


def _cast(p, beats):
    """Validate project designs and library pins before linking them to the scenes that use them."""
    from core import character_store, style_packs
    scenes = [b for b in beats if b["kind"] == "scene"]
    cast = p.get("cast", [])
    if not isinstance(cast, list) or len(cast) > MAX_CAST:
        _error("cast", f"give at most {MAX_CAST} characters, each {{character, version}}.")
    pinned = set()
    forms = {}
    for i, entry in enumerate(cast):
        if not isinstance(entry, dict) or set(entry) not in ({"character", "version"}, {"character", "version", "design"}):
            _error(f"cast[{i}]", "give {character, version} for a library character or include its project design.")
        if not isinstance(entry["character"], str) or not re.fullmatch(r"[a-f0-9]{12}", entry["character"]):
            _error(f"cast[{i}].character", "use a character id from character_list.")
        if entry["character"] in pinned:
            _error(f"cast[{i}].character", "each character is cast once, at one version.")
        pinned.add(entry["character"])
        if isinstance(entry["version"], bool) or not isinstance(entry["version"], int) or entry["version"] < 1:
            _error(f"cast[{i}].version", "use a version number of that character.")
        try:
            if "design" in entry:
                entry["design"] = character_store.validate(entry["design"])
            forms[entry["character"]] = character_store.form_of(character_store.cast_spec(entry))
        except (LookupError, ValueError) as error:
            _error(f"cast[{i}]", str(error).strip("'"))
    for i, b in enumerate(beats):
        for j, member in enumerate(b["scene"]["cast"] if b["kind"] == "scene" else []):
            if member["character"] not in pinned:
                _error(f"beats[{i}].scene.cast[{j}].character", "add this character to the project's cast with its version first.")
            if forms.get(member["character"]) in ("3d", "voxel"):
                _error(f"beats[{i}].scene.cast[{j}].character", "this is a 3D character or a blocky one; it plays stage or voxel beats. Cast a flat (2D) character or a role figure in a scene.")
        for j, member in enumerate(b["stage"]["cast"] if b["kind"] == "stage" else []):
            if member["character"] not in pinned:
                _error(f"beats[{i}].stage.cast[{j}].character", "add this character to the project's cast with its version first.")
            if forms.get(member["character"]) != "3d":
                _error(f"beats[{i}].stage.cast[{j}].character", "a stage beat casts 3D characters (make one with form 3d, such as Pip 3D).")
        for j, member in enumerate(b["voxel"]["cast"] if b["kind"] == "voxel" else []):
            if member["character"] not in pinned:
                _error(f"beats[{i}].voxel.cast[{j}].character", "add this character to the project's cast with its version first.")
            classic = b["voxel"].get("look") == "classic"
            if forms.get(member["character"]) != ("block" if classic else "voxel"):
                _error(f"beats[{i}].voxel.cast[{j}].character", "a classic-look voxel beat casts classic block characters (form block, such as Rook)."
                       if classic else "a voxel beat casts blocky characters (make one with form voxel, such as Pip Block).")
        for j, member in enumerate(b["world"]["cast"] if b["kind"] == "world" else []):
            if member["character"] not in pinned:
                _error(f"beats[{i}].world.cast[{j}].character", "add this character to the project's cast with its version first.")
            if forms.get(member["character"]) in ("3d", "voxel", "block"):
                _error(f"beats[{i}].world.cast[{j}].character", "a world beat casts drawn characters (a role figure or a 2D character), drawn as ink-outlined cards in the 3D set.")
        for j, member in enumerate(b["story"]["cast"] if b["kind"] == "story" else []):
            if member["character"] not in pinned:
                _error(f"beats[{i}].story.cast[{j}].character", "add this character to the project's cast with its version first.")
            if forms.get(member["character"]) != "block":
                _error(f"beats[{i}].story.cast[{j}].character", "a story beat casts classic block characters (form block, such as Rook, Fenn or Juno).")
        if b["kind"] == "story" and "speaker" in b:
            if b["speaker"] not in pinned:
                _error(f"beats[{i}].speaker", "the speaker is a character in the project's cast.")
            if forms.get(b["speaker"]) != "block":
                _error(f"beats[{i}].speaker", "a Story Short's speakers are classic block characters (form block).")
    if cast:
        p["cast"] = cast
    else:
        p.pop("cast", None)
    if scenes or "palette" in p:
        p.setdefault("palette", "dawn")
        if p["palette"] not in style_packs.PALETTES:
            _error("palette", "choose " + ", ".join(style_packs.PALETTES) + ".")


def _style_pack(p):
    """A user-made style pack the video is made in, pinned to one version ({id, version}); built-in packs need no pin.
    A video renders only in an approved version (core/video_render.py); its look comes from that version's numbers."""
    if "style_pack" not in p:
        return
    from core import style_pack_store
    value = p["style_pack"]
    if value is None:
        p.pop("style_pack")
        return
    if not isinstance(value, dict) or set(value) != {"id", "version"}:
        _error("style_pack", "give {id, version} of one of this account's style packs.")
    if isinstance(value["version"], bool) or not isinstance(value["version"], int) or value["version"] < 1:
        _error("style_pack.version", "use a version number of that pack.")
    try:
        style_pack_store.version_of(style_pack_store.get(value["id"]), value["version"])
    except LookupError as error:
        _error("style_pack", str(error).strip("'") + " The Styles tab in Studio > Content lists this account's packs.")


def _chapters(value, beats):
    """A long video's chapters: [{id, title, start}], each starting at a beat and running to the next chapter's start.
    Kept in beat order; the first chapter starts at the first beat (YouTube's first chapter is at 0:00)."""
    if not isinstance(value, list) or not MIN_CHAPTERS <= len(value) <= MAX_CHAPTERS:
        _error("chapters", f"give {MIN_CHAPTERS} to {MAX_CHAPTERS} chapters, each {{id, title, start}} (start: the id of its first beat).")
    order = {b["id"]: i for i, b in enumerate(beats)}
    out, ids, starts = [], set(), set()
    for i, chapter in enumerate(value):
        path = f"chapters[{i}]"
        if not isinstance(chapter, dict):
            _error(path, "give {id, title, start}.")
        for key in chapter.keys() - {"id", "title", "start"}:
            _error(f"{path}.{key}", "unknown chapter field; use id, title or start.")
        cid = chapter.get("id", f"c{i + 1}")
        if not isinstance(cid, str) or not re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_-]{0,47}", cid) or cid in ids:
            _error(path + ".id", "use a unique id: a letter followed by up to 47 letters, numbers, dashes or underscores.")
        ids.add(cid)
        title = chapter.get("title")
        _text(title, path + ".title", CHAPTER_TITLE_LIMIT, True)
        if any(c in title for c in "\r\n\t<>"):
            _error(path + ".title", "keep a chapter title on one line, without < or >.")
        if chapter.get("start") not in order:
            _error(path + ".start", "use the id of the beat the chapter starts at (video_outline lists them).")
        if chapter["start"] in starts:
            _error(path + ".start", "two chapters cannot start at the same beat.")
        starts.add(chapter["start"])
        out.append({"id": cid, "title": " ".join(title.split()), "start": chapter["start"]})
    out.sort(key=lambda c: order[c["start"]])
    if out[0]["start"] != beats[0]["id"]:
        _error("chapters", f"the first chapter starts at the first beat ({beats[0]['id']}), so the video opens on a chapter.")
    return out


def chapter_spans(project):
    """Each chapter with its place on the timeline: {id, title, first, last (beat indexes, last exclusive), start, end
    (seconds), first_frame, frames}. Frame f shows time f / fps; a chapter's part holds every frame from the first one at
    or after its start up to the next chapter's first frame, so the parts together are exactly the whole video's frames."""
    beats = project["beats"]
    index = {b["id"]: i for i, b in enumerate(beats)}
    chapters = project.get("chapters") or []
    starts, at = [], 0.
    for b in beats:
        starts.append(at)
        at += beat_seconds(b, project.get("bpm", 120))
    fps = project.get("fps", 30)
    total = math.ceil(at * fps - 1e-7)
    out = []
    for n, chapter in enumerate(chapters):
        first = index[chapter["start"]]
        last = index[chapters[n + 1]["start"]] if n + 1 < len(chapters) else len(beats)
        out.append({"id": chapter["id"], "title": chapter["title"], "first": first, "last": last, "start": starts[first],
                    "end": starts[last] if last < len(beats) else at, "first_frame": min(total, math.ceil(starts[first] * fps - 1e-7))})
    for n, span in enumerate(out):
        span["frames"] = (out[n + 1]["first_frame"] if n + 1 < len(out) else total) - span["first_frame"]
    return out


def chaptered(project) -> bool:
    return bool(project.get("chapters"))


def clauses(text):
    """The caption parts of a line: its sentences, a long one cut at its commas, semicolons or colons. Each part
    is spoken and measured on its own, so every caption's time is measured, never guessed."""
    out = []
    for sentence in re.split(r"(?<=[.!?\u2026])\s+", " ".join(str(text).split())):
        if len(sentence) <= CLAUSE_LIMIT:
            out.append(sentence)
            continue
        part = ""
        for piece in re.split(r"(?<=[,;:])\s+", sentence):
            if part and len(part) + 1 + len(piece) > CLAUSE_LIMIT:
                out.append(part)
                part = piece
            else:
                part = (part + " " + piece).strip()
        out.append(part)
    return [c for c in out if c]


def _say(value, path):
    _text(value, path, SAY_LIMIT, True)
    if not re.search(r"[A-Za-z0-9]", value):
        _error(path, "give a line with words to speak.")
    for part in clauses(value):
        if len(part) > CLAUSE_LIMIT:
            _error(path, f"a sentence without a comma runs past {CLAUSE_LIMIT} characters; split it or add punctuation "
                         "so each caption fits on screen.")


def _narration(value):
    from core import narrator_voices
    value = {"voice": DEFAULT_VOICE, "captions": True} if value is None else value
    if not isinstance(value, dict):
        _error("narration", "give voice and captions.")
    for key in value.keys() - {"voice", "captions", "caption_style", "speed"}:
        _error("narration." + key, "unknown narration field; use voice, captions, caption_style or speed.")
    out = {"voice": value.get("voice", DEFAULT_VOICE), "captions": value.get("captions", True)}
    if not narrator_voices.valid(out["voice"]):
        _error("narration.voice", "use " + narrator_voices.expected() + ".")
    if not isinstance(out["captions"], bool):
        _error("narration.captions", "use true or false.")
    style = value.get("caption_style", "line")
    if style not in CAPTION_STYLES:
        _error("narration.caption_style", "choose line, highlight (the word being said in the accent colour), box (on an accent box) "
                                          "or punch (one or two bold outlined words at a time, on the word).")
    if style != "line":
        out["caption_style"] = style     # the line style is the default and is not stored, so older videos stay as they were
    # The narrator's Kokoro speed (a style pack's voice speed, Reference Video Styles); 1 is the default and is not stored.
    speed = value.get("speed", 1)
    from core import character_store
    low, high = character_store.VOICE_SPEED
    if isinstance(speed, bool) or not isinstance(speed, (int, float)) or not low <= speed <= high:
        _error("narration.speed", f"give the narrator's speed from {low} to {high} (1 is Kokoro's own pace).")
    if round(float(speed), 3) != 1:
        out["speed"] = round(float(speed), 3)
    return out


def word_captions(project) -> bool:
    """Whether the video's captions light the word being said (they need word times from the narration)."""
    return (project.get("narration") or {}).get("caption_style", "line") != "line"


def voice_key(voice: dict) -> str:
    """A voice as the cache key carries it: the Kokoro id, then its speed and pitch when they are not the plain voice."""
    speed, pitch = float(voice.get("speed", 1)), float(voice.get("pitch", 0))
    return voice["id"] if (speed, pitch) == (1., 0.) else f"{voice['id']}@{speed:g}{pitch:+g}"


def beat_voice(project, beat) -> dict:
    """The voice that speaks a beat's line: a story beat's speaker's own voice (their character spec's voice, else the
    video's narrator voice), every other beat the video's narrator."""
    narrator = (project.get("narration") or {}).get("voice", DEFAULT_VOICE)
    if beat.get("kind") == "story" and beat.get("speaker"):
        from core import character_store
        entry = next((c for c in project.get("cast") or [] if c["character"] == beat["speaker"]), None)
        try:
            spec = character_store.cast_spec(entry) if entry else None
        except LookupError:
            spec = None
        voice = (spec or {}).get("voice")
        if voice:
            return {"id": voice["id"], "speed": voice.get("speed", 1.), "pitch": voice.get("pitch", 0.)}
    return {"id": narrator, "speed": float((project.get("narration") or {}).get("speed", 1.)), "pitch": 0.}


def lead_of(beat) -> float:
    return STORY_LEAD if beat.get("kind") == "story" else LEAD


def speech_key(voice, say):
    """The cache key of a spoken line: the voice, the text, and the account's Pronunciations entries for words in it
    (core/pronunciations.signature), so a pronunciation edit re-speaks only the lines it changes. A line with no
    listed word keeps the key it had before pronunciations counted."""
    from core import pronunciations
    line = " ".join(say.split())
    said = pronunciations.signature(line)
    from core import narrator_voices
    engine = "kairos" if narrator_voices.is_kairos(voice.split("@")[0]) else "kokoro"
    return hashlib.sha256(f"{engine}|{voice}|{line}{'|' + said if said else ''}".encode("utf-8")).hexdigest()[:16]


def _timing(b, narration, path, voice=None):
    """Derive the beat's seconds; keep `spoken` only while it still measures this line in this voice."""
    b.pop("seconds", None)
    if "say" not in b:
        b.pop("spoken", None)
        if b["kind"] == "story":
            b["seconds"] = math.ceil(b["hold"] * 30 - 1e-6) / 30
        elif b["kind"] == "shot":
            b["seconds"] = math.ceil(b["shot"]["seconds"] * 30 - 1e-6) / 30    # a film shot lasts its own seconds, on a frame
        elif b["kind"] == "screen":
            from core import video_screen
            b["seconds"] = video_screen.seconds(b["screen"])      # the part of the recording it shows, at its speed
        elif b["kind"] == "drawn":
            from core import video_drawn
            b["seconds"] = video_drawn.seconds(b["drawn"])
        return
    LEAD = lead_of(b)
    spoken = b.get("spoken")
    if spoken is not None:
        ok = (isinstance(spoken, dict) and set(spoken) - {"mouth", "words", "align"} == {"key", "seconds", "parts"} and isinstance(spoken["key"], str)
              and isinstance(spoken["parts"], list) and isinstance(spoken["seconds"], (int, float))
              and not isinstance(spoken["seconds"], bool) and math.isfinite(spoken["seconds"])
              and 0 < spoken["seconds"] <= 60 and 1 <= len(spoken["parts"]) <= 40)
        if ok:
            for part in spoken["parts"]:
                ok = ok and (isinstance(part, list) and len(part) == 3 and isinstance(part[2], str) and len(part[2]) <= SAY_LIMIT
                             and all(isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x) for x in part[:2])
                             and 0 <= part[0] < part[1] <= LEAD + spoken["seconds"] + 1e-6)
        if ok and "mouth" in spoken:
            ok = (isinstance(spoken["mouth"], str) and re.fullmatch(r"[XAEOMF]{1,2000}", spoken["mouth"]) is not None
                  and len(spoken["mouth"]) <= math.ceil((LEAD + spoken["seconds"]) * 30) + 2)
        if ok and "words" in spoken:
            # Word times (core/video_align.py): one [start, end] per word of the line, in order, inside the line.
            from core import video_align
            words = spoken["words"]
            ok = (isinstance(words, list) and len(words) == len(video_align.words_of(b["say"])) and all(
                isinstance(w, list) and len(w) == 2 and all(isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x) for x in w)
                and 0 <= w[0] <= w[1] <= LEAD + spoken["seconds"] + 1e-6 for w in words)
                and all(a[0] <= b2[0] + 1e-9 for a, b2 in zip(words, words[1:])))
        if ok and "align" in spoken:
            al = spoken["align"]
            ok = (isinstance(al, dict) and set(al) <= {"method", "confidence", "note"} and isinstance(al.get("method"), str)
                  and len(al["method"]) <= 40 and isinstance(al.get("confidence"), (int, float)) and not isinstance(al["confidence"], bool)
                  and 0 <= al["confidence"] <= 1 and (not isinstance(al.get("note"), str) or len(al["note"]) <= 200)
                  and ("note" not in al or isinstance(al["note"], str)))
        if not ok:
            _error(path + ".spoken", "leave spoken to the narration step (video_narrate); it is measured, not written.")
        if spoken["key"] != speech_key(voice_key(voice) if voice else narration["voice"], b["say"]):
            b.pop("spoken")       # the line or the voice changed: the next narration pass measures it again
    # Before it is spoken, a narrated line's length is estimated at the narrator's speed (a pack's narrator may speak
    # faster); a story line keeps the estimate it always had.
    pace = 1. if b["kind"] == "story" else float((voice or {}).get("speed", 1) or 1)
    speech = b["spoken"]["seconds"] if "spoken" in b else estimate(b["say"]) / pace
    if b["kind"] == "story":
        b["seconds"] = math.ceil((LEAD + speech + b["gap"]) * 30 - 1e-6) / 30
        return
    b["seconds"] = math.ceil((LEAD + speech + TAIL) * 30 - 1e-6) / 30
    if b["kind"] == "drawn":            # as long as it was made to be, and never shorter than its line
        from core import video_drawn
        b["seconds"] = max(b["seconds"], video_drawn.seconds(b["drawn"]))


def estimate(say):
    """Seconds of speech before it is measured (about 2.6 words a second); replaced by the measured length."""
    return round(len(say.split()) / 2.6 + .2 * max(0, len(clauses(say)) - 1), 3)


def narrated(project) -> bool:
    return any("say" in b for b in project["beats"])


def beat_seconds(beat, bpm) -> float:
    return beat["seconds"] if "seconds" in beat else beat["bars"] * 240 / bpm


def duration(project) -> float:
    return sum(beat_seconds(b, project.get("bpm", 120)) for b in project["beats"])


def fps(project) -> int:
    return project.get("fps", 30)


def frame_count(project) -> int:
    """Frames in the whole video: frame f shows time f / fps."""
    return math.ceil(duration(project) * fps(project) - 1e-7)


def get(video_id) -> dict:
    data = read_json(str(_folder(video_id) / "project.json"), None)
    if not isinstance(data, dict):
        raise LookupError("No such video.")
    return data


def require_user_access(video_id, user, is_admin=False):
    data = get(video_id)
    if not visible_to(data, user, is_admin):
        raise LookupError("No such video.")
    return data


def require_chat_access(video_id, key):
    data = get(video_id)
    if not key or key not in data.get("chat_ids", []):
        raise AccessError("This chat cannot change that video. Use the chat that created it or link it to this chat.")
    return data


def list_for_user(user, is_admin=False):
    return [p for p in _list() if visible_to(p, user, is_admin)]


def _list():
    out = []
    for path in Path(videos_dir()).glob("????????????/project.json"):
        try:
            out.append(get(path.parent.name))
        except LookupError:
            continue
    return sorted(out, key=lambda p: p["updated"], reverse=True)


def videos_for_chat(key):
    return [p for p in _list() if key and key in p.get("chat_ids", [])]


def create(title, *, look, beats, owner, chat_key_=None, **options):
    from core import content_lock
    with content_lock.held():          # its cast and style are checked and written where a delete sees them
        return _create(title, look, beats, owner, chat_key_, options)


def _create(title, look, beats, owner, chat_key_, options):
    from core.style_packs import SCENE_PRESETS

    video_id = secrets.token_hex(6)
    cast = options.get("cast")
    preset = options.get("style_preset")
    if isinstance(preset, str) and preset in SCENE_PRESETS:
        from core.video_illustrated import episode_cast
        beats, cast = episode_cast(video_id, title, beats, cast, preset=preset)
        options["cast"] = cast
    if isinstance(cast, list) and any(isinstance(entry, dict) and "design" in entry for entry in cast):
        beats, options["cast"] = _new_cast(beats, cast)
    p = validate({"id": video_id, "title": title, "look": look, "beats": beats, **options})
    p.update(owner=owner, chat_ids=[chat_key_] if chat_key_ else [], visible_to=[], version=1,
             created=time.time(), updated=time.time())
    folder = _folder(p["id"])
    for name in ("assets", "renders", "history"):
        (folder / name).mkdir(parents=True, exist_ok=True)
    write_json_atomic(str(folder / "project.json"), p)
    write_json_atomic(str(folder / "history" / "1.json"), p)
    return p


def _new_cast(beats, cast):
    """Give each episode role an id and a validated design that lives in the video history."""
    from core import character_store

    if len(cast) > MAX_CAST:
        _error("cast", f"give at most {MAX_CAST} characters.")
    local = {}
    cast = copy.deepcopy(cast)
    for i, entry in enumerate(cast):
        if not isinstance(entry, dict) or "design" not in entry:
            continue
        alias, design = entry.get("character"), entry["design"]
        where = f"cast[{i}]"
        if (set(entry) != {"character", "design"} or not isinstance(alias, str)
                or not re.fullmatch(r"[a-z][a-z0-9_-]{0,39}", alias) or re.fullmatch(r"[a-f0-9]{12}", alias)
                or alias in local):
            _error(where, "give a unique role key such as messenger, and its design.")
        if not isinstance(design, dict) or not design.get("name"):
            _error(where + ".design", "give a character design with an original name.")
        # A design is a role figure unless it names another form; flat people are retired (a request for one is made as
        # its role figure, character_store.starter_for).
        form, family = design.pop("form", "role"), design.pop("family", "round")
        if form not in character_store.FORMS or family not in character_store.FAMILIES:
            _error(where + ".design", "choose a supported form and family.")
        try:
            spec = character_store.starter_for(form, family, **design)
        except ValueError as error:
            _error(where + ".design", str(error))
        local[alias] = secrets.token_hex(6)
        entry.update(character=local[alias], version=1, design=spec)

    beats = copy.deepcopy(beats)
    for beat in beats if isinstance(beats, list) else []:
        if not isinstance(beat, dict):
            continue
        kind = beat.get("kind")
        if kind not in ("scene", "stage", "voxel", "story", "world"):
            continue
        speaker = beat.get("speaker")
        if kind == "story" and isinstance(speaker, str) and speaker in local:
            beat["speaker"] = local[speaker]
        scene = beat.get(kind)
        members = scene.get("cast") if isinstance(scene, dict) else None
        for member in members if isinstance(members, list) else []:
            alias = member.get("character") if isinstance(member, dict) else None
            if isinstance(alias, str) and alias in local:
                member["character"] = local[alias]
    return beats, cast


class VersionConflict(ValueError):
    """A save made from a version that is no longer the latest (2.4.0, Studio A). Still a ValueError, so a caller that
    treated it as one still does; a route can tell it apart and answer 409 with the version the video is now."""

    def __init__(self, current, expected):
        self.current, self.expected = current, expected
        super().__init__(f"The video changed since it was read (version {current}, not {expected}). Try again.")


def save(video_id, project, expected_version=None):
    """Save a new revision. The video's own lock, then the account's content lock (core/content_lock.py), so its cast
    and style are checked and written where a delete sees them. expected_version: refuse when the video changed since."""
    from core import content_lock
    with _lock("video:" + video_id), content_lock.held():
        old = get(video_id)
        if expected_version is not None and old["version"] != expected_version:
            raise VersionConflict(old["version"], expected_version)
        p = validate(project)
        if p["id"] != video_id:
            _error("id", "a saved video's id cannot change.")
        p.update({k: old[k] for k in META})
        p.update(version=old["version"] + 1, updated=time.time())
        folder = _folder(video_id)
        write_json_atomic(str(folder / "history" / f"{p['version']}.json"), p)
        write_json_atomic(str(folder / "project.json"), p)
        pinned = _pinned_versions(video_id)
        for path in sorted((folder / "history").glob("*.json"), key=lambda x: int(x.stem))[:-30]:
            if int(path.stem) not in pinned:      # a revision a queued or running render plays is kept until it ends
                path.unlink()
        return p


def _pinned_versions(video_id) -> set:
    """The revisions of this video kept out of the 30-version trim: the ones a queued or running render plays (its
    player reads them from history), and the ones kept for good (keep())."""
    out = {int(v) for v in kept(video_id)}
    try:
        from core import video_render
        return out | {int(j["version"]) for j in video_render.live_jobs() if j.get("video_id") == video_id}
    except Exception:
        return out


def kept(video_id) -> dict:
    """{version: why} for the revisions kept for good (beside history, not in it)."""
    data = read_json(str(_folder(video_id) / "kept.json"), {})
    return {int(k): str(v) for k, v in data.items() if str(k).isdigit()} if isinstance(data, dict) else {}


def keep(video_id, version, why):
    """Keep one revision in History for good, outside the 30-version trim. The look-and-fix loop keeps the person's own
    version it starts from, so its passes can never push that version out."""
    with _lock("video:" + video_id):
        get(video_id)
        if not (_folder(video_id) / "history" / f"{int(version)}.json").is_file():
            raise LookupError("That video version is no longer in history.")
        data = {str(k): v for k, v in kept(video_id).items()}
        data.setdefault(str(int(version)), why)
        write_json_atomic(str(_folder(video_id) / "kept.json"), data)


def held(video_id, asks) -> bool:
    """Is or was it so in this film: `asks` of what is stored, then of its older versions, newest first. What a film has held may stay
    and come back when the feature that made it is off, so that the person can always edit, hear, undo and restore their film."""
    try:
        return asks(get(video_id)) or any(asks(p) for p in history(video_id))
    except (LookupError, ValueError):
        return False


def history(video_id):
    get(video_id)
    return [read_json(str(p), {}) for p in sorted((_folder(video_id) / "history").glob("*.json"),
                                                key=lambda p: int(p.stem), reverse=True)]


def revision(video_id, version):
    """One saved revision as it was, or None when it is no longer in history (the newest 30 are kept)."""
    if isinstance(version, bool) or not isinstance(version, int) or version < 1:
        return None
    return read_json(str(_folder(video_id) / "history" / f"{version}.json"), None)


def restore(video_id, version):
    with _lock("video:" + video_id):
        get(video_id)
        if isinstance(version, bool) or not isinstance(version, int) or version < 1:
            raise ValueError("version: choose a version from history.")
        p = read_json(str(_folder(video_id) / "history" / f"{version}.json"), None)
        if p is None:
            raise LookupError("That video version is no longer in history.")
        return save(video_id, p)


def link_chat(video_id, key):
    with _lock("video:" + video_id):
        p = get(video_id)
        p["chat_ids"] = list(dict.fromkeys(p["chat_ids"] + [key]))[-20:]
        write_json_atomic(str(_folder(video_id) / "project.json"), p)
        return p


def mark_rendered(video_id, version, file):
    """Record that a finished render file shows this revision (core/content_trash.py judges the latest revision by it)."""
    with _lock("video:" + video_id):
        path = _folder(video_id) / "renders" / "rendered.json"
        data = read_json(str(path), None)
        data = data if isinstance(data, dict) and isinstance(data.get("versions"), dict) else {"versions": {}}
        files = [f for f in data["versions"].get(str(int(version)), []) if isinstance(f, str)]
        data["versions"][str(int(version))] = list(dict.fromkeys(files + [str(file)]))[-20:]
        data["versions"] = dict(list(data["versions"].items())[-60:])
        write_json_atomic(str(path), data)


def mark_workprint(video_id, version, file):
    """The same record for a workprint, in a file of its own: only a master counts as a revision's finished render."""
    with _lock("video:" + video_id):
        renders = _folder(video_id) / "renders"
        made = {n: v for n, v in workprint_versions(renders).items() if n != str(file)}
        write_json_atomic(str(renders / "workprints.json"), dict(list({**made, str(file): int(version)}.items())[-60:]))


def workprint_versions(renders) -> dict:
    """{workprint name: the project version it shows}, from the record beside the files (mark_workprint)."""
    made = read_json(str(Path(renders) / "workprints.json"), None)
    return {n: v for n, v in made.items() if isinstance(v, int) and not isinstance(v, bool)} if isinstance(made, dict) else {}


def rendered_versions(renders) -> dict:
    """{MP4 name: the one project version it shows}, oldest first, from the record beside the files (mark_rendered). A
    name used again for another version is left out: nothing says for certain which one the file shows now."""
    data = read_json(str(Path(renders) / "rendered.json"), None)
    versions = data.get("versions") if isinstance(data, dict) else None
    out, twice = {}, set()
    for version, files in versions.items() if isinstance(versions, dict) else ():
        for name in files if isinstance(files, list) and str(version).isdigit() else ():
            if isinstance(name, str):
                twice |= {name} if name in out else set()
                out[name] = int(version)
    return {name: version for name, version in out.items() if name not in twice}


def delete(video_id):
    with _lock("video:" + video_id):
        get(video_id)
        folder = _folder(video_id).resolve()
        if folder.parent != Path(videos_dir()).resolve():
            raise ValueError("Video folder is outside the video store.")
        shutil.rmtree(folder)


def add_asset(video_id, raw=None, ext=None, *, design_id=None, asset=None, user=None, is_admin=False, key=None):
    """Copy only an authorized design's image; paths never select arbitrary files."""
    with _lock("video:" + video_id):
        get(video_id)
        if design_id is not None:
            if key:
                design_store.require_chat_access(design_id, key)
            else:
                design_store.require_user_access(design_id, user, is_admin)
            if not isinstance(asset, str) or not ASSET.fullmatch(asset):
                raise ValueError("asset: use the design's assets/<sha256>.<ext> path.")
            source = design_store.asset_path(design_id, asset[7:])
            raw, ext = source.read_bytes(), source.suffix[1:]
        ext = str(ext or "").lower().lstrip(".").replace("jpeg", "jpg")
        if ext not in ("png", "jpg", "gif", "webp") or not isinstance(raw, bytes) or not raw:
            raise ValueError("asset: upload a PNG, JPEG, GIF or WebP image.")
        if len(raw) > design_store.MAX_ASSET_BYTES:
            raise ValueError("asset: choose an image under 25 MB.")
        try:
            with Image.open(io.BytesIO(raw)) as im:
                if im.width * im.height > 40_000_000 or im.format not in ("PNG", "JPEG", "GIF", "WEBP"):
                    raise ValueError("asset: choose an image under 40 megapixels.")
                im.verify()
        except OSError:
            raise ValueError("asset: this image could not be read.") from None
        name = hashlib.sha256(raw).hexdigest() + "." + ext
        folder = _folder(video_id) / "assets"
        path = folder / name
        if not path.exists():
            if sum(p.stat().st_size for p in folder.iterdir()) + len(raw) > 100 * 1024 * 1024:
                raise ValueError("asset: this video's images would exceed 100 MB.")
            temp = folder / (name + ".tmp")
            temp.write_bytes(raw)
            os.replace(temp, path)
        return "assets/" + name


def _audio_lookup(video_id):
    """Seconds of each sound this video holds, for the clip checks; every name is unknown before the video exists."""
    def seconds(name):
        try:
            info = audio_info(video_id).get(name)
            asset_path(video_id, name[len("assets/"):])
        except LookupError:
            return None
        return info["seconds"] if info else None
    return seconds


def audio_info(video_id) -> dict:
    """{asset: {seconds, title, rate, peaks}} for the sounds uploaded to this video (peaks: 0 to 255, `rate` a second)."""
    stored = read_json(str(_folder(video_id) / "assets" / "audio.json"), {})
    return stored if isinstance(stored, dict) else {}


def add_audio(video_id, raw, ext, title=""):
    """Decode a person's own sound file with FFmpeg (the demuxer forced from the file type, local files only) into a
    48 kHz stereo WAV of at most three minutes, store it by its hash and measure it. Nothing is fetched."""
    import subprocess
    import tempfile
    import wave
    import numpy as np
    from core import ffmpeg_tools, video_tracks
    ext = str(ext or "").lower().lstrip(".")
    if ext not in AUDIO_TYPES or not isinstance(raw, bytes) or not raw:
        raise ValueError("audio: upload a WAV, MP3, OGG, M4A, AAC or FLAC sound file.")
    if len(raw) > AUDIO_UPLOAD_LIMIT:
        raise ValueError("audio: choose a sound file under 50 MB.")
    exe = ffmpeg_tools.find()
    if not exe:
        raise RuntimeError(ffmpeg_tools.MISSING)
    with _lock("video:" + video_id):
        get(video_id)
        folder = _folder(video_id) / "assets"
        folder.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=str(folder.parent)) as temp:
            source, out = Path(temp, "in." + ext), Path(temp, "out.wav")
            source.write_bytes(raw)
            result = subprocess.run([exe, "-nostdin", "-v", "error", "-protocol_whitelist", "file", "-f", AUDIO_TYPES[ext], "-i", str(source),
                                     "-map", "0:a:0", "-vn", "-ac", "2", "-ar", "48000", "-c:a", "pcm_s16le",
                                     "-t", str(video_tracks.SOUND_MAX_SECONDS), "-f", "wav", str(out)],
                                    capture_output=True, timeout=120, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            if result.returncode or not out.is_file():
                raise ValueError("audio: this sound file could not be read.")
            data = out.read_bytes()
            with wave.open(str(out), "rb") as w:
                frames, rate = w.getnframes(), w.getframerate()
                samples = np.frombuffer(w.readframes(frames), dtype="<i2").reshape(-1, 2)
        if frames < rate // 30:
            raise ValueError("audio: this sound is shorter than one frame.")
        name = hashlib.sha256(data).hexdigest() + ".wav"
        path = folder / name
        if not path.exists():
            if sum(p.stat().st_size for p in folder.iterdir() if p.is_file()) + len(data) > 100 * 1024 * 1024:
                raise ValueError("audio: this video's images and sounds would exceed 100 MB.")
            temp_path = folder / (name + ".tmp")
            temp_path.write_bytes(data)
            os.replace(temp_path, path)
        per, step = 40, rate // 40
        level = np.abs(samples.astype(np.int32)).max(axis=1)
        count = len(level) // step
        peaks = (level[:count * step].reshape(count, step).max(axis=1) * 255 // 32768).astype(np.uint8) if count else np.zeros(0, np.uint8)
        import base64
        info = audio_info(video_id)
        clean = " ".join(str(title or "").replace("<", " ").replace(">", " ").split())[:80] or "Sound"
        info["assets/" + name] = {"seconds": round(frames / rate, 4), "title": clean, "rate": per,
                                  "peaks": base64.b64encode(peaks.tobytes()).decode("ascii")}
        write_json_atomic(str(folder / "audio.json"), dict(list(info.items())[-200:]))
        return "assets/" + name


def credits(video_id):
    """Licensed photo attributions for this video's own assets."""
    stored = read_json(str(_folder(video_id) / "credits.json"), {})
    return dict(list(stored.items())[-200:]) if isinstance(stored, dict) else {}


def add_credit(video_id, asset, credit):
    """Keep the fields needed for attribution, for an asset this video holds."""
    if not isinstance(asset, str) or not ASSET.fullmatch(asset):
        raise ValueError("A credit belongs to an asset in this video.")
    asset_path(video_id, asset[len("assets/"):])
    if not isinstance(credit, dict):
        raise ValueError("Give the photo's credit details.")
    with _lock("video:" + video_id):
        stored = credits(video_id)
        stored[asset] = {key: str(credit.get(key) or "")[:4000] for key in (
            "title", "creator", "license", "license_version", "license_url", "landing", "attribution")}
        write_json_atomic(str(_folder(video_id) / "credits.json"), dict(list(stored.items())[-200:]))


def samples(video_id) -> list:
    """The video's pictures that show Kairos with made-up data (a still of a recording of the demo, core/video_screen_takes.py)."""
    stored = read_json(str(_folder(video_id) / "samples.json"), [])
    return [a for a in stored if isinstance(a, str) and ASSET.fullmatch(a)] if isinstance(stored, list) else []


def add_sample(video_id, asset):
    with _lock("video:" + video_id):
        write_json_atomic(str(_folder(video_id) / "samples.json"), list(dict.fromkeys([*samples(video_id), asset])))


def _name_samples(p):
    """`samples`: what of this film shows made-up data, for the player's small label. Always worked out here, from the video's own
    record, so that no edit takes it off: its pictures by asset, a drawn shot that shows one by the names of its own pictures."""
    p.pop("samples", None)
    mine = set(samples(p["id"]))
    if not mine:
        return
    from core import video_drawn
    shown = {b.get("image") for b in p["beats"]} | {c.get("image") for t in p.get("tracks") or [] for c in t["clips"]}
    shown &= mine
    for b in p["beats"]:
        if b["kind"] == "drawn" and b["drawn"].get("page") and any(a in video_drawn.read(p["id"], b["drawn"]["page"]) for a in mine):
            shown |= set(b["drawn"]["made"].values())
    if shown:
        p["samples"] = sorted(shown)


def asset_path(video_id, name):
    if not isinstance(name, str) or not (ASSET.fullmatch("assets/" + name) or AUDIO_ASSET.fullmatch("assets/" + name)):
        raise LookupError("No such video asset.")
    path = _folder(video_id) / "assets" / name
    if not path.is_file():
        raise LookupError("No such video asset.")
    return path
