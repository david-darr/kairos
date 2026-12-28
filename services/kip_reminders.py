"""Kip's reminders (2.4.0 Kip spec, "Reminders"; host feature kip_reminders, off by default).

Made by telling Kip in words (the fd_remind tool) or with + in Today; when one is due it arrives in Kip's
conversation as a Reminder notice (a `reminder` card, retry-safe by its key) with a device notice. Today lists the
open ones with Done; "In 10 minutes" puts one off. Stored per account in Kip's own folder (front_desk/reminders.json),
read and changed only by the account's owner through Kip's routes or Kip's own tool. Times are the account's local
time (Kip's zone, front_desk/watch-settings.json); the server's clock decides when one is due, never a client's.
"""
import time
import uuid
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from core import host_features
from services import front_desk_watch as store
from services.front_desk import called

FLAG = "kip_reminders"
NAME = "reminders"
REPEATS = ("none", "daily", "weekdays", "weekly")
MAX_OPEN = 200
SNOOZE_LIMIT = 24 * 60   # minutes


def enabled():
    return host_features.enabled(FLAG)


def _zone():
    try:
        return ZoneInfo(store.read("watch-settings", {"zone": "UTC"}).get("zone") or "UTC")
    except (KeyError, ValueError):
        return ZoneInfo("UTC")


def _rows():
    value = store.read(NAME, {"items": []})
    items = value.get("items") if isinstance(value, dict) else None
    return [row for row in items if isinstance(row, dict) and row.get("id")] if isinstance(items, list) else []


def _save(rows):
    """Every open reminder is kept; the oldest finished ones go once there are more than twice MAX_OPEN rows."""
    finished = [row["id"] for row in rows if row.get("status") != "open"]
    gone = set(finished[:max(0, len(rows) - MAX_OPEN * 2)])
    store.write(NAME, {"items": [row for row in rows if row["id"] not in gone]})


def _move_on(row, now, zone):
    """A repeating reminder goes to its next regular time, which putting one off leaves as it was (`regular_at`)."""
    at = row.pop("regular_at", None) or row["due_at"]
    while at <= now:
        at = _next(at, row["repeat"], zone)
    row.update(due_at=at, fired_at=None)


def clock_label(at, zone=None, now=None):
    """'3:00 PM' (David: AM/PM times)."""
    moment = datetime.fromtimestamp(at, zone or _zone())
    return moment.strftime("%I:%M %p").lstrip("0")


def when_label(at, *, now=None, zone=None):
    """How Today names a reminder's time: '3:00 PM · today', 'tomorrow 9:00 AM', 'Thursday 9:00 AM', 'Jan 4 9:00 AM'."""
    zone = zone or _zone()
    now = time.time() if now is None else now
    day, today = datetime.fromtimestamp(at, zone).date(), datetime.fromtimestamp(now, zone).date()
    clock = clock_label(at, zone)
    if day == today:
        return f"{clock} · today"
    if day == today + timedelta(days=1):
        return f"tomorrow {clock}"
    if today < day < today + timedelta(days=7):
        return f"{day.strftime('%A')} {clock}"
    return f"{day.strftime('%b')} {day.day} {clock}"


def parse_when(text, *, now=None, zone=None):
    """A local date and time ('2026-12-17 15:00' or '2026-12-17T15:00') in Kip's zone, as a timestamp."""
    zone = zone or _zone()
    now = time.time() if now is None else now
    value = " ".join(str(text or "").replace("T", " ").split())
    try:
        local = datetime.strptime(value, "%Y-%m-%d %H:%M")
    except ValueError as error:
        raise ValueError("Give the time as a local date and time, like 2026-12-17 15:00.") from error
    at = local.replace(tzinfo=zone).timestamp()
    if at <= now - 60:
        raise ValueError("That time has already passed. Choose a time from now on.")
    if at > now + 400 * 86400:
        raise ValueError("Choose a time within the next year.")
    return at


def _next(at, repeat, zone):
    """The next time a repeating reminder is due after `at`, at the same local clock time."""
    local = datetime.fromtimestamp(at, zone)
    step = {"daily": 1, "weekdays": 1, "weekly": 7}[repeat]
    while True:
        local = (local.replace(tzinfo=None) + timedelta(days=step)).replace(tzinfo=zone)
        if repeat != "weekdays" or local.weekday() < 5:
            return local.timestamp()


