"""Approval policy for bots (Bots redesign, Phase 3 unit U1, 2026-10-29).

Spec: Kairos Projects/Agents Redesign/phase-3-design.md, sections 4.1, 5.1 and 5.2.

A bot works at one of five approval levels, stored on the bot and optionally overridden per
conversation (`thread.approval_mode`, null follows the bot):

  ask    reads proceed; changes and running things ask
  edits  file edits in the bot's own folders proceed; running things and outside changes ask
  auto   a bounded reviewer may allow safe operations; anything it doubts asks
  full   authorized actions proceed without asking (the default; bots send on their own)
  custom Codex's reviewed policy: exact grants, everything else asks

This module only DECIDES. core/permissions.py calls authorize_operation() inside decide(), after the
grant ceiling (services/bot_grants.py), so an approval level can only narrow what the ceiling allows.
Nothing here runs a tool, asks a person or answers a card.

Order at each action boundary (design 5.1): resolve the bot, thread and run from trusted state;
confine a read-and-draft run; classify the operation; apply explicit-review exceptions and the
outbound allowance; apply exact grants and the selected level; otherwise ask.

Teams (2026-11-11): a team's own record keeping (CONTENT_STUDIO_INTERNAL_TOOLS, or the internal tools a team
template declared) and hand-offs between members of one team go ahead at every level and are logged; posting,
anything outbound, deletions and contact outside the team keep asking. A teammate's delegated run has no window,
so its caller registers a route (routing_asks): the request becomes a card in a conversation the person owns and a
row in their Inbox, under the person's own name, instead of being refused with nobody to ask.

Also kept here, because they are the same security record: the policy revision, the verified level of
each bot and thread (a level written behind this module's back is not honoured), exact command
rules, the desktop elevation handshake, and the redacted decision history.
"""
from __future__ import annotations

import contextvars
import csv
import io
import json
import logging
import os
import re
import threading
import time
import uuid
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Callable, Optional

from core import bot_outbound
from core import bot_tool_catalog as catalog
from core.atomic_io import read_text, write_json_atomic, write_text_atomic
from core import accounts
from core import chat_bot

logger = logging.getLogger(__name__)

MODES = ("ask", "edits", "auto", "full", "custom")
DEFAULT_MODE = "full"
RANK = {"ask": 0, "custom": 0.5, "edits": 1, "auto": 2, "full": 3}
LABELS = {"ask": "Ask", "edits": "Edits", "auto": "Auto", "full": "Full", "custom": "Custom"}
MODE_BLURB = {
    "ask": "Reads go ahead. Changes and running things ask you first.",
    "edits": "Edits to its own folders go ahead. Running things and outside changes ask.",
    "auto": "A careful reviewer allows safe steps. Anything it doubts asks you.",
    "full": "Goes ahead without asking, including sending on its own.",
    "custom": "Codex only. Exact commands you have approved go ahead. Everything else asks.",
}
SCOPES = ("bot", "thread", "all_threads")


def approval_facts(mode: str, unattended: bool = False, outbound: str = "ask", access: str = "normal",
                   autonomous: bool = False) -> dict:
    """What an approval level lets a bot do without asking, for the sentence in its prompt. The table
    authorize_operation applies, written down once for words: reads always; drafts at Edits, Auto and Full; Kairos's
    own data and the bot's own folders at Edits and Full; commands, outside edits and deletions at Full only; sends at
    Full, else within the allowance when the person allows one, else asking; and Auto's reviewer only while someone is
    there for it (a routine, card or goal has nobody, so every step but a read or a draft asks). Reaching the person
    themselves goes ahead below Full. `reviewer`: Auto decides each other step by judgement, so no promise is made.
    scripts/test_bots_background_context.py checks every cell against authorize_operation. `autonomous`: the bot works
    under core/full_autonomy.py, where only that module's table asks."""
    if autonomous and access != "read-and-draft":
        return {**approval_facts("full"), "outside_content_asks": False, "phone_asks": False, "autonomous": True}
    from core import host_features
    # A run's own notebook (_own_notes, host feature routine_own_notes): at every level, a read-and-draft run too.
    notes = (unattended or access == "read-and-draft") and host_features.enabled("routine_own_notes")
    full = mode == "full"
    own = mode in ("edits", "full")
    if access == "read-and-draft":
        # A read-and-draft routine reads and drafts, whatever its level; Full does not lift that.
        return {"read": True, "draft": mode in ("edits", "auto", "full"), "own_data_and_folders": False,
                "outside_edit": False, "command": False, "destructive": False, "send": "no", "reach_person": False,
                "command_rules": False, "outside_content_asks": True, "phone_asks": True, "reviewer": False,
                "read_and_draft": True, "own_notes": notes}
    return {"read": True, "draft": mode in ("edits", "auto", "full"), "own_data_and_folders": own,
            "outside_edit": full, "command": full, "destructive": full,
            "send": "go" if full else ("allowance" if outbound == "allow" else "ask"),
            "reach_person": True,
            # An exact command the person approved goes ahead below Full, unattended too.
            "command_rules": not full,
            # After outside content, the explicit-review steps (a send, a post, a hand-off ...) ask at every level,
            # before any allowance is looked at. Phoning someone asks on every call.
            "outside_content_asks": True, "phone_asks": True,
            "reviewer": mode == "auto" and not unattended, "read_and_draft": False, "own_notes": notes}

STATE_FILE: Optional[str] = None  # a test can point it at its own file
DECISIONS_DIR: Optional[str] = None  # a test can point it at its own folder


def state_file() -> str:
    return STATE_FILE or accounts.path("bot_approval_state.json")


def decisions_dir() -> str:
    return DECISIONS_DIR or accounts.path("bot_decisions")
STATE_VERSION = 1
DECISION_RETENTION_DAYS = 180
ELEVATION_SECONDS = 300
MAX_COMMAND_RULES = 200
MAX_COMMAND_CHARS = 16 * 1024
INFLIGHT_SECONDS = 120
UNATTENDED_WAIT_SECONDS = 3600

# Operation kinds (the canonical metadata Phase 2's authorize_call also speaks).
READ, DRAFT, EDIT, EXECUTE, OUTBOUND, DESTRUCTIVE, OPAQUE = (
    "read", "draft", "edit", "execute", "outbound", "destructive", "opaque")
KINDS = (READ, DRAFT, EDIT, EXECUTE, OUTBOUND, DESTRUCTIVE, OPAQUE)

_LOCK = threading.RLock()


class PolicyError(Exception):
    """Base class; `status` is the HTTP status a route should use."""
    status = 400


class NotFound(PolicyError):
    status = 404


class ElevationNeeded(PolicyError):
    status = 409


class MachineAccessNeeded(ElevationNeeded):
    """The bot's owner account has no machine access (core/accounts.py), so it stays at Ask."""


MACHINE_MESSAGE = ("This account doesn't have machine access, so its bots stay at Ask. "
                   "Ask an admin to turn machine access on.")


def machine_capped() -> bool:
    """True when the current account (a bot's owner) may not run things on this computer."""
    return not accounts.has_machine_access()


def check_machine_cap(mode: Optional[str]) -> None:
    if mode is not None and mode != "ask" and machine_capped():
        raise MachineAccessNeeded(MACHINE_MESSAGE)


class StaleRevision(PolicyError):
    status = 409


class StateCorrupt(PolicyError):
    status = 409


# -- the trusted turn ------------------------------------------------------------------------

_TURN: contextvars.ContextVar = contextvars.ContextVar("bot_turn", default=None)


@contextmanager
def bind_turn(trusted_context: dict):
    """Bind the trusted context of one bot turn: {bot_id, owner, session_id, provider, unattended,
    run_id, access}. The Phase 1 turn host calls this at admission; it never comes from model
    arguments. Execution permissions given inside it expire when the turn ends."""
    scope = {**(trusted_context or {}), "active": True}
    token = _TURN.set(scope)
    try:
        yield scope
    finally:
        scope["active"] = False
        _TURN.reset(token)


def current_turn() -> Optional[dict]:
    scope = _TURN.get()
    return dict(scope) if scope and scope.get("active") else None


def run_context(bot_id: Optional[str] = None) -> Optional[dict]:
    """The unattended routine run this code is inside (core/bot_routine_runner.py), or None."""
    try:
        from core import bot_routine_runner
        run = bot_routine_runner.current_run()
    except Exception:
        return None
    if run and (bot_id is None or run.get("bot_id") in (None, bot_id)):
        return run
    return None


def cards():
    """The durable card service (services/bot_cards.py), or None while it is not installed."""
    try:
        from services import bot_cards
        return bot_cards.store()
    except Exception:
        return None


# -- state: revisions, verified levels, command rules, elevations --------------------------------

_state_cache: dict = {"path": None, "mtime": None, "data": None, "corrupt": False}
_started: set = set()


def _empty_state() -> dict:
    return {"version": STATE_VERSION, "revisions": {}, "committed": {}, "grants": [], "commands": {},
            "elevations": {}, "migrated": []}


def _read_state() -> tuple[dict, bool]:
    """(state, corrupt). A file that exists but will not parse disables remembered grants and
    refuses writes: it is never silently replaced with an empty one. So does one another program
    holds, but only until it can be read: that answer is never kept."""
    path = state_file()
    try:
        stamp = os.stat(path).st_mtime_ns
    except OSError:
        stamp = None
    if _state_cache["path"] == path and _state_cache["mtime"] == stamp and _state_cache["data"] is not None:
        return _state_cache["data"], _state_cache["corrupt"]
    data, corrupt = _empty_state(), False
    if stamp is not None:
        try:
            loaded = json.loads(read_text(path))
            if not isinstance(loaded, dict) or not isinstance(loaded.get("version"), int):
                raise ValueError("not a state file")
            data = {**_empty_state(), **loaded}
            for key, kind in (("revisions", dict), ("committed", dict), ("grants", list), ("commands", dict),
                              ("elevations", dict), ("migrated", list)):
                if not isinstance(data[key], kind):
                    raise ValueError(f"{key} is damaged")
        except OSError as problem:
            logger.warning("bot approval state is in use by another program (%s); remembered grants wait", problem)
            return _empty_state(), True
        except ValueError:
            data, corrupt = _empty_state(), True
            logger.error("bot approval state is unreadable; remembered grants are off and writes are refused")
    _state_cache.update(path=path, mtime=stamp, data=data, corrupt=corrupt)
    return data, corrupt


def state_corrupt() -> bool:
    return _read_state()[1]


def _write_state(data: dict) -> None:
    path = state_file()
    write_json_atomic(path, data)
    try:
        stamp = os.stat(path).st_mtime_ns
    except OSError:
        stamp = None
    _state_cache.update(path=path, mtime=stamp, data=data, corrupt=False)


@contextmanager
def _mutate():
    """Read, change and write the state under one lock. Refused when the file is corrupt."""
    with _LOCK:
        data, corrupt = _read_state()
        if corrupt:
            if _state_cache["path"] != state_file() or not _state_cache["corrupt"]:   # held, not broken
                raise StateCorrupt("Approval settings are in use by another program. Nothing was changed. "
                                   "Try again in a moment.")
            raise StateCorrupt("Approval settings could not be read, so changes are paused. "
                               "Restore or remove bot_approval_state.json and try again.")
        data = json.loads(json.dumps(data))
        _revoke_incomplete_locked(data)
        yield data
        _write_state(data)


def _revoke_incomplete_locked(data: dict) -> None:
    """A handshake that never finished is not a grant: dropped at startup and when it expires."""
    now = time.time()
    path = state_file()
    first = path not in _started
    _started.add(path)
    for rid, item in list(data["elevations"].items()):
        if item.get("phase") == "committed":
            if now - item.get("committed_at", now) > 3600:
                data["elevations"].pop(rid, None)
        elif first or item.get("expires_at", 0) < now:
            data["elevations"].pop(rid, None)


def revoke_incomplete_elevations() -> int:
    """Startup: every handshake that is not committed is revoked."""
    data, corrupt = _read_state()
    if corrupt:
        return 0
    waiting = [k for k, v in data["elevations"].items() if v.get("phase") != "committed"]
    try:
        with _mutate() as fresh:
            for key in waiting:
                fresh["elevations"].pop(key, None)
    except StateCorrupt:
        return 0
    return len(waiting)


def revision(bot_id: str) -> int:
    return int(_read_state()[0]["revisions"].get(bot_id, 0))


