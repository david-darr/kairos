"""The public address (Cloudflare Tunnel, plan unit U1): a third in-process listener for `cloudflared` to point at.

Nothing turns this on yet: no setting, no startup hook and no `cloudflared` (units U5 and U6). What is here is the
door itself, so it can be tested before anything is public:

- Its own port on 127.0.0.1, never the app's normal port, with uvicorn's forwarded-header trust off. A request is
  tunnel traffic because it reached this port, which is a fact about the socket that no header can fake.
- `TunnelGate`, a plain ASGI layer in front of the app on that port. On every request it:
  1. refuses unless accounts are on and an account exists (accounts can be turned off while the listener runs,
     and with accounts off every request would be the local admin, core/middleware.py get_current_user);
  2. refuses a request without exactly one valid `CF-Connecting-IP` (Cloudflare sets it to the caller's address);
  3. refuses what the public address never serves: `refused_path` (internal routes, 404) and any route
     core/route_access.py does not class as public or remote (desktop only or unclassified, 403), except an installed
     custom tab's own declared routes for a signed-in account that can see that tab (`_tab_may_answer`). Internal:
     model tool callbacks, render workers, desktop internals, "open on this computer", the accounts-off and terminal-pairing routes, first-run setup, telephone
     provider webhooks, the API schema pages, anything outside the app's own top-level paths, and any request
     carrying a model's tool token;
  4. rewrites the scope: `client` is the CF-Connecting-IP address, `scheme` is https (wss for a websocket), and
     `scope["kairos.via"] = "tunnel"`. Every "is this the local computer" check (plain http on loopback) then
     answers no, the Codex callback port is never learned from this port (core/middleware.py
     remember_loopback_port wants plain http), and the Origin checks that compare with `request.base_url`
     (routes/auth_routes.py _from_the_app, routes/phone_app_routes.py _from_this_app) see https;
  5. drops every forwarded header (X-Forwarded-*, Forwarded, X-Real-IP): Cloudflare appends to a value the
     caller sent, so none of it is trustworthy;
  6. keeps only `__Host-` cookies, without the prefix, so the app reads its usual names; and on the way out names
     every cookie `__Host-<name>` with `Secure`, `Path=/` and no `Domain`. A sibling address on the same domain
     (`evil.kairos-agents.com`) cannot set a `__Host-` cookie for this one, so cookie tossing is shut out, and the
     session and device cookies only ever travel over https (plan 1.7 and 2.2 item 1, unit U2);
  7. answers every response with `Cache-Control: no-store`, so Cloudflare never caches a signed-in answer such as
     a generated image (plan 2.2 item 5, unit U2);
  8. refuses a request another page started (`forged`): kairos-agents.com is not a public suffix, so a sibling
     address counts as the same site, SameSite=Lax cookies go along with its requests, and many routes take no
     body or a form. A change (any method but GET, HEAD and OPTIONS) needs `Sec-Fetch-Site: same-origin` (or
     `none`), or, from a browser that does not send it, an `Origin` equal to this address. A websocket that names
     an Origin must name this one. A paired phone or Mac signs in with its token, never a cookie, and is not
     asked; nor is the pairing claim, which uses no sign-in at all (security review, 2026-12-09);
  9. treats a session cookie of an admin account with two-step sign-in off as no sign-in at all, so turning it
     off, or being made an admin, never leaves a password-only admin session open there (plan 2.3).

10. refuses a request whose Host is not exactly one valid host name among the addresses this listener is configured to
    serve (`authorized_hosts`, security review M1), and rewrites Host to that normalised name, so every absolute URL
    and Origin check below the gate is built from the configured address and nothing a caller chose;
11. caps how many bytes a request may send, streamed bodies included, and how many requests and websockets one caller
    or the address as a whole may hold open (core/tunnel_guard.py, review M3);
12. writes its own access line, a request id, the route's template, status and duration, and nothing else: the
    default uvicorn access log is off because it prints the query string, which can carry a private capability
    (review M4).

Loopback, the Tailscale listener (core/remote_access.py) and the desktop window never pass through this layer.
"""
import asyncio
import contextlib
import ipaddress
import json
import logging
import os
import re
import secrets
import time
from typing import Optional

from core import route_access, settings as settings_store, tunnel_guard
from core.auth import SESSION_COOKIE_NAME, auth_enabled, auth_manager

logger = logging.getLogger(__name__)
access_logger = logging.getLogger("kairos.tunnel.access")

