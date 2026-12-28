"""Archiving many chats from a conversation: one card to look over, apply and undo (host features `chat_archive` and
`chat_archive_from_chat`; the tool is core/chat_archive_tools.py, the presses are routes/chat_archive_routes.py).

A batch is a list of up to MAX_ITEMS chats with a reason. Below Full it waits as a preview: the signed-in person unticks
chats and presses Archive, which checks every chat again and leaves alone any the person wrote in since, that was deleted
or that was archived already. At Full the tool applies it at once, and the card starts finished with Undo. Undo has no
time limit and brings back what this batch archived and is still archived (core/chat_archive.py).
"""
from __future__ import annotations

import logging
import threading
import time
import uuid
from typing import Iterable, Optional

from core import accounts, chat_archive, chat_trash
from core import session_manager_store as store
from core.atomic_io import read_json, write_json_atomic
from core.session_manager import session_manager

logger = logging.getLogger(__name__)

FEATURE = "chat_archive_from_chat"
MAX_ITEMS = 100
KEEP = 100
OPEN_SECONDS = 86400     # a preview left longer than a day is out of date: ask again
REASON_CHARS = 120
_LOCK = threading.RLock()


def enabled() -> bool:
    from core import host_features
    return chat_archive.enabled() and host_features.enabled(FEATURE)


def _file() -> str:
    return accounts.path("chat_archive_batches.json")


def _load() -> list[dict]:
    return [r for r in read_json(_file(), []) if isinstance(r, dict)]


def _put(batch: dict) -> None:
    with _LOCK:
        rows = [r for r in _load() if r.get("id") != batch["id"]] + [batch]
        write_json_atomic(_file(), sorted(rows, key=lambda r: r.get("created_at") or 0)[-KEEP:])


def _mine(batch_id: str, user: str) -> dict:
    batch = next((r for r in _load() if r.get("id") == batch_id and r.get("owner") == user), None)
    if batch is None:
        raise KeyError("list not found")
    return batch


def make(headers: list[dict], *, session_id: str, owner: str, reason: str = "", left: int = 0, by: str = "") -> dict:
    """Save a preview of these chats (list_sessions rows of this owner)."""
    batch = {"id": uuid.uuid4().hex[:12], "session_id": session_id, "owner": owner, "by": by,
             "reason": " ".join(str(reason or "").split())[:REASON_CHARS], "left": max(0, int(left)),
             "items": [{"id": h["id"], "title": h.get("title") or "Chat", "project_id": h.get("project_id"),
                        "updated_at": h.get("updated_at")} for h in headers[:MAX_ITEMS]],
             "state": "preview", "created_at": time.time()}
    _put(batch)
    return batch


def card_of(batch: dict) -> dict:
    return {"batch_id": batch["id"], "count": len(batch["items"])}


def _wrote_since(session_id: str, since: float) -> bool:
    messages = (session_manager.get_session(session_id) or {}).get("messages") or []
    return any(m.get("role") == "user" and not m.get("type") and (m.get("ts") or 0) > since for m in messages[-40:])


