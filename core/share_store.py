"""The sharer's side of sharing a make or a canvas design with people outside this account (Share build, 2026-12-13).

Spec: Kairos Media/design-viewer/share-proposal.md, "Build spec". One install-wide SQLite file (DATA_DIR/shares.db), not
a per-account folder, because a request that arrives with a token has no account: the token's row names the owner, and
the route then works in that account (core/accounts.as_account).

    grants   one per invite or link: kind (make|design), item id, owner account, scope (link|person), the invited email,
             role (viewer|editor), created, expires (NULL only for a permanent editor), revoked, views, first open.
             Only the SHA-256 hash of the token is kept (the token itself is shown once, in the invite or the link).
    keys     one per person AND install, made after the emailed code was entered: the SHA-256 hash of a long random
             access key that another Kairos presents on every call. Ends with its grant.
    codes    the 6-digit code emailed to the invited address: salted hash, 10 minutes, five wrong tries lock it.
    audit    create, accept, revoke, role, first open, each edit. Never a token, a key or a code.

Every request re-reads the row (`resolve`, `resolve_key`): revoke, expiry, a deleted or trashed item and a removed
account end a grant at once, with no cache. Tokens and keys are 192 and 256 random bits; nothing here ever logs one.
"""
from __future__ import annotations

import contextlib
import hashlib
import hmac
import logging
import os
import re
import secrets
import sqlite3
import threading
import time
from typing import Callable, Optional

from core.constants import DATA_DIR

logger = logging.getLogger(__name__)
audit_logger = logging.getLogger("kairos.share.audit")

DB_PATH: Optional[str] = None   # test override; normally DATA_DIR/shares.db
KINDS = ("make", "design")
ROLES = ("viewer", "editor")
SCOPES = ("link", "person")
DAY = 86400.0
EXPIRY_DAYS = (1, 7, 30)
DEFAULT_DAYS = 7
MAX_GRANTS_PER_ITEM = 60
CODE_SECONDS = 600
CODE_TRIES = 5
CODE_LOCK_SECONDS = 900
CODE_SENDS_PER_HOUR = 3
TOKEN_SHAPE = re.compile(r"[A-Za-z0-9_-]{32,64}")
INSTALL_SHAPE = re.compile(r"[A-Za-z0-9_-]{16,64}")
EMAIL_SHAPE = re.compile(r"[^\s@<>,;\"']{1,64}@[^\s@<>,;\"']{1,190}\.[^\s@<>,;\"']{2,24}")

_lock = threading.RLock()
_ready: set = set()


class ShareError(ValueError):
    """A refusal with the HTTP status a route should answer."""

    def __init__(self, message: str, status: int = 422):
        super().__init__(message)
        self.status = status


# -- the file ------------------------------------------------------------------------------------------------------

def db_path() -> str:
    return DB_PATH or os.path.join(DATA_DIR, "shares.db")


_SCHEMA = """
CREATE TABLE IF NOT EXISTS grants (
  id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, item_id TEXT NOT NULL,
  owner_account TEXT NOT NULL, owner_user TEXT, scope TEXT NOT NULL, email TEXT, role TEXT NOT NULL,
  created REAL NOT NULL, expires REAL, revoked REAL, revoked_why TEXT, created_by TEXT,
  last_seen REAL, views INTEGER NOT NULL DEFAULT 0, first_open REAL, accepted REAL);
CREATE INDEX IF NOT EXISTS grants_item ON grants (kind, item_id, owner_account);
CREATE TABLE IF NOT EXISTS keys (
  id TEXT PRIMARY KEY, grant_id TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, install TEXT NOT NULL, label TEXT,
  created REAL NOT NULL, last_seen REAL, revoked REAL);
CREATE INDEX IF NOT EXISTS keys_grant ON keys (grant_id);
CREATE TABLE IF NOT EXISTS codes (
  grant_id TEXT PRIMARY KEY, code_hash TEXT, salt TEXT, expires REAL, failures INTEGER NOT NULL DEFAULT 0,
  locked_until REAL, install TEXT, sends INTEGER NOT NULL DEFAULT 0, window_start REAL);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at REAL NOT NULL, event TEXT NOT NULL, grant_id TEXT, who TEXT, detail TEXT);
"""


