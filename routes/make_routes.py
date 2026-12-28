"""The Makes pane's HTTP surface (core/chat_makes.py, Makes unit B, 2026-11-29): a chat's makes, one make with its
versions, a version's content and download, naming a version, and an app's sandboxed frame.

Every route needs the signed-in owner of the make (an admin reaches all, as with designs); the chat list also checks
the caller owns the chat. Each change a model makes announces `make_changed` on the chat's live feed (owner-filtered by
services/chat_live.visible_packet through the packet's sessionId).
"""
from __future__ import annotations

import asyncio
import re
from typing import Any, Optional, Union

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import HTMLResponse, Response
from pydantic import BaseModel, ConfigDict, Field, StrictFloat, StrictInt, StrictStr

from core import chat_makes, make_comments, make_patch
from core.auth import auth_manager
from core.middleware import require_user

router = APIRouter(prefix="/api/makes", tags=["makes"])
_loop: Optional[asyncio.AbstractEventLoop] = None


def _announce(packet: dict) -> None:
    """A make changed: tell the chat on the live feed (from a worker thread too, through the server's loop)."""
    from services import chat_live
    global _loop
    if not packet.get("sessionId"):
        return

    def send():
        chat_live._broadcast({"type": "make_changed", **packet})
    try:
        _loop = asyncio.get_running_loop()
        send()
        return
    except RuntimeError:
        pass
    if _loop is not None:
        _loop.call_soon_threadsafe(send)


chat_makes.on_change(_announce)


def _bind_loop() -> None:
    global _loop
    if _loop is None:
        try:
            _loop = asyncio.get_running_loop()
        except RuntimeError:
            pass


def _make(make_id: str, user: str) -> dict:
    try:
        return chat_makes.require_user(make_id, user, auth_manager.is_admin(user))
    except LookupError:
        raise HTTPException(404, "Make not found") from None


@router.get("")
async def list_makes(chat: str = Query(min_length=1, max_length=100), user: str = Depends(require_user)) -> list[dict]:
    """A chat's makes, the most recently changed first."""
    _bind_loop()
    from services.chat_live import require_session
    require_session(chat, user)
    admin = auth_manager.is_admin(user)
    return [chat_makes.summary(d) for d in chat_makes.for_session(chat) if d.get("owner") == user or admin]


@router.get("/features")
async def make_features(user: str = Depends(require_user)) -> dict:
    """Which 2.4.0 Makes screens this Kairos has on: chat_deliverable_cards, one preview card per make in a reply (Chats
    item 5A). Off by default."""
    from core import host_features
    out = {"deliverable_cards": host_features.enabled("chat_deliverable_cards")}
    if host_features.enabled("makes_side_card"):
        out["side_card"] = True    # the Makes side card as drawn (static/js/makesSideCard.js); the default answer is unchanged
    if host_features.enabled("makes_evict_hidden"):
        out["evict_hidden"] = True   # a hidden app lets go of its frame and keeps its picture (static/js/makesEvictModel.js)
    return out


@router.get("/gallery")
async def gallery(user: str = Depends(require_user)) -> list[dict]:
    """Library > Makes (unit D): every make this person owns, from every chat, the most recently changed first, each
    with its chat's title (None when the chat is gone). Designs come from /api/designs; the page joins the two."""
    _bind_loop()
    from core.session_manager import session_manager
    admin = auth_manager.is_admin(user)
    titles: dict = {}
    out = []
    for data in chat_makes.list_all():
        if not chat_makes.visible(data, user, admin):
            continue
        row = chat_makes.gallery_row(data)
        sid = row["session_id"]
        if sid not in titles:
            titles[sid] = (session_manager.get_session(sid) or {}).get("title") if sid else None
        row["chat_title"] = titles[sid]
        out.append(row)
    return out


def _own(make_id: str, user: str) -> dict:
    """The make, when this person is its owner: copies, remixes and an app's storage are personal (decision D4), so an
    admin reaching every make does not reach these."""
    data = _make(make_id, user)
    if data.get("owner") != user:
        raise HTTPException(404, "Make not found")
    return data


