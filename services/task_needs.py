"""A task says which tools it needs; a missing one fails the run and alerts (2.4.0 field runs, field report item 24; host
feature `task_declared_tools`).

Before: a scheduled task whose connector had been removed, signed out or switched off ran anyway and came back with
"nothing found", which looked like a good run. Now the owner lists what the task needs (`needs`, up to 20 names, set by
the owner's own edit only). Before each run, every name is looked for, with no model and no network call:

- a Kairos tool name (send_email) is there while it is registered;
- a connector added in Kairos is there while it exists, is on, and its last check was not down or signed out;
- a Claude connector the owner named on the task (`allowed_connectors`) is there while it is named.

Anything else is missing. The run does not start: its record is FAILED and names what is missing (never "nothing new"),
the owner is told once per set per day (services/field_alerts.py), and the schedule goes on, so the next run looks again.
"""
from __future__ import annotations

import hashlib
import logging
import time
from typing import Optional

logger = logging.getLogger(__name__)

FEATURE = "task_declared_tools"
MAX_NEEDS = 20


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def clean(names) -> list[str]:
    if not isinstance(names, list) or len(names) > MAX_NEEDS or not all(
            isinstance(n, str) and 0 < len(n.strip()) <= 80 for n in names):
        raise ValueError(f"needs is a list of up to {MAX_NEEDS} tool or connector names")
    return list(dict.fromkeys(n.strip() for n in names))


def missing(task: dict) -> list[dict]:
    """[{name, why}] for each need that cannot be found now."""
    from core import integrations, tool_registry
    from core.brain import connector_key
    from services import routine_access
    out = []
    servers = [item for item in integrations._load().values() if item.get("kind") == "mcp_server"]
    given = {connector_key(n) for n in (task.get("allowed_connectors") or [])}
    for name in task.get("needs") or []:
        key = connector_key(name)
        if name in tool_registry._REGISTRY:
            continue
        server = next((s for s in servers if connector_key(s.get("name") or "") == key), None)
        if server is not None:
            found = routine_access._server_problems(server, integrations)
            if found:
                out.append({"name": name, "why": found[0]["why"]})
            continue
        if key and key in given:
            continue
        out.append({"name": name, "why": "it is not a tool, a connector added in Kairos, or a connector named on this task"})
    return out


def before_run(task: dict, source: str = "manual") -> Optional[str]:
    """None to run. Otherwise the failure the run record carries; the owner is told once a day for that set."""
    if not enabled() or not task.get("needs"):
        return None
    found = missing(task)
    if not found:
        return None
    reason = ("Failed: it needs " + "; ".join(f"{m['name']} ({m['why']})" for m in found)[:600]
              + ", which is not available. Nothing was checked or done.")
    from services import routine_access
    # A one-time task's or routine's run, or an event's: no next run makes up for it.
    kept = routine_access.keep(task, source) or routine_access.waits_as_retry(task, source)
    if kept:
        reason += " It runs once when that is fixed."
    digest = hashlib.sha256(repr(sorted(m["name"] for m in found)).encode()).hexdigest()[:12]
    from services import field_alerts
    field_alerts.tell_owner_soon(
        f"needs:{task['id']}:{digest}:{time.strftime('%Y-%m-%d')}",
        f"Kairos: \"{str(task.get('name'))[:80]}\" could not run because it needs " + ", ".join(m["name"] for m in found)[:200]
        + ". It counts as failed, not as nothing new. Fix the connector, and "
        + ("it runs by itself." if kept else "then use Run now." if routine_access._time_used(task) else "the next run goes ahead."))
    return reason
