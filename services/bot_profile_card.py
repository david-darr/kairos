"""A bot's compact profile and its outward switches (2.4.0, individual bots; host features `bot_profile_v2` and
`bot_outward_switches`, both off by default).

`card(bot_id)` reads, never writes: role, model, the last result a reviewer accepted (title, a short excerpt, when,
who accepted it), the current task, decisions waiting for the person, this month's spend and the three outward
switches. Spend is this calendar month's list-price equivalent from the usage records; where a run has no price the
card says the figure is a floor.

The switches are Post publicly, Spend money and Delete for good. With `bot_outward_switches` on they default to off;
a tool that falls in a switch's group is refused for that bot at the one permission gate (`outward_denial`, called
from core/permissions.py) until the person turns the switch on. Turning one on is the person's change, through
`set_switches`, and is a revision of the bot record (no model, no tool can reach it).
"""
import re
import time
from typing import Optional

PROFILE = "bot_profile_v2"
SWITCHES = "bot_outward_switches"
KEYS = ("post", "spend", "delete")
GROUPS = {
    "post": re.compile(r"(^|_)(send|publish|post|tweet|share|reply)(_|$)|post_to_room", re.I),
    "spend": re.compile(r"(^|_)(pay|payment|purchase|buy|charge|transfer|order)(_|$)|pay_invoice", re.I),
    "delete": re.compile(r"(^|_)(delete|remove|trash|erase|destroy|purge)(_|$)", re.I),
}
LABELS = {"post": "Post publicly", "spend": "Spend money", "delete": "Delete for good"}


def profile_on() -> bool:
    from core import host_features
    return host_features.enabled(PROFILE)


def switches_on() -> bool:
    from core import host_features
    return host_features.enabled(SWITCHES)


def switches(bot: dict) -> dict:
    stored = bot.get("outward_switches") if isinstance(bot.get("outward_switches"), dict) else {}
    return {key: bool(stored.get(key, False)) for key in KEYS}


def group_of(tool: str) -> Optional[str]:
    for key in KEYS:
        if GROUPS[key].search(tool or ""):
            return key
    return None


def outward_denial(agent_id: Optional[str], tool: str) -> Optional[str]:
    if not agent_id or not switches_on():
        return None
    group = group_of(tool)
    if group is None:
        return None
    from services.agent_service import agent_service
    bot = agent_service.get(agent_id)
    if bot is None or switches(bot)[group]:
        return None
    return f"{LABELS[group]} is off for this bot. The person can turn it on in its profile."


def set_switches(bot_id: str, changes: dict, owner: Optional[str] = None) -> dict:
    if not switches_on():
        raise ValueError("Outward switches are not available on this Kairos.")
    if not isinstance(changes, dict) or not changes or set(changes) - set(KEYS) or any(not isinstance(v, bool) for v in changes.values()):
        raise ValueError("Choose post, spend or delete, each on or off.")
    from services.agent_service import agent_service
    bot = agent_service.get(bot_id)
    if bot is None or (owner and bot.get("owner_user") not in (None, owner)):
        raise KeyError(bot_id)

    def apply(record):
        record["outward_switches"] = {**switches(record), **changes}
    agent_service.mutate_bot(bot_id, apply)
    return switches(agent_service.get(bot_id))


def _last_verified(bot_id: str) -> Optional[dict]:
    from core import bot_assignments
    best = None
    for node in bot_assignments.tree(bot_id=bot_id):
        if node["status"] != "completed" or node.get("outcome") != "done":
            continue
        accepted = (node.get("review") or {}).get("state") == "accepted"
        if not accepted and (node.get("requester") or {}).get("kind") == "bot":
            continue
        if best is None or (node.get("updated_at") or 0) > (best.get("updated_at") or 0):
            best = node
    if best is None:
        return None
    reviewer = (best.get("requester") or {}).get("bot_id")
    return {"assignment_id": best["id"], "title": best.get("title") or best.get("done_when") or None,
            "excerpt": (best.get("result") or "")[:300], "at": best.get("updated_at"),
            "verified_by": "reviewer" if (best.get("review") or {}).get("state") == "accepted" else "person",
            "reviewer_bot_id": reviewer if (best.get("review") or {}).get("state") == "accepted" else None}


def _spend(bot_id: str, owner: Optional[str], now: float) -> dict:
    from services import bot_usage
    import datetime as dt
    start = dt.datetime.fromtimestamp(now).replace(day=1, hour=0, minute=0, second=0, microsecond=0).timestamp()
    items = list(bot_usage.rows(start, now + 1, bot_id, owner))
    total = bot_usage.totals(items)
    return {"cost_usd": total["cost_usd"], "runs": total["runs"], "floor": total["unknown_cost_runs"] > 0,
            "note": "List-price equivalent, not billed"}


def card(bot_id: str, owner: Optional[str] = None, *, now: Optional[float] = None) -> dict:
    if not profile_on():
        raise ValueError("The profile card is not available on this Kairos.")
    from core import bot_assignments
    from services.agent_service import agent_service
    now = time.time() if now is None else now
    bot = agent_service.get(bot_id)
    if bot is None or (owner and bot.get("owner_user") not in (None, owner)):
        raise KeyError(bot_id)
    current = next((n for n in bot_assignments.tree(bot_id=bot_id, status="running")), None)
    waiting = [n for n in bot_assignments.tree(bot_id=bot_id) if n["status"] in ("needs_input", "reviewing")]
    return {"bot_id": bot_id, "name": bot.get("name"), "role": bot.get("role") or "", "section": bot.get("section"),
            "model": bot.get("model_override") or bot.get("endpoint_id"), "voice": (bot.get("voice") or None),
            "last_verified": _last_verified(bot_id),
            "current_task": {"assignment_id": current["id"], "title": current.get("title") or current.get("done_when")} if current else None,
            "pending_decisions": len(waiting),
            "spend_this_month": _spend(bot_id, owner, now),
            "outward": {key: {"label": LABELS[key], "on": switches(bot)[key]} for key in KEYS},
            "outward_enforced": switches_on()}
