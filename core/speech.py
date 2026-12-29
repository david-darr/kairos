"""Local speech-to-text for chat dictation and Open Mic (David's ask 2026-09-15).

Everything runs on this machine. Audio is never uploaded to a transcription
service, which is the same promise the Office previews make and the reason
this exists at all rather than calling a provider's API.

Why pywhispercpp rather than faster-whisper
-------------------------------------------
Measured before choosing, not assumed. faster-whisper pulls ctranslate2,
onnxruntime, tokenizers and av, which together added **206 MB** to the
bundled runtime (432 MB to 638 MB) - roughly +100 MB compressed onto a 225 MB
installer, paid by everyone including people who never speak to it.
pywhispercpp is a **1.3 MB** wheel wrapping whisper.cpp, and it reads the same
ggml `.bin` models The Bridge's whisper.cpp server already uses on this
machine. Verified working before committing to it: model loads in ~0.4s and a
2-second clip transcribes in ~1.9s.

The engine ships; the model does not. A model is downloaded on first use with
real progress, the same pattern core/llamacpp_engine.py already uses for GGUF
files, so the installer does not grow by half a gigabyte for an optional
feature.

Audio arrives as 16 kHz mono WAV
--------------------------------
Dictation uses browser decoding and resampling (static/js/voiceInput.js).
Native calls capture 16 kHz PCM directly with an AudioWorklet and rolling
pre-roll (static/js/callRecorder.js). Both keep a decoder out of the backend - no
ffmpeg, no av - and works identically in the desktop shell and a phone
browser, since Chromium already has the codecs.
"""
import asyncio
import io
import logging
import os
import re
import threading
import time
import wave

import httpx

from core import engine_idle
from core.constants import DATA_DIR

logger = logging.getLogger(__name__)

SPEECH_DIR = os.path.join(DATA_DIR, "speech_models")

# whisper.cpp's own published ggml weights. English-only variants: dictation
# into a chat box is overwhelmingly English here, and the .en models are both
# smaller and more accurate than the multilingual ones at the same size.
CATALOG = [
    {"name": "tiny.en", "label": "Tiny", "size_mb": 75,
     "description": "Fastest, roughest. Fine for short commands.",
     "url": "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.en.bin"},
    {"name": "base.en", "label": "Base", "size_mb": 142,
     "description": "A good balance for dictation.",
     "url": "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin"},
    {"name": "small.en", "label": "Small", "size_mb": 466,
     "description": "Most accurate, noticeably slower on CPU.",
     "url": "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin"},
]
DEFAULT_MODEL = "base.en"
# A call waits for the words of every turn, so it takes the best model here that keeps up: on a graphics card the most accurate
# one, on the processor Base unless this computer was measured too slow for it (scripts/bench_call_hearing.py: Base gets fewer
# words wrong than Tiny; Small on a processor takes seconds).
CALL_ORDER = {"cuda": ("small.en", "base.en", "tiny.en"), "cpu": ("base.en", "tiny.en", "small.en")}
KEEPS_UP_MS = 1500        # for a sentence of three seconds
MEASURE_AGAIN = 7 * 86400

# Bounded so a malformed or hostile upload cannot pin memory. Sixty seconds of
# 16 kHz mono 16-bit audio is ~1.9 MB; this leaves generous headroom while
# still refusing anything absurd.
MAX_AUDIO_BYTES = 25 * 1024 * 1024
MAX_AUDIO_SECONDS = 300

_download_progress: dict[str, dict] = {}
# Loading a model costs ~0.4s and a few hundred MB of compute buffers, so the
# instance is kept for the life of the process rather than rebuilt per
# utterance - which would make Open Mic unusable.
_model = None
_model_name: str | None = None

# The in-process whisper instance is not re-entrant, so everything that touches it (and registers or swaps the engine)
# serializes on this one lock. The routes share it. The CUDA whisper-server child is a separate process that answers
# requests concurrently, so a call that is already on the GPU does NOT take it (see transcribe_call).
ENGINE_LOCK = threading.Lock()
USE = engine_idle.Use()


class SpeechUnavailable(Exception):
    """Raised with a message intended to be shown to the user as-is."""


def model_path(name: str) -> str:
    return os.path.join(SPEECH_DIR, f"ggml-{name}.bin")


