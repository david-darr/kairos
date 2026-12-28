"""Kip's notices: the Inbox, unread and snooze (2.4.0 Kip spec, "Messages" and "Under More"; host feature
kip_notices, on by default).

A notice is one of Kip's server-owned cards in its main conversation (services/front_desk_cards.py) whose kind is
one of five: Needs you, Update, Reminder, An idea, Your morning note. Chat bubbles, chips, setup steps and work lines
are not notices. Nothing is copied: the Inbox is read from the conversation each time, so a notice and its card can
never disagree. This module keeps only what the person did to them, in Kip's own folder (front_desk/notices.json):
which they have read, which they put off and until when. The card's own status (hidden, done, dismissed) still
belongs to the card: Hide sets it through update_card.

A step waiting for the owner's answer (services/bot_attention.background_rows: a background run's question or
approval, a parked task step, a bot's parked step, a chat's expired card) is a "Needs you" notice too. It is read from
those lists each time, so an answer anywhere takes it away. It is not in the conversation: it never moves the "New"
line, reading the conversation does not read it, it cannot be hidden, and pressing it opens the item in the Bots Inbox,
where it is answered. Its own alert was sent when it was parked, so nothing here sends another.

- The Inbox lists notices newest first, with the filters All, Needs you, Reminders and Ideas, and their counts.
- Unread: posted after the person last read everything, and not read one by one since. The conversation's "New" line
  sits above the oldest unread notice (`new_from`).
- Snooze ("Not now", "Remind me Thursday"): the notice leaves the Inbox until then; when the time comes it returns
  unread, with a device notice (the minute tick calls `wake`), after quiet hours unless its kind gets through.
  Times are Kip's local zone, shown with AM/PM.
Read and changed only by the account's owner through Kip's routes.
"""
import time

from core import host_features
from services import front_desk_watch as store
from services.front_desk import called

FLAG = "kip_notices"
NAME = "notices"
CATEGORIES = ("needs", "update", "reminder", "idea", "morning")
LABELS = {"needs": "Needs you", "update": "Update", "reminder": "Reminder", "idea": "An idea", "morning": "Your morning note"}
FILTERS = {"all": CATEGORIES, "needs": ("needs",), "reminders": ("reminder",), "ideas": ("idea",)}
# Card kind -> notice kind. A card may name its own notice kind in its data ("notice": one of CATEGORIES).
BY_CARD = {"reminder": "reminder", "suggestion": "idea", "proactive": "idea", "brief": "morning",
           "prep": "update", "checkin": "update"}
GONE = {"hidden", "dismissed", "discarded"}
MAX_TRACKED = 2000
SNOOZE_LIMIT = 30 * 86400


def enabled():
    return host_features.enabled(FLAG)


def _state():
    value = store.read(NAME, {})
    value = value if isinstance(value, dict) else {}
    read = value.get("read") if isinstance(value.get("read"), dict) else {}
    snoozed = value.get("snoozed") if isinstance(value.get("snoozed"), dict) else {}
    back = value.get("back") if isinstance(value.get("back"), dict) else {}
    seen = value.get("read_all_at") if isinstance(value.get("read_all_at"), (int, float)) else 0
    return {"read": read, "snoozed": snoozed, "back": back, "read_all_at": seen}


def _save(state):
    for name in ("read", "snoozed", "back"):
        rows = state[name]
        if len(rows) > MAX_TRACKED:
            state[name] = dict(sorted(rows.items(), key=lambda kv: kv[1])[-MAX_TRACKED:])
    store.write(NAME, state)


def category(message):
    if message.get("type") != "fd_card" or message.get("fd_server") is not True:
        return None
    data = message.get("fd_data") or {}
    named = data.get("notice") if isinstance(data, dict) else None
    return named if named in CATEGORIES else BY_CARD.get(message.get("fd_kind"))


def _title(kind, data):
    if kind == "brief":
        return str(data.get("greeting") or data.get("date_label") or "Your morning note")[:200]
    if kind == "checkin":
        return str(data.get("summary") or "Update")[:200]
    return str(data.get("title") or data.get("summary") or LABELS.get(BY_CARD.get(kind), ""))[:200]


def _messages():
    from core.session_manager import session_manager
    session = session_manager.get_session(store.main_thread_id()) or {}
    return session.get("messages") or []


def _waiting():
    """Steps waiting for the owner's answer, as the Bots Inbox lists them."""
    from services import bot_attention
    owner = store.owner()
    return bot_attention.background_rows(owner) if owner else []


def _put_off(state, key, now):
    until = state["snoozed"].get(key)
    return isinstance(until, (int, float)) and until > now