def _can_edit(data: dict, user: str) -> bool:
    """Who may change a make from its Library tab (pick a part, edit its words or look, comment on it, restore a version):
    its owner, and an admin of this install. An admin already reaches every make (_make), and a make's stored owner can
    differ from the person signed in (a make made in another session, or before accounts were turned on, belongs to
    "local"), so the owner alone left those makes with a Select that did nothing (2026-12-12)."""
    return data.get("owner") == user or auth_manager.is_admin(user)


def _editor(make_id: str, user: str) -> dict:
    """The make, when this person may edit it (_can_edit). Copies and an app's storage stay the owner's own (_own)."""
    data = _make(make_id, user)
    if not _can_edit(data, user):
        raise HTTPException(404, "Make not found")
    return data


class CopyBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: Optional[int] = Field(default=None, ge=1, le=1_000_000)


def _copy_failed(error: Exception):
    raise HTTPException(404 if isinstance(error, LookupError) else 422, str(error).strip("'\"")) from None


@router.post("/{make_id}/duplicate")
async def duplicate(make_id: str, body: CopyBody, user: str = Depends(require_user)) -> dict:
    """An independent copy in the same chat: the version on show becomes its version 1 (empty storage)."""
    _bind_loop()
    data = _own(make_id, user)
    try:
        return chat_makes.summary(chat_makes.copy(make_id, owner=user, session_id=data["session_id"], by="You", version=body.version))
    except (LookupError, ValueError) as error:
        _copy_failed(error)


@router.post("/{make_id}/remix")
async def remix(make_id: str, body: CopyBody, user: str = Depends(require_user)) -> dict:
    """Remix in a new chat: a new chat of this person's, seeded with a copy of the version on show and a first reply
    that names it, so the model reads and changes the copy there. The source and its chat are only read.

    The seeded reply is the model's own earlier words, so it holds only Kairos's text: the make's id, type and version,
    never its model-written title (review L2); the card shows the title from the server. The copy is checked before the
    chat is made, and a copy that still fails removes the chat again (review L3): no empty chat, no server error."""
    _bind_loop()
    from core.session_manager import session_manager
    data = _own(make_id, user)
    n = body.version or data["latest"]
    try:
        chat_makes.validate_content(data["type"], chat_makes.content(make_id, n))
    except (LookupError, ValueError) as error:
        _copy_failed(error)
    session = session_manager.create_session(f"Remix of {data['title']}"[:80], owner_user=user)
    try:
        new = chat_makes.copy(make_id, owner=user, session_id=session["id"], by="You", version=n, title=data["title"])
    except (LookupError, ValueError, OSError) as error:
        session_manager.delete_session(session["id"])
        _copy_failed(error if not isinstance(error, OSError) else ValueError("The copy could not be saved. Try again."))
    session_manager.append_message(session["id"], "assistant", (
        f"This chat remixes {chat_makes.TYPE_NAMES[new['type']].lower()} make {make_id} (version {n}) from another "
        f"chat. It is a separate copy, make {new['id']}: changing it here leaves the original as it was.\n\n"
        f"[Make](/makes/{new['id']})\n\nTell me what to change."))
    return {"session_id": session["id"], "make": chat_makes.summary(new)}


def _revisions_on() -> bool:
    from core import host_features
    return host_features.enabled("makes_revisions")


@router.get("/{make_id}/export")
async def export(make_id: str, v: Optional[int] = Query(default=None, ge=1, le=1_000_000), user: str = Depends(require_user)):
    """One self-contained HTML file (decision D3 a): offline, its libraries inlined, no address of Kairos in it. A
    download, never a page at Kairos's origin."""
    _make(make_id, user)
    try:
        name, page = chat_makes.export_html(make_id, v)
        info = chat_makes.export_info(make_id, v) if _revisions_on() else None
    except LookupError as error:
        raise HTTPException(404, str(error).strip("'\"")) from None
    headers = {"Content-Disposition": f'attachment; filename="{name}"', "Cache-Control": "no-store"}
    if info:
        headers.update({"X-Make-Revision": str(info["revision"]), "X-Make-Export-Status": info["status"],
                        "X-Make-Export-Format": info["format"]})
    return Response(page.encode("utf-8"), media_type="application/octet-stream", headers=headers)


