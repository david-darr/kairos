"""draft_bot_team: a whole bot team from one chat (Kairos 2.3.1, David 2026-12-14).

The person asks for a team in their own words ("make me a research team: a lead, a writer and a fact checker, with
a room for drafts, and give the fact checker my GitHub connection"). This tool fills in every bot's name, job,
standing instructions, intro, look, skills, routines and model, the team with its lead and team instructions, the
team's rooms, a monthly spend cap, and which of the person's own connections each bot uses. It makes nothing: it
seals a bot package (services/bot_package.py), keeps it as a draft (services/bot_team_drafts.py) and shows a card
in the chat. The person installs it with one click, and can Undo.

The same limits as create_bot (core/bot_maker_tools.py guard, run by core/tool_registry.call before the approval
gate): Kairos's own chat and Kip only, a live conversation the person is in, never on a turn that read outside
content, and the person's own latest message must ask for bots or a team. On top of that:
- Every bot ends at Ask and routines start paused, whatever the request says (install enforces it).
- Connections are only the account's existing ones, by name. They are switched on for a bot only when the person's
  own latest message asks for connections or names one (David: "have connections turned on if you prompt it to
  be"); otherwise the card lists them as off. A connection the account does not have yet goes in setup_notes for
  the person to add in Settings. Keys never pass through the chat: the package validator refuses anything that
  looks like a key, token or password.
- At most MAX_BOTS bots and MAX_ROOMS rooms a draft, DRAFTS_PER_HOUR drafts an hour per account.
"""
from __future__ import annotations

import asyncio
import re
import time
import uuid

from core.tool_registry import WRITE, _object, _str, register
from core import bot_maker_tools as maker

NAME = "draft_bot_team"
MAX_BOTS = 8
MAX_ROOMS = 4
MAX_NOTES = 10
DRAFTS_PER_HOUR = 5
TIERS = ("light", "standard", "strong")
RESPONDERS = ("auto", "lead")
# The person's own words asking for connections to be on: a connection word, or the name of one of theirs.
CONNECT_WORDS = re.compile(r"\b(connect(?:ed|ion|ions|or|ors)?|integrations?|mcp|tool servers?|plug(?:ged)? in|hook(?:ed)? up)\b", re.I)


ROOM_CONTEXT_MAX, ROOM_DESCRIPTION_MAX = 60, 120   # services/bot_rooms.py CONTEXT_MAX, DESCRIPTION_MAX


def _fit(text: str, limit: int) -> str:
    """Text cut to the limit at a word, with an ellipsis, so the room store takes it."""
    text = " ".join(text.split())
    if len(text) <= limit:
        return text
    cut = text[:limit - 1].rsplit(" ", 1)[0] if " " in text[:limit - 1] else text[:limit - 1]
    return cut.rstrip(" ,.;:") + "\u2026"


class Refused(ValueError):
    pass


NEGATION = re.compile(r"\b(no|not|don'?t|do\s+not|never|without|skip)\b(?:\W+\w+){0,1}\W*$", re.I)


def _negated(text: str, start: int) -> bool:
    """A no just before the words: "no connections", "don't connect Slack", "without any connectors"."""
    return bool(NEGATION.search(text[max(0, start - 40):start]))


def consented(text: str, names) -> set:
    """Which of these connection names the person's own message switches on. A name in the message is on unless the
    message says no to it ("don't connect Slack"); a name not in it is on only when the message asks for connections
    in general and says no "no connections" anywhere. Any no wins. A model's own reasoning never switches one on."""
    text = text or ""
    asked = [_negated(text, m.start()) for m in CONNECT_WORDS.finditer(text)]
    general = bool(asked) and not any(asked)      # any "no connections" in the message wins over a general ask
    on = set()
    for name in {n for n in names if n}:
        said = [_negated(text, m.start()) for m in re.finditer(r"(?<!\w)" + re.escape(name) + r"(?!\w)", text, re.I)]
        if (said and not any(said)) or (not said and general):
            on.add(name)
    return on


