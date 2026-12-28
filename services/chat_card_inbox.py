"""A live chat's approval card that nobody answered in time moves to the Inbox instead of vanishing (2.4.0, a user's
field report; host feature `chat_card_inbox`).

Before: a chat's card waited DEFAULT_TIMEOUT_SECONDS, then the step was denied and the card was gone; a person who
stepped away found nothing to approve. The turn cannot simply keep waiting: the model's own tool call has a time limit
(the 2.3.3 fix closes a card once a Codex turn ends), and a late OK must never run a call the model was told failed.

So the turn is denied as before, and the exact step (tool and a hash of its arguments) is kept as an Inbox item for the
chat's owner, who is told once on their phone (services/field_alerts.py). Approving it starts a new turn in that chat
(services/chat_live.py, unattended: its other requests wait in the Inbox) that asks the model to do that step, and the
gate allows exactly that step once in that chat (`consume`, read by core/permissions.py decide). Anything else asks.
An expired send therefore never goes out another way: only that step, only after the owner's OK, only once. Denying
closes it. A bot's conversation keeps its own durable cards (services/bot_cards.py) and is not handled here.
"""
from __future__ import annotations

import logging
import threading
import time
import uuid
from typing import Optional

from core.accounts import same_person
from core.atomic_io import newest, read_json, write_json_atomic
from services.task_park import TOO_LITTLE, _unused, action_hash, covers, fresh, moved, question, shed, stands, unmark

logger = logging.getLogger(__name__)

FEATURE = "chat_card_inbox"
KEEP_DAYS = 7   # an expired card waits a week, then moves to Done (design: Designs/Field reports/spec.md)
KEEP = 300
_LOCK = threading.Lock()


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _file() -> str:
    from core import accounts
    return accounts.path("chat_cards_expired.json")


def _load() -> list[dict]:
    return [row for row in read_json(_file(), []) if isinstance(row, dict)]


def _save(rows: list[dict]) -> None:
    write_json_atomic(_file(), newest(shed(rows), KEEP, lambda row: _live(row) or row.get("status") == "approved" and not row.get("used_at") and fresh(row)))


def _live(row: dict, now: Optional[float] = None) -> bool:
    return row.get("status") == "waiting" and (now or time.time()) - float(row.get("created_at") or 0) <= KEEP_DAYS * 86400


def owner_of(session_id: str) -> Optional[str]:
    from core.session_manager import session_manager
    session = session_manager.get_session(session_id) or {}
    if not session or session.get("agent_id"):
        return None   # a bot's conversation keeps the bot's own cards
    from services.bot_attention import legacy_owner
    return session.get("owner_user") or legacy_owner()


def keep(*, session_id: str, tool: str, arguments, title: str, description: str = "",
         typed: str = "", hold: str = "", whole: Optional[list] = None, about: str = "", only_no: bool = False) -> Optional[dict]:
    """The card expired: keep the exact step for the chat's owner. None for a chat this does not cover. `hold`: the
    warnings on the card, `about` the ids of what it names, `only_no` whether it had no yes (services/task_park.stands)."""
    owner = owner_of(session_id)
    if not owner:
        return None
    from core import job_origin
    from core.session_manager import session_manager
    chat_title = str((session_manager.get_session(session_id) or {}).get("title") or "a chat")[:80]
    digest = action_hash(tool, arguments)
    with _LOCK:
        rows = _load()
        for row in rows:
            if row.get("session_id") != session_id or row.get("hash") != digest:
                continue
            if _unused(row) and not stands(row, hold, about, only_no):
                row["status"] = "replaced"
            elif _live(row):
                newer = moved(row, hold)
                if typed and not row.get("typed"):
                    row["typed"], newer = str(typed)[:4000], True
                if newer:
                    _save(rows)
                return row
        row = {"id": uuid.uuid4().hex[:16], "session_id": session_id, "owner": owner, "tool": str(tool or "")[:200],
               "hash": digest, "title": str(title or tool)[:300], **question(description, whole),
               "hold": str(hold or ""), "chat_title": chat_title, "created_at": time.time(), "status": "waiting",
               **job_origin.kept_from(session_id)}
        if typed:
            row["typed"] = str(typed)[:4000]
        if about:
            row["about"] = about
        if only_no:
            row["only_no"] = True
        rows.append(row)
        _save(rows)
    from services import field_alerts
    field_alerts.tell_owner_soon(f"chat-card:{row['id']}", f"Kairos: a step in the chat \"{chat_title}\" "
                                 + (f"did not run: {row['title'][:160]}. There is not enough left in the app for it." if only_no else
                                    f"is waiting for your OK: {row['title'][:160]}. It is in your Inbox."))
    return row


def expired_reason(tool: str, only_no: bool = False) -> str:
    if only_no:
        return (f"{tool} did not run: there is not enough left in the app for it, and it cannot be approved until there is. Say so in "
                "your reply; do not try another way to do it.")
    return (f"Nobody answered the request to use {tool} in time, so it did not run. It moved to the person's Inbox: "
            "say in your reply that it has not happened yet. If they approve it there, this chat carries on and that "
            "exact step runs then; do not try another way to do it now.")


