"""Replies with pictures, video and files, and the viewer's picture tools (Designs/Chats, approved 2026-12-18).

GET  /api/chat/media/features             which parts are on here (host features; all off by default)
GET  /api/chat/media/{session}/copies     the copies the viewer's tools made in this chat, after their source
POST /api/chat/media/{session}/edit       Remove background, Erase or Resize: an approval stream, then the new copy
POST /api/chat/media/{session}/marks      Mark up or Comment: an approval stream, then the staged attachment

Each tool asks through core/permissions.py on the surface chat-media:<chat>, which this request opens for its own
approval only (routes/forge_routes.py approval_stream). The work itself is services/chat_media_edits.py.
"""
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator

from core.auth import auth_manager
from core.middleware import require_user
from routes.forge_routes import approval_stream
from services import chat_live, chat_media_edits

router = APIRouter(prefix="/api/chat/media", tags=["chat-media"])


class EditRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tool: Literal["remove_background", "erase", "resize"]
    url: Annotated[str, Field(min_length=1, max_length=400)]
    width: Annotated[int, Field(ge=1, le=8000)] | None = None
    height: Annotated[int, Field(ge=1, le=8000)] | None = None
    box: Annotated[list[float], Field(min_length=4, max_length=4)] | None = None

    @model_validator(mode="after")
    def _needs(self):
        if self.tool == "resize" and not (self.width and self.height):
            raise ValueError("Resize needs a width and a height.")
        if self.tool == "erase" and not self.box:
            raise ValueError("Erase needs the marked area.")
        return self


class MarksRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tool: Literal["markup", "comment"]
    url: Annotated[str, Field(min_length=1, max_length=400)]
    image: Annotated[str, Field(min_length=30, max_length=28_000_000)]
    label: Annotated[str, Field(max_length=200)] = ""
    note: Annotated[str, Field(max_length=2000)] = ""


def _feature_on() -> None:
    if not chat_media_edits.features()["reply_media"]:
        raise HTTPException(404, "Not turned on.")


@router.get("/features")
async def media_features(user: str = Depends(require_user)) -> dict:
    return chat_media_edits.features()


@router.get("/{session_id}/copies")
async def media_copies(session_id: str, user: str = Depends(require_user)) -> dict:
    chat_live.require_session(session_id, user)
    _feature_on()
    return {"copies": chat_media_edits.copies(session_id)}


def _busy(session_id: str) -> None:
    from core import permissions
    if chat_media_edits.surface(session_id) in permissions._channels:
        raise HTTPException(409, "Another picture tool is waiting for your answer.")


@router.post("/{session_id}/edit")
async def media_edit(session_id: str, body: EditRequest, user: str = Depends(require_user)):
    chat_live.require_session(session_id, user)
    _feature_on()
    _busy(session_id)
    params = {"width": body.width, "height": body.height} if body.tool == "resize" else {"box": body.box} if body.tool == "erase" else {}
    is_admin = auth_manager.is_admin(user)
    return approval_stream(chat_media_edits.surface(session_id),
                           lambda surface: chat_media_edits.make_copy(session_id, body.tool, body.url, params, surface, is_admin))


@router.post("/{session_id}/marks")
async def media_marks(session_id: str, body: MarksRequest, user: str = Depends(require_user)):
    chat_live.require_session(session_id, user)
    _feature_on()
    _busy(session_id)
    is_admin = auth_manager.is_admin(user)
    return approval_stream(chat_media_edits.surface(session_id),
                           lambda surface: chat_media_edits.stage_marks(session_id, body.tool, body.url, body.image,
                                                                        body.label, body.note, surface, is_admin))
