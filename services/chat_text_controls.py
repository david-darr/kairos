"""A chat's header controls, worked by the person's own typed words (David's ask 2026-11-30).

"switch to supervised", "use Opus", and "yes" or "no" to the approval card the person is looking at do exactly
what the permission pill, the model picker and the approval buttons do, from the desktop, the phone layout and the
iPhone app alike, because all three send messages through POST /api/chat/live and this runs there, before any
model. core/text_controls.py reads the words; this applies them through the header's own code
(services/chat_controls.py and core/permissions.answer).

Where it never applies:
- a bot's conversation (bots keep their own approval levels) and Forge sessions;
- a message with attachments or references, or any text that did not arrive as the person's own message:
  tool output, web pages, emails, automations and bot-to-bot messages never reach this route;
- a script (`origin: "script"`: `kairos -p` and piped input, and any request carrying a terminal's token that
  does not say it was typed): the words go to the model unread (security review M1);
- a resent request: a request id that already started a turn is that turn, never a command (review H1).

Safety rules from the security review (2026-11-30):
- Raising the mode by text never raises it: the explicit words ("set permission mode to auto") get a line with a
  confirm button, which goes through the header's own control (H4). Lowering applies at once.
- An answer in words names the approval the person saw (`approval_id`, the card the client is showing). Only that
  approval is answered, and only while it is the one waiting; anything else answers nothing and says why (H2).
  Clients send it only for a draft begun while that same card was on screen (re-review R-H1): a draft begun before
  the card, or under another card, is held in the client's box and never sent as an answer or to the model.
- A message that names a card whose turn has ended and is not a yes or no is an ordinary message (R-L2).
- A "Switch to Full access" offer is live for CONFIRM_SECONDS from when the client draws it, never from history (R-L1).
- Spoken words (`origin: "voice"`, or any message while the chat's Open Mic is on) can lower the mode and change
  the model, but never raise the mode or answer an approval (M2).

What it leaves behind: a short line in the chat ("Permission set to Supervised"), saved with the typed words as
display-only messages that no model ever reads, and sent to every open client as a turn that starts and finishes
at once (services/chat_live.text_control_turn).
"""
import asyncio
import hashlib
import logging
from collections import OrderedDict

from fastapi import HTTPException

from core import accounts, app_spend, mobile_activity, model_catalog, model_discovery, model_endpoints, permissions, text_controls
from core.auth import SINGLE_USER, auth_manager
from core.session_manager import session_manager
from services import chat_controls, chat_live, chat_service

logger = logging.getLogger(__name__)

SELECTABLE_KINDS = ("claude_cli", "codex_cli", "antigravity_cli", "api")
CATALOG_WAIT_SECONDS = 8
ORIGINS = ("typed", "voice", "script")
# How long a "Switch to Full access" offer stays live after its line is drawn (re-review R-L1). Ten minutes is time
# to read what Full access allows and decide, and short enough that the button never sits in a chat as a forgotten
# one-click raise after the person has moved on. Clients count it from when the line reaches them live, so a device
# with a wrong clock cannot stretch it, and they never offer it again from history (a reload, a reopened chat).
CONFIRM_SECONDS = 600
# (user, session, request id) -> {"fingerprint", "result"}: the first answer, for a retried send of the same words.
_answered: "OrderedDict[tuple, dict]" = OrderedDict()
_ANSWERED_LIMIT = 200


def owns(session: dict, user: str) -> bool:
    """The chat's own person: its owner, or on a single-user install the one local user (as /respond checks)."""
    owner = session.get("owner_user")
    return accounts.same_person(owner, user) or (owner is None and (user == SINGLE_USER or auth_manager.is_admin(user)))


