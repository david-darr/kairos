"""Brain-interface-compatible wrapper around a registered "bring your own
model" endpoint (core/model_endpoints.py) — connect()/run_turn()/
run_turn_stream()/disconnect(), same shape as core/brain.py's Brain, so
services/chat_service.py can pick either implementation per session without
its own call sites caring which one they're talking to.

Unlike Brain (which delegates all conversation state to the Claude Agent
SDK's own connection), a plain OpenAI-compatible endpoint is stateless per
request — this class holds the running message list itself, seeded from the
session's already-persisted history on connect() so a pinned-model session
picks up mid-conversation correctly (e.g. after a server restart).

Shared memory + cross-session awareness (David's ask 2026-08-31, "out of
the box for all imported AI models both local and API") — this is the
non-Claude half. Claude already has native vault file access; a plain
OpenAI-compatible model has none at all today, so it gets search_vault,
read_vault_file, and search_sessions as real function-calling tools (see
core/providers/openai_compatible.py's tool-calling loop). Not every model
actually supports tool calling — that's a per-endpoint capability, degraded
gracefully in the provider client, not assumed here.

list_skills/read_skill added 2026-09-01 (David's ask: "all models... know,
utilize, and operate under jarvis's methods, skills, and memory, all as a
hive mind") — same reasoning, same shared engine (core/memory_tools.py).
"""
import asyncio
import contextlib
import logging
from typing import AsyncIterator

from core import attachments, integrations, mcp_client, mcp_bridge, permissions, projects, runs, settings as settings_store, system_prompt, tool_registry, tool_search
from core.providers import openai_compatible
from core.session_manager import sent_text
from core.turn_taint import TurnTaint

logger = logging.getLogger(__name__)


def _standing_rules(session_id, helper) -> str:
    """The chat owner's standing rules and corrections (services/standing_rules.py, host feature standing_rules)."""
    if helper or not session_id:
        return ""
    from services import standing_rules
    return standing_rules.for_session(session_id)

