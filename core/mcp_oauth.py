"""OAuth sign-in for MCP servers (Hermes track, MCP catalog stage B, 2026-09-23).

55 of the 65 catalog servers want OAuth 2.1 rather than an API key. The
protocol work - discovery, client registration, PKCE, the code exchange -
is the mcp package's OAuthClientProvider, the same class Hermes Agent's
tools/mcp_oauth*.py wraps. This module supplies the parts that are Kairos's:

- Storage. Tokens and the client registration live encrypted on the
  integration item (core/secret_storage), like an API key.
- The callback. It lands on this backend's own loopback address
  (/api/integrations/oauth/callback), Hermes's dashboard-bridge pattern, so
  there is no second listener. The browser that brings it back has no app
  cookie; the unguessable `state` of a sign-in an admin started is what
  admits it, and a callback matching no pending sign-in does nothing.
- Refresh. refresh_due() renews tokens close to expiry before a chat
  connects or takes a turn, and core/integrations.py hands the current
  access token to both brains as a bearer header, the path API keys already
  use. A Claude chat's connection fingerprint includes that header, so a
  refreshed token reconnects the chat at its next turn boundary (resuming
  the same CLI session) instead of failing mid-chat on the old one.

Sign-in has to happen on the machine running Kairos: the provider sends the
browser back to 127.0.0.1.
"""
import asyncio
import hashlib
import hmac
import ipaddress
import json
import logging
import re
import time
from dataclasses import dataclass, field
from typing import Any, Optional
from urllib.parse import parse_qs, urlparse

from core import integrations
from core.secret_storage import decrypt, encrypt

logger = logging.getLogger(__name__)

CALLBACK_PATH = "/integrations/oauth/callback"  # under local_api_base(), which ends in /api
SIGN_IN_TIMEOUT_SECONDS = 300
START_TIMEOUT_SECONDS = 30
# How long the server may take to answer its first MCP message once the browser sign-in is done. A server that never
# answers (Atlassian's retired /v1/mcp/authv2 address held the request open, 2026-12-02) fails with a plain sentence
# within this, instead of the sign-in looking stuck.
INITIALIZE_TIMEOUT_SECONDS = 20
REFRESH_MARGIN_SECONDS = 300
CLIENT_NAME = "Kairos"


def secure_url(url: str, what: str) -> str:
    """https, or http only to this computer: a sign-in never travels in the clear to another host."""
    parts = urlparse(url or "")
    host = (parts.hostname or "").lower()
    loopback = host == "localhost"
    try:
        loopback = loopback or ipaddress.ip_address(host).is_loopback
    except ValueError:
        pass
    if parts.scheme == "https" and host or parts.scheme == "http" and loopback:
        return url
    raise ValueError(f"{what} must use https (or be on this computer)")


def _item(item_id: str) -> dict:
    item = integrations.get_integration(item_id)
    if item is None or item.get("kind") != "mcp_server":
        raise KeyError(f"no such MCP server: {item_id}")
    return item


def _save_oauth(item_id: str, oauth: Optional[dict], change=None) -> None:
    data = integrations._load()
    if item_id not in data:
        return
    if oauth is None:
        data[item_id].pop("oauth", None)
    else:
        data[item_id]["oauth"] = oauth
    if change is not None:
        change(data[item_id])
    integrations._save(data)


def _oauth(item_id: str) -> dict:
    return dict(_item(item_id).get("oauth") or {})


def _secret(oauth: dict, key: str) -> Optional[dict]:
    raw = oauth.get(key)
    return json.loads(decrypt(raw)) if raw else None


