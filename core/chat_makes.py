"""Makes: the apps, documents, diagrams and code a chat makes, kept with their versions (Makes unit B, 2026-11-29).

Spec: design-flow-spec, section 4 units B and D and section 5 (security), with David's decisions D2 (fully offline), D3
(export as one self-contained HTML file), D4 (personal per-make storage through the bridge) and D5 (apps cannot call
the model).

    <account>/makes/<id>/make.json     the make: {id, session_id, owner, type, title, language, created, updated,
                                       latest, versions: [{n, at, by, bytes, name, pinned}]}
    <account>/makes/<id>/v/<n>.txt     each kept version's content

A make belongs to the chat that made it (session_id) and to that chat's owner. Models reach it through the tools in
core/make_tools.py, which pass the chat from the trusted tool context, never from their arguments; people reach it
through routes/make_routes.py, which check the signed-in owner. Every change is a new version (50 kept; a named
version is pinned and never pruned, and the latest is always kept), and tells listeners, which announce
`make_changed` on the chat's live feed.

An app runs in an iframe sandboxed `allow-scripts allow-forms` with no same-origin right, served by the frame route
with the policy below in its header (sandbox too, so the address opened on its own is still sandboxed). It loads
scripts only from Kairos's own vendored folder (React, ReactDOM, Sucrase for JSX, KairosChart), connects nowhere,
opens no frames, has no browser storage (its origin is opaque; it keeps data through the bridge) and holds no secret
or personal data: the page is exactly the
model's HTML with Kairos's head placed first. Its only way out is the host bridge (static/js/makesBridge.js): an error
report, a line put in the composer (never sent by itself), a link offered after a click, and its own storage.
"""
from __future__ import annotations

import json
import re
import secrets
import shutil
import threading
import time
from pathlib import Path
from typing import Callable, Optional

from core.frame_style import FRAME_SCROLLBARS
from core import accounts
from core.atomic_io import read_json, write_json_atomic
from core.constants import STATIC_DIR

MAKES_DIR = None  # test override; normally the current account's makes folder
TYPES = ("app", "document", "diagram", "code")
TYPE_NAMES = {"app": "App", "document": "Document", "diagram": "Diagram", "code": "Code"}
MAX_BYTES = 256 * 1024
MAX_TITLE = 80
MAX_NAME = 60
VERSIONS_KEPT = 50
MAX_EDITS = 20
MAX_ERROR_CHARS = 4000
MAKE_ID = re.compile(r"[a-f0-9]{12}")
LANGUAGE = re.compile(r"[a-z0-9][a-z0-9+#.-]{0,19}")
SANDBOX = "allow-scripts allow-forms"
VENDOR = "/static/vendor/makes/"
VENDOR_DIR = Path(STATIC_DIR) / "vendor" / "makes"
LIBS = {"react": "react.production.min.js", "react-dom": "react-dom.production.min.js", "jsx": "sucrase.min.js",
        "runtime": "makes-runtime.js", "chart": "kairos-chart.js"}
_SHIM_FILE = Path(STATIC_DIR) / "js" / "makesBridge.js"
CHANNEL = re.compile(r"^[A-Za-z0-9_-]{4,40}$")

_locks: dict[str, threading.RLock] = {}
_locks_guard = threading.Lock()
_listeners: list[Callable[[dict], None]] = []


class MakeError(ValueError):
    """A refused change: the text says why and what is valid. Nothing was saved."""


def makes_dir() -> str:
    return MAKES_DIR or accounts.path("makes")


def on_change(listener: Callable[[dict], None]) -> None:
    _listeners.append(listener)


def _lock(make_id: str) -> threading.RLock:
    with _locks_guard:
        return _locks.setdefault(make_id, threading.RLock())


def _folder(make_id: str) -> Path:
    if not isinstance(make_id, str) or not MAKE_ID.fullmatch(make_id):
        raise LookupError("No such make.")
    return Path(makes_dir(), make_id)


def _now() -> float:
    return round(time.time(), 3)


# -- validation -----------------------------------------------------------------------------------------------

def _title(value) -> str:
    text = " ".join(str(value or "").split())[:MAX_TITLE]
    return text or "Untitled"


def _type(value) -> str:
    kind = str(value or "").strip().lower()
    if kind not in TYPES:
        raise MakeError(f"type is one of {', '.join(TYPES)}.")
    return kind


def _language(value, kind: str) -> Optional[str]:
    if kind != "code" or value in (None, ""):
        return None
    text = str(value).strip().lower()
    if not LANGUAGE.fullmatch(text):
        raise MakeError("language is a short name such as python, javascript or sql.")
    return text


def validate_content(kind: str, content) -> str:
    if not isinstance(content, str) or not content.strip():
        raise MakeError("content is empty: pass the whole " + ("HTML document" if kind == "app" else "text") + ".")
    if "\x00" in content:
        raise MakeError("content holds a null character.")
    size = len(content.encode("utf-8", "replace"))
    if size > MAX_BYTES:
        raise MakeError(f"A make is limited to {MAX_BYTES // 1024} KB (this one is {size // 1024} KB). Make it smaller.")
    if kind == "diagram" and not re.match(r"\s*(<\?xml[^>]*>\s*)?(<!--.*?-->\s*)*<svg[\s>]", content, re.S | re.I):
        raise MakeError("A diagram is one SVG document: content starts with <svg.")
    return content


def lint(kind: str, content: str) -> list[str]:
    """What will not work in an app's sandbox, said before the person finds out."""
    if kind != "app":
        return []
    notes = []
    external = sorted(set(re.findall(r"""<(?:script|link|img|iframe)\b[^>]*?\b(?:src|href)\s*=\s*["']?(https?:)?//([^/"'\s>]+)""", content, re.I)))
    if external:
        hosts = ", ".join(sorted({host for _, host in external})[:5])
        notes.append(f"It loads files from {hosts}: apps run offline, so these will not load. Use the libraries Kairos "
                     f"serves ({VENDOR}react.production.min.js, react-dom.production.min.js, kairos-chart.js, or "
                     "<script type=\"text/jsx\"> for JSX) and inline everything else.")
    if re.search(r"\b(localStorage|sessionStorage|indexedDB)\b", content):
        notes.append("It uses browser storage, which an app does not have (accessing it throws). Keep data with "
                     "window.kairos.storage instead (get, set, remove, keys, clear; each returns a Promise; 5 MB per app).")
    if re.search(r"\b(fetch|XMLHttpRequest|WebSocket|EventSource)\s*\(", content) or "new WebSocket" in content:
        notes.append("It tries to connect to the network, which an app cannot do. Put the data in the page.")
    if re.search(r"\b(alert|confirm|prompt)\s*\(", content):
        notes.append("alert, confirm and prompt do nothing in an app's sandbox. Show messages in the page instead.")
    return notes


