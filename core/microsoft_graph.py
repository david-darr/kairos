"""Owner-scoped Microsoft 365 / Outlook accounts through Microsoft Graph (David, 2026-12-03: "add our
outlook/microsoft accounts ... my @example.edu and @work.example accounts ... calendar, files, emails").

Mirrors core/google_workspace.py. The app registration (Application (client) ID and tenant, default "common") is the
install's, set by an admin in Settings > Connectors; it is the person's own free registration in the Azure portal
(docs/microsoft-365-setup.md), a public client, so there is no secret. Each Kairos profile keeps its own accounts in
its own folder (microsoft_accounts.json): opaque ids, encrypted tokens, the Kairos user who owns each one. Nothing
here ever returns a token.

Sign-in is the Microsoft identity platform's authorization code flow with PKCE to a loopback redirect, or the device
code flow when a browser redirect cannot reach this computer. Work or school (Entra ID) and personal accounts alike.
Permissions are delegated only and asked for per capability, least first (CAPABILITIES): reading mail, calendar and
files at sign-in; writing, sending and file changes only when the person turns that switch on (incremental consent).
A tenant that blocks user consent (AADSTS65001, 90094 and the like) leaves a plain "needs admin approval" note that
names the account, for the screen to show.

Graph calls go through request(): fixed host, checked path, one refresh-and-retry on 401, a bot's change re-checked
right before it goes (core/bot_policy.py). TRANSPORT lets a test stand in for Microsoft entirely.
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import os
import re
import secrets
import threading
import time
from contextlib import contextmanager
from typing import Optional
from urllib.parse import quote, unquote, urlencode, urlsplit

import httpx

from core.accounts import same_person
from core.atomic_io import read_json, write_json_atomic
from core.constants import DATA_DIR
from core.secret_storage import decrypt, encrypt

FILE = os.path.join(DATA_DIR, "microsoft_graph.json")   # the install's app registration: client id and tenant
AUTHORITY = "https://login.microsoftonline.com"
GRAPH = "https://graph.microsoft.com/v1.0"
GRAPH_PREFIX = "https://graph.microsoft.com/"
PERSONAL_TENANT = "9188040d-6c67-4c5b-b112-36a304b66dad"   # every personal (Outlook.com) account's tenant id
BASE_SCOPES = ("openid", "profile", "offline_access", "User.Read")
# Each switch and the one delegated permission it asks for. Holding the wider permission covers the narrower switch.
CAPABILITIES = {
    "mail_read": "Mail.Read", "mail_write": "Mail.ReadWrite", "mail_send": "Mail.Send",
    "calendar_read": "Calendars.Read", "calendar_write": "Calendars.ReadWrite",
    "files_read": "Files.Read.All", "files_write": "Files.ReadWrite.All", "contacts_read": "Contacts.Read",
}
_COVERS = {"mail_read": {"mail.read", "mail.readwrite"}, "mail_write": {"mail.readwrite"}, "mail_send": {"mail.send"},
           "calendar_read": {"calendars.read", "calendars.readwrite"}, "calendar_write": {"calendars.readwrite"},
           "files_read": {"files.read", "files.read.all", "files.readwrite", "files.readwrite.all"},
           "files_write": {"files.readwrite", "files.readwrite.all"}, "contacts_read": {"contacts.read", "contacts.readwrite"}}
FIRST_SIGN_IN = ("mail_read", "calendar_read", "files_read")
CAPABILITY_WORDS = {"mail_read": "read mail", "mail_write": "save drafts and organise mail", "mail_send": "send mail",
                    "calendar_read": "read the calendar", "calendar_write": "change the calendar",
                    "files_read": "read OneDrive and SharePoint files", "files_write": "change OneDrive and SharePoint files",
                    "contacts_read": "read contacts"}
# Microsoft's codes for "this organization must approve the app first" (or must assign the person to it).
ADMIN_CODES = ("AADSTS65001", "AADSTS90094", "AADSTS90095", "AADSTS90099", "AADSTS50105", "AADSTS900941",
               "AADSTS65005")
MAX_DOWNLOAD = 25 * 1024 * 1024
SIMPLE_UPLOAD = 4 * 1024 * 1024
INLINE_ATTACHMENTS = 3 * 1024 * 1024        # sendMail takes attachments inline up to about this; larger go up in chunks
CHUNK = 320 * 1024 * 10                      # upload sessions want multiples of 320 KiB
DOWNLOAD_HOSTS = (".sharepoint.com", ".1drv.com", ".onedrive.com", ".livefilestore.com", ".files.1drv.com",
                  ".sharepoint-df.com", ".svc.ms")
TRANSPORT = None      # tests: an httpx transport that stands in for Microsoft
_pending: dict[str, dict] = {}
_devices: dict[str, dict] = {}
_refresh_locks: dict[str, asyncio.Lock] = {}
_lock = threading.RLock()
ACCOUNTS_FILE = None  # a test can point the per-profile half at its own file


class MicrosoftError(Exception):
    def __init__(self, message: str, status: int = 400, reason: str = "", retry_after: float | None = None):
        super().__init__(message)
        self.status = status
        self.reason = reason
        self.retry_after = retry_after


class MicrosoftOffline(MicrosoftError):
    def __init__(self):
        super().__init__("Microsoft can't be reached right now. Try again when the connection is back.", 503, "offline")


NOT_CONFIRMED = ("Microsoft took too long to answer, so the change could not be confirmed. It may still have been made: "
                 "look before trying again.")


@contextmanager
def _reaching_microsoft(change: bool = False):
    """`change`: what is sent changes something, so an answer that never comes leaves open whether it was made."""
    try:
        yield
    except (httpx.ReadTimeout, httpx.WriteTimeout, httpx.ReadError, httpx.WriteError, httpx.RemoteProtocolError) as error:
        if change:
            raise MicrosoftError(NOT_CONFIRMED, 504, "not_confirmed") from error
        raise MicrosoftOffline() from error
    except httpx.TransportError as error:
        raise MicrosoftOffline() from error


def _client(timeout: float = 45) -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=timeout, transport=TRANSPORT, follow_redirects=False)


# -- storage --------------------------------------------------------------------------------------------------------

def _accounts_file() -> str:
    """A new store, so it always lives in the profile's own folder: another profile never sees it."""
    from core import accounts
    return ACCOUNTS_FILE or os.path.join(accounts.account_dir(), "microsoft_accounts.json")


def _app() -> dict:
    return read_json(FILE, {})


def _load() -> dict:
    with _lock:
        data = read_json(_accounts_file(), {})
        data.setdefault("accounts", {})
        data.setdefault("blocked", [])
        return data


def _save(data: dict) -> None:
    with _lock:
        write_json_atomic(_accounts_file(), {"accounts": data.get("accounts") or {}, "blocked": data.get("blocked") or [],
                                              "defaults": data.get("defaults") or {}})


def configured() -> bool:
    return bool(_app().get("client_id"))


def app_settings() -> dict:
    app = _app()
    return {"client_id": app.get("client_id") or "", "tenant": app.get("tenant") or "common"}


_GUID = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")
_TENANT = re.compile(r"(common|organizations|consumers|[0-9a-fA-F-]{36}|[A-Za-z0-9-]{1,63}(\.[A-Za-z0-9-]{1,63}){1,5})")


def configure(client_id: str, tenant: str = "common", user: str | None = None) -> dict:
    """Save the app registration (admin). A different client id forgets every token made for the old one."""
    client_id, tenant = (client_id or "").strip(), (tenant or "common").strip() or "common"
    if not _GUID.fullmatch(client_id):
        raise MicrosoftError("Enter the Application (client) ID from the app's Overview page in the Azure portal: "
                             "a GUID like 1a2b3c4d-....")
    if not _TENANT.fullmatch(tenant):
        raise MicrosoftError("Tenant is common, organizations, consumers, a tenant ID or a domain like example.edu.")
    with _lock:
        app = _app()
        if app.get("client_id") and app.get("client_id") != client_id:
            data = _load()
            data["accounts"], data["blocked"] = {}, []
            _save(data)
            _pending.clear()
            _devices.clear()
            _refresh_locks.clear()
        write_json_atomic(FILE, {"client_id": client_id, "tenant": tenant.lower()})
    return status(user)


# -- which accounts ---------------------------------------------------------------------------------------------------

