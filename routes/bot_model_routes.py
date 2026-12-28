"""A bot picks its model for each job (services/bot_model_choice.py): the owner's list, and jobs waiting for a model.
Only the signed-in owner's own bots and jobs, from the app itself: a model's tool token is refused, and someone else's bot
or job is the same 404 as one that is not there. A chat changes the list only through the owner's own approval card
(services/settings_catalog.py, which calls `put_settings`)."""
import asyncio
import contextlib
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from core import host_features
from core.middleware import require_user
from routes import content_trash_routes
from services import bot_attention, bot_model_choice as choice, bot_model_holds as holds

router = APIRouter(tags=["bot-models"], dependencies=[Depends(content_trash_routes._from_the_app)])


class Body(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Change(Body):
    op: Literal["on", "off", "add", "remove", "good_for", "default"]
    key: Optional[str] = Field(default=None, max_length=400)
    endpoint_id: Optional[str] = Field(default=None, max_length=120)
    model: Optional[str] = Field(default=None, max_length=200)
    effort: Optional[str] = Field(default=None, max_length=20)
    good_for: Optional[Literal["quick", "everyday", "hard"]] = None
    at: Optional[int] = Field(default=None, ge=0, le=choice.MAX_MODELS)


class Settings(Body):
    """The same three things as whole values, as a setting holds them: a model by the name `choice.names` gives it."""
    on: Optional[bool] = None
    models: Optional[list[str]] = Field(default=None, max_length=choice.MAX_MODELS)
    good_for: Optional[list[str]] = Field(default=None, max_length=choice.MAX_MODELS)


class Use(Body):
    endpoint_id: str = Field(min_length=1, max_length=120)
    model: Optional[str] = Field(default=None, max_length=200)


@contextlib.contextmanager
def _guard():
    try:
        yield
    except choice.ChoiceError as error:
        raise HTTPException(error.status, str(error))
    except choice.OffList as error:
        raise HTTPException(409, str(error))


def _bot(bot_id: str, user: str) -> dict:
    if not host_features.enabled(choice.FEATURE):
        raise HTTPException(404, "This is not available on this Kairos.")
    return bot_attention.require_bot(bot_id, user)


def _is_theirs(row: dict, user: str) -> bool:
    """The job's owner; one kept without a name is its bot's owner's."""
    if row.get("owner"):
        return row["owner"] == user
    try:
        bot_attention.require_bot(row["bot_id"], user)
    except HTTPException:
        return False
    return True


def _hold(hold_id: str, user: str) -> dict:
    row = holds.get(hold_id)
    if row is None or not _is_theirs(row, user):
        raise HTTPException(404, "That job is not waiting.")
    return row


@router.get("/api/bots/{bot_id}/models")
async def models(bot_id: str, fresh: bool = False, user: str = Depends(require_user)) -> dict:
    return await asyncio.to_thread(choice.view, _bot(bot_id, user), fresh=fresh)


@router.get("/api/bots/{bot_id}/models/addable")
async def addable(bot_id: str, user: str = Depends(require_user)) -> dict:
    return {"accounts": await asyncio.to_thread(choice.addable, _bot(bot_id, user))}


@router.post("/api/bots/{bot_id}/models")
async def change(bot_id: str, body: Change, user: str = Depends(require_user)) -> dict:
    _bot(bot_id, user)
    with _guard():
        bot = choice.change(bot_id, body.op, body.model_dump(exclude={"op"}, exclude_none=True))
    return await asyncio.to_thread(choice.view, bot)


@router.put("/api/bots/{bot_id}/models")
def put_settings(bot_id: str, body: Settings, user: str = Depends(require_user)) -> dict:
    _bot(bot_id, user)
    with _guard():
        return choice.view(choice.set_whole(bot_id, **body.model_dump(exclude_none=True)))


@router.get("/api/bot-model-holds")
async def waiting(user: str = Depends(require_user)) -> dict:
    rows = [r for r in holds.every() if _is_theirs(r, user)]
    return {"holds": [v for v in await asyncio.to_thread(lambda: [holds.view(r) for r in rows]) if v]}


@router.post("/api/bot-model-holds/{hold_id}/retry")
async def retry(hold_id: str, user: str = Depends(require_user)) -> dict:
    _hold(hold_id, user)
    return {"hold": await holds.retry(hold_id)}


@router.post("/api/bot-model-holds/{hold_id}/use")
async def use(hold_id: str, body: Use, user: str = Depends(require_user)) -> dict:
    """"Use another model": the person adds it to the list, and the job starts with it."""
    row = _hold(hold_id, user)
    bot = _bot(row["bot_id"], user)
    with _guard():
        if not any(choice.key(e) == choice.key(body.model_dump()) for e in choice.allowed(bot)):
            choice.change(bot["id"], "add", body.model_dump(exclude_none=True))
    return {"hold": await holds.retry(hold_id)}


@router.post("/api/bot-model-holds/{hold_id}/cancel")
async def cancel(hold_id: str, user: str = Depends(require_user)) -> dict:
    _hold(hold_id, user)
    return {"cancelled": await holds.cancel(hold_id)}
