"""Score watch findings and offer person-operated tasks in Kip's thread."""
import asyncio
import json
import logging
import re
import time
from datetime import datetime, timedelta
from email.utils import getaddresses, parseaddr
from zoneinfo import ZoneInfo

from core import accounts, reach_me, safety_controls
from core.front_desk_checks import digest, stamp
from core.turn_taint import TurnTaint
from core.untrusted import wrap_untrusted
from services import front_desk_watch as store
from services.front_desk import called

logger = logging.getLogger(__name__)
DAY = 86400
BAR = 3
MAX_NOTES = 3
MAX_NUDGES = 2
JOB = "kip_daily"
ACTIVE = set()
TITLES = {"morning": "Your morning note", "nudge": "Something coming up", "held": "While it was quiet"}
ACTIONS = {"reply_mail": "Prepare a reply", "calendar_clash": "Review the schedule conflict",
           "meeting_prep": "Prepare a meeting brief", "reply_invite": "Review the invitation",
           "file_change": "Summarize the file change"}
WHY = {"direct question": 3, "due within three days": 3, "known contact": 1, "no reply for a day": 2,
       "overlapping meetings": 5, "meeting today with no prep": 3, "invitation awaiting a reply": 3,
       "recently shared file": 3, "recent change by someone else": 3}
BUTTONS = {"do-it": "Do it", "not-now": "Not now", "dont-suggest": "Don't suggest this"}


def local_time(now):
    return datetime.fromtimestamp(now, ZoneInfo(store.settings().get("zone", "UTC")))


def deadline(text, now, written_at=None):
    """Only explicit dates or due-today/tomorrow wording count as deadlines."""
    pattern = r"\b(?:due(?:\s+(?:on|by))?|deadline(?:\s+is)?|by|before)\s*:?\s+(\d{4}-\d\d-\d\d|today|tomorrow)\b"
    local = local_time(written_at or now)
    dates = []
    for match in re.finditer(pattern, text, re.I):
        value = match[1].lower()
        try:
            date = (local.date() + timedelta(days=value == "tomorrow") if value in ("today", "tomorrow")
                    else datetime.fromisoformat(value).date())
        except ValueError:
            continue
        at = datetime.combine(date, datetime.max.time(), local.tzinfo).timestamp()
        if now < at <= now + 3 * DAY:
            dates.append(at)
    return min(dates, default=None)


def finding(kind, ident, row, title, signals, *, due=None, sender="", source=None):
    return {"id": digest([kind, ident]), "kind": kind, "source": source or kind.split("_")[0],
            "title": " ".join(str(title).split())[:300], "signals": signals, "due_at": due,
            "sender": sender, "original_id": ident, "watch_sources": row.get("watch_sources") or [row.get("watch_source")],
            "ref": row.get("ref") or row.get("id"), "address": row.get("address")}


def mail_findings(rows, contacts, now):
    from core.front_desk_checks import header_verdict

    for row in rows:
        if row.get("replied") or header_verdict(row):
            continue
        sender = parseaddr(row.get("from") or "")[1].casefold()
        text = "\n".join(str(row.get(field) or "") for field in ("subject", "snippet"))
        recipients = {addr.casefold() for _, addr in getaddresses([row.get("to") or ""])}
        due = deadline(text, now, stamp(row.get("date")))
        signals = [label for label, yes in (("direct question", "?" in text and row.get("address", "").casefold() in recipients),
                   ("due within three days", due), ("known contact", sender in contacts),
                   ("no reply for a day", row.get("awaiting_reply"))) if yes]
        if signals:
            yield finding("reply_mail", row["id"], row, row.get("subject") or "Email", signals,
                          due=due, sender=sender, source="mail")


