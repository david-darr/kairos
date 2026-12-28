"""Jobs that wait because none of a bot's allowed models can be used (2.4.0; services/bot_model_choice.py).

One JSON store per account, so a waiting job survives a restart. A hold is one job: a chat's message (its text is
saved in the chat and nothing was sent), a routine (however many runs are missed, one hold and one run after) or a
board card. The person is told once per hold. The tick (core/task_scheduler.py's Bots lane, every 10 seconds) starts a
job once one of its models can be used again; the person can also try at once, allow one more model, or cancel.

In an ordinary chat a bot answers in (`attached`; services/chat_bot_service.py) a job waits here for two more reasons, when
nobody typed it: the spend limit is reached (`spend`), or the bot is at its limit of chats at once (`busy`); `off` is a bot
that cannot answer now. Whoever answers in the chat now has its job: `bot_id` None is Kairos.

The same file keeps which connections would not start a turn, so a restart does not forget them.
"""
from __future__ import annotations

import asyncio
import copy
import logging
import threading
import time
import uuid
from typing import Optional

logger = logging.getLogger(__name__)

RECHECK_SECONDS = 20
RESET_DELAY = 5
NOT_MODELS = ("spend", "busy", "off")   # reasons of an ordinary chat's job that have nothing to do with a model
_LOCK = threading.RLock()
_checked: dict[str, float] = {}
_starting: set[str] = set()


def _path() -> str:
    from core import accounts
    return accounts.own("bot_model_holds.json")


def _read() -> dict:
    from core.atomic_io import read_json
    data = read_json(_path(), {})
    return {"holds": dict(data.get("holds") or {}), "down": dict(data.get("down") or {})} if isinstance(data, dict) \
        else {"holds": {}, "down": {}}


def _change(fn):
    from core.atomic_io import write_json_atomic
    with _LOCK:
        data = _read()
        before = copy.deepcopy(data)
        result = fn(data)
        if data != before:
            write_json_atomic(_path(), data)
        return result


# -- connections that would not start ----------------------------------------------------------------------

def down_marks() -> dict:
    with _LOCK:
        return _read()["down"]


def mark_down(endpoint_id: str, why: str, until: Optional[float] = None) -> None:
    _change(lambda d: d["down"].update({endpoint_id: {"why": why, "at": time.time(), "until": until}}))


def clear_down(*endpoint_ids: str) -> None:
    def apply(data):
        for ident in endpoint_ids:
            data["down"].pop(ident, None)
    _change(apply)


# -- holds ---------------------------------------------------------------------------------------------------

def every() -> list[dict]:
    with _LOCK:
        return sorted(_read()["holds"].values(), key=lambda h: h["created_at"])


def get(hold_id: str) -> Optional[dict]:
    with _LOCK:
        return _read()["holds"].get(hold_id)


def find(*, session_id: Optional[str] = None, task_id: Optional[str] = None) -> Optional[dict]:
    return next((h for h in every() if (session_id and h.get("session_id") == session_id)
                 or (task_id and h.get("task_id") == task_id)), None)


def patch(hold_id: str, **fields) -> Optional[dict]:
    def apply(data):
        row = data["holds"].get(hold_id)
        if row is not None:
            row.update(fields)
        return copy.deepcopy(row)
    return _change(apply)


def summary(bot: dict, states: dict) -> dict:
    """Why the job waits: `reason` none (nothing connected at all), limit or lost, with the reset time when known."""
    from services import bot_model_choice as choice, bot_model_tiers
    entries = choice.allowed(bot)
    whys = [states.get(choice.key(e)) or {} for e in entries]
    limits = [s for s in whys if s.get("why") == "limit"]
    if not bot_model_tiers.connected():
        reason = "none"
    elif limits:   # the ones at a limit come back by themselves, so that is what the job waits for
        reason = "limit"
    else:
        reason = "lost"
    untils = [s["until"] for s in limits if s.get("until")]
    return {"reason": reason, "until": min(untils) if untils and reason == "limit" else None}


