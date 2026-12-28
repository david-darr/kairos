"""Unattended runs that fail, are missed or overlap: say why, retry safely, catch up once, keep the work so far (2.4.0,
a user's field report; host feature `task_run_recovery`).

Plain scheduled tasks only: routines (core/bot_routine_runner.py) and board cards (services/task_service.py) have their
own classed failures and retries.

- Why a run failed: `classify` names the cause (sign-in, usage limit, network, model removed, other) with what to do,
  and both go on the run record (`failure_cause`, `failure_advice`).
- Work so far: the failed run's steps (tools used, files changed, actions outside Kairos) from its own timeline
  (core/bot_assignments.py evidence) are kept on the run record as `partial`.
- Retry safely: a network or usage-limit failure is tried again after a wait (RETRY_WAITS, at most MAX_RETRIES times),
  but never when the failed run may already have done something outside Kairos (a send, a post, an invitation, a command that does more than look:
  `steps_beyond`), whatever stopped it: a retry could do it twice, so the owner is told instead. A retry's prompt names what the failed run did, so it checks before redoing.
- Missed runs: an occurrence missed while Kairos was off is not just skipped: one catch-up run goes now (one for the
  whole gap, never a backlog), saying when it was due. One that came due while the task was still running is queued
  to run right after it, instead of skipped.
- A run that will not be retried tells the owner once (services/field_alerts.py).
"""
from __future__ import annotations

import logging
import re
import time
from datetime import datetime
from typing import Optional

logger = logging.getLogger(__name__)

FEATURE = "task_run_recovery"
MAX_RETRIES = 3
RETRY_WAITS = {"network": (300, 900, 2700), "usage_limit": (1800, 3600, 7200)}
NOTE_ITEMS = 20

CAUSES = {
    "sign_in": ("sign in", "signed out", "log in", "login", "unauthorized", "unauthorised", "401", "authentication",
                "token expired", "expired token", "invalid api key", "invalid_api_key", "credentials", "not logged in"),
    "usage_limit": ("usage limit", "rate limit", "rate_limit", "429", "quota", "limit reached", "too many requests",
                    "overloaded", "credit balance", "out of credits", "limit resets", "hit your limit"),
    "network": ("timed out", "timeout", "connection", "network", "unreachable", "502", "503", "504",
                "temporarily unavailable", "dns", "reset by peer", "eof occurred"),
    "model_missing": ("has been removed", "pick another on", "model not found", "unknown model"),
}
ADVICE = {
    "sign_in": "The model's sign-in has run out. Sign in again in Settings > Models; the task then runs as scheduled.",
    "usage_limit": "The model's usage limit was reached. Kairos tries again later; nothing else is needed unless it "
                   "keeps failing.",
    "network": "The connection failed. Kairos tries again shortly.",
    "model_missing": "The model this task runs on was removed. Pick another on the task.",
    "outside_actions": "The run stopped after doing something outside Kairos, so it was not retried: a retry could do "
                       "it twice. Check what it did, then use Run now if more is needed.",
    "other": "Open the run on the Automations tab to see the error, then use Run now once it is fixed.",
}

# The Automation sheet's cause card heading (Designs/Field reports/spec.md, section 3).
HEADINGS = {
    "sign_in": "The model's sign-in ran out",
    "usage_limit": "The model's usage limit was reached",
    "network": "The connection failed",
    "model_missing": "The model it runs on was removed",
    "other": "The run stopped with an error",
}


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def plain(task: dict) -> bool:
    return bool(task) and not task.get("agent_id") and not task.get("routine") and task.get("schedule_kind") != "card"


def classify(error) -> str:
    text = str(error or "").lower()
    for cause, words in CAUSES.items():
        if any(word in text for word in words):
            return cause
    return "other"


def _steps(run_id: Optional[str]) -> dict:
    if not run_id:
        return {}
    try:
        from core import bot_assignments
        proof = bot_assignments.evidence(run_id)
    except Exception:  # noqa: BLE001 - no timeline: nothing known, not guessed
        logger.exception("could not read a failed run's steps")
        return {}
    return {key: list(proof.get(key) or [])[:NOTE_ITEMS] for key in ("tools", "files_changed", "outward_actions")}


