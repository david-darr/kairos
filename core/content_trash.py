"""Deleting characters and style packs: the account's trash (Delete Characters and Styles build spec, 2026-11-15).

This module is the only way a character (core/character_store.py) or a style pack (core/style_pack_store.py) leaves its
store, so every check lives here and no caller can skip one:

- In-use guard. A style used as a channel's default, by a post not posted yet, by a proposed or accepted port, or by a
  video project not rendered yet cannot be deleted; nor can a character cast in any version of any style, in a video
  project not rendered yet, or picked as a channel's Illustrated Stories mascot. A video with a render queued or running
  counts as not rendered: video_render.start checks and registers its job under the same content lock. The refusal (InUse) lists every use. A style's uses can be switched to another style and the
  style deleted in one step (switch_and_delete). Rendered videos and posted posts keep their files and do not count.
- Trash, not removal. Deleting moves the item's whole folder, with one rename, into the account's own trash folder
  (<account>/trash/characters/<id>, <account>/trash/style_packs/<id>): the same account, the same disk, never another
  account's. Restore renames it back; a name taken meanwhile gets a free one ("Pip 2"), and the answer says so.
- Purge. A character or style is removed for good only when it has been in the trash for RETENTION_SECONDS (30 days) or more:
  at startup and once a day for every account (start/stop, sweep_all_accounts), or when the person asks for the
  expired ones now (purge_expired). Nothing younger than 30 days is ever purged. The clock is injectable (`now`).
- One lock. Every check-and-move here holds the account's content lock (core/content_lock.py), which every path that
  adds a reference to a style or character, or picks a name, also takes: a reference is either seen by the guard or
  refused after the move, and two restores never pick the same name.
- The person's own act. Every function that changes anything takes the surface it came from and refuses any but the
  desktop app's own window or the paired phone (SURFACES); routes/content_trash_routes.py reaches them only with the
  desktop shell's per-launch secret or a paired phone's token. No model tool, bot, routine or terminal token calls them.
- Makes and designs (Makes unit D, 2026-11-30). Library > Makes deletes a chat's make (core/chat_makes.py) or a design
  (core/design_store.py) the same way: its folder moves to <account>/trash/makes/<id> or <account>/trash/designs/<id>,
  an app's storage with it, and comes back on restore. Nothing else needs them, so nothing refuses the delete; they keep
  no unique name, so a restore never renames. Each belongs to a person (`owner`, kept in the record): the routes show
  and act on a person's own only. Studio's list and its "Remove expired now" stay on characters and styles
  (STUDIO_KINDS); the daily sweep purges every kind after 30 days.
- Delete forever (2026-12-02). Its owner, and nobody else (not an admin), may remove one make or design already in the
  trash before its 30 days are up (purge_item), through the same removal the sweep uses (_remove_locked).
"""
from __future__ import annotations

import asyncio
import logging
import math
import os
import re
import shutil
import time
from pathlib import Path

from core import accounts, character_store, chat_makes, content_lock, design_store, style_pack_store
from core.atomic_io import read_json, write_json_atomic

logger = logging.getLogger(__name__)

DAY = 86400.0
RETENTION_DAYS = 30
RETENTION_SECONDS = RETENTION_DAYS * DAY
SWEEP_SECONDS = DAY
SURFACES = ("desktop", "phone")
KINDS = ("character", "style_pack", "make", "design")
STUDIO_KINDS = ("character", "style_pack")
MAKE_KINDS = ("make", "design")
_TRASH_FOLDERS = {"character": "characters", "style_pack": "style_packs", "make": "makes", "design": "designs"}
_META = {"make": "make.json", "design": "design.json"}
RECORD = "trashed.json"
ID = re.compile(r"[a-f0-9]{12}")
_task: asyncio.Task | None = None


class InUse(ValueError):
    """The item is used somewhere that still needs it; `uses` lists each place as {kind, id, label}."""

    def __init__(self, message: str, uses: list[dict], switchable: bool = False):
        super().__init__(message)
        self.uses, self.switchable = uses, switchable


def _now() -> float:
    return time.time()


