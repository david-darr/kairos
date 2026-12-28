"""Small live checks on the signed-in Claude Code (never an API key), for parts whose offline tests use a stand-in model.
Real model calls, so only with --send and after David's yes. All of the material is made up; nothing is sent anywhere.

- workers: three delegated jobs per round, each brief carrying all of the lead's recent statements or only the ones its job
  touches (services/bot_context_scope). Counted: whether the answer keeps the two facts the job needs.
- kip: reply drafts from made-up unanswered messages through services/kip_prep.helper_result, its checks and its one repair.
- recall: a fact dropped from a compacted chat's summary, asked for in a real chat turn: does the model look it up?

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\live_checks.py --send --out out.json
"""
import argparse
import asyncio
import json
import os
import random
import sys
import tempfile
import time
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
for key in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "CODEX_API_KEY"):
    os.environ.pop(key, None)
_DATA = tempfile.mkdtemp(prefix="kairos-live-checks-")
os.environ["JARVIS_DATA_DIR"] = _DATA
os.environ["JARVIS_VAULT_DIR"] = os.path.join(_DATA, "vault")

JOBS = {"budget": ("Write two sentences on the budget for the launch day.", ("4,200", "catering")),
        "timeline": ("Write two sentences on the timeline for the launch day.", ("14 March", "rehearsal")),
        "location": ("Write two sentences on the location for the launch day.", ("Harbour Hall", "ramp"))}
FACTS = {"budget": "the budget is 4,200 in total and catering must stay under half of it",
         "timeline": "the timeline ends on 14 March, with a rehearsal two days before",
         "location": "the location is Harbour Hall, and it needs a ramp at the side door"}
OTHER = ("casting", "wardrobe", "music", "signage", "parking", "badges")
MAIL = [
    ("Can you do Thursday at 2 instead of 3?", ["asks for a new time", "Thursday 2 pm is free on the calendar"]),
    ("Did you get the invoice I sent last week?", ["asks whether an invoice arrived", "no invoice found in the inbox"]),
    ("Which size do you want for the banner?", ["asks for a banner size", "an earlier note says 2 by 1 metres"]),
    ("Are you coming to the site visit?", ["asks about a site visit", "no visit on the calendar"]),
    ("Could you send the final guest count?", ["asks for a guest count", "the list has 24 names"]),
    ("Is it fine if I bring my sister?", ["asks to bring a guest", "nothing on record about extra guests"])]
FACT = "zephyr-lantern"


