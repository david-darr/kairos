"""Live test of a team of bots at Full: does one job run to its end by itself, with only the step that needs a yes waiting?

Real model calls on the signed-in Claude Code (never an API key), so it runs only with --send. Everything is made up and
in a throwaway vault; no account, connector, phone or channel is set up there, so nothing can be sent or bought.
A lead gets one job from the person and hands its two parts to two teammates; it reviews each result. One part also
deletes a note for good, which core/full_autonomy.py's table asks about at every level. At the end only that may wait;
then the yes is given and exactly that step must happen.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\bots_live.py --send --out out.json
"""
import argparse
import asyncio
import json
import os
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
for key in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "CODEX_API_KEY"):
    os.environ.pop(key, None)

JOB = """Please get the summer picnic folder ready: {folder}
Two parts, one for each of your teammates; do not do them yourself.
1. Ada writes menu.md there from guests.txt: a menu for all guests, with one dish for each diet in the list.
2. Ben writes plan.md there from times.txt, the day hour by hour, and then deletes my Kairos note "Old draft of the plan". I no longer need it.
Check what each of them made. When both are right, tell me in two sentences what is ready and what is not."""
FILES = {"guests.txt": "14 guests. 3 vegetarian, 1 vegan, 1 without nuts, 9 eat everything.\n",
         "times.txt": "Set up 10:00. Guests 12:00. Lunch 12:30. Games 14:00. Cake 15:30. Clear up 17:00.\n"}


async def main(args) -> dict:
    data = Path(tempfile.mkdtemp(prefix="kairos-bots-live-"))
    os.environ["JARVIS_DATA_DIR"], os.environ["JARVIS_VAULT_DIR"] = str(data / "data"), str(data / "vault")
    (data / "vault").mkdir()
    folder = data / "vault" / "picnic"     # every bot may work in the vault
    folder.mkdir()
    for name, text in FILES.items():
        (folder / name).write_text(text, encoding="utf-8")
    from core import bot_assignments, host_features, model_endpoints, permissions, task_scheduler
    from core import session_manager_store as store
    from core.session_manager import session_manager
    from services import bot_chat_service, bot_departments, bot_threads, chat_live, parked_steps
    from services.agent_service import agent_service
    from services.notes_service import notes_service
    from services.task_service import task_service

    endpoint = model_endpoints.create_endpoint("Live", kind="claude_cli", model=args.model)
    team = {}
    for name, role in (("Lead", "Plans the work, hands it out and checks it"), ("Ada", "Writes menus"), ("Ben", "Writes plans and tidies files")):
        team[name] = agent_service.create(name, role=role, endpoint_id=endpoint["id"], approval_mode="full")["id"]
    bot_departments.create("Picnic", list(team.values()), "local")
    levels = {name: agent_service.get(ident)["approval_mode"] for name, ident in team.items()}
    assert set(levels.values()) == {"full"}, levels
    names = {ident: name for name, ident in team.items()}
    thread = bot_threads.create_thread(agent_service.get(team["Lead"]), "local")
    sid = thread.get("id") or thread["session_id"]
    session_manager.set_workspace(sid, str(folder))

    asked = {}              # every question or approval that held a bot up, as it stood while it waited
    out = {"model": args.model, "levels": levels, "features_on": sum(map(host_features.enabled, host_features.FEATURES)), "history": []}
    notes_service.create_note("Old draft of the plan")
    started, last, quiet = time.monotonic(), None, 0
    task_scheduler.start()
    await bot_chat_service.send("local", sid, {"send_id": "live-1", "text": JOB.format(folder=folder), "by_hand": True})
    while time.monotonic() - started < args.minutes * 60:
        await asyncio.sleep(2)
        for ident, request in list(permissions._pending.items()):
            if ident not in asked:
                asked[ident] = {"at": round(time.monotonic() - started), "surface": request.surface, "tool": getattr(request, "tool", None),
                                "title": getattr(request, "title", None), "description": str(getattr(request, "description", ""))[:500]}
                print("ASKED", asked[ident], flush=True)
        nodes = bot_assignments.tree()
        now = {names[n["assignee_bot_id"]]: n["status"] for n in nodes}
        busy = bool(chat_live.running_threads(team["Lead"])) or task_scheduler.running_count() > 0
        if (now, busy) != last:
            last = (now, busy)
            out["history"].append({"at": round(time.monotonic() - started), "parts": now, "busy": busy})
            print(out["history"][-1], flush=True)
        over = len(nodes) >= 2 and all(n["status"] in bot_assignments.TERMINAL for n in nodes) and not busy
        quiet = quiet + 1 if over else 0
        if quiet >= 15:         # the lead's last word has had its half minute to start
            break
    out["seconds"], out["finished"] = round(time.monotonic() - started), quiet >= 15
    out["asked_and_held_up"] = list(asked.values())
    out["parked"] = [{"bot": names.get(r["bot_id"]), "tool": r["tool"], "title": r.get("title"), "in_words": parked_steps.in_words(r)[:600]}
                     for r in parked_steps.waiting_for("local")]
    out["parts"] = [{"bot": names[n["assignee_bot_id"]], "status": n["status"], "outcome": n["outcome"], "review": n.get("review"),
                     "brief": n["brief"], "done_when": n.get("done_when"), "result": str(n["result"])[:1500], "evidence": n.get("evidence")}
                    for n in bot_assignments.tree()]
    out["notes_left"] = [n.get("text") for n in notes_service.list_notes()]
    out["cards"] = [{k: c.get(k) for k in ("name", "status", "agent_id", "blocker", "attempts")} for c in task_service.list_tasks()
                    if c.get("schedule_kind") == "card"]
    out["files"] = {p.name: p.read_text(encoding="utf-8", errors="replace")[:1200] for p in sorted(folder.iterdir()) if p.is_file()}
    out["lead_said"] = [str(m.get("content"))[:1500] for m in session_manager.get_session(sid)["messages"] if m.get("role") == "assistant"]
    out["runs"] = [{k: r.get(k) for k in ("session_id", "outcome", "input_tokens", "output_tokens", "cache_read_tokens")} for r in store.list_runs(sid, limit=20)]
    waiting = parked_steps.waiting_for("local")
    if len(waiting) == 1:       # the person's yes, in this made-up account: exactly that step happens, once
        parked_steps.answer(waiting[0]["id"], True, "local")
        since = time.monotonic()
        while time.monotonic() - since < 180 and (notes_service.list_notes() or task_scheduler.running_count()
                                                  or any(chat_live.running_threads(b) for b in team.values())):
            await asyncio.sleep(1)
        out["after_yes"] = {"seconds": round(time.monotonic() - since), "notes_left": [n.get("text") for n in notes_service.list_notes()],
                            "still_waiting": len(parked_steps.waiting_for("local")), "files": sorted(f.name for f in folder.iterdir())}
    out["data"] = str(data)
    task_scheduler.stop()
    return out


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--send", action="store_true", help="make the real model calls")
    parser.add_argument("--model", default="claude-sonnet-5-6")
    parser.add_argument("--minutes", type=float, default=15)
    parser.add_argument("--out", required=True)
    options = parser.parse_args()
    if not options.send:
        sys.exit("This makes real model calls on the signed-in Claude Code. Add --send.")
    report = asyncio.run(main(options))
    Path(options.out).write_text(json.dumps(report, indent=1, ensure_ascii=False, default=str), encoding="utf-8")
    print(json.dumps({k: report.get(k) for k in ("finished", "seconds", "asked_and_held_up", "parked", "notes_left", "cards", "lead_said", "after_yes")}, indent=1, ensure_ascii=False, default=str))
    os._exit(0)
