"""Reading mail for chats, scheduled runs, routines and bots (Email Reader build spec, 2026-11-16).

Two tools sit on top of this module (core/tool_registry.py): list_email and read_email. They reach only the mailboxes
of the Kairos user the work belongs to, and only those whose owner turned on "Let Kairos read this inbox": a Google
account in Library (the gmail.readonly grant, core/google_workspace.py) or an Email tab account (IMAP,
services/email_service.py). Nothing is stored; no attachment is downloaded.

Every field that came from a message is outside content: the caller gets it fenced (core/untrusted.py) and the turn
is marked tainted, so a send later in the same turn always asks a person (send_email's force_prompt).
"""
from __future__ import annotations

import asyncio
import base64
import html as html_lib
import json
import re
import threading
import time
from datetime import date, datetime, timedelta
from typing import Optional

from core import accounts
from core.atomic_io import read_json, write_json_atomic

LIST_MAX = 50
BODY_CAP = 20_000        # characters per message
CALL_CAP = 60_000        # characters of bodies per read_email call
DAILY_LIMITS = {"list": 500, "read": 300, "write": 300}   # per Kairos account per day, so a looping bot can't burn a mail quota
FOLDERS = ("inbox", "sent", "all")
_usage_lock = threading.Lock()


class ReadRefused(Exception):
    """A plain-language refusal the tool shows as its answer."""


# -- which mailboxes ------------------------------------------------------------------------------

def readable_accounts(user: str) -> list[dict]:
    """The mailboxes this Kairos user has turned reading on for: {email, via, id}."""
    return mailboxes(user, "read")


def mailboxes(user: str, kind: str) -> list[dict]:
    """The user's own mailboxes with a switch on: "read", "write" or "send". {email, via, id}. "any": every one of the
    user's own connected mailboxes, whatever its switches (only to say which switch is off, never to read one)."""
    from core import google_workspace as google
    from services.email_service import email_service

    # The user's own accounts (core/accounts.py own_accounts); one from before ownership only for an admin (or the single
    # local user), as the Email tab shows it. Never a member using a shared or someone else's inbox.
    shared = _is_admin(user)
    every = kind == "any"
    google_flag = {"read": "can_read_email", "write": "can_write_email", "send": "can_send_email", "any": None}[kind]
    rows = []       # (one from before sign-in, its address, (whether its switch is on, the row)): core/accounts.py since_first
    try:
        records = (google._state().get("accounts") or {})
        for item in google.status(user)["accounts"]:
            record = records.get(item["id"]) or {}
            if shared or record.get("owner") is not None:
                rows.append((accounts.older(record, user), item["email"],
                             (every or item.get(google_flag), {"email": item["email"], "via": "Google", "id": item["id"]})))
    except Exception:   # noqa: BLE001 - no Google setup is simply no Google mailboxes
        pass
    try:   # Microsoft (Outlook) accounts connected in Library, 2026-12-03: always the user's own (no older shared ones)
        from core import microsoft_graph
        capability = {"read": "mail_read", "write": "mail_write", "send": "mail_send", "any": None}[kind]
        for item in microsoft_graph._mine(microsoft_graph._load(), user):
            if item.get("email"):
                rows.append((accounts.older(item, user), item["email"], (every or microsoft_graph.allowed(item, capability),
                                                                         {"email": item["email"], "via": "Microsoft", "id": item["id"]})))
    except Exception:   # noqa: BLE001 - no Microsoft setup is simply no Outlook mailboxes
        pass
    for item in accounts.own_accounts(email_service.list_accounts(), user, shared=shared):
        on = every or {"read": item.get("read_enabled"), "write": item.get("write_enabled"),
                       "send": not item.get("send_off")}[kind]
        old = accounts.older(item, user)
        if not any(was == old and shown and email.lower() == item["email"].lower() for was, email, (shown, _) in rows):
            rows.append((old, item["email"], (on, {"email": item["email"], "via": "Email tab", "id": item["id"]})))
    return [row for on, row in accounts.since_first(rows) if on]


def _is_admin(user: str) -> bool:
    from core.auth import SINGLE_USER, auth_manager
    return user == SINGLE_USER or bool(auth_manager.is_admin(user))


def via_of(ref) -> Optional[str]:
    """Which kind of mailbox a message id from list_email belongs to: g. Gmail, m. Outlook, i. Email tab."""
    ref = ref or ""
    return "Google" if ref.startswith("g.") else "Microsoft" if ref.startswith("m.") else "Email tab" if ref.startswith("i.") else None