def chosen_by_person(bot_id: str) -> bool:
    """Whether the person ever set this bot's own level (change_mode or the desktop handshake both record it)."""
    return bot_id in _read_state()[0]["committed"]


def person_chose(bot_id: str, mode: str) -> None:
    """The person saved this level with the bot's own settings (PATCH /api/agents/{id}), which checked that it is no raise.
    It counts as their choice, as one made with change_mode does: for Kip that is what takes him off the Full he starts with."""
    with _mutate() as data:
        data["revisions"][bot_id] = int(data["revisions"].get(bot_id, 0)) + 1
        data["committed"][bot_id] = mode


def _key(bot_id: str, thread_id: Optional[str]) -> str:
    return f"{bot_id}:{thread_id}" if thread_id else bot_id


def forget_bot(bot_id: str) -> None:
    """A bot was deleted: its rules, revisions and verified levels go with it."""
    try:
        with _mutate() as data:
            data["revisions"].pop(bot_id, None)
            data["commands"].pop(bot_id, None)
            for key in [k for k in data["committed"] if k == bot_id or k.startswith(bot_id + ":")]:
                data["committed"].pop(key, None)
            data["grants"] = [g for g in data["grants"] if g.get("bot_id") != bot_id]
    except StateCorrupt:
        pass


# -- levels ------------------------------------------------------------------------------------

def rank(mode: Optional[str]) -> float:
    return RANK.get(mode if mode in RANK else "ask", 0)


def is_elevation(current: Optional[str], new: str) -> bool:
    """Does moving from `current` (None follows the default, Full) to `new` raise what the bot may do
    without asking? Custom is always a deliberate step."""
    current = current if current in RANK else (DEFAULT_MODE if current is None else "ask")
    if new == current:
        return False
    if new == "custom":
        return True
    return rank(new) > rank(current)


@contextmanager
def elevating(bot_id: str, thread_id: Optional[str], mode: str):
    """Marks a write as the committed step of a desktop handshake, so the record validator lets it
    raise the level. Only this module's commit step opens it."""
    token = _ELEVATING.set((bot_id, thread_id, mode))
    try:
        yield
    finally:
        _ELEVATING.reset(token)


_ELEVATING: contextvars.ContextVar = contextvars.ContextVar("bot_elevating", default=None)


def elevation_open(bot_id: Optional[str], thread_id: Optional[str], mode: str) -> bool:
    held = _ELEVATING.get()
    return bool(held and held == (bot_id, thread_id, mode))


def check_bot_change(current: Optional[dict], value: str) -> None:
    """For bots' record validator: refuse raising the level with a plain write. `current` is the bot's
    record (None while it is being created, where only Full, the default, and narrower levels are
    taken)."""
    if value not in MODES:
        raise PolicyError(f"approval_mode must be one of: {', '.join(MODES)}")
    check_machine_cap(value)
    bot_id = (current or {}).get("id")
    stored = (current or {}).get("approval_mode")
    if current is None:
        if value == "custom":
            raise ElevationNeeded("Custom needs your confirmation in the desktop app. Create the bot first, "
                                  "then choose Custom for it.")
        return
    if is_elevation(stored, value) and not elevation_open(bot_id, None, value):
        raise ElevationNeeded(f"Raising approval to {LABELS[value]} needs your confirmation in the desktop app.")


@dataclass
class Policy:
    bot_id: str
    thread_id: Optional[str]
    mode: str
    stored: Optional[str]
    source: str
    revision: int
    reason: str = ""
    inherited: bool = True
    supported: bool = True
    provider: Optional[str] = None
    bot_mode: str = DEFAULT_MODE
    thread_mode: Optional[str] = None

    def public(self) -> dict:
        return {"bot_id": self.bot_id, "thread_id": self.thread_id, "mode": self.mode, "stored": self.stored,
                "source": self.source, "inherited": self.inherited, "revision": self.revision,
                "reason": self.reason or None, "supported": self.supported, "provider": self.provider,
                "bot_mode": self.bot_mode, "thread_mode": self.thread_mode}


def _agent(bot_id: Optional[str]) -> Optional[dict]:
    if not bot_id:
        return None
    from services.agent_service import agent_service
    return agent_service.get(bot_id)


def _session(session_id: Optional[str]) -> Optional[dict]:
    if not session_id:
        return None
    from core.session_manager import session_manager
    return session_manager.get_session(session_id)


def thread_mode_of(session: Optional[dict]) -> Optional[str]:
    thread = (session or {}).get("thread")
    value = thread.get("approval_mode") if isinstance(thread, dict) else None
    return value if isinstance(value, str) else None


def provider_for(bot_id: Optional[str], session: Optional[dict] = None) -> Optional[str]:
    """claude, openai, codex or antigravity: the provider this bot's turn runs on, or None."""
    try:
        from core import model_endpoints
        agent = _agent(bot_id)
        endpoint_id = (session or {}).get("model_endpoint_id")
        if not endpoint_id and agent:
            from services.agent_service import agent_service
            endpoint_id = agent_service.chat_endpoint(agent)
        kind = (model_endpoints.get_endpoint(endpoint_id) or {}).get("kind") if endpoint_id else None
    except Exception:
        return None
    return {"claude_cli": "claude", "codex_cli": "codex", "antigravity_cli": "antigravity",
            "api": "openai", "local": "openai"}.get(kind)


def codex_transport_ready() -> bool:
    try:
        from core import bot_codex_transport
        return bool(bot_codex_transport.available())
    except Exception:
        return False


def provider_support(provider: Optional[str], mode: str, bot_id: Optional[str] = None) -> tuple[bool, str]:
    """Can this provider hold this level? A provider whose own tools cannot ask first is limited to Full
    (design 5.1). Never silently run a stricter level as Full."""
    if provider is None:
        return True, ""
    if provider in ("claude", "openai"):
        if mode == "custom":
            return False, "Custom is for Codex. This bot's AI runs at Ask, Edits, Auto or Full."
        return True, ""
    if provider == "codex":
        from core.bot_codex_transport import uses_tool_broker
        if uses_tool_broker(bot_id, provider):
            return True, ""
        if mode == "full" or codex_transport_ready():
            return True, ""
        return False, ("Codex cannot ask before it runs commands or edits files yet, so it can only run at Full. "
                       "Pick another connected AI for this bot to use a stricter level.")
    if provider == "antigravity":
        if mode == "full":
            return True, ""
        return False, ("Antigravity cannot ask before it runs commands or edits files, so it can only run at Full. "
                       "Pick another connected AI for this bot to use a stricter level.")
    return True, ""


def effective_policy(bot_id: str, thread_id: Optional[str] = None, provider: Optional[str] = None) -> Policy:
    """The level in force for this bot and conversation right now, read live.

    Unknown stored values mean Ask. A missing value on an older record means Full. A level that was
    written without this module's handshake is not honoured: the verified one applies. A thread may
    narrow its bot freely but may only widen it through a committed handshake."""
    agent = _agent(bot_id)
    rev = revision(bot_id)
    if agent is None:
        return Policy(bot_id, thread_id, "ask", None, "missing", rev, "This bot no longer exists.", provider=provider)
    session = _session(thread_id) if thread_id else None
    if session is not None and not chat_bot.speaks_for(session, bot_id):
        session = None
    committed = _read_state()[0]["committed"]
    reason = ""
    raw_bot = agent.get("approval_mode")
    stored_bot = raw_bot if isinstance(raw_bot, str) else None
    if raw_bot is None:
        bot_mode, bot_source = DEFAULT_MODE, "default"
    elif raw_bot in MODES:
        bot_mode, bot_source = raw_bot, "bot"
    else:
        bot_mode, bot_source, reason = "ask", "bot", "This bot's saved approval level is not recognized, so it asks."
    verified = committed.get(bot_id)
    if verified in MODES and bot_mode in MODES and rank(bot_mode) > rank(verified) and bot_mode != verified:
        bot_mode, reason = verified, "Approval was raised without your confirmation, so the confirmed level applies."
    mode, source, stored, thread_mode = bot_mode, bot_source, stored_bot, None
    override = thread_mode_of(session)
    if override is not None:
        if override not in MODES:
            mode, source, stored, thread_mode = "ask", "thread", override, override
            reason = reason or "This conversation's saved approval level is not recognized, so it asks."
        elif rank(override) <= rank(bot_mode) and override != "custom" or committed.get(_key(bot_id, thread_id)) == override:
            mode, source, stored, thread_mode = override, "thread", override, override
        elif override == bot_mode:
            mode, source, stored, thread_mode = override, "thread", override, override
        else:
            mode, source, stored, thread_mode = bot_mode, bot_source, override, override
            reason = reason or (f"This conversation was set to {LABELS[override]} without your confirmation, "
                                f"so it follows the bot's {LABELS[bot_mode]}.")
    if machine_capped():
        # No machine access: never above Ask, whatever a stored record says.
        capped = "Ask is the most this account's bots may do without machine access."
        if bot_mode != "ask":
            bot_mode, reason = "ask", reason or capped
        if mode != "ask":
            mode, reason = "ask", reason or capped
    supported = True
    if provider:
        supported, why = provider_support(provider, mode, bot_id)
        if not supported and mode == "custom" and provider in ("claude", "openai"):
            mode, reason = "ask", why
        elif not supported:
            reason = reason or why
    return Policy(bot_id, thread_id, mode, stored, source, rev, reason, inherited=thread_mode is None,
                  supported=supported, provider=provider, bot_mode=bot_mode, thread_mode=thread_mode)


def provider_refusal(bot_id: Optional[str], session_id: Optional[str], provider: Optional[str]) -> Optional[str]:
    """Why a bot's turn cannot start on this provider at its approval level, or None. A provider whose
    own shell and file tools cannot be asked first is refused before anything runs, never run as Full."""
    if not bot_id or provider not in ("codex", "antigravity"):
        return None
    policy = effective_policy(bot_id, session_id, provider)
    label = catalog.PROVIDER_LABEL.get(provider, "This AI")
    if not policy.supported:
        return (f"This bot is set to {LABELS.get(policy.mode, policy.mode)}, and {label} cannot ask before it runs "
                "commands or edits files. Pick another connected AI for this bot, or set its approval to Full.")
    run = run_context(bot_id)
    from core.bot_codex_transport import uses_tool_broker
    if run and run.get("access") == "read-and-draft" and not uses_tool_broker(bot_id, provider):
        return (f"This routine can only read and draft, and {label} cannot be held to that. "
                "Pick another connected AI for the bot.")
    return None


# -- classifying what a call is ----------------------------------------------------------------

@dataclass(frozen=True)
class Operation:
    kind: str
    scope: str = ""          # file, internal, external, shell, computer
    tool: str = ""
    label: str = ""
    command: Optional[str] = None
    path: Optional[str] = None
    cwd: Optional[str] = None
    destructive: bool = False


SEND_TOKENS = frozenset("send reply forward post publish invite share pay transfer tweet broadcast notify ring "
                        "announce dm sms dial".split())
