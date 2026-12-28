"""What Kairos ran in this chat (2.4.0 Workspace card, Terminal section, host feature workspace_kairos_terminal).

The Terminal section's read-only "Kairos" tab: every shell command a reply of this chat ran, newest request first, each
with the request that started it, the command and its result line. Read from what Kairos already keeps: a reply's
`run_id` and that run's kept timeline (core/runs.py, at most TIMELINE_CLIP characters of each input and output), never
a new record. Nothing here runs a command or changes anything.
"""
from __future__ import annotations

from typing import Optional

from core import quiet_steps, runs, session_manager_store as store
from core.work_steps import kind_of

MAX_REQUESTS = 50
MAX_COMMANDS = 40
REQUEST_CHARS = 200
RESULT_CHARS = 200


def _command(detail: str) -> str:
    from services.chat_service import _forge_tool_summary
    return str(_forge_tool_summary(detail or "") or "").strip()


def _result_line(output: str) -> str:
    """The line a person reads first: the last non-empty line of what came back (where an error or a summary sits)."""
    lines = [line.strip() for line in str(output or "").splitlines() if line.strip()]
    return lines[-1][:RESULT_CHARS] if lines else ""


def _commands(run_id: str) -> tuple[list[dict], bool]:
    events = quiet_steps.visible(store.run_events(run_id))
    found, more = [], False
    for index, event in enumerate(events):
        if event.get("kind") != "tool_started" or kind_of(event.get("name")) != "terminal":
            continue
        done = next((e for e in events[index + 1:] if e.get("kind") == "tool_finished" and e.get("name") == event.get("name")), None)
        if len(found) >= MAX_COMMANDS:
            more = True
            break
        found.append({"at": event.get("at"), "command": _command(event.get("detail")) or "Command not shown",
                      "ok": done.get("ok") if done else None, "result": _result_line(done.get("detail")) if done else "",
                      "seconds": done.get("seconds") if done else None})
    return found, more


def _request(message: Optional[dict]) -> str:
    text = " ".join(str((message or {}).get("content") or "").split())
    return text[:REQUEST_CHARS]


def ran(session: dict, limit: int = MAX_REQUESTS) -> dict:
    """{requests: [{run_id, at, request, commands: [{at, command, ok, result, seconds}], more}], more}: newest first.
    A request whose reply ran no shell command is left out."""
    messages = session.get("messages") or []
    requests, older = [], False
    asked = None
    pairs = []
    for message in messages:
        role = message.get("role")
        if role == "user":
            asked = message
        elif role == "assistant" and message.get("run_id"):
            pairs.append((asked, message["run_id"]))
    for asked, run_id in reversed(pairs):
        run = store.get_run(str(run_id))
        if run is None or run.get("session_id") != session.get("id"):
            continue  # a run of another chat, or one no longer kept, is never shown here
        commands, more = _commands(run["id"])
        if not commands:
            continue
        if len(requests) >= limit:
            older = True
            break
        requests.append({"run_id": run["id"], "at": run.get("started_at"), "request": _request(asked),
                         "commands": commands, "more": more})
    return {"requests": requests, "more": older, "clip": runs.TIMELINE_CLIP}
