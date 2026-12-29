"""Passive capture, background scans and owned calendar/Home summaries."""
from datetime import datetime
from zoneinfo import ZoneInfo
from core import tab_api
from . import scanner, completion, daily
from .service import crm_service

api = tab_api.for_tab(__package__)


async def start():
    scanner.start()
    completion.start()
    daily.start()


async def stop():
    await scanner.stop()
    await completion.stop()
    await daily.stop()


def on_message(source, message):
    scanner.capture_connector(source["kind"], source["connection_id"], message)


async def on_chat_turn(user, turn):
    completion.capture(user, turn)


async def on_task_run(user, turn):
    completion.capture(user, turn)


def calendar_items(user, start, end):
    return crm_service.calendar_events(user, start, end)


def task_items(user, query):
    from .service import key
    words = key(query).split()
    tasks = [t for t in crm_service.tasks(user) if t["status"] not in ("done", "dismissed")
             and all(w in key(" ".join(str(t.get(k) or "") for k in ("title", "notes", "contact", "project"))) for w in words)]
    tasks.sort(key=lambda t: (t.get("due_date") or "9999", t["created_at"]))
    return [{k: t.get(k) for k in ("id", "title", "status", "priority", "due_date", "contact", "project")} for t in tasks[:20]]


def task_context(user, task_id):
    from .work import _facts, _sources
    try:
        task = crm_service.task(user, task_id)
    except KeyError:
        return None
    return f"Kairos CRM task ID: {task['id']}\n" + _facts(task) + "\n\n" + _sources(user, task)


def complete_task(user, task_id, receipt):
    try:
        task = crm_service.task(user, task_id)
        outcome = crm_service.agent_complete(user, task_id, receipt)
    except KeyError:
        return None
    if outcome == "done":
        return f"Marked CRM task done: {task['title']} (ID {task_id}). It keeps your summary and a Reopen option."
    if outcome == "already_done":
        return f"CRM task was already done: {task['title']} (ID {task_id})."
    return f"CRM task not changed: {task['title']} is {outcome}. Only open tasks can be marked done."


# Words of a question that name no follow-up. Leaving one out only finds more, never less.
ASKING = frozenset("a about all an and any anything are at by details do does due follow followup followups for from give have how i in "
                   "is it later list many me my next of on open or overdue s show status task tasks tell than that the there this to today "
                   "tomorrow up ups we week what when which who with".split())


def look(user, query):
    """Open follow-ups, soonest first, with notes for a single match. "Overdue" and "this week" in the question count as dates."""
    from .service import key
    tasks = [t for t in crm_service.tasks(user) if t["status"] not in ("done", "dismissed")]
    asked = key(query).split()
    names = [w for w in asked if w not in ASKING]
    late_only, week_only = "overdue" in asked, "week" in asked and "next" not in asked
    now = datetime.now().astimezone()
    overdue = soon = 0
    matches = []
    for task in tasks:
        due = task.get("due_date")
        when = datetime.fromisoformat(due.replace("Z", "+00:00")).astimezone() if due else None
        late = when is not None and (when.date() < now.date() if len(due) == 10 else when < now)
        week = when is not None and not late and (when.date() - now.date()).days <= 7
        overdue += late
        soon += week
        if (late_only or week_only) and not (late_only and late or week_only and week):
            continue
        text = key(" ".join(task.get(k) or "" for k in ("id", "title", "notes", "contact", "project")))
        if not all(w in text for w in names):
            continue
        matches.append((when, task))
    matches.sort(key=lambda pair: (pair[0] is None, pair[0], pair[1]["created_at"]))
    fields = ("id", "title", "contact", "project", "status", "priority", "due_date")
    rows = [{k: task.get(k) for k in fields} for _, task in matches[:20]]
    if len(rows) == 1:
        rows[0]["notes"] = matches[0][1].get("notes") or ""
    return {"open": len(tasks), "to_review": sum(t["status"] == "needs_review" for t in tasks),
            "overdue": overdue, "due_within_7_days": soon, "total": len(matches), "follow_ups": rows}


def changes(user):
    """What a chat may do here. A follow-up is closed with complete_tab_task, and can be reopened on the page."""
    fields = {"title": "what to do", "contact": "a person", "project": "a project", "due_date": "YYYY-MM-DD", "priority": "low, normal, high or urgent",
              "notes": "more words"}
    return [{"name": "add_follow_up", "what": "Add a follow-up", "kind": "add", "takes": fields},
            {"name": "change_follow_up", "what": "Change an open follow-up", "kind": "change", "takes": {"id": "its id from look", **fields}}]


def change(user, name, args):
    fields = {k: str(v)[:4000] for k, v in args.items() if k in ("title", "contact", "project", "due_date", "priority", "notes") and v is not None}
    try:
        if name == "add_follow_up":
            task = crm_service.create_task(user, fields)
            return f"Added the follow-up {task['title']} (ID {task['id']})."
        if name == "change_follow_up" and fields:
            task = crm_service.update_task(user, str(args.get("id") or ""), fields)
            return f"Changed the follow-up {task['title']} (ID {task['id']})."
    except KeyError:
        return "Not changed: there is no follow-up with that ID."
    except ValueError as problem:
        return f"Not changed: {problem}."
    return None


def home_cards(user):
    zone = ZoneInfo(crm_service.settings(user)["timezone"])
    now = datetime.now(zone)
    tasks = [t for t in crm_service.tasks(user) if t["status"] not in ("done", "dismissed")]

    def deadline(task):
        due = task.get("due_date")
        if not due:
            return None
        return datetime.fromisoformat(due).replace(tzinfo=zone) if len(due) == 10 else datetime.fromisoformat(due.replace("Z", "+00:00")).astimezone(zone)

    def overdue(task):
        due = deadline(task)
        return bool(due and (due.date() < now.date() if len(task["due_date"]) == 10 else due < now))

    tasks.sort(key=lambda t: (not overdue(t), deadline(t) or datetime.max.replace(tzinfo=zone), t["id"]))
    rows = []
    for task in tasks[:5]:
        due = deadline(task)
        late, today = overdue(task), bool(due and due.date() == now.date())
        review = task["status"] == "needs_review" or bool(task.get("proposal"))
        when = ("Today" if today else due.strftime("%b %d, %Y")) if due else "No due date"
        source = task.get("contact") or next((e.get("label") for e in task.get("evidence", []) if e.get("label")), "")
        badge = "Overdue" if late else "Today" if today else "Review" if review else ""
        rows.append({"title": task["title"][:80], "meta": " · ".join(filter(None, (when, source)))[:80],
                     "badge": badge, "tone": "danger" if late else "warn" if today or review else "default"})
    return [{"id": "follow-ups", "title": "Follow-ups", "kind": "list", "rows": rows,
             "empty_text": "No open follow-ups."},
            {"id": "open-count", "title": "Open follow-ups", "kind": "stat", "value": len(tasks),
             "label": "open", "detail": f"{sum(overdue(t) for t in tasks)} overdue",
             # Every open task due today, not just the five rows above (Home's chip row).
             "due_today": sum(1 for t in tasks if deadline(t) and deadline(t).date() == now.date())}]
