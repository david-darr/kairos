"""What a scheduled task or routine cannot reach, said when it is turned on, and an alert when it loses access later
(2.4.0, a user's field report; host feature `routine_access_check`).

Before: a routine was turned on whatever it depended on, and when a connector signed out or a bot was paused, it kept
starting, failing the same way, and telling nobody.

`problems(task)` lists what the work depends on and cannot reach now, from records Kairos already keeps (no model, no
network call): the bot it runs as (there and allowed to run), the model connection it names, the connectors it was
given (there, on, signed in, answering, an address this account may reach), and an inbox a mail check can read.

- Turned on (a routine's patch or create, a task's PATCH with enabled): the list is kept on the task as
  `access_check` and returned with it, so the person sees at once what it cannot reach. With problems it is not
  switched on (the design's switch springs back): it stays off and `access_paused`, and turns itself back on once
  they are fixed (`check_again`, the person's Check again, or `sweep_paused` from the scheduler's tick). Each problem
  names its fix (`fix_kind` sign_in with the connector's id, or settings), and `passed` names what was fine
  (design: Designs/Field reports/spec.md, section 4).
- Before each run: with problems, the run does not start. The first time (or when the problems change) the owner is
  told once (services/field_alerts.py) and the routine is paused, so a blocked run is not repeated every hour. Check
  again, or another model for it, looks again at once. One that was off already (Run now) only does not run: it stays the person's choice.
- A run no later run makes up for (a one-time task's, an event's, one going on after a yes) is not lost: it waits on the
  task (`access_runs`, a one-time routine's as its retry) and goes once, late, when everything it needs is there again.
- What a bot was given and had lost before this check first ran here (a connector its owner removed or turned off) is no
  problem: its routines ran without it. `first_start` writes those down once; one that comes back counts from then on.


An API key nobody chose for work that runs by itself is such a problem too (`fix_kind` key, services/key_consent.py), also
while this feature is off: it waits for the person's yes (`allow_key`).
"""
from __future__ import annotations

import hashlib
import json
import logging
import time
from datetime import datetime, timezone
from typing import Optional

logger = logging.getLogger(__name__)

FEATURE = "routine_access_check"


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _before_file() -> str:
    from core import accounts
    return accounts.own("routine_access_before.json")


def _before() -> set[str]:
    from core.atomic_io import read_json
    found = read_json(_before_file(), None)
    return {i for i in found if isinstance(i, str)} if isinstance(found, list) else set()


def _forget_before(ids: set[str]) -> None:
    from core.atomic_io import write_json_atomic
    write_json_atomic(_before_file(), sorted(_before() - ids))


def _pause(task: dict) -> None:
    """Off until it can reach what it needs. The check has run here now, so nothing from here on is a loss from before it."""
    import os
    from core.atomic_io import write_json_atomic
    task["enabled"] = False
    task["access_paused"] = True
    if enabled() and not os.path.exists(_before_file()):
        write_json_atomic(_before_file(), [])


def _needed(task: dict, servers: dict) -> set[str]:
    """The connectors this task's bot was given, and the ones the task names."""
    from services.agent_service import agent_service
    agent = agent_service.get(task["agent_id"]) if task.get("agent_id") else None
    named = {str(n).strip().lower() for n in (task.get("allowed_connectors") or []) if str(n).strip()}
    return {i for i in (agent or {}).get("integration_ids") or [] if isinstance(i, str)} | {
        i for i, item in servers.items() if item.get("name", "").strip().lower() in named}


def first_start() -> None:
    """Once per account, before a routine runs: the connectors its bots were given that are gone, and the ones turned off. A
    routine kept running without them until this check came with an update, so they pause nothing. Not the ones a routine is
    paused for already (an earlier beta's check): that pause stands until they are back. Never raises."""
    import os
    from core import accounts, integrations
    from core.atomic_io import write_json_atomic
    from services.agent_service import agent_service
    from services.task_service import task_service
    try:
        for account in accounts.all_accounts():
            with accounts.as_account(account):
                if os.path.exists(_before_file()):
                    continue
                servers = {item["id"]: item for item in integrations._load().values() if item.get("kind") == "mcp_server"}
                off = {i for i, item in servers.items() if not item.get("enabled", True)}
                given = {i for bot in agent_service.list_agents() for i in bot.get("integration_ids") or [] if isinstance(i, str)}
                paused = {i for task in list(task_service._tasks.values()) if task.get("access_paused") for i in _needed(task, servers)}
                write_json_atomic(_before_file(), sorted((given - set(servers) | off) - paused))
    except Exception:  # noqa: BLE001 - tried again at the next start
        logger.exception("the connectors that were gone before the access check could not be read")


