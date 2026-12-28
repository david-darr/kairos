"""Connector products: which product and account a tool call belongs to (feat/connector-accounts, 2026-12-03).

David: "within chats, whenever a connection like atlassian, google products, etc, are being used they should show up in
line with their logo similar to how chatgpt works". A chat shows a small chip for each connector tool a turn uses:
the product's mark, its name, the account, and what it did ("Atlassian - Northwind · Searched issues"). The chip is
built here, on the server, from the tool's name and (for Kairos's own tools) its arguments, so every model's turn
(Claude, Codex, API and local models) is described the same way.

Three kinds of product:
- An MCP connector on Settings > Connectors (core/integrations.py). One record is one account; several records of
  one product are its accounts (core/connector_accounts.py). The chip names the account when there is more than one.
- A claude.ai connector a Claude chat gets through its Claude sign-in (mcp__claude_ai_<Name>__<tool>).
- A built-in integration: Kairos's own tools that act on a connected account (Google Drive, Sheets, Forms, Calendar,
  the email tools). Another integration joins through `register_product` (the hook for feat/microsoft-accounts):

      from core import connector_products
      connector_products.register_product(
          "outlook", "Outlook", description="Mail, calendar and files from Microsoft 365",
          mark="microsoft", color="#0078D4", tools=("outlook_mail_list", "outlook_mail_send", ...),
          account_arg="account", resolve_account=lambda owner, requested, admin, tool: microsoft.resolve(owner, requested),
          accounts=lambda user: [{"id": a["id"], "label": a["email"]} for a in ...])

  `tools` are the registered tool names (core/tool_registry.py); `account_arg` names the argument that asks for an
  account; `resolve_account(owner, requested, admin, tool)` returns the label (an email address) of the account the
  call really uses for that owner, exactly as the tool resolves it, or None when it would not resolve (review N1: a
  chip names the account that acted, never the model's own argument; with no resolver the chip names no account);
  `accounts(user)` lists the owner's connected accounts for the + popup. Nothing here reads a token or decides access:
  it only names what a call already did.

Marks: `mark` is a key the UI draws (static/js/connectorMarks.js): a bundled logo when there is one, otherwise the
product's initial on its colour. An MCP server that sends its own icon in its server info (a data: image, checked in
core/mcp_client.py) is drawn with that instead. Nothing is loaded from another site.
"""
import json
import os
import re
import threading
from typing import Callable, Iterable, Optional

_LOCK = threading.Lock()
_PRODUCTS: dict[str, dict] = {}      # product id -> {id, name, description, mark, color, account_arg, accounts, builtin}
_TOOLS: dict[str, str] = {}          # built-in tool name -> product id

# Brand colours for the initial tile when no logo is bundled (colours, not artwork). Keys are catalog ids
# (core/mcp_catalog.json) and the built-in products below.
COLORS = {
    "atlassian": "#0052CC", "notion": "#191919", "linear": "#5E6AD2", "github": "#24292F", "gitlab": "#FC6D26",
    "sentry": "#362D59", "asana": "#F06A6A", "airtable": "#18BFFF", "canva": "#00C4CC", "figma": "#A259FF",
    "stripe": "#635BFF", "slack": "#4A154B", "monday": "#FF3D57", "clickup": "#7B68EE", "todoist": "#E44332",
    "intercom": "#1F8DED", "hugging_face": "#FFB000", "cloudflare": "#F38020", "vercel": "#111111", "netlify": "#00AD9F",
    "supabase": "#3ECF8E", "dropbox": "#0061FF", "miro": "#FFD02F", "paypal": "#003087", "square": "#3E4348",
    "datadog": "#632CA6", "webflow": "#146EF5", "calendly": "#006BFF", "zapier": "#FF4F00", "wordpress-com": "#21759B",
    "gmail": "#EA4335", "google_drive": "#1FA463", "google_calendar": "#4285F4", "google_sheets": "#0F9D58",
    "google_forms": "#7248B9", "email": "#6B7280", "microsoft-learn": "#0078D4", "telegram": "#26A5E4",
    "discord": "#5865F2", "signal": "#3A76F0", "matrix": "#0DBD8B", "mattermost": "#0058CC",
}
# Product names Claude uses for its claude.ai connectors, mapped to a product id here.
CLAUDE_AI = {"gmail": "gmail", "google drive": "google_drive", "google calendar": "google_calendar", "slack": "slack",
             "atlassian": "atlassian", "notion": "notion", "linear": "linear", "asana": "asana", "canva": "canva",
             "github": "github", "figma": "figma", "sentry": "sentry", "stripe": "stripe", "intercom": "intercom"}
