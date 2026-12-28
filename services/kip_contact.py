"""Kip reaching the owner, and finishing what was asked (2.4.0 Kip §3 and §4; host features `kip_contact_intents`,
on, and `kip_outreach_live`, off).

Contact intents (§3). One intent per opportunity occurrence, source revision and escalation step, keyed exactly like
the dry run's idempotency key (services/kip_opportunities.preview). Everything that could stop it is checked again
immediately before dispatch (`dispatch()`): STOP, quiet hours, Kip's notifications, Reach me set up or not, the
opportunity still open. Default way: in the app. Only `kip_outreach_live` lets a dispatch go out, through Reach me's
own message_me with the intent's key as its idempotency key (a retry is the same message); while it is off, and it
stays off until David says yes, every dispatch is recorded as a dry run and nothing is sent. A timeout with unknown
delivery waits (`unknown`); nothing ever dials on an ambiguous receipt. STOP or a resolved source cancels what is
still queued (`cancel_for`). `call_rule()` says whether one call would be allowed (an urgent text unanswered for 5
minutes, more than 5 minutes left, no call yet for this occurrence); a call cap never moves to another route.
`urgent_call()` makes that one call through Reach me's call_me, live only.

Live (David's yes, 2026-12-18, `kip_outreach_live` still off by default): every send and call first asks the one gate,
core/permissions.decide, as Kip (Stop everything, his level and his own Settings switches all hold there); an approval
the person gave is checked against its bound payload digest, recipients and expiry; then everything is checked again
just before it goes out. Reach me keeps quiet hours, the pause and its own activity log. Each send or call leaves a
receipt, done only when it was verified (sent, or the call answered).

A decision record is made only when the gate stops a contact for a row of core/full_autonomy.py's table (host feature
`full_autonomy`, Kip's full access on): `_ask()`. Any other contact goes out through the gate with no card. Approving the
card (`decide()`) approves that one parked step and plans the contact again, so the next pass goes through every check
and the same gate once more.

Approval binding (§4). `bind()` ties a person's approval to the exact payload digest, the recipient set, the actor and
an expiry; `check()` revalidates when the person acts: changed payload or recipients mean a fresh review, an expired
or used approval is refused, and an approval is used once.

Receipts and follow-ups (§4). `receipt()` records a confirmed effect with what was verified; a step is done only when
the requested outcome is verified, otherwise it is partial and says what remains. An optional follow-up time makes it
come back in `due_follow_ups()`.

All records live in Kip's per-account store (services/front_desk_watch.py), references and digests only: never the
message text, the recipients' addresses or a source's content.
"""
from __future__ import annotations

import re
import hashlib
import json
import time
import uuid
from typing import Optional

from services import front_desk_watch as store
from services.front_desk import called

INTENTS = "kip-contacts"
APPROVALS = "kip-approvals"
RECEIPTS = "kip-receipts"
RULES = "kip-contact-rules"
DECISIONS = "kip-decisions"
ROLLBACK = "kip-contact-rollback"
FEATURE = "kip_contact_intents"
LIVE = "kip_outreach_live"
STEPS = ("first", "reminder", "urgent")
STATES = ("planned", "held", "dry_run", "queued", "sent", "unknown", "failed", "cancelled")
FINAL = ("sent", "failed", "cancelled")
KEEP = 500
APPROVAL_SECONDS = 24 * 3600
URGENT_WAIT = 5 * 60


def enabled(name: str = FEATURE) -> bool:
    from core import host_features
    return host_features.enabled(name)


def _digest(value) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, default=str).encode("utf-8")).hexdigest()


def _rows(name: str) -> dict:
    data = store.read(name)
    return data if isinstance(data, dict) else {}


def _trim(rows: dict, key: str = "created_at") -> None:
    if len(rows) > KEEP:
        for old in sorted(rows, key=lambda k: rows[k].get(key) or 0)[:len(rows) - KEEP]:
            rows.pop(old)


# -- §3 contact intents ---------------------------------------------------------------------------------------

