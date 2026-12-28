"""The shared action record (2.4.0 field report item 16; host feature `action_record`, off by default).

Before: every chat, bot and routine kept what it did to itself, so a new chat offered to draft a reply that another chat
had already sent, or one a bot had left in Drafts.

Every registry or connector call that drafted, sent, closed or scheduled something writes one row here: who did it (a
chat, a bot or a routine, by name), what, and when. A new chat's instructions carry a short READ-ONLY summary of the last
days, with the rule to check Drafts and Sent before offering a draft (services/standing_rules.for_session adds it). The
owner views and edits the record in Settings > Safety (routes/safety_routes.py); no model tool edits or deletes a row.

The "what" can carry a subject line from outside, so the summary is fenced as data (core/untrusted.py) and clipped.
Only the owner's own account folder holds it (core/accounts.py).
"""
from __future__ import annotations

import re
import secrets
import threading
import time
from typing import Optional

from core.atomic_io import read_json, write_json_atomic

FEATURE = "action_record"
KINDS = ("drafted", "sent", "closed", "scheduled")
MAX_ROWS = 400
SUMMARY_ROWS = 20
SUMMARY_HOURS = 96
_LOCK = threading.Lock()
_DRAFT = {"draft", "drafts"}
_SENT = {"send", "reply", "forward", "post", "sms", "dm"}
_SCHEDULE = {"schedule", "scheduled", "queue", "later"}
_CLOSE = {"close", "archive", "resolve", "complete", "done", "dismiss", "mark"}
_READ = {"get", "read", "list", "search", "fetch", "find", "view", "count", "show", "lookup"}


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _file() -> str:
    from core import accounts
    return accounts.path("action_record.json")


def _all() -> list[dict]:
    return [r for r in read_json(_file(), []) if isinstance(r, dict)]


def kind_of(tool: str) -> Optional[str]:
    """drafted, sent, closed or scheduled for a tool name, or None (a read, or something else)."""
    words = [w for w in re.split(r"[^a-z0-9]+", re.sub(r"([a-z])([A-Z])", r"\1_\2", tool or "").lower()) if w]
    if not words or tool in {"message_me", "ring_me", "notify_me_by_text", "notify_me_by_call", "ask_me_by_call"}:
        return None
    if any(w in _READ for w in words) and not any(w in _SENT for w in words):
        return None
    if any(w in _SCHEDULE for w in words):
        return "scheduled"
    if any(w in _DRAFT for w in words):
        return "drafted" if not any(w in ("delete", "trash", "discard") for w in words) else None
    if any(w in _SENT for w in words):
        return "sent"
    if any(w in _CLOSE for w in words) and any(w in ("email", "thread", "message", "task", "ticket", "issue", "item") for w in words):
        return "closed"
    return None


def _clip(value, limit: int) -> str:
    return " ".join(str(value or "").split())[:limit]


def what_of(tool: str, args) -> str:
    a = args if isinstance(args, dict) else {}
    to = a.get("to") or a.get("recipient") or a.get("chat") or a.get("phone") or ""
    subject = a.get("subject") or a.get("title") or a.get("name") or ""
    bits = [tool]
    if to:
        bits.append(f"to {_clip(to if not isinstance(to, (list, dict)) else str(to), 80)}")
    if subject:
        bits.append(f"\"{_clip(subject, 80)}\"")
    return _clip(" ".join(bits), 240)


def note(owner: Optional[str], who: dict, kind: str, what: str, *, ref: str = "", now: Optional[float] = None) -> None:
    """One thing done. `who` is {"type": chat|bot|routine, "name": ...}. Never raises."""
    if not owner or kind not in KINDS or not enabled():
        return
    try:
        with _LOCK:
            rows = _all()
            rows.append({"id": secrets.token_hex(5), "at": time.time() if now is None else now, "owner": owner,
                         "who": {"type": str(who.get("type") or "chat")[:12], "name": _clip(who.get("name"), 60)},
                         "kind": kind, "what": _clip(what, 240), "ref": _clip(ref, 80)})
            write_json_atomic(_file(), rows[-MAX_ROWS:])
    except Exception:   # noqa: BLE001 - a record that cannot be written never fails the action itself
        import logging
        logging.getLogger(__name__).exception("action record could not be written")


def who_for(surface: str, agent_id: Optional[str]) -> dict:
    """A name for the actor behind a surface, from trusted state."""
    try:
        if agent_id:
            from services.agent_service import agent_service
            return {"type": "bot", "name": (agent_service.get(agent_id) or {}).get("name") or "a bot"}
        if surface.startswith("task:"):
            from services.task_service import task_service
            return {"type": "routine", "name": (task_service.get_task(surface[5:]) or {}).get("name") or "a routine"}
        if surface.startswith("chat:"):
            from core.session_manager import session_manager
            session = session_manager.get_session(surface[5:]) or {}
            if session.get("agent_id"):
                return who_for("", session["agent_id"])
            return {"type": "chat", "name": session.get("title") or "a chat"}
    except Exception:   # noqa: BLE001
        pass
    return {"type": "chat", "name": "a chat"}


def after_call(surface: str, tool: str, args, result_text: str, agent_id: Optional[str] = None,
               owner: Optional[str] = None) -> None:
    """A tool ran: write a row when it drafted, sent, closed or scheduled something and did not refuse or fail."""
    if not enabled():
        return
    kind = kind_of(tool)
    if kind is None or str(result_text or "").lstrip().startswith(("Not ", "Stopped", "Tool error", "Unknown tool", "Error")):
        return
    from core import send_rules
    owner = owner or send_rules.owner_of(surface, agent_id)
    ids = send_rules.ids_in_result(str(result_text))
    note(owner, who_for(surface, agent_id), kind, what_of(tool, args), ref=ids[0] if ids else "")


def list_for(owner: str) -> list[dict]:
    return [r for r in reversed(_all()) if r.get("owner") == owner]


def update(owner: str, row_id: str, changes: dict) -> dict:
    with _LOCK:
        rows = _all()
        row = next((r for r in rows if r.get("id") == row_id and r.get("owner") == owner), None)
        if row is None:
            raise KeyError(row_id)
        if changes.get("kind") in KINDS:
            row["kind"] = changes["kind"]
        if isinstance(changes.get("what"), str):
            row["what"] = _clip(changes["what"], 240)
        write_json_atomic(_file(), rows)
    return row


def remove(owner: str, row_id: str) -> bool:
    with _LOCK:
        rows = _all()
        kept = [r for r in rows if not (r.get("id") == row_id and r.get("owner") == owner)]
        if len(kept) == len(rows):
            return False
        write_json_atomic(_file(), kept)
    return True


def summary(owner: Optional[str], now: Optional[float] = None) -> str:
    """The read-only block a new chat starts with; "" when off, ownerless or empty."""
    if not owner or not enabled():
        return ""
    now = time.time() if now is None else now
    rows = [r for r in list_for(owner) if now - float(r.get("at") or 0) <= SUMMARY_HOURS * 3600][:SUMMARY_ROWS]
    if not rows:
        return ""
    from core.untrusted import wrap_untrusted
    lines = [f"- {time.strftime('%a %H:%M', time.localtime(r['at']))} {r['who']['name']} ({r['who']['type']}) "
             f"{r['kind']}: {r['what']}" for r in rows]
    return ("\n\nWhat Kairos's chats, bots and routines already did lately (a read-only record, newest first). "
            "Before offering to draft or send anything, check Drafts and Sent for it, and do not repeat what is here.\n"
            + wrap_untrusted("action record", "\n".join(lines)))
