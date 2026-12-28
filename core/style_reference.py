"""Reading a reference video (Reference Video Styles build spec, unit 1) and checking a sample against it (unit 4).

The person attaches a video in a chat (or points at one on disk) and asks for a style like it. analyse() measures it
with FFmpeg (core/ffmpeg_tools.find, never installed by Kairos) and the speech engine Kairos already ships
(core/video_align.heard, whisper.cpp on this computer):

- cuts by scene-change detection, so shot lengths (mean, median, the spread) and the opening shot;
- keyframes, one per shot plus evenly spaced fills, capped at MAX_KEYFRAMES, and a contact sheet of them, for the model
  to look at (it reads the characters, the on-screen text and the caption case from them);
- the colour palette, k-means over the keyframes, overall and by band (top, middle, bottom), and how much of each frame
  is flat fill (drawn art) rather than texture (photo or filmed footage);
- camera hints from frame-to-frame motion inside each shot (still, pan, push, pull, shake) and a guess at each
  transition (cut, whip, zoom, dissolve);
- caption placement (top, middle or bottom: the band where text-like edges sit across the keyframes);
- the audio: the transcript and words per second (when a speech model is downloaded), loudness and whether sound or
  music runs under the speech.

Work is capped so a long video cannot hang the app: only the first MAX_SECONDS are read, the analysis stream is small
(ANALYSIS_SIZE at SAMPLE_FPS), every FFmpeg call has a timeout, and callers run analyse() off the event loop. Links are
never fetched: the input is a file this account may read (resolve_source). Reports are kept per account under
<account>/style_references/<id>/ (report.json, kf-NN.jpg, sheet.png); another account cannot open them.

The report is measurement, not instructions. Its transcript is outside text (the tool wraps it), and none of it is ever
copied into a pack: names, logos, watermarks, channel marks and on-screen text stay behind (core/style_pack_brief).
"""
from __future__ import annotations

import io
import json
import math
import os
import re
import secrets
import subprocess
import threading
import time
from pathlib import Path

import numpy as np

from core import accounts, ffmpeg_tools
from core.atomic_io import read_json, write_json_atomic

REFERENCES_DIR = None          # test override; normally the current account's style_references folder
MAX_SECONDS = 180.0            # the most of a video that is read
MAX_KEYFRAMES = 12
MAX_BYTES = 4 * 1024 ** 3
SAMPLE_FPS = 6                 # the analysis stream's frame rate
ANALYSIS_SIZE = (160, 90)      # and its size
KEYFRAME_WIDTH = 640
SCENE_FLOOR = .06               # a frame this different from the last may be part of a change
SCENE_CUT = .085               # a change whose strongest frame passes this is a cut (a figure moving in a shot stays under .06)
GROUP = .6                     # frames over the floor this close together are one change
COLOUR_CUT = .35               # share of the colours that changes across a second: a scene change, not a camera move
MIN_SHOT = .25                 # cuts closer than this to the previous one are flashes, not shots
TIMEOUT = 300                  # seconds for any one FFmpeg call
WAIT = 600                     # seconds a second read waits for the first
VIDEO_EXTENSIONS = (".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi")
REFERENCE_ID = re.compile(r"[a-f0-9]{12}")
FLAT_ART = .5                  # below this share of flat fill, the reference looks like photo or filmed footage
_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


class ReferenceError(ValueError):
    """The message is for the person or the model as-is."""


def root() -> Path:
    return Path(REFERENCES_DIR or os.path.join(accounts.account_dir(), "style_references"))


def folder(reference_id) -> Path:
    if not isinstance(reference_id, str) or not REFERENCE_ID.fullmatch(reference_id):
        raise LookupError("No such reference report.")
    return root() / reference_id


# -- which file: an attachment of this account, or a path in the person's own folders -----------------------------------

def _inside(path: str, roots) -> bool:
    real = os.path.normcase(os.path.realpath(path))
    for item in roots:
        base = os.path.normcase(os.path.realpath(item))
        try:
            if os.path.commonpath([real, base]) == base:
                return True
        except ValueError:          # another drive
            continue
    return False


def allowed_roots(session_id=None, agent_id=None) -> list[str]:
    """The folders a reference may come from: the chat's working folder (its workspace, else this account's vault, where
    the chat's attachments are copied), this account's staged uploads, and a bot's own folder."""
    from core import attachments
    from core.vault import resolve_vault_dir
    session = None
    if session_id:
        try:
            from core.session_manager import session_manager
            session = session_manager.get_session(session_id)
        except Exception:
            session = None
    workspace = (session or {}).get("workspace_dir")
    roots = [workspace if isinstance(workspace, str) and workspace else resolve_vault_dir(), attachments.staging_dir()]
    if agent_id:
        try:
            from services.agent_service import agents_dir
            if re.fullmatch(r"[A-Za-z0-9_-]{1,64}", str(agent_id)):
                roots.append(os.path.join(agents_dir(), agent_id))
        except Exception:
            pass
    return roots


def other_accounts_places() -> list[str]:
    """Every other account's folder and vault: their account folders beside this one's, every listed account's, and the
    vault each of them chose wherever it is."""
    from core.vault import chosen_vault_dir
    me = accounts.effective_account()
    own = os.path.normcase(os.path.realpath(accounts.account_dir()))
    places = []
    parent = os.path.dirname(own)
    try:
        places += [os.path.join(parent, name) for name in os.listdir(parent)
                   if os.path.normcase(os.path.realpath(os.path.join(parent, name))) != own]
    except OSError:
        pass
    try:
        others = [a for a in accounts.all_accounts() if a != me]
    except Exception:
        others = []
    for account in others:
        for place in (lambda: accounts.account_dir(account, create=False), lambda: chosen_vault_dir(account)):
            try:
                places.append(place())
            except Exception:
                continue
    return [p for p in places if p]


def own_data(real: str) -> None:
    """Refuse a real path that is another account's (its folder or its vault, wherever they are), in Kairos's data folder
    outside this account's own folder, uploads and vault, or in a sensitive folder. These exclusions win over every
    allowed root (second review, 2026-11-14): a vault or workspace set to the data folder or above it, or even to another
    account's vault, opens nothing of theirs, and this account's vault counts as its own only when it sits apart from
    the data folder rather than holding it."""
    from core import attachments, workspace
    from core.constants import DATA_DIR
    from core.vault import chosen_vault_dir
    if any(_inside(real, [place]) for place in other_accounts_places()):
        raise ReferenceError("That file belongs to another account, which a reference cannot read.")
    if _inside(real, [DATA_DIR]):
        vault = chosen_vault_dir()
        mine = [accounts.account_dir(), attachments.staging_dir()] + ([] if _inside(DATA_DIR, [vault]) else [vault])
        if not _inside(real, mine):
            raise ReferenceError("That file is in Kairos's own data, which a reference cannot read.")
    if workspace._is_sensitive_path(real):
        raise ReferenceError("That file is in a sensitive folder.")


PATH_PROBLEM = ("path: give the video file's path exactly, with no spaces or quotes around it, no ~, no link and no "
                "control characters.")


def clean_path(raw) -> str | None:
    """The one way a reference path is read (security review, 2026-11-14), shared by resolve_source() and the approval
    policy (core/bot_policy.classify) so both judge the same file: the text exactly as given (no surrounding whitespace or
    quotes, no control characters, no ~ to expand, no link), or None when it is not such a path."""
    if not isinstance(raw, str) or not raw or len(raw) > 1000 or raw != raw.strip() or re.search(r"[\x00-\x1f\x7f]", raw):
        return None
    if raw[0] in "\"'~" or raw[-1] in "\"'" or re.match(r"^[a-z][a-z0-9+.-]*:(?![\\/])", raw, re.I) \
            or raw.lower().startswith(("www.", "data:", "\\\\?\\", "\\\\.\\")):
        return None
    return raw