def open_hold(bot: dict, kind: str, states: dict, *, owner: Optional[str] = None, session_id: Optional[str] = None,
              task_id: Optional[str] = None, title: str = "", missed: int = 0, facts: Optional[dict] = None, **job) -> tuple[dict, bool]:
    """(hold, made): the job's one hold, made or brought up to date. `facts`: why it waits, when it is not the models."""
    facts = facts or summary(bot, states)

    def apply(data):
        row = next((h for h in data["holds"].values() if h["kind"] == kind and
                    ((session_id and h.get("session_id") == session_id) or (task_id and h.get("task_id") == task_id))), None)
        if row is not None:
            row.update(facts, state="waiting", missed=int(row.get("missed") or 0) + missed, **job)
            return copy.deepcopy(row), False
        row = {"id": uuid.uuid4().hex[:12], "kind": kind, "bot_id": bot["id"], "owner": owner, "session_id": session_id,
               "task_id": task_id, "title": title[:120], "state": "waiting", "missed": missed, "item_id": None,
               "tried": None, "created_at": time.time(), **facts, **job}
        data["holds"][row["id"]] = row
        return copy.deepcopy(row), True
    return _change(apply)


def drop(hold_id: str) -> Optional[dict]:
    row = _change(lambda d: d["holds"].pop(hold_id, None))
    if row and row.get("item_id"):
        _close_item(row["item_id"])
    return row


def give_up(session_id: str) -> Optional[dict]:
    """Take a conversation's waiting job away without starting it, and tell the open windows. The row, or None."""
    row = find(session_id=session_id)
    if row is None or drop(row["id"]) is None:
        return None
    _announce(None, gone=row)
    return row


def forget_bot(bot_id: str) -> None:
    for row in every():
        if row["bot_id"] == bot_id:
            drop(row["id"])


def hand_over(row: dict, bot_id: Optional[str]) -> dict:
    """Someone else answers in this chat now, a bot or Kairos (None): the waiting job is theirs. What the Inbox said about
    the one before is closed."""
    if row["bot_id"] == bot_id:
        return row
    if row.get("item_id"):
        _close_item(row["item_id"])
    payload = {**(row.get("payload") or {}), "model_key": None}   # a model chosen among the other bot's
    return patch(row["id"], bot_id=bot_id, item_id=None, state="waiting", tried=None, payload=payload) or row


# -- words ------------------------------------------------------------------------------------------------------

def view(row: Optional[dict]) -> Optional[dict]:
    """A hold as the clients draw it: the job, why it waits, and which connections to fix."""
    if not row:
        return None
    from services import bot_model_choice as choice
    from services.agent_service import agent_service
    bot = agent_service.get(row["bot_id"])
    if bot is None:
        return None
    name = bot["name"]
    models = choice.view(bot)["models"] if row["state"] != "going" and row["reason"] not in NOT_MODELS else []
    fix, seen = [], set()
    for model in models:
        if model["ok"] or model["why"] == "limit" or model["endpoint_id"] in seen:
            continue
        seen.add(model["endpoint_id"])
        fix.append({k: model[k] for k in ("endpoint_id", "model", "account", "provider", "kind", "name", "why")})
    first = fix[0] if fix else None
    need = ""
    if first:
        need = {"signed_out": f"{first['account']} needs you to sign in again.",
                "not_running": f"{first['name']} is not running.",
                "removed": "Its connection was removed."}.get(first["why"], f"{first['account']} did not answer.")
    title = f"None of {name}'s models is connected"
    body = f"This job is waiting. {need}".strip()
    if row["state"] == "going":
        title, body = f"Starting with {row.get('with') or 'its model'}", row.get("because") or ""
    elif row["reason"] == "spend":
        from services import bot_spend
        title, body = "This month's bot spend cap is reached", bot_spend.CAP_TEXT
    elif row["reason"] == "busy":
        title, body = f"{name} is busy in other chats", "This job starts by itself when one of them ends."
    elif row["reason"] == "off":
        title, body = f"{name} is {'archived' if bot.get('hidden') else 'off'}", f"This job starts when {name} can answer again."
    elif row["reason"] == "none":
        title = "Connect a model"
        body = (f"{name} needs one to work. Claude, ChatGPT, Gemini, an API key or one on this computer. "
                "The job starts after.")
    elif row["state"] == "failed":
        title, body = "Still not connected", f"{row.get('tried') or 'It'} did not answer. Nothing was run."
    elif row["reason"] == "limit":
        at = choice.clock(row.get("until"))
        title = f"{name}'s models are used up" + (f" until {at}" if at else "")
        body = "This job starts then by itself." if at else "This job starts by itself when one is free."
    if row["kind"] in ("routine", "card") and row["state"] == "waiting":   # a chat's own card needs no name
        missed = int(row.get("missed") or 0)
        why = title + "."
        title = f"{row.get('title') or 'A job'} is waiting"
        body = why + (f" It has missed {missed} run{'s' if missed != 1 else ''} and tells you once." if missed > 1 else
                      " It starts by itself after.")
    return {"id": row["id"], "kind": row["kind"], "bot_id": row["bot_id"], "bot_name": name,
            "session_id": row.get("session_id"), "task_id": row.get("task_id"), "state": row["state"],
            "reason": row["reason"], "until": row.get("until"), "missed": int(row.get("missed") or 0),
            "job": row.get("title") or "", "title": title, "body": body, "fix": fix, "created_at": row["created_at"]}


