"""Settings > Connectors (feat/connectors-page, 2026-12-02; David: "allowing users to add connectors similarly to claude
chatgpt and hermes"). The page's own logic: adding a custom connector, and a connector's tools and their modes
(removing one stays /api/bots/mcp's DELETE). A connector is an MCP server record in core/integrations.py, so it is the account's own
(accounts.path): another account, an admin included, never finds it, and its secrets are write-only.

- Directory: the page's app list already is one (services/bot_connections.py: core/mcp_catalog.json's servers, by
  category, with one-click connect and sign-in), so nothing new is listed here.
- Custom connector: an https address (core/mcp_oauth.secure_url's rule, and plain http is refused outright), a name,
  and a sign-in: OAuth when the server offers it, a token sent in a header (saved encrypted, never shown or logged),
  or none.
- Tool modes: core/connector_modes.py.
"""
import os
import re
from typing import Optional
from urllib.parse import urlsplit

from core import connector_modes, integrations, mcp_oauth

AUTHS = ("oauth", "token", "none")
NAME_RULE = re.compile(r"[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}")
HEADER_RULE = re.compile(r"[A-Za-z0-9-]{1,64}")
MAX_URL = 2000
MAX_TOKEN = 8192
RESERVED_HEADERS = {"host", "content-length", "transfer-encoding", "connection", "cookie", "upgrade", "te", "trailer"}

def _taken(name: str) -> bool:
    """A name another connector of this account has, in any spelling Claude Code would turn into the same tool prefix."""
    key = re.sub(r"[^a-zA-Z0-9_-]", "_", name).lower()
    return any(i.get("kind") == "mcp_server" and re.sub(r"[^a-zA-Z0-9_-]", "_", i["name"]).lower() == key
               for i in integrations._load().values())


def clean_name(name) -> str:
    name = " ".join(str(name or "").split())
    if not NAME_RULE.fullmatch(name):
        raise ValueError("Give it a name of up to 40 letters, digits, spaces, dots, - or _.")
    if integrations.reserved_server_name(name):
        raise ValueError("That name is Kairos's own. Choose another name.")
    if integrations.splits_tool_names(name):
        raise ValueError(integrations.DOUBLE_UNDERSCORE)
    if _taken(name):
        raise ValueError("You already have a connector with that name.")
    return name


def clean_url(url) -> str:
    url = str(url or "").strip()
    if not url or len(url) > MAX_URL or any(ch.isspace() or ord(ch) < 32 for ch in url):
        raise ValueError("Paste the connector's address, starting with https://.")
    parts = urlsplit(url)
    if parts.scheme.lower() != "https":
        raise ValueError("A custom connector's address must start with https://.")
    if parts.username or parts.password:
        raise ValueError("Leave sign-in details out of the address; use the token box instead.")
    mcp_oauth.secure_url(url, "The address")
    integrations.refuse_private_mcp(url, "add a connector")   # this computer or its network: not for an account without machine access
    return url


def clean_token(token, header_name) -> tuple[Optional[str], dict]:
    """(bearer key, extra headers). A token is never echoed back or put in an error."""
    token = str(token or "").strip()
    if not token:
        raise ValueError("Paste the token, or choose another way to sign in.")
    if len(token) > MAX_TOKEN or any(ord(ch) < 32 or ord(ch) == 127 for ch in token):
        raise ValueError("That token has characters a header cannot carry.")
    header = str(header_name or "Authorization").strip()
    if not HEADER_RULE.fullmatch(header):
        raise ValueError("A header name is letters, digits and dashes.")
    if header.lower() in RESERVED_HEADERS:
        raise ValueError(f"{header} is set by the connection itself. Use another header name.")
    if header.lower() == "authorization":
        token = re.sub(r"(?i)^bearer(\s+|$)", "", token)
        if not token:
            raise ValueError("Paste the token, or choose another way to sign in.")
        return token, {}
    return None, {header: token}


def _save(name: str, url: str, auth: str, key: Optional[str], headers: dict, origin: str) -> dict:
    fields = {"name": name, "mcp_type": "http", "url": url, "http_kind": "http", "origin": origin, "enabled": True,
              "headers": headers or {}, "api_key": key}
    if auth == "oauth":
        fields["auth"] = "oauth"
    return integrations.save_mcp_config(fields)


def create_custom(name, url, auth="none", token=None, header_name=None) -> dict:
    """Add a custom connector. Returns its masked record (no secret in it)."""
    if auth not in AUTHS:
        raise ValueError("Choose how it signs in: OAuth, a token, or none.")
    name, url = clean_name(name), clean_url(url)
    key, headers = clean_token(token, header_name) if auth == "token" else (None, {})
    return _save(name, url, auth, key, headers, "custom")


