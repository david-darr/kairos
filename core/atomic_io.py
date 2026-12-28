"""Atomic JSON read/write helpers, shared by auth and any other JSON-backed store.

Odysseus-style: write to a temp file then os.replace() so a crash mid-write
never leaves a corrupt/partial store on disk.

Two readers. read_store() keeps three answers apart: a missing store (the default), a broken one (a copy is kept,
then the default) and one another program holds (StoreBusy, never the default). read_json(), with its many callers,
gives the default for that one too; write_json_atomic() then refuses to write over the store until it has been read
again, so what was not read is never lost (scripts/test_store_busy.py).
"""
import json
import logging
import os
import secrets
import shutil
import time
from typing import Any, Optional

logger = logging.getLogger(__name__)

READ_WAIT = 0.5     # seconds a read goes on trying while another program holds the file
_unread: set[str] = set()       # stores read_json() could not open the last time it tried
wait_at_start = None            # only while Kairos starts (core/start_stores.py): waits for a held store, True to read again


class StoreBusy(OSError):
    """A store is there, but another program holds it. Its text is for the person."""

    def __init__(self, path: str, problem=None, unread: bool = False):
        self.path, self.problem = str(path), problem
        name = os.path.basename(self.path)
        super().__init__(f"{name} could not be read earlier, so it was not written over. Restart Kairos and try again." if unread else
                         f"{name} is in use by another program. Nothing was changed. Try again in a moment.")


def busy_store(error) -> Optional[StoreBusy]:
    """The held store behind an error, also when another error was raised from it."""
    for _ in range(8):
        if error is None or isinstance(error, StoreBusy):
            return error
        error = getattr(error, "cause", None) or getattr(error, "__cause__", None)
    return None


def _key(path) -> str:
    return os.path.normcase(os.path.abspath(path))


def read_store(path: str, default: Any, wait: Optional[float] = None) -> Any:
    """Read a JSON store: `default` when it is missing or broken (a copy of a broken one is kept), StoreBusy when it is
    there and cannot be read, after trying for `wait` seconds (Windows; READ_WAIT)."""
    while True:
        try:
            value = _parsed(path, default, wait)
        except FileNotFoundError:
            value = default
        except OSError as problem:
            if wait_at_start and wait_at_start(path):
                continue
            raise StoreBusy(path, problem) from None
        break
    _unread.discard(_key(path))
    return value


def read_json(path: str, default: Any) -> Any:
    """Read a JSON store, falling back to `default` if it's missing.

    A file that EXISTS but won't parse is treated very differently from one
    that's simply absent, because conflating the two is silently
    destructive: a store that fails to parse returns `default`, the caller
    treats that as real state, and the next routine write persists the
    default — permanently replacing the user's data with empty values, with
    no error anywhere.

    That is not hypothetical. On 2026-09-03 a settings.json written by an
    external tool couldn't be parsed here; the app fell back to DEFAULTS and
    the next update_settings() wrote them to disk, wiping the configured
    vault path — which in turn made vault_sync delete every note it had
    imported, since their source appeared to be gone.

    So an unparseable file is now loud: the bad copy is preserved alongside
    the original with a timestamp, and the failure is logged as an error.
    The caller still gets `default` (the app must boot), but the evidence
    survives and the problem is visible instead of silent.

    A file another program holds gives `default` too, after half a second; write_json_atomic then leaves that
    store alone until a read has worked. A store that is read once and kept in memory uses read_store.
    """
    if not os.path.exists(path):
        return default
    try:
        return read_store(path, default)
    except StoreBusy as busy:
        _unread.add(_key(path))
        logger.error("read_json: couldn't read %s (%s) — falling back to defaults.", path, busy.problem)
        return default


def _parsed(path: str, default: Any, wait: Optional[float]) -> Any:
    try:
        # utf-8-sig, not utf-8: it reads plain UTF-8 unchanged but also
        # tolerates a BOM, which Windows tools (PowerShell's Set-Content,
        # Notepad) prepend by default. A BOM alone used to make an
        # otherwise perfectly valid file unreadable.
        return json.loads(read_text(path, wait))
    except (json.JSONDecodeError, UnicodeDecodeError) as e:
        backup = f"{path}.corrupt-{time.strftime('%Y%m%d-%H%M%S')}"
        try:
            shutil.copy2(path, backup)
        except OSError:
            backup = "(couldn't be backed up)"
        logger.error(
            "read_json: %s exists but could not be parsed (%s). A copy was kept at %s. "
            "Falling back to defaults — if this is a settings or credentials store, the "
            "next write will persist those defaults over the unreadable file.",
            path, e, backup,
        )
        return default


