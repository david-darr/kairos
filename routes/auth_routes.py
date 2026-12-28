"""Auth HTTP surface: status, first-run setup, login/logout, TOTP enrollment.

Only relevant when AUTH_ENABLED=true — see core/auth.py for the single-user
default that skips all of this.
"""
import asyncio
import logging
import math
import re
import time
from typing import Literal, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Response, Request
from fastapi.responses import JSONResponse, RedirectResponse
from starlette.concurrency import run_in_threadpool
from pydantic import BaseModel, Field

from core import accounts
from core import auth as auth_module
from core import remote_tunnel
from core import try_limits
from core.atomic_io import why_not_saved
from core.auth import auth_manager, auth_enabled, SESSION_COOKIE_NAME, SESSION_TTL_SECONDS, SINGLE_USER, UI_COOKIE_NAME
from core.auth import ACCOUNT_COLORS, ACCOUNTS_COOKIE_NAME, DEVICE_COOKIE_NAME, MAX_DEVICE_ACCOUNTS, REMEMBER_SHOWN_AFTER_EXPIRY_SECONDS
from core.middleware import get_current_user, require_admin, require_recent_auth, require_user
from core.constants import INSTANCE
from services.email_service import email_service

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/auth", tags=["auth"])


# -- the device's remembered sign-ins (the account switcher, 2026-11-11) -------------------------------------
# core/auth.py explains the model: the kairos_device cookie is the device's secret (a bearer secret like the session
# cookie), rotated on every change; the server keeps one remembered row per account signed in on the device;
# jarvis_session holds the open account's session. Switching opens a fresh session for the chosen account and
# closes every session the device held, so the device only ever holds one.

def _device_secret(request: Request) -> str | None:
    value = request.cookies.get(DEVICE_COOKIE_NAME) or ""
    return value if auth_module._TOKEN_SHAPE.match(value) else None


def _store_device(response: Response, device: str | None) -> None:
    if device:
        response.set_cookie(DEVICE_COOKIE_NAME, device, httponly=True, samesite="lax",
                            max_age=SESSION_TTL_SECONDS + REMEMBER_SHOWN_AFTER_EXPIRY_SECONDS)
    else:
        response.delete_cookie(DEVICE_COOKIE_NAME)
    response.delete_cookie(ACCOUNTS_COOKIE_NAME)  # the first build's cookie, never needed again


def _store_session(response: Response, token: str) -> None:
    expires_at = auth_manager._sessions.get(token, {}).get("expires_at", time.time() + SESSION_TTL_SECONDS)
    response.set_cookie(SESSION_COOKIE_NAME, token, httponly=True, samesite="lax", max_age=max(1, int(expires_at - time.time())))


def _device(request: Request) -> tuple[str | None, str | None, bool]:
    """This device's secret (after bringing older sign-ins onto it), the open session if valid, and whether the
    secret changed (so the caller must store it)."""
    from core import mobile_activity
    device = _device_secret(request)
    session = request.cookies.get(SESSION_COOKIE_NAME)
    open_user = auth_manager.validate_session(session) if session else None
    legacy = [t for t in (request.cookies.get(ACCOUNTS_COOKIE_NAME) or "").split(".") if auth_module._TOKEN_SHAPE.match(t)][:20]
    before = auth_manager.remember_of(session) if open_user else None
    adopted = auth_manager.device_adopt(device, session if open_user else None, legacy)
    if open_user and not before:
        remember = auth_manager.remember_of(session)
        if remember:  # its push enrollment follows it (core/auth.py notification_session_valid)
            mobile_activity.rebind(mobile_activity.binding(session), mobile_activity.binding(remember))
    return adopted, (session if open_user else None), adopted != device


def _open_remember(session: str | None) -> str | None:
    return auth_manager.remember_of(session) if session else None


def _from_the_app(request: Request) -> None:
    """Cross-site request forgery guard for the switcher's routes: the app's own pages send X-Kairos-Switch (a
    custom header another site's page cannot add without a CORS grant this app never gives), and a browser's
    Origin and Sec-Fetch-Site, when sent, must say this same site."""
    if request.headers.get("x-kairos-switch") != "1":
        raise HTTPException(status_code=403, detail="This request must come from the Kairos app.")
    origin = request.headers.get("origin")
    if origin and origin.rstrip("/") != str(request.base_url).rstrip("/"):
        raise HTTPException(status_code=403, detail="This request must come from the Kairos app.")
    site = request.headers.get("sec-fetch-site")
    if site and site not in ("same-origin", "none"):
        raise HTTPException(status_code=403, detail="This request must come from the Kairos app.")


def _sign_in_here(request: Request, response: Response, username: str) -> str:
    """A password sign-in on this device: the account joins the device's switcher and becomes the open one. Answers the
    new session."""
    device, session, _ = _device(request)
    others = [r for r in auth_manager.device_accounts(device) if r["username"] != username]
    if len(others) >= MAX_DEVICE_ACCOUNTS:
        raise HTTPException(status_code=400, detail=f"This device already has {MAX_DEVICE_ACCOUNTS} accounts signed in. "
                                                    "Sign out of one first.")
    device, token = auth_manager.device_sign_in(device, username, session)
    _store_session(response, token)
    _store_device(response, device)
    return token


def _switch_refused(status: int, code: str, detail: str, **extra) -> JSONResponse:
    return JSONResponse({"detail": detail, "code": code, **extra}, status_code=status)


class SwitchRequest(BaseModel):
    username: str
    pin: str | None = None


@router.get("/device-accounts")
async def device_accounts(request: Request, response: Response) -> dict:
    """The accounts signed in on this device, for the switcher: names, colours, which is open, which need the
    password again, which ask a PIN. Only this device's own; never a list of the install's accounts."""
    if not auth_enabled():
        return {"enabled": False, "accounts": [], "max": MAX_DEVICE_ACCOUNTS, "colors": list(ACCOUNT_COLORS)}
    device, session, changed = _device(request)
    if changed or request.cookies.get(ACCOUNTS_COOKIE_NAME) is not None:
        _store_device(response, device)
    remember = _open_remember(session)
    return {"enabled": True, "max": MAX_DEVICE_ACCOUNTS, "colors": list(ACCOUNT_COLORS), "accounts": [
        {"username": r["username"], "color": auth_manager.account_color(r["username"]), "active": r["id"] == remember,
         "expired": r["expired"], "pin": auth_manager.has_switch_pin(r["username"])} for r in auth_manager.device_accounts(device)]}


