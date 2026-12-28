"""What was made, changed or deleted from a messaging channel's own chat, for the person to look through.

For a Discord bot or connector whose chat may hold other people's messages (`was_open`). Who asked for what was not kept;
the record of the chat's turns names each thing. `made_from` only reads, and reaches back as far as Kairos keeps the steps of
its turns. `first_start` runs once for each such bot or connector and pauses its repeating tasks once, and `notice` is what
the Inbox then says about them.
"""
import logging
import re
import time
from typing import Optional

from core import session_manager_store as store

# What each tool answers when it did something (core/tool_registry.py, core/bot_maker_tools.py, core/chat_family_tools.py).
_ID = r"(?P<id>[0-9A-Za-z_-]{4,64})"
_ANSWERS = tuple((kind, did, re.compile(pattern)) for kind, did, pattern in (
    ("note", "made", rf"Created note {_ID}: (?P<title>[^\n]*)"),
    ("task", "made", rf"Created task {_ID}: (?P<title>[^\n]*)"),
    ("event", "made", rf"Created event {_ID}: (?P<title>[^\n]*)"),
    ("bot", "made", rf"Made the bot (?P<title>[^\n]*?) \(id {_ID}\)"),
    ("chat", "made", rf"Started the chat \"(?P<title>[^\n]*?)\" \(id {_ID}\)"),
    ("note", "changed", rf"Updated note {_ID}"), ("task", "changed", rf"Updated task {_ID}"), ("event", "changed", rf"Updated event {_ID}"),
    ("note", "deleted", rf"Deleted note {_ID}"), ("task", "deleted", rf"Deleted task {_ID}"), ("event", "deleted", rf"Deleted event {_ID}"),
))
_WORDS = re.compile(r"(?:create|update|delete)_(?:note|task|event)|create_bot|start_chat")
LIMIT = 200
LINKS = 12
NOTICE = "notice:channels-"
# On a task that `first_start` has dealt with: PAUSED, or KEPT as it was. It is saved with the task, so one that the person
# turns on again is never paused a second time.
PAUSE, PAUSED, KEPT = "channel_pause", "paused", "kept"

logger = logging.getLogger(__name__)


def _titles() -> dict:
    """{(kind, id): its name now} for what is still there."""
    from core.session_manager import session_manager
    from services.agent_service import agent_service
    from services.calendar_service import calendar_service
    from services.notes_service import notes_service
    from services.task_service import task_service

    def event(item_id):
        try:
            return calendar_service.get_event(item_id)
        except Exception:
            return None
    return {"note": lambda i: (notes_service.get_note(i) or {}).get("text"), "task": lambda i: (task_service.get_task(i) or {}).get("name"),
            "event": lambda i: (event(i) or {}).get("title"), "bot": lambda i: (agent_service.get(i) or {}).get("name"),
            "chat": lambda i: (session_manager.get_session(i) or {}).get("title")}


def _chats(channel_key: str) -> list[str]:
    """Its chats that others may have written in. A connector's conversation named after an allowed sender is a direct one:
    only that sender ever wrote there."""
    from core.connectors import store as connectors
    record = connectors.get_record(channel_key.removeprefix("conn:")) if channel_key.startswith("conn:") else None
    return store.channel_chats(channel_key, tuple((record or {}).get("allowed_senders") or ()))


def made_from(channel_key: str, limit: Optional[int] = LIMIT) -> list[dict]:
    """[{kind, did, id, title, at, still_there}], newest first (limit=None: all of them).
    `channel_key` is "discord:<bot>" or "conn:<connector>"."""
    found = []
    for event in store.tool_results(_chats(channel_key)):
        # A command line sign-in runs a tool through its shell, so its name may be in the call and not in `name`.
        if not _WORDS.search(f"{event['name']} {event['call']}"):
            continue
        for kind, did, pattern in _ANSWERS:
            for match in pattern.finditer(event["detail"]):
                parts = match.groupdict()
                found.append({"kind": kind, "did": did, "id": parts["id"], "title": (parts.get("title") or "")[:200], "at": event["at"]})
    look_up, names = _titles(), {}
    for item in found:
        key = (item["kind"], item["id"])
        if key not in names:
            names[key] = look_up[item["kind"]](item["id"])
        item["still_there"] = names[key] is not None
        item["title"] = str(item["title"] or names[key] or "")[:200]
    return sorted(found, key=lambda item: -item["at"])[:limit]