def intent(opportunity: dict, step: str = "first", *, now: Optional[float] = None, urgent: bool = False) -> dict:
    """The one intent for this occurrence, revision and step; asking again returns the same record."""
    if step not in STEPS:
        raise ValueError("Unknown contact step")
    now = time.time() if now is None else now
    key = f"kip:{opportunity.get('id')}:{opportunity.get('source_revision')}:{step}"
    with store.LOCK:
        rows = _rows(INTENTS)
        row = rows.get(key)
        if row is None:
            row = rows[key] = {"key": key, "opportunity": opportunity.get("id"), "step": step, "urgent": bool(urgent),
                               "state": "planned", "channel": None, "created_at": now, "updated_at": now,
                               "attempts": 0, "reason": None, "acknowledged_at": None}
            _trim(rows)
            store.write(INTENTS, rows)
        return dict(row)


def _set(key: str, now: float, **fields) -> dict:
    with store.LOCK:
        rows = _rows(INTENTS)
        row = rows.get(key)
        if row is None:
            raise KeyError(key)
        row.update(fields, updated_at=now)
        store.write(INTENTS, rows)
        return dict(row)


def _opportunity(opportunity_id: str) -> Optional[dict]:
    from services import kip_opportunities
    return (kip_opportunities._read().get("items") or {}).get(opportunity_id)


GATE_WAIT = 300.0


async def _gate(tool: str, arguments: dict, title: str) -> tuple[Optional[str], Optional[str]]:
    """Ask the one gate as Kip, in his own conversation: (None when allowed, else the reason; the parked step's id when a
    row of the full_autonomy table stopped it)."""
    from core import permissions
    bot = store.bot_id()
    thread = store.main_thread_id()
    decision = await permissions.decide(surface=f"chat:{thread}" if thread else f"bot:{bot}", tool=tool,
                                        arguments=arguments, title=title, agent_id=bot, timeout=GATE_WAIT,
                                        bot_context={"own_card": "kip-contact"})
    permissions.finish_bot_call(decision, bot, None)
    return (None if decision.behavior == "allow" else (decision.reason or "not allowed")), getattr(decision, "parked", None)


def _ask(key: str, ref: str, title: str, preview: str, effect: str, parked: str, account: str, now: float) -> str:
    """The one card for a contact a row of the table stopped, bound to exactly this text and person."""
    from services import reach_me
    owner = reach_me._owner(account)
    made = decision(ref, title, preview, [owner], [effect], owner, now=now)
    with store.LOCK:
        rows = _rows(DECISIONS)
        rows[made["id"]].update(contact=key, parked=parked)
        store.write(DECISIONS, rows)
    return made["id"]


def _answered(record: dict, approve: bool, now: float) -> None:
    """The person answered a card _ask() made: the parked step gets the same answer, and a yes plans the contact again."""
    from services import parked_steps
    key = record.get("contact")
    if not key or key not in _rows(INTENTS):
        return
    try:
        parked_steps.answer(record["parked"], approve, record["actor"])
    except (KeyError, ValueError):
        return
    if record["ref"] != key:
        _set(key, now, call_state="approved" if approve else "declined")
    elif not approve:
        _set(key, now, state="cancelled", reason="the person said no")
    elif _rows(INTENTS)[key]["state"] == "held":    # cancelled meanwhile (STOP, resolved) stays cancelled
        bound = bind(record["preview"], [record["actor"]], record["actor"], now=now)
        _set(key, now, state="planned", reason=None, approval=bound["id"])


def _recheck(key: str, row: dict, now: float, account: str) -> Optional[dict]:
    """Everything again, right before it goes out. The row to return when it must not go."""
    from services import kip_opportunities
    current = _rows(INTENTS).get(key) or {}
    if current.get("state") != row["state"]:
        return dict(current)                      # stopped or cancelled while the gate waited
    opportunity = _opportunity(row["opportunity"])
    if opportunity is None or opportunity.get("state") in kip_opportunities.FINAL:
        return _set(key, now, state="cancelled", reason="the source no longer needs this")
    check = kip_opportunities.preview(opportunity, now, account=account, step=row["step"])
    if check["held"]:
        return _set(key, now, state="held", reason=check["held"], channel=check["channel"])
    return None


