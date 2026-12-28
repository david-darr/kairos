"""The routines lane: admission, runs, recovery and results (Bots redesign,
Phase 3 unit U2, 2026-10-29).

Spec: phase-3-design.md section 5.4. One machine scheduler stays
(core/task_scheduler.py); this is its Bots lane, with its own 10-second due
check. It never awaits a routine: it decides, then hands the start to a
bounded background worker. Every start still goes through
`task_scheduler.start_run()` (the per-task lock), `task_scope.bind()` (the
trusted owner) and `agent_service.run()` (admission), so nothing here can
skip those.

Per occurrence, in order:
 1. Overlap. A routine already running either skips the occurrence (counted)
    or, with "queue", leaves it due so exactly one successor waits. A run that
    is waiting for the person gives way: it is cancelled and its execution
    permissions expire before the next one starts.
 2. Admission: a bot that is off or out of runs records one missed receipt.
 3. A busy bot (a conversation turn is live) defers and is rechecked every 30
    seconds; after 30 minutes it is reported, after 60 it gives up.
 4. A usage limit that frees up within 12 hours parks the routine until the
    reset plus 60 seconds.
 5. Checks (core/bot_routine_checks.py) run before the model: nothing new
    means a finished run, "NOTHING NEW", and no model call.
 6. The run: a hidden unattended conversation (`opened_by: "routine"`), the
    composed prompt, a timeout that does not count time spent waiting for the
    person, then one result posted to the destination.

A routine set to work over several steps (core/bot_routine_steps.py) runs as a short loop of model calls,
still one run. A run that ends with "Needs input:" keeps its context (core/bot_routine_resume.py), and the
person's answer resumes it instead of waiting for the next occurrence.

Failures are classed. A transient failure retries once after 15 seconds (60
for a rate limit). Sign-in, credit and setup problems need the owner: they
fail at once and the owner is told once per bot and cause until a run
completes. A person's cancel is never retried. A run cut off by a restart is
requeued once.
"""
from __future__ import annotations

import asyncio
import json
import logging
import random
import time
import uuid
import weakref
from contextvars import ContextVar
from datetime import datetime
from typing import Callable, Optional

from core import bot_routine_checks as checks_module
from core import bot_schedules, events, task_scope
from core.untrusted import wrap_untrusted
from services import bot_routines
from services.agent_service import AdmissionDenied, agent_service, is_silent
from services.task_service import LATE_SECONDS, task_service

logger = logging.getLogger(__name__)

TICK_SECONDS = 10
BUSY_RECHECK_SECONDS = 30
BUSY_NOTICE_SECONDS = 30 * 60
BUSY_GIVE_UP_SECONDS = 60 * 60
RETRY_DELAY_SECONDS = 15
RATE_LIMIT_DELAY_SECONDS = 60
NOT_AGAIN = "Its model's limit stopped it part-way, and it is not run again by itself, because it may already have done something outside Kairos."
CHECK_FIRST = "Check what it did, then run it again by hand if you want."
STOPPED_BY = {"transient": "A lost connection", "restart": "Kairos closing", "superseded": "Its next scheduled run"}
USAGE_PARK_WINDOW_SECONDS = 12 * 3600
WATCH_POLL_SECONDS = 5
CONTINUITY_CHARS = 2000
QUIET_REPLY = "NOTHING NEW"
LAUNCH_ID = uuid.uuid4().hex[:12]
POST_BOUND = 4000

_now: Callable[[], float] = time.time
_inflight: set = set()
# Routines whose scheduled worker has started but not yet claimed the occurrence (waiting for a start slot, or
# between start_run and the claim). The lane must leave that occurrence to it: seeing the run "in progress"
# there and skipping it as an overlap lost runs once starts were paced (2026-11-10).
_claiming: set = set()
_active: dict[str, dict] = {}
_end_hooks: list[Callable] = []
_started_up: set = set()  # accounts whose start-up runs this process has launched
_current: ContextVar = ContextVar("routine_run", default=None)
# Paced runs (100-bot scale test, 2026-11-10): 100 routines due in one minute all started at once and their
# start-up work (claims, run records, the tool list, connecting) froze the app for up to 45 s. At most
# START_CONCURRENCY runs are in a busy phase at a time: starting (until the model call begins, or the run ends
# without one) or finishing (posting the result and recording the run, once the model has answered). A start
# that finds every slot taken first waits a random 0 to START_JITTER_SECONDS, so a burst spreads out. Waiting on
# the model holds no slot. One routine due alone starts at once, as before.
START_CONCURRENCY = 2
TICK_SLICE_SECONDS = 0.02
START_JITTER_SECONDS = 3.0
_gates: "weakref.WeakKeyDictionary" = weakref.WeakKeyDictionary()  # event loop -> its start semaphore
_slot: ContextVar = ContextVar("routine_start_slot", default=None)


class _StartSlot:
    """One run's place among the starting runs; released once, by whichever comes first."""

    def __init__(self, gate: asyncio.Semaphore) -> None:
        self.gate, self.held = gate, False

    async def take(self) -> None:
        await self.gate.acquire()
        self.held = True

    def release(self) -> None:
        if self.held:
            self.held = False
            self.gate.release()


def _start_gate() -> asyncio.Semaphore:
    loop = asyncio.get_running_loop()
    gate = _gates.get(loop)
    if gate is None:
        gate = _gates[loop] = asyncio.Semaphore(START_CONCURRENCY)
    return gate


def start_finished() -> None:
    """The run in this context reached its model call: the next waiting routine may start."""
    slot = _slot.get()
    if slot is not None:
        slot.release()


async def _busy_phase():
    """Take a slot again for the run's finishing work; returns the slot to release."""
    slot = _slot.get()
    if slot is not None and not slot.held:
        await slot.take()
    return slot


class RunTimeout(Exception):
    """The run's own time limit, not counting time spent waiting for the person."""


# -- what a run is told about itself --------------------------------------------------------

def current_run() -> Optional[dict]:
    """The trusted context of the routine run this code is inside, or None:
    {routine_id, run_id, bot_id, owner, access, unattended: True, trigger}.
    The approval and tool layers read this to confine a run to read-and-draft
    and to treat it as unattended; it never comes from model arguments."""
    context = _current.get()
    return dict(context) if context and context.get("active") else None


def register_run_end(fn: Callable) -> None:
    """Call `fn(task_id, run_id, reason)` whenever a run ends, is cancelled or
    is superseded, so execution permissions for it can expire."""
    _end_hooks.append(fn)


def _notify_end(task_id: str, run_id: Optional[str], reason: str) -> None:
    for fn in list(_end_hooks):
        try:
            fn(task_id, run_id, reason)
        except Exception:
            logger.exception("run-end hook failed")


# -- waiting for the person (excluded from the timeout) --------------------------------------

