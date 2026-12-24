"""Hard send rules at the one gate (2.4.0 field reports, December 2026: "any send after reading outside content must
ask a person; please don't loosen that"). Checks in code that make sends and deletes harder, never easier.

Every rule refuses; none asks, and none can be answered by a model, a level or a saved rule. Each sits behind its own
host feature (core/host_features.py, all off by default) and fails closed: a setting, a count or a mailbox that cannot
be read refuses the send rather than letting it through.

- send_recipient_lists (item 7): the blocked list also takes phone numbers (core/safety_controls.py, E.164), and a bot
  can be limited to "only these people". A send by that bot to anyone else, or one whose recipients cannot be read, is
  refused.
- send_daily_limits (item 8): PER_PERSON a day to one recipient and PER_BOT a day from one bot (your own chats and
  tasks count as one sender), for emails and texts at every level, Full included.
- text_quiet_hours (item 9): no text to anyone but the owner between the quiet hours' start and end, local time.
- send_guard_block (items 12 and 22): services/send_guard.py's checks for email, texts and connector sends, as refusals.
- draft_means_draft (item 20): while the owner's latest message in the chat asks for a draft or for review, sends,
  replies and texts are refused until a later owner message says send or approve.
- delete_after_send_guard (item 21): in a turn that sent, delete_draft and trash are refused until the sent message's
  id has been read back from Sent.
- sent_proof (item 25): an approval of a send is bound to a hash of the exact recipients and body; see bind_approval.

The owner's settings (limits, quiet hours, the allow-lists, their name, the AI wording check) live in the account's own
send_rules.json and change only through routes/safety_routes.py, never through a tool.
"""
from __future__ import annotations

import contextvars
import hashlib
import json
import os
import re
import threading
import time
import uuid
import unicodedata
from datetime import datetime
from typing import Iterable, Optional

from core.atomic_io import write_json_atomic

FLAGS = ("deferred_by_request", "send_recipient_lists", "send_daily_limits", "text_quiet_hours", "send_guard_block", "draft_means_draft",
         "delete_after_send_guard", "sent_proof")
SETTINGS_FILE = "send_rules.json"
COUNTS_FILE = "send_counts.json"
PER_PERSON = 2
PER_BOT = 25
QUIET_START, QUIET_END = "20:00", "08:00"
SAME_SEND_SECONDS = 180       # one send judged twice (the registry gate, then the tool's own card) counts once
TURN_SECONDS = 30 * 60        # how long a send's "this turn" lasts for the delete check
BIND_SECONDS = 15 * 60        # how long an approval of one exact message stands
KEEP_DAYS = 3
_lock = threading.RLock()

EMAIL = "email"
TEXT = "text"
CONNECTOR = "connector"

# Reach only the owner (Reach me's own caps and quiet hours bound these): never counted, never quiet-held.
SELF_ONLY = frozenset({"ring_me", "message_me", "ask_me_by_call", "notify_me_by_call", "notify_me_by_text",
                       "task_message_me"})
EMAIL_TOOLS = frozenset({"send_email", "schedule_email", "send_email_batch"})
TEXT_TOOLS = frozenset({"mac_messages_send", "dial_someone"})
_TEXT_WORDS = frozenset({"sms", "text", "texts", "imessage", "whatsapp", "mms", "signal", "telegram"})
_MAIL_WORDS = frozenset({"gmail", "mail", "email", "outlook", "inbox"})
_READ_WORDS = frozenset({"get", "read", "list", "search", "fetch", "find", "view", "show", "count", "lookup", "download"})
_STRONG_SEND = frozenset({"send", "reply", "forward", "post", "dm", "sms"})
_SEND_WORDS = frozenset({"send", "reply", "forward", "post", "dm", "sms", "text", "message"})
PHONE_FIELDS = frozenset({"phone", "phone_number", "phonenumber", "number", "to_number", "tonumber", "mobile", "handle",
                          "recipient_phone", "to"})
BODY_FIELDS = ("subject", "body", "text", "message", "content", "html_body", "htmlbody", "plain_text", "note", "chat")


class SettingsUnreadable(Exception):
    pass


def on(flag: str) -> bool:
    from core import host_features
    return host_features.enabled(flag)


