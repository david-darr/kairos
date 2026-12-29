"""Channel-agnostic turn handler for a session pinned to the `codex_cli`
model endpoint kind (core/model_endpoints.py) — same connect()/run_turn()/
run_turn_stream()/disconnect() shape as core/brain.py's Brain, so
services/chat_service.py can pick either implementation per session without
its own call sites caring which one they're talking to.

Unlike Brain (a long-lived Claude Agent SDK connection kept open across
turns), `codex exec` is a one-shot-per-invocation CLI: every turn spawns a
fresh `codex` process that exits when the turn is done. Continuity across
turns comes from Codex's own server-side thread history, resumed by id
(`codex exec resume <thread_id>`) rather than anything held in this Python
process — verified live before writing this: resuming the *original*
thread_id on every later turn (not whatever id that resume call itself
re-emits in its own thread.started event) correctly recalls earlier
context. The thread_id is persisted onto the session record
(session_manager.set_codex_thread_id), not just held in memory, so this
survives an app restart. The Claude path now does the same with the Claude
Agent SDK's own `resume` option (session_manager.set_claude_session); this
note used to say that SDK had no resume-by-id, which stopped being true, and
the whole-transcript replay that claim justified cost a full prompt-cache
miss on every reconnect.

Verified live, not guessed:
- `codex exec --json` / `codex exec resume <id> --json` emit clean JSONL
  events on stdout (thread.started, item.completed, turn.completed) —
  parsed directly here, no SDK needed.
- `-s read-only` hangs forever in a non-interactive context (some action
  needs an approval prompt nothing can answer headlessly). Base mode uses
  `workspace-write`; an admin chat explicitly set to Auto uses Codex's
  approve-all flag, which also removes its workspace sandbox. Existing Full
  bot runs use workspace-write. Other bot turns use the app-server broker.
- Pass `-C` before `resume` to use the chat's current folder. The resumed
  thread retains its sandbox mode.
- Passing the prompt via stdin (`-` as the positional arg) avoids all
  Windows shell-quoting concerns entirely — no argument ever needs escaping.

Tools: in ordinary chats and Full bot turns, Codex reaches Kairos's registry
(core/tool_registry.py) - by running mcp_servers/hive_mind_cli.py through its
own shell, with this turn's own token (core/tool_access.py). Brokered bot
turns call the same registry in process (core/codex_app_turn.py).
"""
import asyncio
import contextlib
import glob
import json
import logging
import os
import shutil
import signal
import sys
import tempfile
import time
import tomllib

from core import image_gen, tool_access, tool_registry, codex_questions
from core.constants import BASE_DIR, repo_code_grants
from core.codex_features import disabled_feature_args
from core.custom_tabs import USER_TABS_DIR, ensure_user_tab_dirs
from core.middleware import local_api_base
from core.session_manager import sent_text, session_manager
from core.turn_taint import carry_on, take_input_mark
from core.vault import resolve_vault_dir
from core import cli_env, projects, runs, system_prompt

# The command line Kairos's tools are invoked through (see
# core/system_prompt.py's for_codex() and mcp_servers/hive_mind_cli.py's own
# docstring for why it is not an MCP server). sys.executable is
# exactly the venv python already running this backend process — no
# separate path-guessing needed, unlike resolving the `codex` binary itself.
HIVE_MIND_CLI_PATH = os.path.join(BASE_DIR, "mcp_servers", "hive_mind_cli.py")

# Codex exec can go quiet between items during reasoning, compaction and
# provider stalls. Rollout writes distinguish work from a likely provider wait.
CODEX_WAIT_NOTICE_SECONDS = 60
CODEX_WATCH_INTERVAL_SECONDS = 5
# A live exec can spend minutes on an open provider connection without a
# stdout event or a rollout write. Cap a continuous stdout gap at 45 minutes.
CODEX_SILENT_HARD_LIMIT_SECONDS = 45 * 60
CODEX_EXIT_WAIT_SECONDS = 5

# A normal Codex command result can exceed asyncio's 64 KiB readline limit
# once it is wrapped in one JSON event. Match Claude's bounded CLI buffer.
CODEX_JSON_LINE_LIMIT_BYTES = 10 * 1024 * 1024
# How much of the CLI's stderr to carry into a failure message. Enough for
# the actual error line, short of pasting a whole stack trace into a chat.
STDERR_TAIL_CHARS = 400
STDERR_WAIT_SECONDS = 2

logger = logging.getLogger(__name__)


async def _stderr_tail(stderr_task) -> str:
    """What the CLI printed to stderr. Called only once the process has
    exited, so the read is already finished or about to be; bounded anyway,
    and never turns a failure into a second failure of its own."""
    if stderr_task is None:
        return ""
    if not stderr_task.done():
        # asyncio.wait, not wait_for: a timeout here must not cancel the
        # task, which events()' own finally block still gathers.
        await asyncio.wait([stderr_task], timeout=STDERR_WAIT_SECONDS)
    if not stderr_task.done():
        return ""
    try:
        data = stderr_task.result()
    except BaseException:
        return ""
    return (data or b"").decode("utf-8", "replace").strip()[-STDERR_TAIL_CHARS:]


def _minutes(seconds: int) -> str:
    count = max(1, round(seconds / 60))
    return f"{count} minute{'s' if count != 1 else ''}"


def _reported_suffix(failure: str | None, stderr_tail: str) -> str:
    """Codex's own words, for the end of a RuntimeError the user will read."""
    said = failure or stderr_tail
    return f" Codex said: {said}" if said else ""


def _writable_roots_override(account_id: str | None = None) -> str:
    """Add Kairos user-tab source dirs without dropping the user's Codex roots.

    Codex config overrides replace arrays. Preserve writable roots from the
    user's active config/profile before appending data/tabs, which contains
    folder-tab source and the retained legacy split source directories.
    Only this setting is read; no config content is passed to the model.
    """
    codex_home = cli_env.codex_dir(account_id)
    roots: list[str] = []
    config_path = os.path.join(codex_home, "config.toml")
    try:
        with open(config_path, "rb") as handle:
            config = tomllib.load(handle)
    except (OSError, tomllib.TOMLDecodeError):
        config = {}
    configured = (config.get("sandbox_workspace_write") or {}).get("writable_roots") or []
    if isinstance(configured, list):
        roots.extend(path for path in configured if isinstance(path, str))
    profile = config.get("profile")
    if isinstance(profile, str) and profile:
        profile_path = os.path.join(codex_home, f"{profile}.config.toml")
        try:
            with open(profile_path, "rb") as handle:
                profile_config = tomllib.load(handle)
        except (OSError, tomllib.TOMLDecodeError):
            profile_config = {}
        profile_sandbox = profile_config.get("sandbox_workspace_write") or {}
        if "writable_roots" in profile_sandbox:
            configured = profile_sandbox.get("writable_roots") or []
            roots = [path for path in configured if isinstance(path, str)] if isinstance(configured, list) else []
    for path in (USER_TABS_DIR,):
        if path not in roots:
            roots.append(path)
    return json.dumps(roots)


