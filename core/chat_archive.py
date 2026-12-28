"""Archived chats (host feature `chat_archive`; design "Chats and bots additions", section 1, 2026-12-22).

Archiving puts an ordinary chat out of the way without deleting anything. The chat stays whole in its row
(core/session_manager_store.py, the archive_* columns, kept out of the document like the trash's): only the lists skip
it (store.list_sessions leaves archived chats out unless asked). Opening it, searching, its schedules, its files and
memory work as before, and it never expires.

- Families: the chats a chat started go with it and come back with it. The family links are never changed, so a child
  restored alone is listed at the top level while its parent is archived, and nests again when the parent is back.
- Groups: everything archived in one act shares `archive_group`; `undo` brings back exactly what that act archived and
  is still archived. No time limit.
- Working chats: a chat whose family is answering is only marked (`archive_waiting`) and archived by `settle` once the
  whole family is idle, after a restart too. A message from the person takes the mark off.
- A message from the person, also through a channel, brings an archived chat back (`person_wrote`). A schedule's run, a report from a nested chat
  and a bot's message do not.

Who: whoever may delete the chat (chat_trash.may). Bots' conversations and Forge chats are not archived here.
"""
from __future__ import annotations

import logging
import threading
import time
import uuid
from datetime import datetime
from typing import Iterable, Optional

from core import accounts, chat_trash
from core import session_manager_store as store

logger = logging.getLogger(__name__)

FEATURE = "chat_archive"
MAX_AT_ONCE = 500
_lock = threading.RLock()


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _header(session_id: str) -> Optional[dict]:
    found = store.get_session_header(session_id) if isinstance(session_id, str) else None
    return {**found[0], "id": session_id} if found else None


def _allowed(session_id: str, user: str) -> dict:
    """The chat, when this person may archive it; LookupError otherwise (someone else's chat is not there for you)."""
    doc = _header(session_id)
    if doc is None or not chat_trash.may(doc, user):
        raise LookupError("No such chat.")
    return doc


def changed(session_ids: Iterable[str]) -> None:
    """Tell every open window to read its chat lists again (each sees only its own chats' packets)."""
    try:
        from services import chat_live
        for session_id in list(session_ids)[:1]:
            chat_live.broadcast_owner({"type": "chat_archive", "sessionId": session_id})
    except Exception:
        logger.exception("chat archive: could not tell the open windows")


# -- a family at work ------------------------------------------------------------------------------------------------

def _family(session_id: str) -> list[str]:
    from services import chat_family
    return [session_id, *chat_family.descendants(session_id)]


def working(session_ids: list[str]) -> Optional[str]:
    """None when nothing in these chats is running; "needs_you" when one waits on the person; else "working"."""
    from services import chat_family, chat_live, chat_service
    found = None
    reports = {r["parent_id"] for r in chat_family.pending_reports()}
    for session_id in session_ids:
        if chat_live.is_processing(session_id):
            owner = (_header(session_id) or {}).get("owner_user")
            if chat_family._status(session_id, owner, {})[0] == "waiting":
                return "needs_you"
            found = "working"
        elif chat_service.is_busy(session_id) or session_id in reports:
            found = "working"
    return found


# -- schedules -------------------------------------------------------------------------------------------------------

def _clock(value) -> str:
    text = str(value or "")
    return text[1:] if text.startswith("0") and len(text) == 5 else text


def schedule_words(task: dict) -> str:
    """When a schedule runs, in the fewest words: "weekdays at 8:00"."""
    kind = task.get("schedule_kind")
    at = _clock(task.get("run_time"))
    if kind == "daily" and at:
        days = sorted(set(task.get("weekdays") or range(7)))
        names = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")
        when = ("every day" if len(days) == 7 else "weekdays" if days == [0, 1, 2, 3, 4]
                else "weekends" if days == [5, 6] else ", ".join(names[d] for d in days if 0 <= d < 7))
        return f"{when} at {at}"
    if kind == "interval" and task.get("interval_seconds"):
        seconds = int(task["interval_seconds"])
        for size, name in ((86400, "day"), (3600, "hour"), (60, "minute")):
            if seconds >= size and seconds % size == 0:
                n = seconds // size
                return f"every {name}" if n == 1 else f"every {n} {name}s"
        return f"every {seconds} seconds"
    if kind == "once" and (task.get("next_run_at") or task.get("run_at")):
        try:
            stamp = task.get("next_run_at") or task.get("run_at")
            when = (datetime.fromtimestamp(stamp) if isinstance(stamp, (int, float))
                    else datetime.fromisoformat(str(stamp).replace("Z", "+00:00")).astimezone())
            return f"on {when.day} {when.strftime('%b')} at {when.hour}:{when.minute:02d}"
        except ValueError:
            pass
    return "on its schedule"


def schedules(session_ids: Iterable[str]) -> dict[str, str]:
    """The words of the first live schedule of each of these chats that has one."""
    from services.task_service import task_service
    wanted, found = set(session_ids), {}
    for task in task_service.list_tasks():
        session_id = task.get("origin_session_id")
        if (session_id in wanted and session_id not in found and task.get("enabled")
                and task.get("schedule_kind") != "card"):
            found[session_id] = schedule_words(task)
    return found


