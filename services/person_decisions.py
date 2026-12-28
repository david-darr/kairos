"""The person's decision on work a bot handed on, told to the bot that asked (services/bot_room_review.py gives it,
services/agent_handoff.py `wake_batches` tells it). The asking bot does not wait for the person: its turn with the results says
what is not accepted yet, and each decision after that brings it one more turn.

- A decision is kept in the assignment's own review, in the same write as the verdict, so a restart loses none. The card counts
  how many were told, and counts only when the turn is over. Decisions given within `PAUSE` seconds share a turn.
- No decision, no turn: a card the person never answers starts nothing, at any approval level.
- A job without turns left gets none: its card says so, and nothing is cancelled.
- No late turn for a cancelled job, a bot that is off, deleted or no longer in the team it asked from, or a chat that is gone.
- The person's reason is their own words. What they quoted, and any line of the teammate's result in it, stays outside content."""
from __future__ import annotations

import re
import time
from typing import Optional

from core import own_words
from core.untrusted import wrap_untrusted

PAUSE = 15
_RUN = 8       # words in a row that also stand in the teammate's result: that line is theirs


def _node(card: dict) -> Optional[dict]:
    from core import bot_assignments
    return bot_assignments.get(card["assignment_id"]) if card.get("assignment_id") else None


# -- keeping a decision ------------------------------------------------------------------------------------------------

def keep(review: dict, result: str, approved: bool, reasons=()) -> None:
    """Into `review`, before the caller saves it. `reasons`: what the person wrote, piece by piece (their note, each pin)."""
    own, quoted = [], []
    for piece in reasons:
        mine, theirs = _split(piece, result)
        own += [mine] if mine else []
        quoted += [theirs] if theirs else []
    review["decisions"] = [*(review.get("decisions") or []), {"approved": approved, "at": time.time(),
                           "own": "\n".join(own)[:2000], "quoted": "\n".join(quoted)[:2000]}]


def _words(text: str) -> list[str]:
    return re.findall(r"\w+", text.casefold())


def _split(text: str, result: str) -> tuple[str, str]:
    """(the person's own part, the rest). A line that is only partly theirs stands whole in the rest."""
    typed = own_words.typed(text).split("\n")
    result = f" {' '.join(_words(result))} "

    def copied(line: str) -> bool:
        words = _words(line)
        return len(words) > 2 and any(f" {' '.join(words[i:i + _RUN])} " in result for i in range(max(1, len(words) - _RUN + 1)))
    own = [line for line in typed if not copied(line)]
    kept = {line.strip() for line in own}
    return "\n".join(own).strip(), "\n".join(line for line in (text or "").splitlines() if line.strip() not in kept).strip()


# -- telling it --------------------------------------------------------------------------------------------------------

def count(card: dict) -> int:
    return len(((_node(card) or {}).get("review") or {}).get("decisions") or [])


def pending(card: dict) -> list[dict]:
    return (((_node(card) or {}).get("review") or {}).get("decisions") or [])[int(card.get("decisions_told") or 0):]


def taken_back(card: dict) -> bool:
    """The person said yes, and the card is not Done any more: they put it back, whatever came in since."""
    node = _node(card) or {}
    last = ((node.get("review") or {}).get("decisions") or [None])[-1]
    return bool(last and last["approved"]) and card.get("status") != "done"


def line(card: dict, result: str) -> Optional[str]:
    """How this card stands with the person, for the asking bot; None when the person has no part in it."""
    from services.bot_room_review import waiting
    node = _node(card) or {}
    review = node.get("review") or {}
    last = (review.get("decisions") or [None])[-1]
    said = wrap_untrusted("peer result", result) if result else ""
    if waiting(node):
        return "waits for the person's review and is not accepted. " + ("It follows one the person sent back. " + _reason(last) if last else "") + said
    if not last or (review.get("state") == "accepted" and not review.get("by_person")):
        return None
    if taken_back(card):
        return ("was accepted by the person, who then took that back. It is not accepted: do not use that result or a newer one, and do "
                "not do this work yourself.")
    if last["approved"]:
        return ("was accepted by the person. That is about this result only: it is no permission to send, publish or spend. " + said)
    from core import bot_assignments
    if node["status"] in bot_assignments.TERMINAL:
        return "was sent back by the person, and no new result came. Do not use the old one. " + _reason(last)
    return ("was sent back by the person. Do not use that result, do not do this work yourself and do not hand it on again: a new "
            "one is coming, and you hear about it. "
            + _reason(last))


def _reason(decision: dict) -> str:
    return ((f"The person's own words: {decision['own']}\n" if decision.get("own") else "")
            + (wrap_untrusted("text the person quoted in their note", decision["quoted"]) + "\n" if decision.get("quoted") else ""))


UNTOLD = "was not told of your decision, because this job has used up its turns. The work itself goes on."
FAILED = "was not told of your decision, because its turn failed three times. The work itself goes on."


def late(card: dict) -> bool:
    """Whether the turn for this card's decision must not come any more."""
    from core import bot_assignments
    from core.session_manager import store
    from services import bot_departments
    from services.agent_service import agent_service
    from services.task_service import task_service
    asked = card.get("requester") or {}
    if not (agent_service.get(asked.get("agent_id")) or {}).get("enabled"):
        return True
    if asked.get("team_id") and (bot_departments.team_of(asked["agent_id"]) or {}).get("id") != asked["team_id"]:
        return True
    if store.get_session(asked.get("session_id"), include_trashed=True) is None:
        return True
    source = task_service.get_task(asked["source_card_id"]) if asked.get("source_card_id") else None
    if asked.get("source_card_id") and source is None:
        return True
    node = _node(card)
    steps = [node, bot_assignments.get(node["root_id"]) if node else None]
    if source and source.get("assignment_id"):
        steps.append(bot_assignments.get(source["assignment_id"]))
    return any(step is None or step["status"] == "cancelled" or step.get("outcome") == "stopped" for step in steps)
