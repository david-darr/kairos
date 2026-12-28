"""A send guard for email: duplicates, daily totals, money or legal wording, wrong dates (2.4.0, a user's field report;
host feature `send_guard`).

Before: once a send was allowed (a standing rule, an Auto chat, a run's approval), nothing looked at what it said: the
same message could go twice, a run could send dozens in a day, and a "Monday, December 22" that is really a Tuesday
went out as written.

`check(message, owner)` reads the message Kairos is about to send (core/email_send.py validate's result) and the
owner's own send ledger, and lists what needs a person's eye:
- the same recipients, subject and body already sent within DUPLICATE_HOURS;
- more than DAILY_LIMIT sends today, or more than PER_RECIPIENT_DAILY to one address (only while
  send_daily_limits is off: with it on, the limits the owner set in Settings > Safety decide);
- a weekday that does not match its date;
- with the owner's money_check switch on (Settings > Safety, off to start): wording about money (amounts, payments, bank
  details, invoices) or legal matters (contracts, settlements, notices), or a date that has already passed.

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

from core.accounts import same_person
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


def _went_out(owner: str) -> list[dict]:
    """What this person sent, or may have sent, also before they turned sign-in on."""
    return [r for r in _ledger() if r.get("outcome") in ("sent", "unsure") and same_person(r.get("owner"), owner)]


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


def _twin(message: dict, rows: list, now: float) -> Optional[dict]:
    digest = fingerprint(message)
    return next((r for r in reversed(rows) if r.get("hash") == digest and now - r["at"] <= DUPLICATE_HOURS * 3600), None)


def _went(at: float) -> str:
    """The time it went, not how long ago: a yes covers these very words (services/task_park.covers), later too."""
    went = datetime.fromtimestamp(at).astimezone()
    return f"{went:%B} {went.day} at {went:%I:%M:%S %p}".replace(" 0", " ")


def already(messages: list, owner: str, now: Optional[float] = None) -> list[str]:
    """Which of these emails went to the same people today, or may have: one line each, for a list's own approval card."""
    if not enabled():
        return []
    now = time.time() if now is None else now
    mine = _went_out(owner)
    out = []
    for message in messages:
        twin = _twin(message, mine, now)
        if twin:
            out.append(f"The same email to {', '.join(message.get('to') or [])} "
                       + (f"already went on {_went(twin['at'])}." if twin["outcome"] == "sent"
                          else f"was sent on {_went(twin['at'])} and got no answer, so they may already have it."))
    return list(dict.fromkeys(out))


def check(message: dict, owner: str, now: Optional[float] = None) -> list[str]:
    """What needs a person's eye before this send. Empty: nothing found."""
    if not enabled():
        return []
    now = time.time() if now is None else now
    found = []
    mine = _went_out(owner)
    twin = _twin(message, mine, now)
    if twin:
        when = _went(twin["at"])
        found.append(f"The same email went to the same people on {when}." if twin["outcome"] == "sent" else
                     f"The same email was sent to the same people on {when} and got no answer, so they may already have it.")
    start = datetime.fromtimestamp(now).astimezone().replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
    today = [r for r in mine if r["at"] >= start]
    from core import host_features
    counted = host_features.enabled("send_daily_limits")   # the owner's own daily limits decide then (core/send_rules.py)
    if not counted and len(today) >= DAILY_LIMIT:
        found.append(f"This would be email {len(today) + 1} sent today (more than {DAILY_LIMIT}).")
    for address in [a.lower() for a in (message.get("to") or []) + (message.get("cc") or [])]:
        count = sum(address in (r.get("to") or []) for r in today)
        if not counted and count >= PER_RECIPIENT_DAILY:
            found.append(f"{address} has already had {count} emails today.")
    text = f"{message.get('subject') or ''}\n{message.get('body') or ''}"
    strict = _money_check(owner)
    if strict and MONEY.search(text):
        found.append(f"It talks about money (\"{MONEY.search(text).group(0).strip()}\").")
    if strict and LEGAL.search(text):
        found.append(f"It has legal wording (\"{LEGAL.search(text).group(0).strip()}\").")
    found.extend(p for p in date_problems(text, datetime.fromtimestamp(now).astimezone().date())
                 if strict or "already passed" not in p)   # mail often names a past date; a wrong weekday is a slip
    return found[:8]