def _revoke_reference_frames(username) -> None:
    """Studio's temporary reference frames of an account that signed out or was switched away from (core/style_compare.py)."""
    try:
        from core import style_compare
        style_compare.revoke_user(username)
    except Exception:
        pass


@router.post("/switch")
async def switch_account(body: SwitchRequest, request: Request) -> Response:
    """Makes another account signed in on this device the open one, with no password: only an account this
    device remembers, after its PIN if it has one. An expired remembered sign-in asks for the password again."""
    if not auth_enabled():
        raise HTTPException(status_code=400, detail="Accounts are off: there is only this computer's user.")
    _from_the_app(request)
    device, session, changed = _device(request)
    current = next((r for r in auth_manager.device_accounts(device) if r["id"] == _open_remember(session)), None)
    if current and current["username"] == body.username:
        answer = JSONResponse({"username": body.username, "color": auth_manager.account_color(body.username)})
        if changed:
            _store_device(answer, device)
        return answer
    if (remote_tunnel.is_tunnel(request.scope) and auth_manager.is_admin(body.username)
            and not auth_manager.totp_enabled(body.username)
            and any(r["username"] == body.username for r in auth_manager.device_accounts(device))):
        # As at sign-in (login, below). Asked only of an account this device holds, so it tells nobody else which
        # names are admins.
        raise HTTPException(status_code=403, detail=ADMIN_NEEDS_TWO_STEP)
    result = auth_manager.device_switch(device, body.username, body.pin, session)
    if result["ok"]:
        if current:
            _revoke_reference_frames(current["username"])     # the account switched away from keeps no temporary frames
        answer = JSONResponse({"username": body.username, "color": auth_manager.account_color(body.username)})
        _store_session(answer, result["session"])
        _store_device(answer, result["device"])
        return answer
    reason = result["reason"]
    if reason == "absent":
        refused = JSONResponse({"detail": "That account is not signed in on this device."}, status_code=404)
    elif reason == "expired":
        refused = _switch_refused(401, "password_required", "That sign-in has expired. Enter the password to sign in again.")
    elif reason == "forget":
        refused = _switch_refused(401, "password_required", "Too many wrong PINs. Enter the password to sign in again.")
    elif reason == "locked":
        refused = _switch_refused(429, "pin_locked", f"Too many wrong PINs. Try again in {result['retry_after']} seconds.",
                                  retry_after=result["retry_after"])
    elif reason == "wrong":
        refused = _switch_refused(403, "pin_wrong", "That PIN is not right.", tries_left=result["tries_left"])
    else:
        refused = _switch_refused(403, "pin_required", "Enter this account's PIN.")
    if changed:
        _store_device(refused, device)
    return refused


class SignOutAccountRequest(BaseModel):
    username: str


@router.post("/sign-out-account")
async def sign_out_account(body: SignOutAccountRequest, request: Request, response: Response) -> dict:
    """Signs one account out of this device only; the others stay signed in."""
    from core import mobile_activity
    _from_the_app(request)
    device, session, _ = _device(request)
    rows = auth_manager.device_accounts(device)
    target = next((r for r in rows if r["username"] == body.username), None)
    if target is None:
        raise HTTPException(status_code=404, detail="That account is not signed in on this device.")
    was_open = target["id"] == _open_remember(session)
    mobile_activity.revoke(session_binding=mobile_activity.binding(target["id"]))
    _revoke_reference_frames(body.username)
    _store_device(response, auth_manager.device_sign_out(device, body.username))
    if was_open:
        response.delete_cookie(SESSION_COOKIE_NAME)
    return {"ok": True, "was_open": was_open, "remaining": [r["username"] for r in rows if r["id"] != target["id"]]}


@router.post("/logout-all")
async def logout_all(request: Request, response: Response) -> dict:
    """Signs every account out of this device."""
    from core import mobile_activity
    _from_the_app(request)
    device, session, _ = _device(request)
    for row in auth_manager.device_accounts(device):
        mobile_activity.revoke(session_binding=mobile_activity.binding(row["id"]))
        _revoke_reference_frames(row["username"])
    auth_manager.device_sign_out(device)
    if session:
        mobile_activity.revoke(session_binding=mobile_activity.binding(session))
        auth_manager.delete_session(session)
    response.delete_cookie(SESSION_COOKIE_NAME)
    _store_device(response, None)
    return {"ok": True}


class AccountColorRequest(BaseModel):
    color: str


@router.put("/account/color")
async def set_account_color(body: AccountColorRequest, request: Request, user: str = Depends(require_user)) -> dict:
    """My account: this account's colour (its avatar ring, the switcher, the app's top edge)."""
    _from_the_app(request)
    try:
        auth_manager.set_account_color(user, body.color)
    except KeyError:
        raise HTTPException(status_code=400, detail="Accounts are off: there is no account colour to set.")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"ok": True, "color": body.color}


class SwitchPinRequest(BaseModel):
    password: str
    pin: str | None = None


@router.put("/account/switch-pin")
async def set_switch_pin(body: SwitchPinRequest, request: Request, user: str = Depends(require_user)) -> dict:
    """My account: set (4 to 8 digits) or clear (no pin) the PIN asked when switching into this account on a
    device. The password is asked for either way, so an open, unattended app cannot change it."""
    _from_the_app(request)
    if not await run_in_threadpool(auth_manager.verify_password, user, body.password):
        raise HTTPException(status_code=401, detail="That password is not right.")
    try:
        auth_manager.set_switch_pin(user, body.pin or None)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"ok": True, "switch_pin": auth_manager.has_switch_pin(user)}


class DesktopSignInSetting(BaseModel):
    enabled: bool
    password: str | None = None


