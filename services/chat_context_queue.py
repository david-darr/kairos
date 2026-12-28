"""One rebuild of a chat's context, queued by the person and undone until it starts (2.4.0, E16; Token and Context
screen 03; host feature `context_rebuild_queue`, on by default; tests: scripts/test_context_queue.py).

A rebuild makes the next message carry less, without a model call and without a summary (that is Compact):
- `trim`, for an API or local model, whose message list Kairos holds: tool results older than the messages kept whole
  are sent as one line each (session_manager.prune_tool_results). What is saved in the chat is not changed.
- `fresh`, for a model that keeps its own thread (Claude Code, Codex, Antigravity): the thread is dropped, so the next
  message starts from the saved chat. What that tool adds by itself cannot be measured, so no total is promised.

The queue is one mark on the chat's own record, so it survives a restart. It is applied when the next message goes in,
before it connects to a model (chat_service calls `apply` in both kinds of turn), with whatever model the chat has then.
While a command the model started still runs in the chat's open session (a dev server), the rebuild waits: closing the
session would end it. The mark stays, Undo works, and the first message after that work is done starts the rebuild.
Compact waits the same way (`hold_for_work`): its summary is saved at once, and this mark closes the session later.
A preview carries a `revision`: once a message came in, that preview can no longer be confirmed. A rebuild that fails
is logged and never holds the message up.
"""
import logging
import time
import uuid
from typing import Optional

from core import host_features
from core.session_manager import session_manager

logger = logging.getLogger(__name__)

FEATURE = "context_rebuild_queue"
KEY = "context_rebuild"
CLI_KINDS = ("claude_cli", "codex_cli", "antigravity_cli")
REQUEST_CHARS = 90
THREADS = {"claude_cli": "claude_session_id", "codex_cli": "codex_thread_id", "antigravity_cli": "antigravity_conversation_id"}


class Changed(ValueError):
    """The chat moved on since the preview."""


class Nothing(ValueError):
    """There is nothing to queue, or nothing left to undo."""


def enabled() -> bool:
    return host_features.enabled(FEATURE)


def _waits_for(session_id: str) -> int:
    """How much work the rebuild would end by closing the chat's session."""
    from core import chat_tasks
    from services import chat_service
    return chat_tasks.still_running(session_id) if session_id in chat_service._brains else 0


def _revision(session: dict) -> str:
    messages = session.get("messages") or []
    last = messages[-1] if messages else {}
    return f"{len(messages)}:{last.get('ts')}:{len(session.get('compactions') or [])}:{session.get('model_endpoint_id')}"


def _latest_request(session: dict) -> str:
    text = next((m.get("content") for m in reversed(session.get("messages") or [])
                 if m.get("role") == "user" and not m.get("display_only") and m.get("content")), "")
    text = " ".join(str(text).split())
    return text if len(text) <= REQUEST_CHARS else text[:REQUEST_CHARS - 3] + "..."


