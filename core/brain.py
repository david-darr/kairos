"""Channel-agnostic turn handler shared by every surface (chat UI, Discord, Telegram, etc).

Wraps the Claude Agent SDK so a caller only ever calls connect() / run_turn() /
run_turn_stream() / disconnect() and never touches the SDK directly. Ported
from jarvis-starter-kit's core/brain.py (v1) as the starting point for JARVIS
proper (v2) — extend here, not there; the starter kit stays a separate,
working v1 reference.

The agent's cwd is pointed at the vault directory (core/vault.py resolves and
seeds it) rather than a generic project dir — "memory lives in an Obsidian
vault, not in the model or in chat history" is the core reusable idea carried
over from v1, so the connected session's own file read/write tools operate on
vault notes by default. No separate memory-store API needed for the core
mechanism, same as how the real JARVIS (voice-line/brain.py) works today.
"""
import asyncio
import functools
import hashlib
import json
import logging
import os
import re
import sys
import time
from typing import Optional

from claude_agent_sdk import (
    AssistantMessage,
    ClaudeAgentOptions,
    ClaudeSDKClient,
    HookMatcher,
    PermissionResultAllow,
    PermissionResultDeny,
    ResultMessage,
    TextBlock,
)
from claude_agent_sdk.types import StreamEvent, UserMessage

from core import accounts, chat_tasks, claude_cli, cli_env, custom_tabs, hive_mind_server, image_gen, integrations, mcp_oauth, permissions, projects, runs, settings as settings_store, system_prompt, tool_registry
from core.constants import DATA_DIR, REPO_CODE_DIRS, repo_code_grants
from core.middleware import local_api_base
from core.vault import resolve_vault_dir
from core.turn_taint import OWN_WORDS_TOOLS, TurnTaint
from core import app_spend, app_views, bot_tool_catalog, claude_app_results, connector_accounts, connector_modes, full_autonomy, make_drafts, own_files, tool_access

# David's ask 2026-09-03: run_turn_stream() used to await the Claude Code CLI
# subprocess with no timeout at all, so a hung/crashed subprocess (or a
# reconnect that never fully completes) left the chat UI spinning forever
# with no error. This caps the wait per received message, not per whole
# turn, so a legitimately long tool-call chain that's still making progress
# isn't cut off — only real silence trips it.
logger = logging.getLogger(__name__)
BOT_PROXY_PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "mcp_servers", "bot_mcp_proxy.py")

TURN_MESSAGE_TIMEOUT_SECONDS = 180
# Claude Code sends nothing while a shell command runs, so a command that declares its own time limit
# (Bash/PowerShell `timeout`, in ms) gets that limit plus a margin before the silence counts as a stall,
# up to this ceiling. The limit is the command's own window, counted from when it was called: once that has
# passed the call no longer holds the turn open, whether or not its result ever arrived. Time spent waiting
# for the person's approval is not counted (the wait is checked this often). Stop still ends the turn at any moment.
TOOL_WAIT_MARGIN_SECONDS = 60
TOOL_WAIT_CEILING_SECONDS = 30 * 60
APPROVAL_POLL_SECONDS = 5
_TIMED_TOOLS = ("Bash", "PowerShell")


def _declared_tool_seconds(name, tool_input):
    """The time limit a shell tool call declares for itself, in seconds, or None."""
    if name not in _TIMED_TOOLS or not isinstance(tool_input, dict):
        return None
    if tool_input.get("run_in_background"):
        return None
    value = tool_input.get("timeout")
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value <= 0:
        return None
    return value / 1000


_AT_LIMIT = re.compile(r"\byou[\u2019']ve (?:hit|reached) your\b[^\n]*?\blimit\b|usage limit reached|\bout of (?:extra )?usage\b", re.I)


def _limit_words(why: str, status, rejected: bool) -> str:
    """Our own words for a turn Claude Code ended at a limit, "" for any other end (AR66). They are what a retry after the reset
    goes by (services/task_recovery.py, core/bot_routine_runner.py, services/agent_handoff.py); the provider's text stays out.
    A 429 alone may be over in a minute, so it is the account's limit only when Claude Code also said the account was refused."""
    if _AT_LIMIT.search(why) or (status == 429 and rejected):
        return "usage limit reached"
    return "too many requests" if status == 429 or runs.error_class(why) == "rate_limit" else ""


def _tool_window(declared):
    """How long an open shell call may keep the turn quiet: its declared limit plus the margin, capped."""
    return min(declared + TOOL_WAIT_MARGIN_SECONDS, TOOL_WAIT_CEILING_SECONDS)


def _silence_left(tool_limits, now, quiet_since):
    """Seconds left before the silence counts as a stall.

    `tool_limits`: open shell call -> [window, deadline]. The base limit runs from the last message
    (`quiet_since`); each call adds its own deadline. A call whose deadline has passed is dropped here.
    """
    for call in [call for call, (_, deadline) in tool_limits.items() if deadline <= now]:
        del tool_limits[call]
    return max([quiet_since + TURN_MESSAGE_TIMEOUT_SECONDS, *(deadline for _, deadline in tool_limits.values())]) - now


def _restart_tool_clocks(tool_limits, now):
    for entry in tool_limits.values():
        entry[1] = now + entry[0]


FOLLOWUP_GRACE_SECONDS = 15
# Claude Code's own timers live in its process and end with it: the tool that sets one, and how long one can last
# (a repeating job ends by itself after a week, a wake-up comes within the hour).
OWN_TIMERS = {"CronCreate": 8 * 86400, "ScheduleWakeup": 2 * 3600}
# A connector tool a run nobody watches may call without asking: one whose name says it only reads (review M2,
# 2026-12-02). Everything else a named connector offers (send, reply, share, invite, post, create an event, an unknown
# verb) waits for the owner's OK in the Inbox, after the blocked-recipient check.
# One rule with the Connectors page's default tool modes (core/connector_modes.plain_read): a looking verb, and not
# query, fetch or download (review S2), so a named connector's database query or fetch of any address waits too.


def connector_key(name: str) -> str:
    """One spelling for a connector, as an owner writes it ("Gmail", "claude.ai Gmail") or as Claude Code names its
    server ("claude_ai_Gmail")."""
    key = "".join(ch if ch.isalnum() else "_" for ch in str(name or "").strip().lower())
    for prefix in ("claude_ai_", "claudeai_"):
        key = key.removeprefix(prefix)
    return key.strip("_")


def connector_named(server: str, allowed) -> bool:
    return bool(server) and connector_key(server) in {connector_key(a) for a in (allowed or []) if connector_key(a)}


async def _as_written(text: str):
    """A turn that holds other people's words or this chat's earlier messages, for Claude Code to read as they are: it opens
    no file named in them and runs no command. What the person types alone keeps both."""
    yield {"type": "user", "message": {"role": "user", "content": text}, "parent_tool_use_id": None, "client_composed": True}


def mcp_server(tool_name: str, known=()) -> str:
    """The server part of an MCP tool name ("mcp__<server>__<tool>"). A server's own name may hold "__" (a connector
    called "Some  Connector" becomes "Some__Connector"), so splitting at the first "__" cut it wrongly. A server Kairos
    handed the turn (`known`) matches on its full "mcp__<server>__" prefix, longest first, since its tools may hold
    "__" (the bot proxy's do). Any other server is everything up to the last "__": a connector tool whose own name
    held "__" then reads as an unnamed server and is refused, never taken for a named one."""
    name = str(tool_name or "")
    if not name.startswith("mcp__"):
        return ""
    # A connector added in Kairos keeps its own name ("My Server") as its server key, while Claude Code names its tools
    # with anything outside letters, digits, _ and - made "_" (integrations.claude_tool_name): "mcp__My_Server__x".
    # With connector_space_names on, a known server matches on that spelling too (2.4.0, a user's field report).
    from core import host_features
    spaced = host_features.enabled("connector_space_names")
    for server in sorted((k for k in known if k), key=len, reverse=True):
        if name.startswith(f"mcp__{server}__"):
            return server
        if spaced and name.startswith(f"mcp__{re.sub(r'[^a-zA-Z0-9_-]', '_', server)}__"):
            return server
    rest = name[len("mcp__"):]
    cut = rest.rfind("__")
    return rest[:cut] if cut > 0 else ""


def mcp_tool(tool_name: str, server: str) -> str:
    """The tool part after "mcp__<server>__"."""
    return str(tool_name or "").removeprefix(f"mcp__{server}__") if server else ""


# The SDK transport's per-JSON-line cap, read by services/chat_service.py as
# well so the failure message can tell a user which attachment was over it.
MAX_CLI_LINE_BYTES = 32 * 1024 * 1024
# How long a turn waits for Claude Code's context breakdown before going without it.
CONTEXT_REPORT_SECONDS = 5


# Claude Code's file tools and where each names its path.
# Claude Code's built-in tools that touch this computer's disk or shell. Without the machine-access grant
# (core/accounts.py) every one is disabled, whichever the chat's settings say.
MACHINE_TOOLS = ("Read", "Glob", "Grep", "LS", "NotebookRead", "Write", "Edit", "MultiEdit", "NotebookEdit",
                 "Bash", "PowerShell", "BashOutput", "KillShell", "Monitor")

_FILE_TOOLS = {"Read": "file_path", "Write": "file_path", "Edit": "file_path", "MultiEdit": "file_path",
               "NotebookEdit": "notebook_path", "Glob": "path", "Grep": "path", "LS": "path"}


def _inside(path: str, roots: list[str]) -> bool:
    absolute = os.path.normcase(os.path.realpath(path))
    for root in roots:
        root = os.path.normcase(os.path.realpath(root))
        try:
            if os.path.commonpath([absolute, root]) == root:
                return True
        except ValueError:  # different drives on Windows
            continue
    return False


def _untrusted_claude_read_path(path: str, cwd: str) -> bool:
    absolute = os.path.normcase(os.path.abspath(os.path.join(cwd, path)))
    roots = [os.path.normcase(os.path.abspath(root)) for root in
             (custom_tabs.USER_TABS_DIR, DATA_DIR)]
    for root in roots:
        try:
            if os.path.commonpath([absolute, root]) == root:
                return True
        except ValueError:
            continue
    for source_root in REPO_CODE_DIRS:
        root = os.path.normcase(os.path.abspath(source_root))
        try:
            if os.path.commonpath([absolute, root]) == root:
                return False  # JARVIS source is the trusted development surface.
        except ValueError:
            continue
    return True


def _agent_addendum(agent_prompt: str) -> str:
    """A chat with one of the person's agents (services/agent_service.py)."""
    return f"\n\n{agent_prompt}" if agent_prompt else ""



def _standing_rules(session_id) -> str:
    """The chat owner's standing rules and corrections (services/standing_rules.py, host feature standing_rules)."""
    from services import standing_rules
    return standing_rules.for_session(session_id) if session_id else ""

