"""A real Kairos backend with made-up bots, a made-up model and made-up tools, for scripts/test_kill_in_a_step.py, which ends it
by force in the middle of a step and starts it again on the same throwaway data folder. Never started by hand on a real one.

The model takes one step in the turn its bot is named for ("batch posts boss": in the turn with its teammates' results it uses a
tool that posts), writes a line to acts.txt once the step has "left", and, with KILL_HOLD=1, never comes back from it.
"""
import asyncio
import json
import os
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parent), str(HERE)]
DATA = Path(os.environ["JARVIS_DATA_DIR"])
HOLD, KINDS = os.environ.get("KILL_HOLD") == "1", os.environ["KILL_KINDS"].split(",")

import uvicorn  # noqa: E402

from core import events  # noqa: E402

said: list = []
events.subscribe(lambda e: said.append([e["type"], e["message"]]))

from app import app  # noqa: E402  (the real application)
from core import bot_routine_runner, file_checkpoints, host_features, runs, task_scheduler, tool_registry  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from services import agent_handoff, bot_incidents, bot_routines, bot_threads  # noqa: E402
from services.agent_service import agent_service  # noqa: E402
from services.task_service import task_service  # noqa: E402

STEPS = {"posts": ("mcp__example__create_post", {"text": "Lantern is out."}), "reads": ("Read", {"file_path": "a.md"})}
TURNS = {"resumed": "[The person's answer:]", "question": "asks for a decision", "review": "Review the work you delegated",
         "batch": "Your delegated assignments"}


class MadeUp:
    model, last_usage, pending_reference_taint = "made-up", None, False

    def __init__(self, task, session_id=None):
        self.name, self.session_id = agent_service.get(task["agent_id"])["name"], session_id

    async def connect(self): pass
    async def disconnect(self): pass

    async def events(self, prompt, stream=True):
        text = str(prompt)
        kind, act, role = self.name.split(" ")
        turn = max(TURNS, key=lambda name: text.rfind(TURNS[name]))     # earlier turns of the conversation stand above this one
        turn = turn if TURNS[turn] in text else kind if kind in ("routine", "card") and role == "boss" else "work"
        if turn == kind:
            yield runs.tool_started("1", *STEPS[act])
            with open(DATA / "acts.txt", "a", encoding="utf-8") as acts:
                acts.write(f"{kind} {act}\n")
            if HOLD:
                await asyncio.Event().wait()
            yield runs.tool_finished("1", True, "ok")
        yield runs.text("REVIEW: ACCEPT" if turn == "review" else "Looked.\nNeeds input: which list should I use?"
                        if turn == "work" and kind == "resumed" else "Done.")
        yield runs.result(True)


task_scheduler._task_brain = lambda task, *, session_id=None: MadeUp(task, session_id)
task_scheduler.task_endpoint_id = lambda task: "ep-test"
bot_threads.fill_model = lambda session: None
host_features.FEATURES["review_verdict_checks"] = False     # the made-up model answers with the decision alone
bot_routine_runner.TICK_SECONDS = 0.5
task_scheduler.POLL_INTERVAL_SECONDS = 1
_roots = file_checkpoints._roots    # the checkout itself is not what these turns could change (scripts/cli_backend_fixture.py)
file_checkpoints._roots = lambda workspace=None, bot=False: [r for r in _roots(workspace, bot) if r != Path(file_checkpoints.BASE_DIR).resolve()]


async def world() -> None:
    for kind in KINDS:
        for act in STEPS:
            boss = agent_service.create(f"{kind} {act} boss")
            if kind == "card":
                task_service.create_task(f"{kind} {act}", "Post it.", "card", status="ready", agent_id=boss["id"])
            elif kind in ("routine", "resumed"):
                made = bot_routines.create_for_owner("local", boss["id"], {
                    "name": f"{kind} {act}", "instructions": "Post it.", "schedule": {"kind": "interval", "every_minutes": 60}})
                task = task_service.get_task(made["id"])
                task["next_run_at"] = task["routine"]["schedule"]["anchor_at"] = (datetime.now(timezone.utc) - timedelta(seconds=1)).isoformat()
            else:
                peer = agent_service.create(f"{kind} {act} peer")
                agent_service.update(boss["id"], peers=[peer["id"]])
                agent_service.update(peer["id"], peers=[boss["id"]])
                thread = session_manager.create_session()["id"]
                agent_service.make_agent_chat(thread, boss)
                context = tool_registry.ToolContext(session_id=thread, agent_id=boss["id"], assignment_run_id=f"turn {kind} {act}")
                print(await tool_registry.call("coordinate_bots", {"bot_ids": [peer["id"]], "message": "Find a topic", "done_when": "One topic",
                                                                   "reason": "The post needs it"}, context, tool_registry.CLAUDE))
                agent_handoff.close_batch(boss["id"], session_id=thread)
                if kind == "question":
                    agent_service.update(peer["id"], enabled=False)     # it does not work on while its question is open
                    item = agent_service.add_item(peer["id"], "question", "Which town?")
                    item["card_id"] = next(c["id"] for c in task_service.list_tasks() if c.get("agent_id") == peer["id"])
                    agent_service._save_inbox()
    task_service._save_tasks()


def answer() -> None:
    for item in agent_service.inbox():
        if (item.get("resume") or {}).get("task_id") and agent_service.get(item["agent_id"])["name"].startswith("resumed"):
            agent_service.answer_item(item["id"], "reply", "The blue list.")


def state() -> dict:
    name = lambda bot: (agent_service.get(bot) or {}).get("name", "")
    return {"pid": os.getpid(), "at": time.time(), "events": said,
            "incidents": [{"bot": name(i["bot_id"]), "detail": i["detail"]} for i in bot_incidents._read()["incidents"]],
            "inbox": [{"bot": name(i["agent_id"]), "title": i["title"], "body": i.get("body") or ""} for i in agent_service.inbox(status=None)],
            "cards": [{"bot": name(t.get("agent_id")), "status": t["status"], "blocker": (t.get("blocker") or {}).get("reason", ""),
                       "comments": [c["text"] for c in t.get("comments") or []]} for t in task_service.list_tasks() if t["schedule_kind"] == "card"]}


async def main() -> None:
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=int(os.environ["APP_PORT"]), log_level="warning"))
    serving = asyncio.create_task(server.serve())
    while not server.started:
        if serving.done():
            return serving.result()
        await asyncio.sleep(0.1)
    if not (DATA / "acts.txt").exists():
        (DATA / "acts.txt").write_text("", encoding="utf-8")
        await world()
    while not serving.done():
        answer()
        part = DATA / "state.part"
        part.write_text(json.dumps(state()), encoding="utf-8")
        try:
            os.replace(part, DATA / "state.json")
        except PermissionError:     # the test is reading it
            pass
        await asyncio.sleep(0.2)


asyncio.run(main())
