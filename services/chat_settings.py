"""Changing a setting by asking in a chat (host feature `settings_from_chat`; the settings are services/settings_catalog.py).

`find` reads, `change` changes. How a change goes, by the entry's kind:

- everyday: at once, then a receipt card with Undo. A value that can start a bill (settings_catalog.starts_cost: a paid
  voice, phone calls, texts) asks first, like a safety setting. One that starts or stops a bot, silences alerts or
  shares what was private (`own_chat`) is refused in a run nobody is watching.
- safety: one approval card every time (core/permissions.decide with a hold and force_prompt), at every level, Full
  included; only a person's own answer to that card counts. Never from a run nobody is watching. A list edited while its
  card waited is asked about again, as it is now: a yes to the old one never takes the place of the edit.
- a setting that only this computer changes (`here`): a card whose Apply is pressed on this computer
  (/api/chat-settings/here/..., desktop only). That press is the approval, so there is no second card.
- device: the open window changes it on its own device and says what it did (static/js/settingChangeCard.js).
- page: a card that opens the page. A chat never takes a password or a key.

A turn that read outside content asks for every change, whatever its kind. The answers of `find` and `change` themselves are not
outside content while they hold Kairos's own words, in the person's own chat, so one message can change several settings. A text someone typed (an address, a folder, a name, a model) is
left out of a search and read only by that setting's id, and then it marks the turn, for every model.

The owner is the conversation's or the run's own, never an argument. Every change is kept in the account's folder (who asked, from what, to what, when). Undo puts the
old value back only while the setting still holds what was written, so a later change of the person's is never lost.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import threading
import time
import uuid
from typing import Optional

from core import accounts
from core.atomic_io import read_json, write_json_atomic
from core.turn_taint import OwnText
from services import settings_catalog as catalog
from services.settings_catalog import DEVICE, PAGE, SAFETY, Refused, Setting, words_of

logger = logging.getLogger(__name__)

FEATURE = "settings_from_chat"
FIND, CHANGE = "find_settings", "change_setting"
TOOL_NAMES = frozenset({FIND, CHANGE})
KEEP = 300
DEVICE_WAIT = 10 * 60          # a window opened later does not change something asked for long ago
HERE_WAIT = 24 * 60 * 60
WAITING, CHANGING, APPLIED, UNDONE, CANCELLED, FAILED, EXPIRED, OPEN = (
    "waiting", "changing", "applied", "undone", "cancelled", "failed", "expired", "page")
_LOCK = threading.Lock()


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


# -- the record ----------------------------------------------------------------------------------------------------------

def _file() -> str:
    return accounts.path("setting_changes.json")


def _load() -> list[dict]:
    return [r for r in read_json(_file(), []) if isinstance(r, dict)]


def _add(row: dict) -> dict:
    with _LOCK:
        write_json_atomic(_file(), (_load() + [row])[-KEEP:])
    return row


def _update(ident: str, expect: tuple, **changes) -> dict:
    """Move a record on, only from a state it may leave: two presses, or two windows, never both win."""
    with _LOCK:
        rows = _load()
        row = next((r for r in rows if r.get("id") == ident), None)
        if row is None:
            raise KeyError(ident)
        if state_of(row) not in expect:
            raise Refused({APPLIED: "Already changed.", UNDONE: "Already undone.", CANCELLED: "This was cancelled.",
                           EXPIRED: "This is too old now. Ask again.", CHANGING: "Being changed now."}.get(state_of(row), "Nothing to do here."))
        row.update(changes)
        write_json_atomic(_file(), rows)
        return row


def state_of(row: dict) -> str:
    state = row.get("state") or EXPIRED
    limit = DEVICE_WAIT if row.get("kind") == DEVICE else HERE_WAIT
    if state in (WAITING, CHANGING) and time.time() - (row.get("at") or 0) > limit:
        return EXPIRED
    return state


def mine(ident: str, user) -> dict:
    row = next((r for r in _load() if r.get("id") == ident), None)
    if row is None or row.get("owner") != str(user):
        raise KeyError(ident)
    return row


def history() -> list[dict]:
    return _load()


# -- who is asking --------------------------------------------------------------------------------------------------------

def trusted_user(ctx):
    """The account this conversation or run belongs to, checked against the account it is running as."""
    from core import task_scope
    from core.auth import SINGLE_USER, auth_enabled, auth_manager
    from core.session_manager import session_manager
    if ctx.session_id:
        owner = (session_manager.get_session(ctx.session_id) or {}).get("owner_user") or ctx.owner_user
    else:
        owner = task_scope.current_owner(ctx.agent_id) or ctx.owner_user
    if not auth_enabled():
        return SINGLE_USER
    if not owner and not auth_manager.has_any_users():
        return SINGLE_USER
    if not owner:
        raise Refused("Kairos could not tell whose settings these are.")
    if accounts.account_for_owner(owner) != accounts.effective_account():
        raise Refused("Those settings belong to another account.")
    return SINGLE_USER if owner == str(SINGLE_USER) else owner


def tainted(ctx) -> bool:
    """Whether the turn read outside content, a command line's own web search included. A turn with no record of what it
    read counts as one that did."""
    taint = getattr(ctx, "turn_taint", None)
    return taint is None or bool(getattr(taint, "tainted", True)) or bool(getattr(taint, "looked_outside", False))


# What a call with Kip changes without a card after it has read outside content too: light or dark, and the captions (the person's
# decision, 2026-12-28). By the setting's id and the values, never by a kind that another setting could share. Not in a call from a
# chat or with another bot.
IN_A_MARKED_CALL = {"look.mode": ("night", "default"), "call.captions": (True, False)}


def _asks_after_outside(ctx, setting, value) -> bool:
    """Whether what the turn read makes this change ask: any change, but for IN_A_MARKED_CALL in a step of a call with Kip."""
    from core import permissions
    from services import kip_full_access
    if not tainted(ctx):
        return False
    named = any(value is fine or isinstance(fine, str) and value == fine for fine in IN_A_MARKED_CALL.get(setting, ()))
    return not (named and (permissions.SPOKEN_STEP.get() or {}).get("on") and kip_full_access.is_kip(ctx.agent_id))


def watched(ctx) -> bool:
    """Whether the person is there: the turn this call belongs to answers a message that they sent just now, in a chat of
    theirs. Kairos's own run of that chat says it (`person_here`, core/runs.py), so it is the same for every model, whatever
    context or token the call came with. Not known is not there."""
    from core import runs
    return runs.person_sent_it(ctx.session_id, ctx.assignment_run_id) and _own_chat(ctx)


def reads_along(ctx) -> bool:
    """Whether a person reads this reply when it comes: any turn of a chat of theirs, also one that answers a message which
    waited. For how a reply is written, never for what a call may do."""
    from services import chat_service
    return not ctx.assignment_run_id and not chat_service.UNATTENDED_TURN.get() and _own_chat(ctx)


def _own_chat(ctx) -> bool:
    """A chat a person writes in: not a task's, a routine's or a helper's."""
    from core import task_scope
    from core.session_manager import session_manager
    if not ctx.session_id or ctx.task_id or ctx.source_card_id or ctx.helper or (task_scope._current.get() or {}).get("active"):
        return False
    session = session_manager.get_session(ctx.session_id)
    return bool(session) and not session.get("agent_unattended") and (session.get("thread") or {}).get("opened_by") not in ("task", "handoff", "routine", "room")