DEFAULT_PORT = 8423
TUNNEL_MARK = "kairos.via"
TUNNEL_VALUE = "tunnel"
CLIENT_HEADER = b"cf-connecting-ip"
HOST_PREFIX = "__Host-"

# Headers a caller could use to claim another address or scheme. Gone before the app sees the request.
_FORWARDED_HEADERS = {b"x-forwarded-for", b"x-forwarded-proto", b"x-forwarded-host", b"x-forwarded-port",
                      b"x-forwarded-prefix", b"forwarded", b"x-real-ip", b"true-client-ip"}
# A model's tool call carries its turn's token (core/tool_access.py); it is only ever sent from this computer.
_TOOL_TOKEN_HEADER = b"x-jarvis-tool-token"

# Top-level paths the app serves (plan 2.4: the web client, its static files, the API, generated files a signed-in
# page shows, and a custom tab's view files). Everything else is refused, the API schema pages included.
_ALLOWED_EXACT = {"/", "/sw.js", "/usage-overlay"}
_ALLOWED_PREFIXES = ("/api/", "/static/", "/generated-images/", "/generated-files/", "/custom-views/", "/tab-files/", "/s/")

# Routes the public address never serves, though they sit under an allowed prefix (core/route_access.py INTERNAL).
_REFUSED = tuple(re.compile(p) for p in route_access.INTERNAL_PATTERNS)

# The Forge runs code on this computer, so here it opens only for a browser session that confirmed its password and
# code in the last 30 minutes of Forge use (core/auth.py unlock_remote_forge; David 2026-12-13). The unlock route is
# the way in, and itself needs the recent-auth proof.
FORGE_PREFIX = "/api/forge"
FORGE_UNLOCK_PATH = "/api/forge/remote-unlock"
FORGE_LOCKED = "Confirm your password and authenticator code to use Forge from here."


def _forge_answer(path: str, method: str, cookie: Optional[bytes], headers) -> Optional[str]:
    """None: pass. "unlock": an admin's session that may confirm its password and code (the app then asks). "refuse":
    anyone else, a paired device included (they never reach the Forge here). `cookie` is what the app will read
    (_inbound_cookies); only a request that changes something keeps the unlock alive, never a background poll."""
    if path != FORGE_PREFIX and not path.startswith(FORGE_PREFIX + "/"):
        return None
    if _device_token(headers):
        return "refuse"
    session = _session_of(cookie)
    user = auth_manager.validate_session(session) if session else None
    if not user or not auth_manager.is_admin(user):
        return "refuse"
    if path == FORGE_UNLOCK_PATH:
        return None
    if auth_manager.remote_forge_unlocked(session, extend=method not in ("GET", "HEAD", "WS")):
        return None
    return "unlock"


def _session_of(cookie: Optional[bytes]) -> str:
    for part in (cookie or b"").decode("latin-1").split("; "):
        name, _, value = part.partition("=")
        if name == SESSION_COOKIE_NAME:
            return value
    return ""


async def _caller_sees_tab(app, slug: str, headers) -> bool:
    """Is this request a signed-in account's that can see the tab now: on, approved, unchanged and not another's?"""
    from core import accounts, custom_tabs, phone_devices
    if _device_token(headers):   # judged by the token alone, as the app does (core/middleware.py get_current_user)
        device = phone_devices.resolve((_header(headers, b"authorization") or "").partition(" ")[2].strip())
        user = device["username"] if device else None
    else:
        session = _session_of(_admins_need_two_step(_inbound_cookies([v for n, v in headers if n.lower() == b"cookie"])))
        user = auth_manager.validate_session(session) if session else None
    account = accounts.account_for_user(user)
    if account is None:
        return False
    with accounts.as_account(account):
        return await asyncio.to_thread(custom_tabs.active_mounted_entry, app, slug) is not None


