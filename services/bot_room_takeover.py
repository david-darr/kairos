"""A private takeover pauses the room's other bot actions (2.4.0, Bots §4; host feature `room_private_takeover`,
off by default).

The person takes a room's work over privately (they are working on it themselves, from any device). Every member that
is not already on hold is held with the marker `takeover` (existing holds, services/bot_room_holds.py: a running turn
is interrupted and addressed messages are kept for later), the room's queued and waiting assignments are noted, and
`active()` tells the post guard and the card board to leave the room alone. Handing back releases exactly the members
the takeover held, so a bot the person held earlier stays held. State is in each member's own record, so a restart
keeps it.
"""
import time
from typing import Optional

FEATURE = "room_private_takeover"
MARK = "takeover"


class Refused(ValueError):
    pass


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def active(room_id: str) -> bool:
    if not enabled():
        return False
    from core import bot_rooms_store as store
    return any((m.get("state") or {}).get(MARK) for m in store.members(room_id))


def start(room_id: str, owner: str, *, now: Optional[float] = None) -> dict:
    if not enabled():
        raise Refused("Taking over is not available on this Kairos.")
    from core import bot_rooms_store as store
    from services import bot_room_events as feed, bot_room_holds as holds, bot_rooms as rooms
    rooms.get(room_id, owner)
    now = time.time() if now is None else now
    held = []
    for member in store.members(room_id):
        state = dict(member.get("state") or {})
        if state.get(MARK):
            continue
        if holds.hold(room_id, member["bot_id"], owner, interrupt=True):
            state = dict((store.member(room_id, member["bot_id"]) or {}).get("state") or {})
            state[MARK] = now
            store.update_member(room_id, member["bot_id"], state=state)
            held.append(member["bot_id"])
    feed.publish("room.takeover", room_id, {"active": True, "held": held}, owner)
    return {"active": True, "held": held, "at": now}


def end(room_id: str, owner: str) -> dict:
    if not enabled():
        raise Refused("Taking over is not available on this Kairos.")
    from core import bot_rooms_store as store
    from services import bot_room_events as feed, bot_room_holds as holds, bot_rooms as rooms
    rooms.get(room_id, owner)
    released = []
    for member in store.members(room_id):
        state = dict(member.get("state") or {})
        if state.pop(MARK, None) is None:
            continue
        store.update_member(room_id, member["bot_id"], state=state)
        holds.release(room_id, member["bot_id"], owner)
        released.append(member["bot_id"])
    feed.publish("room.takeover", room_id, {"active": False, "released": released}, owner)
    return {"active": False, "released": released}


def status(room_id: str) -> dict:
    from core import bot_rooms_store as store
    marks = {m["bot_id"]: (m.get("state") or {}).get(MARK) for m in store.members(room_id)}
    held = [b for b, at in marks.items() if at]
    return {"active": bool(held) and enabled(), "held_by_takeover": held,
            "since": min((marks[b] for b in held), default=None)}
