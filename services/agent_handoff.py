"""Assignments on board cards; chat handoffs are the chat-requester form."""
import asyncio
import json
import logging
import re
import time
import uuid

from core import session_manager_store as store
from core.session_manager import session_manager
from core.untrusted import wrap_untrusted
from services.agent_service import agent_service
from services import agent_service as _agent_service_module
from services import person_decisions, routine_access
from services.task_service import STOPPED_NOTE, task_service

# 2026-10-14: five lets a coordinator fan out without unbounded model spend.
# A batch resumes at 30 minutes even if an off bot never starts.
MAX_ASSIGNMENTS_PER_RUN = 5
MAX_CHAIN_HOPS = 4
RESUME_CEILING_SECONDS = 30 * 60
KEY_NOTE = "Waits for your OK to use an API key"
_waking: set[str] = set()
_question_waking: set[str] = set()
_reconciled = False


def requester(card: dict) -> dict | None:
    return card.get("requester") or ({"kind": "chat", "session_id": card["reply_to"]}
                                     if card.get("reply_to") else None)


def person_inbox(agent_id: str | None = None) -> list[dict]:
    """A peer's first question belongs to its requester until escalated. A job that waits in a chat in Recently deleted is not
    shown: it goes on when the chat is restored, and its item is back then."""
    from services import bot_model_holds
    return [item for item in agent_service.inbox(agent_id)
            if not bot_model_holds.put_away(item) and (item["kind"] != "question" or
            (requester(task_service.get_task(item.get("card_id")) or {}) or {}).get("kind") != "bot"
            or item.get("escalates_item_id"))]


def _node(card: dict) -> dict | None:
    from core import bot_assignments
    return bot_assignments.get(card["assignment_id"]) if card.get("assignment_id") else None


def _thread(card: dict) -> str | None:
    return (requester(card) or {}).get("session_id")


def _event(card: dict, agent: dict) -> dict:
    return {"type": "handoff", "id": uuid.uuid4().hex[:12], "agent_id": agent["id"],
            "agent_name": agent["name"], "agent_color": agent.get("color"), "agent_avatar": agent.get("avatar"), "card_id": card["id"],
            "handoff_status": "queued", "note": queue_note(agent["id"]),
            **{key: card.get(key) for key in ("mode", "reason", "done_when", "assignment_id", "partner", "work_session_id")}}


def _post_event(card: dict, agent: dict) -> dict:
    event = _event(card, agent)
    session_manager.append_message(_thread(card), "assistant", f"Handed to {agent['name']}", extra=event)
    return event


def recent_context(session_id: str) -> list[dict]:
    session = session_manager.get_session(session_id)
    if session is None:
        raise ValueError("The source chat no longer exists")
    return [m for m in session.get("messages", []) if m.get("role") in ("user", "assistant")
            and m.get("type") != "handoff"][-10:]


def hand_off(agent_id: str, work: str, source_session_id: str, context: list[dict]) -> dict:
    agent = agent_service.get(agent_id)
    if agent is None:
        raise ValueError("The agent no longer exists")
    if session_manager.get_session(source_session_id) is None:
        raise ValueError("The source chat no longer exists")
    if not isinstance(work, str) or not work.strip():
        raise ValueError("Say what work to hand over")
    lines = [f"{m.get('agent_name') or m.get('role')}: {str(m.get('content') or '')[:1200]}"
             for m in context[-10:] if m.get("role") in ("user", "assistant") and m.get("type") != "handoff"]
    framed = wrap_untrusted("recent context from another conversation", "\n\n".join(lines)[:12000])
    card = task_service.create_task(work.strip().splitlines()[0][:60], work.strip(), "card",
                                    status="ready", agent_id=agent_id, reply_to=source_session_id, context=framed,
                                    requester={"kind": "chat", "session_id": source_session_id, **_persons_job()})
    return _post_event(card, agent)


def _persons_job() -> dict:
    """Kept on what is asked of a colleague, for its run and for the way back (core/job_origin.py)."""
    from core import job_origin
    return {"by_hand": True} if job_origin.hands_on() else {}


def assign(requesting_id: str, target: str, work: str, session_id: str | None = None,
           run_id: str | None = None, source_card_id: str | None = None, *, mode="work", reply="resume",
           thread="new", title="", reason="", done_when="", rework=False, room_id=None,
           approved=False, needs_tools=(), input_folders=None, writes=None) -> str:
    """A model-facing refusal is text, so bad delegation cannot end its turn."""
    return assign_typed(requesting_id, target, work, session_id, run_id, source_card_id, mode=mode, reply=reply,
                        thread=thread, title=title, reason=reason, done_when=done_when, rework=rework,
                        room_id=room_id, approved=approved, needs_tools=needs_tools,
                        input_folders=input_folders, writes=writes)["text"]


def _outcome(outcome, text, *, node=None, card_id=None, peer=None, run_id=None, reason=""):
    return {"outcome": outcome, "text": text, "card_id": card_id or (node or {}).get("card_id"),
            "assignment_id": (node or {}).get("id"), "owner": (peer or {}).get("id"), "run_id": run_id,   # the run it is tied to
            "revision": (node or {}).get("revision"), "reason": reason,
            "root_id": (node or {}).get("root_id")}   # the job's correlation id (Bots §1)


