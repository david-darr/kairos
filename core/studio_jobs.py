"""Studio's job drawer: every long piece of work as one durable job with a typed state (2.4.0 Studio F, host feature
`studio_jobs`, off).

A job is acknowledged with its id before any long work starts. Two kinds, each its own state machine:

- create: queued -> preparing -> planning -> (needs_input | proposed) -> applying -> ready; failed and cancelled from
  any live state. A decision the person has to make (needs_input, proposed) is a state of its own, never a spinner.
- render: queued -> workprint -> checking -> ready; failed, cancelled and interrupted.

Each job keeps its project, the revision it expects, its current step, a lease (holder and until), artifact
references, typed error classes and step timings; no prompts, signed links, tokens, frames or transcripts. A
transition that the machine does not allow is refused (ValueError), and a job that has ended never moves again. On a
host restart `reconcile()` marks every live job whose lease ran out as interrupted, keeping its last verified step, so
the person can resume from there; nothing is re-run on its own and no provider is paid twice. `retry()` makes a new
job naming the one it repeats and says whether it costs a provider call. `eta()` gives a range measured from this
account's own finished jobs of the same kind and mode, or none when there are fewer than three.

Kept per account (<account folder>/studio/jobs.json), the last KEEP jobs.
"""
from __future__ import annotations

import os
import statistics
import threading
import time
import uuid
from typing import Optional

from core.atomic_io import read_json, write_json_atomic

FEATURE = "studio_jobs"
KEEP = 300
LEASE_SECONDS = 120
ERROR_CLASSES = ("provider", "render", "validation", "conflict", "storage", "cancelled", "interrupted", "unknown")
FLOWS = {
    "create": {"queued": ("preparing",), "preparing": ("planning",), "planning": ("needs_input", "proposed"),
               "needs_input": ("planning",), "proposed": ("applying", "planning"), "applying": ("ready",)},
    "render": {"queued": ("workprint",), "workprint": ("checking",), "checking": ("ready",)},
}
ENDED = ("ready", "failed", "cancelled", "interrupted")
WAITING = ("needs_input", "proposed")   # the person's turn: no lease, never interrupted by a restart
_lock = threading.Lock()


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _path() -> str:
    from core import accounts
    return os.path.join(accounts.account_dir(), "studio", "jobs.json")


def _load() -> dict:
    data = read_json(_path(), {})
    return data if isinstance(data, dict) else {}


def _save(jobs: dict) -> None:
    if len(jobs) > KEEP:
        for old in sorted(jobs, key=lambda k: jobs[k].get("created_at") or 0)[:len(jobs) - KEEP]:
            jobs.pop(old)
    os.makedirs(os.path.dirname(_path()), exist_ok=True)
    write_json_atomic(_path(), jobs)


def start(kind: str, project_id: str, *, expected_revision=None, mode: str = "", aspect: str = "", holder: str = "",
          repeats: Optional[str] = None, now: Optional[float] = None) -> dict:
    """Acknowledge a job: its id comes back before the work begins."""
    if kind not in FLOWS:
        raise ValueError("Unknown job kind")
    now = time.time() if now is None else now
    job = {"id": "job_" + uuid.uuid4().hex[:16], "kind": kind, "project_id": str(project_id)[:80],
           "expected_revision": expected_revision, "mode": str(mode)[:20], "aspect": str(aspect)[:10],
           "state": "queued", "step": "queued", "last_verified": None, "lease": {"holder": holder, "until": now + LEASE_SECONDS},
           "artifacts": [], "error": None, "repeats": repeats, "created_at": now, "updated_at": now,
           "timings": [{"state": "queued", "at": now}]}
    with _lock:
        jobs = _load()
        jobs[job["id"]] = job
        _save(jobs)
    return dict(job)


def move(job_id: str, state: str, *, verified: bool = False, artifact: Optional[dict] = None,
         error: Optional[str] = None, error_class: str = "unknown", holder: str = "", now: Optional[float] = None) -> dict:
    """One step of the machine. failed and cancelled are allowed from any live state."""
    now = time.time() if now is None else now
    with _lock:
        jobs = _load()
        job = jobs.get(job_id)
        if job is None:
            raise KeyError(job_id)
        if job["state"] in ENDED:
            raise ValueError(f"The job already ended ({job['state']}).")
        allowed = FLOWS[job["kind"]].get(job["state"], ()) + ("failed", "cancelled")
        if state not in allowed:
            raise ValueError(f"A {job['kind']} job cannot go from {job['state']} to {state}.")
        if verified:
            job["last_verified"] = job["state"]
        job.update(state=state, step=state, updated_at=now,
                   lease=None if state in ENDED + WAITING else {"holder": holder, "until": now + LEASE_SECONDS})
        if artifact:
            job["artifacts"].append({k: artifact.get(k) for k in ("kind", "path", "digest", "bytes", "revision")})
        if state in ("failed", "cancelled"):
            job["error"] = {"class": error_class if error_class in ERROR_CLASSES else "unknown",
                            "detail": (error or "")[:300]}
        job["timings"].append({"state": state, "at": now})
        _save(jobs)
        return dict(job)


