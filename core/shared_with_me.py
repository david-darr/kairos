"""The recipient's side of Share (Share build, 2026-12-13): makes and designs other people shared with this account, from
their own Kairos, shown in Library > Makes > Shared with you.

Spec: Kairos Media/design-viewer/share-proposal.md, "Build spec". The sharer's side is core/share_store.py and the /s/
routes (routes/share_routes.py). Adding one:

    1. paste the invite link (https://<their address>/s/<token>): `start` asks their Kairos to email a 6-digit code to the
       invited address (POST /s/a/request-code), so a forwarded invite cannot be added to another Kairos or edit (it
       still opens view-only in a browser, like a link);
    2. enter the code: `finish` sends it (POST /s/a/verify-code) and gets an access key for this person and install, kept
       here encrypted with this account's key (core/secret_storage.py), never shown and never logged;
    3. `sync` fetches the item (GET /s/a/item, Bearer key, X-Have-Version) on open and every few minutes while it is open;
       pictures and fonts of a design come down once into this account's folder. The sharer's copy is the one source of
       truth: what is kept here is a cache, shown with "Sharer offline" when their computer cannot be reached;
    4. an editor's change goes back with `edit` (POST /s/a/edit) as a new version on their side, attributed to the editor.

Everything that comes back is someone else's content: it is only ever shown in sandboxed frames with no network
(`frame` and `board_page`), and nothing here runs or opens it. Requests go only to an https address on a public host name
(no IP literal, no localhost), never follow a redirect and stop at a size cap.
"""
from __future__ import annotations

import asyncio
import ipaddress
import json
import os
import re
import secrets
import shutil
import socket
import threading
import time
from pathlib import Path
from typing import Optional
from urllib.parse import urlsplit

import httpx

from core import accounts, secret_storage
from core.atomic_io import write_json_atomic

FILE = "shared_with_me.json"
FOLDER = "shared_with_me"
TIMEOUT = 15.0
MAX_BUNDLE_BYTES = 12 * 1024 * 1024
MAX_FILE_BYTES = 8 * 1024 * 1024
MAX_ITEM_FILE_BYTES = 100 * 1024 * 1024   # one design's pictures and fonts together (the sharer's own cap)
DEADLINE = 60.0                          # one whole request, however slowly it trickles in
MAX_ITEMS = 300
PENDING_SECONDS = 1800
TOKEN = re.compile(r"[A-Za-z0-9_-]{32,64}")
HOST = re.compile(r"(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}")
# Raster pictures only (an SVG can carry a form), fonts by extension, never a Windows device name (CON, COM1, ...).
ASSET_NAME = re.compile(r"[0-9a-f]{64}\.(?:png|jpe?g|gif|webp)")
FONT_FOLDER = re.compile(r"[A-Za-z0-9_-]{1,80}")
FONT_FILE = re.compile(r"[A-Za-z0-9_-][A-Za-z0-9_.-]{0,74}\.(?:woff2?|ttf|otf)")
_DEVICE = re.compile(r"(?i)(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?")


def _font_ok(folder, file) -> bool:
    return bool(FONT_FOLDER.fullmatch(str(folder)) and FONT_FILE.fullmatch(str(file)) and ".." not in str(file)
                and not _DEVICE.fullmatch(str(folder)) and not _DEVICE.fullmatch(str(file)))
ITEM_ID = re.compile(r"[0-9a-f]{16}")
ALLOW_HTTP_FOR_TESTS = False   # tests point at an in-process server on http://testserver
CHECK_DNS = True               # tests with an in-process stand-in turn the address check off (it has its own test)

_lock = threading.RLock()
_transport: Optional[httpx.AsyncBaseTransport] = None   # tests put the sharer's app here; never set in the app


class SharedError(ValueError):
    def __init__(self, message: str, status: int = 422):
        super().__init__(message)
        self.status = status


