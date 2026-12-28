"""Closing the Claude Code process of a chat nobody uses (host feature `chat_idle_close`).

Claude Code is the only provider whose process stays between turns (core/brain.py; about 200 MB each). Codex and
Antigravity run one process per turn and end it themselves; an API or local chat has none. Before this, a chat's process
stayed until an error, a reset, another model or Kairos closing.

The scheduler tick (core/task_scheduler.py `_tick`) calls `tick`. A process goes after an hour without use, when the
prompt cache is cold anyway; and while more than MAX_IDLE unused ones are open, the longest unused go first, never within
MIN_IDLE_SECONDS of their last use. The next message opens the same Claude Code session again and replays nothing, as after
a restart (chat_service `_get_brain` waits first for a process still on its way out, so two never share one session).

`_kept` names what keeps one open. A chat that is kept counts as used now, so its hour starts when that ends. A check that
fails keeps it open too. Tests: scripts/test_chat_idle_close.py.
"""
from __future__ import annotations

import asyncio
import logging
import time
from typing import Optional

from core import host_features
from core.brain import Brain
from core.session_manager import session_manager

logger = logging.getLogger(__name__)

FEATURE = "chat_idle_close"
IDLE_SECONDS = 3600
MIN_IDLE_SECONDS = 600
MAX_IDLE = 6
LOOK_EVERY_SECONDS = 60
WORKING = ("running", "queued", "waiting")

_closing: dict[str, asyncio.Task] = {}  # session id -> its process on the way out
_looked = 0.0


def used(brain, now: Optional[float] = None) -> None:
    brain.last_used = time.monotonic() if now is None else now


# -- what keeps a chat's process open ----------------------------------------------------------------------------------

def _process(sid: str, brain) -> Optional[str]:
    """What the process itself still holds: a reply it writes by itself, commands and helpers it runs, its own timers."""
    from core import chat_tasks
    if brain._self_turn or brain._pending_followups or brain._pending_notifications or brain._background:
        return "background work"
    if chat_tasks.still_running(sid):
        return "background work"
    if brain.timer_until > time.time():
        return "a timer Claude Code set"
    return None


def _message(sid: str, session: dict) -> Optional[str]:
    """A message accepted here and not started yet."""
    from core import bot_chat_store
    from services import bot_chat_service, bot_model_holds, chat_bot_service, chat_context_queue, chat_family
    if sid in bot_chat_service._HOLDS or bot_chat_store.waiting_count(sid) or sid in bot_chat_store.sessions_dispatching():
        return "a queued message"
    if session.get("attached_wait") or bot_model_holds.find(session_id=sid) or chat_bot_service.message_waits(sid):
        return "a queued message"
    if session.get(chat_context_queue.KEY):
        return "a queued context rebuild"
    if any(report.get("parent_id") == sid for report in chat_family.pending_reports()):
        return "a nested chat's report"
    return None


def _asked(sid: str, session: dict, brain) -> Optional[str]:
    """An approval or a question the person has not answered: a live one, a bot's card, or one moved to the Inbox."""
    from core import permissions
    from services import bot_attention, bot_cards, chat_card_inbox, parked_steps
    if permissions.waiting(f"chat:{sid}", own=True) or permissions.waiting(brain.surface):
        return "an approval or a question"
    owner = session.get("owner_user") or bot_attention.legacy_owner()
    if bot_cards.store().list_cards(owner, thread_id=sid, status="pending", limit=1):
        return "an approval or a question"
    if (any(row.get("session_id") == sid and chat_card_inbox._live(row) for row in chat_card_inbox._load())
            or any(row.get("thread_id") == sid and row.get("status") == "waiting" for row in parked_steps._load())):
        return "an approval or a question"
    return None


def _child_works(sid: str) -> bool:
    from core import session_manager_store as store
    from services import chat_service
    for other in tuple(chat_service._busy):
        for _ in range(12):     # deeper than chats may nest
            found = store.get_session_header(other, include_trashed=True)
            other = found[0].get("parent_id") if found else None
            if not other:
                break
            if other == sid:
                return True
    return False


def _call(sid: str, bot: Optional[str]) -> bool:
    from core import accounts
    from services import agent_calls, outbound_calls
    if any(not call.get("ended") and (call.get("parent_id") == sid or (bot and call.get("agent_id") == bot))
           for call in list(agent_calls._calls.values())):
        return True
    return any(call.get("thread_id") == sid and call.get("status") in (outbound_calls.DIALING, outbound_calls.LIVE)
               for call in outbound_calls._load(accounts.effective_account())["calls"])


def _routine(sid: str, bot: Optional[str]) -> bool:
    """A scheduled run that is going on now for this chat's bot, or that started here or reports here."""
    from core import task_scheduler
    from services.task_service import task_service
    for task_id in tuple(task_scheduler._running):
        task = task_service.get_task(task_id)
        if task is None:
            continue            # another account's
        routine = task.get("routine") or {}
        if (bot and task.get("agent_id") == bot) or sid in (task.get("origin_session_id"), routine.get("source_thread_id"),
                                                            routine.get("results_thread_id")):
            return True
    return False