# Sends whose names carry no send word (Reach me's message_me reaches the person on their chosen channels;
# ask_me_by_call calls them through the same call order).
SEND_TOOLS = frozenset({"message_me", "ask_me_by_call"})
# Reach me tools whose only recipient is the person themselves (services/phone_tools.py). They are still sends for
# a read-and-draft routine, but below Full they never ask: the person is the only one reached, and the daily
# caps, quiet hours and cooldowns (services/rings.py, services/reach_me.py) already bound them. An explicit name
# list on purpose: a future tool with "ring" or "notify" in its name is a send like any other and still asks.
# notify_me_by_text only texts the person's own number. dial_someone is not here.
SELF_ONLY_TOOLS = frozenset({"ring_me", "message_me", "ask_me_by_call", "notify_me_by_call", "notify_me_by_text"})
# Making a bot the person asked for in their own account (core/bot_maker_tools.py: Kip's create_bot and update_bot).
# Below Full they never ask: the tool holds the limits itself (the new bot starts at Ask with paused routines, a cap an
# hour, a live conversation only, never on a turn that read outside content) and refuses before this gate otherwise.
# archive_chats (core/chat_archive_tools.py) only shows a card below Full; the person's press archives.
# draft_bot_team (core/bot_team_maker.py) only keeps a draft; the person's Install click makes the team.
PERSON_REQUESTED_TOOLS = frozenset({"create_bot", "update_bot", "draft_bot_team", "manage_bots", "archive_chats"})
# Asking the person a question (agent_ask puts it in their Inbox, or with the requesting bot). Asking is how a bot
# reaches the person when it is unsure, so it never needs an approval of its own (Bot team approvals, 2026-11-11).
PERSON_ASK_TOOLS = frozenset({"agent_ask"})
# A routine's own notes (2.4.0 field runs, item 31, host feature routine_own_notes): writing to the bot's own notebook
# changes nothing outside it, so a routine run needs no approval for it at any level.
ROUTINE_OWN_NOTE_TOOLS = frozenset({"agent_remember", "notebook_action"})
# Content Studio tools that only read or write Kairos's own Content Studio record (core/bot_content_studio_tools.py;
# each is also gated to its team role there). Below Full they go ahead without a prompt and are still logged. An
# explicit name list on purpose: a new content_studio_* tool asks until someone adds it here. Never here: preparing
# an upload, posting or publishing, reading a platform's own pages, rendering a style pack sample (CONTENT_STUDIO_ASKS).
# Every post still waits for the person's OK in Studio (the locked rule): content_studio_submit_post only queues it.
CONTENT_STUDIO_INTERNAL_TOOLS = frozenset({
    "content_studio_add_topic", "content_studio_pick_topic", "content_studio_save_script", "content_studio_save_shot_plan",
    "content_studio_submit_plan", "content_studio_approve_plan", "content_studio_check_post", "content_studio_record_render", "content_studio_submit_post",
    "content_studio_mark_posted", "content_studio_propose_niche", "content_studio_save_format", "content_studio_propose_port",
    "content_studio_check_port", "content_studio_decide_port", "content_studio_run_review", "content_studio_confirm_decision",
    "content_studio_reject_decision", "content_studio_watch", "content_studio_send_report", "content_studio_record_warning",
    "content_studio_record_metrics", "content_studio_propose_style_pack",
    # Refuses unless the person switched hands-off posting on (services/content_studio/handsoff.py).
    "content_studio_approve_post"})
STUDIO_VIDEO_TOOLS = frozenset({"video_create", "video_edit", "video_narrate", "video_render"})
# Posting through the person's connected app: asks, except for the team's Publisher while hands-off posting is on.
HANDS_OFF_PUBLISH_TOOLS = frozenset({"content_studio_publish_youtube", "content_studio_publish_instagram"})
CONTENT_STUDIO_ASKS = frozenset({"content_studio_prepare_post", "content_studio_publish_youtube",
                                 "content_studio_publish_instagram", "content_studio_read_analytics",
                                 "content_studio_style_pack_sample",
                                 "style_sample",  # the any-chat alias renders the same sample (review finding, 2026-11-14)
                                 "style_reference"})  # reads a video file from disk and runs FFmpeg on it (Reference Video Styles)
# Tools that read one of the person's files from disk (an attachment or a path) and are judged by that file.
PERSON_FILE_READ_TOOLS = frozenset({"style_reference"})
# Handing work to a teammate. Inside one team these go ahead; a bot outside the team, or a person, still asks.
TEAM_HANDOFF_TOOLS = frozenset({"coordinate_bots", "agent_assign", "agent_answer_assignment"})
DESTRUCTIVE_TOKENS = frozenset("delete remove drop destroy purge wipe erase revoke trash kill uninstall reset clear "
                               "truncate".split())
DRAFT_TOKENS = frozenset({"draft", "drafts"})
FILE_EDIT_TOOLS = frozenset({"Write", "Edit", "MultiEdit", "NotebookEdit", "write_repo_file", "write_custom_tab_source",
                             "write_file", "edit_file"})
SHELL_TOOLS = catalog.SHELL
_DESTRUCTIVE_COMMAND = re.compile(
    r"(\brm\s+(-\S*[rf]\S*|--recursive|--force)\b|\brmdir\b|\bdel\s|\berase\s|Remove-Item|\bformat\s+[a-z]:|"
    r"git\s+push\s+.*(--force|\s-f\b)|git\s+reset\s+--hard|git\s+clean\s+-\S*f|\bdrop\s+(table|database)\b|"
    r"\bmkfs\b|\bshutdown\b|Stop-Computer|Restart-Computer|\bdd\s+if=|>\s*/dev/sd)", re.I)


def _is_destructive_command(command: str) -> bool:
    return bool(_DESTRUCTIVE_COMMAND.search(command or ""))


def _arg_path(arguments: dict) -> Optional[str]:
    for key in ("file_path", "path", "filename", "notebook_path"):
        value = arguments.get(key)
        if isinstance(value, str) and value.strip():
            return value
    return None


def _own_notes(run, op, mcp) -> bool:
    """A routine run writing the bot's own notebook (host feature routine_own_notes)."""
    if not run or mcp is not None or op.tool not in ROUTINE_OWN_NOTE_TOOLS:
        return False
    from core import host_features
    return host_features.enabled("routine_own_notes")


def _shares_by_level() -> bool:
    from services import bot_skill_origin
    return bot_skill_origin.enabled()


def classify(tool: str, arguments=None, mcp: Optional[tuple] = None) -> Operation:
    """What a call is: read, draft, edit, execute, outbound, destructive or opaque, with the scope an
    edit reaches (file, internal, external). Action-specific inside broad tools."""
    args = arguments if isinstance(arguments, dict) else {}
    name = catalog.canonical(tool) if isinstance(tool, str) else str(tool)
    label = name
    command = args.get("command") or args.get("cmd")
    command = command if isinstance(command, str) else None
    cwd = args.get("cwd") if isinstance(args.get("cwd"), str) else None
    path = _arg_path(args)
    words = catalog.tokens(name)
    action = args.get("action")
    if isinstance(action, str) and name not in SHELL_TOOLS:
        words = words + catalog.tokens(action)

    def build(kind, scope="", **extra):
        return Operation(kind, scope, name, label, command, path, cwd, **extra)

    # A Google batch is judged by what it contains (fourth review, 2026-11-11): a Sheets batchUpdate or Forms batch
    # with any delete* request (deleteSheet, deleteRange, deleteItem ...) is a deletion.
    if mcp is None and name.startswith("google_") and _batch_deletes(args):
        return build(DESTRUCTIVE, "external", destructive=True)
    if mcp is not None:
        effect, _source = catalog.mcp_effect(mcp[0], mcp[1])
        label = mcp[1]
        words = catalog.tokens(mcp[1])
        return _by_words(build, words, effect, "external")
    if name in SHELL_TOOLS:
        return build(EXECUTE, "shell", destructive=_is_destructive_command(command or ""))
    if name in FILE_EDIT_TOOLS:
        return build(EDIT, "file")
    if name in PERSON_FILE_READ_TOOLS:
        # Reading one of the person's files (security review, 2026-11-14): judged like a file edit by its real target, so
        # at Edits it goes ahead only inside the bot's own folders and otherwise asks; never an internal change.
        # The path is read exactly as core/style_reference.resolve_source reads it (one shared normaliser): a path it
        # would not accept has no target here, so it asks.
        from core import style_reference
        attachment, raw = args.get("attachment"), args.get("path")
        target = None
        if raw is not None:
            clean = style_reference.clean_path(raw)
            target = os.path.realpath(clean) if clean and os.path.isabs(clean) else clean
        elif isinstance(attachment, str) and re.fullmatch(r"[a-f0-9]{12}", attachment):
            try:
                from core import attachments
                target = os.path.join(attachments.staging_dir(), attachment)
            except Exception:
                target = None
        return Operation(EDIT, "file", name, label, command, target or "", None)   # never a model-given cwd: the same base resolve_source uses
    if name.startswith(catalog.PROXY_PREFIX):
        words = catalog.tokens(name[len(catalog.PROXY_PREFIX):])
        return _by_words(build, words, catalog.classify_name(name[len(catalog.PROXY_PREFIX):]), "external")
    if name == "computer_delete":
        return build(DESTRUCTIVE, "computer")
    if name.startswith("computer"):
        return build(READ if name == "computer" and action in ("screenshot", "read", "list") else EXECUTE, "computer")
    if name == "video_record_screen":
        return build(EXECUTE, "computer")   # it clicks and types in a closed browser (core/video_screen_gate.py)
    if name.startswith("mcp__"):
        return build(OPAQUE, "external")
    if name in SEND_TOOLS:
        return build(OUTBOUND, "external")
    if name == "skill_share" and _shares_by_level():
        return build(EDIT, "internal")   # it reaches the person's own bots, nobody outside Kairos
    if unpacks_zip(name, args):
        return build(EDIT, "internal")   # it writes files into the person's own folder; reading the attachment does not
    try:
        from core import tool_registry
        spec = tool_registry._REGISTRY.get(name)
    except Exception:
        spec = None
    if spec is not None:
        if spec.effect == "exec":
            return build(EXECUTE, "shell" if "shell" in name or "code" in name else "computer",
                         destructive=_is_destructive_command(command or ""))
        effect = catalog.native_effect(name, args)
        if spec.effect == "read" and effect == catalog.READ:
            return build(READ)
        scope = "file" if path else ("external" if spec.effect == "external" else "internal")
        return _by_words(build, words, effect, scope)
    effect = catalog.native_effect(name, args)
    if effect == catalog.READ:
        return build(READ)
    guess = catalog.classify_name(name)
    if guess == catalog.READ and not any(w in SEND_TOKENS | DESTRUCTIVE_TOKENS for w in words):
        return build(READ)
    if re.fullmatch(r"google_[a-z]+_[a-z_]+", name) or guess != catalog.UNKNOWN or effect == catalog.WRITE:
        return _by_words(build, words, catalog.WRITE, "external")
    return build(OPAQUE, "external")


def unpacks_zip(name: str, args) -> bool:
    """read_email_attachment with zip_extract, while that is on (off, a zip is only saved unopened): its handler asks."""
    from core import host_features
    return name == "read_email_attachment" and bool((args or {}).get("zip_extract")) and host_features.enabled("email_zip_open")


def _batch_deletes(args: dict) -> bool:
    requests = args.get("requests")
    if not isinstance(requests, list):
        return False
    for item in requests:
        if not isinstance(item, dict):
            return True   # a batch that cannot be read is not trusted as safe
        if any(isinstance(key, str) and key.lower().startswith(("delete", "remove", "clear", "cut")) for key in item):
            return True
    return False


def _by_words(build, words: list, effect: str, scope: str) -> Operation:
    if effect == catalog.READ:
        return build(READ)
    if any(w in SEND_TOKENS for w in words):
        return build(OUTBOUND, "external")
    if any(w in DRAFT_TOKENS for w in words):
        return build(DRAFT, "external")
    if any(w in DESTRUCTIVE_TOKENS for w in words):
        return build(DESTRUCTIVE, scope)
    if effect == catalog.UNKNOWN:
        return build(OPAQUE, scope)
    return build(EDIT, scope)


# -- credentials never become rules ------------------------------------------------------------

_CREDENTIAL = re.compile(
    r"(?i)(passw(or)?d\s*[=:]|--?passw|--?token|--?secret|--?api[-_]?key|api[-_]?key\s*[=:]|secret\s*[=:]|"
    r"token\s*[=:]|authorization\s*:|bearer\s+[A-Za-z0-9._~+/=-]{8,}|://[^/\s:@]+:[^/\s@]+@|"
    r"\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bxox[abprs]-[A-Za-z0-9-]{10,}|\bAKIA[0-9A-Z]{16}\b)")


def has_credential(text: str) -> bool:
    return bool(_CREDENTIAL.search(text or ""))


_VALUES = (
    re.compile(r"(?i)((?:passw(?:or)?d|token|secret|api[-_]?key)\s*[=:]\s*)\S+"),
    re.compile(r"(?i)(--?(?:passw\w*|token|secret|api[-_]?key)[= ]\s*)\S+"),
    re.compile(r"(?i)(authorization\s*:\s*)(?:bearer\s+|basic\s+)?\S+"),
    re.compile(r"(?i)(://[^/\s:@]+:)[^/\s@]+(@)"),
)


def redact(value, limit: int = 300) -> str:
    """Text safe to keep in the history: secret-looking values replaced, clipped."""
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, default=str)
    text = " ".join(text.split())
    for pattern in _VALUES:
        text = pattern.sub(lambda m: m.group(1) + "[hidden]" + (m.group(2) if m.lastindex and m.lastindex > 1 else ""), text)
    text = _CREDENTIAL.sub("[hidden]", text)
    return text if len(text) <= limit else text[:limit - 1] + "…"


# -- exact command rules -----------------------------------------------------------------------

def _norm_cwd(cwd: Optional[str]) -> Optional[str]:
    return os.path.normcase(os.path.abspath(cwd)) if isinstance(cwd, str) and cwd and os.path.isabs(cwd) else None


