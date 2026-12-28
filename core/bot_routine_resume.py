"""A routine run that stopped to ask the person something carries on when they answer (Bots B3b, 2026-11-17).

A run that ends with "Needs input:" used to stop for good: the question went to the inbox and the next scheduled
occurrence started from scratch. Now the run keeps what it needs to continue, on the routine's own status
(`status["resume"]`): the question, a bounded record of what it did so far, and its own conversation. The inbox item
that carries the question is stamped with the routine and run it came from. When the person answers that item (the
app's inbox and a channel reply both end in `agent_service.answer_item`), `answered` starts a resumed run: the same
routine, the same conversation, the answer in hand.

A resumed run is a real run. It goes through the routine lane's ordinary start (core/bot_routine_runner.py `_spawn`),
so the bot's daily run cap, its off switch and the spend cap apply exactly as for any run. If the routine was deleted or
paused meanwhile, or the bot may not run, nothing starts and the run's conversation says so.
"""
from __future__ import annotations

import logging
import time
import uuid
from typing import Optional

from services.task_service import task_service

logger = logging.getLogger(__name__)

EXPIRY_SECONDS = 24 * 3600   # an answer no run has used by then is dropped, and the thread says so
QUESTION_CHARS = 1500
CONTEXT_CHARS = 3500


def _holds_answer(resume: Optional[dict]) -> bool:
    """An answer the person gave that no run has finished with yet, and that has not expired."""
    return bool(resume and resume.get("answer") and not resume.get("failed")
                and time.time() - (resume.get("answered_at") or 0) <= EXPIRY_SECONDS)


def sweep(task: dict) -> None:
    """Let go of an answer that nothing used within a day (its run was stopped, never started, or keeps failing), so
    it cannot hold the routine's later questions back for good. The thread says what happened."""
    from core import bot_routine_runner as runner
    status = runner._status(task)
    resume = status.get("resume")
    if _live(task, status):
        return   # a run that holds the answer is going, or queued: never drop it from under that run
    if resume and resume.get("answer") and not _holds_answer(resume):
        status.pop("resume", None)
        task_service._save_tasks()
        if not resume.get("failed"):    # that one has been told about already
            _say(task["id"], resume, "Not resumed: your answer was not used within a day, so it was dropped. "
                                     "It will see it on its next run.")


def _live(task: dict, status: dict) -> bool:
    """A run is going for this routine, or a resumed one is waiting to start."""
    from core import bot_routine_runner as runner, task_scheduler
    tid = task["id"]
    return bool(task_scheduler.run_in_progress(tid) or (status.get("retry") or {}).get("resume")
                or f"{tid}:resume" in runner._inflight or f"{tid}:retry" in runner._inflight)


def _did(task: dict, resume: dict) -> list[str]:
    """What the run that carried the answer used that cannot be taken back (services/task_recovery.py), in words; empty when none
    began. Looked at once: runs that come later are not this answer's."""
    from services import task_recovery
    since = resume.pop("ran_at", None)
    if since is None:       # begun by an older version, which left no mark
        last = next(iter(task_service.list_runs(task["id"])), None) or {}
        began = last.get("started_at") or last.get("admitted_at") or 0
        if last.get("trigger_type") == "resume" and last.get("outcome") == "lost" and began >= (resume.get("answered_at") or 0):
            since = began
    return task_recovery.cut_off(task["id"], since) if since else []


def requeue(task: dict, crashed: bool = True) -> str:
    """After a restart (or a lost run): start the held answer's resumed run again. At most once: an answer whose run
    took the app down again is set aside, with a note, so it cannot crash every restart for a day. Once per launch,
    however many paths ask. "after" means an unrelated retry is pending: the resume goes right behind it. "acted": that run may
    already have acted outside Kairos, so it is not started again and the person is told."""
    from core import bot_routine_runner as runner
    status = runner._status(task)
    resume = status.get("resume")
    if not orphaned(task) or not resumable(task):
        return "none"
    if crashed and resume.get("requeue_launch") == runner.LAUNCH_ID:
        return "queued"
    used = _did(task, resume)
    if used:
        resume.update(failed=True, used=used)
        task_service._save_tasks()
        cause = "restart" if crashed else "superseded"
        words = f"{runner.not_again(cause)} It had already used: {', '.join(used[:5])}. {runner.CHECK_FIRST}"
        _say(task["id"], resume, "Not resumed: " + words)
        runner.leave_to_person(task, words, skip_channel=task.get("deliver_to_channel") if crashed else None)
        return "acted"
    if crashed and resume.get("requeues", 0) >= 1:
        resume["failed"] = True
        task_service._save_tasks()
        _say(task["id"], resume, "Not resumed: the run carrying your answer did not finish before the app stopped, "
                                 "twice, so it was set aside. It will see your answer on its next run.")
        return "spent"
    if crashed:   # a supersede is not a crash: it does not use up the one requeue
        resume["requeues"], resume["requeue_launch"] = 1, runner.LAUNCH_ID
    if status.get("retry"):
        resume["after_retry"] = True
        task_service._save_tasks()
        return "after"
    now = runner._now()
    status["retry"] = {"at": now, "first_at": now, "count": 1, "cause": "restart", "resume": True}
    task_service._save_tasks()
    return "queued"


