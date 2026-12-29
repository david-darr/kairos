"""Background loop that executes due scheduled tasks. Started once at app
startup (see app.py's lifespan), stopped at shutdown.

Each due task gets its own short-lived Brain (connect, run the task's prompt
once, disconnect) rather than reusing a long-lived connection — task runs are
independent one-shot executions, not a persisted conversation the way chat
sessions are.

Durable work (roadmap phase 4, 2026-10-06; spec: the vault note "Durable
Work - Phase 4 (Build Spec)"):
- Every run, whoever starts it (the schedule, Run now, a trigger, an answered
  question), goes through start_run(), which holds one lock per task: the
  same task never runs twice at once. Before this, two clicks of Run now were
  two paid runs.
- Two lanes: due scheduled tasks and the next work-board card each run in
  the background, one at a time per lane, so a long card no longer holds up
  a 6:00 brief while the loop waits on it.
- stop_run() cancels a running task, card or goal.
- A run's channel message goes through the outbox (core/outbox.py), which
  this loop also drives.
"""
import asyncio
import logging
from contextlib import nullcontext
from datetime import datetime, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from typing import Optional

from core import events, file_checkpoints, helpers, logs as log_files, outbox, runs, system_prompt, token_usage, task_scope
from core.brain import Brain
from core.codex_brain import CodexBrain
from core.builtin_tasks import BUILTIN_TASKS
from services import bot_model_holds
from services.agent_service import AdmissionDenied, agent_service, is_silent
from services.task_service import task_service
from services import limit_watch, task_recovery as recovery
from services.bot_spend import SpendCap

from core import accounts, job_origin, older_accounts

logger = logging.getLogger(__name__)

POLL_INTERVAL_SECONDS = 15

_loop_task: asyncio.Task | None = None
_bots_task: asyncio.Task | None = None
# One lock per task id: the run in progress holds it (start_run). Kept
# with its event loop, since an asyncio lock belongs to the loop it is used on.
_locks: dict[str, tuple] = {}
# The work of each run in progress, by task id, for stop_run().
_running: dict[str, asyncio.Task] = {}
# Runs stopped on purpose (stop_run) that have not ended yet: a stop also while Kairos closes.
_stopped: set[str] = set()
# A scheduled starter may be awaiting its worker's admission before the
# occurrence is claimed. A second tick must leave that claim to it rather
# than skipping the occurrence out from under it (2026-10-13).
_scheduled: set[str] = set()
# The two lanes' current background run (_tick), per account (Multi-Account group 5): one account's long
# run never holds up another's. Keyed (account id, "schedule" | "card").
_lanes: dict[tuple, Optional[asyncio.Task]] = {}
# Cards for different bots run side by side, up to this many per account (a Chief that delegates to four teammates
# no longer waits for them one at a time). Cards for one bot stay one at a time. The card lane's keys are
# (account, "card") and (account, "card", 1), (account, "card", 2): one pass each, so clearing _lanes resets them all.
CARD_CONCURRENCY = 3
# (account, bot) whose card a pass has picked but not yet claimed, so a second pass cannot pick that bot's next one.
_card_claims: set[tuple] = set()
# The regular MCP server check (core/mcp_client.check_all, roadmap phase 6).
_mcp_check: dict = {"task": None, "last": 0.0}


def _deliver(task: dict, output: str) -> Optional[str]:
    """Settings > Connections > Channels and connectors delivery (David's ask 2026-08-31: task output
    sent to a comms channel, not just left sitting on the Tasks tab). Only
    for a successful run with real output — a failed run's error stays on
    the Tasks tab rather than DMing a stack trace. Queued in the outbox
    (core/outbox.py), which retries a failed send and shows it on the run
    (David's ask 2026-09-02: a failed delivery must be visible, not just a log
    line). The outbox id, or None when no channel is set. The key is the
    task and the run's start, so the same run is never queued twice."""
    channel_id = task.get("deliver_to_channel")
    if not channel_id or not output:
        return None
    stored = task_service.get_task(task["id"]) or task
    key = f"task:{task['id']}:{stored.get('run_started_at')}:{channel_id}"
    return outbox.enqueue(key, channel_id, f"**{task['name']}**\n{output}", label=task["name"])


def _task_brain(task: dict, *, session_id: Optional[str] = None):
    """Build a non-admin task brain, optionally attached to its own unattended thread.
    Without a pick: the default connection (_default_endpoint), Claude through the CLI where the person has Claude."""
    agent = agent_service.get(task.get("agent_id"))
    from services import bot_model_choice
    if bot_model_choice.on(agent):   # it picks its model for this run, from its allowed list, when it connects
        from services.bot_model_turn import TaskBrain
        from services.chat_service import _build_brain as build
        return TaskBrain(task, agent, session_id, lambda selection, endpoint: build(
            endpoint, session_id=session_id, is_admin=False, agent_id=agent["id"], recovery_selection=selection, task=True))
    endpoint_id = (agent["endpoint_id"] if agent else task.get("endpoint_id")) or _default_endpoint(task)
    if not endpoint_id:
        reply_style = system_prompt.direct_replies()
        if agent:
            from core.session_manager import session_manager
            # In the conversation's folder, like _build_brain does for every connection; else the vault.
            folder = (session_manager.get_session(session_id) or {}).get("workspace_dir") if session_id else None
            return Brain(cwd_override=folder, session_id=session_id, agent_id=agent["id"],
                         integration_ids=agent.get("integration_ids"),
                         reply_style=reply_style)
        brain = Brain(reply_style=reply_style)
        # Only the connectors the owner named on this task (core/brain.py; none by default, field report item 41).
        brain.allowed_connectors = list(task.get("allowed_connectors") or [])
        return brain
    from core import model_endpoints
    from services.chat_service import _build_brain
    endpoint = model_endpoints.get_endpoint(endpoint_id)
    if endpoint is None:
        where = f"{agent['name']}'s page" if agent else "Tasks"
        raise ValueError(f"the model this runs on has been removed; pick another on {where}")
    brain = _build_brain(endpoint, session_id=session_id, is_admin=False, agent_id=agent["id"] if agent else None, task=True)
    if not agent and isinstance(brain, (Brain, CodexBrain)):
        # A plain task on an explicit Claude or Codex connection honours its named connectors too (review S5;
        # Codex: nested chats review S1, core/codex_brain.py unattended_mcp_override).
        brain.allowed_connectors = list(task.get("allowed_connectors") or [])
    return brain


_asked_on: dict[str, Optional[dict]] = {}    # running task or card -> the default at the moment it was asked about


def default_for(task: Optional[dict]) -> Optional[dict]:
    """The default a task runs on. For a run that has begun, the one the person was asked about (services/key_consent.py), also when that
    sign-in is gone a moment later: then the run fails and says so, and never goes on on a key instead (AR214)."""
    from core import default_model
    ident = (task or {}).get("id")
    return _asked_on[ident] if ident in _asked_on else default_model.for_tasks()


