"""Who answers in an ordinary chat: the person's bots to pick from, what a bot would bring, the change itself, the lines it
leaves in the chat and a message that waits for a busy bot (host feature `chat_bot`; the rules are core/chat_bot.py).

A change never cuts into a reply: made during one, it is kept on the chat and applied when the reply ends. It closes the
live model connection and forgets the provider's own copy, so the next turn starts from the messages so far, as moving a
chat to another project does. Nothing already said changes, and each reply keeps the name of who wrote it.
"""
from __future__ import annotations

import asyncio
import logging
import os
import time
import uuid
from typing import Optional

from fastapi import HTTPException

from core import chat_bot, model_endpoints, projects, session_manager_store as store
from core.session_manager import session_manager

logger = logging.getLogger(__name__)

APPROVALS = {"ask": "Asks first", "edits": "Edits alone", "auto": "Auto", "full": "Full", "custom": "Custom"}
NOT_READY = {"off": "{name} is off.", "archived": "{name} is archived.", "no_model": "None of {name}'s models is connected.",
             "missing": "{name} was deleted."}
_tasks: set = set()


class Refused(ValueError):
    pass


# -- the bots ------------------------------------------------------------------------------------------------------------

def _agents():
    from services.agent_service import agent_service
    return agent_service


def _may_use(agent: Optional[dict], user: str) -> bool:
    """A bot this person can put in a chat: theirs, and not a built-in one (Kip has his own page)."""
    from services import bot_attention
    return bool(agent and not agent.get("builtin") and
                (not bot_attention.owner_of(agent) or bot_attention.owner_of(agent) == user))


def _archived(agent: Optional[dict]) -> bool:
    return bool(agent and agent.get("hidden"))   # what Bots calls archived


def status(agent: Optional[dict], session: Optional[dict] = None) -> str:
    """ready, or why the bot cannot answer: missing, archived, off, no_model."""
    if agent is None:
        return "missing"
    if _archived(agent):
        return "archived"
    if not agent.get("enabled", True):
        return "off"
    from services import bot_model_choice, bot_model_turn
    if bot_model_choice.on(agent):   # it picks from its list: one usable model there is enough. May look at a local server
        return "ready" if bot_model_turn.can_start(agent["id"]) else "no_model"
    # The person's own pick in this chat comes first; else the bot's present model.
    endpoint = (session or {}).get("model_endpoint_id") if session and not _follows(session, agent) else _agents().chat_endpoint(agent)
    return "ready" if endpoint and model_endpoints.get_endpoint(endpoint) else "no_model"


def untouched(session: dict) -> bool:
    """Whether the chat is on the model the bot joined with."""
    return session.get("model_endpoint_id") == session.get("attached_endpoint") and session.get("model_override") is None


def _follows(session: dict, agent: dict) -> bool:
    """Whether this chat still uses the bot's own model: the person has not picked one here since the bot joined. A model
    the bot picked itself (services/bot_model_choice.py) is not the person's."""
    from services import bot_model_choice, bot_model_turn
    if bot_model_choice.on(agent):
        return bot_model_turn.picked_by_person(session, agent) is None
    if _leftover(session):   # the owner turned the choice off; the next turn puts the chat back (bot_model_turn.before_chat)
        return not bot_model_turn.persons_model(session, agent)
    return untouched(session)


def _leftover(session: dict) -> bool:
    from services import bot_model_turn
    return any((session.get("thread") or {}).get(key) for key in bot_model_turn.THREAD_KEYS)


def model_words(agent: dict, session: Optional[dict] = None) -> dict:
    """{endpoint_id, model, name}: what the bot answers with here, as the model picker names it. For a bot that picks
    for each message: how many models it may use."""
    from core import model_catalog
    from services import bot_model_choice
    own = session if session and not _follows(session, agent) else None
    if own is None and bot_model_choice.on(agent):
        label = bot_model_choice.label_for(agent)
        if label["count"] != 1 or not label["usable"]:
            return {"endpoint_id": None, "model": "", "connected": bool(label["usable"]),
                    "name": f"{label['count']} models" if label["usable"] else "Not connected"}
    endpoint_id = own.get("model_endpoint_id") if own else _agents().chat_endpoint(agent)
    endpoint = model_endpoints.get_endpoint(endpoint_id) if endpoint_id else None
    override = own.get("model_override") if own else agent.get("model_override")
    model = (override if override is not None else (endpoint or {}).get("model")) or ""
    try:
        entry = model_catalog.get_model((endpoint or {}).get("kind") or "", model)
    except Exception:
        entry = None
    return {"endpoint_id": endpoint_id if endpoint else None, "model": model, "connected": bool(endpoint),
            "name": ((entry or {}).get("display_name") or model or (endpoint or {}).get("name") or "") if endpoint else "Not connected"}


def face(agent: dict) -> dict:
    """What a face, a name and a job need, with nothing else of the bot's record."""
    return {"id": agent["id"], "name": agent.get("name") or "Bot", "job": agent.get("role") or "",
            **{key: agent.get(key) for key in ("color", "avatar", "avatar_image", "mascot", "mascot_expression", "revision")
               if agent.get(key) is not None}}


def name_of(bot_id: Optional[str]) -> str:
    return str((_agents().get(bot_id) or {}).get("name") or "") if bot_id else ""


def _to_pick(user: str) -> list[dict]:
    return [a for a in _agents().list_agents() if _may_use(a, user) and not _archived(a)]


def bots(user: str) -> list[dict]:
    """The pick list: this person's bots with their jobs. Kip and archived bots are not in it; one that is off is."""
    return [{**face(a), "status": status(a), "model": model_words(a)["name"]} for a in _to_pick(user)]


def names(user: str) -> list[dict]:
    """The same list for a paired device: names and pictures, nothing else."""
    return [{key: value for key, value in face(a).items() if key not in ("job", "revision")} for a in _to_pick(user)]


# -- what applies ----------------------------------------------------------------------------------------------------------

