"""Finished videos an answer handed over in a chat, for Studio's home and the iPhone's Make (host feature
studio_chat_videos; GET /api/videos/finished).

A model can make a film with its own scripts and hand over the file (save_generated_file) instead of making a Studio
project. Such a film was found only in its chat. Here every .mp4, .webm or .mov that an answer in one of this account's
chats links from the generated files is listed, also those from before this existed. Nothing is copied or moved, and
nothing can be read that /generated-files does not serve this account already (image_gen.served_file).

Fast with many messages: which chat links what is kept in finished_videos/index.json, and a chat is read again only when
its (updated_at, message count) changed. The length and the picture are made once, on a background thread, with the FFmpeg
Kairos already uses. Deleting the folder only makes it all again.
"""
from __future__ import annotations

import contextvars
import hashlib
import logging
import os
import re
import subprocess
import threading
from pathlib import Path
from urllib.parse import quote, unquote

from core import accounts, ffmpeg_tools, image_gen, style_reference, video_media, video_store
from core import session_manager_store as store
from core.atomic_io import read_json, write_json_atomic

log = logging.getLogger(__name__)

TYPES = {".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime"}
# The end of a Markdown link to a generated file. Every part is bounded and possessive (no step back), so a line of any
# length is read once; the link's text is looked for before it (_links).
LINK = re.compile(r"\]\(<?+(/generated-files/[^\s)>]{1,2400}+)>?+[^)\n]{0,300}+\)")
TEXT_MOST, TEXT_BACK = 300, 2000        # a longer text is no title; no "[" within TEXT_BACK is no link
MAX_PIXELS = style_reference.MAX_PIXELS  # a frame larger than this is never decoded, whatever the file claims
TRIES = 3
# A link's words that say what to do with it, not what it is: the file's own name says more.
_NO_TITLE = re.compile(r"(?:download|open|watch|play|view|here|link|file|video|the|your|it|mp4|mov|webm|\W)*", re.I)
BATCH = 50          # chats read per query, so a first read never holds the chat database for long
MOST = 500
VERSION = 1

_guard = threading.Lock()       # the three below; never held while anything is read
_locks: dict[str, threading.RLock] = {}     # one per account's folder, so one account never waits for another's reading
_working: set[str] = set()      # the folders a background thread is busy with
_tried: dict[tuple, int] = {}   # work begun and not finished, per file as it is now; gone with a restart, which tries again


def _folder() -> Path:
    return Path(accounts.account_dir()) / "finished_videos"


def _lock() -> threading.RLock:
    with _guard:
        return _locks.setdefault(str(_folder()), threading.RLock())


def _given_up(what: str, name: str, stat) -> bool:
    """A file that cannot be read (locked, broken in a new way) is asked for a few times, not for ever."""
    with _guard:
        return _tried.get((str(_folder()), what, name, *_stamp(stat)), 0) >= TRIES


def _load() -> dict:
    data = read_json(str(_folder() / "index.json"), {})
    if not isinstance(data, dict) or data.get("version") != VERSION:
        data = {"version": VERSION}
    for part in ("chats", "files", "renders"):
        if not isinstance(data.get(part), dict):
            data[part] = {}
    return data


def _save(data: dict) -> None:
    _folder().mkdir(parents=True, exist_ok=True)
    write_json_atomic(str(_folder() / "index.json"), data)


def key(name: str) -> str:
    return hashlib.sha256(name.encode("utf-8")).hexdigest()[:24]


def clean_name(name: str) -> str:
    """The file's own name, without the id save_generated_file puts in front."""
    return re.sub(r"^[a-f0-9]{12}_", "", name.rsplit("/", 1)[-1])


def title_of(text: str, name: str) -> str:
    text = re.sub(r"\s+", " ", re.sub(r"[*`_~]{1,3}(?=\S)|(?<=\S)[*`~]{1,3}", "", text or "")).strip()
    if text and not _NO_TITLE.fullmatch(text) and Path(text).suffix.lower() not in TYPES:
        return text[:120]
    stem = Path(clean_name(name)).stem
    words = re.sub(r"[_\-]+", " ", stem).strip()
    return ((words[:1].upper() + words[1:]) or "Video")[:120]


def _links(content: str) -> list[list[str]]:
    found = []
    for match in LINK.finditer(content or ""):
        name = unquote(match[1][len("/generated-files/"):].split("?")[0].split("#")[0])
        if Path(name).suffix.lower() not in TYPES:
            continue
        before = content[max(0, match.start() - TEXT_BACK):match.start()].rsplit("\n", 1)[-1]
        opening = before.rfind("[")
        if opening < 0:
            continue
        text = before[opening + 1:]
        found.append([name, title_of("" if "]" in text or len(text) > TEXT_MOST else text, name)])
    return found