# -- the file -----------------------------------------------------------------------------------------------------------

def _path() -> str:
    return os.path.join(accounts.account_dir(), FILE)


def _folder(item_id: str) -> Path:
    if not ITEM_ID.fullmatch(item_id or ""):
        raise SharedError("No such shared item.", 404)
    return Path(accounts.account_dir()) / FOLDER / item_id


def _load() -> dict:
    try:
        with open(_path(), encoding="utf-8") as handle:
            data = json.load(handle)
    except FileNotFoundError:
        data = {}
    except (OSError, ValueError):
        data = {}
    data.setdefault("items", {})
    data.setdefault("pending", {})
    if not isinstance(data.get("install"), str) or not re.fullmatch(r"[A-Za-z0-9_-]{16,64}", data["install"]):
        data["install"] = secrets.token_urlsafe(18)
    return data


def _save(data: dict) -> None:
    write_json_atomic(_path(), data)


def install_id() -> str:
    """This account's install name for shares: random, so the sharer's Kairos can tell this install from another of the
    same person's, and learns nothing else."""
    with _lock:
        data = _load()
        _save(data)
        return data["install"]


# -- the link ------------------------------------------------------------------------------------------------------------

def parse_link(text) -> tuple[str, str]:
    """(origin, token) from a pasted invite link. Only https on a public host name; the token is the path's last part."""
    raw = str(text or "").strip()
    if len(raw) > 400:
        raise SharedError("That is not a Kairos share link.")
    parts = urlsplit(raw)
    scheme_ok = parts.scheme == "https" or (ALLOW_HTTP_FOR_TESTS and parts.scheme == "http")
    host = (parts.hostname or "").lower()
    if not scheme_ok or parts.username or parts.password or parts.query or not host:
        raise SharedError("That is not a Kairos share link. Paste the whole link from the invitation (it starts with https://).")
    try:
        ipaddress.ip_address(host)
        raise SharedError("A share link names its Kairos address, not a number.")
    except ValueError:
        pass
    if not (HOST.fullmatch(host) or (ALLOW_HTTP_FOR_TESTS and host == "testserver")) or host.endswith((".local", ".localhost", ".internal")):
        raise SharedError("That is not a Kairos share link.")
    match = re.fullmatch(r"/s/([A-Za-z0-9_-]{32,64})/?", parts.path or "")
    if not match:
        raise SharedError("That is not a Kairos share link. It should end in /s/ and a long code.")
    try:
        port = parts.port
    except ValueError:
        raise SharedError("That is not a Kairos share link.") from None
    if port not in (None, 443) and not ALLOW_HTTP_FOR_TESTS:
        raise SharedError("That is not a Kairos share link.")   # a Kairos address is always plain https
    return f"{parts.scheme}://{host}", match.group(1)


async def _public_host(url: str) -> None:
    """Refuse a name that resolves to this computer or a private network (security review 2026-12-13: a public-looking
    name can point at 127.0.0.1 or a LAN address). Checked before every request, so a later change of address is caught."""
    host = urlsplit(url).hostname or ""
    if not CHECK_DNS:
        return
    try:
        found = await asyncio.get_running_loop().getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    except OSError:
        raise SharedError("The sharer's Kairos could not be reached. Their computer may be off.", 503) from None
    for *_, address in found:
        ip = ipaddress.ip_address(address[0].split("%", 1)[0])
        if not ip.is_global or ip.is_multicast:
            raise SharedError("That link points at a private address, not a Kairos address on the internet.", 403)


# -- talking to the sharer's Kairos --------------------------------------------------------------------------------------

def _client() -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=TIMEOUT, follow_redirects=False, transport=_transport,
                             headers={"User-Agent": "Kairos-share/1"})


