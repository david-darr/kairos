"""Studio's uploaded references as analysis jobs (2.4.0 Studio D, host feature `studio_references`).

A person attaches a video through the app's own upload (/api/chat/attachments) and Studio reads it here:

- start(owner, attachment_id): the handle must be a file in this account's own uploads (style_reference.resolve_source
  checks it: a link, a path or another account's file is refused before any work), and its container is checked before
  the expensive read. The read is a job with its own id: queued, analyzing, ready, failed or cancelled. The same bytes
  uploaded twice in one account reuse the first report (style_traits.reuse_or_none: another account never sees it).
- the job reports measured progress (0 to 1, from the read's own steps), the duration of the video and how much of it
  is read (`analyzed_seconds`, `analyzed_range`, and `exceeds_limit` when the video is longer than the most Kairos
  reads), and can be cancelled: FFmpeg is stopped, nothing is saved and the job says cancelled.
- propose(owner, id, binding): the finished report goes to a model on the person's own connection (the injected `ask`
  in tests) and what comes back is data: it is parsed, limited to the pack's own fields, and has to pass the same
  checks as any proposed style (no names from the reference, no exact match, original characters). It makes a draft
  version of a style pack, never approved: the sample and the approval are the pack's own operations
  (/api/style-packs/{id}/versions/{v}/sample and /approve), which only the person takes.

Raw links never reach the analyzer: the only input is an attachment id, and a link a person pastes into a draft stays
context only (tabs/studio/drafts.py), never fetched. Owner identity is the signed-in user the route passes, never
anything a model or the request body says.

Records are kept per account in style_references/studio_references.json (the last KEEP); a job found live in the file
but not running in this process (a restart) is reported failed as interrupted, never as still going.
"""
from __future__ import annotations

import asyncio
import logging
import re
import secrets
import shutil
import threading
import time
from typing import Awaitable, Callable, Optional

from core import accounts, style_reference, style_traits
from core.atomic_io import read_json, write_json_atomic

logger = logging.getLogger(__name__)

FEATURE = "studio_references"
FILE = "studio_references.json"
KEEP = 60
ATTACHMENT_ID = re.compile(r"[a-f0-9]{12}")
REFERENCE_ID = re.compile(r"[a-f0-9]{12}")
LIVE_STATUSES = ("queued", "analyzing")
ENDED = ("ready", "failed", "cancelled")
EFFORT = re.compile(r"[a-z]{2,16}")
MODEL = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:/@\[\]-]{0,119}")

# The reading step, replaceable by a test (or by a faster reader): analyse(path, transcribe, progress=, cancel=).
ANALYSE: Callable = style_reference.analyse_locked
# The model call of propose(): ask(brief, endpoint_id) -> reply text. A test replaces it; there is no live model in tests.
ASK: Optional[Callable[[str, Optional[str]], Awaitable[str]]] = None
# How a job is run: a thread by default; a test may run it inline.
SPAWN: Callable = lambda target: threading.Thread(target=target, daemon=True, name="studio-reference").start()

_lock = threading.RLock()
_live: dict[tuple[str, str], threading.Event] = {}      # (account, reference id) -> its cancel flag, while a job runs here


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _path() -> str:
    return str(style_reference.root() / FILE)


def _load() -> dict:
    data = read_json(_path(), {})
    return data if isinstance(data, dict) else {}


def _save(data: dict) -> None:
    style_reference.root().mkdir(parents=True, exist_ok=True)
    mine = sorted(data, key=lambda k: data[k].get("created") or 0)
    for old in [k for k in mine[:max(0, len(mine) - KEEP)] if data[k].get("status") in ENDED]:
        data.pop(old)
    write_json_atomic(_path(), data)


def _key(reference_id: str) -> tuple[str, str]:
    return accounts.effective_account(), reference_id


def public(record: dict) -> dict:
    """What a client may read: no owner, no attachment, no path."""
    out = {k: record.get(k) for k in ("reference_id", "job_id", "status", "progress", "analyzed_seconds", "duration",
                                      "analyzed_range", "exceeds_limit", "report_id", "error", "reused", "stage",
                                      "has_audio", "start_at", "created", "updated")}
    out["id"] = record["reference_id"]
    out["proposals"] = [{k: p.get(k) for k in ("proposal_id", "pack_id", "version", "status", "created")}
                        for p in record.get("proposals") or []]
    return out


