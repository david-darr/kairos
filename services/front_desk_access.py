"""Kip's per-account read switches. Provider grants and local choices are independent."""
import logging

from core import accounts, google_workspace as google, microsoft_graph as graph
from services import front_desk_watch as store

KINDS = ("mail", "calendar", "files", "contacts")
logger = logging.getLogger(__name__)


def _provider_rows(load):
    try:
        return load()
    except Exception:
        logger.warning("Could not read Kip's connector account list")
        return []


def _before(item) -> bool:
    """An account from before sign-in was turned on that Kip does not watch today: he does not start to by himself, only
    when its person sets his switch for it."""
    from services.bot_attention import legacy_owner
    return accounts.older(item, legacy_owner()) and accounts.older(item, store.owner())


def _imap_rows(user):
    from core.email_read import _is_admin
    from services.email_service import email_service

    return [{"id": item["id"], "address": item["email"], "older": _before(item),
             "read": {"mail": bool(item.get("read_enabled"))}}
            for item in accounts.own_accounts(email_service.list_accounts(), user, shared=_is_admin(user))]


def sources(user):
    google_rows = _provider_rows(lambda: [{**row, "older": _before((google._state().get("accounts") or {}).get(row["id"]) or {})}
                                          for row in google.watch_accounts(user)])
    legacy_calendar = None
    if google_rows:
        try:
            if google.status(user).get("calendar_connected"):
                legacy_calendar = google.resolve_calendar_account(user)
        except (google.GoogleError, OSError, ValueError, RuntimeError):
            pass
    microsoft_rows = []
    for item in _provider_rows(lambda: graph.status(user)["accounts"]):
        blocked = item.get("needs_admin") or {}
        microsoft_rows.append({"id": item["id"], "address": item.get("email") or "", "older": _before(graph.record(item["id"])),
                               "error": item.get("error") or blocked.get("message"),
                               "unavailable": {"files": "File activity is unavailable on personal OneDrive."}
                                              if item.get("kind") == "personal" else {},
                               "read": {kind: item["switches"][kind + "_read"]["on"] and
                                        kind + "_read" not in (blocked.get("capabilities") or ())
                                        for kind in KINDS}})
    imap = _provider_rows(lambda: _imap_rows(user))
    stored = store.read("access")
    rows = []
    for provider, items in (("google", google_rows), ("microsoft", microsoft_rows), ("imap", imap),
                            ("local", [{"id": "calendar", "address": "Kairos Calendar", "read": {"calendar": True}}])):
        for item in items:
            ident = item["id"]
            default = {"calendar": provider == "local" or
                       (provider == "google" and ident == legacy_calendar)}
            saved = stored.get(provider, {}).get(ident, default)
            if item.get("older") and not saved.get("again"):
                saved = {}
            rows.append({**item, "provider": provider,
                         "switches": {kind: bool(saved.get(kind)) for kind in KINDS},
                         "read": {kind: bool(item["read"].get(kind)) for kind in KINDS}})
    return rows


def migrate_legacy_imap(user):
    """Carry forward the watch choice only for mailboxes already opted into Email reading."""
    with store.LOCK:
        saved = store.read("access")
        old = saved.get("imap", {})
        defaults = {row["id"]: {kind: kind == "mail" for kind in KINDS} for row in _imap_rows(user)
                    if row["read"]["mail"] and row["id"] not in old}
        if defaults:
            saved["imap"] = {**old, **defaults}
            store.write("access", saved)


def enabled(row, kind):
    return row["read"][kind] and row["switches"][kind] and kind not in row.get("unavailable", {})


def status(user):
    from core.email_read import _is_admin
    rows = sources(user)
    configured = {"google": google.configured(), "microsoft": graph.configured()}
    providers = {key: {"configured": value, "accounts": [row for row in rows if row["provider"] == key]}
                 for key, value in configured.items()}
    if not configured["google"]:
        providers["google"].update(message="Google needs a one-time setup",
                                   setup="Settings > Connectors" if _is_admin(user) else None)
    providers["microsoft"]["blocked"] = _provider_rows(lambda: graph.status(user)["blocked"])
    return {"providers": providers, "default_reads": ["mail", "calendar", "files"],
            "local_accounts": [row for row in rows if row["provider"] not in providers]}


def _write_switches(user, provider, ident, updates):
    with store.LOCK:
        row = next((row for row in sources(user) if row["provider"] == provider and row["id"] == ident), None)
        if row is None:
            raise KeyError(ident)
        saved = store.read("access")
        switches = {**row["switches"], **updates}
        saved.setdefault(provider, {})[ident] = {**switches, **({"again": True} if row.get("older") else {})}
        store.write("access", saved)
        return {**row, "switches": switches}


def set_switches(user, provider, ident, updates):
    store.require_owner(user)
    return _write_switches(user, provider, ident, updates)


def connected(user, provider, ident, reads):
    try:
        _write_switches(user, provider, ident, {kind: kind in reads for kind in KINDS})
    except KeyError:
        pass  # the person disconnected while the callback was finishing


def disconnected(user, provider, ident):
    with store.LOCK:
        saved = store.read("access")
        bucket = saved.get(provider, {})
        if ident in bucket:
            del bucket[ident]
            store.write("access", saved)
        checks = store.read("checks")
        removed = [key for key in checks if key.endswith(f":{provider}:{ident}")]
        if removed:
            for key in removed:
                del checks[key]
            store.write("checks", checks)
