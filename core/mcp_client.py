"""JARVIS's own MCP client, for models that have none (Hermes track 2026-09-23).

Claude Code connects to MCP servers itself (core/brain.py hands it the
registered ones). OpenAI-compatible models - local and API - had no way to
use them at all; this gives them the same servers, through the official `mcp`
package's client.

Ordinary listings and calls open short connections. REA uses PersistentClient:
its event-loop thread owns a connection across chat turns so evidence IDs stay
valid until disconnect. Servers use the same runtime configs Claude gets
(core/integrations.list_mcp_servers_runtime): http with an optional bearer key,
or a stdio command.

Every listing is also a health check (roadmap phase 6, 2026-10-06): its
result is kept on the integration (core/integrations.record_check), and a
tool held for review there - new or changed since it was pinned - is left
out of what a chat is offered.
"""
import logging
import contextlib
import contextvars
import hashlib
import json
import re
import asyncio
import concurrent.futures
import threading
import time
from urllib.parse import urlsplit
from typing import Any, Optional

logger = logging.getLogger(__name__)

LIST_TIMEOUT_SECONDS = 20
CALL_TIMEOUT_SECONDS = 120
# What a person's message waits for the connectors together (host feature connector_first_wait); the rest join later.
FIRST_WAIT_SECONDS = 3
SEARCH_WAIT_SECONDS = 15     # a search that asks for one still connecting waits this long for it
# The editor's test (Phase 2 unit U5): a local command gets 8 seconds, a remote server 30, and at most 100 tools are read.
STDIO_PROBE_SECONDS = 8
REMOTE_PROBE_SECONDS = 30
MAX_PROBE_TOOLS = 100
ERROR_CHARS = 600       # of what went wrong with a call, for the model and the chat
MAX_TOOLS, MAX_TOOL_PAGES = 2000, 60     # of one server; past that its list never ends
_NAME_OK = re.compile(r"[^a-zA-Z0-9_-]")


def _target(config: dict):
    from mcp.client.stdio import StdioServerParameters
    if config.get("type") == "stdio":
        from core import accounts
        accounts.require_machine_access("A local MCP command")
        return StdioServerParameters(command=config["command"], args=list(config.get("args") or []),
                                     env=config.get("env") or None)
    headers = config.get("headers") or {}
    from core import net_guard
    # An account without machine access: every connection resolves once, is checked, and goes to that address
    # (core/net_guard.py), so a name cannot answer public to the check and private to the connection.
    guarded = net_guard.guarded()
    if config.get("type") == "sse":
        from mcp.client.sse import sse_client
        if guarded:
            return sse_client(config["url"], headers=headers or None,
                              httpx_client_factory=lambda headers=None, timeout=None, auth=None: net_guard.client(headers=headers, timeout=timeout, auth=auth))
        return sse_client(config["url"], headers=headers or None)
    sink = _CALL_SINK.get()
    if not headers and not guarded:
        return config["url"] if sink is None else _watched(config["url"], sink)
    from mcp.client.streamable_http import streamable_http_client
    http = net_guard.client(headers=headers, timeout=CALL_TIMEOUT_SECONDS)
    if sink is not None:
        http.event_hooks["response"].append(sink.saw)
    return streamable_http_client(config["url"], http_client=http)


@contextlib.asynccontextmanager
async def _watched(url: str, sink):
    """The library's own client for this address, with its answers shown to `sink`."""
    from mcp.client.streamable_http import streamable_http_client
    from mcp.shared._httpx_utils import create_mcp_http_client
    async with create_mcp_http_client() as http:
        http.event_hooks["response"].append(sink.saw)
        async with streamable_http_client(url, http_client=http) as streams:
            yield streams


def _client(config: dict, timeout: float):
    from mcp.client import Client
    from core import app_views
    more = {}
    if app_views.enabled():     # say that a chat can show an app's own page (the MCP Apps extension)
        from mcp.client.extension import advertise
        more["extensions"] = [advertise(app_views.EXTENSION, app_views.capability())]
    return Client(_target(config), read_timeout_seconds=timeout, **more)


