"""Routes for the 2.4.0 audit-gap Bots and Teams features. Each answers 404 (or the typed unavailable result, with
`typed_unavailable`) while its host feature is off; every one is the signed-in owner's own work only, through the
same ownership checks the existing routes use. Nothing here runs a model or starts a card."""
import asyncio
import contextlib
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field

from core import host_features
from core.auth import auth_manager
from core.middleware import require_user
from core.unavailable import Unavailable, response as unavailable_response

router = APIRouter(tags=["bot-gaps"])


class Body(BaseModel):
    model_config = ConfigDict(extra="forbid")


def _need(name: str, capability: str = "", recovery: str = "") -> None:
    if not host_features.enabled(name):
        raise HTTPException(404, "This is not available on this Kairos.")


@contextlib.contextmanager
def _guard():
    from services import bot_cost_ceiling, bot_card_states, bot_handoff_recovery, bot_room_takeover
    from core import bot_assignments
    try:
        yield
    except KeyError:
        raise HTTPException(404, "not found")
    except (bot_card_states.Refused, bot_handoff_recovery.Refused, bot_room_takeover.Refused,
            bot_cost_ceiling.Refused, bot_assignments.Refused, ValueError) as error:
        raise HTTPException(409 if not isinstance(error, (bot_cost_ceiling.Refused,)) else 400, str(error))
    except Unavailable as error:
        raise HTTPException(424, error.reason)


def _owned(aid: str, user: str) -> dict:
    from routes.bot_peer_routes import owned_assignment
    return owned_assignment(aid, user)


# -- a job: decline, recover, ceiling, due ------------------------------------------------------------------------------

class Decline(Body):
    feedback: str = Field(min_length=1, max_length=4000)


@router.post("/api/bot-assignments/{aid}/decline")
def decline(aid: str, body: Decline, user: str = Depends(require_user)):
    _need("card_state_flow")
    from services import bot_card_states
    with _guard():
        _owned(aid, user)
        return bot_card_states.decline(aid, body.feedback)


@router.get("/api/bot-assignments/{aid}/state")
def state(aid: str, user: str = Depends(require_user)):
    _need("card_state_flow")
    from services import bot_card_states
    from services.task_service import task_service
    with _guard():
        node = _owned(aid, user)
        return bot_card_states.state(node, task_service.get_task(node.get("card_id")) if node.get("card_id") else None)


@router.get("/api/bot-assignments/{aid}/recovery")
def recovery(aid: str, user: str = Depends(require_user)):
    _need("handoff_partial_finish")
    from services import bot_handoff_recovery
    with _guard():
        return bot_handoff_recovery.options(_owned(aid, user))


@router.post("/api/bot-assignments/{aid}/finish-partial")
def finish_partial(aid: str, user: str = Depends(require_user)):
    _need("handoff_partial_finish")
    from services import bot_handoff_recovery
    with _guard():
        _owned(aid, user)
        return bot_handoff_recovery.finish_partial(aid)


class Ceiling(Body):
    usd: float | None = Field(default=None, gt=0, le=100000)


@router.get("/api/bot-assignments/{aid}/cost-ceiling")
def get_cost_ceiling(aid: str, user: str = Depends(require_user)):
    _need("team_cost_ceiling")
    from services import bot_cost_ceiling
    with _guard():
        return bot_cost_ceiling.view(_owned(aid, user)["root_id"])


@router.put("/api/bot-assignments/{aid}/cost-ceiling")
def put_cost_ceiling(aid: str, body: Ceiling, user: str = Depends(require_user)):
    _need("team_cost_ceiling")
    from services import bot_cost_ceiling
    with _guard():
        root = _owned(aid, user)["root_id"]
        bot_cost_ceiling.set_ceiling(root, body.usd)
        return bot_cost_ceiling.view(root)


class Due(Body):
    due_at: float | None = Field(default=None, ge=0)


@router.put("/api/bot-assignments/{aid}/due")
def put_due(aid: str, body: Due, user: str = Depends(require_user)):
    _need("team_work_fields")
    from core import bot_assignments
    with _guard():
        _owned(aid, user)
        return {"due_at": bot_assignments.update(aid, due_at=body.due_at).get("due_at")}


# -- rooms -----------------------------------------------------------------------------------------------------------

def _room(room_id: str, user: str) -> dict:
    from services import bot_rooms
    return bot_rooms.get(room_id, user)


@router.get("/api/bot-rooms/{room_id}/work")
def room_work(room_id: str, user: str = Depends(require_user)):
    _need("bots_room_work")
    from services import bot_room_work
    with _guard():
        return bot_room_work.view(user, room_id)


@router.get("/api/bot-rooms/{room_id}/quiet")
def room_quiet(room_id: str, user: str = Depends(require_user)):
    _need("room_guard_split")
    from services import bot_room_quiet
    with _guard():
        _room(room_id, user)
        return bot_room_quiet.measure(room_id)


@router.get("/api/bot-rooms/{room_id}/guard-log")
def room_guard_log(room_id: str, user: str = Depends(require_user)):
    _need("room_guard_split")
    from services import bot_room_quiet
    with _guard():
        _room(room_id, user)
        return {"decisions": bot_room_quiet.decisions(room_id)}