@router.put("/account/desktop-sign-in")
async def set_desktop_sign_in(body: DesktopSignInSetting, request: Request, user: str = Depends(require_user)) -> dict:
    """My account: may another computer's Kairos add this account to its account switcher, with the password (and
    two-step code)? Off by default. Turning it on asks the password, so an open, unattended app cannot; turning it off
    signs every such computer out at once."""
    from core import phone_devices
    _from_the_app(request)
    if body.enabled and not await run_in_threadpool(auth_manager.verify_password, user, body.password or ""):
        raise HTTPException(status_code=401, detail="That password is not right.")
    try:
        auth_manager.set_desktop_sign_in(user, body.enabled)
    except KeyError:
        raise HTTPException(status_code=400, detail="Accounts are off: there is no account to change.")
    ended = 0 if body.enabled else phone_devices.revoke_kind(user, "desktop")
    return {"ok": True, "desktop_sign_in": auth_manager.allows_desktop_sign_in(user), "signed_out": ended}


class SetupRequest(BaseModel):
    username: str
    password: str


class LoginRequest(BaseModel):
    username: str
    password: str
    totp_code: str | None = None
    recovery_code: str | None = Field(default=None, max_length=32)   # two_step_signin: instead of the app's code
    remember_browser: bool = False                                    # two_step_signin: 30 days on this browser


TRUSTED_COOKIE = "kairos_two_step"


def _two_step_on() -> bool:
    from core import host_features
    return host_features.enabled("two_step_signin")


def _tries_left(request: Request, username: str) -> int:
    address, name, local = _login_caller(request, username)
    if local:     # held by its address only (_login_caller)
        return max(0, LOGIN_TRIES_PER_ADDRESS - _login_by_address.count(address))
    return max(0, min(LOGIN_TRIES_PER_ADDRESS - _login_by_address.count(address),
                      LOGIN_TRIES_PER_USERNAME - _login_by_username.count(name)))


def _second_step(request: Request, body: "LoginRequest") -> tuple[bool, dict]:
    """two_step_signin: is the second step met for this sign-in, and what to tell the page. The app's code, a
    recovery code, or a browser trusted for 30 days. The Kairos computer itself is asked like any other.
    A code that is sent is always checked and must be right, in a trusted browser too: its 30 days are renewed only by
    a real one (login)."""
    if body.recovery_code:
        if auth_manager.use_recovery_code(body.username, body.recovery_code):
            return True, {"recovery_used": True, "recovery_left": auth_manager.recovery_codes_left(body.username)}
        return False, {}
    if body.totp_code:
        return auth_manager.verify_totp(body.username, body.totp_code), {}
    return auth_manager.browser_trusted(body.username, request.cookies.get(TRUSTED_COOKIE)), {}


def _signed_in_with(extra: dict, username: str, session: str) -> dict:
    """What the page is told of the code just used. After the very last recovery code (F108, David, 2026-12-23): this
    session may begin a new app's set-up with the password alone for five minutes. The page is told the seconds left, to
    offer it; what counts is what the server keeps."""
    if extra.get("recovery_used") and not extra.get("recovery_left") and auth_manager.allow_last_code_reset(username, session):
        return {**extra, "last_code_reset": _last_code_seconds(username, session)}
    return extra


def _last_code_seconds(username: str, session: str | None) -> int:
    return math.ceil(auth_manager.last_code_reset_left(username, session)) if _two_step_on() else 0


LAST_CODE_OVER = "The five minutes after your sign-in are over. Use a code from your authenticator app."
SET_UP_OVER = "This set-up is over: it lasts five minutes from your password. Use a code from your authenticator app."


def _code_refused(request: Request, body: "LoginRequest") -> HTTPException:
    tried = bool(body.totp_code or body.recovery_code)
    if tried:
        _login_failed(request, body.username)
    left = _tries_left(request, body.username)
    headers = {"X-Kairos-Two-Step": "code"}
    if tried:
        headers["X-Kairos-Tries-Left"] = str(left)
    return HTTPException(status_code=401, detail="invalid or missing 2FA code", headers=headers)


@router.get("/status")
async def status(request: Request) -> dict:
    user = get_current_user(request)
    return {
        "auth_enabled": auth_enabled(),
        "setup_required": auth_enabled() and not auth_manager.has_any_users(),
        "username": user,
        "is_admin": auth_manager.is_admin(user) if user else False,
        # Whether this account may use this computer's shell and files (admins always can); the UI hides the
        # pieces that need it (Forge, folder pickers) from accounts without it.
        "machine_access": auth_manager.has_machine_access(user) if user else False,
        # True for every account but the first admin's: each signs in to its own Claude and Codex (the first
        # admin keeps this computer's sign-in), so the model guide says "your own" sign-in.
        "own_sign_in": bool(user) and auth_enabled() and auth_manager.account_id(user) != auth_manager.first_admin_account(),
        # Account > Two-factor shows whether it is on and offers only the matching action.
        "totp_enabled": bool(user) and auth_manager.totp_enabled(user),
        # The dialog that asks for the password again offers a recovery code while there is one to use.
        "recovery_codes_left": auth_manager.recovery_codes_left(user) if user and _two_step_on() and auth_manager.totp_enabled(user) else 0,
        "min_password_length": auth_module.MIN_PASSWORD_LENGTH,
        # The account switcher: this account's colour and whether switching into it asks a PIN.
        "color": auth_manager.account_color(user) if user and auth_enabled() else None,
        "switch_pin": bool(user) and auth_enabled() and auth_manager.has_switch_pin(user),
        # Whether another computer's Kairos may add this account to its switcher (Settings > Your account).
        "desktop_sign_in": bool(user) and auth_enabled() and auth_manager.allows_desktop_sign_in(user),
        # Whether a real "Switch User" is even meaningful right now (David's
        # ask 2026-08-31) — a plain boolean, not the user list itself:
        # GET /users is admin-only (enumerating accounts is a real privacy
        # leak on a shared machine), but "does more than one account exist"
        # is safe to expose to anyone so the sidebar can gate the option.
        "other_users_exist": auth_enabled() and len(auth_manager.list_users()) > 1,
        # Accounts off, and this request is not the app's own window (see
        # core/auth.py's UI_SECRET): the page says to open Kairos from the app.
        "local_access_locked": not auth_enabled() and user is None,
        # "" for the real app; a development copy's name otherwise (the DEV badge).
        "instance": INSTANCE,
    }


