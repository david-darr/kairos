"""Sign-in expiry and usage limits for scheduled work: warn early, then alert, re-run after the reset, never repeat
work already done (2.4.0, a user's field report; host feature `limit_watch`).

Before: a scheduled task found out its model's sign-in had run out, or its usage limit was reached, when the run
failed, overnight, and nobody heard until morning; the occurrence was simply lost.

- Warn early: every SWEEP_SECONDS the model connections that enabled scheduled work runs on are looked at (the usage
  windows services/bot_limit_resets.py already reads, and the CLI sign-in Kairos already reads). At NEAR or more of a
  window the owner is told once per window ("may pause until ..."); once blocked, or signed out, told once again.
- Hold, then re-run after the reset: a plain task due while its connection is blocked does not start (it would only
  fail). Its occurrence is recorded as held, and it runs once, AFTER_RESET seconds after the reset, saying so. A run
  that failed on a usage limit (services/task_recovery.py) is retried at the reset, not after a fixed wait.
- Never repeat work already done: a held run did nothing; a failed one is retried with the steps it already took named
  (task_recovery's note), and never when it already acted outside Kairos.

Readings are what Kairos already keeps; no provider is asked more often than the usage rings ask.
"""
from __future__ import annotations

import logging
import time
from datetime import datetime
from typing import Optional

logger = logging.getLogger(__name__)

FEATURE = "limit_watch"
SWEEP_SECONDS = 600
AFTER_RESET = 60
_last_sweep: dict[str, float] = {}


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _endpoint(task: dict) -> Optional[str]:
    from core import task_scheduler
    try:
        from services import bot_model_choice
        from services.agent_service import agent_service
        if task.get("agent_id") and bot_model_choice.on(agent_service.get(task["agent_id"])):
            return None   # it picks another model, or waits and says so itself (services/bot_model_holds.py)
        return task_scheduler.task_endpoint_id(task)
    except Exception:  # noqa: BLE001
        return None


def _clock(at: Optional[float]) -> str:
    return datetime.fromtimestamp(at).astimezone().strftime("%H:%M on %a %d %b") if at else "its reset"


def windows() -> list[dict]:
    from services import bot_limit_resets
    try:
        return bot_limit_resets.windows()
    except Exception:  # noqa: BLE001
        logger.exception("usage windows could not be read")
        return []


def blocked_until(endpoint_id: Optional[str]) -> Optional[float]:
    if not endpoint_id:
        return None
    from services import bot_limit_resets
    try:
        return bot_limit_resets.blocked_until(endpoint_id)
    except Exception:  # noqa: BLE001
        return None


def reset_at(endpoint_id: Optional[str]) -> Optional[float]:
    from services import bot_limit_resets
    try:
        return bot_limit_resets.reset_time(endpoint_id) if endpoint_id else None
    except Exception:  # noqa: BLE001
        return None


def sign_in_problem(endpoint_id: str) -> Optional[str]:
    """The CLI sign-in behind a connection, when Kairos can read it: None when fine or unknown."""
    try:
        from core import cli_sign_ins, model_endpoints
        endpoint = model_endpoints.get_endpoint(endpoint_id) or {}
        kind = {v: k for k, v in cli_sign_ins.ENDPOINT_KIND.items()}.get(endpoint.get("kind"))
        if not kind:
            return None
        sign_in = endpoint.get("cli_sign_in") or cli_sign_ins.FIRST   # None: the first sign-in (core/model_endpoints.py)
        if not cli_sign_ins.details(kind, sign_in).get("signed_in"):
            return "its sign-in has run out"
    except Exception:  # noqa: BLE001 - unknown is not a problem to report
        return None
    return None