async def _tab_may_answer(app, scope, slug: str, path: str, method: str, headers) -> bool:
    """May the tab a person made (`slug`, the one that would answer) serve this request here? Its routes carry no sign-in
    check of Kairos's own, so the class of the address is not enough (found 2026-12-23: a tab's route outside /api/, or
    under a broad account prefix, answered with nobody signed in). Two ways only, both for a signed-in account that can
    see the tab, and the tab's own checks (an admin-only route, say) still run behind this:
      - its own /api/tab-<slug>/ where the table already serves that prefix (a person's version of a tab Kairos ships);
      - with the host feature `tab_routes_remote`, an HTTP route it declared (core/phone_tab_routing.py owning_tab) that
        nobody classified, so the desktop-only and internal lists always win. Its websockets stay on this computer."""
    from core import host_features, phone_tab_routing
    known = route_access.classify(path, method)
    if known == route_access.REMOTE_ACCOUNT:
        if not path.startswith(f"/api/tab-{slug}/"):
            return False
    elif known is not None or scope.get("type") != "http" or not host_features.enabled("tab_routes_remote") \
            or phone_tab_routing.owning_tab(app, scope) != slug:
        return False
    return await _caller_sees_tab(app, slug, headers)


_SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}
# Routes that sign in with no cookie at all: the pairing claim, and another computer's Kairos signing in with the
# account's password. Neither can be forged by another page, and the second is sent by the desktop app itself, which
# names no Origin (security review M5).
_NO_COOKIE_PATHS = ("/api/phone/pair/claim", "/api/phone/desktop/sign-in")
# Another Kairos calling a share's /s/a/ routes (core/share_store.py): a token or key in the body or an Authorization
# header, never a cookie, and each handler refuses a body that is not JSON, which no form another page posts can be.
_NO_COOKIE_PREFIXES = ("/s/a/",)


def _header(headers, wanted: bytes) -> Optional[str]:
    for name, value in headers:
        if name.lower() == wanted:
            return value.decode("latin-1")
    return None


def _device_token(headers) -> bool:
    """A paired phone's or Mac's token (core/phone_devices.py): such a request is signed in by the header, which no
    other page can add, never by a cookie."""
    value = _header(headers, b"authorization") or ""
    scheme, _, token = value.partition(" ")
    return scheme.lower() == "bearer" and token.strip().startswith("kph_")


def forged(scope, headers) -> bool:
    """Did another page (a sibling address included) start this request? See the module's docstring, item 8."""
    if _device_token(headers):
        return False
    host = _header(headers, b"host")
    origin = _header(headers, b"origin")
    own = f"https://{host}" if host else None
    if scope.get("type") == "websocket":
        return origin is not None and origin.rstrip("/") != own
    if (scope.get("method") or "GET").upper() in _SAFE_METHODS or scope.get("path") in _NO_COOKIE_PATHS or (scope.get("path") or "").startswith(_NO_COOKIE_PREFIXES):
        return False
    site = _header(headers, b"sec-fetch-site")
    if site is not None:
        return site.strip().lower() not in ("same-origin", "none")
    return origin is None or origin.rstrip("/") != own


def _shown(path: str) -> str:
    """A path for the log: its shape only (core/tunnel_guard.py log_path), so an id, a credential or a token in the address
    never reaches a log, and nothing a caller could inject."""
    return tunnel_guard.log_path(path)


# -- the addresses this listener serves (security review M1) ---------------------------------------------------------

_hosts_cache: tuple = (None, frozenset())   # (state file signature, hosts)


def authorized_hosts() -> frozenset:
    """The host names the public address answers to: this install's configured address (core/remote_address.py), or,
    for a tunnel made by hand, the address the owner entered. Empty when none is configured or the state can't be
    read, and then every request is refused: an address nobody configured is not one to serve."""
    global _hosts_cache
    try:
        from core import remote_address
        stat = os.stat(remote_address.STATE_FILE)
        signature = (stat.st_mtime_ns, stat.st_size)
        if _hosts_cache[0] == signature:
            return _hosts_cache[1]
        host = tunnel_guard.normalize_host(remote_address._load().get("hostname"))
        found = frozenset({host}) if host else frozenset()
        _hosts_cache = (signature, found)
        return found
    except Exception:  # noqa: BLE001 - no file, or one that can't be read: nothing is authorized
        return frozenset()


def public_origin(scope) -> Optional[str]:
    """This address's own origin, built from the configured host and not from a header, for a request that came in
    through the public address; None for any other request."""
    if not is_tunnel(scope):
        return None
    host = scope.get("kairos.host")
    return f"https://{host}" if host else None


def is_tunnel(scope) -> bool:
    """Did this request come in through the public address? For routes that act differently there."""
    return isinstance(scope, dict) and scope.get(TUNNEL_MARK) == TUNNEL_VALUE


def accounts_ready() -> bool:
    """The gate the public address needs on every request: accounts on, and at least one account."""
    return auth_enabled() and auth_manager.has_any_users()


