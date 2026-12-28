"""Who answers in an ordinary chat: the bots to pick from, what one would bring, the change, its Undo and a waiting message
(services/chat_bot_service.py; host feature `chat_bot`).

Everything here is the signed-in person's own act in the app: a model's tool token is refused, and a chat of someone
else is the same 404 as one that is not there. The iPhone app uses the same routes.
"""
from __future__ import annotations

from typing import Annotated, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, StringConstraints

from core import chat_bot, phone_devices
from core.middleware import require_admin, require_user
from routes import content_trash_routes
from services import chat_bot_service as service
from services import chat_live

Ident = Annotated[str, StringConstraints(min_length=1, max_length=100, pattern=r"^[A-Za-z0-9_.:-]+$")]


def _on() -> None:
    if not chat_bot.enabled():
        raise HTTPException(404, "not available")


router = APIRouter(prefix="/api/chat-bot", tags=["chat-bot"],
                   dependencies=[Depends(require_user), Depends(_on), Depends(content_trash_routes._from_the_app)])


class Choice(BaseModel):
    model_config = ConfigDict(extra="forbid")
    bot_id: Optional[Ident] = None   # none: Kairos


class Line(BaseModel):
    model_config = ConfigDict(extra="forbid")
    line_id: Optional[Ident] = None   # none: the change that waits for the reply


@router.get("/bots")
def read_bots(request: Request, user: str = Depends(require_admin)) -> dict:
    if phone_devices.presented_token(request) is not None:
        return {"bots": service.names(user)}
    return {"bots": service.bots(user)}


@router.get("/bots/{bot_id}/chats")
async def read_chats(bot_id: Ident, user: str = Depends(require_admin)) -> dict:
    from services import bot_attention
    bot_attention.require_bot(bot_id, user)
    return {"chats": service.chats_of(bot_id, user)}


@router.get("/chats/{session_id}")
def read_state(session_id: Ident, user: str = Depends(require_user)) -> dict:
    return service.state(chat_live.require_session(session_id, user), user)


@router.get("/chats/{session_id}/access")
def read_access(session_id: Ident, bot_id: Ident, user: str = Depends(require_admin)) -> dict:
    from services.agent_service import agent_service
    session, agent = chat_live.require_session(session_id, user), agent_service.get(bot_id)
    if not service.can_change(session, user) or not service._may_use(agent, user):
        raise HTTPException(404, "That bot is not available")
    here = session if session.get("attached_agent_id") == bot_id else None
    return {"bot": service.face(agent), "status": service.status(agent, here), "model": service.model_words(agent, here),
            **service.access(session, agent, user)}


@router.post("/chats/{session_id}")
async def choose(session_id: Ident, body: Choice, user: str = Depends(require_user)) -> dict:
    chat_live.require_session(session_id, user)
    return await service.change(session_id, body.bot_id, user)


@router.post("/chats/{session_id}/undo")
async def undo(session_id: Ident, body: Line, user: str = Depends(require_user)) -> dict:
    chat_live.require_session(session_id, user)
    return await service.undo(session_id, body.line_id, user)


@router.post("/chats/{session_id}/ask-kairos")
async def ask_kairos(session_id: Ident, user: str = Depends(require_user)) -> dict:
    """The message that waits, for a busy bot or for one of its models, is answered by Kairos now. The bot stays."""
    session = chat_live.require_session(session_id, user)
    if not service.can_change(session, user):
        raise HTTPException(403, "Only the owner of this chat can do this")
    result = await service.release_wait(session_id, by_kairos=True)
    if result is None:
        raise HTTPException(409, "That message is not waiting any more.")
    return result