def _read_chats(data: dict, chats: list[dict]) -> bool:
    """Bring the index up to date with these chats; True when it changed."""
    known = data["chats"]
    stale = [c for c in chats if (known.get(c["id"]) or {}).get("mark") != [c["updated_at"], c["message_count"]]]
    gone = set(known) - {c["id"] for c in chats}
    for session_id in gone:                     # deleted, or in Recently deleted: read again if it comes back
        del known[session_id]
    for at in range(0, len(stale), BATCH):
        batch = stale[at:at + BATCH]
        for c in batch:
            known[c["id"]] = {"mark": [c["updated_at"], c["message_count"]], "links": []}
        for row in store.replies_containing([c["id"] for c in batch], "/generated-files/"):
            for name, title in _links(row["content"]):
                known[row["session_id"]]["links"].append([name, title, row["ts"]])
    return bool(stale or gone)


def _may_see(chat: dict, user: str, admin: bool) -> bool:
    """The rule a chat opens by (services/chat_live.py require_session)."""
    from core.middleware import SINGLE_USER
    if admin:
        return True
    if chat["forge"]:
        return False
    return chat["owner_user"] == user or (chat["owner_user"] is None and user == SINGLE_USER)


def _digest(path: str) -> str:
    with open(path, "rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def _render_sizes() -> dict[int, list[Path]]:
    """Studio's own finished files, by size: a copy of one that a chat links is that project, not another film."""
    sizes: dict[int, list[Path]] = {}
    for path in Path(video_store.videos_dir()).glob("????????????/renders/*"):
        try:
            if path.suffix.lower() in TYPES and path.is_file():
                sizes.setdefault(path.stat().st_size, []).append(path)
        except OSError:
            continue
    return sizes


def _stamp(stat) -> list:
    return [stat.st_size, stat.st_mtime_ns]


class _Same:
    """Whether two files of the same size are the same film. A digest not read yet counts as the same and is queued, so
    a film is never shown twice while the background thread reads it; one that could not be read counts as another."""

    def __init__(self, data):
        self.data, self.wanted = data, []

    def digest(self, part, name, path, stat):
        entry = self.data[part].get(name) or {}
        if entry.get("stamp") == _stamp(stat) and entry.get("digest"):
            return entry["digest"]
        if _given_up(part, name, stat):
            return ""
        self.wanted.append((part, name, str(path)))
        return None

    def __call__(self, a, b):
        a, b = self.digest(*a), self.digest(*b)
        return "" not in (a, b) and (a is None or b is None or a == b)


def listing(user: str, admin: bool = False) -> dict:
    """{videos: [...newest first], pending}. `pending`: a length or a picture is still being made; read again soon."""
    with _lock():
        data = _load()
        chats = store.chat_marks()
        changed = _read_chats(data, chats)
        videos, wanted = _videos(data, [c for c in chats if _may_see(c, user, admin)], user, admin)
        if changed:
            _save(data)
    ready = bool(ffmpeg_tools.find())
    # A digest needs no FFmpeg; a picture does, and waits for one without being asked for again and again.
    work = [w for w in dict.fromkeys(wanted) if ready or w[0] != "look"]
    if work:
        _start(work)
    return {"videos": videos[:MOST], "pending": bool(work)}


def _videos(data, chats, user, admin):
    found: dict[str, dict] = {}
    for chat in chats:
        for name, title, ts in data["chats"][chat["id"]]["links"]:
            first = found.get(name)
            if first is None or (ts or 0, chat["created_at"] or 0) < first["order"]:   # where it was first handed over
                found[name] = {"title": title, "ts": ts, "chat": chat, "order": (ts or 0, chat["created_at"] or 0)}
    root, rows = image_gen.generated_files_dir(), []
    for name, link in found.items():
        path = image_gen.served_file(root, name)
        if not path:
            continue
        try:
            stat = os.stat(path)
        except OSError:
            continue
        if stat.st_size:
            rows.append((link["ts"] or stat.st_mtime, len(rows), name, path, stat, link))
    rows.sort(key=lambda row: row[:2], reverse=True)      # two in one tick of the clock: the later answer first

    same, renders, shown, wanted, videos = _Same(data), _render_sizes(), {}, [], []
    for created, _, name, path, stat, link in rows:
        mine = ("files", name, path, stat)
        if any(same(mine, ("renders", str(r), r, r.stat())) and _project_visible(r, user, admin)
               for r in renders.get(stat.st_size, []) if r.is_file()):
            continue
        if any(same(mine, other) for other in shown.get(stat.st_size, [])):     # the same file handed over again
            continue
        shown.setdefault(stat.st_size, []).append(mine)
        look = data["files"].get(name) or {}
        looked = look.get("stamp") == _stamp(stat) and "seconds" in look
        if looked and look.get("sound_only"):
            continue
        if not looked and not _given_up("look", name, stat):
            wanted.append(("look", name, path))
        chat = link["chat"]
        videos.append({
            "id": key(name), "title": link["title"], "filename": clean_name(name), "type": TYPES[Path(name).suffix.lower()],
            "url": f"{image_gen.GENERATED_FILES_URL_PREFIX}/{quote(name, safe='/')}",
            "seconds": look.get("seconds") if looked else None, "bytes": stat.st_size, "created": created,
            "picture": f"/api/videos/finished/{key(name)}/picture?v={stat.st_mtime_ns // 1000000}" if looked and look.get("picture") else None,
            "chat": {"id": chat["id"], "title": chat["title"] or "Chat", "agent_id": chat["agent_id"],
                     "room_id": _room(chat), "forge": bool(chat["forge"])}})
    return videos, same.wanted + wanted


def _project_visible(render: Path, user, admin) -> bool:
    try:
        video_store.require_user_access(render.parent.parent.name, user, admin)
        return True
    except Exception:       # noqa: BLE001 - deleted, broken or somebody else's: then the chat is where it is found
        return False


def _room(chat) -> str | None:
    """A bot's place in a room is a chat of its own that opens nowhere; the room is where its answer stands."""
    if not chat["agent_id"]:
        return None
    from core import bot_rooms_store
    seat = bot_rooms_store.room_for_seat(chat["id"])
    return seat[0] if seat else None


def picture(user: str, admin: bool, video_id: str) -> Path | None:
    """The picture of one film in this person's own list, or None."""
    if not re.fullmatch(r"[a-f0-9]{24}", video_id):
        return None
    with _lock():
        chats = _load()["chats"]
    name = next((link[0] for c in store.chat_marks() if _may_see(c, user, admin)
                 for link in (chats.get(c["id"]) or {}).get("links", []) if key(link[0]) == video_id), None)
    if not name or not image_gen.served_file(image_gen.generated_files_dir(), name):    # the film is gone: so is its picture
        return None
    path = _folder() / "pictures" / f"{video_id}.jpg"
    return path if path.is_file() else None


# -- the background thread --------------------------------------------------------------------------------------------

def _start(work: list) -> None:
    folder = str(_folder())
    with _guard:
        if folder in _working:
            return
        _working.add(folder)
    # The account is a context variable: the thread works in a copy of this request's.
    threading.Thread(target=contextvars.copy_context().run, args=(_work, folder, work), name="finished-videos", daemon=True).start()


def _work(folder: str, work: list) -> None:
    try:
        for what, name, path in work:
            try:
                part, stat = ("renders" if what == "renders" else "files"), os.stat(path)
                attempt = (folder, what, name, *_stamp(stat))
                with _guard:
                    _tried[attempt] = _tried.get(attempt, 0) + 1
                fresh = _look(name, path) if what == "look" else {"digest": _digest(path)}
                with _lock():
                    data = _load()
                    entry = data[part].get(name) or {}
                    if entry.get("stamp") != _stamp(stat):
                        entry = {"stamp": _stamp(stat)}
                    data[part][name] = {**entry, **fresh}
                    _save(data)
                with _guard:
                    _tried.pop(attempt, None)
            except Exception as error:      # noqa: BLE001 - gone meanwhile, locked: the others are still done
                log.info("finished videos: a file could not be read (%s)", type(error).__name__)
        _forget_gone()
    except Exception:           # noqa: BLE001 - the list stands without its pictures
        log.exception("finished videos: the background work stopped")
    finally:
        with _guard:
            _working.discard(folder)


def _forget_gone() -> None:
    root = image_gen.generated_files_dir()
    with _lock():
        data = _load()
        files = [n for n in data["files"] if not image_gen.served_file(root, n)]
        renders = [n for n in data["renders"] if not os.path.isfile(n)]
        for name in files:
            del data["files"][name]
            (_folder() / "pictures" / f"{key(name)}.jpg").unlink(missing_ok=True)
        for name in renders:
            del data["renders"][name]
        if files or renders:
            _save(data)


def _look(name: str, path: str) -> dict:
    """The length and a still of one file. A file FFmpeg cannot read keeps its place with neither, and is not tried
    again until it changes. The type is forced and only local files are read, as for a clip the person adds."""
    exe, demuxer = ffmpeg_tools.find(), video_media.TYPES[Path(name).suffix.lower()[1:]]
    out = {"seconds": None, "picture": False, "sound_only": False}
    try:
        seconds, has_video, has_audio = video_media._duration(exe, path, demuxer, MAX_PIXELS)
        out.update(seconds=seconds, sound_only=bool(has_audio and not has_video))
        if has_video:
            target = _folder() / "pictures" / f"{key(name)}.jpg"
            target.parent.mkdir(parents=True, exist_ok=True)
            part = target.with_suffix(".part.jpg")
            at = min(1.0, (seconds or 0) / 3)       # past a fade from black, inside the shortest clip
            result = subprocess.run([exe, "-nostdin", "-v", "error", "-y", "-protocol_whitelist", "file",
                                     "-max_pixels", str(MAX_PIXELS), "-ss", f"{at:.2f}",
                                     "-f", demuxer, "-i", str(path), "-map", "0:v:0", "-frames:v", "1", "-vf", "scale=640:-2",
                                     "-q:v", "4", str(part)], capture_output=True, timeout=60,
                                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            if not result.returncode and part.is_file() and part.stat().st_size:
                os.replace(part, target)
                out["picture"] = True
            else:
                part.unlink(missing_ok=True)
    except (OSError, subprocess.SubprocessError) as error:
        log.info("finished videos: a file gave no picture (%s)", type(error).__name__)
    return out
