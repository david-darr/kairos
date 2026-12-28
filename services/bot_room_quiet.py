"""Room quiet, visible and internal posts, and what a held post leaves behind (2.4.0, Bots §4; host feature
`room_guard_split`, on by default).

- `visible_check(...)`: the post guard (services/bot_room_guard.py) for a message the room will show. An internal
  state change (a card moved, a review started: `visible=False`) never speaks into the room, so it is never limited,
  but every decision, allowed or refused, visible or internal, is kept in `room_guard_log` and can be read back.
- A visible post the guard refuses leaves its state in the owner's inbox (`leave_in_inbox`): what the bot was going to
  say, who, where and why it was held, as a report on the bot's inbox: one open report per room, bot and reason, with
  every held message in it. Nothing is posted by another channel.
- `measure(room_id)`: room silence (time since the last message anyone could see) is measured apart from stalled work
  (assignments in the room that have not moved), so a quiet room with live work is not read as a stuck one.
"""
import time
from typing import Optional

FEATURE = "room_guard_split"
STALL_SECONDS = 10 * 60
QUIET_SECONDS = 5 * 60
LOG_KEEP = 500
HELD_KEEP = 8      # different held messages one report shows whole; older ones are counted


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _table(conn) -> None:
    conn.execute("CREATE TABLE IF NOT EXISTS room_guard_log (id INTEGER PRIMARY KEY AUTOINCREMENT, room_id TEXT NOT NULL, "
                 "bot_id TEXT, at REAL NOT NULL, visible INTEGER NOT NULL, allowed INTEGER NOT NULL, reason TEXT, "
                 "label TEXT)")


def record(room_id: str, bot_id: Optional[str], visible: bool, allowed: bool, reason: str = "", label: str = "",
           *, now: Optional[float] = None) -> None:
    from core import bot_rooms_store as store
    now = time.time() if now is None else now
    with store.transaction() as conn:
        _table(conn)
        conn.execute("INSERT INTO room_guard_log(room_id,bot_id,at,visible,allowed,reason,label) VALUES(?,?,?,?,?,?,?)",
                     (room_id, bot_id, now, int(visible), int(allowed), reason, label[:200]))
        conn.execute("DELETE FROM room_guard_log WHERE room_id=? AND id NOT IN (SELECT id FROM room_guard_log WHERE room_id=? "
                     "ORDER BY id DESC LIMIT ?)", (room_id, room_id, LOG_KEEP))


def decisions(room_id: str, limit: int = 100) -> list[dict]:
    from core import bot_rooms_store as store
    with store.transaction() as conn:
        _table(conn)
        rows = conn.execute("SELECT * FROM room_guard_log WHERE room_id=? ORDER BY id DESC LIMIT ?", (room_id, limit)).fetchall()
    return [dict(r) | {"visible": bool(r["visible"]), "allowed": bool(r["allowed"])} for r in rows]


def check(room_id: str, bot_id: str, text: str, *, visible: bool = True, label: str = "", **kw):
    """The guard's verdict. Internal (visible=False) is allowed and recorded; visible goes through the guard, is recorded
    and, if refused, leaves its state in the inbox."""
    from services import bot_room_guard as guard
    now = kw.get("now") or time.time()
    if not visible:
        record(room_id, bot_id, False, True, "internal", label, now=now)
        return guard.Verdict(True)
    verdict = guard.check(room_id, bot_id, text, **kw)
    record(room_id, bot_id, True, bool(verdict), verdict.reason, label or text[:80], now=now)
    if not verdict:
        leave_in_inbox(room_id, bot_id, text, verdict)
    return verdict


def leave_in_inbox(room_id: str, bot_id: str, text: str, verdict) -> Optional[dict]:
    from core import bot_rooms_store as store
    from services import bot_attention
    from services.agent_service import agent_service
    room = store.get_room(room_id)
    if room is None or agent_service.get(bot_id) is None:
        return None
    title = f"Held back in {room['name']}: {verdict.reason}"
    words = (text or "")[:1500]

    def joined(item: dict) -> str:
        held = [words] + [w for w in item.get("held") or [] if w != words]
        item["held_times"] = int(item.get("held_times") or 1) + 1
        item["held_left_out"] = int(item.get("held_left_out") or 0) + len(held[HELD_KEEP:])
        item["held"] = held[:HELD_KEEP]
        body = f"{verdict.message}\n\nHeld back {item['held_times']} times. Last it was going to say:\n{words}"
        for earlier in item["held"][1:]:
            body += f"\n\nBefore that:\n{earlier}"
        left = item["held_left_out"]
        return body + (f"\n\nAnd {left} older {'message' if left == 1 else 'messages'}." if left else "")

    try:
        with bot_attention._RESPOND_LOCK:      # two held at once make one report, not two
            item = agent_service.add_item(bot_id, "report", title[:120], f"{verdict.message}\n\nIt was going to say:\n{words}",
                                          topic=f"room-held:{room_id}:{verdict.reason}", joined=joined)
            if "held" not in item:
                item["held"] = [words]
                agent_service._save_inbox()
        return item
    except Exception:
        return None


def measure(room_id: str, *, now: Optional[float] = None) -> dict:
    from core import bot_assignments, bot_rooms_store as store
    now = time.time() if now is None else now
    last_visible = last_person = None
    for thread in store.threads(room_id):
        for message in store.messages(room_id, thread["id"], limit=50):
            if message["role"] == "person":
                last_person = max(last_person or 0, message["created_at"])
            if message["role"] in ("person", "bot") and message["kind"] in ("text", "card", "goal"):
                last_visible = max(last_visible or 0, message["created_at"])
    stalled = []
    for node in bot_assignments.tree():
        if (node.get("requester") or {}).get("room_id") != room_id or node["status"] not in ("queued", "running", "waiting", "reviewing", "revising"):
            continue
        idle = now - float(node.get("updated_at") or now)
        if idle >= STALL_SECONDS:
            stalled.append({"assignment_id": node["id"], "assignee_bot_id": node["assignee_bot_id"],
                            "idle_seconds": int(idle), "state": node["status"]})
    silent = None if last_visible is None else max(0, int(now - last_visible))
    quiet = silent is not None and silent >= QUIET_SECONDS
    state = "stalled" if stalled else "quiet" if quiet else "active"
    return {"room_id": room_id, "silent_seconds": silent, "last_visible_at": last_visible, "last_person_at": last_person,
            "quiet": quiet, "stalled_work": stalled, "state": state}
