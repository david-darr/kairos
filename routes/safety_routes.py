"""Settings > Safety (field-report list, item 41, 2026-12-02): the kill switch and the blocked-recipient list
(core/safety_controls.py). The caller's own account by default; "all" (every account on this install) is an admin's.

    GET  /api/safety                    both switches, both lists, and whether the caller may change "all"
    POST /api/safety/kill-switch        {on, scope}
    PUT  /api/safety/blocked            {entries, scope}
"""
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from core import safety_controls
from core.auth import auth_manager
from core.middleware import require_user

router = APIRouter(prefix="/api/safety", tags=["safety"])


class SwitchBody(BaseModel):
    on: bool
    scope: Literal["account", "all"] = "account"


class BlockedBody(BaseModel):
    entries: list[str] = Field(default_factory=list, max_length=safety_controls.MAX_ENTRIES)
    scope: Literal["account", "all"] = "account"


def _is_admin(user: str) -> bool:
    try:
        return bool(auth_manager.is_admin(user))
    except Exception:
        return False


def _check_scope(scope: str, user: str) -> None:
    if scope == "all" and not _is_admin(user):
        raise HTTPException(403, "Only an admin changes the setting for every account.")


def view(user: str) -> dict:
    state = safety_controls.halt_state(user)
    lists = safety_controls.blocked_lists(user)
    return {"kill_switch": state["account"] or {"on": False}, "all_accounts": state["all"] or {"on": False},
            "held": safety_controls.halted(user), "blocked": lists["account"], "blocked_all": lists["all"],
            "is_admin": _is_admin(user)}


@router.get("")
async def get_safety(user: str = Depends(require_user)) -> dict:
    return view(user)


@router.post("/kill-switch")
async def kill_switch(body: SwitchBody, user: str = Depends(require_user)) -> dict:
    _check_scope(body.scope, user)
    try:
        result = safety_controls.set_halt(body.on, scope=body.scope, by=user)
    except safety_controls.SafetyFileBusy as problem:   # a locked file: the plain message, not a bare 500
        raise HTTPException(503, str(problem))
    return {**view(user), "stopped": result.get("stopped", 0), "denied": result.get("denied", 0)}


@router.put("/blocked")
async def save_blocked(body: BlockedBody, user: str = Depends(require_user)) -> dict:
    _check_scope(body.scope, user)
    try:
        safety_controls.set_blocked(body.entries, scope=body.scope, by=user)
    except safety_controls.SafetyFileBusy as problem:
        raise HTTPException(503, str(problem))
    except ValueError as problem:
        raise HTTPException(400, str(problem))
    return view(user)


# -- send safety (2.4.0 field reports 7 to 25; core/send_rules.py and the services behind it) -------------------
#
#     GET  /api/safety/send-rules              the owner's send settings and which features are on
#     PUT  /api/safety/send-rules              {per_person, per_bot, quiet_start, quiet_end, ai_check, recent_check, money_check,
#                                                new_person_check, prove_sends, ai_words,
#                                               preferred_name, other_names, only_these, deferred}
#     GET  /api/safety/send-queue              the morning queue;  POST .../approve {items:[{id,hash}]};  POST .../reject
#                                              {ids};  PUT .../{id} {to, cc, subject, body}
#     GET  /api/safety/actions                 the shared action record;  PUT/DELETE /api/safety/actions/{id}
#     GET  /api/safety/people                  contacts with pronouns and role;  PUT .../people {name, pronouns, role}
#
# Only the signed-in owner changes any of it (require_user); no model tool reaches these.

from core import host_features, send_rules  # noqa: E402


def _need(flag: str) -> None:
    if not host_features.enabled(flag):
        raise HTTPException(404, "This is not turned on.")


class SendRulesBody(BaseModel):
    per_person: int | None = None
    per_bot: int | None = None
    quiet_start: str | None = None
    quiet_end: str | None = None
    ai_check: bool | None = None
    recent_check: bool | None = None
    money_check: bool | None = None
    new_person_check: bool | None = None
    prove_sends: bool | None = None
    ai_words: list[str] | None = None
    preferred_name: str | None = None
    other_names: list[str] | None = None
    only_these: dict | None = None
    deferred: list[dict] | None = None


class QueueApproveBody(BaseModel):
    items: list[dict] = Field(default_factory=list, max_length=100)


