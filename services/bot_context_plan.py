"""A per-section plan of a bot turn's resources, computed next to the real build and only compared with it
(2.4.0, Token §2, shadow). Nothing here changes what a model is sent: bot_turn_context.prepare still decides with
its one digest and sends every section or none.

What the plan would do on a resumed provider thread:
- each section (notebook index, topics, About the person, skills, team blocks, logins, recent work) gets a key from
  its heading and a revision from its text, the fence nonce ignored;
- against the sections the thread last acknowledged it lists the unchanged, changed and new sections, and a
  tombstone for each removed one, and sends only the changed and new ones whole ("delta"), or nothing ("none");
- it sends everything ("full") when the thread is not a proven resume: a stateless brain (API, local), a new or
  reset brain, another endpoint, no acknowledged snapshot, or a turn that ended without a clean finish;
- a snapshot is acknowledged only when the turn finishes ("done"); a stop or failure drops it, so the next turn is
  full; unattended runs never touch it; invalidate_bot (memory off, facts forgotten, a skill revoked) drops it.

Each plan checks itself: the acknowledged snapshot plus the plan's replacements, minus its tombstones, must equal
the full build, and "none" must agree with the real digest deciding to send nothing. Counters and the last plans
per conversation are kept in memory for the context inspector (stats(), latest()). Behind the host feature
`bot_context_shadow`, off by default.

Delta sending (host feature `bot_context_delta`, off by default) makes the plan the decision for owner chat turns:
bot_turn_context.prepare sends what decide() returns. Rules that keep it safe:
- a plan that does not check out against the full build ("consistent" false) is sent full;
- a turn that never settled (the process stopped mid-turn, an error before the end) voids the snapshot, since the
  thread may have read a delta nobody acknowledged;
- a compaction of the chat, by Kairos or by the CLI itself (compacted()), voids the snapshot and the running turn's
  plan: a summary may have dropped what the thread read;
- a stateless brain (API, local) is always sent the complete set: nothing is ever left out of a request that has no
  provider thread behind it.
"""
import hashlib
import re
import threading
from collections import OrderedDict
from typing import Optional

FEATURE = "bot_context_shadow"
DELTA_FEATURE = "bot_context_delta"
DELTA_NOTE = ("[Only the sections below changed since you last read your resources. Each one replaces its earlier "
              "version whole; a section not listed here is unchanged.]")
_NONCE = re.compile(r"UNTRUSTED-[0-9a-f]+")
_LIMIT = 500          # conversations kept
_RECENT = 5           # plans kept per conversation
_LOCK = threading.Lock()
_ACKED: "OrderedDict[str, dict]" = OrderedDict()     # session -> {"thread": key, "sections": {key: revision}}
_PENDING: dict = {}                                    # session -> the plan of the turn now running
_RECENT_PLANS: "OrderedDict[str, list]" = OrderedDict()
_COUNTS = {"plans": 0, "full": 0, "delta": 0, "none": 0, "mismatches": 0, "disagreements": 0,
           "full_bytes": 0, "planned_bytes": 0, "acknowledged": 0, "dropped": 0, "unrevoked": 0,
           "applied": 0, "applied_bytes": 0, "applied_full_bytes": 0, "voided": 0}


def enabled() -> bool:
    try:
        from core import host_features
        return host_features.enabled(FEATURE)
    except Exception:
        return False


def delta_enabled() -> bool:
    try:
        from core import host_features
        return host_features.enabled(DELTA_FEATURE)
    except Exception:
        return False


def insert_enabled() -> bool:
    try:
        from core import host_features
        return host_features.enabled("bot_context_insert_delta")
    except Exception:
        return False


def _norm(text: str) -> str:
    return _NONCE.sub("UNTRUSTED-x", text)


def insertion(old: str, new: str) -> Optional[tuple[str, str]]:
    """(the text that was added, where: the end of what comes before it) when `new` is `old` with one run of text
    inserted and nothing else changed (token §2, audit row 29), else None. Both sides compared with the fence nonce
    ignored. Shorter than half the new section, or it is not worth the indirection; an addition holding a fence
    marker is never cut out."""
    a, b = _norm(old), _norm(new)
    if len(b) <= len(a):
        return None
    head = 0
    limit = min(len(a), len(b))
    while head < limit and a[head] == b[head]:
        head += 1
    tail = 0
    while tail < len(a) - head and a[len(a) - 1 - tail] == b[len(b) - 1 - tail]:
        tail += 1
    if head + tail < len(a):
        return None
    added = b[head:len(b) - tail]
    if not added.strip() or "UNTRUSTED-x" in added or len(added) * 2 > len(b):
        return None
    return added, b[max(0, head - 80):head]


def revision(text: str) -> str:
    return hashlib.sha256(_NONCE.sub("UNTRUSTED-x", text).encode("utf-8")).hexdigest()[:16]