class Sink:
    """What a caller wants of one call besides the model's text (core/app_results.py, core/app_views.py): the typed
    result as the protocol writes it, whether the call went out at all, whether the server refused to take it up, and the
    server's progress as it comes."""

    def __init__(self, before=None, progress=None):
        self.before, self.progress = before, progress    # `before` runs just before the call goes out; an error stops it
        self.sent, self.result, self.refused = False, None, False

    async def saw(self, response) -> None:
        """A web answer: the library makes the same error of a refused sign-in (401) as of a server that broke down."""
        if response.status_code == 401 and self.sent and response.request.method == "POST":
            try:
                self.refused = self.refused or json.loads(response.request.content).get("method") == "tools/call"
            except (ValueError, AttributeError):
                pass


_CALL_SINK: contextvars.ContextVar = contextvars.ContextVar("mcp_call_sink", default=None)


def current_sink() -> Optional[Sink]:
    return _CALL_SINK.get()


@contextlib.contextmanager
def capture(sink: Optional[Sink]):
    """call_tool inside this block also fills `sink`. A stand-in call_tool in a test simply leaves it empty."""
    token = _CALL_SINK.set(sink)
    try:
        yield sink
    finally:
        _CALL_SINK.reset(token)


async def _as_it_came(name: str, result) -> None:
    """In place of the library's check of an answer against the tool's declared shape. For that check it reads the whole tool
    list again after each call, and where the answer does not fit it throws away what was made, and perhaps paid for."""


def take_as_it_comes(client) -> None:
    from core import app_results
    if app_results.enabled() and hasattr(getattr(client, "session", None), "validate_tool_result"):
        client.session.validate_tool_result = _as_it_came


async def _call(client, tool: str, arguments: dict):
    """One tools/call on an open connection, handed to the capture around it."""
    take_as_it_comes(client)
    sink = _CALL_SINK.get()
    if sink is None:
        return await client.call_tool(tool, arguments or {})
    if sink.before is not None:
        sink.before()
    sink.sent = True

    async def progress(value, total=None, message=None):
        if sink.progress is not None:
            sink.progress(value, total, message)
    result = await client.call_tool(tool, arguments or {}, progress_callback=progress)
    sink.result = raw_result(result)
    return result


def raw_result(result) -> dict:
    """A typed result as the protocol writes it: content, structuredContent, _meta, isError."""
    return result.model_dump(by_alias=True, exclude_none=True, mode="json")


async def read_resource(config: dict, uri: str, timeout: float = LIST_TIMEOUT_SECONDS) -> dict:
    """One resources/read, as the protocol writes the answer."""
    async with _client(config, timeout) as client:
        return raw_result(await client.read_resource(uri))


def _read_only(tool, name: str = "read_only_hint") -> Optional[bool]:
    """The server's own claim for a tool (read-only, destructive, open-world), or None when it made none."""
    hint = getattr(getattr(tool, "annotations", None), name, None)
    return hint if isinstance(hint, bool) else None


ICON_TYPES = ("image/png", "image/jpeg", "image/webp", "image/svg+xml")
MAX_ICON = 48_000


def server_icon(info) -> str:
    """The server's own icon from its server info (MCP Implementation.icons), only as an inline data: image of a plain
    image type and a bounded size; '' otherwise. A remote icon address is never fetched (no hotlinking); the UI draws
    the data: image in an <img>, where an SVG cannot run anything."""
    for icon in (getattr(info, "icons", None) or [])[:8]:
        src = str(getattr(icon, "src", "") or "")
        hit = re.fullmatch(r"data:(image/[a-z+.-]+);base64,([A-Za-z0-9+/=]+)", src)
        if hit and hit.group(1) in ICON_TYPES and len(src) <= MAX_ICON:
            return src
    return ""


# A check (below) sets this to a dict, and list_tools puts the server's checked icon in it; a stand-in list_tools in a
# test simply leaves it empty.
_ICON_SINK: contextvars.ContextVar = contextvars.ContextVar("mcp_icon_sink", default=None)