def list_models() -> list[dict]:
    """The catalog, annotated with what is actually on disk."""
    return [{**entry, "downloaded": os.path.isfile(model_path(entry["name"]))} for entry in CATALOG]


def installed_model() -> str | None:
    """The model that will be used, or None if nothing is downloaded yet.
    Prefers the default, then falls back to whatever the user does have, so a
    machine with only tiny.en still works rather than reporting nothing."""
    if os.path.isfile(model_path(DEFAULT_MODEL)):
        return DEFAULT_MODEL
    for entry in CATALOG:
        if os.path.isfile(model_path(entry["name"])):
            return entry["name"]
    return None


def _speed_file() -> str:
    return os.path.join(DATA_DIR, "speech_speed.json")


def _too_slow(name: str) -> bool:
    from core.atomic_io import read_json
    found = read_json(_speed_file(), {})
    entry = found.get(name) if isinstance(found, dict) else None
    return isinstance(entry, dict) and time.time() - float(entry.get("at") or 0) < MEASURE_AGAIN and float(entry.get("ms") or 0) > KEEPS_UP_MS


def _measure(name: str) -> None:
    """Time the loaded model once a week, best of two, for the next call's choice. Runs under ENGINE_LOCK. Never raises."""
    import numpy as np
    from core.atomic_io import read_json, write_json_atomic
    if _model is None or _model_name != name:
        return
    try:
        found = read_json(_speed_file(), {})
        found = found if isinstance(found, dict) else {}
        if time.time() - float((found.get(name) or {}).get("at") or 0) < MEASURE_AGAIN:
            return
        sound, took = np.random.default_rng(1).normal(0, .001, 48000).astype(np.float32), []
        for _ in range(2):
            began = time.perf_counter()
            _listen(_model, sound)
            took.append((time.perf_counter() - began) * 1000)
        write_json_atomic(_speed_file(), {**found, name: {"ms": round(min(took)), "at": time.time()}})
        logger.info("speech: %s takes %d ms for a sentence on this computer", name, min(took))
    except Exception:
        logger.exception("speech: the speed check failed")


def call_model() -> str:
    """The model a call uses unless the person chose one: the best that is here and keeps up, else the one to download."""
    from core import speech_acceleration
    order = CALL_ORDER["cuda" if speech_acceleration.status().get("configured") else "cpu"]
    here = [name for name in order if os.path.isfile(model_path(name))]
    if not here:
        return order[0]
    fast = [name for name in here if name != "base.en" or order[0] != "base.en" or not _too_slow(name)]
    return (fast or here)[0]


def engine_available() -> bool:
    """Whether the binding imports at all. Separate from whether a model is
    present, because the two fail for different reasons and the UI should say
    which."""
    # Not gated on core/vc_runtime: pywhispercpp's wheel carries its own renamed copy of msvcp140 (checked in the
    # 2.3.0-beta.2 runtime), so dictation works on a PC without the Microsoft Visual C++ runtime.
    try:
        import pywhispercpp.model  # noqa: F401
        return True
    except Exception as e:
        logger.info("speech: pywhispercpp unavailable (%s)", e)
        return False


def status() -> dict:
    from core import host_features, speech_acceleration, speech_optional, turn_detect, vc_runtime
    return {
        # Windows without the Microsoft Visual C++ runtime: Settings > Models and voice > Speech and voice shows one line saying to install it.
        "vc_runtime": vc_runtime.status(),
        # Optional ONNX downloads (Smart Turn, Kokoro): honest per-item state, nothing auto-downloads.
        "optional": speech_optional.status(),
        "turn_detect": turn_detect.status(),
        "engine_available": engine_available(),
        "active_model": installed_model(),
        "models": list_models(),
        "call_model": call_model(),
        "acceleration": speech_acceleration.status(),
        # The page says when a recording starts, so the model is not given back in the middle of it (core/engine_idle.py).
        **({"idle_release": True} if host_features.enabled("speech_idle_release") else {}),
    }


def get_download_progress(name: str) -> dict:
    return _download_progress.get(name, {"status": "not_started"})


