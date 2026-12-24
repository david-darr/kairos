"""Runs and watches `cloudflared`, the connector behind the Kairos address (Cloudflare plan unit U6).

- Started as `cloudflared tunnel --no-autoupdate --loglevel info --metrics 127.0.0.1:<port> --grace-period 5s run`,
  with the tunnel token only in the TUNNEL_TOKEN environment variable, never on the command line, where other
  programs on the computer can read it from the process list. Never at debug level: Cloudflare warns debug logs
  can expose secrets.
- Its output goes to DATA_DIR/logs/cloudflared.log, rotated by size (cloudflared does not rotate its own file),
  with anything shaped like a token masked first.
- It cannot outlive Kairos: on Windows it is put in a job object that kills it when Kairos's handle closes, even
  if Kairos crashes; elsewhere it gets its own process group and is stopped on shutdown. Its pid is written to a
  pid file, and a leftover copy from a crash is stopped on the next start (only if it is our program).
- A watchdog checks every 30 seconds, like the Tailscale one (core/remote_access.py): the process is alive, the
  tunnel listener (core/remote_tunnel.py) answers, and cloudflared's own /ready says it holds at least one
  connection to Cloudflare. A dead process is restarted with growing waits.

Health states: off | starting | live | reconnecting | waiting.
  starting      just started, no connection to Cloudflare yet
  live          connected, and the listener answers
  reconnecting  was running, lost its connection or its process; Kairos is bringing it back
  waiting       can't run now (no program, no token, a gate such as accounts) and says why
"""
from __future__ import annotations

import asyncio
import json
import logging
import logging.handlers
import os
import re
import socket
import subprocess
import sys
import threading
import time
import urllib.request
from typing import Callable, Optional

from core import events
from core.constants import DATA_DIR

logger = logging.getLogger(__name__)

WATCHDOG_INTERVAL = 30
START_GRACE = 60            # seconds a fresh start may take to connect before it counts as a problem
STUCK_RESTART = 300         # seconds without a connection before the process is restarted
BACKOFF = (5, 15, 60, 300)  # waits between restarts of a process that keeps dying
STOP_WAIT = 8
PID_FILE = os.path.join(DATA_DIR, "run", "cloudflared.pid")
LOG_FILE = os.path.join(DATA_DIR, "logs", "cloudflared.log")
METRICS_PORTS = range(20241, 20246)  # cloudflared's own default range

# A tunnel token is base64 of a small JSON object, so it starts eyJ. Long runs of base64 (the tunnel secret alone
# is 44 characters), also %-encoded, are masked too.
_SECRET_RE = re.compile(r"eyJ(?:[A-Za-z0-9+/=_-]|%[0-9A-Fa-f]{2}){20,}|(?:[A-Za-z0-9+/=_-]|%[0-9A-Fa-f]{2}){40,}")

# Only what cloudflared needs from Kairos's environment: never provider keys or other secrets.
_ENV_KEEP = {"PATH", "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP", "TMPDIR", "HOME",
             "USERPROFILE", "LOCALAPPDATA", "APPDATA", "PROGRAMDATA", "LANG", "LC_ALL", "SSL_CERT_FILE", "SSL_CERT_DIR",
             "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy"}
EXTRA_ENV_PREFIXES: tuple = ()  # tests let their stand-in's own settings through

# spawn and terminate never overlap: a stop that arrives while a start is in its thread waits, then stops what it
# started, so nothing is left running unwatched.
_proc_lock = threading.Lock()
_check_lock: Optional[tuple] = None  # (event loop, asyncio.Lock): one watchdog pass or stop at a time

_proc: Optional[subprocess.Popen] = None
_job = None
_metrics_port: Optional[int] = None
_started_at = 0.0
_restarts_in_row = 0
_next_restart_at = 0.0
_watch_task: Optional[asyncio.Task] = None
_log: Optional[logging.Logger] = None


def _fresh_health(state: str) -> dict:
    return {"state": state, "connections": 0, "last_check": None, "last_ok": None, "last_error": None,
            "last_error_at": None, "restarts": 0}


_health = _fresh_health("off")


def health() -> dict:
    return dict(_health)


def is_running() -> bool:
    return _proc is not None and _proc.poll() is None


def pid() -> Optional[int]:
    return _proc.pid if is_running() else None


def build_command(program: list[str], metrics_port: int) -> list[str]:
    """The command line. The token is not in it (see child_env)."""
    return [*program, "tunnel", "--no-autoupdate", "--loglevel", "info",
            "--metrics", f"127.0.0.1:{metrics_port}", "--grace-period", "5s", "run"]


