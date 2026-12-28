"""A bot that answers in an ordinary project chat (host feature `chat_bot`; design "Chats and bots additions", section 2,
2026-12-22).

The chat stays an ordinary chat, in Chats and in its project: `agent_id` stays empty, because that field makes a chat a
bot's own conversation (hidden from Chats, a message tree, opened in Bots). The bot is `attached_agent_id`, a field of its
own. This file holds the rules every other part asks, all read from the saved session, never from a model's arguments:

- `answering(session)`: the bot whose turn this is, or None when Kairos answers.
- `view(session)`: the session as this turn's model connection is built from it.
- `scope_denial(...)`: what the bot may not reach from here. It brings its own grants, and the chat gives it this chat's
  project only: another project's folder, documents and chats are refused, whatever the bot's approval level.

Changing who answers, the picks, the lines in the chat and the waiting are services/chat_bot_service.py.
"""
from __future__ import annotations

import os
import re
from typing import Optional

FEATURE = "chat_bot"
# Every field this keeps on a session. A chat without `attached_agent_id` is exactly an ordinary chat.
FIELDS = ("attached_agent_id", "attached_agent_prompt", "attached_endpoint", "attached_prior_model", "attached_voice")

_kairos_turns: set[str] = set()   # chats whose running turn the person gave to Kairos ("Ask Kairos"); memory only, like the turn


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def outsiders_write(session: Optional[dict]) -> bool:
    """Whether people outside Kairos can put words in this chat: a channel's own (Discord, Telegram, texts), or a chat that
    one started. A bot never answers there: it would act for them with its own level, connections and memory."""
    from core import session_manager_store as store
    return any(store.is_channel_session(i) for i in {(session or {}).get("id"), (session or {}).get("root_id")} if i)


def attached(session: Optional[dict]) -> Optional[str]:
    """The bot set to answer in this chat, whether or not it can right now. None in a chat outsiders write to, also when
    the bot was there first; services/chat_bot_service.py `prepare` then takes it out."""
    if not session or session.get("agent_id") or session.get("forge") or not session.get("attached_agent_id"):
        return None
    return session["attached_agent_id"] if enabled() and not outsiders_write(session) else None


def kairos_turn(session_id: str, on: bool) -> None:
    (_kairos_turns.add if on else _kairos_turns.discard)(session_id)


def is_kairos_turn(session_id: str) -> bool:
    return session_id in _kairos_turns


def answering(session: Optional[dict]) -> Optional[str]:
    """The bot this chat's turns are: a bot's own conversation, or an ordinary chat a bot answers in."""
    if not session:
        return None
    if session.get("agent_id"):
        return session["agent_id"]
    return None if session.get("id") in _kairos_turns else attached(session)


def answering_here(session_id: Optional[str]) -> Optional[str]:
    """The attached bot whose turn it is in this ordinary chat, else None (a bot's own conversation too)."""
    if not session_id:
        return None
    from core.session_manager import session_manager
    session = session_manager.get_session(session_id)
    return answering(session) if session and not session.get("agent_id") else None


def speaks_for(session: Optional[dict], bot_id: Optional[str]) -> bool:
    """Whether this conversation is this bot's to act in right now."""
    return bool(session and bot_id and answering(session) == bot_id)


def for_kairos(session: dict) -> dict:
    """The chat as Kairos answers in it: on the model it had before its bot came."""
    prior = session.get("attached_prior_model") or {}
    return {**session, "model_endpoint_id": prior.get("model_endpoint_id"),
            "model_override": prior.get("model_override"), "model_effort": prior.get("model_effort")}


def view(session: Optional[dict]) -> dict:
    """The session as the turn's model connection is built from it. For an attached bot: its identity, and never the
    chat's own connectors (`enabled_integration_ids` belongs to Kairos). For a message given to Kairos: the chat's own
    model from before the bot, and none of the provider's memory of the bot's turns. An ordinary chat as it is."""
    session = session or {}
    bot = attached(session)
    if bot is None:
        return session
    if session.get("id") in _kairos_turns:
        return for_kairos(session)
    return {**session, "agent_id": bot, "agent_prompt": session.get("attached_agent_prompt") or "",
            "enabled_integration_ids": None}


# -- what the bot may not reach from this chat ---------------------------------------------------------------------------

_PATH_KEYS = ("path", "file_path", "notebook_path", "cwd", "directory", "folder", "source", "destination", "dest", "target",
              "root", "workdir", "working_directory", "output_path", "workspace_dir")
_SHELL = ("Bash", "PowerShell", "run_shell", "run_code", "shell", "commandExecution", "command_execution")
_SEARCH = ("Grep", "Glob")
_TOKEN = re.compile(r'"([^"]+)"|\'([^\']+)\'|([^\s"\'|;&<>()]+)')


def _norm(path: str, base: Optional[str] = None) -> str:
    path = os.path.expandvars(os.path.expanduser(str(path).strip()))
    if re.match(r"^/[a-zA-Z]/", path) and os.name == "nt":   # Git Bash's /c/Users/...
        path = f"{path[1]}:{path[2:]}"
    if not os.path.isabs(path) and base:
        path = os.path.join(base, path)
    return os.path.normcase(os.path.realpath(path)) if os.path.isabs(path) else ""


