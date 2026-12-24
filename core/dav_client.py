"""Minimal CalDAV/CardDAV client — David's ask 2026-08-31 (add Calendar and
Contacts to Settings > Integrations, after initially scoping them out for
lack of any WebDAV support). No new dependency: uses httpx (already a
requirement) for the WebDAV requests and a small hand-rolled RFC 5545/6350
parser rather than pulling in `caldav`/`vobject`/`icalendar`.

Scope, stated plainly rather than silently: this does PROPFIND (Depth: 1) to
list resource hrefs in a calendar/address-book collection, then GETs and
parses each one. That's real WebDAV, not a fake stub — but it's simpler than
a full calendar-query REPORT with server-side date filtering, so a very
large remote collection fetches everything rather than a filtered range.
Read-only, one-way sync (remote -> JARVIS) — no writeback, matching the
"deliberately out of this pass" scoping already stated for two-way CalDAV in
services/calendar_service.py.
"""
import asyncio
import logging
import re
from datetime import datetime, timezone
from typing import Optional
from urllib.parse import urljoin, urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx2

logger = logging.getLogger(__name__)

# Network limits (security review H8, 2026-12-11). A calendar or address-book server is somebody else's computer:
# what it sends back is bounded in size, number of resources and total time, so a hostile or broken one cannot
# fill memory or keep a sync running for ever.
TIMEOUT_SECONDS = 30                 # one request
TOTAL_SECONDS = 120                  # a whole sync
MAX_RESOURCE_BYTES = 2 * 1024 * 1024         # one .ics or .vcf
MAX_LISTING_BYTES = 8 * 1024 * 1024          # the PROPFIND answer
MAX_FEED_BYTES = 10 * 1024 * 1024            # a whole iCal feed
MAX_TOTAL_BYTES = 40 * 1024 * 1024           # everything one sync downloads
MAX_RESOURCES = 500                          # resources fetched from one collection
MAX_REDIRECTS = 3

_REDIRECTS = (301, 302, 303, 307, 308)
_LOCAL_SUFFIXES = (".local", ".lan", ".home.arpa", ".internal", ".localdomain")

_PROPFIND_BODY = """<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:">
  <d:prop><d:resourcetype/><d:getcontenttype/></d:prop>
</d:propfind>"""

_HREF_RE = re.compile(r"<[a-zA-Z0-9]*:?href>([^<]+)</[a-zA-Z0-9]*:?href>", re.IGNORECASE)


class DavError(Exception):
    """A sync that failed, with a message that is safe to show: it never carries the server's own words, an address
    or the text of a network error (those go to the log)."""

    def __init__(self, public: str, fatal: bool = False):
        super().__init__(public)
        self.public = public
        self.fatal = fatal   # the whole sync should stop (sign-in refused, server unreachable), not skip one item


def public_error(exc: BaseException) -> str:
    """What to tell the person about a failed sync. Only our own messages and fixed words; never `str(exc)` of a
    network error, which can name internal addresses."""
    if isinstance(exc, DavError):
        return exc.public
    if isinstance(exc, KeyError):
        return "That integration was not found."
    if isinstance(exc, (httpx2.TimeoutException, asyncio.TimeoutError, TimeoutError)):
        return "The server took too long to answer."
    if isinstance(exc, httpx2.HTTPError) or isinstance(exc, OSError):
        return "Couldn't reach that server."
    return "The sync failed. Check the address and sign-in, then try again."


def _origin(url: str) -> tuple:
    parts = urlsplit(url)
    port = parts.port or (443 if parts.scheme == "https" else 80)
    return (parts.scheme, (parts.hostname or "").lower(), port)


def _local_name(host: str) -> bool:
    from core import integrations
    if integrations._private_address(host):
        return True
    host = host.lower().rstrip(".")
    return host == "localhost" or host.endswith(".localhost") or "." not in host or host.endswith(_LOCAL_SUFFIXES)


def check_url(url: str) -> str:
    """The address as it will be fetched, or DavError. https is required. Plain http is only for a server on this
    computer's own network and only for an account that has machine access (core/accounts.py), the same grant that
    allows connecting there at all. webcal:// means https. Userinfo in the address is refused: the sign-in is
    sent as a separate, origin-bound credential."""
    from core import net_guard
    url = (url or "").strip()
    if url.lower().startswith("webcal://"):
        url = "https://" + url[len("webcal://"):]
    try:
        parts = urlsplit(url)
        host = parts.hostname
        parts.port  # noqa: B018 - raises ValueError for a bad port
    except ValueError:
        raise DavError("That address is not valid.") from None
    if not host or parts.scheme not in ("http", "https"):
        raise DavError("Use a full https:// address.")
    if parts.username or parts.password:
        raise DavError("Put the username and password in their own fields, not in the address.")
    if parts.scheme == "http" and (net_guard.guarded() or not _local_name(host)):
        raise DavError("Use an https:// address. Plain http is only allowed for a server on your own network, "
                       "from an account with machine access.")
    return url


