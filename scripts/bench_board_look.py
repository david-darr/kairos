"""How long a model waits for its picture of a board (2.4.0 performance, 2026-12-22). Measures, never fails.

The app's own path: core/design_look.see through the real render window (electron/designRender.js), for a poster, a
slide and a long web page. Also how long the backend's event loop, which every chat shares, stood still meanwhile, and
a fingerprint of the pictures' pixels and notes, so two checkouts can be shown to give the model the same thing.
Started by bench_board_look.cjs."""
import argparse
import asyncio
import hashlib
import io
import json
import os
import statistics
import sys
import tempfile
import time
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("--port", type=int, required=True)
parser.add_argument("--root", required=True)
parser.add_argument("--runs", type=int, default=7)
args = parser.parse_args()
os.chdir(args.root)
sys.path.insert(0, args.root)
temp = tempfile.TemporaryDirectory(prefix="kairos-board-bench-", ignore_cleanup_errors=True)
os.environ.update(JARVIS_DATA_DIR=temp.name, JARVIS_VAULT_DIR=str(Path(temp.name) / "vault"), AUTH_ENABLED="false")

import uvicorn  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from fastapi.staticfiles import StaticFiles  # noqa: E402
from PIL import Image  # noqa: E402
from core import design_look, design_render_bridge as bridge, design_store  # noqa: E402
from routes import design_routes  # noqa: E402

ROW = ('<section style="padding:48px;display:grid;grid-template-columns:repeat(3,1fr);gap:24px">' + "".join(
    f'<article style="padding:24px;border-radius:12px;background:linear-gradient({30 * n}deg,#e8dcc8,#b9c7c0)"><h2>Part {n}</h2>'
    "<p>A few made-up words that say what this part of the page is about, long enough to wrap.</p></article>" for n in range(1, 7)) + "</section>")
BOARDS = {
    "poster": {"format": "poster", "orientation": "portrait", "html": f'<main style="background:var(--ds-bg);padding:80px"><h1>Jazz brunch</h1><p>June 14</p>{ROW}</main>'},
    "slide": {"format": "slides", "html": f'<main style="background:var(--ds-bg);padding:60px"><h1>The quarter</h1>{ROW}</main>'},
    "page": {"format": "website", "html": f'<main style="background:var(--ds-bg)"><h1>A long page</h1>{ROW * 7}</main>'},
}


async def main():
    app = FastAPI()
    app.include_router(design_routes.render_router)
    app.include_router(design_routes.router)
    app.mount("/static", StaticFiles(directory="static"), name="static")
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=args.port, log_level="error"))
    serving = asyncio.create_task(server.serve())  # noqa: F841  kept, so it is not collected
    while not bridge.available():
        await asyncio.sleep(.1)
    stall = [0.0]

    async def tick():
        last = time.perf_counter()
        while True:
            await asyncio.sleep(.005)
            now = time.perf_counter()
            stall[0], last = max(stall[0], now - last), now
    ticking = asyncio.create_task(tick())
    out = {}
    for name, board in BOARDS.items():
        data, _ = design_store.create(name, owner="local", chat_key_=None, by="user", boards=[{"title": name, **board}])
        slug = next(iter(data["boards"]))
        waits, stalls, prints = [], [], set()
        for n in range(args.runs + 1):
            info = design_store.manifest(data["id"])["boards"][slug]
            stall[0], start = 0.0, time.perf_counter()
            images, what, notes = await design_look.see(data["id"], slug, info)
            spent = time.perf_counter() - start
            if not images:
                raise SystemExit(what)
            await asyncio.sleep(.02)
            if n:       # the first one also opens the render window's first page
                waits.append(spent * 1000)
                stalls.append(stall[0] * 1000)
            digest = hashlib.sha256(json.dumps([what, notes]).encode())
            for raw in images:
                picture = Image.open(io.BytesIO(raw)).convert("RGB")
                digest.update(str(picture.size).encode() + picture.tobytes())
            prints.add(digest.hexdigest()[:12])
        out[name] = {"wait_ms": round(statistics.median(waits)), "loop_stall_ms": round(statistics.median(stalls)),
                     "pictures": len(images), "notes": len(notes), "kb": sum(map(len, images)) // 1024, "same": sorted(prints)}
    print("RESULT " + json.dumps(out), flush=True)
    ticking.cancel()
    temp.cleanup()
    os._exit(0)     # the render window keeps its job stream open, so a polite shutdown would wait for it for ever

asyncio.run(main())