def _surface(surface) -> None:
    if surface not in SURFACES:
        raise PermissionError("Delete, restore and purge are done by you in the Kairos app on the desktop or the paired iPhone.")


def _kind(kind) -> None:
    if kind not in KINDS:
        raise ValueError("kind: character, style_pack, make or design.")


def _live_root(kind) -> Path:
    if kind == "make":
        return Path(chat_makes.makes_dir())
    if kind == "design":
        return Path(design_store.designs_dir())
    return character_store.root() if kind == "character" else style_pack_store.root()


def _live_folder(kind, item_id) -> Path:
    if kind == "make":
        return chat_makes._folder(item_id)
    if kind == "design":
        return design_store._folder(item_id)
    return character_store._folder(item_id) if kind == "character" else style_pack_store.folder(item_id)


def trash_root(kind) -> Path:
    """This account's trash for a kind: beside the live store, inside the same account folder."""
    _kind(kind)
    return _live_root(kind).parent / "trash" / _TRASH_FOLDERS[kind]


def _trash_folder(kind, item_id) -> Path:
    if not isinstance(item_id, str) or not ID.fullmatch(item_id):
        raise LookupError("No such item in Recently deleted.")
    return trash_root(kind) / item_id


def _same_account(src: Path, dst: Path) -> None:
    """A move stays inside one account's folder: both ends under the folder that holds the live store."""
    home = src.resolve().parent.parent
    if dst.resolve().parent.parent.parent != home:
        raise PermissionError("An item moves only within its own account.")


# -- where an item is used ---------------------------------------------------------------------------------------

def _videos() -> list[dict]:
    from core import video_store
    try:
        return video_store._list()
    except OSError:
        return []


def _rendered(project) -> bool:
    """The video's latest saved revision itself has a finished render, and no render of it is running. A finished file of
    an earlier revision does not count: an edit since may cast or style it differently. Renders record the revision they
    show (video_store.mark_rendered); without that record the latest revision counts as unrendered (fails closed: a
    file's time cannot tell which revision it shows)."""
    from core import video_store
    try:
        renders = video_store._folder(project["id"]) / "renders"
        stamp = read_json(str(renders / "rendered.json"), None)
        if isinstance(stamp, dict) and isinstance(stamp.get("versions"), dict):
            files = stamp["versions"].get(str(project.get("version"))) or []
            done = any(isinstance(f, str) and "/" not in f and "\\" not in f and f.endswith(".mp4") and not f.endswith(".partial.mp4")
                       and (renders / f).is_file() for f in files)
        else:
            done = False
    except (LookupError, OSError, TypeError, ValueError):
        return False
    if not done:
        return False
    try:
        from core import video_render
        live = [j for j in video_render.jobs_for(project["id"])
                if j.get("status") not in ("ready", "paused") and not str(j.get("status", "")).startswith("failed:")]
    except Exception:
        live = []
    return not live


def _render_uses(kind, item_id) -> list[dict]:
    """Every queued or running render that needs the item: the dependency list the job recorded when it registered
    under the content lock (video_render.dependencies), never the video's history or its latest revision. A job without
    that list fails closed: it counts as using everything."""
    from core import video_render, video_store
    out = []
    try:
        jobs = video_render.live_jobs()
    except Exception:
        return out
    for job in jobs:
        needs = job.get("uses")
        if isinstance(needs, dict):
            if kind == "style_pack":
                packs = list(needs.get("style_packs") or []) + ([needs["style_pack"]] if isinstance(needs.get("style_pack"), dict) else [])
                hit = any(isinstance(p, dict) and p.get("id") == item_id for p in packs)
            else:
                hit = any(isinstance(e, dict) and e.get("character") == item_id for e in needs.get("cast") or [])
            if not hit:
                continue
        state = str(job.get("status") or "queued").split(" ")[0]
        if job.get("label"):          # a held capture: a preview or a character sheet (video_render.hold)
            out.append({"kind": "render", "id": job["id"], "label": f"{job['label']} ({state} now)"})
            continue
        try:
            title = video_store.get(job["video_id"]).get("title")
        except (LookupError, KeyError, TypeError):
            title = None
        what = f"\"{title or job.get('video_id')}\" (revision {job.get('version')}, {state} now)"
        out.append({"kind": "render", "id": job["id"],
                    "label": f"a render of the video project {what}" + ("" if isinstance(needs, dict)
                                                                         else ", whose needs were not recorded")})
    return out


