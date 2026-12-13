"""Several Claude and ChatGPT (Codex) sign-ins per Kairos profile (David, 2026-12-02: "one for work one for
personal that i want to switch back and forth with ... that have different connectors").

Each profile already has one sign-in per CLI (core/cli_env.py). That one stays exactly where it is and is
listed here as the first ("first"). Every added sign-in gets its own folder, <account folder>/cli/claude-<id>
or cli/codex-<id>, its own name, and its own model connection pinned to it (the endpoint's `cli_sign_in`),
so a chat, a bot or a task switches sign-in by choosing that connection. The claude.ai connectors belong to
the claude.ai account, so they follow the sign-in on their own.

A sign-in belongs to one profile: the list lives in the profile's own folder, its connection is never shared
(core/model_endpoints.py), and a connection naming a sign-in the current profile does not hold is refused
(cli_env.account_for_endpoint). One sign-in per CLI is the profile's default: the one Kairos reads for the
usage rings and lists first.
"""
import base64
import json
import os
import shutil
import subprocess
import threading
import time
import uuid
from pathlib import Path
from typing import Optional

from core import accounts, cli_env
from core.atomic_io import read_json, write_json_atomic

FILE = "cli_sign_ins.json"
FIRST = "first"
KINDS = ("claude", "codex")
ENDPOINT_KIND = {"claude": "claude_cli", "codex": "codex_cli"}
BASE_NAME = {"claude": "Claude Code", "codex": "ChatGPT with Codex"}
MAX_NAME = 40
MAX_PER_KIND = 8
_locks: dict[str, threading.Lock] = {}
_locks_guard = threading.Lock()
_store = threading.RLock()  # one change to the list at a time (two quick Adds must not lose one)


def _file(account: Optional[str] = None) -> str:
    return os.path.join(accounts.account_dir(account), FILE)


def _load(account: Optional[str] = None) -> dict:
    data = read_json(_file(account), {})
    return data if isinstance(data, dict) else {}


def _save(data: dict) -> None:
    write_json_atomic(_file(), data)


def _kind(kind: str) -> str:
    if kind not in KINDS:
        raise ValueError("Choose Claude or ChatGPT.")
    return kind


def _clean_name(name) -> str:
    name = " ".join(str(name or "").split())
    if not name or len(name) > MAX_NAME:
        raise ValueError(f"Give the sign-in a name of 1 to {MAX_NAME} characters, such as Work or Personal.")
    return name


def lock_for(folder: str) -> threading.Lock:
    """One lock per sign-in folder, for the steps that change the login in it (sign out, remove)."""
    with _locks_guard:
        return _locks.setdefault(os.path.normcase(os.path.abspath(folder)), threading.Lock())


def exists(kind: str, sign_in: str, account: Optional[str] = None) -> bool:
    return kind in KINDS and any(item.get("id") == sign_in and item.get("kind") == kind
                                 for item in _load(account).get("sign_ins", []))


def who(kind: str, sign_in: str, account: Optional[str] = None) -> cli_env.Who:
    """What cli_env takes for one of the current profile's sign-ins: None for the first one."""
    _kind(kind)
    if sign_in == FIRST:
        return account
    account = account or accounts.effective_account()
    if not exists(kind, sign_in, account):
        raise KeyError(sign_in)
    return cli_env.SignInHome(account, kind, sign_in)


def kind_of(sign_in: str, account: Optional[str] = None) -> str:
    """Which CLI an added sign-in is for (ids are unique across both)."""
    for item in _load(account).get("sign_ins", []):
        if item.get("id") == sign_in and item.get("kind") in KINDS:
            return item["kind"]
    raise KeyError(sign_in)


def homes_for_sign_in(sign_in: str) -> dict:
    """The CLI folder overrides for one of the current profile's sign-ins, "first" or an added id, in the shape
    cli_env.homes() gives: hand them to a child process (cli_env.env_for(base=...) or {**env, **homes}) so it runs
    as that sign-in. For any caller that lists or reads a sign-in's own Claude Code or Codex setup, such as its
    claude.ai connectors (the Connectors page). Raises KeyError for a sign-in this profile does not hold."""
    if sign_in == FIRST:
        return cli_env.homes()
    return cli_env.homes(who(kind_of(sign_in), sign_in))