def calendar_findings(rows, now):
    today = local_time(now).date()
    upcoming = [r for r in rows if r["end_at"] > now and not r.get("all_day")]
    preps = set(store.read("brief").get("preps", ()))
    for index, row in enumerate(upcoming):
        due = row["start_at"]
        for other in upcoming[index + 1:]:
            if other["start_at"] >= row["end_at"]:
                break
            if due <= now + 3 * DAY:
                sources = [row.get("watch_source"), other.get("watch_source")]
                yield finding("calendar_clash", (row["key"], other["key"]), {**row, "watch_sources": sources},
                              f"{row.get('title', 'Meeting')} / {other.get('title', 'Meeting')}",
                              ["overlapping meetings"], due=due if due > now else min(row["end_at"], other["end_at"]),
                              source="calendar")
        if due <= now:
            continue
        if row.get("awaiting_reply"):
            yield finding("reply_invite", row["key"], row, row.get("title") or "Invitation",
                          ["invitation awaiting a reply"], due=due, source="calendar")
        if row.get("guests") and local_time(due).date() == today:
            signature = digest([row["key"], due, row["guests"]])
            if signature not in preps:
                yield finding("meeting_prep", row["key"], row, row.get("title") or "Meeting",
                              ["meeting today with no prep"], due=due, source="calendar")


def score(row, state, dismissed, now):
    if row["kind"] in state.get("muted", ()) or any(d["id"] in (row["id"], row["original_id"]) for d in dismissed):
        return 0
    if row["due_at"] and row["due_at"] <= now:
        return 0
    penalty = 2 if row["sender"] and any(d.get("sender") == row["sender"] for d in dismissed) else 0
    return sum(WHY[label] for label in row["signals"]) - penalty


async def observe(kind, now):
    from core import front_desk_checks as checks
    from services import front_desk_access as access

    if not store.due(kind, now):
        return
    store.observed(kind, now)
    configured = access.sources(store.owner())
    if not store.watched(kind) or not any(access.enabled(row, cap) for row in configured for cap in access.KINDS):
        findings, observed = [], True
    elif kind == "mail":
        contacts = await checks.known_contacts(now) if checks.sources("mail") else set()
        rows = await checks.read_mail(now, now - 3 * DAY, check_replies=True)
        findings, observed = list(mail_findings(rows, contacts, now)), True
    elif kind == "calendar":
        findings, observed = list(calendar_findings(await checks.calendar_rows(now), now)), True
    elif kind == "files":
        result = await checks.check_files(now=now)
        findings = [finding("file_change", row["id"], row, row["name"],
                            ["recently shared file" if row["shared"] else "recent change by someone else"], source="files")
                    | {"expires_at": row["at"] + DAY}
                    for row in result["records"]]
        observed = True
    else:
        await save_runs(now)
        findings, observed = [], False
    if safety_controls.halted(store.owner()) or not store.settings().get("enabled", True):
        return
    with store.LOCK:
        if not store.watched(kind):     # turned off while this was reading
            findings, observed = [], True
        if observed:
            state = store.read("proactive")
            previous = {r["id"]: r for r in state.get("findings", ()) if r["expires_at"] > now
                        and store.watched(r["source"])}
            health = store.read("checks")
            # A transient outage retains already collected findings until the source recovers or they expire.
            previous = {ident: row for ident, row in previous.items() if row["source"] != kind or
                        any(health.get(source, {}).get("failure_streak") for source in row["watch_sources"])}
            for row in findings:
                row.setdefault("expires_at", min(row.get("due_at") or now + DAY, now + DAY))
                row["observed_at"] = (previous.get(row["id"]) or {}).get("observed_at") or now   # evidence recency
                previous[row["id"]] = row
            state["findings"] = list(previous.values())[-300:]
            store.write("proactive", state)
        health = store.read("checks")
        prior_result = health.get("last_result") if health.get("last_check_at") == now else None
        health.update(last_check_at=now, last_run_at=now,
                      last_result="Updated your brief" if findings else prior_result or "NOTHING NEW")
        store.write("checks", health)


async def save_runs(now):
    from core.front_desk_checks import check_runs
    from services import front_desk_ledger

    result = await check_runs(now=now)
    if result.get("error") or result.get("deferred"):
        return
    with store.LOCK:
        state = store.read("brief")
        rows = {r["id"]: r for r in state.get("runs", ()) if now - r["at"] <= 7 * DAY}
        for row in result["records"]:
            status = row.get("automation_status", row.get("status"))
            rows[row["id"]] = {"id": row["id"], "at": stamp(row.get("ended_at")) or now, "status": status,
                               "routine_id": row.get("routine_id")}
            if status in ("completed", "finished"):
                front_desk_ledger.record("routines", key="run:" + row["id"])
        state["runs"] = list(rows.values())[-100:]
        store.write("brief", state)
        checks = store.read("checks")
        checks.setdefault("runs", {})["cursor"] = now
        store.write("checks", checks)


