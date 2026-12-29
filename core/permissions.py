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
import contextvars
import json
import logging
import os
import time
import uuid
from dataclasses import dataclass, field

from core import accounts
from core.atomic_io import StoreBusy, read_store, write_json_atomic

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
    # What the description had to shorten, in full: [{label, value}], opened with Show all (a mailing's every text).
    whole: list | None = None
    # A connected app's call that may cost something or carries a file (core/app_spend.py `question`): the app's face, what it
    # is about to make, the app's own price, the files, whether the app's page asks. For the card; judged by nobody.
    shown: dict | None = None
    # The channel of the piece of work that asked, when it shows its questions itself (OwnChannel).
    own: object | None = None

    def payload(self) -> dict:
        """What the surface shows. Text only - never markup, never executed."""
        if self.kind == "question":
            return {"id": self.id, "kind": self.kind, "tool": self.tool,
                    "title": "Waiting for your response", "questions": self.questions,
                    "choices": [], "arguments": {}, "expires_at": self.expires_at}
        return {"kind": self.kind, "id": self.id, "tool": self.tool, "target": self.target,
                "title": self.title, "description": self.description,
                "arguments": _clip(self.arguments, 100000 if self.tool == "creative_tools" else 4000), "choices": self.choices,
                "expires_at": self.expires_at, **({"whole": whole} if (whole := self.whole or self._shortened()) else {}), **(self.shown or {})}

    def _shortened(self) -> list[dict] | None:
        """The whole request, part by part, for Show all: when the card cuts it off (a bot's card does so sooner), so nobody
        says yes to a text they could not read to its end."""
        from services.bot_cards import MAX_DETAIL_VALUE
        if len(_clip(self.arguments, 100000)) <= (MAX_DETAIL_VALUE if self.bot else 4000):
            return None
        return [{"label": str(name), "value": _clip(value, 250_000)} for name, value in self.arguments.items() if value not in (None, "", [], {})]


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
    # Set when this deny parked the step for the person (services/parked_steps.py, full_autonomy): the parked row's id.
    parked: str | None = None
    # Set when a yes from the Inbox to this exact kept step let it through: its row, for `hand_back`.
    kept: str | None = None


def _clip(value, limit=4000):
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, default=str)
    return text if len(text) <= limit else text[:limit] + "…"


def permissions_file() -> str:
    return PERMISSIONS_FILE or accounts.path("permissions.json")


# Audit lines that could not be written yet, each with its file: the next save writes them.
_late: list[tuple[str, dict]] = []


def _load() -> dict:
    """The saved rules, the audit and what was seeded. Raises StoreBusy while another program holds the file: read as
    empty, the next audit line would save that, and every rule the person made or took back would be gone."""
    path = permissions_file()
    data = read_store(path, {})
    data.setdefault("rules", [])
    data.setdefault("audit", [])
    data.setdefault("seeded", [])
    data["audit"].extend(entry for place, entry in _late if place == path)
    return data


def _save(data: dict) -> None:
    path, written = permissions_file(), {id(entry) for entry in data["audit"]}
    data["audit"] = data["audit"][-AUDIT_LIMIT:]
    try:
        write_json_atomic(path, data)
    except PermissionError as problem:
        raise StoreBusy(path, problem) from None
    _late[:] = [row for row in _late if row[0] != path or id(row[1]) not in written]


def _note(entry: dict) -> None:
    """One audit line for something that has happened. When the file cannot be read or written now the line waits for the
    next save, and whoever reports it goes on."""
    entry = {"at": time.time(), **entry}
    try:
        data = _load()
        data["audit"].append(entry)
        _save(data)
    except accounts.NoAccount:
        logging.getLogger(__name__).warning("an audit line with nobody signed in: %s", entry.get("decision"))
    except OSError as problem:
        _late.append((permissions_file(), entry))
        del _late[:-AUDIT_LIMIT]
        logging.getLogger(__name__).warning("an audit line waits for the next save: %s", problem)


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
    content = (f"{arguments.get('action', '')} {arguments.get('url', '')}".strip()
               if tool == "computer" else derive_target(tool, arguments))
    _note({"decision": outcome, "tool": tool, "effect": effect, "content": content, "by": by})


def record_event(entry: dict) -> None:
    """Any other decision worth keeping in the same audit trail, such as a
    terminal being paired or revoked (core/cli_access.py)."""
    _note(entry)


def record_mode_change(session_id: str, mode: str, user: str, via: str | None = None) -> None:
    """`via` says how, when it was not the header's pill: "text" for the person's own typed words
    (services/chat_text_controls.py, 2026-11-30)."""
    _note({"decision": "chat_mode_changed", "session_id": session_id, "mode": mode, "by": user, **({"via": via} if via else {})})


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
    queue = asyncio.Queue()
    _channels[surface] = queue
    return queue


class OwnChannel(asyncio.Queue):
    """Where one piece of work shows its own questions: a call of a connected app's page (routes/app_result_routes.py). Only
    what runs in `context()` asks here, and only about this surface. The surface's own channel is neither opened nor closed by
    it: what a turn, a bot or anybody else asks there never comes here, and the end of a turn leaves what stands here alone.
    It changes where a question shows and for how long, never whether there is one."""

    def __init__(self, surface: str):
        super().__init__()
        self.surface, self.open = surface, True

    def context(self) -> contextvars.Context:
        own = contextvars.copy_context()
        own.run(_OWN.set, self)
        return own

    def close(self) -> None:
        """Nobody looks here any more: what still stands is refused."""
        self.open = False
        _window_closed([item for item in _pending.values() if item.own is self])


