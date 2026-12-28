"""Grant connectors to scheduled tasks and bots from chat, with one card only the owner can press (2.4.0 field runs,
field report items 47 and 48; host feature `connector_grants_from_chat`).

`request_connector_grant` (core/tool_registry.py) only PROPOSES. Item 47 is one task's connectors; item 48 is several
tasks at once (at most MAX_TASKS). It saves a batch with each task's connectors as they are now and puts ONE card in the
conversation. Nothing changes until the signed-in owner presses Apply (POST /api/connector-grants/{id}/apply, a desktop
route): then each task goes through `task_service.update_task(..., as_person=True)`, the same check as the task's own
screen, and a task that changed meanwhile or no longer qualifies is left alone with its own reason. Undo puts back what
Apply wrote while a task still holds it.

A BOT's grant is the same card (its routines use the bot's own access, so one entry covers them). It names apps this
Kairos has connected and a level, read (the default) or write, and is saved through `bot_grants.save`, the Access page's
own check. Account picks and blocks stay as they are, and a
block still wins. Where a bot loses something by it (an old open record that has to be written down), the card says so.

With host feature `connector_grants_on_phone` the owner may also answer the card in the iPhone app on their own paired
phone (/api/phone/connector-grants, routes/connector_grant_routes.py): the same functions, checks and Undo as here, and the
card then says which device answered (`answered_on`, `undone_on`).

What it can never be: a removal, a grant for a built-in bot such as Kip, or a grant asked for by a bot, an email, a web
page or an unattended run (the tool refuses a turn that read outside content, any bot's chat, any task run, a helper).
A connector name is one line of up to 80 characters; a task or bot takes up to 20.
"""
from __future__ import annotations

import threading
import time
import uuid
from typing import Optional

from core import accounts
from core.atomic_io import read_json, write_json_atomic

FEATURE = "connector_grants_from_chat"
PHONE_FEATURE = "connector_grants_on_phone"
MAX_TASKS = 20
MAX_CONNECTORS = 20
KEEP = 100
_LOCK = threading.Lock()


class Refused(ValueError):
    """Shown to the model as-is after "Not prepared: "."""


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def on_phone() -> bool:
    from core import host_features
    return enabled() and host_features.enabled(PHONE_FEATURE)


def _file() -> str:
    return accounts.path("connector_grants.json")


def _load() -> list[dict]:
    return [r for r in read_json(_file(), []) if isinstance(r, dict)]


def _save(rows: list[dict]) -> None:
    write_json_atomic(_file(), rows[-KEEP:])


def get(batch_id: str) -> Optional[dict]:
    return next((r for r in _load() if r.get("id") == batch_id), None)


def _name_list(value) -> list[str]:
    if not isinstance(value, list) or not 1 <= len(value) <= MAX_CONNECTORS or not all(
            isinstance(n, str) and 0 < len(n.strip()) <= 80 and not any(c in n for c in "\r\n\x00") for n in value):
        raise Refused(f"connectors is a list of 1 to {MAX_CONNECTORS} connector names, one line each.")
    return list(dict.fromkeys(n.strip() for n in value))


# -- bots ----------------------------------------------------------------------------------------------------------------

_LEVELS = ("read", "write")
_ACCESS = ("connector_scopes", "integration_ids", "connector_tools")


def _bot_scope(bot_id: str, owner: Optional[str], is_admin: bool):
    from services import bot_grants
    return bot_grants.Scope(bot_id, owner, is_admin)


def _reads(app: dict, tool: dict) -> bool:
    """A reading tool, or one that reads or writes by its action (Google, Microsoft): there the app's level is the limit."""
    from core import bot_tool_catalog as catalog
    return tool["effect"] == catalog.READ or _by_action(app, tool["name"])


def _by_action(app: dict, name: str) -> bool:
    from core import bot_tool_catalog as catalog
    return app["kind"] == "native" and bool(catalog.READ_ACTIONS.get(name))


def _on(app: dict, tool: dict) -> bool:
    """Usable now. bot_grants.effective() asks about an action called list, which some of these tools do not have, so one
    that is only held to reading there still counts."""
    return tool["state"] == "on" or (tool.get("code") == "read_only" and _by_action(app, tool["name"]))


def _wanted_tools(app: dict, level: str) -> list[str]:
    return sorted(t["name"] for t in app["tools"] if t["available"] and (level == "write" or _reads(app, t)))


def _named(app: dict, grants: dict) -> set[str]:
    """The opt-in tools (Google, Microsoft) this bot's record names. Only a named one works in an unattended run."""
    held = ((grants["connector_tools"] or {}).get(app["id"]) or {}).get("tools")
    return set(held) if isinstance(held, list) else set()


