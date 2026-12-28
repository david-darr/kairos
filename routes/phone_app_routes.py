"""The Kairos iPhone app's own routes: pairing, "who am I", the paired phones, Home at a glance and native push
(specs/phone-api.md; the contract both sides build to is docs/PHONE-API.md in the kairos-ios repository).

These sit under /api/phone beside the telephone connection (routes/phone_routes.py, Twilio and Telnyx); the two
share a prefix and nothing else. Everything else the phone app does goes through the same routes the web app
uses, signed in with its token (core/middleware.py, core/phone_devices.py).

Who may call what:
- pair/start: a signed-in browser session only. Never a phone token (core/phone_devices.py DESKTOP_ONLY): a
  stolen token must not be able to pair a second phone.
- pair/claim: nobody signed in. The six-digit code is the only thing it trusts, and wrong tries are limited.
- desktop/sign-in: nobody signed in. Another computer's Kairos adding this account to its switcher: the password and
  two-step code (or a recovery code), under the same wrong-try limits as the sign-in page, and only for an account that allows it.
- session, devices, home: any signed-in account, for its own data only.
- push/register, push/activity: a paired phone only, for itself.
- push/relay: an admin in a browser session (where pushes are sent is a setting of this whole Kairos).
"""
import re
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request, Response
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool
from pydantic import BaseModel, Field

from core import host_features, mobile_activity, phone_addresses, phone_devices, phone_push, remote_tunnel
from core import settings as settings_store
from core.auth import SESSION_COOKIE_NAME, auth_enabled, auth_manager
from core.middleware import phone_device, require_admin, require_recent_auth, require_user
from services import phone_home

router = APIRouter(prefix="/api/phone", tags=["phone-app"])
_DEVICE_ID = Path(pattern="^d_[0-9a-f]{24}$")


def _from_this_app(request: Request) -> None:
    """For the routes a browser session changes things through: a request another site's page starts is refused.
    The session cookie is SameSite=Lax, which already keeps it off such a request; this is the second lock."""
    origin = request.headers.get("origin")
    if origin and origin.rstrip("/") != str(request.base_url).rstrip("/"):
        raise HTTPException(status_code=403, detail="This request must come from the Kairos app.")
    if request.headers.get("sec-fetch-site") not in (None, "same-origin", "none"):
        raise HTTPException(status_code=403, detail="This request must come from the Kairos app.")


def _account(username: str) -> dict:
    return {"username": username, "is_admin": auth_manager.is_admin(username), "color": auth_manager.account_color(username)}


_version: Optional[str] = None


def _server() -> dict:
    """This Kairos, for the phone's "connected to" line: the app's name and its version (electron/package.json,
    the one place the version is written; KAIROS_VERSION overrides it for a build that sets it), and since 2.4.0
    `features`, what it can do (core/host_features.py). The app decodes only the fields it knows, so an older app
    ignores the map, and a newer app that finds no map is talking to a host older than 2.4.0."""
    global _version
    if _version is None:
        import json
        import os
        path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "electron", "package.json")
        try:
            with open(path, encoding="utf-8") as handle:
                found = json.load(handle).get("version")
        except (OSError, ValueError):
            found = None
        _version = str(os.environ.get("KAIROS_VERSION") or found or "unknown")
    from core import host_features
    return {"name": "Kairos", "version": _version, "features": host_features.advertised()}


def _this_phone(request: Request) -> dict:
    device = phone_device(request)
    if device is None:
        raise HTTPException(status_code=403, detail="Only a paired phone can do this.")
    return device


# -- pairing ------------------------------------------------------------------------------------------------

