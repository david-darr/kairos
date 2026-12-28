"""Back up everything, and restore it (roadmap phase 8, 2026-10-06; spec:
the vault note "Operations - Phase 8 (Build Spec)").

Settings' older backup (core/system_admin.py) exports settings, notes, tasks
and skills as JSON. This one is the whole data folder - chats, agents and
their memory, triggers, hooks, connectors, integrations, run history, model
connections - as one zip:

- SQLite stores (the session store, Swarm's) are copied with SQLite's backup
  API, so the copy is consistent even while Kairos writes.
- ZIP backups leave out credentials and encryption keys. Restored connections need to be signed in again.
- The destination keeps its account registry, encryption keys, saved logins (bot-secrets/) and Cloudflare
  identity. Browser sessions and paired-device registrations are cleared. The archive carries account data
  folders by ID, so only a corresponding destination account can open them.
- Logs, file checkpoints and review screenshots stay out (history that is
  large and rebuilt), and so does the vault: it is the person's own folder,
  synced their own way.

- Browse's history and bookmarks (pinned sites and their folders) live outside the data folder, in
  Electron's userData (browser/<profile>/browser.db, one per account; the desktop app hands the folder over
  as JARVIS_BROWSE_DIR). Each profile's three tables are exported into the zip under browse-export/. Cookies,
  site sign-ins, saved passwords, downloads, per-site settings and the open tabs never travel (see
  _export_browse). A restore puts each profile back only into its own account, and when the app has that
  file open it is staged under .restore/browse-pending and applied at the next start.

Restoring swaps the backup in at the next start (apply_pending_restore, run
by app.py before anything reads the data folder), because the live files are
open. The current data is kept first as a safety copy under
.restore/before-restore-<time>; a restore that fails part-way puts it back.
"""
import json
import logging
import os
import re
import shutil
import sqlite3
import tempfile
import time
import zipfile
import stat
import uuid
from contextlib import contextmanager, closing
from typing import Optional

from core import links
from core.bot_held_secrets import SECRET_FOLDER

logger = logging.getLogger(__name__)

MANIFEST = "jarvis-backup.json"
LINKS = "jarvis-backup-links.json"  # junctions and symlinks, by target: never followed, made again on restore
MAX_LINKS = 1000
VERSION = 1
KEY_FILE = ".secret_key"
AUTH_REGISTRY = "auth.json"
TUNNEL_IDENTITY = "remote_address.json"
# ZIP backups are unencrypted. Keep out the account registry (password/PIN hashes, TOTP seeds and recovery
# addresses), browser sessions (including remembered sign-ins), password resets, paired-device tokens, the
# status page's tokens (one revoked since would work again) and push keys/subscriptions. CLI homes contain provider sign-ins and configs that can carry credentials.
# The encryption keys, saved browser/bot logins and Cloudflare identity belong to this installation only.
PRIVATE_FILES = {AUTH_REGISTRY, "sessions.json", "password_resets.json", "phone_devices.json", "watchdog_tokens.json",
                 "mobile_activity.db", TUNNEL_IDENTITY, KEY_FILE, ".credentials.json", "credentials.json", ".netrc", ".npmrc", ".git-credentials"}
RESTORE_DIR = ".restore"
PENDING = "pending.zip"
LAST = "last.json"
# Never backed up: rebuilt or large history, and the restore area itself.
LAYOUT_DIR = ".layout"  # the account-folder migration's own safety backups (core/account_migration.py)
SKIPPED_DIRS = {"logs", "file_checkpoints", RESTORE_DIR, LAYOUT_DIR, "worktrees", "ui-review", "chat-review",
                "browser-review", "usage-overlay-review", "swarm-codex-review", "__pycache__",
                # Saved logins and their own key never travel, even when keys are asked for (Phase 2 unit U5);
                # held MCP results are rebuilt history; lifecycle state is temporary (Phase 6 unit U4).
                SECRET_FOLDER, "bot-tool-results", "bot-secrets", "bot_lifecycle",
                # Which chat links which film, and the films' pictures: made again (services/finished_videos.py).
                "finished_videos"}
SKIPPED_SUFFIXES = ("-wal", "-shm", ".tmp")
BROWSE_EXPORT = "browse-export"  # in the zip only: browse-export/<profile>/browser.db
BROWSE_PENDING = "browse-pending"  # under .restore: exports waiting for Browse to close its file
BROWSE_ENV = "JARVIS_BROWSE_DIR"
BROWSE_FILE = "browser.db"
_BROWSE_PROFILE = re.compile(r"(default|[a-z0-9]{1,32})")  # the same rule as electron/browser-browse.js PROFILE
MAX_RESTORE_BYTES = 10 * 1024 ** 3
MAX_ENTRIES = 100_000
PENDING_OPTIONS = "pending.json"  # written beside the staged zip by an older Kairos; removed with it


_SHORT_NAME = re.compile(r"[^.~]{1,6}~[0-9]+(\.[^.]{0,3})?", re.IGNORECASE)  # a Windows 8.3 short name (PROGRA~1)


def _bad_part(part: str) -> bool:
    """A path part Windows would read as another name: a trailing dot or space is dropped (".restore." is
    ".restore"). Such a name can't exist on Windows, so it is refused everywhere."""
    return part != "" and part.endswith((".", " "))


def _path_refused(name: str) -> bool:
    """Whether a zip entry or link path has a part the restore must never place (a folder entry ends in /).
    An 8.3 short name (RESTOR~1 for .restore) is refused only as the first part: that is the one place an
    alias could reach a folder Kairos guards (the data folder's top level is Kairos's own and never holds a
    name like that), and anything under .restore is refused outright as an excluded area. A user's own
    notes~1.md deeper down is ordinary."""
    parts = name.replace("\\", "/").split("/")
    if parts and parts[-1] == "":
        parts = parts[:-1]
    return any(_bad_part(part) for part in parts) or bool(parts and _SHORT_NAME.fullmatch(parts[0]))


def _private_path(rel: str) -> bool:
    parts = [p.casefold() for p in rel.replace("\\", "/").split("/") if p and p != "."]
    if not parts:
        return False
    personal = parts[2:] if parts[0] == "accounts" and len(parts) > 2 else parts
    return (personal[0] == "cli" or parts[:2] == ["computer", "profiles"]
            or any(p.split(".corrupt-", 1)[0].removesuffix("-wal").removesuffix("-shm").removesuffix("-journal") in PRIVATE_FILES
                   or p in {SECRET_FOLDER, ".git", ".aws", ".ssh", ".claude", ".codex", ".mcp.json"}
                   # Atomic JSON rewrites can temporarily contain the complete auth/session file under this name.
                   or p == ".env" or p.startswith((".env.", ".tmp_")) or p.endswith((".pem", ".key", ".p12", ".pfx"))
                   for p in parts))


def _account_key_files(data_dir: str) -> list[str]:
    """Each account's key file that exists, as a path relative to the data folder."""
    root = os.path.join(data_dir, "accounts")
    try:
        names = sorted(os.listdir(root))
    except OSError:
        return []
    return [os.path.join("accounts", name, KEY_FILE) for name in names
            if os.path.isfile(os.path.join(root, name, KEY_FILE))]


def _data_dir() -> str:
    from core.constants import DATA_DIR
    return DATA_DIR


def _account_vaults(data_dir: str) -> list[str]:
    """Each account's default vault, accounts/<id>/vault (Multi-Account group 2): like every vault, the
    person's own folder, never in a backup and never replaced by a restore."""
    root = os.path.join(data_dir, "accounts")
    try:
        names = sorted(os.listdir(root))
    except OSError:
        return []
    return [os.path.join("accounts", name, "vault") for name in names
            if os.path.isdir(os.path.join(root, name, "vault"))]


