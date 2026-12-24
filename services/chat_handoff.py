"""Long chats hand off to a new chat automatically, carrying a summary (2.4.0, a user's field report; host feature
`chat_auto_handoff`, off by default).

Before: a chat that ran for weeks kept compacting itself, losing a little detail each time, until its replies slowed
and forgot early decisions; nothing suggested starting over, and starting over by hand lost everything.

After each finished turn (services/chat_service.py, beside prepare_compaction_ahead), `due(session)` says whether the
chat is long: MAX_MESSAGES messages, MAX_COMPACTIONS compactions, or a context reading at HANDOFF_PERCENT of its
window. Then, between turns, `handoff(session_id)`:
- writes the chat's summary (services/chat_summary.py generate_summary, the chat's own model, the Summary button's
  path);
- starts a new chat for the same owner with the same model, project and permission mode, titled "... (continued)";
  its first message carries the summary inside the untrusted fence (a summary of a transcript is data, not the
  person's instructions), and a chat whose history was marked as holding outside content passes that mark on;
- adds a note to the old chat naming the new one, links both (`handed_off_to`, `continued_from`), and tells every
  open window of the owner (a `chat_handoff` packet) so it can move there.
The old chat stays as it was and can still be used. A bot's conversation, a channel chat and a chat that already
handed off are never handed off. One handoff runs per chat at a time; a failed summary leaves the chat alone and is
tried again after RETRY_SECONDS.
"""
from __future__ import annotations

import asyncio
import logging
import re
import time
from typing import Optional

logger = logging.getLogger(__name__)

FEATURE = "chat_auto_handoff"
MAX_MESSAGES = 600
MAX_COMPACTIONS = 3
HANDOFF_PERCENT = 92
RETRY_SECONDS = 1800
_running: set[str] = set()
_failed_at: dict[str, float] = {}


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def why_due(session: Optional[dict], now: Optional[float] = None) -> Optional[str]:
    """Why this chat should hand off now, or None."""
    if not enabled() or not isinstance(session, dict):
        return None
    if session.get("agent_id") or (session.get("thread") or {}).get("handed_off_to"):
        return None
    now = time.time() if now is None else now
    if now - _failed_at.get(session.get("id") or "", 0) < RETRY_SECONDS:
        return None
    messages = session.get("messages") or []
    if not any(m.get("role") == "user" for m in messages):
        return None
    from core import session_manager_store
    if session_manager_store.is_channel_session(session.get("id") or ""):
        return None
    if len(messages) >= MAX_MESSAGES:
        return f"it reached {len(messages)} messages"
    if len(session.get("compactions") or []) >= MAX_COMPACTIONS:
        return f"it has been compacted {len(session['compactions'])} times"
    state = session.get("context_state") or {}
    percent = state.get("percent")
    if isinstance(percent, (int, float)) and not state.get("estimated_occupancy") and percent >= HANDOFF_PERCENT:
        return f"its context is {round(percent)}% full"
    return None


def after_turn(session_id: str) -> None:
    """From the end of a turn: start a handoff in the background when the chat is long. Never raises."""
    try:
        from core.session_manager import session_manager
        if session_id in _running or not why_due(session_manager.get_session(session_id)):
            return
        asyncio.get_running_loop().create_task(handoff(session_id))
    except Exception:  # noqa: BLE001 - a turn never fails for this
        logger.exception("could not start the handoff of chat %s", session_id)


async def handoff(session_id: str) -> Optional[dict]:
    """Hand a long chat off to a new chat with its summary. The new session, or None when nothing was done."""
    if session_id in _running:
        return None
    _running.add(session_id)
    try:
        return await _handoff(session_id)
    except Exception:  # noqa: BLE001 - the old chat stays usable; tried again later
        _failed_at[session_id] = time.time()
        logger.exception("handoff of chat %s failed", session_id)
        return None
    finally:
        _running.discard(session_id)


