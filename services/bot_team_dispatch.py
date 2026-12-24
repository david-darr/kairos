"""Checks before delegated work is claimed, and the input scope a card runs under (2.4.0, stage 4, Bots §2).

Two host features, both off by default:

- `dispatch_checks`: before an assignment is admitted, the assignee must be able to do it: every tool the brief
  needs is inside its grant ceiling and exists here, a room assignment goes to a member of that room, and a root
  with a cost ceiling still has room (core/bot_assignments.py reservations). A refusal names what failed. A cycle
  names the edges it would close.
- `card_input_scope`: a delegating bot may name the folders the work needs. The teammate's card then reads and
  writes inside those folders only (core/permissions.py asks `scope_denial` before any bot tool call, reads too).
  A scope only narrows: it never grants a folder the grant ceiling forbids, and a card run under a scope can only
  pass on folders inside its own. Shell tools are confined by their working folder only; the command text itself
  is not parsed, so a scoped card should not be given shell tools when that matters.

Owner identity never comes from here: the card, the run context (services/agent_service.py `_current`) and the
assignment record say who and what; model arguments only ever narrow.
"""
import os
from typing import Optional

DISPATCH = "dispatch_checks"
SCOPE = "card_input_scope"
MAX_FOLDERS = 8
MAX_TOOLS = 20
# The argument names that carry a file or folder in the built-in tools.
PATH_KEYS = ("path", "file_path", "filename", "folder", "directory", "dir", "cwd", "root", "source", "destination")
LIST_KEYS = ("paths", "files")
SHELL_TOOLS = ("run_shell", "run_code")


class Refused(ValueError):
    pass


def enabled(name: str) -> bool:
    from core import host_features
    return host_features.enabled(name)


# -- dispatch ---------------------------------------------------------------------------------------------------------

def cycle_text(names: list[str]) -> str:
    """'A -> B -> A': the edges a refused delegation would close, by bot name where one is known."""
    from services.agent_service import agent_service

    def label(bot_id):
        return (agent_service.get(bot_id) or {}).get("name") or bot_id
    return " -> ".join(label(n) for n in names)


def check(source_id: Optional[str], peer: dict, *, needs_tools=(), room_id: Optional[str] = None,
          root_id: Optional[str] = None) -> None:
    """Raise Refused with the reason when the assignee cannot take this work. Only with `dispatch_checks` on."""
    if not enabled(DISPATCH):
        return
    from core import tool_registry
    from services import bot_grants
    tools = _tools(needs_tools)
    missing = [t for t in tools if t not in tool_registry._REGISTRY]
    if missing:
        raise Refused(f"these tools do not exist here: {', '.join(missing)}.")
    blocked = []
    for tool in tools:
        reason = bot_grants.ceiling_denial(peer["id"], tool, {})
        if reason:
            blocked.append(tool)
    if blocked:
        raise Refused(f"{peer.get('name') or 'the assignee'} is not allowed to use {', '.join(blocked)}. "
                      "Choose a bot that has them, or ask the person to change its access.")
    if room_id:
        from core import bot_rooms_store
        if bot_rooms_store.member(room_id, peer["id"]) is None:
            raise Refused(f"{peer.get('name') or 'the assignee'} is not a member of this room.")
    if root_id:
        from core import bot_assignments
        left = bot_assignments.ceiling_left(root_id)
        if left is not None and left <= 0:
            raise Refused("this job has used its input ceiling. Ask the person to raise it or approve one more step.")
        from services import bot_cost_ceiling
        money = bot_cost_ceiling.refusal(root_id)   # team_cost_ceiling; None while off
        if money:
            raise Refused(money)


# -- shared source access (host feature dispatch_source_access) --------------------------------------------------------

SOURCE = "dispatch_source_access"


def source_denial(peer: dict, folders, *, room_id: Optional[str] = None) -> Optional[str]:
    """Why the assignee cannot read the folders this work is given, or None. Each folder must exist here and be
    readable, lie inside the room's folder for a room assignment, and pass the assignee's grant ceiling for a read."""
    if not enabled(SOURCE) or not folders:
        return None
    if not isinstance(folders, (list, tuple)):
        return "name the folders as a list of full paths."
    from services import bot_grants
    room_root = None
    if room_id:
        from core import bot_rooms_store
        room_root = (bot_rooms_store.get_room(room_id) or {}).get("cwd")
    who = peer.get("name") or "the assignee"
    for folder in folders:
        if not isinstance(folder, str) or not os.path.isabs(folder) or not os.path.isdir(folder):
            return f"{folder} is not a folder on this computer."
        if not os.access(folder, os.R_OK):
            return f"{who} cannot read {folder} on this computer."
        if room_root and not _inside(folder, [room_root]):
            return f"{folder} is outside this room's folder, so the room's bots do not share it."
        for tool in ("read_file", "list_files"):
            reason = bot_grants.ceiling_denial(peer["id"], tool, {"path": folder})
            if reason:
                return f"{who} is not allowed to read {folder}: {reason}"
    return None


def source_check(peer: dict, folders, *, room_id: Optional[str] = None) -> None:
    reason = source_denial(peer, folders, room_id=room_id)
    if reason:
        raise Refused(reason)


def _tools(value) -> list[str]:
    if value in (None, ""):
        return []
    if not isinstance(value, (list, tuple)) or len(value) > MAX_TOOLS or any(
            not isinstance(t, str) or not 1 <= len(t) <= 80 for t in value):
        raise Refused(f"name up to {MAX_TOOLS} tools the work needs.")
    return list(dict.fromkeys(t.strip() for t in value))


