"""Join the daily sync cycle while the tab is on."""
from core import tab_api
from .service import school_service

api = tab_api.for_tab(__package__)


async def start():
    api.register_sync("School (Canvas)", school_service.sync)


# Words of a question that name no assignment. Leaving one out only finds more, never less.
ASKING = frozenset("a about all an and any anything are assignment assignments at classes courses did do does done due finished for have "
                   "homework how i in is it list many me my next of on open or overdue s school show tell that the there this to today "
                   "tomorrow turned we week what when which with".split())


def look(user, query):
    """Open work by default; a name also finds finished work. "Overdue" and "this week" in the question count as dates."""
    import re
    from datetime import datetime, timedelta, timezone

    asked = re.findall(r"\w+", str(query or "").casefold())
    names = [w for w in asked if w not in ASKING]
    late_only, week_only = "overdue" in asked, "week" in asked and "next" not in asked
    now = datetime.now(timezone.utc)
    cutoff = now + timedelta(days=7)
    overdue = soon = 0
    fits = []
    for a in school_service.list_assignments(include_completed=bool(names)):
        try:
            due = datetime.fromisoformat(a["due"]).astimezone(timezone.utc) if a.get("due") else None
        except ValueError:
            due = None
        late = due is not None and not a.get("completed") and due < now
        upcoming = due is not None and not a.get("completed") and now <= due <= cutoff
        overdue += late
        soon += upcoming
        if (late_only or week_only) and not (late_only and late or week_only and upcoming):
            continue
        text = f"{a['id']} {a.get('title') or ''} {a['course']}".casefold()
        if not all(w in text for w in names):
            continue
        fits.append(a)

    settings = school_service.get_settings()

    def public_text(value):
        for address in (settings["ics_url"], settings["canvas_base_url"]):
            if address:
                value = value.replace(address, "[link]")
        return value

    courses = [{**c, "name": public_text(c["name"])} for c in school_service.list_courses()]
    rows = [{"id": a["id"], "title": public_text(a.get("title") or ""), "course": public_text(a["course"]),
             "due": a.get("due"), "done": bool(a.get("completed")), "has_draft": bool(school_service.get_draft(a["id"]))}
            for a in fits[:20]]
    if len(rows) == 1:
        rows[0]["description"] = public_text(fits[0].get("description") or "")[:2000]
    return {"courses": courses, "assignments": rows, "total": len(fits),
            "overdue": overdue, "due_within_7_days": soon}


def changes(user):
    return [{"name": "mark_done", "what": "Tick an assignment off, or open it again", "kind": "change", "takes": {"id": "its id from look", "done": "true or false"}}]


def change(user, name, args):
    if name != "mark_done" or not isinstance(args.get("done", True), bool):
        return None
    done = args.get("done", True)
    try:
        school_service.set_completed(str(args.get("id") or ""), done)
    except KeyError:
        return "Not changed: there is no assignment with that ID."
    return "Ticked the assignment off." if done else "Opened the assignment again."
