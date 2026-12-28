"""Which voices can narrate a Studio video: Kokoro's, and the eight Kairos voices (host feature `video_kairos_voices`).

A voice is stored by its id: Kokoro's are "af_heart", the Kairos ones are plain names, "eve" (core/pocket_voice.py). Kokoro
stays the default. The Kairos voices are offered and speak only while the feature and `pocket_voice` are both on and the
voice files are here; a video that already names one keeps its name while they are off, and narrating it says why it cannot.

Narration is made ahead of time, so a computer too slow for a live call can still use them (`pocket_voice.too_slow` is not
asked here). They have no speed of their own: a speed is FFmpeg's atempo, which keeps the pitch.
"""
from __future__ import annotations

import re

KOKORO_ID = re.compile(r"[a-z]{2}_[a-z0-9]{1,30}")
FEATURE = "video_kairos_voices"


def is_kairos(voice) -> bool:
    from core import pocket_voice
    return voice in pocket_voice.VOICE_IDS


def valid(voice) -> bool:
    """A voice id a video, channel, style or character may hold."""
    return isinstance(voice, str) and (bool(KOKORO_ID.fullmatch(voice)) or is_kairos(voice))


def enabled() -> bool:
    from core import host_features, pocket_voice
    return host_features.enabled(FEATURE) and pocket_voice.enabled()


def ready() -> tuple[bool, str]:
    """Whether the Kairos voices can narrate here, and why not."""
    if not enabled():
        return False, "they are switched off for videos"
    from core import pocket_voice
    ok, reason = pocket_voice.installed()
    return ok, reason or ""


def names() -> str:
    from core import pocket_voice
    return ", ".join(pocket_voice.VOICE_IDS)


def expected() -> str:
    """What to write for a voice, in an error message."""
    return "a Kokoro voice id such as af_heart or bm_george" + (f", or a Kairos voice: {names()}" if enabled() else "")


def note() -> str:
    """One line for the model while the Kairos voices can narrate, else nothing."""
    return f"\nThe narrator can also be a Kairos voice (narration.voice): {names()}." if ready()[0] else ""


def catalog() -> dict:
    """The voices to choose from: {kairos: [{id, name, kind}], kokoro: [{id, name}], ready, reason}."""
    from core import kokoro_voice, pocket_voice
    ok, reason = ready()
    return {"kairos": pocket_voice.VOICES if enabled() else [], "ready": ok, "reason": reason,
            "kokoro": [{"id": v["id"], "name": v.get("name") or v["id"]} for v in kokoro_voice.voices()]}


def synthesize(text: str, voice: str, speed: float = 1.) -> bytes:
    """One sentence in a Kairos voice as 24 kHz mono PCM16. Blocking; the same call shape as kokoro_voice.synthesize."""
    from core import pocket_voice
    audio = pocket_voice.say(text, voice)
    return audio if speed == 1 else _tempo(audio, float(speed))


def _tempo(audio: bytes, speed: float) -> bytes:
    import subprocess
    from core import ffmpeg_tools
    exe = ffmpeg_tools.find()
    if not exe:
        raise RuntimeError(ffmpeg_tools.MISSING)
    raw = ["-f", "s16le", "-ar", "24000", "-ac", "1"]
    result = subprocess.run([exe, "-v", "error", *raw, "-i", "pipe:0", "-af", f"atempo={max(.5, min(2., speed)):.4f}", *raw, "pipe:1"],
                            input=audio, capture_output=True, timeout=120, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    if result.returncode:
        raise RuntimeError("FFmpeg could not change the voice's speed: " + result.stderr.decode("utf-8", "replace")[-300:])
    return result.stdout
