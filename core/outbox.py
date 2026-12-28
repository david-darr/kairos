"""The channel outbox (roadmap phase 4, 2026-10-06; spec: the vault note
"Durable Work - Phase 4 (Build Spec)").

Every message Kairos sends to a comms channel by itself - a task's output,
an agent's question, report or result, a trigger asking for approval - is
queued here instead of sent on the spot, then sent from the queue:

- A send that fails is tried again after 1, 5, 15 and 60 minutes, then
  hourly, and given up after a day: the row is marked failed and the activity
  feed says so. Before this, a failed send was never retried, and agent and
  trigger messages failed without a trace.
- A row found mid-send when Kairos starts is marked unknown and never sent
  again. The send may well have landed; a second copy is worse than a gap.
  So is one whose channel took the message and gave no answer. A long message goes in pieces; when it stops on the way,
  only the pieces that surely did not go out are kept and tried again.
  (Hermes Agent's cron/delivery_queue.py makes the same call.)
- The same message queued twice (one `key`) is one row, sent once.

The rows live in the session store (core/session_manager_store.py
`deliveries`, schema v5). A delivered row's text is cleared; the newest
KEEP_FINISHED finished rows are kept.
"""
import asyncio
import logging
import time
import uuid
from typing import Optional

from core import session_manager_store as store

logger = logging.getLogger(__name__)

RETRY_MINUTES = (1, 5, 15, 60)  # then hourly
GIVE_UP_SECONDS = 24 * 3600
KEEP_FINISHED = 1000
BATCH = 20
FINISHED = ("delivered", "failed", "unknown")

# One per event loop: an asyncio lock belongs to the loop it was used on.
_send_locks: dict = {}


def _row(row) -> Optional[dict]:
    return dict(row) if row is not None else None


def enqueue(key: str, channel: str, text: str, label: str = "", not_before: Optional[float] = None,
            send: bool = True) -> str:
    """Queue one message; its id. The same key again returns the first id and
    queues nothing. Sending starts at once when there is a running loop, unless
    `send` is False (the caller sends it itself with send_one). `not_before`
    holds it until then (Reach me's quiet hours); a day of retries starts there."""
    now = time.time()
    due = max(now, not_before or now)
    with store.transaction() as conn:
        found = conn.execute("SELECT id FROM deliveries WHERE key = ?", (key,)).fetchone()
        if found:
            return found["id"]
        delivery_id = uuid.uuid4().hex[:12]
        conn.execute("INSERT INTO deliveries (id, key, channel, text, label, status, attempts, next_try_at, created_at) "
                     "VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?)", (delivery_id, key, channel, text, label, due, due))
    if send:
        kick()
    return delivery_id


AGENT_BATCH_MAX_HOLD_SECONDS = 60

def enqueue_agent_batch(agent_id: str, channel: str, text: str, label: str, quiet_seconds: float) -> str:
    """Durably hold an agent's channel message until the quiet window ends."""
    now = time.time()
    due = now + quiet_seconds
    with store.transaction() as conn:
        # Only a still-held row may grow. Once due or sending, the next
        # notification starts a new batch (Agents 2.0 phase 2-iii, 2026-10-13).
        row = conn.execute("SELECT id, text, created_at FROM deliveries WHERE channel = ? AND key LIKE ? "
                           "AND status = 'pending' AND next_try_at > ? ORDER BY created_at DESC LIMIT 1",
                           (channel, f"agent-batch:{agent_id}:%", now)).fetchone()
        if row:
            delivery_id = row["id"]
            # Each new item pushes the quiet window out, so a steady stream
            # would hold a batch open indefinitely and the agent would fall
            # silent exactly when it had most to report. Never hold a batch
            # longer than this from its first item (2026-10-13).
            capped = max(now, min(due, row["created_at"] + AGENT_BATCH_MAX_HOLD_SECONDS))
            conn.execute("UPDATE deliveries SET text = ?, next_try_at = ? WHERE id = ?",
                         (row["text"] + "\n\n" + text, capped, delivery_id))
        else:
            delivery_id = uuid.uuid4().hex[:12]
            conn.execute("INSERT INTO deliveries (id, key, channel, text, label, status, attempts, next_try_at, created_at) "
                         "VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?)",
                         (delivery_id, f"agent-batch:{agent_id}:{uuid.uuid4().hex}", channel, text, label, due, now))
    # The scheduler also polls the durable row. A timer gives a short window
    # without making delivery depend on this process surviving it.
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        pass
    else:
        loop.call_later(quiet_seconds, kick)
    return delivery_id


