"""Token §6 live paired baselines (2.4.0): the volatile resumed-bot cohort on the subscription CLIs that are signed in
on this computer (Claude Code, Codex), David's yes of 2026-12-18. Paid: every turn is a real model turn on his own
account. Nothing is sent to anyone; the bot's notebook is throwaway data in a temp folder.

One run = a new bot conversation of three turns on one route: turn 1 (new thread), the notebook index changes, turn 2
(resumed), it changes again, turn 3 (resumed). A pair = the same run with Token §2's per-section plan off
(bot_context_shadow and bot_context_delta off: a changed notebook resends every section) and on (only the changed
section goes to a resumed thread). Pairs alternate which half runs first. Per turn: Kairos-injected characters,
fresh input, cache reads and writes, output, the provider's reported cost, latency, and whether the turn completed.

    python scripts/token_baselines_live.py --route claude --pairs 30 --out results.json

Stops early (and says so in the results) when the reported cost passes --stop-usd, the input tokens pass
--stop-tokens, or two runs in a row fail (a usage limit, a sign-in problem).
"""
import argparse
import asyncio
import json
import os
import statistics
import sys
import tempfile
import time
import uuid
from pathlib import Path

ROOT = Path(os.environ.get("KAIROS_REPO") or Path(__file__).resolve().parents[1])
sys.path.insert(0, str(ROOT))

ROUTES = {"claude": ("claude_cli", "claude-haiku-5-5"), "codex": ("codex_cli", "gpt-6-luna")}
PROMPTS = ("In one short sentence: what is the first thing in your notebook index? Do not use any tools.",
           "In one short sentence: what changed in your notebook index since my last message? Do not use any tools.",
           "In one short sentence: name the newest line in your notebook index. Do not use any tools.")
TOPICS = 40


def index_text(version: int) -> str:
    lines = ["# Notebook", "", "- The person plans a launch film for the spring line; drafts live in Studio."]
    lines += [f"- Standing note {i}: the person prefers short replies, checks work in the evening, and keeps "
              f"receipts for every booking (kept since week {i})." for i in range(1, 60)]
    lines += [f"- Update {v}: the review moved to day {10 + v} of the month." for v in range(1, version + 1)]
    return "\n".join(lines) + "\n"


def topic_text(i: int) -> str:
    return (f"---\ndescription: Topic {i} about the person's project area {i}, its owners, dates and decisions\n---\n"
            f"# Topic {i}\n\nNotes about area {i}.\n")


def pct(values, q):
    values = sorted(v for v in values if v is not None)
    if not values:
        return None
    k = (len(values) - 1) * q
    lo, hi = int(k), min(int(k) + 1, len(values) - 1)
    return values[lo] + (values[hi] - values[lo]) * (k - lo)


