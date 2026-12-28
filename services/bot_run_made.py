"""What a bot's own run made, for the same bot going on with the same job (F69 check 01).

A card's run has no chat, so a film it makes belongs to "agent:<bot>". When the bot has handed work on, it goes on in a
chat (services/agent_handoff.py `_resume`), and that chat is not one of the film's. So:

- `note` writes on the run's own record what a tool made in it. A model names nothing here; reading adds nothing.
- `continuing` is held by the handoff while the bot has its turn with the results: which chat, which bot, which run.
- `films` answers, for one tool call, which films that turn may use besides the chat's own. Nothing is written on a film,
  and every condition is looked at again on each call: the same bot in that very turn, the job not stopped, the film
  still there, still that bot's and that person's. After the turn there is nothing left to take back.

With host feature `bot_accepted_results` (on) that turn may also copy the pictures of designs a teammate made for it, once
it has accepted the result: `hand_in` keeps, with each result that comes in, which designs that card made for it, in which
version and with which pictures on their boards (never one that was handed in before and has not changed since);
`picture` hands out one of exactly those. The design is never changed.

What the bot may do with a film stays with its access and the one permission gate (services/bot_grants.py)."""
from __future__ import annotations

import hashlib
import json
import re
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Optional

FILM, DESIGN = "film", "design"
FEATURE = "bot_accepted_results"
MAX_PICTURES = 40          # of one design, kept with a result
_ELEMENT_ID = re.compile(r'\sdata-kd="[^"]*"')      # numbered anew in a copy of a board
_PICTURE = re.compile(r"assets/[0-9a-f]{64}\.(?:png|jpg|gif|webp)")
_LOCK = threading.Lock()
_TURNS: dict[str, dict] = {}      # chat id -> the continuing turn it is having now


def _tasks():
    from services.task_service import task_service
    return task_service


def accepting() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _running_card(agent_id: Optional[str], card_id: Optional[str]) -> Optional[dict]:
    """The card whose run is making this call: `card_id` as trusted code knows it (a command line's calls come in with
    it, core/tool_access.py), else the run's own scope."""
    from services.agent_service import agent_service
    current = agent_service._current.get() or {}
    if not card_id and current.get("active") and current.get("agent_id") == agent_id:
        card_id = current.get("card_id")
    card = _tasks().get_task(card_id) if card_id else None
    right = card and agent_id and card.get("agent_id") == agent_id and card.get("status") == "running" and card.get("run_id")
    return card if right else None


def note(ctx, kind: str, ident: str) -> None:
    """A tool made this in a bot's card run (in a chat it belongs to the chat, and there is nothing to note)."""
    card = None if ctx.session_id else _running_card(ctx.agent_id, ctx.source_card_id)
    if card:
        _tasks().note_made(card["id"], kind, ident)


def source_run(agent_id: str, session_id: Optional[str], card_id: Optional[str]) -> Optional[str]:
    """The run that hands work on: the card's, or in a continuing turn the run that turn goes on from."""
    turn = _TURNS.get(session_id or "")
    if turn and turn["agent_id"] == agent_id:
        return turn["run_id"]
    card = _running_card(agent_id, card_id)
    return card["run_id"] if card else None


def _turn_of(requester: dict) -> Optional[dict]:
    turn = {"agent_id": requester.get("agent_id"), "card_id": requester.get("source_card_id"),
            "run_id": requester.get("source_run_id"), "batch": requester.get("run_id")}
    return turn if all(turn.values()) else None


@contextmanager
def continuing(requester: dict):
    """The bot's turn with the results of what it handed on. `requester` is the handoff's own record."""
    session_id = requester.get("session_id")
    turn = _turn_of(requester)
    if not session_id or not turn:
        yield
        return
    with _LOCK:
        _TURNS[session_id] = turn
    try:
        yield
    finally:
        with _LOCK:
            if _TURNS.get(session_id) is turn:
                del _TURNS[session_id]


def _turn(ctx) -> Optional[dict]:
    """This call's continuing turn, with its card and the person it works for; None once the job was stopped."""
    turn = _TURNS.get(ctx.session_id or "")
    return _standing(turn, ctx.session_id, ctx.agent_id) if turn and ctx.agent_id else None


def _standing(turn: dict, session_id: str, agent_id: str) -> Optional[dict]:
    from core import bot_assignments, task_scope
    from core.session_manager import session_manager
    card = _tasks().get_task(turn["card_id"])
    if not card or card.get("agent_id") != agent_id:
        return None
    owner = task_scope.owner_for(card)
    if not owner or (session_manager.get_session(session_id) or {}).get("owner_user") != owner:
        return None
    node = bot_assignments.get(card["assignment_id"]) if card.get("assignment_id") else None
    if card.get("assignment_id"):
        for step in (node, bot_assignments.get(node["root_id"]) if node else None):
            if step is None or step["status"] == "cancelled" or step.get("outcome") == "stopped":
                return None
    return {**turn, "owner": owner}


