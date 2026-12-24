"""What a scheduled task or routine cannot reach, said when it is turned on, and an alert when it loses access later
(2.4.0, a user's field report; host feature `routine_access_check`).

Before: a routine was turned on whatever it depended on, and when a connector signed out or a bot was paused, it kept
starting, failing the same way, and telling nobody.

`problems(task)` lists what the work depends on and cannot reach now, from records Kairos already keeps (no model, no
network call): the bot it runs as (there and allowed to run), the model connection it names, the connectors it was
given (there, on, signed in, answering, an address this account may reach), and an inbox a mail check can read.

- Turned on (a routine's patch or create, a task's PATCH with enabled): the list is kept on the task as
  `access_check` and returned with it, so the person sees at once what it cannot reach. With problems it is not
  switched on (the design's switch springs back): it stays off and `access_paused`, and turns itself back on once
  they are fixed (`check_again`, the person's Check again, or `sweep_paused` from the scheduler's tick). Each problem
  names its fix (`fix_kind` sign_in with the connector's id, or settings), and `passed` names what was fine
  (design: Designs/Field reports/spec.md, section 4).
- Before each run: with problems, the run does not start. The first time (or when the problems change) the owner is
  told once (services/field_alerts.py) and the routine is paused, so a blocked run is not repeated every hour. Turning
  it on again checks again.
"""
from __future__ import annotations

import hashlib
import json
import logging
import time
from typing import Optional

logger = logging.getLogger(__name__)

FEATURE = "routine_access_check"


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


SWEEP_SECONDS = 600
_last_sweep: dict[str, float] = {}


def _problem(what: str, why: str, fix: str, fix_kind: str = "settings", target: Optional[str] = None) -> dict:
    return {"what": what, "why": why, "fix": fix, "fix_kind": fix_kind, **({"target": target} if target else {})}


def problems(task: dict) -> list[dict]:
    return check(task)["problems"]


def check(task: dict) -> dict:
    """{"problems": [...], "passed": [names of what was checked and fine]}."""
    out: list[dict] = []
    passed: list[str] = []
    from core import integrations, model_endpoints, task_scope
    from services.agent_service import agent_service
    agent_id = task.get("agent_id")
    agent = agent_service.get(agent_id) if agent_id else None
    if agent_id and agent is None:
        out.append(_problem("its bot", "The bot it runs as was removed.", "Delete this routine or move it to another bot."))
    elif agent is not None:
        try:
            allowed, refusal = agent_service.can_run(agent_id)
        except Exception:  # noqa: BLE001 - unknown: not guessed
            allowed, refusal = True, None
        if not allowed:
            out.append(_problem(f"{agent.get('name') or 'its bot'}", str(refusal or "The bot may not run now."),
                                "Turn the bot on, or raise its limits on its page."))
        else:
            passed.append(str(agent.get("name") or "its bot")[:80])
    endpoint_id = (agent or {}).get("endpoint_id") or task.get("endpoint_id")
    if endpoint_id and model_endpoints.get_endpoint(endpoint_id) is None:
        out.append(_problem("its model", "The model connection it runs on was removed.", "Pick another model for it."))
    elif endpoint_id:
        passed.append("its model")
    servers = {item["id"]: item for item in integrations._load().values() if item.get("kind") == "mcp_server"}
    wanted = [i for i in ((agent or {}).get("integration_ids") or []) if isinstance(i, str)]
    named = {str(n).strip().lower() for n in (task.get("allowed_connectors") or []) if str(n).strip()}
    for item in servers.values():
        if item["id"] in wanted or item.get("name", "").strip().lower() in named:
            found = _server_problems(item, integrations)
            out.extend(found)
            if not found:
                passed.append(str(item.get("name") or "a connector")[:80])
    for missing in [i for i in wanted if i not in servers]:
        out.append(_problem("a connector", f"A connector it was given ({missing[:12]}) was removed.",
                            "Choose its connectors again."))
    checks = ((task.get("routine") or {}).get("checks")) or []
    if "mail" in checks:
        from core import email_read
        owner = task_scope.owner_for(task)
        try:
            readable = email_read.readable_accounts(owner) if owner else []
        except Exception:  # noqa: BLE001
            readable = []
        if not readable:
            out.append(_problem("your inbox", "Its mail check has no inbox Kairos may read.",
                                "Connect an inbox and turn on 'Let Kairos read this inbox' in Settings > Email.", "allow"))
        else:
            passed.append("your inbox")
    return {"problems": out, "passed": passed}


