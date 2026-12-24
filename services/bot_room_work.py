"""One read for the room page's Work card (2.4.0, Bots §3 and §4; host feature `bots_room_work`, off by default).

Read only. For one room the person owns: each job (a root assignment with its tree) as rows with the card's flow state,
who must act when it is blocked, due time, files with their revisions, notes and the recovery choices; the money
ceiling; the brief's receipts, each kept card with links to its accepted version; and the room's takeover, quiet and
unread state. The actions the card offers all call routes that already exist (review, notes, candidates, reassign,
brief change, decline, finish-partial, takeover, catch-up); this builds no second copy of any of that state.
"""
from typing import Optional

FEATURE = "bots_room_work"
MAX_JOBS = 12


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _files(node: dict) -> list[dict]:
    from services import bot_room_review
    try:
        return [{"name": f["name"], "path": f["path"], "revision": f["revision"], "url": f["url"],
                 "revisions": f["revisions"]} for f in bot_room_review.revisions(node)]
    except Exception:
        return []


def _assignment(node: dict) -> dict:
    from services import bot_card_states, bot_handoff_recovery, bot_room_review
    from services.task_service import task_service
    card = task_service.get_task(node.get("card_id")) if node.get("card_id") else None
    flow = bot_card_states.state(node, card)
    try:
        notes = len(bot_room_review.pins(node))
    except Exception:
        notes = 0
    return {"id": node["id"], "parent_id": node.get("parent_id"), "title": node.get("title") or node.get("done_when") or None,
            "assignee_bot_id": node["assignee_bot_id"], "state": flow["state"], "generation": flow["generation"],
            "blocked": flow.get("blocked"), "due_at": node.get("due_at"), "status": node["status"],
            "review_state": (node.get("review") or {}).get("state"), "files": _files(node), "notes": notes,
            "declined": len(node.get("declined") or []), "partial": bool(node.get("partial")),
            "options": bot_handoff_recovery.options(node) if node["status"] != "completed" else None}


def _receipts(root_id: str, by_card: dict) -> list[dict]:
    from services import bot_brief_changes
    out = []
    for receipt in reversed(bot_brief_changes.receipts(root_id)):
        kept = []
        for item in receipt.get("kept") or []:
            node = by_card.get(item["card_id"])
            kept.append({**item, "assignment_id": (node or {}).get("id"),
                         "links": [{"name": f["name"], "revision": f["revision"], "url": f["url"]} for f in _files(node)] if node else []})
        out.append({**receipt, "kept": kept})
    return out[:5]


def view(owner: str, room_id: str) -> dict:
    from core import bot_assignments
    from services import bot_brief_changes, bot_cost_ceiling, bot_rooms, bot_room_quiet, bot_room_takeover
    bot_rooms.get(room_id, owner)
    nodes = [n for n in bot_assignments.tree() if (n.get("requester") or {}).get("room_id") == room_id]
    roots = sorted({n["root_id"] for n in nodes}, key=lambda r: -max((n.get("updated_at") or 0) for n in nodes if n["root_id"] == r))
    jobs = []
    for root in roots[:MAX_JOBS]:
        mine = sorted((n for n in nodes if n["root_id"] == root), key=lambda n: (n.get("depth") or 0, n.get("created_at") or 0))
        by_card = {n["card_id"]: n for n in mine if n.get("card_id")}
        job = {"root_id": root, "assignments": [_assignment(n) for n in mine],
               "cost": bot_cost_ceiling.view(root) if bot_cost_ceiling.enabled() else None}
        if bot_brief_changes.enabled():
            job["brief_receipts"] = _receipts(root, by_card)
        jobs.append(job)
    from core import bot_rooms_store as store
    return {"room_id": room_id, "jobs": jobs, "takeover": bot_room_takeover.status(room_id),
            "quiet": bot_room_quiet.measure(room_id) if bot_room_quiet.enabled() else None,
            "unread": store.unread_count(room_id)}
