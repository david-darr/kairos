"""Kairos Business brand and apps for this install (core/business_brand.py)."""
from fastapi import APIRouter, Body, Depends, HTTPException, Request
from fastapi.responses import FileResponse

from core import business_brand, custom_tabs
from core.middleware import require_admin, require_user

router = APIRouter(prefix="/api/business", tags=["business"])


@router.get("/brand")
async def get_brand(user: str = Depends(require_user)) -> dict:
    return {"brand": business_brand.public()}


@router.put("/brand")
async def put_brand(request: Request, body: dict = Body(...), user: str = Depends(require_admin)) -> dict:
    current = business_brand.load() or {}
    # Logo files are placed by setup, never named by a request.
    merged = {**body, **{kind: current[kind] for kind in business_brand.ASSET_KINDS if current.get(kind)}}
    try:
        brand = business_brand.save(merged)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    # A connected app is a tab for everyone on the install: turn its built-in tab on.
    for key in brand["apps"]:
        if key in custom_tabs.template_slugs() and key not in custom_tabs.enabled_templates():
            custom_tabs.set_template_enabled(key, True)
            custom_tabs.mount_one(request.app, key)
    from core import tab_hooks
    await tab_hooks.reconcile()
    return {"brand": business_brand.public(brand)}


@router.get("/asset/{kind}")
async def get_asset(kind: str, user: str = Depends(require_user)):
    path = business_brand.asset_path(kind)
    if not path:
        raise HTTPException(status_code=404, detail="no such brand file")
    return FileResponse(path, headers={"Cache-Control": "private, max-age=300"})