async def dispatch(key: str, text: str, *, now: Optional[float] = None, account: Optional[str] = None,
                   approval_id: Optional[str] = None, via: Optional[str] = None) -> dict:
    """Recheck everything now, then send (live only) or record the dry run. Never raises for a refusal.
    `approval_id`: the person's approval of exactly this text (bind()); checked and used once before it goes."""
    from core import accounts
    from services import kip_opportunities
    now = time.time() if now is None else now
    account = account or accounts.effective_account()
    row = _rows(INTENTS).get(key)
    if row is None:
        raise KeyError(key)
    if row["state"] in FINAL or row["state"] in ("queued", "unknown"):
        return row   # one dispatch per intent; an unknown delivery waits for reconciliation, never a second send
    opportunity = _opportunity(row["opportunity"])
    if opportunity is None or opportunity.get("state") in kip_opportunities.FINAL:
        return _set(key, now, state="cancelled", reason="the source no longer needs this")
    check = kip_opportunities.preview(opportunity, now, account=account, step=row["step"])
    if check["held"]:
        return _set(key, now, state="held", reason=check["held"], channel=check["channel"])
    if not enabled(LIVE):
        return _set(key, now, state="dry_run", channel=via or check["channel"],
                    reason=f"{called()}'s outreach is off: nothing was sent.")
    from services import reach_me
    bot = store.bot_id()
    if approval_id is not None:
        owner = reach_me._owner(account)
        approved = check_approval(approval_id, text, [owner], owner, now=now)
        if not approved["ok"]:
            return _set(key, now, state="held", reason=f"approval {approved['reason']}: ask the person again")
    elif row.get("approval"):
        owner = reach_me._owner(account)
        if not check_approval(row["approval"], text, [owner], owner, now=now)["ok"]:
            # The text changed or the time ran out since the person's yes: that yes is void, and the gate asks anew.
            from services import parked_steps
            parked_steps.void(row.get("parked") or "")
    refused, parked = await _gate("message_me", {"message": text}, f"{called()} wants to message you")
    if refused and parked:
        asked = _ask(key, key, f"{called()} wants to message you", text, "Sends you this message", parked, account, now)
        return _set(key, now, state="held", reason="waiting for your answer", decision=asked, parked=parked, approval=None)
    if refused:
        return _set(key, now, state="held", reason=f"not allowed: {refused}"[:300])
    stopped = _recheck(key, row, now, account)
    if stopped is not None:
        return stopped
    attempts = row["attempts"] + 1
    try:
        said = await (reach_me.message_me(account, bot, text, key, via=via) if via else
                      reach_me.message_me(account, bot, text, key))
    except reach_me.ReachRefused as refused:
        return _set(key, now, state="held", reason=str(refused)[:300], attempts=attempts)
    except TimeoutError:
        return _set(key, now, state="unknown", reason="no answer from the way it was sent; waiting to reconcile",
                    attempts=attempts)
    state = ("sent" if said.startswith(("Sent", "Already sent")) else
             "queued" if said.startswith(("Queued", "Not delivered yet")) else "failed")
    kip_opportunities.mark([opportunity.get("occurrence")], "delivered", now) if state == "sent" else None
    receipt(key, "a message to the person", verified=state == "sent",
            remaining=() if state == "sent" else [f"delivery is {state}"], now=now)
    return _set(key, now, state=state, reason=said[:300], attempts=attempts, channel=check["channel"])