@contextlib.contextmanager
def _db():
    path = db_path()
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    conn = sqlite3.connect(path, timeout=15, isolation_level=None)
    conn.row_factory = sqlite3.Row
    try:
        if path not in _ready:
            conn.executescript(_SCHEMA)
            _ready.add(path)
        yield conn
    finally:
        conn.close()


def _now() -> float:
    return time.time()


# -- tokens ----------------------------------------------------------------------------------------------------------

def new_token() -> str:
    """192 random bits, URL-safe, 32 characters (never a short word, so core/tunnel_guard.log_path always masks it)."""
    return secrets.token_urlsafe(24)


def new_key() -> str:
    """An access key: 256 random bits, 43 characters."""
    return secrets.token_urlsafe(32)


def hash_secret(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def token_shaped(value) -> bool:
    return isinstance(value, str) and TOKEN_SHAPE.fullmatch(value) is not None


def clean_email(value) -> str:
    text = str(value or "").strip().lower()
    if not EMAIL_SHAPE.fullmatch(text) or ".." in text:
        raise ShareError("Enter a valid email address.")
    return text


# -- grants ----------------------------------------------------------------------------------------------------------

def _row(row) -> Optional[dict]:
    return dict(row) if row is not None else None


def expiry_for(scope: str, role: str, days) -> Optional[float]:
    """Seconds from now, or None for permanent. Links and viewers: 1, 7 or 30 days. Only an editor can be permanent."""
    if days in (None, "permanent", 0):
        if scope == "person" and role == "editor":
            return None
        raise ShareError("Only an editor invited by email can be permanent. Pick 1, 7 or 30 days.")
    if isinstance(days, bool) or not isinstance(days, int) or days not in EXPIRY_DAYS:
        raise ShareError("Expiry is 1, 7 or 30 days.")
    return days * DAY


def create_grant(*, kind: str, item_id: str, owner_account: str, owner_user: Optional[str], scope: str, role: str = "viewer",
                 email: Optional[str] = None, days=DEFAULT_DAYS, created_by: Optional[str] = None,
                 now: Optional[float] = None) -> tuple[dict, str]:
    """A new invite or link. Returns (the grant, the token), the token shown to the sharer once."""
    if kind not in KINDS or scope not in SCOPES or role not in ROLES:
        raise ShareError("Not a valid share.")
    if scope == "link":
        role, email = "viewer", None   # a link is always view-only
    else:
        email = clean_email(email)
    seconds = expiry_for(scope, role, days)
    now = _now() if now is None else now
    token = new_token()
    gid = secrets.token_hex(8)
    with _lock, _db() as db:
        live = db.execute("SELECT COUNT(*) FROM grants WHERE kind=? AND item_id=? AND owner_account=? AND revoked IS NULL",
                          (kind, item_id, owner_account)).fetchone()[0]
        if live >= MAX_GRANTS_PER_ITEM:
            raise ShareError(f"This item already has {MAX_GRANTS_PER_ITEM} shares. Remove some first.")
        if scope == "person":
            # Inviting the same address again replaces its earlier invite: the old token and keys stop working.
            for old in db.execute("SELECT id FROM grants WHERE kind=? AND item_id=? AND owner_account=? AND scope='person' "
                                  "AND email=? AND revoked IS NULL", (kind, item_id, owner_account, email)).fetchall():
                _revoke(db, old["id"], "replaced by a new invite", now)
        db.execute("INSERT INTO grants (id, token_hash, kind, item_id, owner_account, owner_user, scope, email, role, created, "
                   "expires, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                   (gid, hash_secret(token), kind, item_id, owner_account, owner_user, scope, email, role, now,
                    None if seconds is None else now + seconds, created_by))
        _audit(db, "create", gid, created_by, f"{scope} {role} {kind}")
    return get(gid), token


