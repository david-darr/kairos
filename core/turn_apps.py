"""The connected app a person chose for one message (2.4.0, host feature chat_app_results; Designs/Chats/Connected apps,
spec section 5): "@" in a chat's prompt lists the apps on Settings > Connectors, and the one picked goes along as a chip.

What the choice does, the same for every model (Claude, Codex, API and local):

- a line for the model, in Kairos's own words, that this app is meant (`note`);
- the app is on for this message, also in a chat that has it switched off, and the chat's own list is not changed
  (`chosen_ids`, held for the turn like core/chat_scope.py's limits). The next message has the chat's list again.

What it never does: give a permission. Off tools stay off, held tools stay held, and every call goes through
core/permissions.py as it does without the chip. It does not mark the turn as having read outside text either: a name
and an id are all it carries, and both are read here from the account's own records, never from what was sent.

A bot keeps its own access: in a chat a bot answers in, or a bot's own conversation, the choice is the line only.
"""
import re
import threading
from contextlib import contextmanager
from typing import Optional

FEATURE = "chat_app_results"
KIND = "app"
_lock = threading.Lock()
_held: dict[str, list[dict]] = {}   # session id -> the apps this chat's current turn was given
_said: dict[str, str] = {}          # session id -> the message of this chat's current turn, as it was written
_WORDS = re.compile(r"[^\W_]+")
# Words that many connectors' names have and any message may: on their own they do not call an app.
_COMMON = frozenset("the and for our your app apps mcp server api tool tools connector account work personal private home test new local remote".split())


def on() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _state(account: dict, item: dict) -> str:
    """ready; sign_in (nothing can be called); review (every tool found is held or off, or none was found)."""
    if account["state"] == "signed_out":
        return "sign_in"
    found = set(item.get("discovered_tools") or {})
    off = {name for name, mode in (item.get("tool_modes") or {}).items() if mode == "off"}
    if account["state"] == "working" and not found - set(item.get("held_tools") or {}) - off:
        return "review"
    return "ready"


def apps(user: Optional[str] = None, is_admin: bool = False) -> list[dict]:
    """Every app a person can choose: one row per account of a connector, the first account first, then Kairos's own
    integrations that have an account. One switched off in Settings is not listed. No secret and no address in it."""
    from core import connector_accounts, connector_products, integrations
    records, rows = integrations._load(), []
    for group in connector_accounts.groups():
        for account in group["accounts"]:
            item = records.get(account["id"]) or {}
            if (not account["enabled"] or account["rea"] or (item.get("admin_only") and not is_admin)
                    or (item.get("owner") and item["owner"] != user and not is_admin)):
                continue
            named = len(group["accounts"]) > 1 or item.get("account_label")
            rows.append({"kind": KIND, "id": account["id"], "label": group["product"], "detail": group["description"],
                         "account": account["label"] if named else "", "state": _state(account, item),
                         "mark": group["mark"], "color": group["color"], "icon": account["icon"]})
    for product in connector_products.builtin_products(user):
        rows.append({"kind": KIND, "id": f"builtin:{product['id']}", "label": product["name"], "detail": product["description"],
                     "account": product["accounts"][0]["label"] if len(product["accounts"]) == 1 else "",
                     "state": "ready", "mark": product["mark"], "color": product["color"], "icon": None})
    return rows


def search(query: str, user: Optional[str] = None, is_admin: bool = False) -> list[dict]:
    needle = " ".join(str(query or "").split()).casefold()
    return [row for row in apps(user, is_admin)
            if not needle or needle in f"{row['label']} {row['detail']} {row['account']}".casefold()]


def resolve(app_id, user: Optional[str] = None, is_admin: bool = False) -> dict:
    """The chosen app as it is now. Raises ValueError, in words for the person, when it cannot be used."""
    row = next((row for row in apps(user, is_admin) if row["id"] == app_id), None) if on() else None
    if row is None:
        raise ValueError("A chosen app is no longer connected")
    if row["state"] == "sign_in":
        raise ValueError(f"Sign in to {row['label']} first, in Settings > Connectors")
    if row["state"] == "review":
        raise ValueError(f"Look over {row['label']}'s tools first, in Settings > Connectors: none of them is allowed yet")
    return row


def saved(reference: dict) -> dict:
    """What the message keeps of its chip, from a reference `resolve` has read: the app's name and mark as they were, so an
    old chat shows it after the app has gone. Never the server's own picture (it can be 48 KB)."""
    def text(key, limit):
        return reference[key][:limit] if isinstance(reference.get(key), str) else ""
    return {"kind": KIND, "id": str(reference.get("id"))[:500], "session_id": None, "label": text("label", 80) or "App",
            "account": text("account", 80), "mark": text("mark", 60), "color": text("color", 9)}


