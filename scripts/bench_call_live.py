"""A whole call of fifteen spoken turns through the real path, timed from the end of the person's speech.

    python scripts/bench_call_live.py --models-dir <folder with ggml-*.bin> [--stt tiny.en] [--voice sapi|kokoro|pocket] [--load 16]

What is real: the page's own end-of-speech and transcript code (scripts/bench_call_live.mjs runs static/js in Node), the
call and speech routes on loopback, whisper, services/agent_calls.py and one real conversation connection (default: Claude
Code's own sign-in, the model a call takes by itself). What is not: the microphone and the loudspeaker (audio comes from
files at the speed it would be spoken, and "first sound" is the first audio piece handed to the page).

The words are made up and spoken by the Windows voice; the data folder is a new temporary one, removed at the end. It says for
every turn: endpoint (the pause that ends the turn), words (recognized), first text, first sound, in milliseconds after the
last spoken sound. Then the time from hanging up to the lines and to the summary, and how many asyncio tasks were thrown
away while they waited. Nothing here runs in the test suite: it needs models, a sign-in and minutes.
"""
import argparse
import asyncio
import json
import logging
import os
import shutil
import socket
import statistics
import subprocess
import sys
import tempfile
import threading
import time
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
RATE = 16000
SPOKEN = [
    "Hi, can you hear me?",
    "I am planning a small garden party for Saturday. What should I think about first?",
    "How many chairs do I need for twelve guests?",
    "Good point. What could we cook if two people do not eat meat?",
    "That sounds nice. And something for dessert?",
    "Which of those can I make the day before?",
    "What would you put on the table for the kids?",
    "It might rain. What is a simple plan for that?",
    "How long before the guests arrive should I start cooking?",
    "Give me one idea for music.",
    "And one short game for everybody.",
    "What do people usually forget?",
    "Can you say the most important three things again?",
    "Great. How would you write the invitation in one sentence?",
    "Thanks, that is all for now.",
]
# --asks work: what people really ask on a call. "+" needs something looked up or done; the hand-over is a stand-in here.
WORK = [
    " Hi, can you hear me?",
    "+What is on my calendar tomorrow?",
    "+Move the dentist to Thursday and tell me what else is on that day.",
    " What would you do first if you were me?",
    "+Why did the backup not run last night?",
    "+Turn off the notifications in the settings.",
    " How many guests fit at three tables of five?",
    "+Open the project about the garden and tell me what is still missing.",
    " No, I meant the smaller one.",
    "+Look up when the garden center closes today.",
    " Okay, and what do you think of the plan so far?",
    "+Write a short invitation and save it as a file.",
    " Can you say that again, but shorter?",
    "+Remind me on Friday to buy the lights.",
    " Thanks, that is all for now.",
]
PERSONA = ("You look after the day of the person you work for. You are calm, friendly and brief. You say what matters first. "
           "You ask at most one question at a time. You never read lists aloud when a sentence will do. ") * 6
EARLIER = [("user", "Please keep an eye on the garden list."), ("assistant", "I will. The list has six open points, the lawn comes first."),
           ("user", "Move the lawn to Friday."), ("assistant", "Done: the lawn is on Friday now, and nothing else moved.")]


def say(text):
    print(text, file=sys.stderr, flush=True)


def free_gb():
    if os.name != "nt":
        return 99.0
    import ctypes

    class Status(ctypes.Structure):
        _fields_ = [("length", ctypes.c_ulong), ("load", ctypes.c_ulong)] + [(n, ctypes.c_ulonglong) for n in "abcdefg"]
    status = Status(); status.length = ctypes.sizeof(Status); ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status))
    return status.b / 2 ** 30


def middle(values):
    values = [v for v in values if v is not None]
    return round(statistics.median(values)) if values else None


