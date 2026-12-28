"""Studio quality evaluation, change set H (2.4.0): the cross-provider contract suite and the review sheets.

Offline (the default) every scenario of the zip's contract suite that can be replayed is run against each transport
with scripted model answers, in a throwaway data folder: no network, no model, no cost. Each cell records the
scenario, the transport, the mode (replay), the fixture version, the normalized result, elapsed time, usage
("unknown" when the answer carries none, never zero), whether images were sent and a sanitized error category. Results
compare by meaning (one draft, valid project, locks kept, one repair at most), never by identical words.

Scenarios that need a real client (vision style analysis, switching connection after a plan) are listed in the
matrix as "needs a live run", never as passed.

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\studio_eval.py --out <folder>

writes parity.json, parity.md, review-sheet.csv (blind: providers appear as letters) and review-key.json (which letter
is which; keep it away from the reviewers).

Live runs are paid model calls on real connections. They run only with --live, at least one --endpoint and
--budget-calls, and only after David's yes. Each endpoint gets the plain-idea scenario once. A live run uses this
install's own data folder and connections: it makes one temporary project per endpoint and deletes it after.
"""
from __future__ import annotations

import argparse
import asyncio
import csv
import json
import os
import random
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

FIXTURE_VERSION = 1
TRANSPORTS = ("claude_login", "codex_login", "anthropic_api", "openai_api")
CRITERIA = ("story clarity", "accuracy of on-screen UI", "composition", "readable text", "motion continuity",
            "sound alignment", "reference fidelity", "editability")
LIVE_ONLY = {"vision_style_analysis": "Vision-enabled style analysis: needs each real client's image input.",
             "switch_after_plan": "Switch connection after a plan: needs two real connections."}
BRIEF = "A 12-second launch film for Kairos: one idea, then where to try it."
LOCKS = ("Say Kairos exactly once on screen", "End on the line Try it")
GOOD = {"version": 1, "shots": [
    {"id": "hook", "kind": "title", "seconds": 4, "text": "Kairos", "takeaway": "What it is"},
    {"id": "proof", "kind": "statement", "seconds": 4, "text": "One chat makes the ad and the site"},
    {"id": "close", "kind": "end", "seconds": 4, "text": "Try it"}]}


class Revoked(PermissionError):
    pass


class Scripted:
    """A transport's stand-in: answers in order, counts calls, raises an item that is an exception."""

    def __init__(self, transport, *answers):
        self.transport, self.answers, self.calls, self.prompts = transport, list(answers), 0, []

    async def __call__(self, text, endpoint_id=None):
        self.calls += 1
        self.prompts.append(text)
        if not self.answers:
            raise AssertionError("more model calls than the scenario allows")
        answer = self.answers.pop(0)
        if isinstance(answer, BaseException):
            raise answer
        return answer if isinstance(answer, str) else json.dumps(answer)


def _project():
    from core import video_store
    return video_store.create(title="Eval", look="sport", bpm=120, fps=30, aspects=["16:9"], owner="eval",
                              beats=[{"id": "title", "kind": "title", "bars": 1, "text": "Start"},
                                     {"id": "end", "kind": "end", "bars": 1, "text": "End"}])


def _plan(project, model, **kw):
    from core import video_storyboard
    return asyncio.run(video_storyboard.plan(BRIEF, project, seconds=12, aspect="16:9", model=model, locks=LOCKS, **kw))


def _check(condition, detail):
    if not condition:
        raise AssertionError(detail)


def plain_idea(transport):
    from core import video_storyboard, video_store
    project, model = _project(), Scripted(transport, GOOD)
    result = _plan(project, model)
    _check(result["seconds"] == 12, f"runtime {result['seconds']} s, not 12")
    _check(all(lock in model.prompts[0] for lock in LOCKS), "a lock was missing from the request")
    saved = video_storyboard.apply(project["id"], result["beats"], project["version"])
    video_store.validate(saved)
    return {"calls": model.calls, "shots": len(result["shots"])}


def text_only(transport):
    """A text-only model plans; manual editing and local checks need no model at all."""
    from core import video_storyboard, video_tools, video_store
    project, model = _project(), Scripted(transport, GOOD)
    result = _plan(project, model, handles=())
    saved = video_storyboard.apply(project["id"], result["beats"], project["version"])
    edited = video_tools.edit(saved, [{"op": "set", "id": "proof", "field": "text", "value": "Edited by hand"}])
    video_store.save(project["id"], edited)
    _check(model.calls == 1, "editing by hand called the model")
    return {"calls": model.calls}


