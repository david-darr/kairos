"""Claude's half of shared memory + cross-session awareness (David's ask
2026-08-31). Claude already has native file-tool access to the vault (its
cwd) — the only real gap for Claude is cross-session search, so this is
just that one tool, wired in-process (no subprocess/network hop — see
claude_agent_sdk.create_sdk_mcp_server, "better performance than external
MCP servers") rather than over stdio/http like the user-added integrations.

Skills tools added 2026-09-01 (David's ask: "all models... utilize and
operate under jarvis's methods, skills, and memory, all as a hive mind") —
a second real gap found the same way: Skills live in data/skills/, a
sibling of the vault directory, not inside it, so Claude's native file
tools (scoped to its vault cwd) genuinely can't see them either, same as
cross-session history before this file existed.

Notes/Tasks/Calendar/Specs tools added 2026-09-01, same day, after David
asked Claude about upcoming events/tasks and it said there weren't any —
same class of gap again: that's real app data under data/*.json, nowhere
near the vault cwd. Deliberately NOT raw file access to data/ itself (see
core/memory_tools.py's docstring — that directory also holds password
hashes, session tokens, and encrypted API keys); these go through the same
service layer the app's own routes use.

Documents/Contacts/task-run-history added 2026-09-01, same day, closing
the remaining gaps from an explicit item-by-item audit David asked for
("does the ai model know where to grab attachments, documents, sessions,
skills, vault, calendar_events.json, contacts.json...").

Since 2026-09-23 the tools themselves live in core/tool_registry.py, shared
with the OpenAI-compatible brain; this module only turns the registry's
Claude tools into an in-process MCP server.
"""
import base64

from claude_agent_sdk import create_sdk_mcp_server, tool

from core import tool_registry, system_prompt
from core.turn_taint import OWN_WORDS_TOOLS, OwnText


def _handler(name: str, ctx: tool_registry.ToolContext):
    async def run(args: dict) -> dict:
        result = await tool_registry.call(name, args, ctx, tool_registry.CLAUDE)
        if ctx.turn_taint:
            if name in OWN_WORDS_TOOLS and isinstance(result, OwnText):
                ctx.turn_taint.own_answers += 1     # the settings in Kairos's own words: core/brain.py lets this one result by
            else:
                ctx.turn_taint.mark(f"MCP result: {name}")
        if isinstance(result, tool_registry.ToolResult):
            return {"content": [{"type": "text", "text": result.text}] +
                    [{"type": "image", "data": base64.b64encode(image).decode(), "mimeType": "image/jpeg" if image.startswith(b"\xff\xd8") else "image/png"}
                     for image in result.images]}
        return {"content": [{"type": "text", "text": result}]}
    return run


def get_hive_mind_server(exclude_session_id: str | None = None, is_admin: bool = False, turn_taint=None,
                         agent_id: str | None = None, only: frozenset | None = None):
    """exclude_session_id isn't threaded into the tool call itself (the SDK
    tool signature is fixed at server-creation time) — Brain passes its own
    session id in by building a fresh server per connection instead of one
    shared global instance, so a session never "finds" its own history."""
    from core import task_scope
    ctx = tool_registry.ToolContext(session_id=exclude_session_id, is_admin=is_admin, turn_taint=turn_taint,
                                    agent_id=agent_id, read_only=tool_registry.session_read_only(exclude_session_id),
                                    owner_user=task_scope.current_owner(agent_id), task_id=task_scope.current_task_id())
    # `only`: a narrower server for one purpose (scripts/computer_bench.py
    # offers Claude the computer alone).
    chosen = [spec for spec in tool_registry.specs(tool_registry.CLAUDE, is_admin, agent=bool(agent_id), read_only=ctx.read_only,
                                                    session_id=exclude_session_id or '', bot_id=agent_id)
              if only is None or spec.name in only]
    tools = [tool(spec.name, spec.description, spec.schema)(_handler(spec.name, ctx)) for spec in chosen]
    server = create_sdk_mcp_server(name="hive_mind", tools=tools)
    # Told to the model from the start, past Claude Code's deferred tool search: the computer, and the look-up that every prompt
    # names first (services/app_map.py). Every other tool waits for its search.
    eager = {"computer"} if system_prompt.computer_allowed(is_admin) and (exclude_session_id or agent_id) else set()
    eager |= {spec.name for spec in chosen if spec.name == "app_map"}
    if eager:
        from mcp import types
        definitions = [types.Tool(name=spec.name, description=spec.description, inputSchema=spec.schema,
                       _meta={"anthropic/alwaysLoad": True} if spec.name in eager else None)
                       for spec in chosen]

        async def list_tools(context, params):
            return types.ListToolsResult(tools=definitions)

        server["instance"].add_request_handler("tools/list", types.PaginatedRequestParams, list_tools)
    return server
