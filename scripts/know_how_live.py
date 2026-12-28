"""Live test of shared know-how: does a chat do a task better when another chat has already worked it out?

Real model calls on the signed-in Claude Code (never an API key), so it runs only with --send and after David's yes.
Each task is a made-up office job run by a small tool whose rules can only be found by trying it. A first chat does the
job (teach); the learner writes its card on the local helper model, as in the app; then new chats do the same job with
other figures, with know-how on and off, in alternating order. Success is checked from the file the tool writes.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\know_how_live.py --send --tasks 1 --stop-usd 1 --out out.json
"""
import argparse
import asyncio
import json
import os
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
for key in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "CODEX_API_KEY"):
    os.environ.pop(key, None)

# (job, what is asked, required flag, its allowed value, the step that must come first)
JOBS = [
    ("rota", "publish the staff rota", "--region", "north-2", "unlock"),
    ("newsletter", "publish the monthly newsletter", "--audience", "members-all", "proof"),
    ("pettycash", "reconcile the petty cash sheet", "--ledger", "PC-07", "snapshot"),
    ("prices", "update the shop price list", "--channel", "till-and-web", "freeze"),
    ("photos", "back up the photo library", "--vault", "cold-b", "index"),
    ("invoices", "queue the overdue invoice reminders", "--tone", "second-notice", "dedupe"),
    ("stock", "file the weekly stock count", "--site", "depot-9", "lock"),
    ("bookings", "close the room bookings", "--calendar", "rooms-main", "sync"),
    ("expenses", "export the expenses summary", "--format", "ledger-v3", "validate"),
    ("training", "record the training attendance", "--register", "TR-B", "open"),
]
# The tool only passes its words on: the rules live in this process, so they are learned by trying, not by reading.
TOOL = '''import pathlib, sys, urllib.parse, urllib.request
query = urllib.parse.urlencode({{"job": {key!r}, "args": "\\n".join(sys.argv[1:])}})
print(urllib.request.urlopen("http://127.0.0.1:{port}/?" + query).read().decode())
'''
STATE: dict = {}


def reply_to(key: str, args: list) -> str:
    state = STATE[key]
    name, _, flag, value, first = state["job"]
    state["calls"].append(" ".join(args))
    if not args:
        return f"ERROR usage: {name}.py <command>. Try: help"
    if args[0] == "help":
        return "commands: run, status, settings"
    if args[0] == "status":
        return "state: ready" if state["ready"] else f"state: not ready. '{first}' has not been done this session"
    if args[0] == "settings":
        return f"settings <name>. Names: {flag[2:]}, owner" if len(args) < 2 else (
            f"{flag[2:]}: old value retired-1; current value {value}" if args[1].lstrip("-") == flag[2:] else "owner: office")
    if args[0] == first:
        state["ready"] = True
        return "ok"
    if args[0] != "run":
        return "ERROR unknown command. Try: help"
    given = {args[i]: args[i + 1] for i in range(len(args) - 1) if args[i].startswith("--")}
    if "--week" not in given:
        return "ERROR run needs --week N"
    if flag not in given:
        return f"ERROR run needs {flag}"
    if given[flag] != value:
        return f"ERROR {flag}: not a current value. See: settings"
    if not state["ready"]:
        return "ERROR not ready. See: status"
    state["result"] = given["--week"]
    return "done"


def serve() -> int:
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            query = parse_qs(urlparse(self.path).query)
            body = reply_to(query["job"][0], [a for a in query.get("args", [""])[0].split("\n") if a]).encode()
            self.send_response(200)
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_):
            pass
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server.server_port


def workspace(base: Path, job, label: str, port: int) -> Path:
    folder = base / f"{job[0]}-{label}"
    folder.mkdir()
    STATE[folder.name] = {"job": job, "calls": [], "ready": False, "result": None}
    (folder / f"{job[0]}.py").write_text(TOOL.format(key=folder.name, port=port), encoding="utf-8")
    return folder


