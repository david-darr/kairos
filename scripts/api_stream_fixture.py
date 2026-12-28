"""A fake API server for streamed tool rounds, answering from scripts/fixtures/api_tool_streams.json (hand-built to
each provider's documented stream format; no live API is ever called). Used by scripts/test_api_tool_stream.py and
by scripts/makes_frame_server.py's /__test/api-drafts, so the UI check's packets come from the real tool loop.

Imports only httpx and core.providers.openai_compatible: no data folder is touched here.
"""
import asyncio
import contextlib
import json
from pathlib import Path
from unittest.mock import patch

import httpx

from core.providers import openai_compatible

FIXTURES = json.loads(Path(__file__).with_name("fixtures").joinpath("api_tool_streams.json").read_text(encoding="utf-8"))
PROVIDERS = ("openai_compatible", "anthropic", "responses")
MAKE, SEARCH = FIXTURES["MAKE"], FIXTURES["SEARCH"]
TOOLS = [{"type": "function", "function": {"name": "make_create", "description": "Make an app.", "parameters": {
             "type": "object", "properties": {"type": {"type": "string"}, "title": {"type": "string"},
                                              "content": {"type": "string"}}, "required": ["type", "title", "content"]}}},
         {"type": "function", "function": {"name": "search_vault", "description": "Search notes.", "parameters": {
             "type": "object", "properties": {"query": {"type": "string"}}, "required": ["query"]}}}]
REPLIES = {"make_create": "[Make: Café ☕ timer](/makes/0123456789ab)", "search_vault": "Nothing found."}


def sse(provider: str, event) -> bytes:
    if event == "[DONE]":
        return b"data: [DONE]\n\n"
    data = json.dumps(event, ensure_ascii=False)
    if provider == "openai_compatible":
        return f"data: {data}\n\n".encode()
    return f"event: {event['type']}\ndata: {data}\n\n".encode()


class FakeServer:
    """One provider's API, answering from the fixture. Streamed requests get the round's SSE events cut into `chunk`
    byte pieces; plain ones get its plain reply. Options shape the first streamed round: `status` (refuse it),
    `error_at` (an error event in place of event N), `cut_at` (the connection drops before event N), `end_at` (the
    stream just ends before event N)."""

    def __init__(self, provider: str, chunk: int = 7, **options):
        self.provider, self.chunk, self.options = provider, chunk, options
        self.spec = FIXTURES[provider]
        self.requests: list[dict] = []
        self.streams_served = 0

    def round_of(self, body: dict) -> int:
        if self.provider == "openai_compatible":
            return int(any(m.get("role") == "tool" for m in body["messages"]))
        if self.provider == "anthropic":
            return int(any(isinstance(m["content"], list) and any(b.get("type") == "tool_result" for b in m["content"])
                           for m in body["messages"]))
        return int(any(item.get("type") == "function_call_output" for item in body["input"]))

    async def handler(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        self.requests.append({"url": str(request.url), "body": body})
        spec = self.spec["rounds"][self.round_of(body)]
        if not body.get("stream"):
            return httpx.Response(200, json=spec["plain"])
        first = self.streams_served == 0
        self.streams_served += 1
        if first and self.options.get("status"):
            return httpx.Response(self.options["status"], json={"error": {"message": "stream with tools not supported"}})
        events = list(spec["stream"])
        cut = None
        if first and self.options.get("error_at") is not None:
            events = events[:self.options["error_at"]] + [self.spec["error_event"]]
        if first and self.options.get("end_at") is not None:
            events = events[:self.options["end_at"]]
        if first and self.options.get("cut_at") is not None:
            cut = self.options["cut_at"]
            events = events[:cut]
        raw = b"".join(sse(self.provider, e) for e in events)
        size = self.chunk

        async def body_bytes():
            for i in range(0, len(raw), size):
                yield raw[i:i + size]
                await asyncio.sleep(0)
            if cut is not None:
                raise httpx.RemoteProtocolError("peer closed connection without sending complete message body")
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=body_bytes())

    def stream_requests(self) -> list[dict]:
        return [r for r in self.requests if r["body"].get("stream")]


def messages():
    return [{"role": "system", "content": "You are a fixture."}, {"role": "user", "content": "make me a café timer"}]


async def run_turn(server: FakeServer, state=None, history=None, *, until=None, replies=None):
    """The real tool loop against the fake server. Returns (events, rounds, executed calls)."""
    spec = server.spec
    rounds: list[dict] = []
    executed: list[tuple] = []

    async def executor(name, args):
        executed.append((name, args))
        return (replies or REPLIES)[name]

    def client():
        return httpx.AsyncClient(transport=httpx.MockTransport(server.handler))
    events = []
    with patch.object(openai_compatible, "_client", client):
        async with contextlib.aclosing(openai_compatible.turn_events(
                spec["base_url"], spec["model"], "test-key", history if history is not None else messages(),
                tools=TOOLS, tool_executor=executor, rounds=rounds, tool_stream=state, watched=True)) as items:
            async for item in items:
                events.append(item)
                if until and until(item):
                    break
    return events, rounds, executed
