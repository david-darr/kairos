"""Removal revokes access at once, pending cards are checked again, Undo names what it restores (2.4.0, Bots §4;
host feature `removal_revokes_queued`, off by default).

- `on_removed(room_id, bot_id)`: called when a bot leaves a room. Its queued and waiting assignments from that room
  are cancelled (outcome `denied`), its Ready cards from them are blocked for the person with the reason, and a tool
  call it still makes for such a card is refused by `denial` (checked at the one permission gate, so in-flight work
  stops at its next call).
- `recheck_pending(bot_ids)`: after a bulk change to bots, each one's Ready delegated cards are put through the
  dispatch checks again; a card that no longer passes is blocked with what failed, never silently run.
- `undo_scopes(change)`: the fields (scopes) and bots a change's Undo would put back, and those it cannot (a bot that
  changed since), before the person presses it.
"""
from typing import Optional

FEATURE = "removal_revokes_queued"
QUEUED = ("queued", "waiting", "resume")


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _block(card: dict, reason: str, party: str = "person") -> None:
    from services.task_service import task_service
    card["blocker"] = {"kind": "access_revoked", "reason": reason, "party": {"kind": party}}
    task_service._comment(card, "error", reason, "jarvis")
    card["status"] = "blocked"
    card["claimed_until"] = None
    task_service._save_tasks()
    task_service._sync_handoff(card)


def on_removed(room_id: str, bot_id: str) -> dict:
    if not enabled():
        return {"cancelled": [], "blocked": []}
    from core import bot_assignments
    from services.task_service import task_service
    cancelled, blocked = [], []
    for node in bot_assignments.tree(bot_id=bot_id):
        if (node.get("requester") or {}).get("room_id") != room_id or node["status"] in bot_assignments.TERMINAL:
            continue
        card = task_service.get_task(node.get("card_id")) if node.get("card_id") else None
        if card and card.get("status") == "running":
            continue   # an in-flight run stops at its next tool call (denial)
        bot_assignments.cancel(node["id"], "denied")
        cancelled.append(node["id"])
        if card and card.get("status") != "running":
            _block(card, "This bot was removed from the room, so its queued work was stopped.")
            blocked.append(card["id"])
    return {"cancelled": cancelled, "blocked": blocked}


def denial(agent_id: Optional[str], card: Optional[dict]) -> Optional[str]:
    """For core/permissions.py: why a card's bot may no longer act (it left the room the work came from)."""
    if not agent_id or not enabled() or not card or card.get("agent_id") != agent_id:
        return None
    room_id = (card.get("requester") or {}).get("room_id")
    if not room_id:
        return None
    from core import bot_rooms_store
    if bot_rooms_store.member(room_id, agent_id) is None:
        return "This bot is no longer in the room this work came from, so it cannot act on it."
    return None


def recheck_pending(bot_ids) -> list[dict]:
    if not enabled():
        return []
    from core import bot_assignments
    from services import bot_team_dispatch
    from services.agent_service import agent_service
    from services.task_service import task_service
    out = []
    for card in list(task_service.list_tasks()):
        if card.get("schedule_kind") != "card" or card.get("agent_id") not in set(bot_ids) or card.get("status") != "ready":
            continue
        node = bot_assignments.get(card.get("assignment_id")) if card.get("assignment_id") else None
        bot = agent_service.get(card["agent_id"])
        if not node or not bot:
            continue
        try:
            bot_team_dispatch.check(node["requester"].get("bot_id"), bot, needs_tools=card.get("needs_tools") or (),
                                    room_id=(node["requester"] or {}).get("room_id"))
            reason = None
        except bot_team_dispatch.Refused as error:
            reason = str(error)
        denied = denial(card["agent_id"], card)
        reason = reason or denied
        if reason:
            _block(card, f"Checked again after a change: {reason}")
            out.append({"card_id": card["id"], "bot_id": card["agent_id"], "reason": reason})
    return out


def undo_scopes(change: dict) -> dict:
    """What Undo would restore for a change receipt, and what it cannot."""
    from services.agent_service import agent_service
    restores, blocked = [], []
    for op in change.get("ops") or []:
        if "after_revision" not in op:
            continue
        bot_id = op.get("created_bot_id") or op.get("bot_id")
        bot = agent_service.get(bot_id)
        name = (bot or {}).get("name") or bot_id
        if op.get("created_bot_id"):
            row = {"bot_id": bot_id, "name": name, "scopes": ["the bot itself (it was made by this change and is removed)"]}
        else:
            row = {"bot_id": bot_id, "name": name, "scopes": sorted((op.get("before") or {}).keys())}
        if bot is None or bot.get("revision", 0) != op["after_revision"]:
            blocked.append({**row, "why": "It changed after this change was applied."})
        else:
            restores.append(row)
    return {"change_id": change.get("id"), "state": change.get("state"), "restores": restores, "cannot_restore": blocked,
            "can_undo": bool(restores) and not blocked and change.get("state") in ("applied", "partial", "applying")}
