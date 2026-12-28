"""A read that already failed in this turn is not run again with the same arguments (2.4.0, Token §4, host feature
repeat_read_guard).

A model that retries the exact same failed read spends a call and its result's tokens for the same failure. Within one
turn (the turn's TurnTaint, reset when the next turn starts, so a person's retry always runs), a read tool called again
with identical arguments after it failed gets the earlier failure back with what to do instead. Only read tools; any
change to the arguments runs normally, and any call that is not a read (a write, a run) clears the record, since the
state the read failed on may have changed. That holds for a tool of Claude's, Codex's or Antigravity's own too (a file it
wrote, a command it ran), which Kairos's registry never sees: `own_tool_ran`. A failure that may pass by itself (a timeout, a dropped connection, a busy or
rate-limited service) is not remembered: asking again is the right thing then. Only a raised handler ("Tool error:") counts as a failure. A person's stop
is untouched. A Claude bot's tool proxy keeps one grant across turns; Brain clears its record at each turn start.
"""
from __future__ import annotations

import json
import re

KEEP = 50
_PASSES = re.compile(r"tim(?:e|ed)[ -]?out|connect|network|unreachable|temporar|try again|rate.?limit|too many requests|busy|"
                     r"unavailable|overloaded|reset by peer|\b(?:408|425|429|5\d\d)\b", re.IGNORECASE)
_FAILED = "Tool error:"   # the handler raised (tool_registry.call); a tool's own text starting "Error" is content


def _key(name, args) -> str:
    try:
        return name + " " + json.dumps(args or {}, sort_keys=True, default=str)
    except (TypeError, ValueError):
        return name + " " + repr(args)


def _text(result) -> str:
    return getattr(result, "text", result) if not isinstance(result, str) else result


def earlier(name, args, taint):
    """The answer for a repeat of a read that failed in this turn, or None to run it."""
    if taint is None:
        return None
    first = taint.failed_reads.get(_key(name, args))
    if first is None:
        return None
    return ("Not run again: this exact call already failed in this task (" + first + "). Change what you ask for, "
            "for example another path, name or query, or ask the person.")


def changed(taint) -> None:
    """Something that changes state ran: an earlier failed read may now succeed, so every one may run again."""
    if taint is not None:
        taint.failed_reads.clear()


_ONLY_LOOKS = frozenset({"Read", "Glob", "Grep", "LS", "NotebookRead", "WebFetch", "WebSearch", "TodoWrite", "ToolSearch",
                         "AskUserQuestion"})
_KAIROS = ("mcp__hive_mind__", "hive_mind_cli")     # Kairos's own tools, as Claude and as a command line name them


def own_tool_ran(taint, name, given=None) -> None:
    """A model's own tool starts or has ended, well or badly. One of Kairos's tools is judged by the registry itself."""
    if name in _ONLY_LOOKS or any(mark in f"{name} {given or ''}" for mark in _KAIROS):
        return
    changed(taint)


def note(name, args, taint, result) -> None:
    text = _text(result)
    if taint is None or not isinstance(text, str) or not text.startswith(_FAILED) or _PASSES.search(text.split("\n", 1)[0]):
        return
    if len(taint.failed_reads) >= KEEP:
        taint.failed_reads.pop(next(iter(taint.failed_reads)))
    taint.failed_reads[_key(name, args)] = " ".join(text.split("\n", 1)[0].split())[:300]