AGENT_CLIS = ("codex_cli", "antigravity_cli")


def model_choices():
    from core import model_endpoints
    from services.bot_side_jobs import kinds

    allowed = kinds()
    return {row["id"]: {k: row.get(k) for k in ("id", "name", "kind", "model")}
            for row in model_endpoints.list_endpoints() if row["kind"] in allowed}


def select_model(choice=None, *, billed=True):
    """The model chosen in Kip's settings, else a light one of what may be used without a pick (core/default_model.py: an API
    key only when nothing else is connected), and of Claude and local models the quickest. `billed=False`: with no choice
    made, never a key, which costs money each time (work Kip starts by himself, services/kip_prep.py)."""
    from core import default_model, helpers, model_stats
    from services import bot_model_tiers, key_consent
    from services.agent_service import agent_service

    choices = model_choices()
    if choice:
        return choices.get(choice)
    rows = default_model.candidates(lambda row: row["id"] in choices)
    if (default_model.for_tasks() or {"id": ""})["id"] is None and all(row["kind"] == "api" for row in rows):
        return {k: default_model.for_tasks().get(k) for k in ("id", "name", "kind", "model")}   # before any key, as every run
    if not billed:
        rows = [row for row in rows if row["kind"] != "api"]
    if not rows:
        return None
    if all(row["kind"] == "api" for row in rows):     # his note does not wait for one key while another was chosen or allowed
        own = (agent_service.get(store.bot_id()) or {}).get("endpoint_id")
        rows = [row for row in rows if row["id"] == own] or [row for row in rows if key_consent.allowed(row["id"])] or rows
    rows = [row for row in rows if default_model.ready(row)] or rows
    # Codex and Antigravity have no measured speed to compare here: the first of them is used when it leads the order.
    rows = [row for row in rows if row["kind"] not in AGENT_CLIS] if rows[0]["kind"] not in AGENT_CLIS else rows[:1]
    choices = {row["id"]: choices[row["id"]] for row in rows}
    stats = model_stats.stats()["endpoints"]
    measured = [(stats[key]["ttft_median_s"], key) for key in choices if key in stats and
                stats[key]["enough_data"] and stats[key]["ttft_median_s"] is not None]
    if measured:
        preferred = choices[min(measured)[1]]
        tier = bot_model_tiers.express(preferred, "light") or {}
    else:
        helper = helpers.helper_endpoint() or {}
        tier = bot_model_tiers.resolve("light", list(choices.values()), prefer=helper.get("id"))
        preferred = choices[tier["endpoint_id"]]
    return {**preferred, "model": tier.get("model_override") or preferred["model"]}


def waits_for_key(choice, model):
    """The name of the API key his note would be written on without anybody having chosen it, for his notes or as his own model, or said
    yes to it (services/key_consent.py). The note then waits, with that reason on his Settings, and nothing else is told."""
    from services import key_consent
    from services.agent_service import agent_service
    if choice or model["kind"] != "api" or model["id"] == (agent_service.get(store.bot_id()) or {}).get("endpoint_id"):
        return None
    return None if key_consent.allowed(model["id"]) else model["name"]


def settings():
    from core import front_desk_watch_adapter, model_stats, session_manager_store

    setting = store.settings()
    ident = store.read("watch").get("routine_id")
    routine = front_desk_watch_adapter.get(ident, owner=store.owner()) if ident else None
    selected = select_model(setting.get("model_endpoint_id"))
    since = time.time() - 30 * DAY
    rows = [r for r in session_manager_store.find_runs(agent_id=store.bot_id(), purpose=JOB, outcome="finished")
            if r["started_at"] >= since and
            (not selected or r.get("endpoint_id") == selected["id"] and r.get("model") == selected["model"])]
    cost = model_stats.summarize(rows)["cost"]
    amount = cost["total_usd"]
    note = (f"Recent note turns averaged ${amount / (cost['statuses'].get('estimated', 0) + cost['statuses'].get('actual', 0)):.4f} per priced turn."
            if amount is not None else "No priced daily note turns in the last 30 days.")
    return {"enabled": setting.get("enabled", True) and (not ident or bool(routine and routine["enabled"])),
            "morning_on": setting.get("on", True),
            "morning_time": setting.get("time", "08:00"), "zone": setting.get("zone", "UTC"),
            "model_endpoint_id": setting.get("model_endpoint_id"), "model": selected,
            "models": list(model_choices().values()), "cost_line": note,
            **({"status": store.read("proactive").get("status") or {"checked_at": None, "paused": None}} if _status_on() else {})}


