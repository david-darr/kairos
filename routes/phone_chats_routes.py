"""What the redesigned iPhone Chats screens read from the desktop (2026-12-19; specs/phone-api.md "Phone Chats").

Every route here is the signed-in account's own (the owner comes from the session or the paired phone's token, never
from the request), answers `Cache-Control: no-store`, and is off (404) until its host feature is on
(core/host_features.py):

- phone_chats_reads: the workspace header, the Website section's status, three new-chat suggestions, the context
  percent after compacting, which model to switch to at a usage limit, and Home's words. Reads only.
- phone_website_preview: the chat's running site, proxied through the paired address (GET only, a paired phone only).
- phone_connector_reconnect: one OAuth connector account's sign-in link.
- phone_workspace_read: one file of the chat's workspace and its change (the diff), read only, through the same
  owner check and the same path confinement as the desktop's file and changes reads; when it cannot be shown on a
  phone the answer says why (`reason`) instead of failing.

Kept on the computer: the folder's full path (GET .../workspace/roots), starting and stopping the site, and adding,
changing or removing connectors (WRITE /api/mcp-connectors). core/route_access.py names each route here.
"""
import asyncio
import json
import time
from datetime import datetime, timedelta, timezone
from typing import Optional

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response

from core.auth import auth_enabled, auth_manager
from core.middleware import local_api_base, phone_device, require_user

router = APIRouter(tags=["phone chats"])

NO_STORE = {"Cache-Control": "no-store"}


def _feature(name: str):
    def check(request: Request) -> None:
        require_user(request)  # an anonymous caller is refused (401) before the feature's own 404
        from core import host_features
        if not host_features.enabled(name):
            raise HTTPException(status_code=404, detail="Not available on this Kairos.", headers=NO_STORE)
    return check


_reads = Depends(_feature("phone_chats_reads"))


def _private(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


def _owned(session_id: str, user: str) -> dict:
    """The chat, for its owner only (the same check the workspace reads make); 404 for anyone else."""
    from services import chat_workspace
    try:
        return chat_workspace.owned(session_id, user)
    except KeyError:
        raise HTTPException(status_code=404, detail="session not found", headers=NO_STORE)


# -- 1. Workspace header -------------------------------------------------------------------------------------------

def workspace_summary(session: dict) -> dict:
    """The chat's folder by display name only (never its path) and how many files this chat changed, in every root."""
    from services import chat_workspace
    try:
        described = chat_workspace.describe(session)
    except (KeyError, OSError, ValueError):
        return {"folder": None, "kind": None, "branch": None, "files_changed": 0, "folders": 0}
    first = described["roots"][0]
    return {"folder": first.get("label"), "kind": first.get("kind"), "branch": first.get("branch"),
            "files_changed": int(described.get("changed") or 0), "folders": len(described["roots"])}


@router.get("/api/sessions/{session_id}/workspace/summary", dependencies=[_reads])
async def workspace_header(session_id: str, response: Response, user: str = Depends(require_user)) -> dict:
    _private(response)
    session = _owned(session_id, user)
    return await asyncio.to_thread(workspace_summary, session)


# -- 2. Workspace > Website ----------------------------------------------------------------------------------------

def _preview_admin(user: str = Depends(require_user)) -> str:
    if not auth_manager.is_admin(user):
        raise HTTPException(status_code=403, detail="Only admins can preview a running app.", headers=NO_STORE)
    return user


def _site_status(session_id: str, user: str) -> dict:
    from services.forge_apps import forge_apps
    try:
        return forge_apps.status(session_id, user=user)
    except (KeyError, FileNotFoundError):
        raise HTTPException(status_code=404, detail="session not found", headers=NO_STORE)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error), headers=NO_STORE)


def preview_path(session_id: str) -> str:
    return f"/api/sessions/{session_id}/workspace/website/preview/"


@router.get("/api/sessions/{session_id}/workspace/website", dependencies=[_reads])
async def website_status(session_id: str, response: Response, user: str = Depends(_preview_admin)) -> dict:
    """The Website section's state, without the computer's own address. `preview` is the path to open through the
    paired address while the site is up and host feature phone_website_preview is on; null otherwise."""
    from core import host_features
    _private(response)
    _owned(session_id, user)
    status = await asyncio.to_thread(_site_status, session_id, user)
    desktop = bool(status.get("desktop"))
    ready = bool(status.get("ready"))
    previewable = ready and not desktop and bool(status.get("port")) and host_features.enabled("phone_website_preview")
    return {"running": bool(status.get("running")), "ready": ready, "desktop": desktop,
            "app_name": status.get("app_name") if desktop else None, "started_at": status.get("started_at"),
            "exit_code": status.get("exit_code"), "preview": preview_path(session_id) if previewable else None}


