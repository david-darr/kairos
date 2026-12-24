"""Refuse and remove a password typed into a chat (2.4.0 field runs, field report item 38; host feature
`password_guard`).

A message such as "my password is hunter22" is not sent to any model. It is not kept either: an ordinary chat saves the
message with the password replaced by a mark, and answers with a plain line that points to the hidden field where a
password belongs (Bots > Connections > Saved logins, where it is stored sealed and never shown to a model). A Bots
conversation refuses the send with the same line and saves nothing. Only the words that say a password follow-by-value
count ("password is x", "pw: x", "passcode = x"); asking about a password, or "password is wrong", does not.

The match is deliberately narrow: a false refusal costs the person one retype, a false pass puts a password in a transcript,
so the rule errs toward refusing only when a value clearly follows the word.
"""
from __future__ import annotations

import re
from typing import Optional

FEATURE = "password_guard"
MARK = "[password removed]"
LINE = ("That message has a password in it, so I did not send it to any model and I did not keep the password. "
        "Put it in the hidden field instead: Bots > Connections > Saved logins. It is stored sealed there and never "
        "shown to a model.")
_PATTERN = re.compile(
    r"(?i)\b(pass(?:word|code|wd)|pwd|pw)\b(\s*(?:is|was|=|:|-)\s*)(?P<q>[\"'`]?)(?P<value>[^\s\"'`]{4,})(?P=q)")
# What follows "password is" in an ordinary sentence, not a password.
_PLAIN = frozenset("""wrong incorrect invalid required missing expired saved stored hidden blank empty reset changed
    working correct fine ok okay here there set not too weak strong long short secret private gone lost forgotten
    managed""".split())


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def redact(text: str) -> Optional[str]:
    """The text with each typed password replaced by a mark, or None when it holds none."""
    found = False

    def swap(match):
        nonlocal found
        value = match.group("value")
        if value.lower().strip(".,;!?") in _PLAIN:
            return match.group(0)
        found = True
        return f"{match.group(1)}{match.group(2)}{MARK}"
    out = _PATTERN.sub(swap, text or "")
    return out if found else None


async def handle(session_id: str, user: str, text: str) -> Optional[dict]:
    """None when the message holds no password. Otherwise the turn that answers it (an ordinary chat) or HTTP 422 (a
    Bots conversation), and nothing reaches a model."""
    if not enabled() or not isinstance(text, str):
        return None
    cleaned = redact(text)
    if cleaned is None:
        return None
    from fastapi import HTTPException
    from services import chat_live
    session = chat_live.require_session(session_id, user)
    if session.get("agent_id") or session.get("forge"):
        raise HTTPException(422, LINE)
    from core.session_manager import session_manager
    from services import chat_service
    if chat_live.is_processing(session_id):
        raise HTTPException(409, "This chat is busy. Wait for the current response to finish.")
    chat_service.claim_session(session_id)
    try:
        control = {"kind": "password_refused", "changed": False, "line": LINE}
        session_manager.append_message(session_id, "user", cleaned, extra={"display_only": True, "text_control": True})
        session_manager.append_message(session_id, "assistant", LINE,
                                       extra={"display_only": True, "kind": "text_control", "text_control": control})
        turn = chat_live.text_control_turn(session_id, user, cleaned, LINE, control)
    finally:
        chat_service.release_session(session_id)
    return {**turn, "text_control": control}