def start_download(name: str) -> None:
    entry = next((c for c in CATALOG if c["name"] == name), None)
    if entry is None:
        raise ValueError(f"unknown speech model: {name}")
    if _download_progress.get(name, {}).get("status") == "downloading":
        return
    _download_progress[name] = {"status": "downloading", "completed": 0, "total": 0, "done": False, "error": None}
    _stop_requested.discard(name)
    task = asyncio.create_task(_run_download(name, entry["url"]))
    _downloads.add(task); task.add_done_callback(_downloads.discard)   # held: an unheld task can be collected mid-download


_stop_requested: set[str] = set()
_downloads: set = set()


def stop_download(name: str) -> bool:
    """Stop a running download and keep what has arrived (the call setup card's "Stop download", 2.4.0).

    The bytes stay in the .part file; the next start_download asks the server for the rest (an HTTP range) and
    starts over only if the server will not give one. Returns whether a download was running.
    """
    if _download_progress.get(name, {}).get("status") != "downloading":
        return False
    _stop_requested.add(name)
    return True


async def _run_download(name: str, url: str) -> None:
    os.makedirs(SPEECH_DIR, exist_ok=True)
    target = model_path(name)
    # Downloaded to .part and renamed only on success, so an interrupted
    # download can never be mistaken for a usable model on the next launch.
    tmp_path = target + ".part"
    try:
        # A .part file is only ever left by stop_download (a failure removes it): carry on from where it stopped.
        try:
            kept = os.path.getsize(tmp_path)
        except OSError:
            kept = 0
        async with httpx.AsyncClient(timeout=None, follow_redirects=True) as client:
            async with client.stream("GET", url, headers={"Range": f"bytes={kept}-"} if kept else None) as resp:
                resp.raise_for_status()
                resumed = bool(kept) and resp.status_code == 206
                completed = kept if resumed else 0
                length = int(resp.headers.get("content-length", 0))
                _download_progress[name]["total"] = completed + length if length else 0
                _download_progress[name]["completed"] = completed
                with open(tmp_path, "ab" if resumed else "wb") as handle:
                    async for chunk in resp.aiter_bytes(1024 * 256):
                        if name in _stop_requested:
                            break
                        handle.write(chunk)
                        completed += len(chunk)
                        _download_progress[name]["completed"] = completed
        if name in _stop_requested:
            _stop_requested.discard(name)
            _download_progress[name].update(status="stopped", stopped=True)
            logger.info("speech: download of %s stopped at %s bytes", name, completed)
            return
        os.replace(tmp_path, target)
        _download_progress[name].update(status="done", done=True)
        logger.info("speech: downloaded %s", name)
    except Exception as e:
        logger.exception("speech: download failed for %s", name)
        _download_progress[name].update(status="error", done=True, error=str(e)[:300])
        try:
            os.remove(tmp_path)
        except OSError:
            pass


def selected_model(name: str | None = None) -> str:
    if name is None:
        name = installed_model()
    if name is None:
        raise SpeechUnavailable("No speech model is downloaded yet. Add one in Settings.")
    if name not in {entry['name'] for entry in CATALOG}:
        raise SpeechUnavailable("Choose an offered speech model.")
    if not os.path.isfile(model_path(name)):
        raise SpeechUnavailable("Download the selected speech model before starting the call.")
    return name


@USE
def prepare(name: str | None = None) -> str:
    if not engine_available():
        raise SpeechUnavailable("Speech recognition is not available in this build.")
    name = selected_model(name)
    _load(name)
    return name


@USE
def prepare_call(name: str, backend: str = 'auto') -> dict:
    from core import speech_acceleration
    name = selected_model(name)
    reason = None
    if backend == 'auto' and speech_acceleration.status()['configured']:
        try:
            speech_acceleration.prepare(model_path(name))
            return {'model': name, 'engine': 'cuda', 'fallback': None}
        except ValueError as error:
            reason = str(error)
    prepare(name)
    _measure(name)
    return {'model': name, 'engine': 'cpu', 'fallback': reason}


def _clean(text: str) -> str:
    # Match Voice-line's non-speech marker filtering on either engine.
    return ' '.join(re.sub(r'\[[^\]]*\]', '', text).split())


