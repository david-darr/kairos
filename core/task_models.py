"""Which model connection a task feature uses (2.4.0, R4): one rule instead of one per feature.

A feature names what it needs and the person's pick, if any:
- "text": a plain completion (Studio's Ask Kairos, a style pack from a brief). Any connection the person picks;
  without a pick the first in their Settings order that answers a plain request, so not Codex or Antigravity, whose
  CLIs run as agents.
- "see": pictures sent in the message (Look and fix). Claude Code, or a local or API connection the person marked as
  accepting images. Codex and Antigravity read pictures only through their file tools.

The person's pick always wins: it is used when it meets the need and never quietly swapped for another when it does
not; the answer then says why, and which of their connections would. Owner-scoped like every model connection read
(core/model_endpoints.py lists the current account's).
"""
from __future__ import annotations

from typing import Optional

AGENT_CLIS = ("codex_cli", "antigravity_cli")
NEEDS = ("text", "see")


def can_see(endpoint) -> bool:
    if not endpoint:
        return False
    return endpoint.get("kind") == "claude_cli" or (endpoint.get("kind") in ("local", "api") and bool(endpoint.get("supports_images")))


def meets(endpoint, need: str) -> bool:
    return can_see(endpoint) if need == "see" else bool(endpoint)


def _default_ok(endpoint, need: str) -> bool:
    return can_see(endpoint) if need == "see" else endpoint.get("kind") not in AGENT_CLIS


def choose(need: str, endpoint_id: Optional[str] = None) -> dict:
    """{ok: True, endpoint} or {ok: False, why, others: [names]}."""
    if need not in NEEDS:
        raise ValueError(f"need: one of {', '.join(NEEDS)}")
    from core import model_endpoints
    listed = list(model_endpoints.list_endpoints())
    fitting = [e for e in listed if _default_ok(e, need)]
    if endpoint_id:
        endpoint = model_endpoints.get_endpoint(endpoint_id)
        if endpoint is None:
            return {"ok": False, "why": "That model connection is gone.", "missing": True,
                    "others": [e["name"] for e in fitting]}
        if not meets(endpoint, need):
            return {"ok": False, "why": f"{endpoint.get('name') or 'This connection'} cannot be sent pictures by this loop.",
                    "others": [e["name"] for e in fitting if e["id"] != endpoint_id]}
        return {"ok": True, "endpoint": endpoint}
    if not fitting:
        why = ("None of your model connections can see pictures." if need == "see" else
               "None of your model connections answers a plain request.") if listed else "No model connection is set up."
        return {"ok": False, "why": why, "none": not listed, "others": []}
    first = fitting[0]
    return {"ok": True, "endpoint": model_endpoints.get_endpoint(first["id"]) or first}


def require(need: str, endpoint_id: Optional[str] = None, missing: str = "This needs a model connection.") -> dict:
    """The connection, or LookupError: "No such model connection." for a pick that is gone, else `missing` (the
    feature's own words for where to add one) or the reason."""
    picked = choose(need, endpoint_id)
    if picked["ok"]:
        return picked["endpoint"]
    if picked.get("missing"):
        raise LookupError("No such model connection.")
    raise LookupError(missing if picked.get("none") or need == "text" else picked["why"])