def read_text(path: str, wait: Optional[float] = None) -> str:
    """The file's text. On Windows a file that is just being replaced (_replace), or that a virus scanner holds, cannot be
    opened for a moment: try again for at most `wait` seconds. Without it the store read as empty, and the
    caller's next write would have saved that. scripts/test_atomic_io.py."""
    until = time.monotonic() + (READ_WAIT if wait is None else wait)
    while True:
        try:
            with open(path, "r", encoding="utf-8-sig") as f:
                return f.read()
        except PermissionError:
            if os.name != "nt" or time.monotonic() >= until:
                raise
            time.sleep(0.01)


def temp_beside(path, prefix: str = ".tmp_", suffix: str = ".json", attempts: int = 5) -> tuple[int, str]:
    """A new, empty file of our own in the folder of `path`, for the text that will replace it: (open handle, its name).
    Use it in place of tempfile.mkstemp and NamedTemporaryFile(dir=...): on Windows those answer a folder that refuses
    new files with one more name after another, practically without end, and the caller never comes back. Here a
    refusal is tried again for a moment and then raised."""
    folder = os.path.dirname(os.path.abspath(path))
    flags = os.O_RDWR | os.O_CREAT | os.O_EXCL
    for extra in ("O_BINARY", "O_NOINHERIT", "O_NOFOLLOW"):
        flags |= getattr(os, extra, 0)
    for attempt in range(attempts):
        name = os.path.join(folder, f"{prefix}{secrets.token_hex(8)}{suffix}")
        try:
            return os.open(name, flags, 0o600), name
        except FileExistsError:
            if attempt == attempts - 1:
                raise
        except PermissionError:
            if os.name != "nt" or attempt == attempts - 1:
                raise
            time.sleep(0.05)
    raise ValueError("attempts must be at least 1")


def _replace(tmp_path: str, path: str, attempts: int = 10) -> None:
    """os.replace, retried briefly: on Windows it fails with access denied while another
    process (the background worker, a reader) has the target open for a moment. Found
    2026-10-29 by scripts/test_background_any_model.py. At most about half a second."""
    for attempt in range(attempts):
        try:
            os.replace(tmp_path, path)
            return
        except PermissionError:
            if attempt == attempts - 1:
                raise
            time.sleep(0.05)


def put_in_place(tmp_path, path) -> None:
    """_replace, and a save that is refused for good leaves no temp file lying about."""
    try:
        _replace(tmp_path, path)
    except BaseException:
        try:
            os.remove(tmp_path)
        except OSError:
            pass
        raise


def why_not_saved(problem: OSError) -> str:
    """For the person, when a save that is all or nothing was refused."""
    return str(problem) if isinstance(problem, StoreBusy) else \
        "One of Kairos's files could not be written. Nothing was changed. Try again in a moment."


def write_json_atomic(path: str, data: Any) -> None:
    if _unread and _key(path) in _unread:
        if os.path.exists(path):
            raise StoreBusy(path, unread=True)
        _unread.discard(_key(path))
    directory = os.path.dirname(path) or "."
    os.makedirs(directory, exist_ok=True)
    fd, tmp_path = temp_beside(path)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2)
        _replace(tmp_path, path)
    except Exception:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
        raise


def write_text_atomic(path: str, text: str) -> None:
    """The text as UTF-8 with this system's line endings, as open(path, "w") writes it, but whole or not at all: a full
    disk or a crash in the middle leaves the file that was there. A link stays a link, and its target is written.
    scripts/test_safe_writes.py."""
    path = os.path.realpath(path)
    fd, tmp_path = temp_beside(path, suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
        if os.name != "nt":   # a new file here is for its owner alone
            os.chmod(tmp_path, os.stat(path).st_mode & 0o777 if os.path.exists(path) else 0o644)
        _replace(tmp_path, path)
    except BaseException:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
        raise


def newest(rows: list, count: int, keep) -> list:
    """`rows` (oldest first) without the oldest beyond `count`, for a store that is trimmed as it is written. A row that
    still waits for something (`keep(row)`) is never let go, and does not count."""
    over = sum(1 for row in rows if not keep(row)) - count
    out = []
    for row in rows:
        if over > 0 and not keep(row):
            over -= 1
        else:
            out.append(row)
    return out
