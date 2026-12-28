"""Auth: single-user-by-default with a real login/session model when enabled,
matching Odysseus's own approach (see Kairos Plan's v2 scoping — "match what
Odysseus uses" for auth was David's explicit call, 2026-08-31).

- AUTH_ENABLED=false (default): single trusted local user, no login screen —
  the sane default for the Electron desktop app running on one person's
  machine. Every request resolves to the one local user.
- AUTH_ENABLED=true: real accounts. bcrypt password hashes, session cookies,
  optional per-user TOTP 2FA, admin/non-admin privilege split. This is the
  mode the plain-web access path ("front door #2") should run in for anyone
  exposing the backend beyond localhost.

Internal identifiers can never be registered as usernames. Codex's
tool calls carry their own per-turn token instead (core/tool_access.py); the
process-wide internal token that once impersonated "internal-tool" was
removed in roadmap phase 2 (2026-10-05).
"""
import contextlib
import datetime
import os
import hashlib
import hmac
import logging
import re
import secrets
import threading
import time
from enum import Enum
from typing import Optional

import bcrypt
import pyotp

from core.atomic_io import StoreBusy, read_store, write_json_atomic
from core.constants import DATA_DIR

AUTH_FILE = os.path.join(DATA_DIR, "auth.json")
SESSIONS_FILE = os.path.join(DATA_DIR, "sessions.json")
PASSWORD_RESETS_FILE = os.path.join(DATA_DIR, "password_resets.json")
START_WAIT = 10     # seconds the start goes on trying to read these three while another program holds one

SESSION_COOKIE_NAME = "jarvis_session"
SESSION_TTL_SECONDS = 7 * 24 * 60 * 60  # 7 days, matches Odysseus

# The account switcher (David's ask 2026-11-11, like Google's): each person signs in once on a device, and the
# device remembers that sign-in so switching back is one click. The device holds one secret, in DEVICE_COOKIE_NAME;
# the server keeps a "remembered" row per account signed in on that device, bound to the secret's hash. A
# remembered row is not a session and its id never leaves the server. Only POST /api/auth/switch opens a session
# from it, after the account's switching PIN when it has one.
#
# The device cookie is a bearer secret, exactly like the session cookie: whoever holds a copy holds that device's
# accounts. It is httponly and samesite=lax, and it is narrowed three ways (review 2026-11-11):
# - it is rotated on every sign-in, switch and sign-out, so a copy goes dead the next time the device switches;
# - a remembered row ends when its password sign-in's session would (SESSION_TTL_SECONDS); after that it only
#   shows as "sign in again" and can open nothing;
# - signing an account out of a device, changing its password, an admin reset or deleting it revoke its rows.
# Switches are serialized (one lock) and each closes every live session the device holds, not only the one sent.
DEVICE_COOKIE_NAME = "kairos_device"
# The first switcher build (an hour on local dev, 2026-11-11) kept one token per account here; still read once.
ACCOUNTS_COOKIE_NAME = "kairos_accounts"
MAX_DEVICE_ACCOUNTS = 9
# An expired remembered sign-in still shows on the switcher (as "sign in again") for this long.
REMEMBER_SHOWN_AFTER_EXPIRY_SECONDS = 30 * 24 * 60 * 60
_TOKEN_SHAPE = re.compile(r"^[A-Za-z0-9_-]{20,64}$")

# A switching PIN (4 to 8 digits, per account, optional): wrong tries are limited. PIN_TRIES_PER_LOCK wrong tries
# in a row lock switching into that account for PIN_LOCK_SECONDS; PIN_FORGET_AFTER wrong tries in a row drop the
# device's remembered sign-in, so only the password gets back in.
PIN_SHAPE = re.compile(r"^[0-9]{4,8}$")
PIN_TRIES_PER_LOCK = 5
PIN_LOCK_SECONDS = 60
PIN_FORGET_AFTER = 10

# Each account's colour, on its avatar ring, the switcher and the app's top edge. Names, not colours: the colours
# themselves are theme tokens (static/css/kairos-theme.css, --acct-<name>), so the CSS never holds raw values.
ACCOUNT_COLORS = ("teal", "blue", "plum", "red", "amber", "green", "slate", "orange")

# Forgot-password sends a short-lived code only to the account's verified mailbox.
#
# Hardened for the public address (Cloudflare plan 2.2 item 3, 2026-12-09): a 6-digit code with a new one every
# 60 seconds allowed 1,440 codes and 7,200 guesses a day. Now at most RESET_REQUESTS_PER_HOUR codes per name an
# hour and RESET_REQUESTS_PER_DAY a day (kept across restarts with the codes), and the code has RESET_CODE_DIGITS
# digits: at most 10 codes x 5 tries = 50 guesses a day against 10^10 codes.
RESET_CODE_TTL_SECONDS = 15 * 60
RESET_REQUEST_COOLDOWN_SECONDS = 60
RESET_MAX_ATTEMPTS = 5
RESET_CODE_DIGITS = 10
RESET_REQUESTS_PER_HOUR = 3
RESET_REQUESTS_PER_DAY = 10

RECENT_AUTH_SECONDS = 5 * 60
FORGE_UNLOCK_IDLE_SECONDS = 30 * 60
FORGE_UNLOCK_MAX_SECONDS = 12 * 3600
MIN_PASSWORD_LENGTH = 12
MAX_PASSWORD_BYTES = 72  # bcrypt's input limit


class LocalIdentity(str):
    """Trusted local principal. Its string value preserves existing owner records and UI responses.

    Authorization and account routing use the singleton's identity, never its serialized value.
    """


SINGLE_USER = LocalIdentity("local")
RESERVED_USERNAMES = frozenset({"internal-tool", "api", str(SINGLE_USER)})


class _Role(Enum):
    MEMBER = "member"
    MACHINE = "machine"
    ADMIN = "admin"


def _stored_role(user: dict) -> _Role:
    if user.get("is_admin") is True:
        return _Role.ADMIN
    return _Role.MACHINE if user.get("machine_access") is True else _Role.MEMBER


def _reserved(username: str) -> bool:
    return username.strip().casefold() in RESERVED_USERNAMES

# With accounts off, every local request used to count as the one admin user,
# so any process on the machine - an agent's shell included, whose sandbox
# limits file writes but not loopback HTTP - could export the backup or wipe
# data through the API (reproduced 2026-09-22). When Electron starts the
# backend it now passes a per-launch secret and gives its own windows a cookie
# holding it; with accounts off, only requests carrying that cookie are the
# local user (core/middleware.py). Taken out of the environment at import,
# before anything starts a child process, so no agent inherits it. A backend
# started without it (a dev server) stays open as before.
UI_COOKIE_NAME = "jarvis_ui"
UI_CODE_TTL_SECONDS = 60


def _take_ui_secret(environ=os.environ) -> Optional[str]:
    return environ.pop("JARVIS_UI_SECRET", None) or None


UI_SECRET = _take_ui_secret()

# One-time codes that hand the cookie to the person's own browser (the tray's
# "Open in browser"): minted only by a request that already holds the cookie,
# single use, and short-lived.
_ui_codes: dict[str, float] = {}


