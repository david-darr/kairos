"""What it costs to keep each step of a run as it begins (host feature rerun_guard): the same turn with many tool steps, OFF and ON
in mixed order, on a throwaway data folder, while a second bot works beside it.

Per step: the time core/runs.py Tally.add takes, which is all the feature adds to a turn and which the event loop waits for. The
first step of a chat is measured by itself, in many chats, and once the very first one after the start. The
second bot saves its chat and its own steps as a real one does. No model, no network.
Run alone on a quiet computer: .venv\\Scripts\\python.exe -B -X utf8 scripts\\bench_step_kept.py [rounds] [steps]
"""
import asyncio
import json
import os
import random
import statistics
import sys
import tempfile
import time
from pathlib import Path

DATA = tempfile.TemporaryDirectory(prefix="kairos-step-bench-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import host_features, runs, session_manager_store as store  # noqa: E402
from core.session_manager import session_manager  # noqa: E402

LIMIT_MS = 5.0
KEPT = runs.TIMELINE_LIMIT // 2     # a run's timeline holds this many steps, each with its end; from there on nothing is written
CHATS = 40      # each way, for a chat's first step
OTHER_BOT_SECONDS = 0.02    # it takes a step, or saves a message, this often


def steps(tally, n):
    call = {"command": f"rg -n lantern folder_{n} | head -20", "description": "x" * 200}
    return (runs.tool_started(str(n), "Bash", call), runs.tool_finished(str(n), True, "a line of output\n" * 40))


async def other_bot(stop):
    chat = session_manager.create_session()["id"]
    tally, n = runs.Tally(), 0
    tally.live = runs.RunContext(surface="agent", session_id=chat)
    while not stop.is_set():
        n += 1
        for item in steps(tally, n):
            tally.add(item)
        session_manager.append_message(chat, "assistant", "It goes on. " * 40)
        await asyncio.sleep(OTHER_BOT_SECONDS)


async def turn(on, count):
    """The milliseconds the start of each step that is kept took, and the longest the loop was held up in between."""
    host_features.FEATURES["rerun_guard"] = on
    context = runs.RunContext(surface="chat", session_id=session_manager.create_session()["id"])
    tally, took, held, seen = runs.Tally(), [], 0.0, time.perf_counter()
    tally.live = context
    for n in range(count):
        started, finished = steps(tally, n)
        began = time.perf_counter()
        tally.add(started)
        took.append((time.perf_counter() - began) * 1000)
        tally.add(finished)
        await asyncio.sleep(0.005)
        held, seen = max(held, (time.perf_counter() - seen) * 1000), time.perf_counter()
    kept = len(store.live_steps(context.run_id))
    runs.record(context, tally, "done")
    assert kept == (min(count, KEPT) + (count > KEPT) if on else 0) and not store.live_steps(context.run_id), kept
    return took[:KEPT], held


async def main(rounds, count):
    order = [on for _ in range(rounds) for on in random.sample((False, True), 2)]
    stop = asyncio.Event()
    beside = asyncio.create_task(other_bot(stop))
    await asyncio.sleep(0.5)
    very_first = (await turn(True, 5))[0][0]
    await turn(False, 5)
    chats = {False: [], True: []}
    for on in [on for _ in range(CHATS) for on in random.sample((False, True), 2)]:
        chats[on] += (await turn(on, 1))[0]
    seen = {False: [], True: []}
    longest = {False: [], True: []}
    for on in order:
        took, held = await turn(on, count)
        seen[on] += took
        longest[on].append(held)
        print(f"{'ON ' if on else 'OFF'} middle {statistics.median(took):6.2f} ms   95% {sorted(took)[int(len(took) * .95)]:6.2f}   slowest {max(took):6.2f}   loop held {held:6.1f}")
    stop.set()
    await beside
    middle = {on: statistics.median(seen[on]) for on in seen}
    added = middle[True] - middle[False]
    print(json.dumps({"steps each": len(seen[True]), "middle OFF ms": round(middle[False], 3), "middle ON ms": round(middle[True], 3), "added ms": round(added, 3),
                      "95% OFF": round(sorted(seen[False])[int(len(seen[False]) * .95)], 2), "95% ON": round(sorted(seen[True])[int(len(seen[True]) * .95)], 2),
                      "slowest OFF": round(max(seen[False]), 1), "slowest ON": round(max(seen[True]), 1),
                      "a chat's first step, middle OFF": round(statistics.median(chats[False]), 3), "ON": round(statistics.median(chats[True]), 3),
                      "slowest first OFF": round(max(chats[False]), 1), "slowest first ON": round(max(chats[True]), 1),
                      "very first after the start, ON": round(very_first, 1),
                      "loop held OFF": round(max(longest[False]), 1), "loop held ON": round(max(longest[True]), 1), "order": "".join("+" if on else "-" for on in order)}))
    print("within the limit" if added <= LIMIT_MS else f"OVER the limit of {LIMIT_MS} ms a step")
    return 0 if added <= LIMIT_MS else 1


if __name__ == "__main__":
    sys.exit(asyncio.run(main(int(sys.argv[1]) if len(sys.argv) > 1 else 5, int(sys.argv[2]) if len(sys.argv) > 2 else 240)))