_OWN: contextvars.ContextVar = contextvars.ContextVar("own_channel", default=None)


def _shows(request, queue) -> bool:
    """Whether the channel this was asked in is still there to be told that it is over."""
    return queue is not None and (request.own is queue or _channels.get(request.surface) is queue)


def close_channel(surface: str) -> None:
    _channels.pop(surface, None)
    # A background request never needed this window: it waits in the Inbox until answered or timed out. One with a channel of
    # its own stands in that.
    _window_closed([item for item in _pending.values() if item.surface == surface and not item.background and item.own is None])


def _window_closed(requests: list) -> None:
    for request in requests:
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


def _asks_for_itself(surface: str) -> bool:
    """Whether the work that asks now shows its questions itself (OwnChannel), also once its channel is closed."""
    own = _OWN.get()
    return own is not None and own.surface == surface


def _ask_queue(surface: str):
    """Where a request on this surface is shown: its open channel. A turn nobody started by hand (a nested chat's
    turn, services/chat_family.py) opens one but counts as watched only while the person has that chat open
    (core/chat_watch.py, review N5); otherwise None, and the request waits in the owner's Inbox."""
    own = _OWN.get()
    if own is not None and own.open and own.surface == surface:
        return own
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


def _owner_shown(surface: str, background: tuple | None) -> str | None:
    """Whose card this is, for what it may name: the unattended work's owner, else the chat's."""
    if background is not None:
        return background[0]
    from core.session_manager import session_manager
    return (session_manager.get_session(surface.removeprefix("chat:")) or {}).get("owner_user") if surface.startswith("chat:") else None


def background_requests(owner: str) -> list[dict]:
    """The owner's background requests still waiting, for the Inbox (services/bot_attention.py)."""
    return [{**request.payload(), "surface": request.surface, "origin": request.origin, "created_at": request.created_at}
            for request in list(_pending.values())
            if request.background and accounts.same_person(request.owner, owner) and pending_request(request.id)]


def cards_of(owner: str, **mark) -> list[dict]:
    """What waits for this person's answer about one connected account of theirs and carries these fields on its card (`shown`), for the
    place it is about: the same request, answered at the same route, whoever else shows it."""
    return [request.payload() for request in list(_pending.values())
            if request.tool == "creative_tools" and request.arguments.get("account_owner") == owner and pending_request(request.id)
            and all((request.shown or {}).get(key) == value for key, value in mark.items())]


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
        _note({"decision": "deny", "source": "kill_switch", "surface": surface, "tool": tool})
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
        from core import chat_bot
        return chat_bot.answering(session_manager.get_session(surface.removeprefix("chat:")))   # an attached bot's turn too
    return None


def _scope_denial(bot: str, tool: str, arguments, *, mcp: tuple | None = None,
                  surface: str = "") -> "Decision | None":
    """A card run under an input scope (2.4.0 Bots §2, host feature card_input_scope) reads and writes inside its
    folders only. Off, or for a card without a scope, nothing changes. A bot answering in an ordinary chat keeps to that
    chat's project (core/chat_bot.py)."""
    from core import chat_bot
    from services import bot_access_revoke, bot_outward, bot_team_dispatch
    chat = surface.removeprefix("chat:") if surface.startswith("chat:") else None
    rules = (   # the first rule that refuses answers, and the log names it
        ("access_removed", lambda: bot_access_revoke.denial(bot, bot_team_dispatch._current_card())),
        ("bot_outward", lambda: bot_outward.denial(bot, tool, arguments, mcp)),
        ("card_input_scope", lambda: bot_team_dispatch.scope_denial(bot, tool, arguments)),
        ("chat_project", lambda: chat_bot.scope_denial(bot, chat, tool, arguments)),
    )
    source, reason = next(((name, said) for name, rule in rules if (said := rule())), ("", None))
    if reason is None:
        return None
    _note({"decision": "deny", "source": source, "surface": surface, "tool": tool})
    return Decision("deny", reason)


def ceiling_denial(surface: str, tool: str, arguments: dict, agent_id: str | None = None,
                   mcp: tuple | None = None, is_admin: bool = False) -> "Decision | None":
    """A deny when the bot's grants forbid this call, however the approval level would answer."""
    bot = agent_id or _surface_bot(surface)
    if not bot:
        return None
    scoped = _scope_denial(bot, tool, arguments, mcp=mcp, surface=surface)
    if scoped is not None:
        return scoped
    from services import bot_grants
    # Execution rights (admin-only tools) are judged at each call site from the trusted context; the
    # `is_admin` argument here is whatever the asking code passed, so it is not used to narrow the ceiling.
    reason = bot_grants.ceiling_denial(bot, tool, arguments, is_admin=True, mcp=mcp)
    if reason is None:
        return None
    _note({"decision": "deny", "source": "grant_ceiling", "surface": surface, "tool": tool})
    return Decision("deny", reason)


EXPLICIT_REVIEW_TOOLS = frozenset({"save_skill", "add_mcp_server", "forge_app_start", "model_setup_install",
                                   "forge_git_push", "forge_git_merge", "hand_to_agent", "coordinate_bots",
                                   "post_to_room", "computer_local_app", "creative_tools", "send_file_to_app", "folder_access",
                                   "dial_someone", "send_email", "manage_email_filter", "schedule_email", "send_email_batch"})
