"""Which account a piece of work belongs to, and where its files live (Multi-Account phase 1, 2026-11-05;
spec: the vault note "Multi-Account (Build Spec)").

Every account gets its own folder, data/accounts/<account id>/, for everything personal: chats, notes,
calendar, memory, bots and Kip, routines, connections and keys. Isolation comes from the folder, not from
filtering records by owner, so code that never heard of accounts still only sees its own account's files.

- The current account is set per request (core/middleware.py's AccountContextMiddleware) from the existing
  sign-in check or a model tool call's turn token, and per job for background work (as_account). A request
  with nobody signed in has no account: account_dir() refuses (the app answers 401), never guesses.
- Background work that has not been made per-account yet (it sets no account at all) works in the first
  admin's account, which is where all background work ran before accounts had folders. Each phase 2 group
  that moves a background loop to as_account() removes one such caller.
- Account ids are random folder-safe names kept on each account's record (core/auth.py), never user names:
  Windows treats "David" and "david" as one folder.
- Accounts off: the single local user is the first admin's account, or "local" while there are no accounts.
  The first account created on such an install takes the "local" folder over, so turning accounts on or off
  never splits one person's data (decision D7).

Phase 2 moves each store into the account folder together with the code change that reads it from there
(core/account_migration.py): a store asks for path("notes.json"), and a service that keeps its store in
memory sits behind PerAccount, one instance per account under the same name.
"""
import contextvars
import os
import re
import threading
from contextlib import contextmanager
from typing import Iterator, Optional

from core.constants import DATA_DIR

ACCOUNTS_DIR = os.path.join(DATA_DIR, "accounts")
LOCAL_ID = "local"
_VALID_ID = re.compile(r"[a-z0-9]{1,32}")

# None: no request set anything (background work, start-up). NOBODY: a request with nobody signed in.
NOBODY = ""
_current: contextvars.ContextVar[Optional[str]] = contextvars.ContextVar("kairos_account", default=None)


class NoAccount(RuntimeError):
    """Personal data was asked for with no account set: a request with no sign-in, or background work
    that did not say whose it is."""


def _checked(account_id: str) -> str:
    if not isinstance(account_id, str) or not _VALID_ID.fullmatch(account_id):
        raise ValueError(f"not an account id: {account_id!r}")
    return account_id


def local_account() -> str:
    """The account the single local user (accounts off) works in."""
    from core.auth import auth_manager
    return auth_manager.first_admin_account() or LOCAL_ID


def account_for_user(username: Optional[str]) -> Optional[str]:
    """The account id for a signed-in user name, or None for no user or one that no longer exists."""
    from core.auth import SINGLE_USER, auth_manager
    if not username:
        return None
    if username is SINGLE_USER:
        return local_account()
    return auth_manager.account_id(username)


def account_for_owner(owner: Optional[str]) -> Optional[str]:
    """Resolve an owner saved in a local record, including the serialized single-user identity."""
    from core.auth import SINGLE_USER, auth_enabled, auth_manager
    if owner == SINGLE_USER:
        if not auth_enabled():
            return local_account()
        return LOCAL_ID if auth_manager.username_for_account(LOCAL_ID) else None
    return account_for_user(owner)


def same_person(owner: Optional[str], user: Optional[str]) -> bool:
    """Whether a saved owner and this user are one person: the same name, or "local" and the account that took that
    folder over (a chat from before sign-in was turned on, or one made signed in and opened with accounts off)."""
    if not owner or not user:
        return False
    if owner == user:
        return True
    account = account_for_owner(owner)
    return account is not None and account == account_for_owner(user)


def names_of(user: Optional[str]) -> list[str]:
    """Every name this person's things are saved under: theirs now, and the one from before sign-in was turned on or off."""
    from core.auth import SINGLE_USER, auth_manager
    if not user:
        return []
    other = SINGLE_USER if user != SINGLE_USER else auth_manager.username_for_account(local_account())
    return [user] + ([other] if other and other != user and same_person(other, user) else [])


# A run nobody started by hand. It uses no connected account from before sign-in (own_accounts): such an account is
# theirs again, and nothing may be read or sent by itself only because of that.
# Set, it is the list of what the run was told about such accounts (core/older_accounts.py).
_alone: contextvars.ContextVar[Optional[list]] = contextvars.ContextVar("works_by_itself", default=None)


class Told(list):
    """The list, which has the addresses. `others`: asked when the sentence about them is written, whether somebody but its
    person may read it. Yes, unless a turn in its person's own chat says no (core/older_accounts.py others_read)."""
    others = staticmethod(lambda: True)


@contextmanager
def by_itself(yes: bool = True) -> Iterator[list]:
    held = _alone.get()
    notes = held if held is not None else Told()
    token = _alone.set(notes if yes else held)
    try:
        yield notes
    finally:
        _alone.reset(token)