def assign_typed(requesting_id: str, target: str, work: str, session_id: str | None = None,
                 run_id: str | None = None, source_card_id: str | None = None, *, mode="work", reply="resume",
                 thread="new", title="", reason="", done_when="", rework=False, room_id=None,
                 approved=False, needs_tools=(), input_folders=None, writes=None) -> dict:
    """assign() with a typed result (2.4.0, Kip §4): outcome (assigned, existing, notified, refused), the text a model
    reads, card id, assignment id, owner bot, run id, revision and reason. Callers read ids from here, never from the
    text. assign() keeps returning the same text for every older caller."""
    from core import runs
    from core import bot_assignments as assignments
    from services import bot_peers
    source = agent_service.get(requesting_id)
    if source is None:
        return _outcome("refused", "Assignment refused: the requesting bot no longer exists.", reason="the requesting bot no longer exists.")
    try:
        peer = bot_peers.resolve(target)
        bot_peers.authorize(source, peer, approved=approved, session_id=session_id)
    except (ValueError, PermissionError, KeyError) as error:
        return _outcome("refused", f"Assignment refused: {error}", reason=f"{error}")
    if not isinstance(work, str) or not work.strip():
        return _outcome("refused", "Assignment refused: say what work to assign.", reason="say what work to assign.")
    current = agent_service._current.get() or {}
    source_card_id = source_card_id or current.get("card_id")
    origin = task_service.get_task(source_card_id) if source_card_id else None
    if origin is None and session_id:
        origin = next((c for c in task_service.list_tasks()
                       if c.get("coordination_thread_id") == session_id and c.get("agent_id") == requesting_id), None)
        if origin:
            source_card_id = origin["id"]
    chain = list((origin or {}).get("assignment_chain") or [requesting_id])
    if len(chain) >= MAX_CHAIN_HOPS + 1:
        return _outcome("refused", f"Assignment refused: a delegation chain may have at most {MAX_CHAIN_HOPS} hops.", reason=f"a delegation chain may have at most {MAX_CHAIN_HOPS} hops.")
    if peer["id"] in chain:
        from services import bot_team_dispatch
        why = "this would create a bot delegation cycle"
        if bot_team_dispatch.enabled(bot_team_dispatch.DISPATCH):
            why += ": " + bot_team_dispatch.cycle_text(chain + [peer["id"]])
        return _outcome("refused", f"Assignment refused: {why}.", reason=f"{why}.")
    # 2.4.0 Bots §2 (dispatch_checks, card_input_scope; both off by default): the assignee must be able to do the
    # work before anything is admitted, and the card may be limited to the folders it needs.
    from services import bot_team_dispatch
    try:
        parent_node = assignments.get(origin["assignment_id"]) if (origin or {}).get("assignment_id") else None
        bot_team_dispatch.check(requesting_id, peer, needs_tools=needs_tools, room_id=room_id,
                                root_id=(parent_node or {}).get("root_id"))
        input_scope = bot_team_dispatch.scope_for(input_folders, parent_card=origin)
        # dispatch_source_access: the folders this work is given must be readable by the assignee.
        bot_team_dispatch.source_check(peer, (input_scope or {}).get("folders") or input_folders, room_id=room_id)
        from services import bot_card_concurrency
        try:
            card_writes = bot_card_concurrency.writes_for(writes)   # card_write_serialize; None while off
        except bot_card_concurrency.Refused as error:
            raise bot_team_dispatch.Refused(str(error))
    except bot_team_dispatch.Refused as error:
        return _outcome("refused", f"Assignment refused: {error}", reason=f"{error}")
    context = runs.current_for(session_id)
    turn_id = run_id or (context.run_id if context else source_card_id or session_id)
    if not turn_id:
        return _outcome("refused", "Assignment refused: start this from a bot run or chat.", reason="start this from a bot run or chat.")
    existing = [c for c in task_service.list_tasks() if (c.get("requester") or {}).get("run_id") == turn_id
                and (c.get("requester") or {}).get("agent_id") == requesting_id]
    if len(existing) >= MAX_ASSIGNMENTS_PER_RUN:
        return _outcome("refused", f"Assignment refused: at most {MAX_ASSIGNMENTS_PER_RUN} assignments per turn.", reason=f"at most {MAX_ASSIGNMENTS_PER_RUN} assignments per turn.")
    if not session_id:
        # One durable bot thread belongs to the originating card. Its results
        # remain readable even when the original background run has ended.
        if not origin:
            return _outcome("refused", "Assignment refused: no requesting thread was found.", reason="no requesting thread was found.")
        session_id = origin.get("coordination_thread_id")
        if not session_id:
            # The coordination thread is the person's, like the card it belongs to (never ownerless).
            from core import task_scope
            owner = origin.get("owner_user") or task_scope.owner_for(origin)
            session_id = session_manager.create_session(f"Work on {origin['name']}",
                                                        **({"owner_user": owner} if owner else {}))["id"]
            from services import bot_threads
            bot_threads.model_for_work(session_id, source)
            agent_service.make_agent_chat(session_id, source, attended=False)
            origin["coordination_thread_id"] = session_id
            task_service._save_tasks()
    requesting_thread = session_manager.get_session(session_id) or {}
    if requesting_thread.get("agent_id") != requesting_id:
        return _outcome("refused", "Assignment refused: the requesting thread does not belong to this bot.", reason="the requesting thread does not belong to this bot.")
    from_routine = (requesting_thread.get("thread") or {}).get("opened_by") == "routine"
    # The work is output from another model, perhaps copied from the web.
    # Keep it inside an untrusted fence in the assignee's actual prompt.
    brief = work.strip()
    if done_when.strip():
        brief += "\n\nDone when: " + done_when.strip()
    if reason.strip():
        brief += "\nWhy: " + reason.strip()
    framed = bot_peers.provenance(source, brief, kind="Delegated by")
    request = {"kind": "bot", "agent_id": requesting_id, "session_id": session_id,
               "run_id": turn_id, "source_card_id": source_card_id,
               "created_at": time.time(), **_persons_job()}
    if room_id:
        # The room runner, not a model argument, must supply room authority.
        from services import bot_rooms
        if not bot_rooms.can_speak(requesting_id, room_id):
            return _outcome("refused", "Assignment refused: the requesting bot cannot speak in this room.", reason="the requesting bot cannot speak in this room.")
        request.update(kind="room", room_id=room_id)
    try:
        admission_request = {key: value for key, value in request.items() if key != "created_at"}
        node = assignments.admit(admission_request, peer["id"], work.strip(),
            parent_id=(origin or {}).get("assignment_id"), mode=mode, reply=reply,
            destination="standing_thread" if thread == "standing" or mode == "notify" else "work_thread",
            origin="room" if room_id else "routine" if origin or from_routine else "person", title=title,
            reason=reason, done_when=done_when, rework=rework, approved=approved,
            room_lane=bool(room_id and any(n["requester"].get("room_id") == room_id and
                           n["status"] not in assignments.TERMINAL for n in assignments.tree())))
    except (ValueError, PermissionError) as error:
        return _outcome("refused", f"Assignment refused: {error}", reason=f"{error}")
    if node.get("card_id"):
        return _outcome("existing", f"Assigned to {peer['name']} (card {node['card_id']}). End this turn and do not poll.",
                        node=node, peer=peer, run_id=turn_id)
    request["assignment_id"] = node["id"]
    from services import bot_departments, bot_run_made
    if origin and (made_in := bot_run_made.source_run(requesting_id, session_id, origin["id"])):
        request["source_run_id"] = made_in      # the run this bot goes on from when the results are back
    if team := bot_departments.team_of(requesting_id):
        request["team_id"] = team["id"]         # out of it later, the bot hears no late decision (services/person_decisions.py)
    if mode == "notify":
        work_session = _work_thread(peer, source, session_id, standing=True)
        session_manager.append_message(work_session, "assistant", framed, extra={
            "type": "handoff", "assignment_id": node["id"], "mode": "notify", "handoff_status": "done",
            "partner": {"id": source["id"], "name": source["name"]}})
        session_manager.set_untrusted_context(work_session, "message from another bot")
        assignments.update(node["id"], work_session_id=work_session)
        assignments.settle(node["id"], result="Notification delivered.")
        session_manager.append_message(session_id, "assistant", f"Notified {peer['name']}", extra={
            "type": "handoff", "assignment_id": node["id"], "mode": mode, "handoff_status": "done",
            "partner": {"id": peer["id"], "name": peer["name"]}, "work_session_id": work_session})
        return _outcome("notified", f"Notified {peer['name']}. End this turn and do not poll.", node=node, peer=peer, run_id=turn_id)
    work_session = _work_thread(peer, source, session_id, standing=thread == "standing", title=title)
    # The delegated card belongs to the person who owns the delegating thread (multi-account: never "local").
    owner = (session_manager.get_session(session_id) or {}).get("owner_user")
    card = task_service.create_task(work.strip().splitlines()[0][:60], framed, "card", status="ready",
                                    agent_id=peer["id"], requester=request, **({"owner_user": owner} if owner else {}))
    card["assignment_chain"] = chain + [peer["id"]]
    if input_scope:
        card["input_scope"] = input_scope
    if card_writes:
        card["writes"] = card_writes
    card.update(assignment_id=node["id"], mode=mode, reason=reason, done_when=done_when,
                work_session_id=work_session, partner={"id": peer["id"], "name": peer["name"]})
    assignments.update(node["id"], card_id=card["id"], work_session_id=work_session)
    session_manager.append_message(work_session, "assistant", framed, extra={
        "type": "handoff", "assignment_id": node["id"], "card_id": card["id"], "mode": mode,
        "handoff_status": "queued", "partner": {"id": source["id"], "name": source["name"]}})
    session_manager.set_untrusted_context(work_session, "delegated work from another bot")
    task_service._save_tasks()
    event = _post_event(card, peer)
    return _outcome("assigned", f"Assigned to {peer['name']} (card {card['id']}, assignment {node['id']})." + (f" {event['note']}" if event["note"] else "") + " End this turn and do not poll.",
                    node=node, card_id=card["id"], peer=peer, run_id=turn_id)


def _work_thread(peer, source, source_session, *, standing=False, title=""):
    from services import bot_threads
    if standing:
        main = next((s for s in session_manager.list_sessions(agent_id=peer["id"]) if s.get("agent_id") == peer["id"]
                     and (s.get("thread") or {}).get("main")), None)
        if main:
            return main["id"]
    owner = (session_manager.get_session(source_session) or {}).get("owner_user")
    session = session_manager.create_session(title or f"@{source['name']} work", owner_user=owner)
    agent_service.make_agent_chat(session["id"], peer, attended=False)
    bot_threads.model_for_work(session["id"], peer)
    session_manager.set_thread(session["id"], opened_by="handoff")
    return session["id"]


def queue_note(agent_id: str) -> str:
    may_run, reason = agent_service.can_run(agent_id)
    agent = agent_service.get(agent_id)
    if not may_run and agent and agent.get("enabled") and "today" in reason:
        return f"{agent['name']} is at today's limit"
    return reason if not may_run else ""


def _update(session_id: str, predicate, fields: dict) -> None:
    session = session_manager.get_session(session_id)
    for index, message in enumerate((session or {}).get("messages", [])):
        if predicate(message):
            store.update_message_fields(session_id, index, fields)


def sync_card(card: dict) -> None:
    _sync_assignment(card)
    session_id = _thread(card)
    if not session_id:
        return
    status = {"ready": "queued", "backlog": "queued", "running": "working", "review": "done",
              "done": "done", "blocked": "failed"}[card["status"]]
    if status != "failed" and agent_service.open_items_for_card(card["id"]):
        status = "needs_you"
    elif (node := _node(card)) and node["status"] in ("reviewing", "revising"):
        status = node["status"]
    elif node and (node["status"] == "escalated" or _awaits_person(card)):
        status = "needs_you"
    waits = routine_access.waits_for_key(card)
    if waits:
        status = "needs_you"
    _update(session_id, lambda m: m.get("type") == "handoff" and m.get("card_id") == card["id"],
            {"handoff_status": status, "note": KEY_NOTE if waits else queue_note(card["agent_id"]) if status == "queued" else ""})
    if card.get("work_session_id"):
        _update(card["work_session_id"], lambda m: m.get("type") == "handoff" and m.get("card_id") == card["id"],
                {"handoff_status": status})
    if (requester(card) or {}).get("kind") == "bot" and (status in ("done", "failed", "reviewing") or _awaits_person(card)):
        schedule_wake()
        schedule_review()


def mark_waiting(card_id: str, note: str = "") -> None:
    """A teammate's run waits for the person's OK (core/permissions.py routes it to their Inbox): the delegating
    thread's hand-off says so, and goes back to its real status once answered."""
    card = task_service.get_task(card_id)
    if not card:
        return
    if not note:
        sync_card(card)
        return
    session_id = _thread(card)
    if session_id:
        _update(session_id, lambda m: m.get("type") == "handoff" and m.get("card_id") == card["id"],
                {"handoff_status": "needs_you", "note": note[:300]})


def delegated_by_bot(card: dict) -> bool:
    """A card another bot handed to this bot as part of its own routine or card work: its result goes back to the
    requester, not to the person's review, unless the person is the one who reviews it (AR51). Work the person asked a bot for in chat (origin "person") and a room's
    work (not posted back) keep the person's review (security re-review, 2026-11-17)."""
    if (requester(card) or {}).get("kind") != "bot" or not card.get("assignment_id"):
        return False
    node = _node(card)
    return bool(node) and node.get("origin") == "routine" and not _person_reviews(node) and not _awaits_person(card)


def route_for_card(card: dict) -> dict | None:
    """Where a delegated card's run asks the person (core/bot_policy.py routing_asks): the teammate's work thread,
    owned by the person who owns the delegating thread. None for a card nobody delegated."""
    req = requester(card) or {}
    if req.get("kind") not in ("bot", "room") or not card.get("work_session_id"):
        return None
    work = session_manager.get_session(card["work_session_id"]) or {}
    source = session_manager.get_session(req.get("session_id")) if req.get("session_id") else None
    owner = (source or {}).get("owner_user") or work.get("owner_user") or card.get("owner_user")
    if work.get("agent_id") != card.get("agent_id"):
        return None
    return {"bot_id": card["agent_id"], "thread_id": card["work_session_id"], "owner": owner, "card_id": card["id"],
            "requester_bot_id": req.get("agent_id"), "requester_thread_id": req.get("session_id"), "kind": "delegated"}


def _post(card: dict, text: str, key: str, **extra) -> None:
    session_id = _thread(card)
    session = session_manager.get_session(session_id) if session_id else None
    if session is None or any(m.get("handoff_message_id") == key for m in session.get("messages", [])):
        return
    agent = agent_service.get(card["agent_id"]) or {"name": "Agent"}
    session_manager.append_message(session_id, "assistant", text, extra={
        "agent_id": card["agent_id"], "agent_name": agent["name"], "agent_color": agent.get("color"), "agent_avatar": agent.get("avatar"),
        "card_id": card["id"], "handoff_message_id": key, **extra})
    session_manager.set_untrusted_context(session_id, "agent reply from another conversation")