@router.post("/ui-code")
async def ui_code(request: Request) -> dict:
    """A one-time code that hands the app window's access to the person's
    own browser (the tray's "Open in browser"). Only a request that already
    holds that access can mint one."""
    if auth_enabled() or not auth_module.UI_SECRET:
        raise HTTPException(status_code=404, detail="not needed: sign in, or the app is already open to local requests")
    if get_current_user(request) is not SINGLE_USER:
        raise HTTPException(status_code=401, detail="authentication required")
    return {"code": auth_module.mint_ui_code()}


@router.get("/ui-handoff")
async def ui_handoff(code: str = "") -> Response:
    """Redeem a code from /ui-code: sets the app's access cookie in this
    browser and opens the app. Single use, 60 seconds."""
    if auth_enabled() or not auth_module.UI_SECRET or not auth_module.redeem_ui_code(code):
        raise HTTPException(status_code=403, detail="this link has expired; use Open in browser from the Kairos tray again")
    response = RedirectResponse("/", status_code=303)
    # A session cookie (never written to disk by the browser), not readable
    # by page scripts, and never sent on a request another site starts.
    response.set_cookie(UI_COOKIE_NAME, auth_module.UI_SECRET, httponly=True, samesite="strict", path="/")
    return response


@router.post("/setup")
async def setup(body: SetupRequest, request: Request, response: Response) -> dict:
    if not auth_enabled():
        raise HTTPException(status_code=400, detail="AUTH_ENABLED is false — no setup needed")
    if auth_manager.has_any_users():
        raise HTTPException(status_code=400, detail="setup already completed")
    try:
        await run_in_threadpool(auth_manager.create_user, body.username, body.password, is_admin=True, first=True)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except OSError as e:
        raise HTTPException(status_code=503, detail=f"The account was not made. {why_not_saved(e)}")
    _sign_in_here(request, response, body.username)
    return {"username": body.username, "is_admin": True}


# Wrong sign-in tries are limited (2026-11-12: a paired phone makes this desktop reachable from outside, and the
# sign-in had no limit at all). Two counts, each over LOGIN_WINDOW_SECONDS, of failures only:
# - per caller address (an IPv6 caller by its /64): LOGIN_TRIES_PER_ADDRESS wrong tries, whatever names it tried;
# - per user name, from every address together: LOGIN_TRIES_PER_USERNAME wrong tries, so many addresses cannot
#   share out one account's guesses. This count never locks out this computer itself (loopback): someone on the
#   network must not be able to keep the owner out of their own desktop. Loopback keeps the per-address count.
# A locked caller is answered 429 before the password is looked at, so a locked try can never be the right guess,
# and it adds nothing to either count. A wrong two-step code counts like a wrong password; a missing one does
# not. A right sign-in clears nothing (core/try_limits.py says why).
# A browser that already holds a remembered sign-in for the name (the kairos_device cookie, a bearer secret only a
# past password sign-in on that browser got) is not held to the per-name count either, and its tries add nothing
# to it (Cloudflare plan 2.2 item 2, 2026-12-09): on the public address nothing is loopback, so without this a
# stranger who knows "david" could keep David out of every browser, forever. Its per-address count still holds.
# Any other browser, while the name is held, is slowed rather than shut out when the account has two-step sign-in:
# the password and a current code sent together still get in (LOGIN_NAME_LOCKED asks for both). Anything less is
# answered the same 429, whichever part was wrong, so a held name confirms nothing; a wrong pair adds to the
# caller's address count. An account without two-step stays held for the window (plan 2.2 item 2).
LOGIN_WINDOW_SECONDS = 10 * 60
LOGIN_TRIES_PER_ADDRESS = 5
LOGIN_TRIES_PER_USERNAME = 10
_login_by_address = try_limits.TryLimit(LOGIN_TRIES_PER_ADDRESS, LOGIN_WINDOW_SECONDS)
_login_by_username = try_limits.TryLimit(LOGIN_TRIES_PER_USERNAME, LOGIN_WINDOW_SECONDS)
LOGIN_LOCKED = "Too many wrong sign-in tries. Wait a few minutes and try again."
LOGIN_NAME_LOCKED = ("Too many wrong sign-in tries for this account. If it uses 2FA, enter the password and the 2FA "
                     "code together to sign in now; otherwise wait a few minutes and try again.")
ADMIN_NEEDS_TWO_STEP = ("Admin accounts need two-step sign-in to sign in on the public address. "
                        "Turn it on in Settings > Account on the desktop first.")


def _login_caller(request: Request, username: str) -> tuple[str, str, bool]:
    host = request.client.host if request.client else None
    # The name as the account store would match it, bounded: a long name is one key, not a way to fill memory.
    return try_limits.address_key(host), "user:" + username[:200], try_limits.is_loopback(host)


def _remembered_here(request: Request, username: str) -> bool:
    """Does this browser hold a remembered sign-in for this name (live or expired)?"""
    device = _device_secret(request)
    return bool(device) and any(r["username"] == username for r in auth_manager.device_accounts(device))


def _login_wait(request: Request, username: str) -> tuple[int, int]:
    """Seconds this caller's address is held, and seconds the name is held for this caller (0 when it is exempt)."""
    address, name, local = _login_caller(request, username)
    exempt = local or _remembered_here(request, username)
    return _login_by_address.wait(address), (0 if exempt else _login_by_username.wait(name))


def _login_failed(request: Request, username: str) -> None:
    address, name, _ = _login_caller(request, username)
    _login_by_address.add(address)
    if not _remembered_here(request, username):
        _login_by_username.add(name)


# A password-only account under repeated wrong tries answers each further wrong password a little later, and later again
# the more there have been (security review M6). It slows a guesser, and costs the person who knows the password nothing:
# only a wrong password is ever delayed, and the delay is spent without holding up anyone else's request.
DELAY_AFTER_TRIES = 2
DELAY_STEP_SECONDS = 0.5
DELAY_MAX_SECONDS = 4.0


def progressive_delay(tries: int) -> float:
    """Seconds a wrong password is held before it is answered, given how many wrong tries the account has had."""
    return min(DELAY_MAX_SECONDS, max(0, tries - DELAY_AFTER_TRIES) * DELAY_STEP_SECONDS)


async def slow_wrong_password(request: Request, username: str) -> None:
    """Called after a wrong password on an account without two-step sign-in."""
    if auth_manager.totp_enabled(username):
        return
    held = progressive_delay(_login_by_username.count(_login_caller(request, username)[1]))
    if held:
        await asyncio.sleep(held)


