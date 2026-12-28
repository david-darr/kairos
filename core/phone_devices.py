"""Paired phones: the pairing code and the device token the Kairos iPhone app signs in with
(specs/phone-api.md; the contract is docs/PHONE-API.md in the kairos-ios repository).

A phone is paired once. A signed-in desktop session makes a six-digit code (start_pairing); the phone
sends it back with no sign-in at all (claim) and receives a token, `kph_...`, shown that one time. From
then on the phone sends `Authorization: Bearer kph_...` and core/middleware.py treats the request as
that account, exactly like its browser session.

The rules that keep this door narrow:

- Only accounts can pair (accounts on). The token is 256 random bits; this file keeps only its SHA-256
  hash, in data/phone_devices.json. The token itself is never written, logged or returned again.
- A token is bound to the user name AND the account's folder id, so a deleted account's token never
  opens a later account that reuses the name. Whether it is an admin is read from the account on every
  request, never stored with the token.
- A code is six digits, lives ten minutes, works once, and lives in memory only (a restart cancels it).
  One code per account; a new one cancels the old one.
- Wrong tries (security review M6, 2026-12-12): every pairing is its own transaction, with a high-entropy id of its
  own (`pairing_id`, which a client may send with the code to name it). CLAIM_TRIES wrong codes from one address
  inside CLAIM_WINDOW_SECONDS lock that address out for the rest of the window; they never cancel anyone else's
  waiting code. A wrong try is counted against the transaction AND the network it came from: from one network a
  transaction faces at most CLAIM_TRIES guesses, and once it has seen TRANSACTION_TRIES wrong tries from every network
  together it is cancelled. The phone of build 32 sends only a code (no account name or id), so a wrong try cannot be
  pinned on one code: it counts against each waiting transaction, but only for that network. A code therefore faces at
  most TRANSACTION_TRIES guesses in a million, and an outsider can no longer use up a person's pairing from one address.
- A phone token never opens the routes that mint or manage sign-ins (DESKTOP_ONLY): making another
  pairing code, passwords, two-step codes, users, the remote access switches, backups and wipes. Nor
  the two that would hand over the computer itself: the saved website passwords and a Forge terminal.
- A device token opens only what a positive list names (security review M2, 2026-12-12; `device_may_open`): the routes
  core/route_access.py classes as public or remote-account, plus DEVICE_ALSO, the machine-side screens the iPhone app
  shows (Forge, computer view, models, hooks and so on) method by method. A desktop-only route
  that is not listed, an account-security route (REMOTE_SENSITIVE) and an internal one are closed to a device however the
  account is privileged; a new route must be classified (scripts/test_route_access.py fails otherwise), so it cannot
  quietly open to a device. DESKTOP_ONLY below stays the hard "never" list on top of that. Admin rights are separate: a device of an
  admin account passes `require_admin` only on DEVICE_ADMIN (the same machine-side screens and a few admin features
  the app uses), not on every admin route.
- Unpairing, a password change or reset, and deleting the account end the token at once and close the
  streams and websockets opened with it (ended_listeners; core/middleware.py listens).
- A device is a "phone" (the default) or a "mac" (the Mac app, Mac plan unit D1, 2026-12-09), said once in the claim
  and kept on its row. Only a Mac's token opens the tool channel (core/mac_channel.py); otherwise both are the same.
- A "desktop" is another computer's Kairos that added this account to its account switcher (remote accounts,
  2026-12-10): it signs in with the account's password and two-step code instead of a pairing code
  (sign_in_desktop), and only when the account allows it (core/auth.py allows_desktop_sign_in). Its token has exactly
  a phone's rights; it never opens the tool channel and never takes the account's Mac sources. Turning the account's
  setting off ends every desktop's token at once.
- A token that is not used for 90 days stops working (security review H7, 2026-12-11): the device is removed, and the
  phone pairs again. Using a token keeps it alive, so a phone in daily use never notices. Tokens already paired when
  this rule arrived count their 90 days from then (`policy_started_at` in the file), never from an old last_seen_at.
- A device can swap its token for a new one (rotate, POST /api/phone/token/rotate): the old token keeps working until
  the new one is first used or ROTATE_GRACE_SECONDS pass, so a client that crashes before saving the new token, or one
  that never rotates (the iPhone app today), is never logged out by it.
"""
import hashlib
import os
import re
import secrets
import threading
import time
from typing import Optional