def child_env(token: str) -> dict:
    env = {k: v for k, v in os.environ.items()
           if (k in _ENV_KEEP or k.upper() in _ENV_KEEP or k.startswith(EXTRA_ENV_PREFIXES)) and not k.upper().startswith("TUNNEL_")}
    env["TUNNEL_TOKEN"] = token
    return env


def mask(line: str) -> str:
    return _SECRET_RE.sub("[hidden]", line)


def _output_log() -> logging.Logger:
    global _log
    if _log is None:
        os.makedirs(os.path.dirname(LOG_FILE), exist_ok=True)
        _log = logging.getLogger("kairos.cloudflared.output")
        _log.propagate = False
        _log.setLevel(logging.INFO)
        handler = logging.handlers.RotatingFileHandler(LOG_FILE, maxBytes=2 * 1024 * 1024, backupCount=2, encoding="utf-8")
        handler.setFormatter(logging.Formatter("%(asctime)s %(message)s"))
        _log.addHandler(handler)
    return _log


def _pump(stream) -> None:
    out = _output_log()
    try:
        for raw in iter(stream.readline, b""):
            out.info(mask(raw.decode("utf-8", errors="replace").rstrip()[:2000]))
    except (OSError, ValueError):
        pass
    finally:
        try:
            stream.close()
        except OSError:
            pass


def _free_metrics_port() -> Optional[int]:
    for port in METRICS_PORTS:
        with socket.socket() as s:
            try:
                s.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    return None


# -- never outlive Kairos -------------------------------------------------------------------------------------------

def _own_on_windows(child: subprocess.Popen):
    """A job object that kills the child when its last handle closes, which happens when Kairos exits or crashes.
    The same shape as core/speech_acceleration.py."""
    import ctypes as c
    from ctypes import wintypes as w

    class Basic(c.Structure):
        _fields_ = [("per_process_time", c.c_longlong), ("per_job_time", c.c_longlong), ("flags", w.DWORD),
                    ("min_ws", c.c_size_t), ("max_ws", c.c_size_t), ("active", w.DWORD), ("affinity", c.c_size_t),
                    ("priority", w.DWORD), ("scheduling", w.DWORD)]

    class IO(c.Structure):
        _fields_ = [(name, c.c_ulonglong) for name in ("r", "w", "o", "rb", "wb", "ob")]

    class Limits(c.Structure):
        _fields_ = [("basic", Basic), ("io", IO), ("process_memory", c.c_size_t), ("job_memory", c.c_size_t),
                    ("peak_process", c.c_size_t), ("peak_job", c.c_size_t)]

    api = c.WinDLL("kernel32", use_last_error=True)
    api.CreateJobObjectW.argtypes = [c.c_void_p, w.LPCWSTR]; api.CreateJobObjectW.restype = w.HANDLE
    api.SetInformationJobObject.argtypes = [w.HANDLE, c.c_int, c.c_void_p, w.DWORD]; api.SetInformationJobObject.restype = w.BOOL
    api.AssignProcessToJobObject.argtypes = [w.HANDLE, w.HANDLE]; api.AssignProcessToJobObject.restype = w.BOOL
    api.CloseHandle.argtypes = [w.HANDLE]; api.CloseHandle.restype = w.BOOL
    handle = api.CreateJobObjectW(None, None)
    if not handle:
        raise OSError("could not make a job object for cloudflared")
    limits = Limits()
    limits.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    if not api.SetInformationJobObject(handle, 9, c.byref(limits), c.sizeof(limits)) or \
            not api.AssignProcessToJobObject(handle, child._handle):
        api.CloseHandle(handle)
        raise OSError("could not put cloudflared in a job object")
    return api, handle


def _release_job() -> None:
    global _job
    if _job is not None:
        api, handle = _job
        _job = None
        try:
            api.CloseHandle(handle)
        except OSError:
            pass


def _norm(path: str) -> str:
    """Real path, so a link or junction on the way names the same file on both sides of a comparison."""
    return os.path.normcase(os.path.realpath(path))


def _write_pid(child: subprocess.Popen, program: list[str]) -> None:
    os.makedirs(os.path.dirname(PID_FILE), exist_ok=True)
    with open(PID_FILE, "w", encoding="utf-8") as f:
        json.dump({"pid": child.pid, "exe": _norm(program[0]), "program": _norm(program[-1])}, f)


