"""One delegation call from any provider's wire shape, through the same schema and permissions (2.4.0, Bots and Teams
shared contracts; host feature `typed_unavailable`, off by default for the typed answers).

A model's tool call arrives in its provider's own shape: Anthropic's `tool_use` content block (arguments as an object),
OpenAI's `tool_calls` entry (arguments as a JSON string). `parse_call` turns either into one `{name, args, call_id}`;
`execute` awaits the provider transport with a time limit and sends that call through `core/tool_registry.py` as the
same surface the bot is on, so the one permission gate and the schema checks apply whichever provider asked. Anything
that goes wrong before the tool runs (a timeout, output that is not a tool call, arguments that are not JSON, an
unknown tool) is a typed unavailable result that names the cause and a recovery; nothing is admitted, charged or
sent. A cancelled call propagates the cancellation and leaves nothing behind. A retry of the same call id is answered
from the first result (the assignment's own request id dedupes it server-side).
"""
import asyncio
import json
from typing import Optional

from core.unavailable import result as unavailable

DEFAULT_TIMEOUT = 30.0
_SEEN: dict[str, object] = {}


def parse_call(provider: str, message) -> dict:
    """{name, args, call_id}. Raises ValueError (a reason) when the message holds no usable tool call."""
    if not isinstance(message, dict):
        raise ValueError("the reply was not a message")
    if provider == "anthropic":
        for block in message.get("content") or []:
            if isinstance(block, dict) and block.get("type") == "tool_use":
                args = block.get("input")
                if not isinstance(args, dict):
                    raise ValueError("the tool call's input was not an object")
                return {"name": str(block.get("name") or ""), "args": args, "call_id": str(block.get("id") or "")}
        raise ValueError("the reply held no tool call")
    if provider == "openai":
        calls = ((message.get("choices") or [{}])[0].get("message") or {}).get("tool_calls") or []
        if not calls:
            raise ValueError("the reply held no tool call")
        fn = calls[0].get("function") or {}
        try:
            args = json.loads(fn.get("arguments") or "")
        except (TypeError, ValueError):
            raise ValueError("the tool call's arguments were not valid JSON")
        if not isinstance(args, dict):
            raise ValueError("the tool call's arguments were not an object")
        return {"name": str(fn.get("name") or ""), "args": args, "call_id": str(calls[0].get("id") or "")}
    raise ValueError(f"unknown provider {provider!r}")


def reset() -> None:
    _SEEN.clear()


async def execute(provider: str, transport, prompt: str, ctx, surface: str, *, timeout: float = DEFAULT_TIMEOUT) -> dict:
    """Ask `transport(prompt)` for the call and run it. Returns {"ok": True, "text": ...} or a typed unavailable dict."""
    from core import tool_registry
    try:
        message = await asyncio.wait_for(transport(prompt), timeout)
    except asyncio.TimeoutError:
        return unavailable("provider_reply", f"The {provider} model did not answer in time.",
                           "Try again, or pick another model for this bot.", "provider")
    except asyncio.CancelledError:
        raise
    except Exception as error:   # a transport that failed: say so, never guess an answer
        return unavailable("provider_reply", f"The {provider} model could not be reached ({type(error).__name__}).",
                           "Check the model connection and try again.", "provider")
    try:
        call = parse_call(provider, message)
    except ValueError as error:
        return unavailable("provider_reply", f"The {provider} reply could not be used: {error}.",
                           "Nothing was started. Ask again.", "provider")
    if call["call_id"] and call["call_id"] in _SEEN:
        return {"ok": True, "text": _SEEN[call["call_id"]], "replayed": True}
    spec = tool_registry._REGISTRY.get(call["name"])
    if spec is None:
        return unavailable("tool", f"This model asked for a tool that is not here: {call['name'][:60] or '(none)'}.",
                           "Nothing was started.", "bots")
    out = await tool_registry.call(call["name"], call["args"], ctx, surface)
    text = out if isinstance(out, str) else getattr(out, "text", str(out))
    if call["call_id"]:
        _SEEN[call["call_id"]] = text
    return {"ok": True, "text": text, "replayed": False}