def get(grant_id: str) -> Optional[dict]:
    with _db() as db:
        return _row(db.execute("SELECT * FROM grants WHERE id=?", (grant_id,)).fetchone())


def by_token(token) -> Optional[dict]:
    """The grant a token names, in any state (None for a token that names nothing)."""
    if not token_shaped(token):
        return None
    with _db() as db:
        return _row(db.execute("SELECT * FROM grants WHERE token_hash=?", (hash_secret(token),)).fetchone())


def owner_alive(account: str) -> bool:
    """Is the sharer's account still here? (With accounts off there is one local account, always here.)"""
    try:
        from core.auth import auth_enabled, auth_manager
        if not auth_enabled():
            return True
        return auth_manager.username_for_account(account) is not None
    except Exception:  # noqa: BLE001 - unreadable user list: treat as gone, never as open
        return False


def _item_alive(kind: str, owner_account: str, item_id: str) -> bool:
    """Does the item still sit in its owner's live folder? A deleted item is gone, and a trashed one has moved out
    (core/content_trash.py moves the folder), so both read as gone here, at once."""
    from core import accounts
    try:
        with accounts.as_account(owner_account):
            if kind == "make":
                from core import chat_makes
                return chat_makes.exists(item_id)
            from core import design_store
            return design_store.exists(item_id)
    except Exception:  # noqa: BLE001
        return False


# Replaceable in tests that have no real item.
item_alive: Callable[[str, str, str], bool] = _item_alive


def dead_reason(grant: dict, now: Optional[float] = None) -> Optional[str]:
    """Why a grant no longer works, or None while it does. Read fresh on every request."""
    now = _now() if now is None else now
    if grant.get("revoked"):
        return "revoked"
    if grant.get("expires") is not None and grant["expires"] <= now:
        return "expired"
    if not owner_alive(grant["owner_account"]):
        return "account removed"
    if not item_alive(grant["kind"], grant["owner_account"], grant["item_id"]):
        return "item gone"
    return None


def resolve(token, now: Optional[float] = None) -> Optional[dict]:
    """The live grant for a token, or None for a token that is wrong, expired, revoked, whose item was deleted or
    trashed or whose sharer's account was removed. A grant found dead for a lasting reason is revoked on the spot,
    so restoring a trashed item never brings an old link back."""
    grant = by_token(token)
    if grant is None:
        return None
    why = dead_reason(grant, now)
    if why in ("item gone", "account removed"):
        revoke(grant["id"], "system", why)
    return None if why else grant


def touch(grant: dict, *, who: str = "viewer") -> None:
    """A view: count it and, the first time, write the audit line."""
    now = _now()
    with _lock, _db() as db:
        row = db.execute("SELECT first_open FROM grants WHERE id=?", (grant["id"],)).fetchone()
        first = row is not None and row["first_open"] is None
        db.execute("UPDATE grants SET views=views+1, last_seen=?, first_open=COALESCE(first_open, ?) WHERE id=?",
                   (now, now, grant["id"]))
        if first:
            _audit(db, "first_open", grant["id"], who, grant["scope"])


def _revoke(db, grant_id: str, why: str, now: float) -> bool:
    cur = db.execute("UPDATE grants SET revoked=?, revoked_why=? WHERE id=? AND revoked IS NULL", (now, why[:80], grant_id))
    if cur.rowcount:
        db.execute("UPDATE keys SET revoked=? WHERE grant_id=? AND revoked IS NULL", (now, grant_id))
        db.execute("DELETE FROM codes WHERE grant_id=?", (grant_id,))
    return bool(cur.rowcount)


def revoke(grant_id: str, who: Optional[str] = None, why: str = "revoked") -> bool:
    with _lock, _db() as db:
        done = _revoke(db, grant_id, why, _now())
        if done:
            _audit(db, "revoke", grant_id, who, why)
        return done