SWEEP_SECONDS = 600
MAX_WAITING = 20     # events may keep coming for weeks: what is over this is on its run's record as not run
LATE_NOTE = ("\n\n---\nThis run could not start at its time because something it needs was missing. It runs now. "
             "Say in your reply that it ran late.")
_last_sweep: dict[str, float] = {}


def _problem(what: str, why: str, fix: str, fix_kind: str = "settings", target: Optional[str] = None) -> dict:
    return {"what": what, "why": why, "fix": fix, "fix_kind": fix_kind, **({"target": target} if target else {})}


def problems(task: dict) -> list[dict]:
    return check(task)["problems"]


def _on_a_key(task: dict) -> list[dict]:
    from services import key_consent
    key = key_consent.asks(task)
    return [_problem(str(key.get("name") or "an API key")[:80], "It would run on this API key by itself, which costs money each time.",
                     "Allow it here, or pick another model for it.", "key", key["id"])] if key else []


def check(task: dict, told: Optional[list] = None) -> dict:
    """{"problems": [...], "passed": [names of what was checked and fine]}. `told` collects what only the person reads."""
    told = [] if told is None else told
    out: list[dict] = _on_a_key(task)
    if not enabled():
        return {"problems": out, "passed": []}
    passed: list[str] = []
    from core import integrations, model_endpoints, task_scope
    from services.agent_service import agent_service
    agent_id = task.get("agent_id")
    agent = agent_service.get(agent_id) if agent_id else None
    if agent_id and agent is None:
        out.append(_problem("its bot", "The bot it runs as was removed.", "Delete this routine or move it to another bot."))
    elif agent is not None:
        try:
            # Its daily runs are not access: a full day clears itself tomorrow, and this very run is already counted.
            allowed, refusal = agent_service._can_run(agent_id, count=False)
        except Exception:  # noqa: BLE001 - unknown: not guessed
            allowed, refusal = True, None
        if not allowed:
            out.append(_problem(f"{agent.get('name') or 'its bot'}", str(refusal or "The bot may not run now."),
                                "Turn the bot on, on its page."))
        else:
            passed.append(str(agent.get("name") or "its bot")[:80])
    endpoint_id = (agent or {}).get("endpoint_id") or task.get("endpoint_id")
    if endpoint_id and model_endpoints.get_endpoint(endpoint_id) is None:
        out.append(_problem("its model", "The model connection it runs on was removed.", "Pick another model for it."))
    elif endpoint_id:
        passed.append("its model")
    servers = {item["id"]: item for item in integrations._load().values() if item.get("kind") == "mcp_server"}
    wanted = [i for i in ((agent or {}).get("integration_ids") or []) if isinstance(i, str)]
    before = _before()
    back = {i for i in before if (servers.get(i) or {"enabled": False}).get("enabled", True)}
    if back:
        _forget_before(back)
        before -= back
    named = {str(n).strip().lower() for n in (task.get("allowed_connectors") or []) if str(n).strip()}
    for item in servers.values():
        if item["id"] in before:
            continue
        if item["id"] in wanted or item.get("name", "").strip().lower() in named:
            found = _server_problems(item, integrations)
            out.extend(found)
            if not found:
                passed.append(str(item.get("name") or "a connector")[:80])
    for missing in [i for i in wanted if i not in servers and i not in before]:
        out.append(_problem("a connector", f"A connector it was given ({missing[:12]}) was removed.",
                            "Choose its connectors again."))
    checks = ((task.get("routine") or {}).get("checks")) or []
    if "mail" in checks and set(checks) == {"mail"}:   # with other checks (Kip's own watch) it still has work to do
        from core import accounts, email_read, older_accounts
        owner = task_scope.owner_for(task)
        try:
            with accounts.afresh(True) as notes:      # as the routine itself finds them
                readable = email_read.readable_accounts(owner) if owner else []
                why = older_accounts.left_out(owner, lambda: email_read.readable_accounts(owner))
        except Exception:  # noqa: BLE001
            readable, why, notes = [], "", []
        if why:     # without the addresses: this goes to the run's error, the feed, hooks and other bots (for_person)
            why, _, fix = why.partition(older_accounts.HOW)
            out.append({**_problem("your inbox", why, older_accounts.HOW.strip() + " " + fix, "allow"), "older_accounts": True})
            told.append(notes[-1])      # the last one is about all of them; looking for them may have left some before
        elif not readable:
            out.append(_problem("your inbox", "Its mail check has no inbox Kairos may read.",
                                "Connect an inbox and turn on 'Let Kairos read this inbox' in Settings > Email.", "allow"))
        else:
            passed.append("your inbox")
    return {"problems": out, "passed": passed}


