"""Shared MCP discovery and permission-checked calls (2026-10-15)."""
from core import connector_modes, integrations, mcp_client, mcp_oauth, permissions, tool_registry
from services import bot_grants


async def discover(integration_ids, ctx=None):
    """Return ordinary tools and REA's config for ExternalBrain's held client. With a bot's `ctx`
    only the tools its grants allow are returned (the same verdict the call is judged by)."""
    found, rea = await _discover(integration_ids)
    return bot_grants.filter_mcp_catalog(ctx, found) if ctx is not None else found, rea


async def _discover(integration_ids):
    await mcp_oauth.refresh_due(integration_ids)
    servers = dict(integrations.list_mcp_servers_runtime(integration_ids))
    if not servers:
        return {}, None
    rea_config = servers.pop("REA", None)
    return await mcp_client.discover(servers), rea_config


def same_endpoint(discovered: dict, current: dict | None) -> bool:
    """Token refresh is fine; a replaced server with the same name is not."""
    return current is not None and all(
        discovered.get(key) == current.get(key) for key in ("type", "url", "command", "args")
    )


async def call_tool(name, args, spec, integration_ids, ctx, *, rea_client=None, allow_rea=False, authorized=None):
    if spec["server"] == "REA" and not allow_rea:
        return "Not run: REA is not available in Codex chats."
    if ctx.read_only or tool_registry.session_read_only(ctx.session_id):
        return 'Not run: Forge Plan mode is read-only.'
    current = integrations.list_mcp_servers_runtime(integration_ids).get(spec["server"])
    if not same_endpoint(spec["config"], current):
        return "Not run: this integration is no longer enabled for the chat."
    # A bot's grants are a ceiling: judged before the person is asked, and again after the wait.
    refusal = bot_grants.mcp_refusal(ctx, spec, name, args)
    if refusal:
        return refusal
    # The tool's mode from the Connectors page (core/connector_modes.py); a bot is judged by its own grants and level.
    taint = getattr(ctx, "turn_taint", None)
    mode = connector_modes.mode_for(spec["server"], spec["name"], integration_ids, bool(getattr(taint, "tainted", False)))
    if mode == connector_modes.OFF:
        return f"Not run: {spec['server']}'s {spec['name']} is turned off in Settings > Connectors."
    mode = None if ctx.agent_id else mode
    from services import kip_full_access
    with kip_full_access.turn_of(ctx):   # Kip's when-asked allow reads this call's own turn record
        decision = await permissions.decide(
            surface=ctx.permission_surface,
            tool=name, arguments=args if isinstance(args, dict) else {},
            title=f"{spec['server']}: {spec['name']}", description=spec["description"][:300],
            is_admin=ctx.is_admin, agent_id=ctx.agent_id, mcp=bot_grants.mcp_ident(spec) if ctx.agent_id else None,
            bot_context={"invocation_id": getattr(ctx, "invocation_id", None),
                         "tainted": bool(getattr(taint, "tainted", False))}, connector_mode=mode,
        )
    if decision.behavior != "allow":
        kip_full_access.note_call(ctx, name, f"Not run: {decision.reason}")
        return f"Not run: {decision.reason}"
    result = "Not run: call cancelled before execution."
    try:
        # 2026-10-15: refresh and re-check after the person's permission decision.
        await mcp_oauth.refresh_due(integration_ids)
        config = integrations.list_mcp_servers_runtime(integration_ids).get(spec["server"])
        if not same_endpoint(spec["config"], config):
            return "Not run: this integration is no longer enabled for the chat."
        if authorized is not None and not authorized():
            return "Not run: this tool access has expired; it lasts one turn."
        refusal = bot_grants.mcp_refusal(ctx, spec, name, args)
        if refusal:
            return refusal
        if spec["server"] == "REA":
            if rea_client is None:
                return "Tool error: REA's investigation session has closed. Reconnect this chat."
            result = await rea_client.call_tool(spec["name"], args)
        else:
            if ctx.agent_id:
                scope = tool_registry._bot_scope(ctx)
                result = await mcp_client.call_and_hold(spec["server"], config, spec["name"], args,
                                                       (scope["owner"], ctx.agent_id, ctx.session_id or ""))
            else:
                result = await mcp_client.call_tool(config, spec["name"], args)
        ctx.turn_taint.mark(f"MCP result: {name}")
        from core import send_rules
        if send_rules.any_on():   # a send's returned id, or a read-back of it (item 21)
            send_rules.note_result(ctx.permission_surface, name, args, str(result), None)
        from services import action_record   # field report item 16
        if action_record.enabled():
            action_record.after_call(ctx.permission_surface, name, args, str(result), agent_id=ctx.agent_id)
        from core import context_results
        return context_results.bounded(result, ctx, name=name)
    except Exception as e:
        result = f"Tool error: {e}"
        return result
    finally:
        permissions.finish_bot_call(decision, ctx.agent_id, locals().get("result", "Stopped: tool cancelled"))
        from services import kip_full_access   # Kip's activity (services/kip_full_access.py, on unless the owner turned it off): his connector use
        kip_full_access.note_call(ctx, name, locals().get("result", "Stopped: tool cancelled"))
