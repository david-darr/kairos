"""Several accounts per connector (feat/connector-accounts, 2026-12-03).

David: "I want the functionality of adding multiple accounts for connections, as an example I want to be able to
access two of my Atlassian accounts".

One account is one MCP server record (core/integrations.py), so everything that is already per record is per account
with no new path: its own sign-in or token, its own tool modes (Allowed / Ask / Off, core/connector_modes.py), its own
pins and held tools, its own place in a chat's + > Connectors and a bot's Access, and the safety rules that judge a
record (kill switch, blocked recipients, unattended rules, untrusted fencing, the read/write split, the private-address
and DNS guard). Records live in the profile's own integrations file, so an account is never another profile's.

- Grouping. Records of one product are its accounts: an added account carries `connector` (the group key) and
  `connector_name`; a record from before has no such fields and its key is derived (the catalog id its address
  matches, else its address or command). Nothing is rewritten: an existing connection is "Account 1", untouched.
- Names. The first account keeps its server name, so its tools keep their plain names (mcp__Atlassian__search...).
  An added account's server is "<name>-<label>" (mcp__Atlassian-Northwind__search...), so the model always knows which
  account a tool acts on, and a saved "always allow" rule for one account never covers another. For the same reason
  there is no "make default": swapping names would hand one account's rules to the other.
- Labels. `account_label` is the name a person gives an account ("Northwind"); it can be renamed. The server name,
  and so the tool names, never change once added.
"""
import re
from typing import Optional

from core import integrations
from core.atomic_io import write_json_atomic

LABEL_RULE = re.compile(r"[A-Za-z0-9][A-Za-z0-9 ._@+-]{0,59}")   # a name or an email address; nothing else
FIRST_LABEL = "Account 1"


def _items(items=None) -> list[dict]:
    if items is None:
        items = integrations._load().values()
    return [i for i in items if i.get("kind") == "mcp_server"]


def connector_key(item: dict) -> str:
    """The group an MCP record belongs to (stable for records made before accounts existed)."""
    if item.get("connector"):
        return str(item["connector"])
    from core import connector_products
    from core.rea_integration import is_rea
    if is_rea(item):
        return "rea"
    if item.get("mcp_type") == "http":
        entry = connector_products.catalog_entry(item.get("url"))
        if entry:
            return "catalog:" + entry["id"]
        return "url:" + (item.get("url") or "").rstrip("/").lower()
    return "cmd:" + " ".join([item.get("command") or "", *(item.get("args") or [])])


def _slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", str(text or "").lower()).strip("_")[:40] or "connector"


def describe(item: dict, items=None) -> dict:
    """What the UI and the chat chips need to know about one record as an account of its connector."""
    from core import connector_products
    group = [i for i in _items(items) if connector_key(i) == connector_key(item)]
    entry = connector_products.catalog_entry(item.get("url")) if item.get("mcp_type") == "http" else None
    default = not item.get("added_account")
    product = item.get("connector_name") or (entry or {}).get("name") or item["name"]
    product_id = (entry or {}).get("id") or _slug(product)
    label = item.get("account_label") or (FIRST_LABEL if default else item["name"])
    many = len(group) > 1
    return {"key": connector_key(item), "product": product, "product_id": product_id,
            "description": (entry or {}).get("description") or "",
            "mark": product_id, "color": connector_products.COLORS.get(product_id, ""),
            "account": label, "accounts": len(group), "default": default,
            "display": f"{product} - {label}" if many or item.get("account_label") else item["name"]}