def _apps(agent: dict, user: str) -> list[str]:
    from services import bot_grants
    try:
        found = bot_grants.effective(bot_grants.Scope(agent["id"], user, True))["apps"]
    except Exception:
        logger.exception("could not read what bot %s may use", agent.get("id"))
        return []
    return [app["name"] for app in found if app["available"] and any(tool["state"] == "on" for tool in app["tools"])]


def access(session: dict, agent: dict, user: str) -> dict:
    """The two lists of the card: what the bot brings, and what this chat gives it."""
    from core import bot_policy
    from services import chat_rail
    names = _apps(agent, user)
    known = {n.casefold() for n in names}
    try:
        kairos = [item["product"] for item in chat_rail._connectors(session)["items"]]
    except Exception:
        kairos = []
    project = projects.get_project(session["project_id"]) if session.get("project_id") else None
    folder = session.get("workspace_dir")
    mode = bot_policy.effective_policy(agent["id"]).mode
    return {"brings": {"approvals": APPROVALS.get(mode, mode), "approval_mode": mode, "connections": names,
                       "memory": "Its own notes" if agent.get("memory_enabled", True) is not False else "Off"},
            "gives": {"project": {"id": project["id"], "name": project["name"]} if project else None,
                      "folder": os.path.basename(folder.rstrip("/\\")) or folder if folder else None,
                      "messages": "Everything said here"},
            "not_shared": [name for name in kairos if name.casefold() not in known]}


# -- the state a page draws --------------------------------------------------------------------------------------------------

def busy_elsewhere(bot_id: str, session_id: str) -> int:
    """How many other chats the bot is answering in right now, when that is all it can take; else 0."""
    from services import bot_chat_service
    agent = _agents().get(bot_id) or {}
    running = bot_chat_service.running_threads(bot_id, session_id)
    return len(running) if len(running) >= int(agent.get("thread_limit") or 3) else 0


def state(session: dict, user: str) -> dict:
    """Who answers here and what the page says about it. Read by everyone who may open the chat; only the owner changes it."""
    session_id, bot_id = session["id"], chat_bot.attached(session)
    agent = _agents().get(bot_id) if bot_id else None
    pending = session.get("attached_pending")
    out = {"session_id": session_id, "can_change": can_change(session, user), "bot": None, "status": "kairos", "pending": None,
           "waiting": None, "deleted": session.get("attached_deleted"), "moved": session.get("attached_moved"),
           "replace_from": True}   # POST /api/chat/live takes it: "Run again with…" as one request (routes/chat_routes.py)
    if agent:
        from core import bot_policy
        mode = bot_policy.effective_policy(agent["id"]).mode
        out.update(bot=face(agent), status=status(agent, session), model=model_words(agent, session),
                   approvals=APPROVALS.get(mode, mode), approval_mode=mode)
    if pending:
        nxt = _agents().get(pending.get("agent_id")) if pending.get("agent_id") else None
        out["pending"] = {"bot": face(nxt) if nxt else None}
    if session.get("attached_wait"):
        out["waiting"] = {"index": session["attached_wait"]["index"], "busy": busy_elsewhere(bot_id, session_id) if bot_id else 0}
    if agent:
        out.update(_choice_view(session, agent))
    return out


def _choice_view(session: dict, agent: dict) -> dict:
    """For a bot that picks its model: the model button's list and the waiting message's card. Nothing while it does not."""
    from services import bot_model_choice, bot_model_holds, bot_model_turn
    row = _hold_of(session)
    view = bot_model_holds.view(row) if row else None
    if view:
        view["index"] = row["index"]
    if not bot_model_choice.on(agent):
        return {"model_hold": view} if view else {}
    return {"model_hold": view, "model_choice": {**bot_model_choice.label_for(agent),
                                                 "pinned": bot_model_turn.picked_by_person(session, agent)}}


def shown_messages(session: dict, messages: list[dict]) -> list[dict]:
    """The chat's messages without the model line of a reply whose bot does not pick now, as in the bot's own chats."""
    from services import bot_model_choice
    asked: dict = {}

    def picks(bot_id):
        if bot_id not in asked:
            asked[bot_id] = bot_model_choice.on(_agents().get(bot_id)) if bot_id else False
        return asked[bot_id]
    return [m if "model_pick" not in m or picks((m.get("answered_by") or {}).get("id"))
            else {k: v for k, v in m.items() if k != "model_pick"} for m in messages]


def can_change(session: dict, user: str) -> bool:
    """Only the chat's owner, who must also be able to use bots (an admin account, as everywhere in Bots)."""
    from core.auth import auth_manager
    from services import bot_attention
    return bool(auth_manager.is_admin(user) and bot_attention.owns(session, user)
                and not session.get("agent_id") and not session.get("forge") and not chat_bot.outsiders_write(session))


def _must_change(session: dict, user: str) -> None:
    if can_change(session, user):
        return
    if chat_bot.outsiders_write(session):
        raise HTTPException(403, "People outside Kairos can write in this chat, so a bot cannot answer in it."
                            if any(store.outsiders_write_here(i) for i in {session["id"], session.get("root_id")} if i) else
                            "This chat belongs to another part of Kairos, so a bot cannot answer in it.")
    raise HTTPException(403, "Only the owner of this chat can choose who answers in it")


def faces(session: dict) -> dict:
    """The present face of every bot named in this chat, by id: its replies and lines keep only the name they had."""
    ids = {(m.get("answered_by") or {}).get("id") for m in session.get("messages") or []}
    return {agent["id"]: face(agent) for agent in (_agents().get(i) for i in ids if i) if agent}


def name_bots(items: list[dict]) -> None:
    """Put `bot`, the face of who answers in each listed chat, in place of its bare id (null: Kairos)."""
    agents = _agents() if chat_bot.enabled() and any(item.get("attached_agent_id") for item in items) else {}
    for item in items:
        bot_id = item.pop("attached_agent_id", None)
        agent = agents.get(bot_id) if bot_id and not chat_bot.outsiders_write(item) else None
        item["bot"] = face(agent) if agent else None