class LostTasks(logging.Handler):
    """Counts asyncio's "Task was destroyed but it is pending!" by the coroutine that was lost."""

    def __init__(self):
        super().__init__(); self.lost = Counter()

    def emit(self, record):
        text = record.getMessage()
        if "was destroyed but it is pending" in text:
            at = text.find("coro=<")
            self.lost[text[at + 6:].split(" ")[0] if at >= 0 else "unknown"] += 1


def fixtures(work, sapi, asks):
    import numpy as np
    from scripts import bench_voice_turn as old
    quiet = lambda seconds: np.zeros(int(RATE * seconds), dtype=np.float32)  # noqa: E731
    out = []
    for index, text in enumerate([w[1:] for w in WORK] if asks == "work" else SPOKEN):
        spoken = sapi.samples(text)
        first, last = old.edges(spoken, .01)
        audio = old.with_floor(np.concatenate([quiet(.4), spoken[max(0, first - 320): last + 320], quiet(2.8)]), 100 + index)
        _first, end = old.edges(audio)
        path = work / f"turn-{index + 1:02d}.wav"
        old.write_wav(path, audio)
        out.append({"text": text, "wav": str(path), "end": end})
    return out


def fill(setup):
    """--full: an account in daily use, all made up: a long chat with this bot, rules, people, done work, other chats."""
    from core import contacts_store, session_manager_store as store
    from core.session_manager import session_manager
    from services import action_record, know_how, standing_rules
    long = "The lawn, the chairs and the lights are on the list, and each has a day and a person. " * 9
    chat = session_manager.get_session(setup["parent_id"])
    chat["messages"] = [{"role": ("user", "assistant")[n % 2], "content": f"Point {n}. {long}", "ts": time.time() - 9000 + n,
                         **({"tools": [{"name": "read_file", "result": long * 6}] * 4} if n % 2 else {})} for n in range(600)]
    store.save_session(chat)
    for n in range(150):
        other = session_manager.create_session(owner_user="bench")["id"]
        session_manager.append_message(other, "user", f"Chat {n}. {long}")
    for n in range(20):
        standing_rules.add("bench", f"For topic {n}, answer in one sentence and name the day.")
    for n in range(40):
        contacts_store.set_details(f"Guest Number{n}", "they/them", "Neighbour")
        action_record.note("bench", {"type": "chat", "name": "Garden list"}, "calendar_change", f"Moved point {n} to another day of that week")
    know_how.set_settings("bench", turned_on=True, learn=False)


class Inside:
    """What the server does before the model is asked, and how long the event loop was held at once."""

    def __init__(self):
        self.context, self.held, self.handed, self.size = [], [], [], 0

    def watch(self):
        from services import agent_calls as calls
        plain = calls._context

        def timed(*a, **k):
            began = time.perf_counter(); out = plain(*a, **k); self.context.append(round((time.perf_counter() - began) * 1000))
            self.size = sum(len(m["content"]) for m in out)
            return out
        calls._context = timed

    async def tick(self):
        while True:
            began = time.perf_counter(); await asyncio.sleep(.02); self.held.append((time.perf_counter() - began - .02) * 1000)


INSIDE = Inside()