def _scheduled_endpoints() -> dict[str, list[str]]:
    """Model connection -> names of the work on it that starts by itself: tasks that are on or have a run still to come, and
    webhooks and app events whose work runs straight away. A store that cannot be read never takes the others' warnings along."""
    from services import task_recovery
    from services.task_service import task_service
    out: dict[str, list[str]] = {}

    def add(name, work: dict) -> None:
        endpoint = _endpoint(work)
        if endpoint:
            out.setdefault(endpoint, []).append(str(name or "a task")[:60])
    for task in list(task_service._tasks.values()):
        if task.get("schedule_kind") == "card":
            continue
        waits = task.get("retry_at") or task.get("after_reset_at") or task.get("access_runs")
        if task.get("enabled") or waits and task_recovery.promised(task):
            add(task.get("name"), task)
    try:
        from services.trigger_service import trigger_service
        for trigger in trigger_service.triggers():
            if not trigger.get("enabled") or not trigger.get("auto_run") or trigger.get("action") == "post":
                continue
            work = task_service.get_task(trigger.get("task_id")) if trigger.get("action") == "task" else {**trigger, "schedule_kind": "card"}
            if work:
                add(trigger.get("name"), work)
    except Exception:  # noqa: BLE001
        logger.exception("could not read the webhooks for the early limit and sign-in warnings")
    try:
        from core import bot_event_receipts
        for event in bot_event_receipts.store().list_subscriptions():
            if event.get("enabled") and event.get("auto_run"):
                add(event.get("name"), {**event, "schedule_kind": "card"})
    except Exception:  # noqa: BLE001
        logger.exception("could not read the app events for the early limit and sign-in warnings")
    return out


async def sweep(now: Optional[float] = None) -> list[str]:
    """Look at every connection scheduled work uses; tell the owner once per window or sign-in. Returns the keys told."""
    if not enabled():
        return []
    from services import field_alerts
    used = _scheduled_endpoints()
    if not used:
        return []
    told = []
    rows = {row["endpoint_id"]: row for row in windows()}
    for endpoint, names in used.items():
        which = ", ".join(f"\"{n}\"" for n in names[:3]) + (f" and {len(names) - 3} more" if len(names) > 3 else "")
        row = rows.get(endpoint)
        label = (row or {}).get("name") or "A model connection"
        problem = sign_in_problem(endpoint)
        if problem:
            key = f"signin:{endpoint}"
            if await field_alerts.tell_owner(key, f"Kairos: {label}: {problem}. Scheduled work on it ({which}) will "
                                                  "fail until you sign in again in Settings > Models.") is not None:
                told.append(key)
            continue
        if not row:
            continue
        if row["blocked"]:
            key = f"limit-blocked:{endpoint}:{row.get('resets_at')}"
            text = (f"Kairos: {label} reached its usage limit. Scheduled work on it ({which}) waits and runs again "
                    f"after {_clock(row.get('resets_at'))}.")
        elif row["near_limit"]:
            window = max((w for w in row["windows"] if w.get("near_limit")), key=lambda w: w.get("used_percent") or 0)
            key = f"limit-near:{endpoint}:{window.get('name')}:{window.get('resets_at')}"
            text = (f"Kairos: {label} is at {round(window.get('used_percent') or 0)}% of its {window.get('name') or ''} "
                    f"usage limit. Scheduled work on it ({which}) may pause until {_clock(window.get('resets_at'))}.")
        else:
            continue
        if await field_alerts.tell_owner(key, " ".join(text.split())) is not None:
            told.append(key)
    return told


NEAR_PERCENT = 80   # the Settings chip turns gold from here (design, section 6)


def status() -> list[dict]:
    """One chip per model connection for Settings > Models and connections: signed_out, blocked, near (with the
    fullest window's percent and reset) or working. No network call: the records Kairos already keeps."""
    from core import model_endpoints
    rows = {row["endpoint_id"]: row for row in windows()}
    out = []
    for endpoint in model_endpoints.list_endpoints():
        ident = endpoint.get("id")
        if not ident:
            continue
        chip = {"endpoint_id": ident, "state": "working"}
        row = rows.get(ident)
        fullest = max((row or {}).get("windows") or [{}], key=lambda w: w.get("used_percent") or 0)
        if sign_in_problem(ident):
            chip["state"] = "signed_out"
        elif row and row.get("blocked"):
            chip.update(state="blocked", used_percent=100, resets_at=row.get("resets_at"))
        elif (fullest.get("used_percent") or 0) >= NEAR_PERCENT:
            chip.update(state="near", used_percent=round(fullest["used_percent"]), resets_at=fullest.get("resets_at"))
        out.append(chip)
    return out


