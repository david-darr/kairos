"""Approving an action by voice (2.4.0 audit row 37; host feature `voice_approval`, off by default).

A spoken yes is the weakest answer a person can give, so it is the narrowest one. The approval still goes through the one
gate (core/permissions.py `answer`, as "Allow once"): this module only decides whether what was heard counts as that answer.

- Read-back: the call says exactly what is about to happen (the request's own title and description, never a model's
  paraphrase) and the phrase to say. Nothing else approves it.
- A confirm phrase: two words and a number made for this one request ("confirm amber 47"). "Yes", "okay" and "go ahead" do
  not approve anything, so a nod, the television or a half-heard "yes" never does.
- The paired device only: the approving words must arrive from a phone this account has paired (its own token), never from
  a browser session, a bridge or a model.
- One action per yes: the phrase is spent by the first approval; a second request needs its own read-back and phrase. Only
  one request is open on a call at a time.
- Unclear audio never counts: low recognition confidence, flagged noise, no words, a long run of words or a negation near the
  phrase ("don't confirm amber 47") leave the request waiting, and a plain "no" or "cancel" declines it.
- Logged: each offer and outcome is kept (no words, no audio: tool, request id, device id, outcome, time).
"""
import hashlib
import json
import re
import secrets
import time
from pathlib import Path
from typing import Optional

FEATURE = "voice_approval"
MIN_CONFIDENCE = 0.85
MAX_WORDS = 8
OFFER_SECONDS = 120
LOG_KEEP = 200
COLORS = ("amber", "cedar", "ember", "flint", "harbor", "indigo", "juniper", "lumen", "marble", "nickel", "olive", "quartz")
NEGATIONS = {"no", "not", "dont", "don't", "never", "cancel", "stop", "wait", "nope", "reject", "decline", "deny"}
DECLINES = {"no", "nope", "cancel", "reject", "decline", "deny", "stop"}
_offers: dict = {}          # call id -> the one open offer


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _digest(request) -> str:
    body = json.dumps({"tool": request.tool, "target": request.target, "arguments": request.arguments}, sort_keys=True, default=str)
    return hashlib.sha256(body.encode()).hexdigest()


def _words(text) -> list:
    return [w.strip("'") for w in re.sub(r"[^a-z0-9' ]+", " ", str(text or "").lower().replace("’", "'")).split() if w.strip("'")]


def _log_path() -> Path:
    from core import accounts
    return Path(accounts.path("voice_approvals.json"))


def log(call: dict, request_id: str, tool: str, outcome: str, device_id: str = "") -> None:
    """One line per offer and outcome. Never the words heard."""
    from core.atomic_io import write_json_atomic
    try:
        rows = json.loads(_log_path().read_text(encoding="utf-8"))
        rows = rows if isinstance(rows, list) else []
    except (OSError, ValueError):
        rows = []
    rows.append({"at": round(time.time()), "call": hashlib.sha256(f"kairos-voice:{call['id']}".encode()).hexdigest()[:16],
                 "request": request_id, "tool": tool, "outcome": outcome, "device": device_id})
    write_json_atomic(str(_log_path()), rows[-LOG_KEEP:])


def history() -> list:
    try:
        rows = json.loads(_log_path().read_text(encoding="utf-8"))
        return rows if isinstance(rows, list) else []
    except (OSError, ValueError):
        return []


class VoiceApprovalRefused(Exception):
    """The call cannot offer this request by voice (the reason is for the person)."""