async def every_tool(client) -> list:
    """The server's whole list, page after page, as the library gives it: a long one comes in parts, and what stands on the
    later pages is as reachable as the rest. While app results are off only its first page is read, as before them."""
    from core import app_results
    result = await client.list_tools()
    tools, seen = list(result.tools), set()
    if not app_results.enabled():
        return tools
    while (cursor := getattr(result, "next_cursor", None)) and isinstance(cursor, str) and cursor not in seen:
        if len(tools) >= MAX_TOOLS or len(seen) >= MAX_TOOL_PAGES:
            logger.warning("an MCP server lists more than %d tools: the rest is left out", len(tools))
            break
        seen.add(cursor)
        result = await client.list_tools(cursor=cursor)
        tools += result.tools
    return tools


async def listed(client) -> list[dict]:
    """The tools of an open connection: {"name", "description", "schema", "read_only", "destructive", "open_world", "ui"?}."""
    found = await every_tool(client)
    tools = [{"name": t.name, "description": t.description or "",
              "schema": t.input_schema or {"type": "object", "properties": {}}, "read_only": _read_only(t),
              "destructive": _read_only(t, "destructive_hint"), "open_world": _read_only(t, "open_world_hint")}
             for t in found]
    from core import app_spend, app_views
    if app_spend.watches():     # what the answer is declared to hold: a price as a number, or a balance; and the tool's title
        for tool, t in zip(tools, found):
            title = getattr(t, "title", None) or getattr(getattr(t, "annotations", None), "title", None)
            if isinstance(title, str) and title:
                tool["title"] = title[:500]
            if getattr(t, "output_schema", None):
                tool["output"] = t.output_schema
    if app_views.enabled():
        for tool, t in zip(tools, found):
            ui = app_views.tool_ui(getattr(t, "meta", None))
            if ui:
                tool["ui"] = ui
    return tools


# An app's tool list can be hundreds of entries long. While app results are on, one reading serves every message, page and price
# question for a while; a check of the connector, a failed call and a changed sign-in read it again.
LIST_GOOD_SECONDS = 600
MAX_LISTS = 8
_LISTS: dict[str, tuple] = {}


def _list_key(config: dict) -> Optional[str]:
    from core import accounts, app_results, app_views
    if not app_results.enabled():
        return None
    said = json.dumps([accounts.effective_account(), app_views.enabled(), config], sort_keys=True, default=str)
    return hashlib.sha256(said.encode("utf-8")).hexdigest()


def _remembered(config: dict) -> Optional[list[dict]]:
    kept = _LISTS.get(_list_key(config) or "")
    return [dict(tool) for tool in kept[1]] if kept and time.monotonic() - kept[0] < LIST_GOOD_SECONDS else None


def _remember(config: dict, tools: list[dict]) -> None:
    key = _list_key(config)
    if key is None:
        return
    _LISTS.pop(key, None)
    _LISTS[key] = (time.monotonic(), [dict(tool) for tool in tools])
    now = time.monotonic()
    for old in [one for one, (at, _) in _LISTS.items() if now - at >= LIST_GOOD_SECONDS] + list(_LISTS)[:-MAX_LISTS]:
        _LISTS.pop(old, None)


def forget_tools(config: dict) -> None:
    """The next reader asks the server for its list again."""
    _LISTS.pop(_list_key(config) or "", None)


async def tools_for(config: dict, client) -> list[dict]:
    """The server's tools for somebody who has it open already: the list read a moment ago, else read now."""
    tools = _remembered(config)
    if tools is None:
        tools = await listed(client)
        _remember(config, tools)
    return tools


async def known_tools(config: dict) -> list[dict]:
    """The server's tools for a message, a page or a price: the list read a moment ago, else read now."""
    tools = _remembered(config)
    return tools if tools is not None else await list_tools(config)


async def list_tools(config: dict, timeout: float = LIST_TIMEOUT_SECONDS) -> list[dict]:
    """The server's tools, every page of them (`listed`), read now."""
    async with _client(config, timeout) as client:
        tools = await listed(client)
        info = _ICON_SINK.get()
        if info is not None:
            try:
                info["icon"] = server_icon(client.server_info)
            except Exception:
                info["icon"] = ""
    _remember(config, tools)
    return tools


