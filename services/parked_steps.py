"""A bot's step that still needs the person at Full, parked while the rest of its work carries on (host feature
`full_autonomy`; the table of such steps is core/full_autonomy.py).

The gate (core/permissions.py) never waits for these: it keeps the exact step (the tool and a hash of its arguments) as
one approval row in the owner's Inbox, tells them once, and answers the bot at once: it did not run, carry on with
everything else. Approving starts the bot's next turn, which does that step, and the gate lets exactly that step through
once, for that bot (`consume`). No answer: it stays parked and nothing asks again. A chat's expired card
(services/chat_card_inbox.py) and a plain task's parked run (services/task_park.py) are the same idea for work that is
not a bot's.
"""
from __future__ import annotations

import json
import logging
import re
import threading
import time
import unicodedata
import uuid
from typing import Optional

from core.accounts import same_person
from core.atomic_io import read_json, write_json_atomic
from services.task_park import TOO_LITTLE, _unused, action_hash, covers, fresh, moved, stands, unmark

logger = logging.getLogger(__name__)

KEEP_ANSWERED = 300
ALERT_GAP_SECONDS = 15 * 60     # several steps parked by one run are one message, not several
_LOCK = threading.Lock()


def _file() -> str:
    from core import accounts
    return accounts.path("parked_steps.json")


def _load() -> list[dict]:
    return [row for row in read_json(_file(), []) if isinstance(row, dict)]


def _save(rows: list[dict]) -> None:
    """Every waiting step is kept; only old answered ones go."""
    answered = [row["id"] for row in rows if row.get("status") != "waiting"]
    old = set(answered[:-KEEP_ANSWERED]) if len(answered) > KEEP_ANSWERED else set()
    for row in rows:
        if row.get("status") != "waiting":      # only a question still open needs its long values whole
            row.pop("whole", None)
    write_json_atomic(_file(), [row for row in rows if row["id"] not in old])


def _find(rows: list[dict], owner: str, bot_id: str, digest: str, status: str) -> Optional[dict]:
    return next((row for row in rows if row.get("bot_id") == bot_id and row.get("hash") == digest
                 and row.get("status") == status and not row.get("used_at") and same_person(row.get("owner"), owner)), None)


def park(*, owner: str, bot_id: str, thread_id: Optional[str], tool: str, arguments, title: str, description: str,
         row_id: str, work: str = "", card: str = "", hold: str = "", about: str = "", only_no: bool = False) -> tuple[dict, bool]:
    """Keep the step for its owner: (the row, whether it is new). The same step already waiting is that row, unless a
    check has found something since (`hold`, one warning a line): then this question takes the place of the old one and of
    a yes that was given without it. `only_no`: a yes cannot be given (task_park.stands). `card` names the caller's own card for it; then the Inbox and the alert leave it to
    that card."""
    digest = action_hash(tool, arguments)
    now = time.time()
    from core import item_names, job_origin
    named = item_names.lines(tool, arguments, owner)    # a delete by id: the item's own title in place of the id
    with _LOCK:
        rows = _load()
        found = _find(rows, owner, bot_id, digest, "waiting")
        if found and stands(found, hold, about, only_no):
            if moved(found, hold):
                _save(rows)
            return found, False
        replaced = [row for row in rows if row.get("bot_id") == bot_id and row.get("hash") == digest
                    and _unused(row) and same_person(row.get("owner"), owner)]
        for row in replaced:
            row["status"] = "void"
        quiet = any(row.get("bot_id") == bot_id and same_person(row.get("owner"), owner)
                    and now - float(row.get("created_at") or 0) < ALERT_GAP_SECONDS for row in rows)
        row = {"id": uuid.uuid4().hex[:16], "owner": owner, "bot_id": bot_id, "thread_id": thread_id,
               "tool": str(tool or "")[:200], "hash": digest, "arguments": _kept(arguments),
               "shown": named or shown_lines(str(tool or ""), arguments, str(title or "")[:300]),
               "title": str(title or tool)[:300], "description": str(description or "")[:2000 + len(hold)], "row": row_id, "hold": str(hold or ""),
               "work": str(work or "")[:200], "created_at": now, "status": "waiting",
               **({"card": card} if card else {}), **({"about": about} if about else {}), **({"only_no": True} if only_no else {}), **job_origin.kept_from(thread_id)}
        row["whole"] = _whole(tool, arguments, str(title or ""), str(description or ""), row["shown"])
        rows.append(row)
        _save(rows)
    for old in replaced:
        _show(old, "settled")
    _show(row, "opened")
    if not quiet and not card:
        from services import field_alerts
        from services.agent_service import agent_service
        name = (agent_service.get(bot_id) or {}).get("name") or "A bot"
        field_alerts.tell_owner_soon(f"parked-step:{row['id']}", f"{name} "
                                     + (f"could not do one step: {row['title'][:160]}. There is not enough left in the app for it; " if only_no else
                                        f"needs your OK for one step: {row['title'][:160]}. It is in your Inbox; ") + "the rest of the work goes on.")
    return row, True


