"""One lock per account for references to characters and style packs (Delete Characters and Styles, security review
2026-11-16).

Deleting a character or style (core/content_trash.py) checks every place that uses it and moves it to the trash while
holding this lock. Every path that adds a reference to a style or character, or picks a character or style name, takes
the same lock around its check and its write: a channel's default style and a new post or port
(services/content_studio/store.py), a video's save (core/video_store.py), a style's cast (core/style_pack_store.py) and a
character's name (core/character_store.py). So a new reference is either seen by the delete's guard or made after the
item is gone, when its own check refuses it, and two restores or creates never pick the same name.

Lock order, always: a video's own lock, then this lock, then a character's or style's own lock, then the Content Studio
record's lock. Never take this lock and then a video's lock.
"""
from __future__ import annotations

import threading

from core import accounts

_guard = threading.Lock()
_locks: dict[str, threading.RLock] = {}


def held() -> threading.RLock:
    """This account's content lock (re-entrant)."""
    key = accounts.effective_account()
    with _guard:
        return _locks.setdefault(key, threading.RLock())
