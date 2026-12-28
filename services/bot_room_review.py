"""A room's work for the person to review (2.4.0 Bots, third set: the room's right panel; host feature
`bots_room_review`, on by default).

- Reassign: an assignment not running right now moves to another of the person's bots in place (its card, history,
  dependencies and root stay); candidates() says who can take it (available, working, restricted with why).
  review_handoff marks it for the person's review when it is done.
- A file for review: a room's work that changed files, or one marked for the person's review, waits for the person
  (status needs_input, review.state "awaiting_person") instead of the delegating bot's review, and the room gets one
  card from the bot carrying the files ({name, url, revision}).
- Review with pins: the person's notes at points of a file ({n, x, y, text}); approve settles the work and releases
  only the assignments that depended on it (publishing stays separate); feedback sends it back with the notes.
- Compare revisions: each file's versions, one per run that changed it, from the card's own file checkpoints.

Only the person acts here (routes/bot_peer_routes.py, owner-checked). Nothing is sent outside Kairos.
"""
from __future__ import annotations

import time
from pathlib import Path
from typing import Optional

FEATURE = "bots_room_review"
MAX_PINS = 100
FILE_MAX_BYTES = 8 * 1024 * 1024
TYPES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif",
         ".svg": "image/svg+xml", ".pdf": "application/pdf", ".txt": "text/plain; charset=utf-8",
         ".md": "text/plain; charset=utf-8"}
WORKING = ("running",)


class Refused(Exception):
    def __init__(self, message: str, status: int = 409):
        super().__init__(message)
        self.status = status


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _card(node: dict) -> Optional[dict]:
    from services.task_service import task_service
    return task_service.get_task(node.get("card_id")) if node.get("card_id") else None


# -- dependencies ------------------------------------------------------------------------------------------------

def depends_on(node: dict) -> list[str]:
    """The assignments this one waits on: its card's depends_on, as assignment ids."""
    from core import bot_assignments
    card = _card(node) or {}
    wanted = set(card.get("depends_on") or [])
    if not wanted:
        return []
    return [n["id"] for n in bot_assignments.tree(node["root_id"]) if n.get("card_id") in wanted]


def dependants(node: dict) -> list[dict]:
    from core import bot_assignments
    from services.task_service import task_service
    out = []
    for other in bot_assignments.tree(node["root_id"]):
        card = task_service.get_task(other.get("card_id")) if other.get("card_id") else None
        if card and node.get("card_id") in (card.get("depends_on") or []):
            out.append(other)
    return out


def view(node: dict) -> dict:
    """The assignment as the room panel reads it."""
    review = node.get("review") or {}
    return {**node, "depends_on": depends_on(node),
            "awaiting_person": node["status"] == "needs_input" and review.get("state") == "awaiting_person"}


# -- reassign ----------------------------------------------------------------------------------------------------

def _bots(user: str) -> list[dict]:
    from services.agent_service import agent_service
    return [b for b in agent_service.list_agents() if b.get("owner_user") in (None, user) and not b.get("hidden")]


def candidates(node: dict, user: str) -> list[dict]:
    from core import bot_assignments
    from services import bot_peers
    source = node["requester"].get("bot_id")
    chain = _chain(node)
    out = []
    for bot in _bots(user):
        if bot["id"] == node["assignee_bot_id"]:
            continue
        reason = None
        if not bot.get("enabled", True):
            reason = "Turned off"
        elif bot["id"] in chain:
            reason = "Already in this chain of work"
        elif source and bot["id"] == source:
            reason = "Asked for this work"
        elif source:
            try:
                if not bot_peers.can_reach(bot_peers._bot(source), bot):
                    reason = "Not on the asking bot's Peers list"
            except KeyError:
                reason = "Not available"
        state = "restricted" if reason else "working" if bot_assignments.has_work(bot["id"]) else "available"
        out.append({"bot_id": bot["id"], "name": bot.get("name") or "", "state": state,
                    **({"reason": reason} if reason else {})})
    order = {"available": 0, "working": 1, "restricted": 2}
    return sorted(out, key=lambda c: (order[c["state"]], c["name"].lower()))