@contextmanager
def afresh(alone_: bool) -> Iterator[list]:
    """Set it whatever was going on around, where a job of its own begins (core/job_origin.py), and to see what the person
    themself would find when a run of its own is told what it leaves alone (core/older_accounts.py)."""
    notes = Told()
    token = _alone.set(notes if alone_ else None)
    try:
        yield notes
    finally:
        _alone.reset(token)


def alone() -> bool:
    return _alone.get() is not None


def alone_notes() -> list:
    held = _alone.get()
    return held if held is not None else Told()


def older(item: dict, user: Optional[str]) -> bool:
    """A connected account of this person's from before sign-in was turned on (or off), that they have not signed in to
    again since (`again`, set by a finished sign-in)."""
    return item.get("owner") not in (None, user) and same_person(item.get("owner"), user) and not same_person(item.get("again"), user)


def _address(item: dict) -> tuple:
    return str(item.get("email") or "").lower(), bool(item.get("youtube_only"))     # one added only for YouTube is an account of its own


def own_accounts(items: list[dict], user: Optional[str], shared: bool = False) -> list[dict]:
    """This person's connected accounts (Google, Microsoft or mailboxes), the ones connected since first; with `shared`
    also those without an owner. One connected since stands for an older one of the same address, with its switches."""
    mine_ = [item for item in items if same_person(item.get("owner"), user) or (shared and item.get("owner") is None)]
    now = [item for item in mine_ if not older(item, user)]
    held = {_address(item) for item in now if item.get("email")}
    rest = [item for item in mine_ if older(item, user) and _address(item) not in held]
    if alone():     # work still under the name from before may use what its person connected since
        from core.auth import SINGLE_USER, auth_enabled
        rest = [item for item in rest if auth_enabled() and item.get("owner") != SINGLE_USER]
    return now + rest


def since_first(rows: list[tuple]) -> list:
    """Rows of several kinds of account, each (older(...), its address, the row): the ones connected since first, then the
    older ones whose address none of those has. So a switch turned off since is not got round by an older account."""
    since = {address.lower() for old, address, _ in rows if not old}
    return [row for old, _, row in rows if not old] + [row for old, address, row in rows if old and address.lower() not in since]


def usual_account(usable: list[dict], user: Optional[str], choices: Optional[dict], *others) -> Optional[str]:
    """The id of the account used when none is named: their choice, else one of `others`. While they have an account
    connected since, an older one is used only when they chose it."""
    ids = [item["id"] for item in usable]
    choices = choices or {}
    if choices.get(user) in ids:
        return choices[user]
    now = [item["id"] for item in usable if not older(item, user)]
    before = [] if now else [choices.get(name) for name in names_of(user)]
    return next((ident for ident in (*before, *others) if ident and ident in (now or ids)), None)


def forget(held: dict, ident: str, user: Optional[str]) -> None:
    """Disconnect one connected account, and an older one of the same address that it stood for (own_accounts)."""
    gone = held.pop(ident, None) or {}
    for key in [key for key, item in held.items() if gone.get("email") and older(item, user) and _address(item) == _address(gone)]:
        del held[key]


def mine(owner: Optional[str]) -> bool:
    """Whether a row this owner left in a file everybody shares is the present account's to work on. A background pass runs
    once per account, so it takes only these. The rows of someone who is gone are nobody's; while the install has no
    accounts at all there is one person, and every row is theirs."""
    from core.auth import auth_manager
    account = account_for_owner(owner)
    return account == effective_account() if account or auth_manager.account_ids() else True


def current_account() -> Optional[str]:
    """The account set for this request or job, or None when none is."""
    return _current.get() or None


def effective_account() -> str:
    """The account whose data this work reads and writes: the one set, else, for background work that has
    not been made per-account yet, the first admin's. A request with nobody signed in raises NoAccount."""
    account_id = _current.get()
    if account_id:
        return account_id
    if account_id == NOBODY:
        raise NoAccount("nobody is signed in")
    return local_account()


def account_dir(account_id: Optional[str] = None, create: bool = True) -> str:
    """The folder of an account: the given one, else effective_account()'s."""
    path = os.path.join(ACCOUNTS_DIR, _checked(effective_account() if account_id is None else account_id))
    # One stat when the folder is there (it nearly always is) instead of makedirs' three calls: every store's
    # path goes through here, thousands of times a request at 100 bots (100-bot scale test, 2026-11-10).
    if create and not os.path.isdir(path):
        os.makedirs(path, exist_ok=True)
    return path


def path(*parts: str) -> str:
    """Where a store's file or folder is: inside the current account's folder once the migration has moved
    it (path("notes.json"), path("documents")), else the shared place it always had (core/account_migration.py)."""
    from core import account_migration
    if parts and not account_migration.is_moved(parts[0]):
        return os.path.join(DATA_DIR, *parts)
    return os.path.join(account_dir(), *parts)


_moving = threading.Lock()