def mint_ui_code() -> str:
    now = time.time()
    for stale in [c for c, expires in _ui_codes.items() if expires < now]:
        _ui_codes.pop(stale, None)
    code = secrets.token_urlsafe(24)
    _ui_codes[code] = now + UI_CODE_TTL_SECONDS
    return code


def redeem_ui_code(code: str) -> bool:
    expires = _ui_codes.pop(code, None) if code else None
    return expires is not None and expires >= time.time()


def owner_or_default(owner: Optional[str]) -> Optional[str]:
    """Who a record belongs to when it names no owner (a chat made before accounts, or through a channel).
    With accounts off every request is the single local user, so it is theirs; with accounts on it is the only
    account's, or no one's when there are several, so one person's old records never show to another."""
    if owner:
        return owner
    if not auth_enabled():
        return SINGLE_USER
    return auth_manager.sole_user() or (SINGLE_USER if not auth_manager.has_any_users() else None)


def auth_enabled() -> bool:
    """True if EITHER the AUTH_ENABLED env var or the persisted setting says
    so. Two sources because they serve different deployments: the env var is
    how scripted/server runs force auth on (scripts/run_remote.py), while the
    setting is how a user turns on accounts from the desktop UI — a packaged
    app gives them nowhere to set an env var.

    Deliberately OR, never AND: neither source can switch auth off when the
    other has turned it on. Turning on remote access (core/remote_access.py)
    sets the persisted flag, so exposing the app to a network can never
    silently leave it running with the single-trusted-local-user bypass.

    Imported lazily to avoid a circular import — core.settings reads
    core.constants, and this module is imported by middleware that settings
    routes depend on."""
    if os.getenv("AUTH_ENABLED", "false").lower() in {"1", "true", "yes"}:
        return True
    try:
        from core import settings as settings_store
        return bool(settings_store.get_setting("auth_enabled"))
    except StoreBusy:
        return True     # never read yet and held by another program: nobody is taken for the one local person
    except Exception:
        return False


# Called with the tokens of sessions that just ended (sign-out, switch, password change, expiry, deleted account):
# core/middleware.py closes the websockets and streams opened with them.
revoke_listeners: list = []

# Called when an authentication factor changes or an account is deleted, to end paired-device sign-ins.
credential_listeners: list = []


def _credentials_changed(username: str) -> None:
    """Raises when a listener could not save it: a password change must not answer yes while a phone can come back."""
    unsaved = None
    for listener in list(credential_listeners):
        try:
            listener(username)
        except OSError as error:
            unsaved = error
        except Exception:
            pass
    if unsaved:
        raise unsaved


# What a wrong user name is checked against, so "no such user" takes as long as "wrong password" (a sign-in that
# answers faster for unknown names tells a caller which names exist). Made once, on first use.
_absent_user_hash: Optional[bytes] = None


def _spend_a_password_check(password: str) -> None:
    global _absent_user_hash
    if _absent_user_hash is None:
        _absent_user_hash = bcrypt.hashpw(secrets.token_urlsafe(16).encode("utf-8"), bcrypt.gensalt())
    try:
        bcrypt.checkpw(password.encode("utf-8"), _absent_user_hash)
    except ValueError:
        pass


def _digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


RECOVERY_COUNT = 10
# F108 (David, 2026-12-23): signed in with the password and the very last recovery code, there is no code left to reset
# two-step sign-in with. For this long after that sign-in, in that one session, a new app's set-up takes the password
# alone. A set-up begun in time may finish within RECENT_AUTH_SECONDS of that password: ten minutes in all at most.
LAST_CODE_RESET_SECONDS = 5 * 60
_LAST_CODE = "signed in with the last code"      # in a proof or a set-up, where a reset with a recovery code keeps its hash
RECOVERY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"    # no 0/O or 1/I, so a code read from paper types right
TRUSTED_BROWSER_SECONDS = 30 * 24 * 3600
TRUSTED_BROWSERS_KEEP = 20


def _recovery_letters(code) -> str:
    return "".join(ch for ch in str(code or "").upper() if ch.isalnum())[:32]


def _recovery_hash(salt: str, code: str) -> str:
    return hashlib.sha256((salt + _recovery_letters(code)).encode()).hexdigest()