def tells_people(ctx) -> bool:
    """Whether this chat may be told whom the person blocked, named as backup or signs as: their own watched chat, and not
    one that people outside Kairos write in (a channel's, an open one above all)."""
    from core import session_manager_store
    from core.session_manager import session_manager
    return watched(ctx) and not session_manager_store.turn_mark(session_manager.get_session(ctx.session_id) or {})


async def handler_asks(ctx, args) -> bool:
    """For core/permissions.gate_bot_call: this call shows its own card (or changes nothing), so the gate does not ask first."""
    entry = catalog.get((args or {}).get("setting"))
    if entry is None or entry.kind in (SAFETY, PAGE) or entry.here or _asks_after_outside(ctx, entry.id, args.get("value")) or (entry.own_chat and not watched(ctx)):
        return True
    if not entry.paid:
        return False
    try:
        value = catalog.check(entry, args.get("value"))
    except Refused:
        return True     # change() refuses it for the same reason
    try:
        return catalog.starts_cost(entry, value, await catalog.read(entry, trusted_user(ctx), _bot(entry, args.get("bot"))["id"] if entry.per_bot else ""))
    except Refused:
        return False    # what it holds now is not known, so no card of its own is certain: the gate asks


# -- words ---------------------------------------------------------------------------------------------------------------

