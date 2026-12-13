"""Which Claude and Codex sign-in a piece of work uses (Multi-Account phase 3, 2026-11-06).

The first admin keeps the machine default (~/.claude, ~/.codex), so the sign-in that already works keeps
working unchanged. Every other account gets its own folders, <account folder>/cli/claude and
<account folder>/cli/codex, handed to the CLI through CLAUDE_CONFIG_DIR and CODEX_HOME, so each account signs
in to its own Claude and Codex.

Turns run concurrently, so this never touches os.environ: a spawn site asks env_for() for a copy of the
environment (or homes() for just the overrides) and gives that to the child process. A turn on a shared model
connection runs with the OWNER's homes: pass account_for_endpoint(endpoint) as the account.

Several sign-ins per account (2026-12-02, core/cli_sign_ins.py): a connection pinned to an added sign-in
("Work", "Personal") carries its id, and account_for_endpoint() then answers a SignInHome instead of an
account id. Every function here takes one wherever it takes an account, and points only that CLI's
variable at the sign-in's own folder, <account folder>/cli/claude-<id> or cli/codex-<id>. The first
sign-in keeps the folders above, unchanged on disk.
"""
import os
import re
from pathlib import Path
from typing import NamedTuple, Optional, Union

from core import accounts

CLAUDE_VAR = "CLAUDE_CONFIG_DIR"
CODEX_VAR = "CODEX_HOME"
# Codex keeps its login in the OS keyring by default, which is one slot per machine, not per folder.
CODEX_CONFIG = 'cli_auth_credentials_store = "file"\n'


SIGN_IN_ID = re.compile(r"[0-9a-f]{10}")
FOLDER_PREFIX = {"claude": "claude-", "codex": "codex-"}
ENDPOINT_KIND = {"claude_cli": "claude", "codex_cli": "codex"}


class SignInHome(NamedTuple):
    """One added sign-in of one account: whose (fixed when a brain is built), which CLI, and its id."""
    account: str
    kind: str  # "claude" or "codex"
    sign_in: str


Who = Union[None, str, SignInHome]


class SignInUnavailable(PermissionError):
    """A connection names a sign-in that is not the current account's own (removed, or another profile's)."""


def sign_in_folder(account: str, kind: str, sign_in: str) -> str:
    """Where an added sign-in keeps its login: inside the account's own folder, never anywhere else."""
    if kind not in FOLDER_PREFIX or not isinstance(sign_in, str) or not SIGN_IN_ID.fullmatch(sign_in):
        raise SignInUnavailable("not a sign-in")
    return os.path.join(accounts.account_dir(account), "cli", FOLDER_PREFIX[kind] + sign_in)


def _account(account_id: Who) -> Optional[str]:
    """The account whose sign-in this is, or None when it is the machine default's (the first admin's, accounts
    off, nobody signed in)."""
    try:
        account = account_id or accounts.effective_account()
        return None if account == accounts.local_account() else account
    except accounts.NoAccount:
        return None


def account_for_endpoint(endpoint: Optional[dict]) -> Who:
    """The account a CLI turn on this connection signs in as: the owner's when the connection is shared with
    the current account, else None (the current account). A connection pinned to an added sign-in answers
    that sign-in, in the current account; it is never shared, and one the account does not hold is refused."""
    sign_in = (endpoint or {}).get("cli_sign_in")
    if sign_in:
        from core import cli_sign_ins
        kind = ENDPOINT_KIND.get(endpoint.get("kind"))
        if endpoint.get("shared") or not kind:
            raise SignInUnavailable("A sign-in belongs to one profile and can't be shared.")
        account = accounts.effective_account()
        if not cli_sign_ins.exists(kind, sign_in, account):
            raise SignInUnavailable("This sign-in was removed. Choose another model for this chat.")
        return SignInHome(account, kind, sign_in)
    if endpoint and endpoint.get("shared") and endpoint.get("owner_account"):
        return endpoint["owner_account"]
    return None


def _ensure_codex_config(folder: str) -> None:
    config = os.path.join(folder, "config.toml")
    try:
        existing = Path(config).read_text(encoding="utf-8") if os.path.exists(config) else ""
        if "cli_auth_credentials_store" in existing:
            return
        # A top-level key has to come before any [table].
        with open(config, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(CODEX_CONFIG + existing)
    except OSError:
        pass


def _sign_in_homes(home: SignInHome) -> dict:
    """The account's usual homes, with this sign-in's CLI pointed at the sign-in's own folder. A removed sign-in is
    refused, so a chat built before the Remove can never bring its folder back."""
    from core import cli_sign_ins
    if not cli_sign_ins.exists(home.kind, home.sign_in, home.account):
        raise SignInUnavailable("This sign-in was removed. Choose another model for this chat.")
    folder = sign_in_folder(home.account, home.kind, home.sign_in)
    os.makedirs(folder, exist_ok=True)
    if home.kind == "codex":
        _ensure_codex_config(folder)
    return {**homes(home.account), (CLAUDE_VAR if home.kind == "claude" else CODEX_VAR): folder}


def homes(account_id: Who = None) -> dict:
    """The environment overrides that point the CLIs at an account's own sign-in; {} for the machine default."""
    if isinstance(account_id, SignInHome):
        return _sign_in_homes(account_id)
    account = _account(account_id)
    if not account:
        return {}
    root = os.path.join(accounts.account_dir(account), "cli")
    claude, codex = os.path.join(root, "claude"), os.path.join(root, "codex")
    os.makedirs(claude, exist_ok=True)
    os.makedirs(codex, exist_ok=True)
    _ensure_codex_config(codex)
    return {CLAUDE_VAR: claude, CODEX_VAR: codex}


def env_for(account_id: Who = None, base: Optional[dict] = None) -> dict:
    """A copy of base (default: the process environment) with the account's homes applied."""
    env = dict(os.environ if base is None else base)
    env.update(homes(account_id))
    return env


def claude_dir(account_id: Who = None) -> str:
    """The folder the account's Claude keeps its login and settings in."""
    return homes(account_id).get(CLAUDE_VAR) or os.environ.get(CLAUDE_VAR) or os.path.join(os.path.expanduser("~"), ".claude")


def codex_dir(account_id: Who = None) -> str:
    """The folder the account's Codex keeps its login and config in."""
    return homes(account_id).get(CODEX_VAR) or os.environ.get(CODEX_VAR) or os.path.join(os.path.expanduser("~"), ".codex")


def claude_json(account_id: Who = None) -> str:
    """Claude Code's user settings file (MCP servers): inside the account's or sign-in's folder, else inside
    CLAUDE_CONFIG_DIR when Kairos itself runs with one (as the CLI does), else ~/.claude.json."""
    override = homes(account_id).get(CLAUDE_VAR) or os.environ.get(CLAUDE_VAR)
    return os.path.join(override, ".claude.json") if override else os.path.join(os.path.expanduser("~"), ".claude.json")


def import_root(account_id: Who = None) -> Optional[str]:
    """The folder holding an account's own Claude and Codex folders, or None for the machine default. What a
    setup import may read from: another account can never reach the first admin's ~/.claude.json or config.toml."""
    homes_ = homes(account_id)
    return os.path.dirname(homes_[CLAUDE_VAR]) if homes_ else None