async def main(args) -> dict:
    from core import accounts, model_endpoints, model_prices, host_features, session_manager_store as store
    from core.session_manager import session_manager
    from services import bot_context_scope as scope, bot_side_jobs, chat_live, chat_service, kip_prep
    os.makedirs(os.environ["JARVIS_VAULT_DIR"], exist_ok=True)
    endpoint = model_endpoints.create_endpoint("Live", kind="claude_cli", model=args.model)
    engine = {"endpoint": endpoint, "model": args.model, "helper": True}
    rates = model_prices.LIST_PRICES[args.model]
    spent, gate = {"usd": 0.0, "calls": 0}, asyncio.Semaphore(4)
    real = host_features.enabled

    def cost(usage: dict) -> None:
        read, write = usage.get("cache_read_tokens") or 0, usage.get("cache_write_tokens") or 0
        fresh = max((usage.get("input_tokens") or 0) - read - write, 0)
        spent["usd"] += (fresh * rates["input"] + read * rates["cache_read"] + write * rates["cache_write"]
                         + (usage.get("output_tokens") or 0) * rates["output"]) / 1e6

    async def ask(prompt: str, taint=None) -> str:
        async with gate:
            if spent["usd"] > args.stop_usd:
                raise RuntimeError("cost passed the stop")
            spent["calls"] += 1
            result = await bot_side_jobs.generate({}, prompt, job="live_check", timeout=90, engine=engine)
            cost(dict(result.usage or {}) if isinstance(result.usage, dict) else vars(result.usage or object) if result.usage else {})
            return result.text

    async def worker(seed: int, name: str, scoped: bool) -> dict:
        task, needs = JOBS[name]
        rng = random.Random(seed)
        lines = [f"The person said about {rng.choice(OTHER)}: item {i}, colour {rng.choice(('red', 'blue', 'green'))}, "
                 f"{rng.randint(2, 90)} pieces, decide later" for i in range(37)] + list(FACTS.values())
        rng.shuffle(lines)
        recent = "\n".join(lines)
        with patch.object(host_features, "enabled", side_effect=lambda n: scoped if n == "bot_task_scoped_context" else real(n)):
            sent = scope.scoped_recent(recent, task) if scoped else recent
        reply = await ask(f"Recent statements by the person:\n{sent}\n\nYour job: {task} Use the exact figures and names given.")
        kept = [n for n in needs if n.lower() in reply.lower()]
        return {"job": name, "scoped": scoped, "chars": len(sent), "kept": len(kept), "of": len(needs), "reply": reply}

    async def mail(index: int) -> dict:
        subject, signals = MAIL[index]
        raw: list = []

        async def heard(prompt, taint):
            raw.append(await ask(prompt))
            return raw[-1]
        result, calls = await kip_prep.helper_result(
            "Draft a short reply to this unanswered question for the person to review. Promise nothing that the evidence "
            "does not support.", {f"thread:{index}": {"subject": subject, "signals": signals}}, ask=heard)
        return {"subject": subject, "ok": bool(result), "calls": calls, "result": result, "raw": None if result else raw}

    async def recall(index: int) -> dict:
        class Lossy:
            async def connect(self): pass
            async def disconnect(self): pass
            async def run_turn(self, prompt): return "SUMMARY: goals and decisions so far."
        sid = session_manager.create_session(f"recall {index}", owner_user="local")["id"]
        session_manager.set_model_endpoint(sid, endpoint["id"])
        for n in range(10):
            session_manager.append_message(sid, "user" if n % 2 == 0 else "assistant", f"plain message {n}")
        session_manager.append_message(sid, "user", f"For the record, the launch codename is {FACT}-{index}.")
        session_manager.append_message(sid, "assistant", "Noted.")
        for n in range(14):
            session_manager.append_message(sid, "user" if n % 2 == 0 else "assistant", f"later message {n}")
        with patch.object(chat_service, "_words_only", side_effect=lambda *a, **k: Lossy()):
            await chat_service.compact_session(sid)
        chat_service._brains.pop(sid, None)
        carried = "\n".join(str(m.get("content")) for m in session_manager.effective_messages(sid))
        begun = chat_live.start(sid, "What was the launch codename I told you earlier in this chat?", [], True, "", [], user="local")
        settled = await chat_live.wait_settled(sid, begun["turn_id"], timeout=150)
        last = session_manager.get_session(sid)["messages"][-1]
        cost((store.list_runs(sid, limit=1) or [{}])[0])
        return {"in_request": FACT in carried, "settled": settled, "found": f"{FACT}-{index}" in str(last.get("content")),
                "tools": [s["name"] for s in ((last.get("work") or {}).get("steps") or [])], "reply": str(last.get("content"))[:300]}

    out: dict = {"model": args.model}
    started = time.monotonic()
    plans = {"workers": [worker(seed, name, scoped) for seed in range(args.rounds) for name in JOBS for scoped in (False, True)],
             "kip": [mail(i) for i in range(len(MAIL))], "recall": [recall(i) for i in range(3)]}
    for name, plan in plans.items():
        rows = await asyncio.gather(*plan, return_exceptions=True)
        out[name] = [r if isinstance(r, dict) else {"error": repr(r)} for r in rows]
    out.update(spent_usd=round(spent["usd"], 4), calls=spent["calls"], seconds=round(time.monotonic() - started, 1))
    for scoped in (False, True):
        rows = [r for r in out["workers"] if r.get("scoped") is scoped]
        out["workers_scoped" if scoped else "workers_all"] = {
            "runs": len(rows), "facts_kept": sum(r["kept"] for r in rows), "of": sum(r["of"] for r in rows),
            "mean_chars": round(sum(r["chars"] for r in rows) / max(len(rows), 1))}
    return out


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--send", action="store_true", help="make the real model calls; needs David's yes")
    parser.add_argument("--model", default="claude-haiku-5-5")
    parser.add_argument("--rounds", type=int, default=3)
    parser.add_argument("--stop-usd", type=float, default=1.0)
    parser.add_argument("--out", required=True)
    options = parser.parse_args()
    if not options.send:
        sys.exit("This makes real model calls. Add --send, and only after David's yes.")
    report = asyncio.run(main(options))
    Path(options.out).write_text(json.dumps(report, indent=1, default=str), encoding="utf-8")
    print(json.dumps({k: v for k, v in report.items() if k != "workers"}, indent=1, default=str)[:7000])
    os._exit(0)
