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
from services.front_desk import called
from services import front_desk_proactive as proactive

router = APIRouter(prefix="/api/front-desk", tags=["front-desk-watch"])


def owner(user: str = Depends(require_user)):
    watch.require_owner(user)
    return user


class WatchSources(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mail: bool | None = None
    calendar: bool | None = None
    files: bool | None = None


class Settings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    morning_on: bool | None = None
    morning_time: Annotated[str, Field(pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")] | None = None
    enabled: bool | None = None
    sources: WatchSources | None = None                                     # kip_settings_v2
    cadence: Literal["live", "hourly", "morning"] | None = None             # kip_settings_v2


class Rules(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kinds: dict[Literal["read_files", "edit_files", "run_commands", "browse_web", "use_computer", "send_messages",
                        "spend_money", "delete_forever"], Literal["ask", "auto", "never"]] = Field(max_length=8)


class Safety(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ask_before_send: bool | None = None
    never_spend: bool | None = None
    never_delete: bool | None = None


class Forget(BaseModel):
    model_config = ConfigDict(extra="forbid")
    confirm: Literal["forget"]


def _kip_settings():
    from services import kip_settings
    if not kip_settings.enabled():
        raise HTTPException(404, "Not available on this Kairos.")
    return kip_settings


@router.get("/rules")
def get_rules(user: str = Depends(owner)):
    """Kip's Custom rules: what he may do without asking, per kind (services/kip_settings.py)."""
    return _kip_settings().rules()


@router.patch("/rules")
def patch_rules(body: Rules, user: str = Depends(owner)):
    try:
        return _kip_settings().save_rules(body.kinds)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error


@router.get("/safety")
def get_safety(user: str = Depends(owner)):
    return _kip_settings().safety()


@router.patch("/safety")
def patch_safety(body: Safety, user: str = Depends(owner)):
    return _kip_settings().save_safety(body.model_dump(exclude_none=True))


@router.get("/export")
def export(user: str = Depends(owner)):
    """What Kip knows, as a file to keep (his notebook, standing instructions, reminders)."""
    import json
    from fastapi.responses import Response
    try:
        data = _kip_settings().export()
    except LookupError as error:
        raise HTTPException(404, str(error)) from error
    return Response(json.dumps(data, ensure_ascii=False, indent=2), media_type="application/json",
                    headers={"Content-Disposition": 'attachment; filename="kip-export.json"', "Cache-Control": "no-store"})


@router.post("/forget")
def forget(body: Forget, user: str = Depends(owner)):
    """Forget everything Kip noted: his notebook. Standing instructions, settings and reminders stay."""
    try:
        return _kip_settings().forget()
    except LookupError as error:
        raise HTTPException(404, str(error)) from error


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
    values = body.model_dump(exclude_none=True)
    if ("sources" in values or "cadence" in values):
        _kip_settings()
    return watch.settings(**values)


@router.get("/opportunities")
def opportunities(user: str = Depends(owner)):
    """Kip's opportunities in shadow, each with a dry run of contacting you now (2.4.0); 404 while kip_shadow is off.
    Nothing here sends anything."""
    from services import kip_opportunities
    if not kip_opportunities.enabled():
        raise HTTPException(404, "Not available on this Kairos.")
    return kip_opportunities.listing()


# -- 2.4.0 Kip §3 and §4, Bots §1 (each 404 while its host feature is off; owner only; nothing here sends) ----------

def _need(feature: str):
    from core import host_features
    if not host_features.enabled(feature):
        raise HTTPException(404, "Not available on this Kairos.")


@router.get("/jobs/{correlation_id}")
def kip_job(correlation_id: str, user: str = Depends(owner)):
    """Work Kip routed, by its correlation id (the job's root assignment): state, outcome, steps, usage."""
    _need("kip_job_correlation")
    from services import kip_jobs
    found = kip_jobs.summary(correlation_id)
    if found is None:
        raise HTTPException(404, f"No such job of {called()}'s.")
    return found


@router.get("/contacts")
def kip_contacts(user: str = Depends(owner)):
    """Kip's contact intents: each one's state after its last recheck. Sends nothing."""
    _need("kip_contact_intents")
    from services import kip_contact
    return {"items": kip_contact.listing(), "live": kip_contact.enabled(kip_contact.LIVE)}


@router.get("/receipts")
def kip_receipts(user: str = Depends(owner)):
    _need("kip_contact_intents")
    from services import kip_contact
    return {"items": kip_contact.receipts()}


class ContactRules(BaseModel):
    model_config = ConfigDict(extra="forbid")
    sms: bool | None = None
    urgent_call: bool | None = None


class Answer(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["answered", "voicemail", "missed", "reply"]
    words: Annotated[str, Field(max_length=300)] = ""


class Decide(BaseModel):
    model_config = ConfigDict(extra="forbid")
    approve: bool
    preview: Annotated[str, Field(max_length=4000)]
    recipients: list[Annotated[str, Field(max_length=200)]] = Field(default_factory=list, max_length=50)


@router.get("/contact-rules")
def kip_contact_rules(user: str = Depends(owner)):
    """The owner's rules for texts and the urgent call, and exactly what they would do now (a dry run)."""
    _need("kip_contact_intents")
    from services import kip_contact
    return {**kip_contact.rule_preview()}


@router.patch("/contact-rules")
def kip_contact_rules_save(body: ContactRules, user: str = Depends(owner)):
    """The owner changes a rule. Only the owner can: here, or by answering the card a chat puts up."""
    _need("kip_contact_intents")
    from services import kip_contact
    try:
        kip_contact.save_rules({k: v for k, v in body.model_dump().items() if v is not None})
    except ValueError as error:
        raise HTTPException(400, str(error))
    return kip_contact.rule_preview()


@router.post("/contacts/{key}/answer")
def kip_contact_answer(key: str, body: Answer, user: str = Depends(owner)):
    """An answer (through Voice or a reply) routed to the opportunity it was about. A voicemail, a missed call or an
    ambiguous reply keeps the draft private."""
    _need("kip_contact_intents")
    from services import kip_contact
    try:
        return kip_contact.answer(key, kind=body.kind, words=body.words)
    except KeyError:
        raise HTTPException(404, "No such contact.")


@router.get("/contacts/{key}/reopen")
def kip_contact_reopen(key: str, user: str = Depends(owner)):
    """Reopening a finished piece of work: its receipt, contact, evidence and private preparation as they were kept."""
    _need("kip_contact_intents")
    from services import kip_contact
    found = kip_contact.reopen(key)
    if found is None:
        raise HTTPException(404, "No such contact.")
    return found


@router.get("/decisions")
def kip_decision_list(user: str = Depends(owner)):
    _need("kip_contact_intents")
    from services import kip_contact
    items = kip_contact.decisions()
    # `names` is beside the cards, never in them: approving sends back the recipients as the record holds them.
    return {"items": items, "names": kip_contact.contact_names(items)}


@router.post("/decisions/{decision_id}")
def kip_decision_act(decision_id: str, body: Decide, user: str = Depends(owner)):
    """The person approves or declines a decision card. Approving checks the bound preview, recipients and expiry
    again: a changed one needs a fresh review."""
    _need("kip_contact_intents")
    from services import kip_contact
    return kip_contact.decide(decision_id, body.approve, preview=body.preview, recipients=body.recipients, actor=user)


@router.get("/prepared")
def kip_prepared(user: str = Depends(owner)):
    _need("kip_private_prep")
    from services import kip_prep
    return {"items": kip_prep.listing()}


@router.get("/prepared/{ident}")
def kip_prepared_one(ident: str, user: str = Depends(owner)):
    """One preparation whole, its draft too: behind the person's own sign-in only (core/phone_devices.py DESKTOP_ONLY).
    `dry_run`: how Kip would have told them, while kip_shadow is on. Sends nothing."""
    _need("kip_private_prep")
    from services import kip_opportunities, kip_prep
    row = kip_prep.get(ident)
    if row is None:
        raise HTTPException(404, f"{called()} no longer has this. It was put away, or its source was turned off.")
    run = None
    if kip_opportunities.enabled():
        run = next((o["preview"] for o in kip_opportunities.listing()["items"] if o.get("occurrence") == ident), None)
    return {"item": row, "dry_run": run}


@router.post("/prepared/{ident}/done")
def kip_prepared_done(ident: str, user: str = Depends(owner)):
    """The person is done with it: it leaves Today. Nothing is sent and nothing else changes."""
    _need("kip_private_prep")
    from services import kip_prep
    if kip_prep.get(ident) is None:
        raise HTTPException(404, f"{called()} no longer has this. It was put away, or its source was turned off.")
    kip_prep.close(ident)
    return {"ok": True}


@router.get("/opportunities/{opportunity_id}/details")
def kip_details(opportunity_id: str, user: str = Depends(owner)):
    """The sensitive details of one opportunity. Behind the person's own sign-in only: a text, a link or a paired
    phone's token never opens them."""
    _need("kip_flow")
    from services import kip_flow
    found = kip_flow.details(opportunity_id)
    if found is None:
        raise HTTPException(404, "No such opportunity.")
    return found


class RoutinePreview(BaseModel):
    model_config = ConfigDict(extra="forbid")
    bot_id: Annotated[str, Field(max_length=80)] | None = None
    name: Annotated[str, Field(max_length=120)]
    instructions: Annotated[str, Field(max_length=4000)]
    schedule: dict
    checks: list[Literal["calendar", "mail", "runs", "files"]] = Field(default_factory=list, max_length=4)
    access: Literal["normal", "read-and-draft"] | None = None
    duration_minutes: int | None = None
    timeout_minutes: int | None = None
    report: Literal["notable", "always"] | None = None


@router.post("/routine-preview")
def kip_routine_preview(body: RoutinePreview, user: str = Depends(owner)):
    """What a routine would do, before it is enabled: the exact rule, sources, time zone, limits, expiry and next runs.
    Creates nothing."""
    _need("kip_routine_preview")
    from services import kip_routine_preview
    from services.bot_routines import RoutineError
    if body.bot_id and body.bot_id != watch.bot_id():
        raise HTTPException(404, f"Only {called()}'s own routines are previewed here.")
    try:
        return kip_routine_preview.preview({k: v for k, v in body.model_dump().items() if v is not None and k != "bot_id"})
    except RoutineError as error:
        raise HTTPException(error.status, str(error))


@router.get("/plans")
def kip_plan_list(user: str = Depends(owner)):
    _need("kip_plans")
    from services import kip_plans
    return {"items": kip_plans.listing()}


@router.post("/plans/{plan_id}/cancel")
def kip_plan_cancel(plan_id: str, user: str = Depends(owner)):
    """The person cancels a plan of Kip's: steps not handed on stop, running work is cancelled, finished is reported."""
    _need("kip_plans")
    from services import kip_plans
    try:
        return kip_plans.cancel(plan_id)
    except KeyError:
        raise HTTPException(404, "No such plan.")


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