MAX_KEPT = 200_000      # characters: a yes needs the very same step again, so what is kept is the whole of it


def _kept(arguments) -> str:
    try:
        return json.dumps(arguments if isinstance(arguments, dict) else {}, ensure_ascii=False, default=str)[:MAX_KEPT]
    except (TypeError, ValueError):
        return "{}"


def too_long(arguments) -> bool:
    """A step that could not be kept whole could be approved for ever without running."""
    return len(_kept(arguments)) >= MAX_KEPT


def parked_reason(tool: str, why: str, new: bool, only_no: bool = False) -> str:
    """What the bot is told: the step did not run, the rest goes on."""
    again = ("Mention it once, in one line, in your reply." if new else
             "It was already waiting and the person has been told, so do not bring it up again.")
    if only_no:
        return (f"{tool} did not run. {why} Nobody can approve it until there is enough. Carry on with everything else now and do not try "
                f"another way to do it. {again}")
    return (f"Parked: {tool} did not run. {why} It waits in the person's Inbox. Carry on with everything else now; do not "
            f"wait, do not ask about it and do not try another way to do it. {again} If they approve it, you are "
            "started again to do that exact step.")


def waiting_for(owner: str) -> list[dict]:
    from services.agent_service import agent_service
    return [row for row in _load() if row.get("status") == "waiting" and same_person(row.get("owner"), owner)
            and not row.get("card") and agent_service.get(row.get("bot_id"))]


# What a step acts on, by the name of the argument that says it: the label its line gets on the card.
_ACTS_ON = {name: label for label, names in {
    "Command": "command cmd script code", "To": "to recipient recipients attendees emails email phone who chat handle channel",
    "Copy to": "cc", "Hidden copy to": "bcc", "File": "path file_path file files filename notebook_path source",
    "Folder": "folder cwd directory", "Where to": "destination dest target", "Address": "url uri link domain host",
}.items() for name in names.split()}
_SAID_ANOTHER_WAY = {"change_setting"}      # the title already says it in the words of the Settings page
MAX_LINES, MAX_SHOWN, MAX_FULL = 6, 240, 20_000


def _plain(value, whole: bool = False) -> str:
    """The value with secrets hidden and nothing invisible or reversing: on one line, or `whole` with its own lines."""
    from services import bot_cards
    text = value if isinstance(value, str) else ", ".join(map(str, value)) if isinstance(value, (list, tuple)) \
        and all(isinstance(v, (str, int, float)) for v in value) else json.dumps(value, ensure_ascii=False, default=str)
    text = text.replace("\r\n", "\n").replace("\t", "    ")
    text = "".join(c if whole and c == "\n" or unicodedata.category(c) not in ("Cc", "Cf", "Co", "Cn", "Zl", "Zp") else " "
                   for c in (text if whole else text.replace("\n", " ↵ ")))
    text = bot_cards.redact(text, max(100_000, len(text) * 2))
    return text if whole else " ".join(text.split())


def _full(value) -> str:
    """All of a value too long for its line, for Show all (code keeps its lines)."""
    text = _plain(value, whole=True)
    return text if len(text) <= MAX_FULL else \
        f"{text[:MAX_FULL]}\n\n[These are the first {MAX_FULL:,} of {len(text):,} characters. The rest is not shown.]"