def _account_kept(data_dir: str) -> list[str]:
    """What a restore leaves in each account folder because no backup carries it: the account's vault, and
    its file checkpoints (the undo history, left out of backups by name like the shared one), and its saved
    logins with their key (bot-secrets, which no backup carries)."""
    root = os.path.join(data_dir, "accounts")
    try:
        names = sorted(os.listdir(root))
    except OSError:
        return []
    return [os.path.join("accounts", name, kept) for name in names for kept in ("vault", "file_checkpoints", SECRET_FOLDER)
            if os.path.isdir(os.path.join(root, name, kept))]


def _vaults_inside(data_dir: str) -> set:
    """Real paths of the vaults kept inside the data folder: the first admin's chosen or default one,
    and every account's default one."""
    root = os.path.realpath(data_dir)
    found = {os.path.realpath(os.path.join(data_dir, rel)) for rel in _account_vaults(data_dir)}
    # The first admin's chosen folder, or the shared default from before the migration. Read straight from
    # settings, not through core.vault: a restore runs this before the sign-in store may be loaded.
    try:
        from core import settings as settings_store
        chosen = settings_store.get_setting("vault_dir") or os.getenv("JARVIS_VAULT_DIR")
    except Exception:
        chosen = None
    for vault in (chosen, os.path.join(data_dir, "vault")):
        if vault:
            vault = os.path.realpath(vault)
            if os.path.commonpath([vault, root]) == root:
                found.add(vault)
    return found


def _walk(data_dir: str):
    """(folder, files, links) for every folder a backup reads. Junctions and symlinks are never entered
    (core/links.py): os.path.islink() is False for a junction, so this used to pack whatever a junction in
    generated_files pointed at (2.18 GB of an outside node_modules on David's profile)."""
    vaults = _vaults_inside(data_dir)
    for folder, dirs, files, found_links in links.walk(data_dir):
        dirs[:] = [d for d in dirs if d not in SKIPPED_DIRS and not d.startswith("pre-")
                   and not _private_path(os.path.relpath(os.path.join(folder, d), data_dir))
                   and os.path.relpath(os.path.join(folder, d), data_dir).replace(os.sep, "/") not in ("computer/profiles", BROWSE_EXPORT)
                   and os.path.realpath(os.path.join(folder, d)) not in vaults]
        yield folder, files, [name for name in found_links if name not in SKIPPED_DIRS]


def _files(data_dir: str):
    for folder, files, _ in _walk(data_dir):
        for name in files:
            path = os.path.join(folder, name)
            if name.endswith(SKIPPED_SUFFIXES) or ".corrupt-" in name or ".pre-v" in name:
                continue
            yield path, os.path.relpath(path, data_dir).replace(os.sep, "/")


def _links(data_dir: str) -> list[dict]:
    """Every junction and symlink a backup passes, recorded by where it points (never followed); a restore
    makes them again."""
    found = []
    for folder, _, names in _walk(data_dir):
        for name in names:
            path = os.path.join(folder, name)
            to = links.target(path)
            if to:
                found.append({"path": os.path.relpath(path, data_dir).replace(os.sep, "/"), "target": to,
                              "kind": links.kind(path)})
    return found


def _blank_secrets(value):
    """Remove secrets from mixed configuration stores, including legacy cleartext fields and Fernet values."""
    if isinstance(value, dict):
        def private_field(key):
            return (key in {"password", "token", "tokens", "secret", "secrets", "credential", "credentials",
                            "authorization", "cookie", "cookies", "private_key", "passphrase",
                            "api_key", "client_secret", "access_token", "refresh_token", "password_hash", "token_hash",
                            "webhook_url", "cookie_header", "id_token", "totp_secret", "totp_pending_secret",
                            "switch_pin_hash", "pin_hash"}
                    or key.endswith(("_encrypted", "_api_key", "_token", "_secret", "_password", "_private_key")))
        cleaned = {}
        for key, item in value.items():
            if private_field(key.lower().replace("-", "_")):
                cleaned[key] = {} if isinstance(item, dict) else [] if isinstance(item, list) else None
            else:
                cleaned[key] = _blank_secrets(item)
        return cleaned
    if isinstance(value, list):
        return [_blank_secrets(v) for v in value]
    if isinstance(value, str) and value.startswith("gAAAAA") and len(value) > 80:
        return None
    return value


def _sqlite_copy(path: str, target: str) -> None:
    source = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    copy = sqlite3.connect(target)
    try:
        source.backup(copy)
    finally:
        copy.close()
        source.close()


def _is_sqlite(path: str) -> bool:
    try:
        with open(path, "rb") as f:
            return f.read(16) == b"SQLite format 3\x00"
    except OSError:
        return False


@contextmanager
def _scratch():
    # Keep inherited Windows ACLs for the restricted desktop runtime token.
    folder = os.path.join(tempfile.gettempdir(), "kairos-backup-" + uuid.uuid4().hex)
    os.mkdir(folder, 0o777 if os.name == "nt" else 0o700)
    try:
        yield folder
    finally:
        shutil.rmtree(folder)


