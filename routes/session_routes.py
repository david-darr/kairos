"""Session CRUD — the sidebar list, create/rename/delete surface."""
import asyncio
import logging

from fastapi import APIRouter, Body, Depends, HTTPException
from pydantic import BaseModel, Field, StrictInt
from functools import wraps
from typing import Literal, Optional

from core import app_results, attachments, chat_references, quiet_steps, workspace, model_endpoints
from core.auth import auth_manager
from core.middleware import require_admin, require_user
from core.session_manager import session_manager
from services import chat_controls, chat_service

router = APIRouter(prefix="/api/sessions", tags=["sessions"])
logger = logging.getLogger(__name__)


def idle_session(fn):
    """Keep transcript/connection mutations atomic relative to live turns."""
    @wraps(fn)
    async def wrapped(session_id: str, *args, **kwargs):
        from services.chat_live import require_session
        if kwargs.get("user"):
            require_session(session_id, kwargs["user"])
        async with chat_service.session_operation(session_id):
            return await fn(session_id, *args, **kwargs)
    return wrapped


def _require_owned(session_id: str, user: str) -> None:
    """404 unless the chat is the caller's (admins and the single local user: any)."""
    from services.chat_live import require_session
    require_session(session_id, user)


class CreateSessionRequest(BaseModel):
    title: str = "New Chat"
    project_id: str | None = Field(default=None, min_length=1, max_length=128)
    # The folder a Kairos CLI terminal was started in, so `kairos -c` can
    # carry on the latest chat from that folder. Recorded, never used as a
    # workspace: it grants the chat no file access.
    launch_dir: str | None = Field(default=None, max_length=1024)


class RenameSessionRequest(BaseModel):
    title: str


class StarSessionRequest(BaseModel):
    starred: bool


class ContextRebuildRequest(BaseModel):
    revision: str = Field(max_length=200)   # of the preview the person confirmed


class SetModelRequest(BaseModel):
    model_endpoint_id: str | None = None
    model_override: str | None = None
    # None means "send no reasoning effort at all" — the behaviour every
    # session had before this field existed, and the value a client that
    # doesn't know about efforts keeps sending. Validated against
    # core/model_catalog.py below, never passed through blind.
    effort: str | None = None


class SetPermissionModeRequest(BaseModel):
    mode: Literal["base", "auto"]


class FallbackRequest(BaseModel):
    model_endpoint_id: str
    failed_index: int


class SetWorkspaceRequest(BaseModel):
    path: str | None = None


class AppendMessageRequest(BaseModel):
    role: str
    content: str


class RewindRequest(BaseModel):
    keep: int  # how many of the chat's messages stay; the rest are deleted


class ForkRequest(BaseModel):
    through_index: StrictInt  # include this message in the new chat


class SetIntegrationsRequest(BaseModel):
    enabled_integration_ids: list[str] | None = None


class SetProjectRequest(BaseModel):
    project_id: str | None = None


class SetOpenMicRequest(BaseModel):
    active: bool


def _for_client(session: dict) -> dict:
    """A session as the browser gets it. An OpenAI-compatible reply's saved
    `tool_rounds` exist for the model (see core/external_brain.py's _seed),
    not the chat window, and can be large - a whole file read, say - so they
    stay on the server."""
    messages = [{k: v for k, v in app_results.shown(quiet_steps.shown_message(m)).items() if k != "tool_rounds"} for m in session.get("messages") or []]
    result = {**session, "messages": messages} if "messages" in session else dict(session)
    if "compactions" in result:
        result["compactions"] = [{k: v for k, v in c.items() if k != "native"} for c in result["compactions"]]
    return result


@router.get("")
async def list_sessions(agent_id: Optional[str] = None, user: str = Depends(require_user)) -> list[dict]:
    # Chats with agents live in the Agents tab (?agent_id= lists one agent's).
    # A member sees only their own chats; an admin (and the single local user) sees all.
    return session_manager.list_sessions(agent_id=agent_id,
                                         owner_user=None if auth_manager.is_admin(user) else user)


