"""A repeatable voice corpus (2.4.0 audit, Voice §1 and verification): the same twelve kinds of sentence (greeting, question,
venue correction, file name, number, date, acronym, short refusal, long thought, self-correction, silence, interruption) run
through the same path every time, one variable changed per pass.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\voice_corpus.py                 offline: the text path and a stand-in voice
    .venv\\Scripts\\python.exe -B -X utf8 scripts\\voice_corpus.py --out report.json

What runs for real, offline: the spoken-text clean-up (core/voice_style.py), the projection and the locale clause buffer
(core/voice_natural.py), the join (core/voice_natural.py), and a check that no number, date, name or negation changed on the
way. The voice itself is a stand-in with a fixed speed, so durations are arithmetic, not sound. The same corpus through a
real engine, and how it sounds, needs a live run (`--live` prints what it would do and exits; it makes no call).

A pass is a baseline with exactly one setting changed: `voice` (the same words across voices) or `chunking` (the same voice
with different clause cuts). `plan()` refuses a pass that changes two.
"""
import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from core import voice_natural, voice_style  # noqa: E402

CORPUS = ROOT / "scripts" / "fixtures" / "voice-corpus.json"
KINDS = ("greeting", "question", "venue correction", "file name", "number", "date", "acronym", "short refusal",
         "long thought", "self-correction", "silence", "interruption")
BASELINE = {"voice": "standin-a", "chunking": "clauses", "projection": False}
VOICES = ("standin-a", "standin-b")
CHUNKINGS = {"clauses": "locale clause buffer", "sentences": "whole sentences only", "fixed": "fixed 40-character cuts"}
SPEED = {"standin-a": 15.0, "standin-b": 12.0}        # characters per second of the stand-in voices
_NUMBER = re.compile(r"\$?\d[\d,.:]*\d|\d")
_NEGATION = re.compile(r"\b(?:not|no|never|cannot|can't|won't|don't|without|nicht|kein|nunca)\b", re.I)
_NAME = re.compile(r"(?<=[a-z,] )[A-Z][a-z]+")


def load(path: Path = CORPUS) -> list:
    items = json.loads(path.read_text(encoding="utf-8"))
    kinds = {item["kind"] for item in items}
    missing = [k for k in KINDS if k not in kinds]
    if missing:
        raise ValueError(f"the corpus lacks: {', '.join(missing)}")
    return items


def plan(changes: list) -> list:
    """The passes to run: the baseline, then one pass per entry in `changes`, each a dict of exactly one setting changed."""
    passes = [{"name": "baseline", **BASELINE}]
    for change in changes:
        if len(change) != 1 or next(iter(change)) not in BASELINE:
            raise ValueError("a pass changes exactly one setting of: " + ", ".join(BASELINE))
        key, value = next(iter(change.items()))
        if value == BASELINE[key]:
            raise ValueError(f"{key}={value!r} is the baseline: nothing changes")
        passes.append({"name": f"{key}={value}", **BASELINE, key: value})
    return passes


def cut(text: str, locale: str, how: str) -> list:
    if how == "sentences":
        return [s for s in re.split(r"(?<=[.!?])\s+(?=[A-Z])", text.strip()) if s]
    if how == "fixed":
        words, out, line = text.split(), [], ""
        for word in words:
            if line and len(line) + 1 + len(word) > 40:
                out.append(line); line = word
            else:
                line = f"{line} {word}".strip()
        return out + ([line] if line else [])
    buffer = voice_natural.ClauseBuffer(locale)
    return [c for step in range(0, len(text), 7) for c in buffer.feed(text[step:step + 7])] + buffer.finish()


def facts(text: str) -> dict:
    return {"numbers": sorted(_NUMBER.findall(text)), "negations": sorted(m.lower() for m in _NEGATION.findall(text)),
            "names": sorted(_NAME.findall(text))}


def preserved(written: str, spoken: str) -> list:
    """What changed between the written answer's facts and the spoken ones: an empty list means nothing was altered or lost."""
    was, now = facts(written), facts(spoken)
    return [kind for kind in was if was[kind] != now[kind]]


def run_item(item: dict, settings: dict) -> dict:
    written = item["text"]
    if item.get("interrupt_after_words"):
        words = written.split()
        spoken = " ".join(words[:item["interrupt_after_words"]])
    else:
        spoken = written
    spoken = voice_style.strip_for_speech(spoken)
    if settings["projection"]:
        spoken = voice_natural.spoken_projection(spoken, verified=True)
    clauses = cut(spoken, item["locale"], settings["chunking"]) if spoken else []
    seconds = [len(c) / SPEED[settings["voice"]] for c in clauses]
    altered = [] if settings["projection"] else preserved(spoken_source(item), " ".join(clauses))
    return {"id": item["id"], "kind": item["kind"], "clauses": len(clauses), "first_clause_words": len(clauses[0].split()) if clauses else 0,
            "first_clause_s": round(seconds[0], 2) if seconds else 0.0, "total_s": round(sum(seconds), 2),
            "altered": altered, "silent": not clauses}


def spoken_source(item: dict) -> str:
    words = item["text"].split()
    cut_at = item.get("interrupt_after_words")
    return voice_style.strip_for_speech(" ".join(words[:cut_at]) if cut_at else item["text"])


def run(changes: list = (), path: Path = CORPUS) -> dict:
    items = load(path)
    report = {"passes": []}
    for settings in plan(list(changes)):
        rows = [run_item(item, settings) for item in items]
        report["passes"].append({"settings": settings, "rows": rows,
                                 "altered": sum(bool(r["altered"]) for r in rows),
                                 "first_clause_s_max": max(r["first_clause_s"] for r in rows)})
    return report


DEFAULT_CHANGES = [{"voice": "standin-b"}, {"chunking": "sentences"}, {"chunking": "fixed"}, {"projection": True}]


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--out", help="write the report here as JSON")
    parser.add_argument("--live", action="store_true", help="what a run through a real voice would do (makes no call)")
    args = parser.parse_args(argv)
    if args.live:
        print("A live run speaks every item through the chosen engine (core/call_voices.pcm), records first audio and the clause "
              "gaps, and saves the audio for the listening protocol (scripts/voice_listening.py). It needs the engine and a "
              "listener: needs a live run.")
        return 0
    report = run(DEFAULT_CHANGES)
    for one in report["passes"]:
        print(f"{one['settings']['name']:<22} altered facts in {one['altered']} item(s); slowest first clause {one['first_clause_s_max']} s")
    if args.out:
        Path(args.out).write_text(json.dumps(report, indent=1), encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
