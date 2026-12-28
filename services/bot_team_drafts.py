"""A whole bot team drafted in a chat, installed by the person (Kairos 2.3.1, David 2026-12-14: "a chat session can
completely make the Bot's whole personality and settings along with its whole team, team environment, and
connections the bots are using").

core/bot_team_maker.py (the draft_bot_team tool) turns the person's request into a sealed bot package
(services/bot_package.py) and keeps it here as a draft. Nothing is made until the person presses Install on the
card in the chat. Install runs the Bots tab's own package import (services/bot_package_import.py: bots, routines,
the team with its lead and instructions, rooms, the spend cap), then holds the chat-made limits:

- Every bot ends at Ask. A package import starts bots at the account's default level, which is Full on a computer
  with machine access, so the package's policy section lowers each to Ask and install checks it again.
- Routines stay paused (the import makes them paused).
- Connections are the account's own tool servers and connectors (core/integrations.py), attached to a bot only
  when the person's own message asked for connections (the tool records that); otherwise the bot gets none and
  the card says where to turn them on. No key, token or password passes through a draft: the package validator
  refuses anything that looks like one.

Undo removes what the install made: its rooms, its team, its bots with their routines and chats' links, and puts
the spend cap back when the install lowered it and nobody changed it since.
"""
from __future__ import annotations

import asyncio
import copy
import logging
import os
import threading
import time
import uuid
from typing import Optional

from core.atomic_io import read_json, write_json_atomic

logger = logging.getLogger(__name__)

KEEP = 100                 # drafts not installed kept per account, newest last; installed teams are always kept
DRAFT_DAYS = 7             # a draft not installed within a week can no longer be installed
_LOCK = threading.RLock()


class DraftError(ValueError):
    """Shown to the person as-is."""


def drafts_file() -> str:
    from services import agent_service as agents
    return os.path.join(os.path.dirname(os.path.abspath(agents.agents_file())), "bot_chat_team_drafts.json")


def _all() -> list:
    data = read_json(drafts_file(), [])
    return [row for row in data if isinstance(row, dict)] if isinstance(data, list) else []


def _write(rows: list) -> None:
    """Trim old drafts per account. A row for a team that was installed is never trimmed: it is what Undo reads."""
    kept, seen = [], {}
    for row in reversed(rows):
        if row.get("status") not in ("installed", "removed"):
            seen[row.get("owner")] = seen.get(row.get("owner"), 0) + 1
            if seen[row.get("owner")] > KEEP:
                continue
        kept.append(row)
    write_json_atomic(drafts_file(), kept[::-1])


def _put(row: dict) -> None:
    rows = [r for r in _all() if r.get("id") != row["id"]]
    _write(rows + [row])


def get(draft_id: str, owner: Optional[str]) -> dict:
    """The draft, for its owner only (KeyError otherwise, so another account sees nothing)."""
    row = next((r for r in _all() if r.get("id") == draft_id), None) if isinstance(draft_id, str) else None
    if row is None or row.get("owner") != owner:
        raise KeyError(draft_id)
    return row


def made_in_last_hour(owner: Optional[str], now: Optional[float] = None) -> int:
    now = time.time() if now is None else now
    return sum(1 for r in _all() if r.get("owner") == owner and now - float(r.get("at") or 0) < 3600)


def save(*, owner: Optional[str], session_id: str, package: dict, models: dict, connections: dict,
         connections_on: bool, summary: dict, args: Optional[dict] = None, consent_text: str = "") -> dict:
    """Keep a new draft. An earlier draft from the same chat that was never installed is replaced, so a chat that
    refines its team has one draft to install."""
    with _LOCK:
        rows = _all()
        for row in rows:
            if row.get("session_id") == session_id and row.get("owner") == owner and row.get("status") == "draft":
                row["status"] = "replaced"
        draft = {"id": uuid.uuid4().hex[:16], "owner": owner, "session_id": session_id, "at": time.time(),
                 "status": "draft", "package": package, "models": models, "connections": connections,
                 "connections_on": bool(connections_on), "summary": summary}
        if args is not None:
            # What it was built from, so the person can change its bots before install (edit_bots).
            draft.update(args=copy.deepcopy(args), consent_text=str(consent_text or "")[:8000])
        _write(rows + [draft])
        return draft


# -- the person's own changes before install (Make page board; host feature bots_make_page) --------------------------

