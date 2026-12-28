"""Real renders and creates as typed Studio jobs (2.4.0 Studio, plan section 4; host feature `studio_jobs`).

With the feature on, a render (POST /api/videos/{id}/render) and a creation draft (start, plan, apply) are acknowledged
as a job in core/studio_jobs.py before any work begins, and the id comes back with the answer as `studio_job_id`. The
job then moves through its own states as the real work does, takes its lease from the running process (a restart finds
the lease run out and interrupts it, keeping the last verified step), and ends ready, failed or cancelled. With the
feature off nothing here runs: the render and the draft routes answer exactly as before.

A render follows the render queue's job (core/video_render.py) by watching its status; it never changes how the render
runs. A creation draft is one job from start to apply: it prepares and plans on start, waits for the person with the
plan proposed, applies on their yes, and is ready when the plan is saved. A job is found again by its draft id, so a
reload or a retried request id continues the same job.
"""
from __future__ import annotations

import asyncio
import logging
from typing import Optional

from core import studio_jobs

log = logging.getLogger("kairos.studio_job_bridge")
POLL = 1.0
HOLDER = "studio-render"


def on() -> bool:
    return studio_jobs.enabled()


def _move(job_id, state, **kw):
    """Move a job one step, and never let a job record's trouble reach the real work."""
    try:
        return studio_jobs.move(job_id, state, holder=HOLDER, **kw)
    except (KeyError, ValueError, OSError) as error:
        log.warning("studio job %s could not move to %s: %s", job_id, state, error)
        return None


def _fail(job_id, error, error_class="render"):
    _move(job_id, "failed", error=str(error)[:300], error_class=error_class)


# -- renders -----------------------------------------------------------------------------------------------------------

def render_phase(status: str) -> str:
    """The Studio job state a render queue status belongs to."""
    status = str(status or "")
    if status == "queued":
        return "queued"
    if status.startswith("checking"):
        return "checking"
    return "workprint"


def begin_render(project: dict, mode: str, aspect: str) -> dict:
    """Acknowledge a render: the job exists, queued, before the render is asked to start."""
    return studio_jobs.start("render", project["id"], expected_revision=project.get("version"), mode=mode, aspect=aspect, holder=HOLDER)


def follow_render(studio_job_id: str, render_job_id: str, status_of, poll: float | None = None, stop=None):
    """Start watching a render queue job; returns the watcher task. `status_of(render_job_id)` is the queue's status read,
    `stop(render_job_id)` stops the render when the person cancels the job."""
    if stop is not None:
        studio_jobs.register_canceller(studio_job_id, lambda: stop(render_job_id))
    return asyncio.create_task(_watch(studio_job_id, render_job_id, status_of, POLL if poll is None else poll))


async def _watch(studio_job_id, render_job_id, status_of, poll):
    seen = "queued"
    try:
        while True:
            if not studio_jobs.renew(studio_job_id, HOLDER):      # cancelled: its render was told to stop
                return
            try:
                state = status_of(render_job_id)
            except LookupError:
                _fail(studio_job_id, "The render job was lost.", "interrupted")
                return
            status = str(state.get("status") or "")
            if status == "ready":
                _step(studio_job_id, seen, "checking")
                done = state.get("delivered")
                _move(studio_job_id, "ready", verified=True,
                      artifact={"kind": "render", "path": state.get("file"), "revision": state.get("version")} if state.get("file") else None)
                if done and "problems" in str(done):
                    log.info("studio job %s ended ready with delivery problems", studio_job_id)
                return
            if status.startswith("failed") or status == "paused":
                cancelled = "cancel" in status or status == "paused"
                _move(studio_job_id, "cancelled" if cancelled else "failed", error=status[:300],
                      error_class="cancelled" if cancelled else "render")
                return
            phase = render_phase(status)
            if phase != seen:
                _step(studio_job_id, seen, phase)
                seen = phase
            await asyncio.sleep(poll)
    except asyncio.CancelledError:
        _move(studio_job_id, "cancelled", error="stopped", error_class="cancelled")
        raise
    except Exception as error:      # the watcher must not leave a live job behind
        _fail(studio_job_id, error, "unknown")
    finally:
        studio_jobs.register_canceller(studio_job_id, None)


