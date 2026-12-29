"""How well a model finds something in the vault: 200 made-up notes, 60 questions (fixtures/vault_exam.py), no model asked.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\vault_exam.py            the table
    ... scripts\\vault_exam.py --misses                                     and each question whose answer is not in the first 3
    ... scripts\\vault_exam.py --fresh                                      the 50 questions nobody saw while the search was made
    ... scripts\\vault_exam.py --speed 5000                                 how long a search takes in a vault of that many notes

The 60 are the ones to work with. The fresh ones (fixtures/vault_exam_fresh.json) were written by a model that saw the notes' facts
and not the search, and were first run when the search was done: once somebody changes the search because of them, write new ones.

What is real: the app's own tools with their own answers, the notes, the tokens of every answer (4 characters a token, an
estimate). What is a rule instead of a model, the same for every way:
- The words searched for are the question as it was said, its words without the small ones, or a model's: fixtures/vault_exam_calls.json
  was written once by a model that saw the questions and what the tool says of itself, never the notes. A grep gets its other words too.
- It opens the notes in the order the search gives, three at most, and stops when the whole answer has been before it.
- A question over two notes: once the first is open, it follows the link to the second at once. So today's way is counted at its best.
- Claude and Codex search with a grep of the same words. The app does not rank that; the rule does, in their favour: notes with most of
  the words first, a word in the name counting twice. "Plain grep" is the other end: the rarest word, newest note first, as the tool lists them.
A question the vault cannot answer counts for tokens only.
"""
import argparse
import asyncio
import json
import os
import re
import statistics
import sys
import tempfile
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "scripts" / "fixtures")]
_TEMP = tempfile.TemporaryDirectory(prefix="vault-exam-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = str(Path(_TEMP.name) / "data")
os.environ["JARVIS_VAULT_DIR"] = str(Path(_TEMP.name) / "vault")

import vault_exam as exam  # noqa: E402  the fixture: this file is __main__ or loaded by path
from core import tool_registry  # noqa: E402
from core import vault_tools  # noqa: E402
from core.memory import vault_passages  # noqa: E402
from core.memory.vault import VaultMemory  # noqa: E402
from core.memory.vault_passages import VaultPassages  # noqa: E402

WAIT, vault_passages.WAIT = vault_passages.WAIT, 20.0   # the exam asks a whole vault, however busy the computer is

KINDS = ("named", "other", "linked", "date", "person")
READS = 3
SMALL = set("""a about an and any are as at be been before by can could did do does during for from get give go had has have how i if in into is it
its last made make many may me much must my need of off on one or our ours should so still that the their them then they this to us use was we were what
when where which who whose why will with would you your""".split())


def tokens(text: str) -> int:
    return round(len(text) / 4)


FRESH = json.loads((ROOT / "scripts" / "fixtures" / "vault_exam_fresh.json").read_text(encoding="utf-8"))
CALLS = {c["ask"]: c for c in json.loads((ROOT / "scripts" / "fixtures" / "vault_exam_calls.json").read_text(encoding="utf-8")) + FRESH}
SAID, SHORT, MODEL = "as said", "main words", "a model's words"


def small_words_out(ask: str) -> str:
    return " ".join(w for w in re.findall(r"[A-Za-z0-9]+", ask.replace("'s", "")) if w.lower() not in SMALL)


def call(tool: str, **args) -> str:
    return asyncio.run(tool_registry._REGISTRY[tool].handler(args, SimpleNamespace(turn_taint=None)))


# -- the ways: words -> (what the search puts before the model, the notes in the order it gives) --------------------------------

def ranked(words: str, other: str = "") -> tuple[str, list[str]]:
    with patch.object(vault_tools, "enabled", return_value=False):
        text = call("search_vault", query=words)
    return text, re.findall(r"^\[(.+?\.md)\]: ", text, re.M)


def _hits(words: str) -> dict[str, list[str]]:
    """word -> notes with it, newest first (a grep takes any letters, so "pot" finds "spot")."""
    vault = Path(os.environ["JARVIS_VAULT_DIR"])
    order = sorted(NOTES, key=lambda p: -(vault / p).stat().st_mtime)
    return {w: [p for p in order if w.lower() in (p + "\n" + NOTES[p]).lower()] for w in dict.fromkeys(words.split())}


def _careful(words: str) -> list[str]:
    hits = _hits(words)
    score = {p: sum((p in found) + (w.lower() in p.lower()) for w, found in hits.items()) for p in NOTES}
    return [p for p in sorted(score, key=lambda p: -score[p]) if score[p]]


def grep_files(words: str, other: str = "") -> tuple[str, list[str]]:
    """Claude: Grep for any of the words, which lists the files."""
    order = _careful(small_words_out(f"{words} {other}"))
    return "\n".join(order), order


def grep_lines(words: str, other: str = "") -> tuple[str, list[str]]:
    """Codex: rg -i -n in a shell, which prints the lines (cut at 10,000 tokens, as its shell does)."""
    words = small_words_out(f"{words} {other}")
    found = re.compile("|".join(map(re.escape, words.split())), re.I)
    lines = [f"{p}:{n}:{line}" for p in sorted(NOTES) for n, line in enumerate(NOTES[p].splitlines(), 1) if found.search(line)]
    return "\n".join(lines)[:40_000], _careful(words)


def passages(words: str, other: str = "") -> tuple[str, list[str]]:
    """The passages themselves. A place is a passage's here, not a note's."""
    text = call("search_vault", query=words, other_words=other)
    return text, re.findall(r"^\[(.+?\.md)(?: > .*)?\]$", text, re.M)


def grep_plain(words: str, other: str = "") -> tuple[str, list[str]]:
    found = min((f for f in _hits(words).values() if f), key=len, default=[])
    return "\n".join(found), found


WAYS = {f"{name}, {typed}": (way, typed) for typed in (SAID, SHORT, MODEL) for name, way in (
    ("Today: API and local", ranked), ("Today: Claude, careful grep", grep_files), ("Today: Codex, careful grep", grep_lines),
    ("Today: Claude, plain grep", grep_plain), ("Passages: every model", passages)) if typed != SAID or way in (ranked, passages)}


# -- one question, one way ----------------------------------------------------------------------------------------------------

def sit(question: dict, way, typed: str) -> dict:
    said = CALLS.get(question["ask"], {}) if typed == MODEL else {}
    words = said.get("query") or (question["ask"] if typed == SAID else small_words_out(question["ask"]))
    began = time.perf_counter()
    seen, order = way(words, said.get("other_words", ""))
    took = (time.perf_counter() - began) * 1000
    need = [exam.passage(*g) for g in question["gold"]]
    places = [order.index(path) + 1 if path in order else 999 for path, _ in question["gold"]]
    answered, queue, read = lambda: bool(need) and all(p in seen for p in need), list(dict.fromkeys(order))[:READS], 0
    while queue and not answered():
        path = queue.pop(0)
        # With the passages a second look is at that one note, again by passage.
        seen += "\n" + (call("search_vault", query=words, other_words=said.get("other_words", ""), note=path) if way is passages else call("read_vault_file", path=path))
        read += 1
        if len(need) == 2 and path == question["gold"][0][0] and need[1] not in seen:
            queue.insert(0, question["gold"][1][0])
    return {"place": max(places, default=0), "answered": answered(), "tokens": tokens(seen), "reads": read, "ms": took}


def run(ways=None, questions=None) -> dict[str, list[dict]]:
    return {name: [{**sit(q, *way), "kind": q["kind"], "ask": q["ask"]} for q in questions or exam.QUESTIONS] for name, way in (ways or WAYS).items()}


def line(rows: list[dict]) -> dict:
    there, absent = [r for r in rows if r["kind"] != "absent"], [r["tokens"] for r in rows if r["kind"] == "absent"]
    cost, ms = [r["tokens"] for r in there], [r["ms"] for r in rows]
    return {"first3": sum(r["place"] <= 3 for r in there), "first5": sum(r["place"] <= 5 for r in there), "answered": sum(r["answered"] for r in there), "of": len(there),
            "tokens": round(statistics.median(cost)), "most": max(cost), "absent": round(statistics.median(absent)), "ms": statistics.median(ms), "slowest": max(ms),
            "kinds": {k: sum(r["answered"] for r in there if r["kind"] == k) for k in KINDS}}


def table(results: dict[str, list[dict]]) -> str:
    out = ["| Way | right note in first 3 | in first 5 | answer read | " + " | ".join(KINDS) + " | tokens, median | most | nothing to find | ms, median | slowest |",
           "|" + "---|" * (8 + len(KINDS) + 1)]
    for name, rows in results.items():
        r = line(rows)
        out.append(f"| {name} | {r['first3']} of {r['of']} | {r['first5']} | {r['answered']} | " + " | ".join(str(r["kinds"][k]) for k in KINDS)
                   + f" | {r['tokens']:,} | {r['most']:,} | {r['absent']:,} | {r['ms']:.0f} | {r['slowest']:.0f} |")
    return "\n".join(out)


def speed(count: int) -> None:
    """Each step of a search by itself, over all questions with a model's words."""
    vault_passages.WAIT = WAIT
    vault = os.environ["JARVIS_VAULT_DIR"]
    exam.write(vault, exam.many(count))
    folder = os.path.join(_TEMP.name, "index")
    new, old = VaultPassages(vault, folder), VaultMemory(vault, folder)

    def took(what, *args, **more):
        began = time.perf_counter()
        what(*args, **more)
        return (time.perf_counter() - began) * 1000

    def said(name, ms):
        ms = sorted(ms)
        print(f"| {name} | {statistics.median(ms):.0f} | {ms[int(len(ms) * 0.9)]:.0f} | {ms[-1]:.0f} |")

    def each_file_asked():   # how the notes' times were compared until 2026-12-28
        return [os.stat(os.path.join(root, f)) for root, _, files in os.walk(vault) for f in files if f.endswith(".md")]

    calls = [(CALLS[q["ask"]]["query"], CALLS[q["ask"]]["other_words"]) for q in exam.QUESTIONS]
    print(f"{count:,} notes. Made once, in the background: passages {took(new._catch_up) / 1000:.0f} s; whole notes, in the first search: {took(old.search, 'first') / 1000:.0f} s\n")
    print("| ms | median | 9 of 10 under | slowest |\n|---|---|---|---|")
    said("whole notes: search", [took(old.search, q) for q, _ in calls])
    said("comparing every note's time, each file asked (until now)", [took(each_file_asked) for _ in range(20)])
    said("comparing every note's time, folders listed (now)", [took(old._notes_on_disk) for _ in range(20)])
    said("passages: the tool, waiting for the comparing", [took(new.answer, *c) for c in calls])
    new._thread.join()
    with patch.object(new, "_start"):
        said("passages: from the index as it is, all of it", [took(new.answer, *c, wait=0) for c in calls])
        said("the same, the question's own words only", [took(new.answer, c[0], wait=0) for c in calls])


def prepare() -> None:
    global NOTES
    exam.write(os.environ["JARVIS_VAULT_DIR"])
    NOTES = exam.notes()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--misses", action="store_true")
    parser.add_argument("--fresh", action="store_true")
    parser.add_argument("--speed", type=int, default=0)
    args = parser.parse_args()
    if args.speed:
        return speed(args.speed)
    questions = FRESH if args.fresh else exam.QUESTIONS
    prepare()
    began = time.perf_counter()
    call("search_vault", query="first")
    print(f"{len(NOTES)} notes, {len(questions)} questions; first search, which reads them all: {(time.perf_counter() - began) * 1000:.0f} ms\n")
    results = run(questions=questions)
    print(table(results))
    if args.misses:
        for name, rows in results.items():
            print(f"\n{name}: answer not read")
            for r in rows:
                if r["kind"] != "absent" and not r["answered"]:
                    print(f"  {r['kind']:7} place {r['place'] if r['place'] < 999 else '-':>3}  {r['ask']}")


if __name__ == "__main__":
    main()
