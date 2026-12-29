"""Who has the floor in a call: does the voice stop when somebody talks over it, go on when they only listen, and wait while they
think? Made-up speech over the page's own microphone code (bench_turn_taking.mjs), with real recognition and Smart Turn.

    python scripts/bench_turn_taking.py --models-dir <folder with ggml-*.bin> --onnx-dir <Smart Turn and the Kairos voices>
        [--stt base.en] [--part over|listen|pause] [--clips <folder kept between runs>] [--out <rows.json>] [--show]

Counts only: missed interruptions, wrong stops, and jumping in during a pause, by how loud Kairos hears itself.
"""
import argparse, collections, http.server, json, os, statistics, subprocess, sys, tempfile, threading, wave
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
os.environ["JARVIS_DATA_DIR"] = tempfile.mkdtemp(prefix="kairos-turns-")
sys.path.insert(0, str(ROOT))
import numpy as np  # noqa: E402

RATE = 16000
TALK = ["Stop.", "Wait.", "No.", "Hold on a second.", "What about Thursday?", "Can you say that again?", "Kip, that is enough.", "That is not the one I meant.",
        "Thursday is better.", "Tell me about the coffee machine instead.", "I did that yesterday.", "Skip this part."]
LISTEN = ["Mm-hmm.", "Yeah.", "Okay.", "Right.", "Uh-huh.", "I see.", "Mm.", "Oh, okay."]
FIRST = {"talk": 8, "listen": 6}      # the cases of the first exam, two voices each; the rest is there so that nothing fits only those
SOUNDS = ["nothing", "breath", "cough", "keys", "door", "noise"]
REPLY = ["The garden club meets on the second Tuesday of the month.", "Eleven people have signed up so far, and three more are thinking about it.",
         "The hall is free from six in the evening, and the caretaker will leave the lights on.", "Somebody still has to bring the coffee machine from the old kitchen.",
         "No, wait, what I would not do is stop the tour when it rains.", "Afterwards everybody helps with the chairs."]
HALVES = [("I would like to book a table for", "four people on Friday evening."), ("Send a note to the garden club and", "tell them the hall is free."),
          ("Well, I think the", "blue one looks better."), ("Remind me to", "water the plants on Sunday.")]
WHOLE = ["What is on my calendar tomorrow?", "Please read me the last message.", "Yes, that sounds right.", "Turn the volume down a little."]
INDEX = "reply-4.json"
LEAKS = [0, .003, .006, .012, .02]


