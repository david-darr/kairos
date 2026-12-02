"""Per-tool modes for a connector (an MCP server record in core/integrations.py), set on Settings > Connectors
(feat/connectors-page, 2026-12-02): each tool is Allowed, Ask or Off.

- The default follows the read/write split the safety work put on connectors (core/brain.py's connector fence): a tool
  whose name opens with a looking verb (get, list, search, read, ...) is Allowed; anything else is Ask.
- Off: no model is offered the tool (it joins the held tools in integrations.hidden_tools) and a call is refused.
- Ask: every call asks the person, even with a saved "always allow" rule (permissions.decide's force_prompt).
- Allowed: a chat the person is in runs it without asking. It never widens anything else: a bot keeps its grants and
  approval level, a run nobody watches keeps its own gate (the Inbox), the kill switch still holds, and a turn that has
  read outside text asks again for any tool that is not plainly a read.

The modes live on the server's own record, so they are the account's own like the record (accounts.path).
"""
import re
from typing import Optional

from core import integrations

ALLOW, ASK, OFF = "allow", "ask", "off"
MODES = (ALLOW, ASK, OFF)
# The same read test as the scheduled-task connector fence: a name opening with one of these verbs is a read.
READ_RE = re.compile(r"^(get|list|search|read|download|fetch|find|query|view|lookup|look_up|describe|count|show)"
                     r"(?:[_-]|$)", re.I)


def is_read(tool: str) -> bool:
    return bool(READ_RE.search(str(tool or "")))


def default_mode(tool: str) -> str:
    return ALLOW if is_read(tool) else ASK


def mode_of(item: Optional[dict], tool: str) -> str:
    stored = ((item or {}).get("tool_modes") or {}).get(tool)
    return stored if stored in MODES else default_mode(tool)


def tool_rows(item: dict) -> list[dict]:
    """Every tool the server's last good check found, held ones included, each with its mode."""
    held = item.get("held_tools") or {}
    names = sorted(set(item.get("discovered_tools") or {}) | set(held))
    rows = []
    for name in names:
        found = (item.get("discovered_tools") or {}).get(name) or held.get(name) or {}
        rows.append({"name": name, "description": (found.get("description") or "")[:500],
                     "kind": "read" if is_read(name) else "write", "mode": mode_of(item, name),
                     "default": default_mode(name), "held": name in held})
    return rows


def _for_server(server: str, only_ids=None) -> Optional[dict]:
    for item in integrations._load().values():
        if (item.get("kind") == "mcp_server" and item.get("name") == server
                and (only_ids is None or item["id"] in only_ids)):
            return item
    return None


def mode_for(server: str, tool: str, only_ids=None) -> Optional[str]:
    """The mode of one tool of one of this account's connectors; None when the server is not one of them."""
    item = _for_server(server, only_ids)
    return mode_of(item, tool) if item else None


def claude_mode(tool_name: str, only_ids=None) -> Optional[str]:
    """The mode behind a Claude tool name (mcp__<server>__<tool>), for this account's connectors; None otherwise."""
    if not isinstance(tool_name, str) or not tool_name.startswith("mcp__"):
        return None
    for item in integrations._load().values():
        if item.get("kind") != "mcp_server" or (only_ids is not None and item["id"] not in only_ids):
            continue
        for tool in set(item.get("discovered_tools") or {}) | set(item.get("tool_modes") or {}):
            if integrations.claude_tool_name(item["name"], tool) == tool_name:
                return mode_of(item, tool)
    return None


def effective(mode: Optional[str], tool: str, tainted: bool = False) -> Optional[str]:
    """A turn that has read outside text asks again before a tool that is not plainly a read, even an Allowed one."""
    if mode == ALLOW and tainted and not is_read(tool):
        return ASK
    return mode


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
        if mode == default_mode(name):
            stored.pop(name, None)
        else:
            stored[name] = mode
    item["tool_modes"] = stored
    integrations.write_json_atomic(integrations.integrations_file(), data)
    return tool_rows(item)