async def _call(method: str, url: str, *, key: Optional[str] = None, body: Optional[dict] = None,
                headers: Optional[dict] = None, limit: int = MAX_BUNDLE_BYTES) -> tuple[int, bytes, dict]:
    """One request with a size cap. Raises SharedError(503) when their Kairos cannot be reached."""
    sent = dict(headers or {})
    if key:
        sent["Authorization"] = f"Bearer {key}"
    await _public_host(url)
    try:
        return await asyncio.wait_for(_fetch(method, url, body, sent, limit), DEADLINE)
    except asyncio.TimeoutError:
        raise SharedError("The sharer's Kairos took too long to answer.", 503) from None


async def _fetch(method: str, url: str, body, sent: dict, limit: int) -> tuple[int, bytes, dict]:
    try:
        async with _client() as client:
            async with client.stream(method, url, json=body, headers=sent) as response:
                chunks, size = [], 0
                async for chunk in response.aiter_bytes():
                    size += len(chunk)
                    if size > limit:
                        raise SharedError("What came back is too big to keep.", 413)
                    chunks.append(chunk)
                return response.status_code, b"".join(chunks), dict(response.headers)
    except SharedError:
        raise
    except (httpx.HTTPError, OSError):
        raise SharedError("The sharer's Kairos could not be reached. Their computer may be off.", 503) from None


def _json(status: int, body: bytes) -> dict:
    try:
        data = json.loads(body.decode("utf-8")) if body else {}
    except (ValueError, UnicodeDecodeError):
        data = {}
    return data if isinstance(data, dict) else {}


def _refusal(status: int, body: bytes) -> SharedError:
    detail = str(_json(status, body).get("detail") or "")[:200]
    if status == 404:
        return SharedError("This share is not valid, or it has ended.", 404)
    return SharedError(detail or "The sharer's Kairos refused that.", status if 400 <= status < 600 else 502)


# -- adding one ----------------------------------------------------------------------------------------------------------

async def start(link) -> dict:
    """Step 1: ask the sharer's Kairos to email a code to the invited address. {pending, sent_to, sharer}."""
    origin, token = parse_link(link)
    install = install_id()
    status, body, _ = await _call("POST", f"{origin}/s/a/request-code", body={"token": token, "install": install}, limit=64 * 1024)
    if status != 200:
        raise _refusal(status, body)
    answer = _json(status, body)
    pending = secrets.token_hex(8)
    with _lock:
        data = _load()
        now = time.time()
        data["pending"] = {k: v for k, v in data["pending"].items() if v.get("at", 0) > now - PENDING_SECONDS}
        data["pending"][pending] = {"origin": origin, "token": secret_storage.encrypt(token), "at": now}
        _save(data)
    return {"pending": pending, "sent_to": str(answer.get("sent_to") or "your email")[:120], "sharer": str(answer.get("sharer") or "")[:80]}


async def finish(pending: str, code) -> dict:
    """Step 2: send the code. Right: the item is added (and fetched once). Wrong: the sharer's answer (tries left)."""
    with _lock:
        data = _load()
        row = data["pending"].get(str(pending or ""))
    if row is None or row.get("at", 0) <= time.time() - PENDING_SECONDS:
        raise SharedError("Start again: paste the link, then enter the new code.", 410)
    token = secret_storage.decrypt(row["token"])
    status, body, _ = await _call("POST", f"{row['origin']}/s/a/verify-code",
                                  body={"token": token, "install": install_id(), "code": str(code or "").strip()[:12], "label": "Kairos"},
                                  limit=64 * 1024)
    if status != 200:
        raise _refusal(status, body)
    answer = _json(status, body)
    key = answer.get("key")
    if not isinstance(key, str) or not TOKEN.fullmatch(key) or answer.get("kind") not in ("make", "design"):
        raise SharedError("The sharer's Kairos sent back something unexpected.", 502)
    item_id = secrets.token_hex(8)
    with _lock:
        data = _load()
        if len(data["items"]) >= MAX_ITEMS:
            raise SharedError(f"You already have {MAX_ITEMS} shared items. Remove some first.")
        data["pending"].pop(str(pending), None)
        data["items"][item_id] = {
            "id": item_id, "origin": row["origin"], "key": secret_storage.encrypt(key), "kind": answer["kind"],
            "role": "editor" if answer.get("role") == "editor" else "viewer", "title": str(answer.get("title") or "Shared item")[:200],
            "sharer": str(answer.get("sharer") or "")[:80], "expires": answer.get("expires") if isinstance(answer.get("expires"), (int, float)) else None,
            "added": time.time(), "version": None, "synced": None, "offline": False, "ended": False}
        _save(data)
    try:
        await sync(item_id)
    except SharedError:
        pass   # added; the first fetch is retried on open
    return summary(item_id)


