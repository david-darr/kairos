"""Leases on cached render parts (2.4.0 Studio, plan section 4: "Keep cache leases while jobs are reading. Prune only
unleased parts"; host feature `studio_cache_keys`, off).

A job that reads shot parts or a mixed soundtrack (a workprint joining its parts, a single shot being laid over its
sound) takes a lease on their keys for as long as it reads. Pruning removes only parts nobody holds: a second job's
clean-up can never delete the file the first is still joining. A lease is held in memory by the process that took it and
has an expiry, so a job that died never keeps a part alive for long (and after a restart there are no leases, because
there are no running jobs).
"""
from __future__ import annotations

import contextlib
import threading
import time
import uuid

TTL = 2 * 60 * 60
_lock = threading.Lock()
_held: dict = {}     # token -> {"video": id, "keys": set, "holder": str, "until": float}


def acquire(video_id: str, keys, holder: str = "", ttl: float = TTL, now: float | None = None) -> str:
    token = uuid.uuid4().hex[:12]
    now = time.time() if now is None else now
    with _lock:
        _held[token] = {"video": str(video_id), "keys": set(keys), "holder": str(holder)[:80], "until": now + ttl}
    return token


def extend(token: str, keys) -> bool:
    """Add keys to a lease already held (a job learns which parts it reads as it goes)."""
    with _lock:
        lease = _held.get(token)
        if not lease:
            return False
        lease["keys"] |= set(keys)
        return True


def renew(token: str, ttl: float = TTL, now: float | None = None) -> bool:
    now = time.time() if now is None else now
    with _lock:
        lease = _held.get(token)
        if not lease or lease["until"] <= now:
            return False
        lease["until"] = now + ttl
        return True


def release(token: str) -> None:
    with _lock:
        _held.pop(token, None)


@contextlib.contextmanager
def lease(video_id: str, keys, holder: str = "", ttl: float = TTL):
    token = acquire(video_id, keys, holder, ttl)
    try:
        yield token
    finally:
        release(token)


def leased(video_id: str, now: float | None = None) -> set:
    """The keys some running job holds right now for this video."""
    now = time.time() if now is None else now
    with _lock:
        for token in [t for t, l in _held.items() if l["until"] <= now]:
            _held.pop(token)
        return {k for l in _held.values() if l["video"] == str(video_id) for k in l["keys"]}


def holders(video_id: str, now: float | None = None) -> list[dict]:
    now = time.time() if now is None else now
    with _lock:
        return [{"holder": l["holder"], "keys": sorted(l["keys"]), "until": l["until"]} for l in _held.values()
                if l["video"] == str(video_id) and l["until"] > now]


def prune(folder, video_id: str, keep, key_of=lambda name: name.split(".")[0].split("-")[0]) -> list[str]:
    """Remove the files of `folder` whose key is neither wanted (`keep`) nor leased. Returns the names removed. The key of a
    file is `key_of(name)`: a part's files are <key>.mp4, <key>.json and <key>-<frame>.jpg."""
    from pathlib import Path
    folder = Path(folder)
    if not folder.is_dir():
        return []
    held = leased(video_id)
    gone = []
    for path in folder.iterdir():
        if path.is_file() and key_of(path.name) not in keep and key_of(path.name) not in held:
            path.unlink(missing_ok=True)
            gone.append(path.name)
    return sorted(gone)


def reset() -> None:
    with _lock:
        _held.clear()