class ItemTokenStorage:
    """The SDK's TokenStorage, kept on the integration item. A registration
    made for another callback address (the backend's port can differ between
    launches) reads as none, so the SDK registers again rather than fail on a
    provider that pins the exact redirect URI."""

    def __init__(self, item_id: str, redirect_uri: str, came_back=lambda: False):
        """`came_back`: the person has been to the provider's page, so the next tokens are a new sign-in's and not renewed ones."""
        self.item_id, self.redirect_uri, self.came_back, self.marked = item_id, redirect_uri, came_back, False

    async def get_tokens(self):
        from mcp.shared.auth import OAuthToken
        tokens = _secret(_oauth(self.item_id), "tokens")
        return OAuthToken.model_validate(tokens) if tokens else None

    async def set_tokens(self, tokens) -> None:
        oauth = _oauth(self.item_id)
        oauth["tokens"] = encrypt(tokens.model_dump_json(exclude_none=True))
        oauth["expires_at"] = time.time() + tokens.expires_in if tokens.expires_in else None
        oauth.pop("needs_sign_in", None)
        oauth.pop("refused", None)      # it was about the tokens of before
        from core import app_spend
        fresh = self.came_back() and not self.marked
        _save_oauth(self.item_id, oauth, app_spend.new_sign_in if fresh else None)       # in one step: whatever comes after may fail
        self.marked = self.marked or fresh

    async def get_client_info(self):
        from mcp.shared.auth import OAuthClientInformationFull
        oauth = _oauth(self.item_id)
        client = _secret(oauth, "client")
        if not client or oauth.get("redirect_uri") != self.redirect_uri:
            # A client the person registered themselves (the editor's OAuth block) is used as it is.
            pre = (integrations.get_integration(self.item_id) or {}).get("oauth_client") or {}
            if pre.get("client_id"):
                secret = decrypt(pre["client_secret_encrypted"]) if pre.get("client_secret_encrypted") else None
                return OAuthClientInformationFull(
                    client_id=pre["client_id"], client_secret=secret, client_name=CLIENT_NAME, redirect_uris=[self.redirect_uri],
                    grant_types=["authorization_code", "refresh_token"], response_types=["code"],
                    token_endpoint_auth_method="client_secret_post" if secret else "none", scope=pre.get("scopes") or None)
            return None
        return OAuthClientInformationFull.model_validate(client)

    async def set_client_info(self, client_info) -> None:
        oauth = _oauth(self.item_id)
        oauth["client"] = encrypt(client_info.model_dump_json(exclude_none=True))
        oauth["redirect_uri"] = self.redirect_uri
        _save_oauth(self.item_id, oauth)


@dataclass
class _SignIn:
    item_id: str
    code: asyncio.Future
    task: Optional[asyncio.Task] = None
    started: float = field(default_factory=time.time)
    account: Optional[str] = None  # who started it: the browser that comes back has no sign-in of its own


# state -> the sign-in waiting for the browser to come back.
_pending: dict[str, _SignIn] = {}
# item id -> why its last sign-in failed, for the status the UI polls.
_last_error: dict[str, str] = {}
_refresh_locks: dict[str, asyncio.Lock] = {}     # item id -> one renewal at a time: it ends the token before it


def _client_metadata(redirect_uri: str):
    from mcp.shared.auth import OAuthClientMetadata
    return OAuthClientMetadata(client_name=CLIENT_NAME, redirect_uris=[redirect_uri],
                               grant_types=["authorization_code", "refresh_token"], response_types=["code"],
                               token_endpoint_auth_method="none")


async def _connect_signed_in(url: str, provider) -> None:
    """Open the MCP server with the provider as its auth: the server's 401
    starts the SDK's flow, and a successful tool listing proves the token."""
    from mcp.client import Client
    from mcp.client.streamable_http import streamable_http_client
    from core import net_guard   # for an account without machine access: resolve once, check, connect to that address
    async with net_guard.client(auth=provider, timeout=30) as http:
        async with Client(streamable_http_client(url, http_client=http), read_timeout_seconds=INITIALIZE_TIMEOUT_SECONDS) as client:
            await client.list_tools()


def plain_failure(error: BaseException, url: str) -> str:
    """What a person reads when a sign-in fails: a timeout says the server did not answer at its address."""
    text = _describe(error)
    if re.search(r"(?i)timed? ?out|timeout", text):
        host = urlparse(url or "").hostname or "the server"
        return (f"the sign-in finished, but {host} did not answer at {url} within {INITIALIZE_TIMEOUT_SECONDS} seconds. "
                "Its address may have changed: remove it and add it again from the list, or check the provider's MCP page.")
    return text


def _remember_endpoints(item_id: str, context) -> None:
    """What a refresh needs later, when there is no provider object: the
    token endpoint and the RFC 8707 resource the tokens were issued for."""
    oauth = _oauth(item_id)
    if context.oauth_metadata and context.oauth_metadata.token_endpoint:
        oauth["token_endpoint"] = str(context.oauth_metadata.token_endpoint)
    oauth["resource"] = (context.get_resource_url()
                         if context.should_include_resource_param(context.protocol_version) else None)
    _save_oauth(item_id, oauth)


# Sign-in pages that let a person pick another account when asked (feat/connector-accounts): the documented OpenID
# Connect value each one supports. Another provider gets the page unchanged, since an unknown prompt value can be
# refused there; the Add account form says to sign out of the other account in the browser first.
ACCOUNT_PROMPTS = {"accounts.google.com": "select_account", "login.microsoftonline.com": "select_account",
                   "login.live.com": "select_account"}


