"""What a watchdog outside Kairos needs, and what the owner needs when work stops (2.4.0 field runs, field report
items 5, 6 and 13).

Item 5, host feature `watchdog_status`: the owner makes a watchdog token in Settings. Kairos keeps only its SHA-256 and
shows the token once. GET /api/system/watchdog answers a bearer token that matches an unrevoked one with the scheduler's
last tick, each task's and routine's last run, and the failures and stalls: names, times and states only, never a
prompt, an output or an address. Wrong tries are counted per caller address and refused for a while (core/try_limits.py).
The token reads this one status and nothing else; it opens no account route. Revoking it ends it at once.

Item 6, host feature `late_skip_alert`: a scheduled run more than 12 hours late that is skipped, for a bot's routine as
well as a plain task, tells the owner once for that occurrence.
"""
from __future__ import annotations

import hashlib
import logging
import os
import secrets
import threading
import time
import uuid
from datetime import datetime
from typing import Optional

from core import accounts, constants
from core.atomic_io import read_json, write_json_atomic

logger = logging.getLogger(__name__)

PREFIX = "kwd_"
MAX_TOKENS = 5
TICK_STALE_SECONDS = 120          # the loop ticks every 15 seconds; two minutes of silence is a stall
RUNNING_STALL_SECONDS = 6 * 3600
OVERDUE_STALL_SECONDS = 30 * 60
FAIL_WINDOW_SECONDS = 24 * 3600
LATE_SKIP_SECONDS = 12 * 3600
_LOCK = threading.Lock()
_tick = {"at": None}
FEATURE = "watchdog_status"


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def note_tick() -> None:
    """The scheduler finished a pass (core/task_scheduler.py _tick)."""
    _tick["at"] = time.time()


def last_tick() -> Optional[float]:
    return _tick["at"]


# -- the token -----------------------------------------------------------------------------------------------------

def _file() -> str:
    return os.path.join(constants.DATA_DIR, "watchdog_tokens.json")


def _digest(token: str) -> str:
    return hashlib.sha256(str(token).encode("utf-8", "replace")).hexdigest()


def _load() -> list[dict]:
    return [row for row in read_json(_file(), []) if isinstance(row, dict)]


def create_token(owner: str, label: str = "") -> dict:
    """Make a token for the caller's own account. The token itself is in the answer once and kept nowhere."""
    with _LOCK:
        rows = _load()
        if len([r for r in rows if not r.get("revoked_at")]) >= MAX_TOKENS:
            raise ValueError(f"There are already {MAX_TOKENS} watchdog tokens. Revoke one first.")
        token = PREFIX + secrets.token_urlsafe(32)
        row = {"id": uuid.uuid4().hex[:12], "hash": _digest(token), "owner": owner,
               "account_id": accounts.effective_account(), "label": str(label or "")[:60].strip() or "Watchdog",
               "created_at": time.time(), "last_used_at": None, "revoked_at": None}
        rows.append(row)
        write_json_atomic(_file(), rows)
    return {**public(row), "token": token}


def public(row: dict) -> dict:
    return {key: row.get(key) for key in ("id", "label", "created_at", "last_used_at", "revoked_at")}


def list_tokens(owner: str) -> list[dict]:
    return [public(r) for r in _load() if r.get("owner") == owner and r.get("account_id") == accounts.effective_account()]


def revoke(owner: str, token_id: str) -> bool:
    with _LOCK:
        rows = _load()
        for row in rows:
            if (row.get("id") == token_id and row.get("owner") == owner and not row.get("revoked_at")
                    and row.get("account_id") == accounts.effective_account()):
                row["revoked_at"] = time.time()
                write_json_atomic(_file(), rows)
                return True
    return False


def verify(token: Optional[str]) -> Optional[dict]:
    """The stored row for a token that matches an unrevoked one, else None. Compares every row, in constant time."""
    if not token or not str(token).startswith(PREFIX) or len(str(token)) > 200:
        return None
    digest = _digest(token)
    found = None
    with _LOCK:
        rows = _load()
        for row in rows:
            if secrets.compare_digest(str(row.get("hash") or ""), digest) and not row.get("revoked_at"):
                found = row
        if found is not None:
            found["last_used_at"] = time.time()
            write_json_atomic(_file(), rows)
    return found