CLAUDE_AI_ACCOUNT = "via Claude"
MAX_LABEL = 80


def register_product(product_id: str, name: str, *, description: str = "", mark: Optional[str] = None,
                     color: Optional[str] = None, tools: Iterable[str] = (), account_arg: Optional[str] = "account",
                     accounts: Optional[Callable] = None, resolve_account: Optional[Callable] = None) -> dict:
    """Register a built-in integration as a connector product (see the module docstring). Registering the same id again
    replaces it, so a module can call this at import without caring how often it is imported."""
    if not re.fullmatch(r"[a-z0-9][a-z0-9_.-]{0,40}", product_id or ""):
        raise ValueError("a product id is lowercase letters, digits, _ . or -")
    spec = {"id": product_id, "name": str(name)[:60], "description": str(description)[:120], "mark": mark or product_id,
            "color": color or COLORS.get(product_id) or "", "account_arg": account_arg, "accounts": accounts,
            "resolve_account": resolve_account, "builtin": True}
    with _LOCK:
        for tool, owner in list(_TOOLS.items()):
            if owner == product_id:
                del _TOOLS[tool]
        _PRODUCTS[product_id] = spec
        for tool in tools:
            _TOOLS[str(tool)] = product_id
    return spec


def product(product_id: str) -> Optional[dict]:
    return _PRODUCTS.get(product_id)


def builtin_products(user: Optional[str]) -> list[dict]:
    """Built-in products with the owner's connected accounts, for the + popup. A product whose account list cannot be
    read is shown with none rather than failing the list."""
    out, seen = [], set()
    for spec in list(_PRODUCTS.values()):
        if not spec.get("accounts"):
            continue
        try:
            accounts = [{"id": str(a.get("id", ""))[:64], "label": str(a.get("label") or a.get("id") or "")[:MAX_LABEL]}
                        for a in (spec["accounts"](user) or [])]
        except Exception:
            accounts = []
        key = (spec["name"], tuple(a["id"] for a in accounts))
        if not accounts or key in seen:
            continue
        seen.add(key)
        out.append({"id": spec["id"], "name": spec["name"], "description": spec["description"], "mark": spec["mark"],
                    "color": spec["color"], "accounts": accounts})
    return out


# -- the catalog's names, descriptions and ids (read once) ------------------------------------------------------------
_catalog_cache: Optional[list] = None


def catalog() -> list[dict]:
    global _catalog_cache
    if _catalog_cache is None:
        from core import integrations
        try:
            with open(integrations.CATALOG_FILE, encoding="utf-8") as f:
                servers = json.load(f)["servers"]
        except (OSError, ValueError, KeyError):
            servers = []
        _catalog_cache = [{**s, "url": integrations.CATALOG_MOVED.get(s.get("url"), s.get("url"))} for s in servers]
    from core import creative_move, integrations
    return [*_catalog_cache, integrations.HIGGSFIELD] if creative_move.moved() else _catalog_cache


def catalog_entry(url: Optional[str]) -> Optional[dict]:
    url = (url or "").rstrip("/")
    if not url:
        return None
    from core import integrations
    url = integrations.CATALOG_MOVED.get(url, url).rstrip("/")
    return next((s for s in catalog() if (s.get("url") or "").rstrip("/") == url), None)