from core.atomic_io import read_json, write_json_atomic
from core.auth import auth_enabled, auth_manager
from core.constants import DATA_DIR
from core.try_limits import TryLimit, address_key

DEVICES_FILE = os.path.join(DATA_DIR, "phone_devices.json")

TOKEN_PREFIX = "kph_"
_TOKEN_SHAPE = re.compile(r"kph_[A-Za-z0-9_-]{43}")
DEVICE_ID_SHAPE = re.compile(r"d_[0-9a-f]{24}")
_CODE_SHAPE = re.compile(r"[0-9]{6}")

CODE_TTL_SECONDS = 10 * 60
CLAIM_TRIES = 5          # wrong tries one network gets: against the pairing it is aiming at, and in all
TRANSACTION_TRIES = 30   # wrong tries a waiting pairing takes from every network together before it is cancelled
CLAIM_WINDOW_SECONDS = 10 * 60
MAX_DEVICES_PER_ACCOUNT = 10
LAST_SEEN_SAVE_SECONDS = 60     # a request updates last_seen in memory; the file at most this often
INACTIVE_SECONDS = 90 * 24 * 3600        # a token unused this long ends
ROTATE_AFTER_SECONDS = 30 * 24 * 3600    # clients that rotate do so when their token is this old
ROTATE_GRACE_SECONDS = 7 * 24 * 3600     # the replaced token still works this long, or until the new one is used

CLAIM_PATH = "/api/phone/pair/claim"
DEVICE_KINDS = ("phone", "mac", "desktop")
DESKTOP_SIGN_IN_PATH = "/api/phone/desktop/sign-in"
DEFAULT_NAMES = {"phone": "iPhone", "mac": "Mac", "desktop": "Kairos desktop"}
PHONE_ONLY_CODE = "This code was made with a recovery code, so it pairs an iPhone only. Make a new one with your authenticator app."
WRONG_CODE = "That code is not right or has expired."
TOO_MANY_TRIES = "Too many tries. Make a new code on your desktop."

# Routes a phone token never opens, whatever the account may do in a browser. Everything that mints or
# manages a sign-in stays with the desktop: another pairing code (a stolen token must not be able to pair
# a second phone that survives the first being removed), passwords, two-step codes, the account switcher
# and user management (all of /api/auth but the "who am I" read), the remote access switches, the push
# relay address, and the whole-install backup, restore and wipe. Two more would give a lost phone the
# computer rather than the account: the saved website passwords (list, add, edit, import, unlock and the
# plain-text reveal) and a Forge terminal, which is a shell with the account's rights. Turning the
# terminal on over Remote Access is refused to a phone in the route itself (routes/forge_routes.py),
# because the same address also reads the switch and turns it off, which a phone may do.
DESKTOP_ONLY = (
    re.compile(r"/api/front-desk/access/(google|microsoft)/start"),
    re.compile(r"/api/front-desk/(opportunities/[^/]+/details|prepared/[^/]+(/done)?)"),  # what Kip prepared privately, whole
    re.compile(r"/api/phone/pair/start"),
    re.compile(r"/api/phone/desktop/sign-in"),  # a signed-in device never signs in another one (as pairing)
    re.compile(r"/api/phone/push/relay"),
    re.compile(r"/api/auth/(?!status$).*"),
    re.compile(r"/api/remote(/.*)?"),
    re.compile(r"/api/system/backup(/.*)?"),
    re.compile(r"/api/chat-settings/here/.*"),  # a setting only this computer changes, asked for in a chat
    re.compile(r"/api/bot-lifecycle/backups(/.*)?"),
    re.compile(r"/api/system/wipe(-kinds)?"),
    re.compile(r"/api/browse/passwords(/.*)?"),
    re.compile(r"/api/forge/sessions/[^/]+/terminals(/.*)?"),
    re.compile(r"/api/model-sign-ins/[^/]+/[^/]+/(sign-in|sign-out|remove)"),  # a Claude or ChatGPT login on this computer
    re.compile(r"/api/mcp-connectors/claude/check"),  # starts Claude Code here, which starts its configured servers
    re.compile(r"/api/devices/sources/[^/]+/bots/[^/]+"),  # lets a bot use a Mac source (decision D4): only widened here
    re.compile(r"/api/makes/[^/]+/(edits|versions/[^/]+/restore|branches/[^/]+/adopt)"),  # Library phase 4b: a make's edits are a desktop's
)
def _table(text: str) -> list:
    """Lines of `METHODS pattern` (comma-separated methods, or ANY) as (methods or None, compiled pattern)."""
    rules = []
    for line in text.strip().splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        head, _, rest = line.partition(" ")
        rules.append((None if head == "ANY" else frozenset(head.split(",")), re.compile(rest.strip())))
    return rules