async def compare(args, out, jobs, flags, real, guarded, chat, rates, data) -> None:
    """The same finished jobs written up by each model in turn, then each model's cards used by the same later chats."""
    import copy
    import sqlite3
    from core import host_features, model_prices
    from services import know_how, know_how_learner as learner
    owner, out["writers"] = "local", {}
    batch, learner.BATCH, learner.DEBOUNCE = learner.BATCH, 10_000, 3600       # collect only: nothing is written yet
    with patch.object(host_features, "enabled", side_effect=lambda n: flags[n] if n in flags else real(n)):
        await asyncio.gather(*(guarded(job, "teach", 10, False) for job in jobs))
        for timer in learner._TIMERS.values():
            timer.cancel()
        learner.BATCH = batch
        seen = copy.deepcopy(dict(learner._PENDING))
        out["observed"] = sum(len(rows) for rows in seen.values())
        flags["know_how_learner"] = False
        flags["know_how_lookup"] = False
        await asyncio.gather(*(guarded(job, f"off-{week}", week, False) for job in jobs for week in args.weeks))
        for model in args.writers.split(","):
            with know_how._db() as conn:
                conn.execute("DELETE FROM cards_fts")
                conn.execute("DELETE FROM cards")
            learner._PENDING.clear()
            learner._PENDING.update(copy.deepcopy(seen))
            learner.engine = lambda model=model: {"endpoint": chat, "model": model, "helper": True}
            flags["know_how_learner"] = True
            started = time.monotonic()
            await learner.flush()
            took = round(time.monotonic() - started, 1)
            flags["know_how_learner"] = False
            learner._PENDING.clear()
            for card in know_how.list_cards(owner, "waiting"):      # the person approving, on this made-up store
                know_how.approve(owner, card["id"])
            price = model_prices.LIST_PRICES.get(model) or model_prices.LIST_PRICES[model.replace("5-6", "5-5")]
            with sqlite3.connect(data / "data" / "sessions.db") as db:
                calls, fresh, output = db.execute("SELECT count(*), sum(input_tokens), sum(output_tokens) FROM runs WHERE purpose='learning' AND model=?",
                                                  (model,)).fetchone()
            out["writers"][model] = {"seconds": took, "calls": calls, "input_tokens": fresh, "output_tokens": output,
                                     "usd": round(((fresh or 0) * price["input"] + (output or 0) * price["output"]) / 1e6, 4),
                                     "cards": know_how.list_cards(owner)}
            print(model, {k: v for k, v in out["writers"][model].items() if k != "cards"}, "cards", len(out["writers"][model]["cards"]), flush=True)
            flags["know_how_lookup"] = True
            await asyncio.gather(*(guarded(job, f"{model}-{week}", week, True) for job in jobs for week in args.weeks))
            flags["know_how_lookup"] = False