# -- what a call did, in a few words -----------------------------------------------------------------------------------
_PAST = {"search": "Searched", "find": "Searched", "query": "Searched", "list": "Listed", "get": "Read", "read": "Read",
         "fetch": "Fetched", "view": "Read", "lookup": "Looked up", "create": "Created", "add": "Added", "new": "Created",
         "update": "Updated", "edit": "Edited", "set": "Set", "patch": "Updated", "delete": "Deleted", "remove": "Removed",
         "trash": "Trashed", "restore": "Restored", "send": "Sent", "draft": "Drafted", "reply": "Replied to",
         "share": "Shared", "upload": "Uploaded", "download": "Downloaded", "move": "Moved", "copy": "Copied",
         "rename": "Renamed", "append": "Appended to", "clear": "Cleared", "publish": "Published", "organize": "Organized",
         "comment": "Commented on", "transition": "Moved", "assign": "Assigned", "close": "Closed", "open": "Opened",
         "run": "Ran", "execute": "Ran", "check": "Checked", "describe": "Described", "summarize": "Summarized",
         "quick": "Added", "batch": "Changed", "values": "Read values of", "info": "Read details of",
         "permissions": "Read sharing of", "revoke": "Revoked", "revisions": "Read versions of", "star": "Starred",
         "unstar": "Unstarred", "responses": "Read responses of", "authorize": "Signed in to"}


def _words(text: str) -> list[str]:
    text = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", str(text or ""))
    return [w.lower() for w in re.split(r"[^A-Za-z0-9]+", text) if w]


def action_label(tool: str, args: Optional[dict] = None) -> str:
    """"searchJiraIssuesUsingJql" -> "Searched jira issues using jql"; a built-in tool's own action argument wins."""
    action = (args or {}).get("action") if isinstance(args, dict) else None
    words = _words(action) if isinstance(action, str) and action.strip() else _words(tool)
    if not words:
        return "Used a tool"
    if words[0] not in _PAST and len(words) > 1 and words[-1] in _PAST:   # "mail_send" reads as "Sent mail"
        words = [words[-1], *words[:-1]]
    verb = _PAST.get(words[0])
    text = " ".join([verb, *words[1:]]) if verb else "Used " + " ".join(words)
    return text[:1].upper() + text[1:48]


def _args(detail) -> dict:
    if isinstance(detail, dict):
        return detail
    try:
        value = json.loads(detail) if isinstance(detail, str) and detail.strip().startswith("{") else None
    except ValueError:
        value = None
    return value if isinstance(value, dict) else {}


def _resolved_account(spec: dict, tool: str, args: dict, owner: Optional[str], admin: bool) -> Optional[str]:
    """The account the call really uses, from the product's own resolver for this owner; None without one."""
    resolve = spec.get("resolve_account")
    key = spec.get("account_arg")
    requested = args.get(key) if key else None
    if not resolve or not owner or (requested is not None and not isinstance(requested, str)):
        return None
    try:
        label = resolve(owner, requested or None, admin, tool)
    except Exception:
        return None   # a name it does not know, or no account at all: the chip names none
    return str(label).strip()[:MAX_LABEL] if label else None


def _chip(product_id: str, name: str, mark: str, color: str, account: Optional[str], action: str,
          icon: Optional[str] = None, kind: str = "builtin") -> dict:
    out = {"product": product_id, "name": name[:60], "mark": mark, "color": color, "account": account,
           "action": action, "kind": kind}
    if icon:
        out["icon"] = icon
    return out


def _mcp_chip(server: str, tool: str) -> Optional[dict]:
    """A connector on Settings > Connectors, found by the server name in the tool's name (Claude Code's spelling)."""
    from core import connector_accounts, integrations
    for item in integrations._load().values():
        if item.get("kind") != "mcp_server":
            continue
        if re.sub(r"[^a-zA-Z0-9_-]", "_", item["name"]) != server:
            continue
        info = connector_accounts.describe(item)
        return _chip(info["product_id"], info["product"], info["mark"], info["color"],
                     info["account"] if info["accounts"] > 1 else None, action_label(tool),
                     icon=item.get("server_icon"), kind="mcp")
    return None


