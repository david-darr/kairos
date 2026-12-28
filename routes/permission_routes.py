"""Answering, listing and revoking permission requests.

Answering is a normal user action - it is the person's own prompt. So is
revoking a saved rule: rules are kept per account (Multi-Account group 5), so a
person only ever sees and revokes their own.

There is no route that creates a rule directly. A grant only ever comes from
answering a real request, so nothing can be granted that was never asked for.
"""
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from fastapi.responses import JSONResponse

from core import accounts, approval_confirm, cli_access, permissions, phone_devices
from core.middleware import phone_device, require_forge_unlock_here, require_user
from services import chat_live

router = APIRouter(prefix="/api/permissions", tags=["permissions"])


class Answer(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    choice: Annotated[str, Field(min_length=1, max_length=40)]
    # The one-time code a paired device sends back to confirm a standing approval (core/approval_confirm.py).
    confirm: str | None = Field(default=None, max_length=32)


@router.get("")
async def list_permissions(user: str = Depends(require_user)) -> dict:
    from core.auth import auth_manager
    rules, audit = permissions.list_rules(), permissions.audit()
    # The audit says who ran which command, path or URL: a member sees only
    # their own grants and entries, an admin the whole install.
    if not auth_manager.is_admin(user):
        rules = [rule for rule in rules if rule.get("granted_by") == user]
        audit = [entry for entry in audit if entry.get("by") == user]
    return {"rules": rules, "audit": audit[-50:]}


@router.post("/{request_id}/answer")
async def answer(request_id: str, body: Answer, request: Request, user: str = Depends(require_user)):
    # A request id is server-made and lives only while something is waiting on
    # it, so a stale or invented id answers nothing.
    pending = permissions.pending_request(request_id)
    if pending and pending.surface == cli_access.SURFACE and not cli_access.is_app_window(request):
        # Only the app window approves a terminal. A paired terminal answering
        # this would let one token mint the next (core/cli_access.py).
        raise HTTPException(404, "request not found")
    if pending and pending.tool == "creative_tools" and pending.arguments.get("account_owner") != user:
        raise HTTPException(403, "Only this creative account's owner can approve the request.")
    if pending and pending.background:
        # Work nobody watched asks its owner only (a plain task, a chat's background turn): no other admin answers
        # it (review S3, 2026-12-02).
        if not accounts.same_person(pending.owner, user):
            raise HTTPException(404, "request not found")
    elif pending and pending.surface.startswith("chat:"):
        from services.chat_live import require_session
        if require_session(pending.surface.removeprefix("chat:"), user).get("forge"):
            require_forge_unlock_here(request)   # a Forge session's tool call, on the public address
    elif pending and pending.surface.startswith("chat-app:"):
        from core.auth import auth_manager
        from services import chat_workspace
        try:
            if not auth_manager.is_admin(user):
                raise KeyError("request not found")
            chat_workspace.owned(pending.surface.removeprefix("chat-app:"), user)
        except KeyError as error:
            raise HTTPException(404, "request not found") from error
    elif pending:
        from core.auth import auth_manager
        if not auth_manager.is_admin(user):
            raise HTTPException(404, "request not found")
        if pending.surface.startswith("forge"):
            require_forge_unlock_here(request)   # Forge's git push and merge, its apps (forge-git:, forge-app:)
    behavior = next((c["behavior"] for c in (pending.choices if pending else []) if c["id"] == body.choice), None)
    device = phone_device(request) if pending else None
    scope = next((c.get("scope") for c in (pending.choices if pending else []) if c["id"] == body.choice), None)
    if device is not None and approval_confirm.needs_confirmation(scope):
        # A standing approval from a paired device is sent twice, the second time with the code the first one returned.
        if not approval_confirm.redeem(device["id"], request_id, body.choice, body.confirm):
            code = approval_confirm.issue(device["id"], request_id, body.choice)
            return JSONResponse({"detail": "This approval lasts beyond this one request. Send the same answer again with the "
                                           "confirm code to make it.", "code": "confirm_required", "confirm": code},
                                status_code=428, headers={"Cache-Control": "no-store"})
    if not permissions.answer(request_id, body.choice, user, via="device" if device is not None else None):
        raise HTTPException(409, "That request is no longer waiting for an answer.")
    if behavior:
        permissions._card_settle(request_id, "allowed" if behavior == "allow" else "denied",
                                 "Answered in another window.")
    chat_live.permission_answered(request_id)
    return {"status": "answered"}


class Typed(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str = Field(default="", max_length=4000)


@router.post("/{request_id}/typed")
async def keep_typed(request_id: str, body: Typed, user: str = Depends(require_user)) -> dict:
    """What the person has typed on a waiting card, kept if it expires or parks (host feature card_typed_keep). Only the
    card's own person: a background card's owner, a chat's owner, else an admin. Nothing is answered."""
    pending = permissions.pending_request(request_id)
    missing = HTTPException(404, "request not found")
    if not pending:
        raise missing
    if pending.background:
        if not accounts.same_person(pending.owner, user):
            raise missing
    elif pending.surface.startswith("chat:"):
        from services.chat_live import require_session
        require_session(pending.surface.removeprefix("chat:"), user)
    else:
        from core.auth import auth_manager
        if not auth_manager.is_admin(user):
            raise missing
    if not permissions.save_typed(request_id, body.text):
        raise missing
    return {"status": "kept"}


@router.delete("/{rule_id}")
async def revoke(rule_id: str, user: str = Depends(require_user)) -> dict:
    if not permissions.revoke(rule_id):
        raise HTTPException(404, "No such rule")
    return {"status": "revoked"}


class Response(BaseModel):
    model_config = ConfigDict(extra="forbid")
    answers: dict[str, str | list[str]] | None = None
    skip: bool = False


@router.post("/{request_id}/respond")
async def respond(request_id: str, body: Response, user: str = Depends(require_user), request: Request = None) -> dict:
    from core.auth import SINGLE_USER, auth_manager
    missing = "That question is no longer waiting for an answer."
    pending = permissions.pending_request(request_id)
    if not pending or pending.kind != "question" or not pending.surface.startswith("chat:"):
        raise HTTPException(404, missing)
    if pending.background and not accounts.same_person(pending.owner, user):   # a background turn's question is its owner's (review S3)
        raise HTTPException(404, missing)
    session = chat_live.chat_service.session_manager.get_session(pending.surface.removeprefix("chat:"))
    if not session:
        raise HTTPException(404, missing)
    owner = session.get("owner_user")
    if not accounts.same_person(owner, user) and not (owner is None and (user == SINGLE_USER or auth_manager.is_admin(user))):
        raise HTTPException(404, missing)
    if session.get("forge") and not auth_manager.is_admin(user):
        raise HTTPException(404, missing)
    if session.get("forge") and request is not None:
        require_forge_unlock_here(request)
    error = permissions.respond(request_id, answers=body.answers, skip=body.skip, user=user)
    if error:
        raise HTTPException(409, error)
    permissions._card_settle(request_id, "skipped" if body.skip else "answered", "Answered in another window.")
    chat_live.permission_answered(request_id)
    return {"status": "skipped" if body.skip else "answered"}


# -- bot approvals (Bots Phase 3 unit U1) -----------------------------------------------------------
# The bot approval routes have complete absolute prefixes of their own. Their routes are added to this
# router as they are, so nothing nests under /api/permissions.
from routes import bot_approval_routes  # noqa: E402

router.routes.extend(bot_approval_routes.router.routes)