# send_email joined 2026-11-16 with the email reader: a turn that read outside content (an email above all) asks before
# any send, at every bot level and in an admin's Auto chat too. A clean turn keeps its usual approval path. schedule_email and
# send_email_batch (2026-12-23) ask every time: their own words say the person approves the list.

# Deleting a meeting with guests is asked under its own name (..._calendar_cancel): the guests hear of it.
# Google changes that delete, share, publish or invite (core/google_chat_tools.py, 2026-12-02, when runs and bots got the
# Google tools). A run or a bot always asks a person for these, at Full too; a chat asks after outside content.
GOOGLE_ALWAYS_ASK = frozenset({
    "google_drive_delete", "google_drive_trash", "google_drive_share", "google_drive_update_permission",
    "google_drive_revoke", "google_sheets_clear", "google_sheets_batch_delete", "google_forms_publish",
    "google_forms_batch_delete", "google_calendar_delete", "google_calendar_cancel", "google_calendar_invite"})
EXPLICIT_REVIEW_TOOLS = EXPLICIT_REVIEW_TOOLS | GOOGLE_ALWAYS_ASK
# The same for Microsoft 365 (core/microsoft_chat_tools.py, 2026-12-03): deleting files or events, sharing, links,
# removing a share, and invitations (an event with attendees, or a change to one that has them).
MICROSOFT_ALWAYS_ASK = frozenset({
    "microsoft_files_delete", "microsoft_files_share", "microsoft_files_link", "microsoft_files_unshare",
    "microsoft_calendar_delete", "microsoft_calendar_cancel", "microsoft_calendar_invite"})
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
# Kip's full-access changes (services/kip_full_access.py, on unless the owner turned it off): on a turn that read outside text they ask the
# person, and his standing grant does not stand in (force_prompt skips saved rules). At Full with full_autonomy its table decides:
# changing another bot asks (row outside-bot); a message to a chat and one of his few settings (SETTING_LABELS) go ahead by design.
from services import kip_full_access as _kip_full  # noqa: E402  (pure data at import: no cycle)
EXPLICIT_REVIEW_TOOLS = EXPLICIT_REVIEW_TOOLS | _kip_full.WRITE_TOOLS
# A setting changed from a chat (services/chat_settings.py, host feature settings_from_chat): a safety setting asks at every
# level each time, and any setting asks on a turn that read outside text. The handler asks itself, once.
EXPLICIT_REVIEW_TOOLS = EXPLICIT_REVIEW_TOOLS | {"change_setting"}
# A bot's own instructions, name and model (row outside-bot): the same, in a turn that read outside text.
from core import full_autonomy as _full_autonomy  # noqa: E402  (pure data at import: no cycle)
EXPLICIT_REVIEW_TOOLS = EXPLICIT_REVIEW_TOOLS | _full_autonomy.BOT_CHANGES | _full_autonomy.LASTING_WORDS
# What nothing brings back: the same, in a plain chat and in Auto too.
EXPLICIT_REVIEW_TOOLS = EXPLICIT_REVIEW_TOOLS | _full_autonomy.NO_WAY_BACK | _full_autonomy.STANDING
# Steps that ask in their own code after outside content because their effect outlasts the turn: which project's instructions a
# chat follows, whom nothing is sent to, what every design is offered, the source of an added tab. Without a place here a chat on
# Full access would answer them itself (scripts/test_asks_in_full_access.py reads the code for a new one).
EXPLICIT_REVIEW_TOOLS = EXPLICIT_REVIEW_TOOLS | {"file_chats", "defer_contact", "design_system_save", "write_custom_tab_source"}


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
        meta = {"surface": request.surface, "owner": request.owner, "own": request.own is not None, **(request.bot or {})}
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
    """The one gate (`_judged`). While its saved permissions cannot be read it refuses every step, before anything is
    used up or written: nobody can say what the person allowed, or took back. A step the person approved in the Inbox
    is used up only when the answer is yes; after any other end it is theirs to use again."""
    taken, answered = [], None
    token = _TAKEN.set(taken)
    try:
        try:
            _load()
        except accounts.NoAccount:
            pass    # a terminal that pairs before any sign-in: nobody's rules apply to it, `_judged` asks the person
        answered = await _judged(surface=surface, tool=tool, arguments=arguments, **kwargs)
        return answered
    except StoreBusy as busy:
        what = "its saved permissions" if busy.path == permissions_file() else "what it needs to judge this step"
        return Decision("deny", f"Not done: Kairos could not read {what}. {busy}")
    except PermissionError as refused:
        name = refused.filename2 or refused.filename or "a file"
        return Decision("deny", f"Not done: Kairos could not save what it needs to judge this step. {StoreBusy(name, refused)}")
    finally:
        if answered is None or answered.behavior != "allow":
            for give_back in taken:
                give_back()
        _TAKEN.reset(token)


# What this judging has used up so far, each as the call that gives it back.
_TAKEN: contextvars.ContextVar = contextvars.ContextVar("approvals_taken", default=None)


def hand_back(decision: "Decision") -> None:
    """The step was let through by a yes from the Inbox and then refused before it did anything: that yes stands."""
    if decision.kept:
        from services import chat_card_inbox, task_park
        for kept in (chat_card_inbox, task_park):
            kept.give_back(decision.kept)