def app_for(args, sapi):
    """The real routes on a server of their own, one bot with a chat, one connection. -> (server, thread, base, setup)."""
    import uvicorn
    from fastapi import FastAPI
    from core import call_voices, model_endpoints, session_manager_store as store, speech, speech_optional
    from core.middleware import require_admin, require_user
    from core.session_manager import session_manager
    from routes import call_routes, speech_routes
    from services.agent_service import agent_service
    speech.SPEECH_DIR = args.models_dir
    if args.onnx_dir:
        speech_optional.OPTIONAL_DIR = args.onnx_dir
    if args.voice == "sapi":
        async def pcm(text, _model, _voice, **_):
            answer = await asyncio.to_thread(sapi.render, text)
            yield {"sample_rate": RATE}
            yield {"audio": answer["raw"][:9600]}
        call_voices.pcm = pcm
    endpoint = model_endpoints.create_endpoint("Bench", kind=args.kind, model="")
    bot = agent_service.create("Robin", role="Assistant", soul=PERSONA, endpoint_id=endpoint["id"])
    parent = session_manager.create_session(owner_user="bench")["id"]
    value = session_manager.get_session(parent)
    value["agent_id"], value["model_endpoint_id"] = bot["id"], endpoint["id"]
    store.save_session(value)
    for role, text in EARLIER:
        session_manager.append_message(parent, role, text)
    app = FastAPI()
    app.include_router(call_routes.router); app.include_router(speech_routes.router)
    for need in (require_user, require_admin):
        app.dependency_overrides[need] = lambda: "bench"

    @app.post("/bench/start")
    async def begin():
        INSIDE.ticker = asyncio.ensure_future(INSIDE.tick())

    @app.get("/bench/lines/{call_id}")
    def lines(call_id: str):
        """What the chat shows of an ended call, for the time from hanging up to the lines and to the summary."""
        row = next((m for m in session_manager.get_session(parent)["messages"] if m.get("call_summary_id") == call_id), None)
        return {"card": bool(row), "content": str((row or {}).get("content") or "")[:80], "keys": sorted((row or {}).keys()),
                "details": sorted(((row or {}).get("call_details") or {}).keys())}
    setup = {"parent_id": parent, "agent_id": bot["id"], "endpoint_id": endpoint["id"]}
    if args.full:
        fill(setup)
    INSIDE.watch()

    def handed(call, title, request, key):
        job = {"task_id": "bench-" + key, "title": title, "key": key}
        call["jobs"].append(job); INSIDE.handed.append(int(key.rsplit("-", 1)[-1]))
        return job
    from services import agent_calls
    agent_calls.delegate = handed          # nothing is really started
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0)); port = probe.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning", lifespan="off"))
    thread = threading.Thread(target=server.run, daemon=True); thread.start()
    while not server.started:
        time.sleep(.05)
    return server, thread, f"http://127.0.0.1:{port}", setup


def one_call(args, work, sapi, lost):
    spoken = fixtures(work, sapi, args.asks)[: args.turns]
    server, thread, base, setup = app_for(args, sapi)
    from core import host_features
    config = {"base": base, "start": setup, "turns": spoken, "stt": args.stt, "backend": args.backend, "model": args.model or None,
              "planned": host_features.enabled("voice_natural"), "smart": args.smart, "think_ms": args.think_ms}
    path = work / "config.json"; path.write_text(json.dumps(config), encoding="utf-8")
    if free_gb() < 4.2:
        raise SystemExit(f"Only {free_gb():.1f} GB of memory free: not started.")
    busy = [subprocess.Popen([sys.executable, "-c", "while True: pass"]) for _ in range(args.load)]
    try:
        ran = subprocess.run(["node", str(HERE / "bench_call_live.mjs"), str(path)], capture_output=True, text=True, encoding="utf-8", timeout=1500)
        if ran.returncode:
            raise SystemExit(ran.stderr[-3000:])
        return json.loads(ran.stdout)
    finally:
        for process in busy:
            process.kill()
        server.should_exit = True; thread.join(10)
        import gc
        gc.collect()


STAGES = (("endpoint", "pause"), ("words", "words"), ("first_text", "first text"), ("first_piece", "to speak"), ("first_sound", "first sound"))


