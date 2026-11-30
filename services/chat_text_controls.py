"""A chat's header controls, worked by the person's own typed words (David's ask 2026-11-30).

"change chat permission to auto", "use Opus", and "yes" or "no" while an approval waits do exactly what the
permission pill, the model picker and the approval buttons do, from the desktop, the phone layout and the
iPhone app alike, because all three send messages through POST /api/chat/live and this runs there, before
any model. core/text_controls.py reads the words; this applies them through the header's own code
(services/chat_controls.py and core/permissions.answer).

Where it never applies:
- a bot's conversation (bots keep their own approval levels) and Forge sessions;
- a message with attachments or references, or any text that did not arrive as the person's own message:
  tool output, web pages, emails, automations and bot-to-bot messages never reach this route;
- an approval, unless the signed-in person owns the chat.

What it leaves behind: a short line in the chat ("Permission set to Supervised"), saved with the typed words
as display-only messages that no model ever reads, and sent to every open client as a turn that starts and
finishes at once (services/chat_live.text_control_turn). Raising the mode says so and can be undone the same
way the header is: the pill, or "switch to supervised".
"""
import asyncio
import logging
from collections import OrderedDict

from fastapi import HTTPException

from core import model_catalog, model_discovery, model_endpoints, permissions, text_controls
from core.auth import SINGLE_USER, auth_manager
from core.session_manager import session_manager
from services import chat_controls, chat_live, chat_service

logger = logging.getLogger(__name__)

SELECTABLE_KINDS = ("claude_cli", "codex_cli", "antigravity_cli", "api")
CATALOG_WAIT_SECONDS = 8
_answered: "OrderedDict[tuple, dict]" = OrderedDict()  # (user, session, request id) -> the first answer, for a retried send
_ANSWERED_LIMIT = 200


def owns(session: dict, user: str) -> bool:
    """The chat's own person: its owner, or on a single-user install the one local user (as /respond checks)."""
    owner = session.get("owner_user")
    return owner == user or (owner is None and (user == SINGLE_USER or auth_manager.is_admin(user)))


async def handle(session_id: str, user: str, text: str, *, has_extras: bool = False,
                 request_id: str | None = None) -> dict | None:
    """Apply a typed header command, or None when the message is an ordinary one for the model."""
    session = chat_live.require_session(session_id, user)
    if session.get("agent_id") or session.get("forge") or has_extras or not isinstance(text, str):
        return None
    if text.lstrip().startswith("/"):
        return None
    key = (user, session_id, request_id) if request_id else None
    if key and key in _answered:
        return _answered[key]
    if chat_live.is_processing(session_id) or chat_service.is_busy(session_id):
        result = _answer_approval(session_id, session, user, text)
    else:
        result = await _change_header(session_id, session, user, text)
    if key and result is not None:
        _answered[key] = result
        while len(_answered) > _ANSWERED_LIMIT:
            _answered.popitem(last=False)
    return result


# -- approvals ----------------------------------------------------------------------------------------------

def _waiting(session_id: str) -> list[dict]:
    return [request for request in permissions.pending_for(f"chat:{session_id}") if request.get("kind") == "permission"]


def _answer_approval(session_id: str, session: dict, user: str, text: str) -> dict | None:
    """While a turn runs: a clear yes or no answers its waiting approval; anything else runs nothing."""
    waiting = _waiting(session_id)
    if not waiting:
        return None  # no approval waits: the busy refusal stands, as before
    if not owns(session, user):
        raise HTTPException(403, "Only this chat's owner can answer its approval.")
    answer = text_controls.approval_answer(text)
    if answer is None or len(waiting) > 1:
        line = ("Two approvals are waiting, so nothing was run. Answer each with its own buttons."
                if len(waiting) > 1 else
                "An approval is waiting, so nothing was run. Say yes or no, or use the buttons.")
        return {"text_control": {"kind": "approval", "outcome": "ambiguous", "line": line}}
    request = waiting[0]
    behavior = "allow" if answer == "allow" else "deny"
    choice = next((c for c in request.get("choices") or [] if c.get("behavior") == behavior and c.get("scope") == "once"), None)
    if choice is None:
        return {"text_control": {"kind": "approval", "outcome": "ambiguous",
                                 "line": "This approval cannot be answered in words. Use its buttons."}}
    if not permissions.answer(request["id"], choice["id"], user):
        return {"text_control": {"kind": "approval", "outcome": "gone",
                                 "line": "That approval is no longer waiting, so nothing changed."}}
    permissions._card_settle(request["id"], "allowed" if behavior == "allow" else "denied", "Answered in words.")
    chat_live.permission_answered(request["id"])
    title = str(request.get("title") or request.get("tool") or "the request")[:120]
    line = f"{'Approved' if behavior == 'allow' else 'Denied'}: {title}"
    chat_live.note_text_control(session_id, line)
    return {"text_control": {"kind": "approval", "outcome": behavior, "line": line, "request_id": request["id"]}}


# -- the permission mode and the model ----------------------------------------------------------------------

async def _change_header(session_id: str, session: dict, user: str, text: str) -> dict | None:
    command = text_controls.parse(text)
    if command is None:
        return None
    if command["kind"] in ("mode", "mode_unknown"):
        control = await _change_mode(session_id, session, user, command)
    else:
        control = await _change_model(session_id, session, command)
        if control is None:
            return None  # a bare "use X" that names no model of theirs is an ordinary message
    async with chat_service.session_operation(session_id):
        session_manager.append_message(session_id, "user", text.strip(), extra={"display_only": True, "text_control": True})
        session_manager.append_message(session_id, "assistant", control["line"],
                                       extra={"display_only": True, "kind": "text_control", "text_control": control})
    turn = chat_live.text_control_turn(session_id, user, text.strip(), control["line"], control)
    return {**turn, "text_control": control}


