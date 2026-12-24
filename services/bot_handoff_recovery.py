"""What the person can do when a handoff fails: retry, reassign, or finish with what is done (2.4.0, Bots §2; host
feature `handoff_partial_finish`, off by default).

- Retry: a card that is blocked (and whose assignment is not over) goes back to Ready, as a person's Blocked -> Ready.
- Reassign: the room review's own route (POST /api/bot-assignments/{id}/reassign, services/bot_room_review.py) moves
  work that is not over to a candidate; this module only says whether it is offered.
- Finish with partial results: the job is settled with the parts that were completed, each named with its result,
  and the parts that were not, each with why. Work still queued under it is stopped first, so nothing lands after
  the job is closed. Nothing is re-run and nothing is charged again: only stored results are read.

The job is the failed assignment's parent when a bot delegated it, else the assignment itself (a person's own
handoff); a finished job keeps its record, with the partial summary in `partial`.
"""
import time
from typing import Optional

FEATURE = "handoff_partial_finish"
RESULT_CHARS = 1500


class Refused(ValueError):
    pass


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _failed(node: dict) -> bool:
    from core import bot_assignments
    return node["status"] in ("failed", "escalated") or (node["status"] == "cancelled" and node.get("outcome") != "partial") \
        or (node["status"] not in bot_assignments.TERMINAL and bool(node.get("blocker")))


def _job(node: dict) -> dict:
    from core import bot_assignments
    if node.get("parent_id"):
        parent = bot_assignments.get(node["parent_id"])
        if parent is not None:
            return parent
    return node


def _children(job: dict) -> list[dict]:
    from core import bot_assignments
    return [n for n in bot_assignments.tree(job["root_id"]) if n.get("parent_id") == job["id"]]


def options(node: dict) -> dict:
    """{retry, reassign, finish_partial, why} for an assignment the person owns."""
    from core import bot_assignments
    from services.task_service import task_service
    card = task_service.get_task(node.get("card_id")) if node.get("card_id") else None
    over = node["status"] in bot_assignments.TERMINAL
    retry = bool(card) and card.get("status") == "blocked" and not over
    try:
        from services import bot_room_review
        reassign = bot_room_review.enabled() and not over
    except Exception:
        reassign = False
    job = _job(node)
    done = [c for c in _children(job) if c["status"] == "completed"] if job is not node else []
    finish = enabled() and _failed(node) and (job["status"] not in bot_assignments.TERMINAL or job is node)
    why = "" if finish else ("Finishing with what is done is not available on this Kairos." if not enabled()
                             else "Nothing here has failed.")
    return {"retry": retry, "reassign": reassign, "finish_partial": finish, "completed_parts": len(done), "why": why}


def _summary(job: dict) -> tuple[str, list[dict]]:
    parts, lines = [], []
    for child in sorted(_children(job), key=lambda n: n.get("created_at") or 0):
        label = child.get("title") or child.get("done_when") or child["id"]
        if child["status"] == "completed":
            text = (child.get("result") or "").strip()[:RESULT_CHARS]
            parts.append({"id": child["id"], "title": label, "done": True})
            lines.append(f"Done: {label}\n{text}" if text else f"Done: {label}")
        else:
            reason = child.get("last_error") or child.get("outcome") or child["status"]
            parts.append({"id": child["id"], "title": label, "done": False, "why": reason})
            lines.append(f"Not done: {label} ({reason})")
    return "\n\n".join(lines), parts


def finish_partial(aid: str, *, by: str = "person", now: Optional[float] = None) -> dict:
    if not enabled():
        raise Refused("Finishing with what is done is not available on this Kairos.")
    from core import bot_assignments
    now = time.time() if now is None else now
    node = bot_assignments.get(aid)
    if node is None:
        raise KeyError(aid)
    if not _failed(node):
        raise Refused("Nothing here has failed; let the work finish, or stop it.")
    job = _job(node)
    if job is not node and job["status"] in bot_assignments.TERMINAL:
        raise Refused("This job is already over.")
    for child in _children(job):
        if child["status"] not in bot_assignments.TERMINAL:
            bot_assignments.cancel(child["id"], "stopped")
    text, parts = _summary(job)
    if job is node:
        # A person's own handoff: the assignment is already over; record what it left.
        from services.task_service import task_service
        card = task_service.get_task(node.get("card_id")) if node.get("card_id") else None
        last = next((c["text"] for c in reversed((card or {}).get("comments") or []) if c.get("kind") == "result"), "")
        text = text or (f"Done so far:\n{last[:RESULT_CHARS]}" if last else "Nothing was finished.")
    record = {"at": now, "by": by, "parts": parts, "text": text[:12000], "from": aid}
    if job["status"] in bot_assignments.TERMINAL:
        bot_assignments.update(job["id"], partial=record)
    else:
        bot_assignments.update(job["id"], partial=record)
        bot_assignments.settle(job["id"], "partial", "Finished with partial results.\n\n" + text,
                               evidence=job.get("evidence"))
    return {"job_id": job["id"], "partial": record, "assignment": bot_assignments.get(job["id"])}
