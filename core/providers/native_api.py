"""Native Anthropic Messages and OpenAI Responses transports for API models.

Both return the small Chat Completions shape used by JARVIS's existing tool
loop. This keeps model discovery separate from the agent's memory tools.
"""
from __future__ import annotations

import json
from typing import AsyncIterator
from urllib.parse import urlparse

import httpx

from core.providers import picture_parts
from core.providers.tool_stream import StreamFailed, anthropic_input, sse_data


def mode(base_url: str) -> str | None:
    parsed = urlparse(base_url)
    if parsed.scheme != "https":
        return None
    host = (parsed.hostname or "").lower()
    if host == "api.anthropic.com":
        return "anthropic"
    if host == "api.openai.com":
        return "openai"
    return None


def _anthropic_messages(messages: list[dict]) -> tuple[str, list[dict]]:
    system: list[str] = []
    converted: list[dict] = []
    for message in messages:
        role = message.get("role")
        content = message.get("content") or ""
        if role == "system":
            system.append(str(content))
        elif role == "tool":
            block = {"type": "tool_result", "tool_use_id": message["tool_call_id"], "content": str(content)}
            if converted and converted[-1]["role"] == "user" and isinstance(converted[-1]["content"], list):
                converted[-1]["content"].append(block)
            else:
                converted.append({"role": "user", "content": [block]})
        elif role in ("user", "assistant"):
            if role == "assistant" and message.get("_anthropic_content"):
                converted.append({"role": role, "content": message["_anthropic_content"]})
                continue
            blocks: list[dict] = []
            if isinstance(content, list):
                # Pictures in Chat Completions shape become image blocks (2.4.0, R5); native blocks pass as they are.
                blocks.extend(picture_parts.convert(content, "anthropic", role))
            elif content:
                blocks.append({"type": "text", "text": str(content)})
            for call in message.get("tool_calls") or []:
                fn = call.get("function") or {}
                raw_args = fn.get("arguments") or "{}"
                try:
                    args = json.loads(raw_args) if isinstance(raw_args, str) else raw_args
                except ValueError:
                    args = {}
                blocks.append({"type": "tool_use", "id": call["id"], "name": fn["name"], "input": args})
            if blocks:
                converted.append({"role": role, "content": blocks})
    return "\n\n".join(system), converted


def _anthropic_body(model: str, messages: list[dict], tools: list[dict] | None, max_tokens: int | None) -> dict:
    system, converted = _anthropic_messages(messages)
    body: dict = {"model": model, "max_tokens": max_tokens or 4096, "messages": converted}
    if system:
        body["system"] = [{"type": "text", "text": system, "cache_control": {"type": "ephemeral"}}]
    for message in reversed(converted):
        if message["role"] != "user":
            continue
        blocks = message["content"]
        for index in reversed(range(len(blocks))):
            if blocks[index].get("type") in ("text", "image", "document", "tool_result"):
                message["content"] = [*blocks[:index], {**blocks[index], "cache_control": {"type": "ephemeral"}}, *blocks[index + 1:]]
                break
        break
    if tools:
        body["tools"] = [{"name": t["function"]["name"],
                          "description": t["function"].get("description", ""),
                          "input_schema": t["function"]["parameters"]}
                         for t in tools if t.get("type") == "function"]
    return body


def _anthropic_shape(data: dict) -> dict:
    """A Messages reply in the Chat Completions shape the tool loop reads. The streamed path (anthropic_stream) builds
    the same reply from its events and passes it through here too, so both give the same call."""
    text = "".join(block.get("text", "") for block in data.get("content", []) if block.get("type") == "text")
    calls = [{"id": block["id"], "type": "function",
              "function": {"name": block["name"], "arguments": json.dumps(block["input"] if isinstance(block.get("input"), dict) else {})}}
             for block in data.get("content", []) if block.get("type") == "tool_use"]
    usage = data.get("usage") or {}
    # Each part only as Anthropic reported it (2026-10-22: per-run in/out
    # tokens); the total keeps its old arithmetic.
    parts = {key: usage[key] for key in ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens",
                                         "output_tokens") if isinstance(usage.get(key), int)}
    return {"choices": [{"message": {"role": "assistant", "content": text, "tool_calls": calls,
                                     "_anthropic_content": data.get("content") or []}}],
            "usage": {**parts, "total_tokens": sum(parts.values())}}