def _default_endpoint(task: Optional[dict] = None) -> Optional[str]:
    """What a task or bot without a pick runs on (core/default_model.py). None: Claude through the CLI, as it always was for
    a person with a Claude connection, or with Claude Code signed in on this computer. ValueError: nothing is connected."""
    from core import default_model
    endpoint = default_for(task)
    if endpoint is None:
        raise ValueError(default_model.CONNECT)
    return None if endpoint.get("kind") == "claude_cli" else endpoint["id"]


def task_endpoint_id(task: dict) -> Optional[str]:
    """The model connection a task's usage counts toward on Home: the agent's or the task's own, else the default it runs on
    (_task_brain). On Claude through the CLI that is the one Claude Code connection when there is exactly one; with none or
    several, which one it was is unknown, and nothing is counted rather than guessed."""
    agent = agent_service.get(task.get("agent_id"))
    endpoint_id = agent["endpoint_id"] if agent else task.get("endpoint_id")
    if endpoint_id:
        return endpoint_id
    from core import model_endpoints
    claude = [e for e in model_endpoints.list_endpoints() if e.get("kind") == "claude_cli"]
    if claude:
        return claude[0]["id"] if len(claude) == 1 else None
    try:
        return _default_endpoint(task)
    except ValueError:
        return None   # nothing is connected: the run itself says so


async def complete(brain, prompt: str, task: dict, surface: str, used: Optional[dict] = None) -> str:
    """One task, card or goal run through the run contract (core/runs.py):
    the reply as run_turn gave it, and the run's usage - every provider call
    - counted on Home, which task runs never were before 2026-10-05. A run
    that was stopped or failed still counts what it used (2026-10-06)."""
    endpoint_id = task_endpoint_id(task)
    tally = runs.Tally()
    context = runs.RunContext(surface, session_id=getattr(brain, "session_id", None), endpoint_id=endpoint_id,
                              task_id=task.get("id"), agent_id=task.get("agent_id"), model=getattr(brain, "model", None))
    picks = getattr(brain, "bind", None) if type(brain).__name__ == "TaskBrain" else None
    if picks is not None:
        picks(context)
    # The task's run record names this run, so its history opens the run's
    # timeline (roadmap phase 8).
    task_service.note_run(task.get("id"), context.run_id)
    if used is not None:
        used["run_id"] = context.run_id
    scope = getattr(prompt, "scope", None)   # a bot's run prompt (agent_service.run_prompt) carries its scope
    # Outside content the caller marked before the run (a routine's findings, another bot's result, a card's context).
    outside = bool(getattr(brain, "pending_reference_taint", False)) if scope else False
    status, outcome = "failed", None
    try:
        outcome = await runs.complete(brain, prompt, context, tally=tally)
        status = "done"
        try:
            from core import tab_hooks
            await tab_hooks.emit_task_run(task, context.run_id, prompt, outcome.text)
        except Exception:
            logger.exception("Passive tab background receipt failed")
    except asyncio.CancelledError:
        status = "stopped"
        raise
    finally:
        if picks is not None:
            endpoint_id = brain.picked_endpoint_id   # the model that really ran, a backup on its list included
        if endpoint_id and tally.usage is not None:
            try:
                # Two small files read and rewritten: off the event loop, which a burst of routines all
                # finishing at once otherwise queues behind (100-bot scale test, 2026-11-10).
                await asyncio.to_thread(token_usage.record_usage, endpoint_id, tally.usage)
            except Exception:
                logger.exception("record_usage failed for endpoint %s", endpoint_id)
        if scope:
            await asyncio.to_thread(_finish_bot_turn, brain, prompt, task, surface, context, tally, status, outcome,
                                    outside)
        if status != "stopped":
            from services import know_how_learner   # shared know-how (know_how_learner)
            if know_how_learner.enabled():
                know_how_learner.observe_task(task, prompt, brain, tally, context, status, outcome, outside)
    if used is not None:
        used["tool_calls"] = outcome.tool_calls   # a stepped routine reads this to judge what its next step may trust
    return outcome.text


def turn_taint_sources(brain) -> Optional[list]:
    """The outside-content marks of the brain's last turn, or None when the brain does not report them. A caller
    that needs to know the turn was clean must treat None as not clean."""
    taint = getattr(brain, "turn_taint", None)
    if taint is not None and hasattr(taint, "sources"):
        return list(taint.sources)
    reported = getattr(brain, "last_turn_taint_sources", None)
    return None if reported is None else list(reported)


def _finish_bot_turn(brain, prompt, task: dict, surface: str, context, tally, status: str, outcome,
                     outside: bool) -> None:
    """The notebook's part after a bot's unattended run, however it ended (memory capture, skill counter;
    services/bot_turn_context.py background_done). Never raises into the run.

    The run counts as the person's own work only when the person wrote it (the record says so: task["authored_by"]),
    it is a routine, goal or card (not a bot's result coming back), and nothing from outside reached it. A brain
    that cannot say what its turn read is treated as having read outside content."""
    try:
        from services import bot_turn_context
        sources = turn_taint_sources(brain)
        clean = not outside and sources == []
        authored = surface in ("goal", "card") and task.get("authored_by") == "person"
        bot_turn_context.background_done(prompt.scope, run_id=context.run_id, status=status,
                                         work=str(task.get("prompt") or ""),
                                         reply=outcome.text if outcome is not None else "",
                                         tool_calls=tally.tool_calls, owner_authored=authored, tainted=not clean)
    except Exception:
        logger.exception("the notebook's bookkeeping after run %s failed", context.run_id)


# -- starting and stopping runs ---------------------------------------------------

def _lock(task_id: str) -> asyncio.Lock:
    loop = asyncio.get_running_loop()
    held = _locks.get(task_id)
    if held is None or held[0] is not loop:
        held = _locks[task_id] = (loop, asyncio.Lock())
    return held[1]


def run_in_progress(task_id: str) -> bool:
    return task_id in _running


def running_count() -> int:
    """Task, card and goal runs going right now, every account together (the Mac's Quit question)."""
    return sum(1 for work in _running.values() if not work.done())


