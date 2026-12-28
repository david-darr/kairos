"""A routine that works over several steps (Bots B3a, 2026-11-17).

A routine used to be one model call. With "work over several steps" on, it runs through the same loop
as a chat's "Work until done" (services/bot_goal_runs.py): the bot ends each reply with the private
control line, and the loop sends the next step until the bot says it is done, needs the person,
cannot go on, or a bound is hit. The bounds are the goal loop's own: the same step three times
stops it, one failed step that did nothing outside Kairos is tried once more, and the run has its own step cap (MAX_STEPS).

It is still ONE routine run. It holds one admission (one run against the bot's daily cap), one
trusted routine context (so approval levels, grants and read-and-draft access bind every step exactly
as they bind a single call), one timeout that counts active time across all steps, and one
result: the report is the run's final outcome, never a step.
"""
from __future__ import annotations

import asyncio
import logging

from services import bot_goal_runs as goals

logger = logging.getLogger(__name__)

DEFAULT_TIMEOUT_MINUTES = 20   # a stepped run with no limit of its own stops after this much active time
MAX_STEPS = 8          # a routine runs unattended, so it gets a tighter cap than a chat goal (13)
WORKED_CHARS = 3000    # what a run keeps of its own work, for a resume after the person answers

MULTI_STEP_RULES = (
    "[Work in steps until this is finished, then report. If nothing is new, make your reply exactly NOTHING NEW and "
    "set the status to completed. If you need the person to decide something, ask your question as the last line of "
    "your reply, starting with Needs input:, and set the status to needs-input.]")


class StepRunner:
    """Runs each goal step as one more call on the routine's own model connection."""
    no_envelope = "completed"   # a reply with no control line is the run's final reply, not a stopped goal

    def __init__(self, brain, task: dict, timeout_minutes, first_prompt: str, session_id: str | None = None,
                 taint=False):
        self.brain, self.task, self.timeout, self.first_prompt = brain, task, timeout_minutes, first_prompt
        self.session_id = session_id
        # Outside content the run has met: the mark every later step starts with. The run's own prompt can carry one too
        # (its resources: agent_service.BackgroundPrompt.taint), which joining strings for a step would otherwise drop.
        self.taint = taint or getattr(first_prompt, "taint", "") or False
        self.tool_calls = 0     # across every step, for the run's one closing bookkeeping
        self.run_id = None      # the last step's run id
        self.logged = 0         # how many finished steps the thread already shows
        self.replies: list[str] = []
        self.error: BaseException | None = None
        self.work: asyncio.Future | None = None

    def _prompt(self, run: dict) -> str:
        if not self.replies:   # the first step, or its retry
            return self.first_prompt + goals.NOTE
        return f'[Routine "{self.task["name"]}", step {run["turn"]}:] {run["instruction"]}{goals.NOTE}'

    def _thread(self, run: dict) -> None:
        """Keep the run's own conversation whole: the step before this one, then this step's instruction. The last
        step's reply is written by the routine's result (core/bot_routine_runner.py), never twice."""
        if not self.session_id or not self.replies or self.logged >= len(self.replies):
            return   # nothing finished since the last write (the first step, or a failed step tried again)
        from core.session_manager import session_manager
        try:
            if self.replies[-1]:
                session_manager.append_message(self.session_id, "assistant", self.replies[-1])
            session_manager.append_message(self.session_id, "user", f'Step {run["turn"]}: {run["instruction"]}')
        except KeyError:
            self.session_id = None   # the conversation was deleted while the run worked
        self.logged = len(self.replies)

    async def settle(self, run: dict) -> tuple[str, str | None]:
        from core import bot_routine_runner as runner, task_scheduler
        if run["cancelled"]:
            return "stopped", ""
        self._thread(run)
        if self.replies:   # the first step's spend cap was checked at admission; every later step checks again
            from services import bot_spend
            try:
                bot_spend.check(self.task["agent_id"])
            except bot_spend.SpendCap as cap:
                self.error, run["retried"] = cap, True
                return "failed", None
        runner.start_finished()
        # Each turn resets the brain's taint, so a run that has met outside content (its own prompt, or a tool read in
        # an earlier step) carries the mark into every step, as a chat goal does through its session.
        if self.taint and hasattr(self.brain, "pending_reference_taint"):
            self.brain.pending_reference_taint = self.taint
        used: dict = {}
        self.work = asyncio.ensure_future(task_scheduler.complete(self.brain, self._prompt(run), self.task, "goal",
                                                                  used=used))
        try:
            reply = await runner._guarded(self.work, self.task["id"], self.timeout)
        except asyncio.CancelledError:
            raise
        except Exception as error:
            if run["cancelled"]:
                return "stopped", ""
            self.error = error
            run["step_runs"] = [used["run_id"]] if used.get("run_id") else []
            klass, cause = runner.classify_failure(error)
            if not self.replies or not (klass == "retry" and cause == "transient"):
                # Only a transient fault part-way through is tried again in place. A first step that fails has done
                # nothing yet, so the routine's own delayed retry (core/bot_routine_runner.py) handles it; a timeout, a
                # rate limit or a sign-in problem is never tried again inside the run.
                run["retried"] = True
            return "failed", None
        self.tool_calls += int(used.get("tool_calls") or 0)
        self.run_id = used.get("run_id") or self.run_id
        self.taint = self._taint_after(used) or self.taint
        visible, envelope = goals.parse(reply or "")
        self.replies.append(visible or (envelope or {}).get("detail") or "")
        self.error = None
        return "done", reply or ""

    def _taint_after(self, used: dict):
        """What a finished step met from outside, from whatever the brain reports. Brain and ExternalBrain keep a
        turn_taint; Codex's broker reports the sources of the turn it just ran (None when it cannot say). A brain that
        reports neither is not trusted: once a step has used tools, the steps after it are treated as tainted."""
        met = getattr(self.brain, "turn_taint", None)
        if met is not None:
            return met.reason if getattr(met, "tainted", False) else False
        sources = getattr(self.brain, "last_turn_taint_sources", None)
        if sources is not None:
            return ", ".join(sources) or "outside content" if sources else False
        return "tool results (the model could not say what they were)" if used.get("tool_calls") else False

    async def next_step(self, run: dict, instruction: str):
        run["turn"] += 1
        run["instruction"] = instruction
        return True

    def cancel(self, run: dict) -> None:
        if self.work is not None and not self.work.done():
            self.work.cancel()

    def worked(self) -> str:
        text = "\n".join(f"Step {i}: {r}" for i, r in enumerate(self.replies, 1) if r)
        return text[-WORKED_CHARS:]