def choose_account_url(url: str, label: Optional[str] = None) -> str:
    """The provider's sign-in address with prompt=select_account (and login_hint when the account's name is an email
    address) for a provider in ACCOUNT_PROMPTS; any other address unchanged. An existing prompt is left alone."""
    from urllib.parse import urlencode, urlsplit, urlunsplit
    parts = urlsplit(url)
    prompt = ACCOUNT_PROMPTS.get((parts.hostname or "").lower())
    query = parse_qs(parts.query)
    if not prompt or "prompt" in query:
        return url
    extra = {"prompt": prompt}
    if label and re.fullmatch(r"[^@\s]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,}", label) and "login_hint" not in query:
        extra["login_hint"] = label
    return urlunsplit(parts._replace(query=(parts.query + "&" if parts.query else "") + urlencode(extra)))


async def start_sign_in(item_id: str, redirect_uri: str) -> dict:
    """Begin signing in to one MCP server. Returns {"url": ...} for the
    browser, or {"signed_in": True} when stored tokens already work."""
    from mcp.client.auth import OAuthClientProvider
    integrations.follow_moved(item_id)   # a catalog address the provider retired (Atlassian's /v1/mcp/authv2)
    item = _item(item_id)
    if item.get("mcp_type") != "http" or not item.get("url"):
        raise ValueError("only an http MCP server can be signed in to")
    secure_url(item["url"], "The server address")
    integrations.refuse_private_mcp(item["url"], "sign in to a server")   # review S1: as written and as resolved now
    secure_url(redirect_uri, "The sign-in return address")
    if item.get("auth") != "oauth":
        data = integrations._load()
        data[item_id]["auth"] = "oauth"
        integrations._save(data)
    _last_error.pop(item_id, None)
    for state, pending in list(_pending.items()):
        if pending.item_id == item_id:  # a new attempt replaces an abandoned one
            _pending.pop(state, None)
            if pending.task:
                pending.task.cancel()

    loop = asyncio.get_running_loop()
    url_ready: asyncio.Future = loop.create_future()
    from core import accounts
    sign_in = _SignIn(item_id=item_id, code=loop.create_future(), account=accounts.current_account())

    async def redirect_handler(authorization_url: str) -> None:
        if url_ready.done():
            return
        if item.get("added_account"):   # another account of a connector: let the provider ask which account
            authorization_url = choose_account_url(authorization_url, item.get("account_label"))
        try:  # the provider's own sign-in page is shown to a person, so it must be a safe address
            secure_url(authorization_url, "The provider's sign-in address")
            url_ready.set_result(authorization_url)
        except ValueError as error:
            url_ready.set_exception(error)

    async def callback_handler():
        return await sign_in.code

    storage = ItemTokenStorage(item_id, redirect_uri, sign_in.code.done)
    provider = OAuthClientProvider(server_url=item["url"], client_metadata=_client_metadata(redirect_uri),
                                   storage=storage,
                                   redirect_handler=redirect_handler, callback_handler=callback_handler)

    async def run() -> None:
        try:
            await asyncio.wait_for(_connect_signed_in(item["url"], provider), SIGN_IN_TIMEOUT_SECONDS)
            _remember_endpoints(item_id, provider.context)
            if not storage.marked:      # the stored tokens still worked
                from core import app_spend
                app_spend.connected_again(item_id)
            logger.info("signed in to MCP server %s", item["name"])
        except asyncio.CancelledError:
            raise
        except Exception as e:
            _last_error[item_id] = plain_failure(e, item["url"])
            logger.warning("MCP sign-in to %s failed: %s", item["name"], _last_error[item_id])
            raise
        finally:
            for state, pending in list(_pending.items()):
                if pending is sign_in:
                    _pending.pop(state, None)

    sign_in.task = asyncio.create_task(run())
    # Its failure is kept in _last_error for the page to show; nothing else may be left with an unread exception.
    sign_in.task.add_done_callback(lambda task: task.cancelled() or task.exception() or _check_soon(item_id))
    done, _ = await asyncio.wait({url_ready, sign_in.task}, timeout=START_TIMEOUT_SECONDS,
                                 return_when=asyncio.FIRST_COMPLETED)
    if url_ready in done:
        state = (parse_qs(urlparse(url_ready.result()).query).get("state") or [""])[0]
        if not state:
            sign_in.task.cancel()
            raise ValueError("the server's sign-in address carried no state")
        _pending[state] = sign_in
        return {"url": url_ready.result()}
    if sign_in.task in done:
        error = sign_in.task.exception()
        if error is None:
            return {"signed_in": True}
        raise ValueError(_last_error.get(item_id) or _describe(error))
    sign_in.task.cancel()
    raise ValueError("the server did not answer the sign-in request in time")


