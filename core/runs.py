"""The shared run contract (roadmap phase 1, 2026-10-05; spec: the vault note
"Run Contracts - Phase 1 (Build Spec)"). One way to describe a model run,
whatever runs it - Claude Code, Codex, a local or API model, or Swarm:

- RunContext: what a run is - where it came from, for whom, on which model.
- RunEvent: what happens during it. The kinds carry Swarm's own names
  (core/swarm/models.py EventKind), so a Swarm worker's stream already is
  one of these.
- Usage: what it cost, in one canonical record from normalize_usage(). Every
  provider's numbers pass through it; nothing else guesses at their shape.
- StopResult: whether a stop is confirmed, and how. Swarm's rule now holds
  for every run: nothing claims a confirmed stop, or complete usage, without
  evidence.
- record(): each run's row in the session store's `runs` table (roadmap
  phase 3, 2026-10-05) - what ran, for whom, how it ended, what it used - and
  its timeline in `run_events` (roadmap phase 8, 2026-10-06): each tool
  started and finished, quota readings, checkpoints, and how it ended.
  Since 2.4.0 (Token and Context §1) also one `run_attempts` row per provider call the run made, and on the
  run its root (the first run of the chain it belongs to), its trigger and its transport.

An adapter (each chat brain) has events(prompt) and cancel(). A run that
fails raises; a run that finished ends with one RESULT event. Typed events
carry live text. Final-text readers keep the segment after the last INTERIM.

The usage buckets follow Hermes Agent's CanonicalUsage
(agent/usage_pricing.py, MIT License, Copyright (c) 2025 Nous Research).
"""
import asyncio
import contextlib
import contextvars
import json
import logging
import re
import threading
import time
import uuid
from dataclasses import dataclass, field
from enum import StrEnum
from typing import AsyncIterator, Optional, Protocol

from core import job_origin, quiet_steps

logger = logging.getLogger(__name__)
_TOOL_OBSERVERS = []


def observe_tool_events(fn):
    """Passive harness observers; an observer cannot break provider execution."""
    if fn not in _TOOL_OBSERVERS:
        _TOOL_OBSERVERS.append(fn)
    return lambda: _TOOL_OBSERVERS.remove(fn) if fn in _TOOL_OBSERVERS else None

# Tool input and output carried in an event, and provider extras: enough to
# show and diagnose, never a whole file.
CLIP_LIMIT = 2000
META_LIMIT = 2000
# Who decided on the model of a bot that picks its model, in a run's timeline.
PICKED_BY = {"you": " (you)", "rule": " (rule)", "bot": " (the bot)", "fallback": " (fallback)"}
# A run's kept timeline (phase 8): at most this many steps, each detail
# clipped to TIMELINE_CLIP characters.
TIMELINE_LIMIT = 200
TIMELINE_CLIP = 300
JUDGED_CLIP = 2000      # a command that reads a card of what Kairos learned (core/quiet_steps.py)


class EventKind(StrEnum):
    TEXT = "visible_text"
    INTERIM = "interim"
    TOOL_STARTED = "action_started"
    TOOL_FINISHED = "action_finished"
    # A piece of a tool call's arguments while the model is still writing them (Makes unit C, 2026-11-30): only
    # from a provider that streams them, only for the calls core/make_drafts.py drafts. Shown live, never kept.
    TOOL_INPUT = "action_input"
    PROVIDER_WAIT = "provider_wait"
    USAGE = "usage"
    # An account-level allowance reading (Claude's rate-limit message), not
    # this run's own spend.
    QUOTA = "quota"
    # Swarm's durable progress marker; no chat adapter has one.
    CHECKPOINT = "checkpoint"
    RESULT = "result"


@dataclass(frozen=True)
class RunEvent:
    kind: EventKind
    data: dict = field(default_factory=dict)
    # Provider-only detail kept for diagnosis, bounded by META_LIMIT.
    provider_meta: dict = field(default_factory=dict)


def clip(value, limit: int = CLIP_LIMIT) -> str:
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, default=str)
    return text if len(text) <= limit else text[:limit] + "…"


def clip_ends(value, limit: int) -> str:
    """Both ends of a long value: a shell command's interesting part is often
    its tail (found 2026-10-06: Codex runs JARVIS's tools as a command whose
    first 300 characters are two long folder paths)."""
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, default=str)
    if len(text) <= limit:
        return text
    head = limit * 2 // 3
    return text[:head] + " … " + text[-(limit - head):]


def event(kind: EventKind, provider_meta: Optional[dict] = None, **data) -> RunEvent:
    meta = provider_meta or {}
    if meta and len(json.dumps(meta, ensure_ascii=False, default=str)) > META_LIMIT:
        meta = {"clipped": clip(meta, META_LIMIT)}
    return RunEvent(kind, data, meta)


def text(chunk: str) -> RunEvent:
    return RunEvent(EventKind.TEXT, {"text": chunk})


def interim() -> RunEvent:
    """Mark text since the last boundary as interim work rather than reply content."""
    return RunEvent(EventKind.INTERIM)


def tool_started(call_id: str, name: str, arguments, quality: Optional[str] = None) -> RunEvent:
    """quality (unit 3): how well-formed the model's call was, for local and API models whose calls Kairos
    parses itself: clean, repaired, invalid_json, unknown_tool or missing_arguments. None when not judged."""
    data = {"id": call_id, "name": name, "input": clip(arguments)}
    tool = name.casefold().removeprefix("mcp__hive_mind__")
    if isinstance(arguments, dict) and tool in {
        "write", "edit", "multiedit", "notebookedit", "apply_patch", "str_replace_editor",
        "create_file", "write_file", "edit_file", "replace_in_file",
        "write_to_file", "replace_file_content", "multi_replace_file_content",      # Antigravity's
    }:
        changes = arguments.get("changes")
        targets = ([change.get("path") for change in changes[:200] if isinstance(change, dict)]
                   if tool == "apply_patch" and isinstance(changes, list) else
                   [arguments.get("file_path") or arguments.get("notebook_path") or arguments.get("path")])
        data["write_paths"] = [path for path in targets if isinstance(path, str) and 0 < len(path) <= 1024]
    if quality:
        data["quality"] = quality
    return RunEvent(EventKind.TOOL_STARTED, data)