def refused_path(path: str) -> bool:
    if path in _ALLOWED_EXACT or route_access.is_page_address(path):
        # Page addresses (/chats/<id>, /settings ...) answer with the app page, as "/" does (routes plan 2026-12-09).
        return False
    if not path.startswith(_ALLOWED_PREFIXES):
        return True
    return any(pattern.fullmatch(path) for pattern in _REFUSED)


def _client_address(headers) -> Optional[str]:
    """The caller's address from the one CF-Connecting-IP header, normalised; None when absent, repeated or not an
    address. A loopback or unspecified address is refused too: Cloudflare never sends one, and a tunnel caller must
    never look like this computer to the loopback checks (routes/tool_routes.py, routes/auth_routes.py and more)."""
    values = [value for name, value in headers if name.lower() == CLIENT_HEADER]
    if len(values) != 1:
        return None
    try:
        address = ipaddress.ip_address(values[0].decode("latin-1").strip())
    except ValueError:
        return None
    mapped = getattr(address, "ipv4_mapped", None)
    if address.is_loopback or address.is_unspecified or (mapped is not None and (mapped.is_loopback or mapped.is_unspecified)):
        return None
    return str(address)


_COOKIE_NAME = re.compile(r"[A-Za-z0-9_-]+")
_COOKIE_VALUE = re.compile(r"[\x21\x23-\x2B\x2D-\x3A\x3C-\x5B\x5D-\x7E]*")   # RFC 6265 cookie-octet


def _inbound_cookies(values: list) -> Optional[bytes]:
    """Only __Host- cookies survive, with the prefix taken off; None when none are left. Parsed once, the way the app
    parses them (Starlette's cookie_parser: trimmed, unquoted, the last of a name wins), and rebuilt from plain names
    and values only, so the app reads exactly the cookies the gate judged (security review 2026-12-13: a quoted or
    space-padded duplicate used to read one way here and another way in the app)."""
    from starlette.requests import cookie_parser
    parsed: dict = {}
    for value in values:
        parsed.update(cookie_parser(value.decode("latin-1")))
    kept = {name[len(HOST_PREFIX):]: value for name, value in parsed.items()
            if name.startswith(HOST_PREFIX) and _COOKIE_NAME.fullmatch(name[len(HOST_PREFIX):])
            and _COOKIE_VALUE.fullmatch(value)}
    return "; ".join(f"{name}={value}" for name, value in kept.items()).encode("latin-1") if kept else None


def _admins_need_two_step(cookie: Optional[bytes]) -> Optional[bytes]:
    """Drops the session cookie when it is an admin's whose two-step sign-in is off (module docstring, item 9)."""
    if cookie is None:
        return None
    parts = [p for p in cookie.decode("latin-1").split("; ") if p]
    kept = []
    for part in parts:
        name, _, value = part.partition("=")
        if name == SESSION_COOKIE_NAME:
            user = auth_manager.validate_session(value)
            if user and auth_manager.is_admin(user) and not auth_manager.totp_enabled(user):
                continue
        kept.append(part)
    return "; ".join(kept).encode("latin-1") if kept else None


def _outbound_cookie(value: bytes) -> bytes:
    """One Set-Cookie made host-only: __Host-<name>, Secure, Path=/, no Domain. Browsers refuse a __Host- cookie
    without those, and refuse one set by any other host."""
    parts = value.decode("latin-1").split(";")
    name, sep, rest = parts[0].strip().partition("=")
    if not name.startswith(HOST_PREFIX):
        name = HOST_PREFIX + name
    attributes = []
    for attribute in parts[1:]:
        key = attribute.strip().split("=", 1)[0].strip().lower()
        if key in ("domain", "path", "secure") or not key:
            continue
        attributes.append(attribute.strip())
    return "; ".join([f"{name}={rest}", *attributes, "Path=/", "Secure"]).encode("latin-1")


_http_open = tunnel_guard.Occupancy(tunnel_guard.MAX_HTTP_PER_ADDRESS, tunnel_guard.MAX_HTTP_TOTAL)
_sockets_open = tunnel_guard.Occupancy(tunnel_guard.MAX_SOCKETS_PER_ADDRESS, tunnel_guard.MAX_SOCKETS_TOTAL)
_BODY_TOO_BIG = "That request is larger than the public address accepts."


