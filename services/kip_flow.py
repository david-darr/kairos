"""Kip's minute work that joins preparation to contact (2.4.0 Kip §1 to §4). Called by the tick
(core/front_desk_tick.py) as one job, `run()`. Each part has its own host feature, on by default:

- `kip_private_prep`: prepares privately for the strongest findings (services/kip_prep.py) and sweeps what a revoked
  source left behind.
- `kip_contact_intents`: one contact intent per opportunity occurrence and step for what is prepared; dispatch rechecks
  everything and, while `kip_outreach_live` is off, only records a dry run. The owner's rules (kip_contact.rules()) say
  whether a text may be the first way, and whether an unread urgent text may lead to the one call.
- follow-ups: a receipt's follow-up that came due is told in Kip's conversation, once.
- `kip_flow`: the digest of still-useful work after Kairos was offline, and the privacy rule for texts: a text says only
  that something is ready; the details open in Kairos after sign-in (`details()`, behind the owner's session).

Nothing here sends to anyone but the owner, and nothing sends at all unless the owner turned `kip_outreach_live` on.
"""
from __future__ import annotations

import logging
import time
from typing import Optional

from services import front_desk_watch as store
from services.front_desk import called

logger = logging.getLogger(__name__)
STATE = "kip-flow"
OFFLINE_AFTER = 30 * 60          # a gap this long since the last pass is "Kairos was offline"
PREPARE_PER_PASS = 2
GENERIC_TEXT = "{name} has something ready for you in Kairos. Open it to see the details."
URGENT_WITHIN = 3600


def _on(name: str) -> bool:
    from core import host_features
    return host_features.enabled(name)


def generic_text() -> str:
    return GENERIC_TEXT.format(name=called())


def outgoing_text(way: str, title: str = "") -> str:
    """What goes out. In the app the title is fine (it is the person's own page); on any other way only that something
    is ready: titles, senders and drafts are details, and details open after sign-in."""
    return f"{called()}: {title}" if title and way == "app" else generic_text()


def details(opportunity_id: str) -> Optional[dict]:
    """The sensitive details of one opportunity: its preparation, thread and evidence. Called only from an owner route
    behind the person's sign-in (never from a text, a link or a phone token), so a text can open nothing by itself."""
    from services import kip_opportunities, kip_prep
    row = (kip_opportunities._read().get("items") or {}).get(opportunity_id)
    if not row:
        return None
    prep = kip_prep.get(row.get("occurrence") or "")
    return {"opportunity": opportunity_id, "state": row["state"], "reason": row.get("reason"),
            "due_at": row.get("due_at"), "preparation": prep}


# -- the digest after Kairos was offline ----------------------------------------------------------------------

def digest(now: float, since: float) -> Optional[dict]:
    """What is still worth doing after a gap: preparations that are ready, whose time has not passed and whose
    opportunity is still open. Expired choices are left out and counted. None when nothing is left."""
    from services import kip_opportunities, kip_prep
    items = (kip_opportunities._read().get("items") or {})
    useful, expired = [], 0
    for row in kip_prep.listing():
        opportunity = next((o for o in items.values() if o.get("occurrence") == row["id"]), None)
        if row["state"] != "ready":
            continue
        gone = (opportunity is None or opportunity["state"] in kip_opportunities.FINAL
                or (row.get("due_at") and row["due_at"] <= now))
        if gone:
            expired += 1
            continue
        useful.append(row)
    if not useful:
        return None
    useful.sort(key=lambda r: (r.get("due_at") or 9e18, r["id"]))
    return {"count": len(useful), "expired": expired, "since": since,
            "items": [{"id": r["id"], "title": r.get("title"), "kind": r["kind"], "due_at": r.get("due_at")}
                      for r in useful[:6]]}


def _post_digest(found: dict, now: float) -> None:
    from core import front_desk_watch_adapter as adapter
    lines = [f"{item['title'] or 'Something'} ({item['kind']})" for item in found["items"]]
    if found["expired"]:
        lines.append(f"{found['expired']} more passed while Kairos was off, and were dropped.")
    adapter.post_card("reminder", {"title": "While Kairos was off, these are still worth doing",
                                   "when_label": "Now", "lines": lines}, key=f"kip-digest:{int(now // 3600)}")


# -- the pass ------------------------------------------------------------------------------------------------