_ANTHROPIC_URL = "https://api.anthropic.com/v1/messages"


_COMPACT_BETA = "compact-2026-09-04"


def _anthropic_headers(key: str, body: dict | None = None) -> dict:
    headers = {"x-api-key": key, "anthropic-version": "2023-06-01"}
    if body and ("compaction" in body or any(
        block.get("type") == "compaction" for msg in body.get("messages", []) for block in msg["content"]
    )):
        headers["anthropic-beta"] = _COMPACT_BETA
    return headers


async def _anthropic_post(client: httpx.AsyncClient, model: str, key: str,
                          messages: list[dict], tools: list[dict] | None, max_tokens: int | None = None) -> dict:
    body = _anthropic_body(model, messages, tools, max_tokens)
    response = await client.post(_ANTHROPIC_URL, headers=_anthropic_headers(key, body), json=body)
    response.raise_for_status()
    return _anthropic_shape(response.json())


def _responses_input(messages: list[dict]) -> list[dict]:
    items = []
    for message in messages:
        role = message.get("role")
        if role == "tool":
            items.append({"type": "function_call_output", "call_id": message["tool_call_id"],
                          "output": str(message.get("content") or "")})
        elif role in ("system", "user", "assistant"):
            if message.get("_response_items"):
                # Stateless Responses reasoning models need their prior
                # reasoning and function-call items back with tool outputs.
                items.extend(message["_response_items"])
                continue
            if message.get("content"):
                # List content takes the Responses part shapes (2.4.0, R5); a string goes as it is.
                items.append({"role": role, "content": picture_parts.convert(message["content"], "openai", role)})
            for call in message.get("tool_calls") or []:
                fn = call["function"]
                items.append({"type": "function_call", "call_id": call["id"],
                              "name": fn["name"], "arguments": fn.get("arguments") or "{}"})
    return items


def _openai_body(model: str, messages: list[dict], tools: list[dict] | None, max_tokens: int | None) -> dict:
    body: dict = {"model": model, "input": _responses_input(messages), "store": False,
                  "include": ["reasoning.encrypted_content"]}
    if max_tokens:
        body['max_output_tokens'] = max_tokens
    if tools:
        body["tools"] = [{"type": "function", "name": t["function"]["name"],
                          "description": t["function"].get("description", ""),
                          "parameters": t["function"]["parameters"]}
                         for t in tools if t.get("type") == "function"]
    return body


def _openai_shape(data: dict) -> dict:
    """A Responses reply in the Chat Completions shape. The streamed path (openai_stream) passes the final response
    object its response.completed event carries through here too."""
    text_parts: list[str] = []
    calls: list[dict] = []
    for item in data.get("output") or []:
        if item.get("type") == "message":
            text_parts.extend(part.get("text", "") for part in item.get("content") or []
                              if part.get("type") == "output_text")
        elif item.get("type") == "function_call":
            calls.append({"id": item["call_id"], "type": "function",
                          "function": {"name": item["name"], "arguments": item.get("arguments") or "{}"}})
    return {"choices": [{"message": {"role": "assistant", "content": "".join(text_parts),
                                     "tool_calls": calls, "_response_items": data.get("output") or []}}],
            "usage": data.get("usage") or {}}


_OPENAI_URL = "https://api.openai.com/v1/responses"


async def _openai_post(client: httpx.AsyncClient, model: str, key: str,
                       messages: list[dict], tools: list[dict] | None, max_tokens: int | None = None) -> dict:
    body = _openai_body(model, messages, tools, max_tokens)
    response = await client.post(_OPENAI_URL, headers={"Authorization": f"Bearer {key}"}, json=body)
    response.raise_for_status()
    return _openai_shape(response.json())