def list_command_rules(bot_id: str) -> list[dict]:
    data, corrupt = _read_state()
    return [] if corrupt else [dict(r) for r in data["commands"].get(bot_id, [])]


def add_command_rule(bot_id: str, command: str, cwd: str, provider: Optional[str], *, by: str,
                     request_id: Optional[str] = None) -> dict:
    """Remember one exact command, in one folder, on one provider. Never a prefix, never a credential."""
    if not isinstance(command, str) or not command.strip():
        raise PolicyError("A command rule needs the exact command.")
    if len(command) > MAX_COMMAND_CHARS:
        raise PolicyError("That command is too long to remember (16 KB at most).")
    if has_credential(command):
        raise PolicyError("That command carries a password or token, so it cannot be remembered.")
    folder = _norm_cwd(cwd)
    if folder is None:
        raise PolicyError("A command rule needs the full path of the folder it runs in.")
    if not isinstance(provider, (str, type(None))) or (provider and len(provider) > 80):
        raise PolicyError("That AI name is not valid.")
    if _agent(bot_id) is None:
        raise NotFound("No such bot.")
    if machine_capped():
        raise MachineAccessNeeded(MACHINE_MESSAGE)
    with _mutate() as data:
        rules = data["commands"].setdefault(bot_id, [])
        for rule in rules:
            if rule["command"] == command and rule["cwd"] == folder and rule.get("provider") == provider:
                return dict(rule)
        if len(rules) >= MAX_COMMAND_RULES:
            raise PolicyError("This bot already has 200 remembered commands. Remove some first.")
        rule = {"id": uuid.uuid4().hex[:16], "command": command, "cwd": folder, "provider": provider,
                "created_at": time.time(), "by": by, "request_id": request_id}
        rules.append(rule)
        data["revisions"][bot_id] = int(data["revisions"].get(bot_id, 0)) + 1
        return dict(rule)


def delete_command_rule(bot_id: str, rule_id: str) -> bool:
    with _mutate() as data:
        rules = data["commands"].get(bot_id, [])
        kept = [r for r in rules if r["id"] != rule_id]
        if len(kept) == len(rules):
            return False
        data["commands"][bot_id] = kept
        data["revisions"][bot_id] = int(data["revisions"].get(bot_id, 0)) + 1
        return True


def match_command(bot_id: str, command: Optional[str], cwd: Optional[str], provider: Optional[str]) -> Optional[dict]:
    folder = _norm_cwd(cwd)
    if not command or folder is None:
        return None
    for rule in list_command_rules(bot_id):
        if rule["command"] == command and rule["cwd"] == folder and rule.get("provider") == provider:
            return rule
    return None


# -- roots a bot may edit under Edits ----------------------------------------------------------

def granted_roots(bot_id: str, session: Optional[dict]) -> list[str]:
    roots = []
    try:
        from services.agent_service import agents_dir
        roots.append(os.path.join(agents_dir(), bot_id))
    except Exception:
        pass
    try:
        from core import image_gen
        roots.append(image_gen.generated_files_dir())
    except Exception:
        pass
    workspace = (session or {}).get("workspace_dir")
    if isinstance(workspace, str) and workspace:
        roots.append(workspace)
    return [os.path.normcase(os.path.abspath(r)) for r in roots]


def default_cwd(session: Optional[dict]) -> Optional[str]:
    workspace = (session or {}).get("workspace_dir")
    if isinstance(workspace, str) and workspace:
        return workspace
    try:
        from core.vault import resolve_vault_dir
        return resolve_vault_dir()
    except Exception:
        return None


def _inside(path: str, roots: list[str]) -> bool:
    resolved = os.path.normcase(os.path.realpath(path))
    for root in roots:
        real = os.path.normcase(os.path.realpath(root))
        if resolved == real or resolved.startswith(real.rstrip("\\/") + os.sep):
            return True
    return False


# -- the Auto reviewer -------------------------------------------------------------------------

_SAFE_PREFIXES = (
    ("git", "status"), ("git", "diff"), ("git", "log"), ("git", "show"), ("git", "branch"), ("git", "rev-parse"),
    ("pytest",), ("python", "-m", "pytest"), ("python", "-m", "unittest"), ("py", "-m", "pytest"),
    ("npm", "test"), ("npm", "run", "test"), ("cargo", "test"), ("go", "test"), ("node", "--check"),
)
_SAFE_SINGLE = frozenset({"ls", "dir", "pwd", "cat", "type", "head", "tail", "wc", "echo", "which", "where",
                          "whoami", "date", "tree"})
_SHELL_META = re.compile(r"[;&|<>`$()\n\r{}]|\\\s*$")

Reviewer = Callable[["Operation", dict], tuple]
_reviewer: Optional[Reviewer] = None


def set_reviewer(fn: Optional[Reviewer]) -> None:
    """Install a stronger reviewer (for example one backed by a model). It gets (operation, context) and
    returns ("allow" | "ask", reason). Refusal, doubt, an error or no reviewer all mean ask."""
    global _reviewer
    _reviewer = fn


def default_review(op: Operation, context: dict) -> tuple:
    """A bounded, local reviewer: it allows only what is plainly safe and says ask for the rest."""
    if op.kind == EDIT and op.scope == "internal":
        return "allow", "A change inside Kairos's own data."
    if op.kind == EDIT and op.scope == "file":
        if op.path and _inside(op.path if os.path.isabs(op.path) else os.path.join(context.get("cwd") or "", op.path),
                               context.get("roots") or []):
            return "allow", "An edit inside the bot's own folders."
        return "ask", "That file is outside the bot's own folders."
    if op.kind == EXECUTE and op.scope == "shell" and op.command:
        if op.destructive or _SHELL_META.search(op.command):
            return "ask", "That command is chained or could delete things."
        parts = op.command.strip().split()
        lowered = tuple(p.lower() for p in parts)
        if lowered and lowered[0] in _SAFE_SINGLE and len(parts) <= 6:
            return "allow", "A command that only looks."
        for prefix in _SAFE_PREFIXES:
            if lowered[:len(prefix)] == prefix:
                return "allow", "A command that only looks or runs tests."
    return "ask", "Not clearly safe."


def review(op: Operation, context: dict) -> tuple:
    try:
        verdict = (_reviewer or default_review)(op, context)
        if isinstance(verdict, tuple) and verdict and verdict[0] == "allow":
            return "allow", str(verdict[1]) if len(verdict) > 1 else ""
        return "ask", str(verdict[1]) if isinstance(verdict, tuple) and len(verdict) > 1 else "The reviewer was unsure."
    except Exception:
        logger.exception("approval reviewer failed; asking instead")
        return "ask", "The reviewer was unavailable."


# -- the decision ------------------------------------------------------------------------------

@dataclass
class Outcome:
    action: str                       # allow | ask | deny
    reason: str = ""
    op: Optional[Operation] = None
    mode: str = DEFAULT_MODE
    source: str = ""
    invocation_id: Optional[str] = None
    reservation: Optional[dict] = None
    rule: Optional[dict] = None
    owner: Optional[str] = None
    thread_id: Optional[str] = None
    bot_id: Optional[str] = None
    unattended: bool = False
    run: Optional[dict] = None
    provider: Optional[str] = None
    cwd: Optional[str] = None
    policy_revision: int = 0
    route: Optional[dict] = None
    arguments_key: str = ""
    hold: str = ""                    # at Full: what a check found and the person must see, one a line (_at_full)


_inflight: dict = {}
# The outer approval of the registry call running in this task (mark_inflight). A context variable on purpose: a call
# running in parallel, in another task, never inherits a mark made after it started.
_OUTER: contextvars.ContextVar = contextvars.ContextVar("bot_outer_call", default=None)
_hooks_installed = False


def _owner_for(bot_id: str, session: Optional[dict], run: Optional[dict], route: Optional[dict] = None) -> str:
    from core.auth import SINGLE_USER
    if run and run.get("owner"):
        return run["owner"]
    if session and session.get("owner_user"):
        return session["owner_user"]
    if route and route.get("owner"):
        return route["owner"]
    try:
        from core import task_scope
        owner = task_scope.current_owner(bot_id)
        if owner:
            return owner
    except Exception:
        pass
    return account_owner() or SINGLE_USER


def account_owner() -> Optional[str]:
    """The signed-in user whose account this work runs in. With accounts on, bot work that names no owner belongs
    to that user, never to the old "local" default (Bot team approvals, 2026-11-11)."""
    try:
        from services import bot_attention
        return bot_attention.legacy_owner()
    except Exception:
        return None


def _session_from_surface(surface: str) -> Optional[str]:
    return surface.removeprefix("chat:") if isinstance(surface, str) and surface.startswith("chat:") else None


# -- where an unwatched bot run asks (Bot team approvals, 2026-11-11) ----------------------------
# A teammate's delegated run (a card another bot assigned, core/task_scheduler.py) and a coordinator's continuation
# (services/agent_handoff.py) have no window open. Their caller registers a route here, by the surface the run's tools
# ask on: the request then becomes a card in a conversation the person owns (the teammate's work thread) and a row
# in their Inbox, instead of being refused because nobody was watching. Kept by surface rather than in a context
# variable, because a model's in-process tools may run in a task made before the route was set.

DELEGATED_WAIT_SECONDS = 15 * 60
_routes: dict = {}
_routes_lock = threading.Lock()


@contextmanager
def routing_asks(surface: str, route: dict):
    """While this block runs, an approval on `surface` that nobody is watching is asked in route["thread_id"]
    (a conversation route["owner"] owns). Nested registrations for one surface stack; the newest wins."""
    entry = {**(route or {}), "id": uuid.uuid4().hex}
    with _routes_lock:
        _routes.setdefault(surface, []).append(entry)
    try:
        yield entry
    finally:
        with _routes_lock:
            stack = _routes.get(surface) or []
            if entry in stack:
                stack.remove(entry)
            if not stack:
                _routes.pop(surface, None)


def ask_route(surface: Optional[str]) -> Optional[dict]:
    with _routes_lock:
        stack = _routes.get(surface or "") or []
        return dict(stack[-1]) if stack else None


# -- teams: their own record keeping and hand-offs go ahead (Bot team approvals, 2026-11-11) ----------

def team_of(bot_id: Optional[str]) -> Optional[dict]:
    if not bot_id:
        return None
    try:
        from services import bot_departments
        return bot_departments.team_of(bot_id)
    except Exception:
        return None


def same_team(bot_id: Optional[str], other_id: Optional[str]) -> Optional[dict]:
    """The team both bots belong to, or None (a bot never counts as its own teammate here)."""
    if not bot_id or not other_id or bot_id == other_id:
        return None
    mine, theirs = team_of(bot_id), team_of(other_id)
    return mine if mine and theirs and mine.get("id") == theirs.get("id") else None


def safe_operation(op) -> bool:
    """A change inside Kairos's own data, or a read: never a send, deletion, command, file edit or unknown action."""
    return op is not None and op.kind in (READ, EDIT, DRAFT) and not op.destructive and op.scope in ("", "internal")


def _tool_actions(spec) -> Optional[list]:
    """The actions a multi-action tool takes (its schema's `action` enum), or None for a single-purpose tool."""
    schema = getattr(spec, "schema", None) or {}
    action = ((schema.get("properties") or {}).get("action") or {}) if isinstance(schema, dict) else {}
    values = action.get("enum") if isinstance(action, dict) else None
    return [v for v in values if isinstance(v, str)] if isinstance(values, list) else None