def chats_of(bot_id: str, user: str) -> list[dict]:
    """The ordinary chats this bot answers in, for its conversation list ("In your chats")."""
    from services import bot_attention
    names = {p["id"]: p["name"] for p in projects.list_projects()}
    rows = []
    for session_id in store.attached_session_ids(bot_id):
        found = store.get_session_header(session_id)
        if found and bot_attention.owns(found[0], user) and chat_bot.attached(found[0]):
            doc = found[0]
            rows.append({"id": doc["id"], "title": doc.get("title") or "Chat", "updated_at": doc.get("updated_at"),
                         "project": names.get(doc.get("project_id"))})
    return sorted(rows, key=lambda row: -(row["updated_at"] or 0))


def _tell(session_id: str) -> None:
    try:
        from services import chat_live
        chat_live.broadcast_owner({"type": "chat_bot", "sessionId": session_id})
    except Exception:
        logger.exception("could not tell the open pages that who answers in %s changed", session_id)


# -- changing who answers ----------------------------------------------------------------------------------------------------

def _line(kind: str, name: str) -> str:
    return {"answers": f"{name} answers from here", "deleted": f"{name} was deleted. Kairos answers now."}[kind]


def _write_line(session_id: str, kind: str, agent: Optional[dict], before: Optional[dict], *, undo: bool = True) -> None:
    """The line in the chat. For the page and any app that does not know it (it reads as plain text); no model reads it."""
    name = (agent or {}).get("name") or "Kairos"
    session_manager.append_message(session_id, "assistant", _line(kind, name if kind == "answers" else (before or {}).get("name") or "The bot"),
                                   extra={"display_only": True, "kind": "answerer", "answerer": {
                                       "id": uuid.uuid4().hex, "bot": face(agent) if agent else None,
                                       "before": face(before) if before and before.get("id") else None, "undo": undo}},
                                   include_trashed=True)


def _set(session_id: str, agent: Optional[dict]) -> None:
    """The saved change itself: the bot, its model, and the chat's own model kept for when Kairos answers again."""
    session = store.get_session(session_id, include_trashed=True)
    if session is None:
        return
    had = bool(session.get("attached_agent_id"))
    if had and session["attached_agent_id"] != (agent or {}).get("id"):
        from services import bot_model_holds
        row = bot_model_holds.find(session_id=session_id)
        if row and row.get("attached"):   # a message that waits is answered by whoever answers now (_go_on starts it)
            bot_model_holds.hand_over(row, (agent or {}).get("id"))
    _forget_picks(session)
    if not had and agent:
        session["attached_prior_model"] = {key: session.get(key) for key in ("model_endpoint_id", "model_override", "model_effort")}
    if agent:
        endpoint = _agents().chat_endpoint(agent)
        session.update(attached_agent_id=agent["id"], attached_endpoint=endpoint, model_endpoint_id=endpoint,
                       model_override=None, model_effort=None)
    elif had:
        prior = session.get("attached_prior_model") or {}
        session.update({key: prior.get(key) for key in ("model_endpoint_id", "model_override", "model_effort")})
        for key in chat_bot.FIELDS:
            session.pop(key, None)
    session.pop("attached_agent_prompt", None)
    for key in ("attached_pending", "attached_deleted", "attached_moved"):
        session.pop(key, None)
    # What the provider remembers was said as someone else: the next turn starts from the saved messages.
    session.update(claude_session_id=None, codex_thread_id=None, antigravity_conversation_id=None)
    store.save_session(session, rebuild_messages_from=store.MESSAGES_UNCHANGED, include_trashed=True)


async def _apply(session_id: str, agent: Optional[dict], *, line: bool = True) -> None:
    """The change, with the chat's claim held by the caller."""
    from services import chat_service
    session = session_manager.get_session(session_id) or {}
    before = _agents().get(session.get("attached_agent_id")) if session.get("attached_agent_id") else None
    await chat_service.reset_provider_state(session_id)
    _set(session_id, agent)
    if line and (before or {}).get("id") != (agent or {}).get("id"):
        _write_line(session_id, "answers", agent, before)


async def _go_on(session_id: str) -> None:
    """Who answers here has changed and nothing holds the chat: the message that waited goes on with them."""
    from services import bot_model_holds
    session = session_manager.get_session(session_id) or {}
    if session.get("attached_wait") and not chat_bot.attached(session):
        await release_wait(session_id)
    row = bot_model_holds.find(session_id=session_id)
    if row and row.get("attached"):
        await bot_model_holds.advance(row)


async def change(session_id: str, bot_id: Optional[str], user: str) -> dict:
    """The person chose who answers here: a bot, or None for Kairos. During a reply it is kept for after it."""
    from services import chat_live, chat_service
    session = session_manager.get_session(session_id)
    if session is None:
        raise HTTPException(404, "session not found")
    _must_change(session, user)
    agent = _agents().get(bot_id) if bot_id else None
    if bot_id and (not _may_use(agent, user) or _archived(agent)):
        raise HTTPException(404, "That bot is not available")
    if session.get("attached_wait"):
        raise HTTPException(409, "A message is waiting for this bot. Ask Kairos, or wait for the reply, then change who answers.")
    if chat_live.is_processing(session_id) or chat_service.is_busy(session_id):
        same = (session.get("attached_agent_id") or None) == (bot_id or None)
        store.update_document(session_id, lambda doc: doc.pop("attached_pending", None) if same
                              else doc.update(attached_pending={"agent_id": bot_id or None}))
        # The reply may have ended between the look and the note: then it applies now.
        if not chat_live.is_processing(session_id) and not chat_service.is_busy(session_id):
            await settle(session_id)
    else:
        async with chat_service.session_operation(session_id):
            await _apply(session_id, agent)
        await _go_on(session_id)
    _tell(session_id)
    return await asyncio.to_thread(state, session_manager.get_session(session_id), user)