def connector(item_id: str) -> dict:
    item = integrations.get_integration(item_id)
    if item is None or item.get("kind") != "mcp_server":
        raise KeyError(item_id)
    return item


def tools(item_id: str) -> dict:
    item = connector(item_id)
    from core import app_spend
    credits = {"counts_credits": app_spend.counts_credits(item), "marked_credits": bool(item.get("marked_credits")),
               "seen_to_count": app_spend.seen_to_count(item)} if app_spend.enabled() else {}
    unsure = app_spend.cannot_tell_now(item)        # sent until a screen says that it has shown it
    return {"connector": integrations.get_integration_masked(item_id), "tools": connector_modes.tool_rows(item), **credits,
            **({"notice": app_spend.CANNOT_TELL, "notice_tools": unsure} if unsure else {})}


# -- connectors through Claude's own sign-in (claude.ai connectors and Claude Code's servers) -------------------------------
# A Claude chat started by Kairos also sees the connectors of the Claude account it is signed in with (claude.ai Gmail,
# Slack, ...) and the servers Claude Code itself was given. Kairos does not hold their sign-ins: Claude Code does. The
# page lists them from `claude mcp list`, run on the person's click (it checks each one over the network), with each
# one's state; one that says "Needs authentication" is signed in from Claude Code's own /mcp.
CLAUDE_LIST_SECONDS = 90
_LINE = re.compile(r"^(?P<name>[^\n]{1,120}?):\s+(?P<target>.+?)\s+-\s+(?P<mark>\S+)\s+(?P<status>[A-Za-z][^\n]{0,80})$")


def _state(status: str) -> str:
    low = status.lower()
    if "needs auth" in low or "authenticat" in low:
        return "needs_auth"
    if "connected" in low and "fail" not in low and "not" not in low:
        return "connected"
    if "pending" in low:
        return "pending"
    if "fail" in low or "error" in low:
        return "failed"
    return "other"


def parse_claude_list(text: str) -> list[dict]:
    """The rows of `claude mcp list`. Outside text: only names, hosts and states are kept, and a name is capped."""
    rows = []
    for line in (text or "").splitlines():
        hit = _LINE.match(line.strip())
        if not hit:
            continue
        name, target = hit.group("name").strip(), hit.group("target").strip()
        if integrations.reserved_server_name(name):
            continue   # Kairos's own servers
        host = urlsplit(target).hostname if "://" in target else ""
        rows.append({"name": name[:80], "host": host or "", "local": not host,
                     "kind": "claude.ai" if name.lower().startswith("claude.ai ") else "plugin" if name.startswith("plugin:") else "claude_code",
                     "state": _state(hit.group("status")), "status": hit.group("status").strip()[:60]})
    return rows[:100]


def claude_connectors(runner=None, homes: Optional[dict] = None) -> dict:
    """Run `claude mcp list` with this account's own Claude sign-in and return its rows. Never raises.

    `homes` picks another of the account's Claude sign-ins: the CLI-home overrides (CLAUDE_CONFIG_DIR) of that sign-in,
    as feat/model-accounts' homes_for_sign_in(id) returns them; None is the account's first sign-in, as before.
    Trusted caller state only, never a path from a request."""
    import subprocess
    from core import claude_cli, cli_env
    exe = claude_cli.preferred_cli_path()
    if not exe:
        import claude_agent_sdk
        bundled = os.path.join(os.path.dirname(claude_agent_sdk.__file__), "_bundled", "claude.exe" if os.name == "nt" else "claude")
        exe = bundled if os.path.exists(bundled) else None
    if not exe and runner is None:
        return {"available": False, "connectors": [], "error": "Claude Code is not installed here."}
    env = cli_env.env_for()
    env.update(homes or {})
    run = runner or (lambda env: subprocess.run([exe, "mcp", "list"], capture_output=True, text=True, encoding="utf-8",
                                                errors="replace", timeout=CLAUDE_LIST_SECONDS, env=env,
                                                stdin=subprocess.DEVNULL, cwd=os.path.expanduser("~")))
    try:
        done = run(env)
    except subprocess.TimeoutExpired:
        return {"available": True, "connectors": [], "error": f"Claude Code did not list its connectors within {CLAUDE_LIST_SECONDS} seconds."}
    except OSError as error:
        return {"available": False, "connectors": [], "error": f"Claude Code could not be started ({type(error).__name__})."}
    rows = parse_claude_list(done.stdout)
    error = "" if rows or done.returncode == 0 else "Claude Code could not list its connectors. Is it signed in?"
    return {"available": True, "connectors": rows, "error": error}