def _money_check(owner: str) -> bool:
    """The owner's switch for money, legal wording and past dates (Settings > Safety). Unreadable settings: check."""
    from core import send_rules
    try:
        return bool(send_rules.settings(owner).get("money_check"))
    except send_rules.SettingsUnreadable:
        return True


def card_note(found: list[str]) -> str:
    return "Kairos held this send for a check:\n- " + "\n- ".join(found) + "\n\n"


# -- the blocking checks (field report items 12 and 22; host feature send_guard_block) ----------------------------
# The same kind of look as check(), for emails, texts and connector sends, but each finding REFUSES the send: nothing is
# held for an OK, and no level, saved rule or model can answer it. Each check that cannot run refuses too.

RECENT_HOURS = 72
AI_WORDS = ("kairos", "artificial intelligence", "language model", "chatbot", "an ai", "ai assistant", "ai-generated",
            "ai generated", "generated by ai", "written by ai", "as an ai", "claude", "chatgpt", "openai")
# An unfilled blank: {{x}}, <<x>>, {first_name}, [Name], TBD. Which bracket is a blank and which a tag: `unfilled`.
_SURE_BLANK = re.compile(r"\{\{[^{}\n]{1,40}\}\}|<<[^<>\n]{1,40}>>|\bTBD\b|\bXXX+\b|\bLorem ipsum\b")
_BRACE = re.compile(r"(?<![A-Za-z{\\])\{([A-Za-z][A-Za-z0-9 _.'-]{0,30})\}(?!\})")
_BRACKET = re.compile(r"\[([A-Za-z][A-Za-z0-9 _/'.-]{0,30})\]")
# What a blank asks for: its last word is one of _SLOT and the words before it only say which one.
_SLOT = frozenset("""name firstname lastname surname fullname username nickname initials company organization organisation
    employer business client customer recipient sender contact person candidate date day time month year weekday amount price
    cost total sum number phone email address city location venue place link url website title position role department topic
    subject reason details description signature project value blank placeholder tba tbc""".split())
_WHICH = frozenset("""first last full middle given family legal preferred start end due meeting event project product team order
    invoice client customer company recipient sender contact account phone mobile street email job school hotel restaurant delivery
    payment business hiring manager agreed specific relevant exact correct the their his her a an and or of for""".split())
_FILL_IN = frozenset(("enter", "add", "fill", "type", "put"))
# A tag or a ticket and not a blank, in the writer's own text too.
_TAGS = frozenset(("external", "external email", "internal", "confidential", "encrypted", "secure", "redacted", "sic"))
_TICKET = re.compile(r"(?:(?i:ticket|case|ref|issue|request|order|invoice|incident|bug|task|po|id|no)\.? )?(?:[A-Z][A-Z0-9]{0,9}[-_ ]?)?\d{2,}")
_LINK_AFTER = re.compile(r"\((?:https?:|mailto:|tel:|[/#<])", re.I)
_CHECKBOX = re.compile(r"^\s*(?:[-*+]\s+)?$")
# The subject of an answer or a forward, also behind a tag a mail server put in front.
_ANSWERS = re.compile(r"\s*(?:\[[^\]\n]{1,60}\]\s*){0,4}(?:re|aw|sv|vs|fw|fwd|wg|tr|rv|enc|res|odp|antw)(?:\[\d{1,3}\])?\s*:", re.I)
_REPLY_FIELDS = frozenset(("inreplyto", "replytomessageid", "replytoid", "originalmessageid", "threadid", "conversationid",
                           "messageid", "references"))
_QUOTE_HEAD = re.compile(r"\s*[-_]{2,}\s*(?:original message|forwarded message|urspr\u00fcngliche nachricht|"
                         r"weitergeleitete nachricht|message d'origine|mensaje original|messaggio originale)\b", re.I)
_QUOTE_WROTE = re.compile(r"\s*(?:on|am|le|el|il|op|em)\s.*\b(?:wrote|schrieb|a \u00e9crit|escribi\u00f3|ha scritto|schreef|escreveu)\b"
                          r"[^:]{0,120}:\s*$", re.I)
