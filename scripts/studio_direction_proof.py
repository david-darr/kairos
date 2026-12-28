"""The backend half of studio-direction-proof.cjs: each film goes through Create's own routes (draft, start, plan, apply), its drawn
shots are written and drawn as after an approval, and the workprint is rendered with core/video_render. A film leaves <name>.mp4,
six stills and <name>.json (its idea, shots, what failed, how long it took); sheet-<brief>.png puts the stills of one brief side by
side. Data goes to a temporary folder, a soft tone stands in for the voice, and API keys are taken out of the environment first.
"""
import argparse
import asyncio
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
for key in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "CODEX_API_KEY"):
    os.environ.pop(key, None)
from scripts import video_render_smoke as smoke  # noqa: E402
if "--send" not in sys.argv:
    import scripts.no_real_models  # noqa: E402,F401  without --send no model's program may start

DATA = tempfile.TemporaryDirectory(prefix="studio-direction-proof-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"], os.environ["JARVIS_VAULT_DIR"] = DATA.name, str(Path(DATA.name, "vault"))

BRIEFS = {
    "kitchen": "A film of about 12 seconds for Loam & Ladle, a made-up soup kitchen on wheels. One pot, a new street every evening, and you pay what you can.",
    "tides": "A film of about 12 seconds that shows a ten-year-old why the sea comes and goes twice a day.",
    "observatory": "A film of about 12 seconds that invites people to the open night of the Halden Street Observatory, a made-up place: Saturday 9 May, doors at 20:00, free.",
    "ferry": "A film of about 12 seconds in two or three shots for the Marrow Point ferry, a made-up small ferry: every half hour, bikes ride free. Our colours are navy and orange.",
}
LOCKS = {"ferry": ["Only navy, orange and white, never another colour", "Never a face"]}      # as the person sets them in Create
WAYS = [("own", 1, "auto", ""), ("own", 2, "auto", ""), ("free", 1, "free", ""), ("free", 2, "free", ""), ("style", 1, "builtin", "crayon-explainers")]
LABEL = {"own": "No style named", "free": "Free", "style": "Style: Crayon Explainers"}
STILLS, SECONDS = 6, 12
DRY_PAGE = "<body style='background:#234;color:#fff;font:700 120px sans-serif'><div id=a style='position:absolute;top:300px'>Dry</div><script>(function f(t){a.style.left=t/20+'px';requestAnimationFrame(f)})(0)</script></body>"


async def dry(text, endpoint_id=None, *more):
    if text.startswith("You draw one shot"):
        return DRY_PAGE
    if "with a field scene" in text:
        shot = {"id": "s1", "kind": "scene", "seconds": SECONDS, "text": "Dry", "scene": {"setting": "city", "shot": "wide", "cast": [{"character": "lead"}]}}
    else:
        shot = {"id": "s1", "kind": "drawn", "seconds": SECONDS, "text": "Dry", "action": "A word moves."}
    return json.dumps({"version": 1, "idea": "A stand-in.", "shots": [shot]})


def stills(video, folder, name, seconds):
    from core import ffmpeg_tools
    ffmpeg = ffmpeg_tools.find()
    for i in range(STILLS):
        subprocess.run([ffmpeg, "-y", "-loglevel", "error", "-ss", f"{seconds * (i + .5) / STILLS:.2f}", "-i", str(video), "-frames:v", "1", str(folder / f"{name}-{i + 1}.png")],
                       check=True, stdin=subprocess.DEVNULL, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))


def sheet(folder, brief):
    from PIL import Image, ImageDraw, ImageFont
    w, h, gap, head = 480, 270, 8, 34
    font = ImageFont.truetype(str(ROOT / "static/fonts/Inter-Regular.ttf") if (ROOT / "static/fonts/Inter-Regular.ttf").is_file() else "arial.ttf", 20)
    page = Image.new("RGB", (STILLS * (w + gap) + gap, len(WAYS) * (h + head) + gap), "#1b1612")
    draw = ImageDraw.Draw(page)
    for row, (way, n, *_rest) in enumerate(WAYS):
        name, y = f"{brief}-{way}-{n}", row * (h + head)
        draw.text((gap, y + 6), LABEL[way] + (f", film {n}" if way != "style" else ""), font=font, fill="#f6eee1")
        for i in range(STILLS):
            at = folder / f"{name}-{i + 1}.png"
            if at.is_file():
                page.paste(Image.open(at).convert("RGB").resize((w, h)), (gap + i * (w + gap), y + head))
    page.save(folder / f"sheet-{brief}.png")