async def start_run(task: dict, source: str = "manual", wait: bool = False) -> bool:
    """Run a task, card or goal now, unless that task is already running:
    then False straight away, or with wait=True, run once the current run
    has finished (a trigger's event or an answer must not be lost). source:
    "schedule" (claims the occurrence: the schedule moves on first), or
    "manual", "trigger", "answer" (the schedule is left alone). Returns True
    once this run has ended, however it ended. Agent admission refusals raise
    AdmissionDenied with the reason; an unclaimable card returns False."""
    lock = _lock(task["id"])
    if lock.locked() and not wait:
        return False
    async with lock:
        # A queued schedule may have been paused while the lock was held
        # (2026-10-15). Admission must see the live task, not the due snapshot.
        if source == "schedule" and task.get("schedule_kind") != "card":
            task = task_service.get_task(task["id"])
            if task is None or not task_service.is_due(task["id"]):
                return False
        work = asyncio.get_running_loop().create_task(_run_task(task, source))
        _running[task["id"]] = work
        if source == "schedule":
            _scheduled.add(task["id"])
        try:
            # wait() rather than awaiting the work: stopping it cancels the
            # work, not whoever started it (a Run now request, say).
            await asyncio.wait({work})
        except asyncio.CancelledError:
            # Cancelling the starter must not orphan its work or reservation
            # (Agents 2.0, 2026-10-13).
            work.cancel()
            await asyncio.gather(work, return_exceptions=True)
            raise
        finally:
            # Also covers cancellation before the worker enters its handler
            # (2026-10-15); helper cancellation is safe to repeat.
            if work.cancelled():
                helpers.stop_parent(f"task:{task['id']}")
                _record_stopped(task["id"])
            _running.pop(task["id"], None)
            if task["id"] in _stopped:
                _stopped.discard(task["id"])
                task_service.stop_ended(task["id"])
            _scheduled.discard(task["id"])
        if work.cancelled():
            events.emit("task.stopped", f"{task['name']} was stopped", task_id=task["id"])
            logger.info("'%s' (%s) was stopped", task["name"], task["id"])
        elif work.exception() is not None:
            if isinstance(work.exception(), AdmissionDenied):
                raise work.exception()
            # Each run records its own failures; this is a bug in that path.
            logger.error("'%s' (%s): the run raised", task["name"], task["id"], exc_info=work.exception())
        elif work.result() is False:
            return False
    return True


def stop_run(task_id: str) -> bool:
    """Stop a running task, card or goal. False when it is not running."""
    work = _running.get(task_id)
    if work is None or work.done():
        return False
    _stopped.add(task_id)
    work.cancel()
    try:    # in the run's own account: the kill switch stops every account's
        work.get_context().copy().run(_write_stop, task_id)
    except Exception:
        logger.exception("task %s was stopped, but that could not be written down yet", task_id)
    return True


def _write_stop(task_id: str) -> None:
    from core import bot_routine_runner
    task_service.stop_asked(task_id, **bot_routine_runner.stop_of(task_id))


def start_in_background(task: dict, source: str) -> asyncio.Task:
    """A run started by an event (a trigger, an answer) rather than by a
    person waiting on it: in the background, after any run of the same task
    already going."""
    async def start():
        try:
            return await start_run(task, source, wait=True)
        except AdmissionDenied:
            # The shared boundary already reports the reason in the feed;
            # event callers have no waiting HTTP request to receive it.
            return False

    return asyncio.get_running_loop().create_task(start())


async def _run_task(task: dict, source: str = "manual") -> Optional[bool]:
    # Lines logged while the task runs name it (core/logs.py).
    tag = log_files.set_log_tag(f"task:{task['id']}")
    card, work_id = task.get("schedule_kind") == "card", task["id"]
    raised: list = []
    try:
        from core import default_model
        late, due_at = recovery.catches_up(task), task.get("next_run_at")
        if source == "schedule" and not card and task_service.skip_overdue_occurrence(task["id"], runs_late=late):
            # Missed while Kairos was off: one catch-up run now with task_run_recovery on, else skipped as before.
            caught = recovery.catch_up(task, due_at)
            if caught is None:
                return False
            task, source = caught, "catchup"
        from core import safety_controls
        held = safety_controls.halted()
        if held:
            # The kill switch (field report item 41): nothing starts while it is on, whoever asks.
            raise AdmissionDenied(held)
        if task.get("agent_id"):
            from services.bot_spend import check
            check(task["agent_id"])
        if card and not job_origin.pressed(task, source) and task.get("status") != "running":
            from services import routine_access
            if routine_access.card_waits(task):
                return False        # it stays in Ready until the person allows its API key; no attempt is spent
        if card:
            _asked_on[work_id] = default_model.for_tasks()
        # Every background surface enters here, before claiming work or
        # connecting a model. The context owns admission through recording
        # failures/stops and disconnecting (Agents 2.0, 2026-10-13).
        with task_scope.bind(task), (agent_service.run(task["agent_id"], card_id=task["id"] if card else None,
                                task_id=None if card else task["id"])
              if task.get("agent_id") else nullcontext([])) as raised:
            reservation = None
            if card and task.get("status") != "running":
                # 2.4.0 Token §5 (team_token_reservations, off by default): a delegated card's start reserves its
                # projected input against its job's ceiling, or waits; nothing is claimed while it waits.
                from core import bot_assignments
                from services import bot_team_dispatch
                try:
                    reservation = bot_team_dispatch.reserve_for(task)
                except bot_assignments.Paused as paused:
                    logger.info("card '%s' (%s) paused: %s", task["name"], task["id"], paused)
                    return False
                task = task_service.claim_next_card(card_id=task["id"], source=source)
                if task is None:
                    bot_assignments.release(reservation)
                    return False
            elif source == "schedule" and not card:
                # Claim before the first await: a crash loses this occurrence
                # rather than repeating it on the next scheduler pass.
                if task_service.claim_occurrence(task["id"]) is None:
                    return False
            try:
                if card:
                    task_service.mark_running(task["id"])
                with job_origin.job(job_origin.of_task(task)):
                    await _run_task_tagged(task, source)
            except asyncio.CancelledError:
                helpers.stop_parent(f"task:{task['id']}")
                _record_stopped(task["id"])
                raise
            finally:
                if reservation:
                    from services import bot_team_dispatch
                    bot_team_dispatch.release_for(reservation, task["id"])
    except SpendCap as exc:
        # A refusal is still a failed run receipt, with no model connection.
        context = runs.RunContext("card" if card else "goal", agent_id=task.get("agent_id"),
                                  task_id=task["id"], trigger="routine")
        task_service.note_run(task["id"], context.run_id)
        runs.record(context, runs.Tally(), "failed", detail="spend_cap: " + str(exc))
        task_service.record_run(task["id"], output="", error="spend_cap: " + str(exc))
        if source == "schedule" and not card:
            task_service.skip_occurrence(task["id"], "Monthly spend cap reached")
        events.emit("task.refused", "Monthly spend cap reached", level="warn", task_id=task["id"])
        raise AdmissionDenied(str(exc)) from exc
    except AdmissionDenied as exc:
        if source == "schedule" and not card:
            task_service.skip_occurrence(task["id"], str(exc))
        events.emit("task.refused", f"Not run: {exc}.", level="warning", task_id=task["id"])
        logger.info("'%s' (%s): not run: %s", task["name"], task["id"], exc)
        raise
    finally:
        if card and task and task.get("agent_id"):
            # Answers raised during the run belong to the next run. The
            # questions list is filled only when the context exits.
            if (task.get("reply_to") and task.get("status") == "review"
                    and any(i["kind"] == "question" and i["status"] == "answered" for i in raised)
                    and not agent_service.open_items_for_card(task["id"])):
                task_service.set_card_status(task["id"], "ready")
        _asked_on.pop(work_id, None)
        log_files.reset_log_tag(tag)


