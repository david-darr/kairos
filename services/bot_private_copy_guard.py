"""A private message is never copied into a room (2.4.0, individual bots; host feature `room_private_copy_guard`,
on by default).

A person's one-to-one chat with a bot is private to that chat. Messaging privately, asking in a room and assigning are
three separate acts: nothing here turns the first into the second. The server rule: a bot's room post that carries a
long enough run of the person's own private words (a message the person typed in any one-to-one chat of that bot or
another) is refused with a reason, whatever the bot says about why. Matching is on normalised word runs
(MIN_WORDS in a row), so a short common phrase never trips it.
"""
import re
from typing import Optional

FEATURE = "room_private_copy_guard"
MIN_WORDS = 8
SCAN_MESSAGES = 60


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _words(text: str) -> list[str]:
    return re.findall(r"[a-z0-9']+", (text or "").casefold())


def _runs(words: list[str], size: int) -> set:
    return {" ".join(words[i:i + size]) for i in range(0, max(0, len(words) - size + 1))}


def _private_texts(owner: Optional[str]) -> list[str]:
    from core.session_manager import session_manager
    out = []
    for session in session_manager.list_sessions(include_agents=True, archived=None):
        if session.get("owner_user") not in (None, owner):
            continue
        if not session.get("agent_id") or session.get("room_id") or session.get("kind") == "room":
            continue
        full = session_manager.get_session(session["id"]) or {}
        for m in (full.get("messages") or [])[-SCAN_MESSAGES:]:
            if m.get("role") == "user" and isinstance(m.get("content"), str):
                out.append(m["content"])
    return out


def copied(owner: Optional[str], text: str) -> bool:
    if not enabled():
        return False
    mine = _runs(_words(text), MIN_WORDS)
    if not mine:
        return False
    for private in _private_texts(owner):
        if mine & _runs(_words(private), MIN_WORDS):
            return True
    return False


REASON = "That repeats words the person wrote to a bot in a private chat. Private messages are never copied into a room; ask the person first."