def _candidates(now: float) -> list[dict]:
    """Strong, unexpired findings of the daily loop that Kip prepares for, most urgent first."""
    from services import front_desk_proactive as proactive, kip_prep
    state = store.read("proactive")
    rows = [r for r in state.get("findings", ()) if r.get("kind") in kip_prep.KINDS and (r.get("expires_at") or 0) > now]
    dismissed = [d for d in store.read("brief").get("dismissed", ()) if now - d["at"] < 14 * 86400]
    rows = [r for r in rows if proactive.score(r, state, dismissed, now) >= proactive.BAR]
    return sorted(rows, key=lambda r: (r.get("due_at") or 9e18, -(r.get("observed_at") or 0), r["id"]))


async def run(now: Optional[float] = None, *, ask=None, events=None) -> dict:
    """One pass. Returns what it did, for the tick's log and the tests."""
    from services import kip_contact, kip_opportunities, kip_prep
    now = time.time() if now is None else now
    done = {"prepared": [], "contacted": [], "called": [], "followed_up": [], "digest": None, "rollback": None}
    done["rollback"] = kip_contact.rollback_reconcile(now=now)
    if not any(_on(n) for n in ("kip_private_prep", "kip_contact_intents", "kip_flow")):
        return done
    flow = store.read(STATE) if isinstance(store.read(STATE), dict) else {}
    last = flow.get("last_pass")
    with store.LOCK:
        if last and now - last >= OFFLINE_AFTER:
            flow.setdefault("offline_since", last)      # kept until the digest is posted, also when this pass breaks off
        store.write(STATE, {**flow, "last_pass": now})
    if _on("kip_private_prep"):
        kip_prep.sweep()
        for finding in _candidates(now)[:PREPARE_PER_PASS]:
            made = await kip_prep.prepare(finding, now, ask=ask, events=events)
            if made and made.get("state") in ("ready", "reminder"):
                done["prepared"].append(finding["id"])
    if _on("kip_contact_intents"):
        await _contact(now, done)
        for row in kip_contact.due_follow_ups(now):
            _follow_up(row, now)
            done["followed_up"].append(row["ref"])
    if _on("kip_flow") and flow.get("offline_since"):
        found = digest(now, flow["offline_since"])
        if found:
            _post_digest(found, now)
            done["digest"] = found["count"]
    if flow.get("offline_since"):
        with store.LOCK:
            store.write(STATE, {k: v for k, v in store.read(STATE).items() if k != "offline_since"})
    return done


async def _contact(now: float, done: dict) -> None:
    from services import kip_contact, kip_opportunities, kip_prep
    account = None
    rules = kip_contact.rules()
    items = (kip_opportunities._read().get("items") or {})
    for opportunity in sorted(items.values(), key=lambda o: o.get("due_at") or 9e18):
        if opportunity["state"] in kip_opportunities.FINAL or opportunity["state"] == "delivered":
            continue
        prep = kip_prep.get(opportunity.get("occurrence") or "")
        if not prep or prep["state"] != "ready" or opportunity.get("last_contact_at"):
            continue
        due = opportunity.get("due_at")
        urgent = bool(due and due - now <= URGENT_WITHIN)
        row = kip_contact.intent(opportunity, "first", now=now, urgent=urgent)
        if row["state"] != "planned":
            continue
        way = kip_contact.way_for(urgent)
        text = outgoing_text(way, prep.get("title") or "") if _on("kip_flow") else generic_text()
        result = await kip_contact.dispatch(row["key"], text, now=now, account=account,
                                            via=None if way == "app" else way)
        done["contacted"].append({"key": row["key"], "state": result["state"]})
    if rules["urgent_call"]:
        for row in kip_contact.listing():
            if row["urgent"] and row["state"] == "sent" and not row.get("called_at"):
                opp = items.get(row["opportunity"]) or {}
                if kip_contact.call_rule(row["key"], now=now, due_at=opp.get("due_at"))["allowed"]:
                    out = await kip_contact.urgent_call(row["key"], "Something urgent is waiting in Kairos.",
                                                        now=now, due_at=opp.get("due_at"), account=account)
                    done["called"].append({"key": row["key"], **{k: out[k] for k in ("called", "reason")}})


def _follow_up(row: dict, now: float) -> None:
    from core import front_desk_watch_adapter as adapter
    from services import kip_contact
    lines = [row["effect"]] + ([f"Still to do: {r}" for r in row.get("remaining") or ()] or [])
    adapter.post_card("reminder", {"title": "Following up", "when_label": "Now", "lines": lines},
                      key=f"kip-followup:{row['ref']}:{int(row['follow_up_at'])}")
    kip_contact.followed_up(row["ref"], now=now)
