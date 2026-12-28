"""The person's presses on a setting's card in a chat (host feature `settings_from_chat`, services/chat_settings.py).

Every address is the signed-in person's own: a model or a bot never reaches one. The /here addresses are desktop only
(core/route_access.py, core/phone_devices.py): they change what only the computer Kairos runs on may change.
"""
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from core.middleware import require_user
from services import chat_settings
from services.settings_catalog import Refused

router = APIRouter(prefix="/api/chat-settings", tags=["chat-settings"])


class DeviceBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    device: str = Field(min_length=8, max_length=64)


class SaidBody(DeviceBody):
    state: Literal["applied", "failed", "undone"]
    before: Any = None
    problem: str = Field(default="", max_length=200)


async def _answer(call):
    if not chat_settings.enabled():
        raise HTTPException(status_code=404, detail="not available")
    try:
        value = call()
        return await value if hasattr(value, "__await__") else value
    except KeyError:
        raise HTTPException(status_code=404, detail="change not found")
    except Refused as error:
        raise HTTPException(status_code=409, detail=str(error))


@router.get("/{change_id}")
async def read(change_id: str, user: str = Depends(require_user)) -> dict:
    return await _answer(lambda: chat_settings.view(chat_settings.mine(change_id, user)))


@router.post("/{change_id}/undo")
async def undo(change_id: str, user: str = Depends(require_user)) -> dict:
    return await _answer(lambda: chat_settings.undo(change_id, user))


@router.post("/{change_id}/cancel")
async def cancel(change_id: str, user: str = Depends(require_user)) -> dict:
    return await _answer(lambda: chat_settings.cancel(change_id, user))


@router.post("/{change_id}/claim")
async def claim(change_id: str, body: DeviceBody, user: str = Depends(require_user)) -> dict:
    return await _answer(lambda: chat_settings.claim(change_id, user, body.device))


@router.post("/{change_id}/device")
async def device(change_id: str, body: SaidBody, user: str = Depends(require_user)) -> dict:
    return await _answer(lambda: chat_settings.device_said(change_id, user, body.device, body.state, body.before, body.problem))


@router.post("/here/{change_id}/apply")
async def apply_here(change_id: str, request: Request, user: str = Depends(require_user)) -> dict:
    return await _answer(lambda: chat_settings.apply(change_id, user, request))


@router.post("/here/{change_id}/undo")
async def undo_here(change_id: str, request: Request, user: str = Depends(require_user)) -> dict:
    return await _answer(lambda: chat_settings.undo(change_id, user, request, here=True))