def places() -> list[dict]:
    """This account's bots and connectors whose chat may hold other people's messages: {key, id, name, nobody_named,
    at and tasks: when the first start dealt with it and the scheduled tasks it found, changed: the tasks made elsewhere
    that were changed from its chat (None: not looked up yet, as in 2.3.5), again: when those were found later}."""
    from core import discord_bots_store as bots
    from core.connectors import store as connectors
    found = [{"key": f"discord:{b['id']}", "id": b["id"], "name": b["name"], "nobody_named": not b.get("allowed_user_id"),
              "at": b.get("settled_at"), "tasks": b.get("settled_tasks") or [],
              "changed": b.get("settled_changed"), "again": b.get("settled_again") or 0, "settle": bots.set_settled}
             for b in bots.records() if b.get("was_open") and bots.mine(b)]
    return found + [{"key": f"conn:{r['id']}", "id": r["id"], "name": r["name"], "nobody_named": False,
                     "at": r.get("settled_at"), "tasks": r.get("settled_tasks") or [],
                     "changed": r.get("settled_changed"), "again": r.get("settled_again") or 0, "settle": connectors.set_settled}
                    for r in connectors.list_records() if r.get("was_open") and connectors.mine(r)]


def still_running(place: dict) -> tuple[list[str], list[str]]:
    """The scheduled tasks that will run again: those made from this place's old chats, and those made elsewhere that were
    changed from there before the first start dealt with it."""
    from services.task_service import task_service
    chats = set(_chats(place["key"]))
    items = [item for item in made_from(place["key"], limit=None) if item["kind"] == "task"]
    made = {item["id"] for item in items if item["did"] == "made"}
    made |= {task["id"] for task in task_service.list_tasks() if task.get("origin_session_id") in chats}
    changed = {item["id"] for item in items if item["did"] == "changed" and item["at"] <= (place["at"] or item["at"])} - made
    on = [task["id"] for task in task_service.list_tasks() if _on(task) and task.get("schedule_kind") != "card"]
    return [ident for ident in on if ident in made], [ident for ident in on if ident in changed]


def _on(task: dict) -> bool:
    """access_paused: off because it cannot reach something, and turned on by itself later (services/routine_access.py)."""
    return bool(task.get("enabled") or task.get("access_paused"))


def first_start() -> None:
    """Once for each such bot or connector, before anything listens or runs: its old chats are marked as holding outside
    text (deleted ones too: they can be restored), its repeating tasks are paused, and the Inbox starts to show `notice`.
    Never raises; a place that failed is tried again at the next start."""
    from core import accounts
    try:
        for account in accounts.all_accounts():
            with accounts.as_account(account):
                for place in places():
                    try:
                        if not place["at"]:
                            _settle(place)
                        _pause(place["tasks"], place["at"])
                        named = place["again"] or place["at"]
                        if place["changed"] is None:   # an earlier version dealt with it: said now, in an item that shows again
                            place["changed"], named = still_running(place)[1], None
                            place["settle"](place["id"], settled_changed=place["changed"],
                                            **({"settled_again": time.time()} if place["changed"] else {}))
                        _pause(place["changed"], named)
                    except Exception:
                        logger.exception("channels: the first start could not look through the old chats of %s", place["name"])
    except Exception:
        logger.exception("channels: the first start could not read the channels")


def _settle(place: dict) -> None:
    from core.channels.guest_chat import MARK
    for chat in _chats(place["key"]):
        store.update_document(chat, lambda doc: doc.get("untrusted_context") or doc.update(untrusted_context=MARK), include_trashed=True)
    place["tasks"], place["changed"] = still_running(place)
    place["settle"](place["id"], settled_at=time.time(), settled_tasks=place["tasks"], settled_changed=place["changed"])


def _pause(tasks: list[str], named: Optional[float]) -> None:
    """Those of these tasks that repeat and are still on are turned off, once each. `named`: when a notice first named them,
    None for only now. If the person has opened or filed that notice, what is on now is on by their choice."""
    from services.task_service import task_service
    waiting = [task for task in map(task_service.get_task, tasks) if task and PAUSE not in task]
    if not waiting:
        return
    looked = named is not None and _looked(named)
    for task in waiting:
        if looked or not _on(task) or _one_time(task):   # a one-time task held past its time could not be turned on again
            task[PAUSE] = KEPT
            task_service.update_task(task["id"])
        else:
            task[PAUSE] = PAUSED   # before the change, so that both are saved in one write
            task.pop("access_paused", None)
            try:
                task_service.update_task(task["id"], enabled=False)
            except Exception:
                if task.get("enabled"):   # not turned off: tried again at the next start
                    del task[PAUSE]
                raise


