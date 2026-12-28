"""Common API tool loop. Custom and local endpoints use OpenAI-compatible
chat completions. Official Anthropic and OpenAI hosts use native Messages and
Responses transports through core/providers/native_api.py.

Real tool-calling loop added (David's ask 2026-08-31: shared memory +
cross-session awareness "out of the box for all imported AI models both
local and API") — uses the standard OpenAI `tools`/`tool_calls` function-
calling protocol, which most modern local (Ollama, LM Studio, vLLM) and
hosted OpenAI-compatible APIs support. Not every model does, though, so
this degrades gracefully: if the endpoint rejects the `tools` field outright
(some older/smaller local models 400 on an unrecognized param), it retries
once as a plain chat call with no tools rather than failing the whole turn.

num_ctx capping added 2026-09-01 (real incident — a local model loaded with
no cap defaulted to its max context window and its KV cache alone ate
~21GB of RAM). Real bug caught live before this shipped: Ollama 0.33.1's
OpenAI-*compatible* `/v1/chat/completions` silently ignores `num_ctx` in
every shape tried (nested under `options`, top-level per Ollama's own
docs — neither actually changed the loaded context size, verified directly
against a running Ollama instance). Only Ollama's *native* `/api/chat`
endpoint honors it. `_post_chat()` below is the one place that decides:
a detected local Ollama endpoint (core/ollama_client.is_ollama_url) with
num_ctx set routes through `ollama_client.chat_capped()` instead of the
generic HTTP path; everything else (non-Ollama local server, hosted API, or
no num_ctx set) is unaffected and still gets a harmless top-level
`num_ctx` field sent (ignored by servers that don't recognize it).

Fake-tool-call rescue added 2026-09-01 (real incident — a small local test
model, given the hive-mind memory tools, replied with a plain-text JSON
blob shaped exactly like a tool call — `{"name": "search_sessions",
"arguments": {...}}` — instead of using the API's real structured
`tool_calls` field). Some smaller/weaker models understand the *concept*
of calling a tool well enough to produce that shape, but aren't reliable
about actually using the dedicated field for it. `_extract_fake_tool_call()`
below detects that exact pattern (content is a JSON object, its "name" is
one of the tools actually offered this turn — not just anything JSON-
shaped) and rescues it into a real tool call so it actually executes,
instead of the user seeing raw JSON as if it were the model's answer.

Tool rounds kept, 2026-09-22 (prompt-cache audit finding 2): a caller can
pass `rounds`, a list this module appends each tool-calling assistant
message and each tool result to as they happen - the very same dicts sent
in the request. The caller keeps them in its history, so the next turn's
request extends this one exactly (the provider's prompt cache carries over)
and the model still has its earlier tool results. They used to exist only
in this module's local copy of the history and were dropped after every
turn. Appended as they happen, not at the end, so a stopped turn still
records the tools that actually ran.

Streamed tool rounds, 2026-12-02 (David: live Makes drafts for API and local
models): a caller can pass `tool_stream`, a per-model state dict, and the
tool rounds are then streamed requests whose tool calls' argument pieces go
out as runs.tool_input events while the model writes them. The round's reply
is rebuilt to exactly what the plain request returns, and a server that
cannot stream a tool round gets the plain request instead, once; the state
dict remembers it. See core/providers/tool_stream.py.
"""
import asyncio
import base64
import contextlib
import json
import logging
import re
from typing import Awaitable, AsyncIterator, Callable, Optional
from urllib.parse import urlparse

import httpx

from core import make_drafts, ollama_client, runs, tool_registry
from core.providers import native_api, tool_stream as streamed_rounds

logger = logging.getLogger(__name__)

TIMEOUT_SECONDS = 120
MAX_TOOL_ROUNDS = 4  # bounded so a model that keeps calling tools can't loop forever


def _headers(api_key: Optional[str]) -> dict:
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    return headers


