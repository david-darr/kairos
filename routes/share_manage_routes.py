"""The sharer's controls for Share (Share build, 2026-12-13): who a make or canvas design is shared with, by email or by
link. Signed in as the item's owner (an admin reaches all, as everywhere). The routes people and browsers use WITH a share
are in routes/share_routes.py (/s/); nothing here is reachable with a share token.

A token is shown once, in the answer that makes it (and in the invite mail): only its SHA-256 hash is kept, so a list
never has a link to copy. To copy a link again, make a new one.
"""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from core import accounts, share_mail, share_service, share_store
from core.auth import auth_manager
from core.middleware import require_user

router = APIRouter(prefix="/api/shares", tags=["share"])


def _item(kind: str, item_id: str, user: str) -> dict:
    if kind not in share_store.KINDS:
        raise HTTPException(404, "Not found")
    try:
        return share_service.item(kind, item_id, user, auth_manager.is_admin(user))
    except LookupError:
        raise HTTPException(404, "Not found") from None


def _refuse(error: share_store.ShareError):
    raise HTTPException(error.status, str(error)) from None


class PersonBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: str = Field(min_length=3, max_length=254)
    role: str = Field(default="viewer", pattern="^(viewer|editor)$")
    days: Optional[int] = Field(default=share_store.DEFAULT_DAYS, ge=1, le=30)
    permanent: bool = False
    send: bool = True


class LinkBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    days: int = Field(default=share_store.DEFAULT_DAYS, ge=1, le=30)


class ChangeBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: Optional[str] = Field(default=None, pattern="^(viewer|editor)$")
    days: Optional[int] = Field(default=None, ge=1, le=30)
    permanent: bool = False


def _mine(grant_id: str, user: str) -> dict:
    """A grant of an item this person owns, in this account; 404 for anyone else's (the answer gives nothing away)."""
    grant = share_store.get(grant_id)
    if grant is None or grant["owner_account"] != accounts.effective_account() or grant.get("revoked"):
        raise HTTPException(404, "Not found")
    _item(grant["kind"], grant["item_id"], user)
    return grant


def _listing(kind: str, item_id: str, request: Request, user: str) -> dict:
    rows = share_store.list_for_item(kind, item_id, accounts.effective_account())
    return {"people": [r for r in rows if r["scope"] == "person"], "links": [r for r in rows if r["scope"] == "link"],
            "address": share_service.address(request.scope), "mail": share_mail.status(str(user))}


@router.patch("/grants/{grant_id}")
async def change_grant(grant_id: str, body: ChangeBody, user: str = Depends(require_user)) -> dict:
    grant = _mine(grant_id, user)
    try:
        if body.role is not None:
            share_store.set_role(grant_id, body.role, who=str(user))
        if body.permanent:
            share_store.set_expiry(grant_id, None, who=str(user))
        elif body.days is not None:
            share_store.set_expiry(grant_id, body.days, who=str(user))
    except share_store.ShareError as error:
        _refuse(error)
    rows = share_store.list_for_item(grant["kind"], grant["item_id"], accounts.effective_account())
    return next((r for r in rows if r["id"] == grant_id), {"id": grant_id})


@router.delete("/grants/{grant_id}")
async def remove_grant(grant_id: str, user: str = Depends(require_user)) -> dict:
    _mine(grant_id, user)
    share_store.revoke(grant_id, str(user), "removed by the sharer")
    return {"ok": True}


@router.post("/grants/{grant_id}/resend")
async def resend(grant_id: str, request: Request, user: str = Depends(require_user)) -> dict:
    """A new invite to the same address and role (the earlier token and keys stop working), emailed again."""
    grant = _mine(grant_id, user)
    if grant["scope"] != "person":
        raise HTTPException(400, "Only an invitation can be sent again.")
    where = share_service.address(request.scope)
    if not where["configured"]:
        raise HTTPException(409, where["message"])
    try:
        return await share_service.invite_person(kind=grant["kind"], item_id=grant["item_id"], user=user, role=grant["role"],
                                                 email=grant["email"], days=None if grant["expires"] is None else share_store.DEFAULT_DAYS,
                                                 origin=where["origin"])
    except share_store.ShareError as error:
        _refuse(error)


@router.get("/{kind}/{item_id}")
async def listing(kind: str, item_id: str, request: Request, user: str = Depends(require_user)) -> dict:
    _item(kind, item_id, user)
    return _listing(kind, item_id, request, user)


@router.post("/{kind}/{item_id}/people")
async def add_person(kind: str, item_id: str, body: PersonBody, request: Request, user: str = Depends(require_user)) -> dict:
    _item(kind, item_id, user)
    where = share_service.address(request.scope)
    if not where["configured"]:
        raise HTTPException(409, where["message"])
    try:
        invited = await share_service.invite_person(kind=kind, item_id=item_id, user=user, role=body.role, email=body.email,
                                                    days=None if body.permanent else body.days, origin=where["origin"], send=body.send)
    except share_store.ShareError as error:
        _refuse(error)
    return {"invite": invited} | _listing(kind, item_id, request, user)


@router.post("/{kind}/{item_id}/link")
async def add_link(kind: str, item_id: str, body: LinkBody, request: Request, user: str = Depends(require_user)) -> dict:
    _item(kind, item_id, user)
    where = share_service.address(request.scope)
    if not where["configured"]:
        raise HTTPException(409, where["message"])
    try:
        grant, token = share_store.create_grant(kind=kind, item_id=item_id, owner_account=accounts.effective_account(),
                                                owner_user=str(user), scope="link", days=body.days, created_by=str(user))
    except share_store.ShareError as error:
        _refuse(error)
    return {"link": {"id": grant["id"], "url": share_service.link_for(where["origin"], token), "expires": grant["expires"]}} \
        | _listing(kind, item_id, request, user)


@router.get("/{kind}/{item_id}/log")
async def log(kind: str, item_id: str, user: str = Depends(require_user)) -> list[dict]:
    """The audit trail of this item's shares (create, accept, revoke, first open, each edit); never a token, key or code."""
    _item(kind, item_id, user)
    return share_store.audit_for_item(kind, item_id, accounts.effective_account())
