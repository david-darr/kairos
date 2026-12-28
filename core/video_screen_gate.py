"""The person's yes for a screen recording, and the second look at the real field before anything is typed.

`approved` checks what is asked for (core/video_screen_steps.py), then asks core/permissions.py, the one gate, with the source,
every step and every typed text on the card. The yes is for exactly those steps, and for the version of the app that was shown.
A closed recording reaches nobody and nothing outside Kairos, so a bot at Full and a chat on Auto go ahead without a card;
ASKS_AT_FULL is the one switch for that. Below Full it asks (core/bot_policy.py classify: it runs things).

The tool of this name is in core/video_tools.py, listed only with host feature `studio_screen_recordings`.
"""
from __future__ import annotations

from core import video_screen_steps as steps

TOOL = "video_record_screen"
ASKS_AT_FULL = False
EVERY_ONE = "You approve every screen recording."
TITLE = "Record a screen for your film"
# What a page may say of a field that takes words. Anything else, and any missing fact, is refused.
TAGS = ("input", "textarea", "editable")
TYPES = ("", "text", "search", "email", "url", "number", "textarea")
PRIVATE_FILL = ("password", "one-time-code", "cc-")


async def approved(args, ctx) -> dict:
    """The checked plan once the gate said yes; raises ValueError with the reason otherwise."""
    from core import permissions, video_tools
    if video_tools._outsiders_write(ctx.session_id):
        raise ValueError("people outside Kairos write in this chat, so nothing is recorded from it. Ask in a chat of your own.")
    plan = steps.plan(args, session_id=ctx.session_id)
    said, taint = steps.words(plan), ctx.turn_taint
    tainted = bool(taint and taint.tainted)
    lines = [*([f"This turn read {taint.reason}."] if tainted else []), *([EVERY_ONE] if ASKS_AT_FULL else []), said]
    # The checked plan is what is approved, not the words of the call: a yes from the Inbox fits only the same version and steps.
    answer = await permissions.decide(
        surface=ctx.permission_surface, tool=TOOL, arguments=plan, title=TITLE, description="\n".join(lines),
        whole=[{"label": "Every step", "value": said}], is_admin=ctx.is_admin, agent_id=ctx.agent_id,
        force_prompt=tainted or ASKS_AT_FULL, bot_context={"tainted": tainted, **({"hold": EVERY_ONE} if ASKS_AT_FULL else {})})
    if answer.behavior != "allow":
        raise ValueError(answer.reason or "the recording was not allowed.")
    return plan


def field_problem(facts, text="") -> str | None:
    """Why the recorder may not type into this field, or None. `facts` is what the page says of it right before typing: tag, type,
    autocomplete, and names (its label, placeholder, name and id); `text` is all that goes into it. The page is not trusted: it can only ever make this stricter."""
    unknown = "this field could not be checked, so nothing is typed into it."
    if not isinstance(facts, dict) or not all(isinstance(facts.get(k), str) for k in ("tag", "type", "autocomplete")):
        return unknown
    names, kind = facts.get("names"), facts["type"].strip().lower()
    if not isinstance(names, list) or not all(isinstance(n, str) for n in names):
        return unknown
    fill = facts["autocomplete"].lower().split()
    if kind == "password" or any(p in token for token in fill for p in PRIVATE_FILL) or any(steps.private(n) or steps.code_number(n, text) for n in names):
        return steps.THEIRS
    return None if facts["tag"].lower() in TAGS and kind in TYPES else unknown