@router.post("")
async def create_session(body: CreateSessionRequest, user: str = Depends(require_user)) -> dict:
    launch_dir = body.launch_dir
    if launch_dir is not None:
        import os
        import re
        if not os.path.isabs(launch_dir) or re.search(r"[\x00-\x1f]", launch_dir):
            raise HTTPException(400, "launch_dir must be an absolute folder path")
    try:
        return session_manager.create_session(
            body.title, owner_user=user, launch_dir=launch_dir, project_id=body.project_id,
            allow_workspace=body.project_id is not None and auth_manager.is_admin(user),
        )
    except KeyError as error:
        raise HTTPException(404, "project not found") from error
    except ValueError as error:
        raise HTTPException(400, str(error)) from error


@router.get("/{session_id}")
async def get_session(session_id: str, user: str = Depends(require_user)) -> dict:
    from services.chat_live import require_session
    session = require_session(session_id, user)
    if session is None:
        raise HTTPException(status_code=404, detail="session not found")
    from core import file_checkpoints
    file_checkpoints.read_ahead(session.get("workspace_dir"), bot=bool(session.get("agent_id")))
    result = _for_client(session)
    if not auth_manager.is_admin(user):
        result = {**result, "permission_mode": "base"}
    if session.get("agent_id"):
        # A bot's conversation only opens in Bots: its room for a room seat, else the bot and this conversation.
        from services.bot_attention import target_for
        target = target_for(session["agent_id"], user, {"session_id": session_id})
        if target.get("tab") == "botsShell" and target.get("sessionId") != session_id:
            target = {"tab": "botsShell", "agentId": session["agent_id"], "sessionId": session_id}
        result = {**result, "bots_target": target}
    from core import chat_bot
    if any(k.startswith("attached_") for k in session):   # who answers here (routes/chat_bot_routes.py), and never the private parts of it
        result = {k: v for k, v in result.items() if not k.startswith("attached_") or k == "attached_agent_id"}
        if chat_bot.enabled() and not session.get("agent_id") and not session.get("forge"):
            from services import chat_bot_service
            result["answerer"] = await asyncio.to_thread(chat_bot_service.state, session, user)
        else:
            result.pop("attached_agent_id", None)
    if chat_bot.enabled() and any(m.get("answered_by") for m in session.get("messages") or []):
        from services import chat_bot_service
        result["answer_faces"] = chat_bot_service.faces(session)
        result["messages"] = chat_bot_service.shown_messages(session, result["messages"])
    from core import chat_archive
    if chat_archive.enabled():
        result = {**result, **chat_archive.state(session_id)}
    return result


@router.patch("/{session_id}")
async def rename_session(session_id: str, body: RenameSessionRequest, user: str = Depends(require_user)) -> dict:
    _require_owned(session_id, user)
    try:
        session_manager.rename_session(session_id, body.title)
    except KeyError:
        raise HTTPException(status_code=404, detail="session not found")
    from services import chat_live
    chat_live.renamed(session_id)
    return {"ok": True}


@router.post("/{session_id}/star")
async def star_session(session_id: str, body: StarSessionRequest, user: str = Depends(require_user)) -> dict:
    _require_owned(session_id, user)
    try:
        return _for_client(session_manager.set_starred(session_id, body.starred))
    except KeyError:
        raise HTTPException(status_code=404, detail="session not found")


@router.post("/{session_id}/model")
async def set_session_model(session_id: str, body: SetModelRequest, user: str = Depends(require_user)) -> dict:
    """Select a provider and a session-local model variant (services/chat_controls.py, shared with the same
    change typed in plain words, 2026-11-30)."""
    _require_owned(session_id, user)
    return await chat_controls.set_model(session_id, body.model_endpoint_id, body.model_override, body.effort)


@router.post("/{session_id}/permission-mode")
@idle_session
async def set_session_permission_mode(session_id: str, body: SetPermissionModeRequest,
                                      user: str = Depends(require_user)) -> dict:
    return await chat_controls.apply_permission_mode(session_id, body.mode, user)