def _mine(data: dict, owner: str, reference_id: str) -> dict:
    record = data.get(reference_id) if isinstance(reference_id, str) and REFERENCE_ID.fullmatch(reference_id) else None
    if record is None or record.get("owner") != owner:
        raise LookupError("No such reference.")
    return record


def _update(reference_id: str, **changes) -> Optional[dict]:
    """Change a record; a cancelled one never moves again. None when it is gone."""
    with _lock:
        data = _load()
        record = data.get(reference_id)
        if record is None:
            return None
        if record["status"] in ENDED and changes.get("status") != record["status"]:
            return record
        record.update(changes, updated=time.time())
        _save(data)
        return record


def _reconcile(record: dict) -> dict:
    """A job the file calls live, that nothing here is running (the app restarted), is failed as interrupted."""
    if record.get("status") in LIVE_STATUSES and _key(record["reference_id"]) not in _live:
        fixed = _update(record["reference_id"], status="failed", error="The reading was interrupted. Upload the video again.")
        return fixed or record
    return record


# -- start, read, cancel ------------------------------------------------------------------------------------------------

def _range(source: dict) -> dict:
    """Which part of the video was read, in the video's own time."""
    begin = float(source.get("start") or 0.)
    return {"start": begin, "end": round(begin + float(source.get("analysed_seconds") or 0.), 3)}


def start(owner: str, attachment_id, start_at=0) -> dict:
    """Begin reading an uploaded video, from `start_at` seconds into it. ValueError says why not (before any work); a LookupError is never raised here."""
    from core import style_compare
    style_compare.sweep()
    if not isinstance(attachment_id, str) or not ATTACHMENT_ID.fullmatch(attachment_id):
        raise ValueError("attachment_id: give the id of a video you uploaded here, not a link or a path.")
    if isinstance(start_at, bool) or not isinstance(start_at, (int, float)) or not 0 <= start_at <= 24 * 3600:
        raise ValueError("start_at: the second of the video to start reading at")
    start_at = round(float(start_at), 3)
    try:
        path = style_reference.resolve_source(attachment=attachment_id)
        style_reference.container(path)             # a plain video container: checked before any expensive work
        if start_at and style_reference.probe(path)["seconds"] - start_at < .5:
            raise ValueError("That start is past the end of the video.")
    except style_reference.ReferenceError as problem:
        raise ValueError(str(problem)) from None
    earlier = style_traits.reuse_or_none(path, start_at)       # the same bytes read before in this account (hashing is outside the lock)
    with _lock:
        data = _load()
        for record in data.values():
            if record.get("owner") == owner and record.get("attachment_id") == attachment_id \
                    and (record.get("start_at") or 0) == start_at and record.get("status") in LIVE_STATUSES \
                    and _key(record["reference_id"]) in _live:
                return {**public(record), "replayed": True}         # one read of a file at a time
        reference_id = secrets.token_hex(6)
        now = time.time()
        record = {"reference_id": reference_id, "job_id": secrets.token_hex(8), "owner": owner, "attachment_id": attachment_id, "start_at": start_at,
                  "status": "queued", "progress": 0.0, "analyzed_seconds": 0.0, "duration": None, "analyzed_range": None,
                  "exceeds_limit": False, "report_id": None, "error": None, "reused": False, "stage": "queued",
                  "has_audio": None, "created": now, "updated": now, "proposals": []}
        if earlier is not None:
            source = earlier.get("source") or {}
            record.update(status="ready", progress=1.0, report_id=earlier["id"], reused=True, stage="reused",
                          duration=source.get("seconds"), analyzed_seconds=source.get("analysed_seconds"),
                          analyzed_range=_range(source),
                          exceeds_limit=bool(source.get("truncated")),
                          has_audio=bool((earlier.get("audio") or {}).get("present")))
            data[reference_id] = record
            _save(data)
            return public(record)
        data[reference_id] = record
        _save(data)
        cancel = threading.Event()
        _live[_key(reference_id)] = cancel
        account = accounts.effective_account()
    SPAWN(lambda: _work(account, reference_id, path, cancel, start_at))
    with _lock:
        return public(_load().get(reference_id) or record)       # as it stands: a thread has only just begun, a test's inline run is done


