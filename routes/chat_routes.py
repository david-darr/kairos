"""Chat HTTP surface: non-streaming (simple callers) and SSE streaming
(real UI use) endpoints, both session-scoped. Thin adapter over
services/chat_service.py — routes own request/response shape, the service
owns the actual turn logic.
"""
import asyncio
import json
from typing import Literal

from fastapi import APIRouter, Depends, UploadFile, HTTPException, Request
from fastapi.responses import StreamingResponse, FileResponse
from pydantic import BaseModel, Field, model_validator

from core import bot_chat_store, attachments, chat_artifacts, chat_files, chat_makes, chat_references, cli_access, office_preview
from core.auth import auth_manager
from core.middleware import require_user, get_current_user, phone_device
from services import chat_live, chat_service, chat_text_controls
from services import chat_summary

router = APIRouter(prefix="/api/chat", tags=["chat"])


def _own_chat(session_id: str, user: str) -> None:
    """404 unless the chat is the caller's (admins and the single local user: any)."""
    chat_live.require_session(session_id, user)


@router.get("/status")
async def chat_status(session_id: str, user: str = Depends(require_user)) -> dict:
    _own_chat(session_id, user)
    return {"busy": chat_service.is_busy(session_id)}


@router.get("/files")
async def list_chat_files(session_id: str, user: str = Depends(require_user)) -> list[dict]:
    _own_chat(session_id, user)
    return chat_files.list_for_session(session_id)


@router.get("/files/library")
async def list_chat_files_library(user: str = Depends(require_user)) -> list[dict]:
    return chat_files.list_library(None if auth_manager.is_admin(user) else user)


@router.get("/references")
def search_chat_references(q: str = "", session_id: str | None = None, kind: str | None = None,
                           user: str = Depends(require_user)) -> list[dict]:
    return chat_references.search(q, session_id, auth_manager.is_admin(user), user, kind)


class PublishFileRequest(BaseModel):
    session_id: str
    path: str


@router.post("/artifacts")
async def publish_artifact(body: PublishFileRequest, user: str = Depends(require_user)) -> dict:
    _own_chat(body.session_id, user)
    return chat_artifacts.publish(body.session_id, body.path)


@router.get("/artifacts")
async def artifact_metadata(session_id: str, url: str, user: str = Depends(require_user)) -> dict:
    _own_chat(session_id, user)
    _, metadata = chat_artifacts.resolve(session_id, url)
    return metadata


@router.get("/artifacts/office")
async def artifact_office(session_id: str, url: str, user: str = Depends(require_user)) -> dict:
    """Structured contents of a spreadsheet, document, deck, or CSV (David's
    ask 2026-09-15) — sheet grids, reading-order blocks, per-slide text.

    Goes through chat_artifacts.resolve() exactly like every other preview
    route, so the same ownership check applies: a file is readable only if
    this session actually references it. Extraction is local and read-only;
    see core/office_preview.py for the macro/formula/zip-bomb boundaries.
    """
    _own_chat(session_id, user)
    path, metadata = chat_artifacts.resolve(session_id, url)
    if metadata["kind"] != "office":
        raise HTTPException(400, "This file has no structured preview")
    try:
        return office_preview.extract(path, path.suffix.lower())
    except office_preview.PreviewUnavailable as e:
        # The message is written to be shown to the user as-is, and says why
        # rather than failing blankly.
        raise HTTPException(422, str(e))


@router.get("/artifacts/content")
async def artifact_content(session_id: str, url: str, download: bool = False, user: str = Depends(require_user)):
    _own_chat(session_id, user)
    path, metadata = chat_artifacts.resolve(session_id, url)
    # Video and audio are served with their own type so the viewer can play
    # and seek them (FileResponse answers byte ranges); the sandbox CSP the
    # middleware sets on this path still applies to every kind.
    mime = chat_artifacts.MEDIA_MIMES.get(path.suffix.lower(), "application/pdf" if metadata["kind"] == "pdf" else "text/plain")
    # An Office file served inline would be handed to whatever the browser
    # does with it; the preview reads it through /artifacts/office instead,
    # so the raw bytes are only ever a download.
    if download or metadata["kind"] in ("download", "office"):
        return FileResponse(path, media_type="application/octet-stream", filename=metadata["filename"])
    return FileResponse(path, media_type=mime, headers={"Cache-Control": "no-store"})