def _switchable(kind, uses) -> bool:
    """A style's uses can be switched only while no render of it is queued or running and its sample is not rendering."""
    return (kind == "style_pack" and any(u["kind"] not in ("sample", "render") for u in uses)
            and not any(u["kind"] in ("sample", "render") for u in uses))


def _video_label(project) -> str:
    return f"the video project \"{project.get('title') or project['id']}\" (not rendered yet)"


def style_pack_uses(pack_id) -> list[dict]:
    """Every place in this account that still needs the style pack."""
    meta = style_pack_store.get(pack_id)
    uses = []
    from services.content_studio import studio
    record = studio.style_pack_uses(meta["id"])
    for c in record["channels"]:
        state = " (archived)" if c["status"] == "archived" else ""
        uses.append({"kind": "channel", "id": c["id"], "label": f"the default style of {c['handle']} on {c['platform'].title()}{state}"})
    for p in record["posts"]:
        uses.append({"kind": "post", "id": p["id"], "label": f"the post \"{p['title']}\" for {p['handle']} ({p['state'].replace('_', ' ')})"})
    for p in record["ports"]:
        uses.append({"kind": "port", "id": p["id"], "label": f"the planned format port \"{p['subject']}\" ({p['status']})"})
    for project in _videos():
        if (project.get("style_pack") or {}).get("id") == meta["id"] and not _rendered(project):
            uses.append({"kind": "video", "id": project["id"], "label": _video_label(project)})
    uses += _render_uses("style_pack", meta["id"])
    from core import style_pack_sample
    for v in meta["versions"]:
        # The live sample task, not the saved status: a status left at "rendering" by a restart or a failed start
        # would otherwise block the delete for good (final review, 2026-11-16). Its render job records its own needs.
        task = style_pack_sample._running.get((meta["id"], v.get("version")))
        if task is not None and not task.done():
            uses.append({"kind": "sample", "id": v["version"], "label": f"its own sample for version {v['version']}, rendering now"})
    return uses


def character_uses(character_id) -> list[dict]:
    """Every style (any version) and unrendered video project in this account that casts the character."""
    meta = character_store.get(character_id)
    uses = []
    for pack in style_pack_store.list_all():
        versions = []
        for v in pack["versions"]:
            try:
                cast = style_pack_store.spec(pack["id"], v["version"])["characters"]
            except LookupError:
                continue
            if any(e.get("character") == meta["id"] for e in cast):
                versions.append(v["version"])
        if versions:
            which = "version" if len(versions) == 1 else "versions"
            uses.append({"kind": "style", "id": pack["id"],
                         "label": f"the style \"{pack['name']}\" ({which} {', '.join(map(str, versions))})"})
    from services.content_studio import studio
    for c in studio.character_uses(meta["id"]):
        state = " (archived)" if c["status"] == "archived" else ""
        uses.append({"kind": "channel", "id": c["id"],
                     "label": f"the Illustrated Stories mascot of {c['handle']} on {c['platform'].title()}{state}"})
    for project in _videos():
        if any(e.get("character") == meta["id"] for e in project.get("cast") or []) and not _rendered(project):
            uses.append({"kind": "video", "id": project["id"], "label": _video_label(project)})
    uses += _render_uses("character", meta["id"])
    return uses


def _refusal(name, what, uses, switchable) -> InUse:
    listed = "; ".join(u["label"] for u in uses[:12]) + (f"; and {len(uses) - 12} more" if len(uses) > 12 else "")
    tail = " Switch those to another style, then delete it." if switchable else " Take it out of those first."
    if any(u["kind"] == "render" for u in uses):
        tail += " Wait for its renders to finish, then try again."
    return InUse(f"The {what} {name} is in use, so it was not deleted: {listed}.{tail}", uses, switchable)