def asks_for_connections(text: str, names) -> bool:
    return bool(consented(text, names))


def _connections_by_name() -> dict:
    """The account's own connections that a bot can use (core/integrations.py), by lower-cased name."""
    from core import integrations
    out = {}
    for item in integrations.list_integrations():
        if not item.get("enabled", True):
            continue   # a switched-off connection cannot be given to a bot here
        name = str(item.get("name") or "").strip()
        if name:
            out.setdefault(name.casefold(), []).append(item)
    return out


def _bot(row, number: int, known: dict) -> tuple[dict, dict, list, dict]:
    """One drafted bot: (package bot, model choice or {}, connection ids, card row)."""
    if not isinstance(row, dict):
        raise Refused("each bot is an object with at least name and role.")
    extra = sorted(set(row) - set(BOT["properties"]))
    if extra:
        raise Refused(f"a bot has no {', '.join(extra)}. It takes {', '.join(BOT['properties'])}.")
    if row.get("model") is not None and row.get("model_tier") is not None:
        raise Refused(f"bot {row.get('name') or number}: give model or model_tier, not both.")
    try:
        name = " ".join((maker._text(row, "name", 100, True) or "").split())
        role = maker._text(row, "role", 200, True)
        instructions = maker._text(row, "instructions", 8000) or ""
        intro = maker._text(row, "intro", 400) or ""
        skills = maker._skills(row.get("skills"))
        routines = maker._routines(row.get("routines"))
        model = maker._model(row) or {}
        avatar = maker._look(row, name)
    except maker.Refused as error:
        raise Refused(f"bot {row.get('name') or number}: {error}") from error
    tier = row.get("model_tier")
    if tier is not None and tier not in TIERS:
        raise Refused(f"bot {name}: model_tier is light, standard or strong.")
    if skills:
        instructions = (instructions + "\n\nSkills to reach for first: " + ", ".join(skills) + ".").strip()
    wanted = row.get("connections") or []
    if not isinstance(wanted, list) or len(wanted) > 20 or any(not isinstance(w, str) or not w.strip() for w in wanted):
        raise Refused(f"bot {name}: connections is a list of the person's connection names.")
    ids, labels = [], []
    for want in wanted:
        found = known.get(want.strip().casefold()) or []
        if len(found) != 1:
            listed = ", ".join(sorted({i[0]["name"] for i in known.values() if len(i) == 1})) or "none yet"
            lead = "more than one" if found else "no"
            raise Refused(f"bot {name}: {lead} connection called {want.strip()!r}. The person's connections: {listed}. "
                          "A connection they do not have yet goes in setup_notes, for them to add in Settings.")
        if found[0]["id"] not in ids:
            ids.append(found[0]["id"])
            labels.append(found[0]["name"])
    key = f"bot-{number}"
    bot = {"key": key, "name": name, "role": role, "blurb": intro, "soul": instructions, "avatar": avatar,
           "color": avatar["color"].lower(), "routines": routines, "skill_names": []}
    if tier:
        bot["model_tier"] = tier
    card = {"key": key, "name": name, "role": role, "avatar": avatar, "color": avatar["color"].lower(),
            "routines": [r["name"] for r in routines], "connections": labels,
            "model": (row.get("model") or "").strip() + (f" ({model['model_override']})" if model.get("model_override") else "")
            if model else (f"{tier} tier" if tier else ""), "lead": bool(row.get("lead"))}
    return bot, model, ids, card


