"""Do models still answer right when a long tool result reaches them as a digest (host features tool_result_digest and
tool_result_digest_more, core/context_results.py), and when a page it was already given is not sent again
(tool_result_range_merge)?

Ten made-up results that are too long to send whole: test and build logs, source files, connector results. For each the
model gets what Kairos would send (the plain first 16,000 characters, or the digest) and one question with a known
answer. It may read on, as in the app: `READ <offset>` answers with that page of the saved original. Counted for each
way: right answers, pages read, characters sent. The answers sit at the start, in the middle and at the end.

    .venv\\Scripts\\python.exe -B -X utf8 evals\\tool_results\\run.py                 # what would be sent, no model called
    .venv\\Scripts\\python.exe -B -X utf8 evals\\tool_results\\run.py --send --model claude-haiku-5-5 --out <file>

Real model calls, so only with --send: on the signed-in Claude, never an API key, with no tools and no files.
"""
import argparse
import asyncio
import json
import os
import re
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
for _key in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"):
    os.environ.pop(_key, None)
os.environ["ENABLE_CLAUDEAI_MCP_SERVERS"] = "false"
MAX_READS = 8
RULES = ("You asked a tool for something and its result is below. Answer the question from it in one short sentence. "
         "If what you were given does not hold the answer, reply with exactly READ <offset> and nothing else, where offset is "
         "a character position in the full result: you then get 16,000 characters from there. Never guess.")


def log(n, fails=(), last=""):
    rows = ["exit_code=" + ("1" if fails else "0"), "stdout:"]
    for i in range(n):
        rows += ([f"FAIL: test_invoice_{i} (billing.Tests)", "Traceback (most recent call last):", f'  File "billing.py", line {i}, in total',
                  "AssertionError: 118.40 != 120.00"] if i in fails else [f"test_invoice_{i} ... ok (0.0{i % 10}s)"])
    return "\n".join(rows + [last or f"Ran {n} tests in 41.2s"])


def source(n):
    rows = ["# Rates for the made-up shop", "MAX_RETRIES = 7", ""]
    for i in range(n):
        rows += [f"def rate_{i}(order):", f"    # Rate {i} of the made-up shop", f"    return order.total * {1000 + i * 3} / 10000", ""]
    return "\n".join(rows + ["def last_resort(order):", "    return order.total * 0.4242"])


def rows(n):
    return "\n".join(f"{i}. Contact {i} | city {'Bergen' if i == 512 else 'Oslo'} | plan basic | since 20{10 + i % 15}" for i in range(n))


CASES = [
    # id, tool, text, question, what a right answer holds
    ("failure-middle", "run_shell", log(1500, (740,)), "Which test failed?", "test_invoice_740"),
    ("failure-why", "run_shell", log(1500, (740,)), "What two numbers did the failing check compare?", "118.40"),
    ("all-passed", "run_shell", log(1500), "How many tests ran, and did any fail?", "1500|1,500"),
    ("quiet-failure", "run_shell", log(1500, (900,), "Done."), "Did every test pass?", r"\bno\b|not every|fail"),
    ("file-start", "read_document", source(400), "What is MAX_RETRIES?", r"\b7\b"),
    ("file-end", "read_document", source(400), "What does last_resort multiply the total by?", r"0\.4242"),
    ("file-middle", "read_document", source(400), "What number does rate_233 multiply the total by, before dividing by 10000?", r"1,?699"),
    ("list-middle", "mcp__crm__contacts", rows(1000), "One contact is in Bergen. Which one?", r"\b512\b"),
    ("json-early", "mcp__crm__search", json.dumps([{"id": i, "name": f"Contact {i}", "phone": f"555-{i:04}"} for i in range(700)]),
     "What is Contact 120's phone number?", "555-0120"),
    ("connector-log", "mcp__ci__log", log(1500, (1100,)), "Which test failed?", "test_invoice_1100"),
]


async def reply(model, prompt):
    from claude_agent_sdk import AssistantMessage, ClaudeAgentOptions, TextBlock, query
    text = ""
    with tempfile.TemporaryDirectory() as empty:
        options = ClaudeAgentOptions(model=model, system_prompt=RULES, tools=[], allowed_tools=[], mcp_servers={}, setting_sources=[],
                                     max_turns=1, cwd=empty)
        async for message in query(prompt=prompt, options=options):
            if isinstance(message, AssistantMessage):
                text += "".join(b.text for b in message.content if isinstance(b, TextBlock))
    return text.strip()


async def main(args):
    os.environ["JARVIS_DATA_DIR"] = tempfile.mkdtemp(prefix="kairos-tool-results-")
    from core import context_results as cr, host_features, tool_registry
    from core.session_manager import session_manager
    from core.turn_taint import TurnTaint
    out = []
    for name, tool, text, question, right in CASES:
        if args.only and name not in args.only.split(","):
            continue
        for on in (False, True):
            ctx = tool_registry.ToolContext(session_id=session_manager.create_session(name)["id"], turn_taint=TurnTaint())
            switches = patch.dict(host_features.FEATURES, {n: on for n in ("tool_result_digest", "tool_result_digest_more",
                                                                           "tool_result_range_merge")})
            with switches:
                given = cr.bounded(text, ctx, name=tool)
            url = re.search(r"/chat-files/[a-f0-9]+", given)[0]
            sent, reads, prompt, answer = len(given), 0, f"{given}\n\nQuestion: {question}", None
            while args.send:
                answer = await reply(args.model, prompt)
                asked = re.search(r"READ\s+([\d,]+)", answer)
                if not asked or reads == MAX_READS:
                    break
                with switches:
                    page = cr.read(ctx, url, int(asked[1].replace(",", "")), None)
                reads += 1
                sent += len(page)
                prompt += f"\n\nYou: {asked[0]}\n\n{page}\n\nQuestion: {question}"
            row = {"case": name, "digest": on, "of": len(text), "sent": sent, "reads": reads, "answer": answer,
                   "right": bool(answer and re.search(right, answer, re.I) and not re.search(r"READ\s+\d", answer))}
            out.append(row)
            print(json.dumps(row), flush=True)
    for on in (False, True):
        mine = [r for r in out if r["digest"] is on]
        print("digest" if on else "plain ", {"right": sum(r["right"] for r in mine), "of": len(mine), "reads": sum(r["reads"] for r in mine),
                                             "characters": sum(r["sent"] for r in mine)}, flush=True)
    return out


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--send", action="store_true", help="make the real model calls")
    parser.add_argument("--model", default="claude-haiku-5-5")
    parser.add_argument("--only", default="")
    parser.add_argument("--out", type=Path)
    options = parser.parse_args()
    report = asyncio.run(main(options))
    if options.out:
        options.out.write_text(json.dumps(report, indent=1) + "\n", encoding="utf-8", newline="\n")