def _norm(scope: str) -> str:
    scope = str(scope or "").strip()
    if scope.lower().startswith(GRAPH_PREFIX):
        scope = scope[len(GRAPH_PREFIX):]
    return scope.lower()


def has(item: dict, capability: str) -> bool:
    """Microsoft granted the permission behind this switch."""
    granted = {_norm(s) for s in item.get("granted_scopes") or []}
    return bool(granted & _COVERS[capability])


def chosen(item: dict) -> set:
    """The switches the person turned on (review M1, 2026-12-03): kept apart from what Microsoft grants, because
    Microsoft's token answer lists every permission already consented for the app (an admin's tenant-wide consent
    included), not only those asked for. A record from before this field keeps only the reading switches it had."""
    if "chosen" in item:
        return set(item.get("chosen") or [])
    return {c for c in FIRST_SIGN_IN if c not in (item.get("off") or [])}


def allowed(item: dict, capability: str) -> bool:
    """On only when Microsoft granted it and the person chose it for this account."""
    return has(item, capability) and capability in chosen(item)


def _mine(data: dict, user: str | None) -> list[dict]:
    items = sorted((data.get("accounts") or {}).values(), key=lambda item: item.get("added_at") or 0)
    from core import accounts
    return accounts.own_accounts(items, user)


def owns(user: str | None, ident: str) -> bool:
    from core import accounts
    return bool(accounts.own_accounts([(_load().get("accounts") or {}).get(ident) or {}], user))


def resolve_account(user: str | None, account: str | None = None, capability: str | None = None) -> str:
    """The account a request uses: the one named (its id or address), only if this user owns it; else their default,
    else their first one that can do `capability`. Unknown and someone else's get the same refusal."""
    from core import older_accounts
    data = _load()
    mine = _mine(data, user)
    if account:
        wanted = str(account).strip().lower()
        match = next((item for item in mine if item["id"] == account or (item.get("email") or "").lower() == wanted), None)
        if match is None:
            raise MicrosoftError(older_accounts.left_out(user, lambda: _mine(data, user), account) or "Unknown Microsoft account", 404)
        return match["id"]
    if not mine:
        raise MicrosoftError(older_accounts.left_out(user, lambda: _mine(data, user)) or "Connect a Microsoft account in Library > Microsoft 365 first", 401)
    from core import accounts
    can = [item for item in mine if capability is None or allowed(item, capability)]
    # Their choice, else one connected since sign-in was turned on: an older one never steps in for one that is switched off.
    now = [item for item in mine if not accounts.older(item, user)] or mine
    return accounts.usual_account(can, user, data.get("defaults")) or next((i for i in now if i in can), now[0])["id"]


def record(ident: str) -> dict:
    return dict((_load().get("accounts") or {}).get(ident) or {})


def label(ident: str) -> str:
    return record(ident).get("email") or "that Microsoft account"


def require(user: str | None, account: str | None, capability: str) -> str:
    """The account to use for a capability, refusing with plain words when it is off or never granted."""
    ident = resolve_account(user, account, capability)
    item = record(ident)
    if item.get("needs_admin") and capability in (item["needs_admin"].get("capabilities") or []):
        raise MicrosoftError(item["needs_admin"]["message"], 403, "admin_consent")
    if not allowed(item, capability):
        what = CAPABILITY_WORDS[capability]
        state = "is switched off" if has(item, capability) else "has not been allowed yet"
        raise MicrosoftError(f"Letting Kairos {what} {state} for {item.get('email')}. Turn it on in Library > "
                             "Microsoft 365.", 403, "switched_off")
    return ident


def _public(item: dict, chosen: str | None) -> dict:
    return {"id": item["id"], "email": item.get("email"), "name": item.get("name") or "", "kind": item.get("kind") or "",
            "default": item["id"] == chosen, "error": item.get("error"), "needs_admin": item.get("needs_admin"),
            "switches": {cap: {"on": allowed(item, cap), "granted": has(item, cap)} for cap in CAPABILITIES}}


def status(user: str | None = None) -> dict:
    data = _load()
    mine = _mine(data, user)
    chosen = None
    if mine:
        chosen = resolve_account(user)
    return {"configured": configured(), **app_settings(), "connected": bool(mine),
            "accounts": [_public(item, chosen) for item in mine],
            "blocked": [note for note in data.get("blocked") or [] if same_person(note.get("owner"), user)],
            "capabilities": {cap: {"permission": scope, "words": CAPABILITY_WORDS[cap]} for cap, scope in CAPABILITIES.items()}}


def accounts_for(user: str | None) -> list[dict]:
    """[{id, email, error}] for the connections list and bot Access; never a token."""
    return [{"id": item["id"], "email": item.get("email"), "error": item.get("error") or
             ((item.get("needs_admin") or {}).get("message"))} for item in _mine(_load(), user)]


def set_default(account: str, user: str | None) -> dict:
    with _lock:
        ident = resolve_account(user, account)
        data = _load()
        data.setdefault("defaults", {})[user] = ident
        _save(data)
    return status(user)


def set_switch(account: str, capability: str, enabled: bool, user: str | None) -> dict:
    """Turn one switch on (only once Microsoft holds that permission; the route starts a sign-in otherwise) or off.
    The choice is kept here; Microsoft keeps the grant until the person removes it on their account page."""
    if capability not in CAPABILITIES:
        raise MicrosoftError("Unknown Microsoft permission")
    with _lock:
        ident = resolve_account(user, account)
        data = _load()
        item = data["accounts"][ident]
        picked = chosen(item) - {capability}
        if enabled and not has(item, capability):
            raise MicrosoftError("Give Kairos that permission for this account first", 409)
        if enabled:
            picked.add(capability)
        item["chosen"] = sorted(picked)
        item.pop("off", None)
        _save(data)
    return status(user)


def disconnect(account: str, user: str | None) -> dict:
    from core import accounts
    with _lock:
        ident = resolve_account(user, account)
        data = _load()
        accounts.forget(data["accounts"], ident, user)
        if (data.get("defaults") or {}).get(user) == ident:
            data["defaults"].pop(user, None)
        _refresh_locks.pop(ident, None)
        _save(data)
    from services.front_desk_access import disconnected
    disconnected(user, "microsoft", ident)
    return status(user)


def dismiss_blocked(note_id: str, user: str | None) -> dict:
    with _lock:
        data = _load()
        kept = [n for n in data.get("blocked") or [] if not (n.get("id") == note_id and same_person(n.get("owner"), user))]
        if len(kept) == len(data.get("blocked") or []):
            raise MicrosoftError("Unknown note", 404)   # someone else's note is unknown too
        data["blocked"] = kept
        _save(data)
    return status(user)


# -- consent errors ---------------------------------------------------------------------------------------------------

def admin_code(*texts) -> str | None:
    """The AADSTS code in Microsoft's error, when it says an administrator must approve the app first."""
    joined = " ".join(str(t or "") for t in texts)
    for code in ADMIN_CODES:
        if re.search(rf"\b{code}\b", joined):
            return code
    return None


def _admin_message(who: str, capabilities, code: str) -> str:
    what = ", ".join(CAPABILITY_WORDS[c] for c in capabilities if c in CAPABILITY_WORDS) or "use this account"
    shown = f" (Microsoft code {code})" if code.startswith("AADSTS") else ""
    return (f"Needs admin approval: {who}'s organization lets only an administrator approve apps, so Kairos can't "
            f"{what} yet{shown}. Ask its IT help desk to grant admin consent for your Kairos app registration, then "
            f"connect again.")


def _note_blocked(owner, who: str, capabilities, code: str, account_id: str | None, tenant: str = "",
                  source: str = "sign_in") -> MicrosoftError:
    message = _admin_message(who, capabilities, code)
    with _lock:
        data = _load()
        if account_id and account_id in data["accounts"]:
            data["accounts"][account_id]["needs_admin"] = {"capabilities": list(capabilities), "code": code,
                                                           "message": message, "at": time.time(), "source": source}
        else:
            notes = [n for n in data.get("blocked") or [] if not (same_person(n.get("owner"), owner) and n.get("who") == who)]
            notes.append({"id": "blk_" + secrets.token_urlsafe(8), "owner": owner, "who": who, "code": code,
                          "capabilities": list(capabilities), "tenant": tenant, "message": message, "at": time.time()})
            data["blocked"] = notes[-10:]
        _save(data)
    return MicrosoftError(message, 403, "admin_consent")


