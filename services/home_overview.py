"""What the New chat cards read for Notes, Library, Mail and Automations, in one cheap local read
(no network, no model). Each key is present only when its source has data: a missing key means
"show no card". Outside text (mail senders, subjects, note text) is returned as plain data and drawn
with textContent."""
from datetime import date, datetime, time as day_time, timedelta

from services.home_glance import _local_day

ITEMS = 3


def _since_week_start():
    """The start of this week, Sunday to Saturday (David, 2026-11-17)."""
    today = date.today()
    return datetime.combine(today - timedelta(days=(today.weekday() + 1) % 7), day_time.min).timestamp()


def _notes(today):
    from services.notes_service import notes_service
    open_notes = [n for n in notes_service.list_notes() if not n.get("completed")]
    if not open_notes:
        return None
    dated = []
    for note in open_notes:
        day = _local_day(note["due_date"]) if note.get("due_date") else None
        if day is not None and day <= today:
            dated.append((day, note))
    dated.sort(key=lambda pair: (pair[0], pair[1].get("created_at") or 0))
    overdue = sum(1 for day, _ in dated if day < today)
    return {"open": len(open_notes), "overdue": overdue, "due_today": len(dated) - overdue,
            "items": [{"id": n["id"], "title": str(n.get("text") or "")[:80],
                       "tone": "danger" if day < today else "warn"} for day, n in dated[:ITEMS]]}


def _library(since):
    from services import documents_service
    docs = documents_service.list_documents()
    if not docs:
        return None
    fresh = [d for d in docs if (d.get("created_at") or 0) >= since]
    return {"total": len(docs), "new_week": len(fresh),
            "items": [{"id": d["id"], "title": str(d.get("title") or "Untitled")[:60], "kind": "MD"}
                      for d in (fresh or docs)[:ITEMS]]}


def _mail(user):
    from core import email_triage
    from core.accounts import same_person
    from core.auth import auth_manager
    from services.email_service import email_service
    admin = auth_manager.is_admin(user)
    mine = {a.get("email") for a in email_service.list_accounts() if admin or same_person(a.get("owner"), user)}
    triage = email_triage.load()
    if not mine or not triage.get("generated_at"):
        return None
    items = [i for i in triage.get("items", []) if i.get("account") in mine]
    return {"flagged": len(items), "accounts": len(mine),
            "items": [{"from": str(i.get("from") or "")[:60], "subject": str(i.get("subject") or "")[:80],
                       "date": str(i.get("date") or "")[:40]} for i in items[:ITEMS]]}


def _automations(user):
    from core.accounts import same_person
    from core.auth import auth_manager
    from services.task_service import task_service
    admin = auth_manager.is_admin(user)
    tasks = {t["id"]: t for t in task_service.list_tasks() if task_service.visible_to(t, user, admin)}
    if not tasks:
        return None
    midnight = datetime.combine(date.today(), day_time.min).timestamp()
    today_runs, running, failed = 0, [], []
    for run in task_service.run_records():
        task = tasks.get(run.get("task_id"))
        started = run.get("started_at") or run.get("ran_at") or 0
        if task is None:
            continue
        if run.get("outcome") == "running":
            running.append({"name": task["name"], "state": "running", "when": None})
        if started >= midnight:
            today_runs += 1
            if run.get("outcome") not in (None, "succeeded", "running", "queued", "stopped"):
                failed.append({"name": task["name"], "state": "failed", "when": None})
    upcoming = sorted((t for t in tasks.values() if t.get("enabled") and t.get("next_run_at")), key=lambda t: t["next_run_at"])
    seen, items = set(), []
    for item in running + failed + [{"name": t["name"], "state": "next", "when": t["next_run_at"]} for t in upcoming]:
        key = (item["name"], item["state"])
        if key not in seen:
            seen.add(key)
            items.append({**item, "name": str(item["name"])[:60]})
    return {"runs_today": today_runs, "items": items[:4]}


def home_overview(user: str) -> dict:
    today = date.today()
    out = {}
    for key, read in (("notes", lambda: _notes(today)), ("library", lambda: _library(_since_week_start())),
                      ("mail", lambda: _mail(user)), ("automations", lambda: _automations(user))):
        try:
            value = read()
        except Exception:
            value = None  # one source failing never hides the others
        if value:
            out[key] = value
    return out
