"""What connected apps returned in a chat, and their own pages (core/app_results.py, core/app_views.py; the shape, the
rules and the packets: specs/connector-results.md). For the desktop page and the iPhone app alike.

The records themselves come with the chat (`app_results` on a reply) and on its live feed. Here is what is too large for
them, an app's page for its sandboxed frame, and the one door for that page's calls. Every route needs the chat's owner.
"""
import asyncio
import json
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictStr

from core import accounts, app_results, app_spend, app_views, permissions
from core.auth import auth_manager
from core.middleware import require_user
from services import chat_live

router = APIRouter(prefix="/api/app-results", tags=["app-results"])

_LEFT: set[asyncio.Task] = set()      # calls under way: one that went out finishes and is written down, also when its window closed


class PageCall(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: StrictStr = Field(min_length=1, max_length=200)
    arguments: dict = Field(default_factory=dict)
    press: StrictStr = Field(default="", max_length=80)     # the press in the page that it follows (static/js/appFrame.js), "" for none


class Answer(BaseModel):
    model_config = ConfigDict(extra="forbid")
    went: Optional[StrictBool]        # did it go through, as the person saw it in the app; null takes the answer back


class Note(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: StrictStr = Field(min_length=1, max_length=4000)
    by: Optional[Literal["app"]] = None     # the app's page said it (its ui/message), not the person


def _record(session_id: str, record_id: str, user: str) -> dict:
    chat_live.require_session(session_id, user)
    found = app_results.find(session_id, record_id)
    if found is None:
        raise HTTPException(404, "There is no such result in this chat")
    return found


def _page(session_id: str, record_id: str, user: str) -> None:
    if not app_views.enabled():
        raise HTTPException(404, "Apps' pages are off")
    _record(session_id, record_id, user)


@router.get("/features")
async def features(user: str = Depends(require_user)) -> dict:
    return {"chat_app_results": app_results.enabled(), "chat_app_pages": app_views.enabled(), "connector_paid_calls": app_spend.enabled()}


@router.get("/{session_id}/{record_id}")
async def record(session_id: str, record_id: str, user: str = Depends(require_user)) -> dict:
    return _record(session_id, record_id, user)


@router.get("/{session_id}/{record_id}/data")
async def data(session_id: str, record_id: str, user: str = Depends(require_user)) -> dict:
    """The whole structured content, also when it was too large for the record."""
    _record(session_id, record_id, user)
    kept = app_results.bundle(session_id, record_id) or {}
    if "structuredContent" not in (kept.get("result") or {}):
        raise HTTPException(404, "This result has no data")
    return {"data": kept["result"]["structuredContent"]}


@router.get("/{session_id}/{record_id}/view")
async def view(session_id: str, record_id: str, user: str = Depends(require_user)) -> dict:
    """What the host needs to open the app's page and to answer it: for static/js/appFrame.js or the iPhone's own."""
    _page(session_id, record_id, user)
    try:
        return app_views.opening(session_id, record_id)
    except app_views.PageError as error:
        raise HTTPException(error.status, str(error)) from None


@router.get("/{session_id}/{record_id}/frame")
async def frame(session_id: str, record_id: str, user: str = Depends(require_user)):
    """The app's page, for its sandboxed frame. The policy and `sandbox` travel in the header, so the address opened on its
    own is sandboxed too; core/middleware.py keeps that header only on the paths in _OWN_POLICY_PATHS."""
    _page(session_id, record_id, user)
    try:
        kept = app_views._view(session_id, record_id)
    except app_views.PageError as error:
        raise HTTPException(error.status, str(error)) from None
    return HTMLResponse(app_views.document(kept), headers={
        "Content-Security-Policy": app_views.header(kept), "X-Kairos-Design-Render": "1", "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-DNS-Prefetch-Control": "off"})


@router.get("/unanswered")
async def unanswered(user: str = Depends(require_user)) -> dict:
    """Paid requests of this account that got no answer."""
    return {"requests": app_spend.waiting()}


@router.post("/unanswered/{digest}/checked")
async def checked_request(digest: str, user: str = Depends(require_user)) -> dict:
    """The person looked in the app after a paid request that got no answer: the next one like it asks without the warning."""
    if not app_spend.checked(key=digest):
        raise HTTPException(404, "There is no such request.")
    return {"ok": True}


@router.post("/{session_id}/{record_id}/checked")
async def checked_record(session_id: str, record_id: str, user: str = Depends(require_user)) -> dict:
    """The same, from the result in its chat."""
    _record(session_id, record_id, user)
    if not app_spend.checked(record_id=record_id):
        raise HTTPException(404, "There is no such request.")
    return {"ok": True}


@router.post("/{session_id}/{record_id}/answer")
async def answer(session_id: str, record_id: str, body: Answer, user: str = Depends(require_user)) -> dict:
    """"It went through" or "It didn't go through": what the person saw in the app after a paid request that got no answer and that Check
    did not find. Null is Undo, until the same is asked for again. Only whoever sent it can look there, so somebody else who may open
    the chat cannot say it. Nothing is sent."""
    _record(session_id, record_id, user)
    owner = (chat_live.require_session(session_id, user)).get("owner_user")
    if owner is not None and not accounts.same_person(owner, user):
        raise HTTPException(403, "Somebody else sent this with their own connection, so only they can look it up and say so.")
    try:
        found = app_results.answer(session_id, record_id, body.went)
        if not app_spend.answered(record_id, body.went):
            if body.went is None:       # its request is known no more: nothing stands guard that could be put back
                raise ValueError(app_results.ANEW)
            found = app_results.change(session_id, record_id, lambda record: record.pop("undo", None))
    except ValueError as error:
        raise HTTPException(409, str(error)) from None
    return {"record": found}


@router.post("/{session_id}/{record_id}/checked/{digest}")
async def checked(session_id: str, record_id: str, digest: str, user: str = Depends(require_user)) -> dict:
    """The person looked in the app after a call that got no answer: it may be sent again. Their own press in Kairos."""
    _page(session_id, record_id, user)
    try:
        return app_views.checked(session_id, record_id, digest)
    except app_views.PageError as error:
        raise HTTPException(error.status, str(error)) from None


@router.post("/{session_id}/{record_id}/check")
async def check(session_id: str, record_id: str, user: str = Depends(require_user)) -> dict:
    """How it stands, asked of the app with its own status tool. It never sends the request itself again."""
    _record(session_id, record_id, user)
    surface = f"chat:{session_id}"
    # The person is here: a tool set to Allowed counts as that only in a chat somebody watches (core/permissions.py `_ask_queue`).
    here = permissions.OwnChannel(surface)
    look = app_views.look_again(session_id, record_id, user, auth_manager.is_admin(user))
    try:
        return {"record": await (look if surface in permissions._channels else asyncio.create_task(look, context=here.context()))}
    except app_views.PageError as error:
        raise HTTPException(error.status, str(error)) from None
    finally:
        here.close()


@router.post("/{session_id}/{record_id}/note")
async def note(session_id: str, record_id: str, body: Note, user: str = Depends(require_user)) -> dict:
    """The person's own note under a result, or what the app's page said for the chat; no model and no app reads it."""
    _record(session_id, record_id, user)
    try:
        return {"record": app_results.add_note(session_id, record_id, body.text, body.by or "")}
    except ValueError as error:
        raise HTTPException(409, str(error)) from None


@router.put("/{session_id}/{record_id}/still")
async def put_still(session_id: str, record_id: str, request: Request, user: str = Depends(require_user)) -> dict:
    """A picture of the page as it looks (a PNG as the body, at most 2 MB), taken by Kairos's own window."""
    _page(session_id, record_id, user)
    png = b""
    async for piece in request.stream():
        png += piece
        if len(png) > app_results.STILL_BYTES:
            raise HTTPException(413, "Send a PNG picture of at most 2 MB.")
    try:
        kept = app_results.keep_still(session_id, record_id, png)
    except ValueError as error:
        raise HTTPException(400, str(error)) from None
    if kept is None:
        raise HTTPException(404, "This app's page is not available.")
    return {"record": kept}


@router.get("/{session_id}/{record_id}/still")
async def get_still(session_id: str, record_id: str, user: str = Depends(require_user)) -> FileResponse:
    """The still also shows while pages are off: it is a picture, nothing of the app runs."""
    _record(session_id, record_id, user)
    path = app_results.still(session_id, record_id)
    if path is None:
        raise HTTPException(404, "There is no picture of this page.")
    return FileResponse(path, media_type="image/png", headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store"})


@router.post("/{session_id}/{record_id}/call")
async def call(session_id: str, record_id: str, body: PageCall, user: str = Depends(require_user)) -> StreamingResponse:
    """One tools/call from the app's page, as `data:` lines: {"permission": request} while the person is asked (answered
    at /api/permissions/{id}/answer), then {"result": CallToolResult} or {"error": words, "status": n}. What this call asks is
    told here and nowhere else, also while a turn runs in the chat, and nothing that anybody else asks is told here."""
    _page(session_id, record_id, user)
    is_admin = auth_manager.is_admin(user)

    over = lambda: None       # what ends it, once there is something to end

    async def stream():
        nonlocal over
        queue, state, ask = permissions.OwnChannel(f"chat:{session_id}"), {}, None

        def end() -> None:
            """The answer is told, or nobody listens any more. It waits for nothing: when the browser goes, the web server
            cancels every wait here, again and again. A call that is out ends by itself, so it is not sent twice; any other
            is dropped, and its question with it."""
            if ask is not None:
                ask.cancel()
            if not task.done() and not state.get("sent"):
                task.cancel()
            queue.close()

        def done(ended: asyncio.Task) -> None:
            _LEFT.discard(ended)
            if not ended.cancelled():
                ended.exception()
            queue.close()
        task = asyncio.create_task(app_views.call(session_id, record_id, body.name, body.arguments, user, is_admin, state, body.press), context=queue.context())
        _LEFT.add(task)
        task.add_done_callback(done)
        over = end
        try:
            ask = asyncio.ensure_future(queue.get())
            while not task.done():
                await asyncio.wait({task, ask}, return_when=asyncio.FIRST_COMPLETED)
                if ask.done():
                    packet = ask.result()
                    yield _line(packet if "permission_closed" in packet else {"permission": packet})
                    ask = asyncio.ensure_future(queue.get())
            try:
                yield _line({"result": task.result()})
            except app_views.PageError as error:
                yield _line({"error": str(error), "status": error.status})
            except Exception:
                app_views.logger.exception("a call from an app's page failed")
                yield _line({"error": "The call did not work.", "status": 500})
        finally:
            end()
    return _Packets(stream(), lambda: over(), media_type="text/event-stream", headers={"Cache-Control": "no-store"})


class _Packets(StreamingResponse):
    """A stream whose end is told also when the browser goes while a packet is being written: the generator then stands at its
    `yield`, and nothing closes it at once."""

    def __init__(self, content, over, **kwargs):
        super().__init__(content, **kwargs)
        self._over = over

    async def __call__(self, scope, receive, send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            self._over()


def _line(packet: dict) -> str:
    return "data: " + json.dumps(packet) + "\n\n"