def _missing(app: dict, grants: dict, level: str) -> bool:
    """Whether the app has a tool of this level the bot cannot use everywhere it works. An opt-in tool that answers in an
    admin's chat still counts as missing until it is named: the bot's routines cannot use it."""
    wanted, named = set(_wanted_tools(app, level)), _named(app, grants)
    return any(t["name"] in wanted and (not _on(app, t) or (t.get("opt_in") and t["name"] not in named))
               for t in app["tools"])


def _widen(access: dict, app_ids: list[str], level: str) -> tuple[dict, list[str]]:
    """The bot's access fields with these apps added at this level, and what the card must say besides. `access` is
    bot_grants.effective(). Nothing is given that the card does not name: where an old record's open access has to be
    written down (see below), an opt-in tool of another app is left out and said, never passed on to routines."""
    apps = {a["id"]: a for a in access["apps"]}
    grants = access["grants"]
    scopes = dict(grants["connector_scopes"] or {})
    ids = None if grants["integration_ids"] is None else list(grants["integration_ids"])
    tools = None if grants["connector_tools"] is None else dict(grants["connector_tools"])
    notes, was_open = [], tools is None
    if tools is None and any(t.get("opt_in") for i in app_ids for t in apps[i]["tools"]):
        # Naming an opt-in tool needs an explicit record, and an explicit record allows only what it names. So what the
        # bot reaches today is written down first.
        tools = {}
        for app in access["apps"]:
            if app["id"] in app_ids or app["scope"] == "off":
                continue
            if app["kind"] == "mcp" and not app["available"] and not app.get("rea") and (ids is None or app["id"] in ids):
                raise Refused(f"{app['name']} is not answering just now, and saving this bot's access would drop it. "
                              "Reconnect it in Settings, or choose this bot's connectors on its Access page.")
            on = [t["name"] for t in app["tools"] if t["state"] == "on" and not t.get("opt_in")]
            if any(t["state"] == "on" and t.get("opt_in") for t in app["tools"]):
                notes.append(f"{app['name']} is not included, so this bot stops using it in your chats too")
            if on:
                tools[app["id"]] = {"tools": "*" if len(on) == len(app["tools"]) else on}
                scopes.setdefault(app["id"], "write")
    for app_id in app_ids:
        app, had = apps[app_id], scopes.get(app_id)
        if app.get("rea") and ids is None:
            raise Refused(f"{app['name']} is chosen on the bot's own Access page.")
        # A server can be limited under its name as well as its id (bot_grants._scope_level).
        if app["kind"] == "mcp" and scopes.get(app["name"]) == "off":
            scopes.pop(app["name"])
        on = {t["name"] for t in app["tools"] if t["state"] == "on"}
        if tools is None:
            # An old record has no tool list: the level alone says how far the bot goes in this app.
            scopes[app_id] = "write" if level == "write" or (on and app["scope"] in (None, "write")) else "read"
        else:
            held = tools.get(app_id) or {}
            listed = held.get("tools") or []
            if listed == "*":
                listed = [t["name"] for t in app["tools"] if t["available"] and not t.get("opt_in")]
            adds = set(_wanted_tools(app, level)) - set(listed)
            scopes[app_id] = "write" if level == "write" or (had == "write" and not was_open) else "read"
            if level == "read" and scopes[app_id] == "write" and any(_by_action(app, n) for n in adds):
                raise Refused(f"this bot may already change things in {app['name']}, so the rest of it cannot be added as "
                              "read only. Ask for write, or choose it on the bot's Access page.")
            tools[app_id] = {**held, "tools": sorted({*listed, *adds})}
            if scopes[app_id] == "read" and any(t["name"] in on and not (_reads(app, t) and not _by_action(app, t["name"]))
                                                for t in app["tools"]):
                if had != "read":
                    notes.append(f"{app['name']} becomes read only, in your chats with this bot too")
        if app["kind"] == "mcp" and ids is not None and app_id not in ids:
            ids.append(app_id)
    return {"connector_scopes": scopes, "integration_ids": ids, "connector_tools": tools}, notes