@router.get("/api/bot-rooms/{room_id}/takeover")
def takeover_status(room_id: str, user: str = Depends(require_user)):
    _need("room_private_takeover")
    from services import bot_room_takeover
    with _guard():
        _room(room_id, user)
        return bot_room_takeover.status(room_id)


@router.post("/api/bot-rooms/{room_id}/takeover")
def takeover_start(room_id: str, user: str = Depends(require_user)):
    _need("room_private_takeover")
    from services import bot_room_takeover
    with _guard():
        return bot_room_takeover.start(room_id, user)


@router.delete("/api/bot-rooms/{room_id}/takeover")
def takeover_end(room_id: str, user: str = Depends(require_user)):
    _need("room_private_takeover")
    from services import bot_room_takeover
    with _guard():
        return bot_room_takeover.end(room_id, user)


# -- changes ---------------------------------------------------------------------------------------------------------

@router.get("/api/bot-team/changes/{ident}/undo-scopes")
def undo_scopes(ident: str, user: str = Depends(require_user)):
    _need("removal_revokes_queued")
    from services import bot_access_revoke, bot_team_changes
    with _guard():
        return bot_access_revoke.undo_scopes(bot_team_changes.get(ident, user))


# -- one bot ---------------------------------------------------------------------------------------------------------

def _bot(bot_id: str, user: str) -> dict:
    from services.agent_service import agent_service
    bot = agent_service.get(bot_id)
    if not bot or bot.get("owner_user") not in (None, user):
        raise KeyError(bot_id)
    return bot


@router.get("/api/agents/archived-counts")
def archived_counts(user: str = Depends(require_user)):
    _need("bots_archived_counts")
    from services import bot_archived_counts
    return {"bots": bot_archived_counts.counts(user)}


@router.get("/api/agents/{bot_id}/profile-card")
def profile_card(bot_id: str, user: str = Depends(require_user)):
    _need("bot_profile_v2")
    from services import bot_profile_card
    with _guard():
        _bot(bot_id, user)
        return bot_profile_card.card(bot_id, user)


class Switches(Body):
    post: bool | None = None
    spend: bool | None = None
    delete: bool | None = None


@router.get("/api/agents/{bot_id}/outward-switches")
def get_switches(bot_id: str, user: str = Depends(require_user)):
    """The switches in force and which of them the person has set (services/bot_outward.py)."""
    _need("bot_outward_switches")
    from services import bot_outward
    with _guard():
        _bot(bot_id, user)
        return bot_outward.read(bot_id, user)


@router.put("/api/agents/{bot_id}/outward-switches")
def put_switches(bot_id: str, body: Switches, user: str = Depends(require_user)):
    _need("bot_outward_switches")
    from services import bot_outward
    with _guard():
        _bot(bot_id, user)
        return bot_outward.write(bot_id, body.model_dump(exclude_none=True), user)


class EditImpact(Body):
    changes: dict = Field(default_factory=dict, max_length=40)


@router.post("/api/agents/{bot_id}/edit-impact")
def edit_impact(bot_id: str, body: EditImpact, user: str = Depends(require_user)):
    _need("bot_edit_impact")
    from services import bot_edit_impact
    with _guard():
        _bot(bot_id, user)
        return bot_edit_impact.impact(bot_id, body.changes, user)


class DryRun(Body):
    samples: dict = Field(default_factory=dict, max_length=20)


@router.post("/api/bot-routines/{routine_id}/dry-run")
def routine_dry_run(routine_id: str, body: DryRun, user: str = Depends(require_user)):
    _need("routine_dry_run")
    from services import bot_routine_dry_run, bot_routines, routine_access
    with _guard():
        task = bot_routines.get_routine_task(user, auth_manager.is_admin(user), routine_id)
        return routine_access.for_person(task, bot_routine_dry_run.dry_run(task, body.samples), user)


class Preview(Body):
    voice: Optional[str] = Field(default=None, min_length=1, max_length=200)    # a bot's voice_id; None: the default voice


@router.post("/api/bot-voice/preview")
async def voice_preview(body: Preview, user: str = Depends(require_user)):
    """A short sample of a bot's voice, as the bot speaks. With no voice engine set up, a typed unavailable answer; with
    ElevenLabs too, because a press here never costs money."""
    _need("bot_voice_preview")
    from core import call_voices, kokoro_voice
    from services import bot_voice
    engine = await asyncio.to_thread(call_voices.configuration)
    if engine.get("protocol") == "elevenlabs":
        return unavailable_response(Unavailable("voice_preview", "This bot speaks through ElevenLabs, and a sample would use your credits.",
                                                "Press Read aloud on one of its replies to hear it.", "voice"))
    if not engine.get("url"):
        why = (await asyncio.to_thread(kokoro_voice.ready))[1]
        return unavailable_response(Unavailable("voice_preview", why or "No local voice is installed on this computer.",
                                                "Set up a voice in Settings > Models and voice > Speech and voice.", "voice"))
    try:
        audio = await bot_voice.sample(body.voice)
    except Exception:
        return unavailable_response(Unavailable("voice_preview", "The voice could not make a sample.",
                                                "Try another voice, or check the voice engine.", "voice"))
    return Response(audio, media_type="audio/wav", headers={"Cache-Control": "private, no-store"})