def tool_input(call_id: str, name: str, fragment: str) -> RunEvent:
    """A piece of a call's raw JSON arguments as the provider streamed it ("" when the call starts). Not clipped: the
    only reader (core/make_drafts.py via services/chat_live.py) decodes it as it goes and keeps none of it."""
    return RunEvent(EventKind.TOOL_INPUT, {"id": call_id, "name": name, "fragment": fragment or ""})


def tool_input_dropped(call_id: str, name: str) -> RunEvent:
    """A call whose pieces went out will never run under that id: its streamed request failed and the provider loop
    asked again without streaming (core/providers/tool_stream.py). Its draft closes."""
    return RunEvent(EventKind.TOOL_INPUT, {"id": call_id, "name": name, "fragment": "", "dropped": True})


# True on the live feed (services/chat_live.py): API and local models stream tool rounds so prose
# and a make's draft arrive while they are written (core/providers/tool_stream.py).
DRAFTS_WATCHED: contextvars.ContextVar[bool] = contextvars.ContextVar("drafts_watched", default=False)


def tool_finished(call_id: str, ok: bool, output) -> RunEvent:
    return RunEvent(EventKind.TOOL_FINISHED, {"id": call_id, "ok": bool(ok), "output": clip(output or "")})


class SuccessfulWrites:
    """Match structured file targets with the provider's successful completion event."""
    def __init__(self):
        self.pending = {}

    def targets(self, item: RunEvent):
        if item.kind is EventKind.TOOL_STARTED and item.data.get("write_paths"):
            if len(self.pending) < 200:
                self.pending[item.data["id"]] = item.data["write_paths"]
        elif item.kind is EventKind.TOOL_FINISHED:
            targets = self.pending.pop(item.data["id"], None)
            if item.data.get("ok"):
                return targets
        return None


def result(usage_complete: bool, **provider_meta) -> RunEvent:
    """The run finished. usage_complete only when every provider call it
    made reported its usage."""
    return event(EventKind.RESULT, provider_meta or None, usage_complete=bool(usage_complete))


# -- what a run is --------------------------------------------------------------

@dataclass(frozen=True)
class RunContext:
    surface: str  # chat, task, card, goal, swarm or detached
    run_id: str = field(default_factory=lambda: uuid.uuid4().hex[:12])
    parent_run_id: Optional[str] = None
    session_id: Optional[str] = None
    endpoint_id: Optional[str] = None
    model_kind: Optional[str] = None
    model: Optional[str] = None
    is_admin: bool = False
    agent_id: Optional[str] = None
    task_id: Optional[str] = None
    started_at: float = field(default_factory=time.time)
    # Defined here and enforced nowhere yet: None everywhere is today's
    # behaviour (per-message timeouts only, no token budget for chats/tasks).
    deadline: Optional[float] = None
    budget_tokens: Optional[int] = None
    trigger: Optional[str] = None
    # What a run that is not the chat's own turn was for (schema v10, Session Usage and Model Tracking
    # unit 2): compact, open_mic_summary, chat_summary, model_test. None for a turn, task or helper.
    purpose: Optional[str] = None
    reported_cost_usd: Optional[float] = None
    # Chosen by the trusted recovery adapter, never by a model argument.
    actual_model: dict = field(default_factory=dict, compare=False)
    # Counted while the run goes (unit 3): "retries", backup attempts after a provider failed to start.
    counters: dict = field(default_factory=dict, compare=False)
    computer_events: list = field(default_factory=list, compare=False)
    computer_queue: asyncio.Queue = field(default_factory=asyncio.Queue, compare=False)
    # What connected apps returned in this turn, and each change of one for the live feed (core/app_results.py).
    app_calls: list = field(default_factory=list, compare=False)
    app_queue: asyncio.Queue = field(default_factory=asyncio.Queue, compare=False)
    app_state: dict = field(default_factory=dict, compare=False)     # {"over"}: the reply has its records
    # The first run of the chain this one belongs to (2.4.0, Token and Context §1): a run with no parent is its own
    # root; a child takes its parent's root while the parent is still known in this process, else the parent itself.
    root_run_id: Optional[str] = None
    # Whether the person started the job it belongs to, as it was when the turn or task began (core/job_origin.py).
    by_hand: bool | str = field(default_factory=job_origin.now, compare=False)
    # Whether the person sent the very message it answers and is there now: said by who starts the turn (services/chat_live.py),
    # never worked out from the job, which stays theirs for a goal's steps, a colleague's answer and a message that waited.
    person_here: bool = field(default=False, compare=False)
    # It answers what the owner of a channel wrote to a bot there, alone with Kairos (core/channels/agent_routing.py `theirs`).
    # Only for Kip's allow (person_started_it): the job stays one that came through a channel (`by_hand`).
    owners_word: bool = field(default=False, compare=False)
    # A turn nobody started by hand (services/chat_service.py UNATTENDED_TURN), kept here for a command line's own web request.
    unattended: bool = field(default=False, compare=False)

    def __post_init__(self):
        root = self.root_run_id or (_ROOTS.get(self.parent_run_id, self.parent_run_id) if self.parent_run_id
                                    else self.run_id)
        object.__setattr__(self, "root_run_id", root)
        # Runs are made on several threads (helpers, the scheduler, side jobs): the registry changes under a lock, so
        # trimming it can never fail the run being made.
        with _ROOTS_LOCK:
            _ROOTS[self.run_id] = root
            while len(_ROOTS) > ROOTS_KEPT:
                _ROOTS.pop(next(iter(_ROOTS)), None)


