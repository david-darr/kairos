"""Kip's private preparation (2.4.0 Kip §2, host feature `kip_private_prep`).

For a strong finding of the daily loop (services/front_desk_proactive.py) Kip prepares something the person can use,
kept private in Kip's own store and in his own conversation; nothing is sent to anyone:
- a calendar conflict (`calendar_clash`) gets two open slots that clash with nothing on the person's calendar,
  inside working hours in the person's time zone (across clock changes);
- a meeting with no agenda (`meeting_prep`) gets a one-page brief built from the event's own evidence, each line with
  the evidence it rests on and the uncertain ones labelled;
- an unanswered question (`reply_mail`) gets a reply draft tied to its thread, written by the helper model chosen in
  Kip's settings. The helper's small result is validated (`validate`): summary, evidence ids, proposed action,
  artifact reference and needed permission; every evidence id must be one Kip gave it. One bounded repair, then a
  source-only reminder instead.

Before preparing, the source's permission is read again: a source the person turned off gets nothing new, and what was
prepared from it is discarded (`sweep`). A failed helper call still uses an attempt, so a broken model cannot spin:
at most MAX_ATTEMPTS a day per finding, spaced by BACKOFF. The finding's text is outside text: it reaches the helper
wrapped, and the helper's turn is marked tainted; nothing it writes can call a tool.
"""
from __future__ import annotations

import hashlib
import json
import logging
import time
from datetime import datetime, timedelta
from typing import Callable, Optional
from zoneinfo import ZoneInfo

from services import front_desk_watch as store
from services.front_desk import called

FEATURE = "kip_private_prep"
STORE = "kip-prep"
KINDS = {"calendar_clash": "slots", "meeting_prep": "brief", "reply_mail": "reply"}
ACTIONS = ("propose_slots", "brief", "draft_reply", "remind")
PERMISSIONS = ("none", "send_message", "edit_calendar")
MAX_ATTEMPTS = 3
BACKOFF = 15 * 60
KEEP = 300
PAGE = 1800            # a one-page brief, in characters
logger = logging.getLogger(__name__)


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _rows() -> dict:
    data = store.read(STORE)
    return data if isinstance(data, dict) else {}


def _revision(finding: dict) -> str:
    return hashlib.sha256(json.dumps([finding.get("signals"), finding.get("due_at"), finding.get("title"),
                                      finding.get("ref")], sort_keys=True, default=str).encode()).hexdigest()[:16]


# -- two open slots ---------------------------------------------------------------------------------------------