def any_on() -> bool:
    return any(on(flag) for flag in FLAGS)


# -- what a call is ------------------------------------------------------------------------------------------

def _words(name: str) -> list[str]:
    return [w for w in re.split(r"[^a-z0-9]+", re.sub(r"([a-z])([A-Z])", r"\1_\2", name or "").lower()) if w]


def send_kind(tool: str, arguments=None, mcp: Optional[tuple] = None) -> Optional[str]:
    """EMAIL, TEXT or CONNECTOR when this call sends to someone other than the owner, else None."""
    if not isinstance(tool, str) or tool in SELF_ONLY:
        return None
    if tool in EMAIL_TOOLS:
        return EMAIL
    if tool in TEXT_TOOLS:
        return TEXT
    words = _words(mcp[0] + " " + mcp[1]) if mcp else _words(tool)
    if any(w in ("draft", "drafts") for w in words) and not any(w == "send" for w in words):
        return None     # a draft is not a send (item 20 says so too)
    from core import bot_policy
    try:
        kind = bot_policy.classify(tool, arguments if isinstance(arguments, dict) else {}, mcp).kind
    except Exception:
        kind = bot_policy.OPAQUE   # a call that cannot be classified is judged as a possible send
    if (kind == bot_policy.OPAQUE and any(w in _READ_WORDS for w in words)
            and not any(w in _STRONG_SEND for w in words)):
        return None     # get_message, list_threads, search_email: reads, not sends
    sends = kind == bot_policy.OUTBOUND or (kind == bot_policy.OPAQUE and any(w in _SEND_WORDS for w in words))
    if not sends:
        return None
    emails, phones = _recipients(arguments)
    if any(w in _TEXT_WORDS for w in words) or (phones and not emails):
        return TEXT
    if any(w in _MAIL_WORDS for w in words) or emails:
        return EMAIL
    return CONNECTOR


def is_delete(tool: str, mcp: Optional[tuple] = None) -> bool:
    """delete_draft, trash_message, trash_thread and the like: the item 21 guard."""
    words = _words(mcp[1] if mcp else tool)
    return "trash" in words or ("delete" in words and any(w in ("draft", "drafts", "message", "thread", "email")
                                                          for w in words))


# -- recipients and text -------------------------------------------------------------------------------------

_PHONE_SHAPE = re.compile(r"^\s*\+?[\d\s().\-]{7,20}\s*$")


def looks_like_phone(raw) -> bool:
    return isinstance(raw, str) and "@" not in raw and bool(_PHONE_SHAPE.match(unicodedata.normalize("NFKC", raw)))


def normalize_phone(raw: str, default_country: str = "1") -> str:
    """E.164: "+" and 8 to 15 digits. A ten-digit number takes the default country code (1). Raises ValueError."""
    text = unicodedata.normalize("NFKC", raw or "").strip()
    if not looks_like_phone(text):
        raise ValueError("not a phone number")
    digits = re.sub(r"\D", "", text)
    if text.startswith("+"):
        pass
    elif text.startswith("00"):
        digits = digits[2:]
    elif len(digits) == 10:
        digits = default_country + digits
    elif len(digits) == 11 and digits.startswith(default_country):
        pass
    else:
        raise ValueError("write the number with its country code, like +44 20 7946 0000")
    if not 8 <= len(digits) <= 15 or digits.startswith("0"):
        raise ValueError("not a phone number")
    return "+" + digits


def _recipients(arguments) -> tuple[list[str], list[str]]:
    """(email addresses, phone numbers as written) named in the call's recipient fields, at any depth."""
    from core import safety_controls
    args = arguments if isinstance(arguments, dict) else {}
    try:
        emails = safety_controls.recipients_in(args)
    except safety_controls.Blocked:
        emails = ["(too many recipients)"]
    phones: list[str] = []

    def walk(value, depth, field=False):
        if depth > 6:
            return
        if isinstance(value, str):
            if field:
                phones.extend(part for part in re.split(r"[,;]", value) if looks_like_phone(part))
        elif isinstance(value, dict):
            for key, inner in value.items():
                walk(inner, depth + 1, isinstance(key, str) and (key.lower() in PHONE_FIELDS
                                                                 or key.lower() in safety_controls.RECIPIENT_FIELDS))
        elif isinstance(value, list):
            for item in value[:200]:
                walk(item, depth + 1, field)
    walk(args, 0)
    return emails, [p.strip() for p in phones]