async def _run_card(card: dict) -> None:
    """Run a claimed card once: its result goes to Review; a failure goes
    back to Ready for a retry, or to Blocked when out of attempts."""
    brain = None
    agent = agent_service.get(card.get("agent_id"))
    epoch = card.get("lease_epoch")  # the claim this run holds; a later claim of the same card fences it out
    # A card another bot assigned: nobody watches this run, so a step that needs the person's OK asks in the
    # teammate's work thread and their Inbox (Bot team approvals, 2026-11-11).
    from contextlib import ExitStack
    from core import bot_policy
    from services.agent_handoff import route_for_card
    routes = ExitStack()
    route = route_for_card(card) if agent else None
    if route:
        routes.enter_context(bot_policy.routing_asks(f"agent:{agent['id']}", route))
    try:
        brain = _task_brain(card)
        await brain.connect()
        if card.get("context") and hasattr(brain, "pending_reference_taint"):
            brain.pending_reference_taint = "context from another conversation"
        elif card.get("taint") and hasattr(brain, "pending_reference_taint"):
            brain.pending_reference_taint = card["taint"]   # written by a turn that had read outside content (full_autonomy)
        prompt = task_service.card_prompt(card)
        if (agent and task_service.card_has_dependency_result(card)
                and hasattr(brain, "pending_reference_taint") and not brain.pending_reference_taint):
            # Another card's result sits in this prompt: outside content, whatever wrote it.
            brain.pending_reference_taint = "result of another card"
        earlier = task_service.outside_in_prompt(card)
        if earlier and hasattr(brain, "pending_reference_taint") and not brain.pending_reference_taint:
            brain.pending_reference_taint = earlier   # sent back or tried again: it carries on from what the first run read
        given = str(getattr(brain, "pending_reference_taint", "") or "")
        if agent:
            await agent_service.aprefetch_context(agent["id"])
            prompt = agent_service.run_prompt(agent, prompt)
        async with file_checkpoints.around_turn(f"card:{card['id']}", bot=bool(card.get("agent_id"))):
            output = await complete(brain, prompt, card, "card")
        read = turn_taint_sources(brain)
        if read == [] and getattr(getattr(brain, "turn_taint", None), "tainted", False):
            read = ["outside content"]      # marked without a name
        outside = given or (None if read is None else ", ".join(read)[:200])
        if task_service.finish_card(card["id"], output, epoch=epoch, outside=outside) is None:
            return
        from services.agent_handoff import delegated_by_bot, finished
        if delegated_by_bot(card):
            # A teammate's work for another bot goes back to that bot, not to the person's review (autonomous
            # Content team, 2026-11-17): the requesting bot reads the result in its thread and carries on.
            finished(card, output)
        else:
            events.emit("card.review", f"{card['name']} is ready for review", task_id=card["id"])
            if agent:
                agent_service.notify_review(agent["id"], card)
            finished(card, output)
        logger.info("card '%s' (%s) finished; waiting for review", card["name"], card["id"])
    except bot_model_holds.ModelsUnavailable as gone:
        # None of its bot's allowed models can be used and nothing ran: back to Ready, no attempt spent, held.
        if task_service.hold_card(card["id"], epoch=epoch) is not None:
            bot_model_holds.hold(gone.bot, "card", gone.states, owner=task_scope.owner_for(card), task_id=card["id"],
                                 title=card["name"])
    except Exception as e:
        failed = task_service.fail_card(card["id"], str(e) or type(e).__name__, epoch=epoch)
        if failed is None:
            return
        blocked = failed["status"] == "blocked"
        events.emit("card.blocked" if blocked else "card.retry",
                    f"{card['name']} {'is blocked' if blocked else 'failed and will retry'}: {e}",
                    level="error" if blocked else "warning", task_id=card["id"])
        logger.exception("card '%s' (%s) failed (attempt %s)", card["name"], card["id"], card["attempts"])
    finally:
        routes.close()
        if brain is not None:
            await brain.disconnect()


async def dispatch_cards() -> Optional[dict]:
    """One pass of the work board: recover runs that were lost, then run the
    oldest Ready card whose dependencies are Done. Returns the card run."""
    for card in task_service.reclaim_stale_cards(running=set(_running)):
        logger.warning("card '%s' (%s): its run was lost; now %s", card["name"], card["id"], card["status"])
    for card in task_service.list_tasks():
        if (card.get("reply_to") or card.get("requester")) and card.get("status") == "ready":
            task_service._sync_handoff(card)
    account = accounts.effective_account()
    # 2026-10-14: reconciliation starts admitted follow-up turns separately;
    # a long coordinator reply must not hold the board's next dispatch.
    from services.agent_handoff import review_pending, wake_batches, wake_questions
    asyncio.get_running_loop().create_task(wake_questions())
    asyncio.get_running_loop().create_task(wake_batches())
    asyncio.get_running_loop().create_task(review_pending())
    card = task_service.next_card(eligible=lambda c: _card_startable(c, account))
    if card is not None:
        key = (account, card.get("agent_id") or "")
        _card_claims.add(key)  # before the first await: a pass started beside this one sees the bot as busy
        try:
            if not await start_run(card, "schedule"):
                return None
        except AdmissionDenied:
            return None
        finally:
            _card_claims.discard(key)
    return card


def _bot_busy(account: str, agent_id: str) -> bool:
    """This account's bot already has a card running or being started: its next card waits (one at a time per bot)."""
    return (account, agent_id) in _card_claims or any(
        c["schedule_kind"] == "card" and c["status"] == "running" and (c.get("agent_id") or "") == agent_id
        for c in task_service.list_tasks())


def _card_startable(card: dict, account: str) -> bool:
    from services import routine_access
    return _card_free(card, account) and not routine_access.card_waits(card)     # asked last: only what would start now asks


def _card_free(card: dict, account: str) -> bool:
    if not (agent_may_run(card) and not _bot_busy(account, card.get("agent_id") or "")):
        return False
    if bot_model_holds.find(task_id=card["id"]):
        return False   # waiting for one of its bot's models
    if card.get("assignment_id"):
        from services import bot_card_concurrency, bot_cost_ceiling, bot_team_dispatch
        if bot_team_dispatch.would_pause(card) or not bot_card_concurrency.startable(card):
            return False
        if bot_cost_ceiling.enabled():
            from core import bot_assignments
            node = bot_assignments.get(card["assignment_id"]) or {}
            return not bot_cost_ceiling.over(node.get("root_id"))
        return True
    return True