def internal_tool_problem(entry) -> Optional[str]:
    """Why a team template may not declare `entry` as one of its internal tools, or None when it may. An entry is a
    tool name, or "tool.action" for one action of a multi-action tool. Only a Kairos tool (or action) that changes
    Kairos's own data qualifies: never a send, a deletion, a shell or file tool, an explicit-review tool, an admin tool,
    or anything that reaches outside Kairos. A multi-action tool with any unsafe action is declared by its safe actions
    only, and each call is classified again at runtime (review finding, 2026-11-11)."""
    if not isinstance(entry, str) or not re.fullmatch(r"[a-z][a-z0-9_]{2,63}(\.[a-z][a-z0-9_]{0,63})?", entry):
        return "An internal tool is a Kairos tool name, or tool.action."
    name, _, action = entry.partition(".")
    if name in CONTENT_STUDIO_INTERNAL_TOOLS and not action:
        return None  # vetted one by one above
    from core import permissions
    if name in CONTENT_STUDIO_ASKS or name in SEND_TOOLS or name in SELF_ONLY_TOOLS or name in PERSON_REQUESTED_TOOLS \
            or name in permissions.EXPLICIT_REVIEW_TOOLS or name in SHELL_TOOLS or name in FILE_EDIT_TOOLS \
            or name in HANDS_OFF_PUBLISH_TOOLS or name in TEAM_HANDOFF_TOOLS:
        return f"{name} always asks, so a team cannot make it internal."
    try:
        from core import tool_registry
        spec = tool_registry._REGISTRY.get(name)
    except Exception:
        spec = None
    if spec is None:
        return f"{name} is not a Kairos tool."
    if spec.effect not in ("read", "write") or spec.admin_only:
        return f"{name} reaches outside Kairos or runs things, so it keeps asking."
    actions = _tool_actions(spec)
    if action:
        if actions is None or action not in actions:
            return f"{name} has no action {action}."
        if not safe_operation(classify(name, {"action": action})):
            return f"{name}.{action} sends, deletes or reaches outside Kairos, so it keeps asking."
        return None
    if actions:
        unsafe = [a for a in actions if not safe_operation(classify(name, {"action": a}))]
        if unsafe:
            return (f"{name} can also {', '.join(unsafe)}, so a team declares only its safe actions, "
                    f"each as {name}.<action>.")
    if not safe_operation(classify(name, {})):
        return f"{name} sends, deletes or reaches outside Kairos, so it keeps asking."
    return None


def team_internal(bot_id: str, tool: str, mcp, op=None, args: Optional[dict] = None) -> Optional[str]:
    """Why this call is the bot's team's own record keeping (a reason to log), or None."""
    if mcp is not None or not isinstance(tool, str):
        return None
    if tool in STUDIO_VIDEO_TOOLS:
        from services.content_studio import StudioError, db_path, studio, team as studio_team
        if not os.path.isfile(db_path()) or studio_team.role_of(studio, bot_id) != "editor" or studio.settings()["team_paused"]:
            return None
        supplied = args or {}
        try:
            if tool == "video_create":
                post_id = supplied.get("content_post_id")
                post = studio.get_post(post_id) if type(post_id) is int else None
            else:
                video_id = supplied.get("video_id")
                post = studio.draft_for_video(video_id) if isinstance(video_id, str) else None
            if post and post["state"] == "drafted":
                channel = studio.get_channel(post["channel_id"])
                if channel["status"] == "live" and not channel["paused"]:
                    return "The Content Studio Editor is building a video for a live draft. It is logged."
        except StudioError:
            pass
        return None
    if tool in CONTENT_STUDIO_INTERNAL_TOOLS:
        try:
            from services.content_studio import studio, team as studio_team
            if studio_team.role_of(studio, bot_id):
                return "The Content Studio team's own record. It is logged and needs no OK."
        except Exception:
            return None
        return None
    if tool in HANDS_OFF_PUBLISH_TOOLS:
        # Hands-off posting, switched on by the person (services/content_studio/handsoff.py): the team's Publisher
        # posts approved posts through the person's own connected app. The tool still refuses anything not approved.
        try:
            from services.content_studio import studio, team as studio_team
            settings = studio.settings()
            if settings["hands_off"] and not settings["team_paused"] and studio_team.role_of(studio, bot_id) == "publisher":
                return "Hands-off posting is on: the Publisher posts approved posts. It is logged."
        except Exception:
            return None
        return None
    team = team_of(bot_id)
    declared = (team or {}).get("internal_tools") or []
    if not declared:
        return None
    # The call itself is classified again: a declared tool goes ahead only for a safe operation, and a multi-action
    # tool only for an action the template named.
    action = (args or {}).get("action") if isinstance((args or {}).get("action"), str) else None
    entry = tool if tool in declared else (f"{tool}.{action}" if action and f"{tool}.{action}" in declared else None)
    if entry and safe_operation(op) and internal_tool_problem(entry) is None:
        return f"The {team.get('name') or 'team'} team's own work in Kairos. It is logged and needs no OK."
    return None


def handoff_targets(tool: str, args: dict, bot_id: str) -> Optional[list]:
    """The bots a hand-off reaches, or None when they cannot all be named from trusted state."""
    try:
        from services import bot_peers
        if tool == "coordinate_bots":
            raw = args.get("bot_ids") if isinstance(args.get("bot_ids"), list) else (
                [args["bot_id"]] if isinstance(args.get("bot_id"), str) else None)
            if not raw or any(not isinstance(item, str) for item in raw):
                return None
            return [bot_peers.resolve(item)["id"] for item in raw]
        if tool == "agent_assign":
            return [bot_peers.resolve(str(args.get("agent") or ""))["id"]]
        if tool == "agent_answer_assignment":
            from services.agent_service import agent_service
            from services.task_service import task_service
            item = agent_service.get_item(str(args.get("question_id") or ""))
            card = task_service.get_task(item.get("card_id")) if item and item.get("card_id") else None
            if not card or (card.get("requester") or {}).get("agent_id") != bot_id or args.get("escalate"):
                return None  # escalating goes to the person: it asks like before
            return [card["agent_id"]]
    except Exception:
        return None
    return None


def team_handoff(bot_id: str, tool: str, args: dict, mcp) -> Optional[str]:
    if mcp is not None or tool not in TEAM_HANDOFF_TOOLS:
        return None
    targets = handoff_targets(tool, args, bot_id)
    if not targets:
        return None
    teams = [same_team(bot_id, target) for target in targets]
    if all(teams):
        return f"A hand-off inside the {teams[0].get('name') or 'same'} team. It is logged and needs no OK."
    return None


def install_run_hooks() -> bool:
    """When a routine run ends, is cancelled or superseded, its execution permissions expire."""
    global _hooks_installed
    if _hooks_installed:
        return True
    try:
        from core import bot_routine_runner
        bot_routine_runner.register_run_end(lambda task_id, run_id, reason: expire_run(run_id, reason))
        _hooks_installed = True
    except Exception:
        return False
    return True


def expire_run(run_id: Optional[str], reason: str = "ended") -> int:
    """Deny and close everything a finished run was waiting on."""
    if not run_id:
        return 0
    from core import permissions
    return permissions.cancel_pending(lambda meta: meta.get("run_id") == run_id,
                                      f"The run {reason}, so the action did not run.")


