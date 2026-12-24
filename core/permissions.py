"""App-wide approval: ask before doing, once or always, and remember.

David's ask 2026-09-18. Until now a tool that was not pre-approved in code
simply hung on a prompt nothing could answer, or failed with a message saying
permission was missing. This is the missing half: a request that reaches the
person, inside whatever feature is asking.

Three rules shape everything here.

Fail closed. An unanswered request denies, and says it timed out rather than
implying the owner refused. Silence, a closed tab, or a surface with nobody
watching are all denials.

A person's "always" grant is scoped to a command prefix, path root or host.
The built-in admin Bash and PowerShell grants are the deliberate exception:
David restored automatic admin shell commands on 2026-09-22. They remain visible
and revocable in Settings.

A grant you cannot find is a trap. Rules are listed and revocable in
Settings, and every decision is written to an audit trail.
"""
import asyncio
import json
import os
import time
import uuid
from dataclasses import dataclass, field

from core import accounts
from core.atomic_io import write_json_atomic

PERMISSIONS_FILE = None  # tests may point this at their own file; else the current account's permissions.json
# A live chat's approval card waits 15 minutes for its answer (2 minutes until 2.3.2, which ran out while people
# read the card). Expiry still denies that exact call; a run nobody watches waits longer (bot_policy).
DEFAULT_TIMEOUT_SECONDS = 15 * 60
QUESTION_TIMEOUT_SECONDS = 1800
# A plain scheduled task's tools that reach only its own owner (services/phone_tools.py TASK_TOOLS).
TASK_SELF_ONLY_TOOLS = frozenset({"task_message_me"})
AUDIT_LIMIT = 500

_lock = asyncio.Lock()
_channels: dict[str, asyncio.Queue] = {}
_pending: dict[str, "Request"] = {}
_session_rules: dict[str, list[dict]] = {}


@dataclass
class Request:
    id: str
    surface: str
    tool: str
    target: str | None
    arguments: dict
    title: str
    description: str
    choices: list[dict]
    kind: str = "permission"
    questions: list | None = None
    created_at: float = field(default_factory=time.time)
    expires_at: float = field(default_factory=lambda: time.time() + DEFAULT_TIMEOUT_SECONDS)
    answer: asyncio.Future = field(default_factory=asyncio.Future)
    # Set for a bot's request (core/bot_policy.py): bot_id, thread_id, run_id, owner, command, cwd, provider.
    bot: dict | None = None
    # A request from work nobody is watching (a plain scheduled task, a chat's background turn): it waits in its
    # owner's Inbox instead of being denied (field report items 8 and 41, 2026-12-02). `origin` says where it came from.
    background: bool = False
    owner: str | None = None
    origin: str = ""
    # Words the person typed on the card before it was answered (card_typed_keep); kept if the card expires or parks.
    typed: str = ""

    def payload(self) -> dict:
        """What the surface shows. Text only - never markup, never executed."""
        if self.kind == "question":
            return {"id": self.id, "kind": self.kind, "tool": self.tool,
                    "title": "Waiting for your response", "questions": self.questions,
                    "choices": [], "arguments": {}, "expires_at": self.expires_at}
        return {"kind": self.kind, "id": self.id, "tool": self.tool, "target": self.target,
                "title": self.title, "description": self.description,
                "arguments": _clip(self.arguments, 100000 if self.tool == "creative_tools" else 4000), "choices": self.choices,
                "expires_at": self.expires_at}


@dataclass(frozen=True)
class Decision:
    behavior: str            # "allow" or "deny"
    reason: str = ""
    rule: dict | None = None
    # Set when this allow took a unit of a bot's daily send allowance: settle it with finish_bot_call().
    invocation_id: str | None = None
    owner: str | None = None
    # The request the person answered, when this is their answer to a card: a Mac tool binds its call to it
    # (core/mac_tools.py). None for every answer that came from a rule, a level or a mode.
    request_id: str | None = None


def _clip(value, limit=4000):
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, default=str)
    return text if len(text) <= limit else text[:limit] + "…"


def permissions_file() -> str:
    return PERMISSIONS_FILE or accounts.path("permissions.json")