# -- sign-in ----------------------------------------------------------------------------------------------------------

_REDIRECT = re.compile(r"http://(localhost|127\.0\.0\.1):\d{2,5}/api/microsoft/oauth/callback")


def _scopes(capabilities) -> list[str]:
    return list(dict.fromkeys([*BASE_SCOPES, *(CAPABILITIES[c] for c in capabilities)]))


def _wanted(capabilities, account_id: str | None) -> list[str]:
    capabilities = [c for c in (capabilities or FIRST_SIGN_IN) if c in CAPABILITIES]
    if not capabilities:
        raise MicrosoftError("Choose what Kairos may do with this account")
    if account_id:   # keep what the account already allows, so a reconnect never quietly drops a permission
        item = record(account_id)
        capabilities = [*capabilities, *(c for c in CAPABILITIES if allowed(item, c))]
    return list(dict.fromkeys(capabilities))


def pending_account(state: str):
    """The Kairos profile that started a sign-in, for the callback, which nobody is signed in to."""
    return (_pending.get(state) or {}).get("kairos_account")


def _hint(value) -> str | None:
    value = str(value or "").strip()
    if not value:
        return None
    if len(value) > 254 or not re.fullmatch(r"[^\s@<>\"]+@[^\s@<>\"]+\.[^\s@<>\"]+", value):
        raise MicrosoftError("Enter the account's address, like name@example.edu, or leave it empty")
    return value


def start_sign_in(redirect_uri: str, owner: str | None, capabilities=None, account_id: str | None = None,
                  login_hint: str | None = None, *, then=None) -> str:
    """The Microsoft sign-in page's address (PKCE). `account_id` reconnects, or adds permissions to, that account; it
    must be the owner's own and must sign in as the same address."""
    app = _app()
    if not app.get("client_id"):
        raise MicrosoftError("Add your Microsoft app's Application (client) ID in Settings > Connectors first", 409)
    if not _REDIRECT.fullmatch(redirect_uri or ""):
        raise MicrosoftError("Microsoft sign-in must start on this computer")
    if account_id:
        account_id = resolve_account(owner, account_id)
    capabilities = _wanted(capabilities, account_id)
    hint = _hint(login_hint) or (record(account_id).get("email") if account_id else None)
    from core import accounts
    state, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode("ascii")
    for stale, item in list(_pending.items()):
        if item["expires"] < time.time():
            _pending.pop(stale, None)
    _pending[state] = {"verifier": verifier, "expires": time.time() + 600, "owner": owner, "account": account_id,
                       "capabilities": capabilities, "client_id": app["client_id"], "redirect": redirect_uri,
                       "hint": hint, "kairos_account": accounts.effective_account(), "then": then}
    params = {"client_id": app["client_id"], "response_type": "code", "redirect_uri": redirect_uri,
              "response_mode": "query", "scope": " ".join(_scopes(capabilities)), "state": state,
              "code_challenge": challenge, "code_challenge_method": "S256", "prompt": "select_account"}
    if hint:
        params["login_hint"] = hint
    return f"{AUTHORITY}/{quote(app.get('tenant') or 'common')}/oauth2/v2.0/authorize?" + urlencode(params)


async def finish_sign_in(state: str, code: str | None, error: str | None = None, description: str | None = None) -> str:
    pending = _pending.pop(state, None)
    if not pending or pending["expires"] < time.time():
        raise MicrosoftError("This sign-in request expired or was not started here")
    who = pending.get("hint") or "This Microsoft account"
    if error or not code:
        blocked = admin_code(error, description)
        if blocked:
            raise _note_blocked(pending["owner"], who, pending["capabilities"], blocked, pending.get("account"))
        raise MicrosoftError("Microsoft sign-in was cancelled or denied")
    body = {"client_id": pending["client_id"], "grant_type": "authorization_code", "code": code,
            "redirect_uri": pending["redirect"], "code_verifier": pending["verifier"],
            "scope": " ".join(_scopes(pending["capabilities"]))}
    tokens = await _token_call(body, pending, who)
    return await _save_sign_in(pending, tokens)


async def _token_call(body: dict, pending: dict, who: str) -> dict:
    tenant = _app().get("tenant") or "common"
    async with _client(30) as client:
        with _reaching_microsoft():
            response = await client.post(f"{AUTHORITY}/{quote(tenant)}/oauth2/v2.0/token", data=body)
    try:
        tokens = response.json()
    except ValueError:
        tokens = {}
    if response.status_code >= 400 or "error" in tokens:
        blocked = admin_code(tokens.get("error"), tokens.get("error_description"), tokens.get("error_codes"))
        if blocked:
            raise _note_blocked(pending["owner"], who, pending["capabilities"], blocked, pending.get("account"))
        raise MicrosoftError(_plain_token_error(tokens), response.status_code if response.status_code >= 400 else 400,
                             str(tokens.get("error") or ""))
    return tokens


def _plain_token_error(tokens: dict) -> str:
    error = str(tokens.get("error") or "")
    if error == "invalid_client":
        return ("Microsoft did not accept the app registration. Check that its Application (client) ID is right and that "
                "\"Allow public client flows\" is on, then connect again.")
    if error == "invalid_grant":
        return "Microsoft rejected the sign-in code. Connect again."
    return "Microsoft did not finish the sign-in. Connect again."


def _claims(id_token) -> dict:
    """The id token's claims, read only to show the account's kind; never trusted for access (the token came straight
    from Microsoft over TLS in exchange for this sign-in's code)."""
    try:
        part = str(id_token or "").split(".")[1]
        return json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))
    except (IndexError, ValueError):
        return {}


async def _save_sign_in(pending: dict, tokens: dict) -> str:
    refresh, access = tokens.get("refresh_token"), tokens.get("access_token")
    if not refresh or not access:
        raise MicrosoftError("Microsoft did not return an offline sign-in; connect again and accept the permissions", 502)
    async with _client(30) as client:
        with _reaching_microsoft():
            me = await client.get(GRAPH + "/me", params={"$select": "id,displayName,mail,userPrincipalName"},
                                  headers={"Authorization": f"Bearer {access}"})
    profile = me.json() if me.is_success else {}
    address = profile.get("mail") or profile.get("userPrincipalName")
    if not address:
        raise MicrosoftError("Could not read the Microsoft account's address; sign in again", 502)
    claims = _claims(tokens.get("id_token"))
    owner = pending["owner"]
    from core import accounts
    with _lock:
        data = _load()
        named = data["accounts"].get(pending.get("account") or "")
        if pending.get("account") and named is None:
            raise MicrosoftError("That Microsoft account was disconnected while signing in", 409)
        if named is not None and (named.get("email") or "").lower() != address.lower():
            raise MicrosoftError(f"Signed in as {address}, not {named.get('email')}. Choose that account to reconnect it", 409)
        if _app().get("client_id") != pending["client_id"]:
            raise MicrosoftError("The Microsoft app registration changed during sign-in; sign in again", 409)
        account = named or next((item for item in _mine(data, owner) if (item.get("email") or "").lower()
                                 == address.lower()), None)
        if account is None:
            ident = "msa_" + secrets.token_urlsafe(12)
            account = data["accounts"][ident] = {"id": ident, "owner": owner, "added_at": time.time(), "chosen": []}
        granted = [_norm(s) for s in str(tokens.get("scope") or "").split()]
        granted = list(dict.fromkeys([*(account.get("granted_scopes") or []), *granted]))
        tenant = str(claims.get("tid") or "")
        account.update(email=address, name=str(profile.get("displayName") or "")[:120], granted_scopes=granted,
                       graph_user_id=profile.get("id"),
                       refresh_token=encrypt(refresh), access_token=encrypt(access),
                       expires_at=time.time() + int(tokens.get("expires_in") or 3600), tenant_id=tenant,
                       kind="personal" if tenant == PERSONAL_TENANT else "work" if tenant else "")
        # Only what this sign-in asked for comes on, whatever else Microsoft says the app holds (review M1).
        account["chosen"] = sorted(chosen(account) | set(pending["capabilities"]))
        account.pop("off", None)
        account["client_id"] = pending["client_id"]
        if accounts.older(account, owner):
            account["again"] = owner    # one from before sign-in was turned on: they signed in to it again
        for key in ("error", "needs_admin"):
            account.pop(key, None)
        data["blocked"] = [n for n in data.get("blocked") or [] if not (same_person(n.get("owner"), owner) and
                           str(n.get("who") or "").lower() in (address.lower(), str(pending.get("hint") or "").lower()))]
        _save(data)
        ident = account["id"]
    if pending.get("then"):
        pending["then"](ident)
    return address