def bad_answer(transport):
    from core import video_storyboard, video_store
    project = _project()
    model = Scripted(transport, "not json", GOOD)
    _plan(project, model)
    _check(model.calls == 2, "a bad answer was not repaired exactly once")
    _check(all(lock in model.prompts[1] for lock in LOCKS), "the repair dropped a lock")
    twice = Scripted(transport, "not json", {"version": 1, "shots": [{"id": "x", "kind": "explosion", "seconds": 4}]})
    try:
        _plan(project, twice)
        raise AssertionError("two bad answers were accepted")
    except video_storyboard.PlanError:
        pass
    _check(twice.calls == 2, "more than one repair")
    _check(video_store.get(project["id"])["version"] == project["version"], "a failed plan changed the project")
    return {"calls": model.calls + twice.calls}


def access_revoked(transport):
    from core import video_store
    project, model = _project(), Scripted(transport, Revoked("access revoked"), GOOD)
    try:
        _plan(project, model)
        raise AssertionError("planning went on after access was revoked")
    except PermissionError:
        pass
    _check(model.calls == 1, "a call was made after access was revoked")
    _check(video_store.get(project["id"])["version"] == project["version"], "the project changed")
    return {"calls": model.calls, "stopped": True}


def long_prompt(transport):
    from core import video_storyboard
    project = _project()
    locks = tuple(f"Lock {i}: keep line {i}" for i in range(12))
    model = Scripted(transport, "not json", GOOD)
    asyncio.run(video_storyboard.plan("word " * 790, project, seconds=12, aspect="16:9", model=model, locks=locks))
    _check(all(all(lock in p for lock in locks) for p in model.prompts), "a lock was dropped from a long request")
    return {"calls": model.calls, "prompt_chars": max(len(p) for p in model.prompts)}


def offline_after_plan(transport):
    from core import video_storyboard, video_tools, video_store
    project = _project()
    result = _plan(project, Scripted(transport, GOOD))
    offline = Scripted(transport, ConnectionError("model offline"))
    saved = video_storyboard.apply(project["id"], result["beats"], project["version"])
    video_store.save(project["id"], video_tools.edit(saved, [{"op": "set", "id": "close", "field": "bars", "value": 2}]))
    _check(offline.calls == 0, "local work called the model")
    return {"calls": 1}


def replay_without_model(transport):
    """A fixed validated plan and fixed settings replay with no model call."""
    from core import video_storyboard
    project = _project()
    beats, _ = video_storyboard.compile_beats(GOOD, project, 12)
    saved = video_storyboard.apply(project["id"], beats, project["version"])
    _check([b["id"] for b in saved["beats"]] == ["hook", "proof", "close"], "the replay changed the shots")
    return {"calls": 0}


SCENARIOS = {"plain_idea": plain_idea, "text_only": text_only, "bad_answer": bad_answer, "access_revoked": access_revoked,
             "long_prompt": long_prompt, "offline_after_plan": offline_after_plan, "replay_without_model": replay_without_model}


def _category(error) -> str:
    """A sanitized error class: never the message, which can carry account or prompt text."""
    return type(error).__name__


def run_offline() -> list[dict]:
    cells = []
    for name, scenario in SCENARIOS.items():
        for transport in TRANSPORTS:
            started = time.perf_counter()
            cell = {"scenario": name, "transport": transport, "mode": "replay", "model": "scripted",
                    "fixture_version": FIXTURE_VERSION, "images_sent": False, "usage": "unknown"}
            try:
                cell.update(result="pass", detail=scenario(transport), error=None)
            except Exception as error:   # one failed cell never hides the others
                cell.update(result="fail", detail=str(error)[:200] if isinstance(error, AssertionError) else None,
                            error=_category(error))
            cell["elapsed_ms"] = round((time.perf_counter() - started) * 1000, 1)
            cells.append(cell)
    for name, why in LIVE_ONLY.items():
        for transport in TRANSPORTS:
            cells.append({"scenario": name, "transport": transport, "mode": "not run", "result": "needs a live run",
                          "detail": why, "fixture_version": FIXTURE_VERSION, "usage": "unknown", "images_sent": False})
    return cells