def section_key(text: str, seen: dict) -> str:
    """The section's heading (its first line, up to a colon), with a count for repeats (team blocks)."""
    first = (text.strip().splitlines() or [""])[0]
    head = " ".join(first.split(":", 1)[0].split())[:80] or "untitled"
    seen[head] = seen.get(head, 0) + 1
    return head if seen[head] == 1 else f"{head} #{seen[head]}"


def keyed(sections: list[str]) -> "OrderedDict[str, tuple[str, str]]":
    seen: dict = {}
    out: "OrderedDict[str, tuple[str, str]]" = OrderedDict()
    for text in sections:
        out[section_key(text, seen)] = (revision(text), text)
    return out


def tombstone(key: str) -> str:
    return f"[Section removed: {key}. Disregard what it said earlier.]"


def plan(sections: list[str], acked: Optional[dict], *, thread: str, stateless: bool, just_created: bool) -> dict:
    """The plan for one turn. Pure: it reads the acknowledged snapshot and returns what it would send."""
    current = keyed(sections)
    full_bytes = sum(len(t.encode("utf-8")) for _, t in current.values())
    reason = ("stateless brain" if stateless else "new or reset brain" if just_created else
              "nothing acknowledged" if not acked else
              "another endpoint" if acked.get("thread") != thread else "")
    result = {"thread": thread, "sections": {k: r for k, (r, _) in current.items()}, "full_bytes": full_bytes}
    if insert_enabled():
        result["texts"] = {k: _norm(t) for k, (_, t) in current.items()}
    if reason:
        return {**result, "mode": "full", "reason": reason, "unchanged": [], "changed": [], "added": list(current),
                "removed": [], "planned_bytes": full_bytes, "consistent": True}
    before = acked["sections"]
    changed = [k for k, (r, _) in current.items() if k in before and before[k] != r]
    added = [k for k in current if k not in before]
    removed = [k for k in before if k not in current]
    unchanged = [k for k, (r, _) in current.items() if before.get(k) == r]
    payload = [current[k][1] for k in changed + added] + [tombstone(k) for k in removed]
    rebuilt = {k: r for k, r in before.items() if k not in removed}
    rebuilt.update({k: current[k][0] for k in changed + added})
    mode = "delta" if payload else "none"
    return {**result, "mode": mode, "reason": "proven resume", "unchanged": unchanged, "changed": changed,
            "added": added, "removed": removed, "planned_bytes": sum(len(p.encode("utf-8")) for p in payload),
            "consistent": rebuilt == result["sections"]}


def payload(result: dict, sections: list[str]) -> list[str]:
    """What a delta plan sends: the changed and new sections whole, in their usual order, then a tombstone for each
    removed one."""
    wanted = set(result["changed"]) | set(result["added"])
    return [text for key, (_, text) in keyed(sections).items() if key in wanted] + [tombstone(k) for k in result["removed"]]


def decide(session_id: str, sections: list[str], *, thread: str, stateless: bool, just_created: bool) -> Optional[dict]:
    """The plan that decides what an owner chat turn sends (bot_context_delta on), or None to leave the decision to
    bot_turn_context's digest. The returned plan carries `send`, the texts to put in the turn's context."""
    if not session_id or not delta_enabled():
        return None
    try:
        with _LOCK:
            if _PENDING.pop(session_id, None) is not None:
                # The last turn never settled: the thread may hold a delta nobody acknowledged.
                _ACKED.pop(session_id, None)
                _COUNTS["voided"] += 1
            acked = _ACKED.get(session_id)
        result = plan(sections, acked, thread=thread, stateless=stateless, just_created=just_created)
        if result["mode"] != "full" and not result["consistent"]:
            result.update(mode="full", reason="plan did not check out", planned_bytes=result["full_bytes"])
        if result["mode"] == "full":
            result["send"] = list(sections)
        elif result["mode"] == "delta":
            result["send"] = [DELTA_NOTE] + _with_insertions(result, sections, acked)
        else:
            result["send"] = []
        result["applied"] = True
        return result
    except Exception:
        return None


def narrowed(session_id: Optional[str], sections: list[str]) -> list[str]:
    """Sections the provider thread last acknowledged that the bot no longer has (a skill revoked, a member gone, a
    login removed): omitting them from a message cannot take them out of what a resumed provider thread already read
    (Token §2, audit row 9). [] when the thread has no acknowledged snapshot or nothing was removed."""
    if not session_id:
        return []
    with _LOCK:
        acked = _ACKED.get(session_id)
    if not acked:
        return []
    now = keyed(sections)
    return [key for key in acked["sections"] if key not in now]