# Names the gate has no class for, that only find a tool, search the web or read what an earlier command printed (that command was
# a step of its own). Claude Code's Skill is not here: a skill may hold commands that run as it loads, and they are no step.
LOOKS = frozenset({"ToolSearch", "BashOutput", "TaskOutput"})
# Work given to a card, a chat or another bot: made a second time it is done, and may send, a second time.
HANDS_ON = frozenset({"create_task", "retry_thread", "start_chat", "message_chat", "hand_to_agent", "kip_prompt_chat", "fd_start_task", "fd_route"})
IN_WORDS = {"Skill": "a skill"}
# A helper's own steps are on record too, and tell what it did; the call that started it says no more than whether it was over.
CLAUDE_HELPER = frozenset({"Agent", "Task"})
KAIROS_HELPER = "delegate"
GOES_OUT = frozenset({"submit", "schedule", "send", "publish", "share"})
_PATHS = frozenset({"path", "file_path", "filename", "notebook_path"})
NOT_KEPT = "steps that were not kept"


def guards_reruns() -> bool:
    """Whether a run's steps are kept as they happen, so that what a restart of Kairos cut off is held to the same rule."""
    from core import host_features
    return host_features.enabled("rerun_guard")


def beyond_reading(task_id: Optional[str], since: float, run_id: Optional[str] = None) -> list[str]:
    """The steps of a task's runs since then, or of one run, that may have done something outside Kairos, in plain words; empty
    only when every step is known to have read, or worked inside Kairos."""
    return list(dict.fromkeys(step["words"] for step in steps_beyond(task_id, since, run_id)))


def used_beyond(steps: list[tuple[str, object]]) -> list[str]:
    """beyond_reading for a turn that is not written down yet: its tools so far, as (name, arguments)."""
    from core import runs
    events = [{"kind": "tool_started", "name": name, "ok": None, "detail": runs.clip_ends(runs.clip(args), runs.TIMELINE_CLIP)} for name, args in steps]
    return list(dict.fromkeys(step["words"] for step in _beyond({"": events}, {})))


def cut_off(task_id: str, since: float) -> list[str]:
    """beyond_reading for a run that Kairos was closed or killed in. One that an older version ran kept no steps: nobody knows."""
    from core import session_manager_store as store
    done = beyond_reading(task_id, since)
    if done or not since or not guards_reruns() or since >= store.steps_kept_since():
        return done
    kept = any(r["started_at"] >= since - 1 for r in [*store.find_runs(task_id=task_id), *store.live_runs(task_id=task_id)])
    return [] if kept else [NOT_KEPT]


_SENDER = re.compile(r'(?<!\\)"from_account"\s*:\s*"([^"\\]+)"')


def _sender(args: dict, detail: str) -> str:
    """The address an email step went from, "" when the record does not say. A long call is kept with its middle cut out, so
    its text is read too; a quote inside the email's own words is escaped there and never matches."""
    given = args.get("from_account")
    found = None if isinstance(given, str) else _SENDER.search(detail)
    return (given if isinstance(given, str) else found.group(1) if found else "").strip().lower()


def _claude_helpers_over(events: list[dict], place: int) -> bool:
    """Whether every Claude helper of this run came back, with steps of the one started at `place` on record. One still at work,
    in the background or failed may have done what nobody wrote down."""
    calls = [(n, e) for n, e in enumerate(events) if e["name"] in CLAUDE_HELPER]
    ends = [n for n, e in calls if e["kind"] == "tool_finished"]
    return (len(ends) * 2 == len(calls) and all(e["ok"] and "Async agent launched" not in (e["detail"] or "") for n, e in calls if n in ends)
            and any(e["kind"] == "tool_started" and e["name"] not in CLAUDE_HELPER for e in events[place:max(ends)]))


