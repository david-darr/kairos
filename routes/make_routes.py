"""The Makes pane's HTTP surface (core/chat_makes.py, Makes unit B, 2026-11-29): a chat's makes, one make with its
versions, a version's content and download, naming a version, and an app's sandboxed frame.

Every route needs the signed-in owner of the make (an admin reaches all, as with designs); the chat list also checks
the caller owns the chat. Each change a model makes announces `make_changed` on the chat's live feed (owner-filtered by
services/chat_live.visible_packet through the packet's sessionId).
"""
from __future__ import annotations

import asyncio
import re
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import HTMLResponse, Response
from pydantic import BaseModel, ConfigDict, Field

from core import chat_makes
from core.auth import auth_manager
from core.middleware import require_user

router = APIRouter(prefix="/api/makes", tags=["makes"])
_loop: Optional[asyncio.AbstractEventLoop] = None


def _announce(packet: dict) -> None:
    """A make changed: tell the chat on the live feed (from a worker thread too, through the server's loop)."""
    from services import chat_live
    global _loop
    if not packet.get("sessionId"):
        return

    def send():
        chat_live._broadcast({"type": "make_changed", **packet})
    try:
        _loop = asyncio.get_running_loop()
        send()
        return
    except RuntimeError:
        pass
    if _loop is not None:
        _loop.call_soon_threadsafe(send)


chat_makes.on_change(_announce)


def _bind_loop() -> None:
    global _loop
    if _loop is None:
        try:
            _loop = asyncio.get_running_loop()
        except RuntimeError:
            pass


def _make(make_id: str, user: str) -> dict:
    try:
        return chat_makes.require_user(make_id, user, auth_manager.is_admin(user))
    except LookupError:
        raise HTTPException(404, "Make not found") from None


@router.get("")
async def list_makes(chat: str = Query(min_length=1, max_length=100), user: str = Depends(require_user)) -> list[dict]:
    """A chat's makes, the most recently changed first."""
    _bind_loop()
    from services.chat_live import require_session
    require_session(chat, user)
    admin = auth_manager.is_admin(user)
    return [chat_makes.summary(d) for d in chat_makes.for_session(chat) if d.get("owner") == user or admin]


@router.get("/{make_id}")
async def get_make(make_id: str, user: str = Depends(require_user)) -> dict:
    _bind_loop()
    return chat_makes.summary(_make(make_id, user))


@router.get("/{make_id}/versions/{n}")
async def get_version(make_id: str, n: int, user: str = Depends(require_user)) -> dict:
    data = _make(make_id, user)
    try:
        text = chat_makes.content(make_id, n)
    except LookupError as error:
        raise HTTPException(404, str(error).strip("'\"")) from None
    return {"n": n, "latest": data["latest"], "type": data["type"], "language": data.get("language"), "content": text}


_EXT = {"app": "html", "document": "md", "diagram": "svg"}
_CODE_EXT = {"python": "py", "javascript": "js", "typescript": "ts", "html": "html", "css": "css", "json": "json", "sql": "sql",
             "bash": "sh", "shell": "sh", "powershell": "ps1", "rust": "rs", "go": "go", "java": "java", "c": "c", "c++": "cpp",
             "cpp": "cpp", "c#": "cs", "csharp": "cs", "ruby": "rb", "php": "php", "yaml": "yaml", "markdown": "md"}


@router.get("/{make_id}/download")
async def download(make_id: str, v: Optional[int] = Query(default=None, ge=1, le=1_000_000), user: str = Depends(require_user)):
    data = _make(make_id, user)
    try:
        text = chat_makes.content(make_id, v)
    except LookupError as error:
        raise HTTPException(404, str(error).strip("'\"")) from None
    ext = _EXT.get(data["type"]) or _CODE_EXT.get(data.get("language") or "", "txt")
    name = re.sub(r"[^A-Za-z0-9_-]+", "-", data["title"]).strip("-")[:60] or "make"
    # A download, never a page: it is not rendered at Kairos's origin (the middleware's own policy stays, no scripts).
    return Response(text.encode("utf-8"), media_type="application/octet-stream",
                    headers={"Content-Disposition": f'attachment; filename="{name}-v{v or data["latest"]}.{ext}"',
                             "Cache-Control": "no-store"})


class NameVersion(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Optional[str] = Field(default=None, max_length=chat_makes.MAX_NAME)


@router.post("/{make_id}/versions/{n}/name")
async def name_version(make_id: str, n: int, body: NameVersion, user: str = Depends(require_user)) -> dict:
    """Name a version (it is pinned, never pruned) or clear its name."""
    _make(make_id, user)
    try:
        return chat_makes.summary(chat_makes.name_version(make_id, n, body.name))
    except LookupError as error:
        raise HTTPException(404, str(error).strip("'\"")) from None


@router.get("/{make_id}/frame")
async def frame(make_id: str, request: Request, channel: str = Query(pattern=r"^[A-Za-z0-9_-]{4,40}$"),
                v: Optional[int] = Query(default=None, ge=1, le=1_000_000), user: str = Depends(require_user)):
    """An app's page, for its sandboxed frame. The policy and `sandbox` travel in the header, so the address opened on
    its own is sandboxed too; X-Kairos-Design-Render asks core/middleware.py to keep this policy, which it does only on
    the paths in _OWN_POLICY_PATHS."""
    data = _make(make_id, user)
    if data["type"] != "app":
        raise HTTPException(404, "Only an app has a frame")
    try:
        html = chat_makes.content(make_id, v)
    except LookupError as error:
        raise HTTPException(404, str(error).strip("'\"")) from None
    origin = f"{request.url.scheme}://{request.url.netloc}"
    page = chat_makes.frame_document(html, origin, channel)
    return HTMLResponse(page, headers={"Content-Security-Policy": chat_makes.frame_header(origin), "X-Kairos-Design-Render": "1",
                                       "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
                                       "Referrer-Policy": "no-referrer", "X-DNS-Prefetch-Control": "off"})