EDITABLE = ("name", "role", "instructions", "intro", "lead", "color", "shape", "accessory", "eyes", "glasses", "extra")


def _look_from_avatar(avatar) -> dict:
    """The card's avatar back to the draft's look names (its colour is a hex there)."""
    from core import bot_maker_tools as maker
    if not isinstance(avatar, dict):
        return {}
    names = {v.upper(): k for k, v in maker.COLORS.items()}
    look = {k: avatar[k] for k in ("shape", "eyes", "glasses", "extra") if isinstance(avatar.get(k), str)}
    color = str(avatar.get("color") or "")
    if color:
        look["color"] = names.get(color.upper(), color.lower())
    return look


def edit_bots(draft_id: str, owner: Optional[str], bots: list) -> dict:
    """Replace the draft's bots: each is {key, ...changes} for one it has, or a new one without a key. Rebuilt with the
    same checks as the chat's draft (core/bot_team_maker.build), so what installs is what install would accept. Rooms
    follow a renamed bot and drop a removed one. The draft keeps its id."""
    from core import bot_team_maker
    with _LOCK:
        row = get(draft_id, owner)
        status = public(row)["status"]
        if status != "draft":
            raise DraftError("Only a draft that is not installed can be changed.")
        if not isinstance(row.get("args"), dict):
            raise DraftError("This draft was made before drafts could be changed. Ask for the team again.")
        if not isinstance(bots, list) or not 1 <= len(bots) <= bot_team_maker.MAX_BOTS:
            raise ValueError(f"A team has 1 to {bot_team_maker.MAX_BOTS} bots.")
        args = copy.deepcopy(row["args"])
        old = args.get("bots") or []
        by_key = {f"bot-{n}": b for n, b in enumerate(old, start=1)}
        rows, renamed, kept = [], {}, set()
        for wanted in bots:
            if not isinstance(wanted, dict):
                raise ValueError("Each bot is an object.")
            change = {k: v for k, v in wanted.items() if k in EDITABLE}
            change.update({k: v for k, v in _look_from_avatar(wanted.get("avatar")).items() if k not in change})
            key = wanted.get("key")
            if key is not None:
                if key not in by_key or key in kept:
                    raise ValueError(f"{key} is not one of this draft's bots.")
                kept.add(key)
                base = copy.deepcopy(by_key[key])
                if "name" in change and str(base.get("name") or "").strip().casefold() != str(change["name"]).strip().casefold():
                    renamed[str(base.get("name") or "").strip().casefold()] = str(change["name"]).strip()
                base.update(change)
                rows.append(base)
            else:
                rows.append(change)
        if sum(bool(r.get("lead")) for r in rows) > 1:
            raise ValueError("Only one bot leads the team.")
        gone = {str(b.get("name") or "").strip().casefold() for k, b in by_key.items() if k not in kept}
        for room in args.get("rooms") or []:
            members = room.get("members")
            if isinstance(members, list):
                moved = [renamed.get(m.strip().casefold(), m) for m in members if m.strip().casefold() not in gone]
                if moved:
                    room["members"] = moved
                else:
                    room.pop("members")
        args["bots"] = rows
        try:
            built = bot_team_maker.build(args, row.get("consent_text") or "")
        except ValueError as error:
            raise ValueError(str(error)) from error
        row.update(args=args, package=built["package"], models=built["models"], connections=built["connections"],
                   connections_on=built["connections_on"], summary=built["summary"], edited_at=time.time())
        _put(row)
        return public(row)


def installed_here(bot_id: str, session_id: str, window: float) -> bool:
    """A bot a team drafted in this conversation installed within the window and still has (core/bot_maker_tools.py
    made_here, so update_bot can change the team's bots the way it changes a bot the chat made)."""
    now = time.time()
    return any(r.get("status") == "installed" and r.get("session_id") == session_id
               and now - float(r.get("installed_at") or 0) < window
               and any(c.get("id") == bot_id for c in r.get("created") or []) for r in _all())


def public(row: dict) -> dict:
    """What the card reads: the status and what an install made, never the package itself."""
    expired = row.get("status") == "draft" and time.time() - float(row.get("at") or 0) > DRAFT_DAYS * 86400
    return {"id": row["id"], "status": "expired" if expired else row.get("status"), "summary": row.get("summary") or {},
            "created": row.get("created") or [], "team_ids": row.get("team_ids") or [], "room_ids": row.get("room_ids") or [],
            "connections_on": bool(row.get("connections_on")), "installed_at": row.get("installed_at"),
            "warnings": row.get("warnings") or [], "lead_ok": row.get("lead_ok", True),
            "cap_in_force": row.get("cap_in_force")}


