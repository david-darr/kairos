"""Per-turn tool tokens for Codex (roadmap phase 2, 2026-10-05; spec: the
vault note "Tool Registry - Phase 2 (Build Spec)").

Codex reaches JARVIS's tools by running mcp_servers/hive_mind_cli.py, which
posts to POST /api/tools/{name} (routes/tool_routes.py). Each Codex turn gets
its own token here, bound to that turn's chat: the session, whether the chat
is an admin's, the agent it belongs to, the model. The route trusts nothing
the model sends about who it is - only the token - and the token dies with
the turn (core/codex_brain.py revokes it in a finally) or after an hour.

This replaced two older credentials: the process-wide internal token, which
every Codex process held whoever was chatting, and a separate Google-only
chat token.
"""
import asyncio
import dataclasses
import secrets
import re
import shutil
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

from core.constants import DATA_DIR
from core.turn_taint import TurnTaint

TOKEN_LIFETIME_SECONDS = 3600
SCREEN_ROOT = None  # override (tests); else the current account's computer/screens folder


def screen_root() -> Path:
    from core import accounts
    return Path(SCREEN_ROOT or accounts.path("computer", "screens"))


SCREEN_MAX_AGE_SECONDS = 86400


@dataclass(frozen=True)
class Grant:
    session_id: Optional[str]
    is_admin: bool
    agent_id: Optional[str]
    model: Optional[str]
    expires_at: float
    # One per turn, so reading untrusted content earlier in the turn makes
    # later sensitive tools ask, as in the other brains (core/turn_taint.py).
    turn_taint: TurnTaint
    screenshot_dir: str | None = None
    # The command line's own tool that opens a saved picture (routes/tool_routes.py says it): Codex's, or Antigravity's.
    opens_pictures_with: str = field(default="view_image", kw_only=True)
    assignment_run_id: str | None = None
    source_card_id: str | None = None
    # 2026-10-15: one scoped MCP catalog per turn, discarded with its grant.
    integration_ids: tuple[str, ...] | None = None
    read_only: bool = False
    owner_user: str | None = None
    # The account whose data the turn's tool calls read and write (core/accounts.py): the one the turn ran
    # in when it was issued. core/middleware.py sets it for each call carrying this token.
    account: str | None = None
    # The plain task this turn runs for (core/task_scope.py): its asks wait in the owner's Inbox.
    task_id: str | None = None
    # Whether the person started the job this turn belongs to (core/job_origin.py): the command line's calls come back as
    # web requests of their own, which cannot know.
    by_hand: bool | str | None = None
    mcp_catalog: dict = field(default_factory=dict, compare=False)
    mcp_lock: asyncio.Lock = field(default_factory=asyncio.Lock, compare=False)


CATALOG = "MCP tool catalog"


@dataclass
class ProxyTaint(TurnTaint):
    """The record a Claude bot's connector proxy is judged with. The proxy outlives a turn and its tokens; `turn` is the record of
    the turn the bot is in (core/brain.py), so what that turn read by any other way counts for a connector call too."""
    turn: TurnTaint | None = None
    borrowed: set = field(default_factory=set)   # sources that only `turn` has said
    earlier: set = field(default_factory=set)    # sources left by turns before this one

    def mark(self, source: str) -> None:
        super().mark(source)
        self.borrowed.discard(source)
        self.earlier.discard(source)

    def look(self) -> "ProxyTaint":
        """Before each call: what the turn has read by now."""
        if self.turn is not None and self.turn.tainted:
            self.tainted = True
            for source in self.turn.sources:
                self.earlier.discard(source)
                if source not in self.sources:
                    self.sources.append(source)
                    self.borrowed.add(source)
            for ident, people in self.turn.conversations.items():
                self.conversations.setdefault(ident, set()).update(people)
        return self

    def _keep(self, sources) -> None:
        self.sources[:] = sources
        self.tainted = bool(self.sources)

    def start_turn(self) -> None:
        self.failed_reads.clear()
        self.read_ranges.clear()
        self._keep([s for s in self.sources if s not in self.borrowed])
        self.borrowed.clear()
        self.earlier = set(self.sources)

    def renewed(self) -> "ProxyTaint":
        """A new token forgets what earlier turns left, never what this turn read."""
        self.look()
        self._keep([s for s in self.sources if s not in self.earlier and s != CATALOG])
        self.earlier.clear()
        return self


_grants: dict[str, Grant] = {}
_proxies: dict[str, ProxyTaint] = {}   # by a proxy's first token, which core/brain.py holds; its tokens are renewed

# The web tools a command line brings itself: Codex's, then Antigravity's.
OWN_WEB_TOOLS = frozenset({"web_search", "search_web", "read_url_content"})


def _looks_outside(name) -> bool:
    """The web, a browser page or a connected server's tool. Codex's stream names the last mcp__server__tool (codex_brain.py
    _codex_tool); Antigravity's program holds two names for it, call_mcp_tool and mcp_server_tool (agy, 2026-12-23), and which one
    its stream says has not been recorded, so either counts."""
    name = str(name)
    if name.startswith("mcp__hive_mind__"):
        return False
    return name in OWN_WEB_TOOLS or name == "call_mcp_tool" or name.startswith(("mcp_", "browser_"))


