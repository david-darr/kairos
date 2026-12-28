"""Kip's plans, written down before anything is handed on (2.4.0 Kip §4, host feature `kip_plans`, on by default).

When Kip routes work (services/front_desk_routing.route), the request belongs to a plan: one per turn of Kip's own
conversation (the live turn id; a routine or watch run uses its invocation). Each route is a step, keyed by the plan,
the target bot and a digest of the work, with a revision that goes up only when the same step is asked again with
different work. The step is persisted as `dispatching` BEFORE the handoff runs, and its assignment, card and job ids
(the job's correlation id, services/kip_jobs.py) after. The same plan, step and revision asked again is answered from
the record, never handed on twice. Cancelling a plan stops the steps that have not been handed on, cancels the
handed-on assignments that are still running (core/bot_assignments.cancel, the same path a person's stop takes) and
reports which steps had already finished. Ids, states and digests only, never the work's text.
"""
from __future__ import annotations

import hashlib
import time
import uuid
from typing import Optional

from services import front_desk_watch as store

FEATURE = "kip_plans"
STORE = "kip-plans"
KEEP = 200


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _rows() -> dict:
    data = store.read(STORE)
    return data if isinstance(data, dict) else {}


def plan_id_for(ctx) -> str:
    """One plan per turn of Kip's conversation; never from model arguments."""
    from services import chat_live
    turn = chat_live.current_turn(ctx.session_id) if getattr(ctx, "session_id", None) else None
    marker = (turn or {}).get("turn_id") or getattr(ctx, "invocation_id", None) or uuid.uuid4().hex
    return "pl_" + hashlib.sha256(f"{ctx.session_id}:{marker}".encode()).hexdigest()[:16]


def _step_key(target_id: str, work: str) -> tuple[str, str]:
    return target_id, hashlib.sha256(work.encode("utf-8", "replace")).hexdigest()[:16]


def begin(plan_id: str, session_id: Optional[str], target_id: str, work: str, *,
          now: Optional[float] = None) -> tuple[dict, bool]:
    """Persist the step before dispatch. (step, fresh): fresh False when this plan, step and revision was already
    handed on or is being handed on now: the caller answers from the record."""
    now = time.time() if now is None else now
    target, digest = _step_key(target_id, work)
    with store.LOCK:
        rows = _rows()
        plan = rows.get(plan_id)
        if plan is None:
            plan = rows[plan_id] = {"id": plan_id, "session_id": session_id, "created_at": now, "state": "open",
                                    "steps": {}}
            if len(rows) > KEEP:
                for old in sorted(rows, key=lambda k: rows[k].get("created_at") or 0)[:len(rows) - KEEP]:
                    rows.pop(old)
        if plan["state"] == "cancelled":
            return {"state": "cancelled", "plan_id": plan_id}, False
        step = plan["steps"].get(target)
        if step and step["work"] == digest and step["state"] != "refused":
            return dict(step, plan_id=plan_id), False
        revision = (step["revision"] + 1) if step else 1
        step = plan["steps"][target] = {"target": target, "work": digest, "revision": revision, "state": "dispatching",
                                        "assignment_id": None, "card_id": None, "correlation_id": None,
                                        "at": now, "outcome": None}
        store.write(STORE, rows)
        return dict(step, plan_id=plan_id), True


def finish(plan_id: str, target_id: str, typed: dict, *, now: Optional[float] = None) -> dict:
    """Record what the handoff made (its typed result). A plan cancelled while it was being handed on stops that work
    too: the step comes back with `stopped`."""
    now = time.time() if now is None else now
    with store.LOCK:
        rows = _rows()
        cancelled = (rows.get(plan_id) or {}).get("state") == "cancelled"
        step = ((rows.get(plan_id) or {}).get("steps") or {}).get(target_id)
        if step is None:
            raise KeyError(target_id)
        step.update(state="refused" if typed.get("outcome") == "refused" else "handed_on",
                    outcome=typed.get("outcome"), assignment_id=typed.get("assignment_id"),
                    card_id=typed.get("card_id"), correlation_id=typed.get("root_id"), done_at=now)
        store.write(STORE, rows)
        done = dict(step, plan_id=plan_id)
    if cancelled and step["state"] == "handed_on":
        from core import bot_assignments
        if done["assignment_id"]:
            bot_assignments.cancel(done["assignment_id"], "stopped", whole_tree=True, now=now)
        done["stopped"] = True
    return done


def mark_solo(plan_id: str, target_id: str, work: str, *, now: Optional[float] = None) -> tuple[Optional[dict], bool]:
    """Record that Kip was offered to do a step himself because delegation was unavailable. (step, fresh): fresh False
    when this plan and step were already offered."""
    now = time.time() if now is None else now
    with store.LOCK:
        rows = _rows()
        step = ((rows.get(plan_id) or {}).get("steps") or {}).get(target_id)
        if step is None:
            return None, True
        if step.get("solo_at"):
            return dict(step), False
        step.update(solo_at=now, outcome=step.get("outcome") or "solo")
        store.write(STORE, rows)
        return dict(step), True


def cancel(plan_id: str, *, now: Optional[float] = None) -> dict:
    """Stop future steps, cancel running work, and say what had already finished."""
    from core import bot_assignments
    now = time.time() if now is None else now
    with store.LOCK:
        rows = _rows()
        plan = rows.get(plan_id)
        if plan is None:
            raise KeyError(plan_id)
        plan.update(state="cancelled", cancelled_at=now)
        store.write(STORE, rows)
        steps = [dict(s) for s in plan["steps"].values()]
    report = {"plan_id": plan_id, "stopped": [], "cancelled": [], "already_finished": [], "not_started": []}
    for step in steps:
        if step["state"] == "dispatching":
            report["not_started"].append(step["target"])
            continue
        if not step.get("assignment_id"):
            continue
        node = bot_assignments.get(step["assignment_id"])
        if node is None:
            continue
        if node["status"] in bot_assignments.TERMINAL:
            report["already_finished"].append({"target": step["target"], "status": node["status"],
                                               "outcome": node.get("outcome")})
        else:
            bot_assignments.cancel(node["id"], "stopped", whole_tree=True, now=now)
            report["cancelled"].append(step["target"])
    return report


def get(plan_id: str) -> Optional[dict]:
    return _rows().get(plan_id)


def listing() -> list[dict]:
    return sorted(_rows().values(), key=lambda p: -(p.get("created_at") or 0))[:50]
