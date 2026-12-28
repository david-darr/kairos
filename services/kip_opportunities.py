"""Kip's opportunities, kept in shadow (2.4.0, stage 7, Kip §1 and the §3 dry run).

Behind the host feature kip_shadow, on by default. Each finding Kip's daily loop sees (services/front_desk_proactive.py)
becomes one versioned opportunity per account, keyed by source, reason and occurrence. Only references are kept: the
finding's opaque id, a digest of what it observed (so a changed source shows as a new revision and the older evidence
is superseded while the contact counts stay), the due and expiry times, and the counts drafted, delivered and acted.
Never the title, sender, address or any message text.

A tick that records opportunities (observe) first claims a short renewable lease with a fencing token: a stalled
worker whose lease another took records nothing. mark() (a count going up after a note, a notification or a person's
action) is not fenced: it runs in the one process under the store lock. An opportunity that its source stops reporting
for a day is resolved. The revision digest is salted per account, so it cannot be used to confirm a guessed title.

preview() is the §3 dry run: what would happen if Kip contacted the person now, rechecked at that moment (STOP, quiet
hours, the bot's notifications, Reach me set up or not, the order of ways), with the idempotency key the one contact
would carry. It never sends: Kip's outreach stays off until it is turned on separately.
"""
import hashlib
import json
import logging
import time
import uuid
from typing import Optional

from services import front_desk_watch as store
from services.front_desk import called

FEATURE = "kip_shadow"
KEEP = 500
LEASE_SECONDS = 120
STATES = ("observed", "drafted", "delivered", "acted", "expired", "resolved")
FINAL = ("acted", "expired", "resolved")
logger = logging.getLogger(__name__)
WORKER = uuid.uuid4().hex   # this process's worker id


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _digest(*parts) -> str:
    return hashlib.sha256(json.dumps(parts, sort_keys=True, default=str).encode()).hexdigest()[:20]


def _read() -> dict:
    data = store.read("opportunities")
    return data if isinstance(data, dict) else {}


# -- the lease ---------------------------------------------------------------------------------------------

def claim(now: float, holder: str = WORKER) -> Optional[int]:
    """Take or renew the account's lease; the fencing epoch, or None while another holder's lease is live."""
    with store.LOCK:
        data = _read()
        lease = data.get("lease") or {}
        if lease.get("holder") not in (None, holder) and lease.get("until", 0) > now:
            return None
        epoch = lease.get("epoch", 0) + (0 if lease.get("holder") == holder and lease.get("until", 0) > now else 1)
        data["lease"] = {"holder": holder, "epoch": epoch, "until": now + LEASE_SECONDS}
        store.write("opportunities", data)
        return epoch


def release(epoch: int, holder: str = WORKER) -> None:
    with store.LOCK:
        data = _read()
        lease = data.get("lease") or {}
        if (lease.get("holder"), lease.get("epoch")) == (holder, epoch):
            data["lease"] = {**lease, "holder": None, "until": 0}
            store.write("opportunities", data)


def _fenced(data: dict, epoch: int, holder: str) -> bool:
    lease = data.get("lease") or {}
    return (lease.get("holder"), lease.get("epoch")) == (holder, epoch)


# -- recording ---------------------------------------------------------------------------------------------

def observe(findings, now: float, *, holder: str = WORKER) -> int:
    """Record what the daily loop saw: new opportunities, new revisions, and the ones that expired. The number written
    (0 when another worker holds the lease)."""
    epoch = claim(now, holder)
    if epoch is None:
        return 0
    try:
        zone = (store.settings() or {}).get("zone", "UTC")
        with store.LOCK:
            data = _read()
            if not _fenced(data, epoch, holder):
                return 0
            rows = data.setdefault("items", {})
            salt = data.setdefault("salt", uuid.uuid4().hex)
            changed = 0
            ended = []
            for finding in findings or ():
                key = _digest(finding.get("source"), finding.get("kind"), finding.get("id"))
                revision = _digest(salt, finding.get("signals"), finding.get("due_at"), finding.get("title"), finding.get("ref"))
                row = rows.get(key)
                if row is None:
                    rows[key] = row = {"id": key, "source_kind": finding.get("source"), "reason": finding.get("kind"),
                                       "occurrence": finding.get("id"), "source_revision": revision, "revisions": 1,
                                       "state": "observed", "first_seen": now, "zone": zone,
                                       "counts": {"drafted": 0, "delivered": 0, "acted": 0}, "last_contact_at": None}
                    changed += 1
                elif row["source_revision"] != revision and row["state"] not in FINAL:
                    # A newer source revision: the old evidence is superseded, the contact history stays.
                    row.update(source_revision=revision, revisions=row.get("revisions", 1) + 1, state="observed")
                    changed += 1
                row.update(due_at=finding.get("due_at"), expires_at=finding.get("expires_at"), seen_at=now,
                           next_check=now + 15 * 60)
            for row in rows.values():
                if row["state"] in FINAL:
                    continue
                if (row.get("expires_at") or now + 1) <= now:
                    row["state"] = "expired"
                    changed += 1
                    ended.append(row["id"])
                elif (row.get("seen_at") or now) < now - 86400:
                    row["state"] = "resolved"   # its source has not reported it for a day
                    changed += 1
                    ended.append(row["id"])
            if len(rows) > KEEP:
                for key in sorted(rows, key=lambda k: rows[k].get("seen_at") or 0)[:len(rows) - KEEP]:
                    rows.pop(key)
            store.write("opportunities", data)
        _resolved(ended, now)
        return changed
    finally:
        release(epoch, holder)