def groups(items=None) -> list[dict]:
    """Every connector with its accounts, the first account first, for the + popup and the Connectors page."""
    items = _items(items)
    out: dict[str, dict] = {}
    for item in items:
        info = describe(item, items)
        group = out.setdefault(info["key"], {k: info[k] for k in ("key", "product", "product_id", "description", "mark", "color")}
                               | {"accounts": []})
        from core.rea_integration import is_rea
        signed_in = bool((item.get("oauth") or {}).get("tokens"))
        state = (item.get("status") or {}).get("state")
        if item.get("auth") == "oauth" and not signed_in:
            state = "signed_out"
        group["accounts"].append({"id": item["id"], "label": info["account"], "display": info["display"],
                                  "default": info["default"], "name": item["name"], "enabled": item.get("enabled", True),
                                  "auth": item.get("auth") or ("key" if item.get("api_key_encrypted") else "none"),
                                  "state": state or "unchecked", "rea": is_rea(item), "opt_in": bool(item.get("chat_opt_in")),
                                  "icon": item.get("server_icon") or None})
    for group in out.values():
        group["accounts"].sort(key=lambda a: (not a["default"], a["label"].lower()))
    return sorted(out.values(), key=lambda g: g["product"].lower())


def clean_label(label, group: list[dict], self_id: Optional[str] = None) -> str:
    label = " ".join(str(label or "").split())
    if not LABEL_RULE.fullmatch(label):
        raise ValueError("Name the account in up to 60 letters, digits, spaces and . _ - @ +, such as Work or you@work.com.")
    taken = {(i.get("account_label") or (FIRST_LABEL if not i.get("added_account") else i["name"])).lower()
             for i in group if i["id"] != self_id}
    if label.lower() in taken:
        raise ValueError("This connector already has an account with that name.")
    return label


def _server_name(stem_from: str, label: str) -> str:
    """"Atlassian" + "Northwind" -> "Atlassian-Northwind": a server name (so a tool prefix) no other connector has, with no
    double underscore in Claude's spelling of it (connector_page.clean_name refuses one)."""
    from services import connector_page
    stem = re.sub(r"_+", "_", re.sub(r"[^A-Za-z0-9-]+", "_", stem_from)).strip("_-")[:24] or "Connector"
    tail = re.sub(r"[^A-Za-z0-9]+", "_", label.split("@")[0]).strip("_")[:14] or "account"
    name = f"{stem}-{tail}"
    for n in range(2, 50):
        try:
            return connector_page.clean_name(name)
        except ValueError:
            name = f"{stem}-{tail}{n}"
    raise ValueError("Choose another name for this account.")


def add_account(item_id: str, label, token: Optional[str] = None, header_name: Optional[str] = None) -> dict:
    """Add another account to the connector `item_id` belongs to: the same address and sign-in kind, with its own
    sign-in. Its token, headers and sign-in are never copied from another account; the app registration of an OAuth
    connector (its client id) is, since it names the app, not the person. Returns the new masked record; an OAuth one
    still needs signing in.

    - A local command (stdio) has no accounts: refused, so nothing is created or started (review S1). Its variables are
      what would tell two "accounts" apart, and a command must go through the import's review, never a copy.
    - The new account gets the first account's tool modes, so a tool turned Off there is Off here too (review S2).
    - It is not on in chats that use "every connector" (enabled_integration_ids None) until the person turns it on, in a
      chat's + > Connectors or for every chat with use_everywhere (chat_opt_in)."""
    data = integrations._load()
    base = data.get(item_id)
    if not base or base.get("kind") != "mcp_server":
        raise KeyError(item_id)
    from core.rea_integration import is_rea
    if is_rea(base):
        raise ValueError("REA runs on this computer and has no accounts.")
    if base.get("mcp_type") != "http":
        raise ValueError("A connector that runs a command on this computer has no accounts. "
                         "To use other details, add it again through Add > Tool server or the import.")
    group = [i for i in _items(data.values()) if connector_key(i) == connector_key(base)]
    label = clean_label(label, group)
    first = next((i for i in group if not i.get("added_account")), None)
    product = describe(first or base)["product"]
    # The plain-named first account names the rest; with it removed, the product does (review N3).
    name = _server_name(first["name"] if first else product, label)
    fields = {"name": name, "mcp_type": base["mcp_type"], "command": base.get("command"), "args": list(base.get("args") or []),
              "url": base.get("url"), "http_kind": base.get("http_kind") or "http",
              "call_timeout_minutes": base.get("call_timeout_minutes", integrations.DEFAULT_CALL_MINUTES),
              "result_budget": base.get("result_budget", integrations.DEFAULT_RESULT_BUDGET),
              "origin": base.get("origin") or "added", "enabled": True}
    oauth = base.get("auth") == "oauth"
    if oauth:
        fields["auth"] = "oauth"
    elif base["mcp_type"] == "http" and (base.get("api_key_encrypted") or base.get("headers_encrypted")):
        # A token connector: this account brings its own token, in the header the first account uses.
        from services import connector_page
        header = header_name or next(iter(sorted(base.get("headers_encrypted") or {})), None) or "Authorization"
        key, headers = connector_page.clean_token(token, header)
        fields["api_key"], fields["headers"] = key, headers
    elif token:
        raise ValueError("This connector does not sign in with a token.")
    saved = integrations.save_mcp_config(fields)
    data = integrations._load()
    record = data[saved["id"]]
    key = connector_key(base)
    record.update({"connector": key, "connector_name": product, "account_label": label, "added_account": True,
                   "chat_opt_in": True, "tool_modes": dict((first or base).get("tool_modes") or {})})
    if first is not None and "connector" not in data.get(first["id"], {}):
        # Kept on the first account too, so a later catalog change cannot split the group (review N4). Its name, tools and
        # sign-in are untouched.
        data[first["id"]]["connector"] = key
    if oauth and base.get("oauth_client"):
        record["oauth_client"] = dict(base["oauth_client"])
    write_json_atomic(integrations.integrations_file(), data)
    return integrations.get_integration_masked(saved["id"])


