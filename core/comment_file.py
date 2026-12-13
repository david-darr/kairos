"""One comments.json beside the thing it is about: shared by designs (core/design_store.py) and makes
(core/make_comments.py), so the two keep their comments the same way (Library phase 4, 2026-12-11).

Each store keeps its own rules (what a comment pins to, its fields, its statuses) and its own lock: it calls these
while holding that lock. This module only reads the list, writes it atomically, and finds or drops one comment.
Comment text is plain text: stored as given, never parsed, and capped by `clean_text`.
"""
from __future__ import annotations

from pathlib import Path
from typing import Optional

from core.atomic_io import read_json, write_json_atomic

NAME = "comments.json"


def read(folder: Path) -> list[dict]:
    data = read_json(str(Path(folder) / NAME), [])
    return data if isinstance(data, list) else []


def save(folder: Path, items: list[dict], keep: Optional[int] = None) -> None:
    write_json_atomic(str(Path(folder) / NAME), items[-keep:] if keep else items)


def find(items: list[dict], comment_id, missing: str = "No such comment.") -> dict:
    found = next((c for c in items if isinstance(comment_id, str) and c.get("id") == comment_id), None)
    if found is None:
        raise LookupError(missing)
    return found


def without(items: list[dict], comment_id) -> list[dict]:
    return [c for c in items if c.get("id") != comment_id]


def clean_text(text, limit: int, *, empty: str = "Write something first.", long: Optional[str] = None) -> str:
    """The comment's words as plain text: trimmed, line endings folded, NULs dropped, 1 to `limit` characters."""
    if not isinstance(text, str):
        raise ValueError("A comment is text.")
    text = text.replace("\r\n", "\n").replace("\x00", "").strip()
    if not text:
        raise ValueError(empty)
    if len(text) > limit:
        raise ValueError(long or f"A comment is at most {limit} characters.")
    return text