# -- reading ------------------------------------------------------------------------------------------------------

def exists(make_id: str) -> bool:
    try:
        return (_folder(make_id) / "make.json").is_file()
    except LookupError:
        return False


def get(make_id: str) -> dict:
    data = read_json(str(_folder(make_id) / "make.json"), None)
    if not isinstance(data, dict):
        raise LookupError("No such make.")
    return _number_apart(make_id, data)


def _kept_copy(folder: Path, n: int) -> Path:
    """A branch's own second copy, under a name an older Kairos never writes."""
    return folder / "v" / f"kept-{int(n)}.txt"


def _number_apart(make_id: str, data: dict) -> dict:
    """A Kairos from before branches (2.3) numbers its next version one after `latest`, so it can take a branch's number
    and write over its file. The branch then gets a free number and its text back from its second copy."""
    ordinary = {v["n"] for v in data["versions"] if not v.get("branch")}
    if not any(v.get("branch") and v["n"] in ordinary for v in data["versions"]):
        return data
    folder = _folder(make_id)
    with _lock(make_id):
        data = read_json(str(folder / "make.json"), None) or data
        ordinary = {v["n"] for v in data["versions"] if not v.get("branch")}
        for v in [v for v in data["versions"] if v.get("branch") and v["n"] in ordinary]:
            copy = _kept_copy(folder, v["n"])
            if not copy.is_file():
                data["versions"].remove(v)   # its text is gone: a row that would show another version's text is worse
                continue
            n = max(x["n"] for x in data["versions"]) + 1
            _write_version(folder, n, copy.read_text(encoding="utf-8"))
            copy.replace(_kept_copy(folder, n))
            v["n"] = n
        write_json_atomic(str(folder / "make.json"), data)
    return data


def content(make_id: str, n: Optional[int] = None) -> str:
    data = get(make_id)
    n = data["latest"] if n is None else n
    if not any(v["n"] == n for v in data["versions"]):
        raise LookupError(f"Version {n} of this make is not kept. Kept versions: "
                          + ", ".join(str(v["n"]) for v in data["versions"][-12:]) + ".")
    return (_folder(make_id) / "v" / f"{int(n)}.txt").read_text(encoding="utf-8")


def summary(data: dict) -> dict:
    return {"id": data["id"], "session_id": data.get("session_id"), "type": data["type"], "title": data["title"],
            "language": data.get("language"), "created": data["created"], "updated": data["updated"],
            "latest": data["latest"], "url": f"/makes/{data['id']}",
            "versions": [{k: v.get(k) for k in ("n", "at", "by", "bytes", "name", "pinned")}
                         | {k: v[k] for k in ("parent", "branch", "restored_from") if k in v} for v in data["versions"]]}


def list_all() -> list[dict]:
    root = Path(makes_dir())
    if not root.is_dir():
        return []
    out = []
    for folder in root.iterdir():
        if folder.is_dir() and MAKE_ID.fullmatch(folder.name):
            data = read_json(str(folder / "make.json"), None)
            if isinstance(data, dict):
                out.append(data)
    return sorted(out, key=lambda d: d.get("updated") or 0, reverse=True)


# Which makes each chat has (fix pass, review L5): {session_id: [make ids]}, kept beside the makes so a chat's lookup reads
# only its own makes, not every make in the account. Rebuilt from the folders when it is missing or unreadable.
_index_lock = threading.Lock()


def _index_path() -> Path:
    return Path(makes_dir()) / "index.json"


def _index() -> dict:
    data = read_json(str(_index_path()), None)
    if isinstance(data, dict) and all(isinstance(v, list) for v in data.values()):
        return data
    rebuilt: dict = {}
    for make in list_all():
        rebuilt.setdefault(make.get("session_id") or "", []).append(make["id"])
    if Path(makes_dir()).is_dir():
        write_json_atomic(str(_index_path()), rebuilt)
    return rebuilt


def _index_change(session_id: str, make_id: str, add: bool) -> None:
    with _index_lock:
        data = _index()
        ids = [i for i in data.get(session_id, []) if i != make_id] + ([make_id] if add else [])
        if ids:
            data[session_id] = ids
        else:
            data.pop(session_id, None)
        write_json_atomic(str(_index_path()), data)


def for_session(session_id: Optional[str]) -> list[dict]:
    """A chat's makes, the most recently changed first."""
    if not session_id:
        return []
    with _index_lock:
        ids = list(_index().get(session_id, []))
    out = []
    for make_id in ids:
        try:
            data = get(make_id)
        except LookupError:
            continue
        if data.get("session_id") == session_id:
            out.append(data)
    return sorted(out, key=lambda d: d.get("updated") or 0, reverse=True)


def require_chat(make_id: str, session_id: Optional[str]) -> dict:
    """The make, when this chat made it. A chat never reads or changes another chat's make."""
    data = get(make_id)
    if not session_id or data.get("session_id") != session_id:
        raise LookupError("No such make in this chat.")
    return data


def require_user(make_id: str, user: Optional[str], is_admin: bool) -> dict:
    """The make, when this person owns it (an admin reaches every make, as with designs)."""
    data = get(make_id)
    if user is None or (data.get("owner") != user and not is_admin):
        raise LookupError("No such make.")
    return data


# -- changing -----------------------------------------------------------------------------------------------------

def _write_version(folder: Path, n: int, text: str) -> None:
    (folder / "v").mkdir(parents=True, exist_ok=True)
    path = folder / "v" / f"{n}.txt"
    tmp = path.with_suffix(".tmp")
    tmp.write_text(text, encoding="utf-8")
    tmp.replace(path)


def _prune(folder: Path, data: dict) -> None:
    """Keep the latest version, every named (pinned) one and the newest others, VERSIONS_KEPT in all."""
    versions = data["versions"]
    if len(versions) <= VERSIONS_KEPT:
        return
    keep = {v["n"] for v in versions if v.get("pinned") or v.get("branch")} | {data["latest"]}
    for v in reversed(versions):
        if len(keep) >= VERSIONS_KEPT:
            break
        keep.add(v["n"])
    for v in versions:
        if v["n"] not in keep:
            (folder / "v" / f"{v['n']}.txt").unlink(missing_ok=True)
    data["versions"] = [v for v in versions if v["n"] in keep]