_TIMED = re.compile(r"\b\d{1,2}:\d{2}\b|@")
_SAID = re.compile(r"\b(?:i|you|he|she|we|they|er|sie|ich|wir|elle|il|\u00e9l|ella|lui|lei|hij|zij|ele|ela)\s*[-,]?\s*(?:wrote|"
                   r"a \u00e9crit|escribi\u00f3|ha scritto|schreef|escreveu)\b|\bschrieb\s+(?:er|sie|ich|wir)\b", re.I)      # "On 3 May she wrote:" is the writer's own line
_HEAD_LINE = re.compile(r"\s*\*?(from|sent|date|to|cc|subject):\*?\s*(.*)", re.I)
_QUOTE_TAG = re.compile(r"<(/?)blockquote\b[^<>]{0,500}>", re.I)
_ADDRESS = re.compile(r"^[a-z0-9._%+'-]+@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$")


def _asks(inner: str) -> bool:
    """The words in a bracket ask for something to be filled in: [Name], [Your company], [insert date], [clientEmail]."""
    words = re.sub(r"(?<=[a-z])(?=[A-Z])", " ", inner).lower()
    words = re.findall(r"[a-z]+|\d+", re.sub(r"'s?\b", "", words))
    if not words:
        return False
    if words[0] in ("your", "insert") or words[-1] == "here" or words == ["x"]:
        return True
    if words[0] in _FILL_IN and any(w in _SLOT for w in words[1:]):
        return True
    if any(w.isdigit() for w in words):     # [Name 1], and not [Day 3]
        return "name" in words and all(w == "name" or w.isdigit() or w in _WHICH for w in words)
    return words[-1] in _SLOT and all(w in _WHICH or w in _SLOT for w in words[:-1])


def _without_quotes(text: str) -> str:
    """The writer's own part of a body: without the mail quoted in or below it. That mail is not theirs to fill in."""
    kept, at, depth = [], 0, 0
    for tag in _QUOTE_TAG.finditer(text):
        if tag.group(1):
            depth = max(0, depth - 1)
        else:
            if depth == 0:
                kept.append(text[at:tag.start()])
            depth += 1
        at = tag.end() if depth == 0 else at
    if depth == 0:
        kept.append(text[at:])      # one never closed runs to the end, as a mail program shows it
    lines = " ".join(kept).split("\n")
    out, index = [], 0
    while index < len(lines):
        line = lines[index]
        if line.lstrip().startswith((">", "&gt;")):
            index += 1
            continue
        taken = _quote_head(lines, index)
        if taken:
            below = next((n for n in lines[index + taken:] if n.strip()), "")
            if not below.lstrip().startswith((">", "&gt;")):
                break               # all of what follows is the quoted mail
            index += taken          # only its marked lines are; an answer between them is the writer's
            continue
        out.append(line)
        index += 1
    return "\n".join(out)


def _quote_head(lines: list[str], index: int) -> int:
    """How many lines from here introduce a quoted mail, 0 for none. A mail program's own line names a time of day or an address,
    and its block of From, Sent, To and Subject a time; without them the writer typed it."""
    line = lines[index][:600]
    if _QUOTE_HEAD.match(line):
        return 1
    for count in (1, 2):            # a long line wraps once
        joined = " ".join(part[:600] for part in lines[index:index + count])
        if joined.rstrip().endswith(":") and _QUOTE_WROTE.match(joined) and _TIMED.search(joined) \
                and not _SAID.search(joined):
            return count
    first = _HEAD_LINE.match(line)
    if first and first.group(1).lower() == "from" and first.group(2).strip():
        rows = [_HEAD_LINE.match(n[:600]) for n in lines[index + 1:index + 6]]
        found = {row.group(1).lower(): row.group(2) for row in rows if row}
        if re.search(r"(?<![\d.])\d{1,2}[:.]\d{2}(?![\d.])", found.get("sent") or found.get("date") or "") and "to" in found and "subject" in found:
            return 1 + max(i + 1 for i, row in enumerate(rows) if row)
    return 0