async def compact(client, provider, model, key, messages, tools, on_usage):
    """Return a replayable provider checkpoint, or None when unsupported."""
    if provider == "anthropic":
        body = _anthropic_body(model, messages, tools, 8192)
        body["compaction"] = {"type": "summarize"}
        response = await client.post(_ANTHROPIC_URL, headers=_anthropic_headers(key, body), json=body)
    elif provider == "openai":
        body = _openai_body(model, [m for m in messages if m.get("role") != "system"], tools, None)
        body.pop("store")
        body.pop("include")
        system = [m["content"] for m in messages if m.get("role") == "system"]
        if system:
            body["instructions"] = "\n\n".join(system)
        response = await client.post(_OPENAI_URL + "/compact", headers={"Authorization": f"Bearer {key}"}, json=body)
    else:
        return None
    if response.status_code in (400, 404, 422):
        return None
    response.raise_for_status()
    data = response.json()
    usage = data.get("usage") or {}
    if provider == "anthropic":
        iterations = usage.get("iterations") or []
        for iteration in iterations or [usage]:
            on_usage(iteration)
        blocks = data.get("content") or []
        if (data.get("stop_reason") == "compaction" and len(blocks) == 1 and blocks[0].get("type") == "compaction"
                and isinstance(blocks[0].get("content"), str) and blocks[0].get("signature")):
            return {"message": {"role": "assistant", "content": "", "_anthropic_content": blocks},
                    "summary": blocks[0]["content"]}
    else:
        on_usage(usage)
        items = data.get("output") or []
        if any(item.get("type") == "compaction" and item.get("encrypted_content") for item in items):
            return {"message": {"role": "assistant", "content": "", "_response_items": items}, "summary": ""}
    return None


async def post(client: httpx.AsyncClient, base_url: str, model: str, key: str | None,
               messages: list[dict], tools: list[dict] | None = None, *, max_tokens: int | None = None) -> dict:
    if not key:
        raise ValueError("This API connection needs a saved API key")
    provider = mode(base_url)
    if provider == "anthropic":
        return await _anthropic_post(client, model, key, messages, tools, max_tokens)
    if provider == "openai":
        return await _openai_post(client, model, key, messages, tools, max_tokens)
    raise ValueError("Not a native API connection")


# Streamed tool rounds (core/providers/tool_stream.py). Each streamer yields (call id, tool name, argument piece) as the
# pieces arrive, and puts in out["data"] exactly what post() would have returned for the same request.

_BLOCK_DELTAS = {"text_delta": ("text", "text"), "thinking_delta": ("thinking", "thinking"),
                 "signature_delta": ("signature", "signature")}


async def anthropic_stream(client: httpx.AsyncClient, model: str, key: str, messages: list[dict],
                           tools: list[dict] | None, out: dict, max_tokens: int | None = None) -> AsyncIterator[str | tuple]:
    """A Messages request with stream: its content blocks rebuilt from content_block_start, the deltas
    (input_json_delta for a tool's arguments) and content_block_stop, its usage from message_start and message_delta.
    An error event, an unknown delta or a stream that ends before message_stop fails it."""
    body = {**_anthropic_body(model, messages, tools, max_tokens), "stream": True}
    blocks: dict[int, dict] = {}
    pending: dict[int, str] = {}
    usage: dict = {}
    stopped = False
    async with client.stream("POST", _ANTHROPIC_URL, headers=_anthropic_headers(key, body), json=body) as response:
        response.raise_for_status()
        try:
            async for event in sse_data(response):
                kind = event.get("type")
                if kind == "message_start":
                    usage = dict((event.get("message") or {}).get("usage") or {})
                elif kind == "content_block_start":
                    index, block = event["index"], dict(event["content_block"])
                    blocks[index] = block
                    if block.get("type") == "text" and block.get("text"):
                        yield block["text"]
                    if block.get("type") in ("tool_use", "server_tool_use"):
                        pending[index] = ""
                        if block.get("type") == "tool_use":
                            yield block["id"], block["name"], ""
                elif kind == "content_block_delta":
                    index, delta = event["index"], event["delta"]
                    block = blocks[index]
                    if delta.get("type") == "input_json_delta":
                        piece = delta.get("partial_json") or ""
                        pending[index] += piece
                        if piece and block.get("type") == "tool_use":
                            yield block["id"], block["name"], piece
                    elif delta.get("type") in _BLOCK_DELTAS:
                        field, source = _BLOCK_DELTAS[delta["type"]]
                        block[field] = (block.get(field) or "") + (delta.get(source) or "")
                        if field == "text" and delta.get(source):
                            yield delta[source]
                    elif delta.get("type") == "citations_delta":
                        block["citations"] = list(block.get("citations") or []) + [delta.get("citation")]
                    else:
                        raise StreamFailed(f"an unknown delta: {delta.get('type')!r}")
                elif kind == "content_block_stop":
                    index = event["index"]
                    if index in pending:
                        blocks[index]["input"] = anthropic_input(pending.pop(index), blocks[index])
                elif kind == "message_delta":
                    usage.update({k: v for k, v in (event.get("usage") or {}).items() if v is not None})
                elif kind == "message_stop":
                    stopped = True
                elif kind == "error":
                    raise StreamFailed(f"the server sent an error mid-stream: {str(event.get('error'))[:200]}")
        except (KeyError, TypeError, AttributeError, IndexError) as exc:
            raise StreamFailed(f"an unreadable stream event: {exc!r}") from exc
    if not stopped or pending:
        raise StreamFailed("the stream ended before the reply did")
    out["data"] = _anthropic_shape({"content": [blocks[i] for i in sorted(blocks)], "usage": usage})