@router.post("/{session_id}/fallback")
@idle_session
async def retry_with_model(session_id: str, body: FallbackRequest, user: str = Depends(require_user)) -> dict:
    """Explicitly switch providers and remove only a failed empty turn for retry.

    The client resends the saved user message after this returns. Validation
    happens before changing the transcript, so a stale UI or lost attachment
    cannot silently delete the user's last question.
    """
    session = session_manager.get_session(session_id)
    if session is None:
        raise HTTPException(404, "session not found")
    endpoint = model_endpoints.get_endpoint(body.model_endpoint_id)
    if endpoint is None:
        raise HTTPException(400, "model endpoint not found")
    if session.get("agent_id"):
        raise HTTPException(409, "Change the model, then use Redo on the bot conversation; it keeps every version")
    messages = session.get("messages", [])
    index = body.failed_index
    if index != len(messages) - 1 or index < 1 or messages[index]["role"] != "assistant" or \
            messages[index].get("status") != "failed" or messages[index - 1]["role"] != "user":
        raise HTTPException(409, "This chat has changed since the failed response. Reopen it before retrying.")
    failed, original = messages[index], messages[index - 1]
    if failed.get("failure_kind") not in ("model_error", "rate_limited"):
        raise HTTPException(409, "This turn is not eligible for model fallback")
    if failed.get("content") or failed.get("failure_had_tools"):
        raise HTTPException(409, "This failed response has partial text or tool activity. Switch models and continue instead.")
    if endpoint["id"] == failed.get("failure_model_endpoint_id"):
        raise HTTPException(400, "Choose a different model for fallback")
    bot = chat_controls._choosing_bot(session_id)   # a bot that answers here and picks its models: its list only
    if bot is not None:
        from services import bot_model_turn
        if not bot_model_turn.may_use(bot["id"], endpoint["id"], endpoint.get("model")):
            raise HTTPException(409, f"That model is not on {bot['name']}'s list. Add it in Access first.")
    saved_attachments = original.get("attachments") or []
    if not saved_attachments and "[Attached file(s)" in (original.get("sent") or ""):
        raise HTTPException(409, "The original attachments cannot be restored. Reattach them before sending again.")
    if any(not isinstance(item, dict) or not isinstance(item.get("id"), str) or
           not attachments.staged_file_info(item["id"])
           for item in saved_attachments):
        raise HTTPException(409, "An original attachment is no longer available. Reattach it before sending again.")
    if original.get("image_attachment_ids") and endpoint["kind"] in ("local", "api") and not endpoint.get("supports_images"):
        raise HTTPException(400, "Choose an image-capable model for this message")
    if original.get("references"):
        try:
            chat_references.resolve(session_id, original["references"], auth_manager.is_admin(user))
        except ValueError:
            raise HTTPException(409, "A selected reference is no longer available. Choose it again before sending.")
    await chat_service.close_session_brain(session_id)
    session_manager.rewind(session_id, index - 1)
    session_manager.set_model_endpoint(session_id, endpoint["id"])
    if bot is not None:   # the person's choice here from now on, as when they pick it under the prompt
        bot_model_turn.pin(session_id, bot, endpoint["id"], None)
    return {"ok": True, "model_endpoint_id": endpoint["id"]}


def _display_context(session, endpoint):
    from core import compaction_limits

    state = session.get("context_state")
    if not state or endpoint.get("kind") != "codex_cli" or compaction_limits.override() is None:
        return state
    limit = compaction_limits.codex_threshold(state.get("model"), state.get("capacity_tokens"))
    if limit is None:
        return state
    return {**state, "capacity_tokens": limit, "percent": round(state["used_tokens"] / limit * 100, 1),
            "capacity_source": "codex_compact_limit", "estimated_capacity": False}


@router.get("/{session_id}/context")
async def get_session_context(session_id: str, user: str = Depends(require_user)) -> dict:
    """This chat's current context occupancy (David's ask 2026-09-15), for
    the meter in the chat header.

    `available: False` is a real, expected answer, not an error — a chat
    that hasn't completed a turn yet, or whose provider reported no usable
    usage, genuinely has nothing to show, and the UI says "unavailable"
    rather than rendering a fabricated percentage. `percent` can also be
    absent on its own when the occupancy is known but the model's capacity
    isn't; the client shows the raw token count in that case.
    """
    from services.chat_live import require_session
    session = require_session(session_id, user)
    endpoint = model_endpoints.get_endpoint(session.get("model_endpoint_id") or "") or {}
    state = _display_context(session, endpoint)
    if not state:
        return {"available": False}
    return {"available": True, **state, **_compaction(endpoint, state)}


