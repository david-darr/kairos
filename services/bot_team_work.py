"""One delegated job's work, as one read model, and what it used (2.4.0, stage 4, Bots §1 and Token §5).

Read only, rebuilt on every call from the durable records: the assignment tree (core/bot_assignments.py), each
node's card (services/task_service.py) and the card's run records with their provider calls (core/runs.py,
run_attempts). Nothing here writes, starts a run or calls a model. Served by GET /api/bot-assignments/{aid}/work
(routes/bot_peer_routes.py), owner only, behind the host feature `team_work_view` (off by default).

Usage is observe only, the Token §5 default: every run is counted once however many nodes or retries name it, and
every provider call once (its attempt row; a replayed completion updates the same row). A run whose provider did
not report its tokens is counted in `unknown_token_runs`, never as zero. Not counted yet, and said so: the
delegator's own review turns, which run in its chat rather than on the card.
"""
from typing import Optional

FEATURE = "team_work_view"
USAGE_FIELDS = ("input_tokens", "output_tokens", "cache_read_tokens", "total_tokens")


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _card(card_id: Optional[str]) -> dict:
    if not card_id:
        return {}
    from services.task_service import task_service
    return task_service.get_task(card_id) or {}


def _run_ids(card_id: Optional[str]) -> list[str]:
    if not card_id:
        return []
    from services.task_service import task_service
    return [r["run_id"] for r in task_service.list_runs(card_id) if r.get("run_id")]


def _row(node: dict, card: dict) -> dict:
    review = node.get("review") or {}
    proof = node.get("evidence") or {}
    return {
        "id": node["id"], "parent_id": node.get("parent_id"), "depth": node.get("depth"),
        "title": node.get("title") or None,  # never the brief's first line: the view carries no brief text
        "assignee_bot_id": node["assignee_bot_id"],
        "reviewer_bot_id": node["requester"].get("bot_id") if node["requester"].get("kind") == "bot" else None,
        "mode": node.get("mode"), "state": node["status"], "outcome": node.get("outcome"),
        "card_id": node.get("card_id"), "card_status": card.get("status"),
        "depends_on": list(card.get("depends_on") or []),
        "expected_output": node.get("done_when") or None,
        "lease_epoch": card.get("lease_epoch"), "attempts": card.get("attempts"),
        "revision": int(review.get("rounds") or 0), "review_state": review.get("state"),
        "blocked": node["status"] == "needs_input",
        # Counts only: the evidence itself is read from the assignment, whose owner check this view shares.
        "evidence": {key: len(proof.get(key) or []) for key in
                     ("tools", "files_changed", "errors", "outward_actions", "checks", "artifacts") if key in proof},
        "created_at": node.get("created_at"), "updated_at": node.get("updated_at"),
    }


def _extra(node: dict, card: dict, root_cost) -> dict:
    """The fields of host feature team_work_fields: account, team, room, goal, due time, cost ceiling and the card's
    flow state. Each is read from the record that owns it; none is stored here."""
    from core.session_manager import session_manager
    from services import bot_card_states
    from services.agent_service import agent_service
    requester = node.get("requester") or {}
    session = session_manager.get_session(requester.get("session_id")) if requester.get("session_id") else None
    bot = agent_service.get(node["assignee_bot_id"]) or {}
    goal = None
    if requester.get("room_id") and requester.get("thread_id"):
        try:
            from core import bot_rooms_store
            thread = bot_rooms_store.get_thread(requester["room_id"], requester["thread_id"]) or {}
            goal = ((thread.get("goal") or {}).get("text") if isinstance(thread.get("goal"), dict) else thread.get("goal")) or thread.get("title") or None
        except Exception:
            goal = None
    flow = bot_card_states.state(node, card)
    return {"account": (session or {}).get("owner_user"), "team": bot.get("section") or None,
            "room_id": requester.get("room_id"), "goal": goal,
            "due_at": node.get("due_at") or card.get("due_at"), "cost_ceiling_usd": root_cost,
            "flow_state": flow["state"], "generation": flow["generation"], "blocked_by": (flow.get("blocked") or {}).get("party"),
            "blocker": (flow.get("blocked") or {}).get("reason")}


def _usage(run_ids: list[str]) -> dict:
    from core import session_manager_store as store
    total = {key: 0 for key in USAGE_FIELDS}
    total.update(runs=0, provider_calls=0, unknown_token_runs=0, cost_usd=0.0, unpriced_runs=0)
    for run_id in dict.fromkeys(run_ids):
        run = store.get_run(run_id)
        if run is None:
            continue
        total["runs"] += 1
        total["provider_calls"] += len(store.run_attempts(run_id))
        if not run.get("usage_complete") or run.get("total_tokens") is None:
            total["unknown_token_runs"] += 1
        for key in USAGE_FIELDS:
            total[key] += int(run.get(key) or 0)
        if run.get("cost_usd") is None:
            total["unpriced_runs"] += 1
        else:
            total["cost_usd"] += float(run["cost_usd"])
    total["cost_usd"] = round(total["cost_usd"], 6)
    return total


def work(aid: str, visible=lambda node: True) -> dict:
    """The job `aid` belongs to, from its root: every assignment `visible` lets through, as a row, and their usage."""
    from core import bot_assignments
    node = bot_assignments.get(aid)
    if node is None:
        raise KeyError(aid)
    nodes = sorted((n for n in bot_assignments.tree(node["root_id"]) if visible(n)), key=lambda n: (n.get("depth") or 0, n.get("created_at") or 0))
    rows, run_ids = [], []
    review_runs: list[str] = []
    from core import host_features
    fields = host_features.enabled("team_work_fields")
    root_cost = None
    if fields:
        from services import bot_cost_ceiling
        root_cost = bot_cost_ceiling.ceiling(node["root_id"])
    for item in nodes:
        row = _row(item, _card(item.get("card_id")))
        if fields:
            row.update(_extra(item, _card(item.get("card_id")), root_cost))
        rows.append(row)
        run_ids += _run_ids(item.get("card_id"))
        review_runs += list((item.get("review") or {}).get("runs") or [])   # recorded with review_turn_usage on
    counted = host_features.enabled("review_turn_usage")
    out = {
        "root_id": node["root_id"], "rows": rows, "usage": _usage(run_ids + (review_runs if counted else [])),
        "usage_note": ("observe only; every run and provider call counted once, the delegating bot's review turns "
                       "included." if counted else
                       "observe only; every run and provider call counted once. Not counted yet: the delegating "
                       "bot's review turns, which run in its own chat."),
    }
    if counted:
        out["review_usage"] = _usage(review_runs)
    return out