def _with_names(text: str, segments: list[dict], hear) -> tuple[str, list[dict]]:
    """Names of this account that the plain transcript only nearly has (core/speech_hints.py). `hear(prompt)` listens again;
    None from it, or any fault, leaves the plain transcript as it is."""
    from core import speech_hints
    try:
        known = speech_hints.names()
        if not speech_hints.suspects(text, known):
            return text, segments
        second = hear(speech_hints.prompt(known))
        if not second:
            return text, segments
        second = _clean(second)
        whole = speech_hints.settle(text, second, known)
        if whole != text and segments:
            segments = [{**part, 'text': speech_hints.settle_part(part['text'], text, second, known)} for part in segments]
        return whole, segments
    except Exception:
        logger.exception("speech: names could not be checked")
        return text, segments


def _clean_segments(segments: list[dict]) -> list[dict]:
    cleaned = [{'text': _clean(segment['text']), 'start_ms': segment['start_ms'], 'end_ms': segment['end_ms']} for segment in segments]
    return [segment for segment in cleaned if segment['text']]


@USE
def transcribe_call(audio: bytes, name: str, backend: str = 'auto', segments: bool = False, blocking: bool = True) -> dict:
    """One call-quality transcription.

    The lock rule: the CUDA server is a separate process serving requests concurrently, so a request that goes to it
    holds no lock (a rolling partial and the final pass overlap instead of queueing). Only the in-process CPU engine
    and engine start-up/switching take ENGINE_LOCK. `blocking=False` is for disposable rolling partials: when the CPU
    engine is busy they return {'busy': True} at once rather than queue behind (and then delay) a real utterance.
    `segments=True` adds timed segments (end_ms relative to the start of the audio) for the rolling transcript.
    """
    from core import speech_acceleration
    if not audio or len(audio) > MAX_AUDIO_BYTES:
        raise SpeechUnavailable('No audio was recorded.' if not audio else 'That recording is too large to transcribe.')
    waited = 0.0
    def locked(work):
        nonlocal waited
        began = time.perf_counter()
        if not ENGINE_LOCK.acquire(blocking=blocking):
            return None
        waited += time.perf_counter() - began
        try:
            return work()
        finally:
            ENGINE_LOCK.release()
    def finish(text, info, parts=None, again=None):
        text, parts = _clean(text), _clean_segments(parts or []) if segments else []
        if text and again:
            text, parts = _with_names(text, parts, again)
        result = {'text': text, **info, 'queue_ms': round(waited * 1000)}
        if segments:
            result['segments'] = parts
        return result
    if len(_wav_to_float32(audio)) < 3200:
        info = locked(lambda: prepare_call(name, backend))
        return {'text': '', 'busy': True} if info is None else finish('', info)
    path = model_path(selected_model(name))
    if backend == 'auto' and speech_acceleration.is_ready(path):
        info = {'model': name, 'engine': 'cuda', 'fallback': None}
    else:
        info = locked(lambda: prepare_call(name, backend))
        if info is None:
            return {'text': '', 'busy': True}
    if info['engine'] == 'cuda':
        try:
            text, parts = speech_acceleration.transcribe_segments(audio, path, timed=segments)
            return finish(text, info, parts, lambda prompt: speech_acceleration.transcribe_segments(audio, path, timed=False, prompt=prompt)[0])
        except ValueError as error:
            info = {'model': name, 'engine': 'cpu', 'fallback': str(error)}
    outcome = locked(lambda: transcribe_segments(audio, name))
    if outcome is None:
        return {'text': '', 'busy': True}
    # A rolling partial on the processor is not heard twice: it would hold up the final words.
    again = (lambda prompt: (locked(lambda: transcribe_segments(audio, name, prompt)) or ("",))[0]) if blocking else None
    return finish(outcome[0], info, outcome[1], again)


def idle() -> bool:
    from core import speech_acceleration
    return (_model is not None or speech_acceleration.loaded()) and USE.idle()


def release_idle() -> bool:
    """Give the model back when nobody has used it lately (core/engine_idle.py), and end the graphics card helper, which
    holds another copy. Its files stay verified, so it is back in under a second."""
    from core import speech_acceleration

    def drop():
        global _model, _model_name
        _model = _model_name = None
        speech_acceleration.stop()
    return (_model is not None or speech_acceleration.loaded()) and USE.release(drop, ENGINE_LOCK)


def _load(name: str):
    global _model, _model_name, _prompt
    USE.touch()
    if _model is not None and _model_name == name:
        return _model
    from pywhispercpp.model import Model
    # redirect_whispercpp_logs_to=None silences whisper.cpp's very chatty
    # init output, which otherwise floods the backend log on every load.
    _model = Model(model_path(name), redirect_whispercpp_logs_to=None, print_progress=False,
                   language='en', no_context=True)
    _model_name, _prompt = name, ""
    return _model