@router.get("/{session_id}/context/inspect")
async def inspect_session_context(session_id: str, user: str = Depends(require_user)) -> dict:
    """What the next request of this chat carries, part by part (2.4.0, context inspector data). Owner only, read
    only, no model call; 404 while the host feature context_inspector is off."""
    from core import host_features
    from services import chat_context_inspect
    from services.chat_live import require_session
    if not host_features.enabled("context_inspector"):
        raise HTTPException(404, "The context inspector is not available on this Kairos.")
    session = require_session(session_id, user)
    from services import chat_service
    fixed = chat_service._fixed_prompt_chars(session_id)
    return await asyncio.to_thread(chat_context_inspect.inspect, session, fixed)


def _context_rebuild(session_id: str, user: str) -> dict:
    """The owner's chat, while the host feature context_rebuild_queue is on; else 404."""
    from services import chat_context_queue
    from services.chat_live import require_session
    if not chat_context_queue.enabled():
        raise HTTPException(404, "A context rebuild cannot be queued on this Kairos.")
    return require_session(session_id, user)


@router.get("/{session_id}/context/rebuild")
async def preview_context_rebuild(session_id: str, user: str = Depends(require_user)) -> dict:
    """What rebuilding this chat's context at its next message would leave out, and whether one is queued. Read only,
    no model call (services/chat_context_queue.py)."""
    from services import chat_context_queue, chat_service
    session = _context_rebuild(session_id, user)
    return await asyncio.to_thread(chat_context_queue.preview, session, chat_service._fixed_prompt_chars(session_id))


@router.post("/{session_id}/context/rebuild")
async def queue_context_rebuild(session_id: str, body: ContextRebuildRequest, user: str = Depends(require_user)) -> dict:
    """Queue it for the next message. 409 when the chat changed since the preview, or nothing would be left out."""
    from services import chat_context_queue, chat_service
    session = _context_rebuild(session_id, user)
    try:
        return chat_context_queue.queue(session, body.revision, chat_service._fixed_prompt_chars(session_id))
    except (chat_context_queue.Changed, chat_context_queue.Nothing) as error:
        raise HTTPException(409, str(error)) from error


@router.delete("/{session_id}/context/rebuild")
async def undo_context_rebuild(session_id: str, user: str = Depends(require_user)) -> dict:
    """Undo the queued rebuild; 409 once it has started."""
    from services import chat_context_queue
    _context_rebuild(session_id, user)
    try:
        chat_context_queue.undo(session_id)
    except chat_context_queue.Nothing as error:
        raise HTTPException(409, str(error)) from error
    return {"queued": False}


def _model_window(session: dict, endpoint: dict) -> int:
    """A chat with no reply yet has nothing measured: its model's own window, or 0 when that is not known."""
    from core import model_catalog
    kind, model = endpoint.get("kind"), session.get("model_override") or endpoint.get("model")
    found = (model_catalog.api_context_capacity(endpoint.get("base_url"), model) if kind == "api"
             else model_catalog.context_capacity(kind, model) if kind else None)
    return int((found or {}).get("effective") or 0)


def _reference_chars(session_id: str, reference: dict, user: str) -> int:
    """How long one picked reference is as the model gets it (core/chat_references.py, the person's own access). One that
    cannot be read counts as nothing here: sending it says what is wrong."""
    from core import chat_references
    from core.auth import auth_manager
    try:
        whole = chat_references.resolve(session_id, [reference], auth_manager.is_admin(user), user)
        return max(0, len(whole) - len(chat_references.resolve(session_id, [], False, user)))
    except (ValueError, LookupError, OSError):
        return 0


