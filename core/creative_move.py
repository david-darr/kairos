"""Higgsfield as an ordinary connector (F229, host feature `higgsfield_connector`).

Until now one tool, `creative_tools`, stood between a chat and Higgsfield. With the feature on Higgsfield is a connector like
any other on Settings > Connectors: every tool of it is found through the tool search by every model, its own pages can call,
and the price question, the retry guard and the held schemas are those of every connector (core/app_spend.py,
core/integrations.py). `creative_tools` keeps Blender.

Both ways happen at a start, once for each account that signed in before. `carry_over` (the feature is on): the sign-in goes
over, a tool the person had accepted stays accepted while it is unchanged, the chats and bots Higgsfield was chosen for have
it, no other chat or bot gets it by this (the connector is one that is on only where it was chosen, until the person presses
"Use in every chat"), and a request that never got an answer still says so before it is sent again. `carry_back` (the
feature is off again): the sign-in as it is by then and such requests go back; the connector stays, turned off.

The sign-in is moved, never copied: a refresh token is often good for one use only, so two places that renew it would sign
each other out. It is in one place at any time. If it is gone by the way back (signed out, refused or the connector removed),
the Tool Store says that the person must sign in again.

An older Kairos knows neither the move nor the question with the price. It finds the connector kept as a kind it passes over
(integrations.SINCE_2_4), so nothing of it runs there unasked; its add-on asks for a new sign-in, and the connector goes on
here after the next update."""
import json
import logging
from typing import Optional

from core import accounts, addons, app_spend, host_features, integrations
from core.atomic_io import read_store, write_json_atomic

logger = logging.getLogger(__name__)

SERVER = "Higgsfield"


def moved() -> bool:
    """Only together with the question before a paid call (`connector_paid_calls`): without it a tool of its that is on Allowed
    would spend credits unasked."""
    return host_features.enabled("higgsfield_connector") and app_spend.enabled()


def _name(data: dict) -> str:
    taken = {str(item.get("name")).lower() for item in data.values()}
    return next(name for name in (SERVER, *(f"{SERVER} {n}" for n in range(2, 99))) if name.lower() not in taken)


def _connector(row: dict) -> str:
    """The connector's id: the one already there for this address, which keeps its own sign-in, or a new one with this one."""
    data = integrations._load()
    url = integrations.HIGGSFIELD["url"]
    there = next((item for item in data.values() if item.get("kind") == "mcp_server" and (item.get("url") or "").rstrip("/") == url), None)
    if there:
        if there.get("carried_in"):     # ours from an earlier time: the person's modes and pins on it stay
            data[there["id"]].update(oauth=dict(row["oauth"]), enabled=True)
            integrations._save(data)
        return there["id"]
    ident = integrations.create_mcp_server(_name(data), "http", url=url, auth="oauth")["id"]
    data = integrations._load()
    data[ident].update(oauth=dict(row["oauth"]), carried_in=True, chat_opt_in=True)
    if isinstance(row.get("pins"), dict):
        import hashlib
        accepted = [tool for tool in row.get("tools") or [] if row["pins"].get(tool["name"]) == hashlib.sha256(json.dumps(tool, sort_keys=True).encode()).hexdigest()]
        data[ident]["pinned_tools"] = {tool["name"]: integrations.tool_fingerprint(tool) for tool in accepted}
    integrations._save(data)
    return ident


def _with(selected, ident: str) -> Optional[list]:
    """A chat's or bot's connectors with this one more, or None when it has it already. One that uses every connector gets the
    ones it uses now by name, as when a person turns such a connector on there."""
    data = integrations._load()
    if selected is None:
        if not integrations.chosen_only(data[ident]):
            return None
        selected = [key for key, item in data.items() if item.get("kind") == "mcp_server" and not integrations.chosen_only(item)]
    return None if ident in selected else [*selected, ident]


def _chats_and_bots(chosen, ident: str) -> None:
    from core.session_manager import session_manager
    from services.agent_service import agent_service
    for key in chosen:
        kind, _, target = key.partition(":")
        try:
            if kind == "chat" and (session := session_manager.get_session(target)):
                more = _with(session.get("enabled_integration_ids"), ident)
                if more:
                    session_manager.set_integrations(target, more)
            elif kind == "agent" and (bot := agent_service.get(target)):
                more = _with(bot.get("integration_ids"), ident)
                if more:
                    agent_service.update(target, actor="system", integration_ids=more)
        except Exception:
            logger.exception("Higgsfield as a connector: a chat or bot could not be brought along")


