"""A scheduled task's approval that nobody answered in time parks the run instead of losing it (2.4.0, a user's field
report; host feature `task_approval_park`).

Before: a plain task's request waited in the owner's Inbox for bot_policy.UNATTENDED_WAIT_SECONDS (an hour), then that
step was denied and the run went on without it, so overnight work that needed one OK was simply lost.

Now, when the wait runs out (core/permissions.py decide), the request is parked: a durable record of the exact step
(the tool and a hash of its arguments), the task, its owner and the run that asked. The model is told to stop and say
what it did and what is left; the run ends and its output is kept on the run record as the work so far. The parked
step stays in the owner's Inbox for up to PARK_DAYS, and the owner is told once on their phone (services/field_alerts).

When the owner approves it, a resumed run starts (core/task_scheduler.py start_in_background, source "answer") with
the earlier output and the approval in its prompt, and the gate allows that exact step once: the same tool with the
same arguments, in a run of the same task (`consume`, read by permissions.decide). Anything else still asks. A denial
closes it and nothing runs. Owner identity is the run's trusted scope (core/task_scope.py), and answering checks it.
"""
from __future__ import annotations

import hashlib
import json
import logging
import threading
import time
import uuid
from typing import Optional

from core.accounts import same_person
from core.atomic_io import newest, read_json, write_json_atomic

logger = logging.getLogger(__name__)

FEATURE = "task_approval_park"
PARK_DAYS = 7
APPROVED_DAYS = 7       # a yes nobody used, here, in chat_card_inbox.py and in parked_steps.py
OUTPUT_CHARS = 6000
KEEP = 300
_LOCK = threading.Lock()


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _file() -> str:
    from core import accounts
    return accounts.path("task_parked.json")


def _load() -> list[dict]:
    return [row for row in read_json(_file(), []) if isinstance(row, dict)]


def shed(rows: list[dict]) -> list[dict]:
    """The long texts of a question (`whole`, for Show all) are kept only while it may still be asked."""
    for row in rows:
        if not _unused(row) or row.get("status") == "approved" and not fresh(row):
            row.pop("whole", None)
    return rows


def _save(rows: list[dict]) -> None:
    write_json_atomic(_file(), newest(shed(rows), KEEP, lambda row: _live(row) or row.get("status") == "approved" and not row.get("used_at") and fresh(row)))


def action_hash(tool: str, arguments) -> str:
    """The exact step: its tool and arguments, in one stable spelling."""
    body = json.dumps({"tool": str(tool or ""), "arguments": arguments if isinstance(arguments, dict) else {}},
                      sort_keys=True, default=str, ensure_ascii=False)
    return hashlib.sha256(body.encode("utf-8")).hexdigest()


SHOWN = 2000    # characters of a question that stand on its row


def question(description, whole: Optional[list] = None) -> dict:
    """What a kept question shows, and `whole`, what its Show all opens: all of the question when the row cuts it."""
    from core.logs import scrub_credentials
    text = str(description or "")
    if len(text) <= SHOWN:
        return {"description": text, **({"whole": whole} if whole else {})}
    return {"description": text[:SHOWN] + "…", "whole": [{"label": "The whole question", "value": scrub_credentials(text)}, *(whole or [])]}


def covers(row: dict, hold: str, about: str = "") -> bool:
    """Whether the yes on this kept step was given with each of these warnings on its card (one a line). A step kept before
    warnings were noted counts for none. `about`: the ids of what the step names, so a yes is not for another of that name."""
    if about and row.get("about") != about:
        return False
    seen = set(str(row.get("hold") or "").splitlines())
    return all(line in seen for line in str(hold or "").splitlines() if line)


TOO_LITTLE = "There is not enough left in the app for this, so it cannot be approved. Ask for it again once there is."


def stands(row: dict, hold: str, about: str, only_no: bool) -> bool:
    """Whether this kept question is still the question: the warnings it shows (`covers`), and whether a yes can be given at
    all (`only_no`: the app says there is less left than this costs, core/app_spend.py `short`). How much is left may move: the row
    then says the newest (the caller saves it, `moved`)."""
    if bool(row.get("only_no")) != only_no:
        return False
    if not only_no:
        return covers(row, hold, about)
    from core import app_spend
    return covers({**row, "hold": app_spend.lasting(row.get("hold"))}, app_spend.lasting(hold), about)


def moved(row: dict, hold: str) -> bool:
    """Bring what is left up to date in the words of a kept question without a yes. Whether anything changed."""
    from core import app_spend
    if not row.get("only_no"):
        return False
    now = {key: app_spend.left_now(value, hold) for key, value in row.items() if isinstance(value, str)}
    if isinstance(row.get("whole"), list):
        now["whole"] = [{**one, "value": app_spend.left_now(one["value"], hold)} if isinstance(one, dict) and isinstance(one.get("value"), str) else one for one in row["whole"]]
    if all(row[key] == value for key, value in now.items()):
        return False
    row.update(now)
    return True


