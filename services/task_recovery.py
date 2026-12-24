"""Unattended runs that fail, are missed or overlap: say why, retry safely, catch up once, keep the work so far (2.4.0,
a user's field report; host feature `task_run_recovery`).

Plain scheduled tasks only: routines (core/bot_routine_runner.py) and board cards (services/task_service.py) have their
own classed failures and retries.

- Why a run failed: `classify` names the cause (sign-in, usage limit, network, model removed, other) with what to do,
  and both go on the run record (`failure_cause`, `failure_advice`).
- Work so far: the failed run's steps (tools used, files changed, actions outside Kairos) from its own timeline
  (core/bot_assignments.py evidence) are kept on the run record as `partial`.
- Retry safely: a network or usage-limit failure is tried again after a wait (RETRY_WAITS, at most MAX_RETRIES times),
  but never when the failed run already did something outside Kairos (a send, a post, a deletion): a retry could do it
  twice, so the owner is told instead. A retry's prompt names what the failed run did, so it checks before redoing.
- Missed runs: an occurrence missed while Kairos was off is not just skipped: one catch-up run goes now (one for the
  whole gap, never a backlog), saying when it was due. One that came due while the task was still running is queued
  to run right after it, instead of skipped.
- A run that will not be retried tells the owner once (services/field_alerts.py).
"""
from __future__ import annotations

import logging
import time
from datetime import datetime
from typing import Optional

logger = logging.getLogger(__name__)

FEATURE = "task_run_recovery"
MAX_RETRIES = 3
RETRY_WAITS = {"network": (300, 900, 2700), "usage_limit": (1800, 3600, 7200)}
NOTE_ITEMS = 20

CAUSES = {
    "sign_in": ("sign in", "signed out", "log in", "login", "unauthorized", "unauthorised", "401", "authentication",
                "token expired", "expired token", "invalid api key", "invalid_api_key", "credentials", "not logged in"),
    "usage_limit": ("usage limit", "rate limit", "rate_limit", "429", "quota", "limit reached", "too many requests",
                    "overloaded", "credit balance", "out of credits", "limit resets", "hit your limit"),
    "network": ("timed out", "timeout", "connection", "network", "unreachable", "502", "503", "504",
                "temporarily unavailable", "dns", "reset by peer", "eof occurred"),
    "model_missing": ("has been removed", "pick another on", "model not found", "unknown model"),
}
ADVICE = {
    "sign_in": "The model's sign-in has run out. Sign in again in Settings > Models; the task then runs as scheduled.",
    "usage_limit": "The model's usage limit was reached. Kairos tries again later; nothing else is needed unless it "
                   "keeps failing.",
    "network": "The connection failed. Kairos tries again shortly.",
    "model_missing": "The model this task runs on was removed. Pick another on the task.",
    "outside_actions": "The run stopped after doing something outside Kairos, so it was not retried: a retry could do "
                       "it twice. Check what it did, then use Run now if more is needed.",
    "other": "Open the run on the Automations tab to see the error, then use Run now once it is fixed.",
}

# The Automation sheet's cause card heading (Designs/Field reports/spec.md, section 3).
HEADINGS = {
    "sign_in": "The model's sign-in ran out",
    "usage_limit": "The model's usage limit was reached",
    "network": "The connection failed",
    "model_missing": "The model it runs on was removed",
    "other": "The run stopped with an error",
}


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def plain(task: dict) -> bool:
    return bool(task) and not task.get("agent_id") and not task.get("routine") and task.get("schedule_kind") != "card"


def classify(error) -> str:
    text = str(error or "").lower()
    for cause, words in CAUSES.items():
        if any(word in text for word in words):
            return cause
    return "other"


def _steps(run_id: Optional[str]) -> dict:
    if not run_id:
        return {}
    try:
        from core import bot_assignments
        proof = bot_assignments.evidence(run_id)
    except Exception:  # noqa: BLE001 - no timeline: nothing known, not guessed
        logger.exception("could not read a failed run's steps")
        return {}
    return {key: list(proof.get(key) or [])[:NOTE_ITEMS] for key in ("tools", "files_changed", "outward_actions")}