def _pick(user: str, account: Optional[str], via: Optional[str] = None, kind: str = "read") -> dict:
    rows = mailboxes(user, kind)
    if via:
        rows = [r for r in rows if r["via"] == via]
    from core import older_accounts

    def left_out(named=None):
        return older_accounts.left_out(user, lambda: [r for r in mailboxes(user, kind) if not via or r["via"] == via], named)
    if not rows:
        why = left_out(account)
        if why:
            raise ReadRefused(why)
        verb = {"read": "read", "write": "write in"}[kind]
        raise ReadRefused(f"No inbox has {'reading' if kind == 'read' else 'writing'} turned on. Turn on \"Let Kairos "
                          f"{verb} this inbox\" for an account in Library (Google or Microsoft) or the Email tab.")
    if not account:
        return rows[0]
    wanted = str(account).strip().lower()
    match = next((r for r in rows if r["email"].lower() == wanted), None)
    if match is None:
        raise ReadRefused(left_out(account) or f"{account} is not an inbox Kairos may {'read' if kind == 'read' else 'write in'}. Allowed: "
                          + ", ".join(r["email"] for r in rows))
    return match


# -- every allowed inbox (Kip with full access, kip_full_access) ---------------------------------------
# David, 2026-12-17: Kip reads every inbox whose "Let Kairos read this inbox" switch is on, not only the first; an
# inbox with its switch off is never read, for Kip too. The tool handlers (core/tool_registry.py) call these only for
# Kip with the feature on; every row and result is still fenced and marks the turn there.

def refuse_if_off(user: str, account: Optional[str], kind: str = "read") -> None:
    """A named inbox of the user's own whose switch is off: say so, plainly, instead of "not an inbox"."""
    if not account:
        return
    wanted = str(account).strip().lower()
    if any(r["email"].lower() == wanted for r in mailboxes(user, kind)):
        return
    if any(r["email"].lower() == wanted for r in mailboxes(user, "any")):
        verb = {"read": "read", "write": "write in"}[kind]
        raise ReadRefused(f"Reading is turned off for {account}, so Kairos does not open it. The person can turn on "
                          f"\"Let Kairos {verb} this inbox\" for it in Library or the Email tab.")


async def list_every(user: str, *, account: Optional[str] = None, **options) -> dict:
    """list_messages across every readable inbox when none is named, newest first; each row names its inbox, so
    read_email can be given it. One inbox that fails is reported, and the others still answer."""
    if account:
        refuse_if_off(user, account)
        return await list_messages(user, account=account, **options)
    boxes = mailboxes(user, "read")
    if not boxes:
        _pick(user, None)   # the usual "no inbox has reading turned on"
    limit = max(1, min(int(options.get("limit") or 20), LIST_MAX))
    rows, failed = [], []
    for box in boxes:
        try:
            got = await list_messages(user, account=box["email"], **options)
        except ReadRefused as problem:
            failed.append({"account": box["email"], "not_read": str(problem)})
            continue
        rows += [{**row, "account": got["account"]} for row in got["rows"]]
    rows.sort(key=_when, reverse=True)
    result = {"accounts": [box["email"] for box in boxes], "rows": rows[:limit]}
    if failed:
        result["not_read"] = failed
    return result


async def read_every(user: str, ref: str, account: Optional[str], run) -> dict:
    """read_message or an attachment read (`run(account)`) for a message whose inbox is not named: each readable inbox
    of the message's kind is tried until one has it. A named inbox is read as named, after the switch check."""
    if account:
        refuse_if_off(user, account)
        return await run(account)
    boxes = [box for box in mailboxes(user, "read") if box["via"] == (via_of(ref) or box["via"])]
    if len(boxes) <= 1:
        return await run(None)
    last = None
    for box in boxes:
        try:
            return await run(box["email"])
        except ReadRefused as problem:
            last = problem
    raise last


# -- daily limits ---------------------------------------------------------------------------------

def _usage_file() -> str:
    return accounts.path("email_read_usage.json")


def spend(kind: str) -> None:
    """Count one call against today's limit for the current Kairos account, refusing past it."""
    today = date.today().isoformat()
    key = f"{accounts.effective_account()}:{kind}"
    with _usage_lock:
        path = _usage_file()
        data = read_json(path, {})
        if data.get("day") != today:
            data = {"day": today}
        used = int(data.get(key) or 0)
        if used >= DAILY_LIMITS[kind]:
            raise ReadRefused(f"Today's limit of {DAILY_LIMITS[kind]} email "
                              f"{ {'list': 'searches', 'read': 'reads', 'write': 'changes'}[kind] } "
                              "is used up. It resets tomorrow.")
        data[key] = used + 1
        write_json_atomic(path, data)


# -- text helpers ---------------------------------------------------------------------------------

_DROP = re.compile(r"<(script|style|head|title)\b[^>]*>.*?</\1\s*>", re.I | re.S)
_BREAK = re.compile(r"<\s*(br|/p|/div|/li|/tr|/h[1-6]|p|div|li|tr|h[1-6])\b[^>]*>", re.I)
_TAG = re.compile(r"<[^>]+>")