def recipients(tool: str, arguments, facts: Optional[dict] = None) -> tuple[list[str], list[str], bool]:
    """(canonical emails, E.164 phones, readable). `facts` is what Kairos itself learned about the recipient (the Mac's
    chat handle for mac_messages_send); readable is False when a send names nobody Kairos can check."""
    from core import safety_controls
    emails_raw, phones_raw = _recipients(arguments)
    if facts and facts.get("handle"):
        handle = str(facts["handle"])
        (emails_raw if "@" in handle else phones_raw).append(handle)
    emails, phones, readable = [], [], True
    for raw in emails_raw:
        try:
            emails.append(safety_controls.canonical_address(raw))
        except ValueError:
            readable = False
    for raw in phones_raw:
        try:
            phones.append(normalize_phone(raw))
        except ValueError:
            readable = False
    if not emails and not phones:
        readable = False
    return sorted(set(emails)), sorted(set(phones)), readable


def message_text(arguments) -> str:
    args = arguments if isinstance(arguments, dict) else {}
    parts = [str(args[k]) for k in BODY_FIELDS if isinstance(args.get(k), (str, int, float))]
    for inner in ("message", "email", "draft"):
        if isinstance(args.get(inner), dict):
            parts.append(message_text(args[inner]))
    return "\n".join(parts)


def digest(emails: Iterable[str], phones: Iterable[str], text: str) -> str:
    raw = "\n".join([",".join(sorted(emails)), ",".join(sorted(phones)), " ".join(str(text or "").split())])
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


# -- the owner's settings ------------------------------------------------------------------------------------

DEFAULTS = {"per_person": PER_PERSON, "per_bot": PER_BOT, "quiet_start": QUIET_START, "quiet_end": QUIET_END,
            "ai_check": True, "ai_words": [], "preferred_name": "", "other_names": [], "only_these": {},
            "deferred": []}


def _settings_path(user: Optional[str] = None) -> str:
    from core import accounts
    from core.safety_controls import _account_for
    return os.path.join(accounts.account_dir(_account_for(user)), SETTINGS_FILE)


def settings(user: Optional[str] = None) -> dict:
    """The owner's send settings over the defaults. Raises SettingsUnreadable for a file that is there but broken."""
    path = _settings_path(user)
    try:
        with open(path, encoding="utf-8-sig") as handle:
            data = json.load(handle)
    except FileNotFoundError:
        data = {}
    except (OSError, ValueError) as problem:
        raise SettingsUnreadable(str(problem)) from None
    if not isinstance(data, dict):
        raise SettingsUnreadable("not an object")
    return {**DEFAULTS, **{k: v for k, v in data.items() if k in DEFAULTS}}


_TIME = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")


def _clean_entries(entries) -> list[str]:
    from core import safety_controls
    out = []
    for raw in entries or []:
        if not isinstance(raw, str) or not raw.strip():
            continue
        try:
            value = normalize_phone(raw) if looks_like_phone(raw) else safety_controls.normalize_entry(raw)
        except ValueError as problem:
            raise ValueError(f"'{raw.strip()[:80]}' is not an email address, a domain or a phone number"
                             f"{'' if 'country' not in str(problem) else ' (' + str(problem) + ')'}.") from None
        if value not in out:
            out.append(value)
    if len(out) > 200:
        raise ValueError("Keep each list to 200 people.")
    return out