def _rev(card: dict) -> str:
    return f":r{card['revision']}" if card.get("revision") else ""


def finished(card: dict, output: str) -> None:
    if requester(card):
        from services import bot_peers
        reply = (bot_peers.provenance(card["agent_id"], output)
                 if requester(card)["kind"] in ("bot", "room") else output)
        if card.get("mode") != "notify" and (requester(card)["kind"] != "room"):
            _post(card, reply, f"handoff:{card['id']}{_rev(card)}:{card.get('run_id') or card.get('attempts')}")
        if card.get("work_session_id"):
            sid = card["work_session_id"]
            key = f"assignment-result:{card['id']}{_rev(card)}:{card.get('attempts')}"
            if not any(m.get("handoff_message_id") == key for m in (session_manager.get_session(sid) or {}).get("messages", [])):
                session_manager.append_message(sid, "assistant", output, extra={"handoff_message_id": key,
                                               "agent_id": card["agent_id"], "assignment_id": card.get("assignment_id")})
        sync_card(card)


def mirror_question(item: dict) -> None:
    card = task_service.get_task(item.get("card_id")) if item.get("card_id") else None
    if card and requester(card) and item["kind"] == "question":
        body = item["title"] + ("\n\n" + item["body"] if item.get("body") else "")
        if requester(card)["kind"] == "bot":
            body = wrap_untrusted("question from another bot", body)
        _post(card, body,
              f"handoff:question:{item['id']}", inbox_item_id=item["id"], question_status=item["status"])
        sync_card(card)
        if requester(card)["kind"] == "bot":
            schedule_question(item)


def question_resolved(item: dict) -> None:
    card = task_service.get_task(item.get("card_id")) if item.get("card_id") else None
    if card and requester(card):
        _update(_thread(card), lambda m: m.get("inbox_item_id") == item["id"],
                {"question_status": item["status"]})
        sync_card(card)


def close_batch(agent_id: str, *, session_id: str | None = None, source_card_id: str | None = None) -> bool:
    """Close any open batch for this turn and return whether one was closed."""
    now = time.time()
    changed = False
    for card in task_service.list_tasks():
        req = card.get("requester") or {}
        if (req.get("kind") == "bot" and req.get("agent_id") == agent_id
                and not card.get("batch_closed_at") and
                (req.get("source_card_id") == source_card_id if source_card_id else
                 req.get("session_id") == session_id)):
            card["batch_closed_at"] = now
            changed = True
    if changed:
        task_service._save_tasks()
        schedule_wake()
    return changed


def _groups() -> dict[str, list[dict]]:
    groups: dict[str, list[dict]] = {}
    for card in task_service.list_tasks():
        req = card.get("requester") or {}
        if req.get("kind") == "bot" and req.get("run_id"):
            groups.setdefault(req["run_id"], []).append(card)
    return groups


WAITS = "waits for the person's review and is not accepted"


def _awaits_person(card: dict) -> bool:
    """Its result is in, and the person, who reviews it (services/bot_room_review.py), has not decided yet."""
    from services import bot_room_review
    return bot_room_review.card_waits(card)


UNREVIEWED = "is in, but you have not accepted it yet"


def _standing(card: dict, result: str) -> str:
    """How a card stands, for the bot that handed it on. The assignment says it: a card reads "review" as soon as a result
    is in, whether anyone accepted it or not."""
    if routine_access.waits_for_key(card):
        return "has not started: it waits for the person's OK to use an API key"
    node = _node(card)
    if node:
        status = node["status"]
        if _awaits_person(card):
            return WAITS
        if status == "reviewing":
            return UNREVIEWED
        if status == "escalated":
            return "was escalated to the person after the review rounds"
        if status == "needs_input":
            return "has an open question and is not finished"
        if status in ("failed", "cancelled") and card["status"] in ("review", "done"):
            return f"ended without being accepted ({node.get('outcome')})"
        if status == "completed" and node.get("outcome") == "partial":
            return "was finished only in part"
    if card["status"] in ("review", "done"):
        return "succeeded"
    if card["status"] == "blocked":
        return "stopped" if result == STOPPED_NOTE else "failed"
    return "still outstanding"


def late_part(card: dict) -> bool:
    """It waited for the person's yes to a key, the bot went on without it after the 30 minutes, and has not heard of it since (AR215)."""
    return bool(card.get("batch_resumed_at")) and (card.get("waited_until") or 0) > max(card["batch_resumed_at"], card.get("late_told") or 0)


def _late_ones(cards: list[dict], now: float) -> list[dict]:
    """Those that are over now and still need a turn: together, unless one of them takes longer than such a wait may. One the person
    reviews comes with their decision."""
    late = [card for card in cards if late_part(card)]
    if not late or not (all(map(_settled, late)) or now >= max(card["waited_until"] for card in late) + RESUME_CEILING_SECONDS):
        return []
    return [card for card in late if _settled(card) and not _awaits_person(card)]


def _settled(card: dict) -> bool:
    node = _node(card)
    if node and node["status"] in ("reviewing", "revising"):
        return False  # the delegator is still checking this result, or it went back with notes
    return card.get("status") in ("review", "done", "blocked")


TURN_PAUSES = (60, 600)     # seconds after the first and the second failed try of a batch's turn; the third is the last
LIMIT_PAUSE = 1800          # after a usage limit whose reset is not known: this long, then twice as long each time, at most six hours
AT_LIMIT = "waits, because its model's limit is reached. It goes on by itself "
NOT_RESUMED = "did not go on with the result, because its turn failed three times. The result stays here."
AGAIN = ("An earlier try of this turn stopped part-way. What it had made or changed is still there: look first, and do not make, "
         "post, send or hand on anything a second time.")
STOPPED_SHORT = "stopped part-way through its next turn, and is not started again by itself, because it may already have acted outside Kairos. " \
                "It had already used: "
CHECK_IT = " Look at what it did, then tell it in its conversation how to go on."
COMES_BACK = " It goes on when the work it had just handed on is back."
CHECK_STOPPED = "The check stopped part-way. It is not started again by itself, because it may already have acted outside Kairos. It had already used: "
CHECK_AGAIN = ("An earlier check of this result ended without a valid decision. What it did is still there: do not make, post, send or hand "
               "on anything a second time.\n\n")
ASKED_YOU = " The question it was to answer is in your Inbox."
NOT_ANSWERED = "did not answer the question, because its turn failed three times."


async def _begin(cards: list[dict]) -> str:
    """Before a batch's turn: kept on disk that it began, so a try that stopped is known after a restart too. What the bot is
    told of an earlier one."""
    tries = cards[0].setdefault("turn_tries", {})
    before = tries.get("begun", 0)
    tries.update(begun=before + 1, turn_at=time.time())     # "since" is a restore's (_over_since)
    task_service._save_tasks()
    await task_service.landed()     # saves wait a moment, and Kairos may be ended in that moment
    return AGAIN + "\n\n" if before else ""


def _fresh_tries(cards: list[dict]) -> None:
    """Tries of its own again, but the bot is still told that one stopped."""
    if (cards[0].pop("turn_tries", None) or {}).get("begun"):
        cards[0]["turn_tries"] = {"begun": 1}


def _its_own(run: dict) -> bool:
    """A run of the conversation itself. A helper's and a summary's carry its id too, and are recorded when they end, so they say
    nothing of the turn. (A run known only by its kept steps has no surface.)"""
    from core import runs
    return not run.get("parent_id") and run.get("surface") not in (runs.SIDE, "helper")


def _did(since: float | None, session_id: str, cut_off: bool = False) -> str:
    """What the turn begun then in this conversation used that cannot be taken back, in words; "" when it only read or worked
    inside Kairos, or none began. All its runs count: it has several when another model went on with it. `cut_off`: it never came
    back. Its steps were kept as they happened (rerun_guard); where they were not, nobody knows what it did."""
    from core import session_manager_store as store
    from services import task_recovery
    if not since:
        return ""
    try:
        guarded = task_recovery.guards_reruns()
        its = [run for run in [*store.find_runs(session_id=session_id), *(store.live_runs(session_id=session_id) if guarded else [])]
               if run["started_at"] >= since]
        its.sort(key=lambda run: run["started_at"], reverse=True)
        kept = guarded and since >= store.steps_kept_since()
    except Exception:  # noqa: BLE001 - not known is never "nothing"
        logging.getLogger(__name__).exception("could not read what a bot's turn did")
        return "steps that could not be read"
    if cut_off:     # the person may have written here since: after a restart that is a run of this process, else a later one
        own = [run for run in its if _its_own(run)]
        if since < STARTED:
            its, own = ([run for run in some if run["started_at"] < STARTED] for some in (its, own))
        else:       # the first, and after a model that failed the one that went on
            first = next((n for n, run in enumerate(reversed(own), 1) if run.get("outcome") != "failed"), len(own))
            its = own = own[len(own) - first:]
        if not kept and (not own or own[0].get("outcome") == "failed"):     # after a failed one another model may have gone on
            return task_recovery.NOT_KEPT
    done = [words for run in reversed(its) for words in task_recovery.beyond_reading(None, 0, run_id=run["id"])]
    return ", ".join(list(dict.fromkeys(done))[:5])