def make_backup(target: str, include_keys: bool = False) -> dict:
    """Write the whole data folder to the zip at `target`. Returns its
    manifest."""
    if include_keys:
        raise BackupRefused("Unencrypted ZIP backups cannot include credentials or keys")
    from core import session_manager_store, store_writer
    store_writer.flush()  # saves still waiting to be written belong in the backup
    data_dir = _data_dir()
    count = 0
    with _scratch() as scratch, \
            zipfile.ZipFile(target, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for path, rel in _files(data_dir):
            if _private_path(rel):
                continue
            try:
                if _is_sqlite(path):
                    copy = os.path.join(scratch, f"{count}.db")
                    _sqlite_copy(path, copy)
                    archive.write(copy, rel)
                elif rel.lower().endswith(".json"):
                    with open(path, encoding="utf-8") as f:
                        archive.writestr(rel, json.dumps(_blank_secrets(json.load(f)), ensure_ascii=False, indent=2))
                else:
                    archive.write(path, rel)
                count += 1
            except (OSError, ValueError, sqlite3.Error) as e:
                logger.warning("backup: left out %s (%s)", rel, e)
        browse_profiles = _export_browse(archive, scratch, data_dir)
        found_links = [row for row in _links(data_dir) if not _private_path(row["path"]) and not _private_path(row["target"])][:MAX_LINKS]
        if found_links:
            archive.writestr(LINKS, json.dumps(found_links, indent=2))
        manifest = {"version": VERSION, "created_at": time.time(), "includes_keys": False, "files": count,
                    "links": len(found_links), "browse_profiles": browse_profiles,
                    "browse_default_account": _registry(data_dir)[1],
                    "schema_version": session_manager_store.SCHEMA_VERSION}
        archive.writestr(MANIFEST, json.dumps(manifest, indent=2))
    return manifest


class BackupRefused(ValueError):
    pass


def check_backup(path: str) -> dict:
    """The manifest of a valid backup zip, or BackupRefused saying why."""
    try:
        with zipfile.ZipFile(path) as archive:
            names = archive.namelist()
            if len(names) > MAX_ENTRIES or len(names) != len(set(names)):
                raise BackupRefused("the backup has too many or duplicate entries")
            if MANIFEST not in names:
                raise BackupRefused("this is not a Kairos backup (no manifest)")
            if archive.getinfo(MANIFEST).file_size > 65536:
                raise BackupRefused("the backup manifest is too large")
            manifest = json.loads(archive.read(MANIFEST))
            if manifest.get("version") != VERSION:
                raise BackupRefused("this backup was made by a version of Kairos this one can't read")
            total = 0
            for info in archive.infolist():
                name = info.filename
                normalized = name.replace("\\", "/").casefold()
                if name.startswith(("/", "\\")) or ":" in name or ".." in name.replace("\\", "/").split("/"):
                    raise BackupRefused(f"the backup names a path outside the data folder: {name}")
                if _path_refused(name):
                    raise BackupRefused(f"the backup names a path Windows would read as another: {name}")
                if normalized.split("/", 1)[0] == RESTORE_DIR:
                    raise BackupRefused("the backup contains the restore area")
                if normalized.split("/", 1)[0] == BROWSE_EXPORT and _browse_export_profile(name) is None:
                    raise BackupRefused(f"the backup names Browse data it can't place: {name}")
                if SECRET_FOLDER in name.replace("\\", "/").split("/"):
                    raise BackupRefused("the backup contains saved logins, which a backup never carries")
                if (normalized.split("/", 1)[0] in {"bot-secrets", "bot_lifecycle", RESTORE_DIR}
                        or normalized == "computer/profiles" or normalized.startswith("computer/profiles/")
                        or stat.S_ISLNK(info.external_attr >> 16)):
                    raise BackupRefused("the backup contains excluded sign-ins, temporary state or a link")
                total += info.file_size
            exports = [info for info in archive.infolist() if _browse_export_profile(info.filename)]
            if len(exports) > MAX_BROWSE_PROFILES:
                raise BackupRefused("the backup holds too many Browse profiles")
            budget = _Deadline(BROWSE_SECONDS)  # one time budget for all of them
            for info in exports:
                _check_browse_export(archive, info, budget)
            if LINKS in names:
                if archive.getinfo(LINKS).file_size > 1024 * 1024:
                    raise BackupRefused("the backup's list of links is too large")
                _read_links(archive)
            if total > MAX_RESTORE_BYTES:
                raise BackupRefused("the backup is larger than Kairos restores (10 GB)")
            bad = archive.testzip()
            if bad:
                raise BackupRefused(f"the backup is damaged ({bad})")
            return manifest
    except (zipfile.BadZipFile, json.JSONDecodeError, UnicodeError, TypeError, AttributeError):
        raise BackupRefused("this is not a zip file")


def _read_links(archive: zipfile.ZipFile) -> list[dict]:
    """The backup's links, checked: each inside the data folder, outside the areas a backup never carries,
    pointing at an absolute place. BackupRefused otherwise."""
    if LINKS not in archive.namelist():
        return []
    try:
        rows = json.loads(archive.read(LINKS))
    except (ValueError, UnicodeError):
        raise BackupRefused("the backup's list of links is damaged")
    if not isinstance(rows, list) or len(rows) > MAX_LINKS:
        raise BackupRefused("the backup's list of links is damaged")
    for row in rows:
        rel, to = (row.get("path"), row.get("target")) if isinstance(row, dict) else (None, None)
        if not isinstance(rel, str) or not isinstance(to, str) or row.get("kind") not in ("junction", "symlink"):
            raise BackupRefused("the backup's list of links is damaged")
        parts = rel.replace("\\", "/").split("/")
        if (not rel or rel.startswith(("/", "\\")) or ":" in rel or ".." in parts or "" in parts or _path_refused(rel)
                or parts[0].casefold() in {RESTORE_DIR, LAYOUT_DIR, BROWSE_EXPORT, "bot-secrets", "bot_lifecycle", SECRET_FOLDER.casefold()}
                or parts[:2] == ["computer", "profiles"] or not os.path.isabs(to)):
            raise BackupRefused(f"the backup names a link it can't make: {rel}")
    return rows


def _make_links(archive: zipfile.ZipFile, data_dir: str) -> list[str]:
    """Make the backup's links again, each pointing where it pointed. One whose place is taken, or whose
    target no longer exists, is left out (and named in the result): a restore never fails over a link."""
    skipped = []
    for row in _read_links(archive):
        if _private_path(row["path"]) or _private_path(row["target"]):
            skipped.append(row["path"])
            continue
        path = os.path.join(data_dir, *row["path"].split("/"))
        try:
            if os.path.lexists(path) or not os.path.exists(row["target"]):
                raise OSError("its place is taken or its target is gone")
            os.makedirs(os.path.dirname(path), exist_ok=True)
            links.make(path, row["target"], row["kind"])
        except OSError as e:
            logger.warning("restore: left out the link %s -> %s (%s)", row["path"], row["target"], e)
            skipped.append(row["path"])
    return skipped


def stage_restore(path: str) -> dict:
    """Check a backup and put it in place to be swapped in at the next start. What it holds is settled then
    (`disable_restored_automations`), whichever kind of backup it is."""
    manifest = check_backup(path)
    folder = os.path.join(_data_dir(), RESTORE_DIR)
    os.makedirs(folder, exist_ok=True)
    staging = os.path.join(folder, PENDING + ".tmp")
    shutil.copyfile(path, staging)
    os.replace(staging, os.path.join(folder, PENDING))
    return manifest


def pending_restore_file() -> Optional[str]:
    """The staged backup's path, without checking it (that reads the whole zip), or None."""
    path = os.path.join(_data_dir(), RESTORE_DIR, PENDING)
    return path if os.path.exists(path) else None


def pending_restore() -> Optional[dict]:
    path = os.path.join(_data_dir(), RESTORE_DIR, PENDING)
    if not os.path.exists(path):
        return None
    try:
        return check_backup(path)
    except BackupRefused:
        return None


def last_restore() -> Optional[dict]:
    try:
        with open(os.path.join(_data_dir(), RESTORE_DIR, LAST), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def cancel_restore() -> bool:
    path = os.path.join(_data_dir(), RESTORE_DIR, PENDING)
    if os.path.exists(path):
        os.remove(path)
        options = os.path.join(_data_dir(), RESTORE_DIR, PENDING_OPTIONS)
        if os.path.exists(options):
            os.remove(options)
        return True
    return False


def _entries(data_dir: str) -> list[str]:
    """What a restore replaces: everything but the restore area and a vault
    kept inside the data folder (the default one is), which is the person's
    own and never in a backup."""
    vaults = _vaults_inside(data_dir)
    return [name for name in os.listdir(data_dir) if name.casefold() not in (RESTORE_DIR, LAYOUT_DIR, TUNNEL_IDENTITY)
            and os.path.realpath(os.path.join(data_dir, name)) not in vaults]


def apply_pending_restore(data_dir: Optional[str] = None) -> Optional[dict]:
    """At start, a staged backup swapped in (_apply_pending_restore), then any Browse history and bookmarks
    still waiting for their file to be free (apply_staged_browse). Returns what the swap did, or None."""
    data_dir = data_dir or _data_dir()
    result = _apply_pending_restore(data_dir)
    try:
        apply_staged_browse(data_dir)
    except Exception as e:  # Browse's data never stops the app from starting
        logger.warning("restore: staged Browse data not applied (%s)", e)
    return result


def _apply_pending_restore(data_dir: str) -> Optional[dict]:
    """At start, before anything opens the data folder: swap a staged backup
    in. The current data is copied to .restore/before-restore-<time> first;
    if extracting fails, it is put back. Returns what happened, or None."""
    from core.atomic_io import write_json_atomic

    folder = os.path.join(data_dir, RESTORE_DIR)
    pending = os.path.join(folder, PENDING)
    if not os.path.exists(pending):
        return None
    stamp = time.strftime("%Y%m%d-%H%M%S")
    safety = os.path.join(folder, f"before-restore-{stamp}-{uuid.uuid4().hex[:8]}")
    result = {"at": time.time(), "safety_copy": safety, "earlier": _earlier_restores(folder)}
    try:
        manifest = check_backup(pending)
    except Exception as e:  # a refusal, or a file that can't even be read: never a crash at every start
        result.update(ok=False, error=str(e) if isinstance(e, BackupRefused) else f"{type(e).__name__}: {e}")
        os.replace(pending, os.path.join(folder, f"refused-{stamp}.zip"))
        _write_last(folder, result)
        return result
    os.makedirs(safety)
    moved = []
    swapped = False
    kept_vaults = []  # accounts/<id>/vault folders put back from the safety copy
    applied_browse = _BrowseJournal()  # Browse files this restore replaced, to put back if it fails after that
    try:
        for name in _entries(data_dir):
            shutil.move(os.path.join(data_dir, name), os.path.join(safety, name))
            moved.append(name)
        swapped = True
        with zipfile.ZipFile(pending) as archive:
            for info in archive.infolist():
                if (info.filename not in (MANIFEST, LINKS) and _browse_export_profile(info.filename) is None
                        and not _private_path(info.filename)):
                    if info.filename.lower().endswith(".json"):
                        # Legacy backups can contain connection secrets, even when marked keyless.
                        with archive.open(info) as source:
                            value = _blank_secrets(json.load(source))
                        target = os.path.join(data_dir, *info.filename.replace("\\", "/").split("/"))
                        write_json_atomic(target, value)
                    else:
                        archive.extract(info, data_dir)
            skipped_links = _make_links(archive, data_dir)
            if skipped_links:
                result["links_skipped"] = skipped_links
        # Keep this installation's registry and encryption keys even when a legacy backup carried its own.
        # Never copy back sessions, resets, push registrations, or paired-device records from either source.
        for rel in (AUTH_REGISTRY, KEY_FILE, *_account_key_files(safety)):
            source = os.path.join(safety, rel)
            if os.path.isfile(source):
                target = os.path.join(data_dir, rel)
                os.makedirs(os.path.dirname(target), exist_ok=True)
                shutil.copy2(source, target)
        # Logs and checkpoints are not in a backup; this install's own stay. So do saved logins and their key:
        # a restore never replaces, removes or adds them.
        for kept in ("logs", "file_checkpoints", SECRET_FOLDER):
            source = os.path.join(safety, kept)
            if os.path.isdir(source) and not os.path.exists(os.path.join(data_dir, kept)):
                shutil.copytree(source, os.path.join(data_dir, kept))
        # Each account's own vault and checkpoints were moved aside with the accounts folder; they go back.
        for rel in _account_kept(safety):
            destination = os.path.join(data_dir, rel)
            if not os.path.exists(destination):
                os.makedirs(os.path.dirname(destination), exist_ok=True)
                shutil.move(os.path.join(safety, rel), destination)
                kept_vaults.append(rel)
        settings_path = os.path.join(data_dir, "settings.json")
        settings = _settings_of(settings_path)
        if _settings_of(os.path.join(safety, "settings.json")).get("auth_enabled") is True:
            settings["auth_enabled"] = True
        if settings or os.path.isfile(settings_path):
            write_json_atomic(settings_path, _blank_secrets(settings))
        result["automations_disabled"] = disable_restored_automations(data_dir)
        # What was taken back since the backup is not given again: compared with the data just set aside.
        from core import restore_access
        made = manifest.get("created_at") or 0
        bases, after = _compare_with(folder, safety, made)
        known = [(_rights_kept(kept), (base, _registry(base)[1] if base else "")) for kept, base in after]
        whole = [(kept, base) for kept, base in known if kept is not None and base[0]]
        result["access"] = restore_access.hold(data_dir, [(base, _registry(base)[1] if base else "") for base in bases],
                                               _account_folders(data_dir), made, whole)
        older_first = bases[0] not in (None, safety)
        result["access"].update(older_first=older_first, after_unknown=older_first and len(whole) < len(known))
        result["note"] = " ".join(filter(None, (restored_words(result["automations_disabled"]), restore_access.words(result["access"]))))
        # Browse's history and bookmarks go in last, once every other step has succeeded (a failed restore
        # leaves them as they were); the rest of the try is only deleting the staged zip.
        with zipfile.ZipFile(pending) as archive:
            result.update(_restore_browse(archive, data_dir, safety + "-browse", _registry(safety)[1], applied_browse))
        try:        # what a later restore compares with, to know what was taken back after this one
            write_json_atomic(safety + RIGHTS, restore_access.record(data_dir, _account_folders(data_dir)))
            _drop_old_rights(folder)
        except Exception as e:      # then Last restore says that it could not know
            logger.warning("restore: the rights it left could not be kept (%s)", type(e).__name__)
        os.remove(pending)
        if os.path.exists(os.path.join(folder, PENDING_OPTIONS)):
            os.remove(os.path.join(folder, PENDING_OPTIONS))
        _remove_tree(os.path.join(folder, BROWSE_PENDING + ".old"), data_dir)  # the earlier restore's wait is superseded
        result.update(ok=True, backup_created_at=manifest.get("created_at"), includes_keys=manifest.get("includes_keys"))
    except Exception as e:  # put the data back exactly as it was
        _rollback_browse(applied_browse, data_dir)
        for rel in kept_vaults:  # out of the restored folders before they are removed
            shutil.move(os.path.join(data_dir, rel), os.path.join(safety, rel))
        if swapped:
            for name in _entries(data_dir):
                path = os.path.join(data_dir, name)
                shutil.rmtree(path) if os.path.isdir(path) else os.remove(path)
        for name in moved:
            shutil.move(os.path.join(safety, name), os.path.join(data_dir, name))
        os.replace(pending, os.path.join(folder, f"failed-{stamp}.zip"))
        result.update(ok=False, error=f"{type(e).__name__}: {e}")
    _write_last(folder, result)
    return result


def _settings_of(path: str) -> dict:
    """A settings.json for the swap. A file that stays refused raises, so that the restore ends whole; one that is damaged is
    no settings, as at every start: often that is why the person restores."""
    from core.atomic_io import read_text
    try:
        value = json.loads(read_text(path)) if os.path.exists(path) else {}
    except ValueError:
        return {}
    return value if isinstance(value, dict) else {}


def _earlier_restores(folder: str) -> list:
    """The restores before this one, newest first, each with its own safety copy; a failed one changed nothing."""
    try:
        with open(os.path.join(folder, LAST), encoding="utf-8") as f:
            last = json.load(f)
        rows = [*([last] if last.get("ok") else []), *(last.get("earlier") or [])]
        return [{key: row.get(key) for key in ("at", "backup_created_at", "safety_copy")} for row in rows][:10]
    except (OSError, ValueError, AttributeError):
        return []


RIGHTS = "-rights.json"         # beside a restore's safety copy: the rights as that restore left them
MISTAKE = 86400                 # an older backup that went in longer ago than this was no mistake: it is the person's data now


def _compare_with(folder: str, safety: str, created: float) -> tuple[list, list]:
    """What a restored right is compared with (core/restore_access.py): the data just replaced, unless that came from a backup
    older than this one, restored within the last day. It never had what was given between the two, so it is the data
    from before that restore, or None when that copy is gone. The other copies then follow, for what holds from every one.
    Second: for each such restore, the file with the rights it left and the data it had become, for what was taken back
    after it."""
    base, replaced, others, after = safety, safety, [], []
    for row in _earlier_restores(folder):
        at, older = row["at"], row["backup_created_at"]
        if not all(isinstance(value, (int, float)) for value in (at, older)) or not older < created < at:
            break
        name = os.path.join(folder, os.path.basename(str(row["safety_copy"] or "").replace("\\", "/")) or "gone")
        before = name if os.path.isdir(name) else None
        if base == replaced and time.time() - at <= MISTAKE:
            after.append((name + RIGHTS, replaced))
            others += [base] if base else []
            base = before
        elif before:
            others.append(before)
        replaced = before
    return [base, *others], after


_RIGHTS_FILE = re.compile(r"before-restore-(\d{8}-\d{6})-[0-9a-f]{8}" + re.escape(RIGHTS))      # the names given above, no other


def _drop_old_rights(folder: str) -> None:
    """The files with kept rights that no restore can use any more: older than MISTAKE. One whose safety copy is gone stays till
    then: it is compared with the data that came after that restore, not with the copy."""
    for name in os.listdir(folder):
        made, path = _RIGHTS_FILE.fullmatch(name), os.path.join(folder, name)
        if not made or os.path.islink(path) or not os.path.isfile(path):
            continue
        try:
            if time.time() - time.mktime(time.strptime(made[1], "%Y%m%d-%H%M%S")) > MISTAKE:
                os.remove(path)
        except (OSError, ValueError, OverflowError) as e:       # the next restore tries again
            logger.warning("restore: an old file of rights stays for now (%s)", type(e).__name__)


def _rights_kept(path: str) -> Optional[dict]:
    try:
        with open(path, encoding="utf-8") as f:
            kept = json.load(f)
        return kept if isinstance(kept, dict) and all(isinstance(stores, dict) for stores in kept.values()) else None
    except (OSError, ValueError):
        return None


def _write_last(folder: str, result: dict) -> None:
    with open(os.path.join(folder, LAST), "w", encoding="utf-8") as f:
        json.dump(result, f, indent=2)


def _account_folders(data_dir: str) -> list[str]:
    """The top of the data folder (not yet moved) and every account's folder (Multi-Account phase 2)."""
    accounts = os.path.join(data_dir, "accounts")
    names = sorted(os.listdir(accounts)) if os.path.isdir(accounts) else []
    return [data_dir, *(os.path.join(accounts, name) for name in names if os.path.isdir(os.path.join(accounts, name)))]


def _store_paths(data_dir: str, filenames: tuple) -> list:
    """Each store file that exists in one of those folders, as (filename, path)."""
    folders = _account_folders(data_dir)
    return [(filename, os.path.join(folder, filename)) for filename in filenames for folder in folders
            if os.path.exists(os.path.join(folder, filename))]


def _settle_restored_task(task: dict) -> None:
    """A restored task that is now off: nothing that waited when the backup was made starts by itself. A run that was going
    then is over, and its history says so (`recover_interrupted_runs`)."""
    from services import task_recovery
    task_recovery.drop_waiting(task)
    # Also not turned on again by the access check once its connector is back (services/routine_access.py).
    for key in ("run_started_at", "run_for", "run_source", "run_id", "active_run_id", "access_paused"):
        task.pop(key, None)
    status = (task.get("routine") or {}).get("status")
    if isinstance(status, dict):
        for key in ("queued", "retry", "pending", "current_batch"):   # the last two: events that waited for their run
            status.pop(key, None)
        if (status.get("resume") or {}).get("answer"):   # an open question stays, and can still be answered
            status.pop("resume")


def _settle_restored_card(card: dict, result: dict) -> None:
    """A restored card starts nothing by itself: one in Ready goes back to Backlog, and one that was running waits for the
    person, because its run may have done part of the work since."""
    if card.get("status") == "ready":
        card["status"] = "backlog"
        result["cards"] += 1
    elif card.get("status") == "running":
        card["status"] = "blocked"
        card["blocker"] = {"kind": "restored", "party": "person", "at": time.time(),
                           "reason": "It was running when the backup was made. Check what it did before you start it again."}
        for key in ("run_started_at", "run_for", "run_source", "run_id", "active_run_id", "claimed_until"):
            card.pop(key, None)
        result["cards_blocked"] += 1


def restored_words(turned_off: dict) -> str:
    """What the restore turned off, in one line for Settings."""
    from core import restore_settle
    settled = restore_settle.words(turned_off)
    ready, running = turned_off.get("cards") or 0, turned_off.get("cards_blocked") or 0
    return ("Scheduled work is off until you turn it on."
            + (f" {ready} card{'s' if ready != 1 else ''} in Ready went back to Backlog." if ready else "")
            + (f" {running} card{'s that were' if running != 1 else ' that was'} running {'are' if running != 1 else 'is'} in Blocked." if running else "")
            + (f" {settled}" if settled else ""))


def disable_restored_automations(data_dir: str) -> dict:
    """Before stores are opened: disable scheduled goals, webhooks and app
    subscriptions, and settle queued work and whatever waited to be sent (core/restore_settle.py). Any failure aborts the whole swap.
    Work from files, never instantiate services holding the previous data.
    """
    from core import restore_settle
    from core.atomic_io import write_json_atomic
    settled = restore_settle.settle(data_dir, _account_folders(data_dir))
    result = {**settled, "routines": 0, "triggers": 0, "app_triggers": 0, "queued": 0, "cards": 0, "cards_blocked": 0}
    for filename, path in _store_paths(data_dir, ("tasks.json", "triggers.json", "task_runs.json", "bot_app_triggers.json")):
        with open(path, encoding="utf-8-sig") as file:
            value = json.load(file)

        def visit(node):
            if isinstance(node, list):
                for row in node:
                    visit(row)
            elif isinstance(node, dict):
                scheduled = filename == "tasks.json" and (node.get("schedule_kind") in ("once", "daily", "interval", "cron", "limit_reset") or bool(node.get("routine", {}).get("schedule")))
                trigger = filename in ("triggers.json", "bot_app_triggers.json") and ("enabled" in node or "id" in node)
                if scheduled or trigger:
                    node["enabled"] = False
                    node["next_run_at"] = None
                    node["run_on_startup"] = False
                    if isinstance(node.get("routine"), dict):
                        node["routine"]["run_on_startup"] = False
                    if scheduled:
                        _settle_restored_task(node)
                    result["routines" if scheduled else "app_triggers" if filename == "bot_app_triggers.json" else "triggers"] += 1
                if filename == "tasks.json" and node.get("schedule_kind") == "card":
                    _settle_restored_card(node, result)
                for field in ("status", "automation_status", "state"):
                    if node.get(field) in ("queued", "pending", "running", "waiting"):
                        node[field] = "failed"
                        node["error"] = "Stopped by workspace restore"
                        result["queued"] += 1
                for child in list(node.values()):
                    if isinstance(child, (dict, list)):
                        visit(child)
        visit(value)
        if filename == "triggers.json" and isinstance(value, dict):
            value["pending"] = {}
        write_json_atomic(path, value)
    # Schema-aware SQL: identifiers come only from SQLite's own schema, quoted
    # defensively. Future P3 tables use the same enabled/status columns.
    for filename, path in _store_paths(data_dir, ("sessions.db", "sessions.sqlite3", "bot_automation_events.sqlite3")):
        with closing(sqlite3.connect(path)) as db, db:
            for (table,) in db.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall():
                quoted = '"' + table.replace('"', '""') + '"'
                columns = {r[1] for r in db.execute(f"PRAGMA table_info({quoted})")}
                if filename == "bot_automation_events.sqlite3" and "enabled" in columns:
                    changed = db.execute(f"UPDATE {quoted} SET enabled=0").rowcount
                    result["app_triggers"] += changed
                for field in ("state", "status", "automation_status", "outcome"):
                    if field in columns and (table in ("bot_followups", "runs", "deliveries") or filename == "bot_automation_events.sqlite3"):
                        changed = db.execute(f'UPDATE {quoted} SET "{field}"=? WHERE "{field}" IN (?,?,?,?)',
                                             ("failed", "queued", "pending", "running", "waiting")).rowcount
                        result["queued"] += changed
    return result


# -- Browse's history and bookmarks (Electron's userData, outside the data folder) ------------------------------------

# What a backup carries of a Browse profile's browser.db: history and bookmarks (the pinned sites, with their
# Speed Dial pictures, and their folders) only. Left out on purpose: cookies and site storage (they live in
# Chromium's own partition, never in this file), saved passwords (the backend's, under each account's key), site
# settings (permissions, zoom), downloads (paths on this machine), the open tabs (page addresses of a live
# session), and favicons (a rebuilt cache). The export is built table by table from named columns, so nothing
# else a browser.db may ever hold can slip in. The Speed Dial picture is a small screenshot Browse took of the
# pinned page, so it can show what the page showed when it was visited; it travels because it is part of the
# bookmark.
#
# A backup's browser.db is read as hostile: only the three plain tables with exactly these columns (no views,
# triggers or virtual tables), an integrity check, size, row and time limits, and every row cleaned by the rules
# electron/browser-store.js applies on each write.
_BROWSE_TABLES = {
    "history": ("id", "url", "title", "visited_at"),
    "pinned_folders": ("id", "name"),
    "pinned": ("id", "url", "title", "position", "thumb", "folder_id"),
}
_BROWSE_DDL = """
    CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY, url TEXT NOT NULL, title TEXT, visited_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS history_time ON history (visited_at);
    CREATE INDEX IF NOT EXISTS history_url ON history (url);
    CREATE TABLE IF NOT EXISTS pinned_folders (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS pinned (id INTEGER PRIMARY KEY, url TEXT NOT NULL UNIQUE, title TEXT, position INTEGER NOT NULL,
      thumb TEXT, folder_id INTEGER REFERENCES pinned_folders(id) ON DELETE SET NULL);
"""
BROWSE_PROGRESS = 1000  # SQLite steps between time checks
MAX_BROWSE_PROFILES = 200
MAX_BROWSE_FILE = 512 * 1024 ** 2
MAX_BROWSE_ROWS = {"history": 2_000_000, "pinned_folders": 1000, "pinned": 20_000}
BROWSE_SECONDS = 30
_MAX_URL, _MAX_TITLE, _MAX_FOLDER, _MAX_THUMB = 8192, 500, 64, 512 * 1024  # browser-store.js MAX_URL / MAX_TITLE; folder name; one picture


class BrowseExportBad(ValueError):
    pass


class BrowseSlow(BrowseExportBad):
    """The time budget ran out: not a verdict on the file, so a staged one is kept for another start."""


class _BrowseJournal:
    """What a restore's Browse step did, so a later failure can undo it."""
    def __init__(self):
        self.files = []  # (target, safety copy, existed before)
        self.began = False


def _browse_dir() -> Optional[str]:
    """Electron's userData/browser folder, as the desktop app hands it over; None when this backend isn't
    run by the desktop app (nothing to export, nowhere to restore to)."""
    folder = os.environ.get(BROWSE_ENV)
    return folder if folder and os.path.isabs(folder) else None


def _browse_export_profile(name: str) -> Optional[str]:
    """The profile a zip entry browse-export/<profile>/browser.db names, or None if it isn't exactly that."""
    parts = name.replace("\\", "/").split("/")
    if len(parts) == 3 and parts[0] == BROWSE_EXPORT and parts[2] == BROWSE_FILE and _BROWSE_PROFILE.fullmatch(parts[1]):
        return parts[1]
    return None


def _registry(data_dir: str) -> tuple:
    """(account ids, the account "default" stands for) read straight from the data folder's auth.json, as
    _vaults_inside reads settings: a restore runs before the sign-in store is loaded. "default" is the first
    admin's account (accounts.local_account()), or "local" while there are no users. The ids are empty when
    there are no users (accounts off)."""
    try:
        from core.atomic_io import read_json
        users = (read_json(os.path.join(data_dir, "auth.json"), {}) or {}).get("users") or {}
        rows = [(info.get("created_at") or 0, name, info.get("account_id")) for name, info in users.items()
                if isinstance(info, dict) and info.get("account_id")]
        admins = sorted((info.get("created_at") or 0, name) for name, info in users.items()
                        if isinstance(info, dict) and info.get("is_admin") is True)
        if not admins:
            return {row[2] for row in rows}, "local"
        # An old account has no id until it is first asked for (core/auth.py account_id): then nobody can say
        # which account "default" is, so it is "?" and never equal to anything.
        return {row[2] for row in rows}, users.get(admins[0][1], {}).get("account_id") or "?"
    except Exception:
        return set(), "?"


def _account_known(data_dir: str, profile: str) -> bool:
    """Whether a Browse profile belongs to an account in this data folder: "default" always; otherwise the id
    is in the account registry (auth.json), and only while there are no users at all is the account's folder
    the test (accounts off)."""
    if profile == "default":
        return True
    ids, _ = _registry(data_dir)
    if ids:
        return profile in ids
    return os.path.isdir(os.path.join(data_dir, "accounts", profile))


def _browse_profile_files(browse_dir: str) -> list:
    """(profile, path) of each Browse profile's browser.db: "default" is the first admin's (electron's
    browseFolder), account-<id> is that account's."""
    found = []
    try:
        names = sorted(os.listdir(browse_dir))
    except OSError:
        return found
    for name in names:
        profile = "default" if name == "default" else name[len("account-"):] if name.startswith("account-") else None
        if profile == "default" and name != "default":  # account-default is no profile (it would clash with default)
            continue
        path = os.path.join(browse_dir, name, BROWSE_FILE)
        if profile and _BROWSE_PROFILE.fullmatch(profile) and os.path.isfile(path) and _is_sqlite(path):
            found.append((profile, path))
    return found


class _Deadline:
    """A SQLite progress handler that aborts a statement once the time is up."""
    def __init__(self, seconds: float):
        self.end = time.monotonic() + seconds

    def __call__(self):
        return 1 if time.monotonic() > self.end else 0


def _clean_rows(table: str, rows: list) -> list:
    """The rows as Browse itself would have written them (electron/browser-store.js webUrl / clip): http(s)
    addresses only and not too long, titles clipped, pictures only small image data URLs, folders that exist."""
    def web(url):
        return isinstance(url, str) and len(url) <= _MAX_URL and url.lower().startswith(("http://", "https://"))

    def text(value, limit):
        return "" if value is None else str(value)[:limit]

    def whole(value):
        return value if isinstance(value, int) and not isinstance(value, bool) else None

    out = []
    if table == "pinned_folders":
        for id_, name in rows:
            if whole(id_) is not None and text(name, _MAX_FOLDER).strip():
                out.append((id_, text(name, _MAX_FOLDER).strip()))
    elif table == "history":
        for id_, url, title, at in rows:
            if whole(id_) is not None and whole(at) is not None and web(url):
                out.append((id_, url, text(title, _MAX_TITLE), at))
    else:
        seen = set()
        for id_, url, title, position, thumb, folder in rows:
            if whole(id_) is None or whole(position) is None or not web(url) or url in seen:
                continue
            seen.add(url)
            picture = thumb if isinstance(thumb, str) and len(thumb) <= _MAX_THUMB and thumb.startswith("data:image/") else None
            out.append((id_, url, text(title, _MAX_TITLE), position, picture, whole(folder)))
    return out


def _canonical_schema() -> set:
    """(type, name, sql) of everything _BROWSE_DDL makes, whitespace squeezed: the only schema a backup's
    Browse export may have (so no generated columns, views, triggers or other tables can be in it)."""
    with closing(sqlite3.connect(":memory:")) as db:
        db.executescript(_BROWSE_DDL)
        return {(kind, name, " ".join(sql.split()) if sql else None)
                for kind, name, sql in db.execute("SELECT type, name, sql FROM sqlite_master")}


def _read_browse_rows(path: str, strict: bool = False, deadline: Optional["_Deadline"] = None) -> dict:
    """{table: cleaned rows} of the three tables from a SQLite file opened read-only. With strict (a file from
    a backup) the file must hold exactly the three plain tables with exactly these columns, pass SQLite's
    integrity check and stay inside the size, row and time limits, else BrowseExportBad. Not strict (the live
    copy being exported) a missing table or column, from an older browser.db, reads as empty / NULL."""
    from pathlib import Path
    if strict and os.path.getsize(path) > MAX_BROWSE_FILE:
        raise BrowseExportBad("the Browse data in the backup is too large")
    out = {}
    try:
        with closing(sqlite3.connect(Path(path).resolve().as_uri() + "?mode=ro", uri=True)) as db:
            db.execute("PRAGMA trusted_schema = OFF")
            db.set_progress_handler(deadline or _Deadline(BROWSE_SECONDS), BROWSE_PROGRESS)
            if strict:
                found = {(kind, name, " ".join(sql.split()) if sql else None)
                         for kind, name, sql in db.execute("SELECT type, name, sql FROM sqlite_master")}
                if found != _canonical_schema():
                    raise BrowseExportBad("the Browse data in the backup is not the history and bookmarks Kairos writes")
                if db.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
                    raise BrowseExportBad("the Browse data in the backup is damaged")
            for table, columns in _BROWSE_TABLES.items():
                have = {row[1] for row in db.execute(f'PRAGMA table_info("{table}")')}
                if not have:
                    out[table] = []
                    continue
                select = ", ".join(c if c in have else "NULL" for c in columns)
                cursor = db.execute(f'SELECT {select} FROM "{table}" LIMIT {MAX_BROWSE_ROWS[table] + 1}')
                rows = cursor.fetchall()
                if len(rows) > MAX_BROWSE_ROWS[table]:
                    if strict:
                        raise BrowseExportBad("the Browse data in the backup has too many rows")
                    rows = rows[:MAX_BROWSE_ROWS[table]]
                out[table] = _clean_rows(table, rows)
    except sqlite3.Error as e:
        if strict:
            if "interrupted" in str(e):
                raise BrowseSlow("the Browse data in the backup took too long to check") from None
            raise BrowseExportBad(f"the Browse data in the backup can't be read ({e})") from None
        raise
    folders = {row[0] for row in out["pinned_folders"]}  # a bookmark never points at a folder that isn't there
    out["pinned"] = [row[:5] + (row[5] if row[5] in folders else None,) for row in out["pinned"]]
    return out


def _check_browse_export(archive: zipfile.ZipFile, info: zipfile.ZipInfo, budget: Optional["_Deadline"] = None) -> None:
    """check_backup: refuse a backup whose Browse export is not what a backup of Kairos writes."""
    if info.file_size > MAX_BROWSE_FILE:
        raise BackupRefused("the backup's Browse data is too large")
    with _scratch() as scratch:
        path = os.path.join(scratch, "export.db")
        with archive.open(info) as src, open(path, "wb") as dst:
            shutil.copyfileobj(src, dst)
        try:
            _read_browse_rows(path, strict=True, deadline=budget)
        except BrowseExportBad as e:
            raise BackupRefused(str(e)) from None


def _write_browse_rows(db: sqlite3.Connection, rows: dict) -> None:
    """Replace the three tables' content in an open connection (inside the caller's transaction)."""
    for table in ("pinned", "pinned_folders", "history"):
        db.execute(f"DELETE FROM {table}")
    for table in ("pinned_folders", "pinned", "history"):
        columns = _BROWSE_TABLES[table]
        db.executemany(f'INSERT INTO {table} ({", ".join(columns)}) VALUES ({", ".join("?" * len(columns))})', rows[table])


def _export_browse(archive: zipfile.ZipFile, scratch: str, data_dir: str) -> int:
    """Add each Browse profile's history and bookmarks to the zip; returns how many profiles. The live file is
    copied with SQLite's backup API first (consistent while Browse writes), then only the allowed tables are
    read out of the copy into a fresh file. A profile whose account no longer exists (a deleted account's
    Browse folder is never removed) is left out."""
    folder = _browse_dir()
    count = 0
    for profile, path in (_browse_profile_files(folder) if folder else [])[:MAX_BROWSE_PROFILES]:
        if not _account_known(data_dir, profile):
            logger.info("backup: left out Browse profile %s (no such account)", profile)
            continue
        try:
            copy = os.path.join(scratch, f"browse-{profile}-copy.db")
            export = os.path.join(scratch, f"browse-{profile}.db")
            _sqlite_copy(path, copy)
            rows = _read_browse_rows(copy)
            with closing(sqlite3.connect(export)) as db, db:
                db.executescript(_BROWSE_DDL)
                _write_browse_rows(db, rows)
            archive.write(export, f"{BROWSE_EXPORT}/{profile}/{BROWSE_FILE}")
            count += 1
        except (OSError, ValueError, sqlite3.Error) as e:
            logger.warning("backup: left out Browse profile %s (%s)", profile, e)
    return count


def _browse_target(profile: str) -> Optional[str]:
    folder = _browse_dir()
    if not folder or not _BROWSE_PROFILE.fullmatch(profile):
        return None
    return os.path.join(folder, "default" if profile == "default" else f"account-{profile}", BROWSE_FILE)


def _file_in_use(path: str) -> bool:
    """True when another connection has the database open: SQLite will not hand out an exclusive lock while
    one does (the file itself is never moved or changed by the probe)."""
    if not os.path.exists(path):
        return False
    try:
        with closing(sqlite3.connect(path, timeout=0)) as db:
            db.execute("PRAGMA locking_mode=EXCLUSIVE")
            db.execute("BEGIN EXCLUSIVE")
            db.rollback()
    except sqlite3.OperationalError:
        return True
    return False


def _restore_area(data_dir: str, *sub: str) -> Optional[str]:
    """A path under <data folder>/.restore, or None unless every part that exists is a plain folder or file
    (no link or junction, which a crafted backup could plant) and the whole resolves inside .restore."""
    root = os.path.join(data_dir, RESTORE_DIR)
    path = root
    for part in (None,) + sub:
        if part is not None:
            path = os.path.join(path, part)
        if os.path.lexists(path) and links.is_link(path):
            return None
    real_root = os.path.normcase(os.path.realpath(root))
    real = os.path.normcase(os.path.realpath(path))
    if os.path.normcase(os.path.realpath(data_dir)) != os.path.dirname(real_root):
        return None
    try:
        return path if os.path.commonpath([real, real_root]) == real_root else None
    except ValueError:
        return None


def _remove_tree(path: str, data_dir: str) -> None:
    """Delete something under .restore: a link only as the link itself, a folder only when it really is inside
    .restore. Anything else is left alone."""
    if not os.path.lexists(path):
        return
    try:
        if links.is_link(path):
            links.remove(path)
            return
        rel = os.path.relpath(path, os.path.join(data_dir, RESTORE_DIR))
        if rel.startswith("..") or _restore_area(data_dir, *rel.split(os.sep)) is None:
            return
        shutil.rmtree(path) if os.path.isdir(path) else os.remove(path)
    except (OSError, ValueError) as e:
        logger.warning("restore: could not remove %s (%s)", path, e)


def _put_browse(export: str, target: str, safety_copy: str, fresh: bool = False, deadline: Optional[_Deadline] = None) -> bool:
    """Replace the target profile's history and bookmarks with the export's, in one transaction; its other
    tables (downloads, site settings, open tabs) stay unless `fresh` (the profile belonged to another
    account: the file is replaced whole, so none of that person's remains). The target as it was is copied
    to safety_copy first, and put back from it if this fails. Returns whether there was a file before."""
    rows = _read_browse_rows(export, strict=True, deadline=deadline)
    os.makedirs(os.path.dirname(target), exist_ok=True)
    existed = os.path.exists(target)
    saved = False
    if existed:
        os.makedirs(os.path.dirname(safety_copy), exist_ok=True)
        part = safety_copy + ".part"  # a copy that fails half-way is never taken for the real one
        try:
            _sqlite_copy(target, part)
            os.replace(part, safety_copy)
            saved = True
        finally:
            if os.path.exists(part):
                os.remove(part)
    try:
        if fresh and existed:
            for suffix in ("", "-wal", "-shm"):
                if os.path.exists(target + suffix):
                    os.remove(target + suffix)
        with closing(sqlite3.connect(target, timeout=0, isolation_level=None)) as db:
            db.execute("PRAGMA locking_mode=EXCLUSIVE")
            db.executescript(_BROWSE_DDL)
            columns = {row[1] for row in db.execute("PRAGMA table_info(pinned)")}  # a file older than these columns
            if "thumb" not in columns:
                db.execute("ALTER TABLE pinned ADD COLUMN thumb TEXT")
            if "folder_id" not in columns:
                db.execute("ALTER TABLE pinned ADD COLUMN folder_id INTEGER REFERENCES pinned_folders(id) ON DELETE SET NULL")
            db.execute("BEGIN EXCLUSIVE")
            try:
                _write_browse_rows(db, rows)
                db.execute("COMMIT")
            except Exception:
                db.execute("ROLLBACK")
                raise
    except Exception:
        try:  # leave the profile as it was, never half-replaced or empty
            if saved:
                for suffix in ("", "-wal", "-shm"):
                    if os.path.exists(target + suffix):
                        os.remove(target + suffix)
                _sqlite_copy(safety_copy, target)
            elif not existed and os.path.exists(target):
                os.remove(target)
        except (OSError, sqlite3.Error) as e:
            logger.warning("restore: could not put Browse file %s back (%s)", target, e)
        raise
    return existed


def _rollback_browse(journal: "_BrowseJournal", data_dir: str) -> None:
    """A restore failed after its Browse step began: put each replaced file back from its safety copy (or
    remove the file this restore created), drop what this restore staged and bring back what an earlier
    restore had staged."""
    for target, safety_copy, existed in reversed(journal.files):
        try:
            if existed and os.path.exists(safety_copy):
                for suffix in ("-wal", "-shm"):
                    if os.path.exists(target + suffix):
                        os.remove(target + suffix)
                _sqlite_copy(safety_copy, target)
            elif not existed and os.path.exists(target):
                os.remove(target)
        except (OSError, sqlite3.Error) as e:
            logger.warning("restore: could not put Browse file %s back (%s)", target, e)
    journal.files.clear()
    if journal.began:
        waiting = os.path.join(data_dir, RESTORE_DIR, BROWSE_PENDING)
        _remove_tree(waiting, data_dir)
        old = os.path.join(data_dir, RESTORE_DIR, BROWSE_PENDING + ".old")
        if _restore_area(data_dir, BROWSE_PENDING + ".old") and os.path.isdir(old):
            try:
                os.replace(old, waiting)
            except OSError as e:
                logger.warning("restore: could not bring back the earlier staged Browse data (%s)", e)
        journal.began = False


def _restore_browse(archive: zipfile.ZipFile, data_dir: str, safety: str, before_default: str, journal: "_BrowseJournal") -> dict:
    """Put each Browse profile in the backup back into its own account's Browse folder, last of the restore's
    steps. A profile whose account is not in the restored registry is skipped. A file the app has open is
    staged under .restore/browse-pending and applied at the next start (apply_staged_browse); what an earlier
    restore left staged is set aside as browse-pending.old until this restore succeeds (then it is deleted:
    the newer restore supersedes it) or fails (then it comes back). `default` is the first admin's account, so
    when the backup's first admin differs from the install's before (`before_default`; unknown counts as
    different), that profile's old file belonged to someone else: it is replaced whole, keeping none of its
    tabs, settings or downloads. (The cookie partition behind it is Chromium's and cannot be reached from
    here: see the report.) A bad or failing profile is skipped and the rest go on; anything else raises, and
    the restore rolls back."""
    journal.began = True
    area = _restore_area(data_dir)
    waiting_root = _restore_area(data_dir, BROWSE_PENDING) if area else None
    old = os.path.join(data_dir, RESTORE_DIR, BROWSE_PENDING + ".old")
    if waiting_root:
        _remove_tree(old, data_dir)  # left over from a restore that never finished
        if os.path.isdir(waiting_root):
            os.replace(waiting_root, old)
    names = [(name, _browse_export_profile(name)) for name in archive.namelist()]
    names = [(name, profile) for name, profile in names if profile][:MAX_BROWSE_PROFILES]
    if not names:
        return {}
    if not _browse_dir():
        return {"browse_skipped": [profile for _, profile in names]}
    try:
        manifest = json.loads(archive.read(MANIFEST))
    except (ValueError, KeyError):
        manifest = {}
    backup_default = manifest.get("browse_default_account") or _registry(data_dir)[1]
    owner_changed = "?" in (backup_default, before_default) or backup_default != before_default
    budget = _Deadline(BROWSE_SECONDS)
    restored, staged, skipped = [], [], []
    with _scratch() as scratch:
        for name, profile in names:
            try:
                if not _account_known(data_dir, profile):
                    skipped.append(profile)
                    continue
                export = os.path.join(scratch, f"{profile}.db")
                with archive.open(name) as src, open(export, "wb") as dst:
                    shutil.copyfileobj(src, dst)
                fresh = profile == "default" and owner_changed
                target = _browse_target(profile)
                if _file_in_use(target):
                    if not waiting_root:
                        skipped.append(profile)
                        continue
                    _read_browse_rows(export, strict=True, deadline=budget)
                    waiting = os.path.join(waiting_root, profile, BROWSE_FILE)
                    os.makedirs(os.path.dirname(waiting), exist_ok=True)
                    shutil.copyfile(export, waiting)
                    if fresh:
                        open(os.path.join(os.path.dirname(waiting), "fresh"), "w").close()
                    staged.append(profile)
                else:
                    copy = os.path.join(safety, profile, BROWSE_FILE)
                    journal.files.append((target, copy, os.path.exists(target)))
                    try:
                        _put_browse(export, target, copy, fresh, budget)
                    except Exception:
                        journal.files.pop()  # _put_browse left the profile as it was
                        raise
                    restored.append(profile)
            except (OSError, ValueError, sqlite3.Error) as e:
                logger.warning("restore: Browse profile %s not restored (%s)", profile, e)
                skipped.append(profile)
    result = {}
    for key, value in (("browse_restored", restored), ("browse_staged", staged), ("browse_skipped", skipped)):
        if value:
            result[key] = value
    return result


def _note_last(data_dir: str, **found) -> None:
    """Add what a start-time Browse apply did to .restore/last.json (best effort)."""
    path = _restore_area(data_dir, LAST)
    if not path:
        return
    try:
        with open(path, encoding="utf-8") as f:
            last = json.load(f)
    except (OSError, ValueError):
        last = {}
    last.update({k: v for k, v in found.items() if v})
    try:
        with open(path, "w", encoding="utf-8") as f:
            json.dump(last, f, indent=2)
    except OSError:
        pass


def apply_staged_browse(data_dir: Optional[str] = None) -> list:
    """At start, before Browse opens: apply each staged profile whose file is free now. A profile that is
    still busy, or that ran out of time or hit a transient error, stays staged. One that is not a valid export
    is moved aside to .restore/browse-rejected-<time> (never deleted, never retried), as is one whose account
    is gone. Nothing under .restore is touched unless it is a plain folder really inside it. What happened is
    added to last.json. Returns the profiles applied."""
    data_dir = data_dir or _data_dir()
    waiting_root = _restore_area(data_dir, BROWSE_PENDING)
    if not _browse_dir() or not waiting_root or not os.path.isdir(waiting_root):
        return []
    applied, rejected = [], []
    stamp = time.strftime("%Y%m%d-%H%M%S")
    budget = _Deadline(BROWSE_SECONDS)
    for name in sorted(os.listdir(waiting_root))[:MAX_BROWSE_PROFILES * 2]:
        folder = os.path.join(waiting_root, name)
        if not _BROWSE_PROFILE.fullmatch(name) or links.is_link(folder) or not os.path.isdir(folder):
            _remove_tree(folder, data_dir)  # not something this feature stages; a link is only unlinked
            continue
        export = os.path.join(folder, BROWSE_FILE)
        target = _browse_target(name)

        def set_aside():
            away = _restore_area(data_dir, f"browse-rejected-{stamp}")
            if away:
                os.makedirs(away, exist_ok=True)
                try:
                    os.replace(folder, os.path.join(away, name))
                except OSError:
                    _remove_tree(folder, data_dir)
            rejected.append(name)

        try:
            if not target or not os.path.isfile(export) or links.is_link(export) or not _account_known(data_dir, name):
                set_aside()
                continue
            if _file_in_use(target):
                continue
            _put_browse(export, target, os.path.join(data_dir, RESTORE_DIR, f"browse-before-{stamp}", name, BROWSE_FILE),
                        os.path.exists(os.path.join(folder, "fresh")), budget)
            _remove_tree(folder, data_dir)
            applied.append(name)
        except BrowseSlow as e:
            logger.warning("restore: staged Browse profile %s kept for the next start (%s)", name, e)
        except BrowseExportBad as e:
            logger.warning("restore: staged Browse profile %s set aside (%s)", name, e)
            set_aside()
        except (OSError, sqlite3.Error) as e:  # locked, or the disk: transient, so it stays
            logger.warning("restore: staged Browse profile %s kept for the next start (%s)", name, e)
    _note_last(data_dir, browse_applied_later=applied, browse_rejected=rejected)
    return applied
