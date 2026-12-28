"""Nested chats (David, 2026-12-02: "a chat session can create another chat session that will be then sorted as a
nested chat session").

A chat starts a child with the start_chat tool (core/chat_family_tools.py): a real chat of its own, with its own
brief, model (the parent's by default) and title, that runs one turn on its own and can be opened, read and answered
like any other. When a turn its parent started ends, the child's final answer comes back to the parent as a short
report: a message in the parent ("Report from ...") that starts a parent turn, so the parent can act on it or send its
child a follow-up (message_chat, to its own children only). Families go three levels deep at most.

Rules that hold here, never as a model argument:
- Owner and account. A child is made in the parent's account (the session store is per account) with the parent's
  owner; message_chat finds only a chat of this account whose parent is the calling chat and whose owner is the same.
- Same gates. A child copies the parent's model choice, permission mode, workspace, project and connectors, and the
  parent's taint (a brief written in a turn that read outside content marks the child as carrying it). Turns nobody
  started by hand (a child's turn, a report waking its parent) are unattended: their approvals and questions wait in
  the owner's Bots Inbox (core/permissions.py background surfaces), Claude loads no claude.ai connectors there
  (core/brain.py), and the kill switch holds them whole and stops them (core/safety_controls.py).
- Bounds. MAX_DEPTH levels, MAX_CHILDREN children per chat, and MAX_AUTO_TURNS child turns per family since the
  person last wrote in it, so two chats cannot keep each other busy. A report is never refused: it is what lets the
  person see what happened.
- Distinct from helpers (core/helpers.py): helpers are short read-only jobs you cannot open; these are chats.
"""
from __future__ import annotations

import asyncio
import logging
import threading
import time
from typing import Optional

from core import session_manager_store as store
from core.session_manager import session_manager

logger = logging.getLogger(__name__)

MAX_DEPTH = 3            # a top-level chat is level 1; its grandchildren are level 3
MAX_CHILDREN = 8         # chats one chat may start
MAX_AUTO_TURNS = 12      # child turns one family may start between two messages from the person
REPORT_CHARS = 4000      # what the parent's model reads of a child's answer (the child keeps all of it)
LINE_CHARS = 200         # the report line the rail and the card show
TITLE_CHARS = 80
BRIEF_CHARS = 20000

# Reports on their way to a parent that is busy (each delivered by its own waiting task), by report key.
_delivering: dict[str, asyncio.Task] = {}
_state_lock = threading.Lock()


# -- what outlives a restart (review N1): each family's turn budget and the reports not yet delivered -------------
# One small file for the install (chat_family.json, where 2.3 reads it too): {"budget": {root id: turns},
# "pending": [report, ...]}. A report names the account whose chat it goes to; 2.3's do not. The budget resets only when the person writes in the family; a report waiting for a busy
# parent is delivered after a restart (resume_pending, run at startup).

def _state_path() -> str:
    from core import accounts
    return accounts.path("chat_family.json")


def _load() -> dict:
    from core.atomic_io import read_json
    data = read_json(_state_path(), {})
    data = data if isinstance(data, dict) else {}
    budget = data.get("budget") if isinstance(data.get("budget"), dict) else {}
    pending = [r for r in data.get("pending") or [] if isinstance(r, dict) and r.get("key") and r.get("parent_id")]
    return {"budget": {k: int(v) for k, v in budget.items() if isinstance(v, int)}, "pending": pending}


def _save(data: dict) -> None:
    from core.atomic_io import write_json_atomic
    write_json_atomic(_state_path(), data)


def turns_used(root: str) -> int:
    with _state_lock:
        return _load()["budget"].get(root, 0)


class Refused(Exception):
    """Said to the model as the tool's answer, and to the person as a route's 4xx."""


# -- the family ----------------------------------------------------------------------------------------------------

def depth(session: dict) -> int:
    """1 for a top-level chat, 2 for its child, 3 for a grandchild. A missing parent ends the walk."""
    level, seen, current = 1, set(), session
    while current and current.get("parent_id") and current["parent_id"] not in seen and level <= MAX_DEPTH + 1:
        seen.add(current["parent_id"])
        current = store.get_session_header(current["parent_id"])
        current = current[0] if current else None
        if current is None:
            break
        level += 1
    return level


def root_of(session: dict) -> str:
    return session.get("root_id") or session["id"]