def _kairos_helpers_over(run_id: str, children: list[dict]) -> bool:
    """Whether every helper this run started is over and left its own run record."""
    from core import helpers
    try:
        started = helpers._rows("parent_run_id = ?", (run_id,))
    except Exception:  # noqa: BLE001 - not known is never "nothing"
        logger.exception("could not read a run's helpers")
        return False
    left = [r for r in children if r.get("surface") == "helper"]     # one cut off by a restart has no record
    return bool(started) and len(left) >= len(started) and not any(r["status"] in ("waiting", "running", "lost") for r in started)


def steps_beyond(task_id: Optional[str], since: float, run_id: Optional[str] = None) -> list[dict]:
    """beyond_reading's steps, each one: {words, tool, sender}. Told from the approval gate's own classes, so it holds for every
    model: a command that does more than look (core/look_only.py), a connector's action nobody can name, work handed on, a helper
    not known to be over and a step that was not kept all count."""
    from core import session_manager_store as store
    try:
        cut = store.live_runs if guards_reruns() else lambda **of: []       # runs that Kairos was closed in
        rows = [{"id": run_id}] if run_id else [r for r in [*store.find_runs(task_id=task_id), *cut(task_id=task_id)] if r["started_at"] >= since - 1]
        children = {r["id"]: [*store.find_runs(parent_id=r["id"]), *cut(parent_id=r["id"])] for r in rows}
        rows += [child for r in rows for child in children[r["id"]]]
        events = {r["id"]: store.run_events(r["id"]) or guards_reruns() and store.live_steps(r["id"]) or [] for r in rows}
    except Exception:  # noqa: BLE001 - not known is never "nothing"
        logger.exception("could not read a run's steps")
        return [{"words": "steps that could not be read", "tool": "", "sender": ""}]
    return _beyond(events, children)


def _beyond(events: dict, children: dict) -> list[dict]:
    """steps_beyond for steps at hand: `events` by run id, `children` the helper runs each of them started."""
    import json
    from core import bot_policy as policy, bot_tool_catalog as catalog, look_only, tool_access, tool_search, work_steps
    looks = LOOKS | tool_access.OWN_WEB_TOOLS | {tool_search.SEARCH, tool_search.DESCRIBE}
    hands_on = HANDS_ON | policy.TEAM_HANDOFF_TOOLS
    found = []
    for run_id, place, step in ((run_id, n, e) for run_id, kept in events.items() for n, e in enumerate(kept) if e["kind"] in ("tool_started", "truncated")):
        name, detail = catalog.canonical(step["name"] or ""), step["detail"] or ""
        name = tool_search.LEGACY.get(name, name)
        name = work_steps.AS_CLAUDE.get(name, name)
        if step["kind"] == "truncated":
            found.append({"words": NOT_KEPT, "tool": "", "sender": ""})
            continue
        try:
            args = json.loads(detail)
        except ValueError:      # a long call is kept with its middle cut out
            args = {}
        args = args if isinstance(args, dict) else {}
        if name == tool_search.CALL:
            name, args = str(args.get("name") or name), args.get("arguments") if isinstance(args.get("arguments"), dict) else {}
        mcp = tuple(name.split("__", 2)[1:]) if name.startswith("mcp__") and name.count("__") >= 2 else None
        # A path among the arguments makes any tool a file's, and "draft" in a name wins over "submit": neither is taken on trust.
        op = policy.classify(name, args if name in policy.FILE_EDIT_TOOLS | policy.PERSON_FILE_READ_TOOLS | policy.SHELL_TOOLS
                             else {k: v for k, v in args.items() if k not in _PATHS}, mcp)
        drafts = op.kind == policy.DRAFT and not GOES_OUT & {*catalog.tokens(mcp[1] if mcp else name), *catalog.tokens(str(args.get("action") or ""))}
        if name in looks or op.kind == policy.READ or drafts \
                or name not in hands_on and op.kind == policy.EDIT and op.scope in ("internal", "file") and not op.destructive:
            continue
        if name in CLAUDE_HELPER and not args.get("run_in_background") and _claude_helpers_over(events[run_id], place) \
                or name == KAIROS_HELPER and _kairos_helpers_over(run_id, children.get(run_id) or []) \
                or "\u2026" not in detail and look_only.command(name, args.get("command")):
            continue
        helper = name in CLAUDE_HELPER or name == KAIROS_HELPER
        words = "a command" if name in look_only.SHELLS else "a helper" if helper else IN_WORDS.get(name) or \
            re.sub(r"[_\W]+", " ", mcp[1] if mcp else name).strip().lower()
        found.append({"words": words, "tool": name, "sender": _sender(args, detail)})
    return found