PREVIEW_TIMEOUT = 20.0
PREVIEW_MAX_BYTES = 25 * 1024 * 1024
# The site's answer headers that pass through; cookies, CORS, framing and caching rules of its own do not.
_PASS_HEADERS = ("content-type", "content-language", "last-modified", "etag", "location")
# The site runs as an opaque origin: its scripts never read Kairos's cookies or call Kairos as the signed-in account.
PREVIEW_CSP = "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads"


def _rewrite_location(location: str, port: int, prefix: str) -> str:
    for origin in (f"http://127.0.0.1:{port}", f"http://localhost:{port}"):
        if location.startswith(origin):
            location = location[len(origin):] or "/"
            break
    return prefix + location.lstrip("/") if location.startswith("/") else location


@router.get("/api/sessions/{session_id}/workspace/website/preview/{path:path}",
            dependencies=[Depends(_feature("phone_website_preview"))])
async def website_preview(session_id: str, path: str, request: Request, user: str = Depends(_preview_admin)) -> Response:
    """One GET of the chat's running site, from 127.0.0.1 on the port Kairos started it on. A paired phone only: a
    browser session would run the site's scripts on Kairos's own address. The answer is sandboxed (PREVIEW_CSP)."""
    if auth_enabled() and phone_device(request) is None:
        raise HTTPException(status_code=403, detail="Only a paired phone opens this preview.", headers=NO_STORE)
    _owned(session_id, user)
    status = await asyncio.to_thread(_site_status, session_id, user)
    port = status.get("port")
    if not status.get("ready") or status.get("desktop") or not isinstance(port, int):
        raise HTTPException(status_code=409, detail="The website is not running.", headers=NO_STORE)
    target = f"http://127.0.0.1:{port}/{path}"
    if request.url.query:
        target += "?" + request.url.query
    forward = {name: value for name, value in request.headers.items()
               if name.lower() in ("accept", "accept-language", "if-none-match", "if-modified-since", "range")}
    captured_at = time.time()
    try:
        async with httpx.AsyncClient(timeout=PREVIEW_TIMEOUT, follow_redirects=False, trust_env=False) as client:
            async with client.stream("GET", target, headers=forward) as answer:
                body = bytearray()
                async for chunk in answer.aiter_bytes():
                    body += chunk
                    if len(body) > PREVIEW_MAX_BYTES:
                        raise HTTPException(status_code=413, detail="This page is too large to preview.", headers=NO_STORE)
    except httpx.HTTPError:
        raise HTTPException(status_code=502, detail="The website did not answer.", headers=NO_STORE)
    headers = {name: answer.headers[name] for name in _PASS_HEADERS if name in answer.headers}
    if "location" in headers:
        headers["location"] = _rewrite_location(headers["location"], port, preview_path(session_id))
    # When this snapshot was taken, for the label under the phone's preview ("Captured 10:42").
    headers["X-Captured-At"] = str(int(captured_at))
    headers.update({"Cache-Control": "no-store", "Content-Security-Policy": PREVIEW_CSP,
                    "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer"})
    return Response(bytes(body), status_code=answer.status_code, headers=headers)


# -- 4. Workspace: one file and its diff, read only ----------------------------------------------------------------

PHONE_FILE_CHARS = 48_000
PHONE_PATCH_CHARS = 24_000
_REASONS = {
    "binary": "This is a binary file, so it is not shown on the phone.",
    "too_large": "This file is too large for the phone. Open it on the computer.",
    "missing": "This file is not in the chat's workspace any more.",
    "blocked": "This path is outside what the chat may read.",
    "no_workspace": "This chat has no workspace to read.",
}


def _patch_for(changes: dict, name: str) -> Optional[dict]:
    """The newest change this chat made to the file, from the same read the desktop's Changes uses."""
    for turn in changes.get("turns") or []:
        for row in turn.get("files") or []:
            if row.get("path") == name and (row.get("patch") or row.get("binary") or row.get("too_large")):
                return row
    return None