@router.post("/pair/start")
async def pair_start(request: Request, response: Response, user: str = Depends(require_user)) -> dict:
    """Make a pairing code for the signed-in account: six digits, ten minutes, one use. A new code cancels the
    account's old one. `address` is where a phone reaches this Kairos, or null while remote access is off (kept for
    older apps); `addresses` is every way in that is up now, best first (core/phone_addresses.py), and `identity` the
    install key a client pins."""
    _from_this_app(request)
    if phone_device(request) is not None:   # the middleware already refuses this; never rely on one lock
        raise HTTPException(status_code=403, detail=phone_devices.DESKTOP_ONLY_MESSAGE)
    # A recovery code confirms this one action (F68), and the code it makes pairs an iPhone only.
    recovered = bool(auth_manager.consume_recovery_proof(user, request.cookies.get(SESSION_COOKIE_NAME) or "",
                                                         request.headers.get("X-Kairos-Reauth") or "", "pairing"))
    if not recovered:
        require_recent_auth(request, user)
    try:
        code, expires_at = phone_devices.start_pairing(user, phone_only=recovered)
    except phone_devices.PairError as error:
        raise HTTPException(status_code=error.status, detail=error.detail)
    response.headers["Cache-Control"] = "no-store"
    return {"code": code, "pairing_id": phone_devices.pairing_id(user), "expires_at": phone_home.iso(expires_at), "address": _remote_address(),
            "addresses": phone_addresses.addresses(), "identity": phone_addresses.identity()}


def _remote_address() -> Optional[str]:
    from core import remote_access
    return remote_access.current_url()


class ClaimBody(BaseModel):
    # Bounds only: a code of the wrong shape is a wrong code (and counts as a wrong try), never a 422 that
    # would tell a caller what a code looks like without spending a try.
    code: str = Field(max_length=64)
    device_name: str = Field(default="", max_length=120)
    device_model: str = Field(default="", max_length=80)
    app_version: str = Field(default="", max_length=40)
    # "mac" for the Kairos Mac app (Mac plan unit D1): only its token opens the tool channel (routes/device_routes.py).
    device_kind: str = Field(default="phone", pattern="^(phone|mac)$")
    # A Mac whose account's sources already come from another Mac gets a 409 naming that Mac; claiming again with this
    # flag moves the sources here (the old Mac's are turned off and wiped). Ignored for a phone.
    replace_source_mac: bool = False
    # The pairing's own id (pair/start answers it), for a client that has it: the code is then checked against that
    # pairing only, and a wrong try is counted against it alone (security review M6). The iPhone app of today sends none.
    pairing_id: Optional[str] = Field(default=None, max_length=64)


@router.post("/pair/claim")
async def pair_claim(body: ClaimBody, request: Request, response: Response) -> dict:
    """The phone's side of pairing. No sign-in: the code is the proof. Answers the token, once."""
    address = request.client.host if request.client else None
    try:
        # The settings page shows the code as "482 913"; spaces a person typed along with it are not part of it.
        made = phone_devices.claim("".join(body.code.split()), address, body.device_name, body.device_model, body.app_version,
                                   kind=body.device_kind, replace_source_mac=body.replace_source_mac, transaction=body.pairing_id)
    except phone_devices.PairError as error:
        headers = {"Retry-After": str(error.retry_after)} if error.retry_after else None
        raise HTTPException(status_code=error.status, detail=error.detail, headers=headers)
    response.headers["Cache-Control"] = "no-store"
    device = made["device"]
    return {"token": made["token"], "device_id": device["id"], "device_kind": device["kind"], "account": _account(device["username"]),
            "server": _server(), "addresses": phone_addresses.addresses(), "identity": phone_addresses.identity()}


# -- another computer's Kairos (remote accounts) -------------------------------------------------------------

class DesktopSignInBody(BaseModel):
    username: str = Field(max_length=200)
    password: str = Field(max_length=1024)
    totp_code: Optional[str] = Field(default=None, max_length=16)
    recovery_code: Optional[str] = Field(default=None, max_length=32)     # in place of the app's code (two_step_signin)
    device_name: str = Field(default="", max_length=120)
    device_model: str = Field(default="", max_length=80)
    app_version: str = Field(default="", max_length=40)


RECOVERY_WRONG = "That recovery code didn't work. Check it against your saved list."


def _desktop_refused(status: int, code: str, detail: str, headers: Optional[dict] = None) -> JSONResponse:
    return JSONResponse({"detail": detail, "code": code}, status_code=status, headers={"Cache-Control": "no-store", **(headers or {})})