def _announce(row: Optional[dict], *, gone: Optional[dict] = None) -> None:
    """Tell every open window of the owner. Never fails the job."""
    about = row or gone
    if not about or not about.get("owner"):
        return
    try:
        from services import chat_live
        chat_live.broadcast_owner({"type": "bot_model_hold", "sessionId": about.get("session_id"), "owner": about["owner"],
                                   "taskId": about.get("task_id"), "botId": about["bot_id"], "hold": view(row)})
    except Exception:
        logger.exception("could not announce a waiting job")


def _tell_once(row: dict) -> dict:
    """One Inbox item for a waiting routine or card, however many runs it misses or cards wait with it, and for a chat's
    job nobody typed: nobody may be there to see its card. Not while the bot is only busy: that ends by itself."""
    from services.agent_service import agent_service
    if row.get("item_id") or not row["bot_id"] or _in_trash(row):
        return row
    if row["kind"] == "chat" and (not (row.get("payload") or {}).get("unattended") or row["reason"] == "busy"):
        return row
    if row["kind"] == "card" and any(h["bot_id"] == row["bot_id"] and h["kind"] == "card" and h.get("item_id")
                                     for h in every() if h["id"] != row["id"]):
        return row
    title, body = _item_words(row)
    item = agent_service.add_item(row["bot_id"], "report", title, body)
    item["model_hold"] = row["id"]
    if row["kind"] == "chat":
        item["session_id"] = row["session_id"]   # it opens the chat
    agent_service._save_inbox()
    agent_service.notify(item)
    return patch(row["id"], item_id=item["id"]) or row


def _in_trash(row: dict) -> bool:
    from core import session_manager_store as store
    return row["kind"] == "chat" and not store.session_exists(row["session_id"])


def put_away(item: dict) -> bool:
    """Whether an Inbox item is about a job whose chat is in Recently deleted: there is no chat to open, so nobody is asked."""
    row = get(item["model_hold"]) if item.get("model_hold") else None
    return row is not None and _in_trash(row)


def _item_words(row: dict) -> tuple[str, str]:
    shown = view(row) or {"title": "", "body": ""}
    if row["kind"] != "chat":
        return shown["title"], shown["body"]
    from core.session_manager import session_manager
    name = (session_manager.get_session(row["session_id"]) or {}).get("title") or "A chat"
    return f"\u201c{name}\u201d is waiting", f"{shown['title']}. {shown['body']}"


def inbox_view(hold_id: str) -> Optional[dict]:
    """view() for the Inbox, away from the job's own chat: a chat's job says which chat it is."""
    row = get(hold_id)
    shown = view(row)
    if shown and row["kind"] == "chat" and row["state"] == "waiting":
        shown["title"], shown["body"] = _item_words(row)
    return shown


def _refresh_item(row: dict) -> None:
    """The open item keeps the present count of missed runs; it is not announced again."""
    from services.agent_service import agent_service
    item = agent_service.get_item(row.get("item_id")) if row.get("item_id") else None
    if item is not None and item["status"] == "open" and row["state"] == "waiting":
        title, body = _item_words(row)
        item.update(title=title or item["title"], body=body or item["body"])
        agent_service._save_inbox()


def _close_item(item_id: str) -> None:
    from services.agent_service import agent_service
    item = agent_service.get_item(item_id)
    if item is not None and item["status"] == "open":
        try:
            agent_service.resolve(item_id, "dismissed")
        except (KeyError, ValueError):
            logger.debug("a waiting job's item was already closed", exc_info=True)


