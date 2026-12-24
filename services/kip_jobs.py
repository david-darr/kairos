"""Work Kip handed to a bot, followed back by one correlation id (2.4.0 Bots §1, host feature `kip_job_correlation`, off).

When Kip routes a request to a bot (services/front_desk_routing.route), the delegation's assignment tree has one root
(core/bot_assignments.py `root_id`). That root id is the job's correlation id: it is written on Kip's route card
(`assignment_id`, `correlation_id`) and kept in Kip's own store (`kip-jobs`, per account) with the chat and card it
belongs to. Whatever the job becomes, `summary()` reads it back from the durable records through the one job read
model (services/bot_team_work.py): its state, outcome, how many steps are in each state, and usage. When the job's
root assignment ends, Kip's route card is updated once with that summary (`on_assignment`), so Kip and the person see
the outcome where the request was made. Counts and ids only: no brief text, no result text.
"""
from __future__ import annotations

import logging
import time
from typing import Optional

FEATURE = "kip_job_correlation"
STORE = "kip-jobs"
KEEP = 300
logger = logging.getLogger(__name__)


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def remember(root_id: str, assignment_id: str, card_id: str, session_id: str, card_key: str,
             now: Optional[float] = None) -> None:
    """Called by Kip's route in the owner's account, right after the handoff made its card."""
    from services import front_desk_watch as store
    with store.LOCK:
        jobs = store.read(STORE)
        jobs = jobs if isinstance(jobs, dict) else {}
        jobs[root_id] = {"root_id": root_id, "assignment_id": assignment_id, "card_id": card_id,
                         "session_id": session_id, "card_key": card_key, "at": time.time() if now is None else now,
                         "reported": False}
        if len(jobs) > KEEP:
            for key in sorted(jobs, key=lambda k: jobs[k].get("at") or 0)[:len(jobs) - KEEP]:
                jobs.pop(key)
        store.write(STORE, jobs)


def known(root_id: str) -> Optional[dict]:
    from services import front_desk_watch as store
    jobs = store.read(STORE)
    return (jobs or {}).get(root_id) if isinstance(jobs, dict) else None


def _state(rows: list[dict]) -> str:
    root = next((r for r in rows if not r.get("parent_id")), rows[0] if rows else None)
    if root is None:
        return "unknown"
    if root["state"] in ("completed",):
        return "done"
    if root["state"] in ("failed", "cancelled", "escalated"):
        return root["state"]
    if any(r.get("blocked") for r in rows):
        return "needs_you"
    return "working"


def summary(root_id: str) -> Optional[dict]:
    """The job as Kip sees it, from the durable records; None when this account's Kip did not start it."""
    job = known(root_id)
    if job is None:
        return None
    from services import bot_team_work
    try:
        view = bot_team_work.work(root_id)
    except KeyError:
        return {"correlation_id": root_id, "state": "gone", "card_id": job["card_id"], "steps": {}, "usage": None}
    rows = view["rows"]
    root = next((r for r in rows if not r.get("parent_id")), None) or {}
    steps: dict[str, int] = {}
    for row in rows:
        steps[row["state"]] = steps.get(row["state"], 0) + 1
    return {"correlation_id": root_id, "assignment_id": job["assignment_id"], "card_id": job["card_id"],
            "state": _state(rows), "outcome": root.get("outcome"), "steps": steps, "step_count": len(rows),
            "assignee_bot_id": root.get("assignee_bot_id"), "updated_at": root.get("updated_at"),
            "usage": view["usage"]}


def on_assignment(node: dict) -> None:
    """Assignment observer: a Kip job's root ending updates Kip's route card once, in the account that owns it."""
    from core import bot_assignments
    if node.get("parent_id") or node.get("status") not in bot_assignments.TERMINAL or not enabled():
        return
    from core import accounts
    from services import front_desk_watch as store
    for account_id in accounts.all_accounts():
        with accounts.as_account(account_id):
            with store.LOCK:
                jobs = store.read(STORE)
                job = (jobs or {}).get(node["root_id"]) if isinstance(jobs, dict) else None
                if not job or job.get("reported"):
                    continue
                job["reported"] = True
                store.write(STORE, jobs)
            _report(job)
            return


def _report(job: dict) -> None:
    from services import front_desk_cards
    try:
        found = front_desk_cards.card(job["session_id"], job["card_key"])
        if not found:
            return
        data = dict(found.get("fd_data") or {})
        done = summary(job["root_id"]) or {}
        data["job"] = {k: done.get(k) for k in ("correlation_id", "state", "outcome", "step_count", "steps")}
        front_desk_cards.update_card(job["session_id"], job["card_key"],
                                     {"fd_data": data, "fd_status": "done" if done.get("state") == "done" else
                                      found.get("fd_status", "open")})
    except Exception:
        logger.exception("could not report Kip job %s", job.get("root_id"))


_unsubscribe = None


def register() -> None:
    global _unsubscribe
    if _unsubscribe is None:
        from core import bot_assignments
        _unsubscribe = bot_assignments.on_change(on_assignment)