async def urgent_call(key: str, reason: str, *, now: Optional[float] = None, due_at: Optional[float] = None,
                      account: Optional[str] = None) -> dict:
    """The one call an unanswered urgent text may lead to (call_rule), through Reach me's call_me. Live only; the
    gate is asked first, the rule is checked again just before dialing, and the call is marked before it rings so it
    is never made twice."""
    from core import accounts
    now = time.time() if now is None else now
    account = account or accounts.effective_account()
    rule = call_rule(key, now=now, due_at=due_at)
    if not rule["allowed"]:
        return {"called": False, "reason": rule["reason"]}
    if not enabled(LIVE):
        _set(key, now, call_state="dry_run")
        return {"called": False, "reason": f"{called()}'s outreach is off: no call was made."}
    waiting = _rows(DECISIONS).get((_rows(INTENTS).get(key) or {}).get("call_decision") or "") or {}
    if waiting.get("state") in ("open", "declined") and now < waiting["expires_at"]:
        return {"called": False, "reason": "waiting for your answer" if waiting["state"] == "open" else "the person said no"}
    if waiting.get("state") == "approved" and now >= waiting["expires_at"]:
        from services import parked_steps
        parked_steps.void(waiting["parked"])
    refused, parked = await _gate("ring_me", {"reason": reason}, f"{called()} wants to call you")
    if refused and parked:
        asked = _ask(key, f"{key}:call", f"{called()} wants to call you", reason, "Calls you once", parked, account, now)
        _set(key, now, call_state="held", call_reason="waiting for your answer", call_decision=asked)
        return {"called": False, "reason": "waiting for your answer"}
    if refused:
        _set(key, now, call_state="held", call_reason=f"not allowed: {refused}"[:300])
        return {"called": False, "reason": f"not allowed: {refused}"}
    rule = call_rule(key, now=now, due_at=due_at)
    if not rule["allowed"]:
        return {"called": False, "reason": rule["reason"]}
    from services import reach_me
    _set(key, now, called_at=now, call_state="calling")
    try:
        said = await reach_me.call_me(account, store.bot_id(), reason, f"{key}:call")
    except reach_me.ReachRefused as why:
        _set(key, now, call_state="refused", call_reason=str(why)[:300])
        return {"called": False, "reason": str(why)[:300]}
    answered = "did not answer" not in said
    _set(key, now, call_state="answered" if answered else "missed", call_reason=said[:300])
    if not answered:
        answer(key, kind="missed", now=now)       # a missed call keeps the draft private and asks again in the app
    receipt(f"{key}:call", "an urgent call to the person", verified=answered,
            remaining=() if answered else ["the person did not answer"], now=now)
    return {"called": True, "answered": answered, "reason": said[:300]}


def acknowledge(key: str, *, now: Optional[float] = None) -> dict:
    """The person read, snoozed or dismissed it (on any device)."""
    now = time.time() if now is None else now
    return _set(key, now, acknowledged_at=now)


def cancel_for(*, opportunity_id: Optional[str] = None, stop: bool = False, now: Optional[float] = None) -> int:
    """STOP cancels every intent not yet sent; a resolved source cancels its own."""
    now = time.time() if now is None else now
    count = 0
    with store.LOCK:
        rows = _rows(INTENTS)
        for row in rows.values():
            if row["state"] in FINAL or row["state"] == "unknown":
                continue
            if stop or row["opportunity"] == opportunity_id:
                row.update(state="cancelled", reason="STOP" if stop else "source resolved", updated_at=now)
                count += 1
        if count:
            store.write(INTENTS, rows)
    return count


def call_rule(key: str, *, now: Optional[float] = None, due_at: Optional[float] = None) -> dict:
    """Would one urgent call be allowed for this intent's occurrence? Evaluated only; nothing dials here."""
    now = time.time() if now is None else now
    rows = _rows(INTENTS)
    row = rows.get(key)
    if row is None:
        raise KeyError(key)
    calls = [r for r in rows.values() if r["opportunity"] == row["opportunity"] and (
        r.get("called_at") or (r["step"] == "urgent" and r["state"] in ("sent", "queued", "unknown")))]
    why = None
    if not row["urgent"]:
        why = "only an urgent text can lead to a call"
    elif row["state"] != "sent":
        why = "the text was not confirmed sent" if row["state"] != "unknown" else "the text's delivery is unknown"
    elif row["acknowledged_at"]:
        why = "the person already saw it"
    elif now - (row["updated_at"] or now) < URGENT_WAIT:
        why = "waiting five minutes for an answer first"
    elif due_at is not None and due_at - now <= URGENT_WAIT:
        why = "less than five minutes remain"
    elif calls:
        why = "already called once for this"
    return {"allowed": why is None, "reason": why, "live": enabled(LIVE)}


def listing() -> list[dict]:
    return sorted(_rows(INTENTS).values(), key=lambda r: -(r.get("updated_at") or 0))[:100]


# -- §4 approval bound to a payload digest ---------------------------------------------------------------------

