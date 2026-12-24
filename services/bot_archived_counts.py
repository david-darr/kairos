"""What each archived bot still holds (2.4.0, Bots pages; host feature `bots_archived_counts`, off by default): its
conversations, routines, rooms and memory entries, as counts, so the Archived page can say "12 conversations" before
a bot is restored or deleted. Read only; the owner's own bots only."""

FEATURE = "bots_archived_counts"


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def counts(owner: str) -> list[dict]:
    from core import bot_rooms_store
    from core.session_manager import session_manager
    from services import bot_routines
    from services.agent_service import agent_service
    from services.task_service import task_service
    sessions = session_manager.list_sessions(include_agents=True, owner_user=owner)
    tasks = task_service.list_tasks()
    rooms = bot_rooms_store.list_rooms(owner, include_archived=True)
    out = []
    for bot in agent_service.list_agents():
        if not bot.get("hidden") or bot.get("owner_user") not in (None, owner):
            continue
        bid = bot["id"]
        out.append({"bot_id": bid, "name": bot.get("name"), "archived_at": bot.get("archived_at"),
                    "conversations": sum(1 for s in sessions if s.get("agent_id") == bid and not s.get("room_id")),
                    "routines": sum(1 for t in tasks if t.get("agent_id") == bid and bot_routines.is_routine(t)),
                    "rooms": sum(1 for r in rooms if any(m["bot_id"] == bid for m in bot_rooms_store.members(r["id"])))})
    return out