def mark_waiting(task_id: str, reason: str = "") -> None:
    """The live run is waiting for the person (an approval, a question)."""
    state = _active.get(task_id)
    if state is not None and state["waiting_since"] is None:
        state["waiting_since"] = _now()
        task_service.update_active_run(task_id, waiting=True, attention=None, check_note=reason or None)


def clear_waiting(task_id: str) -> None:
    state = _active.get(task_id)
    if state is not None and state["waiting_since"] is not None:
        state["waited"] += _now() - state["waiting_since"]
        state["waiting_since"] = None
        task_service.update_active_run(task_id, waiting=False, wait_seconds=round(state["waited"], 1))


def active_seconds(state: dict) -> float:
    """Run time so far, not counting time spent waiting for the person."""
    waited = state["waited"] + (_now() - state["waiting_since"] if state["waiting_since"] is not None else 0)
    return max(0.0, _now() - state["started"] - waited)


def is_waiting(task_id: str) -> bool:
    state = _active.get(task_id)
    return bool(state and state["waiting_since"] is not None)


_stop_reasons: dict[str, str] = {}   # run id -> why that run is being stopped, read once by the run's own clean-up


def note_stop(task_id: str, reason: str) -> None:
    """Record why the task's current run is about to be stopped. Only a person's stop spends the answer a resumed run
    was carrying; a supersede or a shutdown leaves it for the run to be started again. Keyed by the run, so a stop
    that lands before the run's own code starts can never mark a later run."""
    run_id = (task_service.get_task(task_id) or {}).get("active_run_id")
    if run_id:
        _stop_reasons[run_id] = reason
        while len(_stop_reasons) > 100:
            _stop_reasons.pop(next(iter(_stop_reasons)))


def stop_of(task_id: str) -> dict:
    """What is kept with a stop until the run has ended (task_service.stop_asked): why, and the answer the run carries."""
    run_id = (task_service.get_task(task_id) or {}).get("active_run_id")
    return {"why": _stop_reasons.get(run_id), "answer_id": (_active.get(task_id) or {}).get("answer_id")}


def cancel(task_id: str, run_id: Optional[str] = None, reason: str = "user") -> bool:
    """Stop exactly this run. A person's cancel is final: never retried."""
    from core import task_scheduler
    task = task_service.get_task(task_id)
    if task is None or (run_id and task.get("active_run_id") != run_id):
        return False
    if reason == "superseded":
        task["stop_note"] = "Superseded by the next scheduled run."
    _notify_end(task_id, task.get("active_run_id"), reason)
    note_stop(task_id, reason)
    stopped = task_scheduler.stop_run(task_id)
    if not stopped:
        _stop_reasons.pop(task.get("active_run_id"), None)
    return stopped


# -- failure classes ---------------------------------------------------------------------------

_OWNER_WORDS = (("signed_out", ("sign in", "signed out", "not logged in", "log in", "login", "unauthorized", "401",
                                "authentication", "credential")),
                ("credits", ("credit", "billing", "insufficient", "payment")),
                ("usage_limit", ("usage limit", "limit reached", "quota", "exceeded your")),
                ("setup", ("connect a model", "add a claude connection", "has been removed", "no model", "not set up", "pick another")))
_RATE_WORDS = ("rate limit", "429", "too many requests", "overloaded")
_TRANSIENT_WORDS = ("timed out", "timeout", "temporar", "connection", "network", "502", "503", "504", "reset by peer",
                    "unavailable", "eof")


def classify_failure(error) -> tuple[str, str]:
    """(class, cause): class is retry, owner or final."""
    if isinstance(error, RunTimeout):
        return "final", "timeout"
    text = (str(error) or type(error).__name__).lower()
    if any(w in text for w in _RATE_WORDS):
        return "retry", "rate_limit"
    for cause, words in _OWNER_WORDS:
        if any(w in text for w in words):
            return "owner", cause
    if any(w in text for w in _TRANSIENT_WORDS):
        return "retry", "transient"
    return "final", "failed"


# -- status bookkeeping --------------------------------------------------------------------------

def not_again(cause: str) -> str:
    return NOT_AGAIN.replace("Its model's limit", STOPPED_BY.get(cause, "Its model's limit"), 1)


def leave_to_person(task: dict, words: str, run_id: Optional[str] = None, skip_channel: Optional[str] = None) -> None:
    """A run that stopped part-way after an act, found so later: a report in the person's Inbox, once. Its event names no
    conversation, so it makes no incident beside the report, and no chief is asked to hand the work on."""
    try:
        item = agent_service.add_item(task["agent_id"], "report", task["name"], words)
        item["problem"] = True      # a problem, not a result, where the notices tell them apart
        agent_service._save_inbox()
        agent_service.notify(item, skip_channel=skip_channel)
    except Exception:  # noqa: BLE001 - its bot was deleted, say: the feed still has it
        logger.exception("could not tell the person that '%s' stopped part-way", task["name"])
    events.emit("routine.failed", f"{task['name']}: {words}", level="error", agent_id=task["agent_id"], task_id=task["id"], run_id=run_id)


def _status(task: dict) -> dict:
    routine = bot_routines._materialize(task)
    return routine.setdefault("status", {})


def _count_skip(task: dict, kind: str) -> None:
    skipped = _status(task).setdefault("skipped", {})
    skipped[kind] = int(skipped.get(kind) or 0) + 1


def _note_outcome(task: dict, ok: bool, now: float) -> None:
    status = _status(task)
    week = datetime.fromtimestamp(now).strftime("%G-W%V")
    weekly = status.get("weekly") or {}
    if weekly.get("week") != week:
        weekly = {"week": week, "runs": 0, "failed": 0}
    weekly["runs"] += 1
    weekly["failed"] += 0 if ok else 1
    status["weekly"] = weekly
    status["failure_streak"] = 0 if ok else int(status.get("failure_streak") or 0) + 1
    if ok:
        status.pop("owner_notified", None)


# -- dispatch --------------------------------------------------------------------------------------

def _bot_busy(agent_id: str) -> bool:
    try:
        from services import chat_live
        return chat_live.agent_activity(agent_id) is not None
    except Exception:
        return False


def _model_runs_today(task_id: str, now: float) -> int:
    midnight = datetime.fromtimestamp(now).replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
    return sum(1 for r in task_service.list_runs(task_id)
               if r.get("model_ran") and (r.get("admitted_at") or r.get("started_at") or r.get("ran_at") or 0) >= midnight)