def _acted(cards: list[dict], cut_off: bool = False) -> str:
    """What to say of a turn that began and did not end, when it may have done something that cannot be taken back: posted, sent,
    run a command, or handed work on (F176). Empty when it only read or worked inside Kairos: that one may run again.
    Work it handed on brings its next turn; without any, the person is told in the Inbox too."""
    tries, req = cards[0].get("turn_tries") or {}, cards[0]["requester"]
    since = tries.pop("turn_at", None)
    done = _did(since, req["session_id"], cut_off)
    if not done:
        return ""
    words = STOPPED_SHORT + done + "."
    handed = {}
    for card in task_service.list_tasks():
        asked = card.get("requester") or {}
        if asked.get("kind") == "bot" and asked.get("session_id") == req["session_id"] and asked.get("created_at", 0) >= since:
            handed.setdefault(asked.get("run_id"), card)
    for card in handed.values():
        card.setdefault("turn_tries", {}).setdefault("begun", 1)
    if handed:
        return words + COMES_BACK
    name = (agent_service.get(req["agent_id"]) or {}).get("name") or "A bot"
    try:
        item = agent_service.add_item(req["agent_id"], "report", f"{name} stopped part-way", f"{name} {words}{CHECK_IT}\nThe work: "
                                      + ", ".join(card["name"] for card in cards)[:600])
        item.update(card_ref=cards[0]["id"], problem=True)      # a problem, not a result, where the notices tell them apart
        agent_service._save_inbox()
        agent_service.notify(item)
    except Exception:  # noqa: BLE001 - the card says it too
        logging.getLogger(__name__).exception("could not tell the person that a bot stopped part-way")
    return words + CHECK_IT


NO_TURNS = "did not go on with this result, because the job has used up its turns. The result stays here."


def _resting(cards: list[dict], now: float) -> bool:
    """A batch whose turn failed: it waits before the next try, or has had its last (AR58)."""
    tries = cards[0].get("turn_tries") or {}
    return tries.get("failed", 0) > len(TURN_PAUSES) or now < tries.get("next_at", 0)


def _decided_since(cards: list[dict]) -> bool:
    """The person decided after this batch's first turn was given up: it comes once more, with tries of its own (AR61)."""
    knew = (cards[0].get("turn_tries") or {}).get("knew")
    return knew is not None and any(person_decisions.count(c) > knew.get(c["id"], 0) and not person_decisions.late(c) for c in cards)


def _over_since(cards: list[dict]) -> bool:
    """A restore put this batch to rest (core/restore_settle.py): it goes on when a card the person started again is over, or
    was moved on by hand, and no other one is still at work."""
    since = (cards[0].get("turn_tries") or {}).get("since")
    return since is not None and all(_settled(c) or c.get("status") == "backlog" for c in cards) and any(
        _settled(c) and max(c.get("last_run_at") or 0, c.get("status_changed_at") or 0) > since for c in cards)


def _limit_over(req: dict, before: int, now: float) -> tuple[float, float | None]:
    """(when to try again after a limit of the model stopped a turn, its reset when Kairos knows it). `before`: the limits this
    turn met until now. A bot that picks its model may go on with another one at once (AR67)."""
    from core.task_scheduler import task_endpoint_id
    from services import bot_model_choice, limit_watch
    if bot_model_choice.on(agent_service.get(req["agent_id"])):
        if not before:
            return now + TURN_PAUSES[0], None
        before -= 1
    else:
        session = session_manager.get_session(req["session_id"]) or {}
        until = limit_watch.blocked_until(session.get("model_endpoint_id") or task_endpoint_id({"agent_id": req["agent_id"]}))
        if until and until > now:
            return until + limit_watch.AFTER_RESET, until
    return now + LIMIT_PAUSE * min(2 ** before, 12), None


def _refused(error: Exception) -> bool:
    """A start that only says "wait" (kill switch, a limit, a busy chat, no usable model): nothing began."""
    from fastapi import HTTPException
    from services.agent_service import AdmissionDenied
    from services.bot_model_holds import ModelsUnavailable
    return isinstance(error, (AdmissionDenied, ModelsUnavailable)) or (isinstance(error, HTTPException) and error.status_code == 409)


def _not_begun(tries: dict) -> None:
    tries.pop("turn_at", None)
    if tries.get("begun"):
        tries["begun"] -= 1


def _next_try(tries: dict, req: dict, error: Exception, now: float, about: list[dict]) -> str:
    """When a turn that failed and did nothing comes again, written in `tries`: "limit" after a usage limit of its model, which is
    no try (AR60) and which the cards it is `about` say once, "later" after a pause, "last" when it was the last one."""
    from services import limit_watch, task_recovery
    failed = tries.get("failed", 0)
    if task_recovery.classify(error) == "usage_limit":
        before = tries.get("limits", 0)
        at, reset = _limit_over(req, before, now)
        tries.update(failed=failed, limits=before + 1, next_at=at)
        if at - now > TURN_PAUSES[0] and ("said" not in tries or abs((reset or 0) - tries["said"]) > 300):   # another reset is said again
            tries["said"] = reset or 0
            _note(about, req["agent_id"], AT_LIMIT + (f"after the reset, at {limit_watch._clock(reset)}." if reset else "once the model answers again."))
        return "limit"
    failed += 1
    last = failed > len(TURN_PAUSES)
    tries.update(failed=failed, next_at=0 if last else now + TURN_PAUSES[failed - 1])
    return "last" if last else "later"


def _turn_failed(cards: list[dict], about: list[dict], roots, error: Exception, now: float, last_words: str) -> str:
    """After a turn that raised: what its cards say when that was its last try, else nothing. A refusal that only says "wait"
    (kill switch, a limit, a busy chat, no usable model) is no try: it gives the job's turn back, and the next pass asks again.
    Nor is a usage limit of the model (AR60), which is asked again after its reset; the cards it is `about` say so once."""
    from core import bot_assignments
    if _refused(error):
        for root in roots:
            bot_assignments.refund_wake(root)
        _not_begun(cards[0].get("turn_tries") or {})
        task_service._save_tasks()
        return ""
    logging.getLogger(__name__).error("a bot's turn with its delegated work failed (batch %s)", cards[0]["requester"]["run_id"], exc_info=error)
    if words := _acted(cards):
        return words
    came = _next_try(cards[0].setdefault("turn_tries", {}), cards[0]["requester"], error, now, about)
    if came == "limit":
        for root in roots:
            bot_assignments.refund_wake(root)
    task_service._save_tasks()
    return last_words if came == "last" else ""


def _note(cards: list[dict], agent_id: str, words: str) -> None:
    name = (agent_service.get(agent_id) or {}).get("name") or "The bot that asked"
    for card in cards:
        task_service._comment(card, "note", f"{name} {words}", "jarvis")


async def wake_batches(now: float | None = None) -> None:
    """Poll from the scheduler, so settled batches and deadlines survive restart."""
    now = time.time() if now is None else now
    ahead = now - time.time()
    _stuck_reviews(now)
    _assignment_tick(now)

    def given_up(some: list[dict], knew: dict, words: str) -> None:
        _note(some, some[0]["requester"]["agent_id"], words)
        some[0].setdefault("turn_tries", {}).update(knew=knew, failed=len(TURN_PAUSES) + 1)
        for card in some:
            card.setdefault("batch_dropped_at", now)
        task_service._save_tasks()

    for batch_id, cards in _groups().items():
        deadline = min(max(c["requester"]["created_at"], c.get("waited_until") or 0) for c in cards) + RESUME_CEILING_SECONDS
        if any(routine_access.waits_for_key(c) for c in cards) and not any(_settled(c) for c in cards):
            deadline = now + 1      # the person has not allowed its API key yet, and no finished result waits behind it
        # 2026-10-14: an asking run cut off by process loss has no finally
        # to close its batch. The same ceiling closes it during recovery.
        if not all(c.get("batch_closed_at") for c in cards) and now >= deadline:
            for card in cards:
                card["batch_closed_at"] = now
            task_service._save_tasks()
        if _decided_since(cards) or _over_since(cards):
            _fresh_tries(cards)
            for card in cards:
                card.pop("batch_dropped_at", None)
            task_service._save_tasks()
        if (batch_id in _waking or any(c.get("batch_resumed_at") for c in cards)
                or not all(c.get("batch_closed_at") for c in cards)
                or not (all(_settled(c) for c in cards) or now >= deadline) or _resting(cards, now)):
            continue
        req = cards[0]["requester"]
        if words := _acted(cards, cut_off=True):      # its turn was cut off, by a restart for example, and is not started again
            given_up(cards, {card["id"]: person_decisions.count(card) for card in cards}, words)
            continue
        if not agent_service.can_run(req["agent_id"])[0]:
            continue
        from services import bot_model_turn
        if not bot_model_turn.can_start(req["agent_id"]):
            continue   # none of its allowed models can be used now: the wake waits, and costs no attempt
        knows = {card["id"]: person_decisions.count(card) for card in cards}      # told in this turn
        _waking.add(batch_id)
        from services import bot_run_made
        roots = set()
        try:
            lines = []
            for card in sorted(cards, key=lambda c: c["created_at"]):
                result = next((c["text"] for c in reversed(card.get("comments") or [])
                               if c["kind"] in ("result", "error")), "")
                # A card not over yet has only the result that went back.
                shown = result if card["status"] in ("review", "done", "blocked") else ""
                lines.append(f"{card['name']} ({card['id']}): " + (person_decisions.line(card, shown) or
                             f"{_standing(card, result)}. " + (wrap_untrusted("peer result", shown) if shown else "")))
            from core import bot_assignments
            roots = {n["root_id"] for c in cards if c.get("assignment_id")
                     if (n := bot_assignments.get(c["assignment_id"]))}
            if any(not bot_assignments.consume_wake(root) for root in roots):
                for root in roots:
                    bot_assignments.cancel(root, "budget", whole_tree=True)
                for card in cards:
                    card.setdefault("batch_dropped_at", now)   # no turn with these results will come (services/kip_jobs.py)
                task_service._save_tasks()
                continue
            waits = any(_standing(card, "") in (WAITS, UNREVIEWED) or person_decisions.taken_back(card) for card in cards)
            await _resume(req, await _begin(cards) + ("Your delegated assignments are back, and not all of them are accepted:\n" if waits else
                                "Your delegated assignments have settled or reached the 30 minute ceiling:\n") +
                          "\n".join(lines) + bot_run_made.told(req) +
                          ("\nContinue only with what is accepted. Do not use a result that is not, and do not call it finished."
                           + (" When the person has decided, you get one more turn." if any(_awaits_person(c) for c in cards) else "")
                           if waits else "\nContinue the work with these results."))
            cards[0].pop("turn_tries", None)
            for card in cards:
                card["batch_resumed_at"] = time.time()
                if knows[card["id"]]:
                    card["decisions_told"] = knows[card["id"]]
            task_service._save_tasks()
        except Exception as error:
            # A later scheduler pass tries again; after the last try the cards say so, and nothing is stopped.
            if words := _turn_failed(cards, cards, roots, error, time.time() + ahead, NOT_RESUMED):
                given_up(cards, knows, words)
        finally:
            _waking.discard(batch_id)
    await _tell_decisions(time.time() + ahead)
    _kip_jobs.sweep()   # a job whose last turn with the results is over: its one receipt on Kip's card