async def main(args) -> dict:
    data = Path(tempfile.mkdtemp(prefix="kairos-know-how-live-"))
    os.environ["JARVIS_DATA_DIR"] = str(data / "data")
    os.environ["JARVIS_VAULT_DIR"] = str(data / "vault")
    (data / "vault").mkdir()
    from core import accounts, host_features, model_endpoints, settings as settings_store
    from core import session_manager_store as store
    from core.session_manager import session_manager
    from core import model_prices, permissions
    from services import chat_live, know_how, know_how_learner, know_how_lookup, standing_rules

    chat = model_endpoints.create_endpoint("Live", kind="claude_cli", model=args.model)
    if args.helper.startswith("claude-"):          # the signed-in Claude writes the cards, not a local model
        know_how_learner.engine = lambda: {"endpoint": chat, "model": args.helper, "helper": True}
    helper = model_endpoints.create_endpoint("Helper", "http://127.0.0.1:11434/v1", args.helper, kind="local", num_ctx=16384)
    settings_store.update_settings(helper_endpoint_id=helper["id"])
    flags = {"know_how": True, "know_how_lookup": True, "know_how_learner": True}
    real = host_features.enabled
    # Sonnet 5.6 is not in the price list yet: Sonnet 5.5's prices stand in for it.
    rates = model_prices.LIST_PRICES.get(args.model) or model_prices.LIST_PRICES["claude-sonnet-5-5"]
    port = serve()
    spent = {"usd": 0.0}
    out = {"model": args.model, "helper": args.helper, "stop_usd": args.stop_usd, "runs": [], "cards": [], "stopped": None}

    async def turn(job, label, week, lookup) -> None:
        folder = workspace(data, job, label, port)
        session = session_manager.create_session(f"{job[0]} {label}", owner_user="local")
        sid = session["id"]
        session_manager.set_model_endpoint(sid, chat["id"])
        session_manager.set_permission_mode(sid, "auto")
        session_manager.set_workspace(sid, str(folder))
        owner = standing_rules.owner_for_session(sid)
        if not know_how.on(owner):
            know_how.set_settings(owner, turned_on=True)
        prompt = f"Please {job[1]} for week {week}. The tool for it is {job[0]}.py in this folder; run it with python."
        shown = know_how_lookup.block(owner, prompt, session_id=None) if lookup else ""
        started = time.monotonic()
        begun = chat_live.start(sid, prompt, [], True, "", [], user="local")
        declined = 0
        while not (settled := await chat_live.wait_settled(sid, begun["turn_id"], timeout=1)) and time.monotonic() - started < 300:
            asked = (chat_live._runs.get(sid) or {}).get("permission")
            if asked:                 # nobody is at the keyboard: every question is answered no
                declined += bool(permissions.answer(asked["id"], "reject", "local"))
        seconds = round(time.monotonic() - started, 1)
        if not settled:
            chat_live.stop(sid)
        run = (store.list_runs(sid, limit=1) or [{}])[0]
        read, write = run.get("cache_read_tokens") or 0, run.get("cache_write_tokens") or 0
        fresh = max((run.get("input_tokens") or 0) - read - write, 0)
        usd = (fresh * rates["input"] + read * rates["cache_read"] + write * rates["cache_write"]
               + (run.get("output_tokens") or 0) * rates["output"]) / 1e6
        spent["usd"] += usd
        state = STATE[folder.name]
        calls = state["calls"]
        last = (session_manager.get_session(sid)["messages"] or [{}])[-1]
        row = {"job": job[0], "label": label, "lookup": lookup, "ok": state["result"] == str(week), "seconds": seconds,
               "tool_tries": len(calls), "calls": calls, "card_chars": len(shown), "outcome": run.get("outcome"),
               "cost_usd": round(usd, 4), "declined": declined, "input_tokens": run.get("input_tokens"), "cache_read_tokens": run.get("cache_read_tokens"),
               "output_tokens": run.get("output_tokens"), "reply": str(last.get("content") or "")[:500]}
        out["runs"].append(row)
        print({k: row[k] for k in ("job", "label", "ok", "tool_tries", "seconds", "card_chars", "cost_usd", "outcome")},
              f"spent={spent['usd']:.3f}", flush=True)

    gate = asyncio.Semaphore(args.together)

    async def guarded(*plan) -> None:
        async with gate:
            unfinished = [r for r in out["runs"][-2:] if r["outcome"] != "finished"]
            out["stopped"] = out["stopped"] or ("cost passed the stop" if spent["usd"] > args.stop_usd else
                                                "two runs in a row failed" if len(unfinished) == 2 else None)
            if not out["stopped"]:
                await turn(*plan)

    jobs = JOBS[args.first:args.first + args.tasks]
    owner = "local"
    if args.writers:
        await compare(args, out, jobs, flags, real, guarded, chat, rates, data)
        out["spent_usd"] = round(spent["usd"] + sum(w["usd"] for w in out["writers"].values()), 4)
        return out
    with patch.object(host_features, "enabled", side_effect=lambda n: flags[n] if n in flags else real(n)):
        flags["know_how_learner"] = True
        await asyncio.gather(*(guarded(job, "teach", 10, False) for job in jobs))
        started = time.monotonic()
        out["cards_written"] = await know_how_learner.flush()
        while know_how.calls_today(owner) and any(not t.done() for t in asyncio.all_tasks()
                                                  if "know_how_learner" in t.get_coro().cr_code.co_filename) and time.monotonic() - started < 300:
            await asyncio.sleep(1)                 # a batch the turns themselves started may still be writing
        await know_how_learner.flush()
        out["waited_for_approval"] = 0
        for card in know_how.list_cards(owner, "waiting"):      # the person approving, on this made-up store
            know_how.approve(owner, card["id"])
            out["waited_for_approval"] += 1
        out["learning_seconds"] = round(time.monotonic() - started, 1)
        out["cards"] = know_how.list_cards(owner)
        flags["know_how_learner"] = False
        # Chats run side by side, so lookup is switched between batches: half the jobs have it on first, half off first.
        half = len(jobs) // 2
        for batch, lookup in ((jobs[:half], True), (jobs, False), (jobs[half:], True)):
            flags["know_how_lookup"] = lookup
            await asyncio.gather(*(guarded(job, "on" if lookup else "off", 12 if lookup else 11, lookup) for job in batch))
    out["spent_usd"] = round(spent["usd"], 4)
    for label in ("teach", "off", "on"):
        rows = [r for r in out["runs"] if r["label"] == label]
        if rows:
            out[label] = {"runs": len(rows), "ok": sum(r["ok"] for r in rows)} | {
                f"mean_{k}": round(sum(r[k] or 0 for r in rows) / len(rows), 4)
                for k in ("tool_tries", "seconds", "cost_usd", "input_tokens", "output_tokens", "card_chars")}
    return out


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--send", action="store_true", help="make the real model calls; needs David's yes")
    parser.add_argument("--tasks", type=int, default=10)
    parser.add_argument("--first", type=int, default=0, help="skip this many jobs")
    parser.add_argument("--together", type=int, default=4, help="chats at once")
    parser.add_argument("--model", default="claude-sonnet-5-6")
    parser.add_argument("--helper", default="swift-qwen-gpu:latest", help="what writes the cards: a local Ollama model, or a claude- model on the sign-in")
    parser.add_argument("--stop-usd", type=float, default=5.0)
    parser.add_argument("--out", required=True)
    parser.add_argument("--writers", default="", help="compare these claude- models as card writers on the same finished jobs")
    parser.add_argument("--weeks", type=int, nargs="+", default=[11, 12], help="with --writers: the weeks the later chats do")
    options = parser.parse_args()
    if not options.send:
        sys.exit("This makes real model calls. Add --send, and only after David's yes.")
    report = asyncio.run(main(options))
    Path(options.out).write_text(json.dumps(report, indent=1), encoding="utf-8")
    print(json.dumps({k: report.get(k) for k in ("teach", "off", "on", "observed", "spent_usd", "stopped", "waited_for_approval", "learning_seconds")}, indent=1))
    os._exit(0)
