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

from core.atomic_io import read_json, write_json_atomic
from services.task_park import action_hash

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
    write_json_atomic(_file(), rows[-KEEP:])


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
         typed: str = "") -> Optional[dict]:
    """The card expired: keep the exact step for the chat's owner. None for a chat this does not cover."""
    owner = owner_of(session_id)
    if not owner:
        return None
    from core.session_manager import session_manager
    chat_title = str((session_manager.get_session(session_id) or {}).get("title") or "a chat")[:80]
    digest = action_hash(tool, arguments)
    with _LOCK:
        rows = _load()
        for row in rows:
            if row.get("session_id") == session_id and row.get("hash") == digest and _live(row):
                if typed and not row.get("typed"):
                    row["typed"] = str(typed)[:4000]
                    _save(rows)
                return row
        row = {"id": uuid.uuid4().hex[:16], "session_id": session_id, "owner": owner, "tool": str(tool or "")[:200],
               "hash": digest, "title": str(title or tool)[:300], "description": str(description or "")[:2000],
               "chat_title": chat_title, "created_at": time.time(), "status": "waiting"}
        if typed:
            row["typed"] = str(typed)[:4000]
        rows.append(row)
        _save(rows)
    from services import field_alerts
    field_alerts.tell_owner_soon(f"chat-card:{row['id']}", f"Kairos: a step in the chat \"{chat_title}\" is waiting "
                                 f"for your OK: {row['title'][:160]}. It is in your Inbox.")
    return row


def expired_reason(tool: str) -> str:
    return (f"Nobody answered the request to use {tool} in time, so it did not run. It moved to the person's Inbox: "
            "say in your reply that it has not happened yet. If they approve it there, this chat carries on and that "
            "exact step runs then; do not try another way to do it now.")


def waiting_for(owner: str) -> list[dict]:
    now = time.time()
    return [row for row in _load() if row.get("owner") == owner and _live(row, now)]


def answer_in_words(session_id: str, ident: str, allow: bool, user: str) -> Optional[dict]:
    """A plain yes or no typed in the chat, naming one expired card of this chat (card_typed_keep). Only that card; None
    when it is not this chat's, not waiting or not this person's: nothing is answered."""
    from core import host_features
    if not host_features.enabled("card_typed_keep"):
        return None
    row = get(str(ident or "").removeprefix("expired:"))
    if row is None or row.get("session_id") != session_id or row.get("owner") != user or not _live(row):
        return None
    try:
        return answer(row["id"], allow, user)
    except (KeyError, ValueError):
        return None


def get(ident: str) -> Optional[dict]:
    return next((row for row in _load() if row.get("id") == ident), None)


def answer(ident: str, allow: bool, user: str) -> dict:
    """The owner approves or denies. Someone else's is not found. Approving starts the chat's next turn."""
    with _LOCK:
        rows = _load()
        row = next((r for r in rows if r.get("id") == ident), None)
        if row is None or row.get("owner") != user:
            raise KeyError("expired card")
        if not _live(row):
            raise ValueError("That step is no longer waiting.")
        if allow:
            from services import chat_service
            if row["session_id"] in chat_service._busy:
                raise ValueError("That chat is busy right now. Approve it again once its reply ends.")
        row.update(status="approved" if allow else "denied", answered_at=time.time(), answered_by=user)
        _save(rows)
    if allow:
        _carry_on(row)
    return row


def consume(session_id: str, tool: str, arguments) -> bool:
    """This chat asks for a step its owner approved from the Inbox: allowed once, that exact step only."""
    if not enabled() or not session_id:
        return False
    digest = action_hash(tool, arguments)
    with _LOCK:
        rows = _load()
        for row in rows:
            if (row.get("session_id") == session_id and row.get("hash") == digest and row.get("status") == "approved"
                    and not row.get("used_at")):
                row["used_at"] = time.time()
                _save(rows)
                return True
    return False


def _carry_on(row: dict) -> None:
    text = (f"(From Kairos) You asked to {row['title']} ({row['tool']}). Nobody answered in time, and I have now "
            "approved it from my Inbox. Do that exact step once, with the same details as before, then carry on.")
    if row.get("typed"):
        text += f" What I had typed on the card: \"{row['typed']}\""
    try:
        from services import chat_family
        chat_family._start_turn(row["session_id"], text, report_to=None, extra={"from_inbox_approval": row["id"]})
    except RuntimeError:
        pass   # no running loop (a test): approved; the gate honours it at the chat's next turn
    except Exception:
        logger.exception("could not start the approved step's turn")
