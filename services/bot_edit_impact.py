"""What editing a bot touches (2.4.0, individual bots; host feature `bot_edit_impact`, on by default).

`impact(bot_id, changes)` is read only: the field-by-field difference (the capability diff already used by the
profile editor, services/bot_profile_history.py semantics) and the jobs the change reaches: running or queued
assignments and cards, routines that run as the bot, and rooms the bot is in (with whether it leads them). Nothing is
changed.
"""
from typing import Optional

FEATURE = "bot_edit_impact"
WATCHED = ("name", "role", "soul", "section", "endpoint_id", "model_override", "model_effort", "approval_mode",
           "allowed_tools", "peers", "integration_ids", "chief", "outbound")
LIVE = ("queued", "running", "needs_input", "waiting", "resume", "reviewing", "revising")


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _diff(bot: dict, changes: dict) -> list[dict]:
    out = []
    for key in WATCHED:
        if key in changes and changes[key] != bot.get(key):
            out.append({"field": key, "before": bot.get(key), "after": changes[key]})
    return out


def impact(bot_id: str, changes: dict, owner: Optional[str] = None) -> dict:
    from core import bot_assignments, bot_rooms_store
    from services import bot_routines
    from services.agent_service import agent_service
    from services.task_service import task_service
    bot = agent_service.get(bot_id)
    if bot is None or (owner and bot.get("owner_user") not in (None, owner)):
        raise KeyError(bot_id)
    diff = _diff(bot, changes if isinstance(changes, dict) else {})
    jobs = [{"assignment_id": n["id"], "title": n.get("title") or n.get("done_when") or None, "state": n["status"],
             "root_id": n["root_id"], "room_id": (n.get("requester") or {}).get("room_id")}
            for n in bot_assignments.tree(bot_id=bot_id) if n["status"] in LIVE]
    routines = [{"id": t["id"], "name": t.get("name"), "enabled": bool(t.get("enabled"))}
                for t in task_service.list_tasks() if t.get("agent_id") == bot_id and bot_routines.is_routine(t)]
    rooms = []
    for room in bot_rooms_store.list_rooms(owner) if owner and hasattr(bot_rooms_store, "list_rooms") else []:
        if any(m["bot_id"] == bot_id for m in bot_rooms_store.members(room["id"])):
            lead = (room.get("default_responder") or {}).get("bot_id") == bot_id
            rooms.append({"id": room["id"], "name": room["name"], "lead": lead})
    return {"bot_id": bot_id, "changes": diff, "jobs": jobs, "routines": routines, "rooms": rooms,
            "affects_nothing": not (diff and (jobs or routines or rooms)),
            "needs_care": bool(diff) and any(d["field"] in ("endpoint_id", "model_override", "allowed_tools", "peers",
                                                          "integration_ids", "approval_mode", "outbound") for d in diff) and bool(jobs)}
