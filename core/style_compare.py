"""A style sample beside its reference, at matched points (2.4.0 Studio D, host feature `studio_references`).

A style pack's sample is rendered from a reference's measurements (core/style_pack_sample.py) and scored against it
(style_reference.scorecard). compare() shows the two themselves: the reference and the sample at the same relative times
(a tenth, three tenths ... of each one's length), one frame of each, with what was measured on those frames (the palette,
how light they are, the colour distance between them). A score that rests on a guess or on a frame that is not exactly at
the matched time is labelled uncertain, never shown as a measurement.

The frames are temporary. They are written under this account's style_references/_tmp/<token>/ and read back through
frame_path(); a sweep removes a folder once it is older than TTL_SECONDS (every compare, every read of a frame and at
startup), and revoke_account() removes all of an account's when someone signs out or switches away from it. Another
account never finds them: the folder is in this account's own tree and the token is a random 64-bit name.

The source frame comes from the reference video when it is still in this account's attachments; when it is gone the
nearest keyframe saved with the report stands in and the point says so (`basis: "nearest keyframe"`, uncertain).
Measurement only: nothing here writes a pack, renders or calls a model.
"""
from __future__ import annotations

import io
import logging
import os
import re
import secrets
import shutil
import time
from pathlib import Path

import numpy as np

from core import style_reference

logger = logging.getLogger(__name__)

FEATURE = "studio_references"
TTL_SECONDS = 3600            # a compare's frames live this long
MAX_FOLDERS = 12              # and an account keeps this many compares' frames at most
POINTS = (.1, .3, .5, .7, .9)  # relative positions in the reference and in the sample
NEAR = 1.0                    # a source frame further than this (seconds) from the matched time is not "at" it
CUT_NEAR = .25                # a frame this close to a cut may be part of a transition
TOKEN = re.compile(r"[a-f0-9]{16}")
FRAME = re.compile(r"p[0-9]-(?:source|sample)\.jpg")
TMP = "_tmp"


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def tmp_root() -> Path:
    return style_reference.root() / TMP


# -- the temporary frames ---------------------------------------------------------------------------------------------

def sweep(now: float | None = None, ttl: float = TTL_SECONDS) -> int:
    """Remove this account's frame folders older than ttl (and any beyond MAX_FOLDERS, oldest first). Returns how many."""
    now = time.time() if now is None else now
    base = tmp_root()
    if not base.is_dir():
        return 0
    found = []
    for item in base.iterdir():
        try:
            found.append((item.stat().st_mtime, item))
        except OSError:
            continue
    found.sort(key=lambda pair: pair[0])
    gone = 0
    for index, (stamp, item) in enumerate(found):
        if now - stamp > ttl or len(found) - index > MAX_FOLDERS:
            shutil.rmtree(item, ignore_errors=True)
            gone += 1
    return gone


def revoke_account(account_id: str) -> int:
    """Remove every temporary frame folder of an account (sign-out or switch away). Returns how many."""
    from core import accounts
    try:
        with accounts.as_account(account_id):
            base = tmp_root()
            if not base.is_dir():
                return 0
            count = sum(1 for _ in base.iterdir())
            shutil.rmtree(base, ignore_errors=True)
    except Exception:
        logger.exception("studio references: revoking temporary frames failed")
        return 0
    return count


def revoke_user(username: str | None) -> int:
    """revoke_account for the account a signed-in username belongs to; nothing when there is none."""
    from core import accounts
    try:
        account_id = accounts.account_for_user(username) if username else None
    except Exception:
        account_id = None
    return revoke_account(account_id) if account_id else 0


def sweep_startup() -> int:
    """After a restart every temporary frame is stale: remove them all, in every account."""
    from core import accounts
    total = 0
    for account in accounts.all_accounts():
        try:
            with accounts.as_account(account):
                total += sweep(ttl=-1)
        except Exception:
            logger.exception("studio references: the startup sweep failed for an account")
    return total


def frame_path(token: str, name: str) -> Path:
    """A saved frame (a LookupError when the token or name is not one, the folder expired or it was revoked)."""
    if not TOKEN.fullmatch(str(token)) or not FRAME.fullmatch(str(name)):
        raise LookupError("No such frame.")
    sweep()
    path = tmp_root() / token / name
    if not path.is_file():
        raise LookupError("No such frame.")
    return path


# -- measuring a frame ------------------------------------------------------------------------------------------------

def _measure(jpeg: bytes) -> dict:
    """The few numbers read off one frame: its main colours, how light it is and how much of it is flat fill."""
    from PIL import Image
    colours = style_reference.palette([jpeg], k=4)
    with Image.open(io.BytesIO(jpeg)) as image:
        grey = np.asarray(image.convert("L").resize((64, 36)), dtype=np.float32) / 255.
    return {"colours": [{"hex": c["hex"], "share": c["share"]} for c in colours["colours"]],
            "luma": round(float(grey.mean()), 3), "flat_share": colours["flat_share"]}


def _nearest_keyframe(report, t):
    """(jpeg bytes, the keyframe's own time) closest to t among the report's saved keyframes, or (None, None)."""
    best = None
    for entry in report.get("keyframes") or []:
        if not isinstance(entry, dict) or not re.fullmatch(r"kf-\d{2}\.jpg", str(entry.get("file"))):
            continue
        path = style_reference.folder(report["id"]) / entry["file"]
        if path.is_file() and (best is None or abs(entry["time"] - t) < abs(best[1] - t)):
            best = (path, entry["time"])
    return (best[0].read_bytes(), best[1]) if best else (None, None)


