"""The morning send queue (2.4.0 field report item 17; host feature `morning_send_queue`, built on email_batches).

A chat, bot or routine never sends in this path: it queues a draft (`queue_send`, which only writes here). In the
morning the owner reads the queue in Settings > Safety and approves each with one tap. An approval is bound to a hash of
the exact recipients and body the owner saw (core/send_rules.py digest): if either changed since, the approval is
refused and the owner looks again. An approved message becomes a one-message batch (services/email_batches.py), and
the scheduler's own step, with no AI in it, sends exactly that after judging it again (the kill switch, the blocked
list, the daily limits, the 72-hour rule, the guard; core/send_rules.py through email_batches.send_due).

Editing a queued message puts it back to "queued": it needs a new approval. The queue is the owner's, in their account's
folder, and only the owner's own routes approve, edit or reject: no tool does.
"""
from __future__ import annotations

import threading
import time
import uuid
from typing import Optional

from core.atomic_io import read_json, write_json_atomic

FEATURE = "morning_send_queue"
TOOL_NAMES = frozenset({"queue_send", "list_send_queue"})
MAX_QUEUED = 100
KEEP_DAYS = 7
_LOCK = threading.Lock()


class QueueError(ValueError):
    pass


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _file() -> str:
    from core import accounts
    return accounts.path("send_queue.json")


def _load() -> list[dict]:
    return [r for r in read_json(_file(), []) if isinstance(r, dict)]


def _save(rows: list[dict]) -> None:
    write_json_atomic(_file(), rows[-300:])


def _hash(message: dict) -> str:
    from core import send_rules
    return send_rules.digest([a.lower() for a in (message.get("to") or []) + (message.get("cc") or [])], [],
                             f"{message.get('subject') or ''}\n{message.get('body') or ''}")


def queue(owner: str, args: dict, *, source: str = "", agent_id: Optional[str] = None) -> dict:
    """Keep one draft for the owner's approval. Validated as send_email is (a connected account that may send, the
    blocked list). Nothing is sent."""
    from core import email_send
    try:
        message = email_send.validate({"from_account": args.get("from_account"), "to": args.get("to"), "cc": args.get("cc"),
                                       "subject": args.get("subject"), "body": args.get("body")}, owner)
    except ValueError as problem:
        raise QueueError(str(problem)) from None
    with _LOCK:
        rows = _load()
        if len([r for r in rows if r.get("owner") == owner and r["status"] == "queued"]) >= MAX_QUEUED:
            raise QueueError(f"The queue already holds {MAX_QUEUED} drafts; the owner clears it first.")
        row = {"id": uuid.uuid4().hex[:12], "owner": owner, "status": "queued", "created_at": time.time(),
               "source": str(source)[:120], "agent_id": agent_id,
               "message": {k: message.get(k) for k in ("from", "to", "cc", "subject", "body")},
               "hash": _hash(message), "note": str(args.get("note") or "")[:300]}
        rows.append(row)
        _save(rows)
    return {"id": row["id"], "hash": row["hash"]}


def _view(row: dict, batches: dict) -> dict:
    out = {k: row.get(k) for k in ("id", "status", "created_at", "source", "hash", "note", "approved_at")}
    out["message"] = dict(row["message"])
    if row.get("batch_id"):
        batch = batches.get(row["batch_id"]) or {}
        message = (batch.get("messages") or [{}])[0]
        out["status"] = {"pending": "approved", "sending": "sending", "sent": "sent", "held": "held",
                         "failed": "failed", "unsure": "unsure", "cancelled": "rejected",
                         "skipped": "skipped"}.get(message.get("status"), row["status"])
        out["result"] = message.get("note") or ""
        out["message_id"] = message.get("message_id")
    return out


def list_for(owner: str, now: Optional[float] = None) -> list[dict]:
    from services import email_batches
    now = time.time() if now is None else now
    batches = {b["id"]: b for b in email_batches._load()}
    return [_view(r, batches) for r in reversed(_load()) if r.get("owner") == owner
            and (r["status"] == "queued" or now - float(r.get("approved_at") or r["created_at"]) <= KEEP_DAYS * 86400)]


def _find(rows: list[dict], owner: str, item_id: str) -> dict:
    row = next((r for r in rows if r.get("id") == item_id and r.get("owner") == owner), None)
    if row is None:
        raise QueueError("That draft is not in your queue.")
    return row


def approve(owner: str, items: list[dict], *, now: Optional[float] = None) -> dict:
    """The owner's approval, one tap each. Each item is {id, hash}: the hash the owner was shown. A draft that changed
    since is refused (and stays queued); the rest are approved and handed to the batch sender."""
    from services import email_batches
    now = time.time() if now is None else now
    approved, refused = [], []
    with _LOCK:
        rows = _load()
        for item in items or []:
            try:
                row = _find(rows, owner, str((item or {}).get("id") or ""))
            except QueueError as problem:
                refused.append({"id": (item or {}).get("id"), "why": str(problem)})
                continue
            if row["status"] != "queued":
                refused.append({"id": row["id"], "why": f"It is already {row['status']}."})
            elif (item or {}).get("hash") != row["hash"] or _hash(row["message"]) != row["hash"]:
                refused.append({"id": row["id"], "why": "It changed since you looked. Read it again, then approve."})
            else:
                try:
                    as_text = {**row["message"], "to": ", ".join(row["message"]["to"]),
                               "cc": ", ".join(row["message"].get("cc") or [])}
                    planned = email_batches.plan(owner, from_account=row["message"]["from"], messages=[as_text],
                                                 start_at=None, spacing_seconds=0, skip_if_replied=False, now=now)
                except email_batches.BatchError as problem:
                    refused.append({"id": row["id"], "why": str(problem)})
                    continue
                if _hash(planned["messages"][0]) != row["hash"]:
                    refused.append({"id": row["id"], "why": "It changed since you looked. Read it again, then approve."})
                    continue
                batch = email_batches.save(owner, planned, approved_by=owner, agent_id=row.get("agent_id"))
                row.update(status="approved", approved_at=now, batch_id=batch["id"], approved_hash=row["hash"])
                approved.append(row["id"])
        _save(rows)
    return {"approved": approved, "refused": refused}


def reject(owner: str, ids: list[str]) -> int:
    count = 0
    with _LOCK:
        rows = _load()
        for item_id in ids or []:
            row = _find(rows, owner, str(item_id))
            if row["status"] == "queued":
                row["status"] = "rejected"
                count += 1
        _save(rows)
    return count


def edit(owner: str, item_id: str, changes: dict) -> dict:
    """The owner edits a queued draft; it stays queued with a new hash, so the old view cannot be approved."""
    from core import email_send
    with _LOCK:
        rows = _load()
        row = _find(rows, owner, item_id)
        if row["status"] != "queued":
            raise QueueError("Only a draft still waiting can be edited.")
        merged = {**row["message"], **{k: v for k, v in (changes or {}).items() if k in ("to", "cc", "subject", "body")}}
        try:
            message = email_send.validate({"from_account": merged["from"], "to": merged["to"] if isinstance(merged["to"], str)
                                           else ", ".join(merged["to"]), "cc": merged.get("cc") if isinstance(merged.get("cc"), str)
                                           else ", ".join(merged.get("cc") or []), "subject": merged["subject"],
                                           "body": merged["body"]}, owner)
        except ValueError as problem:
            raise QueueError(str(problem)) from None
        row["message"] = {k: message.get(k) for k in ("from", "to", "cc", "subject", "body")}
        row["hash"] = _hash(message)
        _save(rows)
    return _view(row, {})
