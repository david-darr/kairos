"""Watch, brief and person-operated saved draft actions."""
import asyncio
from typing import Annotated, Literal
from zoneinfo import ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from core import google_workspace as google, microsoft_graph as graph
from core.middleware import local_api_base, require_user
from routes import google_routes, microsoft_routes
from services import front_desk_watch as watch, front_desk_brief as brief, front_desk_drafts as drafts, front_desk_panel as panel
from services import front_desk_access as access
from services import front_desk_proactive as proactive

router = APIRouter(prefix="/api/front-desk", tags=["front-desk-watch"])


def owner(user: str = Depends(require_user)):
    watch.require_owner(user)
    return user


class Settings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    morning_on: bool | None = None
    morning_time: Annotated[str, Field(pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")] | None = None
    enabled: bool | None = None


class DailySettings(Settings):
    model_endpoint_id: str | None = Field(default=None, min_length=1, max_length=120)


class Presence(BaseModel):
    model_config = ConfigDict(extra="forbid")
    zone: str = Field(min_length=1, max_length=100)
    language: str = Field(default="en", min_length=2, max_length=20, pattern=r"^[A-Za-z-]+$")


AccessKind = Literal["mail", "calendar", "files", "contacts"]
AccessProvider = Literal["google", "microsoft", "imap", "local"]


class SignIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reads: list[AccessKind] = Field(min_length=1, max_length=4)
    login_hint: str | None = Field(default=None, max_length=254)


class Switches(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mail: bool | None = None
    calendar: bool | None = None
    files: bool | None = None
    contacts: bool | None = None


@router.get("/access")
def get_access(user: str = Depends(owner)):
    return access.status(user)


@router.post("/access/{provider}/start")
async def start_access(provider: Literal["google", "microsoft"], body: SignIn, user: str = Depends(owner)):
    reads = tuple(dict.fromkeys(body.reads))
    try:
        if provider == "google":
            if not google.configured():
                raise HTTPException(409, access.status(user)["providers"]["google"])
            url = google.start_sign_in(local_api_base() + google_routes.CALLBACK, user, add=True, kip_reads=reads)
        else:
            url = graph.start_sign_in(microsoft_routes.redirect_uri(), user, [kind + "_read" for kind in reads],
                                      login_hint=body.login_hint,
                                      then=lambda ident: access.connected(user, provider, ident, reads))
    except (google.GoogleError, graph.MicrosoftError) as error:
        raise HTTPException(error.status, str(error)) from error
    return {"url": url}


@router.patch("/access/{provider}/{account_id}")
def set_access(provider: AccessProvider, account_id: str, body: Switches, user: str = Depends(owner)):
    try:
        return access.set_switches(user, provider, account_id, body.model_dump(exclude_none=True))
    except KeyError as error:
        problem(error)


def problem(error):
    if isinstance(error, KeyError):
        raise HTTPException(404, "Item not found") from error
    raise HTTPException(409, str(error)) from error


@router.get("/watch")
async def get_watch(user: str = Depends(owner)):
    return await asyncio.to_thread(watch.state)


@router.post("/watch/run-now")
async def run_now(user: str = Depends(owner)):
    try:
        return await asyncio.to_thread(watch.run_now)
    except ValueError as error:
        problem(error)


@router.patch("/watch/settings")
def settings(body: Settings, user: str = Depends(owner)):
    return watch.settings(**body.model_dump(exclude_none=True))


@router.get("/daily")
def get_daily(user: str = Depends(owner)):
    return proactive.settings()


@router.patch("/daily")
def set_daily(body: DailySettings, user: str = Depends(owner)):
    try:
        if "model_endpoint_id" in body.model_fields_set:
            proactive.set_model(body.model_endpoint_id)
        watch.settings(**body.model_dump(exclude={"model_endpoint_id"}, exclude_none=True))
        return proactive.settings()
    except ValueError as error:
        problem(error)


@router.post("/daily/notes/{note_key}/items/{item_id}/{action}")
async def offer_action(note_key: str, item_id: str, action: Literal["do-it", "not-now", "dont-suggest"],
                       user: str = Depends(owner)):
    try:
        return proactive.act(user, note_key, item_id, action)
    except (KeyError, ValueError) as error:
        problem(error)


@router.get("/panel")
async def get_panel(user: str = Depends(owner)):
    """What Kip's Details panel shows: its accounts, quiet hours, devices and recent activity. This person's own, read only."""
    return await asyncio.to_thread(panel.view, user)


@router.get("/brief")
async def get_brief(user: str = Depends(owner)):
    return await brief.refresh("open")


@router.get("/today")
async def get_today(user: str = Depends(owner)):
    """The brief's sections for the desktop Today panel, read only: nothing is posted to the chat."""
    return await brief.refresh("today", post=False)


@router.post("/presence")
async def presence(body: Presence, user: str = Depends(owner)):
    try:
        return await brief.presence(body.zone, body.language)
    except (ValueError, ZoneInfoNotFoundError):
        raise HTTPException(422, "Choose a valid time zone") from None


@router.get("/drafts")
def get_drafts(user: str = Depends(owner)):
    return {"drafts": drafts.list_drafts()}


@router.post("/brief/rows/{ident}/dismiss")
async def dismiss(ident: str, user: str = Depends(owner)):
    try:
        return await brief.dismiss(ident)
    except (KeyError, ValueError) as error:
        problem(error)


@router.post("/brief/rows/{ident}/draft")
async def draft(ident: str, user: str = Depends(owner)):
    try:
        return await brief.draft(ident)
    except (KeyError, ValueError) as error:
        problem(error)


@router.post("/drafts/{ident}/send")
async def send_draft(ident: str, user: str = Depends(owner)):
    try:
        return await drafts.send(ident, user)
    except (KeyError, ValueError) as error:
        problem(error)


@router.delete("/drafts/{ident}")
def discard_draft(ident: str, user: str = Depends(owner)):
    try:
        return drafts.discard(ident)
    except (KeyError, ValueError) as error:
        problem(error)
