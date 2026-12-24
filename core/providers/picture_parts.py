"""Pictures in a model message, in each transport's own shape (2.4.0, R5). One place for it.

Callers write a message's list content in the Chat Completions shape every OpenAI-compatible host takes
({"type": "text"} and {"type": "image_url", "image_url": {"url": "data:...", "detail": ...}}). A native transport
(core/providers/native_api.py) converts it here before it leaves: Anthropic Messages takes `image` blocks with a
base64 or url source, OpenAI Responses takes `input_text` and `input_image`. A part already in the target's shape,
or one this does not know, passes through unchanged, so a caller that built native parts itself (a tool result's
screenshots, openai_compatible._tool_messages) sends exactly what it sent before.
"""
from __future__ import annotations

import re
from typing import Optional

_DATA_URL = re.compile(r"^data:(?P<mime>[\w.+/-]+);base64,(?P<data>.+)$", re.S)


def image_part(mime: str, data: str, provider: Optional[str], detail: Optional[str] = None) -> dict:
    """One base64 picture for `provider` ("anthropic", "openai" for Responses, None for Chat Completions)."""
    if provider == "anthropic":
        return {"type": "image", "source": {"type": "base64", "media_type": mime, "data": data}}
    if provider == "openai":
        part = {"type": "input_image", "image_url": f"data:{mime};base64,{data}"}
        return {**part, "detail": detail} if detail else part
    url = {"url": f"data:{mime};base64,{data}"}
    return {"type": "image_url", "image_url": {**url, "detail": detail} if detail else url}


def _image_url(part: dict) -> tuple[str, Optional[str]]:
    value = part.get("image_url")
    if isinstance(value, dict):
        return str(value.get("url") or ""), value.get("detail")
    return str(value or ""), part.get("detail")


def convert(content: list, provider: Optional[str], role: str = "user") -> list:
    """List content in Chat Completions shape, as `provider` takes it. None: unchanged."""
    if provider not in ("anthropic", "openai") or not isinstance(content, list):
        return content
    out = []
    for part in content:
        kind = part.get("type") if isinstance(part, dict) else None
        if kind == "text":
            text = str(part.get("text") or "")
            out.append({"type": "text", "text": text} if provider == "anthropic"
                       else {"type": "output_text" if role == "assistant" else "input_text", "text": text})
        elif kind == "image_url":
            url, detail = _image_url(part)
            found = _DATA_URL.match(url)
            if found:
                out.append(image_part(found["mime"], found["data"], provider, detail if provider == "openai" else None))
            elif provider == "anthropic":
                out.append({"type": "image", "source": {"type": "url", "url": url}})
            else:
                out.append({"type": "input_image", "image_url": url, **({"detail": detail} if detail else {})})
        else:
            out.append(part)
    return out