def held_back(task: dict, waits: str) -> str | None:
    """Why an answer could start no run of this task now (the kill switch, its bot's spend cap), or None. Asked before the
    answer is taken: start_in_background has nobody to tell."""
    from core import safety_controls
    from services import bot_spend
    held = safety_controls.halted()
    return f"{held} {waits}" if held else bot_spend.refusal(task.get("agent_id"), waits)


def agent_may_run(task: dict) -> bool:
    """A board selection hint, not enforcement: run() reserves the slot
    when this work actually starts (Agents 2.0, 2026-10-13)."""
    return not task.get("agent_id") or agent_service.can_run(task["agent_id"], task.get("id"))[0]


async def _run_goal(task: dict, agent: dict) -> None:
    """One check of an agent's standing goal. The reply is its report unless
    it is [SILENT] (nothing worth the person's attention); either way the run
    is in the history."""
    brain = None
    try:
        brain = _task_brain(task)
        await brain.connect()
        if task.get("taint") and hasattr(brain, "pending_reference_taint"):
            brain.pending_reference_taint = task["taint"]
        await agent_service.aprefetch_context(agent["id"])
        async with file_checkpoints.around_turn(f"task:{task['id']}", bot=True):
            output = await complete(brain, agent_service.run_prompt(agent, task["prompt"], goal=task), task, "goal")
        task_service.record_run(task["id"], output=output)
        if task.get("report_when") == "always" or not is_silent(output):
            item = agent_service.add_item(agent["id"], "report", task["name"], output, routine_id=task["id"])
            if item.get("run_count", 1) == 1:
                agent_service.notify(item)
        events.emit("task.run", f"{agent['name']} checked \"{task['name']}\"", task_id=task["id"])
    except bot_model_holds.ModelsUnavailable as gone:
        task_service.drop_active_run(task["id"])
        bot_model_holds.hold(gone.bot, "routine", gone.states, owner=task_scope.owner_for(task), task_id=task["id"],
                             title=task["name"], missed=1, source="reconnect")
    except Exception as e:
        task_service.record_run(task["id"], output="", error=str(e))
        events.emit("task.failed", f"{agent['name']}'s goal \"{task['name']}\" failed: {e}", level="error",
                    task_id=task["id"])
        logger.exception("agent goal '%s' (%s) failed", task["name"], task["id"])
    finally:
        if brain is not None:
            await brain.disconnect()


def _routine_not_started(task: dict, source: str, reason: str) -> None:
    if task.get("routine"):
        from core import bot_routine_runner
        bot_routine_runner.not_started(task, source, reason)


async def _run_task_tagged(task: dict, source: str) -> None:
    older_accounts.forget(task["id"])   # a note of a run that ended without a record
    if task.get("schedule_kind") == "card":
        await task_service.landed()  # the card's claim is on disk before its work starts
        await _run_card(task)
        return
    if source != "schedule":  # a scheduled run's start was stamped by its claim
        task_service.mark_started(task["id"], source)
    task_service.mark_running(task["id"])
    # The claim and the run record are on disk before any work starts, so a crash from here on loses this
    # occurrence rather than running it twice (saves are coalesced off the loop, core/store_writer.py).
    await task_service.landed()
    from core import default_model
    from services import routine_access
    _asked_on[task["id"]] = default_model.for_tasks()
    blocked = routine_access.before_run(task, source)
    if blocked:
        # It cannot reach what it needs (routine_access_check): not run, paused, the owner told once.
        task_service.record_run(task["id"], output="", error=blocked)
        events.emit("task.refused", f"{task['name']}: {blocked}", level="warning", task_id=task["id"])
        _routine_not_started(task, source, blocked)
        return
    from services import task_needs
    unmet = None if task.get("builtin_action") else task_needs.before_run(task, source)
    if unmet:
        # A tool or connector it declared is gone (task_declared_tools): a FAILED run that says so, never "nothing new".
        task_service.record_run(task["id"], output="", error=unmet)
        events.emit("task.refused", f"{task['name']}: {unmet}", level="warning", task_id=task["id"])
        _routine_not_started(task, source, unmet)
        return
    held = limit_watch.hold(task)
    if held:
        # Its model's usage limit is reached (limit_watch): nothing started, one run after the reset.
        task_service.record_run(task["id"], output="", error=held)
        events.emit("task.held", f"{task['name']}: {held}", level="warning", task_id=task["id"])
        return
    task = routine_access.begin(limit_watch.begin(task, source), source)
    await task_service.landed()   # on disk before the work, as the claim is: a crash loses the waiting run, never doubles it
    # Only here is it known whether this run goes on after a yes to a step: such a run may have waited for a limit or access.
    with job_origin.job(job_origin.of_run(task)):
        await _run_begun(task, source)


async def _run_begun(task: dict, source: str) -> None:
    if task.get("routine"):
        # A routine (Bots redesign phase 3): checks, a hidden run conversation,
        # classed failures and one result, in core/bot_routine_runner.py.
        from core import bot_routine_runner
        await bot_routine_runner.execute(task, source)
        return
    agent = agent_service.get(task.get("agent_id"))
    if agent:
        await _run_goal(task, agent)
        return
    builtin_id = task.get("builtin_action")
    if builtin_id:
        await _run_builtin_task(task, builtin_id)
        return

    brain = None
    try:
        brain = _task_brain(task)
        await brain.connect()
        if task.get("taint") and hasattr(brain, "pending_reference_taint"):
            brain.pending_reference_taint = task["taint"]
        # A run resumed after its parked step was approved carries the earlier note (services/task_park.py).
        prompt = task["prompt"] + (task.get("resume_note") or "")
        from services import know_how_lookup   # a scheduled run's saved how-tos (know_how_lookup)
        prompt += know_how_lookup.block(know_how_lookup.task_owner(task), task["prompt"])
        async with file_checkpoints.around_turn(f"task:{task['id']}"):
            output = await complete(brain, dated_prompt(task, prompt), task, "task")
        delivery_id = _deliver(task, output)
        recovery.on_success(task["id"], task)
        task_service.record_run(task["id"], output=output, delivery_id=delivery_id)
        events.emit("task.run", f"{task['name']} ran successfully", task_id=task["id"])
        logger.info("task '%s' (%s) ran successfully", task["name"], task["id"])
    except Exception as e:
        # Why it failed, its steps so far and a safe retry (services/task_recovery.py, task_run_recovery).
        from services import sent_check
        await sent_check.prepare(task["id"])   # an email send in the failed run: look in Gmail Sent before any retry
        recovery.on_failure(task["id"], e, run=task)
        task_service.record_run(task["id"], output="", error=str(e))
        events.emit("task.failed", f"{task['name']} failed: {e}", level="error", task_id=task["id"])
        logger.exception("task '%s' (%s) failed", task["name"], task["id"])
    finally:
        if brain is not None:
            await brain.disconnect()


