"""The /s/ routes: what the public address serves to people with a share token or an access key (Share build, 2026-12-13).

Spec: Kairos Media/design-viewer/share-proposal.md, "Build spec". core/route_access.py gives these routes (and only
these) the SHARED_VIEW class: reachable without an account, each demanding its own proof here. No /api/ route is
reachable with a token, and none of these reads a cookie or a sign-in.

    Browser (a token in the address, read only, GET):
      GET  /s/{token}                       the viewer page
      GET  /s/{token}/version               {"version": n}, asked every minute by the page
      GET  /s/{token}/frame                 a make's frame
      GET  /s/{token}/board/{slug}          one board of a design
      GET  /s/{token}/asset/{name}          a picture of the design
      GET  /s/{token}/font/{folder}/{file}  a font the design uses
    Another Kairos (JSON; an access key goes in `Authorization: Bearer`, an invite token in the body):
      POST /s/a/request-code                the sharer emails a 6-digit code to the invited address
      POST /s/a/verify-code                 the code is entered; an access key for this person and install comes back, once
      GET  /s/a/item                        the item (header X-Have-Version: n answers "unchanged")
      GET  /s/a/asset/{name}, /s/a/font/{folder}/{file}
      POST /s/a/edit                        an editor's change, saved as a new version attributed to them
      POST /s/a/leave                       the recipient's install stops using its key

What every answer carries: Cache-Control no-store, X-Robots-Tag noindex, Referrer-Policy no-referrer, a strict
Content-Security-Policy, nosniff. A token or key never rides in a query string (any query string is refused) and never
reaches a log (core/tunnel_guard.log_path masks it, and nothing here logs one). Every request re-reads the grant:
revoke, expiry, a deleted or trashed item and a removed account end it at once. Per-address and per-token limits, the
code step's own, and a shut-out for an address that keeps guessing (core/share_limits.py).
"""
from __future__ import annotations

import secrets
import time
from typing import Optional

from fastapi import APIRouter, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
from pydantic import BaseModel, ConfigDict, Field

from core import accounts, chat_makes, design_html, design_store, design_systems, share_limits, share_mail, share_store, share_view

router = APIRouter(tags=["share"])

NOT_VALID = "This link is not valid, or it has ended."
MAX_EDIT_BYTES = 300 * 1024
BASE_HEADERS = {"Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "no-referrer",
                "X-Content-Type-Options": "nosniff", "X-DNS-Prefetch-Control": "off"}


def _headers(**extra) -> dict:
    return {**BASE_HEADERS, **extra}


def _fail(status: int, detail: str, **extra) -> JSONResponse:
    return JSONResponse({"detail": detail}, status_code=status, headers=_headers(**extra))


def _caller(request: Request) -> str:
    return (request.client.host if request.client else None) or "unknown"


def _digest(value: str) -> str:
    return share_store.hash_secret(value)[:16]


def _enter(request: Request, token: Optional[str] = None, *, code: bool = False) -> Optional[JSONResponse]:
    """The checks before any proof is looked at: no query string (a token is never taken from one), the caller's and the
    token's rate limits, and the shut-out for an address that keeps presenting tokens that name nothing."""
    if request.url.query:
        return _fail(400, "This address takes no query string.")
    who = _caller(request)
    if not share_limits.FAILURES.allow(who, count=False):
        return _fail(429, "Too many tries. Wait a few minutes.", **{"Retry-After": "60"})
    if not share_limits.PER_ADDRESS.allow(who):
        return _fail(429, "Too many requests. Wait a minute.", **{"Retry-After": "30"})
    if token is not None and not share_limits.PER_TOKEN.allow(_digest(token)):
        return _fail(429, "Too many requests for this link. Wait a minute.", **{"Retry-After": "30"})
    if code and not share_limits.CODE_PER_ADDRESS.allow(who):
        return _fail(429, "Too many code requests. Try again later.", **{"Retry-After": "300"})
    return None


def _nothing(request: Request) -> JSONResponse:
    """The one answer for a token that names no live share, whatever the reason (wrong, expired, revoked, deleted)."""
    share_limits.FAILURES.allow(_caller(request))
    return _fail(404, NOT_VALID)