def revoke_item(kind: str, item_id: str, owner_account: str, why: str) -> int:
    """The item was deleted or trashed: every share of it ends for good."""
    with _lock, _db() as db:
        ids = [r["id"] for r in db.execute("SELECT id FROM grants WHERE kind=? AND item_id=? AND owner_account=? AND revoked IS NULL",
                                           (kind, item_id, owner_account)).fetchall()]
        for gid in ids:
            _revoke(db, gid, why, _now())
            _audit(db, "revoke", gid, "system", why)
        return len(ids)


def item_removed(kind: str, item_id: str, why: str) -> None:
    """Called where an item is deleted or trashed (core/chat_makes.py, core/design_store.py, core/content_trash.py), in the
    owner's account. Never raises: the grant also dies on its own, because every request checks the item is still there."""
    try:
        from core import accounts
        revoke_item(kind, item_id, accounts.effective_account(), why)
    except Exception:  # noqa: BLE001
        logger.warning("share grants of a removed %s were not revoked", kind)


def revoke_account(owner_account: str, why: str = "account removed") -> int:
    """The sharer's account was removed: everything it shared ends."""
    with _lock, _db() as db:
        ids = [r["id"] for r in db.execute("SELECT id FROM grants WHERE owner_account=? AND revoked IS NULL", (owner_account,)).fetchall()]
        for gid in ids:
            _revoke(db, gid, why, _now())
            _audit(db, "revoke", gid, "system", why)
        return len(ids)


def set_role(grant_id: str, role: str, who: Optional[str] = None) -> dict:
    if role not in ROLES:
        raise ShareError("Role is viewer or editor.")
    with _lock, _db() as db:
        row = db.execute("SELECT * FROM grants WHERE id=? AND revoked IS NULL", (grant_id,)).fetchone()
        if row is None:
            raise ShareError("That share is gone.", 404)
        if row["scope"] == "link":
            raise ShareError("A link is always view-only.")
        if role == "viewer" and row["expires"] is None:
            # A permanent editor who becomes a viewer gets the default 7 days (only an editor can be permanent).
            db.execute("UPDATE grants SET expires=? WHERE id=?", (_now() + DEFAULT_DAYS * DAY, grant_id))
        db.execute("UPDATE grants SET role=? WHERE id=?", (role, grant_id))
        _audit(db, "role", grant_id, who, role)
    return get(grant_id)


def set_expiry(grant_id: str, days, who: Optional[str] = None) -> dict:
    with _lock, _db() as db:
        row = db.execute("SELECT * FROM grants WHERE id=? AND revoked IS NULL", (grant_id,)).fetchone()
        if row is None:
            raise ShareError("That share is gone.", 404)
        seconds = expiry_for(row["scope"], row["role"], days)
        db.execute("UPDATE grants SET expires=? WHERE id=?", (None if seconds is None else _now() + seconds, grant_id))
        _audit(db, "expiry", grant_id, who, str(days))
    return get(grant_id)


def status_of(grant: dict, has_key: bool, now: Optional[float] = None) -> str:
    now = _now() if now is None else now
    if grant.get("revoked"):
        return "revoked"
    if grant.get("expires") is not None and grant["expires"] <= now:
        return "expired"
    return "accepted" if has_key else "invited"


def list_for_item(kind: str, item_id: str, owner_account: str, now: Optional[float] = None) -> list[dict]:
    """The sharer's list for one item: people and links with role, expiry and status. Never a token or a key."""
    now = _now() if now is None else now
    out = []
    with _db() as db:
        for g in db.execute("SELECT * FROM grants WHERE kind=? AND item_id=? AND owner_account=? AND revoked IS NULL "
                            "ORDER BY created", (kind, item_id, owner_account)).fetchall():
            keys = db.execute("SELECT COUNT(*) FROM keys WHERE grant_id=? AND revoked IS NULL", (g["id"],)).fetchone()[0]
            out.append({"id": g["id"], "scope": g["scope"], "email": g["email"], "role": g["role"], "created": g["created"],
                        "expires": g["expires"], "permanent": g["expires"] is None, "status": status_of(dict(g), keys > 0, now),
                        "installs": keys, "views": g["views"], "last_seen": g["last_seen"], "first_open": g["first_open"]})
    return out


# -- the emailed code ------------------------------------------------------------------------------------------------

