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

from core import bot_chat_store, attachments, chat_archive, chat_artifacts, chat_files, chat_makes, chat_references, cli_access, mobile_activity, office_preview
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
    # In a chat a bot answers in (core/chat_bot.py): "kairos" gives just this message to Kairos. Anywhere else it changes nothing.
    answer_by: Literal["kairos"] | None = None
    # "Run again with…" under a reply there: a model on that bot's own list, for this answer only (services/bot_model_choice.py).
    model_key: str | None = Field(default=None, max_length=400)
    # The message is this chat's message of that number, asked again: it and everything after it are replaced by the new turn, in
    # one request: refused, the old reply is still there; accepted, the question is saved in its place at once, as any message
    # is, so a Stop or an error before the reply begins leaves the question.
    replace_from: int | None = Field(default=None, ge=0)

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
    # Who will answer, as the message itself will say it (ChatRequest): the picture is checked against that model.
    answer_by: Literal["kairos"] | None = None
    model_key: str | None = Field(default=None, max_length=400)


class StopLiveRequest(BaseModel):
    session_id: str
    turn_id: str | None = None  # names the turn to stop: a late request never reaches the next one


@router.post("/validate-attachments")
async def validate_attachments(body: ValidateAttachmentsRequest, user: str = Depends(require_user)) -> dict:
    if chat_service.session_manager.get_session(body.session_id) is None:
        raise HTTPException(404, "session not found")
    try:
        chat_service.validate_image_attachments(body.session_id, body.attachment_ids, body.model_key, body.answer_by)
    except ValueError as error:
        raise HTTPException(422, str(error))
    return {"ok": True}


async def _no_wait(body: ChatRequest, user: str) -> None:
    """The two send paths without a live turn (channels, older clients): a bot that answers in this chat must be able to
    now. They have no way to wait for a busy bot, to give one message to Kairos or to replace a reply."""
    if body.replace_from is not None:
        raise HTTPException(422, "Only POST /api/chat/live replaces a reply")
    from services import chat_bot_service
    if await chat_bot_service.before_send(body.session_id, user, None) == "wait":
        raise HTTPException(409, "The bot is busy in other chats. Try again when it is free.", headers={"X-Reason": "capacity"})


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
    await _no_wait(body, user)
    chat_archive.person_wrote(body.session_id)
    from core import job_origin
    job_origin.person_asks()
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
    await _no_wait(body, user)
    chat_archive.person_wrote(body.session_id)

    async def event_source():
        from core import job_origin
        job_origin.person_asks()
        try:
            async for item in chat_service.stream_message(body.session_id, body.message, body.attachment_ids, is_admin,
                                                          reference_context, chat_references.metadata(body.references), person_here=True):
                # A dict is a typed event - today, a permission request raised
                # while the reply was being produced. Text stays exactly as it
                # was, so nothing about the existing protocol changes.
                payload = item if isinstance(item, dict) else {"chunk": item}
                yield f"data: {json.dumps(payload)}\n\n"
            yield "data: {\"done\": true}\n\n"
        except Exception as error:
            kind = chat_service.failure_kind(error)
            yield f"data: {json.dumps({'error': chat_service.failure_words(error), 'error_kind': kind})}\n\n"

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


@router.get("/live/taken")
async def live_chat_taken(session_id: str, request_id: str, user: str = Depends(require_user)) -> dict:
    """Whether the message sent with this number was taken: for a window whose answer was lost on the way (it runs, has run, or waits
    for its bot). "No" may still become yes: the request can be on its way."""
    from services import chat_bot_service
    chat_live.require_session(session_id, user)
    return {"taken": bool(mobile_activity.find_request(user, session_id, request_id) or chat_bot_service.held(session_id, request_id))}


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
        if body.replace_from is not None:
            raise HTTPException(409, "Use the bot conversation's edit and redo; they keep every version")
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
    from services import chat_bot_service
    again = chat_bot_service.held(body.session_id, body.request_id)
    if again is not None:
        return again
    from services import chat_family
    chat_family.person_wrote(body.session_id)   # its family of nested chats may start turns on its own again
    try:
        chat_service.validate_image_attachments(body.session_id, body.attachment_ids, body.model_key, body.answer_by)
        context = await asyncio.to_thread(chat_references.resolve, body.session_id, body.references, is_admin, user)
    except ValueError as error:
        raise HTTPException(422, str(error))
    answer_by = model_key = None
    if not chat_live.is_processing(body.session_id):
        answer_by = await chat_bot_service.before_send(body.session_id, user, body.answer_by)
        if body.model_key and answer_by != "kairos":
            chat_bot_service.may_use(body.session_id, body.model_key)
            model_key = body.model_key
    chat_archive.person_wrote(body.session_id)   # an archived chat comes back; one waiting to be archived stays

    extra = chat_service._user_message_extra(chat_references.metadata(body.references), body.attachment_ids)

    def go(index: int | None = None) -> dict:
        if answer_by == "wait":
            return chat_bot_service.hold(body.session_id, user, text=body.message, attachment_ids=body.attachment_ids,
                                         references=body.references, metadata=chat_references.metadata(body.references),
                                         from_phone=phone_device(request) is not None, request_id=body.request_id,
                                         extra=extra, index=index, model_key=model_key)
        return chat_live.start(body.session_id, body.message, body.attachment_ids, is_admin,
                               context, chat_references.metadata(body.references), user=user, request_id=body.request_id,
                               from_phone=phone_device(request) is not None, by_hand=phone_device(request) is None, person_here=True,
                               answer_by=answer_by, accepted_index=index, model_key=model_key)
    if body.replace_from is None or (body.request_id and mobile_activity.find_request(user, body.session_id, body.request_id)):
        return go()     # a request sent twice finds its own turn; nothing is cut a second time
    return await _instead(body.session_id, body.replace_from, body.message, extra, go)


async def _instead(session_id: str, keep: int, text: str, extra: dict, go) -> dict:
    """The chat's question `keep` asked again, in place of it and its reply. If the turn cannot begin, the chat is as it was."""
    from core.session_manager import session_manager

    def still_there() -> None:
        messages = (session_manager.get_session(session_id) or {}).get("messages", [])
        if keep >= len(messages) or messages[keep].get("role") != "user" or any(m.get("role") == "user" for m in messages[keep + 1:]):
            raise HTTPException(409, "This chat has changed since. Open it again, then try once more.")
    async with chat_service.session_operation(session_id):      # 409 while a reply is running
        still_there()
        await chat_service.close_session_brain(session_id)
        still_there()       # closing takes a moment, and the chat may have changed in it
    before = session_manager.ask_again(session_id, keep, text, extra)    # nothing waits between here and the turn's start
    try:
        return go(keep)
    except BaseException:
        session_manager.put_back(before)
        raise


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
    stopping = chat_live.stop(body.session_id, body.turn_id)
    if not stopping and body.turn_id is None:   # Stop in the Session Rail on a chat whose job waits for its bot
        from services import chat_bot_service
        stopping = await chat_bot_service.stop_waiting(body.session_id)
    return {"stopping": stopping}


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
