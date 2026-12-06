"""Revalidate Kip's read grant at the transport boundary."""
from contextlib import contextmanager
from contextvars import ContextVar

_guard = ContextVar("kip_read_guard", default=None)
_active = ContextVar("kip_watch_running", default=None)


class ReadHeld(Exception):
    """The person paused the watch or withdrew this source."""


@contextmanager
def watch_active(check):
    token = _active.set(check)
    try:
        yield
    finally:
        _active.reset(token)


@contextmanager
def source_guard(check):
    token = _guard.set(check)
    try:
        recheck()
        yield
        recheck()
    finally:
        _guard.reset(token)


def recheck():
    check = _guard.get()
    if check is None:
        return
    active = _active.get()
    if (active is not None and not active()) or not check():
        raise ReadHeld


def watching():
    return _guard.get() is not None