def after_retry(task: dict) -> None:
    """A run just ended. An answer that was queued behind an unrelated retry goes now, if nothing else is waiting."""
    from core import bot_routine_runner as runner
    status = runner._status(task)
    resume = status.get("resume")
    if resume and resume.get("after_retry") and orphaned(task) and not status.get("retry"):
        resume.pop("after_retry", None)
        now = runner._now()
        status["retry"] = {"at": now, "first_at": now, "count": 1, "cause": "restart", "resume": True}
        task_service._save_tasks()


def orphaned(task: dict) -> bool:
    """A held answer with no run on its way (the app restarted, or a run was lost): it needs starting again."""
    from core import bot_routine_runner as runner
    return _holds_answer(runner._status(task).get("resume"))


def resumable(task: dict) -> bool:
    return bool(task.get("enabled") or _finished_by_design(task))


def remember(task: dict, run_id: Optional[str], session_id: Optional[str], destination: Optional[str], question: str,
             worked: str, steps: Optional[int]) -> None:
    """Keep this run's context so the person's answer can continue it, but only when an inbox item exists to answer
    (a question that went to a thread or a sink has nothing to resume from). One pending question per routine: a newer
    run that asks replaces an older unanswered one, but never a state that already holds an answer, which a resumed
    run is about to use; the newer question then answers as a plain reply."""
    from core import bot_routine_runner as runner
    from services.agent_service import agent_service
    items = [i for i in agent_service._inbox if (i.get("resume") or {}).get("run_id") == run_id and run_id]
    if not items:
        return
    status = runner._status(task)
    if _holds_answer(status.get("resume")):
        return
    # The item knows where the run's conversation is, so the answer can still say what happened if the routine
    # itself is gone by then.
    for item in items:
        item["resume"].update(session_id=session_id, destination=destination)
    agent_service._save_inbox()
    status["resume"] = {
        "run_id": run_id, "session_id": session_id, "destination": destination, "at": time.time(), "steps": steps,
        "question": (question or "")[:QUESTION_CHARS], "worked": (worked or "")[-CONTEXT_CHARS:]}
    task_service._save_tasks()


def used(task: dict, resume: Optional[dict]) -> None:
    """A run that carried the person's answer finished: the answer is spent."""
    if resume is None:
        return
    from core import bot_routine_runner as runner
    status = runner._status(task)
    held = status.get("resume")
    if held is not None and held.get("answer_id") == resume.get("answer_id"):
        status.pop("resume", None)
        task_service._save_tasks()


def superseded(task: dict) -> None:
    """A later run finished without asking: an older question nobody answered can no longer resume anything.
    An answer already given stays until its resumed run has used it."""
    from core import bot_routine_runner as runner
    status = runner._status(task)
    if status.get("resume") is not None and not _holds_answer(status["resume"]):
        status.pop("resume", None)


def thread_for(resume: Optional[dict], run_id: Optional[str]) -> Optional[str]:
    """The conversation a resumed run continues, when it still exists: the answer is written into it first."""
    if not resume or not resume.get("session_id"):
        return None
    first = not resume.get("noted")
    from core.session_manager import session_manager
    session = session_manager.get_session(resume["session_id"])
    if session is None:
        return None
    try:
        session_manager.set_thread(session["id"], routine_run_id=run_id)
        if first:   # a retry of this run finds the answer already in the thread
            session_manager.append_message(session["id"], "user", f"The person's answer: {resume.get('answer') or ''}")
            resume["noted"] = True
    except KeyError:
        return None
    return session["id"]


def _say(task_id: str, resume: Optional[dict], text: str) -> None:
    """A plain note in the run's own conversation and in the thread its results go to."""
    from core.session_manager import session_manager
    seen = set()
    for sid in ((resume or {}).get("session_id"), (resume or {}).get("destination")):
        if not sid or sid in seen or session_manager.get_session(sid) is None:
            continue
        seen.add(sid)
        try:
            session_manager.append_message(sid, "assistant", text, extra={"display_only": True, "kind": "routine_resume"})
        except KeyError:
            pass