# -- the status ------------------------------------------------------------------------------------------------------

def _iso(stamp: Optional[float]) -> Optional[str]:
    return datetime.fromtimestamp(stamp).astimezone().isoformat(timespec="seconds") if stamp else None


def _seconds(iso: Optional[str]) -> Optional[float]:
    try:
        return datetime.fromisoformat(iso).timestamp() if iso else None
    except (TypeError, ValueError):
        return None


def task_rows(now: Optional[float] = None) -> list[dict]:
    """Every plain task and bot routine of the current account with its last run and state. Names and times only."""
    from services import bot_routines
    from services.task_service import automation_status, task_service
    now = now or time.time()
    rows = []
    for task in task_service.list_tasks():
        if task.get("schedule_kind") == "card" or task.get("builtin_action"):
            continue
        runs = [r for r in task_service.list_runs(task["id"]) if r.get("outcome") != "queued"]
        last = runs[0] if runs else None
        running = next((r for r in runs if r.get("outcome") == "running"), None)
        done = next((r for r in runs if r.get("outcome") not in ("running", "queued")), None)
        state = ("running" if running else automation_status(done) if done else "never run")
        due = _seconds(task.get("next_run_at")) if task.get("enabled") else None
        rows.append({
            "id": task["id"], "name": task.get("name") or "", "kind": "routine" if bot_routines.is_routine(task) else "task",
            "enabled": bool(task.get("enabled")), "state": state,
            "last_run_at": _iso((done or {}).get("ran_at")),
            "last_result": (automation_status(done) if done else None),
            "running_since": _iso((running or {}).get("started_at")),
            "next_run_at": task.get("next_run_at") if task.get("enabled") else None,
            "overdue_seconds": round(now - due) if due is not None and now - due > OVERDUE_STALL_SECONDS else 0})
    return rows


def snapshot(now: Optional[float] = None) -> dict:
    """The watchdog's answer for the current account."""
    now = now or time.time()
    tick = last_tick()
    rows = task_rows(now)
    failures, stalls = [], []
    for row in rows:
        if row["last_result"] == "failed" and _seconds(row["last_run_at"]) and now - _seconds(row["last_run_at"]) <= FAIL_WINDOW_SECONDS:
            failures.append({"id": row["id"], "name": row["name"], "kind": row["kind"], "at": row["last_run_at"]})
        since = _seconds(row["running_since"])
        if since and now - since > RUNNING_STALL_SECONDS:
            stalls.append({"id": row["id"], "name": row["name"], "kind": row["kind"],
                           "reason": f"running for {round((now - since) / 3600, 1)} hours"})
        elif row["overdue_seconds"]:
            stalls.append({"id": row["id"], "name": row["name"], "kind": row["kind"],
                           "reason": f"overdue by {round(row['overdue_seconds'] / 60)} minutes"})
    scheduler_ok = tick is not None and now - tick <= TICK_STALE_SECONDS
    return {"ok": scheduler_ok and not stalls, "at": _iso(now),
            "scheduler": {"last_tick_at": _iso(tick), "seconds_since": round(now - tick) if tick else None,
                          "ok": scheduler_ok},
            "tasks": rows, "failures": failures, "stalls": stalls}


# -- item 6: a run skipped for being more than 12 hours late -----------------------------------------------------------

def late_skip(task: dict, due_at: str, reason: str) -> None:
    """Tell the owner once that this occurrence was skipped. Called by the task store when it skips one."""
    from core import host_features
    if not host_features.enabled("late_skip_alert"):
        return
    due = _seconds(due_at)
    if due is None or time.time() - due <= LATE_SKIP_SECONDS:
        return
    from services import bot_routines, field_alerts
    kind = "routine" if bot_routines.is_routine(task) else "scheduled task"
    hours = round((time.time() - due) / 3600)
    field_alerts.tell_owner_soon(
        f"late-skip:{task['id']}:{due_at}",
        f"Kairos: the {kind} \"{str(task.get('name') or '')[:80]}\" was {hours} hours late, so this run was skipped "
        f"({reason}). It runs again at its next time.")