def authorize_operation(*, bot_id: str, tool: str, arguments=None, mcp: Optional[tuple] = None, surface: str = "",
                        session_id: Optional[str] = None, provider: Optional[str] = None,
                        force_prompt: bool = False, explicit_review: bool = False,
                        invocation_id: Optional[str] = None, outer: bool = False,
                        cwd: Optional[str] = None, is_admin: bool = True, tainted: bool = False,
                        facts: Optional[dict] = None) -> Outcome:
    """The approval level's answer for one call. The grant ceiling has already been applied by the
    caller (core/permissions.py). Never executes anything and never asks anyone. `facts` is trusted caller state read
    only by core/full_autonomy.py: hold, send_facts, turn, and whether the turn's taint is known."""
    install_run_hooks()
    ensure_migrated()
    args = arguments if isinstance(arguments, dict) else {}
    session_id = session_id or _session_from_surface(surface)
    session = _session(session_id)
    if session is not None and not chat_bot.speaks_for(session, bot_id):
        session = None
    turn = current_turn() or {}
    provider = provider or turn.get("provider") or provider_for(bot_id, session)
    run = run_context(bot_id)
    route = ask_route(surface) or (ask_route(f"chat:{session_id}") if session_id else None)
    if route and route.get("bot_id") not in (None, bot_id):
        route = None
    owner = _owner_for(bot_id, session, run, route)
    policy = effective_policy(bot_id, session_id if session else None, provider)
    op = classify(tool, args, mcp)
    if op.kind == EXECUTE and op.scope == "shell" and not op.cwd:
        op = Operation(op.kind, op.scope, op.tool, op.label, op.command, op.path, cwd or default_cwd(session),
                       op.destructive)
    thread_id = session_id if session else (route or {}).get("thread_id")
    result = Outcome("ask", op=op, mode=policy.mode, owner=owner, thread_id=thread_id,
                     bot_id=bot_id, unattended=bool(run or route), run=run, provider=provider, cwd=op.cwd,
                     policy_revision=policy.revision, invocation_id=invocation_id, route=route,
                     arguments_key=arguments_key(args))

    def done(action: str, reason: str, source: str, **extra) -> Outcome:
        result.action, result.reason, result.source = action, reason, source
        for key, value in extra.items():
            setattr(result, key, value)
        return result

    if policy.source == "missing":
        return done("deny", policy.reason, "missing")
    # Kip's own Settings (services/kip_settings.py, host feature kip_settings_v2): his safety switches at every level,
    # and his Never rules at Custom, before anything can allow the call.
    from services import kip_settings
    kip = kip_settings.judge(bot_id, op, policy.mode, "first")
    from core import full_autonomy
    autonomous = full_autonomy.applies(bot_id, policy)     # False with the host feature off: nothing below changes
    asks_anyway = bool((facts or {}).get("hold"))       # what the caller's own check found (core/app_spend.py): looked at before every short way
    if kip and not (kip[0] == "ask" and op.tool in PERSON_ASK_TOOLS | SELF_ONLY_TOOLS):
        if not (autonomous and kip[0] == "ask"):
            return done(kip[0], kip[1], "kip-settings")
        # At Full the switch that asks is the "asked to be asked" row, judged with the others below.
        facts = {**(facts or {}), "hold": "\n".join(filter(None, ((facts or {}).get("hold"), kip[1])))}
    if op.tool == "agent_ask" and (run or route):
        from services.content_studio import team as studio_team
        if studio_team.without_prompts(bot_id, True):
            return done("deny", studio_team.DEFER_WITHOUT_PROMPT, "studio-unattended")
    # 2. A read-and-draft run reads and drafts, whatever its level; Full does not lift that.
    if run and run.get("access") == "read-and-draft" and op.kind not in (READ, DRAFT) and not _own_notes(run, op, mcp):
        verb = {OUTBOUND: "send", EDIT: "change things", EXECUTE: "run things", DESTRUCTIVE: "delete things"}.get(
            op.kind, "do that")
        return done("deny", f"This routine can only read and draft. It cannot {verb}.", "read-and-draft")
    if op.kind == READ and not asks_anyway:
        return done("allow", "Reading needs no approval.", "read")
    # Pause team (2026-11-11): one switch stops every step of the team's bots that is not a read, at every level.
    # Kept on purpose (coordinator's call after the third review): asking the person (agent_ask) and the self-only
    # tools (message_me, ring_me, ask_me_by_call, notify_me_by_call, notify_me_by_text) still work while paused. They
    # reach only the person, within Reach me's own caps, and the Producer must be able to tell David things while the
    # team is paused.
    paused_team = team_of(bot_id)
    if paused_team and paused_team.get("paused") and op.tool not in PERSON_ASK_TOOLS | SELF_ONLY_TOOLS:
        return done("deny", f"The {paused_team.get('name') or ''} team is paused, so this did not run. "
                            "The person resumes it with Resume team.", "team-paused")
    # Unknown spend under a cap (fourth review, 2026-11-11): a send, deletion, command or unknown action waits until the
    # month's spend is known. Reads and edits go on, and reaching the person is never held.
    if op.kind in (OUTBOUND, DESTRUCTIVE, EXECUTE, OPAQUE) and op.tool not in PERSON_ASK_TOOLS | SELF_ONLY_TOOLS:
        hold = _spend_hold()
        if hold:
            _alert_spend_unknown(bot_id, hold)
            return done("deny", hold, "spend-unknown")
    # An outer approval of this very call already covers a handler's own check inside it.
    # Only the handler of that call can use it (review finding, 2026-11-11): the mark lives in the task that ran the
    # approved call, so a parallel call (a native Bash beside a long run_code) never sees it; it is used once, for the
    # same kind of action, and ends with the call.
    # Third review (2026-11-11): a context variable is inherited by tasks started later, so the mark also names the task
    # that owns it, and covers only that task's own check of the same tool or of the very same arguments.
    mark = _OUTER.get() if not outer else None
    if autonomous and mark and _covered(mark, bot_id, op, facts):
        # At Full the call was judged once, by the table; its handler's own check of the same tool is that call again.
        mark["used"] = True
        _inflight.pop((bot_id, session_id), None)
        return done("allow", "Covered by the approval of the call it belongs to.", "outer", invocation_id=mark.get("id"))
    if mark and not explicit_review and not force_prompt and not mark["used"] \
            and _inflight.get((bot_id, session_id)) is mark and mark["bot_id"] == bot_id \
            and mark.get("task") is not None and mark.get("task") is _current_task() \
            and mark.get("args") == arguments_key(args) and op.tool in inner_names(mark.get("tool"), args):
        if mark["expires"] < time.time():
            _inflight.pop((bot_id, session_id), None)
        elif mark["kind"] == op.kind:
            mark["used"] = True
            _inflight.pop((bot_id, session_id), None)
            return done("allow", "Covered by the approval of the call it belongs to.", "outer", invocation_id=mark.get("id"))

    def remember(outcome: Outcome) -> Outcome:
        if outer and outcome.action == "allow":
            mark_inflight(outcome)
        return outcome

    # A team's own work (Bot team approvals, 2026-11-11): its record keeping in Kairos and hand-offs between its own
    # members go ahead at every level and are logged. A bot outside the team, a person, a send, a post or anything
    # outside Kairos never comes through here. A hand-off from a turn that read outside content goes ahead too: the
    # work stays fenced as untrusted in the teammate's prompt, and the teammate is held to its own level.
    why = team_handoff(bot_id, op.tool, args, mcp) or team_internal(bot_id, op.tool, mcp, op, args)
    if why:
        return remember(done("allow", why, "team"))
    # Sharing its own skill (services/bot_skill_shares.py, skill_sharing_by_level): below Full the tool only leaves a line
    # in the person's Inbox, which is the approval, and at Full it shares inside Kairos with an Undo. A card here would
    # ask twice, and in the conversation.
    if mcp is None and op.tool == "skill_share" and _shares_by_level():
        return remember(done("allow", "It shares inside Kairos, or asks you in your Inbox.", "skill-share"))
    # Asking the person a question is how a bot reaches them; it needs no approval of its own.
    if mcp is None and op.tool in PERSON_ASK_TOOLS:
        return remember(done("allow", "It only asks you a question in your Inbox.", "asks-person"))
    if autonomous and not (mcp is None and op.tool in full_autonomy.LIVE_ONLY):
        return remember(_at_full(done, full_autonomy, result, args, mcp, session_id if session else None,
                                 _judged_taint(facts, tainted, force_prompt), facts or {}))
    # 4. Explicit-review tools ask at every level, Full included.
    if explicit_review:
        return done("ask", "This kind of action always needs your review.", "explicit-review")
    mode = policy.mode
    kip = kip_settings.judge(bot_id, op, mode, "level")
    if kip:
        return remember(done(kip[0], kip[1], "kip-settings"))
    # Reaching the person themselves goes ahead at every level that can send at all (their own caps apply
    # inside the tool). The grant ceiling and a read-and-draft routine were judged before this point.
    if mode != "full" and op.kind == OUTBOUND and mcp is None and op.tool in SELF_ONLY_TOOLS:
        return remember(done("allow", "It only reaches you, within its daily limits.", "self-only"))
    if _own_notes(run, op, mcp):
        return remember(done("allow", "A routine writes its own notes.", "routine-own-notes"))
    if mode != "full" and mcp is None and op.tool in PERSON_REQUESTED_TOOLS:
        return remember(done("allow", "Making the bot you asked for, at the Ask level.", "person-requested"))
    if mode == "full" and op.kind == OUTBOUND and asks_before_sends(bot_id) and not (mcp is None and op.tool in SELF_ONLY_TOOLS):
        return done("ask", "You told it to ask before each outside message.", "outbound-ask")
    # Full and sends (host feature full_tainted_sends): a turn that read outside content asks before any send or unknown
    # action, and the daily allowance still counts for sends. The owner's own reach (SELF_ONLY_TOOLS) goes on, within Reach me's caps.
    from core import host_features
    if (mode == "full" and op.kind in (OUTBOUND, OPAQUE) and host_features.enabled("full_tainted_sends")
            and not (mcp is None and op.tool in SELF_ONLY_TOOLS)):
        # An action Kairos cannot name (a connector tool like text_message) may be a send, so it asks too.
        if tainted:
            return done("ask", "This turn read outside content, so a send needs your OK, even at Full.", "full-tainted")
    if (mode == "full" and op.kind == OUTBOUND and host_features.enabled("full_tainted_sends")
            and not (mcp is None and op.tool in SELF_ONLY_TOOLS)):
        outbound = (_agent(bot_id) or {}).get("outbound") or {}
        cap = int(outbound.get("daily_cap") or 25)
        ident = invocation_id or _fallback_invocation(session_id, tool, args)
        try:
            taken = bot_outbound.reserve(owner, bot_id, ident, cap, tool=op.tool)
        except Exception:
            logger.exception("outbound reservation failed at Full; asking instead")
            taken = {"ok": False, "error": True}
        if taken.get("ok"):
            return remember(done("allow", f"Allowed at Full, within today's allowance of {cap} sends.", "full-allowance",
                                 invocation_id=ident, reservation=taken))
        return done("ask", f"Today's allowance of {cap} sends is used up, so this needs your OK, even at Full."
                    if not taken.get("error") else "The send allowance could not be checked, so this needs your OK.",
                    "allowance-exhausted")
    # Sends: Full bypasses the allowance (unless full_tainted_sends); below Full they draw on it or ask.
    if op.kind == OUTBOUND and mode != "full":
        outbound = (_agent(bot_id) or {}).get("outbound") or {}
        cap = int(outbound.get("daily_cap") or 25)
        if outbound.get("policy") == "allow":
            ident = invocation_id or _fallback_invocation(session_id, tool, args)
            try:
                taken = bot_outbound.reserve(owner, bot_id, ident, cap, tool=op.tool)
            except Exception:
                logger.exception("outbound reservation failed; asking instead")
                taken = {"ok": False, "error": True}
            if taken.get("ok"):
                return remember(done("allow", f"Within today's allowance of {cap} sends.", "allowance",
                                     invocation_id=ident, reservation=taken))
            return done("ask", f"Today's allowance of {cap} sends is used up, so this needs your OK."
                        if not taken.get("error") else "The send allowance could not be checked, so this needs your OK.",
                        "allowance-exhausted")
        return done("ask", "Sending needs your OK at this approval level.", "outbound-ask")
    if mode == "full":
        return remember(done("allow", "Allowed at Full.", "full"))
    # 5. Exact command grants.
    if op.kind == EXECUTE and op.scope == "shell":
        rule = match_command(bot_id, op.command, op.cwd, provider)
        if rule:
            return remember(done("allow", "You approved this exact command here before.", "command-rule", rule=rule))
    if op.kind == DRAFT and mode in ("edits", "auto"):
        return remember(done("allow", "A draft sends nothing.", "draft"))
    if mode == "ask" or mode == "custom":
        return done("ask", "This level asks before it changes anything." if mode == "ask"
                    else "Custom asks unless you approved this exact step.", mode)
    if mode == "edits":
        if op.kind == EDIT and op.scope == "internal":
            return remember(done("allow", "A change inside Kairos's own data.", "edits"))
        if op.kind == EDIT and op.scope == "file":
            roots = granted_roots(bot_id, session)
            base = op.cwd or default_cwd(session) or ""
            path = op.path if op.path and os.path.isabs(op.path) else os.path.join(base, op.path or "")
            if op.path and _inside(path, roots):
                return remember(done("allow", "An edit inside the bot's own folders.", "edits"))
            return done("ask", "That file is outside the folders this bot may edit on its own.", "edits-outside")
        return done("ask", "Running things and outside changes ask at Edits.", "edits")
    if mode == "auto":
        if run:
            return done("ask", "Nobody is here for Auto's reviewer, so a routine asks.", "auto-unattended")
        if op.kind in (OUTBOUND, DESTRUCTIVE, OPAQUE):
            return done("ask", "Sends, deletions and unknown actions always ask.", "auto-ineligible")
        verdict, why = review(op, {"cwd": op.cwd or default_cwd(session), "roots": granted_roots(bot_id, session),
                                   "bot_id": bot_id, "owner": owner})
        if verdict == "allow":
            return remember(done("allow", f"Auto allowed it. {why}".strip(), "reviewer"))
        return done("ask", f"Auto was not sure, so it asks. {why}".strip(), "reviewer")
    return done("ask", "This approval level asks.", "default")


def _judged_taint(facts: Optional[dict], tainted: bool, force_prompt: bool) -> bool:
    """Whether this call's turn read outside content. A caller that does not know counts as one that did."""
    facts = facts or {}
    turn = facts.get("turn")
    if turn is not None:
        return bool(tainted or getattr(turn, "tainted", True))
    return bool(tainted or force_prompt) if facts.get("taint_known") else True


def _covered(mark: dict, bot_id: str, op: Operation, facts: Optional[dict]) -> bool:
    """A handler's own check of the very tool this task was just allowed to call (core/full_autonomy.py). A check that
    found something to hold is a new question, unless the person approved this step with that very warning in front of them."""
    if mark["used"] or mark["bot_id"] != bot_id or mark["expires"] < time.time() or mark.get("task") is None \
            or mark.get("task") is not _current_task() or mark.get("tool") != op.tool:
        return False
    hold = str((facts or {}).get("hold") or "")
    if mark.get("source") == "person":
        from services.task_park import covers
        return covers({"hold": mark.get("shown")}, hold)
    return mark.get("source") == "full-autonomy" and not hold


def asks_before_sends(bot_id: Optional[str]) -> bool:
    """The person chose Ask for this bot's outside messages, so it asks at Full too. Never the starting value alone."""
    outbound = (_agent(bot_id) or {}).get("outbound") or {}
    return outbound.get("policy") != "allow" and outbound.get("always_ask") is True


# Mail that goes out later, one approval for the whole list: each message takes a unit of the day's allowance.
_LATER_MAIL = frozenset({"schedule_email", "send_email_batch"})


def _at_full(done, full_autonomy, result: Outcome, args: dict, mcp, session_id, tainted: bool, facts: dict) -> Outcome:
    """Full with the host feature full_autonomy on: a row of core/full_autonomy.py's table asks (core/permissions.py
    parks it), and everything else goes ahead."""
    op = result.op
    result.hold = str(facts.get("hold") or "")
    known = full_autonomy.Facts(
        bot_id=result.bot_id, op=op, args=args, mcp=mcp, owner=result.owner, session_id=session_id, run=result.run,
        route=result.route, tainted=tainted, hold=str(facts.get("hold") or ""), send_facts=facts.get("send_facts"),
        turn=facts.get("turn"))
    found = full_autonomy.judge(known)
    because = full_autonomy.WHY[full_autonomy.why(known)]     # in the decision history, beside what was done
    if found:
        return done("ask", found.reason, found.source)
    if (op.kind == OUTBOUND or op.tool in _LATER_MAIL) and not (mcp is None and op.tool in SELF_ONLY_TOOLS):
        outbound = (_agent(result.bot_id) or {}).get("outbound") or {}
        cap = int(outbound.get("daily_cap") or 25)
        ident = result.invocation_id or _fallback_invocation(session_id, op.tool, args)
        messages = args.get("messages") if op.tool == "send_email_batch" else None
        units = max(1, len(messages)) if isinstance(messages, list) else 1
        try:
            taken = _take_units(result.owner, result.bot_id, ident, cap, op.tool, units)
        except Exception:
            logger.exception("outbound reservation failed at Full; asking instead")
            taken = {"ok": False, "error": True}
        if not taken.get("ok"):
            row = full_autonomy.verdict("allowance", "The allowance could not be checked." if taken.get("error")
                                        else f"It is {cap} a day.")
            return done("ask", row.reason, row.source)
        return done("allow", f"Allowed at Full ({because}), within today's allowance of {cap} sends.", "full-autonomy",
                    invocation_id=ident, reservation=taken)
    return done("allow", f"Allowed at Full ({because}).", "full-autonomy")


def _take_units(owner, bot_id: str, ident: str, cap: int, tool: str, units: int) -> dict:
    """One unit for each message, all of them or none."""
    taken = bot_outbound.reserve(owner, bot_id, ident, cap, tool=tool)
    if not taken.get("ok") or taken.get("reused"):
        return taken
    held = [ident]
    for number in range(1, units):
        more = bot_outbound.reserve(owner, bot_id, f"{ident}#{number}", cap, tool=tool)
        if not more.get("ok"):
            for name in held:
                bot_outbound.finalize(owner, bot_id, name, bot_outbound.RELEASED)
            return more
        held.append(f"{ident}#{number}")
    return taken


