"""A few read-only counts for Home's stat tiles, in one cheap local read (no network, no model).
Each key is present only when its source has data: a missing key means "show no tile"."""
from datetime import date, datetime, timedelta


def _local_day(value):
    """The local calendar day of an ISO due date; a date-only or naive value is already local."""
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return (parsed.astimezone() if parsed.tzinfo else parsed).date()


def home_glance(user: str) -> dict:
    from core import email_triage
    from core.accounts import same_person
    from core.auth import auth_manager
    from services import documents_service
    from services.email_service import email_service
    from services.notes_service import notes_service

    today = date.today()
    start = today - timedelta(days=(today.weekday() + 1) % 7)  # weeks run Sunday to Saturday
    since = datetime.combine(start, datetime.min.time()).timestamp()
    out = {}

    notes = notes_service.list_notes()
    out["notes_week"] = sum(1 for n in notes if (n.get("created_at") or 0) >= since)
    due = [(_local_day(n["due_date"])) for n in notes if n.get("due_date") and not n.get("completed")]
    out["due_today"] = sum(1 for d in due if d == today)
    out["overdue"] = sum(1 for d in due if d and d < today)
    out["docs_week"] = sum(1 for d in documents_service.list_documents() if (d.get("created_at") or 0) >= since)

    # Mail: the daily triage's flagged messages, for the accounts this person can see. There is no cheap
    # unread count (that needs a network call), so Home says "flagged", not "unread".
    admin = auth_manager.is_admin(user)
    mine = {a.get("email") for a in email_service.list_accounts() if admin or same_person(a.get("owner"), user)}
    triage = email_triage.load()
    if mine and triage.get("generated_at"):
        out["mail_flagged"] = sum(1 for i in triage.get("items", []) if i.get("account") in mine)
    return out
