"""Pocket: the standard voice of Kairos Voice on any computer (host feature `pocket_voice`; David, 2026-12-22).

Eight voices he chose, Eve first. core/pocket_engine.py makes the sound on one processor thread and hands it out while it
is being made, so the first word comes after about a tenth of a second where Kokoro renders the whole sentence first.
It plugs into core/call_voices.py as protocol "pocket". Kokoro stays: it speaks when Pocket is off, not downloaded, too
slow here or fails before any sound, and its voices stay choosable, so a bot with a Kokoro voice keeps it.

Will it keep up? A call start (and the end of the download) times one sentence. A computer that needs more than
TOO_SLOW seconds of work for a second of speech would stutter, so Pocket steps aside there and `ready()` says why. The
result is kept for this computer and measured again after a week, since a computer can be busy once.
"""
import asyncio
import logging
import os
import threading
import time

from core import engine_idle, speech_optional
from core.atomic_io import read_json, write_json_atomic

logger = logging.getLogger(__name__)

NAME = "pocket"
URL = "pocket://local"
SAMPLE_RATE = 24000
MAX_TEXT = 1600
# Voice credits are in THIRD_PARTY_NOTICES.md.
VOICES = [{"id": "eve", "name": "Eve", "kind": "Woman"}, {"id": "azelma", "name": "Azelma", "kind": "Woman"},
          {"id": "anna", "name": "Anna", "kind": "Woman"}, {"id": "jane", "name": "Jane", "kind": "Woman"},
          {"id": "george", "name": "George", "kind": "Man"}, {"id": "michael", "name": "Michael", "kind": "Man"},
          {"id": "stuart", "name": "Stuart", "kind": "Man"}, {"id": "javert", "name": "Javert", "kind": "Man"}]
VOICE_IDS = tuple(v["id"] for v in VOICES)
DEFAULT_VOICE = "eve"
PREVIEW_TEXT = "Hello, this is how I sound. Your first meeting is at ten, and nothing else needs you yet."

TOO_SLOW = 0.8                      # seconds of work for a second of speech; the rest is room for the call's other work
CHECK_AGAIN = 7 * 86400
SPEED_FILE = "pocket-speed.json"

# A test supplies a fake engine: called with the file paths, needs stream(text, voice, stopped) -> float32 pieces.
ENGINE_FACTORY = None

USE = engine_idle.Use()
_lock = threading.Lock()
_engine = None
_speed: dict | None = None          # {"work": seconds per second of speech, "at": when}
_new_speed: dict | None = None      # timed during a call: counts once no call is running (see speed)
_spoken = 0                         # sentences asked for, so a timing that ran beside one is thrown away
# Whether a call is running; services/agent_calls.py answers. A call keeps the voice it began with.
IN_CALL = lambda: False  # noqa: E731


class PocketUnavailable(Exception):
    """Message is meant to be shown to the user as-is."""


def enabled() -> bool:
    from core import host_features
    return host_features.enabled("pocket_voice")


def reset() -> None:
    global _engine, _speed, _new_speed
    with _lock:
        _engine, _speed, _new_speed = None, None, None


def idle() -> bool:
    return _engine is not None and USE.idle()


def release_idle() -> bool:
    """Give the model back when nobody has used it lately (core/engine_idle.py). This computer's speed stays known."""
    def drop():
        global _engine
        _engine = None
    return _engine is not None and USE.release(drop, _lock)


def _speed_path() -> str:
    return os.path.join(speech_optional.OPTIONAL_DIR, SPEED_FILE)


def speed() -> dict:
    """The speed that counts now. A result from during a call waits until no call is running, so the engine never changes
    under a page that already chose one of these voices."""
    global _speed, _new_speed
    if _new_speed is not None and not IN_CALL():
        _speed, _new_speed = _new_speed, None
    if _speed is None:
        raw = read_json(_speed_path(), {})
        ok = isinstance(raw, dict) and isinstance(raw.get("work"), (int, float)) and isinstance(raw.get("at"), (int, float))
        _speed = raw if ok else {}
    return _speed


