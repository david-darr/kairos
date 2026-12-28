"""Managing bots from chat: archive and edit older bots, several in one request, with a preview card and Undo (2.4.0
field runs, field report item 28; host feature `bot_manage_from_chat`).

`manage_bots` (core/bot_maker_tools.py, Kairos's own chat and Kip) only PROPOSES. It checks every change, saves the batch
with each bot's values as they are now, and puts one card in the conversation. Nothing changes until the signed-in
person presses Apply on that card (POST /api/bot-manage/{id}/apply): a model, an email or a page cannot press it.
After Apply the card offers Undo, which puts each field back only while the bot still holds what Apply wrote, so a
later edit by the person is never erased.

What can be in a batch: archive or unarchive a bot; edit its name, job (role), standing instructions or intro; put it on
another of the person's model connections. Never access, approval level, grants, connectors or routines: asking for one of
those is refused by name (connectors have their own card, services/connector_grants.py). Kip and
other built-in bots are not touched. Up to MAX_ITEMS changes a batch.

The hourly cap on bots made from chats is the owner's to set (`cap_per_hour`, 1 to 50, default 5): only through the
route, never from a tool.
"""
from __future__ import annotations

import logging
import threading
import time
import uuid
from typing import Optional

from core import accounts
from core.atomic_io import read_json, write_json_atomic

logger = logging.getLogger(__name__)

FEATURE = "bot_manage_from_chat"
MAX_ITEMS = 20
KEEP = 100
DEFAULT_CAP = 5
CAP_RANGE = (1, 50)
ACTIONS = ("archive", "unarchive", "edit", "model")
# What an edit may name, and the stored field each becomes.
EDIT_FIELDS = {"name": "name", "role": "role", "instructions": "soul", "intro": "blurb"}
LIMITS = {"name": 100, "role": 200, "instructions": 8000, "intro": 400}
EXCLUDED_WORDS = ("access", "approval", "permission", "grant", "connector", "routine", "model", "level", "mode",
                  "integration")
_LOCK = threading.Lock()


class Refused(ValueError):
    """Shown to the model as-is after "Not prepared: "."""


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _file() -> str:
    return accounts.path("bot_changes.json")


def _load() -> list[dict]:
    return [r for r in read_json(_file(), []) if isinstance(r, dict)]


def _save(rows: list[dict]) -> None:
    write_json_atomic(_file(), rows[-KEEP:])


def get(batch_id: str) -> Optional[dict]:
    return next((r for r in _load() if r.get("id") == batch_id), None)


# -- the owner's cap on bots made from chats -----------------------------------------------------------------------

def cap_per_hour() -> int:
    """How many bots a chat may make an hour. 5 unless the feature is on and the owner chose another number."""
    if not enabled():
        return DEFAULT_CAP
    from core import settings
    value = settings.get_setting("bot_creation_cap_per_hour")
    return value if type(value) is int and CAP_RANGE[0] <= value <= CAP_RANGE[1] else DEFAULT_CAP


def set_cap(value) -> int:
    if type(value) is not int or not CAP_RANGE[0] <= value <= CAP_RANGE[1]:
        raise ValueError(f"The cap is a whole number from {CAP_RANGE[0]} to {CAP_RANGE[1]}.")
    from core import settings
    settings.update_settings(bot_creation_cap_per_hour=value)
    return value


# -- proposing ---------------------------------------------------------------------------------------------------------

def _find(ref, agents: list[dict]) -> dict:
    if not isinstance(ref, str) or not ref.strip():
        raise Refused("each change names a bot (its id or exact name).")
    by_id = next((a for a in agents if a["id"] == ref), None)
    if by_id:
        return by_id
    named = [a for a in agents if str(a.get("name") or "").casefold() == ref.strip().casefold()]
    if len(named) != 1:
        raise Refused(f"{'more than one bot' if named else 'no bot'} called {ref!r}. Use the bot's id from list_agents.")
    return named[0]


MODEL_FIELDS = ("endpoint_id", "model_override", "model_effort")


