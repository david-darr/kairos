"""Task CRUD + manual "run now" and stop + run history and delivery retry —
the Tasks tab."""
import asyncio
import logging
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from core import model_endpoints, older_accounts, outbox, task_scheduler
from core.builtin_tasks import BUILTIN_TASKS, list_builtin_tasks
from core.middleware import require_admin, require_user
from core.auth import auth_manager
from services.task_service import CardMoved, task_service

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/tasks", tags=["tasks"])


def agent_task_is_admins(task_id: str, request: Request) -> None:
    """Directing a bot's tasks was admin-only while every bot ran in Auto and tasks were shared
    (found 2026-10-13). Since multi-account phase 4 every task lives in its owner's account, so a member
    only ever reaches their own bots' tasks, and a bot in an account without machine access is capped at
    "ask" (core/bot_policy.py), so directing it approves nothing by itself. Kept as a no-op dependency so
    the routes' shape stays the same."""
    return None


def task_is_visible(task_id: str, user: str = Depends(require_user)) -> None:
    """One owner check for every route that acts on a task: a member gets 404
    for a task or card that is not theirs. Admins (and the single local user)
    see all. A missing task falls through so the route answers its own 404."""
    task = task_service.get_task(task_id)
    if task is not None and not task_service.visible_to(task, user, auth_manager.is_admin(user)):
        raise HTTPException(status_code=404, detail="task not found")


def _check_channel(channel_id: Optional[str], user: str) -> None:
    """A delivery channel must exist (400) and be one the user may use (403).
    Channels are set up by an admin (their Discord DM, connectors), so only
    an admin, and the single local user, may aim a task at one."""
    if not channel_id:
        return
    from core.channels import registry
    if channel_id not in {c["id"] for c in registry.list_channels()}:
        raise HTTPException(status_code=400, detail="deliver_to_channel must name a channel set up in Settings")
    if not auth_manager.is_admin(user):
        raise HTTPException(status_code=403, detail="only an admin can send task output to a channel")


class CreateTaskRequest(BaseModel):
    name: str
    prompt: str
    schedule_kind: str  # "once" | "interval" | "daily" | "card"
    run_at: Optional[str] = None
    interval_seconds: Optional[int] = None
    deliver_to_channel: Optional[str] = None
    run_time: Optional[str] = None  # "HH:MM" local, for schedule_kind="daily"
    time_zone: Optional[str] = None  # IANA name; omitted means machine-local
    weekdays: Optional[list[int]] = None  # daily only, Monday=0 through Sunday=6
    # Cards (the work board): see services/task_service.py.
    depends_on: Optional[list[str]] = None
    status: Optional[str] = None  # a new card: "backlog" (default) or "ready"
    endpoint_id: Optional[str] = None  # any task: the model it runs on


class UpdateTaskRequest(BaseModel):
    name: Optional[str] = None
    prompt: Optional[str] = None
    enabled: Optional[bool] = None
    deliver_to_channel: Optional[str] = None
    depends_on: Optional[list[str]] = None
    endpoint_id: Optional[str] = None
    time_zone: Optional[str] = None
    weekdays: Optional[list[int]] = None
    # The Claude connectors (claude.ai Gmail, say) a plain task may use; none by default (core/brain.py, field report item 41).
    allowed_connectors: Optional[list[str]] = None
    # "Allowed connectors run unattended" (host feature task_connectors_unattended): tools set to Allowed in Settings >
    # Connectors run in this plain task without asking; sends and deletes still ask.
    connectors_run_unattended: Optional[bool] = None
    # The tools or connectors this task needs (host feature task_declared_tools): a missing one fails the run and alerts.
    needs: Optional[list[str]] = None


class CardStatusRequest(BaseModel):
    status: str
    note: Optional[str] = None
    # Optional (2.4.0): the status the person saw. When the card has moved since, the move is refused with 409, so
    # two devices deciding the same review cannot both win. Old clients send nothing and behave as before.
    expect_status: Optional[str] = Field(None, max_length=16)


def _check_endpoint(endpoint_id: Optional[str]) -> None:
    if endpoint_id and model_endpoints.get_endpoint(endpoint_id) is None:
        raise HTTPException(status_code=400, detail="endpoint_id must name a model added in Settings")


@router.get("")
async def list_tasks(user: str = Depends(require_user)) -> list[dict]:
    from services.routine_access import task_for_person
    return [task_for_person(task, user) for task in task_service.list_tasks() if task_service.visible_to(task, user, auth_manager.is_admin(user))]


