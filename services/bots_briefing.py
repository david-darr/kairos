"""The Bots home briefing's backend (2.4.0, Designs/Bots spec set 1; host feature `bots_briefing`, off).

- Later: a needs-you row snoozed until a time leaves the briefing (bucket "later") and comes back unread after it.
- Stop all: every bot turn, card run and routine run this owner has going, stopped by the person's own press. Not the
  kill switch (core/safety_controls.py), which also denies approvals and holds sends.
- Progress: a working bot's "2 of 3", read from the delegated steps under the card it is running (core/bot_assignments).
- Picture: a review whose run made an image shows it; the bytes come from that run's own file checkpoint, owner-checked.
- Memory proposals: a team member's proposed fact shows as an inbox row (kind "memory", Save fact or Dismiss).
"""
from __future__ import annotations

import time
from pathlib import Path
from typing import Optional

FEATURE = "bots_briefing"
LATER_MAX_SECONDS = 14 * 86400
PICTURE_TYPES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
                 ".gif": "image/gif"}
PICTURE_MAX_BYTES = 8 * 1024 * 1024


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


# -- later ----------------------------------------------------------------------------------------------------------

def later(user: str, ident: str, until: Optional[float], now: Optional[float] = None) -> dict:
    from fastapi import HTTPException
    from core import bot_attention_store as store
    from services import bot_attention
    now = time.time() if now is None else now
    row = bot_attention.inbox_row(user, ident)
    if until is not None:
        if row["status"] != "open":
            raise HTTPException(409, "Only an open item can wait for later.")
        if not now < until <= now + LATER_MAX_SECONDS:
            raise HTTPException(422, "until: a time in the next 14 days.")
    store.set_later(user, ident, until)
    return {"ok": True, "later_until": until}


def apply_later(user: str, rows: list, now: Optional[float] = None) -> None:
    """Rows waiting for later go to their own bucket; a time that passed brings the row back, unread."""
    from core import bot_attention_store as store
    now = time.time() if now is None else now
    held = store.later_map(user)
    for row in rows:
        until = held.get(row["id"])
        if until is None:
            continue
        if until <= now or row["status"] != "open":
            store.set_later(user, row["id"], None)
            if row["status"] == "open":
                store.set_inbox(user, row["id"], read=False)
                row["read"] = False
            continue
        row["later_until"] = until
        if row["bucket"] == "needs-you":
            row["bucket"] = "later"


# -- stop all -------------------------------------------------------------------------------------------------------

def stop_all(user: str) -> dict:
    """The person's own Stop all: their bots' running turns, card runs and routine runs. Nothing else."""
    from core import bot_routine_runner, task_scheduler
    from services import bot_attention, bot_routines, chat_live
    from services.agent_service import agent_service
    from services.task_service import task_service
    mine = [a for a in agent_service.list_agents() if bot_attention.owns(a, user)]
    ids = {a["id"] for a in mine}
    turns = sum(chat_live.stop(sid, reason="person") for a in mine for sid in chat_live.running_threads(a["id"]))
    runs = 0
    for task in task_service.list_tasks():
        if task.get("agent_id") not in ids or not task_scheduler.run_in_progress(task["id"]):
            continue
        if bot_routines.is_routine(task):
            runs += bool(bot_routine_runner.cancel(task["id"], reason="user"))
        else:
            runs += bool(task_scheduler.stop_run(task["id"]))
    from services import call_reach
    steps = call_reach.stop_all(user)      # what a call does itself right now
    return {"stopped": turns + runs + steps, "turns": turns, "runs": runs}


# -- progress -------------------------------------------------------------------------------------------------------

def progress(running_card: Optional[dict]) -> Optional[dict]:
    """"2 of 3" for the card a bot is running: the steps it handed on, done or not. None when nothing is countable."""
    if not running_card or not running_card.get("assignment_id"):
        return None
    from core import bot_assignments
    node = bot_assignments.get(running_card["assignment_id"])
    if not node:
        return None
    steps = [n for n in bot_assignments.tree(node["root_id"]) if n.get("parent_id") == node["id"]]
    if not steps:
        return None
    done = sum(1 for n in steps if n["status"] in bot_assignments.TERMINAL)
    return {"title": str(running_card.get("name") or "")[:200], "done": done, "total": len(steps)}