async def _handoff(session_id: str) -> Optional[dict]:
    from core.session_manager import session_manager
    from core.untrusted import wrap_untrusted
    from services import chat_summary
    session = session_manager.get_session(session_id)
    reason = why_due(session)
    if not reason:
        return None
    summary = (await chat_summary.generate_summary(session_id)).get("summary") or ""
    if not summary.strip():
        raise RuntimeError("empty summary")
    session = session_manager.get_session(session_id) or session
    if (session.get("thread") or {}).get("handed_off_to"):
        return None
    title = str(session.get("title") or "Chat")[:100]
    new_title = continued_title(title)
    try:
        new = session_manager.create_session(new_title, owner_user=session.get("owner_user"),
                                             project_id=session.get("project_id"),
                                             permission_mode=session.get("permission_mode"))
    except KeyError:   # its project was deleted since: the new chat starts outside any project
        new = session_manager.create_session(new_title, owner_user=session.get("owner_user"),
                                             permission_mode=session.get("permission_mode"))
    if session.get("model_endpoint_id"):
        session_manager.set_model_endpoint(new["id"], session.get("model_endpoint_id"), session.get("model_override"),
                                           session.get("model_effort"))
    if session.get("untrusted_context"):
        session_manager.set_untrusted_context(new["id"], session["untrusted_context"])
    session_manager.append_message(
        new["id"], "assistant",
        f"This chat continues \"{title}\", which grew long ({reason}). A summary of it so far:\n\n"
        + wrap_untrusted("summary of the earlier chat", summary),
        extra={"continued_from": session_id,
               # The summary card (design, section 1): the old title and its length, the files it had in play.
               "handoff_summary": {"from_title": title, "messages": len(session.get("messages") or []),
                                   "files": [str(f)[:200] for f in (session.get("workspace_files") or [])][-8:],
                                   "points": summary_points(summary)}})
    session_manager.set_thread(new["id"], continued_from=session_id)
    session_manager.set_thread(session_id, handed_off_to=new["id"])
    session_manager.append_message(
        session_id, "assistant",
        f"This chat grew long ({reason}), so it continues in a new chat, \"{new_title}\", which starts with a "
        "summary of this one. This chat stays here as it is.",
        extra={"handed_off_to": new["id"], "handed_off_title": new_title, "display_only": True})
    _tell_windows(session, new["id"], reason)
    return session_manager.get_session(new["id"])


def summary_points(summary: str) -> list[str]:
    """The card's "Where we are" lines: the summary's bullet lines, else its first sentences; at most six, each short.
    Shown as plain text only (the summary itself reaches the model fenced as untrusted data)."""
    lines = [line.strip() for line in str(summary or "").splitlines()]
    bullets = [re.sub(r"^([-*\u2022]|\d+[.)])\s+", "", line) for line in lines if re.match(r"^([-*\u2022]|\d+[.)])\s+", line)]
    if not bullets:
        bullets = [s.strip() for s in re.split(r"(?<=[.!?])\s+", " ".join(lines)) if len(s.strip()) > 12][:4]
    return [point[:240] for point in bullets if point][:6]


def continued_title(title: str) -> str:
    """"Plan" -> "Plan (continued)" -> "Plan (continued 2)" -> "Plan (continued 3)", never doubled."""
    match = re.match(r"^(.*) \(continued(?: (\d+))?\)$", title)
    if not match:
        return f"{title} (continued)"
    return f"{match.group(1)} (continued {int(match.group(2) or 1) + 1})"


def _tell_windows(session: dict, new_id: str, reason: str) -> None:
    try:
        from services import chat_live
        chat_live.broadcast_owner({"type": "chat_handoff", "sessionId": session.get("id"), "newSessionId": new_id,
                                   "reason": reason, "user": session.get("owner_user")})
    except Exception:  # noqa: BLE001 - the note in the old chat still says where it went
        logger.exception("could not tell the windows about chat %s's handoff", session.get("id"))
