"""Long chats hand off to a new chat automatically, carrying a summary (2.4.0, a user's field report; host feature
`chat_auto_handoff`).

Before: a chat that ran for weeks kept compacting itself, losing a little detail each time, until its replies slowed
and forgot early decisions; nothing suggested starting over, and starting over by hand lost everything.

After each finished turn (services/chat_service.py, beside prepare_compaction_ahead), `due(session)` says whether the
chat is long: MAX_MESSAGES messages, MAX_COMPACTIONS compactions, or a context reading at HANDOFF_PERCENT of its
window. Then, between turns, `handoff(session_id)`:
- writes the chat's summary (services/chat_summary.py generate_summary, the chat's own model, the Summary button's
  path);
- starts a new chat for the same owner with the same model, project, permission mode, working folder, connectors and
  star, titled "... (continued)";
  its first message carries the summary inside the untrusted fence (a summary of a transcript is data, not the
  person's instructions), and a chat whose history was marked as holding outside content passes that mark on;
- adds a note to the old chat naming the new one, links both (`handed_off_to`, `continued_from`), and tells every
  open window of the owner (a `chat_handoff` packet) so it can move there.
The old chat stays as it was and can still be used. A bot's conversation, a channel chat, a Forge chat (its worktree and
build belong to that one chat), a chat whose working folder is gone and a chat that already handed off are never handed
off, and none is while a call is open in it. The chat is the person's while the summary is
written: what is said meanwhile is added to it, and a reply still running when it is ready keeps the chat where it is
until that turn ends. One handoff runs per chat at a time; a failed summary leaves the chat alone and is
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
SUMMARY_ROUNDS = 3   # the summary, then what was said while it was written
_running: set[str] = set()
_failed_at: dict[str, float] = {}


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def why_due(session: Optional[dict], now: Optional[float] = None) -> Optional[str]:
    """Why this chat should hand off now, or None."""
    if not enabled() or not isinstance(session, dict):
        return None
    if session.get("agent_id") or session.get("forge") or (session.get("thread") or {}).get("handed_off_to"):
        return None
    now = time.time() if now is None else now
    if now - _failed_at.get(session.get("id") or "", 0) < RETRY_SECONDS:
        return None
    messages = session.get("messages") or []
    if not any(m.get("role") == "user" for m in messages):
        return None
    if _waits(session) or _in_call(session):
        return None
    from core import session_manager_store, workspace
    folder = session.get("workspace_dir")
    if folder and workspace.vet_workspace(folder) != folder:
        return None   # a new chat could not work there, and must not work somewhere else with the same permissions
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


def _waits(session: dict) -> bool:
    """A message here still waits for its bot, or for one of the bot's models: it is answered here, then the chat moves."""
    if not session.get("attached_agent_id"):
        return False
    from services import bot_model_holds
    return bool(session.get("attached_wait") or bot_model_holds.find(session_id=session["id"]))


def _in_call(session: dict) -> bool:
    """The person is talking in this chat (a call, or Open Mic): it does not move away under them."""
    from services import agent_calls
    return bool(session.get("open_mic") or any(call.get("parent_id") == session["id"] and not call.get("ended")
                                               for call in list(agent_calls._calls.values())))


def _bring_bot(session: dict, new_id: str) -> None:
    """The bot that answers in the chat answers in the new one too, on the model the person or the bot picked. Its identity
    and access are read fresh at the new chat's first turn, as in any chat (services/chat_bot_service.py prepare)."""
    if not session.get("attached_agent_id"):
        return
    from core import session_manager_store
    from core.session_manager import session_manager
    kept = {key: session[key] for key in ("attached_agent_id", "attached_endpoint", "attached_prior_model") if session.get(key)}
    session_manager_store.update_document(new_id, lambda doc: doc.update(kept))
    thread = session.get("thread") or {}
    picks = {key: thread[key] for key in ("model_pin", "model_pick") if thread.get(key)}
    if picks:
        session_manager.set_thread(new_id, **picks)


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
    from core import session_manager_store as store
    from core.session_manager import session_manager
    from core.untrusted import wrap_untrusted
    from services import chat_service, chat_summary
    for _ in range(SUMMARY_ROUNDS):
        if not why_due(session_manager.get_session(session_id)):
            return None
        written = await chat_summary.generate_summary(session_id)
        if not (written.get("summary") or "").strip():
            raise RuntimeError("empty summary")
        if not written.get("stale"):
            break
    # No await from here to the end, so no turn begins in between.
    session = session_manager.get_session(session_id)
    reason = why_due(session)
    if not reason or written.get("stale") or chat_service.is_busy(session_id):
        return None   # the end of the next turn asks again, and the summary goes on from here
    summary = written["summary"]
    title = str(session.get("title") or "Chat")[:100]
    new_title = continued_title(title)
    try:
        new = session_manager.create_session(new_title, owner_user=session.get("owner_user"),
                                             project_id=session.get("project_id"),
                                             permission_mode=session.get("permission_mode"))
    except KeyError:   # its project was deleted since: the new chat starts outside any project
        new = session_manager.create_session(new_title, owner_user=session.get("owner_user"),
                                             permission_mode=session.get("permission_mode"))
    # Where its tools work and which connectors they may use come along: without them the new chat would work in the
    # vault, with every connector the old one was kept from.
    if session.get("workspace_dir"):
        session_manager.set_workspace(new["id"], session["workspace_dir"])
    if session.get("enabled_integration_ids") is not None:
        session_manager.set_integrations(new["id"], session["enabled_integration_ids"])
    if session.get("starred"):
        session_manager.set_starred(new["id"], True)
    if session.get("model_endpoint_id"):
        session_manager.set_model_endpoint(new["id"], session.get("model_endpoint_id"), session.get("model_override"),
                                           session.get("model_effort"))
    _bring_bot(session, new["id"])
    marked = store.outside_mark(session)
    if marked:
        session_manager.set_untrusted_context(new["id"], marked)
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