@router.get("/{make_id}/thumb")
async def thumb(make_id: str, user: str = Depends(require_user)) -> Response:
    """An app's card picture from the desktop render worker; 404 without one: "No picture" (the card shows
    a placeholder), or "The picture failed" when this version would not render (the card says so and offers Retry)."""
    _make(make_id, user)
    from core import design_render_bridge
    try:
        png = await design_render_bridge.make_thumbnail(make_id)
    except (LookupError, ValueError, design_render_bridge.Unavailable, RuntimeError):
        png = None
    if not png:
        raise HTTPException(404, "The picture failed" if design_render_bridge.picture_failed(make_id) else "No picture")
    return Response(png, media_type="image/png", headers={"Cache-Control": "no-store"})


class StorageCall(BaseModel):
    model_config = ConfigDict(extra="forbid")
    op: str = Field(min_length=1, max_length=10)
    key: Optional[str] = Field(default=None, max_length=chat_makes.MAX_KEY)
    value: Any = None


@router.post("/{make_id}/storage")
def storage(make_id: str, body: StorageCall, user: str = Depends(require_user)) -> dict:
    """An app's own key-value storage (decision D4), called by the Makes pane for the app it shows, never by the app:
    the make is the one the pane names, so an app reaches only its own. The make's owner only."""
    _own(make_id, user)
    try:
        return chat_makes.storage(make_id, body.op, body.key, body.value)
    except chat_makes.QuotaError as error:
        raise HTTPException(413, str(error)) from None
    except chat_makes.MakeError as error:
        raise HTTPException(422, str(error)) from None
    except LookupError:
        raise HTTPException(404, "Make not found") from None


@router.get("/{make_id}")
async def get_make(make_id: str, user: str = Depends(require_user)) -> dict:
    _bind_loop()
    data = _make(make_id, user)
    # can_edit: whether the Library tab offers Select, Edit text, Tweak, comments and Restore (the routes check it again).
    return chat_makes.summary(data) | {"can_edit": _can_edit(data, user)}


@router.get("/{make_id}/versions/{n}")
async def get_version(make_id: str, n: int, user: str = Depends(require_user)) -> dict:
    data = _make(make_id, user)
    try:
        text = chat_makes.content(make_id, n)
    except LookupError as error:
        raise HTTPException(404, str(error).strip("'\"")) from None
    return {"n": n, "latest": data["latest"], "type": data["type"], "language": data.get("language"), "content": text}


_EXT = {"app": "html", "document": "md", "diagram": "svg"}
_CODE_EXT = {"python": "py", "javascript": "js", "typescript": "ts", "html": "html", "css": "css", "json": "json", "sql": "sql",
             "bash": "sh", "shell": "sh", "powershell": "ps1", "rust": "rs", "go": "go", "java": "java", "c": "c", "c++": "cpp",
             "cpp": "cpp", "c#": "cs", "csharp": "cs", "ruby": "rb", "php": "php", "yaml": "yaml", "markdown": "md"}


@router.get("/{make_id}/download")
async def download(make_id: str, v: Optional[int] = Query(default=None, ge=1, le=1_000_000), user: str = Depends(require_user)):
    data = _make(make_id, user)
    try:
        text = chat_makes.content(make_id, v)
    except LookupError as error:
        raise HTTPException(404, str(error).strip("'\"")) from None
    ext = _EXT.get(data["type"]) or _CODE_EXT.get(data.get("language") or "", "txt")
    name = re.sub(r"[^A-Za-z0-9_-]+", "-", data["title"]).strip("-")[:60] or "make"
    # A download, never a page: it is not rendered at Kairos's origin (the middleware's own policy stays, no scripts).
    return Response(text.encode("utf-8"), media_type="application/octet-stream",
                    headers={"Content-Disposition": f'attachment; filename="{name}-v{v or data["latest"]}.{ext}"',
                             "Cache-Control": "no-store"})


