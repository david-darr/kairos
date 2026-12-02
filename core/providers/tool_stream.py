"""Streamed tool rounds for API and local models (2026-12-02, David: "go ahead with all of those").

The tool loop (core/providers/openai_compatible.py) used to make every tool-calling round as one plain request, so a
make the model wrote only appeared once its tool had run. For a turn whose drafts someone is watching (runs.DRAFTS_WATCHED,
set by services/chat_live.py), the loop now makes that round as a streamed request and hands each tool call's argument
pieces on as they arrive; core/make_drafts.py turns the pieces of a make into the Makes pane's live draft, exactly as
for Claude Code.

What the round gives back is the same reply the plain request gives: each streamer below rebuilds the very dict
_post_chat would have returned (same message, same calls in the same order, same usage), and the loop then runs it
exactly as before. Text in a tool round is not shown early either: the loop still shows a round's text only once
it knows the round called no tool, as before.

A server that cannot stream a tool round (it refuses the request, or the stream breaks or is not what it should be)
raises StreamFailed or an HTTP error here; the loop then makes today's plain request instead, once and quietly, and
stops trying to stream for that model for the rest of the session (the brain's state dict, see
core/external_brain.py).

Wire formats:
- OpenAI-compatible chat completions (hosted APIs and local servers such as LM Studio, llama.cpp, vLLM, and Ollama
  without a context cap): `choices[0].delta.tool_calls[]` pieces keyed by `index`.
- Anthropic Messages: core/providers/native_api.py anthropic_stream (`input_json_delta`).
- OpenAI Responses: native_api.openai_stream (`response.function_call_arguments.delta`).
A capped Ollama endpoint goes through Ollama's own /api/chat (core/ollama_client.chat_capped) and is not streamed:
Ollama hands a tool call over whole, never in pieces, so a stream would show nothing sooner.
"""
from __future__ import annotations

import json
from typing import AsyncIterator, Optional

import httpx

# Statuses the plain request would meet just the same (a bad key, no credit, a rate limit, an overloaded or
# unreachable server): raised as they are, as today, with no second request and nothing remembered.
PASS_THROUGH = frozenset({401, 402, 403, 408, 429, 502, 503, 504, 529})


class StreamFailed(Exception):
    """The streamed round could not be read as a whole reply: the loop falls back to the plain request."""


def falls_back(exc: BaseException) -> bool:
    """Should the loop make the plain request after this error from a streamed round?"""
    if isinstance(exc, StreamFailed):
        return True
    if isinstance(exc, httpx.HTTPStatusError):
        return exc.response.status_code not in PASS_THROUGH
    if isinstance(exc, (httpx.ConnectError, httpx.ConnectTimeout)):
        return False   # the server is not there at all: the plain request would fail the same way
    return isinstance(exc, httpx.TransportError)   # cut off mid-stream, or a server that drops a streamed request


async def sse_data(response: httpx.Response, state: Optional[dict] = None) -> AsyncIterator[dict]:
    """Each `data:` payload of a server-sent event stream, as JSON, up to `[DONE]` (state["done"] then says so).
    Anything that is not JSON fails the stream."""
    async for line in response.aiter_lines():
        if not line.startswith("data:"):
            continue
        payload = line[len("data:"):].strip()
        if not payload:
            continue
        if payload == "[DONE]":
            if state is not None:
                state["done"] = True
            return
        try:
            value = json.loads(payload)
        except ValueError as exc:
            raise StreamFailed(f"not JSON in the stream: {payload[:80]!r}") from exc
        if not isinstance(value, dict):
            raise StreamFailed("a stream event that is not an object")
        yield value


def _join(have, piece):
    """One more piece of a field: text pieces join, anything else replaces what was there."""
    if isinstance(piece, str) and isinstance(have, str):
        return have + piece
    return piece


