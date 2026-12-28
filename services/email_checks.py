"""Checks before an email goes, and bounces flagged after (2.4.0, a user's field report; host feature
`email_reply_checks`).

Before send_email sends (core/tool_registry.py), `findings(message, owner)` reads the sending inbox and the owner's send
ledger (services/send_guard.py) and lists what needs a person's eye:
- a domain one letter off a common mail provider's ("gmial.com");
- with the owner's new_person_check switch on (Settings > Safety, off to start): a recipient never written to and never
  heard from in this inbox;
- a recipient whose earlier mail bounced (a delivery failure notice naming the address in this inbox);
- for a reply: the newest message in the conversation is not the one being answered (something newer came in), or
  the owner's own reply to it is already in Sent.
Any finding holds the send the same way the send guard does: the one gate asks with the findings on the card. With new_person_check on,
a check that cannot read the inbox says so as a finding; otherwise it would hold every send from such a mailbox.

After a send, `bounce_sweep()` (from the scheduler's tick, every SWEEP_SECONDS) looks for delivery failures naming an
address sent to in the last BOUNCE_DAYS and tells the owner once per address (services/field_alerts.py).

Mail is read as the owner, through core/email_read.py (the inbox's own read switch and daily limit). Only addresses,
dates and counts reach the model, inside the send's answer; nothing from a message body does.
"""
from __future__ import annotations

import difflib
import re
import time
from email.utils import parsedate_to_datetime
from typing import Optional

FEATURE = "email_reply_checks"
SWEEP_SECONDS = 1800
BOUNCE_DAYS = 3
LOOK_BACK_DAYS = 90
COMMON_DOMAINS = ("gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "yahoo.com", "icloud.com",
                  "me.com", "aol.com", "proton.me", "protonmail.com", "msn.com", "comcast.net")
BOUNCE_FROM = re.compile(r"mailer-daemon|postmaster|mail delivery (sub)?system", re.I)
BOUNCE_SUBJECT = re.compile(r"undeliver|delivery status notification|delivery (has )?failed|failure notice|"
                            r"returned mail|could not be delivered|address not found", re.I)
_last_sweep: dict[str, float] = {}


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _when(row: dict) -> float:
    try:
        return parsedate_to_datetime(str(row.get("date") or "")).timestamp()
    except (TypeError, ValueError, IndexError):
        return 0.0


def _day(stamp: float) -> str:
    return time.strftime("%b %d", time.localtime(stamp)) if stamp else "an earlier day"


def _base_subject(subject) -> str:
    text = str(subject or "").strip()
    while True:
        cut = re.sub(r"^\s*(re|fwd?|aw|sv)\s*:\s*", "", text, flags=re.I)
        if cut == text:
            return " ".join(text.lower().split())
        text = cut


def _addresses(field) -> list[str]:
    items = field if isinstance(field, list) else [field]
    return [a.lower() for item in items for a in re.findall(r"[\w.+'-]+@[\w-]+(?:\.[\w-]+)+", str(item or ""))]


def domain_typo(address: str) -> Optional[str]:
    """The common provider an address's domain is one slip away from, or None."""
    domain = address.rsplit("@", 1)[-1].lower()
    if domain in COMMON_DOMAINS:
        return None
    close = difflib.get_close_matches(domain, COMMON_DOMAINS, n=1, cutoff=0.85)
    return close[0] if close else None


def _is_bounce(row: dict) -> bool:
    return bool(BOUNCE_FROM.search(str(row.get("from") or "")) or BOUNCE_SUBJECT.search(str(row.get("subject") or "")))


async def _rows(owner: str, account: str, query: str, folder: str = "all", limit: int = 10) -> list[dict]:
    from core import email_read
    found = await email_read.list_messages(owner, account=account, folder=folder, query=query, limit=limit,
                                           since=time.strftime("%Y-%m-%d", time.localtime(time.time() - LOOK_BACK_DAYS * 86400)))
    return list(found.get("rows") or [])


def _ledger_sent(owner: str) -> set[str]:
    from services import send_guard
    return {a for row in send_guard._went_out(owner) if row.get("outcome") == "sent"
            for a in row.get("to") or []}