def real_target(raw, base) -> str | None:
    """The real absolute file a cleaned path names (relative to `base`, links and junctions followed), or None."""
    clean = clean_path(raw)
    if clean is None:
        return None
    return os.path.realpath(clean if os.path.isabs(clean) else os.path.join(base or "", clean))


def resolve_source(path=None, attachment=None, session_id=None, agent_id=None) -> Path:
    """The video file a reference is read from, or a ReferenceError saying why not. `attachment` is a chat attachment's id
    (this account's uploads only); `path` is relative to the chat's working folder (an attachment's .attachments/... path)
    or absolute. A path outside the person's own folders needs this account's machine access, and never reaches Kairos's
    own data (other accounts live there), a sensitive folder, a link or a non-video file."""
    from core import attachments
    if (path is None) == (attachment is None):
        raise ReferenceError("Give the video as an attachment id or a path, one of them.")
    if attachment is not None:
        if not isinstance(attachment, str) or not re.fullmatch(r"[a-f0-9]{12}", attachment):
            raise ReferenceError("attachment: give the id of a file attached in this chat.")
        info = attachments.staged_file_info(attachment)
        if not info:
            raise ReferenceError("That attachment is not in this account; attach the video again.")
        candidate = info[0]
        own_data(os.path.realpath(candidate))
    else:
        if isinstance(path, str) and re.match(r"^\s*(?:[a-z][a-z0-9+.-]*://|www\.)", path, re.I):
            raise ReferenceError("Links are not fetched (downloading from video sites breaks their terms). Download the video "
                                 "yourself, then attach it or give its path on this computer.")
        roots = allowed_roots(session_id, agent_id)
        candidate = real_target(path, roots[0])
        if candidate is None:
            raise ReferenceError(PATH_PROBLEM)
        if not _inside(candidate, roots) and not accounts.has_machine_access():
            raise ReferenceError("That file is outside your own folders. Attach the video in the chat, or put it in your "
                                 "workspace, and try again.")
        # Every path, inside the person's folders too (a workspace may hold Kairos's data folder): the real file, links and
        # junctions followed, must not be another account's or Kairos's own data, nor in a sensitive folder.
        own_data(os.path.realpath(candidate))
    candidate = os.path.abspath(candidate)
    if os.path.islink(candidate) or not os.path.isfile(candidate):
        raise ReferenceError("No video file is at that path.")
    if os.path.splitext(candidate)[1].lower() not in VIDEO_EXTENSIONS:
        raise ReferenceError("That is not a video file (" + ", ".join(VIDEO_EXTENSIONS) + ").")
    size = os.path.getsize(candidate)
    if not 0 < size <= MAX_BYTES:
        raise ReferenceError(f"The video must be between 1 byte and {MAX_BYTES // 1024 ** 3} GB.")
    return Path(os.path.realpath(candidate))


# -- FFmpeg -----------------------------------------------------------------------------------------------------------

def _exe() -> str:
    exe = ffmpeg_tools.find()
    if not exe:
        raise RuntimeError(ffmpeg_tools.MISSING)
    return exe


class Cancelled(Exception):
    """The read was cancelled (studio_references): FFmpeg is stopped and nothing is saved."""


# A read's own progress callback and cancel flag, per thread, set only by analyse() when its caller gave them.
_CTX = threading.local()


def _check_cancel() -> None:
    event = getattr(_CTX, "cancel", None)
    if event is not None and event.is_set():
        raise Cancelled("cancelled")


def _tick(fraction, stage, **info) -> None:
    callback = getattr(_CTX, "progress", None)
    if callback is not None:
        callback(min(1.0, max(0.0, fraction)), stage, **info)


def _run_cancellable(argv, event):
    """subprocess.run, except that the flag stops FFmpeg: polled a few times a second, the process is killed."""
    proc = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=_NO_WINDOW)
    waited = 0.
    try:
        while True:
            try:
                out, err = proc.communicate(timeout=.2)
                return subprocess.CompletedProcess(argv, proc.returncode, out, err)
            except subprocess.TimeoutExpired:
                waited += .2
                if event.is_set():
                    raise Cancelled("cancelled") from None
                if waited > TIMEOUT:
                    raise
    finally:
        if proc.poll() is None:
            proc.kill()
            try:
                proc.communicate(timeout=5)
            except Exception:
                pass


def _run(argv, what, binary=False):
    _check_cancel()
    event = getattr(_CTX, "cancel", None)
    try:
        if event is not None:
            result = _run_cancellable(argv, event)
        else:
            result = subprocess.run(argv, stdin=subprocess.DEVNULL, capture_output=True, timeout=TIMEOUT, creationflags=_NO_WINDOW)
    except subprocess.TimeoutExpired:
        raise RuntimeError(f"FFmpeg took too long to {what}.") from None
    if result.returncode:
        raise RuntimeError(f"FFmpeg could not {what}: " + result.stderr.decode("utf-8", "replace")[-800:])
    return result.stdout if binary else result.stderr.decode("utf-8", "replace")


# Only plain container files are read (security review, 2026-11-14): FFmpeg would otherwise guess the format from the
# bytes, and a "clip.mp4" that is really a DASH or HLS manifest, a concat list or an image sequence pattern makes it open
# other files (another account's video) or URLs. The container is recognised here from the file's own first bytes, FFmpeg
# is told that demuxer (-f) and may open only this one local file (-protocol_whitelist file), and the MP4 demuxer's
# external data references stay off (its default).
CONTAINERS = {"mov": "mov", "matroska": "matroska", "avi": "avi"}
MAX_SIDE, MAX_PIXELS, MAX_ASPECT = 8192, 40_000_000, 8


def container(path) -> str:
    """The FFmpeg demuxer for a plain video file (mov for MP4 and QuickTime, matroska for MKV and WebM, avi), or a
    ReferenceError for anything else."""
    with open(path, "rb") as handle:
        head = handle.read(64)
    if len(head) >= 12 and head[4:8] in (b"ftyp", b"moov", b"mdat", b"free", b"wide", b"skip", b"pnot"):
        return "mov"
    if head.startswith(b"\x1a\x45\xdf\xa3"):
        return "matroska"
    if head.startswith(b"RIFF") and head[8:12] == b"AVI ":
        return "avi"
    raise ReferenceError("That file is not a plain video (MP4, MOV, WebM, MKV or AVI), so it is not read.")


def frame_size_ok(width, height) -> None:
    """Refuse a picture too large or too thin to read safely (at the probe and for every decoded frame)."""
    if not (isinstance(width, int) and isinstance(height, int) and 16 <= width <= MAX_SIDE and 16 <= height <= MAX_SIDE
            and width * height <= MAX_PIXELS and max(width, height) / min(width, height) <= MAX_ASPECT):
        raise ReferenceError(f"The video's picture ({width}x{height}) is too large or too thin to read.")


def _input(path) -> list[str]:
    """FFmpeg's arguments for reading one local video file and nothing else. The decoder itself refuses any frame over
    MAX_PIXELS (-max_pixels), so a stream that grows part way through cannot make it allocate more."""
    return ["-protocol_whitelist", "file", "-max_pixels", str(MAX_PIXELS), "-f", CONTAINERS[container(path)],
            "-i", "file:" + str(path)]


def _ffprobe() -> str:
    """FFprobe, beside the FFmpeg Kairos found (its builds ship both)."""
    exe = Path(_exe())
    for name in (exe.name.lower().replace("ffmpeg", "ffprobe"), "ffprobe.exe", "ffprobe"):
        candidate = exe.with_name(name)
        if candidate.is_file():
            return str(candidate)
    raise RuntimeError("Reading a reference video needs FFprobe, which comes with FFmpeg; reinstall FFmpeg and try again.")