def _announce(data: dict, by: str) -> None:
    packet = {"makeId": data["id"], "sessionId": data.get("session_id"), "version": data["latest"], "makeType": data["type"],
              "title": data["title"], "by": by}
    for listener in list(_listeners):
        try:
            listener(packet)
        except Exception:
            pass


def create(session_id: str, owner: str, kind, title, text, *, by: str, language=None, shared_by=None) -> tuple[dict, list[str]]:
    if not session_id:
        raise MakeError("A make belongs to a chat; this call has none.")
    kind = _type(kind)
    text = validate_content(kind, text)
    make_id = secrets.token_hex(6)
    folder = _folder(make_id)
    now = _now()
    data = {"id": make_id, "session_id": session_id, "owner": owner, "type": kind, "title": _title(title),
            "language": _language(language, kind), "created": now, "updated": now, "latest": 1,
            "versions": [{"n": 1, "at": now, "by": str(by)[:60], "bytes": len(text.encode("utf-8")), "name": None, "pinned": False}]}
    if shared_by:
        # A copy from the shared library (Library phase 4): its title is another person's words, so prompt_title fences it.
        data["shared_by"] = str(shared_by)[:60]
    with _lock(make_id):
        folder.mkdir(parents=True, exist_ok=False)
        _write_version(folder, 1, text)
        write_json_atomic(str(folder / "make.json"), data)
    _index_change(session_id, make_id, True)
    _announce(data, by)
    return data, lint(kind, text)


def apply_edits(text: str, edits) -> str:
    """find/replace edits, applied in order; each `find` must match the text exactly once. All or nothing."""
    if isinstance(edits, str):
        try:
            edits = json.loads(edits)
        except ValueError:
            raise MakeError("edits is a list of {find, replace}.") from None
    if isinstance(edits, dict):
        edits = [edits]
    if not isinstance(edits, list) or not edits:
        raise MakeError("edits is a list of {find, replace}.")
    if len(edits) > MAX_EDITS:
        raise MakeError(f"At most {MAX_EDITS} edits in one call.")
    for number, edit in enumerate(edits, 1):
        find = edit.get("find") if isinstance(edit, dict) else None
        replace = edit.get("replace") if isinstance(edit, dict) else None
        if not isinstance(find, str) or not find or not isinstance(replace, str):
            raise MakeError(f"Edit {number}: each edit is {{find, replace}}, both text: find is the exact text to change and "
                            "replace what goes there (an empty replace deletes it).")
        # Overlapping matches count too: "aa" is in "aaa" twice (review L6).
        count = sum(1 for _ in re.finditer("(?=" + re.escape(find) + ")", text))
        if count != 1:
            raise MakeError(f"Edit {number}: find matched {count} times; it must match exactly once. Copy the text "
                            "exactly from make_read and add a little of the text around it." if count else
                            f"Edit {number}: find was not found. Copy the text exactly from make_read (it is case and "
                            "space sensitive).")
        text = text.replace(find, replace, 1)
    return text


def update(make_id: str, session_id: Optional[str], *, text=None, edits=None, title=None, by: str,
           base: Optional[int] = None, restored_from: Optional[int] = None, by_person: bool = False) -> dict:
    """A new version from whole content or find/replace edits; a new title alone renames it without a version.
    Empty values count as not given ("" content, [] edits, "" title): strict and small models fill every field, so only
    a real conflict (both content and edits) is refused (review M2). Returns {make, version, notes, unchanged, renamed}.
    `by_person`: their own save, never held to the part a request in the chat named (core/chat_scope.py)."""
    text = None if text is None or (isinstance(text, str) and not text.strip()) else text
    edits = None if edits is None or (isinstance(edits, (list, dict, str)) and not edits) else edits
    title = None if title is None or not str(title).strip() else title
    # One lock from reading the current version to writing the next (review N4, 2026-11-30): two updates close together
    # (a popped-out window and the main one, or a retried tool call) never both build on the same version.
    with _lock(make_id):
        data = require_chat(make_id, session_id)
        if text is None and edits is None and title is None:
            raise MakeError("Pass content (the whole new version) or edits ({find, replace} list), or a new title.")
        if text is not None and edits is not None:
            raise MakeError("Pass content or edits, not both.")
        # One revision model (2.4.0 Chats §4, host feature makes_revisions): a caller that names the revision its change
        # was built on (`base`) and finds the make has moved on keeps its change as a branch of that revision: the
        # latest does not move and nothing the other writer made is overwritten. Without `base` it is as it was.
        conflict = base is not None and base != data["latest"]
        if conflict and not any(v["n"] == base for v in data["versions"]):
            raise LookupError(f"Version {base} of this make is not kept.")
        current = content(make_id, base if conflict else None)
        new = apply_edits(current, edits) if edits is not None else current if text is None else text
        new = validate_content(data["type"], new)
        scoped = bool(session_id) and not by_person and restored_from is None and _scoped_on()
        if scoped:
            from core import chat_scope
            chat_scope.check_make(session_id, make_id, data["latest"], current, new)
        new_title = _title(title) if title else data["title"]
        if new == current and new_title == data["title"]:
            return {"make": data, "version": data["latest"], "notes": [], "unchanged": True, "renamed": False}
        folder = _folder(make_id)
        if conflict and new != current:
            n = max(v["n"] for v in data["versions"]) + 1
            now = _now()
            _write_version(folder, n, new)
            _kept_copy(folder, n).write_text(new, encoding="utf-8")
            data["versions"].append({"n": n, "at": now, "by": str(by)[:60], "bytes": len(new.encode("utf-8")),
                                     "name": None, "pinned": False, "parent": base, "branch": True})
            data["updated"] = now
            _prune(folder, data)
            write_json_atomic(str(folder / "make.json"), data)
            _announce(data, by)
            return {"make": data, "version": n, "notes": lint(data["type"], new), "unchanged": False,
                    "renamed": False, "conflict": True, "branch": n, "base": base, "latest": data["latest"]}
        renamed = new == current
        if renamed:
            # Only the title changed: a rename, not a version that looks the same as the one before it (review L6).
            data.update(title=new_title, updated=_now())
            write_json_atomic(str(folder / "make.json"), data)
        else:
            n = max(v["n"] for v in data["versions"]) + 1
            now = _now()
            _write_version(folder, n, new)
            row = {"n": n, "at": now, "by": str(by)[:60], "bytes": len(new.encode("utf-8")), "name": None, "pinned": False}
            if restored_from is not None:
                row["restored_from"] = restored_from
            data["versions"].append(row)
            data.update(latest=n, updated=now, title=new_title)
            _prune(folder, data)
            write_json_atomic(str(folder / "make.json"), data)
            if scoped:
                chat_scope.saved(session_id, make_id, n, current, new)
    if renamed:
        _announce(data, by)
        return {"make": data, "version": data["latest"], "notes": [], "unchanged": False, "renamed": True}
    _announce(data, by)
    return {"make": data, "version": n, "notes": lint(data["type"], new), "unchanged": False, "renamed": False}