def _store():
    """(path, the old store, the account's names there, the account's row in it or None)."""
    import hashlib
    from core.auth import SINGLE_USER, auth_enabled, auth_manager
    path = accounts.path("creative-connections.json")
    store = read_store(path, {})
    user = auth_manager.username_for_account(accounts.effective_account()) if auth_enabled() else SINGLE_USER
    names = accounts.names_of(user)
    rows = [(store.get("accounts") or {}).get(hashlib.sha256((name + "\0higgsfield").encode()).hexdigest()) for name in names]
    return path, store, names, next((row for row in rows if row and (row.get("carried_over") or (row.get("oauth") or {}).get("tokens"))), None)


def carried() -> Optional[str]:
    """The connector Higgsfield is now, for work outside a chat's tool calls (Studio's filmed shots); None while it is not one."""
    if not moved():
        return None
    url = integrations.HIGGSFIELD["url"]
    rows = [item for item in integrations._load().values() if item.get("kind") == "mcp_server" and (item.get("url") or "").rstrip("/") == url and item.get("enabled", True)]
    return next((item["id"] for item in sorted(rows, key=lambda item: not item.get("carried_in"))), None)


def carry_over(restored: bool = False) -> Optional[str]:
    """Once for the current account; the connector's id, or None when there was nothing to carry. After a restore nothing is
    carried: a backup from before the move must not bring back what was removed since. The person connects it again."""
    if not moved():
        return carry_back(restored)
    if not addons.enabled("higgsfield"):
        return None
    path, store, names, row = _store()
    if row is None or row.get("carried_over"):
        return None
    ident = None
    if not restored:
        ident = _connector(row)
        chosen = [key for key, one in (store.get("bindings") or {}).items() if one.get("owner") in names and "higgsfield" in (one.get("providers") or [])]
        # A choice brought along before is the connector's own by now: the person may have turned it off there.
        _chats_and_bots([key for key in chosen if key not in (row.get("carried_choices") or [])], ident)
        row["carried_choices"] = sorted({*(row.get("carried_choices") or []), *chosen})
        app_spend.keep_unanswered(integrations.get_integration(ident)["name"], connection=ident, jobs=
                                  [job for job in store.get("jobs") or [] if job.get("owner") in names and job.get("provider") == "higgsfield"
                                   and job.get("state") in ("pending", "uncertain")])
        if integrations.get_integration(ident).get("carried_in"):
            row["oauth"] = {key: value for key, value in row["oauth"].items() if key not in ("tokens", "expires_at")}
            row["status"] = "Sign in to Higgsfield again"      # read only by an older Kairos, or with the feature off
    row["carried_over"] = ident or "not after a restore"
    write_json_atomic(path, store)
    return ident


def carry_back(restored: bool = False) -> Optional[str]:
    """The feature is off again: the sign-in, as it was renewed since, and the requests without an answer are the add-on's once
    more. The connector's id, or None when there was nothing to bring back."""
    path, store, names, row = _store()
    ident = (row or {}).get("carried_over")
    if not ident or restored:
        return None
    data = integrations._load()
    item = data.get(ident)
    ours = bool(item and item.get("carried_in"))
    if ours and (item.get("oauth") or {}).get("tokens") and not (row.get("oauth") or {}).get("tokens"):
        row["oauth"], row["status"] = dict(item["oauth"]), "Connected"
    elif not (row.get("oauth") or {}).get("tokens"):
        row["status"] = "Sign in to Higgsfield again"
    jobs = store.setdefault("jobs", [])
    known = {job.get("digest") for job in jobs if job.get("state") in ("pending", "uncertain")}
    for call in app_spend.left_open((item or {}).get("name") or SERVER):
        if call["digest"] not in known:
            jobs.append({"id": call["id"], "owner": names[0], "provider": "higgsfield", "name": call["tool"], "digest": call["digest"], "state": "uncertain", "at": call["at"]})
    del row["carried_over"]
    write_json_atomic(path, store)      # first here, then taken from there: a stop in between leaves it twice, never nowhere
    if ours:
        item["oauth"] = {key: value for key, value in (item.get("oauth") or {}).items() if key not in ("tokens", "expires_at")}
        item["enabled"] = False
        integrations._save(data)
    return ident
