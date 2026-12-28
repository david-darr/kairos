"""Chief authority follows team membership, never peer reach."""
import threading

from fastapi import HTTPException
from services import bot_departments as teams

_fallback = None
_lock = threading.RLock()
_turns = {}
LIMITS = {"create_bot": 4, "create_room": 4, "open_thread": 5}


INCIDENT_ACTIONS = ("read_incidents", "retry_thread")   # all a fallback chief may do about a bot with no team chief


def register_fallback(fn):
    global _fallback
    if fn is not None and not callable(fn):
        raise TypeError("fallback must be callable")
    _fallback = fn


def front_desk_fallback(bot_id):
    """Kip (the front desk bot, builtin "front_desk") as the chief of a bot with no team chief (phase-4 decision 8).
    The person's own Kip only, and only while it is on: a disabled or missing Kip leaves the incident with the person."""
    bot = teams.service().get(bot_id)
    if not bot or bot.get("builtin") == "front_desk":
        return None
    for kip in teams.service().list_agents():
        if (kip.get("builtin") == "front_desk" and kip.get("enabled", True) is not False and
                teams.owner(kip) == teams.owner(bot)):
            return kip["id"]
    return None


def is_fallback(bot_id):
    """True for the bot standing in as chief for bots that have none (Kip, once the fallback is registered)."""
    bot = teams.service().get(bot_id)
    return bool(_fallback and bot and bot.get("builtin") == "front_desk" and bot.get("enabled", True) is not False)


def chief_for(bot_id, *, fallback=True):
    team = teams.team_of(bot_id)
    chief_id = team.get("chief_bot_id") if team else None
    if chief_id and chief_id != bot_id:
        return chief_id
    if fallback and _fallback:
        candidate = _fallback(bot_id)
        candidate = candidate.get("id") if isinstance(candidate, dict) else candidate
        bot, chief = teams.service().get(bot_id), teams.service().get(candidate)
        if chief and bot and candidate != bot_id and teams.owner(chief) == teams.owner(bot):
            return candidate
    return None


def managed(chief_id):
    return [d for d in teams.list() if d.get("chief_bot_id") == chief_id]


def authorize(chief_id, action, target):
    chief = teams.service().get(chief_id)
    owned = managed(chief_id)
    if chief and not owned and action in INCIDENT_ACTIONS and is_fallback(chief_id):
        # Reading and retrying a failed conversation, for a bot that has no chief of its own. Nothing else.
        target = target.get("bot_id") if isinstance(target, dict) else target
        bot = teams.service().get(target)
        if bot and chief_for(target) == chief_id and teams.owner(bot) == teams.owner(chief):
            return True
        raise HTTPException(403, "That is outside the chief's teams")
    if not chief or not owned:
        raise HTTPException(403, "Only a team chief can do that")
    ids = {d["id"] for d in owned}
    ids.update(i for d in owned for i in d.get("also_manages", []))
    if isinstance(target, dict):
        target = target.get("bot_id") or target.get("department_id") or target.get("id")
    bot = teams.service().get(target)
    team = teams.team_of(target) if bot else None
    target_id = team["id"] if team else target
    if target_id not in ids or (bot and teams.owner(bot) != teams.owner(chief)):
        raise HTTPException(403, "That is outside the chief's teams")
    # Re-read also-managed teams to ensure stale/deleted/foreign IDs grant nothing.
    teams.get(target_id, teams.owner(chief))
    return True


def reserve(chief_id, turn_id, action, count=1):
    if action not in LIMITS or not turn_id or type(count) is not int or count < 1:
        raise HTTPException(400, "A trusted turn is required")
    with _lock:
        key = (chief_id, turn_id)
        current = _turns.setdefault(key, {})
        if current.get(action, 0) + count > LIMITS[action]:
            raise HTTPException(409, "The chief reached this turn's limit")
        current[action] = current.get(action, 0) + count
        while len(_turns) > 2048:
            del _turns[next(iter(_turns))]


