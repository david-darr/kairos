"""A send guard for email: duplicates, daily totals, money or legal wording, wrong dates (2.4.0, a user's field report;
host feature `send_guard`).

Before: once a send was allowed (a standing rule, an Auto chat, a run's approval), nothing looked at what it said: the
same message could go twice, a run could send dozens in a day, and a "Monday, December 22" that is really a Tuesday
went out as written.

`check(message, owner)` reads the message Kairos is about to send (core/email_send.py validate's result) and the
owner's own send ledger, and lists what needs a person's eye:
- the same recipients, subject and body already sent within DUPLICATE_HOURS;
- more than DAILY_LIMIT sends today, or more than PER_RECIPIENT_DAILY to one address;
- wording about money (amounts, payments, bank details, invoices) or legal matters (contracts, settlements, notices);
- a weekday that does not match its date, or a date with a year that has already passed.

Any finding holds the send for the person's approval: core/tool_registry.py send_email asks through the one gate
(core/permissions.py decide, force_prompt) with the findings on the card. Nothing is dropped silently: the model is told
it was held, and the ledger records each send, hold and failure. The ledger is the owner's own (core/accounts.py), and
the text it keeps is a hash, never the body.
"""
from __future__ import annotations

import hashlib
import re
import threading
import time
from datetime import date, datetime, timedelta
from typing import Optional

from core.atomic_io import read_json, write_json_atomic

FEATURE = "send_guard"
DUPLICATE_HOURS = 24
DAILY_LIMIT = 40
PER_RECIPIENT_DAILY = 3
KEEP_DAYS = 8
_LOCK = threading.Lock()

MONEY = re.compile(r"(?:[$€£¥]\s?\d|\b\d[\d,.]*\s?(?:usd|eur|gbp|dollars|euros|pounds)\b|\b(?:invoice|payment|pay now|"
                   r"wire transfer|bank (?:account|details|transfer)|routing number|iban|swift|refund|overdue|"
                   r"balance due|amount due|price increase|discount of)\b)", re.I)
LEGAL = re.compile(r"\b(?:contract|agreement|lawsuit|legal action|attorney|lawyer|settlement|liability|breach|"
                   r"terminat(?:e|ion)|cease and desist|nda|non-disclosure|indemnif\w*|notice of|binding|"
                   r"guarantee[ds]?)\b", re.I)
WEEKDAYS = {name: i for i, names in enumerate((("monday", "mon"), ("tuesday", "tue", "tues"), ("wednesday", "wed"),
                                              ("thursday", "thu", "thur", "thurs"), ("friday", "fri"),
                                              ("saturday", "sat"), ("sunday", "sun"))) for name in names}
MONTHS = {name: i + 1 for i, names in enumerate((("january", "jan"), ("february", "feb"), ("march", "mar"),
                                                ("april", "apr"), ("may",), ("june", "jun"), ("july", "jul"),
                                                ("august", "aug"), ("september", "sep", "sept"), ("october", "oct"),
                                                ("november", "nov"), ("december", "dec"))) for name in names}
_WD = "|".join(sorted(WEEKDAYS, key=len, reverse=True))
_MO = "|".join(sorted(MONTHS, key=len, reverse=True))
WEEKDAY_MONTH_DAY = re.compile(rf"\b({_WD})\.?,?\s+({_MO})\.?\s+(\d{{1,2}})(?:st|nd|rd|th)?(?:,?\s+(\d{{4}}))?\b", re.I)
WEEKDAY_DAY_MONTH = re.compile(rf"\b({_WD})\.?,?\s+(\d{{1,2}})(?:st|nd|rd|th)?\s+(?:of\s+)?({_MO})\.?(?:,?\s+(\d{{4}}))?\b", re.I)
MONTH_DAY_YEAR = re.compile(rf"\b({_MO})\.?\s+(\d{{1,2}})(?:st|nd|rd|th)?,?\s+(\d{{4}})\b", re.I)
ISO_DATE = re.compile(r"\b(\d{4})-(\d{2})-(\d{2})\b")


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _file() -> str:
    from core import accounts
    return accounts.path("send_ledger.json")