def too_slow() -> bool:
    return speed().get("work", 0) > TOO_SLOW


def installed() -> tuple[bool, str | None]:
    """The voices' files and runtime are here (speed is the call's question, see ready)."""
    if ENGINE_FACTORY is None:
        missing = speech_optional.missing_runtime(NAME)
        if missing:
            return False, speech_optional.runtime_message(missing)
    if not speech_optional.downloaded(NAME):
        return False, "The Kairos voices are not downloaded"
    return True, None


def can_speak() -> tuple[bool, str | None]:
    """On and here, fast enough or not: a sentence that asks for one of these voices by name is better slow than missing."""
    return installed() if enabled() else (False, "Pocket is off")


def ready() -> tuple[bool, str | None]:
    """Whether a new call or reader should choose these voices."""
    ok, reason = can_speak()
    if not ok:
        return False, reason
    if too_slow():
        return False, "This computer is too slow for the Kairos voices"
    return True, None


def offer() -> dict | None:
    """What a call may offer to download once: these voices, when only their files are missing. Nothing is downloaded by itself."""
    item = speech_optional.entry(NAME)
    if not enabled() or speech_optional.downloaded(NAME) or speech_optional.missing_runtime(NAME) or too_slow() or not speech_optional.is_pinned(item):
        return None
    return {"name": NAME, "size_mb": sum(f["size_mb"] for f in item["files"])}


def _get_engine():
    global _engine
    with _lock:
        USE.touch()
        if _engine is None:
            paths = [speech_optional.path_of(NAME, i) for i in range(len(speech_optional.entry(NAME)["files"]))]
            if ENGINE_FACTORY is not None:
                _engine = ENGINE_FACTORY(*paths)
            else:
                from core.pocket_engine import PocketEngine
                _engine = PocketEngine(*paths)
        return _engine


def voice_for(requested: str | None) -> str:
    """The voice asked for, else the account's standard one."""
    if requested in VOICE_IDS:
        return requested
    from core import call_voices
    return call_voices.stored().get("pocket_voice") or DEFAULT_VOICE


def catalog(first: str | None = None) -> list[dict]:
    """The eight voices, `first` leading, because "no voice chosen" means the first one everywhere."""
    first = first if first in VOICE_IDS else DEFAULT_VOICE
    return sorted(({"id": v["id"], "name": v["name"]} for v in VOICES), key=lambda v: v["id"] != first)


def measure(force: bool = False) -> float | None:
    """Time one sentence, best of two, and keep the answer. None when a recent answer still holds, or when something was
    spoken meanwhile (two at once say nothing about one): then the next call times it."""
    if not force and time.time() - (_new_speed or speed()).get("at", 0) < CHECK_AGAIN:
        return None
    with USE:
        return _time_it()


def _time_it() -> float | None:
    global _new_speed
    engine, spoken = _get_engine(), _spoken
    for _ in engine.stream("Okay.", DEFAULT_VOICE):           # the first run also pays for setting up
        pass
    best = None
    for _ in range(2):
        began, samples = time.perf_counter(), 0
        for piece in engine.stream("The first one starts at nine.", DEFAULT_VOICE):
            samples += len(piece)
        if samples:
            work = (time.perf_counter() - began) * SAMPLE_RATE / samples
            best = work if best is None else min(best, work)
    if best is None:
        raise PocketUnavailable("The Kairos voices made no sound.")
    if _spoken != spoken:
        return None
    _new_speed = found = {"work": round(best, 3), "at": time.time()}
    try:
        write_json_atomic(_speed_path(), found)
    except OSError:
        logger.warning("pocket: the speed check could not be saved")
    logger.info("pocket: %.2f s of work for a second of speech", best)
    return best