def dated_prompt(task: dict, prompt: str, now: Optional[datetime] = None) -> str:
    """A scheduled run's prompt with the local date, time and time zone in front (2.3.2 field report: a run sent the
    prompt as written did not know what day it was). The zone is the task's own time_zone, else this computer's, as
    the built-in tasks already do (core/builtin_tasks.py)."""
    moment = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    zone_name = task.get("time_zone")
    try:
        local = moment.astimezone(ZoneInfo(zone_name)) if zone_name else moment.astimezone()
    except (ZoneInfoNotFoundError, ValueError, TypeError):
        zone_name, local = None, moment.astimezone()
    offset = local.strftime("%z")
    offset = f"UTC{offset[:3]}:{offset[3:]}" if offset else "UTC"
    label = f"{zone_name}, {offset}" if zone_name else f"{local.tzname() or 'local time'}, {offset}"
    hour = local.strftime("%I").lstrip("0") or "12"
    stamp = f"{local:%A, %B} {local.day}, {local.year}, {hour}:{local:%M %p} ({label})"
    return f"[Scheduled run. It is now {stamp}.]\n\n{prompt}"


async def _run_builtin_task(task: dict, builtin_id: str) -> None:
    """Built-in tasks (David's ask 2026-08-31, see core/builtin_tasks.py)
    take a different execution path than a normal prompt task: "action" kind
    runs a plain Python function with no model call at all; "llm" kind
    builds a fresh, data-grounded prompt at RUN time (not creation time, so
    a recurring Daily Brief always reflects today's real data)."""
    defn = BUILTIN_TASKS.get(builtin_id)
    if defn is None:
        task_service.record_run(task["id"], output="", error=f"unknown builtin action: {builtin_id}")
        return
    try:
        if defn["kind"] == "action":
            output = await defn["run"]()
        else:
            with accounts.by_itself() as notes:
                prompt = await defn["build_prompt"]()
            older_accounts.keep(task["id"], notes)
            if defn.get("tool_free"):
                output = await _tool_free_builtin(task, prompt, builtin_id)
            else:
                brain = _task_brain(task)
                try:
                    await brain.connect()
                    async with file_checkpoints.around_turn(f"task:{task['id']}"):
                        output = await complete(brain, prompt, task, "task")
                finally:
                    await brain.disconnect()
        delivery_id = _deliver(task, output)
        task_service.record_run(task["id"], output=output, delivery_id=delivery_id)
        events.emit("task.run", f"{task['name']} ran successfully", task_id=task["id"])
        logger.info("builtin task '%s' (%s) ran successfully", task["name"], task["id"])
    except Exception as e:
        task_service.record_run(task["id"], output="", error=str(e))
        events.emit("task.failed", f"{task['name']} failed: {e}", level="error", task_id=task["id"])
        logger.exception("builtin task '%s' (%s) failed", task["name"], task["id"])


async def _tool_free_builtin(task, prompt, job):
    from core import model_endpoints
    from core.turn_taint import TurnTaint
    from services import bot_side_jobs

    endpoint_id = task_endpoint_id(task)
    endpoint = model_endpoints.get_endpoint(endpoint_id) if endpoint_id else None
    if endpoint_id and endpoint is None:
        raise ValueError("The model connection was removed. Pick another on Tasks.")
    if endpoint is None:
        _default_endpoint(task)   # says so when nothing is connected
        endpoint = {"id": None, "kind": "claude_cli"}
    elif endpoint["kind"] not in bot_side_jobs.kinds():   # never another in its place: it could cost money
        raise ValueError(f"{endpoint.get('name') or 'This connection'} cannot write this without tools here. Pick another model for it on Tasks.")
    taint = TurnTaint()
    if getattr(prompt, "taint", None):
        taint.mark(prompt.taint)
    result = await bot_side_jobs.generate({"agent_id": task.get("agent_id"), "task_id": task["id"]}, prompt,
                                          job=job, taint=taint, engine={"endpoint": endpoint,
                                          "model": endpoint.get("model"), "helper": False})
    task_service.note_run(task["id"], result.run_id)
    return result.text


# -- the loop -------------------------------------------------------------------------

async def _run_due() -> None:
    """The scheduled lane: every task due now, one after another."""
    from core import safety_controls
    stopped = safety_controls.halted()   # what was promised waits for the kill switch: it starts when that is lifted
    for task in [] if stopped else recovery.due_retries():
        # A failed run's safe retry (services/task_recovery.py): after its wait, never past an outside action.
        run = recovery.retry_run(task)
        try:
            if not await start_run(run, "retry"):
                recovery.retry_later(run)   # still running: tried again on a later pass
        except AdmissionDenied:
            continue
    for task in [] if stopped else limit_watch.due_after_reset():
        # Held while its model's usage limit was reached: one run now, after the reset. While another run of the task is
        # going it stays on the task: what that run covers it took with it (limit_watch.begin), the rest goes on a later pass.
        if _lock(task["id"]).locked():
            continue
        try:
            await start_run(limit_watch.after_reset_run(task), "after_reset")
        except AdmissionDenied:
            continue
    from services import routine_access
    for task in [] if stopped else routine_access.due_back():
        # It could not reach what it needs at its time, and now can: one run now, as above.
        if _lock(task["id"]).locked():
            continue
        try:
            await start_run(routine_access.take(task), "after_access")
        except AdmissionDenied:
            continue
    for task in task_service.due_tasks():
        if task.get("routine"):
            continue  # the Bots lane (core/bot_routine_runner.py) decides when a routine starts
        if not task_service.is_due(task["id"]):
            continue  # claimed or changed since the list was read
        try:
            started = await start_run(task, "schedule")
        except AdmissionDenied:
            # The boundary skips refused occurrences so enabling an agent
            # again never floods it with missed checks.
            continue
        if not started and task["id"] not in _scheduled and task_service.is_due(task["id"]):
            # Already running (a Run now, say): this occurrence is covered, or with task_run_recovery on, queued to
            # run right after it.
            queued = recovery.queue_after_current(task)
            task_service.skip_occurrence(task["id"], "queued behind the run still going" if queued
                                         else "the task was already running")
            logger.info("task '%s' (%s) was due while already running; skipped to its next time",
                        task["name"], task["id"])


def lane(name: str, account_id: Optional[str] = None) -> Optional[asyncio.Task]:
    """A lane's current run for an account (the current one by default)."""
    return _lanes.get((account_id or accounts.effective_account(), name))


def _lane_free(name: str, account_id: str = "") -> bool:
    return _lane_free_key((account_id, name))


def _lane_free_key(key: tuple) -> bool:
    lane = _lanes.get(key)
    return lane is None or lane.done()


