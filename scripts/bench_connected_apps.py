"""What connected apps cost a chat, with their four host features off and on (specs/connector-results.md). Measures, never fails.

A made-up app with 284 tools on this computer, a stand-in for an API model that answers at once, made-up chats. The same build
and the same data, OFF and ON in turn:

    .venv\\Scripts\\python.exe -X utf8 scripts\\bench_connected_apps.py [--rounds 5] [--json raw.json]

- an ordinary message, in a chat without the app and in one that has it but does not use it: time until the model is asked, the size
  of the request, how often the app's tool list was read;
- the list as a Codex turn reads it, the first time and after, and the check before each message of a Claude chat;
- opening a chat of 20 results (three files each, six with a page): time, size, and the same chat without results;
- the server's memory after three times 30 openings, each with its six pages."""
import argparse
import asyncio
import contextlib
import gc
import io
import json
import os
import statistics
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "scripts")]
OURS = ("chat_app_results", "chat_app_pages", "connector_paid_calls", "higgsfield_connector")
TOOLS = [{"name": f"made_up_{verb}_{n}", "description": f"{verb.title()}s part {n} of a made-up project. " + "It takes the project, the size and the style. " * 6,
          "inputSchema": {"type": "object", "properties": {key: {"type": "string", "description": "One plain word about this value. " * 3}
                                                           for key in ("project", "size", "style", "prompt", "model")}},
          "annotations": {"readOnlyHint": verb == "list"}} for n in range(71) for verb in ("list", "make", "edit", "move")]
asked, lists, handshakes = [], [], []


class Local(BaseHTTPRequestHandler):
    """/v1: the model. /app: the connected app."""
    protocol_version = "HTTP/1.1"

    def log_message(self, *_):
        pass

    def _send(self, body, kind="application/json", status=200):
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self._send(b'{"object":"list","data":[{"id":"bench-1"}]}' if self.path.startswith("/v1") else b"", status=200 if self.path.startswith("/v1") else 405)

    def do_DELETE(self):
        self._send(b"")

    def do_POST(self):
        said = self.rfile.read(int(self.headers["Content-Length"]))
        body = json.loads(said)
        if self.path.startswith("/app"):
            if "id" not in body:
                return self._send(b"", status=202)
            if body["method"] == "initialize":
                handshakes.append(1)
                result = {"protocolVersion": body["params"]["protocolVersion"], "capabilities": {"tools": {}}, "serverInfo": {"name": "made-up", "version": "1"}}
            elif body["method"] == "tools/list":
                lists.append(1)
                result = {"tools": TOOLS}
            else:
                return self._send(json.dumps({"jsonrpc": "2.0", "id": body["id"], "error": {"code": -32601, "message": "no"}}).encode())
            return self._send(json.dumps({"jsonrpc": "2.0", "id": body["id"], "result": result}).encode())
        asked.append((time.perf_counter(), len(said), len(json.dumps(body.get("tools") or [])), said.count(b"made_up_")))
        base = {"id": "x", "model": "bench-1"}
        if not body.get("stream"):
            return self._send(json.dumps({**base, "object": "chat.completion", "choices": [{"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": "Hello"}}],
                                          "usage": {"prompt_tokens": 9, "completion_tokens": 2, "total_tokens": 11}}).encode())
        chunk = lambda delta, end=None: b"data: " + json.dumps({**base, "object": "chat.completion.chunk", "choices": [{"index": 0, "delta": delta, "finish_reason": end}]}).encode() + b"\n\n"  # noqa: E731
        return self._send(chunk({"role": "assistant", "content": "Hello"}) + chunk({}, "stop") + b"data: [DONE]\n\n", "text/event-stream")