# -- delete, restore, purge ----------------------------------------------------------------------------------------

def _name(kind, item_id) -> str:
    if kind == "make":
        return chat_makes.get(item_id)["title"]
    if kind == "design":
        return design_store.manifest(item_id).get("title") or "Untitled design"
    return (character_store.get(item_id) if kind == "character" else style_pack_store.get(item_id))["name"]


def owner_of(kind, item_id) -> str | None:
    """Whose make or design this is, live or in the trash (None for a character or style, which are the account's).
    LookupError when it is in neither place."""
    if kind not in MAKE_KINDS:
        return None
    for folder in (_live_folder(kind, item_id), _trash_folder(kind, item_id)):
        meta = read_json(str(folder / _META[kind]), None)
        if isinstance(meta, dict) and meta.get("id") == item_id:
            return meta.get("owner")
    raise LookupError("No such item.")


def _lock(kind, item_id):
    if kind == "make":
        return chat_makes._lock(item_id)
    if kind == "design":
        return design_store._lock(item_id)
    return (character_store._lock if kind == "character" else style_pack_store._lock)(
        ("character:" if kind == "character" else "style-pack:") + item_id)


def _move_to_trash(kind, item_id, name, by, surface, now) -> dict:
    src, dst = _live_folder(kind, item_id), _trash_folder(kind, item_id)
    dst.parent.mkdir(parents=True, exist_ok=True)
    _same_account(src, dst)
    if dst.exists():
        raise ValueError("An item with this id is already in Recently deleted.")
    try:
        os.rename(src, dst)               # one rename on the same disk: the item is either here or there
    except OSError as error:
        raise ValueError(f"Kairos could not move {name} to Recently deleted ({error.strerror or error}). Close anything "
                         "using it and try again.") from None
    record = {"kind": kind, "id": item_id, "name": name, "deleted_at": now, "deleted_by": str(by or "")[:80],
              "surface": surface, "account": accounts.effective_account()}
    if kind in MAKE_KINDS:
        meta = read_json(str(dst / _META[kind]), None)
        record["owner"] = meta.get("owner") if isinstance(meta, dict) else None
        if kind == "make":
            record["session_id"] = meta.get("session_id") if isinstance(meta, dict) else None
    try:
        write_json_atomic(str(dst / RECORD), record)
    except OSError:
        os.rename(dst, src)
        raise
    if kind == "make":
        chat_makes.left_index(item_id, record.get("session_id"))     # its chat no longer lists it
    if kind in MAKE_KINDS:
        from core import share_store      # every invite and link of a trashed make or design ends for good (Share build)
        share_store.item_removed(kind, item_id, "moved to Recently deleted")
    return _public(record, now)


def delete(kind, item_id, by: str, surface: str, now: float | None = None) -> dict:
    """Move a character or style pack to this account's trash, unless something still needs it (InUse)."""
    _surface(surface)
    _kind(kind)
    now = _now() if now is None else now
    with content_lock.held(), _lock(kind, item_id):
        name = _name(kind, item_id)
        if kind in MAKE_KINDS:                 # nothing else needs a make or a design
            return _move_to_trash(kind, item_id, name, by, surface, now)
        uses = character_uses(item_id) if kind == "character" else style_pack_uses(item_id)
        if uses:
            switchable = _switchable(kind, uses)
            raise _refusal(name, "character" if kind == "character" else "style", uses, switchable)
        return _move_to_trash(kind, item_id, name, by, surface, now)


def _usable_target(to) -> dict:
    from core import style_packs
    pack = style_packs.get(str(to or ""))
    if pack is None:
        raise LookupError("Choose another style from this account's styles or the built-in ones.")
    if not pack["available"]:
        raise ValueError(f"{pack['name']} cannot be used yet: {pack.get('note', '')}".strip())
    return {**pack, "id": str(to)}