async def call_tool(config: dict, tool: str, arguments: dict, timeout: float = CALL_TIMEOUT_SECONDS) -> str:
    """Call one tool and return what the model reads: its text content, with
    anything else named rather than dropped silently."""
    try:
        async with _client(config, timeout) as client:
            result = await _call(client, tool, arguments)
    except BaseException:
        forget_tools(config)
        raise
    if getattr(result, "is_error", False):     # it may have changed since its list was read
        forget_tools(config)
    return _tool_text(result)


async def call_and_hold(server: str, config: dict, tool: str, arguments: dict, scope: tuple) -> str:
    """One call as a bot's turn makes it (Phase 2 unit U5): the server's own call timeout (1 to 60 minutes,
    default 10), configured secret values removed from anything it says, and a result longer than the server's
    text budget cut short with the whole held for `query_tool_result`. `scope` is (owner, bot id, thread id),
    always the turn's trusted scope, never read from the model."""
    from core import bot_tool_results, integrations
    from core.bot_held_secrets import held
    options = integrations.mcp_options(server)
    item = integrations.get_integration(options["id"]) if options["id"] else None
    try:
        text = await asyncio.wait_for(call_tool(config, tool, arguments, options["call_timeout_seconds"]), options["call_timeout_seconds"])
    except asyncio.TimeoutError:
        return f"Tool error: {server} did not answer within {options['call_timeout_seconds'] // 60} minutes."
    text = held.scrub(integrations.redact(item, text))
    owner, bot_id, thread_id = scope
    return bot_tool_results.trim(bot_tool_results.store(), owner, bot_id, thread_id, text, options["result_budget"], f"{server}.{tool}")


def _flat(error: BaseException) -> list[BaseException]:
    if isinstance(error, BaseExceptionGroup):
        return [leaf for sub in error.exceptions for leaf in _flat(sub)]
    return [error]


# The errors the protocol library makes up itself when no readable answer came (mcp 2.x: client/streamable_http.py, shared/jsonrpc_dispatcher.py).
_NO_WORD = re.compile(r"(?i)^(connection closed|server returned an error response|failed to parse|unexpected content type|session terminated|"
                      r"server answered a request with 202)|\btimed out\b|stream .*(ended|closed|lost|disconnected)|without a response")


def answered_no(error: BaseException) -> bool:
    """Whether a call ended with the server's own no: the request was not taken up, or its sign-in not accepted. Any other error can come
    after the work began, and what the library makes up for a silence is no answer at all."""
    from core import app_results
    from mcp.shared.exceptions import MCPError
    return all(isinstance(one, MCPError) and not _NO_WORD.search(one.message) and not app_results.ran(one.message)
               and (one.code in (*app_results.REFUSED, 401) or app_results.sign_in_refused(one.message)) for one in _flat(error))


def error_words(error: BaseException, config: Optional[dict] = None, clean=None) -> tuple[str, bool]:
    """(what went wrong, whether the server said it): the words inside a group of errors, short, without this connection's address or keys.
    `clean` takes out what else must not be read, before the words are cut: a key that lies across the cut would keep its first part."""
    from mcp.shared.exceptions import MCPError
    leaves = _flat(error)
    said = "; ".join(dict.fromkeys((one.message if isinstance(one, MCPError) else str(one)).strip() or type(one).__name__ for one in leaves))
    url = str((config or {}).get("url") or "")
    host = urlsplit(url).hostname
    if host:
        said = re.sub(r"(?:https?|wss?)://[^\s'\"<>]+", lambda found: "[address]" if host in found[0].lower() else found[0], said)
    for value in ((config or {}).get("headers") or {}).values():
        for part in sorted({str(value), str(value).partition(" ")[2]}, key=len, reverse=True):
            if len(part) >= 8:
                said = said.replace(part, "[hidden]")
    if clean is not None:
        said = clean(said)
    return said if len(said) <= ERROR_CHARS else said[:ERROR_CHARS - 1] + "…", any(isinstance(one, MCPError) for one in leaves)