def build(args: dict, latest_user_text: str) -> dict:
    """The package, the per-bot models and connections, and the card summary. Refused for anything it will not do."""
    from services import bot_package
    args = dict(args or {})
    unknown = sorted(set(args) - set(SCHEMA["properties"]))
    if unknown:
        raise Refused(f"{', '.join(unknown)} cannot be set here. The person changes anything else in the Bots tab.")
    team_name = " ".join((maker._text(args, "team_name", 60, True) or "").split())
    team_text = maker._text(args, "team_instructions", 8000) or ""
    description = maker._text(args, "description", 1000) or ""
    rows = args.get("bots")
    if not isinstance(rows, list) or not 1 <= len(rows) <= MAX_BOTS:
        raise Refused(f"bots is a list of 1 to {MAX_BOTS} bots.")
    known = _connections_by_name()
    bots, models, connections, cards = [], {}, {}, []
    for number, row in enumerate(rows, start=1):
        bot, model, ids, card = _bot(row, number, known)
        if any(b["name"].casefold() == bot["name"].casefold() for b in bots):
            raise Refused(f"two bots are called {bot['name']}. Give each its own name.")
        bots.append(bot)
        cards.append(card)
        if model:
            models[bot["key"]] = {k: model.get(k) for k in ("endpoint_id", "model_override")}
        if ids:
            connections[bot["key"]] = ids
    leads = [c for c in cards if c["lead"]]
    if len(leads) > 1:
        raise Refused("only one bot leads the team.")
    if not leads:
        cards[0]["lead"] = True
    lead_key = next(c["key"] for c in cards if c["lead"])
    by_name = {c["name"].casefold(): c["key"] for c in cards}
    rooms, room_cards = [], []
    room_rows = args.get("rooms") or []
    if not isinstance(room_rows, list) or len(room_rows) > MAX_ROOMS:
        raise Refused(f"rooms is a list of at most {MAX_ROOMS}.")
    for room in room_rows:
        if not isinstance(room, dict):
            raise Refused("each room is an object with a name.")
        extra = sorted(set(room) - set(ROOM["properties"]))
        if extra:
            raise Refused(f"a room has no {', '.join(extra)}. It takes {', '.join(ROOM['properties'])}.")
        try:
            name = " ".join((maker._text(room, "name", 100, True) or "").split())
            purpose = maker._text(room, "purpose", 400) or ""
            text = maker._text(room, "instructions", 8000) or ""
        except maker.Refused as error:
            raise Refused(f"room: {error}") from error
        members = room.get("members")
        if members is None:
            keys = [c["key"] for c in cards]
        else:
            if not isinstance(members, list) or not members or any(not isinstance(m, str) for m in members):
                raise Refused(f"room {name}: members is a list of the drafted bots' names (leave it out for everyone).")
            missing = [m for m in members if m.strip().casefold() not in by_name]
            if missing:
                raise Refused(f"room {name}: {', '.join(missing)} is not one of the drafted bots.")
            keys = list(dict.fromkeys(by_name[m.strip().casefold()] for m in members))
        responder = room.get("responder") or "auto"
        if responder not in RESPONDERS:
            raise Refused(f"room {name}: responder is auto or lead.")
        answer = {"kind": "member", "bot": lead_key} if responder == "lead" and lead_key in keys else {"kind": "auto"}
        # A room keeps a short context (60) and description (120) (services/bot_rooms.py); a longer purpose is cut
        # there at a word and kept whole at the top of the room's instructions, so a valid draft always installs.
        if len(purpose) > ROOM_CONTEXT_MAX:
            text = f"Purpose: {purpose}" + (f"\n\n{text}" if text else "")
        rooms.append({"name": name, "context": _fit(purpose, ROOM_CONTEXT_MAX),
                      "description": _fit(purpose, ROOM_DESCRIPTION_MAX), "bulletin": text,
                      "default_responder": answer, "turn_timeout_minutes": 5, "members": keys})
        room_cards.append({"name": name, "members": [c["name"] for c in cards if c["key"] in keys]})
    cap = args.get("monthly_cap_usd")
    if cap is not None and (type(cap) not in (int, float) or not 0 < cap <= 100000):
        raise Refused("monthly_cap_usd is a dollar amount above 0.")
    notes = args.get("setup_notes") or []
    if not isinstance(notes, list) or len(notes) > MAX_NOTES or any(not isinstance(n, str) or not n.strip() or len(n) > 280 for n in notes):
        raise Refused(f"setup_notes is a list of up to {MAX_NOTES} short notes.")
    notes = [" ".join(n.split()) for n in notes]
    policy = {"approval": {b["key"]: "ask" for b in bots}}
    if cap is not None:
        policy["monthly_cap_usd"] = cap
    sections = {"departments": {"teams": [{"name": team_name, "members": [b["key"] for b in bots], "chief": lead_key,
                                           "instructions": team_text}]},
                "policy": policy}
    if rooms:
        sections["rooms"] = {"rooms": rooms}
    package = bot_package.seal(bots, name=team_name, description=description, sections=sections, requirements=notes)
    try:
        bot_package.normalize(package)   # the importer's own checks now, so a bad draft is refused in the chat
    except ValueError as error:
        raise Refused(str(error)) from error
    # Only what the person's own message asked for switches on; the rest is shown on the card as off.
    on_names = consented(latest_user_text, {n for c in cards for n in c["connections"]})
    on_ids = {i["id"] for n in on_names for i in (known.get(n.casefold()) or [])}
    connections = {key: [i for i in ids if i in on_ids] for key, ids in connections.items()}
    connections = {key: ids for key, ids in connections.items() if ids}
    for card in cards:
        card["connections_on"] = [n for n in card["connections"] if n in on_names]
    connections_on = bool(connections)
    summary = {"team": team_name, "description": description, "bots": cards, "rooms": room_cards,
               "monthly_cap_usd": cap, "setup_notes": notes, "connections_on": connections_on, "made_at": time.time()}
    return {"package": package, "models": models, "connections": connections, "connections_on": connections_on,
            "summary": summary}


