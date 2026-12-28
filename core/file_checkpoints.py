"""Git object checkpoints around model turns, independent of a user's Git repo.

Each watched root has a bare object store in JARVIS data. A turn records a
before commit before the model starts and an after commit even if it fails.
No Git executable is needed in the packaged app.
"""
import asyncio
import collections
import difflib
import hashlib
import hmac
import json
import logging
import os
from pathlib import Path
import re
import stat
import subprocess
import threading
import time
import uuid
import zlib
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, asynccontextmanager, contextmanager
from contextvars import ContextVar, copy_context
from dataclasses import dataclass, field

from core import git_read
from core.atomic_io import temp_beside
from core.constants import BASE_DIR, DATA_DIR
from core.vault import resolve_vault_dir
from services import confined_files

logger = logging.getLogger(__name__)
STORE = None  # override (tests); else the current account's file_checkpoints folder


def store() -> Path:
    from core import account_migration, accounts
    if STORE:
        return Path(STORE)
    base = accounts.account_dir(create=False) if account_migration.is_moved("file_checkpoints") else DATA_DIR
    return Path(base) / "file_checkpoints"


MAX_FILE = 50 * 1024 * 1024
MAX_TOTAL = 300 * 1024 * 1024
SKIP_DIRS = {".git", "node_modules", "__pycache__", ".venv", "venv", "dist"}
GIT_TIMEOUT = 20
# Hash cache: a file whose (size, mtime_ns, change time, USN, inode) is unchanged since it was last stored reuses
# its blob id instead of being read again. POSIX: st_ctime moves on every write and cannot be set from user mode.
# Windows: NTFS ChangeTime moves on every write but CAN be set back by a program (SetFileInformationByHandle),
# so the file's USN (FSCTL_READ_FILE_USN_DATA, read from the open handle) is in the stamp as well wherever the
# volume keeps a change journal; the journal assigns it, user mode cannot roll it back. Without a journal the
# stamp rests on ChangeTime, and on a volume with neither (FAT, exFAT) on size, mtime and inode alone: there
# the periodic full re-read, and the correction rule below, are the only guards. Like Git's racy-timestamp
# rule, files touched within RACY_NS of the snapshot are always re-read.
# Maintenance re-reads the whole root periodically even when no turns arrive.
RACY_NS = 2_000_000_000
FULL_REHASH_SECONDS = 600
CACHE_VERSION = 3
INDEX_MAX_BYTES = 64 * 1024 * 1024  # a larger index file is a cache miss, never read whole
INDEX_MAX_ENTRIES = 1_000_000
STALL_SECONDS = 120  # a maintenance scan that has not finished one file in this long is abandoned
EVENT_MAX_BYTES = 256 * 1024 * 1024
PARTIAL_FIRST = 64  # a cold warmup shares what it has read after this many files, then at double that, and so on
VAULT_WARM_DELAY = 8.0  # after startup: at 1 s it slowed the window opening by 0.2 s (bench_felt_speed --only open, 2026-12-22)
SCAN_GRACE = 2.0  # at shutdown and at Stop, how long a scan gets to notice before it is left behind
SAY_AFTER = 3.0  # a turn whose folders take longer than this to read says so in the chat (WAITING)
READERS = 8  # files read at the same time by all first readings of a folder together (_Readers)
READERS_BEHIND = 2  # by one that runs in the background
READ_AHEAD_FROM = 64  # a folder with fewer files is read one file after another
READ_AHEAD_FILES = 256  # how far the readers go ahead of the scan
READ_AHEAD_SIZE = 1024 * 1024  # a larger file is left to the scan, one at a time: the wait for it is its size, not its opening
READER_LOOKS = 0.01  # a reader with nothing to do looks for a name this often; it is ended by `over`, never by this time
AHEAD_DELAY = 1.0  # a chat opened and left again within this time does not have its folder read ahead
_FILETIME_EPOCH = 116_444_736_000_000_000  # 1970-01-01 in Windows ticks of 100 ns
_OID = re.compile(r"[0-9a-f]{40}")
# name -> (size, mtime_ns, change_ns, usn, (device, inode), blob id)
_Entries = dict[str, tuple[int, int, int, int, tuple[int, int], str]]


@dataclass(frozen=True)
class _Index:
    verified_ns: int
    entries: _Entries
    partial: bool = False  # published by a scan that was stopped part-way: every entry was read, the tree is not covered


@dataclass
class _Watch:
    root: Path
    identity: str
    account: str
    repo: Path
    index: _Index | None
    retry_at: float = 0
    used: bool = False  # by a turn, or read at the start: only then is it read whole again every ten minutes
    generation: int = 0  # bumped on every publication; the index file holds `saved_generation`
    saved_generation: int = 0
    save_lock: threading.Lock = field(default_factory=threading.Lock)


_watches: dict[Path, _Watch] = {}
_cache_lock = threading.Lock()
_source_claim: tuple[Path, threading.Event] | None = None
_vault_claims: dict[Path, threading.Event] = {}  # vaults being read ahead of the first turn; a turn takes over
_turn_lock = threading.Lock()
_reading = threading.BoundedSemaphore(READERS)
_active_roots: dict[str, list[int]] = {}  # active count and number of turns started on this root
_active_turns: dict[str, tuple[str, int, bool]] = {}
# Files whose cached blob id a full re-read proved wrong although every stamp matched: (repo -> name -> epoch).
# A turn that started before the correction cannot trust the before-image it took for those names.
_epoch = 0
_corrections: dict[Path, dict[str, int]] = {}
_interrupt: ContextVar = ContextVar("checkpoint_interrupt", default=None)
_heartbeat: ContextVar = ContextVar("checkpoint_heartbeat", default=None)
_verified_prefixes: ContextVar = ContextVar("checkpoint_verified_prefixes", default=None)
_given_up: ContextVar = ContextVar("checkpoint_given_up", default=None)  # set (threading.Event) when the turn being started was stopped
WAITING: ContextVar = ContextVar("checkpoint_waiting", default=None)  # f(source, is it waiting): who is told that a turn waits for its folders
_reading_ahead: ContextVar = ContextVar("checkpoint_reading_ahead", default=False)
_ahead: tuple | None = None  # (when asked, account, folder, bot): the one folder to read ahead next
_ahead_now: tuple | None = None  # ((account, folder, bot), Event): the one being read ahead
_ahead_read: set[tuple] = set()  # (store, account, folder) read ahead, or by a turn that took over, since the start
_mac_cache: bytes | None = None
_mac_failed = False
_worker_active = False  # while maintain() runs it writes the indexes, so a turn does not
_device_io = None


class Conflict(Exception):
    pass


class ObjectTooLarge(ValueError):
    pass


class _Stopped(Exception):
    """The scan was told to stop (shutdown, or a turn took over the warmup)."""


def _store_base() -> Path:
    """The folder whose own location is trusted (the operator's data folder, or an account's folder). Everything
    below it, in the checkpoint store, must be a real folder."""
    return Path(os.path.abspath(Path(STORE).parent if STORE else store().parent))


def _secure(path: Path, create: bool = False) -> Path:
    """`path`, inside the checkpoint store, as a canonical path with no link or junction on the way below the
    trusted base. A folder that is a link (a junction to another account's store, say) is refused, never
    followed. With `create`, missing folders are made one at a time, each after the one above it was checked."""
    base = _store_base()
    try:
        parts = Path(os.path.abspath(path)).relative_to(base).parts
    except ValueError as error:
        raise ValueError("Checkpoint path is outside its store.") from error
    current = Path(os.path.realpath(base))
    if not STORE and base.parent == Path(os.path.abspath(_accounts_dir())) and confined_files.linked(base):
        raise ValueError("Account folder is a link.")
    for index, part in enumerate(parts):
        current /= part
        try:
            info = os.lstat(current)
        except FileNotFoundError:
            if not create:
                return current.joinpath(*parts[index + 1:])
            try:
                os.mkdir(current)
            except FileExistsError:
                pass
            info = os.lstat(current)
        if (stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400
                or not stat.S_ISDIR(info.st_mode)):
            raise ValueError("The checkpoint store holds a link or a file where a folder belongs.")
    return current


def _accounts_dir() -> str:
    from core import accounts
    return accounts.ACCOUNTS_DIR


def _atomic_write(path: Path, data: bytes, *, same_if_present: bool = False, secure: bool = True) -> None:
    """Write through a temp file. Turns running at once (a burst of bot routines) write the same objects and
    the same new repository's HEAD: on Windows the second os.replace onto a file the first is placing fails
    with access denied (WinError 5, 100-bot scale test, 2026-11-10). `same_if_present`: the content is fixed
    by the name (an object, or HEAD and config), so a target that is already there is the same write.
    `secure`: the folder is checked link-free first (False for a folder the caller has just verified)."""
    if secure:
        path = _secure(path.parent, create=True) / path.name
    else:
        path.parent.mkdir(parents=True, exist_ok=True)
    handle, name = temp_beside(path, suffix=".tmp")
    try:
        with os.fdopen(handle, "wb") as tmp:
            tmp.write(data)
    except BaseException:
        _discard(name)
        raise
    for attempt in range(10):
        try:
            os.replace(name, path)
            return
        except PermissionError:
            if same_if_present and path.exists():
                break
            if attempt == 9:
                _discard(name)
                raise
            time.sleep(0.05)
    _discard(name)


def _discard(name: str) -> None:
    try:
        os.remove(name)
    except OSError:
        pass