async def undo(session_id: str, line_id: Optional[str], user: str) -> dict:
    """Undo on the line, or on the bar of a change that waits for the reply. Only the newest change can be undone; with
    nothing said since, its line goes too."""
    from services import chat_live, chat_service
    session = session_manager.get_session(session_id)
    if session is None:
        raise HTTPException(404, "session not found")
    _must_change(session, user)
    if not line_id:
        store.update_document(session_id, lambda doc: doc.pop("attached_pending", None))
        _tell(session_id)
        return state(session_manager.get_session(session_id), user)
    if session.get("attached_wait") or chat_live.is_processing(session_id):
        raise HTTPException(409, "Wait for the reply, then change who answers.")
    async with chat_service.session_operation(session_id):
        session = session_manager.get_session(session_id)
        rows = session.get("messages") or []
        index = next((i for i in range(len(rows) - 1, -1, -1) if rows[i].get("kind") == "answerer"), None)
        if index is None or rows[index]["answerer"].get("id") != line_id or not rows[index]["answerer"].get("undo"):
            raise HTTPException(409, "Who answers has changed since.")
        before = rows[index]["answerer"].get("before")
        agent = _agents().get(before["id"]) if before else None
        if before and (not _may_use(agent, user) or _archived(agent)):
            raise HTTPException(409, f"{before.get('name') or 'That bot'} is not available any more.")
        last = index == len(rows) - 1
        await _apply(session_id, agent, line=not last)
        session = session_manager.get_session(session_id)
        if last:
            session["messages"] = session["messages"][:index]
            store.save_session(session, rebuild_messages_from=index)
        else:
            session["messages"][index]["answerer"]["undo"] = False
            store.save_session(session, rebuild_messages_from=index)
    await _go_on(session_id)
    _tell(session_id)
    return await asyncio.to_thread(state, session_manager.get_session(session_id), user)


async def settle(session_id: str) -> None:
    """Apply a change that waited for a reply, once the chat is idle. Safe to call any time; a claimed chat is left for the
    end of that work."""
    from services import chat_service
    session = session_manager.get_session(session_id) or {}
    if "attached_pending" not in session or chat_service.is_busy(session_id):
        return
    try:
        async with chat_service.session_operation(session_id):
            pending = (session_manager.get_session(session_id) or {}).get("attached_pending")
            if pending is None:
                return
            agent = _agents().get(pending["agent_id"]) if pending.get("agent_id") else None
            if pending.get("agent_id") and (agent is None or _archived(agent)):
                store.update_document(session_id, lambda doc: doc.pop("attached_pending", None))
            else:
                await _apply(session_id, agent)
    except HTTPException:
        return   # someone claimed it first; the end of their work settles it
    await _go_on(session_id)
    _tell(session_id)


def released(bot_id: str) -> int:
    """The bot was deleted: Kairos answers in its chats from now on, and each says so. Chats in Recently deleted too. A
    message that waited for the bot is Kairos's as well."""
    agent = _agents().get(bot_id)
    ids = store.attached_session_ids(bot_id, include_trashed=True)
    for session_id in ids:
        try:
            _set(session_id, None)
            name = (agent or {}).get("name") or "The bot"
            _write_line(session_id, "deleted", None, face(agent) if agent else {"name": name}, undo=False)
            store.update_document(session_id, lambda doc: doc.update(attached_deleted={"name": name}), include_trashed=True)
            _tell(session_id)
            _later(_go_on(session_id))
        except Exception:
            logger.exception("could not hand chat %s back to Kairos", session_id)
    for session_id in store.pending_attach_ids(bot_id):
        store.update_document(session_id, lambda doc: doc.pop("attached_pending", None), include_trashed=True)
    return len(ids)


def moved(session: dict, project_id: Optional[str]) -> None:
    """The chat went to another project while a bot answers in it: the bot's reach went along, and the page says so."""
    if not chat_bot.attached(session) or session.get("project_id") == project_id:
        return
    names = {p["id"]: p["name"] for p in projects.list_projects()}
    was = session.get("project_id")
    if ((session.get("attached_moved") or {}).get("from") or {}).get("id") == project_id and session.get("attached_moved"):
        store.update_document(session["id"], lambda doc: doc.pop("attached_moved", None))   # back where it came from: Undo
        _tell(session["id"])
        return
    store.update_document(session["id"], lambda doc: doc.update(attached_moved={
        "to": {"id": project_id, "name": names.get(project_id)} if project_id else None,
        "from": {"id": was, "name": names.get(was)} if was else None}))
    _tell(session["id"])


# -- a turn --------------------------------------------------------------------------------------------------------------------

async def before_send(session_id: str, user: str, answer_by: Optional[str]) -> Optional[str]:
    """Before the person's message starts a turn: "kairos" when Kairos answers just this one, "wait" when the bot is busy
    in other chats, else None. Raises 409 with why when the bot cannot answer, and nothing is sent."""
    await settle(session_id)
    session, bot_id = _free(session_id)
    if bot_id is None:
        return None
    if answer_by == "kairos":
        return "kairos"
    agent = _agents().get(bot_id)
    return _admit(session, agent, user, await asyncio.to_thread(status, agent, session))


def before_call_work(session_id: str, user: str) -> None:
    """Work asked for in a call here: the rules of a typed message. A busy bot is a refusal too: nothing waits in a call."""
    session, bot_id = _free(session_id)
    if bot_id is None:
        return
    agent = _agents().get(bot_id)
    if _admit(session, agent, user, status(agent, session)) == "wait":
        raise HTTPException(409, f"{name_of(bot_id)} is busy in other chats. Ask again when it has finished there.",
                            headers={"X-Reason": "capacity"})


def _free(session_id: str) -> tuple[dict, Optional[str]]:
    """The chat and the bot that answers in it. 409 while an earlier message here waits."""
    session = session_manager.get_session(session_id) or {}
    if session.get("attached_deleted") or session.get("attached_moved"):
        store.update_document(session_id, lambda doc: (doc.pop("attached_deleted", None), doc.pop("attached_moved", None)))
    bot_id = chat_bot.attached(session)
    if bot_id is None:
        return session, None
    if session.get("attached_wait"):
        raise HTTPException(409, "Your last message is still waiting its turn.", headers={"X-Reason": "waiting"})
    if _hold_of(session, tidy=True):
        raise HTTPException(409, "An earlier message here is still waiting. Cancel it to send another.", headers={"X-Reason": "waiting"})
    return session, bot_id


