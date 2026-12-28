"""The person's own pages for the 2.4.0 field-report items (Designs/Field reports/spec.md): Settings > Personal >
Standing rules, Bots > Automations > Scheduled emails, and the status chips in Settings > Models and connections.

Each route answers 404 while its host feature is off. The owner is the signed-in person (require_user), never a
request field; these are the person's own acts, so they need no approval card (a model's changes go through the tools
in core/tool_registry.py and the one gate).
"""
from __future__ import annotations

from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from core.middleware import require_user

router = APIRouter(prefix="/api/field", tags=["field-reports"])


def _on(feature: str) -> None:
    from core import host_features
    if not host_features.enabled(feature):
        raise HTTPException(status_code=404, detail="not available")


# Which of the field-report features with a screen are on, so the web UI draws a page or a switch only while its
# routes answer (the web app has no other flag map; the phone gets host_features.advertised()).
SCREENS = ("standing_rules", "email_batches", "limit_watch", "task_run_recovery", "routine_access_check",
           "chat_auto_handoff", "chat_card_inbox", "task_approval_park",
           # 2.4.0 field runs
           "task_connectors_unattended", "alert_self_test", "watchdog_status", "late_skip_alert",
           "watch_status_tool", "watch_backup_contact", "task_declared_tools",
           # 2.4.0 desktop Home (on by default)
           "home_scenes", "know_how", "skill_sharing_by_level", "learning_offer",
           # 2.4.0 Chats: archived chats, and a bot that answers in an ordinary chat and may pick its model
           "chat_archive", "chat_archive_from_chat", "chat_bot", "bot_model_choice",
           # 2.4.0 connected apps in a chat: "@" lists them, and Settings > Connectors shows them as drawn
           "chat_app_results")


@router.get("/features")
async def features(user: str = Depends(require_user)) -> dict:
    from core import host_features
    return {"on": [name for name in SCREENS if host_features.enabled(name)]}


# -- standing rules --------------------------------------------------------------------------------------------------

class RuleText(BaseModel):
    text: str = Field(min_length=1, max_length=400)


class RuleRestore(BaseModel):
    id: Optional[str] = Field(default=None, max_length=16)
    kind: Literal["rule", "correction"] = "rule"
    text: str = Field(min_length=1, max_length=400)
    at: Optional[float] = None
    source: Optional[str] = Field(default=None, max_length=80)


def _rules():
    from services import standing_rules
    _on(standing_rules.FEATURE)
    return standing_rules


@router.get("/standing-rules")
async def list_rules(user: str = Depends(require_user)) -> dict:
    rules = _rules()
    return {"rules": [rules.view(row) for row in rules.list_for(user)], "max": rules.MAX_RULES}


@router.post("/standing-rules")
async def add_rule(body: RuleText, user: str = Depends(require_user)) -> dict:
    rules = _rules()
    try:
        return rules.view(rules.add(user, body.text, "rule", source="here"))
    except rules.RuleError as problem:
        raise HTTPException(status_code=400, detail=str(problem))


@router.patch("/standing-rules/{rule_id}")
async def edit_rule(rule_id: str, body: RuleText, user: str = Depends(require_user)) -> dict:
    rules = _rules()
    try:
        return rules.view(rules.update(user, rule_id, body.text))
    except rules.RuleError as problem:
        raise HTTPException(status_code=404 if "No standing rule" in str(problem) else 400, detail=str(problem))


@router.delete("/standing-rules/{rule_id}")
async def remove_rule(rule_id: str, user: str = Depends(require_user)) -> dict:
    """Removed at once; the answer is the whole row, which the Undo toast sends back to /restore."""
    rules = _rules()
    try:
        return rules.remove(user, rule_id) | {"owner": None}
    except rules.RuleError as problem:
        raise HTTPException(status_code=404, detail=str(problem))


@router.post("/standing-rules/restore")
async def restore_rule(body: RuleRestore, user: str = Depends(require_user)) -> dict:
    rules = _rules()
    source = body.source if body.source and (body.source == "here" or body.source.startswith("chat:")) else "here"
    try:
        return rules.view(rules.restore(user, {**body.model_dump(), "source": source}))
    except rules.RuleError as problem:
        raise HTTPException(status_code=400, detail=str(problem))


# -- scheduled emails ------------------------------------------------------------------------------------------------

class Recipient(BaseModel):
    recipient: Optional[str] = Field(default=None, max_length=320)


def _batches():
    from services import email_batches
    _on(email_batches.FEATURE)
    return email_batches


@router.get("/email-batches")
async def list_batches(user: str = Depends(require_user)) -> dict:
    return {"batches": _batches().list_for(user)}


@router.post("/email-batches/{batch_id}/cancel")
async def cancel_batch(batch_id: str, body: Recipient, user: str = Depends(require_user)) -> dict:
    """The whole rest of a batch (no recipient: the card's Cancel the rest, after its confirm) or one recipient."""
    batches = _batches()
    try:
        return batches.cancel(user, batch_id, body.recipient)
    except batches.BatchError as problem:
        raise HTTPException(status_code=404, detail=str(problem))


@router.post("/email-batches/{batch_id}/undo-cancel")
async def undo_cancel_batch(batch_id: str, body: Recipient, user: str = Depends(require_user)) -> dict:
    batches = _batches()
    if not body.recipient:
        raise HTTPException(status_code=400, detail="Undo is for one recipient.")
    try:
        return batches.undo_cancel(user, batch_id, body.recipient)
    except batches.BatchError as problem:
        raise HTTPException(status_code=404, detail=str(problem))


# -- connection status chips -----------------------------------------------------------------------------------------

@router.get("/connection-status")
async def connection_status(user: str = Depends(require_user)) -> dict:
    from services import limit_watch
    _on(limit_watch.FEATURE)
    return {"connections": limit_watch.status()}