def matrix_markdown(cells) -> str:
    scenarios = list(dict.fromkeys(c["scenario"] for c in cells))
    lines = [f"# Studio contract parity (fixture {FIXTURE_VERSION})", "",
             "Replay cells use scripted answers: they prove Kairos's side of the contract, not any model's quality. "
             "Cells marked \"needs a live run\" were not run.", "",
             "| Scenario | " + " | ".join(TRANSPORTS) + " |", "|---|" + "---|" * len(TRANSPORTS)]
    for s in scenarios:
        row = {c["transport"]: c["result"] for c in cells if c["scenario"] == s}
        lines.append(f"| {s} | " + " | ".join(row.get(t, "") for t in TRANSPORTS) + " |")
    failed = [c for c in cells if c["result"] == "fail"]
    lines += ["", f"{sum(c['result'] == 'pass' for c in cells)} passed, {len(failed)} failed, "
              f"{sum(c['result'] == 'needs a live run' for c in cells)} need a live run."]
    lines += [f"- FAIL {c['scenario']} on {c['transport']}: {c.get('error')} {c.get('detail') or ''}".rstrip() for c in failed]
    return "\n".join(lines) + "\n"


def review_sheet(briefs, providers, seed):
    """Blind review rows: each brief once per provider, providers shown as letters in a shuffled order."""
    order = list(providers)
    random.Random(seed).shuffle(order)
    key = {chr(65 + i): p for i, p in enumerate(order)}
    rows = [{"brief": b, "provider": letter, **{c: "" for c in CRITERIA}, "missing hard constraints": "",
             "unintended data transfer": "", "notes": ""} for b in briefs for letter in key]
    return rows, key


def write(out, cells, seed=None):
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    (out / "parity.json").write_text(json.dumps({"fixture_version": FIXTURE_VERSION, "cells": cells}, indent=2), encoding="utf-8")
    (out / "parity.md").write_text(matrix_markdown(cells), encoding="utf-8")
    rows, key = review_sheet(["launch-12s"], TRANSPORTS, seed if seed is not None else random.SystemRandom().randrange(1 << 30))
    with open(out / "review-sheet.csv", "w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    (out / "review-key.json").write_text(json.dumps(key, indent=2), encoding="utf-8")
    return out


def run_live(endpoints, budget):
    """The plain-idea scenario once per endpoint on this install's real connections. Paid; needs David's yes."""
    from core import video_agent, video_store
    if not endpoints or budget < 1:
        raise SystemExit("A live run needs at least one --endpoint and --budget-calls of 1 or more.")
    cells, spent = [], 0
    for endpoint in endpoints:
        project = _project()
        calls = {"n": 0}

        async def counted(text, endpoint_id=None):
            nonlocal spent
            if spent >= budget:
                raise RuntimeError("budget reached")
            spent += 1
            calls["n"] += 1
            return await video_agent.ask_model(text, endpoint_id)
        started = time.perf_counter()
        cell = {"scenario": "plain_idea", "transport": endpoint, "mode": "live", "fixture_version": FIXTURE_VERSION,
                "images_sent": False, "usage": "unknown"}
        try:
            result = _plan(project, counted, endpoint_id=endpoint)
            cell.update(result="pass" if result["seconds"] == 12 else "fail", detail={"calls": calls["n"], "seconds": result["seconds"]})
        except Exception as error:
            cell.update(result="fail", error=_category(error), detail={"calls": calls["n"]})
        finally:
            video_store.delete(project["id"])
        cell["elapsed_ms"] = round((time.perf_counter() - started) * 1000, 1)
        cells.append(cell)
    return cells


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--out", required=True)
    parser.add_argument("--live", action="store_true", help="paid model calls on real connections; needs David's yes")
    parser.add_argument("--endpoint", action="append", default=[])
    parser.add_argument("--budget-calls", type=int, default=0)
    parser.add_argument("--seed", type=int)
    args = parser.parse_args(argv)
    if args.live:
        cells = run_live(args.endpoint, args.budget_calls)
    else:
        from scripts.test_data_support import TestDataDirectory
        folder = TestDataDirectory(prefix="studio-eval-")   # removed when this run ends
        os.environ["JARVIS_DATA_DIR"] = folder.name
        cells = run_offline()
    out = write(args.out, cells, args.seed)
    print(matrix_markdown(cells))
    print(f"Written to {out}")
    return 1 if any(c["result"] == "fail" for c in cells) else 0


if __name__ == "__main__":
    sys.exit(main())