def _admit(session: dict, agent: Optional[dict], user: str, why: str) -> Optional[str]:
    """Whether this person's words may start the bot's turn: "wait" when it is busy in other chats, else None; 403 or 409
    with the reason. `why` is its `status` here."""
    from core.auth import auth_manager
    if not auth_manager.is_admin(user):
        raise HTTPException(403, "Only the owner of this chat can ask the bot. Ask Kairos instead.", headers={"X-Reason": "not-owner"})
    if why != "ready":
        raise HTTPException(409, NOT_READY[why].format(name=(agent or {}).get("name") or "The bot"), headers={"X-Reason": why})
    from services import bot_spend
    try:
        bot_spend.check(agent["id"])
    except bot_spend.SpendCap as cap:
        raise HTTPException(409, cap.detail, headers={"X-Reason": cap.code}) from None
    return "wait" if busy_elsewhere(agent["id"], session["id"]) else None


def _over_limit(bot_id: str) -> bool:
    from services import bot_spend
    try:
        bot_spend.check(bot_id)
    except bot_spend.SpendCap:
        return True
    return False


def spend_refusal(bot_id: Optional[str]) -> Optional[str]:
    """Why new work nobody typed may not start with this bot (a new nested chat, a follow-up, a message from Kip): the spend
    limit, in the words a typed message gets. None when it may, and when Kairos is the one who would do it."""
    from services import bot_spend
    if not bot_id or not _over_limit(bot_id):
        return None
    return f"this month's bot spend cap is reached. {bot_spend.CAP_TEXT}"


def can_answer(session: dict) -> bool:
    bot_id = chat_bot.attached(session)
    return bot_id is not None and status(_agents().get(bot_id), session) == "ready"


def gives_way(session: dict) -> bool:
    """For a turn nobody typed (a nested chat's report or brief, a message from Kip): whether Kairos does it because the bot
    cannot. Never because none of the models on the bot's list can be used: that job waits (David, 2026-12-22)."""
    from services import bot_model_choice
    bot_id = chat_bot.attached(session)
    agent = _agents().get(bot_id) if bot_id else None
    why = status(agent, session)
    return why != "ready" and not (why == "no_model" and bot_model_choice.on(agent))


def message_waits(session_id: str) -> bool:
    """Whether a message in this chat waits for its bot: for a model, its turn, or the spend limit. Another turn that nobody
    typed keeps off until it has run: only one message can wait, and the second would be lost."""
    session = session_manager.get_session(session_id)
    return bool(session and chat_bot.attached(session) and (session.get("attached_wait") or _hold_of(session)))


def waiting_view(session_id: str) -> Optional[dict]:
    """The card of the message that waits in this chat (services/bot_model_holds.py `view`), or None."""
    from services import bot_model_holds
    session = session_manager.get_session(session_id)
    return bot_model_holds.view(_hold_of(session)) if session and chat_bot.attached(session) else None


async def stop_waiting(session_id: str) -> bool:
    """Stop, pressed on a chat where a job nobody typed waits: it is given up, as with Cancel the job. The person's own
    waiting message is not: Stop with nothing running never takes it away."""
    from services import bot_model_holds
    session = session_manager.get_session(session_id)
    row = _hold_of(session) if session and chat_bot.attached(session) else None
    return bool(row and row["payload"]["unattended"] and await bot_model_holds.cancel(row["id"]))


def hold_back(session: dict, *, text: str, index: int, owner: str, context: str, turn_note: str, report_to: Optional[str],
              is_admin: bool, persons_job: bool | str = False) -> bool:
    """A turn nobody typed is about to start (services/chat_live.py start, with the chat's claim held): True when it must wait,
    for the spend limit or because the bot is at its limit of chats at once. It is kept as it was asked, then. It goes
    behind a message that already waits for the same bot."""
    from services import bot_model_holds
    bot_id, session_id = chat_bot.attached(session), session["id"]
    message = store.get_message(session_id, index)
    if message is None or _hold_of(session, tidy=True):
        return False
    reason = "spend" if _over_limit(bot_id) else "busy" if busy_elsewhere(bot_id, session_id) or _others_wait(bot_id, session_id) else None
    if reason is None:
        return False
    bot_model_holds.hold(_agents().get(bot_id), "chat", None, facts={"reason": reason, "until": None}, owner=owner,
                         session_id=session_id, attached=True, title=" ".join(text.split())[:120], index=index,
                         message_ts=message.get("ts"), payload={
                             "text": text, "attachment_ids": [], "references": [], "context": context or "", "turn_note": turn_note,
                             "is_admin": bool(is_admin), "unattended": True, "report_to": report_to, "from_phone": False,
                             "by_hand": False, "persons_job": persons_job})
    _tell(session_id)
    if reason == "busy":
        _later(drain(bot_id))   # a place may be free already, with others before this one
    return True


def may_use(session_id: str, key: str) -> None:
    """"Run again with…" takes only a model on the list of the bot that answers here."""
    from services import bot_model_choice as choice
    bot = _agents().get(chat_bot.attached(session_manager.get_session(session_id)))
    if not choice.on(bot) or not any(choice.key(entry) == key for entry in choice.allowed(bot)):
        raise HTTPException(409, f"That model is not on {(bot or {}).get('name') or 'the bot'}'s list.")


