"""The front desk's one installed routine and small, atomic local stores.

The minute tick installs/checks metadata only. Execution belongs to the routine
engine; an unavailable engine never turns into a second background runner.
"""
import hashlib
import logging
import json
import os
import re
import threading
import time
from copy import deepcopy
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

from core.atomic_io import write_json_atomic
from typing import Optional

from core.constants import DATA_DIR

logger = logging.getLogger(__name__)
DIRECTORY: Optional[str] = None  # a test can point it at its own folder
VERSION = 3
CHECKS = ["calendar", "mail", "runs", "files"]


def directory() -> str:
    from core import accounts
    return DIRECTORY or accounts.path("front_desk")
LOCK = threading.RLock()


def read(name, default=None):
    # Fail closed on an unreadable stamp instead of recreating a deleted watch.
    with LOCK:
        try:
            with open(os.path.join(directory(), name + ".json"), encoding="utf-8-sig") as handle:
                return json.load(handle)
        except FileNotFoundError:
            return deepcopy({} if default is None else default)


def write(name, value):
    with LOCK:
        write_json_atomic(os.path.join(directory(), name + ".json"), value)


def bot_id():
    from services import front_desk
    return front_desk.bot_id()


def main_thread_id():
    from services import front_desk
    return front_desk.main_thread_id()


def owner():
    """Resolve background authority from the bot's session, never tool input."""
    from core.session_manager import session_manager
    from services.bot_attention import owner_of, legacy_owner
    session = session_manager.get_session(main_thread_id())
    return owner_of(session or {}) or legacy_owner()


def require_owner(user):
    from fastapi import HTTPException
    from services.bot_attention import require_thread
    try:
        sid = main_thread_id()
    except ImportError:
        raise HTTPException(503, "The front desk is not ready yet") from None
    if not sid:
        raise HTTPException(404, "Front desk not found")
    require_thread(sid, user)


def connected():
    from services import front_desk_access as access
    from services.calendar_service import calendar_service
    accounts = access.sources(owner())
    return {kind: any(access.enabled(row, kind) and
                      (row["provider"] != "local" or bool(calendar_service._events)) for row in accounts)
            for kind in access.KINDS}


def fingerprint(routine):
    keys = ("name", "instructions", "schedule", "timeout_minutes", "checks", "access", "deliver", "overlap")
    config = {**routine, **(routine.get("routine") or {})}
    return hashlib.sha256(json.dumps({k: config.get(k) for k in keys}, sort_keys=True).encode()).hexdigest()


WATCHING_CARD = {"title": "I'm keeping an eye on your day",
                 "lines": ["Every 15 minutes I check the sources you allow.",
                           "I only read and save drafts. I never send, reply or change anything.",
                           "When I find something that needs you, I'll leave a note."]}


def announce(stamp):
    """Tell the person once that the watch started (2026-11-05). A failure only
    retries on the next tick; it never stops the watch."""
    from core import front_desk_watch_adapter as adapter
    from core import reach_me, safety_controls
    if stamp.get("announced") or not stamp.get("routine_id"):
        return stamp
    if reach_me.quiet_until() or safety_controls.halted(owner()):
        return stamp
    try:
        adapter.post_card("watching", {**WATCHING_CARD, "routine_id": stamp["routine_id"]}, key="front-desk:watching")
    except Exception:
        logger.exception("Could not post the watch card")
        return stamp
    stamp = {**stamp, "announced": time.time()}
    write("watch", stamp)
    return stamp


def ensure_watch():
    from core import front_desk_watch_adapter as adapter
    with LOCK:
        stamp = read("watch")
        if stamp.get("created_at"):
            if stamp.get("version") != VERSION and stamp.get("routine_id") and adapter.available():
                from services.front_desk_access import migrate_legacy_imap
                migrate_legacy_imap(owner())
                adapter.register()
                routine = adapter.get(stamp["routine_id"], owner=owner())
                if routine:
                    legacy = {**routine, "checks": ["calendar", "mail", "runs"]}
                    if routine["checks"] != CHECKS and fingerprint(routine) == stamp.get("as_made"):
                        routine = adapter.patch(routine["id"], {"checks": CHECKS}, owner=owner(), revision=routine["revision"])
                        stamp["as_made"] = fingerprint(routine)
                    elif routine["checks"] == CHECKS and fingerprint(legacy) == stamp.get("as_made"):
                        stamp["as_made"] = fingerprint(routine)  # recovered after patch committed before the receipt
                stamp["version"] = VERSION
                write("watch", stamp)
            return announce(stamp)
        if not bot_id() or not settings().get("enabled", True) or not any(connected().values()):
            return None
        if not adapter.available():
            return None
        adapter.register()
        now = time.time()
        config = {"agent_id": bot_id(), "name": "Keep an eye on my day",
                  "instructions": adapter.SORT_INSTRUCTIONS,
                  "schedule": {"kind": "interval", "every_minutes": 15,
                               "anchor_at": datetime.fromtimestamp(now + 900, timezone.utc).isoformat()},
                  "timeout_minutes": 15, "checks": CHECKS,
                  "access": "read-and-draft", "deliver": "brief", "overlap": "skip", "enabled": True,
                  "results_thread_id": main_thread_id()}
        # Adapter creation must be idempotent with this durable key. It closes
        # the create/JSON-stamp crash gap without adopting an unrelated routine.
        routine = adapter.create(config, owner=owner(), key="front-desk-watch")
        stamp = {"created_at": now, "routine_id": routine["id"], "as_made": fingerprint(routine), "version": VERSION}
        write("watch", stamp)
        return announce(stamp)


