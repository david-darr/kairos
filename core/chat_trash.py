"""Deleting a chat: the account's Recently deleted for chats (Chat Trash build spec, 2026-12-06).

Makes and designs already have a 30-day Recently deleted (core/content_trash.py); this is the same promise for chats.
Deleting a chat (DELETE /api/sessions/{id}) no longer removes it. It moves the chat, and the chats that go with it,
into the trash for RETENTION_DAYS, then the daily sweep removes it for good.

How a chat is "in the trash":
- The row stays in the account's own sessions.db with `trashed_at`, `trashed_by` and `trash_group` set
  (core/session_manager_store.py). Nothing else moves: the messages, the family links, the pinned folder and workspace
  (both in the chat's document), the makes (their own folders), the checkpoints and files the chat recorded, its runs
  and its search rows are exactly as they were. So there is no copy to lose, a trash or a restore is one transaction
  (a crash leaves the chat wholly live or wholly trashed), nothing leaves the account's folder, and a backup carries a
  trashed chat the way it carries any chat (it is the same database).
- Every reader of chats in the store skips a trashed chat by default (get_session, get_session_header,
  session_exists, list_sessions, search, family_rows, children_of, get_message, update_document, append_message, runs, the
  count). Only this module asks for them with include_trashed. Because everything above the store (the sidebar, the
  rail, the family view, search, the iPhone list, bots and routines, the MCP and model tools, exports, the usage
  summary) reads chats through those functions, a trashed chat is not found, cannot be opened by id and cannot be sent
  to. The one exception is on purpose: the saved tool results a trashed chat owns are kept (core/context_results.py)
  until it is removed for good, and what a model run cost stays in the spend totals.
- Its live parts are stopped, as a delete always did: the computer, the brain, the app preview and the notch
  folders granted "once" for this chat (the grant ends with the chat, so a restored chat asks again).

Who: whoever may open the chat, as services/chat_live.require_session decides (its owner; an admin for any chat; the
single local user for a chat that names no owner; a forge chat is an admin's). Trash, Restore and Delete forever all use
that one rule (_may), so what a person can delete they can get back, and their list shows exactly what they may restore.
Another account never sees a chat here: every function runs in one account's database.

A family goes together. Deleting a chat that started others asks first (the route's 409): "keep" them as top-level
chats (they stay top-level when the parent is restored) or delete them with it (every chat below goes in the same act
and the same trash_group, in one transaction). Restoring a chat brings back the chats trashed with it, below it, in one
transaction. If its parent is no longer there (removed for good) or is itself in the trash, it comes back as a top-level
chat and everything below it is re-rooted to it.

Delete forever (one chat and what went with it, below it) is the person's act in the app, through the same ask, code
and desktop prompt as a make's (routes/content_trash_routes.py, action "forever", kind "chat"). Expiry: a chat trashed
RETENTION_DAYS ago or more is removed for good by the same startup pass and daily sweep as expired makes
(content_trash.sweep_all_accounts), the check and the removal in one transaction so a chat restored a moment earlier
is never removed. Removing for good removes exactly what a delete removed before this existed
(session_manager.purge_trashed).
"""
from __future__ import annotations

import logging
import math
import threading
import time
import uuid
from typing import Optional

from core import accounts, content_trash, notch_folders
from core import session_manager_store as store
from core.session_manager import session_manager

logger = logging.getLogger(__name__)

DAY = content_trash.DAY
RETENTION_DAYS = content_trash.RETENTION_DAYS
RETENTION_SECONDS = content_trash.RETENTION_SECONDS
MAX_FAMILY = 8 ** 3 + 1      # chat_family.MAX_CHILDREN ** MAX_DEPTH, plus the chat itself

_lock = threading.RLock()    # trash, restore and removal never interleave inside one process


def _now() -> float:
    return time.time()


# -- who may --------------------------------------------------------------------------------------------------------

def _may(doc: dict, user: str) -> bool:
    """Trash, restore and Delete forever: whoever may open the chat, as services/chat_live.require_session decides (the
    old rights of a delete): its owner, an admin for any chat, the single local user for a chat that names no owner. A
    forge chat is an admin's. A member never reaches another member's chat."""
    from core.auth import SINGLE_USER, auth_manager
    owner = doc.get("owner_user")
    admin = bool(user) and auth_manager.is_admin(user)
    if doc.get("forge") and not admin:
        return False
    return bool(user) and (owner == user or admin or (owner is None and user == SINGLE_USER))


