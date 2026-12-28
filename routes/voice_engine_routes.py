"""Settings > Models and voice > Speech and voice > Voice: the one Voice choice that every speaker follows (core/call_voices.py), and the setup each
choice needs. Kairos Voice needs nothing. GPT-Live needs an OpenAI key (one step here, core/openai_key.py). ElevenLabs
needs its key (sealed per account, core/voice_keys.py, never returned). Under More options an admin can connect a
Voicebox or another voice server on this computer (they reach host-only services, like the other local voice servers).

Kairos Voice's quality: Standard (Kokoro) or HD (Qwen3-TTS on an NVIDIA card, core/hd_voice.py). HD is offered only
where the card can run it; an admin installs it (it writes several gigabytes into the shared data folder), anyone
picks it and its voice for their own account.

"Check" validates without rendering speech: for ElevenLabs a voices request (free) and the plan's characters left; for
Voicebox its /health and voice list; for OpenAI its model list.
"""
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field

from core import call_voices, elevenlabs_voice, hd_voice, openai_key, voice_keys, voicebox_voice
from core.auth import auth_manager
from core.middleware import require_admin, require_user

router = APIRouter(prefix="/api/voice-engines", tags=["voice engines"])

GPT_LIVE_PRICE = 0.05          # dollars a minute, billed per second (OpenAI's model page, read 2026-11-09)


def _gpt_live() -> Optional[dict]:
    from services import realtime_session
    return next((c for c in realtime_session.choices() if c.get("provider") == "openai_live"), None)


def _state() -> dict:
    from core import kokoro_voice, pocket_voice
    saved = call_voices.stored()
    ready, reason = kokoro_voice.ready()
    live = _gpt_live()
    return {"choice": saved["choice"], "notice": saved["notice"], "quality": saved["quality"],
            "hd_voice": saved["hd_voice"] or hd_voice.DEFAULT_VOICE, "hd": hd_voice.status(),
            "kairos": {"kokoro_ready": ready, "kokoro_reason": reason or "", **({"pocket": _pocket(saved)} if pocket_voice.enabled() else {})},
            "gpt_live": {"available": bool(live), "endpoint_id": (live or {}).get("id"), "price_per_minute": GPT_LIVE_PRICE,
                         "key_page": openai_key.KEY_PAGE, "verified": False},
            "elevenlabs": {"has_key": voice_keys.has("elevenlabs"), "key_page": elevenlabs_voice.KEY_PAGE,
                           "models": list(elevenlabs_voice.MODELS), "price_per_1k": elevenlabs_voice.PRICE_PER_1K, "verified": False},
            "voicebox": {"url": saved["voicebox_url"] or voicebox_voice.DEFAULT_URL, "repo": voicebox_voice.REPO, "verified": False},
            "compatible": {"url": saved["compatible_url"], "voices": saved["compatible_voices"]}}


def _pocket(saved: dict) -> dict:
    """The eight Kairos voices (host feature pocket_voice), named only while it is on."""
    from core import pocket_voice
    ok, reason = pocket_voice.ready()
    return {"ready": ok, "reason": reason or "", "voice": saved["pocket_voice"] or pocket_voice.DEFAULT_VOICE, "voices": pocket_voice.VOICES}


class Key(BaseModel):
    api_key: Optional[str] = Field(default=None, max_length=400)


class Address(BaseModel):
    url: str = Field(default="", max_length=300)


class Compatible(Address):
    voices: str = Field(default="", max_length=2000)    # typed voice names, comma separated


class Quality(BaseModel):
    quality: Literal["standard", "hd"]


class HDVoice(BaseModel):
    voice: Literal["iris", "ryan", "aiden"]


class PocketVoice(BaseModel):
    voice: Literal["eve", "azelma", "anna", "jane", "george", "michael", "stuart", "javert"]


class Choice(BaseModel):
    choice: Literal["kairos", "gpt_live", "elevenlabs", "voicebox", "compatible"]


@router.get("")
async def state(user: str = Depends(require_user)):
    return _state()


@router.put("/choice")
async def choose(body: Choice, user: str = Depends(require_user)):
    """Make this the Voice. A local server is an admin's to choose; GPT-Live needs an OpenAI key first."""
    if body.choice in ("voicebox", "compatible") and not auth_manager.is_admin(user):
        raise HTTPException(403, "Only an admin can point Kairos at a voice server on this computer.")
    if body.choice == "gpt_live" and not _gpt_live():
        raise HTTPException(422, "Add your OpenAI key first.")
    try:
        call_voices.set_choice(body.choice)
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
    return _state()


@router.put("/quality")
async def choose_quality(body: Quality, user: str = Depends(require_user)):
    """Kairos Voice in Standard (Kokoro) or HD (installed HD voice on a capable NVIDIA card)."""
    try:
        call_voices.set_quality(body.quality)
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
    return _state()


@router.put("/pocket/voice")
async def pocket_choose_voice(body: PocketVoice, user: str = Depends(require_user)):
    """The account's standard Kairos voice: every speaker with no voice of its own uses it."""
    from core import pocket_voice
    if not pocket_voice.enabled():
        raise HTTPException(404, "Not available on this Kairos.")
    call_voices.set_pocket_voice(body.voice)
    return _state()


@router.post("/pocket/preview")
async def pocket_preview(body: PocketVoice, user: str = Depends(require_user)):
    """A short sample of one of the Kairos voices as a WAV file."""
    from core import pocket_voice
    if not pocket_voice.enabled():
        raise HTTPException(404, "Not available on this Kairos.")
    try:
        data = await pocket_voice.preview(body.voice)
    except pocket_voice.PocketUnavailable as error:
        raise HTTPException(422, f"{error}".rstrip(".") + ".") from None
    return Response(content=data, media_type="audio/wav", headers={"Cache-Control": "no-store"})


