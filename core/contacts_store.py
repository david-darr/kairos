"""Contacts — David's ask 2026-08-31 (add Contacts/CardDAV to Settings >
Integrations). No dedicated Contacts tab exists yet, so this is deliberately
minimal: a flat synced-contacts store, viewable from the Integrations panel
itself rather than a full contacts feature. Real data, honestly scoped
surface — not a stub, just not a whole new tab.
"""
from core import accounts
from core.atomic_io import read_json, write_json_atomic

# Each account's own contacts.json (Multi-Account phase 2); a test may point this at its own file.
CONTACTS_FILE = None


def contacts_file() -> str:
    return CONTACTS_FILE or accounts.path("contacts.json")


def _load() -> dict:
    return read_json(contacts_file(), {})


def list_contacts(sync_id: str | None = None) -> list[dict]:
    items = list(_load().values())
    if sync_id:
        items = [c for c in items if c.get("sync_id") == sync_id]
    return sorted(items, key=lambda c: c.get("name", ""))


def replace_synced_contacts(sync_id: str, contacts: list[dict]) -> int:
    data = _load()
    for cid, c in list(data.items()):
        if c.get("sync_id") == sync_id:
            del data[cid]
    for c in contacts:
        cid = f"{sync_id}:{c['uid']}"
        data[cid] = {"id": cid, "name": c["name"], "email": c.get("email"), "phone": c.get("phone"), "sync_id": sync_id}
    write_json_atomic(contacts_file(), data)
    return len(contacts)


# -- people details (field report item 23, host feature contact_pronouns) --------------------------------------
# Pronouns and a role per person, kept apart from the synced list (a sync rewrites that list) and keyed by the
# lowercased name. Set by the owner (routes/safety_routes.py); a model never writes them.

DETAILS_FILE = None
_PRONOUNS = {"he/him", "she/her", "they/them"}


def details_file() -> str:
    return DETAILS_FILE or accounts.path("contact_details.json")


def details() -> dict:
    data = read_json(details_file(), {})
    return data if isinstance(data, dict) else {}


def _key(name: str) -> str:
    return " ".join(str(name or "").lower().split())


def set_details(name: str, pronouns: str = "", role: str = "") -> dict:
    key = _key(name)
    if not key or len(key) > 80:
        raise ValueError("A person has a name of up to 80 characters.")
    pronouns = " ".join(str(pronouns or "").split())[:30]
    role = " ".join(str(role or "").split())[:80]
    data = details()
    if not pronouns and not role:
        data.pop(key, None)
    else:
        data[key] = {"name": " ".join(str(name).split())[:80], "pronouns": pronouns, "role": role}
    write_json_atomic(details_file(), data)
    return data.get(key) or {"name": name, "pronouns": "", "role": ""}


def people() -> list[dict]:
    """Every synced contact and every person with details, with their pronouns and role ("" when not set)."""
    saved = details()
    seen, out = set(), []
    for contact in list_contacts():
        key = _key(contact.get("name"))
        if not key or key in seen:
            continue
        seen.add(key)
        out.append({"name": contact["name"], "email": contact.get("email"), "pronouns": (saved.get(key) or {}).get("pronouns", ""),
                    "role": (saved.get(key) or {}).get("role", "")})
    for key, row in saved.items():
        if key not in seen:
            out.append({"name": row.get("name") or key, "email": None, "pronouns": row.get("pronouns", ""),
                        "role": row.get("role", "")})
    return sorted(out, key=lambda p: p["name"].lower())


def prompt_block(limit: int = 60) -> str:
    """What the model is shown about the people it may name. "" when off. A blank pronoun field says so: no guessing."""
    from core import host_features
    if not host_features.enabled("contact_pronouns"):
        return ""
    rows = people()[:limit]
    lines = []
    for p in rows:
        bits = [p["name"], f"pronouns: {p['pronouns']}" if p["pronouns"] else "pronouns: not given",
                f"role: {p['role']}" if p["role"] else None]
        lines.append("- " + "; ".join(b for b in bits if b))
    return ("\n\nPeople you may name, with the pronouns and role the owner gave. Use a person's pronouns exactly as "
            "given. When it says \"not given\", or the person is not listed, do not guess a pronoun from a name: write "
            "around it, use their name or \"they\", or ask." + ("\n" + "\n".join(lines) if lines else ""))