def _model_name(fields: dict) -> str:
    from core import model_endpoints
    if not fields.get("endpoint_id"):
        return "the default model"
    endpoint = model_endpoints.get_endpoint(fields["endpoint_id"])
    name = str(endpoint.get("name") or fields["endpoint_id"]) if endpoint else "a removed model"
    return f"{name}, {fields['model_override']}" if fields.get("model_override") else name


def _model_change(change: dict, agent: dict) -> dict:
    """The bot's model fields after and before, checked the way the bot's own settings check them."""
    from core import bot_maker_tools
    from services import agent_service
    if change.get("model") is None:
        raise Refused(f"{agent['name']}: say which model connection to use.")
    try:
        chosen = bot_maker_tools._model(change)
        override, _ = agent_service._check_model(chosen["endpoint_id"], chosen.get("model_override"), None)
    except ValueError as problem:
        raise Refused(str(problem)) from None
    # The reasoning level belongs to the old model, so the new one starts on its own.
    after = {"endpoint_id": chosen["endpoint_id"], "model_override": override, "model_effort": None}
    before = {k: agent.get(k) for k in MODEL_FIELDS}
    if (after["endpoint_id"], after["model_override"] or None) == (before["endpoint_id"], before["model_override"] or None):
        raise Refused(f"{agent['name']} already uses {_model_name(after)}.")
    return {"fields": after, "before": before, "shown": [_model_name(before), _model_name(after)]}


def plan(changes, *, session_id: str, owner: str) -> dict:
    """Check the changes and save a batch in the preview state. Refused for anything outside what a batch may hold."""
    from services.agent_service import agent_service
    if not isinstance(changes, list) or not 1 <= len(changes) <= MAX_ITEMS:
        raise Refused(f"changes is a list of 1 to {MAX_ITEMS} changes.")
    agents = agent_service.list_agents()
    items, seen = [], set()
    for change in changes:
        if not isinstance(change, dict):
            raise Refused("each change is {bot, action, and for an edit the fields to change}.")
        action = change.get("action")
        if action not in ACTIONS:
            raise Refused(f"action is one of {', '.join(ACTIONS)}.")
        extra = sorted(set(change) - {"bot", "action", *(("model", "model_version") if action == "model" else EDIT_FIELDS)})
        if extra:
            word = next((e for e in extra if any(w in e.lower() for w in EXCLUDED_WORDS)), None)
            raise Refused(f"{', '.join(extra)} cannot be changed here" + (
                f": {word} is only changed by the person in the bot's settings." if word else ". "
                f"A batch holds archive, unarchive, and edits to {', '.join(EDIT_FIELDS)}."))
        agent = _find(change.get("bot"), agents)
        if agent.get("builtin"):
            raise Refused(f"{agent['name']} is built in, so it is not changed here.")
        if agent["id"] in seen:
            raise Refused(f"{agent['name']} is in this batch twice. Put its changes in one entry.")
        seen.add(agent["id"])
        item = {"bot_id": agent["id"], "name": agent["name"], "action": action, "fields": {}, "before": {}}
        if action == "model":
            item.update(_model_change(change, agent))
        elif action in ("archive", "unarchive"):
            hide = action == "archive"
            if bool(agent.get("hidden")) == hide:
                raise Refused(f"{agent['name']} is already {'archived' if hide else 'not archived'}.")
            item["fields"], item["before"] = {"hidden": hide}, {"hidden": bool(agent.get("hidden"))}
        else:
            for key, stored in EDIT_FIELDS.items():
                if change.get(key) is None:
                    continue
                value = change[key]
                if not isinstance(value, str) or len(value) > LIMITS[key] or (key in ("name", "role") and not value.strip()):
                    raise Refused(f"{key} is text of at most {LIMITS[key]} characters" + (", and not empty." if key in ("name", "role") else "."))
                value = " ".join(value.split()) if key == "name" else value.strip()
                if value != (agent.get(stored) or ""):
                    item["fields"][stored], item["before"][stored] = value, agent.get(stored) or ""
            if not item["fields"]:
                raise Refused(f"{agent['name']}: say what to edit (name, role, instructions or intro) and a different value.")
        items.append(item)
    batch = {"id": uuid.uuid4().hex[:12], "session_id": session_id, "owner": owner, "items": items,
             "state": "preview", "created_at": time.time()}
    with _LOCK:
        _save(_load() + [batch])
    return batch