async def _tell_decisions(now: float) -> None:
    """The asking bot's one more turn after the person decided on its teammate's work (services/person_decisions.py), or after a part
    came back that had waited for their yes to an API key while the bot went on."""
    from core import bot_assignments
    from services import bot_model_turn, bot_run_made, chat_service
    ahead = now - time.time()

    def over(some: list[dict], counts: dict) -> None:
        for card in some:
            card["decisions_told"] = counts[card["id"]]
            if card in late:
                card["late_told"] = card["waited_until"]
        task_service._save_tasks()

    for batch_id, cards in _groups().items():
        # Before the bot's first turn with the results, a decision goes into that turn.
        late = _late_ones(cards, now)
        decided = [c for c in cards if person_decisions.pending(c) or c in late] if any(c.get("batch_resumed_at") for c in cards) else []
        if not decided or batch_id in _waking or _resting(cards, now):
            continue
        counts = {card["id"]: person_decisions.count(card) for card in decided}
        if gone := [card for card in decided if person_decisions.late(card)]:
            over(gone, counts)
            decided = [card for card in decided if card not in gone]
        req = cards[0]["requester"]
        if (not decided or now - max([d["at"] for c in decided for d in person_decisions.pending(c)], default=0) < person_decisions.PAUSE
                or not session_manager.get_session(req["session_id"]) or chat_service.is_busy(req["session_id"])
                or not agent_service.can_run(req["agent_id"])[0] or not bot_model_turn.can_start(req["agent_id"])):
            continue    # it comes with a later pass, and costs nothing until then
        if words := _acted(cards, cut_off=True):      # cut off, as in wake_batches
            _note(decided, req["agent_id"], words)
            _fresh_tries(cards)
            over(decided, counts)
            continue
        root = _node(decided[0])["root_id"]
        if not bot_assignments.consume_wake(root):
            # Unlike the first turn's way out above, nothing is cancelled: that would stop the very work the person sent back.
            _note([c for c in decided if c not in late], req["agent_id"], person_decisions.UNTOLD)
            _note([c for c in decided if c in late], req["agent_id"], NO_TURNS)
            over(decided, counts)
            continue
        _waking.add(batch_id)
        try:
            lines = []
            for card in sorted(cards, key=lambda c: c["created_at"]):
                if card in decided or _awaits_person(card):
                    result = next((c["text"] for c in reversed(card.get("comments") or []) if c["kind"] == "result"), "")
                    lines.append(f"{card['name']} ({card['id']}): " + (person_decisions.line(card, result) or (
                        f"{_standing(card, result)}. " + (wrap_untrusted("peer result", result) if result else "") if card in late else "is over.")))
            only_late = all(card in late for card in decided)
            await _resume(req, await _begin(cards) + ("Work you handed on is over. It had waited for the person's OK to use an API key:\n" if only_late else
                                "The person has decided on work you handed on:\n") + "\n".join(lines) + bot_run_made.told(req) +
                          "\nContinue your work with what is accepted. What was sent back or still waits is not yours to finish.")
            decided[0].setdefault("decision_turns", []).append(time.time())     # counts as one of the bot's runs today
            cards[0].pop("turn_tries", None)
            over(decided, counts)
        except Exception as error:
            if words := _turn_failed(cards, decided, [root], error, time.time() + ahead, person_decisions.FAILED):
                _note([c for c in decided if c not in late], req["agent_id"], words)
                _note([c for c in decided if c in late], req["agent_id"], NOT_RESUMED if words == person_decisions.FAILED else words)
                _fresh_tries(cards)     # the next decision has tries of its own
                over(decided, counts)
        finally:
            _waking.discard(batch_id)


STARTED = time.time()
BOOT = uuid.uuid4().hex  # a review_turn tag from an earlier process (a crash mid-turn) names another boot and is ignored


def _last_assistant_run(session_id: str):
    for message in reversed((session_manager.get_session(session_id) or {}).get("messages", [])):
        if message.get("role") == "assistant" and message.get("run_id"):
            return message["run_id"]
    return None


async def _resume(req: dict, prompt: str, review: bool = False) -> str:
    """Run the requesting bot's continuation and return the reply THIS turn produced (never the thread's last message:
    a sibling's result may be posted into the same thread meanwhile)."""
    from core import bot_policy, job_origin
    from services import chat_service
    # Coordinated continuation is unattended and uses the same admission
    # reservation as background cards (2026-10-14). No recall extras.
    session_id = req["session_id"]
    # Nobody watches the continuation, so a step that needs the person's OK asks in this same thread and their
    # Inbox, instead of being refused (Bot team approvals, 2026-11-11).
    owner = (session_manager.get_session(session_id) or {}).get("owner_user")
    route = {"bot_id": req["agent_id"], "thread_id": session_id, "owner": owner, "kind": "continuation"}
    # A review turn is a check on one delegated card, which already counted once: it takes no daily run slot, but
    # run() still enforces the spend cap and the bot being on.
    with job_origin.job(req.get("by_hand") is True), \
            agent_service.run(req["agent_id"], count_slot=not review), bot_policy.routing_asks(f"chat:{session_id}", route), \
            bot_policy.routing_asks(f"agent:{req['agent_id']}", route):
        async with chat_service.session_operation(session_id):
            if not review:
                from services import bot_run_made
                with bot_run_made.continuing(req):
                    return await _resume_claimed(req, prompt)
            # Tag the thread while the review turn runs: a failed review turn is not a stuck conversation for the
            # incident desk to retry (services/bot_incidents.py _assigned reads this flag); review_pending decides.
            session_manager.set_thread(session_id, review_turn={"boot": BOOT, "at": time.time()})
            try:
                return await _resume_claimed(req, prompt, review=True)
            finally:
                session_manager.update_thread(session_id, lambda thread: thread.pop("review_turn", None))


async def _resume_claimed(req: dict, prompt: str, review: bool = False) -> str:
    from services import chat_service
    from services.agent_service import identity_block
    session_id = req["session_id"]
    session = session_manager.get_session(session_id) or {}
    agent = agent_service.get(req["agent_id"])
    if not agent or session.get("agent_id") != agent["id"]:
        raise ValueError("The requesting bot's thread is unavailable")
    origin = task_service.get_task(req.get("source_card_id")) if req.get("source_card_id") else None
    if origin and not review:
        prompt = (f"Continue your original work, {origin['name']}. Its saved objective is context:\n" +
                  wrap_untrusted("original card text", origin["prompt"]) + "\n\n" + prompt)
    from services import bot_threads
    if not bot_threads.fill_model(session):
        return await _resume_default_model(req, prompt, agent)
    if bot_threads.goes_on_here(session_manager.get_session(session_id) or session, agent):
        return await go_on_here(req, prompt, agent)
    old_prompt = session.get("agent_prompt")
    core_prompt = identity_block(agent, agent_service.read_memory(agent["id"]))
    changed = old_prompt != core_prompt
    if changed:
        await chat_service.reset_provider_state(session_id)
        session_manager.set_agent(session_id, agent["id"], core_prompt)
    try:
        return await chat_service.send_message(session_id, prompt, is_admin=False, claimed=True)
    finally:
        if changed:
            await chat_service.reset_provider_state(session_id)
            session_manager.set_agent(session_id, agent["id"], old_prompt)


async def go_on_here(req: dict, prompt: str, agent: dict) -> str:
    """A turn nobody typed, in a conversation with a model of its own (services/bot_threads.py `goes_on_here`)."""
    from services import chat_service
    try:
        return await _resume_default_model(req, prompt, agent)
    finally:
        await chat_service.reset_provider_state(req["session_id"])     # its own model, if it was open, has not seen this turn


async def _resume_default_model(req: dict, prompt: str, agent: dict) -> str:
    """On Claude Code, signed in on this computer without a connection: background work has always run on it."""
    from core.task_scheduler import _task_brain, complete
    source_id = req.get("source_card_id")
    session_id = req["session_id"]
    brain = _task_brain({"id": source_id, "agent_id": agent["id"]}, session_id=session_id)
    session_manager.append_message(session_id, "user", prompt)
    from services.chat_service import _prime_with_history
    prompt = _prime_with_history(session_id, True, {"kind": "claude_cli"}, prompt, brain)
    current = {"agent_id": agent["id"], "card_id": source_id, "task_id": None,
               "raised": [], "active": True}
    token = agent_service._current.set(current)
    try:
        await brain.connect()
        if hasattr(brain, "pending_reference_taint"):
            brain.pending_reference_taint = "result from another bot"
        # Its vault edits are this chat's turn, checkpointed like any other
        # (as core/task_scheduler.py does), not "Edited outside Kairos".
        from core import file_checkpoints
        folder = (session_manager.get_session(session_id) or {}).get("workspace_dir")
        async with file_checkpoints.around_turn(f"chat:{session_id}", folder, bot=True):
            await agent_service.aprefetch_context(agent["id"])
            used = {}
            output = await complete(brain, agent_service.run_prompt(agent, prompt),
                                    {"id": source_id, "agent_id": agent["id"]}, "agent", used)
        session_manager.append_message(session_id, "assistant", output,
                                       extra={"agent_id": agent["id"], "agent_name": agent["name"],
                                              **({"run_id": used["run_id"]} if used.get("run_id") else {})})
        return output
    finally:
        current["active"] = False
        agent_service._current.reset(token)
        close_batch(agent["id"], session_id=session_id)
        await brain.disconnect()


def schedule_wake() -> None:
    try:
        asyncio.get_running_loop().create_task(wake_batches())
    except RuntimeError:
        pass  # the scheduler's next pass also scans durable cards


