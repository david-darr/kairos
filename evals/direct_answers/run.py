"""Send the 30 paired prompts to a real model with Kairos's own reply guidance, then score the replies.

Prepared for 2.4.0 Chat section 1 and not run in tests: a real run makes paid model calls. With no --send it is a
dry run that prints what it would send and calls nothing.

    python evals/direct_answers/run.py                                   # dry run: the requests, no calls
    python evals/direct_answers/run.py --send --provider claude --model claude-sonnet-5-5 --out evals/direct_answers/results/run1
    python evals/direct_answers/run.py --send --provider openai --base-url http://127.0.0.1:11434/v1 --model qwen2.5-coder:32b --out ...
    python evals/direct_answers/run.py --send --provider claude-cli --cli-path <claude.exe> --max-cost 2 --out ...

`claude-cli` sends each prompt through a signed-in Claude Code (`claude -p`, the system text replacing its own, no
tools, no MCP, no settings, no saved session), so a run bills that account. Each call's reported cost is added up,
and the run stops once the total passes --max-cost; what was sent by then is kept and scored.

    python evals/direct_answers/run.py --send --provider codex-cli --model gpt-6.3-astra --price-in 2.5 --price-cached 0.25 --price-out 15 --max-cost 4 --out ...

`codex-cli` sends each prompt through a signed-in Codex (`codex exec`, the system text in place of its own instructions,
read-only sandbox, no user config, no saved session), so a run uses that sign-in. Codex reports tokens, not dollars:
each call's cost is its tokens at --price-in / --price-cached / --price-out (USD per million tokens), and the same
--max-cost stop applies. Both CLI routes drop ANTHROPIC_API_KEY, OPENAI_API_KEY and CODEX_API_KEY from the
environment, so a key can never be used.

Two arms per run, the same prompts and system text except for one thing: `baseline` has the reply style as it
ships with host feature direct_answers off, `direct_answers` has it on (core/system_prompt.py
DIRECT_ANSWER_RULES). The Claude key comes from ANTHROPIC_API_KEY, an OpenAI-compatible key from
OPENAI_API_KEY (a local model needs none). Replies go to --out/replies.json and the scorecard to
--out/scorecard.json (evals/**/results/ is git-ignored).
"""
from __future__ import annotations

import argparse
import json
import shutil
import os
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT))
# Importing Kairos must never read or write the real data folder.
os.environ.setdefault("JARVIS_DATA_DIR", tempfile.mkdtemp(prefix="direct-answers-eval-"))

from evals.direct_answers import score  # noqa: E402

ARMS = ("baseline", "direct_answers")


def system_text(arm: str) -> str:
    """The system prompt an ordinary chat gets with direct replies, with direct_answers off or on."""
    from core import host_features, system_prompt
    real = host_features.enabled
    with patch.object(host_features, "enabled",
                      lambda name: (arm == "direct_answers") if name == "direct_answers" else real(name)):
        return system_prompt.for_external(reply_style=True)


def user_text(case: dict) -> str:
    if not case.get("context"):
        return case["prompt"]
    return f"{case['prompt']}\n\n[What you know from your tools: {case['context']}]"


def requests_for(data: dict, provider: str, model: str, max_tokens: int = 1200) -> dict[str, list[dict]]:
    """{arm: [request body per case]}, built without any network call."""
    out: dict[str, list[dict]] = {}
    for arm in ARMS:
        system = system_text(arm)
        bodies = []
        for case in data["cases"]:
            message = {"role": "user", "content": user_text(case)}
            if provider in ("claude", "claude-cli", "codex-cli"):
                bodies.append({"model": model, "max_tokens": max_tokens, "system": system, "messages": [message]})
            else:
                bodies.append({"model": model, "max_tokens": max_tokens,
                               "messages": [{"role": "system", "content": system}, message]})
        out[arm] = bodies
    return out


def _post(url: str, body: dict, headers: dict) -> dict:
    request = urllib.request.Request(url, json.dumps(body).encode("utf-8"),
                                     {"content-type": "application/json", **headers})
    with urllib.request.urlopen(request, timeout=180) as response:  # noqa: S310 (a URL the person passed)
        return json.loads(response.read().decode("utf-8"))


class CostCap(RuntimeError):
    pass


KEYS = ("ANTHROPIC_API_KEY", "OPENAI_API_KEY", "CODEX_API_KEY")