# What a device may open beyond the public and ordinary-account routes: the machine-side screens of the iPhone app
# (kairos-ios, its You, Desktop and Bots tabs), by method. Each is a screen the phone shows; nothing else is here.
DEVICE_ALSO = _table(r"""
GET /api/(computer(/.*)?|cookbook(/.*)?|google/accounts(/.*)?|image-provider|model-setup/status|bots/(keys|logins|connections)(/.*)?|connectors(/.*)?|workspace/browse)
GET /api/settings/(discord-bots|helpers|computer-use|agent-tools)(/.*)?
GET /api/system/(diagnostics|logs|logs/files)
GET /api/forge/(activity|apps/running|projects(/.*)?|root|sessions(/.*)?|terminal/settings)
ANY /api/forge/sessions(/.*)?
POST /api/computer/[^/]+/stop
POST /api/cookbook/(pull/.*|register|engine/(start|stop|download|register|setup)(/.*)?)
POST /api/(image-provider/test|vault/sync|system/custom-tabs/[^/]+/enabled|system/tab-templates/[^/]+|addons/[^/]+)
POST /api/(connectors|hooks|models)/[^/]+/test
POST /api/settings/(agent-tools|computer-use|helpers)
ANY /api/bots/mcp(/.*)?
PATCH /api/(hooks|connectors)/[^/]+
PATCH /api/settings/discord-bots/.*
PATCH /api/models/[^/]+/image-support
PUT /api/(image-provider|bots/connections/.*|settings/discord-bots/.*|forge/terminal/settings)
DELETE /api/(image-provider|google/accounts/[^/]+|hooks/[^/]+|settings/discord-bots/.*|forge/projects/[^/]+|phone/devices/[^/]+)
DELETE /api/cookbook/(models|engine/models)/.*
""")

# The admin-only routes a device of an admin account may use: the screens above, and the few admin features of the
# ordinary account areas the iPhone app shows. Every other admin route needs the desktop or a browser session.
DEVICE_ADMIN = DEVICE_ALSO + _table(r"""
ANY /api/bot-workbench(/.*)?
PUT /api/agent-calls/voices
GET /api/image-provider
GET /api/settings/agent-tools
ANY /api/sandbox/changes(/.*)?
# The bots to pick from for a chat: a device gets names and pictures only (routes/chat_bot_routes.py), less than GET /api/agents.
GET /api/chat-bot/bots
# What a bot can reach in a chat and which chats it answers in: read only (David, 2026-12-24). No change to a bot's access from here.
GET /api/chat-bot/bots/[^/]+/chats
GET /api/chat-bot/chats/[^/]+/access
# Restart to update (host feature phone_update_restart). The token opens the question only: the route asks for the
# account's password every time (routes/remote_update_routes.py). /api/update/restart itself stays closed to a device.
GET /api/phone/update
POST /api/phone/update
""")


def _device_listed(table: list, path: str, method: str) -> bool:
    return any((methods is None or method in methods) and pattern.fullmatch(path) for methods, pattern in table)


def _device_path(path: str) -> str:
    path = re.sub(r"/{2,}", "/", path or "")
    return path.rstrip("/") if len(path) > 1 else path


def device_may_open(path: str, method: str = "GET") -> bool:
    """The positive policy (review M2): may a device token open this route at all? Public and ordinary-account routes, and
    what DEVICE_ALSO names. A desktop-only route (DESKTOP_ONLY), an account-security one and an internal one are closed. (What the account may do there is still the route's own check.)"""
    from core import route_access
    path = _device_path(path)
    method = (method or "GET").upper()
    if method == "HEAD":
        method = "GET"
    if not route_allowed(path):
        return False
    cls = route_access.classify(path, method)
    if cls in (route_access.PUBLIC, route_access.REMOTE_ACCOUNT):
        return True
    if cls is None:
        # No rule names it. scripts/test_route_access.py fails while any route the app serves is unclassified, so what is
        # left is a path no route serves (the app answers 404) or a route a custom tab mounted, which is approved per tab
        # and, for a phone tab's own requests, judged again by core/phone_tab_routing.py.
        return True
    return _device_listed(DEVICE_ALSO, path, "GET" if method == "WS" else method)