def chip_for(tool_name: Optional[str], detail=None, owner: Optional[str] = None, admin: bool = False) -> Optional[dict]:
    """The chip for one tool call, or None when it is not a connector's (a file read, a shell command, ...).
    `detail` is the call's input as the run timeline keeps it (JSON text, possibly clipped) or a dict. `owner` (the
    chat's owner, trusted state) lets a built-in product name the account the call really used."""
    name = str(tool_name or "")
    if not name:
        return None
    args = _args(detail)
    if name in ("kairos_tool_call", "mcp__hive_mind__kairos_tool_call"):   # the search bridge: the tool it called
        inner = args.get("name") or args.get("tool") or args.get("tool_name")
        if isinstance(inner, str) and inner and inner != name:
            return chip_for(inner, args.get("arguments") if isinstance(args.get("arguments"), dict) else None, owner, admin)
        return None
    if name == "shell" and "kairos_tool_call" in str(args.get("command") or ""):
        # Codex reaches connectors through Kairos's tool command (system_prompt.for_codex): the tool it named.
        command = str(args.get("command") or "")
        hit = re.search(r"kairos_tool_call\s+--name\s+['\"]?([A-Za-z0-9_.:-]+)", command)
        if not hit:
            return None
        inner = re.search(r"--args_json\s+'(\{.*?\})'", command)
        return chip_for(hit.group(1), inner.group(1) if inner else None, owner, admin)
    if name.startswith("mcp__"):
        server, _, tool = name[5:].partition("__")
        if not tool:
            return None
        if server == "hive_mind":
            return chip_for(tool, args, owner, admin)
        if server.startswith("claude_ai_"):
            label = server[len("claude_ai_"):].replace("_", " ").strip()
            pid = CLAUDE_AI.get(label.lower()) or re.sub(r"[^a-z0-9]+", "_", label.lower()).strip("_") or "connector"
            return _chip(pid, label or "Connector", pid, COLORS.get(pid, ""), CLAUDE_AI_ACCOUNT, action_label(tool),
                         kind="claude_ai")
        if server in ("kairos_apps",):
            return None
        found = _mcp_chip(server, tool)
        if found:
            return found
        label = re.sub(r"^plugin_", "", server).replace("_", " ").strip() or "Connector"
        return _chip("connector", label, "connector", "", None, action_label(tool), kind="mcp")
    pid = _TOOLS.get(name)
    if not pid:
        return None
    spec = _PRODUCTS[pid]
    # "outlook_mail_send" under product "outlook" reads as "mail send": the product's own prefix says nothing new.
    bare = name[len(pid) + 1:] if name.startswith(pid + "_") and len(name) > len(pid) + 1 else name
    chip = _chip(pid, spec["name"], spec["mark"], spec["color"], _resolved_account(spec, name, args, owner, admin),
                 action_label(bare, args))
    if pid == "email" and chip["account"] and re.search(r"@(gmail|googlemail)\.com$", chip["account"], re.I):
        chip.update({"product": "gmail", "name": "Gmail", "mark": "gmail", "color": COLORS["gmail"]})
    elif pid == "email" and chip["account"]:
        for brand in list(_EMAIL_BRANDS):   # a built-in mail provider names its own mailboxes (Outlook, 2026-12-03)
            try:
                found = brand(owner, chip["account"])
            except Exception:
                found = None
            if found:
                chip.update({k: found[k] for k in ("product", "name", "mark", "color") if k in found})
                break
    return chip


_EMAIL_BRANDS: list[Callable] = []


def register_email_brand(brand: Callable) -> None:
    """A built-in integration whose mailboxes the email tools also use (Microsoft 365's Outlook) says which of an owner's
    addresses are its own: brand(owner, address) -> {"product", "name", "mark", "color"} or None. Registered once."""
    if brand not in _EMAIL_BRANDS:
        _EMAIL_BRANDS.append(brand)