def _fingerprint(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8", "replace")).hexdigest()


async def handle(session_id: str, user: str, text: str, *, has_extras: bool = False, request_id: str | None = None,
                 approval_id: str | None = None, origin: str = "typed") -> dict | None:
    """Apply a typed header command, or None when the message is an ordinary one for the model."""
    session = chat_live.require_session(session_id, user)
    if session.get("agent_id") or session.get("forge") or has_extras or not isinstance(text, str):
        return None
    if origin not in ORIGINS or origin == "script":
        return None  # a script's words go to the model unread; it can never raise or approve (M1)
    if text.lstrip().startswith("/"):
        return None
    if session.get("open_mic"):
        origin = "voice"  # while Open Mic listens, any message may be the room talking, not the person typing (M2)
    fingerprint = _fingerprint(text)
    key = (user, session_id, request_id) if request_id else None
    if key:
        # A request id that already started a turn is that turn: chat_live.start answers the resend with it.
        # It is never read again as words, so a lost "continue" can never come back as a "yes" (H1).
        if mobile_activity.find_request(user, session_id, request_id):
            return None
        cached = _answered.get(key)
        if cached:
            if cached["fingerprint"] != fingerprint:
                raise HTTPException(409, "This request ID was already used for a different message")
            return cached["result"]
    if chat_live.is_processing(session_id) or chat_service.is_busy(session_id):
        result = _answer_approval(session_id, session, user, text, approval_id, origin)
    elif (approval_id and origin == "typed" and text_controls.approval_answer(text) is not None
          and any(request["id"] == approval_id for request in _waiting(session_id))):
        # No turn runs, and the card is a connected app's own screen asking (core/app_views.py): the same rules, this card only.
        result = _answer_approval(session_id, session, user, text, approval_id, origin)
    elif (approval_id and origin == "typed" and text_controls.approval_answer(text) is not None
          and _answer_expired_card(session_id, user, text, approval_id)):
        result = _answer_expired_card(session_id, user, text, approval_id, answer=True)
    elif approval_id and text_controls.approval_answer(text) is not None:
        # A "yes" or "no" to a card that is gone (its turn ended): never send it to the model as a new prompt.
        result = {"text_control": {"kind": "approval", "outcome": "gone",
                                   "line": "That approval is no longer waiting, so nothing was run."}}
    else:
        # Anything else is an ordinary message, even if the client still named a card that has gone with its turn
        # (re-review R-L2): it is read like any other, and reaches the model unless it is a header command.
        from core import chat_bot   # a bot answers here with its own approval level: these words are for it
        result = None if chat_bot.attached(session) else await _change_header(session_id, session, user, text, origin)
    if key and result is not None:
        _answered[key] = {"fingerprint": fingerprint, "result": result}
        while len(_answered) > _ANSWERED_LIMIT:
            _answered.popitem(last=False)
    return result


# -- approvals ----------------------------------------------------------------------------------------------

def _answer_expired_card(session_id: str, user: str, text: str, approval_id: str, answer: bool = False):
    """A "yes" or "no" naming one expired card of this chat (card_typed_keep, services/chat_card_inbox.py). Without
    `answer`, only says whether that card is waiting for this person; with it, answers that card and nothing else."""
    from services import chat_card_inbox, task_park
    from core import host_features
    if not host_features.enabled("card_typed_keep"):
        return None
    row = chat_card_inbox.get(str(approval_id).removeprefix("expired:"))
    if (row is None or row.get("session_id") != session_id or row.get("owner") != user
            or not chat_card_inbox._live(row)):
        return None
    if not answer:
        return True
    allow = text_controls.approval_answer(text) == "allow"
    if allow and row.get("only_no"):
        return _approval("not_an_answer", task_park.TOO_LITTLE)
    done = chat_card_inbox.answer_in_words(session_id, row["id"], allow, user)
    if done is None:
        return _approval("gone", "That approval is no longer waiting, so nothing was run.")
    title = str(row.get("title") or row.get("tool") or "the request")[:120]
    line = f"{'Approved' if allow else 'Denied'}: {title}"
    return _approval("allow" if allow else "deny", line, expired_id=row["id"])


def _waiting(session_id: str) -> list[dict]:
    return [request for request in permissions.pending_for(f"chat:{session_id}", own=True) if request.get("kind") == "permission"]


def _approval(outcome: str, line: str, **extra) -> dict:
    return {"text_control": {"kind": "approval", "outcome": outcome, "line": line, **extra}}


def _answer_approval(session_id: str, session: dict, user: str, text: str, approval_id: str | None,
                     origin: str) -> dict | None:
    """While a turn runs: "yes" or "no" answers the approval card the person is looking at, and nothing else.

    None leaves the message to the normal path, which refuses it as busy (409), as before this feature."""
    if origin != "typed":
        return None  # spoken words: the busy refusal stands (M2)
    waiting = _waiting(session_id)
    if not waiting:
        # The card the person answered was answered elsewhere or ended; with no card named, the busy refusal stands.
        return _approval("gone", "That approval is no longer waiting, so nothing was run.") if approval_id else None
    answer = text_controls.approval_answer(text)
    if answer is None:
        # Not a yes or no. A client that named the card it shows keeps the words in its box and says why;
        # any other client gets the busy refusal it always had (L3).
        if not approval_id:
            return None
        return _approval("not_an_answer", "An approval is waiting, so nothing was run. Say yes or no, or use the buttons.")
    if not owns(session, user):
        raise HTTPException(403, "Only this chat's owner can answer its approval.")
    if not approval_id:
        # The client did not say which card it shows, so a "yes" could land on a card nobody saw (H2).
        raise HTTPException(409, "An approval is waiting. Answer it with its buttons: this app did not say which "
                                 "approval it was showing, so nothing was run.")
    # The reply's question and one of an app's page stand side by side, each on its own card: the words count for the kind named.
    own = permissions.own_requests(f"chat:{session_id}")
    if any(request["id"] == approval_id for request in waiting):
        waiting = [request for request in waiting if (request["id"] in own) == (approval_id in own)]
    if len(waiting) > 1:
        return _approval("ambiguous", "Two approvals are waiting, so nothing was run. Answer each with its own buttons.")
    request = waiting[0]
    if request["id"] != approval_id:
        title = str(request.get("title") or request.get("tool") or "another request")[:120]
        return _approval("stale", f"The approval you answered is no longer waiting. Another one is: {title}. "
                                  "Nothing was run. Read it, then answer it.", waiting_id=request["id"])
    behavior = "allow" if answer == "allow" else "deny"
    choice = next((c for c in request.get("choices") or [] if c.get("behavior") == behavior and c.get("scope") == "once"), None)
    if choice is None and behavior == "allow" and app_spend.short(request.get("price")):
        return _approval("not_an_answer", "There is not enough left for this, so nothing was run. Say no, or use the card's buttons.")
    if choice is None:
        return _approval("ambiguous", "This approval cannot be answered in words. Use its buttons.")
    if not permissions.answer(request["id"], choice["id"], user, via="text"):
        return _approval("gone", "That approval is no longer waiting, so nothing was run.")
    permissions._card_settle(request["id"], "allowed" if behavior == "allow" else "denied", "Answered in words.")
    chat_live.permission_answered(request["id"])
    title = str(request.get("title") or request.get("tool") or "the request")[:120]
    line = f"{'Approved' if behavior == 'allow' else 'Denied'}: {title}"
    chat_live.note_text_control(session_id, line)
    return _approval(behavior, line, request_id=request["id"])


# -- the permission mode and the model ----------------------------------------------------------------------

async def _change_header(session_id: str, session: dict, user: str, text: str, origin: str) -> dict | None:
    command = text_controls.parse(text)
    if command is None:
        return None
    # Work out the change first (a typed model name may wait on a provider's model list), then apply it and tell
    # every client while holding the chat, so a turn that starts meanwhile is refused before anything changes and
    # a change once made is always reported as made (L1).
    if command["kind"] in ("mode", "mode_unknown"):
        plan = _plan_mode(session, user, command, origin)
    else:
        plan = await _plan_model(session, command)
        if plan is None:
            return None  # a bare "use X" that names no model of theirs is an ordinary message
    if chat_live.is_processing(session_id):
        raise HTTPException(409, "This chat is busy. Wait for the current response to finish.")
    chat_service.claim_session(session_id)
    try:
        control = await plan(session_id, user)
        session_manager.append_message(session_id, "user", text.strip(), extra={"display_only": True, "text_control": True})
        session_manager.append_message(session_id, "assistant", control["line"],
                                       extra={"display_only": True, "kind": "text_control", "text_control": control})
        turn = chat_live.text_control_turn(session_id, user, text.strip(), control["line"], control)
    finally:
        chat_service.release_session(session_id)
    return {**turn, "text_control": control}


def _settled(control: dict):
    async def apply(session_id: str, user: str) -> dict:
        return control
    return apply


def _plan_mode(session: dict, user: str, command: dict, origin: str):
    previous = session.get("permission_mode") or "base"
    unchanged = {"kind": "permission", "changed": False, "mode": previous, "previous": previous}
    if command["kind"] == "mode_unknown":
        return _settled({**unchanged, "line": f"{command['asked']} is not a permission mode. The choices are Supervised, "
                                              "which asks before a tool runs, and Full access (Auto)."})
    mode = command["mode"]
    label = text_controls.PERMISSION_LABELS[mode]
    if mode == previous:
        return _settled({**unchanged, "line": f"Permission is already {label}."})
    if mode == "auto":
        if not auth_manager.is_admin(user):
            # The header offers Full access to admins only; words get the same answer.
            return _settled({**unchanged, "line": "Full access is for admins only, so permission stays Supervised."})
        if origin != "typed":
            return _settled({**unchanged, "line": "Permission stays Supervised: spoken words cannot raise it. "
                                                  "Use the permission control."})
        # Text alone never raises (H4): the line offers a button that confirms through the header's own control.
        return _settled({**unchanged, "confirm": "auto", "confirm_seconds": CONFIRM_SECONDS,
                         "line": "Full access lets tools in this chat run without asking. To switch, confirm with "
                                 "Switch to Full access, or pick it in the permission control."})

    async def apply(session_id: str, user: str) -> dict:
        await chat_controls.apply_permission_mode(session_id, mode, user, via="text")
        return {"kind": "permission", "changed": True, "mode": mode, "previous": previous, "raised": False,
                "line": f"Permission set to {label}."}
    return apply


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


async def _plan_model(session: dict, command: dict):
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
        return _settled({"kind": "model", "changed": False, "status": "unknown", "line": line, "close": close})
    if found["status"] == "many":
        names = [text_controls.describe(choice) for choice in found["choices"]]
        line = (f"Which one? {command['query']} could be {', '.join(names[:-1])} or {names[-1]}. "
                f"Say, for example, use {names[0]}.")
        return _settled({"kind": "model", "changed": False, "status": "ambiguous", "line": line, "choices": names})
    choice = found["choice"]
    label = text_controls.describe(choice)
    if session.get("model_endpoint_id") == choice["endpoint_id"] and session.get("model_override") == choice["override"]:
        return _settled({"kind": "model", "changed": False, "status": "same", "line": f"The model is already {label}.",
                         "model_endpoint_id": choice["endpoint_id"], "model_override": choice["override"]})

    async def apply(session_id: str, user: str) -> dict:
        # A different model drops the reasoning level, as the picker does: levels are per model.
        result = await chat_controls.set_model(session_id, choice["endpoint_id"], choice["override"], None, held=True)
        return {"kind": "model", "changed": True, "status": "changed", "line": f"Model changed to {label}.",
                "model_endpoint_id": result["model_endpoint_id"], "model_override": result["model_override"],
                "effort": result["effort"], "label": label}
    return apply