def _owner(session: dict) -> Optional[str]:
    return session.get("owner_user")


def _user_for(owner: Optional[str]) -> str:
    from core.auth import SINGLE_USER
    return owner or SINGLE_USER


def person_wrote(session_id: str) -> None:
    """The person sent a message in this chat: its family may start MAX_AUTO_TURNS child turns again."""
    header = store.get_session_header(session_id)
    if not header:
        return
    root = root_of({**header[0], "id": session_id})
    with _state_lock:
        data = _load()
        if data["budget"].pop(root, None) is not None:
            _save(data)


def _spend_auto_turn(root: str) -> None:
    with _state_lock:
        data = _load()
        used = data["budget"].get(root, 0)
        if used >= MAX_AUTO_TURNS:
            raise Refused(f"Not started: this family of chats has started {MAX_AUTO_TURNS} turns on its own since the "
                          "person last wrote. Tell the person what is done and wait for them before starting more.")
        data["budget"][root] = used + 1
        _save(data)


def _give_back_turn(root: str) -> None:
    with _state_lock:
        data = _load()
        if data["budget"].get(root):
            data["budget"][root] -= 1
            _save(data)


def _halted(owner: Optional[str]) -> Optional[str]:
    from core import safety_controls
    return safety_controls.halted(owner)


def _resolve_model(parent: dict, name) -> tuple[Optional[str], Optional[str], Optional[str]]:
    """(endpoint id, model version, effort) for the child: the parent's own unless a connection is named."""
    if name is None or (isinstance(name, str) and not name.strip()):
        return parent.get("model_endpoint_id"), parent.get("model_override"), parent.get("model_effort")
    if not isinstance(name, str):
        raise Refused("Not started: model is the name of one of the person's model connections.")
    from core import model_endpoints
    endpoints = model_endpoints.list_endpoints()
    wanted = name.strip()
    found = [e for e in endpoints if e.get("id") == wanted] or \
        [e for e in endpoints if str(e.get("name") or "").strip().casefold() == wanted.casefold()]
    if len(found) != 1:
        listed = ", ".join(str(e.get("name")) for e in endpoints) or "none yet"
        raise Refused(f"Not started: {'more than one' if found else 'no'} model connection called {wanted!r}. "
                      f"The person's model connections: {listed}.")
    same = found[0]["id"] == parent.get("model_endpoint_id")
    return found[0]["id"], parent.get("model_override") if same else None, parent.get("model_effort") if same else None


def _bots_model(bot_id: Optional[str], parent: dict, endpoint_id, override, *, named: bool) -> Optional[str]:
    """For a bot that picks its models (services/bot_model_choice.py): the model its child chat stays on, when one was
    named or the person set one in the parent. Only a model on the bot's list; else the child picks for itself."""
    from services import bot_model_choice as choice, bot_model_turn
    from services.agent_service import agent_service
    from core import model_endpoints
    bot = agent_service.get(bot_id) if bot_id else None
    if not choice.on(bot):
        return None
    if not named:
        return bot_model_turn.picked_by_person(parent, bot)
    chosen = override or (model_endpoints.get_endpoint(endpoint_id) or {}).get("model")
    if not bot_model_turn.may_use(bot_id, endpoint_id, chosen):
        raise Refused(f"Not started: that model is not on {bot['name']}'s list. Leave `model` out, or name one that is.")
    return choice.key({"endpoint_id": endpoint_id, "model": chosen})


# -- starting a child and following up -------------------------------------------------------------------------------