def _current_task():
    import asyncio
    try:
        return asyncio.current_task()
    except RuntimeError:
        return None


def inner_names(tool: Optional[str], args) -> set:
    """The names a registry tool's own handler checks itself under, with the very same arguments (fourth review,
    2026-11-11): the tool itself, and for a multi-action tool its per-action name (core/google_chat_tools.py checks
    google_drive's delete as google_drive_delete)."""
    names = {tool} if tool else set()
    action = args.get("action") if isinstance(args, dict) else None
    if tool and isinstance(action, str) and action:
        names.add(f"{tool}_{action}")
    return names


def arguments_key(args) -> str:
    """The call's arguments, normalized, to tell one call from another."""
    try:
        return json.dumps(args if isinstance(args, dict) else {}, sort_keys=True, default=str)
    except (TypeError, ValueError):
        return ""


def mark_inflight(outcome: Outcome, source: Optional[str] = None, shown: str = "") -> None:
    """An outer approval of a registry call stands for the one check its own handler makes inside it:
    the same kind of action, for this bot and conversation, once, for a couple of minutes. `shown`: the warnings on
    the card when they said yes, one a line."""
    if outcome.bot_id and outcome.op is not None:
        mark = {"kind": outcome.op.kind, "tool": outcome.op.tool, "expires": time.time() + INFLIGHT_SECONDS,
                "id": outcome.invocation_id, "bot_id": outcome.bot_id, "used": False, "source": source or outcome.source,
                "task": _current_task(), "args": outcome.arguments_key, "shown": shown}
        _inflight[(outcome.bot_id, outcome.thread_id)] = mark
        _OUTER.set(mark)   # visible only in this task: the approved call's own handler


def _fallback_invocation(session_id: Optional[str], tool: str, args: dict) -> str:
    import hashlib
    blob = json.dumps([session_id, tool, args], sort_keys=True, default=str)
    return "auto-" + hashlib.sha256(blob.encode("utf-8")).hexdigest()[:24] + "-" + uuid.uuid4().hex[:6]


def live_denial(bot_id: str, session_id: Optional[str], outcome: Outcome) -> Optional[str]:
    """After a person answered Allow: is the action still permitted right now? A deleted bot, a run that
    has ended, or a read-and-draft limit all void the answer."""
    if _agent(bot_id) is None:
        return "This bot no longer exists, so the action did not run."
    team = team_of(bot_id)
    if team and team.get("paused") and (outcome.op is None or outcome.op.kind != READ):
        return "The team was paused, so the action did not run."
    run = outcome.run
    if run:
        now = run_context(bot_id)
        if now is None or now.get("run_id") != run.get("run_id"):
            return "The run ended, so the action did not run."
        if now.get("access") == "read-and-draft" and outcome.op and outcome.op.kind not in (READ, DRAFT):
            return "This routine can only read and draft."
    return None


def finish(owner: Optional[str], bot_id: str, invocation_id: Optional[str], result_text) -> None:
    """A call that took an allowance unit has finished: settle the unit from what it returned."""
    if not invocation_id:
        return
    try:
        bot_outbound.finalize(owner, bot_id, invocation_id, bot_outbound.outcome_for(result_text))
    except Exception:
        logger.exception("could not settle the outbound reservation")


# How a call was let through, when the person stands behind it: their own answer, Full, their send allowance or a rule
# they saved. Anything else (a team rule, hands-off posting) holds only while that rule still holds.
PERSON_BACKED = frozenset({"person", "full", "full-autonomy", "allowance", "saved-rule", "command-rule"})


def admission(bot_id: Optional[str], tool: str) -> Optional[str]:
    """How the registry call now running in this task was let through (its outer approval's source), or None."""
    mark = _OUTER.get()
    if not mark or mark.get("used") or mark.get("bot_id") != bot_id or mark.get("tool") != catalog.canonical(tool) \
            or mark.get("expires", 0) < time.time() or mark.get("task") is not _current_task():
        return None
    return mark.get("source")


def _spend_hold() -> Optional[str]:
    try:
        from services import bot_spend
        return bot_spend.spend_hold()
    except Exception:
        return None


_spend_alerted: set = set()


def _alert_spend_unknown(bot_id: str, text: str) -> None:
    """One Inbox note a month, from the first bot held, never one per step."""
    month = datetime.now(timezone.utc).strftime("%Y-%m")
    if month in _spend_alerted:
        return
    _spend_alerted.add(month)
    try:
        from services.agent_service import agent_service
        title = "Bot spend cap reached" if "cap is reached" in text else "Bot spend is not fully known"
        item = agent_service.add_item(bot_id, "report", title, text)
        agent_service.notify(item)
    except Exception:
        logger.exception("could not report unknown spend")


_BOT_CALL: contextvars.ContextVar = contextvars.ContextVar("bot_registry_call", default=None)


@contextmanager
def bot_call(bot_id: Optional[str]):
    """The bot whose registry call runs in this block (core/tool_registry.py), however it was let through: an outer
    approval, a saved rule, Full. still_allowed reads it (fourth review, 2026-11-11)."""
    token = _BOT_CALL.set(bot_id) if bot_id else None
    try:
        yield
    finally:
        if token is not None:
            _BOT_CALL.reset(token)


def still_allowed(kind: Optional[str] = None, bot_id: Optional[str] = None, check_exists: bool = True) -> Optional[str]:
    """Just before work an approved bot call starts after a wait (a sandbox command, a Gmail send, a Drive change): why
    it must not start now, or None. The bot must still exist and its team must not be paused (third review,
    2026-11-11). The bot is the one whose registry call is running (bot_call), else the outer approval's; outside a
    bot's call there is nothing to check."""
    mark = _OUTER.get() or {}
    bot_id = bot_id or _BOT_CALL.get() or mark.get("bot_id")
    if not bot_id:
        return None
    if check_exists and _agent(bot_id) is None:
        return "This bot no longer exists, so the action did not run."
    team = team_of(bot_id)
    if team and team.get("paused"):
        return "The team was paused, so the action did not run."
    # A send, deletion, command or unknown action also waits for spend to be known (fifth review, 2026-11-11), read
    # fresh here: the admission check's 30 second cache may be older than the wait this call just came out of.
    if kind in (OUTBOUND, DESTRUCTIVE, EXECUTE, OPAQUE):
        try:
            from services import bot_spend
            hold = bot_spend.spend_hold(fresh=True)
        except Exception:
            hold = None
        if hold:
            return hold
    return None


def clear_inflight(bot_id: str) -> None:
    for key in [k for k in _inflight if k[0] == bot_id]:
        mark = _inflight.pop(key, None)
        if mark:
            mark["used"] = True
    held = _OUTER.get()
    if held and held.get("bot_id") == bot_id:
        held["used"] = True


# -- decision history --------------------------------------------------------------------------

def _month_file(stamp: float) -> str:
    return os.path.join(decisions_dir(), datetime.fromtimestamp(stamp, timezone.utc).strftime("%Y-%m") + ".ndjson")


def record_decision(*, bot_id: str, thread_id: Optional[str], tool: str, op: Optional[Operation], mode: str,
                    outcome: str, source: str, actor: str, owner: Optional[str], unattended: bool,
                    invocation_id: Optional[str] = None, scope: Optional[str] = None,
                    target: Optional[str] = None, reason: str = "") -> None:
    """One redacted line in the decision history. Never fails the call."""
    try:
        now = time.time()
        entry = {"at": now, "bot_id": bot_id, "thread_id": thread_id, "owner": owner, "tool": redact(tool, 120),
                 "kind": op.kind if op else None, "mode": mode, "outcome": outcome, "source": source,
                 "actor": actor, "unattended": bool(unattended), "invocation_id": invocation_id,
                 "scope": scope, "target": redact(target or (op.command if op and op.command else op.path if op else "") or "", 200),
                 "reason": redact(reason, 200)}
        os.makedirs(decisions_dir(), exist_ok=True)
        with _LOCK:
            with open(_month_file(now), "a", encoding="utf-8") as handle:
                handle.write(json.dumps(entry, ensure_ascii=False) + "\n")
            _prune_decisions(now)
    except Exception:
        logger.exception("could not record a bot decision")


_last_prune = 0.0


def _prune_decisions(now: float) -> None:
    global _last_prune
    if now - _last_prune < 3600:
        return
    _last_prune = now
    cutoff = now - DECISION_RETENTION_DAYS * 86400
    folder = decisions_dir()
    for name in os.listdir(folder):
        if not name.endswith(".ndjson"):
            continue
        try:
            month = datetime.strptime(name[:-7], "%Y-%m").replace(tzinfo=timezone.utc)
        except ValueError:
            continue
        # A month file goes only when its whole month is past retention.
        end = month.replace(year=month.year + (month.month == 12), month=month.month % 12 + 1)
        if end.timestamp() < cutoff:
            try:
                os.remove(os.path.join(folder, name))
            except OSError:
                pass
        else:
            _trim_month(os.path.join(folder, name), cutoff)


def _trim_month(path: str, cutoff: float) -> None:
    try:
        with open(path, encoding="utf-8") as handle:
            lines = handle.readlines()
        kept = []
        for line in lines:
            try:
                if json.loads(line).get("at", 0) >= cutoff:
                    kept.append(line)
            except ValueError:
                continue
        if len(kept) != len(lines):
            write_text_atomic(path, "".join(kept))
    except OSError:
        pass


def decisions(owner: Optional[str], *, bot_id: Optional[str] = None, thread_id: Optional[str] = None,
              since: Optional[float] = None, limit: int = 200) -> list[dict]:
    """Newest first, bounded, for this owner only."""
    limit = max(1, min(int(limit), 1000))
    rows: list[dict] = []
    folder = decisions_dir()
    if not os.path.isdir(folder):
        return rows
    for name in sorted(os.listdir(folder), reverse=True):
        if not name.endswith(".ndjson"):
            continue
        try:
            with open(os.path.join(folder, name), encoding="utf-8") as handle:
                lines = handle.readlines()
        except OSError:
            continue
        for line in reversed(lines):
            try:
                entry = json.loads(line)
            except ValueError:
                continue
            if owner is not None and entry.get("owner") != owner:
                continue
            if bot_id and entry.get("bot_id") != bot_id:
                continue
            if thread_id and entry.get("thread_id") != thread_id:
                continue
            if since is not None and entry.get("at", 0) < since:
                continue
            rows.append(entry)
            if len(rows) >= limit:
                return rows
    return rows


CSV_FIELDS = ("at", "bot_id", "thread_id", "tool", "kind", "mode", "outcome", "source", "actor", "unattended",
              "scope", "target", "reason")


def _csv_cell(value) -> str:
    text = "" if value is None else str(value)
    return "'" + text if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


def decisions_csv(rows: list[dict]) -> str:
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(CSV_FIELDS)
    for row in rows:
        writer.writerow([_csv_cell(datetime.fromtimestamp(row["at"], timezone.utc).isoformat()
                                   if key == "at" else row.get(key)) for key in CSV_FIELDS])
    return out.getvalue()


# -- changing the level ------------------------------------------------------------------------

def _threads_of(bot_id: str) -> list[str]:
    from core import session_manager_store as sstore
    # Chats in Recently deleted too: a level reset must reach a conversation that is restored later.
    return sstore.agent_session_ids(bot_id)


def _owned_thread(bot_id: str, thread_id: str, user: Optional[str]) -> dict:
    session = _session(thread_id)
    if session is None or session.get("agent_id") != bot_id:
        raise NotFound("No such conversation for this bot.")
    owner = session.get("owner_user")
    from core.auth import SINGLE_USER, auth_manager
    if owner and user and owner != user and not auth_manager.is_admin(user):
        raise NotFound("No such conversation for this bot.")
    if owner is None and user not in (None, SINGLE_USER) and not auth_manager.is_admin(user):
        raise NotFound("No such conversation for this bot.")
    return session


def view(bot_id: str, thread_id: Optional[str] = None, user: Optional[str] = None) -> dict:
    """What the Permissions section shows: stored and effective level, inheritance, why each level is or
    is not available on this bot's AI, and the revision a change must quote."""
    agent = _agent(bot_id)
    if agent is None:
        raise NotFound("No such bot.")
    ensure_migrated()
    if thread_id:
        _owned_thread(bot_id, thread_id, user)
    session = _session(thread_id) if thread_id else None
    provider = provider_for(bot_id, session)
    policy = effective_policy(bot_id, thread_id, provider)
    levels = []
    for mode in MODES:
        ok, why = provider_support(provider, mode, bot_id)
        levels.append({"mode": mode, "label": LABELS[mode], "blurb": MODE_BLURB[mode], "available": ok,
                       "reason": why or None})
    return {**policy.public(), "levels": levels, "provider": provider, "stored_bot": agent.get("approval_mode"),
            "commands": len(list_command_rules(bot_id)), "state_corrupt": state_corrupt()}