# Composer-side cap (David's ask 2026-08-31, "attach files" in the overflow
# menu) — generous enough for real documents/screenshots, small enough that
# a mis-click doesn't fill the disk. Matches the order of magnitude other
# attachment paths in this codebase use (voice-line's Discord attachments has
# no cap; this one is deliberately bounded since it's a public-facing upload
# surface, not a trusted-owner Discord DM).
_MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024


class ChatRequest(BaseModel):
    session_id: str
    message: str
    attachment_ids: list[str] = []
    references: list[dict] = []
    request_id: str | None = None
    # The header's controls in words (services/chat_text_controls.py, security review 2026-11-30):
    # approval_id is the approval card the client is showing, so a typed "yes" answers that card and no other;
    # origin says how the words came: "typed" by the person, "voice" (Open Mic, never raises or approves) or
    # "script" (kairos -p, pipes: never read as a command). Unset means typed, except from a terminal's token.
    approval_id: str | None = None
    origin: Literal["typed", "voice", "script"] | None = None

    @model_validator(mode="after")
    def _app_text_stays_fenced(self):
        # Makes (review N2, 2026-11-30): the composer names each chip in the message ("@make_message: <label>"). An app's
        # message chip's label is replaced by Kairos's own here, for every send path, so the app's words reach the model
        # only in the fenced reference, never as the person's message.
        self.message = chat_makes.clean_message(self.message, self.references)
        return self


class ChatResponse(BaseModel):
    reply: str


class ValidateAttachmentsRequest(BaseModel):
    session_id: str
    attachment_ids: list[str]


class StopLiveRequest(BaseModel):
    session_id: str
    turn_id: str | None = None  # names the turn to stop: a late request never reaches the next one


@router.post("/validate-attachments")
async def validate_attachments(body: ValidateAttachmentsRequest, user: str = Depends(require_user)) -> dict:
    if chat_service.session_manager.get_session(body.session_id) is None:
        raise HTTPException(404, "session not found")
    try:
        chat_service.validate_image_attachments(body.session_id, body.attachment_ids)
    except ValueError as error:
        raise HTTPException(422, str(error))
    return {"ok": True}


@router.post("", response_model=ChatResponse)
async def send_chat_message(body: ChatRequest, user: str = Depends(require_user), request: Request = None) -> ChatResponse:
    # Shell execution for connected AI models (David's ask 2026-09-02,
    # modeled on Odysseus's own agent-tool gating — see core/brain.py's
    # _options() and core/external_brain.py) is admin-only; this is the
    # single point that decides that for every turn.
    is_admin = auth_manager.is_admin(user)
    _forge_unlocked(request, chat_live.require_session(body.session_id, user))
    try:
        chat_service.validate_image_attachments(body.session_id, body.attachment_ids)
        reference_context = await asyncio.to_thread(chat_references.resolve, body.session_id, body.references, is_admin, user)
    except ValueError as error:
        raise HTTPException(422, str(error))
    reply = await chat_service.send_message(body.session_id, body.message, body.attachment_ids, is_admin,
                                            reference_context, chat_references.metadata(body.references))
    return ChatResponse(reply=reply)


@router.post("/stream")
async def stream_chat_message(body: ChatRequest, user: str = Depends(require_user), request: Request = None) -> StreamingResponse:
    is_admin = auth_manager.is_admin(user)
    _forge_unlocked(request, chat_live.require_session(body.session_id, user))
    if chat_service.session_manager.get_session(body.session_id) is None:
        raise HTTPException(404, "session not found")
    if chat_service.is_busy(body.session_id):
        raise HTTPException(409, "This chat is busy. Wait for the current response to finish.")
    try:
        chat_service.validate_image_attachments(body.session_id, body.attachment_ids)
        reference_context = await asyncio.to_thread(chat_references.resolve, body.session_id, body.references, is_admin, user)
    except ValueError as error:
        raise HTTPException(422, str(error))

    async def event_source():
        try:
            async for item in chat_service.stream_message(body.session_id, body.message, body.attachment_ids, is_admin,
                                                          reference_context, chat_references.metadata(body.references)):
                # A dict is a typed event - today, a permission request raised
                # while the reply was being produced. Text stays exactly as it
                # was, so nothing about the existing protocol changes.
                payload = item if isinstance(item, dict) else {"chunk": item}
                yield f"data: {json.dumps(payload)}\n\n"
            yield "data: {\"done\": true}\n\n"
        except Exception as error:
            kind = chat_service.failure_kind(error)
            message = ("The selected model is rate limited. Choose another model to retry."
                       if kind == "rate_limited" else
                       "The message could not be completed. Check its attachments and references before retrying."
                       if kind == "request_error" else
                       chat_service.user_error_message(error) or
                       "The selected model failed. Check its connection or choose another model. Any partial reply has been saved.")
            yield f"data: {json.dumps({'error': message, 'error_kind': kind})}\n\n"

    return StreamingResponse(event_source(), media_type="text/event-stream")