def _held(handle, expected, guard) -> Path:
    """Windows: the held folder's path right now, refused unless it is still where the caller opened it, is not
    a link, and passes the privacy policy."""
    win = confined_files.win
    if win.attributes(handle) & 0x400:
        raise ValueError("The folder became a link.")
    current = Path(win.canonical(handle))
    if expected is not None and current != Path(expected):
        raise ValueError("The folder moved.")
    if guard is not None:
        guard(current)
    return current


def _replace_file(handle, leaf: str, data: bytes, expected=None, guard=None) -> None:
    """Atomically place `data` as `leaf` in a folder the caller holds open. POSIX works through the folder's
    descriptor. Windows has no create-relative call here, so it writes to the folder's path read from the held
    handle immediately before the write, after confirming it is the folder the caller opened (`expected`), not
    a link and allowed by `guard`, and confirms that again afterwards."""
    if os.name == "nt":
        _atomic_write(_held(handle, expected, guard) / leaf, data, secure=False)
        _held(handle, expected, guard)
        return
    temp = f".{leaf}.{uuid.uuid4().hex}.tmp"
    fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=handle)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp, leaf, src_dir_fd=handle, dst_dir_fd=handle)
    except BaseException:
        try:
            os.unlink(temp, dir_fd=handle)
        except OSError:
            pass
        raise


def _unlink_in(handle, leaf: str, expected=None, guard=None) -> None:
    if os.name == "nt":
        os.unlink(_held(handle, expected, guard) / leaf)
        _held(handle, expected, guard)
    else:
        os.unlink(leaf, dir_fd=handle)


def _mkdir_in(handle, leaf: str, expected=None, guard=None) -> None:
    try:
        if os.name == "nt":
            os.mkdir(_held(handle, expected, guard) / leaf)
            _held(handle, expected, guard)
        else:
            os.mkdir(leaf, dir_fd=handle)
    except FileExistsError:
        pass


def _repo(root: Path, identity=None, *, create=True, legacy=False) -> Path:
    if legacy:
        key_material = os.path.normcase(str(root))
    else:
        if identity is None:
            with confined_files.anchor(root) as opened:
                identity = opened.identity
        key_material = "root:" + identity
    key = hashlib.sha256(key_material.encode()).hexdigest()
    repo = _secure(store() / "repos" / key, create)
    if create and not (repo / "HEAD").exists():
        _atomic_write(repo / "HEAD", b"ref: refs/heads/checkpoints\n", secure=False)
        _atomic_write(repo / "config", b"[core]\n\trepositoryformatversion = 0\n\tbare = true\n", secure=False)
    return repo


def _object(repo: Path, kind: str, body: bytes) -> str:
    raw = f"{kind} {len(body)}\0".encode() + body
    oid = hashlib.sha1(raw).hexdigest()
    target = repo / "objects" / oid[:2] / oid[2:]
    if not target.exists():
        verified = _verified_prefixes.get()  # a snapshot checks each objects/xx folder once
        if verified is None or (repo, oid[:2]) not in verified:
            _secure(target.parent, create=True)
            if verified is not None:
                verified.add((repo, oid[:2]))
        _atomic_write(target, zlib.compress(raw), same_if_present=True, secure=False)
    return oid


def blob_oid(body: bytes) -> str:
    return hashlib.sha1(b"blob " + str(len(body)).encode() + b"\0" + body).hexdigest()


def _read_object(repo: Path, oid: str, cap=MAX_FILE) -> tuple[str, bytes]:
    if len(oid) != 40 or any(c not in "0123456789abcdef" for c in oid):
        raise ValueError("invalid object id")
    limit = cap + 128  # object header
    with (_secure(repo / "objects" / oid[:2]) / oid[2:]).open("rb") as stream:
        compressed = stream.read(limit + limit // 100 + 1024)
        if stream.read(1):
            raise ObjectTooLarge("Checkpoint object exceeds the size limit.")
    decoder = zlib.decompressobj()
    raw = decoder.decompress(compressed, limit)
    if len(raw) == limit:
        raise ObjectTooLarge("Checkpoint object exceeds the size limit.")
    if not decoder.eof or decoder.unused_data:
        raise ValueError("Checkpoint object is oversized or invalid.")
    header, body = raw.split(b"\0", 1)
    kind, size = header.split(b" ", 1)
    if len(body) > cap:
        raise ObjectTooLarge("Checkpoint object exceeds the size limit.")
    if len(body) != int(size) or hashlib.sha1(raw).hexdigest() != oid:
        raise ValueError("corrupt checkpoint object")
    return kind.decode(), body


def _kill_tree(process) -> None:
    if os.name == "nt":
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(process.pid)],
                       capture_output=True, timeout=5, check=False)
    else:
        process.kill()


def _stop_git(process) -> None:
    """Kill Git's whole tree and reap it, so no pipe or zombie outlives the scan."""
    try:
        _kill_tree(process)
    except (OSError, subprocess.SubprocessError):
        process.kill()
    try:
        process.communicate(timeout=5)
    except subprocess.TimeoutExpired:
        pass