def get(delivery_id: str) -> Optional[dict]:
    with store.transaction() as conn:
        return _row(conn.execute("SELECT * FROM deliveries WHERE id = ?", (delivery_id,)).fetchone())


def public(delivery: Optional[dict]) -> Optional[dict]:
    """What a run's history shows: no message text."""
    if delivery is None:
        return None
    return {k: delivery[k] for k in ("id", "channel", "status", "attempts", "next_try_at", "last_error",
                                      "created_at", "finished_at")}


def _retry_delay(attempts: int) -> float:
    minutes = RETRY_MINUTES[attempts - 1] if attempts <= len(RETRY_MINUTES) else RETRY_MINUTES[-1]
    return minutes * 60


def _lock() -> asyncio.Lock:
    loop = asyncio.get_running_loop()
    for old in [l for l in _send_locks if l is not loop and l.is_closed()]:
        del _send_locks[old]
    return _send_locks.setdefault(loop, asyncio.Lock())


async def send_due(now: Optional[float] = None) -> int:
    """Send every message that is due; how many went. One sender at a time,
    so a message is never in two sends at once."""
    sent = 0
    async with _lock():
        now = time.time() if now is None else now
        with store.transaction() as conn:
            due = [dict(r) for r in conn.execute(
                "SELECT * FROM deliveries WHERE status = 'pending' AND next_try_at <= ? ORDER BY created_at LIMIT ?",
                (now, BATCH)).fetchall()]
        for row in due:
            if await _attempt(row, now):
                sent += 1
        if due:
            _prune()
    return sent


async def _attempt(row: dict, now: float) -> bool:
    """Claim one due row and send it once: delivered, retried later, or given up after a day."""
    from core.channels import registry
    from core.email_send import PartSent, Unconfirmed
    with store.transaction() as conn:
        # Marked before the send: a crash from here on leaves it
        # "sending", which the next start reads as unknown.
        claimed = conn.execute("UPDATE deliveries SET status = 'sending', attempts = attempts + 1 "
                               "WHERE id = ? AND status = 'pending' AND next_try_at <= ?",
                               (row["id"], now)).rowcount
        if claimed:
            row = dict(conn.execute("SELECT * FROM deliveries WHERE id = ?", (row["id"],)).fetchone())
    if not claimed:
        return False
    attempts = row["attempts"]
    try:
        ok = await registry.send_to_channel(row["channel"], row["text"])
        error = None if ok else "the channel did not accept it (is it connected and set up?)"
    except PartSent as e:
        with store.transaction() as conn:
            conn.execute("UPDATE deliveries SET text = ? WHERE id = ?", (e.rest, row["id"]))
        if e.unsure:
            _report_unknown(row, str(e), part=True)
        ok, error = False, str(e)
    except Unconfirmed as e:    # it may have arrived: never sent again by itself, the person may (retry)
        _finish(row["id"], "unknown", str(e), time.time())
        _report_unknown(row, str(e))
        return False
    except Exception as e:  # a send must never take the loop down
        ok, error = False, f"{type(e).__name__}: {e}"
    finished = time.time()
    if ok:
        _finish(row["id"], "delivered", None, finished, clear_text=True)
        return True
    if finished - row["created_at"] >= GIVE_UP_SECONDS:
        _finish(row["id"], "failed", error, finished)
        _report_failure(row, error)
    else:
        with store.transaction() as conn:
            conn.execute("UPDATE deliveries SET status = 'pending', next_try_at = ?, last_error = ? WHERE id = ?",
                         (finished + _retry_delay(attempts), error, row["id"]))
        logger.warning("outbox: a message to %s was not delivered (attempt %d); trying again later",
                       row["channel"], attempts)
    return False