def _rate(text) -> float | None:
    try:
        top, _, bottom = str(text).partition("/")
        value = float(top) / float(bottom or 1)
        return round(value, 3) if value > 0 else None
    except (ValueError, ZeroDivisionError):
        return None


def probe(path) -> dict:
    """The video stream that is decoded, as FFprobe reports it in JSON (second review, 2026-11-14: never parsed from log
    text, which a file's own metadata can imitate): the first video stream that is not cover art, with its index, size
    and frame rate, the first sound stream's index, and the duration. A picture too large or too thin to read safely is
    refused here, before any frame is decoded; every decode maps exactly this stream."""
    try:
        # The same limits as every FFmpeg read (fifth review, 2026-11-14): one local file, the recognised container, and
        # the decoder's pixel cap, since finding the streams decodes a few frames before frame_size_ok can look.
        result = subprocess.run([_ffprobe(), "-v", "error", "-protocol_whitelist", "file", "-max_pixels", str(MAX_PIXELS),
                                 "-f", CONTAINERS[container(path)], "-show_streams", "-show_format", "-of", "json", "file:" + str(path)],
                                stdin=subprocess.DEVNULL, capture_output=True, timeout=60, creationflags=_NO_WINDOW)
    except subprocess.TimeoutExpired:
        raise RuntimeError("FFprobe took too long to read the video.") from None
    try:
        data = json.loads(result.stdout.decode("utf-8", "replace") or "{}")
    except ValueError:
        data = {}
    streams = [x for x in data.get("streams") or [] if isinstance(x, dict)]
    video = next((x for x in streams if x.get("codec_type") == "video" and not (x.get("disposition") or {}).get("attached_pic")), None)
    sound = next((x for x in streams if x.get("codec_type") == "audio"), None)
    if "exceeds specified max pixel count" in result.stderr.decode("utf-8", "replace"):
        raise ReferenceError("The video's picture is too large to read.")
    if result.returncode or video is None:
        raise ReferenceError("That file has no readable video.")
    width, height = video.get("width"), video.get("height")
    frame_size_ok(width, height)
    seconds = None
    for value in ((data.get("format") or {}).get("duration"), video.get("duration")):
        try:
            seconds = float(value)
            break
        except (TypeError, ValueError):
            continue
    if not seconds or seconds != seconds or seconds <= 0:
        raise ReferenceError("That file has no readable video.")
    return {"seconds": round(seconds, 3), "width": width, "height": height, "fps": _rate(video.get("avg_frame_rate")),
            "video": int(video["index"]), "audio": int(sound["index"]) if sound else None}


def _map(path, kind="video") -> list[str]:
    """FFmpeg's input and the one stream it decodes: the probed video stream (or sound stream), so what is checked is
    what is read."""
    info = probe(path)
    index = info[kind]
    if index is None:
        raise ReferenceError("That file has no sound.")
    # A read from a chosen point (studio_references): FFmpeg seeks before it decodes, and every time after that counts from there.
    begin = getattr(_CTX, "start", 0.) or 0.
    return [*(["-ss", f"{begin:.3f}"] if begin else []), *_input(path), "-map", f"0:{index}"]


def cuts(path, span) -> list[float]:
    """Cut times (seconds) from FFmpeg's scene-change score. A transition spread over a few frames (a whip, a wipe, a zoom
    between scenes in one palette) scores lower than a hard cut on any one frame, so frames over SCENE_FLOOR within
    GROUP seconds are one change, a cut when its strongest frame passes SCENE_CUT; flashes under MIN_SHOT apart are dropped."""
    # showinfo reports every decoded frame's own size before it is scaled (third review, 2026-11-14): a stream can change
    # resolution part way through, so the probe's size is not enough; any frame past the limits stops the read.
    text = _run([_exe(), "-hide_banner", "-nostats", "-t", f"{span:.3f}", *_map(path), "-an", "-sn",
                 "-vf", f"showinfo,scale=320:320:force_original_aspect_ratio=decrease,select='gt(scene,{SCENE_FLOOR})',metadata=print",
                 "-f", "null", "-"], "find the cuts")
    for size in set(re.findall(r"\bs:(\d+)x(\d+)\b", text)):
        frame_size_ok(int(size[0]), int(size[1]))
    if "exceeds specified max pixel count" in text:
        raise ReferenceError("Part of the video's picture is too large to read.")
    scored = [(float(t), float(v)) for t, v in re.findall(r"frame:\s*\d+\s+pts:\s*\S+\s+pts_time:\s*(\d+(?:\.\d+)?)[^\n]*\n[^\n]*scene_score=(\d+(?:\.\d+)?)", text)]
    groups = []
    for t, v in scored:
        if groups and t - groups[-1][-1][0] <= GROUP:
            groups[-1].append((t, v))
        else:
            groups.append([(t, v)])
    out = []
    for group in groups:
        t, v = max(group, key=lambda item: item[1])
        if v >= SCENE_CUT and MIN_SHOT <= t <= span - MIN_SHOT / 2 and (not out or t - out[-1] >= MIN_SHOT):
            out.append(round(t, 3))
    return out