# What each scorecard row rests on, so a guess is never shown as a count (style_traits.traits has the same basis words).
ROW_BASIS = {"palette distance": "measured", "mean shot length": "measured", "words per second": "measured",
             "caption placement": "estimated"}


def labelled(rows) -> list[dict]:
    """The sample's scorecard rows with the basis of each and whether the score is uncertain: a guess (the caption band), a
    measure that was not made on both sides, or a score that is close to its threshold is uncertain."""
    out = []
    for row in rows or []:
        basis = ROW_BASIS.get(row.get("measure"), "estimated")
        measured_both = "not measured" not in (str(row.get("reference")), str(row.get("sample")))
        uncertain = basis != "measured" or not measured_both
        out.append({**row, "basis": basis if measured_both else "unknown", "uncertain": uncertain,
                    "label": ("Not measured" if not measured_both else "Estimated, not certain" if basis != "measured" else "Measured")})
    return out


# -- the comparison ---------------------------------------------------------------------------------------------------

def _frames_at(path, t):
    return style_reference.keyframe(path, t)


def compare(reference_id: str, pack_id: str, version: int, source_path=None, now: float | None = None) -> dict:
    """The sample of one version of a style pack beside the reference it was made from, at POINTS of each one's length.
    Blocking (FFmpeg takes the frames): run it off the event loop. source_path: the reference video, when it is still here."""
    from core import style_pack_store
    now = time.time() if now is None else now
    sweep(now)
    report = style_reference.get(reference_id)
    meta = style_pack_store.get(pack_id)
    chosen = style_pack_store.version_of(meta, version)
    record = style_pack_store.reference_of(meta, version)
    if not record or record.get("id") != reference_id:
        raise ValueError("That style version was not made from this reference.")
    sample_mp4 = style_pack_store.sample_path(pack_id, version, "mp4")
    if not sample_mp4.is_file():
        raise LookupError("This version has no sample yet.")
    source_seconds = float(report["source"]["analysed_seconds"])
    begin = float(report["source"].get("start") or 0.)      # where the read began; the report counts its times from there
    sample_seconds = float(style_reference.probe(sample_mp4)["seconds"])
    cuts = [float(c) for c in (report.get("shots") or {}).get("cuts") or []]
    token = secrets.token_hex(8)
    folder = tmp_root() / token
    folder.mkdir(parents=True, exist_ok=True)
    base = f"/api/style-references/{reference_id}/compare/frames/{token}"
    points = []
    for n, relative in enumerate(POINTS):
        want_source, want_sample = round(relative * source_seconds, 3), round(relative * sample_seconds, 3)
        source_basis, source_time, source_jpeg = "reference video", want_source, None
        if source_path is not None:
            try:
                source_jpeg = _frames_at(source_path, round(begin + want_source, 3))
            except (style_reference.ReferenceError, RuntimeError, LookupError, OSError):
                source_jpeg = None
        if not source_jpeg or not source_jpeg.startswith(b"\xff\xd8"):
            source_jpeg, source_time = _nearest_keyframe(report, want_source)
            source_basis = "nearest keyframe"
        sample_jpeg = _frames_at(sample_mp4, want_sample)
        if not sample_jpeg.startswith(b"\xff\xd8"):
            raise RuntimeError("The sample's frame could not be read.")
        entry = {"t": relative, "source_time": source_time, "sample_time": want_sample, "source_basis": source_basis,
                 "source_frame": None, "sample_frame": None, "measures": None, "uncertain": True,
                 "why_uncertain": []}
        (folder / f"p{n}-sample.jpg").write_bytes(sample_jpeg)
        entry["sample_frame"] = f"{base}/p{n}-sample.jpg"
        if source_jpeg:
            (folder / f"p{n}-source.jpg").write_bytes(source_jpeg)
            entry["source_frame"] = f"{base}/p{n}-source.jpg"
            a, b = _measure(source_jpeg), _measure(sample_jpeg)
            distance = style_reference.palette_distance(a["colours"], b["colours"])
            entry["measures"] = {"source": a, "sample": b, "colour_distance": distance,
                                 "close": distance is not None and distance <= style_reference.PALETTE_CLOSE,
                                 "luma_gap": round(abs(a["luma"] - b["luma"]), 3)}
        why = entry["why_uncertain"]
        if source_jpeg is None:
            why.append("The reference has no frame to show here.")
        if source_basis == "nearest keyframe":
            why.append("The reference video is not here; this is its nearest saved keyframe.")
        if source_time is not None and abs(source_time - want_source) > NEAR:
            why.append("The saved keyframe is more than a second from the matched time.")
        if any(abs(c - (source_time or want_source)) <= CUT_NEAR for c in cuts):
            why.append("The reference has a cut right here, so its frame may be part of a transition.")
        if source_time is not None:
            entry["source_time"] = round(begin + source_time, 3)      # shown in the video's own time
        entry["uncertain"] = bool(why)
        points.append(entry)
    os.utime(folder, (now, now))
    scorecard = labelled(((chosen.get("sample") or {}).get("scorecard") or {}).get("rows"))
    return {"reference_id": reference_id, "pack_id": pack_id, "version": version, "source_seconds": source_seconds,
            "sample_seconds": round(sample_seconds, 3), "points": points, "scorecard": scorecard,
            "scorecard_error": ((chosen.get("sample") or {}).get("scorecard") or {}).get("error"),
            "frames_expire_at": round(now + TTL_SECONDS, 3),
            "note": "Frames are kept for an hour, then removed. A score marked uncertain rests on a guess or on a frame that is "
                    "not exactly at the matched time."}