def _trim(session: dict, endpoint: dict, fixed: int) -> dict:
    from core.session_manager import pruned_message
    from services import chat_service
    sid, state = session["id"], session.get("context_state") or {}
    messages = [m for m in session.get("messages") or [] if not m.get("display_only")]
    window = int(state.get("capacity_tokens") or 0) or chat_service._model_window_tokens(endpoint, sid)
    keep = chat_service._auto_tail(messages, window, fixed)
    cut = messages[-keep].get("ts") if keep and len(messages) > keep else None
    saved = session_manager.tool_prune_savings(sid, cut)
    older = [m for m in session_manager.effective_messages(sid) if (m.get("ts") or cut or 0) < (cut or 0)] if saved > 0 else []
    results = sum(1 for m in older for before, after in zip((m.get("tool_rounds") or {}).get("messages") or [],
                                                            (pruned_message(m).get("tool_rounds") or {}).get("messages") or [])
                  if before is not after)
    used = state.get("used_tokens")
    return {"kind": "trim", "cut": cut, "saved_chars": max(0, saved), "results": results, "messages_kept": min(keep, len(messages)),
            "projected": max(0, int(used) - saved // chat_service.CHARS_PER_TOKEN) if used is not None and saved > 0 else None,
            "worth": saved > 0}


def _fresh(session: dict, endpoint: dict) -> dict:
    from services import chat_context_inspect, chat_service
    sid = session["id"]
    messages, _unread = chat_context_inspect._conversation(session)
    out = {"kind": "fresh", "projected": None, "conversation_tokens": None, "messages_kept": None, "messages_left_out": None}
    live = sid in chat_service._brains
    out["worth"] = bool(live or session.get(THREADS[endpoint["kind"]]))
    if messages is None:
        return out
    text, left_out = chat_service._fit_replay(messages, chat_service._replay_budget_chars(endpoint, sid))
    out.update(conversation_tokens=len(text) // chat_service.CHARS_PER_TOKEN, messages_left_out=left_out,
               messages_kept=max(0, len(messages) - left_out))
    used = (session.get("context_state") or {}).get("used_tokens")
    if used is not None and out["conversation_tokens"] >= used:
        out["worth"] = False      # the saved chat alone is as big as what is in context now
    return out


def _plan(session: dict, fixed: int) -> Optional[dict]:
    from services import chat_service
    endpoint = chat_service._resolve_endpoint(session["id"])
    if endpoint is None:
        return None
    return _fresh(session, endpoint) if endpoint.get("kind") in CLI_KINDS else _trim(session, endpoint, fixed)


def preview(session: dict, fixed: int = 0) -> dict:
    """What a rebuild would do now, read only. `available` false when it would drop nothing. Figures are estimates;
    one that cannot be worked out is None. `fixed`: chat_service._fixed_prompt_chars, read on the event loop."""
    queued = session.get(KEY)
    state = session.get("context_state") or {}
    out = {"queued": bool(queued), "queued_at": (queued or {}).get("at"), "revision": _revision(session), "available": False,
           "current": state.get("used_tokens"), "capacity": state.get("capacity_tokens"), "estimated": True,
           "request": _latest_request(session), "waits_for": _waits_for(session["id"])}
    plan = _plan(session, fixed) if session.get("messages") else None
    if plan is None:
        return out
    return {**out, "available": bool(plan.pop("worth")), **{k: v for k, v in plan.items() if k not in ("cut", "saved_chars")}}


def queue(session: dict, revision: str, fixed: int = 0) -> dict:
    """Confirm the preview the person was looking at. Asking twice queues one change."""
    if session.get(KEY):
        return preview(session, fixed)
    if revision != _revision(session):
        raise Changed("The chat changed since this preview. Look at the new one.")
    if not preview(session, fixed)["available"]:
        raise Nothing("There is nothing to leave out of this chat right now.")
    session_manager.set_context_rebuild(session["id"], {"id": uuid.uuid4().hex, "at": time.time()})
    return preview(session_manager.get_session(session["id"]), fixed)


def undo(session_id: str) -> None:
    """Take the queued change back. Nothing there: the rebuild has started (or another window undid it)."""
    if session_manager.take_context_rebuild(session_id) is None:
        raise Nothing("There is nothing to undo. The rebuild has started, or it was undone already.")


def hold_for_work(session_id: str, endpoint: dict) -> int:
    """After Compact: how much work still runs in the chat's session. Not 0 means the session is to stay open, and the
    mark closes it with the first message after that work is done."""
    count = _waits_for(session_id) if enabled() and endpoint.get("kind") == "claude_cli" else 0
    if count and not (session_manager.get_session(session_id) or {}).get(KEY):
        session_manager.set_context_rebuild(session_id, {"id": uuid.uuid4().hex, "at": time.time(), "after": "compact"})
    return count


async def apply(session_id: str) -> bool:
    """Do the queued rebuild as a message goes in. The mark is taken first, so it runs once and Undo knows it is late.
    With work still running in the chat's session it is not taken: the rebuild waits for a later message."""
    if not enabled():
        return False
    try:
        if _waits_for(session_id):
            return False
        mark = session_manager.take_context_rebuild(session_id)
        if mark is None:
            return False
        from services import chat_service
        session = session_manager.get_session(session_id) or {}
        plan = _plan(session, chat_service._fixed_prompt_chars(session_id))
        if mark.get("after") == "compact":
            if plan is None or plan["kind"] != "fresh":
                return False      # another model was picked: it starts from the summary by itself
            await chat_service.reset_provider_state(session_id)
            session_manager.clear_context_state(session_id)
            logger.info("chat %s: the compaction took effect, its session's work is done", session_id)
            return True           # recorded when it was made
        if plan is None or not plan["worth"]:
            return False          # another model was picked, or a compaction did the work meanwhile
        if plan["kind"] == "trim":
            session_manager.prune_tool_results(session_id, plan["cut"])
        await chat_service.reset_provider_state(session_id)
        before = (session.get("context_state") or {}).get("used_tokens")
        record = {"trigger": "queued", "method": "prune" if plan["kind"] == "trim" else "rebuild", "tokens_before": before}
        if plan["kind"] == "trim":
            record.update(chars_pruned=plan["saved_chars"], tokens_after=plan["projected"], tokens_after_estimated=True)
        chat_service._record_compaction(session_id, record)
        session_manager.clear_context_state(session_id)      # the reply measures the new size; the old one is not true any more
        logger.info("chat %s: the queued rebuild was applied (%s)", session_id, plan["kind"])
        return True
    except Exception:
        logger.exception("the queued rebuild of chat %s failed; the message goes ahead", session_id)
        return False