def _live(request: Request, token: str, kind: Optional[str] = None):
    """(grant, None) for a live link or invite token (of `kind` when given), else (None, the refusal)."""
    refusal = _enter(request, token)
    if refusal is not None:
        return None, refusal
    grant = share_store.resolve(token)
    if grant is None or (kind is not None and grant["kind"] != kind):
        return None, _nothing(request)
    return grant, None


BROWSER_INSTALL = "web-"   # the code page's install ids (share_view.CODE_SCRIPT); another Kairos's key never opens /s/
BROWSER_KEY_SECONDS = 12 * 3600   # a browser enters the code again after this, so a forwarded address soon stops working


def _view_grant(token: str) -> tuple[Optional[dict], bool, Optional[dict]]:
    """(grant, is_invite, key row) for /s/<x>: a live link's token, an invitation's token (is_invite: the code page,
    never the item), or the access key a browser got with the emailed code in the last 12 hours. Nothing otherwise."""
    grant = share_store.resolve(token)
    if grant is not None:
        return grant, grant["scope"] == "person", None
    found = share_store.resolve_key(token)
    if found is None or not str(found[1].get("install") or "").startswith(BROWSER_INSTALL):
        return None, False, None
    if float(found[1].get("created") or 0) + BROWSER_KEY_SECONDS < time.time():
        share_store.revoke_key(found[1]["id"])
        return None, False, None
    return found[0], False, found[1]


def _viewable(request: Request, token: str, kind: Optional[str] = None):
    """(grant, None) for what a browser may view at /s/<x>: a live link's token, or the access key a browser got with
    the emailed code. An invitation's own token never shows the item (David, 2026-12-13: the code first, even to view)."""
    refusal = _enter(request, token)
    if refusal is not None:
        return None, refusal
    grant, invite, _ = _view_grant(token)
    if grant is None or invite or (kind is not None and grant["kind"] != kind):
        return None, _nothing(request)
    return grant, None


def _sharer(grant: dict) -> str:
    name = str(grant.get("owner_user") or "")
    return name if name and name != "local" else "someone on Kairos"


# -- another Kairos ----------------------------------------------------------------------------------------------------

class TokenBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    token: str = Field(min_length=32, max_length=64)
    install: str = Field(min_length=16, max_length=64)


class VerifyBody(TokenBody):
    code: str = Field(min_length=1, max_length=12)
    label: Optional[str] = Field(default=None, max_length=60)


class EditBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    base_version: int = Field(ge=0, le=10_000_000)
    content: Optional[str] = Field(default=None, max_length=MAX_EDIT_BYTES)
    board: Optional[str] = Field(default=None, max_length=60)
    html: Optional[str] = Field(default=None, max_length=MAX_EDIT_BYTES)


async def _json(request: Request, model):
    """A JSON body, only from a request that says so: a form another page could post is not one."""
    if not (request.headers.get("content-type") or "").lower().startswith("application/json"):
        raise HTTPException(415, "Send application/json.")
    try:
        return model.model_validate_json(await request.body())
    except Exception:  # noqa: BLE001 - never echo what was wrong with a body that holds a token
        raise HTTPException(422, "That request is not valid.") from None


def _bearer(request: Request) -> Optional[str]:
    value = request.headers.get("authorization") or ""
    scheme, _, key = value.partition(" ")
    return key.strip() if scheme.lower() == "bearer" else None


def _keyed(request: Request):
    """((grant, key row), None) for a live access key, else (None, the refusal)."""
    refusal = _enter(request)
    if refusal is not None:
        return None, refusal
    key = _bearer(request)
    if key is not None and not share_limits.PER_TOKEN.allow(_digest(key)):
        return None, _fail(429, "Too many requests. Wait a minute.", **{"Retry-After": "30"})
    found = share_store.resolve_key(key)
    # A browser's key (got on the code page, kept in its address) only views, at /s/<key>: it never fetches, edits or
    # leaves here (security review 2026-12-13: an address in a history or a screen share must not be able to edit).
    if found is None or str(found[1].get("install") or "").startswith(BROWSER_INSTALL):
        return None, _nothing(request)
    return found, None