def save_settings(changes: dict, *, user: str) -> dict:
    """The owner's own change from Settings > Safety (routes/safety_routes.py). Validates every field it is given."""
    with _lock:
        try:
            current = settings(user)
        except SettingsUnreadable:
            current = dict(DEFAULTS)   # a broken file is replaced by the owner's explicit save, never by a tool
        for key in ("per_person", "per_bot"):
            if key in changes:
                value = changes[key]
                if not isinstance(value, int) or isinstance(value, bool) or not 0 <= value <= (20 if key == "per_person" else 500):
                    raise ValueError("A daily limit is a whole number from 0 up to "
                                     f"{20 if key == 'per_person' else 500}.")
                current[key] = value
        for key in ("quiet_start", "quiet_end"):
            if key in changes:
                if not isinstance(changes[key], str) or not _TIME.match(changes[key]):
                    raise ValueError("Quiet hours are times like 20:00.")
                current[key] = changes[key]
        if "ai_check" in changes:
            current["ai_check"] = bool(changes["ai_check"])
        if "ai_words" in changes:
            words = [w.strip()[:40] for w in changes["ai_words"] or [] if isinstance(w, str) and w.strip()]
            current["ai_words"] = words[:30]
        if "preferred_name" in changes:
            current["preferred_name"] = " ".join(str(changes["preferred_name"] or "").split())[:60]
        if "other_names" in changes:
            names = [" ".join(n.split())[:40] for n in changes["other_names"] or [] if isinstance(n, str) and n.strip()]
            current["other_names"] = names[:20]
        if "deferred" in changes:   # the owner can only clear: removing the rows they leave out
            keep = {str(r.get("id")) for r in changes["deferred"] or [] if isinstance(r, dict)}
            current["deferred"] = [r for r in current.get("deferred") or [] if str(r.get("id")) in keep]
        if "only_these" in changes:
            lists = changes["only_these"]
            if not isinstance(lists, dict):
                raise ValueError("only_these maps a bot to its list.")
            cleaned = {}
            for bot_id, value in lists.items():
                if not isinstance(bot_id, str) or not re.fullmatch(r"[\w.-]{1,80}", bot_id):
                    raise ValueError("Not a bot.")
                value = value if isinstance(value, dict) else {"on": True, "people": value}
                cleaned[bot_id] = {"on": bool(value.get("on")), "people": _clean_entries(value.get("people"))}
            current["only_these"] = cleaned
        write_json_atomic(_settings_path(user), current)
    from core import safety_controls
    safety_controls._audit({"decision": "send_rules_changed", "by": user, "fields": sorted(changes)[:20]})
    return current


# -- deferred by request (item 18) -------------------------------------------------------------------------

DEFERRED = "Deferred by request"


def defer(owner: str, who: str, note: str = "", until: Optional[str] = None, by: str = "") -> dict:
    """Record that this person (an email address or a phone number) asked not to be contacted yet. Only adds."""
    from core import safety_controls
    try:
        key = normalize_phone(who) if looks_like_phone(who) else safety_controls.canonical_address(who)
    except ValueError:
        raise ValueError("A deferral names one email address or phone number.") from None
    until_at = None
    if until:
        try:
            until_at = datetime.fromisoformat(str(until)).timestamp()
        except ValueError:
            raise ValueError("until is a date like 2027-01-15.") from None
    with _lock:
        current = settings(owner)
        rows = [r for r in current.get("deferred") or [] if r.get("who") != key]
        row = {"id": uuid.uuid4().hex[:10], "who": key, "status": DEFERRED, "note": " ".join(str(note or "").split())[:200],
               "until": until_at, "at": time.time(), "by": by[:60]}
        rows.append(row)
        current["deferred"] = rows[-200:]
        write_json_atomic(_settings_path(owner), current)
    return row


def deferral_for(rules: dict, who: str, now: float) -> Optional[dict]:
    for row in rules.get("deferred") or []:
        if row.get("who") == who and (not row.get("until") or float(row["until"]) > now):
            return row
    return None


# -- counts (item 8) and this turn's sends (item 21) ---------------------------------------------------------

def _counts_path(user: Optional[str]) -> str:
    return _settings_path(user).replace(SETTINGS_FILE, COUNTS_FILE)


def _counts(user: Optional[str]) -> list[dict]:
    path = _counts_path(user)
    try:
        with open(path, encoding="utf-8-sig") as handle:
            rows = json.load(handle)
    except FileNotFoundError:
        return []
    except (OSError, ValueError) as problem:
        raise SettingsUnreadable(str(problem)) from None
    if not isinstance(rows, list):
        raise SettingsUnreadable("not a list")
    return [r for r in rows if isinstance(r, dict)]


def _day_start(now: float) -> float:
    return datetime.fromtimestamp(now).astimezone().replace(hour=0, minute=0, second=0, microsecond=0).timestamp()