def for_person(task: dict, found: Optional[dict], user: Optional[str]) -> Optional[dict]:
    """The same check as this user reads it. For its person: which accounts from before sign-in it means (core/older_accounts.py). Looked up
    now, never kept on the task, which others read."""
    if not any(p.get("older_accounts") for p in (found or {}).get("problems") or []):
        return found
    from core.older_accounts import HOW, reads
    if not reads(task, user):
        return found
    told: list[str] = []
    check(task, told)
    why, _, fix = (told or [""])[0].partition(HOW)
    return {**found, "problems": [{**p, "why": why, "fix": f"{HOW.strip()} {fix}"} if why and p.get("older_accounts") else p
                                  for p in found["problems"]]}


def task_for_person(task: dict, user: Optional[str]) -> dict:
    return {**task, "access_check": for_person(task, task["access_check"], user)} if task.get("access_check") else task


def _server_problems(item: dict, integrations) -> list[dict]:
    name, ident = str(item.get("name") or "a connector")[:80], item.get("id")
    if not item.get("enabled", True):
        return [_problem(name, "This connector is turned off.", "Turn it on in Settings > Connectors.", "allow",
                         ident)]
    try:
        if not integrations.reachable(item):
            return [_problem(name, "This account may not reach its address.", "Ask an administrator.")]
    except Exception:  # noqa: BLE001
        pass
    if item.get("auth") == "oauth" and not (item.get("oauth") or {}).get("tokens"):
        return [_problem(name, "It is not signed in.", "Sign in to it in Settings > Connectors.", "sign_in", ident)]
    state = (item.get("status") or {}).get("state")
    if state == "signed_out":
        return [_problem(name, "Its sign-in ran out.", "Sign in to it again in Settings > Connectors.", "sign_in",
                         ident)]
    if state == "down":
        return [_problem(name, "It did not answer at its last check.", "Check it in Settings > Connectors.")]
    return []


def _digest(found: list[dict]) -> str:
    return hashlib.sha256(json.dumps(found, sort_keys=True).encode()).hexdigest()[:16]


def _record(task: dict) -> dict:
    result = check(task)
    task["access_check"] = {"checked_at": time.time(), "ok": not result["problems"], **result}
    return task["access_check"]


def on_enable(task_id: str) -> Optional[dict]:
    """The task was turned on: check it. With problems it goes back off and waits paused for them to be fixed.
    None when the feature is off."""
    if not enabled():
        return None
    from services.task_service import task_service
    task = task_service._tasks.get(task_id)
    if task is None or not task.get("enabled"):
        return None
    found = _record(task)
    if found["ok"]:
        task.pop("access_paused", None)
    else:
        _pause(task)
    task_service._save_tasks()
    return task["access_check"]


def check_again(task_id: str, by_hand: bool = True) -> Optional[dict]:
    """The person's Check again (or the sweep): a paused task whose problems are fixed turns back on.
    Returns the check with `turned_on`, and `events_off` when nothing starts it all the same; None when off or unknown.
    One that waits already is looked at while the check is off too: the question about an API key pauses a task then as well.
    `by_hand`: a repeating one whose time went by meanwhile gets its next time, as Turn on gives it, and does not run at once."""
    return _again(task_id, by_hand) if enabled() or waiting(task_id) else None