def _clean(value) -> str:
    """One line a person can trust, and a long one keeps its end."""
    text = _plain(value)
    if len(text) <= MAX_SHOWN:
        return text
    return f"{text[:MAX_SHOWN - 90]} … {text[-80:]} ({len(text):,} characters)"


def shown_lines(tool: str, arguments, said: str = "") -> list[dict]:
    """[{label, value}]: the command, the recipient, the path or the address this exact step uses, so the person knows what
    they allow. Without one of those, its first arguments. What the card already says (`said`) is not said twice."""
    known, other = _arguments(tool, arguments)
    return [{"label": line["label"], "value": line["value"]} for line in known or other
            if line["value"] == "[hidden]" or not _within(line["value"], said)][:MAX_LINES]


def _within(value: str, said: str) -> bool:
    return bool(re.search(rf"(?<!\w){re.escape(value)}(?!\w)", said))


def _arguments(tool: str, arguments) -> tuple[list[dict], list[dict]]:
    """What the call was given, as (what it acts on, the rest): [{label, value for its line, raw}]."""
    from services import bot_cards
    known, other = [], []
    if tool in _SAID_ANOTHER_WAY or not isinstance(arguments, dict):
        return known, other

    def walk(args: dict, depth: int) -> None:
        for key, value in args.items():
            name = str(key).lower()
            if value in (None, "", [], {}):
                continue
            if isinstance(value, dict) and depth < 3 and name not in _ACTS_ON:
                walk(value, depth + 1)      # a connector's call carries its own arguments inside
                continue
            hidden = bool(bot_cards._SECRET_KEY.search(name))
            line = {"label": _ACTS_ON.get(name) or _clean(str(key).replace("_", " ")).capitalize()[:60],
                    "value": "[hidden]" if hidden else _clean(value), "raw": None if hidden else value}
            (known if name in _ACTS_ON else other).append(line)
    walk(arguments, 0)
    return known, other


def _lines(row: dict) -> list[dict]:
    if isinstance(row.get("shown"), list):
        return row["shown"]
    try:                                    # a step kept before its lines were
        return shown_lines(row.get("tool") or "", json.loads(row.get("arguments") or "{}"))
    except ValueError:
        return []


def _whole(tool: str, arguments, title: str, description: str, shown: list[dict]) -> list[dict]:
    """What the question shortens or leaves out, in full: [{label, value}], for Show all. The person approves the whole
    step, so nothing of it is out of their reach."""
    from services import bot_cards
    entries = [{"label": "The whole text", "value": _full(description)}] if len(description) > bot_cards.MAX_SUMMARY else []
    from core import item_names
    if item_names.named(tool, shown):
        return entries      # the title stands in the id's place
    lines, said = {(line["label"], line["value"]) for line in shown}, f"{_plain(title)}\n{_plain(description)}"
    for group in _arguments(tool, arguments):
        for line in group:
            text = "" if line["raw"] is None else _plain(line["raw"])
            if text and text not in said and (len(text) > MAX_SHOWN or (line["label"], line["value"]) not in lines):
                entries.append({"label": line["label"], "value": _full(line["raw"])})
    return entries


def whole(row: dict) -> list[dict]:
    return row.get("whole") or [] if row.get("status") == "waiting" else []


def in_words(row: dict) -> str:
    """The same lines for the Inbox: "Command: rm -rf build"."""
    return "\n".join(f"{line['label']}: {line['value']}" for line in _lines(row))


CARD = "step-"          # a parked step's id among the conversation's cards (routes/bot_card_routes.py)
SETTLED_CARDS = 5


def cards_on() -> bool:
    from core import host_features
    return host_features.enabled("parked_step_cards")