# -- picture --------------------------------------------------------------------------------------------------------

def _latest_image(card_id: str) -> Optional[tuple[str, str, str]]:
    """(root path, file path, blob id) of the newest image the card's latest run wrote, from its own checkpoint."""
    from core import file_checkpoints
    from services.task_service import task_service
    try:
        events = file_checkpoints.list_events(limit=20, source=f"card:{card_id}")
        last = (task_service.list_runs(card_id) or [{}])[0]
    except Exception:
        return None
    since = last.get("admitted_at") or last.get("started_at") or 0
    events = sorted((e for e in events if (e.get("created") or 0) >= since), key=lambda e: e.get("created") or 0)
    for event in reversed(events):
        for root in event.get("roots") or []:
            for change in reversed(root.get("changes") or []):
                path = str(change.get("path") or "")
                if change.get("after") and Path(path).suffix.lower() in PICTURE_TYPES:
                    return root.get("path"), path, change["after"]
    return None


def picture_for(row: dict) -> Optional[dict]:
    if row.get("kind") != "review" or not str(row.get("id", "")).startswith("review:"):
        return None
    found = _latest_image(row["id"].split(":", 1)[1])
    if not found:
        return None
    return {"url": f"/api/bot-attention/inbox/{row['id']}/picture", "alt": Path(found[1]).name[:120]}


def picture_bytes(user: str, ident: str) -> tuple[bytes, str]:
    from fastapi import HTTPException
    from core import file_checkpoints
    from services import bot_attention
    row = bot_attention.inbox_row(user, ident)           # owner-checked: 404 for anyone else's row
    found = _latest_image(row["id"].split(":", 1)[1]) if row.get("kind") == "review" else None
    if not found:
        raise HTTPException(404, "No picture.")
    root, path, oid = found
    data = file_checkpoints.read_blob(root, oid, cap=PICTURE_MAX_BYTES)
    return data, PICTURE_TYPES[Path(path).suffix.lower()]


# -- memory proposals -----------------------------------------------------------------------------------------------

def memory_rows(user: str) -> list[dict]:
    from core import bot_attention_store as store
    from services import bot_departments, bot_team_memory
    from services.bot_attention import clean
    rows = []
    for team in bot_departments.list(user):
        try:
            entries = bot_team_memory.listing(team["id"], user)["entries"]
            members = [b["id"] for b in bot_departments.members(team["id"], user)]
        except Exception:
            continue
        for entry in entries:
            if entry.get("status") != "proposed":
                continue
            ident = f"memory:{team['id']}:{entry['id']}"
            subject = clean(entry.get("name") or "A fact to keep", 200)
            body = clean(entry.get("detail") or "", 4000)
            rows.append({"id": ident, "source_id": ident, "kind": "memory",
                         "sender": {"id": team["id"], "name": clean(team.get("name"), 100), "members": members,
                                    "bot_id": entry.get("source_bot_id")},
                         "subject": subject, "snippet": clean(" ".join(body.split()), 240), "body": body,
                         "at": entry.get("created_at") or 0, "status": "open", "target": {"tab": "botsShell"},
                         "actions": ["save", "dismiss"], "revision": store.stable_id(ident, entry.get("revision")),
                         "entry_revision": entry.get("revision"), "answer": None, "questions": [], "runs": None})
    return rows


def respond_memory(user: str, row: dict, action: str) -> str:
    from services import bot_team_memory
    _, team_id, entry_id = row["id"].split(":", 2)
    bot_team_memory.action(team_id, entry_id, "accept" if action == "save" else "skip", row["entry_revision"], user=user)
    return "saved" if action == "save" else "dismissed"
