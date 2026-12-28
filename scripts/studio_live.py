"""Live checks for Studio on a signed-in CLI (never an API key): plan by asking, cancel midway, and a frame review of pictures
with one planted mistake. Real model calls, so only with --send and after David's yes. Made-up data in a throwaway folder.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\studio_live.py --send --kind claude_cli --model claude-sonnet-5-6 --out out.json
"""
import argparse
import asyncio
import io
import json
import os
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "scripts")]
for key in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "CODEX_API_KEY"):
    os.environ.pop(key, None)
os.environ["JARVIS_DATA_DIR"] = tempfile.mkdtemp(prefix="kairos-studio-live-")


def frame(title: str, cut: bool) -> bytes:
    from PIL import Image, ImageDraw, ImageFont
    image = Image.new("RGB", (1280, 720), (24, 26, 34))
    draw = ImageDraw.Draw(image)
    font = ImageFont.truetype(str(next(Path("C:/Windows/Fonts").glob("arialbd.ttf"))), 90)
    draw.text((980 if cut else 120, 300), title, font=font, fill=(255, 255, 255))     # cut: runs off the right edge
    out = io.BytesIO()
    image.save(out, "JPEG", quality=90)
    return out.getvalue()


async def main(args) -> dict:
    from core import host_features, model_endpoints, settings, video_agent, video_lookfix, video_store
    import studio_eval
    settings.update_settings(host_features={"studio_model_probes": True, "studio_cancel": True})
    endpoint = model_endpoints.create_endpoint("Live", kind=args.kind, model=args.model or None)
    if args.kind in ("codex_cli", "antigravity_cli"):        # this run is the proof: the sender is used here before any proof is kept
        from core import model_capabilities
        model_capabilities.record_probe(endpoint["id"], args.model, "frame_review", "supported", "live check under way")
    out = {"kind": args.kind, "model": args.model, "checks": {}}

    async def check(name, work):
        started = time.monotonic()
        try:
            detail = await work()
        except Exception as error:
            detail = {"ok": False, "error": repr(error)[:400]}
        out["checks"][name] = {**detail, "seconds": round(time.monotonic() - started, 1)}
        print(name, json.dumps(out["checks"][name])[:600], flush=True)

    async def review():
        pictures = [{"label": f"Frame {i}", "jpeg": frame(t, cut)} for i, (t, cut) in enumerate(
            (("Open day", False), ("Saturday at noon", True), ("See you there", False)), 1)]
        rows = []
        for _ in range(args.reviews):
            reply = await video_lookfix.ask(endpoint["id"], "You check video frames for layout mistakes. Reply with JSON only.",
                                            'Which of these three frames has text cut off by the edge? {"frame": number, "why": ""}', pictures, 180)
            found = json.loads(reply[reply.index("{"):reply.rindex("}") + 1])
            rows.append(found)
        return {"ok": all(int(r.get("frame") or 0) == 2 for r in rows), "answers": rows}

    async def test():
        from core import studio_look_test
        found = await studio_look_test.run(endpoint["id"])
        return {"ok": found["status"] == "supported", **found}

    async def ask():
        project = studio_eval._project()
        result = await asyncio.to_thread(studio_eval._plan, project, video_agent.ask_model, endpoint_id=endpoint["id"])
        return {"ok": result["seconds"] == 12, "film_seconds": result["seconds"]}

    async def cancel():
        project = studio_eval._project()
        before = video_store.get(project["id"])["version"]
        task = asyncio.create_task(video_agent.ask_model("Write a 200-line shot list for a film about a lighthouse.", endpoint["id"]))
        await asyncio.sleep(4)
        running = not task.done()
        task.cancel()
        try:
            await asyncio.wait_for(task, 20)
        except (asyncio.CancelledError, asyncio.TimeoutError):
            pass
        return {"ok": running and task.cancelled() and video_store.get(project["id"])["version"] == before, "was_running": running}

    await asyncio.gather(*(check(n, w) for n, w in (("frame_review", review), ("test", test), ("ask", ask), ("cancel", cancel)) if n in args.only.split(",")))
    return out


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--send", action="store_true", help="make the real model calls; needs David's yes")
    parser.add_argument("--kind", default="claude_cli", choices=("claude_cli", "codex_cli", "antigravity_cli"))
    parser.add_argument("--model", default="claude-sonnet-5-6")
    parser.add_argument("--reviews", type=int, default=3)
    parser.add_argument("--only", default="frame_review,ask,cancel")
    parser.add_argument("--out", required=True)
    options = parser.parse_args()
    if not options.send:
        sys.exit("This makes real model calls. Add --send, and only after David's yes.")
    report = asyncio.run(main(options))
    Path(options.out).write_text(json.dumps(report, indent=1), encoding="utf-8")
    os._exit(0)