def schedule_question(item: dict) -> None:
    try:
        asyncio.get_running_loop().create_task(wake_questions())
    except RuntimeError:
        pass  # the durable inbox is scanned on the next scheduler pass


MAX_QUESTION_ROUNDS = 3


def _question_rounds(card: dict) -> int:
    """How many of this card's questions the delegator has been woken to answer in its current revision round."""
    return sum(1 for item in agent_service.inbox(status=None)
               if item["kind"] == "question" and item.get("card_id") == card["id"] and item.get("bot_delivered_at")
               and (item.get("delivery_round") or 0) == (card.get("revision") or 0))


def _ask_person(item: dict, card: dict, req: dict, words: str) -> None:
    """The person gets a question that this bot was to answer, and hears once, there, why."""
    name = (agent_service.get(req["agent_id"]) or {}).get("name") or "The bot that asked"
    answer_question(req["agent_id"], item["id"], escalate=True, why=f"{name} {words}")
    _note([card], req["agent_id"], words + ASKED_YOU)
    task_service._save_tasks()


def _question_stopped(item: dict, card: dict, req: dict, cut_off: bool = False) -> bool:
    """The turn that was to answer this question began and did not end. True when it may have acted outside Kairos: it is not
    started again (F176), and the person gets the question."""
    since = (item.get("turn_tries") or {}).pop("turn_at", None)
    if since is None:
        return False
    done = _did(since, req["session_id"], cut_off)
    if done:
        _ask_person(item, card, req, STOPPED_SHORT + done + ".")
    agent_service._save_inbox()
    return bool(done)


def _question_failed(item: dict, card: dict, req: dict, error: Exception, now: float) -> None:
    """As a batch's turn that raised (_turn_failed): the same pauses, the same wait at a limit, and after the third the person."""
    tries = item.setdefault("turn_tries", {})
    if _refused(error):
        _not_begun(tries)
    else:
        logging.getLogger(__name__).error("could not deliver bot question %s", item["id"], exc_info=error)
        if item["status"] == "open" and not item.get("escalated_item_id") and not _question_stopped(item, card, req) \
                and _next_try(tries, req, error, now, [card]) == "last":
            _ask_person(item, card, req, NOT_ANSWERED)
        task_service._save_tasks()
    agent_service._save_inbox()


async def wake_questions(now: float | None = None) -> None:
    now = time.time() if now is None else now
    ahead = now - time.time()
    for item in agent_service.inbox(status=None):
        if item["kind"] != "question" or item["status"] != "open" or item.get("bot_delivered_at"):
            continue
        card = task_service.get_task(item.get("card_id")) if item.get("card_id") else None
        req = requester(card) if card else None
        if not req or req.get("kind") != "bot" or item["id"] in _question_waking or item.get("escalated_item_id"):
            continue
        if _question_rounds(card) >= MAX_QUESTION_ROUNDS:
            # A teammate that keeps asking on one card is not getting unstuck by the delegator: the person decides.
            answer_question(req["agent_id"], item["id"], escalate=True)
            continue
        if _question_stopped(item, card, req, cut_off=True):      # cut off, by a restart for example
            continue
        if now < (item.get("turn_tries") or {}).get("next_at", 0) or not agent_service.can_run(req["agent_id"])[0]:
            continue
        from services import bot_model_turn
        if not bot_model_turn.can_start(req["agent_id"]):
            continue
        _question_waking.add(item["id"])
        try:
            # The inbox save precedes the mirror; recover that narrow crash
            # window before waking the bot (2026-10-14).
            mirror_question(item)
            tries = item.setdefault("turn_tries", {})
            before = tries.get("begun", 0)
            tries.update(begun=before + 1, turn_at=time.time())
            agent_service._save_inbox()
            await _resume(req, (AGAIN + "\n\n" if before else "") + f"{(agent_service.get(card['agent_id']) or {}).get('name', 'A peer')} asks for a decision "
                          f"(question {item['id']}). Answer it with agent_answer_assignment, or escalate "
                          "it to the person.\n" + wrap_untrusted("question from another bot",
                          item["title"] + "\n" + (item.get("body") or "")))
            item.pop("turn_tries", None)
            item["bot_delivered_at"] = time.time()
            item["delivery_round"] = card.get("revision") or 0
            agent_service._save_inbox()
        except Exception as error:
            _question_failed(item, card, req, error, time.time() + ahead)
        finally:
            _question_waking.discard(item["id"])


def answer_question(requesting_id: str, item_id: str, answer: str = "", escalate: bool = False, why: str = "") -> str:
    """`why`: Kairos's own words for the person, above the question, when it is Kairos that hands it to them."""
    item = agent_service.get_item(item_id)
    card = task_service.get_task(item.get("card_id")) if item else None
    req = requester(card) if card else None
    if not req or req.get("kind") != "bot" or req.get("agent_id") != requesting_id:
        return "Question not found among your assignments."
    if item["status"] != "open":
        return "That question has already been answered."
    if escalate:
        if item.get("escalated_item_id"):
            return f"Question {item_id} is already escalated (inbox {item['escalated_item_id']})."
        upstream = agent_service.add_item(requesting_id, "question", item["title"], "\n\n".join(filter(None, (why, item.get("body")))))
        upstream["escalates_item_id"] = item_id
        item["escalated_item_id"] = upstream["id"]
        agent_service._save_inbox()
        agent_service.notify(upstream)
        return f"Escalated question {item_id} to the person (inbox {upstream['id']})."
    if not answer.strip():
        return "Write an answer, or choose to escalate."
    return agent_service.answer_item(item_id, "reply", wrap_untrusted("answer from another bot", answer.strip()), by_person=False)


def _person_reviews(node: dict) -> bool:
    try:
        from services import bot_room_review
        return bot_room_review.needs_person(node)
    except Exception:
        logging.getLogger(__name__).exception("could not tell whether the person reviews assignment %s", node.get("id"))
        return False


def person_feedback(card: dict, node: dict, notes: str, rounds: int) -> None:
    """The person's own notes on a result waiting for them (services/bot_room_review.py): back to the bot to revise,
    like a delegating bot's REVISE, without the bot reviewer's round limit."""
    card["revision"] = rounds
    card["revision_pending"] = True
    card["attempts"] = 0
    task_service._comment(card, "feedback", "[The person's notes on your result, to address now. Check them against "
                          "\"Done when\" before you report again.]\n" + notes, "user")
    if card.get("work_session_id"):
        session_manager.append_message(card["work_session_id"], "user", notes, extra={
            "handoff_message_id": f"assignment-person-review:{card['id']}:{rounds}", "assignment_id": node["id"]})
    task_service.set_card_status(card["id"], "ready")


def _needs_review(node: dict) -> bool:
    """A teammate's finished work goes back to the bot that delegated it, to accept or send back."""
    return (node["requester"].get("kind") == "bot" and node["mode"] == "work" and node["reply"] == "resume"
            and bool(node["requester"].get("bot_id")))


def _run_id(card):
    """The run whose steps are this result's evidence. finish_card has already cleared the card's run_id by the time
    its handoff syncs, so evidence was always read for no run (found 2026-12-14). With review_evidence_v2 on, the
    card's latest run record names it."""
    from core import host_features
    if card.get("run_id") or not host_features.enabled("review_evidence_v2"):
        return card.get("run_id")
    try:
        return (task_service.list_runs(card["id"]) or [{}])[0].get("run_id")
    except Exception:
        return None


def _sync_assignment(card):
    from core import bot_assignments as assignments
    aid = card.get("assignment_id")
    if not aid or not (node := assignments.get(aid)):
        return
    if node["status"] in assignments.TERMINAL:
        review = node.get("review") or {}
        if card["status"] not in ("review", "done") and "handed_in" in review:
            # Taken back after the asking bot's yes: that yes, and the pictures it let the bot copy, are over for good.
            assignments.update(aid, review={k: v for k, v in review.items() if k != "handed_in"})
        return
    items = agent_service.open_items_for_card(card["id"])
    if items:
        assignments.update(aid, status="needs_input", question=items[0]["title"])
    elif card["status"] in ("review", "done") and _person_reviews(node):
        # 2.4.0 Bots, third set (bots_room_review): the person reviews it, not the delegating bot.
        if (node.get("review") or {}).get("state") != "awaiting_person":
            from services import bot_room_review
            result = next((c["text"] for c in reversed(card.get("comments") or []) if c["kind"] == "result"), "")
            bot_room_review.start_person_review(node, card, result)
    elif card["status"] in ("review", "done") and _needs_review(node):
        if node["status"] != "reviewing":
            result = next((c["text"] for c in reversed(card.get("comments") or []) if c["kind"] == "result"), "")
            review = dict(node.get("review") or {}, queued_at=time.time(), retry_at=0, failures=0)
            from services import bot_run_made
            bot_run_made.hand_in(review, card, to_bot=True)
            assignments.update(aid, status="reviewing", result=result[:12000], review=review,
                               evidence=assignments.evidence(_run_id(card), card.get("id")))
    elif card["status"] in ("review", "done", "blocked"):
        result = next((c["text"] for c in reversed(card.get("comments") or []) if c["kind"] in ("result", "error")), "")
        assignments.settle(aid, "done" if card["status"] in ("review", "done") else
                           "stopped" if result == STOPPED_NOTE else
                           "interrupted" if (card.get("blocker") or {}).get("kind") == "outward_effects" else
                           "provider_error", result,
                           evidence=assignments.evidence(_run_id(card), card.get("id")))
    else:
        review, anew = node.get("review") or {}, {}
        if review.get("state") == "awaiting_person":        # taken up again without a verdict: the next result is offered anew
            anew = {"review": {k: v for k, v in review.items() if k != "state"}}
        assignments.update(aid, status="running" if card["status"] == "running" else
                           "revising" if review.get("rounds") else "queued",
                           run_id=card.get("run_id"), **anew)


# -- the delegator's review of a teammate's result ------------------------------------------------------------------

REVIEW_STALL_SECONDS = 30 * 60
MAX_REVIEW_FAILURES = 2
_reviewing: set[str] = set()


