"""A read that already failed in this turn is not run again with the same arguments (2.4.0, Token §4, host feature
repeat_read_guard, off).

A model that retries the exact same failed read spends a call and its result's tokens for the same failure. Within one
turn (the turn's TurnTaint, reset when the next turn starts, so a person's retry always runs), a read tool called again
with identical arguments after it failed gets the earlier failure back with what to do instead. Only read tools; any
change to the arguments runs normally, and any call that is not a read (a write, a run) clears the record, since the
state the read failed on may have changed. Only a raised handler ("Tool error:") counts as a failure. A person's stop
is untouched. A Claude bot's tool proxy keeps one grant across turns; Brain clears its record at each turn start.
"""
from __future__ import annotations

import json

KEEP = 50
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


def note(name, args, taint, result) -> None:
    text = _text(result)
    if taint is None or not isinstance(text, str) or not text.startswith(_FAILED):
        return
    if len(taint.failed_reads) >= KEEP:
        taint.failed_reads.pop(next(iter(taint.failed_reads)))
    taint.failed_reads[_key(name, args)] = " ".join(text.split("\n", 1)[0].split())[:300]