def note_send(owner: Optional[str], sender: str, kind: str, emails: list[str], phones: list[str], hashed: str,
              now: Optional[float] = None) -> None:
    """One allowed send, counted for the day's limits. The same message judged again within SAME_SEND_SECONDS
    (the registry gate and then the tool's own card) counts once."""
    now = time.time() if now is None else now
    with _lock:
        rows = [r for r in _counts(owner) if now - float(r.get("at") or 0) <= KEEP_DAYS * 86400]
        if any(r.get("hash") == hashed and r.get("sender") == sender and now - r["at"] <= SAME_SEND_SECONDS
               for r in rows):
            return
        rows.append({"at": now, "sender": sender, "kind": kind, "to": emails + phones, "hash": hashed})
        write_json_atomic(_counts_path(owner), rows[-5000:])


def sent_within(owner: Optional[str], who: str, seconds: float, now: Optional[float] = None,
                skip_hash: Optional[str] = None) -> Optional[float]:
    """When Kairos last sent to this recipient (canonical address or E.164), within `seconds`, by its own count.
    `skip_hash`: the message being judged again (counted when the gate first allowed it) is not "earlier"."""
    now = time.time() if now is None else now
    times = [float(r["at"]) for r in _counts(owner) if who in (r.get("to") or []) and now - float(r.get("at") or 0) <= seconds
             and not (skip_hash and r.get("hash") == skip_hash and now - float(r["at"]) <= SAME_SEND_SECONDS)]
    return max(times) if times else None


_turn_sends: dict[str, list[dict]] = {}


def note_sent_ids(surface: str, ids: Iterable[str], now: Optional[float] = None) -> None:
    """A send happened on this surface (and what message ids it returned, if any), for item 21."""
    now = time.time() if now is None else now
    with _lock:
        rows = [r for r in _turn_sends.get(surface, []) if now - r["at"] <= TURN_SECONDS]
        rows.append({"at": now, "ids": {str(i) for i in ids if i}, "seen": False})
        _turn_sends[surface] = rows


def note_read(surface: str, text: str) -> None:
    """A read on this surface returned text: any sent message id it contains has been read back."""
    if not text:
        return
    with _lock:
        for row in _turn_sends.get(surface, []):
            if row["ids"] and any(i in text for i in row["ids"]):
                row["seen"] = True


SENT_ID = re.compile(r"\((?:Gmail|Outlook) message ([A-Za-z0-9_-]{6,})\)")
_ID_FIELDS = re.compile(r"[\"']?(?:id|message_id|messageId)[\"']?\s*[:=]\s*[\"']?([A-Za-z0-9_-]{8,})")


def ids_in_result(text: str) -> list[str]:
    """The message id a send's result carries: send_email's "(Gmail message …)", or a connector's id field."""
    text = str(text or "")
    found = SENT_ID.findall(text)
    return found or _ID_FIELDS.findall(text)[:3]


def delete_refusal(surface: str, now: Optional[float] = None) -> Optional[str]:
    now = time.time() if now is None else now
    rows = [r for r in _turn_sends.get(surface, []) if now - r["at"] <= TURN_SECONDS]
    if not rows or all(r["seen"] for r in rows):
        return None
    return ("This turn sent a message, so deleting a draft or trashing mail is refused until the sent message has been "
            "read back from Sent (open Sent and read it by its id first). Nothing was deleted.")


# -- approvals bound to the exact message (item 25) ----------------------------------------------------------

_bound: dict[tuple, float] = {}


def bind_approval(surface: str, hashed: str, now: Optional[float] = None) -> None:
    now = time.time() if now is None else now
    with _lock:
        for key, at in list(_bound.items()):
            if now - at > BIND_SECONDS:
                _bound.pop(key, None)
        _bound[(surface, hashed)] = now


def take_approval(surface: str, hashed: str, now: Optional[float] = None) -> bool:
    """The owner approved exactly this message here a moment ago (one send, judged twice): used once."""
    now = time.time() if now is None else now
    with _lock:
        at = _bound.pop((surface, hashed), None)
    return at is not None and now - at <= BIND_SECONDS


# -- item 20: the owner's latest words -----------------------------------------------------------------------

