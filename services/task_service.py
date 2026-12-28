"""Tasks: scheduled/automated jobs — distinct from Notes' todos (see Kairos
Plan's Phase 3 scoping: "not to be confused with Notes' todos"). Formalizes
what bridge_sync.py's poll cycle + proactive nudges already do today into a
real scheduler.

Three schedule kinds:
- "once": fires a single time at run_at (ISO datetime string), then disables itself.
- "interval": fires every interval_seconds, anchored to its scheduled time.
- "daily": fires at run_time ("HH:MM"), in time_zone or the machine's zone,
  on weekdays (Monday = 0 through Sunday = 6), or every day when omitted.

"daily" exists because "interval" cannot express it (David's ask 2026-09-04,
"once everyday at 6:00 am"). A 24h interval measures elapsed time; daily
keeps a wall-clock time even when daylight saving changes its UTC offset.

Chained tasks, webhook triggers, and per-task personas (all real Odysseus
features) are deliberately out of this pass — this is the execution-loop
foundation those build on top of.

Cards (the work board, Hermes track 2026-09-23, after Hermes's kanban): a
fourth kind, "card", with no schedule. A card is a one-off piece of work that
moves Backlog -> Ready -> Running -> Review -> Done (or Blocked). The task
loop's dispatcher (core/task_scheduler.py) claims one Ready card at a time on
a lease, runs it, and puts the result in Review for a person to approve or
send back with a note. A card can wait on other cards (depends_on): it is not
claimed until they are all Done, and their results are handed to it - which
is how chained work happens. Any task or card can name the model it runs on
(endpoint_id); without one it runs on Claude, as tasks always have.

Agents (services/agent_service.py, 2026-10-04): a task or card with
`agent_id` is that agent's work - a card is a job it was given, a scheduled
task is one of its standing goals. It runs on the agent's model with the
agent's identity and memory; this module only stores and schedules it.

Durable work (roadmap phase 4, 2026-10-06; spec: the vault note "Durable
Work - Phase 4 (Build Spec)"):
- A scheduled run claims its occurrence before it starts: the next time is
  moved on and the start is stamped in the same write. A run cut off by a
  crash is recorded as lost at the next start and never run again by itself;
  before this the same occurrence ran again on every start.
- Only the schedule moves the schedule. A Run now, a trigger's run or an
  answered question leaves the next time alone.
- A scheduled run that starts more than LATE_SECONDS after its time says so
  (Kairos was off, or busy).
- A run can be stopped; it is recorded as stopped, and a stopped card goes
  to Blocked rather than being retried.
- A run's channel message is a row in the outbox (core/outbox.py); the run
  record keeps its id, and the history reads its state from there.

Routines (Bots redesign phase 3, 2026-10-29; spec: Kairos Projects/Agents
Redesign/phase-3-design.md section 4): a bot-owned scheduled task may carry a
`routine` object (services/bot_routines.py owns it): the full schedule (once,
daily, interval with a window, cron, limit reset), overlap, timeout, checks and
status. Such a task keeps its legacy columns so the Tasks tab still reads it;
its next time comes from core/bot_schedules.py, the one schedule
implementation. Run records gain `automation_status` (queued, running,
waiting, completed, failed, cancelled, missed) beside the legacy `outcome`.
"""
import logging
import time
import uuid
from collections import Counter, deque
from datetime import datetime, timedelta, timezone
from typing import Optional
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from core import bot_schedules, full_autonomy, store_writer
from core.atomic_io import read_store, write_json_atomic
from core.constants import DATA_DIR
import os

# Overrides a test can point at its own files; otherwise each account has its own tasks, cards and
# routines (Multi-Account group 5): tasks.json and task_runs.json in the account folder.
TASKS_FILE = None
TASK_RUNS_FILE = None


def tasks_file() -> str:
    from core import accounts
    return TASKS_FILE or accounts.path("tasks.json")


def runs_file(tasks_path: str = None) -> str:
    return TASK_RUNS_FILE or os.path.join(os.path.dirname(tasks_path or tasks_file()), "task_runs.json")


def _hook(event: str, data: dict) -> None:
    """The person's lifecycle hooks (services/hook_service.py); notify-only."""
    from services.hook_service import hook_service
    hook_service.emit(event, data)

# Kept per task, so a task that runs every few minutes cannot push another
# task's or card's history out (one shared cap of 200 did, 2026-10-02).
MAX_RUNS_PER_TASK = 50

CARD_STATUSES = ("backlog", "ready", "running", "review", "done", "blocked")
# One run plus two retries, then Blocked.
CARD_MAX_ATTEMPTS = 3
# How long a claim holds. A run still going past it is taken as dead (the app
# closed mid-run, say) and the card goes back to Ready, or Blocked when out of
# attempts, so it can never sit in Running forever.
CARD_LEASE_SECONDS = 30 * 60
# A scheduled run starting this long after its time is marked late.
LATE_SECONDS = 5 * 60
# Twelve hours tolerates overnight downtime and the existing late catch-up
# behaviour, but yesterday's checks should be receipts, not stale model work
# (Agents 2.0 phase 2-i, 2026-10-13).
MISSED_GRACE_SECONDS = 12 * 60 * 60
STOPPED_NOTE = "Stopped by you."
CARD_RESULT_INSTRUCTION = (
    "[This is a card on Kairos's work board. Your reply is the result the user will review, so reply with the "
    "finished work itself, not a note about where you put it. Use tools only when the work itself needs them.]"
)




class CardMoved(ValueError):
    """The card is no longer where the caller saw it (set_card_status's expect)."""

    def __init__(self, now: str):
        super().__init__(f"this card has already moved to {now}")
        self.now = now

def _fencing() -> bool:
    from core import host_features
    return host_features.enabled("card_lease_fencing")