def _code_hash(code: str, salt: str, grant_id: str) -> str:
    return hash_secret(f"{salt}:{grant_id}:{code}")


def issue_code(grant: dict, install: str, now: Optional[float] = None) -> str:
    """A fresh 6-digit code for an invite, to be emailed to the invited address. Refused for a link (no address), while
    locked after five wrong tries, and after three sends in an hour."""
    now = _now() if now is None else now
    if grant["scope"] != "person" or not grant.get("email"):
        raise ShareError("This share has no address to send a code to.", 400)
    if not isinstance(install, str) or not INSTALL_SHAPE.fullmatch(install):
        raise ShareError("Not a valid install.", 400)
    code = f"{secrets.randbelow(10 ** 6):06d}"
    salt = secrets.token_hex(8)
    with _lock, _db() as db:
        row = db.execute("SELECT * FROM codes WHERE grant_id=?", (grant["id"],)).fetchone()
        if row is not None:
            if row["locked_until"] and row["locked_until"] > now:
                raise ShareError("Too many wrong codes. Try again in a few minutes.", 423)
            window = row["window_start"] or 0
            sends = row["sends"] if now - window < 3600 else 0
            if sends >= CODE_SENDS_PER_HOUR:
                raise ShareError("A code was already sent a few times. Check the inbox, or try again later.", 429)
            db.execute("UPDATE codes SET code_hash=?, salt=?, expires=?, failures=0, locked_until=NULL, install=?, sends=?, "
                       "window_start=? WHERE grant_id=?", (_code_hash(code, salt, grant["id"]), salt, now + CODE_SECONDS, install,
                                                           sends + 1, window if sends else now, grant["id"]))
        else:
            db.execute("INSERT INTO codes (grant_id, code_hash, salt, expires, install, sends, window_start) VALUES (?,?,?,?,?,1,?)",
                       (grant["id"], _code_hash(code, salt, grant["id"]), salt, now + CODE_SECONDS, install, now))
        _audit(db, "code_sent", grant["id"], "recipient", "")
    return code


def check_code(grant: dict, install: str, code, label: Optional[str] = None, now: Optional[float] = None) -> dict:
    """Check an entered code. Right: the access key for this person and install, shown once (its hash is kept).
    Wrong: ShareError 403 with the tries left; the fifth wrong code locks it for 15 minutes and the code is dead."""
    now = _now() if now is None else now
    code = str(code or "").strip()
    with _lock, _db() as db:
        row = db.execute("SELECT * FROM codes WHERE grant_id=?", (grant["id"],)).fetchone()
        if row is not None and row["locked_until"] and row["locked_until"] > now:
            raise ShareError("Too many wrong codes. Try again in a few minutes.", 423)
        if row is None or not row["code_hash"]:
            raise ShareError("Ask for a new code.", 400)
        if row["expires"] is None or row["expires"] <= now:
            raise ShareError("That code has expired. Ask for a new one.", 410)
        if row["install"] != install:
            raise ShareError("That code was sent for another install. Ask for a new one.", 400)
        good = re.fullmatch(r"[0-9]{6}", code) is not None and hmac.compare_digest(
            _code_hash(code, row["salt"], grant["id"]), row["code_hash"])
        if not good:
            failures = row["failures"] + 1
            if failures >= CODE_TRIES:
                db.execute("UPDATE codes SET failures=?, locked_until=?, code_hash=NULL WHERE grant_id=?",
                           (failures, now + CODE_LOCK_SECONDS, grant["id"]))
                _audit(db, "code_locked", grant["id"], "recipient", "")
                raise ShareError("Too many wrong codes. Try again in a few minutes.", 423)
            db.execute("UPDATE codes SET failures=? WHERE grant_id=?", (failures, grant["id"]))
            _audit(db, "code_wrong", grant["id"], "recipient", str(failures))
            raise ShareError(f"That code is not right. {CODE_TRIES - failures} tries left.", 403)
        db.execute("UPDATE codes SET code_hash=NULL, failures=0 WHERE grant_id=?", (grant["id"],))
        # One key per person and install: a second accept from the same install replaces the first.
        db.execute("UPDATE keys SET revoked=? WHERE grant_id=? AND install=? AND revoked IS NULL", (now, grant["id"], install))
        key = new_key()
        db.execute("INSERT INTO keys (id, grant_id, key_hash, install, label, created) VALUES (?,?,?,?,?,?)",
                   (secrets.token_hex(8), grant["id"], hash_secret(key), install, (label or "")[:60], now))
        db.execute("UPDATE grants SET accepted=COALESCE(accepted, ?) WHERE id=?", (now, grant["id"]))
        _audit(db, "accept", grant["id"], grant.get("email"), "install key issued")
    return {"key": key}