# Each recent run's root, so a child made after its parent started finds the chain's first run. Bounded: a run whose
# parent fell out takes its parent as root, which is still the right chain, one level short.
_ROOTS: dict[str, str] = {}
_ROOTS_LOCK = threading.Lock()
ROOTS_KEPT = 4096


# The run in progress, for what it starts (core/helpers.py: a helper's run
# names its parent). Set by complete() and by a chat's streamed turn. Unset
# where a brain runs its tools in a task of its own, as Claude Code's
# in-process tools do (found live 2026-10-06): for a chat, its run in
# progress is also kept by chat id (enter/leave, current_for).
CURRENT: contextvars.ContextVar[Optional[RunContext]] = contextvars.ContextVar("current_run", default=None)
_BY_SESSION: dict[str, RunContext] = {}


def enter(context: RunContext) -> None:
    """A chat's run begins: it is the run in progress for that chat."""
    CURRENT.set(context)
    if context.session_id:
        _BY_SESSION[context.session_id] = context


def leave(context: RunContext) -> None:
    if context.session_id and _BY_SESSION.get(context.session_id) is context:
        del _BY_SESSION[context.session_id]


def current_for(session_id: Optional[str]) -> Optional[RunContext]:
    """The run in progress: this task's, else the chat's."""
    return CURRENT.get() or (_BY_SESSION.get(session_id) if session_id else None)


def of_session(session_id: Optional[str]) -> Optional[RunContext]:
    """The chat's run in progress, whatever context asks: a Claude connection answers in the one it was opened in."""
    return _BY_SESSION.get(session_id) if session_id else None


# The spoken turns of calls whose steps run now (services/call_reach.py), by run id. A chat can be in a turn of its own while a
# call in it goes on, so a step of the call is found by its own run's id, which Kairos made and no model names.
_SPOKEN: dict[str, RunContext] = {}


@contextlib.contextmanager
def spoken_turn(context: RunContext):
    _SPOKEN[context.run_id] = context
    try:
        yield context
    finally:
        _SPOKEN.pop(context.run_id, None)


def _of_call(session_id: Optional[str], run_id: Optional[str]) -> Optional[RunContext]:
    """The chat's turn that a call belongs to, or None."""
    spoken = _SPOKEN.get(run_id) if run_id else None
    if spoken is not None:
        return spoken if session_id and spoken.session_id == session_id else None
    run = of_session(session_id)
    return run if run is not None and run.surface == "chat" and run_id in (None, run.run_id) else None


def person_sent_it(session_id: Optional[str], run_id: Optional[str]) -> bool:
    """Whether the turn this call belongs to answers a message that the person sent just now. `run_id` is the one the call
    carries, if any: what is left of an earlier turn does not count. Not known is no."""
    run = _of_call(session_id, run_id)
    return run is not None and run.person_here is True


def person_started_it(session_id: Optional[str], run_id: Optional[str]) -> bool:
    """Whether that turn is part of a job the person started (core/job_origin.py): what they typed, also when it had to wait, a
    step of their goal, or their own word on a channel. Not a turn Kairos starts by itself. Not known is no."""
    run = _of_call(session_id, run_id)
    return run is not None and (run.by_hand is True or run.owners_word is True)


def is_chats_turn(session_id: Optional[str], run_id: Optional[str]) -> bool:
    """Whether this is the id of the turn the chat is in. A Codex turn and a command line's token carry the id of their run,
    whatever kind it is (core/codex_app_turn.py, core/tool_access.py), so an id alone does not mean that nobody is there."""
    run = _of_call(session_id, run_id)
    return run is not None and run.run_id == run_id


def computer_event(session_id: Optional[str], kind: str, detail: dict, ok=None) -> None:
    context = current_for(session_id)
    if context is None or len(context.computer_events) >= TIMELINE_LIMIT:
        return
    step = {"at": time.time(), "kind": kind, "name": "computer", "ok": ok,
            "detail": json.dumps(detail, ensure_ascii=False), "seconds": None}
    context.computer_events.append(step)
    context.computer_queue.put_nowait(step)


@dataclass(frozen=True)
class StopResult:
    confirmed: bool
    how: str


class RunAdapter(Protocol):
    def events(self, prompt, stream: bool = True) -> AsyncIterator[RunEvent]:
        """stream=False: the caller wants the whole reply, not tokens, and an
        adapter may make plain requests instead of streaming ones."""
        ...

    async def cancel(self) -> StopResult: ...


# -- what it cost ---------------------------------------------------------------

