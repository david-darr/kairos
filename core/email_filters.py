"""Gmail filters and a delivery check from chat (2.4.0 field runs, field report item 44; host feature `gmail_filters_tool`).

Three tools (core/tool_registry.py): `list_email_filters` and `email_delivery_check` only read; `manage_email_filter`
creates or deletes ONE filter and always asks the person first (core/permissions.py EXPLICIT_REVIEW_TOOLS: at every
level, Full included, and after outside content). A filter can quietly hide or redirect mail, so what one may do is
narrow: its match is a sender, recipient, subject, search words or an attachment test, and its action only adds a label
(a name that already exists, or STARRED or IMPORTANT), takes off INBOX (skip the inbox) or UNREAD (mark read). It never
forwards, never touches TRASH or SPAM in either direction, and never deletes mail. Deleting a filter removes only the
filter.

The person turns it on per account in Library, with the switch named SWITCH below (GMAIL_SETTINGS_SCOPE, an incremental
Google sign-in), beside reading, writing and sending; writing must be on too. An account without them is told which
switch to turn on, and nothing is changed. The delivery check lists, for one sender over the last days, how many messages
landed in Inbox, Spam, Trash, or somewhere else (skipped the inbox), by header lists only, so a filter that hides a
sender's mail shows up. Mailbox fields in every answer are fenced as outside text.
"""
from __future__ import annotations

import re
from typing import Optional

from core import google_workspace as google

FEATURE = "gmail_filters_tool"
MAX_FIELD = 200
SWITCH = "Let Kairos manage filters in this inbox"   # Library's words (static/js/googleWorkspace.js EMAIL_SWITCH)
WRITE_SWITCH = "Let Kairos write in this inbox"
ADD_SYSTEM = ("STARRED", "IMPORTANT")
REMOVE_SYSTEM = ("INBOX", "UNREAD")
FILTER_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")


class Refused(ValueError):
    """A plain-language refusal shown as the tool's answer."""


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _account(user: str, account: Optional[str]) -> tuple[str, dict]:
    try:
        ident = google.resolve_account(user, account)
    except google.GoogleError as problem:
        raise Refused(str(problem)) from problem
    record = (google._state().get("accounts") or {}).get(ident) or {}
    off = [name for name, on in ((SWITCH, google.can_filter_email(record)), (WRITE_SWITCH, google.can_write_email(record))) if not on]
    if off:
        raise Refused(f"Gmail filters aren't turned on for {record.get('email') or 'this account'}. In Library, open Google "
                      f"Drive, choose this account and turn on {' and '.join(chr(34) + name + chr(34) for name in off)}. "
                      "Nothing was changed.")
    return ident, record


async def _label_ids(ident: str) -> dict[str, str]:
    found = await google.request("gmail", "GET", "/users/me/labels", account=ident)
    return {str(l.get("name")).casefold(): str(l.get("id")) for l in found.get("labels") or [] if isinstance(l, dict)
            and l.get("type") != "system"}


def _text(value, key: str) -> Optional[str]:
    if value is None:
        return None
    if not isinstance(value, str) or not value.strip() or len(value) > MAX_FIELD or any(c in value for c in "\r\n\x00"):
        raise Refused(f"{key} is one line of text, up to {MAX_FIELD} characters.")
    return value.strip()


def check_filter(args: dict) -> dict:
    """The criteria and the plain action fields of a filter, or Refused. No label ids yet (names are resolved later)."""
    unknown = sorted(set(args) - {"from", "to", "subject", "query", "has_attachment", "add_labels", "skip_inbox",
                                  "mark_read", "star", "important", "account", "action"})
    if unknown:
        raise Refused(f"{', '.join(unknown)} cannot be part of a filter here. A filter only labels, stars, marks read or "
                      "skips the inbox; it never forwards, trashes or deletes.")
    criteria = {}
    for key in ("from", "to", "subject", "query"):
        value = _text(args.get(key), key)
        if value:
            criteria[key] = value
    if args.get("has_attachment") is True:
        criteria["hasAttachment"] = True
    if not criteria:
        raise Refused("Say what the filter matches: from, to, subject, query or has_attachment.")
    labels = args.get("add_labels") or []
    if not isinstance(labels, list) or len(labels) > 5 or any(not isinstance(l, str) or not l.strip() or len(l) > 100 for l in labels):
        raise Refused("add_labels is up to 5 existing label names.")
    if any(l.strip().upper() in ("TRASH", "SPAM", "INBOX", "UNREAD") for l in labels):
        raise Refused("A filter never adds Trash or Spam. Use skip_inbox or mark_read for those effects.")
    action = {"labels": [l.strip() for l in labels], "skip_inbox": bool(args.get("skip_inbox")),
              "mark_read": bool(args.get("mark_read")), "star": bool(args.get("star")), "important": bool(args.get("important"))}
    if not (action["labels"] or action["skip_inbox"] or action["mark_read"] or action["star"] or action["important"]):
        raise Refused("Say what the filter does: add_labels, skip_inbox, mark_read, star or important.")
    return {"criteria": criteria, "action": action}