def html_to_text(markup: str) -> str:
    """Readable text from an HTML email body: no tags, scripts or styles, entities decoded, blank runs collapsed."""
    if not markup:
        return ""
    text = _DROP.sub(" ", markup[:2_000_000])
    text = _BREAK.sub("\n", text)
    text = html_lib.unescape(_TAG.sub("", text))
    lines = [" ".join(line.split()) for line in text.splitlines()]
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()


def _ref_imap(row: dict) -> str:
    box = base64.urlsafe_b64encode(row["mailbox"].encode("utf-8")).decode("ascii").rstrip("=")
    return f"i.{box}.{row['uidvalidity']}.{row['uid']}"


def _parse_imap_ref(ref: str) -> tuple[str, str, str]:
    match = re.fullmatch(r"i\.([A-Za-z0-9_-]{1,400})\.(\d{1,20})\.(\d{1,20})", ref or "")
    if not match:
        raise ReadRefused("That message id is not one list_email gave for this inbox.")
    box = base64.urlsafe_b64decode(match[1] + "=" * (-len(match[1]) % 4)).decode("utf-8", errors="strict")
    return box, match[2], match[3]


def _since(value) -> Optional[date]:
    if not value:
        return None
    try:
        return datetime.strptime(str(value)[:10], "%Y-%m-%d").date()
    except ValueError:
        raise ReadRefused("since is a date like 2026-11-16.")


# -- the two operations ---------------------------------------------------------------------------

async def list_messages(user: str, *, account: Optional[str] = None, folder: str = "inbox", query: str = "",
                        since=None, unread_only: bool = False, limit: int = 20) -> dict:
    """Headers of matching messages, newest first. Returns {"account", "rows"}; rows carry a `ref` for read_email."""
    if folder not in FOLDERS:
        raise ReadRefused("folder is inbox, sent or all.")
    if not isinstance(query, str) or len(query) > 300:
        raise ReadRefused("query is text up to 300 characters.")
    limit = max(1, min(int(limit or 20), LIST_MAX))
    day = _since(since)
    box = _pick(user, account)
    spend("list")
    if box["via"] == "Google":
        from core import google_workspace as google
        parts = [query.strip()] if query.strip() else []
        if day:
            parts.append("after:" + day.strftime("%Y/%m/%d"))
        if unread_only:
            parts.append("is:unread")
        label = {"inbox": "INBOX", "sent": "SENT"}.get(folder)
        try:
            rows = await google.gmail_list(box["id"], query=" ".join(parts), label=label, limit=limit, user=user)
        except google.GoogleError as problem:
            raise ReadRefused(str(problem))
        out = [{"ref": "g." + r["id"], **{k: r[k] for k in ("from", "to", "subject", "date", "unread", "snippet")},
                "folder": "sent" if r.get("sent") else "inbox"} for r in rows]
    elif box["via"] == "Microsoft":
        from core import microsoft_graph
        try:
            rows = await microsoft_graph.mail_list(box["id"], folder=folder, query=query, since=day,
                                                   unread_only=unread_only, limit=limit)
        except microsoft_graph.MicrosoftError as problem:
            raise ReadRefused(str(problem))
        out = [{"ref": "m." + r["id"], **{k: r[k] for k in ("from", "to", "subject", "date", "unread", "snippet")},
                "folder": "sent" if r.get("sent") else "inbox"} for r in rows]
    else:
        from services.email_service import email_service
        folders = ("inbox", "sent") if folder == "all" else (folder,)
        out = []
        for name in folders:
            try:
                rows = await asyncio.to_thread(email_service.search_messages, box["id"], folder=name, text=query,
                                               since=day, unseen_only=unread_only, limit=limit)
            except (OSError, ValueError, KeyError) as problem:
                raise ReadRefused(f"Could not read {box['email']}: {problem}")
            out += [{"ref": _ref_imap(r), **{k: r[k] for k in ("from", "to", "subject", "date", "unread")},
                     "folder": name} for r in rows]
        out = out[:limit] if len(folders) == 1 else sorted(out, key=_when, reverse=True)[:limit]
    return {"account": box["email"], "rows": out}