def waiting(task_id: str) -> bool:
    """Whether Kairos holds this task, or a run of it, until something is put right."""
    from services.task_service import task_service
    task = task_service._tasks.get(task_id) or {}
    return bool(task.get("access_paused") or task.get("access_runs"))


def _next_time(task: dict) -> None:
    from services import bot_routines
    from services.task_service import _stamp_seconds, task_service
    routine, due = task.get("routine"), _stamp_seconds(task.get("next_run_at"))
    if due is None or due > time.time():
        return      # started by events, or its time is still to come
    if bot_routines.repeats(task) if routine else task.get("schedule_kind") in ("daily", "interval"):
        task["next_run_at"] = task_service.time_after_now(task)


def _again(task_id: str, by_hand: bool = False) -> Optional[dict]:
    from services.task_service import task_service
    task = task_service._tasks.get(task_id)
    if task is None:
        return None
    result = _record(task)
    turned_on = bool(result["ok"] and task.get("access_paused"))
    if turned_on:
        task["enabled"] = not _time_used(task)   # a one-time routine only has its one run left: that goes now
        task.pop("access_paused", None)
        if by_hand:
            _next_time(task)
    if task.get("access_runs") and result["ok"] and not _undeclared(task):
        task["access_back"] = True
    task_service._save_tasks()
    return {**result, "turned_on": turned_on, "events_off": _events_off(task)}


def allow_key(task_id: str) -> Optional[dict]:
    """The person's yes to the API key this task waits for, and with it to everything that runs by itself on that key: those
    tasks turn back on, unless they wait for something else too. Returns the task's check with `turned_on`."""
    from services import key_consent
    from services.task_service import task_service
    task = task_service._tasks.get(task_id)
    if task is None:
        return None
    if key := key_consent.asks(task):
        key_consent.allow(key["id"])
    for card in [row for row in list(task_service._tasks.values()) if row.get("schedule_kind") == "card" and row.get("access_check")]:
        if not _on_a_key(card):
            _card_free(card)
    for other_id, other in list(task_service._tasks.items()):
        if other_id != task_id and (other.get("access_paused") or other.get("access_runs")) \
                and any(p.get("fix_kind") == "key" for p in (other.get("access_check") or {}).get("problems") or []):
            _again(other_id)
    if task.get("schedule_kind") == "card":
        left = _on_a_key(task)
        return {"checked_at": time.time(), "ok": not left, "problems": left, "passed": [], "turned_on": not left}
    return _again(task_id)


def _tell_of_key(task: dict, key: dict, where: str) -> None:
    """One question for each key, however many tasks and cards wait for it."""
    from services import field_alerts
    field_alerts.tell_owner_soon(f"access-key:{key['target']}",
                                 f"Kairos waits for your OK. \"{str(task.get('name'))[:80]}\" and anything else that runs by itself "
                                 f"would use your API key \"{key['what']}\", which costs money each time. Open it {where} and "
                                 "press Allow (once is enough), or pick another model for it.")


def card_waits(card: dict) -> bool:
    """A card on the board that would be taken up by itself: whether it stays in Ready until the person allows its API key. The
    question is kept on the card, where the board shows it."""
    from services import agent_handoff
    from services.task_service import task_service
    found = _on_a_key(card)
    stored = task_service._tasks.get(card["id"])
    if stored is None or not found:
        if stored and stored.get("access_check"):
            _card_free(stored)
        return bool(found)
    if (stored.get("access_check") or {}).get("problems") != found:
        stored["access_check"] = {"checked_at": time.time(), "ok": False, "problems": found, "passed": []}
        task_service._save_tasks()
        agent_handoff.sync_card(stored)
        _tell_of_key(stored, found[0], "on the work board in Tasks")
    return True


def waits_for_key(card: dict) -> bool:
    """The same from what is kept, for the clocks of a job (services/agent_handoff.py): the person's time is not the job's."""
    return card.get("schedule_kind") == "card" and card.get("status") == "ready" and bool(card.get("access_check"))