class NameVersion(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Optional[str] = Field(default=None, max_length=chat_makes.MAX_NAME)


@router.post("/{make_id}/versions/{n}/name")
async def name_version(make_id: str, n: int, body: NameVersion, user: str = Depends(require_user)) -> dict:
    """Name a version (it is pinned, never pruned) or clear its name."""
    _make(make_id, user)
    try:
        return chat_makes.summary(chat_makes.name_version(make_id, n, body.name))
    except LookupError as error:
        raise HTTPException(404, str(error).strip("'\"")) from None


@router.post("/{make_id}/versions/{n}/restore")
async def restore_version(make_id: str, n: int, user: str = Depends(require_user)) -> dict:
    """Restore a version (Library phase 4, the Versions drawer): its content becomes the newest version, by you; the
    versions after it stay in the history. Whoever may edit the make (_can_edit); nothing comes from the client but the number."""
    _bind_loop()
    data = _editor(make_id, user)
    if isinstance(n, bool) or not 1 <= n <= 1_000_000:
        raise HTTPException(404, "That version is not kept.")
    try:
        if _revisions_on():
            result = chat_makes.restore(make_id, data["session_id"], n, by="You")
        else:
            text = chat_makes.content(make_id, n)
            result = chat_makes.update(make_id, data["session_id"], text=text, by="You", by_person=True)
    except LookupError as error:
        raise HTTPException(404, str(error).strip("'\"")) from None
    except chat_makes.MakeError as error:
        raise HTTPException(422, str(error)) from None
    return {"make": chat_makes.summary(result["make"]), "version": result["version"], "unchanged": result["unchanged"]}


class NewComment(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: int = Field(ge=1, le=1_000_000)
    text: str = Field(min_length=1, max_length=make_comments.MAX_TEXT)
    pin: Optional[dict] = None


class PatchComment(BaseModel):
    model_config = ConfigDict(extra="forbid")
    resolved: bool


def _comment_failed(error: Exception):
    raise HTTPException(404 if isinstance(error, LookupError) else 422, str(error).strip("'\"")) from None


@router.get("/{make_id}/comments")
async def list_comments(make_id: str, user: str = Depends(require_user)) -> list[dict]:
    """A make's comments (Library phase 4), each with its version and pin. Whoever may edit the make (_can_edit)."""
    _editor(make_id, user)
    return make_comments.list_comments(make_id)


@router.post("/{make_id}/comments")
async def add_comment(make_id: str, body: NewComment, user: str = Depends(require_user)) -> dict:
    _editor(make_id, user)
    try:
        return make_comments.add(make_id, version=body.version, text=body.text, pin=body.pin, by=user)
    except (LookupError, ValueError) as error:
        _comment_failed(error)


@router.patch("/{make_id}/comments/{comment_id}")
async def patch_comment(make_id: str, comment_id: str, body: PatchComment, user: str = Depends(require_user)) -> dict:
    _editor(make_id, user)
    try:
        return make_comments.set_resolved(make_id, comment_id, body.resolved)
    except (LookupError, ValueError) as error:
        _comment_failed(error)


@router.delete("/{make_id}/comments/{comment_id}")
async def delete_comment(make_id: str, comment_id: str, user: str = Depends(require_user)) -> dict:
    _editor(make_id, user)
    try:
        make_comments.delete(make_id, comment_id)
    except (LookupError, ValueError) as error:
        _comment_failed(error)
    return {"ok": True}


class MakeEdit(BaseModel):
    """Edit text or Tweak (Library phase 4b): one place and its new words or up to five looks from make_patch.TWEAKS.
    Never markup or code: core/make_patch.py escapes the words and checks every look."""
    model_config = ConfigDict(extra="forbid")
    version: int = Field(ge=1, le=1_000_000)
    place: str = Field(min_length=1, max_length=600)
    text: Optional[str] = Field(default=None, max_length=make_patch.MAX_TEXT)
    style: Optional[dict[str, Union[StrictStr, StrictInt, StrictFloat]]] = None
    expect: Optional[str] = Field(default=None, max_length=make_patch.MAX_EXPECT)


@router.post("/{make_id}/edits")
async def save_edit(make_id: str, body: MakeEdit, user: str = Depends(require_user)) -> dict:
    """Save one edit as the next version, by you. Whoever may edit the make (_can_edit), on a desktop
    (core/phone_devices.DESKTOP_ONLY), and only on the latest version, so an edit never lands on a version someone else
    has moved past."""
    _bind_loop()
    _editor(make_id, user)

    def save() -> dict:
        # One lock from the version check to the write (review 4b S4): a change from the chat that lands meanwhile is
        # never overwritten by an edit built on the version before it. Off the event loop: the parse is the slow part.
        with chat_makes._lock(make_id):
            data = chat_makes.get(make_id)
            branch = body.version != data["latest"] and _revisions_on()
            if body.version != data["latest"] and not branch:
                raise make_patch.PatchError(f"This make has a newer version (v{data['latest']}). Show it, then edit.", 409)
            new = make_patch.apply(data["type"], chat_makes.content(make_id, body.version), body.place,
                                   text=body.text, style=body.style, expect=body.expect)
            # makes_revisions: an edit built on an older revision is kept as a branch of it, never lost or refused.
            return chat_makes.update(make_id, data["session_id"], text=new, by="You", by_person=True,
                                     base=body.version if branch else None)
    try:
        result = await asyncio.to_thread(save)
    except make_patch.PatchError as error:
        raise HTTPException(error.status, str(error)) from None
    except LookupError as error:
        raise HTTPException(404, str(error).strip("'\"")) from None
    except chat_makes.MakeError as error:
        raise HTTPException(422, str(error)) from None
    answer = {"make": chat_makes.summary(result["make"]), "version": result["version"]}
    if result.get("conflict"):
        answer.update(conflict=True, branch=result["branch"], base=result["base"], latest=result["latest"])
    return answer


@router.post("/{make_id}/branches/{n}/adopt")
async def adopt_branch(make_id: str, n: int, user: str = Depends(require_user)) -> dict:
    """Apply a kept branch on top of the latest as a new revision (makes_revisions): the person's choice after comparing."""
    _bind_loop()
    data = _editor(make_id, user)
    if not _revisions_on():
        raise HTTPException(404, "Not available.")
    try:
        result = chat_makes.adopt_branch(make_id, data["session_id"], n, by="You")
    except LookupError as error:
        raise HTTPException(404, str(error).strip("'\"")) from None
    except chat_makes.MakeError as error:
        raise HTTPException(422, str(error)) from None
    return {"make": chat_makes.summary(result["make"]), "version": result["version"], "unchanged": result["unchanged"]}


@router.get("/{make_id}/frame")
async def frame(make_id: str, request: Request, channel: str = Query(pattern=r"^[A-Za-z0-9_-]{4,40}$"),
                v: Optional[int] = Query(default=None, ge=1, le=1_000_000), edit: bool = Query(default=False),
                user: str = Depends(require_user)):
    """An app's page, for its sandboxed frame. The policy and `sandbox` travel in the header, so the address opened on
    its own is sandboxed too; X-Kairos-Design-Render asks core/middleware.py to keep this policy, which it does only on
    the paths in _OWN_POLICY_PATHS."""
    data = _make(make_id, user)
    if data["type"] != "app":
        raise HTTPException(404, "Only an app has a frame")
    try:
        html = chat_makes.content(make_id, v)
    except LookupError as error:
        raise HTTPException(404, str(error).strip("'\"")) from None
    origin = f"{request.url.scheme}://{request.url.netloc}"
    # The picker only for someone who may edit the make (_can_edit), in the Library's make tab (phase 4b); it gives the page
    # nothing new to reach.
    page = chat_makes.frame_document(html, origin, channel, edit=edit and _can_edit(data, user))
    return HTMLResponse(page, headers={"Content-Security-Policy": chat_makes.frame_header(origin), "X-Kairos-Design-Render": "1",
                                       "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
                                       "Referrer-Policy": "no-referrer", "X-DNS-Prefetch-Control": "off"})
