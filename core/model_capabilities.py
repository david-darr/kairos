"""What each model connection can do for Studio, per model and per task (2.4.0 audit gaps, host feature
`studio_model_probes`).

A task is one of plan_and_edit, frame_review or checks_only. For a connection and a model, each task is one of:

- supported: it works, and says why we believe so;
- unavailable: it cannot work here, with the reason;
- unverified: it might work, but nothing on this install has proven it yet.

The answer comes from a probe result kept for that (connection, model, task) when there is one, else from the plain rule
for the connection's kind (`baseline`). A probe that fails marks that one task unavailable and nothing else. A
connection's `capability_revision` goes up by one whenever any of its probe results changes (status or reason), so a
client that read the old revision knows its picture of the connection is old. Nothing here makes a network call or runs
a model by itself: a probe is a function the caller supplies (a local fixture in tests; a real call is the caller's own, paid and
permission-gated act), and its result is only recorded here.

Kept per account (<account folder>/studio/capabilities.json). Names, kinds and reasons only: no credentials, no
addresses, no transcripts.
"""
from __future__ import annotations

import os
import threading
import time
from typing import Callable, Optional

from core.atomic_io import read_json, write_json_atomic

FEATURE = "studio_model_probes"
TASKS = ("plan_and_edit", "frame_review", "checks_only")
STATUSES = ("supported", "unavailable", "unverified")
_lock = threading.Lock()


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _path() -> str:
    from core import accounts
    return os.path.join(accounts.account_dir(), "studio", "capabilities.json")


def _load() -> dict:
    data = read_json(_path(), {})
    data = data if isinstance(data, dict) else {}
    data.setdefault("revisions", {})
    data.setdefault("probes", {})
    return data


def _save(data: dict) -> None:
    os.makedirs(os.path.dirname(_path()), exist_ok=True)
    write_json_atomic(_path(), data)


def _model_of(endpoint: dict, model_id: Optional[str]) -> str:
    return str(model_id or endpoint.get("model") or "")[:120]


def _key(endpoint_id: str, model: str, task: str) -> str:
    return f"{endpoint_id}|{model}|{task}"


def revision(endpoint_id: str) -> int:
    return int(_load()["revisions"].get(endpoint_id, 0))


def recorded(endpoint_id: str, model: str, task: str) -> Optional[dict]:
    """The stored probe result of one (connection, model, task), or None."""
    found = _load()["probes"].get(_key(endpoint_id, model, task))
    return dict(found) if found else None


def record_probe(endpoint_id: str, model_id: Optional[str], task: str, status: str, reason: str,
                 now: Optional[float] = None) -> dict:
    """Keep one probe result. The connection's revision goes up only when the result differs from the one kept."""
    from core import model_endpoints
    if task not in TASKS:
        raise ValueError("task: plan_and_edit, frame_review or checks_only")
    if status not in STATUSES:
        raise ValueError("status: supported, unavailable or unverified")
    endpoint = model_endpoints.get_endpoint(endpoint_id)
    if endpoint is None:
        raise LookupError("No such model connection.")
    model = _model_of(endpoint, model_id)
    reason = " ".join(str(reason or "").split())[:300]
    with _lock:
        data = _load()
        key = _key(endpoint_id, model, task)
        before = data["probes"].get(key)
        changed = before is None or (before.get("status"), before.get("reason")) != (status, reason)
        data["probes"][key] = {"status": status, "reason": reason, "at": time.time() if now is None else now}
        if changed:
            data["revisions"][endpoint_id] = int(data["revisions"].get(endpoint_id, 0)) + 1
        _save(data)
        return {"changed": changed, "capability_revision": int(data["revisions"].get(endpoint_id, 0)),
                "status": status, "reason": reason}


def probe(endpoint_id: str, model_id: Optional[str], task: str, prober: Callable[[dict, str, str], tuple]) -> dict:
    """Run a caller-supplied probe `prober(endpoint, model, task) -> (status, reason)` and keep what it says. A probe
    that raises is a failed probe: this task becomes unavailable, with the error's first words, and no other task moves."""
    from core import model_endpoints
    endpoint = model_endpoints.get_endpoint(endpoint_id)
    if endpoint is None:
        raise LookupError("No such model connection.")
    model = _model_of(endpoint, model_id)
    try:
        status, reason = prober(endpoint, model, task)
    except Exception as error:   # a failed probe disables this task only
        status, reason = "unavailable", f"The check for this task failed: {str(error).strip()[:160] or type(error).__name__}"
    if status not in STATUSES:
        status, reason = "unverified", "The check gave no clear answer."
    return record_probe(endpoint_id, model, task, status, reason)


