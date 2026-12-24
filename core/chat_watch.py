"""Which chats a person has open right now (nested chats review N5, 2026-12-02).

A window showing a chat that is part of a family says so every WATCH_PING seconds (POST /api/chat/live/watch, from
static/js/chatSessionRail.js). A turn nobody started by hand (a nested chat's turn, a report waking its parent) then
asks in that open chat, like any watched turn, and falls back to the owner's Inbox while nobody has it open
(core/permissions.py). In memory only: a restart forgets every window, and windows say so again within a ping.
"""
import time

WATCH_PING = 15          # how often an open window says so
WATCH_FRESH = 40         # seconds a "this chat is open" stays true without a new one

_seen: dict[str, float] = {}


def note(session_id: str, now: float | None = None) -> None:
    """The caller checked that the person may see this chat (routes/chat_routes.py)."""
    now = time.time() if now is None else now
    _seen[session_id] = now
    for key, at in list(_seen.items()):
        if now - at > WATCH_FRESH * 4:
            _seen.pop(key, None)


def forget(session_id: str) -> None:
    _seen.pop(session_id, None)


def watched(session_id: str, now: float | None = None) -> bool:
    at = _seen.get(session_id)
    return at is not None and ((time.time() if now is None else now) - at) <= WATCH_FRESH
