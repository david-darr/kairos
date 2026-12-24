"""A bot or a team drafted from one sentence on the Bots Make page (2.4.0 Bots; host feature `bots_make_page`, off by
default). POST /api/agents/draft {description, endpoint_id?}.

One model call, only when the person presses Draft, on their own model connection (a side run, so it shows in usage).
The model answers with JSON; nothing is made here:
- one bot: {kind: "bot", draft: {profile, routines, approval_mode, memory_seed}}, the shape POST /api/agents/configured
  takes, checked with the same cleaners it uses. approval_mode is always "ask"; routines are the person's to switch
  on when they make it.
- a team: {kind: "team", draft_id, summary}, built and kept by the same code as the chat's draft_bot_team
  (core/bot_team_maker.build, services/bot_team_drafts.save), installed from its card (Ask level, routines paused).
Connections are never switched on from here. The description is the person's own words; the model's answer is
checked field by field and refused whole when it does not fit.
"""
from __future__ import annotations

import json
import re
from typing import Optional

FEATURE = "bots_make_page"
MAX_DESCRIPTION = 2000
PROFILE_KEYS = ("name", "role", "blurb", "soul", "color")

PROMPT = """You draft bots for the Kairos app. Read the person's description and answer with one JSON object, nothing
else.

If they want one bot:
{{"kind": "bot", "profile": {{"name": "...", "role": "its job in a few words", "blurb": "one line about it",
  "soul": "standing instructions: personality and how it works, in plain sentences"}},
  "routines": [ {{"name": "...", "prompt": "what to do", "schedule_kind": "daily", "run_time": "08:00"}} ],
  "memory_seed": [ {{"section": "{sections}", "text": "a fact to start with"}} ]}}
Only add routines for something the person asked to happen on a schedule (schedule_kind daily with run_time HH:MM,
or interval with interval_seconds). Each memory note's section is one of:
{section_list}.

If they want several bots or a team:
{{"kind": "team", "team": {{"team_name": "...", "description": "...", "team_instructions": "...",
  "bots": [ {{"name": "...", "role": "...", "instructions": "...", "lead": true}} ],
  "rooms": [ {{"name": "...", "purpose": "..."}} ]}}}}
At most {max_bots} bots. Never put a key, token or password anywhere.

The person's description (their own words):
{description}
"""


class Refused(Exception):
    def __init__(self, message: str, status: int = 422):
        super().__init__(message)
        self.status = status


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


async def ask_model(text: str, endpoint_id: Optional[str]) -> str:
    """One plain completion on the person's own connection, recorded as a side run."""
    from core import runs
    from core.video_agent import endpoint
    from services.chat_service import _build_brain
    ep = endpoint(endpoint_id)
    brain = _build_brain(ep, session_id=None, is_admin=False)
    try:
        await brain.connect()
        return await runs.side_call(brain, text, "bots_make_draft", endpoint=ep)
    finally:
        try:
            await brain.disconnect()
        except Exception:
            pass


def parse(answer: str) -> dict:
    text = (answer or "").strip()
    fenced = re.search(r"```(?:json)?\s*(\{.*\})\s*```", text, re.S)
    if fenced:
        text = fenced.group(1)
    start, end = text.find("{"), text.rfind("}")
    try:
        value = json.loads(text[start:end + 1]) if start >= 0 < end else None
    except ValueError:
        value = None
    if not isinstance(value, dict) or value.get("kind") not in ("bot", "team"):
        raise Refused("The model's answer was not a draft. Try again, or describe it differently.", 502)
    return value


def bot_draft(value: dict) -> dict:
    from services import bot_record
    raw = value.get("profile")
    if not isinstance(raw, dict):
        raise Refused("The draft had no profile. Try again.", 502)
    profile = {k: " ".join(str(raw[k]).split()) if k != "soul" else str(raw[k]).strip()
               for k in PROFILE_KEYS if isinstance(raw.get(k), str) and raw[k].strip()}
    if not profile.get("name"):
        raise Refused("The draft had no name. Try again.", 502)
    try:
        for key in ("name", "role", "blurb", "soul", "color"):
            if key in profile and key in bot_record.BOT_EDITABLE:
                profile[key] = bot_record.clean_field(key, profile[key])
        routines = bot_record.clean_routines(value.get("routines") or [])
        seed = bot_record.clean_memory_seed(value.get("memory_seed") or [])
    except ValueError as error:
        raise Refused(f"The draft did not fit: {error}. Try again.", 502) from error
    return {"profile": profile, "routines": routines, "approval_mode": "ask", "memory_seed": seed}


def team_draft(value: dict, description: str, owner: Optional[str]) -> dict:
    from core import bot_maker_tools as maker, bot_team_maker
    from services import bot_team_drafts
    if bot_team_drafts.made_in_last_hour(owner) >= bot_team_maker.DRAFTS_PER_HOUR:
        raise Refused(f"{bot_team_maker.DRAFTS_PER_HOUR} teams were already drafted in the last hour. Try again later.", 429)
    args = value.get("team")
    if not isinstance(args, dict):
        raise Refused("The draft had no team. Try again.", 502)
    # Connections stay off from here: the person switches them on at install or in each bot's settings.
    args = {k: v for k, v in args.items() if k != "monthly_cap_usd"}
    for bot in args.get("bots") or []:
        if isinstance(bot, dict):
            bot.pop("connections", None)
    try:
        built = bot_team_maker.build(args, "")
    except (bot_team_maker.Refused, maker.Refused) as error:
        raise Refused(f"The draft did not fit: {error}. Try again.", 502) from error
    draft = bot_team_drafts.save(owner=owner, session_id=f"bots-make:{owner or 'local'}", package=built["package"],
                                 models=built["models"], connections=built["connections"], connections_on=False,
                                 summary=built["summary"], args=args)
    return {"draft_id": draft["id"], "summary": built["summary"]}


async def draft(description: str, owner: Optional[str], endpoint_id: Optional[str] = None, model=None) -> dict:
    """`model(text, endpoint_id)` replaces the model connection in tests."""
    import asyncio
    from core import bot_team_maker
    from services.agent_service import MEMORY_SECTIONS
    description = " ".join(str(description or "").split())
    if not description:
        raise Refused("Describe the bot or team first.")
    if len(description) > MAX_DESCRIPTION:
        raise Refused(f"Keep the description under {MAX_DESCRIPTION} characters.")
    text = PROMPT.format(sections=MEMORY_SECTIONS[0], section_list=", ".join(MEMORY_SECTIONS),
                         max_bots=bot_team_maker.MAX_BOTS, description=description)
    value = parse(await (model or ask_model)(text, endpoint_id))
    if value["kind"] == "bot":
        return {"kind": "bot", "draft": bot_draft(value)}
    return {"kind": "team", **(await asyncio.to_thread(team_draft, value, description, owner))}