def _histogram(frame) -> np.ndarray:
    """A coarse colour histogram (4 levels a channel), as shares."""
    q = (frame.reshape(-1, 3) // 64).astype(int)
    counts = np.bincount(q[:, 0] * 16 + q[:, 1] * 4 + q[:, 2], minlength=64)
    return counts / max(1, counts.sum())


def colour_cuts(stream) -> list[float]:
    """Changes of scene the scene score can miss: a slow wipe or fade between flat colours changes every frame only a
    little, but the colours a second apart differ. A pan or a moving figure keeps its colours, so it is not counted."""
    if len(stream) < 3:
        return []
    hist = np.stack([_histogram(f) for f in stream])
    k = max(1, SAMPLE_FPS // 2)
    change = np.zeros(len(stream))
    for i in range(k, len(stream) - k):
        change[i] = np.abs(hist[i + k] - hist[i - k]).sum() / 2
    out, start = [], None
    for i, value in enumerate(list(change) + [0.]):
        if value >= COLOUR_CUT and start is None:
            start = i
        elif value < COLOUR_CUT and start is not None:
            out.append(round((start + i - 1) / 2 / SAMPLE_FPS, 3))      # the middle of the change
            start = None
    return out


def merge_cuts(scene, colour, span) -> list[float]:
    """The scene score's cuts (exact to the frame) plus the colour changes it missed (none within a second of one)."""
    extra = [t for t in colour if all(abs(t - c) > 1. for c in scene) and MIN_SHOT <= t <= span - MIN_SHOT / 2]
    out = []
    for t in sorted(scene + extra):
        if not out or t - out[-1] >= MIN_SHOT:
            out.append(t)
    return out


def frames(path, span) -> np.ndarray:
    """The small analysis stream: (n, h, w, 3) uint8 at SAMPLE_FPS."""
    w, h = ANALYSIS_SIZE
    raw = _run([_exe(), "-hide_banner", "-nostats", "-v", "error", "-t", f"{span:.3f}", *_map(path), "-an", "-sn",
                "-vf", f"fps={SAMPLE_FPS},scale={w}:{h}", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"], "read the frames", binary=True)
    n = len(raw) // (w * h * 3)
    return np.frombuffer(raw[:n * w * h * 3], dtype=np.uint8).reshape(n, h, w, 3)


def _at(path, t) -> list[str]:
    """The input for one frame at `t`, counted from where the read starts."""
    base = _map(path)
    if base[0] == "-ss":
        return ["-ss", f"{float(base[1]) + t:.3f}", *base[2:]]
    return ["-ss", f"{t:.3f}", *base]


def keyframe(path, t) -> bytes:
    return _run([_exe(), "-hide_banner", "-nostats", "-v", "error", *_at(path, t), "-frames:v", "1", "-an", "-sn",
                 "-vf", f"scale={KEYFRAME_WIDTH}:{KEYFRAME_WIDTH}:force_original_aspect_ratio=decrease:{ffmpeg_tools.JPEG_COLOUR}",
                 "-q:v", "3", "-f", "image2pipe", "-c:v", "mjpeg", "-"], "take a keyframe", binary=True)


def audio(path, span) -> np.ndarray:
    raw = _run([_exe(), "-hide_banner", "-nostats", "-v", "error", "-t", f"{span:.3f}", *_map(path, "audio"), "-vn", "-sn",
                "-ac", "1", "-ar", "16000", "-f", "s16le", "-"], "read the sound", binary=True)
    return np.frombuffer(raw[:len(raw) // 2 * 2], dtype="<i2")


# -- measurements -----------------------------------------------------------------------------------------------------

def _stats(values) -> dict:
    if not values:
        return {"mean": None, "median": None, "min": None, "max": None, "p10": None, "p90": None}
    a = np.array(values, dtype=float)
    return {"mean": round(float(a.mean()), 2), "median": round(float(np.median(a)), 2), "min": round(float(a.min()), 2),
            "max": round(float(a.max()), 2), "p10": round(float(np.percentile(a, 10)), 2), "p90": round(float(np.percentile(a, 90)), 2)}


def keyframe_times(bounds, cap=None) -> list[float]:
    """One time per shot (its middle), evenly thinned to `cap` (MAX_KEYFRAMES), plus evenly spaced fills when there are few shots."""
    cap = cap or MAX_KEYFRAMES
    mids = [round((a + b) / 2, 3) for a, b in zip(bounds, bounds[1:]) if b - a > 0]
    if len(mids) > cap:
        mids = [mids[round(i * (len(mids) - 1) / (cap - 1))] for i in range(cap)]
    span = bounds[-1]
    want = min(cap, max(len(mids), 6))
    fills = [round(span * (i + .5) / want, 3) for i in range(want)]
    for t in fills:
        if len(mids) >= want:
            break
        if all(abs(t - m) > .5 for m in mids):
            mids.append(t)
    return sorted(dict.fromkeys(mids))[:cap]


def _hex(rgb) -> str:
    return "#" + "".join(f"{int(max(0, min(255, round(v)))):02x}" for v in rgb)


def _lab(rgb):
    """CIE Lab (D65) of sRGB colours, an (n, 3) array in 0..255."""
    c = np.asarray(rgb, dtype=float) / 255
    c = np.where(c > .04045, ((c + .055) / 1.055) ** 2.4, c / 12.92)
    xyz = c @ np.array([[.4124, .2126, .0193], [.3576, .7152, .1192], [.1805, .0722, .9505]])
    xyz /= np.array([.95047, 1., 1.08883])
    f = np.where(xyz > .008856, np.cbrt(xyz), 7.787 * xyz + 16 / 116)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], -1)


def kmeans(pixels, k=6, rounds=25):
    """Deterministic k-means (k-means++ start from a fixed seed) over (n, 3) pixels. Returns (centres, shares, labels)."""
    x = np.asarray(pixels, dtype=float)
    if not len(x):
        return np.zeros((0, 3)), np.zeros(0), np.zeros(0, int)
    rng = np.random.RandomState(7)
    k = min(k, len(np.unique(x, axis=0)))
    centres = [x[rng.randint(len(x))]]
    for _ in range(1, k):
        d = np.min(((x[:, None, :] - np.array(centres)[None]) ** 2).sum(-1), axis=1)
        centres.append(x[rng.choice(len(x), p=d / d.sum())] if d.sum() > 0 else x[rng.randint(len(x))])
    centres = np.array(centres)
    for _ in range(rounds):
        labels = ((x[:, None, :] - centres[None]) ** 2).sum(-1).argmin(1)
        moved = np.array([x[labels == i].mean(0) if np.any(labels == i) else centres[i] for i in range(len(centres))])
        if np.allclose(moved, centres, atol=.5):
            centres = moved
            break
        centres = moved
    labels = ((x[:, None, :] - centres[None]) ** 2).sum(-1).argmin(1)
    shares = np.bincount(labels, minlength=len(centres)) / len(x)
    order = np.argsort(-shares)
    remap = np.empty_like(order)
    remap[order] = np.arange(len(order))
    return centres[order], shares[order], remap[labels]


def palette(images, k=6) -> dict:
    """The palette over the keyframes (shares of all their pixels), the dominant colour per band, and the flat share."""
    small, flat = [], []
    for raw in images:
        from PIL import Image
        with Image.open(io.BytesIO(raw)) as im:
            a = np.asarray(im.convert("RGB").resize((96, 54)), dtype=np.int16)
            big = np.asarray(im.convert("L").resize((320, 180)), dtype=np.int16)
        small.append(a)
        # Flat fill: a pixel whose neighbours right and below are (nearly) the same tone; JPEG keeps a little noise.
        still = (np.abs(np.diff(big, axis=1))[:-1, :] <= 3) & (np.abs(np.diff(big, axis=0))[:, :-1] <= 3)
        flat.append(float(still.mean()))
    if not small:
        return {"colours": [], "bands": {}, "flat_share": None}
    stack = np.stack(small)                                        # (n, 54, 96, 3)
    centres, shares, labels = kmeans(stack.reshape(-1, 3), k)
    labels = labels.reshape(stack.shape[:3])
    bands = {}
    for name, rows in (("top", slice(0, 18)), ("middle", slice(18, 36)), ("bottom", slice(36, 54))):
        counts = np.bincount(labels[:, rows].ravel(), minlength=len(centres))
        bands[name] = [_hex(centres[i]) for i in np.argsort(-counts)[:2] if counts[i]]
    return {"colours": [{"hex": _hex(c), "share": round(float(s), 3)} for c, s in zip(centres, shares)], "bands": bands,
            "flat_share": round(float(np.mean(flat)), 3)}


def _shift(a, b):
    """The (dx, dy) that best moves grey frame a onto b, by phase correlation, and its peak strength."""
    win = np.outer(np.hanning(a.shape[0]), np.hanning(a.shape[1]))
    fa, fb = np.fft.fft2(a * win), np.fft.fft2(b * win)
    r = fa.conj() * fb
    r /= np.abs(r) + 1e-9
    corr = np.fft.ifft2(r).real
    y, x = np.unravel_index(int(corr.argmax()), corr.shape)
    h, w = a.shape
    dy, dx = (y - h if y > h // 2 else y), (x - w if x > w // 2 else x)
    return float(dx), float(dy), float(corr.max())


def _zoom_error(a, b, k):
    """How far b is from a scaled about its centre by k (k > 1: b is a closer view of a)."""
    h, w = a.shape
    ys = np.clip(((np.arange(h) - h / 2) / k + h / 2).round().astype(int), 0, h - 1)
    xs = np.clip(((np.arange(w) - w / 2) / k + w / 2).round().astype(int), 0, w - 1)
    m = slice(h // 6, h - h // 6), slice(w // 6, w - w // 6)
    return float(np.abs(a[np.ix_(ys, xs)][m] - b[m]).mean())


def camera(stream, bounds) -> list[str]:
    """A camera hint for each shot from frame-to-frame motion inside it: still, pan, push, pull or shake."""
    grey = stream.astype(float).mean(-1) if len(stream) else stream
    out = []
    for a, b in zip(bounds, bounds[1:]):
        i0, i1 = int(math.ceil(a * SAMPLE_FPS)) + 1, int(b * SAMPLE_FPS) - 1    # skip the frames at the cuts
        idx = [i for i in range(max(0, i0), min(len(grey) - 1, i1))]
        if len(idx) < 2:
            out.append("still")
            continue
        shifts, diffs, zoom_in, zoom_out = [], [], 0, 0
        for i in idx:
            f, g = grey[i], grey[i + 1]
            diff = float(np.abs(f - g).mean())
            diffs.append(diff)
            if diff < .4:
                shifts.append((0., 0.))
                continue
            dx, dy, _ = _shift(f, g)
            shifts.append((dx, dy))
            if abs(dx) < .5 and abs(dy) < .5:
                plain, closer, wider = _zoom_error(f, g, 1.), _zoom_error(f, g, 1.03), _zoom_error(f, g, 1 / 1.03)
                if closer < plain * .9 and closer <= wider:
                    zoom_in += 1
                elif wider < plain * .9:
                    zoom_out += 1
        s = np.array(shifts)
        moving = np.hypot(s[:, 0], s[:, 1]) >= .5
        if np.median(diffs) < .4:
            out.append("still")
        elif moving.mean() >= .5:
            signs = np.sign(s[moving][:, 0]) if np.abs(s[moving][:, 0]).sum() >= np.abs(s[moving][:, 1]).sum() else np.sign(s[moving][:, 1])
            flips = float(np.mean(signs[1:] != signs[:-1])) if len(signs) > 1 else 0
            out.append("shake" if flips > .4 else "pan")
        elif zoom_in + zoom_out >= len(idx) * .4:
            out.append("push" if zoom_in >= zoom_out else "pull")
        else:
            out.append("still")
    return out


def transitions(stream, cut_times) -> list[dict]:
    """A guess at each transition: a one-frame change is a cut; a change spread over several frames a dissolve; strong
    sideways motion right before it a whip; a scale change a zoom."""
    grey = stream.astype(float).mean(-1) if len(stream) else stream
    out = []
    for t in cut_times:
        i = int(round(t * SAMPLE_FPS))
        lo, hi = max(1, i - 3), min(len(grey) - 1, i + 3)
        if hi - lo < 2:
            out.append({"at": t, "kind": "cut"})
            continue
        d = [float(np.abs(grey[j] - grey[j - 1]).mean()) for j in range(lo, hi + 1)]
        peak = max(d)
        raised = sum(1 for v in d if v > peak * .35)
        kind = "cut"
        before = grey[max(0, i - 2)], grey[max(0, i - 1)]
        dx, dy, strength = _shift(*before)
        if raised >= 3 and _wipes(grey, lo, hi):
            kind = "wipe"
        elif abs(dx) >= 6 or abs(dy) >= 4:
            kind = "whip"
        elif raised >= 4:
            kind = "dissolve"
        elif _zoom_error(before[0], before[1], 1.08) < _zoom_error(before[0], before[1], 1.) * .8:
            kind = "zoom"
        out.append({"at": t, "kind": kind})
    return out


def _wipes(grey, lo, hi) -> bool:
    """Whether a change sweeps across the frame: the share of columns (or rows) already changed from the first frame
    grows step by step, where a dissolve changes every column a little at once."""
    first, last = grey[max(0, lo - 1)], grey[min(len(grey) - 1, hi)]
    moved = np.abs(last - first) > 12
    if moved.mean() < .3:
        return False
    for axis in (0, 1):
        shares = [float(((np.abs(grey[j] - first) > 12) & moved).any(axis=axis).mean()) for j in range(lo, hi + 1)]
        steps = [b - a for a, b in zip(shares, shares[1:])]
        partial = [s for s in shares if .1 < s < .9]
        if partial and all(s >= -.02 for s in steps):
            return True
    return False


def captions(images) -> dict:
    """Where on screen text sits across the keyframes: rows dense with sharp edges, as captions and titles make, by band."""
    from PIL import Image
    hits = {"top": 0, "middle": 0, "bottom": 0}
    centres = []
    for raw in images:
        with Image.open(io.BytesIO(raw)) as im:
            g = np.asarray(im.convert("L").resize((480, 270)), dtype=np.int16)
        edges = np.abs(np.diff(g, axis=1)) > 70
        rows = edges.sum(1) / g.shape[1]
        dense = rows > .06
        # Text is a run of dense rows (a line of type), not a single sharp border.
        runs, start = [], None
        for y, on in enumerate(list(dense) + [False]):
            if on and start is None:
                start = y
            elif not on and start is not None:
                if 5 <= y - start <= 70:
                    runs.append((start, y))
                start = None
        if not runs:
            continue
        a, b = max(runs, key=lambda r: rows[r[0]:r[1]].sum())
        centre = (a + b) / 2 / g.shape[0]
        centres.append(centre)
        hits["top" if centre < 1 / 3 else "middle" if centre < 2 / 3 else "bottom"] += 1
    n = max(1, len(images))
    best = max(hits, key=hits.get)
    share = hits[best] / n
    return {"placement": best if share >= .3 else "none", "share": round(share, 2), "frames_with_text": sum(hits.values()),
            "band": round(float(np.median([c for c in centres if (c < 1 / 3 if best == "top" else c < 2 / 3 if best == "middle" else c >= 2 / 3)])), 3)
            if share >= .3 else None}


def sound(samples, words) -> dict:
    """Loudness, and whether sound or music runs where nobody speaks."""
    if samples is None or not len(samples):
        return {"present": False}
    x = samples.astype(float) / 32768
    hop = 800                                           # 50 ms at 16 kHz
    n = len(x) // hop
    if not n:
        return {"present": False}
    rms = np.sqrt((x[:n * hop].reshape(n, hop) ** 2).mean(1))
    db = 20 * np.log10(np.maximum(rms, 1e-6))
    voiced = db > -45
    out = {"present": bool(voiced.any()), "loudness_dbfs": round(float(20 * np.log10(max(1e-6, float(np.sqrt((x ** 2).mean()))))), 1),
           "peak_dbfs": round(float(20 * np.log10(max(1e-6, float(np.abs(x).max())))), 1)}
    if words:
        speech = np.zeros(n, bool)
        for start, end, _ in words:
            speech[max(0, int((start - .15) * 20)):min(n, int((end + .15) * 20) + 1)] = True
        gaps = ~speech
        out["under_speech"] = {"seconds_without_words": round(float(gaps.sum()) / 20, 1),
                               "sound_in_gaps": round(float(voiced[gaps].mean()) if gaps.any() else 0., 2)}
        out["music"] = bool(gaps.sum() >= 20 and voiced[gaps].mean() >= .5)
    else:
        out["music"] = None                             # without a transcript, speech and music cannot be told apart
    return out


def speech(samples) -> dict:
    """The transcript and words per second with the speech engine on this computer, or why not."""
    from core import video_align
    if samples is None or len(samples) < 3200:
        return {"available": False, "reason": "the video has no sound"}
    ok, why = video_align.available()
    if not ok:
        return {"available": False, "reason": why}
    try:
        words = video_align.heard(samples, 16000)
    except Exception as error:      # the engine's own failure is reported, the rest of the report stands
        return {"available": False, "reason": f"the speech engine could not read it ({str(error)[:120]})"}
    words = [(round(a, 2), round(b, 2), w) for a, b, w in words if b >= a]
    if not words:
        return {"available": True, "words": 0, "words_per_second": None, "transcript": "", "_words": []}
    # Speaking time: from the first word to the last, without pauses longer than a second.
    talk = words[-1][1] - words[0][0]
    for (_, end, _), (start, _, _) in zip(words, words[1:]):
        if start - end > 1.:
            talk -= start - end - 1.
    text = " ".join(w for _, _, w in words)
    return {"available": True, "words": len(words), "words_per_second": round(len(words) / talk, 2) if talk > .5 else None,
            "transcript": text[:4000], "_words": words}


def analyse(path, transcribe=True, progress=None, cancel=None, start=0.) -> dict:
    """The measured report of a video file (blocking: run it off the event loop) and its keyframes and contact sheet:
    (report, [jpeg bytes], png bytes). progress(fraction 0..1, stage, **info) is told how far along the read is (info:
    duration and span once probed); cancel is a threading.Event: set, the running FFmpeg call is stopped and Cancelled
    is raised, with nothing saved (studio_references). start: the second of the video the read begins at; every time in the
    report then counts from there (`source.start` says where that is)."""
    previous = (getattr(_CTX, "progress", None), getattr(_CTX, "cancel", None), getattr(_CTX, "start", 0.))
    _CTX.progress, _CTX.cancel, _CTX.start = progress, cancel, round(float(start or 0), 3)
    try:
        return _analyse(path, transcribe)
    finally:
        _CTX.progress, _CTX.cancel, _CTX.start = previous


def _analyse(path, transcribe) -> dict:
    info = probe(path)
    begin = getattr(_CTX, "start", 0.) or 0.
    span = min(info["seconds"] - begin, MAX_SECONDS)
    if span < .5:
        raise ReferenceError("The video is shorter than half a second." if not begin else "That start is past the end of the video.")
    _tick(.04, "probe", duration=info["seconds"], span=round(span, 3), has_audio=info["audio"] is not None)
    stream = frames(path, span)
    _tick(.25, "frames")
    cut_times = merge_cuts(cuts(path, span), colour_cuts(stream), span)
    _tick(.4, "cuts")
    bounds = [0.] + cut_times + [round(span, 3)]
    lengths = [round(b - a, 3) for a, b in zip(bounds, bounds[1:])]
    times = keyframe_times(bounds)
    images = []
    for n, t in enumerate(times):
        images.append(keyframe(path, t))
        _tick(.4 + .35 * (n + 1) / max(1, len(times)), "keyframes")
    images = [raw for raw in images if raw.startswith(b"\xff\xd8")]
    sheet = ffmpeg_tools.contact_sheet(images, 4) if images else b""
    colours = palette(images)
    _check_cancel()
    shots = camera(stream, bounds)
    moves = transitions(stream, cut_times)
    _tick(.85, "camera")
    samples = audio(path, span) if info["audio"] is not None else None
    _tick(.92, "sound")
    _check_cancel()
    spoken = speech(samples) if transcribe else {"available": False, "reason": "not asked"}
    _tick(.98, "speech")
    words = spoken.pop("_words", [])
    report = {
        "format": 1,
        "source": {"name": Path(path).name[:120], "seconds": info["seconds"], "analysed_seconds": round(span, 3),
                   "truncated": info["seconds"] - begin > MAX_SECONDS, **({"start": begin} if begin else {}), "width": info["width"], "height": info["height"], "fps": info["fps"]},
        "shots": {"count": len(lengths), "cuts": cut_times, "lengths": lengths, "seconds": _stats(lengths),
                  "per_minute": round(len(lengths) / span * 60, 1)},
        "palette": colours,
        "look": {"flat_share": colours["flat_share"], "drawn": None if colours["flat_share"] is None else colours["flat_share"] >= FLAT_ART},
        "camera": {"per_shot": shots, "counts": {k: shots.count(k) for k in dict.fromkeys(shots)}},
        "transitions": {"guesses": moves, "counts": {k: sum(1 for m in moves if m["kind"] == k) for k in dict.fromkeys(m["kind"] for m in moves)}},
        "captions": captions(images),
        "audio": {**sound(samples, words), "speech": spoken},
        "keyframes": [{"time": t, "file": f"kf-{i + 1:02d}.jpg"} for i, t in enumerate(times[:len(images)])],
    }
    return report, images, sheet


_ONE_AT_A_TIME = threading.Lock()


def analyse_locked(path, transcribe=True, progress=None, cancel=None, start=0.):
    """analyse() one video at a time in this process (each read is CPU heavy); a second waits up to WAIT seconds (and
    gives up at once when its cancel flag is set)."""
    deadline = time.monotonic() + WAIT
    while not _ONE_AT_A_TIME.acquire(timeout=.5 if cancel is not None else WAIT):
        if cancel is not None and cancel.is_set():
            raise Cancelled("cancelled")
        if time.monotonic() >= deadline:
            raise RuntimeError("Another reference video is being read; try again in a few minutes.")
    try:
        return analyse(path, transcribe, progress, cancel, start)
    finally:
        _ONE_AT_A_TIME.release()


# -- the store ------------------------------------------------------------------------------------------------------------

def save(report, images, sheet, by="") -> dict:
    reference_id = secrets.token_hex(6)
    base = folder(reference_id)
    base.mkdir(parents=True, exist_ok=True)
    for entry, raw in zip(report["keyframes"], images):
        (base / entry["file"]).write_bytes(raw)
    if sheet:
        (base / "sheet.png").write_bytes(sheet)
    report = {**report, "id": reference_id, "created": time.time(), "by": str(by or "")[:80]}
    write_json_atomic(str(base / "report.json"), report)
    return report


def get(reference_id) -> dict:
    report = read_json(str(folder(reference_id) / "report.json"), None)
    if not isinstance(report, dict):
        raise LookupError("No such reference report in this account.")
    return report


def sheet_bytes(reference_id) -> bytes:
    path = folder(reference_id) / "sheet.png"
    return path.read_bytes() if path.is_file() else b""


def keyframe_bytes(reference_id, limit=4) -> list[bytes]:
    report = get(reference_id)
    out = []
    for entry in report.get("keyframes", [])[:limit]:
        path = folder(reference_id) / entry["file"]
        if re.fullmatch(r"kf-\d{2}\.jpg", entry["file"]) and path.is_file():
            out.append(path.read_bytes())
    return out


def measured_text(report) -> str:
    """The report's measurements in plain lines, for the model and for a pack's director brief. No transcript."""
    s, shots, cap, au = report["source"], report["shots"], report["captions"], report["audio"]
    sec = shots["seconds"]
    lines = [f"Reference {report.get('id', '')}: {s['seconds']:g} s, {s['width']}x{s['height']}"
             + (f", {s['analysed_seconds']:g} s read from {s['start']:g} s in" if s.get("start")
                else f", first {s['analysed_seconds']:g} s read" if s.get("truncated") else "") + ".",
             f"Shots: {shots['count']} ({shots['per_minute']:g} a minute); length mean {sec['mean']} s, median {sec['median']} s, "
             f"shortest {sec['min']} s, longest {sec['max']} s (10th to 90th percentile {sec['p10']} to {sec['p90']} s).",
             "Palette (share of the frame): " + ", ".join(f"{c['hex']} {c['share']:.0%}" for c in report["palette"]["colours"]) + ".",
             "By band: " + "; ".join(f"{k} {', '.join(v)}" for k, v in report["palette"]["bands"].items()) + ".",
             f"Flat fill: {report['look']['flat_share']:.0%} of the frame" + (" (drawn, flat art)." if report["look"]["drawn"] else
                                                                              " (not flat fill: it looks like photo or filmed footage)."),
             "Camera by shot: " + ", ".join(f"{k} {v}" for k, v in report["camera"]["counts"].items()) + ".",
             "Transitions (guessed): " + (", ".join(f"{k} {v}" for k, v in report["transitions"]["counts"].items()) or "none, one shot") + ".",
             f"Captions: {cap['placement']}" + (f" (in {cap['share']:.0%} of keyframes, centred at {cap['band']:.0%} of the height)"
                                                if cap["placement"] != "none" else "") + "."]
    if not au.get("present"):
        lines.append("Sound: none.")
    else:
        sp = au.get("speech") or {}
        lines.append(f"Sound: {au['loudness_dbfs']} dBFS average, peak {au['peak_dbfs']} dBFS; "
                     + ("music or sound under the speech." if au.get("music") else "no music between the words." if au.get("music") is False
                        else "music not told apart from speech (no transcript).")
                     + (f" Speech: {sp['words']} words, {sp['words_per_second']} words a second." if sp.get("available") and sp.get("words")
                        else f" Speech: not measured ({sp.get('reason', 'no words heard')})." if not sp.get("available") else " Speech: no words heard."))
    return "\n".join(lines)


# -- mapping to pack fields (unit 2) ------------------------------------------------------------------------------------

def _distinct(colours):
    """Nudge repeated hex colours apart (lighter by a step), so a palette's layers read as different colours."""
    out = []
    for colour in colours:
        rgb = [int(colour[i:i + 2], 16) for i in (1, 3, 5)]
        step = 0
        while _hex(rgb) in out and step < 12:
            rgb = [v + 14 if v < 230 else v - 30 for v in rgb]
            step += 1
        out.append(_hex(rgb))
    return out


def _sat(hex_):
    rgb = np.array([int(hex_[i:i + 2], 16) for i in (1, 3, 5)], dtype=float)
    return float(rgb.max() - rgb.min())


def _lum(hex_):
    r, g, b = (int(hex_[i:i + 2], 16) for i in (1, 3, 5))
    return .299 * r + .587 * g + .114 * b


def map_fields(report) -> tuple[dict, list[str], list[str]]:
    """Pack fields measured from the report: (fields, what was matched, what no kit can draw). The model's own fields
    (from looking at the keyframes) go over these."""
    fields, matched, limits = {}, [], []
    colours = [c["hex"] for c in report["palette"]["colours"]]
    bands = report["palette"].get("bands") or {}
    if len(colours) >= 2:
        top, bottom, middle = bands.get("top") or colours[:2], bands.get("bottom") or colours[-2:], bands.get("middle") or colours[1:3]
        sky = [top[0], top[1] if len(top) > 1 else top[0]]
        ink = min(colours, key=_lum)
        glow = max(colours, key=_lum)
        prop = max(colours, key=_sat)
        far, mid = (middle + colours)[0], (middle[1:] + colours[1:])[0]
        near, ground = bottom[0], (bottom[1:] + colours)[0]
        sky0, sky1, far, mid, near = _distinct([sky[0], sky[1], far, mid, near])
        fields["look"] = {"palette": {"sky": [sky0, sky1], "far": far, "mid": mid, "near": near, "ground": ground, "prop": prop,
                                      "ink": ink, "glow": glow},
                          "lighting": "flat" if report["look"].get("drawn") else "soft"}
        matched.append("palette")
    sec = report["shots"]["seconds"]
    pacing = {}
    if sec["mean"]:
        low = max(1., min(30., sec["p10"] or sec["min"]))
        high = max(low, min(30., sec["p90"] or sec["max"]))
        pacing["shot_seconds"] = [round(low, 1), round(high, 1)]
        pacing["hook_seconds"] = round(max(1., min(15., report["shots"]["lengths"][0] + .5)), 1)
        matched.append("shot lengths")
    wps = ((report["audio"].get("speech") or {}).get("words_per_second"))
    if wps:
        pacing["words_per_second"] = round(max(1.5, min(4., wps)), 2)
        matched.append("words per second")
    if pacing:
        fields["pacing"] = pacing
    placement = report["captions"]["placement"]
    fields["captions"] = {"on": placement != "none"}
    matched.append("captions on" if placement != "none" else "no captions")
    if placement in ("top", "middle"):
        limits.append(f"Captions at the {placement} of the frame: Kairos burns captions in at the bottom.")
    cams = [c for c in ("still", "push", "pull", "pan", "shake") if report["camera"]["counts"].get(c)]
    kinds = report["transitions"]["counts"]
    moves = ["cut"] + [k for k in ("whip", "zoom", "wipe") if kinds.get(k)]
    fields["scenes"] = {"cameras": list(dict.fromkeys(["still"] + cams)), "transitions": moves}
    matched += ["camera moves", "transitions"]
    if kinds.get("dissolve"):
        limits.append("Cross-dissolves: the renderer cuts, whips, zooms, flips, dithers, mosaics or wipes, but does not fade one shot into the next.")
    au = report["audio"]
    if au.get("present"):
        loud = au.get("loudness_dbfs") or -30
        fast = (sec["mean"] or 9) < 2.2
        fields["music"] = {"mood": "energetic" if fast and loud > -22 else "playful" if fast else "calm" if loud < -26 else "warm",
                           "volume": .6 if au.get("music") else .3 if au.get("music") is None else 0}
        matched.append("music presence")
    else:
        fields["music"] = {"mood": "calm", "volume": 0}
        fields["captions"]["on"] = placement != "none"
        matched.append("no sound")
    speed = voice_speed(report)
    if speed:
        fields["voice"] = {"speed": speed}
        matched.append("voice speed")
    if report["look"].get("drawn") is False:
        limits.append("Photo or filmed footage: every frame here is drawn in code, so the footage itself cannot be matched, only its pacing and palette.")
    return fields, list(dict.fromkeys(matched)), limits


def voice_speed(report):
    """The Kokoro speed a voice needs to talk at the reference's pace (core/video_narration.KOKORO_PACE is speed 1)."""
    from core.video_narration import KOKORO_PACE
    wps = ((report["audio"].get("speech") or {}).get("words_per_second"))
    return round(max(.8, min(1.35, wps / KOKORO_PACE)), 2) if wps else None


# -- the guardrails: nothing of the reference's own carried into a pack --------------------------------------------------

_COMMON = {"the", "and", "you", "your", "this", "that", "what", "with", "for", "are", "was", "but", "not", "have", "all", "can",
           "our", "out", "now", "how", "why", "who", "when", "then", "they", "them", "his", "her", "she", "him", "its", "it's",
           "i'm", "i'll", "i've", "let's", "don't", "today", "here", "there", "hey", "hi", "hello", "welcome", "okay", "yes", "well",
           "so", "subscribe", "like", "channel", "video", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday",
           "sunday", "january", "february", "march", "april", "may", "june", "july", "august", "september", "october",
           "november", "december", "english", "god", "mr", "mrs", "ms", "dr",
           # Words a video's file name carries that name nobody (a reference.mp4 is not a channel called Reference).
           "reference", "clip", "clips", "videos", "final", "export", "exported", "copy", "edit", "edited", "untitled", "episode",
           "part", "short", "shorts", "movie", "render", "sample", "test", "new", "old", "version", "draft", "full", "raw", "cut",
           "scene", "mp4", "mov", "webm", "screen", "recording", "download", "downloaded", "youtube", "tiktok", "instagram", "reel",
           # Short function words a mark can contain ("A Channel", "Made by Q") that name nobody on their own.
           "a", "an", "i", "of", "to", "in", "on", "at", "by", "is", "it", "or", "as", "be", "we", "my", "me", "us", "&"}


def _word(word: str) -> str:
    """A word as names are compared: lower case, a possessive 's and apostrophes dropped."""
    return re.sub(r"'s$", "", word.lower()).replace("'", "")


def names_in(report, seen=None) -> set[str]:
    """Words the reference marks as its own: capitalised words inside its sentences (names, channels, brands), its file
    name's words, and on-screen text the model read from the keyframes (`seen`). Lower case."""
    out = set()
    transcript = ((report.get("audio") or {}).get("speech") or {}).get("transcript") or ""
    words = transcript.split()
    for i, word in enumerate(words):
        clean = re.sub(r"[^A-Za-z0-9']", "", word)
        if i and len(clean) >= 3 and clean[0].isupper() and not re.search(r"[.!?]$", words[i - 1]):
            if clean.lower() not in _COMMON:
                out.add(_word(clean))
    stem = Path(str((report.get("source") or {}).get("name") or "")).stem
    out |= {_word(w) for w in re.findall(r"[A-Za-z][A-Za-z0-9']{2,}", stem) if w.lower() not in _COMMON}
    out = {w for w in out if len(w) >= 3}
    # The marks named for this reference before (kept in its report) and now.
    for item in list(report.get("seen_marks") or []) + list(seen or []):
        if isinstance(item, str):
            out |= mark_names(item)
    return out


MAX_SEEN_MARKS = 2000


def remember_marks(reference_id, seen) -> None:
    """Keep the on-screen marks the model read with the reference's report (this account's own, never in a pack), so
    every later change to a pack made from it is held to them too (third review, 2026-11-14)."""
    marks = [str(m)[:120] for m in seen or [] if isinstance(m, str) and m.strip()]
    if not marks:
        return
    report = get(reference_id)
    kept = list(dict.fromkeys(list(report.get("seen_marks") or []) + marks))
    # Never drop a protection (sixth review, 2026-11-14): past the cap the proposal is refused, not silently trimmed.
    if len(kept) > MAX_SEEN_MARKS:
        raise ValueError(f"seen_text: this reference already protects {MAX_SEEN_MARKS} on-screen marks; no more can be added.")
    report["seen_marks"] = kept
    write_json_atomic(str(folder(reference_id) / "report.json"), report)


def pack_names(meta) -> set[str]:
    """Every name and mark protected for a pack: from each reference its origin or any version was made from (reports in
    this account; a missing one protects nothing)."""
    from core import style_pack_store
    return style_pack_store.protected_names(style_pack_store.reference_ids(meta))


def mark_names(item: str) -> set[str]:
    """What protects one on-screen mark the model read (second review, 2026-11-14): the mark as given, with no common-word
    filter. A short all-capitals mark ("IT", "US", "HP") is matched case-sensitively as a whole word ("=IT"), so the word
    "it" stays usable; any other single word as a whole word in any case; a mark of several words as the whole phrase, and
    each of its distinctive words (three letters or more, or short capitals, and not a common word) on its own."""
    tokens = _TOKEN.findall(item)
    caps = lambda w: w.isupper() and len(w) <= 4                     # noqa: E731
    if not tokens:
        return set()
    if len(tokens) == 1:
        return {"=" + tokens[0] if caps(tokens[0]) else _word(tokens[0])}
    out = {" ".join(_word(w) for w in tokens)}
    for w in tokens:
        if caps(w):      # every short capitals token of a mark, common word or not ("Made by IT" protects IT)
            out.add("=" + w)
        elif len(w) >= 3 and w.lower() not in _COMMON:
            out.add(_word(w))
    return out


_TOKEN = re.compile(r"[A-Za-z0-9][A-Za-z0-9']*")


def carried_over(texts, names) -> list[str]:
    """The reference's own words and marks found in the texts (whole words or whole phrases, any case)."""
    found = []
    for text in texts:
        raw = _TOKEN.findall(str(text or ""))
        tokens = [_word(w) for w in raw]
        joined = " " + " ".join(tokens) + " "
        for name in sorted(names):
            if name.startswith("="):
                hit = name[1:] in raw                                  # a short capitals mark, case-sensitive
            elif " " in name:
                hit = (" " + name + " ") in joined
            else:
                hit = name in tokens
            shown = name[1:] if name.startswith("=") else name
            if hit and shown not in found:
                found.append(shown)
    return found


# -- the scorecard (unit 4): how close a sample came ---------------------------------------------------------------------

def palette_distance(a, b) -> float | None:
    """The mean colour distance (CIE76 delta E) from each colour of one palette to its nearest in the other, weighted by
    share, both ways and averaged. Under about 10 reads as the same palette; over 25 as a different one."""
    if not a or not b:
        return None
    la, lb = _lab([[int(c["hex"][i:i + 2], 16) for i in (1, 3, 5)] for c in a]), _lab([[int(c["hex"][i:i + 2], 16) for i in (1, 3, 5)] for c in b])
    wa, wb = np.array([c["share"] for c in a]), np.array([c["share"] for c in b])
    d = np.sqrt(((la[:, None] - lb[None]) ** 2).sum(-1))
    one = float((d.min(1) * wa).sum() / max(wa.sum(), 1e-9))
    two = float((d.min(0) * wb).sum() / max(wb.sum(), 1e-9))
    return round((one + two) / 2, 1)


PALETTE_CLOSE, SHOT_CLOSE, WPS_CLOSE = 15., .25, .15


def scorecard(reference, sample, sample_words_per_second=None) -> list[dict]:
    """How close the sample came to the reference on each measure: {measure, reference, sample, close, note}."""
    out = []
    distance = palette_distance(reference["palette"]["colours"], sample["palette"]["colours"])
    out.append({"measure": "palette distance", "reference": "0", "sample": f"{distance:g}" if distance is not None else "not measured",
                "close": distance is not None and distance <= PALETTE_CLOSE,
                "note": f"delta E {distance:g}; {PALETTE_CLOSE:g} or less reads as the same palette" if distance is not None else "no colours measured"})
    ref_shot, smp_shot = reference["shots"]["seconds"]["mean"], sample["shots"]["seconds"]["mean"]
    off = abs(smp_shot - ref_shot) / ref_shot if ref_shot and smp_shot else None
    out.append({"measure": "mean shot length", "reference": f"{ref_shot} s", "sample": f"{smp_shot} s",
                "close": off is not None and off <= SHOT_CLOSE, "note": f"{off:.0%} apart" if off is not None else "not measured"})
    ref_wps = (reference["audio"].get("speech") or {}).get("words_per_second")
    smp_wps = (sample["audio"].get("speech") or {}).get("words_per_second") or sample_words_per_second
    off = abs(smp_wps - ref_wps) / ref_wps if ref_wps and smp_wps else None
    out.append({"measure": "words per second", "reference": f"{ref_wps}" if ref_wps else "not measured",
                "sample": f"{smp_wps}" if smp_wps else "not measured", "close": off is not None and off <= WPS_CLOSE,
                "note": f"{off:.0%} apart" if off is not None else "the reference's or the sample's speech was not measured"})
    ref_cap, smp_cap = reference["captions"]["placement"], sample["captions"]["placement"]
    out.append({"measure": "caption placement", "reference": ref_cap, "sample": smp_cap, "close": ref_cap == smp_cap,
                "note": "same place" if ref_cap == smp_cap else "different place"})
    return out


def scorecard_text(card) -> str:
    lines = ["How close the sample came to the reference:"]
    for row in card:
        lines.append(f"- {row['measure']}: reference {row['reference']}, sample {row['sample']}: "
                     + ("close" if row["close"] else "not close") + f" ({row['note']}).")
    return "\n".join(lines)


def to_json(report) -> str:
    return json.dumps(report, ensure_ascii=False)


# -- match levels (unit 2): exact is the person's own choice in the app (style_pack_store.decide_exact) ----------------

MATCHES = ("inspired", "exact")
EXACT_NOTICE = ("A plain note before you use this: matching another creator's characters this closely can infringe their rights "
                "(copyright, and often trademark), and takedowns, lost monetisation or claims fall on whoever publishes it. Kairos "
                "carries over no names, logos, watermarks, channel marks or on-screen text from the reference. Whether to publish "
                "is your call.")
