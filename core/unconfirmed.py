"""Changes to a calendar or a file that went out and got no answer, so nobody knows whether they were made.

Google and Outlook may have made such a change, and told a meeting's guests. The same one again, also in other words, is
held for the person, as the send guard does with an email (services/send_guard.py). Used by core/google_chat_tools.py and
core/microsoft_chat_tools.py; what `held` returns goes to the gate as the step's hold, so it asks at every level.
"""
from __future__ import annotations

import os
import threading
import time
from datetime import datetime

from core import accounts
from core.atomic_io import read_json, write_json_atomic

KEEP_SECONDS = 24 * 3600
_LOCK = threading.RLock()


def _file() -> str:
    return accounts.path("unconfirmed_changes.json")


def _rows() -> list:
    rows = read_json(_file(), [])
    now = time.time()
    return [row for row in rows if isinstance(row, dict) and now - float(row.get("at") or 0) <= KEEP_SECONDS] if isinstance(rows, list) else []


def _word(value) -> str:
    return " ".join(str(value or "").split()).casefold()[:300]


def _facts(service: str, area: str, action: str, args: dict, people) -> dict:
    event = args.get("event") if isinstance(args.get("event"), dict) else {}
    start = event.get("start")
    if isinstance(start, dict):
        start = start.get("dateTime") or start.get("date")
    name = args.get("name") or args.get("title") or os.path.basename(str(args.get("local_path") or ""))
    return {"service": service, "area": area, "action": action, "id": str(args.get("event_id") or args.get("file_id") or args.get("item_id") or ""),
            "title": _word(event.get("summary") or event.get("subject") or args.get("text") or name), "start": str(start or "")[:16],
            "people": sorted({_word(person) for person in people if person})}


def _same(old: dict, new: dict) -> bool:
    if old["area"] != new["area"]:
        return False
    if new["area"] != "calendar":
        return (old["service"], old["action"], old["id"]) == (new["service"], new["action"], new["id"]) and (bool(new["id"]) or old["title"] == new["title"])
    changes = ("update", "delete")
    if (old["action"] in changes) != (new["action"] in changes):
        return False
    if new["action"] in changes:
        return (old["service"], old["id"]) == (new["service"], new["id"])
    title, start = bool(new["title"]) and old["title"] == new["title"], bool(new["start"]) and old["start"] == new["start"]
    if set(old["people"]) & set(new["people"]):     # the same people: the same name or time is enough, and so is a time nobody can read
        return title or start or not old["start"] or not new["start"]
    return title and (start or not old["start"] or not new["start"])


def note(owner: str, service: str, area: str, action: str, args: dict, people=()) -> None:
    with _LOCK:
        write_json_atomic(_file(), [*_rows(), {**_facts(service, area, action, args, people), "owner": owner, "at": time.time()}][-500:])


def held(owner: str, service: str, area: str, action: str, args: dict, people=()) -> str:
    """What the person must see before this goes, or "". It names the time of the earlier try, never how long ago: a yes covers
    these very words (services/task_park.py `covers`), later too."""
    new = _facts(service, area, action, args, people)
    old = next((row for row in reversed(_rows()) if accounts.same_person(row.get("owner"), owner) and _same(row, new)), None)
    if old is None:
        return ""
    went = datetime.fromtimestamp(old["at"]).astimezone()
    return (f"The same change was sent on {went:%B} {went.day} at {went:%I:%M:%S %p} and got no answer, so it may already have been made"
            + (" and its guests told" if old["people"] else "") + ".").replace(" 0", " ")


def settled(owner: str, service: str, area: str, action: str, args: dict, people=()) -> None:
    """It has gone through now, so an earlier try is no longer a question."""
    new = _facts(service, area, action, args, people)
    with _LOCK:
        rows = _rows()
        left = [row for row in rows if not accounts.same_person(row.get("owner"), owner) or not _same(row, new)]
        if len(left) != len(rows):
            write_json_atomic(_file(), left)