# -- the list ------------------------------------------------------------------------------------------------------------

def _public(row: dict) -> dict:
    host = urlsplit(row["origin"]).hostname or ""
    return {k: row.get(k) for k in ("id", "kind", "role", "title", "sharer", "expires", "added", "version", "synced", "offline", "ended")} \
        | {"from": host, "type": (row.get("cache") or {}).get("type") if isinstance(row.get("cache"), dict) else None}


def list_items() -> list[dict]:
    with _lock:
        rows = list(_load()["items"].values())
    rows.sort(key=lambda r: -(r.get("synced") or r.get("added") or 0))
    return [_public(_meta(r)) for r in rows]


def _meta(row: dict) -> dict:
    meta = _read_meta(row["id"])
    return row | {"cache": meta}


def _read_meta(item_id: str) -> Optional[dict]:
    try:
        with open(_folder(item_id) / "item.json", encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, ValueError, SharedError):
        return None


def _row(item_id: str) -> dict:
    with _lock:
        row = _load()["items"].get(str(item_id or ""))
    if row is None:
        raise SharedError("No such shared item.", 404)
    return row


def summary(item_id: str) -> dict:
    return _public(_meta(_row(item_id)))


def item(item_id: str) -> dict:
    """The cached item for the viewer: summary plus the content (a make) or the boards' list (a design)."""
    row = _row(item_id)
    cached = _read_meta(item_id)
    out = _public(row | {"cache": cached})
    if cached:
        if row["kind"] == "make":
            out |= {"type": cached.get("type"), "language": cached.get("language"), "content": cached.get("content", "")}
        else:
            out |= {"boards": [{k: b.get(k) for k in ("slug", "title", "w", "h", "grows", "label")} for b in cached.get("boards", [])]}
    return out


def _update(item_id: str, **changes) -> None:
    with _lock:
        data = _load()
        if item_id in data["items"]:
            data["items"][item_id].update(changes)
            _save(data)


# -- fetching ------------------------------------------------------------------------------------------------------------

async def sync(item_id: str) -> dict:
    """Fetch the latest from the sharer. Unreachable: the cached copy stays, marked offline. Ended (revoked, expired,
    deleted): marked ended; the copy stays until removed, read only."""
    row = _row(item_id)
    if row.get("ended"):
        return summary(item_id)
    key = secret_storage.decrypt(row["key"])
    have = {"X-Have-Version": str(row["version"])} if isinstance(row.get("version"), int) and _read_meta(item_id) else {}
    try:
        status, body, _ = await _call("GET", f"{row['origin']}/s/a/item", key=key, headers=have)
    except SharedError as error:
        if error.status == 503:
            _update(item_id, offline=True)
            return summary(item_id)
        raise
    if status == 404:
        _update(item_id, ended=True, offline=False)
        return summary(item_id)
    if status != 200:
        raise _refusal(status, body)
    answer = _json(status, body)
    now = time.time()
    changes = {"offline": False, "synced": now}
    if isinstance(answer.get("role"), str):
        changes["role"] = "editor" if answer["role"] == "editor" else "viewer"
    if "expires" in answer:
        changes["expires"] = answer["expires"] if isinstance(answer["expires"], (int, float)) else None
    if not answer.get("unchanged"):
        cached = _clean_bundle(row["kind"], answer)
        folder = _folder(item_id)
        folder.mkdir(parents=True, exist_ok=True)
        if row["kind"] == "design":
            await _fetch_files(row, key, cached, folder)
        write_json_atomic(str(folder / "item.json"), cached)
        changes |= {"version": cached["version"], "title": cached["title"]}
    _update(item_id, **changes)
    return summary(item_id)