class QueueRejectBody(BaseModel):
    ids: list[str] = Field(default_factory=list, max_length=100)


class QueueEditBody(BaseModel):
    to: str | None = None
    cc: str | None = None
    subject: str | None = None
    body: str | None = None


class ActionBody(BaseModel):
    kind: str | None = None
    what: str | None = None


class PersonBody(BaseModel):
    name: str
    pronouns: str = ""
    role: str = ""


def _features() -> dict:
    names = (*send_rules.FLAGS, "send_guard", "send_guard_block", "email_reply_checks", "action_record", "morning_send_queue", "contact_pronouns",
             "connector_tool_hold", "deferred_by_request")
    return {name: host_features.enabled(name) for name in dict.fromkeys(names)}


@router.get("/send-rules")
async def get_send_rules(user: str = Depends(require_user)) -> dict:
    features = _features()
    try:
        rules = send_rules.settings(user)
    except send_rules.SettingsUnreadable as problem:
        raise HTTPException(503, f"The send settings could not be read ({problem}). Save them again to repair the file.")
    from services.agent_service import agent_service
    bots = [{"id": a.get("id"), "name": a.get("name")} for a in (agent_service.list_agents())
            if isinstance(a, dict)]
    return {"features": features, "rules": rules, "bots": bots, "any": any(features.values())}


@router.put("/send-rules")
async def put_send_rules(body: SendRulesBody, user: str = Depends(require_user)) -> dict:
    try:
        send_rules.save_settings(body.model_dump(exclude_none=True), user=user)
    except ValueError as problem:
        raise HTTPException(400, str(problem))
    return await get_send_rules(user)


@router.get("/send-queue")
async def get_send_queue(user: str = Depends(require_user)) -> dict:
    _need("morning_send_queue")
    from services import send_queue
    return {"items": send_queue.list_for(user)}


@router.post("/send-queue/approve")
async def approve_send_queue(body: QueueApproveBody, user: str = Depends(require_user)) -> dict:
    _need("morning_send_queue")
    from services import send_queue
    return {**send_queue.approve(user, body.items), "items": send_queue.list_for(user)}


@router.post("/send-queue/reject")
async def reject_send_queue(body: QueueRejectBody, user: str = Depends(require_user)) -> dict:
    _need("morning_send_queue")
    from services import send_queue
    try:
        send_queue.reject(user, body.ids)
    except send_queue.QueueError as problem:
        raise HTTPException(404, str(problem))
    return {"items": send_queue.list_for(user)}


@router.put("/send-queue/{item_id}")
async def edit_send_queue(item_id: str, body: QueueEditBody, user: str = Depends(require_user)) -> dict:
    _need("morning_send_queue")
    from services import send_queue
    try:
        send_queue.edit(user, item_id, body.model_dump(exclude_none=True))
    except send_queue.QueueError as problem:
        raise HTTPException(400, str(problem))
    return {"items": send_queue.list_for(user)}


@router.get("/actions")
async def get_actions(user: str = Depends(require_user)) -> dict:
    _need("action_record")
    from services import action_record
    return {"rows": action_record.list_for(user)[:200], "kinds": list(action_record.KINDS)}


@router.put("/actions/{row_id}")
async def put_action(row_id: str, body: ActionBody, user: str = Depends(require_user)) -> dict:
    _need("action_record")
    from services import action_record
    try:
        action_record.update(user, row_id, body.model_dump(exclude_none=True))
    except KeyError:
        raise HTTPException(404, "That row is not in your record.")
    return await get_actions(user)


@router.delete("/actions/{row_id}")
async def delete_action(row_id: str, user: str = Depends(require_user)) -> dict:
    _need("action_record")
    from services import action_record
    if not action_record.remove(user, row_id):
        raise HTTPException(404, "That row is not in your record.")
    return await get_actions(user)


@router.get("/people")
async def get_people(user: str = Depends(require_user)) -> dict:
    _need("contact_pronouns")
    from core import contacts_store
    return {"people": contacts_store.people()}


@router.put("/people")
async def put_person(body: PersonBody, user: str = Depends(require_user)) -> dict:
    _need("contact_pronouns")
    from core import contacts_store
    try:
        contacts_store.set_details(body.name, body.pronouns, body.role)
    except ValueError as problem:
        raise HTTPException(400, str(problem))
    return {"people": contacts_store.people()}
