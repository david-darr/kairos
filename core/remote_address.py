"""The Kairos address, `<name>.kairos-agents.com` (Cloudflare plan units U5 and U6): one click in Settings.

What is kept, in DATA_DIR/remote_address.json:
- the install key (Ed25519), made the first time the address is turned on, encrypted with the install key the app
  already uses for secrets (core/secret_storage.py). The kairos-connect Worker knows only its public half; every
  later change (rename, new token, release) is signed with it;
- the tunnel token from the Worker, encrypted the same way. It is never returned by any route, never logged and
  only ever handed to cloudflared in its environment (core/cloudflared.py). Status says only "token saved";
- the name, the address and the install id, and a claim in progress;
- whether the address is on ("enabled") and the tunnel listener's port ("port", 8423 unless changed). These are
  kept here rather than in core/settings.py so all of the address's state lives in one file.

The one click (Settings > Remote access > Kairos address): a name, a Create button, the account password. The
route /api/remote/tunnel/create (routes/remote_routes.py) runs the steps below in one go; the step routes stay.
1. download cloudflared, pinned and checked (core/tunnel_binary.py);
2. start a claim with the Worker; the person passes Cloudflare's Turnstile check on the Worker's own page, opened
   in a window; Kairos asks the Worker whether it passed (Kairos never sees the Turnstile answer);
3. finish with the chosen name; the Worker makes the tunnel and its address and returns the token once;
4. start the tunnel listener (core/remote_tunnel.py) and cloudflared, and keep them up with the watchdog.

Gates, the same as Tailscale's and U1's (core/remote_tunnel.py start_refusal): accounts on, an account exists, and
every admin account has two-step sign-in on.
"""
from __future__ import annotations

import base64
import hashlib
import json
import logging
import os
import re
import secrets
import threading
import time
import urllib.error
import urllib.request
from typing import Callable, Optional
from urllib.parse import urlparse

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from core import cloudflared, events, remote_tunnel, secret_storage, tunnel_binary
from core.constants import DATA_DIR

logger = logging.getLogger(__name__)

STATE_FILE = os.path.join(DATA_DIR, "remote_address.json")
DEFAULT_CONNECT_URL = "https://connect.kairos-agents.com"
REQUEST_TIMEOUT = 30
REFRESH_EVERY = 300
_lock = threading.RLock()
_last_refresh = 0.0


class ConnectError(Exception):
    """A plain sentence for the person, and the Worker's error code when there is one."""

    def __init__(self, message: str, code: str = "", status: int = 0):
        super().__init__(message)
        self.code = code
        self.status = status


# -- stored state ----------------------------------------------------------------------------------------------------

class StateUnreadable(ConnectError):
    pass


def _retrying(action, tries: int = 20, wait: float = 0.05):
    """Windows refuses to open or replace a file another program holds for a moment (a virus scanner, a backup,
    our own Settings read); try again briefly rather than fail or, worse, start from nothing."""
    for attempt in range(tries):
        try:
            return action()
        except PermissionError:
            if attempt == tries - 1:
                raise
            time.sleep(wait)


def _load() -> dict:
    """The stored state; {} only when there is no file yet. Any other failure raises, so a damaged or locked file
    is never mistaken for an empty one and written over (that would lose the install key and the token)."""
    def read():
        with open(STATE_FILE, encoding="utf-8") as f:
            return json.load(f)
    with _lock:
        try:
            data = _retrying(read)
        except FileNotFoundError:
            return {}
        except (OSError, ValueError) as e:
            raise StateUnreadable(f"Kairos couldn't read its saved address settings ({type(e).__name__}).") from None
    if not isinstance(data, dict):
        raise StateUnreadable("Kairos's saved address settings are damaged.")
    return data


def _save(data: dict) -> None:
    os.makedirs(os.path.dirname(STATE_FILE), exist_ok=True)
    tmp = STATE_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f)
        # Reach the disk before the swap: a sudden restart otherwise left the file as zeros (2026-12-12).
        f.flush()
        os.fsync(f.fileno())
    try:
        os.chmod(tmp, 0o600)
    except OSError:
        pass
    _retrying(lambda: os.replace(tmp, STATE_FILE))


