"""A typed "unavailable" result (2.4.0, shared contracts; host feature `typed_unavailable`, off by default).

When a capability belongs to another package that has not supplied it here (a feature that is off, a provider without
the tool, a platform without the device), the answer says so in one shape instead of a bare 404 or a string: the
status 424 with `{"unavailable": {"capability", "reason", "recovery", "owner"}}`. `Unavailable` is the exception a
service raises; `result()` is the dict a tool or a route returns; `response()` is the route's JSON answer. With the
feature off, `response()` answers as before (404 with the reason), so an older client keeps its behaviour.
"""
from typing import Optional

FEATURE = "typed_unavailable"
OWNERS = ("kip", "bots", "chat", "studio", "voice", "provider", "platform")


class Unavailable(Exception):
    def __init__(self, capability: str, reason: str, recovery: str = "", owner: str = "bots"):
        super().__init__(reason)
        self.capability, self.reason, self.recovery = capability, reason, recovery
        self.owner = owner if owner in OWNERS else "bots"


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def result(capability: str, reason: str, recovery: str = "", owner: str = "bots") -> dict:
    return {"ok": False, "unavailable": {"capability": capability, "reason": reason, "recovery": recovery,
                                          "owner": owner if owner in OWNERS else "bots"}}


def is_unavailable(value) -> bool:
    return isinstance(value, dict) and isinstance(value.get("unavailable"), dict) and value.get("ok") is False


def response(error: Unavailable):
    """A FastAPI response for the error: 424 and the typed body while on, 404 with the reason while off."""
    from fastapi.responses import JSONResponse
    if enabled():
        return JSONResponse(result(error.capability, error.reason, error.recovery, error.owner), status_code=424)
    return JSONResponse({"detail": error.reason}, status_code=404)