def restore(make_id: str, session_id: Optional[str], n: int, *, by: str) -> dict:
    """Restore a kept revision: its content becomes a NEW revision on top of the latest, marked `restored_from`. Nothing
    earlier changes, so a file exported from any revision stays what it was (2.4.0 Chats §4, makes_revisions). Same
    answer as update(); `unchanged` when the latest already holds that content."""
    with _lock(make_id):
        data = require_chat(make_id, session_id)
        if not any(v["n"] == n for v in data["versions"]):
            raise LookupError(f"Version {n} of this make is not kept.")
        return update(make_id, session_id, text=content(make_id, n), by=by, restored_from=n)


def adopt_branch(make_id: str, session_id: Optional[str], n: int, *, by: str) -> dict:
    """Apply a kept branch (a change the person made on an older revision while the make moved on) on top of the latest:
    its content becomes a new revision, `restored_from` the branch, and the branch stops being one (it stays in the
    history, no longer protected from pruning). The person has compared them first; this is the person's choice."""
    with _lock(make_id):
        data = require_chat(make_id, session_id)
        row = next((v for v in data["versions"] if v["n"] == n and v.get("branch")), None)
        if row is None:
            raise LookupError(f"Version {n} is not a kept branch of this make.")
        result = update(make_id, session_id, text=content(make_id, n), by=by, restored_from=n)
        data = get(make_id)
        for v in data["versions"]:
            if v["n"] == n:
                v.pop("branch", None)
                _kept_copy(_folder(make_id), n).unlink(missing_ok=True)
        write_json_atomic(str(_folder(make_id) / "make.json"), data)
        return result | {"make": data}


def export_info(make_id: str, n: Optional[int] = None) -> dict:
    """What an export of one revision is, for the person to see before and after downloading it: the file name, its
    format, and the revision's status (`latest`, `earlier` or `branch`)."""
    data = get(make_id)
    n = data["latest"] if n is None else n
    row = next((v for v in data["versions"] if v["n"] == n), None)
    if row is None:
        raise LookupError(f"Version {n} of this make is not kept.")
    name, _ = export_html(make_id, n)
    status = "branch" if row.get("branch") else "latest" if n == data["latest"] else "earlier"
    return {"revision": n, "filename": name, "format": "html", "status": status}


def name_version(make_id: str, n: int, name: Optional[str]) -> dict:
    """Name a version (it is then pinned and never pruned), or clear its name with None."""
    with _lock(make_id):
        data = get(make_id)
        version = next((v for v in data["versions"] if v["n"] == n), None)
        if version is None:
            raise LookupError(f"Version {n} of this make is not kept.")
        clean = " ".join(str(name or "").split())[:MAX_NAME] or None
        version.update(name=clean, pinned=bool(clean))
        write_json_atomic(str(_folder(make_id) / "make.json"), data)
    return data


def delete(make_id: str) -> None:
    with _lock(make_id):
        try:
            session_id = get(make_id).get("session_id") or ""
        except LookupError:
            session_id = None
        shutil.rmtree(_folder(make_id), ignore_errors=True)
    if session_id is not None:
        _index_change(session_id, make_id, False)
    from core import share_store   # a deleted make's invites and links end for good (Share build)
    share_store.item_removed("make", make_id, "deleted")


# -- the gallery, copies and the trash (Makes unit D, 2026-11-30) ----------------------------------------------------
#
# Library > Makes lists every make a person owns, from every chat. A duplicate is an independent make in the same chat:
# the shown version becomes its version 1, with its own history and empty storage. A remix is the same copy in a new
# chat. A make is deleted only to the account's trash (core/content_trash.py moves its folder, storage and all, and
# calls left_index/joined_index), never removed here.

EXCERPT_CHARS = 600


def visible(data: dict, user: Optional[str], is_admin: bool) -> bool:
    return user is not None and (is_admin or data.get("owner") == user)


def gallery_row(data: dict) -> dict:
    """A make as a gallery card: its summary, owner, and for a document or code the start of its latest version (the
    card's picture; a diagram's card loads its SVG, an app's comes from the desktop render worker)."""
    row = summary(data) | {"owner": data.get("owner")}
    if data["type"] in ("document", "code"):
        try:
            row["excerpt"] = content(data["id"])[:EXCERPT_CHARS]
        except (LookupError, OSError):
            row["excerpt"] = ""
    return row


def copy(make_id: str, *, owner: str, session_id: str, by: str, version: Optional[int] = None,
         title: Optional[str] = None) -> dict:
    """An independent copy of one version (the latest unless given): a new make, version 1, its own history and no
    storage. The source is only read."""
    data = get(make_id)
    text = content(make_id, version)
    new, _ = create(session_id, owner, data["type"], title or f"{data['title']} (copy)", text, by=by,
                    language=data.get("language"))
    return new


def joined_index(make_id: str) -> None:
    """A make came back from the trash: its chat lists it again."""
    data = get(make_id)
    _index_change(data.get("session_id") or "", make_id, True)


def left_index(make_id: str, session_id: Optional[str]) -> None:
    """A make went to the trash: its chat no longer lists it."""
    _index_change(session_id or "", make_id, False)


# -- an app's own storage (decision D4: personal, per make) ------------------------------------------------------
#
# An app keeps key-value data through the bridge (window.kairos.storage), never browser storage, which its opaque
# origin does not have. One file per make (<make>/storage.json), so it moves with the make to the trash and back, and
# a duplicate or remix starts empty. Only the make's owner reaches it (routes/make_routes.py), and the pane names the
# make, never the app, so an app reads and writes only its own. 5 MB per make, counted as the stored JSON.

STORAGE_QUOTA = 5 * 1024 * 1024
MAX_KEY = 200
MAX_KEYS = 1000
MAX_DEPTH = 32          # how deep a stored value's lists and objects may nest
STORAGE_OPS = ("get", "set", "remove", "keys", "clear")


class QuotaError(MakeError):
    """A write that would take the make's storage past its quota; nothing was saved."""


def _storage_file(make_id: str) -> Path:
    return _folder(make_id) / "storage.json"


