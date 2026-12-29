"""How well and how fast each speech model hears, with and without hint words. Made-up sentences, spoken by Kairos' own voices.

    python scripts/bench_call_hearing.py --models-dir <folder with ggml-*.bin> [--models tiny.en base.en small.en] [--threads 4] [--load 24]
        --onnx-dir <folder with the voices' files>

Counts: wrong words, names heard (of those said), and names heard that nobody said (in other speech, noise, silence, keys, breath):
that last number has to stay 0 for hint words to be of use. Nothing here reads the person's data.
"""
import argparse, os, statistics, subprocess, sys, tempfile, time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
os.environ["JARVIS_DATA_DIR"] = tempfile.mkdtemp(prefix="kairos-hearing-")
sys.path.insert(0, str(ROOT))
import numpy as np  # noqa: E402

RATE = 16000
NAMES = ["Kairos", "Kip", "Stuart", "Marlow", "Quill", "Harbor Lights", "Round Table", "Forge", "Tool Store", "Smart Turn", "Kokoro", "Codex"]
# What stands in the list is exactly what a person says here, so that a name is right or wrong and nothing between.
WITH = ["Hey Kip, what is next today?", "Kip, can you ask Marlow about the invoice?", "Open the Harbor Lights project.",
        "Tell Quill to write the first page.", "Is Kairos up to date?", "Go to the Round Table and wait there.",
        "Turn off Smart Turn in the settings.", "Which voice is Kokoro?", "Ask Codex to look at it.", "Stuart, stop for a moment.",
        "What did Marlow finish in the Forge?", "Look in the Tool Store for a calendar."]
WITHOUT = ["Can you skip the next one?", "I need a new keyboard for the office.", "How many chairs do we need for twelve guests?",
           "The harbor was full of boats this morning.", "Keep the table round the corner.", "Can you turn that around for me?",
           "Move the dentist to Thursday, please.", "No, I meant the smaller one.", "What is on my calendar tomorrow?",
           "I will stew the meat tomorrow.", "Yes, that is right.", "Wait, say that again.",
           "Is Cairo hot in summer?", "Can you keep it for me?", "The kit is on the shelf.", "She kept the quilt.", "I ate a marshmallow.",
           "The force of the wind was strong.", "That was a smart turn of phrase.", "Coca-Cola, please.", "Read the codes again."]


def words(text):
    return "".join(c.lower() if c.isalnum() else " " for c in text).split()


def wrong(said, heard):
    a, b = words(said), words(heard)
    row = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        last, row[0] = row[0], i
        for j, y in enumerate(b, 1):
            last, row[j] = row[j], min(row[j] + 1, row[j - 1] + 1, last + (x != y))
    return row[-1]


def names_in(text):
    flat = " " + " ".join(words(text)) + " "
    return {n for n in NAMES if f" {n.lower()} " in flat}


def sounds():
    """Everything a microphone hears that is not somebody talking to it."""
    r = np.random.default_rng(5); out = {}
    n = RATE * 3; t = np.arange(n) / RATE
    out["silence"] = np.zeros(n)
    for level in (.002, .01, .05):
        out[f"noise {level}"] = r.normal(0, level, n)
    out["hum"] = .05 * np.sin(2 * np.pi * 50 * t) + .02 * np.sin(2 * np.pi * 150 * t)
    keys = r.normal(0, .002, n)
    for at in np.sort(r.integers(0, n - 800, 16)):
        keys[at:at + 600] += r.normal(0, .3, 600) * np.exp(-np.arange(600) / 90)
    out["keys"] = keys
    soft = np.convolve(r.normal(0, 1, n), np.ones(12) / 12, "same")
    out["breath"] = soft * .08 * np.clip(np.sin(2 * np.pi * t / 1.5), 0, 1)
    out["hm"] = .12 * np.sin(2 * np.pi * (120 - 8 * t) * t) * ((t > .8) & (t < 1.2))
    return {k: v.astype(np.float32) for k, v in out.items()}