def start_child(parent_id: str, brief: str, *, title: str = "", model=None,
                tainted: bool = False) -> dict:
    """Make a child chat of `parent_id` and start its first turn with `brief`. Returns {id, title}."""
    parent = session_manager.get_session(parent_id)
    if parent is None:
        raise Refused("Not started: this chat no longer exists.")
    if parent.get("agent_id") or parent.get("forge"):
        raise Refused("Not started: only a plain chat can start other chats (not a bot's conversation or Forge).")
    brief = str(brief or "").strip()
    if not brief:
        raise Refused("Not started: give the new chat a brief, the whole job in your own words.")
    if len(brief) > BRIEF_CHARS:
        raise Refused(f"Not started: keep the brief under {BRIEF_CHARS:,} characters.")
    level = depth(parent)
    if level >= MAX_DEPTH:
        raise Refused(f"Not started: chats nest {MAX_DEPTH} levels deep at most, and this chat is already at level "
                      f"{level}. Do the work here, or report back so the chat above can start it.")
    if len(store.children_of(parent_id)) >= MAX_CHILDREN:
        raise Refused(f"Not started: this chat already started {MAX_CHILDREN} chats. Follow up with one of them "
                      "using message_chat instead.")
    held = _halted(_owner(parent))
    if held:
        raise Refused(f"Not started: {held}")
    from core import chat_bot
    bot_id = chat_bot.answering(parent)   # a bot answers here: the chats it starts are its own to answer too
    from services import chat_bot_service
    over = chat_bot_service.spend_refusal(bot_id)
    if over:
        raise Refused(f"Not started: {over}")
    parent = chat_bot.view(parent) if chat_bot.attached(parent) and not bot_id else parent
    endpoint_id, override, effort = _resolve_model(parent, model)
    pinned = _bots_model(bot_id, parent, endpoint_id, override, named=bool(model and str(model).strip()))
    root = root_of(parent)
    _spend_auto_turn(root)
    name = " ".join(str(title or "").split())[:TITLE_CHARS] or " ".join(brief.split())[:60]
    child = session_manager.create_session(name, owner_user=_owner(parent))
    child.update({
        "model_endpoint_id": endpoint_id, "model_override": override, "model_effort": effort,
        "permission_mode": parent.get("permission_mode") or "base",
        "workspace_dir": parent.get("workspace_dir"), "project_id": parent.get("project_id"),
        "enabled_integration_ids": parent.get("enabled_integration_ids"),
        "parent_id": parent_id, "root_id": root,
    })
    if bot_id:
        child.update({key: parent.get(key) for key in ("attached_agent_id", "attached_endpoint", "attached_prior_model")})
        if pinned:
            child["thread"] = {"model_pin": pinned}
    marked = store.outside_mark(parent) or ("outside content in the chat that started it" if tainted else None)
    if marked:
        child["untrusted_context"] = marked
    store.save_session(child)
    store.set_family(child["id"], parent_id, root)   # the link is row-level (store.FAMILY_COLUMNS)
    try:
        _start_turn(child["id"], brief, report_to=parent_id,
                    extra={"from_parent": {"id": parent_id, "title": parent.get("title") or "Chat"}})
    except Exception:
        _give_back_turn(root)
        raise
    logger.info("chat %s started child chat %s (level %d)", parent_id, child["id"], level + 1)
    return {"id": child["id"], "title": name}


def message_child(parent_id: str, child_id: str, text: str, *, tainted: bool = False) -> dict:
    """Send a follow-up to one of this chat's own children and start its turn."""
    parent = session_manager.get_session(parent_id)
    child = session_manager.get_session(str(child_id or "").strip()) if child_id else None
    if parent is None or child is None or child.get("parent_id") != parent_id or _owner(child) != _owner(parent):
        raise Refused("Not sent: that is not a chat this chat started. message_chat reaches only your own children.")
    text = str(text or "").strip()
    if not text:
        raise Refused("Not sent: the message is empty.")
    if len(text) > BRIEF_CHARS:
        raise Refused(f"Not sent: keep the message under {BRIEF_CHARS:,} characters.")
    from services import chat_bot_service, chat_service
    if chat_bot_service.message_waits(child["id"]):
        raise Refused(f"Not sent: an earlier message in \"{child.get('title')}\" still waits for its bot. Its report arrives here "
                      "when it has run.")
    if chat_service.is_busy(child["id"]):
        raise Refused(f"Not sent: \"{child.get('title')}\" is still working. Its report arrives here when it ends.")
    held = _halted(_owner(child))
    if held:
        raise Refused(f"Not sent: {held}")
    over = chat_bot_service.spend_refusal(chat_bot_service.does_it(child))
    if over:
        raise Refused(f"Not sent: {over}")
    _spend_auto_turn(root_of(parent))
    if tainted and not child.get("untrusted_context"):
        session_manager.set_untrusted_context(child["id"], "outside content in the chat that started it")
    _start_turn(child["id"], text, report_to=parent_id,
                extra={"from_parent": {"id": parent_id, "title": parent.get("title") or "Chat"}})
    return {"id": child["id"], "title": child.get("title") or "Chat"}