# -- archiving -------------------------------------------------------------------------------------------------------

def archive(session_ids: list[str], user: str, by: str = "", now: Optional[float] = None) -> dict:
    """Archive these chats and the chats below each, in one act (one group, one transaction). A chat whose family is
    working is marked instead, and goes when it is idle. Returns {group, archived, waiting, skipped}: `archived` names
    the chats asked for (`with`: the nested chats that went along; `schedule`: words for a schedule that keeps running)."""
    now = time.time() if now is None else now
    group = uuid.uuid4().hex[:12]
    asked = list(dict.fromkeys(session_ids))[:MAX_AT_ONCE]
    skipped, heads = [], []
    with _lock:
        for session_id in asked:
            try:
                doc = _allowed(session_id, user)
            except LookupError:
                skipped.append({"id": session_id, "title": "", "why": "gone"})
                continue
            if doc.get("agent_id") or doc.get("forge"):
                skipped.append({"id": session_id, "title": doc.get("title") or "Chat", "why": "not_a_chat"})
                continue
            heads.append((session_id, doc))
        archived_now = {r["id"] for r in store.archive_rows([i for i, _ in heads]) if r["archived_at"]} if heads else set()
        go, waiting, archived, families = [], [], [], {}
        for session_id, doc in heads:
            title = doc.get("title") or "Chat"
            if session_id in archived_now:
                skipped.append({"id": session_id, "title": title, "why": "already"})
                continue
            families[session_id] = _family(session_id)
            state = working(families[session_id])
            if state:
                waiting.append({"id": session_id, "title": title, "why": state})
            else:
                go.extend(families[session_id])
                archived.append({"id": session_id, "title": title})
        done = set(store.archive_sessions(go, now, by or user, group)) if go else set()
        if waiting:
            store.set_archive_waiting([w["id"] for w in waiting], group, by or user)
    named = {a["id"] for a in archived}
    # A nested chat named beside its parent goes with it, not as a second chat.
    covered = {below for head in named for below in families[head][1:] if below in named}
    plans = schedules(done | {i for w in waiting for i in families[w["id"]]})
    out = []
    for item in archived:
        if item["id"] in covered or item["id"] not in done:
            continue
        below = [i for i in families[item["id"]][1:] if i in done]
        out.append({**item, "with": len(below),
                    "schedule": next((plans[i] for i in [item["id"], *below] if i in plans), None)})
    if done or waiting:
        changed([*done, *(w["id"] for w in waiting)])
    return {"group": group, "archived": out, "waiting": waiting, "skipped": skipped}


def settle() -> list[str]:
    """Archive every waiting chat of this account whose family is idle now. Called when a turn ends, at startup, and
    when the lists are read."""
    done = []
    with _lock:
        for row in store.archive_rows(waiting=True):
            family = _family(row["id"])
            if working(family):
                continue
            done += store.archive_sessions(family, time.time(), row["archive_waiting_by"] or "", row["archive_waiting"])
    if done:
        changed(done)
    return done


def turn_ended() -> None:
    """chat_live calls this when any turn has ended and its claim is free. Never fails a turn."""
    try:
        settle()
    except Exception:
        logger.exception("chat archive: a chat that waited for its reply could not be archived yet")


def settle_all_accounts() -> None:
    for account in accounts.all_accounts():
        try:
            with accounts.as_account(account):
                settle()
        except Exception:
            logger.exception("chat archive: the startup pass failed for an account")


# -- coming back -----------------------------------------------------------------------------------------------------

def _with_it(row: dict) -> list[str]:
    """An archived chat and the chats below it that were archived in the same act."""
    from services import chat_family
    below = chat_family.descendants(row["id"])
    same = {r["id"] for r in store.archive_rows(below) if r["archive_group"] == row["archive_group"]} if below else set()
    return [row["id"], *(i for i in below if i in same)]


def restore(session_ids: list[str], user: str) -> dict:
    """Bring these chats back to where they were, each with the nested chats archived with it. LookupError when none of
    them is an archived chat this person may restore."""
    with _lock:
        rows = [r for r in store.archive_rows(list(dict.fromkeys(session_ids))[:MAX_AT_ONCE])
                if r["archived_at"] and chat_trash.may(r, user)] if session_ids else []
        if not rows:
            raise LookupError("No such archived chat.")
        family = {r["id"]: _with_it(r) for r in rows}
        back = store.unarchive_sessions([i for ids in family.values() for i in ids])
    changed(back)
    names = _project_names()
    return {"restored": [{"id": r["id"], "title": r["title"] or "Chat", "with": len(family[r["id"]]) - 1,
                          "project_id": r["project_id"] if r["project_id"] in names else None,
                          "project": names.get(r["project_id"])} for r in rows], "ids": back}


def keep(session_id: str, user: str) -> bool:
    """Take the "archives when its reply ends" mark off one chat."""
    _allowed(session_id, user)
    done = store.set_archive_waiting([session_id], None)
    changed(done)
    return bool(done)