# -- item 13: who may read the status, and the backup contact -------------------------------------------------------------

ROLES = ("manager", "security")
TOOL_NAMES = frozenset({"automation_status"})
SWEEP_SECONDS = 300
BACKUP_PER_DAY = 3
ACK_MINUTES = (15, 1440)
_last_sweep: dict[str, float] = {}


def _roles_file() -> str:
    return accounts.path("watch_roles.json")


def roles() -> dict:
    data = read_json(_roles_file(), {})
    return {k: v for k, v in data.items() if isinstance(k, str) and v in ROLES} if isinstance(data, dict) else {}


def set_role(bot_id: str, role: Optional[str]) -> dict:
    """The owner's choice, through the route only: no tool and no bot reaches this."""
    if role not in (None, "", *ROLES):
        raise ValueError("A watcher is a manager or security bot.")
    with _LOCK:
        data = roles()
        if role:
            data[bot_id] = role
        else:
            data.pop(bot_id, None)
        write_json_atomic(_roles_file(), data)
    return data


def status_tool_enabled() -> bool:
    from core import host_features
    return host_features.enabled("watch_status_tool")


def may_read_status(bot_id: Optional[str]) -> bool:
    return bool(bot_id) and status_tool_enabled() and bot_id in roles()


def hidden_names(bot_id: Optional[str]) -> frozenset:
    return frozenset() if may_read_status(bot_id) else TOOL_NAMES


def status_text() -> str:
    """The tool's answer: every routine and task, one line each. Names, times and states only."""
    rows = task_rows()
    if not rows:
        return "No routines or tasks."
    lines = []
    for row in rows:
        late = f"; overdue by {round(row['overdue_seconds'] / 60)} min" if row["overdue_seconds"] else ""
        lines.append(f"- {row['kind']} \"{row['name']}\" ({row['id']}): {'on' if row['enabled'] else 'off'}, state "
                     f"{row['state']}, last run {row['last_run_at'] or 'never'}, next {row['next_run_at'] or 'none'}{late}")
    tick = last_tick()
    head = f"Scheduler last ran {round(time.time() - tick)} seconds ago." if tick else "The scheduler has not reported a pass yet."
    return head + "\n" + "\n".join(lines)


def _backup_file() -> str:
    return accounts.path("watch_backup.json")


def backup_contact() -> dict:
    data = read_json(_backup_file(), {})
    data = data if isinstance(data, dict) else {}
    return {"email": data.get("email") or "", "after_minutes": int(data.get("after_minutes") or 60),
            "sent_today": [t for t in data.get("sent", []) if isinstance(t, (int, float)) and t > time.time() - 86400]}


def set_backup_contact(email: str, after_minutes: int) -> dict:
    from core.email_send import _addresses
    email = str(email or "").strip()
    if email:
        found = _addresses(email, "backup contact")
        if len(found) != 1:
            raise ValueError("Give one email address for the backup contact.")
        email = found[0]
    after = int(after_minutes)
    if not ACK_MINUTES[0] <= after <= ACK_MINUTES[1]:
        raise ValueError(f"Wait between {ACK_MINUTES[0]} minutes and 24 hours before the backup contact is told.")
    data = read_json(_backup_file(), {})
    data = data if isinstance(data, dict) else {}
    data.update(email=email, after_minutes=after)
    write_json_atomic(_backup_file(), data)
    return backup_contact()


def _alerts_file() -> str:
    return accounts.path("watch_alerts.json")


def watch_alerts() -> list[dict]:
    return [r for r in read_json(_alerts_file(), []) if isinstance(r, dict)]


def open_alerts() -> list[dict]:
    return [r for r in watch_alerts() if not r.get("acked_at")]


def ack(alert_id: str, user: str) -> bool:
    with _LOCK:
        rows = watch_alerts()
        for row in rows:
            if row.get("id") == alert_id and not row.get("acked_at"):
                row.update(acked_at=time.time(), acked_by=user)
                write_json_atomic(_alerts_file(), rows[-200:])
                return True
    return False