def _update(**fields) -> dict:
    with _lock:
        data = _load()
        for key, value in fields.items():
            if value is None:
                data.pop(key, None)
            else:
                data[key] = value
        _save(data)
        return data


def _b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _install_key() -> Ed25519PrivateKey:
    with _lock:
        data = _load()
        if data.get("key"):
            raw = base64.b64decode(secret_storage.decrypt_install(data["key"]))
            return Ed25519PrivateKey.from_private_bytes(raw)
        key = Ed25519PrivateKey.generate()
        raw = key.private_bytes(serialization.Encoding.Raw, serialization.PrivateFormat.Raw, serialization.NoEncryption())
        _update(key=secret_storage.encrypt_install(base64.b64encode(raw).decode()))
        return key


def public_key() -> str:
    raw = _install_key().public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    return _b64url(raw)


IDENTITY_PREFIX = "kairos-identity-v1:"


def identity_fingerprint() -> str:
    """This install's stable identity: the SHA-256 of its Ed25519 public key, in hex. It does not change with the
    address (name, rename, release, a new tunnel), so a client can tell this Kairos from whatever else the same
    address may one day point at (security review H7)."""
    raw = _install_key().public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    return hashlib.sha256(raw).hexdigest()


def identity_public() -> dict:
    """The install's fingerprint and public key: what a client keeps from pairing to check identity_proof later."""
    raw = _install_key().public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    return {"install": hashlib.sha256(raw).hexdigest(), "public_key": _b64url(raw)}


def identity_proof(nonce: str) -> dict:
    """A signature over the caller's nonce with the install key, and the key itself: what a client that pinned the
    fingerprint needs to check it is talking to this install, whatever DNS says. Never signs anything but this."""
    key = _install_key()
    raw = key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    return {"install": hashlib.sha256(raw).hexdigest(), "public_key": _b64url(raw),
            "signature": _b64url(key.sign((IDENTITY_PREFIX + nonce).encode("ascii")))}


def token() -> Optional[str]:
    """The tunnel token, for cloudflared only. Never put this in a response, a log line or an event."""
    enc = _load().get("token")
    if not enc:
        return None
    try:
        return secret_storage.decrypt_install(enc)
    except Exception:  # noqa: BLE001 - a key change or a damaged file: treated as no token
        logger.warning("remote_address: the saved tunnel token could not be read")
        return None


_TOKEN_SHAPE = re.compile(r"^[A-Za-z0-9+/=_-]{40,4096}$")


def valid_token(value: str) -> bool:
    """A cloudflared tunnel token: base64 of a JSON object with the account (a), tunnel (t) and secret (s)."""
    if not isinstance(value, str) or not _TOKEN_SHAPE.match(value):
        return False
    padded = value + "=" * (-len(value) % 4)
    try:
        raw = base64.urlsafe_b64decode(padded) if ("-" in value or "_" in value) else base64.b64decode(padded, validate=True)
        decoded = json.loads(raw)
    except (ValueError, TypeError):
        return False
    return isinstance(decoded, dict) and all(isinstance(decoded.get(k), str) and decoded.get(k) for k in ("a", "t", "s"))


def _save_token(value: str) -> None:
    _update(token=secret_storage.encrypt_install(value))


# -- the Worker ------------------------------------------------------------------------------------------------------

def connect_url() -> str:
    """The kairos-connect Worker. KAIROS_CONNECT_URL overrides it, for a test deployment (an environment variable on
    this computer only; https unless it is this computer)."""
    return (os.environ.get("KAIROS_CONNECT_URL") or DEFAULT_CONNECT_URL).rstrip("/").lower()