_checks: set = set()      # held until they end: the loop itself keeps only a weak reference


def _check_soon(item_id: str) -> None:
    """Signed in: its tools are asked for now, beside the page that says so. Without this the connector counts as not tested, and
    Settings > Connectors calls it signed out, until the task loop's next pass (up to half an hour)."""
    from core import mcp_client
    check = asyncio.get_running_loop().create_task(mcp_client.check(item_id))
    _checks.add(check)
    check.add_done_callback(_checks.discard)
    check.add_done_callback(lambda task: task.cancelled() or task.exception())


def _describe(error: BaseException) -> str:
    # anyio wraps task-group failures; the first real cause is the useful part.
    while isinstance(error, BaseExceptionGroup) and error.exceptions:
        error = error.exceptions[0]
    text = str(error) or type(error).__name__
    # Never repeat a credential a provider echoed back: codes, tokens and secrets in a query or body.
    text = re.sub(r"(?i)((?:code|token|access_token|refresh_token|client_secret|secret|key|password|authorization)[\"']?\s*[=:]\s*[\"']?)[^\s&\"',;]+", r"\1[hidden]", text)
    return text[:300]


async def finish_sign_in(state: str, code: Optional[str], iss: Optional[str], error: Optional[str]) -> tuple[bool, str]:
    """The browser came back. Returns (ok, message) for the page it lands on."""
    from mcp.shared.auth import AuthorizationCodeResult
    sign_in = None
    for known in list(_pending):  # constant-time compare: a guess learns nothing from how long a miss takes
        if hmac.compare_digest(known.encode(), (state or "").encode()):
            sign_in = _pending.pop(known)  # popped, so a state is single-use
    if sign_in is None:
        return False, "This sign-in link is not one Kairos is waiting for. Start again from Settings."
    from core import accounts
    with accounts.as_account(sign_in.account or accounts.local_account()):
        name = (integrations.get_integration(sign_in.item_id) or {}).get("name", "the server")
    if error or not code:
        _last_error[sign_in.item_id] = f"the provider refused: {error or 'no code returned'}"
        sign_in.task.cancel()
        return False, f"{name} did not grant access ({error or 'no code returned'})."
    sign_in.code.set_result(AuthorizationCodeResult(code=code, state=state, iss=iss))
    try:
        await asyncio.wait_for(asyncio.shield(sign_in.task), 60)
    except Exception:
        return False, f"Signing in to {name} failed: {_last_error.get(sign_in.item_id, 'no answer from the server')}"
    return True, f"Signed in to {name}. You can close this page and go back to Kairos."


def status(item_id: str) -> dict:
    oauth = _oauth(item_id)
    return {
        "signed_in": bool(oauth.get("tokens")),
        "pending": any(p.item_id == item_id for p in _pending.values()),
        "error": _last_error.get(item_id) or ("sign-in expired; sign in again" if oauth.get("needs_sign_in") else None),
    }


def sign_out(item_id: str) -> None:
    """Forget the tokens and the registration. The provider may still list
    Kairos as a connected app until it is removed on the provider's side."""
    _item(item_id)
    _save_oauth(item_id, None)
    _last_error.pop(item_id, None)


def _token_request(oauth: dict, tokens: dict) -> tuple[dict, dict]:
    client = _secret(oauth, "client") or {}
    data = {"grant_type": "refresh_token", "refresh_token": tokens["refresh_token"], "client_id": client.get("client_id", "")}
    if oauth.get("resource"):
        data["resource"] = oauth["resource"]
    headers = {"Content-Type": "application/x-www-form-urlencoded"}
    method, secret = client.get("token_endpoint_auth_method"), client.get("client_secret")
    if method == "client_secret_basic" and secret:
        import base64
        from urllib.parse import quote
        pair = f"{quote(client['client_id'], safe='')}:{quote(secret, safe='')}"
        headers["Authorization"] = "Basic " + base64.b64encode(pair.encode()).decode()
    elif method == "client_secret_post" and secret:
        data["client_secret"] = secret
    return data, headers