def _work(account: str, reference_id: str, path, cancel: threading.Event, start_at: float = 0.) -> None:
    with accounts.as_account(account):
        try:
            _update(reference_id, status="analyzing", stage="starting")
            last = {"p": 0.0, "stage": None, "span": 0.0}

            def progress(fraction, stage, **info):
                changes = {"progress": round(float(fraction), 3), "stage": stage}
                if "duration" in info:
                    last["span"] = info["span"]
                    changes.update(duration=info["duration"], analyzed_range={"start": start_at, "end": round(start_at + info["span"], 3)},
                                   exceeds_limit=info["duration"] - start_at > info["span"] + .001, has_audio=info.get("has_audio"))
                changes["analyzed_seconds"] = round(last["span"] * min(1.0, fraction), 3)
                if "analyzed_range" in changes or stage != last["stage"] or fraction - last["p"] >= .02:
                    last.update(p=fraction, stage=stage)
                    _update(reference_id, **changes)

            report, images, sheet = ANALYSE(path, True, progress=progress, cancel=cancel, **({"start": start_at} if start_at else {}))
            if cancel.is_set():
                raise style_reference.Cancelled("cancelled")
            saved = style_reference.save(report, images, sheet, by="studio")
            done = _update(reference_id, status="ready", progress=1.0, stage="ready", report_id=saved["id"],
                           analyzed_seconds=saved["source"]["analysed_seconds"], duration=saved["source"]["seconds"],
                           analyzed_range=_range(saved["source"]),
                           exceeds_limit=bool(saved["source"].get("truncated")))
            if done is None or done.get("report_id") != saved["id"]:        # cancelled just as it finished: keep nothing
                shutil.rmtree(style_reference.folder(saved["id"]), ignore_errors=True)
            else:
                style_traits.remember(path, saved["id"], start_at)
        except style_reference.Cancelled:
            _update(reference_id, status="cancelled", stage="cancelled", error=None)
        except (style_reference.ReferenceError, ValueError) as problem:
            _update(reference_id, status="failed", stage="failed", error=str(problem)[:300])
        except Exception as error:         # the class only: a message can carry a path or the person's file name
            logger.exception("studio references: the reading failed")
            _update(reference_id, status="failed", stage="failed",
                    error="The video could not be read (" + type(error).__name__ + "). Try another file.")
        finally:
            _live.pop(_key(reference_id), None)


def get(owner: str, reference_id: str) -> dict:
    from core import style_compare
    style_compare.sweep()
    with _lock:
        return public(_reconcile(_mine(_load(), owner, reference_id)))


def cancel(owner: str, reference_id: str) -> dict:
    """Stop the reading: FFmpeg is killed, nothing is saved and the record says cancelled. A job that already ended is
    returned as it is."""
    with _lock:
        record = _reconcile(_mine(_load(), owner, reference_id))
        if record["status"] in ENDED:
            return public(record)
        flag = _live.get(_key(reference_id))
        if flag is not None:
            flag.set()
        return public(_update(reference_id, status="cancelled", stage="cancelled", error=None) or record)


def report_of(owner: str, reference_id: str) -> dict:
    """The finished report of this person's reference (LookupError until it is ready)."""
    with _lock:
        record = _mine(_load(), owner, reference_id)
    if record.get("status") != "ready" or not record.get("report_id"):
        raise LookupError("This reference has no report yet.")
    return style_reference.get(record["report_id"])


def source_path_for_report(report_id: str):
    """The uploaded video a report was read from, while it is still among this account's uploads; None otherwise."""
    with _lock:
        records = [r for r in _load().values() if r.get("report_id") == report_id]
    for record in sorted(records, key=lambda r: r.get("created") or 0, reverse=True):
        try:
            return style_reference.resolve_source(attachment=record["attachment_id"])
        except style_reference.ReferenceError:
            continue
    return None