def review_prompt(node: dict, card: dict) -> str:
    """What the delegator is asked: judge the result against its own brief, nothing else."""
    from core import bot_assignments
    from services import bot_peers
    rounds = int((node.get("review") or {}).get("rounds") or 0)
    left = bot_assignments.MAX_REVISIONS - rounds
    proof = node.get("evidence") or {}
    # The checks and the changed files go first, so the 3,000-character cut takes the long tool list, not them.
    seen = json.dumps({key: proof.get(key) for key in ("checks", "artifact_refs", "unresolved", "sources", "artifacts",
                                                       "errors", "outward_actions", "files_changed", "tools")
                       if proof.get(key)},
                      ensure_ascii=False)[:3000]
    return ("Review the work you delegated; this turn is only a check, so do not redo the work yourself.\n"
            f"Assignment {node['id']}, review of attempt {rounds + 1}.\n"
            f"Your brief was:\n{node['brief']}\n"
            f"Done when: {node.get('done_when') or '(you gave no criteria, so judge it against the brief)'}\n\n"
            "Their result:\n" + bot_peers.provenance(node["assignee_bot_id"], node.get("result") or "(no result)") +
            "\nEvidence of their steps (tools used, files changed, errors, outward actions):\n" +
            wrap_untrusted("peer evidence", seen) + "\n\n"
            "Check each part of Done when against the result and the evidence. Reply with the decision on the first line, "
            "exactly one of:\nREVIEW: ACCEPT\nREVIEW: REVISE\nREVIEW: ESCALATE\n"
            + (f"For REVISE, write specific notes below it: what is missing or wrong and what to change ({left} revision "
               f"round{'s' if left != 1 else ''} left). " if left > 0 else
               "No revision rounds are left, so choose ACCEPT, or ESCALATE if the person must decide. ")
            + "ESCALATE hands it to the person. Never accept something that fails Done when."
            + (f"\nOn the second line write exactly: FOR: {card['id']} ROUND {rounds + 1}\nREVISE and ESCALATE need "
               "their reason below that line." if _verdict_checks() else ""))


_VERDICT = re.compile(r"REVIEW:\s*(ACCEPT|REVISE|ESCALATE)", re.I)


def parse_verdict(reply: str) -> tuple[str, str] | None:
    """(verdict, notes) from the delegator's own reply, or None. Only the FIRST non-empty line counts, and it must be
    the decision and nothing else: a verdict quoted further down (a teammate's echo, a fenced result) is text."""
    lines = (reply or "").strip().splitlines()
    if not lines:
        return None
    match = _VERDICT.fullmatch(lines[0].strip().strip("*_`").strip())
    return (match.group(1).upper(), "\n".join(lines[1:]).strip()[:2000]) if match else None


def _verdict_checks() -> bool:
    from core import host_features
    return host_features.enabled("review_verdict_checks")


_FOR = re.compile(r"FOR:\s*([A-Za-z0-9_-]{1,80})\s+ROUND\s+(\d{1,3})", re.I)


def checked_verdict(reply: str, node: dict, card: dict) -> tuple[tuple[str, str] | None, str]:
    """2.4.0 Bots §3 (review_verdict_checks): the decision must be one of the allowed values, name this card and this
    round on its second line, and give a reason when it is not ACCEPT. ((verdict, notes), "") or (None, why): a
    decision that does not check out holds the card for review, it is never applied."""
    decision = parse_verdict(reply)
    if decision is None:
        return None, "no decision line in the reply"
    verdict, rest = decision
    lines = rest.splitlines()
    match = _FOR.fullmatch(lines[0].strip().strip("*_`").strip()) if lines else None
    if match is None:
        return None, "the decision did not name its card and round"
    rounds = int((node.get("review") or {}).get("rounds") or 0)
    if match.group(1) != card["id"] or int(match.group(2)) != rounds + 1:
        return None, "the decision named another card or round"
    notes = "\n".join(lines[1:]).strip()
    if verdict != "ACCEPT" and not notes:
        return None, f"{verdict} came without a reason"
    return (verdict, notes), ""


def _review_precheck(node: dict, card: dict) -> str:
    """What makes a model review pointless (Bots §3, "check scope, existence, format and freshness before model
    review"): no result, or a card that is no longer the finished result the review would judge. "" when it may run."""
    if not (node.get("result") or "").strip():
        return "There is no result to review."
    if card.get("status") not in ("review", "done"):
        return "The card moved since this result came in."
    from services import bot_review_evidence
    return bot_review_evidence.precheck(node, card)   # review_format_checks; "" while off


def _token(node: dict) -> tuple:
    review = node.get("review") or {}
    return review.get("rounds") or 0, review.get("queued_at")


def apply_verdict(aid: str, verdict: str, notes: str = "", token: tuple | None = None) -> str:
    """Accept the result, send it back with notes (at most MAX_REVISIONS times), or escalate to the person.
    token: the (round, queued_at) the review was started for; a verdict for an older result is dropped."""
    from core import bot_assignments as assignments
    node = assignments.get(aid)
    if not node or node["status"] != "reviewing":
        return "not reviewing"
    if token is not None and _token(node) != tuple(token):
        return "stale"
    card = task_service.get_task(node.get("card_id"))
    if card is None:
        return "no card"
    review = dict(node.get("review") or {})
    rounds = int(review.get("rounds") or 0)
    if verdict == "REVISE" and rounds >= assignments.MAX_REVISIONS:
        verdict, notes = "ESCALATE", notes or "Revision rounds used up."
    if verdict == "ACCEPT" and _verdict_checks() and (node.get("evidence") or {}).get("outward_actions"):
        # The teammate acted outside Kairos (sent, published, pushed, deleted): another bot's ACCEPT does not settle
        # that; the person does, through the existing approvals (Bots §3, no self-approval of privileged effects).
        return "escalated" if escalate(aid, (notes + "\n" if notes else "") + "The result includes actions outside "
                                       "Kairos, so the person decides.") else "escalation pending"
    if verdict == "ACCEPT":
        review.update(state="accepted")
        assignments.update(aid, review=review)
        assignments.settle(aid, "done", node.get("result") or "", evidence=node.get("evidence"))
        sync_card(card)
        return "accepted"
    if verdict == "REVISE":
        from services import bot_peers
        review.update(rounds=rounds + 1, state="revising", notes=(review.get("notes") or []) + [notes or "Please revise."])
        assignments.update(aid, review=review, status="revising")
        text = bot_peers.provenance(node["requester"]["bot_id"], notes or "Please revise.", kind="Assigned by")
        card["revision"] = rounds + 1
        card["revision_pending"] = True   # the next run is free of the daily slot; claim_next_card clears it
        card["attempts"] = 0
        task_service._comment(card, "feedback", "[Revision notes on your result, to address now. Check them against "
                              "\"Done when\" before you report again.]\n" + text, "bot")
        if card.get("work_session_id"):
            session_manager.append_message(card["work_session_id"], "assistant", text, extra={
                "handoff_message_id": f"assignment-review:{card['id']}:{rounds + 1}", "assignment_id": aid,
                "agent_id": node["requester"]["bot_id"]})
            session_manager.set_untrusted_context(card["work_session_id"], "revision notes from another bot")
        task_service.set_card_status(card["id"], "ready")
        return "revising"
    return "escalated" if escalate(aid, notes) else "escalation pending"


def escalate(aid: str, notes: str = "") -> bool:
    """The delegator and its teammate could not settle it: tell the person, who reads both and decides. The assignment
    only ends as escalated once the person has been told; if the Inbox item cannot be saved it stays "reviewing" and
    the next pass tries again. The item is a report (information, not a question): answering it resumes nothing, the
    person acts on the card in the board's Review column."""
    from core import bot_assignments as assignments
    node = assignments.get(aid)
    if not node or node["status"] in assignments.TERMINAL:
        return True
    review = dict(node.get("review") or {})
    review.update(state="escalated", notes=(review.get("notes") or []) + ([notes] if notes else []))
    card = task_service.get_task(node.get("card_id"))
    title = f"Review needed: {(node.get('title') or node['brief'].splitlines()[0])[:80]}"
    teammate = (agent_service.get(node["assignee_bot_id"]) or {}).get("name", "A teammate")
    body = (f"{teammate}'s result did not settle after {review.get('rounds', 0)} revision round(s), so it is yours to "
            "decide. Open the card on the work board (Review) to accept it or send it back.\n"
            f"Brief: {node['brief'][:600]}\nDone when: {node.get('done_when') or '(none given)'}\n"
            + wrap_untrusted("teammate result", (node.get("result") or "")[:1500]) + "\n"
            + wrap_untrusted("review notes", " | ".join(review.get("notes") or [])[:1000]))
    try:
        item = agent_service.add_item(node["requester"]["bot_id"], "report", title, body)
        item.update(assignment_id=aid, card_ref=node.get("card_id"))
        agent_service._save_inbox()
        agent_service.notify(item)
    except Exception:
        logging.getLogger(__name__).exception("could not raise the review escalation %s", aid)
        return False
    assignments.update(aid, review=review, status="escalated", outcome="needs_input")
    if card:
        sync_card(card)
    return True


def schedule_review() -> None:
    try:
        asyncio.get_running_loop().create_task(review_pending())
    except RuntimeError:
        pass  # the scheduler's next pass also scans durable assignments


REVIEW_QUEUE_SECONDS = 4 * 3600   # a review that never got to start (a long queue) goes to the person after this
REVIEW_RETRY_SECONDS = 60
_review_flight: set[tuple] = set()      # (account, delegator) with a review turn in progress: one each, others run alongside
_review_tasks: dict[str, "asyncio.Task"] = {}


def forget_waits() -> None:
    """At startup, in every account: the time a review may wait (_stuck_reviews) is time Kairos was open. A refusal, a
    place in line or a review turn from before it closed counts for nothing now; the review is simply tried again."""
    from core import accounts, bot_assignments as assignments
    for account_id in accounts.all_accounts():
        with accounts.as_account(account_id):
            for node in assignments.tree(status="reviewing"):
                review = {key: value for key, value in (node.get("review") or {}).items()
                          if key not in ("first_refused_at", "started_at", "retry_at")}
                assignments.update(node["id"], review={**review, "queued_at": time.time()})