def _git_paths(root: Path) -> list[str] | None:
    if not (root / ".git").exists():
        return None
    # Git must not inherit the app's stdin: a pending read on it held Git for Windows'
    # real git.exe before main() for a minute. On timeout the whole tree goes, since
    # killing only the git.exe launcher left the real one holding the output pipes.
    # The wait is in short slices so a stop (shutdown, a turn taking over the warmup) ends Git at once.
    stopped = _interrupt.get()
    try:
        process = subprocess.Popen(["git", *git_read.FLAGS, "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
                                   cwd=root, env=git_read.environment(), stdin=subprocess.DEVNULL,
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    except OSError:
        return None
    deadline = time.monotonic() + GIT_TIMEOUT
    done = False
    try:
        while True:
            try:
                stdout, _ = process.communicate(timeout=0.2)
                done = True
                break
            except subprocess.TimeoutExpired:
                if stopped is not None and stopped():
                    raise _Stopped()
                if time.monotonic() >= deadline:
                    return None
    finally:
        if not done:
            _stop_git(process)
    if process.returncode:
        return None
    return [os.fsdecode(p) for p in stdout.split(b"\0") if p]


def _files(root: Path, opened, policy):
    listed = _git_paths(root)
    if listed is not None:
        for name in listed:
            if SKIP_DIRS.isdisjoint(name.replace("\\", "/").split("/")):
                yield name
        return
    pending = ['']
    source = str(root) == str(Path(BASE_DIR).resolve())
    archive = store().resolve().parts
    while pending:
        prefix = pending.pop()
        try:
            with opened.scan(prefix, policy=policy) as (_, entries):
                for item, directory, _, blocked in entries:
                    if item in ('.', '..') or blocked or item.casefold() in SKIP_DIRS:
                        continue
                    name = f'{prefix}/{item}' if prefix else item
                    if directory:
                        if (source and name in ('data', 'electron/runtime')) or (
                                (root / name).parts[:len(archive)] == archive):
                            continue
                        pending.append(name)
                    else:
                        yield name
        except (ValueError, OSError):
            continue


def _object_folders(objects: str) -> set[str]:
    """The id-prefix folders in an objects folder the caller has just verified (_secure): real folders only, never
    a link or a junction, from the one listing."""
    try:
        with os.scandir(objects) as listing:
            return {entry.name for entry in listing if entry.is_dir(follow_symlinks=False)
                    and not getattr(entry.stat(follow_symlinks=False), "st_file_attributes", 0) & 0x400}
    except OSError:
        return set()


def _blob_stored(stored: dict[str, set[str]], objects: str, oid: str) -> bool:
    """Whether the blob file exists, from one directory listing per id prefix per snapshot."""
    names = stored.get(oid[:2])
    if names is None:
        if "" not in stored:
            stored[""] = _object_folders(objects)
        try:
            names = set(os.listdir(os.path.join(objects, oid[:2]))) if oid[:2] in stored[""] else set()
        except OSError:
            names = set()
        stored[oid[:2]] = names
    return oid[2:] in names


def _change_ns(stream, info) -> int:
    """When the file was last changed, in Unix nanoseconds, from the open handle; 0 when the volume gives none.
    Windows: NTFS ChangeTime (Python's st_ctime there is the creation time). POSIX: st_ctime."""
    if os.name != "nt":
        return info.st_ctime_ns
    try:
        import msvcrt
        raw = confined_files.win.info(msvcrt.get_osfhandle(stream.fileno()), 0, 40)  # FILE_BASIC_INFO
    except (OSError, ValueError):
        return 0
    ticks = int.from_bytes(raw[24:32], "little")
    return (ticks - _FILETIME_EPOCH) * 100 if ticks > _FILETIME_EPOCH else 0


def _usn(stream) -> int:
    """See `_handle_usn`; 0 off Windows."""
    if os.name != "nt":
        return 0
    try:
        import msvcrt
        return _handle_usn(msvcrt.get_osfhandle(stream.fileno()))
    except (OSError, ValueError):
        return 0


def _handle_usn(handle) -> int:
    """The file's current NTFS USN from the open handle (FSCTL_READ_FILE_USN_DATA), which the change journal
    assigns and user mode cannot set; 0 where there is none (POSIX, no journal, other file systems)."""
    global _device_io
    try:
        import ctypes
        from ctypes import wintypes
        if _device_io is None:
            function = ctypes.WinDLL("kernel32", use_last_error=True).DeviceIoControl
            function.restype = wintypes.BOOL
            function.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPVOID, wintypes.DWORD, wintypes.LPVOID,
                                 wintypes.DWORD, ctypes.POINTER(wintypes.DWORD), wintypes.LPVOID]
            _device_io = function
        buffer, returned = ctypes.create_string_buffer(256), wintypes.DWORD()
        if not _device_io(handle, 0x900EB, None, 0, buffer, len(buffer),
                          ctypes.byref(returned), None):
            return 0
        raw = buffer.raw[:returned.value]
        offset = {2: 24, 3: 40}.get(int.from_bytes(raw[4:6], "little"))  # USN_RECORD_V2 or V3
        return int.from_bytes(raw[offset:offset + 8], "little") if offset and len(raw) >= offset + 8 else 0
    except (OSError, ValueError):
        return 0


def _mac_key(create: bool = False) -> bytes | None:
    """The key that authenticates the persisted index. It is derived from the install key, which is kept outside
    every checkpoint store, so someone who can only write the store cannot forge an entry. None: no usable key,
    and the index is neither saved nor trusted. Only maintenance (`create`) may make the key file; a turn only
    uses one that exists. A failure is remembered and logged once."""
    global _mac_cache, _mac_failed
    if _mac_cache is None and not _mac_failed:
        try:
            from core import secret_storage
            if not create and secret_storage._fernet is None and not os.path.exists(secret_storage._KEY_FILE):
                return None
            install_key = secret_storage._install_key_bytes()  # data/.secret_key
            _mac_cache = hmac.new(install_key, b"kairos/file-checkpoints-stat-cache", hashlib.sha256).digest()
        except Exception:
            _mac_failed = True
            logger.warning("No key is available to authenticate the checkpoint stat cache; it is not persisted.")
            return None
    return _mac_cache


def _entry(row) -> tuple | None:
    if type(row) is not list or len(row) != 7:
        return None
    size, mtime, change, usn, device, inode, oid = row
    if (any(type(value) is not int for value in (size, mtime, change, usn, device, inode)) or size < 0 or usn < 0
            or type(oid) is not str or not _OID.fullmatch(oid)):
        return None
    return size, mtime, change, usn, (device, inode), oid


def _load_index(repo: Path, identity: str) -> _Index | None:
    """The persisted index, or None for anything short of a complete, authentic, well-formed one. The file is
    opened through the repository folder's handle (no link, regular files only) and read with a bound."""
    key = _mac_key()
    if key is None:
        return None
    try:
        with confined_files.anchor(repo) as opened, opened.file("stat-cache") as (_, stream, info):
            if info.st_size > INDEX_MAX_BYTES:
                return None
            raw = confined_files.read_capped(stream, INDEX_MAX_BYTES)
        if len(raw) > INDEX_MAX_BYTES:
            return None
        digest, body = raw.split(b"\n", 1)
        if not hmac.compare_digest(hmac.new(key, body, hashlib.sha256).hexdigest().encode(), digest):
            return None
        version, saved_identity, saved_repo, verified_ns, partial, rows = json.loads(body)
        if (version != CACHE_VERSION or saved_identity != identity or saved_repo != repo.name
                or type(verified_ns) is not int or not 0 < verified_ns <= time.time_ns() or type(partial) is not bool
                or type(rows) is not dict or len(rows) > INDEX_MAX_ENTRIES):
            return None
        entries = {}
        for name, row in rows.items():
            entry = _entry(row)
            if entry is None or not name or len(name) > 4096:
                return None
            entries[name] = entry
        return _Index(verified_ns, entries, partial)
    except FileNotFoundError:
        return None
    except Exception:  # corrupt, hostile, oversized, a link or a FIFO in its place: all a cache miss
        logger.debug("Ignoring the checkpoint stat cache in %s", repo, exc_info=True)
        return None


def _watch(repo: Path, root: Path, identity: str, account: str) -> _Watch:
    with _cache_lock:
        watch = _watches.get(repo)
        if watch is not None:
            watch.account = account  # The latest turn is the proof this account still owns the root.
            if watch.root != root:
                watch.root = root  # The same directory can have moved since the last turn.
                watch.retry_at = 0
            return watch
    index = _load_index(repo, identity)
    with _cache_lock:
        return _watches.setdefault(repo, _Watch(root, identity, account, repo, index))


def _write_index(repo: Path, watch: _Watch, index: _Index) -> None:
    key = _mac_key()
    if key is None:
        return
    rows = {name: [size, mtime, change, usn, device, inode, oid]
            for name, (size, mtime, change, usn, (device, inode), oid) in index.entries.items()}
    body = json.dumps([CACHE_VERSION, watch.identity, repo.name, index.verified_ns, index.partial, rows],
                      separators=(",", ":")).encode()
    repo = _secure(repo)
    with confined_files.anchor(repo) as opened:
        _replace_file(opened.handle, "stat-cache", hmac.new(key, body, hashlib.sha256).hexdigest().encode() + b"\n" + body,
                      expected=opened.path)


def _save_index(repo: Path, watch: _Watch, *, wait: bool = False) -> None:
    """Write the newest published index. A foreground snapshot never waits for a write already under way: the
    writer sees the newer generation when it finishes and writes that too, so a publication that overlaps a
    save is not lost. `wait` (shutdown) blocks for the lock."""
    while True:
        if not watch.save_lock.acquire(blocking=wait):
            return
        try:
            with _cache_lock:
                index, generation = watch.index, watch.generation
                if index is None or generation == watch.saved_generation:
                    return
            try:
                _write_index(repo, watch, index)
            except (OSError, ValueError):
                logger.debug("Could not save checkpoint stat cache for %s", watch.root, exc_info=True)
                return
            with _cache_lock:
                watch.saved_generation = max(watch.saved_generation, generation)
        finally:
            watch.save_lock.release()
        with _cache_lock:
            if watch.index is None or watch.generation == watch.saved_generation:
                return


def _save_soon(repo: Path, watch: _Watch) -> None:
    """A turn leaves the index write to the maintenance thread; with none running (tests, scripts) it writes."""
    if not _worker_active:
        _save_index(repo, watch)


def flush_indexes() -> None:
    """Write every index not yet on disk (clean shutdown)."""
    with _cache_lock:
        pending = list(_watches.items())
    for repo, watch in pending:
        _save_index(repo, watch, wait=True)


def _record_corrections(repo: Path, names: list[str]) -> None:
    """Call with `_cache_lock` held, in the same section that publishes the corrected index."""
    global _epoch
    _epoch += 1
    seen = _corrections.setdefault(repo, {})
    for name in names:
        seen[name] = _epoch
    while len(seen) > 10_000:
        del seen[next(iter(seen))]


def _epoch_now() -> int:
    with _cache_lock:
        return _epoch


def _corrected_since(repo: Path, epoch: int) -> set[str]:
    with _cache_lock:
        return {name for name, at in _corrections.get(repo, {}).items() if at > epoch}


def _snapshot(root: Path, *, identity=None, interrupted=None, rehash=False):
    if interrupted is None:
        with _cache_lock:
            claim, vault = _source_claim, _vault_claims.get(root)
        if vault is not None:
            vault.set()
        if claim is not None and root == Path(BASE_DIR).resolve() and claim[0] == store():
            claim[1].set()
        if (given_up := _given_up.get()) is not None:
            interrupted = given_up.is_set
            if interrupted():
                return None
    elif interrupted():
        return None
    with confined_files.anchor(root) as opened:
        if identity is not None and opened.identity != identity:
            raise ValueError("Checkpoint root has changed.")
        box = _heartbeat.get()
        if box is not None:  # a maintenance scan: abandoned when it stalls, see _run_scan
            base = interrupted
            interrupted = lambda: box["abandoned"] or (base is not None and base())
        token, seen = _interrupt.set(interrupted), _verified_prefixes.set(set())
        try:
            return _snapshot_open(root, opened, interrupted, rehash)
        except _Stopped:
            return None
        finally:
            _interrupt.reset(token)
            _verified_prefixes.reset(seen)


class _Walker:
    """Opens the files of one snapshot directory by directory. Each directory is opened once, relative to its
    verified parent (no link or reparse point, a real directory, its canonical name from the handle, the
    privacy policy on its path), and kept open while the next names stay inside it; a file is then opened once,
    relative to its directory's handle, and that one handle serves the stat, the change time, the USN and the
    read. The same checks run as in confined_files.Root.open, once per directory instead of once per file's
    every ancestor. A held directory is re-checked on every reuse, at no extra call: on Windows the file's own
    canonical path must have the directory's path as its parent; on POSIX the directory descriptor must still
    be the object at its path. If the directory moved during the scan, the chain is dropped and reopened by
    name from the root, so later names read what is there now, or drop out."""

    def __init__(self, opened):
        self.opened = opened
        self.policy = None
        # (requested name, actual name, handle, path, posix prefix, ExitStack, normalized path, (dev, ino))
        self.chain = []
        self.device = None  # the root's volume: with no reparse point on the way, every file below is on it

    def unchanged(self, name, cache, before_ns):
        """(recorded name, cache row) when the file is provably the one the cache holds, else None and the caller
        opens it in full. Windows only. The same verified directory, the same handle-relative open and the same
        checks as `file`, and the same stamp (size, both times, USN, volume and file ID, all from this one handle),
        read in two calls and without the second handle and stream that only reading the bytes needs."""
        if os.name != "nt" or not cache:
            return None
        win = confined_files.win
        if self.device is None:
            try:
                self.device = int.from_bytes(win.info(self.opened.handle, 18, 24)[:8], "little")
            except OSError:
                self.device = -1  # no FILE_ID_INFO here: every file is opened in full
        *dirs, leaf = name.split("/")
        if self.device < 0 or len(name) > 1024 or leaf.casefold() in SKIP_DIRS:
            return None
        confined_files.components(leaf)
        self._locate(dirs)
        handle, _, prefix, expected = self._here()
        child = win.child(handle, leaf, False)
        try:
            found = win.stat_info(child)
            if found is None or found[4] & 0x450:  # a link, a device or a folder
                return None
            parent, actual = os.path.split(win.canonical(child))
            if os.path.normcase(parent) != expected:
                return None  # the directory moved, or another hard link's name
            hit = cache.get(prefix + actual)
            if hit is None:
                return None
            file_id, written, changed, size, _ = found
            written, changed = (written - _FILETIME_EPOCH) * 100, (changed - _FILETIME_EPOCH) * 100
            if (not file_id or changed <= 0 or max(written, changed) >= before_ns or hit[0] != size or hit[1] != written
                    or hit[2] != changed or hit[4] != (self.device, file_id) or hit[3] != _handle_usn(child)):
                return None
            if actual != leaf:
                confined_files.components(actual)
            return prefix + actual, hit
        finally:
            win.close(child)

    def close(self):
        self._truncate(0)

    def _truncate(self, keep):
        while len(self.chain) > keep:
            self.chain.pop()[5].close()

    def _here(self):
        if self.chain:
            top = self.chain[-1]
            return top[2], top[3], top[4] + "/", top[6]
        return self.opened.handle, self.opened.path, "", os.path.normcase(str(self.opened.path))

    def _enter(self, part):
        handle, path, prefix, _ = self._here()
        closer = ExitStack()
        try:
            confined_files.components(part)
            if part.casefold() in SKIP_DIRS:
                raise ValueError("Excluded checkpoint path.")
            self.policy(path / part)
            child, actual, _ = confined_files._open_child(closer, handle, part, True)
            confined_files.components(actual)
            path = path / actual
            self.policy(path)
            ident = None
            if os.name != "nt":
                info = os.fstat(child)
                ident = (info.st_dev, info.st_ino)
        except BaseException:
            closer.close()
            raise
        self.chain.append((part, actual, child, path, prefix + actual, closer, os.path.normcase(str(path)), ident))

    def _dir_in_place(self) -> bool:
        if not self.chain:
            return True
        top = self.chain[-1]
        if os.name == "nt":
            return os.path.normcase(confined_files.win.canonical(top[2])) == top[6]
        try:
            now = os.lstat(top[3])
        except OSError:
            return False
        return (now.st_dev, now.st_ino) == top[7]

    def _locate(self, dirs):
        keep = 0
        while keep < len(self.chain) and keep < len(dirs) and self.chain[keep][0] == dirs[keep]:
            keep += 1
        self._truncate(keep)
        for part in dirs[keep:]:
            self._enter(part)

    @contextmanager
    def file(self, name):
        if len(name) > 1024:
            raise ValueError("Use a relative worktree path with forward slashes.")
        *dirs, leaf = name.split("/")
        confined_files.components(leaf)
        if leaf.casefold() in SKIP_DIRS:
            raise ValueError("Excluded checkpoint path.")
        for attempt in (0, 1):
            self._locate(dirs)
            handle, _, prefix, expected = self._here()
            stack = ExitStack()
            try:
                child, actual, stale = self._open_leaf(stack, handle, leaf, expected)
            except BaseException:
                stack.close()
                raise
            if not stale:
                break
            stack.close()
            self._truncate(0)  # the directory moved: start again from the root, by name
            if attempt:
                raise ValueError("A directory moved during the scan.")
        with stack:
            confined_files.components(actual)
            if os.name == "nt":
                fd = confined_files.win.fd(confined_files.win.duplicate(child), False)
            else:
                fd = os.dup(child)
            with os.fdopen(fd, "rb") as stream:
                yield prefix + actual, stream, os.fstat(fd)

    def _open_leaf(self, stack, handle, leaf, expected):
        """(file handle, name to record, directory moved?). Windows: the handle's canonical path says where the
        directory is and, for a hard link, may name another link: then the walked name is recorded, as the
        handle was opened by that name under the verified directory."""
        if os.name != "nt":
            child, actual, _ = confined_files._open_child(stack, handle, leaf, False)
            return child, actual, not self._dir_in_place()
        win = confined_files.win
        child = win.child(handle, leaf, False)
        stack.callback(win.close, child)
        attrs = win.attributes(child)
        if attrs & 0x440:
            raise ValueError("Links and special files cannot be opened.")
        if attrs & 0x10:
            raise ValueError("Unexpected file type.")
        parent, actual = os.path.split(win.canonical(child))
        if os.path.normcase(parent) == expected:
            return child, actual, False
        if self._dir_in_place():
            return child, leaf, False  # another hard link's name came back: the directory is where it was
        return child, leaf, True


class _Readers:
    """Reads the files of a first scan a little ahead of it, several at once, and keeps nothing. Windows hands a file over
    slowly the first time it is read (the virus scanner looks at it: 8 ms for a small one) and at once after that. The scan
    itself is unchanged: it opens, checks, reads and stores every file on its own, one after another, so what it finds
    does not depend on this. Each reader has its own _Walker on its own handle to the root, with the same checks. At most
    READERS files are open here at a time, for all scans together, each no larger than READ_AHEAD_SIZE. A file that has no
    room left in the folder's MAX_TOTAL is not read here either. Without a thread to spare the scan goes on alone.

    A reader waits for nothing but `over`, which close() sets, and looks for its next name or its turn in between. It must
    never wait on something several share, with a time limit or without: one that is missed there stays, and holds the folder
    open, until Kairos closes (queue.SimpleQueue on Python 3.12 did that)."""

    def __init__(self, root, identity, policy, stopped, known, count):
        self.root, self.identity, self.policy, self.stopped, self.known = root, identity, policy, stopped, known
        self.names: collections.deque = collections.deque()
        self.over, self.passed = threading.Event(), 0     # `passed`: how many names the scan has taken
        self.room = MAX_TOTAL       # what the scan can still keep of this folder; it says so before each file
        self.threads = [threading.Thread(target=copy_context().run, args=(self._read,), name="checkpoint-reader", daemon=True)
                        for _ in range(count)]

    def ahead(self, names):
        """The same names in the same order, each told to the readers before the scan gets to it."""
        waiting = collections.deque()
        for place, name in enumerate(names):
            if place == READ_AHEAD_FROM:
                self._start()
            if place < READ_AHEAD_FROM or not self.threads:
                self.passed += 1
                yield name
                continue
            waiting.append(name)
            self.names.append((place, name))
            if self.stopped():
                break       # the scan looks at the same thing with the next name
            if len(waiting) >= READ_AHEAD_FILES:
                self.passed += 1
                yield waiting.popleft()
        while waiting:
            self.passed += 1
            yield waiting.popleft()

    def _start(self):
        for place, thread in enumerate(self.threads):
            try:
                thread.start()
            except RuntimeError as exc:     # the system has none left: go on with those that run, or with none
                logger.warning("only %d checkpoint readers started: %s", place, exc)
                self.threads = self.threads[:place]
                return

    def _read(self):
        try:
            with confined_files.anchor(self.root) as opened:
                if opened.identity != self.identity:
                    return
                walker = _Walker(opened)
                walker.policy = self.policy
                try:
                    while not self._ended():
                        try:
                            place, name = self.names.popleft()
                        except IndexError:
                            self.over.wait(READER_LOOKS)
                            continue
                        name = name.replace("\\", "/")
                        if place >= self.passed and self.room > 0 and not self.known(name):
                            self._one(walker, name)
                finally:
                    walker.close()
        except (OSError, ValueError):
            pass    # the scan meets the same and says it

    def _one(self, walker, name):
        while not _reading.acquire(blocking=False):
            if self._ended():
                return
            self.over.wait(READER_LOOKS)
        try:
            with walker.file(name) as (_, handle, info):
                if info.st_size <= min(READ_AHEAD_SIZE, self.room):
                    handle.read(info.st_size + 1)
        except (OSError, ValueError):
            pass
        finally:
            _reading.release()

    def _ended(self) -> bool:
        return self.over.is_set() or self.stopped()

    def close(self):
        """A reader is between two small files, so this is short; one that hangs in the filesystem is left to itself."""
        self.over.set()
        until = time.monotonic() + 1
        for thread in self.threads:
            if thread.is_alive():
                thread.join(max(0.0, until - time.monotonic()))


def _snapshot_open(root, opened, interrupted, rehash):
    walker = _Walker(opened)
    with ExitStack() as closing:
        closing.callback(walker.close)
        return _snapshot_scan(root, opened, interrupted, rehash, walker, closing)


def _snapshot_scan(root, opened, interrupted, rehash, walker, closing):
    from core import accounts
    account = accounts.effective_account()
    privacy = confined_files.private_guard(account)

    def policy(path):
        privacy(path)
        if path.name.casefold() in SKIP_DIRS:
            raise ValueError("Excluded checkpoint path.")

    def stopped():
        return interrupted is not None and interrupted()

    policy(opened.path)
    walker.policy = policy
    repo = _repo(root, opened.identity)
    watch = _watch(repo, root, opened.identity, account)
    start_ns = time.time_ns()
    with _cache_lock:
        watch.used = watch.used or not (rehash or _reading_ahead.get())
        previous = watch.index
    full = rehash or previous is None
    cache = {} if full else previous.entries
    prior = previous.entries if previous is not None else {}
    # A turn that takes over a cold warmup picks up the entries the warmup has shared so far.
    share = not rehash and (previous is None or previous.partial)
    shared: _Index | None = None
    warmup = interrupted is not None and not rehash and previous is None
    next_share = PARTIAL_FIRST
    fresh: _Entries = {}
    manifest: dict[str, str] = {}
    skipped: list[str] = []
    corrections: list[str] = []
    stored: dict[str, set[str]] = {}
    objects = os.fspath(_secure(repo / "objects", create=True))
    root_str = os.fspath(root)
    total = 0

    def publish_partial():
        """A stopped cold pass keeps what it read: each entry was read in this pass."""
        if fresh:
            with _cache_lock:
                if watch.index is None or watch.index.partial:
                    watch.index = _Index(start_ns, dict(fresh), partial=True)
                    watch.generation += 1
        return None

    box = _heartbeat.get()
    names, readers = _files(root, opened, policy), None
    if share and READERS and not os.fspath(opened.path).startswith("\\\\"):     # a network folder: read once, not twice
        def known(name):
            live = watch.index
            return name in cache or (live is not None and name in live.entries)
        readers = _Readers(root, opened.identity, policy, stopped, known, READERS if box is None else READERS_BEHIND)
        names = readers.ahead(names)
        closing.callback(readers.close)
    for name in names:
        if box is not None:
            box["beat"] = time.monotonic()
        if readers is not None:
            readers.room = MAX_TOTAL - total
        if stopped():
            publish_partial()
            _save_soon(repo, watch)
            return None
        if warmup and len(fresh) >= next_share:
            publish_partial()
            next_share *= 2
        path = os.path.join(root_str, name)
        try:
            known = walker.unchanged(name.replace("\\", "/"), cache, start_ns - RACY_NS)
            if (known is not None and known[1][0] <= min(MAX_FILE, MAX_TOTAL - total)
                    and _blob_stored(stored, objects, known[1][5])):
                posix, hit = known
                total += hit[0]
                manifest[posix] = hit[5]
                fresh[posix] = hit
                continue
            with walker.file(name.replace("\\", "/")) as (posix, handle, info):
                size = info.st_size
                cap = min(MAX_FILE, MAX_TOTAL - total)
                if size > cap:
                    skipped.append(posix)
                    continue
                change = _change_ns(handle, info)
                usn = _usn(handle)
                stamp = (size, info.st_mtime_ns, change, usn, (info.st_dev, info.st_ino))
                # No change time (FAT, exFAT) leaves size, mtime and inode: see the comment on the cache.
                settled = bool(info.st_ino) and max(info.st_mtime_ns, change) < start_ns - RACY_NS
                hit = cache.get(posix)
                source = None
                if hit is None and share:
                    live = watch.index
                    if live is not None and live is not previous:
                        hit, source = live.entries.get(posix), live
                if (hit and settled and hit[:5] == stamp and _blob_stored(stored, objects, hit[5])):
                    total += size
                    manifest[posix] = hit[5]
                    fresh[posix] = hit
                    if source is not None and (shared is None or source.verified_ns < shared.verified_ns):
                        shared = source
                    continue
                body = confined_files.read_capped(handle, cap)
                if len(body) > cap:
                    skipped.append(posix)
                    continue
                # A write that landed while the bytes were read leaves them describing no stamp we took.
                after = os.fstat(handle.fileno())
                stable = (after.st_size, after.st_mtime_ns, _change_ns(handle, after), _usn(handle)) == stamp[:4]
            total += len(body)
            oid = _object(repo, "blob", body)
            manifest[posix] = oid
            if len(body) == size and settled and stable:
                before = prior.get(posix)
                if rehash and before and before[:5] == stamp and before[5] != oid:
                    corrections.append(posix)  # every stamp matched, yet the bytes were not those cached
                fresh[posix] = (*stamp, oid)
        except FileNotFoundError:
            continue
        except (OSError, ValueError) as exc:
            skipped.append(name)
            logger.warning("checkpoint skipped %s: %s", path, exc)
    if stopped():
        publish_partial()
        _save_soon(repo, watch)
        return None
    verified = start_ns if full else previous.verified_ns
    if shared is not None:
        verified = min(verified, shared.verified_ns)
    if corrections:
        logger.warning("%d checkpoint cache entries were stale in %s; re-read", len(corrections), root)
    with _cache_lock:
        # Recorded and published in one section: a turn that reads the new epoch also sees the new index.
        if corrections:
            _record_corrections(repo, corrections)
        # A completed rehash supersedes snapshots based on its old hashes.
        # A turn finishing later with those hashes must never publish them again.
        current = watch.index
        if rehash or current is previous or (current is not None and current.partial):
            if full or fresh != cache:
                watch.index = _Index(verified, fresh)
                watch.generation += 1
    _save_soon(repo, watch)
    if rehash:
        return None  # Refresh the index without creating an unreferenced tree.
    return _tree(repo, manifest), manifest, skipped


def _tree(repo: Path, items: dict[str, str]) -> str:
    entries: dict[str, dict[str, str] | str] = {}
    for name, oid in items.items():
        parts = name.split("/")
        branch = entries
        for part in parts[:-1]:
            branch = branch.setdefault(part, {})  # type: ignore[assignment]
        branch[parts[-1]] = oid
    def encode(branch: dict) -> str:
        out = bytearray()
        for name, value in sorted(branch.items(), key=lambda pair: pair[0].encode() + (b"/" if isinstance(pair[1], dict) else b"")):
            is_dir = isinstance(value, dict)
            child = encode(value) if is_dir else value
            out.extend(("40000" if is_dir else "100644").encode() + b" " + name.encode() + b"\0" + bytes.fromhex(child))
        return _object(repo, "tree", bytes(out))
    return encode(entries)


def _commit(repo: Path, tree_oid: str, event_id: str, phase: str) -> str:
    stamp = int(time.time())
    body = (f"tree {tree_oid}\nauthor JARVIS <jarvis@localhost> {stamp} +0000\n"
            f"committer JARVIS <jarvis@localhost> {stamp} +0000\n\n"
            f"{event_id} {phase}\n").encode()
    oid = _object(repo, "commit", body)
    _atomic_write(repo / "refs" / "checkpoints" / event_id / phase, f"{oid}\n".encode())
    return oid


def _event_path(event_id: str) -> Path:
    if len(event_id) != 32 or any(c not in "0123456789abcdef" for c in event_id):
        raise KeyError(event_id)
    return _secure(store() / "events") / f"{event_id}.json"


def _save(event: dict) -> None:
    _atomic_write(_event_path(event["id"]), json.dumps(event, ensure_ascii=False).encode())  # re-checks its folder


def _app_folder(root: Path, vault: Path) -> bool:
    """The app's own source or data, or a folder holding either. The chosen vault is never one, even when it
    sits in the data folder (the default vault does)."""
    if root == vault:
        return False
    source, data = Path(BASE_DIR).resolve(), Path(DATA_DIR).resolve()
    if any(root == app or app.is_relative_to(root) for app in (source, data)):
        return True
    return root.is_relative_to(source) or root.is_relative_to(data)


def _bot_roots(workspace: str | None) -> list[Path]:
    """A bot's turn changes only its working folder: the conversation's workspace, else the vault (the folder its
    file tools are fenced to, core/brain.py fence_roots). Never the app's own source or data: a bot turn in a
    source checkout snapshotted the whole tree, 418 MB and 27,000 files after 150 turns (100-bot scale test,
    2026-11-10). A bot's own folder and generated files live in the data folder and are not checkpointed."""
    vault = Path(resolve_vault_dir()).resolve()
    folder = Path(os.path.abspath(workspace)) if workspace else vault
    return [folder] if folder.is_dir() and not _app_folder(folder, vault) else []


def _roots(workspace: str | None = None, bot: bool = False) -> list[Path]:
    from core import accounts
    machine = accounts.has_machine_access()
    if not machine:
        workspace = None
    if bot:
        return _bot_roots(workspace)
    roots = [Path(resolve_vault_dir()).resolve()]
    source_root = Path(BASE_DIR).resolve()
    if machine and (source_root / ".git").exists() and str(source_root) not in map(str, roots):
        roots.append(source_root)
    if workspace:
        folder = Path(os.path.abspath(workspace))
        if str(folder) not in map(str, roots):
            roots.append(folder)
    return [root for root in roots if root.is_dir()]


def _snapshot_all(roots):
    def snapshot(root, identity):
        try:
            return _snapshot(root, identity=identity)
        except (OSError, ValueError):
            logger.warning("Skipping unavailable checkpoint root %s", root, exc_info=True)
            return None

    if len(roots) < 2:
        return [snapshot(root, identity) for root, identity in roots]
    with ThreadPoolExecutor(max_workers=len(roots)) as pool:
        jobs = [pool.submit(copy_context().run, snapshot, root, identity) for root, identity in roots]
        return [job.result() for job in jobs]


def claim_source_warmup() -> bool:
    """Reserve the dev-checkout warmup before its thread starts. A turn can take priority."""
    global _source_claim
    if not (Path(BASE_DIR).resolve() / ".git").exists():
        return False
    archive = store()
    with _cache_lock:
        if _source_claim is not None:
            return False
        _source_claim = archive, threading.Event()
        return True


def _run_scan(job, stop: threading.Event):
    """Run one scan on a worker thread this one can walk away from. At shutdown the worker gets SCAN_GRACE
    seconds to notice the stop; one stuck inside a filesystem call (a dead network share) is abandoned: it is a
    daemon, it checks the stop and its abandonment before it publishes, and it cannot hold shutdown or the
    interpreter. A scan that finishes no file for STALL_SECONDS is abandoned the same way, so one dead share
    cannot stop maintenance of the other roots."""
    outcome = {}
    box = {"beat": time.monotonic(), "abandoned": False}

    def target():
        _heartbeat.set(box)
        try:
            outcome["value"] = job()
        except BaseException as error:  # handed to the caller below
            outcome["error"] = error

    worker = threading.Thread(target=target, name=threading.current_thread().name, daemon=True)
    worker.start()
    while worker.is_alive():
        worker.join(0.2)
        if stop.is_set():
            worker.join(SCAN_GRACE)
            if worker.is_alive():
                box["abandoned"] = True
                logger.warning("A checkpoint scan is stuck in the filesystem; abandoning it at shutdown.")
                return None
            break
        if worker.is_alive() and time.monotonic() - box["beat"] > STALL_SECONDS:
            box["abandoned"] = True
            logger.warning("A checkpoint scan made no progress for %s seconds; abandoning it.", STALL_SECONDS)
            return None
    if "error" in outcome:
        raise outcome["error"]
    return outcome.get("value")


def warm_source(stop: threading.Event) -> None:
    """Populate the local cache unless a turn needs to snapshot the same checkout."""
    global _source_claim
    with _cache_lock:
        claim = _source_claim

    def interrupted():
        return stop.is_set() or (claim is not None and claim[1].is_set())

    try:
        _run_scan(lambda: _snapshot(Path(BASE_DIR).resolve(), interrupted=interrupted), stop)
    except Exception:
        logger.exception("could not warm file checkpoints for %s", BASE_DIR)
    finally:
        with _cache_lock:
            if _source_claim is claim:
                _source_claim = None


def warm_vaults(stop: threading.Event) -> None:
    """Read each account's vault once after startup, so the first message does not wait for it: 1,500 notes nothing
    had read yet took over 20 seconds (2026-12-22). A turn that starts meanwhile takes over and keeps what was read.
    Nothing is created or chosen here: an account with no vault folder yet is passed over."""
    from core import accounts
    from core.vault import chosen_vault_dir
    for account in accounts.all_accounts():
        if stop.is_set():
            return
        claimed = threading.Event()
        root = None

        def scan():
            with accounts.as_account(account):
                return _snapshot(root, interrupted=lambda: stop.is_set() or claimed.is_set())

        try:
            with accounts.as_account(account):
                root = Path(chosen_vault_dir()).resolve()
            if not root.is_dir():
                continue
            with _cache_lock:
                _vault_claims[root] = claimed
            _run_scan(scan, stop)
        except Exception:
            logger.warning("could not read a vault ahead of its first turn", exc_info=True)
        finally:
            with _cache_lock:
                if root is not None and _vault_claims.get(root) is claimed:
                    del _vault_claims[root]


def read_ahead(workspace: str | None, *, bot: bool = False) -> None:
    """A chat was opened, or its folder chosen: have that folder read before the first message (host feature
    `folder_read_ahead`), on the maintenance thread, one at a time; the newest takes the place of the one before it, which
    keeps what it read, and so does a chat without a folder: what is read for a chat that was left ends. A turn takes over
    as from warm_vaults. Only notes the wish: safe on the event loop."""
    global _ahead
    from core import accounts, host_features
    if not host_features.enabled("folder_read_ahead") or not accounts.has_machine_access():
        return
    wish = accounts.effective_account(), os.path.abspath(workspace) if workspace else "", bool(bot)
    with _cache_lock:
        if not workspace and _ahead is None and _ahead_now is None:
            return      # nothing to end
        if (store(), *wish[:2]) in _ahead_read or (_ahead_now is not None and _ahead_now[0] == wish):
            _ahead = None
            return
        _ahead = (time.monotonic(), *wish)
        if _ahead_now is not None:
            _ahead_now[1].set()


def _read_folder_ahead(stop: threading.Event) -> bool:
    """Read the folder asked for, once its chat has been open for AHEAD_DELAY."""
    global _ahead, _ahead_now
    from core import accounts
    with _cache_lock:
        if _ahead is None or time.monotonic() - _ahead[0] < AHEAD_DELAY:
            return False
        if not _ahead[2]:       # the chat opened last has no folder
            _ahead = None
            return False
        wish, claimed = _ahead[1:], threading.Event()
        _ahead, _ahead_now = None, (_ahead[1:], claimed)
    account, folder, bot = wish
    root = key = None
    try:
        with accounts.as_account(account):
            key = store(), account, folder
            if folder not in map(str, _roots(folder, bot)):   # as a turn would: a folder the app keeps for itself is none
                return True
            with confined_files.anchor(Path(folder)) as opened:
                confined_files.private_guard(accounts.effective_account())(opened.path)
                root = opened.path
        if root == Path(BASE_DIR).resolve():
            return True     # warm_source has it
        with _cache_lock:
            _vault_claims.setdefault(root, claimed)

        def scan():
            with accounts.as_account(account):
                _reading_ahead.set(True)     # this worker thread's own context
                return _snapshot(root, interrupted=lambda: stop.is_set() or claimed.is_set())
        read = _run_scan(scan, stop)
        with _cache_lock:
            if read is not None or (claimed.is_set() and _ahead is None):    # whole, or a turn is reading the rest
                _ahead_read.add(key)
    except Exception:
        logger.warning("could not read a chat's folder ahead of its first message", exc_info=True)
    finally:
        with _cache_lock:
            _ahead_now = None
            if root is not None and _vault_claims.get(root) is claimed:
                del _vault_claims[root]
    return True


def _refresh_due(stop: threading.Event) -> bool:
    """Run one overdue verification on the maintenance thread, oldest first."""
    now = time.time_ns()
    cutoff = now - FULL_REHASH_SECONDS * 1_000_000_000
    monotonic = time.monotonic()
    with _cache_lock:
        due = [(repo, watch) for repo, watch in _watches.items()
               if watch.index is not None and watch.used and watch.retry_at <= monotonic
               and not cutoff < watch.index.verified_ns <= now]
        if not due:
            return False
        repo, watch = min(due, key=lambda pair: pair[1].index.verified_ns)
        root, account = watch.root, watch.account
        watch.retry_at = monotonic + 1

    def verify():
        from core import accounts
        from core.vault import chosen_vault_dir
        if account not in accounts.all_accounts():
            return "gone"  # a deleted account's watches end with its sessions
        with accounts.as_account(account):
            if _repo(root, watch.identity, create=False) != repo:
                return "moved"  # this account's store is no longer where the watch was made
            if accounts.has_machine_access() or root == Path(chosen_vault_dir()).resolve():
                _snapshot(root, identity=watch.identity, interrupted=stop.is_set, rehash=True)
                return "done"
        return "refused"

    try:
        result = _run_scan(verify, stop)
    except (OSError, ValueError):
        logger.debug("Could not refresh checkpoint stat cache for %s", root, exc_info=True)
        result = "failed"
    if result == "done" or stop.is_set():
        return True
    with _cache_lock:
        if result in ("gone", "moved"):
            if _watches.get(repo) is watch:
                del _watches[repo]
        elif watch.root == root:
            watch.retry_at = time.monotonic() + FULL_REHASH_SECONDS
    return True


def _flush_dirty() -> None:
    with _cache_lock:
        pending = [(repo, watch) for repo, watch in _watches.items()
                   if watch.index is not None and watch.generation != watch.saved_generation]
    for repo, watch in pending:
        _save_index(repo, watch)


def maintain(stop: threading.Event, warmup: bool, vaults: bool = False) -> None:
    """Refresh observed roots and write the indexes, even when chat is idle, until the backend stops. `vaults`: first
    read every account's vault ahead of its first turn (the app; a test asks for it)."""
    global _worker_active
    _mac_key(create=True)  # the one place the key file may be made
    _worker_active = True
    try:
        opened = time.monotonic()
        if warmup:  # a development copy's own source: at once, or it would land on the first messages
            warm_source(stop)
        if vaults and not stop.wait(max(0.0, VAULT_WARM_DELAY - (time.monotonic() - opened))):
            warm_vaults(stop)
        while not stop.is_set():
            try:
                _flush_dirty()
                if _read_folder_ahead(stop) or _refresh_due(stop):
                    continue
            except Exception:
                logger.exception("Could not run checkpoint maintenance")
            stop.wait(1)
    finally:
        _worker_active = False
        try:
            flush_indexes()  # a publication that overlapped a save is on disk before the process ends
        except Exception:
            logger.exception("Could not save the checkpoint stat caches")


def _watch_turn(event_id, identity):
    with _turn_lock:
        active = _active_roots.setdefault(identity, [0, 0])
        active[0] += 1
        active[1] += 1
        _active_turns[event_id] = identity, active[1], active[0] > 1


def _end_watch(event_id):
    with _turn_lock:
        turn = _active_turns.pop(event_id, None)
        if turn is None:
            return False
        identity, generation, overlapped = turn
        active = _active_roots[identity]
        active[0] -= 1
        if not active[0]:
            del _active_roots[identity]
        return overlapped or active[1] != generation


def _start(source: str, workspace: str | None, bot: bool = False) -> dict | None:
    from core import accounts
    roots = _roots(workspace, bot)
    if bot and not roots:
        return None  # nothing this bot turn can change is watched (no working folder outside the app's own)
    event = {"id": uuid.uuid4().hex, "created": time.time(), "source": source,
             "status": "running", "roots": []}
    primary = (Path(os.path.abspath(workspace)) if workspace and accounts.has_machine_access()
               else Path(resolve_vault_dir()).resolve())
    verified = {}
    privacy = confined_files.private_guard(accounts.effective_account())
    for root in roots:
        try:
            with confined_files.anchor(root) as opened:
                privacy(opened.path)
                verified[opened.identity] = opened.path
                if str(root) == str(primary):
                    event["workspace_identity"] = opened.identity
        except (OSError, ValueError):
            continue
    watched = [(path, identity) for identity, path in verified.items()]
    if identity := event.get("workspace_identity"):
        _watch_turn(event["id"], identity)
    epoch = _epoch_now()  # before any snapshot: a cache correction after this point may have changed a before-image
    try:
        for (root, identity), snapshot in zip(watched, _snapshot_all(watched)):
            if snapshot is None:
                continue
            tree, manifest, skipped = snapshot
            repo = _repo(root, identity)
            event["roots"].append({"path": str(root), "identity": identity,
                                   "before": _commit(repo, tree, event["id"], "before"),
                                   "before_files": manifest, "before_skipped": skipped, "index_epoch": epoch})
        if (given_up := _given_up.get()) is not None and given_up.is_set():
            raise _Stopped()    # nothing ran, so there is nothing to undo
        _save(event)
    except BaseException:
        _end_watch(event["id"])
        raise
    return event


def _finish(event: dict) -> None:
    changed = False
    try:
        snapshots = _snapshot_all([(Path(info["path"]), info["identity"]) for info in event["roots"]])
    finally:
        overlapping = _end_watch(event["id"])
    for root_info, snapshot in zip(event["roots"], snapshots):
        root = Path(root_info["path"])
        before = root_info.pop("before_files")
        epoch = root_info.pop("index_epoch", None)
        if snapshot is None:
            root_info.update(changes=[], created_unprotected=[], after_skipped=[])
            continue
        tree, manifest, skipped = snapshot
        repo = _repo(root, root_info["identity"])
        root_info["after"] = _commit(repo, tree, event["id"], "after")
        if epoch is not None:
            # A full re-read proved some cached before-images wrong while this turn ran: those files' before-image
            # is not established, so they are never offered for restore (they show as skipped).
            doubtful = _corrected_since(repo, epoch)
            if doubtful:
                root_info["before_skipped"] = sorted(set(root_info["before_skipped"]) | doubtful)
        root_info["created_unprotected"] = [name for name in skipped
                                             if name not in before and name not in root_info["before_skipped"]]
        unavailable = set(root_info["before_skipped"]) | set(skipped)
        root_info["changes"] = [{"path": name, "before": before.get(name), "after": manifest.get(name)}
                                for name in sorted(before.keys() | manifest.keys())
                                if name not in unavailable and before.get(name) != manifest.get(name)]
        root_info["after_skipped"] = skipped
        changed |= bool(root_info["changes"] or root_info["created_unprotected"])
    event["status"] = "changed" if changed else "unchanged"
    event["finished"] = time.time()
    if event["source"].startswith("chat:"):
        from services import chat_workspace
        try:
            chat_workspace.attribute(event, overlapping=overlapping)
        except Exception:
            logger.exception("could not attribute workspace changes for checkpoint %s", event["id"])
    _save(event)
    if changed and event["source"].startswith("chat:"):
        try:
            from core import chat_files
            chat_files.record_checkpoint(event)
        except Exception:
            logger.exception("could not index files from checkpoint %s", event["id"])


async def _end(event: dict) -> None:
    try:
        finish = asyncio.create_task(asyncio.to_thread(_finish, event))
        try:
            await asyncio.shield(finish)
        except asyncio.CancelledError:
            await finish
            raise
    except Exception:
        logger.exception("could not finish file checkpoint %s", event["id"])


def _tell_waiting(source: str, waiting: bool) -> bool:
    tell = WAITING.get()
    if tell is None:
        return False
    try:
        tell(source, waiting)
    except Exception:
        logger.exception("could not say that a turn waits for its folder")
    return True


async def _begin(source: str, workspace: str | None, bot: bool) -> dict | None:
    """The before-image, however long it takes: nothing of the turn runs before it exists. A Stop meanwhile ends the
    reading (what was read is kept for the next turn); a read that hangs in the filesystem is left behind after SCAN_GRACE
    and clears up after itself."""
    given_up, lock = threading.Event(), threading.Lock()
    ready = left = False

    def run():
        nonlocal ready
        event = _start(source, workspace, bot)
        with lock:
            ready = True
            if not left:
                return event
        if event is not None:
            _finish(event)
        return None

    token = _given_up.set(given_up)
    try:
        start = asyncio.create_task(asyncio.to_thread(run))     # takes this context with it
    finally:
        _given_up.reset(token)
    told = False
    try:
        if not (await asyncio.wait({start}, timeout=SAY_AFTER))[0]:
            told = _tell_waiting(source, True)
        return await asyncio.shield(start)
    except asyncio.CancelledError:
        given_up.set()
        await asyncio.wait({start}, timeout=SCAN_GRACE)
        with lock:
            left = not ready
        if not left and (event := await start) is not None:
            await _end(event)
        start.add_done_callback(lambda task: task.cancelled() or task.exception())   # looked at, so not reported as lost
        raise
    finally:
        if told:
            _tell_waiting(source, False)


@asynccontextmanager
async def around_turn(source: str, workspace: str | None = None, *, bot: bool = False):
    """Snapshot the turn's roots without making a checkpoint failure break a chat. `bot`: a bot's turn (chat,
    routine, card or goal), which watches only its working folder (_bot_roots)."""
    event = None
    try:
        try:
            event = await _begin(source, workspace, bot)
        except Exception:
            logger.exception("could not start file checkpoint for %s", source)
        yield event
    finally:
        if event is not None:
            await _end(event)


def record_file_write(source: str, root: str, name: str, before: bytes | None, after: bytes, write) -> dict:
    """One person's own edit to one file (a Library save, 2026-10-22), kept
    as a checkpoint like a model turn so it shows in Settings > File
    checkpoints and the note's History, and restores the same way. The
    before image is stored and the event saved BEFORE `write` runs, so a
    crash mid-write still leaves the previous text recoverable."""
    with confined_files.anchor(Path(root).resolve()) as opened:
        root_path, identity = opened.path, opened.identity
    repo = _repo(root_path, identity)
    name = name.replace("\\", "/")
    before_oid = _object(repo, "blob", before) if before is not None else None
    event = {"id": uuid.uuid4().hex, "created": time.time(), "source": source, "status": "running",
             "roots": [{"path": str(root_path), "identity": identity, "before_skipped": []}]}
    root_info = event["roots"][0]
    root_info["before"] = _commit(repo, _tree(repo, {name: before_oid} if before_oid else {}), event["id"], "before")
    _save(event)
    try:
        write()
    except Exception:
        root_info.update(changes=[], after_skipped=[], created_unprotected=[])
        event.update(status="unchanged", finished=time.time(), error="The write failed; nothing changed.")
        _save(event)
        raise
    after_oid = _object(repo, "blob", after)
    root_info["after"] = _commit(repo, _tree(repo, {name: after_oid}), event["id"], "after")
    root_info.update(changes=[{"path": name, "before": before_oid, "after": after_oid}] if before_oid != after_oid else [],
                     after_skipped=[], created_unprotected=[])
    event["status"] = "changed" if root_info["changes"] else "unchanged"
    event["finished"] = time.time()
    _save(event)
    return event


# Parsed event summaries per events folder: {folder: {name: ((mtime_ns, size), summary or None)}}. Opening a
# vault note asks for the last 500 events; reading all 1,492 records (170 MB) on every call froze the backend
# for over a minute (2026-12-08). A record is read again only when its size or modified time changes.
_EVENT_CACHE: dict[str, dict[str, tuple]] = {}
_EVENT_CACHE_LOCK = threading.Lock()
# Most checkpoints of a folder skip the same files, and those lists were most of the cache's memory (144 MB
# for 1,494 records). Each distinct list is kept once and shared; callers read it and never change it.
_SKIPPED_LISTS: dict[tuple, list] = {}


def _shared_skipped(paths: list) -> list:
    key = tuple(paths)
    with _EVENT_CACHE_LOCK:
        return _SKIPPED_LISTS.setdefault(key, paths)


def _event_summary(event: dict) -> dict:
    return {"id": event["id"], "created": event["created"], "finished": event.get("finished"),
            "source": event["source"],
            "status": event["status"], "roots": [{"path": r["path"], "identity": r.get("identity"),
            "changes": r.get("changes", []),
            "skipped": _shared_skipped(sorted(set(r.get("before_skipped", [])) | set(r.get("after_skipped", []))))}
            for r in event["roots"]]}


def list_events(limit: int = 100, source: str | None = None) -> list[dict]:
    try:
        folder = _secure(store() / "events")
        with confined_files.anchor(folder) as opened:
            with os.scandir(folder) as entries:
                stamps = {}
                for entry in entries:
                    if entry.name.endswith(".json"):
                        info = entry.stat(follow_symlinks=False)
                        stamps[entry.name] = (info.st_mtime_ns, info.st_size)
            key = os.path.normcase(str(folder))
            with _EVENT_CACHE_LOCK:
                cached = dict(_EVENT_CACHE.get(key, {}))
            fresh, reread = {}, False
            for name, stamp in stamps.items():
                hit = cached.get(name)
                if hit and hit[0] == stamp:
                    fresh[name] = hit
                    continue
                reread = True
                try:
                    fresh[name] = (stamp, _event_summary(_read_event_file(opened, name)))
                except (OSError, ValueError, KeyError):
                    logger.warning("invalid checkpoint record %s", name)
                    fresh[name] = (stamp, None)  # warned once; read again only if the file changes
            with _EVENT_CACHE_LOCK:
                _EVENT_CACHE[key] = fresh
                if reread or len(fresh) != len(cached):
                    used = {id(root["skipped"]) for records in _EVENT_CACHE.values() for _, summary in records.values()
                            if summary for root in summary["roots"]}
                    for paths in [k for k, v in _SKIPPED_LISTS.items() if id(v) not in used]:
                        del _SKIPPED_LISTS[paths]
    except FileNotFoundError:
        return []
    except (OSError, ValueError):
        logger.warning("checkpoint events folder is a link or unreadable; not listing it")
        return []
    # Callers get their own copies: "overlap" is set below and must never reach the cache.
    events = [dict(summary) for _, summary in fresh.values() if summary is not None]
    recent = sorted((e for e in events if source is None or e['source'] == source),
                    key=lambda e: e['created'], reverse=True)[:limit]
    by_path: dict[str, list[dict]] = {}
    for event in events:
        for path in {r["path"] for r in event["roots"]}:
            by_path.setdefault(path, []).append(event)
    for event in recent:
        event["overlap"] = any(other["id"] != event["id"]
                               and event["created"] < (other["finished"] or float("inf"))
                               and other["created"] < (event["finished"] or float("inf"))
                               for path in {r["path"] for r in event["roots"]}
                               for other in by_path.get(path, ()))
    return recent


def _read_event_file(opened, name: str) -> dict:
    with opened.file(name) as (_, stream, _):  # no link is followed, only a regular file is read
        raw = confined_files.read_capped(stream, EVENT_MAX_BYTES)
    if len(raw) > EVENT_MAX_BYTES:
        raise ValueError("Checkpoint record is too large.")
    return json.loads(raw.decode("utf-8"))


def _load_event(event_id: str) -> dict:
    try:
        path = _event_path(event_id)
        with confined_files.anchor(path.parent) as opened:
            return _read_event_file(opened, path.name)
    except (OSError, ValueError) as exc:
        raise KeyError(event_id) from exc


def load_event(event_id: str) -> dict:
    """One saved event as written: a running turn's still carries `before_files` (path to blob id)."""
    return _load_event(event_id)


def read_blob(root: str | Path | confined_files.Root, oid: str, *, cap=MAX_FILE) -> bytes:
    """The stored bytes of one checkpointed file (a before or after id from an event's changes)."""
    if isinstance(root, confined_files.Root):
        repo = _repo(root.path, root.identity, create=False)
    else:
        repo = _repo(Path(root), create=False)
    kind, body = _read_object(repo, oid, cap)
    if kind != "blob":
        raise ValueError("Expected a checkpoint blob.")
    return body


def _event_repo(info, root):
    legacy = not info.get("identity")
    return _repo(Path(root).resolve() if legacy else Path(root), info.get("identity"), create=False, legacy=legacy)


def _oid_in(opened, name: str, policy=None) -> str | None:
    """The blob id of the file's current bytes, read through the held root and its privacy policy."""
    try:
        with opened.file(name, policy=policy) as (_, stream, _):
            body = confined_files.read_capped(stream, MAX_FILE)
    except FileNotFoundError:
        return None
    except (ValueError, OSError) as error:
        raise Conflict(f"Unsafe path: {name}") from error
    if len(body) > MAX_FILE:
        raise Conflict(f"File is too large: {name}")
    return blob_oid(body)


def _current_blob_oid(root: Path, name: str, identity: str | None = None) -> str | None:
    """The current blob id of `name` under the recorded root path. The path is never resolved: a link or junction
    on the way, a root that is not the recorded one, or a private account folder is a Conflict."""
    from core import accounts
    try:
        guard = confined_files.private_guard(accounts.effective_account())
    except accounts.NoAccount as error:
        raise Conflict("Sign in to check this file.") from error
    try:
        with confined_files.anchor(Path(root)) as opened:
            guard(opened.path)
            if identity and opened.identity != identity:
                raise Conflict("Checkpoint root has changed.")
            return _oid_in(opened, name, guard)
    except FileNotFoundError:
        return None
    except (ValueError, OSError) as error:
        raise Conflict(f"Unsafe path: {name}") from error


def get_event(event_id: str) -> dict:
    event = _load_event(event_id)
    for root_info in event["roots"]:
        root = Path(root_info["path"])
        repo = _event_repo(root_info, root)
        for change in root_info.get("changes", []):
            try:
                current = _current_blob_oid(root, change["path"], root_info.get("identity"))
                change["restore_state"] = ("restored" if change.get("restored_at") else
                                           "available" if current == change["after"] else
                                           "at_before" if current == change["before"] else "changed_since")
            except (OSError, Conflict):
                change["restore_state"] = "changed_since"
            old = _read_object(repo, change["before"])[1] if change["before"] else b""
            new = _read_object(repo, change["after"])[1] if change["after"] else b""
            try:
                if max(len(old), len(new)) > 1024 * 1024:
                    change["diff"] = "File is too large to show a text diff."
                    continue
                a, b = old.decode("utf-8"), new.decode("utf-8")
                lines = list(difflib.unified_diff(a.splitlines(True), b.splitlines(True),
                             fromfile="before/" + change["path"], tofile="after/" + change["path"]))
                # Unit D totals describe this turn, even when its displayed
                # checkpoint diff hits the existing 2,000-line/100 KB cap.
                change["added"] = sum(line.startswith('+') for line in lines[2:])
                change["removed"] = sum(line.startswith('-') for line in lines[2:])
                change["diff"] = "".join(lines[:2000])[:100000]
            except UnicodeDecodeError:
                change["diff"] = "Binary file changed."
    return event


def _make_parents(opened, parts: list[str], guard) -> None:
    for index in range(len(parts)):
        try:
            with opened.open("/".join(parts[:index + 1]), True, policy=guard):
                continue
        except FileNotFoundError:
            pass
        with opened.open("/".join(parts[:index]), True, policy=guard) as (path, handle, _):
            _mkdir_in(handle, parts[index], path, guard)


def restore(event_id: str, selections: list[dict]) -> list[dict]:
    """Restore selected paths only when each still equals its after image. Every root is opened once, without
    resolving or following any link, checked against the account's privacy policy and the recorded identity, and
    the same open handles carry the conflict check and the writes. A root that was moved and whose old place is now
    a junction is refused with a Conflict (deliberate: restore never follows it, even to the same directory);
    the file can still be recovered from the moved folder by hand."""
    from core import accounts
    event = _load_event(event_id)
    if event["status"] != "changed":
        raise Conflict("This checkpoint has no completed changes.")
    picks = []
    seen = set()
    for selection in selections:
        root_name, name = selection.get("root"), selection.get("path")
        if (root_name, name) in seen:
            raise Conflict("A file was selected twice.")
        seen.add((root_name, name))
        root_info = next((r for r in event["roots"] if r["path"] == root_name), None)
        change = next((c for c in (root_info or {}).get("changes", []) if c["path"] == name), None)
        if not root_info or not change:
            raise Conflict("Selected file is not in this checkpoint.")
        if change.get("restored_at"):
            raise Conflict(f"Already restored: {name}")
        picks.append((root_info, name, selection, change))
    try:
        guard = confined_files.private_guard(accounts.effective_account())
    except accounts.NoAccount as error:
        raise Conflict("Sign in to restore files.") from error
    with ExitStack() as stack:
        anchored = {}
        for root_info, *_ in picks:
            key = root_info["path"]
            if key in anchored:
                continue
            try:
                opened = stack.enter_context(confined_files.anchor(Path(key)))
                guard(opened.path)
            except (ValueError, OSError) as error:
                raise Conflict("Checkpoint root has changed.") from error
            if root_info.get("identity") and opened.identity != root_info["identity"]:
                raise Conflict("Checkpoint root has changed.")
            anchored[key] = opened
        chosen = []
        for root_info, name, selection, change in picks:
            repo = _event_repo(root_info, Path(root_info["path"]))
            current = _oid_in(anchored[root_info["path"]], name, guard)
            if current != change["after"]:
                if current == change["before"]:
                    raise Conflict(f"Already at previous state: {name}")
                raise Conflict(f"Changed since checkpoint: {name}")
            old = _read_object(repo, change["before"])[1] if change["before"] else None
            chosen.append((anchored[root_info["path"]], name, old, selection, change))
        for opened, name, old, _, _ in chosen:
            parts = name.split("/")
            try:
                if old is not None:
                    _make_parents(opened, parts[:-1], guard)
                with opened.open("/".join(parts[:-1]), True, policy=guard) as (path, handle, _):
                    if old is None:
                        _unlink_in(handle, parts[-1], path, guard)
                    else:
                        _replace_file(handle, parts[-1], old, path, guard)
            except ValueError as error:
                raise Conflict(f"Unsafe path: {name}") from error
    for _, _, _, _, change in chosen:
        change["restored_at"] = time.time()
    try:
        _save(event)
    except OSError:
        logger.exception("files restored but checkpoint %s status could not be saved", event_id)
    return [selection for _, _, _, selection, _ in chosen]