# -- install ---------------------------------------------------------------------------------------------------------

def _known_integrations() -> set:
    from core import integrations
    return {i["id"] for i in integrations.list_integrations() if i.get("enabled", True)}


def install(draft_id: str, owner: Optional[str]) -> dict:
    """Make the drafted team. Everything or nothing: a failure removes what was made."""
    from services import bot_package, bot_usage
    from services.agent_service import agent_service
    with _LOCK:
        row = get(draft_id, owner)
        status = public(row)["status"]
        if status == "installed":
            raise DraftError("This team is already installed.")
        if status == "replaced":
            raise DraftError("A newer draft in this chat replaced this one. Install that one instead.")
        if status == "expired":
            raise DraftError(f"This draft is more than {DRAFT_DAYS} days old. Ask for the team again.")
        if status != "draft":
            raise DraftError("This draft can no longer be installed.")
        package = copy.deepcopy(row["package"])
        keys = [b["key"] for b in package.get("bots", [])]
        budget_before = copy.deepcopy(bot_usage.settings()["budget"])
        staged = bot_package.inspect(bot_package.canonical(package), owner_user=owner)
        selection = {"bots": keys, "skills": [], "connections": [], "presets": [],
                     "sections": list(package.get("sections", {})), "models": row.get("models") or {}}
        result = bot_package.import_(staged["token"], selection, owner_user=owner)
        created = result["created"]
        ids = [c["id"] for c in created]
        # The importer's general note ("New bots use Full approval ...") is not true here: every bot is set to Ask below.
        warnings = [w for w in (result.get("warnings") or []) if not str(w).startswith("New bots use ")]
        team_ids, room_ids = [], []
        try:
            team_ids, room_ids = _made_around(ids, owner)
            known = _known_integrations()
            for made in created:
                agent = agent_service.get(made["id"])
                if agent is None:
                    raise DraftError("A bot disappeared while the team was being made.")
                fields = {}
                if agent.get("approval_mode") != "ask":
                    fields["approval_mode"] = "ask"
                wanted = [i for i in (row.get("connections") or {}).get(made["key"], []) if i in known]
                if row.get("connections_on") and wanted:
                    fields["integration_ids"] = wanted
                if fields:
                    agent_service.update(made["id"], **fields)
                missing = [i for i in (row.get("connections") or {}).get(made["key"], []) if i not in known]
                if missing:
                    warnings.append(f"{made['name']}: a connection named in the draft was removed since, so it was left out.")
            for made in created:
                agent = agent_service.get(made["id"]) or {}
                if agent.get("approval_mode") != "ask":
                    raise DraftError("A bot did not end at the Ask level, so the team was removed.")
            lead = _lead_problem(row, created, team_ids, owner)
            if lead:
                warnings.append(lead)
            cap = (bot_usage.settings()["budget"] or {}).get("monthly_usd")
            budget_after = copy.deepcopy(bot_usage.settings()["budget"])
        except Exception:
            # Everything the import made goes, the spend cap included: the policy section may have lowered it.
            if not team_ids and not room_ids:
                try:
                    team_ids, room_ids = _made_around(ids, owner)
                except Exception:
                    logger.exception("the team made from draft %s could not be found for removal", draft_id)
            _remove(ids, team_ids, room_ids, owner)
            try:
                if bot_usage.settings()["budget"] != budget_before:
                    bot_usage.update_settings(budget=budget_before)
            except Exception:
                logger.exception("the spend cap could not be put back after draft %s failed", draft_id)
            raise
        row.update(status="installed", installed_at=time.time(), created=created, team_ids=team_ids, room_ids=room_ids,
                   warnings=warnings, lead_ok=not lead, cap_in_force=cap, budget_before=budget_before if budget_after != budget_before else None,
                   budget_after=budget_after if budget_after != budget_before else None)
        _put(row)
    logger.info("bot team installed from a chat draft %s: %d bot(s), %d team(s), %d room(s), connections %s",
                draft_id, len(created), len(team_ids), len(room_ids), "on" if row.get("connections_on") else "off")
    return public(row)


