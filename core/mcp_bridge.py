"""Shared MCP discovery and permission-checked calls (2026-10-15)."""
import contextlib
import re

from core import app_results, app_spend, app_views, connector_modes, integrations, mcp_client, mcp_oauth, permissions, tool_registry
from services import bot_grants


async def discover(integration_ids, ctx=None, failed=None):
    """Return ordinary tools and REA's config for ExternalBrain's held client. With a bot's `ctx`
    only the tools its grants allow are returned (the same verdict the call is judged by). `failed`: a list that gets the
    names of the connectors that did not answer."""
    found, rea = await _discover(integration_ids, failed)
    return bot_grants.filter_mcp_catalog(ctx, found) if ctx is not None else found, rea


async def _discover(integration_ids, failed=None):
    await mcp_oauth.refresh_due(integration_ids)
    servers = dict(integrations.list_mcp_servers_runtime(integration_ids))
    if not servers:
        return {}, None
    rea_config = servers.pop("REA", None)
    return await mcp_client.discover(servers, *([failed] if failed is not None else [])), rea_config


def begin(integration_ids):
    """The connectors being asked (mcp_client.Discovery), without waiting for any, and REA's config. Each one's sign-in is
    renewed in its own task; one that is signed out is asked for only when a renewal can bring it back."""
    servers = dict(integrations.list_mcp_servers_runtime(integration_ids))
    rea_config = servers.pop("REA", None)
    ids = {item.get("name"): item["id"] for item in integrations.list_integrations() if item.get("kind") == "mcp_server"}

    async def prepare(server):
        await mcp_oauth.refresh_due([ids[server]] if server in ids else [])
        return integrations.list_mcp_servers_runtime(integration_ids).get(server)
    return mcp_client.Discovery(servers, prepare), rea_config


def same_endpoint(discovered: dict, current: dict | None) -> bool:
    """Token refresh is fine; a replaced server with the same name is not."""
    return current is not None and all(
        discovered.get(key) == current.get(key) for key in ("type", "url", "command", "args")
    )


PAGE_CHOICES = [{"id": "once", "label": "Allow once", "behavior": "allow", "scope": "once"},
                {"id": "reject", "label": "Deny", "behavior": "deny", "scope": "once"}]
# What the gate's notes, the hooks and the card say in place of a value that is a page's own ticket, and of its answers.
HIDDEN, FOR_THE_PAGE = "[hidden]", "(the answer went to the app's page only)"
_TICKET = re.compile(r"(?i)token|secret|authorization|signature|ticket|credential|password")


def _page_ask(from_page, asked) -> dict:
    """How the gate judges a call from an app's own page (core/app_views.py): anything but a plain read is the person's to
    answer each time, whatever mode, saved rule, Auto or Full access would have said, and the card says who asks."""
    if from_page is None or from_page["read"]:
        return {}
    more = "" if asked and asked["paid"] else " It may change something." if app_spend.enabled() else " It may change something or use credits: price unknown."
    return {"choices": PAGE_CHOICES, "hold": f"{from_page['app']}'s page in this chat asks for this." + more}


def without_tickets(value):
    """A page's arguments for the card, the hooks and the records: a short-lived ticket of its own is only named."""
    if isinstance(value, dict):
        return {key: HIDDEN if _TICKET.search(str(key)) and isinstance(inner, str) and inner else without_tickets(inner) for key, inner in value.items()}
    return [without_tickets(inner) for inner in value] if isinstance(value, list) else value


def _item(spec, integration_ids):
    """The connector on Settings > Connectors that this call goes to, or None."""
    found = next((one for one in integrations.list_integrations() if one.get("kind") == "mcp_server" and one.get("name") == spec["server"]
                  and (integration_ids is None or one["id"] in integration_ids)), None)
    return integrations.get_integration(found["id"]) if found else None


def _usable(spec, item, ctx):
    """Whether another tool of the same server may be used here, to ask for a price: not held, not off, granted to the bot."""
    hidden = integrations.hidden_tools().get(spec["server"], set())

    def allowed(tool: str) -> bool:
        return tool not in hidden and not bot_grants.mcp_refusal(ctx, {**spec, "name": tool}, mcp_client.function_name(spec["server"], tool, set()), {})
    return allowed


