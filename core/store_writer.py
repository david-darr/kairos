"""Coalesced, off-loop saves for the busiest JSON stores (tasks.json and task_runs.json).

Why (100-bot scale test, 2026-11-10): one routine run rewrote tasks.json and task_runs.json about ten times,
each a full pretty-printed rewrite on the event loop (task_runs.json reaches 2.4 MB with a month of history),
and 100 routines due in one minute froze the app for up to 45 s.

How: a save made on the event loop marks the store dirty and returns. Within COALESCE_SECONDS the loop encodes
the latest state once (the C encoder, compact: tens of milliseconds for the biggest store, and consistent,
since it runs between two loop steps) and hands the bytes to one background thread, which writes them
atomically (a temp file, then os.replace). However many saves arrived in that window, the store is encoded and
written once. A save made off the loop (a worker thread, a test, a script) encodes and writes at once, as before.

A write that is refused (another program holds the file) goes back in the queue, unless something newer waits, and is
tried again until it lands. scripts/test_store_busy.py.

Every write carries a sequence number taken when its bytes were encoded; an older write never lands over a
newer one. flush() writes whatever is waiting, now, on the calling thread; a store being reloaded from disk
and the backup flush first, and the process flushes at shutdown and at exit.
"""
from __future__ import annotations

import asyncio
import atexit
import itertools
import json
import logging
import os
import threading
import time
from typing import Any, Callable, Optional

from core.atomic_io import _replace, temp_beside

logger = logging.getLogger(__name__)

COALESCE_SECONDS = 0.25
RETRY_SECONDS = 1.0     # before a refused write is tried again; twice as long each time, at most RETRY_MOST
RETRY_MOST = 15.0
EXIT_SECONDS = 10.0     # how long the flush at quit goes on trying
ENABLED = True  # tests may switch it off to keep every save synchronous

_lock = threading.Lock()
_wake = threading.Condition(_lock)
_seq = itertools.count(1)
_dirty: dict[str, tuple[Callable[[], Any], asyncio.AbstractEventLoop]] = {}  # waiting to be encoded on the loop
_pending: dict[str, tuple[int, bytes]] = {}  # encoded, waiting for the writer thread
_writing: set[str] = set()
_again: dict[str, tuple[float, float]] = {}  # a store whose write was refused: not before (monotonic), the pause it had
_written: dict[str, int] = {}
_path_locks: dict[str, threading.Lock] = {}
_thread: Optional[threading.Thread] = None


def encode(data: Any) -> bytes:
    """Compact JSON through the C encoder (indent= forces the pure-Python one: 31 ms against 9 ms for 3,200 runs)."""
    return json.dumps(data, separators=(",", ":")).encode("utf-8")


def save(path: str, producer: Callable[[], Any]) -> None:
    """Persist producer() to path: soon and off the loop when called on the event loop, else now."""
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        loop = None
    if loop is None or not ENABLED:
        _write(path, next(_seq), encode(producer()), create=True)
        return
    with _lock:
        held = _dirty.get(path)
        _dirty[path] = (producer, loop)
    # One timer per window. A timer left on a loop that has since closed (asyncio.run in a test) never fires,
    # so a save on another loop always arms its own.
    if held is None or held[1] is not loop or loop.is_closed():
        loop.call_later(COALESCE_SECONDS, _encode_dirty, path)


def soon(path: str) -> None:
    """What waits for this store goes to the background writer as soon as the loop is free, not after the usual pause:
    for what must outlive a process that is ended a moment later. Many calls in one loop step are one write."""
    with _lock:
        held = _dirty.get(path)
    if held is not None:
        held[1].call_soon_threadsafe(_encode_dirty, path)


def _encode_dirty(path: str) -> None:
    """On the loop: encode the latest state once and hand it to the writer thread."""
    with _lock:
        held = _dirty.pop(path, None)
    if held is None:
        return
    try:
        seq, body = next(_seq), encode(held[0]())
    except Exception:
        logger.exception("could not encode %s", path)
        return
    _hand_off(path, seq, body)


def _hand_off(path: str, seq: int, body: bytes) -> None:
    global _thread
    with _wake:
        old = _pending.get(path)
        if old is None or old[0] < seq:
            _pending[path] = (seq, body)
        if _thread is None or not _thread.is_alive():
            _thread = threading.Thread(target=_run, name="store-writer", daemon=True)
            _thread.start()
        _wake.notify_all()


def _put_back(path: str, seq: int, body: bytes, problem: Exception) -> bool:
    """A refused write waits for another try. Not when its folder is gone: there is nothing to save it for."""
    if not isinstance(problem, OSError) or isinstance(problem, (FileNotFoundError, NotADirectoryError)):
        return False
    with _wake:
        before = _again.get(path)
        pause = min(before[1] * 2, RETRY_MOST) if before else RETRY_SECONDS
        _again[path] = (time.monotonic() + pause, pause)
    if before is None:
        logger.warning("could not save %s yet (%s); trying again until it lands", path, problem)
    _hand_off(path, seq, body)
    return True


