"""Minute lifecycle tick for Kip's routine, daily note and legacy recap."""
import asyncio
import logging

logger = logging.getLogger(__name__)
_task = None


_rotation = 0
_running: dict = {}          # account -> its pass still running (2.4.0 kip_fair_tick)
MAX_PARALLEL = 4
PASS_BUDGET = 50.0          # seconds one minute's pass waits for the slowest account before moving on


async def tick():
    """Every account's Kip (Multi-Account group 4): each pass runs as that account.

    2.4.0 Kip §1 (host feature `kip_fair_tick`, off): fairness across accounts. Each account is its own queue of one:
    its pass runs as its own task, at most one at a time per account (a pass still running is skipped, not doubled),
    at most MAX_PARALLEL accounts at once, starting from a different account each minute, and the minute's pass waits
    at most PASS_BUDGET for the slowest one, so one account's slow model call no longer holds every other Kip back."""
    from core import accounts, host_features
    if not host_features.enabled("kip_fair_tick"):
        for account_id in accounts.all_accounts():
            with accounts.as_account(account_id):
                await _tick_one()
        return
    await _fair_pass(list(accounts.all_accounts()))


async def _fair_pass(account_ids: list, budget: float = PASS_BUDGET) -> list:
    """One fair pass; the accounts started, in order."""
    global _rotation
    from core import accounts
    if not account_ids:
        return []
    start = _rotation % len(account_ids)
    _rotation += 1
    order = account_ids[start:] + account_ids[:start]
    gate = asyncio.Semaphore(MAX_PARALLEL)
    started, tasks = [], []

    async def one(account_id):
        async with gate:
            with accounts.as_account(account_id):
                await _tick_one()

    for account_id in order:
        if account_id in _running and not _running[account_id].done():
            continue        # its last pass is still going: one queue per account, never two passes
        task = asyncio.ensure_future(one(account_id))
        _running[account_id] = task
        task.add_done_callback(lambda done, a=account_id: _running.pop(a, None) if _running.get(a) is done else None)
        started.append(account_id)
        tasks.append(task)
    if tasks:
        await asyncio.wait(tasks, timeout=budget)
    return started


async def _tick_one():
    from services import front_desk_watch as watch, front_desk_brief as brief, front_desk_proactive as proactive
    from services import kip_flow, kip_full_access, kip_notices, kip_reminders
    # Independent jobs: a connector/install failure must not suppress recap. Reminders do nothing while their
    # host feature (kip_reminders) is off; put-off notices wake only with kip_notices on; a task blocked on the person
    # is told to them while Kip's full access is on (the default).
    for method in (watch.ensure_watch, proactive.tick, brief.morning_due, brief.recap_due, kip_reminders.due,
                   kip_notices.wake, kip_full_access.alert_blocked, kip_flow.run):
        try:
            if asyncio.iscoroutinefunction(method):
                await method()
            else:
                await asyncio.to_thread(method)
        except Exception:
            logger.exception("Front-desk tick job failed: %s", getattr(method, "__name__", repr(method)))


INTERVAL = 60.0
LATE_LOG = 5.0              # seconds late before a pass is logged as late
LATENESS_KEEP = 120
_lateness: list = []        # (due, started, late seconds, pass seconds), newest last (2.4.0 kip_tick_lateness)


def note_lateness(due: float, started: float, ended: float) -> dict:
    """Record how late one pass started against when it was due (the previous start plus a minute), and how long it took (2.4.0 Kip §1, host feature
    `kip_tick_lateness`, off). Measured before any concurrency is added: a sleeping desktop or a slow account shows here
    as lateness, never as a promise of delivery. Logged when a pass starts LATE_LOG seconds or more late."""
    row = {"due": due, "started": started, "late": max(0.0, started - due), "took": max(0.0, ended - started)}
    _lateness.append(row)
    del _lateness[:-LATENESS_KEEP]
    if row["late"] >= LATE_LOG:
        logger.warning("Kip's minute pass started %.1f s late (the last pass took %.1f s)", row["late"], row["took"])
    return row


def lateness() -> dict:
    """The recent passes' lateness, for Kip's status: the last, the worst and the median, in seconds."""
    if not _lateness:
        return {"passes": 0, "last": None, "worst": None, "median": None}
    late = sorted(row["late"] for row in _lateness)
    return {"passes": len(late), "last": round(_lateness[-1]["late"], 2), "worst": round(late[-1], 2),
            "median": round(late[len(late) // 2], 2), "last_took": round(_lateness[-1]["took"], 2)}


async def _loop(clock=None, sleep=None, passes=None):
    import time
    from core import host_features
    clock, sleep = clock or time.monotonic, sleep or asyncio.sleep
    due = clock()
    count = 0
    while passes is None or count < passes:
        started = clock()
        await tick()
        if host_features.enabled("kip_tick_lateness"):
            note_lateness(due, started, clock())
        due = started + INTERVAL
        count += 1
        await sleep(INTERVAL)   # unchanged cadence: lateness is measured, not corrected


def start():
    global _task
    from core import front_desk_watch_adapter
    front_desk_watch_adapter.register()
    front_desk_watch_adapter.bind_loop(asyncio.get_running_loop())
    if _task is None or _task.done():
        _task = asyncio.create_task(_loop(), name="front-desk-tick")
    return _task


async def stop():
    global _task
    task, _task = _task, None
    if task:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
