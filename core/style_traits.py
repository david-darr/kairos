"""A reference video's style, one trait at a time (2.4.0 Studio D, host feature `studio_style_traits`).

core/style_reference.py measures a reference and map_fields() turns the report into pack fields all at once. Studio D
lets the person take only some of it: colour, pacing, camera, transitions, captions and sound are switched on or off
separately, and what the person locked on purpose always wins over what was inferred from the reference.

- `traits(report)`: each trait with what it is based on: `measured` (counted from frames or samples: palette, shot
  lengths, loudness), `estimated` (a guess from motion or edges: camera moves, transitions, caption band) or `unknown`
  (nothing to read, e.g. no audio track). Shown before any sample is made.
- `select(report, on, locks)`: the pack fields for the traits switched on, with the person's locks laid over them,
  and `cannot_match` for those traits only (from map_fields' limits), so an honest limit shows before a sample.
- `reuse_or_none(path)` / `remember(path, reference_id)`: the same file read twice in one account reuses the first
  report, found by the file's SHA-256 in this account's own index; another account never sees it.

Measurement only: nothing here writes a pack, renders or calls a model.
"""
from __future__ import annotations

import hashlib
import os
from typing import Optional

TRAITS = ("colour", "pacing", "camera", "transitions", "captions", "sound")
FEATURE = "studio_style_traits"
INDEX = "by_digest.json"
# Which pack fields (map_fields keys, then sub keys) each trait owns.
OWNS = {"colour": (("look", None),), "pacing": (("pacing", None), ("voice", None)),
        "camera": (("scenes", "cameras"),), "transitions": (("scenes", "transitions"),),
        "captions": (("captions", None),), "sound": (("music", None),)}
LIMIT_WORDS = {"captions": ("Captions",), "transitions": ("dissolve",), "colour": ("Photo or filmed",),
               "camera": ("Photo or filmed",)}


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def traits(report: dict) -> dict:
    """{trait: {basis, summary}} from a stored report. Summary is numbers and labels only."""
    shots = report.get("shots") or {}
    sec = shots.get("seconds") or {}
    palette = report.get("palette") or {}
    audio = report.get("audio") or {}
    speech = audio.get("speech") or {}
    cams = (report.get("camera") or {}).get("counts") or {}
    moves = (report.get("transitions") or {}).get("counts") or {}
    placement = (report.get("captions") or {}).get("placement")
    out = {
        "colour": {"basis": "measured" if palette.get("colours") else "unknown",
                   "summary": {"colours": [c.get("hex") for c in palette.get("colours") or []][:6],
                               "drawn": (report.get("look") or {}).get("drawn")}},
        "pacing": {"basis": "measured" if sec.get("mean") else "unknown",
                   "summary": {"median_shot_seconds": sec.get("median"), "shots_per_minute": shots.get("per_minute"),
                               "words_per_second": speech.get("words_per_second")}},
        "camera": {"basis": "estimated" if cams else "unknown", "summary": {"moves": dict(cams)}},
        "transitions": {"basis": "estimated" if moves else "unknown", "summary": {"kinds": dict(moves)}},
        "captions": {"basis": "estimated" if placement else "unknown", "summary": {"placement": placement}},
        "sound": {"basis": "measured" if audio.get("present") else "unknown",
                  "summary": {"loudness_dbfs": audio.get("loudness_dbfs"), "music": audio.get("music")}},
    }
    return out


def _clean_on(on) -> dict:
    on = on if isinstance(on, dict) else {}
    return {t: bool(on.get(t, True)) for t in TRAITS}


def select(report: dict, on=None, locks=None) -> dict:
    """The pack fields for the switched-on traits, locks on top, and the limits of those traits only."""
    from core import style_reference
    fields, matched, limits = style_reference.map_fields(report)
    on = _clean_on(on)
    locks = locks if isinstance(locks, dict) else {}
    out: dict = {}
    for trait, owned in OWNS.items():
        if not on[trait]:
            continue
        for key, sub in owned:
            if key not in fields:
                continue
            if sub is None:
                out[key] = fields[key]
            elif sub in (fields[key] or {}):
                out.setdefault(key, {})[sub] = fields[key][sub]
    locked = []
    for key, value in locks.items():
        if key in ("look", "pacing", "scenes", "captions", "music", "voice") and isinstance(value, dict):
            merged = dict(out.get(key) or {})
            merged.update(value)       # a lock is the person's own choice: it wins over the reference
            out[key] = merged
            locked.append(key)
    cannot = [line for line in limits
              if any(on[t] and any(w in line for w in LIMIT_WORDS.get(t, ())) for t in TRAITS)]
    basis = traits(report)
    return {"fields": out, "on": on, "locked": sorted(locked), "cannot_match": cannot,
            "basis": {t: basis[t]["basis"] for t in TRAITS if on[t]}}


# -- the same file read once per account -----------------------------------------------------------------------

def file_digest(path) -> str:
    sha = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            sha.update(block)
    return sha.hexdigest()


def _index_path() -> str:
    from core import style_reference
    return os.path.join(str(style_reference.root()), INDEX)


def _read_key(path, start: float) -> str:
    """The bytes, and where the read of them began: another part of the same video is another reading."""
    return file_digest(path) + (f"@{start:.3f}" if start else "")


def reuse_or_none(path, start: float = 0.) -> Optional[dict]:
    """This account's earlier report of the exact same bytes read from the same point, or None."""
    from core import style_reference
    from core.atomic_io import read_json
    index = read_json(_index_path(), {}) or {}
    reference_id = index.get(_read_key(path, start)) if isinstance(index, dict) else None
    if not reference_id:
        return None
    try:
        return style_reference.get(reference_id)
    except LookupError:
        return None


def remember(path, reference_id: str, start: float = 0.) -> None:
    from core.atomic_io import read_json, write_json_atomic
    index = read_json(_index_path(), {}) or {}
    index = index if isinstance(index, dict) else {}
    index[_read_key(path, start)] = reference_id
    os.makedirs(os.path.dirname(_index_path()), exist_ok=True)
    write_json_atomic(_index_path(), index)
