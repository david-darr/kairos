"""What was made, changed or deleted from a messaging channel's own chat, for the person to look through.

For a Discord bot or connector whose chat may hold other people's messages (`was_open`). Who asked for what was not kept;
the record of the chat's turns names each thing. `made_from` only reads, and reaches back as far as Kairos keeps the steps of
its turns. `first_start` runs once for each such bot or connector, and `notice` is what the Inbox then says about them.
"""
import logging
import re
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


def made_from(channel_key: str) -> list[dict]:
    """[{kind, did, id, title, at, still_there}], newest first. `channel_key` is "discord:<bot>" or "conn:<connector>"."""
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
    return sorted(found, key=lambda item: -item["at"])[:LIMIT]


def places() -> list[dict]:
    """This account's bots and connectors whose chat may hold other people's messages: {key, id, name, nobody_named,
    at and tasks: when the first start dealt with it and the scheduled tasks it found}."""
    from core import discord_bots_store as bots
    from core.connectors import store as connectors
    found = [{"key": f"discord:{b['id']}", "id": b["id"], "name": b["name"], "nobody_named": not b.get("allowed_user_id"),
              "at": b.get("settled_at"), "tasks": b.get("settled_tasks") or [], "settle": bots.set_settled}
             for b in bots.records() if b.get("was_open") and bots.mine(b)]
    return found + [{"key": f"conn:{r['id']}", "id": r["id"], "name": r["name"], "nobody_named": False,
                     "at": r.get("settled_at"), "tasks": r.get("settled_tasks") or [], "settle": connectors.set_settled}
                    for r in connectors.list_records() if r.get("was_open") and connectors.mine(r)]


def still_running(place: dict) -> list[dict]:
    """The scheduled tasks made from this place's old chats that will run again."""
    from services.task_service import task_service
    chats = set(_chats(place["key"]))
    made = {item["id"] for item in made_from(place["key"]) if item["kind"] == "task" and item["did"] == "made"}
    return [task for task in task_service.list_tasks() if task.get("enabled") and task.get("schedule_kind") != "card"
            and (task.get("origin_session_id") in chats or task["id"] in made)]


def first_start() -> None:
    """Once for each such bot or connector, before anything listens or runs: its old chats are marked as holding outside
    text (deleted ones too: they can be restored), and the Inbox starts to show `notice`. Never raises; a place that failed
    is tried again at the next start."""
    from core import accounts
    try:
        for account in accounts.all_accounts():
            with accounts.as_account(account):
                for place in places():
                    try:
                        if not place["at"]:
                            _settle(place)
                    except Exception:
                        logger.exception("channels: the first start could not look through the old chats of %s", place["name"])
    except Exception:
        logger.exception("channels: the first start could not read the channels")


def _settle(place: dict) -> None:
    from core.channels.guest_chat import MARK
    for chat in _chats(place["key"]):
        store.update_document(chat, lambda doc: doc.get("untrusted_context") or doc.update(untrusted_context=MARK), include_trashed=True)
    running = [task["id"] for task in still_running(place)]
    # To pause them here as well: for task_id in running: task_service.update_task(task_id, enabled=False)
    place["settle"](place["id"], running)


def notice() -> Optional[dict]:
    """The one Inbox item about all of them: what changed, what to do, and links to each place and each running task."""
    from services.task_service import task_service
    told = [place for place in places() if place["at"]]
    if not told:
        return None
    names = ", ".join(place["name"] for place in told)
    unnamed = [place["name"] for place in told if place["nobody_named"]]
    found = {task_id for place in told for task_id in place["tasks"]}
    tasks = {task["id"]: task for task in task_service.list_tasks() if task["id"] in found and task.get("enabled")} if found else {}
    lines = [f"Other people could write to {names} in the same chat as you. They now get plain answers only, in a chat of their "
             "own, and you start a new chat there. The old one is still in Chats."]
    if unnamed:
        lines.append(f"{', '.join(unnamed)} does not know which Discord user you are, so you get plain answers there too. Open it "
                     "below and add your Discord user ID.")
    if tasks:
        lines.append(f"{len(tasks)} scheduled task{'s' if len(tasks) > 1 else ''} made from there still run{'' if len(tasks) > 1 else 's'}. "
                     "Kairos did not keep who asked for them: open each one below, and turn off or delete what you don't recognise.")
    lines.append("The page of each channel lists what else was made from its chat. Nothing was deleted or turned off for you.")
    links = [{"label": f"Task: {task['name']}"[:80], "target": {"tab": "tasks", "taskId": task["id"]}} for task in tasks.values()]
    links = links[:LINKS] + ([{"label": "All automations", "target": {"tab": "tasks", "taskId": "all"}}] if len(links) > LINKS else [])
    links += [{"label": f"Open {place['name']}"[:80], "target": {"tab": "settings", "section": "channels", "channel": place["id"]}}
              for place in told]
    # Named after the newest place: one that a later start adds shows even when the person has filed the item before.
    return {"id": f"notice:channels-{int(max(place['at'] for place in told) * 1000)}", "title": "Look through what was made from your channels", "body": "\n\n".join(lines),
            "created_at": min(place["at"] for place in told), "links": links}