# -- cancel (2.4.0 audit gaps, host feature studio_cancel) -------------------------------------------------------------
# What a worker registers to be stopped when its job is cancelled (in memory: a restart has no worker left to stop).
_cancellers: dict = {}


def register_canceller(job_id: str, stop) -> None:
    """`stop()` is called once if the job is cancelled while live: it should stop the work that has not finished."""
    _cancellers[job_id] = stop


def cancel(job_id: str, *, now: Optional[float] = None) -> dict:
    """Stop a job that has not ended (live, or waiting for the person): it is recorded as cancelled, its registered
    worker is told to stop, and a result that arrives later is never applied (`settle` drops it). KeyError for an unknown
    job; ValueError for one that already ended."""
    job = move(job_id, "cancelled", error="Stopped by the person.", error_class="cancelled", now=now)
    stop = _cancellers.pop(job_id, None)
    if stop is not None:
        try:
            stop()
        except Exception:          # a worker that cannot be told still cannot change the job: it has ended
            pass
    return job


def settle(job_id: str, state: str, **kwargs) -> Optional[dict]:
    """A worker's move, for a result that may arrive late: when the job already ended (cancelled, failed, interrupted)
    nothing is applied and None comes back; otherwise the move as `move` makes it."""
    try:
        done = move(job_id, state, **kwargs)
    except ValueError as error:
        if "already ended" in str(error):
            return None
        raise
    if state in ENDED:
        _cancellers.pop(job_id, None)
    return done


def renew(job_id: str, holder: str = "", now: Optional[float] = None) -> bool:
    now = time.time() if now is None else now
    with _lock:
        jobs = _load()
        job = jobs.get(job_id)
        if not job or job["state"] in ENDED + WAITING:
            return False
        job["lease"] = {"holder": holder, "until": now + LEASE_SECONDS}
        _save(jobs)
        return True


def reconcile(now: Optional[float] = None) -> list[str]:
    """At start: live jobs whose lease ran out are interrupted, keeping their last verified step."""
    now = time.time() if now is None else now
    hit = []
    with _lock:
        jobs = _load()
        for job in jobs.values():
            if job["state"] in ENDED + WAITING:
                continue
            if (job.get("lease") or {}).get("until", 0) <= now:
                job.update(state="interrupted", lease=None, updated_at=now,
                           error={"class": "interrupted", "detail": f"stopped at {job['step']}"})
                job["timings"].append({"state": "interrupted", "at": now})
                hit.append(job["id"])
        if hit:
            _save(jobs)
    return hit


def retry(job_id: str, *, now: Optional[float] = None) -> dict:
    """A new job repeating an ended one; says whether it spends a provider call again."""
    old = get(job_id)
    if old is None:
        raise KeyError(job_id)
    if old["state"] not in ("failed", "cancelled", "interrupted"):
        raise ValueError("Only a job that failed, was cancelled or was interrupted can be retried.")
    job = start(old["kind"], old["project_id"], expected_revision=old.get("expected_revision"), mode=old["mode"],
                aspect=old["aspect"], repeats=old["id"], now=now)
    return {**job, "costs_provider_call": old["kind"] == "create" and old.get("last_verified") in (None, "queued", "preparing", "planning"),
            "resume_from": old.get("last_verified")}


def get(job_id: str) -> Optional[dict]:
    job = _load().get(job_id)
    return dict(job) if job else None


def drawer(project_id: Optional[str] = None) -> list[dict]:
    """What the job drawer lists: live and waiting jobs first, then the latest ended ones."""
    jobs = [j for j in _load().values() if project_id is None or j["project_id"] == project_id]
    jobs.sort(key=lambda j: (j["state"] in ENDED, -(j.get("updated_at") or 0)))
    out = []
    for job in jobs[:50]:
        started = job["created_at"]
        ended = job["updated_at"] if job["state"] in ENDED else None
        out.append({**job, "elapsed": round((ended or time.time()) - started, 1), "eta": eta(job["kind"], job["mode"])})
    return out


def eta(kind: str, mode: str = "") -> Optional[dict]:
    """A measured range (p25 to p75 seconds) of this account's finished jobs of this kind and mode."""
    done = [j["updated_at"] - j["created_at"] for j in _load().values()
            if j["kind"] == kind and j["mode"] == mode and j["state"] == "ready"]
    if len(done) < 3:
        return None
    q = statistics.quantiles(done, n=4)
    return {"low": round(q[0], 1), "high": round(q[2], 1), "from": len(done)}