DRAFT_WORDS = re.compile(r"\b(?:draft|drafts|drafting|for (?:my )?review|for me to review|don'?t send|do not send|"
                         r"hold off on sending|before (?:you )?send(?:ing)?)\b", re.I)
GO_WORDS = re.compile(r"\b(?:send|send it|sent|approve|approved|go ahead and send|ship it)\b", re.I)


def _owner_messages(session_id: str) -> list[str]:
    from core.session_manager import session_manager
    session = session_manager.get_session(session_id) or {}
    out = []
    for message in session.get("messages") or []:
        if isinstance(message, dict) and message.get("role") == "user" and not message.get("synthetic"):
            content = message.get("content")
            if isinstance(content, list):
                content = " ".join(str(p.get("text") or "") for p in content if isinstance(p, dict))
            out.append(str(content or ""))
    return out


def draft_hold(surface: str) -> Optional[str]:
    """The owner asked for a draft or a review and has not said send since."""
    if not surface.startswith("chat:"):
        return None
    for text in reversed(_owner_messages(surface.removeprefix("chat:"))):
        draft = DRAFT_WORDS.search(text)
        go = None
        for match in GO_WORDS.finditer(text):
            go = match
        if draft and (go is None or go.start() < draft.start() or re.search(r"\bdon'?t send|do not send", text, re.I)):
            return ("Your latest message asked for a draft or for review, so Kairos does not send, reply or text until "
                    "you say send or approve. Nothing was sent; save it as a draft instead.")
        if go:
            return None
    return None


# -- the owner behind a call ---------------------------------------------------------------------------------

def owner_of(surface: str, agent_id: Optional[str]) -> Optional[str]:
    from core import task_scope
    owner = task_scope.current_owner(agent_id)
    if owner:
        return owner
    if surface.startswith("chat:"):
        from core.session_manager import session_manager
        found = (session_manager.get_session(surface.removeprefix("chat:")) or {}).get("owner_user")
        if found:
            return found
    if surface.startswith("task:"):
        found = task_scope.current_task()
        if found:
            return found[1]
    if agent_id:
        from services.agent_service import agent_service
        from services.bot_attention import owner_of as record_owner
        found = record_owner(agent_service.get(agent_id) or {})
        if found:
            return found
    try:
        from core import bot_policy
        return bot_policy.account_owner()
    except Exception:
        return None


def _bot_of(surface: str, agent_id: Optional[str]) -> Optional[str]:
    if agent_id:
        return agent_id
    from core import permissions
    return permissions._surface_bot(surface)


# -- quiet hours (item 9) ------------------------------------------------------------------------------------

def _minutes(value: str) -> int:
    hour, minute = value.split(":")
    return int(hour) * 60 + int(minute)


def in_quiet_hours(start: str, end: str, now: Optional[float] = None) -> bool:
    local = datetime.fromtimestamp(time.time() if now is None else now).astimezone()
    current, a, b = local.hour * 60 + local.minute, _minutes(start), _minutes(end)
    if a == b:
        return False
    return a <= current < b if a < b else (current >= a or current < b)


# -- the one entry point -------------------------------------------------------------------------------------

OUTSIDE_READ: contextvars.ContextVar = contextvars.ContextVar("send_rules_outside_read", default=False)


async def refusal(surface: str, tool: str, arguments, *, agent_id: Optional[str] = None, mcp: Optional[tuple] = None,
                  facts: Optional[dict] = None, now: Optional[float] = None, owner: Optional[str] = None) -> Optional[str]:
    """Why this call may not go, or None. Called by core/permissions.py decide() before anything else answers, and
    by the Claude tool hook for connector calls that never reach it."""
    if not any_on():
        return None
    now = time.time() if now is None else now
    if on("delete_after_send_guard") and is_delete(tool, mcp):
        refused = delete_refusal(surface, now)
        if refused:
            return refused
    kind = send_kind(tool, arguments, mcp)
    if kind is None:
        return None
    try:
        return await _send_refusal(surface, tool, arguments, kind, agent_id, mcp, facts, now, owner)
    except SettingsUnreadable as problem:
        return (f"Kairos could not read its send settings or counts ({str(problem)[:120]}), so nothing was sent. "
                "Open Settings > Safety to fix them.")
    except Exception as problem:   # any check that breaks refuses: fail closed
        import logging
        logging.getLogger(__name__).exception("send rules check failed; refusing the send")
        return f"Kairos could not check this send ({type(problem).__name__}), so nothing was sent."


