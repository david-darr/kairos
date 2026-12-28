"""What a routine of Kip's would do, shown before it is enabled (2.4.0 Kip, "always prepare my review brief on
Tuesdays"; host feature `kip_routine_preview`, off). Nothing is created or run: the routine's words are checked the
way saving would check them, and the person sees the exact rule, its sources, time zone, limits, expiry and next runs.
Enabling is the person's own act afterwards (/api/bot-routines); this never turns anything on."""
from __future__ import annotations

import time
from typing import Optional

from core import bot_schedules
from services import bot_routines, front_desk_watch as store
from services.front_desk import called

FEATURE = "kip_routine_preview"
SOURCES = {"calendar": "Calendar", "mail": "Mail", "runs": "Routine runs", "files": "Files"}


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def preview(spec: dict, *, now: Optional[float] = None) -> dict:
    """The routine as it would be saved, in words. Raises RoutineError for what saving would refuse."""
    from services.agent_service import agent_service
    now = time.time() if now is None else now
    bot = store.bot_id()
    config = bot_routines.normalize_config({**spec, "enabled": False}, owner=store.owner(), bot_id=bot, now=now)
    for key, value in bot_routines.DEFAULTS.items():
        config.setdefault(key, value)
    schedule = config["schedule"]
    shown = bot_schedules.preview(schedule, now, 5)
    zone = schedule.get("time_zone") or store.settings().get("zone", "UTC")
    cap = (agent_service.get(bot) or {}).get("daily_run_cap")
    checks = list(config.get("checks") or [])
    ends = schedule.get("ends_at")
    once = schedule.get("kind") in ("once", "limit_reset")
    return {
        "name": config["name"], "does": config["prompt"], "rule": shown["sentence"],
        "sources": [{"id": c, "label": SOURCES.get(c, c)} for c in checks],
        "sources_note": (f"It reads only these, and only what the account already lets {called()} read."
                         if checks else "It reads nothing in advance: it starts from the instructions alone."),
        "access": config.get("access"), "time_zone": zone,
        "limits": {"daily_runs": cap, "minutes": config.get("duration_minutes"),
                   "timeout_minutes": config.get("timeout_minutes"), "overlap": config.get("overlap"),
                   "reports": config.get("report_when")},
        "expires": ends or ("after its one run" if once else None),
        "expires_note": ("Ends " + ends if ends else
                         "Runs once." if once else "No end date: it keeps running until you pause or delete it."),
        "next_runs": shown["next"], "enabled": False,
        "note": "Nothing is saved or running yet. Turn the routine on yourself once this looks right.",
    }