def _kill_group(pid: int) -> bool:
    """SIGKILL the process group `pid` leads; True when that group is gone. A process that does not lead its own
    group (one started without start_new_session) shares this backend's group, which is never signalled: only that
    process is then killed, by the caller, and the stop is not confirmed."""
    try:
        if os.getpgid(pid) != pid:
            return False
    except ProcessLookupError:
        pass  # the leader has exited; a group with its id can only be the one it led
    try:
        os.killpg(pid, getattr(signal, "SIGKILL", 9))
    except ProcessLookupError:
        return True  # nothing is left in the group
    except OSError:
        return False
    return True


async def _kill_process_tree(proc: asyncio.subprocess.Process) -> bool:
    """Kill proc and everything it spawned. True when the stop is confirmed:
    the process had already exited on its own, or taskkill reported the whole
    tree killed and the process has exited. Only the parent can be killed
    elsewhere, which does not prove its children stopped.

    `codex exec` on Windows is a process tree (node -> codex.exe -> a cua-repl
    node/node_repl pair -> codex-code-mode-host.exe), not a single process.
    Windows does not cascade-kill children when a parent dies, so a plain
    proc.kill() on timeout only kills the top node.exe and orphans the rest —
    verified live: two timed-out turns left 5-process trees still running and
    holding their thread's ~/.codex/thread-writer-locks/<id>.lock file over
    8 hours later, permanently wedging that session (every future resume on
    the same thread_id fails to acquire the lock). `taskkill /T /F` kills the
    whole tree in one call; proc.kill() is the fallback if taskkill itself is
    unavailable.

    On macOS and Linux each Codex process starts in a session of its own
    (start_new_session), so it leads a process group holding everything it
    starts; SIGKILL to that group is the same whole-tree stop (mac-plan-v2 H1,
    as core/antigravity_brain.py kill_tree does).
    """
    if proc.returncode is not None:
        return True
    tree_killed = False
    if sys.platform != "win32" and proc.pid:
        tree_killed = _kill_group(proc.pid)
    elif sys.platform == "win32" and proc.pid:
        killer = await asyncio.create_subprocess_exec(
            "taskkill", "/T", "/F", "/PID", str(proc.pid),
            stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL,
        )
        code = await killer.wait()
        tree_killed = code == 0
        if code == 128:
            # taskkill's "not found" (or a refusal it reports the same way). It is a confirmed stop only when
            # the process really did exit on its own just before taskkill ran - the case at the top of this
            # function (test_antigravity flaked on it under load). Still running means nothing was killed.
            try:
                await asyncio.wait_for(proc.wait(), 0.5)
                tree_killed = True
            except asyncio.TimeoutError:
                tree_killed = False
    if proc.returncode is None:
        proc.kill()
    await proc.wait()
    return tree_killed


def _codex_tool(item: dict) -> tuple[str, object] | None:
    """A tool-shaped `codex exec --json` item as (name, input), or None for
    messages, reasoning and plans. Item types read from codex-cli 0.155.1's
    own event enum (exec/src/lib.rs): command_execution, file_change,
    mcp_tool_call, collab_tool_call, web_search; mapped as Hermes Agent's
    agent/transports/codex_event_projector.py does (MIT, Nous Research)."""
    kind = item.get("type")
    if kind == "command_execution":
        return "shell", {"command": item.get("command") or ""}
    if kind == "file_change":
        return "apply_patch", {"changes": [{"path": c.get("path"), "kind": c.get("kind")}
                                           for c in item.get("changes") or [] if isinstance(c, dict)]}
    if kind == "mcp_tool_call":
        return f"mcp__{item.get('server') or 'mcp'}__{item.get('tool') or 'unknown'}", item.get("arguments") or {}
    if kind == "collab_tool_call":
        return item.get("tool") or "agent", {"prompt": item.get("prompt") or ""}
    if kind == "web_search":
        return "web_search", {"query": item.get("query") or ""}
    return None


def _codex_tool_outcome(item: dict) -> tuple[bool, object]:
    ok = (item.get("status") not in ("failed", "declined") and item.get("exit_code") in (None, 0)
          and not item.get("error"))
    if item.get("type") == "command_execution":
        return ok, item.get("aggregated_output") or ""
    if item.get("type") == "file_change":
        return ok, f"{len(item.get('changes') or [])} change(s), {item.get('status') or 'unknown'}"
    return ok, item.get("error") or item.get("result") or item.get("status") or ""


def _toml(value) -> str:
    """An inline TOML value for a `-c` override: strings, numbers, booleans, lists and tables."""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return str(value)
    if isinstance(value, dict):
        return "{" + ",".join(f"{json.dumps(str(key))}={_toml(item)}" for key, item in value.items()) + "}"
    if isinstance(value, (list, tuple)):
        return "[" + ",".join(_toml(item) for item in value) + "]"
    return json.dumps(str(value))


def unattended_mcp_override(account_id, allowed) -> list[str]:
    """`-c mcp_servers=...` for a Codex turn nobody watches (a plain task, a nested chat's turn; review S1,
    2026-12-02): the person's own Codex MCP servers from CODEX_HOME/config.toml are not loaded, except the ones the
    owner named on the task, as Claude's fence does (core/brain.py connector_named). Kairos's own tools are not MCP
    servers to Codex (mcp_servers/hive_mind_cli.py), so they are unaffected."""
    from core.brain import connector_named
    kept = {}
    if allowed:
        try:
            with open(os.path.join(cli_env.codex_dir(account_id), "config.toml"), "rb") as handle:
                servers = (tomllib.load(handle).get("mcp_servers") or {})
        except (OSError, tomllib.TOMLDecodeError):
            servers = {}
        kept = {name: spec for name, spec in servers.items() if isinstance(spec, dict) and connector_named(name, allowed)}
    return ["-c", "mcp_servers=" + _toml(kept)]



def _standing_rules(session_id) -> str:
    """The chat owner's standing rules and corrections (services/standing_rules.py, host feature standing_rules)."""
    from services import standing_rules
    return standing_rules.for_session(session_id) if session_id else ""