def starts(item: dict) -> Optional[dict]:
    """The routine that an answer to this item would start a run of now, or None (deleted, paused, asked again since)."""
    from core import bot_routine_runner as runner
    from services.agent_service import agent_service
    ref = item.get("resume") or {}
    task = task_service.get_task(ref.get("task_id") or "")
    resume = runner._status(task).get("resume") if task is not None and task.get("routine") else None
    if resume is None or resume.get("run_id") != ref.get("run_id") or _holds_answer(resume):
        return None
    if not (task.get("enabled") or _finished_by_design(task)) or not agent_service.can_run(task["agent_id"])[0]:
        return None
    return task


def answered(item: dict, text: str) -> Optional[str]:
    """The person answered an inbox item. None when it is not a routine's question that can resume (the caller carries
    on as before); else what happens next, in words. Never raises for a routine that is gone."""
    ref = item.get("resume")
    if not ref:
        return None
    from core import bot_routine_runner as runner
    from services.agent_service import agent_service
    task = task_service.get_task(ref.get("task_id"))
    status = runner._status(task) if task is not None and task.get("routine") else {}
    resume = status.get("resume")
    if resume is None or resume.get("run_id") != ref.get("run_id"):
        # Deleted, or a newer run has asked since: the answer is still saved, and the bot reads it on its next run.
        if task is None:
            _say(ref["task_id"], ref, "Not resumed: the routine was deleted.")
            return "the routine was deleted, so nothing carries on"
        return "it will see your reply on its next run"
    if not task.get("enabled") and not _finished_by_design(task):
        status.pop("resume", None)
        task_service._save_tasks()
        _say(task["id"], resume, "Not resumed: the routine is paused. Turn it back on and it will see your answer on its next run.")
        return "the routine is paused, so it did not carry on; it will see your answer on its next run"
    allowed, reason = agent_service.can_run(task["agent_id"])
    if not allowed:
        status.pop("resume", None)
        task_service._save_tasks()
        _say(task["id"], resume, f"Not resumed: {reason}. It will see your answer on its next run.")
        return f"it did not carry on ({reason}); it will see your answer on its next run"
    if _holds_answer(resume):
        return "it already has an answer to carry on with"
    resume["answer"] = (text or "").strip()[:4000]
    resume["answer_id"] = uuid.uuid4().hex
    resume["answered_at"] = time.time()
    task_service._save_tasks()
    try:
        runner._spawn(task, "resume")
    except RuntimeError:
        # No event loop to run it on (a caller outside the server): keep it for the lane to pick up.
        logger.warning("routine %s: no event loop to resume on", task["id"])
        status.pop("resume", None)
        _say(task["id"], resume, "Not resumed: the app could not start the run. It will see your answer on its next run.")
        return "it could not carry on right now; it will see your answer on its next run"
    return "the routine is carrying on from where it stopped"


def _finished_by_design(task: dict) -> bool:
    """A one-time (or limit-reset) routine turns itself off once it has had its time: that is done, not paused,
    and the question it asked is still the person's to answer."""
    from services import bot_routines
    schedule = bot_routines.config_of(task).get("schedule") or {}
    return schedule.get("kind") in ("once", "limit_reset") and not task.get("next_run_at")


def refused(task: dict, reason: str) -> None:
    """The lane refused a resumed run at the door (the cap was reached between the check and the start)."""
    from core import bot_routine_runner as runner
    status = runner._status(task)
    resume = status.get("resume")
    if not _holds_answer(resume):
        return
    status.pop("resume", None)
    task_service._save_tasks()
    _say(task["id"], resume, f"Not resumed: {reason}. It will see your answer on its next run.")


def stopped_before(task: dict, asked: dict) -> None:
    """At startup: a run the person stopped, whose own clean-up never came because the backend was ended first."""
    from core import bot_routine_runner as runner
    held = runner._status(task).get("resume") if asked.get("why") == "user" and asked.get("answer_id") else None
    if held is not None and held.get("answer_id") == asked["answer_id"]:
        cancelled(task, held)


def cancelled(task: dict, resume: Optional[dict]) -> None:
    """The person stopped the resumed run: its answer is spent, so a later question can resume."""
    if resume is None:
        return
    from core import bot_routine_runner as runner
    status = runner._status(task)
    held = status.get("resume")
    if held is not None and held.get("answer_id") == resume.get("answer_id"):
        status.pop("resume", None)
        task_service._save_tasks()
        _say(task["id"], resume, "Not resumed: you stopped the run. It will see your answer on its next run.")