def _one_time(task: dict) -> bool:
    return (((task.get("routine") or {}).get("schedule") or {}).get("kind") or task.get("schedule_kind")) == "once"


def _looked(named: float) -> bool:
    """The person has opened or filed a notice from then or later (its id holds the time of the newest thing in it)."""
    from core import bot_attention_store
    from services.bot_attention import legacy_owner
    stamps = (ident.removeprefix(NOTICE) for ident, pref in bot_attention_store.inbox_preferences(legacy_owner()).items()
              if ident.startswith(NOTICE) and (pref["read"] or pref["done"]))
    return any(stamp.isdigit() and int(stamp) >= int(named * 1000) for stamp in stamps)


def notice() -> Optional[dict]:
    """The one Inbox item about all of them: what changed, what to do, and links to each place and each running task."""
    from services.task_service import task_service
    told = [place for place in places() if place["at"]]
    if not told:
        return None
    names = ", ".join(place["name"] for place in told)
    unnamed = [place["name"] for place in told if place["nobody_named"]]
    found = {task_id for place in told for task_id in place["tasks"]}
    listed = [task for task in task_service.list_tasks() if task["id"] in found] if found else []
    paused = [task for task in listed if task.get(PAUSE) == PAUSED and not _on(task)]
    tasks = [task for task in listed if task.get(PAUSE) != PAUSED and task.get("enabled")]
    other = {task_id for place in told for task_id in place["changed"] or []} - found
    changed = [task for task in task_service.list_tasks() if task["id"] in other] if other else []
    held = [task for task in changed if task.get(PAUSE) == PAUSED and not _on(task)]
    still = [task for task in changed if task.get(PAUSE) != PAUSED and _on(task)]
    lines = [f"Other people could write to {names} in the same chat as you. They now get plain answers only, in a chat of their "
             "own, and you start a new chat there. The old one is still in Chats."]
    if unnamed:
        lines.append(f"{', '.join(unnamed)} does not know which Discord user you are, so you get plain answers there too. Open it "
                     "below and add your Discord user ID.")
    if paused:
        one = len(paused) == 1
        lines.append(f"{len(paused)} scheduled task{' ' if one else 's '}made from there {'is' if one else 'are'} paused. Kairos did not keep "
                     f"who asked for {'it' if one else 'them'}: open each one below, and turn it on again if it is yours, or delete it.")
    if tasks:
        lines.append(f"{len(tasks)} scheduled task{'s' if len(tasks) > 1 else ''} made from there still run{'' if len(tasks) > 1 else 's'}. "
                     "Kairos did not keep who asked for them: open each one below, and turn off or delete what you don't recognise.")
    if held:
        one = len(held) == 1
        lines.append(f"{len(held)} scheduled task{' ' if one else 's '}made elsewhere {'was' if one else 'were'} changed from there and "
                     f"{'is' if one else 'are'} paused. Open {'it' if one else 'each one'} below and look at its instructions before you turn it on again.")
    if still:
        one = len(still) == 1
        lines.append(f"{len(still)} scheduled task{' ' if one else 's '}made elsewhere {'was' if one else 'were'} changed from there and "
                     f"{'is' if one else 'are'} still on. Open {'it' if one else 'each one'} below and look at what it does.")
    lines.append("The page of each channel lists what else was made from its chat. Nothing was deleted"
                 + ("." if any(task.get(PAUSE) == PAUSED for task in listed + changed) else " or turned off for you."))
    links = [{"label": f"{word}: {task['name']}"[:80], "target": {"tab": "tasks", "taskId": task["id"]}}
             for word, rows in (("Task", paused), ("Changed task", held + still), ("Task", tasks)) for task in rows]
    # Every paused or changed task is named, however many there are; the ones that still run fill what is left.
    links = links[:max(LINKS, len(paused) + len(held + still))] + ([{"label": "All automations", "target": {"tab": "tasks", "taskId": "all"}}] if len(links) > LINKS else [])
    links += [{"label": f"Open {place['name']}"[:80], "target": {"tab": "settings", "section": "channels", "channel": place["id"]}}
              for place in told]
    # Named after the newest place: one that a later start adds shows even when the person has filed the item before.
    return {"id": f"{NOTICE}{int(max(max(place['at'], place['again']) for place in told) * 1000)}", "title": "Look through what was made from your channels", "body": "\n\n".join(lines),
            "created_at": min(place["at"] for place in told), "links": links}
