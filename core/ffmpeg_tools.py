"""Discover external FFmpeg without installing it; stream JPEGs with backpressure."""
from __future__ import annotations
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import wave
from PIL import Image

MISSING = "Video needs FFmpeg, which isn't installed. On Windows run `winget install --id Gyan.FFmpeg -e`, on macOS `brew install ffmpeg`, on Debian or Ubuntu `sudo apt install ffmpeg`; then try again. Kairos never installs it for you."
if sys.platform == "linux":   # Fedora's and openSUSE's own FFmpeg cannot write H.264, which every video here is
    MISSING += " On Fedora and openSUSE it has to come from RPM Fusion or Packman: the system's own cannot write these videos."
LOUDNORM = "loudnorm=I=-16:TP=-1.5:LRA=11"


def _runnable(path):
    try:
        return subprocess.run([str(path), "-version"], capture_output=True, timeout=5,
                              creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def find():
    from core import settings
    configured = settings.get_setting("ffmpeg_path")
    if configured and _runnable(configured):
        return str(configured)
    found = shutil.which("ffmpeg")
    if found:
        return found
    local = os.environ.get("LOCALAPPDATA")
    if local:
        root = Path(local) / "Microsoft" / "WinGet"
        link = root / "Links" / "ffmpeg.exe"
        if link.is_file() and _runnable(link):
            return str(link)
        for path in sorted((root / "Packages").glob("Gyan.FFmpeg*/**/bin/ffmpeg.exe")):
            if _runnable(path):
                return str(path)
    return None


def version():
    executable = find()
    if not executable:
        return None
    try:
        result = subprocess.run([executable, "-version"], capture_output=True, timeout=5,
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        return result.stdout.decode("utf-8", "replace").splitlines()[0] if result.returncode == 0 else None
    except (OSError, subprocess.TimeoutExpired, IndexError):
        return None


# The picture settings every render uses. A long video's chapter parts are encoded with exactly these, so FFmpeg's
# concat demuxer joins them by copying the streams, with no second encode (core/video_longform.py).
VIDEO_ARGS = ["-vf", "scale=out_range=tv:out_color_matrix=bt709",
              "-c:v", "libx264", "-pix_fmt", "yuv420p", "-color_range", "tv", "-colorspace", "bt709",
              "-color_primaries", "bt709", "-color_trc", "bt709", "-crf", "18", "-preset", "medium"]
# A picture taken out of a video: a JPEG is always read with the BT.601 colours at full range, and FFmpeg would write the
# video's own (BT.709) numbers into it, which shifts every colour (green 160 was read as 180).
JPEG_COLOUR = "out_color_matrix=bt601:out_range=pc"
# A workprint (core/video_render.py, mode "workprint"): the same colour handling, the fastest encoder settings. It is the
# quick whole-film baseline, never joined with master parts, so it does not need the master's settings.
# The encoder is picked by what this computer's FFmpeg can really do (workprint_encoder): libx264 at its fastest preset
# everywhere, NVIDIA's h264_nvenc only where FFmpeg lists it AND a tiny test encode works (a build can list it on a
# computer with no NVIDIA card or an old driver). Nothing here needs a GPU.
_WORKPRINT_COLOUR = ["-vf", "scale=out_range=tv:out_color_matrix=bt709", "-pix_fmt", "yuv420p", "-color_range", "tv",
                     "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"]
WORKPRINT_VIDEO_ARGS = _WORKPRINT_COLOUR + ["-c:v", "libx264", "-crf", "23", "-preset", "ultrafast"]
WORKPRINT_NVENC_ARGS = _WORKPRINT_COLOUR + ["-c:v", "h264_nvenc", "-preset", "p1", "-rc", "constqp", "-qp", "26"]
ENCODER_LABELS = {"libx264": "this computer's processor (libx264)", "h264_nvenc": "the NVIDIA graphics card (h264_nvenc)"}
_encoders = {}     # FFmpeg path -> the workprint encoder found for it, looked up once


def _nvenc_works(exe) -> bool:
    """FFmpeg lists h264_nvenc and a tiny test encode with it succeeds."""
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        listed = subprocess.run([exe, "-hide_banner", "-encoders"], capture_output=True, timeout=15, creationflags=flags)
        if listed.returncode or b" h264_nvenc " not in listed.stdout:
            return False
        tried = subprocess.run([exe, "-v", "error", "-f", "lavfi", "-i", "color=c=black:s=640x360:r=30:d=0.2", *WORKPRINT_NVENC_ARGS,
                                "-f", "null", "-"], stdin=subprocess.DEVNULL, capture_output=True, timeout=20, creationflags=flags)
        return tried.returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def workprint_encoder(refresh=False) -> dict:
    """The encoder a workprint uses on this computer: {codec, label, args}. Found once for each FFmpeg and remembered.
    KAIROS_VIDEO_ENCODER=libx264 keeps it on the processor whatever the computer has."""
    exe = find()
    if not exe:
        raise RuntimeError(MISSING)
    forced = os.environ.get("KAIROS_VIDEO_ENCODER", "").strip().lower()
    key = (exe, forced)
    if "failed" in _encoders and not refresh:     # it failed in a real render this session: stay on the processor
        return dict(_encoders["failed"])
    if refresh:
        _encoders.pop("failed", None)
    if refresh or key not in _encoders:
        codec = "h264_nvenc" if forced != "libx264" and _nvenc_works(exe) else "libx264"
        _encoders[key] = {"codec": codec, "label": ENCODER_LABELS[codec],
                          "args": list(WORKPRINT_NVENC_ARGS if codec == "h264_nvenc" else WORKPRINT_VIDEO_ARGS)}
    return dict(_encoders[key])


FAILED_NOTE = ("The NVIDIA graphics card's encoder failed during a render, so this file was made on the processor instead. "
               "Kairos keeps encoding on the processor until it is restarted.")


def encoder_failed(codec, reason="") -> dict:
    """An encoder that passed its test and then failed in a real render: every FFmpeg's choice falls back to the
    processor for the rest of this session. Returns the encoder to use now, with a `note` that says what happened."""
    if codec != "h264_nvenc":
        raise ValueError("Only the NVIDIA encoder has a fallback.")
    exe = find()
    fallback = {"codec": "libx264", "label": ENCODER_LABELS["libx264"], "args": list(WORKPRINT_VIDEO_ARGS),
                "note": FAILED_NOTE, "failed": {"codec": codec, "reason": str(reason)[-300:]}}
    for key in [k for k in _encoders] + [(exe, os.environ.get("KAIROS_VIDEO_ENCODER", "").strip().lower())]:
        _encoders[key] = fallback
    _encoders["failed"] = fallback
    return dict(fallback)


MASTER_ENCODER = {"codec": "libx264", "label": ENCODER_LABELS["libx264"]}
# loudnorm resamples to 192 kHz internally; bring the audio back to 48 kHz.
AUDIO_ARGS = ["-c:a", "aac", "-b:a", "192k", "-af", LOUDNORM, "-ar", "48000"]


def audio_args(lufs=-16):
    """The audio settings with the loudness target (-16 LUFS for every video; -14 for a Story Short, Pack C classic)."""
    # At -14 LUFS the AAC encode overshot -1 dBTP with TP=-1.5 (measured -0.84 on the Story Short sample), so it aims lower.
    return AUDIO_ARGS if lufs == -16 else ["-c:a", "aac", "-b:a", "192k", "-af", f"loudnorm=I={lufs:g}:TP=-2.5:LRA=11", "-ar", "48000"]


def _still(soundtrack) -> bool:
    """Whether a soundtrack is silent from end to end. The loudness filter breaks off on one under three seconds, and has nothing to level."""
    try:
        with wave.open(str(soundtrack), "rb") as w:
            return not any(any(w.readframes(65536)) for _ in range(0, w.getnframes(), 65536))
    except (OSError, EOFError, wave.Error):
        return False


class Encoder:
    """A pipe whose stderr goes to disk so verbose FFmpeg cannot deadlock it. Without a soundtrack it writes a
    picture-only part (a long video's chapter); the whole video's sound is added when the parts are joined."""
    def __init__(self, out, soundtrack, *, executable=None, timeout=180, fps=30, lufs=-16, video_args=None):
        self.path = Path(out)
        self.timeout = timeout
        exe = executable or find()
        if not exe:
            raise RuntimeError(MISSING)
        self.stderr = tempfile.TemporaryFile()
        # JPEG frames are full range; players expect TV range BT.709, or the colours wash out.
        self.argv = ([exe, "-y", "-f", "image2pipe", "-framerate", str(int(fps)), "-c:v", "mjpeg", "-i", "-"]
                     + (["-i", str(soundtrack)] if soundtrack is not None else []) + list(video_args or VIDEO_ARGS)
                     + (([a for a in audio_args(lufs) if a != "-af" and not a.startswith("loudnorm")] if _still(soundtrack) else audio_args(lufs)) + ["-shortest"]
                        if soundtrack is not None else ["-an"])
                     + ["-movflags", "+faststart", str(out)])
        try:
            self.process = subprocess.Popen(self.argv, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL,
                                            stderr=self.stderr, shell=False,
                                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except BaseException:
            self.stderr.close()
            raise

    def _error(self):
        self.stderr.seek(0, 2)
        length = self.stderr.tell()
        self.stderr.seek(max(0, length - 8000))
        return self.stderr.read().decode("utf-8", "replace")

    def write(self, jpeg_bytes):
        if not jpeg_bytes.startswith(b"\xff\xd8"):
            raise ValueError("The video worker must send JPEG frames.")
        try:
            self.process.stdin.write(jpeg_bytes)
            self.process.stdin.flush()
        except (BrokenPipeError, OSError):
            raise RuntimeError("FFmpeg could not encode the frame: " + self._error()) from None

    def finish(self):
        try:
            self.process.stdin.close()
            try:
                code = self.process.wait(timeout=self.timeout)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
                raise RuntimeError("FFmpeg took too long to finish: " + self._error()) from None
            if code:
                raise RuntimeError("FFmpeg could not encode this video: " + self._error())
            return self.path
        finally:
            self.stderr.close()

    def abort(self):
        """Release the encoder on cancellation and never leave a partial MP4."""
        if self.process.poll() is None:
            self.process.kill()
            self.process.wait(timeout=10)
        if self.process.stdin and not self.process.stdin.closed:
            self.process.stdin.close()
        self.stderr.close()
        self.path.unlink(missing_ok=True)


def _run(argv, timeout, what):
    """Run FFmpeg with its stderr in a file (a long join prints a lot); raise with the tail of it on failure."""
    with tempfile.TemporaryFile() as err:
        try:
            code = subprocess.run(argv, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=err, timeout=timeout,
                                  creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).returncode
        except subprocess.TimeoutExpired:
            raise RuntimeError(f"FFmpeg took too long to {what}.") from None
        err.seek(0, 2)
        err.seek(max(0, err.tell() - 8000))
        text = err.read().decode("utf-8", "replace")
    if code:
        raise RuntimeError(f"FFmpeg could not {what}: " + text[-1500:])
    return text


def join(parts, soundtrack, out, timeout=1800, lufs=-16):
    """A long video from its chapter parts: the pictures are copied as they are (FFmpeg's concat demuxer; the parts share
    one encoder setting, so nothing is encoded twice) and the whole video's soundtrack is added with one loudness pass
    over all of it, so the music runs on across chapter joins and the level is the same everywhere."""
    exe = find()
    if not exe:
        raise RuntimeError(MISSING)
    out = Path(out)
    listing = out.with_suffix(".parts.txt")
    # The concat list quotes each path; a single quote inside one is written '\'' as the demuxer expects.
    listing.write_text("ffconcat version 1.0\n" + "".join(
        "file '" + str(Path(p).resolve()).replace("\\", "/").replace("'", "'\\''") + "'\n" for p in parts), encoding="utf-8")
    try:
        _run([exe, "-y", "-f", "concat", "-safe", "0", "-i", str(listing), "-i", str(soundtrack),
              "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy",
              # The copied stream keeps BT.709 TV range; these tag the container so players read it that way.
              "-color_range", "tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"]
             + audio_args(lufs) + ["-shortest", "-movflags", "+faststart", str(out)],
             timeout, "join the chapters")
    finally:
        listing.unlink(missing_ok=True)
    return out


def count_frames(path, timeout=600):
    """The number of video frames in a file, counted by reading the stream without decoding it."""
    exe = find()
    if not exe:
        raise RuntimeError(MISSING)
    text = _run([exe, "-v", "info", "-nostats", "-i", str(path), "-map", "0:v:0", "-c", "copy", "-f", "null", "-"],
                timeout, "read the video")
    found = re.findall(r"frame=\s*(\d+)", text)
    if not found:
        raise RuntimeError("FFmpeg did not report the frame count: " + text[-500:])
    return int(found[-1])


def ffprobe():
    """FFprobe, beside the FFmpeg Kairos found (its builds ship both); None when it is not there."""
    exe = find()
    if not exe:
        return None
    exe = Path(exe)
    for name in (exe.name.lower().replace("ffmpeg", "ffprobe"), "ffprobe.exe", "ffprobe"):
        candidate = exe.with_name(name)
        if candidate.is_file():
            return str(candidate)
    return shutil.which("ffprobe")


def _clock(text):
    """Seconds from a Matroska DURATION tag ("00:00:16.408000000"), or None."""
    found = re.fullmatch(r"(\d+):(\d\d):(\d\d(?:\.\d+)?)", str(text or "").strip())
    return int(found[1]) * 3600 + int(found[2]) * 60 + float(found[3]) if found else None


def probe(path, timeout=600):
    """What FFprobe reads from a finished file: {seconds, video: {seconds, frames, fps, width, height}, audio: {seconds,
    sample_rate} or None}. Frames are counted packet by packet, not taken from the header. A length FFprobe cannot
    give is None."""
    exe = ffprobe()
    if not exe:
        raise RuntimeError("Checking a finished video needs FFprobe, which comes with FFmpeg; reinstall FFmpeg and try again.")
    try:
        result = subprocess.run([exe, "-v", "error", "-count_packets", "-show_streams", "-show_format", "-of", "json", str(path)],
                                stdin=subprocess.DEVNULL, capture_output=True, timeout=timeout,
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except subprocess.TimeoutExpired:
        raise RuntimeError("FFprobe took too long to read the video.") from None
    try:
        data = json.loads(result.stdout.decode("utf-8", "replace") or "{}")
    except ValueError:
        data = {}
    streams = [x for x in data.get("streams") or [] if isinstance(x, dict)]
    if result.returncode or not streams:
        raise RuntimeError("FFprobe could not read the video: " + result.stderr.decode("utf-8", "replace")[-600:].strip())

    def number(value):
        try:
            value = float(value)
            return value if value == value and value >= 0 else None
        except (TypeError, ValueError):
            return None

    def seconds(stream):
        found = number(stream.get("duration"))
        return found if found is not None else _clock((stream.get("tags") or {}).get("DURATION"))

    def rate(text):
        top, _, bottom = str(text or "").partition("/")
        top, bottom = number(top), number(bottom or 1)
        return top / bottom if top and bottom else None

    video = next((x for x in streams if x.get("codec_type") == "video"), None)
    sound = next((x for x in streams if x.get("codec_type") == "audio"), None)
    packets = lambda stream: int(stream["nb_read_packets"]) if str(stream.get("nb_read_packets", "")).isdigit() else None   # noqa: E731
    return {"seconds": number((data.get("format") or {}).get("duration")),
            "video": {"seconds": seconds(video), "frames": packets(video), "fps": rate(video.get("r_frame_rate")),
                      "width": video.get("width"), "height": video.get("height")} if video else None,
            "audio": {"seconds": seconds(sound), "sample_rate": number(sound.get("sample_rate"))} if sound else None}


def loudness(path, lufs=-16):
    exe = find()
    if not exe:
        raise RuntimeError(MISSING)
    result = subprocess.run([exe, "-i", str(path), "-af", audio_args(lufs)[5] + ":print_format=json", "-f", "null", "-"],
                            capture_output=True, timeout=180,
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    stderr = result.stderr.decode("utf-8", "replace")
    if result.returncode:
        raise RuntimeError("FFmpeg could not measure loudness: " + stderr[-1500:])
    for block in reversed(re.findall(r"\{[^{}]*\}", stderr)):
        try:
            data = json.loads(block)
            return {key: float(data[key]) for key in ("input_i", "input_tp")}
        except (ValueError, KeyError, TypeError):
            continue
    raise RuntimeError("FFmpeg could not measure loudness: " + stderr[-1500:])


def contact_sheet(frames: list[bytes], cols=4):
    """Return PNG tiles in sample order, bounded for previews and chat images."""
    if not frames or not isinstance(cols, int) or cols < 1:
        raise ValueError("A contact sheet needs frames and at least one column.")
    images = []
    for raw in frames:
        with Image.open(io.BytesIO(raw)) as im:
            im = im.convert("RGB")
            im.thumbnail((400, 400))
            images.append(im.copy())
    cols = min(cols, len(images))
    w, h = max(im.width for im in images), max(im.height for im in images)
    sheet = Image.new("RGB", (cols * (w + 4) + 4, ((len(images) + cols - 1) // cols) * (h + 4) + 4))
    for i, im in enumerate(images):
        sheet.paste(im, (4 + (i % cols) * (w + 4), 4 + (i // cols) * (h + 4)))
    out = io.BytesIO()
    sheet.save(out, "PNG")
    return out.getvalue()