def _holds(folder: str, path: str) -> bool:
    return path == folder or path.startswith(folder.rstrip(os.sep) + os.sep)


def _strings(value, depth: int = 0):
    if isinstance(value, str):
        yield value
    elif depth < 4 and isinstance(value, dict):
        for item in value.values():
            yield from _strings(item, depth + 1)
    elif depth < 4 and isinstance(value, (list, tuple)):
        for item in value:
            yield from _strings(item, depth + 1)


def _paths(tool: str, args: dict, base: Optional[str]):
    for key, value in args.items():
        values = value if isinstance(value, list) else [value]
        if key in _PATH_KEYS or key in ("paths", "files", "attachments"):
            for item in values:
                if isinstance(item, dict):
                    item = item.get("path") or item.get("file_path")
                if isinstance(item, str) and item.strip():
                    yield _norm(item, base)
        if key in ("changes", "edits") and isinstance(value, (list, dict)):   # Codex's file changes: a list, or by path
            for item in (value if isinstance(value, dict) else [c.get("path") for c in value if isinstance(c, dict)]):
                if isinstance(item, str):
                    yield _norm(item, base)
    if tool in _SEARCH:
        for key in ("pattern", "glob"):
            fixed = re.split(r"[*?\[{]", str(args.get(key) or ""))[0] if tool == "Glob" or key == "glob" else ""
            if re.search(r"[\\/]", fixed):
                yield _norm(fixed, _norm(args.get("path") or "", base) or base)
    if tool in _SHELL or "command" in args or "cmd" in args:
        cwd = next((args[k] for k in ("cwd", "workdir", "working_directory", "directory") if isinstance(args.get(k), str)), None)
        start = _norm(cwd, base) if cwd else base
        for text in _strings([args.get(k) for k in ("command", "cmd", "code", "script")]):
            here = start
            words = [next(g for g in found if g) for found in _TOKEN.findall(text) if any(found)]
            for at, word in enumerate(words):
                for part in {word, word.split("=", 1)[-1]}:
                    if re.search(r"[\\/]|^\.\.?$", part) or (at and words[at - 1] in ("cd", "pushd", "Set-Location", "sl")):
                        found = _norm(part, here)
                        if found:
                            yield found
                if at and words[at - 1] in ("cd", "pushd", "Set-Location", "sl"):
                    here = _norm(word, here) or here


def _others(session: dict) -> tuple[list[tuple[str, str]], list[str], set[str]]:
    """(other projects' folders with their names, this chat's own folders, other projects' document ids)."""
    from core import projects
    mine, theirs, documents, own_documents = [], [], set(), set()
    if session.get("workspace_dir"):
        mine.append(_norm(session["workspace_dir"]))
    for project in projects.list_projects():
        own = project["id"] == session.get("project_id")
        if project.get("workspace_dir"):
            folder = _norm(project["workspace_dir"])
            (mine.append(folder) if own else theirs.append((folder, project["name"])))
        (own_documents if own else documents).update(project.get("document_ids") or [])
    return theirs, [m for m in mine if m], documents - own_documents


def scope_denial(bot_id: Optional[str], session_id: Optional[str], tool: str, arguments) -> Optional[str]:
    """Why this call reaches past this chat's project, or None. Reads count. Only for a bot attached to an ordinary chat:
    everywhere else the bot's access is what it was. The nearest project folder decides, so a project inside another one's
    folder is its own."""
    if not bot_id or answering_here(session_id) != bot_id:
        return None
    from core.session_manager import session_manager
    session = session_manager.get_session(session_id) or {}
    args = arguments if isinstance(arguments, dict) else {}
    theirs, mine, documents = _others(session)
    if documents and any(value in documents for value in _strings(args)):
        return "That document belongs to another project. In this chat you can use only this chat's project."
    if theirs:
        from core import bot_policy
        base = _norm(bot_policy.default_cwd(session) or "") or None
        for path in _paths(tool, args, base):
            near = max((folder for folder, _ in theirs if path and _holds(folder, path)), key=len, default=None)
            if near and not any(_holds(own, path) and len(own) >= len(near) for own in mine):
                name = next(n for folder, n in theirs if folder == near)
                return f"That is in the project \"{name}\". In this chat you can use only this chat's project."
        if tool in _SEARCH:   # a search reads everything below its folder, so another project below it counts too
            root = _norm(args.get("path") or ".", base) if base or args.get("path") else ""
            below = next((name for folder, name in theirs if root and _holds(root, folder)), None)
            if below:
                return f"That folder also holds the project \"{below}\". Search a folder inside this chat's project instead."
    return None


def hidden_documents(session_id: Optional[str]) -> set[str]:
    """Other projects' documents, left out of an attached bot's document list."""
    if not answering_here(session_id):
        return set()
    from core.session_manager import session_manager
    return _others(session_manager.get_session(session_id) or {})[2]


def other_project(session_id: Optional[str], other_session_id: str) -> bool:
    """Whether another chat is out of an attached bot's reach here: it belongs to another project."""
    if not answering_here(session_id):
        return False
    from core.session_manager import session_manager
    here = (session_manager.get_session(session_id) or {}).get("project_id")
    there = (session_manager.get_session(other_session_id) or {}).get("project_id")
    return bool(there and there != here)
