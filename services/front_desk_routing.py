"""Read adapters and typed routing over Kairos's existing handoff runtime."""
import json
import re

from core.untrusted import wrap_untrusted


def roster():
    from services.agent_service import agent_service
    return [{"id": a["id"], "name": a["name"], "role": a.get("role", ""), "blurb": a.get("blurb", ""),
             "status": _status(a)}
            for a in agent_service.list_agents() if not a.get("hidden")]


def _status(agent):
    from services import chat_live, agent_handoff
    from services.agent_service import agent_service
    from services.task_service import task_service
    if not agent.get("enabled", True):
        return "off"
    tasks = [t for t in task_service.list_tasks() if t.get("agent_id") == agent["id"]]
    if chat_live.agent_activity(agent["id"]) or any(t.get("status") == "running" or t.get("run_started_at") for t in tasks):
        return "working"
    if agent_handoff.person_inbox(agent["id"]) or any(t.get("status") == "review" for t in tasks):
        return "needs_you"
    return "idle" if agent_service.can_run(agent["id"])[0] else "capped"


def exact_bot(name):
    matches = [a for a in roster() if a["name"] == name]
    if len(matches) != 1:
        raise ValueError("Name one visible bot exactly as it appears in the roster")
    from services import front_desk
    if matches[0]["id"] == front_desk.bot_id():
        raise ValueError("Choose another bot")
    return matches[0]


def wrapped(label, value, ctx):
    if ctx.turn_taint is not None:
        ctx.turn_taint.mark(label)
    return wrap_untrusted(label, json.dumps(value, ensure_ascii=False))


def owner(ctx):
    from core.session_manager import session_manager
    from core.task_scope import current_owner
    from services.bot_attention import legacy_owner
    if ctx.session_id:
        session = session_manager.get_session(ctx.session_id)
        if not session or session.get("agent_id") != ctx.agent_id:
            raise ValueError("Front desk conversation not found")
        result = session.get("owner_user") or legacy_owner()
    else:
        result = current_owner(agent_id=ctx.agent_id)
    if not result:
        raise ValueError("The run has no trusted owner")
    return result


FIND_CHAT_LIMIT = 10


def _words(text) -> list:
    """Lower-case words, so "budget review" finds "Review of the Q3 budget"."""
    return [w for w in re.split(r"[^\w]+", str(text or "").casefold()) if w]


def find_chat(query, ctx):
    """This person's conversations whose title, or else whose first message, holds every word of the query; newest
    first, at most FIND_CHAT_LIMIT. A chat that names no owner (made before accounts, or through a channel) counts as
    the default account's (core/auth.owner_or_default), never anyone else's (2.3.2 field report)."""
    from core import session_manager_store
    from core.accounts import names_of, same_person
    from core.auth import owner_or_default
    from core.session_manager import session_manager
    from core.bot_message_tree import ancestry
    from services import kip_full_access
    trusted_owner = owner(ctx)
    words = _words(query)
    # Kip with full access (services/kip_full_access.py, on unless the owner turned it off) also finds a chat by
    # anything said in it, after the title and first-message matches.
    full = kip_full_access.enabled()
    # None would mean all owners to list_sessions. Never pass it here.
    headers = {h["id"]: h for name in names_of(trusted_owner)
               for h in session_manager.list_sessions(include_agents=True, owner_user=name, archived=None)}
    if owner_or_default(None) == trusted_owner:
        # Chats with no owner are the default account's: the full list, each checked against its own record below.
        for header in session_manager.list_sessions(include_agents=True, owner_user=None, archived=None):
            headers.setdefault(header["id"], header)
    ordered = sorted(headers.values(), key=lambda h: h.get("updated_at") or 0, reverse=True)
    if not words:
        return wrapped("conversation search", [], ctx)
    by_title = [h for h in ordered if all(w in _words(h.get("title")) for w in words)]
    titled = {h["id"] for h in by_title}
    rest = [h for h in ordered if h["id"] not in titled]
    firsts = session_manager_store.first_user_messages([h["id"] for h in rest])
    by_first = [h for h in rest if all(w in _words(firsts.get(h["id"])) for w in words)]
    hits = []
    by_content = []
    if full:
        matched = titled | {h["id"] for h in by_first}
        by_content = [h for h in ordered if h["id"] not in matched]
    for header in by_title + by_first + by_content:
        session = session_manager.get_session(header["id"])
        if not session or not same_person(owner_or_default(session.get("owner_user")), trusted_owner):
            continue
        messages = ancestry(session) if session.get("agent_id") else session.get("messages", [])
        if header in by_content and not all(w in _words(" ".join(str(m.get("content") or "") for m in messages
                                                                     if m.get("role") in ("user", "assistant")))
                                             for w in words):
            continue
        preview = next((" ".join(str(m.get("content") or "").split())[:120] for m in reversed(messages)
                        if m.get("role") in ("user", "assistant") and m.get("content")), "")
        hits.append({"id": header["id"], "title": header.get("title", ""),
                     "updated_at": header.get("updated_at"), "preview": preview})
        if len(hits) == FIND_CHAT_LIMIT:
            break
    return wrapped("conversation search", hits, ctx)