def as_card(row: dict) -> dict:
    """The step as one of the conversation's approval cards (the shape of services/bot_cards.CardStore.public). Of its
    arguments the card shows what the Inbox row does: the cleaned command, recipient, path or address (`shown_lines`)."""
    from services import bot_cards
    status = {"waiting": "pending", "approved": "allowed", "denied": "denied"}.get(row.get("status"), "unavailable")
    details = bot_cards.redact_details({"summary": row.get("description") or "", "lines": _lines(row)})
    # Every warning the yes will cover is on the card, however many there are.
    details["summary"] = bot_cards.redact(row.get("description") or "", bot_cards.MAX_SUMMARY + len(row.get("hold") or ""))
    if whole(row):
        details["whole"] = whole(row)
    return {"id": CARD + row["id"], "bot_id": row["bot_id"], "thread_id": row.get("thread_id"), "kind": "approval",
            "parked": True, **({"only_no": True} if row.get("only_no") else {}), "status": status, "waiting": status == "pending", "title": bot_cards.redact(row["title"], 300),
            "details": details, "choices": [],
            "created_at": row["created_at"], "settled_at": row.get("answered_at"), "expires_at": None,
            "outcome": {"scope": "once"} if status == "allowed" else {}}


def cards_for(owner: str, thread_id: Optional[str] = None, bot_id: Optional[str] = None) -> list[dict]:
    """The conversation's parked steps, oldest first: every waiting one and the last few answered. A step whose own
    card is elsewhere (`card`) is left to it."""
    if not cards_on():
        return []
    rows = [row for row in _load() if same_person(row.get("owner"), owner) and not row.get("card")
            and (thread_id is None or row.get("thread_id") == thread_id) and (bot_id is None or row.get("bot_id") == bot_id)]
    waiting = [row for row in rows if row.get("status") == "waiting"]
    settled = [row for row in rows if row.get("status") in ("approved", "denied")][-SETTLED_CARDS:]
    return [as_card(row) for row in sorted(waiting + settled, key=lambda row: float(row.get("created_at") or 0))]


def answer_card(card_id: str, allow: bool, user: str) -> dict:
    """The person's answer on the card: the same answer as in the Inbox (`answer`), so it settles once."""
    if not cards_on():
        raise KeyError("parked step")
    return as_card(answer(card_id.removeprefix(CARD), allow, user))


def _show(row: dict, event: str) -> None:
    """An open conversation hears of it at once, through the cards' own live feed."""
    if not cards_on() or row.get("card"):
        return
    try:
        from services import bot_cards
        bot_cards.store()._emit(event, as_card(row))
    except Exception:
        logger.exception("a parked step's card could not be announced")


def refused(owner: str, bot_id: str, tool: str, arguments, only_no: bool = False) -> bool:
    """The person said no to this exact step. A no where a yes could not be given (`only_no`) stands only as long as that."""
    rows = [row for row in _load() if only_no or not row.get("only_no")]
    return _find(rows, owner, bot_id, action_hash(tool, arguments), "denied") is not None


def _approved(rows: list[dict], owner: str, bot_id: str, tool: str, arguments) -> Optional[dict]:
    row = _find(rows, owner, bot_id, action_hash(tool, arguments), "approved")
    return row if row and fresh(row) else None


def approved(bot_id: str, tool: str, arguments) -> bool:
    """A person said yes to this exact step of this bot and it has not run yet. Nothing is used up or allowed here: the
    gate still checks whose step it is, and takes the yes."""
    rows = _load()
    return any(_approved(rows, owner, bot_id, tool, arguments) for owner in {row.get("owner") for row in rows})


def use_up(bot_id: str, tool: str, arguments) -> None:
    """The step ran without the gate needing its yes (a rule was taken away since): that yes is spent all the same."""
    with _LOCK:
        rows = _load()
        for owner in {row.get("owner") for row in rows}:
            row = _approved(rows, owner, bot_id, tool, arguments)
            if row:
                row["used_at"] = time.time()
                _save(rows)


def consume(owner: str, bot_id: str, tool: str, arguments, hold: str = "", about: str = "") -> Optional[dict]:
    """The approved step, once: that tool with those arguments, for that bot, and only with the warnings its card showed
    (`hold`: what a check finds now) and for what it named then (`about`)."""
    with _LOCK:
        rows = _load()
        row = _approved(rows, owner, bot_id, tool, arguments)
        if row is None or not covers(row, hold, about):
            return None
        row["used_at"] = time.time()
        _save(rows)
        return row