def _new_people(owner: str) -> bool:
    """The owner's switch for a first email to someone new (Settings > Safety). Unreadable settings: check."""
    from core import send_rules
    try:
        return bool(send_rules.settings(owner).get("new_person_check"))
    except send_rules.SettingsUnreadable:
        return True


async def findings(message: dict, owner: str) -> list[str]:
    """What needs a person's eye before this message goes; [] when nothing does or the feature is off."""
    if not enabled():
        return []
    from core import email_read
    account = message.get("from")
    recipients = [a.lower() for a in (message.get("to") or []) + (message.get("cc") or [])][:10]
    out: list[str] = []
    strict = _new_people(owner)
    sent_before = _ledger_sent(owner)
    for address in recipients:
        typo = domain_typo(address)
        if typo:
            out.append(f"{address}: the domain looks like a slip for {typo}.")
    try:
        for address in recipients:
            rows = await _rows(owner, account, address)
            bounces = [r for r in rows if _is_bounce(r)]
            if bounces:
                out.append(f"Earlier mail to {address} bounced ({_day(max(map(_when, bounces)))}); check the address.")
            elif strict and address not in sent_before and not [r for r in rows if not _is_bounce(r)]:
                out.append(f"{address} is a new address: nothing sent to or received from it here before. "
                           "Check the spelling.")
        if message.get("in_reply_to") and recipients:
            out += await _reply_findings(message, owner, account, recipients[0])
    except email_read.ReadRefused as problem:
        if strict:   # otherwise a mailbox Kairos may not read would hold every send
            out.append(f"Kairos could not check this inbox first ({str(problem)[:160]}).")
    return out


async def _reply_findings(message: dict, owner: str, account: str, address: str) -> list[str]:
    """For a reply: is the message being answered still the newest, and is the reply not already in Sent?"""
    from core import email_read
    base = _base_subject(message.get("subject"))
    thread = [r for r in await _rows(owner, account, address, limit=20)
              if not _is_bounce(r) and _base_subject(r.get("subject")) == base]
    if not thread:
        return []
    thread.sort(key=_when, reverse=True)
    newest = thread[0]
    if newest.get("folder") == "sent":
        return [f"A reply in this conversation is already in Sent ({_day(_when(newest))}). Check it is not a repeat."]
    read = await email_read.read_message(owner, newest["ref"], account=account)
    latest = (read.get("messages") or [{}])[-1]
    wanted = str(message.get("in_reply_to") or "").strip().strip("<>")
    if wanted and str(latest.get("message_id") or "").strip().strip("<>") not in ("", wanted):
        return [f"A newer message in this conversation came in ({_day(_when(newest))}) than the one being answered. "
                "Read it before replying."]
    return []


def sweep_due(account_id: str, now: Optional[float] = None) -> bool:
    now = time.time() if now is None else now
    if not enabled() or now - _last_sweep.get(account_id, 0) < SWEEP_SECONDS:
        return False
    _last_sweep[account_id] = now
    return True


async def bounce_sweep(now: Optional[float] = None) -> list[str]:
    """Tell this account's owner once about a delivery failure naming an address they sent to lately. Returns the addresses."""
    from core import accounts, email_read
    from services import field_alerts, send_guard
    now = time.time() if now is None else now
    recent: dict[tuple, float] = {}
    for row in send_guard._ledger():
        if row.get("outcome") == "sent" and now - float(row.get("at") or 0) <= BOUNCE_DAYS * 86400 and row.get("from") \
                and accounts.mine(row.get("owner")):
            for address in row.get("to") or []:
                key = (row.get("owner"), row["from"], address)
                recent[key] = max(recent.get(key, 0), float(row["at"]))
    flagged = []
    for (owner, account, address), at in recent.items():
        try:
            with accounts.by_itself():
                rows = await _rows(owner, account, address, folder="inbox")
        except email_read.ReadRefused:
            continue
        if any(_is_bounce(r) and _when(r) >= at - 60 for r in rows):
            flagged.append(address)
            await field_alerts.tell_owner(f"bounce:{owner}:{address}:{int(at)}",
                                          f"An email to {address} from {account} bounced: it was not delivered. "
                                          "Check the address before sending again.")
    return flagged