# Device code: for when Microsoft's page cannot send the browser back to this computer.

def _need_app() -> None:
    if not configured():
        raise MicrosoftError("Add your Microsoft app's Application (client) ID in Settings > Connectors first", 409)


async def start_device_code(owner: str | None, capabilities=None, account_id: str | None = None,
                            login_hint: str | None = None) -> dict:
    """Start a device-code sign-in: the person opens Microsoft's page anywhere and types the short code. Returns the
    code and page to show, and an id this owner polls; never the device code itself."""
    _need_app()
    app = _app()
    if account_id:
        account_id = resolve_account(owner, account_id)
    capabilities = _wanted(capabilities, account_id)
    from core import accounts
    async with _client(30) as client:
        with _reaching_microsoft():
            response = await client.post(f"{AUTHORITY}/{quote(app.get('tenant') or 'common')}/oauth2/v2.0/devicecode",
                                         data={"client_id": app["client_id"], "scope": " ".join(_scopes(capabilities))})
    answer = response.json() if response.content else {}
    if response.status_code >= 400 or not answer.get("device_code"):
        if str(answer.get("error")) == "invalid_client" or "AADSTS7000218" in str(answer.get("error_description")):
            raise MicrosoftError("Turn on \"Allow public client flows\" in the app registration's Authentication page, "
                                 "then try the code sign-in again.", 409)
        raise MicrosoftError("Microsoft did not start a code sign-in. Try the browser sign-in instead.", 502)
    ident = "dev_" + secrets.token_urlsafe(12)
    for stale, item in list(_devices.items()):
        if item["expires"] < time.time():
            _devices.pop(stale, None)
    _devices[ident] = {"device_code": answer["device_code"], "owner": owner, "account": account_id,
                       "capabilities": capabilities, "client_id": app["client_id"], "hint": _hint(login_hint),
                       "interval": max(int(answer.get("interval") or 5), 1), "next": 0.0,
                       "expires": time.time() + int(answer.get("expires_in") or 900),
                       "kairos_account": accounts.effective_account()}
    return {"id": ident, "user_code": str(answer.get("user_code") or "")[:20],
            "verification_uri": str(answer.get("verification_uri") or "https://microsoft.com/devicelogin")[:200],
            "expires_in": int(answer.get("expires_in") or 900), "interval": _devices[ident]["interval"]}


async def poll_device_code(ident: str, owner: str | None) -> dict:
    """{"state": "waiting" | "done", "email"}; a refusal raises. Only the owner who started it may poll it."""
    pending = _devices.get(ident)
    if not pending or pending["owner"] != owner:
        raise MicrosoftError("Unknown code sign-in", 404)
    if pending["expires"] < time.time():
        _devices.pop(ident, None)
        raise MicrosoftError("The code expired before it was used. Start again.", 410)
    if time.time() < pending["next"]:
        return {"state": "waiting"}
    pending["next"] = time.time() + pending["interval"]
    tenant = _app().get("tenant") or "common"
    async with _client(30) as client:
        with _reaching_microsoft():
            response = await client.post(f"{AUTHORITY}/{quote(tenant)}/oauth2/v2.0/token", data={
                "client_id": pending["client_id"], "device_code": pending["device_code"],
                "grant_type": "urn:ietf:params:oauth:grant-type:device_code"})
    tokens = response.json() if response.content else {}
    error = str(tokens.get("error") or "")
    if error in ("authorization_pending", "slow_down"):
        if error == "slow_down":
            pending["interval"] += 5
        return {"state": "waiting"}
    _devices.pop(ident, None)
    who = pending.get("hint") or "This Microsoft account"
    if error:
        blocked = admin_code(error, tokens.get("error_description"), tokens.get("error_codes"))
        if blocked:
            raise _note_blocked(owner, who, pending["capabilities"], blocked, pending.get("account"))
        if error == "expired_token":
            raise MicrosoftError("The code expired before it was used. Start again.", 410)
        if error in ("authorization_declined", "access_denied"):
            raise MicrosoftError("The sign-in was declined on Microsoft's page.", 403)
        raise MicrosoftError(_plain_token_error(tokens), 400, error)
    return {"state": "done", "email": await _save_sign_in(pending, tokens)}


# -- tokens and requests ----------------------------------------------------------------------------------------------

def _mark(ident: str, **fields) -> None:
    with _lock:
        data = _load()
        account = data["accounts"].get(ident)
        if account is None:
            return
        for key, value in fields.items():
            if value is None:
                account.pop(key, None)
            else:
                account[key] = value
        _save(data)


async def _token(ident: str, force: bool = False) -> str:
    from core.front_desk_read_scope import recheck

    stale = record(ident).get("access_token")
    async with _refresh_locks.setdefault(ident, asyncio.Lock()):
        account = record(ident)
        if not account or not account.get("refresh_token"):
            raise MicrosoftError("Connect a Microsoft account in Library > Microsoft 365 first", 401)
        if (account.get("access_token") and (account.get("expires_at") or 0) > time.time() + 90
                and (not force or account["access_token"] != stale)):
            return decrypt(account["access_token"])
        app = _app()
        if not app.get("client_id"):
            raise MicrosoftError("Add your Microsoft app's Application (client) ID in Settings > Connectors first", 409)
        if account.get("client_id") and account["client_id"] != app["client_id"]:   # review N1
            _mark(ident, error="The Microsoft app registration changed, so this sign-in no longer works. Reconnect this account.")
            raise MicrosoftError(f"The Microsoft app registration changed; reconnect {account.get('email')} in Library", 401)
        scopes = list(dict.fromkeys([*BASE_SCOPES, *(CAPABILITIES[c] for c in CAPABILITIES if has(account, c))]))
        async with _client(30) as client:
            with _reaching_microsoft():
                recheck()
                response = await client.post(f"{AUTHORITY}/{quote(app.get('tenant') or 'common')}/oauth2/v2.0/token",
                                             data={"client_id": app["client_id"], "grant_type": "refresh_token",
                                                   "refresh_token": decrypt(account["refresh_token"]),
                                                   "scope": " ".join(scopes)})
        now = record(ident)
        if not now.get("refresh_token"):
            raise MicrosoftError("That Microsoft account was disconnected. Connect it again in Library > Microsoft 365 first", 401)
        if now["refresh_token"] != account["refresh_token"]:
            return decrypt(now["access_token"])     # they signed in again meanwhile: what comes back for the old sign-in is not about it
        tokens = response.json() if response.content else {}
        if response.status_code >= 400 or not tokens.get("access_token"):
            blocked = admin_code(tokens.get("error_description"), tokens.get("error_codes"))
            if blocked:
                granted = [c for c in CAPABILITIES if has(account, c)]
                raise _note_blocked(account.get("owner"), account.get("email") or "This account", granted, blocked, ident,
                                    source="refresh")
            _mark(ident, error="Microsoft sign-in expired or was revoked. Reconnect this account.")
            raise MicrosoftError(f"The Microsoft sign-in for {account.get('email')} expired; reconnect it in Library", 401)
        fields = {"access_token": encrypt(tokens["access_token"]), "error": None,
                  "expires_at": time.time() + int(tokens.get("expires_in") or 3600)}
        if (account.get("needs_admin") or {}).get("source") == "refresh":
            fields["needs_admin"] = None   # the organization approved it again
        if tokens.get("refresh_token"):   # Microsoft rotates refresh tokens: keep the newest
            fields["refresh_token"] = encrypt(tokens["refresh_token"])
        if tokens.get("scope"):
            fields["granted_scopes"] = list(dict.fromkeys(_norm(s) for s in str(tokens["scope"]).split()))
        _mark(ident, **fields)
        return tokens["access_token"]


