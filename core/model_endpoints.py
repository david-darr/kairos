"""Model endpoint registry — user-configured "bring your own model" connections
(a local vLLM/Ollama/LM Studio server, a hosted OpenAI-compatible API like
OpenRouter/OpenAI itself, or the Claude Agent SDK/CLI). Mirrors Odysseus's
core.database.ModelEndpoint (name/base_url/api_key/model list), JSON-backed
here to match this project's storage convention rather than a SQL table.

David's ask 2026-08-31: JARVIS ships with NO default model. `local` endpoints
and custom API URLs use OpenAI-compatible chat completions. Official Anthropic
and OpenAI API hosts use native Messages and Responses transports through the
same tool loop. `claude_cli` is different: it's the Claude Agent SDK path
(core/brain.py, a tool-using agent with vault file access, not just a chat
endpoint) wrapping the real `claude` CLI already logged in on the machine —
no base_url or api_key needed for chat. Model discovery reads the CLI's current
access token without changing its login. A chat session with no endpoint gets a canned
"add a model first" reply instead of silently falling back to any one of
these (see services/chat_service.py).

`codex_cli` (added 2026-09-11, David's ask for Codex parity with `claude_cli`)
is the same shape as `claude_cli`: no base_url/api_key, wraps a CLI already
authenticated on the machine (`codex` — see core/codex_brain.py), `model` is
an optional override rather than a required field.
"""
import logging
import os
import uuid
from typing import Any, Optional

from core.atomic_io import read_json, write_json_atomic
from core.constants import DATA_DIR
from core.secret_storage import decrypt, decrypt_for, encrypt

logger = logging.getLogger(__name__)

ENDPOINTS_FILE = None  # override (tests); else the current account's model_endpoints.json
# Connections an account shares with others (D3, Multi-Account phase 3a): install-level, keyed
# "<owner account>:<endpoint id>" -> {"owner", "endpoint_id", "grantees": [account ids]}.
SHARES_FILE = None  # override (tests); else data/model_shares.json


def endpoints_file() -> str:
    from core import accounts
    return ENDPOINTS_FILE or accounts.path("model_endpoints.json")


def shares_file() -> str:
    return SHARES_FILE or os.path.join(DATA_DIR, "model_shares.json")

DEFAULT_LOCAL_NUM_CTX = 16384  # real incident, 2026-09-01: a local model loaded
# with no cap defaulted to its max supported context (phi3's 131072) and its
# KV cache alone ate ~21GB of system RAM. Every "local" endpoint gets a sane
# cap by default instead of trusting the serving engine's own default.
# 4096 until 2026-10-06, when JARVIS's own instructions and tool list were
# measured at about 5,000 tokens: more than the whole window. 16,384 is about
# the most a 27-32B model's cache (about 4 GB) adds while staying on a 24 GB
# GPU. Connections already saved keep their value; Settings > Models and voice > Models and connections
# notes one under 8,192.


def _load() -> dict:
    """Self-healing backfill (real bug found live, 2026-09-01 — David's own
    "Ollama" and "phi3:latest" endpoints, created before num_ctx capping
    existed, had no num_ctx field at all, so the cap silently never applied
    to them and memory ballooned exactly like the original incident): any
    "local" endpoint missing num_ctx gets the default written in immediately
    on load, not just newly-created ones. Runs on every load so it fixes
    itself the next time anything touches the file, regardless of when this
    code shipped relative to when the endpoint was created."""
    data = read_json(endpoints_file(), {})
    changed = False
    for ep in data.values():
        if ep.get("kind") == "local" and ep.get("num_ctx") is None:
            ep["num_ctx"] = DEFAULT_LOCAL_NUM_CTX
            changed = True
    if changed:
        write_json_atomic(endpoints_file(), data)
    return data


def _masked(ep: dict) -> dict:
    return {
        "id": ep["id"],
        "name": ep["name"],
        "base_url": ep["base_url"],
        "model": ep["model"],
        "has_api_key": bool(ep.get("api_key_encrypted")),
        "kind": ep.get("kind", "api"),
        "num_ctx": ep.get("num_ctx"),
        "supports_images": ep.get("kind") in ("claude_cli", "codex_cli", "antigravity_cli") or bool(ep.get("supports_images")),
        "realtime_provider": ep.get("realtime_provider"),
        "realtime_model": ep.get("realtime_model"),
        "free_tier": bool(ep.get("free_tier")),
        # The added sign-in a Claude or Codex connection is pinned to (core/cli_sign_ins.py); None: the first.
        "cli_sign_in": ep.get("cli_sign_in"),
    }


def _current_account() -> Optional[str]:
    from core import accounts
    try:
        return accounts.effective_account()
    except accounts.NoAccount:
        return None


