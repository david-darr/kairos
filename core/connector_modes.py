"""Per-tool modes for a connector (an MCP server record in core/integrations.py), set on Settings > Connectors
(feat/connectors-page, 2026-12-02): each tool is Allowed, Ask or Off.

- Which tools only read. The server's own MCP annotations win when it gave them: destructiveHint true or
  readOnlyHint false is a change; readOnlyHint true is a read. Without them, the name decides, with the read test the
  scheduled-task connector fence uses (core/brain.py imports plain_read from here): a name opening with a looking verb.
  query, fetch and download are not plain reads (a database "query" can run any SQL, "fetch" requests any address,
  "download" writes files), and neither is a tool the server marks openWorldHint (it reaches outside the server).
- The default: a plain read is Allowed; anything else is Ask.
- Off: no model is offered the tool (integrations.hidden_tools) and a call is refused.
- Ask: every call asks the person, even with a saved "always allow" rule (permissions.decide's force_prompt).
- Allowed: a chat the person is in runs it without asking. It never widens anything else: a bot keeps its grants and
  approval level, a run nobody watches keeps its own gate (the Inbox), and the kill switch still holds. Once the turn
  has read outside text, Allowed asks again for any tool that is not a plain read, reaches outside the server, or
  takes free text or an address (an injected instruction could carry data out through it) (review S2).

The modes live on the server's own record, so they are the account's own like the record (accounts.path).
"""
import re
from typing import Optional

from core import integrations

ALLOW, ASK, OFF = "allow", "ask", "off"
MODES = (ALLOW, ASK, OFF)
READ_RE = re.compile(r"^(get|list|search|read|download|fetch|find|query|view|lookup|look_up|describe|count|show)"
                     r"(?:[_-]|$)", re.I)
RISKY_RE = re.compile(r"^(download|fetch|query)(?:[_-]|$)", re.I)
# Argument names that carry free text or an address a model could fill with anything it read.
FREE_TEXT = re.compile(r"(?i)^(q|query|search|text|prompt|message|body|content|sql|statement|command|cmd|code|script|expression|"
                       r"url|uri|link|href|address|endpoint|webhook|to|recipients?|email)$")


def plain_read(tool: str) -> bool:
    """A name that only reads, by the name alone: a looking verb, and not query, fetch or download."""
    name = str(tool or "")
    return bool(READ_RE.search(name)) and not RISKY_RE.search(name)


def is_read(tool: str) -> bool:
    return plain_read(tool)


def hints_of(tool: dict, watched: Optional[bool] = None) -> dict:
    """What a check keeps about one tool: the server's annotations and whether it takes free text or an address. `watched`:
    `app_spend.watches()`, from a caller that goes through a whole list, so that the settings are read once for it."""
    props = ((tool.get("schema") or {}).get("properties") or {}) if isinstance(tool.get("schema"), dict) else {}
    free = any(FREE_TEXT.match(str(name)) or (isinstance(spec, dict) and spec.get("format") in ("uri", "url", "email"))
               for name, spec in props.items())
    out = {"free_text": free}
    for key in ("read_only", "destructive", "open_world"):
        if isinstance(tool.get(key), bool):
            out[key] = tool[key]
    from core import app_spend
    return {**out, **app_spend.more_hints(tool)} if (app_spend.watches() if watched is None else watched) else out


def _hints(item: Optional[dict], tool: str) -> dict:
    hints = dict(((item or {}).get("tool_hints") or {}).get(tool) or {})
    if "read_only" not in hints and isinstance(((item or {}).get("tool_read_only") or {}).get(tool), bool):
        hints["read_only"] = item["tool_read_only"][tool]
    return hints


def kind_of(item: Optional[dict], tool: str) -> str:
    hints = _hints(item, tool)
    if hints.get("destructive") is True or hints.get("read_only") is False:
        return "write"
    if hints.get("read_only") is True:
        return "read"
    return "read" if READ_RE.search(str(tool or "")) else "write"


