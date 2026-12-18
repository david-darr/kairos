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