def _bot(entry: Setting, name) -> dict:
    """The person's own bot a per-bot setting is about, by id or exact name."""
    from services import front_desk_routing as routing
    wanted = str(name or "").strip()
    found = [b for b in routing.roster() if wanted and wanted in (b["id"], b["name"])]
    if len(found) != 1:
        raise Refused(f"{entry.label} is set for one bot at a time. Give `bot` as one bot's exact name.")
    return {"id": found[0]["id"], "name": found[0]["name"]}


def _on_its_page(entry: Setting) -> bool:
    """A control a newer screen dropped is not offered in a chat either."""
    from core import host_features
    return not (entry.gone_with and host_features.enabled(entry.gone_with))


def _allowed(entry: Setting, user) -> bool:
    from core.auth import auth_manager
    return not entry.admin or bool(auth_manager.is_admin(user))


def _row(entry: Setting) -> dict:
    how = {catalog.EVERYDAY: "changes at once", SAFETY: "asks the person first", DEVICE: "changes at once, in the open window",
           PAGE: "only opens its page"}[entry.kind]
    if entry.here:
        how = "the person presses Apply on the computer Kairos runs on"
    row = {"setting": entry.id, "name": entry.label, "page": entry.page, "how": how}
    if entry.kind != PAGE:
        if entry.type == "choice":
            row["takes"] = list(entry.choices) + ([None] if entry.nullable else [])
        else:
            row["takes"] = {"bool": "true or false", "list": "a list", "time": "HH:MM", "int": "a whole number", "number": "a number"}.get(
                entry.type, "text") + (" or null" if entry.nullable else "")
    if entry.low is not None:
        row["from_to"] = [entry.low, entry.high]
    if entry.type == "list" and entry.choices:
        row["may_hold"] = list(entry.choices)
    if entry.help:
        row["note"] = entry.help
    if entry.per_bot:
        row["for_one_bot"] = True
    if entry.place:
        row["found_on"] = entry.place
    return row


def _plain_words(text) -> list[str]:
    return [w for w in re.findall(r"[a-z0-9]+", str(text or "").lower()) if len(w) > 1]


_ENDINGS = frozenset({"s", "es", "d", "ed", "ing", "er", "ion", "ions", "ly"})
# Words that say nothing about which setting is meant.
_EMPTY = frozenset("an and any app are as at be by can change do for from get have how if in into is it its kairos kaiross let make me my not of off on or our "
                   "please put set setting settings should so switch that the their them this to turn use want what when where which will with you your".split())


def _hit(word: str, name: set, rest: set) -> int:
    """How well one word fits a setting: a word of its name, a word people use for it, or either with another ending (caption,
    captions). Never a part of another word: "mode" is not "model"."""
    def near(have) -> bool:
        return any(min(len(h), len(word)) > 3 and (h.startswith(word) and h[len(word):] in _ENDINGS or word.startswith(h) and word[len(h):] in _ENDINGS) for h in have)
    return 6 if word in name else 4 if word in rest else 3 if near(name) else 2 if near(rest) else 0