def _probe_failure(error: BaseException) -> dict:
    """Why a probe failed: keys (refused with a bad or missing key), auth (sign-in needed), timeout or unreachable."""
    leaves = _flat(error)
    text = " ".join(f"{type(e).__name__} {e}" for e in leaves).lower()
    status = next((getattr(getattr(e, "response", None), "status_code", None) for e in leaves
                   if getattr(getattr(e, "response", None), "status_code", None)), None)
    if isinstance(error, (asyncio.TimeoutError, TimeoutError)) or any(isinstance(e, (asyncio.TimeoutError, TimeoutError)) for e in leaves)             or "timed out" in text or "timeout" in text:
        return {"state": "failed", "reason": "timeout"}
    if status == 401 or "401" in text or "unauthorized" in text or "authorization required" in text:
        return {"state": "auth_required", "reason": "auth"}
    if status == 403 or "403" in text or "forbidden" in text or "invalid api key" in text or "api key" in text:
        return {"state": "failed", "reason": "keys"}
    return {"state": "failed", "reason": "unreachable"}


async def probe(config: dict, keep_tools: bool = False) -> dict:
    """Test a server's configuration without saving or pinning anything.

    Returns {"state": "connected"|"auth_required"|"failed", "tools": n, "tool_names": [...up to 100],
    "reason": "keys"|"unreachable"|"timeout"|"auth"|None}. A local command is given 8 seconds and a remote
    server 30. Nothing is run beyond listing the server's tools."""
    limit = STDIO_PROBE_SECONDS if config.get("type") == "stdio" else REMOTE_PROBE_SECONDS
    try:
        tools = await asyncio.wait_for(list_tools(config, limit), limit)
    except BaseException as error:  # noqa: BLE001 - classification, then a plain answer
        if isinstance(error, (KeyboardInterrupt, SystemExit)) or (isinstance(error, asyncio.CancelledError) and not _flat(error)):
            raise
        return {**_probe_failure(error), "tools": 0, "tool_names": []}
    found = {"state": "connected", "tools": len(tools), "tool_names": [t["name"] for t in tools[:MAX_PROBE_TOOLS]], "reason": None,
             "truncated": len(tools) > MAX_PROBE_TOOLS}
    if keep_tools:
        found["_tools"] = tools  # for the caller that records a check; never part of an API answer
    return found


def _tool_text(result) -> str:
    parts = []
    for block in result.content or []:
        text = getattr(block, "text", None)
        parts.append(text if text is not None else f"[{getattr(block, 'type', 'non-text')} content not shown]")
    text = "\n".join(parts) or "(the tool returned nothing)"
    return f"Tool error from the server: {text}" if getattr(result, "is_error", False) else text


class PersistentClient:
    """Keep one MCP process and its evidence in a dedicated event-loop thread.

    A chat's turns run in separate request tasks, so an async context held in
    connect() cannot safely cross those tasks. REA needs one process across
    calls because retained Evidence IDs exist only in that process.
    """

    def __init__(self, config: dict):
        self.config = config
        self._ready: concurrent.futures.Future = concurrent.futures.Future()
        self._loop = None
        self._client = None
        self._stop = None
        self._close_requested = False
        self._thread = threading.Thread(target=self._thread_main, name="rea-mcp", daemon=True)

    def _thread_main(self):
        async def serve():
            async with _client(self.config, CALL_TIMEOUT_SECONDS) as client:
                self._client = client
                self._loop = asyncio.get_running_loop()
                self._stop = asyncio.Event()
                self._ready.set_result(True)
                if self._close_requested:
                    self._stop.set()
                await self._stop.wait()
        try:
            asyncio.run(serve())
        except BaseException as exc:
            if not self._ready.done():
                self._ready.set_exception(exc)
            else:
                logger.warning("persistent REA MCP connection closed: %s", exc)

    async def start(self) -> None:
        self._thread.start()
        await asyncio.wait_for(asyncio.shield(asyncio.wrap_future(self._ready)), timeout=60)

    async def _submit(self, coroutine, timeout: float):
        if not self._thread.is_alive() or self._loop is None:
            coroutine.close()
            raise RuntimeError("REA MCP connection closed")
        result = asyncio.run_coroutine_threadsafe(coroutine, self._loop)
        return await asyncio.wait_for(asyncio.wrap_future(result), timeout=timeout)

    async def list_tools(self) -> list[dict]:
        async def get():
            return await self._client.list_tools()
        result = await self._submit(get(), LIST_TIMEOUT_SECONDS)
        return [{"name": tool.name, "description": tool.description or "",
                 "schema": tool.input_schema or {"type": "object", "properties": {}}}
                for tool in result.tools]

    async def call_tool(self, tool: str, arguments: dict) -> str:
        async def call():
            return await self._client.call_tool(tool, arguments or {})
        return _tool_text(await self._submit(call(), CALL_TIMEOUT_SECONDS))

    async def call_result(self, tool: str, arguments: dict):
        """Keep typed content for integrations that return viewport images."""
        return await self._submit(self._client.call_tool(tool, arguments or {}), CALL_TIMEOUT_SECONDS)

    async def close(self) -> None:
        self._close_requested = True
        if self._loop is not None and self._stop is not None and self._thread.is_alive():
            self._loop.call_soon_threadsafe(self._stop.set)
            await asyncio.to_thread(self._thread.join, 10)