def may(doc: dict, user: str) -> bool:
    """Whether `user` may trash, restore or delete forever this chat (the document, with its forge flag)."""
    return _may(doc, user)


def _trashed(session_id: str, user: str) -> tuple[dict, dict]:
    """(the chat's document, its trash record) when it is in Recently deleted and `user` may act on it. Anything else
    is the same LookupError (a chat of someone else is not there for you)."""
    info = store.trash_info(session_id) if isinstance(session_id, str) else None
    header = store.get_session_header(session_id, include_trashed=True) if info else None
    if not info or not header or not _may(header[0], user):
        raise LookupError("No such chat in Recently deleted.")
    return header[0], info


# -- the family in the trash -----------------------------------------------------------------------------------------

def _below(session_id: str, group: Optional[str] = None, *, same_group: bool = False) -> list[str]:
    """Every chat below this one, trashed or not (and with `same_group`, only those trashed in `group`), parents before
    their children."""
    found, queue = [], [session_id]
    while queue and len(found) < MAX_FAMILY:
        for child in store.children_of(queue.pop(0), include_trashed=True):
            if child in found or child == session_id:
                continue
            if same_group:
                info = store.trash_info(child)
                if not info or not group or info["trash_group"] != group:
                    continue
            found.append(child)
            queue.append(child)
    return found


def _title(session_id: str) -> str:
    header = store.get_session_header(session_id, include_trashed=True)
    return (header[0].get("title") if header else None) or "Chat"


# -- moving to the trash ---------------------------------------------------------------------------------------------

async def stop_live_parts(session_id: str) -> None:
    """What a delete stopped before, and still does: the chat's computer and brain, its app preview and the notch
    folders granted once. Nothing stored is touched."""
    from core import computer
    from services import chat_service
    from services.forge_apps import forge_apps
    await computer.stop(f"chat:{session_id}")
    await chat_service.close_session_brain(session_id)
    computer.manager.forget(f"chat:{session_id}")
    with forge_apps.lock:
        forge_apps.forget(session_id)
    from services import chat_terminals
    chat_terminals.forget(session_id)
    notch_folders.forget_session(session_id)


async def trash(session_id: str, user: str, children: Optional[str] = None, now: Optional[float] = None) -> dict:
    """Move a chat to Recently deleted. The caller (the DELETE route) has checked who may and asked about the chats
    this one started; `children` says what to do with them: "keep" (they stay, as top-level chats) or "delete" (they go
    with it, in the same group and the same transaction). Raises chat_family.Refused when a chat below will not stop,
    KeyError when the chat is not there."""
    from fastapi import HTTPException
    from services import chat_family, chat_service
    now = _now() if now is None else now
    if store.get_session_header(session_id) is None:
        raise KeyError(session_id)
    below = chat_family.descendants(session_id)
    ids = [session_id]
    if below:
        if children not in ("keep", "delete"):
            raise chat_family.Refused("Choose keep or delete for the chats this chat started.")
        await chat_family.remove_children(session_id, children)
        if children == "delete":
            ids += below
    claimed = []
    try:
        for chat in ids[1:]:           # the chat itself is claimed by the route; a turn must not start in the others
            try:
                chat_service.claim_session(chat)
            except HTTPException:
                raise chat_family.Refused("A chat it started is busy. Try again in a moment.") from None
            claimed.append(chat)
        await stop_live_parts(session_id)
        group = uuid.uuid4().hex[:12]
        # A chat with no messages, and nothing going with it that has any (a draft the notch made for a folder, a chat opened
        # and abandoned), is not worth 30 days: it is removed for good by the same path as Delete forever.
        empty = all((store.get_session_header(chat) or (None, 1))[1] == 0 for chat in ids)
        with _lock:
            done = store.trash_sessions(ids, now, user, group)
            gone = [chat for chat in reversed(done) if store.purge_trashed(chat)] if empty else []   # the deepest first
    finally:
        for chat in claimed:
            chat_service.release_session(chat)
    if session_id not in done:
        raise KeyError(session_id)
    if gone:
        for chat in gone:
            session_manager.clean_purged(chat, sweep=False)
            notch_folders.forget_session(chat)
        _sweep_results()
        return {"id": session_id, "trashed": [], "removed": gone, "group": None, "deleted_at": now, "retention_days": RETENTION_DAYS}
    return {"id": session_id, "trashed": done, "group": group, "deleted_at": now, "retention_days": RETENTION_DAYS}