def _server_problems(item: dict, integrations) -> list[dict]:
    name, ident = str(item.get("name") or "a connector")[:80], item.get("id")
    if not item.get("enabled", True):
        return [_problem(name, "This connector is turned off.", "Turn it on in Settings > Connectors.", "allow",
                         ident)]
    try:
        if not integrations.reachable(item):
            return [_problem(name, "This account may not reach its address.", "Ask an administrator.")]
    except Exception:  # noqa: BLE001
        pass
    if item.get("auth") == "oauth" and not (item.get("oauth") or {}).get("tokens"):
        return [_problem(name, "It is not signed in.", "Sign in to it in Settings > Connectors.", "sign_in", ident)]
    state = (item.get("status") or {}).get("state")
    if state == "signed_out":
        return [_problem(name, "Its sign-in ran out.", "Sign in to it again in Settings > Connectors.", "sign_in",
                         ident)]
    if state == "down":
        return [_problem(name, "It did not answer at its last check.", "Check it in Settings > Connectors.")]
    return []


def _digest(found: list[dict]) -> str:
    return hashlib.sha256(json.dumps(found, sort_keys=True).encode()).hexdigest()[:16]


def _record(task: dict) -> dict:
    result = check(task)
    task["access_check"] = {"checked_at": time.time(), "ok": not result["problems"], **result}
    return task["access_check"]


def on_enable(task_id: str) -> Optional[dict]:
    """The task was turned on: check it. With problems it goes back off and waits paused for them to be fixed.
    None when the feature is off."""
    if not enabled():
        return None
    from services.task_service import task_service
    task = task_service._tasks.get(task_id)
    if task is None or not task.get("enabled"):
        return None
    found = _record(task)
    if found["ok"]:
        task.pop("access_paused", None)
    else:
        task["enabled"] = False
        task["access_paused"] = True
    task_service._save_tasks()
    return task["access_check"]


def check_again(task_id: str) -> Optional[dict]:
    """The person's Check again (or the sweep): a paused task whose problems are fixed turns back on.
    Returns the check with `turned_on`; None when off or unknown."""
    if not enabled():
        return None
    from services.task_service import task_service
    task = task_service._tasks.get(task_id)
    if task is None:
        return None
    result = _record(task)
    turned_on = bool(result["ok"] and task.get("access_paused"))
    if turned_on:
        task["enabled"] = True
        task.pop("access_paused", None)
    task_service._save_tasks()
    return {**result, "turned_on": turned_on}


def sweep_due(account_id: str, now: Optional[float] = None) -> bool:
    now = time.time() if now is None else now
    if not enabled() or now - _last_sweep.get(account_id, 0) < SWEEP_SECONDS:
        return False
    _last_sweep[account_id] = now
    return True


def sweep_paused() -> list[str]:
    """Paused tasks whose problems are fixed turn back on, and their owner is told once. Returns their ids."""
    from services import field_alerts
    from services.task_service import task_service
    back = []
    for task_id, task in list(task_service._tasks.items()):
        if not task.get("access_paused"):
            continue
        try:
            result = check_again(task_id)
        except Exception:  # noqa: BLE001 - one routine's check never stops the others
            logger.exception("access check of %s failed", task_id)
            continue
        if result and result["turned_on"]:
            back.append(task_id)
            field_alerts.tell_owner_soon(f"access-back:{task_id}:{int(result['checked_at'])}",
                                         f"\"{str(task.get('name'))[:80]}\" is on again: it can reach what it needs.",
                                         level="info")
    return back


def before_run(task: dict) -> Optional[str]:
    """None to run. Otherwise why it did not: the routine is paused and its owner told once per set of problems."""
    if not enabled():
        return None
    found = problems(task)
    if not found:
        return None
    from services.task_service import task_service
    stored = task_service._tasks.get(task["id"])
    reason = "Not run: it cannot reach " + "; ".join(f"{p['what']} ({p['why']})" for p in found)[:600]
    if stored is not None:
        _record(stored)
        stored["enabled"] = False
        stored["access_paused"] = True
        routine = stored.get("routine")
        if isinstance(routine, dict):
            routine.setdefault("status", {}).pop("queued", None)
        task_service._save_tasks()
    from services import field_alerts
    fixes = " ".join(dict.fromkeys(p["fix"] for p in found))
    field_alerts.tell_owner_soon(f"access:{task['id']}:{_digest(found)}",
                                 f"Kairos paused \"{str(task.get('name'))[:80]}\": it cannot reach "
                                 + ", ".join(p["what"] for p in found)[:200] + f". {fixes} Then turn it on again.")
    return reason