class TunnelGate:
    """The ASGI layer in front of the app on the tunnel listener. See the module's docstring. `hosts` is the set of
    host names it serves (or a function that answers it); by default the installation's configured address."""

    def __init__(self, app, hosts=None):
        self.app = app
        self._hosts = hosts

    def _authorized(self) -> frozenset:
        hosts = self._hosts() if callable(self._hosts) else (authorized_hosts() if self._hosts is None else self._hosts)
        return frozenset(tunnel_guard.normalize_host(h) for h in hosts if tunnel_guard.normalize_host(h))

    async def __call__(self, scope, receive, send):
        kind = scope.get("type")
        if kind not in ("http", "websocket"):
            return await self.app(scope, receive, send)
        started = time.monotonic()
        request_id = secrets.token_hex(8)
        path = scope.get("path") or ""
        method = "WS" if kind == "websocket" else (scope.get("method") or "GET")
        outcome = {"status": None}

        def note(status, address="-", route=None, why=""):
            """The one access line: no query string, no raw path (security review M4)."""
            access_logger.info("tunnel req=%s %s %s -> %s %dms from=%s%s", request_id, method,
                               tunnel_guard.log_path(path, route), status if status is not None else "-",
                               int((time.monotonic() - started) * 1000), address, f" ({why})" if why else "")

        async def refuse(status, detail, address="-", why="", extra=None):
            outcome["status"] = status
            note(status, address, why=why)
            return await self._refuse(scope, send, status, detail, request_id, extra)

        if not accounts_ready():
            return await refuse(503, "The public address needs accounts on, with an account.", why="accounts off")
        headers = list(scope.get("headers") or [])
        host = tunnel_guard.single_host(headers)
        if host is None or host not in self._authorized():
            # One valid Host that this install serves, or nothing (review M1). The value is not echoed.
            logger.warning("remote_tunnel: refused a request for a host this address does not serve")
            return await refuse(421, "This address does not serve that host.", why="host")
        address = _client_address(headers)
        if address is None:
            logger.warning("remote_tunnel: refused %s without a usable CF-Connecting-IP", _shown(path))
            return await refuse(403, "forbidden", why="no client address")
        if any(name.lower() == _TOOL_TOKEN_HEADER for name, _ in headers):
            logger.warning("remote_tunnel: refused a tool token from %s", address)
            return await refuse(403, "forbidden", address, "tool token")
        if refused_path(path):
            logger.info("remote_tunnel: refused %s from %s", _shown(path), address)
            return await refuse(404, "Not Found", address, "refused path")
        from core import phone_tab_routing
        tab = phone_tab_routing.user_tab_answering(self.app, scope)
        if not (route_access.allowed_on_tunnel(path, method) if tab is None
                else await _tab_may_answer(self.app, scope, tab, path, method, headers)):
            # Desktop only, or a route nobody classified (core/route_access.py): never served here.
            logger.warning("remote_tunnel: refused desktop-only %s %s from %s", method, _shown(path), address)
            return await refuse(403, route_access.DESKTOP_ONLY_MESSAGE, address, "desktop only")
        # The Host header the app sees is the configured name, so every URL and Origin comparison below the gate
        # starts from the configured address (review M1).
        headers = [(name, host.encode("ascii") if name.lower() == b"host" else value) for name, value in headers]
        if forged(scope, headers):
            logger.warning("remote_tunnel: refused a request another page started, %s from %s", _shown(path), address)
            return await refuse(403, "This request must come from the Kairos app.", address, "forged")
        signed_in = _admins_need_two_step(_inbound_cookies([value for name, value in headers if name.lower() == b"cookie"]))
        forge = _forge_answer(path, "WS" if kind == "websocket" else method, signed_in, headers)
        if forge == "refuse":
            return await refuse(403, route_access.DESKTOP_ONLY_MESSAGE, address, "forge refused")
        if forge == "unlock":
            return await refuse(403, FORGE_LOCKED, address, "forge locked", {b"x-kairos-locked": b"forge"})
        limit = tunnel_guard.body_limit(method, path)
        declared = tunnel_guard.declared_length(headers) if kind == "http" else None
        if declared is not None and (declared < 0 or declared > limit):
            return await refuse(413, _BODY_TOO_BIG, address, "declared size")
        place = (_sockets_open if kind == "websocket" else _http_open).enter(address)
        if place is None:
            logger.warning("remote_tunnel: too many open requests from %s", address)
            return await refuse(503, "Too many requests at once. Try again in a moment.", address, "busy", {b"retry-after": b"2"})
        try:
            cookies = [value for name, value in headers if name.lower() == b"cookie"]
            kept = [(name, value) for name, value in headers
                    if name.lower() not in _FORWARDED_HEADERS and name.lower() != b"cookie"]
            cookie = _admins_need_two_step(_inbound_cookies(cookies))
            if cookie is not None:
                kept.append((b"cookie", cookie))
            inner = dict(scope)
            inner["headers"] = kept
            inner["client"] = (address, 0)
            inner["scheme"] = "wss" if kind == "websocket" else "https"
            inner[TUNNEL_MARK] = TUNNEL_VALUE
            inner["kairos.host"] = host
            inner["kairos.request_id"] = request_id
            counter = tunnel_guard.BodyCounter(limit)
            state = {"replaced": False, "answered": False, "started": False}

            async def counted_receive():
                if counter.over:
                    return {"type": "http.disconnect"}
                message = await receive()
                if message.get("type") == "http.request" and not counter.add(message.get("body")):
                    return {"type": "http.disconnect"}   # the route stops reading; the answer below is 413
                return message

            async def tunnel_send(message):
                kind_ = message.get("type")
                if counter.over and kind == "http" and (state["replaced"] or not state["started"]):
                    # The sender went past its limit: whatever the route answers is replaced by one 413.
                    if kind_ == "http.response.start" and not state["answered"]:
                        state["answered"] = state["replaced"] = True
                        outcome["status"] = 413
                        body = json.dumps({"detail": _BODY_TOO_BIG}).encode("utf-8")
                        state["body"] = body
                        await send({"type": "http.response.start", "status": 413, "headers": [
                            (b"content-type", b"application/json"), (b"content-length", str(len(body)).encode()),
                            (b"cache-control", b"no-store"), (b"x-content-type-options", b"nosniff"),
                            (b"connection", b"close"), (b"x-request-id", request_id.encode())]})
                    elif kind_ == "http.response.body" and state["replaced"] and state.get("body") is not None:
                        body, state["body"] = state["body"], None
                        await send({"type": "http.response.body", "body": body})
                    return
                if kind_ in ("http.response.start", "websocket.http.response.start"):
                    state["started"] = True
                    outcome["status"] = message.get("status")
                    out = []
                    for name, value in message.get("headers") or []:
                        lower = name.lower()
                        if lower in (b"cache-control", b"x-request-id"):
                            continue
                        out.append((name, _outbound_cookie(value) if lower == b"set-cookie" else value))
                    out.append((b"cache-control", b"no-store"))
                    out.append((b"x-request-id", request_id.encode()))
                    message = {**message, "headers": out}
                elif kind_ == "websocket.accept":
                    outcome["status"] = 101
                    if message.get("headers"):
                        message = {**message, "headers": [
                            (name, _outbound_cookie(value) if name.lower() == b"set-cookie" else value)
                            for name, value in message["headers"]]}
                await send(message)

            try:
                await self.app(inner, counted_receive if kind == "http" else receive, tunnel_send)
            except Exception:
                if not counter.over:
                    raise
                # The route failed because its body stopped at the limit; the 413 above is the answer.
            if counter.over and kind == "http" and not state["answered"] and not state["started"]:
                await tunnel_send({"type": "http.response.start", "status": 413, "headers": []})
                await tunnel_send({"type": "http.response.body", "body": b""})
            note(outcome["status"], address, inner.get("route") and getattr(inner.get("route"), "path", None))
        finally:
            (_sockets_open if kind == "websocket" else _http_open).leave(place)

    @staticmethod
    async def _refuse(scope, send, status, detail, request_id=None, extra=None):
        if scope.get("type") == "websocket":
            # Closing before accepting is answered 403 by the server.
            await send({"type": "websocket.close", "code": 1008})
            return
        body = json.dumps({"detail": detail}).encode("utf-8")
        headers = [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode()),
                   (b"cache-control", b"no-store"), (b"x-content-type-options", b"nosniff")]
        if request_id:
            headers.append((b"x-request-id", request_id.encode()))
        headers.extend((extra or {}).items())
        await send({"type": "http.response.start", "status": status, "headers": headers})
        await send({"type": "http.response.body", "body": body})


