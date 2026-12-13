"""Minute lifecycle tick for Kip's routine, daily note and legacy recap."""
import asyncio
import logging

logger = logging.getLogger(__name__)
_task = None


async def tick():
    """Every account's Kip (Multi-Account group 4): each pass runs as that account."""
    from core import accounts
    for account_id in accounts.all_accounts():
        with accounts.as_account(account_id):
            await _tick_one()


async def _tick_one():
    from services import front_desk_watch as watch, front_desk_brief as brief, front_desk_proactive as proactive
    # Independent jobs: a connector/install failure must not suppress recap.
    for method in (watch.ensure_watch, proactive.tick, brief.morning_due, brief.recap_due):
        try:
            if asyncio.iscoroutinefunction(method):
                await method()
            else:
                await asyncio.to_thread(method)
        except Exception:
            logger.exception("Front-desk tick job failed: %s", getattr(method, "__name__", repr(method)))


async def _loop():
    while True:
        await tick()
        await asyncio.sleep(60)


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
