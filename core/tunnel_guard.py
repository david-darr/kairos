"""The public address's resource and log guards (security review M1, M3 and M4, 2026-12-12): small, pure helpers that
core/remote_tunnel.py's TunnelGate puts in front of the app.

- Host: exactly one Host header, normalised, compared with the configured address (`normalize_host`).
- Bodies: an outer limit on how many bytes a request may send, streamed bodies included, with a larger allowance
  only for the few routes that take speech or a document (`body_limit`, `BodyCounter`). Nothing here reads a body
  that the route has not asked for; it only counts the bytes the route reads, and refuses a declared size up front.
- Concurrency: how many requests and websockets one caller, and the address as a whole, may have open at once
  (`Occupancy`).
- Logs: the route's template, never the raw path or a query string (`log_path`).
"""
import ipaddress
import re
import threading
from typing import Optional

MIB = 1024 * 1024

# -- the Host header -----------------------------------------------------------------------------------------------

_LABEL = re.compile(r"[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?")


def normalize_host(value: Optional[str]) -> Optional[str]:
    """A Host header value as a bare lower-case host name, or None when it is not a plain host name. A trailing dot
    and the default https port are dropped; any other port, user information, path, space or control character
    makes it None. An address in place of a name is not a host name either."""
    if not isinstance(value, str):
        return None
    host = value.strip().lower()
    if host.endswith(":443"):
        host = host[:-4]
    host = host.rstrip(".")
    if not host or len(host) > 253 or "." not in host:
        return None
    labels = host.split(".")
    if not all(_LABEL.fullmatch(label) for label in labels):
        return None
    try:
        ipaddress.ip_address(host)
        return None
    except ValueError:
        return host


def single_host(headers) -> Optional[str]:
    """The one valid Host header's normalised value, or None when there are none, several, or it is not a host name."""
    values = [value for name, value in headers if name.lower() == b"host"]
    if len(values) != 1:
        return None
    try:
        return normalize_host(values[0].decode("ascii"))
    except UnicodeDecodeError:
        return None


# -- body size -----------------------------------------------------------------------------------------------------

DEFAULT_BODY_LIMIT = 4 * MIB   # an ordinary JSON request: a chat message with its pasted text, a settings change

# (method, path pattern, bytes). The first match wins; each is the route's own cap plus room for the form framing.
# Speech and documents are the only routes that take more than JSON.
_UPLOADS = (
    ("POST", r"/s/a/(request-code|verify-code|edit|leave)", 1 * MIB),            # a share's JSON: a code, or one edit (300 KB)
    ("POST", r"/api/speech/(transcribe|turn|partial)", 26 * MIB),                # speech.MAX_AUDIO_BYTES, 25 MiB
    ("POST", r"/api/chat/attachments", 26 * MIB),                                # chat_routes._MAX_ATTACHMENT_BYTES
    ("POST", r"/api/google/drive/upload", 64 * MIB),                             # a file for Drive (google.MAX_DOWNLOAD)
    ("POST", r"/api/documents/import", 16 * MIB),                                # a document's text
    ("POST|PUT", r"/api/agents/(avatar-drafts|[^/]+/avatar-image)", 11 * MIB),   # bot_avatar_service.MAX_UPLOAD_BYTES, 10 MiB
    ("POST", r"/api/design-systems/drafts", 201 * MIB),                          # 8 reference files of 25 MiB each
    ("POST", r"/api/videos/[^/]+/assets", 256 * MIB),                            # an image, a sound or a video clip
)
_UPLOAD_RULES = tuple((frozenset(methods.split("|")), re.compile(pattern), limit) for methods, pattern, limit in _UPLOADS)

# Webhooks are public and unauthenticated: the small allowance, whatever the route would take with a sign-in.
_WEBHOOK = re.compile(r"/api/(bot-webhooks/in/.*|connectors/[^/]+/webhook|triggers/[^/]+)")
WEBHOOK_BODY_LIMIT = 2 * MIB