# -- the listener --------------------------------------------------------------------------------------------------

_server = None
_server_task: Optional[asyncio.Task] = None
_port: Optional[int] = None
_start_lock: Optional[tuple] = None  # (event loop, its lock)


def is_running() -> bool:
    return _server_task is not None and not _server_task.done()


def bound_port() -> Optional[int]:
    return _port if is_running() else None


def start_refusal() -> Optional[str]:
    """Why the public address may not be turned on now, or None. Accounts on with an account (plan 2.1), and every
    admin account has two-step sign-in on (plan 2.3, decision 6)."""
    if not accounts_ready():
        return "Create an account first: the public address can't be turned on without a login."
    missing = auth_manager.admins_without_two_factor()
    if missing:
        return ("Every admin account needs two-step sign-in before the public address can be turned on. "
                f"Not yet on for: {', '.join(sorted(missing))}.")
    return None


async def start(port: Optional[int] = None, app=None) -> dict:
    """Bring up the tunnel listener on 127.0.0.1. Answers {"ok": True, "port"} or {"ok": False, "error"}. Safe to
    call when already running. Nothing in the app calls this yet (unit U6 will, after cloudflared)."""
    global _start_lock
    loop = asyncio.get_running_loop()
    if _start_lock is None or _start_lock[0] is not loop:
        _start_lock = (loop, asyncio.Lock())
    async with _start_lock[1]:  # a second call waits for the first, then finds it running
        return await _start(port, app)


