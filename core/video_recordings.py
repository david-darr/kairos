"""Screen recordings that belong to one Studio video (videos/<id>/recordings/rec-…/).

The recorder inside Kairos is the only writer: it hands over pictures one by one, and nothing here takes a path, a file or a
link, so a model's own file can never become a recording (video_add_clip stays the only way in for a file, and stays limited
to what the person attached). A recording is `pictures/NNNNNN.jpg` (only those that differ from the one before) and
`recording.json`: for each frame the number of its picture and where the pointer was, the events, and the parts the steps
named. The pointer is not in the pictures; the film draws it (static/motion/screen.js). Typed words are never stored in the
events, only that a key was pressed.

`with begin(...) as new:` writes into a folder of its own that is moved into place by `finish`; without it, nothing stays.
"""
from __future__ import annotations

import hashlib
import io
import json
import math
import os
import re
import secrets
import shutil
import time
from pathlib import Path

from core.atomic_io import read_json, write_json_atomic

ID = re.compile(r"rec-[a-f0-9]{12}")
MAX_SECONDS, MAX_RECORDINGS, MAX_EVENTS, MAX_MARKS = 60, 12, 2000, 40
LOOK_EVERY = 100                    # pictures between two looks at the room that is left
LEFT_OVER = 86400                   # a started recording this old was cut off by a crash
KINDS = ("down", "up", "key", "scroll", "page")


def _folder(video_id) -> Path:
    from core import video_store
    return video_store._folder(video_id) / "recordings"


def _allowed(video_id, key, user, is_admin):
    """The video, for the chat (`key`) or the person (`user`) it belongs to; both come from the session, never from a model."""
    from core import video_store
    if key:
        return video_store.require_chat_access(video_id, key)
    if user:
        return video_store.require_user_access(video_id, user, is_admin)
    raise ValueError("recording: it must be known whose video this is.")


def used(video_id) -> int:
    """Bytes of this video's recordings, one being made included. They share video_smooth.ROOM with the sharper video files, never the video files' own 1 GB."""
    try:
        return sum(p.stat().st_size for p in _folder(video_id).glob("*rec-*/pictures/*.jpg"))
    except OSError:
        return 0


def _room(video_id, folder) -> int:
    """How much more may be written now: within the video's room, and leaving video_smooth.FREE on the disk."""
    from core import video_media, video_smooth
    free = shutil.disk_usage(folder).free - video_smooth.FREE
    if free <= 0:
        raise ValueError("recording: the disk is almost full; make some room first.")
    return min(video_smooth.ROOM - video_media.used(video_id), free)


def _plain(value, most=80) -> str:
    text = "".join(c if c.isprintable() else " " for c in str(value or ""))
    return " ".join(text.replace("<", " ").replace(">", " ").split())[:most]