class _NoRedirects(urllib.request.HTTPRedirectHandler):
    """A redirect would carry the signed headers to another address and trust its answer: refuse it."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise urllib.error.HTTPError(req.full_url, code, "redirect refused", headers, fp)


_opener = urllib.request.build_opener(_NoRedirects)
_ID = re.compile(r"^[A-Za-z0-9_-]{22}$")


def _urllib_send(method: str, url: str, body: bytes, headers: dict) -> tuple[int, dict]:
    request = urllib.request.Request(url, data=body if method not in ("GET", "HEAD") else None, method=method, headers=headers)
    try:
        with _opener.open(request, timeout=REQUEST_TIMEOUT) as res:
            raw = res.read(65536)
            return res.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read(65536) or b"{}")
        except ValueError:
            return e.code, {}


# Tests replace this with a fake Worker.
send: Callable[[str, str, bytes, dict], tuple[int, dict]] = _urllib_send


def _call(method: str, path: str, payload: Optional[dict] = None, *, signed: bool = True) -> dict:
    base = connect_url()
    parsed = urlparse(base)
    if parsed.scheme != "https" and parsed.hostname not in ("127.0.0.1", "localhost"):
        raise ConnectError("The Kairos address service must use https.")
    body = json.dumps(payload).encode() if payload is not None else b""
    headers = {"Content-Type": "application/json", "User-Agent": "Kairos"}
    if signed:
        ts = str(int(time.time()))
        nonce = _b64url(secrets.token_bytes(16))
        host = parsed.hostname + (f":{parsed.port}" if parsed.port and parsed.port != 443 else "")
        text = "\n".join(["kairos-connect-v1", ts, nonce, method.upper(), host, path, hashlib.sha256(body).hexdigest()])
        headers.update({"X-Kairos-Timestamp": ts, "X-Kairos-Nonce": nonce,
                        "X-Kairos-Signature": _b64url(_install_key().sign(text.encode()))})
    try:
        status, data = send(method, base + path, body, headers)
    except OSError as e:
        raise ConnectError(f"Couldn't reach the Kairos address service: {e}") from None
    if status >= 300 or not isinstance(data, dict):
        data = data if isinstance(data, dict) else {}
        message = data.get("message") if isinstance(data.get("message"), str) else None
        raise ConnectError(message or f"The Kairos address service answered {status}.", str(data.get("error") or ""), status)
    return data


def suggest_name(username: str) -> str:
    """The account's name plus four random characters (plan 1.4 step 2), for example david-k7q2."""
    base = re.sub(r"[^a-z0-9]+", "-", (username or "").lower()).strip("-")[:20].strip("-") or "home"
    if len(base) < 2 or base[2:4] == "--":
        base = "home"
    alphabet = "abcdefghijkmnpqrstuvwxyz23456789"
    return f"{base}-{''.join(secrets.choice(alphabet) for _ in range(4))}"


def start_claim(invite_code: Optional[str] = None) -> dict:
    payload = {"public_key": public_key()}
    if invite_code:
        payload["invite_code"] = invite_code.strip()
    data = _call("POST", "/v1/claims", payload)
    claim = {"id": data.get("claim_id"), "verify_url": data.get("verify_url"), "expires_at": data.get("expires_at")}
    if not (isinstance(claim["id"], str) and _ID.match(claim["id"]) and isinstance(claim["verify_url"], str)
            and claim["verify_url"].startswith(connect_url() + "/v1/claims/")):
        raise ConnectError("The Kairos address service gave an answer Kairos did not expect.")
    _update(claim=claim)
    return {"verify_url": claim["verify_url"], "expires_at": claim["expires_at"]}


# The first check of a name, before the password is asked for. The Worker has the last word (reserved and refused
# names, a name already taken); this only catches what is plainly wrong.
NAME_SHAPE = re.compile(r"^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$")


def name_problem(name: str) -> Optional[str]:
    """Why this is plainly not a usable address name, in a plain sentence, or None."""
    if not isinstance(name, str) or not 3 <= len(name.strip()) <= 32:
        return "A name is 3 to 32 characters long."
    if not NAME_SHAPE.match(name.strip().lower()):
        return "A name can use letters, digits and hyphens, and cannot start or end with a hyphen."
    return None


def ensure_claim() -> dict:
    """The claim "Create" works from: the one in progress when the Worker still knows it, else a new one. Answers the
    page to show (verify_url) and whether the person check has already passed (checked), as the Worker says."""
    claim = _load().get("claim") or {}
    if claim.get("id") and (claim.get("expires_at") or 0) > time.time() + 30:
        try:
            return {"verify_url": claim["verify_url"], "checked": claim_checked()}
        except ConnectError:
            pass  # the Worker no longer knows it: start again below
    started = start_claim()
    return {"verify_url": started["verify_url"], "checked": False}