def describe(plan: dict) -> str:
    """The sentence the approval card shows."""
    crit = ", ".join(f"{k} {v}" for k, v in plan["criteria"].items())
    act = plan["action"]
    does = [f"label {name}" for name in act["labels"]] + [t for t, on in (("skip the inbox", act["skip_inbox"]),
            ("mark as read", act["mark_read"]), ("star", act["star"]), ("mark important", act["important"])) if on]
    return f"Mail matching {crit}: {', '.join(does)}."


async def list_filters(user: str, account: Optional[str] = None) -> dict:
    ident, record = _account(user, account)
    found = await google.request("gmail", "GET", "/users/me/settings/filters", account=ident)
    rows = []
    for item in found.get("filter") or []:
        if not isinstance(item, dict):
            continue
        action = item.get("action") or {}
        rows.append({"id": item.get("id"), "criteria": item.get("criteria") or {},
                     "adds": action.get("addLabelIds") or [], "removes": action.get("removeLabelIds") or [],
                     "forwards": bool(action.get("forward"))})
    return {"account": record.get("email"), "filters": rows[:100]}


async def create_filter(user: str, args: dict, plan: dict) -> dict:
    ident, record = _account(user, args.get("account"))
    action = plan["action"]
    ids = await _label_ids(ident) if action["labels"] else {}
    add, remove = [], []
    for name in action["labels"]:
        if name.casefold() not in ids:
            raise Refused(f"No label called {name!r} yet. Make it in Gmail first; a filter here only uses existing labels.")
        add.append(ids[name.casefold()])
    if action["star"]:
        add.append("STARRED")
    if action["important"]:
        add.append("IMPORTANT")
    if action["skip_inbox"]:
        remove.append("INBOX")
    if action["mark_read"]:
        remove.append("UNREAD")
    body = {"criteria": plan["criteria"], "action": {"addLabelIds": add, "removeLabelIds": remove}}
    made = await google.request("gmail", "POST", "/users/me/settings/filters", body=body, account=ident)
    return {"account": record.get("email"), "created": made.get("id"), "does": describe(plan)}


async def delete_filter(user: str, filter_id, account: Optional[str] = None) -> dict:
    if not isinstance(filter_id, str) or not FILTER_ID.fullmatch(filter_id):
        raise Refused("filter_id is an id from list_email_filters.")
    ident, record = _account(user, account)
    await google.request("gmail", "DELETE", f"/users/me/settings/filters/{filter_id}", account=ident)
    return {"account": record.get("email"), "deleted": filter_id}


LOCATIONS = (("inbox", "in:inbox"), ("spam", "in:spam"), ("trash", "in:trash"),
             ("elsewhere", "-in:inbox -in:spam -in:trash -in:sent -in:drafts"))


async def delivery_check(user: str, sender: str, days: int = 7, account: Optional[str] = None) -> dict:
    """Where a sender's recent mail went. Header lists only; nothing is changed. Needs reading, not filter permission."""
    sender = _text(sender, "sender")
    if not sender or not re.fullmatch(r"[A-Za-z0-9._%+@*-]{3,200}", sender):
        raise Refused("sender is an email address or a domain such as news.example.test.")
    if type(days) is not int or not 1 <= days <= 60:
        raise Refused("days is a whole number from 1 to 60.")
    try:
        ident = google.resolve_account(user, account)
        found = {}
        for name, where in LOCATIONS:
            rows = await google.gmail_list(ident, query=f"from:{sender} newer_than:{days}d {where}", limit=20, user=user)
            found[name] = [{"id": r.get("id"), "subject": r.get("subject"), "date": r.get("date")} for r in rows[:5]]
            found[name + "_count"] = len(rows)
    except google.GoogleError as problem:
        raise Refused(str(problem)) from problem
    total = sum(found[name + "_count"] for name, _ in LOCATIONS)
    verdict = ("no mail from this sender in that time" if not total else
               "arrived in the inbox" if found["inbox_count"] else
               "arrived but is in Spam" if found["spam_count"] else
               "arrived but is in Trash" if found["trash_count"] else
               "arrived but skipped the inbox (a filter or archive)")
    return {"sender": sender, "days": days, "verdict": verdict, **found}
