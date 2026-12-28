"""Standing rules and corrections that load into every new chat, voice included (2.4.0, a user's field report; host
feature `standing_rules`, off by default).

Before: a rule the person gave ("always sign as the office, never with my first name") or a correction ("the
invoice day is the 5th, not the 1st") lived only in the chat where it was said; the next chat, and every voice call,
started without it.

The person's rules live in their own account's standing_rules.json (core/accounts.py), one list per owner. A model
saves one with save_standing_rule only when the person states it in their own words: the save goes through the one
gate (core/permissions.py), which asks whenever the turn read outside content, and a bot cannot save the person's
rules. The list is read when a chat's instructions are built (core/brain.py, core/codex_brain.py,
core/antigravity_brain.py, core/external_brain.py) and when a voice call's context is built (services/agent_calls.py),
so every new chat and call starts with it. Rules never change what is allowed: every action still goes through the
gate.
"""
from __future__ import annotations

import secrets
import threading
import time
from typing import Optional

from core.accounts import same_person
from core.atomic_io import read_json, write_json_atomic

FEATURE = "standing_rules"
KINDS = ("rule", "correction")
MAX_RULES = 40          # per owner
MAX_CHARS = 400         # one rule
BLOCK_CHARS = 6000      # the whole block in a prompt
TOOL_NAMES = frozenset({"save_standing_rule", "list_standing_rules", "remove_standing_rule"})
_LOCK = threading.Lock()


class RuleError(ValueError):
    """A plain-language refusal."""


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _file() -> str:
    from core import accounts
    return accounts.path("standing_rules.json")


def _all() -> list[dict]:
    return [row for row in read_json(_file(), []) if isinstance(row, dict)]


def list_for(owner: str) -> list[dict]:
    return [row for row in _all() if same_person(row.get("owner"), owner)]


def add(owner: str, text: str, kind: str = "rule", source: str = "") -> dict:
    text = " ".join(str(text or "").split())
    if not owner:
        raise RuleError("A standing rule needs a Kairos user.")
    if not text:
        raise RuleError("text is the rule in the person's own words.")
    if len(text) > MAX_CHARS:
        raise RuleError(f"Keep one rule under {MAX_CHARS} characters; save a long one as several.")
    kind = kind if kind in KINDS else "rule"
    with _LOCK:
        rows = _all()
        mine = [r for r in rows if same_person(r.get("owner"), owner)]
        same = next((r for r in mine if r.get("text", "").casefold() == text.casefold()), None)
        if same:
            return same
        if len(mine) >= MAX_RULES:
            raise RuleError(f"The person already has {MAX_RULES} standing rules; remove one first.")
        row = {"id": "r" + secrets.token_hex(4), "owner": owner, "kind": kind, "text": text, "at": time.time(),
               "source": str(source or "")[:80]}
        write_json_atomic(_file(), rows + [row])
        return row


def remove(owner: str, rule_id: str) -> dict:
    with _LOCK:
        rows = _all()
        found = next((r for r in rows if r.get("id") == rule_id and same_person(r.get("owner"), owner)), None)
        if not found:
            raise RuleError("No standing rule of that id for this person (list_standing_rules shows them).")
        write_json_atomic(_file(), [r for r in rows if r is not found])
        return found


def update(owner: str, rule_id: str, text: str) -> dict:
    """The person's in-place edit (Settings > Personal > Standing rules)."""
    text = " ".join(str(text or "").split())
    if not text or len(text) > MAX_CHARS:
        raise RuleError(f"A rule is 1 to {MAX_CHARS} characters.")
    with _LOCK:
        rows = _all()
        found = next((r for r in rows if r.get("id") == rule_id and same_person(r.get("owner"), owner)), None)
        if not found:
            raise RuleError("No standing rule of that id for this person.")
        found["text"] = text
        write_json_atomic(_file(), rows)
        return found


def restore(owner: str, row: dict) -> dict:
    """Undo of a remove: the removed row comes back with its id, kind, date and source."""
    if not isinstance(row, dict):
        raise RuleError("Nothing to restore.")
    restored = add(owner, row.get("text"), row.get("kind") or "rule", row.get("source") or "")
    with _LOCK:
        rows = _all()
        for item in rows:
            if item is not None and item.get("id") == restored["id"] and isinstance(row.get("at"), (int, float)):
                item["at"] = float(row["at"])
                if isinstance(row.get("id"), str) and not any(r.get("id") == row["id"] for r in rows):
                    item["id"] = row["id"][:16]
        write_json_atomic(_file(), rows)
    return next(r for r in list_for(owner) if r.get("text") == restored["text"])


def view(row: dict) -> dict:
    """One row as Settings shows it: where it came from in plain terms (design, section 2)."""
    source = str(row.get("source") or "")
    return {"id": row.get("id"), "kind": row.get("kind"), "text": row.get("text"), "at": row.get("at"),
            "source": "chat" if source.startswith("chat:") else "here" if source == "here" else "other",
            **({"session_id": source[5:]} if source.startswith("chat:") else {})}


def prompt_block(owner: Optional[str]) -> str:
    """The text appended to a new chat's or call's instructions; "" when off, ownerless or empty."""
    if not owner or not enabled():
        return ""
    rows = list_for(owner)
    if not rows:
        return ""
    lines, used = [], 0
    for row in sorted(rows, key=lambda r: (r.get("kind") != "correction", r.get("at") or 0)):
        line = f"- {'Correction' if row.get('kind') == 'correction' else 'Rule'}: {row['text']}"
        if used + len(line) > BLOCK_CHARS:
            break
        lines.append(line)
        used += len(line)
    return ("\n\nThe person's standing rules and corrections, saved by them in earlier chats. Follow them in this chat "
            "too unless the person says otherwise here; they never change what needs approval.\n" + "\n".join(lines))


def owner_for_session(session_id: Optional[str]) -> Optional[str]:
    """The chat's owner as the session records it (never model input); the only account on a single-user install."""
    from core.auth import SINGLE_USER, auth_enabled, auth_manager
    from core.session_manager import session_manager
    if not auth_enabled():
        return SINGLE_USER
    owner = (session_manager.get_session(session_id) or {}).get("owner_user") if session_id else None
    return owner or auth_manager.sole_user()


def for_session(session_id: Optional[str]) -> str:
    """Standing rules, then what other host features add to every new chat (the shared action record, people's
    pronouns), each behind its own flag and each failing to nothing."""
    out = ""
    try:
        if enabled():
            out = prompt_block(owner_for_session(session_id))
    except Exception:  # noqa: BLE001 - a chat starts without its rules rather than not at all
        import logging
        logging.getLogger(__name__).exception("standing rules could not be read")
    try:   # About you reaches ordinary chats (host feature know_how_profile, off); a bot's chat already reads it
        from core import host_features
        from core.session_manager import session_manager
        if (session_id and host_features.enabled("know_how_profile")
                and not (session_manager.get_session(session_id) or {}).get("agent_id")):
            from services import bot_profile
            out += bot_profile.chat_block(owner_for_session(session_id))
    except Exception:  # noqa: BLE001
        import logging
        logging.getLogger(__name__).exception("About you could not be read")
    try:
        from services import action_record
        from core import contacts_store
        out += action_record.summary(owner_for_session(session_id)) + contacts_store.prompt_block()
    except Exception:  # noqa: BLE001
        import logging
        logging.getLogger(__name__).exception("the action record or people could not be read")
    return out
