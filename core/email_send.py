"""One way for models to send email from any connected account.

Google accounts connected in Library send through the Gmail API, Microsoft
(Outlook) accounts through Microsoft Graph; Email tab accounts send over SMTP. The caller names the sending address, so a person
with several accounts decides which one each message comes from.
"""
from __future__ import annotations

import asyncio
import re
from email.utils import parseaddr

from core import google_workspace as google

_HEADER_UNSAFE = re.compile(r"[\r\n\x00]")
MAX_RECIPIENTS = 20


def accounts(user: str) -> list[dict]:
    """The addresses this user may send from: their own accounts (one from before ownership only for an admin or the
    single local user, as the Email tab shows it), each with whether sending is on (2026-11-16: a per-account switch)."""
    from core.accounts import older, own_accounts, since_first
    from core.email_read import _is_admin
    from services.email_service import email_service

    shared = _is_admin(user)
    records = google._state().get("accounts") or {}
    rows = []       # core/accounts.py since_first

    def add(item: dict, row: dict) -> None:
        rows.append((older(item, user), row["email"], row))
    for account in google.status(user)["accounts"]:
        record = records.get(account["id"]) or {}
        if record.get("owner") is None and not shared:
            continue
        granted = (account.get("email_granted") or {}).get("send", account["can_send_email"])
        add(record, {"email": account["email"], "via": "Google", "id": account["id"],
                     "can_send": account["can_send_email"],
                     "note": "" if account["can_send_email"] else
                     "sending is turned off for it in Library" if granted else "reconnect it in Library to allow sending"})
    try:   # Microsoft (Outlook) accounts connected in Library (2026-12-03), each with its own Send switch
        from core import microsoft_graph
        for item in microsoft_graph._mine(microsoft_graph._load(), user):
            if not item.get("email"):
                continue
            on, granted = microsoft_graph.allowed(item, "mail_send"), microsoft_graph.has(item, "mail_send")
            add(item, {"email": item["email"], "via": "Microsoft", "id": item["id"], "can_send": on,
                       "note": "" if on else "sending is turned off for it in Library" if granted
                       else "turn on Send for it in Library > Microsoft 365"})
    except Exception:   # noqa: BLE001 - no Microsoft setup is simply no Outlook senders
        pass
    seen = {(old, email.lower()) for old, email, row in rows if row["can_send"]}
    for account in own_accounts(email_service.list_accounts(), user, shared=shared):
        if (older(account, user), account["email"].lower()) not in seen:
            off = bool(account.get("send_off"))
            add(account, {"email": account["email"], "via": "Email tab", "id": account["id"], "can_send": not off,
                          "note": "sending is turned off for it in the Email tab" if off else ""})
    return since_first(rows)


def left_out(user: str, named: str | None = None) -> str:
    """Why a run of its own finds no address of this person's, when that is one from before sign-in (core/older_accounts.py)."""
    from core import older_accounts
    return older_accounts.left_out(user, lambda: accounts(user), named)


def _addresses(value, label: str) -> list[str]:
    if value in (None, ""):
        return []
    if not isinstance(value, str) or _HEADER_UNSAFE.search(value):
        raise ValueError(f"Invalid {label} addresses")
    found = []
    for part in value.split(","):
        address = parseaddr(part.strip())[1]
        if "@" not in address or not re.fullmatch(r"[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+", address):
            raise ValueError(f"'{part.strip()}' is not a valid {label} address")
        found.append(address)
    return found


def validate(args: dict, user: str) -> dict:
    sender = args.get("from_account")
    subject, body = args.get("subject"), args.get("body")
    if not isinstance(sender, str) or not sender.strip():
        raise ValueError("Choose from_account from list_email_accounts")
    to, cc = _addresses(args.get("to"), "recipient"), _addresses(args.get("cc"), "CC")
    if not to:
        raise ValueError("Enter at least one recipient")
    if len(to) + len(cc) > MAX_RECIPIENTS:
        raise ValueError(f"Send to at most {MAX_RECIPIENTS} addresses at once")
    from core import safety_controls
    safety_controls.check_recipients(to + cc, user=user)   # the blocked-recipient list, for every model (field report item 41)
    reply = args.get("in_reply_to") or None
    for value in (subject, reply or ""):
        if not isinstance(value, str) or _HEADER_UNSAFE.search(value):
            raise ValueError("Invalid subject or reply header")
    if not isinstance(body, str) or not body.strip() or len(body) > 50_000:
        raise ValueError("The message must be 1 to 50,000 characters")
    wanted = sender.strip().lower()
    match = next((a for a in accounts(user) if a["email"].lower() == wanted), None)
    if match is None:
        raise ValueError(left_out(user, wanted) or f"{sender} is not a connected account. Use list_email_accounts")
    if not match["can_send"]:
        raise ValueError(f"{match['email']} cannot send yet: {match['note']}")
    return {"from": match["email"], "via": match["via"], "account_id": match["id"], "to": to, "cc": cc,
            "subject": subject[:300], "body": body, "in_reply_to": reply}


