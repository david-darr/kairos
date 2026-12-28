"""A tool that would put a bot, a chat or a task on an API key nobody chose asks the person first, with one card that names it.

An API key costs money each time, and a bot with a model of its own is no longer asked about before its scheduled work uses that
key (services/key_consent.py). So the choice is the person's: one card each time, at every approval level and in a chat on Auto,
once or no. Not asked: a sign-in, a local model, a key the person allowed for work that runs by itself, and the key that this very
bot was given or this very chat runs on. A bot that is on the key only because nothing was picked is asked about.

`gate` is called by the one permission gate (core/permissions.py gate_bot_call) and is the one question for such a call. A new
tool that names a connection belongs in `_LOOK` (scripts/test_key_asks.py walks every tool). propose_team_setup asks on its own
card instead: `costs` keeps it a proposal at Full too (services/bot_team_changes.py). The person's own press in the pages is
their choice and does not come here.
"""
from __future__ import annotations

from typing import NamedTuple, Optional

FIELD_WORDS = {"soul": "standing instructions", "instructions": "standing instructions", "reply_style": "reply style", "enabled": "on or off",
               "speak_replies": "spoken replies", "memory_enabled": "memory"}
MODEL_FIELDS = ("endpoint_id", "model_override", "model_effort", "model", "model_version")


class _Step(NamedTuple):
    """What a call would do: the key it puts something on, when the person is to be asked about it, and what that is."""
    endpoint_id: str
    ask: Optional[dict]
    what: str
    more: str = ""
    bot_id: str = ""        # the bot it changes: a call may name it, and the key, by a name another one has later

    @property
    def about(self) -> str:
        return f"key {self.endpoint_id} bot {self.bot_id}"


def _key(endpoint_id) -> Optional[dict]:
    """The connection, when it is a key the person has not allowed for work that runs by itself."""
    from core import model_endpoints
    from services import key_consent
    endpoint = model_endpoints.get_endpoint(endpoint_id) if isinstance(endpoint_id, str) and endpoint_id else None
    return endpoint if endpoint and key_consent.unasked(endpoint) else None


def _given(bot: Optional[dict], endpoint_id: str) -> bool:
    """The person gave this bot that very key: as its model, or on the list it picks from."""
    from services import bot_model_choice as choice
    if not bot:
        return False
    return bot.get("endpoint_id") == endpoint_id or choice.on(bot) and any(e["endpoint_id"] == endpoint_id for e in bot.get("allowed_models") or [])


def _bot(bot: Optional[dict], endpoint_id, changes=()) -> Optional[_Step]:
    from services import bot_model_choice as choice
    if bot is None or not isinstance(endpoint_id, str) or not endpoint_id:
        return None
    if choice.on(bot) and not any(entry["endpoint_id"] == endpoint_id for entry in choice.allowed(bot)):
        return None     # not on the list it picks from: refused there (bot_model_choice.guard_default)
    others = sorted({FIELD_WORDS.get(name, name) for name in changes if name not in MODEL_FIELDS})
    return _Step(endpoint_id, None if _given(bot, endpoint_id) else _key(endpoint_id), f"Run {bot.get('name') or 'this bot'} on",
                 "Its scheduled work uses this key too, without another question." + (
                     f" The same step also changes its {', '.join(others)}." if others else ""), bot["id"])


def _own_model(ctx, args) -> Optional[_Step]:
    from core import tool_registry
    from services.agent_service import agent_service
    changes = args.get("changes")
    if not isinstance(changes, dict) or tool_registry._own_chat(ctx):
        return None     # refused there, without a card
    return _bot(agent_service.get(ctx.agent_id), changes.get("endpoint_id"))


def _undo(ctx, args) -> Optional[_Step]:
    from core import tool_registry
    from services.agent_service import agent_service
    bot = agent_service.get(ctx.agent_id) or {}
    receipt = next((r for r in bot.get("profile_proposals") or [] if r["id"] == args.get("receipt_id")), None)
    if tool_registry._own_chat(ctx) or not receipt or receipt.get("state") != "applied" or bot.get("revision", 0) != receipt["revision"]:
        return None     # refused there: undone already, or the bot changed since
    return _bot(bot, receipt["before"].get("endpoint_id"))


def _by_kip(ctx, args) -> Optional[_Step]:
    from services import kip_full_access as kip
    from services.agent_service import agent_service
    changes = args.get("changes")
    if not isinstance(changes, dict) or not changes.get("endpoint_id") or not kip.is_kip(ctx.agent_id):
        return None
    return _bot(agent_service.get(kip._target_bot(args.get("bot"))["id"]), changes["endpoint_id"], changes)


def _new_bot(ctx, args) -> Optional[_Step]:
    from core import bot_maker_tools as maker
    model = maker._model(args)
    return _Step(model["endpoint_id"], _key(model["endpoint_id"]), f"Make the bot {_short(args.get('name'))} on",
                 "Its scheduled work uses this key too, without another question.") if model else None


def _made_bot(ctx, args) -> Optional[_Step]:
    from core import bot_maker_tools as maker
    model, bot = maker._model(args), maker.made_bot(ctx, args.get("bot_id"))
    if not model or bot is None or maker.not_asked_now(ctx, bot):
        return None
    return _bot(bot, model["endpoint_id"], [name for name, value in args.items() if name != "bot_id" and value is not None])