def _ranked(offered: list, words: list[str]) -> list:
    """The settings the words may mean, best first. A word that many settings have counts for less than one that few have."""
    words = [w for w in words if w not in _EMPTY] or words
    has = {e.id: (set(_plain_words(e.label)), set(_plain_words(f"{re.sub('[_.]', ' ', e.id)} {e.words} {e.page} {e.help}"))) for e in offered}
    hits = {e.id: [_hit(w, *has[e.id]) for w in words] for e in offered}
    spread = [sum(1 for row in hits.values() if row[n]) or 1 for n in range(len(words))]
    score = {ident: sum(hit / many ** 0.5 for hit, many in zip(row, spread)) for ident, row in hits.items()}
    best = max(score.values(), default=0)
    return sorted((e for e in offered if score[e.id] and score[e.id] >= best / 5), key=lambda e: -score[e.id])[:12]


def _typed(ctx, entry: Setting) -> None:
    if ctx.turn_taint:
        ctx.turn_taint.mark(f"the text in {entry.label}")


async def find(ctx, query: str = "", bot: str = "") -> dict:
    """The settings a request may mean, with what each holds now. No query: every page and the names on it. A value someone
    typed is told only when its setting is asked for by id, and marks the turn (settings_catalog.own_words)."""
    return (await _find(ctx, query, bot))[0]


async def find_text(ctx, query: str = "", bot: str = "") -> str:
    """`find` as the tool answers it: OwnText when it holds only Kairos's own words, in a chat where the person alone writes."""
    found, own = await _find(ctx, query, bot)
    text = json.dumps(found, ensure_ascii=False, default=str)
    return OwnText(text) if own and tells_people(ctx) else text


async def _find(ctx, query: str, bot: str) -> tuple[dict, bool]:
    """(what is found, whether all of it is Kairos's own words)"""
    user = trusted_user(ctx)
    offered = [e for e in catalog.catalog().values() if _on_its_page(e) and _allowed(e, user)]
    words = [w for w in re.findall(r"[a-z0-9]+", str(query or "").lower()) if len(w) > 1]
    if not words:
        pages: dict = {}
        for entry in offered:
            pages.setdefault(entry.page, []).append(entry.id)
        return {"pages": pages}, True
    exact = catalog.get(str(query).strip())
    ranked = [exact] if exact in offered else _ranked(offered, words)
    rows, own = [], True
    for entry in ranked:
        row = _row(entry)
        try:
            if entry.kind == DEVICE:
                row["now"] = "kept on each device"
            elif entry.per_bot and not bot:
                row["now"] = "give a bot's name to read it"
            elif entry.people and not tells_people(ctx):
                row["now"] = "not shown in a run nobody is watching" if not watched(ctx) else "not shown in a chat with outside content or people"
            elif entry.kind != PAGE:
                value = await catalog.read(entry, user, _bot(entry, bot)["id"] if entry.per_bot else "")
                if catalog.own_words(entry, value):
                    row["now"] = value
                elif entry is exact:
                    row["now"], own = value, False
                    _typed(ctx, entry)
                else:
                    why = "Read it before changing it: a change replaces the whole list." if entry.type == "list" else "Not needed to change it."
                    row["now"] = f"typed by a person: to read it, look for {entry.id} alone. {why}"
        except Refused as problem:
            row["now"], row["unavailable"] = None, str(problem)
            if isinstance(problem, catalog.PageRefused):
                if entry is exact:
                    own = False
                    _typed(ctx, entry)
                else:
                    row["unavailable"] = f"It cannot be read now. Look for {entry.id} alone to see why."
        rows.append(row)
    return ({"settings": rows} if rows else {"settings": [], "note": "No setting has that name. Leave the query out to list every page."}), own


# -- changing -----------------------------------------------------------------------------------------------------------