def _card_free(stored: dict) -> None:
    """It may go: its job's clocks start now."""
    from core import bot_assignments
    from services import agent_handoff
    from services.task_service import task_service
    stored.pop("access_check", None)
    stored["waited_until"] = time.time()
    if stored.get("assignment_id"):
        bot_assignments.renew(stored["assignment_id"])
    task_service._save_tasks()
    agent_handoff.sync_card(stored)


def sweep_due(account_id: str, now: Optional[float] = None) -> bool:
    now = time.time() if now is None else now
    if not enabled() or now - _last_sweep.get(account_id, 0) < SWEEP_SECONDS:
        return False
    _last_sweep[account_id] = now
    return True


def _events_off(task: dict) -> bool:
    """Whether what starts this routine is turned off or deleted (core/bot_app_events.py)."""
    routine = task.get("routine") or {}
    if routine.get("kind") != "event":
        return False
    from core import bot_app_events, task_scope
    try:
        return bot_app_events.source_state(routine.get("source"), task_scope.owner_for(task)) != "on"
    except Exception:  # noqa: BLE001 - not known: told as ever
        logger.exception("could not read whether the trigger of %s is on", task.get("id"))
        return False


def sweep_paused() -> list[str]:
    """Paused tasks whose problems are fixed turn back on, and their owner is told once. Returns their ids."""
    from services import field_alerts
    from services.task_service import task_service
    back = []
    for task_id, task in list(task_service._tasks.items()):
        waits = bool(task.get("access_runs") and not task.get("access_back"))
        if not task.get("access_paused") and not waits:
            continue
        try:
            result = check_again(task_id, by_hand=False)
        except Exception:  # noqa: BLE001 - one routine's check never stops the others
            logger.exception("access check of %s failed", task_id)
            continue
        if result and (result["turned_on"] or waits and task.get("access_back")):
            back.append(task_id)
            if task.get("enabled") and _events_off(task):
                continue        # it is back, but nothing starts it until the person turns its trigger on
            field_alerts.tell_owner_soon(f"access-back:{task_id}:{int(result['checked_at'])}",
                                         f"\"{str(task.get('name'))[:80]}\" {'is on again' if task.get('enabled') else 'runs now'}: "
                                         "it can reach what it needs.", level="info")
    return back


def holds(task: dict) -> bool:
    """Whether anything can keep this task waiting: the check, or without it the question about an API key and what the task
    says it needs (services/task_needs.py)."""
    return enabled() or bool(_on_a_key(task)) or _undeclared(task)


def _undeclared(task: dict) -> bool:
    from services import task_needs
    return bool(task_needs.enabled() and task.get("needs") and task_needs.missing(task))


def _time_used(task: dict) -> bool:
    """A one-time routine that is off because it has had its time (services/bot_routines.py)."""
    from services import bot_routines
    routine = task.get("routine")
    return bool(routine and routine.get("kind") != "event" and not bot_routines.repeats(task) and not task.get("next_run_at"))


def waits_as_retry(task: dict, source: str) -> bool:
    """A one-time routine's only run, not started: it waits as its retry (core/bot_routine_runner.py not_started)."""
    return _time_used(task) and holds(task) and source in ("schedule", "retry", "startup", "reconnect")


def keep(task: dict, source: str) -> bool:
    """A plain task's run that cannot start now: kept on the task when no later run makes up for it. False when it is not."""
    from services import limit_watch, task_recovery
    from services.task_service import task_service
    stored = task_service._tasks.get(task["id"])
    if stored is None or not holds(task) or not task_recovery.plain(stored):
        return False
    own = task.get("access_own")   # it waited before: what it had then, without the note on being late
    if own is None:
        own = {key: task[key] for key in limit_watch._OWN if task.get(key) and task[key] != stored.get(key)}
    other = limit_watch._other_work(own)
    if not other and (source == "manual" or not stored.get("once_used")):
        return False   # the person sees that it did not start, or its schedule brings the next one
    waiting = [run for run in stored.get("access_runs") or [] if limit_watch._other_work(run) != other or
               other and not (own.get("resume_of") and own["resume_of"] == run.get("resume_of"))]
    if len(waiting) >= MAX_WAITING or not task_recovery.promise(stored):
        return False
    stored["access_runs"] = waiting + [own]
    stored.pop("access_back", None)
    return True


