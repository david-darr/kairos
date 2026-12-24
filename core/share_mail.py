"""The mail a share sends, from the sharer's own connected mail account (Share build, 2026-12-13).

Kairos sends the invite and the sign-in code itself, as the sharer, through the account the sharer already connected
(core/email_send.py: Gmail, Outlook or an Email tab account), under that account's own Send switch and the blocked-
recipient list. With no mail account that can send, `status` says so and the sheet offers "Copy invite link" instead.
Tests replace `send` so no mail ever leaves.
"""
from __future__ import annotations

from typing import Optional


class MailUnavailable(Exception):
    """No connected mail account can send for this person."""


def status(user: str) -> dict:
    """{can_send, from, accounts}: which address an invite would come from."""
    try:
        from core import email_send
        rows = [a for a in email_send.accounts(user) if a.get("can_send")]
    except Exception:  # noqa: BLE001 - an unreadable mail setup is no mail setup
        rows = []
    return {"can_send": bool(rows), "from": rows[0]["email"] if rows else None, "accounts": [r["email"] for r in rows]}


async def send(user: str, to: str, subject: str, body: str, from_address: Optional[str] = None) -> str:
    """Send one plain message as `user`; returns the address it came from. Raises MailUnavailable with no account that
    can send, ValueError when the mail layer refuses (blocked recipient, kill switch) and whatever the provider raises."""
    from core import email_send
    rows = [a for a in email_send.accounts(user) if a.get("can_send")]
    if not rows:
        raise MailUnavailable("No connected mail account can send.")
    pick = next((a for a in rows if from_address and a["email"].lower() == from_address.lower()), rows[0])
    message = email_send.validate({"from_account": pick["email"], "to": to, "subject": subject, "body": body}, user)
    await email_send.send(message, user)
    return pick["email"]


def mask(address: str) -> str:
    """d***@example.com: enough for the person to know which inbox the code went to."""
    name, _, host = (address or "").partition("@")
    return f"{name[:1]}***@{host}" if name and host else "your email"