@router.post("/desktop/sign-in")
async def desktop_sign_in(body: DesktopSignInBody, request: Request) -> Response:
    """Another computer's Kairos adds this account to its account switcher. No sign-in: the account's password (and its
    two-step code or a recovery code when it has one) is the proof, under the sign-in page's own wrong-try limits, which this shares
    (routes/auth_routes.py). Only an account that allows it (its setting "Allow sign-in from other Kairos desktops") gets
    a token, of kind "desktop": a paired phone's rights, never the tool channel or the Mac sources. Answers it once."""
    from routes import auth_routes
    if not auth_enabled():
        return _desktop_refused(400, "no_accounts", "This Kairos has no accounts to sign in to. Turn on remote access there first.")
    address_wait, name_wait = auth_routes._login_wait(request, body.username)
    if address_wait:
        return _desktop_refused(429, "locked", auth_routes.LOGIN_LOCKED, {"Retry-After": str(max(address_wait, name_wait))})
    recovery = (body.recovery_code or "").strip() if auth_routes._two_step_on() else ""
    if name_wait:
        # A held name, as the sign-in page: only the password and a current two-step code together get through, and
        # every miss looks the same.
        password_ok = await run_in_threadpool(auth_manager.verify_password, body.username, body.password)
        code = "".join((body.totp_code or "").split())
        if not (password_ok and (code or recovery) and auth_manager.totp_enabled(body.username)
                and (auth_manager.use_recovery_code(body.username, recovery, spend=False) if recovery
                     else auth_manager.verify_totp(body.username, code))):
            if code or recovery or not password_ok:
                auth_routes._login_by_address.add(auth_routes._login_caller(request, body.username)[0])
            return _desktop_refused(429, "locked", auth_routes.LOGIN_NAME_LOCKED, {"Retry-After": str(name_wait)})
    elif not await run_in_threadpool(auth_manager.verify_password, body.username, body.password):
        auth_routes._login_failed(request, body.username)
        await auth_routes.slow_wrong_password(request, body.username)
        return _desktop_refused(401, "wrong", "That username or password is not right.")
    if name_wait:
        pass   # already checked with its code above
    elif auth_manager.totp_enabled(body.username):
        code = "".join((body.totp_code or "").split())
        if not (code or recovery):   # the password was right and nothing was guessed: not a wrong try (as the sign-in page)
            return _desktop_refused(401, "totp_required", "Enter the two-step code from your authenticator app.")
        if not (auth_manager.use_recovery_code(body.username, recovery, spend=False) if recovery
                else auth_manager.verify_totp(body.username, code)):
            auth_routes._login_failed(request, body.username)
            return _desktop_refused(401, "totp_wrong", RECOVERY_WRONG if recovery else "That two-step code is not right.")
    elif auth_manager.is_admin(body.username) and remote_tunnel.is_tunnel(request.scope):
        # As the sign-in page: an admin signs in on the public address only with two-step sign-in on.
        return _desktop_refused(403, "admin_needs_two_step", auth_routes.ADMIN_NEEDS_TWO_STEP)
    # Asked only once the password is right, so the setting tells a stranger nothing.
    if not auth_manager.allows_desktop_sign_in(body.username):
        return _desktop_refused(403, "not_allowed", "This account does not allow sign-in from other Kairos desktops. "
                                "Turn on \"Allow sign-in from other Kairos desktops\" in Settings, Your account, on that computer.")
    # Spent last, so a sign-in the account does not allow costs no code; of two at once with one code, one gets in.
    if recovery and auth_manager.totp_enabled(body.username) and not auth_manager.use_recovery_code(body.username, recovery):
        auth_routes._login_failed(request, body.username)
        return _desktop_refused(401, "totp_wrong", RECOVERY_WRONG)
    try:
        made = phone_devices.sign_in_desktop(body.username, body.device_name, body.device_model, body.app_version)
    except phone_devices.PairError as error:
        return _desktop_refused(error.status, "refused", error.detail if isinstance(error.detail, str) else "Refused.")
    device = made["device"]
    return JSONResponse({"token": made["token"], "device_id": device["id"], "device_kind": device["kind"],
                         "account": _account(device["username"]), "server": _server()}, headers={"Cache-Control": "no-store"})


