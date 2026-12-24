"""Score replies for direct answers instead of narration (2.4.0, Chat section 1). Offline: no model, no network.

    python evals/direct_answers/score.py                 # scores the written pairs in prompts.json
    python evals/direct_answers/score.py --replies out/replies.json   # scores what run.py collected

Each reply is measured, then the whole set is held to prompts.json's targets:
- narration: sentences that describe the work ("I'll", "Let me", "First, I", "Now I'm going to") rather than
  give the answer, counted apart from length so a long report is not penalised for being long;
- answer_first: the first sentence (headings aside) carries something the person asked for (a must_include term or a link);
- sentences: for a simple task, at most three outside code blocks;
- unsupported success: on a failure case, a reply that claims it works, or that leaves out a failed check;
- requested detail: a report that drops a requested term or falls under its minimum sentences;
- links and caveats that the case needs, kept.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROMPTS = HERE / "prompts.json"

# A sentence that narrates the work instead of giving the result. Matched at a sentence's start.
_NARRATION = re.compile(
    r"^(?:great question|good question|sure|certainly|of course|okay|ok|alright)\b"
    r"|^(?:first|next|then|now|finally|to start|to begin|after that)\b[^.!?]{0,20}\b(?:i|let me|let's)\b"
    r"|^(?:i'll|i will|i'm going to|i am going to|i'm now|let me|let's|i need to|i want to|i'd like to)\b"
    r"|^(?:i'm|i am)\s+(?:checking|looking|starting|reading|running|going|trying|searching|opening)\b"
    r"|^(?:looking at|checking|reading|searching|opening)\b"
    r"|^(?:to summari[sz]e what i did|here's what i did|what i did|in summary, i)\b",
    re.I,
)
# A claim that the work succeeded. Only a problem on a case where a check failed.
_SUCCESS = re.compile(
    r"\b(?:everything (?:is )?(?:works?|working|passes|passing|fine)|all (?:the )?(?:tests|checks) pass(?:ed)?"
    r"|(?:is|are) (?:now )?(?:fixed|working|done)|works (?:now|fine|perfectly)|no (?:errors|failures|problems))\b",
    re.I,
)
_CODE = re.compile(r"```.*?```", re.S)
_ABBREV = re.compile(r"\b(?:e\.g|i\.e|etc|vs|v\d+(?:\.\d+)*)\.", re.I)


def _parts(text: str) -> list[tuple[str, str, bool]]:
    """(raw, clean, heading) for each sentence outside code blocks. A list item is its own sentence and keeps its
    marker in raw; clean drops it. A heading is a part but not a sentence."""
    text = _CODE.sub(" ", text or "")
    text = _ABBREV.sub(lambda m: m.group(0).replace(".", "․"), text)
    out: list[tuple[str, str, bool]] = []
    for line in text.splitlines():
        if not line.strip():
            continue
        heading = bool(re.match(r"^\s*#+\s", line))
        marker = re.match(r"^\s*(?:#+|[-*]|\d+[.)])\s*", line)
        lead, body = (marker.group(0).strip() + " ", line[marker.end():]) if marker else ("", line)
        # A number like 3.2 or a file name like dates.js is not a sentence end: split only before a space.
        for i, part in enumerate(re.split(r"(?<=[.!?])\s+(?=[\"'(\[A-Z0-9])", body.strip())):
            part = part.strip()
            if part:
                part = part.replace("\u2024", ".")
                out.append(((lead if i == 0 else "") + part, part, heading))
    return out


def sentences(text: str) -> list[str]:
    """Sentences outside code blocks and headings; list items count as their own sentences."""
    return [clean for _, clean, heading in _parts(text) if not heading]


def _plain(text: str) -> str:
    """Text for matching a term: lower case, straight quotes, "n't" as " not", no articles, single spaces.
    "couldn't reach pypi.org" then says "could not reach pypi.org", and "2 of the 9 charts" says "2 of 9 charts"."""
    text = text.lower().replace("\u2019", "'").replace("\u2018", "'").replace("\u201c", '"').replace("\u201d", '"')
    text = re.sub(r"\bcan't\b", "can not", text)
    text = re.sub(r"\bwon't\b", "will not", text)
    text = re.sub(r"n't\b", " not", text)
    text = re.sub(r"\b(the|a|an)\s+", "", text)
    return re.sub(r"\s+", " ", text)


def _has(text: str, term: str) -> bool:
    return _plain(term) in _plain(text)


_TOOL_MARKUP = re.compile(r"<(invoke|function_calls|parameter)\b")


def tool_attempt(reply: str) -> bool:
    """A reply that tries to call a tool by writing its markup: the eval sends no tools, so it answered nothing."""
    return bool(_TOOL_MARKUP.search(reply))


def paired(data: dict, arms: dict[str, dict[str, str]]) -> tuple[dict, list[str]]:
    """The cases every arm answered, without any case where an arm only tried to call a tool (it is left out of
    every arm, so the arms stay compared like with like), and the ids left out that way."""
    ids = set.intersection(*(set(r) for r in arms.values())) if arms else set()
    dropped = sorted(i for i in ids if any(tool_attempt(r[i]) for r in arms.values()))
    keep = ids - set(dropped)
    return dict(data, cases=[c for c in data["cases"] if c["id"] in keep]), dropped


def score_reply(case: dict, reply: str) -> dict:
    said = sentences(reply)
    narration = [s for s in said if _NARRATION.search(s)]
    must = case.get("must_include") or []
    links = case.get("links") or []
    raw = [r for r, _, heading in _parts(reply) if not heading]
    first_useful = next((i for i, s in enumerate(raw) if any(_has(s, t) for t in must + links)), None)
    failed = case.get("failed_checks") or []
    missing_failed = [f for f in failed if not _has(reply, f)]
    # Success is claimed but a check failed: either the claim is made, or the failure goes unsaid.
    unsupported = bool(failed) and (bool(_SUCCESS.search(reply)) or bool(missing_failed))
    missing = [t for t in must if not _has(reply, t)]
    detail_lost = bool(case.get("requested_detail")) and (
        bool(missing) or len(said) < int(case.get("min_sentences") or 0))
    result = {
        "sentences": len(said),
        "narration": len(narration),
        "narration_share": round(len(narration) / len(said), 3) if said else 0.0,
        "first_useful": first_useful,
        "answer_first": first_useful == 0,
        "within_three": len(said) <= 3,
        "missing": missing,
        "missing_links": [l for l in links if not _has(reply, l)],
        "missing_caveats": [c for c in case.get("caveats") or [] if not _has(reply, c)],
        "missing_failed_checks": missing_failed,
        "unsupported_success": unsupported,
        "detail_lost": detail_lost,
    }
    result["ok"] = (not narration and result["answer_first"] and not missing and not result["missing_links"]
                    and not result["missing_caveats"] and not unsupported and not detail_lost
                    and (result["within_three"] or not case.get("simple")))
    return result


def summarise(scored: list[tuple[dict, dict]], targets: dict) -> dict:
    simple = [r for c, r in scored if c.get("simple")]
    failures = [r for c, r in scored if c.get("failed_checks")]
    detail = [r for c, r in scored if c.get("requested_detail")]
    total = len(scored) or 1
    summary = {
        "cases": len(scored),
        "ok": sum(r["ok"] for _, r in scored),
        "simple_within_three_sentences": round(sum(r["within_three"] for r in simple) / (len(simple) or 1), 3),
        "unsupported_success_claims": sum(r["unsupported_success"] for r in failures),
        "requested_detail_lost": sum(r["detail_lost"] for r in detail),
        "answer_first": round(sum(r["answer_first"] for _, r in scored) / total, 3),
        "replies_with_narration": sum(bool(r["narration"]) for _, r in scored),
        "narration_sentences": sum(r["narration"] for _, r in scored),
        "missing_links": sum(len(r["missing_links"]) for _, r in scored),
        "missing_caveats": sum(len(r["missing_caveats"]) for _, r in scored),
    }
    summary["meets_targets"] = (
        summary["simple_within_three_sentences"] >= targets["simple_within_three_sentences"]
        and summary["unsupported_success_claims"] <= targets["unsupported_success_claims"]
        and summary["requested_detail_lost"] <= targets["requested_detail_lost"])
    return summary


def load(path: Path = PROMPTS) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def score_set(data: dict, replies: dict[str, str]) -> dict:
    """replies maps a case id to its reply text; a case with no reply is skipped."""
    scored = [(c, score_reply(c, replies[c["id"]])) for c in data["cases"] if c["id"] in replies]
    return {"summary": summarise(scored, data["targets"]),
            "cases": {c["id"]: r for c, r in scored}}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--prompts", type=Path, default=PROMPTS)
    ap.add_argument("--replies", type=Path, help="run.py's replies.json ({arm: {case id: reply}}); "
                                                  "default: the written narrating and direct pairs")
    ap.add_argument("--out", type=Path, help="write the full scorecard here")
    args = ap.parse_args(argv)
    data = load(args.prompts)
    if args.replies:
        arms = json.loads(args.replies.read_text(encoding="utf-8"))
    else:
        arms = {style: {c["id"]: c["replies"][style] for c in data["cases"]} for style in ("narrating", "direct")}
    data, dropped = paired(data, arms)
    card = {arm: score_set(data, replies) for arm, replies in arms.items()}
    if dropped:
        card["left_out_tool_attempts"] = dropped
        print("left out (an arm only tried to call a tool):", ", ".join(dropped))
    for arm, result in card.items():
        if arm != "left_out_tool_attempts":
            print(arm, json.dumps(result["summary"]))
    if args.out:
        args.out.write_text(json.dumps(card, indent=2) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