def one_message(on: bool) -> dict:
    """In a process of its own: the messages, the list, the start."""
    data = Path(tempfile.mkdtemp(prefix="kairos-app-bench-"))
    (data / "vault").mkdir()
    os.environ.update(JARVIS_DATA_DIR=str(data), JARVIS_VAULT_DIR=str(data / "vault"), AUTH_ENABLED="false", FELT_ROOT=str(ROOT))
    server = ThreadingHTTPServer(("127.0.0.1", 0), Local)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    seed_file, said = ROOT / "scripts/fixtures/felt_speed_seed.py", io.StringIO()
    sys.argv = ["seed", str(server.server_port), "off"]
    with contextlib.redirect_stdout(said):
        exec(compile(seed_file.read_text(encoding="utf-8").replace("os._exit(0)", ""), str(seed_file), "exec"), {"__file__": str(seed_file), "__name__": "seed"})
    seed = json.loads(next(line for line in said.getvalue().splitlines() if line.startswith("SEED "))[5:])
    from core import creative_move, file_checkpoints, integrations, mcp_bridge, mcp_client, settings
    from core.brain import Brain
    from core.session_manager import session_manager
    from services import chat_service
    settings.update_settings(host_features={name: on for name in OURS})
    roots, source = file_checkpoints._roots, Path(file_checkpoints.BASE_DIR).resolve()
    file_checkpoints._roots = lambda workspace=None, bot=False: [r for r in roots(workspace, bot) if r != source]
    chat_service.LIVE_STEPS.set(True)
    out = {}

    async def run():
        item = integrations.create_mcp_server("Made up", "http", url=f"http://127.0.0.1:{server.server_port}/app")
        await mcp_client.check(item["id"])
        integrations.accept_tools(item["id"], [one["name"] for one in TOOLS])
        with_app, without = seed["chats"][0], seed["chats"][1]
        session_manager.set_integrations(with_app, [item["id"]])
        session_manager.set_integrations(without, [])
        for name, sid in (("without", without), ("with", with_app)):
            mcp_client._LISTS.clear()
            lists.clear()
            for n in range(13):
                asked.clear()
                begun = time.perf_counter()
                async for _ in chat_service.stream_message(sid, f"Hello {n}, how is the plan?", None, True):
                    pass
                if n == 0:
                    out[f"{name}_first_ms"] = (asked[0][0] - begun) * 1000
                else:
                    out.setdefault(f"{name}_ms", []).append((asked[0][0] - begun) * 1000)
            out.update({f"{name}_request_bytes": asked[0][1], f"{name}_tools_bytes": asked[0][2], f"{name}_names_of_the_app": asked[0][3], f"{name}_lists_in_13": len(lists)})
        # A Codex or terminal turn finds the app's tools when its model first searches for one.
        mcp_client._LISTS.clear()
        lists.clear()
        for n in range(9):
            begun = time.perf_counter()
            await mcp_bridge.discover([item["id"]])
            took = (time.perf_counter() - begun) * 1000
            out.update(search_first_ms=took) if n == 0 else out.setdefault("search_next_ms", []).append(took)
        out["search_lists_in_9_turns"] = len(lists)
        for name, chosen in (("without", []), ("with", [item["id"]])):
            brain = Brain(vault_dir=str(data / "vault"), integration_ids=chosen, session_id=without, is_admin=True)
            for _ in range(20):
                begun = time.perf_counter()
                held, usual, servers = brain._tool_config()
                brain._fingerprint(held, usual, servers)
                out.setdefault(f"claude_{name}_ms", []).append((time.perf_counter() - begun) * 1000)
            out[f"claude_{name}_config_bytes"] = len(json.dumps([held, usual, servers], default=str))
        begun = time.perf_counter()
        creative_move.carry_over(restored=False)
        out["start_ms"] = (time.perf_counter() - begun) * 1000
    asyncio.run(run())
    return out


def one_chat(rounds: int) -> dict:
    """Opening a chat of 20 results, OFF and ON in turn, and what is left in memory."""
    import psutil
    import test_app_results as kit
    out, process = {}, psutil.Process()
    case = kit.Pages("test_somebody_else_s_chat")

    def switch(on):
        kit.settings.update_settings(host_features={name: on for name in OURS})

    async def run():
        await kit.Base.asyncSetUp(case)
        for n in range(20):
            await case.turn(case.calling("make", {"kind": "all", "n": n}))
        chat = case.sid
        messages = kit.session_manager.get_session(chat)["messages"]
        plain = kit.session_manager.create_session()["id"]
        for message in messages:
            kit.session_manager.append_message(plain, message["role"], message["content"])
        records = [message["app_results"][0]["id"] for message in messages if message.get("app_results")]
        out["records"] = len(records)
        for record in records[-6:]:      # a page as an app ships it: about a megabyte
            kept = kit.app_results.bundle(chat, record)
            kept["view"]["html"] += "<!-- " + "made up " * 125_000 + "-->"
            assert kit.app_results.save_bundle(chat, kept)

        async def open_chat(sid):
            begun = time.perf_counter()
            answer = await case.http.get(f"/api/sessions/{sid}")
            return (time.perf_counter() - begun) * 1000, len(answer.content)
        for _ in range(5):
            await open_chat(chat), await open_chat(plain)
        for _ in range(rounds):
            for on in (False, True):
                switch(on)
                for _ in range(12):
                    for name, sid in (("results", chat), ("plain", plain)):
                        took, size = await open_chat(sid)
                        out.setdefault(f"open_{name}_{'on' if on else 'off'}_ms", []).append(took)
                        out[f"open_{name}_{'on' if on else 'off'}_bytes"] = size

        async def thirty(pages):
            for _ in range(30):
                await open_chat(chat)
                for record in records[-6:] if pages else ():
                    for part in ("view", "frame"):
                        assert (await case.http.get(f"/api/app-results/{chat}/{record}/{part}")).status_code == 200
            gc.collect()
            return process.memory_info().rss / 1048576
        for on in (False, True):
            switch(on)
            await thirty(on)      # the first ones fill what is kept on purpose
            begun = process.memory_info().rss / 1048576
            out[f"memory_{'on' if on else 'off'}_mb"] = [round(begun, 1)] + [round(await thirty(on), 1) for _ in range(3)]
        await kit.Base.asyncTearDown(case)
    asyncio.run(run())
    return out


