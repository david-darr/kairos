"""The morning send queue (2.4.0 field report item 17; host feature `morning_send_queue`, built on email_batches).

A chat, bot or routine never sends in this path: it queues a draft (`queue_send`, which only writes here). In the
morning the owner reads the queue in Settings > Safety and approves each with one tap. An approval is bound to a hash of
the exact recipients and body the owner saw (core/send_rules.py digest): if either changed since, the approval is
refused and the owner looks again. An approved message becomes a one-message batch (services/email_batches.py), and
the scheduler's own step, with no AI in it, sends exactly that after judging it again (the kill switch, the blocked
list, the daily limits, the 72-hour rule, the guard; core/send_rules.py through email_batches.send_due).

A row says who is on Cc and whether the turn that wrote it had read outside content (`outside`), so the owner approves with
both in front of them; the owner's own edit does not take that line away.

Editing a queued message puts it back to "queued": it needs a new approval. The queue is the owner's, in their account's
folder, and only the owner's own routes approve, edit or reject: no tool does.

A row is an email unless its kind is "text" (services/send_queue_texts.py, host feature `morning_queue_texts`).
"""
from __future__ import annotations

import threading
import time
import uuid
from typing import Optional

from core.accounts import same_person
from core.atomic_io import newest, read_json, write_json_atomic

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
    """The newest 300, and every draft that waits for the owner and every approved text that has not gone."""
    write_json_atomic(_file(), newest(rows, 300, lambda r: r.get("status") == "queued" or (
        r.get("kind") and r.get("status") in ("approved", "sending"))))


def _hash(message: dict) -> str:
    from core import send_rules
    return send_rules.digest([a.lower() for a in (message.get("to") or []) + (message.get("cc") or [])], [],
                             f"{message.get('subject') or ''}\n{message.get('body') or ''}")


def _hash_of(row: dict) -> str:
    from services import send_queue_texts
    return send_queue_texts.text_hash(row["message"]) if send_queue_texts.is_text(row) else _hash(row["message"])


def queue(owner: str, args: dict, *, source: str = "", agent_id: Optional[str] = None, outside: bool = False) -> dict:
    """Keep one draft for the owner's approval. Validated as send_email is (a connected account that may send, the
    blocked list). Nothing is sent."""
    from core import email_send
    try:
        message = email_send.validate({"from_account": args.get("from_account"), "to": args.get("to"), "cc": args.get("cc"),
                                       "subject": args.get("subject"), "body": args.get("body")}, owner)
    except ValueError as problem:
        raise QueueError(str(problem)) from None
    return add(owner, {k: message.get(k) for k in ("from", "to", "cc", "subject", "body")}, _hash(message),
               source=source, agent_id=agent_id, note=args.get("note"), outside=outside)


def add(owner: str, message: dict, hashed: str, *, kind: str = "", source: str = "", agent_id: Optional[str] = None, note=None,
        outside: bool = False) -> dict:
    with _LOCK:
        rows = _load()
        if len([r for r in rows if r["status"] == "queued" and same_person(r.get("owner"), owner)]) >= MAX_QUEUED:
            raise QueueError(f"The queue already holds {MAX_QUEUED} drafts; the owner clears it first.")
        row = {"id": uuid.uuid4().hex[:12], "owner": owner, "status": "queued", "created_at": time.time(),
               "source": str(source)[:120], "agent_id": agent_id,
               "message": message, "hash": hashed, "note": str(note or "")[:300], "outside": bool(outside), **({"kind": kind} if kind else {})}
        rows.append(row)
        _save(rows)
    return {"id": row["id"], "hash": row["hash"]}


def _view(row: dict, batches: dict) -> dict:
    out = {k: row.get(k) for k in ("id", "status", "created_at", "source", "hash", "note", "approved_at")}
    out["message"], out["outside"], out["restored"] = dict(row["message"]), bool(row.get("outside")), bool(row.get("restored"))
    if row.get("kind"):
        return {**out, "kind": row["kind"], "result": row.get("result") or ""}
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
    return [_view(r, batches) for r in reversed(_load()) if same_person(r.get("owner"), owner)
            and (r["status"] == "queued" or now - float(r.get("approved_at") or r["created_at"]) <= KEEP_DAYS * 86400)]


def _find(rows: list[dict], owner: str, item_id: str) -> dict:
    row = next((r for r in rows if r.get("id") == item_id and same_person(r.get("owner"), owner)), None)
    if row is None:
        raise QueueError("That draft is not in your queue.")
    return row


def approve(owner: str, items: list[dict], *, now: Optional[float] = None) -> dict:
    """The owner's approval, one tap each. Each item is {id, hash}: the hash the owner was shown. A draft that changed
    since is refused (and stays queued); the rest are approved and handed to the batch sender."""
    from services import email_batches, send_queue_texts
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
            elif send_queue_texts.is_text(row) and not send_queue_texts.enabled():
                refused.append({"id": row["id"], "why": "Texts in the queue are off on this Kairos."})
            elif (item or {}).get("hash") != row["hash"] or _hash_of(row) != row["hash"]:
                refused.append({"id": row["id"], "why": "It changed since you looked. Read it again, then approve."})
            elif send_queue_texts.is_text(row):
                send_queue_texts.approve_row(row, now)
                approved.append(row["id"])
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
            if row["status"] == "queued" or (row.get("kind") and row["status"] == "approved"):   # a text still waiting to go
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
        if row.get("kind"):
            from services import send_queue_texts
            row["message"]["body"] = send_queue_texts.clean_body((changes or {}).get("body", row["message"]["body"]))
            row["hash"] = _hash_of(row)
            _save(rows)
            return _view(row, {})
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
