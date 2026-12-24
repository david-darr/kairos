"""A second step for a standing approval answered from a paired device (security review M2, 2026-12-12).

An approval that only covers the one request in front of the person ("Allow once", "Deny") is answered from a phone
as it always was. One that lasts (an "always" rule, a saved command, a team grant) is a grant of power that outlives the
request, so a paired device must send it twice: the first answer returns a short one-time code bound to that request,
that choice and that device, and the same answer sent again with the code goes through. A stolen token used by a script
still can; one used by something that does not read the answer, or by a replayed or forged request, cannot, and every
such grant is written to the audit with the device it came from. Codes live in memory for 90 seconds.
"""
import secrets
import threading
import time
from typing import Optional

TTL_SECONDS = 90
STANDING_SCOPES = ("forever", "command", "team", "session")
_lock = threading.Lock()
_issued: dict[tuple, tuple[str, float]] = {}


def needs_confirmation(scope: Optional[str]) -> bool:
    return scope in STANDING_SCOPES


def issue(device_id: str, request_id: str, choice: str, now: Optional[float] = None) -> str:
    now = time.time() if now is None else now
    code = secrets.token_hex(4)
    with _lock:
        for key in [k for k, (_, until) in _issued.items() if until <= now]:
            del _issued[key]
        _issued[(device_id, request_id, choice)] = (code, now + TTL_SECONDS)
    return code


def redeem(device_id: str, request_id: str, choice: str, code: Optional[str], now: Optional[float] = None) -> bool:
    """True once for the code issued to this device for this request and choice, while it lasts."""
    now = time.time() if now is None else now
    with _lock:
        held = _issued.pop((device_id, request_id, choice), None)
    return bool(held and isinstance(code, str) and held[1] > now and secrets.compare_digest(held[0], code))
