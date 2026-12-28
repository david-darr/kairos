"""The person's "Test" of a connection that reads pictures only as files (Codex, Antigravity; 2.4.0 Studio, host feature
`studio_model_probes`). One small real look on their sign-in: three made-up pictures, each with one random word, which
it must read back in order. Right: frame review is supported for that connection and model. Wrong: unavailable. A test that
could not finish proves nothing either way, so it stays unverified, with the reason. Only the person's press runs it."""
from __future__ import annotations

import io
import json
import secrets

WORDS = ("ANCHOR", "BASKET", "CANDLE", "DOLPHIN", "ENGINE", "FALCON", "GARDEN", "HAMMER", "ISLAND", "JACKET", "KETTLE", "LADDER")
COUNT, TIMEOUT = 3, 150


def _picture(word: str) -> bytes:
    from PIL import Image, ImageDraw, ImageFont
    image = Image.new("RGB", (640, 360), (24, 26, 34))
    ImageDraw.Draw(image).text((60, 140), word, font=ImageFont.load_default(size=72), fill=(255, 255, 255))
    out = io.BytesIO()
    image.save(out, "JPEG", quality=90)
    return out.getvalue()


def _read(reply: str) -> list[str]:
    try:
        found = json.loads(reply[reply.index("{"):reply.rindex("}") + 1])["words"]
        return [str(word).strip().upper() for word in found]
    except (ValueError, KeyError, TypeError):
        return []


async def run(endpoint_id: str, model_id: str | None = None) -> dict:
    from core import model_capabilities, model_endpoints, studio_states, video_lookfix
    endpoint = model_endpoints.get_endpoint(endpoint_id)
    if endpoint is None:
        raise LookupError("No such model connection.")
    adapter = video_lookfix.image_adapter(endpoint.get("kind"))
    if adapter is None or adapter.transport != "file_bridge" or adapter.run is None:
        raise ValueError("task: this connection has nothing to test. Only one that opens pictures as files is tested.")
    if model_id:
        endpoint = {**endpoint, "model": model_id}
    words = secrets.SystemRandom().sample(WORDS, COUNT)
    pictures = [{"label": f"Picture {i}", "jpeg": _picture(word)} for i, word in enumerate(words, 1)]
    try:
        reply = await video_lookfix._bridged_look(endpoint, adapter, "You read words in pictures. Reply with JSON only.",
                                                  'Each picture shows one word. Reply {"words": [the word in each picture, in order]}.',
                                                  pictures, TIMEOUT)
    except TimeoutError:
        status, reason = "unverified", "The test took too long, so nothing is proven yet. Try it again."
    except Exception as error:
        status, reason = "unverified", f"The test did not finish: {studio_states.scrub(str(error))[:200] or 'no reason given'}"
    else:
        if _read(reply) == words:
            status, reason = "supported", "It read three test pictures correctly on this computer."
        else:
            status, reason = "unavailable", "It answered, but did not read the test pictures correctly."
    return model_capabilities.record_probe(endpoint_id, model_id, "frame_review", status, reason)