def projects():
    from services.forge_projects import forge_projects
    return [{"id": p["id"], "name": p["name"]} for p in forge_projects.list()]


def forge_propose(project, task, session_id):
    from services.front_desk_cards import post_card
    matches = [p for p in projects() if project in (p["id"], p["name"])]
    if len(matches) != 1:
        raise ValueError("Choose one existing Forge project")
    chosen = matches[0]
    # No import of forge_sessions: only the person's Start button can create a run.
    return post_card(session_id, "forge", {"project_id": chosen["id"], "project_name": chosen["name"], "task": task})


def route(bot, task, constraints, good_answer, ctx):
    from services import agent_handoff, front_desk
    from services.front_desk_cards import post_card
    from services.task_service import task_service
    from services import kip_jobs, kip_plans
    target = exact_bot(bot)
    front_desk.sync_peers()
    work = compose_task(task, constraints, good_answer)
    plan_id = kip_plans.plan_id_for(ctx) if kip_plans.enabled() else None
    if plan_id:
        # Kip §4: the step is written down before anything is handed on; the same step asked again is not.
        step, fresh = kip_plans.begin(plan_id, ctx.session_id, target["id"], work)
        if not fresh:
            if step.get("state") == "cancelled":
                return "Not handed on: this plan was cancelled."
            return (f"Already handed to {target['name']} in this plan (card {step.get('card_id') or 'being made'}). "
                    "Do not hand it on again.")
    try:
        typed = agent_handoff.assign_typed(ctx.agent_id, target["name"], work, session_id=ctx.session_id,
                                           run_id=ctx.assignment_run_id, source_card_id=ctx.source_card_id)
    except BaseException:
        if plan_id:   # it broke before it answered: the step may be asked again, never "already handed on"
            kip_plans.finish(plan_id, target["id"], {"outcome": "refused"})
        raise
    if plan_id and kip_plans.finish(plan_id, target["id"], typed).get("stopped"):
        return "Not handed on: this plan was cancelled."
    result = typed["text"]
    if typed["outcome"] == "refused":
        return solo_offer(result, target, typed, plan_id, work, ctx)
    # The card the handoff actually made or found (its typed result), never a model-chosen or text-parsed id.
    card = task_service.get_task(typed["card_id"]) if typed["card_id"] else None
    if card:
        data = {"bot_id": target["id"], "bot_name": target["name"], "card_id": card["id"]}
        key = f"fd:route:{card['id']}"
        if kip_jobs.enabled() and typed.get("root_id"):
            # Bots §1: one correlation id, the job's root assignment, back to Kip.
            data.update(assignment_id=typed["assignment_id"], correlation_id=typed["root_id"])
            kip_jobs.remember(typed["root_id"], typed["assignment_id"], card["id"], ctx.session_id, key)
        post_card(ctx.session_id, "route", data, key=key)
    return result


def solo_offer(refusal, target, typed, plan_id, work, ctx):
    """Delegation is unavailable (the bot is off, capped or refused the work): with host feature `kip_solo`, Kip is
    offered to do the work himself in this same turn. Nothing widens: his own tools, his own switches and the one
    permission gate decide every step exactly as for any other work of his, and a tainted turn still asks. The offer is
    recorded on the plan so the same step is not offered twice."""
    from core import host_features
    if not host_features.enabled("kip_solo"):
        return refusal
    from services import kip_plans
    if plan_id:
        step, fresh = kip_plans.mark_solo(plan_id, target["id"], work)
        if not fresh:
            return refusal + " You already offered to do this yourself in this plan: do not offer it again."
    return (f"{refusal}\nDelegation is not available, so you can do this yourself now, with your own tools and the same "
            "permissions: nothing you could not do already is allowed, and every step still asks the one gate. Tell the "
            f"person you are doing it yourself instead of through {target['name']}.")


def compose_task(task, constraints="", good_answer=""):
    return task + (f"\n\nConstraints:\n{constraints}" if constraints else "") + (
        f"\n\nA good answer:\n{good_answer}" if good_answer else "")
