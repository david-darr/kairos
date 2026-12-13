"""A small reference video made here for the Reference Video Styles tests (scripts/test_style_reference.py and
video-render-smoke --reference): our own flat shapes, so nothing in it is anyone else's.

Eight seconds at 640x360, 30 frames a second, four shots with cuts at 2.0, 4.5 and 6.0 s, each in known flat colours, the
second one panning (a striped backdrop moves sideways), a caption at the bottom of every frame, and a voice: Windows'
own speech synthesizer when it is there (so the speech engine has words to hear), else a plain tone. FFmpeg encodes it.
"""
from __future__ import annotations

import io
import subprocess
import tempfile
import wave
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

W, H, FPS, SECONDS = 640, 360, 30, 8.0
CUTS = (2.0, 4.5, 6.0)
LINE = "Every cloud is made of tiny drops of water. Warm air lifts them, so they float high above us."
SHOTS = [  # (start, end, sky, ground, figure, pan)
    (0.0, 2.0, (63, 123, 200), (91, 179, 106), (239, 138, 60), False),
    (2.0, 4.5, (107, 63, 160), (242, 230, 200), (63, 165, 139), True),
    (4.5, 6.0, (27, 42, 74), (27, 42, 74), (255, 209, 102), False),
    (6.0, 8.0, (63, 123, 200), (91, 179, 106), (239, 138, 60), False),
]
CAPTIONS = ["Clouds are water", "Tiny drops", "Warm air lifts them", "They float"]


def _font(size):
    try:
        return ImageFont.load_default(size=size)
    except TypeError:          # an older Pillow
        return ImageFont.load_default()


def frame(t: float, captions: bool = True) -> Image.Image:
    i = next(n for n, s in enumerate(SHOTS) if s[0] <= t < s[1] or n == len(SHOTS) - 1)
    start, _, sky, ground, figure, pan = SHOTS[i]
    im = Image.new("RGB", (W, H), sky)
    d = ImageDraw.Draw(im)
    # In the panning shot the whole scene slides left (posts in the sky and on the ground, the figure with them).
    shift = int((t - start) * FPS * 4) if pan else 0
    if pan:
        for x in range(-640, W + 640, 160):
            d.rectangle([x - shift, 30, x - shift + 50, int(H * .62)], fill=tuple(min(255, c + 34) for c in sky))
    d.rectangle([0, int(H * .62), W, H], fill=ground)
    if pan:
        for x in range(-640, W + 640, 120):
            d.rectangle([x - shift, int(H * .66), x - shift + 40, int(H * .76)], fill=tuple(max(0, c - 40) for c in ground))
    if i == 2:
        d.ellipse([400, 60, 500, 160], fill=figure)
    else:
        d.rounded_rectangle([250 - shift, 120, 330 - shift, 250], radius=24, fill=figure)
        d.ellipse([262 - shift, 70, 318 - shift, 126], fill=(242, 207, 177))
    if not captions:
        return im
    # The caption: white text on a dark band at the bottom.
    d.rectangle([110, 296, 530, 340], fill=(20, 20, 28))
    text = CAPTIONS[i]
    font = _font(28)
    width = d.textlength(text, font=font)
    d.text(((W - width) / 2, 302), text, fill=(255, 255, 255), font=font)
    return im


def make_wipe(out: Path) -> dict:
    """Six seconds of two flat scenes joined by a slow wipe (0.8 s, left to right, from 2.6 s): no frame differs much
    from the one before, so only the colours a second apart show the change."""
    from core import ffmpeg_tools
    a, b = (63, 123, 200), (239, 138, 60)
    argv = [ffmpeg_tools.find(), "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "16", str(out)]
    proc = subprocess.Popen(argv, stdin=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    for n in range(6 * FPS):
        t = n / FPS
        edge = int(W * min(1, max(0, (t - 2.6) / .8)))
        im = Image.new("RGB", (W, H), a)
        d = ImageDraw.Draw(im)
        d.rectangle([0, int(H * .62), W, H], fill=(91, 179, 106))
        if edge:
            d.rectangle([0, 0, edge, H], fill=b)
            d.rectangle([0, int(H * .62), edge, H], fill=(242, 230, 200))
        proc.stdin.write(im.tobytes())
    proc.stdin.close()
    if proc.wait(timeout=120):
        raise RuntimeError(proc.stderr.read().decode("utf-8", "replace"))
    proc.stderr.close()
    return {"cuts": (3.0,), "wipe": (2.6, 3.4)}


def voice_wav(path: Path) -> bool:
    """The line spoken by Windows' own synthesizer into a WAV, or False when it is not available."""
    script = ("Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.Rate = 1; "
              f"$s.SetOutputToWaveFile('{path}'); $s.Speak('{LINE}'); $s.Dispose()")
    try:
        r = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script], capture_output=True, timeout=60,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        return r.returncode == 0 and path.is_file() and path.stat().st_size > 10000
    except (OSError, subprocess.TimeoutExpired):
        return False


def tone_wav(path: Path) -> None:
    rate = 16000
    t = np.arange(int(SECONDS * rate)) / rate
    x = .25 * np.sin(2 * np.pi * 220 * t) * (np.sin(2 * np.pi * 1.5 * t) > 0)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes((x * 32767).astype("<i2").tobytes())


def make(out: Path, voice: bool = True, captions: bool = True) -> dict:
    """Write the clip to `out`; returns what it holds (the cuts, the shot colours and whether a voice speaks)."""
    from core import ffmpeg_tools
    out = Path(out)
    work = Path(tempfile.mkdtemp(prefix="ref-fixture-"))
    sound = work / "voice.wav"
    spoken = voice and voice_wav(sound)
    if not spoken:
        tone_wav(sound)
    argv = [ffmpeg_tools.find(), "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
            "-i", str(sound), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "16", "-g", "15", "-af", "apad", "-c:a", "aac", "-t", f"{SECONDS:g}", str(out)]
    proc = subprocess.Popen(argv, stdin=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    for n in range(int(SECONDS * FPS)):
        proc.stdin.write(frame(n / FPS, captions).tobytes())
    proc.stdin.close()
    if proc.wait(timeout=120):
        raise RuntimeError(proc.stderr.read().decode("utf-8", "replace"))
    proc.stderr.close()
    return {"cuts": CUTS, "voice": bool(spoken), "colours": [s[2] for s in SHOTS] + [s[3] for s in SHOTS] + [s[4] for s in SHOTS],
            "line": LINE}