def give_back(ident: str) -> bool:
    return unmark(_LOCK, _load, _save, ident)


def answer(ident: str, allow: bool, user: str) -> dict:
    """The owner approves or denies. Someone else's is not found. Approving starts the bot on that step; when it cannot
    start, the step waits again and the person is told (ValueError)."""
    if allow:
        _within_budget(ident, user)
        _not_on_a_key_unasked(ident, user)
    with _LOCK:
        rows = _load()
        row = next((r for r in rows if r.get("id") == ident), None)
        if row is None or not same_person(row.get("owner"), user):
            raise KeyError("parked step")
        if row.get("status") != "waiting":
            raise ValueError("That step is no longer waiting.")
        if allow and row.get("only_no"):
            raise ValueError(TOO_LITTLE)
        row.update(status="approved" if allow else "denied", answered_at=time.time(), answered_by=user)
        if allow and not row.get("card"):
            row["under_way"] = True     # until its turn is over, or a chat holds it: what the next start looks for (`recover`)
        _save(rows)
    from core import permissions
    permissions.record_event({"decision": "allow" if allow else "deny", "source": "parked-step", "tool": row["tool"],
                              "bot_id": row["bot_id"], "by": user, "row": row["row"]})
    _show(row, "settled")
    # The bot goes on as the one who said yes: the row may still name them as before they turned sign-in on.
    if allow and not row.get("card") and _carry_on({**row, "owner": user}) is False and _wait_again(row):
        permissions.record_event({"decision": "deny", "source": "parked-not-started", "tool": row["tool"],
                                  "bot_id": row["bot_id"], "by": user, "row": row["row"]})
        raise ValueError("Kairos could not start the bot on that step just now, so nothing ran. It is waiting for your OK again.")
    return row


def _within_budget(ident: str, user: str) -> None:
    """A yes starts a turn, and at the month's spend cap no turn starts (as in bot_chat_service.send): said before the yes
    is taken, so the step just waits on."""
    row = next((r for r in _load() if r.get("id") == ident and r.get("status") == "waiting" and same_person(r.get("owner"), user)), None)
    if row is None or row.get("card"):
        return
    from services import bot_spend
    over = bot_spend.refusal(row["bot_id"], "The step keeps waiting.")
    if over:
        raise ValueError(over)


def _not_on_a_key_unasked(ident: str, user: str) -> None:
    """The yes is to the step, not to spending on an API key nobody chose (services/key_consent.py): with only such a key left for
    what a run parked, the step waits on, and the person reads why before the yes is taken."""
    from services.agent_service import agent_service
    row = next((r for r in _load() if r.get("id") == ident and r.get("status") == "waiting" and same_person(r.get("owner"), user)), None)
    bot = agent_service.get(row["bot_id"]) if row and not row.get("card") else None
    if bot:
        try:
            _goes_on_here({**row, "owner": user}, bot, _found({**row, "owner": user}, bot))
        except ValueError as reason:
            raise ValueError(f"{reason} The step keeps waiting.") from None


def _goes_on_here(row: dict, bot: dict, thread: Optional[str]) -> bool:
    """Whether the step's turn runs on Claude Code of this computer, as the run that parked it did (services/bot_threads.py)."""
    from core.session_manager import session_manager
    from services import bot_threads
    from services.agent_service import agent_service
    session = session_manager.get_session(thread) if thread else None
    if session is None:     # a new conversation is made for it, on the bot's model
        session = {"model_endpoint_id": agent_service.chat_endpoint(bot), "thread": {"model_by_default": not bot.get("endpoint_id")}}
    elif bot_threads.fill_model(session) != session.get("model_endpoint_id"):
        session = session_manager.get_session(thread)
    first = session_manager.get_session(row.get("thread_id") or "") or {}
    # A room's step is carried on in the bot's own chat: the person's room ran on that model too.
    of_the_room = (first.get("thread") or {}).get("opened_by") == "room" and first.get("model_endpoint_id") == session.get("model_endpoint_id")
    return bot_threads.goes_on_here(session, bot, carried_in=thread != row.get("thread_id") and not of_the_room)