def bind(payload, recipients, actor: str, *, ttl: float = APPROVAL_SECONDS, now: Optional[float] = None) -> dict:
    """What the person was shown, bound: approve it by the returned id."""
    now = time.time() if now is None else now
    record = {"id": "ap_" + uuid.uuid4().hex[:16], "payload": _digest(payload),
              "recipients": _digest(sorted({str(r).strip().lower() for r in recipients or ()})),
              "recipient_count": len(set(recipients or ())), "actor": actor, "created_at": now,
              "expires_at": now + ttl, "used_at": None}
    with store.LOCK:
        rows = _rows(APPROVALS)
        rows[record["id"]] = record
        _trim(rows)
        store.write(APPROVALS, rows)
    return {k: record[k] for k in ("id", "expires_at", "recipient_count")}


def check(approval_id: str, payload, recipients, actor: str, *, use: bool = True, now: Optional[float] = None) -> dict:
    """Revalidate when the person acts. ok only for the same payload, recipients and actor, in time, once."""
    now = time.time() if now is None else now
    with store.LOCK:
        rows = _rows(APPROVALS)
        record = rows.get(approval_id)
        if record is None:
            return {"ok": False, "reason": "unknown"}
        why = ("used" if record["used_at"] else
               "expired" if now >= record["expires_at"] else
               "actor" if record["actor"] != actor else
               "changed" if record["payload"] != _digest(payload) else
               "recipients_changed" if record["recipients"] != _digest(sorted({str(r).strip().lower()
                                                                                for r in recipients or ()})) else None)
        if why:
            return {"ok": False, "reason": why, "fresh_review": why in ("changed", "recipients_changed")}
        if use:
            record["used_at"] = now
            store.write(APPROVALS, rows)
        return {"ok": True, "reason": None}


# -- §4 receipts and follow-ups -------------------------------------------------------------------------------

def receipt(ref: str, effect: str, *, verified: bool, remaining=(), follow_up_at: Optional[float] = None,
            artifact: Optional[str] = None, now: Optional[float] = None) -> dict:
    """A confirmed effect for a plan step or intent. Done only when verified; else partial with what remains."""
    now = time.time() if now is None else now
    if not isinstance(ref, str) or not ref or not isinstance(effect, str) or not effect:
        raise ValueError("A receipt needs a reference and an effect")
    remaining = [str(r)[:200] for r in remaining or ()][:20]
    row = {"ref": ref, "effect": effect[:200], "verified": bool(verified), "remaining": remaining,
           "state": "done" if verified and not remaining else "partial", "artifact": artifact,
           "at": now, "follow_up_at": follow_up_at, "followed_up_at": None}
    with store.LOCK:
        rows = _rows(RECEIPTS)
        rows[ref] = row
        _trim(rows, "at")
        store.write(RECEIPTS, rows)
    return dict(row)


def due_follow_ups(now: Optional[float] = None) -> list[dict]:
    now = time.time() if now is None else now
    return [dict(r) for r in _rows(RECEIPTS).values()
            if r.get("follow_up_at") and r["follow_up_at"] <= now and not r.get("followed_up_at")]


def followed_up(ref: str, *, now: Optional[float] = None) -> None:
    now = time.time() if now is None else now
    with store.LOCK:
        rows = _rows(RECEIPTS)
        if ref in rows:
            rows[ref]["followed_up_at"] = now
            store.write(RECEIPTS, rows)


def receipts() -> list[dict]:
    return sorted(_rows(RECEIPTS).values(), key=lambda r: -(r.get("at") or 0))[:100]


check_approval = check   # dispatch() has a local named `check` (the preview); this is the approval check


# -- the owner's contact rules (Kip Settings > Reach me) --------------------------------------------------------

DEFAULT_RULES = {"sms": False, "urgent_call": False}


def rules() -> dict:
    """The owner's own rules for how Kip may reach them, beyond the app (the default): a private text, and the one
    urgent call. Both off until the owner turns them on; only ways already set up in Settings > Reach me qualify."""
    saved = store.read(RULES)
    saved = saved if isinstance(saved, dict) else {}
    return {key: bool(saved.get(key, value)) for key, value in DEFAULT_RULES.items()}


def save_rules(patch: dict) -> dict:
    """The owner's change (an owner-only route). Kip never changes these himself."""
    if not isinstance(patch, dict) or set(patch) - set(DEFAULT_RULES) or any(
            not isinstance(v, bool) for v in patch.values()):
        raise ValueError("Reach me rules take sms and urgent_call, each on or off.")
    with store.LOCK:
        merged = {**rules(), **patch}
        store.write(RULES, merged)
    return merged