@router.post("/s/a/request-code")
async def request_code(request: Request):
    refusal = _enter(request, code=True)
    if refusal is not None:
        return refusal
    try:
        body = await _json(request, TokenBody)
    except HTTPException as error:
        return _fail(error.status_code, error.detail)
    if not share_limits.CODE_PER_TOKEN.allow(_digest(body.token)):
        return _fail(429, "Too many code requests for this invite. Try again later.", **{"Retry-After": "300"})
    grant = share_store.resolve(body.token)
    if grant is None or grant["scope"] != "person":
        return _nothing(request)
    try:
        code = share_store.issue_code(grant, body.install)
    except share_store.ShareError as error:
        return _fail(error.status, str(error))
    with accounts.as_account(grant["owner_account"]):
        title = share_view.title_of(grant["kind"], grant["item_id"])
    text = (f"Your Kairos code is {code}.\n\nEnter it in Kairos to open \"{title}\", shared with you by {_sharer(grant)}. "
            "It works for 10 minutes. If you did not ask for this, ignore this message: nothing is opened without the code.")
    try:
        # Sent because its person invited this address by hand, so also from an account of theirs from before sign-in.
        with accounts.as_account(grant["owner_account"]), accounts.afresh(False):
            await share_mail.send(str(grant["owner_user"] or ""), grant["email"], "Your Kairos code", text)
    except (share_mail.MailUnavailable, ValueError):
        return _fail(503, "The sharer's Kairos cannot send email right now. Ask them to share again.")
    except Exception:  # noqa: BLE001 - a mail provider's failure text can name hosts and addresses: never relayed
        return _fail(503, "The code could not be sent. Try again in a moment.")
    return JSONResponse({"ok": True, "sent_to": share_mail.mask(grant["email"]), "sharer": _sharer(grant)}, headers=_headers())


@router.post("/s/a/verify-code")
async def verify_code(request: Request):
    refusal = _enter(request, code=True)
    if refusal is not None:
        return refusal
    try:
        body = await _json(request, VerifyBody)
    except HTTPException as error:
        return _fail(error.status_code, error.detail)
    if not share_limits.CODE_PER_TOKEN.allow(_digest(body.token)):
        return _fail(429, "Too many tries for this invite. Wait a few minutes.", **{"Retry-After": "300"})
    grant = share_store.resolve(body.token)
    if grant is None or grant["scope"] != "person":
        return _nothing(request)
    try:
        issued = share_store.check_code(grant, body.install, body.code, body.label)
    except share_store.ShareError as error:
        return _fail(error.status, str(error))
    with accounts.as_account(grant["owner_account"]):
        title = share_view.title_of(grant["kind"], grant["item_id"])
    return JSONResponse({"key": issued["key"], "role": grant["role"], "kind": grant["kind"], "title": title,
                         "sharer": _sharer(grant), "expires": grant["expires"]}, headers=_headers())


@router.get("/s/a/item")
def item(request: Request):
    found, refusal = _keyed(request)
    if refusal is not None:
        return refusal
    grant, key_row = found
    have = request.headers.get("x-have-version") or ""
    try:
        with accounts.as_account(grant["owner_account"]):
            current = share_view.version_of(grant["kind"], grant["item_id"])
            payload = ({"unchanged": True, "version": current, "role": grant["role"], "expires": grant["expires"]}
                       if have.isdigit() and int(have) == current else share_view.bundle(grant, sharer=_sharer(grant)))
    except LookupError:
        return _nothing(request)
    share_store.touch_key(key_row, grant)
    return JSONResponse(payload, headers=_headers())


@router.get("/s/a/asset/{name}")
def key_asset(name: str, request: Request):
    found, refusal = _keyed(request)
    if refusal is not None:
        return refusal
    grant, _ = found
    return _asset_response(grant, name) if grant["kind"] == "design" else _nothing(request)