def _wait_again(row: dict) -> bool:
    """The yes started nothing: the step is a question again. False when the bot has used the yes meanwhile."""
    with _LOCK:
        rows = _load()
        kept = next((r for r in rows if r.get("id") == row["id"]), None)
        if kept is None or kept.get("status") != "approved" or kept.get("used_at"):
            return False
        kept.update(status="waiting", starts=int(kept.get("starts") or 0) + 1)
        for key in ("answered_at", "answered_by", "under_way"):
            kept.pop(key, None)
        try:
            arguments = json.loads(kept.get("arguments") or "{}")
        except ValueError:
            arguments = {}
        kept["whole"] = _whole(kept["tool"], arguments, kept["title"], kept["description"], _lines(kept))
        _save(rows)
    _show(kept, "opened")
    return True


def void(ident: str) -> None:
    """An answer that no longer counts (what it was given for changed or ran out)."""
    with _LOCK:
        rows = _load()
        for row in rows:
            if row.get("id") == ident and not row.get("used_at"):
                row["status"] = "void"
                _save(rows)


TRIES = 3
SEND = "parked-"        # how the id of a message that carries a yes starts (core/bot_chat_store.py marks its turn by it)


def _carry_on(row: dict) -> bool:
    """The bot's next turn does the step; False when it could not be started. The step's own arguments are model text, so
    they go in fenced and the turn counts as one that read outside content."""
    from core import bot_chat_store, bot_message_tree, job_origin
    from services import bot_chat_service
    from services.agent_service import agent_service
    text = (f"(From Kairos) I approved the step you parked: {row['title']} ({row['tool']}). Do that exact step once, with "
            "the same details as before, then finish anything that was waiting for it.")
    # A yes after one that could not start is a new message, with its own id.
    send = f"{SEND}{row['id']}" + (f".{row['starts']}" if row.get("starts") else "")
    thread = None
    try:
        bot = agent_service.get(row["bot_id"])
        thread = _conversation(row, bot) if bot else None
        if not thread:
            raise RuntimeError("no conversation to carry on in")
        if _goes_on_here(row, bot, thread):
            return _run_here(row, bot, thread, text)
        for left in reversed(range(TRIES)):
            # Every send names the last message it follows. The bot may write one between the look and the send: look again.
            leaf = bot_message_tree.ensure(thread)["thread"]["active_leaf_id"]
            payload = bot_chat_service._clean_payload({"text": text, "send_id": send, "expected_leaf_id": leaf})
            payload["persons_job"] = job_origin.allowed(row)
            try:
                bot_chat_service._admit(row["owner"], thread, bot, payload, details(bot["id"], payload))
                break
            except bot_chat_store.Conflict:
                if not left:
                    raise
    except Exception:
        logger.exception("could not start the approved step's turn")
        if thread:
            _take_back(row["owner"], thread, send)
        return False
    try:
        _over(row["id"])    # the chat keeps this turn and takes it up again itself
    except Exception:
        logger.exception("could not note that the approved step's turn started")    # it did start; the next start tidies the mark
    return True


_RUNNING: set = set()       # so a turn below is not collected while it runs


def _run_here(row: dict, bot: dict, thread: str, text: str) -> bool:
    """That turn on Claude Code of this computer: no connection stands for it, so it runs as the bot's other work of that kind does
    (services/agent_handoff.py). A turn that did not start leaves the step waiting, and its conversation says so."""
    import asyncio
    from core import bot_policy, job_origin
    from services import agent_handoff, bot_chat_service, chat_service
    from services.agent_service import agent_service
    if bot_chat_service._reason(thread, bot):
        return False
    route = {"bot_id": bot["id"], "thread_id": thread, "owner": row["owner"], "kind": "continuation"}
    prompt = f"{text}\n\n{details(bot['id'], {'send_id': SEND + row['id']})}"

    async def turn():
        try:
            with job_origin.job(job_origin.allowed(row)), agent_service.run(bot["id"], count_slot=False), bot_policy.routing_asks(f"chat:{thread}", route), \
                    bot_policy.routing_asks(f"agent:{bot['id']}", route):
                async with chat_service.session_operation(thread):
                    await agent_handoff.go_on_here({"session_id": thread, "agent_id": bot["id"]}, prompt, bot)
        except Exception:
            logger.exception("the approved step's turn did not run")
            return NOT_STARTED
    _over(row["id"], thread)
    task = asyncio.get_running_loop().create_task(turn())
    _RUNNING.add(task)
    task.add_done_callback(_RUNNING.discard)
    task.add_done_callback(lambda done: _ended(row, thread, STOPPED if done.cancelled() else done.result()))
    return True


