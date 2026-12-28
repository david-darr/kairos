"""Allow a phone tab to reach only its own unambiguous HTTP handlers, and tell the public address which custom tab a
request belongs to (owning_tab; core/remote_tunnel.py)."""
import asyncio
from dataclasses import dataclass
import re
from urllib.parse import unquote, urlsplit

from fastapi.routing import APIRoute
from starlette._utils import get_route_path
from starlette.convertors import FloatConvertor, IntegerConvertor, StringConvertor, UUIDConvertor
from starlette.datastructures import Headers, URL
from starlette.responses import JSONResponse
from starlette.routing import Match, WebSocketRoute

from core import custom_tabs, phone_devices

_SLUG = re.compile(r"[A-Za-z][A-Za-z0-9_]*")
_PARAM = re.compile(r"\{(\w+)\}")
_SEGMENT_CONVERTORS = (FloatConvertor, IntegerConvertor, StringConvertor, UUIDConvertor)
_NOT_HERE = "This route is not available to this phone tab."


@dataclass(frozen=True)
class _Route:
    slug: str | None
    matcher: object
    path: str
    methods: set[str] | None
    # None is a variable segment. The tail flag allows any number of subsequent segments.
    segments: tuple[str | None, ...]
    tail: bool
    api: bool


def _segments(route, path):
    segments = []
    for part in path.split("/"):
        params = _PARAM.findall(part)
        if any(type(route.param_convertors.get(name)) not in _SEGMENT_CONVERTORS for name in params):
            return tuple(segments), True
        segments.append(None if params else part)
    return tuple(segments), False


def route_catalog(app, sockets: bool = False, only=None) -> list[_Route]:
    """Every route in the order the app tries them. `sockets` adds websocket routes; `only` keeps these slugs' routes."""
    owners = {id(route): slug for slug, routes in getattr(app.state, "custom_tab_routes", {}).items()
              for route in routes}
    catalog = []
    for top in app.router.routes:
        if only is not None and owners.get(id(top)) not in only:
            continue
        contexts = getattr(top, "effective_route_contexts", None)
        for candidate in contexts() if contexts else (top,):
            original = getattr(candidate, "original_route", candidate)
            if isinstance(original, WebSocketRoute) and not sockets:
                continue
            route = getattr(candidate, "starlette_route", None) or candidate
            path = getattr(route, "path", "")
            if getattr(route, "path_format", None):
                segments, tail = _segments(route, route.path_format)
            else:
                # An opaque ASGI route may claim any path.
                segments, tail = (), True
            catalog.append(_Route(owners.get(id(top)), candidate, path, getattr(route, "methods", None),
                                  segments, tail, isinstance(original, APIRoute)))
    return catalog


def _overlaps(left: _Route, right: _Route) -> bool:
    # Treat parameter domains conservatively. A converter that can span slashes
    # may claim anything after the last fixed segment.
    if any(a is not None and b is not None and a != b for a, b in zip(left.segments, right.segments)):
        return False
    if len(left.segments) < len(right.segments):
        return left.tail
    if len(right.segments) < len(left.segments):
        return right.tail
    return True


def _unambiguous(catalog: list[_Route], route: _Route, method: str) -> bool:
    return not any(other.slug != route.slug and (other.methods is None or method in other.methods)
                   and _overlaps(route, other) for other in catalog)


def advertised_routes(catalog: list[_Route], slug: str) -> list[dict]:
    pairs = {(route.path, method) for route in catalog if route.slug == slug and route.api
             for method in route.methods if _unambiguous(catalog, route, method)}
    return [{"path": path, "method": method} for path, method in sorted(pairs)]


def _canonical_path(scope) -> bool:
    path = scope["path"]
    raw = scope.get("raw_path", b"")
    return (path.startswith("/") and "//" not in path
            and not any(part in (".", "..") for part in path.split("/"))
            and not any(c in path for c in "\\%?#")
            and not any(ord(c) < 32 or ord(c) == 127 for c in path)
            and not re.search(rb"%2f|%5c", raw, re.IGNORECASE))


def _permitted(scope, catalog: list[_Route], slug: str) -> bool:
    if not _canonical_path(scope) or not phone_devices.route_allowed(get_route_path(scope)):
        return False
    # Look for the first full match, as FastAPI does. A partial method match or
    # a slash redirect is insufficient. Inspect only, without calling a handler.
    for route in catalog:
        if route.matcher.matches(scope)[0] == Match.FULL:
            return route.slug == slug and route.api and _unambiguous(catalog, route, scope["method"])
    return False


def _app_areas(catalog: list[_Route]) -> set[str]:
    """The first names under /api/ that Kairos's own routes use ("system", "settings"...): never a custom tab's."""
    return {route.segments[2] for route in catalog
            if route.slug is None and len(route.segments) > 2 and route.segments[1] == "api" and route.segments[2]}


