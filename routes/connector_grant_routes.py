"""The owner's presses on a connector-grant card (2.4.0 field runs, field report items 47 and 48; host feature
`connector_grants_from_chat`, services/connector_grants.py). Desktop only (core/route_access.py): a paired phone, the
public address, a script token or a bot never reaches them, so only the signed-in owner at the computer can grant."""
from fastapi import APIRouter, Depends, HTTPException

from core.middleware import require_user
from services import connector_grants

router = APIRouter(prefix="/api/connector-grants", tags=["connector-grants"])


def _answer(call, batch_id: str, user: str) -> dict:
    if not connector_grants.enabled():
        raise HTTPException(status_code=404, detail="not available")
    try:
        return call(batch_id, user)
    except KeyError:
        raise HTTPException(status_code=404, detail="grants not found")
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error))


@router.get("/{batch_id}")
async def read_batch(batch_id: str, user: str = Depends(require_user)) -> dict:
    def read(ident, who):
        batch = connector_grants.get(ident)
        if batch is None or batch.get("owner") != who:
            raise KeyError(ident)
        return connector_grants.view(batch)
    return _answer(read, batch_id, user)


@router.post("/{batch_id}/apply")
async def apply_batch(batch_id: str, user: str = Depends(require_user)) -> dict:
    return _answer(connector_grants.apply, batch_id, user)


@router.post("/{batch_id}/cancel")
async def cancel_batch(batch_id: str, user: str = Depends(require_user)) -> dict:
    return _answer(connector_grants.cancel, batch_id, user)


@router.post("/{batch_id}/undo")
async def undo_batch(batch_id: str, user: str = Depends(require_user)) -> dict:
    return _answer(connector_grants.undo, batch_id, user)