def _blank_in(text: str, *, body: bool, tags: frozenset = frozenset()) -> Optional[str]:
    """The first unfilled blank in a subject or in the writer's own text. In a text a bracket with words is a blank unless
    it is plainly something else (a tag named in the subject, a ticket, a link's words, a ticked box); a subject has tags of
    its own ([EXTERNAL], [Project X]), so there only a bracket that asks for something is one."""
    sure = _SURE_BLANK.search(text)
    if sure:
        return sure.group(0)
    for found in _BRACE.finditer(text):
        if _asks(found.group(1)):
            return found.group(0)
    for found in _BRACKET.finditer(text):
        inner = found.group(1).strip()
        link = body and _LINK_AFTER.match(text, found.end())
        if link and not re.match(r"insert\b", inner, re.I):
            continue
        if _asks(inner):
            if not (body and inner in ("x", "X") and _ticked(text, found)):
                return found.group(0)
            continue
        if body and not (inner in tags or inner.lower() in _TAGS or _TICKET.fullmatch(inner)):
            return found.group(0)
    return None


def _ticked(text: str, found) -> bool:
    """`[x] Paid`: a ticked box that starts its line, beside another box or after a dash. "[X] dollars" is a blank."""
    start = text.rfind("\n", 0, found.start()) + 1
    before = text[start:found.start()]
    if not _CHECKBOX.match(before) or text[found.end():found.end() + 1] != " ":
        return False
    return bool(before.strip()) or bool(re.search(r"(?m)^\s*(?:[-*+]\s+)?\[ \] ", text)) or found.group(1) == "x"


def unfilled(arguments) -> Optional[str]:
    """What this send still has to fill in, or None. Judged part by part: the subject of a mail this one answers was
    written by someone else, and so was the mail quoted below the text."""
    from core import send_rules
    subjects, texts, reply = [], [], False

    def walk(args) -> None:
        nonlocal reply
        for key, value in args.items():
            name = str(key).lower()
            if name in ("message", "email", "draft") and isinstance(value, dict):
                walk(value)
            elif re.sub(r"[^a-z]", "", name) in _REPLY_FIELDS and value:
                reply = True
            if key in send_rules.BODY_FIELDS and isinstance(value, (str, int, float)):
                (subjects if key in ("subject", "chat") else texts).append(str(value))

    walk(arguments if isinstance(arguments, dict) else {})
    for subject in subjects:
        answers = bool(_ANSWERS.match(subject))
        blank = None if answers and reply else _blank_in(subject, body=False)
        if blank:
            return (f"It still has a placeholder (\"{blank[:40]}\")" + (" in its subject. If that is the subject of the mail it "
                    "answers, name that mail (in_reply_to)." if answers else "."))
    tags = frozenset(m.group(1).strip() for subject in subjects for m in _BRACKET.finditer(subject))
    for text in texts:
        blank = _blank_in(_without_quotes(text), body=True, tags=tags)
        if blank:
            return f"It still has a placeholder (\"{blank[:40]}\")."
    return None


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
                   now: Optional[float] = None, skip_hash: Optional[str] = None, arguments: Optional[dict] = None) -> list[str]:
    """What makes this send refused. Empty: nothing found. `arguments`: the call, so its subject and text are told apart."""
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
    placeholder = unfilled({"body": text} if arguments is None else arguments)
    if placeholder:
        out.append(placeholder)
    try:
        own = _owner_addresses(owner)
    except Exception:
        own = set()
    for address in emails:
        out += address_problems(address) if address not in own else []
    if kind == send_rules.EMAIL and emails and rules.get("ai_check"):
        try:
            outsiders = [a for a in emails if a not in _owner_addresses(owner)]
        except Exception:
            outsiders = emails   # cannot tell which are the owner's own: treat every one as an outsider
        if outsiders:
            hit = _words_found(text, list(AI_WORDS) + list(rules.get("ai_words") or []))
            if hit:
                out.append(f"It mentions \"{hit}\" in mail to someone outside ({outsiders[0]}).")
    if kind == send_rules.TEXT and rules.get("ai_check") and phones:
        hit = _words_found(text, list(AI_WORDS) + list(rules.get("ai_words") or []))
        if hit:
            out.append(f"It mentions \"{hit}\" in a text to someone outside.")
    for who in (emails + phones) if rules.get("recent_check") else []:
        last = send_rules.sent_within(owner, who, RECENT_HOURS * 3600, now, skip_hash)
        if last is None and "@" in who:
            for row in reversed(_went_out(owner)):
                if who in (row.get("to") or []) \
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
