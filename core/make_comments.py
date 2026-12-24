"""Comments on a make (Library Redesign build spec section 3, item 6; phase 4, 2026-12-11).

A make's comments live beside its versions, in comments.json in the make's folder (core/chat_makes.py), so they move
with it to the trash and back. Each one belongs to the version it was written on and may carry a pin: the element it
points at and where on it.

core/artifact_comments.py is not a store: it checks the references one chat message carries and reads short excerpts
for the model, then keeps nothing, and it knows only a chat's files. What it does own is the grammar of a place in an
artifact, and a pin reuses it: `html:path=` for an app's element, `md:lines=` for a document's block, `text:line=` for
a line of code; a diagram's element is `svg:path=`, the same shape as html:path with SVG's names.

Everything a comment holds is the person's own text or one of those checked places; nothing in it is markup.
"""
from __future__ import annotations

import re
import secrets
import time
from typing import Optional

from core import artifact_comments, chat_makes, comment_file

MAX_COMMENTS = 500
MAX_TEXT = 2000
COMMENT_ID = re.compile(r"[a-f0-9]{10}")
_STEP = r"[A-Za-z][A-Za-z0-9-]{0,40}(?::nth-of-type\([1-9][0-9]{0,4}\))?"
SVG_PATH = re.compile(rf"svg:path=({_STEP}(?:>{_STEP}){{0,40}})")
# The places a pin may name: an app's element, a document's lines, a line of code (artifact_comments.PATTERNS), or a
# diagram's element.
_PLACES = [re.compile(p) for p in artifact_comments.PATTERNS if p.startswith(("html:", "text:", "(?:text|md):"))] + [SVG_PATH]
_KIND_PLACES = {"app": ("html:",), "document": ("md:",), "code": ("text:",), "diagram": ("svg:",)}


def valid_place(kind: str, place) -> bool:
    """Is `place` a well-formed element path or line range for a make of this kind?"""
    if not isinstance(place, str) or not 1 <= len(place) <= 600:
        return False
    if not place.startswith(_KIND_PLACES.get(kind, ())):
        return False
    return any(p.fullmatch(place) for p in _PLACES)


# The file is core/comment_file.py's, shared with a design's comments; it lives in the make's folder, so the trash
# moves it with the make and a restore brings it back (core/content_trash.py moves the whole folder).
def _read(make_id: str) -> list[dict]:
    return comment_file.read(chat_makes._folder(make_id))


def _save(make_id: str, comments: list[dict]) -> None:
    comment_file.save(chat_makes._folder(make_id), comments)


def _clean_text(text) -> str:
    return comment_file.clean_text(text, MAX_TEXT)


def _clean_pin(kind: str, pin) -> Optional[dict]:
    if pin is None:
        return None
    if not isinstance(pin, dict) or not valid_place(kind, pin.get("path")):
        raise ValueError("That place in the make is not valid.")
    try:
        x = max(0.0, min(1.0, float(pin.get("x", 0.5))))
        y = max(0.0, min(1.0, float(pin.get("y", 0.5))))
    except (TypeError, ValueError):
        raise ValueError("That place in the make is not valid.") from None
    name = pin.get("name")
    name = re.sub(r"\s+", " ", name).strip()[:80] if isinstance(name, str) else ""
    return {"path": pin["path"], "x": round(x, 4), "y": round(y, 4), "name": name}


def list_comments(make_id: str) -> list[dict]:
    chat_makes.get(make_id)
    return _read(make_id)


def add(make_id: str, *, version, text, pin=None, by: str) -> dict:
    with chat_makes._lock(make_id):
        data = chat_makes.get(make_id)
        if isinstance(version, bool) or not isinstance(version, int) or not any(v["n"] == version for v in data["versions"]):
            raise LookupError(f"Version {version} of this make is not kept.")
        comments = _read(make_id)
        if len(comments) >= MAX_COMMENTS:
            raise ValueError("This make has as many comments as it can hold. Resolve or delete some first.")
        comment = {"id": secrets.token_hex(5), "version": version, "text": _clean_text(text), "pin": _clean_pin(data["type"], pin),
                   "by": str(by)[:60], "at": time.time(), "resolved": False}
        comments.append(comment)
        _save(make_id, comments)
    return comment


def _find(comments: list[dict], comment_id: str) -> dict:
    if not isinstance(comment_id, str) or not COMMENT_ID.fullmatch(comment_id):
        raise LookupError("No such comment.")
    return comment_file.find(comments, comment_id)


def set_resolved(make_id: str, comment_id: str, resolved: bool) -> dict:
    with chat_makes._lock(make_id):
        chat_makes.get(make_id)
        comments = _read(make_id)
        comment = _find(comments, comment_id)
        comment["resolved"] = bool(resolved)
        _save(make_id, comments)
    return comment


def delete(make_id: str, comment_id: str) -> None:
    with chat_makes._lock(make_id):
        chat_makes.get(make_id)
        comments = _read(make_id)
        comment = _find(comments, comment_id)
        comments.remove(comment)
        _save(make_id, comments)
