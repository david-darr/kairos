"""A chat header's two settings, as one path for every way of changing them (2026-11-30).

The permission pill and the model picker (routes/session_routes.py) and the same changes typed in plain words
(services/chat_text_controls.py) all come here, so a typed change is exactly what the header does: the same
checks, the same refusals, the same reconnect and the same audit entry. Moved out of the routes unchanged.
"""
import contextlib
import re

from fastapi import HTTPException

from core import model_catalog, model_endpoints, permissions
from core.auth import auth_manager
from core.session_manager import session_manager
from services import chat_service



def _catalog_owner(endpoint: dict):
    """Whose Codex model list an effort is checked against: the connection's own sign-in (core/cli_sign_ins.py)."""
    from core import cli_env
    try:
        return cli_env.account_for_endpoint(endpoint)
    except cli_env.SignInUnavailable:
        return None

async def apply_permission_mode(session_id: str, mode: str, user: str, *, via: str | None = None) -> dict:
    """Set a chat's mode. The caller holds the session (idle_session or chat_service.session_operation)."""
    if mode == "auto" and not auth_manager.is_admin(user):
        raise HTTPException(403, "Auto mode is available only to admins")
    session = session_manager.get_session(session_id)
    if session is None:
        raise HTTPException(404, "session not found")
    if session.get("permission_mode", "base") != mode:
        await chat_service.close_session_brain(session_id)
        session_manager.set_permission_mode(session_id, mode)
        permissions.record_mode_change(session_id, mode, user, via=via)
    return {"mode": mode}


def _choosing_bot(session_id: str) -> dict | None:
    """The bot that answers in this conversation, when it picks its model from a list (services/bot_model_choice.py): its
    own conversation, or an ordinary chat it answers in, also while Kairos takes one message there."""
    from core import chat_bot
    from services import bot_model_choice
    from services.agent_service import agent_service
    session = session_manager.get_session(session_id) or {}
    agent_id = session.get("agent_id") or chat_bot.attached(session)
    bot = agent_service.get(agent_id) if agent_id else None
    return bot if bot_model_choice.on(bot) else None


async def set_model(session_id: str, model_endpoint_id: str | None, model_override: str | None,
                    effort: str | None, *, held: bool = False) -> dict:
    """Select a provider and a session-local model variant. Takes the session itself, unless the caller already
    holds it (`held`: a change typed in words holds the chat from the change to its line, 2026-11-30)."""
    endpoint = model_endpoints.get_endpoint(model_endpoint_id) if model_endpoint_id else None
    if model_endpoint_id and endpoint is None:
        raise HTTPException(400, "model endpoint not found")
    override = model_override
    if override is not None:
        if not endpoint or endpoint["kind"] not in ("claude_cli", "codex_cli", "antigravity_cli", "api"):
            raise HTTPException(400, "Model versions are available only for CLI and API endpoints")
        override = override.strip()
        if len(override) > 160 or (override and not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:/+\[\]-]*", override)):
            raise HTTPException(400, "Enter a valid model ID (160 characters maximum)")
    # Reasoning effort (David's ask 2026-09-15). Validated server-side
    # against what the provider actually advertises for the chosen model,
    # because the CLI itself won't catch a bad one: `codex exec
    # --strict-config` rejects unknown config keys but not unknown values,
    # so an invalid effort would reach the provider and fail the turn with a
    # far less useful message. The model being validated against is the one
    # this call is setting, not the session's current one.
    if effort is not None:
        effort = effort.strip() or None
    if effort is not None:
        if not endpoint:
            raise HTTPException(400, "Choose a model before setting a reasoning level")
        resolved_model = (endpoint.get("model") if override is None else override) or None
        # 2026-10-14: an attached bot chat inherits its bot's version when
        # the session has no pin. Validate a new effort against that actual
        # version, while ordinary sessions keep the connection rule above.
        if override is None:
            from core import chat_bot
            session = session_manager.get_session(session_id) or {}
            answers = session.get("agent_id") or chat_bot.attached(session)
            if answers and session.get("model_endpoint_id") == model_endpoint_id:
                from services.agent_service import agent_service
                agent = agent_service.get(answers)
                if agent and agent.get("endpoint_id") == model_endpoint_id and agent.get("model_override") is not None:
                    resolved_model = agent["model_override"] or None
        if not model_catalog.validate_effort(endpoint["kind"], resolved_model, effort, _catalog_owner(endpoint)):
            raise HTTPException(400, "That reasoning level isn't supported by the selected model")
    bot = _choosing_bot(session_id)
    if bot is not None and endpoint is not None:
        from services import bot_model_turn
        if not bot_model_turn.may_use(bot["id"], endpoint["id"], override or endpoint.get("model")):
            raise HTTPException(409, f"That model is not on {bot['name']}'s list. Add it in Access first.")
    async with (contextlib.nullcontext() if held else chat_service.session_operation(session_id)):
        if bot is not None:
            from services import bot_model_turn
            if endpoint is None:   # no model named: back to the bot's own pick, starting from its default
                bot_model_turn.unpin(session_id)
                if not (session_manager.get_session(session_id) or {}).get("agent_id"):
                    await bot_model_turn.follow_bot(session_id, bot)
                return {"ok": True, "model_endpoint_id": None, "model_override": None, "effort": None}
            bot_model_turn.pin(session_id, bot, endpoint["id"], override)
        await chat_service.close_session_brain(session_id)
        previous = session_manager.get_session(session_id)
        if endpoint and endpoint["kind"] == "codex_cli" and not (endpoint.get("model") if override is None else override) and previous.get("model_override") != override:
            # A resumed thread may retain its old explicit model. Re-enter
            # through CLI defaults, with saved transcript replay, when the
            # user explicitly resets to an unpinned model.
            session_manager.set_codex_thread_id(session_id, None)
        if endpoint and endpoint["kind"] == "antigravity_cli" and not (endpoint.get("model") if override is None else override) and previous.get("model_override") != override:
            session_manager.set_antigravity_conversation_id(session_id, None)
        session_manager.set_model_endpoint(session_id, model_endpoint_id, override, effort)
    return {"ok": True, "model_endpoint_id": model_endpoint_id, "model_override": override, "effort": effort}
