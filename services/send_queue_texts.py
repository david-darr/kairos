"""Texts in the morning send queue (host feature `morning_queue_texts`, needs `morning_send_queue`; services/send_queue.py).

`queue_text` keeps a draft for one existing chat in Messages on the person's paired Mac. Kairos asks the Mac who the chat is
with, and the queue shows that name, number and the exact text. Nothing is sent until the owner taps Approve on their own
page: the approval is bound to a hash of the chat, the number and the text, as an email's is.

`send_due` (the scheduler's tick, no AI in it) then sends exactly that, one text at a time, after judging it again: the kill
switch, the blocked list, whether the bot that wrote it may still use Messages, who the chat is with now, and every rule in
core/send_rules.py. In the quiet hours, or while the Mac is away, an approved text waits; after WAIT_HOURS it is held instead.
Never twice: a row is marked "sending" first, and one whose answer never came is "unsure", never sent again by itself.
"""
from __future__ import annotations

import hashlib
import json
import logging
import time
import uuid
from typing import Optional

from services import send_queue
from services.send_queue import QueueError

logger = logging.getLogger(__name__)

FEATURE = "morning_queue_texts"
TOOL = "mac_messages_send"
TOOL_NAMES = frozenset({"queue_text"})
MAX_TEXT = 2000
WAIT_HOURS = 12
STUCK_SECONDS = 600
KIND = "text"


def enabled() -> bool:
    from core import host_features
    return send_queue.enabled() and host_features.enabled(FEATURE)


def is_text(row: dict) -> bool:
    return row.get("kind") == KIND


def text_hash(message: dict) -> str:
    """Of the exact text: a changed space or line break is a changed message."""
    exact = json.dumps([KIND, message.get("chat"), message.get("handle"), message.get("body")], ensure_ascii=False)
    return hashlib.sha256(exact.encode("utf-8")).hexdigest()


def clean_body(value) -> str:
    body = value if isinstance(value, str) else ""
    if not body.strip() or len(body) > MAX_TEXT:
        raise QueueError(f"A text needs 1 to {MAX_TEXT} characters.")
    return body


def _blocked(owner: str, handle: str) -> Optional[str]:
    """The kill switch and the blocked list, which hold whatever host features are on."""
    from core import safety_controls
    held = safety_controls.halted(owner)
    if held:
        return held
    try:
        if "@" in handle:
            safety_controls.check_recipients([handle], user=owner, what="text")
        elif safety_controls.blocked_phone(handle, owner):
            return f"{handle} is on the blocked list."
    except (safety_controls.Blocked, ValueError) as problem:
        return str(problem)
    return None


async def queue(owner: str, args: dict, *, source: str = "", agent_id: Optional[str] = None, outside: bool = False) -> dict:
    """Keep one text for the owner's approval. The recipient is what the Mac says about the chat, never the model's word."""
    from core import accounts, mac_channel
    account = accounts.effective_account()
    chat, body = args.get("chat"), clean_body(args.get("text"))
    refused = mac_channel.refusal(account, TOOL, agent_id)
    if refused:
        raise QueueError(refused)
    if not isinstance(chat, str) or not chat or len(chat) > 200:
        raise QueueError("Give the chat's id from mac_messages_chats.")
    try:
        facts = await mac_channel.describe(account, "messages", "chat", chat)
    except mac_channel.MacUnavailable as problem:
        raise QueueError(str(problem)) from None
    if not facts or not facts.get("handle"):
        raise QueueError("Your Mac could not say who that chat is with, so the person could not check it.")
    blocked = _blocked(owner, facts["handle"])
    if blocked:
        raise QueueError(blocked)
    message = {"chat": chat, "name": facts.get("name") or "", "handle": facts["handle"], "service": facts.get("service") or "Messages",
               "to": [f"{facts['name']} ({facts['handle']})" if facts.get("name") else facts["handle"]], "body": body}
    return send_queue.add(owner, message, text_hash(message), kind=KIND, source=source, agent_id=agent_id, note=args.get("note"),
                          outside=outside)


def _change(row_id: str, only: tuple, **changes) -> bool:
    """Change one text's row if it is still in one of these states. The one place a row is claimed for sending."""
    with send_queue._LOCK:
        rows = send_queue._load()
        row = next((r for r in rows if r.get("id") == row_id and is_text(r)), None)
        if row is None or row["status"] not in only:
            return False
        row.update(marked_at=time.time(), **changes)
        send_queue._save(rows)
        return True