def warm() -> bool:
    """Load the model and say one short word, so a call's first sentence does not pay for it. Never raises; False when
    Pocket will not speak here."""
    if not ready()[0]:
        return False
    try:
        with USE:
            for _ in _get_engine().stream("Okay.", voice_for(None)):
                pass
        return True
    except Exception:
        logger.exception("pocket: warm-up failed")
        return False


def check_speed() -> None:
    """Time this computer when that is due: after a download, or once a call's speech model has loaded (beside that load
    every computer looks slow). Never raises."""
    if not can_speak()[0]:
        return
    try:
        measure()
    except Exception:
        logger.exception("pocket: the speed check failed")


async def stream(text: str, voice: str | None = None, tail: float | None = None):
    """One sentence as {'sample_rate'} then {'audio'} items (PCM16), as it is made. Raises PocketUnavailable before any
    sound when it cannot speak. `tail`: seconds of quiet left after it. Closing this stops the work at the next frame."""
    global _spoken
    ok, reason = can_speak()
    if not ok:
        raise PocketUnavailable(reason)
    if not text or not text.strip() or len(text) > MAX_TEXT:
        raise PocketUnavailable("That text cannot be spoken.")
    from core.hd_voice import EdgeTrim, speakable
    wanted, said_as = voice_for(voice), speakable(text)
    _spoken += 1
    loop, queue, stop = asyncio.get_running_loop(), asyncio.Queue(), threading.Event()

    def hand(item):
        try:
            loop.call_soon_threadsafe(queue.put_nowait, item)
        except RuntimeError:                                   # the loop is gone: nobody is listening
            stop.set()

    def work():
        import numpy as np
        try:
            with USE:
                for piece in _get_engine().stream(said_as, wanted, stop.is_set):
                    if stop.is_set():
                        return
                    hand((np.clip(np.asarray(piece, dtype=np.float32), -1.0, 1.0) * 32767.0).astype("<i2").tobytes())
            hand(None)
        except Exception as error:  # noqa: BLE001 - raised to the reader below
            hand(error)

    trim, said = EdgeTrim(), False
    if tail is not None:
        trim.TAIL = tail
    threading.Thread(target=work, daemon=True, name="pocket-voice").start()
    try:
        while True:
            item = await queue.get()
            if isinstance(item, Exception):
                logger.error("pocket: synthesis failed", exc_info=item)
                raise PocketUnavailable("The Kairos voice could not speak.") from item
            out = trim.finish() if item is None else trim.feed(item)
            if out:
                if not said:
                    yield {"sample_rate": SAMPLE_RATE}
                    said = True
                yield {"audio": out}
            if item is None:
                break
        if not said:
            raise PocketUnavailable("The Kairos voice made no sound.")
    finally:
        stop.set()


def say(text: str, voice: str) -> bytes:
    """One sentence as PCM16, made ahead of time (a video's narration, core/narrator_voices.py). Blocking."""
    if voice not in VOICE_IDS or not text or not text.strip() or len(text) > MAX_TEXT:
        raise PocketUnavailable("That text cannot be spoken.")
    import numpy as np
    from core.hd_voice import EdgeTrim, speakable
    global _spoken
    _spoken += 1
    trim, out = EdgeTrim(), bytearray()
    try:
        with USE:
            for piece in _get_engine().stream(speakable(text), voice, lambda: False):
                out += trim.feed((np.clip(np.asarray(piece, dtype=np.float32), -1.0, 1.0) * 32767.0).astype("<i2").tobytes())
    except Exception as error:
        logger.exception("pocket: synthesis failed")
        raise PocketUnavailable("The Kairos voice could not speak.") from error
    out += trim.finish()
    if not out:
        raise PocketUnavailable("The Kairos voice made no sound.")
    return bytes(out)


async def preview(voice: str) -> bytes:
    """A short WAV of `voice` for the Settings picker."""
    import io
    import wave
    data = bytearray()
    async for item in stream(PREVIEW_TEXT, voice):
        data += item.get("audio", b"")
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(SAMPLE_RATE)
        handle.writeframes(bytes(data))
    return buffer.getvalue()