def sweep_due(account_id: str, now: Optional[float] = None) -> bool:
    now = time.time() if now is None else now
    if not enabled() or now - _last_sweep.get(account_id, 0) < SWEEP_SECONDS:
        return False
    _last_sweep[account_id] = now
    return True


_OWN = ("resume_note", "resume_of", "prompt", "taint", "retry_try")   # what a run may have beyond its task


def _waiting(stored: dict) -> list[dict]:
    """The runs of this task held with something of their own: an event's text, an approved step, a retry's note."""
    held = stored.get("after_reset_run") or []
    return [held] if isinstance(held, dict) else list(held)


def _keep_waiting(stored: dict, runs: list[dict]) -> None:
    if runs:
        stored["after_reset_run"] = runs
    else:
        stored.pop("after_reset_run", None)
        stored.pop("after_reset_at", None)


def _other_work(run: dict) -> bool:
    """Work no other run of the task does: an event's, or a step the person approved. A retry's note is not."""
    return bool(run.get("prompt") or run.get("resume_of"))


def hold(task: dict) -> Optional[str]:
    """Before a plain task's run: its connection is blocked, so it is held and runs once after the reset. None to run."""
    from services import task_recovery
    if not enabled() or not task_recovery.plain(task) or task.get("after_reset_of"):
        return None
    endpoint = _endpoint(task)
    until = blocked_until(endpoint)
    if not until:
        return None
    from services.task_service import task_service
    stored = task_service._tasks.get(task["id"])
    if stored is not None:
        task_recovery.promise(stored)
        stored["after_reset_at"] = until + AFTER_RESET
        if task.get("resume_note") or task.get("prompt") != stored.get("prompt"):
            # It goes on from an earlier run, or an event started it: that, and the turn's mark, wait with it, each run's own.
            own = {key: task[key] for key in _OWN if task.get(key) and task[key] != stored.get(key)}
            stored["after_reset_run"] = [r for r in _waiting(stored) if _other_work(r) and not (own.get("resume_of") and own["resume_of"] == r.get("resume_of"))] + [own]
    return (f"Held: the model's usage limit is reached. Nothing was started; it runs once after the reset, at "
            f"{_clock(until)}.")


def begin(task: dict, source: str) -> dict:
    """A plain task's run really starts (hold() answered None): one still waiting for the reset is the same work, so it goes
    with this one and never a second time after the reset. Run now goes on from where the waiting run was. What stays
    waiting is other work: an event's, or an approved step when it was not the person who started this run."""
    from services import task_recovery
    if not task_recovery.plain(task) or task.get("after_reset_of"):
        return task
    from services.task_service import task_service
    stored = task_service._tasks.get(task["id"])
    if stored is None or not stored.get("after_reset_at"):
        return task
    waiting = _waiting(stored)
    mine = next((run for run in waiting if not run.get("prompt")), None) if source == "manual" else None
    _keep_waiting(stored, [run for run in waiting if run is not mine and _other_work(run)])
    task_service._save_tasks()
    return {**task, **(mine or {})}


def due_after_reset(now: Optional[float] = None) -> list[dict]:
    if not enabled():
        return []
    from services import task_recovery
    from services.task_service import task_service
    now = time.time() if now is None else now
    return [task for task in list(task_service._tasks.values())
            if task_recovery.promised(task) and task.get("after_reset_at") and task["after_reset_at"] <= now]


def after_reset_run(task: dict) -> dict:
    """One held run, taken off the task to start now. Any others stay, each for a pass of its own."""
    from services.task_service import task_service
    stored = task_service._tasks.get(task["id"])
    if stored is not None:
        first, *rest = _waiting(stored) or [{}]
        _keep_waiting(stored, rest)
        task = {**task, **first}
    note = ("\n\n---\nThis run was held while the model's usage limit was reached and runs now, after the reset. "
            "Say in your reply that it ran late.")
    return {**task, "resume_note": (task.get("resume_note") or "") + note, "after_reset_of": True}


def retry_wait(task: dict, now: Optional[float] = None) -> Optional[float]:
    """For a run that failed on a usage limit: seconds until just after the reset, when known."""
    if not enabled():
        return None
    now = time.time() if now is None else now
    at = reset_at(_endpoint(task))
    return max(AFTER_RESET, at + AFTER_RESET - now) if at and at > now - AFTER_RESET else None
