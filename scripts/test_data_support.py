"""Owned system-temp fixtures with explicit Windows handle cleanup."""
import atexit
import logging
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import time
from unittest.mock import patch

try:
    import scripts.no_real_models  # noqa: F401  a real model's program is refused in every suite that uses this file
except ImportError:                 # a suite that put only this folder on the path
    import no_real_models  # noqa: F401

# No suite may ever reach the live push relay (core/phone_push.py DEFAULT_RELAY); one that tests it names its own.
os.environ.setdefault("KAIROS_DEFAULT_PUSH_RELAY", "off")


def make_test_directory_link(link, target):
    """Use a junction on Windows, where unprivileged symbolic links can be disabled."""
    if os.name == 'nt':
        result = subprocess.run(['cmd.exe', '/d', '/c', 'mklink', '/J', str(link), str(target)],
                                capture_output=True)
        return result.returncode == 0
    try:
        link.symlink_to(target, target_is_directory=True)
        return True
    except OSError:
        return False


def remove_test_directory_link(link):
    if os.name == 'nt':
        link.rmdir()
    else:
        link.unlink()


def short_test_name(path):
    """Return a real short alias if this volume generates one."""
    if os.name != 'nt':
        return None
    import ctypes
    from ctypes import wintypes
    short = ctypes.WinDLL('kernel32').GetShortPathNameW
    short.argtypes = (wintypes.LPCWSTR, wintypes.LPWSTR, wintypes.DWORD)
    short.restype = wintypes.DWORD
    buffer = ctypes.create_unicode_buffer(32768)
    length = short(str(path), buffer, len(buffer))
    alias = Path(buffer.value).name if 0 < length < len(buffer) else None
    return alias if alias and alias.casefold() != path.name.casefold() else None


class TestDataDirectory:
    def __init__(self, prefix):
        # Python 3.12's Windows 0700 ACL denies this restricted test token.
        # Keep inherited ACLs, including when the parent is system temp.
        mkdir = os.mkdir
        with patch('tempfile._os.mkdir', side_effect=lambda path, mode=0o777:
                   mkdir(path, 0o777 if os.name == 'nt' else mode)):
            self.name = tempfile.mkdtemp(prefix=prefix)
        atexit.register(self.cleanup)

    def cleanup(self):
        root = Path(self.name).resolve()
        if not root.exists():
            atexit.unregister(self.cleanup)
            return
        store = sys.modules.get('core.session_manager_store')
        if store and any(Path(p).resolve().is_relative_to(root) for p in (*store._conns, store.DB_FILE or root)):
            store.close()
        registry = sys.modules.get('core.chat_tasks')
        if registry and Path(registry.DATA_DIR).resolve().is_relative_to(root):
            registry.set_listener(None)
            for timer in registry._pending.values():
                timer.cancel()
            registry._pending.clear()
            registry._sessions.clear()
            registry._notified.clear()
        loggers = [logging.getLogger()] + [value for value in logging.Logger.manager.loggerDict.values()
                                         if isinstance(value, logging.Logger)]
        for logger in loggers:
            for handler in logger.handlers[:]:
                filename = getattr(handler, 'baseFilename', None)
                if filename and Path(filename).resolve().is_relative_to(root):
                    logger.removeHandler(handler)
                    handler.close()

        def writable(function, path, error):
            if not isinstance(error, PermissionError):
                raise error
            os.chmod(path, stat.S_IRUSR | stat.S_IWUSR | stat.S_IXUSR)
            function(path)

        for attempt in range(5):
            try:
                shutil.rmtree(root, onexc=writable)
                break
            except FileNotFoundError:
                break
            except OSError as error:
                if attempt == 4:
                    print(f'WARNING: could not remove test data {root}: {error}', file=sys.stderr)
                else:
                    time.sleep(.05 * (attempt + 1))
        atexit.unregister(self.cleanup)


def held_by_this_process(root) -> list[str]:
    """Files under root that this test process still has open (a real leak: an Image or document never closed).
    Windows only, through the Restart Manager, which names every process holding a file; [] elsewhere."""
    if os.name != 'nt':
        return []
    import ctypes
    from ctypes import wintypes

    class Unique(ctypes.Structure):
        _fields_ = [('pid', wintypes.DWORD), ('started', wintypes.FILETIME)]

    class Info(ctypes.Structure):
        _fields_ = [('process', Unique), ('app', wintypes.WCHAR * 256), ('service', wintypes.WCHAR * 64),
                    ('kind', ctypes.c_int), ('status', wintypes.ULONG), ('session', wintypes.DWORD),
                    ('restartable', wintypes.BOOL)]

    manager = ctypes.WinDLL('rstrtmgr')
    held = []
    for current, _, files in os.walk(root):
        for name in files:
            path = os.path.join(current, name)
            session, key = wintypes.DWORD(), ctypes.create_unicode_buffer(33)
            if manager.RmStartSession(ctypes.byref(session), 0, key):
                continue
            try:
                manager.RmRegisterResources(session, 1, (wintypes.LPCWSTR * 1)(path), 0, None, 0, None)
                needed, count, reasons = wintypes.UINT(), wintypes.UINT(0), wintypes.DWORD()
                manager.RmGetList(session, ctypes.byref(needed), ctypes.byref(count), None, ctypes.byref(reasons))
                if needed.value:
                    infos, count = (Info * needed.value)(), wintypes.UINT(needed.value)
                    manager.RmGetList(session, ctypes.byref(needed), ctypes.byref(count), infos, ctypes.byref(reasons))
                    if any(info.process.pid == os.getpid() for info in infos[:count.value]):
                        held.append(path)
            finally:
                manager.RmEndSession(session)
    return held


def remove_tree(root, wait: float = 3.0) -> None:
    """Delete a test folder, waiting out a brief hold by another process (on Windows, the on-access scanner or the
    search indexer opens a freshly written file for a moment: seen holding one of 150 new images, 2026-12-02). Check
    held_by_this_process first, so a leak of the test's own fails rather than being waited out. Raises if the
    folder is still held after `wait` seconds."""
    deadline = time.monotonic() + wait
    while True:
        try:
            shutil.rmtree(root)
            return
        except FileNotFoundError:
            return
        except PermissionError:
            if time.monotonic() >= deadline:
                raise
            time.sleep(0.1)