async def main(args) -> dict:
    data = tempfile.mkdtemp(prefix="kairos-live-baseline-")
    os.environ["JARVIS_DATA_DIR"] = data
    os.environ.setdefault("JARVIS_VAULT_DIR", os.path.join(data, "vault"))
    from unittest.mock import patch
    from core import host_features, model_endpoints
    from core import session_manager_store as store
    from core import bot_message_tree as tree
    from services import bot_chat_service, bot_memory_store, bot_threads, bot_turn_context
    from services.agent_service import agent_service
    from services import chat_live, chat_service

    kind, model = ROUTES[args.route]
    from core import run_cost
    priced = run_cost.rates_for(model)

    def list_usd(fresh, read, write, output):
        """A subscription run reports no cost: the list-price equivalent from the bundled snapshot, when it has one."""
        if not priced:
            return None
        r = priced["rates"]
        return (fresh * r["input"] + read * r["cache_read"] + write * r["cache_write"] + output * r["output"]) / 1e6
    endpoint = model_endpoints.create_endpoint(f"Baseline {args.route}", kind=kind, model=model)
    owner = "local"
    measured: dict = {}
    real_prepare = bot_turn_context.prepare

    def prepare(*a, **k):
        prepared = real_prepare(*a, **k)
        measured.setdefault("injected", []).append(len(prepared.context or ""))
        return prepared

    async def idle(timeout=420.0):
        deadline = time.monotonic() + timeout
        await asyncio.sleep(0.2)
        while True:
            busy = (any(r.get("status") == "processing" or not r.get("_settled") for r in chat_live._runs.values())
                    or chat_service._busy or bot_chat_service._TASKS)
            if not busy:
                return True
            if time.monotonic() > deadline:
                return False
            await asyncio.sleep(0.25)

    async def one_run(delta_on: bool) -> dict:
        flags = {"bot_context_shadow": delta_on, "bot_context_delta": delta_on, "bot_context_insert_delta": delta_on and args.insert}
        real_enabled = host_features.enabled
        bot = agent_service.create(f"Baseline {uuid.uuid4().hex[:6]}", role="Token baseline",
                                   endpoint_id=endpoint["id"], model_override=model)
        bot_id = bot["id"]
        bot_memory_store.write_bytes(bot_id, "MEMORY.md", index_text(0).encode())
        for i in range(1, TOPICS + 1):
            bot_memory_store.write_bytes(bot_id, f"memory/area-{i}.md", topic_text(i).encode())
        session = bot_threads.create_thread(agent_service.get(bot_id), owner, "Baseline")
        sid = session["id"]
        tree.ensure(sid)
        turns = []
        with patch.object(host_features, "enabled", side_effect=lambda n: flags[n] if n in flags else real_enabled(n)), \
                patch.object(bot_turn_context, "prepare", prepare):
            for n, prompt in enumerate(PROMPTS):
                if n:
                    bot_memory_store.write_bytes(bot_id, "MEMORY.md", index_text(n).encode())
                measured.clear()
                leaf = store and __import__("core.session_manager", fromlist=["x"]).session_manager.get_session(sid)
                started = time.monotonic()
                await bot_chat_service.send(owner, sid, {"send_id": uuid.uuid4().hex, "text": prompt,
                                                         "expected_leaf_id": leaf["thread"]["active_leaf_id"]})
                settled = await idle()
                elapsed = time.monotonic() - started
                run = (store.list_runs(sid, limit=1) or [{}])[0]
                total = run.get("input_tokens") or 0
                read, write = run.get("cache_read_tokens") or 0, run.get("cache_write_tokens") or 0
                # The CLI's input count includes the cached part: fresh input is what is left.
                fresh = max(total - read - write, 0)
                turns.append({"turn": n + 1, "seconds": round(elapsed, 2), "settled": settled,
                              "injected_chars": sum(measured.get("injected", [])),
                              "status": run.get("outcome"), "input_tokens": total, "fresh_input_tokens": fresh,
                              "list_usd": list_usd(fresh, read, write, run.get("output_tokens") or 0),
                              "cache_read_tokens": run.get("cache_read_tokens"),
                              "cache_write_tokens": run.get("cache_write_tokens"),
                              "output_tokens": run.get("output_tokens"), "cost_usd": run.get("cost_usd"),
                              "cost_status": run.get("cost_status")})
        return {"delta": delta_on, "turns": turns,
                "completed": all(t["settled"] and t["status"] == "finished" for t in turns)}

    out = {"route": args.route, "kind": kind, "model": model, "pairs_planned": args.pairs,
           "estimate": {"usd": args.estimate_usd, "input_tokens": args.estimate_tokens},
           "stop": {"usd": args.stop_usd, "input_tokens": args.stop_tokens}, "runs": [], "stopped": None}
    spent_usd, spent_tokens, failures = 0.0, 0, 0
    for pair in range(args.pairs):
        order = (False, True) if pair % 2 == 0 else (True, False)
        for delta_on in order:
            run = await one_run(delta_on)
            run["pair"] = pair
            out["runs"].append(run)
            for t in run["turns"]:
                spent_usd += t["cost_usd"] if t["cost_usd"] is not None else (t["list_usd"] or 0.0)
                spent_tokens += t["input_tokens"] or 0
            failures = 0 if run["completed"] else failures + 1
            print(f"pair {pair + 1} delta={'on' if delta_on else 'off'} completed={run['completed']} "
                  f"usd={spent_usd:.4f} tokens={spent_tokens}", flush=True)
            reason = ("cost passed the stop" if args.stop_usd and spent_usd > args.stop_usd else
                      "input tokens passed the stop" if args.stop_tokens and spent_tokens > args.stop_tokens else
                      "two runs in a row failed" if failures >= 2 else None)
            if reason:
                out["stopped"] = reason
                break
        if out["stopped"]:
            break
    out["spent"] = {"usd": round(spent_usd, 6), "usd_basis": "reported, else list-price equivalent",
                    "input_tokens_all": spent_tokens}
    out["summary"] = summarize(out["runs"])
    return out