def _step(entry: Setting, value, before, target: dict) -> dict:
    """The change a card asks about, as a yes given later is held to it. A whole list takes the place of the one it was made from,
    so that one is part of the question."""
    return {"setting": entry.id, "value": value, **({"bot": target["id"]} if target else {}), **({"was": before} if entry.type == "list" else {})}


async def _late_yes(ctx, entry: Setting, value, bot, user) -> Optional[dict]:
    """The card for this very change ran out in this chat and its person said yes in the Inbox: the step they said yes to. Nobody
    watches the turn that carries it out, and that yes stands for asking here; the gate still takes it (services/chat_card_inbox.py)."""
    if ctx.agent_id or ctx.helper or ctx.task_id or not ctx.session_id or entry.here or entry.kind == PAGE:
        return None
    from services import chat_card_inbox
    try:
        target = _bot(entry, bot) if entry.per_bot else {}
        value = await catalog.in_full(entry, user, catalog.check(entry, value), target.get("id", ""))
        before = await catalog.read(entry, user, target.get("id", "")) if entry.kind != DEVICE else None
    except Refused:
        return None
    step = _step(entry, value, before, target)
    return step if chat_card_inbox.approved(ctx.session_id, CHANGE, step) else None


async def _ask(ctx, entry: Setting, value, before, target: dict, asked: Optional[dict] = None, *, moved: bool = False):
    """The person's answer to one card for this exact change (the gate's Decision), or Refused. asked: the call as the model made it. moved: the
    list was edited while the last card waited."""
    from core import full_autonomy, permissions
    from services import parked_steps
    safety = entry.kind == SAFETY
    bot = target.get("name") or ""
    said = catalog.in_words(entry, bot, before, value)
    costs = entry.kind != DEVICE and catalog.starts_cost(entry, value, before)
    why = " ".join(part for part in ("This list has changed since this was asked." if moved else "", said["why"], entry.paid_note if costs else entry.help) if part)
    arguments = _step(entry, value, before, target)
    hold = "Changing a safety setting always asks." if safety else "This can cost money." if costs else "This turn read outside content."
    if not safety and not costs and not moved and asked and full_autonomy.on_for(ctx.agent_id, ctx.session_id) \
            and parked_steps.approved(ctx.agent_id, CHANGE, asked):
        # The person said yes to this very change in the Inbox (their own rule asked first). The turn that carries it out
        # counts as one that read outside content only because of that, so it is no second question.
        arguments, hold = asked, ""
    decision = await permissions.decide(
        surface=ctx.permission_surface, tool=CHANGE, target=catalog.name_of(entry, bot), arguments=arguments,
        title=said["ask"], description=why,
        choices=[{"id": "once", "label": "Allow once", "behavior": "allow", "scope": "once"},
                 {"id": "reject", "label": "Deny", "behavior": "deny", "scope": "once"}],
        is_admin=ctx.is_admin, force_prompt=True, agent_id=ctx.agent_id,
        bot_context={"invocation_id": ctx.invocation_id, "tainted": tainted(ctx),
                     "hold": hold})
    if decision.behavior != "allow":
        raise NotApproved(decision.reason or "It was not approved.")
    if not (decision.request_id or decision.kept):
        raise NotApproved("This needs the person's approval each time, and none was given.")   # a level or saved rule is not one
    return decision


def _card(ctx, row: dict, text: str) -> None:
    if not ctx.session_id:
        return
    from core.session_manager import session_manager
    try:
        session_manager.append_message(ctx.session_id, "assistant", text, extra={
            "type": "setting_change", "id": uuid.uuid4().hex[:12], "setting_change": {"change_id": row["id"]}})
    except Exception:
        logger.exception("the setting's card could not be added to %s", ctx.session_id)