def _spawn(task: dict, source: str) -> None:
    """Hand a start to a bounded background worker."""
    from core import task_scheduler
    key = f"{task['id']}:{source}"
    if key in _inflight:
        return
    _inflight.add(key)
    if source == "schedule":
        _claiming.add(task["id"])

    async def go():
        slot = _StartSlot(_start_gate())
        try:
            if source != "schedule":
                # A retry, resume or event waits for the routine's current run to end. It holds no start slot while it
                # waits: the slots are for runs that are starting, and two waiting answers must not stop every other
                # routine in the app from starting.
                async with task_scheduler._lock(task["id"]):
                    pass
            if slot.gate.locked():
                await asyncio.sleep(random.uniform(0, START_JITTER_SECONDS))
            await slot.take()
            while source != "schedule" and task_scheduler._lock(task["id"]).locked():
                # A run took the routine's lock while this one waited for a slot (the jitter, or the other starts).
                # Start_run would hold the slot waiting behind it, so give the slot back and wait again.
                slot.release()
                async with task_scheduler._lock(task["id"]):
                    pass
                await slot.take()
            _slot.set(slot)  # copied into the run's own task by start_run, so execute() can release it
            started = await task_scheduler.start_run(task, source, wait=source != "schedule")
            if source == "resume" and started is False:
                from core import bot_routine_resume
                bot_routine_resume.refused(task, "the run could not start")
        except AdmissionDenied as exc:
            _count_skip(task, "admission")
            task_service._save_tasks()
            logger.info("routine %s not run: %s", task["id"], exc)
            carrying = source == "retry" and (_status(task).get("retry") or {}).get("resume")
            if source == "resume" or carrying:
                from core import bot_routine_resume
                if carrying:
                    _status(task).pop("retry", None)   # a retry of a resumed run counts against the cap like any run
                bot_routine_resume.refused(task, str(exc))
        except Exception:
            logger.exception("routine %s could not start", task["id"])
            if source == "resume":
                from core import bot_routine_resume
                bot_routine_resume.refused(task, "the app could not start the run")
        finally:
            slot.release()
            _inflight.discard(key)
            if source == "schedule":
                _claiming.discard(task["id"])

    asyncio.get_running_loop().create_task(go())


def _dispatch_scheduled(task: dict, now: float) -> None:
    from core import task_scheduler
    status = _status(task)
    config = bot_routines.config_of(task)
    tid, agent_id = task["id"], task["agent_id"]
    running = task_scheduler.run_in_progress(tid)
    if tid in _claiming or (f"{tid}:schedule" in _inflight and not running):
        return  # its worker is still starting, and will claim this occurrence
    # 1. overlap
    if running:
        if is_waiting(tid):
            cancel(tid, reason="superseded")
            return
        if config["overlap"] == "queue":
            if not status.get("queued"):
                status["queued"] = True
                task_service._save_tasks()
            return
        task_service._advance(task)
        _count_skip(task, "overlap")
        task_service._save_tasks()
        return
    status.pop("queued", None)
    # A bot that picks its model, with none it may use: every occurrence it misses joins the one that waits.
    from services import bot_model_choice, bot_model_holds, bot_model_turn
    waits = bot_model_holds.find(task_id=tid)
    if waits is not None or not bot_model_turn.can_start(agent_id):
        bot = agent_service.get(agent_id)
        missed = 1 + len(task_service._advance(task) or [])
        task_service._save_tasks()
        bot_model_holds.hold(bot, "routine", bot_model_choice.statuses(bot_model_choice.allowed(bot)),
                             owner=task_scope.owner_for(task), task_id=tid, title=task["name"], missed=missed,
                             **({} if waits else {"source": "reconnect"}))
        return
    # 4. usage limit
    wake = status.get("wake_at")
    if wake and now < wake:
        return
    if wake:
        status.pop("wake_at", None)
    endpoint = None if bot_model_choice.on(agent_service.get(agent_id)) else task_scheduler.task_endpoint_id(task)
    if endpoint:
        from services import bot_limit_resets
        until = bot_limit_resets.blocked_until(endpoint, now)
        if until is not None and until - now <= USAGE_PARK_WINDOW_SECONDS:
            status["wake_at"] = until + bot_schedules.LIMIT_RESET_DELAY_SECONDS
            task_service._save_tasks()
            return
    # 2. admission
    allowed, reason = agent_service.can_run(agent_id)
    if not allowed:
        task_service.skip_occurrence(tid, reason)
        _count_skip(task, "admission")
        task_service._save_tasks()
        return
    # 3. a busy bot: rechecked every 30 seconds, not on every tick
    if status.get("deferred_since") and now < status.get("recheck_at", 0):
        return
    if _bot_busy(agent_id):
        status["recheck_at"] = now + BUSY_RECHECK_SECONDS
        since = status.setdefault("deferred_since", now)
        if now - since >= BUSY_GIVE_UP_SECONDS:
            for key in ("deferred_since", "deferred_notified", "recheck_at"):
                status.pop(key, None)
            task_service.skip_occurrence(tid, "the bot stayed busy for an hour")
            _count_skip(task, "busy")
        elif now - since >= BUSY_NOTICE_SECONDS and not status.get("deferred_notified"):
            status["deferred_notified"] = True
            events.emit("routine.deferred", f"{task['name']} is waiting for the bot to finish what it is doing.",
                        level="warning", task_id=tid)
        task_service._save_tasks()
        return
    for key in ("deferred_since", "deferred_notified", "recheck_at"):
        status.pop(key, None)
    # 5. checks wait out the boot hold; the daily model-run cap
    if config["checks"]:
        if checks_module.boot_hold_left(now) > 0:
            status["held_until"] = now + checks_module.boot_hold_left(now)
            return
        status.pop("held_until", None)
        if _model_runs_today(tid, now) >= checks_module.MAX_MODEL_RUNS_PER_DAY:
            task_service.skip_occurrence(tid, f"it reached {checks_module.MAX_MODEL_RUNS_PER_DAY} runs for today")
            _count_skip(task, "run_limit")
            task_service._save_tasks()
            return
    _spawn(task, "schedule")


def resume_held(row: dict) -> bool:
    """One run of a routine that waited for a model, however many it missed. False when it is running just now."""
    from core import task_scheduler
    task = task_service.get_task(row["task_id"])
    if task is None or task_scheduler.run_in_progress(row["task_id"]):
        return task is None
    source = row.get("source") or "reconnect"
    if not task.get("routine"):   # an old goal, not yet a routine
        task_scheduler.start_in_background(task, "reconnect")
        return True
    status = _status(task)
    if source == "retry":
        status["retry"] = {**(row.get("retry") or {}), "at": _now()}
        task_service._save_tasks()
    elif source == "event":
        task_service._save_tasks()   # its events are still pending: the lane starts them now that nothing holds it
        return True
    _spawn(task, source)
    return True


def held_cancelled(row: dict) -> None:
    """The person gave the waiting run up. The schedule goes on."""
    task = task_service.get_task(row["task_id"])
    if task is None or not task.get("routine"):
        return
    if row.get("source") == "event":
        _status(task)["pending"] = []
    _count_skip(task, "model")
    task_service._save_tasks()