def _take(module, ident) -> bool:
    """An approved step was found and marked as used (`ident`, its row). Given back when the step may not go after all."""
    if not ident:
        return False
    if _TAKEN.get() is not None:
        _TAKEN.get().append(lambda: module.give_back(ident))
    return True


async def _judged(*, surface: str, tool: str, arguments: dict, **kwargs) -> Decision:
    """First the hard send rules (core/send_rules.py, host features): they refuse
    and never ask, so no level, saved rule or answer lifts them. Then the approval itself (`_decide`)."""
    from core import send_rules
    if send_rules.any_on():
        facts = (kwargs.get("bot_context") or {}).get("send_facts")
        held = await send_rules.refusal(resolve_surface(surface), tool, arguments, agent_id=kwargs.get("agent_id"),
                                        mcp=kwargs.get("mcp"), facts=facts)
        if held:
            return Decision("deny", held)
        if (send_rules.send_kind(tool, arguments, kwargs.get("mcp"))
                and send_rules.proves_sends(send_rules.owner_of(resolve_surface(surface), kwargs.get("agent_id")))):
            kwargs["force_prompt"] = True   # no saved rule or level stands in for a send's approval (item 25)
            kwargs["bot_context"] = {**(kwargs.get("bot_context") or {}), "every_send": True}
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


NOT_ASKED = "Not run: this needs the person's yes, and nothing they pressed asks for it."
IN_A_CALL = "this needs the person's approval on a card, and a call does not stop for one."
# A quick step of a call (services/call_reach.py): where a card would be waited for, the answer is no, and the work is handed on to
# a turn that shows it. It only ever turns a question into a no, and only until the step is over: what it started goes on as usual.
SPOKEN_STEP: contextvars.ContextVar = contextvars.ContextVar("spoken_step", default=None)