def issue(session_id: Optional[str], is_admin: bool, agent_id: Optional[str] = None,
          model: Optional[str] = None, integration_ids=None, read_only: bool = False,
          opens_pictures_with: str = "view_image") -> str:
    from core import job_origin, runs, task_scope
    from services.agent_service import agent_service
    context = runs.current_for(session_id)
    active = agent_service._current.get() or {}
    now = time.time()
    for stale in [t for t, g in _grants.items() if g.expires_at < now]:
        revoke(stale)
    token = secrets.token_urlsafe(32)
    folder = str(screen_root() / secrets.token_hex(8))
    _grants[token] = Grant(session_id, bool(is_admin), agent_id, model, now + TOKEN_LIFETIME_SECONDS,
                           TurnTaint(partial=True, session_id=session_id), folder, context.run_id if context else None, active.get("card_id"),
                           tuple(integration_ids) if integration_ids is not None else None, read_only,
                           owner_user=task_scope.current_owner(agent_id), account=_turn_account(),
                           task_id=task_scope.current_task_id(), by_hand=job_origin.now(),
                           opens_pictures_with=opens_pictures_with)
    return token


def new_turn(token) -> None:
    """A long-lived proxy grant starts a new turn: reads that failed in the last one may run again (2.4.0 Token §4)."""
    record = _record(token)
    if isinstance(record, ProxyTaint):
        record.start_turn()
    elif record is not None:
        record.failed_reads.clear()
        record.read_ranges.clear()


def _record(token) -> Optional[TurnTaint]:
    grant = _grants.get(token) if token else None
    return grant.turn_taint if grant is not None else _proxies.get(token)


def own_tool_ran(token, name, given=None) -> None:
    """A command line's own tool starts or has ended: what this turn failed to read may be there now (core/repeat_reads.py)."""
    record = _record(token)
    if record is not None:
        from core import repeat_reads
        repeat_reads.own_tool_ran(record, name, given)
        if _looks_outside(name):
            record.looked_outside = True


def _turn_account():
    from core import accounts
    try:
        return accounts.effective_account()
    except accounts.NoAccount:
        return None


def issue_proxy(session_id, is_admin: bool, agent_id: str, model, integration_ids, lifetime: float = 1800, *,
                turn: TurnTaint | None = None) -> str:
    """A short-lived loopback capability for a bot's Claude MCP proxy (mcp_servers/bot_mcp_proxy.py).
    It carries no upstream credential: every call is judged afresh against the bot's current grants, and against the record of
    the turn the bot is in (`turn`)."""
    token = issue(session_id, is_admin, agent_id, model, integration_ids)
    record = _proxies[token] = ProxyTaint(partial=True, session_id=session_id, turn=turn)
    _grants[token] = dataclasses.replace(_grants[token], expires_at=time.time() + lifetime, turn_taint=record)
    return token


def renew_proxy(old: Grant, lifetime: float) -> str:
    """The next token of the same proxy, with the same record of what its turn read."""
    token = issue(old.session_id, old.is_admin, old.agent_id, old.model, old.integration_ids)
    record = old.turn_taint
    _grants[token] = dataclasses.replace(_grants[token], expires_at=time.time() + lifetime,
                                         turn_taint=record.renewed() if isinstance(record, ProxyTaint) else record)
    return token


def end_proxy(token: str) -> None:
    """The bot's program ended: every token its proxy was given ends with it."""
    record = _proxies.pop(token or "", None)
    for held in [t for t, g in _grants.items() if t == token or (record is not None and g.turn_taint is record)]:
        revoke(held)


def resolve(token: str) -> Optional[Grant]:
    grant = _grants.get(token or "")
    if grant is None or grant.expires_at < time.time():
        revoke(token)
        return None
    return grant


def revoke(token: str) -> None:
    grant = _grants.pop(token or "", None)
    if grant:
        grant.mcp_catalog.clear()
    if grant and grant.screenshot_dir:
        folder = safe_screenshot_dir(grant)
        if folder is None:
            return
        shutil.rmtree(folder, ignore_errors=True)


def safe_screenshot_dir(grant: Grant) -> Path | None:
    """Resolve a turn folder inside Kairos data before writing or deleting."""
    if not grant.screenshot_dir:
        return None
    folder = Path(grant.screenshot_dir)
    if not re.fullmatch(r"[0-9a-f]{16}", folder.name):
        return None
    from core import accounts
    if grant.account and not SCREEN_ROOT:  # the grant's own account, whoever is asking
        with accounts.as_account(grant.account):
            root = screen_root().resolve()
    else:
        root = screen_root().resolve()
    if Path(DATA_DIR).resolve() not in root.parents or folder.parent.resolve() != root:
        return None
    resolved = folder.resolve()
    return folder if root in resolved.parents else None


def sweep_screens() -> None:
    """Remove old turn images left behind by a crashed app."""
    root = screen_root()
    if not root.exists():
        return
    cutoff = time.time() - SCREEN_MAX_AGE_SECONDS
    for folder in root.iterdir():
        if not folder.is_dir() or not re.fullmatch(r"[0-9a-f]{16}", folder.name):
            continue
        if folder.stat().st_mtime >= cutoff:
            continue
        grant = Grant(None, False, None, None, 0, TurnTaint(), str(folder))
        if safe_screenshot_dir(grant) == folder:
            shutil.rmtree(folder, ignore_errors=True)