def _hold_run(task: dict, gone, source: str, retry: Optional[dict], session_id: Optional[str], keep: Optional[str]) -> None:
    """The run was claimed but could not start on any model its bot may use: nothing ran, and it waits."""
    from services import bot_model_holds
    if session_id and session_id != keep:
        _drop_session(session_id)
    task_service.drop_active_run(task["id"])
    again = source if source in ("retry", "resume", "event") else "reconnect"
    bot_model_holds.hold(gone.bot, "routine", gone.states, owner=task_scope.owner_for(task), task_id=task["id"],
                         title=task["name"], missed=1, source=again, **({"retry": retry} if retry else {}))


def not_started(task: dict, source: str, reason: str) -> None:
    """The scheduler refused a run before `execute` (it cannot reach a connector it needs: services/routine_access.py,
    services/task_needs.py). What would start it again on the next tick is settled here: its retry is spent, its events
    go back to waiting for the connector, and an answer it carried is told as not used."""
    task = task_service.get_task(task["id"]) or task
    status = _status(task)
    retry = status.pop("retry", None) if source == "retry" else None
    if source == "event":
        batch = status.pop("current_batch", None)
        for waiting in status.get("pending") or []:
            if batch and waiting.get("receipts") == batch.get("receipts"):
                waiting["started"] = False
        status["events_held"] = True
    from services import routine_access
    if (_access_paused(task) or routine_access._undeclared(task)) and routine_access.waits_as_retry(task, source) \
            and not (retry or {}).get("resume"):
        # A one-time routine's only run: it goes once the access check has cleared the pause and what it needs is there.
        status["retry"] = {"at": _now(), "first_at": _now(), "count": 0, "cause": "connector"}
    task_service._save_tasks()
    if source == "resume" or (retry or {}).get("resume"):
        from core import bot_routine_resume
        bot_routine_resume.refused(task, reason)


def _access_paused(task: dict) -> bool:
    """Paused until it can reach its connectors again (its sweep turns it back on)."""
    from services import routine_access
    return bool(task.get("access_paused") and routine_access.holds(task))


def _dispatch_retry(task: dict, now: float) -> None:
    status = _status(task)
    retry = status.get("retry")
    if not retry or now < retry["at"] or f"{task['id']}:retry" in _inflight or _access_paused(task):
        return
    from services import bot_model_holds, routine_access
    if retry.get("cause") == "connector" and routine_access._undeclared(task):
        return   # it was refused once and said so: it waits until what it needs is back
    if bot_model_holds.find(task_id=task["id"]):
        return   # waiting for a model: the run after it covers this retry too
    from core import task_scheduler
    if task_scheduler.run_in_progress(task["id"]):
        return
    if _bot_busy(task["agent_id"]):
        if now - retry.get("first_at", retry["at"]) >= BUSY_GIVE_UP_SECONDS:
            status.pop("retry", None)
            task_service._save_tasks()
        return
    _spawn(task, "retry")


def _dispatch_events(task: dict, now: float) -> None:
    from core import task_scheduler
    status = _status(task)
    pending = [p for p in status.get("pending") or [] if not p.get("started")]
    if not pending or task_scheduler.run_in_progress(task["id"]) or f"{task['id']}:event" in _inflight:
        return
    from core import bot_app_events
    state = bot_app_events.source_state(task["routine"].get("source"), task_scope.owner_for(task))
    if state == "gone":
        bot_routines.drop_events(task["routine"]["source"])
    if state != "on":   # the person's switch for events is the trigger's own: they wait while it is off
        return
    if _access_paused(task):
        return
    if status.get("events_held"):   # a run was refused once and said so: the next waits until what it needs is back
        from services import task_needs
        if task_needs.enabled() and task_needs.missing(task):
            return
        status.pop("events_held")
    if _bot_busy(task["agent_id"]):
        return
    from services import bot_model_holds
    if bot_model_holds.find(task_id=task["id"]):
        return   # waiting for a model
    pending[0]["started"] = True
    status["current_batch"] = pending[0]
    task_service._save_tasks()
    _spawn(task, "event")


def _refresh_reset_times(task: dict) -> None:
    """A limit-reset routine's next time follows the account's reset time."""
    schedule = bot_routines.config_of(task)["schedule"]
    if not schedule or schedule["kind"] != "limit_reset" or not task.get("enabled"):
        return
    wanted = task_service.routine_next(task, after=_now())
    # A time that has already passed is a due run: only a future or empty time moves.
    if wanted != task.get("next_run_at") and (task.get("next_run_at") is None or _future(task.get("next_run_at"))):
        task["next_run_at"] = wanted
        task_service._save_tasks()


def _future(stamp) -> bool:
    try:
        return datetime.fromisoformat(stamp).timestamp() > _now()
    except (TypeError, ValueError):
        return False


def _account() -> str:
    from core import accounts
    return accounts.effective_account()


async def tick(now: Optional[float] = None) -> None:
    """One pass of the Bots lane. Never waits on a run."""
    account_id = _account()
    if account_id not in _started_up:  # once per account per process (Multi-Account group 5)
        _started_up.add(account_id)
        _startup_runs()
    # Read the clock after the start-up pass: an answer it requeues is due "now", and a time read before it left that
    # resume waiting a whole tick, or for ever in a test with no next tick (routine-flake, 2026-12-02).
    now = _now() if now is None else now
    # A pass deciding 100 due routines at once held the loop for about 0.3 s: it gives way every TICK_SLICE.
    slice_started = time.perf_counter()
    for task in list(task_service.list_tasks()):
        if time.perf_counter() - slice_started > TICK_SLICE_SECONDS:
            await asyncio.sleep(0)
            slice_started = time.perf_counter()
        routine = task.get("routine")
        if not routine or not task.get("agent_id") or task.get("schedule_kind") == "card":
            continue
        try:
            if routine.get("kind") == "event":
                _dispatch_events(task, now)
                continue
            _refresh_reset_times(task)
            if (routine.get("status") or {}).get("resume"):
                from core import bot_routine_resume
                bot_routine_resume.sweep(task)
            _dispatch_retry(task, now)
            if task_service.is_due(task["id"]):
                _dispatch_scheduled(task, now)
        except Exception:
            logger.exception("routine %s: the lane could not handle it", task.get("id"))


def _requeue_answers() -> None:
    """After a restart: an answer the person gave that no run had finished with starts its resumed run again, whether
    or not that run ever became active. Anything older than a day is dropped, with a note in the thread."""
    from core import bot_routine_resume
    for task in list(task_service.list_tasks()):
        if not bot_routines.is_routine(task) or not task.get("routine"):
            continue
        bot_routine_resume.sweep(task)
        bot_routine_resume.requeue(task)