def _int(value) -> Optional[int]:
    return int(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def _add(a: Optional[int], b: Optional[int]) -> Optional[int]:
    return b if a is None else a if b is None else a + b


@dataclass(frozen=True)
class Usage:
    """One provider call's tokens, or a sum of calls. A field is None when the
    provider did not report it, never a guess.

    prompt_tokens is the whole input the request carried, cached part
    included - the context meter's number. total_tokens is the provider's own
    total when it gives one."""
    prompt_tokens: Optional[int] = None
    uncached_input_tokens: Optional[int] = None
    cache_read_tokens: Optional[int] = None
    cache_write_tokens: Optional[int] = None
    output_tokens: Optional[int] = None
    reasoning_tokens: Optional[int] = None
    total_tokens: int = 0
    requests: int = 1

    def __add__(self, other: "Usage") -> "Usage":
        if not isinstance(other, Usage):
            return NotImplemented
        return Usage(**{name: _add(getattr(self, name), getattr(other, name))
                        for name in ("prompt_tokens", "uncached_input_tokens", "cache_read_tokens",
                                     "cache_write_tokens", "output_tokens", "reasoning_tokens")},
                     total_tokens=self.total_tokens + other.total_tokens, requests=self.requests + other.requests)


def tokens_per_second(run: dict) -> Optional[float]:
    """Output tokens over the time from the first output to the last, for a
    run row. None unless both are known and the window is real: a reply
    that arrived in one piece has no measurable rate."""
    output, first, last = run.get("output_tokens"), run.get("first_output_at"), run.get("last_output_at")
    if not output or first is None or last is None or last - first <= 0:
        return None
    return round(output / (last - first), 1)


def total(usages) -> Optional[Usage]:
    """The sum of a run's usage events, or None when none was reported."""
    found = [u for u in usages if u is not None]
    if not found:
        return None
    combined = found[0]
    for usage in found[1:]:
        combined = combined + usage
    return combined


def _detail(raw: dict, section: str, key: str) -> Optional[int]:
    details = raw.get(section)
    return _int(details.get(key)) if isinstance(details, dict) else None


def normalize_usage(raw) -> Optional[Usage]:
    """Every usage shape JARVIS receives, as one Usage. None for nothing.

    - Anthropic (Claude Code, the Messages API): `input_tokens` is only the
      uncached remainder; cache reads and writes are reported beside it.
    - Codex (as core/codex_brain.py stores it): `input_tokens` is the whole
      input and `cached_input_tokens` a subset of it.
    - DeepSeek: `prompt_cache_hit_tokens` / `prompt_cache_miss_tokens`.
    - OpenAI chat completions: `prompt_tokens`, with
      `prompt_tokens_details.cached_tokens` a subset of it. The Responses API
      says `input_tokens` with `input_tokens_details.cached_tokens`.
    The whole prompt is `prompt_tokens` wherever a provider gives it."""
    if not isinstance(raw, dict) or not raw:
        return None
    reported = _int(raw.get("prompt_tokens"))
    inp = _int(raw.get("input_tokens"))
    anthropic = "cache_read_input_tokens" in raw or "cache_creation_input_tokens" in raw
    if reported and reported > 0:
        prompt = reported
    elif inp is None:
        prompt = None
    elif anthropic:
        prompt = inp + (_int(raw.get("cache_read_input_tokens")) or 0) + (_int(raw.get("cache_creation_input_tokens")) or 0)
    else:
        prompt = inp

    read = write = uncached = None
    if anthropic:
        read, write, uncached = (_int(raw.get("cache_read_input_tokens")),
                                 _int(raw.get("cache_creation_input_tokens")), inp)
    elif "cached_input_tokens" in raw or "cache_write_input_tokens" in raw:
        read = _int(raw.get("cached_input_tokens"))
        write = _int(raw.get("cache_write_input_tokens"))
        uncached = None if read is None or inp is None else max(inp - read - (write or 0), 0)
    elif "prompt_cache_hit_tokens" in raw or "prompt_cache_miss_tokens" in raw:
        read, uncached = _int(raw.get("prompt_cache_hit_tokens")), _int(raw.get("prompt_cache_miss_tokens"))
    elif isinstance(raw.get("prompt_tokens_details"), dict) and "cached_tokens" in raw["prompt_tokens_details"]:
        read = _detail(raw, "prompt_tokens_details", "cached_tokens")
        uncached = None if read is None or reported is None else max(reported - read, 0)
    elif isinstance(raw.get("input_tokens_details"), dict) and "cached_tokens" in raw["input_tokens_details"]:
        read = _detail(raw, "input_tokens_details", "cached_tokens")
        write = _detail(raw, "input_tokens_details", "cache_write_tokens")
        uncached = None if read is None or inp is None else max(inp - read - (write or 0), 0)

    output = _int(raw.get("output_tokens"))
    if output is None:
        output = _int(raw.get("completion_tokens"))
    reasoning = _detail(raw, "output_tokens_details", "reasoning_tokens")
    if reasoning is None:
        reasoning = _detail(raw, "completion_tokens_details", "reasoning_tokens")
    if reasoning is None:
        reasoning = _int(raw.get("reasoning_output_tokens"))

    whole = _int(raw.get("total_tokens"))
    if whole is None:
        if prompt is None and output is None:
            return None
        whole = (prompt or 0) + (output or 0)
    return Usage(prompt_tokens=prompt, uncached_input_tokens=uncached, cache_read_tokens=read,
                 cache_write_tokens=write, output_tokens=output, reasoning_tokens=reasoning, total_tokens=whole)


def usage_event(raw, model: Optional[str] = None, response_id: Optional[str] = None) -> Optional[RunEvent]:
    """A turn's usage; `model` is the model that answered when the provider says (the Claude CLI does on each reply),
    so a run on a CLI's default model is still priced (2026-11-17). `response_id` is the provider's own id for that
    call when it gives one (2.4.0): it names the call's attempt row, so a replayed report is the same call."""
    usage = raw if isinstance(raw, Usage) else normalize_usage(raw)
    if usage is None:
        return None
    return RunEvent(EventKind.USAGE, {"usage": usage, **({"model": model} if isinstance(model, str) and model else {}),
                                      **({"response_id": response_id[:200]}
                                         if isinstance(response_id, str) and response_id else {})})


def claude_quota(message) -> Optional[dict]:
    """Claude's rate-limit message as an account allowance reading. Utilization
    arrives as a fraction and is kept as a percentage; no number is unknown,
    never zero. (Shared with Swarm's Claude worker.)"""
    info = getattr(message, "rate_limit_info", None)
    if info is None:
        return None
    status = {"allowed": "allowed", "allowed_warning": "warning", "rejected": "rejected"}.get(
        getattr(info, "status", None), "unknown")
    utilization = getattr(info, "utilization", None)
    percent = None
    if isinstance(utilization, (int, float)):
        percent = float(utilization) * 100 if utilization <= 1 else float(utilization)
        percent = max(0.0, min(100.0, percent))
    return {"bucket": getattr(info, "rate_limit_type", None) or "account", "used_percent": percent,
            "status": status, "resets_at": getattr(info, "resets_at", None)}


# -- reading a run ---------------------------------------------------------------

async def text_only(stream: AsyncIterator[RunEvent]) -> AsyncIterator[str]:
    """Yield only the final text segment. Use typed events for live streaming."""
    parts = []
    async with contextlib.aclosing(stream) as items:
        async for item in items:
            if item.kind is EventKind.TEXT:
                parts.append(item.data["text"])
            elif item.kind is EventKind.INTERIM:
                parts.clear()
    for part in parts:
        yield part


# -- running one to the end ----------------------------------------------------

@dataclass(frozen=True)
class RunOutcome:
    text: str
    usage: Optional[Usage]
    usage_complete: bool
    tool_calls: int


@dataclass
class Tally:
    """What a run has produced so far, as its events go by - and its
    timeline: the steps worth seeing later (phase 8), at most
    TIMELINE_LIMIT, the last one saying when more were left out."""
    parts: list = field(default_factory=list)
    usages: list = field(default_factory=list)
    model: Optional[str] = None   # the model that answered, when the provider reports it
    tool_calls: int = 0
    finished: Optional[RunEvent] = None
    timeline: list = field(default_factory=list)
    _tools: dict = field(default_factory=dict)
    dropped: int = 0
    # When the reply's first and last output text arrived (schema v8), for
    # tok/s. Visible text only: a run that shows none keeps both None.
    first_output_at: Optional[float] = None
    last_output_at: Optional[float] = None
    # Tool-call quality counts (unit 3), only from adapters that judge their calls.
    tool_quality: dict = field(default_factory=dict)
    # Offsets within the current reply segment for the work strip (core/work_steps.py).
    chars: int = 0
    chars_at: dict = field(default_factory=dict)
    # Calls a chat does not show, or not whole: (verdict, words) by place in `timeline`, judged while the whole input is
    # here (core/quiet_steps.py).
    quiet: dict = field(default_factory=dict)
    # The files a card was written to so far in this turn: a later step that reads one shows without its result.
    quiet_turn: quiet_steps.Turn = field(default_factory=quiet_steps.Turn)
    # One entry per USAGE event, beside `usages` (2.4.0): when it came, the model that answered and the provider's
    # response id, each None when not reported. record() turns them into the run's attempt rows.
    calls: list = field(default_factory=list)
    # 2.4.0 Token §1 (host feature attempt_rows_live): the run this tally belongs to, set by complete() and a chat's
    # streamed turn, so each provider call's attempt row is written as its usage arrives, not only at the end.
    live: Optional["RunContext"] = field(default=None, repr=False, compare=False)
    # When the current provider call began: the run's start, or the end of the last call or tool before it.
    _call_began: Optional[float] = field(default=None, repr=False)
    _after_tool: bool = False

    def step(self, kind: str, name: Optional[str] = None, ok: Optional[bool] = None, detail="",
             seconds: Optional[float] = None) -> None:
        if len(self.timeline) >= TIMELINE_LIMIT:
            self.dropped += 1
            if self.dropped == 1:
                _write_live_step(self.live, TIMELINE_LIMIT, {"at": time.time(), "kind": "truncated"})
            return
        self.timeline.append({"at": time.time(), "kind": kind, "name": name, "ok": ok,
                              "detail": clip_ends(detail, TIMELINE_CLIP) if detail else "", "seconds": seconds})

    def add(self, item: RunEvent) -> None:
        if item.kind in (EventKind.TOOL_STARTED, EventKind.TOOL_FINISHED):
            for observer in tuple(_TOOL_OBSERVERS):
                try:
                    observer(item, CURRENT.get())
                except Exception:
                    logger.exception("tool event observer failed")
        before = len(self.timeline)
        if item.kind is EventKind.TEXT:
            self.parts.append(item.data["text"])
            self.chars += len(item.data["text"])
            if item.data["text"]:
                now = time.time()
                if self.first_output_at is None:
                    self.first_output_at = now
                self.last_output_at = now
        elif item.kind is EventKind.INTERIM:
            if self.parts:
                self.step("interim", detail="".join(self.parts))
            self.parts.clear()
            self.chars_at.clear()
            self.chars = 0
        elif item.kind is EventKind.USAGE:
            self.usages.append(item.data["usage"])
            now = time.time()
            self.calls.append({"at": now, "model": item.data.get("model"),
                               "response_id": item.data.get("response_id"), "began": self._call_began,
                               "after_tool": self._after_tool})
            self._call_began, self._after_tool = now, False
            if item.data.get("model"):
                self.model = item.data["model"]
            usage = item.data["usage"]
            # Numeric usage only. Never retain provider metadata or content.
            self.step("model_call", detail=json.dumps({
                "input": usage.prompt_tokens, "output": usage.output_tokens,
                "cache_read": usage.cache_read_tokens, "cache_write": usage.cache_write_tokens,
            }))
            if self.live is not None:
                _write_live_attempt(self.live, self)
        elif item.kind is EventKind.TOOL_STARTED:
            if item.data.get("quality"):
                self.tool_quality[item.data["quality"]] = self.tool_quality.get(item.data["quality"], 0) + 1
            self._tools[item.data.get("id")] = (item.data.get("name"), time.time())
            self.step("tool_started", item.data.get("name"), detail=item.data.get("input") or "")
            if len(self.timeline) > before and (call := self.quiet_turn.judge(item.data.get("name"), item.data.get("input") or ""))[0]:
                self.quiet[len(self.timeline) - 1] = (call[0], clip_ends(call[1], TIMELINE_CLIP))
                # Kept long enough to judge again when the run is opened later: two folder paths alone can pass TIMELINE_CLIP.
                self.timeline[-1]["detail"] = clip_ends(item.data.get("input") or "", JUDGED_CLIP)
            if len(self.timeline) > before:
                _write_live_step(self.live, before, self.timeline[-1])
        elif item.kind is EventKind.TOOL_FINISHED:
            self.tool_calls += 1
            self._call_began, self._after_tool = time.time(), True
            name, began = self._tools.pop(item.data.get("id"), (None, None))
            self.step("tool_finished", name, bool(item.data.get("ok")), item.data.get("output") or "",
                      round(time.time() - began, 2) if began else None)
        elif item.kind is EventKind.QUOTA:
            self.step("quota", item.data.get("bucket"), detail=item.data)
        elif item.kind is EventKind.CHECKPOINT:
            self.step("checkpoint", detail=item.data)
        elif item.kind is EventKind.RESULT:
            self.finished = item
        if item.kind in (EventKind.TOOL_STARTED, EventKind.TOOL_FINISHED) and len(self.timeline) > before:
            self.chars_at[self.timeline[-1]["at"]] = self.chars

    @property
    def usage(self) -> Optional[Usage]:
        return total(self.usages)

    @property
    def usage_complete(self) -> bool:
        return self.finished is not None and self.finished.data.get("usage_complete") is True


# A failed run's error, by kind (unit 3), read from its recorded detail ("Type: message"), so reliability can
# be measured by cause. Overflow is checked first: it often arrives as a plain 400.
_ERROR_PATTERNS = (
    ("overflow", r"context[ _-]?length|context window|maximum context|too many tokens|prompt is too long|"
                 r"exceeds? the (?:context|maximum)|input is too long|reduce the length"),
    ("auth", r"\b40[13]\b|unauthori[sz]ed|forbidden|invalid[ _-]?api[ _-]?key|authenticat|not (?:logged|signed) in|"
             r"permission denied|credential"),
    ("rate_limit", r"\b429\b|rate[ _-]?limit|too many requests|quota|usage limit|insufficient_quota"),
    ("overload", r"\b5(?:00|02|03|04|29)\b|overloaded|server error|service unavailable|bad gateway|capacity"),
    ("network", r"connecterror|connecttimeout|readtimeout|timeouterror|timed? ?out|connection (?:refused|reset|"
                r"aborted|error)|network|getaddrinfo|name resolution|remoteprotocolerror|unreachable"),
)


def error_class(detail: str) -> str:
    """rate_limit, overload, overflow, auth, network or other."""
    text = (detail or "").lower()
    for name, pattern in _ERROR_PATTERNS:
        if re.search(pattern, text):
            return name
    return "other"


# An account's own limit (hours or days away) against too many requests just now. "Limit reached" alone is neither: a step
# or length limit says that too.
_USAGE_LIMIT = re.compile(
    r"usage[ _-]?limit|(?<!disk )quota|\b(?:hit|reached|exceeded) your\b[^\n]{0,60}?\blimit\b|exceeded your current|"
    r"\b(?:hourly|daily|weekly|monthly|session|plan) limit (?:was |is )?(?:reached|exceeded)|\bout of (?:extra )?usage\b|exhausted your capacity", re.I)
_RATE_LIMIT = re.compile(r"\b429\b|rate[ _-]?limit|too many requests|resource[ _]?exhausted", re.I)


def limit_kind(detail: str) -> Optional[str]:
    """"usage" when the words say the account's limit is reached, "rate" when it was asked too often, else None. One
    reading of every provider's words, for the chat's failure line and for a brain that must not start again."""
    text = detail or ""
    if error_class(text) == "overflow":
        return None
    return "usage" if _USAGE_LIMIT.search(text) else "rate" if _RATE_LIMIT.search(text) else None


def record(context: RunContext, tally: Tally, outcome: str, stop: Optional[StopResult] = None,
           detail: str = "") -> None:
    """The run's row in the session store (core/session_manager_store.py
    `runs`). outcome: finished, failed or stopped. Never fails the run."""
    usage = tally.usage
    timeline = list(tally.timeline)
    if context.computer_events:
        timeline = [step for step in timeline if step.get("name") not in ("computer", "mcp__hive_mind__computer")]
        timeline = sorted([*timeline, *context.computer_events], key=lambda step: step["at"])[:TIMELINE_LIMIT]
    if tally.dropped:
        timeline.append({"at": time.time(), "kind": "truncated", "name": None, "ok": None,
                         "detail": f"{tally.dropped} more steps were not kept", "seconds": None})
    made = context.counters.get("model_pick")
    if made:   # a bot that picks its model: which one ran, on which account, why, and who decided
        timeline.insert(0, {"at": context.started_at, "kind": "model_pick", "name": made.get("name"), "ok": None,
                            "detail": " · ".join(str(made[k]) for k in ("reason", "account") if made.get(k))
                                      + PICKED_BY.get(made.get("by"), ""), "seconds": None})
    ended = {"stopped": ("stopped", None if stop is None else stop.confirmed, stop.how if stop else ""),
             "failed": ("failed", False, detail)}.get(outcome)
    if ended:
        timeline.append({"at": time.time(), "kind": ended[0], "name": None, "ok": ended[1],
                         "detail": clip(ended[2] or "", TIMELINE_CLIP), "seconds": None})
    row = None  # stays None when the run could not be recorded
    try:
        from core import session_manager_store
        row = {
            "id": context.run_id, "parent_id": context.parent_run_id, "surface": context.surface,
            "session_id": context.session_id, "agent_id": context.agent_id, "task_id": context.task_id,
            "endpoint_id": context.actual_model.get("endpoint_id", context.endpoint_id),
            "model": context.actual_model.get("model") or tally.model or context.model, "started_at": context.started_at,
            "ended_at": time.time(), "outcome": outcome,
            "stop_confirmed": None if stop is None else int(stop.confirmed),
            "tool_calls": tally.tool_calls, "total_tokens": usage.total_tokens if usage else None,
            "cache_read_tokens": usage.cache_read_tokens if usage else None,
            "usage_complete": int(tally.usage_complete), "detail": (detail or "")[:500],
            # Schema v8: null wherever the provider said nothing.
            "input_tokens": usage.prompt_tokens if usage else None,
            "fresh_input_tokens": usage.uncached_input_tokens if usage else None,
            "output_tokens": usage.output_tokens if usage else None,
            "cache_write_tokens": usage.cache_write_tokens if usage else None,
            "first_output_at": tally.first_output_at, "last_output_at": tally.last_output_at,
            # Schema v10.
            "purpose": context.purpose,
            "error_class": error_class(detail) if outcome == "failed" else None,
            "retries": context.counters.get("retries"),
            "tool_quality": json.dumps(tally.tool_quality, sort_keys=True) if tally.tool_quality else None,
            "compaction": json.dumps(context.counters["compaction"]) if context.counters.get("compaction") else None,
            # 2.4.0 (Token and Context §1): which chain, what started it, which kind of connection carried it.
            "root_id": context.root_run_id, "trigger_kind": context.trigger,
            "transport": context.actual_model.get("kind") or context.model_kind,
        }
        # Unit 4: priced now, so a later price change does not rewrite history.
        from core import run_cost
        row.update(run_cost.for_record(row, context))
        session_manager_store.record_run(row, timeline, attempts(context, tally))
    except Exception:
        logger.exception("could not record run %s", context.run_id)
    _observe(context, tally)
    if row is not None:
        try:
            from services.bot_usage import observe
            observe(row, timeline, context)
        except Exception:
            logger.exception("could not queue usage for run %s", context.run_id)


def _purpose(context: RunContext, call: dict, n: int) -> str:
    """What one provider call was for: a side run's own purpose (compact, chat_summary ...), else the reply's first
    call, a tool round (the call that reads tool results back) or a continuation."""
    if context.purpose:
        return context.purpose
    if n == 0:
        return "reply"
    return "tool_round" if call.get("after_tool") else "continue"


def _attempt_row(context: RunContext, tally: Tally, n: int) -> dict:
    usage = tally.usages[n]
    call = tally.calls[n] if n < len(tally.calls) else {}
    response = call.get("response_id")
    began = call.get("began") or context.started_at
    at = call.get("at")
    return {
        "id": f"{context.run_id}:{response}" if response else f"{context.run_id}:{n}",
        "run_id": context.run_id, "seq": n, "response_id": response, "at": at,
        "model": call.get("model") or context.actual_model.get("model") or tally.model or context.model,
        "transport": context.actual_model.get("kind") or context.model_kind,
        "input_tokens": usage.prompt_tokens, "fresh_input_tokens": usage.uncached_input_tokens,
        "output_tokens": usage.output_tokens, "cache_read_tokens": usage.cache_read_tokens,
        "cache_write_tokens": usage.cache_write_tokens, "reasoning_tokens": usage.reasoning_tokens,
        "total_tokens": usage.total_tokens,
        # 2.4.0 Token §1: how the call ended, how long it took (from the run's start or the end of the call or tool
        # before it to its usage), and what it was for.
        "status": "ok", "seconds": round(max(0.0, at - began), 3) if at and began else None,
        "purpose": _purpose(context, call, n),
    }


def note_failed_call(context: Optional[RunContext], reason: str, began: Optional[float] = None) -> None:
    """A provider call that failed before reporting any usage (the primary of a recovered turn, say): it leaves an
    attempt row with status "failed", every token count null, so a retry is never mistaken for one clean call."""
    if context is None:
        return
    calls = context.counters.setdefault("failed_calls", [])
    if len(calls) < 32:
        calls.append({"at": time.time(), "began": began, "reason": clip(error_class(reason) if reason else "other", 40)})


def attempts(context: RunContext, tally: Tally) -> list[dict]:
    """The run's provider calls, one row each, in the order their usage arrived (2.4.0, Token and Context §1). The
    id is the provider's response id when it gave one, else local: run id and call number, so recording the same run
    again replaces its rows instead of adding to them. A field the provider did not report stays None; a call that
    reported nothing at all leaves no row unless it is known to have failed (note_failed_call), and the run's
    usage_complete says so. Numbers only, never content."""
    rows = [_attempt_row(context, tally, n) for n in range(len(tally.usages))]
    for k, failed in enumerate(context.counters.get("failed_calls") or ()):
        began = failed.get("began") or context.started_at
        rows.append({"id": f"{context.run_id}:failed:{k}", "run_id": context.run_id, "seq": len(tally.usages) + k,
                     "response_id": None, "at": failed["at"], "model": context.model,
                     "transport": context.model_kind, "status": "failed", "purpose": failed.get("reason"),
                     "seconds": round(max(0.0, failed["at"] - began), 3) if began else None,
                     **{c: None for c in ("input_tokens", "fresh_input_tokens", "output_tokens", "cache_read_tokens",
                                          "cache_write_tokens", "reasoning_tokens", "total_tokens")}})
    return rows


def _write_live_attempt(context: RunContext, tally: Tally) -> None:
    """With attempt_rows_live on, the newest call's attempt row is saved now. The run's own record later rewrites
    every row under the same ids, so a call is never counted twice. Never fails the run."""
    try:
        from core import host_features
        if not host_features.enabled("attempt_rows_live"):
            return
        from core import session_manager_store
        session_manager_store.write_attempt(_attempt_row(context, tally, len(tally.usages) - 1))
    except Exception:
        logger.exception("could not write an attempt row of run %s", context.run_id)


def _write_live_step(context: Optional[RunContext], seq: int, step: dict) -> None:
    """With rerun_guard on, a step is saved as it begins: a run that Kairos is closed or killed in never reaches record().
    Never fails the run."""
    if context is None:
        return
    try:
        from core import host_features
        if not host_features.enabled("rerun_guard"):
            return
        from core import session_manager_store
        session_manager_store.write_live_step({"id": context.run_id, "session_id": context.session_id, "task_id": context.task_id,
                                               "parent_id": context.parent_run_id, "started_at": context.started_at}, seq, step)
    except Exception:
        logger.exception("could not save a step of run %s", context.run_id)


def _observe(context: RunContext, tally: Tally) -> None:
    """A bot's recorded run feeds the skill-review counter (services/bot_turn_context.py); a stable run id means
    a run is counted once. Never fails the run."""
    if not context.agent_id or not context.session_id or not tally.tool_calls:
        return
    try:
        from services import bot_turn_context
        bot_turn_context.run_finished(context, tally.tool_calls)
    except Exception:
        logger.exception("could not observe run %s", context.run_id)


async def complete(adapter: RunAdapter, prompt, context: RunContext, tally: Optional[Tally] = None,
                   *, on_event=None) -> RunOutcome:
    """Run to the end: the reply as the old run_turn returned it (joined and
    stripped), its usage summed over every provider call, and how many tools
    it used; the run is recorded either way. Recording its usage on Home is
    the caller's, which knows the endpoint. A caller that passes its own
    tally still has what a stopped or failed run used (2026-10-06)."""
    tally = Tally() if tally is None else tally
    tally.live = context
    tally._call_began = tally._call_began or context.started_at
    token = CURRENT.set(context)
    if context.session_id and context.surface in ("chat", "agent"):
        _BY_SESSION[context.session_id] = context
    try:
        async with contextlib.aclosing(adapter.events(prompt, stream=False)) as items:
            async for item in items:
                tally.add(item)
                if on_event:
                    await on_event(item)
        if tally.finished is None:
            raise RuntimeError("the run ended without finishing")
    except (asyncio.CancelledError, GeneratorExit):
        record(context, tally, "stopped")
        raise
    except Exception as e:
        record(context, tally, "failed", detail=f"{type(e).__name__}: {e}")
        raise
    finally:
        CURRENT.reset(token)
        leave(context)
    record(context, tally, "finished")
    outcome = RunOutcome("".join(tally.parts).strip(), tally.usage, tally.usage_complete, tally.tool_calls)
    spent = outcome.usage.total_tokens if outcome.usage else None
    logger.info("run %s (%s) finished: %d tool call(s), %s tokens%s", context.run_id, context.surface,
                outcome.tool_calls, spent if spent is not None else "unreported",
                "" if outcome.usage_complete else " (usage incomplete)")
    return outcome


# -- side calls (Session Usage and Model Tracking, unit 2, 2026-11-07) -----------------------------------
# A model call that is not a chat's turn: a compaction or Open Mic summary, a chat Summary, the model Test
# button. Each leaves one run labelled with its purpose, so a chat's totals and Home's include them, as
# Hermes's `task` column does. Recording never fails the call.

SIDE = "side"


def side_context(purpose: str, *, session_id: Optional[str] = None, endpoint: Optional[dict] = None,
                 model: Optional[str] = None) -> RunContext:
    endpoint = endpoint or {}
    return RunContext(SIDE, purpose=purpose, session_id=session_id, endpoint_id=endpoint.get("id"),
                      model_kind=endpoint.get("kind"), model=model or endpoint.get("model") or None)


def _count_on_home(context: RunContext, usage: Optional[Usage]) -> None:
    if usage is None or not context.endpoint_id:
        return
    try:
        from core import token_usage
        token_usage.record_usage(context.endpoint_id, usage)
    except Exception:
        logger.exception("could not count side call %s on Home", context.run_id)


async def side_call(brain, prompt, purpose: str, *, session_id: Optional[str] = None,
                    endpoint: Optional[dict] = None, model: Optional[str] = None,
                    context: Optional[RunContext] = None) -> str:
    """brain.run_turn(prompt), recorded as a labelled side run: the reply, and the usage the brain kept
    for its last provider call (a side call makes one; none reported stays null)."""
    named = getattr(brain, "model", None)
    with SideRun(purpose, session_id=session_id, endpoint=endpoint,
                 model=model or (named if isinstance(named, str) else None), context=context) as side:
        reply = await brain.run_turn(prompt)
        usage = getattr(brain, "last_turn_usage", getattr(brain, "last_usage", None))
        if isinstance(usage, (dict, Usage)):
            side.usage(usage)
        side.text(reply if isinstance(reply, str) else "")
    return reply


class SideRun:
    """A side call made without a brain (a raw CLI process, one plain request): feed it the reply's text
    and the provider's usage as they come; leaving the block records the run, failed or stopped if the
    block raised.

        with runs.SideRun("chat_summary", session_id=sid, endpoint=endpoint, model=model) as side:
            reply = await openai_compatible.run_turn(..., on_usage=side.usage)
            side.text(reply)
    """

    def __init__(self, purpose: str, *, session_id: Optional[str] = None, endpoint: Optional[dict] = None,
                 model: Optional[str] = None, context: Optional[RunContext] = None):
        self.context = context or side_context(purpose, session_id=session_id, endpoint=endpoint, model=model)
        self.tally = Tally()

    def usage(self, raw) -> None:
        item = usage_event(raw)
        if item is not None:
            self.tally.add(item)

    def text(self, chunk: str) -> None:
        if chunk:
            self.tally.add(text(chunk))

    def __enter__(self) -> "SideRun":
        return self

    def __exit__(self, kind, error, trace) -> bool:
        if kind is None:
            self.tally.add(result(bool(self.tally.usages)))
            record(self.context, self.tally, "finished")
            _count_on_home(self.context, self.tally.usage)
        elif issubclass(kind, (asyncio.CancelledError, GeneratorExit)):
            record(self.context, self.tally, "stopped")
        else:
            record(self.context, self.tally, "failed", detail=f"{kind.__name__}: {error}")
        return False
