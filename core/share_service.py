"""The sharer's side of Share, apart from the HTTP (Share build, 2026-12-13): which address a link is built on, who may
share an item, the invite and what it says. routes/share_manage_routes.py is the thin layer over this.
"""
from __future__ import annotations

import time
from datetime import datetime, timezone
from typing import Optional

from core import accounts, chat_makes, design_store, remote_tunnel, share_mail, share_store, tunnel_guard

SETUP_MESSAGE = "Set up your Kairos address first: Settings, then Remote access, then Kairos address."
SETTINGS_HINT = "Settings > Remote access"


def address(scope=None) -> dict:
    """The sharer's own address, for building a link: {configured, origin, live, message}. A request that came in through
    the public address uses its configured host (core/remote_tunnel.public_origin); anything else reads the saved address
    (core/remote_address.py). Not set up is an answer, never an error."""
    origin = remote_tunnel.public_origin(scope) if scope is not None else None
    live = False
    try:
        from core import remote_address
        if origin is None:
            host = tunnel_guard.normalize_host(remote_address._load().get("hostname"))
            origin = f"https://{host}" if host else None
        live = remote_address.live_url() is not None
    except Exception:  # noqa: BLE001 - an unreadable address file is "not set up", with the same pointer
        pass
    return {"configured": origin is not None, "origin": origin, "live": live or (scope is not None and origin is not None),
            "message": None if origin else SETUP_MESSAGE, "where": SETTINGS_HINT}


def item(kind: str, item_id: str, user, is_admin: bool) -> dict:
    """The make or design, when this person owns it (an admin reaches all, as everywhere). LookupError otherwise."""
    if kind == "make":
        return chat_makes.require_user(item_id, user, is_admin)
    if kind == "design":
        data = design_store.manifest(item_id)
        if data.get("owner") != user and not is_admin:
            raise LookupError("No such design.")
        return data
    raise LookupError("No such item.")


def title(kind: str, data: dict) -> str:
    return data.get("title") or ("Untitled design" if kind == "design" else "Untitled")


def link_for(origin: str, token: str) -> str:
    return f"{origin}/s/{token}"


def _when(expires: Optional[float]) -> str:
    if expires is None:
        return "does not expire"
    return "works until " + datetime.fromtimestamp(expires, timezone.utc).strftime("%d %b %Y %H:%M UTC")


def invite_mail(sharer: str, item_title: str, role: str, link: str, expires: Optional[float]) -> tuple[str, str]:
    """(subject, body) of the invitation."""
    can = "view and edit" if role == "editor" else "view"
    subject = f"{sharer} shared \"{item_title}\" with you"[:200]
    body = (f"{sharer} shared \"{item_title}\" with you. You can {can} it.\n\n"
            f"Open it in your browser (view only):\n{link}\n\n"
            "Either way, a 6-digit code is emailed to this address first, to confirm it is you, so the link alone opens "
            "nothing. If you use Kairos, add it to your Library: open Library, then Makes, then Shared with you, choose "
            "Add a shared item and paste the link above."
            + (" Editing happens in Kairos." if role == "editor" else "") +
            f"\n\nThis invitation {_when(expires)}, and it works while {sharer}'s computer is on and connected.\n")
    return subject, body


def sharer_name(user) -> str:
    name = str(user or "")
    return name if name and name != "local" else "Someone"


async def invite_person(*, kind: str, item_id: str, user, role: str, email: str, days, origin: str, send: bool = True) -> dict:
    """Make the invite and email it from the sharer's own account. With no mail account that can send (or a send that
    fails) the grant still exists and the link comes back to copy: the sheet's "Copy invite link"."""
    from core.auth import auth_manager
    data = item(kind, item_id, user, auth_manager.is_admin(user))
    grant, token = share_store.create_grant(kind=kind, item_id=item_id, owner_account=accounts.effective_account(),
                                            owner_user=str(user), scope="person", role=role, email=email, days=days,
                                            created_by=str(user))
    link = link_for(origin, token)
    out = {"id": grant["id"], "email": grant["email"], "role": grant["role"], "expires": grant["expires"], "emailed": False,
           "link": link, "mail_error": None}
    mail = share_mail.status(str(user))
    if not send:
        return out
    if not mail["can_send"]:
        out["mail_error"] = "No mail account is connected that can send, so copy the invite link and send it yourself."
        return out
    subject, body = invite_mail(sharer_name(user), title(kind, data), grant["role"], link, grant["expires"])
    try:
        await share_mail.send(str(user), grant["email"], subject, body, mail["from"])
    except share_mail.MailUnavailable:
        out["mail_error"] = "No mail account is connected that can send, so copy the invite link and send it yourself."
        return out
    except ValueError as error:
        out["mail_error"] = str(error)[:200]
        return out
    except Exception:  # noqa: BLE001 - a provider's own text can name hosts and addresses
        out["mail_error"] = "The email could not be sent. Copy the invite link and send it yourself."
        return out
    out.update(emailed=True, link=None, sent_from=mail["from"])
    share_store.audit("invite_sent", grant["id"], str(user), "emailed")
    return out