def _startup_runs() -> None:
    _requeue_answers()
    for task in list(task_service.list_tasks()):
        if not bot_routines.is_routine(task) or not task.get("enabled") or not task.get("routine"):
            continue
        config = bot_routines.config_of(task)
        status = _status(task)
        if config["run_on_startup"] and status.get("last_startup_launch") != LAUNCH_ID:
            status["last_startup_launch"] = LAUNCH_ID
            task_service._save_tasks()
            try:
                _spawn(task, "startup")
            except RuntimeError:
                pass


def recover(lost_tasks: list, stopped: Optional[dict] = None) -> int:
    """After a restart: a routine run that was cut off is requeued once.
    (A person's cancel is recorded as stopped, not lost, so it never lands
    here.) Returns how many were requeued. One that may already have acted outside Kairos is not: the person is told here, and
    `stopped` gets what it had used, by task id."""
    count = 0
    now = _now()
    for task in lost_tasks:
        if not bot_routines.is_routine(task) or not task.get("routine"):
            continue
        last = next(iter(task_service.list_runs(task["id"])), None) or {}
        from core import bot_routine_resume
        if bot_routine_resume.orphaned(task):   # an answer a resumed run had not finished with: once, never a loop
            came = bot_routine_resume.requeue(task)
            count += came in ("queued", "after")
            if came == "acted" and stopped is not None:
                stopped[task["id"]] = _status(task)["resume"]["used"]
            continue
        if (last.get("retry_count") or 0) >= 1 or last.get("trigger_type") in ("event", "resume"):
            continue
        if not task.get("enabled") and bot_routines.repeats(task) and last.get("source") != "manual":
            continue   # paused since that run began; a run the person started by hand is not the schedule's
        from services import task_recovery
        acted = task_recovery.cut_off(task["id"], last.get("started_at") or last.get("admitted_at") or 0) if task_recovery.guards_reruns() else []
        if acted:       # as after a usage limit (_finish_failed): the person decides
            if stopped is not None:
                stopped[task["id"]] = acted
            leave_to_person(task, f"{not_again('restart')} It had already used: {', '.join(acted[:5])}. {CHECK_FIRST}", last.get("id"),
                            task.get("deliver_to_channel"))     # that channel gets task_scheduler._report_lost
            continue
        _status(task)["retry"] = {"at": now, "first_at": now, "count": 1, "cause": "restart"}
        count += 1
    if count:
        task_service._save_tasks()
    return count


def start_up_state() -> None:
    """Fresh process: the boot hold and the startup-run launch stamp reset."""
    _started_up.clear()
    checks_module.reset_boot()


# -- composing the run -------------------------------------------------------------------------------

def _previous_report(task_id: str) -> str:
    for run in task_service.list_runs(task_id):
        if run.get("outcome") == "succeeded" and run.get("model_ran") and run.get("output") \
                and run.get("report_state") != "quiet":
            return str(run["output"])[:CONTINUITY_CHARS]
    return ""


def compose_prompt(task: dict, config: dict, *, source: str, retry: Optional[dict] = None,
                   findings: Optional[dict] = None, batch: Optional[dict] = None,
                   team_continuation: bool = False, multi_step: bool = False,
                   resume: Optional[dict] = None) -> tuple[str, bool]:
    """(prompt, tainted). The owner's instructions stay a separate trusted
    block; everything from outside (a previous report, check findings,
    events) is fenced and marks the turn."""
    parts = [f'[Scheduled routine "{task["name"]}" - do this now:]']
    if retry:
        parts.append(f"[This is an automatic retry after a problem ({retry.get('cause') or 'unknown'}). "
                     "Do not repeat work that already finished.]")
    parts.append(config["prompt"])
    tainted = False
    if task.get("taint"):   # its instructions were written by a turn that had read outside content (full_autonomy)
        tainted = True
    if config["continuity"]:
        previous = _previous_report(task["id"])
        if previous:
            parts.append(wrap_untrusted("the previous report from this routine", previous))
            tainted = True
    if findings:
        parts.append(wrap_untrusted("what the checks found", "\n".join(f"{k}: {v}" for k, v in findings.items())))
        tainted = True
    if batch:
        text = json.dumps(batch["events"], ensure_ascii=False, default=str)[:48000]
        parts.append(wrap_untrusted("app event data", text))
        tainted = True
    if resume:
        # The earlier part of this run is the bot's own output, so it is fenced like any outside text. The answer is the
        # owner's own, arriving through the inbox's answer path.
        parts.append("[This run picks up earlier work. You asked the person a question and they have answered. "
                     "Carry on from where you stopped; do not start over.]")
        parts.append(wrap_untrusted("your earlier work and question in this run", resume.get("worked") or resume.get("question") or ""))
        parts.append("[The person's answer:]\n" + (resume.get("answer") or ""))
        tainted = True
    if config["attachments"]:
        from core import attachments
        names = [(attachments.staged_file_info(a) or ("", a))[1] for a in config["attachments"]]
        parts.append("[Attached files: " + ", ".join(names) + "]")
    if config["access"] == "read-and-draft":
        parts.append("[Access: read and draft only. You may read and you may save drafts. You may not send, post, "
                     "change or delete anything outside drafts.]")
    if team_continuation:
        parts.append(f"[If nothing is new, reply with exactly {QUIET_REPLY}. After sending an assignment, "
                     "end your turn so Kairos can continue it when the result arrives. Report any deferred work.]")
    elif multi_step:
        from core import bot_routine_steps
        parts.append(bot_routine_steps.MULTI_STEP_RULES)
    else:
        parts.append(f"[If nothing is new, reply with exactly {QUIET_REPLY}. If you need the person to decide something, "
                     "make your last line start with Needs input:]")
    return "\n\n".join(parts), tainted


def _is_quiet(reply: str) -> bool:
    stripped = (reply or "").strip()
    if not stripped:
        return False
    last = [line for line in stripped.splitlines() if line.strip()][-1].strip().strip("*_`. ").upper()
    return last == QUIET_REPLY or is_silent(reply)


def _needs_input(reply: str) -> bool:
    lines = [line for line in (reply or "").strip().splitlines() if line.strip()]
    return bool(lines) and lines[-1].strip().lower().startswith("needs input:")


def _hidden_session(task: dict, config: dict, run_id: Optional[str]) -> Optional[str]:
    """The unattended conversation this run happens in: not the bot's main
    thread, marked as opened by a routine."""
    from core.session_manager import session_manager
    agent = agent_service.get(task["agent_id"])
    if agent is None:
        return None
    owner = task_scope.owner_for(task)
    session = session_manager.create_session(f'{task["name"]} · {datetime.fromtimestamp(_now()).strftime("%b %d")}',
                                             owner_user=owner)
    from services import bot_threads
    bot_threads.model_for_work(session["id"], agent)
    agent_service.make_agent_chat(session["id"], agent, attended=False)
    session_manager.set_thread(session["id"], opened_by="routine", routine_run_id=run_id, title_source="machine")
    return session["id"]