def owning_tab(app, scope) -> str | None:
    """The custom tab whose own declared route would answer this HTTP request, or None. Judged against the routes the
    app really has mounted, never by a name in the address: the first full match must be a route that tab declared,
    which no other route could answer, under a first name (/api/<name>/...) that no route of Kairos's own uses. So a
    tab cannot open one of Kairos's areas by declaring a route in it, and an undeclared path or method is nobody's.
    Inspects only: no handler runs, and whether the tab is on, approved and this account's is the caller's check."""
    if scope.get("type") != "http" or not hasattr(getattr(app, "state", None), "custom_tab_routes") or not _canonical_path(scope):
        return None
    parts = scope["path"].split("/")
    if len(parts) < 3 or parts[1] != "api" or not parts[2]:
        return None
    catalog = route_catalog(app)
    if parts[2].lower() in {area.lower() for area in _app_areas(catalog)}:
        return None
    for route in catalog:
        if route.matcher.matches(scope)[0] == Match.FULL:
            return route.slug if route.slug and route.api and _unambiguous(catalog, route, scope["method"]) else None
    return None


def _tab_folder_answering(app, scope, made: set[str]) -> str | None:
    """The tab in `made` whose folder of pages (router.frontend) matches. FastAPI keeps these apart from the routes, tries
    them last, and lets the longest one win; Kairos declares none, so any match here is a tab's."""
    owners = {id(route): slug for slug, routes in getattr(app.state, "custom_tab_routes", {}).items() for route in routes}
    for top in app.router.routes:
        folders = getattr(top, "effective_low_priority_routes", None)
        if owners.get(id(top)) in made and folders and any(f.matches(dict(scope))[0] != Match.NONE for f in folders()):
            return owners[id(top)]
    return None


def user_tab_answering(app, scope) -> str | None:
    """The tab a person made that would answer this request (HTTP or websocket), or None. Its routes run no sign-in check
    of Kairos's own, wherever they sit, so the public address asks this about every request before it trusts
    core/route_access.py's word on the address. Cheap when no such tab matches; only then is the app's order worked out."""
    state = getattr(app, "state", None)
    entries = getattr(state, "custom_tab_entries", {})
    made = {slug for slug in getattr(state, "custom_tab_routes", {}) if (entries.get(slug) or {}).get("kind") != "prebuilt"}
    if not made:
        return None
    folder = _tab_folder_answering(app, scope, made)
    if not folder and not any(r.matcher.matches(scope)[0] != Match.NONE for r in route_catalog(app, sockets=True, only=made)):
        return None
    partial = None   # as the app does: the first full match answers, else the first that has the path but not the method
    for route in route_catalog(app, sockets=True):
        match = route.matcher.matches(scope)[0]
        if match == Match.FULL:
            return route.slug if route.slug in made else None
        if match == Match.PARTIAL and partial is None:
            partial = route
    if partial:
        return partial.slug if partial.slug in made else None
    return folder


def _redirect_scope(scope, location: str, status: int) -> dict | None:
    method = scope["method"]
    if status == 303 and method != "HEAD":
        method = "GET"
    elif status not in (303, 307, 308) and not (status in (301, 302) and method in ("GET", "HEAD")):
        return None
    if location != location.strip() or any(ord(c) < 32 or ord(c) == 127 for c in location):
        return None
    try:
        target = urlsplit(location)
        origin = urlsplit(str(URL(scope=scope)))
        if (target.scheme or target.netloc) and (target.scheme, target.netloc) != (origin.scheme, origin.netloc):
            return None
        if not target.path.startswith("/") or location.startswith("//"):
            return None
        return {**scope, "method": method, "path": unquote(target.path, errors="strict"),
                "raw_path": target.path.encode("utf-8")}
    except ValueError:
        return None


async def serve_scoped(app, scope, receive, send, slug: str, authenticated: bool):
    async def refuse():
        return await JSONResponse({"detail": _NOT_HERE if authenticated else "authentication required"},
                                  status_code=404 if authenticated else 401,
                                  headers={"Cache-Control": "no-store"})(scope, receive, send)

    if not authenticated or scope["type"] != "http" or not _SLUG.fullmatch(slug):
        return await refuse()
    entry = await asyncio.to_thread(custom_tabs.active_mounted_entry, scope["app"], slug)
    if entry is None or not _permitted(scope, route_catalog(scope["app"]), slug):
        return await refuse()

    blocked = False

    async def checked_send(message):
        nonlocal blocked
        if message["type"] == "http.response.start" and 300 <= message["status"] < 400:
            locations = Headers(raw=message.get("headers", [])).getlist("location")
            if locations:
                target = _redirect_scope(scope, locations[0], message["status"])
                blocked = (len(locations) != 1 or target is None
                           or not _permitted(target, route_catalog(scope["app"]), slug)
                           or await asyncio.to_thread(custom_tabs.active_mounted_entry, scope["app"], slug) is None)
                if blocked:
                    await refuse()
        if not blocked:
            await send(message)

    await app(scope, receive, checked_send)
