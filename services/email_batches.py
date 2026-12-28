"""Scheduled email sending and batch mailing: approve the exact list once, then send it spaced out (2.4.0, a user's
field report; host feature `email_batches`).

Before: an email went now or not at all, and a mailing meant one approval card per message, or a model looping
send_email in one turn with nothing between the sends.

- A batch is one or more messages from one of the person's connected accounts, each to its own recipients, with a
  start time and a spacing (one message is a scheduled send). Every message is checked as send_email checks it
  (core/email_send.py validate: a connected account that may send, the blocked-recipient list).
- One approval, through the one gate (core/permissions.py decide, always asked: no rule or Auto stands in), for the
  exact list. The approval is bound to a hash of every message; a batch whose messages changed is never sent.
- The scheduler's tick (core/task_scheduler.py) sends what is due, one message at a time, spaced. Right before each:
  the kill switch, the blocked list and the account (email_send.send does these), and with skip_if_replied, a reply
  from that recipient since the batch was made skips them.
- Never twice, and never after a cancel: a message is claimed (`_claim`: still pending, its batch still approved and
  unchanged) and marked "sending" before it goes. One found "sending" later (Kairos closed mid-send) is
  not sent again: it is marked "unsure", and the owner is told to check Sent.
- Cancel: the whole batch, or one recipient, until it is sent. Changing a message means cancelling and approving a
  new batch.

The batch is the owner's (core/task_scope.py or the session's owner), kept in their account's folder. Tests use fakes:
nothing is sent.
"""
from __future__ import annotations

import hashlib
import json
import logging
import threading
import time
import uuid
from datetime import datetime
from typing import Optional

from core.accounts import same_person
from core.atomic_io import newest, read_json, write_json_atomic

logger = logging.getLogger(__name__)

FEATURE = "email_batches"
MAX_MESSAGES = 200
MIN_SPACING = 60
MAX_SPACING = 24 * 3600
MAX_AHEAD_DAYS = 60
STUCK_SECONDS = 600
REPLY_CHECK_HOURS = 12        # an inbox that cannot be read is asked again this long, then the message is held
REPLY_CHECK_WAIT = 300
REPLY_CHECK_TRIES = 12        # and never held on fewer looks than this
_LOCK = threading.Lock()
TOOL_NAMES = frozenset({"schedule_email", "send_email_batch", "list_email_batches", "cancel_email_batch"})


class BatchError(ValueError):
    pass


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _file() -> str:
    from core import accounts
    return accounts.path("email_batches.json")


def _load() -> list[dict]:
    return [row for row in read_json(_file(), []) if isinstance(row, dict)]


def _save(rows: list[dict]) -> None:
    """The newest 200, and every batch that still has something to send or one on its way."""
    write_json_atomic(_file(), newest(rows, 200, lambda b: b.get("status") == "approved" or any(
        m.get("status") == "sending" for m in b.get("messages") or [])))