async def _decide(*, surface: str, tool: str, arguments: dict, title: str = "", description: str = "",
                  target: str | None = None, choices: list[dict] | None = None,
                  timeout: float = DEFAULT_TIMEOUT_SECONDS, is_admin: bool = False,
                  force_prompt: bool = False, agent_id: str | None = None,
                  mcp: tuple | None = None, bot_context: dict | None = None,
                  connector_mode: str | None = None, whole: list | None = None, shown: dict | None = None,
                  may_ask: bool = True) -> Decision:
    """Answer from a rule, or ask the person and wait. A bot's grant ceiling is judged first (Auto and
    Full cannot lift it); then its approval level (core/bot_policy.py), which can only narrow what the
    ceiling allows. `bot_context` is trusted caller state: provider, invocation_id, cwd, outer.
    `whole`: what the description shortens, in full, for the card's Show all. `shown`: Request.shown. `may_ask` false: where the
    person would be asked, here or in the Inbox, the answer is no and nobody is told (an app's page nobody pressed in)."""
    surface = resolve_surface(surface)
    held = _halt_refusal(surface, tool)
    if held:
        return Decision("deny", held)
    denied = ceiling_denial(surface, tool, arguments, agent_id, mcp, is_admin)
    if denied is not None:
        return denied
    hold = str((bot_context or {}).get("hold") or "")       # what the caller's checks found: an earlier yes covers it only if its card said so
    named_ids = str((bot_context or {}).get("about") or "")     # the ids of what the step names: an earlier yes is for those only
    target = target if target is not None else derive_target(tool, arguments)
    # A connector tool's mode from Settings > Connectors (core/connector_modes.py), worked out by the caller (it already
    # asks again for a non-read tool once the turn read outside text). Off refuses; Ask always asks (no saved rule stands
    # in); Allowed answers only in a chat the person is watching, never for a bot or a run nobody watches.
    if connector_mode == "off":
        return Decision("deny", f"{tool} is turned off in Settings > Connectors.")
    from core import app_spend
    # The app says there is less left than this costs: it could only be refused there. No earlier yes is used for it, the question
    # has no yes, and none in words is taken; with enough again it is asked, or an earlier yes counts, as before.
    only_no = bool(shown) and app_spend.short(shown.get("price"))
    if surface.startswith("task:") and not agent_id:
        # A step this task's owner approved while its run was parked (services/task_park.py, task_approval_park):
        # that exact step (tool and arguments), once, in a run of the same task.
        from services import task_park
        kept = "" if only_no else task_park.consume(surface.removeprefix("task:"), tool, arguments, hold, named_ids)
        if _take(task_park, kept):
            _note({"decision": "allow", "source": "parked-approval", "surface": surface, "tool": tool})
            return Decision("allow", "The owner approved this step while the run was parked.", kept=kept)
    if surface.startswith("chat:") and not agent_id:
        # A step whose card expired here and that the owner then approved from the Inbox (services/chat_card_inbox.py,
        # chat_card_inbox): that exact step, once, in this chat (never a bot's conversation).
        from services import chat_card_inbox
        kept = (chat_card_inbox.consume(surface.removeprefix("chat:"), tool, arguments, hold, named_ids)
                if chat_card_inbox.enabled() and not _surface_bot(surface) and not only_no else "")
        if _take(chat_card_inbox, kept):
            _note({"decision": "allow", "source": "inbox-approval", "surface": surface, "tool": tool})
            return Decision("allow", "The owner approved this step from the Inbox.", kept=kept)
    if (connector_mode == "allow" and surface.startswith("task:") and not agent_id and not force_prompt
            and _task_runs_connectors_unattended(surface.removeprefix("task:"), tool)):
        # The task's owner switched on "Allowed connectors run unattended" (task_connectors_unattended): a tool set to
        # Allowed runs in that plain task without asking. A send, share, post or delete still asks; the caller already
        # turned Allowed into Ask once the run read outside text.
        _note({"decision": "allow", "source": "connector_allowed_unattended", "surface": surface, "tool": tool,
               "content": target})
        return Decision("allow", "Allowed in Settings > Connectors, and this task may use it unattended.")
    if connector_mode == "ask":
        force_prompt = True
    elif (connector_mode == "allow" and surface.startswith("chat:") and not (agent_id or _surface_bot(surface))
            and _ask_queue(surface) is not None):
        # Only while the person is there: the chat's window is open, and a turn nobody started by hand (a background
        # turn, a nested chat's turn) only while they have that chat on screen (core/chat_watch.py, review N2).
        _note({"decision": "allow", "source": "connector_allowed", "tool": tool, "content": target})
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
    # A step a check holds (the same email or invitation may already be out) is the person's to answer in Auto too.
    explicit_review = force_prompt and (tool in EXPLICIT_REVIEW_TOOLS or bool(hold))
    bot_id = agent_id or _surface_bot(surface)
    if not bot_id and surface.startswith("chat:") and not explicit_review and _full_autonomy.spends(tool, arguments):
        # Money that has left cannot be called back: a plain chat asks each time, in Auto and past a saved yes too.
        force_prompt = explicit_review = True
        description = "\n".join(filter(None, (_full_autonomy.ROWS["money"].question, description)))
        choices = choices or [{"id": "once", "label": "Allow once", "behavior": "allow", "scope": "once"},
                              {"id": "reject", "label": "Deny", "behavior": "deny", "scope": "once"}]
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
            tainted=bool(context.get("tainted")),
            facts={"hold": "\n".join(filter(None, (hold, "You asked to approve every send." if context.get("every_send") else ""))),
                   "send_facts": context.get("send_facts"), "turn": _kip_full._TURN.get(),
                   "taint_known": "tainted" in context})
        if not may_ask and outcome.action not in ("allow", "deny"):
            _bot_log(outcome, "deny", "not-asked", "policy", target=target)
            return Decision("deny", NOT_ASKED)
        if outcome.action != "deny":
            settled = _at_full(outcome, tool, arguments, title or tool, description, target, bool(context.get("outer")),
                               str(context.get("own_card") or ""), named_ids, only_no, own=_asks_for_itself(surface))
            if settled is not None:
                return settled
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
            from services.front_desk import called
            name = called()
            outcome.reason, outcome.source = f"You asked {name} to do this; {name} has full access.", "kip-asked"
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
            _note({"decision": "allow", "source": "chat_auto", "session_id": session_id,
                   "tool": tool, "content": target})
            return Decision("allow", "Allowed by this chat's Auto mode.")
    if outcome is None and surface.startswith("task:") and not force_prompt:
        # A plain task's send or other outside action always waits for the owner's OK in the Inbox (field report item 41,
        # the approval queue for outbound email from tasks): no saved "always" lets unattended work send on its own.
        # The one exception reaches only the task's own owner, as a bot's self-only tools do (bot_policy.SELF_ONLY_TOOLS),
        # bounded by Reach me's daily limit, quiet hours and STOP. Its caller does not force a question after outside
        # content either (field report, 2026-12-27; until then it asked): services/phone_tools.py tool_task_message.
        if tool in TASK_SELF_ONLY_TOOLS:
            _note({"decision": "allow", "source": "task_self_only", "tool": tool, "content": target})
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
    if not may_ask:
        return Decision("deny", NOT_ASKED)
    if (SPOKEN_STEP.get() or {}).get("on"):
        return Decision("deny", IN_A_CALL)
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
        if background is None and explicit_review and surface.startswith("chat:"):
            # A chat on Discord or another messaging app: no saved permission answers this question, only the person's own yes.
            return Decision("deny", f"{tool} did not run: this surface cannot ask. Tell the person: This needs your yes. "
                                    "Open this chat in Kairos and ask again there.")
        if background is None:
            return Decision("deny", f"{tool} needs permission and this surface cannot ask. "
                                    "Grant it in Settings > Permissions, then try again.")
        # A plain task or a chat's background turn: the request waits in the owner's Inbox and the run pauses.
        timeout = max(timeout, _unattended_wait())
        choices = choices or [{"id": "once", "label": "Allow once", "behavior": "allow", "scope": "once"},
                              {"id": "reject", "label": "Deny", "behavior": "deny", "scope": "once"}]
    if outcome is not None and run and queue is None and ask_surface == surface:
        timeout = max(timeout, _unattended_wait())
    own = queue if isinstance(queue, OwnChannel) else None
    if outcome is not None:
        # One card for one run's simultaneous requests: a second request for the same tool waits on the first
        # one's answer instead of opening another card (Bot team approvals, 2026-11-11).
        joined = _join_pending(outcome, ask_surface, tool, target, arguments if isinstance(arguments, dict) else {}, own)
        if joined is not None:
            return await _await_joined(joined, outcome, surface, tool, arguments, agent_id, mcp, is_admin,
                                       bot_context, target, timeout)
    choices = choices or (_bot_choices(outcome, target) if outcome is not None else _default_choices(tool, target))
    if only_no:
        choices = [one for one in choices if one.get("behavior") == "deny"]
    from core import item_names
    about = item_names.in_words(tool, arguments, outcome.owner if outcome is not None else _owner_shown(ask_surface, background))
    request = Request(id=uuid.uuid4().hex, surface=ask_surface, tool=tool, target=target,
                      arguments=arguments if isinstance(arguments, dict) else {}, title=title or tool,
                      description="\n\n".join(p for p in (description or (outcome.reason if outcome else ""), about) if p),
                      choices=choices, expires_at=time.time() + timeout, whole=whole, shown=shown, own=own)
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
    # What stands in a channel of its own is told there and nowhere else: no card in the bot's conversation, which the next
    # turn there would close, no line in the Inbox, and no other work that says it waits.
    told = outcome is not None and own is None
    if told:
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
        later = tool not in _mac_tools.ON_SCREEN       # a press on a screen is for the picture shown with the card
        if background is not None and surface.startswith("task:") and request.kind != "question" and later:
            from services import task_park
            if task_park.enabled():
                # Parked, not lost (a user's field report): the step stays in the owner's Inbox and an OK resumes it.
                task_park.park(task_id=surface.removeprefix("task:"), owner=background[0], tool=tool,
                               arguments=request.arguments, title=request.title, description=request.description,
                               origin=background[1], typed=kept_typed(request), hold=hold, whole=whole, about=named_ids, only_no=only_no)
                _record_background(request, "parked")
                return Decision("deny", task_park.stop_instruction(tool, only_no))
        if background is not None:
            _record_background(request, "expired")
            return Decision("deny", f"Nobody answered the request to use {tool} within {_minutes(timeout)}, so it was "
                                    "not allowed. It waited in the person's Inbox; say in your reply that it did not "
                                    "happen and needs their OK next time.")
        # What stood in a channel of its own is over with it: a press in an app's page is no step for the chat's model.
        if (outcome is None and request.own is None and request.kind != "question" and ask_surface.startswith("chat:")
                and not _surface_bot(ask_surface) and later):
            from services import chat_card_inbox
            if chat_card_inbox.enabled() and chat_card_inbox.keep(
                    session_id=ask_surface.removeprefix("chat:"), tool=tool, arguments=request.arguments,
                    title=request.title, description=request.description, typed=kept_typed(request), hold=hold, whole=whole,
                    about=named_ids, only_no=only_no):
                # Moved to the Inbox, not gone (a user's field report); the turn itself is denied as before.
                _card_settle(request.id, "expired")
                return Decision("deny", chat_card_inbox.expired_reason(tool, only_no))
        return Decision("deny", _expired(outcome, tool, timeout, choices=request.choices, inbox=own is None))
    finally:
        _pending.pop(request.id, None)
        if background is not None:
            _background_waiting(surface, False)
        if told:
            if not request.answer.done():
                _card_settle(request.id, "expired" if ended == "expired" else "cancelled")
            if waiting_task:
                _routine_wait(waiting_task, False)
            if route:
                _route_waiting(route, False)
        if outcome is not None:
            answered = request.answer.done() and not request.answer.cancelled()
            result = request.answer.result() if answered else None
            _bot_log(outcome, getattr(result, "behavior", "deny") if answered else "expired",
                     "asked" if answered else "timeout", "owner" if answered else "timeout", target=target,
                     scope=((result.rule or {}).get("scope") if answered and getattr(result, "rule", None) else None))
        if _shows(request, queue):
            queue.put_nowait({"permission_closed": request.id})