def rule_preview(account: Optional[str] = None, *, now: Optional[float] = None) -> dict:
    """Exactly what the rules would do now (a dry run; nothing is sent): the way a first note would go, whether a text
    qualifies, and the urgent call's rule in words."""
    from core import accounts, reach_me as settings
    from services import reach_me
    now = time.time() if now is None else now
    account = account or accounts.effective_account()
    current = rules()
    ready = {row["id"]: row for row in reach_me.message_status(account)}
    calls = {row["id"]: row for row in reach_me.call_status(account)}
    sms_ready = bool((ready.get("sms") or {}).get("ready"))
    phone_ready = bool((calls.get("phone") or {}).get("ready"))
    held = ("STOP is on: nothing is sent until START." if settings.paused(account) else
            "Quiet hours: it would wait until they end." if settings.quiet_until(account, now=now) else None)
    first, name = "sms" if current["sms"] and sms_ready else "app", called()
    return {"rules": current, "live": enabled(LIVE), "held": held, "first_way": first,
            "sms_ready": sms_ready, "phone_ready": phone_ready,
            "lines": [
                "A note goes " + ("by a private text" if first == "sms" else "in the app") + " first.",
                ("A text says only that something is ready; the details open in Kairos after you sign in."
                 if current["sms"] else f"Texts are off: {name} reaches you in the app."),
                (f"If an urgent text is not read in 5 minutes and more than 5 minutes remain, {name} calls once. "
                 "A missed call is never followed by another way." if current["urgent_call"] else
                 f"The urgent call is off: {name} never calls."),
                (None if sms_ready or not current["sms"] else "No text number is set up in Settings > Reach me, so "
                 "texts cannot go yet."),
                (None if enabled(LIVE) else f"{name}'s outreach is off: this is what would happen. Nothing is sent."),
            ]}


def way_for(urgent: bool = False, account: Optional[str] = None) -> str:
    """The way a contact goes under the owner's rules: a text only when the owner allowed texts and one is set up;
    otherwise the app."""
    from core import accounts
    from services import reach_me
    if not rules()["sms"]:
        return "app"
    account = account or accounts.effective_account()
    ready = {row["id"]: row for row in reach_me.message_status(account)}
    return "sms" if (ready.get("sms") or {}).get("ready") else "app"


# -- one decision for the person -------------------------------------------------------------------------------

def decision(ref: str, title: str, preview: str, recipients, effects, actor: str, *,
             now: Optional[float] = None, ttl: float = APPROVAL_SECONDS) -> dict:
    """One decision card's record: the exact preview, the recipients and the effects, bound (bind()) to that payload.
    The card shows these; approving it checks them again (decide())."""
    now = time.time() if now is None else now
    payload = {"ref": ref, "preview": preview, "effects": list(effects or ())}
    bound = bind(payload, recipients, actor, ttl=ttl, now=now)
    record = {"id": bound["id"], "ref": ref, "title": str(title)[:200], "preview": str(preview)[:4000],
              "recipients": sorted({str(r).strip().lower() for r in recipients or ()})[:50],
              "effects": [str(e)[:200] for e in effects or ()][:10], "actor": actor, "created_at": now,
              "expires_at": bound["expires_at"], "state": "open"}
    with store.LOCK:
        rows = _rows(DECISIONS)
        rows[record["id"]] = record
        _trim(rows)
        store.write(DECISIONS, rows)
    return dict(record)