def function_name(server: str, tool: str, taken: set[str]) -> str:
    """mcp__<server>__<tool>, as Claude names them, made safe for OpenAI's
    function-name rules (letters, digits, _ and -, at most 64) and unique."""
    base = _NAME_OK.sub("_", f"mcp__{server}__{tool}")[:64]
    name, n = base, 2
    while name in taken:
        suffix = f"_{n}"
        name, n = base[:64 - len(suffix)] + suffix, n + 1
    return name


def _scrub(config: dict, text: str) -> str:
    """`text` without the secret values this runtime config carries (headers, variables): errors and logs only."""
    values = [v for v in [*(config.get("headers") or {}).values(), *(config.get("env") or {}).values()] if isinstance(v, str) and len(v) >= 4]
    for value in sorted(values, key=len, reverse=True):
        text = text.replace(value, "[hidden]")
    bearer = (config.get("headers") or {}).get("Authorization", "")
    if bearer.startswith("Bearer ") and len(bearer) > 11:
        text = text.replace(bearer[7:], "[hidden]")
    return text


def _record(**kwargs) -> None:
    """Keep a check's result; never allowed to stop the chat that made it."""
    from core import integrations
    try:
        integrations.record_check(**kwargs)
    except Exception:
        logger.exception("could not record an MCP check")


class Discovery:
    """Every server asked for its tools at the same time, each in a task of its own.

    `found` holds the tools of those that answered, keyed by the function name the model will use, except those held for
    review; `failed` names the ones that did not answer. While `wait` runs, the answers are put in together, in the
    servers' own order, so a name does not depend on who was faster; a later one joins at the next `take`, under a name
    nobody has. What is held or off is read then, not when it was asked. An unreachable server never stops the chat."""

    def __init__(self, servers: dict[str, dict], prepare=None):
        """`prepare(server)`: the server's present configuration, asked for in its own task (a sign-in renewed first)."""
        self.found: dict[str, dict[str, Any]] = {}
        self.failed: list[str] = []
        self._servers, self._prepare = dict(servers), prepare
        self._tasks = {server: asyncio.create_task(self._ask(server)) for server in self._servers}

    @property
    def waiting(self) -> list[str]:
        """The servers whose answer is not in `found` or `failed` yet."""
        return list(self._tasks)

    async def _ask(self, server: str):
        config = self._servers[server]
        try:
            if self._prepare is not None:
                config = await self._prepare(server)
                if config is None:
                    return None         # signed out or turned off meanwhile
                self._servers[server] = config
            tools = await known_tools(config)
        except Exception as e:  # an unreachable server must not end the turn
            logger.warning("MCP server %r unavailable: %s", server, _scrub(config, str(e)))
            _record(name=server, error=_scrub(config, f"{type(e).__name__}: {e}"))
            return None
        _record(name=server, tools=tools)
        return tools

    async def wait(self, seconds: Optional[float] = None, servers=None) -> None:
        """Until all (or these `servers`) have answered, or `seconds` are over; then `take`."""
        tasks = [task for server, task in self._tasks.items() if servers is None or server in servers]
        if tasks:
            await asyncio.wait(tasks, timeout=seconds)
        self.take()

    def take(self) -> bool:
        """Put in what has been answered since. True when something was."""
        done = [server for server, task in self._tasks.items() if task.done()]
        for server in done:
            task = self._tasks.pop(server)
            tools = None if task.cancelled() or task.exception() else task.result()
            if tools is None:
                self.failed.append(server)
            else:
                self._add(server, tools)
        return bool(done)

    def _add(self, server: str, tools: list[dict]) -> None:
        from core import app_views, connector_accounts, integrations
        config, found = self._servers[server], self.found
        held = integrations.hidden_tools().get(server, set())   # held for review, or turned Off (Connectors page)
        tag = connector_accounts.account_tag(server)
        for tool in tools:
            if tool["name"] in held or not app_views.for_model(tool.get("ui")):   # or kept by its server for its own page
                continue
            name = function_name(server, tool["name"], set(found))
            found[name] = {"server": server, "config": config, **tool}
            if tag:   # an added account's tools say which account they act on (core/connector_accounts.py)
                found[name]["description"] = tag + (tool.get("description") or "")

    async def close(self) -> None:
        """Stop asking those that have not answered; a local command gets a moment to end."""
        tasks, self._tasks = list(self._tasks.values()), {}
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.wait(tasks, timeout=2)


