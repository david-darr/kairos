"""Which model connection a task feature uses (2.4.0, R4): one rule instead of one per feature.

A feature names what it needs and the person's pick, if any:
- "text": a plain completion (Studio's Ask Kairos, a style pack from a brief). Any connection.
- "see": pictures sent in the message (Look and fix). Claude Code, or a local or API connection the person marked as
  accepting images. Codex and Antigravity read pictures only through their file tools.

Without a pick: the one default for everything (core/default_model.py `for_now`), so a sign-in, else a local model, and
an API key only when nothing else is connected.

The person's pick always wins: it is used when it meets the need and never quietly swapped for another when it does
not; the answer then says why, and which of their connections would. Owner-scoped like every model connection read
(core/model_endpoints.py lists the current account's).
"""
from __future__ import annotations

from typing import Optional

NEEDS = ("text", "see")


def can_see(endpoint) -> bool:
    if not endpoint:
        return False
    return endpoint.get("kind") == "claude_cli" or (endpoint.get("kind") in ("local", "api") and bool(endpoint.get("supports_images")))


def meets(endpoint, need: str) -> bool:
    return can_see(endpoint) if need == "see" else bool(endpoint)


def choose(need: str, endpoint_id: Optional[str] = None) -> dict:
    """{ok: True, endpoint} or {ok: False, why, others: [names]}."""
    if need not in NEEDS:
        raise ValueError(f"need: one of {', '.join(NEEDS)}")
    from core import default_model, model_endpoints
    listed = list(model_endpoints.list_endpoints())
    fitting = [e for e in listed if meets(e, need)]
    if endpoint_id:
        endpoint = model_endpoints.get_endpoint(endpoint_id)
        if endpoint is None:
            return {"ok": False, "why": "That model connection is gone.", "missing": True,
                    "others": [e["name"] for e in fitting]}
        if not meets(endpoint, need):
            return {"ok": False, "why": f"{endpoint.get('name') or 'This connection'} cannot be sent pictures by this loop.",
                    "others": [e["name"] for e in fitting if e["id"] != endpoint_id]}
        return {"ok": True, "endpoint": endpoint}
    endpoint = default_model.for_now(lambda e: meets(e, need))
    if endpoint is None:
        names = [e["name"] for e in fitting]   # an API key beside a sign-in that cannot do this: the person's to pick
        why = ("No model connection is set up." if not listed else "None of your model connections can see pictures." if not names else
               f"Only {names[0]} can see pictures here, and it costs money each time. Pick it to use it.")
        return {"ok": False, "why": why, "none": not listed, "others": names}
    return {"ok": True, "endpoint": endpoint}


def require(need: str, endpoint_id: Optional[str] = None, missing: str = "This needs a model connection.") -> dict:
    """The connection, or LookupError: "No such model connection." for a pick that is gone, else `missing` (the
    feature's own words for where to add one) or the reason."""
    picked = choose(need, endpoint_id)
    if picked["ok"]:
        return picked["endpoint"]
    if picked.get("missing"):
        raise LookupError("No such model connection.")
    raise LookupError(missing if picked.get("none") or need == "text" else picked["why"])