# -- the list --------------------------------------------------------------------------------------------------------

def _days_left(trashed_at: float, now: float) -> int:
    left = max(0.0, trashed_at + RETENTION_SECONDS - now)
    return math.ceil(left / DAY) if left else 0


def list_trash(user: str, now: Optional[float] = None) -> list[dict]:
    """This account's Recently deleted chats that `user` may restore or delete forever, newest first, each with its
    days left and what restoring it brings back (`restores_with`: the chats trashed with it, below it)."""
    now = _now() if now is None else now
    rows = store.list_trashed()
    in_group: dict[str, set] = {}
    for row in rows:
        if row["trash_group"]:
            in_group.setdefault(row["trash_group"], set()).add(row["id"])
    by_parent: dict[tuple, list[dict]] = {}
    for row in rows:
        by_parent.setdefault((row["trash_group"], row["parent_id"]), []).append(row)

    def under(row: dict) -> list[dict]:
        """The chats trashed with this one, below it (the same group)."""
        out, queue = [], [row["id"]]
        while queue and len(out) < MAX_FAMILY and row["trash_group"]:
            for child in by_parent.get((row["trash_group"], queue.pop(0)), []):
                out.append(child)
                queue.append(child["id"])
        return out

    items = []
    for row in rows:
        if not _may({"owner_user": row["owner_user"], "forge": row["forge"]}, user):
            continue
        parent = row["parent_id"]
        together = row["trash_group"] and parent in in_group.get(row["trash_group"], set())
        parent_live = bool(parent) and store.session_exists(parent)
        items.append({
            "id": row["id"], "title": row["title"] or "Chat", "message_count": row["message_count"],
            "created_at": row["created_at"], "updated_at": row["updated_at"],
            "deleted_at": row["trashed_at"], "deleted_by": row["trashed_by"] or "",
            "days_left": _days_left(row["trashed_at"], now), "purge_at": row["trashed_at"] + RETENTION_SECONDS,
            "agent_id": row["agent_id"], "is_forge": row["forge"],
            "group": row["trash_group"],
            # The head of what went together: the one to show; a chat that went with its parent is listed under it.
            "group_head": not together,
            "restores_with": [{"id": c["id"], "title": c["title"] or "Chat"} for c in under(row)],
            "parent_id": parent, "parent_live": parent_live,
            # Restoring this one alone puts it back as a top-level chat: its parent is gone or also in the trash.
            "restores_as_top_level": bool(parent) and not parent_live,
            "can_restore": True, "can_purge": True,
        })
    return items


# -- restore ---------------------------------------------------------------------------------------------------------

def _yield_main(session_id: str) -> None:
    """A bot's conversation restored with its main flag while the bot has a live main since: it comes back as an
    ordinary conversation (a bot has exactly one main)."""
    header = store.get_session_header(session_id)
    if header is None:
        return
    doc = header[0]
    agent = doc.get("agent_id")
    if not agent or not (doc.get("thread") or {}).get("main"):
        return
    if any(other["id"] != session_id and (other.get("thread") or {}).get("main")
           for other in session_manager.list_sessions(agent_id=agent)):
        def clear(d):
            d["thread"] = {**(d.get("thread") or {}), "main": False}
        store.update_document(session_id, clear)


