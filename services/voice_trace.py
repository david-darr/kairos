"""Per-turn voice timing, server and client marks on one record (2.4.0, stage 6, Voice §1).

Behind the host feature `voice_trace`, off by default. A spoken turn (services/agent_calls.py turn: in-app, group,
phone and Discord calls all use it) records when it was received, when the model stream opened, when the first
spoken text came and how it ended, all as milliseconds from its own start on one monotonic clock. The call screen
adds its own marks (speech end, transcript, first audio buffer, first audible sound, interruption, playback drained)
through POST /api/agent-calls/{id}/timing, with the device class and audio route.

Never stored: audio, what anyone said, names or phone numbers. Calls and turns are kept as opaque digests; the engine
is the model connection's kind only. Kept in the call owner's account folder, the newest KEEP turns. summary() reports p50
and p95 per surface, transport, device and route, never one average across them.
"""
import hashlib
import logging
import threading
import time
from pathlib import Path
from typing import Optional

FEATURE = "voice_trace"
KEEP = 500
CLIENT_MARKS = ("speech_end", "endpoint", "transcript", "audio_request", "first_buffer", "first_audible",
                "interruption", "drained")
DEVICES = ("desktop", "phone", "tablet", "browser", "unknown")
ROUTES = ("speaker", "earpiece", "wired", "bluetooth", "unknown")
ENDINGS = ("done", "interrupted", "ended", "error")
# Interval name: (from mark, to mark). Server marks are received, model_start, first_output, end.
INTERVALS = {
    "model_start_ms": ("received", "model_start"),
    "first_output_ms": ("received", "first_output"),
    "reply_ms": ("received", "end"),
    "speech_end_to_audible_ms": ("speech_end", "first_audible"),
    "buffer_to_audible_ms": ("first_buffer", "first_audible"),
    "interruption_to_silence_ms": ("interruption", "drained"),
}
_LOCK = threading.Lock()
logger = logging.getLogger(__name__)


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _opaque(value) -> str:
    return hashlib.sha256(f"kairos-voice:{value}".encode()).hexdigest()[:16]


def _account(owner) -> str:
    """The call owner's account: a phone or Discord turn runs outside any request, so its owner decides, never the
    process's current account. Each account keeps its own file (2.4.0 review: one shared file mixed accounts)."""
    from core import accounts
    return accounts.account_for_owner(owner) or accounts.effective_account()


def _path(account: str) -> Path:
    from core import accounts
    return Path(accounts.account_dir(account)) / "voice_trace.json"


def _load(account: str) -> list:
    """Raises StoreBusy while another program holds the file: one turn's times are lost then, never the others'."""
    from core.atomic_io import read_store
    rows = read_store(str(_path(account)), [])
    return rows if isinstance(rows, list) else []


def _store(account: str, rows: list) -> None:
    from core.atomic_io import write_json_atomic
    write_json_atomic(_path(account), rows[-KEEP:])


def _update(account, call_id, request_id, change) -> None:
    key = (_opaque(call_id), _opaque(request_id))
    with _LOCK:
        rows = _load(account)
        row = next((r for r in reversed(rows) if (r.get("call"), r.get("turn")) == key), None)
        if row is None:
            row = {"call": key[0], "turn": key[1], "at": time.time(), "marks": {}}
            rows.append(row)
        change(row)
        _store(account, rows)


class Turn:
    """One spoken turn's server marks. Every method swallows its own errors: timing never breaks a call."""

    def __init__(self, call: dict, request_id: str, generation: int, warm: bool):
        self.call, self.request_id, self.started = call, request_id, time.monotonic()
        self.marks = {"received": 0}
        self.fields = {"generation": generation, "warm": bool(warm),
                       "surface": call.get("surface") or ("room" if call.get("room_id") else "in_app"),
                       "transport": "realtime" if call.get("realtime") else "turns",
                       "engine": _engine(call.get("endpoint_id"))}

    def mark(self, name: str) -> None:
        self.marks.setdefault(name, round((time.monotonic() - self.started) * 1000))

    def finish(self, ending: str) -> None:
        try:
            self.mark("end")
            ending = ending if ending in ENDINGS else "error"

            def change(row):
                row.update(self.fields, ending=ending)
                row["marks"] = {**row.get("marks", {}), **self.marks}
            _update(_account(self.call.get("owner")), self.call["id"], self.request_id, change)
        except Exception:
            logger.debug("voice trace not saved", exc_info=True)


def begin(call: dict, request_id: str, generation: int, warm: bool) -> Optional[Turn]:
    try:
        return Turn(call, request_id, generation, warm) if enabled() else None
    except Exception:
        logger.debug("voice trace not started", exc_info=True)
        return None


def _engine(endpoint_id) -> str:
    try:
        from core import model_endpoints
        return (model_endpoints.get_endpoint(endpoint_id or "") or {}).get("kind") or "unknown"
    except Exception:
        return "unknown"


def client(call: dict, request_id: str, marks: dict, device: str = "unknown", route: str = "unknown") -> bool:
    """The call screen's own marks for one turn, milliseconds from the moment the person stopped speaking (or any one
    origin the screen keeps for the whole turn). Unknown names and values are dropped."""
    if not enabled() or not request_id:
        return False
    clean = {name: int(value) for name, value in (marks or {}).items()
             if name in CLIENT_MARKS and isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= 600000}

    def change(row):
        row.update(device=device if device in DEVICES else "unknown", route=route if route in ROUTES else "unknown")
        row["client"] = {**row.get("client", {}), **clean}
    try:
        _update(_account(call.get("owner")), call["id"], request_id, change)
        return True
    except Exception:
        logger.debug("voice trace marks not saved", exc_info=True)
        return False


def _percentile(values: list, share: float):
    if not values:
        return None
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, max(0, round(share * (len(ordered) - 1))))]


def summary(user) -> dict:
    """p50 and p95 of each interval per surface, transport, device and route (and warm or cold), from `user`'s own
    account only."""
    groups: dict = {}
    for row in _load(_account(user)):
        key = (row.get("surface", "unknown"), row.get("transport", "unknown"), row.get("device", "unknown"),
               row.get("route", "unknown"), "warm" if row.get("warm") else "cold")
        server = row.get("marks") or {}
        local = row.get("client") or {}
        group = groups.setdefault(key, {"turns": 0, "endings": {}, "values": {name: [] for name in INTERVALS}})
        group["turns"] += 1
        group["endings"][row.get("ending", "unknown")] = group["endings"].get(row.get("ending", "unknown"), 0) + 1
        for name, (start, stop) in INTERVALS.items():
            # Both marks from the same clock: server with server, screen with screen.
            source = server if start in server and stop in server else local if start in local and stop in local else None
            if source is not None and source[stop] >= source[start]:
                group["values"][name].append(source[stop] - source[start])
    out = []
    for (surface, transport, device, route, warmth), group in sorted(groups.items()):
        out.append({"surface": surface, "transport": transport, "device": device, "route": route, "start": warmth,
                    "turns": group["turns"], "endings": group["endings"],
                    "intervals": {name: {"n": len(values), "p50": _percentile(values, 0.5), "p95": _percentile(values, 0.95)}
                                  for name, values in group["values"].items() if values}})
    return {"groups": out, "kept": KEEP,
            "note": "timings only: no audio, words, names or numbers are stored. Not an average across devices."}