def effective_level(bot_id, session_id=None):
    bot = teams.service().get(bot_id) or {}
    mode = bot.get("approval_mode", "ask")
    if session_id:
        from core.session_manager import session_manager
        session = session_manager.get_session(session_id) or {}
        if session.get("agent_id") != bot_id:
            raise HTTPException(404, "Conversation not found")
        mode = (session.get("thread") or {}).get("approval_mode") or mode
    return mode if mode in ("ask", "edits", "auto", "full", "custom") else "ask"


CHIEF_TOOLS = (
    "Your tools:",
    "- list_peers and coordinate_bots (mode work, consult or notify): hand clear work to a teammate, then end your turn. "
    "assignment_status shows how earlier handoffs went: reviewing (you are checking the result), revising (sent back "
    "with notes, up to 2 rounds) or escalated (the person decides); escalated and completed are final.",
    "- read_incidents, retry_thread(incident_id), close_thread(thread_id): a teammate's conversation failed, stalled or "
    "could not start. Retry it when the last message is safe to send again (at most twice an hour). Otherwise hand the "
    "work to another teammate, or tell the person plainly what they need to fix.",
    "- propose_team_setup, propose_bot_deletion, list_team_setup: changes to the team are proposals the person approves "
    "(they apply at once, with Undo, only at Full and only in a turn that read nothing from outside).",
    "- create_room and manage_room: rooms inside your teams. You stay a member.",
    "- schedule_routine and manage_routine: recurring team goals.",
    "- propose_team_memory and search_team_memory: facts the whole team should keep. A proposal waits for the person, "
    "who decides; it is never kept at once, at any level.",
    "You never widen anyone's access and never answer an approval for the person. An escalation asks you to inform the "
    "person, nothing more.")

FALLBACK_TOOLS = (
    "Bots that have no team chief send you their incidents (a failed, stalled or unable-to-start conversation), in the "
    "thread \"Team incidents\". Use read_incidents and retry_thread(incident_id) when the last message is safe to send "
    "again, hand the work to another bot with list_peers and coordinate_bots, or tell the person plainly what they need "
    "to fix. You never widen anyone's access and never answer an approval for the person.")


def _line(text, limit):
    return " ".join(str(text or "").split())[:limit]


def prompt(bot_id):
    owned = managed(bot_id)
    if not owned:
        if is_fallback(bot_id):
            return "You are the fallback chief of staff.\n" + FALLBACK_TOOLS
        return ""
    # One pass over the registry, not an authorize() per bot. Who is free right now is not pinned here: it would change
    # on every turn and resend the whole resource block. list_peers is live.
    chief = teams.service().get(bot_id)
    user = teams.owner(chief)
    ids = {d["id"] for d in owned}
    ids.update(i for d in owned for i in d.get("also_manages", []))
    names = {d["name"].strip().casefold() for d in teams.list(user) if d["id"] in ids}
    scoped = [{"id": b["id"], "name": _line(b["name"], 80), "role": _line(b.get("role"), 120),
               "team": _line(b.get("section"), 60)}
              for b in teams.service().list_agents()
              if not b.get("hidden") and b["id"] != bot_id and teams.owner(b) == user and
              (b.get("section") or "").strip().casefold() in names]
    import json
    from core.untrusted import wrap_untrusted
    names = ", ".join(_line(d["name"], 60) for d in owned)
    more = f"\n({len(scoped) - 40} more: list_peers shows them.)" if len(scoped) > 40 else ""
    return (f"You are the Chief of Staff of {names}. Delegate clear work, then end your turn. Handle incidents by "
            "retrying safe work, handing it on, or telling the person what to fix. Use proposals for team changes.\n"
            + "\n".join(CHIEF_TOOLS) + "\nYour roster (list_peers shows who is free right now):\n"
            + wrap_untrusted("team roster", json.dumps(scoped[:40], ensure_ascii=False)) + more)