def offer(call: dict, request_id: str, user: str, now: Optional[float] = None) -> dict:
    """The read-back for one waiting request, and the phrase that approves it. Replaces any earlier offer on this call."""
    from core import permissions
    now = time.time() if now is None else now
    request = permissions.pending_request(request_id)
    if request is None:
        raise VoiceApprovalRefused("That request is not waiting any more.")
    if request.kind != "permission" or not any(c.get("id") == "once" and c.get("behavior") == "allow" for c in request.choices):
        raise VoiceApprovalRefused("That one cannot be approved by voice. Approve it on screen.")
    mine = request.surface == f"chat:{call['parent_id']}" or (request.bot or {}).get("bot_id") == call.get("agent_id") \
        or (request.owner == user and request.background)
    if call.get("owner") != user or not mine:
        raise VoiceApprovalRefused("That request does not belong to this call.")
    phrase = f"confirm {secrets.choice(COLORS)} {secrets.randbelow(90) + 10}"
    said = " ".join(str(request.title or request.tool).split())[:200]
    detail = " ".join(str(request.description or "").split())[:300]
    readback = f"{said}. {detail}".strip(". ") + "."
    _offers[call["id"]] = {"request": request_id, "digest": _digest(request), "phrase": phrase, "expires": now + OFFER_SECONDS,
                           "tool": request.tool, "user": user}
    log(call, request_id, request.tool, "offered")
    return {"request_id": request_id, "readback": readback, "phrase": phrase, "expires_at": now + OFFER_SECONDS,
            "say": f'{readback} To approve, say "{phrase}". Say "no" to decline. Anything else leaves it waiting.'}


def hear(call: dict, user: str, *, text: str, confidence, noise: bool = False, device: Optional[dict] = None,
         now: Optional[float] = None) -> dict:
    """What was heard on the paired phone while an offer is open. Returns {"result": ...}: `approved`, `declined`, or one of
    the ways it did not count (`no_offer`, `expired`, `not_paired`, `unclear`, `not_confirmed`, `changed`)."""
    from core import permissions
    now = time.time() if now is None else now
    held = _offers.get(call["id"])
    if held is None or held["user"] != user:
        return {"result": "no_offer"}
    tool = held["tool"]
    if now > held["expires"]:
        _offers.pop(call["id"], None)
        log(call, held["request"], tool, "expired")
        return {"result": "expired"}
    if not device or device.get("username") != user:
        log(call, held["request"], tool, "not_paired")
        return {"result": "not_paired"}                  # only a paired phone's own token approves
    words = _words(text)
    clear = (not noise and isinstance(confidence, (int, float)) and not isinstance(confidence, bool)
             and confidence >= MIN_CONFIDENCE and 0 < len(words) <= MAX_WORDS)
    if not clear:
        log(call, held["request"], tool, "unclear", device.get("id", ""))
        return {"result": "unclear"}                     # never counts, never declines either
    phrase = held["phrase"].split()
    at = next((i for i in range(len(words) - len(phrase) + 1) if words[i:i + len(phrase)] == phrase), None)
    if at is None:
        if words and set(words) <= DECLINES | {"thanks", "thank", "you", "please", "it", "that", "i", "do", "say"} and set(words) & DECLINES:
            _offers.pop(call["id"], None)
            permissions.answer(held["request"], "reject", user, via="voice")
            log(call, held["request"], tool, "declined", device.get("id", ""))
            return {"result": "declined"}
        log(call, held["request"], tool, "not_confirmed", device.get("id", ""))
        return {"result": "not_confirmed"}
    if NEGATIONS & set(words[max(0, at - 3):at] + words[at + len(phrase):at + len(phrase) + 2]):
        log(call, held["request"], tool, "not_confirmed", device.get("id", ""))
        return {"result": "not_confirmed"}               # "don't confirm amber 47"
    request = permissions.pending_request(held["request"])
    if request is None or _digest(request) != held["digest"]:
        _offers.pop(call["id"], None)
        log(call, held["request"], tool, "changed", device.get("id", ""))
        return {"result": "changed"}                     # what was read back is no longer what is waiting
    _offers.pop(call["id"], None)                        # one action per approval: the phrase is spent here
    if not permissions.answer(held["request"], "once", user, via="voice"):
        log(call, held["request"], tool, "changed", device.get("id", ""))
        return {"result": "changed"}
    log(call, held["request"], tool, "approved", device.get("id", ""))
    return {"result": "approved", "request_id": held["request"]}


def clear(call_id: str) -> None:
    """A call ended: an open offer ends with it."""
    _offers.pop(call_id, None)