def _parse_tool_arguments(raw) -> dict:
    """Real bug found live, 2026-09-01: strict OpenAI spec requires
    `function.arguments` to be a JSON-*encoded string*, but Ollama's native
    tool-calling returns it as an actual dict/object directly — a real
    divergence from the spec, not a hypothetical. Handles both rather than
    assuming the spec-compliant shape and crashing on Ollama's real one."""
    if isinstance(raw, dict):
        return raw
    try:
        return json.loads(raw or "{}")
    except (json.JSONDecodeError, TypeError):
        return {}


def call_quality(fn: dict, tools: Optional[list[dict]], repaired: bool = False) -> str:
    """How well-formed one tool call was (Session Usage and Model Tracking, unit 3): repaired (rescued from
    the reply's text), invalid_json (arguments that are not JSON), unknown_tool (a name this turn did not
    offer), missing_arguments (none given where the tool requires some) or clean. Counted per run, so the
    local and API models most likely to emit broken calls can be compared."""
    if repaired:
        return "repaired"
    raw = fn.get("arguments")
    if isinstance(raw, str) and raw.strip():
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError:
            return "invalid_json"
        if not isinstance(parsed, dict):
            return "invalid_json"
    offered = {t["function"]["name"]: t["function"] for t in tools or [] if t.get("type") == "function"}
    if offered and fn.get("name") not in offered:
        return "unknown_tool"
    required = ((offered.get(fn.get("name")) or {}).get("parameters") or {}).get("required") or []
    if required and not _parse_tool_arguments(raw):
        return "missing_arguments"
    return "clean"