def _plan_bot(grant: dict, owner: str, is_admin: bool) -> dict:
    from services import bot_grants, bot_manage
    from services.agent_service import agent_service
    try:
        bot = bot_manage._find(grant.get("bot"), agent_service.list_agents())
    except bot_manage.Refused as problem:
        raise Refused(str(problem)) from None
    if bot.get("builtin"):
        raise Refused(f"{bot['name']} is built in, so its access is chosen on its own page.")
    level = grant.get("level", "read")
    if level not in _LEVELS:
        raise Refused("level is read or write.")
    access = bot_grants.effective(_bot_scope(bot["id"], owner, is_admin))
    chosen = []
    for name in _name_list(grant.get("connectors")):
        found = [a for a in access["apps"] if a["id"] == name] or \
            [a for a in access["apps"] if a["name"].casefold() == name.casefold()]
        if len(found) != 1:
            ready = ", ".join(sorted(a["name"] for a in access["apps"] if a["available"])) or "none"
            raise Refused(f"{'more than one connector' if found else 'no connector'} called {name!r}. Connected here: {ready}.")
        app = found[0]
        if not app["available"]:
            raise Refused(f"{app['name']} cannot be used yet. {app['unavailable'] or ''}".strip())
        if not _wanted_tools(app, level):
            raise Refused(f"{app['name']} has nothing this bot could {'use' if level == 'write' else 'only read with; ask for write'}.")
        if app["id"] not in [a["id"] for a in chosen]:
            chosen.append(app)
    new = [a for a in chosen if _missing(a, access["grants"], level)]
    if not new:
        raise Refused(f"{bot['name']} already may use {', '.join(a['name'] for a in chosen)}.")
    _after, notes = _widen(access, [a["id"] for a in new], level)  # refuse now, not at the press
    return {"kind": "bot", "bot_id": bot["id"], "name": bot["name"], "level": level, "app_ids": [a["id"] for a in new],
            "added": [a["name"] for a in new], "before": [], "notes": notes,
            "was": {k: access["grants"][k] for k in _ACCESS}}


def _apply_bot(item: dict, user: str) -> str:
    from core.auth import auth_manager
    from services import bot_grants
    from services.agent_service import agent_service
    if agent_service.get(item["bot_id"]) is None:
        return "the bot was removed"
    scope = _bot_scope(item["bot_id"], user, auth_manager.is_admin(user))
    access = bot_grants.effective(scope)
    if {k: access["grants"][k] for k in _ACCESS} != item["was"]:
        return "its access changed since, so it was left alone"
    fields, notes = _widen(access, item["app_ids"], item["level"])
    if notes != item["notes"]:
        return "what is connected changed since, so ask again"
    after = bot_grants.save(scope, fields, access["revision"])
    item["became"] = {k: after["grants"][k] for k in _ACCESS}
    blocked = [a["name"] for a in after["apps"] if a["id"] in item["app_ids"] and not any(_on(a, t) for t in a["tools"])]
    return f"allowed, but {', '.join(blocked)} is still blocked by this bot's own tool choices" if blocked else "done"


def _undo_bot(item: dict, user: str) -> str:
    from core.auth import auth_manager
    from services import bot_grants
    from services.agent_service import agent_service
    if agent_service.get(item["bot_id"]) is None:
        return "the bot was removed"
    scope = _bot_scope(item["bot_id"], user, auth_manager.is_admin(user))
    access = bot_grants.effective(scope)
    if {k: access["grants"][k] for k in _ACCESS} != item["became"]:
        return "changed again since, so Undo left it alone"
    bot_grants.save(scope, item["was"], access["revision"])
    return "undone"


def plan(grants, *, session_id: str, owner: str, is_admin: bool) -> dict:
    """Check the proposed grants and save the batch in its preview state."""
    from services.task_service import task_service
    if not isinstance(grants, list) or not 1 <= len(grants) <= MAX_TASKS:
        raise Refused(f"grants is a list of 1 to {MAX_TASKS} entries, one per task or bot.")
    tasks = [t for t in task_service.list_tasks() if task_service.visible_to(t, owner, is_admin)]
    items, seen = [], set()
    for grant in grants:
        if isinstance(grant, dict) and "bot" in grant:
            if set(grant) - {"bot", "connectors", "level"}:
                raise Refused("a bot's grant is {bot, connectors, level}.")
            item = _plan_bot(grant, owner, is_admin)
            if item["bot_id"] in seen:
                raise Refused(f"{item['name']} is in this request twice. Put its connectors in one entry.")
            seen.add(item["bot_id"])
            items.append(item)
            continue
        if not isinstance(grant, dict) or set(grant) - {"task", "connectors"}:
            raise Refused("each grant is {task, connectors} or {bot, connectors, level}.")
        ref = grant.get("task")
        found = [t for t in tasks if t["id"] == ref] or [t for t in tasks if str(t.get("name") or "").casefold() == str(ref or "").strip().casefold()]
        if len(found) != 1:
            raise Refused(f"{'more than one task' if found else 'no task'} called {ref!r}. Use the task's id from list_tasks.")
        task = found[0]
        if task.get("agent_id") or task.get("schedule_kind") == "card" or task.get("builtin_action"):
            raise Refused(f"{task['name']} is not a plain scheduled task. A bot's routine uses the bot's own access: name the bot instead.")
        if task["id"] in seen:
            raise Refused(f"{task['name']} is in this request twice. Put its connectors in one entry.")
        seen.add(task["id"])
        names = _name_list(grant.get("connectors"))
        before = list(task.get("allowed_connectors") or [])
        added = [n for n in names if n not in before]
        if not added:
            raise Refused(f"{task['name']} already may use {', '.join(names)}.")
        if len(before) + len(added) > MAX_CONNECTORS:
            raise Refused(f"{task['name']} would pass {MAX_CONNECTORS} connectors.")
        items.append({"task_id": task["id"], "name": task["name"], "before": before, "added": added})
    batch = {"id": uuid.uuid4().hex[:12], "session_id": session_id, "owner": owner, "items": items,
             "state": "preview", "created_at": time.time()}
    with _LOCK:
        _save(_load() + [batch])
    return batch