async def _send_refusal(surface, tool, arguments, kind, agent_id, mcp, facts, now, owner=None) -> Optional[str]:
    owner = owner or owner_of(surface, agent_id)
    if not owner:
        return "Kairos could not tell whose send this is, so nothing was sent."
    rules = settings(owner)
    emails, phones, readable = recipients(tool, arguments, facts)
    bot = _bot_of(surface, agent_id)
    if on("deferred_by_request"):
        for who in emails + phones:
            row = deferral_for(rules, who, now)
            if row:
                return (f"{who} is marked {DEFERRED}{(': ' + row['note']) if row.get('note') else ''}, so nothing was "
                        "sent. Only the owner can clear it, in Settings > Safety.")
        if not readable:
            return "Kairos could not read who this goes to, so it could not check who asked to wait. Nothing was sent."
    if on("draft_means_draft"):
        held = draft_hold(surface)
        if held:
            return held
    if on("send_recipient_lists"):
        from core import safety_controls
        for number in phones:
            entry = safety_controls.blocked_phone(number, owner)
            if entry:
                return (f"{number} is on the blocked list, so nothing was sent. The account owner can change the list "
                        "in Settings > Safety.")
        if bot:
            listed = (rules.get("only_these") or {}).get(bot) or {}
            if listed.get("on"):
                people = listed.get("people") or []
                if not readable:
                    return ("This bot may reach only the people on its list, and Kairos could not read who this send "
                            "goes to, so nothing was sent.")
                outside = [who for who in emails + phones if not _listed(who, people)]
                if outside:
                    return (f"This bot may reach only the people on its list in Settings > Safety, and {outside[0]} is "
                            "not on it, so nothing was sent.")
    if kind in (EMAIL, TEXT) and on("text_quiet_hours") and kind == TEXT:
        if in_quiet_hours(rules["quiet_start"], rules["quiet_end"], now):
            return (f"It is quiet hours ({rules['quiet_start']} to {rules['quiet_end']}), so no texts go out until "
                    f"{rules['quiet_end']}. Nothing was sent; the owner sets the hours in Settings > Safety.")
    if kind in (EMAIL, TEXT) and on("send_daily_limits"):
        if not readable:
            return "Kairos could not read who this goes to, so it cannot count it against today's limits. Nothing was sent."
        rows = [r for r in _counts(owner) if float(r.get("at") or 0) >= _day_start(now)]
        hashed = digest(emails, phones, message_text(arguments))
        sender = f"bot:{bot}" if bot else "you"
        same = [r for r in rows if r.get("hash") == hashed and r.get("sender") == sender and now - r["at"] <= SAME_SEND_SECONDS]
        rows = [r for r in rows if r not in same]   # this very send, counted when the gate first allowed it
        if True:
            mine = [r for r in rows if r.get("sender") == sender]
            if len(mine) >= rules["per_bot"]:
                who = "This bot" if bot else "Your chats and tasks"
                return (f"{who} already sent {len(mine)} emails and texts today, the daily limit of {rules['per_bot']}. "
                        "Nothing was sent; it is not asked about. The owner can change the limit in Settings > Safety.")
            for who in emails + phones:
                count = sum(who in (r.get("to") or []) for r in rows)
                if count >= rules["per_person"]:
                    return (f"{who} already got {count} messages from Kairos today, the daily limit of "
                            f"{rules['per_person']} per person. Nothing was sent. The owner can change the limit in "
                            "Settings > Safety.")
    if on("send_guard_block"):
        from services import send_guard
        if not readable:
            return ("Kairos refused this send: a recipient is missing, has no dot in its address, or is not a plain "
                    "address or phone number, so it could not be verified. Nothing was sent.")
        problems = await send_guard.blocking(owner, kind, emails, phones, message_text(arguments), rules, now=now,
                                             skip_hash=digest(emails, phones, message_text(arguments)))
        if problems:
            return "Kairos refused this send: " + " ".join(problems) + " Fix it and try again; nothing was sent."
    return None


