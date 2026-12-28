"""A delegated card's state as the person reads it, and declining a result (2.4.0, Bots §2; host feature
`card_state_flow`, on by default).

The flow is proposed -> ready -> working -> review -> accepted. Blocked is a state of its own and always carries the
reason and the party who must act (the person, the delegating bot, or the assignee). It is projected from the
durable records (the assignment in core/bot_assignments.py and its card in services/task_service.py); nothing here
keeps a second copy of the state.

Declining a result sends the card back to ready with the person's feedback, scoped to that card, and a new
generation. A completion from a run claimed under an older generation is dropped (`stale_completion`, called from
task_service.finish_card), so a late reply can never land on top of the work that replaced it.
"""
import time
from typing import Optional

FEATURE = "card_state_flow"
FLOW = ("proposed", "ready", "working", "review", "accepted")
OTHER = ("blocked", "cancelled", "failed")


class Refused(ValueError):
    pass


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _party(node: dict, who: str) -> dict:
    if who == "person":
        return {"kind": "person"}
    if who == "requester":
        req = node.get("requester") or {}
        return {"kind": "bot", "bot_id": req["bot_id"]} if req.get("kind") == "bot" and req.get("bot_id") else {"kind": "person"}
    return {"kind": "bot", "bot_id": node.get("assignee_bot_id")}


def state(node: dict, card: Optional[dict] = None) -> dict:
    """{state, generation, blocked?: {reason, party}, party?} for one assignment. `party`: who reviews its result."""
    from services import bot_room_review
    card = card or {}
    status = node.get("status")
    review = node.get("review") or {}
    generation = int(node.get("generation") or 0)
    out = {"generation": generation}
    blocker = card.get("blocker") or node.get("blocker")
    if status == "completed":
        out["state"] = "accepted" if node.get("outcome") in ("done", "partial") else "failed"
        if node.get("outcome") == "partial":
            out["partial"] = True
    elif status == "cancelled":
        out["state"] = "cancelled"
    elif status in ("failed",):
        out.update(state="blocked", blocked={"reason": node.get("last_error") or node.get("outcome") or "The work failed.",
                                             "party": _party(node, "person")})
    elif status == "escalated":
        out.update(state="blocked", blocked={"reason": (review.get("notes") or ["Escalated to you."])[-1],
                                             "party": _party(node, "person")})
    elif bot_room_review.waiting(node):
        out.update(state="review", party=_party(node, "person"))
    elif status == "needs_input":
        out.update(state="blocked", blocked={"reason": node.get("question") or "A question is waiting.",
                                             "party": _party(node, "requester")})
    elif blocker:
        out.update(state="blocked", blocked={"reason": blocker.get("reason") or blocker.get("kind") or "Blocked.",
                                             "party": blocker.get("party") if isinstance(blocker.get("party"), dict)
                                             else _party(node, "person")})
    elif status in ("running", "revising"):
        out["state"] = "working"
    elif status == "reviewing":
        out.update(state="review", party=_party(node, "requester"))
    elif status in ("waiting",):
        waiting = list(card.get("depends_on") or [])
        out.update(state="blocked", blocked={"reason": "Waiting on earlier cards." if waiting else "Waiting.",
                                             "party": _party(node, "assignee")})
    elif not node.get("card_id"):
        out["state"] = "proposed"
    else:
        out["state"] = "ready"
    return out


def decline(aid: str, feedback: str, *, by: str = "person", now: Optional[float] = None) -> dict:
    """Back to ready with scoped feedback and a new generation. Only a result waiting for review can be declined."""
    if not enabled():
        raise Refused("Declining is not available on this Kairos.")
    from core import bot_assignments
    from services.task_service import task_service
    now = time.time() if now is None else now
    feedback = (feedback or "").strip()
    if not feedback:
        raise Refused("Say what should change.")
    if len(feedback) > 4000:
        raise Refused("Keep the feedback under 4,000 characters.")
    node = bot_assignments.get(aid)
    if node is None:
        raise KeyError(aid)
    card = task_service.get_task(node.get("card_id")) if node.get("card_id") else None
    if card is None:
        raise Refused("This work has no card yet.")
    if state(node, card)["state"] != "review" or card.get("status") not in ("review", "done"):
        raise Refused("Only a result waiting for review can be declined.")
    from services import bot_room_review
    generation = int(node.get("generation") or 0) + 1
    declined = list(node.get("declined") or []) + [{"at": now, "by": by, "feedback": feedback[:4000],
                                                     "generation": generation}]
    if bot_room_review.waiting(node):           # the person's own review: the same verdict as "Send notes"
        card["generation"] = generation
        bot_room_review.verdict(bot_assignments.update(aid, generation=generation, declined=declined[-20:]), "feedback", feedback)
        return state(bot_assignments.get(aid), task_service.get_task(card["id"]))
    review = dict(node.get("review") or {}, state="revising")
    bot_assignments.update(aid, generation=generation, declined=declined[-20:], review=review, status="revising")
    card["generation"] = generation
    card["revision_pending"] = True
    card["attempts"] = 0
    task_service._comment(card, "feedback", "[Declined. Change only what this note asks; keep the rest of your result."
                          "]\n" + feedback, "user" if by == "person" else "bot")
    task_service.set_card_status(card["id"], "ready")
    return state(bot_assignments.get(aid), task_service.get_task(card["id"]))


def note_claim(card: dict) -> None:
    """A claim remembers the generation it ran under (task_service.claim_next_card)."""
    if enabled():
        card["claim_generation"] = int(card.get("generation") or 0)


def stale_completion(card: dict) -> bool:
    """A completion from a run claimed before the card was declined. Off: never stale."""
    if not enabled() or "claim_generation" not in card:
        return False
    return int(card.get("claim_generation") or 0) != int(card.get("generation") or 0)
