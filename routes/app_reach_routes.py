"""A window takes a page that a chat of this person's asked to open (services/app_reach.py `in_a_window`, static/js/appReach.js)."""
from fastapi import APIRouter, Depends, HTTPException

from core.middleware import require_user
from services import app_reach

router = APIRouter(prefix="/api/app-reach", tags=["app-reach"])


@router.post("/{ident}/take")
async def take(ident: str, user: str = Depends(require_user)) -> dict:
    if not app_reach.enabled():
        raise HTTPException(status_code=404, detail="not available")
    return {"yours": app_reach.take(ident, user)}