class Unconfirmed(ValueError):
    """The email was handed over and no answer came: it may have gone out, so nobody may take it for unsent."""


class PartSent(Unconfirmed):
    """A message in pieces that stopped on the way. `rest`: the pieces that surely did not go out, which alone may be sent
    again; `unsure`: whether the piece before them got no answer."""
    def __init__(self, why: str, rest: str, unsure: bool = False):
        super().__init__(why)
        self.rest, self.unsure = rest, unsure


async def send(message: dict, user: str) -> dict:
    # Checked again right before sending: the list or the kill switch may have changed while the approval waited.
    from core import safety_controls
    safety_controls.check_recipients(message["to"] + message["cc"], user=user)
    held = safety_controls.halted(user)
    if held:
        raise ValueError(held)
    # The switch may have been turned off while the approval waited (2026-11-16): checked again right before sending.
    current = next((a for a in accounts(user) if a["id"] == message["account_id"] and a["via"] == message["via"]), None)
    if current is None:   # removed, or no longer this user's, while the approval waited
        raise ValueError(left_out(user, message["from"]) or f"{message['from']} is not a connected account. Use list_email_accounts"
                         if message["via"] == "Google" else "That sending account is no longer available")
    if not current["can_send"]:
        raise ValueError(f"Sending is turned off for {message['from']}")
    if message["via"] == "Microsoft":
        from core import microsoft_graph
        try:
            return await microsoft_graph.mail_send(message["account_id"], message["to"], message["subject"],
                                                   message["body"], cc=message["cc"], in_reply_to=message["in_reply_to"],
                                                   attachments=message.get("attachments"))
        except microsoft_graph.MicrosoftError as problem:
            raise (Unconfirmed if problem.reason == "not_confirmed" else ValueError)(str(problem))
    if message["via"] == "Google":
        try:
            with google.answer_within():
                return await google.send_gmail(message["account_id"], message["to"], message["subject"], message["body"],
                                               cc=message["cc"], in_reply_to=message["in_reply_to"], user=user,
                                               attachments=message.get("attachments"))
        except google.GoogleError as problem:
            if problem.status == 504:
                raise Unconfirmed("Google took too long to answer, so the email could not be confirmed. It may still have been sent: "
                                  "look in Sent before trying again.") from problem
            raise
    # Approval may have waited while the account was removed or changed.
    if not any(a["id"] == message["account_id"] and a["via"] == "Email tab"
               and a["email"] == message["from"] for a in accounts(user)):
        raise ValueError("That sending account is no longer available")
    from core import bot_policy
    from services.email_service import email_service
    # The bot whose call this is travels with the send (fifth review, 2026-11-11): connecting and signing in can take
    # a while, so right before the message goes the bot must still exist, its team must not be paused, and spend must
    # be known under a cap. A refused send is dropped and says why.
    bot_id = bot_policy._BOT_CALL.get()

    def before_send():
        problem = bot_policy.still_allowed(bot_policy.OUTBOUND, bot_id=bot_id) if bot_id else None
        if problem:
            try:   # the person hears it too, not only the bot
                from services.agent_service import agent_service
                item = agent_service.add_item(bot_id, "report", f"An email was not sent: {message['subject'][:80]}",
                                              f"To {', '.join(message['to'])}. {problem}", problem=True)
                agent_service.notify(item)
            except Exception:
                pass
            raise ValueError(f"Not sent: {problem}")
    await asyncio.to_thread(email_service.send_message, message["account_id"], ", ".join(message["to"]),
                            message["subject"], message["body"], in_reply_to=message["in_reply_to"],
                            cc=", ".join(message["cc"]) or None, before_send=before_send,
                            attachments=message.get("attachments"))
    return {"from": message["from"]}
