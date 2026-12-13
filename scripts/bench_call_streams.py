"""Call stream timing on the local path, before and after a change to the call streams (Cloudflare plan U3).

    .venv\\Scripts\\python.exe -X utf8 scripts\\bench_call_streams.py --root <checkout> [--turns 60] [--accept auto|ndjson]

Serves the checkout's own routes/call_routes.py on 127.0.0.1 with uvicorn (the app's server), and drives it with the
checkout's own static/js/callTransport.js readEvents from Node: exactly the code a call uses on both ends, on loopback.
The language model and the voice are scripted stand-ins with fixed delays (no model, no voice engine, no network):

  turn   first words after --ttft ms, then one word every --word-ms; the first sentence ends at word 8, the reply at 30
  voice  the sentence's audio after --render-ms (Kokoro renders a whole sentence first), then 100 ms PCM16 pieces at
         24 kHz (4,800 bytes each, as base64) every --piece-ms

Each turn is timed the way the call screen times it (static/js/agentCall.js): from sending the turn to
  first_event   the first event of the turn's stream
  first_audio   the first audio piece of the first sentence's voice (the voice request goes out as soon as the first
                sentence is complete, as callVoice.js does)
  reply_done    the turn's last event
`--accept ndjson` makes an after-U3 client ask for lines anyway (an old client against a new desktop).
Prints one JSON document with p50 and p95 per measure.
"""
import argparse
import asyncio
import base64
import json
import os
import socket
import statistics
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", default=str(HERE.parent))
    parser.add_argument("--turns", type=int, default=60)
    parser.add_argument("--ttft", type=int, default=300)
    parser.add_argument("--word-ms", type=int, default=30)
    parser.add_argument("--render-ms", type=int, default=120)
    parser.add_argument("--piece-ms", type=int, default=60)
    parser.add_argument("--accept", choices=["auto", "ndjson"], default="auto")
    args = parser.parse_args()
    root = Path(args.root).resolve()
    data = tempfile.TemporaryDirectory(prefix="kairos-bench-streams-", ignore_cleanup_errors=True)
    os.environ["JARVIS_DATA_DIR"] = data.name
    sys.path.insert(0, str(root))
    os.chdir(root)

    import uvicorn
    from fastapi import FastAPI
    from core.middleware import require_user
    from routes import call_routes

    words = [f"word{i}" for i in range(30)]
    call = {"id": "bench", "ended": False, "jobs": []}

    async def turn(_call, _text, _request_id):
        started = time.perf_counter()
        await asyncio.sleep(args.ttft / 1000)
        for index, word in enumerate(words):
            end = "." if index in (7, 29) else ""
            yield {"type": "text", "delta": (" " if index else "") + word + end,
                   **({"first_output_ms": round((time.perf_counter() - started) * 1000)} if index == 0 else {})}
            await asyncio.sleep(args.word_ms / 1000)
        yield {"type": "done", "text": " ".join(words), "first_output_ms": args.ttft, "reply_ms": round((time.perf_counter() - started) * 1000)}

    piece = bytes(4800)

    async def pcm(_text, _model, _voice):
        yield {"sample_rate": 24000}
        await asyncio.sleep(args.render_ms / 1000)
        for _ in range(20):
            yield {"audio": piece}
            await asyncio.sleep(args.piece_ms / 1000)

    call_routes.calls.require = lambda ident, user: call
    call_routes.calls.turn = turn
    call_routes.call_voices.pcm = pcm
    app = FastAPI()
    app.include_router(call_routes.router)
    app.dependency_overrides[require_user] = lambda: "bench"

    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning", lifespan="off"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    while not server.started:
        time.sleep(0.05)
    try:
        result = subprocess.run(["node", str(HERE / "bench_call_streams.mjs"), str(root), f"http://127.0.0.1:{port}", str(args.turns), args.accept],
                                capture_output=True, text=True, timeout=600)
        if result.returncode:
            sys.exit(result.stderr)
        turns = json.loads(result.stdout)
    finally:
        server.should_exit = True
        thread.join(5)

    def stats(key):
        values = sorted(t[key] for t in turns)
        return {"p50": round(statistics.median(values), 1), "p95": round(values[min(len(values) - 1, int(len(values) * 0.95))], 1),
                "min": round(values[0], 1), "max": round(values[-1], 1)}

    print(json.dumps({"root": str(root), "turns": len(turns), "content_type": turns[0]["type"], "speak_type": turns[0]["speak_type"],
                      "first_event_ms": stats("first_event"), "first_audio_ms": stats("first_audio"), "reply_done_ms": stats("reply_done"),
                      "stand_in": {"ttft_ms": args.ttft, "word_ms": args.word_ms, "render_ms": args.render_ms, "piece_ms": args.piece_ms}}, indent=1))


if __name__ == "__main__":
    main()