def _translate(exc: BaseException) -> DavError:
    """A network failure as a DavError with fixed words. The detail goes to the log."""
    from core import net_guard
    cause = exc
    while cause is not None:
        if isinstance(cause, net_guard.RefusedAddress):
            logger.warning("dav_client: refused an address: %s", cause)
            return DavError("That address is on this computer or its network. Ask an admin to turn on machine "
                            "access for this account, or use a hosted address.", fatal=True)
        cause = cause.__cause__ or cause.__context__
    logger.warning("dav_client: request failed: %s", exc)
    return DavError(public_error(exc), fatal=True)


class _Budget:
    """What one sync may still download."""

    def __init__(self, total: int = MAX_TOTAL_BYTES):
        self.left = total


async def _fetch(client, method: str, url: str, *, auth, max_bytes: int, budget: _Budget, headers=None,
                 content=None, cross_origin_ok: bool = False) -> tuple[str, str]:
    """One bounded request. Redirects are followed by hand, at most MAX_REDIRECTS, each checked like the first
    address; the sign-in goes only to the original origin. Answers (final url, text)."""
    origin = _origin(url)
    current = url
    for _ in range(MAX_REDIRECTS + 1):
        send_auth = auth if _origin(current) == origin else None
        try:
            async with client.stream(method, current, auth=send_auth, headers=headers, content=content) as resp:
                if resp.status_code in _REDIRECTS:
                    target = resp.headers.get("location")
                    if not target:
                        raise DavError("The server sent a redirect with nowhere to go.")
                    nxt = check_url(urljoin(current, target))
                    if _origin(nxt) != origin and not cross_origin_ok:
                        raise DavError("The server redirected somewhere else, which isn't allowed for a sign-in.")
                    current = nxt
                    continue
                if resp.status_code in (401, 403):
                    raise DavError("The server refused the username or password.", fatal=True)
                if resp.status_code == 404:
                    raise DavError("The server has nothing at that address.")
                if resp.status_code >= 400:
                    raise DavError(f"The server answered with an error ({resp.status_code}).")
                declared = resp.headers.get("content-length")
                if declared and declared.isdigit() and int(declared) > min(max_bytes, budget.left):
                    raise DavError("The server's answer is too large.")
                chunks, size = [], 0
                async for chunk in resp.aiter_bytes():
                    size += len(chunk)
                    if size > max_bytes or size > budget.left:
                        raise DavError("The server's answer is too large.")
                    chunks.append(chunk)
                budget.left -= size
                body = b"".join(chunks)
                try:
                    text = body.decode(resp.charset_encoding or "utf-8", "replace")
                except LookupError:
                    text = body.decode("utf-8", "replace")
                return current, text
        except DavError:
            raise
        except (httpx2.HTTPError, OSError, ValueError, UnicodeError) as exc:
            raise _translate(exc) from None
    raise DavError("The server redirected too many times.")


def _client():
    from core import net_guard
    # The destination is checked when the connection is made, DNS included, unless the account has machine access.
    # No automatic redirects: _fetch follows and checks each one.
    return net_guard.client(timeout=httpx2.Timeout(TIMEOUT_SECONDS), follow_redirects=False)


async def _within_total(coro):
    try:
        return await asyncio.wait_for(coro, TOTAL_SECONDS)
    except asyncio.TimeoutError:
        raise DavError("The sync took too long and was stopped.") from None


def resource_url(base_url: str, href: str) -> Optional[str]:
    """Where a listed resource lives, only if it is on the collection's own origin. A server cannot send the
    sign-in elsewhere by listing an href that names another host."""
    full = urljoin(base_url, href.strip())
    try:
        if _origin(full) != _origin(base_url):
            return None
    except ValueError:
        return None
    return full


def _unfold(text: str) -> str:
    """RFC 5545/6350 line folding: a continuation line starts with a space or
    tab and should be joined to the previous line."""
    return re.sub(r"\r?\n[ \t]", "", text)


def _extract_field(block: str, name: str) -> Optional[str]:
    # Matches "NAME:value" or "NAME;PARAM=x:value" at line start.
    m = re.search(rf"^{name}(?:;[^:\n]*)?:(.+)$", block, re.MULTILINE)
    return m.group(1).strip() if m else None


def _extract_dt(block: str, name: str) -> Optional[str]:
    """DTSTART/DTEND as ISO. A local time with a `;TZID=Zone` parameter is
    converted to its UTC instant (a zone that can't be resolved keeps the
    wall time as written, as before)."""
    m = re.search(rf"^{name}((?:;[^:\n]*)?):(.+)$", block, re.MULTILINE)
    if not m:
        return None
    value = m.group(2).strip()
    tz = re.search(r";TZID=([^;:]+)", m.group(1))
    iso = _to_iso(value)
    if tz and "T" in value and not value.endswith("Z"):
        try:
            local = datetime.fromisoformat(iso).replace(tzinfo=ZoneInfo(tz.group(1).strip('"')))
            return local.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        except (ValueError, ZoneInfoNotFoundError):
            pass
    return iso


