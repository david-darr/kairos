"""Safety controls an account owner holds over unattended work (field-report list, item 41, 2026-12-02).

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
import unicodedata
from typing import Iterable, Optional

from core.atomic_io import write_json_atomic

ACCOUNT_FILE = "safety_controls.json"
GLOBAL_FILE = "safety_global.json"
MAX_ENTRIES = 500
_lock = threading.RLock()
# Any dotted host name, as loose as the send path's own address check (a one-letter top level passes there too).
_HOST = re.compile(r"(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")

UNREADABLE = "unreadable"
HALT_MESSAGE = ("The kill switch is on, so Kairos is holding this. Turn it off in Settings > Safety (or on Home) "
                "to let bots, tasks and sends go again.")


class Blocked(ValueError):
    """A recipient on a blocked-recipient list."""


class SafetyFileBusy(ValueError):
    """The safety file could not be opened for a save; nothing was changed (routes answer 503)."""


MAX_RECIPIENTS = 200   # one recipient field holds at most this many; more is refused, never partly checked


# -- storage -------------------------------------------------------------------------------------------------

def _account_path(account_id: Optional[str] = None) -> str:
    from core import accounts
    return os.path.join(accounts.account_dir(account_id), ACCOUNT_FILE)


def _global_path() -> str:
    from core.constants import DATA_DIR
    return os.path.join(DATA_DIR, GLOBAL_FILE)


_cache: dict[str, tuple] = {}   # path -> (mtime_ns, size, data): read once per change, not on every tool call (N6)


class Unreadable(Exception):
    """A safety file that is there but cannot be read, even after a short retry."""


READ_TRIES = 4
READ_RETRY_SECONDS = 0.05


def _load(path: str) -> dict:
    """The store as saved, or an empty one when absent. Raises Unreadable when the file is there but cannot be read.
    A read that fails is tried again briefly first: Windows can refuse a read for a moment while another save replaces
    the file (fix pass 2, N1 follow-up). Saves are atomic (core/atomic_io.write_json_atomic: temp file, then replace)."""
    import copy
    import json
    problem = None
    for attempt in range(READ_TRIES):
        try:
            stat = os.stat(path)
        except FileNotFoundError:
            return {"blocked": [], "halt": None}
        except OSError as error:
            problem = error
        else:
            key = (stat.st_mtime_ns, stat.st_size)
            cached = _cache.get(path)
            if cached and cached[0] == key:
                return copy.deepcopy(cached[1])
            try:
                with open(path, encoding="utf-8-sig") as handle:
                    data = json.load(handle)
                if not isinstance(data, dict):
                    raise ValueError("not an object")
                data.setdefault("blocked", [])
                data.setdefault("halt", None)
                _cache[path] = (key, copy.deepcopy(data))
                return data
            except FileNotFoundError:
                return {"blocked": [], "halt": None}
            except (OSError, ValueError) as error:
                problem = error
        if attempt + 1 < READ_TRIES:
            time.sleep(READ_RETRY_SECONDS)
    raise Unreadable(str(problem))


def _read(path: str) -> dict:
    """For checking: an unreadable file fails CLOSED (review N1): the switch reads as on, so a broken safety file never
    quietly lets everything go."""
    try:
        return _load(path)
    except Unreadable as problem:
        import logging
        logging.getLogger(__name__).error("safety settings %s could not be read (%s); holding work until fixed", path,
                                          problem)
        return {"blocked": [], "halt": {"on": True, "at": time.time(), "by": "", "unreadable": True}}


def _read_for_save(path: str) -> dict:
    """For a save: the stored settings, never the fail-closed stand-in, so changing one setting never rewrites the other
    (fix pass 2: turning the switch off used to save an empty blocked list over an unreadable file). A file that cannot
    be parsed is copied aside first and its list entries are recovered from the text; a file that cannot be opened at
    all is not touched, and the save says so."""
    try:
        return _load(path)
    except Unreadable:
        pass
    try:
        with open(path, encoding="utf-8-sig", errors="replace") as handle:
            text = handle.read()
    except OSError as problem:
        raise SafetyFileBusy(f"Kairos could not open its safety settings ({problem}), so nothing was changed. "
                             "Try again in a moment.") from None
    import shutil
    try:
        shutil.copy2(path, f"{path}.unreadable-{time.strftime('%Y%m%d-%H%M%S')}")
    except OSError:
        pass
    recovered = []
    section = text.split('"halt"', 1)[0] if '"blocked"' in text else text
    for raw in re.findall(r'"([^"\\]{3,254})"', section):
        try:
            entry = normalize_entry(raw)
        except ValueError:
            continue
        if entry not in recovered and ("@" in raw):
            recovered.append(entry)
    # The switch stays ON unless the damaged text plainly says it was off (Re-review 2, N2): recovering the list must
    # never quietly turn a held account, or every account, back on.
    tail = text.split('"halt"', 1)[1] if '"halt"' in text else ""
    was_off = bool(re.match(r'\s*:\s*null', tail) or re.match(r'\s*:\s*\{[^}]*"on"\s*:\s*false', tail))
    halt = None if was_off else {"on": True, "at": time.time(), "by": "", "recovered": True}
    _audit({"decision": "safety_file_recovered", "path": os.path.basename(path), "entries": len(recovered),
            "switch": "off" if was_off else "on"})
    return {"blocked": recovered[:MAX_ENTRIES], "halt": halt}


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

_GMAIL_DOMAINS = frozenset({"gmail.com", "googlemail.com"})


def _hidden(value: str) -> bool:
    """A control or invisible formatting character (zero-width space, bidi marks): never part of a real address."""
    return any(unicodedata.category(ch) in ("Cc", "Cf") for ch in value)


def canonical_domain(raw: str) -> str:
    """One spelling for a domain: NFKC, lowercase, no trailing dot, IDNA (UTS 46) so fullwidth or Unicode letters fold
    to what the mail system actually reaches. Raises ValueError for something that is not a domain."""
    value = unicodedata.normalize("NFKC", raw or "").strip().lower().rstrip(".")
    if not value or _hidden(value):
        raise ValueError("not a domain")
    try:
        import idna
        value = idna.encode(value, uts46=True).decode("ascii")
    except Exception:
        try:
            value = value.encode("idna").decode("ascii")
        except Exception:
            raise ValueError("not a domain") from None
    value = value.lower().rstrip(".")
    if not _HOST.fullmatch(value) or len(value) > 253:
        raise ValueError("not a domain")
    return value


def canonical_address(raw: str) -> str:
    """One spelling for an address, for matching: the domain as canonical_domain, the local part NFKC and lowercase
    with any +tag removed (and, at Gmail, the dots, which Gmail ignores). Raises ValueError when it is not an address
    or carries hidden characters."""
    value = unicodedata.normalize("NFKC", raw or "").strip()
    if _hidden(value) or "@" not in value:
        raise ValueError("not an address")
    local, _, domain = value.rpartition("@")
    local = local.strip().lower()
    domain = canonical_domain(domain)
    if not local or any(ch.isspace() or ch in "@<>,;\"'" for ch in local):
        raise ValueError("not an address")
    local = local.split("+", 1)[0] or local
    if domain in _GMAIL_DOMAINS:
        local = local.replace(".", "") or local
    return f"{local}@{domain}"


def normalize_entry(raw) -> str:
    """One list entry: an exact address, or a whole domain written "@example.com" or "example.com". Stored in the
    canonical spelling, so every equivalent spelling of a recipient matches it (review M1, 2026-12-02)."""
    if not isinstance(raw, str):
        raise ValueError("Each entry is an address or a domain.")
    shown = raw.strip()[:80]
    value = unicodedata.normalize("NFKC", raw).strip().strip(",;")
    from core import send_rules
    if send_rules.on("send_recipient_lists") and send_rules.looks_like_phone(value):
        try:
            return send_rules.normalize_phone(value)   # a phone number, stored as E.164 (field report item 7)
        except ValueError as problem:
            raise ValueError(f"'{shown}' is not a usable phone number ({problem}).") from None
    if value.startswith("*@"):
        value = value[1:]
    try:
        if "@" in value and not value.startswith("@"):
            if len(value) > 254:
                raise ValueError
            return canonical_address(value)
        return "@" + canonical_domain(value.removeprefix("@").removeprefix("*."))
    except ValueError:
        raise ValueError(f"'{shown}' is not an email address or a domain.") from None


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
        data = _read_for_save(path)
        data["blocked"] = cleaned
        write_json_atomic(path, data)
    _audit({"decision": "blocked_list_changed", "scope": scope, "count": len(cleaned), "by": by})
    return cleaned


def _matches(entry: str, address: str) -> bool:
    """`address` is canonical. An old entry saved before canonical spellings is canonicalized here too."""
    if entry.startswith("@"):
        try:
            entry = "@" + canonical_domain(entry[1:])
        except ValueError:
            return False
        domain = address.rsplit("@", 1)[-1]
        return domain == entry[1:] or domain.endswith("." + entry[1:])
    try:
        return address == canonical_address(entry)
    except ValueError:
        return False


def blocked_entry(address: str, user: Optional[str] = None) -> Optional[str]:
    """The list entry that blocks this address, or None. An address that cannot be read as one (hidden characters,
    no domain) is reported as blocked by "unreadable": the list cannot vouch for it."""
    text = unicodedata.normalize("NFKC", address or "")
    if "@" not in text:
        return None
    from email.utils import parseaddr
    parsed = parseaddr(text)[1]
    if parsed and "@" in parsed and not _hidden(text):
        text = parsed   # "Ann Smith <ann@x.com>": the address inside the brackets (fix pass 2, S-new-1)
    try:
        canonical = canonical_address(text)
    except ValueError:
        return UNREADABLE
    for entry in list(_account(_account_for(user))["blocked"]) + list(_global()["blocked"]):
        if _matches(entry, canonical):
            return entry
    return None


def blocked_phone(number: str, user: Optional[str] = None) -> Optional[str]:
    """The blocked-list entry for this E.164 number, or None. Fails closed: a number that cannot be read is blocked."""
    from core import send_rules
    try:
        canonical = send_rules.normalize_phone(number)
    except ValueError:
        return UNREADABLE
    entries = list(_account(_account_for(user))["blocked"]) + list(_global()["blocked"])
    return next((e for e in entries if e.startswith("+") and e == canonical), None)


# Fields of a tool or connector call that name people it will reach (review S4).
RECIPIENT_FIELDS = frozenset(name.lower() for name in (
    "to", "cc", "bcc", "recipient", "recipients", "toRecipients", "ccRecipients", "bccRecipients", "attendees",
    "guests", "emails", "email", "invitees", "email_address", "emailAddress", "share_with", "user_email", "forward_to",
    "reply_to", "replyTo", "sendTo", "send_to", "address", "addresses"))
# Containers a recipient field may sit in (message.to, event.attendees, a list of such objects).
_MAX_DEPTH = 6


def split_recipients(value: str) -> list[str]:
    """The addresses in one recipient string: NFKC first (a fullwidth or small at sign becomes "@"), then the mail
    header rules (email.utils.getaddresses), so "Ann Smith <ann@x.com>, bob@y.com" gives both addresses. A part that
    is not a plain address is kept whole, so it is refused rather than skipped."""
    from email.utils import getaddresses
    text = unicodedata.normalize("NFKC", value or "")
    if "@" not in text:
        return []
    found = []
    for name, address in getaddresses([text]):
        if address and "@" in address:
            found.append(address.strip())
        elif "@" in (name or ""):
            found.append(name.strip())
    if not found:
        found = [part.strip() for part in re.split(r"[,;]", text) if "@" in part]
    return found


def recipients_in(args) -> list[str]:
    """Email addresses a tool or connector call names in a recipient-like field anywhere in its arguments: strings,
    lists, and objects (an "email" or "address" inside them), at any depth up to a few levels (fix pass 2)."""
    found: list[str] = []

    def take(value, depth):
        if depth > _MAX_DEPTH:
            return
        if isinstance(value, str):
            parts = split_recipients(value)
            if len(parts) > MAX_RECIPIENTS:
                raise too_many()
            found.extend(parts)
        elif isinstance(value, dict):
            if len(value) > MAX_RECIPIENTS:
                raise too_many()
            for key, inner in value.items():
                if isinstance(key, str) and key.lower() in RECIPIENT_FIELDS:
                    take(inner, depth + 1)
                elif isinstance(inner, (dict, list)):
                    walk(inner, depth + 1)
        elif isinstance(value, list):
            if len(value) > MAX_RECIPIENTS:
                raise too_many()
            for item in value:
                take(item, depth + 1)

    def walk(value, depth):
        """Look for recipient fields inside a container that is not one itself (message.to, event.attendees)."""
        if depth > _MAX_DEPTH:
            return
        if isinstance(value, dict):
            for key, inner in value.items():
                if isinstance(key, str) and key.lower() in RECIPIENT_FIELDS:
                    take(inner, depth + 1)
                elif isinstance(inner, (dict, list)):
                    walk(inner, depth + 1)
        elif isinstance(value, list):
            for item in value:   # every item: a recipient field past item 200 is still found (Re-review 2, N1)
                walk(item, depth + 1)

    def too_many():
        return Blocked(f"A recipient list here has more than {MAX_RECIPIENTS} entries, so it could not all be checked "
                       "against the blocked-recipient list and nothing was sent. Send to fewer people at once.")
    walk(args, 0)
    return found


def check_recipients(addresses: Iterable[str], *, user: Optional[str] = None, what: str = "send") -> None:
    """Raise Blocked when any recipient is on the account's or the org-wide list; the refusal is audited."""
    for address in addresses or []:
        entry = blocked_entry(address, user)
        if entry == UNREADABLE:
            _audit({"decision": "blocked_recipient", "tool": what, "content": repr(address)[:120], "entry": entry,
                    "by": user or ""})
            raise Blocked(f"{address!r} has hidden characters or is not a plain address, so nothing was {_past(what)}. "
                          "Write the address plainly.")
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
    if (state["all"] or {}).get("unreadable") or (state["account"] or {}).get("unreadable"):
        return ("Kairos could not read its safety settings, so it is holding this to be safe. Turn the kill switch "
                "off in Settings > Safety to write them again.")
    if (state["all"] or {}).get("on"):
        return "An admin turned on the kill switch for every account. " + HALT_MESSAGE
    if (state["account"] or {}).get("on"):
        return HALT_MESSAGE
    return None