def phone_file(session: dict, root: Optional[str], name: str) -> dict:
    """One file and its diff for the phone's sheet. Every read is the desktop's own (chat_workspace.read_file and
    .changes): the owner check, path confinement, secret masking and size limits are theirs, not copied here.
    Text is cut to a phone's share; the diff is the chat's own change to this file, if any."""
    from services import chat_workspace
    try:
        found = chat_workspace.read_file(session, root, name)
    except FileNotFoundError:
        return {"available": False, "reason": _REASONS["missing"], "reason_code": "missing", "path": name}
    except KeyError:
        return {"available": False, "reason": _REASONS["no_workspace"], "reason_code": "no_workspace", "path": name}
    except (ValueError, OSError):
        return {"available": False, "reason": _REASONS["blocked"], "reason_code": "blocked", "path": name}
    out = {"available": True, "path": found["path"], "name": found["name"], "size": found["size"],
           "language": found["language"], "root": found["root"]}
    if found.get("binary") or found.get("too_large"):
        code = "binary" if found.get("binary") else "too_large"
        return {**out, "available": False, "reason": _REASONS[code], "reason_code": code}
    text = found.get("content") or ""
    out.update(content=text[:PHONE_FILE_CHARS], truncated=len(text) > PHONE_FILE_CHARS, lines=found.get("lines"),
               added_lines=found.get("added_lines") or [], removed_lines=found.get("removed_lines") or [],
               changed=found.get("changed"))
    diff = None
    if found.get("changed"):
        try:
            diff = _patch_for(chat_workspace.changes(session, root), found["path"])
        except (KeyError, OSError, ValueError):
            diff = None
    if diff:
        patch = diff.get("patch") or ""
        out["diff"] = {"status": diff.get("status"), "added": diff.get("added"), "removed": diff.get("removed"),
                       "patch": patch[:PHONE_PATCH_CHARS], "truncated": len(patch) > PHONE_PATCH_CHARS,
                       "binary": bool(diff.get("binary")), "too_large": bool(diff.get("too_large"))}
    return out


@router.get("/api/sessions/{session_id}/workspace/phone/file", dependencies=[Depends(_feature("phone_workspace_read"))])
async def workspace_phone_file(session_id: str, response: Response, path: str = Query(..., min_length=1, max_length=1024),
                               root: Optional[str] = Query(None, max_length=16), user: str = Depends(require_user)) -> dict:
    _private(response)
    session = _owned(session_id, user)
    return await asyncio.to_thread(phone_file, session, root, path)


# -- 3. Connectors > Reconnect -------------------------------------------------------------------------------------

@router.post("/api/mcp-connectors/{item_id}/reconnect",
             dependencies=[Depends(_feature("phone_connector_reconnect"))])
async def reconnect(item_id: str, response: Response, user: str = Depends(require_user)) -> dict:
    """The sign-in link for one of this account's OAuth connector accounts: the link adding it makes
    (routes/connectors_page_routes.py _added). The account's own integrations only; another's id is not found."""
    from core import mcp_oauth, permissions
    from services import connector_page
    _private(response)
    try:
        item = connector_page.connector(item_id)
    except KeyError:
        raise HTTPException(status_code=404, detail="No such connector.", headers=NO_STORE)
    if item.get("auth") != "oauth":
        raise HTTPException(status_code=400, detail="This connector does not sign in with a link.", headers=NO_STORE)
    try:
        started = await mcp_oauth.start_sign_in(item_id, local_api_base() + mcp_oauth.CALLBACK_PATH)
    except (KeyError, ValueError) as error:
        raise HTTPException(status_code=400, detail=str(error)[:300], headers=NO_STORE)
    permissions.record_event({"decision": "allow", "source": "person", "tool": "connector_reconnect",
                              "content": item_id, "by": user})
    return {"connector": {"id": item_id, "name": item.get("name"), "account_label": item.get("account_label")},
            "signed_in": bool(started.get("signed_in")), "sign_in_url": started.get("url")}


# -- 4. New-chat suggestions ---------------------------------------------------------------------------------------

SUGGESTION_COUNT = 3
SUGGESTION_CHARS = 80
RECENT_DAYS = 7
_UNTITLED = {"", "new chat", "untitled"}


def _clean(text) -> str:
    from core.home_cards import plain_text
    text = " ".join(plain_text(str(text or "")).split())
    return text if len(text) <= SUGGESTION_CHARS else text[:SUGGESTION_CHARS - 1].rstrip() + "…"


def _stamp(value) -> Optional[float]:
    if isinstance(value, (int, float)):
        return float(value)
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return (parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)).timestamp()


