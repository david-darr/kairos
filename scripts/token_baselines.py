"""Token §6 baselines (2.4.0): synthetic workloads replayed offline, each run paired with the 2.4.0 token features
off and on, so a percentile gain is claimed only from paired runs.

Offline (the default) sends nothing anywhere: every request an API chat would send is captured at
core.providers.openai_compatible._post_chat and answered by a script, each run's noise (the
size of the synthetic tool results) comes from a seeded generator, so a run is reproducible; the scheduled-check
workload runs on a frozen fixture clock. Sizes are characters;
tokens are ESTIMATED as characters / 4 (no tokenizer bundled): compare ratios, not absolutes. Fields a workload cannot
measure offline are listed as unavailable, never guessed.

Workloads replayed here:
- simple: questions and answers, no tools.
- tool_heavy: each turn reads the same whole document again (the re-read Token §3 answers with a pointer).
- churn: each turn reads a different file of a 284-file synthetic tree (nothing repeats: the features must not help
  or cost anything here; a cheap-case regression check).
- scheduled_check: one routine's checks run every quarter hour; its source changes twice a day (Token §2 skips the
  unchanged rounds before any model call).
- long_visual_edit, resumed_cli_bot, three_worker_task: replayed offline through the real policy code (screenshot
  skip, per-section insert deltas, task-scoped recall). They show what Kairos sends; provider cache, latency and answer
  quality still need a real CLI or provider run (NOT_OFFLINE).

Paid runs are prepared, never started here: `--live --plan` prints what a live baseline would run and costs nothing;
`--live` without David's recorded yes refuses (exit 3).

Run: .venv/Scripts/python.exe -B -X utf8 scripts/token_baselines.py [--pairs 30] [--json out.json]
"""
from __future__ import annotations

import argparse
import asyncio
import copy
import json
import os
import random
import statistics
import sys
import tempfile
import time
from pathlib import Path
from unittest.mock import patch