def counted(batch: dict) -> str:
    bots = sum(i.get("kind") == "bot" for i in batch["items"])
    tasks = len(batch["items"]) - bots
    return " and ".join(f"{n} {word}{'' if n == 1 else 's'}" for n, word in ((bots, "bot"), (tasks, "task")) if n)


def card_of(batch: dict) -> dict:
    return {"batch_id": batch["id"], "count": len(batch["items"])}


def view(batch: dict) -> dict:
    return {"id": batch["id"], "state": batch["state"], "created_at": batch["created_at"],
            **{key: batch[key] for key in ("answered_on", "undone_on") if batch.get(key)},
            "items": [{"kind": i.get("kind", "task"), "task_id": i.get("task_id"), "bot_id": i.get("bot_id"), "name": i["name"],
                       "before": i["before"], "added": i["added"], "level": i.get("level"), "notes": i.get("notes") or [], "result": i.get("result")}
                      for i in batch["items"]]}


def _mine(batch_id: str, user: str) -> dict:
    batch = get(batch_id)
    if batch is None or batch.get("owner") != user:
        raise KeyError("grants not found")
    return batch


def _update(batch: dict) -> None:
    with _LOCK:
        rows = _load()
        for index, row in enumerate(rows):
            if row.get("id") == batch["id"]:
                rows[index] = batch
        _save(rows)


def apply(batch_id: str, user: str, device: str = "") -> dict:
    """The owner's press: each task's connectors are widened through task_service's own check. `device`: where it was
    pressed, in words for the card, worked out by the route from the sign-in."""
    from services.task_service import task_service
    batch = _mine(batch_id, user)
    if batch["state"] != "preview":
        raise ValueError("These grants were already answered.")
    for item in batch["items"]:
        if item.get("kind") == "bot":
            try:
                item["result"] = _apply_bot(item, user)
            except Exception as error:  # noqa: BLE001 - one refusal never stops the rest
                item["result"] = str(error)[:160]
            continue
        task = task_service.get_task(item["task_id"])
        if task is None:
            item["result"] = "the task was removed"
            continue
        now = list(task.get("allowed_connectors") or [])
        if now != item["before"]:
            item["result"] = "its connectors changed since, so it was left alone"
            continue
        try:
            task_service.update_task(item["task_id"], as_person=True, allowed_connectors=[*now, *item["added"]])
            item["result"] = "done"
        except Exception as error:  # noqa: BLE001 - one refusal never stops the rest
            item["result"] = str(error)[:160]
    batch.update(state="applied", applied_at=time.time(), answered_on=device)
    _update(batch)
    return view(batch)


def cancel(batch_id: str, user: str, device: str = "") -> dict:
    batch = _mine(batch_id, user)
    if batch["state"] != "preview":
        raise ValueError("These grants were already answered.")
    batch.update(state="cancelled", answered_on=device)
    _update(batch)
    return view(batch)


def undo(batch_id: str, user: str, device: str = "") -> dict:
    from services.task_service import task_service
    batch = _mine(batch_id, user)
    if batch["state"] != "applied":
        raise ValueError("There is nothing to undo.")
    for item in batch["items"]:
        if item.get("kind") == "bot":
            if item.get("became") is not None:
                try:
                    item["result"] = _undo_bot(item, user)
                except Exception as error:  # noqa: BLE001
                    item["result"] = str(error)[:160]
            continue
        if item.get("result") != "done":
            continue
        task = task_service.get_task(item["task_id"])
        if task is None:
            item["result"] = "the task was removed"
        elif list(task.get("allowed_connectors") or []) != [*item["before"], *item["added"]]:
            item["result"] = "changed again since, so Undo left it alone"
        else:
            task_service.update_task(item["task_id"], as_person=True, allowed_connectors=item["before"])
            item["result"] = "undone"
    batch.update(state="undone", undone_at=time.time(), undone_on=device)
    _update(batch)
    return view(batch)