async def _draft_bot_team(args, ctx):
    from core.session_manager import session_manager
    from services import bot_team_drafts
    session = session_manager.get_session(ctx.session_id) or {}
    from core.auth import owner_or_default
    # The same owner the person's Install will carry (a channel chat names none: the single local user's then).
    owner = owner_or_default(session.get("owner_user") or ctx.owner_user)
    try:
        if bot_team_drafts.made_in_last_hour(owner) >= DRAFTS_PER_HOUR:
            raise Refused(f"{DRAFTS_PER_HOUR} teams were already drafted in the last hour. Ask again later.")
        built = build(args, maker.latest_user_text(session))
    except (Refused, maker.Refused) as error:
        return f"Not drafted: {error}"
    if owner is None:
        return "Not drafted: this Kairos has several accounts and this chat belongs to none of them. Ask in your own chat."
    draft = await asyncio.to_thread(
        bot_team_drafts.save, owner=owner, session_id=ctx.session_id, package=built["package"], models=built["models"],
        connections=built["connections"], connections_on=built["connections_on"], summary=built["summary"],
        args=args, consent_text=maker.latest_user_text(session))
    summary = built["summary"]
    session_manager.append_message(
        ctx.session_id, "assistant",
        f"Drafted the bot team {summary['team']}. Install it from Kairos on your computer or the web.",
        extra={"type": "bot_team_draft", "id": uuid.uuid4().hex[:12], "bot_team_draft": {"draft_id": draft["id"], **summary}})
    lines = [f"Drafted the team {summary['team']} with {len(summary['bots'])} bot(s)"
             + (f" and {len(summary['rooms'])} room(s)" if summary["rooms"] else "") + ". Nothing is made yet.",
             "The person sees a card with Install. Every bot starts at the Ask level and routines start paused."]
    if any(card["connections"] for card in summary["bots"]):
        lines.append("The connections the person asked for switch on at install." if built["connections_on"]
                     else "Their connections stay off until the person turns them on, because this message did not ask "
                          "for connections.")
    if summary["setup_notes"]:
        lines.append("The card lists the setup notes for the person.")
    lines.append("Once the person installs it, you can change a bot's name, role, instructions, intro, look or model with "
                 "update_bot, naming the bot.")
    lines.append("Tell the person in one or two sentences what you drafted. To change it, draft it again: the new "
                 "draft replaces this one.")
    return " ".join(lines)


