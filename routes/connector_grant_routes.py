"""The owner's presses on a connector-grant card (2.4.0 field runs, field report items 47 and 48; host feature
`connector_grants_from_chat`, services/connector_grants.py).

/api/connector-grants is desktop only (core/route_access.py): a paired phone, the public address, a script token or a bot
never reaches it. With host feature `connector_grants_on_phone` the iPhone app has its own address,
/api/phone/connector-grants, for the owner's own paired phone and nobody else: the sign-in must be a device token of kind
phone (core/phone_devices.py), so a browser on the public address, a paired Mac, another computer's Kairos and a model's tool
token are all refused. Both addresses run the same functions. What the card gives lasts, so from the phone `apply` is sent
twice, the second time with a one-time code, as every other lasting approval (core/approval_confirm.py)."""
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from core import approval_confirm, remote_tunnel, try_limits
from core.middleware import phone_device, require_user
from services import connector_grants

router = APIRouter(prefix="/api/connector-grants", tags=["connector-grants"])
phone_router = APIRouter(prefix="/api/phone/connector-grants", tags=["connector-grants"])

ACTIONS = {"apply": connector_grants.apply, "cancel": connector_grants.cancel, "undo": connector_grants.undo}


def _answer(call, *args) -> dict:
    if not connector_grants.enabled():
        raise HTTPException(status_code=404, detail="not available")
    try:
        return call(*args)
    except KeyError:
        raise HTTPException(status_code=404, detail="grants not found")
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error))


def _read(batch_id: str, user: str) -> dict:
    batch = connector_grants.get(batch_id)
    if batch is None or batch.get("owner") != user:
        raise KeyError(batch_id)
    return connector_grants.view(batch)


def _here(request: Request) -> str:
    """Where a press on the desktop address came from, in the card's words. Said only while a phone may answer too."""
    if not connector_grants.on_phone():
        return ""
    near = not remote_tunnel.is_tunnel(request.scope) and try_limits.is_loopback(request.client.host if request.client else None)
    return "on the computer" if near else "in a browser"


@router.get("/{batch_id}")
async def read_batch(batch_id: str, user: str = Depends(require_user)) -> dict:
    return _answer(_read, batch_id, user)


@router.post("/{batch_id}/apply")
async def apply_batch(batch_id: str, request: Request, user: str = Depends(require_user)) -> dict:
    return _answer(connector_grants.apply, batch_id, user, _here(request))


@router.post("/{batch_id}/cancel")
async def cancel_batch(batch_id: str, request: Request, user: str = Depends(require_user)) -> dict:
    return _answer(connector_grants.cancel, batch_id, user, _here(request))


@router.post("/{batch_id}/undo")
async def undo_batch(batch_id: str, request: Request, user: str = Depends(require_user)) -> dict:
    return _answer(connector_grants.undo, batch_id, user, _here(request))


# -- the owner's paired iPhone -------------------------------------------------------------------------------------------

def _own_phone(request: Request, user: str = Depends(require_user)) -> dict:
    """The paired phone this request is signed in as. Its account is `user`: a request with a device token is that account."""
    if not connector_grants.on_phone():
        raise HTTPException(status_code=404, detail="not available")
    device = phone_device(request)
    if not device or device["kind"] != "phone" or device["username"] != user:
        raise HTTPException(status_code=403, detail="This is for the Kairos app on a paired iPhone.")
    return device


@phone_router.get("/{batch_id}")
async def read_on_phone(batch_id: str, device: dict = Depends(_own_phone)) -> dict:
    return _answer(_read, batch_id, device["username"])


class Press(BaseModel):
    # The one-time code the first `apply` returned. Nothing else a phone sends is read.
    confirm: str | None = Field(default=None, max_length=32)


@phone_router.post("/{batch_id}/{action}")
async def press_on_phone(batch_id: str, action: str, body: Press | None = None, device: dict = Depends(_own_phone)):
    if action not in ACTIONS:
        raise HTTPException(status_code=404, detail="not available")
    # A card that is not there, or was answered already, says so at once: no code is given for it.
    if action == "apply" and _answer(_read, batch_id, device["username"])["state"] == "preview":
        about = f"connector-grants:{batch_id}"
        if not approval_confirm.redeem(device["id"], about, action, body.confirm if body else None):
            code = approval_confirm.issue(device["id"], about, action)
            return JSONResponse({"detail": "These connectors stay allowed after this. Send the same answer again with the "
                                           "confirm code to allow them.", "code": "confirm_required", "confirm": code},
                                status_code=428, headers={"Cache-Control": "no-store"})
    return _answer(ACTIONS[action], batch_id, device["username"], f"on {device['name']}")