def _risky(item: Optional[dict], tool: str) -> bool:
    """A read that is not plain: query/fetch/download, or a tool the server says reaches outside itself."""
    return bool(RISKY_RE.search(str(tool or ""))) or _hints(item, tool).get("open_world") is True


def default_mode(tool: str, item: Optional[dict] = None) -> str:
    from core import app_spend      # a tool its server calls a read although it shares, deletes or spends asks like any change
    return ALLOW if kind_of(item, tool) == "read" and not _risky(item, tool) and not app_spend.asks_first(item, tool) else ASK


def mode_of(item: Optional[dict], tool: str) -> str:
    if (item or {}).get("carried_in"):
        from core import creative_move
        if not creative_move.moved():
            return OFF          # its switch went off while Kairos runs: nothing of it is called before the next start brings it back
    stored = ((item or {}).get("tool_modes") or {}).get(tool)
    return stored if stored in MODES else default_mode(tool, item)


def named_mode(item: Optional[dict], tool: str, arguments) -> Optional[str]:
    """What the person set for the tool that a call names, when `tool` carries out others by name (Atlassian's `executeRead`): ASK or
    OFF, None when nothing of theirs applies. Only ever stricter: an Allowed of the named tool gives this one nothing. A name that
    cannot be read, or that names yet another such tool, asks as soon as any tool of the app has an Ask or Off of theirs."""
    from core import app_spend
    if not app_spend.names_another(item, tool):
        return None
    kept = [(app_spend._bare(name), mode) for name, mode in (item.get("tool_modes") or {}).items()
            if mode in (ASK, OFF) and not app_spend.names_another(item, name)]
    if not kept:
        return None
    said = app_spend.named_in(arguments)
    if not said or any(one.startswith("execute") for one in said):
        return ASK
    found = {mode for one, mode in kept if one in said}
    return OFF if OFF in found else ASK if found else None


def stricter(one: Optional[str], other: Optional[str]) -> Optional[str]:
    """The stricter of two modes: what the person set while a question waited may only tighten it."""
    return max(one, other, key=(None, ALLOW, ASK, OFF).index)


def effective_for(item: Optional[dict], tool: str, tainted: bool = False, arguments=None) -> str:
    """The mode that applies to a call now: once the turn read outside text, Allowed asks again unless the tool is a
    plain read that takes no free text or address. `arguments`: the call's own, for a tool that names another one in them."""
    mode = mode_of(item, tool)
    named = named_mode(item, tool, arguments) if arguments is not None and mode != OFF else None
    if named:
        return named
    if mode == ALLOW and tainted and (kind_of(item, tool) != "read" or _risky(item, tool) or _hints(item, tool).get("free_text")):
        return ASK
    return mode


def effective(mode: Optional[str], tool: str, tainted: bool = False) -> Optional[str]:
    """For a tool Kairos holds no record of (only its name): Allowed asks again in a tainted turn unless a plain read."""
    if mode == ALLOW and tainted and not plain_read(tool):
        return ASK
    return mode


def sends_or_removes(tool: str) -> bool:
    """A tool whose name sends, shares, posts or deletes (core/bot_policy.py's word lists). Allowed never lets one of
    these run in a scheduled task nobody watches (task_connectors_unattended): it still asks."""
    from core import bot_policy, bot_tool_catalog
    words = bot_tool_catalog.tokens(str(tool or ""))
    return any(w in bot_policy.SEND_TOKENS or w in bot_policy.DESTRUCTIVE_TOKENS for w in words)