def hold(bot: dict, kind: str, states: dict, **job) -> dict:
    """Make the job wait and tell the person once."""
    row, _made = open_hold(bot, kind, states, **job)
    row = _tell_once(row)
    _refresh_item(row)
    _announce(row)
    return row


# -- starting again ------------------------------------------------------------------------------------------------

def _ready(row: dict, fresh: bool = False) -> Optional[dict]:
    """The model the job would start with, or None. Off the event loop."""
    from services import bot_model_choice as choice
    from services.agent_service import agent_service
    bot = agent_service.get(row["bot_id"])
    if bot is None:
        return None
    if not choice.on(bot):   # the owner turned the choice off: the job runs on the bot's one model, as any other
        return choice.default_entry(bot)
    return next(iter(choice.usable(bot, fresh=fresh)), None)


async def release(row: dict, entry: dict) -> bool:
    """Start the waiting job. The hold stays until the job has really started."""
    from services import bot_model_choice as choice
    ident = row["id"]
    if ident in _starting:
        return False
    _starting.add(ident)
    try:
        shown = choice.describe(entry)
        because = {"spend": "The spend cap allows it again.", "busy": "It has room again.", "off": ""}.get(row["reason"]) if row["reason"] in NOT_MODELS else (
            f"{shown['account']} is ready again." if row["reason"] == "limit" else f"{shown['account']} is connected"
                   + ("." if row["reason"] == "none" else " again."))
        going = patch(ident, state="going", because=because, **{"with": shown["name"]})
        if going is None:
            return False
        _announce(going)
        started = await _start(row)
        if not started:   # busy just now: it waits on, and the next tick tries again
            _announce(patch(ident, state="waiting"))
            return False
        gone = drop(ident)
        _announce(None, gone=gone)
        return True
    except Exception:
        logger.exception("could not start waiting job %s", ident)
        _announce(patch(ident, state="waiting"))
        return False
    finally:
        _starting.discard(ident)


def _why_now(row: dict, facts: dict) -> None:
    """The job still waits: keep the card and the Inbox true to the present reason. Nothing new is said when it is the same."""
    if row["state"] == "going" or any(row.get(k) != v for k, v in facts.items()):
        row = patch(row["id"], **facts, **({"state": "waiting"} if row["state"] == "going" else {}))
        if row:
            row = _tell_once(row)
            _refresh_item(row)
            _announce(row)


async def advance(row: dict, *, fresh: bool = False) -> bool:
    """Start an ordinary chat's waiting job if it can start now, with whoever answers there now. True: it started."""
    from services import bot_model_choice as choice, chat_bot_service
    from services.agent_service import agent_service
    if row["id"] in _starting:
        return False
    try:
        who, row = await asyncio.to_thread(chat_bot_service.takes, row)
        if who == "gone":
            chat_bot_service.give_up_hold(row["session_id"])
        elif who == "kairos":
            return await chat_bot_service.hold_to_kairos(row)
        if who != "bot":
            return False
        facts = await asyncio.to_thread(chat_bot_service.not_now, row)
        entry = await asyncio.to_thread(_ready, row, fresh) if facts is None or facts["reason"] != "off" else None
        if entry is None and (facts or {}).get("reason") != "off":   # which connection to fix comes before the limits
            bot = agent_service.get(row["bot_id"])
            facts = summary(bot, await asyncio.to_thread(choice.statuses, choice.allowed(bot)))
        if facts is None:
            return await release(row, entry)
        _why_now(row, facts)
    except Exception:
        logger.exception("could not go on with waiting job %s", row["id"])
    return False


async def _start(row: dict) -> bool:
    if row.get("attached"):   # an ordinary chat a bot answers in (core/chat_bot.py)
        from services import chat_bot_service
        return await chat_bot_service.resume_held(row)
    if row["kind"] == "chat":
        from services import bot_chat_service
        return bot_chat_service.resume_held(row)
    if row["kind"] == "routine":
        from core import bot_routine_runner
        return bot_routine_runner.resume_held(row)
    return True   # a card: with its hold gone, the board starts it on its next pass


