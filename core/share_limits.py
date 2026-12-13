"""Rate limits for the /s/ routes (Share build, 2026-12-13): per caller address and per token, in memory.

The public address carries a per-address cap on requests open at once (core/tunnel_guard.py); these count requests over
time. A token is never stored here, only the first 12 characters of its SHA-256 hash, so a memory dump leaks nothing.
`failures` counts the answers that found no live grant: an address that guesses tokens is shut out for a while.
"""
from __future__ import annotations

import threading
import time
from collections import deque
from typing import Optional


class Window:
    """At most `limit` hits per `seconds` for each key."""

    def __init__(self, limit: int, seconds: float, max_keys: int = 20000) -> None:
        self.limit, self.seconds, self.max_keys = limit, seconds, max_keys
        self._hits: dict[str, deque] = {}
        self._lock = threading.Lock()

    def allow(self, key: str, now: Optional[float] = None, count: bool = True) -> bool:
        now = time.monotonic() if now is None else now
        with self._lock:
            hits = self._hits.get(key)
            if hits is None:
                if len(self._hits) >= self.max_keys:
                    self._sweep(now)
                hits = self._hits.setdefault(key, deque())
            while hits and now - hits[0] >= self.seconds:
                hits.popleft()
            if len(hits) >= self.limit:
                return False
            if count:
                hits.append(now)
            return True

    def _sweep(self, now: float) -> None:
        for key in [k for k, v in self._hits.items() if not v or now - v[-1] >= self.seconds]:
            self._hits.pop(key, None)
        if len(self._hits) >= self.max_keys:   # still full: forget the oldest half rather than grow without bound
            for key in list(self._hits)[: self.max_keys // 2]:
                self._hits.pop(key, None)

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()


# Every /s/ request, by caller address; every request for one token; the code steps (send and enter), by address and
# by token; and requests that found no live grant, by address.
PER_ADDRESS = Window(240, 60)
PER_TOKEN = Window(120, 60)
CODE_PER_ADDRESS = Window(12, 600)
CODE_PER_TOKEN = Window(10, 600)
FAILURES = Window(30, 600)
WRITES_PER_KEY = Window(30, 60)


def reset_all() -> None:
    for window in (PER_ADDRESS, PER_TOKEN, CODE_PER_ADDRESS, CODE_PER_TOKEN, FAILURES, WRITES_PER_KEY):
        window.reset()
