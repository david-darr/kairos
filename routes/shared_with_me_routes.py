"""Library > Makes > Shared with you (Share build, 2026-12-13): makes and designs other people shared with this account
from their own Kairos. The work is in core/shared_with_me.py; this is the HTTP, for the signed-in account only.

The frame, board, picture and font routes serve someone else's content: always with a sandboxing policy in the header
(core/middleware.py keeps it, _OWN_POLICY_PATHS), never with network, never with this app's scripts.
"""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse
from pydantic import BaseModel, ConfigDict, Field

from core import shared_with_me
from core.middleware import require_user

router = APIRouter(prefix="/api/shared-with-me", tags=["share"])
_FRAME_HEADERS = {"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
                  "X-DNS-Prefetch-Control": "off", "X-Kairos-Design-Render": "1"}


def _refuse(error: shared_with_me.SharedError):
    raise HTTPException(error.status, str(error)) from None


class AddBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    link: str = Field(min_length=10, max_length=400)


class ConfirmBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    pending: str = Field(pattern=r"^[0-9a-f]{16}$")
    code: str = Field(min_length=1, max_length=12)


class EditBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    base_version: int = Field(ge=0, le=10_000_000)
    content: Optional[str] = Field(default=None, max_length=300 * 1024)
    board: Optional[str] = Field(default=None, pattern=r"^[a-z0-9][a-z0-9-]{0,47}$")
    html: Optional[str] = Field(default=None, max_length=300 * 1024)


@router.get("")
async def listing(user: str = Depends(require_user)) -> list[dict]:
    return shared_with_me.list_items()


@router.post("/add")
async def add(body: AddBody, user: str = Depends(require_user)) -> dict:
    try:
        return await shared_with_me.start(body.link)
    except shared_with_me.SharedError as error:
        _refuse(error)


@router.post("/confirm")
async def confirm(body: ConfirmBody, user: str = Depends(require_user)) -> dict:
    try:
        return await shared_with_me.finish(body.pending, body.code)
    except shared_with_me.SharedError as error:
        _refuse(error)


@router.get("/{item_id}")
async def get_item(item_id: str, user: str = Depends(require_user)) -> dict:
    try:
        return shared_with_me.item(item_id)
    except shared_with_me.SharedError as error:
        _refuse(error)


@router.post("/{item_id}/sync")
async def sync(item_id: str, user: str = Depends(require_user)) -> dict:
    try:
        await shared_with_me.sync(item_id)
        return shared_with_me.item(item_id)
    except shared_with_me.SharedError as error:
        _refuse(error)


@router.post("/{item_id}/edit")
async def edit(item_id: str, body: EditBody, user: str = Depends(require_user)) -> dict:
    try:
        await shared_with_me.edit(item_id, base_version=body.base_version, content=body.content, board=body.board, html=body.html)
        return shared_with_me.item(item_id)
    except shared_with_me.SharedError as error:
        _refuse(error)


@router.delete("/{item_id}")
async def remove(item_id: str, user: str = Depends(require_user)) -> dict:
    try:
        await shared_with_me.remove(item_id)
    except shared_with_me.SharedError as error:
        _refuse(error)
    return {"ok": True}


@router.get("/{item_id}/frame")
async def frame(item_id: str, request: Request, user: str = Depends(require_user)):
    try:
        page, policy = shared_with_me.frame(item_id, f"{request.url.scheme}://{request.url.netloc}")
    except shared_with_me.SharedError as error:
        _refuse(error)
    return HTMLResponse(page, headers={**_FRAME_HEADERS, "Content-Security-Policy": policy})


@router.get("/{item_id}/board/{slug}")
async def board(item_id: str, slug: str, user: str = Depends(require_user)):
    try:
        page, policy = shared_with_me.board_page(item_id, slug)
    except shared_with_me.SharedError as error:
        _refuse(error)
    return HTMLResponse(page, headers={**_FRAME_HEADERS, "Content-Security-Policy": policy})


def _file(item_id: str, *parts: str):
    try:
        path = shared_with_me.file_path(item_id, *parts)
    except (LookupError, shared_with_me.SharedError):
        raise HTTPException(404, "Not found") from None
    suffix = path.suffix.lstrip(".").lower()
    kind = {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif", "webp": "image/webp",
            "woff2": "font/woff2", "woff": "font/woff", "ttf": "font/ttf", "otf": "font/otf"}.get(suffix, "application/octet-stream")
    return FileResponse(path, media_type=kind, headers={**_FRAME_HEADERS, "Content-Security-Policy": "default-src 'none'; sandbox"})


@router.get("/{item_id}/asset/{name}")
async def asset(item_id: str, name: str, user: str = Depends(require_user)):
    return _file(item_id, "asset", name)


@router.get("/{item_id}/font/{folder}/{file}")
async def font(item_id: str, folder: str, file: str, user: str = Depends(require_user)):
    return _file(item_id, "font", folder, file)