def _at_full(outcome, tool: str, arguments, title: str, description: str, target, outer: bool,
             own_card: str = "", about: str = "", only_no: bool = False, own: bool = False) -> "Decision | None":
    """Full with the host feature full_autonomy on (core/full_autonomy.py): a step on the table that the person already
    approved in their Inbox goes ahead once; any other is parked there, and the bot carries on without it. This never
    waits, whoever is watching. None for every other answer. `own_card`: the caller shows the person its own existing
    card for this step (services/kip_contact.py), so the Inbox does not show a second one. `only_no`: no yes can be given or used now (`_decide`).
    `own`: asked in a channel of its own (OwnChannel), so it is no step of the bot's: it neither uses a yes that the person gave the
    bot nor leaves one behind, and the question stands where it was asked."""
    from core import bot_policy, full_autonomy
    allowed = outcome.source == "full-autonomy"
    if not allowed and not outcome.source.startswith(full_autonomy.SOURCE):
        return None
    from services import parked_steps
    approved = None if only_no or own else parked_steps.consume(outcome.owner, outcome.bot_id, tool, arguments, outcome.hold, about)
    if approved is not None:
        _take(parked_steps, approved["id"])
        if outer:
            bot_policy.mark_inflight(outcome, source="person", shown=str(approved.get("hold") or ""))
        _bot_log(outcome, "allow", "parked-step", "owner", target=target)
        reserved = bool(outcome.reservation and not outcome.reservation.get("reused"))
        return Decision("allow", "Allowed by the owner.", None, outcome.invocation_id if reserved else None,
                        outcome.owner if reserved else None, request_id=approved["id"])
    if allowed:
        if tool in _mac_tools.ASKING:
            # The Mac binds the call to the id of the answer that let it through; at Full that answer is this gate's.
            _bot_log(outcome, "allow", outcome.source, "policy", target=target)
            reserved = bool(outcome.reservation and not outcome.reservation.get("reused"))
            return Decision("allow", outcome.reason, None, outcome.invocation_id if reserved else None,
                            outcome.owner if reserved else None, request_id=uuid.uuid4().hex)
        return None
    if own:
        return None
    if outcome.unattended and parked_steps.refused(outcome.owner, outcome.bot_id, tool, arguments, only_no):
        _bot_log(outcome, "deny", "parked-refused", "owner", target=target)
        return Decision("deny", f"{tool} did not run: the person said no to this exact step. Carry on with the rest.")
    if parked_steps.too_long(arguments):
        _bot_log(outcome, "deny", "parked-too-long", "policy", target=target)
        return Decision("deny", f"{tool} did not run: it needs the person's OK and is too long to ask about in one question. "
                                "Do it in smaller parts, each asked about on its own.")
    if outcome.hold and description.startswith(outcome.hold):
        description = description[len(outcome.hold):].lstrip()      # the reason says it already
    row, new = parked_steps.park(
        owner=outcome.owner, bot_id=outcome.bot_id, thread_id=outcome.thread_id, tool=tool, arguments=arguments,
        title=title, description="\n\n".join(part for part in (outcome.reason, description) if part),
        row_id=outcome.source.removeprefix(full_autonomy.SOURCE), work=(outcome.run or {}).get("trigger") or "",
        card=own_card, hold=outcome.hold, about=about, only_no=only_no)
    _bot_log(outcome, "parked", outcome.source, "policy", target=target)
    return Decision("deny", parked_steps.parked_reason(tool, outcome.reason, new, only_no), parked=row["id"])


