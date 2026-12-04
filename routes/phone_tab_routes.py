"""What the Kairos iPhone app needs to open a custom tab (units 2a and 2b of the iOS platforms plan, 2026-12-03).

A tab is the desktop's own code: its routes, a view module and the app's CSS and modules, all of which change
with each Kairos version. So the desktop owns the page a tab runs in, and the phone only shows it:

- GET /api/phone/tabs: this account's tabs that are on, approved and mounted: slug, name, icon, kind, whether
  the tab has a screen, its style mode and its own HTTP methods and paths.
- GET /api/phone/tabs/{slug}/page?look=night|light: a small HTML page that loads the app's own stylesheets,
  sets the phone layout and the look, imports the tab's view and calls render(container, slug, options).

Nothing here opens anything new to a paired phone: both are plain reads for the signed-in account, and a tab's
own routes, files and the app's static files answer a phone token exactly as they answer the browser session
(scripts/test_phone_tabs.py proves each). What the page may call from a phone is decided by the iPhone app's
scheme handler (decision D2: the tab's own routes from the list above, /static/**, that tab's files and the
chat-session routes). The server also checks scoped requests against the current router. The page holds no token
and no inline script: its configuration rides in data attributes and the host module is /static/phone/phoneTabHost.js.
"""
import asyncio
import html
import os
import re

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import HTMLResponse

from core import custom_tabs, phone_tab_routing
from core.constants import STATIC_DIR
from core.middleware import require_user

router = APIRouter(prefix="/api/phone/tabs", tags=["phone-tabs"])

_SLUG = re.compile(r"[A-Za-z][A-Za-z0-9_]*")
_STYLESHEET = re.compile(r'<link\s+rel="stylesheet"\s+href="(/static/css/[A-Za-z0-9_.-]+\.css)"')
_PHONE_THEME = "/static/phone/phoneTabTheme.css"
_NOT_HERE = "This tab is not available in this account."
_OFF = "This tab is off."
_APPROVAL = "This tab needs your approval on the desktop."
_CHANGED = "This tab was removed or changed. Restart Kairos to load the current version."
_BROKEN = "This tab cannot run right now. Check it on your desktop."
_NO_SCREEN = "This tab has no screen of its own."

_sheets_cache: tuple = (None, [])


def _app_stylesheets() -> list[str]:
    """The stylesheets the desktop app page loads, in its order, read from static/index.html so the phone page
    can never drift from the desktop's own look between versions. Re-read when the file changes."""
    global _sheets_cache
    path = os.path.join(STATIC_DIR, "index.html")
    try:
        stamp = os.stat(path).st_mtime_ns
        if _sheets_cache[0] == stamp:
            return _sheets_cache[1]
        with open(path, encoding="utf-8") as handle:
            sheets = _STYLESHEET.findall(handle.read())
    except OSError:
        return _sheets_cache[1]
    _sheets_cache = (stamp, sheets)
    return sheets


def _entry(manifest: dict, routes: list[dict]) -> dict:
    return {"slug": manifest["id"], "name": manifest["label"], "icon_svg": manifest["icon_svg"],
            "kind": "user" if manifest["user_tab"] else "prebuilt", "has_view": bool(manifest["view_url"]),
            "style": manifest["style"], "routes": routes}


def _refusal(app, slug: str) -> HTTPException:
    """Why a tab that is not on the account's list cannot be opened, in the words the tab's own routes use."""
    status = custom_tabs.phone_tab_status(app, slug)
    if status is None:
        return HTTPException(404, _NOT_HERE)
    if status == "off":
        return HTTPException(409, _OFF)
    if status == "needs_approval":
        return HTTPException(409, _APPROVAL)
    if status == "on":
        return HTTPException(409, _CHANGED)  # approved and on, but not mounted: it needs a restart
    return HTTPException(409, _BROKEN)


@router.get("")
async def phone_tabs(request: Request, user: str = Depends(require_user)) -> list[dict]:
    return await asyncio.to_thread(_list_tabs, request.app)


def _list_tabs(app) -> list[dict]:
    mounted = getattr(app.state, "custom_tab_entries", {})
    manifests = [manifest for slug in sorted(mounted)
                 if (manifest := custom_tabs.mounted_manifest(app, slug)) is not None]
    catalog = phone_tab_routing.route_catalog(app)
    return [_entry(manifest, phone_tab_routing.advertised_routes(catalog, manifest["id"])) for manifest in manifests]


@router.get("/{slug}/page", response_class=HTMLResponse)
async def phone_tab_page(slug: str, request: Request, look: str = Query("night", pattern="^(night|light)$"),
                         user: str = Depends(require_user)) -> HTMLResponse:
    if not _SLUG.fullmatch(slug):
        raise HTTPException(404, _NOT_HERE)
    manifest = await asyncio.to_thread(custom_tabs.mounted_manifest, request.app, slug)
    if manifest is None:
        raise await asyncio.to_thread(_refusal, request.app, slug)
    if not manifest["view_url"]:
        raise HTTPException(404, _NO_SCREEN)
    return HTMLResponse(_page(manifest, look), headers={"Cache-Control": "no-store"})


def _page(manifest: dict, look: str) -> str:
    slug = html.escape(manifest["id"], quote=True)
    sheets = _app_stylesheets() + ([manifest["style_url"]] if manifest["style_url"] else [])
    sheets.append(_PHONE_THEME)
    links = "\n".join(f'<link rel="stylesheet" href="{html.escape(href, quote=True)}">' for href in sheets)
    own = f' data-tab-style="{html.escape(manifest["style"], quote=True)}"' if manifest["style"] == "own" else ""
    # Night is the app's "night" look; Light is its Parchment, which the app calls "default".
    appearance = "night" if look == "night" else "default"
    return f"""<!DOCTYPE html>
<html lang="en" class="kairos-redesign" data-appearance="{appearance}" data-phone-tab="true" data-phone-look="{look}" data-view="{slug}" data-tab-slug="{slug}" data-view-url="{html.escape(manifest["view_url"], quote=True)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">
<title>{html.escape(manifest["label"])}</title>
{links}
</head>
<body>
<div id="app">
<div id="content">
<div class="view active" id="view-content" data-view="{slug}" data-custom-tab="true"{own} role="status">Loading...</div>
</div>
</div>
<script type="module" src="/static/phone/phoneTabHost.js"></script>
</body>
</html>
"""