def set_halt(on: bool, *, scope: str = "account", by: str = "") -> dict:
    record = {"on": True, "at": time.time(), "by": by} if on else None
    with _lock:
        path = _global_path() if scope == "all" else _account_path()
        data = _read_for_save(path)   # the blocked list is kept exactly as stored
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
        from core import accounts, permissions, task_scheduler
        from services.task_service import task_service
        for task_id in list(task_scheduler._running):
            if scope == "all" or task_service.get_task(task_id) is not None:
                stopped += bool(task_scheduler.stop_run(task_id))
        stopped += _stop_bot_work(scope)
        from services import call_reach
        stopped += call_reach.stop_all(None if scope == "all" else by)
        denied = permissions.cancel_pending(lambda meta: scope == "all" or accounts.same_person(meta.get("owner"), by),
                                            "The kill switch was turned on, so this did not run.")
    except Exception:
        import logging
        logging.getLogger(__name__).exception("the kill switch could not stop every run")
    return {"stopped": stopped, "denied": denied}


def _stop_bot_work(scope: str) -> int:
    """Bots' work that is not a scheduled run (review S1): admitted background runs (hand-offs, room turns, routine
    continuations) and bot conversation turns going right now, of this account or of every account."""
    from core import accounts
    from services.agent_service import agent_service
    stopped = 0
    for account_id in (accounts.all_accounts() if scope == "all" else [None]):
        try:
            if account_id is None:
                stopped += agent_service.stop_background_runs()
            else:
                with accounts.as_account(account_id):
                    stopped += agent_service.stop_background_runs()
        except Exception:
            import logging
            logging.getLogger(__name__).exception("could not stop a bot's background runs")
    try:
        from core.session_manager import session_manager
        from services import chat_live
        for session_id, run in list(chat_live._runs.items()):
            # A bot's turn, or a nested chat's turn nobody started by hand (services/chat_family.py).
            if run.get("status") != "processing" or not (run.get("_agent_id") or run.get("_unattended")):
                continue
            if scope == "all" or session_manager.get_session(session_id) is not None:
                stopped += bool(chat_live.stop(session_id, reason="person"))   # pauses its queue too
    except Exception:
        import logging
        logging.getLogger(__name__).exception("could not stop a bot's conversation turn")
    return stopped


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