def _lead_problem(row: dict, created: list, team_ids: list, owner: Optional[str]) -> str:
    """The card shows a Lead badge: say so when the team did not take that bot as its lead."""
    from services import bot_departments
    lead = next((b for b in (row.get("summary") or {}).get("bots", []) if b.get("lead")), None)
    lead_id = next((c["id"] for c in created if lead and c.get("key") == lead.get("key")), None)
    if not lead_id:
        return ""
    teams = {t["id"]: t for t in bot_departments.list(owner)}
    if any((teams.get(t) or {}).get("chief_bot_id") == lead_id for t in team_ids):
        return ""
    return (f"{lead['name']} could not be made the team's lead (a lead needs a model with tools). "
            "Choose the lead in the Bots tab.")


def _made_around(bot_ids: list, owner: Optional[str]) -> tuple[list, list]:
    """The team and rooms the import made for these bots: each is made of these bots only."""
    from core import bot_rooms_store
    from services import bot_departments, bot_rooms
    made = set(bot_ids)
    teams = []
    for bot_id in bot_ids:
        team = bot_departments.team_of(bot_id)
        if team and team["id"] not in teams and {b["id"] for b in bot_departments.members(team["id"], owner)} <= made:
            teams.append(team["id"])
    rooms = []
    for room in bot_rooms.list_rooms(owner, include_archived=True):
        members = {m["bot_id"] for m in bot_rooms_store.members(room["id"])}
        if members and members <= made:
            rooms.append(room["id"])
    return teams, rooms


def _remove(bot_ids: list, team_ids: list, room_ids: list, owner: Optional[str]) -> list:
    """Rooms, then teams, then bots with their work. Returns what could not be removed (labels only)."""
    from core.session_manager import session_manager
    from services import bot_departments, bot_rooms
    from services.agent_service import agent_service
    from services.task_service import task_service
    problems = []
    for room_id in room_ids:
        try:
            bot_rooms.delete(owner, room_id)
        except Exception:
            logger.exception("a drafted team's room %s could not be removed", room_id)
            problems.append("a room")
    for team_id in team_ids:
        try:
            bot_departments.delete(team_id, owner)
        except Exception:
            logger.exception("a drafted team %s could not be removed", team_id)
            problems.append("the team")
    for bot_id in bot_ids:
        if agent_service.get(bot_id) is None:
            continue
        try:
            task_service.delete_agent_work(bot_id)
            session_manager.release_agent_chats(bot_id)
            agent_service.delete(bot_id)
        except Exception:
            logger.exception("a drafted team's bot %s could not be removed", bot_id)
            problems.append("a bot")
    return problems


async def undo(draft_id: str, owner: Optional[str]) -> dict:
    """Remove what this draft's install made. Bots that are working are refused first, like the Bots tab does."""
    from core import computer
    from services import bot_usage
    from services.agent_service import agent_service
    from services.task_service import task_service
    def check() -> list:
        with _LOCK:
            row = get(draft_id, owner)
            if row.get("status") != "installed":
                raise DraftError("Only an installed team can be removed here.")
            ids = [c["id"] for c in row.get("created") or [] if agent_service.get(c["id"]) is not None]
            for bot_id in ids:
                if any(t.get("status") == "running" for t in task_service.list_tasks()
                       if t.get("agent_id") == bot_id and t.get("schedule_kind") == "card"):
                    raise DraftError("A bot on this team is working on something. Wait for it to finish, then remove the team.")
            return ids

    # The lock is a thread lock an install holds for its whole import: wait for it in a worker, never on the loop.
    ids = await asyncio.to_thread(check)
    for bot_id in ids:
        try:
            await computer.stop(f"agent:{bot_id}")
        except Exception:
            logger.exception("the computer of %s could not be stopped before removal", bot_id)
    def remove() -> dict:
        with _LOCK:
            row = get(draft_id, owner)
            if row.get("status") != "installed":
                raise DraftError("Only an installed team can be removed here.")
            problems = _remove(ids, row.get("team_ids") or [], row.get("room_ids") or [], owner)
            if row.get("budget_before") is not None and bot_usage.settings()["budget"] == row.get("budget_after"):
                bot_usage.update_settings(budget=row["budget_before"])
            row.update(status="removed", removed_at=time.time(), warnings=(row.get("warnings") or []) +
                       ([f"Could not remove {', '.join(sorted(set(problems)))}. Check the Bots tab."] if problems else []))
            _put(row)
            return public(row)

    return await asyncio.to_thread(remove)