def switch_and_delete(pack_id, to, by: str, surface: str, now: float | None = None) -> dict:
    """Move every use of a style pack to another usable style (a built-in or an approved pack of this account), then
    delete it. Each video is read, checked and saved under its own lock (taken before the content lock, the lock order),
    at the version it was read at; a video that starts using the style meanwhile means trying again. Posted posts and
    rendered videos keep theirs."""
    _surface(surface)
    now = _now() if now is None else now
    from contextlib import ExitStack
    from core import style_packs, video_store
    for _attempt in range(3):
        with content_lock.held():
            seen = sorted(u["id"] for u in style_pack_uses(pack_id) if u["kind"] == "video")
        with ExitStack() as stack:
            for video_id in seen:                       # each video's lock first, then the content lock
                stack.enter_context(video_store._lock("video:" + video_id))
            stack.enter_context(content_lock.held())
            stack.enter_context(_lock("style_pack", pack_id))
            meta = style_pack_store.get(pack_id)
            if to == meta["id"]:
                raise ValueError("Choose another style to switch to.")
            target = _usable_target(to)
            uses = style_pack_uses(pack_id)
            busy = [u for u in uses if u["kind"] in ("sample", "render")]
            if busy:            # a queued render still needs this exact revision: refuse, listing it, rather than pull it away
                raise _refusal(meta["name"], "style", busy, False)
            videos = sorted(u["id"] for u in uses if u["kind"] == "video")
            if not set(videos) <= set(seen):
                continue                                # a video started using it meanwhile: lock that one too
            pin = {"id": target["id"], "version": target["approved_version"]} if target.get("user") else None
            projects = []
            for video_id in videos:
                project = video_store.get(video_id)
                changed = {k: v for k, v in project.items() if k not in video_store.META}
                changed["style_pack"] = pin
                if pin is None and target["id"] in style_packs.SCENE_PRESETS:
                    changed["style_preset"] = target["id"]      # a built-in scene preset is the video's look, not None
                try:
                    video_store.validate(changed)
                except ValueError as error:
                    raise ValueError(f"The video project \"{project.get('title')}\" cannot switch to {target['name']}: {error}") from None
                projects.append((video_id, changed, project["version"]))
            from services.content_studio import studio
            # All or nothing (final review, 2026-11-16): the videos first, put back if a later save or the Studio
            # switch fails; the Studio rows then move in one transaction.
            saved = []
            try:
                for video_id, changed, version in projects:
                    before = {k: v for k, v in video_store.get(video_id).items() if k not in video_store.META}
                    saved.append((video_id, before, video_store.save(video_id, changed, expected_version=version)["version"]))
                counts = studio.switch_style_pack(meta["id"], target["id"])
            except Exception:
                for video_id, before, version in reversed(saved):
                    try:
                        video_store.save(video_id, before, expected_version=version)
                    except Exception:
                        logger.exception("could not put back video %s after a failed switch", video_id)
                raise
            counts["videos"] = len(projects)
            out = _move_to_trash("style_pack", meta["id"], meta["name"], by, surface, now)
            return {**out, "switched_to": {"id": target["id"], "name": target["name"]}, "switched": counts}
    raise ValueError("The style's videos kept changing while switching. Try again.")


def _valid_record(record, item_id) -> bool:
    return (isinstance(record, dict) and record.get("id") == item_id and isinstance(record.get("deleted_at"), (int, float))
            and not isinstance(record.get("deleted_at"), bool))


def _read_record(folder: Path, kind, now) -> dict | None:
    """The item's record, read only: never writes, so a listing racing a restore cannot recreate a moved folder. A folder
    gone meanwhile is skipped; one without a readable record (a crash mid-move) is listed as deleted now and `unstamped`,
    and its record is written later under its lock (_stamp)."""
    record = read_json(str(folder / RECORD), None)
    if _valid_record(record, folder.name):
        return record
    if not folder.is_dir():
        return None
    out = {"kind": kind, "id": folder.name, "name": _folder_name(folder, kind), "deleted_at": now, "deleted_by": "",
           "surface": "", "unstamped": True}
    if kind in MAKE_KINDS:
        meta = read_json(str(folder / _META[kind]), None)
        out["owner"] = meta.get("owner") if isinstance(meta, dict) else None
    return out