def _notices(state, now):
    """Every notice, oldest first, with what the person did to it: Kip's cards and the steps waiting for an answer."""
    rows = [{"key": row["id"], "kind": "needs", "label": LABELS["needs"], "card": None, "title": row["subject"],
             "at": float(row["at"] or 0), "status": row["status"], "unread": row["id"] not in state["read"],
             "reminder_id": None, "detail": row["snippet"], "waiting": True, "target": row["target"]}
            for row in _waiting() if not _put_off(state, row["id"], now)]
    for message in _messages():
        kind = category(message)
        if not kind or message.get("fd_status") in GONE:
            continue
        key, at = message["fd_key"], float(message.get("ts") or 0)
        if _put_off(state, key, now):
            continue
        since = max(at, float(state["back"].get(key) or 0))   # a put-off notice counts from when it came back
        unread = since > state["read_all_at"] and key not in state["read"]
        data = message.get("fd_data") or {}
        rows.append({"key": key, "kind": kind, "label": LABELS[kind], "card": message.get("fd_kind"),
                     "title": _title(message.get("fd_kind"), data), "at": at, "status": message.get("fd_status"),
                     "unread": unread, "reminder_id": data.get("reminder_id"),
                     # The card's own line under its title, for the notch's notice panel (board Dark-notice).
                     "detail": str(data.get("detail") or data.get("note") or "")[:240]})
    rows.sort(key=lambda row: row["at"])
    return rows


def _time_label(at, now):
    from services import kip_reminders
    return kip_reminders.when_label(at, now=now) if at else ""


def inbox(filter="all", *, now=None):
    """The Inbox (newest first) for one filter, every filter's count, the unread count and where "New" starts."""
    if filter not in FILTERS:
        raise ValueError("Unknown filter")
    now = time.time() if now is None else now
    rows = _notices(_state(), now)
    unread = [r for r in rows if r["unread"]]
    new = next((r["key"] for r in unread if not r.get("waiting")), None)     # the line is in the conversation
    shown = [dict(r, time_label=_time_label(r["at"], now)) for r in reversed(rows) if r["kind"] in FILTERS[filter]]
    return {"filter": filter, "notices": shown, "name": called(),
            "counts": {name: sum(r["kind"] in kinds for r in rows) for name, kinds in FILTERS.items()},
            "unread": len(unread), "new_from": new}


def _is_waiting(key):
    return any(row["id"] == key for row in _waiting())


def _known(key):
    if not any(category(m) and m.get("fd_key") == key for m in _messages()) and not _is_waiting(key):
        raise KeyError(key)


def mark_read(keys=None, *, now=None):
    """Read these notices, or everything up to now when no keys are given (the conversation was read)."""
    now = time.time() if now is None else now
    with store.LOCK:
        state = _state()
        if keys is None:
            waiting = {row["id"] for row in _waiting()}         # not in the conversation: only its own press reads one
            state["read"] = {key: at for key, at in state["read"].items() if key in waiting}
            state["read_all_at"], state["back"] = now, {}
        else:
            for key in keys:
                _known(key)
                state["read"][key] = now
        _save(state)
    return inbox(now=now)


def snooze(key, *, minutes=None, until=None, now=None):
    """Put one notice off: for some minutes ("Not now") or until a local time ("Remind me Thursday")."""
    from services import kip_reminders
    now = time.time() if now is None else now
    if (minutes is None) == (until is None):
        raise ValueError("Give minutes or a time.")
    at = now + int(minutes) * 60 if minutes is not None else kip_reminders.parse_when(until, now=now)
    if not now < at <= now + SNOOZE_LIMIT:
        raise ValueError("Choose a time within the next 30 days.")
    with store.LOCK:
        _known(key)
        state = _state()
        state["snoozed"][key] = at
        state["read"][key] = now
        _save(state)
    return {"key": key, "until": at, "until_label": _time_label(at, now)}


def unsnooze(key, *, now=None):
    """Undo a put-off: the notice is back in the Inbox now, as read."""
    now = time.time() if now is None else now
    with store.LOCK:
        _known(key)
        state = _state()
        state["snoozed"].pop(key, None)
        _save(state)
    return inbox(now=now)


def hide(key):
    """'Hide' on an idea, or 'Not now' for good: the card is hidden in the conversation and leaves the Inbox."""
    from services import front_desk_cards
    if _is_waiting(key):
        raise ValueError("This is waiting for your answer. Open it to allow or deny it.")
    _known(key)
    front_desk_cards.update_card(store.main_thread_id(), key, {"fd_status": "hidden"})
    return {"key": key, "status": "hidden"}


def wake(*, now=None):
    """Minute tick: a put-off notice whose time has come returns unread, with one device notice (a waiting step without
    one: its own alert was sent when it was parked)."""
    if not enabled():
        return []
    from core import front_desk_watch_adapter as adapter, reach_me
    now = time.time() if now is None else now
    kinds = {r["key"]: r["kind"] for r in _notices({**_state(), "snoozed": {}}, now)}
    through = {"needs": "needs", "reminder": "reminders"}
    with store.LOCK:
        state = _state()
        # A put-off notice waits out quiet hours too, unless its kind gets through (core/reach_me.py).
        due = [key for key, at in state["snoozed"].items() if isinstance(at, (int, float)) and at <= now
               and not reach_me.quiet_until(now=now, kind=through.get(kinds.get(key)))]
        if not due:
            return []
        for key in due:
            state["snoozed"].pop(key, None)
            state["read"].pop(key, None)
            state["back"][key] = now
        _save(state)
    rows = {r["key"]: r for r in _notices(state, now)}
    woken = [key for key in due if key in rows]           # a notice hidden meanwhile stays quiet
    for key in woken:
        if rows[key].get("waiting"):
            continue
        adapter.notify(f"kip-notice-back:{key}:{int(now)}", rows[key]["label"], rows[key]["title"])
    return woken