def _begin(name, args, spec, item, ctx):
    """The chat's record of this call (core/app_results.py), or None."""
    if ctx.helper or not ctx.session_id or not app_results.enabled():
        return None
    return app_results.begin(ctx.session_id, name, args, server=spec["server"], name=spec["name"], item=item,
                             read=connector_modes.kind_of(item, spec["name"]) == "read", admin=ctx.is_admin)


def _misfit(sink) -> bool:
    """The server's own check did not like what its tool made: an error, and yet the tool ran."""
    return bool(sink.result and sink.result.get("isError") and app_results.ran(app_results.text_of(sink.result.get("content"))))


def _finish(record, sink, result, spec, config):
    """What came back, onto the record. The model's text is not touched."""
    if record is None:
        return
    if sink.result is None:      # no typed result: the server did not answer, or a client that gives text only
        if sink.sent:
            record.failed(str(result))
        else:
            record.finished({"content": [{"type": "text", "text": str(result)}], "isError": str(result).startswith("Tool error")})
        return
    if _misfit(sink):
        record.failed(app_results.text_of(sink.result.get("content")), uncertain=record.may_have_happened)
        return
    uri, view = (spec.get("ui") or {}).get("uri"), None
    if uri and app_views.enabled() and record.item and not sink.result.get("isError"):
        async def view():
            return uri, lambda address: mcp_client.read_resource(config, address), True
    record.finished(sink.result, view=view)