def _start_turn(session_id: str, text: str, *, report_to: Optional[str], extra: dict, reference_context: str = "",
                persons_job: Optional[bool | str] = None) -> dict:
    """A turn nobody started by hand: the message is saved first, then chat_live runs it unattended. Always as a
    non-admin (review N4): the non-admin file fence, and the chat's Auto mode does not apply (permissions.decide
    reads Auto only for an admin), whatever the parent was. The person's own turns in the chat keep its mode.
    `persons_job`: whose job it is (core/job_origin.py); not said, that of the turn that starts it."""
    from core import job_origin
    from services import chat_live, chat_service
    session = session_manager.get_session(session_id) or {}
    chat_service.claim_session(session_id)
    try:
        index = session_manager.append_message(session_id, "user", text, extra=extra)
        return chat_live.start(session_id, text, [], False, reference_context, [], user=_user_for(_owner(session)),
                               claimed=True, accepted_index=index, unattended=True, report_to=report_to,
                               persons_job=job_origin.hands_on() if persons_job is None else persons_job)
    except Exception:
        chat_service.release_session(session_id)
        raise


# -- reports ---------------------------------------------------------------------------------------------------------

def _line(text: str) -> str:
    for line in str(text or "").splitlines():
        line = line.strip().lstrip("#>*- ").strip()
        if line:
            return line[:LINE_CHARS]
    return ""


def _last_reply(session: dict) -> dict:
    for message in reversed(session.get("messages") or []):
        if message.get("role") == "assistant":
            return message
    return {}


def turn_ended(session_id: str, run: dict) -> None:
    """chat_live calls this when a turn it ran for a parent ends: the report goes to the parent."""
    parent_id = run.get("_report_to")
    if not parent_id:
        return
    try:
        child = session_manager.get_session(session_id)
        if child is None:
            return
        reply = _last_reply(child)
        status = {"done": "done", "failed": "failed", "stopped": "stopped"}.get(run.get("status"), "failed")
        if status == "done" and reply.get("status") == "failed":
            status = "failed"
        text = run["_said"] if "_said" in run else reply.get("content") or run.get("error") or ""
        at = time.time()
        from core import accounts
        report = {"key": f"{parent_id}:{session_id}:{at}", "account": accounts.effective_account(), "parent_id": parent_id, "id": session_id,
                  "title": child.get("title") or "Chat", "status": status,
                  "line": _line(text) or {"failed": "It could not finish.", "stopped": "It was stopped."}.get(status, ""),
                  "text": str(text)[:REPORT_CHARS], "clipped": len(str(text)) > REPORT_CHARS, "at": at,
                  "persons_job": run.get("_persons_job") is True}
        with _state_lock:   # kept until it is in the parent, so a restart delivers it (review N1)
            data = _load()
            data["pending"].append(report)
            _save(data)
        _schedule(report)
    except Exception:
        logger.exception("could not report chat %s to its parent", session_id)


def _schedule(report: dict) -> None:
    if report["key"] in _delivering:
        return
    task = asyncio.get_running_loop().create_task(_deliver(report["parent_id"], report))
    _delivering[report["key"]] = task
    task.add_done_callback(lambda done, key=report["key"]: _delivering.pop(key, None))


def _delivered(report: dict) -> None:
    with _state_lock:
        data = _load()
        kept = [r for r in data["pending"] if r.get("key") != report.get("key")]
        if len(kept) != len(data["pending"]):
            data["pending"] = kept
            _save(data)


def pending_reports() -> list[dict]:
    with _state_lock:
        return list(_load()["pending"])


def _home(report: dict) -> Optional[str]:
    """The account that has the chat a report goes to, also in Recently deleted; None when no account has it. Raises when an
    account's chats cannot be read: then nobody knows."""
    from core import accounts
    ids = accounts.all_accounts()
    noted = report.get("account")
    for account_id in sorted(ids, key=lambda i: i != noted):
        with accounts.as_account(account_id):
            if store.get_session_header(report["parent_id"], include_trashed=True) is not None:
                return account_id
    return None


async def resume_pending() -> int:
    """After a restart: deliver every report that was still waiting, each in the account that has its chat (app.py, at
    startup). One whose chat no account has is dropped: it was deleted for good."""
    from core import accounts
    started = 0
    for report in pending_reports():
        try:
            home = _home(report)
        except Exception:
            logger.exception("the report of chat %s waits for the next start: not every account's chats could be read", report.get("id"))
            continue
        if home is None:
            _delivered(report)
            continue
        with accounts.as_account(home):
            _schedule(report)
            started += 1
    return started


