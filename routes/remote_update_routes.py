"""Restart to update, remotely (services/remote_update.py). The owner's side needs an admin's own sign-in (a paired
device's token is refused by require_admin) and, for the restart itself, their password again; the shell's side needs this computer and the shell's own secret.

A paired iPhone has its own two addresses (/api/phone/update, host feature phone_update_restart): the same facts and the same
refusals, for an admin's phone only, and the account's password sent with the request itself. The token alone never restarts."""
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from core import host_features
from core.auth import auth_manager
from core.middleware import phone_device, require_admin, require_recent_auth
from routes.auth_routes import require_password_from_device
from routes.bot_approval_routes import _desktop_only
from services import remote_update

router = APIRouter(tags=["remote-update"])


class Restart(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: str = Field(min_length=1, max_length=40)


class PhoneRestart(Restart):
    password: str = Field(min_length=1, max_length=1024)
    totp_code: str | None = Field(default=None, max_length=16)


class Ready(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ready: str = Field(min_length=1, max_length=40)


def _may_restart(version: str) -> str:
    """The version to restart for, or the refusal: off, nothing downloaded, another version, or work going on."""
    if not remote_update.enabled():
        raise HTTPException(404, "Not found.")
    ready = remote_update.ready_version()
    if not ready:
        raise HTTPException(409, "No update is downloaded on that computer.")
    if version != ready:
        raise HTTPException(409, f"The downloaded update is now {ready}. Look again before restarting.")
    busy = remote_update.busy()
    if busy:
        raise HTTPException(409, f"Not restarting yet: {', '.join(busy)}. Try again when that is done.")
    return ready


def _state() -> dict:
    return {"enabled": True, "current": remote_update.current_version(), "ready": remote_update.ready_version(),
            "requested": remote_update.requested(), "busy": remote_update.busy()}


@router.get("/api/update/status")
async def status(user: str = Depends(require_admin)) -> dict:
    return _state() if remote_update.enabled() else {"enabled": False}


@router.post("/api/update/restart")
async def restart(body: Restart, request: Request, user: str = Depends(require_admin)) -> dict:
    ready = _may_restart(body.version)
    # Last, so a refusal above never uses the proof up. With accounts off there is no password: nothing is restarted.
    require_recent_auth(request, user)
    remote_update.request(ready)
    return {"ok": True, "version": ready}


def _admins_phone(request: Request, user: str = Depends(require_admin)) -> str:
    if not (host_features.enabled("phone_update_restart") and remote_update.enabled()):
        raise HTTPException(404, "Not found.")
    device = phone_device(request)
    if not device or device["kind"] != "phone":
        raise HTTPException(403, "This is for the Kairos app on a paired iPhone.")
    return user


@router.get("/api/phone/update")
async def phone_status(user: str = Depends(_admins_phone)) -> dict:
    return {**_state(), "two_step": auth_manager.totp_enabled(user)}


@router.post("/api/phone/update")
async def phone_restart(body: PhoneRestart, request: Request, user: str = Depends(_admins_phone)) -> dict:
    ready = _may_restart(body.version)
    await require_password_from_device(request, user, body.password, body.totp_code)
    remote_update.request(_may_restart(ready))   # judged again: a reply may have started while the password was checked
    return {"ok": True, "version": ready}


@router.post("/api/internal/desktop/update", dependencies=[Depends(_desktop_only)])
async def shell_poll(body: Ready) -> dict:
    return {"restart": remote_update.from_shell(body.ready)}