# The next planned retry of a task is on the task itself; those after it, each a failed run with work of its own, are in
# `retry_more` as rows of the same keys.
RETRY_ROW = ("retry_at", "retry_count", "retry_cause", "retry_note", "retry_own")
RETRY_KEYS = (*RETRY_ROW, "retry_more")
MAX_WAITING = 20


def _planned(task: dict) -> list[dict]:
    first = [{key: task[key] for key in RETRY_ROW if key in task}] if task.get("retry_at") else []
    return first + list(task.get("retry_more") or [])


def _plan(task: dict, rows: list[dict]) -> None:
    for key in RETRY_KEYS:
        task.pop(key, None)
    if rows:
        first, *more = sorted(rows, key=lambda row: row["retry_at"])
        task.update(first, **({"retry_more": more} if more else {}))


def drop_waiting(task: dict) -> None:
    """A plain task that is turned off, by the person or as a backup is put back: what waited to run again goes with it, and a
    one-time task no longer counts as off only because its time was used (`may_go_on`). Changes the given record only, so
    core/backup.py can use it on a file before any store is open."""
    task["turned_off_at"] = time.time()
    if task.get("schedule_kind") == "once":
        task["once_used"] = False
    for key in ("after_reset_at", "after_reset_run", "access_runs", "access_back", "begun_off", *RETRY_KEYS):
        task.pop(key, None)


def begun_off(task: dict) -> bool:
    """This run was started by hand or by an event on a task the person keeps off, after they turned it off. What it is
    promised (a retry, a run after the reset, going on after a yes) is kept; its schedule stays off."""
    off = task.get("turned_off_at")
    return not off or float(task.get("run_started_at") or 0) > off


def promise(task: dict) -> bool:
    """Whether a run of this task may be promised another. The mark on the task is what lets it start: what an older Kairos
    left waiting on a task that was turned off has none."""
    from services.task_service import task_service
    if task_service.may_go_on(task):
        return True
    if begun_off(task):
        task["begun_off"] = True
        return True
    return False


def promised(task: dict) -> bool:
    """What waits on this task may start."""
    from services.task_service import task_service
    return bool(task_service.may_go_on(task) or task.get("begun_off"))


def _own_work(run: Optional[dict], task: dict) -> dict:
    """What this run had that no other run of the task does: an event's text, or an approved step it went on with."""
    if not run or not (run.get("resume_of") or run.get("prompt") != task.get("prompt")):
        return {}
    keys = ("prompt", "taint") + (("resume_of", "resume_note") if run.get("resume_of") else ())
    return {key: run[key] for key in keys if run.get(key) and run[key] != task.get(key)}