# -- propose ---------------------------------------------------------------------------------------------------------------

def clean_binding(binding) -> dict:
    """{endpoint_id, model?, effort?} from a request's binding (model_id is the same as model); ValueError otherwise."""
    if not isinstance(binding, dict) or not isinstance(binding.get("endpoint_id"), str) or not binding["endpoint_id"]:
        raise ValueError("binding: a model connection id")
    model = binding.get("model_id", binding.get("model"))
    if model is not None and (not isinstance(model, str) or not MODEL.fullmatch(model)):
        raise ValueError("binding: model is a model id from the connection's list")
    effort = binding.get("effort")
    if effort is not None and (not isinstance(effort, str) or not EFFORT.fullmatch(effort)):
        raise ValueError("binding: effort is a level name such as low, medium or high")
    return {"endpoint_id": binding["endpoint_id"][:120], **({"model": model} if model else {}), **({"effort": effort} if effort else {})}


def _brief(report: dict) -> str:
    """What the model is asked: the measurements, fenced as data. The report's own words (file name, transcript) are outside
    text and are not in it: measured_text has the numbers only."""
    from core import untrusted
    return ("Make a style from this reference video. These are measurements Kairos took; use them for the look and the pacing. "
            "Never copy anything of the video's own: names, logos, on-screen text, characters or words.\n"
            + untrusted.wrap_untrusted("reference video measurements", style_reference.measured_text(report)))


async def propose(owner: str, reference_id: str, binding, *, ask=None, by: str = "") -> dict:
    """A draft style from a ready reference, on the person's model binding. The model's reply is untrusted data, limited to
    the pack's own fields and checked as any proposed style is (core/style_pack_brief.propose): it can name no
    reference name, choose no exact match and approve nothing. Returns {report_id, proposal_id, status, pack_id,
    version}: status is "draft", and the sample and the approval stay the person's, in the pack's own routes."""
    from core import style_pack_brief, style_pack_store
    binding = clean_binding(binding)
    with _lock:
        record = _mine(_load(), owner, reference_id)
    if record.get("status") != "ready" or not record.get("report_id"):
        raise ValueError("The reference is not ready yet. Wait until it has been read.")
    report = style_reference.get(record["report_id"])
    # The connection is the person's pick and is checked here (LookupError with the reason; never swapped for another).
    from core import task_models
    task_models.require("text", binding["endpoint_id"])
    question = _brief(report)
    reply = await (ask or ASK or style_pack_brief.ask_model)(question, binding["endpoint_id"])
    fields = style_pack_brief.parse_reply(reply)
    fields.pop("characters", None)           # a model cannot name this account's characters
    designs, reported, seen = fields.pop("cast", None), fields.pop("cannot_match", None), fields.pop("seen_text", None)
    fields.pop("match", None)                # the model chooses no match level: it is always inspired here
    fields.pop("reference", None)
    if seen is not None and (not isinstance(seen, list) or not all(isinstance(x, str) for x in seen)):
        seen = None
    meta, found = await asyncio.to_thread(
        style_pack_brief.propose, fields, "A style from a reference video.", designs, reported, None, None, "", by or "model",
        record["report_id"], "inspired", seen, False)
    version = style_pack_store.latest(meta)["version"]
    proposal = {"proposal_id": secrets.token_hex(6), "pack_id": meta["id"], "version": version, "status": "draft",
                "binding": binding, "created": time.time(), "cannot_match": found}
    with _lock:
        data = _load()
        saved = _mine(data, owner, reference_id)
        saved.setdefault("proposals", []).append(proposal)
        saved["proposals"] = saved["proposals"][-10:]
        _save(data)
    return {"report_id": record["report_id"], "proposal_id": proposal["proposal_id"], "status": "draft", "pack_id": meta["id"],
            "version": version, "cannot_match": found,
            "next": {"sample": f"/api/style-packs/{meta['id']}/versions/{version}/sample",
                     "approve": f"/api/style-packs/{meta['id']}/versions/{version}/approve"}}