def _keeps_refusals(check):
    """A call Kairos refuses never ran. Its id is kept: the refusal comes back in the stream as an error, as a server's
    own words do, and only those mark the turn. The text cannot tell them apart, since a server can write anything."""
    @functools.wraps(check)
    async def checked(self, what, given, context):      # (name, arguments, context) or, for the hook, (input, call id, context)
        if not isinstance(given, str) and getattr(self, "_app_results", None) is not None:
            self._app_results.asking(getattr(context, "tool_use_id", None))
        answer = await check(self, what, given, context)
        behavior = (answer.get("hookSpecificOutput") or {}).get("permissionDecision") if isinstance(answer, dict) else answer.behavior
        call = given if isinstance(given, str) else getattr(context, "tool_use_id", None)
        if behavior == "deny" and call:
            self._refused_calls.add(call)
        apps = getattr(self, "_app_results", None)
        if apps is not None and call and (behavior == "deny" or not isinstance(given, str)):
            apps.answered(call, behavior != "deny")
        return answer
    return checked


class Brain:
    """One Brain per conversation session. Create one, call connect() once, then
    run_turn(text)/run_turn_stream(text) per incoming message, and disconnect()
    on shutdown."""

    # The account whose Claude sign-in this brain's turns use; None is the current account. The chat builder
    # sets the OWNER's account on a shared connection (core/cli_env.py).
    cli_account: str | None = None
    # The claude.ai connectors (or other Claude Code MCP servers) the owner named for this unattended task. A run
    # nobody watches loads none unless named here (field report item 41); task_scheduler sets it from the task record.
    allowed_connectors: list[str] | None = None
    # The MCP servers Kairos itself handed this connection (_options), which a fenced run may always use.
    _explicit_servers: frozenset = frozenset()
    # Built for a chat turn nobody started by hand (a nested chat's, services/chat_family.py): fenced like a task.
    unattended_turn: bool = False

    def __init__(self, vault_dir: str | None = None, cwd_override: str | None = None,
                 integration_ids: list[str] | None = None, session_id: str | None = None,
                 model: str | None = None, is_admin: bool = False, project_id: str | None = None,
                 effort: str | None = None, resume_session_id: str | None = None,
                 agent_id: str | None = None, agent_prompt: str = "", read_only: bool = False,
                 reply_style: bool | None = None):
        self.vault_dir = vault_dir or resolve_vault_dir()
        # A chat with an agent: its frozen identity and notes, appended to the
        # system prompt (core/session_manager.py set_agent).
        self.agent_prompt = agent_prompt
        self.read_only = read_only
        # Whether this connection was told to write replies directly (system_prompt.REPLY_STYLE); fixed for its life.
        self.reply_style = reply_style
        # The agent this brain works for (services/agent_service.py), if any:
        # agent-only tools, and permission requests to that agent's inbox.
        self.agent_id = agent_id
        # Optional model override for a "Claude Code CLI" endpoint added in
        # Settings > Add Models (David's ask 2026-08-31 — Claude is no
        # longer a free default, it's a real addable connection with its
        # own optional model field). None keeps the `claude` CLI's own
        # default model, same as every session before this option existed.
        self.model = model
        # Reasoning effort for this session (David's ask 2026-09-15) — a
        # native field on ClaudeAgentOptions in the installed SDK, not a
        # wrapper of our own, so it's passed straight through below. None
        # means the field is never set at all, which is byte-for-byte the
        # behaviour every session had before this option existed; the
        # caller (routes/session_routes.py) validates the value against
        # core/model_catalog.py before it ever reaches here.
        self.effort = effort
        # Last request and whole reply are separate measurements.
        # (David's ask 2026-09-01: per-model token usage on Home) — read by
        # services/chat_service.py right after run_turn()/run_turn_stream()
        # finishes, since Brain itself doesn't know which model_endpoint_id
        # it's associated with.
        self.last_usage: dict | None = None
        self.last_turn_usage: runs.Usage | None = None
        self.context_model: str | None = None
        # Claude Code's own context breakdown for the turn just finished (core/context_report.py), None when it
        # could not be read.
        self.context_report: dict | None = None
        self.compact_handler = None
        self.pending_compaction = None
        # Claude Code compacts its own context, inside a turn, when it decides
        # to. Kairos shows nothing for it; it only notes each one here
        # (trigger, tokens before) so chat_service can record it for Chat
        # details, then clears the list.
        self.cli_compactions: list[dict] = []
        self._model_usage_snapshot = None if resume_session_id else {}
        self._model_usage_session = resume_session_id
        # Only used to exclude this session's own history from cross-session
        # search results (David's ask 2026-08-31, shared memory + cross-
        # session awareness — see core/hive_mind_server.py) — a session
        # finding itself isn't "cross-session" anything.
        self.session_id = session_id
        # Workspace confinement (David's ask 2026-08-31, see core/workspace.py):
        # when a session is pinned to a folder, the agent's file/shell tools
        # should operate there instead of the vault. The Claude Agent SDK
        # scopes its own file/bash tools to `cwd`, so pointing cwd at the
        # workspace is the confinement mechanism itself — same mechanism the
        # vault-scoping already relies on, just a different target directory.
        self.cwd_override = cwd_override
        # Per-session integration/connector scoping (David's ask 2026-08-31,
        # matching Claude's own per-conversation connector toggle) — None
        # (the default) keeps ordinary MCP servers available; REA is opt-in.
        self.integration_ids = integration_ids
        # Shell execution (David's ask 2026-09-02, modeled on Odysseus's own
        # agent-tool gating — src/tool_security.py's owner_is_admin_or_
        # single_user()): the ONLY gate, no command blocklist, matching
        # their actual safety model. See _options() below.
        self.is_admin = is_admin
        # Projects (David's ask 2026-09-12) — appended to the landing-zone
        # system prompt below, same mechanism regardless of which model a
        # given chat in the project is actually pinned to (see
        # core/projects.py's project_addendum()).
        self.project_id = project_id
        # Which surface a permission request should appear on. A session id is
        # the natural handle: the chat that asked is the chat that answers. A
        # turn with no session (a scheduled task, say) has no one watching, so
        # the broker denies rather than hanging - see core/permissions.py.
        # A plain scheduled task asks as itself ("task:<id>"), in its owner's Inbox (field report item 41, 2026-12-02).
        self.surface = (f"chat:{session_id}" if session_id
                        else f"agent:{agent_id}" if agent_id else permissions.resolve_surface("none"))
        # The Claude Code CLI session to reopen on connect, when this chat has
        # one (services/chat_service.py reads it from the session record).
        # Resuming keeps the real conversation - its turns, tool results and
        # attachment notes - and a prompt prefix the cache can reuse, where
        # a fresh connection would need the transcript replayed as one
        # message. Checked against the installed SDK (0.2.148+): `resume` is
        # a native ClaudeAgentOptions field, passed as --resume=<id>.
        self.resume_session_id = resume_session_id
        # The CLI session id this brain's turns ran in, from each
        # ResultMessage; chat_service persists it after a successful turn.
        self.cli_session_id: str | None = None
        # Digest of the settings-derived tools this connection was built with;
        # see tool_config_changed().
        self.tool_fingerprint: str | None = None
        # A bot's third-party apps reach Claude only through a bot-scoped stdio proxy holding this
        # short-lived loopback capability, never upstream credentials (mcp_servers/bot_mcp_proxy.py).
        self._proxy_token: str | None = None
        # tool_use_id -> (owner, invocation id) for calls that took a unit of the bot's send allowance.
        self._allowances: dict = {}
        # tool_use_ids of connector calls the owner allowed from the Inbox in the tool hook (one card per call).
        self._connector_approved: set = set()
        self._refused_calls: set = set()   # _keeps_refusals
        self._app_results = claude_app_results.Watcher(self)   # what Claude Code's own connector calls returned
        self._client: ClaudeSDKClient | None = None
        self.turn_taint = TurnTaint(session_id=session_id)
        self.pending_reference_taint = False
        self.replays_history = False   # the next turn carries earlier messages of the chat (chat_service._prime_with_history)
        self._background = set()
        self._known_background = set()
        self._pending_followups = {}
        self._pending_notifications = set()
        # What came from outside, over all of the connection's messages (_outside_reads): a background helper reads between
        # turns and across them, and its report is read later than what it read.
        self._outside_calls: dict[str, str] = {}      # open call of an outside reader -> what it reads
        self._kairos_calls: set[str] = set()          # which of them are Kairos's own tools
        self._settings_reads: set[str] = set()        # which of those are the two settings tools (core/turn_taint.py OwnText)
        self._helper_parents: dict[str, str] = {}     # a helper's own helper -> the helper that started it
        self._helper_reads: dict[str, str] = {}       # helper (its Agent call) -> what it read from outside
        self._helper_tasks: dict[str, str] = {}       # background task -> its Agent call
        self._outside_reports: list[str] = []         # reports waiting to be read whose helper read outside content
        self._reports_in_turn: list[str] = []         # the same, come in during a turn: read there, or in a turn of its own
        self._turn_over = 0.0                         # monotonic; when the last turn ended
        self._idle = None
        self._self_turn = False
        self.last_used: float | None = None     # monotonic; services/chat_idle_close.py
        self.timer_until = 0.0      # until when a timer Claude Code set for itself (OWN_TIMERS) may still go off
        self._self_turn_done = asyncio.Event()
        self._self_turn_done.set()
        self._followup_changed = asyncio.Event()
        self.followup_handler = None

    def _tool_config(self) -> tuple[list[str], list[str], dict]:
        """The parts of a connection that come from global settings rather
        than from this chat: (disallowed tools, pre-approved tools, registered
        MCP servers). Read fresh each time, so tool_config_changed() can tell
        whether an open chat is running on settings that have since changed."""
        # Settings > Admin > Agent Tools (David's ask 2026-08-31, matching
        # Odysseus's builtin-tool-toggle panel) — globally disabled tool
        # names.
        disabled = settings_store.get_setting("disabled_tools") or []
        # Settings > Integrations > MCP Tool Server (David's ask 2026-08-31,
        # matching Odysseus's Integrations panel) — registered MCP servers
        # widen the agent's real tool access, filtered to this session's
        # chosen subset.
        mcp_servers = integrations.list_mcp_servers_runtime(self.integration_ids)
        if self.agent_id:
            # The bot's apps come through the proxy, so the grants judge them; no direct servers.
            mcp_servers = self._bot_proxy_servers(mcp_servers)
            disabled = [*disabled, *self._bot_disallowed()]
        # An MCP tool that is new or changed since it was pinned waits for a
        # person's OK (core/integrations.py, roadmap phase 6). Claude Code
        # lists the server's tools itself, so the held ones are refused here
        # by name; this list feeds the fingerprint, so an open chat picks up
        # a hold or an acceptance on its next message.
        # A tool turned Off on the Connectors page (core/connector_modes.py) is refused the same way.
        disabled = [*disabled, *sorted(integrations.claude_tool_name(server, tool)
                                       for server, tools in integrations.hidden_tools(self.integration_ids).items()
                                       for tool in tools)]
        # Real gap found live: acceptEdits only auto-approves file-edit-type
        # prompts — a custom in-process MCP tool like search_sessions still
        # hit a permission prompt Claude has no way to answer headlessly, so
        # the tool silently never ran. Explicitly pre-approving it (not a
        # blanket bypassPermissions switch, which would also silently
        # auto-approve shell/bash) is the narrow fix. Every new hive_mind
        # tool needs the same pre-approval, same reason — checked the SDK's
        # own allowed_tools matcher (_whole_tool_allowed) directly: there's
        # no wildcard/prefix form that auto-approves a whole MCP server, so
        # each tool genuinely has to be listed by its exact full name here,
        # not a shortcut worth looking for again.
        # Shell execution is admin-only. David restored the original automatic
        # admin shell behavior after command-by-command prompts became noisy;
        # its built-in grants remain visible and revocable in Permissions.
        # Every JARVIS tool on Claude's surface, from core/tool_registry.py
        # (roadmap phase 2, 2026-10-05: this was a hand-kept list of names, so
        # a new read tool silently prompted until someone added it here). Each
        # asks the person itself where it needs to.
        allowed_tools = tool_registry.claude_preapproved(agent=bool(self.agent_id), session_id=self.session_id or '',
                                                         bot_id=self.agent_id) + ([] if self.agent_id else [
            # Canva image/design generation (David's ask 2026-09-10, "have
            # their claude code use Canva"). Pre-approves only the
            # generate-and-export surface actually needed for "create an
            # image" - not Canva's full tool set (nothing that edits/deletes
            # existing designs, comments, brand templates, etc.). This is
            # the account's own Canva connector, entirely outside jarvis-app's
            # control - if it isn't connected, these calls fail naturally and
            # Claude reports that; nothing here can detect or force it.
            # Both the current live tool (generate-design, deprecated but
            # still what this account's connector actually serves) and its
            # documented replacement (create-design) are pre-approved so
            # this doesn't silently break whenever Canva finishes that
            # rollout.
            "mcp__claude_ai_Canva__generate-design",
            "mcp__claude_ai_Canva__create-design",
            "mcp__claude_ai_Canva__get-design-candidates",
            "mcp__claude_ai_Canva__create-design-from-candidate",
            "mcp__claude_ai_Canva__get-export-formats",
            "mcp__claude_ai_Canva__export-design",
            "mcp__claude_ai_Canva__list-brand-kits",
            "mcp__claude_ai_Canva__get-assets",
        ])
        # Escape hatch for whatever this hardcoded baseline doesn't cover —
        # see core/settings.py's extra_allowed_tools for why this exists.
        allowed_tools.extend(settings_store.get_setting("extra_allowed_tools") or [])
        allowed_tools = [tool for tool in allowed_tools if tool != "AskUserQuestion"]
        if self.is_admin:
            allowed_tools.extend(("Bash", "PowerShell"))
        else:
            disabled = [*disabled, "Bash", "PowerShell"]
        # App-wide approval (David's ask 2026-09-18). The pre-approved list
        # above is written into the permission store as visible, revocable
        # rules. Anything outside it used to hang on a prompt nothing could
        # answer; it now reaches the person instead. Admin shell grants are
        # seeded here too, so Settings can show and revoke the auto behavior.
        permissions.retire_builtin_grants({f"mcp__hive_mind__{name}" for name in tool_registry.CLAUDE_REVIEW_TOOLS})
        permissions.ensure_seeded([*allowed_tools, "Write", "Edit"])
        # Only what still has a standing grant is pre-approved. Revoking a
        # built-in in Settings > Permissions used to change nothing: this list
        # was passed whole, and the SDK never consults can_use_tool for a tool
        # on it (found 2026-09-22). A revoked tool is now asked about, and
        # because this list feeds the fingerprint, an open chat picks the
        # revocation up on its next message.
        grants = permissions.standing_grants()
        # Route shell and file edits through can_use_tool so the current turn's
        # taint can override a standing allow. If these remain in allowed_tools
        # (or acceptEdits mode), Claude skips the callback entirely.
        allowed_tools = [tool for tool in allowed_tools
                         if tool in grants and tool not in disabled and tool not in ("Bash", "PowerShell")]
        if self.agent_id:
            # A bot's tools that change something are never pre-approved: the SDK skips can_use_tool for
            # a pre-approved tool, and the approval level (core/bot_policy.py) must see every such call.
            allowed_tools = [tool for tool in allowed_tools if tool_registry.read_tool(tool)]
        if not accounts.has_machine_access():
            # An account without the admin's machine-access grant gets no way onto this computer's disk or
            # shell: Kairos's own tools (account-scoped) stay, Claude's built-in ones go.
            disabled = [*disabled, *MACHINE_TOOLS]
            allowed_tools = [t for t in allowed_tools if t not in MACHINE_TOOLS]
        if app_spend.enabled():     # what may be paid for is asked each time: a pre-approved tool never reaches _permission
            records = integrations._load()      # once for all of them: this runs before every message
            allowed_tools = [t for t in allowed_tools if not self._app_spends(t, records)]
        if self.read_only:
            disabled = [*disabled, 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell']
            allowed_tools = [t for t in allowed_tools if tool_registry.read_tool(t)]
            mcp_servers = {}  # Unknown third-party tools have no proven read effect.
        return disabled, allowed_tools, mcp_servers

    def _app_of(self, tool_name: str, records: Optional[dict] = None) -> tuple:
        """(the connector behind a Claude tool name or None, its server's name, the tool's own name); no server for a tool of
        Kairos's own or a bot's proxy, which core/mcp_bridge.py judges."""
        if not tool_name.startswith("mcp__") or tool_name.startswith((bot_tool_catalog.HIVE_PREFIX, bot_tool_catalog.PROXY_PREFIX)):
            return None, "", ""
        item, tool = claude_app_results.registered(tool_name, self.integration_ids, records)
        return item, item["name"] if item else tool_name[5:].partition("__")[0], tool

    def _app_spends(self, tool_name: str, records: Optional[dict] = None) -> bool:
        """What Kairos's own record says; of a claude.ai connector it has none, so that may always be paid for. A tool that carries out
        what its call names is not approved beforehand either: each call is looked at."""
        item, server, tool = self._app_of(tool_name, records)
        return bool(server) and (app_spend.spends(item, tool) or app_spend.names_another(item, tool))

    TURNED_OFF = "Not run: that operation is turned off in Settings > Connectors."

    def _named_mode(self, tool_name: str, args) -> Optional[str]:
        """Ask or Off of the tool that this call names in its arguments (core/connector_modes.py `named_mode`)."""
        if "execute" not in tool_name:      # this runs before every tool: nothing is read for the others
            return None
        item, _, tool = self._app_of(tool_name)
        return connector_modes.named_mode(item, tool, args) if item and (item.get("enabled", True) or self._handed(tool_name)) else None

    async def _app_may_spend(self, tool_name: str, args: Optional[dict] = None) -> bool:
        """The same with what Claude Code lists of a claude.ai connector now. What cannot be told is asked about."""
        try:
            item, server, tool = self._app_of(tool_name)
            if not server or item:
                return bool(server) and app_spend.spends(item, tool, arguments=args or {})
            return app_spend.spends(app_spend.far_app(server, await self._far_tools(tool_name)), tool, arguments=args or {})
        except Exception:
            logger.exception("could not tell whether an app's tool is paid for")
            return tool_name.startswith("mcp__")

    async def _costs_now(self, asked: Optional[dict], tool_name: str, args: dict) -> bool:
        """After a yes: the call may cost by what is known now, and the card did not say so. That yes does not cover it."""
        return app_spend.enabled() and not (asked and asked["paid"]) and await self._app_may_spend(tool_name, args)

    async def _far_tools(self, tool_name: str) -> Optional[list]:
        return await self._app_results.tools_beside(tool_name) if getattr(self, "_app_results", None) is not None else None

    async def _app_question(self, tool_name: str, args: dict) -> Optional[dict]:
        """What the person must be asked before this connector call of Claude Code's (core/app_spend.py), or None. A claude.ai
        connector's sign-in is Claude Code's alone, so its price cannot be read: the question says it is unknown."""
        if not app_spend.enabled():
            return None
        item, server, tool = self._app_of(tool_name)
        if not server:
            return None
        config = far = None
        if item:
            await mcp_oauth.refresh_due([item["id"]])
            config = integrations.list_mcp_servers_runtime([item["id"]]).get(item["name"])
        else:
            far = app_spend.far_app(server, await self._far_tools(tool_name))
        hidden = integrations.hidden_tools().get(server, set()) if item else set()
        asked = await app_spend.question(item=item or far, server=server, tool=tool, tool_name=tool_name, arguments=args,
                                         session_id=self.session_id, config=config, allowed=lambda name: name not in hidden)
        return {**asked, "item": item, "server": server, "tool": tool, "config": config} if asked else None

    def _bot_scope(self):
        from services import bot_grants
        return bot_grants.Scope(self.agent_id, self._owner(), self.is_admin, self.session_id, "claude")

    def _owner(self):
        from core import task_scope
        return task_scope.current_owner(self.agent_id)

    def _bot_disallowed(self) -> list:
        from services import bot_grants
        return bot_grants.claude_disallowed(self._bot_scope())

    def _bot_proxy_servers(self, servers: dict) -> dict:
        """The proxy that stands in for a bot's MCP servers, or nothing when it has none to reach.
        No token here: the fingerprint must not change every connection (see _options)."""
        if not servers:
            return {}
        return {bot_tool_catalog.PROXY_SERVER: {"type": "stdio", "command": sys.executable,
                                                "args": ["-I", BOT_PROXY_PATH]}}

    @staticmethod
    def _fingerprint(disabled: list[str], allowed_tools: list[str], mcp_servers: dict) -> str:
        # A digest, never the config itself: MCP entries carry decrypted keys.
        blob = json.dumps([disabled, allowed_tools, mcp_servers, settings_store.get_setting("computer_use"),
                           accounts.has_machine_access()], sort_keys=True, default=str)
        return hashlib.sha256(blob.encode("utf-8")).hexdigest()

    def tool_config_changed(self) -> bool:
        """Whether global settings have changed this connection's tools since
        it connected (prompt-cache audit finding 3, 2026-09-22).

        These settings used to land in an open chat only at its next
        reconnect - a Stop, an error, a restart - so a tool disabled in
        Settings stayed usable in every open chat until then, and the change
        then broke the cached prompt at an arbitrary moment. services/
        chat_service.py asks this before each turn and reconnects (resuming
        the same CLI session) when it is true, so a change lands on each
        chat's next message instead. Not deferred to new chats, as Hermes
        does by default: JARVIS chats live for weeks, and these settings are
        mostly safety switches."""
        return self._client is not None and self._fingerprint(*self._tool_config()) != self.tool_fingerprint

    def kairos_instructions(self) -> str:
        """What Kairos appends to Claude Code's own system prompt (also measured for the context readout)."""
        return (system_prompt.for_claude(self.is_admin, computer_available=bool(self.session_id or self.agent_id))
                + projects.project_addendum(self.project_id) + _agent_addendum(self.agent_prompt)
                + connector_accounts.prompt_note(self.integration_ids) + system_prompt.reply_guidance(self.reply_style)
                + _standing_rules(self.session_id))

    def _options(self) -> ClaudeAgentOptions:
        disabled, allowed_tools, mcp_servers = self._tool_config()
        self.tool_fingerprint = self._fingerprint(disabled, allowed_tools, mcp_servers)
        # Whose sign-ins this connection carries: Claude Code keeps them until the chat connects again.
        self._signed_in_as = {ident: app_spend.account_of(item) for ident, item in integrations._load().items()}
        # Shared memory + cross-session awareness (David's ask 2026-08-31):
        # Claude already has native file-tool access to the vault (its own
        # cwd below) — the only real gap is cross-session search, added
        # in-process (no subprocess/network hop) here.
        if self.agent_id and bot_tool_catalog.PROXY_SERVER in mcp_servers:
            self._revoke_proxy()
            self._proxy_token = tool_access.issue_proxy(self.session_id, self.is_admin, self.agent_id, self.model,
                                                        self.integration_ids, turn=self.turn_taint)
            mcp_servers = {**mcp_servers, bot_tool_catalog.PROXY_SERVER: {
                **mcp_servers[bot_tool_catalog.PROXY_SERVER],
                "env": {"JARVIS_TOOL_TOKEN": self._proxy_token, "JARVIS_API_BASE": local_api_base()}}}
        mcp_servers = {**mcp_servers, "hive_mind": hive_mind_server.get_hive_mind_server(
            self.session_id, self.is_admin, self.turn_taint, self.agent_id)}
        self._explicit_servers = frozenset(mcp_servers)
        if self._unattended() and not self.agent_id:
            # No connector tool is pre-approved in a run nobody watches: each call reaches can_use_tool, where a
            # sending or changing one runs only with the owner's Inbox answer (fix pass 2, S-new-2).
            allowed_tools = [name for name in allowed_tools if not name.startswith("mcp__")
                             or mcp_server(name, mcp_servers) in self._explicit_servers]

        # A generated file needs somewhere to be built that isn't the vault
        # (David's ask 2026-09-12, after a live test found Claude writing a
        # requested .pptx straight into vault root — see
        # system_prompt.py's _GENERATED_FILES_ADDENDUM) — must exist before
        # the SDK will grant access to it.
        os.makedirs(image_gen.generated_files_dir(), exist_ok=True)

        from core.compaction_limits import claude_window
        self.auto_compact_window = claude_window(self.model) if self.session_id else None
        env = cli_env.homes(self.cli_account)
        if self.auto_compact_window:
            env["CLAUDE_CODE_AUTO_COMPACT_WINDOW"] = str(self.auto_compact_window)
        if app_views.enabled():   # Claude Code tells servers that an app's page can be shown, and keeps page-only tools from the model
            env["CLAUDE_CODE_MCP_APPS_HOST"] = "1"

        return ClaudeAgentOptions(
            cli_path=claude_cli.preferred_cli_path(),
            # This account's own Claude sign-in ({} for the first admin: the machine default).
            env=env,
            can_use_tool=self._permission,
            cwd=self.cwd_override or self.vault_dir,
            # Full read/write on jarvis-app's own source (David's ask
            # 2026-09-01) — cwd stays the vault (memory is still the core
            # model), this just additionally grants the app's own code so
            # Claude can do real dev work on jarvis-app itself. data/ is
            # deliberately not in this list — see REPO_CODE_DIRS' comment.
            # generated_files IS included (unlike the rest of data/) so a
            # requested deliverable can be built there directly instead of
            # in the vault. User-built tab source is the one narrow data/
            # exception: generated tabs live there and need file-tool access.
            # In an installed app there is no source to work on (repo_code_grants is empty): its files are signed.
            add_dirs=repo_code_grants() + [image_gen.generated_files_dir(), custom_tabs.USER_TABS_DIR],
            # Found live 2026-09-08: the SDK's own default here is 1MB, and
            # a handful of real photos read back through a file tool (see
            # core/attachments.py) easily produces one JSON message from the
            # CLI bigger than that, which is a fatal transport error, not a
            # per-turn one — see services/chat_service.py's brain-eviction
            # comment for what that cascaded into.
            #
            # Raised from 10MB to 32MB on 2026-10-12, after a 4.6MB lecture
            # PDF blew the 10MB line on its own: Read embeds a PDF whole as
            # base64 and the CLI's line carries that content twice, measured
            # at 2.67x the file's size (core/attachments.py's
            # CLI_LINE_BYTES_PER_FILE_BYTE). 10MB therefore meant a real
            # ceiling of under 4MB per file, which is an ordinary course
            # deck. 32MB covers files up to ~12MB, which is past anything a
            # chat attachment reaches now that oversized PDFs are split
            # before Claude sees them; still a bounded ceiling, so one truly
            # runaway response cannot grow memory without limit.
            max_buffer_size=MAX_CLI_LINE_BYTES,
            permission_mode="plan" if self.read_only else "default",
            disallowed_tools=disabled,
            mcp_servers=mcp_servers,
            # Bots, and every run nobody watches (a scheduled task, a built-in brief), load only the servers Kairos
            # hands them: no claude.ai connector such as Gmail, whose send and forward would go round Kairos's own
            # approvals (field report item 41). A task whose owner named connectors runs unfenced, and the tool hook
            # (_unattended_refusal) admits only those, never their send or forward. A chat the person is in keeps
            # their claude.ai connectors even after they tick Kairos connectors in + > Connectors (review S2): that
            # list chooses Kairos's servers, it never silently drops the person's own.
            strict_mcp_config=(self.read_only or bool(self.agent_id)
                               or (self._unattended() and not self.allowed_connectors)),
            allowed_tools=allowed_tools,
            model=self.model,
            effort=self.effort,
            resume=self.resume_session_id,
            include_partial_messages=True,
            # The "landing zone" (David's ask 2026-09-01, after live-testing
            # found chats couldn't answer real vault/memory questions) —
            # append to Claude Code's own default system prompt (a preset,
            # not a bare string override, so its existing tool-use
            # conventions aren't lost) rather than relying purely on tool
            # *descriptions* to imply a model should proactively check
            # memory.
            system_prompt={"type": "preset", "preset": "claude_code", "append": self.kairos_instructions()},
            # Lifecycle hooks (services/hook_service.py). Through the SDK's
            # own tool hooks, not can_use_tool: pre-approved tools never
            # reach can_use_tool, and a hook must see every call.
            # A run nobody watches may wait in its hook for the owner's OK on a connector call (up to the unattended wait).
        hooks={"PreToolUse": [HookMatcher(hooks=[self._hook_before_tool], timeout=self._hook_timeout())],
                   "PostToolUse": [HookMatcher(hooks=[self._hook_after_tool])]},
        )

    def _hook_context(self) -> dict:
        source = "agent" if self.agent_id else "chat" if self.session_id else "task"
        return {"source": source, "session_id": self.session_id, "agent_id": self.agent_id, "model": self.model or "claude"}

    @_keeps_refusals
    async def _hook_before_tool(self, input_data, tool_use_id, context):
        if self.read_only and not self._plan_tool(input_data.get('tool_name', '')):
            return {'hookSpecificOutput': {'hookEventName': 'PreToolUse', 'permissionDecision': 'deny',
                    'permissionDecisionReason': 'Forge Plan mode is read-only.'}}
        named = self._named_mode(input_data.get('tool_name', ''), input_data.get('tool_input'))
        if named == connector_modes.OFF:
            return {'hookSpecificOutput': {'hookEventName': 'PreToolUse', 'permissionDecision': 'deny',
                    'permissionDecisionReason': self.TURNED_OFF}}
        refusal = (self._unattended_refusal(input_data.get('tool_name', ''))
                   or self._grant_refusal(input_data.get('tool_name', ''), input_data.get('tool_input') or {})
                   or self._recipient_refusal(input_data.get('tool_name', ''), input_data.get('tool_input') or {}))
        place = await self._own_place(input_data.get('tool_name', ''), input_data.get('tool_input') or {})
        refusal = refusal or own_files.refusal(place)
        if not refusal:
            refusal = await self._send_rules_refusal(input_data.get('tool_name', ''), input_data.get('tool_input') or {})
        if not refusal and self._connector_needs_ok(input_data.get('tool_name', '')):
            refusal = await self._connector_ok(input_data.get('tool_name', ''), input_data.get('tool_input') or {},
                                               tool_use_id)
        if refusal:
            return {'hookSpecificOutput': {'hookEventName': 'PreToolUse', 'permissionDecision': 'deny',
                    'permissionDecisionReason': refusal}}
        self._own_tool_ran(input_data.get('tool_name', ''))     # now too: one that fails reaches no after-tool hook
        from services.hook_service import hook_service
        try:
            reason = await hook_service.before_tool(input_data.get("tool_name", ""), input_data.get("tool_input") or {},
                                                    **self._hook_context())
        except Exception:
            logger.exception("hooks: before-tool check failed; the tool goes ahead")
            reason = None       # what may be paid for is still asked about
        if not reason:
            pays = not self.agent_id and full_autonomy.spends(input_data.get("tool_name", ""), input_data.get("tool_input"))
            if pays or place.kind == own_files.SKILL or tool_use_id not in self._connector_approved and (named or app_spend.enabled() and await self._app_may_spend(input_data.get("tool_name", ""), input_data.get("tool_input"))):
                # A rule in Claude Code's own settings must not stand in for this question: it goes to _permission.
                return {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "ask"}}
            return {}
        return {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
                                       "permissionDecisionReason": f"Blocked by a hook: {reason}"}}

    def _unattended(self) -> bool:
        """A run nobody is watching: no chat behind it (a scheduled task, a built-in brief, a bot's run), or a nested
        chat's turn that no person started (services/chat_family.py)."""
        return not self.session_id or self.unattended_turn

    def _hook_timeout(self) -> Optional[float]:
        if self._unattended() and not self.agent_id:
            from core import bot_policy
            return float(bot_policy.UNATTENDED_WAIT_SECONDS + 120)
        return None

    def _handed(self, tool_name: str) -> bool:
        """Whether this tool is of a server Kairos gave this connection, not of one in Claude Code's own settings."""
        from core import integrations
        return any(tool_name.startswith(integrations.claude_tool_name(name, "")) for name in self._explicit_servers)

    def _connector_needs_ok(self, tool_name: str) -> bool:
        """A named connector's call in a plain task that is not plainly a read: it waits for the owner (review M2)."""
        if not self._unattended() or self.agent_id or not tool_name.startswith("mcp__") or tool_name.count("__") < 2:
            return False
        server = mcp_server(tool_name, self._explicit_servers)
        if server in self._explicit_servers or not connector_named(server, self.allowed_connectors):
            return False
        return not connector_modes.plain_read(mcp_tool(tool_name, server))

    async def _connector_ok(self, tool_name: str, args: dict, tool_use_id) -> Optional[str]:
        """Ask the owner in the Inbox (task surface, always asked: no saved rule stands in). None when allowed."""
        server = mcp_server(tool_name, self._explicit_servers)
        args, turn = args if isinstance(args, dict) else {}, runs.of_session(self.session_id)
        ours = self._handed(tool_name) and connector_modes.claude_mode(tool_name, self.integration_ids) is not None
        asked = await self._app_question(tool_name, args)
        if self._out_already(asked, args) or self._not_ours_now(asked):
            return self._not_ours_now(asked) or app_spend.RUNNING
        decision = await permissions.decide(
            surface=self.surface, tool=tool_name, arguments=args,
            title=f"Let this scheduled task use {server}: {mcp_tool(tool_name, server)}",
            description="\n".join(filter(None, ((asked or {}).get("hold"), "A connector step that may send, share, post or change something outside Kairos."))),
            is_admin=self.is_admin, force_prompt=True, **({"shown": asked["shown"], "bot_context": {"hold": asked["hold"], "about": asked["account"]}} if asked else {}))
        if decision.behavior != "allow":
            return decision.reason or f"{tool_name} was not approved."
        if asked and not await app_spend.still_true(asked, config=asked["config"], tool=asked["tool"], arguments=args, item=asked["item"]):
            permissions.hand_back(decision)
            return f"{tool_name} did not run: the price changed while the question waited. Ask again."
        if await self._costs_now(asked, tool_name, args):
            permissions.hand_back(decision)
            return app_spend.COSTS_NOW
        mode = connector_modes.claude_mode(tool_name, self.integration_ids, arguments=args, handed=self._explicit_servers)
        if mode == connector_modes.OFF or ours and mode is None:
            return self.TURNED_OFF      # or its app removed, while the question waited in the Inbox
        if asked and not app_spend.still_wanted(self.session_id, turn):
            return app_spend.STOPPED
        if self._out_already(asked, args) or self._not_ours_now(asked):
            permissions.hand_back(decision)
            return self._not_ours_now(asked) or app_spend.RUNNING
        self._paid_call_leaves(asked, args, tool_use_id)
        if tool_use_id:
            self._connector_approved.add(tool_use_id)
        return None

    def _recipient_refusal(self, tool_name: str, args: dict) -> Optional[str]:
        """Any connector or app call (not Kairos's own tools, which check for themselves) that names email recipients is
        checked against the blocked-recipient list, in every chat and run (review S4)."""
        if not tool_name.startswith("mcp__") or tool_name.startswith("mcp__hive_mind__") or not isinstance(args, dict):
            return None
        from core import safety_controls
        try:
            found = safety_controls.recipients_in(args)   # refuses a list past the cap (Re-review 2, N1)
            if not found:
                return None
            safety_controls.check_recipients(found, user=self._owner_user(), what="send")
        except safety_controls.Blocked as problem:
            return str(problem)
        return None

    async def _send_rules_refusal(self, tool_name: str, args: dict) -> Optional[str]:
        """The hard send rules (core/send_rules.py) for a connector call that the SDK may run without asking: refused
        here, and counted once it passes (the same send judged again at the gate counts once)."""
        if not tool_name.startswith("mcp__") or tool_name.startswith("mcp__hive_mind__") or not isinstance(args, dict):
            return None
        from core import send_rules
        if not send_rules.any_on():
            return None
        surface = self.surface
        held = await send_rules.refusal(surface, tool_name, args, agent_id=self.agent_id)
        return held or send_rules.after_allow(surface, tool_name, args, agent_id=self.agent_id)

    def _owner_user(self) -> Optional[str]:
        from core import task_scope
        owner = task_scope.current_owner(self.agent_id)
        if owner:
            return owner
        if self.session_id:
            from core.session_manager import session_manager
            return (session_manager.get_session(self.session_id) or {}).get("owner_user")
        return None

    def _unattended_refusal(self, tool_name: str) -> Optional[str]:
        """Checked on every Claude tool call, pre-approved or not (field report item 41, 2026-12-02): the kill switch holds
        outside actions (and everything but reading in a run nobody watches), and a plain task reaches only the MCP
        servers Kairos handed it plus the connectors its owner named, never a connector's send or forward."""
        from core import safety_controls
        unattended = self._unattended() or self._self_turn or bool(self.agent_id)   # any bot's work (review S1)
        if (safety_controls.held_tool(tool_name, unattended=unattended)
                or (unattended and (not self._plan_tool(tool_name) or tool_name in ("WebFetch", "WebSearch")))):
            held = safety_controls.halted()
            if held:
                return held
        if not self._unattended() or self.agent_id or not tool_name.startswith("mcp__"):
            return None
        server = mcp_server(tool_name, self._explicit_servers)
        if server in self._explicit_servers:
            return None
        if not connector_named(server, self.allowed_connectors):
            return (f"{tool_name} is a connector this scheduled task was not given. Runs nobody watches use only "
                    "Kairos's own tools, which ask in the Inbox; the task's owner can name a connector on the task.")
        return None   # a named connector: reads go ahead, anything else waits for the owner (_connector_needs_ok)

    def _grant_refusal(self, tool_name: str, args: dict):
        """A bot's grants judge every Claude tool call, pre-approved or not, native or Kairos's.
        Proxy tools are judged by the bridge, which knows their server. Ordinary chats pass."""
        if not self.agent_id:
            return None
        from services import bot_grants
        result = bot_grants.verdict(self._bot_scope(), tool_name, args)
        if not result.allowed:
            return result.reason
        from core import chat_bot   # answering in an ordinary chat, it keeps to that chat's project; reads count
        return chat_bot.scope_denial(self.agent_id, self.session_id, tool_name.removeprefix(bot_tool_catalog.HIVE_PREFIX), args)

    def _own_tool_ran(self, name: str) -> None:
        from core import repeat_reads
        repeat_reads.own_tool_ran(self.turn_taint, name)
        tool_access.own_tool_ran(getattr(self, "_proxy_token", None), name)

    async def _hook_after_tool(self, input_data, tool_use_id, context):
        self._own_tool_ran(input_data.get("tool_name", ""))
        held = self._allowances.pop(tool_use_id, None) if self.agent_id and tool_use_id else None
        if self.agent_id:
            from core import bot_policy
            bot_policy.clear_inflight(self.agent_id)   # a finished call no longer covers a handler's inner check
            if held is not None:
                bot_policy.finish(held[0], self.agent_id, held[1], input_data.get("tool_response", ""))
        from services.hook_service import hook_service
        try:
            hook_service.after_tool(input_data.get("tool_name", ""), input_data.get("tool_input") or {},
                                    input_data.get("tool_response", ""), **self._hook_context())
        except Exception:
            logger.exception("hooks: after-tool notice failed")
        return {}

    @_keeps_refusals
    async def _permission(self, tool_name: str, arguments: dict, context):
        """Ask the person, using the SDK's own idea of what a grant covers.

        `context.suggestions` is what Claude Code shows as "always allow this
        command" - the SDK proposes the rule, so the scope offered here is the
        one the model's own permission system would apply rather than a
        guess made in this app. Falling back to a derived scope keeps the
        prompt useful when no suggestion arrives.
        """
        # A background turn (the CLI's own, after a background job ended) no longer denies everything: its requests
        # and questions wait in the owner's Inbox (permissions.begin_background, field report item 8, 2026-12-02).
        refusal = self._unattended_refusal(tool_name)
        if refusal:
            return PermissionResultDeny(message=refusal, interrupt=False)
        approved_id = getattr(context, "tool_use_id", None)
        if approved_id and approved_id in self._connector_approved:
            self._connector_approved.discard(approved_id)   # the owner already allowed this exact call from the Inbox
            return PermissionResultAllow()
        if self._connector_needs_ok(tool_name):
            # Only the owner's Inbox answer lets a connector's sending or changing call run in a run nobody watches:
            # never a saved rule, and never this path if the tool hook's wait did not come back (fix pass 2, S-new-2).
            return PermissionResultDeny(message=f"{tool_name} needs the owner's OK in the Inbox and did not get it, "
                                                "so it did not run.", interrupt=False)
        if tool_name == "AskUserQuestion":
            return await self._ask_person(arguments)
        if self.read_only and not self._plan_tool(tool_name):
            return PermissionResultDeny(message='Forge Plan mode is read-only.', interrupt=False)
        rule_content = None
        for suggestion in getattr(context, "suggestions", None) or []:
            for rule in getattr(suggestion, "rules", None) or []:
                if getattr(rule, "tool_name", None) == tool_name and getattr(rule, "rule_content", None):
                    rule_content = rule.rule_content
                    break
            if rule_content:
                break
        args = arguments if isinstance(arguments, dict) else {}
        refusal = self._grant_refusal(tool_name, args)
        if refusal:
            return PermissionResultDeny(message=refusal, interrupt=False)
        if self.agent_id and tool_name.startswith(bot_tool_catalog.PROXY_PREFIX):
            return PermissionResultAllow()   # the bridge asks the person, once, with the app's own title
        if self.agent_id and tool_name.startswith(bot_tool_catalog.HIVE_PREFIX):
            # This only admits the in-process handler. The registry rechecks grants and asks through
            # permissions.gate_bot_call before executing it, for every provider including Claude.
            return PermissionResultAllow()
        fenced = self._fence_refusal(tool_name, args)
        if fenced:
            return PermissionResultDeny(message=fenced, interrupt=False)
        use_id = getattr(context, "tool_use_id", None)
        place = await self._own_place(tool_name, args)
        if place.kind == own_files.STORE:
            return PermissionResultDeny(message=own_files.refusal(place), interrupt=False)
        if place.kind == own_files.SKILL:
            saved = await own_files.review_skill(
                place, tool_name, args, surface=self.surface, is_admin=self.is_admin, taint=self.turn_taint, agent_id=self.agent_id,
                bot_context={"provider": "claude", "invocation_id": use_id, "cwd": self.cwd_override or self.vault_dir} if self.agent_id else None)
            if saved is not None and saved.behavior != "allow":
                return PermissionResultDeny(message=saved.reason, interrupt=False)
            if saved is not None:
                if saved.invocation_id and use_id:
                    self._allowances[use_id] = (saved.owner, saved.invocation_id)
                return PermissionResultAllow()
        force_prompt = bool(self.turn_taint.tainted and (
            tool_name in ("Bash", "PowerShell") or place.kind == own_files.TAB
        ))
        # A connector tool's mode from the Connectors page (core/connector_modes.py): Off refuses, Ask always asks, Allowed
        # runs without asking in a chat the person is in. A bot's tools come through its proxy, judged by its grants.
        mode_now = lambda: None if self.agent_id else connector_modes.claude_mode(  # noqa: E731
            tool_name, self.integration_ids, self.turn_taint.tainted, args, self._explicit_servers)
        connector_mode, ours = None, self._handed(tool_name) and mode_now() is not None
        described = getattr(context, "description", None) or getattr(context, "decision_reason", None) or ""
        asked, turn = None, runs.of_session(self.session_id)
        for turn_round in range(app_spend.ROUNDS + 1):
            if turn_round and ours and mode_now() is None:
                return PermissionResultDeny(message=self.TURNED_OFF, interrupt=False)      # its app was removed while an earlier question waited
            connector_mode = connector_modes.stricter(connector_mode, mode_now())       # what was set while an earlier question waited counts too
            asked = await self._app_question(tool_name, args) if connector_mode != connector_modes.OFF else None
            if self._out_already(asked, args) or self._not_ours_now(asked):
                return PermissionResultDeny(message=self._not_ours_now(asked) or app_spend.RUNNING, interrupt=False)
            if asked and turn_round == app_spend.ROUNDS:
                return PermissionResultDeny(message=f"Not run: {asked['server']} keeps naming another price than the one that was shown.", interrupt=False)
            decision = await permissions.decide(
                surface=self.surface,
                tool=tool_name,
                arguments=args,
                is_admin=self.is_admin,
                target=rule_content or permissions.derive_target(tool_name, arguments),
                agent_id=self.agent_id,
                title=getattr(context, "title", None) or getattr(context, "display_name", None) or tool_name,
                description="\n".join(filter(None, ((asked or {}).get("hold"), described))),
                force_prompt=force_prompt or bool(asked), connector_mode="ask" if asked and not self.agent_id else connector_mode,
                bot_context=({"provider": "claude", "invocation_id": use_id, "cwd": self.cwd_override or self.vault_dir,
                              "outer": tool_name.startswith(bot_tool_catalog.HIVE_PREFIX),
                              "tainted": bool(self.turn_taint.tainted), **({"hold": asked["hold"], "about": asked["account"]} if asked else {})} if self.agent_id
                             else {"hold": asked["hold"], "about": asked["account"]} if asked else None),
                **({"shown": asked["shown"], "choices": app_spend.CHOICES} if asked else {}),
            )
            if decision.behavior == "allow" and await self._costs_now(asked, tool_name, args):
                permissions.finish_bot_call(decision, self.agent_id, app_spend.COSTS_NOW)
                permissions.hand_back(decision)
                continue
            if decision.behavior != "allow" or asked is None or await app_spend.still_true(
                    asked, config=asked["config"], tool=asked["tool"], arguments=args, item=asked["item"]):
                break
            permissions.finish_bot_call(decision, self.agent_id, "Not run: the price changed while the question waited.")
            permissions.hand_back(decision)
        else:
            return PermissionResultDeny(message=app_spend.COSTS_NOW, interrupt=False)
        if decision.behavior == "allow" and asked and not app_spend.still_wanted(self.session_id, turn):
            permissions.finish_bot_call(decision, self.agent_id, app_spend.STOPPED)
            return PermissionResultDeny(message=app_spend.STOPPED, interrupt=False)
        if decision.behavior == "allow" and (mode_now() == connector_modes.OFF or ours and mode_now() is None):      # or its app was removed
            permissions.finish_bot_call(decision, self.agent_id, self.TURNED_OFF)
            return PermissionResultDeny(message=self.TURNED_OFF, interrupt=False)
        if decision.behavior == "allow" and self._not_ours_now(asked):
            permissions.finish_bot_call(decision, self.agent_id, self._not_ours_now(asked))
            permissions.hand_back(decision)
            return PermissionResultDeny(message=self._not_ours_now(asked), interrupt=False)
        if decision.behavior == "allow" and self._out_already(asked, args):
            permissions.finish_bot_call(decision, self.agent_id, app_spend.RUNNING)
            permissions.hand_back(decision)
            return PermissionResultDeny(message=app_spend.RUNNING, interrupt=False)
        if decision.behavior == "allow":
            if decision.invocation_id and use_id:
                # This call took a unit of the daily send allowance; the after-tool hook settles it.
                self._allowances[use_id] = (decision.owner, decision.invocation_id)
            self._paid_call_leaves(asked, args, use_id)
            return PermissionResultAllow()
        # The reason goes into the transcript, so the model is told it was
        # refused and why rather than silently failing or trying again.
        return PermissionResultDeny(message=decision.reason, interrupt=False)

    def _not_ours_now(self, asked: Optional[dict]) -> str:
        """Why a paid call may not go out over this connection: it carries another sign-in than the app has now, so another
        account would pay than the one the person was asked about. "" when it may. The next message connects the chat again."""
        ident = ((asked or {}).get("item") or {}).get("id")
        if not ident:
            return ""
        now, carried = integrations.get_integration(ident), getattr(self, "_signed_in_as", None)
        if app_spend.same_account(asked, now) and (carried is None or carried.get(ident) == app_spend.account_of(now)):
            return ""
        return (f"Not run: the sign-in to {asked['server']} changed while this chat was working, so another account might have paid. "
                "Nothing was sent. The chat uses the new sign-in from the person's next message on: say so, and ask for it again then.")

    @staticmethod
    def _out_already(asked: Optional[dict], args: dict) -> bool:
        """The very same paid request is out: asked before the person, and again after their yes (two windows, two yeses)."""
        return bool(asked and asked["paid"] and app_spend.running(asked["server"], asked["tool"], args, (asked["item"] or {}).get("id")))

    def _paid_call_leaves(self, asked: Optional[dict], args: dict, call_id) -> None:
        """A paid call of Claude Code's goes out now: written down until its answer passes by (core/claude_app_results.py)."""
        if asked and asked["paid"] and call_id and getattr(self, "_app_results", None) is not None:
            self._app_results.paid(call_id, asked["server"], asked["tool"], args, (asked["item"] or {}).get("id"), app_spend.told(asked))

    async def _ask_person(self, arguments):
        arguments = arguments if isinstance(arguments, dict) else {}
        outcome = await permissions.ask_person(surface=self.surface, agent_id=self.agent_id,
                                               raw_questions=arguments.get("questions"), tool="AskUserQuestion")
        if outcome.status == "answered":
            return PermissionResultAllow(updated_input={**arguments, "answers": outcome.answers})
        return PermissionResultDeny(message=outcome.reason, interrupt=False)

    @staticmethod
    def _plan_tool(name: str) -> bool:
        return name in {'AskUserQuestion', 'Read', 'Glob', 'Grep', 'LS', 'WebFetch', 'WebSearch'} or tool_registry.read_tool(name)

    def fence_roots(self) -> list[str]:
        """Where Claude's file tools may reach in anything but an admin chat:
        this chat's folder (the vault, or its workspace), generated files,
        and an agent's own folder (roadmap phase 7, 2026-10-06)."""
        roots = [self.cwd_override or self.vault_dir, image_gen.generated_files_dir()]
        if self.agent_id:
            from services.agent_service import agents_dir
            roots.append(os.path.join(agents_dir(), self.agent_id))
            from services import bot_memory_store
            roots.append(str(bot_memory_store.workspace(self.agent_id)))
        return roots

    async def _own_place(self, tool_name: str, args: dict) -> own_files.Place:
        """Whether this file tool would write to the app's own data, a skill or a tab (core/own_files.py), in any chat."""
        return await own_files.find(tool_name, args, cwd=self.cwd_override or self.vault_dir, vault=self.vault_dir, agent_id=self.agent_id)

    def _fence_refusal(self, tool_name: str, args: dict) -> Optional[str]:
        """Why a file tool may not run here, or None. Admin chats are not
        fenced (David's choice). Everything else - non-admin chats, tasks,
        cards, goals and agent runs - keeps Claude's file tools inside
        fence_roots(): refused outside, never asked, since there is often
        nobody to ask and Auto never asks. Before this, the standing Write and
        Edit grants let any of them write anywhere you can, and an agent run
        could read any file you can (found 2026-10-04 and live 2026-10-06)."""
        if self.is_admin or tool_name not in _FILE_TOOLS:
            return None
        path = args.get(_FILE_TOOLS[tool_name]) or args.get("path") or args.get("file_path")
        cwd = self.cwd_override or self.vault_dir
        if not isinstance(path, str) or not path.strip():
            path = cwd  # Glob or Grep with no path search the working folder
        if not os.path.isabs(path):
            path = os.path.join(cwd, path)
        if _inside(path, self.fence_roots()):
            return None
        return (f"Not allowed: {path} is outside the folders this work may use (this chat's folder, generated files"
                f"{', and the agent' + chr(39) + 's own folder' if self.agent_id else ''}).")

    async def connect(self) -> None:
        from core.provider_usage import claude_resume_snapshot, find_claude_log

        # Signed-in MCP servers need a live token in the header the CLI is
        # started with (core/mcp_oauth.py).
        await mcp_oauth.refresh_due(self.integration_ids)
        self._client = ClaudeSDKClient(options=self._options())
        self._model_usage_snapshot = {}
        if self.resume_session_id:
            path = find_claude_log(cli_env.claude_dir(self.cli_account), self.resume_session_id)
            self._model_usage_snapshot = await asyncio.to_thread(claude_resume_snapshot, path, self.resume_session_id)
        self._model_usage_session = self.resume_session_id
        await self._client.connect()

    async def run_turn(self, user_text: str) -> str:
        """Non-streaming: waits for the full reply, returns it as one string."""
        parts = [chunk async for chunk in self.run_turn_stream(user_text)]
        return "".join(parts).strip()

    def run_turn_stream(self, user_text: str):
        """Yield the answer text from events(), excluding intermediate tool rounds."""
        return runs.text_only(self.events(user_text))

    async def cancel(self) -> runs.StopResult:
        """Stop a turn the way Stop always has: close the connection, which
        ends the CLI process. Claude Code's only acknowledgement would be
        interrupt(), which Swarm measured hanging mid-turn
        (core/swarm/adapters/claude_worker.py), so this stop is never called
        confirmed."""
        await self.disconnect()
        return runs.StopResult(False, "Claude Code's connection was closed; it does not confirm the turn stopped")

    async def events(self, user_text: str, stream: bool = True):
        """The turn as typed events (core/runs.py): live text and interim boundaries,
        each tool call started and finished, the turn's usage, an account
        quota reading when the CLI sends one, then RESULT. One transport
        either way, so `stream` changes nothing here."""
        await self.settle_background()
        if self._client is None:
            raise RuntimeError("Brain.connect() must be called before run_turn_stream().")

        self.turn_taint.reset()
        if getattr(self, "_proxy_token", None):
            tool_access.new_turn(self._proxy_token)
        outside = bool(self.pending_reference_taint)
        if outside:
            self.turn_taint.mark(self.pending_reference_taint if isinstance(self.pending_reference_taint, str)
                                 else "selected reference")
            self.pending_reference_taint = False
        # A report nobody has answered yet can only reach the model with this message. One that came in during a turn was
        # read there once Claude Code had the time to start a turn of its own for it and did not.
        self._read_reports(time.monotonic() - self._turn_over < FOLLOWUP_GRACE_SECONDS)
        if not (self._background or self._pending_notifications or self._pending_followups):
            self._forget_helpers()
        self.context_report = None
        replay, self.replays_history = getattr(self, "replays_history", False), False
        await self._client.query(_as_written(user_text) if outside or replay else user_text)

        try:
            async for item in self._message_events(self._client.receive_response().__aiter__()):
                yield item
        finally:
            self._turn_over = time.monotonic()
        listen_for_compaction = self.compact_handler and hasattr(self._client, "receive_messages")
        if listen_for_compaction or self._background or self._pending_followups or self._pending_notifications:
            self._idle = asyncio.create_task(self._between_turns())

    def _outside_reads(self, message) -> list[str]:
        """What this message brings in from outside. Claude's native WebFetch and WebSearch, file reads and connected MCP
        servers do not all pass through Kairos's own tool registry, so tool requests are paired with their results and only
        returned content counts. A helper's is kept under the helper as well, for the turn that reads its report."""
        content, found = getattr(message, "content", None), []
        parent = getattr(message, "parent_tool_use_id", None)
        for block in content if isinstance(content, list) else ():
            kind = type(block).__name__
            if kind in ("ToolUseBlock", "ServerToolUseBlock"):
                call, name = getattr(block, "id", None), getattr(block, "name", "") or ""
                if not call:
                    continue
                if parent:
                    self._helper_parents[call] = parent
                if name.startswith("mcp__"):
                    self._outside_calls[call] = "MCP output"
                    if name.startswith("mcp__hive_mind__"):
                        self._kairos_calls.add(call)
                        if name.removeprefix("mcp__hive_mind__") in OWN_WORDS_TOOLS:
                            self._settings_reads.add(call)
                elif name in ("WebFetch", "WebSearch"):
                    self._outside_calls[call] = "web content"
                elif name == "Read":
                    given = getattr(block, "input", {}) or {}
                    path = given.get("file_path") or given.get("path")
                    if isinstance(path, str) and _untrusted_claude_read_path(path, self.cwd_override or self.vault_dir):
                        self._outside_calls[call] = "file content"
            elif kind in ("ToolResultBlock", "ServerToolResultBlock"):
                call = getattr(block, "tool_use_id", None)
                source = self._outside_calls.pop(call, None)
                # The settings tools alone, and only an answer they vouched for (core/turn_taint.py OwnText).
                own = call in self._settings_reads and self.turn_taint.take_own_answer()
                self._settings_reads.discard(call)
                refused = call in self._refused_calls
                self._refused_calls.discard(call)
                # An outside reader's error can carry the other side's words too. A file that could not be read is told in
                # Claude Code's own, and so is a call one of Kairos's own tools could not take (one that ran marks the turn
                # itself, core/hive_mind_server.py).
                nothing_read = getattr(block, "is_error", False) and (refused or source == "file content" or call in self._kairos_calls)
                self._kairos_calls.discard(call)
                if not source or own or nothing_read:
                    continue
                found.append(source)
                helper, seen = parent, set()
                while helper and helper not in seen:
                    seen.add(helper)
                    self._helper_reads[helper] = source
                    helper = self._helper_parents.get(helper)
        return found

    def _read_reports(self, also_in_turn: bool = True) -> None:
        """The turn that starts now reads the helpers' waiting reports."""
        for source in [*self._outside_reports, *(self._reports_in_turn if also_in_turn else ())]:
            self.turn_taint.mark(source)
        self._outside_reports.clear()
        self._reports_in_turn.clear()

    def _forget_helpers(self) -> None:
        for kept in (self._outside_calls, self._kairos_calls, self._settings_reads, self._refused_calls, self._helper_parents,
                     self._helper_reads, self._helper_tasks):
            kept.clear()

    def _observe(self, message) -> list[str]:
        """Keep up with one message, in a turn or between turns. Returns what it brings in from outside."""
        found = self._outside_reads(message)
        content = getattr(message, "content", None)
        for block in content if isinstance(content, list) else ():
            if getattr(block, "name", None) in OWN_TIMERS:
                self.timer_until = max(self.timer_until, time.time() + OWN_TIMERS[block.name])
        data = getattr(message, 'data', {}) or {}
        ident = getattr(message, 'task_id', data.get('task_id'))
        ident = 'claude:' + str(ident) if self.session_id and ident else ident
        call = getattr(message, 'tool_use_id', None) or data.get('tool_use_id')
        if type(message).__name__ == 'TaskStartedMessage' and ident and call:
            self._helper_tasks[ident] = call
        if type(message).__name__ == 'TaskUpdatedMessage' and ident in self._known_background:
            if (getattr(message, 'patch', data.get('patch', {})) or {}).get('status') in ('completed', 'failed', 'stopped', 'killed'):
                self._pending_notifications.add(ident)
                self._self_turn_done.clear()
        if type(message).__name__ == 'TaskNotificationMessage':
            self._pending_notifications.discard(ident)
        if (type(message).__name__ == 'TaskNotificationMessage' and
                getattr(message, 'status', data.get('status')) in ('completed', 'failed', 'stopped', 'killed') and ident in self._known_background):
            # Completion queues a CLI-owned turn even when its init has not
            # reached the transport yet. Drain its Result before a new query.
            self._pending_followups[ident] = time.monotonic()
            call = self._helper_tasks.pop(ident, None) or call
            # A report that names no helper counts as any helper's that read outside content.
            read = self._helper_reads.get(call) if call else next(iter(self._helper_reads.values()), None)
            if read:
                self._outside_reports.append(read)
            self._followup_changed.set()
            self._self_turn_done.clear()
        if self.session_id:
            chat_tasks.claude_message(self.session_id, message)
            self._background = chat_tasks.background_ids(self.session_id)
        else:
            data = getattr(message, 'data', {}) or {}
            ident = getattr(message, 'task_id', data.get('task_id'))
            if type(message).__name__ == 'TaskStartedMessage' and data.get('is_backgrounded'):
                self._background.add(ident)
            if type(message).__name__ == 'TaskNotificationMessage':
                self._background.discard(ident)
        self._known_background.update(self._background)
        if not (self._self_turn or self._pending_notifications or self._pending_followups):
            self._self_turn_done.set()
        return found

    async def _between_turns(self):
        iterator = self._client.receive_messages().__aiter__()
        try:
            while True:
                message = await iterator.__anext__()
                if getattr(message, 'parent_tool_use_id', None):
                    self._observe(message)
                    continue
                if (getattr(message, 'subtype', None) == 'init' or
                        type(message).__name__ in ('AssistantMessage', 'UserMessage', 'StreamEvent')):
                    self._self_turn = True
                    self._self_turn_done.clear()
                    self._read_reports()
                    if self.session_id:
                        permissions.begin_background(self.surface)
                    # One CLI turn can answer several completed tasks. New
                    # notifications observed during it belong to a later turn.
                    self._known_background.difference_update(self._pending_followups)
                    self._pending_followups.clear()
                    self._pending_notifications.clear()
                    self._followup_changed.set()
                    began = time.time()
                    tally = runs.Tally()
                    async def turn():
                        yield message
                        async for following in iterator:
                            yield following
                            if isinstance(following, ResultMessage):
                                return
                    try:
                        async for event in self._message_events(turn().__aiter__()):
                            tally.add(event)
                        if self.followup_handler:
                            await self.followup_handler(''.join(tally.parts).strip(), tally,
                                                        {**(tally.finished.data if tally.finished else {}), 'started_at': began})
                    finally:
                        if self.session_id:
                            permissions.end_background(self.surface)
                        self._self_turn = False
                        self._turn_over = time.monotonic()
                        self._self_turn_done.set()
                        self._followup_changed.set()
                else:
                    if self.compact_handler and getattr(message, "subtype", None) == "compact_boundary":
                        self.compact_handler(self._compaction_notice(message))
                    if isinstance(message, ResultMessage):
                        self._result_model_usage(message)
                    self._observe(message)
        except (StopAsyncIteration, asyncio.CancelledError):
            pass
        except Exception:
            logger.exception('Claude background reader failed')

    async def settle_background(self):
        task = self._idle
        if task is None or task is asyncio.current_task():
            return
        if not task.done():
            while not task.done() and not task.cancelling():
                self._followup_changed.clear()
                if self._self_turn:
                    try:
                        await asyncio.wait_for(self._self_turn_done.wait(), TURN_MESSAGE_TIMEOUT_SECONDS)
                    except asyncio.TimeoutError:
                        pass
                    break
                elif self._pending_followups:
                    remaining = max(self._pending_followups.values()) + FOLLOWUP_GRACE_SECONDS - time.monotonic()
                    if remaining <= 0:
                        break
                    try:
                        await asyncio.wait_for(self._followup_changed.wait(), remaining)
                    except asyncio.TimeoutError:
                        break
                else:
                    break
            task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
        self._idle = None
        self._pending_followups.clear()
        self._pending_notifications.clear()

    async def _message_events(self, response_iter):
        from dataclasses import replace
        from core.provider_usage import same_usage, usage_covers
        from core.token_usage import extract_context_tokens

        self.last_usage = self.last_turn_usage = self.context_model = None
        requests = {}
        turn_compactions = []
        post_compaction = self.pending_compaction[1] if self.pending_compaction else None

        def measure_after(raw):
            if post_compaction is not None and post_compaction["tokens_after"] is None:
                post_compaction["tokens_after"] = extract_context_tokens(raw)

        last_main_request = None
        streamed_blocks = {}
        streamed_tool_edges = set()
        has_text = False

        def end_segment():
            nonlocal has_text
            had_text, has_text = has_text, False
            return had_text

        drafting = {}   # stream block index -> (call id, tool name) for the calls drafted live (Makes unit C)
        tool_round = False
        used_tools = False
        rejected = False     # whether Claude Code said the account is at its limit
        answered_by = None   # the model the CLI says answered (AssistantMessage.model), for pricing
        open_tools: set[str] = set()
        tool_limits: dict[str, list] = {}   # open shell calls -> [window, deadline], see _silence_left
        pending_next = None
        try:
            while True:
                try:
                    pending_next = asyncio.ensure_future(response_iter.__anext__())
                    quiet_since = time.monotonic()
                    while True:
                        now = time.monotonic()
                        if permissions.waiting(self.surface):
                            # Nothing runs while the person is being asked: neither the silence nor an open
                            # command's own limit counts until they have answered.
                            quiet_since = now
                            _restart_tool_clocks(tool_limits, now)
                        left = _silence_left(tool_limits, now, quiet_since)
                        if left <= 0:
                            raise asyncio.TimeoutError
                        done, _ = await asyncio.wait({pending_next}, timeout=min(left, APPROVAL_POLL_SECONDS))
                        if done:
                            message = pending_next.result()
                            pending_next = None
                            break
                except StopAsyncIteration:
                    raise RuntimeError("Claude Code ended before reporting completion")
                except asyncio.TimeoutError:
                    raise RuntimeError("Claude Code timed out waiting for a response")

                # The rest of this turn asks first. A helper's report may come in now or start a turn of its own: both count.
                for source in [*self._observe(message), *self._outside_reports]:
                    self.turn_taint.mark(source)
                self._reports_in_turn += self._outside_reports
                self._outside_reports.clear()
                if (tool_round and type(message).__name__ == "TaskStartedMessage"
                        and (getattr(message, "data", None) or {}).get("is_backgrounded")):
                    # A background launch can hand back control before a tool-result
                    # message arrives. Drop the launch preamble but allow the reply
                    # that confirms the job is now running.
                    if end_segment():
                        yield runs.interim()
                    streamed_blocks.clear()
                    streamed_tool_edges.clear()
                    tool_round = False
                if getattr(message, "subtype", None) == "compact_boundary" and not getattr(message, "parent_tool_use_id", None):
                    if self.pending_compaction and self.pending_compaction[1]["tokens_after"] is None:
                        self.pending_compaction = None  # a newer compaction happened before any measurement
                    post_compaction = self._compaction_notice(message)
                    self.cli_compactions.append(post_compaction)
                    turn_compactions.append(post_compaction)
                    last_main_request = None
                    if end_segment():
                        yield runs.interim()
                if isinstance(message, StreamEvent):
                    if message.parent_tool_use_id:
                        continue
                    event = message.event
                    if event.get("type") == "message_start":
                        start = event.get("message") or {}
                        if start.get("id"):
                            last_main_request = start["id"]
                            self.context_model = start.get("model") or self.context_model
                            if start.get("usage"):
                                requests[last_main_request] = {**requests.get(last_main_request, {}), **start["usage"]}
                                measure_after(requests[last_main_request])
                        streamed_blocks = {}
                        streamed_tool_edges.clear()
                        drafting = {}
                        if tool_round and end_segment():
                            yield runs.interim()
                        tool_round = False
                    elif event.get("type") == "message_delta":
                        if last_main_request in requests:
                            requests[last_main_request].update(event.get("usage") or {})
                        if (event.get("delta") or {}).get("stop_reason") == "tool_use":
                            tool_round = used_tools = True
                            if end_segment():
                                yield runs.interim()
                    elif event.get("type") == "content_block_start":
                        # A make or a board the model is about to write (Makes unit C): its arguments are passed on
                        # piece by piece so the Makes pane fills while it writes (core/make_drafts.py). Other tools' are not.
                        block = event.get("content_block") or {}
                        block_type = block.get("type") or ""
                        if block_type in ("tool_use", "server_tool_use"):
                            streamed_tool_edges.add(("start", block.get("id")))
                            tool_round = used_tools = True
                            if end_segment():
                                yield runs.interim()
                        elif block_type.endswith("_tool_result") and block.get("tool_use_id"):
                            streamed_tool_edges.add(("finish", block["tool_use_id"]))
                            if tool_round and end_segment():
                                yield runs.interim()
                            tool_round = False
                        if block.get("type") == "tool_use" and block.get("id") and make_drafts.wanted(block.get("name")):
                            drafting[event.get("index", 0)] = (block["id"], block["name"])
                            yield runs.tool_input(block["id"], block["name"], "")
                    elif event.get("type") == "content_block_delta" and event.get("delta", {}).get("type") == "input_json_delta":
                        call = drafting.get(event.get("index", 0))
                        if call and event["delta"].get("partial_json"):
                            yield runs.tool_input(*call, event["delta"]["partial_json"])
                    elif event.get("type") == "content_block_delta" and event.get("delta", {}).get("type") == "text_delta":
                        chunk = event["delta"].get("text", "")
                        index = event.get("index", 0)
                        if chunk:
                            if index not in streamed_blocks and has_text:
                                yield runs.text("\n\n")
                            streamed_blocks[index] = streamed_blocks.get(index, "") + chunk
                            has_text = True
                            yield runs.text(chunk)
                main_message = not getattr(message, "parent_tool_use_id", None)
                self._app_results.saw(message)
                for block in getattr(message, "content", ()) or ():
                    block_type = type(block).__name__
                    if isinstance(block, TextBlock) and isinstance(message, AssistantMessage) and main_message:
                        if block.text and block.text not in streamed_blocks.values():
                            if has_text:
                                yield runs.text("\n\n")
                            has_text = True
                            yield runs.text(block.text)
                    elif block_type in ("ToolUseBlock", "ServerToolUseBlock"):
                        block_id = getattr(block, "id", None)
                        if main_message and ("start", block_id) not in streamed_tool_edges:
                            tool_round = used_tools = True
                            if end_segment():
                                yield runs.interim()
                        name = getattr(block, "name", "") or ""
                        tool_input = getattr(block, "input", {}) or {}
                        if block_id and block_id not in open_tools:
                            open_tools.add(block_id)
                            declared = _declared_tool_seconds(name, tool_input)
                            if declared:
                                window = _tool_window(declared)
                                tool_limits[block_id] = [window, time.monotonic() + window]
                            self._app_results.started(block_id, name, tool_input)
                            yield runs.tool_started(block_id, name, tool_input)
                    elif block_type in ("ToolResultBlock", "ServerToolResultBlock"):
                        tool_use_id = getattr(block, "tool_use_id", None)
                        if main_message and tool_round and ("finish", tool_use_id) not in streamed_tool_edges:
                            if end_segment():
                                yield runs.interim()
                            tool_round = False
                            if isinstance(message, UserMessage):
                                streamed_blocks.clear()
                                streamed_tool_edges.clear()
                        tool_limits.pop(tool_use_id, None)
                        if tool_use_id in open_tools:
                            open_tools.discard(tool_use_id)
                            self._app_results.finished(tool_use_id, block, message)
                            yield runs.tool_finished(tool_use_id, not getattr(block, "is_error", False),
                                                     getattr(block, "content", ""))
                if isinstance(message, AssistantMessage) and not getattr(message, 'parent_tool_use_id', None):
                    answered_by = getattr(message, "model", None) or answered_by
                if isinstance(message, AssistantMessage) and getattr(message, "message_id", None):
                    ident = message.message_id
                    if getattr(message, "usage", None):
                        merged = {**requests.get(ident, {}), **message.usage}
                        old_output = requests.get(ident, {}).get("output_tokens")
                        if isinstance(old_output, int) and old_output > (merged.get("output_tokens") or 0):
                            merged["output_tokens"] = old_output
                        requests[ident] = merged
                    if not getattr(message, "parent_tool_use_id", None):
                        last_main_request = ident
                        self.context_model = message.model
                        measure_after(requests.get(ident))
                if isinstance(message, AssistantMessage) and main_message and message.stop_reason == "tool_use":
                    tool_round = used_tools = True
                    if end_segment():
                        yield runs.interim()
                if type(message).__name__ == "RateLimitEvent":
                    quota = runs.claude_quota(message)
                    if quota:
                        rejected = quota["status"] == "rejected"
                        yield runs.event(runs.EventKind.QUOTA, **quota)
                if isinstance(message, ResultMessage):
                    self.last_usage = requests.get(last_main_request)
                    measured = runs.total(runs.normalize_usage(raw) for raw in requests.values())
                    reported = runs.normalize_usage(message.usage)
                    billed = self._result_model_usage(message)
                    # No per-request usage seen (an SDK that sends none): the result's own total is the reply's
                    # usage, as it always was, marked partial since no request confirmed it; it is a sum over
                    # calls, so it never becomes a context reading.
                    complete = same_usage(measured, reported)
                    self.last_turn_usage = measured or reported
                    if turn_compactions:
                        # The summary calls can be absent from both the stream and ResultMessage.usage.
                        # Replace the measured sum with the reconciled billing delta, never add the full delta.
                        complete = (billed is not None and usage_covers(billed, measured)
                                    and usage_covers(billed, reported)
                                    and not same_usage(billed, measured))
                        if complete:
                            count = measured.requests if measured else 0
                            self.last_turn_usage = replace(billed, requests=count + len(turn_compactions))
                        elif reported is not None and usage_covers(reported, measured) and not same_usage(measured, reported):
                            self.last_turn_usage = reported
                    self.cli_session_id = message.session_id or self.cli_session_id
                    if message.is_error:
                        # The result text says why. It is kept in the error only for a prompt that
                        # did not fit, so the chat can tell the person to compact (chat_service.user_error_message);
                        # a limit is named in words of our own.
                        why = message.result if isinstance(message.result, str) else ""
                        raise RuntimeError("Claude Code reported an unsuccessful turn"
                                           + (f": {why[:300]}" if runs.error_class(why) == "overflow" else
                                              f": {limit}" if (limit := _limit_words(why, message.api_error_status, rejected)) else ""))
                    if tool_round and end_segment():
                        yield runs.interim()
                    elif not has_text and not used_tools and message.result:
                        yield runs.text(message.result)
                    usage = runs.usage_event(self.last_turn_usage, answered_by)
                    if usage:
                        yield usage
                    yield runs.result(complete, cli_session_id=self.cli_session_id)
                    await self._read_context_report()
                    break
        finally:
            if pending_next is not None:
                pending_next.cancel()
                await asyncio.gather(pending_next, return_exceptions=True)

    async def _read_context_report(self):
        """Ask Claude Code for its own context breakdown (the Agent SDK's get_context_usage, what /context shows),
        right after a turn. Best effort: it never fails or holds up a reply for long; unread, there is simply no
        breakdown and the chat shows its total (core/context_report.py)."""
        from core import context_report
        self.context_report = None
        client = self._client
        if client is None or not hasattr(client, "get_context_usage"):
            return
        try:
            self.context_report = context_report.claude_report(
                await asyncio.wait_for(client.get_context_usage(), CONTEXT_REPORT_SECONDS))
        except Exception:
            logger.info("Claude Code gave no context breakdown for chat %s", self.session_id, exc_info=True)

    def _result_model_usage(self, message):
        from core.provider_usage import claude_model_delta, claude_model_snapshot

        current = claude_model_snapshot(message.model_usage)
        session = message.session_id or self._model_usage_session
        previous = self._model_usage_snapshot
        if self._model_usage_session and session != self._model_usage_session:
            previous = None
        self._model_usage_session = session
        # Some error/local results carry an empty placeholder instead of the running counters.
        self._model_usage_snapshot = current if current or not previous else None
        return claude_model_delta(previous, current)

    async def compact(self):
        """Claude Code's own compaction of the resumed session, between turns: the Agent SDK's `/compact` slash
        command, answered by a compact_boundary system message and a result. Returns (notice, usage of the call).
        Raises when Claude Code does not confirm it, so nothing is recorded for a compaction that did not happen."""
        from core.provider_usage import usage_covers

        await self.settle_background()
        if self._client is None:
            raise RuntimeError("Claude Code is not connected")
        await self._client.query("/compact")
        notice = usage = None
        async for message in self._client.receive_response():
            self._observe(message)      # a background helper goes on meanwhile
            if getattr(message, "subtype", None) == "compact_boundary" and not getattr(message, "parent_tool_use_id", None):
                notice = self._compaction_notice(message)
            if isinstance(message, ResultMessage):
                self.cli_session_id = message.session_id or self.cli_session_id
                billed = self._result_model_usage(message)
                if message.is_error:
                    raise RuntimeError("Claude Code could not compact the session")
                usage = runs.normalize_usage(message.usage)
                if usage is not None and not usage.total_tokens:
                    usage = None
                if billed is not None and usage_covers(billed, usage):
                    usage = billed
                break
        if notice is None:
            raise RuntimeError("Claude Code did not confirm the compaction")
        if self.compact_handler and hasattr(self._client, "receive_messages"):
            self._idle = asyncio.create_task(self._between_turns())
        return notice, usage

    @staticmethod
    def _compaction_notice(message):
        meta = (getattr(message, "data", None) or {}).get("compact_metadata") or {}
        # post_tokens from Claude Code measures messages only, omitting the fixed prompt and tools.
        return {"trigger": meta.get("trigger"), "pre_tokens": meta.get("pre_tokens"), "tokens_after": None}

    def _revoke_proxy(self) -> None:
        if self._proxy_token:
            tool_access.end_proxy(self._proxy_token)
            self._proxy_token = None

    async def disconnect(self) -> None:
        self._revoke_proxy()
        if getattr(self, "_app_results", None) is not None:
            self._app_results.unanswered()
        if self._idle and self._idle is not asyncio.current_task():
            self._idle.cancel()
        await self.settle_background()
        self._pending_followups.clear()
        self._pending_notifications.clear()
        self._known_background.clear()
        self._background.clear()
        self._forget_helpers()
        self._outside_reports.clear()
        self._reports_in_turn.clear()
        chat_tasks.end_source(self.session_id, 'claude', 'The Claude Code session closed')
        if self._client is not None:
            await self._client.disconnect()
            self._client = None