def rename_account(item_id: str, label) -> dict:
    """Rename an account (its label only: the server and tool names stay)."""
    data = integrations._load()
    item = data.get(item_id)
    if not item or item.get("kind") != "mcp_server":
        raise KeyError(item_id)
    group = [i for i in _items(data.values()) if connector_key(i) == connector_key(item)]
    item["account_label"] = clean_label(label, group, item_id)
    write_json_atomic(integrations.integrations_file(), data)
    return integrations.get_integration_masked(item_id)


def use_everywhere(item_id: str) -> dict:
    """An added account becomes like any connector: on in every chat that has not narrowed its connectors."""
    data = integrations._load()
    item = data.get(item_id)
    if not item or item.get("kind") != "mcp_server":
        raise KeyError(item_id)
    item.pop("chat_opt_in", None)
    write_json_atomic(integrations.integrations_file(), data)
    return integrations.get_integration_masked(item_id)


def tool_prefix(item: dict) -> str:
    return integrations.claude_tool_name(item["name"], "")


def prompt_note(integration_ids=None) -> str:
    """A line for the model when a chat can reach a connector through more than one account: which tool prefix is which
    account. Empty when every connector has one account (the usual case, so most prompts do not change)."""
    from core.rea_integration import is_rea
    items = [i for i in _items() if i.get("enabled", True) and not is_rea(i)
             and (integration_ids is None and not i.get("chat_opt_in") or integration_ids is not None and i["id"] in integration_ids)]
    lines = []
    for group in groups(items):
        if len(group["accounts"]) < 2:
            continue
        parts = [f'{integrations.claude_tool_name(a["name"], "")}* = "{a["label"]}"{" (default)" if a["default"] else ""}'
                 for a in group["accounts"]]
        lines.append(f'- {group["product"]}: ' + "; ".join(parts))
    if not lines:
        return ""
    return ("\n\nSome connectors are signed in with more than one account. Each account has its own tools, named by "
            "this prefix:\n" + "\n".join(lines) + "\nUse the account the person names. If it is unclear which account "
            "they mean, ask before acting.")


def account_tag(server_name: str) -> str:
    """"[Atlassian account: Northwind] " for an added account's tool descriptions (API and local models); '' otherwise."""
    for item in _items():
        if item["name"] == server_name and item.get("added_account"):
            info = describe(item)
            return f"[{info['product']} account: {info['account']}] "
    return ""
