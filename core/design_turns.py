"""Which model a design chat runs on (David, 2026-12-04: his design came from a mid-tier model at no set effort).

When the account opts in (Settings key design_model = "strongest"), a chat that is designing gets the strongest model its
connection offers and high reasoning effort, unless the person chose otherwise. The default is "chat": a design chat
keeps the chat's own model (David, 2026-12-04, for usage):

- a model the person picked for this chat is kept (their pick wins; only an unset effort is raised to high);
- a bot's chat and a Forge chat keep their own model;
- Settings key design_model = "chat" (the default) leaves every chat on its own model;
- an API or local connection has one model and no effort levels, so nothing changes there.

A chat is designing when Design mode is on, a design is linked to it, or its latest message asks for one (a poster,
a website design, a deck, a logo...). services/chat_service.py asks expected() when it builds a chat's connection and
again at each turn, and reconnects (resuming the same conversation) when the answer changed.
"""
from __future__ import annotations

import re
from typing import Optional

EFFORT = "high"
_MAKE = r"(?:make|create|design|redesign|draw|build|mock ?up|sketch|draft|put together|lay ?out|generate|need|want)"
_THING = (r"(?:design|redesign|mock-?up|wireframe|poster|flyer|brochure|slide ?deck|pitch ?deck|deck|slides|presentation|"
          r"landing page|home ?page|website|web ?site|web page|app screen|home screen|screens?|onboarding|ui|logo|"
          r"wordmark|icon(?: set)?|icons|infographic|diagram|flowchart|one-pager|banner|social post|instagram post|"
          r"business card|invitation|menu|certificate|resume|newsletter)")
# "make a note about the website outage" is not a design request: nothing that reads as another kind of work, or
# as the subject of it, may sit between the verb and the thing, and the thing is not the start of a code job.
_NOT = r"(?:(?!\b(?:about|regarding|note|task|reminder|event|email to|message|summary|search|find|fix|bug)\b)[^.?!\n])"
_CODE = r"(?!\s+(?:scraper|crawler|code|repo|server|backend|api|bug|outage|test)\b)"
_ASK = re.compile(rf"\b{_MAKE}\b{_NOT}{{0,80}}?\b{_THING}\b{_CODE}|^\s*(?:design|redesign|mock ?up)\b", re.I)


def asks_for_design(text: str) -> bool:
    return bool(_ASK.search((text or "")[:600]))


def is_design_chat(session_id: Optional[str], session: Optional[dict]) -> bool:
    if not session_id or not session:
        return False
    from core import design_store
    if design_store.design_mode(session_id) or design_store.designs_for_chat(session_id):
        return True
    last = next((m for m in reversed(session.get("messages") or []) if m.get("role") == "user"), None)
    return asks_for_design(str((last or {}).get("content") or ""))


def expected(endpoint: dict, session_id: Optional[str], session: Optional[dict]) -> Optional[tuple]:
    """(model, effort) this design chat should run on, or None when the chat's own choice stands."""
    if not session or session.get("agent_id") or session.get("forge"):
        return None
    from core import cli_env, model_catalog, settings
    kind = endpoint.get("kind")
    if kind not in model_catalog.CATALOG_KINDS or settings.get_setting("design_model") == "chat":
        return None
    try:
        if not is_design_chat(session_id, session):
            return None
    except Exception:
        return None
    override = session.get("model_override")
    model = (endpoint.get("model") if override is None else override) or None
    effort = session.get("model_effort")
    account = cli_env.account_for_endpoint(endpoint)
    if override is None:
        from services import bot_model_tiers
        strong = bot_model_tiers.express(endpoint, "strong")
        if strong:
            model = strong.get("model_override") or endpoint.get("model") or None
            if effort is None and strong.get("model_effort"):
                effort = strong["model_effort"]
    if effort is None and model_catalog.validate_effort(kind, model, EFFORT, account):
        effort = EFFORT
    if effort is not None and not model_catalog.validate_effort(kind, model, effort, account):
        effort = None
    return model, effort