class StoppedShort(RuntimeError):
    """A resumed turn that stopped after a step that may have acted outside Kairos. Its words are the person's to read
    (services/chat_service.py user_error_message)."""

    def __init__(self, used: list[str]):
        super().__init__("This turn stopped part-way. Kairos did not run it again, because it may already have acted. It had already used: "
                         f"{', '.join(used[:5])}. Look at what it did, then send a message to go on.")


class CodexBrain:
    """One CodexBrain per conversation session. Create one, call connect()
    once (a no-op — nothing to keep open between turns), then run_turn(text)/
    run_turn_stream(text) per incoming message, and disconnect() (also a
    no-op) on shutdown."""

    # A turn nobody watches: a plain scheduled task (no chat), or a nested chat's turn no person started
    # (services/chat_family.py). Its MCP servers are fenced like Claude's (unattended_mcp_override).
    unattended_turn: bool = False
    # The connectors the owner named on a plain task (core/task_scheduler.py); none by default.
    allowed_connectors: list[str] | None = None
    # The tool token of the turn that runs now (core/tool_access.py).
    _tool_token: str | None = None

    def _mcp_fence(self) -> list[str]:
        if self.agent_id or self.agent_auto or (self.session_id and not self.unattended_turn):
            return []   # a bot keeps its own rules; a chat the person is in keeps their Codex setup
        return unattended_mcp_override(self.cli_account, self.allowed_connectors)

    def __init__(self, vault_dir: str | None = None, cwd_override: str | None = None,
                 session_id: str | None = None, model: str | None = None, is_admin: bool = False,
                 project_id: str | None = None, effort: str | None = None, agent_prompt: str = "",
                 agent_auto: bool = False, agent_id: str | None = None, read_only: bool = False,
                 integration_ids: list[str] | None = None, reply_style: bool | None = None):
        self.reply_style = reply_style
        self.cwd = cwd_override or vault_dir or resolve_vault_dir()
        # A chat with an agent (services/agent_service.py): its frozen
        # identity and notes. Codex reaches Kairos through its CLI, which has
        # no agent tools, so a Codex agent cannot write its own memory.
        self.agent_prompt = agent_prompt
        # The agent this brain works for, if any: its tools, and its inbox as
        # where a permission request goes (core/tool_access.py).
        self.agent_id = agent_id
        self.model = model
        # Reasoning effort for this session (David's ask 2026-09-15). Codex
        # has no `--effort` flag — see _build_args() for the config-override
        # route and why it's placed where it is. None sends nothing at all,
        # leaving the CLI's own configured default untouched, exactly as
        # before this option existed.
        self.effort = effort
        self.session_id = session_id
        self.is_admin = is_admin
        # Projects (David's ask 2026-09-12) — appended to the landing-zone
        # prompt below, same as core/brain.py/core/external_brain.py (see
        # core/projects.py's project_addendum()).
        self.project_id = project_id
        self.last_usage: dict | None = None
        self.last_turn_usage: runs.Usage | None = None
        self.context_window: int | None = None
        self.context_model: str | None = None
        self.context_occupancy: bool = False
        self.cli_compactions: list[dict] = []
        session = session_manager.get_session(session_id) if session_id else None
        # Forge's resumed Codex turn was observed calling tools with the
        # previous turn's revoked token. A fresh CLI thread each turn avoids
        # that reuse; the saved conversation is replayed below.
        self.forge = bool((session or {}).get("forge"))
        self.permission_mode = (session or {}).get("permission_mode", "base") if is_admin else "base"
        # An agent's own run (services/agent_service.py): agents always run in
        # Auto - nothing asks - but inside Codex's workspace sandbox (roadmap
        # phase 7, 2026-10-06, David: "go with what you recommend"; before
        # this it was approve-all with the sandbox off, his 2026-10-05 call).
        self.agent_auto = agent_auto
        # 2026-10-15: integrations stay behind the backend permission broker.
        self.integration_ids = integration_ids
        self.read_only = read_only
        # Outside content the next turn starts marked by (routines and delegated cards set it, as for Claude).
        self.pending_reference_taint = False
        self.carried_turn_taint = False   # the turn's outside-content mark, across its ask_user rounds (core/turn_taint.py)
        self.carried_looked_outside = False
        # What the last turn's outside-content marks were, or None when it did not report (a turn that does not
        # run through the broker). Background runs read it; None counts as tainted (core/task_scheduler.py).
        self.last_turn_taint_sources = None
        if read_only:
            self.permission_mode = 'base'
            self.agent_auto = False
        if self.agent_auto:
            self.permission_mode = "auto"
        # Present only once this session has completed at least one codex_cli
        # turn before — see set_codex_thread_id's caller below.
        self.thread_id: str | None = None if self.forge else (session or {}).get("codex_thread_id")
        saved = session or {}
        current_thread = self.thread_id and self.thread_id == saved.get("codex_developer_thread_id")
        self._instructions_version = saved.get("codex_instructions_version") if current_thread else None
        self._developer_computer = saved.get("codex_developer_computer") if current_thread else None
        # The current or last turn's process, and whether stopping it is
        # confirmed (see cancel()).
        self._proc: asyncio.subprocess.Process | None = None
        # Cached once found — see _rollout_progress(), the liveness check
        # that keeps a silent-but-working Codex turn from being killed.
        self._rollout_file: str | None = None
        self._rollout_thread: str | None = None
        self._thread_snapshot = None  # (thread id, its last turn.completed usage): _snapshot_fallback()
        self._rollout_start = None
        self._stop_confirmed = True
        self._cancelled = False

    # The account whose Codex sign-in this brain's turns use; None is the current account (core/cli_env.py).
    cli_account: str | None = None

    @staticmethod
    def _codex_path() -> str:
        from core.codex_cli import find_codex
        path = find_codex()
        if not path:
            raise RuntimeError(
                "Codex CLI not found on PATH. Install it with `npm install -g @openai/codex` "
                "and run `codex login`, then try again."
            )
        return path

    def _build_args(self, codex: str) -> list[str]:
        # Reasoning effort has no dedicated flag on `codex exec`; the
        # supported route is a config override. Verified live before relying
        # on it (codex-cli 0.154.0): `-c model_reasoning_effort="high"` is
        # accepted BEFORE the `resume` subcommand and exits 0, unlike -C/-s
        # which resume rejects outright — so unlike those two this can be
        # applied to resumed turns as well as fresh ones, and is inserted
        # directly after `exec` in both branches below for that reason.
        #
        # The value is TOML-parsed by codex, hence the embedded quotes. Two
        # things make that safe rather than an injection surface: this is
        # argv to create_subprocess_exec (no shell anywhere), and the value
        # itself is already constrained to one of the provider-advertised
        # effort strings by core/model_catalog.py's validate_effort() at the
        # route boundary. That validation is not belt-and-braces: `codex
        # exec --strict-config` checks unknown config KEYS but not their
        # values, confirmed live, so an unvalidated effort would pass
        # parsing and only surface later as a failed turn.
        # Apply this on fresh and resumed turns: Codex resume keeps the
        # original workspace and does not accept --add-dir.
        from core.compaction_limits import codex_args
        config_args = self._developer_args()
        compact_args = codex_args() if self.session_id else []
        ensure_user_tab_dirs()
        if self.read_only:
            # Resume inherits its original sandbox. Forge mode changes clear the
            # thread ID; approval=never denies writes instead of hanging headlessly.
            args = [codex, 'exec', *config_args, *disabled_feature_args(), *compact_args, '-c', 'approval_policy="never"',
                    '-c', 'sandbox_mode="read-only"']
            if self.effort:
                args += ['-c', f'model_reasoning_effort="{self.effort}"']
            if self.thread_id:
                args += ['-C', self.cwd, 'resume', self.thread_id, '--json', '--skip-git-repo-check']
            else:
                args += ['--json', '--skip-git-repo-check', '-s', 'read-only', '-C', self.cwd]
            if self.model:
                args += ['-m', self.model]
            return [*args, '-']
        if self.agent_auto:
            return self._agent_args(codex, config_args)
        auto = self.is_admin and self.permission_mode == "auto"
        config_args += disabled_feature_args() + compact_args + self._mcp_fence()
        if not auto:
            config_args += ["-c", f"sandbox_workspace_write.writable_roots={_writable_roots_override(self.cli_account)}"]
        if self.effort:
            config_args += ["-c", f'model_reasoning_effort="{self.effort}"']
        if self.thread_id:
            # A resumed thread keeps the folder it last ran in unless told
            # otherwise, and ignores the process's own folder. The CS-571
            # chat's thread had ended up in the backend's install folder and
            # stayed there for weeks (2026-12-05), so every resume names the
            # chat's folder. -C must come before `resume`; the sandbox mode
            # stays the thread's.
            args = [codex, "exec", *config_args, "-C", self.cwd, "resume", self.thread_id,
                    "--json", "--skip-git-repo-check"]
            if auto:
                args.append("--dangerously-bypass-approvals-and-sandbox")
        else:
            args = [codex, "exec", *config_args, "--json", "--skip-git-repo-check"]
            if auto:
                # David explicitly chose full native Codex access for an
                # admin chat's Auto mode. The CLI couples approve-all with
                # disabling its sandbox; never use this for Base/non-admin.
                args += ["-C", self.cwd, "--dangerously-bypass-approvals-and-sandbox"]
            else:
                args += ["-s", "workspace-write", "-C", self.cwd]
            # A generated file needs somewhere to be built that isn't the
            # vault (David's ask 2026-09-12 — see system_prompt.py's
            # _GENERATED_FILES_ADDENDUM), granted unconditionally: unlike
            # REPO_CODE_DIRS below this is just an output dropbox, not
            # source access, so it isn't admin-gated.
            os.makedirs(image_gen.scratch_dir(), exist_ok=True)  # inside generated files, so already writable
            if not auto:
                args += ["--add-dir", image_gen.generated_files_dir()]
            # Repo dev access mirrors core/brain.py's add_dirs=REPO_CODE_DIRS
            # for Claude — but unlike Claude (separate file tools vs. a
            # gateable Bash tool), Codex has one native tool surface whose
            # scope IS the sandbox boundary, so admin-gating the directory
            # grant itself is the only equivalent lever available: a
            # non-admin session's shell/file access stays confined to the
            # vault/workspace, same ceiling Claude's non-admin Bash-denial
            # produces by a different mechanism.
            if self.is_admin and not auto:
                for extra_dir in repo_code_grants():  # none in an installed app
                    args += ["--add-dir", extra_dir]
        if self.model:
            args += ["-m", self.model]
        args.append("-")  # read the prompt from stdin, never as an argv string
        return args

    def _agent_roots(self) -> list[str]:
        """Where an agent run may write besides its working folder (the
        vault): generated files and the agent's own folder."""
        from services.agent_service import agents_dir
        roots = [image_gen.generated_files_dir()]
        if self.agent_id:
            roots.append(os.path.join(agents_dir(), self.agent_id))
            from services import bot_memory_store
            roots.append(str(bot_memory_store.workspace(self.agent_id)))
        for root in roots:
            os.makedirs(root, exist_ok=True)
        os.makedirs(image_gen.scratch_dir(), exist_ok=True)
        return roots

    def _agent_args(self, codex: str, config_args: list[str]) -> list[str]:
        """An agent run: nothing asks (approval "never"), inside Codex's
        workspace-write sandbox. Measured live on this machine 2026-10-06
        (codex-cli 0.155.1): writes outside the writable folders are refused,
        the internet is unreachable, Kairos's own backend (its tools) still
        answers. Reads are not fenced by Codex's sandbox; with no internet,
        what an agent reads can only reach Kairos's own tools. A run is a new
        thread every time, so the sandbox is always set here, never resumed."""
        roots = self._agent_roots()
        from core.compaction_limits import codex_args
        args = [codex, "exec", *config_args, *disabled_feature_args(), *codex_args(), "-c", 'approval_policy="never"',
                "-c", f"sandbox_workspace_write.writable_roots={json.dumps(roots)}"]
        if self.effort:
            args += ["-c", f'model_reasoning_effort="{self.effort}"']
        args += ["--json", "--skip-git-repo-check", "-s", "workspace-write", "-C", self.cwd]
        if self.model:
            args += ["-m", self.model]
        args.append("-")
        return args

    async def connect(self) -> None:
        pass  # nothing to keep open — each turn is its own process

    async def run_turn(self, user_text: str) -> str:
        parts = [chunk async for chunk in self.run_turn_stream(user_text)]
        return "".join(parts).strip()

    def run_turn_stream(self, user_text: str):
        """The reply's messages: the text of events()."""
        return runs.text_only(self.events(user_text))

    async def cancel(self) -> runs.StopResult:
        """Stopping a Codex turn is killing its process tree. Closing the
        turn's events already did that (their finally); otherwise it is done
        here. Confirmed only on evidence: see _kill_process_tree."""
        self._cancelled = True
        await codex_questions.clear(self.session_id)
        proc = self._proc
        if proc is None:
            return runs.StopResult(self._stop_confirmed, "no Codex process was running")
        if proc.returncode is None:
            self._stop_confirmed = await _kill_process_tree(proc)
        if self._stop_confirmed:
            return runs.StopResult(True, "Codex's process tree was killed and its process has exited")
        return runs.StopResult(False, "Codex's process was killed, but its whole process tree could not be confirmed stopped")

    GRANT_PROVIDER = "codex"

    def _uses_tool_broker(self):
        from core import bot_policy
        from core.bot_codex_transport import uses_tool_broker
        from services import bot_grants

        if not uses_tool_broker(self.agent_id, self.GRANT_PROVIDER):
            return False
        policy = bot_policy.effective_policy(self.agent_id, self.session_id)
        run = bot_policy.run_context(self.agent_id) or {}
        return (policy.mode != "full" or run.get("access") == "read-and-draft"
                or bool(bot_grants.provider_refusal(
                    bot_grants.Scope(self.agent_id, None, self.is_admin), self.GRANT_PROVIDER)))

    async def events(self, user_text: str, stream: bool = True):
        """Keep the Kairos turn open while no Codex process is needed."""
        self.last_usage = self.last_turn_usage = self.context_window = self.context_model = None
        self.context_occupancy = False
        self.cli_compactions.clear()
        refusal = self._machine_refusal() or self._grant_refusal()
        if refusal:
            # Codex runs its own shell and file tools, which Kairos cannot judge call by call.
            yield runs.text(refusal)
            yield runs.result(False)
            return
        await codex_questions.clear(self.session_id)
        self._cancelled = False
        result = None
        try:
            if self.forge:
                self.thread_id = None
                if self.session_id and (session_manager.get_session(self.session_id) or {}).get("codex_thread_id"):
                    session_manager.set_codex_thread_id(self.session_id, None)
            prompt = user_text
            self.carried_turn_taint = self.carried_looked_outside = False
            self.last_turn_taint_sources = None
            while not self._cancelled:
                reply = []
                brokered = self._uses_tool_broker()
                turn = self._run_brokered_process if brokered else self._run_process
                async with contextlib.aclosing(turn(prompt)) as process_events:
                    async for item in process_events:
                        if item.kind == runs.EventKind.RESULT:
                            result = item
                        else:
                            if item.kind == runs.EventKind.TEXT:
                                reply.append(item.data["text"])
                            elif item.kind == runs.EventKind.INTERIM:
                                reply.clear()
                            yield item
                if self._cancelled:
                    return
                tasks = codex_questions.take(self.session_id)
                if not tasks:
                    if result:
                        yield result
                    return
                if reply:
                    yield runs.interim()
                codex_questions.next_round(self.session_id)
                messages = []
                for task in tasks:
                    outcome = await task
                    if self._cancelled:
                        return
                    if outcome.status == "answered":
                        lines = [f"- {question}: {', '.join(answer) if isinstance(answer, list) else answer}"
                                 for question, answer in outcome.answers.items()]
                        messages.append("The person answered your ask_user question:\n" + "\n".join(lines) + "\nContinue.")
                    else:
                        messages.append("Your ask_user question got no answer: " + outcome.reason)
                prompt = "\n\n".join(messages)
                if brokered:
                    # The earlier history leaves out the current message, so a later round restates it.
                    prompt = (f"{user_text}\n\n[Your previous round:]\n{''.join(reply).strip()}"
                              f"\n\n[Answers to your questions:]\n{prompt}")
        except asyncio.CancelledError:
            if not self._cancelled:
                raise
        finally:
            self.carried_turn_taint = self.carried_looked_outside = False
            await codex_questions.clear(self.session_id)

    def _machine_refusal(self):
        """Why this account may not run this CLI on this computer, or None. Its sandbox can still read the
        whole disk, so an account without machine access (core/accounts.py) cannot use it at all."""
        from core import accounts
        if accounts.has_machine_access():
            return None
        name = "Antigravity" if self.GRANT_PROVIDER == "antigravity" else "Codex"
        return f"This account can't run {name} on this computer. Ask an admin for machine access."

    def _grant_refusal(self):
        """Why this bot's tool limits cannot be held on this provider, or None (services/bot_grants.py)."""
        if not self.agent_id:
            return None
        from core import bot_policy
        from services import bot_grants
        # The grants first, then the approval level: this provider runs its own shell and file tools,
        # which cannot ask first, so a stricter level is refused before anything runs (never run as Full).
        return ((None if self._uses_tool_broker() else
                 bot_grants.provider_refusal(bot_grants.Scope(self.agent_id, None, self.is_admin), self.GRANT_PROVIDER))
                or bot_policy.provider_refusal(self.agent_id, self.session_id, self.GRANT_PROVIDER))

    def _developer_instructions(self) -> str:
        return system_prompt.for_codex(
            sys.executable, HIVE_MIND_CLI_PATH, self.is_admin,
            full_access=self.is_admin and self.permission_mode == "auto" and not self.agent_auto,
            agent=bool(self.agent_id), computer_available=bool(self.session_id or self.agent_id),
            integration_ids=self.integration_ids, read_only=self.read_only,
            agent_roots=self._agent_roots() if self.agent_auto else None, reply_style=self.reply_style,
            chat_id=self.session_id,
        ) + _standing_rules(self.session_id)

    def kairos_instructions(self) -> str:
        """What Kairos tells Codex (its developer instructions), also measured for the context readout."""
        return self._developer_instructions()

    def _developer_args(self) -> list[str]:
        # Codex 0.173 restores its developer message on resume and only
        # renders it again when building a new context window. Keep the
        # override available for compaction without adding it to stdin.
        return ["-c", "developer_instructions=" + json.dumps(self._developer_instructions(), ensure_ascii=False)]

    def _computer_guidance(self) -> str:
        return system_prompt._computer_addendum(self.is_admin, bool(self.session_id or self.agent_id))

    def _resumed_reply_guidance(self) -> str:
        # A resumed CLI thread can retain its first developer message, including
        # an older version of the default. Apply the account's current choice as
        # the person's requested style for this turn.
        guidance = system_prompt.reply_guidance(self.reply_style).strip()
        return f"\n\n[Kairos account preference for this reply: {guidance}]" if guidance else ""

    def _resumed_instructions(self) -> tuple[str, bool | None]:
        """Codex keeps its first developer message on resume. Send Kairos changes once in user input."""
        guidance = self._computer_guidance()
        computer = bool(guidance)
        disabled = "The computer tool is now turned off; do not use it."
        if self._instructions_version != system_prompt.CODEX_INSTRUCTIONS_VERSION:
            instructions = self._developer_instructions()
            if not computer:
                instructions += f"\n\n{disabled}"
            note = ("\n\n[Kairos instructions updated. Use this guidance in place of older Kairos guidance.]"
                    f"\n{instructions}\n[End of Kairos instructions]")
            return note, computer
        note = ""
        if computer != self._developer_computer:
            note = f"\n\n[Kairos settings changed: {guidance.strip() if computer else disabled}]"
        return note + self._resumed_reply_guidance(), computer if note else None

    async def _run_brokered_process(self, user_text):
        from core import codex_app_turn
        from core.compaction_limits import codex_args

        prior = session_manager.effective_messages(self.session_id, exclude_last=True)
        history = "\n\n".join(f'{m["role"]}: {sent_text(m)}' for m in prior)
        prompt = (f"{self.agent_prompt}\n\n[Earlier conversation:]\n{history}"
                  f"\n\n[Current message:]\n{user_text}")
        self.thread_id = None
        with tempfile.TemporaryDirectory(prefix="kairos-codex-bot-", ignore_cleanup_errors=True) as cwd:
            proc = await asyncio.create_subprocess_exec(
                *codex_app_turn.app_server_args(self._codex_path(), codex_args()), cwd=cwd,
                env=cli_env.env_for(self.cli_account), stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
                limit=CODEX_JSON_LINE_LIMIT_BYTES, start_new_session=os.name != "nt",  # its own group (_kill_process_tree)
            )
            self._proc = proc
            stderr_task = asyncio.create_task(proc.stderr.read())
            try:
                async with contextlib.aclosing(codex_app_turn.events(self, proc, cwd, prompt)) as events:
                    async for item in events:
                        yield item
            finally:
                stopped = await _kill_process_tree(proc)
                if self._proc is proc:
                    self._stop_confirmed = stopped
                    if stopped:
                        self._proc = None
                if not stderr_task.done():
                    stderr_task.cancel()
                await asyncio.gather(stderr_task, return_exceptions=True)

    async def _run_process(self, user_text: str):
        """One CLI invocation, shared by normal turns, answers and retries."""
        refusal = self._machine_refusal()
        if refusal:
            raise ValueError(refusal)
        codex = self._codex_path()
        if self.agent_auto:
            self.thread_id = None  # _agent_args always starts a new CLI thread
        is_fresh_thread = self.thread_id is None
        instructions_computer = None
        initial = self._rollout_progress()
        self._rollout_start = (self.thread_id, self._rollout_file, initial[0]) if initial else None
        args = self._build_args(codex)

        # Replay only on a new thread. Project material, bot context and
        # prior messages came from the user or stored data, so keep them
        # at user level instead of granting them developer authority.
        prompt = user_text
        if is_fresh_thread:
            context = projects.project_addendum(self.project_id).strip()
            if self.agent_prompt:
                context += f"\n\n{self.agent_prompt}"
            prior = session_manager.effective_messages(self.session_id, exclude_last=True)
            if prior:
                transcript = "\n\n".join(f'{m["role"]}: {sent_text(m)}' for m in prior)
                context += f"\n\n[Earlier conversation, for context:]\n{transcript}\n[End of earlier conversation]"
            if context:
                prompt = f"{context.lstrip()}\n\n[User message:]\n{user_text}"
        else:
            note, instructions_computer = self._resumed_instructions()
            prompt += note

        # This turn's own tool token (core/tool_access.py): Kairos's tools
        # are reached by mcp_servers/hive_mind_cli.py posting to this backend,
        # which decides from the token alone which chat is asking and whether
        # it is an admin's. JARVIS_API_BASE says where the backend is: the
        # port its local listener actually serves on (core/middleware.py's
        # local_api_base), because a global default once sent the calls to
        # whatever was on 8420. The token is revoked when the turn ends.
        tool_token = tool_access.issue(self.session_id, self.is_admin, self.agent_id, self.model,
                                       integration_ids=self.integration_ids, read_only=self.read_only)
        self._tool_token = tool_token
        taint = tool_access.resolve(tool_token).turn_taint
        take_input_mark(self, taint)
        env = cli_env.env_for(self.cli_account, {**os.environ, "JARVIS_TOOL_TOKEN": tool_token,
                                                 "JARVIS_API_BASE": local_api_base(),
                                                 "JARVIS_TOOLS_OF_BOT": tool_registry.names_of_bot(
                                                     tool_registry.CODEX, self.is_admin, self.session_id, self.agent_id)})

        try:
            # The turn's folder comes from -C (see _build_args); starting the
            # process there as well keeps anything relative in step with it.
            proc = await asyncio.create_subprocess_exec(
                *args,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                env=env,
                cwd=self.cwd if os.path.isdir(self.cwd) else None,
                limit=CODEX_JSON_LINE_LIMIT_BYTES,
                start_new_session=os.name != "nt",  # its own process group, ended whole by _kill_process_tree
            )
        except BaseException:
            tool_access.revoke(tool_token)
            raise
        self._proc = proc
        stderr_task = asyncio.create_task(proc.stderr.read())
        try:
            if self._cancelled:
                return
            proc.stdin.write(prompt.encode("utf-8"))
            proc.stdin.write_eof()
            async for item in self._consume_process(proc, stderr_task, is_fresh_thread, user_text, instructions_computer):
                yield item
        finally:
            from core import chat_tasks
            chat_tasks.end_source(self.session_id, 'codex', 'Ended with the Codex turn')
            carry_on(self, taint)
            tool_access.revoke(tool_token)
            stopped = await _kill_process_tree(proc)
            # A self-healing retry (see _consume_process) ran its own process
            # and recorded its own stop; this older one must not overwrite it.
            if self._proc is proc:
                self._stop_confirmed = stopped
                if stopped:
                    self._proc = None
            if not stderr_task.done():
                stderr_task.cancel()
            await asyncio.gather(stderr_task, return_exceptions=True)

    def _rollout_progress(self) -> tuple[int, float] | None:
        """(size, mtime) of this thread's Codex rollout file, or None if it
        cannot be found. Codex appends to that file continuously — every
        reasoning item, tool call and token count — while stdout can stay
        silent for minutes at a time, so its growth is the honest answer to
        "is this process still working?". A resumed thread keeps appending
        to the rollout its first turn created, which is why this matches on
        the thread id rather than on today's date.

        None means "cannot tell". Ephemeral brokered bot turns have no rollout."""
        if not self.thread_id:
            return None
        if self._rollout_thread != self.thread_id:
            # A file found for another thread is not this one's; a file set before any thread was seen is kept.
            if self._rollout_thread is not None:
                self._rollout_file = None
            self._rollout_thread = self.thread_id
        if self._rollout_file is None:
            home = cli_env.codex_dir(self.cli_account)
            found = glob.glob(os.path.join(home, "sessions", "*", "*", "*",
                                           f"rollout-*-{self.thread_id}.jsonl"))
            if not found:
                return None
            try:
                self._rollout_file = max(found, key=os.path.getmtime)
            except OSError:
                return None
        try:
            stat = os.stat(self._rollout_file)
        except OSError:
            return None
        return stat.st_size, stat.st_mtime

    async def _process_output(self, proc, provider_pending):
        """Yield stdout and transient wait notices while the CLI is alive."""
        from core import permissions
        surface = f"chat:{self.session_id}" if self.session_id else permissions.resolve_surface("none")
        noticed = False
        rollout = None
        while True:
            last_progress = time.monotonic()
            deadline = last_progress + CODEX_SILENT_HARD_LIMIT_SECONDS
            paused = False
            read = asyncio.create_task(proc.stdout.readline())
            try:
                while not read.done():
                    interval = min(CODEX_WATCH_INTERVAL_SECONDS, max(0, deadline - time.monotonic()))
                    done, _ = await asyncio.wait({read}, timeout=interval)
                    if done:
                        break
                    # A child can inherit stdout and keep it open after Codex exits.
                    if proc.returncode is not None:
                        return
                    now = time.monotonic()
                    waiting = surface != "none" and permissions.waiting(surface)
                    if waiting or paused:
                        last_progress = now
                        deadline = now + CODEX_SILENT_HARD_LIMIT_SECONDS
                    paused = waiting
                    if now >= deadline:
                        raise RuntimeError(
                            f"Codex produced no output for {_minutes(CODEX_SILENT_HARD_LIMIT_SECONDS)} "
                            "and was stopped.")
                    latest = self._rollout_progress()
                    if latest is not None and latest != rollout:
                        last_progress = now
                    rollout = latest
                    show_wait = (not waiting and provider_pending()
                                 and now - last_progress >= CODEX_WAIT_NOTICE_SECONDS)
                    if show_wait != noticed:
                        noticed = show_wait
                        yield runs.event(runs.EventKind.PROVIDER_WAIT, waiting=noticed)
                line = read.result()
            finally:
                if not read.done():
                    read.cancel()
                    await asyncio.gather(read, return_exceptions=True)
            if noticed:
                noticed = False
                yield runs.event(runs.EventKind.PROVIDER_WAIT, waiting=False)
            if not line:
                return
            yield line

    async def _consume_process(self, proc, stderr_task, is_fresh_thread, user_text, instructions_computer=None):
        try:
            async for item in self._consume_process_events(proc, stderr_task, is_fresh_thread, user_text,
                                                           instructions_computer):
                yield item
        finally:
            from core import chat_tasks
            chat_tasks.end_source(self.session_id, 'codex', 'Ended with the Codex turn')

    async def _consume_process_events(self, proc, stderr_task, is_fresh_thread, user_text, instructions_computer):
        has_text = final_answer = False
        completed = False
        failure = None
        snapshot = None
        open_tools: set[str] = set()
        turn_started = False
        steps: list = []
        async with contextlib.aclosing(
            self._process_output(proc, lambda: turn_started and not open_tools)
        ) as output:
            async for line in output:
                if isinstance(line, runs.RunEvent):
                    yield line
                    continue
                try:
                    event = json.loads(line)
                except json.JSONDecodeError:
                    continue  # codex occasionally logs non-JSON noise lines; ignore rather than fail the turn

                etype = event.get("type")
                if instructions_computer is not None and etype in ("turn.started", "turn.completed"):
                    # The CLI accepted the input. A launch failure leaves the refresh pending.
                    self._instructions_version = system_prompt.CODEX_INSTRUCTIONS_VERSION
                    self._developer_computer = instructions_computer
                    if self.session_id and self.thread_id and not self.forge:
                        session_manager.note_codex_instructions(self.session_id, self.thread_id,
                                                                self._instructions_version, instructions_computer)
                    instructions_computer = None
                if self.session_id and etype in ('item.started', 'item.updated', 'item.completed'):
                    from core import chat_tasks
                    chat_tasks.codex_item(self.session_id, event.get('item') or {}, etype)
                if etype == "thread.started" and self.thread_id is None:
                    self.thread_id = event["thread_id"]
                    self._instructions_version = system_prompt.CODEX_INSTRUCTIONS_VERSION
                    self._developer_computer = bool(self._computer_guidance())
                    if self.session_id and not self.forge:
                        session_manager.set_codex_thread_id(self.session_id, self.thread_id,
                                                            instructions_version=self._instructions_version,
                                                            computer=self._developer_computer)
                elif etype == "turn.started":
                    turn_started = True
                elif etype == "item.completed" and event.get("item", {}).get("type") == "agent_message":
                    item = event["item"]
                    commentary = item.get("phase") == "commentary"
                    if item.get("text") and not (commentary and final_answer):
                        if has_text:
                            yield runs.text("\n\n")
                        yield runs.text(item["text"])
                        has_text = not commentary
                        final_answer = item.get("phase") == "final_answer"
                        if commentary:
                            yield runs.interim()
                elif etype in ("item.started", "item.completed") and _codex_tool(event.get("item") or {}):
                    item = event["item"]
                    tool_access.own_tool_ran(self._tool_token, *_codex_tool(item))
                    item_id = str(item.get("id") or "")
                    if item_id not in open_tools:
                        if has_text:
                            yield runs.interim()
                        has_text = final_answer = False
                        open_tools.add(item_id)
                        steps.append(_codex_tool(item))
                        yield runs.tool_started(item_id, *_codex_tool(item))
                    if etype == "item.completed":
                        open_tools.discard(item_id)
                        yield runs.tool_finished(item_id, *_codex_tool_outcome(item))
                elif etype == "turn.completed":
                    turn_started = False
                    completed = True
                    snapshot = event.get("usage")
                elif etype in ("error", "turn.failed"):
                    if etype == "turn.failed":
                        turn_started = False
                    failure = event.get("message") or (event.get("error") or {}).get("message") or "Codex could not complete this turn"
                    logger.error("codex (chat %s) reported %s: %s", self.session_id, etype, failure)

        try:
            rc = await asyncio.wait_for(proc.wait(), CODEX_EXIT_WAIT_SECONDS)
        except asyncio.TimeoutError:
            # A turn Codex already reported complete keeps its reply; the caller reaps the process tree.
            if not completed or failure:
                raise RuntimeError("Codex closed its output but did not exit.") from None
            logger.warning("codex (chat %s) finished its turn but had not exited after %ss",
                           self.session_id, CODEX_EXIT_WAIT_SECONDS)
            rc = 0
        stderr_tail = await _stderr_tail(stderr_task)
        if failure or rc != 0 or not completed:
            await codex_questions.clear(self.session_id, reset_rounds=False)
            # Every one of these used to be reported as a fixed sentence with
            # the CLI's own words thrown away, so a failing Codex chat left
            # nothing in the logs to diagnose it with — found live
            # 2026-10-12, when four failed turns produced zero log lines
            # mentioning Codex at all.
            logger.error("codex (chat %s) turn failed: exit %s, completed=%s, reported=%r, stderr=%r",
                         self.session_id, rc, completed, failure, stderr_tail)
        limit = runs.limit_kind(failure)
        if limit:
            # A fresh thread cannot repair an account limit. Surface it so
            # Chat can offer an explicit different model instead.
            raise RuntimeError("Codex reached its usage limit" if limit == "usage" else "Codex rate limited this turn")
        if rc != 0:
            # Self-heal any failed resume — not just the "no rollout found"
            # case (a persisted thread_id archived/deleted/pruned on the
            # codex side), but also a thread wedged by a lock a prior killed
            # process never released (see _kill_process_tree's docstring):
            # that failure mode's stderr text isn't guaranteed to be stable,
            # and a permanently-stuck session is strictly worse than losing
            # thread continuity once. Without this, every future turn in
            # this session would keep resuming the same broken id and fail
            # the same way forever. Only fires when this was actually a
            # resume attempt, so a genuinely fresh thread that fails for
            # some other reason isn't retried into a loop. Nor is a turn that
            # did more than look (F176): it had resumed, and a second time it
            # could post, send or change the same thing twice. The next message
            # starts a fresh thread.
            if not is_fresh_thread:
                self.thread_id = None
                if self.session_id:
                    session_manager.set_codex_thread_id(self.session_id, None)
                if self._cancelled:
                    return
                from services.task_recovery import used_beyond
                used = used_beyond(steps)
                if used:
                    raise StoppedShort(used)
                async with contextlib.aclosing(self._run_process(user_text)) as retry:
                    async for item in retry:
                        yield item
                return
            raise RuntimeError(f"Codex exited with an error (code {rc})."
                               + _reported_suffix(failure, stderr_tail))
        if failure or not completed:
            raise RuntimeError("Codex did not report a successful turn."
                               + (_reported_suffix(failure, stderr_tail)
                                  or " Check the selected model and CLI connection."))
        await asyncio.to_thread(self._read_turn_usage, is_fresh_thread)
        self._snapshot_fallback(snapshot, is_fresh_thread)
        usage = runs.usage_event(self.last_turn_usage)
        if usage:
            yield usage
        yield runs.result(usage is not None, thread_id=self.thread_id)

    def _snapshot_fallback(self, snapshot, fresh):
        """turn.completed's usage is the thread's running total, not this turn's. Without the rollout's per-turn
        records it still gives the turn: whole on a thread this process started, else the difference from this
        thread's previous snapshot when every counter grew. Never a context reading (a sum, not one request)."""
        previous, self._thread_snapshot = self._thread_snapshot, None
        keys = ("input_tokens", "cached_input_tokens", "output_tokens")
        if not isinstance(snapshot, dict) or not all(type(snapshot.get(k, 0)) is int for k in keys):
            return
        self._thread_snapshot = (self.thread_id, snapshot)
        if self.last_turn_usage is not None:
            return
        if fresh:
            turn = snapshot
        elif previous and previous[0] == self.thread_id and all(
                snapshot.get(k, 0) >= previous[1].get(k, 0) for k in keys):
            turn = {k: snapshot.get(k, 0) - previous[1].get(k, 0) for k in keys if k in snapshot}
        else:
            return
        self.last_turn_usage = runs.normalize_usage(
            {**turn, "total_tokens": turn.get("input_tokens", 0) + turn.get("output_tokens", 0)})

    def _read_turn_usage(self, fresh):
        from pathlib import Path
        from core.provider_usage import codex_occupancy, codex_requests, codex_total, codex_window, rollout_events

        self.last_usage = self.last_turn_usage = self.context_window = None
        progress = self._rollout_progress()
        if not progress:
            return
        start = self._rollout_start
        if not fresh and (not start or start[:2] != (self.thread_id, self._rollout_file) or start[2] > progress[0]):
            return
        pending = None
        records = []

        def track():
            nonlocal pending
            for event in rollout_events(Path(self._rollout_file), 0 if fresh else start[2]):
                payload = event.get("payload") or {}
                if not isinstance(payload, dict):
                    continue
                self.context_window = codex_window(event) or self.context_window
                if event.get("type") == "turn_context":
                    self.context_model = payload.get("model") or self.context_model
                elif event.get("type") == "compacted":
                    from core.token_usage import extract_context_tokens
                    pending = {"by": "Codex", "trigger": "auto", "pre_tokens": extract_context_tokens(self.last_usage)}
                    self.cli_compactions.append(pending)
                    self.last_usage = None
                elif event.get("type") == "token_usage_record":
                    yield event
                elif event.get("type") == "event_msg" and payload.get("type") == "token_count":
                    raw = (payload.get("info") or {}).get("last_token_usage") or {}
                    occupancy = codex_occupancy(raw)
                    if pending is not None and occupancy is not None:
                        pending.update(post_tokens=occupancy, post_tokens_estimated=True)
                        pending = None
                        self.last_usage = {"input_tokens": occupancy}
                        self.context_occupancy = True

        for record in codex_requests(track(), self.thread_id):
            records.append(record)
            self.last_usage = record["usage"]
            self.context_occupancy = False
            if pending is not None:
                pending["post_tokens"] = self.last_usage["input_tokens"]
                pending = None
        self.last_turn_usage = codex_total(records)

    async def disconnect(self) -> None:
        from core import rea_bridge
        await rea_bridge.close(self.session_id)