def _stamp(kind, item_id, now) -> None:
    """Write a missing record (its 30 days start now, never sooner), under the item's locks and only while the folder is
    still in the trash."""
    with content_lock.held(), _lock(kind, item_id):
        folder = _trash_folder(kind, item_id)
        if not folder.is_dir() or _valid_record(read_json(str(folder / RECORD), None), item_id):
            return
        record = {"kind": kind, "id": item_id, "name": _folder_name(folder, kind), "deleted_at": now, "deleted_by": "",
                  "surface": "", "account": accounts.effective_account()}
        if kind in MAKE_KINDS:
            meta = read_json(str(folder / _META[kind]), None)
            record["owner"] = meta.get("owner") if isinstance(meta, dict) else None
        try:
            write_json_atomic(str(folder / RECORD), record)
        except OSError:
            logger.warning("content trash: could not stamp %s %s yet", kind, item_id)


def _folder_name(folder: Path, kind) -> str:
    if kind in MAKE_KINDS:
        meta = read_json(str(folder / _META[kind]), None)
        return str(meta.get("title")) if isinstance(meta, dict) and meta.get("title") else folder.name
    meta = read_json(str(folder / "meta.json"), None)
    return str(meta.get("name")) if isinstance(meta, dict) and meta.get("name") else folder.name


def _public(record, now) -> dict:
    left = max(0.0, record["deleted_at"] + RETENTION_SECONDS - now)
    out = {"kind": record["kind"], "id": record["id"], "name": record["name"], "deleted_at": record["deleted_at"],
           "deleted_by": record.get("deleted_by", ""), "days_left": math.ceil(left / DAY) if left else 0,
           "purge_at": record["deleted_at"] + RETENTION_SECONDS}
    if record["kind"] in MAKE_KINDS:
        out["owner"] = record.get("owner")
    return out


def list_trash(now: float | None = None, kinds=STUDIO_KINDS) -> list[dict]:
    """This account's trash of the given kinds (Studio's characters and styles unless named), newest first, with the
    days left before each item is purged."""
    now = _now() if now is None else now
    out = []
    for kind in kinds:
        base = trash_root(kind)
        if not base.is_dir():
            continue
        for folder in base.iterdir():
            if ID.fullmatch(folder.name):
                record = _read_record(folder, kind, now)
                if record:
                    out.append({**_public({**record, "kind": kind}, now), **({"unstamped": True} if record.get("unstamped") else {})})
    return sorted(out, key=lambda r: r["deleted_at"], reverse=True)


def _free_character_name(name: str) -> str:
    taken = {m["name"].lower() for m in character_store.list_all()}
    if name.lower() not in taken:
        return name
    for n in range(2, 1000):
        candidate = f"{name[:36].rstrip()} {n}"
        if candidate.lower() not in taken:
            return candidate
    raise ValueError("name: this account already has characters with that name; rename one first.")


def restore(kind, item_id, by: str, surface: str, now: float | None = None) -> dict:
    """Put a trashed item back where it was. A name taken meanwhile gets a free one, and `renamed` says so. A style whose
    characters are in the trash brings them back too (`restored_with`)."""
    _surface(surface)
    _kind(kind)
    now = _now() if now is None else now
    src = _trash_folder(kind, item_id)
    with content_lock.held(), _lock(kind, item_id):     # the name is chosen and published under the content lock
        if not src.is_dir():
            raise LookupError("No such item in Recently deleted.")
        dst = _live_folder(kind, item_id)
        if dst.exists():
            raise ValueError("Something with this id is already back in place.")
        if kind in MAKE_KINDS:
            return _restore_make(kind, item_id, src, dst)
        if kind == "style_pack" and len(style_pack_store.list_all()) >= style_pack_store.MAX_PACKS:
            raise ValueError(f"An account keeps at most {style_pack_store.MAX_PACKS} style packs; delete one first.")
        meta = read_json(str(src / "meta.json"), None)
        if not isinstance(meta, dict) or meta.get("id") != item_id:
            raise ValueError("This item in Recently deleted is damaged and cannot be restored.")
        old = meta["name"]
        new = _free_character_name(old) if kind == "character" else style_pack_store._unique_name(old)
        dst.parent.mkdir(parents=True, exist_ok=True)
        _same_account(dst, src)
        if new != old:
            meta["name"] = new
            meta["renamed_from"] = old
            write_json_atomic(str(src / "meta.json"), meta)
        try:
            os.rename(src, dst)
        except OSError as error:
            raise ValueError(f"Kairos could not restore {old} ({error.strerror or error}). Try again.") from None
        try:
            (dst / RECORD).unlink()            # its deletion stamp goes with it: a later delete writes a new one
        except FileNotFoundError:
            pass
        out = {"kind": kind, "id": item_id, "name": new, "renamed": new != old, "renamed_from": old if new != old else None,
               "restored_with": [], "missing": []}
        if kind == "style_pack":
            out.update(_restore_cast(item_id, by, surface, now))
    out["message"] = _restore_message(out)
    return out