class ReauthRequest(BaseModel):
    password: str = Field(max_length=1024)
    totp_code: str | None = Field(default=None, max_length=16)
    # Two-step's recovery code in place of the app's code, for two things only (David, 2026-12-23): pairing the iPhone
    # app and setting up a new authenticator. With no purpose a recovery code is not looked at, and the proof it makes
    # opens nothing but its purpose (core/auth.py consume_recovery_proof).
    recovery_code: str | None = Field(default=None, max_length=32)
    purpose: Literal["pairing", "reset"] | None = None


_reauth_by_address = try_limits.TryLimit(LOGIN_TRIES_PER_ADDRESS, LOGIN_WINDOW_SECONDS)
_reauth_by_username = try_limits.TryLimit(LOGIN_TRIES_PER_USERNAME, LOGIN_WINDOW_SECONDS)
_verification_sends = try_limits.TryLimit(3, 3600)


_device_password_lock = asyncio.Lock()


async def require_password_from_device(request: Request, user: str, password: str, totp_code: str | None) -> None:
    """The account's own password (and two-step code, when it has one) from a paired device, which has no browser session
    for /reauth to tie a proof to. The same wrong-try counts as /reauth, one check at a time, so guesses sent together
    are counted one by one. Raises 429 when locked and 403 when wrong; nothing is kept when right."""
    async with _device_password_lock:
        address, name, local = _login_caller(request, user)
        wait = max(_reauth_by_address.wait(address), 0 if local else _reauth_by_username.wait(name))
        if wait:
            raise HTTPException(status_code=429, detail=LOGIN_LOCKED, headers={"Retry-After": str(wait)})

        def right() -> bool:
            if not auth_manager.verify_password(user, password):
                return False
            return not auth_manager.totp_enabled(user) or bool(totp_code and auth_manager.verify_totp(user, totp_code))

        if await run_in_threadpool(right):
            return
        _reauth_by_address.add(address)
        if not local:
            _reauth_by_username.add(name)
    raise HTTPException(status_code=403, detail="Check your password and authenticator code. A code you've already used needs to refresh."
                        if auth_manager.totp_enabled(user) else "Check your password.")


@router.post("/reauth")
async def reauthenticate(body: ReauthRequest, request: Request, response: Response,
                         user: str = Depends(require_user)) -> dict:
    if user is SINGLE_USER:
        raise HTTPException(status_code=403, detail="Turn on sign-in to use this action.")
    address, name, local = _login_caller(request, user)
    wait = max(_reauth_by_address.wait(address), 0 if local else _reauth_by_username.wait(name))
    if wait:
        raise HTTPException(status_code=429, detail=LOGIN_LOCKED, headers={"Retry-After": str(wait)})
    used_recovery = bool(body.purpose) and _two_step_on() and bool((body.recovery_code or "").strip())
    session = request.cookies.get(SESSION_COOKIE_NAME) or ""
    # A new app asked for with the password alone: only for the session that just signed in with the last recovery code (F108).
    password_only = (body.purpose == "reset" and _two_step_on() and auth_manager.totp_enabled(user)
                     and not used_recovery and not (body.totp_code or "").strip())
    minutes_left = password_only and _last_code_seconds(user, session) > 0
    proof = await run_in_threadpool(auth_manager.reauthenticate, user, session,
                                    body.password, body.totp_code, body.recovery_code if used_recovery else None, body.purpose or "pairing",
                                    password_only)
    if not proof:
        _reauth_by_address.add(address)
        if not local:
            _reauth_by_username.add(name)
        raise HTTPException(status_code=403, detail="Check your password." if not auth_manager.totp_enabled(user) or minutes_left
                            else LAST_CODE_OVER if password_only
                            else "Check your password and recovery code. Each recovery code works once." if used_recovery
                            else "Check your password and authenticator code. A code you've already used needs to refresh.")
    response.headers["Cache-Control"] = "no-store"
    if used_recovery and body.purpose == "pairing" and auth_manager.totp_enabled(user):   # a reset has not spent it yet
        return {"proof": proof, "recovery_used": True, "recovery_left": auth_manager.recovery_codes_left(user)}
    return {"proof": proof}


@router.post("/login")
async def login(body: LoginRequest, request: Request, response: Response) -> dict:
    if not auth_enabled():
        raise HTTPException(status_code=400, detail="AUTH_ENABLED is false — no login needed")
    address_wait, name_wait = _login_wait(request, body.username)
    if address_wait:
        raise HTTPException(status_code=429, detail=LOGIN_LOCKED, headers={"Retry-After": str(max(address_wait, name_wait))})
    if name_wait:
        # Held name: only the password and a current two-step code together get in, and every miss looks the same.
        password_ok = await run_in_threadpool(auth_manager.verify_password, body.username, body.password)
        # The second step only once the password is right: a mistyped password never spends a recovery code.
        said: dict = {}
        if password_ok and _two_step_on() and auth_manager.totp_enabled(body.username) and (body.totp_code or body.recovery_code):
            second, said = _second_step(request, body)
        else:
            second = password_ok and bool(body.totp_code) and auth_manager.verify_totp(body.username, body.totp_code)
        if not (password_ok and auth_manager.totp_enabled(body.username) and second):
            if body.totp_code or body.recovery_code or not password_ok:
                _login_by_address.add(_login_caller(request, body.username)[0])
            raise HTTPException(status_code=429, detail=LOGIN_NAME_LOCKED, headers={"Retry-After": str(name_wait)})
        session = _sign_in_here(request, response, body.username)
        return {"username": body.username, "is_admin": auth_manager.is_admin(body.username), **_signed_in_with(said, body.username, session)}
    if not await run_in_threadpool(auth_manager.verify_password, body.username, body.password):
        _login_failed(request, body.username)
        await slow_wrong_password(request, body.username)
        raise HTTPException(status_code=401, detail="invalid username or password")
    extra: dict = {}
    if auth_manager.totp_enabled(body.username) and _two_step_on():
        met, extra = _second_step(request, body)
        if not met:
            raise _code_refused(request, body)
        if body.remember_browser and (body.totp_code or body.recovery_code):
            response.set_cookie(TRUSTED_COOKIE, auth_manager.trust_browser(body.username), httponly=True,
                                samesite="strict", secure=request.url.scheme == "https",
                                max_age=auth_module.TRUSTED_BROWSER_SECONDS, path="/api/auth")
    elif auth_manager.totp_enabled(body.username):
        if not body.totp_code or not auth_manager.verify_totp(body.username, body.totp_code):
            # The sign-in page sends the password alone first and shows the code field on this answer, so a
            # missing code is not a wrong try (the password was right; no code was guessed). A wrong code is.
            if body.totp_code:
                _login_failed(request, body.username)
            raise HTTPException(status_code=401, detail="invalid or missing 2FA code")
    elif auth_manager.is_admin(body.username) and remote_tunnel.is_tunnel(request.scope):
        # An admin signs in on the public address only with two-step sign-in on (Cloudflare plan 2.3, decision 6):
        # the address is not turned on without it, and turning it off later must not open a password-only way in.
        raise HTTPException(status_code=403, detail=ADMIN_NEEDS_TWO_STEP)
    # Joins this device's switcher (signing in with another account open is "Add another account").
    session = _sign_in_here(request, response, body.username)
    return {"username": body.username, "is_admin": auth_manager.is_admin(body.username), **_signed_in_with(extra, body.username, session)}