def baseline(endpoint: dict, model: str, task: str) -> dict:
    """The plain rule for a connection's kind, before any probe: {status, reason}."""
    from core import task_models
    if task == "checks_only":
        return {"status": "supported", "reason": "Measured on this computer; no model is used."}
    if task == "plan_and_edit":
        return {"status": "supported", "reason": "Answers a plain request."}
    if task == "frame_review":
        if task_models.can_see(endpoint):
            if endpoint.get("kind") == "claude_cli":
                return {"status": "supported", "reason": "Claude Code takes pictures in the message."}
            return {"status": "supported", "reason": "You marked this connection as accepting pictures."}
        from core import video_lookfix
        adapter = video_lookfix.image_adapter(endpoint.get("kind"))
        if adapter is not None and adapter.transport == "file_bridge":
            proven = video_lookfix.image_input_proven(endpoint)
            if proven:
                return {"status": "supported", "reason": f"Pictures reach it through {adapter.name}, proven on this install."}
            return {"status": "unverified", "reason": f"It reads pictures only through {adapter.name}, and that has not been "
                                                      "proven on this install yet. Frame review stays off until it is."}
        return {"status": "unavailable", "reason": f"{endpoint.get('name') or 'This connection'} cannot be sent pictures by this loop."}
    raise ValueError("task: plan_and_edit, frame_review or checks_only")


def resolve(endpoint: dict, model_id: Optional[str], task: str) -> dict:
    """{status, reason, source}: a kept probe result when there is one, else the kind's plain rule."""
    model = _model_of(endpoint, model_id)
    kept = recorded(endpoint["id"], model, task)
    if kept:
        return {"status": kept["status"], "reason": kept["reason"], "source": "probe"}
    return {**baseline(endpoint, model, task), "source": "rule"}


def tasks_for(endpoint: dict, model_id: Optional[str] = None) -> dict:
    """Each task's {status, reason, source}, plus the older `supported` and `why` a client already reads."""
    out = {}
    for task in TASKS:
        got = resolve(endpoint, model_id, task)
        out[task] = {**got, "supported": got["status"] == "supported", "why": None if got["status"] == "supported" else got["reason"]}
    from core import video_lookfix
    adapter = video_lookfix.image_adapter(endpoint.get("kind"))      # Codex, Antigravity: the person can Test it
    out["frame_review"]["testable"] = bool(adapter and adapter.transport == "file_bridge" and adapter.run)
    return out


def connection_view(endpoint: dict, model_id: Optional[str] = None) -> dict:
    return {"model": _model_of(endpoint, model_id) or None, "tasks": tasks_for(endpoint, model_id),
            "capability_revision": revision(endpoint["id"])}


def task_ok(endpoint_id: str, model_id: Optional[str], task: str) -> dict:
    """{ok, status, reason} for a route that needs one task: it refuses only when this task is not supported."""
    from core import model_endpoints
    endpoint = model_endpoints.get_endpoint(endpoint_id)
    if endpoint is None:
        return {"ok": False, "status": "unavailable", "reason": "That model connection is gone."}
    got = resolve(endpoint, model_id, task)
    return {"ok": got["status"] == "supported", **got}


def local_probe(endpoint: dict, model: str, task: str) -> tuple:
    """The probe that needs no model call and no network: what this computer can tell about the connection itself.
    Returns (status, reason). A task that only a live run could prove stays unverified, never supported."""
    from core import cli_env, model_endpoints
    if task == "checks_only":
        return "supported", "Measured on this computer; no model is used."
    if task == "plan_and_edit":
        try:
            if endpoint.get("kind") in ("claude_cli", "codex_cli", "antigravity_cli"):
                cli_env.account_for_endpoint(endpoint)
            else:
                model_endpoints.resolve_runtime(endpoint["id"])
        except cli_env.SignInUnavailable:
            return "unavailable", "This connection's sign-in is not available. Reconnect it in Settings."
        except Exception:
            return "unavailable", "This connection is not set up completely. Check it in Settings."
        return "supported", "Set up and signed in."
    got = baseline(endpoint, model, task)
    return got["status"], got["reason"]