def import_locations(sign_in: str):
    """For a setup import from one added sign-in: (its folder, the config files to read MCP servers from, the
    skills folders), only inside that folder. None for the first sign-in (the import's usual places)."""
    if sign_in == FIRST:
        return None
    kind = kind_of(sign_in)
    target = who(kind, sign_in)
    if kind == "claude":
        folder = Path(cli_env.claude_dir(target))
        return folder, [("Claude Code", Path(cli_env.claude_json(target)), "json")], [("Claude Code", folder / "skills")]
    folder = Path(cli_env.codex_dir(target))
    return folder, [("Codex", folder / "config.toml", "toml")], [("Codex", folder / "skills")]


def default_of(kind: str, account: Optional[str] = None) -> str:
    chosen = _load(account).get("default", {}).get(kind)
    return chosen if chosen and (chosen == FIRST or exists(kind, chosen, account)) else FIRST


def _endpoints() -> dict:
    from core import model_endpoints
    return model_endpoints._load()


def list_sign_ins(kind: Optional[str] = None) -> list[dict]:
    """The current profile's sign-ins, the default first: id, kind, name, default, and their connections."""
    data, endpoints = _load(), _endpoints().values()
    out = []
    for each in ([_kind(kind)] if kind else KINDS):
        default = default_of(each)
        first_ids = [e["id"] for e in endpoints if e.get("kind") == ENDPOINT_KIND[each] and not e.get("cli_sign_in")]
        rows = [{"id": FIRST, "kind": each, "name": data.get("first_names", {}).get(each) or "First sign-in",
                 "first": True, "endpoint_ids": first_ids}]
        for item in data.get("sign_ins", []):
            if item.get("kind") == each:
                rows.append({"id": item["id"], "kind": each, "name": item["name"], "first": False,
                             "created_at": item.get("created_at"),
                             "endpoint_ids": [e["id"] for e in endpoints if e.get("cli_sign_in") == item["id"]]})
        for row in rows:
            row["default"] = row["id"] == default
        out += sorted(rows, key=lambda r: not r["default"])
    return out


def names_by_endpoint() -> dict:
    """Endpoint id -> sign-in name, for each CLI where the profile has more than one sign-in (the model menu)."""
    rows, out = list_sign_ins(), {}
    for kind in KINDS:
        mine = [r for r in rows if r["kind"] == kind]
        if len(mine) > 1:
            out.update({endpoint_id: r["name"] for r in mine for endpoint_id in r["endpoint_ids"]})
    return out


def add(kind: str, name: str) -> dict:
    """A new, empty sign-in with its own folder and its own connection; the person then signs in to it."""
    from core import model_endpoints
    kind, name = _kind(kind), _clean_name(name)
    with _store:
        return _add(kind, name, model_endpoints)


def _add(kind, name, model_endpoints) -> dict:
    data = _load()
    mine = [s for s in data.get("sign_ins", []) if s.get("kind") == kind]
    if len(mine) >= MAX_PER_KIND:
        raise ValueError(f"A profile can have up to {MAX_PER_KIND + 1} sign-ins of one kind.")
    taken = {s["name"].casefold() for s in mine} | {(data.get("first_names", {}).get(kind) or "First sign-in").casefold()}
    if name.casefold() in taken:
        raise ValueError("Another sign-in already has that name.")
    sign_in = uuid.uuid4().hex[:10]
    account = accounts.effective_account()
    os.makedirs(cli_env.sign_in_folder(account, kind, sign_in), exist_ok=True)
    data.setdefault("sign_ins", []).append({"id": sign_in, "kind": kind, "name": name, "created_at": time.time()})
    _save(data)
    cli_env.homes(cli_env.SignInHome(account, kind, sign_in))  # Codex: its login kept in the folder
    model_endpoints.create_endpoint(f"{BASE_NAME[kind]} ({name})", kind=ENDPOINT_KIND[kind], cli_sign_in=sign_in)
    return next(r for r in list_sign_ins(kind) if r["id"] == sign_in)