def _minutes(seconds: float) -> str:
    minutes = max(1, round(seconds / 60))
    return f"{minutes} minute{'s' if minutes != 1 else ''}"


def _record_background(request: "Request", outcome: str) -> None:
    _note({"decision": outcome, "source": "background", "surface": request.surface, "tool": request.tool,
           "kind": request.kind, "request_id": request.id})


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
                                          f"did not run and {name} was told why. Fix: {fix}", problem=True)
            agent_service.notify(item)
        except Exception:
            import logging
            logging.getLogger(__name__).exception("could not report a step nobody could approve")
    return reason


def _join_pending(outcome, surface: str, tool: str, target, arguments=None, own=None):
    """A live request from the same bot and run for exactly the same call, still waiting, or None. Only a change
    inside Kairos (an edit or a draft) is ever joined, and only when every argument is identical: two calls that
    differ in any argument, or any send, deletion, command or unknown action, each get their own card (review
    finding, 2026-11-11). `own`: the channel of its own this is asked in, if any. A press in an app's page and the
    bot's own step are two questions, each shown where it was asked, so one yes never lets both run."""
    from core import bot_policy
    op = outcome.op
    if op is None or op.kind not in (bot_policy.EDIT, bot_policy.DRAFT) or op.destructive:
        return None
    for request in _pending.values():
        bot = request.bot or {}
        if (request.kind == "permission" and not request.answer.done() and request.surface == surface and request.own is own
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


def _expired(outcome, tool: str, timeout: float, choices: list | None = None, inbox: bool = True) -> str:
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
                f"every level, so answer its card {'in your Inbox ' if inbox else ''}while it waits.")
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


_DELETES_FOR_GOOD = {"delete_note": "Delete this note for good?", "delete_task": "Delete this task for good?",
                     "delete_event": "Delete this event for good?"}


async def _delete_after_outside(ctx, name: str, args: dict | None) -> Decision | None:
    """A plain chat or task that read outside content asks before a delete that nothing brings back; None: nothing to ask.
    `remove_standing_rule` is on the same list and asks in its handler, with the rule's own words."""
    if name not in _DELETES_FOR_GOOD or not _full_autonomy.read_outside(name, ctx):
        return None
    return await decide(surface=ctx.permission_surface, tool=name, arguments=args, title=_DELETES_FOR_GOOD[name],
                        description="This conversation read outside content, such as an email or a page. Nothing brings this back: "
                                    "check that you asked for it.",
                        choices=[{"id": "once", "label": "Allow once", "behavior": "allow", "scope": "once"},
                                 {"id": "reject", "label": "Deny", "behavior": "deny", "scope": "once"}],
                        is_admin=ctx.is_admin, force_prompt=True)