def _shared_with_me() -> dict:
    """Connections other accounts shared with the current one: endpoint id -> the owner's record, marked."""
    from core import accounts
    me = _current_account()
    if not me:
        return {}
    found = {}
    for share in read_json(shares_file(), {}).values():
        if me not in share.get("grantees", []) or share.get("owner") == me:
            continue
        try:
            with accounts.as_account(share["owner"]):
                ep = _load().get(share["endpoint_id"])
        except Exception:
            ep = None
        # A connection pinned to one of the owner's own sign-ins is never another profile's to use.
        if ep is not None and not ep.get("cli_sign_in"):
            found[ep["id"]] = {**ep, "shared": True, "owner_account": share["owner"]}
    return found


def _owner_name(account_id) -> Optional[str]:
    """The user name of the account that shared a connection (shown as "Shared by <name>")."""
    from core.auth import auth_manager
    return auth_manager.username_for_account(account_id) if account_id else None


def list_endpoints() -> list[dict]:
    own = [_masked(ep) for ep in _load().values()]
    # A shared connection shows its name and model, never its address or whether it has a key.
    shared = [{**_masked(ep), "base_url": "", "has_api_key": False, "shared": True, "shared_by": _owner_name(ep.get("owner_account"))}
              for ep in _shared_with_me().values()]
    return own + shared


def get_endpoint(endpoint_id: str) -> Optional[dict]:
    own = _load().get(endpoint_id)
    if own is not None:
        return own
    return _shared_with_me().get(endpoint_id)


def _share_key(owner: str, endpoint_id: str) -> str:
    return f"{owner}:{endpoint_id}"


def shares_of(endpoint_id: str) -> list[str]:
    """The accounts the current account shares one of its own connections with."""
    me = _current_account()
    return list(read_json(shares_file(), {}).get(_share_key(me, endpoint_id), {}).get("grantees", []))


def set_shares(endpoint_id: str, grantees: list[str]) -> list[str]:
    """Share one of the current account's own connections with exactly these accounts ([] takes it back).
    Usage is counted in the account that uses it; the key and address never leave the owner's file."""
    me = _current_account()
    if not me or endpoint_id not in _load():
        raise KeyError(endpoint_id)
    if grantees and _load()[endpoint_id].get("cli_sign_in"):
        raise ValueError("A sign-in belongs to one profile and can't be shared.")
    grantees = sorted({g for g in grantees if g and g != me})
    data = read_json(shares_file(), {})
    key = _share_key(me, endpoint_id)
    if grantees:
        data[key] = {"owner": me, "endpoint_id": endpoint_id, "grantees": grantees}
    else:
        data.pop(key, None)
    write_json_atomic(shares_file(), data)
    return grantees


def create_endpoint(name: str, base_url: str = "", model: str = "", api_key: Optional[str] = None,
                     kind: str = "api", num_ctx: Optional[int] = None, supports_images: bool = False,
                     cli_sign_in: Optional[str] = None) -> dict:
    from core import accounts
    if kind in ("local", "api") and base_url:
        accounts.refuse_host_only_address(base_url, "connect to a model server")
    if kind not in ("local", "api", "claude_cli", "codex_cli", "antigravity_cli"):
        raise ValueError("kind must be 'local', 'api', 'claude_cli', 'codex_cli', or 'antigravity_cli'")
    if kind not in ("claude_cli", "codex_cli", "antigravity_cli") and not base_url:
        raise ValueError("base_url is required for local/api endpoints")
    if cli_sign_in is not None:
        from core import cli_env, cli_sign_ins
        sign_in_kind = cli_env.ENDPOINT_KIND.get(kind)
        if not sign_in_kind or not cli_sign_ins.exists(sign_in_kind, cli_sign_in):
            raise ValueError("That sign-in is not one of this profile's.")
    data = _load()
    endpoint_id = uuid.uuid4().hex[:12]
    data[endpoint_id] = {
        "id": endpoint_id,
        "name": name,
        "base_url": base_url.rstrip("/") if base_url else "",
        # For claude_cli/codex_cli, `model` is an optional override (passed
        # to ClaudeAgentOptions(model=...) or codex's `-m` flag respectively)
        # — blank means "whatever the CLI itself defaults to" (frontend
        # displays that as "CLI default").
        "model": model,
        "api_key_encrypted": encrypt(api_key) if api_key else None,
        "kind": kind,
        "supports_images": bool(supports_images) if kind in ("local", "api") else True,
        # Only meaningful for "local" — the serving engine's own context-
        # window cap (Ollama's `options.num_ctx`; other local servers that
        # don't recognize the field just ignore it). None for api/claude_cli.
        "num_ctx": (num_ctx if num_ctx is not None else DEFAULT_LOCAL_NUM_CTX) if kind == "local" else None,
    }
    if cli_sign_in is not None:
        data[endpoint_id]["cli_sign_in"] = cli_sign_in
    write_json_atomic(endpoints_file(), data)
    try:
        from services import bot_threads   # a bot's conversation that waits for its first model has one now
        bot_threads.fill_models()
    except Exception:
        logger.exception("the bots' conversations could not be given the new connection")
    return _masked(data[endpoint_id])