async def _in_the_window(ctx, row: dict) -> dict:
    """A window that holds this chat's call, or shows the chat, makes the change at once (static/js/appReach.js), so the answer can
    say whether it is made. Nobody took it in time: the record as it is, and the card in the chat does it when it is drawn."""
    from services import app_reach, chat_live
    if not app_reach.enabled() or not ctx.session_id or not chat_live._subscribers:
        return row
    chat_live.broadcast_owner({"type": "device_setting", "sessionId": ctx.session_id, "kip": bool(ctx.agent_id), "changeId": row["id"]})
    until = time.monotonic() + app_reach.WINDOW_SECONDS
    while time.monotonic() < until:
        await asyncio.sleep(0.05)
        now = mine(row["id"], row["owner"])
        if state_of(now) not in (WAITING, CHANGING):
            return now
    return mine(row["id"], row["owner"])


class NotApproved(Refused):
    """The person's no, which can carry what they wrote with it."""


async def change_text(ctx, setting: str, value, bot: str = "", asked: Optional[dict] = None) -> tuple[str, bool]:
    """`change` as the tool answers it, and whether that is Kairos's own words only, in a chat where the person alone writes:
    the values before and after are (settings_catalog.own_words), and a bot is named only as the call itself named it. A page's
    own refusal and the person's no to a card are not."""
    told: list = []
    try:
        text = await change(ctx, setting, value, bot, asked, told=told)
    except Refused as problem:
        return f"Not changed: {problem}", not isinstance(problem, (catalog.PageRefused, NotApproved)) and tells_people(ctx)
    entry = catalog.get(setting)
    return text, all(catalog.own_words(entry, one) for one in told) and tells_people(ctx)


