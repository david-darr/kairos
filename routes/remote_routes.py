"""Remote access over Tailscale — Settings > Connections > Remote access, and the
onboarding step (David's ask 2026-09-03). See core/remote_access.py.

Admin-gated: turning this on exposes the app to every device on the user's
tailnet, and the status response reveals this machine's Tailscale hostname
and IP.
"""
import asyncio

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from core import remote_access, settings as settings_store
from core.atomic_io import why_not_saved
from core.auth import SESSION_COOKIE_NAME, SINGLE_USER, auth_enabled, auth_manager
from core.middleware import require_admin

router = APIRouter(prefix="/api/remote", tags=["remote"])


@router.get("/status")
async def status(user: str = Depends(require_admin)) -> dict:
    # Tailscale and Windows Firewall are asked through their own programs, which takes seconds: never on the server's loop.
    return await asyncio.to_thread(remote_access.detect)


@router.get("/download-url")
async def download_url(user: str = Depends(require_admin)) -> dict:
    """The setup panel links to Tailscale's own installer rather than trying
    to install it — it's a system-level VPN client with its own signed
    installer and privileged network setup, not something this app should
    fetch and run on the user's behalf."""
    return {"url": "https://tailscale.com/download"}


class EnableAccountRequest(BaseModel):
    username: str
    password: str


@router.post("/create-account")
async def create_account(body: EnableAccountRequest, user: str = Depends(require_admin)) -> dict:
    """Remote access requires a real login. When the app is running in its
    default single-local-user mode there's no account yet, so this creates
    the first admin one and flips auth on in the same step — otherwise the
    user would have to discover two unrelated settings before the remote
    toggle would work.

    Only ever creates the FIRST account: once any user exists, further
    accounts go through Settings > Admin > Users, which has its own gating.

    Bug found live 2026-09-10: if a user already existed but auth_enabled
    had gone back off (e.g. flipped off after being turned on, or a user
    created some other way), this endpoint's only response was "sign in
    with it instead" — but nothing anywhere else in the app could actually
    turn auth_enabled back on, so that was a real dead end blocking remote
    access entirely. Fixed: an existing account with auth already off just
    gets auth turned on here, no new account, no password touched. It's
    still a hard error if an account exists AND auth is already on — that
    case really is "you meant to sign in, not sign up."
    """
    if auth_manager.has_any_users():
        if auth_enabled():
            raise HTTPException(status_code=400, detail="An account already exists — sign in with it instead.")
        settings_store.update_settings(auth_enabled=True)
        return {"ok": True, "auth_enabled": True, "existing_account": True}
    try:  # the one password policy lives in AuthManager
        auth_manager.create_user(body.username.strip(), body.password, is_admin=True, first=True)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except OSError as e:
        raise HTTPException(status_code=503, detail=f"The account was not made. {why_not_saved(e)}")
    settings_store.update_settings(auth_enabled=True)
    return {"ok": True, "auth_enabled": auth_enabled()}


class PortRequest(BaseModel):
    port: int | None = None


@router.post("/port")
async def set_port(body: PortRequest, user: str = Depends(require_admin)) -> dict:
    """Persist the port on its own, rather than only as a side effect of
    enabling (David's ask 2026-09-03: the field looked like a setting but the
    edit vanished on refresh). If the listener is already running, it's
    restarted on the new port so the address shown stays the real one."""
    if not body.port or not (1024 <= body.port <= 65535):
        raise HTTPException(status_code=400, detail="Pick a port between 1024 and 65535.")

    settings_store.update_settings(remote_access_port=body.port)

    restarted = False
    if remote_access.is_running():
        await remote_access.stop()
        result = await remote_access.start()
        restarted = True
        if not result["ok"]:
            # The port is saved either way; report why it couldn't rebind so
            # the panel can show it rather than silently sitting there off.
            raise HTTPException(status_code=400, detail=result["error"])
    return {"ok": True, "port": body.port, "restarted": restarted}


