"""Peer reach and the assignment tree. Static paths precede bot IDs."""
import contextlib
import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field

from core.middleware import require_user
from core import bot_assignments
from core.session_manager import session_manager
from services import bot_peers, bot_record
from services.agent_service import agent_service

router = APIRouter(tags=["bot-peers"])


class Body(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ReachBody(Body):
    mode: Literal["all", "listed", "none"]
    peers: list[str] = Field(default_factory=list, max_length=100)
    acknowledge_scope: bool = False
    expected_revision: int = Field(ge=0)
    approve_peer_comms: bool | None = None


class LoopBody(Body):
    enabled: bool
    steer_at: int = Field(ge=2, le=1000)
    stop_at: int | None = Field(default=None, ge=2, le=1000)


class CancelBody(Body):
    expected_run_id: str | None = Field(default=None, max_length=80)


@contextlib.contextmanager
def guard():
    try:
        yield
    except bot_record.BotConflict as error:
        raise HTTPException(409, str(error))
    except bot_peers.StateUnavailable as error:
        raise HTTPException(503, str(error))
    except KeyError:
        raise HTTPException(404, "not found")
    except (ValueError, PermissionError) as error:
        raise HTTPException(400, str(error))


def owned_bot(bot_id, user):
    bot = agent_service.get(bot_id)
    if not bot or bot.get("owner_user") not in (None, user):
        raise KeyError(bot_id)
    return bot


def owned_assignment(aid, user):
    node = bot_assignments.get(aid)
    if not node:
        raise KeyError(aid)
    sid = node["requester"].get("session_id")
    session = session_manager.get_session(sid) if sid else None
    if not session or session.get("owner_user") not in (None, user):
        raise KeyError(aid)
    return node


@router.get("/api/bot-peers/loop-guard")
def get_loop(user: str = Depends(require_user)):
    with guard():
        return bot_peers.state()["loop_guard"]


@router.put("/api/bot-peers/loop-guard")
def put_loop(body: LoopBody, user: str = Depends(require_user)):
    with guard():
        return bot_peers.save_loop(body.model_dump())


@router.get("/api/bot-peers/{bot_id}/reach")
def get_reach(bot_id: str, user: str = Depends(require_user)):
    with guard():
        return bot_peers.view(owned_bot(bot_id, user))


@router.put("/api/bot-peers/{bot_id}/reach")
def put_reach(bot_id: str, body: ReachBody, user: str = Depends(require_user)):
    with guard():
        owned_bot(bot_id, user)
        return bot_peers.set_reach(bot_id, **body.model_dump())


@router.get("/api/bot-peers/{bot_id}/roster")
def get_roster(bot_id: str, user: str = Depends(require_user)):
    with guard():
        return {"peers": bot_peers.roster(owned_bot(bot_id, user))}


@router.get("/api/bot-assignments")
def list_assignments(bot_id: str | None = None, root_id: str | None = None, status: str | None = Query(default=None, max_length=30),
                     user: str = Depends(require_user)):
    with guard():
        if bot_id:
            owned_bot(bot_id, user)
        rows = []
        for node in bot_assignments.tree(root_id, bot_id=bot_id, status=status):
            try:
                owned_assignment(node["id"], user)
            except KeyError:
                continue
            rows.append(node)
        return {"assignments": rows}


# -- 2.4.0 Bots, third set: a room's work for the person (host feature bots_room_review) ----------------------------

def _room_review():
    from services import bot_room_review
    if not bot_room_review.enabled():
        raise HTTPException(404, "This view is not available on this Kairos.")
    return bot_room_review


@contextlib.contextmanager
def _review_guard():
    from services import bot_room_review
    try:
        with guard():
            yield
    except bot_room_review.Refused as refused:
        raise HTTPException(refused.status, str(refused))
    except bot_assignments.Refused as refused:
        raise HTTPException(409, str(refused))


class Reassign(BaseModel):
    model_config = ConfigDict(extra="forbid")
    to_bot_id: str = Field(min_length=1, max_length=64)
    review_handoff: bool = False


class Pin(BaseModel):
    model_config = ConfigDict(extra="forbid")
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    text: str = Field(min_length=1, max_length=2000)
    revision: int | None = Field(default=None, ge=1, le=1000)
    path: str | None = Field(default=None, max_length=1024)


class Verdict(BaseModel):
    model_config = ConfigDict(extra="forbid")
    verdict: Literal["approve", "feedback"]
    text: str = Field(default="", max_length=4000)


@router.get("/api/bot-assignments/{aid}/candidates")
def assignment_candidates(aid: str, user: str = Depends(require_user)):
    review = _room_review()
    with _review_guard():
        return {"candidates": review.candidates(owned_assignment(aid, user), user)}


@router.post("/api/bot-assignments/{aid}/reassign")
def reassign_assignment(aid: str, body: Reassign, user: str = Depends(require_user)):
    review = _room_review()
    with _review_guard():
        return review.reassign(owned_assignment(aid, user), user, body.to_bot_id, body.review_handoff)


@router.get("/api/bot-assignments/{aid}/files")
def assignment_files(aid: str, user: str = Depends(require_user)):
    review = _room_review()
    with _review_guard():
        node = owned_assignment(aid, user)
        return {"assignment": review.view(node), "files": review.revisions(node)}


@router.get("/api/bot-assignments/{aid}/files/{n}")
def assignment_file(aid: str, n: int, path: str = Query(min_length=1, max_length=1024),
                    user: str = Depends(require_user)):
    from fastapi.responses import Response
    review = _room_review()
    with _review_guard():
        data, kind = review.file_bytes(owned_assignment(aid, user), path, n)
    # A bot wrote this file: never run it as a page here.
    return Response(data, media_type=kind, headers={"Cache-Control": "private, no-store",
                                                    "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'",
                                                    "X-Content-Type-Options": "nosniff"})


@router.get("/api/bot-assignments/{aid}/review/notes")
def assignment_pins(aid: str, user: str = Depends(require_user)):
    review = _room_review()
    with _review_guard():
        return {"notes": review.pins(owned_assignment(aid, user))}


@router.post("/api/bot-assignments/{aid}/review/notes")
def add_assignment_pin(aid: str, body: Pin, user: str = Depends(require_user)):
    review = _room_review()
    with _review_guard():
        return review.add_pin(owned_assignment(aid, user), body.x, body.y, body.text, body.revision, body.path)


@router.post("/api/bot-assignments/{aid}/review")
def review_assignment(aid: str, body: Verdict, user: str = Depends(require_user)):
    review = _room_review()
    with _review_guard():
        return review.verdict(owned_assignment(aid, user), body.verdict, body.text)


@router.get("/api/bot-assignments/{aid}")
def get_assignment(aid: str, user: str = Depends(require_user)):
    with guard():
        return owned_assignment(aid, user)


@router.get("/api/bot-assignments/{aid}/work")
def get_assignment_work(aid: str, user: str = Depends(require_user)):
    """The whole job this assignment belongs to, one row per assignment, and what it used (2.4.0, read only).
    404 while the host feature team_work_view is off, and for an assignment the person does not own."""
    from services import bot_team_work
    if not bot_team_work.enabled():
        raise HTTPException(404, "This view is not available on this Kairos.")

    def visible(node):
        try:
            owned_assignment(node["id"], user)
            return True
        except KeyError:
            return False
    with guard():
        owned_assignment(aid, user)
        return bot_team_work.work(aid, visible)


class BriefBody(Body):
    facts: dict = Field(min_length=1, max_length=40)
    reviewed_by: str | None = Field(default=None, max_length=80)
    choice: str | None = Field(default=None, max_length=200)


def _brief_job(aid: str, user: str) -> tuple[str, list[str]]:
    """The job's root and its cards the person owns (Bots §3, host feature brief_invalidation; 404 while off)."""
    from services import bot_brief_changes
    if not bot_brief_changes.enabled():
        raise HTTPException(404, "This is not available on this Kairos.")
    node = owned_assignment(aid, user)
    cards = []
    for item in bot_assignments.tree(node["root_id"]):
        try:
            owned_assignment(item["id"], user)
        except KeyError:
            continue
        if item.get("card_id"):
            cards.append(item["card_id"])
    return node["root_id"], cards


@router.put("/api/bot-assignments/{aid}/brief")
def set_assignment_brief(aid: str, body: BriefBody, user: str = Depends(require_user)):
    """Name the job's brief as facts (stored as digests). The first time sets it; later, use /brief/change."""
    from services import bot_brief_changes
    with guard():
        root, _ = _brief_job(aid, user)
        try:
            return bot_brief_changes.set_brief(root, body.facts)
        except ValueError as problem:
            raise HTTPException(422, str(problem))


@router.post("/api/bot-assignments/{aid}/brief/change")
def change_assignment_brief(aid: str, body: BriefBody, user: str = Depends(require_user)):
    """The person changes the brief: only the cards that depend on a changed fact go again; a receipt comes back."""
    from services import bot_brief_changes
    with guard():
        root, cards = _brief_job(aid, user)
        try:
            return bot_brief_changes.change(root, body.facts, cards, by=user, reviewed_by=body.reviewed_by,
                                             choice=body.choice)
        except KeyError:
            raise HTTPException(409, "Set the brief first.")
        except ValueError as problem:
            raise HTTPException(422, str(problem))


@router.get("/api/bot-assignments/{aid}/brief/receipts")
def assignment_brief_receipts(aid: str, user: str = Depends(require_user)):
    from services import bot_brief_changes
    with guard():
        root, _ = _brief_job(aid, user)
        return {"receipts": bot_brief_changes.receipts(root)}


class CeilingBody(Body):
    input_tokens: int | None = Field(default=None, ge=1, le=10**10)


class OverrideBody(Body):
    revision: int = Field(ge=0, le=1000)


def _reservations_or_404():
    if not bot_assignments.reservations_on():
        raise HTTPException(404, "This is not available on this Kairos.")


@router.get("/api/bot-assignments/{aid}/budget")
def get_assignment_budget(aid: str, user: str = Depends(require_user)):
    """The job's input ceiling, observed input, live reservations and what is left: estimates, never a hard cap
    (2.4.0 Token §5, host feature team_token_reservations)."""
    _reservations_or_404()
    with guard():
        node = owned_assignment(aid, user)
        return {**bot_assignments.budget_view(node["root_id"]), "root_id": node["root_id"],
                "paused": node.get("paused"), "reservations": bot_assignments.reservations(node["root_id"])}


@router.put("/api/bot-assignments/{aid}/ceiling")
def put_assignment_ceiling(aid: str, body: CeilingBody, user: str = Depends(require_user)):
    """The person sets or clears the input ceiling of the whole job this assignment belongs to."""
    _reservations_or_404()
    with guard():
        node = owned_assignment(aid, user)
        bot_assignments.set_ceiling(node["root_id"], body.input_tokens)
        return bot_assignments.budget_view(node["root_id"])


@router.post("/api/bot-assignments/{aid}/override")
def post_assignment_override(aid: str, body: OverrideBody, user: str = Depends(require_user)):
    """The person lets this assignment's next step start past the ceiling, once. 409 when another device already
    approved that step, or the assignment changed since they looked."""
    _reservations_or_404()
    with guard():
        owned_assignment(aid, user)
        try:
            return bot_assignments.approve_override(aid, body.revision)
        except bot_assignments.Refused as error:
            raise HTTPException(409, str(error))


@router.post("/api/bot-assignments/{aid}/cancel")
def cancel_assignment(aid: str, body: CancelBody, user: str = Depends(require_user)):
    with guard():
        node = owned_assignment(aid, user)
        from services.task_service import task_service
        live_run = (task_service.get_task(node.get("card_id")) or {}).get("run_id")
        if live_run != body.expected_run_id:
            raise HTTPException(409, "The assignment run changed. Reload it before stopping.")
        return bot_assignments.cancel(aid)


@router.post("/api/bot-assignments/{aid}/retry")
def retry_assignment(aid: str, user: str = Depends(require_user)):
    with guard():
        node = owned_assignment(aid, user)
        if node["status"] not in bot_assignments.TERMINAL:
            raise HTTPException(409, "Wait for this assignment to finish.")
        from services.agent_handoff import assign
        req = node["requester"]
        result = assign(req.get("bot_id"), node["assignee_bot_id"], node["brief"], req.get("session_id"),
                        uuid.uuid4().hex, mode=node["mode"], reply=node["reply"], title=node["title"],
                        reason=node["reason"], done_when=node["done_when"], rework=True, approved=True)
        if result.startswith("Assignment refused:"):
            raise HTTPException(409, result)
        return {"result": result}