def _step(job_id, current, target):
    """Walk the render machine from `current` to `target` one allowed step at a time."""
    order = ["queued", "workprint", "checking"]
    for state in order[order.index(current) + 1:order.index(target) + 1] if current in order and target in order else []:
        _move(job_id, state, verified=True)


def again(job_id: str) -> Optional[dict]:
    """The live job that already repeats this one, so a second press of Retry starts nothing twice."""
    return next((j for j in studio_jobs.drawer() if j.get("repeats") == job_id and j["state"] not in studio_jobs.ENDED), None)


# How a creation is planned again: the Studio tab registers it (tab_api.studio_create_retry), since drafts are the tab's.
# prepare(user, draft_id) says why not (LookupError, ValueError) or returns async run(job) -> what the answer adds.
_create_retry = None


def on_create_retry(prepare) -> None:
    global _create_retry
    _create_retry = prepare


async def retry_create(user: str, old: dict) -> dict:
    """Plan a failed, cancelled or interrupted creation again. Checked first, so no job is left that nothing runs."""
    if _create_retry is None:
        raise ValueError("Studio is not on in this Kairos.")
    run = _create_retry(user, old["project_id"])
    job = studio_jobs.retry(old["id"])
    if old.get("video_id"):
        created(job["id"], old["video_id"])
    return {**job, **await run(job)}


# -- creation drafts -----------------------------------------------------------------------------------------------------

def live_create(draft_id: str) -> dict | None:
    """The draft's live creation job, if it has one."""
    for job in studio_jobs.drawer(draft_id):
        if job["kind"] == "create" and job["state"] not in studio_jobs.ENDED:
            return job
    return None


def begin_create(draft_id: str, revision=None, mode: str = "") -> dict:
    """Acknowledge a creation: the live job of this draft, or a new queued one."""
    return live_create(draft_id) or studio_jobs.start("create", draft_id, expected_revision=revision, mode=mode, holder=HOLDER)


CREATE_ORDER = ("queued", "preparing", "planning", "proposed", "applying", "ready")


def advance(job_id: str, *states: str, **kw):
    """Move a creation job forward through `states` in order, skipping any it has already passed or is in; the last one gets
    `kw`. Planning again from a proposal is the one step back the machine allows."""
    for i, state in enumerate(states):
        job = studio_jobs.get(job_id)
        if not job or job["state"] in studio_jobs.ENDED:
            break
        now, want = job["state"], state
        replan = (now, want) in (("proposed", "planning"), ("needs_input", "planning"))
        if want == now or (not replan and want in CREATE_ORDER and now in CREATE_ORDER and CREATE_ORDER.index(want) <= CREATE_ORDER.index(now)):
            continue
        _move(job_id, want, **({"verified": True, **kw} if i == len(states) - 1 else {"verified": True}))
    return studio_jobs.get(job_id)


def created(job_id: str, project_id: str) -> None:
    """The draft's project exists: the job now belongs to it as well (its drawer line follows the project)."""
    try:
        with studio_jobs._lock:
            jobs = studio_jobs._load()
            if job_id in jobs:
                jobs[job_id]["draft_of"] = jobs[job_id]["project_id"]
                jobs[job_id]["video_id"] = project_id
                studio_jobs._save(jobs)
    except OSError as error:
        log.warning("studio job %s could not be linked to its project: %s", job_id, error)


# -- restart -------------------------------------------------------------------------------------------------------------

def interrupt_on_start(now: float | None = None) -> list[str]:
    """At the backend's start no job of this process can still be running, so every live job (not one waiting for the
    person) is interrupted now, keeping its last verified step, without waiting for its lease to run out. In every
    account: each has its own jobs."""
    import time
    from core import accounts
    late = (time.time() if now is None else now) + studio_jobs.LEASE_SECONDS + 1
    hit = []
    for account_id in accounts.all_accounts():
        try:
            with accounts.as_account(account_id):
                if on():
                    hit += studio_jobs.reconcile(now=late)
        except Exception:
            log.exception("studio jobs: the start could not settle one account's jobs")
    return hit