@router.get("/identity")
async def identity(request: Request, response: Response, nonce: str = Query(default="", max_length=200)) -> dict:
    """Who is this Kairos, whatever its address says (security review H7, 2026-12-11). No sign-in: the answer is a
    signature, with this install's own key, over the caller's nonce, plus the key and its fingerprint. A client that
    saved the fingerprint when it first signed in checks the signature before it sends any credential to the address,
    so an address that now belongs to some other Kairos gets nothing."""
    from core import remote_address
    response.headers["Cache-Control"] = "no-store"
    if not re.fullmatch(r"[A-Za-z0-9_-]{16,64}", nonce):
        raise HTTPException(status_code=400, detail="Send a nonce of 16 to 64 letters, digits, hyphens or underscores.")
    try:
        return remote_address.identity_proof(nonce)
    except remote_address.ConnectError:
        raise HTTPException(status_code=503, detail="This Kairos can't prove who it is right now.")


@router.post("/token/rotate")
async def rotate_token(request: Request, response: Response) -> dict:
    """A signed-in paired device (a phone, a Mac or another computer's Kairos) swaps its token for a new one. Only a
    device's own token does this, never a browser session. The old token keeps working until the new one is first used
    or a week passes, so a client that fails to save the new one is not logged out (core/phone_devices.py rotate)."""
    device = phone_device(request)
    if device is None or phone_devices.presented_token(request) is None:
        raise HTTPException(status_code=401, detail="Sign in with the device's own token to replace it.")
    made = phone_devices.rotate(device["id"])
    if made is None:
        raise HTTPException(status_code=401, detail="Sign in with the device's own token to replace it.")
    response.headers["Cache-Control"] = "no-store"
    return made


# -- the signed-in phone ------------------------------------------------------------------------------------

@router.get("/session")
async def session(request: Request, user: str = Depends(require_user)) -> dict:
    """Who am I, and is the token still good (a removed or unknown token is answered 401 before this runs). `addresses`
    is every way to reach this Kairos that is up now, best first, and `identity` its install key: a client reads both on
    every connect (Cloudflare plan 6.2)."""
    device = phone_device(request)
    return {"account": _account(user), "device_id": device["id"] if device else None, "server": _server(),
            "addresses": phone_addresses.addresses(), "identity": phone_addresses.identity()}


@router.get("/devices")
async def devices(request: Request, user: str = Depends(require_user)) -> dict:
    """The account's own paired phones and Macs. `current` marks the device that is asking; a Mac also lists its
    sources and each one's state (core/mac_channel.py), never what they hold; a Mac that handed them to another lists none."""
    from core import mac_channel
    asking = phone_device(request)
    says_notices = host_features.enabled("phone_push_default")
    return {"devices": [{"id": d["id"], "kind": d["kind"], "name": d["name"], "model": d["model"],
                         "created_at": phone_home.iso(d["created_at"]), "last_seen_at": phone_home.iso(d["last_seen_at"]),
                         "current": bool(asking and asking["id"] == d["id"]),
                         **({"source_mac": d["source_mac"], "sources": mac_channel.device_sources(d["account_id"], d["id"]) if d["source_mac"] else []}
                            if d["kind"] == "mac" else {}),
                         **({"notifications": mobile_activity.phone_notice_state(d["id"])} if says_notices and d["kind"] == "phone" else {})}
                        for d in phone_devices.devices_for(user)]}


@router.delete("/devices/{device_id}", status_code=204)
async def unpair(request: Request, device_id: str = _DEVICE_ID, user: str = Depends(require_user)) -> Response:
    """Unpair one of the account's own phones. Its token stops working at once, its streams and websockets
    close, and its push registration goes. Another account's phone answers 404, like one that never existed."""
    if phone_device(request) is None:
        _from_this_app(request)
        require_recent_auth(request, user)   # a browser session proves itself; a paired device has no password to give
    if not phone_devices.revoke(user, device_id):
        raise HTTPException(status_code=404, detail="That phone is not paired to this account.")
    return Response(status_code=204)


@router.get("/home")
async def home(user: str = Depends(require_user)) -> dict:
    """Usage per model plan, the next event, how many things need you and how many chats are working."""
    return await phone_home.summary(user)


# -- native push --------------------------------------------------------------------------------------------