def device_may_admin(path: str, method: str = "GET") -> bool:
    """May a device of an admin account use this admin-only route? Only the listed ones (review M2)."""
    method = (method or "GET").upper()
    return device_may_open(path, method) and _device_listed(DEVICE_ADMIN, _device_path(path), "GET" if method in ("HEAD", "WS") else method)


DESKTOP_ONLY_MESSAGE = "Do this in Kairos on your desktop. A paired phone cannot."
# The same refusal to another computer's Kairos signed in to this account: it is a desktop too, just not this one.
DESKTOP_ONLY_MESSAGE_FOR_DESKTOP = "Do this in Kairos on the computer it runs on. Another computer signed in to it cannot."


def refusal_message(kind: str) -> str:
    return DESKTOP_ONLY_MESSAGE_FOR_DESKTOP if kind == "desktop" else DESKTOP_ONLY_MESSAGE

# A local-command (stdio) tool server runs a program on this computer with the account's rights, like a Forge terminal. A paired phone
# may add and edit web-address servers and switch any server off, but never add a local-command server, change one, import them
# (setup import) or switch one on: a bot can propose one (saved off), and the phone must not be what starts it (David, 2026-11-17).
def local_command_server(transport=None, command=None, args=None, stored=None) -> bool:
    """True when a tool-server request names or touches a local command."""
    return transport == "stdio" or command is not None or args is not None or bool(
        stored and stored.get("kind") == "mcp_server" and stored.get("mcp_type") == "stdio")

# Called with the ids of devices whose token just ended (unpaired, password changed, account deleted).
ended_listeners: list = []
# The same moment, with each ended device's row (its kind and account): [(device id, row)]. The token hash is left out.
ended_row_listeners: list = []
# A Mac lost the account's sources to a newly paired Mac (claim with replace_source_mac): (device id, row), no token hash.
# core/mac_channel.py turns its sources off and wipes them.
source_mac_replaced_listeners: list = []


def _source_macs(username: str) -> list[str]:
    """The account's Mac that provides its sources (Mac plan: one per account in v1); a list so a damaged file cannot hide one."""
    return [device_id for device_id in _owned(username)
            if _store.devices[device_id].get("kind") == "mac" and _store.devices[device_id].get("source_mac")]


def source_mac_taken(device_id: str, name: str) -> dict:
    return {"error": "source_mac_taken", "source_mac": {"id": device_id, "name": name},
            "message": f"Your Mac “{name}” already provides this account's sources (Messages, Photos, iCloud Drive, iPhone). "
                       "Pair again with replace_source_mac to move them to this Mac; that turns them off on "
                       f"“{name}” and removes what it shared."}

_lock = threading.RLock()
_codes: dict[str, dict] = {}        # user name -> {"id", "code", "expires_at", "wrong", "by_network"}
_claim_tries = TryLimit(CLAIM_TRIES, CLAIM_WINDOW_SECONDS)
_saved_seen: dict[str, float] = {}  # device id -> when its last_seen_at last reached the file


class PairError(Exception):
    def __init__(self, status: int, detail: str, retry_after: int = 0):
        super().__init__(detail)
        self.status, self.detail, self.retry_after = status, detail, retry_after


