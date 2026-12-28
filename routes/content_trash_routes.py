"""Deleting, restoring and purging characters and style packs (Delete Characters and Styles, 2026-11-15; core/content_trash.py).

The person's own acts, reachable the way the exact-match choice is (routes/style_pack_routes.py, fifth review):

- The app asks first: POST /api/content-trash/ask (the signed-in person, JSON, this site only) says what would happen
  (the item's name, and for a delete every place it is used) and, when it can go ahead, gives a one-time code bound to
  this account, this person, the action and the item. A code alone does nothing.
- The desktop app's card hands the code to the Electron main process (electron/content-trash.js), which reads what the
  code is for from the backend (/internal/describe), shows its own native prompt naming the item, and sends it to
  /internal/act with its per-launch secret (routes/bot_approval_routes._desktop_only). No page, terminal or tool holds it.
- The paired iPhone app sends the code to /act with its own device token.

A terminal's CLI token never opens any of these (core/cli_access.COOKIE_ONLY), a model's tool token is refused, and no
model tool reaches core/content_trash.py, so no bot, routine or chat deletes anything.

Library > Makes (Makes unit D, 2026-11-30) deletes and restores a chat's make or a design through the same ask, code and
desktop prompt (kind "make" or "design"). Those belong to a person: the ask refuses anyone but the owner (or an admin, as
for designs), and GET ?area=makes lists only the person's own. Studio's list (no area) stays characters and styles.

Delete forever (2026-12-02): POST /forever/ask gives a code to remove one of the person's own trashed makes or designs
now (core/content_trash.purge_item), carried out by the same desktop prompt or phone act. Owner only, not an admin;
only an item already in Recently deleted. A desktop without it answers 404 here, which the iPhone app reads as "not
offered". Studio's "Remove expired now" (action purge) is unchanged.

Delete forever for a chat in Recently deleted (2026-12-06; core/chat_trash.py) uses the same code and the same two
carriers: the ask is POST /api/chat-trash/forever/ask (routes/chat_trash_routes.py), which issues a code of kind "chat",
and _run carries it out. Who may is core/chat_trash._may (whoever may open the chat), checked again when the code is used.
"""
from __future__ import annotations

import secrets
import threading
import time
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from core import accounts, character_store, chat_makes, content_trash, design_store, host_features, style_pack_store
from core.auth import auth_manager
from core.middleware import phone_device, require_user

router = APIRouter(prefix="/api/content-trash", tags=["content-trash"])

NONCE_SECONDS = 300
MAX_NONCES = 500
_nonces: dict[str, dict] = {}
_nonces_lock = threading.Lock()   # requests run on worker threads (final review, 2026-11-16)


class Body(BaseModel):
    model_config = ConfigDict(extra="forbid")


class AskBody(Body):
    action: Literal["delete", "restore", "purge", "switch"]
    kind: Optional[Literal["character", "style_pack", "make", "design", "channel"]] = None
    id: Optional[str] = Field(None, pattern="^([a-f0-9]{12}|[1-9][0-9]{0,11})$")     # a channel's id is its number
    to: Optional[str] = Field(None, min_length=1, max_length=40)


class ForeverBody(Body):
    kind: Literal["make", "design", "character", "style_pack", "channel"]
    id: str = Field(pattern="^([a-f0-9]{12}|[1-9][0-9]{0,11})$")


class ActBody(Body):
    nonce: str = Field(min_length=20, max_length=80)


def _from_the_app(request: Request) -> None:
    """JSON from this site (or the phone app, which sends no Origin), never a model's tool token."""
    if request.headers.get("X-JARVIS-Tool-Token"):
        raise HTTPException(403, "A model's tool access cannot do this.")
    if (request.headers.get("content-type") or "").split(";")[0].strip().lower() != "application/json":
        raise HTTPException(403, "Do this in the Kairos app.")
    origin = request.headers.get("origin")
    if origin and origin.rstrip("/") != str(request.base_url).rstrip("/"):
        raise HTTPException(403, "Do this in the Kairos app.")
    site = request.headers.get("sec-fetch-site")
    if site and site not in ("same-origin", "none"):
        raise HTTPException(403, "Do this in the Kairos app.")


def _desktop_only(request: Request) -> None:
    from routes import bot_approval_routes
    bot_approval_routes._desktop_only(request)