@router.post("/enable")
async def enable(body: PortRequest | None = None, user: str = Depends(require_admin)) -> dict:
    if body and body.port:
        if not (1024 <= body.port <= 65535):
            raise HTTPException(status_code=400, detail="Pick a port between 1024 and 65535.")
        settings_store.update_settings(remote_access_port=body.port)

    result = await remote_access.start()
    if not result["ok"]:
        # 400, not 500: every failure here is a setup condition the user can
        # act on (Tailscale not signed in, no account yet, HTTPS not enabled
        # for the tailnet), and the message says which.
        raise HTTPException(status_code=400, detail=result["error"])

    settings_store.update_settings(remote_access_enabled=True)
    return {"ok": True, "url": result["url"]}


@router.post("/firewall")
async def add_firewall_rule(user: str = Depends(require_admin)) -> dict:
    """Add the Windows Firewall inbound rule for this interpreter.

    Without it the listener binds and runs but every connection from another
    device is dropped, which looks exactly like a working setup that won't
    connect (David hit this 2026-09-03). Triggers a UAC prompt — opening a
    port to the tailnet should require visible consent, not happen quietly.
    """
    ok, message = remote_access.add_firewall_rule()
    if not ok:
        raise HTTPException(status_code=400, detail=message)
    return {"ok": True, "message": message}


@router.post("/disable")
async def disable(user: str = Depends(require_admin)) -> dict:
    await remote_access.stop()
    settings_store.update_settings(remote_access_enabled=False)
    return {"ok": True}


# -- The Kairos address through Cloudflare (core/remote_address.py, plan unit U6) -------------------------------------
#
# Admin only, and only from a signed-in browser on this computer or your own network: a paired phone or Mac is
# already refused under /api/remote (core/phone_devices.py), and so are a model's tool token and the public address
# itself (turning the address off, or reading where it points, from that address is not allowed). Changes also need
# the X-Kairos-Remote header that only the app's own pages send, and a same-site Origin. The tunnel token is never
# in an answer.

from fastapi import Request  # noqa: E402

from core import cli_access, phone_devices, remote_address, remote_tunnel, tunnel_binary  # noqa: E402

tunnel_router = APIRouter(prefix="/api/remote/tunnel", tags=["remote"])

_FROM_APP = "This request must come from the Kairos app."
CREATE_PATH = "/api/remote/tunnel/create"
NEEDS_TWO_STEP = "Turn on two-step sign-in to create your Kairos address."


def browser_admin(request: Request) -> str:
    if remote_tunnel.is_tunnel(request.scope):
        raise HTTPException(status_code=403, detail="Change the Kairos address from Kairos on this computer, not from the address itself.")
    if (request.headers.get("x-jarvis-tool-token") or request.headers.get(cli_access.HEADER)
            or phone_devices.presented_token(request) is not None):
        raise HTTPException(status_code=403, detail="Only a signed-in browser can change the Kairos address.")
    user = require_admin(request)
    if request.method not in ("GET", "HEAD"):
        if (request.url.path == CREATE_PATH and remote_tunnel.accounts_ready()
                and (user is SINGLE_USER or not auth_manager.totp_enabled(user))):
            # The one-step Create is for an account that has two-step sign-in on (say so before anything else).
            raise HTTPException(status_code=403, detail=NEEDS_TWO_STEP)
        # Every change needs what the address itself needs (accounts on, two-step for admins), so nothing can be
        # set up for it while the computer is open to anyone who reaches it locally.
        refusal = remote_tunnel.start_refusal()
        if refusal and request.url.path != "/api/remote/tunnel/disable":
            raise HTTPException(status_code=400, detail=refusal)
        if request.headers.get("x-kairos-remote") != "1":
            raise HTTPException(status_code=403, detail=_FROM_APP)
        origin = request.headers.get("origin")
        if origin and origin.rstrip("/") != str(request.base_url).rstrip("/"):
            raise HTTPException(status_code=403, detail=_FROM_APP)
        site = request.headers.get("sec-fetch-site")
        if site and site not in ("same-origin", "none"):
            raise HTTPException(status_code=403, detail=_FROM_APP)
    return user


def _fail(e: remote_address.ConnectError):
    # 400 for anything the person can act on; the Worker's own sentence says what.
    raise HTTPException(status_code=429 if e.status == 429 else 409 if e.status == 409 else 400, detail=str(e))