@router.post("/{session_id}/context/fit")
async def context_fit(session_id: str, body: dict = Body(...), user: str = Depends(require_user)) -> dict:
    """Whether the next message fits, and if not the two ways out: split it or pick references (2.4.0 Token §4, host
    feature fit_offer; 404 while off). Read only: nothing is sent, saved or dropped. Owner only."""
    from core import host_features
    from services import chat_fit_offer, chat_service
    from services.chat_live import require_session
    if not host_features.enabled("fit_offer"):
        raise HTTPException(404, "This is not available on this Kairos.")
    session = require_session(session_id, user)
    endpoint = model_endpoints.get_endpoint(session.get("model_endpoint_id") or "") or {}
    state = _display_context(session, endpoint) or {}
    text = str(body.get("text") or "")[:2_000_000]
    refs = [{"id": str(r.get("id") or r.get("name") or "")[:200], "name": str(r.get("name") or "")[:200],
             "chars": r["chars"] if "chars" in r else await asyncio.to_thread(_reference_chars, session_id, r, user)}
            for r in (body.get("references") or [])[:200] if isinstance(r, dict)]
    capacity = int(state.get("capacity_tokens") or 0) or (0 if state else _model_window(session, endpoint))
    return chat_fit_offer.offer(capacity, int(state.get("used_tokens") or 0), text, refs,
                                images=max(0, min(int(body.get("images") or 0), 50)),
                                reply_reserve=min(chat_service.REPLY_RESERVE_MAX, capacity // 8),
                                picture_tokens=chat_service.PICTURE_TOKENS, texts=body.get("texts") is True)


def _compaction(endpoint, state):
    """When this chat compacts itself (core/session_usage.py compaction_point), and which kind of model it runs on."""
    from core import session_usage, settings
    return {"kind": endpoint.get("kind"),
            **session_usage.compaction_point(endpoint.get("kind"), state, auto_compact=bool(settings.get_setting("auto_compact")))}


@router.get("/{session_id}/usage")
async def get_session_usage(session_id: str, user: str = Depends(require_user)) -> dict:
    """This chat's usage summed from its recorded runs (Session Usage and Model Tracking, unit 1), for
    the context pill's popover. Only the chat's owner gets it; an unknown figure is null, never 0."""
    from core import session_usage
    from services.chat_live import require_session
    session = require_session(session_id, user)
    endpoint = model_endpoints.get_endpoint(session.get("model_endpoint_id") or "") or {}
    context = _display_context(session, endpoint)
    model = {"model": session.get("model_override") or endpoint.get("model") or (context or {}).get("model"),
             "provider": endpoint.get("name"), "kind": endpoint.get("kind"),
             "context_window": (context or {}).get("capacity_tokens"),
             "context_window_estimated": bool((context or {}).get("estimated_capacity"))}
    return {**session_usage.for_session(session_id, session), "context": context, "model": model}



@router.post("/{session_id}/open-mic")
@idle_session
async def set_open_mic(session_id: str, body: SetOpenMicRequest, user: str = Depends(require_user)) -> dict:
    """Turn a session into an Open Mic conversation, or end one.

    Ending is the interesting half: the spoken turns were ordinary messages
    while they happened, and they are folded into a summary on the way out so
    the substance survives without the transcript occupying the whole context
    window. See services/chat_service.py's summarise_open_mic for why a fresh
    brain does the summarising.

    Guarded by idle_session like every other session mutation, because
    rewriting the transcript underneath a running turn would race whatever
    that turn is about to append.
    """
    if session_manager.get_session(session_id) is None:
        raise HTTPException(status_code=404, detail="session not found")
    if body.active:
        session_manager.set_open_mic(session_id, True)
        return {"open_mic": True}
    result = await chat_service.summarise_open_mic(session_id)
    return {"open_mic": False, **result}

class OpenMicHeardRequest(BaseModel):
    heard: list[str] = Field(default_factory=list, max_length=60)


@router.post("/{session_id}/open-mic/heard")
async def set_open_mic_heard(session_id: str, body: OpenMicHeardRequest, user: str = Depends(require_user)) -> dict:
    """What the person heard of an Open Mic reply they talked over. Not idle-guarded: it arrives mid-turn, and it only
    sets a note the next turn reads."""
    from services.chat_live import require_session
    require_session(session_id, user)
    chat_service.note_open_mic_heard(session_id, [item[:1600] for item in body.heard])
    return {"ok": True}


@router.post("/{session_id}/workspace")
@idle_session
async def set_session_workspace(session_id: str, body: SetWorkspaceRequest, user: str = Depends(require_admin)) -> dict:
    """Pins a session's agent tools to a folder (see core/workspace.py), or
    clears back to vault-only scope. Admin-gated: this widens what the
    agent's file/shell tools can reach on the host, same sensitivity as the
    tools themselves. Re-vets server-side even though the client should have
    already called /api/workspace/vet — never trust a client-supplied path.
    Closes any live Brain so the next message reconnects with the new cwd."""
    resolved = workspace.vet_workspace(body.path) if body.path else None
    if body.path and not resolved:
        raise HTTPException(status_code=400, detail="not a usable workspace folder")
    try:
        session_manager.set_workspace(session_id, resolved)
    except KeyError:
        raise HTTPException(status_code=404, detail="session not found")
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    from core import file_checkpoints
    file_checkpoints.read_ahead(resolved, bot=bool((session_manager.get_session(session_id) or {}).get("agent_id")))
    await chat_service.close_session_brain(session_id)
    return {"workspace_dir": resolved}


@router.post("/{session_id}/project")
@idle_session
async def set_session_project(session_id: str, body: SetProjectRequest, user: str = Depends(require_user)) -> dict:
    """Assigns/clears this chat's project (core/projects.py) — its
    instructions/documents are injected into the landing-zone prompt at
    connection time, so any live brain has to reconnect to pick up the
    change, same pattern as /model and /workspace above."""
    before = session_manager.get_session(session_id)
    try:
        session_manager.set_project(session_id, body.project_id)
        from services import chat_bot_service
        chat_bot_service.moved(before, body.project_id)   # a bot that answers here can use the new project, not the old one
    except KeyError:
        raise HTTPException(status_code=404, detail="session not found")
    await chat_service.close_session_brain(session_id)
    return {"ok": True}


@router.post("/{session_id}/integrations")
@idle_session
async def set_session_integrations(session_id: str, body: SetIntegrationsRequest, user: str = Depends(require_user)) -> dict:
    """Restricts which MCP Tool Server integrations this chat can reference
    (David's ask 2026-08-31, matching Claude's per-conversation connector
    toggle) — None means ordinary registered servers; REA requires an
    explicit selection. Closes any live Brain so the next message reconnects
    with the new set, same pattern as /model and /workspace above."""
    try:
        session_manager.set_integrations(session_id, body.enabled_integration_ids)
    except KeyError:
        raise HTTPException(status_code=404, detail="session not found")
    await chat_service.close_session_brain(session_id)
    return {"ok": True}


@router.post("/{session_id}/rewind")
@idle_session
async def rewind_session(session_id: str, body: RewindRequest, user: str = Depends(require_user)) -> dict:
    """Edit and regenerate (2026-09-25): cut the chat back to its first
    `keep` messages. Refused while a reply is running (idle_session). The
    live connection is closed so the next turn starts from the trimmed
    transcript; see SessionManager.rewind for what that costs."""
    if (session_manager.get_session(session_id) or {}).get("agent_id"):
        # A bot's conversation is a tree. Editing and redoing add versions
        # (routes/bot_chat_routes.py); cutting the transcript would delete one.
        raise HTTPException(status_code=409, detail="Use the bot conversation's edit and redo; they keep every version")
    try:
        session = session_manager.rewind(session_id, body.keep)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    await chat_service.close_session_brain(session_id)
    return _for_client(session)


@router.post("/{session_id}/fork")
@idle_session
async def fork_session(session_id: str, body: ForkRequest, user: str = Depends(require_user)) -> dict:
    source = session_manager.get_session(session_id)
    if source is None:
        raise HTTPException(status_code=404, detail="session not found")
    if source.get("workspace_dir"):
        if not auth_manager.is_admin(user):
            raise HTTPException(status_code=403, detail="Only an admin can fork a chat with a custom workspace")
        if workspace.vet_workspace(source["workspace_dir"]) != source["workspace_dir"]:
            raise HTTPException(status_code=400, detail="The source chat's workspace is no longer available")
    try:
        fork = session_manager.fork_session(session_id, body.through_index,
                                            allow_workspace=auth_manager.is_admin(user))
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    return {"id": fork["id"], "title": fork["title"], "project_id": fork.get("project_id")}


@router.post("/{session_id}/messages")
@idle_session
async def append_message(session_id: str, body: AppendMessageRequest, user: str = Depends(require_user)) -> dict:
    """Appends a message to a session's history without invoking the agent —
    for client-side interactions (slash commands, David's ask 2026-08-31)
    that should show up when the chat is reopened, but never went to Claude
    in the first place. Real bug found live: slash-command output was only
    ever appended to the DOM, never persisted, so it vanished on session
    reopen — this route is the fix, not a new feature for its own sake."""
    if body.role not in ("user", "assistant"):
        raise HTTPException(status_code=400, detail="role must be 'user' or 'assistant'")
    try:
        session_manager.append_message(session_id, body.role, body.content)
    except KeyError:
        raise HTTPException(status_code=404, detail="session not found")
    return {"ok": True}


def _outputs(session_id: str, user: str) -> Optional[dict]:
    """How many designs and makes this chat has, counted as GET /api/designs?chat= and GET /api/makes?chat= list them
    (same visibility), so the chat toolbar's Designs and Makes buttons cost no requests of their own on a chat switch
    (g2's switch budget). None when either cannot be counted: the page then reads the lists itself."""
    try:
        from core import chat_makes, design_store
        admin = auth_manager.is_admin(user)
        designs = sum(1 for d in design_store.list_designs()
                      if design_store.visible_to(d, user, admin) and session_id in (d.get("chat_ids") or []))
        makes = sum(1 for d in chat_makes.for_session(session_id) if d.get("owner") == user or admin)
        return {"designs": designs, "makes": makes}
    except Exception:
        logger.exception("could not count the designs and makes of chat %s", session_id)
        return None


@router.get("/{session_id}/family")
async def session_family(session_id: str, user: str = Depends(require_user)) -> dict:
    """The Session Rail (services/chat_family.py): this chat's parent, itself and the chats below it, with status."""
    _require_owned(session_id, user)
    from services import chat_family, chat_workspace
    try:
        # `workspace` says whether this chat has a reason to offer its workspace, and `outputs` how many designs and
        # makes it has (no extra requests for the page).
        return {**chat_family.family(session_id), "workspace": chat_workspace.reason(session_manager.get_session(session_id)),
                "outputs": _outputs(session_id, user)}
    except KeyError:
        raise HTTPException(status_code=404, detail="session not found")


@router.get("/{session_id}/rail")
async def session_rail(session_id: str, user: str = Depends(require_user)) -> dict:
    """The Session Rail's Environment and Connectors (services/chat_rail.py): where this chat runs, its folder, branch,
    project, model and permission, and the connectors it can use. Owner only."""
    from services import chat_rail
    from services.chat_live import require_session
    from services import chat_workspace
    session = require_session(session_id, user)
    # The Context section: the chat's own reading, as GET /context gives it (None until a turn has reported one).
    endpoint = model_endpoints.get_endpoint(session.get("model_endpoint_id") or "") or {}
    state = _display_context(session, endpoint) or {}
    # With its parts (local and API chats), or what Claude Code reports and what Kairos sends (Claude Code and Codex), the room kept for compaction and what is left until it (R2).
    context = ({**{key: state.get(key) for key in ("used_tokens", "capacity_tokens", "percent", "parts", "engine_parts", "engine_total_tokens", "kairos_parts", "measurement", "estimated_occupancy", "estimated_capacity")},
                **_compaction(endpoint, state)}
               if isinstance(state.get("used_tokens"), (int, float)) else None)
    return {**await chat_rail.rail(session), "workspace": chat_workspace.reason(session), "context": context,
            "outputs": _outputs(session_id, user)}


@router.delete("/{session_id}")
@idle_session
async def delete_session(session_id: str, children: Optional[Literal["keep", "delete"]] = None,
                         user: str = Depends(require_user)) -> dict:
    """Deleting a chat moves it to Recently deleted for 30 days (core/chat_trash.py); it can be restored there, and
    "Delete forever" there removes it at once. A chat that started other chats asks first what happens to them
    (`children`: keep them as top-level chats, or delete them with it); only its owner may delete it."""
    from core import chat_trash
    from services import chat_family
    header = chat_family.store.get_session_header(session_id)
    if header is None:
        raise HTTPException(status_code=404, detail="session not found")
    # Whoever may restore or delete it forever from Recently deleted may put it there (the owner, an admin by
    # chat_trash._may: whoever may open it; a forge chat is an admin's): otherwise it could not be got back.
    if not chat_trash.may(header[0], user):
        raise HTTPException(status_code=403, detail="Only the owner of this chat can delete it.")
    below = chat_family.descendants(session_id)
    if below:
        if children is None:
            raise HTTPException(status_code=409, detail={"message": "This chat started other chats. Keep them, or delete them with it?",
                                                          "children": len(chat_family.store.children_of(session_id)),
                                                          "below": len(below)})
    try:
        moved = await chat_trash.trash(session_id, user, children)
    except chat_family.Refused as problem:
        raise HTTPException(status_code=409, detail=str(problem))
    except KeyError:
        raise HTTPException(status_code=404, detail="session not found")
    return {"ok": True, "trashed": moved["trashed"], "removed": moved.get("removed", []), "retention_days": moved["retention_days"]}