def _restore_make(kind, item_id, src: Path, dst: Path) -> dict:
    """A make or design back in place, under its locks (held by restore). No name to free: titles need not be unique."""
    meta = read_json(str(src / _META[kind]), None)
    if not isinstance(meta, dict) or meta.get("id") != item_id:
        raise ValueError("This item in Recently deleted is damaged and cannot be restored.")
    name = meta.get("title") or ("Untitled design" if kind == "design" else "Untitled")
    dst.parent.mkdir(parents=True, exist_ok=True)
    _same_account(dst, src)
    try:
        os.rename(src, dst)
    except OSError as error:
        raise ValueError(f"Kairos could not restore {name} ({error.strerror or error}). Try again.") from None
    try:
        (dst / RECORD).unlink()
    except FileNotFoundError:
        pass
    if kind == "make":
        chat_makes.joined_index(item_id)      # its chat lists it again
    what = "make" if kind == "make" else "design"
    return {"kind": kind, "id": item_id, "name": name, "renamed": False, "renamed_from": None, "restored_with": [],
            "missing": [], "message": f"Restored the {what} {name}."}


def _restore_cast(pack_id, by, surface, now) -> dict:
    """The characters a restored style casts in any version: those in the trash come back too; those purged are named."""
    meta = style_pack_store.get(pack_id)
    wanted = []
    for v in meta["versions"]:
        try:
            wanted += [e["character"] for e in style_pack_store.spec(pack_id, v["version"])["characters"]]
        except LookupError:
            continue
    back, missing = [], []
    for character_id in dict.fromkeys(wanted):
        try:
            character_store.get(character_id)
            continue
        except LookupError:
            pass
        if _trash_folder("character", character_id).is_dir():
            done = restore("character", character_id, by, surface, now)
            back.append(done["name"] + (f" (renamed from {done['renamed_from']})" if done["renamed"] else ""))
        else:
            missing.append(character_id)
    return {"restored_with": back, "missing": missing}


def _restore_message(out) -> str:
    what = "character" if out["kind"] == "character" else "style"
    text = (f"Restored the {what} as {out['name']}, because {out['renamed_from']} is taken." if out["renamed"]
            else f"Restored the {what} {out['name']}.")
    if out["restored_with"]:
        text += " Its characters came back too: " + ", ".join(out["restored_with"]) + "."
    if out["missing"]:
        text += (f" {len(out['missing'])} of its characters were removed for good; make a new version of it with other "
                 "characters before using it.")
    return text


def purge_expired(now: float | None = None, kinds=KINDS) -> list[dict]:
    """Remove for good every item of this account (of the given kinds: every kind unless named) that has been in the
    trash for 30 days or more. Never younger: each item is judged again under the content lock and its own lock, from
    the record in its folder at that moment, so an item restored and deleted again since the list was read is kept."""
    now = _now() if now is None else now
    removed = []
    for item in list_trash(now, kinds):
        if item.get("unstamped"):
            _stamp(item["kind"], item["id"], now)
            continue
        if now - item["deleted_at"] < RETENTION_SECONDS:
            continue
        with content_lock.held(), _lock(item["kind"], item["id"]):
            try:
                gone = _remove_locked(item["kind"], item["id"], now, early=False)
            except OSError:
                logger.warning("content trash: could not remove %s %s yet", item["kind"], item["id"])
                continue
            if gone:
                removed.append(gone)
    return removed