class ForgotPasswordRequest(BaseModel):
    username: str = Field(max_length=200)
    email: str = Field(max_length=254)


# Same wording every time, on every branch below (unknown username, email
# that doesn't match the account's verified address, real send failure, or a
# genuine success) - a forgot-password endpoint that returns different
# responses for "no such user" vs "wrong email" is a free username/email
# enumeration oracle. Logged-out by design, so it can't be require_user-gated.
_FORGOT_PASSWORD_GENERIC_RESPONSE = {
    "ok": True,
    "message": "If that username and email are both recognized, a reset code has been sent.",
}


@router.post("/forgot-password")
async def forgot_password(body: ForgotPasswordRequest, background: BackgroundTasks) -> dict:
    if auth_enabled():
        # Deliver after the generic reply, so SMTP failures and timing don't reveal a match.
        background.add_task(_send_password_reset, body.username, _recovery_email(body.email))
    return _FORGOT_PASSWORD_GENERIC_RESPONSE


def _send_password_reset(username: str, email: str) -> None:
    reset = auth_manager.create_password_reset(username, email)
    if reset:
        _send_recovery_code(auth_manager.account_id(username), *reset, verification=False)


def _recovery_sender() -> Optional[dict]:
    return next((sender for sender in email_service.list_accounts()
                 if sender.get("smtp_security") in {"ssl", "starttls"}), None)


def _send_recovery_code(account: Optional[str], address: str, code: str, *, verification: bool) -> None:
    if not account:
        return
    try:
        # Some mail providers keep outgoing copies. Avoid exposing one Kairos account's
        # recovery codes in another account's connected mailbox.
        with accounts.as_account(account):
            sender = _recovery_sender()
            if sender is None:
                logger.warning("Account recovery mail needs a TLS-enabled outgoing Email account.")
                return
            purpose = "recovery address verification" if verification else "password reset"
            minutes = 5 if verification else 15
            email_service.send_message(
                sender["id"], to=address, subject=f"Kairos {purpose} code",
                body=f"Your Kairos {purpose} code is: {code}\n\n"
                     f"This code is good for up to {minutes} minutes and can only be used once. "
                     "If you didn't request this, you can safely ignore this email.",
                require_tls=True,
            )
    except Exception:
        logger.warning("Kairos could not deliver an account recovery email.")


class ResetPasswordRequest(BaseModel):
    username: str = Field(max_length=200)
    code: str = Field(max_length=64)
    new_password: str = Field(max_length=1024)


NOT_CHANGED = "The password was not changed: one of Kairos's files could not be written. Try again in a moment."


@router.post("/reset-password")
async def reset_password(body: ResetPasswordRequest) -> dict:
    if not auth_enabled():
        raise HTTPException(status_code=400, detail="AUTH_ENABLED is false — no accounts to reset")
    try:
        ok = await run_in_threadpool(auth_manager.redeem_password_reset, body.username, body.code, body.new_password)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except OSError as e:        # the code is used up by then
        raise HTTPException(status_code=503, detail=f"{NOT_CHANGED} You need a new code for it.") from e
    if not ok:
        raise HTTPException(status_code=400, detail="That code is invalid, expired, or already used.")
    return {"ok": True}


@router.post("/logout")
async def logout(request: Request, response: Response) -> dict:
    """Signs the open account out of this device; other accounts signed in on it stay (the switcher lists them)."""
    from core import mobile_activity
    token = request.cookies.get(SESSION_COOKIE_NAME)
    device = _device_secret(request) if auth_enabled() else None
    remember = auth_manager.remember_of(token)
    mobile_activity.revoke(session_binding=mobile_activity.binding(token))
    left = [r for r in auth_manager.device_accounts(device) if r["id"] != remember]
    if remember and any(r["id"] == remember for r in auth_manager.device_accounts(device)):
        mobile_activity.revoke(session_binding=mobile_activity.binding(remember))
        name = auth_manager._sessions.get(remember, {}).get("username")
        _revoke_reference_frames(name)
        _store_device(response, auth_manager.device_sign_out(device, name))
    elif remember:
        mobile_activity.revoke(session_binding=mobile_activity.binding(remember))
        auth_manager._drop([remember])
    if token:
        auth_manager.delete_session(token)
    response.delete_cookie(SESSION_COOKIE_NAME)
    return {"ok": True, "remaining": [r["username"] for r in left]}


class TotpVerifyRequest(BaseModel):
    code: str = Field(max_length=64)


def _recovery_email(value: str) -> str:
    local, sep, domain = value.strip().rpartition("@")
    return local + sep + domain.lower()


class RecoveryAddressRequest(BaseModel):
    email: str = Field(max_length=254)


@router.get("/recovery")
async def recovery_address(user: str = Depends(require_user)) -> dict:
    return {"email": auth_manager.recovery_address(user)}