async def openai_stream(client: httpx.AsyncClient, model: str, key: str, messages: list[dict],
                        tools: list[dict] | None, out: dict, max_tokens: int | None = None) -> AsyncIterator[str | tuple]:
    """A Responses request with stream. The final event (response.completed, or response.incomplete as a plain
    request would return it too) carries the whole response, which is what post() reads; the function_call items
    and their argument deltas name the pieces on the way. response.failed or an error event fails it."""
    body = {**_openai_body(model, messages, tools, max_tokens), "stream": True}
    calls: dict = {}   # item id, or ("at", output index) -> (call id, name)
    async with client.stream("POST", _OPENAI_URL, headers={"Authorization": f"Bearer {key}"}, json=body) as response:
        response.raise_for_status()
        try:
            async for event in sse_data(response):
                kind = event.get("type")
                if kind == "response.output_item.added" and (event.get("item") or {}).get("type") == "function_call":
                    item = event["item"]
                    call = (item["call_id"], item["name"])
                    calls[item.get("id")] = calls[("at", event.get("output_index"))] = call
                    yield call[0], call[1], ""
                    if item.get("arguments"):
                        yield call[0], call[1], item["arguments"]
                elif kind == "response.function_call_arguments.delta":
                    call = calls.get(event.get("item_id")) or calls.get(("at", event.get("output_index")))
                    if call and event.get("delta"):
                        yield call[0], call[1], event["delta"]
                elif kind == "response.output_text.delta" and event.get("delta"):
                    yield event["delta"]
                elif kind in ("response.completed", "response.incomplete"):
                    out["data"] = _openai_shape(event["response"])
                elif kind in ("response.failed", "error"):
                    raise StreamFailed(f"the server sent {kind} mid-stream: {str(event)[:200]}")
        except (KeyError, TypeError, AttributeError, IndexError) as exc:
            raise StreamFailed(f"an unreadable stream event: {exc!r}") from exc
    if "data" not in out:
        raise StreamFailed("the stream ended before the reply did")


def stream(client: httpx.AsyncClient, base_url: str, model: str, key: str | None, messages: list[dict],
           tools: list[dict] | None, out: dict, *, max_tokens: int | None = None) -> AsyncIterator[str | tuple]:
    """The streamed form of post(), for a tool round."""
    if not key:
        raise ValueError("This API connection needs a saved API key")
    provider = mode(base_url)
    if provider == "anthropic":
        return anthropic_stream(client, model, key, messages, tools, out, max_tokens)
    if provider == "openai":
        return openai_stream(client, model, key, messages, tools, out, max_tokens)
    raise ValueError("Not a native API connection")
