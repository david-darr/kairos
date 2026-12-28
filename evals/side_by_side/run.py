"""The same eight prompts through Kairos on each kind of model, so their replies can be drawn side by side (tracker B9).

Each prompt is one real turn of a new chat (services/chat_live.start) on made-up, empty data: Kairos's own system prompt,
tools and permissions, as in the app. Claude and Codex answer through the signed-in CLIs, never an API key, and a local
model through Ollama if it is already installed; nothing is downloaded. Real model calls, so only with --send.

    .venv\\Scripts\\python.exe -B -X utf8 evals\\side_by_side\\run.py --send --engines claude,codex,local --out scripts\\fixtures\\side-by-side-replies.json

--only keeps the other replies in --out and asks again just those prompts (comma separated ids). The pictures and the
checks on them: `ui-smoke --side-by-side-only` (scripts/side-by-side-checks.cjs).
"""
import argparse
import asyncio
import json
import os
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT))
for _key in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "CODEX_API_KEY"):
    os.environ.pop(_key, None)
# The signed-in Claude would bring its own online connectors (Canva, mail, calendars). A test must not reach them.
# Codex's are already off in every Kairos turn (core/codex_features.py).
os.environ["ENABLE_CLAUDEAI_MCP_SERVERS"] = "false"
PROMPTS = json.loads((HERE / "prompts.json").read_text(encoding="utf-8"))
OLLAMA = "http://127.0.0.1:11434"
LIMIT_SECONDS = 240


def engines(args, model_endpoints) -> dict:
    """name -> (endpoint, how many of its chats may run at once, the model's name)."""
    made = {"claude": lambda: (model_endpoints.create_endpoint("Claude", kind="claude_cli", model=args.claude), 4, args.claude),
            "codex": lambda: (model_endpoints.create_endpoint("Codex", kind="codex_cli", model=args.codex), 3, args.codex or "Codex's default"),
            "local": lambda: (model_endpoints.create_endpoint("Local", OLLAMA + "/v1", args.local, kind="local", num_ctx=16384), 1, args.local)}
    return {name: made[name]() for name in args.engines.split(",")}


async def ask(sid: str, prompt: str) -> tuple[str, bool, float]:
    from core import permissions
    from services import chat_live
    started = time.monotonic()
    begun = chat_live.start(sid, prompt, [], True, "", [], user="local")
    while not (settled := await chat_live.wait_settled(sid, begun["turn_id"], timeout=1)) and time.monotonic() - started < LIMIT_SECONDS:
        asked = (chat_live._runs.get(sid) or {}).get("permission")
        if asked:                       # nobody is at the keyboard: every question is answered no
            permissions.answer(asked["id"], "reject", "local")
    if not settled:
        chat_live.stop(sid)
    return settled, round(time.monotonic() - started, 1)


async def main(args) -> dict:
    data = Path(tempfile.mkdtemp(prefix="kairos-side-by-side-"))
    os.environ.update(JARVIS_DATA_DIR=str(data / "data"), JARVIS_VAULT_DIR=str(data / "vault"), AUTH_ENABLED="false")
    (data / "vault").mkdir()
    from core import file_checkpoints, model_endpoints
    from core import session_manager_store as store
    # A development copy keeps an undo point of its whole source, minutes of reading before the first reply. No prompt here
    # writes a file, so only the empty vault is kept; what the model is sent stays the same.
    file_checkpoints._roots = lambda *_args, **_kwargs: [(data / "vault").resolve()]
    from core.session_manager import session_manager
    from core import settings
    settings.update_settings(host_features={name: not args.before for name in ("reply_shapes", "chat_maths", "chat_note_boxes")})
    out = json.loads(args.out.read_text(encoding="utf-8")) if args.out.exists() and args.only else {}
    wanted = [p for p in PROMPTS if not args.only or p["id"] in args.only.split(",")]
    stopped: dict = {}

    async def one(name, endpoint, gate, case) -> None:
        async with gate:
            if stopped.get(name):       # its first failures say why (out of usage, not signed in): do not keep knocking
                return
            sid = session_manager.create_session(case["name"], owner_user="local")["id"]
            session_manager.set_model_endpoint(sid, endpoint["id"])
            settled, seconds = await ask(sid, case["prompt"])
            run = (store.list_runs(sid, limit=1) or [{}])[0]
            last = (session_manager.get_session(sid)["messages"] or [{}])[-1]
            text = str(last.get("content") or "") if last.get("role") == "assistant" else ""
            ok = bool(settled and text and run.get("outcome") == "finished")
            row = {"ok": ok, "seconds": seconds, "outcome": run.get("outcome"), "reply": text.replace(str(data), "<data>"),
                   "tools": [s.get("name") for s in ((last.get("work") or {}).get("steps") or [])],
                   "input_tokens": run.get("input_tokens"), "output_tokens": run.get("output_tokens")}
            print(name, case["id"], {k: row[k] for k in ("ok", "seconds", "outcome", "tools", "output_tokens")}, flush=True)
            if not ok:
                stopped[name] = text[:300] or str(run.get("outcome"))
                print("   ", stopped[name], flush=True)
            else:
                out[name]["replies"][case["id"]] = row

    plans = []
    for name, (endpoint, together, model) in engines(args, model_endpoints).items():
        out.setdefault(name, {"replies": {}})["model"] = model
        gate = asyncio.Semaphore(together)
        plans += [one(name, endpoint, gate, case) for case in wanted]
    await asyncio.gather(*plans)
    for name in out:
        out[name].pop("stopped", None)
        if stopped.get(name):
            out[name]["stopped"] = stopped[name]
    return out


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--send", action="store_true", help="make the real model calls")
    parser.add_argument("--engines", default="claude,codex,local")
    parser.add_argument("--claude", default="claude-sonnet-5-6")
    parser.add_argument("--codex", default="")
    parser.add_argument("--local", default="swift-qwen-gpu:latest")
    parser.add_argument("--only", default="")
    parser.add_argument("--before", action="store_true", help="without the reply_shapes rule, as models answer by themselves")
    parser.add_argument("--out", type=Path, required=True)
    options = parser.parse_args()
    if not options.send:
        print(f"{len(PROMPTS)} prompts to {options.engines}. Nothing sent. Pass --send to ask the models.")
        sys.exit(0)
    report = asyncio.run(main(options))
    options.out.write_text(json.dumps(report, indent=1, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    os._exit(0)