def _check_path(path: str) -> None:
    decoded = path
    for _ in range(3):
        decoded = unquote(decoded)
    if (not path.startswith("/") or "//" in decoded or any(part in (".", "..") for part in decoded.split("/"))
            or "\\" in decoded or any(ord(c) < 32 for c in decoded) or "?" in path or "#" in path):
        raise MicrosoftError("Invalid Microsoft Graph request")


def _seg(value, what: str = "id") -> str:
    """One path segment from an id Graph gave: bounded, no control characters, URL-encoded whole."""
    if not isinstance(value, str) or not value or len(value) > 1024 or any(ord(c) < 32 for c in value) or value in (".", ".."):
        raise MicrosoftError(f"Invalid Microsoft {what}")
    return quote(value, safe="")


def request_kind(method: str, path: str, body=None) -> str | None:
    """What a bot's Graph change is, for the last check's spend rule: inverted as for Google. Safe edits in the
    person's own mailbox, calendar and files are None; deletions are destructive; anything that reaches other people
    (a send, a reply, an invitation, a share, a link) or is not listed is a send."""
    from core import bot_policy
    method, tail = method.upper(), path.rstrip("/")
    body = body if isinstance(body, dict) else {}
    if method == "GET":
        return None
    if method == "DELETE":
        return bot_policy.DESTRUCTIVE
    if tail == "/search/query":
        return None
    if re.search(r"/(sendMail|send|invite|createLink|forward|reply|replyAll)$", tail):
        return bot_policy.OUTBOUND
    if re.search(r"/events(/[^/]+)?$", tail):
        return None if not body.get("attendees") else bot_policy.OUTBOUND
    if re.search(r"/messages(/[^/]+)?(/attachments(/createUploadSession)?|/move|/createReply)?$", tail):
        return None
    if "/drive" in tail or tail.startswith("/drives/"):
        return None
    return bot_policy.OUTBOUND


def _bot_still_allowed(kind) -> None:
    from core import bot_policy
    problem = bot_policy.still_allowed(kind)
    if problem:
        raise MicrosoftError(problem, 409)


def _graph_error(response: httpx.Response, ident: str) -> MicrosoftError:
    try:
        error = response.json().get("error") or {}
        code, detail = str(error.get("code") or ""), str(error.get("message") or "")[:250]
    except (ValueError, AttributeError):
        code, detail = "", response.text[:250]
    wait = None
    try:
        wait = float(response.headers.get("retry-after")) if response.headers.get("retry-after") else None
    except ValueError:
        pass
    if response.status_code == 403 or code in ("ErrorAccessDenied", "Authorization_RequestDenied", "accessDenied"):
        return MicrosoftError(f"Microsoft refused this for {label(ident)}: {detail or 'access denied'}. If it is a "
                              "permission Kairos has not asked for, turn its switch on in Library > Microsoft 365.",
                              403, code)
    if response.status_code == 404:
        return MicrosoftError("Microsoft found nothing there: it was moved or deleted, or the id is wrong.", 404, code)
    if response.status_code == 429:
        return MicrosoftError("Microsoft asked Kairos to slow down. Try again in a minute.", 429, code, wait)
    return MicrosoftError(f"Microsoft Graph: {detail or response.status_code}", response.status_code, code, wait)


async def request(method: str, path: str, *, account: str, params: dict | None = None, body=None,
                  content: bytes | None = None, content_type: str | None = None, raw: bool = False,
                  headers: dict | None = None, timeout: float = 45):
    """One Graph call for one account (its id, already resolved for its owner)."""
    from core.front_desk_read_scope import recheck

    _check_path(path)
    before = None
    if method.upper() != "GET":
        kind = request_kind(method, path, body)
        before = lambda: _bot_still_allowed(kind)  # noqa: E731
    for retry in range(2):
        token = await _token(account, force=bool(retry))
        if before:
            before()
        sent = {"Authorization": f"Bearer {token}", **(headers or {})}
        if content_type:
            sent["Content-Type"] = content_type
        async with _client(timeout) as client:
            with _reaching_microsoft(change=method.upper() != "GET" and path != "/search/query"):
                recheck()
                response = await client.request(method, GRAPH + path, params=params,
                                                json=body if content is None and body is not None else None,
                                                content=content, headers=sent)
        if response.status_code == 401 and retry == 0:
            continue
        if response.is_redirect:
            raise MicrosoftError("Microsoft Graph redirects are not followed", 502)
        if response.status_code >= 400:
            raise _graph_error(response, account)
        if raw:
            return response.content
        if response.status_code == 204 or not response.content:
            return {}
        if response.headers.get("content-type", "").startswith("application/json"):
            return response.json()
        return response.content
    raise MicrosoftError(f"The Microsoft sign-in for {label(account)} expired; reconnect it in Library", 401)


def _outside_url(url: str) -> str:
    """A pre-signed download or upload address Graph handed back: https, on Microsoft's file hosts only."""
    parts = urlsplit(str(url or ""))
    host = (parts.hostname or "").lower()
    if parts.scheme != "https" or parts.username or parts.password or not any(host.endswith(s) for s in DOWNLOAD_HOSTS):
        raise MicrosoftError("Microsoft gave a file address Kairos does not use", 502)
    return url


async def _download(url: str, max_bytes: int) -> bytes:
    async with _client(120) as client:
        with _reaching_microsoft():
            async with client.stream("GET", _outside_url(url)) as response:
                if response.status_code >= 400:
                    raise MicrosoftError("Microsoft did not hand over the file", response.status_code)
                data = bytearray()
                async for chunk in response.aiter_bytes():
                    data += chunk
                    if len(data) > max_bytes:
                        raise MicrosoftError("The file is larger than Kairos reads at once", 413)
                return bytes(data)


async def _upload_session(url: str, data: bytes) -> dict:
    """Send bytes to an upload session's pre-signed address in chunks (no Kairos token goes with them)."""
    url = _outside_url(url)
    result: dict = {}
    async with _client(120) as client:
        for start in range(0, max(len(data), 1), CHUNK):
            piece = data[start:start + CHUNK]
            with _reaching_microsoft(change=True):
                response = await client.put(url, content=piece, headers={
                    "Content-Length": str(len(piece)),
                    "Content-Range": f"bytes {start}-{start + len(piece) - 1}/{len(data)}"})
            if response.status_code >= 400:
                raise MicrosoftError("Microsoft stopped the upload part way", response.status_code)
            if response.content and response.headers.get("content-type", "").startswith("application/json"):
                result = response.json()
    return result


# -- mail -------------------------------------------------------------------------------------------------------------

TEXT_BODY = {"Prefer": 'outlook.body-content-type="text"'}
_FOLDERS = {"inbox": "inbox", "sent": "sentitems"}
_LIST_FIELDS = "id,subject,from,toRecipients,receivedDateTime,sentDateTime,isRead,bodyPreview,parentFolderId,isDraft,conversationId"


def _who(item) -> str:
    address = ((item or {}).get("emailAddress") or {})
    name, mail = address.get("name") or "", address.get("address") or ""
    return f"{name} <{mail}>" if name and mail and name != mail else mail or name


def _row(item: dict, folder: str) -> dict:
    date = item.get("sentDateTime") if folder == "sent" else item.get("receivedDateTime")
    return {"id": item.get("id"), "from": _who(item.get("from")), "to": ", ".join(_who(r) for r in item.get("toRecipients") or []),
            "subject": item.get("subject") or "", "date": date or item.get("receivedDateTime") or item.get("sentDateTime") or "",
            "unread": not item.get("isRead", True), "snippet": (item.get("bodyPreview") or "")[:200],
            "sent": folder == "sent", "thread_id": item.get("conversationId")}


async def mail_list(ident: str, *, folder: str = "inbox", query: str = "", since=None, unread_only: bool = False,
                    limit: int = 20) -> list[dict]:
    path = f"/me/mailFolders/{_FOLDERS[folder]}/messages" if folder in _FOLDERS else "/me/messages"
    params = {"$top": str(max(1, min(int(limit), 50))), "$select": _LIST_FIELDS}
    clean = re.sub(r'["\\]', " ", query or "").strip()
    if clean:
        params["$search"] = f'"{clean[:300]}"'   # $search can't be combined with $filter or $orderby: filtered below
    else:
        terms = []
        time_field = "sentDateTime" if folder == "sent" else "receivedDateTime"
        if since:
            terms.append(f"{time_field} ge {since.isoformat()}T00:00:00Z")
        if unread_only:
            terms.append("isRead eq false")
        if terms:
            params["$filter"] = " and ".join(terms)
        params["$orderby"] = f"{time_field} desc"
    result = await request("GET", path, account=ident, params=params)
    rows = [_row(item, folder) for item in (result.get("value") or []) if not item.get("isDraft")]
    if clean:
        if since:
            rows = [r for r in rows if r["date"][:10] >= since.isoformat()]
        if unread_only:
            rows = [r for r in rows if r["unread"]]
    return rows