def _chain(node: dict) -> set:
    from core import bot_assignments
    seen, current = set(), node
    while current:
        seen.add(current["assignee_bot_id"])
        if current["requester"].get("bot_id"):
            seen.add(current["requester"]["bot_id"])
        current = bot_assignments.get(current["parent_id"]) if current.get("parent_id") else None
    seen.discard(node["assignee_bot_id"])
    return seen


def reassign(node: dict, user: str, to_bot_id: str, review_handoff: bool) -> dict:
    """Move it in place to another bot. Refused while it runs (stop it first) and once it is over."""
    from core import bot_assignments
    from services import agent_handoff
    from services.agent_service import agent_service
    from services.task_service import task_service
    if node["status"] in bot_assignments.TERMINAL:
        raise Refused("This work is already over.")
    card = _card(node)
    if node["status"] in WORKING or (card and card.get("status") == "running"):
        raise Refused("It is working right now. Stop it first, then reassign it.")
    choice = next((c for c in candidates(node, user) if c["bot_id"] == to_bot_id), None)
    if choice is None:
        raise Refused("That bot is not one of yours.", 404)
    if choice["state"] == "restricted":
        raise Refused(f"{choice['name']} cannot take it: {choice['reason']}.")
    moved = bot_assignments.reassign(node["id"], to_bot_id)
    bot_assignments.renew(node["id"])
    review = dict(moved.get("review") or {})
    if review_handoff:
        review["by"] = "person"
    if review.get("state") == "awaiting_person":
        review.pop("state")
    status = "queued" if moved["status"] in ("needs_input", "reviewing", "revising", "waiting") else moved["status"]
    moved = bot_assignments.update(node["id"], review=review, status=status, question=None)
    if card:
        bot = agent_service.get(to_bot_id) or {}
        source = agent_service.get(node["requester"].get("bot_id") or "") or None
        card["agent_id"] = to_bot_id
        card["partner"] = {"id": to_bot_id, "name": bot.get("name") or ""}
        if source:
            card["work_session_id"] = agent_handoff._work_thread(bot, source, node["requester"].get("session_id"),
                                                                 title=node.get("title") or "")
            bot_assignments.update(node["id"], work_session_id=card["work_session_id"])
        task_service._comment(card, "note", f"Reassigned by the person to {bot.get('name') or 'another bot'}.", "user")
        task_service._save_tasks()
        if card.get("status") not in ("ready",):
            task_service.set_card_status(card["id"], "ready")
    return view(bot_assignments.get(node["id"]))


# -- files and revisions -----------------------------------------------------------------------------------------

def _events(node: dict) -> list[dict]:
    from core import file_checkpoints
    if not node.get("card_id"):
        return []
    try:
        events = file_checkpoints.list_events(limit=50, source=f"card:{node['card_id']}")
    except Exception:
        return []
    return sorted(events, key=lambda e: e.get("created") or 0)


def revisions(node: dict) -> list[dict]:
    """Every file the work wrote, each with its versions (n = 1 for the first), newest last."""
    notes = [str(n)[:200] for n in ((node.get("review") or {}).get("notes") or [])]
    files: dict[str, dict] = {}
    for event in _events(node):
        for root in event.get("roots") or []:
            for change in root.get("changes") or []:
                path, after = str(change.get("path") or ""), change.get("after")
                if not path or not after:
                    continue
                row = files.setdefault(path, {"name": Path(path).name, "path": path, "revisions": []})
                if row["revisions"] and row["revisions"][-1]["blob"] == after:
                    continue
                n = len(row["revisions"]) + 1
                row["revisions"].append({"n": n, "at": event.get("created"), "blob": after,
                                         "url": f"/api/bot-assignments/{node['id']}/files/{n}?path={_quote(path)}",
                                         "changed": notes[n - 2] if n > 1 and len(notes) >= n - 1 else None,
                                         "_root": root.get("path")})
    out = []
    for row in files.values():
        row["revisions"] = [{k: v for k, v in r.items() if not k.startswith("_") and k != "blob"}
                            for r in row["revisions"]]
        row["revision"] = row["revisions"][-1]["n"]
        row["url"] = row["revisions"][-1]["url"]
        out.append(row)
    return out