@router.post("/recovery")
async def start_recovery(body: RecoveryAddressRequest, request: Request, background: BackgroundTasks,
                         user: str = Depends(require_user)) -> dict:
    expires = require_recent_auth(request, user)
    address = _recovery_email(body.email)
    if not re.fullmatch(r"[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+", address):
        raise HTTPException(status_code=400, detail="Enter a single email address.")
    account = auth_manager.account_id(user)
    with accounts.as_account(account):
        if _recovery_sender() is None:
            raise HTTPException(status_code=409, detail="Connect an outgoing account with TLS in Email before setting up recovery.")
    wait = _verification_sends.wait(user)
    if wait:
        raise HTTPException(status_code=429, detail="Too many verification emails requested. Try again later.",
                            headers={"Retry-After": str(wait)})
    _verification_sends.add(user)
    code = auth_manager.start_recovery_verification(user, request.cookies[SESSION_COOKIE_NAME], address, expires)
    background.add_task(_send_recovery_code, account, address, code, verification=True)
    return {"ok": True}


@router.post("/recovery/confirm")
async def confirm_recovery(body: TotpVerifyRequest, request: Request, user: str = Depends(require_user)) -> dict:
    session = request.cookies.get(SESSION_COOKIE_NAME)
    if not session or not auth_manager.confirm_recovery_address(user, session, body.code):
        raise HTTPException(status_code=400, detail="That code is invalid or expired. Start again if it has expired.")
    return {"ok": True}


@router.delete("/recovery")
async def remove_recovery(request: Request, user: str = Depends(require_user)) -> dict:
    require_recent_auth(request, user)
    auth_manager.remove_recovery_address(user, request.cookies[SESSION_COOKIE_NAME])
    return {"ok": True}


@router.post("/onboarding-complete")
async def onboarding_complete(user: str = Depends(require_user)) -> dict:
    """A member finishing the first-run guide: marks it done for this account only (onboarding_complete is a
    "My account" setting, kept in the account's own file). Admins use /api/settings/onboarding-complete."""
    from core import settings as settings_store
    settings_store.update_settings(onboarding_complete=True)
    return {"ok": True}


@router.post("/totp/enroll")
async def totp_enroll(request: Request, response: Response, user: str = Depends(require_user)) -> dict:
    """The new app's key. The app in use keeps working until the new one is confirmed. Two-step may be reset with the
    password and one recovery code (David, 2026-12-23), for whoever lost the app; in the five minutes after signing in
    with the last code, with the password alone (F108). The key ends five minutes after that password, whenever this opens it."""
    session, proof = request.cookies.get(SESSION_COOKIE_NAME) or "", request.headers.get("X-Kairos-Reauth") or ""
    reset = auth_manager.consume_recovery_proof(user, session, proof, "reset")
    expires, recovery = reset or (require_recent_auth(request, user), "")
    uri = auth_manager.start_totp_enrollment(user, request.cookies[SESSION_COOKIE_NAME], expires, recovery)
    response.headers["Cache-Control"] = "no-store"
    return {"provisioning_uri": uri}


@router.post("/totp/confirm")
async def totp_confirm(body: TotpVerifyRequest, request: Request, response: Response,
                       user: str = Depends(require_user)) -> dict:
    session = request.cookies.get(SESSION_COOKIE_NAME)
    first = user is not SINGLE_USER and not auth_manager.totp_enabled(user)
    reset = auth_manager.enrolling_with_recovery(user, session) if user is not SINGLE_USER else ""
    if reset == "last" and (not _two_step_on() or auth_manager.enrollment_over(user, session)):
        raise HTTPException(status_code=403, detail=SET_UP_OVER)
    ok = user is not SINGLE_USER and session and auth_manager.confirm_totp_enrollment(user, body.code, session)
    if not ok:
        raise HTTPException(status_code=400, detail="invalid code")
    if reset:
        _security_log(user, "new authenticator app set up " + _RESET_WITH[reset])
    if _two_step_on() and (first or not auth_manager.recovery_codes_left(user)):
        # Set-up's step 3: the recovery codes, shown this once. A changed app keeps the codes it had; a reset with a recovery code
        # ended them all, so it gets new ones.
        response.headers["Cache-Control"] = "no-store"
        return {"ok": True, "recovery_codes": auth_manager.make_recovery_codes(user)}
    return {"ok": True}


_RESET_WITH = {"code": "with a recovery code", "last": "with the password, just after signing in with the last recovery code"}


def _security_log(user: str, what: str) -> None:
    """Two-step sign-in was reset: kept with the account's other decisions (Settings > Permissions, Recent decisions)
    and in the server's log. Never the code."""
    logger.warning("Two-step sign-in of %s: %s", user, what)
    try:
        from core import permissions
        permissions.record_event({"decision": f"two-step sign-in: {what}", "source": "account", "by": user})
    except Exception:
        logger.exception("could not keep a two-step sign-in change with the account's decisions")


def _two_step_route() -> None:
    if not _two_step_on():
        raise HTTPException(status_code=404, detail="Not available on this Kairos.")


@router.get("/two-step")
async def two_step_status(request: Request, user: str = Depends(require_user)) -> dict:
    """Settings > Remote access: whether two-step sign-in is on, since when, and recovery codes left; and for how many
    seconds this session may still begin a new app's set-up with the password alone (F108; 0 for every other)."""
    _two_step_route()
    if user is SINGLE_USER:
        raise HTTPException(status_code=403, detail="Turn on sign-in to use this action.")
    return {**auth_manager.two_step_status(user), "last_code_reset": _last_code_seconds(user, request.cookies.get(SESSION_COOKIE_NAME)),
            "admin_should_keep_it": user in auth_manager.admins_without_two_factor() or auth_manager.is_admin(user)}


@router.post("/two-step/recovery-codes")
async def two_step_new_codes(request: Request, response: Response, user: str = Depends(require_user)) -> dict:
    """Make new codes: asks for the password again, replaces every old code."""
    _two_step_route()
    require_recent_auth(request, user)
    if not auth_manager.totp_enabled(user):
        raise HTTPException(status_code=409, detail="Turn on two-step sign-in first.")
    response.headers["Cache-Control"] = "no-store"
    return {"recovery_codes": auth_manager.make_recovery_codes(user)}


class TwoStepOff(BaseModel):
    password: str = Field(max_length=1024)
    code: str = Field(default="", max_length=32)     # the app's 6 digits
    recovery_code: str | None = Field(default=None, max_length=32)     # or one recovery code