def _drop_session(session_id: Optional[str]) -> None:
    if not session_id:
        return
    try:
        from core.session_manager import session_manager
        session_manager.delete_session(session_id)
    except Exception:
        logger.exception("could not remove a quiet routine's hidden conversation")


# -- results ---------------------------------------------------------------------------------------------

def _destination(config: dict) -> Optional[str]:
    return config.get("results_thread_id") or config.get("source_thread_id")


def _post(task: dict, config: dict, run_id: Optional[str], text: str, state: str, trigger: str,
          resume: bool = False) -> tuple[Optional[str], Optional[str]]:
    """Post once to the destination with automation attribution. Returns the
    destination thread id (None when the result went to the inbox) and the inbox report's id."""
    attribution = {"routine_id": task["id"], "routine_name": task["name"], "run_id": run_id, "trigger": trigger,
                   "state": state}
    thread = _destination(config)
    if thread:
        from core.session_manager import session_manager
        if session_manager.get_session(thread) is not None:
            session_manager.append_message(thread, "assistant", text[:POST_BOUND], extra={"automation": attribution})
            return thread, None
    agent = agent_service.get(task["agent_id"])
    if agent is not None and state != "recovered":
        # Only a plain report merges into the routine's unopened one. A failure or a "needs your input" always gets its
        # own row and its own announcement, so it never overwrites a finding and is never silent.
        item = agent_service.add_item(agent["id"], "report", task["name"], text[:POST_BOUND],
                                      routine_id=task["id"] if state == "report" else None, problem=state == "failed")
        if resume:   # the person's answer to this item resumes the run (core/bot_routine_resume.py)
            item["resume"] = {"task_id": task["id"], "run_id": run_id}
            agent_service._save_inbox()
        if item.get("run_count", 1) == 1:   # a later run of the same routine updates its open report quietly
            # The routine's own channel delivery (task_scheduler._deliver, below) already sends the full result
            # there: the bot's channel message must not repeat it on the same channel.
            # Skipped only when that delivery will really send: a successful, non-quiet run (_finish_ok). A failure
            # is never delivered to the task's channel by _deliver, so it keeps the bot's channel message.
            agent_service.notify(item, skip_channel=task.get("deliver_to_channel") if state in ("report", "needs_you") else None)
        return None, item["id"]
    return None, None


async def _deliver_result(task: dict, config: dict, run_id: Optional[str], reply: str, state: str, trigger: str,
                          resume: bool = False) -> dict:
    """Where the result goes: a registered sink (the brief), else the
    destination thread or the inbox. Returns fields for the run record."""
    status = _status(task)
    if status.get("last_posted_run") == run_id and run_id:
        return {}
    status["last_posted_run"] = run_id
    status.pop("sink_missed", None)
    if config["deliver"] != "normal":
        payload = {"routine_id": task["id"], "routine_name": task["name"], "bot_id": task["agent_id"], "run_id": run_id,
                   "text": reply, "state": state, "trigger": trigger, "owner": task_scope.owner_for(task)}
        if await checks_module.deliver(config["deliver"], payload):
            return {"report_state": "sink", "destination": config["deliver"]}
        status["sink_missed"] = True
    destination, report_id = _post(task, config, run_id, reply, state, trigger, resume)
    # A failure's own report is named to the incident feed, so one failure is announced once (_report_incident).
    return {"report_state": "posted", "destination": destination, **({"report_id": report_id} if state == "failed" else {})}


# -- the run itself ----------------------------------------------------------------------------------------

async def _guarded(work: asyncio.Future, task_id: str, timeout_minutes: Optional[int]):
    """Await the model work. The timeout counts active time only."""
    state = _active[task_id]
    try:
        while not work.done():
            await asyncio.wait({work}, timeout=WATCH_POLL_SECONDS)
            if timeout_minutes and not work.done() and active_seconds(state) >= timeout_minutes * 60:
                work.cancel()
                await asyncio.gather(work, return_exceptions=True)
                raise RunTimeout(f"The routine ran past its {timeout_minutes}-minute limit.")
        return work.result()
    except asyncio.CancelledError:
        work.cancel()
        await asyncio.gather(work, return_exceptions=True)
        raise