def on_failure(task_id: str, error, run: Optional[dict] = None) -> Optional[dict]:
    """A plain task's run failed: classify it, keep its steps, plan a safe retry or tell the owner. Returns what was
    decided (also written onto the run record through run_extra). None when this does not apply."""
    from services.task_service import task_service
    task = task_service._tasks.get(task_id)
    if not enabled() or not plain(task):
        return None
    cause = classify(error)
    steps = _steps(task.get("run_id"))
    outward = steps.get("outward_actions") or []
    # What waits already: other runs' own work stays. The task's ordinary work is one, so a retry of it is planned once.
    row = (run or {}).get("retry_row") or {}
    own = row.get("retry_own") if row else _own_work(run, task)
    planned = _planned(task)
    others = planned if own else [r for r in planned if r.get("retry_own")]
    same = next((r for r in planned if not r.get("retry_own")), {}) if not own else {}
    count = int((run or {}).get("retry_try") or same.get("retry_count") or 0)
    waits = RETRY_WAITS.get(cause)
    decided = {"failure_cause": cause, "failure_heading": HEADINGS.get(cause, HEADINGS["other"]),
               "failure_advice": ADVICE[cause], "partial": steps}
    sent = task.pop("sent_check", None) if outward else None
    from services import sent_check
    more = steps_beyond(task_id, task.get("run_started_at") or 0) if waits else []
    if more and (not outward or any(step["tool"] not in sent_check.SEND_TOOLS for step in more)):
        outward, sent = more, None      # a post, a share, an invitation or a helper's step, which a name alone does not tell
    if outward and sent and sent.get("state") == "none_sent" and waits and count < MAX_RETRIES:
        # Every outside action was an email send and Gmail's Sent folder holds nothing from this run (services/sent_check.py):
        # the email never went out, so the retry may go.
        outward = []
        steps = {**steps, "sent_check": "Gmail Sent held nothing from the failed run, so no email went out."}
        decided["partial"] = steps
    elif outward and sent and sent.get("state") == "sent":
        decided.update(failure_advice="The run failed after it sent email: Gmail Sent shows it went out, so it was not "
                                      "retried and nothing was sent twice. Check Sent, then use Run now if more is needed.",
                       retry="no: Gmail Sent shows the email already went out")
    if outward:
        if "retry" not in decided:
            used = list(dict.fromkeys(step["words"] for step in more))
            decided.update(failure_advice=ADVICE["outside_actions"] + (f" It had already used: {', '.join(used[:5])}." if used else ""), retry="no: it already acted outside Kairos")
    elif waits and count < MAX_RETRIES and not promise(task):
        decided.update(failure_advice="The task was turned off while it ran, so it is not tried again. Use Run now if it is still needed.",
                       retry="no: the task was turned off while it ran")
    elif waits and count < MAX_RETRIES and len(others) >= MAX_WAITING:
        decided.update(failure_advice=f"{MAX_WAITING} failed runs of this task already wait to be tried again, so this one is not. "
                                      "Use Run now if it is still needed.", retry="no: too many already wait")
    elif waits and count < MAX_RETRIES:
        wait = waits[min(count, len(waits) - 1)]
        if cause == "usage_limit":
            # Retry just after the limit's reset when it is known (services/limit_watch.py, limit_watch).
            from services import limit_watch
            wait = limit_watch.retry_wait(task) or wait
        again = {"retry_at": time.time() + wait, "retry_count": count + 1, "retry_cause": cause,
                 "retry_note": _retry_note(cause, steps, count + 1), "retry_own": own}
        _plan(task, [*others, again])
        decided["retry"] = f"in {round(wait / 60)} minutes (try {count + 1} of {MAX_RETRIES})"
        decided["retry_plan"] = {"at": again["retry_at"], "try": count + 1, "of": MAX_RETRIES}
    else:
        decided["retry"] = "no"
    task["run_extra"] = {**(task.get("run_extra") or {}), **decided}
    if not decided["retry"].startswith("in "):
        _plan(task, others)
        from services import field_alerts
        field_alerts.tell_owner_soon(f"task-failed:{task_id}:{task.get('run_id') or time.time()}",
                                     f"Kairos: the scheduled task \"{str(task.get('name'))[:80]}\" failed "
                                     f"({cause.replace('_', ' ')}). {decided['failure_advice']}")
    return decided


def cancel_retry(task_id: str) -> bool:
    """The person's Don't retry: what is planned to be tried again is dropped. False when none was planned."""
    from services.task_service import task_service
    task = task_service._tasks.get(task_id)
    if task is None or not task.get("retry_at"):
        return False
    _plan(task, [])
    task_service._save_tasks()
    return True