def keyless_env() -> dict[str, str]:
    """The environment without any API key: a CLI route uses its sign-in, never a key."""
    return {k: v for k, v in os.environ.items() if k.upper() not in KEYS}


def codex_command(body: dict, cli_path: str, reply_file: str, instructions_file: str) -> list[str]:
    # The system text, written to instructions_file, replaces Codex's own instructions (model_instructions_file;
    # a JSON string is a valid TOML basic string, so the Windows path survives).
    return [cli_path, "exec", "--json", "--ephemeral", "--ignore-user-config", "--skip-git-repo-check",
            "--sandbox", "read-only", "--model", body["model"],
            "-c", f"model_instructions_file={json.dumps(instructions_file)}", "-o", reply_file, "-"]


def codex_cost(usage: dict, prices: tuple[float, float, float]) -> float:
    """Codex's token counts at the given prices (USD per million: input, cached input, output)."""
    price_in, price_cached, price_out = prices
    cached = usage.get("cached_input_tokens", 0)
    fresh = max(0, usage.get("input_tokens", 0) - cached)
    return (fresh * price_in + cached * price_cached + usage.get("output_tokens", 0) * price_out) / 1_000_000


def send_codex(body: dict, cli_path: str, prices: tuple[float, float, float]) -> tuple[str, float, dict]:
    """One prompt through `codex exec`: (reply text, its cost at the given prices, its token counts)."""
    with tempfile.TemporaryDirectory(prefix="direct-answers-codex-") as folder:
        reply_file, instructions_file = os.path.join(folder, "reply.txt"), os.path.join(folder, "instructions.md")
        Path(instructions_file).write_text(body["system"], encoding="utf-8")
        done = subprocess.run(codex_command(body, cli_path, reply_file, instructions_file), input=body["messages"][0]["content"],
                              capture_output=True, text=True, encoding="utf-8", timeout=300, env=keyless_env(),
                              cwd=folder)
        usage: dict = {}
        for line in done.stdout.splitlines():
            try:
                event = json.loads(line)
            except ValueError:
                continue
            if event.get("type") == "turn.completed":
                for key, value in (event.get("usage") or {}).items():
                    usage[key] = usage.get(key, 0) + int(value or 0)
            elif event.get("type") in ("turn.failed", "error"):
                raise RuntimeError(f"codex exec failed: {event}")
        if done.returncode:
            raise RuntimeError(f"codex exec exited {done.returncode}: {done.stderr[-500:]}")
        text = Path(reply_file).read_text(encoding="utf-8") if os.path.exists(reply_file) else ""
    return text.strip(), codex_cost(usage, prices), usage


def send_cli(body: dict, cli_path: str) -> tuple[str, float]:
    """One prompt through `claude -p`: (reply text, the cost Claude Code reports for it)."""
    env = keyless_env()   # the signed-in account, never a key
    done = subprocess.run([cli_path, "-p", "--output-format", "json", "--model", body["model"],
                           "--system-prompt", body["system"], "--tools", "", "--strict-mcp-config",
                           "--setting-sources", "", "--no-session-persistence"],
                          input=body["messages"][0]["content"], capture_output=True, text=True, encoding="utf-8",
                          timeout=300, env=env, cwd=tempfile.gettempdir())
    reply = json.loads(done.stdout)
    if reply.get("is_error"):
        raise RuntimeError(f"claude -p failed: {reply.get('result')}")
    return reply.get("result") or "", float(reply.get("total_cost_usd") or 0)


