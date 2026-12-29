"""search_vault as every model has it (host feature `vault_passages`): passages with their source instead of snippets, for
Claude and Codex too, who until then searched the vault's files by themselves. What it answers: core/memory/vault_passages.py.

Off: the tool of before, for API and local models only.
"""
import dataclasses
import os

from core import host_features
from core.app_name import APP_NAME

NAME = "search_vault"
LIMIT = 3_200        # characters a model reads, the fence included
CLAUDE_LINE = ("\nTo find something in the vault call search_vault first: it ranks passages of all notes and names the linked notes. "
               "Grep and Read are for what it does not settle, and for changing a note.\n")
CODEX_OLD = "There is no separate vault tool."
CODEX_LINE = "Find things in it with search_vault first: it ranks passages of all notes and names the linked notes. Search the files yourself only for what it does not settle."


def enabled() -> bool:
    return host_features.enabled("vault_passages")


def told(spec):
    """The tool as models are told of it now."""
    if spec.name != NAME or not enabled():
        return spec
    text = {"type": "string"}
    return dataclasses.replace(spec, description=(
        f"Search {APP_NAME}'s memory, the vault of notes: people, projects, decisions, dates, what was written on a day. Answers with the passages "
        "themselves and their note, best first, and the names of linked notes. It matches words, not meaning."), schema={
        "type": "object", "required": ["query"], "properties": {
            "query": {**text, "description": "The main words of what is looked for"},
            "other_words": {**text, "description": "The same in other words, as a note might say it"},
            "note": {**text, "description": "Look only in this note, by name: to follow a linked one"}}})


def hidden(surface: str, bot_id: str | None, session_id: str | None = None, is_admin: bool = False) -> bool:
    """Not offered: to Claude and Codex while the feature is off, and to a bot on Claude or Codex that could not look into the vault
    until now, because its access leaves out reading or searching files or because it works in another folder, where Claude's
    file tools stay (core/brain.py fence_roots); a Codex bot with cut access has no files at all (core/codex_app_turn.py).
    This tool must not be the way in. A bot on an API or local model has had it all along."""
    from core import tool_registry as registry
    if surface == registry.OPENAI:
        return False
    if not enabled():
        return True
    from core.session_manager import session_manager
    session = (session_manager.get_session(session_id) or {}) if session_id else {}
    bot_id = bot_id or session.get("agent_id")
    if not bot_id:
        return False
    from services import bot_grants
    if bot_grants.native_hidden(bot_grants.Scope(bot_id, None, is_admin), ["Read", "Grep"]):
        return True
    folder = session.get("workspace_dir")
    return bool(folder) and not is_admin and not _holds_vault(folder)


def _holds_vault(folder: str) -> bool:
    from core.vault import resolve_vault_dir
    folder, vault = (os.path.normcase(os.path.realpath(p)) for p in (folder, resolve_vault_dir()))
    return vault == folder or vault.startswith(folder.rstrip("\\/") + os.sep)


def answer(args: dict) -> str:
    """The passages, fenced as data: a note may hold words from outside, and a line made to look like another note's heading."""
    from core.memory.vault_passages import vault_passages
    from core.untrusted import wrap_untrusted
    word = lambda key: args.get(key) if isinstance(args.get(key), str) else ""
    text = vault_passages().answer(word("query"), word("other_words"), word("note"))
    return wrap_untrusted("vault notes", text) if text else ""


def claude_line() -> str:
    return CLAUDE_LINE if enabled() else ""


def codex_text(text: str) -> str:
    return text.replace(CODEX_OLD, CODEX_LINE) if enabled() else text