async def _tick() -> None:
    """One pass of the loop, for every account (Multi-Account group 5: each has its own tasks, cards,
    outbox and bot notebooks): start a lane that is free and has work, and send the outbox's due
    messages. A run started here keeps its account. Never waits on a run."""
    loop = asyncio.get_running_loop()
    for account_id in accounts.all_accounts():
        with accounts.as_account(account_id):
            try:
                await _tick_account(loop, account_id)
            except Exception:
                logger.exception("scheduler: the pass for account %s failed", account_id)
            try:   # the vault's passages stay current without a message waiting for it
                from core.memory import vault_passages
                vault_passages.tick()   # on its own thread: never waits for a disk
            except Exception:
                logger.exception("the vault's passage index could not be looked at")
    try:
        from services import watchdog
        watchdog.note_tick()
    except Exception:  # noqa: BLE001
        logger.exception("could not note the scheduler tick")
    try:
        from services import speech_idle
        await speech_idle.tick()
    except Exception:
        logger.exception("could not give back an unused speech engine's memory")
    _youtube_daily(loop)
    _social_daily(loop)
    _hands_off_due(loop)
    _page_reads_due(loop)
    _check_mcp_servers(loop)
    try:
        from services.bot_keep_warm import tick
        await tick()
    except Exception:
        logger.exception("cache upkeep tick failed")
    try:
        from services import chat_idle_close
        chat_idle_close.tick()
    except Exception:
        logger.exception("could not close idle chats")


_youtube = {"task": None, "last": 0.0}
YOUTUBE_LOOK_EVERY_SECONDS = 900


def _youtube_daily(loop) -> None:
    """Content Studio's daily YouTube analytics sync (read-only): every 15 minutes look at each account, and
    sync the ones that connected it and are due. Starts nothing for an account that never connected."""
    import time as clock
    running = _youtube["task"]
    if (running is not None and not running.done()) or clock.time() - _youtube["last"] < YOUTUBE_LOOK_EVERY_SECONDS:
        return
    _youtube["last"] = clock.time()
    from services.content_studio import youtube
    _youtube["task"] = loop.create_task(youtube.sync_all_due())


_social = {"task": None, "last": 0.0}


def _social_daily(loop) -> None:
    """Content Studio's daily official TikTok and Instagram numbers (services/content_studio/social.py): every 15
    minutes look at each account, and sync the ones with a connected channel that are due."""
    import time as clock
    running = _social["task"]
    if (running is not None and not running.done()) or clock.time() - _social["last"] < YOUTUBE_LOOK_EVERY_SECONDS:
        return
    _social["last"] = clock.time()
    from services.content_studio import social
    _social["task"] = loop.create_task(social.sync_all_due())


_hands_off = {"task": None, "last": 0.0}


def _hands_off_due(loop) -> None:
    """Content Studio's hands-off posting (services/content_studio/handsoff.py): every five minutes, for each account
    that switched it on, post the approved YouTube and Instagram posts that are due and send the Producer's batched
    update. An account with it off does nothing."""
    import time as clock
    from services.content_studio import handsoff
    running = _hands_off["task"]
    if (running is not None and not running.done()) or clock.time() - _hands_off["last"] < handsoff.LOOK_EVERY_S:
        return
    _hands_off["last"] = clock.time()
    _hands_off["task"] = loop.create_task(handsoff.tick_all_due())


_page_reads ={"task": None, "last": 0.0}


def _page_reads_due(loop) -> None:
    """Content Studio's page-read analytics (TikTok and Instagram, read-only from the person's own signed-in pages):
    every half hour look at each account that turned it on; each post is still read at most once in 20 hours, and only
    while the desktop app is open (services/content_studio/page_reads.py has the limits)."""
    import time as clock
    from services.content_studio import page_reads
    running = _page_reads["task"]
    if (running is not None and not running.done()) or clock.time() - _page_reads["last"] < page_reads.LOOK_EVERY_S:
        return
    _page_reads["last"] = clock.time()
    if page_reads.available():
        _page_reads["task"] = loop.create_task(page_reads.read_all_due())


async def _tick_account(loop, account_id: str) -> None:
    from core import safety_controls
    if safety_controls.halted():
        # The kill switch holds new runs and queued channel sends for this account until it is turned off. Runs
        # that come due meanwhile start when it is off, or are skipped as overdue by the usual rule.
        await _memory_tick()
        return
    if _lane_free("schedule", account_id):
        try:
            has_due = any(not t.get("routine") for t in task_service.due_tasks())
            # A planned retry or a run held for a usage limit's reset is due work too (services/task_recovery.py,
            # services/limit_watch.py), and so is one that waited for a connector (services/routine_access.py).
            from services import routine_access
            has_due = has_due or bool(recovery.due_retries()) or bool(limit_watch.due_after_reset()) or bool(routine_access.due_back())
        except Exception:
            # One bad row must not stop the card lane, the outbox or the checks below.
            logger.exception("scheduler: could not scan for due tasks")
            has_due = False
        if has_due:
            _lanes[(account_id, "schedule")] = loop.create_task(_run_due())
    # One card per pass (see dispatch_cards). Every pass also starts the board's upkeep (answers, batch wakes, reviews:
    # each guards against running twice); a second and third pass start only while other bots have cards waiting, up
    # to CARD_CONCURRENCY cards at once for the account.
    started = 0
    if _lane_free("card", account_id):
        _lanes[(account_id, "card")] = loop.create_task(dispatch_cards())
        started = 1
    waiting = {c.get("agent_id") or "" for c in task_service.ready_cards(eligible=lambda c: _card_startable(c, account_id))}
    for index in range(1, CARD_CONCURRENCY):
        if len(waiting) <= started:
            break
        key = (account_id, "card", index)
        if _lane_free_key(key):
            _lanes[key] = loop.create_task(dispatch_cards())
            started += 1
    if limit_watch.sweep_due(account_id):
        # Sign-ins and usage limits of the connections scheduled work uses: warn early, alert once (limit_watch).
        loop.create_task(limit_watch.sweep())
    from services import email_batches, email_checks, routine_access
    if routine_access.sweep_due(account_id):
        # Paused routines whose access is fixed turn themselves back on (routine_access_check).
        routine_access.sweep_paused()
    if email_checks.sweep_due(account_id):
        # Delivery failures naming an address sent to lately: the owner is told once per address (email_checks).
        loop.create_task(email_checks.bounce_sweep())
    if email_batches.enabled():
        # Approved scheduled emails and mailings that are due, one message per batch per pass (email_batches).
        try:
            await email_batches.send_due()
        except Exception:
            logger.exception("scheduler: scheduled email sending failed")
    from services import send_queue_texts
    if send_queue_texts.enabled():
        # Texts the owner approved in the morning queue, one per pass, through their own Mac (send_queue_texts). On its own
        # task: a Mac that is slow to answer never holds up scheduled work.
        loop.create_task(send_queue_texts.pass_due(account_id))
    await outbox.send_due()
    await _memory_tick()


async def _memory_tick() -> None:
    """The notebook's maintenance (services/bot_memory_upkeep.py): one nonblocking pass that starts capture, the
    daily tidy and dream, and due skill reviews in the background. It replaces the old heuristic upkeep loop
    (Bots Phase 2); the two never run together."""
    try:
        from services import bot_memory_upkeep
        await bot_memory_upkeep.tick()
    except Exception:
        logger.exception("memory tick failed")