def _close_run(task: dict, first_prompt, stepper: "StepRunner", status: str, reply: str) -> None:
    """The notebook's part after the whole stepped run, once (services/bot_turn_context.py background_done). Each step
    goes through task_scheduler.complete with a plain prompt, so complete does not do this per step: the run is clean
    only if every step was, and capture and the skill counter see the run once, with every step's tool calls."""
    scope = getattr(first_prompt, "scope", None)
    if not scope:
        return
    try:
        from services import bot_turn_context
        bot_turn_context.background_done(scope, run_id=stepper.run_id, status=status, work=str(task.get("prompt") or ""),
                                         reply=reply, tool_calls=stepper.tool_calls,
                                         owner_authored=task.get("authored_by") == "person", tainted=bool(stepper.taint))
    except Exception:
        logger.exception("the notebook's bookkeeping after stepped routine %s failed", task.get("id"))


async def run_steps(task: dict, config: dict, brain, first_prompt: str, owner: str,
                    session_id: str | None = None, taint=False) -> dict:
    """Work the routine over several steps. Returns {reply, status, steps, worked}: `reply` is the run's final
    outcome as the routine reports it. A failed run raises the step's own error, so the routine's failure classes
    (retry, owner, final) apply exactly as they do to a single call."""
    from core import bot_routine_runner as runner
    key = f"routine:{task['id']}"
    stepper = StepRunner(brain, task, config["timeout_minutes"] or DEFAULT_TIMEOUT_MINUTES, first_prompt, session_id, taint)
    ended: dict = {}

    def on_finish(run, status, line, digest):
        ended.update(status=status, line=line, digest=digest)

    run = goals.begin_custom(owner, key, task["agent_id"], config["prompt"] or task["name"], stepper,
                             emit=lambda view: None, on_finish=on_finish, tail_fn=lambda: "",
                             instruction=config["prompt"], max_steps=MAX_STEPS, quiet=True)
    drive = run.get("task")
    if drive is None:
        raise RuntimeError("the routine could not start its steps")
    try:
        await asyncio.wait({drive})
    except asyncio.CancelledError:
        drive.cancel()
        await asyncio.gather(drive, return_exceptions=True)
        _close_run(task, first_prompt, stepper, "stopped", "")
        raise
    closing = run["status"]
    _close_run(task, first_prompt, stepper, "failed" if closing in ("failed", "working") else "stopped" if closing == "stopped" else "done",
               (stepper.replies[-1] if stepper.replies else "") or run.get("detail") or "")
    status, detail = run["status"], run["detail"]
    if status == "working":   # the loop ended without an outcome
        goals._finish(run, "failed", "The routine ended without an outcome.")
        status = "failed"
    if status == "failed":
        error = stepper.error or RuntimeError(detail or "The routine failed.")
        try:
            error.stopped_at_step = len(stepper.replies) + 1   # which step it broke on, for the incident's words
            error.worked = stepper.worked()                    # what the finished steps did, for the report
        except AttributeError:
            pass
        raise error
    if status == "stopped":
        raise RuntimeError("The routine was stopped.")
    reply = (stepper.replies[-1] if stepper.replies else "") or detail
    if status == "needs-input":
        if not runner._needs_input(reply):
            reply = f"{reply}\n\nNeeds input: {detail or 'Waiting for your answer.'}".strip()
    elif status in ("blocked", "limit-reached"):
        reply = f"{reply}\n\n{goals.FINAL_LABELS[status]}: {detail}".strip()
    return {"reply": reply, "status": status, "steps": run["turn"], "worked": stepper.worked()}