def card_of(batch: dict) -> dict:
    return {"batch_id": batch["id"], "count": len(batch["items"])}


def view(batch: dict) -> dict:
    """What the card shows: each change, before and after, never the stored internals."""
    rows = []
    for item in batch["items"]:
        if item["action"] == "model":
            rows.append({"bot_id": item["bot_id"], "name": item["name"], "action": "model",
                         "changes": [{"field": "model", "before": item["shown"][0], "after": item["shown"][1]}],
                         "result": item.get("result")})
            continue
        rows.append({"bot_id": item["bot_id"], "name": item["name"], "action": item["action"],
                     "changes": [{"field": ("instructions" if k == "soul" else "intro" if k == "blurb" else k),
                                  "before": _show(item["before"].get(k)), "after": _show(v)}
                                 for k, v in item["fields"].items()],
                     "result": item.get("result")})
    from services import key_asks
    keys = key_asks.for_ops(batch["items"]) if batch["state"] == "preview" else []      # an API key nobody chose costs money: the card says so
    return {"id": batch["id"], "state": batch["state"], **({"costs": key_asks.costs(keys)} if keys else {}), "items": rows, "created_at": batch["created_at"],
            "applied_at": batch.get("applied_at"), "undone_at": batch.get("undone_at")}


def _show(value) -> str:
    if isinstance(value, bool):
        return "archived" if value else "not archived"
    text = str(value if value is not None else "")
    return text if len(text) <= 160 else text[:160] + "..."


# -- the person's presses ------------------------------------------------------------------------------------------------

def _mine(batch_id: str, user: str) -> dict:
    batch = get(batch_id)
    if batch is None or batch.get("owner") != user:
        raise KeyError("changes not found")
    return batch


def _update(batch: dict) -> None:
    with _LOCK:
        rows = _load()
        for index, row in enumerate(rows):
            if row.get("id") == batch["id"]:
                rows[index] = batch
        _save(rows)


def apply(batch_id: str, user: str) -> dict:
    """Apply every change that is still as the batch saw it; each is its own result. Only from the preview state."""
    from services.agent_service import agent_service
    batch = _mine(batch_id, user)
    if batch["state"] != "preview":
        raise ValueError("These changes were already answered.")
    for item in batch["items"]:
        agent = agent_service.get(item["bot_id"])
        if agent is None:
            item["result"] = "the bot was removed"
            continue
        if any((agent.get(k) or "") != (v if k == "hidden" else v or "") and not (k == "hidden" and bool(agent.get(k)) == bool(v))
               for k, v in item["before"].items()):
            item["result"] = "it changed since, so it was left alone"
            continue
        try:
            agent_service.update(item["bot_id"], **item["fields"])
            item["result"] = "done"
        except Exception as error:  # noqa: BLE001 - one refused change never stops the rest
            item["result"] = str(error)[:160]
    batch.update(state="applied", applied_at=time.time(), applied_by=user)
    _update(batch)
    return view(batch)


def cancel(batch_id: str, user: str) -> dict:
    batch = _mine(batch_id, user)
    if batch["state"] != "preview":
        raise ValueError("These changes were already answered.")
    batch.update(state="cancelled")
    _update(batch)
    return view(batch)


def undo(batch_id: str, user: str) -> dict:
    """Put each applied change back while the bot still holds what Apply wrote."""
    from services.agent_service import agent_service
    batch = _mine(batch_id, user)
    if batch["state"] != "applied":
        raise ValueError("There is nothing to undo.")
    for item in batch["items"]:
        if item.get("result") != "done":
            continue
        agent = agent_service.get(item["bot_id"])
        if agent is None:
            item["result"] = "the bot was removed"
            continue
        if any(bool(agent.get(k)) != bool(v) if k == "hidden" else (agent.get(k) or "") != (v or "") for k, v in item["fields"].items()):
            item["result"] = "changed again since, so Undo left it alone"
            continue
        try:
            agent_service.update(item["bot_id"], **item["before"])
            item["result"] = "undone"
        except Exception as error:  # noqa: BLE001
            item["result"] = str(error)[:160]
    batch.update(state="undone", undone_at=time.time())
    _update(batch)
    return view(batch)