BOT = _object({
    "name": {"type": "string", "minLength": 1, "maxLength": 100},
    "role": {"type": "string", "minLength": 1, "maxLength": 200, "description": "Its job in a few words."},
    "instructions": {"type": "string", "maxLength": 8000, "description": "Standing instructions: its personality and how it works, every time, in plain sentences."},
    "intro": {"type": "string", "maxLength": 400, "description": "Optional one line about who it is."},
    "lead": {"type": "boolean", "description": "The one bot that leads the team. Defaults to the first."},
    **maker._LOOK_PROPS,
    "skills": {"type": "array", "maxItems": 8, "items": _str(), "description": "Optional slugs from list_skills."},
    "routines": {"type": "array", "maxItems": maker.MAX_ROUTINES, "items": maker._ROUTINE,
                 "description": "Only for something the person asked to happen on a schedule. Made paused."},
    **maker._MODEL_PROPS,
    "model_tier": {"type": "string", "enum": list(TIERS), "description": "Instead of model: light, standard or strong, "
                   "picked from the person's own connections at install."},
    "connections": {"type": "array", "maxItems": 20, "items": _str(),
                    "description": "Names of the person's existing connections (tool servers and connectors in "
                                   "Settings) this bot uses."},
}, ("name", "role"))
BOT["additionalProperties"] = False
ROOM = _object({
    "name": {"type": "string", "minLength": 1, "maxLength": 100},
    "purpose": {"type": "string", "maxLength": 400, "description": "What the room is for, in one line."},
    "instructions": {"type": "string", "maxLength": 8000, "description": "The room's own standing instructions."},
    "members": {"type": "array", "maxItems": MAX_BOTS, "items": _str(), "description": "Drafted bots' names. Leave out for everyone."},
    "responder": {"type": "string", "enum": list(RESPONDERS), "description": "Who answers first: auto, or the lead."},
}, ("name",))
ROOM["additionalProperties"] = False
SCHEMA = _object({
    "team_name": {"type": "string", "minLength": 1, "maxLength": 60},
    "description": {"type": "string", "maxLength": 1000, "description": "What the team is for."},
    "team_instructions": {"type": "string", "maxLength": 8000, "description": "Rules every bot on the team follows."},
    "bots": {"type": "array", "minItems": 1, "maxItems": MAX_BOTS, "items": BOT},
    "rooms": {"type": "array", "maxItems": MAX_ROOMS, "items": ROOM, "description": "Shared rooms where the team works together."},
    "monthly_cap_usd": {"type": "number", "description": "Optional monthly spend cap for bots. It can only lower an existing cap."},
    "setup_notes": {"type": "array", "maxItems": MAX_NOTES, "items": {"type": "string", "maxLength": 280},
                    "description": "What the person must do themselves: a connection to add in Settings, an account to sign in to. Never a key or password."},
}, ("team_name", "bots"))
SCHEMA["additionalProperties"] = False

register(
    NAME,
    "Draft a whole bot team for the person, only when they ask for a team or several bots in their message: every "
    "bot's name, job, standing instructions (its personality), look, skills, routines and model; the team with its "
    "lead and team rules; shared rooms; a monthly spend cap; and which of the person's existing connections each bot "
    "uses (by name). Nothing is made until the person presses Install on the card. Every bot starts at the Ask "
    "approval level and routines start paused; that cannot be changed here. Connections switch on only when the "
    "person's message asks for them. Never put a key, token or password anywhere; a connection the person has not "
    "added yet goes in setup_notes. For one bot, use create_bot. To change a draft, call this again with the whole "
    "team: the new draft replaces the old one.",
    SCHEMA, effect=WRITE)(_draft_bot_team)
