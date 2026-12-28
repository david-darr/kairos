"""Try a routine with sample inputs before its schedule is on (2.4.0, individual bots; host feature `routine_dry_run`,
on by default).

A dry run calls no model and acts on nothing. It builds the exact prompt the routine would send, with the sample
inputs put in where the instructions have `{name}` slots, and lists what it needs (its bot, model, connectors, an
inbox) with what is missing, using the same access check as turning the routine on (services/routine_access.py). The
result is kept on the routine. With the feature on, a routine whose instructions have `{name}` slots needs a dry run that
found no problem before its schedule turns on; editing what it does makes the earlier one stale, pausing it does not. One
with nothing to fill in turns on as before, from any device: what it cannot reach is checked and shown on its own.
"""
import hashlib
import json
import re
import time
from typing import Optional

FEATURE = "routine_dry_run"
SLOT = re.compile(r"\{([a-zA-Z_][a-zA-Z0-9_]{0,30})\}")
MAX_SAMPLES = 20
MAX_VALUE = 2000


class DryRunRequired(ValueError):
    pass


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def slots(prompt: str) -> list[str]:
    return list(dict.fromkeys(SLOT.findall(prompt or "")))


def _what_it_does(task: dict) -> str:
    """A mark for everything a try depends on: the routine without its switch, its times and its history."""
    from services import bot_routines
    config = {k: v for k, v in bot_routines.config_of(task).items() if k not in ("enabled", "schedule", "name")}
    text = json.dumps([task.get("agent_id"), config], sort_keys=True, default=str)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def dry_run(task: dict, samples: Optional[dict] = None, *, now: Optional[float] = None) -> dict:
    from services import bot_routines, routine_access
    now = time.time() if now is None else now
    samples = samples if isinstance(samples, dict) else {}
    if len(samples) > MAX_SAMPLES or any(not isinstance(k, str) or not isinstance(v, (str, int, float))
                                         or len(str(v)) > MAX_VALUE for k, v in samples.items()):
        raise ValueError("Give up to 20 short sample values.")
    prompt = task.get("prompt") or ""
    wanted = slots(prompt)
    missing = [name for name in wanted if name not in samples]
    filled = SLOT.sub(lambda m: str(samples.get(m.group(1), m.group(0))), prompt)
    access = routine_access.check(task)
    problems = list(access["problems"])
    for name in missing:
        problems.append({"what": f"a sample for {{{name}}}", "why": "The instructions use it and no sample was given.",
                         "fix": "Add a sample value and try again.", "fix_kind": "input", "target": name})
    config = bot_routines.config_of(task)
    result = {"revision": bot_routines.revision_of(task), "at": now, "ok": not problems, "problems": problems,
              "checked": access["passed"], "prompt": filled[:6000], "slots": wanted, "model_called": False,
              "schedule": config.get("schedule")}
    routine = task.setdefault("routine", {})
    routine.setdefault("status", {})["dry_run"] = {
        **{k: result[k] for k in ("revision", "at", "ok")}, "of": _what_it_does(task)}
    from services.task_service import task_service
    task_service._save_tasks()
    return result


def last(task: dict) -> Optional[dict]:
    return ((task.get("routine") or {}).get("status") or {}).get("dry_run")


def require_before_enable(task: dict, changes: dict) -> None:
    """Called when a change would turn the schedule on. Raises DryRunRequired with what to do."""
    if not enabled() or not task.get("id") or changes.get("enabled") is not True or task.get("enabled"):
        return
    blanks = slots(task.get("prompt") or "")
    if not blanks:
        return
    seen = last(task)
    if not seen or seen.get("of") != _what_it_does(task) or not seen.get("ok"):
        names = ", ".join(f"{{{name}}}" for name in blanks[:4])
        raise DryRunRequired(f"This routine has blanks to fill in ({names}). Open it in Kairos on your computer and press "
                             "Try with samples first. Its schedule turns on once nothing is missing.")