def _resolved(opportunity_ids, now: float) -> None:
    """A resolved, expired or acted-on source cancels Kip's contacts still queued for it (host feature
    kip_contact_intents). Bookkeeping only: it never changes what was recorded here."""
    from core import host_features
    if not opportunity_ids or not host_features.enabled("kip_contact_intents"):
        return
    try:
        from services import kip_contact
        for ident in opportunity_ids:
            kip_contact.cancel_for(opportunity_id=ident, now=now)
    except Exception:
        logger.debug("Kip's contacts for a resolved source were not cancelled", exc_info=True)


def mark(occurrences, step: str, now: float) -> None:
    """A drafted note, a delivered notification or a person's action on items with these finding ids."""
    if step not in ("drafted", "delivered", "acted", "resolved"):
        raise ValueError(step)
    wanted = set(occurrences or ())
    with store.LOCK:
        data = _read()
        for row in (data.get("items") or {}).values():
            if row.get("occurrence") in wanted and row["state"] not in ("expired",):
                if step in row["counts"]:
                    row["counts"][step] += 1
                if step == "delivered":
                    row["last_contact_at"] = now
                if STATES.index(step) > STATES.index(row["state"]) or step == "resolved":
                    row["state"] = step
        store.write("opportunities", data)
        ended = [row["id"] for row in (data.get("items") or {}).values()
                 if row.get("occurrence") in wanted and row["state"] in FINAL]
    _resolved(ended, now)


def safely(function, *args, **kwargs):
    """Shadow bookkeeping never changes what the daily loop does."""
    if not enabled():
        return None
    try:
        return function(*args, **kwargs)
    except Exception:
        logger.debug("Kip opportunity bookkeeping skipped", exc_info=True)
        return None


# -- the dry run -------------------------------------------------------------------------------------------

def preview(opportunity: dict, now: float, *, account: Optional[str] = None, step: str = "first") -> dict:
    """What contacting the person about this opportunity would do now. Nothing is sent."""
    from core import accounts, reach_me
    from services.agent_service import agent_service

    account = account or accounts.effective_account()
    bot = store.bot_id()
    settings = reach_me.load(account)
    held = None
    if opportunity.get("state") in FINAL:
        held = "Nothing to contact about: this is " + opportunity["state"] + "."
    elif settings["paused"]:
        held = "STOP is on: nothing is sent until START."
    elif reach_me.quiet_until(account, now=now):
        held = "Quiet hours: it would wait until they end."
    elif bot and (agent_service.get(bot) or {}).get("notifications") is False:
        held = f"{called()}'s notifications are off."
    order = reach_me.order_for(bot, "message", account) if bot and settings["saved"] else ["app"]
    return {"opportunity": opportunity.get("id"), "would_send": False, "held": held,
            "channel": "app" if not settings["saved"] else (order[0] if order else None), "order": order,
            "idempotency_key": f"kip:{opportunity.get('id')}:{opportunity.get('source_revision')}:{step}",
            "note": f"Dry run: {called()}'s outreach is off. In-app is the default; texts and calls need their own rules."}


def listing(now: Optional[float] = None) -> dict:
    now = time.time() if now is None else now
    rows = sorted((_read().get("items") or {}).values(), key=lambda r: (r["state"] in FINAL, r.get("due_at") or 9e18))
    return {"items": [{**row, "preview": preview(row, now) if row["state"] not in FINAL else None} for row in rows[:100]],
            "checked_at": max((r.get("seen_at") or 0 for r in rows), default=None)}
