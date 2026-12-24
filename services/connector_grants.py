"""Grant a plain task's Claude connectors from chat, with one card only the owner can press (2.4.0 field runs, field
report items 47 and 48; host feature `connector_grants_from_chat`).

`request_connector_grant` (core/tool_registry.py) only PROPOSES. Item 47 is one task's connectors; item 48 is several
tasks at once (at most MAX_TASKS). It saves a batch with each task's connectors as they are now and puts ONE card in the
conversation. Nothing changes until the signed-in owner presses Apply (POST /api/connector-grants/{id}/apply, a desktop
route): then each task goes through `task_service.update_task(..., as_person=True)`, the same check as the task's own
screen, and a task that changed meanwhile or no longer qualifies is left alone with its own reason. Undo puts back what
Apply wrote while a task still holds it.

What it can never be: a grant for a bot (a bot's connectors are chosen in its Access), a removal, a grant asked for by a
bot, an email, a web page or an unattended run (the tool refuses a turn that read outside content, any bot's chat, any
task run, a helper). A connector name is one line of up to 80 characters; a task takes up to 20.
"""
from __future__ import annotations

import threading
import time
import uuid
from typing import Optional

from core import accounts
from core.atomic_io import read_json, write_json_atomic

FEATURE = "connector_grants_from_chat"
MAX_TASKS = 20
MAX_CONNECTORS = 20
KEEP = 100
_LOCK = threading.Lock()


class Refused(ValueError):
    """Shown to the model as-is after "Not prepared: "."""


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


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


def plan(grants, *, session_id: str, owner: str, is_admin: bool) -> dict:
    """Check the proposed grants and save the batch in its preview state."""
    from services.task_service import task_service
    if not isinstance(grants, list) or not 1 <= len(grants) <= MAX_TASKS:
        raise Refused(f"grants is a list of 1 to {MAX_TASKS} entries, one per task.")
    tasks = [t for t in task_service.list_tasks() if task_service.visible_to(t, owner, is_admin)]
    items, seen = [], set()
    for grant in grants:
        if not isinstance(grant, dict) or set(grant) - {"task", "connectors"}:
            raise Refused("each grant is {task, connectors}.")
        ref = grant.get("task")
        found = [t for t in tasks if t["id"] == ref] or [t for t in tasks if str(t.get("name") or "").casefold() == str(ref or "").strip().casefold()]
        if len(found) != 1:
            raise Refused(f"{'more than one task' if found else 'no task'} called {ref!r}. Use the task's id from list_tasks.")
        task = found[0]
        if task.get("agent_id") or task.get("schedule_kind") == "card" or task.get("builtin_action"):
            raise Refused(f"{task['name']} is not a plain scheduled task. A bot's connectors are chosen in its Access.")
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


def card_of(batch: dict) -> dict:
    return {"batch_id": batch["id"], "count": len(batch["items"])}


def view(batch: dict) -> dict:
    return {"id": batch["id"], "state": batch["state"], "created_at": batch["created_at"],
            "items": [{"task_id": i["task_id"], "name": i["name"], "before": i["before"], "added": i["added"],
                       "result": i.get("result")} for i in batch["items"]]}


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


def apply(batch_id: str, user: str) -> dict:
    """The owner's press: each task's connectors are widened through task_service's own check."""
    from services.task_service import task_service
    batch = _mine(batch_id, user)
    if batch["state"] != "preview":
        raise ValueError("These grants were already answered.")
    for item in batch["items"]:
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
    batch.update(state="applied", applied_at=time.time())
    _update(batch)
    return view(batch)


def cancel(batch_id: str, user: str) -> dict:
    batch = _mine(batch_id, user)
    if batch["state"] != "preview":
        raise ValueError("These grants were already answered.")
    batch["state"] = "cancelled"
    _update(batch)
    return view(batch)


def undo(batch_id: str, user: str) -> dict:
    from services.task_service import task_service
    batch = _mine(batch_id, user)
    if batch["state"] != "applied":
        raise ValueError("There is nothing to undo.")
    for item in batch["items"]:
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
    batch.update(state="undone", undone_at=time.time())
    _update(batch)
    return view(batch)