def tool_rows(item: dict) -> list[dict]:
    """Every tool the server's last good check found, held ones included, each with its mode."""
    held = item.get("held_tools") or {}
    from core import app_spend
    asks = app_spend.enabled()
    if asks:        # whether the app counts credits is one answer for all of its tools
        item = {**item, "counts_credits": app_spend.counts_credits(item), "counts_rule": app_spend.COUNTS_RULE, "says_costs": app_spend.speaks_of_cost(item)}
    names = sorted(set(item.get("discovered_tools") or {}) | set(held))
    rows = []
    for name in names:
        found = (item.get("discovered_tools") or {}).get(name) or held.get(name) or {}
        kind = kind_of(item, name)
        rows.append({"name": name, "description": (found.get("description") or "")[:500],
                     "kind": kind, "risky": kind == "read" and _risky(item, name), "mode": mode_of(item, name),
                     "default": default_mode(name, item), "held": name in held,
                     # Paid for: it asks each time with the price, whatever the mode (core/app_spend.py).
                     **({"spends": True} if asks and app_spend.spends(item, name) else {})})
    return rows


def _for_server(server: str, only_ids=None) -> Optional[dict]:
    for item in integrations._load().values():
        if (item.get("kind") == "mcp_server" and item.get("name") == server
                and (only_ids is None or item["id"] in only_ids)):
            return item
    return None


def mode_for(server: str, tool: str, only_ids=None, tainted: bool = False, arguments=None) -> Optional[str]:
    """The mode that applies to one tool of one of this account's connectors; None when it is not one of them."""
    item = _for_server(server, only_ids)
    return effective_for(item, tool, tainted, arguments) if item else None


def claude_mode(tool_name: str, only_ids=None, tainted: bool = False, arguments=None, handed=None) -> Optional[str]:
    """The mode behind a Claude tool name (mcp__<server>__<tool>), for this account's connectors; None otherwise. Every tool of a
    connector that is switched off is off, and so is a tool that waits for the person's look (`held_tools`): a session that is
    running still holds them, or its server joined late. `handed`: the servers Kairos gave that
    session; one it did not give is the person's own of the same name, which a connector that is off here says nothing about."""
    if not isinstance(tool_name, str) or not tool_name.startswith("mcp__"):
        return None
    off = None
    for item in integrations._load().values():
        if item.get("kind") != "mcp_server" or (only_ids is not None and item["id"] not in only_ids):
            continue
        held = item.get("held_tools") or {}
        for tool in set(item.get("discovered_tools") or {}) | set(item.get("tool_modes") or {}) | set(held):
            if integrations.claude_tool_name(item["name"], tool) == tool_name:
                if item.get("enabled", True):
                    return OFF if tool in held else effective_for(item, tool, tainted, arguments)
                if handed is None or item["name"] in handed:
                    off = OFF
    return off


def off_tools(only_ids=None) -> dict[str, set]:
    """Tool names turned Off, by server name, for the servers a chat may use."""
    out = {}
    for item in integrations._load().values():
        if item.get("kind") != "mcp_server" or (only_ids is not None and item["id"] not in only_ids):
            continue
        off = {name for name, mode in (item.get("tool_modes") or {}).items() if mode == OFF}
        if off:
            out[item["name"]] = off
    return out


def set_modes(item_id: str, modes: dict) -> list[dict]:
    """Set some tools' modes. A tool must be one the server's checks found; a mode equal to the default is not stored."""
    if not isinstance(modes, dict) or not modes:
        raise ValueError("Choose a mode for at least one tool.")
    data = integrations._load()
    item = data.get(item_id)
    if item is None or item.get("kind") != "mcp_server":
        raise KeyError(item_id)
    known = set(item.get("discovered_tools") or {}) | set(item.get("held_tools") or {})
    stored = dict(item.get("tool_modes") or {})
    for name, mode in modes.items():
        if mode not in MODES:
            raise ValueError("A tool's mode is allow, ask or off.")
        if name not in known:
            raise ValueError(f"{name} is not one of this connector's tools. Refresh its tools first.")
        if mode == default_mode(name, item):
            stored.pop(name, None)
        else:
            stored[name] = mode
    item["tool_modes"] = stored
    integrations._save(data)
    return tool_rows(item)
