"""Kip's reorganised Settings (Designs/Kip/spec.md "Settings (reorganised)"; host feature kip_settings_v2).

- Rules: what Kip may do without asking, per kind (ask | auto | never), used when Kip's approval level is Custom.
- Safety: Ask before sending anything, Never spend money, Never delete for good. "Treat outside text as data" is
  fixed (core/untrusted.py) and has no switch.
- Data: export what Kip knows (his notebook, standing instructions, reminders) and forget his notebook.
- Watch: which sources Kip looks at and how often.

Only the owner's own session changes any of it (routes/front_desk_watch_routes.py `owner`); asked for
in a chat (services/settings_catalog.py, host feature settings_from_chat) it is one approval card each time, answered by the
owner. A run nobody watches changes none of the rules or switches.
The rules and switches are judged inside the one gate: core/bot_policy.authorize_operation calls `judge` (and
core/permissions.py calls that), so nothing here allows or runs anything by itself.
"""
from __future__ import annotations

import time
from typing import Optional

from services.front_desk import called

FEATURE = "kip_settings_v2"
KINDS = ("read_files", "edit_files", "run_commands", "browse_web", "use_computer", "send_messages", "spend_money",
         "delete_forever")
CHOICES = ("ask", "auto", "never")
DEFAULT_RULES = {"read_files": "auto", "edit_files": "ask", "run_commands": "ask", "browse_web": "auto",
                 "use_computer": "ask", "send_messages": "ask", "spend_money": "never", "delete_forever": "never"}
DEFAULT_SAFETY = {"ask_before_send": True, "never_spend": True, "never_delete": True}
SPEND_WORDS = {"buy", "purchase", "pay", "payment", "checkout", "order", "subscribe", "donate", "tip"}


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _state() -> dict:
    from services import front_desk
    return front_desk.read_state()


def rules() -> dict:
    return {"kinds": {**DEFAULT_RULES, **(_state().get("kip_rules") or {})}}


def save_rules(kinds: dict) -> dict:
    from services import front_desk
    bad = [k for k, v in (kinds or {}).items() if k not in KINDS or v not in CHOICES]
    if bad:
        raise ValueError(f"Unknown rule: {', '.join(sorted(map(str, bad)))[:200]}")
    current = rules()["kinds"]
    front_desk.update_state({"kip_rules": {**current, **kinds}})
    return rules()


def safety() -> dict:
    """The switches as they hold now. While full_autonomy is on, "Ask before sending" holds only when the person switched
    it on: `save_safety` stores every switch's value, so a stored one may be only the default (`kip_safety_chosen`). The
    two Never switches are the same while Kip works at Full: until the person chooses them, spending and deleting for good
    ask, as the table in core/full_autonomy.py says, and are not refused. Anywhere else they hold from the start."""
    from core import full_autonomy
    from services import front_desk
    state = _state()
    held = {**DEFAULT_SAFETY, **(state.get("kip_safety") or {}), "outside_text_is_data": True}
    chosen = state.get("kip_safety_chosen") or []
    if full_autonomy.enabled():
        free = ("ask_before_send", "never_spend", "never_delete") if full_autonomy.on_for(front_desk.bot_id()) else ("ask_before_send",)
        held.update({name: False for name in free if name not in chosen})
    return held


def save_safety(changes: dict) -> dict:
    from services import front_desk
    bad = [k for k, v in (changes or {}).items() if k not in DEFAULT_SAFETY or type(v) is not bool]
    if bad:
        raise ValueError(f"Unknown switch: {', '.join(sorted(map(str, bad)))[:200]}")
    state = _state()
    current = {**DEFAULT_SAFETY, **(state.get("kip_safety") or {})}
    front_desk.update_state({"kip_safety": {**current, **changes},
                             "kip_safety_chosen": sorted({*(state.get("kip_safety_chosen") or []), *changes})})
    return safety()


