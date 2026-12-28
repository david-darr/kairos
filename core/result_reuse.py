"""Reusing an unchanged read across calls in one chat (2.4.0 Token §3, host feature `result_reuse`).

A model that reads the same document again, with the same arguments, gets the same bytes and pays for them again.
For the reads listed in REUSABLE (whole documents whose text is the version: a repo file, a vault note, a spec, a
Library document) the read still runs, so the answer is always checked against the source as it is now; when its text
is byte-for-byte the text this chat was already given for the same call, the model gets a short pointer instead.

Only where Kairos holds the message list (the API and local surface, `openai`): there the earlier result is known to
still be in the request until a prune or compaction, which forgets every record of the chat (`forget()`, called from
`services/chat_service._record_compaction`). So does a request built anew from the saved chat (core/external_brain.py: after an
edit, a reply made again, another branch, another model) and a cut (core/session_manager.py rewind). A CLI's own history is opaque and never trusted to hold it. The explicit
refresh is the same call asked again right after a pointer: that one always returns the full text. Writes, runs,
time-sensitive queries and anything not listed never reuse. Records live in memory only, so a restart sends in full.
"""
from __future__ import annotations

import hashlib
import threading
from collections import OrderedDict
from typing import Optional

REUSABLE = frozenset({"read_repo_file", "read_vault_file", "read_spec", "read_document"})
SURFACE = "openai"
KEEP_PER_CHAT = 64
KEEP_CHATS = 200
MIN_CHARS = 400   # shorter than this, a pointer saves nothing worth the indirection

_lock = threading.Lock()
_chats: "OrderedDict[str, dict]" = OrderedDict()   # session -> {"seen": OrderedDict[key -> (digest, n)], "pointed": set}


def _key(name: str, args) -> str:
    import json
    try:
        return name + " " + json.dumps(args or {}, sort_keys=True, default=str)
    except (TypeError, ValueError):
        return name + " " + repr(args)


def applies(name: str, ctx) -> bool:
    return bool(name in REUSABLE and getattr(ctx, "session_id", None) and getattr(ctx, "surface", "") == SURFACE)


def after_read(name: str, args, ctx, result):
    """Given a fresh read's result: the pointer when this chat already holds the same text for the same call,
    else the result itself (recorded). Never raises; anything unexpected returns the result unchanged."""
    text = result if isinstance(result, str) else None
    if text is None or len(text) < MIN_CHARS or text.startswith(("Tool error:", "Not ", "Error")):
        return result
    try:
        key, digest = _key(name, args), hashlib.sha256(text.encode("utf-8", "replace")).hexdigest()
        with _lock:
            chat = _chats.get(ctx.session_id)
            if chat is None:
                chat = _chats[ctx.session_id] = {"seen": OrderedDict(), "pointed": set(), "n": 0}
                while len(_chats) > KEEP_CHATS:
                    _chats.popitem(last=False)
            _chats.move_to_end(ctx.session_id)
            chat["n"] += 1
            earlier = chat["seen"].get(key)
            if earlier and earlier[0] == digest and key not in chat["pointed"]:
                chat["pointed"].add(key)
                return (f"Unchanged: {name} returned exactly the same text earlier in this chat (call {earlier[1]}, "
                        f"{len(text):,} characters, sha256 {digest[:12]}). Use that result above. To get the full "
                        f"text again anyway, make this same call once more.")
            chat["pointed"].discard(key)
            chat["seen"][key] = (digest, chat["n"])
            chat["seen"].move_to_end(key)
            while len(chat["seen"]) > KEEP_PER_CHAT:
                chat["seen"].popitem(last=False)
        return result
    except Exception:
        return result


def note_change(ctx) -> None:
    """A call that is not a read ran in this chat: nothing reads as proven unchanged across it."""
    sid = getattr(ctx, "session_id", None)
    if sid:
        with _lock:
            _chats.pop(sid, None)


def forget(session_id: Optional[str]) -> None:
    """The chat was pruned, compacted, cut back or built anew: earlier results may no longer be in its request."""
    if session_id:
        with _lock:
            _chats.pop(session_id, None)


def reset() -> None:
    with _lock:
        _chats.clear()