# -- input scope ------------------------------------------------------------------------------------------------------

def _norm(path: str) -> str:
    return os.path.normcase(os.path.realpath(path))


def _inside(path: str, folders: list[str]) -> bool:
    target = _norm(path)
    for folder in folders:
        root = _norm(folder)
        if target == root or target.startswith(root.rstrip(os.sep) + os.sep):
            return True
    return False


def scope_for(folders, *, parent_card: Optional[dict] = None) -> Optional[dict]:
    """The input scope a new card gets, or None for no scope. Raises Refused for a folder that is not a full path to
    an existing folder, or one outside the delegating card's own scope (a scope only narrows down the chain)."""
    if not enabled(SCOPE):
        return None
    inherited = ((parent_card or {}).get("input_scope") or {}).get("folders")
    if folders in (None, "", []):
        return {"folders": list(inherited), "inherited": True} if inherited else None
    if not isinstance(folders, (list, tuple)) or len(folders) > MAX_FOLDERS:
        raise Refused(f"name up to {MAX_FOLDERS} folders.")
    clean = []
    for folder in folders:
        if not isinstance(folder, str) or not folder.strip() or len(folder) > 1000:
            raise Refused("each folder must be a full path.")
        folder = folder.strip()
        if not os.path.isabs(folder) or not os.path.isdir(folder):
            raise Refused(f"{folder} is not a folder on this computer (use a full path).")
        if inherited and not _inside(folder, inherited):
            raise Refused(f"{folder} is outside the folders this work was given.")
        clean.append(os.path.realpath(folder))
    return {"folders": list(dict.fromkeys(clean)), "inherited": False}


def _current_card() -> Optional[dict]:
    from services.agent_service import agent_service
    card_id = (agent_service._current.get() or {}).get("card_id")
    if not card_id:
        return None
    from services.task_service import task_service
    return task_service.get_task(card_id)


def _paths(arguments: dict) -> list[str]:
    found = [arguments[k] for k in PATH_KEYS if isinstance(arguments.get(k), str) and arguments[k].strip()]
    for key in LIST_KEYS:
        value = arguments.get(key)
        if isinstance(value, list):
            found += [v for v in value if isinstance(v, str) and v.strip()]
    return found


def scope_denial(agent_id: Optional[str], tool: str, arguments, card: Optional[dict] = None) -> Optional[str]:
    """The reason this bot call falls outside its card's input scope, or None. Reads count too: the scope is what the
    work may see. Only for a card run under a scope, with `card_input_scope` on."""
    if not agent_id or not enabled(SCOPE):
        return None
    card = card if card is not None else _current_card()
    scope = (card or {}).get("input_scope") or {}
    folders = scope.get("folders")
    if not folders or (card or {}).get("agent_id") != agent_id:
        return None
    arguments = arguments if isinstance(arguments, dict) else {}
    paths = _paths(arguments)
    if tool in SHELL_TOOLS and not any(isinstance(arguments.get(k), str) for k in ("cwd", "directory")):
        return "This card's work is limited to its folders: run commands with a working folder inside them."
    for path in paths:
        if not os.path.isabs(path):
            return f"This card's work is limited to its folders: use a full path inside them, not {path[:200]}."
        if not _inside(path, folders):
            return "This card's work is limited to the folders it was given; that path is outside them."
    return None


# -- the input ceiling around a card's start (Token §5, host feature team_token_reservations) -------------------------

# What a card's first request adds beyond its own prompt (system prompt, tools, identity): a labelled estimate.
BASE_INPUT_ESTIMATE = 6000


def projected_input(card: dict) -> int:
    from services.task_service import task_service
    try:
        text = task_service.card_prompt(card)
    except Exception:
        text = card.get("prompt") or ""
    return BASE_INPUT_ESTIMATE + len(text) // 4


def would_pause(card: dict) -> bool:
    """Whether starting this card now would pass its job's input ceiling (no write). Lets the board pick other work
    instead of returning to a paused card on every pass."""
    from core import bot_assignments
    if not card.get("assignment_id") or not bot_assignments.reservations_on():
        return False
    node = bot_assignments.get(card["assignment_id"])
    if not node:
        return False
    left = bot_assignments.ceiling_left(node["root_id"])
    if left is None or projected_input(card) <= left:
        return False
    return not bot_assignments.has_override(node["id"])


def reserve_for(card: dict) -> Optional[str]:
    """The reservation for this card's start, None when there is nothing to reserve. Raises Paused; the first pause
    of a step is written on the assignment once (`paused`), so the person sees it once, not on every pass."""
    from core import bot_assignments
    if not card.get("assignment_id") or not bot_assignments.reservations_on():
        return None
    try:
        return bot_assignments.reserve(card["assignment_id"], projected_input(card))
    except bot_assignments.Paused as paused:
        node = bot_assignments.get(card["assignment_id"]) or {}
        step = int(node.get("executions") or 0)
        if (node.get("paused") or {}).get("step") != step:
            bot_assignments.update(node["id"], paused={"step": step, "reason": str(paused)})
        raise


def release_for(reservation_id: Optional[str], card_id: str) -> None:
    if not reservation_id:
        return
    from core import bot_assignments, session_manager_store as store
    from services.task_service import task_service
    actual = None
    try:
        run_id = (task_service.list_runs(card_id) or [{}])[0].get("run_id")
        run = store.get_run(run_id) if run_id else None
        if run and run.get("input_tokens") is not None:
            actual = int(run.get("input_tokens") or 0) + int(run.get("cache_read_tokens") or 0)
    except Exception:
        actual = None
    bot_assignments.release(reservation_id, actual)
