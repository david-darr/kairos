"""Who started the job a run belongs to: its person, by hand, or Kairos by itself.

Asked where that decides what a run may use: a connected account from before sign-in was turned on is there for work the
person started, and for work that runs by itself only after they signed in to it again (core/accounts.py own_accounts).

The rule. What counts is who started the job, not who wrote the message of this one turn:
- By hand: what the person types, says in a call, sends again or starts with a button, in the app or on their paired phone;
  a goal they set, for all its steps; what a colleague or a nested chat does for that job, and the way back to the bot or the
  chat that asked for it; a card they started. It stays so until that job ends, also when a turn of it waited for a place, a
  model or a restart.
- A step they approved (STEP) in work that ran by itself: that step and the turn that finishes it are by hand, and no more. What
  that turn starts or hands to a colleague is by itself again: the yes was to the step. A step of a job they started leaves the
  job as it was.
- By itself: scheduled tasks and routines (also with Run now: the next run is the same work with nobody there), triggers,
  incidents and their retries, Kip's watch, timers, messages that come in through a channel, and guests. Also what a bot asks
  for on a call it started while the person has not said a word, and a card whose text such work has rewritten.
- Not known: by itself.

It is decided once, where the turn or the task begins (`job`), and kept on the run (core/runs.py RunContext.by_hand). A
command line answers through a web request of its own, so its token carries it (core/tool_access.py). A card and an
assignment carry it in their requester, a nested chat's report and a waiting message in what is kept of them.
A tool call never takes it from the context it happens to run in: a Claude connection keeps the one it was opened in.
"""
from __future__ import annotations

import contextvars
from contextlib import contextmanager
from typing import Iterator, Optional

from core import accounts

STEP = "step"       # by hand for this turn only; every other value is True or False
_by_hand: contextvars.ContextVar = contextvars.ContextVar("job_started_by_hand", default=None)


def _known(value):
    return value if value is True or value == STEP else False


def now():
    """What the job going on here is, to be kept on its run or token: True, STEP or False."""
    return _known(_by_hand.get())


def by_hand() -> bool:
    """Whether the work going on here is the person's."""
    return bool(now())


def hands_on() -> bool:
    """Whether what it starts in turn is the person's too: a colleague's card, a nested chat, a message to a bot."""
    return now() is True


def allowed(row: dict):
    """What the turn on a step is that the person said yes to. The row knows whose job it stopped (`kept_from`)."""
    return True if row.get("persons_job") is True else STEP


def kept_from(session_id: Optional[str] = None) -> dict:
    """For a step that is put away until the person answers: a mark when it stops a job of theirs."""
    from core import runs
    run = runs.of_session(session_id)
    return {"persons_job": True} if (run.by_hand if run is not None else now()) is True else {}


def least(values):
    """Several messages answered in one turn: it is no more the person's than the least of them."""
    values = [_known(value) for value in values]
    return bool(values) and (STEP if all(values) and STEP in values else all(values))


def pressed(card: dict, source: Optional[str]) -> bool:
    """Whether this start of a card is the person's own: Run now, or asked for in a call once they have spoken in it."""
    return source == "manual" or source == "voice_call" and (card.get("requester") or {}).get("by_hand") is not False


@contextmanager
def job(started_by_hand) -> Iterator[list]:
    """All that is done inside belongs to a job started so, whatever this was called from. Yields what is said meanwhile about
    accounts it leaves alone (core/older_accounts.py)."""
    token = _by_hand.set(_known(started_by_hand))
    try:
        with accounts.afresh(not started_by_hand) as notes:
            yield notes
    finally:
        _by_hand.reset(token)


def person_asks() -> None:
    """The person's own request, for a route that answers with a stream: it holds for the rest of the request."""
    _by_hand.set(True)


def of_task(task) -> bool:
    """A card of a job the person started: they started it, or a turn of theirs asked for it. No other task."""
    from services import agent_handoff
    from services.task_service import task_service
    if not isinstance(task, dict):
        task = task_service.get_task(task) or {}
    return task.get("schedule_kind") == "card" and (
        "by_hand_on" in task or (agent_handoff.requester(task) or {}).get("by_hand") is True)


def of_run(task: dict):
    """A task's run: the one that goes on after a yes to a step an earlier run stopped at (services/task_park.py), else its task."""
    if task.get("resume_of"):
        from services import task_park
        return allowed(task_park.get(task["resume_of"]) or {})
    return of_task(task)


def of_call(ctx):
    """For a tool call (core/tool_registry.py call): the token's word, else that of its chat's run, else its task's. The run
    before the task: a turn may be started where a scheduled run ends, and then still carries that task."""
    from core import runs
    if ctx.by_hand is not None:
        return ctx.by_hand
    run = runs.of_session(ctx.session_id)
    if run is not None:
        return run.by_hand
    if not ctx.task_id:
        return False
    # A task's model is opened for that one run, so its context is the run's: a run that goes on after a yes knows it there.
    return STEP if _by_hand.get() == STEP else of_task(ctx.task_id)