async def discover(servers: dict[str, dict], failed: Optional[list] = None) -> dict[str, dict[str, Any]]:
    """Every tool of every reachable server (`Discovery`), once all have answered. One that cannot be reached is skipped,
    its status says so, and its name is added to `failed`."""
    asking = Discovery(servers)
    try:
        await asking.wait()
    finally:
        await asking.close()
    if failed is not None:
        failed.extend(asking.failed)
    return asking.found


async def check(item_id: str) -> Optional[dict]:
    """Check one MCP server now (Tool Store's Check, adding a server, the
    task loop): its status, pins and held tools, as the masked record. None
    for an unknown server."""
    from core import integrations, mcp_oauth
    item = integrations.follow_moved(item_id)   # a catalog address the provider retired moves to its new one
    if item is None or item.get("kind") != "mcp_server":
        return None
    if not item.get("enabled", True):
        return integrations.get_integration_masked(item_id)
    await mcp_oauth.refresh_due([item_id])
    if item.get("mcp_type") == "stdio":
        from core import accounts
        if not accounts.has_machine_access():
            return integrations.record_check(item_id, error=accounts.MACHINE_ACCESS_MESSAGE)
    if not integrations.reachable(item):   # this computer or its network, for an account without machine access
        return integrations.record_check(item_id, error="This account can't reach an address on this computer or its network.")
    config = integrations.list_mcp_servers_runtime([item_id]).get(item["name"])
    if config is None:  # an OAuth server not signed in is left out until it is
        return integrations.record_check(item_id, signed_out=True)
    limit = STDIO_PROBE_SECONDS * 2 if config.get("type") == "stdio" else REMOTE_PROBE_SECONDS
    info: dict = {}
    sink = _ICON_SINK.set(info)
    try:
        tools = await asyncio.wait_for(list_tools(config), limit)
    except Exception as e:
        logger.warning("MCP server %r check failed: %s", item["name"], integrations.redact(item, str(e)))
        return integrations.record_check(item_id, error=integrations.redact(item, f"{type(e).__name__}: {e}"))
    finally:
        _ICON_SINK.reset(sink)
    return integrations.record_check(item_id, tools=tools, icon=info.get("icon", ""))


async def check_all() -> int:
    """Check every MCP server; how many. The task loop's regular pass, which
    is how a change reaches Claude chats: Claude Code lists a server's tools
    itself and never tells JARVIS what it found."""
    from core import integrations
    ids = [i["id"] for i in integrations.list_integrations() if i["kind"] == "mcp_server"]
    for item_id in ids:
        try:
            await check(item_id)
        except Exception:
            logger.exception("MCP check of %s failed", item_id)
    return len(ids)