def set_model(ident):
    if ident is not None and ident not in model_choices():
        raise ValueError("Choose a model connection that can compose without tools")
    with store.LOCK:
        store.write("watch-settings", {**store.settings(), "model_endpoint_id": ident})


async def compose(rows, model):
    from core import model_endpoints
    from services import bot_side_jobs

    taint = TurnTaint()
    taint.mark("Kip watch findings")
    records = [{"item": i, "source": row["source"], "title": row["title"],
                "offer": ACTIONS[row["kind"]], "observed": row["signals"]} for i, row in enumerate(rows, 1)]
    prompt = ("Write one short reason per numbered item using the observed signals. Only JSON in this form: "
              '{"items":[{"item":1,"why":"..."}]}. Use all items in order. Reasons must be at most 160 characters.\n'
              + wrap_untrusted("watch findings", json.dumps(records, ensure_ascii=False)))
    result = await bot_side_jobs.generate(store.bot_id(), prompt, job=JOB, timeout=45, taint=taint,
                                          engine={"endpoint": model_endpoints.get_endpoint(model["id"]) or model,
                                                  "model": model.get("model"), "helper": False})
    raw = str(result.text)
    if len(raw) > 2000:
        raise ValueError("Invalid daily note")
    response = json.loads(raw)
    items = response.get("items") if isinstance(response, dict) and set(response) == {"items"} else None
    if not isinstance(items, list) or len(items) != len(rows):
        raise ValueError("Invalid daily note")
    for i, item in enumerate(items, 1):
        if not isinstance(item, dict) or set(item) != {"item", "why"} or type(item["item"]) is not int or item["item"] != i:
            raise ValueError("Invalid daily note")
        if not isinstance(item["why"], str) or not 1 <= len(item["why"].strip()) <= 160:
            raise ValueError("Invalid daily note")
    return [" ".join(item["why"].split()) for item in items]


def available_sources(user):
    from services import front_desk_access as access
    from core.front_desk_checks import source_key

    return {source_key(kind, item) for item in access.sources(user) for kind in access.KINDS if access.enabled(item, kind)}


def visible(row, allowed):
    return bool([source for source in row["watch_sources"] if source]) and all(
        source in allowed for source in row["watch_sources"] if source)


def running(user):
    from core import front_desk_watch_adapter as adapter

    if safety_controls.halted(user) or not store.settings().get("enabled", True):
        return False
    watch = store.read("watch")
    if watch.get("version") != store.VERSION or not watch.get("routine_id"):
        return False
    routine = adapter.get(watch["routine_id"], owner=user)
    return bool(routine and routine["enabled"])


def card_data(note):
    return {"title": TITLES[note["kind"]], "note_kind": note["kind"], "date": note["day"],
            "items": [{"id": row["id"], "kind": row["kind"], "what": ACTIONS[row["kind"]], "why": row["why"],
                       "source": {"kind": row["source"], "title": row["title"]}, "due_at": row["due_at"],
                       "status": row["status"], "task_id": row.get("task_id"),
                       "actions": [{"id": key, "label": label} for key, label in BUTTONS.items()]
                                  if row["status"] == "open" else []}
                      for row in note["items"]]}


def _rules_on():
    from core import host_features
    return host_features.enabled("kip_schedule_rules")