async def _deliver(parent_id: str, report: dict, poll: float = 0.25, wait: float = 6 * 3600) -> None:
    """Wait until the parent is free, then save the report there and start the parent's turn on it (or only save it
    when the kill switch is on or the person stopped the child)."""
    from services import chat_bot_service, chat_service
    deadline = time.monotonic() + wait
    while (waits := chat_bot_service.message_waits(parent_id)) or chat_service.is_busy(parent_id):
        if waits:   # an earlier message there waits for its bot: this report comes after it, however long
            deadline = time.monotonic() + wait
            await asyncio.sleep(poll * 20)
            continue
        if time.monotonic() > deadline:
            logger.warning("chat %s stayed busy; the report of %s waits for the next start", parent_id, report["id"])
            return
        await asyncio.sleep(poll)
    parent = session_manager.get_session(parent_id)
    if parent is None:
        gone = store.get_session_header(parent_id, include_trashed=True) is None
        if gone:                                  # deleted for good: nowhere to deliver
            _delivered(report)
            return
        # In Recently deleted: the report is saved into the chat (no turn starts) so restoring it brings the report back.
        content = f"Report from \"{report['title']}\": {report['status']}"
        extra = {"child_report": {key: report[key] for key in ("id", "title", "status", "line", "at")}}
        try:
            session_manager.append_message(parent_id, "user", content, extra=extra, include_trashed=True)
        except KeyError:
            pass
        _delivered(report)
        return
    content = f"Report from \"{report['title']}\": {report['status']}"
    extra = {"child_report": {key: report[key] for key in ("id", "title", "status", "line", "at")}}
    wake = report["status"] != "stopped" and not _halted(_owner(parent))
    if not wake:
        chat_service.claim_session(parent_id)   # free a moment ago, and nothing awaited since: never contested
        try:
            session_manager.append_message(parent_id, "user", content, extra=extra)
        finally:
            chat_service.release_session(parent_id)
        _delivered(report)
        _notify(parent_id)
        return
    from core.untrusted import wrap_untrusted
    note = ("\n\n[Not from the person: a chat you started finished a turn. Its answer is below. Tell the person what "
            "matters, or follow up with it using message_chat (chat id " + report["id"] + ").]\n"
            + wrap_untrusted(f"the answer of your child chat \"{report['title']}\"",
                             report["text"] + ("\n[clipped: the whole answer is in that chat]" if report["clipped"] else "")))
    try:
        _start_turn(parent_id, content, report_to=parent.get("parent_id") or None, extra=extra, reference_context=note,
                    persons_job=report.get("persons_job") is True)
    except Exception:
        logger.exception("could not start chat %s on its child's report", parent_id)
    finally:
        _delivered(report)


def _notify(session_id: str) -> None:
    """A report saved without a turn: open windows read the chat again (the same packet a background reply uses)."""
    try:
        from services import chat_live
        message = (session_manager.get_session(session_id) or {}).get("messages", [])[-1]
        chat_live.broadcast_followup(session_id, message)
    except Exception:
        pass


# -- the Session Rail ----------------------------------------------------------------------------------------------

def _status(session_id: str, owner: Optional[str], header: dict) -> tuple[str, str]:
    """(status, last line) of one chat: working, waiting (on the person), done, failed, stopped or idle."""
    from core import permissions
    from services import chat_live
    run = chat_live._runs.get(session_id)
    if run and run.get("status") == "processing":
        owners = {_user_for(owner)} | ({_legacy()} if owner is None else set())
        waiting = bool(run.get("permission")) or any(request.get("surface") == f"chat:{session_id}"
                                                     for who in owners for request in permissions.background_requests(who))
        return ("waiting" if waiting else "working"), _line(run.get("text") or "")
    held = _held(session_id)
    if held:
        return "waiting", held
    session = session_manager.get_session(session_id) or {}
    reply = _last_reply(session)
    if run and run.get("status") in ("done", "failed", "stopped"):
        return run["status"], _line(reply.get("content") or run.get("error") or "")
    if not reply:
        return "idle", ""
    status = {"failed": "failed", "interrupted": "stopped"}.get(reply.get("status") or "", "done")
    return status, _line(reply.get("content") or "")


def _held(session_id: str) -> Optional[str]:
    """Why a message here waits for the bot that answers in this chat, in the words of its card; None when none does."""
    from services import chat_bot_service
    return (chat_bot_service.waiting_view(session_id) or {}).get("title")