def _clean_bundle(kind: str, answer: dict) -> dict:
    """Keep only the fields this side uses, of the expected types: it is someone else's data."""
    version = answer.get("version")
    if not isinstance(version, int) or version < 0:
        raise SharedError("The sharer's Kairos sent back something unexpected.", 502)
    out = {"kind": kind, "version": version, "title": str(answer.get("title") or "Shared item")[:200]}
    if kind == "make":
        kind_ = answer.get("type") if answer.get("type") in ("app", "document", "diagram", "code") else "code"
        storage = answer.get("storage") if isinstance(answer.get("storage"), dict) and kind_ == "app" else {}
        return out | {"type": kind_, "language": str(answer.get("language") or "")[:40] or None,
                      "content": str(answer.get("content") or ""), "storage": storage}
    boards = []
    for board in answer.get("boards") or []:
        if not isinstance(board, dict) or not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,47}", str(board.get("slug") or "")):
            continue
        boards.append({"slug": board["slug"], "title": str(board.get("title") or board["slug"])[:120],
                       "w": _size(board.get("w"), 800), "h": _size(board.get("h"), 600), "grows": bool(board.get("grows")),
                       "label": str(board.get("label") or "")[:80], "css": str(board.get("css") or ""), "source": str(board.get("source") or "")})
    assets = [a for a in (answer.get("assets") or []) if isinstance(a, str) and ASSET_NAME.fullmatch(a)]
    fonts = [{"folder": f["folder"], "file": f["file"]} for f in (answer.get("fonts") or [])
             if isinstance(f, dict) and _font_ok(f.get("folder") or "", f.get("file") or "")]
    return out | {"boards": boards[:200], "assets": assets[:500], "fonts": fonts[:40]}


def _size(value, default: int) -> int:
    return int(value) if isinstance(value, (int, float)) and 1 <= value <= 20000 else default


async def _fetch_files(row: dict, key: str, cached: dict, folder: Path) -> None:
    """Pictures and fonts a design uses, fetched once each (their names are content hashes or fixed font files). Files the
    design no longer uses are deleted, and all of them together stay under MAX_ITEM_FILE_BYTES (security review
    2026-12-13: a sharer could otherwise fill this disk)."""
    wanted = {folder / "assets" / name: f"/s/a/asset/{name}" for name in cached["assets"]}
    wanted |= {folder / "fonts" / f["folder"] / f["file"]: f"/s/a/font/{f['folder']}/{f['file']}" for f in cached["fonts"]}
    for sub in ("assets", "fonts"):
        for old in (folder / sub).rglob("*") if (folder / sub).is_dir() else ():
            if old.is_file() and old not in wanted:
                old.unlink(missing_ok=True)
    used = sum(p.stat().st_size for p in wanted if p.is_file())
    for target, path in wanted.items():
        if target.is_file():
            continue
        room = MAX_ITEM_FILE_BYTES - used
        if room <= 0:
            break
        status, body, _ = await _call("GET", f"{row['origin']}{path}", key=key, limit=min(MAX_FILE_BYTES, room))
        if status == 200:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(body)
            used += len(body)


# -- showing it (always sandboxed, never with network) ---------------------------------------------------------------------

