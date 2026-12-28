"""Speaks the voice corpus with Kairos's own local voice (Kokoro), once as calls sound today and once with the natural
voice rules (core/voice_natural.py): clause cuts, capped joins, Kip's pace and, for the long answer, the short spoken form.
No model call and no network. One file per item and condition, named for the listening protocol, plus blind.wav (each
pair in a blind order with a gap) and key.json (which one was which; keep it from the listener).

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\voice_samples.py --onnx-dir <folder with kokoro-model.onnx> --out <folder>
"""
import argparse
import json
import os
import random
import sys
import tempfile
import time
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT), str(Path(__file__).resolve().parent)]
os.environ.setdefault("JARVIS_DATA_DIR", tempfile.mkdtemp(prefix="kairos-voice-"))

RATE = 24000
PAIRS = ("greeting", "venue-correction", "number", "date", "long-thought", "self-correction")


def pcm_of(wav: bytes) -> bytes:
    """Samples from the engine's answer, whether it is a WAV file or bare 16-bit PCM."""
    if wav[:4] != b"RIFF":
        return wav
    import io
    with wave.open(io.BytesIO(wav)) as f:
        assert (f.getframerate(), f.getnchannels(), f.getsampwidth()) == (RATE, 1, 2), f.getparams()
        return f.readframes(f.getnframes())


def save(path: Path, pcm: bytes) -> None:
    with wave.open(str(path), "wb") as f:
        f.setnchannels(1), f.setsampwidth(2), f.setframerate(RATE)
        f.writeframes(pcm)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--onnx-dir", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--voice")
    parser.add_argument("--seed", type=int, default=7)
    args = parser.parse_args()
    from core import kokoro_voice, speech_optional, voice_natural, voice_style
    import voice_corpus
    from voice_listening import audio_name
    speech_optional.OPTIONAL_DIR = args.onnx_dir           # read only
    ok, why = kokoro_voice.ready()
    if not ok:
        sys.exit(f"The local voice is not available: {why}")
    voice = args.voice or kokoro_voice.voices()[0]["id"]
    kokoro_voice.warm()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    pace = voice_natural.profile("kip")["pace"]
    rows, made = [], {}
    for item in voice_corpus.load(voice_corpus.CORPUS):
        if item["locale"] != "en" or not item["text"]:
            continue
        for condition in ("today", "natural"):
            natural = condition == "natural"
            text = voice_style.strip_for_speech(item["text"])
            if natural and item["kind"] == "long thought":
                text = voice_natural.spoken_projection(item["text"])
            clauses = voice_corpus.cut(text, "en", "clauses" if natural else "sentences")
            started, first, pcm = time.monotonic(), None, b""
            for clause in clauses:
                piece = pcm_of(kokoro_voice.synthesize(clause, voice, pace if natural else 1.0))
                first = first or time.monotonic() - started
                pcm = voice_natural.join(pcm, piece, RATE) if natural and pcm else pcm + piece
            save(out / audio_name(item["id"], condition), pcm)
            made[item["id"], condition] = pcm
            rows.append({"id": item["id"], "condition": condition, "clauses": clauses, "first_audio_s": round(first, 2),
                         "made_in_s": round(time.monotonic() - started, 2), "length_s": round(len(pcm) / 2 / RATE, 2)})
    rng, key, blind = random.Random(args.seed), [], b""
    for number, name in enumerate(PAIRS, 1):
        order = ["today", "natural"]
        rng.shuffle(order)
        key.append({"pair": number, "item": name, "first": order[0], "second": order[1]})
        blind += made[name, order[0]] + bytes(2 * RATE) + made[name, order[1]] + bytes(2 * RATE * 5 // 2)
    save(out / "blind.wav", blind)
    (out / "key.json").write_text(json.dumps(key, indent=1), encoding="utf-8")
    (out / "rows.json").write_text(json.dumps({"voice": voice, "device": kokoro_voice.device(), "rows": rows}, indent=1), encoding="utf-8")
    for row in rows:
        print(row["id"], row["condition"], len(row["clauses"]), row["first_audio_s"], row["length_s"])
    print("blind.wav", round(len(blind) / 2 / RATE, 1), "s")


if __name__ == "__main__":
    main()