def _ledger() -> list[dict]:
    return [row for row in read_json(_file(), []) if isinstance(row, dict)]


def fingerprint(message: dict) -> str:
    to = sorted(a.lower() for a in (message.get("to") or []) + (message.get("cc") or []))
    body = " ".join(str(message.get("body") or "").split())
    raw = "\n".join([",".join(to), str(message.get("subject") or "").strip().lower(), body])
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def record(message: dict, owner: str, outcome: str, note: str = "") -> None:
    """A send, a hold or a failure, kept for KEEP_DAYS: recipients, subject, a hash of the whole, never the body."""
    now = time.time()
    with _LOCK:
        rows = [r for r in _ledger() if now - float(r.get("at") or 0) <= KEEP_DAYS * 86400]
        rows.append({"at": now, "owner": owner, "outcome": outcome, "hash": fingerprint(message),
                     "from": str(message.get("from") or "").lower()[:200],
                     "to": [a.lower() for a in (message.get("to") or []) + (message.get("cc") or [])][:50],
                     "subject": str(message.get("subject") or "")[:200], "note": str(note or "")[:400]})
        write_json_atomic(_file(), rows[-5000:])


def _date(year: int, month: int, day: int) -> Optional[date]:
    try:
        return date(year, month, day)
    except ValueError:
        return None


def date_problems(text: str, today: Optional[date] = None) -> list[str]:
    today = today or datetime.now().astimezone().date()
    out = []
    for match in list(WEEKDAY_MONTH_DAY.finditer(text)) + list(WEEKDAY_DAY_MONTH.finditer(text)):
        weekday = WEEKDAYS[match.group(1).lower()]
        if match.re is WEEKDAY_MONTH_DAY:
            month, day = MONTHS[match.group(2).lower()], int(match.group(3))
        else:
            day, month = int(match.group(2)), MONTHS[match.group(3).lower()]
        year = int(match.group(4)) if match.group(4) else None
        if year is None:
            # The nearest such date: this year's, or next year's when this year's is long past.
            year = today.year
            candidate = _date(year, month, day)
            if candidate and candidate < today - timedelta(days=60):
                year += 1
        when = _date(year, month, day)
        if when is None:
            out.append(f"\"{match.group(0)}\" is not a real date.")
        elif when.weekday() != weekday:
            out.append(f"\"{match.group(0)}\": {when.strftime('%B %d, %Y').replace(' 0', ' ')} is a "
                       f"{when.strftime('%A')}.")
        elif match.group(4) and when < today:
            out.append(f"\"{match.group(0)}\" has already passed.")
    for match in list(MONTH_DAY_YEAR.finditer(text)):
        when = _date(int(match.group(3)), MONTHS[match.group(1).lower()], int(match.group(2)))
        if when and when < today and not any(match.group(0) in p for p in out):
            out.append(f"\"{match.group(0)}\" has already passed.")
    for match in ISO_DATE.finditer(text):
        when = _date(int(match.group(1)), int(match.group(2)), int(match.group(3)))
        if when is None:
            out.append(f"\"{match.group(0)}\" is not a real date.")
        elif when < today:
            out.append(f"\"{match.group(0)}\" has already passed.")
    return list(dict.fromkeys(out))[:5]