def _quote(path: str) -> str:
    from urllib.parse import quote
    return quote(path, safe="")


def file_bytes(node: dict, path: str, n: int) -> tuple[bytes, str]:
    from core import file_checkpoints
    kind = TYPES.get(Path(path).suffix.lower())
    if kind is None:
        raise Refused("This kind of file is not shown here.", 415)
    found = []
    for event in _events(node):
        for root in event.get("roots") or []:
            for change in root.get("changes") or []:
                if str(change.get("path") or "") == path and change.get("after"):
                    if not found or found[-1][1] != change["after"]:
                        found.append((root.get("path"), change["after"]))
    if not 1 <= n <= len(found):
        raise Refused("No such revision.", 404)
    root, oid = found[n - 1]
    return file_checkpoints.read_blob(root, oid, cap=FILE_MAX_BYTES), kind


# -- the person's review ---------------------------------------------------------------------------------------------

def needs_person(node: dict) -> bool:
    """Finished work the person reviews instead of the delegating bot: marked at reassign, or a room's work that
    changed files."""
    if not enabled() or node.get("mode") != "work":
        return False
    review = node.get("review") or {}
    if review.get("by") == "person":
        return True
    return node["requester"].get("kind") == "room" and bool(revisions(node))


def waiting(node: Optional[dict]) -> bool:
    """Its result is in, and the person, who reviews it, has not decided yet."""
    return bool(node) and node["status"] == "needs_input" and (node.get("review") or {}).get("state") == "awaiting_person"


def card_waits(card: dict) -> bool:
    from core import bot_assignments
    return bool(card.get("assignment_id")) and waiting(bot_assignments.get(card["assignment_id"]))


def move_card(card_id: str, status: str, *, note: Optional[str] = None, by: str = "user",
              expect: Optional[str] = None) -> dict:
    """The person moves a card: on the board, from the Inbox, or by a reply on a channel. While its step waits for them,
    Done and Ready are their verdict, so the step is settled or goes back together with its card."""
    from core import bot_assignments
    from services.task_service import CardMoved, task_service
    card = task_service.get_task(card_id) or {}
    if not card_waits(card) or status not in ("done", "ready"):
        card = task_service.set_card_status(card_id, status, note=note, by=by, expect=expect)
        if status == "done" and card_waits(card):      # put aside while it waited, and now called done
            verdict(bot_assignments.get(card["assignment_id"]), "approve")
        return task_service.get_task(card_id)
    if expect is not None and card["status"] != expect:
        raise CardMoved(card["status"])
    node = bot_assignments.get(card["assignment_id"])
    if status == "done":
        if note:
            task_service._comment(card, "note", note, by)
        verdict(node, "approve")
    else:
        verdict(node, "feedback", note or "")
        if note:
            task_service.keep_correction(card, note)
    return task_service.get_task(card_id)


def start_person_review(node: dict, card: dict, result: str) -> None:
    """Called by agent_handoff._sync_assignment when finished work waits for the person."""
    from core import bot_assignments
    from services import bot_run_made
    review = dict(node.get("review") or {}, state="awaiting_person", queued_at=time.time())
    bot_run_made.hand_in(review, card, to_bot=False)
    bot_assignments.update(node["id"], status="needs_input", result=result[:12000], review=review,
                           question="Waiting for your review")
    _post_to_room(bot_assignments.get(node["id"]))


