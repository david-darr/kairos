"""When a speech engine was last used, and giving its memory back once nobody has (host feature `speech_idle_release`).

Kokoro, Whisper and the Kairos voices load on first use and used to stay until Kairos closed: several hundred megabytes
to two gigabytes each. Every engine here keeps a `Use`: work runs inside `with USE:` (or `@USE`), and `release` drops the engine only
when no work is running and nothing has used it for IDLE_SECONDS. Both are decided under one lock, so work that begins at
that moment waits the instant the drop takes and then loads the engine again, as the first use after a start does.
services/speech_idle.py asks from the scheduler tick, and never while a call, Open Mic or a narration is going on.
"""
import contextlib
import threading
import time

IDLE_SECONDS = 600                 # HD voice stops itself after five minutes (core/hd_voice.py); these load in the app


class Use(contextlib.ContextDecorator):
    def __init__(self):
        self._lock = threading.Lock()
        self._running = 0
        self._last = 0.0

    def touch(self) -> None:
        with self._lock:
            self._last = time.monotonic()

    def __enter__(self):
        with self._lock:
            self._running += 1
        return self

    def __exit__(self, *_):
        with self._lock:
            self._running -= 1
            self._last = time.monotonic()

    def _idle(self) -> bool:
        return self._running == 0 and time.monotonic() - self._last >= IDLE_SECONDS

    def idle(self) -> bool:
        with self._lock:
            return self._idle()

    def release(self, drop, guard) -> bool:
        """`drop()` the engine if it is still unused. `guard` is the lock the engine loads under: when it is taken the
        engine is loading or working, so nothing is dropped. Always taken before this lock, as the loading side does."""
        if not guard.acquire(blocking=False):
            return False
        try:
            with self._lock:
                if not self._idle():
                    return False
                drop()
                return True
        finally:
            guard.release()


# -- work that needs its engines ready between two uses ----------------------------------------------------------------

_hold_lock = threading.Lock()
_holds = 0
_open_mics: set[tuple[str, str]] = set()       # (account, chat) with Open Mic on, seen since Kairos started


@contextlib.contextmanager
def hold():
    """A narration from its first line to its last: no engine goes between two lines."""
    global _holds
    with _hold_lock:
        _holds += 1
    try:
        yield
    finally:
        with _hold_lock:
            _holds -= 1


def held() -> bool:
    return _holds > 0


def open_mic(session_id: str, active: bool) -> None:
    """Open Mic went on or off in a chat, or a turn was spoken in one. Kept here because the chat's own mark outlives a
    window that was closed with Open Mic on: that old mark alone would keep the engines for ever."""
    from core import accounts
    key = (accounts.effective_account(), session_id)
    with _hold_lock:
        (_open_mics.add if active else _open_mics.discard)(key)


def open_mics() -> list[tuple[str, str]]:
    with _hold_lock:
        return list(_open_mics)