def child(*what) -> dict:
    done = subprocess.run([sys.executable, "-B", "-X", "utf8", __file__, "--one", *map(str, what)], capture_output=True, text=True, encoding="utf-8", cwd=ROOT)
    line = next((line for line in reversed(done.stdout.splitlines()) if line.startswith("BENCH ")), None)
    if line is None:
        raise SystemExit(done.stdout[-2000:] + done.stderr[-4000:])
    return json.loads(line[6:])


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--rounds", type=int, default=5)
    parser.add_argument("--json")
    parser.add_argument("--one", nargs="+")
    args = parser.parse_args()
    if args.one:
        out = one_chat(int(args.one[1])) if args.one[0] == "chat" else one_message(args.one[1] == "on")
        print("BENCH " + json.dumps(out), flush=True)
        os._exit(0)
    raw = {"off": [], "on": []}
    for _ in range(args.rounds):
        for state in ("off", "on"):
            raw[state].append(child("message", state))
    raw["chat"] = child("chat", args.rounds)
    if args.json:
        Path(args.json).write_text(json.dumps(raw, indent=1), encoding="utf-8", newline="\n")

    def all_of(state, key):
        return [value for one in raw[state] for value in (one[key] if isinstance(one[key], list) else [one[key]])]

    def row(name, off, on, unit="ms"):
        words = [f"{statistics.median(side):8.1f} {max(side):8.1f}" for side in (off, on)]
        print(f"{name:58s} {words[0]}  | {words[1]}  {unit} (n={len(off)})")
    print(f"{'':58s} {'OFF mid':>8s} {'slowest':>8s}  | {'ON mid':>8s} {'slowest':>8s}   {args.rounds} rounds")
    for key, name in (("without_ms", "Message, chat without the app: model asked after"), ("with_ms", "Message, chat with the app, not used: model asked after"),
                      ("without_first_ms", "  its first message, without"), ("with_first_ms", "  its first message, with (the list is read)"),
                      ("search_first_ms", "Codex turn, first search of the app's tools"), ("search_next_ms", "Codex turn, the next turns"),
                      ("claude_without_ms", "Claude chat without it: check before a message"), ("claude_with_ms", "Claude chat with it: check before a message"),
                      ("start_ms", "What the start of Kairos does for it")):
        row(name, all_of("off", key), all_of("on", key))
    for key, name in (("without_request_bytes", "Request without the app"), ("with_request_bytes", "Request with the app"), ("with_tools_bytes", "  its tools part"),
                      ("with_names_of_the_app", "  tools of the app named in it"), ("without_lists_in_13", "List read in 13 messages, without"),
                      ("with_lists_in_13", "List read in 13 messages, with"), ("search_lists_in_9_turns", "List read in 9 Codex turns"),
                      ("claude_without_config_bytes", "Claude's settings, without"), ("claude_with_config_bytes", "Claude's settings, with")):
        row(name, all_of("off", key), all_of("on", key), "bytes" if "bytes" in key else "times")
    chat = raw["chat"]
    for name in ("results", "plain"):
        row(f"Opening a chat, {'20 results' if name == 'results' else 'the same without results'}", chat[f"open_{name}_off_ms"], chat[f"open_{name}_on_ms"])
        row("  its size", [chat[f"open_{name}_off_bytes"]], [chat[f"open_{name}_on_bytes"]], "bytes")
    print(f"Server memory before and after 30, 60, 90 openings, MB: OFF {chat['memory_off_mb']}, ON with six pages each {chat['memory_on_mb']}")


if __name__ == "__main__":
    main()
