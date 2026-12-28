"""A bot's compact profile and its outward switches (2.4.0, individual bots; host features `bot_profile_v2` and
`bot_outward_switches`).

`card(bot_id)` reads, never writes: role, model, the last result a reviewer accepted (title, a short excerpt, when,
who accepted it), the current task, decisions waiting for the person, this month's spend and the three outward
switches. Spend is this calendar month's list-price equivalent from the usage records; where a run has no price the
card says the figure is a floor.

The switches themselves, what each one holds and how they start are in services/bot_outward.py.
"""
import time
from typing import Optional

PROFILE = "bot_profile_v2"


def profile_on() -> bool:
    from core import host_features
    return host_features.enabled(PROFILE)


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
    from services import bot_outward
    from services.agent_service import agent_service
    now = time.time() if now is None else now
    bot = agent_service.get(bot_id)
    if bot is None or (owner and bot.get("owner_user") not in (None, owner)):
        raise KeyError(bot_id)
    outward = bot_outward.read(bot_id, owner)["switches"]
    current = next((n for n in bot_assignments.tree(bot_id=bot_id, status="running")), None)
    waiting = [n for n in bot_assignments.tree(bot_id=bot_id) if n["status"] in ("needs_input", "reviewing")]
    return {"bot_id": bot_id, "name": bot.get("name"), "role": bot.get("role") or "", "section": bot.get("section"),
            "model": bot.get("model_override") or bot.get("endpoint_id"), 
            "voice": {"id": bot.get("voice_id") or None},   # None: the default voice, which can be heard too
            "last_verified": _last_verified(bot_id),
            "current_task": {"assignment_id": current["id"], "title": current.get("title") or current.get("done_when")} if current else None,
            "pending_decisions": len(waiting),
            "spend_this_month": _spend(bot_id, owner, now),
            "outward": {key: {"label": label, "on": outward[key]} for key, label in bot_outward.LABELS.items()},
            "outward_enforced": bot_outward.on()}