def candidates(state, allowed, now):
    dismissed = [d for d in store.read("brief").get("dismissed", ()) if now - d["at"] < 14 * DAY]
    seen = {row["id"] for note in state.get("notes", ()) for row in note["items"]}
    seen.update(d["id"] for d in dismissed)
    # Hard exclusions first: already shown or dismissed, expired, a source the person turned off.
    ranked = [(score(row, state, dismissed, now), row) for row in state.get("findings", ())
              if row["id"] not in seen and row["expires_at"] > now and visible(row, allowed)]
    if _rules_on():
        # 2.4.0 Kip §2 (kip_schedule_rules): score, then urgency (soonest due), then the newest evidence, then the id,
        # so two equal rows always come out in the same order.
        ranked.sort(key=lambda item: (-item[0], item[1]["due_at"] or float("inf"),
                                      -(item[1].get("observed_at") or 0), item[1]["id"]))
    else:
        ranked.sort(key=lambda item: (-item[0], item[1]["due_at"] or float("inf"), item[1]["id"]))
    return [row for weight, row in ranked if weight >= BAR]


MORNING_WINDOW = 4 * 3600   # a morning note not written within four hours of its time waits for tomorrow


def morning_window(now, at="08:00", zone="UTC"):
    """(start, end) of today's morning note as instants, for the local date `now` falls on. Across a clock change
    the local time is read as the wall clock shows it: a time the clocks skip (02:30 on a spring-forward night) starts
    at the first instant after the gap, and a time that happens twice (01:30 in autumn) starts at its first
    occurrence, so the note is never early, never doubled and never lost."""
    tz = ZoneInfo(zone or "UTC")
    local = datetime.fromtimestamp(now, tz)
    try:
        hour, minute = (int(x) for x in str(at).split(":", 1))
    except ValueError:
        hour, minute = 8, 0
    first = datetime(local.year, local.month, local.day, hour, minute, tzinfo=tz, fold=0).timestamp()
    back = datetime.fromtimestamp(first, tz)
    if (back.hour, back.minute) != (hour, minute):
        # Skipped by the clocks: walk from the earlier reading to the first minute the wall clock reaches it.
        start = datetime(local.year, local.month, local.day, hour, minute, tzinfo=tz, fold=1).timestamp()
        while start < first:
            seen = datetime.fromtimestamp(start, tz)
            if (seen.hour, seen.minute) >= (hour, minute) and seen.date() == local.date():
                break
            start += 60
    else:
        start = first
    return start, start + MORNING_WINDOW


def choose_note(state, today, allowed, now):
    preferences = store.settings()
    when = local_time(now).strftime("%H:%M")
    rows = candidates(state, allowed, now)
    if not rows:
        return None, []
    if _rules_on():
        # 2.4.0 Kip §1: the morning window as instants, right across clock changes; past its end the morning note
        # waits for tomorrow, and the day's rows stay for nudges.
        begin, end = morning_window(now, preferences.get("time", "08:00"), preferences.get("zone", "UTC"))
        morning = preferences.get("on", True) and begin <= now < end
    else:
        morning = preferences.get("on", True) and when >= preferences.get("time", "08:00")
    if morning and not any(note["kind"] == "morning" for note in today):
        return "morning", rows[:3]
    if store.cadence() == "morning":
        return None, []         # "Morning note only"
    due = [row for row in rows if row["due_at"] and row["due_at"] <= now + DAY]
    if due and sum(note["kind"] != "morning" for note in today) < MAX_NUDGES:
        if any(row["id"] in state.get("held", ()) for row in due):
            return "held", due[:3]
        return "nudge", due[:1]
    return None, []


async def compose_while_enabled(rows, model, user):
    from services.agent_service import agent_service

    async def admitted():
        with agent_service.run(store.bot_id()):
            return await compose(rows, model)

    task = asyncio.create_task(admitted())
    try:
        while not task.done() and running(user):
            await asyncio.wait({task}, timeout=1)
        return await task if task.done() and not task.cancelled() else None
    finally:
        if not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)


def post_staged(user, now):
    from services import front_desk_cards

    sid = store.main_thread_id()
    with store.LOCK:
        state = store.read("proactive")
        note = state.get("staged")
        if not note or not sid or not running(user) or reach_me.quiet_until(now=now):
            return None
        # If the process stopped after posting the card, finish the receipt using its original data.
        existing = front_desk_cards.card(sid, note["key"])
        if not existing:
            allowed = available_sources(user)
            note["items"] = [row for row in note["items"] if visible(row, allowed) and row["expires_at"] > now
                             and row["kind"] not in state.get("muted", ())]
            if note["day"] == local_time(now).date().isoformat() and note["items"]:
                front_desk_cards.post_card(sid, "proactive", card_data(note), key=note["key"])
            else:
                state.pop("staged")
                store.write("proactive", state)
                return None
        state.pop("staged")
        state.pop("held", None)
        state["notes"] = [old for old in state.get("notes", ()) if now - old["at"] < 30 * DAY] + [note]
        store.write("proactive", state)
        return note


