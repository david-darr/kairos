"""Microsoft 365 as a connector product with accounts, for the inline chat chip and the + menu's connector popup
(2026-12-03). The connector-accounts builder (feat/connector-accounts) is adding the shared "connector product +
account" hook in parallel; until it is merged, this small adapter holds what that hook needs, and register() hands it
over the moment a hook module exists. Nothing here reads or returns a token.

    product()                       -> {"id", "name", "logo", "description", "tools"}
    accounts(owner)                 -> [{"id", "label", "status"}]           the owner's own accounts only
    chip(tool, args, owner)         -> {"product", "name", "logo", "account", "action"} or None
"""
from __future__ import annotations

from typing import Optional

PRODUCT_ID = "microsoft"
LOGO = "/static/img/connectors/microsoft.svg"
TOOLS = {"microsoft_calendar": "Calendar", "microsoft_files": "OneDrive and SharePoint"}
EMAIL_TOOLS = ("list_email", "read_email", "read_email_attachment", "draft_email", "organize_email", "send_email")
_ACTIONS = {"list_calendars": "Listed calendars", "list_events": "Read events", "get": "Read an event",
            "create": "Created an event", "update": "Changed an event", "delete": "Deleted",
            "list": "Listed files", "shared": "Listed shared files", "search": "Searched files", "info": "Read file details",
            "read": "Read a file", "download": "Downloaded a file", "permissions": "Read sharing", "upload": "Uploaded a file",
            "create_folder": "Made a folder", "rename": "Renamed", "move": "Moved", "share": "Shared", "link": "Made a link",
            "unshare": "Removed a share"}
_EMAIL = {"list_email": "Searched mail", "read_email": "Read an email", "read_email_attachment": "Read an attachment",
          "draft_email": "Saved a draft", "organize_email": "Organised mail", "send_email": "Sent an email"}


def product() -> dict:
    return {"id": PRODUCT_ID, "name": "Microsoft 365", "logo": LOGO,
            "description": "Outlook mail, calendar, OneDrive and SharePoint", "tools": dict(TOOLS)}


def accounts(owner: Optional[str]) -> list[dict]:
    from core import microsoft_graph
    return [{"id": a["id"], "label": f"Microsoft 365 - {a.get('email')}",
             "status": "error" if a.get("error") else "connected"} for a in microsoft_graph.accounts_for(owner)]


def _is_outlook(address, owner) -> Optional[str]:
    from core import microsoft_graph
    wanted = str(address or "").strip().lower()
    for item in microsoft_graph.accounts_for(owner):
        if wanted and (item.get("email") or "").lower() == wanted:
            return item.get("email")
    return None


def chip(tool: str, args, owner: Optional[str]) -> Optional[dict]:
    """What the chat's inline chip shows for one call: the Microsoft calendar and files tools always, and an email tool
    when the mailbox it names is an Outlook one. The account shown is the one named, else the owner's default."""
    args = args if isinstance(args, dict) else {}
    from core import microsoft_graph
    if tool in TOOLS:
        action = _ACTIONS.get(str(args.get("action") or ""), "Used")
        try:
            account = microsoft_graph.label(microsoft_graph.resolve_account(owner, args.get("account")))
        except microsoft_graph.MicrosoftError:
            account = ""
    elif tool in EMAIL_TOOLS:
        account = _is_outlook(args.get("account") or args.get("from_account"), owner)
        if not account and not str(args.get("id") or args.get("reply_to") or "").startswith("m."):
            return None
        action = _EMAIL[tool]
    else:
        return None
    return {"product": PRODUCT_ID, "name": "Microsoft 365", "logo": LOGO, "account": account or "", "action": action}


def register() -> bool:
    """Hand the product to the shared connector hook when it exists (feat/connector-accounts). True when it did."""
    try:
        from core import connector_products   # noqa: F401 - added by the parallel builder; absent until merged
    except ImportError:
        return False
    hook = getattr(connector_products, "register_product", None)
    if not callable(hook):
        return False
    hook({**product(), "accounts": accounts, "chip": chip})
    return True
