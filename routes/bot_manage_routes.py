"""The person's presses on a managing-bots-from-chat card, and the hourly cap on bots made from chats (2.4.0 field runs,
field report item 28; host feature `bot_manage_from_chat`, services/bot_manage.py).

Apply, Cancel and Undo are the signed-in person's own: the batch must be this account's and this person's, and a bot or a
model never reaches these routes. The cap is read and set here only.
"""
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict

from core.middleware import require_user
from services import bot_manage

router = APIRouter(prefix="/api/bot-manage", tags=["bot-manage"])


def _on() -> None:
    if not bot_manage.enabled():
        raise HTTPException(status_code=404, detail="not available")


def _answer(call, batch_id: str, user: str) -> dict:
    _on()
    try:
        return call(batch_id, user)
    except KeyError:
        raise HTTPException(status_code=404, detail="changes not found")
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error))


class CapBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    cap_per_hour: int


@router.get("/cap")
async def get_cap(user: str = Depends(require_user)) -> dict:
    _on()
    from core.auth import auth_manager
    return {"cap_per_hour": bot_manage.cap_per_hour(), "min": bot_manage.CAP_RANGE[0], "max": bot_manage.CAP_RANGE[1],
            "can_edit": bool(auth_manager.is_admin(user))}


@router.put("/cap")
async def put_cap(body: CapBody, user: str = Depends(require_user)) -> dict:
    _on()
    from core.auth import auth_manager
    if not auth_manager.is_admin(user):
        raise HTTPException(status_code=403, detail="admin privileges required")
    try:
        return {"cap_per_hour": bot_manage.set_cap(body.cap_per_hour)}
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))


@router.get("/{batch_id}")
async def read_batch(batch_id: str, user: str = Depends(require_user)) -> dict:
    _on()
    batch = bot_manage.get(batch_id)
    if batch is None or batch.get("owner") != user:
        raise HTTPException(status_code=404, detail="changes not found")
    return bot_manage.view(batch)


@router.post("/{batch_id}/apply")
async def apply_batch(batch_id: str, user: str = Depends(require_user)) -> dict:
    return _answer(bot_manage.apply, batch_id, user)


@router.post("/{batch_id}/cancel")
async def cancel_batch(batch_id: str, user: str = Depends(require_user)) -> dict:
    return _answer(bot_manage.cancel, batch_id, user)


@router.post("/{batch_id}/undo")
async def undo_batch(batch_id: str, user: str = Depends(require_user)) -> dict:
    return _answer(bot_manage.undo, batch_id, user)