@tunnel_router.get("/status")
async def tunnel_status(user: str = Depends(browser_admin)) -> dict:
    import asyncio
    await asyncio.to_thread(remote_address.refresh)
    out = remote_address.status()
    out["suggestion"] = remote_address.suggest_name(user if isinstance(user, str) else "")
    # Whether the signed-in account has two-step sign-in on: Create is for that account only.
    out["two_step"] = bool(user is not SINGLE_USER and isinstance(user, str) and auth_manager.totp_enabled(user))
    out["accounts_ready"] = remote_tunnel.accounts_ready()
    return out


@tunnel_router.post("/install")
async def tunnel_install(user: str = Depends(browser_admin)) -> dict:
    import asyncio
    result = await asyncio.to_thread(tunnel_binary.install)
    if not result["ok"]:
        raise HTTPException(status_code=400, detail=result["error"])
    return {"ok": True, "version": tunnel_binary.PINNED_VERSION}


class ClaimRequest(BaseModel):
    invite_code: str | None = None


@tunnel_router.post("/claim")
async def tunnel_claim(body: ClaimRequest | None = None, user: str = Depends(browser_admin)) -> dict:
    import asyncio
    refusal = remote_tunnel.start_refusal()
    if refusal:
        raise HTTPException(status_code=400, detail=refusal)
    try:
        return await asyncio.to_thread(remote_address.start_claim, (body.invite_code if body else None) or None)
    except remote_address.ConnectError as e:
        _fail(e)


@tunnel_router.get("/claim")
async def tunnel_claim_state(user: str = Depends(browser_admin)) -> dict:
    import asyncio
    try:
        return {"checked": await asyncio.to_thread(remote_address.claim_checked)}
    except remote_address.ConnectError as e:
        _fail(e)


class NameRequest(BaseModel):
    name: str


@tunnel_router.post("/finish")
async def tunnel_finish(body: NameRequest, user: str = Depends(browser_admin)) -> dict:
    import asyncio
    try:
        result = await asyncio.to_thread(remote_address.finish_claim, body.name, remote_address.port())
    except remote_address.ConnectError as e:
        _fail(e)
    started = await remote_address.enable()
    return {**result, "started": started["ok"], "error": started.get("error")}


# -- Create: name, password, done ------------------------------------------------------------------------------------
#
# One request does the whole setup for an account with two-step sign-in on: it asks the password, starts the claim,
# waits for the person check (which runs invisibly in a frame in Settings, and is decided only by asking the Worker
# whether the claim passed), then makes the address and turns it on. While it waits, Settings reads /status for the
# check page's address and the step ("creating").
#
# The password is checked off the event loop and a wrong one counts against the same sign-in limits as the login page
# (routes/auth_routes.py). A right one leaves a short-lived grant for this browser session, so that a name that turns
# out taken can be changed and sent again without typing the password again. The grant lives only in memory.

import asyncio  # noqa: E402
import hashlib  # noqa: E402
import time  # noqa: E402

from pydantic import Field  # noqa: E402

GRANT_SECONDS = 600
CHECK_WAIT_SECONDS = 300
CHECK_EVERY_SECONDS = 1.5
_grants: dict[str, tuple[str, float]] = {}
_creating = False


def _session_key(request: Request) -> str:
    return hashlib.sha256((request.cookies.get(SESSION_COOKIE_NAME) or "").encode()).hexdigest()


def _grant_live(request: Request, user: str) -> bool:
    now = time.monotonic()
    for key in [k for k, (_, until) in _grants.items() if until <= now]:
        _grants.pop(key, None)
    held = _grants.get(_session_key(request))
    return bool(held and held[0] == user and held[1] > now)


class CreateRequest(BaseModel):
    name: str = Field(max_length=64)
    password: str | None = Field(default=None, max_length=1024)


async def _wait_for_check(claim: dict) -> None:
    """Until the Worker says the person check passed. The frame's own message is never the answer."""
    end = time.monotonic() + CHECK_WAIT_SECONDS
    failures = 0
    checked = claim["checked"]
    while not checked:
        if time.monotonic() > end:
            raise HTTPException(status_code=408, detail="The check did not finish. Try again.")
        await asyncio.sleep(CHECK_EVERY_SECONDS)
        try:
            checked = await asyncio.to_thread(remote_address.claim_checked)
            failures = 0
        except remote_address.ConnectError as e:
            failures += 1
            if failures >= 5 or e.code in ("no_claim", "revoked"):
                _fail(e)


