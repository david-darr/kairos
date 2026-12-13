"""A paired Mac's tool channel and its sources (Mac plan unit D1, 2026-12-09; core/mac_channel.py, core/mac_tools.py).

Who may call what:
- GET /api/devices/tools (websocket): a paired Mac's own token only. A phone's token, a browser session or nobody is
  refused before the socket opens.
- POST /api/devices/{id}/sources/{source}/off: the account's own signed-in app or device. Turning a source off only
  narrows what agents can do, so a phone may too. Its tools leave every turn at once; the Mac is told.
- POST /api/devices/{id}/sources/{source}/wipe: the same. Deletes this desktop's staged copies of the source's
  results and, unless "history" is false (decision D5), replaces them in chat history with "Removed when ...".
- PUT /api/devices/sources/{source}/bots/{bot_id}: lets one bot use a source (decision D4). Desktop only
  (core/phone_devices.py DESKTOP_ONLY): widening what a bot reaches is never done from a paired device.
"""
from fastapi import APIRouter, Depends, HTTPException, Path, Request, WebSocket
from pydantic import BaseModel

from core import accounts, mac_channel, phone_devices
from core.auth import auth_enabled
from core.mac_tools import SOURCES
from core.middleware import get_current_user, phone_device, require_user
from routes.phone_app_routes import _from_this_app

router = APIRouter(prefix="/api/devices", tags=["devices"])
_DEVICE_ID = Path(pattern="^d_[0-9a-f]{24}$")
_SOURCE = Path(pattern="^(" + "|".join(SOURCES) + ")$")


@router.websocket("/tools")
async def tools(socket: WebSocket) -> None:
    device = phone_devices.device_for(socket) if auth_enabled() else None
    if device is None or device.get("kind") != "mac" or get_current_user(socket) != device["username"]:
        await socket.close(code=4403, reason="Only a paired Mac opens this.")
        return
    await socket.accept()
    await mac_channel.serve(socket, device)


def _own_mac(request: Request, user: str, device_id: str) -> dict:
    if phone_device(request) is None:
        _from_this_app(request)
    mac = next((d for d in phone_devices.devices_for(user) if d["id"] == device_id and d["kind"] == "mac"), None)
    if mac is None:
        raise HTTPException(status_code=404, detail="That Mac is not paired to this account.")
    return mac


class WipeBody(BaseModel):
    history: bool = True


@router.post("/{device_id}/sources/{source}/off")
async def turn_off(request: Request, body: WipeBody | None = None, device_id: str = _DEVICE_ID, source: str = _SOURCE,
                   user: str = Depends(require_user)) -> dict:
    mac = _own_mac(request, user, device_id)
    account = mac["account_id"]
    await mac_channel.turn_off(account, device_id, source)
    wiped = mac_channel.wipe(account, source, history=(body or WipeBody()).history)
    return {"sources": mac_channel.device_sources(account, device_id), "wiped": wiped}


@router.post("/{device_id}/sources/{source}/wipe")
async def wipe(request: Request, body: WipeBody | None = None, device_id: str = _DEVICE_ID, source: str = _SOURCE,
               user: str = Depends(require_user)) -> dict:
    mac = _own_mac(request, user, device_id)
    return {"wiped": mac_channel.wipe(mac["account_id"], source, history=(body or WipeBody()).history)}


class BotAccessBody(BaseModel):
    allowed: bool


@router.put("/sources/{source}/bots/{bot_id}")
async def bot_access(request: Request, body: BotAccessBody, source: str = _SOURCE,
                     bot_id: str = Path(pattern="^[A-Za-z0-9_-]{1,80}$"), user: str = Depends(require_user)) -> dict:
    if phone_device(request) is not None:   # the middleware already refuses this; never rely on one lock
        raise HTTPException(status_code=403, detail=phone_devices.DESKTOP_ONLY_MESSAGE)
    _from_this_app(request)
    from services.agent_service import agent_service
    if agent_service.get(bot_id) is None:
        raise HTTPException(status_code=404, detail="No such bot in this account.")
    return {"bots": mac_channel.set_bot_access(accounts.effective_account(), bot_id, source, body.allowed)}