def _with_insertions(result: dict, sections: list[str], acked: Optional[dict]) -> list[str]:
    """payload(), except that a changed section which only gained text is sent as that text, fenced, with where it goes
    (host feature bot_context_insert_delta). The reconstruction is exact by construction: the section it names is the
    one acknowledged, with this one run added; any other change is sent whole, as before."""
    wanted = set(result["changed"]) | set(result["added"])
    old = (acked or {}).get("texts") or {}
    out, inserted = [], {}
    from core.untrusted import wrap_untrusted
    for key, (_, text) in keyed(sections).items():
        if key not in wanted:
            continue
        found = insertion(old[key], text) if insert_enabled() and key in result["changed"] and key in old else None
        if found is None:
            out.append(text)
            continue
        added, after = found
        inserted[key] = len(added)
        out.append(f'[Section "{key}" only gained the text below, placed right after the text quoted on its first line. '
                   "Nothing else in it changed; it otherwise stays as you read it.]\n"
                   + wrap_untrusted("addition to your resources", f"Placed after: {after!r}\n\n{added}"))
    result["inserted"] = inserted
    if inserted:
        result["planned_bytes"] = sum(len(p.encode("utf-8")) for p in out) + sum(len(tombstone(k).encode("utf-8")) for k in result["removed"])
    return out + [tombstone(k) for k in result["removed"]]


def compacted(session_id: Optional[str]) -> None:
    """The chat was compacted (by Kairos or by the CLI itself): what the thread read may be summarised away, so the
    snapshot goes and the turn now running acknowledges nothing. The next turn is sent everything."""
    if not session_id:
        return
    with _LOCK:
        had = _ACKED.pop(session_id, None) is not None
        pending = _PENDING.get(session_id)
        if pending is not None:
            pending["void"] = True
        if had or pending is not None:
            _COUNTS["voided"] += 1


def observe(session_id: Optional[str], sections: list[str], *, thread: str, stateless: bool, just_created: bool,
            sent: bool, decided: Optional[dict] = None) -> Optional[dict]:
    """Plan a chat turn next to the real build; `sent` is what the real build decided. With `decided` (the plan
    decide() returned and prepare followed) the plan is the real build, and is recorded as applied. Never raises."""
    if not session_id or not (decided is not None or enabled()):
        return None
    try:
        with _LOCK:
            acked = _ACKED.get(session_id)
        if decided is not None:
            result = {k: v for k, v in decided.items() if k != "send"}
            result["agrees"], result["unrevoked"] = True, False
        else:
            result = plan(sections, acked, thread=thread, stateless=stateless, just_created=just_created)
            # The real build sends nothing exactly when its digest is unchanged on a stateful thread; the plan must agree.
            result["agrees"] = (result["mode"] == "none") == (not sent) if result["mode"] != "full" else True
            # Every section gone: the real build sends nothing, so it cannot take back what the thread read before.
            result["unrevoked"] = bool(result["removed"]) and not sent
            if result["unrevoked"]:
                result["agrees"] = True  # a known gap of the real build, counted on its own
        with _LOCK:
            _PENDING[session_id] = result
            history = _RECENT_PLANS.setdefault(session_id, [])
            history.append({k: v for k, v in result.items() if k not in ("sections", "texts")})
            del history[:-_RECENT]
            _RECENT_PLANS.move_to_end(session_id)
            while len(_RECENT_PLANS) > _LIMIT:
                _RECENT_PLANS.popitem(last=False)
            _COUNTS["plans"] += 1
            _COUNTS[result["mode"]] += 1
            _COUNTS["full_bytes"] += result["full_bytes"]
            _COUNTS["planned_bytes"] += result["planned_bytes"]
            _COUNTS["mismatches"] += 0 if result["consistent"] else 1
            _COUNTS["disagreements"] += 0 if result["agrees"] else 1
            _COUNTS["unrevoked"] += 1 if result["unrevoked"] else 0
            if decided is not None:
                _COUNTS["applied"] += 1
                _COUNTS["applied_bytes"] += result["planned_bytes"]
                _COUNTS["applied_full_bytes"] += result["full_bytes"]
        return result
    except Exception:
        return None


def settle(session_id: Optional[str], status: str) -> None:
    """The turn is over: a clean finish acknowledges its snapshot; anything else drops it (next turn full)."""
    if not session_id:
        return
    with _LOCK:
        result = _PENDING.pop(session_id, None)
        if result is None:
            return
        if status == "done" and not result.get("void"):
            _ACKED[session_id] = {"thread": result["thread"], "sections": dict(result["sections"]),
                                  **({"texts": dict(result["texts"])} if result.get("texts") else {})}
            _ACKED.move_to_end(session_id)
            while len(_ACKED) > _LIMIT:
                _ACKED.popitem(last=False)
            _COUNTS["acknowledged"] += 1
        else:
            _ACKED.pop(session_id, None)
            _COUNTS["dropped"] += 1


def forget(session_id: Optional[str] = None) -> None:
    with _LOCK:
        if session_id is None:
            _ACKED.clear()
            _PENDING.clear()
            _RECENT_PLANS.clear()
        else:
            _ACKED.pop(session_id, None)
            _PENDING.pop(session_id, None)


def stats() -> dict:
    with _LOCK:
        return dict(_COUNTS)


def latest(session_id: str) -> list:
    with _LOCK:
        return [dict(p) for p in _RECENT_PLANS.get(session_id, [])]


def reset_counts() -> None:
    with _LOCK:
        for k in _COUNTS:
            _COUNTS[k] = 0
