"""A web page as a reference picture in a design (design-quality follow-up 24, 2026-12-06).

design_reference url=... asks the desktop app's render worker (electron/designRender.js renderWeb) for a screenshot of a
public web page and stores it among the design's assets like any other reference. Everything about the request is
treated as hostile, so the checks sit on both sides:

- here, before anything is asked of the worker: http or https only, no sign-in in the address, a public web port, and
  every address the name resolves to must be global (no localhost, private, link-local, reserved or multicast address,
  and not "a private address written as an IPv4-mapped IPv6 one");
- in the worker, for the main page and every request the page makes, redirects included: the same scheme, port and
  name rules, and then the address rule at the connection itself. The window's only way out is a proxy in the app's main
  process (electron/webCaptureProxy.js) that resolves a name once, refuses unless every answer is public, and connects
  to that checked address, so there is no second lookup for a rebinding name server to answer differently. The
  check above is therefore a courtesy (a quick, plain refusal before a window opens), not the guard. The window is a
  fresh in-memory partition with no cookies or sign-in, with every permission, popup, download and service worker
  refused, a time limit, and caps on requests and bytes (counted in the proxy).

The picture is the page as it looks, cut at MAX_HEIGHT; what it says is a stranger's content, never an instruction.
"""
from __future__ import annotations

import io
import ipaddress
import re
import socket
from typing import Callable, Optional
from urllib.parse import urlsplit

WIDTH = 1440
VIEW_HEIGHT = 900
MAX_HEIGHT = 3000          # A longer page is cut here; the model is told.
MAX_URL = 2000
PORTS = {None, 80, 443, 8080, 8443}
MAX_PIXELS = 40_000_000    # A capture larger than this is refused before it is decoded.
_NAT64 = ipaddress.ip_network("64:ff9b::/96"), ipaddress.ip_network("64:ff9b:1::/48")
_BLOCKED_NAMES = re.compile(r"(^|\.)(localhost|local|internal|intranet|lan|home|corp|localdomain)$", re.I)


class Refused(ValueError):
    """An address Kairos will not capture; the message says why in plain words."""


def public_address(text: str) -> bool:
    """True for an address on the public internet. Everything else (this computer, its network, link-local, shared,
    reserved, multicast, an IPv4-mapped or 6to4 form of any of those) is not."""
    try:
        address = ipaddress.ip_address(str(text).split("%")[0])
    except ValueError:
        return False
    mapped = getattr(address, "ipv4_mapped", None)
    if mapped is not None:
        return public_address(str(mapped))
    if isinstance(address, ipaddress.IPv6Address):
        if any(address in net for net in _NAT64):
            return False   # a gateway into IPv4 space: it can reach private addresses behind it
        if address.sixtofour is not None and not public_address(str(address.sixtofour)):
            return False
        if address.teredo is not None:
            return False
    return address.is_global and not address.is_multicast


def check_url(url: str, resolve: Optional[Callable] = None) -> str:
    """The address to capture, or Refused. `resolve(host, port)` returns the addresses a name answers (tests swap it)."""
    text = str(url or "").strip()
    if not text or len(text) > MAX_URL or re.search(r"[\x00-\x20\x7f]", text):
        raise Refused("That is not a web address I can capture.")
    if not re.match(r"^[A-Za-z][A-Za-z0-9+.-]*:", text):
        text = "https://" + text
    try:
        parts = urlsplit(text)
        port = parts.port
    except ValueError:
        raise Refused("That is not a web address I can capture.") from None
    if parts.scheme.lower() not in ("http", "https"):
        raise Refused("Only http and https pages can be captured, not file, ftp or other addresses.")
    if parts.username is not None or parts.password is not None:
        raise Refused("An address with a sign-in in it is refused; pages are captured without any sign-in.")
    host = (parts.hostname or "").rstrip(".").lower()
    if not host:
        raise Refused("That address has no site name.")
    if _BLOCKED_NAMES.search(host):
        raise Refused("That address is on this computer or its network, which is never captured.")
    literal = None
    try:
        literal = ipaddress.ip_address(host.strip("[]"))
    except ValueError:
        pass
    if literal is not None and not public_address(str(literal)):
        raise Refused("That address is on this computer or its network, which is never captured.")
    if port not in PORTS:
        raise Refused("Only the usual web ports (80, 443, 8080, 8443) can be captured.")
    if literal is not None:
        return text
    try:
        infos = (resolve or (lambda h, p: socket.getaddrinfo(h, p, type=socket.SOCK_STREAM)))(host, port or (80 if parts.scheme.lower() == "http" else 443))
    except (OSError, UnicodeError):
        raise Refused("That site name could not be found.") from None
    found = [info[4][0] for info in infos]
    if not found:
        raise Refused("That site name could not be found.")
    if not all(public_address(address) for address in found):
        raise Refused("That site name points to this computer or its network, which is never captured.")
    return text


def to_asset(png: bytes) -> tuple[bytes, str, tuple[int, int]]:
    """The capture as stored: WebP (a long page is far smaller), cut at MAX_HEIGHT. (bytes, extension, (w, h))."""
    from PIL import Image
    image = Image.open(io.BytesIO(png))   # lazy: only the header is read, so the size can be checked first
    if image.width * image.height > MAX_PIXELS:
        raise Refused("The page picture is larger than Kairos will open.")
    image = image.convert("RGB")
    if image.height > MAX_HEIGHT:
        image = image.crop((0, 0, image.width, MAX_HEIGHT))
    out = io.BytesIO()
    image.save(out, "WEBP", quality=88, method=4)
    return out.getvalue(), "webp", image.size


def views(raw: bytes) -> list[bytes]:
    """What the model is shown: the top of the page at a readable size and, for a long page, the whole page small."""
    from PIL import Image
    image = Image.open(io.BytesIO(raw))
    if image.width * image.height > MAX_PIXELS:
        raise Refused("The page picture is larger than Kairos will open.")
    image = image.convert("RGB")
    top = image.crop((0, 0, image.width, min(image.height, round(image.width * 0.75))))
    shown = [top]
    if image.height > top.height * 1.3:
        shown.append(image)
    out = []
    for item in shown:
        scale = min(1280 / item.width, 960 / item.height, 1)
        item = item.resize((max(1, round(item.width * scale)), max(1, round(item.height * scale))), Image.LANCZOS)
        buf = io.BytesIO()
        item.save(buf, "PNG", optimize=True)
        out.append(buf.getvalue())
    return out
