"""What Kairos itself does between Send and the model being asked (2.4.0 performance, 2026-12-22). Measures, never fails.

The real turn code over made-up data (fixtures/felt_speed_seed.py) and a local stand-in for an API model that answers
at once: for a chat, a bot and Kip, the time to the model being asked, to the first text, and to the turn being saved.

    .venv\\Scripts\\python.exe -X utf8 scripts\\bench_turn_start.py [--turns 8] [--notes 1500] [--checkout] [--profile chat|bot|kip]

--notes: how many notes the vault holds (every turn checkpoints it). --checkout: also watch the app's own source, as a
development copy does (an installed Kairos has no .git, so it never does; the first turn then reads every file)."""
import argparse
import asyncio
import contextlib
import cProfile
import io
import json
import os
import pstats
import shutil
import statistics
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument("--turns", type=int, default=8)
parser.add_argument("--notes", type=int, default=1500)
parser.add_argument("--checkout", action="store_true")
parser.add_argument("--profile", choices=("chat", "bot", "kip"))
parser.add_argument("--features", default="on", choices=("on", "off"))
parser.add_argument("--root", default=str(HERE), help="measure another checkout with this same bench")
args = parser.parse_args()
ROOT = Path(args.root).resolve()
os.chdir(ROOT)
sys.path.insert(0, str(ROOT))
DATA = Path(tempfile.mkdtemp(prefix="kairos-turn-bench-"))
VAULT = DATA / "vault"
for n in range(args.notes):
    folder = VAULT / f"Folder {n % 30}"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / f"Note {n}.md").write_text(f"# Note {n}\n\n" + "A line of made-up text about the plan. " * 20, encoding="utf-8")
VAULT.mkdir(exist_ok=True)
os.environ.update(JARVIS_DATA_DIR=str(DATA), JARVIS_VAULT_DIR=str(VAULT), AUTH_ENABLED="false", FELT_ROOT=str(ROOT))
asked: list[tuple[float, int]] = []


class Model(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_):
        pass

    def _send(self, body: bytes, kind: str):
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self._send(b'{"object":"list","data":[{"id":"bench-1"}]}', "application/json")

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        asked.append((time.perf_counter(), len(body)))
        base = {"id": "x", "model": "bench-1"}
        if not json.loads(body).get("stream"):
            return self._send(json.dumps({**base, "object": "chat.completion", "choices": [{"index": 0, "finish_reason": "stop",
                              "message": {"role": "assistant", "content": "PONG hello"}}],
                              "usage": {"prompt_tokens": 9, "completion_tokens": 2, "total_tokens": 11}}).encode(), "application/json")
        chunk = lambda delta, end=None: b"data: " + json.dumps({**base, "object": "chat.completion.chunk",  # noqa: E731
                                                                "choices": [{"index": 0, "delta": delta, "finish_reason": end}]}).encode() + b"\n\n"
        return self._send(chunk({"role": "assistant", "content": "PONG hello"}) + chunk({}, "stop") + b"data: [DONE]\n\n", "text/event-stream")


async def turn(service, sid: str, n: int) -> dict:
    asked.clear()
    start, first = time.perf_counter(), None
    async for item in service.stream_message(sid, f"Hello again {n}, how is the plan?", None, True):
        if first is None and isinstance(item, str):
            first = time.perf_counter()
    end = time.perf_counter()
    ask = asked[0] if asked else (float("nan"), 0)
    return {"asked": (ask[0] - start) * 1000, "first": ((first or end) - start) * 1000, "done": (end - start) * 1000, "kb": ask[1] / 1024}


def main() -> None:
    server = ThreadingHTTPServer(("127.0.0.1", 0), Model)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    seed_file = HERE / "scripts" / "fixtures" / "felt_speed_seed.py"
    sys.argv = ["seed", str(server.server_port), args.features]
    said = io.StringIO()
    with contextlib.redirect_stdout(said):
        exec(compile(seed_file.read_text(encoding="utf-8").replace("os._exit(0)", ""), str(seed_file), "exec"),
             {"__file__": str(seed_file), "__name__": "seed"})
    seed = json.loads(next(line for line in said.getvalue().splitlines() if line.startswith("SEED "))[5:])
    from core import file_checkpoints
    from services import chat_service
    if not args.checkout:
        roots, source = file_checkpoints._roots, Path(file_checkpoints.BASE_DIR).resolve()
        file_checkpoints._roots = lambda workspace=None, bot=False: [r for r in roots(workspace, bot) if r != source]
    chat_service.LIVE_STEPS.set(True)
    places = {"chat": seed["chats"][0], "bot": seed["bots"][0]["session"], "kip": seed["kipThread"]}

    async def run():
        print(f"{'turn':6s} {'model asked':>12s} {'first text':>11s} {'saved':>8s} {'request':>9s}   first turn asked   (ms, median of {args.turns})")
        for name, sid in places.items():
            rows = [await turn(chat_service, sid, n) for n in range(args.turns + 1)]
            mid = {key: statistics.median(row[key] for row in rows[1:]) for key in rows[0]}
            print(f"{name:6s} {mid['asked']:12.0f} {mid['first']:11.0f} {mid['done']:8.0f} {mid['kb']:6.0f} kB {rows[0]['asked']:18.0f}", flush=True)
        if args.profile:
            profile = cProfile.Profile()
            profile.enable()
            for n in range(5):
                await turn(chat_service, places[args.profile], 100 + n)
            profile.disable()
            for order in ("cumulative", "tottime"):
                out = io.StringIO()
                pstats.Stats(profile, stream=out).sort_stats(order).print_stats(60)
                print("\n".join(line[:170] for line in out.getvalue().splitlines()[6:] if line.strip()))
    asyncio.run(run())
    sys.stdout.flush()
    shutil.rmtree(DATA, ignore_errors=True)
    os._exit(0)


if __name__ == "__main__":
    main()