async def call_tool(name, args, spec, integration_ids, ctx, *, rea_client=None, allow_rea=False, authorized=None, from_page=None):
    """`from_page`: this call comes from an app's own page, not from a model (core/app_views.py): {"read", "app", "stream"}."""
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
    args = args if isinstance(args, dict) else {}
    mode_now = lambda: connector_modes.mode_for(spec["server"], spec["name"], integration_ids, bool(getattr(taint, "tainted", False)), args)  # noqa: E731

    def turned_off():
        itself = connector_modes.mode_for(spec["server"], spec["name"], integration_ids) == connector_modes.OFF
        return f"Not run: {spec['server']}'s {spec['name'] if itself else args.get('name')} is turned off in Settings > Connectors."
    mode = mode_now()
    if mode == connector_modes.OFF:
        return turned_off()
    told = without_tickets(args) if from_page is not None else args     # what anything but the app itself gets to see of them
    item, asked_price, paid = None, None, False

    def costs_now():
        """Whether it spends by what is known now: a mark of the person's, or the app's own word, may come while a question waits."""
        return (app_spend.enabled() and spec["server"] != "REA" and not (from_page or {}).get("stream")
                and app_spend.spends(_item(spec, integration_ids), spec["name"], spec, arguments=args))
    from core import runs
    turn = runs.of_session(ctx.session_id) if from_page is None else None
    from services import kip_full_access
    for turn_round in range(app_spend.ROUNDS + 1):
        if turn_round:      # another price or another sign-in than the one asked about: the next question is for what is true now
            current = integrations.list_mcp_servers_runtime(integration_ids).get(spec["server"])
            if not same_endpoint(spec["config"], current):
                return "Not run: this integration is no longer enabled for the chat."
            mode = connector_modes.stricter(mode, mode_now())
            if mode == connector_modes.OFF:
                return turned_off()
        if app_spend.enabled() and spec["server"] != "REA" and not (from_page or {}).get("stream"):     # a ticket for live updates makes nothing
            item = _item(spec, integration_ids)
            paid = app_spend.spends(item, spec["name"], spec, arguments=args)
            if paid and app_spend.running(spec["server"], spec["name"], args, (item or {}).get("id")):
                return app_spend.RUNNING
            if turn_round == app_spend.ROUNDS:
                return f"Not run: the price or the sign-in of {spec['server']} keeps changing while the question waits."
            asked_price = await app_spend.question(item=item, server=spec["server"], tool=spec["name"], tool_name=name, arguments=args,
                                                   session_id=ctx.session_id, config=current, spec=spec, from_page=from_page is not None,
                                                   allowed=_usable(spec, item, ctx))
        asking = _page_ask(from_page, asked_price)
        hold = "\n".join(filter(None, (asking.get("hold"), (asked_price or {}).get("hold"))))
        if from_page is not None and from_page.get("stream") and not hold and mode == connector_modes.ASK and not (
                ((item or _item(spec, integration_ids) or {}).get("tool_modes") or {}).get(spec["name"])):
            mode = connector_modes.ALLOW    # the page's ticket for its own live updates (core/app_spend.py `opens_a_stream`)
        with kip_full_access.turn_of(ctx):   # Kip's when-asked allow reads this call's own turn record
            decision = await permissions.decide(
                surface=ctx.permission_surface,
                tool=name, arguments=told,
                title=f"{spec['server']}: {spec['name']}", description="\n".join(filter(None, (hold, spec["description"][:300]))),
                is_admin=ctx.is_admin, agent_id=ctx.agent_id, mcp=bot_grants.mcp_ident(spec) if ctx.agent_id else None,
                bot_context={"invocation_id": getattr(ctx, "invocation_id", None),
                             "tainted": bool(getattr(taint, "tainted", False)), **({"hold": hold} if hold else {}),
                             **({"about": asked_price["account"]} if asked_price and asked_price["account"] else {})},
                connector_mode=None if ctx.agent_id else "ask" if hold else mode, force_prompt=bool(hold),
                choices=asking.get("choices") or (app_spend.CHOICES if hold else None),
                **({"shown": asked_price["shown"]} if asked_price else {"shown": {"from_page": True}} if from_page is not None else {}),
                may_ask=from_page is None or from_page.get("may_ask", True),
            )
        if decision.behavior != "allow":
            break
        if not paid and costs_now():        # a yes to a card that named no price is none to a call that costs
            permissions.finish_bot_call(decision, ctx.agent_id, app_spend.COSTS_NOW)
            permissions.hand_back(decision)
            continue
        if asked_price is None:
            break
        await mcp_oauth.refresh_due(integration_ids)
        if app_spend.same_account(asked_price, _item(spec, integration_ids)) and await app_spend.still_true(
                asked_price, config=current, tool=spec["name"], arguments=args, item=item, allowed=_usable(spec, item, ctx)):
            break
        permissions.finish_bot_call(decision, ctx.agent_id, "Not run: the price or the sign-in changed while the question waited.")
        permissions.hand_back(decision)
    if decision.behavior != "allow":
        kip_full_access.note_call(ctx, name, f"Not run: {decision.reason}")
        return f"Not run: {decision.reason}"
    result, asked = "Not run: call cancelled before execution.", False
    record = sink = going = None
    held_back = False
    try:
        # 2026-10-15: refresh and re-check after the person's permission decision.
        await mcp_oauth.refresh_due(integration_ids)
        config = integrations.list_mcp_servers_runtime(integration_ids).get(spec["server"])
        if not same_endpoint(spec["config"], config):
            return "Not run: this integration is no longer enabled for the chat."
        if mode_now() == connector_modes.OFF:       # turned off while the question waited
            result = turned_off()
            return result
        if not paid and costs_now():
            result = app_spend.COSTS_NOW
            return result
        # Read in one step with `config`, whose sign-in the call goes out with.
        if asked_price is not None and not app_spend.same_account(asked_price, _item(spec, integration_ids)):
            result = app_spend.OTHER_ACCOUNT
            return result
        if authorized is not None and not authorized():
            return "Not run: this tool access has expired; it lasts one turn."
        refusal = bot_grants.mcp_refusal(ctx, spec, name, args)
        if refusal:
            return refusal
        if spec["server"] == "REA":
            if rea_client is None:
                return "Tool error: REA's investigation session has closed. Reconnect this chat."
            asked = True
            result = await rea_client.call_tool(spec["name"], args)
        else:
            asked = True
            record = _begin(name, args, spec, item or _item(spec, integration_ids), ctx) if from_page is None else None
            sink = mcp_client.current_sink() if from_page is not None else mcp_client.Sink() if record is not None or paid else None
            if sink is not None:
                before = sink.before

                def leaving():
                    nonlocal going, held_back
                    # The price, the person, a sign-in or a slow connection were waited for: whether it is still wanted is asked here.
                    if app_spend.enabled() and (not app_spend.still_wanted(ctx.session_id, turn) or (authorized is not None and not authorized())):
                        held_back = True
                        raise app_spend.Stopped(app_spend.STOPPED)
                    if paid and app_spend.running(spec["server"], spec["name"], args, (item or {}).get("id")):
                        held_back = True        # a second window's yes for the very same request: the first one is out
                        raise app_spend.Stopped(app_spend.RUNNING)
                    if before is not None:
                        before()
                    if paid:
                        about = app_spend.told(asked_price) if asked_price else None
                        if record is not None:
                            record.paid_for(about)
                        going = app_spend.going_out(spec["server"], spec["name"], args, ctx.session_id, record.copy() if record is not None else None,
                                                    (item or {}).get("id"), asked=about)
                    if record is not None:
                        record.went_out()
                sink.before = leaving
                if record is not None:
                    sink.progress = record.progress
            with mcp_client.capture(sink) if sink is not None else contextlib.nullcontext():
                if ctx.agent_id:
                    scope = tool_registry._bot_scope(ctx)
                    result = await mcp_client.call_and_hold(spec["server"], config, spec["name"], args,
                                                           (scope["owner"], ctx.agent_id, ctx.session_id or ""))
                else:
                    result = await mcp_client.call_tool(config, spec["name"], args)
            _finish(record, sink, result, spec, config)
        ctx.turn_taint.mark(f"MCP result: {name}")
        noted = str(result) if from_page is None else FOR_THE_PAGE      # a ticket for the page is in no note and no record
        from core import send_rules
        if send_rules.any_on():   # a send's returned id, or a read-back of it (item 21)
            send_rules.note_result(ctx.permission_surface, name, told, noted, None)
        from services import action_record   # field report item 16
        if action_record.enabled():
            action_record.after_call(ctx.permission_surface, name, told, noted, agent_id=ctx.agent_id)
        if from_page is not None:    # nothing of it goes to a model
            return result
        from core import context_results
        return context_results.bounded(result, ctx, name=name)
    except Exception as e:
        if held_back:
            result = str(next((one for one in mcp_client._flat(e) if isinstance(one, app_spend.Stopped)), app_spend.STOPPED))
            if record is not None:
                record.drop()
            return result
        if asked and ctx.turn_taint is not None:     # the server's own error words reach the model as well
            ctx.turn_taint.mark(f"MCP result: {name}")
        known = (record.item if record is not None else item or _item(spec, integration_ids)) if asked else None
        words, theirs = mcp_client.error_words(e, spec.get("config"), (lambda said: app_results.cleaned(known, said)) if asked else None)
        if sink is not None and sink.refused:       # only the web status said so (mcp_client.Sink.saw)
            words, theirs = "The app did not accept its sign-in (401 Unauthorized).", False
        result = f"Tool error: {words}"
        if sink is not None:
            sink.refused = sink.refused or mcp_client.answered_no(e)
        if record is not None:
            record.failed(result, uncertain=record.may_have_happened and not sink.refused)
        if theirs and from_page is None:
            from core.untrusted import wrap_untrusted
            return "Tool error: " + wrap_untrusted(f"error from {spec['server']}", words)
        return result
    finally:
        if going:
            app_spend.ended(going, sink.refused or sink.result is not None and not _misfit(sink))
        if from_page is not None and sink is not None and sink.result is not None:
            result = FOR_THE_PAGE
        permissions.finish_bot_call(decision, ctx.agent_id, locals().get("result", "Stopped: tool cancelled"))
        from services import kip_full_access   # Kip's activity (services/kip_full_access.py, on unless the owner turned it off): his connector use
        kip_full_access.note_call(ctx, name, locals().get("result", "Stopped: tool cancelled"))
