"""A job's brief changing, and only the checks that depend on it going again (2.4.0 Bots §3, host feature
`brief_invalidation`, off).

A delegated job's brief is kept as named facts (date, location, title: whatever the lead names), each stored as a
digest, never its text. Each card of the job declares which facts it depends on (`declare`). When the brief changes
(`change`), the facts whose digest moved are the changed keys; a card is invalidated when it depends on a changed key,
or when it depends (card `depends_on`, services/task_service.py) on a card that is invalidated. Every other card keeps
its result. An invalidated card that is not running goes back to Ready with a note naming the changed facts (the same
"request changes" path a person's review takes, services/task_service.set_card_status); a running one is marked to
redo and left to finish, since its result is stale. A card with no declaration depends on the whole brief.

Each change leaves a receipt: the changed keys, the cards invalidated and kept (with the run each kept card was
accepted on), who changed it, who reviewed it and the person's recorded choice. Owner scoped: one store per account.
"""
from __future__ import annotations

import hashlib
import json
import os
import threading
import time
from typing import Optional

from core.atomic_io import read_json, write_json_atomic

FEATURE = "brief_invalidation"
KEEP_RECEIPTS = 50
_lock = threading.Lock()


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _path() -> str:
    from core import accounts
    return os.path.join(accounts.account_dir(), "bot_briefs.json")


def _load() -> dict:
    data = read_json(_path(), {})
    return data if isinstance(data, dict) else {}


def _save(data: dict) -> None:
    os.makedirs(os.path.dirname(_path()), exist_ok=True)
    write_json_atomic(_path(), data)


def _digest(value) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, default=str).encode("utf-8")).hexdigest()[:20]


def _clean_facts(facts) -> dict:
    if not isinstance(facts, dict) or not facts or len(facts) > 40:
        raise ValueError("A brief is 1 to 40 named facts")
    out = {}
    for key, value in facts.items():
        if not isinstance(key, str) or not 0 < len(key.strip()) <= 60:
            raise ValueError("A brief fact needs a short name")
        out[key.strip().lower()] = _digest(value)
    return out


def set_brief(root_id: str, facts: dict, *, now: Optional[float] = None) -> dict:
    now = time.time() if now is None else now
    with _lock:
        data = _load()
        job = data.setdefault(root_id, {"cards": {}, "receipts": []})
        job.update(facts=_clean_facts(facts), revision=int(job.get("revision") or 0) + 1, at=now)
        _save(data)
        return {"root_id": root_id, "revision": job["revision"], "keys": sorted(job["facts"])}


def declare(root_id: str, card_id: str, keys) -> None:
    keys = sorted({str(k).strip().lower() for k in keys or () if str(k).strip()})
    with _lock:
        data = _load()
        job = data.setdefault(root_id, {"cards": {}, "receipts": []})
        job["cards"][card_id] = keys
        _save(data)


def _dependents(cards: list[dict]) -> dict:
    """card id -> the card ids that wait on it."""
    out: dict = {}
    for card in cards:
        for dep in card.get("depends_on") or []:
            out.setdefault(dep, set()).add(card["id"])
    return out


def change(root_id: str, facts: dict, card_ids: list[str], *, by: str, reviewed_by: Optional[str] = None,
           choice: Optional[str] = None, now: Optional[float] = None) -> dict:
    """Apply a new brief to the job's cards (`card_ids`: the cards of this job, from its assignment tree)."""
    from services.task_service import task_service
    now = time.time() if now is None else now
    new = _clean_facts(facts)
    with _lock:
        data = _load()
        job = data.get(root_id)
        if job is None or "facts" not in job:
            raise KeyError(root_id)
        old = job["facts"]
        changed = sorted(k for k in set(old) | set(new) if old.get(k) != new.get(k))
        declared = job.get("cards") or {}
        cards = [c for c in (task_service.get_task(cid) for cid in card_ids) if c]
        hit = {c["id"] for c in cards if changed and (c["id"] not in declared or set(declared[c["id"]]) & set(changed))}
        waiting = _dependents(cards)
        queue = list(hit)
        while queue:
            for later in waiting.get(queue.pop(), ()):
                if later not in hit:
                    hit.add(later)
                    queue.append(later)
        job.update(facts=new, revision=int(job.get("revision") or 0) + 1, at=now)
        _save(data)
    note = "The brief changed (" + ", ".join(changed) + "): do this again against the new brief." if changed else ""
    invalidated, redo, kept = [], [], []
    for card in cards:
        if card["id"] in hit:
            if card.get("status") == "running":
                redo.append(card["id"])
            elif card.get("status") in ("review", "done", "blocked", "backlog", "ready"):
                if card.get("status") != "ready":
                    task_service.set_card_status(card["id"], "ready", note=note, by="kairos")
                invalidated.append(card["id"])
        else:
            kept.append({"card_id": card["id"], "status": card.get("status"), "accepted_run": card.get("run_id")
                         or (card.get("last_run") or {}).get("run_id")})
    receipt = {"at": now, "revision": job["revision"], "changed": changed, "invalidated": sorted(invalidated),
               "redo_when_finished": sorted(redo), "kept": kept, "by": by, "reviewed_by": reviewed_by,
               "choice": choice}
    with _lock:
        data = _load()
        if redo:
            data[root_id].setdefault("redo", [])
            data[root_id]["redo"] = sorted(set(data[root_id]["redo"]) | set(redo))
        data[root_id]["receipts"] = (data[root_id].get("receipts") or [])[-(KEEP_RECEIPTS - 1):] + [receipt]
        _save(data)
    return receipt


def must_redo(root_id: str, card_id: str) -> bool:
    """A card that was running when the brief changed: its result is stale."""
    return card_id in ((_load().get(root_id) or {}).get("redo") or [])


def receipts(root_id: str) -> list[dict]:
    return list((_load().get(root_id) or {}).get("receipts") or [])