def speak(folder):
    from core import pocket_voice, speech_optional
    speech_optional.OPTIONAL_DIR = folder
    clips = []
    for i, text in enumerate(WITH + WITHOUT):
        for v in (0, 1):
            voice = pocket_voice.VOICE_IDS[(i + v * 3) % len(pocket_voice.VOICE_IDS)]
            raw = np.frombuffer(pocket_voice.say(text, voice), dtype="<i2").astype(np.float32) / 32768
            at = np.linspace(0, len(raw), int(len(raw) * RATE / pocket_voice.SAMPLE_RATE), endpoint=False)
            clean = np.interp(at, np.arange(len(raw)), raw).astype(np.float32)
            r = np.random.default_rng(i)
            pad = lambda x, level: (np.concatenate([np.zeros(4000), x, np.zeros(6000)]) + r.normal(0, level, len(x) + 10000)).astype(np.float32)  # noqa: E731
            clips.append((text, pad(clean, .0015) if v == 0 else pad(clean * .35, .012)))      # near and quiet; further off in a noisy room
    return clips


def main():
    p = argparse.ArgumentParser(); p.add_argument("--models-dir", required=True); p.add_argument("--onnx-dir", required=True); p.add_argument("--models", nargs="+", default=["tiny.en", "base.en"])
    p.add_argument("--threads", type=int, nargs="+", default=[4]); p.add_argument("--load", type=int, default=0); p.add_argument("--short", type=int, default=0, help="audio_ctx no longer than the sound needs, never under this")
    p.add_argument("--hints", nargs="+"); p.add_argument("--show", action="store_true")
    a = p.parse_args()
    from scripts.bench_call_live import free_gb
    if free_gb() < 4.2:
        sys.exit(f"Only {free_gb():.1f} GB of memory free: not started.")
    from pywhispercpp.model import Model
    clips, other = speak(a.onnx_dir), sounds()
    hints = {"no hints": "", "list": ", ".join(NAMES) + ".", "glossary": "Glossary: " + ", ".join(NAMES) + ".",
             "checked": None}      # what calls do: the names only where the plain hearing has something like them
    if a.hints:
        hints = {k: v for k, v in hints.items() if k in a.hints}
    from core import speech, speech_hints
    busy = [subprocess.Popen([sys.executable, "-c", "while True: pass"]) for _ in range(a.load)]
    print(f"{len(clips)} sentences, {sum(len(c) for _, c in clips) / RATE / len(clips):.1f} s each on average; {a.load} busy programs")
    try:
        for name in a.models:
            for threads in a.threads:
                model = Model(str(Path(a.models_dir) / f"ggml-{name}.bin"), redirect_whispercpp_logs_to=None, print_progress=False, language="en",
                              no_context=True, n_threads=threads)
                model.transcribe(np.zeros(RATE, dtype=np.float32))
                for label, hint in hints.items():
                    second = [0]

                    def hear(audio):
                        size = {"audio_ctx": min(1500, max(a.short, int(len(audio) / RATE * 50) + 100))} if a.short else {}
                        listen = lambda words: " ".join(s.text.strip() for s in model.transcribe(audio, initial_prompt=words, **size))  # noqa: E731, B023
                        if hint is not None:
                            return listen(hint)
                        text = speech._clean(listen(""))
                        if not speech_hints.suspects(text, NAMES):
                            return text
                        second[0] += 1
                        return speech_hints.settle(text, speech._clean(listen(speech_hints.prompt(NAMES))), NAMES)
                    took, bad, total, said, got, invented, shown = [], 0, 0, 0, 0, 0, []
                    for text, audio in clips:
                        began = time.perf_counter(); heard = hear(audio); took.append((time.perf_counter() - began) * 1000)
                        bad += wrong(text, heard); total += len(words(text))
                        want, have = names_in(text), names_in(heard)
                        said += len(want); got += len(want & have); invented += len(have - want)
                        if wrong(text, heard):
                            shown.append(f"      {text!r} -> {heard!r}")
                    ghosts = {k: hear(v) for k, v in other.items()}
                    ghost = sum(len(names_in(v)) for v in ghosts.values())
                    print(f"{name:<9} {threads:>2} threads  {label:<9} words wrong {100 * bad / total:4.1f} %  names {got}/{said}  names nobody said: speech {invented}, "
                          f"sounds {ghost}  ms median {statistics.median(took):.0f} slowest {max(took):.0f}"
                          + (f"  heard twice {second[0]}/{len(clips)}" if hint is None else ""), flush=True)
                    if a.show:
                        print("\n".join(shown[:14])); print("      sounds:", {k: v for k, v in ghosts.items() if v})
                del model
    finally:
        for b in busy:
            b.kill()


if __name__ == "__main__":
    main()
