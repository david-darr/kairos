"""Work that starts by itself does not run on an API key the person never chose for it (AR128).

Without a pick a task runs on the one default (core/default_model.py): a sign-in, else a local model, else a key. A key
costs money each time, and nobody watches a scheduled run, so it waits until the person has said yes, once for each key.
Not asked: a task or a bot with a model of its own (that was the choice), and a run started by hand. A card on the board that
is taken up by itself is asked about like a task, whoever wrote it, except for a job the person started on that very key
(`_persons_job`; the claim keeps on the card, as `by_hand_on`, which connection the person started it on: AR143). The question is a row
of the access check (services/routine_access.py), which pauses the task and tells the person; only their own press on Allow
answers it (`allow`, POST /api/tasks/{id}/allow-key). No tool leads there.
"""
from __future__ import annotations

from typing import Optional

WRITES = frozenset({"triage_email"})     # built-in jobs of kind "action" that ask a model all the same


def _file() -> str:
    from core import accounts
    return accounts.own("unattended_keys.json")     # one person's yes to spending is not another's


def _allowed() -> list:
    from core.atomic_io import read_json
    rows = read_json(_file(), [])
    return rows if isinstance(rows, list) else []


def allowed(endpoint_id: str) -> bool:
    return endpoint_id in _allowed()


def unasked(endpoint: dict) -> bool:
    """An API key nobody allowed for work that runs by itself."""
    from core import default_model
    return endpoint.get("kind") not in (*default_model.SIGN_INS, "local") and not allowed(endpoint["id"])


def asks(task: dict) -> Optional[dict]:
    """The API key this task would start on without anybody having chosen it, or None."""
    from core import builtin_tasks, default_model
    from services import bot_model_choice
    from services.agent_service import agent_service
    job = builtin_tasks.BUILTIN_TASKS.get(task.get("builtin_action") or "")
    if job and job["kind"] == "action" and task["builtin_action"] not in WRITES:
        return None
    agent = agent_service.get(task["agent_id"]) if task.get("agent_id") else None
    if (agent or task).get("endpoint_id") or bot_model_choice.on(agent):
        return None
    if task.get("builtin_action") == "triage_email" and not builtin_tasks.email_service.list_accounts():
        return None   # switched on for everybody; without mail it asks no model
    endpoint = default_model.for_tasks()
    if endpoint is None or not unasked(endpoint):
        return None
    return None if task.get("schedule_kind") == "card" and _persons_job(task, endpoint["id"]) else endpoint


def _persons_job(card: dict, key_id: str) -> bool:
    """Whether this card belongs to work the person started on this very key. Who started it is one answer for everything
    (core/job_origin.py). Here only the key: that of the chat or room the job came from (a teammate's card goes back to the first
    one of its job), or the one they started a card of it on, with Run now or in a call. The conversation of a run got its key by
    default, so it is no choice of theirs, also when they allowed a step there."""
    from core import bot_assignments, job_origin
    from core.session_manager import session_manager
    from services import agent_handoff
    from services.task_service import task_service
    if not job_origin.of_task(card):
        return False
    node = bot_assignments.get(card["assignment_id"]) if card.get("assignment_id") else None
    first = bot_assignments.get(node["root_id"]) if node else None
    asked = (first or {}).get("requester") if node else agent_handoff.requester(card)
    # A card the person starts has no assignment: it is the one the job's first assignment came from.
    of_job = [card, *(task_service._tasks.get(ident) or {} for ident in ((first or {}).get("card_id"), (asked or {}).get("source_card_id")) if ident)]
    if any(row.get("by_hand_on") == key_id for row in of_job):
        return True
    session = session_manager.get_session(asked["session_id"]) if (asked or {}).get("session_id") else None
    if not session or session.get("model_endpoint_id") != key_id:
        return False
    opened_by = (session.get("thread") or {}).get("opened_by")
    return opened_by == "room" or not session.get("agent_unattended") and opened_by not in ("task", "handoff", "routine")


def allow(endpoint_id: str) -> None:
    from core.atomic_io import write_json_atomic
    if endpoint_id not in _allowed():
        write_json_atomic(_file(), [*_allowed(), endpoint_id])