async def mail_read(ident: str, message_id: str, *, thread: bool = False) -> list[dict]:
    from core.email_read import html_to_text
    select = "id,subject,from,toRecipients,ccRecipients,receivedDateTime,body,internetMessageId,conversationId,hasAttachments"
    first = await request("GET", f"/me/messages/{_seg(message_id, 'message id')}", account=ident,
                          params={"$select": select}, headers=TEXT_BODY)
    items = [first]
    if thread and first.get("conversationId"):
        convo = str(first["conversationId"]).replace("'", "''")
        found = await request("GET", "/me/messages", account=ident, headers=TEXT_BODY,
                              params={"$filter": f"conversationId eq '{convo}'", "$top": "20", "$select": select})
        items = sorted(found.get("value") or [first], key=lambda m: m.get("receivedDateTime") or "")
    out = []
    for item in items:
        body = item.get("body") or {}
        text = body.get("content") or ""
        if str(body.get("contentType") or "").lower() == "html":
            text = html_to_text(text)
        names = []
        if item.get("hasAttachments"):
            listed = await request("GET", f"/me/messages/{_seg(item['id'], 'message id')}/attachments", account=ident,
                                   params={"$select": "id,name,size,isInline"})
            names = [a.get("name") or "attachment" for a in listed.get("value") or [] if not a.get("isInline")]
        out.append({"from": _who(item.get("from")), "to": ", ".join(_who(r) for r in item.get("toRecipients") or []),
                    "cc": ", ".join(_who(r) for r in item.get("ccRecipients") or []), "subject": item.get("subject") or "",
                    "date": item.get("receivedDateTime") or "", "message_id": item.get("internetMessageId") or "",
                    "body": text, "attachments": names})
    return out


async def mail_attachment(ident: str, message_id: str, which, max_bytes: int) -> dict:
    """One file attached to a message: {name, mime, data}. `which` is its name or its number (1, 2 ...)."""
    base = f"/me/messages/{_seg(message_id, 'message id')}/attachments"
    listed = [a for a in (await request("GET", base, account=ident,
                                        params={"$select": "id,name,size,contentType,isInline"})).get("value") or []
              if not a.get("isInline")]
    chosen = None
    if isinstance(which, int) or str(which).strip().isdigit():
        number = int(str(which).strip())
        chosen = listed[number - 1] if 1 <= number <= len(listed) else None
    else:
        wanted = str(which).strip().lower()
        chosen = next((a for a in listed if (a.get("name") or "").lower() == wanted), None)
    if chosen is None:
        raise MicrosoftError("No attachment by that name or number. Attachments: "
                             + (", ".join(a.get("name") or "?" for a in listed) or "none"), 404)
    kind = str(chosen.get("@odata.type") or "")
    if kind and not kind.endswith("fileAttachment"):
        raise MicrosoftError(f"{chosen.get('name')} is an attached email or calendar item, not a file", 415)
    if int(chosen.get("size") or 0) > max_bytes:
        raise MicrosoftError(f"{chosen.get('name')} is larger than Kairos reads at once", 413)
    data = await request("GET", f"{base}/{_seg(chosen['id'], 'attachment id')}/$value", account=ident, raw=True,
                         timeout=120)
    if len(data) > max_bytes:
        raise MicrosoftError(f"{chosen.get('name')} is larger than Kairos reads at once", 413)
    return {"name": chosen.get("name") or "attachment", "mime": chosen.get("contentType") or "", "data": data}


def _recipients(addresses) -> list[dict]:
    return [{"emailAddress": {"address": a}} for a in addresses or []]


async def _attach(ident: str, message_id: str, files) -> None:
    for item in files or []:
        if len(item["data"]) <= INLINE_ATTACHMENTS:
            await request("POST", f"/me/messages/{_seg(message_id, 'message id')}/attachments", account=ident, body={
                "@odata.type": "#microsoft.graph.fileAttachment", "name": item["name"],
                "contentType": item.get("mime") or "application/octet-stream",
                "contentBytes": base64.b64encode(item["data"]).decode("ascii")})
            continue
        session = await request("POST", f"/me/messages/{_seg(message_id, 'message id')}/attachments/createUploadSession",
                                account=ident, body={"AttachmentItem": {"attachmentType": "file", "name": item["name"],
                                                                        "size": len(item["data"])}})
        await _upload_session(session.get("uploadUrl"), item["data"])


async def _find_internet_id(ident: str, internet_id: str) -> str | None:
    clean = str(internet_id or "").strip()
    if not clean or len(clean) > 998:
        return None
    safe = clean.replace("'", "''")
    found = await request("GET", "/me/messages", account=ident,
                          params={"$filter": f"internetMessageId eq '{safe}'", "$top": "1", "$select": "id"})
    rows = found.get("value") or []
    return rows[0]["id"] if rows else None


async def mail_send(ident: str, to: list[str], subject: str, body: str, *, cc: list[str] = (), in_reply_to: str | None = None,
                    attachments=None) -> dict:
    """Send from the account. A reply (in_reply_to, the original's Message-ID) goes in its thread through createReply;
    attachments past what sendMail takes inline go up through an upload session on a draft, which is then sent."""
    files = attachments or []
    message = {"subject": subject, "body": {"contentType": "Text", "content": body},
               "toRecipients": _recipients(to), "ccRecipients": _recipients(cc)}
    original = await _find_internet_id(ident, in_reply_to) if in_reply_to else None
    if not original and sum(len(f["data"]) for f in files) <= INLINE_ATTACHMENTS:
        if files:
            message["attachments"] = [{"@odata.type": "#microsoft.graph.fileAttachment", "name": f["name"],
                                       "contentType": f.get("mime") or "application/octet-stream",
                                       "contentBytes": base64.b64encode(f["data"]).decode("ascii")} for f in files]
        await request("POST", "/me/sendMail", account=ident, body={"message": message, "saveToSentItems": True}, timeout=120)
        return {"from": label(ident)}
    if original:
        draft = await request("POST", f"/me/messages/{_seg(original, 'message id')}/createReply", account=ident, body={})
        await request("PATCH", f"/me/messages/{_seg(draft['id'], 'message id')}", account=ident, body=message)
    else:
        draft = await request("POST", "/me/messages", account=ident, body=message)
    await _attach(ident, draft["id"], files)
    await request("POST", f"/me/messages/{_seg(draft['id'], 'message id')}/send", account=ident, body={}, timeout=120)
    return {"from": label(ident)}


async def mail_draft(ident: str, *, to: list[str], cc: list[str], subject: str, body: str, reply_to_id: str | None = None,
                     draft_id: str | None = None, attachments=None) -> dict:
    """Save a draft in the account's Drafts; nothing is sent. reply_to_id answers that message in its thread;
    draft_id replaces a draft (only one that is still a draft)."""
    fields = {"body": {"contentType": "Text", "content": body}}
    if subject:
        fields["subject"] = subject
    if to:
        fields["toRecipients"] = _recipients(to)
    if cc:
        fields["ccRecipients"] = _recipients(cc)
    if draft_id:
        current = await request("GET", f"/me/messages/{_seg(draft_id, 'draft id')}", account=ident,
                                params={"$select": "id,isDraft"})
        if not current.get("isDraft"):
            raise MicrosoftError("That message is not a draft, so it was not changed", 409)
        draft = await request("PATCH", f"/me/messages/{_seg(draft_id, 'draft id')}", account=ident, body=fields)
    elif reply_to_id:
        draft = await request("POST", f"/me/messages/{_seg(reply_to_id, 'message id')}/createReply", account=ident, body={})
        draft = await request("PATCH", f"/me/messages/{_seg(draft['id'], 'message id')}", account=ident, body=fields)
    else:
        draft = await request("POST", "/me/messages", account=ident, body={"subject": subject, **fields})
    await _attach(ident, draft["id"], attachments)
    return {"draft_id": draft.get("id")}