async def change(ctx, setting: str, value, bot: str = "", asked: Optional[dict] = None, *, told: Optional[list] = None) -> str:
    """`told`: what the answer holds besides Kairos's words is added here, each value and a bot's name the call did not write."""
    told = [] if told is None else told
    entry = catalog.get(setting)
    if entry is None or not _on_its_page(entry):
        raise Refused("There is no setting with that id. Use find_settings first.")
    user = trusted_user(ctx)
    if not _allowed(entry, user):
        raise Refused(f"Only an admin changes {entry.label}.")
    present, tell = watched(ctx), not entry.people or tells_people(ctx)
    late = None if present else await _late_yes(ctx, entry, value, bot, user)
    present = present or late is not None

    def spent() -> None:
        if late is not None:
            from services import chat_card_inbox
            chat_card_inbox.use_up(ctx.session_id, CHANGE, late)
    if not present and (entry.kind in (SAFETY, DEVICE, PAGE) or entry.here or entry.own_chat):
        raise Refused(f"{entry.label} is only changed in the Kairos window, or by a message the person types now in their own chat there.")
    row = {"id": uuid.uuid4().hex[:16], "owner": str(user), "session_id": ctx.session_id, "agent_id": ctx.agent_id,
           "setting": entry.id, "kind": entry.kind, "here": entry.here, "at": time.time()}
    if entry.kind == PAGE:
        _card(ctx, _add({**row, "state": OPEN}), f"{entry.label} is changed on its page.")
        return f"{entry.label} is not changed from a chat. {entry.help} A card in this chat opens the page."
    value = catalog.check(entry, value)
    target = _bot(entry, bot) if entry.per_bot else {}
    short = value
    value = await catalog.in_full(entry, user, short, target.get("id", ""))
    row.update(after=value, bot=target)
    told.append(value)
    if target and target["name"] != str(bot).strip():
        told.append({"bot": target["name"]})
    if entry.kind == DEVICE:
        if _asks_after_outside(ctx, entry.id, value):
            await _ask(ctx, entry, value, None, target, asked)
        spent()
        waiting = _add({**row, "at": time.time(), "state": WAITING})
        _card(ctx, waiting, f"{entry.label}: {words_of(entry, value)}.")
        done = await _in_the_window(ctx, waiting)
        if done.get("state") == APPLIED:
            asked_as = f" ({value}. {entry.help})" if entry.type == "choice" and entry.help else ""    # what the person may call it
            return f"Changed {entry.label} to {words_of(entry, value)}{asked_as} in the open window. The card in this chat has Undo."
        if done.get("state") == FAILED:
            raise Refused(f"the window did not take {entry.label}.")
        return (f"The open Kairos window changes {entry.label} to {words_of(entry, value)} on its own device when its card appears in this chat, "
                "and the card has Undo. It is not confirmed yet, so do not say it is done.")
    before = await catalog.read(entry, user, target.get("id", ""))
    same = f"{entry.label} is already {words_of(entry, value)}. Nothing changed." if tell else f"{entry.label} is already so. Nothing changed."
    if before == value:
        spent()
        return same
    told.append(before)
    row["before"] = before
    if entry.here:
        _card(ctx, _add({**row, "state": WAITING}), f"Proposed: {entry.label}, from {words_of(entry, before)} to {words_of(entry, value)}." if tell
              else f"Proposed: a new value for {entry.label}.")
        return (f"NOTHING has changed yet. {entry.label} is changed on the computer Kairos runs on: the person presses Apply on the card "
                "in this chat there, and Undo is there afterwards.")
    costs = catalog.starts_cost(entry, value, before)
    if costs and not present:
        raise Refused(f"{entry.label} is only changed to one that can cost money in the Kairos window, or by a message the person types now in their own chat there.")
    answered = None
    if entry.kind == SAFETY or costs or tainted(ctx):
        moved = False
        while True:
            answered = await _ask(ctx, entry, value, before, target, asked, moved=moved)
            shown, before = before, await catalog.read(entry, user, target.get("id", ""))   # it may have changed while the card waited
            told.append(before)
            if entry.type != "list" or before == shown:
                break
            # A whole list would take the place of what the person just edited: worked out again on it, and asked again.
            value = await catalog.in_full(entry, user, short, target.get("id", ""))
            told.append(value)
            if before == value:
                return f"{entry.label} is already {words_of(entry, value)}. Nothing changed." if tell else same
            moved = True
        row.update(before=before, after=value)
    try:
        await catalog.write(entry, user, value, bot=target.get("id", ""))
    except Refused:
        if answered is not None:
            from core import permissions
            permissions.hand_back(answered)     # its page refused it: a yes from the Inbox is not used up by that
        raise
    spent()
    row["after"] = after = await catalog.read(entry, user, target.get("id", ""))   # what the page would show now
    told.append(after)
    did = catalog.in_words(entry, target.get("name") or "", before, after)["did"]
    said = f"Changed {catalog.name_of(entry, target.get('name') or '')}: {did}." if did else f"Changed {entry.label} from {words_of(entry, before)} to {words_of(entry, after)}."
    if not tell:   # the card draws what changed for the person; the words here are read by whoever writes in this chat
        said, did = f"Changed {entry.label}.", ""
    _card(ctx, _add({**row, "at": time.time(), "state": APPLIED}), said)
    now = f" It holds now: {words_of(entry, after)}." if did else ""
    return said + now + (" The card in this chat has Undo." if ctx.session_id else "")


# -- the person's presses on the card -----------------------------------------------------------------------------------

def view(row: dict) -> dict:
    entry = catalog.get(row.get("setting"))
    state = state_of(row)
    device = row.get("kind") == DEVICE
    bot = (row.get("bot") or {}).get("name") or ""
    did = catalog.in_words(entry, bot, row["before"], row.get("after"))["did"] if entry and not device and "before" in row and state in (APPLIED, UNDONE) else ""
    asks = ""
    if entry and entry.asks and row.get("here") and state == WAITING and "before" in row:    # the card itself is the question
        said = catalog.in_words(entry, bot, row["before"], row.get("after"))
        asks = f"{said['ask']} {said['why']}".strip()
    return {"id": row["id"], "title": catalog.name_of(entry, bot) if entry else "", "did": did, "setting": row.get("setting"), "label": entry.label if entry else row.get("setting"), "page": entry.page if entry else "",
            "note": asks or (entry.paid_note if catalog.starts_cost(entry, row.get("after"), row.get("before")) else entry.help) if entry and state in (WAITING, OPEN) else "", "bot": bot, "kind": row.get("kind"),
            "here": bool(row.get("here")), "state": state, "device": row.get("device") or "",
            "before": words_of(entry, row.get("before")) if entry and "before" in row else "", "after": words_of(entry, row.get("after")) if entry else "",
            "problem": row.get("problem") or "", **({"value": row.get("after"), "old_value": row.get("before")} if device else {})}


