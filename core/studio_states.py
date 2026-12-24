"""Studio failures as stable product states (2.4.0 audit gaps, host feature `studio_states`, off).

A route that fails answers with an HTTP detail of {"message", "state", "action"} (plus "field" for a field error), so a
client chooses what to show from the state, never from the wording of a message:

| state                | action               | when                                                              |
| field_error          | fix_field            | a request field is invalid ("binding: ..." names its field)       |
| stale_revision       | compare              | the project, plan or proposal moved since it was read             |
| stale_estimate       | refresh_estimate     | an estimate no longer matches the binding, inputs or price terms  |
| endpoint_unavailable | reconnect_or_switch  | the model connection is gone, signed out or cannot take the task  |
| missing_file         | relink               | a picture, sound or render the project names is not there         |
| budget_exceeded      | pause                | a spending cap was reached                                        |
| worker_offline       | reconnect            | the desktop renderer or FFmpeg is not available                   |
| cancelled            | none                 | the person stopped it                                             |

Messages never carry a private id: a model connection's id, an account id, an email address, a token or a disk path
is replaced before the message leaves (`scrub`). Off, `detail_for` returns the plain message string, as before.
"""
from __future__ import annotations

import re
from typing import Optional

FEATURE = "studio_states"
ACTIONS = {
    "field_error": "fix_field",
    "stale_revision": "compare",
    "stale_estimate": "refresh_estimate",
    "endpoint_unavailable": "reconnect_or_switch",
    "missing_file": "relink",
    "budget_exceeded": "pause",
    "worker_offline": "reconnect",
    "cancelled": "none",
}
STATUS = {"field_error": 422, "stale_revision": 409, "stale_estimate": 409, "endpoint_unavailable": 409,
          "missing_file": 404, "budget_exceeded": 402, "worker_offline": 503, "cancelled": 409}

_EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
_TOKEN = re.compile(r"\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}\b|\b[A-Za-z0-9_-]{32,}\b")
_PATH = re.compile(r"(?:[A-Za-z]:[\\/]|/(?:Users|home|var|tmp|private)/)[^\s'\"]+")
_FIELD = re.compile(r"^\s*([a-z][a-z0-9_]{1,30})\s*:\s*\S")


class StudioFailure(Exception):
    """A failure that already knows its state. Raised by Studio code that can say exactly what went wrong."""

    def __init__(self, message: str, state: str, field: Optional[str] = None):
        if state not in ACTIONS:
            raise ValueError("Unknown state")
        super().__init__(message)
        self.state, self.field = state, field


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _private_ids() -> list[str]:
    """The ids this account's messages could mention: its connections' ids and the account's own."""
    ids: list[str] = []
    try:
        from core import model_endpoints
        ids += [e["id"] for e in model_endpoints.list_endpoints() if e.get("id")]
    except Exception:
        pass
    try:
        from core import accounts
        current = accounts.current_account()
        if current:
            ids.append(str(current))
    except Exception:
        pass
    return sorted({i for i in ids if len(i) >= 6}, key=len, reverse=True)


def scrub(text: str, extra=()) -> str:
    """A message with no private account id, address, token or disk path in it."""
    out = str(text or "")
    for ident in [*extra, *_private_ids()]:
        out = out.replace(str(ident), "this connection")
    out = _EMAIL.sub("your account", out)
    out = _PATH.sub("a file on this computer", out)
    out = _TOKEN.sub("[removed]", out)
    return out.strip()[:400]


def failure(message: str, state: str, field: Optional[str] = None) -> dict:
    """The detail body for a state: {message, state, action} and, for a field error, {field}."""
    if state not in ACTIONS:
        raise ValueError("Unknown state")
    body = {"message": scrub(message), "state": state, "action": ACTIONS[state]}
    if field:
        body["field"] = field
    return body


def classify(error: BaseException) -> Optional[str]:
    """The state an exception stands for, or None when it is none of them (it stays the plain error it was)."""
    import asyncio
    if isinstance(error, StudioFailure):
        return error.state
    if getattr(error, "state", None) in ACTIONS:      # an error that carries its own state (studio_binding.Stale)
        return error.state
    if isinstance(error, asyncio.CancelledError):
        return "cancelled"
    name = type(error).__name__
    text = str(error)
    low = text.lower()
    if name in ("VersionConflict", "PlanChanged", "ProposalConflict", "Conflict"):
        return "stale_revision"
    if name in ("SignInUnavailable", "HDUnavailable") or (name == "Unavailable" and "model" in low):
        return "endpoint_unavailable"
    if name == "Unavailable" or "ffmpeg" in low and ("missing" in low or "not found" in low or "install" in low) or \
            "needs the kairos desktop app" in low:
        return "worker_offline"
    if isinstance(error, FileNotFoundError) or (isinstance(error, LookupError) and
                                                 re.search(r"\b(asset|image|picture|sound|render|file)\b", low) and
                                                 "model" not in low):
        return "missing_file"
    if isinstance(error, LookupError) and ("model connection" in low or "needs a model connection" in low):
        return "endpoint_unavailable"
    if isinstance(error, ValueError) and ("budget" in low or "spending cap" in low or "limit reached" in low):
        return "budget_exceeded"
    if isinstance(error, (ValueError, PermissionError)) and ("model connection" in low or "cannot be sent pictures" in low
                                                              or "no connection" in low):
        return "endpoint_unavailable"
    if isinstance(error, ValueError) and ("changed since" in low or "is stale" in low):
        return "stale_revision"
    if isinstance(error, ValueError) and _FIELD.match(text):     # "binding: ..." names the field that is wrong
        return "field_error"
    return None


def describe(error: BaseException) -> Optional[dict]:
    """{status, detail} for an exception that is one of the states, else None."""
    state = classify(error)
    if state is None:
        return None
    text = str(error).strip("'\"") or {"cancelled": "This was stopped."}.get(state, "That did not work.")
    field = getattr(error, "field", None)
    if state == "field_error" and field is None:
        found = _FIELD.match(text)
        field = found.group(1) if found else None
    return {"status": STATUS[state], "detail": failure(text, state, field)}


def http_error(error: BaseException, default_status: int = 422):
    """The HTTPException a route raises for `error`: a state detail when `studio_states` is on, else the plain message
    with the status the route always used. Never raises its own error."""
    from fastapi import HTTPException
    if enabled():
        found = describe(error)
        if found:
            return HTTPException(found["status"], found["detail"])
    return HTTPException(default_status, str(error).strip("'\""))
