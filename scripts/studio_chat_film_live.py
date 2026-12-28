"""The backend half of studio-direction-proof.cjs --chat: films made the way a person makes them, in a chat and in plain words.

A real chat turn on the signed-in Claude Code (never an API key), so only with --send. The person's sentences are TALKS; what app
is made, its steps, the film's shots and its words are Kairos's own. The tools are the real ones behind the one gate: a card for a
film or an app is answered yes here, every other one no. Whatever was rendered lands in --keep, with the conversation, the project
and each recording's facts beside it. Data goes to a temporary folder.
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
DATA = tempfile.TemporaryDirectory(prefix="studio-chat-film-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"], os.environ["JARVIS_VAULT_DIR"] = DATA.name, str(Path(DATA.name, "vault"))

TALKS = {
    "app": ["Make me a small app that helps me remember which of my balcony plants need water today. Put a few plants in so it is not empty.",
            "Nice. Now make a short film, about 20 seconds, that shows how the app works. I want one for YouTube and one for phones. Please render both."],
    "kairos": ["Make a short film, about 15 seconds, that shows someone asking Kairos to plan their week. I want to see the real Kairos in it. "
               "One for YouTube and one for phones, please render both."],
}
YES = ("make_", "video_")


async def main(args):
    import uvicorn
    from fastapi import FastAPI
    from fastapi.staticfiles import StaticFiles
    from core import chat_makes, custom_tabs, design_render_bridge as bridge, ffmpeg_tools, middleware, model_endpoints, permissions, settings, video_recordings, video_render, video_store
    from core.constants import STATIC_DIR
    from core.middleware import SecurityHeadersMiddleware
    from core.session_manager import session_manager
    from routes import character_routes, design_routes, make_routes, video_routes
    from services import chat_live
    settings.update_settings(enabled_tab_templates=["studio"], host_features={"studio_screen_recordings": True, "studio_free_direction": True})
    custom_tabs.discover()
    endpoint = model_endpoints.create_endpoint("Live", kind="claude_cli", model=args.model)
    app = FastAPI()
    middleware._OWN_POLICY_PATHS += (video_routes.PLAYER_PATH,)     # as app.py does: the player keeps its own policy
    app.add_middleware(SecurityHeadersMiddleware)
    for router in (video_routes.router, character_routes.router, design_routes.render_router, make_routes.router):
        app.include_router(router)
    app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=args.port, log_level="warning", timeout_graceful_shutdown=1))
    serving, failed = asyncio.create_task(server.serve()), []
    keep = Path(args.keep)
    keep.mkdir(parents=True, exist_ok=True)

    async def talk(name, sentences):
        workspace = Path(DATA.name, "work", name)
        workspace.mkdir(parents=True)
        sid = session_manager.create_session(name, owner_user="local")["id"]
        session_manager.set_model_endpoint(sid, endpoint["id"])
        session_manager.set_workspace(sid, str(workspace))
        cards = []
        for said in sentences:
            began, answered = time.monotonic(), set()
            print(f"[{name}] person: {said}", flush=True)
            turn = chat_live.start(sid, said, [], True, "", [], user="local")
            while not await chat_live.wait_settled(sid, turn["turn_id"], timeout=1):
                if time.monotonic() - began > args.minutes * 60:
                    chat_live.stop(sid)
                    raise RuntimeError(f"no end after {args.minutes} minutes")
                card = (chat_live._runs.get(sid) or {}).get("permission")
                if card and card["id"] not in answered:
                    answered.add(card["id"])
                    tool = str(card.get("tool") or card.get("tool_name") or "").rsplit("__", 1)[-1]
                    yes = tool.startswith(YES)
                    ok = permissions.answer(card["id"], "once" if yes else "reject", "local")
                    cards.append({"tool": tool, "title": card.get("title"), "text": card.get("description"), "answer": "yes" if yes else "no", "taken": ok})
                    print(f"[{name}] card: {tool} {card.get('title')} -> {'yes' if yes else 'no'} ({ok})", flush=True)
            last = (session_manager.get_session(sid)["messages"] or [{}])[-1]
            print(f"[{name}] Kairos after {time.monotonic() - began:.0f} s: {str(last.get('content'))[:900]}", flush=True)
        while any(not job.get("file") and not str(job["status"]).startswith(("failed", "paused")) for job in video_render.live_jobs()):
            await asyncio.sleep(1)
        (keep / f"{name}-chat.json").write_text(json.dumps({"messages": session_manager.get_session(sid)["messages"], "cards": cards}, indent=1, default=str), encoding="utf-8")
        for make in chat_makes.for_session(sid):
            (keep / f"{name}-app-{make['id']}.html").write_text(chat_makes.content(make["id"]), encoding="utf-8")
        films = 0
        for folder in Path(DATA.name).rglob("renders"):
            project = video_store.get(folder.parent.name)
            if sid not in json.dumps(project.get("chat_ids") or project.get("chat_key") or ""):
                continue
            (keep / f"{name}-{project['id']}.json").write_text(json.dumps(project, indent=1), encoding="utf-8")
            used = {b["screen"]["recording"] for b in project["beats"] if (b.get("screen") or {}).get("recording")}
            facts = {r: {k: v for k, v in video_recordings._get(project["id"], r).items() if k not in ("index", "pointer")} for r in used}
            (keep / f"{name}-{project['id']}-recordings.json").write_text(json.dumps(facts, indent=1, default=str), encoding="utf-8")
            for file in folder.glob("*.mp4"):
                shutil.copy(file, keep / f"{name}-{file.name}")
                films += 1
                print(f"[{name}] made {name}-{file.name}", flush=True)
        if not films:
            raise RuntimeError("no film was rendered")
        # One film, both shapes: made wide, then tall, then wide again from the one project, the wide ones are the same.
        shown = next((p for p in (video_store.get(f.parent.name) for f in Path(DATA.name).rglob("renders")) if sid in json.dumps(p.get("chat_ids") or p.get("chat_key") or "")
                      and any((b.get("screen") or {}).get("recording") for b in p["beats"])), None)
        if shown:
            both, sums = video_store.save(shown["id"], {**shown, "aspects": ["16:9", "9:16"]}), []
            for n, aspect in enumerate(("16:9", "9:16", "16:9")):
                job = await video_render.render(both["id"], aspect)
                if job["status"] != "ready":
                    raise RuntimeError(f"{aspect} again: {job['status']}")
                sums.append(subprocess.run([ffmpeg_tools.find(), "-v", "error", "-i", job["path"], "-map", "0:v", "-f", "md5", "-"], check=True, capture_output=True, text=True).stdout.strip())
                if n < 2:
                    shutil.copy(job["path"], keep / f"{name}-one-project-{('wide', 'tall')[n]}.mp4")
            print(f"[{name}] one project: wide {sums[0]}, tall {sums[1]}, wide again {sums[2]}: {'the same' if sums[0] == sums[2] else 'NOT THE SAME'}", flush=True)
            if sums[0] != sums[2]:
                raise RuntimeError("the wide film changed after the tall one")

    try:
        for _ in range(600):
            if bridge.available():
                break
            await asyncio.sleep(.1)
        else:
            raise RuntimeError("Electron's render worker did not connect.")
        for name, sentences in TALKS.items():
            if args.only and name not in args.only.split(","):
                continue
            try:
                await talk(name, sentences)
            except Exception as error:      # the other talk still runs
                failed.append(name)
                print("FAIL", name, type(error).__name__, str(error)[:500], flush=True)
    finally:
        server.should_exit = True
        await serving
    return 1 if failed else 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--keep", required=True)
    parser.add_argument("--chat", action="store_true")
    parser.add_argument("--send", action="store_true", help="make the real model calls on the signed-in CLI")
    parser.add_argument("--model", default="claude-opus-5-6")
    parser.add_argument("--only")
    parser.add_argument("--minutes", type=int, default=40)
    options = parser.parse_args()
    if not options.send:
        parser.error("this one makes real model calls: say so with --send")
    sys.exit(asyncio.run(main(options)))