async def mail_modify(ident: str, message_id: str, action: str, category: str | None = None) -> dict:
    """mark_read, mark_unread, archive, move_to_inbox, label (an Outlook category) or unlabel. Never deletes."""
    path = f"/me/messages/{_seg(message_id, 'message id')}"
    if action in ("mark_read", "mark_unread"):
        await request("PATCH", path, account=ident, body={"isRead": action == "mark_read"})
    elif action in ("archive", "move_to_inbox"):
        await request("POST", path + "/move", account=ident,
                      body={"destinationId": "archive" if action == "archive" else "inbox"})
    elif action in ("label", "unlabel"):
        current = (await request("GET", path, account=ident, params={"$select": "categories"})).get("categories") or []
        name = " ".join(str(category or "").split())[:200]
        if not name:
            raise MicrosoftError("label names an Outlook category")
        kept = [c for c in current if c.lower() != name.lower()]
        await request("PATCH", path, account=ident, body={"categories": kept + [name] if action == "label" else kept})
    else:
        raise MicrosoftError("Unknown mail action")
    return {"done": action}


# -- calendar ---------------------------------------------------------------------------------------------------------

EVENT_FIELDS = {"subject", "body", "start", "end", "location", "attendees", "isAllDay", "showAs", "categories",
                "reminderMinutesBeforeStart", "isReminderOn", "sensitivity", "importance", "isOnlineMeeting"}
_EVENT_SELECT = ("id,subject,start,end,location,attendees,isAllDay,organizer,webLink,bodyPreview,"
                 "isCancelled,isOrganizer,showAs,responseStatus,iCalUId")


def _event_body(event) -> dict:
    if not isinstance(event, dict):
        raise MicrosoftError("event is an object with subject, start, end and the like")
    clean = {k: v for k, v in event.items() if k in EVENT_FIELDS}
    if isinstance(clean.get("body"), str):
        clean["body"] = {"contentType": "Text", "content": clean["body"][:20000]}
    if isinstance(clean.get("location"), str):
        clean["location"] = {"displayName": clean["location"][:300]}
    for key in ("start", "end"):
        if isinstance(clean.get(key), str):
            clean[key] = {"dateTime": clean[key], "timeZone": "UTC"}
    if isinstance(clean.get("attendees"), list):
        people = []
        for person in clean["attendees"][:100]:
            address = person
            if isinstance(person, dict):
                inner = person.get("emailAddress")
                address = inner.get("address") if isinstance(inner, dict) else person.get("email") or person.get("address")
            if isinstance(address, str) and "@" in address:
                people.append({"emailAddress": {"address": address.strip()}, "type": "required"})
        clean["attendees"] = people
    return clean


def _event(item: dict) -> dict:
    response = (item.get("responseStatus") or {}).get("response")
    return {"id": item.get("id"), "subject": item.get("subject") or "", "start": item.get("start"), "end": item.get("end"),
            "all_day": bool(item.get("isAllDay")), "location": (item.get("location") or {}).get("displayName") or "",
            "organizer": _who(item.get("organizer")), "attendees": [_who(a) for a in item.get("attendees") or []],
            "cancelled": bool(item.get("isCancelled")), "link": item.get("webLink") or "",
            "preview": (item.get("bodyPreview") or "")[:300], "uid": item.get("iCalUId"),
            "awaiting_reply": not item.get("isOrganizer") and response in ("none", "notResponded"),
            "free": item.get("showAs") == "free" or response == "declined"}


async def watch_contacts(ident: str) -> list[dict]:
    data = await request("GET", "/me/contacts", account=ident,
                         params={"$select": "displayName,emailAddresses", "$top": "200"})
    return [{"name": person.get("displayName", ""), "email": address.get("address", "")}
            for person in data.get("value", []) for address in person.get("emailAddresses", [])]


async def calendar_list(ident: str) -> list[dict]:
    result = await request("GET", "/me/calendars", account=ident,
                           params={"$select": "id,name,canEdit,isDefaultCalendar,owner", "$top": "100"})
    return [{"id": c.get("id"), "name": c.get("name"), "can_edit": bool(c.get("canEdit")),
             "default": bool(c.get("isDefaultCalendar")), "owner": _who({"emailAddress": c.get("owner") or {}})}
            for c in result.get("value") or []]


def _calendar_path(calendar_id: str | None) -> str:
    return "/me" if calendar_id in (None, "", "primary") else f"/me/calendars/{_seg(calendar_id, 'calendar id')}"


_STAMP = re.compile(r"\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?")


async def calendar_events(ident: str, calendar_id: str | None, start: str, end: str) -> list[dict]:
    if not _STAMP.fullmatch(str(start or "")) or not _STAMP.fullmatch(str(end or "")):
        raise MicrosoftError("start and end are ISO dates or date-times, like 2026-12-03T00:00:00Z")
    result = await request("GET", _calendar_path(calendar_id) + "/calendarView", account=ident,
                           params={"startDateTime": start, "endDateTime": end, "$top": "100", "$select": _EVENT_SELECT,
                                   "$orderby": "start/dateTime"}, headers={"Prefer": 'outlook.timezone="UTC"'})
    return [_event(item) for item in result.get("value") or []]


async def calendar_event(ident: str, event_id: str) -> dict:
    return await request("GET", f"/me/events/{_seg(event_id, 'event id')}", account=ident,
                         params={"$select": _EVENT_SELECT}, headers={"Prefer": 'outlook.timezone="UTC"'})


async def calendar_action(ident: str, action: str, *, calendar_id: str | None = None, event_id: str | None = None,
                          event=None) -> dict:
    if action == "get":
        return _event(await calendar_event(ident, event_id or ""))
    if action == "create":
        body = _event_body(event)
        if not body.get("start") or not body.get("end"):
            raise MicrosoftError("A new event needs start and end")
        made = await request("POST", (_calendar_path(calendar_id)) + "/events", account=ident, body=body)
        return _event(made)
    if action == "update":
        changed = await request("PATCH", f"/me/events/{_seg(event_id or '', 'event id')}", account=ident,
                                body=_event_body(event))
        return _event(changed)
    if action == "delete":
        await request("DELETE", f"/me/events/{_seg(event_id or '', 'event id')}", account=ident)
        return {"deleted": True}
    raise MicrosoftError("Unknown calendar action")


# -- OneDrive and SharePoint files --------------------------------------------------------------------------------------

_ITEM_FIELDS = "id,name,size,folder,file,lastModifiedDateTime,webUrl,parentReference"


def _drive(drive_id: str | None) -> str:
    return f"/drives/{_seg(drive_id, 'drive id')}" if drive_id else "/me/drive"


def _item(drive_id: str | None, item_id: str | None) -> str:
    return _drive(drive_id) + (f"/items/{_seg(item_id, 'item id')}" if item_id else "/root")


def _file_row(item: dict) -> dict:
    parent = item.get("parentReference") or {}
    return {"id": item.get("id"), "name": item.get("name"), "size": item.get("size"),
            "kind": "folder" if item.get("folder") else (item.get("file") or {}).get("mimeType") or "file",
            "modified": item.get("lastModifiedDateTime"), "link": item.get("webUrl"),
            "drive_id": parent.get("driveId"), "parent_id": parent.get("id")}


async def files_list(ident: str, drive_id: str | None = None, item_id: str | None = None, shared: bool = False) -> list[dict]:
    if shared:
        result = await request("GET", "/me/drive/sharedWithMe", account=ident, params={"$top": "100"})
        return [{**_file_row(item.get("remoteItem") or item), "shared_by": _who({"emailAddress": (
            ((item.get("remoteItem") or {}).get("shared") or {}).get("owner") or {}).get("user") or {}})}
            for item in result.get("value") or []]
    result = await request("GET", _item(drive_id, item_id) + "/children", account=ident,
                           params={"$select": _ITEM_FIELDS, "$top": "100"})
    return [_file_row(item) for item in result.get("value") or []]


