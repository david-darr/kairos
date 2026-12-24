"""The evidence record of one Look and fix run (2.4.0 audit gaps, host feature `studio_evidence`, off).

One record per run: its run id, the project revision it started from, the aspect, the render it checked (file name, size
and SHA-256 checksum), the intervals of the film that were inspected, the measured checks, the visual findings, who
reviewed (a connection and model, or nobody) and whether anyone listened.

Two rules keep the record honest:

- Evidence belongs to the exact file it was made from. A record for an old render stays readable, but `certifies` is true
  only for a file whose checksum is the one recorded, so it can never certify a different file.
- A technical check is passed only by measurement. Checks come in as measured by the delivery checks (`measured_checks`);
  anything else, and any check a model supplies, is kept as "unverified", never "passed". A model's own words are visual
  findings, a separate list that certifies nothing.

Kept beside the project (<video folder>/evidence.json), the last KEEP records.
"""
from __future__ import annotations

import time
from pathlib import Path
from typing import Optional

from core import video_store
from core.atomic_io import read_json, write_json_atomic

FEATURE = "studio_evidence"
KEEP = 40
LISTENING = ("not_heard", "heard", "unavailable")
_STATUS = ("passed", "failed", "unverified")


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _path(video_id: str) -> Path:
    return video_store._folder(video_id) / "evidence.json"


def load(video_id: str) -> dict:
    data = read_json(str(_path(video_id)), {})
    data = data if isinstance(data, dict) else {}
    data.setdefault("records", [])
    return data


def measured_checks(report: Optional[dict]) -> list[dict]:
    """The delivery report's checks as measured evidence: passed or failed by the check itself."""
    out = []
    for c in (report or {}).get("checks") or []:
        out.append({"key": str(c.get("key") or "")[:40], "label": str(c.get("label") or "")[:80],
                    "status": "passed" if c.get("ok") else "failed", "source": "measured", "message": str(c.get("message") or "")[:300]})
    return out


def _checks(checks, source: str) -> list[dict]:
    """Checks as kept: only measurement may pass one. Anything from elsewhere is unverified, whatever it claims."""
    out = []
    for c in checks or []:
        status = c.get("status") if c.get("status") in _STATUS else "unverified"
        if source != "measured" and status == "passed":
            status = "unverified"
        out.append({"key": str(c.get("key") or "")[:40], "label": str(c.get("label") or "")[:80], "status": status,
                    "source": "measured" if source == "measured" else "claimed", "message": str(c.get("message") or "")[:300]})
    return out


def _findings(found) -> list[dict]:
    return [{"beat": f.get("beat"), "time": f.get("time"), "severity": f.get("severity"), "what": str(f.get("what") or "")[:300],
             "source": f.get("source") or "looked"} for f in (found or [])][:60]


def record(video_id: str, run_id: str, *, revision: int, aspect: str, render: Optional[dict], intervals=(), checks=(),
           checks_source: str = "measured", findings=(), reviewer: Optional[dict] = None, listening: str = "not_heard",
           now: Optional[float] = None) -> dict:
    """Keep one run's evidence. `render` is {file, bytes, sha256} of the file the checks were made on (None: no render)."""
    if listening not in LISTENING:
        raise ValueError("listening: not_heard, heard or unavailable")
    entry = {"run_id": str(run_id)[:40], "project_revision": revision, "aspect": aspect,
             "render": {k: (render or {}).get(k) for k in ("file", "bytes", "sha256")} if render else None,
             "inspected": [{"from": round(float(a), 2), "to": round(float(b), 2)} for a, b in intervals][:100],
             "checks": _checks(checks, checks_source), "findings": _findings(findings),
             "reviewer": ({"kind": reviewer.get("kind"), "name": reviewer.get("name"), "model": reviewer.get("model")} if reviewer else None),
             "listening": listening, "at": time.time() if now is None else now}
    with video_store._lock("video-evidence:" + video_id):
        data = load(video_id)
        data["records"] = [r for r in data["records"] if r.get("run_id") != entry["run_id"]] + [entry]
        data["records"] = data["records"][-KEEP:]
        write_json_atomic(str(_path(video_id)), data)
    return entry


def certifies(entry: dict, file) -> bool:
    """Whether this record's checks speak for this file: only when its checksum is the one recorded."""
    from core import video_delivery
    render = (entry or {}).get("render") or {}
    if not render.get("sha256"):
        return False
    try:
        return video_delivery.fingerprint(file, fresh=True)["sha256"] == render["sha256"]
    except OSError:
        return False


def listing(video_id: str) -> dict:
    """The records for GET /api/videos/{id}/evidence, newest first. Each says whether the render it was made from is still
    the file on disk (`current`) and so whether it certifies it: an old render's record stays readable and is not current."""
    folder = video_store._folder(video_id) / "renders"
    out = []
    for entry in reversed(load(video_id)["records"]):
        render = entry.get("render") or {}
        path = folder / render["file"] if render.get("file") else None
        on_disk = bool(path and path.is_file())
        current = on_disk and certifies(entry, path)
        out.append({**entry, "current": current, "render_on_disk": on_disk,
                    "certifies": ("this file" if current else "nothing now: the file is not the one it checked")})
    return {"records": out}