def _made(card_id: str, kind: str, run_id: Optional[str] = None) -> list[str]:
    return list(dict.fromkeys(item["id"] for run in _tasks().list_runs(card_id)
                              if run_id is None or run.get("run_id") == run_id
                              for item in run.get("made") or [] if item.get("kind") == kind))


def films(ctx) -> list[dict]:
    """The films this very turn may use because the run it goes on from made them."""
    turn = _turn(ctx)
    if not turn:
        return []
    from core import video_store
    out = []
    for ident in _made(turn["card_id"], FILM, turn["run_id"]):
        try:
            film = video_store.get(ident)
        except LookupError:
            continue      # deleted since
        if film.get("owner") == turn["owner"] and f"agent:{ctx.agent_id}" in film.get("chat_ids", []):
            out.append(film)
    return out


# -- a teammate's accepted result (host feature bot_accepted_results) ----------------------------------------------------

def hand_in(review: dict, card: dict, *, to_bot: bool) -> None:
    """A result comes in for review: puts in `review` the designs this card made for it, as they stand now. The list of an
    earlier attempt always goes. `designs_shown` keeps what each design's boards showed at every hand-in, over all rounds: one that
    came in before was sent back with that attempt, and counts again only once a board shows something else (AR45, AR48).
    The person's review (`to_bot` False) gets no list: only the asking bot's own yes lets it copy."""
    review.pop("handed_in", None)
    designs = _designs(card)
    seen = dict(review.get("designs_shown") or {})
    shows = {item["design_id"]: item.pop("shows") for item in designs}
    new = [item for item in designs if item["pictures"] and shows[item["design_id"]] not in seen.get(item["design_id"], [])]
    if designs:
        review["designs_shown"] = {**seen, **{ident: list(dict.fromkeys([*seen.get(ident, []), now])) for ident, now in shows.items()}}
    if new and to_bot and accepting():
        review["handed_in"] = new


def _designs(card: dict) -> list[dict]:
    from core import design_store
    out = []
    for ident in _made(card["id"], DESIGN):
        try:
            data = design_store.manifest(ident)
            version = int(data.get("version") or 0)
            boards = {slug: board for slug, board in data.get("boards", {}).items() if not board.get("placeholder")}
            pages = [design_store.board_html(ident, slug) for slug in boards]
        except LookupError:
            continue
        pictures = list(dict.fromkeys(_PICTURE.findall(json.dumps(boards) + "".join(pages))))[:MAX_PICTURES]
        # What the boards show, whatever they are called, where they stand and how often each is there: any edit raises the version.
        content = sorted({_ELEMENT_ID.sub("", page) for page in pages})
        out.append({"design_id": ident, "version": version, "pictures": pictures,
                    "shows": hashlib.sha256(json.dumps(content).encode()).hexdigest()[:16]})
    return out


def _accepted(turn: Optional[dict]) -> list[dict]:
    """What the teammates this turn hears from made, of the results its bot accepted."""
    if not turn or not accepting():
        return []
    from core import bot_assignments, design_store
    from services import bot_departments
    team = bot_departments.team_of(turn["agent_id"])
    out = []
    for node in bot_assignments.tree(bot_id=turn["agent_id"]) if team else ():
        asked, review, maker = node["requester"], node.get("review") or {}, node["assignee_bot_id"]
        if (asked.get("run_id") != turn["batch"] or node["status"] != "completed" or review.get("state") != "accepted"
                or (bot_departments.team_of(maker) or {}).get("id") != team["id"]):
            continue
        for item in review.get("handed_in") or []:
            try:
                design = design_store.manifest(item["design_id"])
            except LookupError:
                continue      # deleted since
            if design.get("owner") == turn["owner"] and f"agent:{maker}" in (design.get("chat_ids") or []):
                out.append(item)
    return out


def picture(ctx, design_id, asset) -> Optional[Path]:
    """The file of a picture this turn may copy because its bot accepted the work that shows it; None otherwise. A
    picture's name is the hash of its bytes, so the name kept with the accepted version is that version's picture."""
    from core import design_store
    for item in _accepted(_turn(ctx)):
        if item["design_id"] == design_id and asset in item["pictures"]:
            return design_store.asset_path(design_id, asset.removeprefix("assets/"))
    return None


def told(requester: dict) -> str:
    """The line in the bot's prompt that names those pictures (ids and hashes only); "" when there are none."""
    turn = _turn_of(requester)
    items = _accepted(_standing(turn, requester["session_id"], turn["agent_id"])) if turn and accepting() else []
    lines = [f"design_id {item['design_id']} (version {item['version']}), asset {name}" for item in items for name in item["pictures"][:8]]
    return ("\nPictures from the results you accepted, which you may copy into your film with video_add_image:\n"
            + "\n".join(lines[:24])) if lines else ""