class PushRegistration(BaseModel):
    apns_token: str = Field(pattern=r"^[0-9a-fA-F]{64,200}$")
    voip_token: Optional[str] = Field(default=None, pattern=r"^[0-9a-fA-F]{64,200}$")
    environment: str = Field(pattern=r"^(sandbox|production)$")
    locale: str = Field(default="", max_length=35, pattern=r"^[A-Za-z0-9_-]*$")
    # The phone's notice level: "generic" or "hideTitles" (Private: no chat titles in pushes). Optional; an older
    # phone sends none and an unknown value counts as generic.
    detail: Optional[str] = Field(default=None, max_length=20, pattern=r"^[A-Za-z]*$")


class ActivityRegistration(BaseModel):
    activity_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    # The phone's own names for live work (its ActivityKind), "chat_run" from the contract's example, and "start"
    # for the token that starts an activity from outside.
    kind: str = Field(pattern=r"^(chat_run|reply|task|team|render|forge|call|start)$")
    push_token: str = Field(pattern=r"^[0-9a-fA-F]{32,512}$")


@router.post("/push/register", status_code=204)
async def push_register(body: PushRegistration, request: Request, user: str = Depends(require_user)) -> Response:
    """This phone's Apple push tokens. One registration per phone; sending again replaces it. The tokens stay on
    this computer until a notification is due, then go to the push relay in settings (and nowhere without one)."""
    device = _this_phone(request)
    try:
        mobile_activity.phone_register(user, device["id"], body.model_dump())
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error))
    return Response(status_code=204)


@router.delete("/push/register", status_code=204)
async def push_unregister(request: Request, user: str = Depends(require_user)) -> Response:
    mobile_activity.phone_unregister(_this_phone(request)["id"])
    return Response(status_code=204)


@router.post("/push/activity", status_code=204)
async def push_activity(body: ActivityRegistration, request: Request, user: str = Depends(require_user)) -> Response:
    """A Live Activity's own push token, so this desktop can update it while the app is closed. `activity_id` is
    the chat turn's id (the live stream's `turnId`), and it must be one of this account's own: the desktop follows
    chat turns, whatever kind the phone calls them. The one other id is "push-to-start" (kind "start"), the token
    for starting an activity from outside; it is kept and not used yet."""
    device = _this_phone(request)
    if (body.kind == "start") != (body.activity_id == mobile_activity.PUSH_TO_START):
        raise HTTPException(status_code=422, detail="The push-to-start token is sent as activity push-to-start, kind start.")
    try:
        mobile_activity.phone_set_activity(user, device["id"], body.activity_id, body.kind, body.push_token)
    except LookupError:
        raise HTTPException(status_code=404, detail="That chat run is not one of yours.")
    return Response(status_code=204)


class RelayBody(BaseModel):
    url: str = Field(default="", max_length=phone_push.MAX_URL)
    # Left out by an older page: then an address is the admin's own and an empty one is off.
    mode: Optional[Literal["default", "own", "off"]] = None


def _relay_view() -> dict:
    mode, url = phone_push.relay_choice()
    if not host_features.enabled("phone_push_default"):
        return {"url": url or ""}
    return {"url": url if mode == "own" else "", "mode": mode, "default_available": phone_push.default_relay() is not None}


@router.get("/push/relay")
async def push_relay(user: str = Depends(require_admin)) -> dict:
    return _relay_view()


@router.put("/push/relay")
async def set_push_relay(body: RelayBody, request: Request, user: str = Depends(require_admin)) -> dict:
    """Where phone pushes are sent: the relay Kairos runs, the admin's own, or off (then no push is sent). Off is kept
    as a choice, so a default that arrives later never turns notifications back on."""
    _from_this_app(request)
    mode = body.mode or ("own" if body.url.strip() else "off")
    if mode == "default":
        if phone_push.default_relay() is None:
            raise HTTPException(status_code=400, detail="This Kairos has no relay of its own to use. Give a relay address.")
        saved = None
    elif mode == "off":
        saved = phone_push.RELAY_OFF
    else:
        try:
            saved = phone_push.check_relay_url(body.url)
        except ValueError as error:
            raise HTTPException(status_code=400, detail=str(error))
        if not saved:
            raise HTTPException(status_code=400, detail="Give the relay's address, for example https://relay.example.com")
    settings_store.update_settings(**{phone_push.RELAY_SETTING: saved})
    return _relay_view()