@router.post("/two-step/disable")
async def two_step_disable(body: TwoStepOff, request: Request, user: str = Depends(require_user)) -> dict:
    """Turn it off with the password and the app's code or one recovery code, under the same try limits. The password
    comes first, so a mistyped one spends no code. The password alone never does it, not even after the last
    recovery code (F108 is for a new app only)."""
    _two_step_route()
    if user is SINGLE_USER:
        raise HTTPException(status_code=403, detail="Turn on sign-in to use this action.")
    address, name, local = _login_caller(request, user)
    wait = max(_reauth_by_address.wait(address), 0 if local else _reauth_by_username.wait(name))
    if wait:
        raise HTTPException(status_code=429, detail=LOGIN_LOCKED, headers={"Retry-After": str(wait)})
    password_ok = await run_in_threadpool(auth_manager.verify_password, user, body.password)
    recovery = (body.recovery_code or "").strip()
    code_ok = password_ok and auth_manager.totp_enabled(user) and (
        auth_manager.use_recovery_code(user, recovery) if recovery else auth_manager.verify_totp(user, body.code.strip()))
    if not code_ok:
        _reauth_by_address.add(address)
        if not local:
            _reauth_by_username.add(name)
        raise HTTPException(status_code=403, detail="Check your password and recovery code. Each recovery code works once." if recovery
                            else "Check your password and code.")
    auth_manager.disable_totp(user, request.cookies.get(SESSION_COOKIE_NAME))
    if recovery:
        _security_log(user, "turned off with a recovery code")
    return {"ok": True}


@router.post("/totp/disable")
async def totp_disable(request: Request, user: str = Depends(require_user)) -> dict:
    require_recent_auth(request, user)
    auth_manager.disable_totp(user, request.cookies[SESSION_COOKIE_NAME])
    return {"ok": True}


class ChangePasswordRequest(BaseModel):
    new_password: str = Field(max_length=1024)


@router.post("/password")
async def change_password(body: ChangePasswordRequest, request: Request, user: str = Depends(require_user)) -> dict:
    """Self-service password change (Settings > Account, David's ask
    2026-08-31, matching Odysseus's Account panel)."""
    require_recent_auth(request, user)
    try:
        await run_in_threadpool(auth_manager.change_password, user, body.new_password, request.cookies[SESSION_COOKIE_NAME])
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except OSError as e:
        raise HTTPException(status_code=503, detail=NOT_CHANGED) from e
    return {"ok": True}


# -- admin: user management (Settings > Admin > Users) ----------------------

@router.get("/users")
async def list_users(user: str = Depends(require_admin)) -> list[dict]:
    return auth_manager.list_users()


class CreateUserRequest(BaseModel):
    username: str
    password: str
    is_admin: bool = False


@router.post("/users")
async def create_user(body: CreateUserRequest, request: Request, user: str = Depends(require_admin)) -> dict:
    if body.is_admin:
        require_recent_auth(request, user)
    try:
        await run_in_threadpool(auth_manager.create_user, body.username, body.password, is_admin=body.is_admin)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except OSError as e:
        raise HTTPException(status_code=503, detail=f"The account was not made. {why_not_saved(e)}")
    # A new account starts with its own Kip (Multi-Account group 4, decision D7) and the bundled skills (group 7).
    from core import accounts
    from services import front_desk, skills_service
    with accounts.as_account(auth_manager.account_id(body.username)):
        try:
            skills_service._seed_account(auth_manager.account_id(body.username))
        except Exception:
            logging.getLogger(__name__).exception("the new account's skills could not be seeded")
        try:
            front_desk.ensure()
        except Exception:
            logging.getLogger(__name__).exception("the new account's front desk could not be set up")
    return {"ok": True}


class SetAdminRequest(BaseModel):
    is_admin: bool


@router.post("/users/{username}/admin")
async def set_user_admin(username: str, body: SetAdminRequest, request: Request, user: str = Depends(require_admin)) -> dict:
    if body.is_admin:
        require_recent_auth(request, user)
    try:
        auth_manager.set_admin(username, body.is_admin)
    except KeyError:
        raise HTTPException(status_code=404, detail="user not found")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"ok": True}


class SetMachineAccessRequest(BaseModel):
    enabled: bool


@router.put("/users/{username}/machine-access")
async def set_user_machine_access(username: str, body: SetMachineAccessRequest, request: Request,
                                  user: str = Depends(require_admin)) -> dict:
    """Let one account's chats and bots use this computer's shell and files (admins always can)."""
    if body.enabled:
        require_recent_auth(request, user)
    try:
        auth_manager.set_machine_access(username, body.enabled)
    except KeyError:
        raise HTTPException(status_code=404, detail="user not found")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"ok": True, "machine_access": auth_manager.has_machine_access(username)}


class AdminResetPasswordRequest(BaseModel):
    new_password: str


@router.post("/users/{username}/password")
async def admin_reset_password(username: str, body: AdminResetPasswordRequest, request: Request,
                               user: str = Depends(require_admin)) -> dict:
    """An admin sets a new password for a member who forgot theirs. Never for an admin account or one's own
    (those use Settings > Account), and the member's open sessions end."""
    if username == user:
        raise HTTPException(status_code=400, detail="Use Account settings to change your own password.")
    require_recent_auth(request, user)
    if username not in {u["username"] for u in auth_manager.list_users()}:
        raise HTTPException(status_code=404, detail="user not found")
    if auth_manager.is_admin(username):
        raise HTTPException(status_code=400, detail="Admin passwords can only be changed by that admin in Account settings.")
    try:
        await run_in_threadpool(auth_manager.change_password, username, body.new_password)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except OSError as e:
        raise HTTPException(status_code=503, detail=NOT_CHANGED) from e
    return {"ok": True}


@router.delete("/users/{username}")
async def delete_user(username: str, request: Request, user: str = Depends(require_admin)) -> dict:
    if username == user:
        raise HTTPException(status_code=400, detail="can't delete your own account while logged in as it")
    require_recent_auth(request, user)
    try:
        auth_manager.delete_user(username)
    except KeyError:
        raise HTTPException(status_code=404, detail="user not found")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except OSError as e:
        raise HTTPException(status_code=503, detail=f"{username} was not deleted. {why_not_saved(e)}")
    from core import mobile_activity
    mobile_activity.revoke(owner=username)
    return {"ok": True}