def _remove_locked(kind, item_id, now, early: bool) -> dict | None:
    """The one removal for good, shared by the sweep and Delete forever; the caller holds the content lock and the item's
    lock. The item's whole folder in this account's trash goes: every version, an app's storage, its pictures and the
    trash record. Without `early` only an item whose own record says it has been in the trash 30 days or more; with it,
    any item still in the trash. None when there is nothing to remove; OSError when the folder could not be removed."""
    folder = _trash_folder(kind, item_id)
    if not folder.is_dir() or folder.resolve().parent != trash_root(kind).resolve():
        return None
    record = read_json(str(folder / RECORD), None)
    if not _valid_record(record, item_id):
        if not early:
            return None
        record = _read_record(folder, kind, now)          # a crash mid-move left no record: it is still in the trash
        if record is None:
            return None
    elif not early and now - record["deleted_at"] < RETENTION_SECONDS:
        return None
    shutil.rmtree(folder)
    return _public({**record, "kind": kind}, now)


def purge_item(kind, item_id, by: str, surface: str, now: float | None = None) -> dict:
    """Delete forever (2026-12-02): one make or design of the person's own, already in Recently deleted, removed now
    instead of after its 30 days, the same way the sweep removes it. Only its owner, never an admin for someone else
    (LookupError, as if it were not there); never a live item, a character or a style (Studio's purge is unchanged)."""
    _surface(surface)
    if kind not in MAKE_KINDS:
        raise ValueError("Delete forever is for a make or a design.")
    now = _now() if now is None else now
    with content_lock.held(), _lock(kind, item_id):
        folder = _trash_folder(kind, item_id)
        meta = read_json(str(folder / _META[kind]), None)
        if not folder.is_dir() or not isinstance(meta, dict) or meta.get("id") != item_id or meta.get("owner") != by:
            raise LookupError("No such item in Recently deleted.")
        try:
            gone = _remove_locked(kind, item_id, now, early=True)
        except OSError as error:
            raise ValueError(f"Kairos could not remove it yet ({error.strerror or error}). Close anything using it and "
                             "try again.") from None
        if gone is None:
            raise LookupError("No such item in Recently deleted.")
    what = "make" if kind == "make" else "design"
    return {**gone, "message": f"Deleted the {what} {gone['name']} forever."}


def purge_now(by: str, surface: str, now: float | None = None) -> list[dict]:
    """The person's "Remove expired now" in Studio: the same 30-day rule, run at once for this account's characters and
    styles (the prompt names only those; makes and designs go with the daily sweep)."""
    _surface(surface)
    return purge_expired(now, STUDIO_KINDS)


def sweep_all_accounts(now: float | None = None) -> int:
    """The automatic purge for every account, each inside its own account. Returns how many items went."""
    total = 0
    for account in accounts.all_accounts():
        try:
            with accounts.as_account(account):
                total += len(purge_expired(now))
        except Exception:
            logger.exception("content trash: the sweep failed for an account")
    from core import chat_trash          # chats in Recently deleted go on the same daily pass (2026-12-06)
    total += chat_trash.sweep_all_accounts(now)
    return total


async def _loop() -> None:
    while True:
        await asyncio.sleep(SWEEP_SECONDS)
        try:
            await asyncio.to_thread(sweep_all_accounts)
        except Exception:
            logger.exception("content trash: the daily sweep failed")


def start() -> None:
    """The daily sweep (the startup sweep runs in app.py's start-up, once per account)."""
    global _task
    if _task is None or _task.done():
        _task = asyncio.get_running_loop().create_task(_loop())


async def stop() -> None:
    global _task
    if _task is not None:
        _task.cancel()
        try:
            await _task
        except (asyncio.CancelledError, Exception):
            pass
        _task = None