def _listed(who: str, people: list[str]) -> bool:
    for entry in people:
        if entry.startswith("+"):
            if entry == who:
                return True
        elif entry.startswith("@"):
            domain = who.rsplit("@", 1)[-1]
            if "@" in who and (domain == entry[1:] or domain.endswith("." + entry[1:])):
                return True
        elif entry == who:
            return True
    return False


def after_allow(surface: str, tool: str, arguments, *, agent_id: Optional[str] = None, mcp: Optional[tuple] = None,
                facts: Optional[dict] = None, now: Optional[float] = None, owner: Optional[str] = None) -> Optional[str]:
    """The gate allowed a send: count it (items 8 and 22's 72 hours) and mark this turn as one that sent (item 21).
    A count that cannot be written refuses the send."""
    if not any_on():
        return None
    kind = send_kind(tool, arguments, mcp)
    if kind is None:
        return None
    try:
        owner = owner or owner_of(surface, agent_id)
        emails, phones, _ = recipients(tool, arguments, facts)
        bot = _bot_of(surface, agent_id)
        if on("send_daily_limits") or on("send_guard_block"):
            note_send(owner, f"bot:{bot}" if bot else "you", kind, emails, phones,
                      digest(emails, phones, message_text(arguments)), now)
        if on("delete_after_send_guard"):
            note_sent_ids(surface, [], now)
    except Exception as problem:
        return f"Kairos could not record this send for today's limits ({type(problem).__name__}), so nothing was sent."
    return None


def note_result(surface: str, tool: str, arguments, result_text: str, mcp: Optional[tuple] = None) -> None:
    """After a call ran: a send's returned ids join this turn's record; a read's text may read them back."""
    if on("sent_proof") and send_kind(tool, arguments, mcp):
        note_proof(surface, tool, result_text)
    if not on("delete_after_send_guard"):
        return
    if send_kind(tool, arguments, mcp):
        ids = ids_in_result(result_text)
        with _lock:
            rows = _turn_sends.get(surface) or []
            if rows and not rows[-1]["ids"]:
                rows[-1]["ids"] = set(ids)
            elif ids:
                note_sent_ids(surface, ids)
    else:
        note_read(surface, result_text)


# -- "sent" means proven (item 25) ---------------------------------------------------------------------------

_proof: dict[str, list[dict]] = {}
CLAIM = re.compile(r"\b(?:i(?:'ve| have)?\s+(?:just\s+)?sent|(?:has|have|was|were|been)\s+(?:been\s+)?sent|"
                   r"(?:email|message|reply|text|it)\s+(?:is|was|has been)?\s*sent|sent\s+(?:it|the|your|that|an?)\b|"
                   r"went out|is on its way)\b", re.I)


def note_proof(surface: str, tool: str, result_text: str, now: Optional[float] = None) -> None:
    """A send tool answered: keep the message id it returned (or None when it returned none)."""
    now = time.time() if now is None else now
    ok = not str(result_text or "").lstrip().startswith(("Not ", "Stopped", "Tool error", "Error"))
    if not ok:
        return
    with _lock:
        rows = [r for r in _proof.get(surface, []) if now - r["at"] <= TURN_SECONDS]
        rows.append({"at": now, "ids": ids_in_result(result_text), "tool": tool})
        _proof[surface] = rows


def proof_reply(surface: str, reply: str, now: Optional[float] = None) -> str:
    """The reply as saved. A claim of "sent" with no send that returned a message id this turn gets a plain note; one
    with an id the reply does not carry gets the id appended. Never changes a reply that does not claim a send."""
    if not on("sent_proof") or not isinstance(reply, str) or not CLAIM.search(reply):
        return reply
    now = time.time() if now is None else now
    rows = [r for r in _proof.get(surface, []) if now - r["at"] <= TURN_SECONDS]
    ids = [i for r in rows for i in r["ids"]]
    if not ids:
        return (reply.rstrip() + "\n\nKairos check: no send returned a message id in this turn, so \"sent\" is not "
                "proven. Check Sent before relying on it.")
    if not any(i in reply for i in ids):
        return reply.rstrip() + f"\n\n(Message id from Sent: {ids[-1]})"
    return reply