def _next() -> Optional[str]:
    """The store to write now, or None after telling how long to wait for one. Held under _wake."""
    now = time.monotonic()
    due = {path: _again.get(path, (0.0, 0.0))[0] for path in _pending}      # a flush may take a pause away meanwhile
    first = min(due, key=due.get, default=None)
    if first is not None and due[first] <= now:
        return first
    _wake.wait(None if first is None else due[first] - now)
    return None


def _run() -> None:
    while True:
        with _wake:
            path = _next()
            if path is None:
                continue
            seq, body = _pending.pop(path)
            _writing.add(path)
        try:
            _write(path, seq, body)
        except Exception as problem:
            if not _put_back(path, seq, body, problem):
                logger.exception("could not save %s", path)
        finally:
            with _wake:
                _writing.discard(path)
                _wake.notify_all()


def _path_lock(path: str) -> threading.Lock:
    with _lock:
        return _path_locks.setdefault(os.path.normcase(os.path.abspath(path)), threading.Lock())


def _write(path: str, seq: int, body: bytes, create: bool = False) -> None:
    """create: make the folder if it is missing (a save made now). A late background write never re-creates a
    folder that was removed in the meantime (a finished test's, a deleted account's)."""
    key = os.path.normcase(os.path.abspath(path))
    with _path_lock(path):
        if _written.get(key, 0) > seq:
            _again.pop(path, None)
            return  # a newer state already landed
        directory = os.path.dirname(path) or "."
        if create:
            os.makedirs(directory, exist_ok=True)
        fd, tmp = temp_beside(path)
        try:
            with os.fdopen(fd, "wb") as handle:
                handle.write(body)
            _replace(tmp, path)
        except Exception:
            if os.path.exists(tmp):
                os.remove(tmp)
            raise
        _written[key] = seq
        _again.pop(path, None)


def flush(path: Optional[str] = None, timeout: float = 30.0) -> None:
    """Write what is waiting (one store, or all), on this thread, and wait for any write in progress. Call it on
    the loop's thread or with the loop stopped: the state is read from the store's own objects. A store that is
    refused keeps waiting, the others are written, and the refusal is raised at the end."""
    key = os.path.normcase(os.path.abspath(path)) if path else None

    def wanted(name: str) -> bool:
        return key is None or os.path.normcase(os.path.abspath(name)) == key

    with _wake:
        # First the write in progress: when it is refused it waits here again, and is this flush's to write.
        _wake.wait_for(lambda: not any(wanted(name) for name in _writing), timeout)
        dirty = [(name, held) for name, held in _dirty.items() if wanted(name)]
        for name, _ in dirty:
            _dirty.pop(name, None)
        pending = [(name, item) for name, item in _pending.items() if wanted(name)]
        for name, _ in pending:
            _pending.pop(name, None)
    refused = None
    waited = [(name, item, False) for name, item in pending]
    waited += [(name, (next(_seq), encode(producer())), True) for name, (producer, _) in dirty]
    for name, (seq, body), create in waited:
        try:
            _write(name, seq, body, create=create)
        except Exception as problem:
            _put_back(name, seq, body, problem)
            refused = refused or problem
    if refused is not None:
        raise refused


async def landed(*paths: str, timeout: float = 30.0) -> None:
    """Wait, without holding the loop, until what was saved to these stores is on disk: whatever waits is encoded
    now and written by the background writer. A run awaits this before its model work starts, so its claim and
    its run record are durable first, as when every save was written at once."""
    for path in paths:
        with _lock:
            held = _dirty.pop(path, None)
        if held is not None:
            _hand_off(path, next(_seq), encode(held[0]()))
    keys = {os.path.normcase(os.path.abspath(path)) for path in paths}

    def busy() -> bool:
        return any(os.path.normcase(os.path.abspath(name)) in keys for name in (*_pending, *_writing))

    def wait() -> None:
        with _wake:
            _wake.wait_for(lambda: not busy(), timeout)
    with _lock:
        if not busy():
            return
    await asyncio.to_thread(wait)


def waiting() -> bool:
    with _lock:
        return bool(_dirty or _pending or _writing)


def _at_exit() -> None:
    until = time.monotonic() + EXIT_SECONDS
    while True:
        try:
            flush()
            return
        except Exception:
            if time.monotonic() >= until:
                logger.exception("could not flush stores at exit")
                return
        time.sleep(0.05)


atexit.register(_at_exit)