def kill_orphan() -> bool:
    """Stop a cloudflared left running by a Kairos that crashed, as recorded in the pid file. Only a process running
    the same executable, with the same program in its command line, is touched, so a reused pid (or an editor that
    happens to have cloudflared.exe open) is never killed."""
    try:
        with open(PID_FILE, encoding="utf-8") as f:
            record = json.load(f)
    except (OSError, ValueError):
        return False
    killed = False
    try:
        import psutil
        proc = psutil.Process(int(record["pid"]))
        cmdline = [_norm(part) for part in proc.cmdline() if part]
        same_exe = record.get("exe") and _norm(proc.exe()) == record["exe"]
        if same_exe and record.get("program") in cmdline and (_proc is None or proc.pid != _proc.pid):
            proc.terminate()
            try:
                proc.wait(STOP_WAIT)
            except psutil.TimeoutExpired:
                proc.kill()
            killed = True
            logger.info("cloudflared: stopped a copy left from an earlier run")
    except Exception:  # noqa: BLE001 - gone, not ours, or no access: nothing to stop
        pass
    try:
        os.remove(PID_FILE)
    except OSError:
        pass
    return killed


# -- start and stop -------------------------------------------------------------------------------------------------

def _linux_parent_death() -> None:
    """In the child, before cloudflared runs: Linux sends it SIGTERM when Kairos dies, even in a crash."""
    try:
        import ctypes
        import signal
        ctypes.CDLL("libc.so.6", use_errno=True).prctl(1, signal.SIGTERM)  # PR_SET_PDEATHSIG
    except Exception:  # noqa: BLE001
        pass


def spawn(program: list[str], token: str) -> dict:
    """Start cloudflared. {"ok": True} or {"ok": False, "error"}. Never logs or returns the token."""
    with _proc_lock:
        return _spawn(program, token)


def _spawn(program: list[str], token: str) -> dict:
    global _proc, _job, _metrics_port, _started_at
    if is_running():
        return {"ok": True}
    if not token:
        return {"ok": False, "error": "No tunnel token is saved."}
    kill_orphan()
    port = _free_metrics_port()
    if port is None:
        return {"ok": False, "error": "Ports 20241 to 20245 are all in use, so cloudflared can't report its health."}
    kwargs = {}
    if sys.platform == "win32":
        kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP
    else:
        kwargs["start_new_session"] = True
        if sys.platform.startswith("linux"):
            kwargs["preexec_fn"] = _linux_parent_death
        # macOS has no parent-death signal: a copy left by a crash is stopped on the next start (kill_orphan).
    try:
        child = subprocess.Popen(build_command(program, port), env=child_env(token), stdin=subprocess.DEVNULL,
                                 stdout=subprocess.PIPE, stderr=subprocess.STDOUT, close_fds=True, **kwargs)
    except OSError as e:
        return {"ok": False, "error": f"Couldn't start cloudflared: {e.strerror or e}"}
    if sys.platform == "win32":
        try:
            _job = _own_on_windows(child)
        except OSError:
            # Refuse to run it unowned: an orphan would keep the address answering 502 after Kairos is gone.
            child.kill()
            child.wait(5)
            return {"ok": False, "error": "Couldn't attach cloudflared to Kairos, so it was not left running."}
    _proc, _metrics_port, _started_at = child, port, time.time()
    _write_pid(child, program)
    threading.Thread(target=_pump, args=(child.stdout,), name="cloudflared-output", daemon=True).start()
    logger.info("cloudflared: started (pid %s)", child.pid)
    return {"ok": True}


def terminate() -> None:
    """Stop it: terminate, wait, then kill. Waits for a start in progress, then stops what it started."""
    with _proc_lock:
        _terminate()


def _terminate() -> None:
    global _proc, _metrics_port
    child, _proc, _metrics_port = _proc, None, None
    if child is not None and child.poll() is None:
        try:
            child.terminate()
            child.wait(STOP_WAIT)
        except subprocess.TimeoutExpired:
            child.kill()
            try:
                child.wait(5)
            except subprocess.TimeoutExpired:
                pass
        except OSError:
            pass
    _release_job()
    try:
        os.remove(PID_FILE)
    except OSError:
        pass


def ready_connections(timeout: float = 3) -> Optional[int]:
    """cloudflared's own count of connections to Cloudflare, from its /ready answer; None when it did not answer."""
    if _metrics_port is None:
        return None
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{_metrics_port}/ready", timeout=timeout) as res:
            body = json.loads(res.read(4096) or b"{}")
    except urllib.error.HTTPError as e:
        try:
            body = json.loads(e.read(4096) or b"{}")
        except ValueError:
            return 0
    except (OSError, ValueError):
        return None
    count = body.get("readyConnections") if isinstance(body, dict) else None
    return int(count) if isinstance(count, int) else 0


