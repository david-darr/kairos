"""Safety controls an account owner holds over unattended work (Chris's list, item 41, 2026-12-02).

Two controls, both checked in code, never left to a model:

- The blocked-recipient list. Exact addresses ("ann@example.com") and whole domains ("@example.com", which also
  covers its subdomains). Every model-made send and draft checks it (core/email_send.py, core/email_write.py), so
  it holds for every provider and every model. A blocked send fails with a plain message and is written to the
  permission audit.
- The kill switch. One per account, plus an admin's switch for every account on this install. While either is on,
  no task, card, goal, routine or bot run starts (core/task_scheduler.py, services/agent_service.run), running ones
  are stopped when it is turned on, waiting approvals are denied, and every send or other outside action is held
  (core/tool_registry.call, core/permissions.decide, core/brain.py's tool hook, core/email_send.send).

Per-account settings live in the account's own folder; the all-accounts switch and the org-wide list live in the
data folder and only an admin changes them (routes/safety_routes.py).
"""
from __future__ import annotations

import os
import re
import threading
import time
from typing import Iterable, Optional

from core.atomic_io import read_json, write_json_atomic

ACCOUNT_FILE = "safety_controls.json"
GLOBAL_FILE = "safety_global.json"
MAX_ENTRIES = 500
_lock = threading.RLock()
_ADDRESS = re.compile(r"[^\s@<>,;\"']+@[^\s@<>,;\"']+\.[^\s@<>,;\"']+")
_DOMAIN = re.compile(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}")

HALT_MESSAGE = ("The kill switch is on, so Kairos is holding this. Turn it off in Settings > Safety (or on Home) "
                "to let bots, tasks and sends go again.")


class Blocked(ValueError):
    """A recipient on a blocked-recipient list."""


# -- storage -------------------------------------------------------------------------------------------------

def _account_path(account_id: Optional[str] = None) -> str:
    from core import accounts
    return os.path.join(accounts.account_dir(account_id), ACCOUNT_FILE)


def _global_path() -> str:
    from core.constants import DATA_DIR
    return os.path.join(DATA_DIR, GLOBAL_FILE)


def _read(path: str) -> dict:
    data = read_json(path, {})
    data = data if isinstance(data, dict) else {}
    data.setdefault("blocked", [])
    data.setdefault("halt", None)
    return data


def _account(account_id: Optional[str] = None) -> dict:
    return _read(_account_path(account_id))


def _global() -> dict:
    return _read(_global_path())


def _account_for(user: Optional[str]) -> Optional[str]:
    from core import accounts
    if user:
        found = accounts.account_for_user(user)
        if found:
            return found
    try:
        return accounts.effective_account()
    except accounts.NoAccount:
        return None


# -- the blocked-recipient list ------------------------------------------------------------------------------

def normalize_entry(raw) -> str:
    """One list entry: an exact address, or a whole domain written "@example.com" or "example.com"."""
    if not isinstance(raw, str):
        raise ValueError("Each entry is an address or a domain.")
    value = raw.strip().lower().strip(",;")
    if value.startswith("*@"):
        value = value[1:]
    if "@" in value and not value.startswith("@"):
        if not _ADDRESS.fullmatch(value) or len(value) > 254:
            raise ValueError(f"'{raw.strip()[:80]}' is not an email address or a domain.")
        return value
    domain = value.removeprefix("@").removeprefix("*.")
    if not _DOMAIN.fullmatch(domain) or len(domain) > 253:
        raise ValueError(f"'{raw.strip()[:80]}' is not an email address or a domain.")
    return "@" + domain


def normalize_list(entries) -> list[str]:
    if not isinstance(entries, list):
        raise ValueError("The list is a list of addresses and domains.")
    cleaned: list[str] = []
    for raw in entries:
        if isinstance(raw, str) and not raw.strip():
            continue
        entry = normalize_entry(raw)
        if entry not in cleaned:
            cleaned.append(entry)
    if len(cleaned) > MAX_ENTRIES:
        raise ValueError(f"Keep the list to {MAX_ENTRIES} entries.")
    return cleaned


def blocked_lists(user: Optional[str] = None) -> dict:
    return {"account": list(_account(_account_for(user))["blocked"]), "all": list(_global()["blocked"])}


def set_blocked(entries, *, scope: str = "account", by: str = "") -> list[str]:
    cleaned = normalize_list(entries)
    with _lock:
        path = _global_path() if scope == "all" else _account_path()
        data = _read(path)
        data["blocked"] = cleaned
        write_json_atomic(path, data)
    _audit({"decision": "blocked_list_changed", "scope": scope, "count": len(cleaned), "by": by})
    return cleaned