@tunnel_router.post("/create")
async def tunnel_create(body: CreateRequest, request: Request, user: str = Depends(browser_admin)) -> dict:
    global _creating
    from routes import auth_routes
    name = body.name.strip().lower()
    problem = remote_address.name_problem(name)
    if problem:
        raise HTTPException(status_code=400, detail=problem)
    if remote_address.status()["token_saved"]:
        raise HTTPException(status_code=409, detail="This computer already has a Kairos address. Release it first to make another.")
    if _creating:
        raise HTTPException(status_code=409, detail="Your address is already being created.")
    if body.password:
        # Same limits as the sign-in page: a locked caller is answered before the password is looked at.
        address_wait, name_wait = auth_routes._login_wait(request, user)
        if address_wait or name_wait:
            raise HTTPException(status_code=429, detail=auth_routes.LOGIN_LOCKED,
                                headers={"Retry-After": str(max(address_wait, name_wait))})
        if not await asyncio.to_thread(auth_manager.verify_password, user, body.password):
            auth_routes._login_failed(request, user)
            raise HTTPException(status_code=403, detail="That password is not right.")
        _grants[_session_key(request)] = (user, time.monotonic() + GRANT_SECONDS)
    elif not _grant_live(request, user):
        raise HTTPException(status_code=403, detail="Enter your password to create your Kairos address.")
    _creating = True
    try:
        if not remote_address.status()["binary"].get("installed"):
            remote_address.set_create_phase("installing")
            result = await asyncio.to_thread(tunnel_binary.install)
            if not result["ok"]:
                raise HTTPException(status_code=400, detail=result["error"])
        remote_address.set_create_phase("checking")
        try:
            claim = await asyncio.to_thread(remote_address.ensure_claim)
        except remote_address.ConnectError as e:
            _fail(e)
        await _wait_for_check(claim)
        remote_address.set_create_phase("creating")
        try:
            made = await asyncio.to_thread(remote_address.finish_claim, name, remote_address.port())
        except remote_address.ConnectError as e:
            # The check stays passed and the grant stays, so a new name needs neither again.
            _fail(e)
        _grants.pop(_session_key(request), None)
        remote_address.set_create_phase("starting")
        started = await remote_address.enable()
        return {**made, "started": started["ok"], "error": started.get("error")}
    finally:
        remote_address.set_create_phase(None)
        _creating = False


@tunnel_router.post("/rename")
async def tunnel_rename(body: NameRequest, user: str = Depends(browser_admin)) -> dict:
    import asyncio
    try:
        return await asyncio.to_thread(remote_address.rename, body.name)
    except remote_address.ConnectError as e:
        _fail(e)


@tunnel_router.post("/rotate")
async def tunnel_rotate(user: str = Depends(browser_admin)) -> dict:
    """A new tunnel token; the old one stops working. cloudflared restarts with the new one."""
    import asyncio
    try:
        await asyncio.to_thread(remote_address.rotate)
    except remote_address.ConnectError as e:
        _fail(e)
    if remote_address.is_enabled():
        await remote_address.disable()
        await remote_address.enable()
    return {"ok": True}


class TokenRequest(BaseModel):
    token: str
    hostname: str | None = None


@tunnel_router.put("/token")
async def tunnel_token(body: TokenRequest, user: str = Depends(browser_admin)) -> dict:
    """For a tunnel made by hand in Cloudflare's dashboard. The token is kept encrypted and never sent back."""
    try:
        remote_address.save_manual_token(body.token, body.hostname or "")
    except remote_address.ConnectError as e:
        _fail(e)
    return {"ok": True, "token_saved": True}


@tunnel_router.post("/enable")
async def tunnel_enable(user: str = Depends(browser_admin)) -> dict:
    result = await remote_address.enable()
    if not result["ok"]:
        raise HTTPException(status_code=400, detail=result["error"])
    return {"ok": True}


class DisableRequest(BaseModel):
    release: bool = False


@tunnel_router.post("/disable")
async def tunnel_disable(body: DisableRequest | None = None, user: str = Depends(browser_admin)) -> dict:
    import asyncio
    release = bool(body and body.release)
    await remote_address.disable()
    if release:
        try:
            await asyncio.to_thread(remote_address.release)
        except remote_address.ConnectError as e:
            _fail(e)
    return {"ok": True, "released": release}