def _view(row, now=None, zone=None):
    return {"id": row["id"], "title": row["title"], "due_at": row["due_at"], "repeat": row["repeat"],
            "when_label": when_label(row["due_at"], now=now, zone=zone), "fired": bool(row.get("fired_at")),
            "created_at": row.get("created_at")}


def listing(*, now=None):
    """Open reminders, soonest first (Today's Reminders)."""
    zone = _zone()
    with store.LOCK:
        rows = [row for row in _rows() if row.get("status") == "open"]
    return [_view(row, now, zone) for row in sorted(rows, key=lambda row: row["due_at"])]


def add(title, when, repeat="none", *, now=None, origin="asked"):
    """A new reminder. `when` is a local date and time or a timestamp. Returns it with its label."""
    title = " ".join(str(title or "").split())
    if not 1 <= len(title) <= 200:
        raise ValueError("Say what to remind you about, in up to 200 characters.")
    if repeat not in REPEATS:
        raise ValueError("Repeat is none, daily, weekdays or weekly.")
    now = time.time() if now is None else now
    zone = _zone()
    at = float(when) if isinstance(when, (int, float)) and not isinstance(when, bool) else parse_when(when, now=now, zone=zone)
    if isinstance(when, (int, float)) and at <= now - 60:
        raise ValueError("That time has already passed. Choose a time from now on.")
    with store.LOCK:
        rows = _rows()
        if sum(1 for row in rows if row.get("status") == "open") >= MAX_OPEN:
            raise ValueError(f"{called()} holds up to 200 reminders. Mark some done first.")
        row = {"id": "rem_" + uuid.uuid4().hex[:16], "title": title, "due_at": at, "repeat": repeat,
               "status": "open", "created_at": now, "origin": origin, "fired_at": None}
        rows.append(row)
        _save(rows)
    return _view(row, now, zone)


def _change(ident, change):
    with store.LOCK:
        rows = _rows()
        row = next((row for row in rows if row["id"] == ident and row.get("status") == "open"), None)
        if not row:
            raise KeyError("Reminder not found")
        change(row)
        _save(rows)
        return row


def done(ident, *, now=None):
    """Done: a one-off reminder is finished; a repeating one moves to its next time."""
    now = time.time() if now is None else now
    zone = _zone()

    def mark(row):
        if row["repeat"] == "none":
            row.update(status="done", done_at=now)
        else:
            _move_on(row, now, zone)
    row = _change(ident, mark)
    return {"id": row["id"], "status": row["status"], **({"next": _view(row, now, zone)} if row["status"] == "open" else {})}


def snooze(ident, minutes=10, *, now=None):
    """'In 10 minutes': due again that many minutes from now."""
    if isinstance(minutes, bool) or not isinstance(minutes, int) or not 1 <= minutes <= SNOOZE_LIMIT:
        raise ValueError("Put it off by 1 minute to 24 hours.")
    now = time.time() if now is None else now

    def later(row):
        if row["repeat"] != "none":
            row.setdefault("regular_at", row["due_at"])   # only this one moves, never the regular time
        row.update(due_at=now + minutes * 60, fired_at=None)
    row = _change(ident, later)
    return _view(row, now)


def remove(ident):
    _change(ident, lambda row: row.update(status="removed"))
    return {"id": ident, "status": "removed"}


def due(*, now=None):
    """The minute tick: post each reminder that came due as a Reminder notice, once per due time. During quiet hours
    they wait until the end, unless the person lets "Reminders I set" through (core/reach_me.py)."""
    if not enabled():
        return []
    from core import front_desk_watch_adapter as adapter, reach_me
    now = time.time() if now is None else now
    if reach_me.quiet_until(now=now, kind="reminders"):   # waits for the end of quiet hours, unless let through
        return []
    zone = _zone()
    posted = []
    with store.LOCK:
        rows = _rows()
        for row in rows:
            if row.get("status") != "open" or row["due_at"] > now or row.get("fired_at"):
                continue
            key = f"kip-reminder:{row['id']}:{int(row['due_at'])}"
            adapter.post_card("reminder", {"title": row["title"], "when_label": clock_label(row["due_at"], zone),
                                           "lines": [], "reminder_id": row["id"], "repeat": row["repeat"]}, key=key)
            adapter.notify(key, "Reminder", row["title"])
            posted.append(row["id"])
            if row["repeat"] == "none":
                row["fired_at"] = now
            else:
                # The next time is set now, so a repeat never fires twice for one due time.
                _move_on(row, now, zone)
                row["last_fired_at"] = now
        if posted:
            _save(rows)
    return posted