def _raise(key: str, text: str, at: Optional[float] = None) -> Optional[dict]:
    """Record one open alert for this condition (once per key until it is acknowledged) and tell the owner."""
    with _LOCK:
        rows = watch_alerts()
        if any(r.get("key") == key and not r.get("acked_at") for r in rows):
            return None
        row = {"id": uuid.uuid4().hex[:12], "key": key, "text": text[:300], "at": at or time.time(), "acked_at": None,
               "backup_sent_at": None}
        rows.append(row)
        write_json_atomic(_alerts_file(), rows[-200:])
    from services import field_alerts
    field_alerts.tell_owner_soon(f"watch:{row['id']}", "Kairos: " + text + " Acknowledge it in Settings > Reach me.")
    return row


def watch_enabled() -> bool:
    from core import host_features
    return host_features.enabled("watch_backup_contact")


def conditions(now: Optional[float] = None) -> list[tuple[str, str]]:
    """(key, text) for what looks wrong now, in fixed words: a stalled scheduler, an overdue or long-running task."""
    snap = snapshot(now)
    found = []
    if not snap["scheduler"]["ok"]:
        found.append(("scheduler", "the scheduler has stopped, so nothing scheduled will run."))
    for stall in snap["stalls"]:
        found.append((f"stall:{stall['id']}", f"the {stall['kind']} \"{stall['name'][:80]}\" looks stuck: {stall['reason']}."))
    for fail in snap["failures"]:
        found.append((f"fail:{fail['id']}:{fail['at']}", f"the {fail['kind']} \"{fail['name'][:80]}\" failed its last run."))
    return found


async def sweep(now: Optional[float] = None) -> dict:
    """The code-only watchdog for the current account: raise what is wrong, then email the backup contact about any open
    alert the owner has not acknowledged in time. Never calls a model; the email's words are fixed here."""
    if not watch_enabled():
        return {"raised": 0, "backup": 0}
    now = now or time.time()
    raised = 0
    for key, text in conditions(now):
        if _raise(key, text, now):
            raised += 1
    sent = 0
    contact = backup_contact()
    if contact["email"]:
        for row in open_alerts():
            if row.get("backup_sent_at") or now - row["at"] < contact["after_minutes"] * 60:
                continue
            if len(contact["sent_today"]) + sent >= BACKUP_PER_DAY:
                break
            if await _email_backup(contact["email"], row, now):
                sent += 1
    return {"raised": raised, "backup": sent}


async def _email_backup(email: str, row: dict, now: float) -> bool:
    from core import email_send
    from core.auth import owner_or_default
    owner = owner_or_default(None)
    sender = next((a for a in email_send.accounts(owner) if a["can_send"]), None)
    if sender is None:
        return False
    body = ("This is an automatic message from the Kairos you are a backup contact for. The owner has not answered an "
            f"alert within the time they set.\n\n{row['text']}\n\nPlease let them know.")
    try:
        message = email_send.validate({"from_account": sender["email"], "to": email, "subject": "Kairos needs attention",
                                       "body": body}, owner)
        await email_send.send(message, owner)
    except Exception:  # noqa: BLE001 - a failed backup email is retried at the next sweep
        logger.exception("could not email the backup contact")
        return False
    with _LOCK:
        rows = watch_alerts()
        for stored in rows:
            if stored.get("id") == row["id"]:
                stored["backup_sent_at"] = now
        write_json_atomic(_alerts_file(), rows[-200:])
        data = read_json(_backup_file(), {})
        data = data if isinstance(data, dict) else {}
        data["sent"] = [t for t in data.get("sent", []) if t > now - 86400] + [now]
        write_json_atomic(_backup_file(), data)
    return True


async def sweep_all() -> None:
    for account_id in accounts.all_accounts():
        with accounts.as_account(account_id):
            try:
                await sweep()
            except Exception:  # noqa: BLE001
                logger.exception("watchdog sweep failed for account %s", account_id)