def body_limit(method: str, path: str) -> int:
    """How many body bytes this request may send."""
    method = (method or "GET").upper()
    if _WEBHOOK.fullmatch(path or ""):
        return WEBHOOK_BODY_LIMIT
    for methods, pattern, limit in _UPLOAD_RULES:
        if method in methods and pattern.fullmatch(path or ""):
            return limit
    return DEFAULT_BODY_LIMIT


def declared_length(headers) -> Optional[int]:
    """The Content-Length, or None when there is none. -1 for one that is not a plain number (refused by the caller)."""
    values = [value for name, value in headers if name.lower() == b"content-length"]
    if not values:
        return None
    if len(values) != 1:
        return -1
    text = values[0].decode("latin-1").strip()
    return int(text) if text.isdigit() and len(text) < 16 else -1


class BodyCounter:
    """Counts the bytes a route reads from the request body. `over` becomes true the moment the total passes the
    limit; the caller then ends the read (the route sees a disconnect) and answers 413."""

    def __init__(self, limit: int) -> None:
        self.limit, self.total, self.over = limit, 0, False

    def add(self, chunk: bytes) -> bool:
        self.total += len(chunk or b"")
        if self.total > self.limit:
            self.over = True
        return not self.over


# -- how many at once ----------------------------------------------------------------------------------------------

MAX_HTTP_PER_ADDRESS = 64
MAX_HTTP_TOTAL = 256
MAX_SOCKETS_PER_ADDRESS = 32
MAX_SOCKETS_TOTAL = 128


class Occupancy:
    """Open requests and websockets, per caller address and in all. `enter` answers a token, or None when the caller
    or the address as a whole is at its limit; `leave` gives the place back."""

    def __init__(self, per_address=MAX_HTTP_PER_ADDRESS, total=MAX_HTTP_TOTAL) -> None:
        self.per_address, self.total = per_address, total
        self._lock = threading.Lock()
        self._by_address: dict[str, int] = {}
        self._open = 0

    def enter(self, address: str) -> Optional[str]:
        with self._lock:
            if self._open >= self.total or self._by_address.get(address, 0) >= self.per_address:
                return None
            self._open += 1
            self._by_address[address] = self._by_address.get(address, 0) + 1
            return address

    def leave(self, token: Optional[str]) -> None:
        if token is None:
            return
        with self._lock:
            self._open = max(0, self._open - 1)
            left = self._by_address.get(token, 0) - 1
            if left > 0:
                self._by_address[token] = left
            else:
                self._by_address.pop(token, None)

    @property
    def open(self) -> int:
        return self._open


# -- what a log may say about a request ------------------------------------------------------------------------------

_WORD = re.compile(r"[a-z][a-z_-]{0,23}")


def log_path(path: str, template: Optional[str] = None) -> str:
    """The route as a log line may name it. The route's own template when the router found one (`/api/sessions/{id}`);
    otherwise the path with every segment that is not a plain lower-case word replaced by `{}`, so an id, a webhook
    credential, a file name or a token in the address never reaches a log. No query string is ever passed in."""
    if template and template.startswith("/"):
        return template[:200]
    parts = (path or "").split("?", 1)[0].split("/")
    kept = [part if (part == "" or _WORD.fullmatch(part)) else "{}" for part in parts]
    return "/".join(kept)[:200] or "/"


async def read_limited(request, limit: int) -> Optional[bytes]:
    """A request's body read as a bounded stream: None as soon as it is larger than `limit` (a declared length over it is
    refused before a byte is read, and the bytes counted never pass `limit`), never the whole body first."""
    declared = request.headers.get("content-length")
    if declared is not None and (not declared.strip().isdigit() or int(declared) > limit):
        return None
    chunks, total = [], 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > limit:
            return None
        chunks.append(chunk)
    return b"".join(chunks)