def _legacy() -> str:
    try:
        from services.bot_attention import legacy_owner
        return legacy_owner() or ""
    except Exception:
        return ""


def family(session_id: str) -> dict:
    """This chat's family for the rail: its parent, itself and every chat below it, each with its live status and
    last line. Only chats with the same owner are listed."""
    session = session_manager.get_session(session_id)
    if session is None:
        raise KeyError(session_id)
    owner = _owner(session)
    rows = [row for row in store.family_rows(root_of(session)) if row.get("owner_user") == owner]
    by_parent: dict[Optional[str], list[dict]] = {}
    for row in rows:
        by_parent.setdefault(row.get("parent_id"), []).append(row)

    def node(row: dict, level: int) -> dict:
        status, line = _status(row["id"], owner, row)
        return {"id": row["id"], "title": row.get("title") or "Chat", "parent_id": row.get("parent_id"),
                "level": level, "status": status, "line": line, "updated_at": row.get("updated_at"),
                **({"held": True} if status == "waiting" and _held(row["id"]) else {}),   # not on the person: on its bot
                "children": [node(child, level + 1) for child in by_parent.get(row["id"], [])]}

    level = depth(session)
    parent = None
    parent_row = next((row for row in rows if row["id"] == session.get("parent_id")), None)
    if parent_row:
        status, line = _status(parent_row["id"], owner, parent_row)
        parent = {"id": parent_row["id"], "title": parent_row.get("title") or "Chat", "level": level - 1,
                  "status": status, "line": line, "updated_at": parent_row.get("updated_at"), "children": []}
    me = next((row for row in rows if row["id"] == session_id), {"id": session_id, "title": session.get("title")})
    return {"id": session_id, "root_id": root_of(session), "level": level, "max_depth": MAX_DEPTH,
            "parent": parent, "self": node(me, level)}


def has_family(session: dict) -> bool:
    return bool(session.get("parent_id")) or bool(store.children_of(session["id"]))


# -- stopping and deleting -----------------------------------------------------------------------------------------

def descendants(session_id: str) -> list[str]:
    """Every chat below this one, children before their own children."""
    found, queue = [], [session_id]
    while queue and len(found) < MAX_CHILDREN ** MAX_DEPTH:
        children = store.children_of(queue.pop(0))
        found.extend(children)
        queue.extend(children)
    return found


def can_delete(session: dict, user: str) -> bool:
    """Only the owner deletes a chat that has children (the single local user owns chats that name nobody)."""
    from core import accounts
    from core.auth import SINGLE_USER, auth_manager
    owner = _owner(session)
    return accounts.same_person(owner, user) or (owner is None and (user == SINGLE_USER or auth_manager.is_admin(user)))


async def remove_children(session_id: str, choice: str) -> int:
    """Before a chat goes to Recently deleted (core/chat_trash.py): keep its children as top-level chats ("keep"), or
    let every chat below it go with it ("delete"). Returns how many chats were moved or are to go. Either way, every
    chat below that is working is stopped first, and its turn has ended before anything is moved (review N2). "keep"
    re-parents the children, a row-level write (store.set_family) that a later save of the whole document cannot undo.
    "delete" stops the live parts of each chat below (its computer and its brain) and leaves the move to the trash to
    the caller, which trashes them together with this chat in one transaction (a crash cannot leave half a family)."""
    from services import chat_live
    if choice not in ("keep", "delete"):
        raise Refused("Choose keep or delete for the chats this chat started.")
    below = descendants(session_id)
    for chat in reversed(below):   # the deepest first, so nothing below a stopped chat reports into it afterwards
        turn = chat_live.current_turn(chat)
        if turn and turn["status"] == "processing" and chat_live.stop(chat, turn["turn_id"], reason="person"):
            if not await chat_live.wait_settled(chat, turn["turn_id"], timeout=15):
                raise Refused("A chat it started is still stopping. Try again in a moment.")
    if choice == "keep":
        children = store.children_of(session_id)
        for child in children:
            store.set_family(child, None, None)
            for under in descendants(child):
                header = store.get_session_header(under)
                if header:
                    store.set_family(under, header[0].get("parent_id"), child)
        return len(children)
    from core import chat_trash
    for chat in reversed(below):
        await chat_trash.stop_live_parts(chat)
    return len(below)
