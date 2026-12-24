"""Task-scoped bot context for an API or local chat turn (2.4.0 Token §2, audit row 10; host feature
`bot_task_scoped_context`, off).

A stateless brain is sent its resources in front of every message. Three things make that bundle smaller without
losing what the turn needs:

- stable and volatile apart: the notebook index, topics, About the person, skills and team stay in their usual order
  and wording (so a provider's cached start holds); "recent statements in other threads" is volatile, so only the
  lines that share a term with this message are kept, and the section is left out when none do;
- pointers for inactive topics: a topic the message does not touch is listed by name alone, up to POINTERS, with a line
  saying the rest can be opened with agent_read_topic; the topics the message does touch keep their description. Used
  only when the bot has that tool (a bot always does; an opener-less mode gets the full list);
- recall without repeats: a recalled passage whose text is already in this request (an earlier message or a resource
  section), or repeated within the recall, is left out; its source link stays on the passages that remain.

Terms and ties are deterministic (casefolded words, first-listed wins). Nothing here reads outside the turn's own
resources or changes who may read what; it only chooses among text the turn already had.
"""
import re
from typing import Iterable, Optional

POINTERS = 40          # inactive topics listed by name
RECENT_KEEP = 5        # recent-statement lines kept at most
_WORD = re.compile(r"\w+")
_STOP = frozenset("the a an and or of to in on for with is are was were be it this that my your you i we at as by from".split())


def enabled() -> bool:
    try:
        from core import host_features
        return host_features.enabled("bot_task_scoped_context")
    except Exception:
        return False


def words(text: str) -> set:
    return {w for w in _WORD.findall((text or "").casefold()) if len(w) >= 3 and w not in _STOP}


def related(line: str, message_words: set) -> bool:
    mine = words(line)
    return bool(mine & message_words) or any(m.startswith(w) or w.startswith(m) for w in message_words for m in mine
                                             if len(w) >= 5 and len(m) >= 5)


def scoped_recent(recent: str, message: str) -> str:
    """The recent-statement lines this message touches, in their order, at most RECENT_KEEP; "" when none."""
    wanted = words(message)
    if not wanted:
        return ""
    return "\n".join([l for l in (recent or "").splitlines() if related(l, wanted)][:RECENT_KEEP])


def topic_lines(topics: Iterable[dict], message: str) -> list[str]:
    """The notebook topics section's lines: topics the message touches with their description, the rest as names
    only (a pointer), then one line saying how to open them."""
    wanted = words(message)
    active, quiet = [], []
    for t in list(topics)[:60]:
        name, desc = str(t["name"]), " ".join(str(t.get("description") or "").split())[:120]
        (active if related(f"{name} {desc}", wanted) else quiet).append((name, desc))
    lines = [f"- {n}" + (f": {d}" if d else "") for n, d in active]
    lines += [f"- {n}" for n, _ in quiet[:POINTERS]]
    if quiet:
        lines.append(f"({len(quiet)} other topic(s) are listed by name only; open one with agent_read_topic when the task needs it.)")
    return lines


def _norm(text: str) -> str:
    return " ".join((text or "").casefold().split())


def dedupe_recall(text: str, request: Optional[list], sections: list) -> tuple[str, int]:
    """(recall text without the passages this request already carries or repeats, how many were dropped). A passage
    is a line "- [source] body"; it is dropped when its body (30+ characters) sits inside an earlier request message or a
    resource section, or equals a body already kept."""
    held = [_norm(m.get("content") if isinstance(m, dict) else m) for m in (request or ())
            if isinstance((m.get("content") if isinstance(m, dict) else m), str)]
    held += [_norm(s) for s in sections]
    kept, seen, dropped = [], set(), 0
    for line in (text or "").splitlines():
        body = _norm(line.split("] ", 1)[1] if "] " in line else line)
        if len(body) >= 30 and (body in seen or any(body in h for h in held)):
            dropped += 1
            continue
        seen.add(body)
        kept.append(line)
    return "\n".join(kept), dropped