async def prepare(session_id: str) -> None:
    """The start of a turn the attached bot answers: its present identity and model, so a change the owner made to the bot
    counts from this turn on. The connection is rebuilt only when the text or the model changed."""
    session = session_manager.get_session(session_id) or {}
    if not chat_bot.attached(session):
        if chat_bot.enabled() and session.get("attached_agent_id") and chat_bot.outsiders_write(session):
            logger.warning("chat %s is a channel's now: its bot was taken out and Kairos answers", session_id)
            await _apply(session_id, None, line=False)
        return
    from services import bot_turn_context, chat_service
    bot_id = chat_bot.answering(session)
    voice = bot_id or "kairos"
    if session.get("attached_voice", bot_id) != voice or not bot_id:
        # The last turn here was someone else's: what the provider remembers of it is not this one's to go on from.
        await chat_service.reset_provider_state(session_id)
    if session.get("attached_voice") != voice:
        store.update_document(session_id, lambda doc: doc.update(attached_voice=voice))
    session = session_manager.get_session(session_id)
    if not bot_id:
        return
    agent = _agents().get(bot_id)
    if agent is None:
        return
    text = bot_turn_context.identity_text(bot_id, session_id) + (
        "\nYou are answering in one of the person's ordinary chats, in place of Kairos. Earlier replies may be Kairos's or "
        "another bot's, not yours. From here you can use this chat's project only, never another project, and never the "
        "chat's own connectors: only yours.")
    from services import bot_model_choice
    # A bot that picks (or just stopped picking) has its model set by services/bot_model_turn.py before_chat, right after.
    picks = bot_model_choice.on(agent) or _leftover(session)
    endpoint = _agents().chat_endpoint(agent) if not picks and _follows(session, agent) else session.get("model_endpoint_id")
    changed = {}
    if text != session.get("attached_agent_prompt"):
        changed["attached_agent_prompt"] = text
    if endpoint != session.get("model_endpoint_id"):
        await chat_service.reset_provider_state(session_id)
        session = session_manager.get_session(session_id)
        changed.update(model_endpoint_id=endpoint, attached_endpoint=endpoint, model_effort=None)
    if changed:
        await chat_service.close_session_brain(session_id)
        session.update(changed)
        store.save_session(session, rebuild_messages_from=store.MESSAGES_UNCHANGED)


def answered_by(session: dict) -> dict:
    """What a saved reply carries: who wrote it, by name, so it still reads right when the bot is renamed or gone. A reply
    by Kairos in a chat a bot answers in says so too; any other chat's replies carry nothing."""
    if session.get("agent_id") or not chat_bot.attached(session):
        return {}
    bot_id = chat_bot.answering(session)
    agent = _agents().get(bot_id) if bot_id else None
    return {"answered_by": {"id": bot_id, "name": (agent or {}).get("name") or "Bot", "job": (agent or {}).get("role") or ""}
            if bot_id else {"id": None, "name": "Kairos"}}


# -- a message that waits for a busy bot ----------------------------------------------------------------------------------------

def held(session_id: str, request_id: Optional[str]) -> Optional[dict]:
    """The answer to the same send again (a phone or a window that lost the first one), while its message waits."""
    from services import bot_model_holds
    wait = (session_manager.get_session(session_id) or {}).get("attached_wait")
    if not wait and request_id:   # its turn came, and the spend limit was reached
        row = bot_model_holds.find(session_id=session_id)
        wait = row and {"index": row.get("index"), "request_id": (row.get("payload") or {}).get("request_id")}
    if not wait or not request_id or wait.get("request_id") != request_id:
        return None
    return {"turn_id": None, "queued": True, "reason": "capacity", "message_index": wait["index"]}


def hold(session_id: str, user: str, *, text: str, attachment_ids: list, references: list, metadata: list, from_phone: bool,
         extra: dict, request_id: Optional[str] = None, index: Optional[int] = None, model_key: Optional[str] = None) -> dict:
    """The bot is at its limit in other chats: the message is saved now (`index`: it already is) and its turn starts when one
    of those ends, with `model_key` for that answer only: kept with the message, so nothing of it stays on the chat."""
    if index is None:
        index = session_manager.append_message(session_id, "user", text, extra=extra)
    store.update_document(session_id, lambda doc: doc.update(attached_wait={
        "index": index, "user": user, "text": text, "attachment_ids": attachment_ids, "references": references,
        "metadata": metadata, "from_phone": from_phone, "request_id": request_id, "at": time.time(),
        "model_key": model_key}))
    _tell(session_id)
    return {"turn_id": None, "queued": True, "reason": "capacity", "message_index": index}


async def release_wait(session_id: str, *, by_kairos: bool = False) -> Optional[dict]:
    """Start the waiting message's turn: the bot has room, or the person gave it to Kairos."""
    from core import chat_references
    from core.auth import auth_manager
    from services import chat_live, chat_service
    from services import bot_model_holds
    session = session_manager.get_session(session_id) or {}
    wait = session.get("attached_wait")
    if by_kairos and not wait:
        row = _hold_of(session)
        started = row is not None and await hold_to_kairos(row)
        return {"turn_id": (chat_live.current_turn(session_id) or {}).get("turn_id")} if started else None
    if not wait or chat_live.is_processing(session_id):
        return None
    if not chat_bot.attached(session):   # the bot was deleted meanwhile
        by_kairos = True
    if not by_kairos and (not can_answer(session) or busy_elsewhere(session["attached_agent_id"], session_id)):
        return None
    admin = auth_manager.is_admin(wait["user"])
    if not by_kairos and _over_limit(session["attached_agent_id"]):   # its turn has come, but the limit holds it
        message = store.get_message(session_id, wait["index"]) or {}
        store.update_document(session_id, lambda doc: doc.pop("attached_wait", None))
        bot_model_holds.hold(_agents().get(session["attached_agent_id"]), "chat", None, facts={"reason": "spend", "until": None},
                             owner=wait["user"], session_id=session_id, attached=True, title=" ".join(wait["text"].split())[:120],
                             index=wait["index"], message_ts=message.get("ts"), payload={
                                 "text": wait["text"], "attachment_ids": wait["attachment_ids"], "references": wait["metadata"],
                                 "context": "", "turn_note": "", "is_admin": admin, "unattended": False, "report_to": None,
                                 "from_phone": wait["from_phone"], "by_hand": not wait["from_phone"], "persons_job": True,
                                 "request_id": wait.get("request_id"), "model_key": wait.get("model_key")})
        _tell(session_id)
        return None
    try:
        context = await asyncio.to_thread(chat_references.resolve, session_id, wait["references"], admin, wait["user"])
    except ValueError:
        context = ""   # what it pointed at is gone; the message itself still gets its answer
    try:
        chat_service.claim_session(session_id)
    except HTTPException:
        return None
    try:
        if not (session_manager.get_session(session_id) or {}).get("attached_wait"):
            chat_service.release_session(session_id)
            return None
        store.update_document(session_id, lambda doc: doc.pop("attached_wait", None))
        result = chat_live.start(session_id, wait["text"], wait["attachment_ids"], admin, context, wait["metadata"],
                                 user=wait["user"], accepted_index=wait["index"], claimed=True, from_phone=wait["from_phone"], persons_job=True,
                                 answer_by="kairos" if by_kairos else None,
                                 model_key=None if by_kairos else wait.get("model_key"))
    except Exception:
        store.update_document(session_id, lambda doc: doc.update(attached_wait=wait))
        chat_service.release_session(session_id)
        raise
    _tell(session_id)
    return result