def parse_vevents(ics_text: str) -> list[dict]:
    """Minimal VEVENT extraction: UID, SUMMARY, DTSTART, DTEND, all-day
    detection (DATE-only values have no 'T'). Recurrence rules (RRULE) are
    not expanded — each VEVENT block becomes one event as literally written,
    matching this module's stated "simpler than a full CalDAV client" scope."""
    text = _unfold(ics_text)
    events = []
    for block in re.findall(r"BEGIN:VEVENT(.*?)END:VEVENT", text, re.DOTALL):
        uid = _extract_field(block, "UID")
        summary = _extract_field(block, "SUMMARY")
        dtstart = _extract_field(block, "DTSTART")
        if not (uid and summary and dtstart):
            continue
        all_day = "T" not in dtstart
        start = _extract_dt(block, "DTSTART")
        events.append({
            "uid": uid,
            "title": summary,
            "start": start,
            "end": _extract_dt(block, "DTEND") or start,
            "all_day": all_day,
        })
    return events


def parse_vcards(vcf_text: str) -> list[dict]:
    """Minimal vCard extraction: UID, FN (full name), EMAIL, TEL."""
    text = _unfold(vcf_text)
    contacts = []
    for block in re.findall(r"BEGIN:VCARD(.*?)END:VCARD", text, re.DOTALL):
        uid = _extract_field(block, "UID")
        fn = _extract_field(block, "FN")
        email = _extract_field(block, "EMAIL")
        tel = _extract_field(block, "TEL")
        if not fn:
            continue
        contacts.append({"uid": uid or fn, "name": fn, "email": email, "phone": tel})
    return contacts


def _to_iso(dav_dt: str) -> str:
    """DAV date(time) values (20260901T140000Z or 20260901) -> ISO 8601."""
    dav_dt = dav_dt.strip()
    if "T" in dav_dt:
        date_part, time_part = dav_dt.split("T", 1)
        z = time_part.endswith("Z")
        time_part = time_part.rstrip("Z")
        iso = f"{date_part[0:4]}-{date_part[4:6]}-{date_part[6:8]}T{time_part[0:2]}:{time_part[2:4]}:{time_part[4:6]}"
        return iso + ("Z" if z else "")
    return f"{dav_dt[0:4]}-{dav_dt[4:6]}-{dav_dt[6:8]}"


async def _sync_collection(url: str, username: str, password: str, suffix: str, parse) -> list[dict]:
    url = check_url(url)
    budget = _Budget()
    found: list[dict] = []
    async with _client() as client:
        _, listing = await _fetch(client, "PROPFIND", url, auth=(username, password), max_bytes=MAX_LISTING_BYTES,
                                  budget=budget, headers={"Depth": "1", "Content-Type": "application/xml"},
                                  content=_PROPFIND_BODY)
        hrefs = [h for h in _HREF_RE.findall(listing) if h.lower().endswith(suffix)]
        if len(hrefs) > MAX_RESOURCES:
            logger.warning("dav_client: %s lists %s resources; only the first %s are fetched", urlsplit(url).hostname,
                           len(hrefs), MAX_RESOURCES)
            hrefs = hrefs[:MAX_RESOURCES]
        for href in hrefs:
            full = resource_url(url, href)
            if full is None:
                continue
            try:
                _, text = await _fetch(client, "GET", full, auth=(username, password),
                                       max_bytes=MAX_RESOURCE_BYTES, budget=budget)
            except DavError as exc:
                if exc.fatal:
                    raise
                continue   # one bad item must not stop the rest
            found.extend(parse(text))
    return found


async def sync_calendar(url: str, username: str, password: str) -> list[dict]:
    return await _within_total(_sync_collection(url, username, password, ".ics", parse_vevents))


async def sync_contacts(url: str, username: str, password: str) -> list[dict]:
    return await _within_total(_sync_collection(url, username, password, ".vcf", parse_vcards))


async def sync_ical_feed(url: str, username: str | None = None, password: str | None = None) -> list[dict]:
    """Plain iCal (.ics) feed subscription — David's ask 2026-08-31. Simpler
    than CalDAV: one document containing every VEVENT (a Google Calendar
    "secret address in iCal format", an Apple webcal:// share link, etc.),
    fetched with a single GET rather than PROPFIND-then-fetch-each-resource.
    `webcal://` is just a hint for calendar apps to treat the URL as a
    subscription — the actual transport is https. Most public iCal feeds need
    no auth at all; username/password are optional for the ones that do (HTTP
    basic auth), and are sent only to the feed's own origin: a feed that
    redirects elsewhere (public feeds often do) is followed without them."""
    url = check_url(url)
    auth = (username, password) if username and password else None

    async def run():
        async with _client() as client:
            _, text = await _fetch(client, "GET", url, auth=auth, max_bytes=MAX_FEED_BYTES, budget=_Budget(),
                                   cross_origin_ok=True)
        return parse_vevents(text)
    return await _within_total(run())