NOT_STARTED = "Kairos could not start this. The step is waiting for your OK again."
STOPPED = "This was stopped before the step ran. The step is waiting for your OK again."
TRIED = "This stopped before it was finished. The step you allowed was already tried: check it before you ask for it again."


def _ended(row: dict, thread: str, why: Optional[str]) -> None:
    """That turn is over. why: it broke or was stopped (Stop everything, Kairos closing; also before it had begun): a step that did
    not run waits again, one that was tried is never tried twice, and the conversation says which."""
    try:
        if why:
            _say(row["owner"], thread, why if _wait_again(row) else TRIED)
    except Exception:
        logger.exception("could not tidy up after an approved step's turn")
    finally:
        _over(row["id"])


def _over(ident: str, thread: Optional[str] = None) -> None:
    """Nothing is under way for this step any more; with a conversation, its turn runs there."""
    with _LOCK:
        rows = _load()
        row = next((r for r in rows if r.get("id") == ident), None)
        if row is not None and "under_way" in row:
            if thread:
                row["under_way"] = thread
            else:
                del row["under_way"]
            _save(rows)


def recover() -> None:
    """At the start, once for each account, its own rows only (the file is everybody's): a yes whose turn Kairos did not live
    to end. Starts nothing."""
    from core import accounts
    for row in [r for r in _load() if r.get("under_way") and accounts.mine(r.get("answered_by") or r.get("owner"))]:
        thread = row["under_way"] if isinstance(row["under_way"], str) else row.get("thread_id")
        if row.get("status") == "approved":
            _ended({**row, "owner": row.get("answered_by") or row.get("owner")}, thread, STOPPED)
        else:
            _over(row["id"])


def _say(owner: str, thread: str, line: str) -> None:
    from core.session_manager import session_manager
    from services import bot_chat_service
    session_manager.append_message(thread, "assistant", line, extra={"display_only": True, "kind": "stopped"})
    bot_chat_service._announce(thread, owner, "turn-ended")


def _take_back(owner: str, thread: str, send: str) -> None:
    """The message was saved and its turn did not start: the conversation says so, and its queue is not left paused."""
    from core import bot_chat_store
    try:
        if bot_chat_store.withdraw(thread, send):
            _say(owner, thread, NOT_STARTED)
    except Exception:
        logger.exception("could not tidy up after an approved step that did not start")


def details(bot_id: str, payload: dict) -> str:
    """The approved step's own arguments for the model's copy of that message, whether it started at once or queued."""
    from core.untrusted import wrap_untrusted
    sends = payload.get("parked_sends") or [payload.get("send_id")]
    idents = {str(send).removeprefix(SEND).split(".")[0] for send in sends if str(send or "").startswith(SEND)}
    if not idents:
        return ""
    return "\n\n".join("[The parked step, exactly as you asked for it:]\n" + wrap_untrusted("the parked step", row["arguments"])
                       for row in _load() if row["id"] in idents and row.get("bot_id") == bot_id)


def _conversation(row: dict, bot: dict) -> Optional[str]:
    """The conversation it was parked in; else the bot's main one with this person; else a new one."""
    from services import bot_threads
    return _found(row, bot) or bot_threads.create_thread(bot, row["owner"])["id"]


def _found(row: dict, bot: dict) -> Optional[str]:
    from core import bot_rooms_store
    from services import bot_attention
    mine = bot_attention._sessions(row["owner"], bot["id"])
    if any(s["id"] == row.get("thread_id") for s in mine) and not bot_rooms_store.room_for_seat(row["thread_id"]):
        return row["thread_id"]
    main = next((s for s in mine if (s.get("thread") or {}).get("main")), None)
    return main["id"] if main else None