def _child_chat(ctx, args) -> Optional[_Step]:
    from core import chat_bot, chat_family_tools
    from core.session_manager import session_manager
    from services import chat_family
    from services.agent_service import agent_service
    parent = session_manager.get_session(ctx.session_id) if ctx.session_id else None
    if not parent or chat_family_tools._refusal(ctx) or not str(args.get("model") or "").strip():
        return None     # without a name it is this chat's own model
    if chat_bot.attached(parent) and not chat_bot.answering(parent):
        parent = chat_bot.view(parent)      # Kairos answers here, on the model from before the bot (chat_family.start_child)
    endpoint_id = chat_family._resolve_model(parent, args["model"])[0]
    if not endpoint_id:
        return None
    bot = chat_bot.answering(parent)
    theirs = parent.get("model_endpoint_id") == endpoint_id or bot and _given(agent_service.get(bot), endpoint_id)
    return _Step(endpoint_id, None if theirs else _key(endpoint_id), f"Start the chat {_short(args.get('title') or args.get('brief'))} on")


def _kips_task(ctx, args) -> Optional[_Step]:
    """Names no model: it runs on Kip's own, else on the default, which is a key only when nothing else is connected."""
    from core import full_autonomy
    from core.session_manager import session_manager
    from services import chat_settings, kip_full_access as kip
    from services.agent_service import agent_service
    bot = agent_service.get(ctx.agent_id) if kip.is_kip(ctx.agent_id) else None
    endpoint_id = agent_service.chat_endpoint(bot) if bot else None
    if not endpoint_id:
        return None
    here = session_manager.get_session(ctx.session_id) or {}
    tainted = bool(ctx.turn_taint and ctx.turn_taint.tainted)
    if tainted and not full_autonomy.on_for(ctx.agent_id, ctx.session_id) or (here.get("thread") or {}).get("opened_by") == "task":
        return None     # only suggested, or refused in a task's own conversation (core/front_desk_tools.py)
    talks = chat_settings.watched(ctx) and here.get("model_endpoint_id") == endpoint_id      # the person talks to him on that very key
    return _Step(endpoint_id, None if talks or _given(bot, endpoint_id) else _key(endpoint_id),
                 f"Start the task {_short(args.get('ask') or args.get('brief'))} on")


_LOOK = {"agent_propose_model": _own_model, "agent_profile_undo": _undo, "kip_change_bot": _by_kip, "create_bot": _new_bot,
         "update_bot": _made_bot, "start_chat": _child_chat, "fd_start_task": _kips_task, "fd_make": _kips_task}


def _short(text) -> str:
    words = " ".join(str(text or "").split())
    return f"“{words[:59]}…”" if len(words) > 60 else f"“{words}”"


def _step(ctx, name: str, args) -> Optional[_Step]:
    """What the call would do, or None: it names no connection, or its own tool refuses it (a name nobody has, say)."""
    look = _LOOK.get(name)
    if look is None or not isinstance(args, dict):
        return None
    from services import chat_family
    try:
        return look(ctx, args)
    except (ValueError, KeyError, chat_family.Refused):
        return None


def costs(names) -> str:
    named = " and ".join(f"“{name}”" for name in names)
    return f"{named} are API keys: they cost money each time." if len(names) > 1 else f"{named} is an API key: it costs money each time."


def for_ops(ops: list) -> list[str]:
    """The names of the keys a proposed team setup would put a bot on, for its card."""
    from services.agent_service import agent_service
    found = {}
    for op in ops:
        endpoint = _key(op["fields"].get("endpoint_id"))
        if endpoint and not _given(agent_service.get(op["bot_id"]) if op.get("bot_id") else None, endpoint["id"]):
            found[endpoint["id"]] = endpoint["name"]
    return list(found.values())


async def gate(ctx, name: str, args):
    """The person's answer for a call that would use such a key, or None: nothing to ask, the ordinary gate decides."""
    step = _step(ctx, name, args)
    if step is None or step.ask is None:
        return None
    from core import full_autonomy, permissions
    endpoint = step.ask
    hold = costs([endpoint["name"]])
    outside = full_autonomy.read_outside(name, ctx)
    words = [hold, step.more, "This turn read outside content, such as an email or a page: check that you asked for this." if outside else ""]
    decision = await permissions.decide(
        surface=ctx.permission_surface, tool=name, arguments=args, title=f"{step.what} “{endpoint['name']}”, an API key?",
        description=" ".join(filter(None, words)),
        choices=[{"id": "once", "label": "Allow once", "behavior": "allow", "scope": "once"},
                 {"id": "reject", "label": "Deny", "behavior": "deny", "scope": "once"}],
        is_admin=ctx.is_admin, force_prompt=True, agent_id=ctx.agent_id,
        bot_context={"outer": True, "invocation_id": getattr(ctx, "invocation_id", None), "tainted": outside, "hold": hold,
                     "about": step.about})
    if decision.behavior != "allow":
        return decision
    if ctx.agent_id and not decision.request_id:    # a level or a saved rule is not the person's yes to spending
        return permissions.Decision("deny", "This needs the person's approval each time, and none was given.")
    now = _step(ctx, name, args)
    if now is not None and now.about != step.about:
        return permissions.Decision("deny", "The bot or the model that this names changed while the question waited. Ask again.")
    return decision