def rename(kind: str, sign_in: str, name: str) -> dict:
    from core import model_endpoints
    kind, name = _kind(kind), _clean_name(name)
    with _store:
        return _rename(kind, sign_in, name, model_endpoints)


def _rename(kind, sign_in, name, model_endpoints) -> dict:
    data = _load()
    others = [s["name"].casefold() for s in data.get("sign_ins", []) if s.get("kind") == kind and s["id"] != sign_in]
    if sign_in != FIRST:
        others.append((data.get("first_names", {}).get(kind) or "First sign-in").casefold())
    if name.casefold() in others:
        raise ValueError("Another sign-in already has that name.")
    if sign_in == FIRST:
        data.setdefault("first_names", {})[kind] = name
    else:
        item = next((s for s in data.get("sign_ins", []) if s.get("kind") == kind and s["id"] == sign_in), None)
        if item is None:
            raise KeyError(sign_in)
        item["name"] = name
        model_endpoints.rename_sign_in_endpoints(sign_in, f"{BASE_NAME[kind]} ({name})")
    _save(data)
    return next(r for r in list_sign_ins(kind) if r["id"] == sign_in)


def set_default(kind: str, sign_in: str) -> dict:
    kind = _kind(kind)
    with _store:
        if sign_in != FIRST and not exists(kind, sign_in):
            raise KeyError(sign_in)
        data = _load()
        data.setdefault("default", {})[kind] = sign_in
        _save(data)
    return next(r for r in list_sign_ins(kind) if r["id"] == sign_in)


def folder_of(kind: str, sign_in: str) -> str:
    """The folder a sign-in's CLI keeps its login in (the first one's is the profile's usual folder)."""
    target = who(kind, sign_in)
    return cli_env.claude_dir(target) if kind == "claude" else cli_env.codex_dir(target)


def remove(kind: str, sign_in: str) -> dict:
    """Forget an added sign-in: its connection and its own folder (its login with it). The first sign-in is
    never removed here (sign out instead), and nothing outside this profile's own cli folder is ever deleted."""
    from core import model_endpoints
    kind = _kind(kind)
    if sign_in == FIRST:
        raise ValueError("The first sign-in can't be removed. Sign out of it instead.")
    account = accounts.effective_account()
    if not exists(kind, sign_in, account):
        raise KeyError(sign_in)
    folder = Path(cli_env.sign_in_folder(account, kind, sign_in)).resolve()
    own = Path(accounts.account_dir(account), "cli").resolve()
    if folder.parent != own:
        raise PermissionError("That folder is not this profile's own.")
    with _store, lock_for(str(folder)):
        # Sign out first with the CLI's own logout (review N4), so the login is ended at the provider where the CLI
        # does that, not only forgotten here. Best effort: a missing CLI or a failed logout never blocks the Remove.
        signed_out = None
        if details(kind, sign_in)["signed_in"] and _logout_command(kind):
            try:
                signed_out = _logout(kind, who(kind, sign_in)).returncode == 0
            except (OSError, subprocess.SubprocessError):
                signed_out = False
        removed = model_endpoints.delete_sign_in_endpoints(sign_in)
        data = _load()
        data["sign_ins"] = [s for s in data.get("sign_ins", []) if not (s.get("kind") == kind and s["id"] == sign_in)]
        if data.get("default", {}).get(kind) == sign_in:
            data["default"][kind] = FIRST
        _save(data)
        if folder.is_dir():
            shutil.rmtree(folder, ignore_errors=True)
    return {"ok": True, "removed_connections": removed, "folder_left": folder.is_dir(), "signed_out": signed_out}


# -- What each sign-in shows in Settings: read from the CLI's own files, never a token returned ------------

def _read(path: Path) -> dict:
    try:
        if path.stat().st_size > 1024 * 1024:
            return {}
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _jwt_claims(token) -> dict:
    """The claims of an id token, for its email and plan only; not verified, never used to sign in."""
    try:
        payload = token.split(".")[1]
        data = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
        return data if isinstance(data, dict) else {}
    except (AttributeError, IndexError, ValueError):
        return {}