def summarize(runs: list) -> dict:
    result = {}
    for label, on in (("off", False), ("on", True)):
        rows = [r for r in runs if r["delta"] is on]
        resumed = [t for r in rows for t in r["turns"] if t["turn"] > 1]
        every = [t for r in rows for t in r["turns"]]
        cost = lambda t: t["cost_usd"] if t["cost_usd"] is not None else t.get("list_usd")
        per_run_cost = [sum(cost(t) or 0 for t in r["turns"]) for r in rows if any(cost(t) for t in r["turns"])]
        result[label] = {
            "runs": len(rows), "completed": sum(1 for r in rows if r["completed"]),
            "resumed_injected_chars_p50": pct([t["injected_chars"] for t in resumed], .5),
            "resumed_injected_chars_p95": pct([t["injected_chars"] for t in resumed], .95),
            "fresh_input_p50": pct([t.get("fresh_input_tokens", t["input_tokens"]) for t in resumed], .5),
            "input_all_p50": pct([t["input_tokens"] for t in resumed], .5),
            "cache_read_p50": pct([t["cache_read_tokens"] for t in resumed], .5),
            "cache_write_p50": pct([t["cache_write_tokens"] for t in resumed], .5),
            "output_p50": pct([t["output_tokens"] for t in every], .5),
            "latency_p50_s": pct([t["seconds"] for t in every], .5),
            "latency_p95_s": pct([t["seconds"] for t in every], .95),
            "cost_per_run_usd_p50": pct(per_run_cost, .5),
            "cost_per_run_usd_mean": statistics.mean(per_run_cost) if per_run_cost else None,
        }
    off, on = result["off"], result["on"]
    if off["resumed_injected_chars_p50"] and on["resumed_injected_chars_p50"] is not None:
        result["injected_change_p50"] = round(on["resumed_injected_chars_p50"] / off["resumed_injected_chars_p50"] - 1, 4)
    if off["latency_p95_s"] and on["latency_p95_s"]:
        result["latency_p95_change"] = round(on["latency_p95_s"] / off["latency_p95_s"] - 1, 4)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--route", choices=sorted(ROUTES), required=True)
    parser.add_argument("--pairs", type=int, default=30)
    parser.add_argument("--estimate-usd", type=float, default=0.0)
    parser.add_argument("--stop-usd", type=float, default=0.0)
    parser.add_argument("--estimate-tokens", type=int, default=0)
    parser.add_argument("--stop-tokens", type=int, default=0)
    parser.add_argument("--insert", action="store_true", help="with the delta on, send only the added lines (bot_context_insert_delta)")
    parser.add_argument("--out", required=True)
    args = parser.parse_args()
    if not os.environ.get("KAIROS_TOKEN_BASELINE_LIVE_APPROVED"):
        sys.exit("Refused: a live baseline spends provider money. Set KAIROS_TOKEN_BASELINE_LIVE_APPROVED=<date of "
                 "David's yes>.")
    result = asyncio.run(main(args))
    Path(args.out).write_text(json.dumps(result, indent=1), encoding="utf-8")
    print(json.dumps(result["summary"], indent=1))
    print("stopped:", result["stopped"], "spent:", result["spent"])