def _room(sid: str) -> bool:
    from core import bot_rooms_store
    from services import bot_room_turns
    seat = bot_rooms_store.room_for_seat(sid)
    return bool(seat and (bot_room_turns.is_working(seat[0]) or bot_rooms_store.queue_list(seat[0])))


def _kept(sid: str, brain, groups: dict) -> Optional[str]:
    """Why this chat's process stays open, or None. Runs in the chat's own account, without waiting for anything, so
    nothing can start in the chat between the answer and the close."""
    from services import background_tasks, bot_goal_runs, chat_live, chat_service
    if (sid in _closing or chat_service.is_busy(sid) or chat_live.is_processing(sid)
            or sid in chat_service._native_jobs or sid in chat_service._ahead):
        return "a turn or a compaction"
    session = session_manager.get_session(sid)
    if session is None:
        return "its chat cannot be read"
    saved = session.get("claude_session_id")
    if not saved or saved != (brain.cli_session_id or brain.resume_session_id):
        return "nothing to resume"      # closing would replay the whole chat
    if chat_service._idle_held(sid):
        return "Stop everything is on"
    reason = _process(sid, brain) or _message(sid, session) or _asked(sid, session, brain)
    if reason:
        return reason
    nothing = {"helpers": [], "cards": [], "computers": [], "apps": []}
    if any(item["status"] in WORKING for item in background_tasks.list_items(sid, groups.get(sid, nothing))):
        return "background work"
    if (bot_goal_runs.current(sid) or {}).get("status") == "working":
        return "a goal"
    bot = session.get("agent_id") or session.get("attached_agent_id")
    if session.get("open_mic") or _call(sid, bot):
        return "a call"
    if _routine(sid, bot):
        return "a routine"
    if _room(sid):
        return "a room's work"
    if _child_works(sid):
        return "a nested chat's work"
    return None


# -- closing -----------------------------------------------------------------------------------------------------------

async def wait_closed(session_id: str) -> None:
    """Before a chat opens a new process: the old one has written its session and ended. A message that is stopped while
    it waits here does not stop the closing."""
    task = _closing.get(session_id)
    if task is not None:
        await asyncio.wait({task})


async def finish() -> None:
    """Kairos is closing: let every process on its way out end."""
    if _closing:
        await asyncio.wait(set(_closing.values()))


def _close(sid: str, brain) -> None:
    """Take the process from the chat now, and end it beside the tick. A message that comes meanwhile is accepted and
    waits in `wait_closed`."""
    from services import chat_service
    chat_service._brains.pop(sid, None)

    async def end():
        try:
            await brain.disconnect()
        except Exception:
            logger.exception("could not close the idle Claude Code process of chat %s", sid)
        finally:
            _closing.pop(sid, None)

    _closing[sid] = asyncio.get_running_loop().create_task(end())


def _idle(now: float) -> list[tuple[float, str, str, object]]:
    """Every open Claude Code process nothing needs now, longest unused first: (seconds, account, chat, brain)."""
    from core import accounts, session_manager_store as store
    from services import background_tasks, chat_service
    open_now = {sid: brain for sid, brain in list(chat_service._brains.items()) if isinstance(brain, Brain)}
    for brain in open_now.values():
        if brain.last_used is None:
            used(brain, now)
    if not open_now:
        return []
    found = []
    for account_id in accounts.all_accounts():
        with accounts.as_account(account_id):
            try:
                mine = [sid for sid in open_now if store.session_exists(sid)]
                groups = background_tasks._source_groups() if mine else {}
            except Exception:
                logger.exception("could not look for idle chats of account %s", account_id)
                continue
            for sid in mine:
                brain = open_now.pop(sid)
                try:
                    reason = _kept(sid, brain, groups)
                except Exception:
                    logger.exception("could not tell whether chat %s is idle; its process stays open", sid)
                    reason = "unknown"
                if reason:
                    used(brain, now)
                else:
                    found.append((now - brain.last_used, account_id, sid, brain))
    return sorted(found, key=lambda row: row[0], reverse=True)


def tick(now: Optional[float] = None) -> list[str]:
    """One look, at most once a minute; waits for nothing. The chats whose process it closes."""
    global _looked
    if not host_features.enabled(FEATURE):
        return []
    real = time.monotonic()
    if now is None:
        if _looked and real - _looked < LOOK_EVERY_SECONDS:
            return []
        now = _looked = real
    idle = _idle(now)
    left, closed = len(idle), []
    for seconds, account_id, sid, brain in idle:
        if seconds < IDLE_SECONDS and (left <= MAX_IDLE or seconds < MIN_IDLE_SECONDS):
            break
        from core import accounts
        with accounts.as_account(account_id):       # the closing writes the chat's own background record
            _close(sid, brain)
        left -= 1
        closed.append(sid)
    if closed:
        logger.info("closed the Claude Code process of %d idle chat(s); %d idle left open", len(closed), left)
    return closed