@router.get("/live/snapshot")
async def live_chat_snapshot(request: Request, user: str = Depends(require_user)) -> dict:
    return chat_live.visible_packet(chat_live.snapshot(), user, cli_access.is_app_window(request))


@router.get("/live/items")
async def live_chat_items(session_id: str, turn_id: str, user: str = Depends(require_user)) -> dict:
    """A live turn's items, for a viewer filling a gap after it lost packets (host feature chat_gap_fill)."""
    from core import host_features
    if not host_features.enabled("chat_gap_fill"):
        raise HTTPException(404, "not available")
    chat_live.require_session(session_id, user)
    result = chat_live.items(session_id, turn_id)
    if result is None:
        raise HTTPException(404, "turn not found")
    return result


@router.get("/live/events")
async def live_chat_events(request: Request = None, user: str = Depends(require_user)) -> StreamingResponse:
    # Terminal pairing prompts ride this feed to the app window only.
    app_window = request is not None and cli_access.is_app_window(request)

    async def events():
        queue, initial = chat_live.subscribe()
        try:
            yield f"data: {json.dumps(chat_live.visible_packet(initial, user, app_window))}\n\n"
            while True:
                if request is not None and get_current_user(request) != user:
                    return
                try:
                    packet = await asyncio.wait_for(queue.get(), timeout=15)
                    if request is not None and get_current_user(request) != user:
                        return
                    packet = chat_live.visible_packet(packet, user, app_window)
                    if packet is not None:
                        yield f"data: {json.dumps(packet)}\n\n"
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        finally:
            chat_live.unsubscribe(queue)

    return StreamingResponse(events(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


def _forge_unlocked(request: Request, session: dict) -> None:
    """A Forge session's turn on the public address needs the Forge unlock (core/middleware.py)."""
    if session.get("forge") and request is not None:
        from core.middleware import require_forge_unlock_here
        require_forge_unlock_here(request)


@router.post("/live")
async def start_live_chat(body: ChatRequest, request: Request, user: str = Depends(require_user)) -> dict:
    is_admin = auth_manager.is_admin(user)
    session = chat_live.require_session(body.session_id, user)
    _forge_unlocked(request, session)
    from services import password_guard
    refused = await password_guard.handle(body.session_id, user, body.message)   # a typed password goes nowhere (password_guard)
    if refused is not None:
        return refused
    if session.get("agent_id"):
        return await _start_bot_turn(body, session, user, is_admin, from_phone=phone_device(request) is not None)
    # The header's controls in the person's own words (2026-11-30): "switch to supervised", "use Opus", or
    # "yes" to the approval card on screen. Only this message counts, never anything a model read. A terminal
    # that does not say its words were typed is treated as a script (kairos -p, pipes), whose words are never read.
    origin = body.origin or ("script" if cli_access.current(request) is not None else "typed")
    controlled = await chat_text_controls.handle(body.session_id, user, body.message,
                                                 has_extras=bool(body.attachment_ids or body.references),
                                                 request_id=body.request_id, approval_id=body.approval_id, origin=origin)
    if controlled is not None:
        return controlled
    from services import chat_family
    chat_family.person_wrote(body.session_id)   # its family of nested chats may start turns on its own again
    try:
        chat_service.validate_image_attachments(body.session_id, body.attachment_ids)
        context = await asyncio.to_thread(chat_references.resolve, body.session_id, body.references, is_admin, user)
    except ValueError as error:
        raise HTTPException(422, str(error))
    return chat_live.start(body.session_id, body.message, body.attachment_ids, is_admin,
                           context, chat_references.metadata(body.references), user=user, request_id=body.request_id,
                           from_phone=phone_device(request) is not None, by_hand=phone_device(request) is None)


async def _start_bot_turn(body: ChatRequest, session: dict, user: str, is_admin: bool, *, from_phone: bool = False) -> dict:
    """A live send to a bot's conversation goes through the Bots admission door
    (slot, queue, durable receipt), like every other send to a bot."""
    import uuid
    from core import bot_message_tree
    from services import bot_chat_service
    if not is_admin:
        raise HTTPException(403, "admin privileges required")
    leaf = bot_message_tree.ensure(body.session_id)["thread"]["active_leaf_id"]
    send_id = body.request_id if body.request_id and len(body.request_id) >= 8 else uuid.uuid4().hex
    try:
        result = await bot_chat_service.send(user, body.session_id, {
            "send_id": send_id, "text": body.message, "expected_leaf_id": leaf,
            "attachment_ids": body.attachment_ids, "references": body.references,
            **({"from_phone": True} if from_phone else {"by_hand": True})})
    except ValueError as error:
        status = 409 if isinstance(error, bot_chat_store.Conflict) else 422
        raise HTTPException(status, str(error))
    return {"turn_id": result["turn_id"], "queued": result["queued"], "queue_id": result["queue_id"],
            "reason": result["reason"], "message_id": result.get("message_id")}


@router.post("/live/stop")
async def stop_live_chat(body: StopLiveRequest, user: str = Depends(require_user)) -> dict:
    chat_live.require_session(body.session_id, user)
    return {"stopping": chat_live.stop(body.session_id, body.turn_id)}


class WatchRequest(BaseModel):
    session_id: str = Field(min_length=1, max_length=64)


@router.post("/live/watch")
async def watch_live_chat(body: WatchRequest, user: str = Depends(require_user)) -> dict:
    """A window has this chat open (core/chat_watch.py): a nested chat's turn asks here instead of the Inbox."""
    chat_live.require_session(body.session_id, user)
    from core import chat_watch
    chat_watch.note(body.session_id)
    return {"ok": True, "every": chat_watch.WATCH_PING}


class CompactRequest(BaseModel):
    session_id: str


@router.post("/compact")
async def compact_chat(body: CompactRequest, user: str = Depends(require_user)) -> dict:
    return await chat_service.compact_session(body.session_id)


@router.get("/summary")
async def get_chat_summary(session_id: str, user: str = Depends(require_user)) -> dict:
    _own_chat(session_id, user)
    return chat_summary.get_summary(session_id)


class SummaryRequest(BaseModel):
    session_id: str
    force: bool = False


@router.post("/summary")
async def generate_chat_summary(body: SummaryRequest, user: str = Depends(require_user)) -> dict:
    _own_chat(body.session_id, user)
    return await chat_summary.generate_summary(body.session_id, force=body.force)


@router.post("/attachments")
async def upload_attachment(file: UploadFile, user: str = Depends(require_user)) -> dict:
    content = await file.read(_MAX_ATTACHMENT_BYTES + 1)
    if len(content) > _MAX_ATTACHMENT_BYTES:
        from fastapi import HTTPException
        raise HTTPException(status_code=413, detail="file too large (25MB max)")
    staged = attachments.stage_file(file.filename or "file", content)
    # The chat-file link this upload will have once it is sent with a message
    # (chat_service records it then); the media viewer opens it from the bubble.
    staged["url"] = chat_files.local_url(attachments.staging_dir(), f"{staged['id']}_{staged['filename']}")
    return staged


@router.get("/images/{session_id}/{attachment_id}")
async def chat_image(session_id: str, attachment_id: str, user: str = Depends(require_user)):
    _own_chat(session_id, user)
    session = chat_service.session_manager.get_session(session_id)
    if not session or not any(attachment_id in message.get("image_attachment_ids", [])
                              for message in session.get("messages", [])):
        raise HTTPException(404, "image not found in this chat")
    info = attachments.staged_file_info(attachment_id)
    mime = attachments.image_mime(attachment_id)
    if not info or not mime:
        raise HTTPException(404, "image not found")
    return FileResponse(info[0], media_type=mime, headers={"Cache-Control": "private, no-store"})
