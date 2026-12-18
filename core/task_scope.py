"""Trusted owner identity for one admitted background run; never model input."""
import contextvars
from contextlib import contextmanager

_current = contextvars.ContextVar("task_owner_scope", default=None)


def owner_for(task):
    from core.auth import auth_enabled, SINGLE_USER
    if not auth_enabled():
        return SINGLE_USER
    values = [task[k] for k in ("owner_user", "owner", "user_id", "created_by") if task.get(k)]
    if any(not isinstance(v, str) for v in values):
        return None
    owners = set(values)
    if len(owners) > 1:
        return None
    if owners:
        return owners.pop()
    owner = None
    # A card another bot assigned belongs to whoever owns the delegating thread (Bot team approvals, 2026-11-11).
    for key in ("origin_session_id",):
        if task.get(key):
            from core.session_manager import session_manager
            owner = (session_manager.get_session(task[key]) or {}).get("owner_user")
    requester = task.get("requester") if isinstance(task.get("requester"), dict) else {}
    if not owner and requester.get("session_id"):
        from core.session_manager import session_manager
        owner = (session_manager.get_session(requester["session_id"]) or {}).get("owner_user")
    # An ownerless routine on a one-account install is that account's; with several accounts, the user of the
    # account this work runs in (its folder is theirs), never the old "local" default.
    from core.auth import auth_manager
    if owner or auth_manager.sole_user():
        return owner or auth_manager.sole_user()
    try:
        from core import accounts
        return auth_manager.username_for_account(accounts.effective_account())
    except Exception:
        return None


@contextmanager
def bind(task):
    scope = {"task_id": task["id"], "agent_id": task.get("agent_id"), "owner": owner_for(task), "active": True}
    token = _current.set(scope)
    try:
        yield
    finally:
        scope["active"] = False
        _current.reset(token)


def current_task():
    """(task id, owner) of the plain task (no bot) this code runs inside, or None (field report item 41: its approvals go
    to the owner's Inbox instead of being denied)."""
    scope = _current.get()
    if not scope or not scope["active"] or scope["agent_id"]:
        return None
    return scope["task_id"], scope["owner"]


def current_task_id():
    found = current_task()
    return found[0] if found else None


def current_owner(agent_id=None, task_id=None):
    scope = _current.get()
    if (not scope or not scope["active"] or scope["agent_id"] != agent_id
            or (task_id is not None and scope["task_id"] != task_id)):
        return None
    return scope["owner"]