async def tick(now=None):
    account = accounts.effective_account()
    with store.LOCK:
        if account in ACTIVE:
            return False
        ACTIVE.add(account)
    try:
        return await _tick(time.time() if now is None else now, clock=time.time if now is None else lambda: now)
    finally:
        with store.LOCK:
            ACTIVE.discard(account)


def _status_on():
    from core import host_features
    return host_features.enabled("kip_prep_status")


STATUS_REFRESH = 15 * 60


def _paused(state, reason, now):
    """Kip's visible processing state (2.4.0 K1, host feature kip_prep_status): when it last checked and, if it could
    not go on, why. The caller holds store.LOCK. True when the state changed and must be written: a new reason, or the
    same one checked again after STATUS_REFRESH (so a paused Kip does not rewrite its file every tick)."""
    if not _status_on():
        return False
    current = state.get("status") or {}
    if current.get("paused") == reason and now - (current.get("checked_at") or 0) < STATUS_REFRESH:
        return False
    state["status"] = {"checked_at": now, "paused": reason}
    return True


def _hold(state, reason, now):
    """An early return of the daily loop that records why (caller holds store.LOCK); always False. An account with no
    daily-loop state yet gets no file just to say nothing is paused."""
    if (reason is not None or state) and _paused(state, reason, now):
        store.write("proactive", state)
    return False


def _record_status(reason, now):
    if _status_on():
        with store.LOCK:
            _hold(store.read("proactive"), reason, now)
    return False


async def _tick(now, *, clock):
    from core import default_model
    from services import chat_live, reach_me as delivery
    from services.agent_service import agent_service

    user, bot = store.owner(), store.bot_id()
    if not bot or not running(user) or chat_live.is_processing(store.main_thread_id()):
        return False
    from services import kip_opportunities as shadow
    if shadow.enabled():   # 2.4.0 kip_shadow: records only, and no extra read while it is off
        shadow.safely(shadow.observe, store.read("proactive").get("findings", ()), now)
    day = local_time(now).date().isoformat()
    with store.LOCK:
        state = store.read("proactive")
        if not state.get("staged"):
            today = [note for note in state.get("notes", ()) if note["day"] == day]
            kind, rows = choose_note(state, today, available_sources(user), now)
            if not rows or len(today) >= MAX_NOTES:
                return _hold(state, None, now)   # nothing to say, or today's notes are done: not paused
            if reach_me.quiet_until(now=now):
                held = set(state.get("held", ())) | {row["id"] for row in rows}
                changed = _paused(state, "Quiet hours: notes wait until they end.", now)
                if held != set(state.get("held", ())) or changed:
                    state["held"] = sorted(held)[-300:]
                    store.write("proactive", state)
                return False
            admission = state.get("admission") or {}
            if admission.get("day") != day:
                admission = {"day": day, "attempts": 0, "retry_at": 0}
            if admission["retry_at"] > now:
                return False
            if admission["attempts"] >= MAX_NOTES:
                return _hold(state, f"{called()} could not write today's notes after three tries; it tries again tomorrow.", now)
            allowed, why_not = agent_service.can_run(bot)
            if not allowed:
                return _hold(state, why_not or f"{called()} cannot run right now.", now)
            model = select_model(store.settings().get("model_endpoint_id"))
            if not model:
                # K1: an explicit choice that is unavailable never falls back; now the reason shows.
                return _hold(state, f"The model connection chosen for {called()}'s notes is not available. Choose another in {called()}'s settings."
                             if store.settings().get("model_endpoint_id") else default_model.CONNECT, now)
            key = waits_for_key(store.settings().get("model_endpoint_id"), model)
            if key:
                return _hold(state, f"{called()}'s daily note waits: only {key}, an API key, could write it, and each one costs money. "
                             f"Choose it under Model in {called()}'s settings.", now)
            admission.update(attempts=admission["attempts"] + 1, retry_at=now + 900)
            state["admission"] = admission
            store.write("proactive", state)
        else:
            rows = []
    if rows:
        try:
            reasons = await compose_while_enabled(rows, model, user)
        except Exception:
            logger.warning("Kip could not compose a daily note")
            return _record_status(f"{called()}'s last note could not be written; it tries again in 15 minutes.", now)
        if reasons is None:
            return _record_status(f"{called()}'s last note could not be written; it tries again in 15 minutes.", now)
        with store.LOCK:
            state = store.read("proactive")
            if _status_on():
                # S2: the day's three tries are for failures. A note that was written gives its try back (the day's
                # note cap and the 15-minute spacing still hold).
                admission = state.get("admission") or {}
                if admission.get("day") == day and admission.get("attempts", 0) > 0:
                    admission["attempts"] -= 1
                state["status"] = {"checked_at": now, "paused": None}
            state["staged"] = {"key": f"kip-note:{day}:{len(today) + 1}", "kind": kind, "day": day, "at": now,
                               "items": [{**row, "why": why, "status": "open"} for row, why in zip(rows, reasons)]}
            store.write("proactive", state)
        shadow.safely(shadow.mark, [row["id"] for row in rows], "drafted", now)
    note = post_staged(user, clock())
    if not note:
        return False
    account = accounts.effective_account()
    if (running(user) and not reach_me.quiet_until(now=clock()) and not reach_me.paused(account) and
            reach_me.load(account)["saved"] and (agent_service.get(bot) or {}).get("notifications") is not False):
        try:
            await delivery.message_me(account, bot, "I left you a note in Kairos.", note["key"])
            shadow.safely(shadow.mark, [item["id"] for item in note.get("items", ())], "delivered", clock())
        except delivery.ReachRefused:
            pass
    return True