def _issue(user: str, action: str, kind, item_id, to, name: str, count: Optional[int] = None) -> str:
    now = time.time()
    nonce = secrets.token_urlsafe(24)
    with _nonces_lock:
        for key in [k for k, held in _nonces.items() if held["expires"] < now]:
            _nonces.pop(key, None)
        while len(_nonces) >= MAX_NONCES:
            _nonces.pop(next(iter(_nonces)))
        _nonces[nonce] = {"account": accounts.effective_account(), "user": str(user), "action": action, "kind": kind, "id": item_id,
                          "to": to, "name": name, "count": count, "expires": now + NONCE_SECONDS}
    return nonce


def _held(nonce: str, take: bool) -> dict:
    with _nonces_lock:
        held = (_nonces.pop if take else _nonces.get)(nonce, None)
    if not held or held["expires"] < time.time():
        raise HTTPException(409, "This has expired. Reload Studio and try again.")
    return held


def _call(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except content_trash.InUse as error:
        raise HTTPException(409, {"message": str(error), "uses": error.uses, "switchable": error.switchable}) from None
    except PermissionError as error:
        raise HTTPException(403, str(error)) from None
    except LookupError as error:
        raise HTTPException(404, str(error).strip("'")) from None
    except ValueError as error:
        raise HTTPException(422, str(error)) from None


def _studio_kinds() -> tuple:
    """Studio's Recently deleted: characters and styles, and channels while they can be deleted (studio_channel_delete)."""
    extra = (content_trash.CHANNEL,) if host_features.enabled("studio_channel_delete") else ()
    return content_trash.STUDIO_KINDS + extra


def _item_name(kind, item_id) -> str:
    if kind == content_trash.CHANNEL:
        return content_trash.channel_name(content_trash.live_channel(item_id))
    if kind == "character":
        return character_store.get(item_id)["name"]
    if kind == "make":
        return chat_makes.get(item_id)["title"]
    if kind == "design":
        return design_store.manifest(item_id).get("title") or "Untitled design"
    return style_pack_store.get(item_id)["name"]


def _owned(kind, item_id, user: str) -> None:
    """A make or design is its owner's to delete and restore (an admin's too, as for designs); nobody else learns it
    exists."""
    if kind not in content_trash.MAKE_KINDS:
        return
    try:
        owner = content_trash.owner_of(kind, item_id)
    except LookupError:
        raise HTTPException(404, "No such item.") from None
    if owner != user and not auth_manager.is_admin(user):
        raise HTTPException(404, "No such item.")


@router.get("")
def list_trash(area: Optional[Literal["studio", "makes"]] = None, user: str = Depends(require_user)):
    """This account's Recently deleted: each item with its days left before it is removed for good. Studio's characters
    and styles, or with area=makes this person's own makes and designs."""
    if area == "makes":
        admin = auth_manager.is_admin(user)
        items = [{**i, "can_purge": i.get("owner") == user}          # Delete forever is the owner's alone
                 for i in content_trash.list_trash(kinds=content_trash.MAKE_KINDS) if admin or i.get("owner") == user]
        return {"items": items, "retention_days": content_trash.RETENTION_DAYS}
    return {"items": content_trash.list_trash(kinds=_studio_kinds()), "retention_days": content_trash.RETENTION_DAYS}


@router.post("/ask", dependencies=[Depends(_from_the_app)])
def ask(body: AskBody, request: Request, user: str = Depends(require_user)):
    """What an action would do, and a one-time code for the app to carry it out. A delete of something in use answers
    with every use and no code; a style's uses can be switched instead (action switch, with `to`)."""
    if body.action != "purge" and (body.kind is None or body.id is None):
        raise HTTPException(422, "kind and id are needed.")
    if body.action == "switch" and (body.kind != "style_pack" or not body.to):
        raise HTTPException(422, "Switching is for a style, with the style to switch to.")
    if body.kind is not None:
        _call(content_trash._kind, body.kind)
    if body.kind in content_trash.MAKE_KINDS and body.action not in ("delete", "restore"):
        raise HTTPException(422, "A make or design can be deleted or restored.")
    if body.kind is not None and body.id is not None:
        _owned(body.kind, body.id, user)
    out = {"action": body.action, "kind": body.kind, "id": body.id}
    if body.action == "purge":
        expired = [i for i in content_trash.list_trash(kinds=_studio_kinds()) if i["days_left"] == 0]
        out.update(name="", expired=len(expired))
    elif body.action == "restore":
        item = next((i for i in content_trash.list_trash(kinds=content_trash.KINDS)
                     if i["kind"] == body.kind and i["id"] == body.id), None)
        if item is None:
            raise HTTPException(404, "No such item in Recently deleted.")
        out.update(name=item["name"])
    elif body.kind in content_trash.MAKE_KINDS:
        out.update(name=_call(_item_name, body.kind, body.id), uses=[], switchable=False)   # nothing else needs it
    else:
        name = _call(_item_name, body.kind, body.id)
        uses = _call({"character": content_trash.character_uses, "channel": content_trash.channel_uses}.get(
            body.kind, content_trash.style_pack_uses), body.id)
        out.update(name=name, uses=uses, switchable=content_trash._switchable(body.kind, uses))
        if body.action == "switch":
            target = _call(content_trash._usable_target, body.to)
            if target["id"] == body.id:
                raise HTTPException(422, "Choose another style to switch to.")
            out.update(to=target["id"], to_name=target["name"])
        elif uses:
            return out                          # in use: the app shows where, and offers the switch for a style
    out["nonce"] = _issue(user, body.action, body.kind, body.id, out.get("to"), out["name"])
    return out


@router.post("/forever/ask", dependencies=[Depends(_from_the_app)])
def ask_forever(body: ForeverBody, user: str = Depends(require_user)):
    """A code to delete one of the person's own makes or designs in Recently deleted forever, now. Anyone else, an admin
    included, and anything not in the trash, gets 404. A character or style (studio_delete_forever) is the account's,
    and the act itself refuses one still in use."""
    studio_kind = body.kind in _studio_kinds()
    if (studio_kind or body.kind == content_trash.CHANNEL) and not host_features.enabled("studio_delete_forever"):
        raise HTTPException(422, "Delete forever is for a make or a design.")
    item = next((i for i in content_trash.list_trash(kinds=_studio_kinds() if studio_kind else content_trash.MAKE_KINDS)
                 if i["kind"] == body.kind and i["id"] == body.id and (studio_kind or i.get("owner") == user)), None)
    if item is None:
        raise HTTPException(404, "No such item in Recently deleted.")
    out = {"action": "forever", "kind": body.kind, "id": body.id, "name": item["name"]}
    out["nonce"] = _issue(user, "forever", body.kind, body.id, None, item["name"])
    return out


def _run(held: dict, surface: str):
    action, kind, item_id = held["action"], held["kind"], held["id"]
    if action == "delete":
        return _call(content_trash.delete, kind, item_id, held["user"], surface)
    if action == "restore":
        return _call(content_trash.restore, kind, item_id, held["user"], surface)
    if action == "forever" and kind == "chat":      # a chat in Recently deleted (routes/chat_trash_routes.py)
        from core import chat_trash
        return _call(chat_trash.purge_item, item_id, held["user"], surface)
    if action == "forever":
        return _call(content_trash.purge_item, kind, item_id, held["user"], surface)
    if action == "switch":
        return _call(content_trash.switch_and_delete, item_id, held["to"], held["user"], surface)
    return {"removed": _call(content_trash.purge_now, held["user"], surface)}


def _phone_only(request: Request) -> None:
    if phone_device(request) is None:
        raise HTTPException(403, "Delete and restore in Studio in the Kairos desktop app or the iPhone app.")
    _from_the_app(request)


@router.post("/act", dependencies=[Depends(_phone_only)])
def act_phone(body: ActBody, request: Request, user: str = Depends(require_user)):
    """The paired iPhone app's own token, JSON and the code: the code's action, as this phone's person."""
    held = _held(body.nonce, take=True)
    if (held["account"], held["user"]) != (accounts.effective_account(), user):
        raise HTTPException(409, "This has expired. Reload Studio and try again.")
    return _run(held, "phone")


@router.post("/internal/describe", dependencies=[Depends(_desktop_only)])
def describe_desktop(body: ActBody):
    """What a code is for, read by the desktop shell before its own prompt: its words come from here, not the page."""
    held = _held(body.nonce, take=False)
    count = held.get("count")
    if held["kind"] == "chat" and held["action"] == "forever":       # what goes with it may have changed since the ask
        from core import chat_trash
        with accounts.as_account(held["account"]):
            try:
                count = chat_trash.forever_count(held["id"], held["user"])
            except LookupError:
                pass
    return {k: held[k] for k in ("action", "kind", "id", "name")} | {"to_name": _target_name(held), "count": count}


def _target_name(held) -> Optional[str]:
    if not held.get("to"):
        return None
    with accounts.as_account(held["account"]):
        from core import style_packs
        pack = style_packs.get(held["to"])
        return pack["name"] if pack else held["to"]


@router.post("/internal/act", dependencies=[Depends(_desktop_only)])
def act_desktop(body: ActBody):
    """The desktop card's action, sent by the Electron main process after its own prompt. The code says whose it was;
    it runs in that account, as that person."""
    held = _held(body.nonce, take=True)
    with accounts.as_account(held["account"]):
        return _run(held, "desktop")