# What his Settings offer (kip_settings_v2). Nothing here reads chats in the background, so there is no switch for them.
SOURCE_NAMES = ("mail", "calendar", "files")
HOURLY = 3600 - 5 * 60          # the routine wakes every 15 minutes: the fourth wake counts, though a few seconds early
MORNING_LEAD, MORNING_KEEP = 3600, 4 * 3600      # "Morning note only": from an hour before the note until its window ends


def _choices():
    from core import host_features
    return read("watch-settings") if host_features.enabled("kip_settings_v2") else {}


def watched(kind):
    """Whether the person left this source on under "What Kip watches". Anything without a switch is watched."""
    return kind not in SOURCE_NAMES or (_choices().get("sources") or {}).get(kind, True) is not False


def cadence():
    return _choices().get("cadence") or "live"


def due(kind, now):
    """Whether the watch may look at this source now, under "How often". The person's own "Check now" always may."""
    chosen, checks = cadence(), read("checks")
    last = (checks.get("observed") or {}).get(kind) or 0
    if chosen == "live" or (checks.get("last_manual_run_at") or 0) > last:
        return True
    if now - last < HOURLY:
        return False
    if chosen == "hourly":
        return True
    from services.front_desk_proactive import morning_window
    saved = settings()
    begin, _ = morning_window(now, saved.get("time", "08:00"), saved.get("zone", "UTC"))
    later, _ = morning_window(now + MORNING_LEAD, saved.get("time", "08:00"), saved.get("zone", "UTC"))
    return begin - MORNING_LEAD <= now < begin + MORNING_KEEP or later - MORNING_LEAD <= now < later


def observed(kind, now):
    with LOCK:
        checks = read("checks")
        checks["observed"] = {**(checks.get("observed") or {}), kind: now}
        write("checks", checks)


def state():
    from core import front_desk_watch_adapter as adapter
    with LOCK:
        stamp, checks = read("watch"), read("checks")
        sources = connected()
        routine = adapter.get(stamp["routine_id"], owner=owner()) if stamp.get("routine_id") else None
        config = {**(routine or {}), **((routine or {}).get("routine") or {})}
        enabled = bool(routine and config.get("enabled", True) and not config.get("deleted_at"))
        status = "working" if enabled else "paused" if routine else "off" if stamp else "not_connected"
        if not stamp and any(sources.values()):
            status = "off"
        morning = read("watch-settings", {"on": True, "time": "08:00", "zone": "UTC"})
        extra = {}
        from core import host_features
        if host_features.enabled("kip_settings_v2"):
            # Kip's Settings cards (2.4.0): what he watches and how often, with their defaults before the first save.
            extra = {"sources": {**{name: True for name in SOURCE_NAMES}, **(morning.get("sources") or {})},
                     "cadence": morning.get("cadence") or "live"}
        return {**extra, "routine_id": stamp.get("routine_id"), "enabled": enabled, "state": status,
                "revision": config.get("revision"), "last_check_at": checks.get("last_check_at"),
                "last_result": checks.get("last_result"), "next_at": config.get("next_at"), "connected": sources,
                "available": adapter.available(), "edited": bool(routine and fingerprint(routine) != stamp.get("as_made")),
                "morning": morning}


def settings(*, morning_on=None, morning_time=None, zone=None, language=None, enabled=None, sources=None, cadence=None):
    if morning_time is not None and not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", morning_time):
        raise ValueError("Choose a time from 00:00 to 23:59")
    if zone is not None:
        ZoneInfo(zone)
    with LOCK:
        value = read("watch-settings", {"on": True, "time": "08:00", "zone": "UTC"})
        if enabled is not None:
            from core import front_desk_watch_adapter as adapter
            ident = read("watch").get("routine_id")
            routine = adapter.get(ident, owner=owner()) if ident else None
            if routine and routine["enabled"] != enabled:
                adapter.patch(ident, {"enabled": enabled}, owner=owner(), revision=routine["revision"])
        # What Kip watches and how often (kip_settings_v2): mail, calendar, files; live, hourly or morning only.
        if sources is not None:
            sources = {**{name: True for name in SOURCE_NAMES}, **value.get("sources", {}), **sources}
        updated = {**value, **{k: v for k, v in {"on": morning_on, "time": morning_time, "zone": zone,
                                               "language": language, "enabled": enabled, "sources": sources,
                                               "cadence": cadence}.items() if v is not None}}
        if updated != value:
            write("watch-settings", updated)
        off = {name for name in SOURCE_NAMES if not watched(name)}
        if sources is not None and off:         # what he had already found there goes with the switch
            found = read("proactive")
            kept = [row for row in found.get("findings", ()) if row.get("source") not in off]
            if len(kept) != len(found.get("findings", ())):
                write("proactive", {**found, "findings": kept})
        return updated


def run_now():
    from core import front_desk_watch_adapter as adapter
    with LOCK:
        value, stamp = read("checks"), read("watch")
        if not settings().get("enabled", True):
            from services.front_desk import called
            raise ValueError(f"{called()}'s watch is paused")
        if not stamp.get("routine_id"):
            raise ValueError("Connect mail or calendar to start watching")
        now = time.time()
        last = max(value.get("last_run_at", 0), value.get("last_manual_run_at", 0))
        if last and now - last < 600:
            raise ValueError("I checked recently. Try again in a few minutes.")
        value["last_manual_run_at"] = now
        write("checks", value)
    # Outside the lock: the run's own checks read this store on the app's loop
    # while this thread waits for the run to start.
    return adapter.run_now(stamp["routine_id"], owner=owner())