def rename_sign_in_endpoints(sign_in: str, name: str) -> None:
    """A sign-in's new name on the connections pinned to it (core/cli_sign_ins.py)."""
    data = _load()
    for ep in data.values():
        if ep.get("cli_sign_in") == sign_in:
            ep["name"] = name
    write_json_atomic(endpoints_file(), data)


def delete_sign_in_endpoints(sign_in: str) -> list[str]:
    """Remove the connections pinned to a removed sign-in; their ids."""
    gone = [ep["id"] for ep in _load().values() if ep.get("cli_sign_in") == sign_in]
    for endpoint_id in gone:
        delete_endpoint(endpoint_id)
    return gone


def set_image_support(endpoint_id: str, enabled: bool) -> dict:
    data = _load()
    endpoint = data.get(endpoint_id)
    if endpoint is None:
        raise KeyError(endpoint_id)
    if endpoint.get("kind") not in ("local", "api"):
        raise ValueError("CLI models use their file tools for images.")
    endpoint["supports_images"] = bool(enabled)
    write_json_atomic(endpoints_file(), data)
    return _masked(endpoint)


def realtime_provider_of(ep: dict) -> Optional[str]:
    """The realtime speech-to-speech provider a connection can drive (Track A), or None. An api connection with a key
    that the person marked for one provider, else by its official host (api.openai.com, api.x.ai, Google's)."""
    from core import realtime_voice
    if not ep or ep.get("kind") != "api":
        return None
    if not (ep.get("has_api_key") or ep.get("api_key_encrypted")):
        return None
    return ep.get("realtime_provider") or realtime_voice.provider_for_url(ep.get("base_url", ""))


def set_realtime(endpoint_id: str, provider: Optional[str], model: Optional[str] = None) -> dict:
    """Mark an api connection as a realtime voice connection for `provider` ('openai', 'xai', 'gemini'; None clears it)."""
    from core import realtime_voice
    data = _load()
    endpoint = data.get(endpoint_id)
    if endpoint is None:
        raise KeyError(endpoint_id)
    if endpoint.get("kind") != "api":
        raise ValueError("Realtime voice needs an API connection with a key.")
    if provider is not None and provider not in realtime_voice.ADAPTERS:
        raise ValueError("Choose openai, xai or gemini.")
    model = (model or "").strip()
    if len(model) > 160 or any(c.isspace() for c in model):
        raise ValueError("A model id has no spaces and is at most 160 characters.")
    endpoint["realtime_provider"] = provider
    endpoint["realtime_model"] = model or None
    write_json_atomic(endpoints_file(), data)
    return _masked(endpoint)


def set_free_tier(endpoint_id: str, free: bool) -> dict:
    """Mark a connection as running on a provider's free tier (core/free_voice.py): calls then show no per-minute cost."""
    data = _load()
    endpoint = data.get(endpoint_id)
    if endpoint is None:
        raise KeyError(endpoint_id)
    endpoint["free_tier"] = bool(free)
    write_json_atomic(endpoints_file(), data)
    return _masked(endpoint)


def realtime_runtime(endpoint_id: str) -> tuple[str, str, str]:
    """(provider, model, api_key) for a realtime session, key decrypted - for the server side only, never a route's answer."""
    from core import realtime_voice
    ep = get_endpoint(endpoint_id)
    provider = realtime_provider_of(ep)
    if not provider:
        raise ValueError("That connection is not set up for realtime voice.")
    key = api_key_of(ep)
    if not key:
        raise ValueError("That connection has no API key.")
    return provider, ep.get("realtime_model") or realtime_voice.adapter(provider).default_model, key


def delete_endpoint(endpoint_id: str) -> None:
    data = _load()
    if data.pop(endpoint_id, None) is not None and _current_account():
        shares = read_json(shares_file(), {})
        if shares.pop(_share_key(_current_account(), endpoint_id), None) is not None:
            write_json_atomic(shares_file(), shares)
    write_json_atomic(endpoints_file(), data)


def api_key_of(ep: dict) -> Optional[str]:
    """A connection's key, decrypted. A shared connection's key belongs to its owner's account."""
    if not ep.get("api_key_encrypted"):
        return None
    if ep.get("shared") and ep.get("owner_account"):
        return decrypt_for(ep["owner_account"], ep["api_key_encrypted"])
    return decrypt(ep["api_key_encrypted"])


def resolve_runtime(endpoint_id: str) -> tuple[str, str, Optional[str], Optional[int]]:
    """(base_url, model, api_key, num_ctx) with the key decrypted — for
    runtime calls only, never returned from an API route."""
    ep = get_endpoint(endpoint_id)
    if ep is None:
        raise ValueError(f"unknown model endpoint: {endpoint_id}")
    return ep["base_url"], ep["model"], api_key_of(ep), ep.get("num_ctx")