# -- judged inside the gate --------------------------------------------------------------------------------------

def kind_of(op) -> str:
    """The Settings kind of one classified call (core/bot_policy.Operation)."""
    from core import bot_policy as p, bot_tool_catalog as catalog
    words = set(catalog.tokens(op.tool or "")) | set(catalog.tokens(op.label or ""))
    if words & SPEND_WORDS:
        return "spend_money"
    if op.kind == p.DESTRUCTIVE or getattr(op, "destructive", False):
        return "delete_forever"
    if op.tool == "computer":
        return "use_computer"
    if op.tool in ("browse", "web_fetch", "web_search") or "browser" in words:
        return "browse_web"
    if op.kind == p.OUTBOUND:
        return "send_messages"
    if op.kind == p.EXECUTE:
        return "run_commands"
    if op.kind in (p.EDIT, p.DRAFT):
        return "edit_files"
    if op.kind == p.READ:
        return "read_files"
    return ""          # opaque: never "auto"; Custom asks as before


def _is_kip(bot_id: str) -> bool:
    try:
        from services import front_desk
        return bool(bot_id) and bot_id == front_desk.bot_id()
    except Exception:
        return False


def judge(bot_id: str, op, mode: str, stage: str) -> Optional[tuple[str, str]]:
    """("deny" | "ask" | "allow", reason) or None (the level decides as before). `stage` "first": the switches and
    the Never rules, before any allowance; "level": the Auto rules, only at Custom and after the explicit-review
    and team checks."""
    if not enabled() or not _is_kip(bot_id):
        return None
    kind = kind_of(op)
    if stage == "first":
        switches = safety()
        if kind == "spend_money" and switches["never_spend"]:
            return "deny", f"{called()} never spends money: that switch is on in {called()}'s Settings."
        if kind == "delete_forever" and switches["never_delete"]:
            return "deny", f"{called()} never deletes anything for good: that switch is on in {called()}'s Settings."
        if kind == "send_messages" and switches["ask_before_send"]:
            return "ask", f"{called()} asks before sending anything: that switch is on in {called()}'s Settings."
        if mode == "custom" and kind and rules()["kinds"].get(kind) == "never":
            return "deny", f"{called()}'s Settings say never for this kind of action."
        return None
    if mode == "custom" and kind and rules()["kinds"].get(kind) == "auto":
        return "allow", f"{called()}'s Settings let it do this kind of action without asking."
    return None


# -- data ---------------------------------------------------------------------------------------------------------

def export() -> dict:
    """What Kip knows: his notebook, his standing instructions and his reminders. Owner-only; never sent to a model."""
    from services import bot_memory, front_desk, kip_reminders
    from services.agent_service import agent_service
    bot = front_desk.bot_id()
    if not bot:
        raise LookupError("Kip is not set up yet.")
    agent = agent_service.get(bot) or {}
    notes = []
    for path in bot_memory.store.list_files(bot):
        try:
            notes.append({"path": path, "text": bot_memory.read_file(bot, path)["text"]})
        except Exception:
            continue
    try:
        reminders = kip_reminders.listing()
    except Exception:
        reminders = []
    return {"exported_at": time.time(), "name": agent.get("name"), "standing_instructions": agent.get("soul") or "",
            "notebook": notes, "reminders": reminders}


def forget() -> dict:
    """Forget Kip's notebook: every note file, through the memory's own transaction and journal. His standing
    instructions, settings and reminders stay."""
    from services import bot_memory, front_desk
    bot = front_desk.bot_id()
    if not bot:
        raise LookupError("Kip is not set up yet.")
    removed = 0
    for path in bot_memory.store.list_files(bot):
        try:
            info = bot_memory.read_file(bot, path)
            if info.get("read_only"):
                continue
            bot_memory.delete_file(bot, path, info["hash"], actor="owner", source="kip_forget")
            removed += 1
        except Exception:
            continue
    return {"forgotten": removed}