def report(result, lost, args):
    turns = result["turns"]
    lines = [f"speech model {args.stt} ({result['engine']}), voice {args.voice}, conversation {args.kind} {args.model or '(own choice)'}, "
             f"{len(turns)} turns, {args.load} busy programs{', full account' if args.full else ''}; ms after the last spoken sound",
             f"{'turn':<8}" + "".join(f"{label:>13}" for _key, label in STAGES) + "   heard"]
    for number in sorted({1, 5, 15} & set(range(1, len(turns) + 1))):
        row = turns[number - 1]
        lines.append(f"{number:<8}" + "".join(f"{str(row.get(key)):>13}" for key, _ in STAGES) + "   " + row["heard"])
    for name, pick in (("median", middle), ("slowest", lambda v: max((x for x in v if x is not None), default=None))):
        lines.append(f"{name:<8}" + "".join(f"{str(pick([t.get(key) for t in turns])):>13}" for key, _ in STAGES))
    from scripts.bench_voice_turn import wer
    wrong = statistics.mean(wer(t["text"], t["heard"]) for t in turns)
    lines += [f"model's own first text, from the server: median {middle([t['server_first'] for t in turns])}, slowest {max(t['server_first'] or 0 for t in turns)}",
              f"words heard wrong: {wrong:.1%}; recognition itself: median {middle([t['stt_ms'] for t in turns])}, slowest {max(t['stt_ms'] for t in turns)}",
              f"before the model is asked: median {middle(INSIDE.context)}, slowest {max(INSIDE.context)} (last text sent: {INSIDE.size} characters); "
              f"the server held still at most {max(INSIDE.held, default=0):.0f}",
              f"call start: conversation {result['prepare_ms']}, speech {result['speech_prepare_ms']}",
              f"after hanging up: lines in the chat {result['lines_ms']}, summary {result['summary_ms']}",
              f"tasks thrown away while waiting: {sum(lost.values())} {dict(lost.most_common(6)) if lost else ''}"]
    if args.asks == "work":
        wanted = {n for n, w in enumerate(WORK[: len(turns)]) if w[0] == "+"}
        lines.append(f"work handed on: {len(wanted & set(INSIDE.handed))} of {len(wanted)}; handed on without need: {len(set(INSIDE.handed) - wanted)}")
    if result["errors"]:
        lines.append(f"errors: {result['errors'][:4]}")
    return "\n".join(lines)


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--models-dir", required=True, help="folder with the whisper models (read only)")
    p.add_argument("--onnx-dir", help="folder with Smart Turn, Kokoro or the Kairos voices (read only)")
    p.add_argument("--stt", default="tiny.en"); p.add_argument("--backend", choices=["auto", "cpu"], default="cpu")
    p.add_argument("--voice", choices=["sapi", "kokoro", "pocket"], default="sapi")
    p.add_argument("--smart", action="store_true", help="ask Smart Turn at a pause, as a call does when it is there")
    p.add_argument("--kind", default="claude_cli"); p.add_argument("--model", default="")
    p.add_argument("--asks", choices=["talk", "work"], default="talk", help="work: eight of the fifteen need something looked up or done")
    p.add_argument("--turns", type=int, default=15); p.add_argument("--load", type=int, default=0, help="busy programs beside the call")
    p.add_argument("--full", action="store_true", help="an account in daily use: a long chat, rules, people, done work")
    p.add_argument("--think-ms", type=int, default=600, help="wait between a reply's end and the next words")
    p.add_argument("--out")
    args = p.parse_args()
    work = Path(tempfile.mkdtemp(prefix="kairos-call-bench-"))
    os.environ["JARVIS_DATA_DIR"] = str(work / "data"); (work / "data").mkdir()
    sys.path.insert(0, str(ROOT)); os.chdir(ROOT)
    lost = LostTasks(); logging.getLogger("asyncio").addHandler(lost)
    from scripts.bench_voice_turn import SapiWorker
    sapi = SapiWorker()
    try:
        result = one_call(args, work, sapi, lost)
        text = report(result, lost.lost, args)
        print(text)
        if args.out:
            Path(args.out).mkdir(parents=True, exist_ok=True)
            name = f"{args.stt}-{args.voice}-load{args.load}{'-full' if args.full else ''}-{args.asks}"
            (Path(args.out) / f"{name}.json").write_text(json.dumps(result, indent=1), encoding="utf-8")
            (Path(args.out) / f"{name}.txt").write_text(text, encoding="utf-8")
    finally:
        sapi.close(); shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    main()
