"""What Kip's Details panel shows (Kip K4, 2026-12-04): the accounts Kip can see, quiet hours, the devices and the recent activity.

A read model only: nothing here changes anything, and nothing holds a token (an account is its id, its address and which
read permissions it holds). Everything is the signed-in person's own: accounts and phones are looked up by that person,
never by an id the client names. Each source is read on its own, so one that fails leaves the others in place.
"""
import logging
import platform

logger = logging.getLogger(__name__)
ACTIVITY_LIMIT = 8
ACTIVITY_TEXT = {"sorted": "Sorted {n} {things}", "drafted": "Drafted {n} {things}. Saved in Kairos, not sent.",
                 "prepped": "Prepped {n} {things}", "routines": "Finished {n} {things}"}
THINGS = {"sorted": ("email", "emails"), "drafted": ("reply", "replies"), "prepped": ("meeting", "meetings"),
          "routines": ("routine", "routines")}


def _safely(name, fn, default):
    try:
        return fn()
    except Exception:
        logger.exception("Kip's panel could not read %s", name)
        return default


def accounts(user):
    """Every mail, calendar and file account this person has connected, as Kip may see it: read permissions only."""
    from services import front_desk_access
    return [row for row in front_desk_access.sources(user) if row["provider"] in ("google", "microsoft")]


def setup(user):
    """Whether this install can sign in to each provider at all (the one-time client setup)."""
    from core import google_workspace as google, microsoft_graph as microsoft
    return {"google": bool(google.configured()), "microsoft": bool(microsoft.configured())}


def quiet_hours(user):
    from core import reach_me
    quiet = reach_me.load()["quiet"]   # this account's own (the signed-in account is the effective one)
    return {"enabled": bool(quiet["enabled"]), "start": quiet["start"], "end": quiet["end"]}


def devices(user):
    """This computer and the person's paired phones, with what Kip may use on each. Never another account's."""
    from core.auth import auth_manager
    rows = [{"id": "this-computer", "kind": "computer", "name": platform.node() or "This computer", "current": True,
             "access": bool(auth_manager.has_machine_access(user)) if user else False}]
    from core import phone_devices
    for device in phone_devices.devices_for(user):
        seen = device.get("last_seen_at")
        rows.append({"id": device["id"], "kind": "phone", "name": device.get("name") or "iPhone", "current": False,
                     "last_seen_at": seen if isinstance(seen, (int, float)) and seen > 0 else None})
    return rows


def activity():
    """The last things Kip did, newest first: the ledger's counts (sorted, drafted, prepped, routines) and its last check."""
    from services import front_desk_watch as store
    rows = []
    for row in store.read("value", []):
        kind, count, at = row.get("kind"), row.get("n"), row.get("at")
        if kind in ACTIVITY_TEXT and isinstance(count, int) and isinstance(at, (int, float)):
            one, many = THINGS[kind]
            rows.append({"at": at, "text": ACTIVITY_TEXT[kind].format(n=count, things=one if count == 1 else many)})
    checks = store.read("checks")
    at = checks.get("last_check_at")
    if isinstance(at, (int, float)) and at > 0:
        result = checks.get("last_result")
        rows.append({"at": at, "text": "Checked your day" + (f". {result}" if isinstance(result, str) and result and result != "NOTHING NEW" else ". Nothing new.")})
    from services import kip_full_access
    if kip_full_access.enabled():
        # What Kip did with full access: chats read and prompted, settings and bots changed, connectors used.
        rows.extend({"at": row["at"], "text": row.get("text") or "", "kind": "action", "outcome": row.get("outcome")}
                    for row in kip_full_access.activity())
    rows.sort(key=lambda row: row["at"], reverse=True)
    return rows[:ACTIVITY_LIMIT]


def view(user):
    from services import front_desk_watch as store
    from services import front_desk_proactive as proactive
    checks = _safely("its last check", lambda: store.read("checks"), {})
    return {"active_at": checks.get("last_check_at") if isinstance(checks.get("last_check_at"), (int, float)) else None,
            "accounts": _safely("accounts", lambda: accounts(user), []),
            "setup": _safely("setup", lambda: setup(user), {"google": False, "microsoft": False}),
            "quiet": _safely("quiet hours", lambda: quiet_hours(user), {"enabled": False, "start": "22:00", "end": "07:00"}),
            "devices": _safely("devices", lambda: devices(user), []),
            "daily": _safely("daily settings", proactive.settings, {}),
            "activity": _safely("activity", activity, [])}