def _finite(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _box(value, view, what):
    if not isinstance(value, (list, tuple)) or len(value) != 4 or not all(map(_finite, value)) or value[2] <= 0 or value[3] <= 0:
        raise ValueError(f"{what}: give its place as [x, y, width, height].")
    return [round(float(v), 1) for v in value]


def begin(video_id, *, key=None, user=None, is_admin=False, title, source, view, fps, made_by=None, name=None) -> "Recording":
    """`name`: the pictures of a drawn shot have theirs already (core/video_drawn.py); they do not count as a recording."""
    _allowed(video_id, key, user, is_admin)
    folder = _folder(video_id)
    if name is None and len(_listed(video_id)) >= MAX_RECORDINGS:
        raise ValueError(f"recording: a video holds at most {MAX_RECORDINGS} recordings; delete one you no longer use first.")
    if fps not in (30, 60) or not all(_finite(view.get(k)) and 64 <= view[k] <= 4000 for k in ("width", "height")):
        raise ValueError("recording: its size or frame rate is not one the recorder makes.")
    folder.mkdir(parents=True, exist_ok=True)
    for left in folder.glob(".new-*"):
        try:
            if time.time() - left.stat().st_mtime > LEFT_OVER:
                shutil.rmtree(left, ignore_errors=True)
        except OSError:
            pass
    if name:        # what Kairos left of these pictures when it was ended while it drew them; one drawing at a time has this name
        shutil.rmtree(folder / (".new-" + name), ignore_errors=True)
    return Recording(video_id, folder, title, source, view, fps, made_by, _room(video_id, folder), name)


class Recording:
    def __init__(self, video_id, folder, title, source, view, fps, made_by, room, name=None):
        self.video_id, self.id, self.fps, self.room = video_id, name or "rec-" + secrets.token_hex(6), fps, room
        self.home, self.temp = folder, folder / (".new-" + self.id)
        self.view = {k: view[k] for k in ("width", "height")}
        self.head = {"id": self.id, "title": _plain(title) or "Recording", "created": time.time(), "made_by": made_by,
                     "source": {k: source[k] for k in ("kind", "id", "name", "version") if source.get(k) is not None}}
        self.index, self.pointer, self.digests, self.size, self.bytes = [], [], [], None, 0      # `room`: what is left of it
        (self.temp / "pictures").mkdir(parents=True)

    def __enter__(self):
        return self

    def __exit__(self, *_):
        shutil.rmtree(self.temp, ignore_errors=True)      # gone already when it was finished

    def frame(self, jpeg, pointer):
        """The next frame's picture and where the pointer was, in the page's own units."""
        from PIL import Image
        if len(self.index) >= MAX_SECONDS * self.fps:
            raise ValueError(f"recording: it is longer than {MAX_SECONDS} seconds; record a shorter part.")
        if not isinstance(pointer, (list, tuple)) or len(pointer) != 2 or not all(map(_finite, pointer)):
            raise ValueError("recording: a frame needs its pointer as x and y.")
        if not isinstance(jpeg, bytes) or not jpeg.startswith(b"\xff\xd8"):
            raise ValueError("recording: a frame needs its picture.")
        digest = hashlib.sha256(jpeg).hexdigest()
        if not self.digests or digest != self.digests[-1]:
            try:
                with Image.open(io.BytesIO(jpeg)) as opened:
                    size = list(opened.size)
            except OSError as error:
                raise ValueError("recording: a frame's picture could not be read.") from error
            if self.size and size != self.size:
                raise ValueError("recording: every picture must have the same size.")
            if self.digests and len(self.digests) % LOOK_EVERY == 0:       # another recording or program may have written too
                self.room = _room(self.video_id, self.home)
            if len(jpeg) > self.room:
                raise ValueError("recording: this video's video files and recordings would take more than 4 GB; record a shorter part or delete one.")
            (self.temp / "pictures" / f"{len(self.digests):06d}.jpg").write_bytes(jpeg)
            self.size, self.bytes, self.room = size, self.bytes + len(jpeg), self.room - len(jpeg)
            self.digests.append(digest)
        self.index.append(len(self.digests) - 1)
        self.pointer.append([round(min(max(p, 0), edge), 1) for p, edge in zip(pointer, (self.view["width"], self.view["height"]))])

    def finish(self, *, events=(), marks=(), hidden=0, notes=()) -> dict:
        from core import video_store
        if not self.index:
            raise ValueError("recording: nothing was recorded.")
        seconds = round(len(self.index) / self.fps, 4)
        body = {**self.head, "size": self.size, "view": self.view, "fps": self.fps, "seconds": seconds, "frames": len(self.index),
                "pictures": len(self.digests), "bytes": self.bytes, "index": self.index, "pointer": self.pointer,
                "events": self._events(events, seconds), "marks": self._marks(marks, seconds), "hidden": int(hidden), **({"notes": list(notes)} if notes else {}),
                "hash": hashlib.sha256(json.dumps([self.fps, self.index, self.digests, self.pointer]).encode()).hexdigest()}
        write_json_atomic(str(self.temp / "recording.json"), body)
        with video_store._lock("video:" + self.video_id):
            video_store.get(self.video_id)      # not deleted meanwhile
            os.replace(self.temp, self.home / self.id)
        return _short(body)

    def _events(self, events, seconds):
        if not isinstance(events, (list, tuple)) or len(events) > MAX_EVENTS:
            raise ValueError(f"events: give a list of at most {MAX_EVENTS}.")
        out = []
        for e in events:
            if not isinstance(e, dict) or e.get("kind") not in KINDS or not _finite(e.get("t")) or not 0 <= e["t"] <= seconds + 1:
                raise ValueError("event: it needs a known kind and its time.")
            row = {"t": round(e["t"], 4), "kind": e["kind"]}
            row.update({k: round(float(e[k]), 1) for k in ("x", "y") if _finite(e.get(k))})
            if isinstance(e.get("target"), dict):       # its name, role and place, never what stands in it
                target = {k: _plain(e["target"][k]) for k in ("name", "role") if e["target"].get(k)}
                if e["target"].get("box") is not None:
                    target["box"] = _box(e["target"]["box"], self.view, "event")
                row["target"] = target
            out.append(row)
        return sorted(out, key=lambda r: r["t"])

    def _marks(self, marks, seconds):
        out = []
        for m in list(marks)[:MAX_MARKS]:
            if not isinstance(m, dict) or not _plain(m.get("name")) or not _finite(m.get("t")) or not 0 <= m["t"] <= seconds + 1:
                raise ValueError("mark: it needs a name and its time.")
            out.append({"name": _plain(m["name"]), "t": round(m["t"], 4), **({"box": _box(m["box"], self.view, "mark")} if m.get("box") is not None else {})})
        return out


def _short(body) -> dict:
    return {k: v for k, v in body.items() if k not in ("index", "pointer", "events")}


def get(video_id, rec_id, *, key=None, user=None, is_admin=False) -> dict:
    """One recording whole, for the chat or the person the video belongs to. So are the reads below; the film's own render, which
    has checked the video already, uses _get."""
    _allowed(video_id, key, user, is_admin)
    return _get(video_id, rec_id)


def _get(video_id, rec_id) -> dict:
    data = read_json(str(_folder(video_id) / rec_id / "recording.json"), None) if ID.fullmatch(str(rec_id or "")) else None
    if not isinstance(data, dict):
        raise LookupError("No such recording in this video.")
    return data


def listed(video_id, *, key=None, user=None, is_admin=False) -> list[dict]:
    """This video's recordings, the newest first, without what each frame shows."""
    _allowed(video_id, key, user, is_admin)
    return _listed(video_id)


def _listed(video_id, drawn=False) -> list[dict]:
    """The recordings, or with `drawn` the pictures of drawn shots."""
    folder = _folder(video_id)
    names = [d.name for d in folder.iterdir() if ID.fullmatch(d.name)] if folder.is_dir() else []
    out = []
    for name in names:
        try:
            out.append(_short(_get(video_id, name)))
        except LookupError:
            continue
    out = [r for r in out if ((r.get("source") or {}).get("kind") == "drawn") == drawn]
    return sorted(out, key=lambda r: r.get("created") or 0, reverse=True)


def picture_path(video_id, rec_id, number, *, key=None, user=None, is_admin=False) -> Path:
    _allowed(video_id, key, user, is_admin)
    return stored_picture(video_id, rec_id, number)


def stored_picture(video_id, rec_id, number) -> Path:
    """For the player, which reads as the account whose video it is (routes/video_routes.py)."""
    if not ID.fullmatch(str(rec_id or "")) or not re.fullmatch(r"\d{1,6}", str(number)):
        raise LookupError("No such picture.")
    path = _folder(video_id) / rec_id / "pictures" / f"{int(number):06d}.jpg"
    if not path.is_file():
        raise LookupError("No such picture.")
    return path


def delete(video_id, rec_id, *, key=None, user=None, is_admin=False):
    from core import video_screen, video_store
    _allowed(video_id, key, user, is_admin)
    with video_store._lock("video:" + video_id):
        _get(video_id, rec_id)
        using = [b["id"] for b in video_store.get(video_id)["beats"] if rec_id in video_screen.shown_in({"beats": [b]})]
        if using:
            raise ValueError(f"recording: {', '.join(using)} still shows it; change that part of the video first.")
        shutil.rmtree(_folder(video_id) / rec_id)
