"""Microsoft 365 as connector products (2026-12-03), through core/connector_products.py's register_product (the hook
feat/connector-accounts added): the chat's inline chips name the product, the account that really acted and what it
did, and the + menu's Connectors popover lists the owner's Microsoft accounts. Imported by core/connector_products.py.

- "microsoft": the + popover's row, with the owner's accounts (no tools of its own).
- "microsoft_calendar" (Outlook Calendar) and "microsoft_files" (OneDrive and SharePoint): the two tools, each chip
  naming the account exactly as core/microsoft_chat_tools.py resolves it for that owner (never the model's argument).
- Outlook mail goes through the shared email tools (product "email"); register_email_brand makes a chip for an Outlook
  mailbox read "Outlook" with the Microsoft mark, as a Gmail one reads "Gmail".
Nothing here reads a token or decides access.
"""
from __future__ import annotations

from typing import Optional

from core import connector_products

COLOR = "#0078D4"
TOOLS = {"microsoft_calendar": ("Outlook Calendar", "Events in Outlook calendars", "calendar_read"),
         "microsoft_files": ("OneDrive and SharePoint", "Files in OneDrive and SharePoint", "files_read")}


def accounts(user: Optional[str]) -> list[dict]:
    """The owner's own Microsoft accounts for the + popover; never a token."""
    from core import microsoft_graph
    return [{"id": a["id"], "label": a.get("email") or a["id"]} for a in microsoft_graph.accounts_for(user)]


def resolve(owner, requested, admin, tool) -> Optional[str]:
    """The address of the account the call really uses, as the tool resolves it; None when it would not resolve."""
    from core import microsoft_graph
    capability = TOOLS.get(tool, (None, None, None))[2]
    ident = microsoft_graph.resolve_account(owner, requested, capability)
    return microsoft_graph.label(ident)


def outlook_mailbox(owner, address) -> Optional[dict]:
    """An email tool's chip for an Outlook mailbox of this owner reads "Outlook"."""
    from core import microsoft_graph
    wanted = str(address or "").strip().lower()
    if wanted and any((a.get("email") or "").lower() == wanted for a in microsoft_graph.accounts_for(owner)):
        return {"product": "outlook", "name": "Outlook", "mark": "microsoft", "color": COLOR}
    return None


def register() -> None:
    connector_products.register_product("microsoft", "Microsoft 365", description="Outlook mail, calendar, OneDrive and SharePoint",
                                        mark="microsoft", color=COLOR, accounts=accounts)
    for tool, (name, description, _capability) in TOOLS.items():
        connector_products.register_product(tool, name, description=description, mark="microsoft", color=COLOR,
                                            tools=(tool,), resolve_account=resolve)
    connector_products.register_email_brand(outlook_mailbox)


register()
