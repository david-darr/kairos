"""core/send_rules.py's send_kind as it was before 2026-12-26, word for word (its last change before then: d6ef18b0). Frozen on purpose:
scripts/test_send_kind_kept.py compares today's rule with it, so that nothing held then is let through now. Do not change it."""
from __future__ import annotations

import re
import unicodedata
from typing import Optional

EMAIL = "email"
TEXT = "text"
CONNECTOR = "connector"

# Reach only the owner (Reach me's own caps and quiet hours bound these): never counted, never quiet-held.
SELF_ONLY = frozenset({"ring_me", "message_me", "ask_me_by_call", "notify_me_by_call", "notify_me_by_text",
                       "task_message_me"})
EMAIL_TOOLS = frozenset({"send_email", "schedule_email", "send_email_batch"})
NOT_MESSAGES = frozenset({"google_drive_share", "google_calendar_invite"})   # reach a person, but no email or text to count
TEXT_TOOLS = frozenset({"mac_messages_send", "dial_someone"})
_TEXT_WORDS = frozenset({"sms", "text", "texts", "imessage", "whatsapp", "mms", "signal", "telegram"})
_MAIL_WORDS = frozenset({"gmail", "mail", "email", "outlook", "inbox"})
_READ_WORDS = frozenset({"get", "read", "list", "search", "fetch", "find", "view", "show", "count", "lookup", "download"})
_STRONG_SEND = frozenset({"send", "reply", "forward", "post", "dm", "sms"})
_SEND_WORDS = frozenset({"send", "reply", "forward", "post", "dm", "sms", "text", "message"})
PHONE_FIELDS = frozenset({"phone", "phone_number", "phonenumber", "number", "to_number", "tonumber", "mobile", "handle",
                          "recipient_phone", "to"})
BODY_FIELDS = ("subject", "body", "text", "message", "content", "html_body", "htmlbody", "plain_text", "note", "chat")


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
    if (mcp[1] if mcp else tool.rsplit("__", 1)[-1]) in NOT_MESSAGES:
        return CONNECTOR
    emails, phones = _recipients(arguments)
    if any(w in _TEXT_WORDS for w in words) or (phones and not emails):
        return TEXT
    if any(w in _MAIL_WORDS for w in words) or emails:
        return EMAIL
    return CONNECTOR


_PHONE_SHAPE = re.compile(r"^\s*\+?[\d\s().\-]{7,20}\s*$")


def looks_like_phone(raw) -> bool:
    return isinstance(raw, str) and "@" not in raw and bool(_PHONE_SHAPE.match(unicodedata.normalize("NFKC", raw)))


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