class TaskService:
    def __init__(self, file: str = None) -> None:
        self._file = file or tasks_file()
        self._runs_file = runs_file(self._file)
        # A save of an earlier instance may still be waiting (core/store_writer.py): land it before reading.
        store_writer.flush(self._file)
        store_writer.flush(self._runs_file)
        self._tasks: dict = read_store(self._file, {})
        self._runs: list = read_store(self._runs_file, [])
        # Builds through 1.15 wrote run records without an id; everything
        # since looks records up by it, so one left over stopped startup
        # (2.1.0, 2026-10-15). Give each one an id once, on load.
        legacy = [r for r in self._runs if "id" not in r]
        for run in legacy:
            run["id"] = uuid.uuid4().hex[:12]
        if legacy:
            write_json_atomic(self._runs_file, self._runs)

    def _save_tasks(self) -> None:
        # Coalesced and written off the event loop (core/store_writer.py): a routine run saves about ten times,
        # and 100 routines due in one minute froze the app while each save rewrote the file (2026-11-10).
        store_writer.save(self._file, lambda: self._tasks)

    def _save_runs(self) -> None:
        # Kept to MAX_RUNS_PER_TASK when the store is written, not on every save: with a month of history the
        # trim walked 3,200 records about ten times a run (2026-11-10).
        store_writer.save(self._runs_file, self._trimmed_runs)

    def _trimmed_runs(self) -> list:
        counts: dict = {}
        kept = []
        # A missed receipt can arrive while a run is live. Keep that run's
        # record until its terminal update (Agents 2.0 phase 2-ii, 2026-10-13).
        active = {r["id"] for r in self._runs if r.get("outcome") in ("queued", "running")}
        active_counts = Counter(r["task_id"] for r in self._runs if r["id"] in active)
        for run in reversed(self._runs):
            seen = counts.get(run["task_id"], 0)
            if run["id"] in active or seen < MAX_RUNS_PER_TASK - active_counts[run["task_id"]]:
                kept.append(run)
                if run["id"] not in active:
                    counts[run["task_id"]] = seen + 1
        self._runs = kept[::-1]
        return self._runs

    async def landed(self) -> None:
        """Until this store's tasks and run records are on disk (core/store_writer.py)."""
        await store_writer.landed(self._file, self._runs_file)

    def list_tasks(self) -> list[dict]:
        return sorted(self._tasks.values(), key=lambda t: t["created_at"], reverse=True)

    def get_task(self, task_id: str) -> Optional[dict]:
        return self._tasks.get(task_id)

    @staticmethod
    def visible_to(task: dict, user: Optional[str], is_admin: bool = False) -> bool:
        # Existing tasks are shared. Honor ownership on scoped/imported tasks.
        owner = task.get("owner_user") or task.get("owner") or task.get("user_id") or task.get("created_by")
        return bool(is_admin or (not task.get("admin_only") and (not owner or owner == user)))

    def create_task(
        self,
        name: str,
        prompt: str,
        schedule_kind: str,
        run_at: Optional[str] = None,
        interval_seconds: Optional[int] = None,
        builtin_action: Optional[str] = None,
        deliver_to_channel: Optional[str] = None,
        run_time: Optional[str] = None,
        depends_on: Optional[list[str]] = None,
        status: Optional[str] = None,
        endpoint_id: Optional[str] = None,
        agent_id: Optional[str] = None,
        report_when: Optional[str] = None,
        trigger: Optional[dict] = None,
        reply_to: Optional[str] = None,
        context: str = "",
        requester: Optional[dict] = None,
        enabled: bool = True,
        time_zone: Optional[str] = None,
        weekdays: Optional[list[int]] = None,
        origin_session_id: Optional[str] = None,
        owner_user: Optional[str] = None,
        routine: Optional[dict] = None,
        as_person: bool = False,
    ) -> dict:
        if routine is not None:
            # A routine's schedule is already validated and normalized by
            # services/bot_routines.py; its kinds include cron and limit_reset.
            if schedule_kind not in ("once", "interval", "daily", "cron", "limit_reset"):
                raise ValueError("a routine's schedule_kind is once, daily, interval, cron or limit_reset")
        elif schedule_kind not in ("once", "interval", "daily", "card"):
            raise ValueError("schedule_kind must be 'once', 'interval', 'daily' or 'card'")
        if schedule_kind != "card" and (depends_on or status):
            raise ValueError("depends_on and status are for cards (schedule_kind 'card')")
        if schedule_kind == "card":
            if status not in (None, "backlog", "ready"):
                raise ValueError("a new card starts in 'backlog' or 'ready'")
            self._check_dependencies(None, depends_on or [])
        if schedule_kind == "once" and not run_at:
            raise ValueError("run_at is required for a one-shot task")
        if schedule_kind == "once" and _stamp_seconds(run_at) is None:
            raise ValueError("run_at must be a date and time such as 2026-11-02T09:00")
        if schedule_kind == "interval" and (not isinstance(interval_seconds, int) or interval_seconds <= 0):
            raise ValueError("interval_seconds must be a positive integer for a recurring task")
        if routine is not None and not agent_id:
            raise ValueError("a routine belongs to a bot")
        _schedule_zone(time_zone)
        weekdays = _schedule_weekdays(weekdays)
        if weekdays is not None and schedule_kind != "daily" and routine is None:
            raise ValueError("weekdays is for daily schedules")
        if time_zone is not None and schedule_kind == "card":
            raise ValueError("time_zone is for scheduled tasks")
        if schedule_kind == "daily":
            if not run_time:
                raise ValueError("run_time (HH:MM) is required for a daily task")
            _parse_hhmm(run_time)  # raises ValueError on anything malformed
        if agent_id:
            from services.agent_service import agent_service
            if agent_service.get(agent_id) is None:
                raise ValueError(f"agent_id must name an existing agent; {agent_id!r} is not one")
        if report_when not in (None, "always", "notable"):
            raise ValueError("report_when is 'always' or 'notable'")

        task_id = uuid.uuid4().hex[:12]
        now = time.time()
        if schedule_kind == "card":
            next_run_at = None  # cards are dispatched, not scheduled
        elif routine is not None:
            next_run_at = routine.get("next_run_at")
        elif schedule_kind == "once":
            next_run_at = run_at
        elif schedule_kind == "daily":
            next_run_at = _next_daily(run_time, time_zone, weekdays)
        else:
            next_run_at = _iso_in(interval_seconds)
        task = {
            "id": task_id,
            "name": name,
            "prompt": prompt,
            "schedule_kind": schedule_kind,
            "run_at": run_at,
            "interval_seconds": interval_seconds,
            # "HH:MM" in time_zone (or machine-local), for daily schedules.
            "run_time": run_time,
            "enabled": enabled,
            "next_run_at": next_run_at,
            "last_run_at": None,
            "created_at": now,
            # Set when this task is a premade "built-in" (David's ask
            # 2026-08-31, see core/builtin_tasks.py) — the scheduler runs
            # the registered action/prompt-builder instead of the static
            # `prompt` field above, which is just a human-readable label here.
            "builtin_action": builtin_action,
            # Settings > Connections > Channels and connectors delivery target (David's ask 2026-08-31) —
            # None means "Tasks tab only," matching existing behavior exactly.
            "deliver_to_channel": deliver_to_channel,
            # The model endpoint this runs on (core/model_endpoints.py); None
            # keeps the original behaviour, Claude through the CLI.
            "endpoint_id": endpoint_id,
            # The agent this is work for (services/agent_service.py); None for
            # ordinary tasks. A goal reports only when notable unless 'always'.
            "agent_id": agent_id,
            "report_when": report_when or ("notable" if agent_id and schedule_kind != "card" else None),
            # The webhook trigger that made this card ({id, name};
            # services/trigger_service.py), so the board can say where it came from.
            "trigger": trigger,
            "reply_to": reply_to,
            "context": context,
        }
        # 2026-10-14: an assignment is still a board card. Older reply_to
        # cards omit requester and are interpreted by agent_handoff on read.
        if requester is not None:
            task["requester"] = requester
        # Omitted fields stay omitted: old files need no migration or write
        # on load, and a machine-local schedule still follows the machine
        # (Agents 2.0 phase 2-i, 2026-10-13).
        if time_zone is not None:
            task["time_zone"] = time_zone
        if weekdays is not None:
            task["weekdays"] = weekdays
        if schedule_kind == "card":
            task.update({"status": status or "backlog", "depends_on": list(depends_on or []), "attempts": 0,
                         "claimed_until": None, "comments": []})
        if origin_session_id is not None:
            task["origin_session_id"] = origin_session_id
        if owner_user is not None:
            task["owner_user"] = owner_user
        # Who wrote the work: "person" only from a path the person used themselves (the tasks API, the bot's
        # Goals and Cards tabs, the routine form). Anything else, and every record made before this field, is not
        # the person's own words (services/bot_turn_context.py background_done reads it).
        if as_person:
            task["authored_by"] = "person"
        full_autonomy.carry_taint(task, as_person)
        if routine is not None:
            task["routine"] = {k: v for k, v in routine.items() if k != "next_run_at"}
        self._tasks[task_id] = task
        self._save_tasks()
        return task

    def bind_owner(self, task_id: str, user: str) -> None:
        """An explicit UI edit adopts an old ownerless routine while idle."""
        task = self._tasks.get(task_id)
        if task is None:
            raise KeyError(task_id)
        if any(task.get(k) for k in ("owner_user", "owner", "user_id", "created_by")):
            return
        if task.get("run_started_at") or task.get("status") == "running":
            raise ValueError("Stop this routine before saving its owner")
        if task.get("origin_session_id"):
            from core.session_manager import session_manager
            user = (session_manager.get_session(task["origin_session_id"]) or {}).get("owner_user") or user
        task["owner_user"] = user
        self._save_tasks()

    def update_task(self, task_id: str, *, as_person: bool = False, **fields) -> dict:
        """Change a task's editable fields. A change to the prompt is written by whoever called, so it drops the
        task's "authored_by" to "bot" unless the caller is a person's own route and passes as_person=True
        (routes/task_routes.py). That flag is a keyword of its own, never read from **fields, so no tool argument
        can set it; "authored_by" in fields is not an editable field and is ignored."""
        task = self._tasks.get(task_id)
        if task is None:
            raise KeyError(f"no such task: {task_id}")
        old_prompt = task.get("prompt")
        if "depends_on" in fields:
            if task["schedule_kind"] != "card":
                raise ValueError("depends_on is for cards")
            self._check_dependencies(task_id, fields["depends_on"] or [])
        if fields.get("report_when") not in (None, "always", "notable"):
            raise ValueError("report_when is 'always' or 'notable'")
        if task.get("routine") and ("time_zone" in fields or "weekdays" in fields):
            raise ValueError("this routine's schedule is edited through the routine editor")
        schedule_changed = "time_zone" in fields or "weekdays" in fields
        candidate = {**task, **fields}
        if schedule_changed:
            _schedule_zone(candidate.get("time_zone"))
            candidate["weekdays"] = _schedule_weekdays(candidate.get("weekdays"))
            if task["schedule_kind"] == "card" or (candidate["weekdays"] is not None and task["schedule_kind"] != "daily"):
                raise ValueError("timezone and weekday changes require a schedule; weekdays requires daily")
        if fields.get("enabled") is True and not task.get("enabled"):
            kind = task["schedule_kind"]
            if kind == "once":
                stamp = _stamp_seconds(task.get("next_run_at"))
                if stamp is None or stamp <= time.time():
                    raise ValueError("This one-time schedule has ended. Use Run now or schedule a new task.")
            elif task.get("routine") or kind in ("daily", "interval"):
                task["next_run_at"] = self.time_after_now(candidate)
        if "allowed_connectors" in fields:
            # Which Claude connectors an unattended run may load (core/brain.py). Only the person's own edit sets it:
            # a tool or a model can never widen what its own runs reach (field report item 41, 2026-12-02).
            if not as_person:
                raise ValueError("only the task's owner chooses its connectors")
            if task.get("agent_id") or task["schedule_kind"] == "card":
                raise ValueError("connectors are chosen per bot in its Access, not per task")
            names = fields["allowed_connectors"] or []
            if not isinstance(names, list) or len(names) > 20 or not all(
                    isinstance(n, str) and 0 < len(n.strip()) <= 80 for n in names):
                raise ValueError("allowed_connectors is a list of up to 20 connector names")
            cleaned = list(dict.fromkeys(n.strip() for n in names))
            if cleaned:
                task["allowed_connectors"] = cleaned
            else:
                task.pop("allowed_connectors", None)
        if "needs" in fields:
            # The tools or connectors this task declares it needs (task_declared_tools, services/task_needs.py): the
            # owner's own edit only, so a model cannot hide a missing one by clearing the list.
            if not as_person:
                raise ValueError("only the task's owner says what it needs")
            if task["schedule_kind"] == "card":
                raise ValueError("a card does not declare needs")
            from services import task_needs
            cleaned = task_needs.clean(fields["needs"] or [])
            if cleaned:
                task["needs"] = cleaned
            else:
                task.pop("needs", None)
        if "connectors_run_unattended" in fields:
            # "Allowed connectors run unattended" (task_connectors_unattended, core/permissions.py decide): the owner's own
            # edit only, on a plain task; a tool or a model can never switch it on for its own runs.
            if not as_person:
                raise ValueError("only the task's owner chooses whether its connectors run unattended")
            if task.get("agent_id") or task["schedule_kind"] == "card":
                raise ValueError("connectors are chosen per bot in its Access, not per task")
            if fields["connectors_run_unattended"]:
                task["connectors_run_unattended"] = True
            else:
                task.pop("connectors_run_unattended", None)
        for key in ("name", "prompt", "enabled", "deliver_to_channel", "endpoint_id", "depends_on", "report_when"):
            if key in fields:
                task[key] = list(fields[key] or []) if key == "depends_on" else fields[key]
        if fields.get("enabled") is False:
            task.pop("access_paused", None)   # off by choice now: the access sweep never turns it back on
        if "prompt" in fields and fields["prompt"] != old_prompt:
            # The person's own words stay theirs; those of a bot do not become theirs by a small change (core/own_words.py).
            from core import job_origin
            theirs = as_person and not full_autonomy.bots_words(task, fields["prompt"], old_prompt)
            if not as_person:
                task.pop("bots_text", None)
            task["authored_by"] = "person" if theirs else "bot"
            if not as_person and not job_origin.hands_on():     # other words than the person's: no longer the job they started
                task.pop("by_hand_on", None)
                if (task.get("requester") or {}).get("by_hand"):
                    task["requester"] = {**task["requester"], "by_hand": False}
            if theirs or not as_person:
                full_autonomy.carry_taint(task, theirs)
        if schedule_changed:
            for key in ("time_zone", "weekdays"):
                if key in fields:
                    if candidate.get(key) is None:
                        task.pop(key, None)
                    else:
                        task[key] = candidate[key]
            if task["schedule_kind"] == "daily":
                task["next_run_at"] = _next_daily(task["run_time"], task.get("time_zone"), task.get("weekdays"))
        if task.get("routine") and any(k in fields for k in ("name", "prompt", "enabled", "report_when")):
            # A configuration change: a stale editor or a stale Undo must see it.
            task["routine"]["revision"] = int(task["routine"].get("revision") or 0) + 1
            if fields.get("enabled") is False:
                from services import bot_routines
                bot_routines.drop_waiting(task)
        if fields.get("enabled") is False:   # the person's no: what waited to run again is dropped with it
            from services import task_recovery
            task_recovery.drop_waiting(task)
        self._save_tasks()
        return task

    @staticmethod
    def may_go_on(task: dict) -> bool:
        """Whether work this task began may go on by itself (a retry, a run held until a reset, a step the person approved):
        it is on, or it is a one-time task that went off only because its time was used. One used by an older Kairos has no
        `once_used`; there the time that is gone says it."""
        used = task.get("once_used", task.get("schedule_kind") == "once" and not task.get("next_run_at"))
        return bool(task.get("enabled", True) or used)

    @classmethod
    def time_after_now(cls, task: dict) -> Optional[str]:
        """The next time of a task that repeats, as one that is turned on gets it: what it missed while it was off is not made up for."""
        if task.get("routine"):
            return cls.routine_next(task)
        if task["schedule_kind"] == "daily":
            return _next_daily(task["run_time"], task.get("time_zone"), task.get("weekdays"))
        return _iso_in(task["interval_seconds"])

    @staticmethod
    def routine_next(task: dict, after: Optional[float] = None) -> Optional[str]:
        """The next time of a routine task, as a UTC ISO string, or None."""
        schedule = task["routine"]["schedule"]
        reset_at = _limit_reset_at(schedule) if schedule["kind"] == "limit_reset" else None
        found = bot_schedules.next_after(schedule, time.time() if after is None else after, reset_at)
        return found.isoformat() if found else None

    def update_active_run(self, task_id: str, **fields) -> Optional[dict]:
        """Fields on a task's live run record (the routine runner's thread,
        waiting state, attention). The status word follows the outcome."""
        task = self._tasks.get(task_id)
        run = next((r for r in self._runs if r["id"] == (task or {}).get("active_run_id")), None)
        if run is None:
            return None
        run.update(fields)
        run["automation_status"] = automation_status(run)
        self._save_runs()
        return run

    def drop_active_run(self, task_id: str) -> None:
        """The run just claimed never started: its bot waits for a model (services/bot_model_holds.py). Its empty
        record goes; the one run made afterwards leaves its own."""
        task = self._tasks.get(task_id)
        if task is None:
            return
        active_id = task.pop("active_run_id", None)
        self._runs = [r for r in self._runs if r["id"] != active_id]
        for key in ("run_started_at", "run_for", "run_source", "run_id", "run_extra", "stop_asked"):
            task.pop(key, None)
        self._save_runs()
        self._save_tasks()

    # -- cards ----------------------------------------------------------------

    def hold_card(self, card_id: str, epoch: Optional[int] = None) -> Optional[dict]:
        """A claimed card that could not start on any model its bot may use: Ready again, the attempt given back."""
        if self._stale(card_id, epoch, "wait"):
            return None
        card = self._tasks[card_id]
        card.update(status="ready", claimed_until=None, attempts=max(0, int(card.get("attempts") or 0) - 1))
        self.drop_active_run(card_id)
        self._sync_handoff(card)
        return card

    def _check_dependencies(self, card_id: Optional[str], depends_on: list[str]) -> None:
        for dep in depends_on:
            other = self._tasks.get(dep)
            if other is None or other["schedule_kind"] != "card":
                raise ValueError(f"depends_on must name existing cards; {dep!r} is not one")
            if dep == card_id:
                raise ValueError("a card cannot depend on itself")
        if card_id is None:
            return
        # Would this make a loop? Walk what the new dependencies wait on.
        seen, stack = set(), list(depends_on)
        while stack:
            current = stack.pop()
            if current == card_id:
                raise ValueError("that would make cards wait on each other in a loop")
            if current not in seen:
                seen.add(current)
                stack.extend(self._tasks.get(current, {}).get("depends_on") or [])

    def _comment(self, card: dict, kind: str, text: str, by: str) -> None:
        card["comments"].append({"at": time.time(), "kind": kind, "text": text, "by": by})

    def waiting_on(self, card: dict) -> list[str]:
        """Dependencies not yet Done."""
        return [d for d in card.get("depends_on") or [] if (self._tasks.get(d) or {}).get("status") != "done"]

    def set_card_status(self, card_id: str, status: str, note: Optional[str] = None, by: str = "user",
                        expect: Optional[str] = None) -> dict:
        """A person (or an agent) moving a card. Running is the dispatcher's
        alone, so a running card cannot be moved and nothing can be moved to
        it. Review -> Ready with a note is "request changes": the note goes
        to the next run. Blocked -> Ready is a retry and restores the attempts."""
        card = self._tasks.get(card_id)
        if card is None or card["schedule_kind"] != "card":
            raise KeyError(f"no such card: {card_id}")
        if status not in CARD_STATUSES or status == "running":
            raise ValueError(f"a card can be moved to backlog, ready, review, done or blocked, not {status!r}")
        if card["status"] == "running":
            raise ValueError("this card is running; wait for it to finish")
        if expect is not None and card["status"] != expect:
            # 2.4.0, Bots §3 "one winning approval": a decision made on a card as it was (another device, a
            # channel reply) loses to the one that already moved it.
            raise CardMoved(card["status"])
        if note:
            kind = "feedback" if card["status"] == "review" and status == "ready" else "note"
            self._comment(card, kind, note, by)
            if kind == "feedback":
                self.keep_correction(card, note)
        if status == "ready" and card["status"] == "blocked":
            card["attempts"] = 0
        if status != "blocked":
            card.pop("blocker", None)   # the person moved it on: they have dealt with what blocked it
        card["status"] = status
        card["status_changed_at"] = time.time()
        self._save_tasks()
        self._sync_handoff(card)
        return card

    def keep_correction(self, card: dict, note: str) -> None:
        """A correction is something the agent should carry from now on, not only on this card's re-run."""
        from services.agent_service import agent_service
        if not card.get("agent_id") or not agent_service.get(card["agent_id"]):
            return
        try:
            agent_service.remember(card["agent_id"], "Corrections", f"On \"{card['name']}\": {note}")
        except ValueError as exc:
            # Feedback still reaches this run, but the person must see why it will not carry forward (2026-10-13).
            self._comment(card, "note", f"Correction could not be saved to agent memory: {exc}. "
                          "Your feedback is kept on this card for its next run.", "jarvis")

    def claim_next_card(self, now: Optional[float] = None, card_id: Optional[str] = None,
                        eligible=None, source: Optional[str] = None) -> Optional[dict]:
        """The oldest Ready card whose dependencies are all Done, marked
        Running with a lease. One at a time keeps spend predictable.
        card_id claims that card only ("Run now"), from Backlog too.
        eligible(card) can hold a card back (an agent turned off or out of
        runs for today) without moving it."""
        now = time.time() if now is None else now
        card = self.next_card(card_id=card_id, eligible=eligible)
        if card is None:
            return None
        card["status"] = "running"
        card.pop("access_check", None)     # started by hand while it waited for a yes to its API key
        card["attempts"] += 1
        if card.pop("revision_pending", None):
            # Marks this one run's record as a revision: it takes no daily run slot (agent_service._runs_today).
            # A retry, Blocked -> Ready or a re-run after an answer is an ordinary run again.
            card["run_extra"] = {**(card.get("run_extra") or {}), "revision": card.get("revision") or 1}
        card["claimed_until"] = now + CARD_LEASE_SECONDS
        card["run_started_at"] = now
        if _fencing():
            card["lease_epoch"] = int(card.get("lease_epoch") or 0) + 1
        if card.get("assignment_id"):
            from services import bot_card_concurrency, bot_card_states
            bot_card_states.note_claim(card)   # host feature card_state_flow; nothing while off
            bot_card_concurrency.note_claim(card)   # card_write_serialize
        if source is not None:
            card["run_source"] = source
        from core import job_origin
        if job_origin.pressed(card, source):
            # The person started it, on this connection: a later try on another one is not theirs (services/key_consent.py).
            from core import task_scheduler
            card["by_hand_on"] = task_scheduler.task_endpoint_id(card)
        self._start_run_record(card, "queued")
        self._save_tasks()
        self._sync_handoff(card)
        return card

    def next_card(self, card_id: Optional[str] = None, eligible=None) -> Optional[dict]:
        """Find work without claiming it: admission must hold a slot before
        a card spends an attempt (Agents 2.0, 2026-10-13)."""
        ready = self.ready_cards(card_id=card_id, eligible=eligible)
        return ready[0] if ready else None

    def ready_cards(self, card_id: Optional[str] = None, eligible=None) -> list[dict]:
        """Every card that could start now, oldest first."""
        allowed = ("ready", "backlog") if card_id else ("ready",)
        ready = [c for c in self._tasks.values()
                 if c["schedule_kind"] == "card" and c["status"] in allowed and not self.waiting_on(c)
                 and (card_id is None or c["id"] == card_id) and (eligible is None or eligible(c))]
        return sorted(ready, key=lambda c: c["created_at"])

    def holds_lease(self, card_id: str, epoch: Optional[int]) -> bool:
        """Whether a run that claimed this card at `epoch` still owns it (2.4.0, host feature card_lease_fencing).
        Off, or for a caller that did not say which claim it ran under, every caller owns it, as before."""
        if epoch is None or not _fencing():
            return True
        card = self._tasks.get(card_id)
        return bool(card) and card.get("status") == "running" and card.get("lease_epoch") == epoch

    def _stale(self, card_id: str, epoch: Optional[int], what: str) -> bool:
        if self.holds_lease(card_id, epoch):
            return False
        card = self._tasks.get(card_id) or {}
        logger.warning("card %s: a %s from lease %s was dropped (card is %s at lease %s)", card_id, what, epoch,
                       card.get("status"), card.get("lease_epoch"))
        return True

    def finish_card(self, card_id: str, output: str, epoch: Optional[int] = None,
                    outside: Optional[str] = None) -> Optional[dict]:
        """None when `epoch` is an older claim than the card's (fencing on): the later claim owns the card.
        `outside`: the outside content the run read, "" for none, None when it cannot be told (outside_in_prompt)."""
        if self._stale(card_id, epoch, "finish"):
            return None
        card = self._tasks[card_id]
        if card.get("assignment_id"):
            from services import bot_card_states
            if bot_card_states.stale_completion(card):
                logger.warning("card %s: a finish from generation %s was dropped (card is at %s)", card_id,
                               card.get("claim_generation"), card.get("generation"))
                return None
            from services import bot_card_concurrency
            conflict = bot_card_concurrency.finish_conflict(card)   # card_write_serialize; None while off
            if conflict:
                self._comment(card, "error", conflict, "jarvis")
                card["status"] = "ready"
                card["claimed_until"] = None
                self._check_before_retry(card)
                self._append_run(card, output, conflict, "failed")
                self._save_tasks()
                self._sync_handoff(card)
                return None
        self._comment(card, "result", output, "jarvis")
        card["comments"][-1]["outside"] = outside
        card["status"] = "review"
        card["claimed_until"] = None
        card.pop("restart_note", None)
        card.pop("blocker", None)
        self._append_run(card, output, None, "succeeded")
        self._save_tasks()
        self._sync_handoff(card)
        _hook("card.review", {"source": "agent" if card.get("agent_id") else "task", "card": card["name"],
                              "card_id": card_id, "agent_id": card.get("agent_id"), "output": output,
                              "trigger": (card.get("trigger") or {}).get("name")})
        return card

    def fail_card(self, card_id: str, error: str, lost: bool = False, epoch: Optional[int] = None) -> Optional[dict]:
        if self._stale(card_id, epoch, "failure"):
            return None
        card = self._tasks[card_id]
        self._comment(card, "error", error, "jarvis")
        card["status"] = "blocked" if card["attempts"] >= CARD_MAX_ATTEMPTS else "ready"
        card["claimed_until"] = None
        self._check_before_retry(card)
        self._append_run(card, "", error, "lost" if lost else "failed")
        self._save_tasks()
        self._sync_handoff(card)
        return card

    def _check_before_retry(self, card: dict) -> None:
        """2.4.0 Bots §2 (host feature card_heartbeat_reconcile): a run that failed, whose finish was refused, whose lease
        ran out or that Kairos closed on is checked against what it actually did before it is retried. A step that may have acted
        outside Kairos (services/task_recovery.py beyond_reading: a send, a post, an invitation, a command that does more than look) is never
        repeated by a retry: the card is blocked for the person, who is named as the one to act. Files it changed are named in the retry's prompt, so the next run checks
        them instead of redoing the work blind. Without evidence (no run recorded), the retry is as before."""
        from core import host_features
        if not host_features.enabled("card_heartbeat_reconcile"):
            return
        from services import task_recovery
        run_id = card.get("run_id")     # saved a moment after the run began: one ended in that moment is known by its start
        if not run_id and not (task_recovery.guards_reruns() and card.get("run_started_at")):
            return
        try:
            from core import bot_assignments
            outward = task_recovery.cut_off(card["id"], card.get("run_started_at") or 0)
            if not outward and run_id and task_recovery.guards_reruns():
                outward = task_recovery.beyond_reading(None, 0, run_id=run_id)
            proof = {} if outward else bot_assignments.evidence(run_id)
        except Exception:
            logger.exception("card %s: could not read its last run's steps", card.get("id"))
            return
        files = proof.get("files_changed") or []
        if outward:
            card["status"] = "blocked"
            card["blocker"] = {"kind": "outward_effects", "party": "person", "at": time.time(),
                               "reason": f"The run stopped after steps that may have acted outside Kairos "
                                         f"({', '.join(outward[:5])}). A retry could repeat them, so you decide.",
                               "actions": outward[:20]}
            self._comment(card, "note", card["blocker"]["reason"], "jarvis")
        elif files:
            from core.untrusted import wrap_untrusted
            card["restart_note"] = ("Restart note: the previous run was cut off after changing these files. Check "
                                    "them before redoing any work:\n" + wrap_untrusted(
                                        "the previous run's recorded steps", "\n".join(str(f)[:300] for f in files[:30])))

    @staticmethod
    def _sync_handoff(card: dict) -> None:
        if card.get("reply_to") or card.get("requester"):
            from services.agent_handoff import sync_card
            sync_card(card)

    def reclaim_stale_cards(self, now: Optional[float] = None, running=()) -> list[dict]:
        """Running cards whose lease ran out: the run is taken as lost.
        `running` names the cards this process is still running, which are
        never lost however long they take: the task loop now keeps polling
        while a card runs (2026-10-06), and would otherwise start a long
        card a second time beside itself."""
        now = time.time() if now is None else now
        stale = [c for c in self._tasks.values() if c["schedule_kind"] == "card" and c["status"] == "running"
                 and (c.get("claimed_until") or 0) < now and c["id"] not in running]
        return [self.fail_card(c["id"], "The run did not finish (Kairos may have closed while it ran).", lost=True)
                for c in stale]

    def card_has_dependency_result(self, card: dict) -> bool:
        """Whether card_prompt puts another card's result into this card's prompt."""
        return any(self._latest(self._tasks.get(dep) or {}, "result") for dep in card.get("depends_on") or [])

    def card_prompt(self, card: dict) -> str:
        """What the model is asked: the card itself, the results of the
        cards it waited on, and, on a re-run, its last result with the
        feedback on it."""
        parts = [card["prompt"]]
        if card.get("restart_note"):
            parts.insert(0, card["restart_note"])
        if card.get("done_when") and (card.get("requester") or {}).get("kind") == "bot":
            # The delegating bot's words: fenced like the brief, and never the person's instruction.
            from core.untrusted import wrap_untrusted
            parts.append("Before you report this done, check your result against \"Done when\" and say plainly which "
                         "parts are met and which are not.\nDone when:\n"
                         + wrap_untrusted("done criteria from the delegating bot", card["done_when"]))
        if card.get("context"):
            parts.append(card["context"])
        for dep in card.get("depends_on") or []:
            result = self._latest(self._tasks.get(dep) or {}, "result")
            if result:
                parts.append(f"[Result of the card this one depends on, \"{self._tasks[dep]['name']}\":]\n{result['text']}")
        previous, feedback = self._sent_back(card)
        if previous:
            # What a model wrote, perhaps from a page or an email: fenced. The feedback is the reviewer's, and is not.
            from core.untrusted import wrap_untrusted
            parts.append("[Your previous result:]\n" + wrap_untrusted("the previous result of this card", previous["text"])
                         + f"\n\n[Feedback on it, to address now:]\n{feedback['text']}")
        # Without this, a model with tools filed the work elsewhere (a note)
        # and returned "the note has been created" as the card's result
        # (seen live on qwen2.5-coder, 2026-09-23).
        parts.append(CARD_RESULT_INSTRUCTION)
        return "\n\n".join(parts)

    @staticmethod
    def _sent_back(card: dict) -> tuple:
        """(the result that was sent back, the feedback on it), or (None, None)."""
        # Comments are appended in order, even when the wall clock ties or moves backwards.
        comments = reversed(card.get("comments") or [])
        latest = next((c for c in comments if c["kind"] in ("feedback", "result")), None)
        previous = next((c for c in comments if c["kind"] == "result"), None) if latest and latest["kind"] == "feedback" else None
        return (previous, latest) if previous else (None, None)

    def outside_in_prompt(self, card: dict) -> str:
        """Why this card's run starts as one that read outside content: what an earlier run of it left in card_prompt.
        "" when nothing did, or when that run is known to have read none. Not known counts as read."""
        if card.get("restart_note"):
            return "an earlier run's steps"
        previous, _feedback = self._sent_back(card)
        if not previous:
            return ""
        read = previous.get("outside")
        return "this card's previous result" if read is None else read

    @staticmethod
    def _latest(card: dict, kind: str) -> Optional[dict]:
        return next((c for c in reversed(card.get("comments") or []) if c["kind"] == kind), None)

    def _append_run(self, task: dict, output: str, error: Optional[str], outcome: str,
                    delivered: Optional[bool] = None, delivery_id: Optional[str] = None,
                    missed_reason: Optional[str] = None, save: bool = True) -> None:
        """Finish the claimed record, or append a legacy/missed receipt."""
        now = time.time()
        active_id = task.pop("active_run_id", None)
        task.pop("stop_asked", None)
        active = next((r for r in self._runs if r["id"] == active_id), None) if active_id else None
        claimed_at = task.pop("run_started_at", None)
        # A record claimed but cut off before mark_running() has no execution
        # start of its own; the claim time is the best known one. Without this
        # a lost run reports no start at all (Agents 2.0 phase 2-ii, 2026-10-13).
        started = active.get("started_at") if active is not None else None
        if started is None:
            started = claimed_at
        due_at = task.pop("run_for", None)
        source = task.pop("run_source", None)
        run_id = task.pop("run_id", None)
        extra = task.pop("run_extra", None) or {}
        late = None
        if due_at and (started is not None or missed_reason):
            try:
                behind = (started if started is not None else now) - datetime.fromisoformat(due_at).timestamp()
                late = round(behind) if behind > LATE_SECONDS else None
            except ValueError:
                pass  # an unreadable stored time: lateness unknown, not guessed
        record = {
            "id": active_id or uuid.uuid4().hex[:12],
            "task_id": task["id"],
            "task_name": task["name"],
            "started_at": started,
            "ran_at": now,  # when it finished; the name predates started_at
            "duration_seconds": round(now - started, 1) if started is not None else None,
            "outcome": outcome,
            "output": output,
            "error": error,
            # None = no delivery channel configured for this task; True/False =
            # a channel was configured and the send did/didn't succeed (David's
            # ask 2026-09-02 — a failed Discord delivery was previously silent
            # everywhere but the server log).
            "delivered": delivered,
            # The run's message in the outbox (core/outbox.py); list_runs
            # reads its state from there. Records from before 2026-10-06
            # have only `delivered`.
            "delivery_id": delivery_id,
            # The model run that did it (core/runs.py), for its timeline.
            "run_id": run_id,
            # What started it (schedule, manual, trigger, answer), the time
            # it was scheduled for, and how many seconds late it began when
            # that was more than LATE_SECONDS.
            "source": source,
            "scheduled_for": due_at,
            "late_seconds": late,
            # The model as named when it ran, so the history still reads
            # right after the task moves to another model or it is removed.
            "endpoint_id": task.get("endpoint_id"),
            "model": _model_label(task.get("endpoint_id")),
            "attempt": task.get("attempts") if task["schedule_kind"] == "card" else None,
        }
        record = {**extra, **{k: v for k, v in (active or {}).items() if k in _ROUTINE_RUN_KEYS}, **record}
        record["automation_status"] = automation_status(record)
        if active is not None:
            active.update(record)
            # A long run may have accumulated missed receipts while it was
            # live. Its finish is newest, so move it to the tail before the
            # cap can evict it (Agents 2.0 phase 2-ii, 2026-10-13).
            self._runs.remove(active)
            self._runs.append(active)
        else:
            self._runs.append(record)
        if missed_reason:
            record["missed_reason"] = missed_reason
        else:       # a missed time is no run: what the one going on was told is not its
            from core import older_accounts
            kept = [run for run in self._runs if run["task_id"] == task["id"] and run is not record and run is not active]
            note = older_accounts.once(task["id"], kept[1 - MAX_RUNS_PER_TASK:])      # with this one, what the history holds
            if note:
                record["accounts_note"] = note
                if active is not None:
                    active["accounts_note"] = note
        task["last_run_at"] = now
        if save:
            self._save_runs()

    def _start_run_record(self, task: dict, outcome: str) -> None:
        # In-flight values live in outcome, so old equality checks for the
        # four terminal values cannot count this as success (2026-10-13).
        run_id = uuid.uuid4().hex[:12]
        task["active_run_id"] = run_id
        # Admission spends the daily slot even while queued; started_at stays
        # empty until execution actually begins (2026-10-13).
        self._runs.append({"id": run_id, "task_id": task["id"], "task_name": task["name"],
                           "started_at": task.get("run_started_at") if outcome == "running" else None,
                           "admitted_at": task["run_started_at"],
                           "ran_at": task["run_started_at"], "duration_seconds": None,
                           "outcome": outcome, "output": "", "error": None, "delivered": None,
                           "delivery_id": None, "run_id": task.get("run_id"),
                           "source": task.get("run_source"), "scheduled_for": task.get("run_for"),
                           "late_seconds": None, "endpoint_id": task.get("endpoint_id"),
                           "model": _model_label(task.get("endpoint_id")),
                           "attempt": task.get("attempts") if task["schedule_kind"] == "card" else None,
                           "automation_status": "queued" if outcome == "queued" else "running",
                           **(task.get("run_extra") or {})})
        self._save_runs()

    def mark_running(self, task_id: str) -> None:
        task = self._tasks.get(task_id)
        if task is None:
            return
        run = next((r for r in self._runs if r["id"] == task.get("active_run_id")), None)
        if run is not None and run["outcome"] == "queued":
            run.update(outcome="running", started_at=time.time(), automation_status="running")
            self._save_runs()

    def claim_occurrence(self, task_id: str) -> Optional[dict]:
        """A scheduled run begins: its next time moves on and the start is
        stamped, in one write, before any work happens. A crash from here on
        loses this occurrence rather than running it twice. None when the
        task is gone, no longer due, or recorded as missed beyond grace."""
        task = self._tasks.get(task_id)
        if task is None or not self.is_due(task_id):
            return None
        if self.skip_overdue_occurrence(task_id):
            return None
        task.update(run_started_at=time.time(), run_for=task["next_run_at"], run_source="schedule")
        skipped = self._advance(task)
        self._save_tasks()
        self._record_missed(task, skipped, "the app was not running or the scheduler was busy")
        self._start_run_record(task, "queued")
        self._save_tasks()
        return task

    def note_run(self, task_id: Optional[str], run_id: str) -> None:
        """The model run doing this task's current run (core/runs.py), kept
        on its run record so the history can open the run's timeline. Not
        saved by itself: the record that carries it saves the task."""
        task = self._tasks.get(task_id) if task_id else None
        if task is not None:
            task["run_id"] = run_id
            active = next((r for r in self._runs if r["id"] == task.get("active_run_id")), None)
            if active is not None:
                active["run_id"] = run_id
                self._save_runs()

    def note_made(self, task_id: str, kind: str, ident: str) -> None:
        """What a tool made in the task's current run, on that run's record (services/bot_run_made.py)."""
        task = self._tasks.get(task_id) or {}
        active = next((r for r in self._runs if r["id"] == task.get("active_run_id")), None)
        if active is not None and active.get("run_id") == task.get("run_id"):
            active.setdefault("made", []).append({"kind": kind, "id": ident})
            self._save_runs()

    def mark_started(self, task_id: str, source: str = "manual") -> None:
        """A run outside the schedule begins (Run now, a trigger, an answer).
        Persisted, so a run cut off by the app closing is still found and
        recorded on the next start; the schedule is left alone."""
        task = self._tasks.get(task_id)
        if task is not None:
            task.update(run_started_at=time.time(), run_for=None, run_source=source)
            self._start_run_record(task, "queued")
            self._save_tasks()

    def is_due(self, task_id: str) -> bool:
        task = self._tasks.get(task_id)
        if not (task and task["schedule_kind"] != "card" and task["enabled"] and task["next_run_at"]):
            return False
        due_at = _stamp_seconds(task["next_run_at"])
        if due_at is None:
            # A hand-edited or imported row: it must not stop the other tasks.
            if task_id not in _unreadable_logged:
                _unreadable_logged.add(task_id)
                logger.warning("task %s has an unreadable next_run_at %r; it will not run until fixed", task_id, task["next_run_at"])
            return False
        return due_at <= time.time()

    def recover_interrupted_runs(self) -> list[dict]:
        """At startup nothing is running yet, so a scheduled task still marked
        as started was cut off: record it as lost, once. It is not run again:
        its occurrence was claimed before it started. A stamp left by a build
        from before claims (no run_source) moves its schedule on here
        instead, or the same occurrence would run again. At startup there
        are no live card workers either, so their claims can be failed now;
        leases still cover abandoned cards during a live process."""
        stamped = [t for t in self._tasks.values() if t["schedule_kind"] != "card" and t.get("run_started_at")]
        lost = []
        for task in stamped:
            active = next((r for r in self._runs if r["id"] == task.get("active_run_id")), None)
            if active is not None and active.get("outcome") not in ("queued", "running"):
                # The run may have saved its finish before the task stamps
                # were cleared. Do not turn that result into a loss (2026-10-13).
                for key in ("run_started_at", "run_for", "run_source", "run_id", "active_run_id", "stop_asked"):
                    task.pop(key, None)
                continue
            if self._stopped_before(task):
                continue
            if "run_source" not in task and self.is_due(task["id"]):
                skipped = self._advance(task)
                self._record_missed(task, skipped, "the app was not running or the scheduler was busy")
            self._append_run(task, "", "The run did not finish (Kairos closed while it ran).", "lost")
            lost.append(task)
        restored_cards = False
        for card in [t for t in self._tasks.values() if t["schedule_kind"] == "card"
                     and t.get("status") == "running"]:
            active = next((r for r in self._runs if r["id"] == card.get("active_run_id")), None)
            if active is not None and active.get("outcome") not in ("queued", "running"):
                # Finish saved before the card: restore its board position
                # from that terminal record (2026-10-13).
                if active["outcome"] == "succeeded":
                    card["status"] = "review"
                    self._comment(card, "result", active.get("output") or "", "jarvis")
                elif active["outcome"] == "stopped" or card["attempts"] >= CARD_MAX_ATTEMPTS:
                    card["status"] = "blocked"
                else:
                    card["status"] = "ready"
                    self._check_before_retry(card)
                card["claimed_until"] = None
                for key in ("run_started_at", "run_for", "run_source", "run_id", "active_run_id", "stop_asked"):
                    card.pop(key, None)
                restored_cards = True
                continue
            if self._stopped_before(card):
                continue
            self.fail_card(card["id"], "The run did not finish (Kairos closed while it ran).", lost=True)
        # A write interrupted between the record and the task stamp is also
        # terminalized. Do not rewrite older, already terminal history.
        orphaned = False
        for run in self._runs:
            if run.get("outcome") in ("queued", "running"):
                run.update(outcome="lost", ran_at=time.time(),
                           error="The run did not finish (Kairos closed while it ran).")
                orphaned = True
        if orphaned:
            self._save_runs()
        if stamped or restored_cards:
            self._save_tasks()
        return lost

    def stop_asked(self, task_id: str, **why) -> None:
        """A stop was pressed: on disk now, not only once the run has ended. Windows ends the backend at once when Kairos
        closes, and the next start would take the run for one that was cut off, and may start it again."""
        task = self._tasks.get(task_id)
        if task is not None and task.get("active_run_id"):
            task["stop_asked"] = {"run": task["active_run_id"], **why}
            self._save_tasks()
            store_writer.soon(self._file)

    def stop_ended(self, task_id: str) -> None:
        """That run is over: its stop is no other run's."""
        if (self._tasks.get(task_id) or {}).pop("stop_asked", None) is not None:
            self._save_tasks()

    def _stopped_before(self, task: dict) -> bool:
        """At startup: whether the run that was cut off had been stopped before that. Then it is recorded as stopped."""
        asked = task.pop("stop_asked", None)
        if not asked or asked.get("run") != task.get("active_run_id"):
            return False
        self.record_stopped(task["id"])
        if task.get("routine"):
            from core import bot_routine_resume
            bot_routine_resume.stopped_before(task, asked)
        return True

    def record_stopped(self, task_id: str) -> Optional[dict]:
        """A run a person stopped. A card goes to Blocked, not back to Ready:
        stopping it means "not this", so it is never retried by itself."""
        task = self._tasks.get(task_id)
        if task is None:
            return None
        if task["schedule_kind"] == "card":
            if task.get("status") != "running":
                return task
            self._comment(task, "error", STOPPED_NOTE, "user")
            task["status"] = "blocked"
            task["claimed_until"] = None
        elif not task.get("run_started_at"):
            return task
        self._append_run(task, "", task.pop("stop_note", None) or STOPPED_NOTE, "stopped")
        self._save_tasks()
        if task["schedule_kind"] == "card":
            self._sync_handoff(task)
        return task

    def skip_overdue_occurrence(self, task_id: str, *, runs_late: bool = False) -> bool:
        """Reject stale work before admission, so missed checks spend no slot. `runs_late`: the caller runs it once now
        (services/task_recovery.py catch_up), so the owner is not told that it was skipped."""
        task = self._tasks.get(task_id)
        if not self.is_due(task_id):
            return False
        if time.time() - datetime.fromisoformat(task["next_run_at"]).timestamp() <= MISSED_GRACE_SECONDS:
            return False
        self.skip_occurrence(task_id, "the app was not running or could not start this check within twelve hours", tell=not runs_late)
        return True

    def skip_occurrence(self, task_id: str, reason: Optional[str] = None, *, tell: bool = True) -> None:
        """Leave a missed receipt and move on once, never build a backlog."""
        task = self._tasks.get(task_id)
        if task is None or not self.is_due(task_id):
            return
        if reason is None and task.get("agent_id"):
            from services.agent_service import agent_service
            allowed, refusal = agent_service.can_run(task["agent_id"])
            reason = refusal if not allowed else None
        reason = reason or "the scheduled check could not run"
        due_at = task["next_run_at"]
        skipped = self._advance(task)
        self._save_tasks()
        self._record_missed(task, [due_at, *skipped], reason)
        if not tell:
            return
        try:
            from services import watchdog
            watchdog.late_skip(task, due_at, reason)   # more than 12 hours late: the owner is told (late_skip_alert)
        except Exception:  # noqa: BLE001 - an alert never breaks the schedule
            logger.exception("could not raise the late-skip alert")

    def _record_missed(self, task: dict, occurrences: list[str], reason: str) -> None:
        # A manual run may still own the task's start stamps. A receipt did
        # no work: keep those stamps and last_run_at for the actual run,
        # while using the ordinary history and its existing lost outcome
        # (Agents 2.0 phase 2-i, 2026-10-13).
        if not occurrences:
            return
        # One receipt per gap, not per occurrence. An agent left off over a
        # weekend misses dozens of hourly slots, and a receipt each would
        # push every real run out of a history capped at MAX_RUNS_PER_TASK:
        # the checks that did not happen would erase the record of the ones
        # that did. Both references coalesce here for the same reason
        # (Agents 2.0 phase 2-i, 2026-10-13).
        missed = len(occurrences)
        note = (f"Missed scheduled run: {reason}." if missed == 1 else
                f"Missed {missed} scheduled runs from {occurrences[0][:16].replace('T', ' ')} "
                f"to {occurrences[-1][:16].replace('T', ' ')}: {reason}.")
        receipt = {**task, "run_started_at": None, "run_for": occurrences[-1],
                   "run_source": "schedule", "run_id": None, "active_run_id": None}
        self._append_run(receipt, "", note, "lost", missed_reason=reason, save=False)
        # The occurrences themselves stay on the one receipt, bounded, so
        # nothing is lost by folding them together: which slots were skipped
        # still answers "did it respect my weekday rule while I was away?".
        self._runs[-1]["missed_occurrences"] = missed
        self._runs[-1]["missed_at"] = occurrences[-MAX_RUNS_PER_TASK:]
        self._save_runs()

    @staticmethod
    def _advance(task: dict) -> list[str]:
        """The schedule's next time: a one-shot is done, a daily one is
        next eligible day's, an interval stays on its original cadence."""
        skipped = []
        now = time.time()
        if task.get("routine"):
            return _advance_routine(task, now)
        if task["schedule_kind"] == "once":
            task["enabled"] = False
            task["next_run_at"] = None
            task["once_used"] = True    # off by design, not by the person: see may_go_on
        elif task["schedule_kind"] == "daily":
            cursor = datetime.fromisoformat(task["next_run_at"])
            kept = deque(maxlen=MAX_RUNS_PER_TASK)
            while True:
                stamp = _next_daily(task["run_time"], task.get("time_zone"), task.get("weekdays"), cursor)
                cursor = datetime.fromisoformat(stamp)
                if cursor.timestamp() > now:
                    task["next_run_at"] = stamp
                    break
                kept.append(stamp)
            skipped = list(kept)
        elif task["schedule_kind"] == "interval":
            # Advance from the scheduled instant, never the start/finish.
            # Arithmetic jumps over downtime in one step instead of queuing
            # paid catch-up runs (Agents 2.0 phase 2-i, 2026-10-13).
            previous = datetime.fromisoformat(task["next_run_at"]).timestamp()
            interval = task["interval_seconds"]
            steps = max(1, int((now - previous) // interval) + 1)
            task["next_run_at"] = datetime.fromtimestamp(previous + steps * interval, timezone.utc).isoformat()
            # Receipts are history, not queued work. Keep the existing history
            # cap even after years offline, without constructing a huge list
            # (Agents 2.0 phase 2-i, 2026-10-13).
            skipped = [datetime.fromtimestamp(previous + step * interval, timezone.utc).isoformat()
                       for step in range(max(1, steps - MAX_RUNS_PER_TASK), steps)]
        return skipped

    def delete_agent_work(self, agent_id: str) -> int:
        """An agent deleted: its goals and unfinished cards go; finished run
        history stays, under the name it had."""
        doomed = [t["id"] for t in self._tasks.values() if t.get("agent_id") == agent_id
                  and not (t["schedule_kind"] == "card" and t.get("status") in ("done", "running"))]
        for task_id in doomed:
            del self._tasks[task_id]
            for other in self._tasks.values():
                if task_id in (other.get("depends_on") or []):
                    other["depends_on"] = [d for d in other["depends_on"] if d != task_id]
        if doomed:
            self._save_tasks()
        return len(doomed)

    def set_daily_schedule(self, task_id: str, run_time: str) -> dict:
        """Convert an existing task to a daily wall-clock schedule.

        Separate from update_task() on purpose: that one only takes the fields
        the Tasks UI can edit, and changing a schedule has to recompute
        next_run_at or the task would keep firing on its old cadence.
        """
        task = self._tasks.get(task_id)
        if task is None:
            raise KeyError(f"no such task: {task_id}")
        _parse_hhmm(run_time)
        task["schedule_kind"] = "daily"
        task["run_time"] = run_time
        task["interval_seconds"] = None
        task["next_run_at"] = _next_daily(run_time, task.get("time_zone"), task.get("weekdays"))
        self._save_tasks()
        return task

    def delete_task(self, task_id: str) -> None:
        if task_id in self._tasks:
            del self._tasks[task_id]
            # The Tasks tab says a deleted task's history goes with it.
            if any(r["task_id"] == task_id for r in self._runs):
                self._runs = [r for r in self._runs if r["task_id"] != task_id]
                self._save_runs()
            # A card that waited on this one no longer does.
            for other in self._tasks.values():
                if task_id in (other.get("depends_on") or []):
                    other["depends_on"] = [d for d in other["depends_on"] if d != task_id]
            self._save_tasks()

    def due_tasks(self) -> list[dict]:
        return [t for t in self._tasks.values() if self.is_due(t["id"])]

    def record_run(self, task_id: str, output: str, error: Optional[str] = None, delivered: Optional[bool] = None,
                   delivery_id: Optional[str] = None) -> None:
        """A run finished. The schedule already moved on when a scheduled
        run claimed its occurrence; nothing here moves it."""
        task = self._tasks.get(task_id)
        if task is None:
            return
        self._append_run(task, output, error, "failed" if error else "succeeded", delivered, delivery_id)
        _hook("task.finished", {"source": "agent" if task.get("agent_id") else "task", "task": task["name"],
                                "task_id": task_id, "agent_id": task.get("agent_id"), "output": output, "error": error})
        self._save_tasks()

    def run_records(self) -> list[dict]:
        """Every stored run record as written, in storage order: no sorting, defaults or delivery
        lookups. For counting; list_runs() is the shown form (100-bot scale test, 2026-11-10)."""
        return list(self._runs)

    def list_runs(self, task_id: Optional[str] = None) -> list[dict]:
        """Newest first. Records from before 2026-10-02 have no start time or
        outcome: the outcome is read from the error and the duration stays
        unknown rather than guessed. A run with a message in the outbox
        carries its delivery's state, and `delivered` from it: True once it
        landed, False when it failed or its fate is unknown, None while it is
        still being tried."""
        runs = self._runs if task_id is None else [r for r in self._runs if r["task_id"] == task_id]
        shown = []
        for r in sorted(runs, key=lambda r: r["ran_at"], reverse=True):
            run = {"started_at": None, "duration_seconds": None, "model": None, "attempt": None, "late_seconds": None,
                   **r, "outcome": r.get("outcome") or ("failed" if r.get("error") else "succeeded")}
            run["automation_status"] = automation_status(run)
            if r.get("delivery_id"):
                from core import outbox
                delivery = outbox.public(outbox.get(r["delivery_id"]))
                run["delivery"] = delivery
                run["delivered"] = None if delivery is None or delivery["status"] in ("pending", "sending") \
                    else delivery["status"] == "delivered"
            shown.append(run)
        return shown


# Extra run-record keys the routine runner writes onto a live record; they
# survive the record's finish (services/bot_routines.py, core/bot_routine_runner.py).
_ROUTINE_RUN_KEYS = ("trigger_type", "event_ref", "retry_cause", "retry_count", "execution_thread_id", "destination",
                     "attention", "seen", "report_state", "wait_seconds", "model_ran", "waiting", "routine_id",
                     "check_note", "deferred_seconds", "summary", "steps", "model_pick")
AUTOMATION_STATUSES = ("queued", "running", "waiting", "completed", "failed", "cancelled", "missed")


def automation_status(run: dict) -> str:
    """The canonical status word of a run record. The legacy `outcome` stays
    as it was written; this maps it (and fills it for old records)."""
    outcome = run.get("outcome") or ("failed" if run.get("error") else "succeeded")
    if outcome == "queued":
        return "queued"
    if outcome == "running":
        return "waiting" if run.get("waiting") else "running"
    if outcome == "succeeded":
        return "completed"
    if outcome == "stopped":
        return "cancelled"
    if outcome == "lost" and run.get("missed_reason"):
        return "missed"
    return "failed"


def _model_label(endpoint_id: Optional[str]) -> str:
    if not endpoint_id:
        return "Claude"
    from core import model_endpoints
    endpoint = model_endpoints.get_endpoint(endpoint_id)
    return endpoint["name"] if endpoint else "a removed model"


logger = logging.getLogger(__name__)
_unreadable_logged: set = set()


def _stamp_seconds(stamp) -> Optional[float]:
    """An ISO date-time as epoch seconds, or None when it cannot be read."""
    try:
        return datetime.fromisoformat(stamp).timestamp()
    except (TypeError, ValueError):
        return None


def _iso_in(seconds: int) -> str:
    from datetime import timedelta
    return (datetime.now(timezone.utc) + timedelta(seconds=seconds)).isoformat()


def _parse_hhmm(run_time: str) -> tuple[int, int]:
    """"HH:MM" -> (hour, minute), rejecting anything that isn't a real time."""
    try:
        hh, mm = str(run_time).strip().split(":")
        hour, minute = int(hh), int(mm)
    except (ValueError, AttributeError):
        raise ValueError(f"run_time must look like 'HH:MM', got {run_time!r}")
    if not (0 <= hour <= 23 and 0 <= minute <= 59):
        raise ValueError(f"run_time out of range: {run_time!r}")
    return hour, minute


def _schedule_zone(name: Optional[str]):
    if name is None:
        return None
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError, TypeError) as exc:
        raise ValueError(f"time_zone must be an IANA name, got {name!r}") from exc


def _schedule_weekdays(days) -> Optional[list[int]]:
    if days is None:
        return None
    if not isinstance(days, (list, tuple, set)) or not days or any(type(d) is not int or not 0 <= d <= 6 for d in days):
        raise ValueError("weekdays must be a nonempty set of integers, Monday=0 through Sunday=6")
    return sorted(set(days))


def _daily_instant(wall: datetime, zone) -> datetime:
    # Fall back uses the first occurrence only, so a daily check never fires
    # twice. Spring forward shifts by the gap (02:30 -> 03:30), so that day's
    # check still happens (Agents 2.0 phase 2-i, 2026-10-13). The one
    # implementation lives in core/bot_schedules.py.
    return bot_schedules.resolve_wall(wall, zone)


def _next_daily(run_time: str, time_zone: Optional[str] = None,
                weekdays: Optional[list[int]] = None, now: Optional[datetime] = None) -> str:
    """Next eligible wall-clock occurrence, stored as a UTC ISO string."""
    hour, minute = _parse_hhmm(run_time)
    zone = _schedule_zone(time_zone)
    days = _schedule_weekdays(weekdays)
    now = now or datetime.fromtimestamp(time.time(), timezone.utc)
    now_utc = now.astimezone(timezone.utc)
    day = now_utc.astimezone(zone).date()
    while True:
        if days is None or day.weekday() in days:
            wall = datetime.combine(day, datetime.min.time()).replace(hour=hour, minute=minute)
            # For omitted zones, convert each date using the OS's local rules;
            # astimezone().tzinfo alone would freeze today's DST offset.
            target = _daily_instant(wall, zone)
            if target > now_utc:
                return target.isoformat()
        day += timedelta(days=1)


def _limit_reset_at(schedule: dict) -> Optional[float]:
    from services import bot_limit_resets
    return bot_limit_resets.reset_time(schedule.get("endpoint_id"))


def _advance_routine(task: dict, now: float) -> list[str]:
    """A routine's schedule moves on from the occurrence just claimed: the
    next time is the first one after now, and every occurrence skipped
    between is returned for one coalesced missed receipt."""
    schedule = task["routine"]["schedule"]
    kind = schedule["kind"]
    if kind == "once" or (kind == "limit_reset" and schedule.get("repeat") != "every_reset"):
        task["enabled"] = False
        task["next_run_at"] = None
        return []
    previous = _stamp_seconds(task.get("next_run_at")) or now
    reset_at = _limit_reset_at(schedule) if kind == "limit_reset" else None
    following = bot_schedules.next_after(schedule, now, reset_at)
    task["next_run_at"] = following.isoformat() if following else None
    if kind == "limit_reset":
        return []
    skipped = bot_schedules.occurrences_between(schedule, previous, now, limit=500)
    return [m.isoformat() for m in skipped][-MAX_RUNS_PER_TASK:]


from core import accounts as _accounts

task_service = _accounts.PerAccount(TaskService, tasks_file)
