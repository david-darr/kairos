"""The watchdog's status route and the owner's token screen (2.4.0 field runs, field report item 5; host feature
`watchdog_status`, services/watchdog.py).

GET /api/system/watchdog carries its own proof (a bearer watchdog token), like a webhook, so core/route_access.py
classes it PUBLIC: the sign-in gate does not apply and the handler checks the token before it reads anything else.
The token screen (make, list, revoke) is the signed-in owner's, DESKTOP_ONLY on the public address: a new sign-in is
never minted from there.
"""
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from core import accounts, try_limits
from core.middleware import require_user
from services import watchdog

router = APIRouter(tags=["watchdog"])

_wrong = try_limits.TryLimit(10, 600)


def _off() -> None:
    if not watchdog.enabled():
        raise HTTPException(status_code=404, detail="not available")


def _bearer(request: Request) -> str | None:
    header = request.headers.get("authorization") or ""
    scheme, _, value = header.partition(" ")
    return value.strip() if scheme.lower() == "bearer" else None


@router.get("/api/system/watchdog", include_in_schema=False)
async def watchdog_status(request: Request) -> dict:
    _off()
    key = try_limits.address_key(request.client.host if request.client else None)
    wait = _wrong.wait(key)
    if wait:
        raise HTTPException(status_code=429, detail="too many wrong tries", headers={"Retry-After": str(wait)})
    row = watchdog.verify(_bearer(request))
    if row is None:
        _wrong.add(key)
        raise HTTPException(status_code=401, detail="a valid watchdog token is needed",
                            headers={"WWW-Authenticate": "Bearer"})
    with accounts.as_account(row["account_id"]):
        return watchdog.snapshot()


class TokenBody(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    label: str = Field(default="", max_length=60)


@router.get("/api/system/watchdog-tokens")
async def list_tokens(user: str = Depends(require_user)) -> dict:
    _off()
    return {"tokens": watchdog.list_tokens(user)}


@router.post("/api/system/watchdog-tokens")
async def make_token(body: TokenBody, user: str = Depends(require_user)) -> dict:
    """The token is in this answer once; Kairos keeps only a hash of it."""
    _off()
    try:
        return watchdog.create_token(user, body.label)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))


@router.delete("/api/system/watchdog-tokens/{token_id}")
async def revoke_token(token_id: str, user: str = Depends(require_user)) -> dict:
    _off()
    if not watchdog.revoke(user, token_id):
        raise HTTPException(status_code=404, detail="token not found")
    return {"status": "revoked"}


# -- who may read the status, the backup contact, and acknowledging (host features watch_status_tool, watch_backup_contact)

def _need(feature: str) -> None:
    from core import host_features
    if not host_features.enabled(feature):
        raise HTTPException(status_code=404, detail="not available")


class RoleBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: str | None = Field(default=None, max_length=20)


@router.get("/api/system/watch-roles")
async def get_roles(user: str = Depends(require_user)) -> dict:
    _need("watch_status_tool")
    return {"roles": watchdog.roles(), "choices": list(watchdog.ROLES)}


@router.put("/api/system/watch-roles/{bot_id}")
async def put_role(bot_id: str, body: RoleBody, user: str = Depends(require_user)) -> dict:
    """The owner marks one of their own bots as a manager or security bot. Only here: no tool sets it."""
    _need("watch_status_tool")
    from services.agent_service import agent_service
    if not agent_service.get(bot_id):   # the caller's own account holds only their bots
        raise HTTPException(status_code=404, detail="bot not found")
    try:
        return {"roles": watchdog.set_role(bot_id, body.role)}
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))


class BackupBody(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    email: str = Field(default="", max_length=200)
    after_minutes: int = Field(default=60)


@router.get("/api/system/watch-backup")
async def get_backup(user: str = Depends(require_user)) -> dict:
    _need("watch_backup_contact")
    return {**watchdog.backup_contact(), "alerts": watchdog.open_alerts()}


@router.put("/api/system/watch-backup")
async def put_backup(body: BackupBody, user: str = Depends(require_user)) -> dict:
    _need("watch_backup_contact")
    try:
        return watchdog.set_backup_contact(body.email, body.after_minutes)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))


@router.post("/api/system/watch-alerts/{alert_id}/ack")
async def ack_alert(alert_id: str, user: str = Depends(require_user)) -> dict:
    _need("watch_backup_contact")
    if not watchdog.ack(alert_id, user):
        raise HTTPException(status_code=404, detail="alert not found")
    return {"status": "acknowledged"}