async def stop_memory() -> None:
    """Cancel the notebook's background jobs (shutdown). Their cursors are already saved."""
    try:
        from services import bot_memory_upkeep
        await bot_memory_upkeep.shutdown()
    except Exception:
        logger.exception("memory shutdown failed")


def _check_mcp_servers(loop) -> None:
    """Every CHECK_EVERY_SECONDS, in the background: how a held MCP tool
    reaches Claude chats, whose tools Claude Code lists itself. The first
    pass after a start is due at once (`last` starts at 0): it is also what
    writes down with which marks the tools of a connector from before
    `connector_paid_calls` were accepted, so its plain looks stop asking."""
    import time as clock
    from core import integrations, mcp_client
    running = _mcp_check["task"]
    if (running is not None and not running.done()) or \
            clock.time() - _mcp_check["last"] < integrations.CHECK_EVERY_SECONDS:
        return
    _mcp_check["last"] = clock.time()
    _mcp_check["task"] = loop.create_task(_check_all_accounts(mcp_client.check_all))


async def _check_all_accounts(check_all) -> None:
    """One check pass over every account's MCP servers, one account at a time."""
    for account_id in accounts.all_accounts():
        try:
            with accounts.as_account(account_id):
                await check_all()
        except Exception:
            logger.exception("MCP check failed for account %s", account_id)


async def _poll_loop() -> None:
    while True:
        try:
            await _tick()
        except Exception:
            logger.exception("task_scheduler poll loop iteration failed")
        await asyncio.sleep(POLL_INTERVAL_SECONDS)


def _when(iso: Optional[str]) -> str:
    if not iso:
        return ""
    try:
        return datetime.fromisoformat(iso).astimezone().strftime("%a %b %d, %H:%M")
    except ValueError:
        return iso


_closing = False


def closing() -> None:
    """Kairos is closing: a run cancelled from here on was cut off, not stopped by a person."""
    global _closing
    _closing = True


def _record_stopped(task_id: str) -> None:
    """A cancelled run is the person's stop, except while Kairos closes (macOS asks the server to finish, so its runs are
    cancelled too): then the marks of the run stay, and the next start reports and retries it as cut off. One stopped
    before that, whose model's program was still ending, stays stopped."""
    if not _closing or task_id in _stopped:
        task_service.record_stopped(task_id)


def _cut_off_runs() -> None:
    """At the start: what Kairos was closed in. First what goes again by itself, then the notices, so that they say what is so."""
    from core import bot_routine_runner
    lost, stopped = task_service.recover_interrupted_runs(), {}
    bot_routine_runner.recover(lost, stopped)
    for task in lost:
        _report_lost(task, stopped.get(task["id"]))


def _report_lost(task: dict, used: Optional[list] = None) -> None:
    """A run cut off by Kairos closing: said in the feed, and on the task's
    channel when it has one. `used`: what a routine's run had used that cannot
    be taken back; the feed has that already (bot_routine_runner.recover)."""
    again = ((task.get("routine") or {}).get("status") or {}).get("retry") or {}
    after = (f"It runs again at {_when(task.get('next_run_at'))}" if task.get("enabled") and task.get("next_run_at")
             else "It won't run again by itself")
    if used:
        after = f"It may already have acted outside Kairos, so it was not started again. It had already used: {', '.join(used[:5])}. Check what it did first"
    text = f"{task['name']} was cut off when Kairos closed. " + (
        "It runs again by itself in a moment." if again.get("cause") == "restart" else f"{after}; use Run now on the Automations tab to redo it.")
    logger.warning("task '%s' (%s): %s", task["name"], task["id"], text)
    if not used:
        events.emit("task.lost", text, level="warning", task_id=task["id"])
    channel = task.get("deliver_to_channel")
    if channel:
        last = task_service.list_runs(task["id"])[0]
        outbox.enqueue(f"lost:{task['id']}:{last.get('started_at')}:{channel}", channel, f"**{task['name']}**\n{text}",
                       label=task["name"])


async def _bots_loop() -> None:
    """The Bots lane: routines are decided every 10 seconds and started as
    background workers, so no routine ever holds up another."""
    from core import bot_routine_runner
    while True:
        for account_id in accounts.all_accounts():  # each account's routines and bots (Multi-Account group 5)
            try:
                with accounts.as_account(account_id):
                    from core import safety_controls
                    if not safety_controls.halted():   # the kill switch holds routines too
                        await bot_model_holds.tick()   # jobs that wait for one of their bot's models
                        await bot_routine_runner.tick()
            except Exception:
                logger.exception("routine lane iteration failed")
        await asyncio.sleep(bot_routine_runner.TICK_SECONDS)


_watch_task = None


async def _watch_loop() -> None:
    """The non-AI watchdog (services/watchdog.py): its own loop, so a stalled poll loop is itself noticed."""
    from services import watchdog
    while True:
        await asyncio.sleep(watchdog.SWEEP_SECONDS)
        try:
            await watchdog.sweep_all()
        except Exception:
            logger.exception("watchdog sweep failed")


def start() -> None:
    global _loop_task, _bots_task, _watch_task, _closing
    _closing = False
    if _loop_task is None:
        from core import bot_routine_runner
        bot_routine_runner.start_up_state()
        for account_id in accounts.all_accounts():  # each account's queue, helpers and cut-off runs
            with accounts.as_account(account_id):
                outbox.recover()
                helpers.recover()
                _cut_off_runs()
                _allowed_steps()
        _loop_task = asyncio.create_task(_poll_loop())
        _bots_task = asyncio.create_task(_bots_loop())
        _watch_task = asyncio.create_task(_watch_loop())   # the code-only watchdog, on its own loop
        logger.info("task_scheduler started (poll every %ss, routines every %ss)", POLL_INTERVAL_SECONDS,
                    bot_routine_runner.TICK_SECONDS)


def _allowed_steps() -> None:
    try:
        from services import parked_steps
        parked_steps.recover()
    except Exception:
        logger.exception("the steps allowed before Kairos closed could not be looked at")


def stop() -> None:
    global _loop_task, _bots_task, _watch_task
    if _watch_task is not None:
        _watch_task.cancel()
        _watch_task = None
    if _bots_task is not None:
        _bots_task.cancel()
        _bots_task = None
    if _loop_task is not None:
        _loop_task.cancel()
        _loop_task = None
        try:
            asyncio.get_running_loop().create_task(stop_memory())
        except RuntimeError:
            pass  # no loop: the process is ending and the jobs go with it


def is_running() -> bool:
    """Live scheduler health for /api/system/status — done (crashed/cancelled)
    counts as not running, not just never-started."""
    return _loop_task is not None and not _loop_task.done()