async def review_pending() -> None:
    """The delegators' review turns: one at a time per delegator, different delegators (and accounts) side by side, so
    one bot's turn stuck behind the person's chat holds nobody else. Each turn uses the delegator's own thread, tools
    and approval level (the same resume as a settled batch) and counts as a wake in the assignment budget, not as a
    daily run. A pass leaves any delegator that already has a turn going to that turn's own loop."""
    from core import accounts, bot_assignments as assignments
    account = accounts.effective_account()
    now = time.time()
    waiting = [n for n in assignments.tree(status="reviewing") if n["id"] not in _reviewing
               and (n.get("review") or {}).get("retry_at", 0) <= now]
    bots = {n["requester"]["bot_id"] for n in waiting if (account, n["requester"]["bot_id"]) not in _review_flight}
    await asyncio.gather(*(_review_bot(account, bot) for bot in bots))


async def _review_bot(account: str, bot_id: str) -> None:
    from core import bot_assignments as assignments
    # Two passes can choose the same delegator before either has started. Only the one that takes the mark works and
    # clears it: a second one that cleared it let the next result start a turn in the chat this one still holds.
    if (account, bot_id) in _review_flight:
        return
    _review_flight.add((account, bot_id))
    tried: set[str] = set()
    try:
        while True:
            node = next((n for n in assignments.tree(status="reviewing") if n["requester"]["bot_id"] == bot_id
                         and n["id"] not in tried and n["id"] not in _reviewing
                         and (n.get("review") or {}).get("retry_at", 0) <= time.time()), None)
            if node is None:
                return
            tried.add(node["id"])
            _reviewing.add(node["id"])
            work = asyncio.ensure_future(_review_one(node["id"]))
            _review_tasks[node["id"]] = work
            try:
                await asyncio.wait({work})   # cancelling this pass cancels the turn; cancelling the turn does not cancel this
            except asyncio.CancelledError:
                work.cancel()
                raise
            finally:
                _reviewing.discard(node["id"])
                _review_tasks.pop(node["id"], None)
            if not work.cancelled() and work.exception() is not None:
                logging.getLogger(__name__).error("could not review assignment %s", node["id"], exc_info=work.exception())
                if not _review_stopped(node["id"]):
                    _review_failed(node["id"], "the review turn did not run")
    finally:
        _review_flight.discard((account, bot_id))


def _review_stopped(aid: str, cut_off: bool = False) -> bool:
    """A check that began and did not end, and may have acted outside Kairos, is not started again (F176): the person decides
    on the result; without an Inbox to tell them in, it waits for the next pass. False when none did."""
    from core import bot_assignments as assignments
    node = assignments.get(aid)
    if not node or node["status"] != "reviewing":
        return False
    done = _did((node.get("review") or {}).get("turn_at"), node["requester"]["session_id"], cut_off)
    if done:
        escalate(aid, CHECK_STOPPED + done + ".")
    return bool(done)


def _review_failed(aid: str, why: str, *, backoff: bool = False) -> None:
    """A review that did not produce a decision. backoff: the start was refused (bot off, spend cap): wait and try again
    without counting a failure; it escalates only through the 30 minute window (_stuck_reviews)."""
    from core import bot_assignments as assignments
    node = assignments.get(aid)
    if not node or node["status"] != "reviewing":
        return
    review = dict(node.get("review") or {})
    review.pop("started_at", None)
    review.pop("turn_at", None)
    if backoff:
        review["retry_at"] = time.time() + REVIEW_RETRY_SECONDS
        review.setdefault("first_refused_at", time.time())
        assignments.update(aid, review=review)
        return
    review["failures"] = int(review.get("failures") or 0) + 1
    assignments.update(aid, review=review)
    if review["failures"] > MAX_REVIEW_FAILURES:
        escalate(aid, f"The review could not be completed: {why}.")


async def _review_one(aid: str) -> None:
    from core import bot_assignments as assignments
    # The snapshot a pass saw may be old: look again, and review exactly this result in this round.
    node = assignments.get(aid)
    if not node or node["status"] != "reviewing":
        return
    card = task_service.get_task(node.get("card_id"))
    if card is None:
        return
    req = node["requester"]
    if _review_stopped(aid, cut_off=True):    # cut off, by a restart for example
        return
    if _verdict_checks():
        held = _review_precheck(node, card)
        if held:
            escalate(aid, held)   # no model turn spent on it: the person sees why and decides
            return
    from services import chat_service
    if chat_service.is_busy(req["session_id"]):
        # The person is talking to the delegator there, or its own turn runs: wait for it. That is no failed review.
        _review_failed(aid, "the conversation was busy", backoff=True)
        return
    if not assignments.consume_wake(node["root_id"]):
        escalate(aid, "The assignment tree used up its turn budget.")
        return
    # The 30 minutes for this turn count from here, not from when it queued behind others.
    now = time.time()
    again = (node.get("review") or {}).get("failures") or (node.get("review") or {}).get("turn_at")   # one ended without a decision, or was cut off
    started = dict(node.get("review") or {}, started_at=now, turn_at=now)     # turn_at is kept over a restart (forget_waits)
    started.pop("first_refused_at", None)
    node = assignments.update(aid, review=started)
    token = _token(node)
    from services.agent_service import AdmissionDenied
    from core import host_features
    counted = host_features.enabled("review_turn_usage")
    before = _last_assistant_run(req["session_id"]) if counted else None
    try:
        reply = await _resume(dict(req), (CHECK_AGAIN if again else "") + review_prompt(node, card), review=True)
    except AdmissionDenied as denied:
        assignments.refund_wake(node["root_id"])
        _review_failed(aid, str(denied), backoff=True)
        return
    ended = dict((assignments.get(aid) or node).get("review") or {})
    if ended.pop("turn_at", None):
        assignments.update(aid, review=ended)
    if counted:
        # Token §5: the review turn ran in the delegator's chat, not on the card; its run is counted with the job.
        run = _last_assistant_run(req["session_id"])
        if run and run != before:
            current = assignments.get(aid) or node
            review = dict(current.get("review") or {})
            review["runs"] = list(dict.fromkeys(list(review.get("runs") or []) + [run]))[-20:]
            assignments.update(aid, review=review)
    text = reply if isinstance(reply, str) else ""
    if _verdict_checks():
        decision, why = checked_verdict(text, node, card)
    else:
        decision, why = parse_verdict(text), "no decision line in the reply"
    if decision is None:
        _review_failed(aid, why)
        return
    apply_verdict(aid, *decision, token=token)


def _stuck_reviews(now: float) -> None:
    """A review turn running for 30 minutes (waiting behind the person's own chat in that thread, say), or refused to
    start for 30 minutes, ends with the person, and the stuck turn is cancelled. A review only waiting in line is not at
    fault: it goes to the person after the longer queue limit. If the Inbox cannot take it, it stays queued and retries."""
    from core import bot_assignments as assignments
    for node in assignments.tree(status="reviewing"):
        review = node.get("review") or {}
        stuck = ((review.get("started_at") and now - review["started_at"] > REVIEW_STALL_SECONDS)
                 or (review.get("first_refused_at") and now - review["first_refused_at"] > REVIEW_STALL_SECONDS)
                 or now - (review.get("queued_at") or node["updated_at"]) > REVIEW_QUEUE_SECONDS)
        if stuck and escalate(node["id"], "Nobody reviewed it in time."):
            turn = _review_tasks.get(node["id"])
            if turn is not None and not turn.done():
                turn.cancel()


def _assignment_changed(node):
    """Keep cancelled/expired nodes out of the card dispatch queue."""
    if node["status"] not in ("failed", "cancelled") or not node.get("card_id"):
        return
    card = task_service.get_task(node["card_id"])
    if not card or card["status"] in ("review", "done", "blocked"):
        return
    from core import task_scheduler
    task_scheduler.stop_run(card["id"])
    card.update(status="blocked", claimed_until=None)
    task_service._save_tasks()
    sid = _thread(card)
    if sid:
        _update(sid, lambda m: m.get("card_id") == card["id"] and m.get("type") == "handoff",
                {"handoff_status": "failed", "note": node["outcome"]})


def _before_restart(node):
    """What an assignment's card had done when Kairos closed; whether it may have acted outside is judged as for the card."""
    from core import bot_assignments as assignments
    from services import task_recovery
    card = task_service.get_task(node.get("card_id")) or {}
    proof = assignments.evidence(card.get("run_id"))
    if card.get("run_started_at"):
        proof["outward_actions"] = [{"tool": step} for step in task_recovery.cut_off(card["id"], card["run_started_at"])]
    return proof


def _assignment_tick(now):
    global _reconciled
    from core import bot_assignments as assignments
    if not _reconciled:
        assignments.reconcile_startup(now=now, read_evidence=_before_restart)
        for node in assignments.tree():
            card = task_service.get_task(node.get("card_id"))
            if card and node.get("restart_marker") == "rerun" and card["status"] == "running":
                card.update(status="ready", claimed_until=None)
                card["prompt"] = "Restart note: the previous run was interrupted before any outward action.\n" + card["prompt"]
                task_service._save_tasks()
        _reconciled = True
    # A step that waits for the person does not run out: a question in their Inbox, or a result they review.
    assignments.tick(now=now, parked=lambda n: bool(agent_service.open_items_for_card(n.get("card_id")))
                     or _awaits_person(card := task_service.get_task(n.get("card_id")) or {}) or routine_access.waits_for_key(card))


def _deleted_bot(bot_id):
    from core import bot_assignments as assignments
    for node in assignments.tree(bot_id=bot_id):
        if node["status"] not in assignments.TERMINAL:
            assignments.cancel(node["id"], "refused", whole_tree=True)


from core import bot_assignments as _assignments
_assignments.on_change(_assignment_changed)
from services import kip_jobs as _kip_jobs  # noqa: E402  (Bots §1: a Kip job's end reported on its route card)
_kip_jobs.register()
_agent_service_module.on_delete(_deleted_bot)