def on_success(task_id: str, run: Optional[dict] = None) -> None:
    from services.task_service import task_service
    task = task_service._tasks.get(task_id)
    if task is not None:
        # A retry is taken off the task as it starts, so one still planned was not this run: an event's work, or an approved
        # step's, is still to be done. The task's ordinary work is done now, unless this run had work of its own.
        if not _own_work(run, task):
            _plan(task, [row for row in _planned(task) if row.get("retry_own")])
        if not task.get("after_reset_run"):   # held until a reset, and done meanwhile: not done twice
            task.pop("after_reset_at", None)


def _retry_note(cause: str, steps: dict, attempt: int) -> str:
    did = []
    if steps.get("sent_check"):
        did.append(steps["sent_check"])
    if steps.get("tools"):
        did.append("Tools it used: " + ", ".join(str(t)[:80] for t in steps["tools"]))
    if steps.get("files_changed"):
        did.append("Files it changed: " + "; ".join(str(f)[:200] for f in steps["files_changed"]))
    lines = "\n".join(did) or "Nothing was recorded before it stopped."
    from core import untrusted
    return (f"\n\n---\nThis is try {attempt} of a run of this task that failed ({cause.replace('_', ' ')}). Check what "
            "the failed run already did before redoing anything, and do not repeat finished steps.\n"
            + untrusted.wrap_untrusted("the failed run's recorded steps", lines))


def due_retries(now: Optional[float] = None) -> list[dict]:
    if not enabled():
        return []
    from services.task_service import task_service
    now = time.time() if now is None else now
    return [task for task in list(task_service._tasks.values())
            if plain(task) and promised(task) and task.get("retry_at") and task["retry_at"] <= now]


def retry_run(task: dict) -> dict:
    """The task as its retry runs: the note in its prompt, the turn marked (the note quotes recorded steps)."""
    from services.task_service import task_service
    stored = task_service._tasks.get(task["id"])
    row, *rest = _planned(stored if stored is not None else task) or [{}]
    if stored is not None:
        _plan(stored, rest)   # taken: a second pass does not start it again
    own = row.get("retry_own") or {}
    return {**task, **own, "resume_note": (own.get("resume_note") or "") + (row.get("retry_note") or ""),
            "taint": own.get("taint") or task.get("taint") or "an earlier run's steps",
            "retry_try": row.get("retry_count") or 0, "retry_row": row}


def retry_later(run: dict, wait: float = 60) -> None:
    """A retry (`retry_run`) that could not start: back on the task."""
    from services.task_service import task_service
    stored = task_service._tasks.get(run["id"])
    if stored is not None and run.get("retry_row"):
        _plan(stored, [*_planned(stored), {**run["retry_row"], "retry_at": time.time() + wait}])


def catches_up(task: dict) -> bool:
    """A time it missed while Kairos was off is run once, late, instead of skipped."""
    return enabled() and plain(task)


def catch_up(task: dict, due: Optional[str] = None) -> Optional[dict]:
    """An occurrence missed while Kairos was off: one catch-up run now (the missed receipt is already written). `due`: the
    time it missed, read before the schedule moved on."""
    if not catches_up(task):
        return None
    due = due or ""
    try:
        when = datetime.fromisoformat(due).strftime("%Y-%m-%d %H:%M %Z").strip() if due else "earlier"
    except ValueError:
        when = "earlier"
    note = (f"\n\n---\nThis run was due at {when} and was missed because Kairos was not running then. It is run once "
            "now to catch up. Say in your reply that it ran late.")
    return {**task, "resume_note": (task.get("resume_note") or "") + note}


_queued: set[str] = set()


def queue_after_current(task: dict) -> bool:
    """An occurrence that came due while this task was still running: one run queued behind it."""
    if not enabled() or not plain(task) or task["id"] in _queued:
        return False
    _queued.add(task["id"])
    note = "\n\n---\nThis run was due while the previous run of this task was still going, so it runs right after it."
    from core import task_scheduler

    async def later():
        try:
            return await task_scheduler.start_run({**task, "resume_note": note}, "queued", wait=True)
        finally:
            _queued.discard(task["id"])
    try:
        import asyncio
        asyncio.get_running_loop().create_task(later())
    except RuntimeError:
        _queued.discard(task["id"])
        return False
    return True