def decide(decision_id: str, approve: bool, *, preview: str, recipients, actor: str,
           now: Optional[float] = None) -> dict:
    """The person acts on the card. Approving revalidates the bound payload: a changed preview or recipient set needs
    a fresh review, an expired or used one is refused. Declining closes it."""
    now = time.time() if now is None else now
    with store.LOCK:
        rows = _rows(DECISIONS)
        record = rows.get(decision_id)
        if record is None:
            return {"ok": False, "reason": "unknown"}
        if record["state"] != "open":
            return {"ok": False, "reason": record["state"]}
        if not approve:
            record.update(state="declined", decided_at=now)
            store.write(DECISIONS, rows)
            _answered(record, False, now)
            return {"ok": True, "state": "declined"}
    payload = {"ref": record["ref"], "preview": preview, "effects": record["effects"]}
    verdict = check(decision_id, payload, recipients, actor, now=now)
    with store.LOCK:
        rows = _rows(DECISIONS)
        row = rows[decision_id]
        if verdict["ok"]:
            row.update(state="approved", decided_at=now)
        elif verdict.get("fresh_review") or verdict["reason"] == "expired":
            row.update(state="stale", decided_at=now)
        store.write(DECISIONS, rows)
    if verdict["ok"]:
        _answered(row, True, now)
    return {**verdict, "state": row["state"]}


def decisions() -> list[dict]:
    return sorted(_rows(DECISIONS).values(), key=lambda r: -(r.get("created_at") or 0))[:50]


def _digits(number) -> Optional[str]:
    """A phone number's digits, or None for anything that is not one (an address, a name)."""
    text = str(number or "").strip()
    digits = re.sub(r"\D", "", text)
    return digits if 7 <= len(digits) <= 15 and re.fullmatch(r"\+?[\d\s().\-]+", text) else None


def _same_number(a: str, b: str) -> bool:
    """The same digits, allowing only for a North American country code written on one side."""
    x, y = _digits(a), _digits(b)
    return bool(x and y) and (x == y or (len(x) == 11 and x == "1" + y) or (len(y) == 11 and y == "1" + x))


def contact_names(rows) -> dict[str, str]:
    """{recipient: name} for the numbers on these cards that the signed-in owner's own contacts name. A number two
    different contacts share gets no name, and neither does one nobody has. Only for showing beside the number: it is
    never part of the card's record, its bound payload or its recipients."""
    from core.contacts_store import list_contacts
    wanted = {str(r) for row in rows for r in row.get("recipients") or ()}
    if not wanted:
        return {}
    contacts = [(" ".join(str(c.get("name") or "").split())[:80], str(c.get("phone") or "")) for c in list_contacts()]
    found = {}
    for number in wanted:
        names = {name for name, phone in contacts if name and _same_number(number, phone)}
        if len(names) == 1:
            found[number] = names.pop()
    return found


# -- answers, through Voice or a reply, back to the opportunity --------------------------------------------------

YES = ("yes", "yeah", "yep", "sure", "ok", "okay", "do it", "go ahead", "please do", "sounds good")
NO = ("no", "nope", "don't", "do not", "not now", "skip it", "leave it")
LATER = ("later", "remind me later", "not yet", "in a bit", "after")


def classify(words: str) -> Optional[str]:
    """'yes', 'no', 'later' or None (ambiguous). Short, plain answers only; anything else stays ambiguous."""
    text = " ".join(str(words or "").lower().replace("’", "'").split()).strip(" .!?,;:'\"")
    if not text or len(text) > 60:
        return None
    hits = {name for name, words_ in (("yes", YES), ("no", NO), ("later", LATER))
            if any(text == w or text.startswith(w + " ") or text.endswith(" " + w) for w in words_)}
    return hits.pop() if len(hits) == 1 else None


def answer(key: str, *, kind: str, words: str = "", now: Optional[float] = None) -> dict:
    """An answer to one contact (a call's outcome through Voice, or a reply), routed to its own opportunity and thread
    by the intent's key, never by matching text. A voicemail, a missed call or an ambiguous reply keeps the draft
    private: nothing is sent, nothing changes but the record. `kind`: answered, voicemail, missed, reply."""
    from services import kip_opportunities
    now = time.time() if now is None else now
    row = _rows(INTENTS).get(key)
    if row is None:
        raise KeyError(key)
    verdict = classify(words) if kind in ("answered", "reply") else None
    outcome = {"key": key, "opportunity": row["opportunity"], "kind": kind, "verdict": verdict, "private": True}
    if kind in ("voicemail", "missed") or verdict is None:
        _set(key, now, answer=kind if kind in ("voicemail", "missed") else "ambiguous", answered_at=now)
        outcome["note"] = f"The draft stays private; {called()} asks again in the app."
        return outcome
    _set(key, now, answer=verdict, answered_at=now, acknowledged_at=now)
    occurrence = (_opportunity(row["opportunity"]) or {}).get("occurrence")
    if verdict == "yes" and occurrence:
        kip_opportunities.mark([occurrence], "acted", now)
        outcome.update(private=False, note="Marked as yours to finish; nothing was sent for you.")
    elif verdict == "no" and occurrence:
        kip_opportunities.mark([occurrence], "resolved", now)
        outcome["note"] = "Dropped. The draft stays private."
    else:
        outcome["note"] = f"Snoozed: {called()} asks again later."
        _set(key, now, snoozed_until=now + 3600)
    return outcome