async def send_one(delivery_id: str) -> Optional[dict]:
    """Send one queued message now if it is due (a bot waiting to hear how its message went); the row afterwards.
    Shares the sender lock, so it is never in two sends at once."""
    async with _lock():
        row = get(delivery_id)
        if row and row["status"] == "pending" and (row["next_try_at"] or 0) <= time.time():
            await _attempt(row, time.time())
    return get(delivery_id)


def _finish(delivery_id: str, status: str, error: Optional[str], at: float, clear_text: bool = False) -> None:
    with store.transaction() as conn:
        conn.execute("UPDATE deliveries SET status = ?, last_error = ?, finished_at = ?, next_try_at = NULL, "
                     "text = CASE WHEN ? THEN '' ELSE text END WHERE id = ?",
                     (status, error, at, int(clear_text), delivery_id))


def _report_failure(row: dict, error: Optional[str]) -> None:
    from core import events
    what = row.get("label") or "A message"
    events.emit("delivery.failed", f"{what}: delivery to {row['channel']} failed for a day and was given up ({error})",
                level="error", delivery_id=row["id"], channel=row["channel"])


def _report_unknown(row: dict, why: str, part: bool = False) -> None:
    """The owner hears of it once. A message that was itself for the owner (reach:...) only shows in the activity feed: telling
    them the same way could go on without end."""
    from core import events
    from services import field_alerts
    text = (f"{row.get('label') or 'A message'}: {'a part of it' if part else 'it'} may or may not have arrived. {why} Kairos does not "
            f"send {'that part' if part else 'it'} again by itself.")
    if row["channel"].startswith("reach:"):
        events.emit("delivery.unknown", text, level="warning", delivery_id=row["id"], channel=row["channel"])
        return
    field_alerts.tell_owner_soon(f"delivery-unknown:{row['id']}", text)


def _prune() -> None:
    with store.transaction() as conn:
        conn.execute(f"DELETE FROM deliveries WHERE id IN (SELECT id FROM deliveries WHERE status IN "
                     f"({', '.join('?' for _ in FINISHED)}) ORDER BY finished_at DESC LIMIT -1 OFFSET ?)",
                     (*FINISHED, KEEP_FINISHED))


def recover() -> int:
    """At startup nothing is sending yet: a row still marked sending was cut
    off mid-send, and is marked unknown rather than sent again."""
    now = time.time()
    with store.transaction() as conn:
        cut = conn.execute("UPDATE deliveries SET status = 'unknown', finished_at = ?, next_try_at = NULL, "
                           "last_error = 'Kairos closed while sending it; it may or may not have arrived' "
                           "WHERE status = 'sending'", (now,)).rowcount
    if cut:
        logger.warning("outbox: %d message(s) were cut off mid-send by Kairos closing; not sent again", cut)
    return cut


def retry(delivery_id: str) -> dict:
    """A person asks for a failed or unknown message to be sent again."""
    delivery = get(delivery_id)
    if delivery is None:
        raise KeyError(delivery_id)
    if delivery["status"] not in ("failed", "unknown"):
        raise ValueError("only a failed or unknown delivery can be sent again")
    now = time.time()
    with store.transaction() as conn:
        # A fresh day of retries from now.
        conn.execute("UPDATE deliveries SET status = 'pending', next_try_at = ?, created_at = ?, finished_at = NULL "
                     "WHERE id = ?", (now, now, delivery_id))
    kick()
    return get(delivery_id)


def kick() -> None:
    """Send what is due now, in the background, when there is a running
    loop; otherwise the task loop's next pass sends it."""
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return
    loop.create_task(send_due())