def _matches(entry: str, address: str) -> bool:
    if entry.startswith("@"):
        domain = address.rsplit("@", 1)[-1]
        return domain == entry[1:] or domain.endswith("." + entry[1:])
    return address == entry


def blocked_entry(address: str, user: Optional[str] = None) -> Optional[str]:
    """The list entry that blocks this address, or None."""
    address = (address or "").strip().lower()
    if "@" not in address:
        return None
    for entry in list(_account(_account_for(user))["blocked"]) + list(_global()["blocked"]):
        if _matches(entry, address):
            return entry
    return None


def check_recipients(addresses: Iterable[str], *, user: Optional[str] = None, what: str = "send") -> None:
    """Raise Blocked when any recipient is on the account's or the org-wide list; the refusal is audited."""
    for address in addresses or []:
        entry = blocked_entry(address, user)
        if entry:
            kind = "the domain " + entry[1:] if entry.startswith("@") else entry
            _audit({"decision": "blocked_recipient", "tool": what, "content": address.lower(), "entry": entry,
                    "by": user or ""})
            raise Blocked(f"{address} is on the blocked-recipient list ({kind}), so nothing was {_past(what)}. "
                          "The account owner can change the list in Settings > Safety.")


def _past(what: str) -> str:
    return {"draft": "drafted", "send": "sent"}.get(what, "sent")


# -- the kill switch ----------------------------------------------------------------------------------------

def halt_state(user: Optional[str] = None) -> dict:
    return {"account": _account(_account_for(user))["halt"], "all": _global()["halt"]}


def halted(user: Optional[str] = None) -> Optional[str]:
    """Why work is held right now (the account's switch or the all-accounts one), or None when nothing is held.
    Never raises: a store that cannot be read holds nothing rather than breaking every run."""
    try:
        state = halt_state(user)
    except Exception:
        return None
    if (state["all"] or {}).get("on"):
        return "An admin turned on the kill switch for every account. " + HALT_MESSAGE
    if (state["account"] or {}).get("on"):
        return HALT_MESSAGE
    return None


def set_halt(on: bool, *, scope: str = "account", by: str = "") -> dict:
    record = {"on": True, "at": time.time(), "by": by} if on else None
    with _lock:
        path = _global_path() if scope == "all" else _account_path()
        data = _read(path)
        data["halt"] = record
        write_json_atomic(path, data)
    _audit({"decision": "kill_switch_on" if on else "kill_switch_off", "scope": scope, "by": by})
    stopped = _stop_held_work(scope, by) if on else {"stopped": 0, "denied": 0}
    try:
        from core import events
        events.emit("safety.kill_switch", ("Kill switch on: bots, tasks and sends are held." if on else
                                           "Kill switch off: bots, tasks and sends may go again.")
                    + (" (every account)" if scope == "all" else ""), level="warning" if on else "info")
    except Exception:
        pass
    return {**halt_state(), **stopped}


def _stop_held_work(scope: str, by: str) -> dict:
    """Turning the switch on stops what is running now: every task, card, goal and routine run (of this account, or
    of every account), and every approval or question still waiting for this person (all of them for "all")."""
    stopped = denied = 0
    try:
        from core import permissions, task_scheduler
        from services.task_service import task_service
        for task_id in list(task_scheduler._running):
            if scope == "all" or task_service.get_task(task_id) is not None:
                stopped += bool(task_scheduler.stop_run(task_id))
        denied = permissions.cancel_pending(lambda meta: scope == "all" or (bool(by) and meta.get("owner") == by),
                                            "The kill switch was turned on, so this did not run.")
    except Exception:
        import logging
        logging.getLogger(__name__).exception("the kill switch could not stop every run")
    return {"stopped": stopped, "denied": denied}


# What the kill switch holds besides Kairos's own outside tools (the registry checks their effect itself).
HELD_NATIVE = frozenset({"Bash", "PowerShell"})


def held_tool(tool: str, *, unattended: bool) -> bool:
    """Whether a Claude tool call is an outside action the kill switch holds: any connector or MCP tool other than
    Kairos's own (judged by the registry), and, in a run nobody is watching, the shell."""
    if tool.startswith("mcp__"):
        return not tool.startswith("mcp__hive_mind__")
    return unattended and tool in HELD_NATIVE


def _audit(entry: dict) -> None:
    try:
        from core import permissions
        permissions.record_event({"source": "safety", **entry})
    except Exception:
        pass