_prompt = ""


def _listen(model, samples, prompt: str = ""):
    """The engine keeps the last prompt it was given, so an empty one is said too after another."""
    global _prompt
    if prompt == _prompt:
        return model.transcribe(samples)
    _prompt = prompt
    return model.transcribe(samples, initial_prompt=prompt)


def _wav_to_float32(audio: bytes):
    """16 kHz mono float32, or a message explaining what is wrong with it.

    Deliberately strict about the shape rather than resampling here: the
    browser already produced exactly this format, so anything else means a
    caller bug worth surfacing, not something to paper over.
    """
    import numpy as np

    try:
        with wave.open(io.BytesIO(audio), "rb") as handle:
            channels = handle.getnchannels()
            width = handle.getsampwidth()
            rate = handle.getframerate()
            frames = handle.getnframes()
            if width != 2:
                raise SpeechUnavailable("Audio must be 16-bit.")
            if frames / max(rate, 1) > MAX_AUDIO_SECONDS:
                raise SpeechUnavailable("That recording is too long to transcribe.")
            raw = handle.readframes(frames)
    except (wave.Error, EOFError, ValueError):
        # EOFError, not just wave.Error: a truncated upload fails partway
        # through the fmt chunk and raises EOFError, which would otherwise
        # escape as a 500 instead of a message the user can act on. Found by
        # feeding the parser a deliberately cut-off WAV.
        raise SpeechUnavailable("That audio could not be read.")

    samples = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    if channels > 1:
        samples = samples.reshape(-1, channels).mean(axis=1)
    if rate != 16000:
        # Linear resample. Only a fallback: the browser sends 16 kHz already,
        # and this exists so an odd client does not simply fail.
        target_len = int(len(samples) * 16000 / rate)
        if target_len <= 0:
            raise SpeechUnavailable("That recording was too short.")
        samples = np.interp(
            np.linspace(0, len(samples), target_len, endpoint=False),
            np.arange(len(samples)), samples,
        ).astype(np.float32)
    return samples


@USE
def transcribe_segments(audio: bytes, model_name: str | None = None, prompt: str = "") -> tuple[str, list[dict]]:
    """Like transcribe(), also returning the timed segments ({text, start_ms, end_ms}) whisper cut the audio into.
    Callers serialize on ENGINE_LOCK (the cached instance is shared)."""
    if not audio:
        raise SpeechUnavailable("No audio was recorded.")
    if len(audio) > MAX_AUDIO_BYTES:
        raise SpeechUnavailable("That recording is too large to transcribe.")
    if not engine_available():
        raise SpeechUnavailable("Speech recognition is not available in this build.")
    name = selected_model(model_name)

    samples = _wav_to_float32(audio)
    # Under ~0.2s is almost always a mis-click rather than speech, and
    # whisper reports [BLANK_AUDIO] for it, which reads as a bug to a user.
    if len(samples) < 3200:
        return "", []
    try:
        raw = _listen(_load(name), samples, prompt)
    except Exception as e:
        logger.exception("speech: transcription failed")
        raise SpeechUnavailable("That recording could not be transcribed.") from e
    parts = [{"text": segment.text.strip(), "start_ms": int(getattr(segment, "t0", 0)) * 10, "end_ms": int(getattr(segment, "t1", 0)) * 10} for segment in raw]
    text = " ".join(part["text"] for part in parts).strip()
    # whisper.cpp emits these bracketed markers for silence and noise. They
    # are not speech, and inserting them into someone's chat box would be
    # worse than returning nothing.
    for marker in ("[BLANK_AUDIO]", "(blank_audio)", "[ Silence ]", "[SILENCE]"):
        text = text.replace(marker, "")
        for part in parts:
            part["text"] = part["text"].replace(marker, "").strip()
    return " ".join(text.split()), [part for part in parts if part["text"]]


def transcribe(audio: bytes, model_name: str | None = None) -> str:
    """Transcribe 16 kHz mono WAV bytes. Raises SpeechUnavailable with a
    user-facing message when it cannot."""
    return transcribe_segments(audio, model_name)[0]