def project_inbox(user):
    from services import bot_attention
    from services.agent_service import agent_service

    try:
        notes = store.read("proactive").get("notes", ())
    except (OSError, ValueError):
        logger.warning("Could not read Kip's notes for the Inbox")
        return []
    if not notes or user != store.owner():
        return []
    sid, bot = store.main_thread_id(), agent_service.get(store.bot_id())
    if not bot or not sid:
        return []
    now = time.time()
    return [bot_attention._row(user, note["key"], "question",
                               {"title": TITLES[note["kind"]], "body": f"Open {called()} to see your suggestions.",
                                "created_at": note["at"], "session_id": sid},
                               bot, actions=["open"],
                               open=any(row["status"] == "open" and row["expires_at"] > now for row in note["items"]))
            for note in notes if now - note["at"] < 30 * DAY]


def act(user, note_key, item_id, action):
    from services import front_desk_cards, front_desk_suggestions

    store.require_owner(user)
    if action not in BUTTONS:
        raise ValueError("Unknown suggestion action")
    with store.LOCK:
        state = store.read("proactive")
        note = next((n for n in state.get("notes", ()) if n["key"] == note_key), None)
        row = next((r for r in note["items"] if r["id"] == item_id), None) if note else None
        if not row:
            raise KeyError(item_id)
        if row["status"] != "open" and row.get("action") != action:
            raise ValueError("This suggestion was already handled")
        if row["status"] == "open":
            if action == "do-it":
                if safety_controls.halted(user):
                    raise ValueError(safety_controls.HALT_MESSAGE)
                if not visible(row, available_sources(user)) or row["expires_at"] <= time.time():
                    raise ValueError(f"This source is no longer available to {called()}")
                task = front_desk_suggestions.start_watch_offer(row, ACTIONS[row["kind"]], user)
                row.update(status="started", task_id=task["id"])
                from services import kip_opportunities as shadow
                shadow.safely(shadow.mark, [row["id"]], "acted", time.time())
            elif action == "not-now":
                row["status"] = "snoozed"
            else:
                state["muted"] = sorted(set(state.get("muted", ())) | {row["kind"]})
                row["status"] = "dismissed"
            row["action"] = action
            store.write("proactive", state)
        data = card_data(note)
        front_desk_cards.update_card(store.main_thread_id(), note_key, {"fd_data": data})
        return {"card": data, "task_id": row.get("task_id")}