def own(name: str) -> str:
    """The file of a store that came after the migration's steps: always in the current account's folder. path() gives the
    shared folder for a name no step lists, where two people would read one file. Betas before 2026-12-24 kept some there:
    the first account takes that file over, once; while it is in use it is read where it is."""
    place = os.path.join(account_dir(), name)
    old = os.path.join(DATA_DIR, name)
    if os.path.exists(place) or not os.path.isfile(old) or effective_account() != local_account():
        return place
    with _moving:
        try:
            if os.path.isfile(old) and not os.path.exists(place):
                os.replace(old, place)
        except OSError:
            return old
    return place


def set_current(account_id: Optional[str]) -> contextvars.Token:
    """Set the account for a request (None: nobody is signed in); returns the token for reset_current."""
    return _current.set(_checked(account_id) if account_id else NOBODY)


def reset_current(token: contextvars.Token) -> None:
    _current.reset(token)


@contextmanager
def as_account(account_id: str) -> Iterator[str]:
    """Run background work (a routine, Kip's watch, a channel message) as one account."""
    token = set_current(account_id)
    try:
        yield account_id
    finally:
        _current.reset(token)


MACHINE_ACCESS_MESSAGE = "This account doesn't have machine access. Ask an admin to turn it on."


class MachineAccessDenied(PermissionError, ValueError):
    """A machine-level action (shell, files anywhere on disk, local processes) from an account without the
    admin's machine-access grant."""


def _permission_identity(account_id: Optional[str]) -> Optional[str]:
    from core.auth import SINGLE_USER, auth_enabled, auth_manager
    if account_id is None:
        try:
            account_id = effective_account()
        except NoAccount:
            return None
    if (account_id == LOCAL_ID and not auth_manager.has_any_users()
            or not auth_enabled() and account_id == local_account()):
        return SINGLE_USER
    return auth_manager.username_for_account(account_id)


def has_machine_access(account_id: Optional[str] = None) -> bool:
    """Whether this scoped account can run commands and open files on this computer."""
    from core.auth import SINGLE_USER, auth_enabled, auth_manager
    identity = _permission_identity(account_id)
    if identity is not None and not auth_enabled():  # accounts off: whoever is at this computer owns it
        identity = SINGLE_USER
    return auth_manager.has_machine_access(identity)


def is_admin_account(account_id: Optional[str] = None) -> bool:
    """Whether this scoped account belongs to an admin or the local principal."""
    from core.auth import auth_manager
    return auth_manager.is_admin(_permission_identity(account_id))


def refuse_host_only_address(url: str, what: str = "reach") -> None:
    """An account without machine access may not point a connection or hook at this computer or its own
    network (a request from here would be this machine's, not the person's). Admins and accounts with the
    grant may. Checks the address as written: a name that only resolves to a private address is not caught."""
    import ipaddress
    from urllib.parse import urlsplit
    if has_machine_access():
        return
    host = (urlsplit(url if "://" in url else "//" + url).hostname or "").lower().rstrip(".")
    try:
        address = ipaddress.ip_address(host)
        host_only = address.is_loopback or address.is_private or address.is_link_local or address.is_unspecified
    except ValueError:
        host_only = host == "localhost" or host.endswith((".localhost", ".local", ".internal", ".lan", ".home.arpa")) or "." not in host
    if host_only:
        raise MachineAccessDenied(f"This account can't {what} on this computer or its network. "
                                  "Ask an admin to turn on machine access, or use a hosted address.")


def require_machine_access(what: str = "") -> None:
    if not has_machine_access():
        raise MachineAccessDenied(f"{what + ': ' if what else ''}{MACHINE_ACCESS_MESSAGE}")


def all_accounts() -> list[str]:
    """Every account on this install, for background work that loops over them: each account's id, or
    just "local" while there are no accounts."""
    from core.auth import auth_manager
    ids = auth_manager.account_ids()
    return ids or [LOCAL_ID]


class PerAccount:
    """One instance of a service per data file, behind the name the rest of the app already imports.

    notes_service = PerAccount(NotesService, notes_file) makes every notes_service.x() go to the current
    account's NotesService, created on first use from notes_file()'s path. Keyed by the path rather than
    the account, so a test that points the store at its own file gets its own instance too."""

    __slots__ = ("_factory", "_path_for", "_instances", "_lock")

    def __init__(self, factory, path_for):
        object.__setattr__(self, "_factory", factory)
        object.__setattr__(self, "_path_for", path_for)
        object.__setattr__(self, "_instances", {})
        object.__setattr__(self, "_lock", threading.Lock())

    def current(self):
        path = self._path_for()
        with self._lock:
            instance = self._instances.get(path)
            if instance is None:
                instance = self._instances[path] = self._factory(path)
        return instance

    def forget(self) -> None:
        """Drop every loaded instance (after a restore, or an account's data being removed)."""
        with self._lock:
            self._instances.clear()

    def __getattr__(self, name):
        return getattr(self.current(), name)

    def __setattr__(self, name, value):
        setattr(self.current(), name, value)

    def __delattr__(self, name):  # so patching a method (unittest.mock) also unpatches cleanly
        delattr(self.current(), name)

    @property
    def __dict__(self):  # the current instance's, so nested patches restore what they replaced
        return self.current().__dict__