PLANS = {"max": "Max", "pro": "Pro", "team": "Team", "enterprise": "Enterprise", "free": "Free", "plus": "Plus",
         "business": "Business", "edu": "Edu"}


def _plan(value) -> Optional[str]:
    return PLANS.get(str(value).lower(), str(value).title()) if isinstance(value, str) and value.strip() else None


def _text(value) -> Optional[str]:
    return value.strip()[:200] if isinstance(value, str) and value.strip() else None


def details(kind: str, sign_in: str) -> dict:
    """Signed in or not, and the email and plan the CLI keeps, when it keeps them."""
    target = who(kind, sign_in)
    if kind == "claude":
        from core import model_discovery
        # The Keychain's sign-in on a Mac, .credentials.json elsewhere (model_discovery.claude_credentials), read once.
        saved = model_discovery.claude_credentials(target)
        credentials = next((d["claudeAiOauth"] for d in saved if isinstance(d, dict) and isinstance(d.get("claudeAiOauth"), dict)), {})
        account = _read(Path(cli_env.claude_json(target))).get("oauthAccount") or {}
        signed_in = bool(model_discovery.claude_token(saved) or credentials.get("refreshToken"))
        return {"signed_in": signed_in, "email": _text(account.get("emailAddress")) if signed_in else None,
                "plan": _plan(credentials.get("subscriptionType")) if signed_in else None,
                "organization": _text(account.get("organizationName")) if signed_in else None}
    auth = _read(Path(cli_env.codex_dir(target)) / "auth.json")
    tokens = auth.get("tokens") if isinstance(auth.get("tokens"), dict) else {}
    signed_in = (isinstance(auth.get("OPENAI_API_KEY"), str) and bool(auth["OPENAI_API_KEY"].strip())) or any(
        isinstance(tokens.get(k), str) and tokens[k].strip() for k in ("access_token", "id_token"))
    claims = _jwt_claims(tokens.get("id_token"))
    openai = claims.get("https://api.openai.com/auth") if isinstance(claims.get("https://api.openai.com/auth"), dict) else {}
    api_key = not tokens and bool(signed_in)
    return {"signed_in": bool(signed_in), "email": _text(claims.get("email")) if signed_in else None,
            "plan": "API key" if api_key else (_plan(openai.get("chatgpt_plan_type")) if signed_in else None),
            "organization": None}


def usage(kind: str, sign_in: str, force: bool = False) -> dict:
    """This sign-in's own 5-hour and weekly limits, as the usage rings read them."""
    from core import quota_usage
    return quota_usage.sign_in_reading(kind, who(kind, sign_in), force=force)


# -- Signing out runs the CLI's own command in that sign-in's folder ---------------------------------------

def _logout_command(kind: str) -> list[str]:
    if kind == "claude":
        from services.model_setup import _claude_path
        path, _ = _claude_path()
        return [path, "auth", "logout"] if path else []
    from core.codex_cli import find_codex
    path = find_codex()
    return [path, "logout"] if path else []


def sign_out(kind: str, sign_in: str) -> dict:
    """Sign this one sign-in out with the CLI's own logout, pointed at its folder only."""
    kind = _kind(kind)
    target = who(kind, sign_in)
    command = _logout_command(kind)
    if not command:
        raise ValueError("The sign-in app is not installed on this computer.")
    folder = folder_of(kind, sign_in)
    with lock_for(folder):
        try:
            result = _logout(kind, target)
        except (OSError, subprocess.SubprocessError) as error:
            raise ValueError("Signing out did not finish. Try again.") from error
    return {"ok": result.returncode == 0, **details(kind, sign_in)}


def _logout(kind: str, target) -> subprocess.CompletedProcess:
    """The CLI's own logout, run in one sign-in's folder only. The caller holds that folder's lock."""
    return subprocess.run(_logout_command(kind), env=cli_env.env_for(target), stdin=subprocess.DEVNULL,
                          capture_output=True, timeout=30, shell=False,
                          creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