async def execute(task: dict, source: str) -> None:
    """Run one routine occurrence. Called by task_scheduler once the run is
    admitted, bound to its owner and holding the task's lock; the run record
    already exists."""
    from core import task_scheduler
    task = task_service.get_task(task["id"]) or task
    config = bot_routines.config_of(task)
    status = _status(task)
    edition = bot_routines.revision_of(task)   # which edit of the routine this run is of
    tid = task["id"]
    if source == "schedule":
        _claiming.discard(tid)  # claimed: a later occurrence meets the overlap rules again
    batch = status.pop("current_batch", None) if source == "event" else None
    retry = status.pop("retry", None) if source == "retry" else None
    resume = None
    if source == "resume" or (retry and retry.get("resume")):
        held = status.get("resume")
        resume = held if held and held.get("answer") and not held.get("failed") else None
        if resume is not None:
            resume["ran_at"] = time.time()
    trigger = {"schedule": "schedule", "manual": "manual", "startup": "startup", "retry": "retry",
               "event": "event", "resume": "resume"}.get(source, source)
    live = task_service.get_task(tid) or task
    due = live.get("run_for")
    if trigger == "schedule" and due:
        try:
            if _now() - datetime.fromisoformat(due).timestamp() > LATE_SECONDS:
                trigger = "catch-up"
        except ValueError:
            pass
    run_id = live.get("active_run_id")
    fields = {"trigger_type": trigger, "routine_id": tid, "seen": False, "model_ran": False}
    if retry:
        fields.update(retry_cause=retry.get("cause"), retry_count=retry.get("count", 1))
    if batch:
        fields["event_ref"] = (batch.get("receipts") or [None])[0]
        if batch.get("results_thread_id"):
            config["results_thread_id"] = batch["results_thread_id"]
    task_service.update_active_run(tid, **fields)
    task_service._save_tasks()
    if resume is not None:
        await task_service.landed()
    started = _now()
    context = {"routine_id": tid, "run_id": run_id, "bot_id": task["agent_id"], "owner": task_scope.owner_for(task),
               "access": config["access"], "unattended": True, "trigger": trigger, "active": True}
    token = _current.set(context)
    _active[tid] = {"started": started, "waited": 0.0, "waiting_since": None, "answer_id": (resume or {}).get("answer_id")}
    session_id = None
    held_for_model = False
    from core import bot_routine_resume
    from services import bot_model_holds
    try:
        findings = None
        check_revisions: dict = {}
        # A routine that delivers to a sink (the front-desk brief) is driven by its checks, so
        # "Check now" runs them too; other routines skip checks when started by hand.
        if config["checks"] and (source in ("schedule", "retry", "startup", "reconnect") or
                                 (source == "manual" and checks_module.has_sink(config["deliver"]))):
            start_finished()  # checks wait on mail, calendars and the like, not on this loop: no start slot held
            from core import host_features
            # Token §2: only a scheduled occurrence may be skipped as unchanged; a person's "Check now" always runs.
            known = status.get("check_state") or {}
            if status.get("check_edition") != edition:   # edited since, also while its last run was working
                known = checks_module.forget_checkpoint(known)
            round_ = await checks_module.run_checks(tid, task["agent_id"], context["owner"], config["checks"], known,
                                                    skip_unchanged=(source != "manual" and
                                                                    host_features.enabled("scheduled_check_skip")))
            status["check_state"] = round_.state
            status["check_trouble"] = round_.trouble
            task_service._save_tasks()
            if not round_.changed:
                note = ("Checks are backing off after a problem." if round_.errors or round_.skipped_backoff and
                        not round_.ran else None)
                if round_.skip_reason:
                    task_service.update_active_run(tid, skip_reason=round_.skip_reason)
                task_service.update_active_run(tid, check_note=note, report_state="quiet", summary=QUIET_REPLY)
                _note_outcome(task, True, _now())
                task_service.record_run(tid, output=QUIET_REPLY)
                events.emit("task.run", f"{task['name']}: nothing new", task_id=tid)
                return
            findings = round_.summaries
            check_revisions = round_.revisions
        agent = agent_service.get(task["agent_id"])
        if agent is None:
            raise ValueError("its bot was deleted")
        from core import bot_routine_resume
        session_id = bot_routine_resume.thread_for(resume, run_id) or _hidden_session(task, config, run_id)
        task_service.update_active_run(tid, execution_thread_id=session_id, model_ran=True)
        from services.content_studio import team as studio_team
        coordinator = bool(session_id and config["access"] == "normal" and studio_team.is_producer(task["agent_id"]))
        multi_step = bool(config["multi_step"]) and not coordinator
        prompt, tainted = compose_prompt(task, config, source=source, retry=retry, findings=findings, batch=batch,
                                         team_continuation=coordinator and studio_team.without_prompts(task["agent_id"], True),
                                         multi_step=multi_step, resume=resume)
        taint = "routine outside content" if tainted else False
        brain = (task_scheduler._task_brain(task, session_id=session_id) if coordinator
                 else task_scheduler._task_brain(task))
        reply = ""
        handoffs = False
        outcome: dict = {}
        try:
            await brain.connect()
            if tainted and hasattr(brain, "pending_reference_taint"):
                brain.pending_reference_taint = "routine outside content"
            if session_id:
                from core.session_manager import session_manager
                session_manager.append_message(session_id, "user", prompt)
            await agent_service.aprefetch_context(agent["id"])   # the notebook is read off the loop, just before the prompt
            full = agent_service.run_prompt(agent, prompt, goal={**task, "report_when": config["report_when"]})
            from core import file_checkpoints
            async with file_checkpoints.around_turn(f"task:{tid}", bot=True):
                if not multi_step:
                    start_finished()   # a stepped run frees its start slot as its first step's model call begins
                if multi_step:
                    from core import bot_routine_steps
                    outcome = await bot_routine_steps.run_steps(task, config, brain, full, context["owner"], session_id, taint)
                    reply = outcome["reply"]
                    task_service.update_active_run(tid, steps=outcome["steps"])
                else:
                    work = asyncio.ensure_future(task_scheduler.complete(brain, full, task, "goal"))
                    reply = await _guarded(work, tid, config["timeout_minutes"])
        finally:
            if coordinator:
                from services.agent_handoff import close_batch
                handoffs = close_batch(task["agent_id"], session_id=session_id)
            await brain.disconnect()
        await _busy_phase()  # never while being stopped: a cancel goes straight to the clean-up below
        await _finish_ok(task, config, run_id, reply, session_id, trigger, source, keep_thread=handoffs,
                         worked=outcome.get("worked") or "", steps=outcome.get("steps"), resume=resume)
        # Token §2: the checkpoint moves only after the run it warranted succeeded and its result reached the sink it was
        # for: findings handed out again because the brief never got them are not "unchanged".
        if check_revisions and not status.pop("sink_missed", None):
            status["check_state"] = checks_module.checkpoint(status.get("check_state") or {}, check_revisions)
            status["check_edition"] = edition
            task_service._save_tasks()
        session_id = None
    except asyncio.CancelledError:
        from core import bot_routine_resume
        why = _stop_reasons.pop(run_id, None)
        if why == "user":   # only a person's stop spends the answer
            bot_routine_resume.cancelled(task, resume)
        elif why == "superseded" and resume is not None:   # the next occurrence took over: the answer goes again after it
            bot_routine_resume.requeue(task_service.get_task(tid) or task, crashed=False)
        raise
    except bot_model_holds.ModelsUnavailable as gone:
        held_for_model = True
        _hold_run(task, gone, source, retry, session_id, bot_routine_resume.thread_for(resume, run_id))
    except Exception as error:
        await _busy_phase()
        await _finish_failed(task, config, run_id, error, source, retry, session_id, resume)
    finally:
        _stop_reasons.pop(run_id, None)
        from core import bot_routine_resume
        bot_routine_resume.after_retry(task_service.get_task(tid) or task)
        start_finished()
        _active.pop(tid, None)
        _current.reset(token)
        context["active"] = False
        _notify_end(tid, run_id, "finished")
        if batch is not None and held_for_model:
            batch["started"] = False   # its events wait with it
            task_service._save_tasks()
        elif batch is not None:
            for receipt in batch.get("receipts") or []:
                try:
                    from core import bot_app_events
                    bot_app_events.settle(receipt)
                except Exception:
                    pass  # absent until unit U4 lands; its sweep also settles
            status2 = _status(task_service.get_task(tid) or task)
            status2["pending"] = [p for p in status2.get("pending") or [] if p is not batch and p.get("receipts") != batch.get("receipts")]
            task_service._save_tasks()