def _storage(make_id: str) -> dict:
    data = read_json(str(_storage_file(make_id)), None)
    return data if isinstance(data, dict) else {}


def _storage_text(values: dict) -> bytes:
    """The stored file exactly: compact JSON, UTF-8. The quota counts these bytes and nothing else is written (fix
    pass, review M1: an indented, ASCII-escaped file could be many times what was counted)."""
    return json.dumps(values, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def storage_bytes(values: dict) -> int:
    return len(_storage_text(values))


def _depth_ok(value, depth: int = 0) -> bool:
    """No list or object nests deeper than MAX_DEPTH (checked without recursion, so a deep value cannot overflow it)."""
    stack = [(value, depth)]
    while stack:
        item, level = stack.pop()
        if isinstance(item, (list, dict)):
            if level >= MAX_DEPTH:
                return False
            stack.extend((child, level + 1) for child in (item.values() if isinstance(item, dict) else item))
    return True


def _write_storage(make_id: str, data: bytes) -> None:
    """Atomically replace the storage file with exactly `data`."""
    import os
    from core.atomic_io import _replace, temp_beside
    path = str(_storage_file(make_id))
    fd, tmp = temp_beside(path)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        _replace(tmp, path)
    except Exception:
        if os.path.exists(tmp):
            os.remove(tmp)
        raise


def _key(key) -> str:
    if not isinstance(key, str) or not key or len(key) > MAX_KEY or "\x00" in key:
        raise MakeError(f"A storage key is text, 1 to {MAX_KEY} characters.")
    return key


def storage(make_id: str, op: str, key=None, value=None) -> dict:
    """One storage call: get {key} -> {value}, set {key, value} -> {ok, used}, remove {key} -> {ok, used}, keys ->
    {keys}, clear -> {ok}. A value is any JSON value. Refused calls (MakeError, QuotaError) change nothing."""
    if op not in STORAGE_OPS:
        raise MakeError(f"op is one of {', '.join(STORAGE_OPS)}.")
    with _lock(make_id):
        get(make_id)
        values = _storage(make_id)
        if op == "get":
            return {"value": values.get(_key(key))}
        if op == "keys":
            return {"keys": sorted(values)}
        if op == "clear":
            _storage_file(make_id).unlink(missing_ok=True)
            return {"ok": True, "used": 0, "quota": STORAGE_QUOTA}
        key = _key(key)
        if op == "remove":
            values.pop(key, None)
        else:
            if not _depth_ok(value):
                raise MakeError(f"A stored value nests lists and objects at most {MAX_DEPTH} deep.")
            try:
                json.dumps(value, allow_nan=False)
            except (TypeError, ValueError):
                raise MakeError("A stored value is plain data: text, numbers, true/false, lists or objects.") from None
            if key not in values and len(values) >= MAX_KEYS:
                raise QuotaError(f"An app keeps at most {MAX_KEYS} keys.")
            values[key] = value
        data = _storage_text(values)
        if len(data) > STORAGE_QUOTA:
            raise QuotaError(f"This app's storage is full ({STORAGE_QUOTA // (1024 * 1024)} MB per app). Remove something first.")
        _write_storage(make_id, data)
        return {"ok": True, "used": len(data), "quota": STORAGE_QUOTA}


# -- export: one self-contained HTML file (decision D3 a) ----------------------------------------------------------
#
# The file opens on its own, offline, anywhere: the vendored libraries an app needs are inlined, the policy in its
# head lets it load and connect to nothing, and it carries no Kairos address, token or data (the values an app saved
# in Kairos stay there: the exported app starts empty, then keeps its own in the browser, see export_shim). A
# document is rendered from its Markdown with raw HTML off; a diagram is a picture (a data: <img>, so its own
# scripts never run); code is escaped text.

EXPORT_POLICY = ("default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; "
                 "img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; "
                 "child-src 'none'; worker-src 'none'; object-src 'none'; manifest-src 'none'; base-uri 'none'; "
                 "form-action 'none'")
EXPORT_STATIC_POLICY = EXPORT_POLICY.replace("script-src 'unsafe-inline' 'unsafe-eval'", "script-src 'none'")
# window.kairos for the file on its own: the text lives once, in static/js/makesExportStorage.js between its SHIM
# markers. storage keeps the same API and limits as in Kairos in the browser's localStorage, under one entry per make
# (fix/makes-export-storage, 2026-12-01); send and open do nothing.
_EXPORT_SHIM_FILE = Path(STATIC_DIR) / "js" / "makesExportStorage.js"
EXPORT_MESSAGE_BYTES = 1_000_000     # the bridge's cap on one call (static/js/botsAppBridge.js BRIDGE_LIMITS.maxBytes)


def export_namespace(make_id: str) -> str:
    """The localStorage entry an exported app keeps its values in: one per make (every version and every export of it
    share it; a copy or remix is a new make, so it gets its own), derived from the id so the file names no make."""
    import hashlib
    return "kairos-make:" + hashlib.sha256(f"kairos-export:{make_id}".encode("utf-8")).hexdigest()[:16]


def export_shim(make_id: str) -> str:
    source = _EXPORT_SHIM_FILE.read_text(encoding="utf-8")
    text = source[source.index("/*SHIM-START*/") + len("/*SHIM-START*/"):source.index("/*SHIM-END*/")]
    for name, value in (("__NS__", json.dumps(export_namespace(make_id))), ("__QUOTA__", str(STORAGE_QUOTA)),
                        ("__MAX_KEYS__", str(MAX_KEYS)), ("__KEY_CHARS__", str(MAX_KEY)),
                        ("__MAX_DEPTH__", str(MAX_DEPTH)), ("__MAX_MESSAGE__", str(EXPORT_MESSAGE_BYTES))):
        text = text.replace(name, value)
    return _inline_script(text)


EXPORT_STYLE = (":root{color-scheme:light dark}body{margin:0;font-family:system-ui,sans-serif;line-height:1.55}"
                "main{max-width:820px;margin:0 auto;padding:32px 24px}pre{overflow:auto;padding:16px;border-radius:8px;"
                "background:rgba(127,127,127,.12)}code{font-family:ui-monospace,Consolas,monospace}"
                "img{max-width:100%;height:auto}table{border-collapse:collapse}td,th{border:1px solid rgba(127,127,127,.4);padding:4px 8px}")
_VENDOR_TAG = re.compile(r"""<script\b[^>]*\bsrc\s*=\s*["']?(?:https?://[^/"'\s>]+)?/static/vendor/makes/([a-z0-9.-]+)["']?[^>]*>\s*</script\s*>""", re.I)


def _inline_script(text: str) -> str:
    """A script's text safe inside <script>: no closing tag in any letter case (review L5), no comment opener (which
    would change how it parses)."""
    text = re.sub(r"</(script)", r"<\\/\1", text, flags=re.I)
    return text.replace("<!--", "<\\!--")


def export_html(make_id: str, n: Optional[int] = None) -> tuple[str, str]:
    """(file name, the self-contained HTML) for one version, the latest unless `n`."""
    data = get(make_id)
    n = data["latest"] if n is None else n
    text = content(make_id, n)
    name = (re.sub(r"[^A-Za-z0-9_-]+", "-", data["title"]).strip("-")[:60] or "make") + f"-v{n}.html"
    meta = '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
    if data["type"] == "app":
        own = {m.group(1) for m in _VENDOR_TAG.finditer(text)}
        page = _VENDOR_TAG.sub("", text)
        wanted = libraries(page, "") + [name_ for name_ in LIBS.values() if name_ in own]
        ordered = [name_ for name_ in LIBS.values() if name_ in wanted]
        scripts = "".join("<script>" + _inline_script((VENDOR_DIR / name_).read_text(encoding="utf-8")) + "</script>"
                          for name_ in ordered)
        head = (DNS_PREFETCH_OFF + meta + f'<meta http-equiv="Content-Security-Policy" content="{EXPORT_POLICY}">'
                + "<style>" + BASE_STYLE + "</style><script>" + export_shim(make_id) + "</script>" + scripts)
        return name, "<!doctype html><html><head>" + head + "</head>" + page
    return name, static_page(data["type"], data["title"], text)


def static_page(kind: str, title: str, text: str) -> str:
    """A document, diagram or code make as a self-contained page with scripts off (the export, and a shared copy that
    another Kairos shows: core/shared_with_me.py)."""
    import base64
    import html as html_lib
    title = html_lib.escape(title or "")
    meta = '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
    if kind == "document":
        from markdown_it import MarkdownIt
        body = MarkdownIt("commonmark", {"html": False}).enable("table").render(text)
    elif kind == "diagram":
        body = f'<img alt="{title}" src="data:image/svg+xml;base64,{base64.b64encode(text.encode("utf-8")).decode("ascii")}">'
    else:
        body = f"<pre><code>{html_lib.escape(text)}</code></pre>"
    head = (DNS_PREFETCH_OFF + meta + f'<meta http-equiv="Content-Security-Policy" content="{EXPORT_STATIC_POLICY}">'
            f"<title>{title}</title><style>{EXPORT_STYLE}</style>")
    return f"<!doctype html><html><head>{head}</head><body><main>{body}</main></body></html>"


# -- card pictures (the desktop render worker, as for designs) -------------------------------------------------------

def thumb_path(make_id: str) -> Path:
    return _folder(make_id) / "thumb.png"


# -- the app's frame ----------------------------------------------------------------------------------------------

def csp(origin: str) -> str:
    """The policy an app's page carries, in its header. Scripts: inline ones (the app's own, eval included: it adds
    nothing in an opaque, offline sandbox that already runs inline code, and calculators use it, review L3) and the
    vendored libraries, each named exactly, never the folder: a folder source also matches an encoded ..%2F path that
    the static server folds back out of the folder (review L1). Styles inline; pictures, fonts and media only from data:
    and blob: URLs; no connections, frames, workers, plugins, base changes or form posts. `origin` is Kairos's own.
    A policy cannot stop the frame navigating itself: the desktop shell does that (electron/makesFrameGuard.js)."""
    vendor = " ".join(f"{origin}{VENDOR}{name}" for name in LIBS.values())
    return ("default-src 'none'; "
            f"script-src 'unsafe-inline' 'unsafe-eval' {vendor}; "
            "style-src 'unsafe-inline'; "
            "img-src data: blob:; font-src data:; media-src data: blob:; "
            "connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; "
            "manifest-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'")


def frame_header(origin: str) -> str:
    """The header policy: the page's policy plus `sandbox`, so the frame's address opened on its own is sandboxed too."""
    return csp(origin) + "; sandbox " + SANDBOX


def shim(channel: str) -> str:
    """The bridge script the page runs first (window.kairos). The text lives once, in static/js/makesBridge.js
    between its SHIM markers; the browser's tests and this server read the same copy."""
    if not CHANNEL.match(channel or ""):
        raise MakeError("That channel is not valid.")
    source = _SHIM_FILE.read_text(encoding="utf-8")
    start = source.index("/*SHIM-START*/") + len("/*SHIM-START*/")
    text = source[start:source.index("/*SHIM-END*/")]
    return text.replace("__CHANNEL__", json.dumps(channel)).replace("</script", "<\\/script")


def picker(channel: str) -> str:
    """The element picker (Library phase 4b), added after the shim only when the Library's make tab opens the frame for
    editing. Its text lives once, in static/js/makesBridge.js between its PICKER markers. It sends element paths, names
    and boxes over the bridge, never code; routes/make_routes.py applies an edit only through core/make_patch.py."""
    if not CHANNEL.match(channel or ""):
        raise MakeError("That channel is not valid.")
    source = _SHIM_FILE.read_text(encoding="utf-8")
    start = source.index("/*PICKER-START*/") + len("/*PICKER-START*/")
    text = source[start:source.index("/*PICKER-END*/")]
    return (text.replace("__CHANNEL__", json.dumps(channel)).replace("__ROOT__", json.dumps("body"))
            .replace("</script", "<\\/script"))


# The look an app starts with: the pane's theme (the bridge sets the --k-* variables) under the app's own styles.
BASE_STYLE = (FRAME_SCROLLBARS + ":root{color-scheme:light dark}html,body{min-height:100%}"
              "body{margin:0;background:var(--k-bg,Canvas);color:var(--k-text,CanvasText);"
              "font-family:var(--k-font-sans,system-ui,sans-serif)}")
JSX_SCRIPT = re.compile(r"""<script\b[^>]*\btype\s*=\s*["']?text/(?:jsx|babel|tsx)\b""", re.I)


def libraries(html: str, origin: str = "") -> list[str]:
    """The vendored scripts Kairos adds to an app's head: React, ReactDOM and the JSX runtime when the page has a
    <script type="text/jsx">, KairosChart when it names it. A page that already loads Kairos's own copy keeps its tag."""
    wanted = []
    uses_jsx = bool(JSX_SCRIPT.search(html))
    if uses_jsx or re.search(r"\bReact(DOM)?\.", html):
        wanted += ["react", "react-dom"]
    if uses_jsx:
        wanted += ["jsx", "runtime"]
    if "KairosChart" in html:
        wanted.append("chart")
    # A library is the page's own only when a real <script src>, outside a comment, loads Kairos's own copy: a relative
    # /static/vendor/makes/<name>, or that path on Kairos's origin. A name merely mentioned, or a CDN copy the policy will
    # refuse, leaves Kairos's copy in (review L7 and N5, 2026-11-30).
    loaded = set()
    for match in re.finditer(r"""<script\b[^>]*\bsrc\s*=\s*["']?([^"'\s>]+)""", re.sub(r"<!--.*?(-->|$)", "", html, flags=re.S), re.I):
        src = match.group(1)
        path = src if src.startswith("/") and not src.startswith("//") else src[len(origin):] if origin and src.startswith(origin + "/") else ""
        if path.startswith(VENDOR):
            loaded.add(path[len(VENDOR):])
    return [LIBS[name] for name in wanted if LIBS[name] not in loaded]


DNS_PREFETCH_OFF = '<meta http-equiv="x-dns-prefetch-control" content="off">'


def frame_document(html: str, origin: str, channel: str, edit: bool = False) -> str:
    """The page the frame loads: Kairos's head at the very start (the policy as a meta tag too, the bridge, the base look
    and any vendored libraries the page needs), then the app's HTML exactly as the model wrote it. The head is placed
    before anything of the model's rather than searched for, so a "<head>" in a comment or a string cannot move it
    (review L2); the browser folds the model's own <html> and <head> into this document. Nothing else is added: no
    data, no token, no secret."""
    # The meta copy leaves out frame-ancestors, which only a header can carry (the browser ignores it in a meta tag, noisily).
    policy = csp(origin).replace("; frame-ancestors 'self'", "").replace("&", "&amp;").replace('"', "&quot;")
    scripts = "".join(f'<script src="{origin}{VENDOR}{name}"></script>' for name in libraries(html, origin))
    # DNS prefetch off before anything else (re-review 2 R1): once off it cannot be turned back on, and it stops a link's
    # href being looked up. <link rel=dns-prefetch> ignores it; the desktop shell turns that off in the guest's renderers
    # (electron/makesFrameGuard.js GUEST_ARGUMENTS). The frame route sends X-DNS-Prefetch-Control: off as well.
    head = (DNS_PREFETCH_OFF + '<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' + policy + '">'
            '<meta name="viewport" content="width=device-width, initial-scale=1">'
            "<style>" + BASE_STYLE + "</style><script>" + shim(channel) + "</script>"
            + ("<script>" + picker(channel) + "</script>" if edit else "") + scripts)
    return "<!doctype html><html><head>" + head + "</head>" + html


def vendor_problems() -> list[str]:
    """The vendored files against VENDORED.txt: a listed file missing or changed, or a file that is not listed."""
    import hashlib
    listing = (VENDOR_DIR / "VENDORED.txt").read_text(encoding="utf-8")
    wanted = dict(re.findall(r"^\s+(\S+)\s+[\d,]+\s+sha256 ([0-9a-f]{64})\s*$", listing, re.M))
    problems = []
    for rel, digest in wanted.items():
        path = VENDOR_DIR / rel
        if not path.is_file():
            problems.append(f"{rel} is missing.")
        elif hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            problems.append(f"{rel} does not match its recorded hash.")
    for path in VENDOR_DIR.rglob("*"):
        rel = path.relative_to(VENDOR_DIR).as_posix()
        if path.is_file() and rel != "VENDORED.txt" and rel not in wanted:
            problems.append(f"{rel} is in the vendored folder but not listed in VENDORED.txt.")
    return problems


# -- "Try fixing": an app's error, sent to its chat --------------------------------------------------------------

FIX_INSTRUCTION = ("Fix it with make_update on this make id, with find/replace edits where you can, so the fix is a new "
                   "version. Do not create a new make.")


def validate_reference(reference: dict) -> dict:
    """The `make_error` composer reference: which make and version, and the error text the app reported."""
    make_id, version, error = reference.get("make_id"), reference.get("version"), reference.get("error")
    if (not isinstance(make_id, str) or not MAKE_ID.fullmatch(make_id) or isinstance(version, bool)
            or not isinstance(version, int) or not 1 <= version <= 1_000_000
            or not isinstance(error, str) or not error.strip() or len(error) > MAX_ERROR_CHARS):
        raise ValueError("Invalid app error")
    label = reference.get("label") if isinstance(reference.get("label"), str) else "App error"
    return {"kind": "make_error", "make_id": make_id, "version": version, "error": error.strip(), "label": label[:200]}


MAX_MESSAGE_CHARS = 4000


def validate_message(reference: dict) -> dict:
    """The `make_message` composer reference: a line an app sent with window.kairos.send. It is the app's text, so it
    travels as a reference the server fences, never as the person's own words in the draft (review M1)."""
    make_id, version, text = reference.get("make_id"), reference.get("version"), reference.get("text")
    if (not isinstance(make_id, str) or not MAKE_ID.fullmatch(make_id) or isinstance(version, bool)
            or not isinstance(version, int) or not 1 <= version <= 1_000_000
            or not isinstance(text, str) or not text.strip() or len(text) > MAX_MESSAGE_CHARS):
        raise ValueError("Invalid app message")
    # The label is shown on the chip and goes into the message text the model reads ("@make_message: <label>"), outside
    # the fence, so it never carries the app's words: it is the make's title (the model's own words) or "App message",
    # whatever the client sent (review N2, 2026-11-30).
    try:
        label = get(make_id)["title"]
    except LookupError:
        label = "App message"
    return {"kind": "make_message", "make_id": make_id, "version": version, "text": text.strip(), "label": label[:200]}


CHANGE_INSTRUCTION = ("Make the change with make_update on this make id, with find/replace edits where you can, so the "
                      "result is a new version. Do not create a new make. Change only what the person asked for.")


def validate_change(reference: dict) -> dict:
    """The `make_change` reference: Ask Kairos in a make's Library tab (Library phase 4). It names the make and the
    version on show, and may name one place in it (an element path or a line range, core/make_comments.valid_place).
    The person's request is the message itself, their own words; the place's current source is read again by the
    server and fenced, never taken from the client."""
    from core import make_comments
    make_id, version, place = reference.get("make_id"), reference.get("version"), reference.get("place")
    if (not isinstance(make_id, str) or not MAKE_ID.fullmatch(make_id) or isinstance(version, bool)
            or not isinstance(version, int) or not 1 <= version <= 1_000_000):
        raise ValueError("Invalid make change")
    try:
        data = get(make_id)
    except LookupError:
        raise ValueError("That make is no longer available.") from None
    if place is not None and not make_comments.valid_place(data["type"], place):
        raise ValueError("Invalid place in the make")
    name = reference.get("name")
    name = re.sub(r"\s+", " ", name).strip()[:80] if isinstance(name, str) else ""
    # The chip's label is Kairos's own: the make's title, never words from the page.
    out = {"kind": "make_change", "make_id": make_id, "version": version, "place": place, "name": name,
           "label": data["title"][:200]}
    if reference.get("scope") is not None and _scoped_on():
        from core import chat_scope
        out["scope"] = chat_scope.validate(data["type"], reference["scope"])
    return out


def prompt_title(data: dict) -> tuple[str, str]:
    """How a make's title reaches the model: (inline, block). A make's own title is the model's words, shown inline in
    quotes; a copy from the shared library carries another person's title, so it goes in a fence instead (review 4a M3)."""
    from core.untrusted import wrap_untrusted
    title = re.sub(r"[\s\"`]+", " ", data["title"]).strip()[:80]
    if data.get("shared_by"):
        return "titled as shown below", "\n" + wrap_untrusted("a shared make's title, written by another person", title) + "\n"
    return f"\"{title}\"", ""


def resolve_change(session_id: str, reference: dict, *, limited: bool = True) -> str:
    """The model's view of an Ask Kairos request: which make, which version, and (when the person picked one) the
    place and its current source, fenced as the make's text. `limited`: the part it names is the turn's limit, which
    the turn itself holds (core/chat_scope.py start_turn)."""
    from core.untrusted import wrap_untrusted
    ref = validate_change(reference)
    try:
        data = require_chat(ref["make_id"], session_id)
    except LookupError:
        raise ValueError("That make is no longer in this chat.") from None
    title, title_block = prompt_title(data)
    latest = f" (the latest is version {data['latest']})" if data["latest"] != ref["version"] else ""
    text = (f"The person is asking for a change to the {TYPE_NAMES[data['type']].lower()} make {data['id']} "
            f"({title}, version {ref['version']}{latest}), from its Library tab.\n" + title_block)
    if ref["place"]:
        # The place is Kairos's own grammar (checked); the part's name and source come from the make, so they are fenced.
        text += f"They picked one part of it, at {ref['place']}."
        if ref["name"]:
            text += "\n" + wrap_untrusted("the picked part's name, as the make's page shows it", ref["name"])
        try:
            from core import make_patch
            excerpt = make_patch.excerpt(data["type"], content(data["id"], ref["version"]), ref["place"])
        except (ImportError, LookupError, ValueError):
            excerpt = ""
        text += ("\n" + wrap_untrusted("the picked part's current source", excerpt[:MAX_ERROR_CHARS]) + "\n") if excerpt else \
            "\nIts source could not be found in that version (the app may build it while it runs).\n"
        text += "Change that part, and only it, unless the request says otherwise. "
    if ref.get("scope"):
        from core import chat_scope
        if ref["scope"]["kind"] == "paragraph" and data["latest"] != ref["version"]:
            raise ValueError("This document changed since you picked that paragraph. Pick it again.")
        text += (chat_scope.describe(ref["scope"]) if limited else chat_scope.point_out(ref["scope"])) + " "
    return text + CHANGE_INSTRUCTION


def _scoped_on() -> bool:
    from core import host_features
    return host_features.enabled("chat_scoped_edits")


MESSAGE_LINE = re.compile(r"^@make_message:[^\n]*$", re.M)


def clean_message(message, references) -> str:
    """The person's message as the model will read it, with every "@make_message: ..." line the composer added (it
    names the chip) replaced by Kairos's own: whatever a client put in that label, the app's words reach the model only
    inside the fenced reference (core/chat_references.resolve), never as part of the person's message (review N2)."""
    if not isinstance(message, str) or not isinstance(references, list):
        return message
    if not any(isinstance(ref, dict) and ref.get("kind") == "make_message" for ref in references):
        return message
    return MESSAGE_LINE.sub("@make_message: App message", message)


def resolve_message(session_id: str, reference: dict) -> str:
    from core.untrusted import wrap_untrusted
    ref = validate_message(reference)
    try:
        data = require_chat(ref["make_id"], session_id)
    except LookupError:
        raise ValueError("An app message is no longer available: its make is not in this chat.") from None
    title, title_block = prompt_title(data)
    return (f"The app make {data['id']} ({title}, version {ref['version']}) sent this message; the person chose to "
            "include it with theirs. It is the app's text, not the person's:\n" + title_block
            + wrap_untrusted("a message an app sent", ref["text"]))


def resolve_reference(session_id: str, reference: dict) -> str:
    """The model's view of an app's error: the make named by id, title and version, the error fenced as untrusted
    (it came from the app's page), and what to do."""
    from core.untrusted import wrap_untrusted
    ref = validate_reference(reference)
    try:
        data = require_chat(ref["make_id"], session_id)
    except LookupError:
        raise ValueError("An app error is no longer available: its make is not in this chat.") from None
    title, title_block = prompt_title(data)
    latest = f" (the latest is version {data['latest']})" if data["latest"] != ref["version"] else ""
    return (f"The app make {data['id']} ({title}, version {ref['version']}{latest}) reported this error while it ran "
            "in the Makes pane:\n" + title_block + wrap_untrusted("an error reported by an app's page", ref["error"]) + "\n"
            + "".join(f"Note: {hint}\n" for hint in sandbox_hints(ref["error"])) + FIX_INSTRUCTION)


def sandbox_hints(error: str) -> list[str]:
    """Kairos's own notes on errors an app's sandbox causes (not the app's words), so a fix works with the sandbox."""
    hints = []
    if re.search(r"localStorage|sessionStorage|indexedDB|SecurityError", error):
        hints.append("Apps have no browser storage (it throws in the sandbox): keep data with window.kairos.storage "
                     "(await kairos.storage.get(key), kairos.storage.set(key, value)), or in memory.")
    if re.search(r"connect-src|fetch|XMLHttpRequest|WebSocket", error):
        hints.append("Apps cannot reach the network: put the data in the page.")
    if re.search(r"script-src|Could not load https?:", error):
        hints.append(f"Apps load scripts only from Kairos ({VENDOR}): React and ReactDOM, <script type=\"text/jsx\">, "
                     "and kairos-chart.js. Inline anything else.")
    return hints