def _digest(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _clean(text, limit: int) -> str:
    """A phone names itself; the name is shown in Settings as text. No control characters, bounded."""
    value = re.sub(r"[\x00-\x1f\x7f-\x9f  ]", " ", str(text or ""))
    return " ".join(value.split())[:limit]


# -- the store ----------------------------------------------------------------------------------------------

class _Store:
    """data/phone_devices.json: {"devices": {device id: row}}. A row holds the token's hash, never the token."""

    def __init__(self) -> None:
        self.devices: dict[str, dict] = {}
        self.by_hash: dict[str, str] = {}
        self.policy_started_at = time.time()
        self.load()

    def load(self) -> None:
        self.unsaved = False        # a save failed, and none has worked since
        data = read_json(DEVICES_FILE, {})
        rows = data.get("devices") if isinstance(data, dict) else None
        self.devices = {k: v for k, v in (rows or {}).items() if isinstance(v, dict) and v.get("token_hash")}
        self.by_hash = {}
        for device_id, row in self.devices.items():
            self.by_hash[row["token_hash"]] = device_id
            if row.get("prev_hash"):
                self.by_hash[row["prev_hash"]] = device_id
        started = data.get("policy_started_at") if isinstance(data, dict) else None
        if isinstance(started, (int, float)):
            self.policy_started_at = float(started)
        else:
            # The first start with the 90-day rule: devices paired before it count from now, so none is cut off by it.
            self.policy_started_at = time.time()
            if self.devices:
                self.save()

    def save(self) -> None:
        self.unsaved = True
        write_json_atomic(DEVICES_FILE, {"devices": self.devices, "policy_started_at": self.policy_started_at})
        self.unsaved = False


_store = _Store()


def reload() -> None:
    """Read the file again (a restored backup, or a test's fresh data folder)."""
    with _lock:
        _store.load()
        _codes.clear()
        _saved_seen.clear()
    _claim_tries.clear()


def _view(device_id: str, row: dict) -> dict:
    kind = row.get("kind") if row.get("kind") in DEVICE_KINDS else "phone"
    return {"id": device_id, "username": row["username"], "account_id": row["account_id"], "kind": kind,
            "name": row.get("name") or DEFAULT_NAMES[kind],
            "source_mac": kind == "mac" and bool(row.get("source_mac")),
            "model": row.get("model") or "", "app_version": row.get("app_version") or "",
            "created_at": row.get("created_at") or 0, "last_seen_at": row.get("last_seen_at") or 0}


def _owned(username: str) -> list[str]:
    account_id = auth_manager.account_id(username)
    return [device_id for device_id, row in _store.devices.items()
            if row["username"] == username and row["account_id"] == account_id]


def devices_for(username: str) -> list[dict]:
    """The account's paired phones, oldest first."""
    expire_idle()
    with _lock:
        rows = [_view(device_id, _store.devices[device_id]) for device_id in _owned(username)]
    return sorted(rows, key=lambda r: (r["created_at"], r["id"]))


def paired_count() -> int:
    """How many phones and Macs are paired on this computer, every account together (the Mac's Quit question)."""
    with _lock:
        return len(_store.devices)


# -- pairing ------------------------------------------------------------------------------------------------

def _expire_codes(now: float) -> None:
    for username in [u for u, entry in _codes.items() if entry["expires_at"] <= now]:
        del _codes[username]


def start_pairing(username: str, now: Optional[float] = None, phone_only: bool = False) -> tuple[str, float]:
    """A new code for this account, replacing any it had. Answers (code, expires_at as unix seconds).
    `phone_only`: it was confirmed with a two-step recovery code, which pairs an iPhone and never a Mac."""
    now = time.time() if now is None else now
    if not auth_enabled() or auth_manager.account_id(username) is None:
        raise PairError(400, "Pairing a phone needs a Kairos login. Set one up in Settings > Connections > Remote access.")
    expire_idle(now)    # devices unused for 90 days must not fill the account's places
    with _lock:
        _expire_codes(now)
        if len(_owned(username)) >= MAX_DEVICES_PER_ACCOUNT:
            raise PairError(409, f"This account already has {MAX_DEVICES_PER_ACCOUNT} phones paired. Remove one first.")
        _codes.pop(username, None)
        taken = {entry["code"] for entry in _codes.values()}
        while True:
            code = f"{secrets.randbelow(1_000_000):06d}"
            if code not in taken:
                break
        expires_at = now + CODE_TTL_SECONDS
        _codes[username] = {"id": "pr_" + secrets.token_urlsafe(18), "code": code, "expires_at": expires_at,
                            "wrong": 0, "by_network": {}, "phone_only": phone_only}
        return code, expires_at


def pairing_id(username: str, now: Optional[float] = None) -> Optional[str]:
    """The id of the account's waiting pairing (a high-entropy name for this one transaction), or None."""
    now = time.time() if now is None else now
    with _lock:
        _expire_codes(now)
        entry = _codes.get(username)
        return entry["id"] if entry else None


def cancel_pairing(username: str) -> None:
    with _lock:
        _codes.pop(username, None)


def pairing_waiting(username: str, now: Optional[float] = None) -> bool:
    now = time.time() if now is None else now
    with _lock:
        _expire_codes(now)
        return username in _codes


def _issue(username: str, kind: str, name, model, app_version, now: float) -> dict:
    """A new device and its token for an account (under _lock). Answers {"token", "device"}; the token is nowhere else."""
    account_id = auth_manager.account_id(username)
    if len(_owned(username)) >= MAX_DEVICES_PER_ACCOUNT:
        raise PairError(409, f"This account already has {MAX_DEVICES_PER_ACCOUNT} devices signed in. Remove one first.")
    token = TOKEN_PREFIX + secrets.token_urlsafe(32)
    device_id = "d_" + secrets.token_hex(12)
    row = {"token_hash": _digest(token), "username": username, "account_id": account_id,
           "kind": kind, "name": _clean(name, 60) or DEFAULT_NAMES[kind], "model": _clean(model, 40),
           "app_version": _clean(app_version, 20),
           "created_at": now, "last_seen_at": now}
    if kind == "mac":
        row["source_mac"] = True
    _store.devices[device_id] = row
    _store.by_hash[row["token_hash"]] = device_id
    _store.save()
    _saved_seen[device_id] = now
    return {"token": token, "device": _view(device_id, row)}


def sign_in_desktop(username: str, name="", model="", app_version="", now: Optional[float] = None) -> dict:
    """Another computer's Kairos signs in to this account (its password and two-step code already checked by the route,
    and the account's own setting allows it). Answers {"token", "device"} for a device of kind "desktop"."""
    now = time.time() if now is None else now
    if not auth_enabled() or auth_manager.account_id(username) is None:
        raise PairError(400, "This Kairos has no accounts to sign in to.")
    if not auth_manager.allows_desktop_sign_in(username):
        raise PairError(403, "This account does not allow sign-in from other Kairos desktops.")
    expire_idle(now)    # devices unused for 90 days must not hold the account's places
    with _lock:
        return _issue(username, "desktop", name, model, app_version, now)


def claim(code: str, address: Optional[str], name="", model="", app_version="", now: Optional[float] = None,
          kind: str = "phone", replace_source_mac: bool = False, transaction: Optional[str] = None) -> dict:
    """The phone's side: trade a code for a token. Answers {"token", "device"}; raises PairError (400 for a
    wrong or expired code, 429 once the tries ran out). The token is in the answer and nowhere else.
    `kind`: "phone" or "mac"; anything else is kept as "phone" (routes/phone_app_routes.py refuses it first).
    A Mac when the account's sources already come from another Mac: 409 naming that Mac, and the code is NOT spent, so
    the same person can claim again with `replace_source_mac` (the Mac app's choice screen, unit M3). With it, the old
    Mac stays paired but its sources are turned off and wiped (source_mac_replaced_listeners) and this Mac takes over."""
    now = time.time() if now is None else now
    kind = kind if kind in DEVICE_KINDS else "phone"
    who = address_key(address)
    # Compared against every waiting code, each in constant time, whatever was sent.
    guess = code if isinstance(code, str) and _CODE_SHAPE.fullmatch(code) else "x" * 6
    expire_idle(now)    # a Mac unused for 90 days must not block a new one (source_mac_taken), nor fill the 10 places
    with _lock:
        _expire_codes(now)
        wait = _claim_tries.wait(who, now)
        if wait:
            # A locked-out address is not looked at again: its tries neither match nor count.
            raise PairError(429, TOO_MANY_TRIES, wait)
        # The transactions this try is aimed at: the one it names, or (an older client names none) every waiting one.
        # A network that has already been wrong CLAIM_TRIES times against one gets nowhere with it.
        aimed = {u: e for u, e in _codes.items()
                 if (transaction is None or (isinstance(transaction, str) and secrets.compare_digest(e["id"].encode(), transaction.encode("utf-8", "replace"))))}
        match = None
        for username, entry in aimed.items():
            if secrets.compare_digest(entry["code"].encode(), guess.encode()) and entry["by_network"].get(who, 0) < CLAIM_TRIES:
                match = username
        if match is None or not auth_enabled():
            tries = _claim_tries.add(who, now)
            spent = False
            for username, entry in aimed.items():
                entry["wrong"] += 1
                entry["by_network"][who] = entry["by_network"].get(who, 0) + 1
                if entry["wrong"] >= TRANSACTION_TRIES:
                    del _codes[username]
                    spent = True
            if tries >= CLAIM_TRIES:
                raise PairError(429, TOO_MANY_TRIES, _claim_tries.wait(who, now))
            if spent:
                raise PairError(429, TOO_MANY_TRIES)
            raise PairError(400, WRONG_CODE)
        if kind != "phone" and _codes[match].get("phone_only"):
            raise PairError(403, PHONE_ONLY_CODE)     # a right code: kept for the iPhone it was made for
        holders = _source_macs(match) if kind == "mac" else []
        if holders and not replace_source_mac:
            old = _store.devices[holders[0]]
            raise PairError(409, source_mac_taken(holders[0], old.get("name") or "Mac"))   # a right code: kept for the retry
        del _codes[match]   # single use, whatever happens next (bar the 409 just above)
        if auth_manager.account_id(match) is None:
            raise PairError(400, WRONG_CODE)
        made = _issue(match, kind, name, model, app_version, now)
        replaced = []
        for old_id in holders:
            _store.devices[old_id]["source_mac"] = False
            replaced.append((old_id, {k: v for k, v in _store.devices[old_id].items() if k not in ("token_hash", "prev_hash", "prev_until")}))
        if replaced:
            _store.save()
    for old_id, old_row in replaced:
        for listener in list(source_mac_replaced_listeners):
            try:
                listener(old_id, old_row)
            except Exception:
                pass
    return made


# -- signing in with a token --------------------------------------------------------------------------------

def presented_token(connection) -> Optional[str]:
    """The phone token this request or websocket carries, valid or not; None when it carries none.
    Only the Authorization header is read: a token in an address would end up in logs and history."""
    try:
        header = connection.headers.get("authorization") or ""
    except Exception:
        return None
    scheme, _, value = header.partition(" ")
    value = value.strip()
    if scheme.lower() != "bearer" or not value.startswith(TOKEN_PREFIX):
        return None
    return value


def _idle(row: dict, now: float) -> bool:
    """Has this device gone unused for INACTIVE_SECONDS? A device paired before the rule counts from the rule's start."""
    return now - max(row.get("last_seen_at") or 0, _store.policy_started_at) > INACTIVE_SECONDS


def _retire_previous(device_id: str, row: dict) -> None:
    """Forget a replaced token (under _lock)."""
    old = row.pop("prev_hash", None)
    row.pop("prev_until", None)
    if old and _store.by_hash.get(old) == device_id:
        del _store.by_hash[old]


def expire_idle(now: Optional[float] = None) -> int:
    """End every device unused for 90 days. Answers how many. Called when the list is read and before a device is added."""
    now = time.time() if now is None else now
    with _lock:
        idle = [device_id for device_id, row in _store.devices.items() if _idle(row, now)]
    _end(idle)
    return len(idle)


def rotate(device_id: str, now: Optional[float] = None) -> Optional[dict]:
    """A new token for a device that is signed in now; its old token works on until the new one is first used or
    ROTATE_GRACE_SECONDS pass. Answers {"token", "device_id"}, or None for an unknown device. The token is nowhere else."""
    now = time.time() if now is None else now
    with _lock:
        row = _store.devices.get(device_id)
        if row is None:
            return None
        _retire_previous(device_id, row)    # a second rotation before the first was used: the first goes
        token = TOKEN_PREFIX + secrets.token_urlsafe(32)
        row["prev_hash"], row["prev_until"] = row["token_hash"], now + ROTATE_GRACE_SECONDS
        row["token_hash"] = _digest(token)
        row["rotated_at"] = now
        _store.by_hash[row["token_hash"]] = device_id     # the old hash stays mapped for its grace
        _store.save()
        return {"token": token, "device_id": device_id}


def resolve(token: Optional[str], now: Optional[float] = None) -> Optional[dict]:
    """The device a token belongs to, or None: unknown, removed, its account gone, or accounts off."""
    if not isinstance(token, str) or not _TOKEN_SHAPE.fullmatch(token) or not auth_enabled():
        return None
    digest = _digest(token)
    now = time.time() if now is None else now
    with _lock:
        device_id = _store.by_hash.get(digest)
        row = _store.devices.get(device_id) if device_id else None
        if row is None or not (secrets.compare_digest(row["token_hash"], digest)
                               or (row.get("prev_hash") and secrets.compare_digest(row["prev_hash"], digest))):
            return None
        if auth_manager.account_id(row["username"]) != row["account_id"]:
            return None     # the account was deleted (and perhaps made again under the same name)
        if row.get("kind") == "desktop" and not auth_manager.allows_desktop_sign_in(row["username"]):
            return None     # the account stopped allowing other Kairos desktops (turning it off also removes them)
        if _idle(row, now):
            expired = device_id
        else:
            expired, save_now = None, False
            if digest == row.get("prev_hash"):
                if row.get("prev_until", 0) <= now:
                    return None     # the replaced token's grace has passed
            elif row.get("prev_hash"):
                _retire_previous(device_id, row)    # the new token is in use: the old one is done
                save_now = True
            row["last_seen_at"] = now
            if save_now or now - _saved_seen.get(device_id, 0) >= LAST_SEEN_SAVE_SECONDS:
                _saved_seen[device_id] = now
                try:
                    _store.save()
                except OSError:
                    pass
            return _view(device_id, row)
    _end([expired])    # unused for 90 days: removed, outside the lock's work above
    return None


def device_for(connection) -> Optional[dict]:
    """The paired phone this request is signed in as, or None (a browser session, or nobody)."""
    token = presented_token(connection)
    return resolve(token) if token else None


def still_valid(device_id: str, token_hash: str) -> bool:
    """For a stream or websocket opened with a token: is that same token still good?"""
    if not auth_enabled():
        return False
    with _lock:
        row = _store.devices.get(device_id)
        if not row or auth_manager.account_id(row["username"]) != row["account_id"]:
            return False
        if secrets.compare_digest(row["token_hash"], token_hash):
            return True
        return bool(row.get("prev_hash") and secrets.compare_digest(row["prev_hash"], token_hash)
                    and row.get("prev_until", 0) > time.time())


def token_hash(token: str) -> str:
    return _digest(token)


def route_allowed(path: str) -> bool:
    """May a phone token open this path at all? (What the account may do there is the route's own check.)
    The path is judged as the router would come to see it: doubled slashes folded and a trailing slash dropped
    (the router redirects one to the other), so no spelling of a desktop-only path reads as some other path."""
    path = re.sub(r"/{2,}", "/", path or "")
    if len(path) > 1:
        path = path.rstrip("/")
    return not any(rule.fullmatch(path) for rule in DESKTOP_ONLY)


# -- ending tokens ------------------------------------------------------------------------------------------

def _end(device_ids: list[str]) -> None:
    """Also with none to end it saves what an earlier try could not: those would be back after a restart."""
    removed, rows = [], []
    try:
        _take_out(device_ids, removed, rows)
    finally:        # they have ended also when that could not be saved
        _tell_ended(removed, rows)


def _take_out(device_ids: list[str], removed: list, rows: list) -> None:
    with _lock:
        for device_id in device_ids:
            row = _store.devices.pop(device_id, None)
            if row:
                _store.by_hash.pop(row["token_hash"], None)
                if row.get("prev_hash"):
                    _store.by_hash.pop(row["prev_hash"], None)
                _saved_seen.pop(device_id, None)
                removed.append(device_id)
                rows.append((device_id, {k: v for k, v in row.items() if k not in ("token_hash", "prev_hash", "prev_until")}))
        if removed or _store.unsaved:
            _store.save()


def _tell_ended(removed: list, rows: list) -> None:
    if removed:
        for listener in list(ended_listeners):
            try:
                listener(removed)
            except Exception:
                pass
        for listener in list(ended_row_listeners):
            try:
                listener(rows)
            except Exception:
                pass


def revoke(username: str, device_id: str) -> bool:
    """Unpair one of the account's own phones. False when it is not theirs (or not there)."""
    with _lock:
        if device_id not in _owned(username):
            _end([])
            return False
    _end([device_id])
    return True


def revoke_kind(username: str, kind: str) -> int:
    """End every device of one kind the account has (its desktops, when it stops allowing them). Answers how many."""
    with _lock:
        mine = [device_id for device_id in _owned(username) if _store.devices[device_id].get("kind") == kind]
    _end(mine)
    return len(mine)


def revoke_account(username: str) -> None:
    """Every phone paired to a user name, whatever folder id the rows carry: the password changed, or the
    account was deleted (its folder id can no longer be asked for)."""
    with _lock:
        mine = [device_id for device_id, row in _store.devices.items() if row["username"] == username]
        _codes.pop(username, None)
    _end(mine)


def _credentials_changed(username: str) -> None:
    revoke_account(username)


from core import auth as _auth_module  # noqa: E402
_auth_module.credential_listeners.append(_credentials_changed)