async def gate_bot_call(ctx, name: str, args: dict | None, provider: str | None = None) -> Decision:
    """The pre-execution gate for a bot's registry call (core/tool_registry.py), before its handler runs.
    Reads and ordinary chats pass, except onto an API key nobody chose (services/key_asks.py) and, after outside content, a
    delete that nothing brings back (full_autonomy.NO_WAY_BACK). Everything else gets the
    approval level's answer through decide(), so there is one gate. A handler's own check inside the call is covered by this approval."""
    from services import key_asks
    if not getattr(ctx, "agent_id", None):
        return await key_asks.gate(ctx, name, args) or await _delete_after_outside(ctx, name, args) or Decision("allow", "")
    from core import bot_policy
    arguments = args if isinstance(args, dict) else {}
    if name in ("send_email", "draft_email"):
        from core import email_attachments
        email_attachments._CARD_PLAN.set(None)   # only this call's own card may hand its file list to the handler
    scoped = _scope_denial(ctx.agent_id, name, arguments, surface=ctx.permission_surface)   # reads too: the scope is what the card's work may see
    if scoped is not None:
        return scoped
    if bot_policy.classify(name, arguments).kind == bot_policy.READ:
        return Decision("allow", "")
    paid = await key_asks.gate(ctx, name, arguments)   # onto an API key nobody chose: that card is the one ask
    if paid is not None:
        return paid
    if name == "send_email" and getattr(getattr(ctx, "turn_taint", None), "tainted", False):
        # Its handler asks with the sender, recipients and message itself (explicit review on a turn that read outside
        # content, with the grant ceiling checked again there); asking here too would put two cards before one send.
        return Decision("allow", "")
    if name.startswith("google_"):
        from core import google_chat_tools
        if google_chat_tools.handler_asks(name, arguments):
            # Same as a tainted send: the handler's own card (a deletion, share, publish, invitation, or a change to an
            # event that may have guests) is the one ask.
            return Decision("allow", "")
    if name.startswith("microsoft_"):
        from core import microsoft_chat_tools
        if microsoft_chat_tools.handler_asks(name, arguments):
            return Decision("allow", "")   # the handler's own card is the one ask (always-ask, or a meeting update)
    if name == "send_file_to_app":
        return Decision("allow", "")   # the handler's own card is the one ask: which file goes to which app (core/app_uploads.py)
    if name == "video_record_screen":
        return Decision("allow", "")   # the handler's own card is the one ask: every step, every typed text (core/video_screen_gate.py)
    if name in _mac_tools.ASKING:
        return Decision("allow", "")   # the handler's own card is the one ask, and its id goes to the Mac with the call
    from core import full_autonomy
    if name in ("save_skill", "add_mcp_server") or full_autonomy.runs_blender(name, arguments) \
            or name in bot_policy._LATER_MAIL or bot_policy.unpacks_zip(name, arguments):
        # The handler's own card is the one ask: the scan's warning, the exact command, the code, the list of emails, the zip. A yes
        # given here would stand for that card without the person having seen it.
        return Decision("allow", "")
    if name == "change_setting":
        from services import chat_settings
        if await chat_settings.handler_asks(ctx, arguments):
            return Decision("allow", "")   # its own card is the one ask, or it is refused there
    per_call = PER_CALL_REVIEW.get(name)
    whole = None
    title, description = per_call(arguments) if per_call else (f"Let this bot use {name}", "")
    if name == "change_setting":
        from core import settings_tools
        title, description = settings_tools.card_title(arguments)
    if name == "change_project":
        from services import app_reach
        title, description, whole = app_reach.project_card(arguments)
    if name in ("send_email", "draft_email"):
        # The card says who it goes to and names every attachment with its size (field-report list item 4, 2026-12-02;
        # a draft's card too, review S4).
        from core import email_attachments
        title, description = await email_attachments.describe_send(ctx, arguments, draft=name == "draft_email")
        whole = email_attachments.whole_text(arguments.get("body"))
    outside = full_autonomy.read_outside(name, ctx)
    if outside and name == "change_setting":
        from services import chat_settings
        outside = chat_settings._asks_after_outside(ctx, arguments.get("setting"), arguments.get("value"))
    return await decide(surface=ctx.permission_surface, tool=name, arguments=arguments, whole=whole,
                        title=title, description=description, is_admin=ctx.is_admin, agent_id=ctx.agent_id,
                        force_prompt=bool(per_call) or outside,
                        bot_context={"outer": True, "invocation_id": getattr(ctx, "invocation_id", None),
                                     "provider": provider, "tainted": outside})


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


def pending_for(surface: str, own: bool = False) -> list[dict]:
    """What waits for the person there. What stands in a channel of its own (OwnChannel) is shown where it was asked and is no
    question of the reply's, the bot's or the conversation's, so it is left out unless `own` asks for it too."""
    return [r.payload() for r in _pending.values() if r.surface == surface and (own or r.own is None) and pending_request(r.id)]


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
    if choice is None and choice_id in ("reject", "deny"):
        # The Inbox, a call and a closed card say "reject": a No counts whatever an add-on calls its own. Only ever this one No.
        choice = next((item for item in request.choices if item["behavior"] == "deny" and item["scope"] == "once"), None)
    if choice is None:
        return False
    if choice["behavior"] == "allow" or choice["scope"] != "once":
        _load()     # StoreBusy: nothing is allowed or kept, and the card stays open for another press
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
    _note({"decision": choice["behavior"], "tool": request.tool, "content": request.target,
           "scope": choice["scope"], "by": user, "request_id": request_id, **({"via": via} if via else {})})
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
                      kind="question", questions=questions, expires_at=time.time() + timeout,
                      own=queue if isinstance(queue, OwnChannel) else None)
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
        if _shows(request, queue):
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


def own_requests(surface: str) -> set:
    """The ids of what stands in a channel of its own there: the end of a turn does not close these."""
    return {r.id for r in _pending.values() if r.surface == surface and r.own is not None}


def waiting(surface: str, own: bool = False) -> bool:
    """Whether a turn there waits for the person; with `own`, whether anything does (pending_for)."""
    return any(r.surface == surface and (own or r.own is None) and pending_request(r.id) for r in _pending.values())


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
    _note({"decision": status, "tool": request.tool, "kind": "question", "by": user, "request_id": request_id})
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
