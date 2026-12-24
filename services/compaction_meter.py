"""Discarded summary work, counted, and a guard against summarising the same span twice (2.4.0 Token §4, audit row 21;
host feature `compaction_meter_guard`, off).

A summary written ahead of time can be thrown away: the chat changed under it (cancelled while writing, or finished and
found stale) or a manual compaction replaced it. The side run it made was real work, so each discard is counted here with
its reason and, when its run is known, the tokens that run reported (a number from the provider, never a guess; None
when unreported). Counts are per chat, in memory, bounded, and read by the context inspector.

The guard: a span of the chat (its fold key: the messages between the last fold and the cut) is summarised at most once
per history revision. A second summary of the very same span, or of a summary alone with nothing new to fold in, would
only chain a summary of a summary; it is refused and counted as "duplicate_span".
"""
import threading
from collections import OrderedDict
from typing import Optional

KEEP_CHATS = 200
KEEP_KEYS = 8
_lock = threading.Lock()
_chats: "OrderedDict[str, dict]" = OrderedDict()


def enabled() -> bool:
    try:
        from core import host_features
        return host_features.enabled("compaction_meter_guard")
    except Exception:
        return False


def _entry(session_id: str) -> dict:
    entry = _chats.get(session_id)
    if entry is None:
        entry = _chats[session_id] = {"discarded": 0, "tokens": 0, "tokens_unknown": 0, "reasons": {},
                                      "run_ids": [], "spans": []}
        while len(_chats) > KEEP_CHATS:
            _chats.popitem(last=False)
    _chats.move_to_end(session_id)
    return entry


def _run_tokens(run_id: Optional[str]) -> Optional[int]:
    if not run_id:
        return None
    try:
        from core import session_manager_store
        run = session_manager_store.get_run(run_id)
        value = (run or {}).get("total_tokens")
        return value if isinstance(value, int) else None
    except Exception:
        return None


def discard(session_id: str, reason: str, run_id: Optional[str] = None) -> bool:
    """Count one discarded summary. A run counted once stays counted once. False when off or already counted."""
    if not enabled() or not session_id:
        return False
    tokens = _run_tokens(run_id)
    with _lock:
        entry = _entry(session_id)
        if run_id and run_id in entry["run_ids"]:
            return False
        if run_id:
            entry["run_ids"] = (entry["run_ids"] + [run_id])[-50:]
        entry["discarded"] += 1
        entry["reasons"][reason] = entry["reasons"].get(reason, 0) + 1
        if tokens is None:
            entry["tokens_unknown"] += 1
        else:
            entry["tokens"] += tokens
    return True


def span_taken(session_id: str, key: str) -> bool:
    """With the guard on, whether this fold key was already summarised; otherwise the key is remembered now."""
    if not enabled() or not session_id or not key:
        return False
    with _lock:
        entry = _entry(session_id)
        if key in entry["spans"]:
            entry["reasons"]["duplicate_span"] = entry["reasons"].get("duplicate_span", 0) + 1
            return True
        entry["spans"] = (entry["spans"] + [key])[-KEEP_KEYS:]
        return False


def release_span(session_id: str, key: str) -> None:
    """A summary of this span failed or was cancelled before it was kept: the span may be tried again."""
    with _lock:
        entry = _chats.get(session_id)
        if entry and key in entry["spans"]:
            entry["spans"].remove(key)


def stats(session_id: str) -> dict:
    with _lock:
        e = _chats.get(session_id)
        return {"discarded": 0, "tokens": 0, "tokens_unknown": 0, "reasons": {}} if e is None else \
            {k: (dict(v) if isinstance(v, dict) else v) for k, v in e.items() if k in ("discarded", "tokens", "tokens_unknown", "reasons")}


def forget(session_id: Optional[str] = None) -> None:
    with _lock:
        if session_id is None:
            _chats.clear()
        else:
            _chats.pop(session_id, None)