def answer_for_reply(text: str, channel: str, *, now: Optional[float] = None, window: float = 6 * 3600) -> Optional[dict]:
    """A reply on a channel Kip last reached the person on, within `window`: route it to that one contact. None when no
    contact went that way recently (the reply goes on as usual)."""
    now = time.time() if now is None else now
    recent = [r for r in _rows(INTENTS).values() if r.get("channel") == channel and r["state"] in ("sent", "dry_run")
              and now - (r.get("updated_at") or 0) <= window and not r.get("answered_at")]
    if not recent:
        return None
    latest = max(recent, key=lambda r: r.get("updated_at") or 0)
    return answer(latest["key"], kind="reply", words=text, now=now)


# -- reopening restores the evidence --------------------------------------------------------------------------

def reopen(ref: str) -> Optional[dict]:
    """A receipt's task opened again: its receipt, the contact, the opportunity's evidence references, the private
    preparation and the thread it belongs to, as they were kept. Nothing is recomputed or sent."""
    from services import kip_opportunities, kip_prep
    base = ref.removesuffix(":call")
    stored = _rows(RECEIPTS).get(ref)
    contact = _rows(INTENTS).get(base)
    if stored is None and contact is None:
        return None
    opportunity = _opportunity(contact["opportunity"]) if contact else None
    prep = kip_prep.get(opportunity["occurrence"]) if opportunity and opportunity.get("occurrence") else None
    return {"receipt": dict(stored) if stored else None, "contact": dict(contact) if contact else None,
            "opportunity": {k: opportunity.get(k) for k in ("id", "state", "reason", "source_kind", "occurrence",
                                                           "source_revision", "revisions", "due_at", "counts")}
            if opportunity else None,
            "preparation": prep, "thread_ref": (prep or {}).get("thread_ref"),
            "evidence": list((prep or {}).get("evidence") or ())}


# -- rollback: turning kip_contact_intents off ---------------------------------------------------------------

def rollback_reconcile(*, now: Optional[float] = None) -> Optional[dict]:
    """Run while kip_contact_intents is off and intents remain unsettled (a rollback). New claims stop (the tick makes
    none while it is off); work not yet sent is cancelled, never replayed later; a contact already handed to Reach me
    (queued, unknown) is left for its own delivery to settle and is marked so, never sent again. Approvals, receipts,
    drafts and history are kept. Runs once per rollback; the report says what it did."""
    now = time.time() if now is None else now
    if enabled(FEATURE):
        with store.LOCK:
            if store.read(ROLLBACK):
                store.write(ROLLBACK, {})       # turned back on: the next rollback reconciles again
        return None
    with store.LOCK:
        if (store.read(ROLLBACK) or {}).get("at"):
            return None
        rows = _rows(INTENTS)
        if not any(row["state"] not in FINAL for row in rows.values()):
            return None                         # nothing unsettled: nothing to reconcile, no file written
        report = {"at": now, "cancelled": [], "left_to_settle": [], "kept": {
            "approvals": len(_rows(APPROVALS)), "receipts": len(_rows(RECEIPTS)), "decisions": len(_rows(DECISIONS))}}
        for row in rows.values():
            if row["state"] in ("planned", "held", "dry_run"):
                row.update(state="cancelled", reason="rolled back: not sent, and never replayed", updated_at=now)
                report["cancelled"].append(row["key"])
            elif row["state"] in ("queued", "unknown"):
                row.update(rollback="left to settle; never sent again", updated_at=now)
                report["left_to_settle"].append(row["key"])
        if report["cancelled"] or report["left_to_settle"]:
            store.write(INTENTS, rows)
        store.write(ROLLBACK, report)
    return report