# Built-in premade tasks (David's ask 2026-08-31, matching Odysseus's
# builtin action registry) — registered BEFORE /{task_id} so "builtin"
# isn't swallowed by the dynamic task_id route.
@router.get("/builtin")
async def get_builtin_tasks(user: str = Depends(require_user)) -> list[dict]:
    from services.routine_access import task_for_person
    by_action = {t["builtin_action"]: task_for_person(t, user) for t in task_service.list_tasks()
                 if t.get("builtin_action") and task_service.visible_to(t, user, auth_manager.is_admin(user))}
    return [
        {**b, "enabled": bool(by_action.get(b["action_id"], {}).get("enabled")),
         # Paused by Kairos, and for what (services/routine_access.py): the library says it as the list on the same page does.
         "access_paused": bool(by_action.get(b["action_id"], {}).get("access_paused")),
         "access_check": by_action.get(b["action_id"], {}).get("access_check"),
         "task_id": by_action.get(b["action_id"], {}).get("id"),
         "deliver_to_channel": by_action.get(b["action_id"], {}).get("deliver_to_channel")}
        for b in list_builtin_tasks()
    ]


class EnableBuiltinRequest(BaseModel):
    deliver_to_channel: Optional[str] = None


@router.post("/builtin/{action_id}/enable")
async def enable_builtin_task(action_id: str, body: Optional[EnableBuiltinRequest] = None, user: str = Depends(require_user)) -> dict:
    if action_id not in BUILTIN_TASKS:
        raise HTTPException(status_code=404, detail="unknown built-in task")
    _check_channel(body.deliver_to_channel if body else None, user)
    existing = next((t for t in task_service.list_tasks() if t.get("builtin_action") == action_id), None)
    task = task_service.update_task(existing["id"], enabled=True) if existing else _make_builtin(action_id, body)
    # Asked now, as the list's Turn on does, and not first at its next run.
    from services import routine_access
    if routine_access.on_enable(task["id"]) is not None:
        task = routine_access.task_for_person(task_service.get_task(task["id"]) or task, user)
    return task


def _make_builtin(action_id: str, body: Optional[EnableBuiltinRequest]) -> dict:
    defn = BUILTIN_TASKS[action_id]
    # A built-in with a default_daily_time wants a wall-clock slot, not a
    # drifting 24h interval — the Daily Brief is only a "daily brief" if it
    # lands in the morning (David, 2026-09-04).
    daily_time = defn.get("default_daily_time")
    if daily_time:
        return task_service.create_task(
            name=defn["label"],
            prompt=f"(built-in: {defn['label']})",
            schedule_kind="daily",
            run_time=daily_time,
            builtin_action=action_id,
            deliver_to_channel=(body.deliver_to_channel if body else None),
        )
    return task_service.create_task(
        name=defn["label"],
        prompt=f"(built-in: {defn['label']})",
        schedule_kind="interval",
        interval_seconds=defn["default_interval_seconds"],
        builtin_action=action_id,
        deliver_to_channel=(body.deliver_to_channel if body else None),
    )


@router.get("/{task_id}")
async def get_task(task_id: str, user: str = Depends(require_user)) -> dict:
    task = task_service.get_task(task_id)
    if task is None or not task_service.visible_to(task, user, auth_manager.is_admin(user)):
        raise HTTPException(status_code=404, detail="task not found")
    return task