def called_tool(tool_name: Optional[str], detail=None) -> str:
    """The tool a step really called: the search bridge's inner one, the one Codex's command line named, or itself. A
    connector's keeps its whole name (mcp__<server>__<tool>), one of Kairos's own its bare one."""
    name, text = str(tool_name or ""), detail if isinstance(detail, str) else json.dumps(detail) if isinstance(detail, dict) else ""
    if name in ("kairos_tool_call", "mcp__hive_mind__kairos_tool_call"):
        args = _args(detail)
        inner = args.get("name") or args.get("tool") or args.get("tool_name")
        hit = None if inner else re.search(r'"(?:name|tool|tool_name)"\s*:\s*"([A-Za-z0-9_.:-]+)"', text)   # a clipped input
        inner = inner or (hit.group(1) if hit else "")
        return called_tool(inner) if isinstance(inner, str) and inner and inner != name else name
    if name == "shell" and "kairos_tool_call" in text:
        hit = re.search(r"kairos_tool_call\s+--name\s+['\"\\]*([A-Za-z0-9_.:-]+)", text)
        return called_tool(hit.group(1)) if hit else name
    return name.removeprefix("mcp__hive_mind__")


def chips_for_timeline(timeline: list[dict], owner: Optional[str] = None, admin: bool = False) -> list[dict]:
    """The chips a finished turn keeps on its reply: one per connector call, in order, each with the timeline time of its
    start (`at`, how the reply finds the call's detail in its run) and whether it worked. Names only; no output."""
    out = []
    for index, step in enumerate(timeline or []):
        if step.get("kind") != "tool_started":
            continue
        chip = chip_for(step.get("name"), step.get("detail"), owner, admin)
        if not chip:
            continue
        ok = next((s.get("ok") for s in timeline[index + 1:]
                   if s.get("kind") == "tool_finished" and s.get("name") == step.get("name")), None)
        out.append({**chip, "tool": str(step.get("name"))[:200], "at": step.get("at"), "ok": ok})
        if len(out) >= 60:
            break
    return out


# -- the built-in products Kairos ships --------------------------------------------------------------------------------
def _google_accounts(user):
    from core import google_workspace
    return [{"id": a["id"], "label": a.get("email") or a["id"]} for a in google_workspace.accounts_for(user)
            if not a.get("youtube_only")]


register_product("google", "Google", description="Drive, Sheets, Forms and Calendar", mark="google_drive",
                 color=COLORS["google_calendar"], accounts=_google_accounts)   # the + popup's row; its tools are below
def _google_account(owner, requested, admin, tool):
    """As core/google_chat_tools resolves it: the owner's own account, the calendar one for Calendar."""
    from core import google_workspace as google
    ident = google.resolve_own_account(owner, requested, calendar=tool == "google_calendar", admin=admin)
    return next((a.get("email") for a in google.accounts_for(owner) if a["id"] == ident), None) or ident


def _email_account(owner, requested, admin, tool):
    """As the email tools resolve it (core/email_read._pick, core/email_send.accounts)."""
    if tool == "list_email_accounts":
        return None
    if tool == "send_email":
        from core import email_send
        rows = [r for r in email_send.accounts(owner) if r["can_send"]]
        wanted = (requested or "").strip().lower()
        match = next((r for r in rows if r["email"].lower() == wanted), None) if wanted else (rows[0] if rows else None)
        return match["email"] if match else None
    from core import email_read
    return email_read._pick(owner, requested, kind="write" if tool in ("draft_email", "organize_email") else "read")["email"]


register_product("google_drive", "Google Drive", description="Files and folders in Google Drive", tools=("google_drive",),
                 resolve_account=_google_account)
register_product("google_sheets", "Google Sheets", description="Read and edit spreadsheets", tools=("google_sheets",),
                 resolve_account=_google_account)
register_product("google_forms", "Google Forms", description="Create forms and read responses", tools=("google_forms",),
                 resolve_account=_google_account)
register_product("google_calendar", "Google Calendar", description="Events in Google Calendar", tools=("google_calendar",),
                 resolve_account=_google_account)
register_product("email", "Email", description="Read, draft and send email", mark="email",
                 tools=("list_email_accounts", "list_email", "read_email", "read_email_attachment", "draft_email",
                        "organize_email", "send_email"), resolve_account=_email_account)
# Microsoft 365 registers itself through register_product (core/microsoft_connector.py, feat/microsoft-accounts).
from core import microsoft_connector  # noqa: E402,F401
