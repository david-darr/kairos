"""Run timelines (roadmap phase 8, 2026-10-06; spec: the vault note
"Operations - Phase 8 (Build Spec)"): every model run JARVIS made - a chat
turn, a task, card, goal, helper or agent run - and what it did, step by
step (core/runs.py, the session store's `runs` and `run_events`).

A run's steps quote what tools were given and returned.
"""
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException

from core import helpers, quiet_steps, runs, session_manager_store as store
from core.middleware import require_user

router = APIRouter(prefix="/api/runs", tags=["runs"])


def _label(run: dict) -> str:
    """What a person would call the work: the chat's title, the task's name."""
    if run.get("session_id"):
        session = store.get_session_header(run["session_id"])
        if session:
            return session[0].get("title") or "Untitled chat"
    if run.get("task_id"):
        from services.task_service import task_service
        task = task_service.get_task(run["task_id"])
        if task:
            return task["name"]
    if run.get("agent_id"):
        from services.agent_service import agent_service
        agent = agent_service.get(run["agent_id"])
        if agent:
            return agent["name"]
    return ""


def _hidden(run: dict) -> bool:
    """A helper's run whose chat is in Recently deleted goes out of sight with it (the store leaves out the chat's own)."""
    return bool(not run.get("session_id") and run.get("parent_id") and store.run_of_trashed_chat(run["id"]))


@router.get("")
async def list_runs(session_id: Optional[str] = None, task_id: Optional[str] = None, agent_id: Optional[str] = None,
                    outcome: Optional[str] = None, limit: int = 100, steps: bool = False,
                    turns: bool = False, user: str = Depends(require_user)) -> list[dict]:
    """`steps` (one chat's runs only) adds each run's kept steps, as GET /{run_id} gives them: a Forge chat's
    transcript read every run one request at a time when it opened (33 requests for a 66-message chat). `turns`: chats'
    own turns only, so "Last turn" is found behind any amount of side work."""
    if outcome and outcome not in ("finished", "failed", "stopped"):
        raise HTTPException(status_code=400, detail="outcome is finished, failed or stopped")
    with_steps = steps and bool(session_id)
    return [{**run, "label": _label(run), "tokens_per_second": runs.tokens_per_second(run),
             **({"steps": quiet_steps.visible(store.run_events(run["id"]))} if with_steps else {})}
            for run in store.find_runs(session_id=session_id, task_id=task_id, agent_id=agent_id, outcome=outcome,
                                       limit=limit, turns=turns) if not _hidden(run)]


@router.get("/{run_id}")
async def get_run(run_id: str, user: str = Depends(require_user)) -> dict:
    """One run: its row, its steps, and what hangs off it - the run that
    started it, the runs it started, its helpers, and for a task its
    delivery."""
    run = store.get_run(run_id)
    if run is None or _hidden(run):
        raise HTTPException(status_code=404, detail="run not found")
    attempts = store.run_attempts(run_id)
    detail = {**run, "label": _label(run), "tokens_per_second": runs.tokens_per_second(run),
              "steps": quiet_steps.visible(store.run_events(run_id)),   # a chat opens its steps from here
              # 2.4.0: one row per provider call. Known when there are rows, or the run (recorded since 2.4.0) says
              # its usage is complete. A run from before 2.4.0, one cut short, or one whose provider sent no usage
              # has none: unknown (attempts_known false), never "made no calls".
              "attempts": attempts,
              "attempts_known": bool(attempts) or (run.get("root_id") is not None and run.get("usage_complete") == 1),
              "parent": None, "children": store.find_runs(parent_id=run_id, limit=50),
              "helpers": [{k: h[k] for k in ("id", "goal", "status", "tokens", "error")}
                          for h in helpers.batch_rows_for_run(run_id)],
              "task_run": None}
    if run.get("parent_id"):
        parent = store.get_run(run["parent_id"])
        detail["parent"] = parent and {**parent, "label": _label(parent)}
    if run.get("task_id"):
        from services.task_service import task_service
        record = next((r for r in task_service.list_runs(run["task_id"]) if r.get("run_id") == run_id), None)
        if record:
            detail["task_run"] = {k: record.get(k) for k in ("outcome", "delivered", "delivery", "late_seconds", "source")}
    return detail