def fresh(row: dict) -> bool:
    """A yes nobody used stops counting after APPROVED_DAYS: the step asks again."""
    return time.time() - float(row.get("answered_at") or 0) <= APPROVED_DAYS * 86400


def _live(row: dict, now: Optional[float] = None) -> bool:
    return row.get("status") == "waiting" and (now or time.time()) - float(row.get("created_at") or 0) <= PARK_DAYS * 86400


def park(*, task_id: str, owner: str, tool: str, arguments, title: str, description: str = "",
         origin: str = "", typed: str = "", hold: str = "", whole: Optional[list] = None, about: str = "", only_no: bool = False) -> dict:
    """Keep this unanswered step for the owner. The same step of the same task already waiting is reused, unless a check
    has found something new since (`hold`): then this question takes its place."""
    digest = action_hash(tool, arguments)
    from core import job_origin, runs
    current = runs.CURRENT.get()
    with _LOCK:
        rows = _load()
        for row in rows:
            if row.get("task_id") != task_id or row.get("hash") != digest:
                continue
            if _unused(row) and not stands(row, hold, about, only_no):
                row["status"] = "replaced"
            elif _live(row):
                newer = moved(row, hold)
                if typed and not row.get("typed"):
                    row["typed"], newer = str(typed)[:4000], True
                if newer:
                    _save(rows)
                return row
        row = {"id": uuid.uuid4().hex[:16], "task_id": task_id, "owner": owner, "tool": str(tool or "")[:200],
               "hash": digest, "title": str(title or tool)[:300], **question(description, whole),
               "hold": str(hold or ""), "origin": str(origin or "")[:200], "run_id": getattr(current, "run_id", None),
               "created_at": time.time(), "status": "waiting", **job_origin.kept_from()}
        if typed:
            row["typed"] = str(typed)[:4000]
        if about:
            row["about"] = about
        if only_no:
            row["only_no"] = True
        if _begun_off(task_id):
            row["begun_off"] = True
        rows.append(row)
        _save(rows)
    _mark_run(task_id, row["id"])
    from services import field_alerts
    field_alerts.tell_owner_soon(f"parked:{row['id']}", f"Kairos: {origin or 'A scheduled task'} "
                                 + (f"stopped at one step: {row['title'][:160]}. There is not enough left in the app for it." if only_no else
                                    f"is paused until you approve one step: {row['title'][:160]}. Open your Inbox to approve or deny it."))
    return row


def _mark_run(task_id: str, park_id: str) -> None:
    """The run that parked says so on its record (task_service run_extra), so its history reads 'parked'."""
    try:
        from services.task_service import task_service
        task = task_service._tasks.get(task_id)
        if task is not None:
            task["run_extra"] = {**(task.get("run_extra") or {}), "parked": park_id}
    except Exception:  # noqa: BLE001
        logger.exception("could not mark the parked run")


def _begun_off(task_id: str) -> bool:
    """The run that asks was started by hand or by an event on a task the person keeps off (task_recovery.begun_off)."""
    from services import task_recovery
    from services.task_service import task_service
    task = task_service._tasks.get(task_id)
    return bool(task and not task_service.may_go_on(task) and task_recovery.begun_off(task))


def _goes_on(task: Optional[dict], row: dict) -> bool:
    """Whether a yes may start this task again: not when it was turned off after the step was kept."""
    from services.task_service import task_service
    return bool(task and (task_service.may_go_on(task) or
                          row.get("begun_off") and float(row.get("created_at") or 0) > float(task.get("turned_off_at") or 0)))


def get(park_id: str) -> Optional[dict]:
    return next((row for row in _load() if row.get("id") == park_id), None)


def waiting_for(owner: str) -> list[dict]:
    now = time.time()
    return [row for row in _load() if _live(row, now) and same_person(row.get("owner"), owner)]


def stop_instruction(tool: str, only_no: bool = False) -> str:
    """What the model is told when its step parks."""
    if only_no:
        return (f"{tool} did not run: there is not enough left in the app for it, and nobody can approve it until there is. Stop here: "
                "do not try another way to do this step. Finish with a short note of what you have done so far and what is left.")
    return (f"Nobody has answered the request to use {tool} yet, so this run is parked, not lost. Stop here: do not "
            "try another way to do this step. Finish with a short note of what you have done so far and what is left. "
            "The step waits in the owner's Inbox; when they approve it, the run carries on from your note.")


def answer(park_id: str, allow: bool, user: str) -> dict:
    """The owner approves or denies a parked step. Someone else's is not found. Approving starts the resumed run; when that
    cannot start, the step waits again and the person is told (ValueError)."""
    if allow:
        _may_start(park_id, user)
    with _LOCK:
        rows = _load()
        row = next((r for r in rows if r.get("id") == park_id), None)
        if row is None or not same_person(row.get("owner"), user):
            raise KeyError("parked step")
        if not _live(row):
            raise ValueError("That step is no longer waiting.")
        if allow and row.get("only_no"):
            raise ValueError(TOO_LITTLE)
        row.update(status="approved" if allow else "denied", answered_at=time.time(), answered_by=user)
        _save(rows)
    if allow:
        try:
            _resume(row)
        except Exception:
            logger.exception("could not start the resumed run")
            if _wait_again(park_id):
                raise ValueError("Kairos could not start that task again just now, so nothing ran. The step is waiting for "
                                 "your OK again.") from None
    return row