def _entry_for(row: dict, user) -> Setting:
    entry = catalog.get(row.get("setting"))
    if entry is None or not _allowed(entry, user):
        raise Refused("That setting cannot be changed here.")
    return entry


async def apply(ident: str, user, request) -> dict:
    """Apply a card for a setting only this computer changes. The press came in on a desktop-only address."""
    row = mine(ident, user)
    entry = _entry_for(row, user)
    if not entry.here:
        raise Refused("Nothing to do here.")
    bot = (row.get("bot") or {}).get("id", "")
    before = await catalog.read(entry, user, bot)
    if entry.type == "list" and before != row.get("before"):       # a whole list would take the place of what was edited since
        raise Refused("This list has changed since this was asked. Ask again.")
    row = _update(ident, (WAITING,), state=CHANGING)
    try:
        await catalog.write(entry, user, row["after"], bot=bot, request=request)
        after = await catalog.read(entry, user, bot)
    except Exception:
        _update(ident, (CHANGING,), state=WAITING)
        raise
    return view(_update(ident, (CHANGING,), state=APPLIED, before=before, after=after, applied_at=time.time()))


def cancel(ident: str, user) -> dict:
    mine(ident, user)
    return view(_update(ident, (WAITING,), state=CANCELLED))


async def undo(ident: str, user, request=None, *, here: bool = False) -> dict:
    row = mine(ident, user)
    entry = _entry_for(row, user)
    if entry.kind == DEVICE:
        raise Refused("Undo this in the window that changed it.")
    if entry.here and not here:
        raise Refused("Change this in Kairos on your computer.")
    if state_of(row) != APPLIED:
        _update(ident, (APPLIED,))
    if row.get("before") in entry.page_only:
        raise Refused(f"{entry.label} is set to {words_of(entry, row['before'])} by the person, on {entry.place or 'its page'}.")
    bot = (row.get("bot") or {}).get("id", "")
    if await catalog.read(entry, user, bot) != row.get("after"):
        raise Refused(f"{entry.label} was changed again since, so it was left as it is.")
    _update(ident, (APPLIED,), state=CHANGING, at=time.time())
    try:
        await catalog.write(entry, user, row.get("before"), bot=bot, request=request)
    except Exception:
        _update(ident, (CHANGING,), state=APPLIED)
        raise
    return view(_update(ident, (CHANGING,), state=UNDONE, undone_at=time.time()))


def claim(ident: str, user, device: str) -> dict:
    """One window takes a device change; every other one is told it is taken."""
    if mine(ident, user).get("kind") != DEVICE:
        raise Refused("Nothing to do here.")
    return view(_update(ident, (WAITING,), state=CHANGING, device=device))


def device_said(ident: str, user, device: str, state: str, before=None, problem: str = "") -> dict:
    """What the window that took it did: applied, failed or undone."""
    row = mine(ident, user)
    if row.get("kind") != DEVICE or row.get("device") != device:
        raise Refused("Another window has this one.")
    if state == UNDONE:
        return view(_update(ident, (APPLIED,), state=UNDONE, undone_at=time.time()))
    if state not in (APPLIED, FAILED):
        raise Refused("Nothing to do here.")
    return view(_update(ident, (CHANGING,), state=state, applied_at=time.time(), problem=str(problem or "")[:200],
                        **({"before": before} if state == APPLIED else {})))