def restore(session_id: str, user: str, now: Optional[float] = None) -> dict:
    """Put a chat back with everything it had, and the chats trashed with it below it. LookupError when it is not in
    Recently deleted or `user` may not act on it."""
    with _lock:
        doc, info = _trashed(session_id, user)
        group = info["trash_group"]
        together = [session_id] + (_below(session_id, group, same_group=True) if group else [])
        parent = doc.get("parent_id")
        # A bot's or a Discord channel's conversation is restored as the chat it was; the channel keeps the new chat its
        # next message started (core/chat_trash has no remap back): the restored one is a conversation of its own.
        from services import chat_family
        parent_gone = bool(parent) and not store.session_exists(parent)    # its parent is gone or in the trash
        # A live parent that already started its 8 chats since cannot take it back: it comes back top-level instead.
        parent_full = bool(parent) and not parent_gone and len(store.children_of(parent)) >= chat_family.MAX_CHILDREN
        detach = parent_gone or parent_full
        # Whatever happened to the family meanwhile (the parent kept its children and became top-level, say), the
        # restored chat and everything below it take the root of the place they come back to.
        if detach:
            root = None
            below_root = session_id
        elif parent:
            header = store.get_session_header(parent)
            root = below_root = (header[0].get("root_id") if header else None) or parent
        else:
            root, below_root = None, session_id
        back = store.restore_sessions(together, session_id, detach, root, _below(session_id), below_root)
        if session_id not in back:
            raise LookupError("No such chat in Recently deleted.")
        for chat in back:
            _yield_main(chat)
        titles = [{"id": i, "title": _title(i)} for i in back]
    what = f"Restored \"{titles[0]['title']}\""
    if len(back) > 1:
        what += f" and {len(back) - 1} chat{'s' if len(back) > 2 else ''} that went with it"
    if parent_gone:
        what += ", as a top-level chat because the chat that started it is gone"
    elif parent_full:
        what += f", as a top-level chat because the chat that started it already started {chat_family.MAX_CHILDREN} chats"
    return {"id": session_id, "title": titles[0]["title"], "restored": titles, "top_level": detach,
            "reason": "parent_gone" if parent_gone else "parent_full" if parent_full else None, "message": what + "."}


# -- delete forever, expiry -------------------------------------------------------------------------------------------

def _sweep_results() -> None:
    """The saved tool results of chats just removed, once for the whole batch and outside the lock."""
    from core import app_results, context_results
    context_results.sweep()
    app_results.sweep()


def forever_count(session_id: str, user: str) -> int:
    """How many chats Delete forever removes for this one: itself and the chats trashed with it below it. LookupError as
    for restore."""
    _, info = _trashed(session_id, user)
    group = info["trash_group"]
    return 1 + (len(_below(session_id, group, same_group=True)) if group else 0)


def purge_item(session_id: str, user: str, surface: str, now: Optional[float] = None) -> dict:
    """Delete forever: one chat already in Recently deleted, and the chats trashed with it below it, removed now
    instead of after 30 days. The caller carries it out only from the person's own act (content_trash_routes). Never a
    live chat. PermissionError for a surface that is not the desktop app or the paired phone; LookupError as for
    restore."""
    content_trash._surface(surface)
    with _lock:
        doc, info = _trashed(session_id, user)
        group = info["trash_group"]
        together = [session_id] + (_below(session_id, group, same_group=True) if group else [])
        title = doc.get("title") or "Chat"
        gone = [chat for chat in reversed(together)          # the deepest first
                if store.purge_trashed(chat)]               # the rows go under the lock; the files below, outside it
    for chat in gone:
        session_manager.clean_purged(chat, sweep=False)
        notch_folders.forget_session(chat)
    if gone:
        _sweep_results()
    if session_id not in gone:
        raise LookupError("No such chat in Recently deleted.")
    return {"id": session_id, "title": title, "removed": gone,
            "message": f"Deleted the chat \"{title}\" forever." if len(gone) == 1
            else f"Deleted the chat \"{title}\" and {len(gone) - 1} more that went with it forever."}


def purge_expired(now: Optional[float] = None) -> list[str]:
    """Remove for good every chat of this account that has been in Recently deleted for 30 days or more. Each is
    judged again in the store's own transaction, so a chat restored since is kept."""
    now = _now() if now is None else now
    cutoff = now - RETENTION_SECONDS
    removed = []
    for session_id in store.expired_trashed(cutoff):
        try:
            with _lock:
                gone = store.purge_trashed(session_id, cutoff)
            if gone:
                session_manager.clean_purged(session_id, sweep=False)
                notch_folders.forget_session(session_id)
                removed.append(session_id)
        except Exception:
            logger.exception("chat trash: could not remove chat %s yet", session_id)
    if removed:
        _sweep_results()
    return removed


def sweep_all_accounts(now: Optional[float] = None) -> int:
    """The automatic purge for every account, each inside its own account. Returns how many chats went."""
    total = 0
    for account in accounts.all_accounts():
        try:
            with accounts.as_account(account):
                total += len(purge_expired(now))
        except Exception:
            logger.exception("chat trash: the sweep failed for an account")
    return total