def _may_start(park_id: str, user: str) -> None:
    """Said before the yes is taken, so the step just waits on (as services/parked_steps.py does for a bot's step)."""
    row = get(park_id)
    if row is None or not same_person(row.get("owner"), user) or not _live(row):
        return      # answer() says what is wrong with it
    from core import task_scheduler
    from services.task_service import task_service
    task = task_service.get_task(row["task_id"])
    if not _goes_on(task, row):
        return
    waits = "The step keeps waiting."
    held = task_scheduler.held_back(task, waits)
    if not held and task.get("agent_id"):
        from services.agent_service import agent_service
        may, why = agent_service.can_run(task["agent_id"], task["id"])
        held = None if may else f"Nothing ran: {why}. {waits}"
    if held:
        raise ValueError(held)


def _wait_again(park_id: str) -> bool:
    """The yes started nothing: the step is a question again. False when a run has used the yes meanwhile."""
    with _LOCK:
        rows = _load()
        row = next((r for r in rows if r.get("id") == park_id), None)
        if row is None or row.get("status") != "approved" or row.get("used_at"):
            return False
        row["status"] = "waiting"
        row.pop("answered_at", None), row.pop("answered_by", None)
        _save(rows)
    return True


def _unused(row: dict) -> bool:
    return row.get("status") == "waiting" or row.get("status") == "approved" and not row.get("used_at")


def consume(task_id: str, tool: str, arguments, hold: str = "", about: str = "") -> str:
    """A run of this task asks for a step its owner approved while parked: allowed once, that exact step only, and only
    with the warnings its card showed (`hold`: what a check finds now). The row's id, "" when there is none."""
    if not enabled() or not task_id:
        return ""
    digest = action_hash(tool, arguments)
    with _LOCK:
        rows = _load()
        for row in rows:
            if (row.get("task_id") == task_id and row.get("hash") == digest and row.get("status") == "approved"
                    and not row.get("used_at") and fresh(row) and covers(row, hold, about)):
                row["used_at"] = time.time()
                _save(rows)
                return row["id"]
    return ""


def give_back(ident: str) -> bool:
    """A step consume() marked as used did not go after all: the person's yes stands. Whether there was one."""
    return unmark(_LOCK, _load, _save, ident)


def unmark(lock, load, save, ident: str) -> bool:
    with lock:
        try:
            rows = load()
            row = next((r for r in rows if r.get("id") == ident), None)
            if row and row.pop("used_at", None):
                save(rows)
                return True
        except OSError:
            logger.exception("an approval that was not used could not be given back")
    return False


def earlier_output(row: dict) -> str:
    from services.task_service import task_service
    for run in task_service.list_runs(row["task_id"]):
        if run.get("parked") == row["id"] or (row.get("run_id") and run.get("run_id") == row["run_id"]):
            return str(run.get("output") or "")[:OUTPUT_CHARS]
    return ""


def resume_note(row: dict) -> str:
    done = earlier_output(row).strip() or "(The earlier run left no note.)"
    from core import untrusted
    said = (f"\nThe owner added these words when they approved it: \"{row['typed']}\"\n"
            if row.get("typed") else "")
    return ("\n\n---\nThis run continues an earlier run of this task that stopped to wait for the owner's OK on one "
            f"step: {row['title']}. The owner approved it, so that exact step ({row['tool']}) may now run once, with "
            "the same details. Carry on from where the earlier run stopped and do not repeat steps it already "
            "finished." + said + " Its note, as it wrote it:\n" + untrusted.wrap_untrusted("an earlier run of this task", done))


def _resume(row: dict) -> None:
    from services.task_service import task_service
    task = task_service.get_task(row["task_id"])
    if not _goes_on(task, row):
        _settle(row["id"], "cancelled")
        from services import field_alerts
        name = f"\"{str(task.get('name'))[:80]}\" was turned off" if task else "its task was deleted"
        field_alerts.tell_owner_soon(f"parked-off:{row['id']}", f"Kairos: the step you approved ({row['title'][:160]}) did not run: "
                                     f"{name}." + (" Use Run now if it is still needed." if task else ""))
        return
    # The earlier note may carry outside text the earlier run read, so the resumed turn is marked (core/turn_taint.py).
    resumed = {**task, "resume_note": resume_note(row), "resume_of": row["id"],
               "taint": task.get("taint") or "an earlier run's note"}
    from core import task_scheduler
    task_scheduler.start_in_background(resumed, "answer")


def _settle(park_id: str, status: str) -> None:
    with _LOCK:
        rows = _load()
        for row in rows:
            if row.get("id") == park_id:
                row["status"] = status
        _save(rows)
