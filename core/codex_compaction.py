"""Codex app-server's native idle compaction of an existing thread."""
import asyncio
import json
import os

from core import cli_env
from core.codex_app_turn import app_server_args
from core.provider_usage import codex_occupancy, codex_requests, codex_total, codex_wire, rollout_events


async def compact(brain):
    from core.codex_brain import CODEX_JSON_LINE_LIMIT_BYTES, _kill_process_tree
    from core.compaction_limits import codex_args

    from pathlib import Path

    initial = brain._rollout_progress()
    path = Path(brain._rollout_file) if initial else None
    thread_id = brain.thread_id
    args = app_server_args(brain._codex_path(), codex_args() + brain._developer_args())
    proc = await asyncio.create_subprocess_exec(
        *args, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL, env=cli_env.env_for(brain.cli_account),
        limit=CODEX_JSON_LINE_LIMIT_BYTES, start_new_session=os.name != "nt",  # its own group (_kill_process_tree)
    )
    try:
        after, turn_id = await asyncio.wait_for(
            compact_thread(proc, thread_id, brain.cwd, brain.context_model or brain.model), timeout=240)
    finally:
        await _kill_process_tree(proc)
    if path:
        events = rollout_events(path, initial[0])
        recorded = [row for row in codex_requests(events, thread_id) if row.get('turn_id') == turn_id]
        return after, codex_total(recorded)
    return after, None


async def compact_thread(proc, thread_id, cwd, model=None):
    async def send(method, params=None, request_id=None):
        frame = {"method": method}
        if params is not None:
            frame["params"] = params
        if request_id is not None:
            frame["id"] = request_id
        proc.stdin.write((json.dumps(frame) + "\n").encode())
        await proc.stdin.drain()

    await send("initialize", {"clientInfo": {"name": "kairos", "version": "2.3.0"}}, 1)
    turn_id = None
    applied = False
    after = None
    while line := await proc.stdout.readline():
        try:
            frame = json.loads(line)
        except ValueError:
            continue
        if not isinstance(frame, dict):
            continue
        method, request_id = frame.get("method"), frame.get("id")
        params = frame.get("params") or {}
        if method and request_id is not None:
            raise RuntimeError("Unexpected tool or approval request during Codex compaction")
        if frame.get("error") or (method == "error" and not params.get("willRetry")):
            raise RuntimeError("Codex could not compact the existing thread")
        if request_id == 1:
            await send("initialized")
            await send("thread/resume", {"threadId": thread_id, "cwd": cwd, "excludeTurns": True,
                                         "approvalPolicy": "never", "sandbox": "read-only",
                                         **({"model": model} if model else {})}, 2)
        elif request_id == 2:
            thread = frame["result"]["thread"]
            if thread.get("id") != thread_id or (thread.get("status") or {}).get("type") == "active":
                raise RuntimeError("Codex did not resume the expected idle thread")
            await send("thread/compact/start", {"threadId": thread_id}, 3)
        elif params.get("threadId") == thread_id:
            if method == "turn/started":
                turn_id = params["turn"]["id"]
            elif turn_id and params.get("turnId") == turn_id:
                if method == "item/completed" and params.get("item", {}).get("type") == "contextCompaction":
                    applied = True
                elif method == "thread/tokenUsage/updated":
                    last = params.get("tokenUsage", {}).get("last") or {}
                    after = codex_occupancy(codex_wire(last)) or after
            elif method == "turn/completed" and params.get("turn", {}).get("id") == turn_id:
                if params["turn"].get("status") == "completed" and applied:
                    return after, turn_id
                raise RuntimeError("Codex compaction did not complete")
    raise RuntimeError("Codex disconnected before confirming compaction")