@router.get("/hd")
async def hd_status(user: str = Depends(require_user)):
    return hd_voice.status()


@router.post("/hd/install")
async def hd_install(user: str = Depends(require_admin)):
    """Start or resume the HD voice download (the person agreed to the size in Settings first)."""
    try:
        hd_voice.start_install()
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
    return hd_voice.status()


@router.post("/hd/pause")
async def hd_pause(user: str = Depends(require_admin)):
    hd_voice.stop_install()
    return hd_voice.status()


@router.delete("/hd")
async def hd_remove(user: str = Depends(require_admin)):
    """Delete HD voice from this computer. Accounts that chose it speak with Standard again."""
    try:
        await hd_voice.remove()
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
    if call_voices.stored()["quality"] == "hd":
        call_voices._save(quality="standard")
    return _state()


@router.put("/hd/voice")
async def hd_choose_voice(body: HDVoice, user: str = Depends(require_user)):
    call_voices.set_hd_voice(body.voice)
    return _state()


@router.post("/hd/preview")
async def hd_preview(body: HDVoice, user: str = Depends(require_user)):
    """A short sample of an HD voice as a WAV file. The first one loads the model (several seconds)."""
    try:
        data = await hd_voice.preview(body.voice)
    except hd_voice.HDUnavailable as error:
        raise HTTPException(422, str(error)) from None
    return Response(content=data, media_type="audio/wav", headers={"Cache-Control": "no-store"})


@router.post("/notice/dismiss")
async def dismiss(user: str = Depends(require_user)):
    call_voices.dismiss_notice()
    return _state()


@router.put("/openai")
async def save_openai(body: Key, user: str = Depends(require_user)):
    """Check the OpenAI key, save it as a connection and make GPT-Live the Voice. A key that does not work is not saved."""
    try:
        await openai_key.connect(body.api_key)
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
    if not _gpt_live():
        raise HTTPException(422, "The key was saved, but GPT-Live is not offered on it. Check the connection in Settings > Models and voice > Models and connections.")
    call_voices.set_choice("gpt_live")
    return _state()


@router.post("/elevenlabs/check")
async def check_elevenlabs(body: Key, user: str = Depends(require_user)):
    key = voice_keys.clean(body.api_key) if body.api_key else voice_keys.get("elevenlabs")
    if not key:
        raise HTTPException(422, "Paste an ElevenLabs key first.")
    try:
        return await elevenlabs_voice.check(key)
    except elevenlabs_voice.ElevenLabsError as error:
        raise HTTPException(422, str(error)) from None


@router.put("/elevenlabs")
async def save_elevenlabs(body: Key, user: str = Depends(require_user)):
    """Check the key, save it sealed and make ElevenLabs the Voice. A key that does not work is not saved."""
    try:
        key = voice_keys.clean(body.api_key)
        checked = await elevenlabs_voice.check(key)
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
    voice_keys.set_key("elevenlabs", key)
    call_voices.set_choice("elevenlabs")
    return {**_state(), "check": checked}


@router.delete("/elevenlabs")
async def forget_elevenlabs(user: str = Depends(require_user)):
    voice_keys.clear("elevenlabs")
    if call_voices.choice() == "elevenlabs":
        call_voices.set_choice("kairos")          # no key, no ElevenLabs: Kairos Voice speaks again
    return _state()


@router.post("/voicebox/check")
async def check_voicebox(body: Address, user: str = Depends(require_admin)):
    try:
        return await voicebox_voice.check(call_voices.validate_url(body.url or voicebox_voice.DEFAULT_URL))
    except ValueError as error:
        raise HTTPException(422, str(error)) from None


@router.put("/voicebox")
async def save_voicebox(body: Address, user: str = Depends(require_admin)):
    """Check the running Voicebox, save its address and make it the Voice."""
    try:
        origin = call_voices.validate_url(body.url or voicebox_voice.DEFAULT_URL)
        checked = await voicebox_voice.check(origin)
        call_voices.set_choice("voicebox", origin)
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
    return {**_state(), "check": checked}


@router.put("/compatible")
async def save_compatible(body: Compatible, user: str = Depends(require_admin)):
    """Another OpenAI-compatible voice server on this computer, with voice names to use if it cannot list its own."""
    try:
        call_voices.set_compatible_voices(body.voices.split(","))
        call_voices.set_choice("compatible", body.url)
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
    return _state()


class Pronunciation(BaseModel):
    word: str = Field(default="", max_length=60)
    say: str = Field(default="", max_length=120)
    phonemes: str = Field(default="", max_length=160)


class Pronunciations(BaseModel):
    items: list[Pronunciation] = Field(default_factory=list, max_length=200)


@router.get("/pronunciations")
async def pronunciations_list(user: str = Depends(require_user)):
    from core import pronunciations
    return {"items": pronunciations.items()}


@router.put("/pronunciations")
async def pronunciations_save(body: Pronunciations, user: str = Depends(require_user)):
    """Replace the account's list. A respelling is turned into phonemes here (misaki loads once, so off the event loop)."""
    import asyncio
    from core import accounts, pronunciations
    entries = [item.model_dump() for item in body.items]
    account = accounts.effective_account()
    def run():
        with accounts.as_account(account):
            return pronunciations.save(entries)
    try:
        return {"items": await asyncio.to_thread(run)}
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