async def _waits(owner: str, account: str, row: dict, now: float) -> Optional[str]:
    """Why an approved text is not tried yet, or None."""
    from core import mac_channel, send_rules
    if send_rules.on("text_quiet_hours"):
        rules = send_rules.settings(owner)
        if send_rules.in_quiet_hours(rules["quiet_start"], rules["quiet_end"], now):
            return f"Waiting for quiet hours to end at {rules['quiet_end']}."
    return "Waiting for your Mac to connect." if not mac_channel.connected(account) else None


async def _refused(owner: str, account: str, row: dict, args: dict) -> Optional[str]:
    from core import mac_channel, send_rules
    message, agent_id = row["message"], row.get("agent_id")
    if text_hash(message) != row.get("approved_hash"):
        return "It changed after you approved it, so it was not sent."
    refused = mac_channel.refusal(account, TOOL, agent_id) or _blocked(owner, message["handle"])
    if refused:
        return refused
    facts = await mac_channel.describe(account, "messages", "chat", message["chat"])
    if not facts or facts.get("handle") != message["handle"]:
        return "That chat is no longer with the person you approved, so it was not sent."
    return (await send_rules.refusal("none", TOOL, args, agent_id=agent_id, facts=facts, owner=owner)
            or send_rules.after_allow("none", TOOL, args, agent_id=agent_id, facts=facts, owner=owner))


async def send_due(now: Optional[float] = None) -> list[str]:
    """Send this account's approved texts, one per pass. Returns what it did."""
    if not enabled():
        return []
    from core import accounts, mac_channel, mac_tools
    from services import action_record
    now = time.time() if now is None else now
    account = accounts.effective_account()
    rows = [r for r in send_queue._load() if is_text(r) and accounts.mine(r.get("owner"))]
    for row in rows:
        if row["status"] == "sending" and now - float(row.get("marked_at") or 0) > STUCK_SECONDS:
            _change(row["id"], ("sending",), status="unsure", result="Kairos closed while sending. Check Messages before sending it again.")
    for row in [r for r in rows if r["status"] == "approved"]:
        owner, message, done = row["owner"], row["message"], row["id"]
        args = {"chat": message["chat"], "text": message["body"]}
        try:
            waiting = await _waits(owner, account, row, now)
            if waiting:
                late = now - float(row.get("approved_at") or 0) > WAIT_HOURS * 3600
                if late:
                    _change(done, ("approved",), status="held", result=f"It could not go within {WAIT_HOURS} hours of your approval.")
                elif row.get("result") != waiting:
                    _change(done, ("approved",), result=waiting)
                continue
            refused = await _refused(owner, account, row, args)
        except mac_channel.MacUnavailable:
            _change(done, ("approved",), result="Waiting for your Mac to answer.")   # nothing was sent; tried again until it is late
            continue
        except Exception as problem:  # noqa: BLE001 - a check that breaks never sends
            refused = f"Kairos could not check it ({type(problem).__name__}), so it was not sent."
        if refused:
            _change(done, ("approved",), status="held", result=refused[:300])
            return [f"{done}: held"]
        if not _change(done, ("approved",), status="sending", result=""):
            continue   # the owner took it back while it was being checked
        # The approval the Mac checks: the owner's tap on this row, bound to exactly these arguments.
        approval = {"id": row["approval_id"], "args_sha256": mac_tools.args_sha256(args)}
        try:
            answer = await mac_channel.call(account, TOOL, args, approval=approval)
        except Exception:  # noqa: BLE001 - it may have gone: said so, never sent again by itself
            _change(done, ("sending",), status="unsure", result="Your Mac did not answer. Check Messages before sending it again.")
            return [f"{done}: unsure"]
        if not answer.get("ok"):
            error = answer.get("error")
            _change(done, ("sending",), status="failed", result=(error if isinstance(error, str) and error else "Your Mac could not send it.")[:240])
            return [f"{done}: failed"]
        _change(done, ("sending",), status="sent", result="")
        action_record.note(owner, action_record.who_for(row.get("source") or "", row.get("agent_id")), "sent", f"text to {message['to'][0]}")
        return [f"{done}: sent"]
    return []


_passing: set[str] = set()


async def pass_due(account: str) -> None:
    """The scheduler's step: one pass at a time per account, and a failure is logged, never raised."""
    if account in _passing:
        return
    _passing.add(account)
    try:
        await send_due()
    except Exception:
        logger.exception("an approved text could not be handled")
    finally:
        _passing.discard(account)


def approve_row(row: dict, now: float) -> None:
    row.update(status="approved", approved_at=now, approved_hash=row["hash"], approval_id=uuid.uuid4().hex, result="")
