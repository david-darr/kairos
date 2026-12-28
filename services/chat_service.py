"""Session-aware chat: one live Brain (Claude Agent SDK connection, or an
ExternalBrain for a session pinned to a "bring your own model" endpoint) per
open session, connected lazily on first message and kept alive for reuse so
conversation context carries across turns within that session. Replaces the
Phase 0 single-shared-Brain placeholder entirely, per the plan for that module.

David's ask 2026-08-31 (follow-up): JARVIS ships with NO default model —
Claude used to be the automatic fallback when a session had no
model_endpoint_id; now that's just "nothing chosen yet," and a message sent
before the user has added any model in Settings gets a canned reply telling
them to go add one, instead of silently spending a real Claude turn.
"""
import asyncio
import contextlib
import contextvars
import json
import logging
import os
import re
import time
from datetime import datetime
from pathlib import Path
from typing import AsyncIterator, Optional, Union
from contextlib import asynccontextmanager
from fastapi import HTTPException

from claude_agent_sdk import CLIJSONDecodeError

from core import app_results, attachments, chat_files, chat_scope, cli_env, compaction_limits, engine_idle, file_checkpoints, helpers, logs as log_files, mcp_oauth, model_catalog, model_endpoints, model_marks, permissions, runs, token_usage, turn_apps
from core import brain as brain_module
from core.atomic_io import busy_store
from core import connector_products, goal_block, quiet_steps, system_prompt, voice_style, work_steps
from core.brain import Brain
from core.codex_brain import CodexBrain
from core.antigravity_brain import AntigravityBrain
from core.external_brain import ExternalBrain
from core import session_manager_store as session_store
from core import tool_registry
from core.session_manager import family_note, sent_text, session_manager
from core.vault import resolve_vault_dir

logger = logging.getLogger(__name__)

AnyBrain = Union[Brain, ExternalBrain, CodexBrain, AntigravityBrain]

_brains: dict[str, AnyBrain] = {}
_busy: set[str] = set()


def is_busy(session_id: str) -> bool:
    return session_id in _busy


def claim_session(session_id: str) -> None:
    """Reserve a chat synchronously, including before a background task starts."""
    if session_manager.get_session(session_id) is None:
        raise HTTPException(404, "session not found")
    if session_id in _busy:
        raise HTTPException(409, "This chat is busy. Wait for the current response to finish.")
    _busy.add(session_id)


def release_session(session_id: str, *, moves_on: bool = True) -> None:
    """`moves_on` False: the caller sees to what waits in this conversation itself."""
    _busy.discard(session_id)
    brain = _brains.get(session_id)
    if brain is not None:
        brain.last_used = time.monotonic()  # services/chat_idle_close.py counts from here
    from services import bot_threads
    bot_threads.after_turn(session_id)
    if moves_on:
        from services import bot_chat_service
        try:
            bot_chat_service.freed(session_id)
        except Exception:
            logger.exception("could not look for messages waiting behind chat %s", session_id)


@asynccontextmanager
async def session_operation(session_id: str):
    """Claim before the first await; never replace a running session brain."""
    claim_session(session_id)
    try:
        # An idle compaction never makes a message wait: it is stopped (and tried again after this turn).
        await _stop_native_compaction(session_id)
        yield
    finally:
        release_session(session_id)

# Set by services/chat_live.py for the turns it runs: their tool steps go out
# on the live feed for every chat, not only Forge's.
LIVE_STEPS: contextvars.ContextVar[bool] = contextvars.ContextVar("chat_live_steps", default=False)
# The live turn reads this event after its checkpoint has finished, including on Stop.
LIVE_CHECKPOINT: contextvars.ContextVar[dict | None] = contextvars.ContextVar("chat_live_checkpoint", default=None)

# Set by services/chat_live.py for a turn nobody started by hand (a nested chat's turn, a report waking its parent,
# services/chat_family.py): its approvals and questions wait in the owner's Bots Inbox instead of the chat window,
# and a Claude brain built for it loads no claude.ai connectors (core/brain.py). This task's own context only.
UNATTENDED_TURN: contextvars.ContextVar[bool] = contextvars.ContextVar("chat_unattended_turn", default=False)

# Sessions whose turn could not begin although it raised nothing (no model chosen): session id -> why, in words
# for the person. chat_live reads and clears it when the turn ends (Bots B3c, 2026-11-17).
START_REFUSED: dict[str, str] = {}
NO_MODEL_REASON = "No model is chosen for this bot, so the turn could not start."

NO_MODEL_MESSAGE = (
    "You haven't added a model yet. Go to Settings → Add Models to connect "
    "Claude Code CLI, Codex CLI, a local model (Ollama, llama.cpp, vLLM), or "
    "an API provider — then pick it from the model menu above the chat box."
)

# Found live 2026-09-08: a big-enough attachment (6 images in one Discord
# message) produces a single reply message from the Claude Code CLI larger
# than the SDK transport's per-JSON-line buffer cap (core/brain.py sets this
# to 10MB — see its own comment for why; the SDK's own default is 1MB),
# which raises CLIJSONDecodeError from deep inside the SDK's background
# reader — a fatal, connection-level failure, not a per-turn one. The brain
# stayed cached in _brains with its reader already dead, so every message
# afterward hit the same broken connection, got an immediate empty reply
# (StopAsyncIteration on the first read), and both send_message/
# stream_message's callers ended up trying to send that empty string —
# Discord rejects it outright, and it looked like the bot had gone silent.
# Any turn-level exception now evicts the session's brain so the next
# message reconnects instead of reusing a dead client, and this specific
# one gets an actionable reply pointing at the actual cause instead of the
# generic fallback.
ATTACHMENT_TOO_LARGE_MESSAGE = (
    "Reading one of this chat's files produced a single response too large for "
    "Claude Code's transport to carry, which drops the connection mid-turn. "
    "It is one file doing this, not the number of them, so sending fewer will "
    "not help — the file itself has to be smaller or split up."
)


def _oversized_file_note(session_id: str) -> str:
    """Name the files in this chat's working folder that a single Read cannot
    carry. Rewritten 2026-10-12: the old message blamed "enough images or
    large files in a single message" and told the user to send fewer, which
    sent David round in circles on a 4.6MB lecture PDF that failed on its own
    (see core/attachments.py's CLI_LINE_BYTES_PER_FILE_BYTE for the measured
    ratio). Reading the sizes back off disk is cheap and turns a guess into
    the actual filename."""
    session = session_manager.get_session(session_id) or {}
    folder = os.path.join(session.get("workspace_dir") or resolve_vault_dir(), ".attachments", session_id)
    culprits = []
    try:
        for name in sorted(os.listdir(folder)):
            size = os.path.getsize(os.path.join(folder, name))
            if attachments.oversized_for_read(size, brain_module.MAX_CLI_LINE_BYTES):
                culprits.append(f"{name} ({size / (1024 * 1024):.1f}MB)")
    except OSError:
        return ""
    if not culprits:
        return ""
    return ("\n\nToo large to read in one piece: " + ", ".join(culprits)
            + ". Split or shrink those and attach them again.")


def _turn_session(session_id: Optional[str]) -> dict:
    """The chat as this turn sees it: with a bot answering in an ordinary chat, that bot's identity and model
    (core/chat_bot.py `view`); any other chat as saved. The transcript itself is always read from the saved session."""
    from core import chat_bot
    return chat_bot.view(session_manager.get_session(session_id)) if session_id else {}


def _resolve_endpoint(session_id: str) -> Optional[dict]:
    """None means "nothing chosen" — covers both a session with no
    model_endpoint_id set at all, and one pointing at an endpoint the user
    has since deleted in Settings. Either way, the honest answer is "no
    model configured," not a silent fallback to anything. A bot's own conversation that was made before anything was
    connected gets the bot's model here (services/bot_threads.py fill_model)."""
    endpoint_id = _turn_session(session_id).get("model_endpoint_id")
    if not endpoint_id:
        from services import bot_threads
        endpoint_id = bot_threads.fill_model(session_manager.get_session(session_id) if session_id else None)
    if not endpoint_id:
        return None
    return model_endpoints.get_endpoint(endpoint_id)


async def _get_brain(session_id: str, endpoint: dict, is_admin: bool = False) -> tuple[AnyBrain, bool]:
    """Returns (brain, just_created) — just_created tells the caller this is a
    fresh connection with no live conversation state yet, so it's the one
    moment a Claude-CLI Brain needs its prior transcript primed back in (see
    _prime_with_history)."""
    from core.compaction_limits import claude_window

    principal_changed = session_manager.bind_execution_admin(session_id, is_admin)
    brain = _brains.get(session_id)
    session = _turn_session(session_id)
    plan = (session.get('forge') or {}).get('mode') == 'plan'
    unattended = UNATTENDED_TURN.get()
    # Only compare reply style when the connection records which prompt it uses.
    cached_reply_style = getattr(brain, 'reply_style', None)
    if brain is not None and (principal_changed or brain.is_admin != is_admin or (getattr(brain, 'read_only', False) is True) != plan
                              or bool(getattr(brain, 'unattended_turn', False)) != unattended
                              or (cached_reply_style is not None and cached_reply_style != system_prompt.direct_replies())):
        await close_session_brain(session_id)
        brain = None
    # An app chosen for one message (core/turn_apps.py) is on for that message only: the connection changes with it, and back.
    was_added = getattr(brain, "turn_apps", None)
    if brain is not None and (was_added if isinstance(was_added, list) else []) != turn_apps.chosen_ids(session):
        await close_session_brain(session_id)
        brain = None
    # A model chosen for the chat outside its own page (a channel's default in Settings) counts from its next message.
    if brain is not None and getattr(brain, "built_for", endpoint["id"]) != endpoint["id"]:
        await close_session_brain(session_id)
        brain = None
    # 2026-10-14: a profile save can change a bot's inherited model while
    # its chat brain is open. Reconnect at the next turn so the new version
    # takes effect without touching ordinary chats or a session's own pin.
    if brain is not None and session.get('agent_id') and session.get('model_endpoint_id') == endpoint['id']:
        from services.agent_service import agent_service
        agent = agent_service.get(session['agent_id'])
        if agent and agent.get('endpoint_id') == endpoint['id']:
            own = session.get('model_override')
            chosen = agent.get('model_override') if own is None else own
            expected_model = (endpoint.get('model') if chosen is None else chosen) or None
            expected_effort = session.get('model_effort')
            if expected_effort is None and own is None:
                expected_effort = agent.get('model_effort')
            if brain.model != expected_model or getattr(brain, 'effort', None) != expected_effort:
                await close_session_brain(session_id)
                brain = None
    # 2026-12-04: a chat that starts designing moves to the strongest model and high effort (core/design_turns.py);
    # reconnect at this turn boundary, resuming the same conversation, as a bot's changed model does above.
    if brain is not None and not session.get('agent_id'):
        from core import design_turns
        wanted = design_turns.expected(endpoint, session_id, session)
        if wanted and (brain.model, getattr(brain, 'effort', None)) != wanted:
            await close_session_brain(session_id)
            brain = None
    if brain is not None:
        # A signed-in MCP server's token renewed here changes the header the
        # open Claude connection was built with, so the check below
        # reconnects it (resuming the session) before the old token lapses.
        if isinstance(brain, Brain):
            await mcp_oauth.refresh_due(brain.integration_ids)
        if not (isinstance(brain, Brain) and (brain.tool_config_changed() or
                getattr(brain, 'auto_compact_window', None) != claude_window(brain.model))):
            return brain, False
        # Settings changed this chat's tools since it connected (a disabled
        # tool, an MCP server). Apply it now, at a turn boundary, rather than
        # at whatever reconnect happens next; the rebuilt brain resumes the
        # same CLI session, so the conversation is kept. See
        # Brain.tool_config_changed().
        logger.info("tool settings changed; reconnecting chat %s before its turn", session_id)
        await close_session_brain(session_id)

    from services import chat_idle_close
    await chat_idle_close.wait_closed(session_id)
    brain = _build_brain(endpoint, session_id=session_id, is_admin=is_admin)
    brain.unattended_turn = unattended  # fixed for the brain's life: an attended turn later builds a new one
    try:
        await brain.connect()
    except Exception:
        if not (isinstance(brain, Brain) and brain.resume_session_id):
            raise
        # The CLI refused the resume (session pruned, or started in another
        # working folder). Forget it and start fresh: _prime_with_history
        # then replays the saved transcript, exactly as before resume
        # existed, so the chat never gets stuck on a dead session id.
        logger.warning("claude resume of %s failed for chat %s; starting a fresh CLI session",
                       brain.resume_session_id, session_id)
        session_manager.set_claude_session(session_id, None)
        brain = _build_brain(endpoint, session_id=session_id, is_admin=is_admin)
        await brain.connect()
    from services.chat_background import attach
    attach(session_id, brain, endpoint, is_admin)
    brain.built_for = endpoint["id"]
    brain.turn_apps = turn_apps.chosen_ids(session)
    _brains[session_id] = brain
    return brain, True


def _words_only(endpoint: dict):
    """What writes a summary: no tool, no history, on whichever model the chat is on."""
    from core import one_answer
    return one_answer.Words(endpoint)


def _build_brain(endpoint: dict, session_id: Optional[str], is_admin: bool = False,
                 agent_id: Optional[str] = None, recovery_selection: Optional[dict] = None,
                 *, task: bool = False) -> AnyBrain:
    """Construct (but do not connect) a brain for an endpoint.

    session_id=None builds one detached from any conversation: no cross-session
    search context, no replayed history.
    """
    session = (_turn_session(session_id) or None) if session_id else None
    if recovery_selection is not None and session:
        # An ephemeral selection. Never repin the thread or reuse another
        # engine's native conversation id or reasoning effort.
        session = {**session, "model_override": recovery_selection.get("model_override"),
                   "model_effort": recovery_selection.get("effort") if recovery_selection.get("exact") else None,
                   "claude_session_id": None,
                   "model_endpoint_id": endpoint["id"]}
    workspace_dir = (session or {}).get("workspace_dir")
    forge = (session or {}).get('forge') or {}
    plan = forge.get('mode') == 'plan'
    mode_note = ('\nForge mode: Plan (read-only).' if plan else '\nForge mode: Build.') if forge else ''
    agent_prompt = ((session or {}).get('agent_prompt') or '') + mode_note
    forge_options = {'read_only': plan} if forge else {}
    reply_style = system_prompt.direct_replies() if session or agent_id or task else None
    if forge:
        from services.forge_sessions import forge_sessions
        forge_sessions.workspace(session_id)  # Re-vet before any provider gets its cwd.
    # The chat's own connectors, and an app chosen for this message that is off in the chat (core/turn_apps.py).
    integration_ids = turn_apps.with_chosen(session, (session or {}).get("enabled_integration_ids"))
    # An agent's own run (no chat) or a chat with an agent: its tools and,
    # for a run, the integrations chosen for it (services/agent_service.py).
    agent_id = agent_id or (session or {}).get("agent_id")
    agent = None
    if agent_id:
        from services.agent_service import agent_service
        agent = agent_service.get(agent_id)
        if session is None:
            integration_ids = (agent or {}).get("integration_ids")
    # Projects (David's ask 2026-09-12) — read once here rather than in each
    # Brain subclass, so every model kind picks it up the same way. See
    # core/projects.py's project_addendum() for what actually gets injected.
    project_id = (session or {}).get("project_id")
    override = (session or {}).get("model_override")
    exact = recovery_selection if recovery_selection and recovery_selection.get("exact") else None
    if exact is not None:   # a bot's pick from its allowed list (services/bot_model_turn.py), with or without a session
        override = exact["model_override"]
    # 2026-10-14: only an attached bot session or detached bot run inherits
    # the bot's version. A session pin wins, and ordinary chats have no bot.
    inherits_agent_model = (recovery_selection is None and override is None and agent and
                            (session is None or session.get("model_endpoint_id") == agent.get("endpoint_id")))
    if inherits_agent_model:
        override = agent.get("model_override")
    cli_model = endpoint.get("model") if override is None else override
    # Reasoning effort (David's ask 2026-09-15) — validated at the route
    # boundary against core/model_catalog.py, so by here it's either None
    # (send nothing, the pre-existing behaviour) or a value the provider
    # advertises for this model.
    effort = (session or {}).get("model_effort") if exact is None else exact.get("effort")
    if inherits_agent_model:
        # 2026-10-14: a session's level was validated against the connection
        # default. If the bot supplies a different version, an incompatible
        # level must not reach the provider; keep the bot's supported level.
        if effort is None or not model_catalog.validate_effort(endpoint["kind"], cli_model or None, effort,
                                                               cli_env.account_for_endpoint(endpoint)):
            effort = agent.get("model_effort")
    if recovery_selection is None and session_id and not agent_id:
        from core import design_turns
        wanted = design_turns.expected(endpoint, session_id, session)
        if wanted:
            cli_model, effort = wanted
    # A turn on a connection shared with this account signs in as the OWNER (core/cli_env.py); fixed here, when
    # the brain is built, so a reconnect later in some other context cannot change whose login it uses.
    cli_account = cli_env.account_for_endpoint(endpoint)
    if endpoint["kind"] == "claude_cli":
        brain = Brain(cwd_override=workspace_dir, integration_ids=integration_ids,
                      session_id=session_id, model=cli_model or None, is_admin=is_admin,
                      project_id=project_id, effort=effort,
                      resume_session_id=(session or {}).get("claude_session_id"), agent_id=agent_id,
                      agent_prompt=agent_prompt, reply_style=reply_style, **forge_options)
        brain.cli_account = cli_account
        if session_id:
            brain.compact_handler = lambda notice: _record_claude_idle_compaction(session_id, brain, notice)
        return brain
    if endpoint["kind"] in ("codex_cli", "antigravity_cli"):
        brain_class = AntigravityBrain if endpoint["kind"] == "antigravity_cli" else CodexBrain
        brain = brain_class(cwd_override=workspace_dir, session_id=session_id, integration_ids=integration_ids,
                            model=cli_model or None, is_admin=is_admin, project_id=project_id,
                            effort=effort, agent_prompt=agent_prompt,
                            agent_auto=bool(agent_id and session is None), agent_id=agent_id,
                            reply_style=reply_style, **forge_options)
        brain.cli_account = cli_account
        return brain
    base_url, model, api_key, num_ctx = model_endpoints.resolve_runtime(endpoint["id"])
    if endpoint["kind"] == "api" and override is not None:
        model = override or endpoint["model"]
    # The model's window, when known: a local connection's own cap, or the
    # catalog's for an API model. A small one gets the core tools only.
    capacity = model_catalog.api_context_capacity(base_url, model) if endpoint["kind"] == "api" else None
    # A local model with no num_ctx set is Ollama-class (a few thousand tokens by
    # default), so it is treated as small and gets the deferred tool list (E5a, 2026-10-27).
    window = (num_ctx or tool_registry.SMALL_WINDOW) if endpoint["kind"] == "local" else (capacity or {}).get("window")
    # exclude_last: the current message is already saved by the time a brain
    # is built, and run_turn() adds it itself. Loading it here too sent it to
    # the model twice on every fresh connection (found 2026-09-22), and the
    # doubled request could never match the one rebuilt after a reconnect.
    return ExternalBrain(base_url, model, api_key, history=session_manager.effective_messages(
                             session_id, exclude_last=True, native_model=(endpoint["id"], model, base_url)),
                         session_id=session_id, num_ctx=num_ctx, is_admin=is_admin, project_id=project_id,
                         endpoint_id=endpoint["id"], integration_ids=integration_ids,
                         allow_user_tab_source=(endpoint.get("kind") == "api" and model_marks.mark_for(endpoint) == "openai"),
                         supports_images=bool(endpoint.get("supports_images")), agent_id=agent_id,
                         agent_prompt=agent_prompt, window=window, reply_style=reply_style, **forge_options)