async def files_search(ident: str, query: str, within: str = "all") -> list[dict]:
    """OneDrive and the SharePoint sites the person can reach, through Microsoft Search (a read); within="onedrive"
    keeps it to the person's own OneDrive (review N3)."""
    clean = " ".join(str(query or "").split())[:200]
    if not clean:
        raise MicrosoftError("query is what to look for")
    if within == "onedrive":
        safe = quote(clean.replace("'", "''"), safe="")
        result = await request("GET", f"/me/drive/root/search(q='{safe}')", account=ident,
                               params={"$select": _ITEM_FIELDS, "$top": "50"})
        return [_file_row(item) for item in result.get("value") or []]
    result = await request("POST", "/search/query", account=ident, body={"requests": [{
        "entityTypes": ["driveItem"], "query": {"queryString": clean}, "from": 0, "size": 25}]})
    rows = []
    for container in (result.get("value") or [{}])[0].get("hitsContainers") or []:
        for hit in container.get("hits") or []:
            rows.append({**_file_row(hit.get("resource") or {}), "summary": str(hit.get("summary") or "")[:300]})
    return rows


async def files_info(ident: str, drive_id: str | None, item_id: str) -> dict:
    return await request("GET", _item(drive_id, item_id), account=ident)


async def watch_files(ident: str, since: float) -> list[dict]:
    """Use identity-matched access activity on the person's work or school drive."""
    from datetime import datetime

    item = record(ident)
    if item.get("kind") == "personal":
        return []  # Graph Activities is unavailable on personal OneDrive.
    me = item.get("graph_user_id")
    if not me:
        profile = await request("GET", "/me", account=ident, params={"$select": "id"})
        me = profile.get("id")
        if not me:
            return []
        _mark(ident, graph_user_id=me)
    drive = await request("GET", "/me/drive", account=ident, params={"$select": "id"})
    if not drive.get("id"):
        return []
    default_drive = drive["id"]
    activity = await request("GET", f"{_drive(default_drive)}/activities", account=ident)
    opened = {}
    for event in activity.get("value", ())[:100]:
        actor = (event.get("actor") or {}).get("user") or {}
        target = event.get("driveItem") or {}
        if event.get("access") is None or actor.get("id") != me or not target.get("id"):
            continue
        at = event.get("activityDateTime") or ""
        try:
            when = datetime.fromisoformat(at.replace("Z", "+00:00"))
        except ValueError:
            continue
        if when.tzinfo is None or when.timestamp() < since:
            continue
        key = ((target.get("parentReference") or {}).get("driveId") or default_drive, target["id"])
        previous = opened.get(key)
        if previous is None or when > previous:
            opened[key] = when
    rows = []
    for (drive_id, file_id), viewed in sorted(opened.items(), key=lambda hit: hit[1], reverse=True)[:12]:
        try:
            raw = await request("GET", _item(drive_id, file_id), account=ident,
                                params={"$select": "id,name,file,lastModifiedDateTime,lastModifiedBy,shared"})
        except MicrosoftError as error:
            if error.status == 404:
                continue
            raise
        if raw.get("file") is None:
            continue
        modifier = (raw.get("lastModifiedBy") or {}).get("user") or {}
        shared = raw.get("shared") or {}
        shared_by = (shared.get("sharedBy") or {}).get("user") or {}
        rows.append({"id": f"{drive_id}:{file_id}", "name": raw.get("name"), "viewedByMeTime": viewed.isoformat(),
                     "lastChangedByOther": raw.get("lastModifiedDateTime") if modifier.get("id") not in (None, me) else None,
                     "sharedWithMeTime": shared.get("sharedDateTime") if shared_by.get("id") not in (None, me) else None})
    return rows


async def files_content(ident: str, drive_id: str | None, item_id: str, max_bytes: int = MAX_DOWNLOAD) -> dict:
    """{name, mime, data, size} of one file (never a folder), up to max_bytes."""
    info = await files_info(ident, drive_id, item_id)
    if info.get("folder") or not info.get("file"):
        raise MicrosoftError(f"{info.get('name')} is a folder, not a file", 415)
    if int(info.get("size") or 0) > max_bytes:
        raise MicrosoftError(f"{info.get('name')} is larger than Kairos reads at once", 413)
    url = info.get("@microsoft.graph.downloadUrl")
    if not url:
        raise MicrosoftError("Microsoft gave no download for that file", 502)
    data = await _download(url, max_bytes)
    return {"name": info.get("name") or "file", "mime": (info.get("file") or {}).get("mimeType") or "", "data": data,
            "size": len(data), "id": info.get("id"), "drive_id": (info.get("parentReference") or {}).get("driveId")}


async def files_upload(ident: str, name: str, data: bytes, *, drive_id: str | None = None,
                       parent_id: str | None = None) -> dict:
    if not name or len(name) > 255 or re.search(r'[\\/:*?"<>|\x00-\x1f]', name) or len(data) > MAX_DOWNLOAD:
        raise MicrosoftError("Choose a file under 25 MB with a plain name", 413)
    base = _item(drive_id, parent_id) + f":/{quote(name, safe='')}:"
    if len(data) <= SIMPLE_UPLOAD:
        made = await request("PUT", base + "/content", account=ident, content=data,
                             params={"@microsoft.graph.conflictBehavior": "rename"},
                             content_type="application/octet-stream", timeout=120)
        return _file_row(made)
    session = await request("POST", base + "/createUploadSession", account=ident,
                            body={"item": {"@microsoft.graph.conflictBehavior": "rename"}})
    return _file_row(await _upload_session(session.get("uploadUrl"), data))


async def files_action(ident: str, action: str, *, drive_id: str | None = None, item_id: str | None = None,
                       name: str | None = None, parent_id: str | None = None, emails: list[str] | None = None,
                       role: str | None = None, link_type: str | None = None, link_scope: str | None = None,
                       permission_id: str | None = None, message: str | None = None) -> dict:
    if action == "create_folder":
        made = await request("POST", _item(drive_id, parent_id) + "/children", account=ident, body={
            "name": (name or "New folder")[:200], "folder": {}, "@microsoft.graph.conflictBehavior": "rename"})
        return _file_row(made)
    path = _item(drive_id, item_id or "")
    if action == "rename":
        if not name or len(name) > 255:
            raise MicrosoftError("Enter a name under 256 characters")
        return _file_row(await request("PATCH", path, account=ident, body={"name": name}))
    if action == "move":
        if not parent_id:
            raise MicrosoftError("Choose the destination folder's id")
        return _file_row(await request("PATCH", path, account=ident, body={"parentReference": {"id": parent_id}}))
    if action == "delete":
        await request("DELETE", path, account=ident)
        return {"deleted": True, "note": "It is in the OneDrive or SharePoint recycle bin."}
    if action == "permissions":
        result = await request("GET", path + "/permissions", account=ident)
        return {"permissions": [{"id": p.get("id"), "roles": p.get("roles"), "link": (p.get("link") or {}).get("webUrl"),
                                 "scope": (p.get("link") or {}).get("scope"),
                                 "who": [_who({"emailAddress": (g.get("user") or {})}) for g in p.get("grantedToIdentitiesV2") or []]
                                 + ([_who({"emailAddress": (p.get("grantedToV2") or {}).get("user") or {}})]
                                    if p.get("grantedToV2") else [])} for p in result.get("value") or []]}
    if action == "share":
        if not emails:
            raise MicrosoftError("share needs email: who to share with")
        if role not in ("read", "write"):
            raise MicrosoftError("role is read or write")
        result = await request("POST", path + "/invite", account=ident, body={
            "recipients": [{"email": e} for e in emails], "roles": [role], "requireSignIn": True, "sendInvitation": True,
            **({"message": message[:2000]} if message else {})})
        return {"shared_with": emails, "role": role, "permissions": len(result.get("value") or [])}
    if action == "link":
        if link_type not in ("view", "edit") or link_scope not in ("organization", "anonymous", "users"):
            raise MicrosoftError("link_type is view or edit; link_scope is organization, anonymous or users")
        result = await request("POST", path + "/createLink", account=ident, body={"type": link_type, "scope": link_scope})
        return {"link": (result.get("link") or {}).get("webUrl"), "type": link_type, "scope": link_scope}
    if action == "unshare":
        await request("DELETE", path + f"/permissions/{_seg(permission_id or '', 'permission id')}", account=ident)
        return {"unshared": True}
    raise MicrosoftError("Unknown files action")
