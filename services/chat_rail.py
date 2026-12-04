"""What the Session Rail's Environment, Chats and Connectors sections show for one chat (2026-12-04, chat workspace R1).

Read only and for the owner only (the route checks the chat). Names, states and counts: no token, no path outside the
folder the chat already works in, no file content. The folder is the chat's pinned folder, else the vault (what its file
tools can reach). The family is the same answer as GET /family, so an open rail makes one request, not two.
The branch comes from the fixed read recipes in forge_git.py, never from a shell string.
"""
from __future__ import annotations

import asyncio
import os

from core import connector_accounts, model_endpoints, projects
from core.vault import chosen_vault_dir
from services import chat_family, forge_git

MAX_CONNECTORS = 12
PERMISSIONS = {"base": "Base", "auto": "Auto"}


def _branch(path: str) -> str | None:
    """The checked-out branch when `path` is inside a git repo, else None. Any git trouble is no branch."""
    try:
        if not os.path.isdir(path):
            return None
        code, _ = forge_git.run_git(path, "repo", check=False)
        if code:
            return None
        _, name = forge_git.run_git(path, "branch", check=False)   # symbolic-ref fails on a detached HEAD
        return name.strip() or "Detached HEAD"
    except Exception:
        return None


def _folder(session: dict) -> dict:
    pinned = session.get("workspace_dir")
    if pinned:
        return {"kind": "pinned", "name": os.path.basename(pinned.rstrip("/" + chr(92))) or pinned, "path": pinned}
    return {"kind": "vault", "name": "Vault", "path": chosen_vault_dir()}


def _model(session: dict) -> dict | None:
    endpoint = model_endpoints.get_endpoint(session.get("model_endpoint_id") or "") if session.get("model_endpoint_id") else None
    if not endpoint:
        return None
    return {"name": endpoint.get("name") or "", "model": session.get("model_override") or endpoint.get("model") or ""}


def _connectors(session: dict) -> dict:
    """The connectors this chat can use, as the + > Connectors popup decides it (enabled_integration_ids: None means
    every ordinary connector; one added later or REA is on only where chosen), and how many need signing in again."""
    enabled = session.get("enabled_integration_ids")
    items, reconnect = [], 0
    for group in connector_accounts.groups():
        usable = [a for a in group["accounts"] if a["enabled"]
                  and (a["id"] in enabled if enabled is not None else not (a["rea"] or a["opt_in"]))]
        if not usable:
            continue
        problem = next((a["state"] for a in usable if a["state"] in ("signed_out", "down")), None)
        reconnect += 1 if problem else 0
        items.append({"key": group["key"], "product": group["product"], "mark": group["mark"], "color": group["color"],
                      "accounts": len(usable), "state": problem or "working"})
    return {"on": len(items), "reconnect": reconnect, "items": items[:MAX_CONNECTORS]}


def _project(session: dict) -> dict | None:
    found = projects.get_project(session["project_id"]) if session.get("project_id") else None
    return {"id": found["id"], "name": found["name"]} if found else None


def _family(session_id: str) -> dict | None:
    try:
        return chat_family.family(session_id)
    except KeyError:
        return None


def _read(session: dict) -> dict:
    folder = _folder(session)
    return {"family": _family(session["id"]), "id": session["id"], "where": "This computer", "folder": folder, "branch": _branch(folder["path"]),
            "project": _project(session), "model": _model(session),
            "permission": PERMISSIONS.get(session.get("permission_mode") or "base", "Base"),
            "connectors": _connectors(session)}


async def rail(session: dict) -> dict:
    """The sections' data for a chat the caller already owns (git runs off the event loop)."""
    return await asyncio.to_thread(_read, session)