# What Settings shows while one "Create" is running: "installing", "checking", "creating", "starting" or None.
_create_phase: Optional[str] = None


def set_create_phase(phase: Optional[str]) -> None:
    global _create_phase
    _create_phase = phase


def claim_checked() -> bool:
    claim = _load().get("claim") or {}
    if not claim.get("id"):
        raise ConnectError("Start again: there is no check in progress.", "no_claim")
    return bool(_call("GET", f"/v1/claims/{claim['id']}").get("verified"))


def finish_claim(name: str, port: int) -> dict:
    claim = _load().get("claim") or {}
    if not claim.get("id"):
        raise ConnectError("Start again: there is no check in progress.", "no_claim")
    data = _call("POST", "/v1/installs", {"claim_id": claim["id"], "name": name, "origin_port": port})
    tunnel_token = data.pop("tunnel_token", None)
    if not isinstance(tunnel_token, str) or not tunnel_token:
        raise ConnectError("The Kairos address service did not send a tunnel token.")
    if not _ID.match(str(data.get("install_id") or "")):
        raise ConnectError("The Kairos address service gave an answer Kairos did not expect.")
    # One write for the token and the address, so they are saved together or not at all. The Worker sends the
    # token once; if this write fails, "Make a new token" gets another for the same address.
    try:
        _update(token=secret_storage.encrypt_install(tunnel_token), claim=None, install_id=data["install_id"],
                name=data.get("name"), hostname=data.get("hostname"), revoked=None, tunnel_missing=None)
    except OSError:
        raise ConnectError("Your address was made, but Kairos couldn't save it on this computer. "
                           "Close other programs using the Kairos data folder and try again.") from None
    events.emit("remote.address", f"Your Kairos address is https://{data.get('hostname')}")
    return {"name": data.get("name"), "hostname": data.get("hostname")}


def rename(name: str) -> dict:
    install_id = _load().get("install_id")
    if not install_id:
        raise ConnectError("There is no Kairos address to rename yet.")
    data = _call("PATCH", f"/v1/installs/{install_id}", {"name": name})
    _update(name=data.get("name"), hostname=data.get("hostname"))
    return {"name": data.get("name"), "hostname": data.get("hostname")}


def move_port(port: int) -> None:
    install_id = _load().get("install_id")
    if install_id:
        _call("PATCH", f"/v1/installs/{install_id}", {"origin_port": port})


def rotate() -> None:
    install_id = _load().get("install_id")
    if not install_id:
        raise ConnectError("There is no Kairos address yet.")
    data = _call("POST", f"/v1/installs/{install_id}/rotate")
    new = data.get("tunnel_token")
    if not isinstance(new, str) or not new:
        raise ConnectError("The Kairos address service did not send a tunnel token.")
    _save_token(new)


def release() -> None:
    install_id = _load().get("install_id")
    if install_id:
        _call("DELETE", f"/v1/installs/{install_id}")
    forget()


def forget() -> None:
    """Drop the token and the address here. The install key stays, so this install keeps its identity."""
    _update(token=None, install_id=None, name=None, hostname=None, claim=None, revoked=None, revocation_state=None,
            tunnel_missing=None, manual=None)


def save_manual_token(value: str, hostname: str = "") -> None:
    """A token for a tunnel the owner made by hand in Cloudflare's dashboard (the fallback when the Worker is not
    used). The address is whatever the owner routed there; Kairos only shows it."""
    if not valid_token(value):
        raise ConnectError("That doesn't look like a Cloudflare tunnel token.")
    hostname = (hostname or "").strip().lower()
    if hostname and not re.fullmatch(r"[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+", hostname):
        raise ConnectError("That address is not a host name, such as kairos.example.com.")
    _save_token(value)
    _update(manual=True, hostname=hostname or None, install_id=None, name=None)


# The Worker's word that this install's address is gone: "revoked", or "revocation_pending" while it is still
# taking the address down. Either way Kairos stops serving it (security review H6, 2026-12-11).
REVOKED_STATES = ("revoked", "revocation_pending")


