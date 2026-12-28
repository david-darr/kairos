"""Speech engines give their memory back after ten minutes unused (host feature `speech_idle_release`).

The scheduler tick calls `tick()`. Each engine says whether it is loaded and unused (core/engine_idle.py); this module
knows what else may need it in a moment: a call of any kind, Open Mic, a narration. Dictation and reading aloud use the
engine itself: a recording says when it starts (POST /api/speech/listening), and sentences follow each other far inside
ten minutes. Reserved memory given back, measured 2026-12-24: Kokoro 410 to 650 MB, Whisper 750 MB (Base) to 1.1 GB
(Small), its graphics card helper 2.1 GB and 1 GB of the card, the Kairos voices 400 MB. Smart Turn would give back
40 MB, so it stays.
"""
import asyncio
import logging
import time

from core import accounts, engine_idle, host_features

logger = logging.getLogger(__name__)

FEATURE = "speech_idle_release"


def enabled() -> bool:
    return host_features.enabled(FEATURE)


def _engines() -> dict:
    from core import kokoro_voice, pocket_voice, speech, video_align
    return {"Kokoro": kokoro_voice, "Whisper": speech, "the captions' Whisper": video_align, "the Kairos voices": pocket_voice}


def _call() -> bool:
    from services import agent_calls, discord_voice, outbound_calls
    if any(not call.get("ended") for call in list(agent_calls._calls.values())) or discord_voice._sessions or outbound_calls._live:
        return True
    ringing = time.time() - outbound_calls.RING_TIMEOUT_SECONDS
    for account in accounts.all_accounts():
        with accounts.as_account(account):
            if any(call.get("status") == outbound_calls.DIALING and call.get("created_at", 0) >= ringing
                   for call in outbound_calls._load(account)["calls"]):
                return True
    return False


def _open_mic() -> bool:
    from core import session_manager_store as store
    for account, session_id in engine_idle.open_mics():
        with accounts.as_account(account):
            if store.session_exists(session_id):
                return True
            engine_idle.open_mic(session_id, False)      # deleted with Open Mic on
    return False


def in_use() -> bool:
    return engine_idle.held() or _call() or _open_mic()


async def tick() -> None:
    if not enabled():
        return
    due = {name: engine for name, engine in _engines().items() if engine.idle()}
    if not due or in_use():
        return
    for name, engine in due.items():
        # Off the loop: the graphics card helper is a process to end, and an engine's threads stop with it.
        if await asyncio.to_thread(engine.release_idle):
            logger.info("speech: %s unused for ten minutes, its memory is given back", name)