async def retry(hold_id: str) -> Optional[dict]:
    """The person's Try again, and what a finished sign-in or the connect guide calls."""
    from services import bot_model_choice as choice
    from services.agent_service import agent_service
    row = get(hold_id)
    if row is None:
        return None
    bot = agent_service.get(row["bot_id"])
    if bot is None:
        if row.get("attached"):
            await advance(row)
        else:
            drop(hold_id)
        return None
    before = await asyncio.to_thread(choice.view, bot)
    # A subscription sign-in is taken at its word again; a key or a local server is asked (services/bot_model_choice.py).
    clear_down(*[m["endpoint_id"] for m in before["models"] if m["why"] != "limit" and m["kind"].endswith("_cli")])
    entry = await asyncio.to_thread(_ready, row, True)
    if entry is None:
        first = next((m for m in before["models"] if m["why"] != "limit"), None)
        states = await asyncio.to_thread(choice.statuses, choice.allowed(bot))
        row = patch(hold_id, **{**summary(bot, states), "state": "failed", "tried": (first or {}).get("account")})
        _announce(row)
        return view(row)
    await (advance(row, fresh=True) if row.get("attached") else release(row, entry))
    left = get(hold_id)
    if left is not None:
        return view(left)
    shown = choice.describe(entry)
    return {**(view({**row, "state": "going", "with": shown["name"], "because":
                     f"{shown['account']} is connected" + ("." if row["reason"] == "none" else " again.")}) or {})}


async def cancel(hold_id: str) -> bool:
    """The person gave the job up. A routine keeps its schedule; a card goes back to them, blocked."""
    row = drop(hold_id)
    if row is None:
        return False
    if row.get("attached"):
        from services import chat_bot_service
        chat_bot_service.held_cancelled(row)
    elif row["kind"] == "chat":
        from services import bot_chat_service
        bot_chat_service.held_cancelled(row)
    elif row["kind"] == "routine":
        from core import bot_routine_runner
        bot_routine_runner.held_cancelled(row)
    elif row["kind"] == "card":
        from services.task_service import task_service
        if (task_service.get_task(row["task_id"]) or {}).get("status") == "ready":
            task_service.set_card_status(row["task_id"], "blocked")
    _announce(None, gone=row)
    return True


def _to_their_owners() -> None:
    """Betas before 2026-12-24 kept everybody's jobs in one file, which the first account takes over: a job of someone else
    goes to its owner's own file."""
    from core import accounts
    for row in every():
        account = accounts.account_for_owner(row.get("owner"))
        if account and account != accounts.effective_account():
            with accounts.as_account(account):
                _change(lambda data, row=row: data["holds"].setdefault(row["id"], row))
            _change(lambda data, row=row: data["holds"].pop(row["id"], None))


async def tick(now: Optional[float] = None) -> int:
    """Start what can start. Cheap when nothing waits. Returns how many started."""
    from services import bot_model_choice as choice
    from services.agent_service import agent_service
    from services.task_service import task_service
    now = time.time() if now is None else now
    if every():
        _to_their_owners()
    rows = every()
    if not rows:
        return 0
    slot = _path()
    if now - _checked.get(slot, 0) < RECHECK_SECONDS and not any(
            r.get("until") and r["until"] + RESET_DELAY <= now and _checked.get(slot, 0) < r["until"] + RESET_DELAY for r in rows):
        return 0
    _checked[slot] = now
    started = 0
    if any(row.get("attached") for row in rows):
        from services import chat_bot_service
        for bot_id in {row["bot_id"] for row in rows if row["reason"] == "busy"}:   # in turn with the messages that wait too
            started += await chat_bot_service.drain(bot_id)
    for row in rows:
        if row.get("attached"):
            row = get(row["id"])
            started += bool(row and await advance(row))
            continue
        bot = agent_service.get(row["bot_id"])
        if bot is None or (row.get("task_id") and task_service.get_task(row["task_id"]) is None):
            drop(row["id"])
            continue
        entry = await asyncio.to_thread(_ready, row)
        if entry is not None:
            started += bool(await release(row, entry))
            continue
        states = await asyncio.to_thread(choice.statuses, choice.allowed(bot))
        _why_now(row, summary(bot, states))
    return started


class ModelsUnavailable(RuntimeError):
    """None of a bot's allowed models can be used, and nothing was sent to any other."""

    def __init__(self, bot: dict, states: dict):
        self.bot, self.states = bot, states
        shown = view({"id": "", "kind": "chat", "bot_id": bot["id"], "state": "waiting", "created_at": 0,
                      **summary(bot, states)}) or {}
        super().__init__(f"{shown.get('title') or 'No model can be used'}.")
