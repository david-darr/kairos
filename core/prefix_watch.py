"""The stable start of an API or local request, watched (2.4.0 Token §3, host feature `stable_prefix_watch`, off).

A provider's prompt cache pays off only while the start of each request (system message, then the tool schemas in
their order) stays byte-identical. This module only measures; it changes nothing that is sent. For each chat it keeps
a digest of that start per request and counts the requests where it changed, naming the part (system or tools) and,
for tools, the first position that differs, so a change that breaks the cache is found by its cause, not guessed.

It also measures the deferred tool search (core/tool_search.py): the schema bytes the bridge keeps out of every
request, and the search, describe and call round trips a chat spent to find tools, so whether deferring pays is
read from this chat's own numbers. No message text, tool arguments or names of the person's files are kept; only
sizes, counts, positions and the bridge's own tool names. In memory only.
"""
from __future__ import annotations

import hashlib
import json
import threading
from collections import OrderedDict
from typing import Optional

KEEP_CHATS = 200
_lock = threading.Lock()
_chats: "OrderedDict[str, dict]" = OrderedDict()


def _digest(value) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=False, ensure_ascii=False, default=str)
                          .encode("utf-8", "replace")).hexdigest()


def _entry(session_id: str) -> dict:
    entry = _chats.get(session_id)
    if entry is None:
        entry = _chats[session_id] = {"requests": 0, "breaks": 0, "system_breaks": 0, "tool_breaks": 0,
                                      "last_break": None, "system": None, "tools": None,
                                      "tool_count": 0, "tool_bytes": 0,
                                      "deferred": {"count": 0, "schema_bytes": 0, "bridge_bytes": 0},
                                      "discovery": {"search": 0, "describe": 0, "call": 0}}
        while len(_chats) > KEEP_CHATS:
            _chats.popitem(last=False)
    _chats.move_to_end(session_id)
    return entry


def observe(session_id: Optional[str], system: Optional[str], tools: list) -> None:
    """One request is about to go out with this system text and these tool schemas."""
    if not session_id:
        return
    tools = list(tools or [])
    system_digest = _digest(system or "")
    tool_digests = [_digest(t) for t in tools]
    with _lock:
        entry = _entry(session_id)
        entry["requests"] += 1
        if entry["system"] is not None:
            part, index = None, None
            if entry["system"] != system_digest:
                part = "system"
                entry["system_breaks"] += 1
            elif entry["tools"] != tool_digests:
                old = entry["tools"]
                index = next((i for i, (a, b) in enumerate(zip(old, tool_digests)) if a != b), min(len(old), len(tool_digests)))
                part = "tools"
                entry["tool_breaks"] += 1
            if part:
                entry["breaks"] += 1
                entry["last_break"] = {"part": part, "request": entry["requests"],
                                       **({"tool_index": index, "appended": index >= len(entry["tools"])}
                                          if part == "tools" else {})}
        entry["system"], entry["tools"] = system_digest, tool_digests
        entry["tool_count"] = len(tools)
        entry["tool_bytes"] = len(json.dumps(tools, ensure_ascii=False, default=str).encode("utf-8"))


def deferred(session_id: Optional[str], catalog: dict, bridge: list) -> None:
    """The tools kept behind the search bridge for this chat, by size only."""
    if not session_id:
        return
    schemas = [{"name": n, "description": (s or {}).get("description") or "",
                "parameters": (s or {}).get("schema") or (s or {}).get("parameters") or {}}
               for n, s in sorted((catalog or {}).items())]
    with _lock:
        _entry(session_id)["deferred"] = {
            "count": len(schemas),
            "schema_bytes": len(json.dumps(schemas, ensure_ascii=False, default=str).encode("utf-8")),
            "bridge_bytes": len(json.dumps(list(bridge or []), ensure_ascii=False).encode("utf-8"))}


def discovery(session_id: Optional[str], step: str) -> None:
    if session_id and step in ("search", "describe", "call"):
        with _lock:
            _entry(session_id)["discovery"][step] += 1


def stats(session_id: Optional[str]) -> Optional[dict]:
    """What the context inspector shows. Bytes saved per request against bytes spent on discovery round trips."""
    with _lock:
        entry = _chats.get(session_id or "")
        if entry is None:
            return None
        d, found = entry["deferred"], entry["discovery"]
        return {"requests": entry["requests"], "prefix_breaks": entry["breaks"],
                "system_breaks": entry["system_breaks"], "tool_breaks": entry["tool_breaks"],
                "last_break": entry["last_break"], "tools_sent": entry["tool_count"],
                "tool_schema_bytes": entry["tool_bytes"],
                "deferred": {**d, "kept_out_per_request": max(0, d["schema_bytes"] - d["bridge_bytes"]),
                             "round_trips": dict(found)}}


def reset() -> None:
    with _lock:
        _chats.clear()