def on_failure(task_id: str, error) -> Optional[dict]:
    """A plain task's run failed: classify it, keep its steps, plan a safe retry or tell the owner. Returns what was
    decided (also written onto the run record through run_extra). None when this does not apply."""
    from services.task_service import task_service
    task = task_service._tasks.get(task_id)
    if not enabled() or not plain(task):
        return None
    cause = classify(error)
    steps = _steps(task.get("run_id"))
    outward = steps.get("outward_actions") or []
    count = int(task.get("retry_count") or 0)
    waits = RETRY_WAITS.get(cause)
    decided = {"failure_cause": cause, "failure_heading": HEADINGS.get(cause, HEADINGS["other"]),
               "failure_advice": ADVICE[cause], "partial": steps}
    sent = task.pop("sent_check", None) if outward else None
    if outward and sent and sent.get("state") == "none_sent" and waits and count < MAX_RETRIES:
        # Every outside action was an email send and Gmail's Sent folder holds nothing from this run (services/sent_check.py):
        # the email never went out, so the retry may go.
        outward = []
        steps = {**steps, "sent_check": "Gmail Sent held nothing from the failed run, so no email went out."}
        decided["partial"] = steps
    elif outward and sent and sent.get("state") == "sent":
        decided.update(failure_advice="The run failed after it sent email: Gmail Sent shows it went out, so it was not "
                                      "retried and nothing was sent twice. Check Sent, then use Run now if more is needed.",
                       retry="no: Gmail Sent shows the email already went out")
    if outward:
        if "retry" not in decided:
            decided.update(failure_advice=ADVICE["outside_actions"], retry="no: it already acted outside Kairos")
    elif waits and count < MAX_RETRIES:
        wait = waits[min(count, len(waits) - 1)]
        if cause == "usage_limit":
            # Retry just after the limit's reset when it is known (services/limit_watch.py, limit_watch).
            from services import limit_watch
            wait = limit_watch.retry_wait(task) or wait
        task.update(retry_at=time.time() + wait, retry_count=count + 1, retry_cause=cause,
                    retry_note=_retry_note(cause, steps, count + 1))
        decided["retry"] = f"in {round(wait / 60)} minutes (try {count + 1} of {MAX_RETRIES})"
        decided["retry_plan"] = {"at": task["retry_at"], "try": count + 1, "of": MAX_RETRIES}
    else:
        decided["retry"] = "no"
    task["run_extra"] = {**(task.get("run_extra") or {}), **decided}
    if not decided["retry"].startswith("in "):
        task.pop("retry_at", None)
        task.pop("retry_count", None)
        from services import field_alerts
        field_alerts.tell_owner_soon(f"task-failed:{task_id}:{task.get('run_id') or time.time()}",
                                     f"Kairos: the scheduled task \"{str(task.get('name'))[:80]}\" failed "
                                     f"({cause.replace('_', ' ')}). {decided['failure_advice']}")
    return decided


def cancel_retry(task_id: str) -> bool:
    """The person's Don't retry: the planned retry is dropped. False when none was planned."""
    from services.task_service import task_service
    task = task_service._tasks.get(task_id)
    if task is None or not task.get("retry_at"):
        return False
    for key in ("retry_at", "retry_count", "retry_cause", "retry_note"):
        task.pop(key, None)
    task_service._save_tasks()
    return True


def on_success(task_id: str) -> None:
    from services.task_service import task_service
    task = task_service._tasks.get(task_id)
    if task is not None:
        for key in ("retry_at", "retry_count", "retry_cause", "retry_note"):
            task.pop(key, None)


def _retry_note(cause: str, steps: dict, attempt: int) -> str:
    did = []
    if steps.get("sent_check"):
        did.append(steps["sent_check"])
    if steps.get("tools"):
        did.append("Tools it used: " + ", ".join(str(t)[:80] for t in steps["tools"]))
    if steps.get("files_changed"):
        did.append("Files it changed: " + "; ".join(str(f)[:200] for f in steps["files_changed"]))
    lines = "\n".join(did) or "Nothing was recorded before it stopped."
    from core import untrusted
    return (f"\n\n---\nThis is try {attempt} of a run of this task that failed ({cause.replace('_', ' ')}). Check what "
            "the failed run already did before redoing anything, and do not repeat finished steps.\n"
            + untrusted.wrap_untrusted("the failed run's recorded steps", lines))


def due_retries(now: Optional[float] = None) -> list[dict]:
    if not enabled():
        return []
    from services.task_service import task_service
    now = time.time() if now is None else now
    return [task for task in list(task_service._tasks.values())
            if plain(task) and task.get("enabled", True) and task.get("retry_at") and task["retry_at"] <= now]


def retry_run(task: dict) -> dict:
    """The task as its retry runs: the note in its prompt, the turn marked (the note quotes recorded steps)."""
    from services.task_service import task_service
    stored = task_service._tasks.get(task["id"])
    if stored is not None:
        stored.pop("retry_at", None)   # taken: a second pass does not start it again
    return {**task, "resume_note": task.get("retry_note") or "", "taint": task.get("taint") or "an earlier run's steps"}


def retry_later(task_id: str, wait: float = 60) -> None:
    from services.task_service import task_service
    stored = task_service._tasks.get(task_id)
    if stored is not None and stored.get("retry_count"):
        stored["retry_at"] = time.time() + wait


def catch_up(task: dict) -> Optional[dict]:
    """An occurrence missed while Kairos was off: one catch-up run now (the missed receipt is already written)."""
    if not enabled() or not plain(task):
        return None
    due = task.get("next_run_at") or ""
    try:
        when = datetime.fromisoformat(due).strftime("%Y-%m-%d %H:%M") if due else "earlier"
    except ValueError:
        when = "earlier"
    note = (f"\n\n---\nThis run was due at {when} and was missed because Kairos was not running then. It is run once "
            "now to catch up. Say in your reply that it ran late.")
    return {**task, "resume_note": (task.get("resume_note") or "") + note}


_queued: set[str] = set()


def queue_after_current(task: dict) -> bool:
    """An occurrence that came due while this task was still running: one run queued behind it."""
    if not enabled() or not plain(task) or task["id"] in _queued:
        return False
    _queued.add(task["id"])
    note = "\n\n---\nThis run was due while the previous run of this task was still going, so it runs right after it."
    from core import task_scheduler

    async def later():
        try:
            return await task_scheduler.start_run({**task, "resume_note": note}, "queued", wait=True)
        finally:
            _queued.discard(task["id"])
    try:
        import asyncio
        asyncio.get_running_loop().create_task(later())
    except RuntimeError:
        _queued.discard(task["id"])
        return False
    return True