def _mark_revoked(state: str) -> None:
    """Remember that the Worker revoked this address. Says so once per change of state."""
    was = _load().get("revocation_state")
    _update(revoked=True, revocation_state=state)
    if was != state:
        events.emit("remote.revoked", "Kairos turned off this address. Your Kairos still works on this computer.", level="warn")


def check_status() -> str:
    """Asks the Worker how this install's address stands, and records it. Answers "ok", "revoked",
    "revocation_pending", "none" (there is no Kairos address to ask about) or "unreachable" (the Worker did not
    answer, which says nothing about the address). Never raises."""
    data = _load()
    if not data.get("install_id"):
        return "none"
    try:
        info = _call("GET", f"/v1/installs/{data['install_id']}")
    except ConnectError as e:
        if e.code in REVOKED_STATES:
            _mark_revoked(e.code)
            return e.code
        return "unreachable"
    except Exception:  # noqa: BLE001
        return "unreachable"
    state = info.get("status") if isinstance(info, dict) else None
    if state in REVOKED_STATES:
        _mark_revoked(state)
        return state
    _update(tunnel_missing=True if info.get("tunnel_missing") else None, revoked=None, revocation_state=None)
    return "ok"


def refresh(force: bool = False) -> None:
    """Asks the Worker whether the address still stands (revoked, or its tunnel deleted). At most every 5
    minutes; never raises. Settings calls this when it opens; _watch_revocation does it on its own while the
    address is on."""
    global _last_refresh
    data = _load()
    if not data.get("install_id") or (not force and time.time() - _last_refresh < REFRESH_EVERY):
        return
    _last_refresh = time.time()
    check_status()


WATCH_EVERY = REFRESH_EVERY          # while the address is on, ask this often
WATCH_BACKOFF_MAX = 1800             # and no less often than this when the Worker cannot be reached
_watch_task = None


async def _watch_revocation() -> None:
    """While the address is on, ask the Worker every few minutes (longer between tries while it is unreachable)
    and shut the tunnel down the moment it says revoked or revocation_pending. Enforcement does not depend on
    this: the Worker takes the address away itself; this is the second lock (security review H6)."""
    import asyncio
    import random
    failures = 0
    while is_enabled():
        state = await asyncio.to_thread(check_status)
        if state in REVOKED_STATES:
            await _shut_down_revoked(state)
            return
        if state == "none":
            return   # a hand-made tunnel has no install to ask about
        failures = failures + 1 if state == "unreachable" else 0
        wait = min(WATCH_EVERY * (2 ** failures if failures else 1), WATCH_BACKOFF_MAX)
        await asyncio.sleep(wait * random.uniform(0.9, 1.1))


async def _shut_down_revoked(state: str) -> None:
    logger.warning("remote_address: the Kairos address is %s; shutting the tunnel down", state)
    _update(enabled=None)
    await cloudflared.stop_all()
    await remote_tunnel.stop()


def ensure_revocation_watch() -> None:
    import asyncio
    global _watch_task
    if _watch_task is None or _watch_task.done():
        _watch_task = asyncio.create_task(_watch_revocation())


async def stop_revocation_watch() -> None:
    import asyncio
    global _watch_task
    task, _watch_task = _watch_task, None
    if task is not None and not task.done() and task is not asyncio.current_task():
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            if asyncio.current_task().cancelling():
                raise
        except Exception:  # noqa: BLE001
            pass


# -- on and off ------------------------------------------------------------------------------------------------------

def port() -> int:
    value = _load().get("port")
    return value if isinstance(value, int) and 1024 <= value <= 65535 else remote_tunnel.DEFAULT_PORT


def is_enabled() -> bool:
    return bool(_load().get("enabled"))


def set_port(value: int) -> None:
    if not isinstance(value, int) or not 1024 <= value <= 65535:
        raise ConnectError("Pick a port between 1024 and 65535.")
    _update(port=value)


def _program() -> Optional[list[str]]:
    path = tunnel_binary.checked_program()
    return [path] if path else None


async def _listener_ok() -> Optional[str]:
    if not is_enabled():
        return "The Kairos address is off."
    refusal = remote_tunnel.start_refusal()
    if refusal:
        return refusal
    if _load().get("revoked"):
        return "Kairos turned off this address. Release it, then turn the address on again."
    if not remote_tunnel.is_running():
        result = await remote_tunnel.start(port())
        if not result["ok"]:
            return result["error"]
    return None


