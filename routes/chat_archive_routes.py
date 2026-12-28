"""Archived chats: archive, list, restore, undo, and the presses on a proposed list (core/chat_archive.py,
services/chat_archive_batches.py; host feature `chat_archive`).

Everything here is the signed-in person's own act in the app: a model's tool token is refused, and a chat of someone
else is the same 404 as one that is not there. The iPhone app uses the same routes.
"""
from __future__ import annotations

from typing import Annotated, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from core import chat_archive
from core.middleware import require_user
from routes import content_trash_routes
from services import chat_archive_batches as batches

ChatId = Annotated[str, StringConstraints(min_length=1, max_length=100, pattern=r"^[A-Za-z0-9_.:-]+$")]


def _on() -> None:
    if not chat_archive.enabled():
        raise HTTPException(404, "not available")


router = APIRouter(prefix="/api/chat-archive", tags=["chat-archive"],
                   dependencies=[Depends(require_user), Depends(_on), Depends(content_trash_routes._from_the_app)])


class Ids(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ids: list[ChatId] = Field(min_length=1, max_length=chat_archive.MAX_AT_ONCE)


class One(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: ChatId


class Leave(BaseModel):
    model_config = ConfigDict(extra="forbid")
    leave: list[ChatId] = Field(default_factory=list, max_length=batches.MAX_ITEMS)


@router.get("")
def read_archive(q: str = "", project: Optional[str] = None, user: str = Depends(require_user)) -> dict:
    found = chat_archive.list_archive(user, q[:200], project)
    from services import chat_bot_service
    chat_bot_service.name_bots(found["items"])   # "Orbit launch · Pia": who answers in it (core/chat_bot.py)
    return found


@router.get("/counts")
async def read_counts(user: str = Depends(require_user)) -> dict:
    return chat_archive.counts(user)


@router.post("")
async def archive(body: Ids, user: str = Depends(require_user)) -> dict:
    return chat_archive.archive(body.ids, user)


@router.post("/restore")
async def restore(body: Ids, user: str = Depends(require_user)) -> dict:
    try:
        return chat_archive.restore(body.ids, user)
    except LookupError:
        raise HTTPException(404, "No such archived chat.") from None


@router.post("/undo")
async def undo(body: One, user: str = Depends(require_user)) -> dict:
    return chat_archive.undo(body.id, user)


@router.post("/keep")
async def keep(body: One, user: str = Depends(require_user)) -> dict:
    try:
        return {"kept": chat_archive.keep(body.id, user)}
    except LookupError:
        raise HTTPException(404, "No such chat.") from None


def _answer(call, *args) -> dict:
    if not batches.enabled():
        raise HTTPException(404, "not available")
    try:
        return call(*args)
    except KeyError:
        raise HTTPException(404, "This list is no longer open.") from None
    except ValueError as error:
        raise HTTPException(409, str(error)) from None


@router.get("/batches/{batch_id}")
async def read_batch(batch_id: str, user: str = Depends(require_user)) -> dict:
    return _answer(batches.read, batch_id, user)


@router.post("/batches/{batch_id}/apply")
async def apply_batch(batch_id: str, body: Leave, user: str = Depends(require_user)) -> dict:
    return _answer(batches.apply, batch_id, user, body.leave)


@router.post("/batches/{batch_id}/cancel")
async def cancel_batch(batch_id: str, user: str = Depends(require_user)) -> dict:
    return _answer(batches.cancel, batch_id, user)


@router.post("/batches/{batch_id}/undo")
async def undo_batch(batch_id: str, user: str = Depends(require_user)) -> dict:
    return _answer(batches.undo, batch_id, user)