@router.get("/s/a/font/{folder}/{file}")
def key_font(folder: str, file: str, request: Request):
    found, refusal = _keyed(request)
    if refusal is not None:
        return refusal
    grant, _ = found
    return _font_response(grant, folder, file) if grant["kind"] == "design" else _nothing(request)


@router.post("/s/a/edit")
async def edit(request: Request):
    found, refusal = _keyed(request)
    if refusal is not None:
        return refusal
    grant, key_row = found
    if grant["role"] != "editor":
        return _fail(403, "This share is view only.")
    if not share_limits.WRITES_PER_KEY.allow(key_row["id"]):
        return _fail(429, "Too many changes. Wait a minute.", **{"Retry-After": "30"})
    try:
        body = await _json(request, EditBody)
    except HTTPException as error:
        return _fail(error.status_code, error.detail)
    who = f"{grant['email']} (shared)"
    try:
        with accounts.as_account(grant["owner_account"]):
            result = await run_in_threadpool(_apply_edit, grant, body, who)
    except share_store.ShareError as error:
        return _fail(error.status, str(error))
    except LookupError:
        return _nothing(request)
    share_store.audit("edit", grant["id"], grant["email"], f"{grant['kind']} v{result['version']}")
    return JSONResponse(result, headers=_headers())


def _apply_edit(grant: dict, body: EditBody, who: str) -> dict:
    """One change to the one shared item, as a new version attributed to the editor, under the same size limits and checks
    as a local edit. Nothing else of the owner's is reachable from here."""
    if grant["kind"] == "make":
        if body.content is None or body.board is not None or body.html is not None:
            raise share_store.ShareError("Send the whole new content.")
        make_id = grant["item_id"]
        with chat_makes._lock(make_id):
            data = chat_makes.get(make_id)
            if body.base_version != data["latest"]:
                raise share_store.ShareError(f"This has a newer version (v{data['latest']}). Refresh, then edit.", 409)
            try:
                result = chat_makes.update(make_id, data["session_id"], text=body.content, by=who)
            except chat_makes.MakeError as error:
                raise share_store.ShareError(str(error)) from None
        return {"version": result["version"], "unchanged": result["unchanged"]}
    if body.board is None or body.html is None or body.content is not None:
        raise share_store.ShareError("Send a board and its new HTML.")
    slug = body.board
    if not design_store.SLUG.fullmatch(slug):
        raise share_store.ShareError("No such board.", 404)

    def make_edit(draft, files):
        if slug not in draft.get("boards", {}):
            raise share_store.ShareError("No such board.", 404)
        if int(draft.get("version", 0)) != body.base_version:
            raise share_store.ShareError(f"This has a newer version (v{draft.get('version')}). Refresh, then edit.", 409)
        try:
            text, _, _ = design_html.normalize(body.html)
        except design_html.DesignError as error:
            raise share_store.ShareError(str(error)) from None
        files[slug] = text
        return slug, f"Edited {draft['boards'][slug].get('title') or slug}"
    try:
        changed = design_store.change(grant["item_id"], make_edit, by=who, tool="shared_edit", user_edit=True)
    except (ValueError, design_html.DesignError) as error:
        if isinstance(error, share_store.ShareError):
            raise
        raise share_store.ShareError(str(error)) from None
    return {"version": changed["version"], "unchanged": changed.get("unchanged", False)}


@router.post("/s/a/leave")
async def leave(request: Request):
    found, refusal = _keyed(request)
    if refusal is not None:
        return refusal
    grant, key_row = found
    share_store.revoke_key(key_row["id"])
    share_store.audit("leave", grant["id"], grant["email"], "install left")
    return JSONResponse({"ok": True}, headers=_headers())


# -- the browser ---------------------------------------------------------------------------------------------------------

def _origin(request: Request) -> str:
    return f"{request.url.scheme}://{request.url.netloc}"