def cancel_wait(session_id: str) -> None:
    store.update_document(session_id, lambda doc: doc.pop("attached_wait", None))
    _tell(session_id)


# -- a message that waits for a model, for the spend limit, or (nobody typed it) for its turn (services/bot_model_holds.py) ----------------------------------------------------------------

def _forget_picks(session: dict) -> None:
    """The bot here changed or left: its picks and the person's choice among its models go with it."""
    from services import bot_model_turn
    if session.get("attached_wait"):
        session["attached_wait"] = {**session["attached_wait"], "model_key": None}
    thread = {k: v for k, v in (session.get("thread") or {}).items() if k not in bot_model_turn.THREAD_KEYS}
    if thread != (session.get("thread") or {}):
        session["thread"] = thread
        if not thread:
            session.pop("thread")


def _held_message(row: dict) -> Optional[dict]:
    """The message a hold is about, while it is still in the chat: an edit cuts it out, and another may have its place."""
    message = store.get_message(row["session_id"], row["index"])
    return message if message and message.get("role") == "user" and message.get("ts") == row.get("message_ts") else None


def _hold_of(session: dict, *, tidy: bool = False) -> Optional[dict]:
    """This chat's waiting message, or None. `tidy`: one whose message is gone is taken away for good."""
    from services import bot_model_holds
    row = bot_model_holds.find(session_id=session["id"])
    if row is None or not row.get("attached"):
        return None
    if row["bot_id"] == chat_bot.attached(session) and _held_message(row):
        return row
    if tidy:
        give_up_hold(session["id"])
    return None


def hold_turn(session_id: str, run: dict, *, is_admin: bool, attachment_ids: list, references: list, context: str,
              turn_note: str) -> bool:
    """The turn found none of the bot's models usable after it had started: the message is saved, and everything its turn
    was started with is kept, its limits included. False when an earlier message here already waits: that one stays."""
    from services import bot_model_holds, bot_model_turn
    session, held = session_manager.get_session(session_id) or {}, run["_model_hold"]
    agent = _agents().get(run.get("_agent_id"))
    message = store.get_message(session_id, held["index"])
    if agent is None or message is None or _hold_of(session, tidy=True):
        return False
    bot_model_holds.hold(agent, "chat", held["states"], owner=run.get("_owner"), session_id=session_id, attached=True,
                         title=" ".join(run["prompt"].split())[:120], index=held["index"], message_ts=message.get("ts"),
                         payload={"text": run["prompt"], "attachment_ids": list(attachment_ids or []), "references": references or [],
                                  # What the person chose is read again; a nested chat's report has only this text.
                                  "context": "" if references else context or "", "turn_note": turn_note,
                                  "is_admin": bool(is_admin), "unattended": bool(run.get("_unattended")),
                                  "report_to": run.get("_report_to"), "from_phone": bool(run.get("_from_phone")),
                                  "by_hand": bool(run.get("_by_hand")), "persons_job": run.get("_persons_job") or False,
                                  "model_key": run.get("_model_key")})
    if run.get("_model_key"):   # it waits with its message, not on the chat
        bot_model_turn.not_used(session_id, run["_model_key"])
    _tell(session_id)
    return True


def takes(row: dict) -> tuple[str, dict]:
    """(who, the hold) for a waiting message now: "bot", "kairos" when no bot answers here any more or it cannot do a turn
    nobody typed, "later" while the chat or the kill switch holds it, "gone" when the message or the chat is."""
    from services import bot_model_holds, chat_family, chat_live, chat_service
    session_id = row["session_id"]
    session = session_manager.get_session(session_id)
    if session is None:   # in Recently deleted it waits on
        return "later" if store.get_session_header(session_id, include_trashed=True) else "gone", row
    if _held_message(row) is None:
        return "gone", row
    row = bot_model_holds.hand_over(row, chat_bot.attached(session))
    unattended = row["payload"]["unattended"]
    if (unattended and chat_family._halted(chat_family._owner(session))) or chat_live.is_processing(session_id) \
            or chat_service.is_busy(session_id):
        return "later", row
    return "kairos" if row["bot_id"] is None or unattended and gives_way(session) else "bot", row


def not_now(row: dict) -> Optional[dict]:
    """Why the bot may not start its waiting message yet, as the hold keeps it, or None. Its models are looked at apart."""
    from services import bot_model_choice
    session, agent = session_manager.get_session(row["session_id"]), _agents().get(row["bot_id"])
    why = status(agent, session)
    reason = "off" if why in ("off", "archived", "missing") else "lost" if why == "no_model" and not bot_model_choice.on(agent) \
        else "spend" if _over_limit(row["bot_id"]) else "busy" if busy_elsewhere(row["bot_id"], row["session_id"]) else None
    return {"reason": reason, "until": None} if reason else None