async def _finish_ok(task: dict, config: dict, run_id: Optional[str], reply: str, session_id: Optional[str],
                     trigger: str, source: str, *, keep_thread: bool = False, worked: str = "",
                     steps: Optional[int] = None, resume: Optional[dict] = None) -> None:
    tid = task["id"]
    status = _status(task)
    from core import bot_routine_resume
    bot_routine_resume.used(task, resume)   # the run that carried the person's answer finished: it has done its job
    recovered = int(status.get("failure_streak") or 0) > 0
    quiet = _is_quiet(reply)
    needs_input = _needs_input(reply)
    if session_id:
        from core.session_manager import session_manager
        session_manager.append_message(session_id, "assistant", reply)
    fields: dict = {"summary": " ".join((reply or "").split())[:280] or None}
    if quiet:
        fields["report_state"] = "quiet"
        if session_id and not recovered and not keep_thread:
            _drop_session(session_id)
            fields["execution_thread_id"] = None
    elif needs_input:
        fields["attention"] = "needs_you"
        fields.update(await _deliver_result(task, config, run_id, reply, "needs_you", trigger, resume=True))
        bot_routine_resume.remember(task, run_id, session_id, _destination(config), reply, worked or reply, steps)
        events.emit("routine.needs_input", f"{task['name']} needs your input.", level="warning", task_id=tid)
    else:
        bot_routine_resume.superseded(task)   # a later run that finished: an older, unanswered question cannot resume
        fields.update(await _deliver_result(task, config, run_id, reply, "report", trigger))
    if recovered and quiet:
        when = datetime.fromtimestamp(_now()).strftime("%H:%M")
        _post(task, config, run_id, f"Recovered: {task['name']} finished OK at {when}.", "recovered", trigger)
    task_service.update_active_run(tid, **fields)
    _note_outcome(task, True, _now())
    from core import task_scheduler
    delivery_id = task_scheduler._deliver(task, reply) if not quiet else None
    task_service.record_run(tid, output=reply, delivery_id=delivery_id)
    events.emit("task.run", f'Ran "{task["name"]}"', task_id=tid)


async def _finish_failed(task: dict, config: dict, run_id: Optional[str], error: Exception, source: str,
                         retry: Optional[dict], session_id: Optional[str] = None,
                         resume: Optional[dict] = None) -> None:
    tid = task["id"]
    status = _status(task)
    klass, cause = classify_failure(error)
    message = (str(error) or type(error).__name__)[:bot_routines.ERROR_BOUND]
    now = _now()
    fields: dict = {"retry_cause": cause}
    pending = status.get("retry")   # a retry already waiting is not this run's
    first = True   # whether the owner has been told about this cause since a run last completed
    acted = []
    if klass == "retry" or cause == "usage_limit":   # whatever would run it again by itself: a limit, or a connection that dropped
        from services import task_recovery
        acted = task_recovery.beyond_reading(tid, (_active.get(tid) or {}).get("started") or 0)
    if acted:   # it could post, send or share the same thing twice with nobody watching: the person decides
        fields["attention"] = "needs_you"
        message = f"{not_again(cause)} It had already used: {', '.join(acted[:5])}. Check what it did, then run it again by hand if you want."
    elif klass == "owner":
        reset = None
        if cause == "usage_limit":
            from core import task_scheduler
            from services import bot_limit_resets
            endpoint = task_scheduler.task_endpoint_id(task)
            reset = bot_limit_resets.blocked_until(endpoint, now) if endpoint else None
        if reset is not None and reset - now <= USAGE_PARK_WINDOW_SECONDS:
            status["retry"] = {"at": reset + bot_schedules.LIMIT_RESET_DELAY_SECONDS, "first_at": now, "count": 0,
                               "cause": "usage_limit"}
            message = "Paused until your usage limit resets, then it runs again."
            notified = status.setdefault("owner_notified", {})
            first = not notified.get("parked:" + cause)
            notified["parked:" + cause] = now
        else:
            fields["attention"] = "needs_you"
            notified = status.setdefault("owner_notified", {})
            first = not notified.get(cause)
            if not notified.get(cause):
                notified[cause] = now
                events.emit("routine.needs_you", f"{task['name']} could not run: {message}", level="warning", task_id=tid)
    elif klass == "retry" and not (retry and retry.get("count", 0) >= 1) and source != "retry":
        delay = RATE_LIMIT_DELAY_SECONDS if cause == "rate_limit" else RETRY_DELAY_SECONDS
        status["retry"] = {"at": now + delay, "first_at": now, "count": 1, "cause": cause}
    else:
        fields["attention"] = "failed"
    if resume is not None:
        if status.get("retry") is not None and status.get("retry") is not pending:
            status["retry"]["resume"] = True   # the retry this failure just scheduled carries the answer
        else:
            resume["failed"] = True            # nothing will retry it: the answer is spent, and the slot is free again
    task_service.update_active_run(tid, **fields)
    _note_outcome(task, False, now)
    final = fields.get("attention") is not None
    report_id = None
    if final:
        worked = getattr(error, "worked", "")
        text = f'{task["name"]} could not finish: {message}'
        if worked:   # a stepped run that stopped part-way still reports what its finished steps did
            text += "\n\nWhat it did before it stopped:\n" + worked
        report_id = (await _deliver_result(task, config, run_id, text, "failed",
                                           "retry" if source == "retry" else source)).get("report_id")
    task_service.record_run(tid, output="", error=message)
    events.emit("task.failed", f'{task["name"]} failed: {message}', level="error", task_id=tid)
    logger.warning("routine '%s' (%s) failed (%s): %s", task["name"], tid, cause, message)
    _report_incident(task, run_id, session_id, klass, cause, final, first, getattr(error, "stopped_at_step", None),
                     capped=type(error).__name__ == "SpendCap", acted=bool(acted), report_id=report_id)


def _report_incident(task: dict, run_id: Optional[str], session_id: Optional[str], klass: str, cause: str,
                     final: bool, first: bool = True, step: Optional[int] = None, capped: bool = False,
                     acted: bool = False, report_id: Optional[str] = None) -> None:
    """Tell the incident feed (services/bot_incidents.py) about a run that did not finish. A run that failed for good
    (after its retry) is `routine.failed`; one that could not go on for a reason that is the owner's to fix (signed
    out, no credit, no model, a usage limit that parks it) is `bot.turn.could_not_start`, filed once per cause until a
    run completes (`first`), so a signed-out routine on a short cycle is one incident, not one a run. A run still
    waiting for its one retry says nothing yet. A failure part-way through a stepped run says which step it stopped
    at. The words are coarse: the raw error stays in the run record. report_id: the inbox report that already tells the
    person about this failure, so the incident is kept without a second notification."""
    mid = f" It stopped at step {step}." if step and step > 1 else ""
    if acted:
        events.emit("routine.failed", f"{task['name']}: {not_again(cause)}{mid}", level="error",
                    agent_id=task["agent_id"], session_id=session_id, task_id=task["id"], run_id=run_id, report_id=report_id)
    elif klass == "owner":
        if not first:
            return
        why = {"signed_out": "It is signed out", "credits": "Its model account has no credit",
               "usage_limit": "A usage limit stopped it", "setup": "Its model is not set up"}.get(cause, "It could not run")
        events.emit("bot.turn.could_not_start", f'{task["name"]}: {why}{"." + mid if mid else ", so the run could not start."}',
                    level="warn",
                    agent_id=task["agent_id"], session_id=session_id, task_id=task["id"], run_id=run_id, report_id=report_id)
    elif final:
        what = "stopped because its spending cap was reached." if capped else "failed after its retries."
        events.emit("routine.failed", f'{task["name"]} {what}{mid}', level="error",
                    agent_id=task["agent_id"], session_id=session_id, task_id=task["id"], run_id=run_id, report_id=report_id)