def _extract_fake_tool_call(content: Optional[str], tools: Optional[list[dict]]) -> Optional[dict]:
    """See module docstring. Returns an OpenAI-shaped tool_calls entry if
    `content` is a JSON object naming one of this turn's real tools, else
    None. Deliberately strict — only a known tool name matches, so a real
    answer that happens to start/end with braces (e.g. describing a JSON
    file) is never misread as a tool call."""
    if not tools or not content:
        return None
    stripped = content.strip()
    if not (stripped.startswith("{") and stripped.endswith("}")):
        return None
    try:
        obj = json.loads(stripped)
    except json.JSONDecodeError:
        return None
    if not isinstance(obj, dict):
        return None
    name, args = obj.get("name"), obj.get("arguments")
    if not isinstance(name, str) or not isinstance(args, dict):
        return None
    known_names = {t["function"]["name"] for t in tools if t.get("type") == "function"}
    if name not in known_names:
        return None
    return {"id": f"rescued-{name}", "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}


async def _answer_without_tools(client, base_url: str, api_key: Optional[str], model: str,
                                working_messages: list[dict], num_ctx: Optional[int]) -> tuple[str, Optional[dict]]:
    """When a model spends every tool round calling tools, ask once more
    with tools switched off, so it answers from what it gathered. The
    streaming path used to end with no reply at all (found live 2026-09-25:
    qwen2.5-coder:32b searched four times in a row and the chat got an empty
    answer). A server that rejects the tool history without tools gets the
    old, honest note instead of an error. Returns the answer and that
    call's usage."""
    body = {"model": model, "messages": _request_messages(base_url, model, working_messages + [
        {"role": "user", "content": "[You have used all the tool calls available for this message. "
                                    "Answer now from what you found, without calling any tools.]"}])}
    if num_ctx:
        body["num_ctx"] = num_ctx
    try:
        data = await _post_chat(client, base_url, api_key, body)
    except httpx.HTTPError:
        return "(no response after tool calls)", None
    content = data["choices"][0]["message"].get("content") or ""
    # Still trying to call something: say so plainly rather than show JSON.
    if not content.strip() or _looks_like_call(content):
        return "(no response after tool calls)", data.get("usage")
    return content, data.get("usage")


def _looks_like_call(content: str) -> bool:
    stripped = content.strip()
    return stripped.startswith("{") and '"name"' in stripped and '"arguments"' in stripped


_INVENTED_TURN = re.compile(r"(?:```\s*)?(?:<\|im_start\|>|<tool_response>|<\|?tool|(?:user|assistant|tool|function)\s*(?:\n|:))", re.I)


def _rescue_tool_call(content: Optional[str], tools: Optional[list[dict]]) -> tuple[Optional[dict], Optional[str]]:
    """The fake-tool-call rescue, widened (found live 2026-09-25 on
    qwen2.5-coder:32b): besides a reply that is nothing but the call, accept
    a call that ENDS the reply - after a sentence, repeated, or in a ```json
    fence. Returns (call, the text before it), or (None, None).

    Still strict where it matters: the object must name one of this turn's
    real tools with an object of arguments, and nothing but more copies of
    it, fences and whitespace may follow - so an answer that merely shows
    some JSON mid-reply is left alone."""
    whole = _extract_fake_tool_call(content, tools)
    if whole or not tools or not content or len(content) > 20000:
        return whole, None
    decoder = json.JSONDecoder()
    found = []  # (start, end, call)
    at = content.find("{")
    while at != -1:
        try:
            obj, end = decoder.raw_decode(content, at)
        except json.JSONDecodeError:
            at = content.find("{", at + 1)
            continue
        call = _extract_fake_tool_call(json.dumps(obj), tools) if isinstance(obj, dict) else None
        if call:
            found.append((at, end, call))
        at = content.find("{", end)
    if not found:
        return None, None
    # A model that writes its call as text can then run on and invent the
    # next turn itself - "user", a <tool_response> with a made-up result -
    # instead of stopping (seen live on qwen2.5-coder:32b with a 4096-token
    # context). The invented part is discarded, never trusted: the real tool
    # runs instead.
    for index, (start, end, call) in enumerate(found):
        if _INVENTED_TURN.match(content[end:].lstrip()):
            content = content[:end]
            found = found[:index + 1]
            break

    def filler(text: str) -> bool:
        return not text.replace("```json", "").replace("```", "").strip()

    # Walk back from the end over calls separated only by filler.
    tail_start = None
    cursor = len(content)
    for start, end, call in reversed(found):
        if not filler(content[end:cursor]):
            break
        if found[-1][2]["function"] != call["function"]:
            break  # a different call earlier on is not a repeat of this one
        tail_start, cursor = start, start
    if tail_start is None:
        return None, None
    prose = content[:tail_start].rstrip()
    if prose.endswith("```json"):
        prose = prose[: -len("```json")].rstrip()
    elif prose.endswith("```"):
        prose = prose[:-3].rstrip()
    return found[-1][2], (prose or None)


def _without_tool_rounds(messages: list[dict]) -> list[dict]:
    """The text-only view of a history, for the no-tools fallback below: an
    endpoint that rejects the `tools` field may reject tool-role messages
    too, and a fallback that used to work must not start failing because
    the history now carries tool rounds."""
    plain = []
    for m in messages:
        if m.get("role") == "tool":
            continue
        if m.get("tool_calls"):
            if m.get("content"):
                plain.append({"role": m["role"], "content": m["content"]})
            continue
        plain.append(m)
    return plain


# Prompt-cache audit finding 5 (2026-09-22), laid out as Hermes's
# agent/prompt_caching.py does for envelope routes. OpenAI, DeepSeek and local
# servers reuse a cached prefix on their own; an Anthropic model reached through
# OpenRouter caches only where the request carries a cache_control marker, and
# JARVIS sent none, so every turn re-billed the whole conversation.
_CACHE_MARKER = {"type": "ephemeral"}
_MAX_CACHE_MARKERS = 4  # the most one Anthropic request accepts


def _needs_cache_markers(base_url: str, model: str) -> bool:
    host = (urlparse(base_url or "").hostname or "").lower()
    on_openrouter = host == "openrouter.ai" or host.endswith(".openrouter.ai")
    return on_openrouter and "claude" in (model or "").lower()


def _can_carry_marker(message: dict) -> bool:
    # Only inside a content part: OpenRouter hangs on a marker on a role:tool
    # envelope and ignores one on an empty assistant turn, so a message with no
    # text (a tool call) gets none rather than wasting one of the four.
    content = message.get("content")
    if isinstance(content, str):
        return content != ""
    return isinstance(content, list) and any(isinstance(part, dict) and part.get("type") == "text" for part in content)


def _marked(message: dict) -> dict:
    content = message["content"]
    if isinstance(content, str):
        parts = [{"type": "text", "text": content, "cache_control": dict(_CACHE_MARKER)}]
    else:
        parts = list(content)
        index = max(i for i, part in enumerate(parts) if isinstance(part, dict) and part.get("type") == "text")
        parts[index] = {**parts[index], "cache_control": dict(_CACHE_MARKER)}
    return {**message, "content": parts}


def _request_messages(base_url: str, model: str, messages: list[dict]) -> list[dict]:
    """The messages as this request sends them. Unchanged except for an
    Anthropic model on OpenRouter, which gets a marker on the system message
    (covering the tool list too, which renders before it) and on each of the
    last three messages, so every turn reads what the previous one cached.
    A copy: markers never reach the stored history, which stays
    byte-comparable from turn to turn."""
    if not _needs_cache_markers(base_url, model):
        return messages
    marked = list(messages)
    used = 0
    if marked and marked[0].get("role") == "system" and _can_carry_marker(marked[0]):
        marked[0] = _marked(marked[0])
        used = 1
    carriers = [i for i, m in enumerate(marked) if m.get("role") != "system" and _can_carry_marker(m)]
    for i in carriers[-(_MAX_CACHE_MARKERS - used):]:
        marked[i] = _marked(marked[i])
    return marked


def _record(working_messages: list[dict], rounds: Optional[list[dict]], message: dict) -> None:
    working_messages.append(message)
    if rounds is not None:
        rounds.append(message)


_ssl_context = None


def _client() -> httpx.AsyncClient:
    """An HTTP client for one turn, on one shared TLS context. Building a client otherwise builds a TLS context
    and loads the CA bundle, about 11 ms on the event loop for every model call (100-bot scale test,
    2026-11-10). httpx.create_ssl_context() with no arguments is exactly what a default client builds."""
    global _ssl_context
    if _ssl_context is None:
        _ssl_context = httpx.create_ssl_context()
    return httpx.AsyncClient(timeout=TIMEOUT_SECONDS, verify=_ssl_context)


def refuses_tools(response: httpx.Response) -> bool:
    """Did this server turn the request down because of its tools? 400 and 422 as always; OpenRouter says it with a 404 ("No
    endpoints found that support tool use"), others with a 501. A 404 about anything else stays an error."""
    if response.status_code in (400, 422):
        return True
    return response.status_code in (404, 501) and _names_tools(response, "support")


def _names_tools(response: httpx.Response, also: str = "") -> bool:
    try:
        said = response.text.lower()
    except httpx.ResponseNotRead:
        return False
    # A request too long or a tool described wrongly names tools too: that is not a model without them.
    return also in said and bool(re.search(r"\btools?\b|function.?call", said)) and not re.search(
        r"context.?(length|window|size)|too (long|large|many)|tools?\[\d|schema", said)


class CannotUseTools(RuntimeError):
    """The model's server refused Kairos's tools, and a plain answer would only pretend that the work was done."""


# A refusal of tools in a chat: the reply is words only, and both sides are told (a "Done, I sent it." used to go out).
NO_TOOLS_LINE = ("_This model's server did not accept Kairos's tools, so this answer is words only: nothing was looked up, "
                 "changed or sent._\n\n")
_NO_TOOLS_NOTE = ("[You have no tools in this reply, whatever the instructions above say about them. You cannot look anything up, "
                  "change or send anything. Never say that you did or will do so; answer from what is in the conversation, and "
                  "say plainly what you cannot do here.]")


def _told_without_tools(messages: list[dict]) -> list[dict]:
    """The text-only history, with the note in its system text (some servers take only one system message, the first)."""
    plain = _without_tool_rounds(messages)
    if plain and plain[0].get("role") == "system" and isinstance(plain[0].get("content"), str):
        return [{**plain[0], "content": f"{plain[0]['content']}\n\n{_NO_TOOLS_NOTE}"}, *plain[1:]]
    return [{"role": "system", "content": _NO_TOOLS_NOTE}, *plain]


async def _post_chat(client: httpx.AsyncClient, base_url: str, api_key: Optional[str], body: dict) -> dict:
    """The one place num_ctx capping actually gets applied — see module
    docstring. `body` may carry a `num_ctx` key; it's popped here rather
    than left in the JSON sent to non-Ollama servers verbatim, since this
    function is the boundary that decides which transport handles it."""
    num_ctx = body.pop("num_ctx", None)
    if native_api.mode(base_url):
        return await native_api.post(client, base_url, body["model"], api_key,
                                     body["messages"], body.get("tools"), max_tokens=body.get('max_tokens'))
    if num_ctx and ollama_client.is_ollama_url(base_url):
        return await ollama_client.chat_capped(
            body["model"], body["messages"], num_ctx, tools=body.get("tools"), base_url=base_url,
        )
    if num_ctx:
        body["num_ctx"] = num_ctx  # harmless best-effort for non-Ollama servers
    resp = await client.post(f"{base_url}/chat/completions", headers=_headers(api_key), json=body)
    resp.raise_for_status()
    return resp.json()


def _streams_tools(base_url: str, num_ctx: Optional[int]) -> bool:
    """Can this endpoint's tool rounds be streamed? All but a capped Ollama endpoint, which goes through Ollama's own
    /api/chat (see _post_chat) and hands a tool call over whole anyway."""
    return bool(native_api.mode(base_url)) or not (num_ctx and ollama_client.is_ollama_url(base_url))


def _stream_round(client: httpx.AsyncClient, base_url: str, api_key: Optional[str], body: dict, out: dict,
                  round_num: int) -> AsyncIterator[str | tuple]:
    """The streamed form of _post_chat for a tool round: yields text and (call id, tool name, argument piece) and puts what
    _post_chat would have returned in out["data"]. The same transport choice and the same num_ctx handling."""
    num_ctx = body.pop("num_ctx", None)
    if native_api.mode(base_url):
        return native_api.stream(client, base_url, body["model"], api_key, body["messages"], body.get("tools"), out,
                                 max_tokens=body.get('max_tokens'))
    if num_ctx:
        body["num_ctx"] = num_ctx
    return streamed_rounds.compat_stream(client, f"{base_url}/chat/completions", _headers(api_key), body, out, round_num)


async def run_turn(base_url: str, model: str, api_key: Optional[str], messages: list[dict],
                    tools: Optional[list[dict]] = None, tool_executor: Optional[Callable[[str, dict], Awaitable[str]]] = None,
                    on_usage: Optional[Callable[[dict], None]] = None, num_ctx: Optional[int] = None,
                    rounds: Optional[list[dict]] = None, supports_images: bool = False, watched: bool = False) -> str:
    """Non-streaming chat completion, with an optional bounded tool-calling
    loop (David's ask 2026-08-31 — see module docstring): the whole reply of
    turn_events(stream=False). Without `tools`, one plain request.

    on_usage (David's ask 2026-09-01, per-model token usage on Home) fires
    with the raw `usage` object from any response that includes one —
    best-effort, since not every OpenAI-compatible server returns usage on
    every call; a server that never does simply never reports usage, same
    honest-degradation posture as the tools fallback above.

    num_ctx: see module docstring — applied by _post_chat().
    rounds: see module docstring."""
    return "".join([chunk async for chunk in runs.text_only(turn_events(
        base_url, model, api_key, messages, tools=tools, tool_executor=tool_executor,
        on_usage=on_usage, num_ctx=num_ctx, rounds=rounds, stream=False, supports_images=supports_images, watched=watched,
    ))])


def run_turn_stream(base_url: str, model: str, api_key: Optional[str], messages: list[dict],
                    tools: Optional[list[dict]] = None, tool_executor: Optional[Callable[[str, dict], Awaitable[str]]] = None,
                    on_usage: Optional[Callable[[dict], None]] = None, num_ctx: Optional[int] = None,
                    rounds: Optional[list[dict]] = None, supports_images: bool = False) -> AsyncIterator[str]:
    """Yield the final text from the streamed turn."""
    return runs.text_only(turn_events(base_url, model, api_key, messages, tools=tools, tool_executor=tool_executor,
                                      on_usage=on_usage, num_ctx=num_ctx, rounds=rounds,
                                      supports_images=supports_images))


def _tool_ok(result) -> bool:
    """JARVIS's own tools answer "Not run: ..." when they refuse, and an MCP
    call that fails answers "Tool error: ..."; anything else is a result."""
    text = result.text if isinstance(result, tool_registry.ToolResult) else str(result)
    return not text.startswith(("Not run:", "Not opened:", "Not pressed:", "Not typed:",
                                "Stopped before pressing", "Tool error:"))


def _tool_messages(result, supports_images: bool, provider: str | None) -> tuple[str, list[dict]]:
    if not isinstance(result, tool_registry.ToolResult):
        return str(result), []
    if not result.images or not supports_images:
        return tool_registry.without_images(result), []
    from core.providers import picture_parts
    parts = [picture_parts.image_part("image/jpeg" if image.startswith(b"\xff\xd8") else "image/png",
                                      base64.b64encode(image).decode(), provider)
             for image in result.images]
    return result.text, [{"role": "user", "content": parts}]


# Screenshot history (vault: "Agents - Computer-Use Upgrade from cua (Build
# Spec)" 5.2, checked 2026-10-22): every computer result added an image
# message, kept in the history and in the saved tool rounds a reconnect
# replays, so a long computer session resent every screenshot it ever took.
# Only the newest KEPT_SCREENSHOTS stay; older ones become a short note. The
# note changes the history from that point, so the provider's cached prefix
# is reused only up to it: the price of not resending the images.
KEPT_SCREENSHOTS = 3
SCREENSHOT_REMOVED = "(earlier screenshot removed)"
_IMAGE_PARTS = ("image", "image_url", "input_image")


def _is_screenshot(message: dict) -> bool:
    """A tool result's image message (_tool_messages): images only. A person's
    attached images always come with their text, so they are never matched."""
    content = message.get("content")
    return (message.get("role") == "user" and isinstance(content, list) and bool(content)
            and all(isinstance(part, dict) and part.get("type") in _IMAGE_PARTS for part in content))


def _trim_screenshots(messages: list[dict], keep: int = KEPT_SCREENSHOTS) -> int:
    """Replace all but the newest `keep` screenshot messages, in place (the
    same dicts are the kept rounds and the brain's history). Returns how many."""
    shots = [message for message in messages if _is_screenshot(message)]
    for message in shots[:max(0, len(shots) - keep)]:
        message["content"] = SCREENSHOT_REMOVED
    return max(0, len(shots) - keep)


async def turn_events(base_url: str, model: str, api_key: Optional[str], messages: list[dict],
                      tools: Optional[list[dict]] = None, tool_executor: Optional[Callable[[str, dict], Awaitable[str]]] = None,
                      on_usage: Optional[Callable[[dict], None]] = None, num_ctx: Optional[int] = None,
                      rounds: Optional[list[dict]] = None, stream: bool = True,
                      _tally: Optional[dict] = None, supports_images: bool = False,
                      tool_stream: Optional[dict] = None, watched: bool = False) -> AsyncIterator[runs.RunEvent]:
    """One turn as typed events (core/runs.py): text, each tool call started
    and finished, one usage event per provider call that reported usage
    (2026-10-05: a turn used to keep only its last call's, so tool turns
    under-counted), then RESULT. With tool_stream, text deltas and drafted
    arguments go out as they arrive. An interim boundary marks any visible
    prose from a round that proceeds to a tool call or has to be retried.

    on_usage, rounds: see run_turn's docstring.
    stream: False for a caller that wants the whole reply (run_turn, a task,
    a channel message): a turn without tools, and the fallback when a server
    rejects them, is then one plain request rather than a token stream.
    watched: a person reads this reply as it comes. Only then does a server that refuses tools still get a plain request,
    and both are told; work nobody watches, and a turn in which a tool has run, end with CannotUseTools instead.
    tool_stream: see the module docstring. None (the default): tool rounds
    are plain requests, as they always were.
    num_ctx: see module docstring. The streamed plain branch below is SSE-
    based and can't go through _post_chat()/chat_capped() — for a detected
    capped-Ollama endpoint, or a native API, it instead makes one
    non-streamed call and yields the whole reply at once (correctness over
    token-by-token smoothness for that specific case)."""
    tally = _tally if _tally is not None else {"calls": 0, "reported": 0}

    def account(raw: Optional[dict]) -> Optional[runs.RunEvent]:
        """One provider call made: its usage as an event, when it said."""
        tally["calls"] += 1
        if not raw:
            return None
        tally["reported"] += 1
        if on_usage:
            on_usage(raw)
        return runs.usage_event(raw)

    def finished() -> runs.RunEvent:
        return runs.result(tally["reported"] == tally["calls"])

    if not tools:
        if not stream or native_api.mode(base_url) or (num_ctx and ollama_client.is_ollama_url(base_url)):
            body = {"model": model, "messages": _request_messages(base_url, model, messages)}
            if num_ctx:
                body["num_ctx"] = num_ctx
            async with _client() as client:
                data = await _post_chat(client, base_url, api_key, body)
            usage = account(data.get("usage"))
            if usage:
                yield usage
            content = data["choices"][0]["message"].get("content") or ""
            if content:
                yield runs.text(content)
            yield finished()
            return

        stream_body = {"model": model, "messages": _request_messages(base_url, model, messages), "stream": True,
                       "stream_options": {"include_usage": True}}
        reported = None
        async with _client() as client:
            async with client.stream(
                "POST", f"{base_url}/chat/completions", headers=_headers(api_key), json=stream_body,
            ) as resp:
                resp.raise_for_status()
                async for line in resp.aiter_lines():
                    if not line.startswith("data: "):
                        continue
                    payload = line[len("data: "):].strip()
                    if payload == "[DONE]":
                        break
                    chunk = json.loads(payload)
                    # The last report wins: a server that repeats a running
                    # total on later chunks must not be counted twice.
                    if chunk.get("usage"):
                        reported = chunk["usage"]
                    choices = chunk.get("choices") or []
                    delta = choices[0]["delta"].get("content") if choices else None
                    if delta:
                        yield runs.text(delta)
        usage = account(reported)
        if usage:
            yield usage
        yield finished()
        return

    working_messages = list(messages)
    steps = 0       # tools that have run in this turn
    async with _client() as client:
        for round_num in range(MAX_TOOL_ROUNDS):
            _trim_screenshots(working_messages)
            body = {"model": model, "messages": _request_messages(base_url, model, working_messages), "tools": tools}
            if num_ctx:
                body["num_ctx"] = num_ctx
            data = None
            streamed_text = pending_text = False
            if tool_stream is not None and tool_stream.get("ok", True) and _streams_tools(base_url, num_ctx):
                # Streamed: the pieces of a call core/make_drafts.py drafts go out as the model writes them.
                out: dict = {}
                opened: dict[str, str] = {}
                try:
                    async with contextlib.aclosing(_stream_round(client, base_url, api_key, dict(body), out,
                                                                 round_num)) as pieces:
                        async for piece in pieces:
                            if isinstance(piece, str):
                                streamed_text = pending_text = True
                                yield runs.text(piece)
                                continue
                            call_id, name, fragment = piece
                            if pending_text:
                                yield runs.interim()
                                pending_text = False
                            if call_id not in opened:
                                if not make_drafts.wanted(name):
                                    continue
                                opened[call_id] = name
                            yield runs.tool_input(call_id, name, fragment)
                    data = out["data"]
                except Exception as exc:
                    if not streamed_rounds.falls_back(exc):
                        raise
                    # This server cannot stream a tool round: today's plain request instead, and no more streams
                    # for this model in this session.
                    tool_stream["ok"] = False
                    if pending_text:
                        yield runs.interim()
                    streamed_text = pending_text = False
                    logger.info("Tool round not streamed for %s (%s); asking again without streaming", model,
                                type(exc).__name__)
                    for call_id, name in opened.items():
                        yield runs.tool_input_dropped(call_id, name)
            try:
                if data is None:
                    data = await _post_chat(client, base_url, api_key, body)
            except httpx.HTTPStatusError as e:
                if refuses_tools(e.response):
                    if steps or not watched:
                        if not _names_tools(e.response):
                            raise       # something else is wrong with the request: its own words
                        done = f" {steps} step{'s' if steps != 1 else ''} of this work ran before that; the rest did not." if steps else ""
                        raise CannotUseTools("This model cannot use tools, so it cannot do this work. Pick another model for it."
                                             + done) from e
                    # This endpoint doesn't understand `tools` at all — retry
                    # once, plain, rather than failing the turn outright.
                    logger.warning("%s refused Kairos's tools (%s); answering in words only", model, e.response.status_code)
                    told = False    # said with the answer's first word: a request wrong for another reason fails with its own
                    async with contextlib.aclosing(turn_events(
                            base_url, model, api_key, _told_without_tools(working_messages),
                            tools=None, on_usage=on_usage, num_ctx=num_ctx, stream=stream, _tally=tally,
                            supports_images=supports_images)) as plain:
                        async for item in plain:
                            if item.kind is runs.EventKind.TEXT and not told:
                                told = True
                                yield runs.text(NO_TOOLS_LINE)
                            yield item
                    return
                raise

            usage = account(data.get("usage"))
            if usage:
                yield usage
            message = data["choices"][0]["message"]
            tool_calls = message.get("tool_calls")
            repaired = False
            if not tool_calls and tool_executor:
                rescued, prose = _rescue_tool_call(message.get("content"), tools)
                if rescued:
                    repaired = True
                    tool_calls = [rescued]
                    message = {"role": "assistant", "content": prose, "tool_calls": tool_calls}
            if not tool_calls or not tool_executor:
                content = message.get("content") or ""
                if content and not streamed_text:
                    yield runs.text(content)
                yield finished()
                return

            if stream and not streamed_text and message.get("content"):
                yield runs.text(message["content"])
                pending_text = True
            if pending_text:
                yield runs.interim()
            _record(working_messages, rounds, message)
            answered, running = 0, False
            try:
                for call in tool_calls:
                    fn = call["function"]
                    args = _parse_tool_arguments(fn.get("arguments"))
                    call_id = call.get("id") or f"call-{round_num}-{answered}"
                    yield runs.tool_started(call_id, fn["name"], args, quality=call_quality(fn, tools, repaired))
                    running = True
                    result = await tool_executor(fn["name"], args)
                    running = False
                    steps += 1
                    answer_text, image_messages = _tool_messages(result, supports_images, native_api.mode(base_url))
                    _record(working_messages, rounds, {
                        "role": "tool",
                        "tool_call_id": call["id"],
                        "content": answer_text,
                    })
                    for image_message in image_messages:
                        _record(working_messages, rounds, image_message)
                    answered += 1
                    yield runs.tool_finished(call_id, _tool_ok(result), answer_text)
            except (asyncio.CancelledError, GeneratorExit):
                # Stopped mid-round. Every call the model made still gets an
                # answer in the kept history, saying what is known, so the
                # next turn's request is one a provider accepts.
                for index, call in enumerate(tool_calls[answered:]):
                    note = ("Stopped: the turn was stopped while this tool was running; it may or may not have finished."
                            if index == 0 and running else "Not run: the turn was stopped first.")
                    _record(working_messages, rounds, {"role": "tool", "tool_call_id": call["id"], "content": note})
                raise
        # Ran out of rounds without a final answer (every round called a
        # tool): this used to end the stream with nothing at all.
        _trim_screenshots(working_messages)
        content, raw = await _answer_without_tools(client, base_url, api_key, model, working_messages, num_ctx)
        usage = account(raw)
        if usage:
            yield usage
        yield runs.text(content)
        yield finished()