class AuthManager:
    def __init__(self) -> None:
        self._lock = threading.RLock()          # every change to an account, from looking at it to saving it
        # Only the writing of the accounts file, and nothing else is called under it: account_id and account_color are
        # asked for by stores that hold their own lock, and a deletion takes those under _lock.
        self._saving = threading.RLock()
        # One another program holds raises StoreBusy and Kairos does not start: read as empty, there would be no
        # accounts, and the first save would make it so (core/start_stores.py waits for it before this).
        self._users: dict = read_store(AUTH_FILE, {"users": {}}, wait=START_WAIT)
        if any(_reserved(name) for name in self._users["users"]):
            message = "Refusing to start: the account store contains a reserved username. Repair the account store before starting Kairos."
            logging.getLogger(__name__).critical(message)
            raise RuntimeError(message)
        self._sessions: dict = read_store(SESSIONS_FILE, {}, wait=START_WAIT)
        self._sessions_unsaved = False      # a save of them failed, and none has worked since
        self._resets: dict = read_store(PASSWORD_RESETS_FILE, {}, wait=START_WAIT)
        # The process key never touches disk. A restart expires codes but retains their request limits.
        self._reset_key = secrets.token_bytes(32)
        for name, row in list(self._resets.items()):
            if "code" in row or "digest" in row:
                self._retire_reset(name)
        self._fresh_proofs: dict[str, tuple[str, float, str, str]] = {}   # digest, until; made with a recovery code: what for, its hash
        self._forge_unlocks: dict[str, tuple[float, float]] = {}   # session -> (idle deadline, hard deadline)
        self._totp_enrollments: dict[str, tuple[str, str, float, str]] = {}   # session, secret, until, a reset's recovery code hash
        self._recovery_pending: dict[str, tuple[str, str, str, float, int]] = {}
        self._last_code_resets: dict[str, float] = {}      # session -> until (monotonic); in memory only: a restart ends them

    # -- users --------------------------------------------------------

    def _save_users(self) -> None:
        with self._saving:      # what is written is what memory has now, so the last to write has every change before it
            write_json_atomic(AUTH_FILE, self._users)

    def _put_user(self, username: str, **fields) -> None:
        """Makes an account, or changes these fields of one. The file first: when it is refused, memory stays as it was."""
        with self._saving:
            users = {**self._users["users"], username: {**self._users["users"].get(username, {}), **fields}}
            write_json_atomic(AUTH_FILE, {**self._users, "users": users})
            self._users["users"] = users

    def _remove_user(self, username: str) -> None:
        with self._saving:
            users = {name: info for name, info in self._users["users"].items() if name != username}
            write_json_atomic(AUTH_FILE, {**self._users, "users": users})
            self._users["users"] = users

    def has_any_users(self) -> bool:
        return bool(self._users.get("users"))

    def sole_user(self) -> Optional[str]:
        """The only account, when there is exactly one. An ownerless chat or
        routine (made before ownership, or through a channel) is then that
        person's: there is no other user whose records it could expose."""
        users = list(self._users.get("users") or {})
        return users[0] if len(users) == 1 else None

    def create_user(self, username: str, password: str, is_admin: bool = False, first: bool = False) -> None:
        """`first`: only when there is no account yet (the first set-up)."""
        if type(username) is not str or not username.strip() or _reserved(username):
            raise ValueError("Choose a non-empty username that is not reserved.")
        if username in self._users["users"]:
            raise ValueError(f"user '{username}' already exists")
        password_hash = self._hash_password(password)       # slow, so before the lock
        with self._lock:
            if first and self._users["users"]:
                raise ValueError("There is an account already. Sign in with it instead.")
            if username in self._users["users"]:            # made meanwhile
                raise ValueError(f"user '{username}' already exists")
            self.drop_sessions(username)    # left from an account of that name that is gone; when that cannot be saved, no account
            self._put_user(username, password_hash=password_hash, is_admin=is_admin, totp_secret=None, totp_enabled=False,
                           created_at=time.time(), account_id=self._new_account_id(first=not self._users["users"]),
                           machine_access=False,            # a separate grant for members only
                           color=self._next_color())

    # -- account colour (the switcher) -----------------------------------

    def _next_color(self) -> str:
        """The least used colour of the palette, earliest first on a tie, so the first eight accounts all differ."""
        used = [u.get("color") for u in self._users["users"].values()]
        return min(ACCOUNT_COLORS, key=lambda c: (used.count(c), ACCOUNT_COLORS.index(c)))

    def account_color(self, username: str) -> Optional[str]:
        """An account's colour; accounts made before colours get theirs the first time it is asked for."""
        user = self._users["users"].get(username)
        if not user:
            return None
        if user.get("color") in ACCOUNT_COLORS:
            return user["color"]
        with self._saving:
            user = self._users["users"].get(username)
            if user and user.get("color") not in ACCOUNT_COLORS:
                user["color"] = self._next_color()
                self._save_users()
            return user["color"] if user else None

    def set_account_color(self, username: str, color: str) -> None:
        with self._lock:
            user = self._users["users"].get(username)
            if not user:
                raise KeyError(f"no such user: {username}")
            if color not in ACCOUNT_COLORS:
                raise ValueError("pick one of the account colours")
            user["color"] = color
            self._save_users()

    # -- sign-in from other Kairos desktops (per account, off by default) --
    # Another computer's Kairos may add this account to its account switcher with the password (and two-step code):
    # routes/phone_app_routes.py desktop_sign_in. Off unless the account turns it on in its own settings here.

    def allows_desktop_sign_in(self, username: str) -> bool:
        user = self._users["users"].get(username)
        return bool(user and user.get("desktop_sign_in") is True)

    def set_desktop_sign_in(self, username: str, enabled: bool) -> None:
        with self._lock:
            user = self._users["users"].get(username)
            if not user:
                raise KeyError(f"no such user: {username}")
            if enabled:
                user["desktop_sign_in"] = True
            else:
                user.pop("desktop_sign_in", None)
            self._save_users()

    # -- switching PIN (optional, per account) ---------------------------

    def has_switch_pin(self, username: str) -> bool:
        user = self._users["users"].get(username)
        return bool(user and user.get("switch_pin_hash"))

    def set_switch_pin(self, username: str, pin: Optional[str]) -> None:
        """Sets (4 to 8 digits) or clears (None) the PIN asked when switching into this account on a device."""
        if username not in self._users["users"]:
            raise KeyError(f"no such user: {username}")
        if pin is not None and not PIN_SHAPE.match(pin):
            raise ValueError("Use 4 to 8 digits.")
        hashed = None if pin is None else bcrypt.hashpw(pin.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")
        with self._lock:
            user = self._users["users"].get(username)
            if not user:
                raise KeyError(f"no such user: {username}")
            if hashed is None:
                user.pop("switch_pin_hash", None)
            else:
                user["switch_pin_hash"] = hashed
            user.pop("pin_failures", None)
            user.pop("pin_locked_until", None)
            self._save_users()

    def check_switch_pin(self, username: str, pin: Optional[str]) -> dict:
        """One try at an account's PIN. Answers {"ok": True}, or {"ok": False, "reason": ...} where reason is
        "required" (no PIN given), "wrong" (with "tries_left" before the next lock), "locked" (with
        "retry_after" seconds; the try was not even checked) or "forget" (too many wrong tries: the caller drops
        the device's remembered sign-in, so only the password gets back in). Wrong tries are counted on the
        account, so they add up across devices and restarts."""
        with self._lock:
            return self._pin_tried(username, pin)

    def _pin_tried(self, username: str, pin: Optional[str]) -> dict:
        user = self._users["users"].get(username)
        if not user or not user.get("switch_pin_hash"):
            return {"ok": True}
        now = time.time()
        locked_until = user.get("pin_locked_until") or 0
        if locked_until > now:
            return {"ok": False, "reason": "locked", "retry_after": int(locked_until - now) + 1}
        if not pin:
            return {"ok": False, "reason": "required"}
        if PIN_SHAPE.match(pin) and bcrypt.checkpw(pin.encode("utf-8"), user["switch_pin_hash"].encode("utf-8")):
            if user.get("pin_failures") or user.get("pin_locked_until"):
                user.pop("pin_failures", None)
                user.pop("pin_locked_until", None)
                self._save_users()
            return {"ok": True}
        failures = int(user.get("pin_failures") or 0) + 1
        if failures >= PIN_FORGET_AFTER:
            user.pop("pin_failures", None)
            user.pop("pin_locked_until", None)
            self._save_users()
            return {"ok": False, "reason": "forget"}
        user["pin_failures"] = failures
        if failures % PIN_TRIES_PER_LOCK == 0:
            wait = PIN_LOCK_SECONDS
            user["pin_locked_until"] = now + wait
            self._save_users()
            return {"ok": False, "reason": "locked", "retry_after": wait}
        self._save_users()
        return {"ok": False, "reason": "wrong", "tries_left": PIN_TRIES_PER_LOCK - failures % PIN_TRIES_PER_LOCK}

    # -- account folders (core/accounts.py, Multi-Account phase 1) ----

    def _new_account_id(self, first: bool) -> str:
        """A folder id for a new account: random, so it is safe on every file system and two names that
        differ only by letter case never share a folder. The first account on an install that so far had
        none takes over the "local" folder the single local user worked in, so nothing has to move."""
        from core.accounts import ACCOUNTS_DIR, LOCAL_ID
        taken = {u.get("account_id") for u in self._users["users"].values()}
        if first and LOCAL_ID not in taken and os.path.isdir(os.path.join(ACCOUNTS_DIR, LOCAL_ID)):
            return LOCAL_ID
        while True:
            candidate = secrets.token_hex(6)
            if candidate not in taken and candidate != LOCAL_ID:
                return candidate

    def account_id(self, username: str) -> Optional[str]:
        """The folder id of an account, or None if there is no such account. Accounts made before folders
        get theirs the first time they are asked for."""
        user = self._users["users"].get(username)
        if not user:
            return None
        if user.get("account_id"):
            return user["account_id"]
        with self._saving:
            user = self._users["users"].get(username)
            if user and not user.get("account_id"):
                user["account_id"] = self._new_account_id(first=len(self._users["users"]) == 1)
                self._save_users()
            return user["account_id"] if user else None

    def username_for_account(self, account_id: str) -> Optional[str]:
        """The user name of an account folder id, or None (the shared "local" folder has no user)."""
        return next((name for name, info in self._users["users"].items() if info.get("account_id") == account_id), None)

    def account_ids(self) -> list[str]:
        return [self.account_id(name) for name in list(self._users["users"])]

    def first_admin_account(self) -> Optional[str]:
        """The account the single local user works in when accounts are off: the earliest admin's."""
        admins = sorted((info.get("created_at") or 0, name) for name, info in self._users["users"].items()
                        if _stored_role(info) is _Role.ADMIN)
        return self.account_id(admins[0][1]) if admins else None

    def verify_password(self, username: str, password: str) -> bool:
        user = self._users["users"].get(username)
        if not user:
            _spend_a_password_check(password)
            return False
        try:
            return bcrypt.checkpw(password.encode("utf-8"), user["password_hash"].encode("utf-8"))
        except ValueError:
            return False

    @staticmethod
    def _password_bytes(password: str) -> bytes:
        encoded = password.encode("utf-8")
        if len(password.strip()) < MIN_PASSWORD_LENGTH or len(encoded) > MAX_PASSWORD_BYTES:
            raise ValueError(f"Use at least {MIN_PASSWORD_LENGTH} characters and at most {MAX_PASSWORD_BYTES} UTF-8 bytes for the password.")
        return encoded

    def _hash_password(self, password: str) -> str:
        return bcrypt.hashpw(self._password_bytes(password), bcrypt.gensalt()).decode("utf-8")

    def _role(self, username: Optional[str]) -> _Role:
        # The typed local principal, or its serialized form in an owner field saved to disk. No account can carry
        # that name: it is reserved, and a store that holds one refuses to start. Roles come from here only.
        if username is SINGLE_USER or (type(username) is str and username == str(SINGLE_USER)):
            return _Role.ADMIN
        return _stored_role(self._users["users"].get(username, {}))

    def is_admin(self, username: Optional[str]) -> bool:
        return self._role(username) is _Role.ADMIN

    def has_machine_access(self, username: Optional[str]) -> bool:
        """Whether this user's chats and bots may use this computer's shell and files. Admins always do (computed,
        whatever the stored flag says); everyone else only when an admin granted it. The single local user is
        the owner of the machine."""
        return self._role(username) in (_Role.ADMIN, _Role.MACHINE)

    def set_machine_access(self, username: str, enabled: bool) -> None:
        with self._lock:
            user = self._users["users"].get(username)
            if not user:
                raise KeyError(f"no such user: {username}")
            if _stored_role(user) is _Role.ADMIN:
                raise ValueError("admins always have machine access")
            user["machine_access"] = bool(enabled)
            self._save_users()

    # -- account/user management (Settings tab, David's ask 2026-08-31,
    # matching Odysseus's Account + Admin > Users panels) -----------------

    def list_users(self) -> list[dict]:
        return [
            {"username": u, "is_admin": self.is_admin(u), "totp_enabled": info.get("totp_enabled", False), "created_at": info.get("created_at"),
             "machine_access": self.has_machine_access(u)}
            for u, info in self._users["users"].items()
        ]

    def change_password(self, username: str, new_password: str, keep_session: Optional[str] = None) -> None:
        with self._lock:
            if username not in self._users["users"]:
                raise KeyError(f"no such user: {username}")
            hashed = self._hash_password(new_password)
            self._factor_changing(username, keep_session, devices=True)
            self._put_user(username, password_hash=hashed)

    def _factor_changing(self, username: str, keep_session: Optional[str], devices: bool = False) -> None:
        self._retire_reset(username)
        self._recovery_pending.pop(username, None)
        self._totp_enrollments.pop(username, None)
        for token in list(self._fresh_proofs):
            if self._sessions.get(token, {}).get("username") == username:
                self._fresh_proofs.pop(token, None)
        for token in list(self._forge_unlocks):
            if self._sessions.get(token, {}).get("username") == username:
                self._forge_unlocks.pop(token, None)
        self._end_last_code_reset(username)                # one use: the reset itself comes through here, as a new password does
        self.revoke_other_sign_ins(username, keep_session)
        if devices:  # paired phones end with a password change or a deletion, not with a second-factor change
            _credentials_changed(username)

    def drop_sessions(self, username: str) -> None:
        """End every open session for one account (after an admin resets its password)."""
        self._drop([t for t, s in self._sessions.items() if s.get("username") == username])

    def set_admin(self, username: str, is_admin: bool) -> None:
        with self._lock:        # counting too: two at once would each see the other admin, and leave none
            user = self._users["users"].get(username)
            if not user:
                raise KeyError(f"no such user: {username}")
            was_admin = _stored_role(user) is _Role.ADMIN
            if not is_admin and self._count_admins() <= 1 and was_admin:
                raise ValueError("can't demote the last admin")
            if is_admin or was_admin:
                user["machine_access"] = False
            if bool(is_admin) != was_admin:
                # A Forge unlock belongs to the role it was confirmed under (security review 2026-12-13).
                for token in list(self._forge_unlocks):
                    if self._sessions.get(token, {}).get("username") == username:
                        self._forge_unlocks.pop(token, None)
            user["is_admin"] = is_admin
            self._save_users()

    def _count_admins(self) -> int:
        return sum(1 for u in self._users["users"].values() if _stored_role(u) is _Role.ADMIN)

    def admins_without_two_factor(self) -> list[str]:
        """Admin accounts with two-step sign-in off. The public address (core/remote_tunnel.py) is not turned on
        while there are any (Cloudflare plan 2.3, decision 6)."""
        return [name for name, info in self._users["users"].items()
                if _stored_role(info) is _Role.ADMIN and not info.get("totp_enabled")]

    def delete_user(self, username: str) -> None:
        with self._lock:
            user = self._users["users"].get(username)
            if not user:
                raise KeyError(f"no such user: {username}")
            if _stored_role(user) is _Role.ADMIN and self._count_admins() <= 1:
                raise ValueError("can't delete the last admin")
            from services import account_closing
            # The files first, all or none: when one cannot be written the account stays, here too.
            account_closing.cancel_sends(username, lambda: self._remove_user(username))
            removed_account = user.get("account_id")
            try:
                self._factor_changing(username, None, devices=True)
            except OSError:     # deleted all the same: its sign-ins end here, and a new account of that name saves it
                logging.getLogger(__name__).warning("the end of a deleted account's sign-ins could not be saved")
                with contextlib.suppress(OSError):
                    self.revoke_other_sign_ins(username, None)
                with contextlib.suppress(OSError):
                    _credentials_changed(username)
        if removed_account:
            try:   # everything this account shared by invite or link ends with it (core/share_store.py)
                from core import share_store
                share_store.revoke_account(removed_account)
            except Exception:  # noqa: BLE001 - the grant also dies on its own: dead_reason checks the account on every request
                logging.getLogger(__name__).warning("share grants of a removed account were not revoked")

    def disable_totp(self, username: str, session: Optional[str] = None) -> None:
        with self._lock:
            user = self._users["users"][username]
            self._factor_changing(username, session)
            user["totp_secret"] = None
            user["totp_enabled"] = False
            user.pop("totp_pending_secret", None)
            user.pop("totp_last_step", None)
            for key in ("recovery", "totp_since", "trusted_browsers"):   # the codes stop working with it
                user.pop(key, None)
            self._save_users()

    # -- recovery codes and trusted browsers (2.4.0 two-step sign-in, host feature two_step_signin) -----------------
    # Only hashes are kept: a salted SHA-256 of each code's letters, upper case, without the dash or spaces. A code
    # is spent by removing its hash. The codes are shown once, when made, and never logged.

    # Both name the authenticator key they were made under (`key`, a digest): a Kairos from before them (2.3) turns
    # two-step sign-in off and on without clearing them, and they must not outlive that key. One without a name was
    # kept before 2026-12-24 and still counts.

    @staticmethod
    def _key_name(user: dict) -> str:
        return _digest("two-step key:" + str(user.get("totp_secret") or ""))

    def _of_this_key(self, user: dict, kept: dict) -> bool:
        return kept.get("key") in (None, self._key_name(user))

    def _recovery(self, user: Optional[dict]) -> dict:
        kept = (user or {}).get("recovery") or {}
        return kept if kept and self._of_this_key(user, kept) else {}

    def make_recovery_codes(self, username: str) -> list[str]:
        """Ten new codes, replacing every earlier one. Returned once, written XXXX-XXXX."""
        codes = ["".join(secrets.choice(RECOVERY_ALPHABET) for _ in range(8)) for _ in range(RECOVERY_COUNT)]
        salt = secrets.token_hex(16)
        with self._lock:
            user = self._users["users"][username]
            self._end_last_code_reset(username)          # there are codes to reset with again: it does not come back once they are used
            user["recovery"] = {"salt": salt, "codes": [_recovery_hash(salt, c) for c in codes], "made_at": time.time(),
                                "key": self._key_name(user)}
            self._save_users()
        return [f"{c[:4]}-{c[4:]}" for c in codes]

    def recovery_codes_left(self, username: str) -> int:
        return len(self._recovery(self._users["users"].get(username)).get("codes") or [])

    def _recovery_match(self, username: str, code: str) -> str:
        """The stored hash of a recovery code that still works, or "" (under _lock)."""
        letters = _recovery_letters(code)
        user = self._users["users"].get(username) or {}
        store = self._recovery(user)
        if len(letters) != 8 or not user.get("totp_enabled") or not store.get("codes"):
            return ""
        digest = _recovery_hash(store["salt"], letters)
        return next((h for h in store["codes"] if secrets.compare_digest(h, digest)), "")

    def use_recovery_code(self, username: str, code: str, spend: bool = True) -> bool:
        """Spend one recovery code; a code works once. `spend` False only looks, for a caller with one more thing to
        check first: it must still spend the code, and go by that answer, before it lets anyone in."""
        with self._lock:
            match = self._recovery_match(username, code)
            if not match or not spend:
                return bool(match)
            self._users["users"][username]["recovery"]["codes"].remove(match)
            self._save_users()
            return True

    def allow_last_code_reset(self, username: str, session: str) -> bool:
        """Called by the sign-in route alone (routes/auth_routes.py login), right after the password and a recovery code
        opened `session`. Only when that code was the last one."""
        with self._lock:
            if self.validate_session(session) != username or not self.totp_enabled(username) or self.recovery_codes_left(username):
                return False
            self._last_code_resets[session] = time.monotonic() + LAST_CODE_RESET_SECONDS
            return True

    def _end_last_code_reset(self, username: str) -> None:
        """Ends it in every session of the account, with a confirmation or a set-up made by it."""
        with self._lock:
            for token in [t for t in self._last_code_resets if self._sessions.get(t, {}).get("username") == username]:
                self._last_code_resets.pop(token, None)
            for token in [t for t, proof in self._fresh_proofs.items() if proof[3] == _LAST_CODE
                          and self._sessions.get(t, {}).get("username") == username]:
                self._fresh_proofs.pop(token, None)
            if (self._totp_enrollments.get(username) or ("", "", 0, ""))[3] == _LAST_CODE:
                self._totp_enrollments.pop(username, None)

    def last_code_reset_left(self, username: str, session: Optional[str]) -> float:
        """Seconds in which this session may still begin a new app's set-up with the password alone; 0 for every other
        session, and once there are recovery codes again."""
        with self._lock:
            left = self._last_code_resets.get(session or "", 0.0) - time.monotonic()
            if left <= 0:
                self._last_code_resets.pop(session or "", None)
                return 0.0
            if self.validate_session(session) != username or not self.totp_enabled(username) or self.recovery_codes_left(username):
                return 0.0
            return left

    def trust_browser(self, username: str) -> str:
        """"Don't ask again on this browser for 30 days": a random token for a cookie; only its digest is kept."""
        token = secrets.token_urlsafe(32)
        with self._lock:
            user = self._users["users"][username]
            now = time.time()
            rows = [r for r in user.get("trusted_browsers") or [] if r.get("until", 0) > now][-(TRUSTED_BROWSERS_KEEP - 1):]
            user["trusted_browsers"] = rows + [{"digest": _digest(token), "until": now + TRUSTED_BROWSER_SECONDS,
                                                "key": self._key_name(user)}]
            self._save_users()
        return token

    def browser_trusted(self, username: str, token: Optional[str]) -> bool:
        if not token or not _TOKEN_SHAPE.fullmatch(token):
            return False
        user = self._users["users"].get(username) or {}
        now = time.time()
        return any(r.get("until", 0) > now and self._of_this_key(user, r) and secrets.compare_digest(r.get("digest", ""), _digest(token))
                   for r in user.get("trusted_browsers") or [])

    def two_step_status(self, username: str) -> dict:
        user = self._users["users"].get(username) or {}
        return {"on": bool(user.get("totp_enabled")), "since": user.get("totp_since"),
                "recovery_left": self.recovery_codes_left(username), "recovery_total": RECOVERY_COUNT}

    # -- TOTP (optional 2FA) -------------------------------------------

    def totp_enabled(self, username: str) -> bool:
        user = self._users["users"].get(username)
        return bool(user and user.get("totp_enabled"))

    def start_totp_enrollment(self, username: str, session: Optional[str] = None, expires: float = 0, recovery: str = "") -> str:
        """Generates a new secret (not yet active) and returns its otpauth:// URI.

        Held apart from the active secret until confirmed: starting a new
        enrollment while 2FA is on must not break the authenticator in use.
        `recovery`: the hash of the recovery code this reset was confirmed with; it is spent when the new app is. Or
        _LAST_CODE: confirmed in the minutes after signing in with the last one."""
        secret = pyotp.random_base32()
        with self._lock:
            if session:
                self._totp_enrollments[username] = (session, secret, expires, recovery)
            else:  # trusted internal callers
                self._users["users"][username]["totp_pending_secret"] = secret
                self._save_users()
        return pyotp.totp.TOTP(secret).provisioning_uri(name=username, issuer_name="Kairos")

    def enrolling_with_recovery(self, username: str, session: Optional[str]) -> str:
        """How the set-up now open in this session was confirmed: "code" (a recovery code), "last" (after signing in with
        the last one), "" (the app's own code, or none was on)."""
        enrollment = self._totp_enrollments.get(username)
        if not enrollment or enrollment[0] != session or not enrollment[3]:
            return ""
        return "last" if enrollment[3] == _LAST_CODE else "code"

    def enrollment_over(self, username: str, session: Optional[str]) -> bool:
        """Has the set-up open in this session run out of time?"""
        enrollment = self._totp_enrollments.get(username)
        return bool(enrollment and enrollment[0] == session and enrollment[2] <= time.monotonic())

    def confirm_totp_enrollment(self, username: str, code: str, session: Optional[str] = None) -> bool:
        with self._lock:
            user = self._users["users"].get(username)
            recovery = ""
            if not user:
                return False
            if session:
                enrollment = self._totp_enrollments.get(username)
                if (not enrollment or enrollment[0] != session or enrollment[2] <= time.monotonic()
                        or self.validate_session(session) != username):
                    return False
                pending, recovery = enrollment[1], enrollment[3]
                if recovery == _LAST_CODE:
                    # It was begun in time and has its own minutes; what ends it otherwise is _end_last_code_reset.
                    if not user.get("totp_enabled") or self.recovery_codes_left(username):
                        return False
                elif recovery and recovery not in (self._recovery(user).get("codes") or []):
                    return False        # that code was used for something else meanwhile: it works once
            else:  # trusted internal callers
                pending = user.get("totp_pending_secret")
            if not pending or not pyotp.totp.TOTP(pending).verify(code, valid_window=1):
                return False
            self._factor_changing(username, session)
            if recovery:
                user.pop("recovery", None)           # a reset: every old code ends with the old app, this one included
            if not user.get("totp_enabled"):
                user["totp_since"] = time.time()     # a changed app keeps the date it was first turned on
            user.pop("trusted_browsers", None)       # a new key: browsers trusted under the old one ask again
            kept = self._recovery(user) if user.get("totp_enabled") else {}
            user["totp_secret"] = pending
            user["totp_enabled"] = True
            if kept:
                kept["key"] = self._key_name(user)   # another app, changed with the old one's own code: the codes stay
            user.pop("totp_pending_secret", None)
            user.pop("totp_last_step", None)  # a new secret: the old one's steps mean nothing
            self._save_users()
            return True

    def verify_totp(self, username: str, code: str) -> bool:
        """A two-step code at sign-in. Each code works once (Cloudflare plan 2.2 item 4): the time step of the last
        accepted code is kept on the account, and a code from that step or an earlier one is refused, so a code
        seen over someone's shoulder or in transit cannot be used again inside its 30 seconds.
        The current step and the one before it are accepted (David, 2026-12-10): a code typed as the 30 seconds
        turn over used to fail. The step the code matched is the one kept, so the replay rule still holds."""
        with self._lock:
            user = self._users["users"].get(username)
            if not user or not user.get("totp_enabled"):
                return False
            totp = pyotp.totp.TOTP(user["totp_secret"])
            current = totp.timecode(datetime.datetime.now())
            step = next((s for s in (current, current - 1)
                         if pyotp.utils.strings_equal(str(code), totp.at(s * totp.interval))), None)
            if step is None:
                return False
            last = user.get("totp_last_step")
            if isinstance(last, int) and step <= last:
                return False
            user["totp_last_step"] = step
            self._save_users()
            return True

    # -- sessions --------------------------------------------------------

    def reauthenticate(self, username: str, session: str, password: str, code: Optional[str],
                       recovery: Optional[str] = None, purpose: str = "pairing", after_last_code: bool = False) -> Optional[str]:
        """`recovery`: one of the account's recovery codes in place of the app's code. Looked at only once the password
        is right, so a mistyped password never spends one. Such a proof opens its `purpose` and nothing else
        (consume_recovery_proof): "pairing" an iPhone, which spends the code now, or "reset", setting up a new
        authenticator, which spends it when the new app is confirmed. Given up halfway, the last code still works.
        `after_last_code`: no second code was sent, for a new app. The password is enough only in a session that has
        last_code_reset_left, and the proof is a "reset" one that begins a set-up inside those minutes only."""
        with self._lock:
            if self.validate_session(session) != username or not self.verify_password(username, password):
                return None
            held = ""
            if self.totp_enabled(username):
                if after_last_code:
                    if purpose != "reset" or recovery or code or not self.last_code_reset_left(username, session):
                        return None
                    held = _LAST_CODE
                elif recovery:
                    held = self._recovery_match(username, recovery)
                    if not held or (purpose != "reset" and not self.use_recovery_code(username, recovery)):
                        return None
                elif not code or not self.verify_totp(username, code):
                    return None
            proof = secrets.token_urlsafe(32)
            self._fresh_proofs[session] = (_digest(proof), time.monotonic() + RECENT_AUTH_SECONDS, purpose if held else "", held)
            return proof

    def consume_recent_auth(self, username: str, session: str, proof: str) -> Optional[float]:
        """A proof made with a recovery code is not one here: it opens only what it was made for."""
        found = self._consume_proof(username, session, proof, "")
        return found and found[0]

    def consume_recovery_proof(self, username: str, session: str, proof: str, purpose: str) -> Optional[tuple[float, str]]:
        """Was this confirmed with a recovery code for exactly this: "pairing" (routes/phone_app_routes.py pair_start)
        or "reset" (routes/auth_routes.py totp_enroll)? Answers its expiry and the code's hash, else None."""
        return self._consume_proof(username, session, proof, purpose)

    def _consume_proof(self, username: str, session: str, proof: str, purpose: str) -> Optional[tuple[float, str]]:
        if not _TOKEN_SHAPE.fullmatch(proof):
            return None
        with self._lock:
            record = self._fresh_proofs.get(session)
            if (not record or record[2] != purpose or record[1] <= time.monotonic() or self.validate_session(session) != username
                    or not secrets.compare_digest(record[0], _digest(proof))):
                return None
            del self._fresh_proofs[session]
            if record[3] == _LAST_CODE and not self.last_code_reset_left(username, session):
                return None             # given in time, but nothing was begun with it: no set-up starts after the five minutes
            return record[1], record[3]

    # The Forge on the public address (core/remote_tunnel.py): open for this browser session after a recent-auth
    # proof, until 30 minutes without a Forge request or 12 hours in all, and never past the session itself.
    def unlock_remote_forge(self, username: str, session: str) -> float:
        now = time.monotonic()
        with self._lock:
            if self.validate_session(session) != username:
                return 0.0
            self._forge_unlocks[session] = (now + FORGE_UNLOCK_IDLE_SECONDS, now + FORGE_UNLOCK_MAX_SECONDS)
            return FORGE_UNLOCK_IDLE_SECONDS

    def remote_forge_unlocked(self, session: str, extend: bool = True) -> bool:
        """`extend`: this request keeps the unlock alive (a change the person made, not a background poll)."""
        now = time.monotonic()
        with self._lock:
            record = self._forge_unlocks.get(session)
            if not record or record[0] <= now or record[1] <= now or not self.validate_session(session):
                self._forge_unlocks.pop(session, None)
                return False
            if extend:
                self._forge_unlocks[session] = (min(now + FORGE_UNLOCK_IDLE_SECONDS, record[1]), record[1])
            return True

    def create_session(self, username: str) -> str:
        token = secrets.token_urlsafe(32)
        self._sessions[token] = {"username": username, "expires_at": time.time() + SESSION_TTL_SECONDS}
        self._save_sessions()
        return token

    def _save_sessions(self) -> None:
        self._sessions_unsaved = True
        write_json_atomic(SESSIONS_FILE, self._sessions)
        self._sessions_unsaved = False

    def _drop(self, tokens) -> None:
        """Ends sessions and remembered rows (and the sessions opened from those rows), saves, and tells the
        listeners, which close any websocket or stream still running on one of them. It also saves with nothing to end
        when an earlier save failed: what ended then is still in the file, and would be back after a restart."""
        ending = set()
        try:
            with self._lock:
                ending = {t for t in tokens if t and t in self._sessions}
                ending |= {t for t, s in self._sessions.items() if s.get("remember") in ending}
                for token in ending:
                    del self._sessions[token]
                    self._fresh_proofs.pop(token, None)
                    self._forge_unlocks.pop(token, None)
                    self._last_code_resets.pop(token, None)
                if ending or self._sessions_unsaved:
                    self._save_sessions()
        finally:        # they have ended also when that could not be saved
            for listener in list(revoke_listeners) if ending else []:
                try:
                    listener(ending)
                except Exception:
                    pass

    def validate_session(self, token: str) -> Optional[str]:
        session = self._sessions.get(token)
        if not session:
            return None
        # A device's remembered sign-in is never a session itself: only the switch route opens one from it.
        if session.get("kind") == "remember":
            return None
        if session["expires_at"] < time.time():
            self.delete_session(token)
            return None
        # Re-check the user still exists — a deleted account's cookie stops
        # authenticating on its next use rather than continuing to work.
        if session["username"] not in self._users["users"]:
            return None
        # A session opened from a remembered sign-in ends with it (signed out of that account on this device).
        parent = session.get("remember")
        if parent and parent not in self._sessions:
            self.delete_session(token)
            return None
        return session["username"]

    def delete_session(self, token: str) -> None:
        self._drop([token])

    def notification_session_valid(self, username: str, binding: str) -> bool:
        """Validate device enrollment without persisting a bearer session token. An enrollment made since the
        account switcher is bound to the device's remembered sign-in for the account, and is valid only while
        that account is the one open on the device: another account's open app never gets this one's pushes."""
        if username not in self._users["users"]:
            return False
        now = time.time()
        for token, row in list(self._sessions.items()):
            if row.get("username") != username or row.get("expires_at", 0) <= now:
                continue
            if not secrets.compare_digest(_digest(token), binding):
                continue
            if row.get("kind") == "remember":
                return any(other.get("remember") == token and other.get("expires_at", 0) > now
                           for other in list(self._sessions.values()))
            return True
        return False

    # -- sign-ins remembered on a device (the account switcher) ----------
    # A device is the hash of its secret (DEVICE_COOKIE_NAME). Its rows: "remember" rows (one per account signed
    # in on it) and the sessions opened from them, each carrying "device". Every change below runs under the lock
    # and rotates the secret; the route sets the new one as the cookie.

    def _device_rows(self, device_hash: Optional[str]) -> list[str]:
        return [t for t, s in self._sessions.items() if device_hash and s.get("device") == device_hash]

    def device_accounts(self, device: Optional[str]) -> list[dict]:
        """The accounts signed in on a device, in sign-in order, each {"username", "id", "expired"}. "id" is the
        server's own row key, never sent to the device."""
        if not device:
            return []
        now, dh = time.time(), _digest(device)
        rows = [(t, s) for t, s in list(self._sessions.items()) if s.get("kind") == "remember" and s.get("device") == dh
                and s.get("username") in self._users["users"]]
        rows.sort(key=lambda r: r[1].get("created_at", 0))
        return [{"username": s["username"], "id": t, "expired": s["expires_at"] <= now} for t, s in rows]

    def _rotate(self, device: Optional[str]) -> str:
        """A new secret for the device: every row bound to the old one moves to it, so the old value opens nothing."""
        new = secrets.token_urlsafe(32)
        old, fresh = (_digest(device) if device else None), _digest(new)
        for token in self._device_rows(old):
            self._sessions[token]["device"] = fresh
        return new

    def _device_sessions(self, device: Optional[str]) -> list[str]:
        dh = _digest(device) if device else None
        return [t for t in self._device_rows(dh) if self._sessions[t].get("kind") != "remember"]

    def device_sign_in(self, device: Optional[str], username: str, open_session: Optional[str] = None) -> tuple[str, str]:
        """A password sign-in on a device: the account joins it (replacing an older row for the same account) and
        becomes the open one. Every session the device held closes. Answers (new device secret, session)."""
        with self._lock:
            ending = self._device_sessions(device) + [open_session]
            ending += [r["id"] for r in self.device_accounts(device) if r["username"] == username]
            self._drop(ending)
            new = self._rotate(device)
            now, dh = time.time(), _digest(new)
            remember, session = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
            self._sessions[remember] = {"username": username, "expires_at": now + SESSION_TTL_SECONDS,
                                        "kind": "remember", "created_at": now, "device": dh}
            self._sessions[session] = {"username": username, "expires_at": now + SESSION_TTL_SECONDS,
                                       "remember": remember, "device": dh}
            self._purge_remembered(now)
            self._save_sessions()
            return new, session

    def device_switch(self, device: Optional[str], username: str, pin: Optional[str], open_session: Optional[str] = None) -> dict:
        """Opens another account signed in on this device. Answers {"ok": True, "device", "session"} or
        {"ok": False, "reason": "absent" | "expired" | one of check_switch_pin's reasons, ...}. On success every
        session the device held closes (including one a parallel switch just opened) and its secret rotates."""
        with self._lock:
            target = next((r for r in self.device_accounts(device) if r["username"] == username), None)
            if target is None:
                return {"ok": False, "reason": "absent"}
            if target["expired"]:
                return {"ok": False, "reason": "expired"}
            check = self.check_switch_pin(username, pin)
            if not check["ok"]:
                if check["reason"] == "forget":
                    self._drop([target["id"]])
                return check
            self._drop(self._device_sessions(device) + [open_session])
            new = self._rotate(device)
            row = self._sessions[target["id"]]
            session = secrets.token_urlsafe(32)
            self._sessions[session] = {"username": username, "expires_at": row["expires_at"], "remember": target["id"],
                                       "device": _digest(new)}
            self._save_sessions()
            return {"ok": True, "device": new, "session": session}

    def device_sign_out(self, device: Optional[str], username: Optional[str] = None) -> Optional[str]:
        """Signs one account (or, with no name, every account) out of a device. Answers the device's new secret,
        or None when nothing is left on it."""
        with self._lock:
            self._drop([r["id"] for r in self.device_accounts(device) if username is None or r["username"] == username])
            if username is None:
                self._drop(self._device_rows(_digest(device) if device else None))
            if not self.device_accounts(device):
                return None
            new = self._rotate(device)
            self._save_sessions()
            return new

    def device_adopt(self, device: Optional[str], session: Optional[str], legacy=()) -> Optional[str]:
        """Brings sign-ins from before device secrets onto this device: an open session with no device behind it,
        and the first switcher build's per-account tokens (the kairos_accounts cookie). Answers the device secret
        to keep: a new one when anything was brought over, else the one given."""
        with self._lock:
            found = []
            row = self._sessions.get(session or "")
            if row and row.get("kind") != "remember" and not row.get("device") and self.validate_session(session):
                remember = row.get("remember")
                if not remember or remember not in self._sessions:
                    remember = secrets.token_urlsafe(32)
                    self._sessions[remember] = {"username": row["username"], "expires_at": row["expires_at"],
                                                "kind": "remember", "created_at": time.time()}
                    row["remember"] = remember
                found.append(remember)
            for token in legacy:
                old = self._sessions.get(token)
                if old and old.get("kind") == "remember" and not old.get("device") and token not in found:
                    found.append(token)
            if not found:
                return device
            device = device or secrets.token_urlsafe(32)
            dh = _digest(device)
            have = {r["username"] for r in self.device_accounts(device)}
            for remember in found:
                entry = self._sessions[remember]
                for token, other in self._sessions.items():
                    if other.get("remember") == remember:
                        other["device"] = dh
                if entry["username"] not in have:
                    entry["device"] = dh
                    have.add(entry["username"])
            new = self._rotate(device)
            self._save_sessions()
            return new

    def revoke_other_sign_ins(self, username: str, keep_session: Optional[str]) -> None:
        """After a password change: every session and remembered sign-in of the account ends, on every device,
        except the session that changed it and the remembered row it came from."""
        keep = {keep_session, self.remember_of(keep_session)} - {None}
        self._drop([t for t, s in list(self._sessions.items()) if s.get("username") == username and t not in keep])

    def _purge_remembered(self, now: float) -> None:
        stale = [t for t, s in self._sessions.items() if s.get("kind") == "remember"
                 and s.get("expires_at", 0) + REMEMBER_SHOWN_AFTER_EXPIRY_SECONDS < now]
        for token in stale:
            del self._sessions[token]

    def remember_of(self, session_token: Optional[str]) -> Optional[str]:
        """The remembered sign-in a session was opened from, if any."""
        row = self._sessions.get(session_token or "")
        return row.get("remember") if row and row.get("kind") != "remember" else None

    def binding_token(self, session_token: Optional[str]) -> Optional[str]:
        """What a device's push enrollment is bound to: the remembered sign-in behind the session (it outlives the
        sessions switching opens and closes), else the session itself. Server-side only, never sent anywhere."""
        return self.remember_of(session_token) or session_token

    # -- account recovery ------------------------------------------------

    def recovery_address(self, username: str) -> Optional[str]:
        return self._users["users"].get(username, {}).get("verified_recovery_address")

    def _code_digest(self, purpose: str, username: str, address: str, code: str) -> str:
        message = "\0".join((purpose, username, address, code))
        return hmac.new(self._reset_key, message.encode("utf-8"), hashlib.sha256).hexdigest()

    @staticmethod
    def _recovery_code() -> str:
        return f"{secrets.randbelow(10 ** RESET_CODE_DIGITS):0{RESET_CODE_DIGITS}d}"

    def start_recovery_verification(self, username: str, session: str, address: str, expires: float) -> str:
        with self._lock:
            code = self._recovery_code()
            digest = self._code_digest("verify", username, address, code)
            self._recovery_pending[username] = (session, address, digest, expires, RESET_MAX_ATTEMPTS)
            return code

    def confirm_recovery_address(self, username: str, session: str, code: str) -> bool:
        with self._lock:
            pending = self._recovery_pending.get(username)
            if (not pending or pending[0] != session or pending[3] <= time.monotonic()
                    or self.validate_session(session) != username):
                return False
            _, address, digest, expires, tries = pending
            if tries <= 1:
                self._recovery_pending.pop(username, None)
            else:
                self._recovery_pending[username] = (session, address, digest, expires, tries - 1)
            given = self._code_digest("verify", username, address, re.sub(r"[\s-]", "", code))
            if not secrets.compare_digest(digest, given):
                return False
            self._factor_changing(username, session)
            self._users["users"][username]["verified_recovery_address"] = address
            self._save_users()
            return True

    def remove_recovery_address(self, username: str, session: str) -> None:
        with self._lock:
            self._factor_changing(username, session)
            self._users["users"][username].pop("verified_recovery_address", None)
            self._save_users()

    # Callers (routes/auth_routes.py) MUST return an identical response
    # whether create_password_reset returns a real code or None (unknown
    # user, or a request already outstanding) - the whole point of a
    # constant-shape response is that this method's return value never
    # leaks whether a username or email exists.

    def create_password_reset(self, username: str, entered_address: str) -> Optional[tuple[str, str]]:
        with self._lock:
            address = self.recovery_address(username)
            if not address or address != entered_address:
                return None
            now = time.time()
            existing = self._resets.get(username) or {}
            if existing.get("requested_at", 0) + RESET_REQUEST_COOLDOWN_SECONDS > now:
                return None
            # Every code asked for in the last day, kept with the code (and after it is used or dropped).
            asked = [t for t in existing.get("requests") or () if isinstance(t, (int, float)) and t > now - 24 * 3600]
            if (len(asked) >= RESET_REQUESTS_PER_DAY
                    or len([t for t in asked if t > now - 3600]) >= RESET_REQUESTS_PER_HOUR):
                return None
            code = self._recovery_code()
            self._resets[username] = {
                "digest": self._code_digest("reset", username, address, code),
                "requested_at": now,
                "expires_at": now + RESET_CODE_TTL_SECONDS,
                "attempts": 0,
                "requests": asked + [now],
            }
            write_json_atomic(PASSWORD_RESETS_FILE, self._resets)
            return address, code

    def _retire_reset(self, username: str) -> None:
        """The code is gone (used, expired or out of tries); the record of when codes were asked for stays for a
        day, so the request limits hold."""
        entry = self._resets.get(username) or {}
        now = time.time()
        asked = [t for t in entry.get("requests") or () if isinstance(t, (int, float)) and t > now - 24 * 3600]
        if asked:
            self._resets[username] = {"requested_at": entry.get("requested_at", 0), "requests": asked}
        else:
            self._resets.pop(username, None)
        if entry:
            write_json_atomic(PASSWORD_RESETS_FILE, self._resets)

    def redeem_password_reset(self, username: str, code: str, new_password: str) -> bool:
        self._password_bytes(new_password)
        with self._lock:
            address = self.recovery_address(username)
            entry = self._resets.get(username)
            if not address or not entry or not entry.get("digest"):
                return False
            if entry["expires_at"] < time.time() or entry.get("attempts", 0) >= RESET_MAX_ATTEMPTS:
                self._retire_reset(username)
                return False
            # Spaces and dashes are ignored, so a code copied in groups still matches.
            given = self._code_digest("reset", username, address, re.sub(r"[\s-]", "", code))
            if not secrets.compare_digest(entry["digest"], given):
                entry["attempts"] = entry.get("attempts", 0) + 1
                write_json_atomic(PASSWORD_RESETS_FILE, self._resets)
                return False
            self.change_password(username, new_password)
            return True


auth_manager = AuthManager()