async def main(args):
    import httpx
    import uvicorn
    from fastapi import FastAPI
    from fastapi.staticfiles import StaticFiles
    from core import (custom_tabs, design_render_bridge as bridge, middleware, model_endpoints, settings, tab_api, video_agent, video_author, video_narration,
                      video_render, video_store)
    from core.constants import STATIC_DIR
    from core.middleware import SecurityHeadersMiddleware, require_user
    from routes import character_routes, design_routes, make_routes, video_routes
    settings.update_settings(enabled_tab_templates=["studio"], host_features={"studio_drafts": True, "studio_storyboard": True, "studio_free_direction": True})
    custom_tabs.discover()
    from kairos_tabs.studio import routes as tab_routes
    video_narration._ready = lambda voice: smoke.tone_voice()
    if args.send:
        endpoint = model_endpoints.create_endpoint("Proof", kind="claude_cli", model=args.model)
    else:
        endpoint = {"id": "dry", "kind": "claude_cli"}
    app = FastAPI()
    middleware._OWN_POLICY_PATHS += (video_routes.PLAYER_PATH,)     # as app.py does: the player keeps its own policy
    app.add_middleware(SecurityHeadersMiddleware)
    for router in (tab_routes.router, video_routes.router, character_routes.router, design_routes.render_router, make_routes.router):
        app.include_router(router)
    app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
    app.dependency_overrides[require_user] = lambda: "local"
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=args.port, log_level="warning", timeout_graceful_shutdown=1))
    serving = asyncio.create_task(server.serve())
    folder = Path(args.keep)
    folder.mkdir(parents=True, exist_ok=True)
    rendering, asking, failed = asyncio.Lock(), asyncio.Semaphore(args.at_once), []
    real = video_agent.ask_model if args.send else dry

    async def ask(text, *more, **named):
        if "Your previous answer did not fit" in text:      # what a plan had to mend: a picked style that fails twice is planned plain
            print("mending:", text.split("Your previous answer did not fit", 1)[1].split("Your previous answer:")[0][:1500], flush=True)
        return await real(text, *more, **named)

    async def film(http, brief, way, n, kind, pack):
        name = f"{brief}-{way}-{n}"
        if args.only and name not in args.only.split(","):
            return
        if (folder / f"{name}.mp4").is_file():
            print("kept", name, "it is in the folder already, so it was not made again", flush=True)
            return
        async with asking:
            began, base = time.monotonic(), f"/api/tab-studio/drafts/draft-{name}"

            async def said(method, url, body=None):
                answer = await http.request(method, url, json=body)
                if answer.status_code != 200:
                    raise RuntimeError(f"{url.rsplit('/', 1)[-1]}: {answer.status_code} {answer.text[:300]}")
                return answer.json()
            await said("PUT", base, {"expected_revision": 0, "idea": BRIEFS[brief], "locks": LOCKS.get(brief, []), "targets": [{"aspect": "16:9", "seconds": SECONDS}],
                                     "style": {"kind": kind, **({"pack_id": pack} if pack else {})}, **({"binding": {"endpoint_id": endpoint["id"]}} if args.send else {})})
            video = (await said("POST", base + "/start", {"request_id": "request-0001"}))["video_id"]
            plan = await said("POST", base + "/plan", {"request_id": "plan-0001"})
            if plan["status"] != "proposed":
                raise RuntimeError("plan: " + json.dumps(plan.get("errors") or plan.get("error"))[:400])
            await said("POST", base + "/plans/plan-0001/apply")
            missing = await video_author.finished(video)
            async with rendering:
                job = await video_render.render(video, "16:9", mode="workprint")
            project = video_store.get(video)
            row = {"name": name, "model": args.model if args.send else "stand-in", "idea": (project.get("direction") or {}).get("idea"), "way": (project.get("direction") or {}).get("way"),
                   "shots": [{"kind": b["kind"], "seconds": round(video_store.beat_seconds(b, project.get("bpm", 120)), 2), "text": b.get("text"), "action": b.get("direction")} for b in project["beats"]],
                   "not_drawn": missing, "warnings": plan.get("warnings"), "render": {k: job.get(k) for k in ("status", "error", "seconds", "problems", "notes")}, "took": round(time.monotonic() - began)}
            (folder / f"{name}.json").write_text(json.dumps(row, indent=1), encoding="utf-8")
            if not job.get("file"):
                raise RuntimeError("render: " + str(job.get("error") or job.get("status")))
            made = video_store._folder(video) / "renders" / Path(job["file"]).name
            await asyncio.to_thread(stills, made, folder, name, job["seconds"])
            shutil.copy(made, folder / f"{name}.mp4")
            print("made", name, row["took"], "s", [s["kind"] for s in row["shots"]], "not drawn:", missing or "none", flush=True)

    try:
        for _ in range(600):
            if bridge.available():
                break
            await asyncio.sleep(.1)
        else:
            raise RuntimeError("Electron's render worker did not connect.")
        dry_ways = () if args.send else (patch.object(video_agent, "endpoint", lambda ident=None: endpoint),)
        with patch.object(video_agent, "ask_model", ask), patch.object(tab_api, "is_admin", return_value=True):
            for p in dry_ways:
                p.start()
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://proof", timeout=3600) as http:
                async def tried(*what):
                    try:
                        await film(http, *what)
                    except Exception as error:      # the other films still run
                        failed.append("-".join(str(x) for x in what[:3]))
                        print("FAIL", failed[-1], type(error).__name__, str(error)[:500], flush=True)
                await asyncio.gather(*(tried(brief, *way) for brief in BRIEFS for way in WAYS))
        for brief in BRIEFS:
            sheet(folder, brief)
    finally:
        server.should_exit = True
        await serving
    return 1 if failed else 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--keep", required=True)
    parser.add_argument("--send", action="store_true", help="make the real model calls on the signed-in CLI")
    parser.add_argument("--model", default="claude-opus-5-6")
    parser.add_argument("--only")
    parser.add_argument("--at-once", type=int, default=2)
    sys.exit(asyncio.run(main(parser.parse_args())))