def check(message: dict, owner: str, now: Optional[float] = None) -> list[str]:
    """What needs a person's eye before this send. Empty: nothing found."""
    if not enabled():
        return []
    now = time.time() if now is None else now
    found = []
    mine = [r for r in _ledger() if r.get("owner") == owner and r.get("outcome") == "sent"]
    digest = fingerprint(message)
    twin = next((r for r in reversed(mine) if r.get("hash") == digest and now - r["at"] <= DUPLICATE_HOURS * 3600), None)
    if twin:
        found.append(f"The same email went to the same people {round((now - twin['at']) / 3600, 1)} hours ago.")
    start = datetime.fromtimestamp(now).astimezone().replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
    today = [r for r in mine if r["at"] >= start]
    if len(today) >= DAILY_LIMIT:
        found.append(f"This would be email {len(today) + 1} sent today (more than {DAILY_LIMIT}).")
    for address in [a.lower() for a in (message.get("to") or []) + (message.get("cc") or [])]:
        count = sum(address in (r.get("to") or []) for r in today)
        if count >= PER_RECIPIENT_DAILY:
            found.append(f"{address} has already had {count} emails today.")
    text = f"{message.get('subject') or ''}\n{message.get('body') or ''}"
    if MONEY.search(text):
        found.append(f"It talks about money (\"{MONEY.search(text).group(0).strip()}\").")
    if LEGAL.search(text):
        found.append(f"It has legal wording (\"{LEGAL.search(text).group(0).strip()}\").")
    found.extend(date_problems(text, datetime.fromtimestamp(now).astimezone().date()))
    return found[:8]


def card_note(found: list[str]) -> str:
    return "Kairos held this send for a check:\n- " + "\n- ".join(found) + "\n\n"


# -- the blocking checks (field report items 12 and 22; host feature send_guard_block) ----------------------------
# The same kind of look as check(), for emails, texts and connector sends, but each finding REFUSES the send: nothing is
# held for an OK, and no level, saved rule or model can answer it. Each check that cannot run refuses too.

RECENT_HOURS = 72
AI_WORDS = ("kairos", "artificial intelligence", "language model", "chatbot", "an ai", "ai assistant", "ai-generated",
            "ai generated", "generated by ai", "written by ai", "as an ai", "claude", "chatgpt", "openai")
PLACEHOLDER = re.compile(r"(\{\{[^{}\n]{1,40}\}\}|\[[A-Za-z][A-Za-z0-9 _/'.-]{0,30}\]|<<[^<>\n]{1,40}>>|\bTBD\b|\bXXX+\b|\bLorem ipsum\b)")
_ADDRESS = re.compile(r"^[a-z0-9._%+'-]+@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$")


def address_problems(address: str) -> list[str]:
    from services import email_checks
    out = []
    if not _ADDRESS.match(address):
        domain = address.rsplit("@", 1)[-1]
        out.append(f"{address} is not a complete address ({'it has no dot in its domain' if '.' not in domain else 'its ending is not a real one'}).")
        return out
    typo = email_checks.domain_typo(address)
    if typo:
        out.append(f"{address} looks like a slip for {typo}.")
    return out


def _owner_addresses(owner: str) -> set[str]:
    from core import email_send
    return {str(a.get("email") or "").lower() for a in email_send.accounts(owner)}


def _words_found(text: str, words) -> Optional[str]:
    low = " ".join(text.lower().split())
    for word in words:
        word = word.strip().lower()
        if word and re.search(rf"(?<![a-z0-9]){re.escape(word)}(?![a-z0-9])", low):
            return word
    if re.search(r"(?<![A-Za-z])AI(?![A-Za-z])", text):
        return "AI"
    return None


async def _recent_in_gmail(owner: str, address: str, now: float) -> Optional[float]:
    """When Gmail's Sent folder last shows a message to this address within RECENT_HOURS, read as the owner. Only the
    date leaves this function: no sender, subject or body is passed on (so nothing outside needs wrapping, and no turn
    is tainted). Raises email_read.ReadRefused when it cannot be read."""
    from email.utils import parsedate_to_datetime
    from core import email_read
    boxes = [b for b in email_read.readable_accounts(owner) if b.get("via") == "Google"]
    if not boxes:
        raise email_read.ReadRefused("no Gmail inbox with reading turned on")
    newest = 0.0
    for box in boxes:
        found = await email_read.list_messages(owner, account=box["email"], folder="sent", query=f"to:{address}",
                                               since=time.strftime("%Y-%m-%d", time.localtime(now - 4 * 86400)), limit=10)
        for row in found.get("rows") or []:
            if address not in str(row.get("to") or "").lower():
                continue
            try:
                at = parsedate_to_datetime(str(row.get("date") or "")).timestamp()
            except (TypeError, ValueError, IndexError):
                at = now   # a row whose date cannot be read counts as recent
            if now - at <= RECENT_HOURS * 3600:
                newest = max(newest, at)
    return newest or None