# -- access keys -----------------------------------------------------------------------------------------------------

def resolve_key(key, now: Optional[float] = None) -> Optional[tuple[dict, dict]]:
    """(grant, key row) for a presented access key while both are live, else None. Re-read on every request."""
    if not token_shaped(key):
        return None
    with _db() as db:
        krow = db.execute("SELECT * FROM keys WHERE key_hash=? AND revoked IS NULL", (hash_secret(key),)).fetchone()
        grow = db.execute("SELECT * FROM grants WHERE id=?", (krow["grant_id"],)).fetchone() if krow else None
    if krow is None or grow is None:
        return None
    grant = dict(grow)
    why = dead_reason(grant, now)
    if why in ("item gone", "account removed"):
        revoke(grant["id"], "system", why)
    if why or grant["scope"] != "person":
        return None
    return grant, dict(krow)


def touch_key(key_row: dict, grant: dict, how: str = "kairos") -> None:
    now = _now()
    with _lock, _db() as db:
        db.execute("UPDATE keys SET last_seen=? WHERE id=?", (now, key_row["id"]))
        row = db.execute("SELECT first_open FROM grants WHERE id=?", (grant["id"],)).fetchone()
        first = row is not None and row["first_open"] is None
        db.execute("UPDATE grants SET last_seen=?, first_open=COALESCE(first_open, ?) WHERE id=?", (now, now, grant["id"]))
        if first:
            _audit(db, "first_open", grant["id"], grant.get("email"), how)


def revoke_key(key_row_id: str) -> None:
    with _lock, _db() as db:
        db.execute("UPDATE keys SET revoked=? WHERE id=? AND revoked IS NULL", (_now(), key_row_id))


# -- the audit log -----------------------------------------------------------------------------------------------------

def _audit(db, event: str, grant_id: Optional[str], who: Optional[str], detail: str = "") -> None:
    db.execute("INSERT INTO audit (at, event, grant_id, who, detail) VALUES (?,?,?,?,?)",
               (_now(), event, grant_id, (who or "")[:120], (detail or "")[:200]))
    audit_logger.info("share %s grant=%s who=%s %s", event, grant_id, (who or "-")[:60], (detail or "")[:100])


def audit(event: str, grant_id: Optional[str], who: Optional[str] = None, detail: str = "") -> None:
    with _lock, _db() as db:
        _audit(db, event, grant_id, who, detail)


def audit_for_item(kind: str, item_id: str, owner_account: str, limit: int = 200) -> list[dict]:
    """One item's whole share history, newest first: every grant of it, removed and ended ones included."""
    with _db() as db:
        rows = db.execute("SELECT a.* FROM audit a JOIN grants g ON g.id = a.grant_id WHERE g.kind=? AND g.item_id=? "
                          "AND g.owner_account=? ORDER BY a.id DESC LIMIT ?", (kind, item_id, owner_account, limit)).fetchall()
    return [dict(r) for r in rows]


def audit_rows(grant_id: Optional[str] = None, limit: int = 200) -> list[dict]:
    with _db() as db:
        if grant_id:
            rows = db.execute("SELECT * FROM audit WHERE grant_id=? ORDER BY id DESC LIMIT ?", (grant_id, limit)).fetchall()
        else:
            rows = db.execute("SELECT * FROM audit ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
    return [dict(r) for r in rows]