def begin(task: dict, source: str) -> dict:
    """A plain task's run really starts: one that waited here is the same work, as in limit_watch.begin."""
    from services import limit_watch
    from services.task_service import task_service
    stored = task_service._tasks.get(task["id"])
    waiting = (stored or {}).get("access_runs") or []
    if not waiting or task.get("access_own") is not None:
        return task
    mine = next((run for run in waiting if not run.get("prompt")), None) if source == "manual" else None
    _leave(stored, [run for run in waiting if run is not mine and limit_watch._other_work(run)])
    task_service._save_tasks()
    return {**task, **(mine or {})}


def _leave(stored: dict, runs: list[dict]) -> None:
    stored["access_runs"] = runs
    if not runs:
        stored.pop("access_runs"), stored.pop("access_back", None)


def due_back() -> list[dict]:
    """Tasks with a run that waited here and may start: everything it needs is there again, or the check was turned off."""
    from services.task_service import task_service
    return [task for task in list(task_service._tasks.values())
            if task.get("access_runs") and (task.get("access_back") or not holds(task))]


def take(task: dict) -> dict:
    """One waiting run, taken off the task to start now. Any others stay, each for a pass of its own."""
    from services.task_service import task_service
    own = {}
    stored = task_service._tasks.get(task["id"])
    if stored is not None:
        own, *rest = stored.get("access_runs") or [{}]
        _leave(stored, rest)
    return {**task, **own, "resume_note": (own.get("resume_note") or "") + LATE_NOTE, "access_own": own}


def before_run(task: dict, source: str = "manual") -> Optional[str]:
    """None to run. Otherwise why it did not: the routine is paused and its owner told once per set of problems.
    A built-in task is asked only about the key, and a run started by hand is not asked about it."""
    told: list[str] = []
    found = _on_a_key(task) if task.get("builtin_action") else check(task, told)["problems"]
    from core import older_accounts
    older_accounts.keep(task["id"], told)       # on this run's record, for its person
    if source == "manual":
        found = [p for p in found if p["fix_kind"] != "key"]
    if not found:
        return None
    from services.task_service import task_service
    stored = task_service._tasks.get(task["id"])
    key = found[0] if len(found) == 1 and found[0]["fix_kind"] == "key" else None
    reason = f"Not run: {key['why'][:1].lower()}{key['why'][1:]} ({key['what']})" if key else \
        "Not run: it cannot reach " + "; ".join(f"{p['what']} ({p['why']})" for p in found)[:600]
    # Off by the person: it stays theirs. One that events start has no switch and is never "on": it waits for the connector
    # like any other, or its events would start it again on every tick.
    events = ((stored or {}).get("routine") or {}).get("kind") == "event"
    waits = bool(stored) and waits_as_retry(stored, source)
    pauses = bool(stored and (stored.get("enabled") or stored.get("access_paused") or events or waits))
    kept = keep(task, source) or waits
    if kept and not key:
        reason += ". It runs once when that is fixed"
    if stored is not None:
        _record(stored)
        if pauses:
            _pause(stored)
        routine = stored.get("routine")
        if isinstance(routine, dict):
            routine.setdefault("status", {}).pop("queued", None)
        task_service._save_tasks()
    from services import field_alerts
    if key:
        _tell_of_key(task, key, "in Automations")
        return reason
    fixes = " ".join(dict.fromkeys(p["fix"] for p in found))
    field_alerts.tell_owner_soon(f"access:{task['id']}:{_digest(found)}",
                                 f"Kairos {'paused' if pauses else 'did not run'} \"{str(task.get('name'))[:80]}\": it "
                                 "cannot reach " + ", ".join(p["what"] for p in found)[:200] + f". {fixes}"
                                 + (" It runs by itself once that is fixed." if kept else
                                    " The events that wait are handled once it is back." if events else
                                    " It turns itself back on once that is fixed. Check again in Automations does it at once." if pauses
                                    else " Then use Run now if it is still needed."))
    return reason