async def blocking(owner: str, kind: str, emails: list[str], phones: list[str], text: str, rules: dict,
                   now: Optional[float] = None, skip_hash: Optional[str] = None) -> list[str]:
    """What makes this send refused. Empty: nothing found."""
    from core import email_read
    from core import safety_controls
    from core import send_rules
    now = time.time() if now is None else now
    out: list[str] = []
    out += [p for p in date_problems(text, datetime.fromtimestamp(now).astimezone().date())
            if "already passed" not in p][:3]
    preferred = (rules.get("preferred_name") or "").strip()
    if not preferred:
        try:
            from core import phone_connection
            preferred = ((phone_connection.get() or {}).get("caller_name") or "").strip()
        except Exception:
            preferred = ""
    nickname = _words_found_plain(text, [n for n in rules.get("other_names") or [] if n.lower() != preferred.lower()])
    if nickname and preferred:
        out.append(f"It calls the owner \"{nickname}\"; the owner's preferred name is {preferred}.")
    elif nickname:
        out.append(f"It uses the name \"{nickname}\" for the owner, and no preferred name is set in Settings > Safety.")
    placeholder = PLACEHOLDER.search(text)
    if placeholder:
        out.append(f"It still has a placeholder (\"{placeholder.group(0)[:40]}\").")
    try:
        own = _owner_addresses(owner)
    except Exception:
        own = set()
    for address in emails:
        out += address_problems(address) if address not in own else []
    if kind == send_rules.EMAIL and emails and rules.get("ai_check", True):
        try:
            outsiders = [a for a in emails if a not in _owner_addresses(owner)]
        except Exception:
            outsiders = emails   # cannot tell which are the owner's own: treat every one as an outsider
        if outsiders:
            hit = _words_found(text, list(AI_WORDS) + list(rules.get("ai_words") or []))
            if hit:
                out.append(f"It mentions \"{hit}\" in mail to someone outside ({outsiders[0]}).")
    if kind == send_rules.TEXT and rules.get("ai_check", True) and phones:
        hit = _words_found(text, list(AI_WORDS) + list(rules.get("ai_words") or []))
        if hit:
            out.append(f"It mentions \"{hit}\" in a text to someone outside.")
    for who in emails + phones:
        last = send_rules.sent_within(owner, who, RECENT_HOURS * 3600, now, skip_hash)
        if last is None and "@" in who:
            for row in reversed(_ledger()):
                if row.get("owner") == owner and row.get("outcome") == "sent" and who in (row.get("to") or []) \
                        and now - float(row.get("at") or 0) <= RECENT_HOURS * 3600:
                    last = float(row["at"])
                    break
        if last is None and kind == send_rules.EMAIL and "@" in who:
            try:
                last = await _recent_in_gmail(owner, who, now)
            except email_read.ReadRefused as problem:
                out.append(f"Kairos could not read Gmail Sent to see whether {who} was written to lately "
                           f"({str(problem)[:100]}).")
                continue
        if last:
            out.append(f"{who} already got a message from us {round((now - last) / 3600)} hours ago "
                       f"(within {RECENT_HOURS} hours).")
    return list(dict.fromkeys(out))[:8]


def _words_found_plain(text: str, names) -> Optional[str]:
    for name in names:
        name = name.strip()
        if name and re.search(rf"(?<![A-Za-z0-9]){re.escape(name)}(?![A-Za-z0-9])", text, re.I):
            return name
    return None