def frame(item_id: str, origin: str) -> tuple[str, str]:
    """(page, Content-Security-Policy) for a shared make: the same read-only frame the sharer's /s/ page serves."""
    from core import share_view
    cached = _read_meta(item_id)
    if not cached or cached.get("kind") != "make":
        raise SharedError("Not fetched yet.", 404)
    return share_view.frame_from(cached["type"], cached["title"], cached.get("content", ""), cached.get("storage") or {}, origin)


def board_page(item_id: str, slug: str) -> tuple[str, str]:
    """(page, Content-Security-Policy) for one board of a shared design: its style and HTML, with its pictures and fonts
    read from this item's own folder, and no script at all."""
    cached = _read_meta(item_id)
    board = next((b for b in (cached or {}).get("boards", []) if b["slug"] == slug), None)
    if board is None:
        raise SharedError("No such board.", 404)
    base = f"/api/shared-with-me/{item_id}"
    css = re.sub(r'url\("[^"]*?/(?P<folder>[A-Za-z0-9_.-]+)/(?P<file>[A-Za-z0-9_.-]+\.(?:woff2?|ttf|otf))"\)',
                 lambda m: f'url("{base}/font/{m.group("folder")}/{m.group("file")}")', board["css"])
    swap = lambda text: re.sub(r"assets/([0-9a-f]{64}\.(?:png|jpe?g|gif|webp|svg|woff2?|ttf|otf))", lambda m: f"{base}/asset/{m.group(1)}", text)
    page = ('<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="x-dns-prefetch-control" content="off">'
            f"<style>{swap(css)}</style></head><body>{swap(board['source'])}</body></html>")
    policy = (f"default-src 'none'; style-src 'unsafe-inline'; img-src data: {base}/asset/; font-src {base}/font/; "
              "script-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; object-src 'none'; "
              "frame-ancestors 'self'; sandbox")
    return page, policy


def file_path(item_id: str, *parts: str) -> Path:
    """A cached picture (`asset`, name) or font (`font`, folder, file) of a shared design; LookupError otherwise."""
    folder = _folder(item_id)
    if parts[:1] == ("asset",) and len(parts) == 2 and ASSET_NAME.fullmatch(parts[1]):
        path = folder / "assets" / parts[1]
    elif parts[:1] == ("font",) and len(parts) == 3 and _font_ok(parts[1], parts[2]):
        path = folder / "fonts" / parts[1] / parts[2]
    else:
        raise LookupError("not found")
    if not path.is_file():
        raise LookupError("not found")
    return path


# -- editing and leaving -------------------------------------------------------------------------------------------------

async def edit(item_id: str, *, base_version: int, content: Optional[str] = None, board: Optional[str] = None,
               html: Optional[str] = None) -> dict:
    """An editor's change, sent to the sharer's Kairos as a new version. Viewers never get here (their Kairos says so
    too: the role is checked on both sides)."""
    row = _row(item_id)
    if row.get("role") != "editor":
        raise SharedError("This was shared with you to view, not to edit.", 403)
    if row.get("ended"):
        raise SharedError("This share has ended.", 410)
    body = {"base_version": int(base_version)}
    if row["kind"] == "make":
        body["content"] = content if isinstance(content, str) else ""
    else:
        body |= {"board": board, "html": html}
    status, answer, _ = await _call("POST", f"{row['origin']}/s/a/edit", key=secret_storage.decrypt(row["key"]), body=body, limit=64 * 1024)
    if status != 200:
        raise _refusal(status, answer)
    await sync(item_id)
    return summary(item_id)


async def remove(item_id: str) -> None:
    """Remove it here, and tell the sharer's Kairos this install stopped using its key (best effort)."""
    row = _row(item_id)
    try:
        await _call("POST", f"{row['origin']}/s/a/leave", key=secret_storage.decrypt(row["key"]), body={}, limit=16 * 1024)
    except SharedError:
        pass
    with _lock:
        data = _load()
        data["items"].pop(item_id, None)
        _save(data)
    shutil.rmtree(_folder(item_id), ignore_errors=True)
