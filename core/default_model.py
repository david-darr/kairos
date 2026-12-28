"""Which connection is used when the person picked none: the one rule every feature asks (Kip, bots, tasks, Studio).

1. The person's own pick. It is the caller's to use, and is never swapped for another.
2. A sign-in: Claude, then Codex, then Antigravity. Who has Claude keeps the model they always had.
3. A local model that can do the job.
4. An API key, only when nothing else is connected, because it costs money each time. The page then names it.
With nothing connected there is no answer, and the person is asked to connect one (CONNECT; the pages open the guide).

`standing` is the steady default a bot, its conversations and a task hang on: it changes only with what is connected. A
usage limit does not move it, they wait for the reset or use the backup chosen for them. `for_now` is for one request
that is made and over: a sign-in at its limit or signed out is passed over, but never for a key.

Connections are the current account's own and those shared with it (core/model_endpoints.py)."""
from __future__ import annotations

from typing import Callable, Optional

SIGN_INS = ("claude_cli", "codex_cli", "antigravity_cli")
SMALL_WINDOW = 8192      # a local model below this hardly holds Kairos's own instructions (core/model_endpoints.py)
CONNECT = "Connect a model first, in Settings > Models and voice > Models and connections. Any one will do."


def place(row: Optional[dict]) -> int:
    """Where a connection stands in the order above; one that is gone, or none, stands with the keys."""
    kind = (row or {}).get("kind")
    if kind in SIGN_INS:
        return SIGN_INS.index(kind)
    return 10 + ((row.get("num_ctx") or SMALL_WINDOW) < SMALL_WINDOW) if kind == "local" else 20


def candidates(fits: Optional[Callable] = None, rows: Optional[list] = None) -> list[dict]:
    """The connections that may be used without being picked, in the order above. `rows`: only of these."""
    from core import model_endpoints
    listed = [e for e in (model_endpoints.list_endpoints() if rows is None else rows) if e.get("id")]
    paid_only = all(place(row) == 20 for row in listed)
    return sorted((row for row in listed if (paid_only or place(row) < 20) and (fits is None or fits(row))), key=place)


def _full(row: dict) -> dict:
    from core import model_endpoints
    return model_endpoints.get_endpoint(row["id"]) or row


def standing(fits: Optional[Callable] = None) -> Optional[dict]:
    rows = candidates(fits)
    return _full(rows[0]) if rows else None


def ready(row: dict) -> bool:
    """Not known to be signed out or at its limit. Reads what Kairos already keeps, no network call."""
    from services import limit_watch
    return row.get("kind") not in SIGN_INS or not (limit_watch.blocked_until(row["id"]) or limit_watch.sign_in_problem(row["id"]))


def for_now(fits: Optional[Callable] = None) -> Optional[dict]:
    """None of them ready: the first, whose own words say what is wrong."""
    rows = candidates(fits)
    found = next((row for row in rows if ready(row)), rows[0] if rows else None)
    return _full(found) if found else None


def for_tasks() -> Optional[dict]:
    """What a task or a bot's routine without a pick runs on: `standing`, except that Claude Code signed in on this computer goes
    before anything but a Claude connection, as it always did. No connection stands for it: `id` is None. None: nothing at all."""
    row = standing()
    if (row or {}).get("kind") != "claude_cli" and claude_here():
        return {"id": None, "name": "Claude Code on this computer", "kind": "claude_cli"}
    return row


def claude_here() -> bool:
    """Claude Code signed in on this computer, also when no connection was ever made for it: tasks have always run on it."""
    try:
        from core import cli_sign_ins
        return bool(cli_sign_ins.details("claude", cli_sign_ins.FIRST).get("signed_in"))
    except Exception:  # noqa: BLE001 - not known is not signed in
        return False