def open_slots(busy, *, duration: float, after: float, zone: str = "UTC", count: int = 2, day_start: int = 9,
               day_end: int = 17, step: float = 900, days: int = 7, weekdays_only: bool = True) -> list[dict]:
    """The first `count` free times of `duration` seconds after `after`, inside working hours in `zone`, that overlap
    nothing in `busy` (pairs of instants) and not each other. Working hours are local wall-clock hours, so a slot keeps
    its local time across a clock change."""
    tz = ZoneInfo(zone)
    busy = sorted((float(a), float(b)) for a, b in busy if b > a)
    found: list[dict] = []
    local = datetime.fromtimestamp(after, tz)
    for offset in range(days + 1):
        day = (local + timedelta(days=offset)).date()
        if weekdays_only and day.weekday() >= 5:
            continue
        opens = datetime(day.year, day.month, day.day, day_start, tzinfo=tz).timestamp()
        closes = datetime(day.year, day.month, day.day, day_end, tzinfo=tz).timestamp()
        start = max(opens, after)
        start = opens + -(-(start - opens) // step) * step          # rounded up to the step
        while start + duration <= closes and len(found) < count:
            end = start + duration
            clash = next((b for a, b in busy if a < end and b > start), None)
            if clash is not None:
                start = opens + -(-(clash - opens) // step) * step
                continue
            found.append({"start": start, "end": end,
                          "label": datetime.fromtimestamp(start, tz).strftime("%a %d %b, %H:%M")
                          + datetime.fromtimestamp(end, tz).strftime("–%H:%M")})
            busy.append((start, end))
            busy.sort()
            start = end
        if len(found) >= count:
            break
    return found


# -- a one-page brief -----------------------------------------------------------------------------------------

def brief(finding: dict, event: Optional[dict], related=(), *, zone: str = "UTC") -> dict:
    """A one-page brief for a meeting with no agenda, from the evidence alone. Each line names its evidence ids; what
    the evidence does not settle is labelled uncertain, never stated as fact."""
    tz = ZoneInfo(zone)
    lines: list[dict] = []
    if event:
        eid = f"event:{event.get('key') or finding.get('original_id')}"
        when = datetime.fromtimestamp(event["start_at"], tz).strftime("%a %d %b, %H:%M")
        lines.append({"text": f"When: {when}", "evidence": [eid], "uncertain": False})
        if event.get("guests"):
            lines.append({"text": f"Who: {event['guests']} guests invited", "evidence": [eid], "uncertain": False})
        if event.get("location"):
            lines.append({"text": f"Where: {' '.join(str(event['location']).split())[:160]}", "evidence": [eid],
                          "uncertain": False})
        lines.append({"text": "Agenda: none was shared with the invitation", "evidence": [eid], "uncertain": False})
    for row in list(related)[:6]:
        lines.append({"text": f"Possibly related: {' '.join(str(row.get('title') or '').split())[:160]}",
                      "evidence": [f"finding:{row['id']}"], "uncertain": True})
    lines.append({"text": "Ask the organiser for the agenda, or propose one from the points above.", "evidence": [],
                  "uncertain": False})
    out, size = [], 0
    for line in lines:
        size += len(line["text"]) + 1
        if size > PAGE:
            break
        out.append(line)
    return {"kind": "brief", "title": f"Brief: {' '.join(str(finding.get('title') or 'Meeting').split())[:120]}",
            "lines": out, "evidence": sorted({e for line in out for e in line["evidence"]})}


# -- the small helper result ---------------------------------------------------------------------------------

def validate(result, allowed_ids) -> tuple[Optional[dict], list[str]]:
    """Check the helper's small result. (clean, []) when it holds; (None, problems) otherwise. Every evidence id must
    be one Kip gave the helper: an invented id is a problem, never a source."""
    allowed = set(allowed_ids or ())
    problems: list[str] = []
    if isinstance(result, str):
        try:
            result = json.loads(result.strip().removeprefix("```json").removeprefix("```").removesuffix("```"))
        except ValueError:
            return None, ["the answer is not JSON"]
    if not isinstance(result, dict):
        return None, ["the answer is not an object"]
    summary = result.get("summary")
    if not isinstance(summary, str) or not 1 <= len(summary.strip()) <= 400:
        problems.append("summary must be 1 to 400 characters")
    ids = result.get("evidence_ids")
    if not isinstance(ids, list) or not ids or not all(isinstance(i, str) for i in ids):
        problems.append("evidence_ids must be a non-empty list of the ids given")
    else:
        unknown = [i for i in ids if i not in allowed]
        if unknown:
            problems.append("unknown evidence ids: " + ", ".join(unknown[:5]))
    if result.get("proposed_action") not in ACTIONS:
        problems.append("proposed_action must be one of " + ", ".join(ACTIONS))
    ref = result.get("artifact_ref")
    if ref is not None and not (isinstance(ref, str) and len(ref) <= 200):
        problems.append("artifact_ref must be a short string or null")
    if result.get("needed_permission") not in PERMISSIONS:
        problems.append("needed_permission must be one of " + ", ".join(PERMISSIONS))
    draft = result.get("draft")
    if draft is not None and not (isinstance(draft, str) and len(draft) <= 4000):
        problems.append("draft must be text of at most 4000 characters")
    if problems:
        return None, problems
    return {"summary": summary.strip(), "evidence_ids": ids, "proposed_action": result["proposed_action"],
            "artifact_ref": ref, "needed_permission": result["needed_permission"],
            "draft": (draft or "").strip() or None}, []


async def _helper(prompt: str, taint) -> str:
    """One call to the helper model chosen in Kip's settings, no tools (the daily note's own path). With none chosen, a
    sign-in or a local model; an API key costs money, so it is used only when the person chose it."""
    from core import model_endpoints
    from services import bot_side_jobs, front_desk_proactive as proactive
    model = proactive.select_model(store.settings().get("model_endpoint_id"), billed=False)
    if not model:
        raise LookupError("no helper model")
    result = await bot_side_jobs.generate(store.bot_id(), prompt, job="kip_prep", timeout=45, taint=taint,
                                          engine={"endpoint": model_endpoints.get_endpoint(model["id"]) or model,
                                                  "model": model.get("model"), "helper": False})
    return str(result.text)


def only_a_key() -> bool:
    """Nothing but API keys is connected and the person chose none for Kip: he drafts nothing until they do."""
    from services import front_desk_proactive as proactive
    return not store.settings().get("model_endpoint_id") and bool(proactive.model_choices()) and proactive.select_model(billed=False) is None


async def helper_result(task: str, evidence: dict, *, ask: Optional[Callable] = None) -> tuple[Optional[dict], int]:
    """Ask the helper, validate, repair once. (result or None, calls made)."""
    from core.turn_taint import TurnTaint
    from core.untrusted import wrap_untrusted
    ask = ask or _helper
    taint = TurnTaint()
    taint.mark("Kip preparation evidence")
    shape = ('{"summary":"...","evidence_ids":["..."],"proposed_action":"' + '|'.join(ACTIONS) + '",'
             '"artifact_ref":null,"needed_permission":"' + '|'.join(PERMISSIONS) + '","draft":"..."}')
    prompt = (f"{task}\nAnswer with only JSON in this form: {shape}. Use only evidence ids from the list given.\n"
              + wrap_untrusted("evidence", json.dumps(evidence, ensure_ascii=False)))
    calls = 0
    for attempt in range(2):          # the answer, and one bounded repair
        calls += 1
        try:
            raw = await ask(prompt, taint)
        except Exception:
            logger.info("Kip's helper did not answer a preparation")
            return None, calls
        clean, problems = validate(raw, evidence.keys())
        if clean:
            return clean, calls
        prompt = (f"{task}\nYour last answer had these problems: {'; '.join(problems)}. Answer again with only JSON in "
                  f"this form: {shape}.\n" + wrap_untrusted("evidence", json.dumps(evidence, ensure_ascii=False)))
    return None, calls


# -- preparing ------------------------------------------------------------------------------------------------

def _source_allowed(finding: dict) -> bool:
    from core import front_desk_checks
    try:
        return bool(front_desk_checks.sources(finding.get("source") or "", store.owner()))
    except Exception:
        return False


def _save(row: dict) -> dict:
    with store.LOCK:
        rows = _rows()
        rows[row["id"]] = row
        if len(rows) > KEEP:
            for old in sorted(rows, key=lambda k: rows[k].get("at") or 0)[:len(rows) - KEEP]:
                rows.pop(old)
        store.write(STORE, rows)
    return dict(row)


async def _calendar(now: float) -> list[dict]:
    from core import front_desk_checks
    return await front_desk_checks.calendar_rows(now)


async def prepare(finding: dict, now: Optional[float] = None, *, events=None, related=(), ask=None) -> Optional[dict]:
    """Prepare privately for one finding; the stored artifact, or None (not a kind Kip prepares, the source is off,
    or out of attempts for now). The same finding and revision is prepared once."""
    now = time.time() if now is None else now
    kind = KINDS.get(finding.get("kind"))
    if not kind:
        return None
    if not _source_allowed(finding):
        discard(finding["id"], "the source is no longer allowed")
        return None
    revision = _revision(finding)
    current = _rows().get(finding["id"]) or {}
    if current.get("revision") == revision and current.get("state") in ("ready", "reminder", "closed"):
        return dict(current)
    day = datetime.fromtimestamp(now, ZoneInfo(store.settings().get("zone", "UTC"))).date().isoformat()
    tries = current.get("tries") if (current.get("tries") or {}).get("day") == day else {"day": day, "count": 0,
                                                                                         "retry_at": 0}
    if tries["count"] >= MAX_ATTEMPTS or tries["retry_at"] > now:
        return None
    tries = {**tries, "count": tries["count"] + 1, "retry_at": now + BACKOFF}
    zone = store.settings().get("zone", "UTC")
    base = {"id": finding["id"], "finding_kind": finding["kind"], "kind": kind, "revision": revision, "at": now,
            "thread_ref": finding.get("ref"), "source": finding.get("source"), "occurrence": finding["id"],
            "due_at": finding.get("due_at"), "title": " ".join(str(finding.get("title") or "").split())[:200],
            "tries": tries, "private": True}
    if kind in ("slots", "brief"):
        rows = await _calendar(now) if events is None else events
        if kind == "slots":
            pair = [r for r in rows if r.get("key") in tuple(finding.get("original_id") or ())]
            length = max([r["end_at"] - r["start_at"] for r in pair] or [1800])
            busy = [(r["start_at"], r["end_at"]) for r in rows if not r.get("all_day")]
            slots = open_slots(busy, duration=min(length, 2 * 3600), after=now + 1800, zone=zone)
            if len(slots) < 2:
                return _save({**base, "state": "reminder", "lines": ["Two meetings overlap. No two open times were "
                              "found in the next week: look at the calendar."], "slots": slots, "evidence": []})
            return _save({**base, "state": "ready", "slots": slots,
                          "evidence": [f"event:{r['key']}" for r in pair],
                          "lines": ["Two meetings overlap. Two open times that clash with nothing:"]
                          + [s["label"] for s in slots]})
        event = next((r for r in rows if r.get("key") == finding.get("original_id")), None)
        made = brief(finding, event, related, zone=zone)
        return _save({**base, "state": "ready", **made, "title": made["title"]})
    evidence = {f"thread:{finding.get('ref') or finding['id']}": {"subject": finding.get("title"),
                                                                     "signals": finding.get("signals")}}
    result, _calls = await helper_result("Draft a short reply to this unanswered question for the person to review. "
                                         "Do not send anything.", evidence, ask=ask)
    if result is None or not result.get("draft"):
        # Source-only reminder: what the source says, nothing the helper wrote.
        return _save({**base, "state": "reminder", "evidence": list(evidence), "lines": [
            f"Unanswered: {base['title'] or 'an email'}", f"{called()} could not prepare a reply; open the thread to answer."]
            + ([f"{called()} drafts replies with your API key, which costs money, only after you choose it in its Settings."]
               if ask is None and only_a_key() else [])})
    return _save({**base, "state": "ready", "summary": result["summary"], "draft": result["draft"],
                  "evidence": result["evidence_ids"], "needed_permission": result["needed_permission"],
                  "lines": [result["summary"], "A reply is drafted for you to review. Nothing was sent."]})


def discard(ident: str, why: str) -> bool:
    """Drop what was prepared for one finding (its source was turned off, or it was resolved)."""
    with store.LOCK:
        rows = _rows()
        if ident not in rows:
            return False
        rows.pop(ident)
        store.write(STORE, rows)
    logger.info("Kip discarded a preparation: %s", why)
    return True


def sweep() -> int:
    """Discard every preparation whose source the person no longer allows (a permission revoked mid-brief)."""
    gone = [row for row in _rows().values() if not _source_allowed(row)]
    for row in gone:
        discard(row["id"], "the source is no longer allowed")
    return len(gone)


def close(ident: str, now: Optional[float] = None) -> None:
    now = time.time() if now is None else now
    with store.LOCK:
        rows = _rows()
        if ident in rows:
            rows[ident].update(state="closed", closed_at=now)
            store.write(STORE, rows)


def get(ident: str) -> Optional[dict]:
    row = _rows().get(ident)
    return dict(row) if row else None


def listing() -> list[dict]:
    """What is prepared, without the drafts' text (that opens one at a time, signed in: get())."""
    return [{k: v for k, v in row.items() if k not in ("draft", "lines", "summary")}
            for row in sorted(_rows().values(), key=lambda r: -(r.get("at") or 0))[:100]]
