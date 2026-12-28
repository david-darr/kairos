"""The listening protocol (2.4.0 audit, Voice verification): a blind, counterbalanced A/B sheet over the voice corpus, a place
to record what a listener heard, and the summary. Offline: it makes the sheet and reads the answers; it makes no sound.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\voice_listening.py sheet --a baseline --b natural --listeners 4 --seed 7 --out sheet.json
    .venv\\Scripts\\python.exe -B -X utf8 scripts\\voice_listening.py summary --sheet sheet.json --answers answers.json

`a` and `b` are the two conditions (any names: engines, voices, chunkings, the voice_natural flag). The sheet lists, for each
listener, every corpus item once, with the two conditions in a blind order (X and Y), balanced so each condition is first
equally often for each item across the listeners and for each listener across the items. The audio itself (one file per
item and condition) is made in a live run (scripts/voice_corpus.py --live) and named by `audio_name()`; that part, and the
listening, needs a live run and a person. The summary counts preferences per item kind, ties, and how many answers were
too few to say anything (it says "no result" below MIN_LISTENERS and never a winner it cannot support).
"""
import argparse
import json
import random
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import voice_corpus  # noqa: E402

MIN_LISTENERS = 4
SCALE = (1, 5)
QUESTIONS = ("natural", "clear", "pace")          # each 1 to 5 for the sound played, with the preference X, Y or tie


def audio_name(item_id: str, condition: str) -> str:
    return f"{item_id}__{condition}.wav"


def sheet(a: str, b: str, listeners: int, seed: int = 0, items: list = None) -> dict:
    if a == b:
        raise ValueError("the two conditions must differ")
    if listeners < 1:
        raise ValueError("at least one listener")
    items = [i for i in (items or voice_corpus.load()) if i["text"]]      # silence has nothing to listen to
    rng = random.Random(seed)
    rows = []
    for number in range(listeners):
        order = list(items)
        rng.shuffle(order)
        # Which condition is first depends on the item's place in the corpus and the listener, not on the shuffled order:
        # each item is first in each condition equally often across listeners, and each listener hears both equally.
        for item in order:
            a_first = (items.index(item) + number) % 2 == 0
            first, second = (a, b) if a_first else (b, a)
            rows.append({"listener": number + 1, "item": item["id"], "kind": item["kind"], "x": first, "y": second,
                         "x_file": audio_name(item["id"], first), "y_file": audio_name(item["id"], second)})
    return {"a": a, "b": b, "seed": seed, "listeners": listeners, "rows": rows, "questions": list(QUESTIONS), "scale": list(SCALE)}


def validate_answers(plan: dict, answers: list) -> list:
    """The problems with the answers (empty: fine). An answer is {listener, item, prefer: x|y|tie, x: {natural, clear, pace}, y: {...}}."""
    asked = {(r["listener"], r["item"]) for r in plan["rows"]}
    seen, problems = set(), []
    for one in answers:
        key = (one.get("listener"), one.get("item"))
        if key not in asked:
            problems.append(f"{key}: not on the sheet")
        elif key in seen:
            problems.append(f"{key}: answered twice")
        seen.add(key)
        if one.get("prefer") not in ("x", "y", "tie"):
            problems.append(f"{key}: prefer is x, y or tie")
        for side in ("x", "y"):
            for question in plan["questions"]:
                value = (one.get(side) or {}).get(question)
                if not isinstance(value, int) or isinstance(value, bool) or not SCALE[0] <= value <= SCALE[1]:
                    problems.append(f"{key}: {side}.{question} is {SCALE[0]} to {SCALE[1]}")
    return problems


def summary(plan: dict, answers: list) -> dict:
    problems = validate_answers(plan, answers)
    if problems:
        raise ValueError("; ".join(problems[:5]))
    rows = {(r["listener"], r["item"]): r for r in plan["rows"]}
    a, b = plan["a"], plan["b"]
    counts = {"overall": {a: 0, b: 0, "tie": 0}}
    scores = {a: {q: [] for q in plan["questions"]}, b: {q: [] for q in plan["questions"]}}
    for one in answers:
        row = rows[(one["listener"], one["item"])]
        winner = row[one["prefer"]] if one["prefer"] in ("x", "y") else "tie"
        counts["overall"][winner] += 1
        counts.setdefault(row["kind"], {a: 0, b: 0, "tie": 0})[winner] += 1
        for side in ("x", "y"):
            for question in plan["questions"]:
                scores[row[side]][question].append(one[side][question])
    listeners = len({one["listener"] for one in answers})
    mean = lambda values: round(sum(values) / len(values), 2) if values else None
    result = {"answers": len(answers), "listeners": listeners, "counts": counts,
              "means": {name: {q: mean(v) for q, v in per.items()} for name, per in scores.items()}}
    overall = counts["overall"]
    if listeners < MIN_LISTENERS:
        result["verdict"] = "no result"
        result["why"] = f"{listeners} listener(s); at least {MIN_LISTENERS} are needed before this says anything"
    elif overall[a] == overall[b]:
        result["verdict"] = "no difference heard"
    else:
        result["verdict"] = f"{a if overall[a] > overall[b] else b} preferred"
    return result


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = parser.add_subparsers(dest="command", required=True)
    make = sub.add_parser("sheet"); make.add_argument("--a", required=True); make.add_argument("--b", required=True)
    make.add_argument("--listeners", type=int, default=4); make.add_argument("--seed", type=int, default=0); make.add_argument("--out", required=True)
    report = sub.add_parser("summary"); report.add_argument("--sheet", required=True); report.add_argument("--answers", required=True)
    args = parser.parse_args(argv)
    if args.command == "sheet":
        Path(args.out).write_text(json.dumps(sheet(args.a, args.b, args.listeners, args.seed), indent=1), encoding="utf-8")
        print(f"sheet written to {args.out}: needs a live run for the audio and a person for the listening")
        return 0
    plan = json.loads(Path(args.sheet).read_text(encoding="utf-8"))
    print(json.dumps(summary(plan, json.loads(Path(args.answers).read_text(encoding="utf-8"))), indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