REPLAY_WINDOW_SHARE = 3  # a replay or one summary request may fill at most 1/3 of the model's window
DEFAULT_REPLAY_WINDOW = 200_000  # tokens, when the model's window is not known
COMPACTED_NOTE_MARKER = "[Earlier parts of this conversation were compacted"  # core/session_manager.py::effective_messages


def _model_window_tokens(endpoint: dict, session_id: Optional[str] = None) -> int:
    """The model window, in tokens, that a replay or summary request must fit: the catalog's for a Claude
    Code model (core/compaction_limits.py caps a 1M one at its usable window), a local connection's own cap,
    an API model's known capacity, else a conservative DEFAULT_REPLAY_WINDOW. Found live 2026-12-06: a chat
    of ~1,000,000 characters from Codex was replayed whole into Sonnet and could never be answered."""
    model = ((session_manager.get_session(session_id) or {}).get("model_override") if session_id else None) or endpoint.get("model")
    window = None
    try:
        if endpoint.get("kind") == "claude_cli":
            window = compaction_limits.claude_window(model) or (model_catalog.get_model("claude_cli", model) or {}).get("context_window")
            # The catalog says 1M for current models, yet that same chat (~250k-330k tokens) was refused as
            # "Prompt is too long": a subscription session can run on a smaller window. Replay against the
            # standard window, never more.
            window = min(window or DEFAULT_REPLAY_WINDOW, DEFAULT_REPLAY_WINDOW)
        elif endpoint.get("kind") == "local":
            window = endpoint.get("num_ctx")
        elif endpoint.get("kind") == "api":
            window = (model_catalog.api_context_capacity(endpoint.get("base_url"), model) or {}).get("window")
    except Exception:
        logger.exception("could not look up the window of %s", model)
    return window if isinstance(window, int) and window > 0 else DEFAULT_REPLAY_WINDOW


def _replay_budget_chars(endpoint: dict, session_id: Optional[str] = None) -> int:
    """How many characters of earlier conversation one request may carry: a third of the model's window."""
    return _model_window_tokens(endpoint, session_id) * CHARS_PER_TOKEN // REPLAY_WINDOW_SHARE


def _clip_middle(text: str, limit: int) -> str:
    """`text` cut to about `limit` characters, keeping its start and its end around a marker."""
    if len(text) <= limit:
        return text
    marker = f"\n[... clipped {len(text) - limit:,} characters from the middle ...]\n"
    room = max(0, limit - len(marker))
    head = room * 2 // 3
    return text[:head] + marker + (text[len(text) - (room - head):] if room - head else "")


