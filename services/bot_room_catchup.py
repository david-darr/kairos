"""Catching up on a room from where the person last read, and one bot's evidence there (2.4.0, stage 4, Bots §4).

Read only, behind the host feature `room_catch_up` (off by default), served owner only by
GET /api/bot-rooms/{id}/catch-up and GET /api/bot-rooms/{id}/bots/{bot}/evidence (routes/bot_room_routes.py).

The catch-up starts after the room's `last_read_seq` (the existing read mark; reading it does not move it, the
client still posts /read). Its rows are grouped by thread (each thread carries its goal), with one announcement per
decision, failure or completion: the result cards a room's work posts back (services/bot_rooms.post_report). The
room's delegated work is listed by state with evidence counts.

A bot's evidence is what its room assignments recorded about their steps (tools, changed files, checks, errors,
outward actions; already redacted by core/bot_assignments.evidence). Never its private context: not its work
thread, not its memory, not the brief's surrounding chat.
"""
from typing import Optional

from fastapi import HTTPException

FEATURE = "room_catch_up"
LIMIT = 200
PREVIEW = 300
ANNOUNCE_KINDS = ("card",)
EVIDENCE_KEYS = ("tools", "files_changed", "errors", "outward_actions", "checks", "artifacts")


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _room_work(room_id: str) -> list[dict]:
    from core import bot_assignments
    return [n for n in bot_assignments.tree() if (n.get("requester") or {}).get("room_id") == room_id]


def _work_row(node: dict) -> dict:
    proof = node.get("evidence") or {}
    return {"assignment_id": node["id"], "assignee_bot_id": node["assignee_bot_id"], "title": node.get("title") or None,
            "state": node["status"], "outcome": node.get("outcome"), "card_id": node.get("card_id"),
            "updated_at": node.get("updated_at"),
            "evidence": {key: len(proof.get(key) or []) for key in EVIDENCE_KEYS if key in proof}}


def catch_up(owner: str, room_id: str, *, since: Optional[int] = None, limit: int = LIMIT) -> dict:
    from core import bot_rooms_store as store
    from services import bot_rooms
    room = bot_rooms.get(room_id, owner)   # 404 for a room the person does not own
    start = int(room.get("last_read_seq") or 0) if since is None else max(0, int(since))
    limit = max(1, min(int(limit or LIMIT), LIMIT))
    rows = store.messages(room_id, None, after=start, limit=limit + 1)
    more = len(rows) > limit
    rows = rows[:limit]
    threads = {t["id"]: t for t in store.threads(room_id)}
    groups: dict[str, dict] = {}
    for row in rows:
        thread = threads.get(row["thread_id"]) or {}
        group = groups.setdefault(row["thread_id"], {
            "thread_id": row["thread_id"], "title": thread.get("title") or "", "goal": thread.get("goal"),
            "count": 0, "bots": [], "first_seq": row["seq"], "last_seq": row["seq"], "announcements": [],
            "latest": None})
        group["count"] += 1
        group["last_seq"] = row["seq"]
        if row.get("bot_id") and row["bot_id"] not in group["bots"]:
            group["bots"].append(row["bot_id"])
        if row.get("kind") in ANNOUNCE_KINDS:
            meta = row.get("meta") or {}
            group["announcements"].append({"seq": row["seq"], "message_id": row["id"], "bot_id": row.get("bot_id"),
                                           "assignment_id": meta.get("assignment_id"), "title": meta.get("title"),
                                           "status": meta.get("status"), "outcome": meta.get("outcome")})
        if row.get("role") in ("bot", "user", "assistant"):
            group["latest"] = {"seq": row["seq"], "bot_id": row.get("bot_id"), "role": row["role"],
                               "preview": (row.get("text") or "")[:PREVIEW]}
    work = sorted((_work_row(n) for n in _room_work(room_id)), key=lambda r: -(r["updated_at"] or 0))
    return {"room_id": room_id, "since_seq": start, "last_seq": store.last_seq(room_id),
            "unread": store.unread_count(room_id), "more": more,
            "threads": sorted(groups.values(), key=lambda g: g["last_seq"]),
            "messages": [bot_rooms.message_view(m) for m in rows],
            "work": work}


def bot_evidence(owner: str, room_id: str, bot_id: str) -> dict:
    from core import bot_rooms_store as store
    from services import bot_rooms
    bot_rooms.get(room_id, owner)
    nodes = [n for n in _room_work(room_id) if n["assignee_bot_id"] == bot_id]
    if not nodes and store.member(room_id, bot_id) is None:
        raise HTTPException(404, "That bot has no work in this room.")
    items = []
    for node in sorted(nodes, key=lambda n: -(n.get("updated_at") or 0))[:20]:
        proof = node.get("evidence") or {}
        items.append({**_work_row(node), "steps": {key: proof.get(key) for key in EVIDENCE_KEYS if proof.get(key)},
                      "evidence_version": proof.get("version", 1)})
    return {"room_id": room_id, "bot_id": bot_id, "assignments": items,
            "note": "Recorded steps of this bot's work for this room. Its private conversations are not shown."}