def waiting_for(owner: str) -> list[dict]:
    now = time.time()
    return [row for row in _load() if _live(row, now) and same_person(row.get("owner"), owner)]


def answer_in_words(session_id: str, ident: str, allow: bool, user: str) -> Optional[dict]:
    """A plain yes or no typed in the chat, naming one expired card of this chat (card_typed_keep). Only that card; None
    when it is not this chat's, not waiting or not this person's: nothing is answered."""
    from core import host_features
    if not host_features.enabled("card_typed_keep"):
        return None
    row = get(str(ident or "").removeprefix("expired:"))
    if row is None or row.get("session_id") != session_id or not same_person(row.get("owner"), user) or not _live(row):
        return None
    try:
        return answer(row["id"], allow, user)
    except (KeyError, ValueError):
        return None


def get(ident: str) -> Optional[dict]:
    return next((row for row in _load() if row.get("id") == ident), None)


def answer(ident: str, allow: bool, user: str) -> dict:
    """The owner approves or denies. Someone else's is not found. Approving starts the chat's next turn; when that cannot
    start, the step waits again and the person is told (ValueError)."""
    with _LOCK:
        rows = _load()
        row = next((r for r in rows if r.get("id") == ident), None)
        if row is None or not same_person(row.get("owner"), user):
            raise KeyError("expired card")
        if not _live(row):
            raise ValueError("That step is no longer waiting.")
        if allow and row.get("only_no"):
            raise ValueError(TOO_LITTLE)
        if allow:
            from services import chat_service
            if row["session_id"] in chat_service._busy:
                raise ValueError("That chat is busy right now. Approve it again once its reply ends.")
        row.update(status="approved" if allow else "denied", answered_at=time.time(), answered_by=user)
        _save(rows)
    if allow and _carry_on(row) is False and _wait_again(ident):
        raise ValueError("Kairos could not start that chat on the step just now, so nothing ran. It is waiting for your OK again.")
    return row


def _wait_again(ident: str) -> bool:
    """The yes started nothing: the step is a question again. False when the chat has used the yes meanwhile."""
    with _LOCK:
        rows = _load()
        row = next((r for r in rows if r.get("id") == ident), None)
        if row is None or row.get("status") != "approved" or row.get("used_at"):
            return False
        row["status"] = "waiting"
        row.pop("answered_at", None), row.pop("answered_by", None)
        _save(rows)
    return True


def _said_yes(rows: list[dict], session_id: str, tool: str, arguments) -> list[dict]:
    digest = action_hash(tool, arguments)
    return [row for row in rows if row.get("session_id") == session_id and row.get("hash") == digest and row.get("status") == "approved"
            and not row.get("used_at") and fresh(row)]


def approved(session_id: str, tool: str, arguments) -> bool:
    """This chat's own person said yes in the Inbox to this exact step, and it has not run yet. Nothing is used up or allowed
    here: the gate takes the yes."""
    if not enabled() or not session_id:
        return False
    owner = owner_of(session_id)
    return bool(owner) and any(same_person(row.get("answered_by"), owner) for row in _said_yes(_load(), session_id, tool, arguments))


def use_up(session_id: str, tool: str, arguments) -> None:
    """The step ran, or was already so, without the gate needing its yes: that yes is spent all the same."""
    with _LOCK:
        rows = _load()
        spent = _said_yes(rows, session_id, tool, arguments)
        for row in spent:
            row["used_at"] = time.time()
        if spent:
            _save(rows)


def consume(session_id: str, tool: str, arguments, hold: str = "", about: str = "") -> str:
    """This chat asks for a step its owner approved from the Inbox: allowed once, that exact step only, and only with the
    warnings its card showed. The row's id, "" when there is none."""
    if not enabled() or not session_id:
        return ""
    with _LOCK:
        rows = _load()
        for row in _said_yes(rows, session_id, tool, arguments):
            if covers(row, hold, about):
                row["used_at"] = time.time()
                _save(rows)
                return row["id"]
    return ""


def give_back(ident: str) -> bool:
    return unmark(_LOCK, _load, _save, ident)


def _carry_on(row: dict) -> bool:
    """The chat's next turn does the step; False when it could not be started."""
    text = (f"(From Kairos) You asked to {row['title']} ({row['tool']}). Nobody answered in time, and I have now "
            "approved it from my Inbox. Do that exact step once, with the same details as before, then carry on.")
    if row.get("typed"):
        text += f" What I had typed on the card: \"{row['typed']}\""
    try:
        from core import job_origin
        from services import chat_family
        chat_family._start_turn(row["session_id"], text, report_to=None, extra={"from_inbox_approval": row["id"]},
                                persons_job=job_origin.allowed(row))
        return True
    except Exception:
        logger.exception("could not start the approved step's turn")
    try:
        from core.session_manager import session_manager
        said = (session_manager.get_session(row["session_id"]) or {}).get("messages") or [{}]
        if said[-1].get("from_inbox_approval") == row["id"]:     # the message is saved, and nothing answers it
            session_manager.append_message(row["session_id"], "assistant", "Kairos could not start this. The step is waiting for your OK again.",
                                           extra={"display_only": True, "kind": "stopped"})
    except Exception:
        logger.exception("could not say that the approved step did not start")
    return False