@router.post("")
async def create_task(body: CreateTaskRequest, user: str = Depends(require_user)) -> dict:
    _check_endpoint(body.endpoint_id)
    _check_channel(body.deliver_to_channel, user)
    try:
        return task_service.create_task(
            body.name, body.prompt, body.schedule_kind, body.run_at, body.interval_seconds,
            deliver_to_channel=body.deliver_to_channel, run_time=body.run_time,
            depends_on=body.depends_on, status=body.status, endpoint_id=body.endpoint_id,
            time_zone=body.time_zone, weekdays=body.weekdays, owner_user=user, as_person=True,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.patch("/{task_id}")
async def update_task(task_id: str, body: UpdateTaskRequest, user: str = Depends(require_user), _own: None = Depends(task_is_visible), _: None = Depends(agent_task_is_admins)) -> dict:
    fields = {k: v for k, v in body.model_dump().items() if v is not None}
    # Explicit null restores the machine zone / every day; an omitted field
    # leaves a live schedule alone (Agents 2.0 phase 2-i, 2026-10-13).
    for key in ("time_zone", "weekdays"):
        if key in body.model_fields_set:
            fields[key] = getattr(body, key)
    _check_endpoint(fields.get("endpoint_id"))
    # Re-sending a channel the task already has (even a since-removed one) is not a change.
    if fields.get("deliver_to_channel") != (task_service.get_task(task_id) or {}).get("deliver_to_channel"):
        _check_channel(fields.get("deliver_to_channel"), user)
    try:
        existing = task_service.get_task(task_id)
        if existing and existing.get("agent_id"):
            task_service.bind_owner(task_id, user)
        # The person's own edit of the instructions (as_person is a keyword of its own, never part of fields).
        updated = task_service.update_task(task_id, as_person=True, **fields)
        if fields.get("enabled") is True:
            from services import routine_access
            if routine_access.on_enable(task_id) is not None:   # what it cannot reach (routine_access_check)
                updated = routine_access.task_for_person(task_service.get_task(task_id) or updated, user)
        elif "endpoint_id" in fields:
            from services import routine_access
            if routine_access.waiting(task_id):     # another model may be what it waited for: looked at now, not at the next sweep
                routine_access.check_again(task_id)
                updated = routine_access.task_for_person(task_service.get_task(task_id) or updated, user)
        return updated
    except KeyError:
        raise HTTPException(status_code=404, detail="task not found")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/{task_id}/status")
async def set_card_status(task_id: str, body: CardStatusRequest, user: str = Depends(require_user), _own: None = Depends(task_is_visible), _: None = Depends(agent_task_is_admins)) -> dict:
    """Move a card on the work board. Review -> Ready with a note is
    "request changes"; Review -> Done is approval; Blocked -> Ready retries."""
    from services import bot_room_review
    try:
        return bot_room_review.move_card(task_id, body.status, note=body.note, by=user, expect=body.expect_status)
    except bot_room_review.Refused as e:
        raise HTTPException(status_code=e.status, detail=str(e))
    except CardMoved as e:
        raise HTTPException(status_code=409, detail={"message": str(e), "status": e.now})
    except KeyError:
        raise HTTPException(status_code=404, detail="card not found")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.delete("/{task_id}")
async def delete_task(task_id: str, user: str = Depends(require_user), _own: None = Depends(task_is_visible), _: None = Depends(agent_task_is_admins)) -> dict:
    if task_service.get_task(task_id) is None:  # not this account's (Multi-Account group 5), or gone
        raise HTTPException(status_code=404, detail="task not found")
    task_service.delete_task(task_id)
    return {"ok": True}


# Runs started by an answer-at-once Run now (Cloudflare plan U4): held here so nothing drops them mid-run.
_async_runs: set = set()
ASYNC_START_SECONDS = 3.0      # how long an answer-at-once Run now waits for the run's record before answering


def _wants_async(request: Request) -> bool:
    """`Prefer: respond-async` (RFC 7240): answer 202 as soon as the run has started instead of when it ends. A
    Cloudflare address gives up on an answer after about 125 s; the iPhone asks for this and checks the run itself."""
    return request is not None and any(part.strip().lower() == "respond-async" for part in request.headers.get("prefer", "").split(","))


@router.post("/{task_id}/run")
async def run_task_now(task_id: str, request: Request = None, user: str = Depends(require_user), _own: None = Depends(task_is_visible), _: None = Depends(agent_task_is_admins)):
    task = task_service.get_task(task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="task not found")
    from services.agent_service import AdmissionDenied
    if task["schedule_kind"] == "card" and task_service.next_card(card_id=task_id) is None:
        raise HTTPException(status_code=409, detail="this card is running, finished, or still waiting on other cards")
    if _wants_async(request):
        return await _run_now_async(task, AdmissionDenied, user)
    try:
        started = await task_scheduler.start_run(task, "manual")
    except AdmissionDenied as exc:
        raise HTTPException(status_code=409, detail=f"Not run: {exc}.")
    if not started:
        reason = ("this card is running, finished, or still waiting on other cards"
                  if task["schedule_kind"] == "card" else "this task is already running")
        raise HTTPException(status_code=409, detail=reason)
    # Its message, if any, goes out now, so the answer can say whether it landed.
    await outbox.send_due()
    runs = task_service.list_runs(task_id)
    return older_accounts.shown_to(user, task, runs[0]) if runs else {"ok": True}


async def _run_now_async(task: dict, AdmissionDenied, user: str) -> JSONResponse:
    """Start the run and answer 202 with its record (its `id` and `outcome` "running" or "queued") once it has one;
    the run goes on after the answer. The refusals Run now gives (already running, admission) come back as before."""
    if task_scheduler.run_in_progress(task["id"]):
        raise HTTPException(status_code=409, detail="this card is running, finished, or still waiting on other cards"
                            if task["schedule_kind"] == "card" else "this task is already running")
    before = {r["id"] for r in task_service.list_runs(task["id"])}
    work = asyncio.create_task(task_scheduler.start_run(task, "manual"))
    _async_runs.add(work)                      # held from the start: a request cut off mid-wait does not drop it
    work.add_done_callback(_async_runs.discard)
    deadline = asyncio.get_running_loop().time() + ASYNC_START_SECONDS   # admission is quick; a queued run says so
    record = None
    while asyncio.get_running_loop().time() < deadline:
        if work.done():
            break
        live = task_service.get_task(task["id"]) or {}
        record = next((r for r in task_service.list_runs(task["id"]) if r["id"] == live.get("active_run_id")), None)
        if record is not None:
            break
        await asyncio.sleep(0.02)
    if work.done():
        try:
            started = work.result()
        except AdmissionDenied as exc:
            raise HTTPException(status_code=409, detail=f"Not run: {exc}.")
        if not started:
            raise HTTPException(status_code=409, detail="this card is running, finished, or still waiting on other cards"
                                if task["schedule_kind"] == "card" else "this task is already running")
        await outbox.send_due()
        record = next((r for r in task_service.list_runs(task["id"]) if r["id"] not in before), None)
        return JSONResponse(older_accounts.shown_to(user, task, record) if record else {"ok": True}, status_code=200)   # it ended already: the same answer as before

    async def finish():
        try:
            if await work:
                await outbox.send_due()
        except Exception:
            logger.exception("run now in the background failed task=%s", task["id"])
    follow = asyncio.create_task(finish())
    _async_runs.add(follow)
    follow.add_done_callback(_async_runs.discard)
    return JSONResponse(record or {"id": None, "task_id": task["id"], "outcome": "running"}, status_code=202)


@router.post("/{task_id}/retry/cancel")
async def cancel_task_retry(task_id: str, user: str = Depends(require_user), _own: None = Depends(task_is_visible)) -> dict:
    """The Automation sheet's Don't retry (services/task_recovery.py, host feature task_run_recovery)."""
    from core import host_features
    from services import task_recovery
    if not host_features.enabled(task_recovery.FEATURE):
        raise HTTPException(status_code=404, detail="not available")
    if task_service.get_task(task_id) is None:
        raise HTTPException(status_code=404, detail="task not found")
    return {"cancelled": task_recovery.cancel_retry(task_id)}


@router.post("/{task_id}/access-check")
async def check_task_access_again(task_id: str, user: str = Depends(require_user),
                                  _own: None = Depends(task_is_visible)) -> dict:
    """The routine sheet's Check again: a paused routine whose problems are fixed turns back on
    (services/routine_access.py, host feature routine_access_check)."""
    from services import routine_access
    result = routine_access.check_again(task_id)
    if result is None:      # gone, or the check is off and nothing waits
        raise HTTPException(status_code=404, detail="not available")
    task = task_service.get_task(task_id)
    return {**routine_access.for_person(task, result, user), "task": routine_access.task_for_person(task, user)}


@router.post("/{task_id}/allow-key")
async def allow_key(task_id: str, user: str = Depends(require_user), _own: None = Depends(task_is_visible),
                    _: None = Depends(agent_task_is_admins)) -> dict:
    """The person's yes to an API key that work without a model of its own would run on by itself (services/key_consent.py)."""
    from services import routine_access
    result = routine_access.allow_key(task_id)
    if result is None:
        raise HTTPException(status_code=404, detail="task not found")
    return {**result, "task": task_service.get_task(task_id)}


@router.post("/{task_id}/stop")
async def stop_task(task_id: str, user: str = Depends(require_user), _own: None = Depends(task_is_visible), _: None = Depends(agent_task_is_admins)) -> dict:
    """Stop a running task, card or goal (roadmap phase 4). The run is
    recorded as stopped; a stopped card goes to Blocked."""
    if task_service.get_task(task_id) is None:
        raise HTTPException(status_code=404, detail="task not found")
    from core import bot_routine_runner
    bot_routine_runner.note_stop(task_id, "user")   # a person pressed Stop: a resumed run's answer is spent
    if not task_scheduler.stop_run(task_id):
        bot_routine_runner._stop_reasons.pop((task_service.get_task(task_id) or {}).get("active_run_id"), None)
        raise HTTPException(status_code=409, detail="this is not running")
    return {"ok": True}


@router.post("/deliveries/{delivery_id}/retry")
async def retry_delivery(delivery_id: str, user: str = Depends(require_user)) -> dict:
    """Send a failed or unknown channel message again (core/outbox.py)."""
    try:
        outbox.retry(delivery_id)
    except KeyError:
        raise HTTPException(status_code=404, detail="no such delivery")
    except ValueError as e:
        raise HTTPException(status_code=409, detail=str(e))
    await outbox.send_due()
    return outbox.public(outbox.get(delivery_id))


@router.get("/{task_id}/runs")
async def list_task_runs(task_id: str, user: str = Depends(require_user)) -> list[dict]:
    task = task_service.get_task(task_id)
    if task is None or not task_service.visible_to(task, user, auth_manager.is_admin(user)):
        raise HTTPException(status_code=404, detail="task not found")
    return [older_accounts.shown_to(user, task, run) for run in task_service.list_runs(task_id)]


# Bots routines (phase 3 unit U2): its routes carry their complete
# `/api/bot-...` paths, so adding them here mounts them with this router and
# nothing nests under `/api/tasks`.
from routes import bot_routine_routes  # noqa: E402

router.routes.extend(bot_routine_routes.router.routes)