def _load() -> dict:
    try:
        with open(permissions_file(), encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        data = {}
    data.setdefault("rules", [])
    data.setdefault("audit", [])
    data.setdefault("seeded", [])
    return data


def _save(data: dict) -> None:
    data["audit"] = data["audit"][-AUDIT_LIMIT:]
    write_json_atomic(permissions_file(), data)


def _matches(rule: dict, tool: str, target: str | None, is_admin: bool = False) -> bool:
    """A rule with no content covers the whole tool, which is only ever used
    for the tools this app pre-approves for itself, including admin shell.
    A person's prompt-based grant carries content; :* is a prefix."""
    if rule["tool"] != tool:
        return False
    if rule.get("admin_only") and not is_admin:
        return False
    content = rule.get("content")
    if not content:
        return True
    if target is None:
        return False
    if content.endswith(":*"):
        return target.startswith(content[:-2])
    return target == content


def derive_target(tool: str, arguments: dict) -> str | None:
    """The part of a request a grant should be scoped to.

    Deliberately coarse on the left and specific on the right: a shell grant
    covers a command, not the shell; a file grant covers a directory, not the
    disk. When nothing sensible can be derived the request stays unscoped,
    which means it can only ever be allowed once.

    A Mac tool (core/mac_tools.py) is scoped to its source alone ("messages", "photos", "files", "iphone"), so
    no chat, number, file or point ever reaches the audit or the bots' decision log.
    """
    if isinstance(tool, str) and tool.startswith("mac_"):
        from core import mac_tools
        return mac_tools.source_of(tool)
    if not isinstance(arguments, dict):
        return None
    for key in ("command", "cmd"):
        value = arguments.get(key)
        if isinstance(value, str) and value.strip():
            return " ".join(value.strip().split()[:2])
    for key in ("path", "file_path", "filename", "doc_id", "slug"):
        value = arguments.get(key)
        if isinstance(value, str) and value.strip():
            cleaned = value.replace("\\", "/").strip("/")
            return cleaned.rsplit("/", 1)[0] or cleaned
    for key in ("url", "base_url", "to"):
        value = arguments.get(key)
        if isinstance(value, str) and value.strip():
            return value.split("/")[2] if "://" in value else value.strip()
    return None


def list_rules() -> list[dict]:
    data = _load()
    session = [rule for rules in _session_rules.values() for rule in rules]
    return data["rules"] + session


def audit() -> list[dict]:
    return _load()["audit"]


def record_tool_use(outcome: str, tool: str, effect: str, arguments: dict, by: str) -> None:
    """A JARVIS tool that changed something, ran code or reached another
    service (core/tool_registry.py), in the same audit as the decisions."""
    data = _load()
    content = (f"{arguments.get('action', '')} {arguments.get('url', '')}".strip()
               if tool == "computer" else derive_target(tool, arguments))
    _record(data, {"decision": outcome, "tool": tool, "effect": effect,
                   "content": content, "by": by})
    _save(data)


def record_event(entry: dict) -> None:
    """Any other decision worth keeping in the same audit trail, such as a
    terminal being paired or revoked (core/cli_access.py)."""
    data = _load()
    _record(data, dict(entry))
    _save(data)


def record_mode_change(session_id: str, mode: str, user: str, via: str | None = None) -> None:
    """`via` says how, when it was not the header's pill: "text" for the person's own typed words
    (services/chat_text_controls.py, 2026-11-30)."""
    data = _load()
    _record(data, {"decision": "chat_mode_changed", "session_id": session_id,
                   "mode": mode, "by": user, **({"via": via} if via else {})})
    _save(data)


def revoke(rule_id: str) -> bool:
    data = _load()
    remaining = [rule for rule in data["rules"] if rule["id"] != rule_id]
    removed = len(remaining) != len(data["rules"])
    if removed:
        data["rules"] = remaining
        _record(data, {"decision": "revoked", "rule_id": rule_id})
        _save(data)
        return True
    for surface, rules in _session_rules.items():
        kept = [rule for rule in rules if rule["id"] != rule_id]
        if len(kept) != len(rules):
            _session_rules[surface] = kept
            return True
    return False


ADMIN_SHELL_TOOLS = ("Bash", "PowerShell", "run_shell")


def ensure_seeded(tools: list[str]) -> None:
    """Make the app's own pre-approvals visible.

    These tools were already granted - hardcoded in core/brain.py, invisible
    and unrevocable. Writing them in as rules changes no behaviour and makes
    them inspectable and revocable. Admin shell tools are seeded when the
    admin config includes them; non-admin configs never do. run_shell, the
    local models' admin shell, is seeded the same way (David, 2026-09-24:
    automatic, but visible and revocable, like Claude's Bash).
    """
    data = _load()
    known = set(data["seeded"])
    additions = [tool for tool in tools if tool not in known]
    if not additions:
        return
    now = time.time()
    for tool in additions:
        data["rules"].append({"id": uuid.uuid4().hex, "tool": tool, "content": None,
                              "behavior": "allow", "scope": "forever", "granted_at": now,
                              "granted_by": "jarvis", "source": "built-in",
                              "admin_only": tool in ADMIN_SHELL_TOOLS})
        data["seeded"].append(tool)
    _save(data)


def retire_builtin_grants(tools: set[str]) -> None:
    """Undo an automatic grant withdrawn by a release review (2026-10-15).
    Explicit grants from the person survive; only the old built-in defaults go.
    """
    data = _load()
    kept = [rule for rule in data["rules"]
            if not (rule["tool"] in tools and rule.get("source") == "built-in")]
    if len(kept) != len(data["rules"]):
        data["rules"] = kept
        _save(data)


def standing_grants() -> set[str]:
    """Tools a saved rule allows whole and for good - what core/brain.py may
    still pre-approve. A seeded built-in grant that has been revoked is no
    longer here, so the tool goes back to being asked about."""
    return {rule["tool"] for rule in _load()["rules"]
            if rule.get("behavior") == "allow" and not rule.get("content") and rule.get("scope") == "forever"
            and not rule.get("team_id") and not rule.get("bot_id")}


def grant_standing(tools: list[str], granted_by: str) -> None:
    """Grant tools whole and for good, when someone explicitly adds them
    (Settings > Agent Tools' extra allowed list). Seeding happens once per
    tool, so without this a tool revoked earlier could never be re-allowed
    by adding it back."""
    data = _load()
    held = {rule["tool"] for rule in data["rules"]
            if rule.get("behavior") == "allow" and not rule.get("content") and rule.get("scope") == "forever"}
    additions = [tool for tool in tools if tool not in held]
    if not additions:
        return
    now = time.time()
    for tool in additions:
        data["rules"].append({"id": uuid.uuid4().hex, "tool": tool, "content": None,
                              "behavior": "allow", "scope": "forever", "granted_at": now,
                              "granted_by": granted_by, "source": "settings",
                              "admin_only": tool in ADMIN_SHELL_TOOLS})
        if tool not in data["seeded"]:
            data["seeded"].append(tool)
        _record(data, {"decision": "granted", "tool": tool, "by": granted_by})
    _save(data)


def grant_bot_standing(bot_id: str, tools: list[str], granted_by: str, source: str) -> list[str]:
    """Grant one bot these tools whole and for good, as a saved rule of that bot's own (stored_decision reads a bot's
    rules only for that bot). Seeded once per bot and tool, like ensure_seeded: a grant the person revoked in Settings >
    Permissions stays revoked. Each grant is in the audit. Returns the tools granted now."""
    if not bot_id:
        return []
    data = _load()
    known = set(data["seeded"])
    additions = [tool for tool in tools if f"bot:{bot_id}:{tool}" not in known]
    if not additions:
        return []
    now = time.time()
    for tool in additions:
        data["rules"].append({"id": uuid.uuid4().hex, "tool": tool, "content": None, "behavior": "allow",
                              "scope": "forever", "granted_at": now, "granted_by": granted_by, "source": source,
                              "bot_id": bot_id})
        data["seeded"].append(f"bot:{bot_id}:{tool}")
        _record(data, {"decision": "granted", "tool": tool, "bot_id": bot_id, "by": granted_by, "source": source})
    _save(data)
    return additions


def _record(data: dict, entry: dict) -> None:
    data["audit"].append({"at": time.time(), **entry})


def _remember(rule: dict, surface: str) -> None:
    if rule["scope"] == "session":
        _session_rules.setdefault(surface, []).append(rule)
        return
    data = _load()
    data["rules"].append(rule)
    _record(data, {"decision": "granted", "tool": rule["tool"], "content": rule.get("content"),
                   "scope": rule["scope"], "by": rule.get("granted_by")})
    _save(data)


def stored_decision(surface: str, tool: str, target: str | None, is_admin: bool = False,
                    bot_id: str | None = None, arguments: dict | None = None, mcp: tuple | None = None) -> Decision | None:
    """An answer that needs no one, or None if this has to be asked. For a bot, only rules made by
    answering that bot's own requests count: the app's built-in grants, and another bot's, never
    stand in for the approval level."""
    saved = _load()["rules"]
    if bot_id:
        team_id = None
        if any(rule.get("team_id") for rule in saved):
            from core import bot_policy
            team_id = (bot_policy.team_of(bot_id) or {}).get("id")
        saved = [rule for rule in saved if rule.get("bot_id") == bot_id
                 or (team_id and rule.get("team_id") == team_id and not rule.get("bot_id"))]
    else:
        saved = [rule for rule in saved if not rule.get("team_id")]  # a team's grant is never anyone else's
    for rule in _session_rules.get(surface, []) + saved:
        if _matches(rule, tool, target, is_admin) and (not rule.get("team_id") or _team_rule_covers(rule, tool, arguments, mcp)):
            return Decision(rule["behavior"], "A saved rule covers this.", rule)
    return None


def _team_rule_covers(rule: dict, tool: str, arguments, mcp) -> bool:
    """A team grant covers only the kind of operation that was approved, re-judged on each later call: a safe change
    inside Kairos (never a send, deletion, command or unknown action), of the same kind, and for a multi-action tool
    the same action (review finding, 2026-11-11). A grant from before this check, with no kind, covers nothing."""
    from core import bot_policy
    args = arguments if isinstance(arguments, dict) else {}
    op = bot_policy.classify(tool, args, mcp)
    if not rule.get("op_kind") or op.kind != rule["op_kind"] or not bot_policy.safe_operation(op) or op.kind == bot_policy.READ:
        return False
    return (rule.get("action") or None) == (args.get("action") if isinstance(args.get("action"), str) else None)


def open_channel(surface: str) -> asyncio.Queue:
    """A surface that can ask. Closing it makes every later request deny."""
    queue: asyncio.Queue = asyncio.Queue()
    _channels[surface] = queue
    return queue


def close_channel(surface: str) -> None:
    _channels.pop(surface, None)
    # A background request never needed this window: it waits in the Inbox until answered or timed out.
    for request in [item for item in _pending.values() if item.surface == surface and not item.background]:
        if not request.answer.done():
            _card_settle(request.id, "unavailable", "The window asking for this closed, so the action did not run.")
            request.answer.set_result(QuestionOutcome("skipped", reason="The window asking for this closed.")
                                      if request.kind == "question" else
                                      Decision("deny", "The window asking for this closed."))


def drop_session(surface: str) -> None:
    _session_rules.pop(surface, None)


# -- work nobody is watching (field report items 8 and 41, 2026-12-02) ---------------------------------------------------
# A plain scheduled task ("task:<id>") and a chat's background turn (the CLI's own turn after a background job ends)
# used to have every request denied: nobody could be asked. Now such a request waits in its owner's Bots Inbox for up
# to bot_policy.UNATTENDED_WAIT_SECONDS while the run pauses, and the run carries on with the answer. Unanswered, it
# is denied and says so. A bot's requests keep the bot's own gate (core/bot_policy.py); nothing here widens them.

_background_surfaces: dict[str, int] = {}


def begin_background(surface: str) -> None:
    """A chat's brain started a turn of its own (core/brain.py): its requests go to the Inbox, not the closed window."""
    _background_surfaces[surface] = _background_surfaces.get(surface, 0) + 1


def end_background(surface: str) -> None:
    left = _background_surfaces.get(surface, 0) - 1
    if left > 0:
        _background_surfaces[surface] = left
    else:
        _background_surfaces.pop(surface, None)


def _ask_queue(surface: str):
    """Where a request on this surface is shown: its open channel. A turn nobody started by hand (a nested chat's
    turn, services/chat_family.py) opens one but counts as watched only while the person has that chat open
    (core/chat_watch.py, review N5); otherwise None, and the request waits in the owner's Inbox."""
    queue = _channels.get(surface)
    if queue is not None and surface in _background_surfaces and surface.startswith("chat:"):
        from core import chat_watch
        if not chat_watch.watched(surface.removeprefix("chat:")):
            return None
    return queue


def resolve_surface(surface: str) -> str:
    """A tool call with no chat or bot ("none") inside a plain task's run asks as that task. Trusted run scope only
    (core/task_scope.py), never a model argument."""
    if not surface or surface == "none":
        from core import task_scope
        task_id = task_scope.current_task_id()
        if task_id:
            return f"task:{task_id}"
    return surface or "none"


def background_owner(surface: str) -> tuple[str, str] | None:
    """(owner, where it came from) when this surface is unattended work that may ask in its owner's Inbox, else None."""
    if surface.startswith("task:"):
        task_id = surface.removeprefix("task:")
        from core import task_scope
        from services.task_service import task_service
        task = task_service.get_task(task_id)
        if not task or task.get("agent_id"):
            return None
        current = task_scope.current_task()
        owner = current[1] if current and current[0] == task_id else task_scope.owner_for(task)
        return (owner, f"the scheduled task \"{str(task.get('name') or 'Untitled')[:80]}\"") if owner else None
    if surface.startswith("chat:") and surface in _background_surfaces and _ask_queue(surface) is None:
        from core.session_manager import session_manager
        session = session_manager.get_session(surface.removeprefix("chat:")) or {}
        if not session or session.get("agent_id"):
            return None   # a bot's conversation keeps the bot's own approval path
        from services.bot_attention import legacy_owner
        owner = session.get("owner_user") or legacy_owner()
        title = str(session.get("title") or "a chat")[:80]
        return (owner, f"a background step in the chat \"{title}\"") if owner else None
    return None


def background_requests(owner: str) -> list[dict]:
    """The owner's background requests still waiting, for the Inbox (services/bot_attention.py)."""
    return [{**request.payload(), "surface": request.surface, "origin": request.origin, "created_at": request.created_at}
            for request in list(_pending.values())
            if request.background and request.owner == owner and pending_request(request.id)]


def _unattended(surface: str) -> bool:
    """Work nobody watches: a plain task, a bot's own run, a call with no surface, a chat's background turn. Every
    other surface (a chat, Forge, the notch, a paired terminal) has the person there."""
    return surface == "none" or surface.startswith(("task:", "agent:")) or surface in _background_surfaces


def _halt_refusal(surface: str, tool: str) -> str | None:
    """The kill switch (core/safety_controls.py): a run nobody watches, or any bot's work (its chats included, review
    S1), is held whole; anywhere else, outside actions. The switch is read first: when it is off nothing else is."""
    from core import safety_controls, tool_registry
    reason = safety_controls.halted()
    if not reason:
        return None
    unattended = _unattended(surface) or bool(_surface_bot(surface))
    if not (unattended or tool_registry.outside_tool(tool) or safety_controls.held_tool(tool, unattended=False)):
        return None
    if reason:
        try:
            data = _load()
            _record(data, {"decision": "deny", "source": "kill_switch", "surface": surface, "tool": tool})
            _save(data)
        except Exception:
            pass
    return reason


def _background_waiting(surface: str, waiting: bool, title: str = "", origin: str = "") -> None:
    """The run says it waits for the person (the Automations tab's run record), and the feed says where to answer."""
    try:
        if surface.startswith("task:"):
            from services.task_service import task_service
            task_service.update_active_run(surface.removeprefix("task:"), waiting=waiting,
                                           check_note=f"Waiting for you: {title}. Answer it in the Inbox." if waiting else None)
        if waiting:
            from core import events
            events.emit("approval.waiting", f"{origin[:1].upper()}{origin[1:]} is waiting for you: {title}. "
                                            "Answer it in the Bots Inbox.", level="warning")
    except Exception:
        import logging
        logging.getLogger(__name__).exception("could not mark the run as waiting")


# -- the bot grant ceiling (Bots Phase 2 U4) --------------------------------------------------------
# Kept apart from decide() so the approval work that follows can extend decide() without touching it.

def _surface_bot(surface: str) -> str | None:
    """The bot behind a surface: an agent's own, or the bot a chat belongs to."""
    if surface.startswith("agent:"):
        return surface.removeprefix("agent:") or None
    if surface.startswith("chat:"):
        from core.session_manager import session_manager
        return ((session_manager.get_session(surface.removeprefix("chat:")) or {}).get("agent_id")) or None
    return None


def _scope_denial(bot: str, tool: str, arguments) -> "Decision | None":
    """A card run under an input scope (2.4.0 Bots §2, host feature card_input_scope) reads and writes inside its
    folders only. Off, or for a card without a scope, nothing changes."""
    from services import bot_access_revoke, bot_profile_card, bot_team_dispatch
    reason = (bot_access_revoke.denial(bot, bot_team_dispatch._current_card())
              or bot_profile_card.outward_denial(bot, tool)
              or bot_team_dispatch.scope_denial(bot, tool, arguments))
    if reason is None:
        return None
    try:
        data = _load()
        _record(data, {"decision": "deny", "source": "card_input_scope", "tool": tool})
        _save(data)
    except Exception:
        pass
    return Decision("deny", reason)


def ceiling_denial(surface: str, tool: str, arguments: dict, agent_id: str | None = None,
                   mcp: tuple | None = None, is_admin: bool = False) -> "Decision | None":
    """A deny when the bot's grants forbid this call, however the approval level would answer."""
    bot = agent_id or _surface_bot(surface)
    if not bot:
        return None
    scoped = _scope_denial(bot, tool, arguments)
    if scoped is not None:
        return scoped
    from services import bot_grants
    # Execution rights (admin-only tools) are judged at each call site from the trusted context; the
    # `is_admin` argument here is whatever the asking code passed, so it is not used to narrow the ceiling.
    reason = bot_grants.ceiling_denial(bot, tool, arguments, is_admin=True, mcp=mcp)
    if reason is None:
        return None
    try:
        data = _load()
        _record(data, {"decision": "deny", "source": "grant_ceiling", "surface": surface, "tool": tool})
        _save(data)
    except Exception:
        pass
    return Decision("deny", reason)


EXPLICIT_REVIEW_TOOLS = frozenset({"save_skill", "add_mcp_server", "forge_app_start", "model_setup_install",
                                   "forge_git_push", "forge_git_merge", "hand_to_agent", "coordinate_bots",
                                   "post_to_room", "computer_local_app", "creative_tools", "folder_access",
                                   "dial_someone", "send_email", "manage_email_filter"})
# send_email joined 2026-11-16 with the email reader: a turn that read outside content (an email above all) asks before
# any send, at every bot level and in an admin's Auto chat too. A clean turn keeps its usual approval path.

# Google changes that delete, share, publish or invite (core/google_chat_tools.py, 2026-12-02, when runs and bots got the
# Google tools). A run or a bot always asks a person for these, at Full too; a chat asks after outside content.
GOOGLE_ALWAYS_ASK = frozenset({
    "google_drive_delete", "google_drive_trash", "google_drive_share", "google_drive_update_permission",
    "google_drive_revoke", "google_sheets_clear", "google_sheets_batch_delete", "google_forms_publish",
    "google_forms_batch_delete", "google_calendar_delete", "google_calendar_invite"})
EXPLICIT_REVIEW_TOOLS = EXPLICIT_REVIEW_TOOLS | GOOGLE_ALWAYS_ASK
# The same for Microsoft 365 (core/microsoft_chat_tools.py, 2026-12-03): deleting files or events, sharing, links,
# removing a share, and invitations (an event with attendees, or a change to one that has them).
MICROSOFT_ALWAYS_ASK = frozenset({
    "microsoft_files_delete", "microsoft_files_share", "microsoft_files_link", "microsoft_files_unshare",
    "microsoft_calendar_delete", "microsoft_calendar_invite"})
EXPLICIT_REVIEW_TOOLS = EXPLICIT_REVIEW_TOOLS | MICROSOFT_ALWAYS_ASK

# Tools the person approves at every call, at every level (Full included), with what exactly is approved in the
# title and description. dial_someone: a bot phoning someone else (build spec step 9, services/outbound_calls.py).
PER_CALL_REVIEW = {
    "dial_someone": lambda a: (f"Let this bot phone {str(a.get('who') or 'someone')[:80]} at {str(a.get('to') or '')[:40]}",
                               f"Opens: an AI assistant calling on your behalf about {str(a.get('topic') or '')[:120]}. "
                               f"Brief: {str(a.get('goal') or '')[:1500]}"),
}
# The Mac's sends, file create and iPhone actions (Mac plan unit D1, 2026-12-09): asked every time, at every level and
# in an Auto chat too. Their handlers ask themselves (core/mac_tools.py), so the answer's request id binds the call.
from core import mac_tools as _mac_tools  # noqa: E402  (pure data at import: no cycle)
EXPLICIT_REVIEW_TOOLS = EXPLICIT_REVIEW_TOOLS | _mac_tools.ASKING
PER_CALL_REVIEW.update(_mac_tools.CARDS)
# Kip's full-access changes (services/kip_full_access.py, on unless the owner turned it off): on a turn that read outside text they ask the person at
# every level, Full included, and his standing grant does not stand in (force_prompt skips saved rules).
from services import kip_full_access as _kip_full  # noqa: E402  (pure data at import: no cycle)
EXPLICIT_REVIEW_TOOLS = EXPLICIT_REVIEW_TOOLS | _kip_full.WRITE_TOOLS


def _bot_log(outcome, decision: str, source: str, actor: str, scope: str | None = None,
             target: str | None = None) -> None:
    from core import bot_policy
    bot_policy.record_decision(bot_id=outcome.bot_id, thread_id=outcome.thread_id,
                               tool=outcome.op.tool if outcome.op else "", op=outcome.op, mode=outcome.mode,
                               outcome=decision, source=source, actor=actor, owner=outcome.owner,
                               unattended=outcome.unattended, invocation_id=outcome.invocation_id, scope=scope,
                               target=target, reason=outcome.reason)


def _card_open(request: "Request", outcome) -> None:
    """The durable card for a bot's live request (services/bot_cards.py), when that service is there."""
    from core import bot_policy
    store = bot_policy.cards()
    if store is None:
        return
    try:
        run = outcome.run or {}
        store.open_from_payload(request.payload(), owner=outcome.owner, bot_id=outcome.bot_id,
                                thread_id=outcome.thread_id, run_id=run.get("run_id"),
                                generation=bot_policy.generation(outcome.thread_id))
    except Exception:
        import logging
        logging.getLogger(__name__).exception("could not open the approval card")


def _card_settle(request_id: str, status: str, reason: str = "") -> None:
    try:
        from core import bot_policy
        store = bot_policy.cards()
        if store is not None:
            store.settle_for_request(request_id, status, reason=reason)
    except Exception:
        import logging
        logging.getLogger(__name__).exception("could not settle the approval card")


def _bot_choices(outcome, target: str | None) -> list[dict]:
    """What a person is offered for a bot's request. A send or a deletion is only ever allowed once; a
    command can be remembered, but only as that exact command in that folder."""
    from core import bot_policy
    once = {"id": "once", "label": "Allow once", "behavior": "allow", "scope": "once"}
    reject = {"id": "reject", "label": "Deny", "behavior": "deny", "scope": "once"}
    op = outcome.op
    if op is not None and op.kind in (bot_policy.OUTBOUND, bot_policy.DESTRUCTIVE, bot_policy.OPAQUE):
        return [once, reject]
    if op is not None and op.kind == bot_policy.EXECUTE and op.scope == "shell" and op.command and outcome.cwd:
        return [once, {"id": "command", "label": "Always allow this exact command here", "behavior": "allow",
                       "scope": "command"}, reject]
    choices = [dict(item, label="Deny") if item["id"] == "reject" else item for item in _default_choices("", target)]
    # Allow for this team (Bot team approvals, 2026-11-11): this tool, for every bot on the asking bot's team, and
    # nothing else. Only for changes inside Kairos: never a send, a deletion, an unknown action or a command.
    team = bot_policy.team_of(outcome.bot_id)
    if team and bot_policy.safe_operation(op) and op.kind in (bot_policy.EDIT, bot_policy.DRAFT):
        choices.insert(-1, {"id": "team", "label": f"Allow for the {team.get('name') or 'whole'} team",
                            "behavior": "allow", "scope": "team"})
    return choices


def cancel_pending(match, reason: str) -> int:
    """Deny every waiting request whose metadata `match` accepts (a downgrade, a run that ended) and
    settle its card. Returns how many it closed."""
    closed = 0
    for request in list(_pending.values()):
        meta = {"surface": request.surface, "owner": request.owner, **(request.bot or {})}
        if request.answer.done() or not match(meta):
            continue
        _card_settle(request.id, "cancelled", reason)
        request.answer.set_result(QuestionOutcome("skipped", reason=reason) if request.kind == "question"
                                  else Decision("deny", reason))
        closed += 1
    return closed


def _task_runs_connectors_unattended(task_id: str, tool: str) -> bool:
    """A plain task (no bot) whose owner switched on connectors_run_unattended, with the host feature on, for a tool that
    does not send or delete."""
    from core import connector_modes, host_features
    if not host_features.enabled("task_connectors_unattended"):
        return False
    from services.task_service import task_service
    task = task_service.get_task(task_id) or {}
    if not task.get("connectors_run_unattended") or task.get("agent_id") or task.get("schedule_kind") == "card":
        return False
    server_tool = tool.rsplit("__", 1)[-1] if tool.startswith("mcp__") else tool
    return not connector_modes.sends_or_removes(server_tool)


async def decide(*, surface: str, tool: str, arguments: dict, **kwargs) -> Decision:
    """The one gate. First the hard send rules (core/send_rules.py, host features, all off by default): they refuse
    and never ask, so no level, saved rule or answer lifts them. Then the approval itself (`_decide`)."""
    from core import send_rules
    if send_rules.any_on():
        facts = (kwargs.get("bot_context") or {}).get("send_facts")
        held = await send_rules.refusal(resolve_surface(surface), tool, arguments, agent_id=kwargs.get("agent_id"),
                                        mcp=kwargs.get("mcp"), facts=facts)
        if held:
            return Decision("deny", held)
        if send_rules.on("sent_proof") and send_rules.send_kind(tool, arguments, kwargs.get("mcp")):
            kwargs["force_prompt"] = True   # no saved rule or level stands in for a send's approval (item 25)
    answered = await _decide(surface=surface, tool=tool, arguments=arguments, **kwargs)
    if answered.behavior == "allow" and send_rules.any_on():
        # The owner may have changed a rule while the card waited: judge again, then count the send.
        held = await send_rules.refusal(resolve_surface(surface), tool, arguments, agent_id=kwargs.get("agent_id"),
                                        mcp=kwargs.get("mcp"), facts=(kwargs.get("bot_context") or {}).get("send_facts"))
        held = held or send_rules.after_allow(resolve_surface(surface), tool, arguments, agent_id=kwargs.get("agent_id"),
                                              mcp=kwargs.get("mcp"), facts=(kwargs.get("bot_context") or {}).get("send_facts"))
        if held:
            return Decision("deny", held)
    return answered


async def _decide(*, surface: str, tool: str, arguments: dict, title: str = "", description: str = "",
                  target: str | None = None, choices: list[dict] | None = None,
                  timeout: float = DEFAULT_TIMEOUT_SECONDS, is_admin: bool = False,
                  force_prompt: bool = False, agent_id: str | None = None,
                  mcp: tuple | None = None, bot_context: dict | None = None,
                  connector_mode: str | None = None) -> Decision:
    """Answer from a rule, or ask the person and wait. A bot's grant ceiling is judged first (Auto and
    Full cannot lift it); then its approval level (core/bot_policy.py), which can only narrow what the
    ceiling allows. `bot_context` is trusted caller state: provider, invocation_id, cwd, outer."""
    surface = resolve_surface(surface)
    held = _halt_refusal(surface, tool)
    if held:
        return Decision("deny", held)
    denied = ceiling_denial(surface, tool, arguments, agent_id, mcp, is_admin)
    if denied is not None:
        return denied
    target = target if target is not None else derive_target(tool, arguments)
    # A connector tool's mode from Settings > Connectors (core/connector_modes.py), worked out by the caller (it already
    # asks again for a non-read tool once the turn read outside text). Off refuses; Ask always asks (no saved rule stands
    # in); Allowed answers only in a chat the person is watching, never for a bot or a run nobody watches.
    if connector_mode == "off":
        return Decision("deny", f"{tool} is turned off in Settings > Connectors.")
    if surface.startswith("task:") and not agent_id:
        # A step this task's owner approved while its run was parked (services/task_park.py, task_approval_park):
        # that exact step (tool and arguments), once, in a run of the same task.
        from services import task_park
        if task_park.consume(surface.removeprefix("task:"), tool, arguments):
            data = _load()
            _record(data, {"decision": "allow", "source": "parked-approval", "surface": surface, "tool": tool})
            _save(data)
            return Decision("allow", "The owner approved this step while the run was parked.")
    if surface.startswith("chat:") and not agent_id:
        # A step whose card expired here and that the owner then approved from the Inbox (services/chat_card_inbox.py,
        # chat_card_inbox): that exact step, once, in this chat (never a bot's conversation).
        from services import chat_card_inbox
        if (chat_card_inbox.enabled() and not _surface_bot(surface)
                and chat_card_inbox.consume(surface.removeprefix("chat:"), tool, arguments)):
            data = _load()
            _record(data, {"decision": "allow", "source": "inbox-approval", "surface": surface, "tool": tool})
            _save(data)
            return Decision("allow", "The owner approved this step from the Inbox.")
    if (connector_mode == "allow" and surface.startswith("task:") and not agent_id and not force_prompt
            and _task_runs_connectors_unattended(surface.removeprefix("task:"), tool)):
        # The task's owner switched on "Allowed connectors run unattended" (task_connectors_unattended): a tool set to
        # Allowed runs in that plain task without asking. A send, share, post or delete still asks; the caller already
        # turned Allowed into Ask once the run read outside text.
        data = _load()
        _record(data, {"decision": "allow", "source": "connector_allowed_unattended", "surface": surface, "tool": tool,
                       "content": target})
        _save(data)
        return Decision("allow", "Allowed in Settings > Connectors, and this task may use it unattended.")
    if connector_mode == "ask":
        force_prompt = True
    elif (connector_mode == "allow" and surface.startswith("chat:") and not (agent_id or _surface_bot(surface))
            and _ask_queue(surface) is not None):
        # Only while the person is there: the chat's window is open, and a turn nobody started by hand (a background
        # turn, a nested chat's turn) only while they have that chat on screen (core/chat_watch.py, review N2).
        data = _load()
        _record(data, {"decision": "allow", "source": "connector_allowed", "tool": tool, "content": target})
        _save(data)
        return Decision("allow", "Allowed in Settings > Connectors.")
    # Builder imports/connections and first-run app commands need explicit
    # review when requested, even on an Auto surface.
    #
    # hand_to_agent joined this set on 2026-10-13. core/tool_registry.py has
    # always asked for a forced prompt once a turn has read untrusted content,
    # so that injected text cannot put an agent to work unseen - but without
    # membership here, Auto answered first and the gate never fired. It was
    # inert on exactly the two surfaces it was written for: an admin's Auto
    # chat, and an agent's own surface, which always runs in Auto. A tainted
    # handoff on a surface nobody is watching now falls through to the deny
    # below, which is the honest answer: an agent should not hand work on
    # after reading a web page when there is nobody to ask.
    # 2026-10-16: local preview grants always belong to the person, including Auto.
    # 2026-10-25: so does a folder dropped on the notch (core/notch_folders.py).
    explicit_review = force_prompt and tool in EXPLICIT_REVIEW_TOOLS
    bot_id = agent_id or _surface_bot(surface)
    outcome = None
    if bot_id:
        # A bot's own approval level answers here. Bot chats no longer ride the chat's legacy Auto
        # switch, and an agent's own surface is no longer Auto by definition (Bots Phase 3).
        from core import bot_policy
        context = bot_context or {}
        outcome = bot_policy.authorize_operation(
            bot_id=bot_id, tool=tool, arguments=arguments, mcp=mcp, surface=surface, provider=context.get("provider"),
            force_prompt=force_prompt, explicit_review=explicit_review, invocation_id=context.get("invocation_id"),
            outer=bool(context.get("outer")), cwd=context.get("cwd"), is_admin=is_admin,
            tainted=bool(context.get("tainted")))
        if outcome.action == "deny":
            _bot_log(outcome, "deny", outcome.source, "policy", target=target)
            return Decision("deny", outcome.reason)
        if outcome.action == "allow":
            _bot_log(outcome, "allow", outcome.source, "policy", target=target)
            reserved = bool(outcome.reservation and not outcome.reservation.get("reused"))
            return Decision("allow", outcome.reason, outcome.rule, outcome.invocation_id if reserved else None,
                            outcome.owner if reserved else None)
        # Kip with full access does what the person asks in his conversation (services/kip_full_access.py, on unless the owner turned it off): a standing
        # allow of his own, recorded like any decision. A tainted turn (force_prompt) and Kip's own runs still ask.
        if outcome.action == "ask" and not force_prompt and _kip_full.person_asked(outcome, surface):
            outcome.reason, outcome.source = "You asked Kip to do this; Kip has full access.", "kip-asked"
            _bot_log(outcome, "allow", "kip-asked", "rule", target=target)
            return Decision("allow", outcome.reason)
    # Auto is an explicit, per-chat admin choice. It answers broker requests
    # for this chat only, including requests from a tainted turn; it does not
    # add a standing grant or change the policy for other chats/tasks.
    elif is_admin and surface.startswith("chat:") and not explicit_review:
        from core.session_manager import session_manager
        session_id = surface.removeprefix("chat:")
        session = session_manager.get_session(session_id)
        if session and session.get("permission_mode") == "auto":
            data = _load()
            _record(data, {"decision": "allow", "source": "chat_auto", "session_id": session_id,
                           "tool": tool, "content": target})
            _save(data)
            return Decision("allow", "Allowed by this chat's Auto mode.")
    if outcome is None and surface.startswith("task:") and not force_prompt:
        # A plain task's send or other outside action always waits for the owner's OK in the Inbox (field report item 41,
        # the approval queue for outbound email from tasks): no saved "always" lets unattended work send on its own.
        # The one exception reaches only the task's own owner, as a bot's self-only tools do (bot_policy.SELF_ONLY_TOOLS),
        # bounded by Reach me's daily limit, quiet hours and STOP; a turn that read outside content still asks (2.3.2).
        if tool in TASK_SELF_ONLY_TOOLS:
            data = _load()
            _record(data, {"decision": "allow", "source": "task_self_only", "tool": tool, "content": target})
            _save(data)
            return Decision("allow", "Reaches only this task's owner.")
        from core import tool_registry
        force_prompt = tool_registry.outside_tool(tool)
    # A tainted turn can force a fresh decision without revoking the person's
    # standing grant for future clean turns.
    saved = None if force_prompt else stored_decision(surface, tool, target, is_admin, bot_id, arguments, mcp)
    if saved:
        if outcome is not None:
            _bot_log(outcome, saved.behavior, "saved-rule", "rule", target=target)
        return saved
    if outcome is not None and (outcome.run or outcome.route):
        from services.content_studio import team as studio_team
        if studio_team.without_prompts(outcome.bot_id, True):
            _bot_log(outcome, "deny", "studio-unattended", "policy", target=target)
            return Decision("deny", studio_team.DEFER_WITHOUT_PROMPT)
    queue = _ask_queue(surface)
    run = outcome.run if outcome is not None else None
    route = outcome.route if outcome is not None else None
    ask_surface = surface
    background = None
    if queue is None and route and route.get("thread_id") and _card_service_ready():
        # A teammate's delegated run, or a coordinator's continuation (Bot team approvals, 2026-11-11): nobody
        # watches its own surface, so it asks in a conversation the person owns. The card shows there and in the
        # Inbox; the delegating thread's hand-off says it waits for them.
        ask_surface = f"chat:{route['thread_id']}"
        queue = _channels.get(ask_surface)
        timeout = max(timeout, _delegated_wait())
    elif queue is None and not (run and _card_service_ready()):
        # Nobody is watching this surface - a scheduled task, a chat in a
        # channel with no prompt, a closed window. Denying is the only honest
        # answer, and it says where to grant it instead.
        if outcome is not None:
            _bot_log(outcome, "deny", "nobody-to-ask", "policy", target=target)
            return Decision("deny", _cannot_ask(outcome, tool))
        background = background_owner(surface)
        if background is None:
            return Decision("deny", f"{tool} needs permission and this surface cannot ask. "
                                    "Grant it in Settings > Permissions, then try again.")
        # A plain task or a chat's background turn: the request waits in the owner's Inbox and the run pauses.
        timeout = max(timeout, _unattended_wait())
        choices = choices or [{"id": "once", "label": "Allow once", "behavior": "allow", "scope": "once"},
                              {"id": "reject", "label": "Deny", "behavior": "deny", "scope": "once"}]
    if outcome is not None and run and queue is None and ask_surface == surface:
        timeout = max(timeout, _unattended_wait())
    if outcome is not None:
        # One card for one run's simultaneous requests: a second request for the same tool waits on the first
        # one's answer instead of opening another card (Bot team approvals, 2026-11-11).
        joined = _join_pending(outcome, ask_surface, tool, target, arguments if isinstance(arguments, dict) else {})
        if joined is not None:
            return await _await_joined(joined, outcome, surface, tool, arguments, agent_id, mcp, is_admin,
                                       bot_context, target, timeout)
    request = Request(id=uuid.uuid4().hex, surface=ask_surface, tool=tool, target=target,
                      arguments=arguments if isinstance(arguments, dict) else {},
                      title=title or tool, description=description or (outcome.reason if outcome else ""),
                      choices=choices or (_bot_choices(outcome, target) if outcome is not None
                                          else _default_choices(tool, target)),
                      expires_at=time.time() + timeout)
    if outcome is not None:
        op = outcome.op
        request.bot = {"bot_id": outcome.bot_id, "thread_id": outcome.thread_id, "owner": outcome.owner,
                       "run_id": (run or {}).get("run_id"), "provider": outcome.provider, "cwd": outcome.cwd,
                       "command": op.command if op else None, "tool_kind": op.kind if op else None}
    if background is not None:
        request.background, request.owner, request.origin = True, background[0], background[1]
    _pending[request.id] = request
    if background is not None:
        _background_waiting(surface, True, request.title, request.origin)
    if queue is not None:
        await queue.put(request.payload())
    waiting_task = (run or {}).get("routine_id") or (run or {}).get("task_id")
    if outcome is not None:
        _card_open(request, outcome)
        _kip_full.soon_alert(outcome.bot_id)   # a task of Kip's now waits on the person: tell them (kip_full_access)
        if waiting_task:
            _routine_wait(waiting_task, True, f"Waiting for you: {request.title}")
        if route:
            _route_waiting(route, True, request.title)
    ended = "answered"
    try:
        decision = await asyncio.wait_for(asyncio.shield(request.answer), timeout=timeout)
        if decision.behavior == "allow":
            # The kill switch may have gone on while it waited, on any surface (review S2, 2026-12-02).
            again = _halt_refusal(surface, tool)
            if again:
                return Decision("deny", again)
        if outcome is not None and decision.behavior == "allow":
            # Execute only after revalidating live scope: the grants, the run and the bot may have changed.
            again = ceiling_denial(surface, tool, arguments, agent_id, mcp, is_admin)
            if again is not None:
                return again
            from core import bot_policy
            stale = bot_policy.live_denial(outcome.bot_id, outcome.thread_id, outcome)
            if stale:
                return Decision("deny", stale)
            if (bot_context or {}).get("outer"):
                bot_policy.mark_inflight(outcome, source="person")
        return decision
    except asyncio.TimeoutError:
        ended = "expired"
        if background is not None and surface.startswith("task:") and request.kind != "question":
            from services import task_park
            if task_park.enabled():
                # Parked, not lost (a user's field report): the step stays in the owner's Inbox and an OK resumes it.
                task_park.park(task_id=surface.removeprefix("task:"), owner=background[0], tool=tool,
                               arguments=request.arguments, title=request.title, description=request.description,
                               origin=background[1], typed=kept_typed(request))
                _record_background(request, "parked")
                return Decision("deny", task_park.stop_instruction(tool))
        if background is not None:
            _record_background(request, "expired")
            return Decision("deny", f"Nobody answered the request to use {tool} within {_minutes(timeout)}, so it was "
                                    "not allowed. It waited in the person's Inbox; say in your reply that it did not "
                                    "happen and needs their OK next time.")
        if (outcome is None and request.kind != "question" and ask_surface.startswith("chat:")
                and not _surface_bot(ask_surface)):
            from services import chat_card_inbox
            if chat_card_inbox.enabled() and chat_card_inbox.keep(
                    session_id=ask_surface.removeprefix("chat:"), tool=tool, arguments=request.arguments,
                    title=request.title, description=request.description, typed=kept_typed(request)):
                # Moved to the Inbox, not gone (a user's field report); the turn itself is denied as before.
                _card_settle(request.id, "expired")
                return Decision("deny", chat_card_inbox.expired_reason(tool))
        return Decision("deny", _expired(outcome, tool, timeout, choices=request.choices))
    finally:
        _pending.pop(request.id, None)
        if background is not None:
            _background_waiting(surface, False)
        if outcome is not None:
            if not request.answer.done():
                _card_settle(request.id, "expired" if ended == "expired" else "cancelled")
            if waiting_task:
                _routine_wait(waiting_task, False)
            if route:
                _route_waiting(route, False)
            answered = request.answer.done() and not request.answer.cancelled()
            result = request.answer.result() if answered else None
            _bot_log(outcome, getattr(result, "behavior", "deny") if answered else "expired",
                     "asked" if answered else "timeout", "owner" if answered else "timeout", target=target,
                     scope=((result.rule or {}).get("scope") if answered and getattr(result, "rule", None) else None))
        if _channels.get(request.surface) is queue and queue is not None:
            queue.put_nowait({"permission_closed": request.id})


def _minutes(seconds: float) -> str:
    minutes = max(1, round(seconds / 60))
    return f"{minutes} minute{'s' if minutes != 1 else ''}"


def _record_background(request: "Request", outcome: str) -> None:
    try:
        data = _load()
        _record(data, {"decision": outcome, "source": "background", "surface": request.surface, "tool": request.tool,
                       "kind": request.kind, "request_id": request.id})
        _save(data)
    except Exception:
        pass


def _delegated_wait() -> float:
    from core import bot_policy
    return bot_policy.DELEGATED_WAIT_SECONDS


def _route_waiting(route: dict, waiting: bool, title: str = "") -> None:
    """The delegating thread's hand-off chip says the teammate waits for the person (services/agent_handoff.py)."""
    if not route.get("card_id"):
        return
    try:
        from services import agent_handoff
        agent_handoff.mark_waiting(route["card_id"], f"Needs your OK: {title}. Answer it in your Inbox." if waiting else "")
    except Exception:
        import logging
        logging.getLogger(__name__).exception("could not mark the hand-off as waiting")


_reported: dict = {}
REPORT_EVERY_SECONDS = 3600


def _cannot_ask(outcome, tool: str) -> str:
    """Nobody could be asked about a bot's step (Bot team approvals, 2026-11-11). The step never fails silently:
    the bot is told exactly why and what fixes it, and the person gets one Inbox note per bot and tool an hour."""
    from services.agent_service import agent_service
    bot = agent_service.get(outcome.bot_id) or {"name": "This bot"}
    name, label = bot.get("name") or "This bot", outcome.op.label if outcome.op else tool
    if getattr(outcome, "mode", None) == "full":
        # Raising the level does nothing here: at Full an action asks only when it is one that always asks (a send, a
        # post or a hand-off after the run read outside content) or a read-and-draft or team limit applies.
        fix = (f"Open {name}'s conversation and do this there, where you can answer, or answer from your Inbox next "
               f"time. {name} is already at Full, so a higher approval level changes nothing: this kind of step asks "
               "after a run has read outside content such as an email or a web page.")
    else:
        fix = (f"Open {name}'s conversation and ask again while you are there, or answer from your Inbox next time. "
               f"To let {name} do this without asking, raise its approval in its Permissions.")
    reason = (f"{tool} needs permission and this surface cannot ask: nobody was watching, so {label} did not run. "
              f"{outcome.reason} Fix: {fix}")
    key = (outcome.bot_id, label)
    now = time.time()
    if now - _reported.get(key, 0) >= REPORT_EVERY_SECONDS:
        _reported[key] = now
        try:
            item = agent_service.add_item(outcome.bot_id, "report", f"{name} could not ask you about {label}",
                                          f"{name} wanted to use {label}. {outcome.reason} Nobody was watching, so it "
                                          f"did not run and {name} was told why. Fix: {fix}")
            agent_service.notify(item)
        except Exception:
            import logging
            logging.getLogger(__name__).exception("could not report a step nobody could approve")
    return reason


def _join_pending(outcome, surface: str, tool: str, target, arguments=None):
    """A live request from the same bot and run for exactly the same call, still waiting, or None. Only a change
    inside Kairos (an edit or a draft) is ever joined, and only when every argument is identical: two calls that
    differ in any argument, or any send, deletion, command or unknown action, each get their own card (review
    finding, 2026-11-11)."""
    from core import bot_policy
    op = outcome.op
    if op is None or op.kind not in (bot_policy.EDIT, bot_policy.DRAFT) or op.destructive:
        return None
    for request in _pending.values():
        bot = request.bot or {}
        if (request.kind == "permission" and not request.answer.done() and request.surface == surface
                and request.tool == tool and request.target == target and bot.get("bot_id") == outcome.bot_id
                and bot.get("run_id") == ((outcome.run or {}).get("run_id"))
                and bot.get("tool_kind") == op.kind and _same_arguments(request.arguments, arguments)):
            return request
    return None


def _same_arguments(a, b) -> bool:
    try:
        return json.dumps(a, sort_keys=True, default=str) == json.dumps(b, sort_keys=True, default=str)
    except (TypeError, ValueError):
        return False


async def _await_joined(request, outcome, surface, tool, arguments, agent_id, mcp, is_admin, bot_context, target,
                        timeout) -> Decision:
    request.joined = getattr(request, "joined", 1) + 1
    try:
        from core import bot_policy
        store = bot_policy.cards()
        if store is not None and hasattr(store, "update_summary_for_request"):
            store.update_summary_for_request(request.id, f"{request.description} This run asked {request.joined} "
                                                         "times for this at once. One answer covers them all.")
    except Exception:
        pass
    try:
        decision = await asyncio.wait_for(asyncio.shield(request.answer), timeout=max(1, request.expires_at - time.time()))
    except asyncio.TimeoutError:
        _bot_log(outcome, "expired", "timeout", "timeout", target=target)
        return Decision("deny", _expired(outcome, tool, timeout))
    if decision.behavior == "allow":
        again = ceiling_denial(surface, tool, arguments, agent_id, mcp, is_admin)
        if again is not None:
            return again
        from core import bot_policy
        stale = bot_policy.live_denial(outcome.bot_id, outcome.thread_id, outcome)
        if stale:
            return Decision("deny", stale)
    _bot_log(outcome, decision.behavior, "asked-batch", "owner", target=target)
    return Decision(decision.behavior, decision.reason, decision.rule)


def _card_service_ready() -> bool:
    from core import bot_policy
    return bot_policy.cards() is not None


def _expired(outcome, tool: str, timeout: float, choices: list | None = None) -> str:
    """A request nobody answered in time, with the setting that lets this step go ahead next time (field-report list item 2,
    2026-12-02: a routine's note save "timed out waiting for approval" and said nothing about why or what to change)."""
    wait = f"{int(timeout) // 60} minutes" if timeout >= 120 else f"{int(timeout)} seconds"
    said = f"Nobody answered the request to use {tool} within {wait}, so it was not allowed."
    if outcome is None:
        if not any(c.get("scope") in ("session", "forever") for c in choices or [] if isinstance(c, dict)):
            # Its card offered only Allow once or Deny (a step that always asks): no rule would let it go ahead.
            return f"{said} This kind of step asks every time, so answer its card while it waits."
        return (f"{said} To let it go ahead without asking, choose Always allow on its card next time, or add an allow "
                "rule in Settings > Permissions.")
    from core import bot_policy
    try:
        from services.agent_service import agent_service
        name = (agent_service.get(outcome.bot_id) or {}).get("name") or "this bot"
    except Exception:  # noqa: BLE001 - the advice still reads without the name
        name = "this bot"
    op = outcome.op
    if op is not None and op.kind in (bot_policy.OUTBOUND, bot_policy.DESTRUCTIVE, bot_policy.OPAQUE) \
            or getattr(outcome, "mode", None) == "full" or outcome.source == "explicit-review":
        return (f"{said} This kind of step (a send, a deletion, or an action after reading outside content) asks you at "
                f"every level, so answer its card in your Inbox while it waits.")
    if op is not None and op.kind in (bot_policy.EDIT, bot_policy.DRAFT) and op.scope in ("internal", "file", ""):
        level = "Edits"
    else:
        level = "Full"
    return (f"{said} To let {name} do this without asking, raise its approval level to {level} in {name}'s "
            "Permissions, or answer its card in your Inbox while it waits.")


def _unattended_wait() -> float:
    from core import bot_policy
    return bot_policy.UNATTENDED_WAIT_SECONDS


def _routine_wait(task_id: str, waiting: bool, reason: str = "") -> None:
    try:
        from core import bot_routine_runner
        if waiting:
            bot_routine_runner.mark_waiting(task_id, reason)
        else:
            bot_routine_runner.clear_waiting(task_id)
    except Exception:
        pass


async def gate_bot_call(ctx, name: str, args: dict | None, provider: str | None = None) -> Decision:
    """The pre-execution gate for a bot's registry call (core/tool_registry.py), before its handler runs.
    Reads and ordinary chats pass. Everything else gets the approval level's answer through decide(),
    so there is one gate. A handler's own check inside the call is covered by this approval."""
    if not getattr(ctx, "agent_id", None):
        return Decision("allow", "")
    from core import bot_policy
    arguments = args if isinstance(args, dict) else {}
    if name in ("send_email", "draft_email"):
        from core import email_attachments
        email_attachments._CARD_PLAN.set(None)   # only this call's own card may hand its file list to the handler
    scoped = _scope_denial(ctx.agent_id, name, arguments)   # reads too: the scope is what the card's work may see
    if scoped is not None:
        return scoped
    if bot_policy.classify(name, arguments).kind == bot_policy.READ:
        return Decision("allow", "")
    if name == "send_email" and getattr(getattr(ctx, "turn_taint", None), "tainted", False):
        # Its handler asks with the sender, recipients and message itself (explicit review on a turn that read outside
        # content, with the grant ceiling checked again there); asking here too would put two cards before one send.
        return Decision("allow", "")
    if name.startswith("google_"):
        from core import google_chat_tools
        if google_chat_tools.always_ask_name(name, arguments):
            # Same as a tainted send: the handler's own card (a deletion, share, publish or invitation) is the one ask.
            return Decision("allow", "")
    if name.startswith("microsoft_"):
        from core import microsoft_chat_tools
        if microsoft_chat_tools.handler_asks(name, arguments):
            return Decision("allow", "")   # the handler's own card is the one ask (always-ask, or a meeting update)
    if name in _mac_tools.ASKING:
        return Decision("allow", "")   # the handler's own card is the one ask, and its id goes to the Mac with the call
    per_call = PER_CALL_REVIEW.get(name)
    title, description = per_call(arguments) if per_call else (f"Let this bot use {name}", "")
    if name in ("send_email", "draft_email"):
        # The card says who it goes to and names every attachment with its size (field-report list item 4, 2026-12-02;
        # a draft's card too, review S4).
        from core import email_attachments
        title, description = await email_attachments.describe_send(ctx, arguments, draft=name == "draft_email")
    return await decide(surface=ctx.permission_surface, tool=name, arguments=arguments,
                        title=title, description=description, is_admin=ctx.is_admin, agent_id=ctx.agent_id,
                        force_prompt=bool(per_call) or bool(getattr(getattr(ctx, "turn_taint", None), "tainted", False)),
                        bot_context={"outer": True, "invocation_id": getattr(ctx, "invocation_id", None),
                                     "provider": provider,
                                     "tainted": bool(getattr(getattr(ctx, "turn_taint", None), "tainted", False))})


def finish_bot_call(decision: "Decision | None", bot_id: str | None, result) -> None:
    """A gated call has run: settle the allowance unit it took, if any."""
    if decision is not None and bot_id:
        from core import bot_policy
        bot_policy.clear_inflight(bot_id)       # the call is over: its cover for inner checks ends with it
        if getattr(decision, "invocation_id", None):
            bot_policy.finish(decision.owner, bot_id, decision.invocation_id, result)


TYPED_LIMIT = 4000


def save_typed(request_id: str, text: str) -> bool:
    """Keep what the person has typed on a waiting card (card_typed_keep). False when nothing is waiting there."""
    from core import host_features
    request = pending_request(request_id)
    if request is None or not host_features.enabled("card_typed_keep"):
        return False
    request.typed = str(text or "")[:TYPED_LIMIT]
    return True


def kept_typed(request) -> str:
    from core import host_features
    return request.typed if host_features.enabled("card_typed_keep") else ""


def pending_request(request_id: str):
    request = _pending.get(request_id)
    return request if request and not request.answer.done() and request.expires_at > time.time() else None


def pending_for(surface: str) -> list[dict]:
    return [r.payload() for r in _pending.values() if r.surface == surface and pending_request(r.id)]


def _default_choices(tool: str, target: str | None) -> list[dict]:
    """What the person is offered. Always-grants state their own scope in
    words, so nobody clicks "always" without seeing what it covers."""
    choices = [{"id": "once", "label": "Allow once", "behavior": "allow", "scope": "once"}]
    if target:
        choices.append({"id": "session", "label": f"Always in this chat ({target})",
                        "behavior": "allow", "scope": "session"})
        choices.append({"id": "forever", "label": f"Always allow {target}",
                        "behavior": "allow", "scope": "forever"})
    choices.append({"id": "reject", "label": "Reject", "behavior": "deny", "scope": "once"})
    return choices


def answer(request_id: str, choice_id: str, user: str, via: str | None = None) -> bool:
    """Resolve a pending request. Request ids are server-made, so a model
    cannot answer its own question by guessing one. `via` "text": answered in the
    person's own typed words (services/chat_text_controls.py), kept in the audit
    so a typed approval can be told from a clicked one (review L2, 2026-11-30)."""
    request = pending_request(request_id)
    if request is None or request.kind == "question":
        return False
    choice = next((item for item in request.choices if item["id"] == choice_id), None)
    if choice is None:
        return False
    rule = None
    bot = request.bot or {}
    if choice["scope"] == "command":
        # Only the exact command, in the folder and on the AI the person was shown.
        from core import bot_policy
        try:
            bot_policy.add_command_rule(bot.get("bot_id"), bot.get("command"), bot.get("cwd"), bot.get("provider"),
                                        by=user, request_id=request_id)
        except bot_policy.PolicyError:
            return False
    elif choice["scope"] == "team":
        # This tool, for the asking bot's team (its members at the time of each later call), for the kind of
        # operation that was approved and, for a multi-action tool, the same action: never a different one.
        from core import bot_policy
        team = bot_policy.team_of(bot.get("bot_id"))
        op = bot_policy.classify(request.tool, request.arguments)
        if not team or not bot_policy.safe_operation(op) or op.kind == bot_policy.READ:
            return False
        action = request.arguments.get("action") if isinstance(request.arguments.get("action"), str) else None
        rule = {"id": uuid.uuid4().hex, "tool": request.tool, "content": None, "behavior": "allow", "scope": "forever",
                "granted_at": time.time(), "granted_by": user, "source": "asked-team", "team_id": team["id"],
                "team_name": team.get("name"), "op_kind": op.kind, "action": action}
        _remember(rule, request.surface)
    elif choice["scope"] in ("session", "forever"):
        rule = {"id": uuid.uuid4().hex, "tool": request.tool, "content": request.target,
                "behavior": choice["behavior"], "scope": choice["scope"], "granted_at": time.time(),
                "granted_by": user, "source": "asked"}
        if bot.get("bot_id"):
            rule["bot_id"] = bot["bot_id"]
        _remember(rule, request.surface)
    data = _load()
    _record(data, {"decision": choice["behavior"], "tool": request.tool, "content": request.target,
                   "scope": choice["scope"], "by": user, "request_id": request_id, **({"via": via} if via else {})})
    _save(data)
    reason = ("Allowed by the owner." if choice["behavior"] == "allow"
              else f"{request.tool} was refused by the owner.")
    request.answer.set_result(Decision(choice["behavior"], reason, rule, request_id=request_id))
    return True


@dataclass(frozen=True)
class QuestionOutcome:
    status: str
    answers: dict | None = None
    reason: str = ""


def normalize_questions(raw) -> list[dict] | None:
    if not isinstance(raw, list) or not 1 <= len(raw) <= 4:
        return None
    result, seen = [], set()
    for item in raw:
        if not isinstance(item, dict):
            return None
        text = item.get("question")
        if not isinstance(text, str) or not text.strip() or len(text.strip()) > 2000:
            return None
        text = text.strip()
        if text in seen:
            return None
        seen.add(text)
        options = item.get("options", [])
        if not isinstance(options, list) or len(options) > 8:
            return None
        normalized, labels = [], set()
        for option in options:
            if not isinstance(option, dict) or not isinstance(option.get("label"), str):
                return None
            label = option["label"].strip()[:200]
            if not label or label in labels:
                return None
            labels.add(label)
            description = option.get("description", "")
            normalized.append({"label": label, "description": description.strip()[:500] if isinstance(description, str) else ""})
        header = item.get("header", "")
        result.append({"question": text, "header": header.strip()[:40] if isinstance(header, str) else "",
                       "multiSelect": item.get("multiSelect") is True, "options": normalized})
    return result


def _open_question(*, surface, tool, questions, timeout):
    queue = _ask_queue(surface)
    background = background_owner(surface) if queue is None else None
    if queue is None and background is None:
        return None, None
    if background is not None:
        # Nobody is watching: the question waits in the owner's Inbox, as long as an unattended approval does.
        timeout = max(timeout, _unattended_wait())
    request = Request(id=uuid.uuid4().hex, surface=surface, tool=tool, target=None,
                      arguments={}, title="Waiting for your response", description="", choices=[],
                      kind="question", questions=questions, expires_at=time.time() + timeout)
    if background is not None:
        request.background, request.owner, request.origin = True, background[0], background[1]
    _pending[request.id] = request
    if queue is not None:
        queue.put_nowait(request.payload())
    else:
        _background_waiting(surface, True, "a question", request.origin)
    _question_card(request)
    return request, queue


def _question_card(request) -> None:
    """A bot's question gets a durable card too, so a reload shows it (services/bot_cards.py)."""
    try:
        bot = _surface_bot(request.surface)
        if not bot:
            return
        from core import bot_policy
        store = bot_policy.cards()
        if store is None:
            return
        session_id = request.surface.removeprefix("chat:") if request.surface.startswith("chat:") else None
        session = bot_policy._session(session_id) or {}
        store.open_from_payload(request.payload(), owner=session.get("owner_user"), bot_id=bot, thread_id=session_id,
                                generation=bot_policy.generation(session_id))
    except Exception:
        import logging
        logging.getLogger(__name__).exception("could not open the question card")


def _close_question(request, queue):
    if request and _pending.pop(request.id, None) is not None:
        if request.background:
            _background_waiting(request.surface, False)
        done = request.answer.done() and not request.answer.cancelled()
        status = getattr(request.answer.result(), "status", "") if done else ""
        _card_settle(request.id, status if status in ("answered", "skipped") else "cancelled")
        if queue is not None and _channels.get(request.surface) is queue:
            queue.put_nowait({"permission_closed": request.id})


async def _wait_question(request, queue, timeout):
    if request is None:
        return QuestionOutcome("unavailable", reason="Nobody is here to answer questions in this run.")
    timeout = max(1.0, request.expires_at - request.created_at)
    try:
        return await asyncio.wait_for(asyncio.shield(request.answer), timeout=timeout)
    except asyncio.TimeoutError:
        if request.background:
            _record_background(request, "expired")
            return QuestionOutcome("timeout", reason=f"Nobody answered within {_minutes(timeout)}. The question "
                                                     "waited in the person's Inbox.")
        return QuestionOutcome("timeout", reason="Nobody answered within 30 minutes.")
    finally:
        _close_question(request, queue)


async def ask(*, surface, tool, questions, timeout=QUESTION_TIMEOUT_SECONDS) -> QuestionOutcome:
    surface = resolve_surface(surface)
    request, queue = _open_question(surface=surface, tool=tool, questions=questions, timeout=timeout)
    return await _wait_question(request, queue, timeout)


def ask_later(*, surface, agent_id, raw_questions, tool, timeout=QUESTION_TIMEOUT_SECONDS) -> asyncio.Task:
    """Enqueue before returning, then apply the same policy as ask_person."""
    surface = resolve_surface(surface)
    questions, refusal = _prepare_question(surface, agent_id, raw_questions, tool)
    request, queue = (None, None) if refusal else _open_question(
        surface=surface, tool=tool, questions=questions, timeout=timeout)

    async def wait():
        if refusal:
            return refusal
        return _question_message(await _wait_question(request, queue, timeout), agent_id)

    task = asyncio.create_task(wait())
    # Cancellation before the coroutine starts must close the card too.
    task.add_done_callback(lambda _: _close_question(request, queue))
    return task


def waiting(surface: str) -> bool:
    return any(r.surface == surface and pending_request(r.id) for r in _pending.values())


def respond(request_id, *, answers: dict | None, skip: bool, user: str) -> str | None:
    request = pending_request(request_id)
    if request is None or request.kind != "question":
        return "That question is no longer waiting for an answer."
    cleaned = {}
    if not skip:
        questions = request.questions or []
        if not isinstance(answers, dict) or set(answers) != {q["question"] for q in questions}:
            return "Answer every question, with no extra answers."
        def valid(value):
            return isinstance(value, str) and bool(value.strip()) and len(value.strip()) <= 4000
        for question in questions:
            value = answers[question["question"]]
            if isinstance(value, str) and valid(value):
                cleaned[question["question"]] = value.strip()
            elif (question["multiSelect"] and isinstance(value, list) and
                  1 <= len(value) <= len(question["options"]) + 1 and all(valid(v) for v in value) and
                  len({v.strip() for v in value}) == len(value)):
                cleaned[question["question"]] = [v.strip() for v in value]
            else:
                return "Each question needs a valid, non-empty answer."
    status = "skipped" if skip else "answered"
    data = _load()
    _record(data, {"decision": status, "tool": request.tool, "kind": "question", "by": user, "request_id": request_id})
    _save(data)
    request.answer.set_result(QuestionOutcome(status, answers=None if skip else cleaned))
    return None


def _nobody_message(agent_id):
    return ("Nobody is watching this run live, so a question cannot be answered here. Use agent_ask to put it in the person's inbox, then finish what you can."
            if agent_id else "Nobody is here to answer questions in this run. Continue with your best judgment and say what you assumed.")


def _prepare_question(surface, agent_id, raw_questions, tool):
    questions = normalize_questions(raw_questions)
    if questions is None:
        return None, QuestionOutcome("malformed", reason=f"{tool} needs 1 to 4 questions, each with question text and at most 8 distinct options.")
    if agent_id:
        from core import bot_policy
        from services.content_studio import team as studio_team
        if studio_team.without_prompts(agent_id, bot_policy.run_context(agent_id) or bot_policy.ask_route(surface)):
            return None, QuestionOutcome("unavailable", reason=studio_team.DEFER_WITHOUT_PROMPT)
    surface = resolve_surface(surface)
    if not surface.startswith("chat:") and background_owner(surface) is None:
        return None, QuestionOutcome("unavailable", reason=_nobody_message(agent_id))
    return questions, None


def _question_message(outcome, agent_id):
    if outcome.status == "answered":
        return outcome
    messages = {
        "skipped": "The person skipped this question without answering. Continue with your best judgment and say what you assumed, or ask again in plain text.",
        "timeout": f"{outcome.reason or 'Nobody answered within 30 minutes.'} Continue with your best judgment and say what you assumed.",
    }
    return QuestionOutcome(outcome.status, reason=messages.get(outcome.status, _nobody_message(agent_id)))


async def ask_person(*, surface: str, agent_id: str | None, raw_questions, tool: str) -> QuestionOutcome:
    """Shared question policy for native Claude and registry tools."""
    surface = resolve_surface(surface)
    questions, refusal = _prepare_question(surface, agent_id, raw_questions, tool)
    if refusal:
        return refusal
    return _question_message(await ask(surface=surface, tool=tool, questions=questions), agent_id)
