"""Restart to update from a signed-in browser or phone (host feature remote_update).

The desktop shell (electron/remote-update.js) says which version electron-updater has downloaded and verified, and asks
whether the owner wants the restart. This holds those two facts in memory only: the restart ends this process, and the
next one starts clean. Nothing here downloads or installs anything, and the version is never taken from the person.
"""
import os
import time

from core import host_features

FLAG = "remote_update"
HEARD_FOR = 30        # the shell asks every few seconds; after this long without it, nothing is offered
REQUEST_FOR = 120     # a restart nobody could start within this long is forgotten

_ready = {"version": None, "heard": 0.0}
_request = {"version": None, "at": 0.0}


def enabled() -> bool:
    return host_features.enabled(FLAG)


def current_version() -> str:
    return os.environ.get("KAIROS_VERSION") or "unknown"


def busy() -> list[str]:
    """What a restart would cut off, in words. Counts only: no names, ids or content."""
    from core import task_scheduler, video_render
    from services import agent_calls, chat_live

    found = []
    for count, one, many in (
            (chat_live.running_count(), "chat reply is being written", "chat replies are being written"),
            (task_scheduler.running_count(), "task is running", "tasks are running"),
            (video_render.running_count(), "video is rendering", "videos are rendering"),
            (sum(not call.get("ended") for call in list(agent_calls._calls.values())), "call is on", "calls are on")):
        if count:
            found.append(f"{count} {one if count == 1 else many}")
    return found


def ready_version():
    return _ready["version"] if time.monotonic() - _ready["heard"] < HEARD_FOR else None


def requested():
    return _request["version"] if time.monotonic() - _request["at"] < REQUEST_FOR else None


def request(version: str) -> None:
    _request.update(version=version, at=time.monotonic())


def from_shell(version) -> str | None:
    """The shell's report of the downloaded version. Returns the version to restart for now, once, or None. Work that
    started since the owner asked keeps the request waiting."""
    _ready.update(version=version, heard=time.monotonic())
    if not enabled() or not version or requested() != version or busy():
        return None
    _request.update(version=None, at=0.0)
    return version