async def watch_headers(user: str, box: dict, since: float, *, sent: bool = False,
                        unread_only: bool = False) -> list[dict]:
    """Bounded header lists for a source already authorized by the caller."""
    from datetime import timezone

    provider, ident = box["provider"], box["id"]
    spend("list")
    folder = "sent" if sent else "inbox"
    day = datetime.fromtimestamp(since, timezone.utc).date()
    if provider == "google":
        from core import google_workspace as google
        query = f"after:{int(since)}" + (" is:unread" if unread_only else "")
        rows = await google.gmail_list(ident, query=query, label=folder.upper(),
                                      limit=LIST_MAX if unread_only else 30, user=user)
        return [{**row, "ref": "g." + row["id"]} for row in rows]
    if provider == "microsoft":
        from core import microsoft_graph as graph
        graph.require(user, ident, "mail_read")
        rows = await graph.mail_list(ident, folder=folder, since=day,
                                     unread_only=unread_only, limit=LIST_MAX if unread_only else 30)
        return [{**row, "ref": "m." + row["id"]} for row in rows if row.get("id")]
    from services.email_service import email_service
    if unread_only:
        return await asyncio.to_thread(email_service.list_messages, ident, limit=100, unseen_only=True, since=day)
    if sent:
        return await asyncio.to_thread(email_service.search_messages, ident, folder="sent", since=day, limit=30)
    rows = await asyncio.to_thread(email_service.list_watch_messages, ident, since=since, limit=LIST_MAX)
    return [{**row, **({"ref": _ref_imap({**row, "mailbox": "INBOX"})} if row.get("uidvalidity") else {})} for row in rows]


async def brief_unread(user: str, since: float) -> tuple[list[dict], list[str]]:
    """The built-in Daily Brief follows its own legacy IMAP and connector mail access."""
    from services.email_service import email_service

    def find():
        boxes = [{"id": row["id"], "email": row["email"], "address": row["email"], "via": "Email tab", "provider": "imap"}
                 for row in accounts.own_accounts(email_service.list_accounts(), user, shared=_is_admin(user))]
        seen = {row["address"].casefold() for row in boxes}
        for row in readable_accounts(user):
            provider = {"Google": "google", "Microsoft": "microsoft"}.get(row["via"])
            if provider and row["email"].casefold() not in seen:
                boxes.append({**row, "address": row["email"], "provider": provider})
        return boxes
    from core import older_accounts
    with accounts.by_itself():      # nobody asked for this read just now
        boxes = find()
        older_accounts.left_out(user, find)
    unread, failed = [], []
    for box in boxes:
        try:
            unread.extend(await watch_headers(user, box, since, unread_only=True))
        except Exception:
            failed.append(box["address"])
    return unread, failed


def _when(row: dict) -> float:
    from email.utils import parsedate_to_datetime
    try:
        return parsedate_to_datetime(row.get("date") or "").timestamp()
    except (TypeError, ValueError, IndexError):
        return 0.0


async def read_message(user: str, ref: str, *, account: Optional[str] = None, thread: bool = False) -> dict:
    """One message (or, on Gmail, its whole thread) with plain-text bodies capped per message and per call."""
    if not isinstance(ref, str) or not ref:
        raise ReadRefused("id is a message id from list_email.")
    box = _pick(user, account, via=via_of(ref))
    spend("read")
    if box["via"] == "Microsoft":
        if not ref.startswith("m."):
            raise ReadRefused("That message id is not one list_email gave for this inbox.")
        from core import microsoft_graph
        try:
            rows = await microsoft_graph.mail_read(box["id"], ref[2:], thread=thread)
        except microsoft_graph.MicrosoftError as problem:
            raise ReadRefused(str(problem))
    elif box["via"] == "Google":
        if not ref.startswith("g."):
            raise ReadRefused("That message id is not one list_email gave for this inbox.")
        from core import google_workspace as google
        try:
            rows = await google.gmail_read(box["id"], ref[2:], thread=thread, user=user)
        except google.GoogleError as problem:
            raise ReadRefused(str(problem))
    else:
        from services.email_service import email_service
        mailbox, validity, uid = _parse_imap_ref(ref)
        try:
            rows = [await asyncio.to_thread(email_service.fetch_message, box["id"], mailbox, uid, validity)]
        except (OSError, ValueError, KeyError) as problem:
            raise ReadRefused(f"Could not read that message: {problem}")
    budget, out = CALL_CAP, []
    for row in rows[-20:]:
        body = str(row.get("body") or "")
        cut = min(BODY_CAP, max(budget, 0))
        clipped = len(body) > cut
        body = body[:cut]
        budget -= len(body)
        out.append({k: row.get(k, "") for k in ("from", "to", "cc", "subject", "date", "message_id")}
                   | {"body": body + ("\n[cut: the rest of this message is longer than Kairos reads at once]" if clipped else ""),
                      "attachments": list(row.get("attachments") or [])})
    return {"account": box["email"], "messages": out}


def fenced(payload: dict) -> str:
    """The text a model sees: every field from the mailbox inside the untrusted fence."""
    from core.untrusted import wrap_untrusted
    return wrap_untrusted("email", json.dumps(payload, ensure_ascii=False, indent=1))