# -- the watchdog ----------------------------------------------------------------------------------------------------

def record(state: str, error: Optional[str] = None, connections: int = 0) -> None:
    """Moves the health state and emits remote.dropped / remote.recovered on the edges."""
    now = time.time()
    was = _health["state"]
    _health.update(state=state, last_check=now, connections=connections)
    if state == "live":
        _health.update(last_ok=now, last_error=None)
        if was in ("reconnecting", "waiting"):
            events.emit("remote.recovered", "Your Kairos address is answering again.")
        return
    if error and error != _health["last_error"]:
        logger.warning("cloudflared: %s", error)
        _health["last_error_at"] = now
    _health["last_error"] = error
    if was == "live" and state in ("reconnecting", "waiting"):
        events.emit("remote.dropped", f"Your Kairos address stopped answering: {error or 'no connection to Cloudflare'}", level="warn")


def reset_health(state: str = "off") -> None:
    global _restarts_in_row, _next_restart_at
    _health.clear()
    _health.update(_fresh_health(state))
    _restarts_in_row, _next_restart_at = 0, 0.0


def _lock() -> asyncio.Lock:
    global _check_lock
    loop = asyncio.get_running_loop()
    if _check_lock is None or _check_lock[0] is not loop:
        _check_lock = (loop, asyncio.Lock())
    return _check_lock[1]


async def check_once(program: Callable[[], Optional[list[str]]], token: Callable[[], Optional[str]],
                     listener_ok: Callable[[], "asyncio.Future"]) -> None:
    async with _lock():
        await _check_once(program, token, listener_ok)


async def _check_once(program, token, listener_ok) -> None:
    """One watchdog pass. Public so tests drive it without waiting. `program` and `token` are asked fresh each
    time (the program's bytes are checked again before every start); `listener_ok` makes sure the tunnel listener
    is up and says why not."""
    global _restarts_in_row, _next_restart_at
    listener_error = await listener_ok()
    if listener_error:
        if is_running():
            await asyncio.to_thread(terminate)
        record("waiting", listener_error)
        return
    if not is_running():
        now = time.time()
        if now < _next_restart_at:
            return
        argv, secret = program(), token()
        if not argv:
            record("waiting", "cloudflared is not downloaded, or the file on disk no longer matches the checked copy.")
            return
        if not secret:
            record("waiting", "No tunnel token is saved. Turn the address on again.")
            return
        died = _health["state"] in ("starting", "live", "reconnecting")
        result = await asyncio.to_thread(spawn, argv, secret)
        if not result["ok"]:
            record("waiting", result["error"])
            return
        if died:
            _health["restarts"] += 1
            wait = BACKOFF[min(_restarts_in_row, len(BACKOFF) - 1)]
            _restarts_in_row += 1
            _next_restart_at = time.time() + wait
            record("reconnecting", "cloudflared stopped and was started again.")
        else:
            record("starting")
        return
    count = await asyncio.to_thread(ready_connections)
    if count:
        _restarts_in_row = 0
        record("live", connections=count)
        return
    age = time.time() - _started_at
    if age < START_GRACE and _health["state"] in ("starting", "off", "waiting"):
        record("starting")
        return
    record("reconnecting", "cloudflared has no connection to Cloudflare right now.")
    # No connection for 5 minutes (counted from the last good check, or from the start if there never was one):
    # stop it, and the next pass starts it again.
    if age >= STUCK_RESTART and time.time() - (_health["last_ok"] or _started_at) >= STUCK_RESTART:
        await asyncio.to_thread(terminate)


def ensure_watchdog(program, token, listener_ok) -> None:
    global _watch_task
    if _watch_task is None or _watch_task.done():
        _watch_task = asyncio.create_task(_watch(program, token, listener_ok))


async def _watch(program, token, listener_ok) -> None:
    while True:
        try:
            await check_once(program, token, listener_ok)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("cloudflared: watchdog check failed")
        await asyncio.sleep(WATCHDOG_INTERVAL)


async def stop_all() -> None:
    """Stop the watchdog and the process; health goes to off."""
    global _watch_task
    task, _watch_task = _watch_task, None
    if task is not None and not task.done() and task is not asyncio.current_task():
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            if asyncio.current_task().cancelling():
                raise
        except Exception:  # noqa: BLE001
            pass
    async with _lock():
        await asyncio.to_thread(terminate)
        reset_health("off")