async def _serve(server) -> None:
    """uvicorn ends a failed start with sys.exit(); raised in a task, that SystemExit would leave the event loop and
    stop the whole backend. Here it is only this listener's failure."""
    try:
        await server.serve()
    except SystemExit as exc:
        raise RuntimeError(f"the listener exited ({exc.code})") from None


async def _start(port, app) -> dict:
    global _server, _server_task, _port
    if is_running():
        return {"ok": True, "port": _port}
    refusal = start_refusal()
    if refusal:
        return {"ok": False, "error": refusal}
    port = int(port or settings_store.get_setting("remote_tunnel_port") or DEFAULT_PORT)
    # Checked here because uvicorn calls sys.exit() on a failed bind, which would unwind the shared event loop
    # (core/remote_access.py _start_listener says the same).
    from core.remote_access import _port_available
    available, bind_error = _port_available("127.0.0.1", port)
    if not available:
        return {"ok": False, "error": f"Port {port} is already in use on this machine. ({bind_error})"}

    import uvicorn
    if app is None:
        from app import app as fastapi_app
        app = fastapi_app
    config = uvicorn.Config(
        TunnelGate(app),
        host="127.0.0.1",
        port=port,
        # Only CF-Connecting-IP is trusted, and only because the request reached this port.
        proxy_headers=False,
        log_level="info",
        # uvicorn's own access line prints the query string, which can carry a private capability (a webhook address,
        # a render credential). TunnelGate writes its own, with the route's shape only (security review M4).
        access_log=False,
        # Shares the running event loop; uvicorn must not install signal handlers or run the app's lifespan.
        lifespan="off",
    )
    server = uvicorn.Server(config)
    # serve() saves the process's Ctrl+C and terminate handlers, installs its own and puts the saved ones back when
    # it ends. With two in-process listeners stopping out of order, the backend could be left with a dead
    # listener's handler and ignore a terminate. This listener leaves the handlers alone.
    server.capture_signals = contextlib.nullcontext
    _server, _server_task = server, asyncio.create_task(_serve(server))
    for _ in range(50):
        if server.started or _server_task.done():
            break
        await asyncio.sleep(0.05)
    if _server_task.done() or not server.started:
        try:
            exc = _server_task.exception() if _server_task.done() else None
        except BaseException as e:  # noqa: BLE001 - uvicorn exits through SystemExit
            exc = e
        await stop()
        return {"ok": False, "error": f"Couldn't start the public address listener on port {port}: {exc or 'startup failed'}"}
    _port = port
    logger.info("remote_tunnel: listening on 127.0.0.1:%s", port)
    return {"ok": True, "port": port}


async def stop() -> None:
    global _server, _server_task, _port
    if _server is not None:
        _server.should_exit = True
    if _server_task is not None:
        try:
            await asyncio.wait_for(_server_task, timeout=10)
        except (asyncio.TimeoutError, asyncio.CancelledError):
            _server_task.cancel()
        except BaseException:  # noqa: BLE001 - a failed start ends in SystemExit
            logger.exception("remote_tunnel: error stopping the listener")
    _server = _server_task = _port = None