def _digest(messages: list[dict]) -> str:
    keep = [{k: m.get(k) for k in ("from", "to", "cc", "subject", "body", "send_at")} for m in messages]
    return hashlib.sha256(json.dumps(keep, sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()


def _when(value, now: float) -> Optional[float]:
    """The time asked for, also one that has passed (`late`). None: no time was given."""
    if value in (None, ""):
        return None
    try:
        at = datetime.fromisoformat(str(value)).timestamp() if not isinstance(value, (int, float)) else float(value)
    except ValueError:
        raise BatchError("start_at is a date and time like 2026-12-21T09:00, in the person's local time.") from None
    if at > now + MAX_AHEAD_DAYS * 86400:
        raise BatchError(f"Schedule it at most {MAX_AHEAD_DAYS} days ahead.")
    return at


LATE_SECONDS = 60       # a time in the minute that just began is now, not a time that was missed


def late(planned: dict) -> str:
    """The warning when the time asked for has passed: a yes would send at once. It names that time and not how long ago
    it was, so the words stay the same between the question and the step (services/task_park.covers)."""
    if not planned.get("late"):
        return ""
    at = datetime.fromtimestamp(planned["asked_for"]).astimezone()
    first = "the first email goes" if len(planned["messages"]) > 1 else "the email goes"
    return f"The time it was meant to go, {at:%a %d %b %Y %H:%M}, has passed. If you approve, {first} at once."


def plan(owner: str, *, from_account: str, messages: list[dict], start_at=None, spacing_seconds: int = 300,
         skip_if_replied: bool = True, now: Optional[float] = None) -> dict:
    """Check every message and lay them out in time. Raises BatchError with what to fix. Nothing is saved."""
    from core import email_send
    now = time.time() if now is None else now
    if not isinstance(messages, list) or not 1 <= len(messages) <= MAX_MESSAGES:
        raise BatchError(f"A batch has 1 to {MAX_MESSAGES} messages.")
    try:
        spacing = int(spacing_seconds)
    except (TypeError, ValueError):
        raise BatchError("spacing is a whole number of minutes.") from None
    if len(messages) > 1 and not MIN_SPACING <= spacing <= MAX_SPACING:
        raise BatchError("Space the messages 1 minute to 24 hours apart.")
    asked_for = _when(start_at, now)
    start = now if asked_for is None else max(asked_for, now)
    checked = []
    for index, raw in enumerate(messages):
        if not isinstance(raw, dict):
            raise BatchError(f"Message {index + 1} needs to, subject and body.")
        try:
            message = email_send.validate({"from_account": from_account, "to": raw.get("to"), "cc": raw.get("cc"),
                                           "subject": raw.get("subject"), "body": raw.get("body")}, owner)
        except ValueError as problem:
            raise BatchError(f"Message {index + 1}: {problem}") from None
        message.update(send_at=start + index * spacing, status="pending")
        message.pop("in_reply_to", None)
        checked.append(message)
    return {"from": checked[0]["from"], "messages": checked, "spacing": spacing, "start": start, "asked_for": asked_for,
            "late": asked_for is not None and asked_for < now - LATE_SECONDS, "skip_if_replied": bool(skip_if_replied), "hash": _digest(checked)}


SHOWN, SUBJECT, TEXT = 50, 80, 1200     # what the card itself has room for; `whole` opens the rest
MAX_WHOLE = 200_000


def _line(number: int, message: dict, subject: Optional[int] = None) -> str:
    cc = f" (Cc {', '.join(message['cc'])})" if message.get("cc") else ""
    return f"{number}. {', '.join(message['to'])}{cc}: {message['subject'][:subject]}"


def _differ(messages: list[dict]) -> bool:
    return any(m["body"] != messages[0]["body"] for m in messages)


def whole(planned: dict) -> Optional[list[dict]]:
    """What the card shortens or leaves out, in full, for its Show all: every text when they differ, else the whole list and
    the one text. None when the card already says it all. The yes is for every message, so each can be read first."""
    messages = planned["messages"]
    if _differ(messages):
        entries = [{"label": _line(i + 1, m), "value": m["body"]} for i, m in enumerate(messages)]
    elif len(messages) > SHOWN or len(messages[0]["body"]) > TEXT or any(len(m["subject"]) > SUBJECT for m in messages):
        entries = [{"label": "Everyone it goes to", "value": "\n".join(_line(i + 1, m) for i, m in enumerate(messages))},
                   {"label": "The whole text", "value": messages[0]["body"]}]
    else:
        return None
    out, room = [], MAX_WHOLE
    for index, entry in enumerate(entries):
        if len(entry["value"]) > room:
            left = len(entries) - index
            return [*out, {"label": "", "value": f"The last {left} of these texts are not shown: together they are too long for one "
                                                 "question. To read them all first, ask for a smaller batch."}]
        out.append(entry)
        room -= len(entry["value"])
    return out


def describe(planned: dict) -> tuple[str, str]:
    """The approval card: one line, then everyone it goes to, copies too, and the first message; `whole` has the rest."""
    count = len(planned["messages"])
    first = planned["messages"][0]
    # Without a time of its own it goes when the person says yes, however long the question waited.
    at_once = planned.get("late") or planned.get("asked_for") is None
    start = datetime.fromtimestamp(planned["start"]).astimezone().strftime("%a %d %b %H:%M")
    title = (f"Send {count} emails from {planned['from']}, {round(planned['spacing'] / 60)} min apart"
             + (", starting as soon as you approve" if at_once else f" from {start}")
             if count > 1 else f"Send an email from {planned['from']} " + ("as soon as you approve" if at_once else f"at {start}"))
    lines = [_line(i + 1, m, SUBJECT) for i, m in enumerate(planned["messages"][:SHOWN])]
    more = f"\n...and {count - SHOWN} more" if count > SHOWN else ""
    differ = "\nThey have different texts. Show all opens every one." if _differ(planned["messages"]) else ""
    replied = "\nAnyone who replies before their turn is skipped." if planned["skip_if_replied"] and count > 1 else ""
    return title, ("\n".join(lines) + more + differ + replied + f"\n\nFirst message:\n{first['body'][:TEXT]}")


KEEP_FINISHED_DAYS = 7     # a finished batch stays on the Scheduled emails list this long (design, section 5)


def save(owner: str, planned: dict, *, approved_by: str, agent_id: Optional[str] = None) -> dict:
    batch = {"id": uuid.uuid4().hex[:12], "owner": owner, "from": planned["from"], "status": "approved",
             **({"agent_id": agent_id} if agent_id else {}),
             "hash": planned["hash"], "spacing": planned["spacing"], "skip_if_replied": planned["skip_if_replied"],
             "created_at": time.time(), "approved_by": approved_by, "messages": planned["messages"]}
    with _LOCK:
        rows = _load()
        rows.append(batch)
        _save(rows)
    return batch


def _last_time(batch: dict) -> float:
    return max([float(m.get("sent_at") or m.get("send_at") or 0) for m in batch["messages"]] + [batch["created_at"]])


def list_for(owner: str, now: Optional[float] = None) -> list[dict]:
    """The owner's batches, newest first, without bodies; a finished one drops off after KEEP_FINISHED_DAYS."""
    now = time.time() if now is None else now
    out = []
    for batch in reversed(_load()):
        if not same_person(batch.get("owner"), owner):
            continue
        if batch["status"] != "approved" and _last_time(batch) < now - KEEP_FINISHED_DAYS * 86400:
            continue
        out.append({"id": batch["id"], "from": batch["from"], "status": batch["status"],
                    "created_at": batch["created_at"], "agent_id": batch.get("agent_id"),
                    "messages": [{"to": m["to"], "cc": m.get("cc") or [], "subject": m["subject"], "status": m["status"],
                                  "send_at": m["send_at"], "sent_at": m.get("sent_at"), "note": m.get("note")}
                                 for m in batch["messages"]]})
    return out


def _own(rows: list[dict], owner: str, batch_id: str) -> Optional[dict]:
    return next((b for b in rows if b.get("id") == batch_id and same_person(b.get("owner"), owner)), None)


def cancel(owner: str, batch_id: str, recipient: Optional[str] = None) -> dict:
    """Cancel a whole batch, or the messages to one recipient, that are not sent yet."""
    with _LOCK:
        rows = _load()
        batch = _own(rows, owner, batch_id)
        if batch is None:
            raise BatchError("No batch of yours has that id. Use list_email_batches.")
        wanted = recipient.strip().lower() if isinstance(recipient, str) and recipient.strip() else None
        changed = 0
        for message in batch["messages"]:
            if message["status"] == "pending" and (wanted is None or wanted in [a.lower() for a in message["to"]]):
                message["status"], message["note"] = "cancelled", "cancelled by the person"
                changed += 1
        if wanted is None and batch["status"] == "approved":
            batch["status"] = "cancelled"
        _save(rows)
    return {"cancelled": changed, "batch": batch_id}


def undo_cancel(owner: str, batch_id: str, recipient: str, now: Optional[float] = None) -> dict:
    """The Undo of cancelling one recipient: their cancelled messages whose time has not come go back to pending.
    The batch's approval covered them; nothing new is added."""
    now = time.time() if now is None else now
    wanted = str(recipient or "").strip().lower()
    with _LOCK:
        rows = _load()
        batch = _own(rows, owner, batch_id)
        if batch is None:
            raise BatchError("No batch of yours has that id.")
        restored = 0
        for message in batch["messages"]:
            if (message["status"] == "cancelled" and message.get("note") == "cancelled by the person"
                    and wanted in [a.lower() for a in message["to"]] and float(message["send_at"]) > now):
                message["status"], message["note"] = "pending", None
                restored += 1
        if restored and batch["status"] in ("cancelled", "done"):
            batch["status"] = "approved"
        _save(rows)
    return {"restored": restored, "batch": batch_id}


async def _replied(owner: str, batch: dict, address: str) -> bool:
    from core import email_read
    since = datetime.fromtimestamp(batch["created_at"]).date()
    found = await email_read.list_messages(owner, account=batch["from"], folder="inbox", query=f"from:{address}",
                                           since=since, limit=5)
    return any(address in str(row.get("from") or "").lower() for row in found.get("rows") or [])


async def send_due(now: Optional[float] = None) -> list[str]:
    """Send what is due in this account's approved batches, one message per batch per pass. Returns what it did."""
    if not enabled():
        return []
    from core import accounts, email_send
    from services import send_guard
    now = time.time() if now is None else now
    done = []
    _settle_cut_off(now)
    for batch in [b for b in _load() if b.get("status") == "approved" and accounts.mine(b.get("owner"))]:
        message = _next_due(batch, now)
        if message is None:
            continue
        index = batch["messages"].index(message)
        if _digest(batch["messages"]) != batch["hash"]:
            if _mark(batch["id"], index, "held", "the batch changed after it was approved; nothing more is sent", was="pending"):
                _set_status(batch["id"], "held")
            done.append(f"{batch['id']}: held")
            continue
        address = message["to"][0].lower()
        if batch.get("skip_if_replied") and len(batch["messages"]) > 1:
            try:
                if await _replied(batch["owner"], batch, address):
                    _mark(batch["id"], index, "skipped", "they replied", was="pending")
                    done.append(f"{batch['id']}: skipped {address}")
                    continue
            except Exception as problem:  # noqa: BLE001 - unread is not "no reply": not sent this pass
                why = f"could not check for a reply: {str(problem)[:160]}"
                # Counted from the first look that failed, and by looks: the hours the computer was off are not tries.
                since, tries = float(message.get("check_from") or now), int(message.get("check_tries") or 0) + 1
                if now - since < REPLY_CHECK_HOURS * 3600 or tries < REPLY_CHECK_TRIES:
                    _mark(batch["id"], index, "pending", f"{why}; it is checked again before it goes", was="pending",
                          check_at=now + REPLY_CHECK_WAIT, check_from=since, check_tries=tries)
                    continue
                if _mark(batch["id"], index, "held", why, was="pending"):
                    _tell_unread(batch["id"], message, tries)
                    done.append(f"{batch['id']}: held {address}")
                continue
        from core import send_rules
        args = {"to": ", ".join(message["to"]), "cc": ", ".join(message.get("cc") or []), "subject": message["subject"],
                "body": message["body"], "from_account": message["from"]}
        # The hard send rules again, right before it goes (limits, 72 hours, quiet hours, the lists, the guard): a
        # queued or scheduled send is judged when it goes, not only when it was approved.
        held = await send_rules.refusal("none", "send_email", args, agent_id=batch.get("agent_id"), owner=batch["owner"])
        if not held:
            if not _claim(batch["id"], index):
                continue   # cancelled, changed or taken by another pass while it was being checked: nothing goes or counts
            held = send_rules.after_allow("none", "send_email", args, agent_id=batch.get("agent_id"), owner=batch["owner"])
        if held:
            _mark(batch["id"], index, "held", held[:300], was=("pending", "sending"))
            done.append(f"{batch['id']}: held {address}")
            continue
        try:
            result = await email_send.send({**message, "in_reply_to": None}, batch["owner"])
        except email_send.Unconfirmed as problem:   # it may be out: the third state, so a repeat of it is held (send_guard)
            _mark(batch["id"], index, "unsure", str(problem)[:240])
            send_guard.record(message, _owner_now(batch), "unsure", str(problem))
            _tell_unsure(batch["id"], index, message, "the mail server gave no answer")
            done.append(f"{batch['id']}: unsure {address}")
            continue
        except Exception as problem:  # noqa: BLE001 - said on the message, never retried blind
            _mark(batch["id"], index, "failed", str(problem)[:240])
            send_guard.record(message, _owner_now(batch), "failed", str(problem))
            done.append(f"{batch['id']}: failed {address}")
            continue
        _mark(batch["id"], index, "sent", "", sent_at=time.time(),
              **({"message_id": str(result.get("id"))} if isinstance(result, dict) and result.get("id") else {}))
        send_guard.record(message, _owner_now(batch), "sent", f"batch {batch['id']}")
        done.append(f"{batch['id']}: sent {address}")
    _finish_batches()
    return done


def _owner_now(batch: dict) -> Optional[str]:
    """Whose record a send belongs in once it has gone. Nobody's when their account was deleted meanwhile
    (services/account_closing.py): a new account of the same name has sent nothing."""
    return next((b.get("owner") for b in _load() if b.get("id") == batch["id"]), batch["owner"])


def _tell_unsure(batch_id: str, index: int, message: dict, why: str) -> None:
    from services import field_alerts
    field_alerts.tell_owner_soon(f"batch-unsure:{batch_id}:{index}",
                                 f"Kairos: one email of a batch to {', '.join(message['to'])} may or may not have gone ({why}). "
                                 "Check Sent; it will not be sent again by itself.")


def _tell_unread(batch_id: str, message: dict, tries: int) -> None:
    from services import field_alerts
    field_alerts.tell_owner_soon(f"batch-unread:{batch_id}",
                                 f"Kairos: an email of a batch to {', '.join(message['to'])} was not sent. The inbox "
                                 f"could not be read to see whether they had replied ({tries} tries over more than {REPLY_CHECK_HOURS} hours).")


def _settle_cut_off(now: float) -> None:
    """A message still "sending" long after it was taken: Kairos closed meanwhile. The owner is told to look in Sent, also
    when they cancelled the rest of its batch. One of a deleted account is only marked."""
    from core import accounts
    for batch in [b for b in _load() if accounts.mine(b.get("owner")) or b.get("was_owner")]:
        for index, message in enumerate(batch.get("messages") or []):
            if message["status"] == "sending" and now - float(message.get("marked_at") or 0) > STUCK_SECONDS:
                if _mark(batch["id"], index, "unsure", "Kairos closed while it was sending; check Sent before sending again", was="sending") \
                        and batch.get("owner"):
                    _tell_unsure(batch["id"], index, message, "Kairos closed while sending")


def _next_due(batch: dict, now: float) -> Optional[dict]:
    for message in batch["messages"]:
        if message["status"] == "sending":
            return None   # one at a time: nothing else goes while one is in flight
        if message["status"] == "pending" and max(message["send_at"], float(message.get("check_at") or 0)) <= now:
            return message
    return None


def _claim(batch_id: str, index: int) -> bool:
    """Take one message for sending, from the file as it is now: the list a pass works from may be minutes old."""
    with _LOCK:
        rows = _load()
        batch = next((b for b in rows if b.get("id") == batch_id), None)
        if (batch is None or batch.get("status") != "approved" or batch["messages"][index]["status"] != "pending"
                or _digest(batch["messages"]) != batch["hash"]):
            return False
        batch["messages"][index].update(status="sending", note="", marked_at=time.time())
        _save(rows)
        return True


def _mark(batch_id: str, index: int, status: str, note: str, *, was=(), **extra) -> bool:
    """Write one message's state; with `was`, only while it is still in that state (or one of those). Whether it was written."""
    with _LOCK:
        rows = _load()
        batch = next((b for b in rows if b.get("id") == batch_id), None)
        if batch is None or (was and batch["messages"][index]["status"] not in ((was,) if isinstance(was, str) else was)):
            return False
        batch["messages"][index].update(status=status, note=note, marked_at=time.time(), **extra)
        _save(rows)
        return True


def _set_status(batch_id: str, status: str) -> None:
    with _LOCK:
        rows = _load()
        for batch in rows:
            if batch.get("id") == batch_id:
                batch["status"] = status
        _save(rows)


def _finish_batches() -> None:
    with _LOCK:
        rows = _load()
        for batch in rows:
            if batch.get("status") == "approved" and all(m["status"] not in ("pending", "sending")
                                                         for m in batch["messages"]):
                batch["status"] = "done"
        _save(rows)
