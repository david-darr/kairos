"""Shared fixtures for the gaps-studio render builder's suites (no network, no model, no render)."""
import hashlib
import wave
import numpy as np

from core import video_store
from core.atomic_io import read_json, write_json_atomic

RATE = 48000


def put_wav(video_id, seconds, amplitude=.5, label="tone", silent_before=0) -> str:
    """Store a 48 kHz stereo sound of constant level in a video's own assets, the way an upload would be (hashed name and
    audio.json measure), and return its asset name. A constant level makes every fade and window exact to read back."""
    name = hashlib.sha256(f"{label}:{seconds}:{amplitude}:{silent_before}".encode()).hexdigest() + ".wav"
    folder = video_store._folder(video_id) / "assets"
    folder.mkdir(parents=True, exist_ok=True)
    frames = int(round(seconds * RATE))
    value = int(round(amplitude * 32767))
    with wave.open(str(folder / name), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(RATE)
        step = RATE * 10
        for first in range(0, frames, step):
            count = min(step, frames - first)
            block = np.full((count, 2), value, dtype="<i2")
            if first < silent_before:                 # silence up to the sample `silent_before`, the level from it on
                block[:min(count, silent_before - first)] = 0
            w.writeframes(block.tobytes())
    info = read_json(str(folder / "audio.json"), {})
    info["assets/" + name] = {"seconds": round(frames / RATE, 4), "title": label, "rate": 40, "peaks": ""}
    write_json_atomic(str(folder / "audio.json"), info)
    return "assets/" + name


def read_wav(path) -> np.ndarray:
    with wave.open(str(path), "rb") as w:
        return np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").reshape(-1, 2)