_switch: Optional[tuple] = None  # (event loop, asyncio.Lock): one enable or disable at a time


def _switch_lock():
    global _switch
    import asyncio
    loop = asyncio.get_running_loop()
    if _switch is None or _switch[0] is not loop:
        _switch = (loop, asyncio.Lock())
    return _switch[1]


async def enable() -> dict:
    async with _switch_lock():
        return await _enable()


async def _enable() -> dict:
    refusal = remote_tunnel.start_refusal()
    if refusal:
        return {"ok": False, "error": refusal}
    if not token():
        return {"ok": False, "error": "Get a Kairos address first."}
    if not _program():
        return {"ok": False, "error": "Download cloudflared first."}
    _update(enabled=True)
    cloudflared.reset_health("starting")
    await cloudflared.check_once(_program, token, _listener_ok)
    cloudflared.ensure_watchdog(_program, token, _listener_ok)
    ensure_revocation_watch()
    health = cloudflared.health()
    if health["state"] == "waiting":
        return {"ok": False, "error": health["last_error"]}
    return {"ok": True}


async def disable(release_address: bool = False) -> dict:
    async with _switch_lock():
        return await _disable(release_address)


async def _disable(release_address: bool) -> dict:
    _update(enabled=None)
    await stop_revocation_watch()
    await cloudflared.stop_all()
    await remote_tunnel.stop()
    if release_address:
        release()
    return {"ok": True}


async def start_if_enabled() -> None:
    """At app start-up: the setting survives a restart. Never raises; the watchdog keeps trying."""
    try:
        enabled = is_enabled()
    except StateUnreadable:
        # A damaged settings file must not stop the whole app; the address stays off and Settings explains why.
        logger.error("remote_address: saved address settings are unreadable; starting with the Kairos address off")
        return
    if not enabled:
        return
    try:
        cloudflared.reset_health("starting")
        cloudflared.ensure_watchdog(_program, token, _listener_ok)
        ensure_revocation_watch()
    except Exception:  # noqa: BLE001
        logger.exception("remote_address: couldn't start the watchdog")


async def shutdown() -> None:
    await stop_revocation_watch()
    await cloudflared.stop_all()


def live_url() -> Optional[str]:
    """The address a phone can reach this Kairos at through Cloudflare right now, or None. Only an address that is up:
    on, not revoked, its tunnel there, its listener and cloudflared running and cloudflared connected to Cloudflare
    (health "live"). Anything less announces nothing, so a phone never tries an address that cannot answer
    (Cloudflare plan 6.2, unit U8). Never raises."""
    try:
        data = _load()
        host = data.get("hostname")
        if (not data.get("enabled") or data.get("revoked") or data.get("revocation_state") or data.get("tunnel_missing")
                or not isinstance(host, str) or not host):
            return None
        if not remote_tunnel.is_running() or not cloudflared.is_running() or cloudflared.health().get("state") != "live":
            return None
        return f"https://{host.lower()}"
    except Exception:  # noqa: BLE001 - an unreadable state file announces nothing
        return None


def status() -> dict:
    """What Settings shows. No secret is in here: the token is only "token_saved"."""
    data = _load()
    claim = data.get("claim") or {}
    live_claim = bool(claim.get("id")) and (claim.get("expires_at") or 0) > time.time()
    return {
        "enabled": is_enabled(),
        "health": cloudflared.health(),
        "running": cloudflared.is_running(),
        "listener_port": remote_tunnel.bound_port(),
        "port": port(),
        "hostname": data.get("hostname"),
        "name": data.get("name"),
        "manual": bool(data.get("manual")),
        "token_saved": bool(data.get("token")),
        "revoked": bool(data.get("revoked")),
        "revocation_pending": data.get("revocation_state") == "revocation_pending",
        "tunnel_missing": bool(data.get("tunnel_missing")),
        "creating": _create_phase,
        "claim": {"pending": live_claim, "verify_url": claim.get("verify_url") if live_claim else None},
        "binary": tunnel_binary.status(),
        "refusal": remote_tunnel.start_refusal(),
        "connect_url": connect_url(),
    }