def suggestions(user: str, now: Optional[datetime] = None, count: int = SUGGESTION_COUNT) -> list[dict]:
    """Up to `count` starts drawn from the person's own work, no model asked: their next calendar event in the coming
    day, then the chats they worked in most recently (this week)."""
    from core import session_manager_store
    now = now or datetime.now(timezone.utc)
    out: list[dict] = []
    try:
        from services.calendar_service import calendar_service
        upcoming = calendar_service.list_range(now.isoformat(), (now + timedelta(days=1)).isoformat())
        upcoming = sorted((e for e in upcoming if e.get("source") == "calendar" and not e.get("all_day")
                           and (_stamp(e.get("start")) or 0) >= now.timestamp() and _clean(e.get("title"))),
                          key=lambda e: _stamp(e.get("start")) or 0)
        if upcoming:
            event = upcoming[0]
            out.append({"kind": "calendar", "text": f"Get ready for {_clean(event['title'])}",
                        "event_id": event.get("id"), "at": event.get("start")})
    except Exception:   # a calendar that cannot be read leaves its suggestion out
        pass
    owner = user if auth_enabled() else None
    since = now.timestamp() - RECENT_DAYS * 86400
    for chat in session_manager_store.list_sessions(owner_user=owner):
        if len(out) >= count:
            break
        title = _clean(chat.get("title"))
        if title.lower() in _UNTITLED or not chat.get("message_count") or chat.get("is_forge"):
            continue
        if (_stamp(chat.get("updated_at")) or 0) < since:
            continue
        out.append({"kind": "chat", "text": f"Pick up {title}", "session_id": chat["id"],
                    "at": chat.get("updated_at")})
    return out[:count]


@router.get("/api/chat/suggestions", dependencies=[_reads])
async def chat_suggestions(response: Response, user: str = Depends(require_user)) -> dict:
    _private(response)
    return {"suggestions": await asyncio.to_thread(suggestions, user)}


# -- 5. Compact estimate -------------------------------------------------------------------------------------------

SUMMARY_SHARE = 0.1                   # a summary is about a tenth of what it folds...
SUMMARY_MIN_CHARS, SUMMARY_MAX_CHARS = 2_000, 24_000   # ...within these bounds


def _chars(messages: list[dict]) -> int:
    return sum(len(json.dumps(m.get("content") or "", ensure_ascii=False))
               for m in messages if not m.get("display_only"))