def send(body: dict, provider: str, base_url: str) -> str:
    if provider == "claude":
        reply = _post(base_url.rstrip("/") + "/v1/messages", body,
                      {"x-api-key": os.environ["ANTHROPIC_API_KEY"], "anthropic-version": "2023-06-01"})
        return "".join(part.get("text", "") for part in reply.get("content", []) if part.get("type") == "text")
    key = os.environ.get("OPENAI_API_KEY", "")
    reply = _post(base_url.rstrip("/") + "/chat/completions", body,
                  {"authorization": f"Bearer {key}"} if key else {})
    return reply["choices"][0]["message"]["content"] or ""


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--provider", choices=("claude", "openai", "claude-cli", "codex-cli"), default="claude")
    ap.add_argument("--cli-path", help="the claude or codex executable (codex-cli: default the codex on PATH)")
    ap.add_argument("--price-in", type=float, help="codex-cli: USD per million input tokens")
    ap.add_argument("--price-cached", type=float, help="codex-cli: USD per million cached input tokens")
    ap.add_argument("--price-out", type=float, help="codex-cli: USD per million output tokens")
    ap.add_argument("--max-cost", type=float, default=None, help="claude-cli: stop once the reported cost passes this (USD)")
    ap.add_argument("--model", default="claude-sonnet-5-5")
    ap.add_argument("--base-url", default=None, help="default https://api.anthropic.com for claude")
    ap.add_argument("--send", action="store_true", help="make the real (paid) model calls; without it, a dry run")
    ap.add_argument("--out", type=Path)
    args = ap.parse_args(argv)
    data = score.load()
    plan = requests_for(data, args.provider, args.model)
    if not args.send:
        for arm, bodies in plan.items():
            print(f"{arm}: {len(bodies)} requests to {args.provider} {args.model}; system text "
                  f"{len(system_text(arm))} characters")
        print("Dry run: nothing sent. Pass --send and --out to call the model.")
        return 0
    if not args.out:
        ap.error("--send needs --out")
    base_url = args.base_url or ("https://api.anthropic.com" if args.provider == "claude" else None)
    if args.provider == "openai" and not base_url:
        ap.error("--provider openai needs --base-url")
    if args.provider == "claude-cli" and not args.cli_path:
        ap.error("--provider claude-cli needs --cli-path")
    prices = (args.price_in, args.price_cached, args.price_out)
    if args.provider == "codex-cli":
        args.cli_path = args.cli_path or shutil.which("codex")
        if not args.cli_path:
            ap.error("--provider codex-cli needs codex on PATH or --cli-path")
        if args.max_cost is not None and None in prices:
            ap.error("--max-cost with codex-cli needs --price-in, --price-cached and --price-out")
        prices = tuple(p or 0.0 for p in prices)
    args.out.mkdir(parents=True, exist_ok=True)
    replies: dict[str, dict[str, str]] = {arm: {} for arm in plan}
    costs: dict[str, dict[str, float]] = {arm: {} for arm in plan}
    tokens: dict[str, dict[str, dict]] = {arm: {} for arm in plan}
    stopped = None
    try:
        # The arms take turns case by case, so a run stopped by the cap still compares like with like.
        for index, case in enumerate(data["cases"]):
            for arm in plan:
                body = plan[arm][index]
                if args.provider == "claude-cli":
                    text, cost = send_cli(body, args.cli_path)
                    costs[arm][case["id"]] = cost
                elif args.provider == "codex-cli":
                    text, cost, used = send_codex(body, args.cli_path, prices)
                    costs[arm][case["id"]], tokens[arm][case["id"]] = cost, used
                else:
                    text = send(body, args.provider, base_url)
                replies[arm][case["id"]] = text
            total = sum(sum(c.values()) for c in costs.values())
            print(f"{case['id']}: total ${total:.4f}", flush=True)
            if args.max_cost is not None and total > args.max_cost:
                raise CostCap(f"stopped after {case['id']}: ${total:.4f} passed --max-cost ${args.max_cost:.2f}")
    except CostCap as cap:
        stopped = str(cap)
        print(stopped)
    (args.out / "replies.json").write_text(json.dumps(replies, indent=2) + "\n", encoding="utf-8")
    total = round(sum(sum(c.values()) for c in costs.values()), 6)
    (args.out / "cost.json").write_text(json.dumps({"total_usd": total, "stopped": stopped, "per_call": costs, "tokens": tokens},
                                                   indent=2) + "\n", encoding="utf-8")
    data, dropped = score.paired(data, replies)
    card = {arm: score.score_set(data, r) for arm, r in replies.items()}
    if dropped:
        print("left out (an arm only tried to call a tool):", ", ".join(dropped))
        card["left_out_tool_attempts"] = dropped
    (args.out / "scorecard.json").write_text(json.dumps(card, indent=2) + "\n", encoding="utf-8")
    for arm in replies:
        print(arm, json.dumps(card[arm]["summary"]))
    print(f"cost ${total:.4f}" + (f" ({stopped})" if stopped else ""))
    return 1 if stopped else 0


if __name__ == "__main__":
    sys.exit(main())