class ExternalBrain:
    _asking: mcp_client.Discovery | None = None     # while connectors are still being asked for their tools
    _unanswered: list[str] | tuple = ()     # connectors of this chat that did not answer
    _searched: tuple = ()     # what this turn has searched for, each as its words

    def __init__(self, base_url: str, model: str, api_key: str | None, history: list[dict] | None = None,
                 session_id: str | None = None, num_ctx: int | None = None, is_admin: bool = False,
                 project_id: str | None = None, endpoint_id: str | None = None,
                 integration_ids: list[str] | None = None, allow_user_tab_source: bool = False,
                 supports_images: bool = False, agent_id: str | None = None, agent_prompt: str = "",
                 window: int | None = None, helper: bool = False, read_only: bool = False,
                 reply_style: bool | None = None):
        self.reply_style = None if helper else reply_style
        self.base_url = base_url
        self.model = model
        self.api_key = api_key
        self.session_id = session_id
        # The agent this brain works for, if any (services/agent_service.py).
        self.agent_id = agent_id
        self.num_ctx = num_ctx
        # The shared hive-mind tools (core/tool_registry.py); run_shell only
        # for an admin, absent from a non-admin session's list entirely.
        self.is_admin = is_admin
        self.allow_user_tab_source = allow_user_tab_source
        self.supports_images = supports_images
        self.turn_taint = TurnTaint(session_id=session_id)
        self.pending_reference_taint = False
        # A known small window (local models, small API ones) gets the core
        # tools and the bridge; the rest are searched for (2026-10-06,
        # core/tool_registry.py). Decided once, so the cached prompt is stable.
        # A helper (core/helpers.py) gets the read tools and browse only, and
        # its own short instructions instead of a chat's. That list is short
        # enough to show whole on any window, so no tool is hidden from it.
        self.helper = helper
        self.read_only = read_only
        self.small_window = bool(window and window <= tool_registry.SMALL_WINDOW) and not helper
        # 2026-10-28: a large window defers too (Settings: defer_tools), since
        # the whole list cost every turn about 11,000 tokens before any history.
        self.defer_tools = (self.small_window or bool(settings_store.get_setting("defer_tools"))) and not helper
        self.tools = tool_registry.openai_tools(is_admin, agent=bool(agent_id), small_window=self.defer_tools,
                                                helper=helper, read_only=read_only, session_id=session_id or '', bot_id=agent_id)
        self._deferred: dict[str, dict] = tool_registry.deferred_tools(is_admin, agent=bool(agent_id), helper=helper, read_only=read_only, session_id=session_id or '',
                                                                             bot_id=agent_id) \
            if self.defer_tools else {}
        if self.defer_tools and not self.small_window:
            direct = [tool for tool in tool_registry.openai_tools(is_admin, agent=bool(agent_id), helper=helper,
                                                                  read_only=read_only, session_id=session_id or '',
                                                                  bot_id=agent_id)
                      if tool["function"]["name"] in tool_registry.DIRECT_ON_LARGE]
            self.tools = self.tools + direct
            for tool in direct:
                self._deferred.pop(tool["function"]["name"], None)
        if not helper:
            from core import host_features
            if host_features.enabled("defer_optional_tools"):
                # Optional tools leave the always-sent list (same order for the rest) and are found by search, whether the
                # window is small, deferring is on, or neither.
                held = {t["function"]["name"]: t for t in self.tools if t["function"]["name"] in tool_registry.OPTIONAL_TOOLS}
                if held:
                    self.tools = [t for t in self.tools if t["function"]["name"] not in held]
                    for name, tool in held.items():
                        fn = tool["function"]
                        self._deferred[name] = {"server": "kairos", "name": name, "description": fn["description"],
                                                "schema": fn["parameters"]}
        if self._deferred:
            self.tools = self.tools + tool_search.bridge_schemas()
        if is_admin:
            # A visible, revocable built-in grant, like Claude's Bash; see
            # the run_shell tool in core/tool_registry.py.
            permissions.ensure_seeded(["run_shell"])
        # MCP servers enabled for this chat (None: ordinary servers, as for
        # Claude), their tools found at connect() - see core/mcp_client.py.
        self.integration_ids = integration_ids
        self._mcp_tools: dict[str, dict] = {}
        self._rea_client: mcp_client.PersistentClient | None = None
        self._unanswered = []
        # The "landing zone" (David's ask 2026-09-01, after live-testing
        # found chats couldn't answer real vault/memory questions) — a
        # real system message, not just tool descriptions, so a model
        # knows memory/skills exist and where to start looking, same
        # pointer-not-a-dump role core/brain.py's system_prompt plays for
        # Claude. Only prepended once, on a session with no prior history —
        # an existing conversation already carries its own system message
        # from when it was first created.
        seeded = self._seed(history or [], endpoint_id, supports_images)
        if not helper:      # this list, not the one before it, is what the model holds now
            from core import result_reuse
            result_reuse.forget(session_id)
        if helper:
            seeded.insert(0, {"role": "system", "content": system_prompt.HELPER_PROMPT})
        elif seeded and seeded[0].get("role") == "system":
            if self.reply_style is not None:
                seeded[0]["content"] += system_prompt.reply_guidance(self.reply_style)
        else:
            # Projects (David's ask 2026-09-12) appended the same way as
            # core/brain.py/core/codex_brain.py — see core/projects.py's
            # project_addendum().
            seeded.insert(0, {"role": "system", "content": system_prompt.for_external(is_admin, allow_user_tab_source, computer_available=bool(session_id or agent_id))
                             + (system_prompt.DEFERRED_TOOLS_ADDENDUM if self._deferred else "")
                             + projects.project_addendum(project_id)
                             + (f"\n\n{agent_prompt}" if agent_prompt else "")
                             + system_prompt.reply_guidance(self.reply_style)
                             + _standing_rules(session_id, helper)})
        self._messages: list[dict] = seeded
        self._computer_prompt = system_prompt._computer_addendum(is_admin, bool(session_id or agent_id) and not helper)
        # Set on every completed turn that reported usage (David's ask
        # 2026-09-01, per-model token usage on Home) — best-effort, since
        # not every OpenAI-compatible endpoint returns it. Read by
        # services/chat_service.py right after run_turn()/run_turn_stream().
        self.last_usage: dict | None = None
        # This turn's tool calls and results, in the order sent. Filled while
        # the turn runs (so a stopped turn still has what ran); saved with the
        # reply by services/chat_service.py, which is how they survive a
        # reconnect. See _seed below.
        self.last_tool_rounds: list[dict] = []
        # The tool that was running when this turn was stopped, if one was.
        self.interrupted_tool: str | None = None
        # Streamed tool rounds (core/providers/tool_stream.py): "ok" turns False for the rest of this brain's life,
        # which is this chat's session with this one model, once the endpoint fails to stream a tool round.
        self._tool_stream: dict = {"ok": True}

    @staticmethod
    def _seed(history: list[dict], endpoint_id: str | None, supports_images: bool = False) -> list[dict]:
        """The saved transcript as this endpoint should see it, tool rounds
        included (prompt-cache audit finding 2, 2026-09-22). Each reply's
        rounds are saved on that reply and replayed just before it, which
        rebuilds exactly the request the live connection last sent - so a
        reconnect loses neither the earlier tool results nor the cached
        prefix.

        Only the endpoint that produced the rounds gets them back. Providers
        shape tool calls differently (Ollama sends arguments as an object,
        the OpenAI spec as a string), so one endpoint's rounds can be
        rejected by another; the reply text alone still carries over."""
        seeded = []
        for m in history:
            if m.get("native_compaction"):
                seeded.append(m["native_compaction"])
                continue
            rounds = m.get("tool_rounds") or {}
            if endpoint_id and rounds.get("endpoint_id") == endpoint_id:
                seeded.extend(rounds.get("messages") or [])
            # What this endpoint was actually sent, attachment note and Open
            # Mic instruction included, so the rebuilt history still matches
            # the cached one (prompt-cache audit finding 4).
            content = sent_text(m)
            if supports_images and m["role"] == "user" and m.get("image_attachment_ids"):
                content = attachments.openai_image_content(content, m["image_attachment_ids"])
            seeded.append({"role": m["role"], "content": content})
        return seeded

    async def _execute_tool(self, name: str, args: dict) -> str:
        """One tool call, with the person's lifecycle hooks around it
        (services/hook_service.py): a before-tool hook can block it. The
        tool search and describe steps are lookups, not tools, so they pass."""
        args = args if isinstance(args, dict) else {}
        name = tool_search.LEGACY.get(name, name)
        if name in (tool_search.SEARCH, tool_search.DESCRIBE, tool_search.CALL) and self.session_id:
            from core import host_features
            if host_features.enabled("stable_prefix_watch"):
                from core import prefix_watch
                prefix_watch.discovery(self.session_id, {tool_search.SEARCH: "search", tool_search.DESCRIBE: "describe",
                                                         tool_search.CALL: "call"}[name])
        if name in (tool_search.SEARCH, tool_search.DESCRIBE):
            return await self._run_tool(name, args)
        from services.hook_service import hook_service
        real = args.get("name", "") if name == tool_search.CALL else name
        real_args = args.get("arguments") if name == tool_search.CALL else args
        if (self.read_only or tool_registry.session_read_only(self.session_id)) and not tool_registry.read_tool(real):
            return 'Not run: Forge Plan mode is read-only.'

        async def run():
            try:
                return await self._run_tool(name, args)
            except asyncio.CancelledError:
                # The turn was stopped while the tool ran; see cancel().
                self.interrupted_tool = real or name
                raise
        return await hook_service.around_tool(real, real_args, run, **self._context().hook_context())

    def _catalog(self) -> dict[str, dict]:
        """What the bridge searches: this chat's MCP tools and Kairos's
        deferred tools. Kairos's own win a name they share (MCP names are
        mcp__<server>__<tool>, so they should never meet; Makes unit C
        review L2)."""
        return {**self._mcp_tools, **self._deferred}

    async def _run_tool(self, name: str, args: dict) -> str:
        self._absorb()
        if name == tool_search.SEARCH:
            result = tool_search.search(self._catalog(), args.get("query", ""), args.get("limit", 5))
            asked = tool_search.named(args.get("query"), self._asking.waiting) if self._asking else []
            # What it looks for may be in one still connecting: it names that one, or finds nothing, or looks for the same again.
            words = tool_search.words(args.get("query"))
            again = any(2 * len(words & before) > min(len(words), len(before)) for before in self._searched)
            self._searched = (*self._searched, words)
            if self._asking and (asked or again or not result.startswith("[")):
                await self._asking.wait(mcp_client.SEARCH_WAIT_SECONDS, asked or None)
                self._absorb()
                result = tool_search.search(self._catalog(), args.get("query", ""), args.get("limit", 5))
            # Third-party descriptions are untrusted text; Kairos's own are not.
            if result.startswith("[") and tool_search.search(self._mcp_tools, args.get("query", ""), 10).startswith("["):
                self.turn_taint.mark("MCP tool catalog")
            return result + tool_search.absent(self._asking.waiting if self._asking else (), self._unanswered)
        if name == tool_search.DESCRIBE:
            selected = args.get("name", "")
            result = tool_search.describe(self._catalog(), selected)
            if isinstance(selected, str) and selected in self._mcp_tools:
                self.turn_taint.mark("MCP tool catalog")
            return result
        if name == tool_search.CALL:
            selected = args.get("name", "")
            if not isinstance(selected, str) or selected not in self._catalog():
                return "Tool not available in this chat. Search again for an enabled tool."
            if not isinstance(args.get("arguments"), dict):
                return f"Tool arguments must be an object. Call {tool_search.DESCRIBE} to see its schema."
            if selected in self._mcp_tools and selected not in self._deferred:
                return await self._call_mcp(selected, args["arguments"])
            return await self._call_registry(selected, args["arguments"])
        if name in self._mcp_tools:
            return await self._call_mcp(name, args)
        result = await self._call_registry(name, args)
        if name == "design_create":
            self._offer_design_tools()
        return result

    async def _call_registry(self, name: str, args: dict):
        """One of Kairos's own tools. A bot's call first passes its approval level (core/permissions.py's
        gate): reads go straight through, anything that changes something asks or is allowed by the level,
        and a send settles the daily allowance it took."""
        context = self._context()
        return await tool_registry.call(name, args, context, tool_registry.OPENAI)

    def _offer_design_tools(self) -> None:
        """A design now linked to this chat: its editing tools join the list
        in place, so the rest of this turn can use them (core/design_tools.py)."""
        if self.small_window:
            return  # Already in the bridge catalog; a small window has no room to list them.
        have = {tool["function"]["name"] for tool in self.tools if tool.get("type") == "function"}
        self.tools.extend(tool for tool in tool_registry.openai_tools(
            self.is_admin, agent=bool(self.agent_id), helper=self.helper, read_only=self.read_only,
            session_id=self.session_id or '', bot_id=self.agent_id) if tool["function"]["name"] not in have)

    def _context(self) -> tool_registry.ToolContext:
        from core import task_scope
        return tool_registry.ToolContext(self.session_id, self.is_admin, self.allow_user_tab_source,
                                         self.turn_taint, self.agent_id, model=self.model, helper=self.helper, read_only=self.read_only,
                                         owner_user=task_scope.current_owner(self.agent_id),
                                         task_id=task_scope.current_task_id())

    async def _call_mcp(self, name: str, args: dict) -> str:
        """A third-party tool: asked about first, like Claude's MCP calls,
        through the chat's own permission prompt. With nobody to ask (no chat
        window open, a scheduled run) the broker refuses and says where to
        grant it."""
        return await mcp_bridge.call_tool(name, args, self._mcp_tools[name], self.integration_ids,
                                          self._context(), rea_client=self._rea_client, allow_rea=True)

    _same_mcp_endpoint = staticmethod(mcp_bridge.same_endpoint)

    async def connect(self) -> None:
        """Find the tools of the MCP servers this chat may use. Only for a
        real chat: a detached summariser gets none. The list is fixed for the
        connection, so the tool list - part of the cached prompt - is stable."""
        if self.read_only or (not self.session_id and not self.agent_id):
            return
        from core import host_features
        if host_features.enabled("connector_first_wait") and self._watched():
            # A person waits for this reply: only shortly for the connectors together. The others go on connecting and
            # join when they answer (_absorb); the model is told which (_connecting_note).
            self._asking, rea_config = mcp_bridge.begin(self.integration_ids)
            try:
                await self._asking.wait(mcp_client.FIRST_WAIT_SECONDS)
            except BaseException:
                await self._asking.close()
                raise
            self._absorb()
        else:
            self._mcp_tools, rea_config = await mcp_bridge.discover(
                self.integration_ids, self._context() if self.agent_id else None, self._unanswered)
        if rea_config:
            self._rea_client = mcp_client.PersistentClient(rea_config)
            try:
                await self._rea_client.start()
                tools = await self._rea_client.list_tools()
                integrations.record_check(name="REA", tools=tools)
                held = integrations.hidden_tools(self.integration_ids).get("REA", set())
                for tool in tools:
                    if tool["name"] in held:
                        continue
                    name = mcp_client.function_name("REA", tool["name"], set(self._mcp_tools))
                    self._mcp_tools[name] = {"server": "REA", "config": rea_config, **tool}
                if self.agent_id:
                    from services import bot_grants
                    self._mcp_tools = bot_grants.filter_mcp_catalog(self._context(), self._mcp_tools)
            except Exception as exc:
                logger.warning("REA MCP connection unavailable: %s", exc)
                integrations.record_check(name="REA", error=f"{type(exc).__name__}: {exc}")
                await self._rea_client.close()
                self._rea_client = None
        if (self._mcp_tools or self._asking) and not self._deferred:
            self.tools = self.tools + tool_search.bridge_schemas()

    def _absorb(self) -> None:
        """The tools of connectors that answered since. Only the search's catalog grows, never the tool list, so the cached
        prompt stays. A bot gets what its grants allow now; every call is judged again on its own (mcp_bridge.call_tool)."""
        if self._asking is None:
            return
        self._asking.take()
        found = {name: spec for name, spec in self._asking.found.items() if name not in self._mcp_tools}
        if found and self.agent_id:
            from services import bot_grants
            found = bot_grants.filter_mcp_catalog(self._context(), found)
        self._mcp_tools.update(found)
        self._unanswered = list(self._asking.failed)
        if not self._asking.waiting:
            self._asking = None

    async def _take_message(self, user_text: str | list[dict]) -> None:
        """Put the person's message into the conversation. It stands there while a chosen app is waited for, so a Stop then
        leaves what a Stop during the reply leaves."""
        message = {"role": "user", "content": user_text}
        self._messages.append(message)
        self._searched = ()
        await self._wait_for_chosen()
        message["content"] = self._with_note(user_text)

    async def _wait_for_chosen(self) -> None:
        """The app the person chose for this message (core/turn_apps.py) is waited for alone, as long as a connector may take:
        the message is about it, and a model that does not search would answer without it. One the person only calls by its
        name is waited for as long as a search for it would be."""
        if self._asking is None:
            return
        from core import turn_apps
        chosen = turn_apps.servers(self.session_id) & set(self._asking.waiting)
        if chosen:
            await self._asking.wait(None, chosen)
            self._absorb()
        called = turn_apps.called(self.session_id, self._asking.waiting) if self._asking else set()
        if called:
            await self._asking.wait(mcp_client.SEARCH_WAIT_SECONDS, called)
            self._absorb()

    def _connecting_note(self) -> str:
        """A line for the model with this message, while connectors of the chat are still connecting, or when one the message is
        about did not answer; else ""."""
        from core import turn_apps
        self._absorb()
        note = ""
        if self._asking is not None:
            note = (f"\n\n[Kairos: still connecting to {tool_search._names(self._asking.waiting)}. They are set up in this chat, only "
                    f"their tools are not listed yet. When the person asks for something one of them may do, call {tool_search.SEARCH} "
                    "with its name: that waits for it. Never say that Kairos has no such app or cannot do it before that search.]")
        gone = [name for name in self._unanswered
                if name in turn_apps.servers(self.session_id) | turn_apps.called(self.session_id, self._unanswered)]
        if gone:
            note += (f"\n\n[Kairos: {tool_search._names(gone)} is set up in this chat but did not answer when the chat connected, so its "
                     "tools are missing. Say so, not that Kairos has no such app. The person can check it in Settings > Connectors.]")
        return note

    def _with_note(self, user_text: str | list[dict]) -> str | list[dict]:
        note = self._connecting_note()
        if not note:
            return user_text
        return user_text + note if isinstance(user_text, str) else [*user_text, {"type": "text", "text": note.strip()}]

    async def run_turn(self, user_text: str | list[dict]) -> str:
        self.turn_taint.reset()
        guidance = system_prompt._computer_addendum(self.is_admin, bool(self.session_id or self.agent_id) and not self.helper)
        if guidance != self._computer_prompt and self._messages and self._messages[0].get("role") == "system":
            self._messages[0]["content"] = self._messages[0]["content"].replace(self._computer_prompt, "") if self._computer_prompt else self._messages[0]["content"]
            self._messages[0]["content"] += guidance
            self._computer_prompt = guidance
        if self.pending_reference_taint:
            self.turn_taint.mark(self.pending_reference_taint if isinstance(self.pending_reference_taint, str)
                                 else "selected reference")
            self.pending_reference_taint = False
        await self._take_message(user_text)
        self._watch_prefix()
        self.last_usage = None
        self.last_tool_rounds = []
        reply = await openai_compatible.run_turn(
            self.base_url, self.model, self.api_key, self._messages,
            tools=self.tools, tool_executor=self._execute_tool, supports_images=self.supports_images,
            on_usage=lambda u: setattr(self, "last_usage", u), num_ctx=self.num_ctx,
            rounds=self.last_tool_rounds, watched=self._watched(),
        )
        self._messages.extend(self.last_tool_rounds)
        self._messages.append({"role": "assistant", "content": reply})
        return reply

    def run_turn_stream(self, user_text: str | list[dict]) -> AsyncIterator[str]:
        """Yield the final text segment from events()."""
        return runs.text_only(self.events(user_text))

    async def events(self, user_text: str | list[dict], stream: bool = True) -> AsyncIterator[runs.RunEvent]:
        """The turn as typed events (core/runs.py), from the provider loop:
        text, each tool call started and finished, each provider call's
        usage, then RESULT. The history is brought up to date before RESULT
        goes out, so it is current whatever the caller does after it.
        stream=False: plain requests, as run_turn makes (see turn_events)."""
        self.turn_taint.reset()
        guidance = system_prompt._computer_addendum(self.is_admin, bool(self.session_id or self.agent_id) and not self.helper)
        if guidance != self._computer_prompt and self._messages and self._messages[0].get("role") == "system":
            if self._computer_prompt:
                self._messages[0]["content"] = self._messages[0]["content"].replace(self._computer_prompt, "")
            self._messages[0]["content"] += guidance
            self._computer_prompt = guidance
        if self.pending_reference_taint:
            self.turn_taint.mark(self.pending_reference_taint if isinstance(self.pending_reference_taint, str)
                                 else "selected reference")
            self.pending_reference_taint = False
        await self._take_message(user_text)
        self._watch_prefix()
        self.last_tool_rounds = []
        self.interrupted_tool = None
        parts: list[str] = []
        async with contextlib.aclosing(openai_compatible.turn_events(
            self.base_url, self.model, self.api_key, self._messages,
            tools=self.tools, tool_executor=self._execute_tool, supports_images=self.supports_images,
            on_usage=lambda u: setattr(self, "last_usage", u), num_ctx=self.num_ctx,
            rounds=self.last_tool_rounds, stream=stream, tool_stream=self._streamed_rounds(stream), watched=self._watched(),
        )) as items:
            async for item in items:
                if item.kind is runs.EventKind.TEXT:
                    parts.append(item.data["text"])
                elif item.kind is runs.EventKind.INTERIM:
                    parts.clear()
                elif item.kind is runs.EventKind.RESULT:
                    self._messages.extend(self.last_tool_rounds)
                    self._messages.append({"role": "assistant", "content": "".join(parts)})
                yield item

    def _watched(self) -> bool:
        """A person reads the reply: their own chat, or a room (openai_compatible.turn_events, a server that refuses tools)."""
        from core import task_scope
        from core.session_manager import session_manager
        from services import chat_settings
        thread = (session_manager.get_session(self.session_id) or {}).get("thread") if self.session_id else None
        if (thread or {}).get("opened_by") == "room":     # each bot's seat is its own; what it says stands in the room
            return not self.helper and not (task_scope._current.get() or {}).get("active")
        return chat_settings.reads_along(self._context())

    def _watch_prefix(self) -> None:
        """Token §3: measure (never change) the stable start of this request (core/prefix_watch.py)."""
        from core import host_features
        if not self.session_id or not host_features.enabled("stable_prefix_watch"):
            return
        from core import prefix_watch
        first = self._messages[0] if self._messages and self._messages[0].get("role") == "system" else None
        prefix_watch.observe(self.session_id, first.get("content") if first else None, self.tools)
        if self._deferred or self._mcp_tools:
            prefix_watch.deferred(self.session_id, self._catalog(), tool_search.bridge_schemas())

    def _streamed_rounds(self, stream: bool) -> dict | None:
        """Use streamed tool rounds on the live chat feed, which carries text and drafts."""
        return self._tool_stream if stream and runs.DRAFTS_WATCHED.get() else None

    async def cancel(self) -> runs.StopResult:
        """Nothing of this brain runs on its own once its turn is closed, so
        a stop is confirmed unless a tool was cut off mid-run: a command or
        sandbox run started by a tool may still finish."""
        if self.interrupted_tool:
            return runs.StopResult(False, f"the tool {self.interrupted_tool} was running when the turn stopped and may still finish")
        return runs.StopResult(True, "the request was closed; the provider may still bill a call it had started")

    async def disconnect(self) -> None:
        if self._asking is not None:
            asking, self._asking = self._asking, None
            await asking.close()
        if self._rea_client is not None:
            await self._rea_client.close()
            self._rea_client = None
