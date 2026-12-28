"""Look in Gmail Sent before a failed run is tried again (2.4.0 field runs, field report item 33; host feature
`sent_check_before_retry`, on top of `task_run_recovery`, services/task_recovery.py).

A failed plain task that already did something outside Kairos is never retried (a retry could do it twice). When every
such action was an email send from a Google account connected here, Kairos can tell whether the email really went out: it asks
each of the owner's Google accounts for Sent messages since the failed run began (a list call; no body is read, nothing is
changed). An email from any other account (Outlook, the Email tab) leaves nothing there, so nothing is looked up for it.

- `none_sent`: every account answered and Sent holds nothing from the run's window. The send never happened, so the
  retry may go, and its note says Sent was empty.
- `sent`: Sent holds a message from that window. No retry; the owner is told it already went out.
- `unknown`: any account could not be read, an email went from an account that is not one of them or that the run's steps do
  not name, or an outside action was not an email send (a post, a deletion). No retry, as before.
Only the SEND tools named in SEND_TOOLS count as emails; one other outward action makes the answer unknown.
"""
from __future__ import annotations

import logging
import time
from typing import Optional

logger = logging.getLogger(__name__)

FEATURE = "sent_check_before_retry"
SEND_TOOLS = frozenset({"send_email", "reply_email", "forward_email"})
SLACK_SECONDS = 120   # the run's recorded start can trail the first send a little
MAX_WINDOW = 24 * 3600


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def only_email_sends(outward: list) -> bool:
    return bool(outward) and all(isinstance(o, dict) and str(o.get("tool") or "") in SEND_TOOLS for o in outward)


def _window_start(task: dict, now: float) -> float:
    run = next((r for r in reversed(_runs()) if r.get("id") == task.get("active_run_id") or r.get("id") == task.get("run_id")), None)
    started = (run or {}).get("started_at")
    try:
        value = float(started) if started is not None else now - 3600
    except (TypeError, ValueError):
        value = now - 3600
    return max(now - MAX_WINDOW, value - SLACK_SECONDS)


def _runs() -> list:
    from services.task_service import task_service
    return list(getattr(task_service, "_runs", []) or [])


async def look(task: dict, outward: list, *, now: Optional[float] = None) -> dict:
    """{state: none_sent | sent | unknown, found: n, accounts: n, why}. Never raises."""
    now = time.time() if now is None else now
    if not only_email_sends(outward):
        return {"state": "unknown", "found": 0, "accounts": 0, "why": "an action outside Kairos was not an email send"}
    try:
        from core import google_workspace as google
        owner = task.get("owner_user") or task.get("owner") or None
        accounts = google.accounts_for(owner)
        usable = [a for a in accounts if not a.get("youtube_only") and not a.get("error")]
        if not usable:
            return {"state": "unknown", "found": 0, "accounts": 0, "why": "no Google account is connected to look in"}
        from services import task_recovery
        steps = task_recovery.steps_beyond(task["id"], task.get("run_started_at") or 0)   # its helpers' sends too
        looked_in = {str(a.get("email") or "").strip().lower() for a in usable} - {""}
        if not steps or any(s["tool"] not in SEND_TOOLS or s["sender"] not in looked_in for s in steps):
            return {"state": "unknown", "found": 0, "accounts": 0, "why": "an email went from an account whose Sent Kairos cannot look in"}
        after = int(_window_start(task, now))
        found = 0
        for account in usable:
            rows = await google.gmail_list(account["id"], query=f"in:sent after:{after}", limit=10, user=owner)
            found += len(rows)
        return {"state": "sent" if found else "none_sent", "found": found, "accounts": len(usable), "why": ""}
    except Exception as problem:  # noqa: BLE001 - no answer is never "nothing was sent"
        logger.warning("Gmail Sent could not be checked: %s", problem)
        return {"state": "unknown", "found": 0, "accounts": 0, "why": "Gmail Sent could not be read"}


async def prepare(task_id: str) -> None:
    """Called by the scheduler before task_recovery.on_failure (async because the lookup is): the answer is kept on the
    task for on_failure to use."""
    if not enabled():
        return
    from services import task_recovery
    from services.task_service import task_service
    task = task_service._tasks.get(task_id)
    if not task_recovery.enabled() or not task_recovery.plain(task):
        return
    outward = task_recovery._steps(task.get("run_id")).get("outward_actions") or []
    if outward:
        task["sent_check"] = await look(task, outward)