async def _change_mode(session_id: str, session: dict, user: str, command: dict) -> dict:
    previous = session.get("permission_mode") or "base"
    if command["kind"] == "mode_unknown":
        return {"kind": "permission", "changed": False, "mode": previous, "previous": previous,
                "line": f"{command['asked']} is not a permission mode. The choices are Supervised, which asks before "
                        "a tool runs, and Full access (Auto)."}
    mode = command["mode"]
    label = text_controls.PERMISSION_LABELS[mode]
    if mode == previous:
        return {"kind": "permission", "changed": False, "mode": mode, "previous": previous,
                "line": f"Permission is already {label}."}
    if mode == "auto" and not auth_manager.is_admin(user):
        # The header offers Full access to admins only; words get the same answer.
        return {"kind": "permission", "changed": False, "mode": previous, "previous": previous,
                "line": "Full access is for admins only, so permission stays Supervised."}
    async with chat_service.session_operation(session_id):
        await chat_controls.apply_permission_mode(session_id, mode, user, via="text")
    raised = mode == "auto"
    line = (f"Permission set to {label}: tools in this chat now run without asking. To undo it, say switch to "
            "supervised or use the permission control." if raised else f"Permission set to {label}.")
    return {"kind": "permission", "changed": True, "mode": mode, "previous": previous, "raised": raised, "line": line}


async def _catalog(endpoint: dict, live: bool) -> list[dict]:
    if not live:
        return model_catalog.list_models(endpoint.get("kind") or "")
    try:
        return await asyncio.wait_for(model_discovery.list_for_endpoint(endpoint), CATALOG_WAIT_SECONDS)
    except Exception:
        logger.info("model list for a typed model change fell back to the saved catalog")
        return model_catalog.list_models(endpoint.get("kind") or "")


async def model_candidates(live: bool = True) -> list[dict]:
    """Every model the model picker offers this account: each connection, and each listed version of the
    connections that have versions. `live` False reads only the saved catalogs, never a provider: a bare
    "use X" or "try again" must not make an ordinary message wait on a network call."""
    endpoints = model_endpoints.list_endpoints()
    selectable = [endpoint for endpoint in endpoints if endpoint.get("kind") in SELECTABLE_KINDS]
    catalogs = dict(zip([e["id"] for e in selectable], await asyncio.gather(*(_catalog(e, live) for e in selectable))))
    out = []
    for endpoint in endpoints:
        name = endpoint.get("name") or endpoint.get("model") or "Model"
        base = {"endpoint_id": endpoint["id"], "endpoint_name": name}
        if endpoint["id"] not in catalogs:
            out.append({**base, "override": None, "label": endpoint.get("model") or name,
                        "names": [name, endpoint.get("model")]})
            continue
        aliases = {entry["id"]: entry.get("alias") for entry in model_catalog.list_models(endpoint.get("kind") or "")}
        out.append({**base, "override": None, "label": name, "names": [name]})
        for entry in catalogs[endpoint["id"]] or []:
            if not isinstance(entry, dict) or not entry.get("id"):
                continue
            out.append({**base, "override": entry["id"], "label": entry.get("display_name") or entry["id"],
                        "names": [entry.get("display_name"), entry["id"], entry.get("alias") or aliases.get(entry["id"])]})
    return out


async def _change_model(session_id: str, session: dict, command: dict) -> dict | None:
    candidates = await model_candidates(live=command["explicit"])
    current = session.get("model_endpoint_id")
    found = text_controls.match_models(command["query"], candidates, current, min_score=1 if command["explicit"] else 2)
    if found["status"] == "none":
        if not command["explicit"]:
            return None
        close = found["close"]
        offer = close or [text_controls.describe(c) for c in candidates if c["override"] is None][:4]
        line = (f"There is no model called {command['query']} here. "
                + (f"Close matches: {', '.join(offer)}." if close else
                   f"You can pick: {', '.join(offer)}." if offer else "Set up a model in Settings first."))
        return {"kind": "model", "changed": False, "status": "unknown", "line": line, "close": close}
    if found["status"] == "many":
        names = [text_controls.describe(choice) for choice in found["choices"]]
        line = (f"Which one? {command['query']} could be {', '.join(names[:-1])} or {names[-1]}. "
                f"Say, for example, use {names[0]}.")
        return {"kind": "model", "changed": False, "status": "ambiguous", "line": line, "choices": names}
    choice = found["choice"]
    label = text_controls.describe(choice)
    if session.get("model_endpoint_id") == choice["endpoint_id"] and session.get("model_override") == choice["override"]:
        return {"kind": "model", "changed": False, "status": "same", "line": f"The model is already {label}.",
                "model_endpoint_id": choice["endpoint_id"], "model_override": choice["override"]}
    # A different model drops the reasoning level, as the picker does: levels are per model.
    result = await chat_controls.set_model(session_id, choice["endpoint_id"], choice["override"], None)
    return {"kind": "model", "changed": True, "status": "changed", "line": f"Model changed to {label}.",
            "model_endpoint_id": result["model_endpoint_id"], "model_override": result["model_override"],
            "effort": result["effort"], "label": label}
