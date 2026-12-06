"""Front-desk lifecycle and roster. Startup seeding is not a GET side effect."""
import asyncio

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from core.middleware import require_user
from services import front_desk, front_desk_onboarding, front_desk_routing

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


@router.get("/look-options")
async def look_options(user: str = Depends(require_user)):
    """Whether Kip's look picker can paint a picture (an image connection is saved, today's limit is not used up)."""
    _require_owner(user)
    return await asyncio.to_thread(front_desk.look_options)


class OnboardingBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["begin", "name", "keep", "skip", "skip_all", "resume", "done"]
    name: str | None = Field(default=None, max_length=200)


@router.get("/onboarding")
async def get_onboarding(user: str = Depends(require_user)):
    """Where Kip's first-run setup stands, for this account only."""
    _require_owner(user)
    if await asyncio.to_thread(front_desk.bot_id) is None:
        raise HTTPException(404, "Front desk not found")
    return await asyncio.to_thread(front_desk_onboarding.view)


@router.post("/onboarding")
async def post_onboarding(body: OnboardingBody, user: str = Depends(require_user)):
    """One answer to a setup card: begin, a name, keep, skip, skip everything, or continue after a skip."""
    _require_owner(user)
    try:
        return await asyncio.to_thread(lambda: front_desk_onboarding.act(body.action, name=body.name, user=user))
    except LookupError as error:
        raise HTTPException(404, str(error)) from error
    except ValueError as error:
        raise HTTPException(409 if "already exists" in str(error) else 400, str(error)) from error