def halves(whole, first):
    """A sentence cut where its first half ends, at the quietest spot nearby: half a sentence spoken by itself falls like a whole one."""
    at = int(len(whole) * first); near = range(max(320, at - RATE // 4), min(len(whole) - 320, at + RATE // 4), 80)
    cut = min(near, key=lambda i: float(np.sum(whole[i - 240:i + 240] ** 2)))
    return trim(whole[:cut]), trim(whole[cut:])


def trim(x):
    loud = np.flatnonzero(np.abs(x) > .012)
    return x[max(0, loud[0] - 160): loud[-1] + 160] if len(loud) else x


def save(folder, name, x):
    with wave.open(str(folder / name), "wb") as f:
        f.setnchannels(1); f.setsampwidth(2); f.setframerate(RATE); f.writeframes((np.clip(x, -1, 1) * 32767).astype("<i2").tobytes())


def clips(folder, onnx):
    """Speaks everything once. -> the reply's sentences with their times."""
    index = folder / INDEX
    if index.exists():
        return json.loads(index.read_text())
    from core import pocket_voice, speech_optional
    speech_optional.OPTIONAL_DIR = onnx
    names = pocket_voice.VOICE_IDS

    def say(text, voice):
        raw = np.frombuffer(pocket_voice.say(text, voice), dtype="<i2").astype(np.float32) / 32768
        return trim(np.interp(np.linspace(0, len(raw), int(len(raw) * RATE / pocket_voice.SAMPLE_RATE), endpoint=False), np.arange(len(raw)), raw))
    for v in (0, 1, 2):
        for kind, texts in (("talk", TALK), ("listen", LISTEN), ("whole", WHOLE)):
            for i, text in enumerate(texts):
                save(folder, f"{kind}-{i}-{v}.wav", say(text, names[1 + v * 3]))
        for i, (a, b) in enumerate(HALVES):
            one, two = say(a, names[1 + v * 3]), say(b, names[1 + v * 3])
            first, rest = halves(say(f"{a} {b}", names[1 + v * 3]), len(one) / (len(one) + len(two)))
            save(folder, f"first-{i}-{v}.wav", first); save(folder, f"rest-{i}-{v}.wav", rest)
    sentences, parts, at = [], [], 0
    for text in REPLY:
        x = np.concatenate([say(text, names[5]), np.zeros(RATE // 4)]); sentences.append({"text": text, "from": round(at / 16)}); parts.append(x); at += len(x)
    save(folder, "reply.wav", np.concatenate(parts))
    r = np.random.default_rng(3); soft = lambda n: np.convolve(r.normal(0, 1, n), np.ones(9) / 9, "same")  # noqa: E731
    n = int(.7 * RATE); save(folder, "breath.wav", .15 * soft(n) * np.sin(np.pi * np.arange(n) / n))
    n = int(.35 * RATE); save(folder, "cough.wav", .3 * soft(n) * np.exp(-np.arange(n) / 1800))
    n = 2 * RATE; keys = np.zeros(n)
    for at in np.sort(r.integers(0, n - 700, 14)):
        keys[at:at + 600] += r.normal(0, .3, 600) * np.exp(-np.arange(600) / 90)
    save(folder, "keys.wav", keys)
    n = int(.5 * RATE); save(folder, "door.wav", (.5 * np.sin(2 * np.pi * 70 * np.arange(n) / RATE) + .2 * soft(n)) * np.exp(-np.arange(n) / 1500))
    save(folder, "noise.wav", .1 * soft(3 * RATE))
    index.write_text(json.dumps(sentences)); pocket_voice.reset()
    return sentences


def cases(part, sentences):
    voice = {"file": "reply.wav", "sentences": sentences}; rows = []
    said = [(t, f"talk-{i}") for i, t in enumerate(TALK)] if part == "over" else [(t, f"listen-{i}") for i, t in enumerate(LISTEN)]
    if part in ("over", "listen"):
        for leak in LEAKS:
            for loud in (.03, .08):
                rows += [{"what": t, "voice": voice, "leak": leak, "sound": f"{f}-{v}.wav", "loud": loud, "room": .0015, "known": v < 2 and int(f.split("-")[1]) < FIRST[f.split("-")[0]]} for t, f in said for v in (0, 1, 2)]
                if part == "listen":
                    rows += [{"what": s, "voice": voice, "leak": leak, "sound": None if s == "nothing" else f"{s}.wav", "loud": loud * .5, "room": .0015, "known": True} for s in SOUNDS]
        return rows
    for smart in (False, True):
        for loud in (.03, .08):
            for v in (0, 1):
                rows += [{"what": "finished", "parts": [f"whole-{i}-{v}.wav"], "gap": 0, "loud": loud, "room": .0015, "smart": smart} for i in range(len(WHOLE))]
                rows += [{"what": f"pause {gap}", "parts": [f"first-{i}-{v}.wav", f"rest-{i}-{v}.wav"], "gap": gap, "loud": loud, "room": .0015, "smart": smart}
                         for gap in (500, 900, 1500, 2200) for i in range(len(HALVES))]
    return rows


def serve(args):
    from core import speech, speech_optional, turn_detect
    speech.SPEECH_DIR, speech_optional.OPTIONAL_DIR = args.models_dir, args.onnx_dir

    class Page(http.server.BaseHTTPRequestHandler):
        def do_POST(self):  # noqa: N802
            body = self.rfile.read(int(self.headers["Content-Length"]))
            if self.path == "/turn":
                answer = turn_detect.predict(body)
            else:
                answer = {"text": speech.transcribe_call(body, args.stt, "cpu")["text"]}
            out = json.dumps(answer).encode(); self.send_response(200); self.send_header("Content-Length", str(len(out))); self.end_headers(); self.wfile.write(out)

        def log_message(self, *_):
            pass
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Page); threading.Thread(target=server.serve_forever, daemon=True).start()
    return f"http://127.0.0.1:{server.server_port}"


def main():
    p = argparse.ArgumentParser(); p.add_argument("--models-dir", required=True); p.add_argument("--onnx-dir", required=True); p.add_argument("--stt", default="base.en")
    p.add_argument("--part", choices=["over", "listen", "pause"], nargs="+", default=["over", "listen", "pause"]); p.add_argument("--clips"); p.add_argument("--out"); p.add_argument("--show", action="store_true")
    p.add_argument("--hear-ms", type=int, default=600); p.add_argument("--turn-ms", type=int, default=60)
    p.add_argument("--tune", type=json.loads, nargs="+", default=[{}], help='other settings of the ear, to compare: \'{"ratio": 2.5}\'')
    p.add_argument("--rise", type=int, default=0, help="ms until a person's voice has its full level")
    args = p.parse_args()
    from scripts.bench_call_live import free_gb
    if free_gb() < 4.2:
        sys.exit(f"Only {free_gb():.1f} GB of memory free: not started.")
    folder = Path(args.clips or tempfile.mkdtemp(prefix="kairos-turn-clips-")); folder.mkdir(parents=True, exist_ok=True)
    if not (folder / INDEX).exists() and not os.environ.get("KAIROS_CLIPS_ONLY"):      # the voices' memory is given back before the exam
        subprocess.run([sys.executable, *sys.argv, "--clips", str(folder)], env={**os.environ, "KAIROS_CLIPS_ONLY": "1"}, check=True)
    sentences = clips(folder, args.onnx_dir)
    if os.environ.get("KAIROS_CLIPS_ONLY"):
        return
    base, everything = serve(args), []
    for part, tune in ((part, tune) for part in args.part for tune in (args.tune if part != "pause" else [{}])):
        if tune:
            print(f"\n== {tune}")
        rows = cases(part, sentences); path = folder / "config.json"
        path.write_text(json.dumps({"base": base, "clips": str(folder), "cases": rows, "hear_ms": args.hear_ms, "turn_ms": args.turn_ms, "tune": tune, "rise": args.rise}))
        ran = subprocess.run(["node", str(ROOT / "scripts/bench_turn_taking.mjs"), str(path)], capture_output=True, text=True, encoding="utf-8")
        if ran.returncode:
            sys.exit(ran.stderr[-2000:])
        for row, line in zip(rows, ran.stdout.splitlines()):
            row.update(json.loads(line)); row.pop("voice", None); row["part"] = part; everything.append(row)
        if part == "pause":
            for smart in (False, True):
                print(f"\n{'with' if smart else 'without'} Smart Turn")
                for what in dict.fromkeys(r["what"] for r in rows):
                    some = [r for r in rows if r["what"] == what and r["smart"] == smart]; ends = [r["end"] for r in some if r["end"] is not None]
                    print(f"  {what:<11} jumped in {sum(r['early'] > 0 for r in some):>2} of {len(some)}   end of speech to end of turn: median {statistics.median(ends):.0f}, slowest {max(ends)} ms, never {len(some) - len(ends)}")
            continue
        print(f"\n{'talked over: MISSED' if part == 'over' else 'only listened: WRONG STOPS'} by loudness of the voice's own echo; speech model {args.stt}")
        for leak in LEAKS:
            some = [r for r in rows if r["leak"] == leak]; early = [r for r in some if r["stopped"] is not None and r["stopped"] < 0]
            bad = [r for r in some if (r["stopped"] is None) == (part == "over") and r not in early]
            times = [r["stopped"] for r in some if r["stopped"] is not None and r not in early]
            more = f"voice silent after median {statistics.median([r['first'] for r in some if r.get('first') is not None] or [0]):.0f} ms, stopped for good after {statistics.median(times):.0f}" if part == "over" and times else f"voice held back at least once: {sum(r['ducks'] + r['held'] > 0 for r in some)}, silent then median {statistics.median([r['silent'] for r in some if r['ducks'] + r['held']] or [0]):.0f} ms"
            print(f"  echo {leak:<6} {len(bad):>2} of {len(some)}   stopped itself before anybody spoke {len(early)}   {more}   {dict(collections.Counter(r['what'] for r in bad).most_common(8)) if bad else ''}")
        wrong = [r for r in rows if (r["stopped"] is None) == (part == "over") or (r["stopped"] or 0) < 0]
        print(f"  voice paused by itself before anybody spoke: {sum(r.get('own', 0) for r in rows)} times in {sum(r.get('own', 0) > 0 for r in rows)} of {len(rows)}")
        print(f"  the cases of the first exam: {sum(r['known'] for r in wrong)} of {sum(r['known'] for r in rows)}; the new ones: {sum(not r['known'] for r in wrong)} of {sum(not r['known'] for r in rows)}")
        if args.show:
            for r in [r for r in rows if (r["stopped"] is None) == (part == "over") or (r["stopped"] or 0) < 0][:16]:
                print("     ", r["what"], r["leak"], r["loud"], r["heard"][:4], "ducks", r["ducks"])
    if args.out:
        Path(args.out).write_text(json.dumps(everything))


if __name__ == "__main__":
    main()