def does_it(session: dict) -> Optional[str]:
    """The bot that would do a turn nobody typed in this chat, or None: Kairos."""
    bot_id = chat_bot.attached(session)
    return bot_id if bot_id and not gives_way(session) else None


def _others_wait(bot_id: str, session_id: str) -> bool:
    """Whether a message in another chat already waits for its turn with this bot."""
    from services import bot_model_holds
    if any(row["bot_id"] == bot_id and row.get("attached") and row["reason"] == "busy" and row["session_id"] != session_id
           for row in bot_model_holds.every()):
        return True
    return any((store.get_session_header(i) or [{}])[0].get("attached_wait") for i in store.attached_session_ids(bot_id) if i != session_id)


async def hold_to_kairos(row: dict) -> bool:
    """The waiting message is answered by Kairos now, on the chat's own model: the person asked, or no bot answers here any
    more. A bot that is in the chat stays."""
    from services import bot_model_holds, bot_model_turn
    if not await resume_held(row, by_kairos=True):
        return False
    bot_model_holds.give_up(row["session_id"])
    bot_model_turn.once(row["session_id"], None)
    _tell(row["session_id"])
    return True


async def resume_held(row: dict, *, by_kairos: bool = False) -> bool:
    """Start the waiting message's turn as it was first started, never with more rights. False: not just now."""
    from core import chat_references
    from core.auth import auth_manager
    from services import bot_model_holds, chat_live, chat_service
    session_id, owner, payload = row["session_id"], row["owner"], row["payload"]
    admin = bool(payload["is_admin"] and auth_manager.is_admin(owner))
    context = payload["context"]
    if payload["references"]:
        try:
            context = await asyncio.to_thread(chat_references.resolve, session_id, payload["references"], admin, owner)
        except ValueError:
            context = ""   # what it pointed at is gone; the message itself still gets its answer
    try:
        chat_service.claim_session(session_id)
    except HTTPException:
        return False
    try:
        # Read again with the claim held: the chat, the message or who answers may have changed meanwhile, or it was
        # cancelled or given to Kairos.
        session = session_manager.get_session(session_id)
        if bot_model_holds.get(row["id"]) is None or _held_message(row) is None or not by_kairos and (
                chat_bot.attached(session) != row["bot_id"] or not_now(row) is not None):
            chat_service.release_session(session_id)
            return False
        chat_live.start(session_id, payload["text"], payload["attachment_ids"], admin, context, payload["references"],
                        user=owner, accepted_index=row["index"], claimed=True, turn_note=payload["turn_note"],
                        from_phone=payload["from_phone"], by_hand=payload["by_hand"], unattended=payload["unattended"],
                        persons_job=payload.get("persons_job"),
                        report_to=payload["report_to"], answer_by="kairos" if by_kairos else "bot",
                        model_key=None if by_kairos else payload.get("model_key"))
    except Exception:
        chat_service.release_session(session_id)
        raise
    return True


def held_cancelled(row: dict) -> None:
    """The person gave the waiting message up: it stays in the chat."""
    from services import bot_model_turn
    try:
        session_manager.append_message(row["session_id"], "assistant", "You cancelled this.",
                                       extra={"display_only": True, "kind": "stopped"})
    except KeyError:
        return
    bot_model_turn.once(row["session_id"], None)
    _report_given_up(row)
    _tell(row["session_id"])


def give_up_hold(session_id: str) -> None:
    from services import bot_model_holds
    row = bot_model_holds.give_up(session_id)
    if row and row.get("attached"):
        _report_given_up(row)


def _report_given_up(row: dict) -> None:
    """A nested chat whose message will not be answered says so to the chat that started it."""
    from services import chat_family
    if (row.get("payload") or {}).get("report_to"):
        chat_family.turn_ended(row["session_id"], {"_report_to": row["payload"]["report_to"], "status": "stopped", "_said": "",
                                                    "_persons_job": row["payload"].get("persons_job")})


async def drain(bot_id: Optional[str]) -> int:
    """A place came free: start this bot's waiting chat messages, oldest first, typed or not. How many started."""
    from services import bot_model_holds
    waiting = [(row["created_at"], row["session_id"], row["id"]) for row in (bot_model_holds.every() if bot_id else [])
               if row["bot_id"] == bot_id and row.get("attached") and row["reason"] == "busy"]
    for session_id in store.attached_session_ids(bot_id) if bot_id else []:
        found = store.get_session_header(session_id)
        if found and found[0].get("attached_wait"):
            waiting.append((found[0]["attached_wait"]["at"], session_id, ""))
    started = 0
    for _, session_id, hold_id in sorted(waiting):
        try:
            if hold_id:
                row = bot_model_holds.get(hold_id)
                started += bool(row and await bot_model_holds.advance(row))
            else:
                started += await release_wait(session_id) is not None
        except Exception:
            logger.exception("could not start the waiting message of chat %s", session_id)
    return started


async def _ended(session_id: str, bot_id: Optional[str]) -> None:
    await settle(session_id)
    await drain(bot_id)


def turn_ended(session_id: str, bot_id: Optional[str]) -> None:
    """services/chat_live.py, once a turn's claim is free (any chat's, and each of a bot's own conversations)."""
    if chat_bot.enabled():
        _later(_ended(session_id, bot_id))


def _later(work) -> None:
    """Run it once the present step is over. With no loop here, the tick or the next start does it."""
    try:
        task = asyncio.get_running_loop().create_task(work)
    except RuntimeError:
        work.close()
        return
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)


async def startup() -> None:
    """After a restart: changes and messages that waited for a reply the restart ended, in every account."""
    from core import accounts
    for account_id in accounts.all_accounts():
        with accounts.as_account(account_id):
            try:
                waiting = store.attach_waiting_ids() if chat_bot.enabled() else []
            except Exception:
                logger.exception("could not read which chats of an account wait for who answers")
                continue
            for session_id in waiting:
                try:
                    await settle(session_id)
                    await release_wait(session_id)
                except Exception:
                    logger.exception("could not settle who answers in chat %s", session_id)
