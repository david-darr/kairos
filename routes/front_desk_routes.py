"""Front-desk lifecycle and roster. Startup seeding is not a GET side effect."""
import asyncio

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from core.middleware import require_user
from services import front_desk, front_desk_routing

router = APIRouter(prefix="/api/front-desk", tags=["front-desk"])


class EnsureBody(BaseModel):
    model_config = ConfigDict(extra="forbid")


@router.post("/ensure")
def ensure(body: EnsureBody = EnsureBody(), user: str = Depends(require_user)):
    try:
        agent = front_desk.ensure(restore=True)
    except ValueError as error:
        raise HTTPException(409, str(error)) from error
    return {"agent": agent, "bot_id": agent["id"], "main_thread_id": front_desk.main_thread_id()}


@router.get("/state")
def state(user: str = Depends(require_user)):
    return front_desk.state()


@router.get("/roster")
def roster(user: str = Depends(require_user)):
    return front_desk_routing.roster()


def _require_owner(user):
    from services import front_desk_watch
    front_desk_watch.require_owner(user)


class CompanionBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, max_length=200)
    look: dict | None = None


@router.get("/companion")
async def get_companion(user: str = Depends(require_user)):
    """Kip's name, look, state and unread count for the sidebar, the chat header and the picker. The owner is the
    signed-in person's own account: nothing in a request names it."""
    _require_owner(user)
    value = await asyncio.to_thread(front_desk.companion, user)
    if value is None:
        raise HTTPException(404, "Front desk not found")
    return value


@router.post("/companion")
async def save_companion(body: CompanionBody, user: str = Depends(require_user)):
    """Save Kip's name and/or look. Only what the body names changes."""
    _require_owner(user)
    fields = body.model_fields_set & {"name", "look"}
    try:
        return await asyncio.to_thread(lambda: front_desk.save_companion(
            name=body.name if "name" in fields else None, look=body.look if "look" in fields else None, user=user))
    except LookupError as error:
        raise HTTPException(404, str(error)) from error
    except ValueError as error:
        from services.bot_record import BotConflict
        message = str(error)
        raise HTTPException(409 if isinstance(error, BotConflict) or "already exists" in message else 400, message) from error