def undo(group: str, user: str) -> dict:
    """Undo one act: what it archived and is still archived comes back, what still waits stays. Chats restored or
    deleted since are left as they are."""
    with _lock:
        rows = [r for r in store.archive_rows(group=str(group)) if chat_trash.may(r, user)]
        back = store.unarchive_sessions([r["id"] for r in rows if r["archive_group"] == group and r["archived_at"]])
        kept = store.set_archive_waiting([r["id"] for r in rows if r["archive_waiting"] == group], None)
    changed(back + kept)
    return {"restored": back, "kept": kept}


def person_wrote(session_id: str) -> None:
    """The person sent a message here: an archived chat comes back with the chats that went with it, and a chat waiting
    to be archived (this one, or one above it) stays."""
    try:
        rows = {r["id"]: r for r in store.archive_rows([session_id])}
        row = rows.get(session_id)
        if row is None:
            return
        done = []
        with _lock:
            if row["archived_at"]:
                done += store.unarchive_sessions(_with_it(row))
            above, seen = row, set()
            while above and above["id"] not in seen:
                seen.add(above["id"])
                if above["archive_waiting"]:
                    done += store.set_archive_waiting([above["id"]], None)
                above = next(iter(store.archive_rows([above["parent_id"]])), None) if above["parent_id"] else None
        if done:
            changed(done)
    except Exception:
        logger.exception("chat archive: %s was not brought back", session_id)


# -- the list --------------------------------------------------------------------------------------------------------

def _project_names() -> dict[str, str]:
    from core import projects
    return {p["id"]: p["name"] for p in projects.list_projects()}


def _heads(rows: list[dict]) -> list[tuple[dict, int]]:
    """The rows to show, each with how many chats went along: a nested chat archived in the same act as the chat above
    it is counted there."""
    by_id = {r["id"]: r for r in rows}

    def head(row: dict) -> str:
        seen = set()
        while (parent := by_id.get(row["parent_id"])) and parent["archive_group"] == row["archive_group"] and row["id"] not in seen:
            seen.add(row["id"])
            row = parent
        return row["id"]

    count: dict[str, int] = {}
    for row in rows:
        count[head(row)] = count.get(head(row), 0) + 1
    return [(row, count[row["id"]] - 1) for row in rows if row["id"] in count]


def _mine(user: str) -> list[dict]:
    return [r for r in store.archive_rows() if chat_trash.may(r, user)]


def list_archive(user: str, query: str = "", project_id: Optional[str] = None) -> dict:
    """This person's archived chats, newest first. `query` matches the title and anything said in the chat."""
    rows, names = _mine(user), _project_names()
    shown = _heads(rows)
    projects: dict[str, int] = {}
    for row, _ in shown:
        if row["project_id"] in names:
            projects[row["project_id"]] = projects.get(row["project_id"], 0) + 1
    needle = " ".join(str(query or "").split()).casefold()
    if needle:
        said = {h["session_id"] for h in store.search_messages(needle, max_results=200)}
        shown = [(r, n) for r, n in shown if needle in (r["title"] or "").casefold() or r["id"] in said]
    if project_id:
        shown = [(r, n) for r, n in shown if r["project_id"] == project_id]
    plans = schedules(r["id"] for r, _ in shown)
    return {"total": sum(1 for _ in _heads(rows)),
            "projects": sorted(({"id": i, "name": names[i], "count": n} for i, n in projects.items()),
                               key=lambda p: p["name"].casefold()),
            "items": [{"id": r["id"], "title": r["title"] or "Chat", "archived_at": r["archived_at"],
                       "archived_by": r["archived_by"] or "", "updated_at": r["updated_at"], "starred": r["starred"],
                       "message_count": r["message_count"], "model_endpoint_id": r["model_endpoint_id"],
                       "attached_agent_id": r["attached_agent_id"], "with": n, "group": r["archive_group"],
                       "project_id": r["project_id"] if r["project_id"] in names else None,
                       "project": names.get(r["project_id"]), "schedule": plans.get(r["id"])} for r, n in shown]}


def counts(user: str) -> dict:
    """The numbers at the foot of the lists, and the chats that go when their reply ends."""
    settle()
    projects: dict[str, int] = {}
    shown = _heads(_mine(user))
    for row, _ in shown:
        if row["project_id"]:
            projects[row["project_id"]] = projects.get(row["project_id"], 0) + 1
    waiting = {r["id"]: working(_family(r["id"])) or "working" for r in store.archive_rows(waiting=True)
               if chat_trash.may(r, user)}
    return {"total": len(shown), "projects": projects, "waiting": waiting}


def state(session_id: str) -> dict:
    """What an open chat shows: {archived_at, archive_waiting}. `archive_waiting` is "working" while it waits, else None, never
    true or false: the iPhone builds 45 to 47 read it as text, and one yes or no there keeps the whole chat from opening."""
    row = next(iter(store.archive_rows([session_id])), None) or {}
    return {"archived_at": row.get("archived_at"), "archive_waiting": "working" if row.get("archive_waiting") else None}
