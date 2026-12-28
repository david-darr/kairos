"""Before the start: can the stores that are read once, and then kept in memory, be read at all?

Accounts, sign-ins, settings, tasks, bots and saved permissions are loaded when Kairos starts. If another program (a
virus scanner, a backup, a sync program) holds one of them just then, Kairos must not start without it: it would show
an empty Kairos, and the first save would make it so. wait_until_free() looks at each of them. It waits quietly for
PATIENCE seconds; then the start window says which file is held (core/startup_progress.py, status "blocked"), nothing
is started, and it goes on looking: when the file is free Kairos starts, with nobody having to do anything.

Called by app.py before the first store is read, and again after a restore or a move into account folders. A store that
is taken after the look and before it is loaded is waited for in the same way (from begin() to end()).
scripts/test_store_busy.py.
"""
import glob
import logging
import os
import threading
import time
from typing import Optional

from core import atomic_io, startup_progress
from core.atomic_io import read_text
from core.constants import DATA_DIR

log = logging.getLogger(__name__)

PATIENCE = 10.0
LOOK_EVERY = 0.5

INSTALL = ("auth.json", "sessions.json", "password_resets.json", "settings.json", "layout.json")
ACCOUNT = ("settings.json", "tasks.json", "task_runs.json", "agents.json", os.path.join("agents", "inbox.json"), "permissions.json")


def files(data_dir: str = DATA_DIR) -> list[str]:
    """Those of the stores that are there. The account ones are in the data folder itself until they have moved."""
    folders = [data_dir, *sorted(glob.glob(os.path.join(glob.escape(data_dir), "accounts", "*")))]
    wanted = [os.path.join(data_dir, name) for name in INSTALL]
    wanted += [os.path.join(folder, name) for folder in folders for name in ACCOUNT]
    return [path for path in dict.fromkeys(wanted) if os.path.isfile(path)]


def _held(path: str) -> bool:
    try:
        read_text(path, wait=0)
    except (FileNotFoundError, UnicodeDecodeError):
        return False        # gone since, or broken: whoever loads it deals with that
    except OSError:
        return True
    return False


def words(path: str) -> str:
    return (f"{os.path.basename(path)} is in use by another program, such as a virus scanner, a backup or a sync program. "
            "Nothing has been changed or lost.\n\n"
            "Kairos starts by itself as soon as the file is free. If this stays, close that program, or quit Kairos "
            f"from its icon and open it again.\n\nThe file: {path}")


def begin() -> None:
    """From here to end() Kairos starts: when it reads one of these stores and another program holds it, the start waits,
    as above, in place of failing. Only on this thread; nothing else waits like this."""
    mine = threading.get_ident()

    def wait(path: str) -> bool:
        if threading.get_ident() != mine or atomic_io._key(path) not in map(atomic_io._key, files(DATA_DIR)):
            return False
        wait_until_free(patience=PATIENCE, paths=[path])
        return True
    atomic_io.wait_at_start = wait


def end() -> None:
    atomic_io.wait_at_start = None


def wait_until_free(data_dir: str = DATA_DIR, patience: float = PATIENCE, paths: Optional[list] = None) -> bool:
    """Come back when every store (or these `paths`) can be read. True when the start window had to say that one could not."""
    started, told = time.monotonic(), None
    for path in files(data_dir) if paths is None else paths:
        while _held(path):
            if told != path and (told or time.monotonic() - started >= patience):
                told = path
                log.error("Kairos is not started: %s is in use by another program. Waiting for it.", path)
                startup_progress.block(words(path))
            time.sleep(LOOK_EVERY if told else 0.05)
    if told:
        log.warning("%s can be read again; starting", told)
        startup_progress.unblock()
    return bool(told)