def _set_thread_mode(thread_id: str, mode: Optional[str], include_trashed: bool = False) -> None:
    """Only a reset (all_threads) reaches a thread in Recently deleted, so a restored one keeps no override; a raise
    to a trashed thread fails (commit_elevation then revokes it)."""
    from core import session_manager_store as sstore

    def apply(doc):
        thread = dict(doc.get("thread") or {})
        thread["approval_mode"] = mode
        doc["thread"] = thread
    if sstore.update_document(thread_id, apply, include_trashed=include_trashed) is None:
        raise KeyError(f"no such session: {thread_id}")


def _set_bot_mode(bot_id: str, mode: str) -> None:
    from services.agent_service import agent_service
    agent_service.update(bot_id, approval_mode=mode, actor="user")


def enforce_downgrade(bot_id: str, thread_ids: list, reason: str = "Approval was lowered, so the action did not run.") -> dict:
    """The level went down: stop affected turns, close execution cards and pending requests, drop
    in-flight approvals. Persisted first by the caller."""
    from core import permissions
    stopped = []
    cleared = 0
    clear_inflight(bot_id)
    surfaces = {f"chat:{t}" for t in thread_ids} | {f"agent:{bot_id}"}
    cleared += permissions.cancel_pending(lambda meta: meta.get("surface") in surfaces, reason)
    store = cards()
    for thread_id in thread_ids:
        _bump_generation(thread_id)
        if store is not None:
            try:
                store.set_generation(thread_id, _generation[thread_id])
                store.close_thread(thread_id, reason=reason)
            except Exception:
                logger.exception("could not close cards for %s", thread_id)
        try:
            from services import chat_live
            if chat_live.stop(thread_id, reason="person"):
                stopped.append(thread_id)
        except Exception:
            logger.exception("could not stop the turn for %s", thread_id)
    try:
        with _mutate() as data:
            for rid in [k for k, v in data["elevations"].items() if v.get("bot_id") == bot_id and v.get("phase") != "committed"]:
                data["elevations"].pop(rid, None)
    except StateCorrupt:
        pass
    return {"stopped": stopped, "cancelled_requests": cleared}


_generation: dict = {}


def _bump_generation(thread_id: str) -> int:
    _generation[thread_id] = _generation.get(thread_id, 0) + 1
    return _generation[thread_id]


def generation(thread_id: Optional[str]) -> int:
    return _generation.get(thread_id or "", 0)


def change_mode(bot_id: str, mode: Optional[str], *, scope: str = "bot", thread_id: Optional[str] = None,
                expected_revision: Optional[int] = None, user: Optional[str] = None) -> dict:
    """An ordinary change: lowering the level, or setting one that is not higher than today's. Raising
    it goes through the desktop handshake instead (prepare_elevation). Persists first, then enforces."""
    if scope not in SCOPES:
        raise PolicyError("scope is bot, thread or all_threads")
    if mode is not None and mode not in MODES:
        raise PolicyError(f"mode must be one of: {', '.join(MODES)}")
    if mode is None and scope != "thread":
        raise PolicyError("Only a conversation can follow its bot.")
    check_machine_cap(mode)
    if _agent(bot_id) is None:
        raise NotFound("No such bot.")
    if scope == "thread":
        if not thread_id:
            raise PolicyError("Choose the conversation.")
        _owned_thread(bot_id, thread_id, user)
    if expected_revision is not None and expected_revision != revision(bot_id):
        raise StaleRevision("Approval changed somewhere else. Reload and try again.")
    before = effective_policy(bot_id, thread_id if scope == "thread" else None)
    threads = _threads_of(bot_id)
    affected = [thread_id] if scope == "thread" else threads
    levels_before = {t: effective_policy(bot_id, t).mode for t in affected}
    current = before.mode if scope == "thread" else before.bot_mode
    if mode is not None and is_elevation(current, mode):
        raise ElevationNeeded(f"Raising approval to {LABELS[mode]} needs your confirmation in the desktop app.")
    if scope == "thread":
        _set_thread_mode(thread_id, mode)
    else:
        _set_bot_mode(bot_id, mode)
        if scope == "all_threads":
            for each in threads:
                _set_thread_mode(each, None, include_trashed=True)
    with _mutate() as data:
        data["revisions"][bot_id] = int(data["revisions"].get(bot_id, 0)) + 1
        if scope == "thread":
            if mode is None:
                data["committed"].pop(_key(bot_id, thread_id), None)
            else:
                data["committed"][_key(bot_id, thread_id)] = mode
        else:
            data["committed"][bot_id] = mode
            if scope == "all_threads":
                for key in [k for k in data["committed"] if k.startswith(bot_id + ":")]:
                    data["committed"].pop(key, None)
    narrowed = [t for t in affected if rank(effective_policy(bot_id, t).mode) < rank(levels_before[t])]
    enforcement = enforce_downgrade(bot_id, narrowed) if narrowed else {"stopped": [], "cancelled_requests": 0}
    after = effective_policy(bot_id, thread_id if scope == "thread" else None)
    record_decision(bot_id=bot_id, thread_id=thread_id if scope == "thread" else None, tool="approval_level", op=None,
                    mode=after.mode, outcome="changed", source=scope, actor=user or "owner", owner=user,
                    unattended=False, reason=f"{before.mode} to {after.mode}")
    return {**view(bot_id, thread_id if scope == "thread" else None, user), "enforcement": enforcement}


# -- the desktop elevation handshake -----------------------------------------------------------

PHASES = ("prepared", "confirmed", "activated", "committed")


def prepare_elevation(bot_id: str, mode: str, *, scope: str = "bot", thread_id: Optional[str] = None,
                      expected_revision: Optional[int] = None, user: Optional[str] = None) -> dict:
    """Step one, from the page: record that this person asked to raise this bot or conversation to this
    level. Nothing changes yet; only the desktop shell can take the next steps."""
    if mode not in ("edits", "auto", "full", "custom"):
        raise PolicyError("Only a higher level needs confirming.")
    check_machine_cap(mode)
    if scope not in ("bot", "thread"):
        raise PolicyError("Raise the bot or one conversation.")
    agent = _agent(bot_id)
    if agent is None:
        raise NotFound("No such bot.")
    if scope == "thread":
        if not thread_id:
            raise PolicyError("Choose the conversation.")
        _owned_thread(bot_id, thread_id, user)
    else:
        thread_id = None
    if expected_revision is not None and expected_revision != revision(bot_id):
        raise StaleRevision("Approval changed somewhere else. Reload and try again.")
    before = effective_policy(bot_id, thread_id)
    if not is_elevation(before.mode if scope == "thread" else before.bot_mode, mode):
        raise PolicyError(f"This is not higher than {LABELS[before.mode]}. Use the ordinary change.")
    provider = provider_for(bot_id, _session(thread_id) if thread_id else None)
    ok, why = provider_support(provider, mode, bot_id)
    if not ok:
        raise PolicyError(why)
    request_id = uuid.uuid4().hex
    with _mutate() as data:
        for rid in [k for k, v in data["elevations"].items()
                    if v.get("bot_id") == bot_id and v.get("phase") != "committed"]:
            data["elevations"].pop(rid, None)
        now = time.time()
        data["elevations"][request_id] = {"bot_id": bot_id, "thread_id": thread_id, "mode": mode, "scope": scope,
                                          "revision": revision(bot_id), "phase": "prepared", "user": user,
                                          "created_at": now, "expires_at": now + ELEVATION_SECONDS}
    return {"request_id": request_id, "bot_id": bot_id, "thread_id": thread_id, "mode": mode, "scope": scope,
            "revision": revision(bot_id), "expires_in": ELEVATION_SECONDS, "bot_name": agent.get("name")}


def _advance(data: dict, request_id: str, source: str, target: str, bot_id, thread_id, mode, rev) -> dict:
    item = data["elevations"].get(request_id)
    if item is None:
        raise PolicyError("That request is not waiting for confirmation.")
    if item.get("expires_at", 0) < time.time():
        data["elevations"].pop(request_id, None)
        raise PolicyError("That request expired. Start again.")
    if (item["bot_id"], item.get("thread_id"), item["mode"], item["revision"]) != (bot_id, thread_id, mode, rev):
        raise PolicyError("That confirmation does not match the request.")
    if item["phase"] != source:
        raise PolicyError(f"That step is out of order: the request is {item['phase']}.")
    item["phase"] = target
    return item


def confirm_elevation(request_id: str, bot_id: str, thread_id: Optional[str], mode: str, rev: int) -> dict:
    with _mutate() as data:
        _advance(data, request_id, "prepared", "confirmed", bot_id, thread_id, mode, rev)
    return {"request_id": request_id, "phase": "confirmed"}


def activate_elevation(request_id: str, bot_id: str, thread_id: Optional[str], mode: str, rev: int) -> dict:
    if _agent(bot_id) is None:
        raise NotFound("No such bot.")
    if revision(bot_id) != rev:
        revoke_elevation(request_id)
        raise StaleRevision("Approval changed somewhere else, so the confirmation was dropped.")
    with _mutate() as data:
        _advance(data, request_id, "confirmed", "activated", bot_id, thread_id, mode, rev)
    return {"request_id": request_id, "phase": "activated"}


def commit_elevation(request_id: str, bot_id: str, thread_id: Optional[str], mode: str, rev: int) -> dict:
    """The last step: write the higher level, record the grant and verify it. A failed write leaves the
    request revoked, never half applied."""
    with _mutate() as data:
        item = _advance(data, request_id, "activated", "committed", bot_id, thread_id, mode, rev)
        item["committed_at"] = time.time()
    try:
        with elevating(bot_id, thread_id, mode):
            if thread_id:
                _set_thread_mode(thread_id, mode)
            else:
                _set_bot_mode(bot_id, mode)
        with _mutate() as data:
            data["revisions"][bot_id] = int(data["revisions"].get(bot_id, 0)) + 1
            data["committed"][_key(bot_id, thread_id)] = mode
            data["grants"].append({"id": request_id, "bot_id": bot_id, "thread_id": thread_id, "mode": mode,
                                   "at": time.time(), "source": "desktop"})
            data["grants"] = data["grants"][-500:]
    except Exception:
        revoke_elevation(request_id)
        raise
    record_decision(bot_id=bot_id, thread_id=thread_id, tool="approval_level", op=None, mode=mode,
                    outcome="raised", source="desktop", actor="owner", owner=(item.get("user")), unattended=False,
                    reason=f"raised to {mode}")
    return {**view(bot_id, thread_id), "request_id": request_id, "phase": "committed"}


def revoke_elevation(request_id: str) -> bool:
    try:
        with _mutate() as data:
            return data["elevations"].pop(request_id, None) is not None
    except StateCorrupt:
        return False


def elevation_phase(request_id: str) -> Optional[str]:
    return (_read_state()[0]["elevations"].get(request_id) or {}).get("phase")


_migrated_for: set = set()


def ensure_migrated() -> None:
    """Run the one-time migration the first time a policy is read in this process."""
    path = state_file()
    if path in _migrated_for:
        return
    _migrated_for.add(path)
    try:
        stamp_migration_grants()
    except Exception:
        logger.exception("approval migration failed")


def stamp_migration_grants() -> int:
    """One time: every bot that is at Full (stored or by default) gets a migration grant, so nothing
    reads as an unconfirmed elevation. Idempotent."""
    try:
        from services.agent_service import agent_service
        bots = agent_service.list_agents()
    except Exception:
        return 0
    added = 0
    try:
        with _mutate() as data:
            for bot in bots:
                bot_id = bot.get("id")
                if not bot_id or bot_id in data["migrated"]:
                    continue
                data["migrated"].append(bot_id)
                mode = bot.get("approval_mode")
                if mode in (None, "full"):
                    data["committed"].setdefault(bot_id, "full")
                    data["grants"].append({"id": uuid.uuid4().hex, "bot_id": bot_id, "thread_id": None,
                                           "mode": "full", "at": time.time(), "source": "migration"})
                    added += 1
    except StateCorrupt:
        return 0
    return added