def _fit_replay(messages: list[dict], budget: int) -> tuple[str, int]:
    """(the transcript text, how many earlier messages were left out) for `messages` replayed into a fresh
    model session within `budget` characters. The newest messages are kept whole; a compaction summary
    (always first) is always kept; the newest message alone is clipped rather than dropped when it is too
    big. Within budget the text is exactly what a full replay was."""
    lines = [f'{m["role"]}: {sent_text(m)}' for m in messages]
    if sum(len(line) + 2 for line in lines) <= budget:
        return "\n\n".join(lines), 0
    pinned = 1 if messages and (messages[0].get("content") or "").startswith(COMPACTED_NOTE_MARKER) else 0
    room = budget - sum(len(line) + 2 for line in lines[:pinned])
    kept: list[str] = []
    for line in reversed(lines[pinned:]):
        if len(line) + 2 <= room:
            kept.append(line)
            room -= len(line) + 2
        elif not kept:
            kept.append(_clip_middle(line, max(room, budget // 4)))
            break
        else:
            break
    kept.reverse()
    return "\n\n".join(lines[:pinned] + kept), len(lines) - pinned - len(kept)


def _omitted_note(count: int) -> str:
    return (f"[{count} earlier message{'s' if count != 1 else ''} of this chat are not included here to fit the "
            "model's context. They are still stored; search them with search_sessions and this_chat set "
            "(--this_chat for the command-line tool) if you need a detail.]\n\n")


def _prime_with_history(session_id: str, just_created: bool, endpoint: dict, full_text: str,
                        brain: Optional[AnyBrain] = None) -> str:
    """A freshly (re)connected Claude-CLI Brain starts with zero memory of
    this session's prior turns — the Claude Agent SDK only keeps conversation
    state in-process, so a server restart (or any brain eviction) silently
    drops everything already said in this chat. That includes course-material
    notes school_service.sync_course_memory() seeds via append_message: those
    are written straight to the session's saved transcript WITHOUT ever going
    through a real brain turn, on the assumption (see that module's docstring)
    that "the note only becomes something the model actually reads once the
    user sends a real message" — true only if something actually replays the
    transcript, which nothing did. ExternalBrain already seeds its history on
    connect (its `history=` param); this is the same idea for the Claude-CLI
    path, applied once per (re)connect rather than every turn so a
    long-running session pays this cost only after it's actually needed."""
    if not just_created or endpoint["kind"] != "claude_cli":
        return full_text
    if isinstance(brain, Brain) and brain.resume_session_id:
        # Resumed: the CLI already holds the conversation up to the point it
        # last saw. Hand over only what was saved after that without going
        # through it - a seeded course note, a stopped reply - normally
        # nothing. The current message (saved last) is excluded.
        session = session_manager.get_session(session_id) or {}
        unseen = session.get("messages", [])[session.get("claude_synced_through", 0):-1]
        unseen = [m for m in unseen if m.get("content")]
        if not unseen:
            return full_text
        transcript, omitted = _fit_replay(unseen, _replay_budget_chars(endpoint, session_id))
        brain.replays_history = True
        return (
            "[Messages added to this chat since your last turn, for context:]\n\n"
            f"{_omitted_note(omitted) if omitted else ''}{transcript}\n\n[End of added messages. Current message:]\n{full_text}"
        )
    prior = session_manager.effective_messages(session_id, exclude_last=True)
    if not prior:
        return full_text
    transcript, omitted = _fit_replay(prior, _replay_budget_chars(endpoint, session_id))
    if isinstance(brain, Brain):
        brain.replays_history = True
    return (
        "[This chat has history from before this connection — context from "
        f"earlier in this same conversation, for your reference:]\n\n{_omitted_note(omitted) if omitted else ''}{transcript}"
        f"\n\n[End of prior context. Current message:]\n{full_text}"
    )


def _remember_claude_session(session_id: str, brain: Optional[AnyBrain], cancelled: bool = False,
                             succeeded: bool = True) -> None:
    """Record which CLI session a Claude chat's turns run in, and that it has
    now seen every saved message, so the next connect resumes instead of
    replaying. Called after a turn is saved.

    A stopped turn still counts as seen: the CLI received the message. A
    turn that failed on a resumed session that never completed a turn is
    the one case that forgets the session, so a broken resume cannot keep
    failing every message after it."""
    if getattr(brain, "recovered", False):
        return  # A fallback's native session id must never replace the pin's.
    brain = getattr(brain, "actual", brain)
    if not isinstance(brain, Brain):
        return
    if not succeeded and not cancelled:
        if brain.cli_session_id is None and brain.resume_session_id:
            session_manager.set_claude_session(session_id, None)
        return
    cli_id = brain.cli_session_id or (brain.resume_session_id if cancelled else None)
    if cli_id:
        session = session_manager.get_session(session_id) or {}
        session_manager.set_claude_session(session_id, cli_id, len(session.get("messages", [])))


def _chip_owner(session_id: str) -> Optional[str]:
    """The chat's owner (trusted state, as the tools resolve it), so a chip names the account a call really used."""
    try:
        return tool_registry._tab_task_owner(tool_registry.ToolContext(session_id=session_id))
    except Exception:
        return None


def _connector_chips(tally, session_id: Optional[str] = None, is_admin: bool = False) -> dict:
    """The connector calls a turn made, kept on its reply for the chat's inline chips (core/connector_products.py):
    product, account and what each did, never what it returned. Nothing when it used no connector."""
    try:
        chips = connector_products.chips_for_timeline(tally.timeline, _chip_owner(session_id) if session_id else None, is_admin)
    except Exception:
        logger.exception("could not describe a turn's connector calls")
        chips = []
    return {"connectors": chips} if chips else {}


def _app_extra(context, tally) -> dict:
    """What the turn's connected apps returned (core/app_results.py), kept on its reply. Nothing while that is off."""
    try:
        return app_results.take(context, tally.timeline)
    except Exception:
        logger.exception("could not keep a turn's app results")
        return {}


def _work_extra(tally, reply: str, session_id: Optional[str] = None, is_admin: bool = False) -> dict:
    """The steps a turn took (core/work_steps.py), kept on its reply for the chat's work strip: names, kinds, targets
    and outcomes, never what a tool returned. Nothing when it made no tool call."""
    try:
        owner = _chip_owner(session_id) if session_id else None
        from core import host_features
        work = work_steps.build(tally.timeline, tally.chars_at, reply, _forge_tool_summary,
                                lambda name, detail: connector_products.chip_for(name, detail, owner, is_admin),
                                times=host_features.enabled("step_times"), quiet=getattr(tally, "quiet", None))
    except Exception:
        logger.exception("could not describe a turn's steps")
        return {}
    return {"work": work} if work else {}


def _tool_rounds(brain: Optional[AnyBrain], endpoint: dict) -> Optional[dict]:
    """An OpenAI-compatible turn's tool calls and results, as saved on its
    reply so a reconnect can replay them (see ExternalBrain._seed). Tagged
    with the endpoint because only that endpoint gets them back. None for
    the CLI brains, which keep their own tool history."""
    brain = getattr(brain, "actual", brain)
    rounds = getattr(brain, "last_tool_rounds", None) if isinstance(brain, ExternalBrain) else None
    if not rounds:
        return None
    return {"tool_rounds": {"endpoint_id": endpoint["id"], "messages": list(rounds)}}


_STALL_WORDS = ("produced no output", "without finishing a message", "timed out waiting for a response")


def stall_error(error: BaseException) -> bool:
    """True when a brain's own watchdog stopped the turn for going quiet (Codex's silence limit, the Claude
    watchdog), not because the provider returned an error."""
    text = str(error).lower()
    return any(word in text for word in _STALL_WORDS)


def start_refusal(error: BaseException) -> str | None:
    """Words for the person when a turn failed before it began for a reason that is theirs to fix (machine access
    refused, a usage limit), else None. Coarse on purpose: never the raw error text."""
    from core import accounts, bot_policy
    if isinstance(error, (accounts.MachineAccessDenied, bot_policy.MachineAccessNeeded)):
        return "This account has no machine access, so the turn could not start."
    if runs.limit_kind(str(error)) == "usage":
        return "A usage limit stopped the turn from starting."
    return None


def failure_kind(error: BaseException) -> str:
    """Expose only a coarse provider failure category, never raw exception text."""
    if isinstance(error, (HTTPException, ValueError)) or busy_store(error):
        return "request_error"
    return "rate_limited" if _limit_kind(error) else "model_error"


def _limit_kind(error: BaseException) -> Optional[str]:
    said = getattr(error, "cause", None) or error   # what stood behind a bot's backups (services/bot_fallback.py)
    return runs.limit_kind(f"{type(said).__name__} {said}")


async def _limit_extra(error: BaseException, endpoint: dict) -> dict:
    """{"failure_limit": {"resets_at"}} for a turn the account's usage limit stopped; the time only when Kairos knows it."""
    if failure_kind(error) != "rate_limited" or _limit_kind(error) != "usage":
        return {}
    from services import bot_limit_resets
    try:
        resets_at = await asyncio.to_thread(bot_limit_resets.blocked_until, endpoint["id"])
    except Exception:
        logger.exception("the reset time of a usage limit could not be read")
        resets_at = None
    error.limit_resets_at = resets_at   # for failure_words, which has only the error
    return {"failure_limit": {"resets_at": resets_at}}


def failure_words(error: BaseException) -> str:
    """What the person reads when a turn failed, never the raw error text. One wording for the live feed and the stream."""
    kind = failure_kind(error)
    if kind == "rate_limited":
        if _limit_kind(error) != "usage":
            return "The selected model is rate limited. Choose another model to retry."
        at = getattr(error, "limit_resets_at", None)
        when = f" It resets at {_clock_words(at)}." if at else ""
        return f"The selected model reached its usage limit.{when} Choose another model to go on now."
    if kind == "request_error":
        from services.bot_model_turn import NoPictures
        if isinstance(error, NoPictures):
            return str(error)
        return user_error_message(error) or "The message could not be completed. Check its attachments and references before retrying."
    return user_error_message(error) or \
        "The selected model failed. Check its connection or choose another model. Any partial reply has been saved."


def _clock_words(at: float) -> str:
    """'3:00 PM', with the day when it is not today."""
    moment = datetime.fromtimestamp(at)
    clock = moment.strftime("%I:%M %p").lstrip("0")
    return clock if moment.date() == datetime.now().date() else f"{clock} on {moment.strftime('%A')}, {moment.strftime('%b')} {moment.day}"


CONTEXT_TOO_LONG_MESSAGE = ("This chat is too long for the selected model to read. Press Compact to shorten it, "
                            "or start a new chat. Nothing was lost; the full chat is still stored.")


def user_error_message(error: BaseException) -> Optional[str]:
    """Plain words for the failures the person can fix: a file another program holds, a Claude Code turn whose prompt did
    not fit the model's window, a model that cannot use tools, and a Codex turn that stopped after it had acted. None for every other error, which keeps its usual message."""
    held = busy_store(error)
    if held:
        return (f"{os.path.basename(held.path)} is in use by another program, so Kairos could not go on. Try again in a "
                "moment. Any partial reply has been saved.")
    if isinstance(error, RuntimeError) and "unsuccessful turn" in str(error) and runs.error_class(str(error)) == "overflow":
        return CONTEXT_TOO_LONG_MESSAGE
    from core.codex_brain import StoppedShort
    from core.providers.openai_compatible import CannotUseTools
    return str(error) if isinstance(error, (CannotUseTools, StoppedShort)) else None    # Kairos's own words: why, and which steps ran


def _user_message_extra(references: list[dict] | None, attachment_ids: list[str] | None) -> dict:
    extra = {"references": references} if references else {}
    if attachment_ids:
        saved = []
        for item in attachment_ids:
            info = attachments.staged_file_info(item)
            entry = {"id": item, "filename": info[1] if info else "Attachment"}
            if info:
                # The same link _apply_attachments records for this chat, so
                # the bubble can open the file in the media viewer.
                entry["url"] = chat_files.local_url(attachments.staging_dir(), Path(info[0]).name)
            saved.append(entry)
        extra["attachments"] = saved
    return extra


def _apply_attachments(session_id: str, text: str, attachment_ids: list[str] | None) -> str:
    """Copies staged attachments into the session's active cwd (workspace if
    set, else the vault) and appends a note listing their paths so the
    agent's own cwd-scoped file tools can read them — see core/attachments.py."""
    if not attachment_ids:
        return text
    session = session_manager.get_session(session_id) or {}
    cwd = session.get("workspace_dir") or resolve_vault_dir()
    names, warnings = attachments.resolve_for_turn(attachment_ids, session_id, cwd)
    for attachment_id in attachment_ids:
        original = attachments.staged_file_info(attachment_id)
        if original:
            path, display_name = original
            chat_files.record_local(session_id, attachments.staging_dir(),
                                    Path(path).name, "attachment", display_name, names)
    if not names:
        return text
    note = "\n\n[Attached file(s), read with your file tools relative to your working directory: " + ", ".join(names) + "]"
    if warnings:
        note += " (" + "; ".join(warnings) + ")"
    return text + note


def takes_pictures(session_id: str, *, now: bool = False) -> bool:
    """Whether a picture sent here can reach the model that answers; a bot that picks its model sends it to one that can."""
    from services import bot_model_turn
    problem = bot_model_turn.picture_problem(session_manager.get_session(session_id) or {}, now=now)
    if problem is not None:
        return not problem
    endpoint = _resolve_endpoint(session_id)
    return bool(endpoint) and _sees(endpoint)


def _sees(endpoint: dict) -> bool:
    return endpoint["kind"] not in ("local", "api") or bool(endpoint.get("supports_images", False))


def validate_image_attachments(session_id: str, attachment_ids: list[str] | None, model_key: str | None = None,
                               answer_by: str | None = None) -> list[str]:
    """model_key: the model asked for this answer only; answer_by "kairos": Kairos answers it, not the chat's bot."""
    for item in attachment_ids or []:
        if not attachments.staged_file_info(item):
            raise ValueError("An attachment is no longer available; attach it again.")
    images = attachments.image_ids(attachment_ids)
    if not images:
        return []
    if len(images) > 4:
        raise ValueError("Attach at most four images in one message.")
    size = sum(os.path.getsize(attachments.staged_file_info(item)[0]) for item in images)
    if size > 15 * 1024 * 1024:
        raise ValueError("Images in one message must total 15 MB or less.")
    from services import bot_model_turn
    session = session_manager.get_session(session_id) or {}
    if answer_by != "kairos":
        problem = bot_model_turn.picture_problem(session, model_key)
        if problem:
            raise bot_model_turn.NoPictures(problem)
        if problem is not None:
            return images
    from core import chat_bot
    if answer_by == "kairos" and chat_bot.attached(session):   # his turn has not begun, so the chat still stands on the bot's model
        endpoint = model_endpoints.get_endpoint(chat_bot.for_kairos(session)["model_endpoint_id"] or "")
    else:
        endpoint = _resolve_endpoint(session_id)
    if not endpoint:
        raise ValueError("Choose a model before sending an image.")
    if not _sees(endpoint):
        raise bot_model_turn.NoPictures("This model is not marked as accepting images. Enable image input for it in Settings > Models and voice > Models and connections, or choose a vision model.")
    return images


def _with_pictures(brain, endpoint: dict, text: str, image_ids: list[str]) -> str | list[dict]:
    """The turn's message in the shape its model reads. A bot with backups shapes it for each model it tries."""
    if isinstance(brain, _BotRecovery):
        brain.image_ids = image_ids
        return text
    return _vision_input(endpoint, text, image_ids)


def _vision_input(endpoint: dict, text: str, image_ids: list[str]) -> str | list[dict]:
    if image_ids and endpoint["kind"] in ("local", "api"):
        return attachments.openai_image_content(text, image_ids)
    return text


# Spoken replies are heard, not read, and David's note after the first real
# Open Mic session was that the answers were far too long for a back-and-forth
# (2026-09-15). This is the same instinct as voice-line's SPOKEN_DISCIPLINE,
# cut down hard: voice-line is a standalone assistant that has to fill dead air
# during tool calls, whereas an Open Mic chat is a conversation where the other
# person is waiting to speak.
#
# Deliberately brief. A long style preamble on every turn competes with the
# actual message for attention and eats the context window a spoken session
# fills quickly anyway.
OPEN_MIC_DISCIPLINE = (
    "\n\n[This is a live spoken conversation. " + voice_style.VOICE_STYLE + " Keep it to a couple of sentences: "
    "the answer, not the reasoning. If a real answer genuinely needs length, say the short version aloud and offer the rest.]"
)


# What a person actually heard of an Open Mic reply they talked over, per session, until the next turn uses it.
_open_mic_heard: dict = {}


def note_open_mic_heard(session_id: str, sentences: list) -> None:
    """The sentences of the last spoken reply that began to play before the person interrupted (an empty list = none).
    The next turn tells the model, so it continues from there instead of repeating or assuming the rest was heard."""
    said = " ".join(str(item).strip() for item in (sentences or []) if str(item).strip())[:4000]
    _open_mic_heard[session_id] = said


def _apply_open_mic_discipline(session_id: str, full_text: str) -> str:
    """Appends the spoken-reply instruction when this session is in Open Mic.

    Applied to what is SENT, never to what is stored — same split as
    _apply_attachments above. The transcript keeps the user's actual words, so
    leaving Open Mic (and the summary that follows) sees a clean conversation
    rather than one with a style note bolted onto every line.

    Re-sent each turn rather than once at connection: the brain is long-lived,
    and a single instruction at the top of a spoken session is reliably
    forgotten by the tenth exchange, which is exactly when the replies growing
    long is most annoying.
    """
    session = session_manager.get_session(session_id) or {}
    if not session.get("open_mic"):
        return full_text
    engine_idle.open_mic(session_id, True)          # also after a restart with Open Mic still on
    heard = _open_mic_heard.pop(session_id, None)
    if heard is None:
        return full_text + OPEN_MIC_DISCIPLINE
    cut = (f'The person talked over your last spoken reply and heard only this of it: "{heard}" [interrupted]. '
           "Carry on from there instead of repeating it, and do not assume the rest was heard." if heard else
           "The person talked over your last spoken reply before they heard any of it. Do not assume any of it landed.")
    return full_text + OPEN_MIC_DISCIPLINE[:-1] + " " + cut + "]"


BOT_SETUP_INSTRUCTIONS = (
    "[The person ran /setup. Help them set you up, here in this conversation.\n"
    "1. Ask at most four questions, and only the ones that matter: what your job is, when you should work, "
    "which accounts or services you need, and which folder you work in. Skip any you can already answer.\n"
    "2. Before changing anything, say exactly what you will change, and wait for the person to agree.\n"
    "3. Then apply it with agent_configure_self. You may set only your job (role), blurb, standing "
    "instructions (soul), delivery channel, and one routine. Each change returns a receipt the person can undo.\n"
    "4. You cannot change your peers, permissions, tools, model, daily cap, or whether you are on. If any "
    "of those is needed, say so plainly.\n"
    "5. Finish with what the person must do by hand: sign-ins, connecting accounts, choosing a folder, "
    "granting peers.]"
)


def session_manager_store_message(session_id: str, index: int) -> Optional[dict]:
    try:
        return session_store.get_message(session_id, index)
    except Exception:
        return None


def _prepare_sent_text(session_id: str, index: int, text: str, attachment_ids: list[str] | None,
                       reference_context: str = "", turn_note: str = "") -> str:
    """The user message as the model receives it - the attachment note and
    Open Mic instruction added - recorded beside the saved message so every
    later replay sends the same text (see SessionManager.record_sent_text).
    Deliberately before _prime_with_history: that wrapper is a one-off for
    a fresh connection, not part of the message."""
    # /setup in a bot's own chat is self-configuration: the bot receives the
    # instructions, the transcript keeps the command (Agents 2.0, 2026-10-14).
    # Everywhere else /setup is handled in the browser and never arrives here.
    model_text = text
    agent_id = _turn_session(session_id).get("agent_id")
    if agent_id:
        from services import bot_skills, bot_skill_learning, bot_turn_context
        scope = bot_turn_context.scope_for_session(session_id)
        model_text = bot_skill_learning.expand_learn(text) or bot_skills.expand_command(scope, text) or text
    command, _, job = text.strip().partition(" ")
    if command.lower() == "/setup" and (session_manager.get_session(session_id) or {}).get("agent_id"):
        from services import bot_setup
        from services.agent_service import agent_service
        agent = agent_service.get(session_manager.get_session(session_id)["agent_id"])
        if agent:
            model_text = bot_setup.brief(agent, job.strip())
    # A nested chat's brief or report header (services/chat_family.py) goes out as an attributed note, as every
    # replay of it does (session_manager.family_note), never as the person's words.
    stored = session_manager_store_message(session_id, index)
    model_text = (family_note(stored) if stored else None) or model_text
    sent = _apply_open_mic_discipline(session_id, _apply_attachments(session_id, model_text, attachment_ids) + reference_context)
    sent += turn_apps.note(session_id)   # the connected app the person chose for this message, in Kairos's own words
    sent += turn_note  # a private instruction for this turn only (goal mode), kept with the message
    if (session_manager.get_session(session_id) or {}).get('forge'):
        from services.forge_sessions import forge_sessions
        sent += forge_sessions.repo_context(session_id)
    from core import addons
    if addons.enabled('roblox'):
        # An add-on's extra context is optional: a broken or missing add-on is logged, never the end of the turn.
        try:
            sent += addons.module('roblox_style').context(session_id, text)
        except Exception:
            logger.warning("the Roblox add-on context was skipped for chat %s", session_id, exc_info=True)
    from services import know_how_lookup   # saved how-tos that fit this message (host feature know_how_lookup)
    sent += know_how_lookup.for_session(session_id, text)
    session_manager.record_sent_text(session_id, index, text, sent)
    if (session_manager.get_session(session_id) or {}).get('forge'):
        forge_sessions.mark_repo_context_loaded(session_id)
    session_manager.record_image_attachments(session_id, index, attachments.image_ids(attachment_ids))
    return sent


async def send_message(session_id: str, text: str, attachment_ids: list[str] | None = None,
                       is_admin: bool = False, reference_context: str = "",
                       references: list[dict] | None = None, *, claimed: bool = False, owners_word: bool = False) -> str:
    # owners_word: a channel's owner wrote it, alone with Kairos (core/runs.py RunContext).
    # Every line logged during the turn names this chat (core/logs.py), so the
    # Logs view can pull out one conversation's trail.
    tag = log_files.set_log_tag(session_id)
    try:
        if claimed:
            with chat_scope.turn(session_id, references), turn_apps.turn(session_id, references, text):
                return await _send_message(session_id, text, attachment_ids, is_admin, reference_context, references, owners_word)
        async with session_operation(session_id):
            with chat_scope.turn(session_id, references), turn_apps.turn(session_id, references, text):   # the part this message limits its change to, until it is over
                return await _send_message(session_id, text, attachment_ids, is_admin, reference_context, references, owners_word)
    finally:
        session = _turn_session(session_id)
        if session.get("agent_id"):
            from services.agent_handoff import close_batch
            close_batch(session["agent_id"], session_id=session_id)
        log_files.reset_log_tag(tag)


def _taint_turn(session_id: str, brain, reference_context: str) -> None:
    """Untrusted text in this turn's input makes its shell commands ask first:
    an attached reference, or a chat with outside text in its own history: a tab
    marked it, or people write in it through a channel (session_manager_store.turn_mark). Codex bots whose
    tools go through Kairos's broker (core/codex_app_turn.py) read it too
    (security re-review, 2026-11-17)."""
    if isinstance(brain, _BotRecovery):
        brain.reference_context = reference_context
        return
    if not isinstance(brain, (Brain, ExternalBrain, CodexBrain)):
        return
    marked = session_store.turn_mark(session_manager.get_session(session_id) or {})
    if marked:
        brain.pending_reference_taint = str(marked)
    elif reference_context:
        brain.pending_reference_taint = True
    else:
        from core import full_autonomy
        earlier = full_autonomy.earlier_outside(session_id)
        if earlier:
            brain.pending_reference_taint = earlier


def _hand_off_references(session_id: str, text: str, attachment_ids: list[str] | None, is_admin: bool,
                         reference_context: str, references: list[dict] | None,
                         accepted_index: int | None = None) -> list[dict] | None:
    agents = list(dict.fromkeys(ref.get("id") for ref in (references or []) if ref.get("kind") == "agent"))
    if not agents:
        return None
    if ((session_manager.get_session(session_id) or {}).get('forge') or {}).get('mode') == 'plan':
        raise ValueError('Forge Plan mode cannot hand work to an agent.')
    from services.agent_service import agent_service
    from services.agent_handoff import hand_off, recent_context
    if not is_admin:
        raise ValueError("Only admins can hand work to agents")
    if sum(ref.get("kind") != "artifact_comment" for ref in references) > 5 or any(not isinstance(agent_id, str) or agent_service.get(agent_id) is None for agent_id in agents):
        raise ValueError("Select existing agents, with at most 5 references")
    if not text.strip() and not attachment_ids:
        raise ValueError("Say what work to hand over")
    context = recent_context(session_id)
    if accepted_index is None:  # a Bots send already saved its message at admission
        session_manager.append_message(session_id, "user", text, extra=_user_message_extra(references, attachment_ids))
    work = _apply_attachments(session_id, text, attachment_ids) + reference_context
    return [hand_off(agent_id, work, session_id, context) for agent_id in agents]


async def _send_message(session_id: str, text: str, attachment_ids: list[str] | None = None,
                        is_admin: bool = False, reference_context: str = "",
                        references: list[dict] | None = None, owners_word: bool = False) -> str:
    from services.chat_background import settle
    await settle(session_id)
    handed = _hand_off_references(session_id, text, attachment_ids, is_admin, reference_context, references)
    if handed is not None:
        return "\n".join(f"Handed to {event['agent_name']}." + (f" {event['note']}" if event['note'] else "") for event in handed)
    image_ids = validate_image_attachments(session_id, attachment_ids)
    await _refresh_bot_prompt(session_id)
    from services import bot_model_turn, chat_context_queue
    picked = await bot_model_turn.before_chat(session_id, text, images=bool(image_ids))   # a bot that picks its model
    scope = await _memory_turn_start(session_id, text)
    await _compact_if_nearly_full(session_id, text, extra_chars=len(reference_context or ""), images=len(image_ids or []))
    await chat_context_queue.apply(session_id)   # a rebuild the person queued (host feature context_rebuild_queue)
    index = session_manager.append_message(session_id, "user", text,
                                           extra=_user_message_extra(references, attachment_ids))
    endpoint = _resolve_endpoint(session_id)
    if endpoint is None:
        session_manager.append_message(session_id, "assistant", NO_MODEL_MESSAGE)
        return NO_MODEL_MESSAGE

    full_text = _prepare_sent_text(session_id, index, text, attachment_ids, reference_context)
    context = _run_context(session_id, endpoint, is_admin, picked, owners_word=owners_word)
    brain, just_created = await _turn_brain(session_id, endpoint, is_admin, context)
    _taint_turn(session_id, brain, reference_context)
    primed = _prime_with_history(session_id, just_created, endpoint, full_text, brain)
    from services import bot_turn_context
    prepared = await _turn_resources(scope, text, endpoint, just_created, brain)
    full_text = _with_pictures(brain, endpoint, bot_turn_context.apply(prepared, primed), image_ids)
    session = session_manager.get_session(session_id) or {}
    usage = None
    tally = runs.Tally()
    writes = runs.SuccessfulWrites()
    try:
        async with file_checkpoints.around_turn(f"chat:{session_id}", session.get("workspace_dir"),
                                                 bot=bool(_turn_session(session_id).get("agent_id"))) as checkpoint:
            async def note_write(item):
                if checkpoint and (targets := writes.targets(item)):
                    from services import chat_workspace
                    await asyncio.to_thread(chat_workspace.note_write, session_id, checkpoint["id"], targets,
                                            checkpoint_id=checkpoint["id"])

            outcome = await runs.complete(brain, full_text, context, tally, on_event=note_write)
        reply, usage = outcome.text, outcome.usage
        if not _goal_turn(text):
            reply = goal_block.strip(reply)      # Discord, Telegram and other channel replies (core/goal_block.py)
    except CLIJSONDecodeError:
        logger.error("chat %s: a CLI response exceeded the %d-byte transport buffer%s", session_id,
                     brain_module.MAX_CLI_LINE_BYTES, _oversized_file_note(session_id) or " (no oversized file found)")
        await close_session_brain(session_id)
        reply = ATTACHMENT_TOO_LARGE_MESSAGE + _oversized_file_note(session_id)
    except Exception:
        _remember_claude_session(session_id, brain, succeeded=False)
        _turn_done(scope, context, "failed", text, "")
        _learn_from_turn(session_id, brain, tally, text, "", "failed", context)
        await close_session_brain(session_id)
        raise
    endpoint = getattr(brain, "endpoint", endpoint)
    _record_turn_telemetry(session_id, endpoint, brain, usage)
    reply = _proof_reply(session_id, reply)   # "sent" only with a message id (field report item 25)
    session_manager.append_message(session_id, "assistant", reply,
                                   extra={**(_tool_rounds(brain, endpoint) or {}), "run_id": context.run_id,
                                          **_recovery_extra(brain), **_pick_extra(context), **_answered_by(session_id),
                                          **_connector_chips(tally, session_id, is_admin), **_app_extra(context, tally),
                                          **_work_extra(tally, reply, session_id, is_admin)})
    _remember_claude_session(session_id, brain)
    _turn_done(scope, context, "done", text, reply)
    _learn_from_turn(session_id, brain, tally, text, reply, "done", context)
    _reply_hook(session_id, endpoint, text, reply)
    prepare_compaction_ahead(session_id)
    _handoff_if_long(session_id)
    return reply


def _goal_turn(text, turn_note: str = "") -> bool:
    """A "Work until done" step: its prompt or private note carries the goal control line's format."""
    return goal_block.OPEN in (text if isinstance(text, str) else "") or goal_block.OPEN in (turn_note or "")


def _reply_text(parts: list[str], goal_turn: bool) -> str:
    """The reply as saved: without any goal block, except in a goal turn, whose runner reads and removes its own."""
    reply = "".join(parts)
    return reply if goal_turn else goal_block.strip(reply)


def _reply_hook(session_id: str, endpoint: dict, message: str, reply: str) -> None:
    """chat.reply for the person's lifecycle hooks (services/hook_service.py)."""
    from services.hook_service import hook_service
    session = session_manager.get_session(session_id) or {}
    from core import tab_hooks
    try:
        tab_hooks.emit_chat_turn(session, message, reply)
    except Exception:
        logger.exception("Passive tab chat receipt failed")
    hook_service.emit("chat.reply", {"source": "agent" if session.get("agent_id") else "chat", "session_id": session_id,
                                     "title": session.get("title") or "", "agent_id": session.get("agent_id"),
                                     "model": endpoint.get("name"), "message": message, "reply": reply})


async def _refresh_bot_prompt(session_id: str) -> None:
    """At a turn boundary, pick up a changed bot profile (Bots Phase 1). The
    cached identity text is replaced only when the effective bytes changed,
    and the old brain is closed first so the next one is built from the new
    text. An unchanged profile keeps its exact bytes (and the prompt cache).
    Phase 2: the text is identity only. Notes, topics and recent work are
    resource context added per turn (services/bot_turn_context.py), so a chat
    that froze them in earlier is upgraded here, once, without touching any
    visible message."""
    session = session_manager.get_session(session_id) or {}
    agent_id = session.get("agent_id")
    if not agent_id:
        if session.get("attached_agent_id"):   # a bot answering in an ordinary chat: its present identity and model
            from services import chat_bot_service
            await chat_bot_service.prepare(session_id)
        return
    from services import bot_turn_context
    try:
        text = bot_turn_context.identity_text(agent_id, session_id)
    except Exception:
        logger.exception("could not build the identity text of bot %s", agent_id)
        return
    if not isinstance(text, str) or text == session.get("agent_prompt"):
        return
    await close_session_brain(session_id)
    session_manager.set_agent(session_id, agent_id, text)


async def reset_provider_state(session_id: str) -> None:
    """Drop a conversation's live brain and its provider resume state, so the next turn starts from the saved
    transcript. Used when memory is turned off, facts are forgotten or a skill is revoked: whatever a resumed
    provider session remembers of the old resources goes with it."""
    await close_session_brain(session_id)
    session_manager.set_claude_session(session_id, None)
    session_manager.set_codex_thread_id(session_id, None)
    session_manager.set_antigravity_conversation_id(session_id, None)


def has_provider_thread(session: Optional[dict]) -> bool:
    """Whether a sign-in of any kind would resume what it already read in this conversation."""
    from services.chat_context_queue import THREADS
    return any((session or {}).get(field) for field in THREADS.values())


async def reset_resumed_sessions(bot_id: str) -> None:
    """Every idle conversation of the bot is reset now; a busy one is reset before its next turn."""
    from services import bot_turn_context
    for sid in bot_turn_context.invalidate_bot(bot_id):
        if not is_busy(sid):
            bot_turn_context.take_reset(sid)
            await reset_provider_state(sid)


async def _memory_turn_start(session_id: str, text: str) -> Optional[dict]:
    """The notebook's part of a turn before the brain is chosen: a pending reset, then a direct "forget X" from
    the owner. Returns the turn's trusted scope, or None for an ordinary chat."""
    from services import bot_turn_context
    scope = bot_turn_context.scope_for_session(session_id)
    if scope is None:
        return None
    try:
        if bot_turn_context.take_reset(session_id):
            await reset_provider_state(session_id)
        elif has_provider_thread(session_manager.get_session(session_id)):
            # Access narrowed since the thread last read the resources: omission cannot revoke what it read, so the
            # provider thread is dropped and the turn rebuilds from the authorized saved transcript (audit row 9).
            removed = await asyncio.to_thread(bot_turn_context.narrowed_sections, scope)
            if removed:
                from services import bot_context_plan
                bot_context_plan.forget(session_id)
                await reset_provider_state(session_id)
                logger.info("chat %s: the provider thread was reset because %d section(s) were removed", session_id, len(removed))
        flags = bot_turn_context.bot_flags(scope["bot_id"])
        if flags["memory"] and bot_turn_context.owner_conversation(session_manager.get_session(session_id)):
            from services import bot_memory_upkeep
            term = bot_memory_upkeep.detect_forget(text)
            if term:
                await asyncio.to_thread(bot_memory_upkeep.forget, scope["bot_id"], scope["owner"], term)
                bot_turn_context.take_reset(session_id)
                await reset_provider_state(session_id)
    except Exception:
        logger.exception("the notebook could not prepare a turn of %s", session_id)
    return scope


async def _turn_resources(scope: Optional[dict], text: str, endpoint: dict, just_created: bool, brain):
    """The resource context of this turn (notebook, About you, skills, recall), or None. Also taints the brain
    when recalled or imported text is in it."""
    if scope is None:
        return None
    from services import bot_turn_context
    stateless = endpoint.get("kind") in ("api", "local")
    try:
        # The list an API or local brain sends every turn: with bot_context_rebuild on, what it already carries is
        # not sent again (services/bot_context_rebuild.py). The brain is idle here, between its turns.
        request = brain._messages if stateless and isinstance(brain, ExternalBrain) else None
        prepared = await asyncio.to_thread(bot_turn_context.prepare, scope, text, kind="chat",
                                           just_created=just_created, stateless=stateless,
                                           thread=f"{endpoint.get('kind')}:{endpoint.get('id')}", request=request)
    except Exception:
        logger.exception("resource context failed for %s", scope.get("session_id"))
        return None
    if prepared.taint and isinstance(brain, (Brain, ExternalBrain, CodexBrain)) and not brain.pending_reference_taint:
        brain.pending_reference_taint = prepared.taint
    return prepared


def _turn_done(scope: Optional[dict], context: runs.RunContext, status: str, text: str, reply: str) -> None:
    """The notebook's part after a turn, however it ended. Never raises into the chat."""
    if scope is None:
        return
    try:
        from core import full_autonomy
        from services import bot_turn_context
        rows = (session_manager.get_session(scope["session_id"]) or {}).get("messages") or []
        users = [i for i, m in enumerate(rows) if m.get("role") == "user"]
        last = rows[-1] if rows else {}
        user_ref = {"index": users[-1]} if users else {}
        if users and rows[users[-1]].get("bot_message_id"):
            user_ref = {"id": rows[users[-1]]["bot_message_id"]}
        if last.get("role") == "assistant" and last.get("bot_message_id"):
            reply_ref = {"id": last["bot_message_id"]}
        else:
            reply_ref = {"index": len(rows) - 1}
        # The connection a turn of the person's own ran on: its notes may be taken there (services/bot_memory_capture.py).
        typed = bool(users) and rows[users[-1]].get(full_autonomy.BY_PERSON) is True
        bot_turn_context.completed_turn(scope, run_id=context.run_id, status=status, user_text=text, reply=reply,
                                        user_ref=user_ref, reply_ref=reply_ref,
                                        typed_on=context.actual_model.get("endpoint_id", context.endpoint_id) if typed else None)
    except Exception:
        logger.exception("notebook turn bookkeeping failed for %s", scope.get("session_id"))


def _learn_from_turn(session_id: str, brain, tally, text: str, reply: str, status: str, context) -> None:
    """Hands a finished turn to shared know-how (host feature know_how_learner), and keeps whether a bot's turn read
    outside text (skill_sharing_by_level). Plain code; never raises."""
    try:
        from services import bot_skill_origin
        if bot_skill_origin.enabled():
            bot_skill_origin.note_turn(session_manager.get_session(session_id), context.run_id, brain)
    except Exception:
        logger.exception("could not keep what a turn of %s read", session_id)
    try:
        from services import know_how_learner
        if not know_how_learner.enabled():
            return
        know_how_learner.observe_session(session_id, brain, tally, text, reply, status, context)
    except Exception:
        logger.exception("know-how could not look at a turn of %s", session_id)


async def stream_message(session_id: str, text: str, attachment_ids: list[str] | None = None,
                         is_admin: bool = False, reference_context: str = "",
                         references: list[dict] | None = None, *, claimed: bool = False,
                         accepted_index: int | None = None, turn_note: str = "", person_here: bool = False) -> AsyncIterator[str]:
    """accepted_index: the user message is already saved (a Bots send accepted
    it before dispatch, services/bot_chat_service.py), so it is not appended
    again. turn_note: a private line sent to the model with this message only.
    person_here: the person sent this message and is there (core/runs.py RunContext)."""
    tag = log_files.set_log_tag(session_id)  # see send_message
    try:
        stream = _stream_message(session_id, text, attachment_ids, is_admin, reference_context,
                                 references, accepted_index, turn_note, person_here)
        if claimed:
            async with contextlib.aclosing(stream):
                with chat_scope.turn(session_id, references), turn_apps.turn(session_id, references, text):
                    async for chunk in stream:
                        yield chunk
        else:
            async with session_operation(session_id), contextlib.aclosing(stream):
                with chat_scope.turn(session_id, references), turn_apps.turn(session_id, references, text):
                    async for chunk in stream:
                        yield chunk
    finally:
        session = _turn_session(session_id)
        if session.get("agent_id"):
            from services.agent_handoff import close_batch
            close_batch(session["agent_id"], session_id=session_id)
        log_files.reset_log_tag(tag)


async def _stream_message(session_id: str, text: str, attachment_ids: list[str] | None = None,
                          is_admin: bool = False, reference_context: str = "",
                          references: list[dict] | None = None, accepted_index: int | None = None,
                          turn_note: str = "", person_here: bool = False) -> AsyncIterator[str]:
    from services.chat_background import settle
    await settle(session_id)
    handed = _hand_off_references(session_id, text, attachment_ids, is_admin, reference_context, references,
                                  accepted_index)
    if handed is not None:
        yield {"handoffs": handed}
        return
    image_ids = validate_image_attachments(session_id, attachment_ids)
    await _refresh_bot_prompt(session_id)
    from services import bot_model_turn, chat_context_queue
    try:
        picked = await bot_model_turn.before_chat(session_id, text, images=bool(image_ids))   # a bot that picks its model
    except bot_model_turn.ModelsUnavailable as gone:
        if not LIVE_STEPS.get():
            raise   # nobody can start this one again later: its caller says so
        if accepted_index is None:
            accepted_index = session_manager.append_message(session_id, "user", text,
                                                            extra=_user_message_extra(references, attachment_ids))
        yield {"model_hold": {"states": gone.states, "index": accepted_index}}
        return
    except bot_model_turn.NoPictures:   # the message stays in the chat, with why it was not answered
        if accepted_index is None:
            session_manager.append_message(session_id, "user", text, extra=_user_message_extra(references, attachment_ids))
        raise
    if picked:
        yield {"model_pick": {k: v for k, v in picked.items() if not k.startswith("_")}}
    scope = await _memory_turn_start(session_id, text)
    await _compact_if_nearly_full(session_id, text, extra_chars=len(reference_context or ""), images=len(image_ids or []))
    await chat_context_queue.apply(session_id)   # a rebuild the person queued (host feature context_rebuild_queue)
    if accepted_index is None:
        index = session_manager.append_message(session_id, "user", text,
                                               extra=_user_message_extra(references, attachment_ids))
    else:
        index = accepted_index
    endpoint = _resolve_endpoint(session_id)
    if endpoint is None:
        if LIVE_STEPS.get():   # only a turn chat_live runs reads and clears the flag, so only it may set it
            from core import default_model, model_endpoints
            START_REFUSED[session_id] = NO_MODEL_REASON if model_endpoints.list_endpoints() else default_model.CONNECT
        session_manager.append_message(session_id, "assistant", NO_MODEL_MESSAGE)
        yield NO_MODEL_MESSAGE
        return

    reply_parts: list[str] = []
    # A goal turn's control line is read from the saved reply (services/bot_goal_runs.py) and kept out of the live
    # text by its own filter; any other turn never shows or saves a goal block (core/goal_block.py).
    goal_turn = _goal_turn(text, turn_note)
    shown = None if goal_turn else goal_block.StreamFilter()
    tally = runs.Tally()
    brain = None
    provider_started = False
    provider_failed = False
    oversized_note = ""
    context = _run_context(session_id, endpoint, is_admin, picked, person_here)
    tally.live, tally._call_began = context, context.started_at   # attempt rows as each call reports (Token §1)
    runs.enter(context)  # what the turn starts names it (core/helpers.py)
    try:
        full_text = _prepare_sent_text(session_id, index, text, attachment_ids, reference_context, turn_note)
        provider_started = True
        brain, just_created = await _turn_brain(session_id, endpoint, is_admin, context)
        _taint_turn(session_id, brain, reference_context)
        primed = _prime_with_history(session_id, just_created, endpoint, full_text, brain)
        from services import bot_turn_context
        prepared = await _turn_resources(scope, text, endpoint, just_created, brain)
        full_text = _with_pictures(brain, endpoint, bot_turn_context.apply(prepared, primed), image_ids)
        session = session_manager.get_session(session_id) or {}
        async with file_checkpoints.around_turn(f"chat:{session_id}", session.get("workspace_dir"),
                                                 bot=bool(_turn_session(session_id).get("agent_id"))) as checkpoint:
            if LIVE_STEPS.get():
                LIVE_CHECKPOINT.set(checkpoint)
            # Closed here, not left to garbage collection, so a stopped turn
            # has finished stopping before the code below judges the stop.
            async with contextlib.aclosing(_stream_with_permission_prompts(
                    session_id, brain, full_text, tally, checkpoint['id'] if checkpoint else None)) as stream:
                async for item in stream:
                    if isinstance(item, str):
                        reply_parts.append(item)
                        if shown is not None:
                            item = shown.feed(item)
                            if not item:
                                continue
                    elif isinstance(item, dict) and item.get("type") == "interim":
                        reply_parts.clear()
                        if shown is not None:
                            shown.reset()
                    yield item
                tail = shown.flush() if shown is not None else ""
                if tail:
                    yield tail
    except CLIJSONDecodeError:
        provider_failed = True
        # Which attachment overflowed the transport, if one did; recorded once
        # with the run at the end of the turn, as dev's flow does (2026-10-14).
        oversized_note = note = _oversized_file_note(session_id)
        logger.error("chat %s: a CLI response exceeded the %d-byte transport buffer%s", session_id,
                     brain_module.MAX_CLI_LINE_BYTES, note or " (no oversized file found)")
        await close_session_brain(session_id)
        reply_parts.append(ATTACHMENT_TOO_LARGE_MESSAGE + note)
        yield ATTACHMENT_TOO_LARGE_MESSAGE + note
    except BaseException as exc:
        # Includes explicit Stop and legacy stream cancellation: preserve the partial answer.
        # Tools that ran before the Stop really happened; keep them, or the
        # next turn would not know a note was already created.
        failed = isinstance(exc, Exception)
        waits = getattr(brain, "waits", None) if failed and not reply_parts and LIVE_STEPS.get() else None
        if waits is not None:
            # Every allowed model refused before it started (_ChoiceRecovery): nothing ran, so the job waits.
            runs.record(context, tally, "failed", detail=f"{type(exc).__name__}: {exc}")
            runs.leave(context)
            _turn_done(scope, context, "failed", text, "")
            await close_session_brain(session_id)
            yield {"model_hold": {"states": waits, "index": index}}
            return
        extra = _tool_rounds(brain, endpoint) or {}
        if failed:
            extra.update({"failure_kind": failure_kind(exc) if provider_started else "request_error",
                          "failure_model_endpoint_id": endpoint["id"],
                          "failure_model_name": endpoint["name"], "failure_had_tools": bool(extra)})
            if busy_store(exc):
                extra["failure_text"] = failure_words(exc)      # the chat says it later too, and blames no model
            if provider_started:
                extra.update(await _limit_extra(exc, endpoint))
        extra["run_id"] = context.run_id
        extra.update(_pick_extra(context))
        extra.update(_connector_chips(tally, session_id, is_admin))
        extra.update(_app_extra(context, tally))
        extra.update(_answered_by(session_id))
        partial = _reply_text(reply_parts, goal_turn)
        extra.update(_work_extra(tally, partial, session_id, is_admin))
        # Helpers this turn handed work to stop with it (core/helpers.py).
        helpers.stop_parent(f"chat:{session_id}")
        session_manager.append_message(session_id, "assistant", partial,
                                       status="failed" if failed else "interrupted", extra=extra)
        _remember_claude_session(session_id, brain, succeeded=False,
                                 cancelled=isinstance(exc, (asyncio.CancelledError, GeneratorExit)))
        stop = None
        if not failed and brain is not None:
            stop = await brain.cancel()
            logger.info("run %s (chat %s) stopped: %s, %s", context.run_id, session_id,
                        "confirmed" if stop.confirmed else "not confirmed", stop.how)
        runs.record(context, tally, "failed" if failed else "stopped", stop=stop,
                    detail=f"{type(exc).__name__}: {exc}" if failed else "")
        runs.leave(context)
        _turn_done(scope, context, "failed" if failed else "stopped", text, _reply_text(reply_parts, goal_turn))
        await close_session_brain(session_id)
        raise

    runs.leave(context)
    runs.record(context, tally, "failed" if provider_failed else "finished",
                detail=("the reply was too large for Claude Code's buffer"
                        + oversized_note.replace("\n\n", " ")) if provider_failed else "")
    endpoint = getattr(brain, "endpoint", endpoint)
    _record_turn_telemetry(session_id, endpoint, brain, tally.usage)
    reply = _reply_text(reply_parts, goal_turn)
    reply = _proof_reply(session_id, reply)   # "sent" only with a message id (field report item 25)
    session_manager.append_message(session_id, "assistant", reply,
                                   status="failed" if provider_failed else None,
                                   extra={**(_tool_rounds(brain, endpoint) or {}), "run_id": context.run_id, **_recovery_extra(brain), **_pick_extra(context), **_answered_by(session_id),
                                          **_connector_chips(tally, session_id, is_admin), **_work_extra(tally, reply, session_id, is_admin),
                                          **_app_extra(context, tally),
                                          **({"failure_kind": "model_error", "failure_model_endpoint_id": endpoint["id"],
                                              "failure_model_name": endpoint["name"]} if provider_failed else {})})
    _remember_claude_session(session_id, brain)
    _turn_done(scope, context, "failed" if provider_failed else "done", text, reply)
    _learn_from_turn(session_id, brain, tally, text, reply, "failed" if provider_failed else "done", context)
    if not provider_failed:
        _reply_hook(session_id, endpoint, text, reply)
        prepare_compaction_ahead(session_id)
        _handoff_if_long(session_id)


async def _stream_with_permission_prompts(session_id: str, brain, full_text: str, tally: runs.Tally,
                                          checkpoint_id=None):
    """Reply text, plus any permission request raised while producing it.

    A model waiting on approval produces nothing, so simply iterating the
    reply would sit silent until the request timed out. Watching the brain and
    the request queue together is what lets the prompt reach the person during
    the turn it belongs to. Text is yielded as a string exactly as before; a
    request is yielded as a dict, and only routes/chat_routes.py consumes this.

    The brain's turn is read as events (core/runs.py): text goes out, and
    every event is counted into `tally` (usage, tools, the result).
    """
    unattended = UNATTENDED_TURN.get()
    if unattended:
        # A turn nobody started by hand: its requests show in this chat while the person has it open
        # (core/chat_watch.py), else wait in the owner's Inbox (core/permissions.py background surfaces).
        permissions.begin_background(f"chat:{session_id}")
    queue = permissions.open_channel(f"chat:{session_id}")
    replies = brain.events(full_text)
    next_chunk = asyncio.ensure_future(anext(replies))
    next_ask = asyncio.ensure_future(queue.get())
    context = runs.current_for(session_id)
    computer_queue = context.computer_queue if context else asyncio.Queue()
    next_computer = asyncio.ensure_future(computer_queue.get())
    app_queue = context.app_queue if context else asyncio.Queue()
    next_app = asyncio.ensure_future(app_queue.get())
    # Forge always shows its steps; any other chat only on the live feed,
    # whose viewers include the desktop notch's step list. The plain
    # /api/chat/stream protocol keeps its text-only bytes.
    steps = LIVE_STEPS.get() or bool((session_manager.get_session(session_id) or {}).get("forge"))
    live_drafts = LIVE_STEPS.get()
    drafted: set = set()
    tool_summaries = {}
    writes = runs.SuccessfulWrites()
    tool_chips = {}
    # Host feature step_times: each live step's started_at and ended_at (Unix seconds), read once per turn.
    from core import host_features
    step_times = host_features.enabled("step_times") and steps
    tool_started_at = {}
    quiet_calls = {}      # calls this chat does not show, or shows without a card's read (core/quiet_steps.py)
    chip_owner = _chip_owner(session_id)
    try:
        while True:
            done, _ = await asyncio.wait({next_chunk, next_ask, next_computer, next_app}, return_when=asyncio.FIRST_COMPLETED)
            if next_computer in done:
                yield {"tool_event": next_computer.result(), "run_id": context.run_id if context else None}
                next_computer = asyncio.ensure_future(computer_queue.get())
            if next_app in done:
                # What a connected app returned (core/app_results.py): the whole record, again on each change.
                if live_drafts:
                    yield {"app_result": app_results.live(next_app.result(), tally.timeline)}
                next_app = asyncio.ensure_future(app_queue.get())
            if next_ask in done:
                ask = next_ask.result()
                yield ask if "permission_closed" in ask else {"permission": ask}
                next_ask = asyncio.ensure_future(queue.get())
            if next_chunk in done:
                try:
                    item = next_chunk.result()
                except StopAsyncIteration:
                    while not computer_queue.empty():
                        yield {"tool_event": computer_queue.get_nowait(), "run_id": context.run_id if context else None}
                    while live_drafts and not app_queue.empty():
                        yield {"app_result": app_results.live(app_queue.get_nowait(), tally.timeline)}
                    return
                before = len(tally.timeline)
                tally.add(item)
                if targets := writes.targets(item):
                    if live_drafts:
                        yield {"workspace_write": (checkpoint_id, targets)}
                    elif checkpoint_id:
                        from services import chat_workspace
                        await asyncio.to_thread(chat_workspace.note_write, session_id, checkpoint_id, targets,
                                                checkpoint_id=checkpoint_id)
                if item.kind is runs.EventKind.TEXT:
                    yield item.data["text"]
                elif item.kind is runs.EventKind.INTERIM:
                    yield {"type": "interim"}
                elif live_drafts and item.kind is runs.EventKind.PROVIDER_WAIT:
                    yield {"waiting_on_openai": item.data["waiting"]}
                elif steps and len(tally.timeline) > before and item.kind in (runs.EventKind.TOOL_STARTED, runs.EventKind.TOOL_FINISHED):
                    # Project ONLY the kept timeline detail, never raw provider
                    # arguments/meta. This shares its clipping and any redaction.
                    step = tally.timeline[-1]
                    call_id = item.data.get("id")
                    started = item.kind is runs.EventKind.TOOL_STARTED
                    if started:
                        quiet_calls[call_id], said = tally.quiet.get(len(tally.timeline) - 1, ("", step["detail"]))
                        tool_summaries[call_id] = _forge_tool_summary(said)
                        # A connector's call: its product, account and what it did, for the chat's inline chip
                        # (core/connector_products.py).
                        tool_chips[call_id] = connector_products.chip_for(step["name"], step["detail"], chip_owner,
                                                                          bool(getattr(getattr(brain, "actual", brain), "is_admin", False)))
                    quiet = quiet_calls.get(call_id, "")
                    if quiet != quiet_steps.DROP:
                        yield {"run_id": context.run_id if context else None, "tool_step": {
                            "phase": "started" if started else "finished", "id": call_id,
                            "name": step["name"], "summary": tool_summaries.get(call_id, ""),
                            "ok": step["ok"], "output": "" if started else tally.quiet_turn.output(step["detail"], quiet),
                            "at": step["at"], "seconds": step["seconds"],
                            "kind": work_steps.kind_of(step["name"]), "text_at": tally.chars,
                            **({"connector": tool_chips[call_id]} if tool_chips.get(call_id) else {}),
                            **({"started_at": step["at"], "ended_at": None} if step_times and started else
                               {"started_at": tool_started_at.get(call_id), "ended_at": step["at"]} if step_times else {}),
                        }}
                    if started:
                        if step_times:
                            tool_started_at[call_id] = step["at"]
                    else:
                        tool_summaries.pop(call_id, None)
                        tool_chips.pop(call_id, None)
                        tool_started_at.pop(call_id, None)
                        quiet_calls.pop(call_id, None)
                # Makes unit C: the pieces of a make the model is writing, and when that call starts and finishes,
                # for the live feed's make_draft packets (services/chat_live.py, core/make_drafts.py). Only a turn
                # chat_live runs reads them; any other reader of this stream never sees the key.
                if live_drafts:
                    call_id = item.data.get("id")
                    if item.kind is runs.EventKind.TOOL_INPUT and call_id and item.data.get("dropped"):
                        # An API model's streamed round that failed and was asked again plainly
                        # (core/providers/tool_stream.py): this call id never runs, so its draft closes as a failed call's.
                        drafted.discard(call_id)
                        yield {"tool_input": {"id": call_id, "phase": "finished", "ok": False, "output": ""}}
                    elif item.kind is runs.EventKind.TOOL_INPUT and call_id:
                        drafted.add(call_id)
                        yield {"tool_input": {"id": call_id, "name": item.data.get("name") or "",
                                              "fragment": item.data.get("fragment") or ""}}
                    elif call_id in drafted and item.kind in (runs.EventKind.TOOL_STARTED, runs.EventKind.TOOL_FINISHED):
                        started = item.kind is runs.EventKind.TOOL_STARTED
                        if not started:
                            drafted.discard(call_id)
                        yield {"tool_input": {"id": call_id, "phase": "started" if started else "finished",
                                              "ok": bool(item.data.get("ok")), "output": item.data.get("output") or ""}}
                next_chunk = asyncio.ensure_future(anext(replies))
    finally:
        next_ask.cancel()
        next_computer.cancel()
        next_app.cancel()
        if not next_chunk.done():
            next_chunk.cancel()
        # When the turn ends, any unanswered request is denied. Browser
        # departures no longer close this channel while the turn is running.
        permissions.close_channel(f"chat:{session_id}")
        if unattended:
            permissions.end_background(f"chat:{session_id}")
        await asyncio.gather(next_ask, next_chunk, next_computer, return_exceptions=True)
        await replies.aclose()


def _forge_tool_summary(detail: str) -> str:
    """A short target drawn solely from already clipped timeline input."""
    try:
        args = json.loads(detail)
    except (ValueError, TypeError):
        # Long Edit inputs leave incomplete JSON after timeline clipping. A
        # complete quoted target retained in that detail is still safe to use.
        for key in ("file_path", "path", "command", "cmd", "query", "pattern", "url"):
            match = re.search(r'"' + key + r'"\s*:\s*("(?:\\.|[^"\\])*")', detail or "")
            if match:
                try:
                    return runs.clip_ends(json.loads(match.group(1)), runs.TIMELINE_CLIP)
                except ValueError:
                    pass
        return detail
    if isinstance(args, dict):
        for key in ("file_path", "path", "command", "cmd", "query", "pattern", "url"):
            if isinstance(args.get(key), str):
                return runs.clip_ends(args[key], runs.TIMELINE_CLIP)
        changes = args.get("changes")
        if isinstance(changes, list):
            return runs.clip_ends(", ".join(c["path"] for c in changes if isinstance(c, dict) and isinstance(c.get("path"), str)), runs.TIMELINE_CLIP)
    return detail


def _run_context(session_id: str, endpoint: dict, is_admin: bool, picked: Optional[dict] = None,
                 person_here: bool = False, owners_word: bool = False) -> runs.RunContext:
    session = _turn_session(session_id)
    context = runs.RunContext("chat", session_id=session_id, endpoint_id=endpoint["id"], model_kind=endpoint.get("kind"),
                              model=session.get("model_override") or endpoint.get("model"),
                              is_admin=is_admin, agent_id=session.get("agent_id"), person_here=person_here is True,
                              unattended=UNATTENDED_TURN.get(), owners_word=owners_word is True)
    # Retries Kairos itself makes (a bot's backup model, _BotRecovery): none unless one is tried. A CLI's own
    # internal retries are not visible here.
    context.counters["retries"] = 0
    if session.get("agent_id") and picked:
        context.counters["model_pick"] = {k: v for k, v in picked.items() if not k.startswith("_")}
        context.counters["needs_images"] = bool(picked.get("_images"))
    return context


def _pick_extra(context) -> dict:
    """Which model answered and why, on the reply of a bot that picks its model."""
    made = context.counters.get("model_pick")
    return {"model_pick": made} if made else {}


def _recovery_extra(brain):
    if getattr(brain, "choice", None):
        return {}   # its line says which model answered and why (_pick_extra)
    if not getattr(brain, "recovered", False):
        return {}
    return {"recovery": {"endpoint_id": brain.endpoint["id"],
                         "line": "Answered by " + log_files.scrub_credentials(brain.endpoint.get("name") or "a backup model")[:80] + "."}}


def _answered_by(session_id: str) -> dict:
    """Who wrote this reply, kept with it, in an ordinary chat a bot answers in (services/chat_bot_service.py)."""
    session = session_manager.get_session(session_id) or {}
    if not session.get("attached_agent_id"):
        return {}
    from services import chat_bot_service
    return chat_bot_service.answered_by(session)


async def _turn_brain(session_id, endpoint, is_admin, context):
    session = _turn_session(session_id)
    if session.get("agent_id"):
        from services.agent_service import agent_service
        bot = agent_service.get(session["agent_id"]) or {}
        from services import bot_model_choice
        if bot_model_choice.on(bot):
            return _ChoiceRecovery(session_id, endpoint, is_admin, context, bot), False
        if bot.get("fallback"):
            return _BotRecovery(session_id, endpoint, is_admin, context, bot["fallback"]), False
    return await _get_brain(session_id, endpoint, is_admin)


def _proof_reply(session_id, reply):
    from core import send_rules
    try:
        return send_rules.proof_reply(f"chat:{session_id}", reply)
    except Exception:  # noqa: BLE001 - a reply is never lost to this check
        return reply


class _BotRecovery:
    """A transient adapter; all tool execution stays on the existing brains."""
    def __init__(self, sid, endpoint, is_admin, context, fallback):
        self.sid, self.endpoint, self.is_admin = sid, endpoint, is_admin
        self.context, self.fallback = context, list(fallback)[:5]
        self.primary = dict(endpoint)
        self.actual = None
        self.recovered = False
        self.reference_context = ""
        self.image_ids: list[str] = []   # this message's pictures
        session = session_manager.get_session(sid) or {}
        self.pin = (session.get("model_endpoint_id"), session.get("model_override"))
        self.last_message = len(session.get("messages", []))

    def __getattr__(self, name):
        return getattr(self.actual, name, None)

    def allowed(self, selection):
        session = session_manager.get_session(self.sid) or {}
        endpoint = model_endpoints.get_endpoint(selection.get("endpoint_id"))
        if not endpoint or self.pin != (session.get("model_endpoint_id"), session.get("model_override")):
            return False
        if len(session.get("messages", [])) != self.last_message:
            return False
        # Never rotate accounts on the same subscription engine. A fallback must see
        # this message's pictures, if it has any, before the attempt starts.
        if endpoint["kind"] == self.primary["kind"] and endpoint["kind"].endswith("_cli"):
            return False
        if self.image_ids and not _sees(endpoint):
            return False
        from services.bot_spend import check
        check(self.context.agent_id)
        return True

    async def events(self, prompt, stream=True):
        from services.bot_fallback import run, NotStarted, recoverable
        primary = {"endpoint_id": self.primary["id"], "model_override": self.pin[1]}

        async def attempt(selection):
            backup = selection is not primary
            if backup:
                self.context.counters["retries"] = self.context.counters.get("retries", 0) + 1
                runs.note_failed_call(self.context, "the provider failed before answering",
                                      self.context.counters.get("attempt_began"))
            self.context.counters["attempt_began"] = time.time()
            endpoint = model_endpoints.get_endpoint(selection["endpoint_id"]) if backup else self.primary
            self.endpoint = endpoint
            self.recovered = backup
            brain = None
            try:
                if backup:
                    await close_session_brain(self.sid)
                    brain = _build_brain(endpoint, self.sid, self.is_admin, recovery_selection=selection)
                    self.actual = brain
                    await brain.connect()
                    created = True
                else:
                    brain, created = await _get_brain(self.sid, endpoint, self.is_admin)
                    self.actual = brain
            except Exception as exc:
                if brain is not None:
                    await brain.disconnect()
                exc = self.refused(endpoint, exc)
                if recoverable(exc) or getattr(exc, "recoverable", False) is True:
                    raise NotStarted(exc) from exc
                raise
            self.context.actual_model.update(endpoint_id=endpoint["id"], kind=endpoint["kind"],
                                             model=getattr(brain, "model", None) or selection.get("model_override") or endpoint.get("model"))
            _taint_turn(self.sid, brain, self.reference_context)
            prepared = _vision_input(endpoint, _prime_with_history(self.sid, created, endpoint, prompt, brain), self.image_ids)
            began = False
            try:
                async with contextlib.aclosing(brain.events(prepared, stream=stream)) as items:
                    async for item in items:
                        began = True
                        yield item
            except Exception as exc:
                said = exc if began else self.refused(endpoint, exc)
                if said is exc:
                    raise
                raise NotStarted(said) from exc
            finally:
                if backup:
                    await brain.disconnect()

        async with contextlib.aclosing(run(attempt, primary, self.fallback, allowed=self.allowed)) as items:
            async for item in items:
                yield item

    def refused(self, endpoint, error):
        """The error as recovery should judge it. A bot with an ordinary backup list: as it is."""
        return error

    async def cancel(self):
        return await self.actual.cancel() if self.actual else runs.StopResult(True, "No model started")


class _ChoiceRecovery(_BotRecovery):
    """The same recovery for a bot that picks its model (services/bot_model_choice.py): its backups are the other
    usable models on its allowed list and nothing else, and when all of them refuse the job waits (`waits`)."""
    def __init__(self, sid, endpoint, is_admin, context, bot):
        from services import bot_model_choice as choice
        super().__init__(sid, endpoint, is_admin, context, [])
        self.choice, self.bot, self.waits = True, bot, None
        self.pick = context.counters.get("model_pick") or {"key": "", "endpoint_id": endpoint["id"], "not_used": []}
        self.states = choice.statuses(choice.allowed(bot))
        self.entries = {choice.key(e): e for e in choice.backups(bot, self.pick, self.states)}
        self.fallback = [{**choice.selection(e), "key": key} for key, e in self.entries.items()][:5]

    def allowed(self, selection):
        """Asked again just before a backup starts: the owner may have changed the list meanwhile."""
        from services import bot_model_choice as choice
        from services.agent_service import agent_service
        from services.bot_spend import check
        session = session_manager.get_session(self.sid) or {}
        bot = agent_service.get(self.bot["id"])
        endpoint = model_endpoints.get_endpoint(selection.get("endpoint_id"))
        if not endpoint or not choice.on(bot) or len(session.get("messages", [])) != self.last_message or \
                self.pin != (session.get("model_endpoint_id"), session.get("model_override")) or \
                not any(choice.key(e) == selection["key"] for e in choice.allowed(bot)):
            return False
        if self.context.counters.get("needs_images") and not endpoint.get("supports_images", endpoint["kind"].endswith("_cli")):
            return False
        check(self.context.agent_id)
        first = {"endpoint_id": self.primary["id"], "model": self.pick.get("model")}
        why = choice._why_not(choice.allowed(bot), self.states, first) if choice.key(first) in self.states else "default"
        self.context.counters["model_pick"] = choice.make_pick(self.entries[selection["key"]], "fallback", why,
                                                               entries=choice.allowed(bot), states=self.states)
        return True

    def refused(self, endpoint, error):
        """A model that did not start: left alone for a while, and named in the reason."""
        from services import bot_model_choice as choice, bot_model_turn
        if not bot_model_turn.not_started(error):
            return error
        why = choice.note_down(endpoint["id"], error)
        for key, state in self.states.items():
            if key.split("|", 1)[0] == endpoint["id"]:
                self.states[key] = {**state, "ok": False, "why": why}
        from services.bot_fallback import recoverable
        return error if recoverable(error) else bot_model_turn.Refused(str(error))

    async def events(self, prompt, stream=True):
        from services import bot_model_turn
        seen = False
        try:
            async with contextlib.aclosing(super().events(prompt, stream=stream)) as items:
                async for item in items:
                    seen = True
                    yield item
        except Exception as exc:
            if not seen and bot_model_turn.not_started(exc):
                self.waits = self.states
            raise


# Roadmap phase 3 (2026-10-05): a local or API chat whose last turn filled
# this much of the model's known context window is compacted before its next
# message. Claude Code and Codex compact their own context, and doing it
# twice would break their caches.
AUTO_COMPACT_PERCENT = 85
AUTO_COMPACT_KINDS = ("local", "api")
# The messages an automatic compaction keeps word for word may fill at most
# this share of the window. Found live 2026-10-05 on an 8,192-token local
# model: the usual six kept messages were the long ones, so a compaction at
# 88% folded two short messages and left the chat at 96%.
AUTO_COMPACT_TAIL_SHARE = 0.4
CHARS_PER_TOKEN = 4  # an estimate, only to choose where the kept part starts


def _auto_tail(messages: list[dict], window_tokens: int, overhead_chars: int = 0) -> int:
    """How many of the newest messages an automatic compaction keeps: up to
    COMPACTION_TAIL_KEEP, fewer when they would fill more than
    AUTO_COMPACT_TAIL_SHARE of the room the window has once the fixed part of
    every request (`overhead_chars`: system prompt and tool list) is in, never
    fewer than the last exchange (two messages). A reply's saved tool calls
    and results count too: they are replayed with it. Both found live
    2026-10-05 on an 8,192-token local model: one turn's five tool calls
    filled most of the window while its text was a line, and an admin chat's
    system prompt and tools alone were about 20,000 characters."""
    budget = max(0, window_tokens * CHARS_PER_TOKEN - overhead_chars) * AUTO_COMPACT_TAIL_SHARE
    kept, used = 0, 0
    for message in reversed(messages):
        rounds = (message.get("tool_rounds") or {}).get("messages") or []
        used += len(message.get("content") or "")
        if rounds:
            used += len(json.dumps(rounds, ensure_ascii=False))
        if kept >= 2 and (kept >= COMPACTION_TAIL_KEEP or used > budget):
            break
        kept += 1
    return kept


def _fixed_prompt_chars(session_id: str) -> int:
    """The part of every request a chat's live local/API brain sends before
    the conversation: its system message and tool list, measured, not
    guessed. Zero when no brain is open (nothing to measure)."""
    brain = _brains.get(session_id)
    if not isinstance(brain, ExternalBrain):
        return 0
    system = brain._messages[0].get("content") if brain._messages and brain._messages[0].get("role") == "system" else ""
    return len(json.dumps(system, ensure_ascii=False)) + len(json.dumps(brain.tools, ensure_ascii=False))


# Seamless compaction (David, 2026-11-07: "it just happens naturally", as in
# Claude Code). The summary is written in the background as soon as a turn
# leaves the chat over the line, so the next message never waits for it; it
# is applied, with no model call, when that message goes in. Nothing is added
# to the transcript. A message that comes before the summary is ready gets the
# no-model prune instead, and waits for the summary only when the chat is so
# full that the request would otherwise overflow the window.
AUTO_COMPACT_WAIT_PERCENT = 95
_ahead: dict[str, dict] = {}  # session id -> {"task": the summary being written, "pruned": characters}


_native_jobs: dict[str, asyncio.Task] = {}


async def _stop_native_compaction(session_id):
    """Stop an idle compaction so a message can start now. Each job cleans up its own provider process or
    connection on cancel; a stopped compaction records nothing and is tried again once the next turn ends."""
    job = _native_jobs.get(session_id)
    if job is not None and not job.done():
        job.cancel()
        await asyncio.gather(job, return_exceptions=True)


def _idle_held(session_id: str) -> bool:
    """The kill switch holds background compaction too: it is model work (and spend) nobody asked for just now.
    A held chat simply stays as it is; the next message after the switch is off compacts as usual."""
    from core import safety_controls
    owner = (session_manager.get_session(session_id) or {}).get("owner_user")
    return bool(safety_controls.halted(owner))


def prepare_native_compaction(session_id: str) -> None:
    """Give an idle Claude Code session or Codex thread one compaction of its own, by the provider, once its
    measured context passes Kairos's threshold."""
    from core import codex_compaction, compaction_limits, settings
    if session_id in _native_jobs or session_id in _busy or not settings.get_setting("auto_compact"):
        return
    if _idle_held(session_id):
        return
    brain = _brains.get(session_id)
    session = session_manager.get_session(session_id) or {}
    state = session.get("context_state") or {}
    if state.get("measurement") != "request":
        return
    if isinstance(brain, Brain):
        _prepare_claude_compaction(session_id, brain, state)
        return
    thread = session.get("codex_thread_id")
    if type(brain) is not CodexBrain or not thread or thread != brain.thread_id or brain.forge:
        return
    limit = compaction_limits.codex_idle_threshold(state.get("model"), state.get("capacity_tokens"))
    if limit is None or state["used_tokens"] < limit:
        return

    async def work():
        try:
            if (session_id in _busy or _idle_held(session_id)
                    or (session_manager.get_session(session_id) or {}).get("context_state") != state):
                return
            after, usage = await codex_compaction.compact(brain)
            current = session_manager.get_session(session_id) or {}
            if current.get("codex_thread_id") != thread:
                return
            record = {"trigger": "cli", "method": "cli", "by": "Codex", "tokens_before": state["used_tokens"],
                      "tokens_after": after, "tokens_after_estimated": after is not None, "written_ahead": True}
            endpoint = _resolve_endpoint(session_id)
            context = runs.side_context("compact", session_id=session_id, endpoint=endpoint, model=state.get("model"))
            context.counters["compaction"] = record
            with runs.SideRun("compact", context=context) as side:
                if usage:
                    side.usage(usage)
            reading = token_usage.build_context_state(
                {"input_tokens": after}, {"effective": state.get("capacity_tokens"), "source": state.get("capacity_source"),
                                          "estimated": state.get("estimated_capacity")},
                state.get("model"))
            if reading:
                session_manager.set_context_state(session_id, {**reading, "measurement": "occupancy",
                                                               "estimated_occupancy": True})
            else:
                session_manager.clear_context_state(session_id)
        except asyncio.CancelledError:
            # codex_compaction.compact() ended its app-server process on the way out; the thread is as it was.
            logger.info("Codex idle compaction of chat %s stopped for a new message", session_id)
        except Exception:
            logger.exception("Codex idle compaction failed for chat %s", session_id)
        finally:
            _native_jobs.pop(session_id, None)

    _native_jobs[session_id] = asyncio.create_task(work())


def _prepare_claude_compaction(session_id, brain, state):
    """Give an idle session a chance to /compact before Claude Code's native trigger."""
    from core import compaction_limits
    capacity = state.get("capacity_tokens")
    window = (getattr(brain, "auto_compact_window", None)
              or compaction_limits.claude_window(state.get("model") or brain.model))
    if capacity:
        window = min(window or capacity, capacity)
    threshold = compaction_limits.claude_idle_threshold(window)
    if (brain._client is None or getattr(brain, "read_only", False) or threshold is None
            or state["used_tokens"] < threshold):
        return

    async def work():
        try:
            if session_id in _busy or _brains.get(session_id) is not brain or _idle_held(session_id):
                return
            notice, usage = await brain.compact()
            record = {"trigger": "cli", "method": "cli", "by": "Claude Code", "cli_trigger": "idle",
                      "tokens_before": notice.get("pre_tokens") or state["used_tokens"],
                      "tokens_after": None, "written_ahead": True}
            endpoint = _resolve_endpoint(session_id)
            context = runs.side_context("compact", session_id=session_id, endpoint=endpoint, model=state.get("model"))
            context.counters["compaction"] = record
            with runs.SideRun("compact", context=context) as side:
                if usage:
                    side.usage(usage)
            brain.pending_compaction = (context.run_id, record)
            session_manager.clear_context_state(session_id)
        except asyncio.CancelledError:
            # Mid-/compact the connection is mid-reply: close it, so the message reconnects and resumes the session.
            logger.info("Claude idle compaction of chat %s stopped for a new message", session_id)
            if _brains.get(session_id) is brain:
                _brains.pop(session_id, None)
            try:
                await brain.disconnect()
            except Exception:
                logger.exception("could not close Claude Code after a stopped compaction (chat %s)", session_id)
        except Exception:
            logger.exception("Claude idle compaction failed for chat %s", session_id)
        finally:
            _native_jobs.pop(session_id, None)

    _native_jobs[session_id] = asyncio.create_task(work())


def _auto_due(session_id: str) -> Optional[tuple[dict, dict]]:
    """(endpoint, context reading) when this chat compacts itself now: a local or API chat over
    AUTO_COMPACT_PERCENT of its window with auto-compaction on (Settings > Models and voice > Models and connections). Else None."""
    from core import settings as settings_store
    if not settings_store.get_setting("auto_compact"):
        return None
    endpoint = _resolve_endpoint(session_id)
    state = (session_manager.get_session(session_id) or {}).get("context_state") or {}
    from core.compaction_limits import external_threshold
    if endpoint is None or endpoint.get("kind") not in AUTO_COMPACT_KINDS or state.get("estimated_occupancy"):
        return None
    threshold = external_threshold(state.get("model") or endpoint.get("model"), state.get("capacity_tokens"))
    if threshold is None or (state.get("used_tokens") or 0) < threshold:
        return None
    return endpoint, {**state, "compact_threshold": threshold}


def _auto_plan(session_id: str, state: dict) -> dict:
    """Where an automatic compaction would cut, and what the no-model prune alone would save."""
    messages = [m for m in (session_manager.get_session(session_id) or {}).get("messages", [])
                if not m.get("display_only")]
    capacity = int(state.get("capacity_tokens") or 0)
    keep = _auto_tail(messages, capacity, _fixed_prompt_chars(session_id))
    before = state.get("used_tokens")
    tail_start = messages[-keep].get("ts") if keep and len(messages) > keep else None
    saved = session_manager.tool_prune_savings(session_id, tail_start)
    after = max(0, int(before or 0) - saved // CHARS_PER_TOKEN)
    return {"keep": keep, "tail_start": tail_start, "saved": saved, "before": before, "after": after,
            "capacity": capacity, "percent": state["percent"],
            "prune_clears": bool(saved and capacity and after < (state.get("compact_threshold") or capacity * AUTO_COMPACT_PERCENT / 100))}


def _start_summary_ahead(session_id: str, endpoint: dict, plan: dict) -> Optional[dict]:
    """The background summary for this chat, started now unless one is already being written or is
    ready and still fits the chat. None when there is nothing new to fold. What it folds is fixed here,
    before anything else is added to the chat."""
    job = _ahead.get(session_id)
    if job and not job["task"].done() and _drop_if_stale(session_id, job):
        job = None
    if job and (not job["task"].done() or _ready_fold(session_id, job)):
        return job
    if job and not job["task"].cancelled() and job["task"].exception() is None and not job["task"].result():
        if time.monotonic() - job.get("failed_at", 0) < 90:
            return None
    _ahead.pop(session_id, None)
    try:
        fold = _fold_plan(session_id, plan["keep"])
    except HTTPException as e:
        logger.info("background summary of chat %s not started: %s", session_id, e.detail)
        return None
    from services import compaction_meter
    if compaction_meter.span_taken(session_id, fold["key"]):
        logger.info("background summary of chat %s not started: this span was already summarised", session_id)
        return None

    async def write():
        try:
            summary, run_id = await _write_summary(session_id, endpoint, fold)
            return {"fold": fold, "summary": summary, "run_id": run_id, "endpoint_id": endpoint.get("id")}
        except HTTPException as e:
            logger.info("background summary of chat %s skipped: %s", session_id, e.detail)
        except asyncio.CancelledError:
            compaction_meter.release_span(session_id, fold["key"])
            raise
        except Exception:
            logger.exception("background summary of chat %s failed; the chat goes on uncompacted", session_id)
        compaction_meter.release_span(session_id, fold["key"])
        job["failed_at"] = time.monotonic()
        return None

    session = session_manager.get_session(session_id) or {}
    job = {"task": asyncio.create_task(write()), "pruned": 0, "fold": fold,
           "selection": (session.get("model_endpoint_id"), session.get("model_override")),
           "leaf": (session.get("thread") or {}).get("active_leaf_id")}
    _ahead[session_id] = job
    return job


def _fold_current(session_id: str, job: dict, fold: dict) -> bool:
    """Whether the part `fold` folds is still exactly the chat's, with the same model selection and branch."""
    try:
        current = _fold_view(session_id)
    except HTTPException:
        return False
    session = session_manager.get_session(session_id) or {}
    if job.get("selection") != (session.get("model_endpoint_id"), session.get("model_override")):
        return False
    if job.get("leaf") and all(m.get("bot_message_id") != job["leaf"] for m in current["messages"]):
        return False
    return not (current["prior_through"] != fold["prior_through"] or len(current["compactions"]) != len(fold["compactions"])
                or _fold_key(current["messages"], fold["prior_through"], fold["through_index"]) != fold["key"])


def _drop_if_stale(session_id: str, job: dict) -> bool:
    """2.4.0 Token §4 (host feature compaction_cancel_stale): a summary still being written for a part of the chat that
    has changed since (edit, rewind, branch, model or another compaction) is cancelled now rather than finished and
    thrown away. Its side run records itself as stopped, so the work it did is still counted. True when dropped."""
    from core import host_features
    if not host_features.enabled("compaction_cancel_stale") or job.get("fold") is None or job["task"].done():
        return False
    if _fold_current(session_id, job, job["fold"]):
        return False
    job["task"].cancel()
    if _ahead.get(session_id) is job:
        _ahead.pop(session_id, None)
    from services import compaction_meter
    compaction_meter.discard(session_id, "cancelled_stale")
    logger.info("background summary of chat %s cancelled: the part it folds changed", session_id)
    return True


def _ready_fold(session_id: str, job: dict) -> Optional[dict]:
    """The finished background summary, if the part it folds is still exactly the chat's: no edit, rewind,
    branch switch or other compaction since it was written. Messages added after it do not matter."""
    task = job.get("task")
    if task is None or not task.done() or task.cancelled() or task.exception() is not None:
        return None
    result = task.result()
    if not result:
        return None
    if _fold_current(session_id, job, result["fold"]):
        return result
    from services import compaction_meter
    compaction_meter.discard(session_id, "finished_stale", result.get("run_id"))
    compaction_meter.release_span(session_id, result["fold"]["key"])   # its part has no summary now: another may be written
    return None


def _handoff_if_long(session_id: str) -> None:
    """A long chat continues in a new chat with its summary (services/chat_handoff.py, host feature chat_auto_handoff)."""
    from services import chat_handoff
    if chat_handoff.enabled():
        chat_handoff.after_turn(session_id)


def prepare_compaction_ahead(session_id: str) -> None:
    """After a turn: if it left the chat over the line, start writing the summary now, between turns,
    so the next message finds it ready. A chat the no-model prune alone will bring back under the line
    needs no summary; the prune is applied, instantly, when the next message goes in. Never raises."""
    try:
        if _idle_held(session_id):
            return
        due = _auto_due(session_id)
        if due is None:
            return
        endpoint, state = due
        plan = _auto_plan(session_id, state)
        if not plan["prune_clears"]:
            _start_summary_ahead(session_id, endpoint, plan)
    except Exception:
        logger.exception("could not start the background summary of chat %s", session_id)


async def _apply_ready_summary(session_id: str, endpoint: dict, state: dict, job: dict) -> bool:
    ready = _ready_fold(session_id, job)
    if ready is None:
        return False
    _ahead.pop(session_id, None)
    pruned = job.get("pruned") or 0
    await _apply_compaction(session_id, endpoint, ready["fold"], ready["summary"], ready["run_id"],
                            trigger="auto", pruned=pruned, before=state.get("used_tokens"),
                            extra={"written_ahead": True, "percent_before": state.get("percent")})
    logger.info("auto-compacted chat %s at %s%% with the summary written ahead (%s messages folded)",
                session_id, state.get("percent"), ready["fold"]["through_index"] - ready["fold"]["prior_through"])
    return True


# Token §4 (host feature compaction_fit_estimate): what the next request adds beyond its own words, estimated before
# it is sent. A picture is counted at a fixed estimate (providers count them differently and report it only after);
# the reply's room is an eighth of the window, at most REPLY_RESERVE_MAX.
PICTURE_TOKENS = 1_600
REPLY_RESERVE_MAX = 8_192


def projected_tokens(next_message: str, extra_chars: int = 0, images: int = 0, capacity: int = 0) -> int:
    """The next request's own tokens: off, its words only (as before); on, also its reference context, pictures and
    the reply's room."""
    from core import host_features
    words = len(next_message) // CHARS_PER_TOKEN
    if not host_features.enabled("compaction_fit_estimate"):
        return words
    reserve = min(REPLY_RESERVE_MAX, (capacity or 0) // 8)
    return words + max(0, extra_chars) // CHARS_PER_TOKEN + max(0, images) * PICTURE_TOKENS + reserve


def _must_wait(used: int, projected: int, capacity: int, words: int) -> bool:
    """Whether the next message waits for the summary. The words alone keep the margin AUTO_COMPACT_WAIT_PERCENT leaves;
    a full count (projected_tokens with compaction_fit_estimate) has the reply's room in it already, so it only has to fit:
    asking for both margins would make a small window wait every time, with the background summary never used."""
    if not capacity:
        return False
    return (used + words) * 100 / capacity >= AUTO_COMPACT_WAIT_PERCENT or used + projected > capacity


async def _compact_if_nearly_full(session_id: str, next_message: str = "", extra_chars: int = 0, images: int = 0) -> bool:
    """Compact a local/API chat near a full window as the next message goes
    in, without making that message wait (Settings > Models and voice > Models and connections; on by
    default). Nothing is deleted and nothing is added to the transcript: only
    what is sent to the model shrinks. A compaction that fails or has nothing
    new to fold never blocks the message.

    In order: the summary written ahead in the background, if it is ready and
    still fits the chat (no model call now); else the cheap step (unit 6): old
    tool results outside the kept tail replayed as one-line stubs, no model
    call. If the chat is still over the line the summary is started (or left
    running) in the background for a later message; only a chat at
    AUTO_COMPACT_WAIT_PERCENT or more, whose request would otherwise overflow,
    waits for it. Each step is recorded on a run (trigger, method, tokens
    before and after), which Chat details shows."""
    await _stop_native_compaction(session_id)
    try:
        return await _compact_now(session_id, projected=(next_message, extra_chars, images))
    except asyncio.CancelledError:
        raise
    except Exception:
        logger.exception("auto-compact of chat %s failed; the message goes ahead", session_id)
        return False


async def _compact_now(session_id: str, projected=0) -> bool:
    due = _auto_due(session_id)
    if due is None:
        return False
    endpoint, state = due
    words = len(projected[0]) // CHARS_PER_TOKEN if isinstance(projected, tuple) else projected
    if isinstance(projected, tuple):   # (words, extra characters, pictures), counted against this chat's window
        projected = projected_tokens(*projected, capacity=int(state.get("capacity_tokens") or 0))
    job = _ahead.get(session_id)
    if job and await _apply_ready_summary(session_id, endpoint, state, job):
        return True
    plan = _auto_plan(session_id, state)
    if plan["saved"]:
        session_manager.prune_tool_results(session_id, plan["tail_start"])
        await close_session_brain(session_id)
        if plan["prune_clears"]:
            _record_compaction(session_id, {"trigger": "auto", "method": "prune", "tokens_before": plan["before"],
                                            "tokens_after": plan["after"], "tokens_after_estimated": True,
                                            "chars_pruned": plan["saved"], "percent_before": plan["percent"]})
            logger.info("auto-compacted chat %s at %s%% by stubbing old tool results (%s characters), no summary",
                        session_id, plan["percent"], plan["saved"])
            return True
    job = _start_summary_ahead(session_id, endpoint, plan)
    wait = _must_wait(plan["after"], projected, plan["capacity"], words)
    if job is not None and wait:
        logger.info("chat %s is at %s%% with no summary ready: this message waits for the one being written",
                    session_id, plan["percent"])
        try:
            await asyncio.shield(job["task"])
        except asyncio.CancelledError:
            raise
        except Exception:
            pass
        job["pruned"] = (job.get("pruned") or 0) + plan["saved"]
        if await _apply_ready_summary(session_id, endpoint, state, job):
            return True
        job["pruned"] = 0
    if plan["saved"]:
        # Not enough on its own, but in effect from now on; recorded as its own step.
        _record_compaction(session_id, {"trigger": "auto", "method": "prune", "tokens_before": plan["before"],
                                        "tokens_after": plan["after"], "tokens_after_estimated": True,
                                        "chars_pruned": plan["saved"], "percent_before": plan["percent"]})
        return True
    return False


def _record_claude_idle_compaction(session_id, brain, notice):
    if _brains.get(session_id) is not brain:
        return
    record = {"trigger": "cli", "method": "cli", "by": "Claude Code",
              "cli_trigger": notice.get("trigger"), "tokens_before": notice.get("pre_tokens"),
              "tokens_after": None, "written_ahead": True}
    run_id = _record_compaction(session_id, record, endpoint=_resolve_endpoint(session_id), model=brain.model)
    if run_id:
        brain.pending_compaction = (run_id, record)
    session_manager.clear_context_state(session_id)


def _record_turn_telemetry(session_id: str, endpoint: dict, brain, turn_usage) -> None:
    """Both post-turn bookkeeping jobs in one place, called from the
    streaming and non-streaming paths alike so they can't drift apart.

    Two genuinely different measurements: record_usage() accumulates
    lifetime spend per endpoint (the Home tab's card) from the whole turn's
    usage, every provider call summed (`turn_usage`, core/runs.py); the
    context state is a point-in-time occupancy that replaces its predecessor
    every turn (the chat header's meter), from the turn's last call
    (`brain.last_usage`). See core/token_usage.py's extract_context_tokens()
    for why one can't be derived from the other.

    Deliberately non-fatal: the turn has already succeeded and its reply is
    about to be saved, so a telemetry failure must never turn a good answer
    into an error the user sees.
    """
    usage = getattr(brain, "last_usage", None)
    try:
        session = _turn_session(session_id)
        if session.get("agent_id"):
            from services.agent_service import agent_service
            from services import bot_keep_warm
            bot_keep_warm.observe(agent_service.get(session["agent_id"]) or {}, session_id, endpoint,
                                  getattr(brain, "actual", brain), turn_usage)
    except Exception:
        logger.exception("could not observe API cache eligibility")
    try:
        token_usage.record_usage(endpoint["id"], turn_usage)
    except Exception:
        logger.exception("record_usage failed for endpoint %s", endpoint.get("id"))
    try:
        model_id = getattr(brain, "context_model", None) or getattr(brain, "model", None) or endpoint.get("model")
        window = getattr(brain, "context_window", None)
        capacity = (model_catalog.api_context_capacity(endpoint.get("base_url"), model_id)
                    if endpoint.get("kind") == "api" else model_catalog.context_capacity(endpoint.get("kind"), model_id))
        if type(window) is int and window > 0:
            capacity = {"effective": window, "source": "provider_thread", "estimated": False}
        compact_window = getattr(getattr(brain, "actual", brain), "auto_compact_window", None)
        if capacity and endpoint.get("kind") == "claude_cli" and type(compact_window) is int and 0 < compact_window < capacity["effective"]:
            # Claude Code is told to treat this as its window (CLAUDE_CODE_AUTO_COMPACT_WINDOW) and compacts near it,
            # so the footer measures against it rather than the model's 1M, or a chat would compact at "37%".
            capacity = {**capacity, "effective": compact_window, "source": "claude_code_window"}
        if capacity is None and endpoint.get("kind") == "local" and endpoint.get("num_ctx"):
            # A local endpoint's configured num_ctx IS its real context
            # ceiling (core/model_endpoints.py sets and enforces it), so
            # this is a measured capacity rather than a curated guess —
            # flagged accordingly.
            capacity = {"effective": int(endpoint["num_ctx"]), "estimated": False, "source": "endpoint_num_ctx"}
        state = token_usage.build_context_state(usage, capacity, model_id)
        if state:
            if getattr(brain, "context_occupancy", False) is True:
                state.update(measurement="occupancy", estimated_occupancy=True)
            # What fills the window, by part (unit 5): local and API chats only, an estimate that sums to the
            # measured total (core/context_breakdown.py).
            from core import context_breakdown
            live = brain.actual if isinstance(brain, _BotRecovery) else brain
            parts = context_breakdown.for_brain(live, state.get("used_tokens"))
            if parts:
                state["parts"] = parts
            # Claude Code and Codex build their own requests: what the engine reports by part, and what Kairos itself
            # sends, each measured (core/context_report.py). Nothing is split by guess.
            if endpoint.get("kind") in ("claude_cli", "codex_cli"):
                from core import context_report
                state.update(context_report.for_brain(live))
        session_manager.set_context_state(session_id, state)
    except Exception:
        logger.exception("context state update failed for session %s", session_id)
    # Native compaction boundaries are recorded for Chat details. Claude's compacting turn already carries
    # its full measured usage, so these boundary records carry no additional tokens.
    live = brain.actual if isinstance(brain, _BotRecovery) else brain
    pending = getattr(live, "pending_compaction", None)
    if isinstance(pending, tuple) and pending[1]["tokens_after"] is not None:
        run_id, record = pending
        _record_compaction(session_id, record, run_id)
        live.pending_compaction = None
    noted = getattr(live, "cli_compactions", None)
    if isinstance(noted, list) and noted:
        claude = endpoint.get("kind") == "claude_cli"
        for item in noted:
            record = {"trigger": "cli", "method": "cli", "by": item.get("by", "Claude Code"),
                      "cli_trigger": item.get("trigger"), "tokens_before": item.get("pre_tokens"),
                      "tokens_after": item.get("tokens_after", item.get("post_tokens")),
                      "tokens_after_estimated": item.get("post_tokens_estimated", False)}
            run_id = _record_compaction(session_id, record, endpoint=endpoint if claude else None,
                                        model=getattr(live, "context_model", None) if claude else None)
            if claude and run_id and item is noted[-1] and record["tokens_after"] is None:
                live.pending_compaction = (run_id, record)
        noted.clear()


async def close_session_brain(session_id: str) -> None:
    brain = _brains.pop(session_id, None)
    if brain is not None:
        await brain.disconnect()


async def close_sign_in_brains(sign_in: str) -> list[str]:
    """Close every open chat brain signed in through one sign-in (core/cli_sign_ins.py), before it is removed:
    its CLI stops using the folder, and the chat's next turn finds the connection gone. The chats' ids."""
    from core.cli_env import SignInHome
    closing = [sid for sid, brain in list(_brains.items())
               if isinstance(getattr(brain, "cli_account", None), SignInHome) and brain.cli_account.sign_in == sign_in]
    for session_id in closing:
        await close_session_brain(session_id)
    return closing


async def shutdown() -> None:
    for job in list(_ahead.values()):
        job["task"].cancel()
    _ahead.clear()
    for session_id in list(_brains.keys()):
        await close_session_brain(session_id)
    from services import chat_idle_close
    await chat_idle_close.finish()

# -- Open Mic (David's ask 2026-09-15) ---------------------------------------

SUMMARY_PROMPT = (
    "Below is a spoken conversation between a user and their assistant, transcribed from voice. "
    "Rewrite it as a compact summary that preserves everything a later reply would need: decisions made, "
    "facts established, questions still open, and anything the user asked to be remembered. "
    "Write it as notes, not dialogue. Do not add anything that was not said. "
    "If nothing of substance was discussed, say so in one line." + chr(10) * 2
)


async def summarise_open_mic(session_id: str) -> dict:
    """Fold a spoken stretch into a summary when Open Mic ends.

    The turns were ordinary messages while they happened, which is what makes
    leaving the mode leave a real conversation behind. But spoken exchanges run
    long and repetitive - "sorry, say that again", half sentences, filler - and
    carrying all of it forward would spend the context window on transcription
    artefacts. So the stretch is replaced by notes covering what was actually
    established.

    Deliberately summarised by a FRESH brain rather than the session's own: a
    live brain already holds this conversation, so asking it to summarise would
    both pollute its history with the request and bias it toward what it
    remembers rather than what the transcript says. The summary is derived from
    the saved messages only.

    Never raises. A failed summary leaves the raw turns in place, which is the
    safe direction - losing the conversation would be far worse than leaving it
    verbose.
    """
    session = session_manager.get_session(session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="session not found")
    start = session.get("open_mic_started_at")
    messages = session.get("messages", [])
    if start is None or start >= len(messages):
        session_manager.set_open_mic(session_id, False)
        return {"summarised": False, "reason": "nothing was spoken"}

    spoken = messages[start:]
    # One exchange is not worth compressing, and a summary of it would be
    # longer than the thing itself.
    if len(spoken) < 4:
        session_manager.set_open_mic(session_id, False)
        return {"summarised": False, "reason": "too short to summarise"}

    endpoint = _resolve_endpoint(session_id)
    if endpoint is None:
        session_manager.set_open_mic(session_id, False)
        return {"summarised": False, "reason": "no model available"}

    transcript = (chr(10) * 2).join(f'{m["role"]}: {m["content"]}' for m in spoken if m.get("content"))
    brain = None
    try:
        brain = _words_only(endpoint)
        await brain.connect()
        summary = (await runs.side_call(brain, SUMMARY_PROMPT + transcript, "open_mic_summary",
                                        session_id=session_id, endpoint=endpoint)).strip()
    except Exception:
        logger.exception("open mic: summary failed for %s", session_id)
        session_manager.set_open_mic(session_id, False)
        return {"summarised": False, "reason": "the summary could not be generated"}
    finally:
        if brain is not None:
            try:
                await brain.disconnect()
            except Exception:
                logger.exception("open mic: summary brain failed to disconnect")

    if not summary:
        session_manager.set_open_mic(session_id, False)
        return {"summarised": False, "reason": "the summary came back empty"}

    # Marked as what it is. A reader scrolling back should be able to tell
    # this is a condensed record rather than something either party said.
    session_manager.replace_messages(session_id, start, [{
        "role": "assistant",
        "content": "**Voice conversation summary**" + chr(10) * 2 + summary,
        "ts": time.time(),
        "status": "complete",
        "open_mic_summary": True,
    }])
    session_manager.set_open_mic(session_id, False)
    return {"summarised": True, "replaced": len(spoken)}

# -- Compact (David's ask 2026-09-21) ----------------------------------------
# A user-triggered "shrink this chat's context" action, distinct from Open
# Mic's summary above in the one way that matters: nothing is ever deleted or
# overwritten. session_manager.compact_session() only flags old messages
# archived and appends a checkpoint; effective_messages() is what actually
# changes what gets sent to the model on later turns. The full transcript —
# archived messages included — stays exactly where it was, readable and
# searchable, for the life of the chat.

# Kept live/uncompacted on every compaction so the most recent exchange stays
# exact rather than paraphrased, the same "protected tail" idea Hermes Agent's
# own ContextCompressor uses (see Harness Architecture Ideas' independent
# verification pass) — sized small since jarvis-app compaction is manual and
# infrequent, not a per-turn budget walk.
COMPACTION_TAIL_KEEP = 6

COMPACTION_PROMPT = (
    "Below is a conversation so far. Write a structured summary that preserves everything a later "
    "reply would need to continue this conversation seamlessly: decisions made, facts established, "
    "commitments made, questions still open, and any pending or unfinished work. Write it as reference "
    "notes, not dialogue. Do not add anything that was not actually said or done. Be thorough - "
    "nothing important should be lost, even if the summary runs long." + chr(10) * 2
)


COMPACTION_TOOL_RESULT_CLIP = 300


def _compaction_transcript(messages: list[dict]) -> list[str]:
    """The summariser's view of the folded messages: each one's text, then one
    clipped line per tool round (tool name plus the start of its result), so a
    fact only a tool returned is not lost to the summary."""
    lines = []
    for m in messages:
        parts = []
        if m.get("content"):
            parts.append(f'{m["role"]}: {family_note(m) or m["content"]}')
        for name, result in session_store.tool_round_entries(m):
            result = " ".join(str(result).split())
            if len(result) > COMPACTION_TOOL_RESULT_CLIP:
                result = result[:COMPACTION_TOOL_RESULT_CLIP] + "..."
            parts.append(f"[tool {name} returned: {result}]")
        if parts:
            lines.append(chr(10).join(parts))
    return lines


async def compact_session(session_id: str) -> dict:
    async with session_operation(session_id):
        return await _compact_session(session_id)


def _record_compaction(session_id: str, record: dict, run_id: Optional[str] = None, *,
                       endpoint: Optional[dict] = None, model: Optional[str] = None) -> Optional[str]:
    """Annotate an existing summary run or record a standalone compaction boundary."""
    try:
        # A compacted thread may no longer hold the resources it read: the next bot turn sends them all (Token §2).
        from services import bot_context_plan
        bot_context_plan.compacted(session_id)
        from core import result_reuse
        result_reuse.forget(session_id)   # Token §3: an earlier read may be gone from the request now
    except Exception:
        logger.exception("could not void the resource snapshot of chat %s", session_id)
    try:
        if run_id:
            from core import session_manager_store
            session_manager_store.annotate_run(run_id, compaction=json.dumps(record))
            return run_id
        context = runs.side_context("compact", session_id=session_id, endpoint=endpoint, model=model)
        context.counters["compaction"] = record
        runs.record(context, runs.Tally(), "finished")
        return context.run_id
    except Exception:
        logger.exception("could not record the compaction of chat %s", session_id)
        return None


def _estimated_tokens_sent(session_id: str, endpoint: dict, fixed_chars: int) -> int:
    """About how many tokens the next request carries before the new message: what is replayed plus the
    fixed system prompt and tools, characters over four. An estimate, and recorded as one."""
    model = (session_manager.get_session(session_id) or {}).get("model_override") or endpoint.get("model")
    replayed = ExternalBrain._seed(session_manager.effective_messages(
        session_id, native_model=(endpoint.get("id"), model, endpoint.get("base_url"))), endpoint.get("id"))
    return (len(json.dumps(replayed, ensure_ascii=False)) + fixed_chars) // CHARS_PER_TOKEN


def _fold_view(session_id: str) -> dict:
    """The messages a compaction counts over and the folds already made: the whole transcript, or for a
    bot's conversation (a tree) the selected branch and the folds that apply to it (core/bot_message_tree.py)."""
    session = session_manager.get_session(session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="session not found")
    messages = session.get("messages", [])
    compactions = session.get("compactions") or []
    prior_through = compactions[-1]["through_index"] if compactions else 0
    if session.get("agent_id"):
        from core import bot_message_tree as tree
        session = tree.ensure(session_id)
        messages = tree.ancestry(session)
        compactions = tree.checkpoints(session, messages)
        prior_through = tree.boundary(messages, compactions[-1]) if compactions else 0
    return {"messages": messages, "compactions": compactions, "prior_through": prior_through}


def _fold_key(messages: list[dict], start: int, end: int) -> str:
    """A fingerprint of the folded messages, so a summary written ahead is applied only to the same text."""
    import hashlib
    rows = [(m.get("role"), m.get("content"), m.get("ts"), m.get("bot_message_id")) for m in messages[start:end]]
    return hashlib.sha256(json.dumps(rows, ensure_ascii=False, default=str).encode("utf-8")).hexdigest()


def _fold_plan(session_id: str, keep_tail: int = COMPACTION_TAIL_KEEP) -> dict:
    """What one compaction folds: from the last fold up to the kept tail. 400 when there is nothing new."""
    view = _fold_view(session_id)
    messages, prior_through = view["messages"], view["prior_through"]
    # "New conversation" is counted over real messages only: the stored
    # "Conversation compacted" notice is display-only and must not look like
    # something said since the last fold (it made a second, paid summary run
    # with nothing new to fold). Indices stay raw positions.
    real = [i for i, m in enumerate(messages) if not m.get("display_only")]
    if keep_tail <= 0:
        through_index = len(messages)
    else:
        through_index = real[-keep_tail] if len(real) > keep_tail else 0
    through_index = max(prior_through, through_index)
    to_fold_in = [m for m in messages[prior_through:through_index] if not m.get("display_only")]
    if through_index <= prior_through or not to_fold_in:
        raise HTTPException(status_code=400, detail="not enough new conversation to compact yet")
    return {"compactions": view["compactions"], "prior_through": prior_through, "through_index": through_index,
            "to_fold_in": to_fold_in, "key": _fold_key(messages, prior_through, through_index)}


async def _write_native_summary(session_id, endpoint, fold, brain):
    import httpx
    from core.providers import native_api

    provider = native_api.mode(brain.base_url)
    if not provider or not brain.api_key:
        return None, None
    selection = [endpoint["id"], brain.model, brain.base_url]
    previous = fold["compactions"][-1] if fold["compactions"] else {}
    checkpoint = previous.get("native") or {}
    incoming = fold["to_fold_in"]
    if checkpoint.get("selection") == selection:
        prefix = [checkpoint["message"]]
    elif previous.get("summary"):
        prefix = [{"role": "assistant", "content": previous["summary"]}]
    else:
        prefix = []
        if previous:
            incoming = _fold_view(session_id)["messages"][:fold["through_index"]]
    # The existing summary path scrubs credentials from the copy sent to a summarizer.
    copy = [{"role": msg["role"], "content": log_files.scrub_credentials(
        sent_text(msg) + "\n" + "\n".join(_compaction_transcript([{**msg, "content": ""}]))).strip()}
        for msg in incoming if msg.get("role") in ("user", "assistant") and not msg.get("display_only")]
    copy = [msg for msg in copy if msg["content"]]
    static = brain._messages[:1] if brain._messages and brain._messages[0].get("role") == "system" else []
    # Responses /compact returns the entire canonical input. The system prompt
    # is supplied as instructions so it isn't duplicated when replaying that input.
    context = runs.side_context("compact", session_id=session_id, endpoint=endpoint, model=brain.model)
    with runs.SideRun("compact", context=context) as side:
        async with httpx.AsyncClient(timeout=120) as client:
            result = await native_api.compact(client, provider, brain.model, brain.api_key,
                                              static + prefix + copy, brain.tools, side.usage)
    if result:
        result["selection"] = selection
    return result, context.run_id


async def _write_summary(session_id: str, endpoint: dict, fold: dict) -> tuple[str, Optional[str]]:
    """The summary of what `fold` folds, from a detached brain, recorded as a "compact" side run.
    Changes nothing stored. Returns (summary, the side run's id)."""
    live = _brains.get(session_id)
    if isinstance(live, ExternalBrain) and endpoint["id"] == (session_manager.get_session(session_id) or {}).get("model_endpoint_id"):
        native, run_id = await _write_native_summary(session_id, endpoint, fold, live)
        if native:
            fold["native"] = native
            if native["summary"]:
                return native["summary"], run_id
            # OpenAI's checkpoint is encrypted and replays only on the same model. A text summary beside it is
            # what a switch to another model carries (review N2); without one the checkpoint still serves this
            # model, as before.
            try:
                return await _write_text_summary(session_id, endpoint, fold)
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("text summary beside the provider checkpoint failed for chat %s", session_id)
                return "", run_id
    return await _write_text_summary(session_id, endpoint, fold)


async def _write_text_summary(session_id: str, endpoint: dict, fold: dict) -> tuple[str, Optional[str]]:
    checkpoints = fold["compactions"]
    incoming = fold["to_fold_in"]
    if checkpoints and not checkpoints[-1].get("summary"):
        checkpoints = [checkpoint for checkpoint in checkpoints if checkpoint.get("summary")]
        view = _fold_view(session_id)
        start = checkpoints[-1]["through_index"] if checkpoints else 0
        incoming = view["messages"][start:fold["through_index"]]
    lines = _compaction_transcript(incoming)
    transcript = (chr(10) * 2).join(lines)
    previous = checkpoints[-1]["summary"] if checkpoints else ""
    prompt = _compaction_prompt(previous, transcript)
    # Credentials never travel to the summariser. Only this copy is scrubbed;
    # stored history is untouched.
    prompt = log_files.scrub_credentials(prompt)
    budget = _replay_budget_chars(endpoint, session_id)
    # A transcript too big for one request (a long Codex chat switched to a smaller model, 2026-12-06) is
    # summarised in order, each call carrying the summary so far plus the next piece that fits.
    prompts = [prompt] if len(prompt) <= budget else None

    # Detached brain, same reasoning as summarise_open_mic above: the live
    # session brain already holds this conversation in its own state, so
    # asking it to summarize itself would pollute that state and bias the
    # summary toward what it remembers rather than what the transcript says.
    brain = _words_only(endpoint)
    try:
        await brain.connect()

        async def summarise(text: str):
            side = runs.side_context("compact", session_id=session_id, endpoint=endpoint,
                                     model=getattr(brain, "model", None) if isinstance(getattr(brain, "model", None), str) else None)
            return (await runs.side_call(brain, text, "compact", session_id=session_id, endpoint=endpoint,
                                         context=side)).strip(), side

        if prompts:
            summary, side = await summarise(prompt)
        else:
            summary = previous
            for chunk in _compaction_chunks(lines, previous, budget):
                # One "compact" side run per chunk; the last one is the run the compaction is recorded on.
                summary, side = await summarise(log_files.scrub_credentials(_compaction_prompt(summary, chunk)))
                if not summary:
                    break
    finally:
        await brain.disconnect()
    if not summary:
        raise HTTPException(status_code=502, detail="the summary came back empty")
    return summary, side.run_id


def _compaction_prompt(previous: str, transcript: str) -> str:
    """One summary request: the instructions, the summary so far when there is one, then the transcript."""
    prompt = COMPACTION_PROMPT
    if previous:
        prompt = (
            f"[Summary of everything before this point:]\n{previous}"
            "\n\n[New conversation since then, to fold into that summary:]\n"
        ) + prompt
    return prompt + transcript


def _compaction_chunks(lines: list[str], previous: str, budget: int) -> list[str]:
    """`lines` grouped, in order, into transcripts that each fit one summary request of `budget` characters
    beside the instructions and a summary as long as the last one. A line bigger than a chunk is clipped."""
    room = max(budget - len(_compaction_prompt(previous, "")) - 200, budget // 2)
    chunks, current, used = [], [], 0
    for line in lines:
        line = _clip_middle(line, room)
        if current and used + len(line) + 2 > room:
            chunks.append((chr(10) * 2).join(current))
            current, used = [], 0
        current.append(line)
        used += len(line) + 2
    if current:
        chunks.append((chr(10) * 2).join(current))
    return chunks


async def _compact_session(session_id: str, keep_tail: int = COMPACTION_TAIL_KEEP, trigger: str = "manual",
                           pruned: int = 0) -> dict:
    if session_manager.get_session(session_id) is None:
        raise HTTPException(status_code=404, detail="session not found")
    endpoint = _resolve_endpoint(session_id)
    if endpoint is None:
        raise HTTPException(status_code=400, detail="add a model to this chat before compacting it")
    fold = _fold_plan(session_id, keep_tail)
    summary, run_id = await _write_summary(session_id, endpoint, fold)
    stale = _ahead.pop(session_id, None)  # a summary written ahead no longer fits once this one is in
    if stale and not stale["task"].done():
        from core import host_features
        if host_features.enabled("compaction_cancel_stale"):
            stale["task"].cancel()   # it would only be thrown away when it finished
            from services import compaction_meter
            compaction_meter.discard(session_id, "replaced")
    elif stale and stale["task"].done() and not stale["task"].cancelled() and stale["task"].exception() is None:
        from services import compaction_meter
        compaction_meter.discard(session_id, "replaced", (stale["task"].result() or {}).get("run_id"))
    before = ((session_manager.get_session(session_id) or {}).get("context_state") or {}).get("used_tokens")
    return await _apply_compaction(session_id, endpoint, fold, summary, run_id, trigger=trigger, pruned=pruned,
                                   before=before)


async def _apply_compaction(session_id: str, endpoint: dict, fold: dict, summary: str, run_id: Optional[str], *,
                            trigger: str, pruned: int = 0, before=None, extra: Optional[dict] = None) -> dict:
    """Put a written summary in: the checkpoint, its record on the summary's run, and a fresh brain next
    turn. No model call. Only the Compact button (trigger "manual") adds a line to the transcript; an
    automatic compaction leaves the chat exactly as the person sees it."""
    through_index, prior_through = fold["through_index"], fold["prior_through"]
    from core import host_features
    if summary and host_features.enabled("compaction_protected_facts"):
        # Token §4: the person's latest request, restrictions and unresolved tool failures go in word for word
        # ahead of the paraphrase, carried from the previous compaction (core/compaction_keep.py). No model call.
        from core import compaction_keep
        previous = next((c.get("summary") for c in reversed(fold["compactions"]) if c.get("summary")), "")
        outside = bool(session_store.turn_mark(session_manager.get_session(session_id) or {}))
        summary = compaction_keep.with_block(summary, previous, fold["to_fold_in"], outside)
    fixed = _fixed_prompt_chars(session_id)
    session_manager.compact_session(session_id, through_index, summary, **({"native": fold["native"]} if fold.get("native") else {}))
    method = "provider" if fold.get("native") else "prune+summary" if pruned else "summary"
    record = {"trigger": trigger, "method": method, "tokens_before": before,
              "messages_folded": through_index - prior_through, **(extra or {})}
    if pruned:
        record["chars_pruned"] = pruned
    if endpoint["kind"] in AUTO_COMPACT_KINDS:
        try:
            record.update(tokens_after=_estimated_tokens_sent(session_id, endpoint, fixed), tokens_after_estimated=True)
        except Exception:
            logger.exception("could not estimate chat %s after compaction", session_id)
    _record_compaction(session_id, record, run_id=run_id)
    if endpoint["kind"] == "antigravity_cli":
        session_manager.set_antigravity_conversation_id(session_id, None)
    if endpoint["kind"] == "codex_cli":
        # Codex CLI owns its own server-side thread and cannot be seeded with
        # a summary mid-thread — the next turn starts a fresh one, primed
        # with the new compaction summary through the existing fresh-thread
        # path (core/codex_brain.py's is_fresh_thread branch, which already
        # calls effective_messages() the same as the other two brain kinds).
        session_manager.set_codex_thread_id(session_id, None)
    # Evicts any live brain holding the old, uncompacted history in memory
    # (ExternalBrain's message list; a connected Claude-CLI Brain) so the
    # next turn rebuilds from effective_messages() instead of growing what
    # it already had cached. A Claude Code session with work still running
    # (a dev server) would end it by closing, so that one waits.
    from services import chat_context_queue
    waits = chat_context_queue.hold_for_work(session_id, endpoint)
    if not waits:
        await close_session_brain(session_id)

    if trigger == "manual":
        # The person asked for this one, so the chat shows what it now carries.
        session_manager.append_message(
            session_id, "assistant",
            "**Conversation compacted**" + (chr(10) * 2 + summary if summary else ""),
            extra={"display_only": True},
        )
    return {"compacted_through": through_index, "archived": through_index - prior_through, "summary": summary, "waits_for": waits}