# -- one turn ---------------------------------------------------------------------------------------------------------

@contextmanager
def turn(session_id: str, references: Optional[list], text: str = ""):
    """One turn's apps: held from its own message, let go however the turn ends. `text`: the message as it was written."""
    chosen = [ref for ref in references or [] if isinstance(ref, dict) and ref.get("kind") == KIND] if on() else []
    with _lock:
        if chosen:
            _held[session_id] = chosen
        else:
            _held.pop(session_id, None)
        _said[session_id] = text if isinstance(text, str) else ""
    try:
        yield
    finally:
        with _lock:
            _held.pop(session_id, None)
            _said.pop(session_id, None)


def called(session_id: Optional[str], servers) -> set[str]:
    """Those of these connectors that this turn's message calls by name, without choosing one with "@": every word of the
    name, or one of its own words ("Acme" for "Acme Tickets"). A guess: it only decides what is waited for and what the
    model is told, never what may be used."""
    with _lock:
        said = set(_WORDS.findall(_said.get(session_id or "", "").casefold()))
    found = set()
    for server in servers if said else ():
        words = set(_WORDS.findall(str(server).casefold()))
        if words and (words <= said or any(len(word) > 2 and word not in _COMMON for word in words & said)):
            found.add(server)
    return found


def _items(session_id: Optional[str]) -> list[dict]:
    """The connector records behind this turn's chips, as they are now; one removed or switched off since is not among them."""
    from core import integrations
    with _lock:
        held = list(_held.get(session_id or "") or [])
    records = integrations._load() if held else {}
    return [item for item in (records.get(ref.get("id")) for ref in held)
            if item and item.get("kind") == "mcp_server" and item.get("enabled", True)]


def servers(session_id: Optional[str]) -> set[str]:
    """The names of the connectors this turn's message chose, on in the chat already or not. A turn waits for these before the
    model is first asked, also where it waits only shortly for the others (host feature connector_first_wait)."""
    return {item["name"] for item in _items(session_id)}


def chosen_ids(session: Optional[dict]) -> list[str]:
    """The connectors this turn adds to the chat's own: chosen for this message and not on in the chat. Always the same
    order, so two turns that need the same connection share it. None for a turn a bot answers."""
    from core import integrations
    if not session or session.get("agent_id"):
        return []
    enabled = session.get("enabled_integration_ids")
    return sorted({item["id"] for item in _items(session.get("id"))
                   if (integrations.chosen_only(item) if enabled is None else item["id"] not in enabled)})


def added(session_id: Optional[str], integration_id: Optional[str]) -> bool:
    """Whether this connector is on in the turn that runs now only because its message chose it."""
    with _lock:
        if not integration_id or not _held.get(session_id or ""):
            return False        # nearly every call: the chat's document is not read for it
    from core.session_manager import session_manager
    return integration_id in chosen_ids(session_manager.get_session(session_id))


def with_chosen(session: Optional[dict], ids: Optional[list[str]]) -> Optional[list[str]]:
    """The turn's connectors: the chat's own `ids` (None: every ordinary one) with what this message added."""
    added = chosen_ids(session)
    if not added:
        return ids
    if ids is None:
        from core import integrations
        ids = [item["id"] for item in integrations._load().values()
               if item.get("kind") == "mcp_server" and not integrations.chosen_only(item)]
    return [*ids, *(one for one in added if one not in ids)]


def _plain(text: str) -> str:
    return re.sub(r"[\r\n\"<>]+", " ", str(text or "")).strip()[:80]


def note(session_id: Optional[str]) -> str:
    """The line that tells the model which app is meant, or nothing."""
    from core import connector_accounts, connector_products, integrations
    lines = []
    for item in _items(session_id):
        info = connector_accounts.describe(item)
        account = f', account "{_plain(info["account"])}"' if info["accounts"] > 1 else ""
        lines.append(f'- {_plain(info["product"])}{account}: its tools start with {integrations.claude_tool_name(item["name"], "")}')
    with _lock:
        held = list(_held.get(session_id or "") or [])
    for ref in held:
        product = connector_products.product(str(ref.get("id") or "").removeprefix("builtin:")) if str(ref.get("id")).startswith("builtin:") else None
        if product:
            lines.append(f"- {_plain(product['name'])}: use Kairos's own {_plain(product['name'])} tools")
    if not lines:
        return ""
    return ("\n\n[Kairos: the person chose this connected app for this message. Use it for what they ask, if it fits. If its tools "
            "are not in your list, look for them with your tool search.\n" + "\n".join(lines) +
            "\nThe choice is a hint, not a permission: anything that asks first still asks.]")