@router.get("/s/{token}")
def viewer(token: str, request: Request):
    refusal = _enter(request, token)
    if refusal is not None:
        return refusal
    grant, invite, key_row = _view_grant(token)
    if grant is None:
        return _nothing(request)
    nonce = secrets.token_urlsafe(12)
    if invite:
        with accounts.as_account(grant["owner_account"]):
            page = share_view.code_page(grant, token, nonce, sharer=_sharer(grant), sent_to=share_mail.mask(grant["email"]))
        return HTMLResponse(page, headers=_headers(**{"Content-Security-Policy": share_view.page_csp(nonce), "X-Kairos-Design-Render": "1"}))
    with accounts.as_account(grant["owner_account"]):
        page = share_view.viewer_page(grant, token, nonce, sharer=_sharer(grant))
    if key_row is not None:
        share_store.touch_key(key_row, grant, how="browser")
    else:
        share_store.touch(grant)
    return HTMLResponse(page, headers=_headers(**{"Content-Security-Policy": share_view.page_csp(nonce), "X-Kairos-Design-Render": "1"}))


@router.get("/s/{token}/version")
def version(token: str, request: Request):
    grant, refusal = _viewable(request, token)
    if refusal is not None:
        return refusal
    with accounts.as_account(grant["owner_account"]):
        number = share_view.version_of(grant["kind"], grant["item_id"])
    return JSONResponse({"version": number}, headers=_headers())


@router.get("/s/{token}/frame")
def frame(token: str, request: Request):
    grant, refusal = _viewable(request, token, "make")
    if refusal is not None:
        return refusal
    try:
        with accounts.as_account(grant["owner_account"]):
            page, policy = share_view.make_frame_page(grant["item_id"], _origin(request))
    except LookupError:
        return _nothing(request)
    return HTMLResponse(page, headers=_headers(**{"Content-Security-Policy": policy, "X-Kairos-Design-Render": "1"}))


@router.get("/s/{token}/board/{slug}")
def board(token: str, slug: str, request: Request):
    grant, refusal = _viewable(request, token, "design")
    if refusal is not None:
        return refusal
    if not design_store.SLUG.fullmatch(slug):
        return _fail(404, "No such board.")
    try:
        with accounts.as_account(grant["owner_account"]):
            page = share_view.board_page(grant["item_id"], slug, token)
    except LookupError:
        return _fail(404, "No such board.")
    return HTMLResponse(page, headers=_headers(**{"Content-Security-Policy": share_view.board_csp(_origin(request), token),
                                                  "X-Kairos-Design-Render": "1"}))


def _asset_response(grant: dict, name: str) -> Response:
    try:
        with accounts.as_account(grant["owner_account"]):
            path = design_store.asset_path(grant["item_id"], name)
    except LookupError:
        return _fail(404, "Not found")
    return FileResponse(path, media_type=design_store.ASSET_TYPES.get(path.suffix.lstrip("."), "application/octet-stream"),
                        headers=_headers(**{"Content-Security-Policy": "default-src 'none'; sandbox", "X-Kairos-Design-Render": "1"}))


def _font_response(grant: dict, folder: str, file: str) -> Response:
    try:
        with accounts.as_account(grant["owner_account"]):
            system = design_store.manifest(grant["item_id"]).get("design_system") or design_systems.BUILTIN_ID
            wanted = "kairos" if system == design_systems.BUILTIN_ID else system
            path = design_systems.font_path(folder, file) if folder in ("kairos", wanted) else None
    except LookupError:
        path = None
    if path is None or not path.is_file():
        return _fail(404, "Not found")
    return FileResponse(path, media_type="font/woff2" if file.endswith(".woff2") else "font/ttf",
                        headers=_headers(**{"Access-Control-Allow-Origin": "*", "Content-Security-Policy": "default-src 'none'; sandbox",
                                            "X-Kairos-Design-Render": "1"}))


@router.get("/s/{token}/asset/{name}")
def asset(token: str, name: str, request: Request):
    grant, refusal = _viewable(request, token, "design")
    return refusal if refusal is not None else _asset_response(grant, name)


@router.get("/s/{token}/font/{folder}/{file}")
def font(token: str, folder: str, file: str, request: Request):
    grant, refusal = _viewable(request, token, "design")
    return refusal if refusal is not None else _font_response(grant, folder, file)