class CompatCalls:
    """Rebuilds a chat completions reply from its stream chunks, and names each tool call's argument pieces as they
    arrive. `reply()` is the dict a plain request returns: {"choices": [{"message": ...}], "usage": ...}."""

    def __init__(self, round_num: int = 0):
        self.round_num = round_num
        self.message: dict = {}
        self.content: list[str] = []
        self.saw_content = False
        self.calls: list[dict] = []        # in the order they first appeared
        self.by_index: dict = {}
        self.usage = None
        self.finish = None

    def _call(self, piece: dict) -> dict:
        index = piece.get("index")
        if index is not None:
            call = self.by_index.get(index)
            if call is None:
                call = self.by_index[index] = {"index": index, "fields": {}, "name": "", "arguments": None,
                                               "function": {}, "position": len(self.calls), "said": 0, "opened": False}
                self.calls.append(call)
            return call
        # A server that numbers nothing (seen on some OpenAI-compatible gateways): a new id, or a new name after a
        # named call, starts the next call; anything else continues the last one.
        last = self.calls[-1] if self.calls else None
        fn = piece.get("function") or {}
        new_id = piece.get("id") and (last is None or last["fields"].get("id") not in (None, "", piece.get("id")))
        new_name = fn.get("name") and not piece.get("id") and last is not None and last["name"]
        if last is None or new_id or new_name:
            last = {"index": None, "fields": {}, "name": "", "arguments": None, "function": {},
                    "position": len(self.calls), "said": 0, "opened": False}
            self.calls.append(last)
        return last

    def call_id(self, call: dict) -> str:
        """The id the loop gives this call (openai_compatible.turn_events: its own, or call-<round>-<position>)."""
        return call["fields"].get("id") or f"call-{self.round_num}-{call['position']}"

    def feed(self, chunk: dict) -> list[tuple[str, str, str]]:
        """One chunk. Returns the argument pieces it carried: (call id, tool name, piece), with "" for a call whose
        id and name just became known."""
        if isinstance(chunk.get("error"), (dict, str)):
            raise StreamFailed(f"the server sent an error mid-stream: {str(chunk['error'])[:200]}")
        if chunk.get("usage"):
            self.usage = chunk["usage"]   # the last report wins, as in the plain streamed reply
        pieces: list[tuple[str, str, str]] = []
        for choice in chunk.get("choices") or []:
            if not isinstance(choice, dict) or choice.get("index", 0) != 0:
                continue
            if choice.get("finish_reason"):
                self.finish = choice["finish_reason"]
            delta = choice.get("delta") or {}
            for key, value in delta.items():
                if key == "content":
                    if isinstance(value, str):
                        self.content.append(value)
                        self.saw_content = True
                elif key == "tool_calls":
                    for piece in value or []:
                        pieces.extend(self._tool_piece(piece))
                elif key == "role":
                    if value:
                        self.message["role"] = value
                elif value is None:
                    self.message.setdefault(key, None)
                else:
                    self.message[key] = _join(self.message.get(key), value)
        return pieces

    def _tool_piece(self, piece: dict) -> list[tuple[str, str, str]]:
        call = self._call(piece)
        for key, value in piece.items():
            if key in ("index", "function"):
                continue
            if key == "id":
                if value or "id" not in call["fields"]:
                    call["fields"]["id"] = call["fields"].get("id") or value   # the first id given wins
            elif value is not None or key not in call["fields"]:
                call["fields"][key] = value if not isinstance(value, dict) else {**(call["fields"].get(key) or {}), **value}
        fn = piece.get("function") or {}
        for key, value in fn.items():
            if key == "name":
                if value and value != call["name"]:
                    call["name"] = value if not call["name"] else call["name"] + value
            elif key == "arguments":
                if isinstance(value, str):
                    call["arguments"] = (call["arguments"] if isinstance(call["arguments"], str) else "") + value
                elif value is not None:
                    call["arguments"] = value   # Ollama-style: the arguments as an object
            elif value is not None or key not in call["function"]:
                call["function"][key] = value
        return self._said(call)

    def _said(self, call: dict) -> list[tuple[str, str, str]]:
        """The argument text not yet handed on, once the call's name is known."""
        if not call["name"]:
            return []
        out = []
        call_id, name = self.call_id(call), call["name"]
        if not call["opened"]:
            call["opened"] = True
            out.append((call_id, name, ""))
        args = call["arguments"]
        if isinstance(args, str) and len(args) > call["said"]:
            out.append((call_id, name, args[call["said"]:]))
            call["said"] = len(args)
        elif args is not None and not isinstance(args, str) and not call["said"]:
            call["said"] = 1   # an object, handed on whole once
            out.append((call_id, name, json.dumps(args)))
        return out

    def reply(self) -> dict:
        message = {"role": self.message.get("role") or "assistant",
                   "content": "".join(self.content) if self.saw_content else None}
        for key, value in self.message.items():
            if key not in ("role", "content"):
                message[key] = value
        if self.calls:
            calls = sorted(self.calls, key=lambda c: (c["index"] is None, c["index"] if c["index"] is not None else 0,
                                                       c["position"]))
            built = []
            for call in calls:
                if not call["name"]:
                    raise StreamFailed("a tool call with no name")
                entry = {}
                if "id" in call["fields"]:
                    entry["id"] = call["fields"]["id"]
                entry["type"] = call["fields"].get("type") or "function"
                fn = {"name": call["name"], "arguments": call["arguments"] if call["arguments"] is not None else ""}
                fn.update({k: v for k, v in call["function"].items()})
                entry["function"] = fn
                entry.update({k: v for k, v in call["fields"].items() if k not in ("id", "type")})
                built.append(entry)
            message["tool_calls"] = built
        data: dict = {"choices": [{"message": message, "finish_reason": self.finish}]}
        if self.usage is not None:
            data["usage"] = self.usage
        return data


async def compat_stream(client: httpx.AsyncClient, url: str, headers: dict, body: dict, out: dict,
                        round_num: int = 0) -> AsyncIterator[tuple[str, str, str]]:
    """One streamed chat completions round. Yields (call id, tool name, piece); puts the whole reply in out["data"]."""
    calls = CompatCalls(round_num)
    state: dict = {}
    stream_body = {**body, "stream": True, "stream_options": {"include_usage": True}}
    async with client.stream("POST", url, headers=headers, json=stream_body) as response:
        response.raise_for_status()
        try:
            async for chunk in sse_data(response, state):
                for piece in calls.feed(chunk):
                    yield piece
        except (KeyError, TypeError, AttributeError, IndexError) as exc:
            raise StreamFailed(f"an unreadable stream chunk: {exc!r}") from exc
    if calls.finish is None and not state.get("done"):
        raise StreamFailed("the stream ended before the reply did")
    out["data"] = calls.reply()


def anthropic_input(buffer: str, start: Optional[dict]):
    """A tool_use block's input from its streamed JSON pieces."""
    if not buffer:
        return (start or {}).get("input") or {}
    try:
        return json.loads(buffer)
    except ValueError as exc:
        raise StreamFailed("a tool call whose streamed arguments are not JSON") from exc