def compact_estimate(session_id: str, session: dict) -> dict:
    """The context percent now and an estimate of it after compacting: the measured occupancy, less what the
    compaction folds (and the summary it replaces), plus a summary of about SUMMARY_SHARE of it. No model call."""
    from core import model_endpoints
    from routes.session_routes import _display_context
    from services import chat_service
    endpoint = model_endpoints.get_endpoint(session.get("model_endpoint_id") or "") or {}
    state = _display_context(session, endpoint)
    if not state or not state.get("capacity_tokens") or state.get("used_tokens") is None:
        return {"available": False}
    used, capacity = int(state["used_tokens"]), int(state["capacity_tokens"])
    now = round(used / capacity * 100, 1)
    base = {"available": True, "estimated": True, "percent_now": now, "used_tokens": used, "capacity_tokens": capacity}
    try:
        plan = chat_service._fold_plan(session_id)
    except HTTPException:
        return {**base, "can_compact": False, "percent_after": now, "tokens_after": used}
    view = chat_service._fold_view(session_id)
    folded = _chars(view["messages"][plan["prior_through"]:plan["through_index"]])
    previous = len((plan["compactions"][-1] if plan["compactions"] else {}).get("summary") or "")
    summary = min(SUMMARY_MAX_CHARS, max(SUMMARY_MIN_CHARS, int((folded + previous) * SUMMARY_SHARE)))
    per = chat_service.CHARS_PER_TOKEN
    after = max(0, used - (folded + previous) // per + summary // per)
    after = min(after, used)
    return {**base, "can_compact": True, "percent_after": round(after / capacity * 100, 1), "tokens_after": after}


@router.get("/api/sessions/{session_id}/context/compact-estimate", dependencies=[_reads])
async def compact_estimate_route(session_id: str, response: Response, user: str = Depends(require_user)) -> dict:
    _private(response)
    session = _owned(session_id, user)
    return await asyncio.to_thread(compact_estimate, session_id, session)


# -- 6. Step times: services/chat_service.py and core/work_steps.py (host feature step_times) ----------------------

# -- 7. Limit card -------------------------------------------------------------------------------------------------

SWITCH_MAX = 4


def limit_options(session: dict) -> dict:
    """For a chat: whether its model is at a usage limit (the last reply failed on one, or the account's window is
    blocked), when that resets, and the other models of this account that are not blocked, the same kind (another
    sign-in of the same product) first. Readings are the usage rings' cached ones."""
    from core import model_endpoints
    from services import bot_limit_resets
    current = session.get("model_endpoint_id")
    try:
        rows = {row["endpoint_id"]: row for row in bot_limit_resets.windows()}
    except Exception:
        rows = {}
    own = rows.get(current) or {}
    messages = session.get("messages") or []
    last = messages[-1] if messages else {}
    failed_on_limit = last.get("role") == "assistant" and last.get("status") == "failed" \
        and last.get("failure_kind") == "rate_limited"
    endpoint = model_endpoints.get_endpoint(current or "") or {}
    kind = endpoint.get("kind")
    options = []
    for other in model_endpoints.list_endpoints():
        if other.get("id") == current or rows.get(other.get("id"), {}).get("blocked"):
            continue
        row = rows.get(other.get("id")) or {}
        options.append({"endpoint_id": other["id"], "name": other.get("name"), "kind": other.get("kind"),
                        "model": other.get("model"), "same_kind": bool(kind) and other.get("kind") == kind,
                        "near_limit": bool(row.get("near_limit")), "shared": bool(other.get("shared"))})
    options.sort(key=lambda o: (not o["same_kind"], o["near_limit"], str(o["name"] or "").lower()))
    resets_at = own.get("resets_at") if own.get("blocked") else bot_limit_resets._soonest(own) if own else None
    return {"limited": bool(own.get("blocked")) or failed_on_limit, "endpoint_id": current,
            "name": endpoint.get("name"), "resets_at": resets_at, "switch_to": options[:SWITCH_MAX]}


@router.get("/api/sessions/{session_id}/limit", dependencies=[_reads])
async def limit_card(session_id: str, response: Response, user: str = Depends(require_user)) -> dict:
    _private(response)
    session = _owned(session_id, user)
    return await asyncio.to_thread(limit_options, session)


# -- 8. Home words -------------------------------------------------------------------------------------------------

@router.get("/api/home/words", dependencies=[_reads])
async def home_words(response: Response, user: str = Depends(require_user)) -> dict:
    from core import home_words as words
    _private(response)
    return {"headings": list(words.HOME_HEADINGS), "placeholders": list(words.HOME_PLACEHOLDERS),
            "greetings": [{"from_hour": hour, "text": text} for hour, text in words.GREETINGS]}


# -- A chat's files, images and drafts (field report item 36, host feature phone_chat_files) ----------------------------

_files = Depends(_feature("phone_chat_files"))
LIBRARY_LIMIT = 200


def chat_library(session_id: str, session: dict) -> dict:
    """The chat's own files, images and drafts as names and addresses of the routes that already open them (each
    checks the owner itself). Read only; a file's contents are never in this answer."""
    from core import chat_files, chat_makes
    files = [{"id": f["id"], "name": f["name"], "origin": f["origin"], "url": f["url"], "size": f.get("size"),
              "exists": f.get("exists", True), "at": f.get("created_at")}
             for f in chat_files.list_for_session(session_id)][:LIBRARY_LIMIT]
    images, seen = [], set()
    for message in session.get("messages", []):
        for ident in message.get("image_attachment_ids") or []:
            if isinstance(ident, str) and ident not in seen and len(images) < LIBRARY_LIMIT:
                seen.add(ident)
                images.append({"id": ident, "url": f"/api/chat/images/{session_id}/{ident}", "at": message.get("created_at")})
    drafts = [{"id": d["id"], "title": d["title"], "type": d["type"], "updated": d["updated"], "url": f"/makes/{d['id']}",
               "versions": len(d["versions"])}
              for d in (chat_makes.summary(m) for m in chat_makes.for_session(session_id))][:LIBRARY_LIMIT]
    return {"files": files, "images": images, "drafts": drafts}


@router.get("/api/sessions/{session_id}/phone/library", dependencies=[_files])
async def phone_library(session_id: str, response: Response, user: str = Depends(require_user)) -> dict:
    _private(response)
    return chat_library(session_id, _owned(session_id, user))