def _ago(seconds: float) -> str:
    minutes = int(seconds // 60)
    return "just now" if minutes < 1 else "a minute ago" if minutes == 1 else f"{minutes} minutes ago" if minutes < 60 else "since"


def apply(batch_id: str, user: str, leave: Iterable[str] = ()) -> dict:
    with _LOCK:
        batch = _mine(batch_id, user)
        if view_state(batch) != "preview":
            raise ValueError("This list is no longer open.")
        left_out = set(leave)
        chosen = [i for i in batch["items"] if i["id"] not in left_out]
        if not chosen:
            raise ValueError("Tick at least one chat.")
        now, problems, go = time.time(), [], []
        for item in chosen:
            found = store.get_session_header(item["id"])
            if found is None or not chat_trash.may(found[0], user):
                problems.append({"id": item["id"], "title": item["title"], "why": "it was deleted."})
            elif _wrote_since(item["id"], batch["created_at"]):
                last = max((m.get("ts") or 0) for m in session_manager.get_session(item["id"])["messages"] if m.get("role") == "user")
                problems.append({"id": item["id"], "title": item["title"], "why": f"you wrote in it {_ago(now - last)}."})
            else:
                go.append(item["id"])
        result = chat_archive.archive(go, user, by=batch.get("by") or user) if go else {"group": None, "archived": [], "waiting": [], "skipped": []}
        titles = {i["id"]: i["title"] for i in chosen}
        for skip in result["skipped"]:
            why = {"already": "it was archived already.", "gone": "it was deleted."}.get(skip["why"], "it is not one of your chats.")
            problems.append({"id": skip["id"], "title": titles.get(skip["id"], skip["title"]), "why": why})
        batch.update(state="applied", applied_at=now, group=result["group"], asked=len(chosen),
                     left_out=[i for i in left_out if any(i == item["id"] for item in batch["items"])],
                     waiting=[w["id"] for w in result["waiting"]], problems=problems,
                     done=len(chosen) - len(problems))
        _put(batch)
    return view(batch)


def cancel(batch_id: str, user: str) -> dict:
    with _LOCK:
        batch = _mine(batch_id, user)
        if view_state(batch) != "preview":
            raise ValueError("This list is no longer open.")
        batch["state"] = "cancelled"
        _put(batch)
    return view(batch)


def undo(batch_id: str, user: str) -> dict:
    with _LOCK:
        batch = _mine(batch_id, user)
        if batch["state"] != "applied":
            raise ValueError("There is nothing to undo.")
        problem_ids = {p["id"] for p in batch.get("problems") or []}
        chosen = [i for i in batch["items"] if i["id"] not in problem_ids and i["id"] not in set(batch.get("left_out") or [])]
        if batch.get("group"):
            chat_archive.undo(batch["group"], user)
        missing = [{"id": i["id"], "title": i["title"], "why": "was deleted since"} for i in chosen
                   if store.get_session_header(i["id"]) is None]
        batch.update(state="undone", undone_at=time.time(), missing=missing, back=len(chosen) - len(missing))
        _put(batch)
    return view(batch)


def view_state(batch: dict) -> str:
    if batch["state"] == "preview" and time.time() - batch["created_at"] > OPEN_SECONDS:
        return "gone"
    return batch["state"]


def view(batch: dict) -> dict:
    """What the card shows. A preview reads each chat's present state: working, scheduled, with nested chats."""
    names = chat_archive._project_names()
    state = view_state(batch)
    ids = [i["id"] for i in batch["items"]]
    families = {i: chat_archive._family(i) for i in ids} if state == "preview" else {}
    plans = chat_archive.schedules(c for f in families.values() for c in f) if families else {}
    waiting = {r["id"] for r in store.archive_rows(batch.get("waiting") or [])
               if r["archive_waiting"]} if state == "applied" and batch.get("waiting") else set()
    items = []
    for item in batch["items"]:
        family = families.get(item["id"]) or [item["id"]]
        items.append({"id": item["id"], "title": item["title"], "updated_at": item["updated_at"],
                      "project_id": item["project_id"] if item["project_id"] in names else None,
                      "project": names.get(item["project_id"]), "with": len(family) - 1,
                      "working": bool(chat_archive.working(family)) if families else item["id"] in waiting,
                      "schedule": next((plans[c] for c in family if c in plans), None)})
    return {"id": batch["id"], "state": state, "reason": batch["reason"], "left": batch["left"], "by": batch.get("by") or "",
            "items": items, "max": MAX_ITEMS, "asked": batch.get("asked"), "done": batch.get("done"),
            "waiting": len(waiting), "problems": batch.get("problems") or [], "missing": batch.get("missing") or [],
            "back": batch.get("back"), "at_full": bool(batch.get("at_full")), "created_at": batch["created_at"],
            "applied_at": batch.get("applied_at")}


def read(batch_id: str, user: str) -> dict:
    return view(_mine(batch_id, user))


def apply_at_full(batch: dict) -> dict:
    """The tool's own apply, after the one gate allowed it: the card starts finished, with Undo."""
    apply(batch["id"], batch["owner"])
    saved = _mine(batch["id"], batch["owner"])
    saved["at_full"] = True
    _put(saved)
    return view(saved)