def _post_to_room(node: dict) -> None:
    room_id = node["requester"].get("room_id")
    if not room_id:
        return
    from services import bot_rooms
    from services.agent_service import agent_service
    try:
        if not bot_rooms.can_speak(node["assignee_bot_id"], room_id):
            return
        thread = bot_rooms.thread_or_404(room_id, node["requester"].get("thread_id"))
        bot = agent_service.get(node["assignee_bot_id"]) or {"name": "A bot"}
        files = [{"name": f["name"], "url": f["url"], "revision": f["revision"]} for f in revisions(node)]
        title = (node.get("title") or "Work")[:80]
        bot_rooms.add_row(room_id, thread["id"], "bot", f"{bot['name']}: {title} is ready for your review.",
                          kind="card", bot_id=node["assignee_bot_id"],
                          meta={"assignment_id": node["id"], "title": title, "status": node["status"],
                                "review": "awaiting_person", "files": files})
    except Exception:
        import logging
        logging.getLogger(__name__).exception("could not post the review to room %s", room_id)


def pins(node: dict) -> list[dict]:
    return list((node.get("review") or {}).get("pins") or [])


def add_pin(node: dict, x: float, y: float, text: str, revision: Optional[int] = None,
            path: Optional[str] = None) -> dict:
    from core import bot_assignments
    review = dict(node.get("review") or {})
    current = list(review.get("pins") or [])
    if len(current) >= MAX_PINS:
        raise Refused(f"At most {MAX_PINS} notes on one piece of work.")
    pin = {"n": (max((p["n"] for p in current), default=0) + 1), "x": round(x, 4), "y": round(y, 4),
           "text": text.strip(), "revision": revision, "path": path, "at": time.time(), "sent": False}
    review["pins"] = current + [pin]
    bot_assignments.update(node["id"], review=review)
    return pin


def verdict(node: dict, decision: str, text: str = "") -> dict:
    """The person's verdict on work waiting for them. approve: settled done, and the assignments that depended on it
    are released (only those; nothing is published). feedback: back to the bot with the text and the pins."""
    from core import bot_assignments
    from services import agent_handoff
    review = dict(node.get("review") or {})
    if not waiting(node):
        raise Refused("This work is not waiting for your review.")
    card = _card(node)
    from services import person_decisions
    if decision == "approve":
        review.update(state="accepted", by_person=True)
        person_decisions.keep(review, node.get("result") or "", True)
        bot_assignments.update(node["id"], review=review, question=None)
        bot_assignments.settle(node["id"], "done", node.get("result") or "", evidence=node.get("evidence"))
        from services.task_service import task_service
        if card:
            if card.get("status") != "done":
                task_service.set_card_status(card["id"], "done", note="Approved by the person.")
            agent_handoff.sync_card(task_service.get_task(card["id"]) or card)
        released = []
        for other in dependants(node):
            other_card = _card(other)
            if other_card and not task_service.waiting_on(other_card) and other["status"] not in bot_assignments.TERMINAL:
                released.append({"assignment_id": other["id"], "bot_id": other["assignee_bot_id"],
                                 "title": other.get("title") or ""})
        return {"verdict": "approve", "assignment": view(bot_assignments.get(node["id"])), "released": released}
    unsent = [p for p in review.get("pins") or [] if not p.get("sent")]
    lines = [text.strip()] if text.strip() else []
    lines += [f"{p['n']}. at {round(p['x'] * 100)}% across, {round(p['y'] * 100)}% down"
              + (f" of {Path(p['path']).name}" if p.get("path") else "") + f": {p['text']}" for p in unsent]
    if not lines:
        raise Refused("Write what to change, or pin a note on the file.", 422)
    bot_assignments.renew(node["id"])
    notes = "\n".join(lines)
    # For the bot that asked: without the file's name, which a teammate chose.
    person_decisions.keep(review, node.get("result") or "", False, [text.strip()] + [
        f"{p['n']}. at {round(p['x'] * 100)}% across, {round(p['y'] * 100)}% down: {p['text']}" for p in unsent])
    review["pins"] = [dict(p, sent=True) if not p.get("sent") else p for p in review.get("pins") or []]
    review.update(state="revising", rounds=int(review.get("rounds") or 0) + 1,
                  notes=(review.get("notes") or []) + [notes[:2000]])
    bot_assignments.update(node["id"], review=review, status="revising", question=None)
    if card:
        agent_handoff.person_feedback(card, node, notes, review["rounds"])
    return {"verdict": "feedback", "assignment": view(bot_assignments.get(node["id"])), "released": []}