def _still(item_id: str, tokens: dict) -> Optional[dict]:
    """The stored sign-in, while it still holds the very tokens a renewal was asked for. None once the person signed in again
    (maybe as somebody else) or out, or removed the server: what the provider says of the old tokens is not about the new ones."""
    try:
        oauth = _oauth(item_id)
    except KeyError:
        return None
    return oauth if _secret(oauth, "tokens") == tokens else None


def _which(tokens: dict) -> str:
    return hashlib.sha256(json.dumps(tokens, sort_keys=True).encode()).hexdigest()


def _refused_elsewhere(item_id: str, tokens: dict) -> Optional[dict]:
    """The stored sign-in when another Kairos on the same data asked with these very tokens too, was refused because this one had
    already renewed them, and so dropped them. The answer that came here is then the only living one. None when it cannot be told
    for sure: signed out, signed in again, or a refusal of other tokens."""
    try:
        oauth = _oauth(item_id)
    except KeyError:
        return None
    return oauth if not oauth.get("tokens") and oauth.get("needs_sign_in") and oauth.get("refused") == _which(tokens) else None


async def _refresh(item_id: str, oauth: dict) -> None:
    tokens = _secret(oauth, "tokens") or {}
    if _still(item_id, tokens) is None:
        return      # the list was read before another server's renewal was waited for
    data, headers = _token_request(oauth, tokens)
    from core import net_guard
    async with net_guard.client(timeout=20) as http:
        response = await http.post(oauth["token_endpoint"], data=data, headers=headers)
    fresh = _still(item_id, tokens)
    if fresh is None and response.is_success:
        fresh = _refused_elsewhere(item_id, tokens)
    if fresh is None:
        logger.info("MCP token refresh for %s came after its sign-in had changed; left as it is", item_id)
        return
    if response.status_code in (400, 401):
        # invalid_grant and friends: the refresh token is dead. Keep the
        # registration, drop the tokens, and say so in Settings.
        fresh.pop("tokens", None)
        fresh["needs_sign_in"], fresh["refused"] = True, _which(tokens)
        _save_oauth(item_id, fresh)
        logger.warning("MCP token refresh for %s refused (%s); sign-in needed", item_id, response.status_code)
        return
    response.raise_for_status()
    new = response.json()
    # RFC 6749 section 6: an omitted refresh token or scope is unchanged.
    new.setdefault("refresh_token", tokens.get("refresh_token"))
    new.setdefault("scope", tokens.get("scope"))
    if not new.get("access_token"):
        raise ValueError("the answer named no token")
    fresh.pop("needs_sign_in", None)
    fresh.pop("refused", None)
    fresh["tokens"] = encrypt(json.dumps({k: v for k, v in new.items() if v is not None}))
    fresh["expires_at"] = time.time() + new["expires_in"] if new.get("expires_in") else None
    _save_oauth(item_id, fresh)
    logger.info("refreshed MCP token for %s", item_id)


async def refresh_due(only_ids: Optional[list[str]] = None, margin: float = REFRESH_MARGIN_SECONDS) -> None:
    """Renew every signed-in server's token that expires within `margin`
    seconds. A failure is logged, never raised: the chat still starts, and
    that one server is reported unreachable as any down server is. Several are renewed at the same time."""
    def due() -> dict[str, dict]:
        out = {}
        for item in integrations._load().values():
            oauth = item.get("oauth") or {}
            if item.get("kind") != "mcp_server" or item.get("auth") != "oauth" or not oauth.get("tokens"):
                continue
            if only_ids is not None and item["id"] not in only_ids:
                continue
            expires_at = oauth.get("expires_at")
            if not expires_at or expires_at - time.time() > margin or not oauth.get("token_endpoint"):
                continue
            if (_secret(oauth, "tokens") or {}).get("refresh_token"):
                out[item["id"]] = item
        return out

    async def renew(item_id: str) -> None:
        async with _refresh_locks.setdefault(item_id, asyncio.Lock()):
            item = due().get(item_id)       # read again: another turn may have renewed it while this one waited
            if item is None:
                return
            try:
                await _refresh(item_id, item["oauth"])
            except Exception as e:
                logger.warning("MCP token refresh for %s failed: %s", item["name"], _describe(e))

    await asyncio.gather(*(renew(item_id) for item_id in due()))


def access_token(item: dict) -> Optional[str]:
    """The stored access token for core/integrations.py's runtime config."""
    tokens = _secret(item.get("oauth") or {}, "tokens")
    return (tokens or {}).get("access_token")
