"""What a compaction keeps word for word (2.4.0, Token §4, host feature compaction_protected_facts, off).

A summary is a model's paraphrase, and the audit's planted-fact check showed a summary can drop a restriction the
person gave. So before a summary goes in, Kairos puts a fixed block ahead of it, written without a model call, from
the messages being folded:

- the person's latest request in the folded part, exactly;
- the person's corrections and restrictions ("don't", "never", "always", "only", "instead", "actually", "stop"...),
  exactly, newest last;
- each tool that failed and did not later succeed in the folded part, by name only (tool output is outside text and
  is never copied here).

The block of the previous compaction is carried into the next one, so an item survives however many times the chat
is compacted, until newer items push the oldest out (the block stays within LIMIT characters). Messages a chat family
wrote are not the person speaking and are left out, and so is every message holding outside text (an untrusted fence,
as a tab's seeded task or a room seat's prompt has) and every message of a chat marked as holding outside context:
there a "user" message may be someone else's words. A failure carried from an earlier block is dropped once the tool
succeeds. Credentials are scrubbed, as in the summary request.
"""
from __future__ import annotations

import re

START = "[Kept exactly from earlier in this chat; these still apply:]"
END = "[End of kept items]"
LIMIT = 4000
ITEM_LIMIT = 600
MAX_ITEMS = 14
_RESTRICTION = re.compile(r"\b(don'?t|do not|never|always|only|instead|actually|stop|must|mustn'?t|no longer|from now on|"
                          r"make sure|not anymore|rather than|avoid)\b", re.IGNORECASE)
_FAILED = re.compile(r"^\s*(error\b|failed\b|failure\b|traceback\b|permission denied|exception\b|\[error)", re.IGNORECASE)


def _clip(text) -> str:
    text = " ".join(str(text or "").split())
    return text if len(text) <= ITEM_LIMIT else text[:ITEM_LIMIT - 3] + "..."


_FENCE = re.compile(r"<<<(END-)?UNTRUSTED-")


def _person(message) -> bool:
    from core.session_manager import family_note
    return message.get("role") == "user" and not message.get("display_only") and not family_note(message) \
        and isinstance(message.get("content"), str) and message["content"].strip() != "" \
        and not _FENCE.search(message["content"])


def _tools(messages):
    """(tools that failed and did not succeed later, tools that succeeded) in the folded messages."""
    from core.session_manager_store import tool_round_entries
    failed, ok = {}, {}
    for i, m in enumerate(messages):
        for name, result in tool_round_entries(m):
            if _FAILED.match(str(result)):
                failed[name] = i
            else:
                ok[name] = i
    return [n for n, at in failed.items() if ok.get(n, -1) < at], set(ok)


def _failure(name) -> str:
    return f"The tool {name} failed and was not run successfully afterwards."


def items(messages, outside: bool = False) -> list[str]:
    """The kept items of the messages being folded, in the order they were said. `outside`: the chat holds outside
    context, so none of its "user" messages is taken as the person's words."""
    said = [] if outside else [m for m in messages if _person(m)]
    out = []
    for m in said[:-1]:
        if _RESTRICTION.search(m["content"]):
            out.append("The person said: \"" + _clip(m["content"]) + "\"")
    if said:
        out.append("The person's latest request before this point: \"" + _clip(said[-1]["content"]) + "\"")
    out += [_failure(name) for name in _tools(messages)[0]]
    return out


def carried(summary) -> list[str]:
    """The items of a block already at the head of `summary` (from the previous compaction)."""
    if not isinstance(summary, str) or not summary.startswith(START) or END not in summary:
        return []
    body = summary[len(START):summary.index(END)]
    return [line[2:] for line in body.strip().split("\n") if line.startswith("- ")]


def strip(summary) -> str:
    """`summary` without a kept block at its head (a summariser may echo the previous one)."""
    if isinstance(summary, str) and summary.startswith(START) and END in summary:
        return summary[summary.index(END) + len(END):].lstrip()
    return summary or ""


def block(previous_summary, messages, outside: bool = False) -> str:
    """The block for a new compaction: the previous block's items, then this fold's, newest kept within LIMIT."""
    from core import logs as log_files
    worked = _tools(messages)[1]
    earlier = [x for x in carried(previous_summary) if x not in {_failure(n) for n in worked}]
    merged = []
    for item in earlier + items(messages, outside):
        if item in merged:
            merged.remove(item)          # said again: it moves to the newest place
        merged.append(item)
    # One latest request: an older one is history, the newest one is the current goal.
    latest = [i for i, x in enumerate(merged) if x.startswith("The person's latest request")]
    for i in latest[:-1]:
        merged[i] = merged[i].replace("The person's latest request before this point:", "The person earlier asked:", 1)
    merged = merged[-MAX_ITEMS:]
    while merged and len("\n".join(merged)) > LIMIT:
        merged.pop(0)
    if not merged:
        return ""
    return log_files.scrub_credentials(START + "\n" + "\n".join("- " + x for x in merged) + "\n" + END)


def with_block(summary, previous_summary, messages, outside: bool = False) -> str:
    kept = block(previous_summary, messages, outside)
    rest = strip(summary)
    return (kept + "\n\n" + rest).strip() if kept else rest