fixture = tempfile.TemporaryDirectory(prefix="kairos-token-baselines-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = fixture.name
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

FEATURES = ("result_reuse", "stable_prefix_watch", "scheduled_check_skip")
WINDOW = 131072
ENDPOINT = {"id": "api", "kind": "api", "model": "baseline-model", "name": "Baseline", "num_ctx": WINDOW}
FROZEN = 1_800_000_000.0          # the fixture clock: 2027-01-15, no run depends on today
TURNS = 12
CHURN_FILES = 284
DOCUMENT = "core/AGENTS.md"       # a real whole document the re-read workload reads again each turn
LIVE_OK = "KAIROS_TOKEN_BASELINE_LIVE_APPROVED"   # set only after David's yes, with the date of it
LIVE_PLAN = {
    "cohorts": ["simple", "tool_heavy", "churn", "long_visual_edit", "resumed_cli_bot", "api_bot", "scheduled_check",
                "three_worker_task"],
    "pairs_per_cohort": 30, "routes": ["claude_cli", "codex_cli", "api"],
    "logs": ["completed tasks", "fresh input", "cache writes", "cache reads", "output", "call count", "reopens",
             "summary overhead", "latency", "unavailable fields"],
    "compare": "p50 and p95 by route and workload, never averaged across routes",
    "goals_pending_review": {"tool_heavy_median_fresh_input": "-20%", "resumed_bot_injected_text": "-50%",
                             "p95_latency": "no more than +5%", "outcomes": "unchanged"},
}
NOT_OFFLINE = {"long_visual_edit": "a real design or Studio model turn with pictures",
               "resumed_cli_bot": "a resumed Claude or Codex CLI thread (its cache reads come from the CLI)",
               "three_worker_task": "three delegated bot runs on real brains"}


def size(value) -> int:
    return len(json.dumps(value, ensure_ascii=False))


def flags(on: bool):
    from core import host_features
    real = host_features.enabled
    return patch.object(host_features, "enabled", side_effect=lambda name: (name in FEATURES) if on and name in FEATURES
                        else (False if name in FEATURES else real(name)))


def percentile(values, q):
    values = sorted(values)
    if not values:
        return None
    if len(values) == 1:
        return values[0]
    at = (len(values) - 1) * q
    low = int(at)
    high = min(low + 1, len(values) - 1)
    return values[low] + (values[high] - values[low]) * (at - low)


# -- chat workloads (API chat, scripted provider) -------------------------------------------------------------------

def _churn_tree(base: Path, rng: random.Random) -> list[str]:
    names = []
    for i in range(CHURN_FILES):
        path = base / f"churn/file_{i:03d}.md"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(f"# File {i}\n" + "Synthetic churn line.\n" * rng.randint(30, 90), encoding="utf-8")
        names.append(str(path))
    return names


async def _chat(workload: str, on: bool, seed: int) -> dict:
    from core import result_reuse, prefix_watch, tool_registry
    from core.session_manager import session_manager
    from services import chat_service
    rng = random.Random(seed)
    result_reuse.reset()
    prefix_watch.reset()
    chat_service._brains.clear()
    chat_service._busy.clear()
    sid = session_manager.create_session(f"baseline {workload}")["id"]
    bodies, replies, tool_sizes = [], [], []
    churn = _churn_tree(Path(fixture.name) / f"tree-{seed}", rng) if workload == "churn" else []
    turn_reads: list[tuple[str, dict]] = []

    async def fake_post(client, base_url, api_key, body):
        captured = copy.deepcopy(body)
        bodies.append(captured)
        reply = replies.pop(0)
        return {"choices": [{"message": reply}],
                "usage": {"prompt_tokens": size(captured) // 4, "completion_tokens": size(reply) // 4}}

    async def execute(brain, name, args):
        if name == "read_repo_file":
            text = await tool_registry.call(name, args, brain._context(), tool_registry.OPENAI)
        else:
            text = Path(args["path"]).read_text(encoding="utf-8")
            if on:
                from core import result_reuse as reuse
                if reuse.applies("read_document", brain._context()):
                    text = reuse.after_read("read_document", args, brain._context(), text)
        text = text.text if hasattr(text, "text") else str(text)
        tool_sizes.append(len(text))
        return text

    started = time.perf_counter()
    with flags(on), patch.object(chat_service, "_resolve_endpoint", side_effect=lambda s: ENDPOINT), \
            patch("core.model_endpoints.resolve_runtime", return_value=("http://offline", "baseline-model", None, WINDOW)), \
            patch("core.external_brain.ExternalBrain._execute_tool", new=lambda self, n, a: execute(self, n, a)), \
            patch("core.providers.openai_compatible._post_chat", new=fake_post):
        for n in range(1, TURNS + 1):
            if workload == "tool_heavy":
                turn_reads = [("read_repo_file", {"path": DOCUMENT})]
            elif workload == "churn":
                turn_reads = [("read_document", {"path": churn[(n * 7 + seed) % len(churn)]})]
            else:
                turn_reads = []
            for i, (name, args) in enumerate(turn_reads):
                replies.append({"role": "assistant", "content": None, "tool_calls": [{
                    "id": f"c{n}-{i}", "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}]})
            replies.append({"role": "assistant", "content": f"Answer {n}. " + "Detail. " * rng.randint(8, 24)})
            await chat_service.send_message(sid, f"Question {n}: what changed in part {n}?")
    elapsed = time.perf_counter() - started
    stats = prefix_watch.stats(sid) if on else None
    return {"requests": len(bodies), "input_chars": sum(size(b) for b in bodies),
            "first_request_chars": size(bodies[0]) if bodies else 0, "tool_result_chars": sum(tool_sizes),
            "output_chars": sum(size(b["messages"][-1]) for b in bodies[1:]), "seconds": elapsed,
            "completed": len([b for b in bodies]) >= TURNS, "prefix": stats}


# -- scheduled check (Token §2: the unchanged round is skipped before the model) ------------------------------------

def _scheduled(on: bool, seed: int) -> dict:
    """The routine engine's own rule (core/bot_routine_checks.run_checks): a check that reports something each round,
    whose source changes only twice in a day. Off, every round wakes the model; on, only a new revision does."""
    from core import bot_routine_checks as checks
    rng = random.Random(seed)
    rounds = 96                                     # one day of quarter-hour checks
    changes = set(rng.sample(range(1, rounds), 2))
    kind = sorted(checks.CHECK_KINDS)[0]
    revision = {"value": 1}

    def check(ctx):
        return checks.CheckResult(changed=True, summary="2 items waiting", data={"revision": revision["value"]})
    state, model_calls, prompt_chars = {}, 0, 0
    with patch.dict(checks._checks, {kind: check}), patch.object(checks, "_BOOT", 0.0):
        for i in range(rounds):
            if i in changes:
                revision["value"] += 1
            now = FROZEN + i * 900
            round_ = asyncio.run(checks.run_checks("baseline", "bot", None, [kind], state, now=now,
                                                   skip_unchanged=on))
            state = round_.state
            if round_.changed:
                model_calls += 1
                prompt_chars += 1200 + rng.randint(0, 200)
                state = checks.checkpoint(state, round_.revisions)
    return {"requests": model_calls, "input_chars": prompt_chars, "first_request_chars": 1200, "tool_result_chars": 0,
            "output_chars": model_calls * 300, "seconds": 0.0, "completed": True, "prefix": None}



# -- the three workloads that used to need a live run, replayed through the real policy code (audit row 28) -----------
# Each calls the function the product calls, with the host feature patched on or off, over a seeded fixture. They show
# what the policy does to what Kairos itself sends; they say nothing about provider cache, latency or answer quality
# (needs a live run: scripts/token_baselines_live.py).

def _long_visual_edit(on: bool, seed: int) -> dict:
    """Twenty computer batches of an edit: some point by element ref (the exact text read answers them), some by
    coordinates (the picture is kept). Counts pictures sent and their estimated tokens (core.computer, row 17)."""
    from core import computer
    from services import chat_service
    rng = random.Random(seed)
    pictures = 0
    with patch("core.host_features.enabled", side_effect=lambda n: on and n == "skip_exact_screenshots"):
        for _ in range(20):
            if rng.random() < .7:
                steps = [{"action": "click", "ref": f"r{rng.randint(1, 9)}:{rng.randint(1, 30)}"},
                         {"action": "type", "ref": "r1:2", "text": "x"}]
            else:
                steps = [{"action": "click", "x": rng.randint(1, 900), "y": rng.randint(1, 600)}]
            pictures += 0 if computer._exact_without_picture(steps) else 1
    return {"requests": 20, "input_chars": pictures * chat_service.PICTURE_TOKENS * 4, "pictures": pictures,
            "tool_result_chars": 0, "output_chars": 0, "seconds": 0.0, "completed": True, "prefix": None,
            "first_request_chars": 0}


def _resumed_cli_bot(on: bool, seed: int) -> dict:
    """Twelve turns on a resumed CLI thread; the notebook index gains one line a turn. What Kairos injects per turn
    (services/bot_context_plan: whole changed section vs only the added text, rows 9 and 29)."""
    from services import bot_context_plan as plan
    rng = random.Random(seed)
    lines = [f"- Standing note {i}: " + "x" * rng.randint(70, 110) for i in range(60)]
    head = "Your notebook index (what you have kept about the person and your work):\n"
    acked, injected = None, 0
    real = lambda: head + "\n".join(lines) + "\n"
    with patch("core.host_features.enabled", side_effect=lambda n: on and n in ("bot_context_delta", "bot_context_insert_delta")):
        for turn in range(12):
            if turn:
                lines.append(f"- Turn {turn} happened: " + "y" * rng.randint(20, 60))
            sections = [real()]
            result = plan.plan(sections, acked, thread="claude_cli", stateless=False, just_created=not turn)
            if result["mode"] == "full" or not on:
                injected += len(real())
            else:
                injected += sum(len(t) for t in plan._with_insertions(result, sections, acked))
            acked = {"thread": "claude_cli", "sections": dict(result["sections"]), "texts": dict(result.get("texts") or {})}
    return {"requests": 12, "input_chars": injected, "tool_result_chars": 0, "output_chars": 0, "seconds": 0.0,
            "completed": True, "prefix": None, "first_request_chars": 0}


def _three_worker_task(on: bool, seed: int) -> dict:
    """A lead hands a task to three workers. Each worker's brief carries the lead's recent statements: all of them
    (off) or only the lines its own subtask touches (services/bot_context_scope, row 10)."""
    from services import bot_context_scope as scope
    rng = random.Random(seed)
    subjects = ("budget", "timeline", "casting", "location", "wardrobe", "music")
    recent = "\n".join(f"The person said about {rng.choice(subjects)}: item {i} " + "z" * rng.randint(40, 90)
                       for i in range(40))
    sent = 0
    with patch("core.host_features.enabled", side_effect=lambda n: on and n == "bot_task_scoped_context"):
        for task in ("Plan the budget", "Draft the timeline", "Book the location"):
            sent += len(scope.scoped_recent(recent, task) if scope.enabled() else recent)
    return {"requests": 3, "input_chars": sent, "tool_result_chars": 0, "output_chars": 0, "seconds": 0.0,
            "completed": True, "prefix": None, "first_request_chars": 0}


OFFLINE_EXTRA = {"long_visual_edit": _long_visual_edit, "resumed_cli_bot": _resumed_cli_bot,
                 "three_worker_task": _three_worker_task}

# -- pairing and report -------------------------------------------------------------------------------------------

def run(pairs: int) -> dict:
    out = {"pairs": pairs, "estimate": "characters; tokens are estimated as characters / 4",
           "seconds": "the offline harness's own time (disk, startup), not provider latency", "workloads": {},
           "unavailable": {"fresh_vs_cached_split": "offline requests have no provider cache; reported as sizes only",
                           "billing": "withheld: no real provider usage", **{k: "needs " + v for k, v in NOT_OFFLINE.items()},
                           "offline_replays": "long_visual_edit, resumed_cli_bot and three_worker_task are replayed through "
                                              "the real policy code only: they show what Kairos sends, not provider cache, "
                                              "latency or answer quality (needs a live run)"}}
    for workload in ("simple", "tool_heavy", "churn", "scheduled_check", *OFFLINE_EXTRA):
        rows = []
        for seed in range(pairs):
            if workload == "scheduled_check":
                off, on = _scheduled(False, seed), _scheduled(True, seed)
            elif workload in OFFLINE_EXTRA:
                off, on = OFFLINE_EXTRA[workload](False, seed), OFFLINE_EXTRA[workload](True, seed)
            else:
                off, on = asyncio.run(_chat(workload, False, seed)), asyncio.run(_chat(workload, True, seed))
            rows.append((off, on))
        summary = {}
        for key in ("input_chars", "requests", "tool_result_chars", "seconds"):
            a, b = [r[0][key] for r in rows], [r[1][key] for r in rows]
            deltas = [y - x for x, y in zip(a, b)]
            summary[key] = {"off_p50": percentile(a, .5), "off_p95": percentile(a, .95),
                            "on_p50": percentile(b, .5), "on_p95": percentile(b, .95),
                            "paired_delta_p50": percentile(deltas, .5),
                            "paired_change_p50": (percentile([(y - x) / x for x, y in zip(a, b) if x], .5)
                                                  if any(a) else None)}
        summary["outcomes_unchanged"] = all(r[0]["completed"] == r[1]["completed"] for r in rows)
        summary["extra_calls"] = sum(max(0, r[1]["requests"] - r[0]["requests"]) for r in rows)
        prefixes = [r[1]["prefix"] for r in rows if r[1]["prefix"]]
        if prefixes:
            summary["prefix_breaks_p50"] = statistics.median(p.get("breaks", 0) for p in prefixes)
        out["workloads"][workload] = summary
    return out


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--pairs", type=int, default=30)
    parser.add_argument("--json")
    parser.add_argument("--live", action="store_true", help="a paid baseline on real providers (needs David's yes)")
    parser.add_argument("--plan", action="store_true", help="with --live: print the plan, run nothing")
    args = parser.parse_args(argv)
    if args.live:
        if args.plan:
            print(json.dumps(LIVE_PLAN, indent=1))
            return 0
        if not os.environ.get(LIVE_OK):
            print("Refused: a live baseline spends provider money. It runs only after David's yes "
                  f"(recorded as {LIVE_OK}=<date of the yes>). Use --live --plan to see what it would run.")
            return 3
        print("Live baselines are prepared but not built into this script yet: see LIVE_PLAN.")
        return 3
    report = run(max(1, args.pairs))
    text = json.dumps(report, indent=1, default=str)
    if args.json:
        Path(args.json).write_text(text, encoding="utf-8")
    print(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
