"""The resources of a bot chat on an API or local model, rebuilt from the request itself (2.4.0, Token §2).

An API or local model keeps no conversation: Kairos holds the running message list (core/external_brain.py) and
sends all of it every turn. bot_turn_context.prepare puts the bot's whole resource bundle in front of every message,
and each copy stays in that list, so turn 20 carries 20 copies until a compaction or reconnect rebuilds the list.

With the host feature `bot_context_rebuild` on (off by default), each owner chat turn first works out which
sections the request provably still holds, from the list and nothing else:
- every bundle put into a message is remembered by its length and SHA-256, with the revisions of the sections in it;
- a section counts as held only while a message of the list still starts with exactly those characters. No
  acknowledgement is involved: a stopped turn, a compaction, a reconnect, another endpoint or a rewritten message
  simply leaves nothing to find, and what cannot be found is sent again;
- the turn sends the sections the request lacks or holds in an older version, whole (bot_context_plan.plan and its
  self-check: held plus sent must equal the full build), or nothing when it holds them all;
- a section that no longer exists is not answered with a tombstone. Its text is still in the list, so every
  remembered copy is cut out of the list's messages (scrub) and the turn carries the full build: after that the
  request equals the one a fresh connection would build plus the current resources, with nothing taken back in words
  only. Recalled passages belong to their message and stay where they were.

A turn that sends nothing because the request still carries the resources is tainted as if it had sent them
(bot_turn_context.prepare): the model reads the same outside text either way.

Earlier messages are otherwise left as they were, so the provider's cached prefix survives; a scrub changes them
once, at a removal. Any failure here returns None and prepare sends everything, as it does with the feature off.
"""
import hashlib
import threading
from collections import OrderedDict
from typing import Optional

from services import bot_context_plan

FEATURE = "bot_context_rebuild"
_SESSIONS = 500       # conversations remembered
_ENTRIES = 48         # bundles remembered per conversation; an older one is forgotten, so its sections go out again
_LOCK = threading.Lock()
_SENT: "OrderedDict[str, list]" = OrderedDict()   # session -> [{"n", "sha", "head", "mode", "sections", "cut"}], oldest first


def enabled() -> bool:
    try:
        from core import host_features
        return host_features.enabled(FEATURE)
    except Exception:
        return False


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _text(message: dict) -> Optional[str]:
    """A user message's text: its content, or the text part of a message with pictures."""
    if not isinstance(message, dict) or message.get("role") != "user":
        return None
    content = message.get("content")
    if isinstance(content, str):
        return content
    if isinstance(content, list) and content and isinstance(content[0], dict) and content[0].get("type") == "text":
        text = content[0].get("text")
        return text if isinstance(text, str) else None
    return None


def _set_text(message: dict, text: str) -> None:
    if isinstance(message.get("content"), str):
        message["content"] = text
    else:
        message["content"][0]["text"] = text


def _found(session_id: str, messages: list) -> list:
    """(message, entry) for each remembered bundle a message of the list still starts with, in the list's order."""
    with _LOCK:
        entries = list(_SENT.get(session_id) or [])
    if not entries:
        return []
    out, start = [], 0
    for message in messages:
        text = _text(message)
        if not text:
            continue
        digests: dict = {}
        # Bundles and messages are both in the order they were sent, so the next unmatched entry is tried first.
        for i in list(range(start, len(entries))) + list(range(start)):
            entry = entries[i]
            n = entry["n"]
            if len(text) < n or not text.startswith(entry["head"]):
                continue
            if n not in digests:
                digests[n] = _sha(text[:n])
            if digests[n] == entry["sha"]:
                out.append((message, entry))
                start = i + 1
                break
    return out


def held(session_id: str, messages: list) -> dict:
    """{section key: revision} of the resources the list's messages provably carry, the latest copy of each."""
    have: dict = {}
    for _, entry in _found(session_id, messages):
        if entry["mode"] == "full":
            have = {}
        have.update(entry["sections"])
    return have


def scrub(session_id: str, messages: list) -> int:
    """Cut every remembered resource copy out of the list's messages; what else a message carried stays. Returns
    how many messages changed. Nothing is remembered for the conversation afterwards."""
    changed = 0
    for message, entry in _found(session_id, messages):
        text = _text(message)
        a, b = entry["cut"]
        if text is None or b > len(text) or (b > entry["n"] and text[entry["n"]:b].strip()):
            continue    # only the blank line after the context may go with it, never a character of the message
        _set_text(message, text[:a] + text[b:])
        changed += 1
    forget(session_id)
    return changed


def decide(session_id: Optional[str], sections: list, messages: Optional[list], *, thread: str = "") -> Optional[dict]:
    """The plan for one owner chat turn on a brain whose message list Kairos holds, or None to leave the decision
    to bot_turn_context (everything, every turn). `send` is the texts to put in the turn's context. May cut
    resource copies out of `messages` (see scrub)."""
    if not session_id or messages is None or not enabled():
        return None
    try:
        have = held(session_id, messages)
        if not have:
            result = bot_context_plan.plan(sections, None, thread=thread, stateless=False, just_created=False)
            result["reason"] = "the request holds no resources"
        else:
            result = bot_context_plan.plan(sections, {"thread": thread, "sections": have}, thread=thread,
                                           stateless=False, just_created=False)
            result["reason"] = "held by the request"
            if result["mode"] != "full" and (result["removed"] or not result["consistent"]):
                why = "a section was removed" if result["removed"] else "plan did not check out"
                result = bot_context_plan.plan(sections, None, thread=thread, stateless=False, just_created=False)
                result.update(reason=why, scrubbed=scrub(session_id, messages))
        if result["mode"] == "full":
            result["send"] = list(sections)
        elif result["mode"] == "delta":
            result["send"] = [bot_context_plan.DELTA_NOTE] + bot_context_plan.payload(result, sections)
        else:
            result["send"] = []
        result.update(applied=True, rebuilt=True)
        return result
    except Exception:
        return None


def record(session_id: Optional[str], result: dict, context: str, cut: tuple) -> None:
    """Remember the bundle this turn puts in front of its message: `context` is the exact text the message will
    start with, `cut` the span of it that a scrub removes (the resources, not what else the context carries)."""
    if not session_id or not context or result.get("mode") not in ("full", "delta"):
        return
    keys = result["sections"] if result["mode"] == "full" else {
        k: result["sections"][k] for k in result["changed"] + result["added"]}
    entry = {"n": len(context), "sha": _sha(context), "head": context[:48], "mode": result["mode"], "sections": dict(keys),
             "cut": (int(cut[0]), int(cut[1]))}
    with _LOCK:
        entries = _SENT.setdefault(session_id, [])
        entries.append(entry)
        del entries[:-_ENTRIES]
        _SENT.move_to_end(session_id)
        while len(_SENT) > _SESSIONS:
            _SENT.popitem(last=False)


def forget(session_id: Optional[str] = None) -> None:
    with _LOCK:
        if session_id is None:
            _SENT.clear()
        else:
            _SENT.pop(session_id, None)
