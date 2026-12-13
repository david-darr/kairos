"""Kairos backups carry each account's Browse history and bookmarks (core/backup.py, the Browse export).

What these prove: a backup holds each Browse profile's history and bookmarks (pinned sites and folders), read
consistently from a live WAL file; cookies, passwords, downloads, site settings, open tabs and favicons are not
in it; a restore puts each profile back into its own account's Browse folder and nowhere else; a file the app
has open is staged and applied at the next start; an old backup without Browse data still restores; a hostile
zip naming another place is refused.

Runs against throwaway folders; no Electron.
Run: python scripts/test_backup_browse.py
"""
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
import zipfile
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

_ROOT = tempfile.TemporaryDirectory(prefix="jarvis-backup-browse-test-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = os.path.join(_ROOT.name, "unused-data")
os.environ["JARVIS_VAULT_DIR"] = os.path.join(_ROOT.name, "vault")
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from core import backup  # noqa: E402

SCHEMA = """
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE history (id INTEGER PRIMARY KEY, url TEXT NOT NULL, title TEXT, visited_at INTEGER NOT NULL);
    CREATE TABLE favicons (origin TEXT PRIMARY KEY, icon TEXT NOT NULL, saved_at INTEGER NOT NULL);
    CREATE TABLE pinned_folders (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE pinned (id INTEGER PRIMARY KEY, url TEXT NOT NULL UNIQUE, title TEXT, position INTEGER NOT NULL, thumb TEXT,
      folder_id INTEGER REFERENCES pinned_folders(id) ON DELETE SET NULL);
    CREATE TABLE site_settings (origin TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (origin, key));
    CREATE TABLE downloads (id TEXT PRIMARY KEY, url TEXT, path TEXT, filename TEXT, state TEXT, received INTEGER, total INTEGER, started_at INTEGER, ended_at INTEGER);
    CREATE TABLE cookies (host TEXT, name TEXT, value TEXT);
    CREATE TABLE passwords (site TEXT, user TEXT, secret TEXT);
"""


def make_profile(folder: Path, tag: str, keep_open=False):
    """A Browse profile file as Electron writes it (WAL), with `tag` in its rows so profiles can be told apart."""
    folder.mkdir(parents=True)
    db = sqlite3.connect(folder / "browser.db")
    db.execute("PRAGMA journal_mode = WAL")
    db.executescript(SCHEMA)
    db.execute("INSERT INTO history VALUES (1, ?, ?, 1000)", (f"https://{tag}.example/a", f"{tag} page"))
    db.execute("INSERT INTO history VALUES (2, ?, ?, 2000)", (f"https://{tag}.example/b", f"{tag} page two"))
    db.execute("INSERT INTO pinned_folders VALUES (1, ?)", (f"{tag} folder",))
    db.execute("INSERT INTO pinned VALUES (1, ?, ?, 0, 'data:image/jpeg;base64,AAAA', 1)", (f"https://{tag}.example/", f"{tag} bookmark"))
    db.execute("INSERT INTO meta VALUES ('session', ?)", (json.dumps([f"https://{tag}.example/open-tab-secret"]),))
    db.execute("INSERT INTO favicons VALUES (?, 'icon', 1)", (f"https://{tag}.example",))
    db.execute("INSERT INTO site_settings VALUES (?, 'camera', 'allow')", (f"https://{tag}.example",))
    db.execute("INSERT INTO downloads VALUES ('d1', 'https://x', 'C:/Users/x/file.zip', 'file.zip', 'done', 1, 1, 1, 2)")
    db.execute("INSERT INTO cookies VALUES (?, 'sid', 'COOKIE-SECRET')", (f"{tag}.example",))
    db.execute("INSERT INTO passwords VALUES (?, 'me', 'PASSWORD-SECRET')", (f"{tag}.example",))
    db.commit()  # the WAL is not checkpointed and the connection stays open: the copy must still hold the rows
    return db


def rows(path, sql):
    with closing(sqlite3.connect(path)) as db:
        return db.execute(sql).fetchall()


class Base(unittest.TestCase):
    def setUp(self):
        base = Path(tempfile.mkdtemp(dir=_ROOT.name))
        self.data = base / "data"
        self.browse = base / "browser"
        (self.data / "accounts" / "bea123456789").mkdir(parents=True)
        (self.data / "accounts" / "cal123456789").mkdir(parents=True)
        (self.data / "notes.json").write_text("{}")
        for account in ("bea123456789", "cal123456789"):
            (self.data / "accounts" / account / "notes.json").write_text("{}")
        self.open = [make_profile(self.browse / "default", "david"),
                     make_profile(self.browse / "account-bea123456789", "bea")]
        for db in self.open:
            self.addCleanup(db.close)
        (self.browse / "filters").mkdir()
        self.zip = str(base / "backup.zip")
        patcher = patch.dict(os.environ, {backup.BROWSE_ENV: str(self.browse)})
        patcher.start()
        self.addCleanup(patcher.stop)

    def make(self):
        with patch("core.backup._data_dir", return_value=str(self.data)), \
                patch("core.vault.resolve_vault_dir", return_value=str(self.data / "vault")):
            return backup.make_backup(self.zip)

    def target(self, accounts=("bea123456789",)):
        """A fresh install to restore into: its own Browse folder, with data of its own in it."""
        base = Path(tempfile.mkdtemp(dir=_ROOT.name))
        data, browse = base / "data", base / "browser"
        data.mkdir()
        for account in accounts:
            (data / "accounts" / account).mkdir(parents=True)
        (data / "tasks.json").write_text('{"old": 1}')
        return data, browse

    def restore(self, data: Path, browse: Path, zip_path=None):
        (data / backup.RESTORE_DIR).mkdir(parents=True, exist_ok=True)
        os.replace(zip_path or self.zip, data / backup.RESTORE_DIR / backup.PENDING)
        with patch.dict(os.environ, {backup.BROWSE_ENV: str(browse)}), \
                patch("core.vault.resolve_vault_dir", return_value=str(data / "vault")):
            return backup.apply_pending_restore(str(data))


class FirstVersionTests(Base):
    def test_backup_holds_history_and_bookmarks_of_each_profile_from_a_live_file(self):
        manifest = self.make()
        self.assertEqual(manifest["browse_profiles"], 2)
        with zipfile.ZipFile(self.zip) as z:
            names = set(z.namelist())
            self.assertEqual({n for n in names if n.startswith(backup.BROWSE_EXPORT)},
                             {"browse-export/default/browser.db", "browse-export/bea123456789/browser.db"})
            export = Path(tempfile.mkdtemp(dir=_ROOT.name)) / "d.db"
            export.write_bytes(z.read("browse-export/default/browser.db"))
        self.assertEqual(rows(export, "SELECT url, title FROM history ORDER BY id"),
                         [("https://david.example/a", "david page"), ("https://david.example/b", "david page two")])
        self.assertEqual(rows(export, "SELECT url, title, folder_id FROM pinned"), [("https://david.example/", "david bookmark", 1)])
        self.assertEqual(rows(export, "SELECT name FROM pinned_folders"), [("david folder",)])

    def test_passwords_cookies_and_everything_else_stay_out(self):
        self.make()
        with zipfile.ZipFile(self.zip) as z:
            blob = b"".join(z.read(n) for n in z.namelist())
            export = Path(tempfile.mkdtemp(dir=_ROOT.name)) / "d.db"
            export.write_bytes(z.read("browse-export/default/browser.db"))
        tables = {r[0] for r in rows(export, "SELECT name FROM sqlite_master WHERE type='table'")}
        self.assertEqual(tables, {"history", "pinned_folders", "pinned"})
        for secret in (b"COOKIE-SECRET", b"PASSWORD-SECRET", b"open-tab-secret", b"file.zip"):
            self.assertNotIn(secret, blob)

    def test_restore_puts_each_profile_back_in_its_own_account_only(self):
        self.make()
        data, browse = self.target(("bea123456789", "cal123456789"))
        result = self.restore(data, browse)
        self.assertTrue(result["ok"])
        self.assertEqual(sorted(result["browse_restored"]), ["bea123456789", "default"])
        self.assertEqual(rows(browse / "default" / "browser.db", "SELECT title FROM history ORDER BY id"),
                         [("david page",), ("david page two",)])
        self.assertEqual(rows(browse / "account-bea123456789" / "browser.db", "SELECT title FROM pinned"), [("bea bookmark",)])
        self.assertFalse((browse / "account-cal123456789").exists(), "an account the backup has no Browse data for is untouched")
        for folder in ("default", "account-bea123456789"):
            other = "bea" if folder == "default" else "david"
            self.assertEqual(rows(browse / folder / "browser.db", f"SELECT id FROM history WHERE url LIKE '%{other}.example%'"), [])
        self.assertFalse((data / backup.BROWSE_EXPORT).exists(), "the export is never extracted into the data folder")

    def test_restore_keeps_the_target_profiles_other_tables_and_a_safety_copy(self):
        self.make()
        data, browse = self.target()
        old = make_profile(browse / "default", "old")
        old.close()
        result = self.restore(data, browse)
        self.assertEqual(rows(browse / "default" / "browser.db", "SELECT title FROM history ORDER BY id"), [("david page",), ("david page two",)])
        self.assertEqual(rows(browse / "default" / "browser.db", "SELECT value FROM site_settings"), [("allow",)], "settings stay")
        self.assertEqual(rows(Path(result["safety_copy"] + "-browse") / "default" / "browser.db", "SELECT title FROM history ORDER BY id"),
                         [("old page",), ("old page two",)])

    def test_a_file_the_app_has_open_is_staged_and_applied_at_the_next_start(self):
        self.make()
        data, browse = self.target()
        busy = make_profile(browse / "default", "busy")  # Browse is running on this profile
        result = self.restore(data, browse)
        self.assertEqual(result["browse_staged"], ["default"])
        self.assertEqual(result["browse_restored"], ["bea123456789"])
        self.assertEqual(rows(browse / "default" / "browser.db", "SELECT title FROM history ORDER BY id"), [("busy page",), ("busy page two",)],
                         "the open file is not touched")
        waiting = data / backup.RESTORE_DIR / backup.BROWSE_PENDING / "default" / "browser.db"
        self.assertTrue(waiting.exists())
        with patch.dict(os.environ, {backup.BROWSE_ENV: str(browse)}):
            self.assertEqual(backup.apply_staged_browse(str(data)), [], "still open: stays staged")
            self.assertTrue(waiting.exists())
            busy.close()
            self.assertEqual(backup.apply_pending_restore(str(data)), None)  # the next start
        self.assertEqual(rows(browse / "default" / "browser.db", "SELECT title FROM history ORDER BY id"), [("david page",), ("david page two",)])
        self.assertFalse(waiting.exists())

    def test_an_old_backup_without_browse_data_still_restores(self):
        old = str(Path(self.zip).with_name("old.zip"))
        with zipfile.ZipFile(old, "w") as z:
            z.writestr("notes.json", "{}")
            z.writestr(backup.MANIFEST, json.dumps({"version": 1, "created_at": 1, "includes_keys": False, "files": 1}))
        data, browse = self.target()
        result = self.restore(data, browse, old)
        self.assertTrue(result["ok"])
        self.assertFalse(any(k.startswith("browse_") for k in result))
        self.assertTrue((data / "notes.json").exists())
        self.assertFalse(browse.exists(), "Browse's folder is left alone")

    def test_a_backup_without_a_browse_folder_makes_no_export_and_restore_skips_it(self):
        with patch.dict(os.environ, {backup.BROWSE_ENV: ""}):
            manifest = self.make()
        self.assertEqual(manifest["browse_profiles"], 0)
        self.make()  # now with the folder
        data, browse = self.target()
        (data / backup.RESTORE_DIR).mkdir()
        os.replace(self.zip, data / backup.RESTORE_DIR / backup.PENDING)
        with patch.dict(os.environ, {backup.BROWSE_ENV: ""}):
            result = backup.apply_pending_restore(str(data))
        self.assertTrue(result["ok"])
        self.assertEqual(sorted(result["browse_skipped"]), ["bea123456789", "default"])

    def test_a_hostile_zip_naming_another_place_is_refused(self):
        for name in ("browse-export/../../x/browser.db", "browse-export/Bad Name/browser.db", "browse-export/default/other.db",
                     "browse-export/default/sub/browser.db"):
            bad = Path(tempfile.mkdtemp(dir=_ROOT.name)) / "bad.zip"
            with zipfile.ZipFile(bad, "w") as z:
                z.writestr(backup.MANIFEST, json.dumps({"version": 1}))
                z.writestr(name, "x")
            with self.assertRaises(backup.BackupRefused, msg=name):
                backup.check_backup(str(bad))

def write_auth(data: Path, users: dict):
    """auth.json as core/auth.py keeps it: {name: {account_id, is_admin, created_at}}."""
    data.mkdir(parents=True, exist_ok=True)
    (data / "auth.json").write_text(json.dumps({"users": {
        name: {"account_id": account, "is_admin": admin, "created_at": created} for name, (account, admin, created) in users.items()}}))


def export_with(sql: str, name="browse-export/default/browser.db", seed=True) -> str:
    """A zip holding one Browse export built by `sql` (a script run on an empty file)."""
    folder = Path(tempfile.mkdtemp(dir=_ROOT.name))
    db_path = folder / "x.db"
    with closing(sqlite3.connect(db_path)) as db:
        db.executescript(sql)
    zip_path = folder / "x.zip"
    with zipfile.ZipFile(zip_path, "w") as z:
        z.writestr(backup.MANIFEST, json.dumps({"version": 1}))
        z.write(db_path, name)
    return str(zip_path)


GOOD = backup._BROWSE_DDL


def junction(link: Path, target: Path):
    """A real directory junction (Windows mklink /J); skips the test where one can't be made."""
    if os.name != "nt":
        try:
            os.symlink(target, link, target_is_directory=True)
            return
        except OSError:
            raise unittest.SkipTest("no links here")
    done = subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(target)], capture_output=True)
    if done.returncode != 0:
        raise unittest.SkipTest("could not make a junction")


def zip_with(*entries, links=None) -> str:
    path = Path(tempfile.mkdtemp(dir=_ROOT.name)) / "z.zip"
    with zipfile.ZipFile(path, "w") as z:
        z.writestr(backup.MANIFEST, json.dumps({"version": 1}))
        for name in entries:
            z.writestr(name, "{}")
        if links is not None:
            z.writestr(backup.LINKS, json.dumps(links))
    return str(path)


class ReviewFixTests(Base):
    """Fixes from the review of the first version (.kairos-notes/review.md)."""

    def test_m1_a_restore_that_fails_later_leaves_browse_as_it_was_and_stages_nothing(self):
        self.make()
        data, browse = self.target()
        old = make_profile(browse / "default", "old")
        old.close()
        busy = make_profile(browse / "account-bea123456789", "busy")  # would be staged
        self.addCleanup(busy.close)
        (data / backup.RESTORE_DIR).mkdir()
        (data / backup.RESTORE_DIR / backup.PENDING_OPTIONS).write_text(json.dumps({"disable_automations": True}))
        with patch("core.backup.disable_restored_automations", side_effect=OSError("boom")):
            result = self.restore(data, browse)
        self.assertFalse(result["ok"])
        self.assertEqual(json.loads((data / "tasks.json").read_text()), {"old": 1})
        self.assertEqual(rows(browse / "default" / "browser.db", "SELECT title FROM history ORDER BY id"), [("old page",), ("old page two",)])
        self.assertFalse((data / backup.RESTORE_DIR / backup.BROWSE_PENDING).exists())

    def test_m1_files_replaced_before_a_late_failure_are_put_back(self):
        self.make()
        data, browse = self.target()
        old = make_profile(browse / "default", "old")
        old.close()
        applied = backup._BrowseJournal()
        with zipfile.ZipFile(self.zip) as z, patch.dict(os.environ, {backup.BROWSE_ENV: str(browse)}):
            backup._restore_browse(z, str(data), str(data / "safety-browse"), "local", applied)
            self.assertEqual(rows(browse / "default" / "browser.db", "SELECT title FROM history ORDER BY id"), [("david page",), ("david page two",)])
            backup._rollback_browse(applied, str(data))
        self.assertEqual(rows(browse / "default" / "browser.db", "SELECT title FROM history ORDER BY id"), [("old page",), ("old page two",)])
        self.assertFalse((browse / "account-bea123456789" / "browser.db").exists(), "a file the restore created is removed")

    def test_m2_hostile_browse_files_are_refused_up_front(self):
        recursive = ("CREATE VIEW history AS WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x < 3000000) "
                     "SELECT x AS id, 'https://a.example/' AS url, 't' AS title, x AS visited_at FROM c; "
                     "CREATE TABLE pinned_folders (id INTEGER PRIMARY KEY, name TEXT NOT NULL); "
                     "CREATE TABLE pinned (id INTEGER PRIMARY KEY, url TEXT NOT NULL UNIQUE, title TEXT, position INTEGER NOT NULL, thumb TEXT, folder_id INTEGER);")
        cases = {
            "a view": recursive,
            "a trigger": GOOD + "CREATE TRIGGER t AFTER INSERT ON history BEGIN DELETE FROM pinned; END;",
            "an extra table": GOOD + "CREATE TABLE cookies (host TEXT, value TEXT);",
            "wrong columns": "CREATE TABLE history (id INTEGER, url TEXT); CREATE TABLE pinned_folders (id INTEGER, name TEXT); "
                             "CREATE TABLE pinned (id INTEGER, url TEXT, title TEXT, position INTEGER, thumb TEXT, folder_id INTEGER);",
        }
        for label, sql in cases.items():
            started = time.time()
            with self.assertRaises(backup.BackupRefused, msg=label):
                backup.check_backup(export_with(sql))
            self.assertLess(time.time() - started, 5, label)

    def test_m2_row_and_time_limits_and_damage_are_refused(self):
        many = GOOD + "INSERT INTO history VALUES (1,'https://a.example/','t',1),(2,'https://a.example/b','t',2);"
        with patch.dict(backup.MAX_BROWSE_ROWS, {"history": 1}):
            with self.assertRaises(backup.BackupRefused):
                backup.check_backup(export_with(many))
        with patch.object(backup, "BROWSE_SECONDS", -1), patch.object(backup, "BROWSE_PROGRESS", 1):
            with self.assertRaises(backup.BackupRefused):
                backup.check_backup(export_with(many))
        with patch.object(backup, "MAX_BROWSE_FILE", 100):
            with self.assertRaises(backup.BackupRefused):
                backup.check_backup(export_with(many))
        backup.check_backup(export_with(many))  # and the same file is fine without the limits

    def test_m2_a_bad_export_that_gets_past_staging_is_dropped_and_never_loops(self):
        self.make()
        data, browse = self.target()
        waiting = data / backup.RESTORE_DIR / backup.BROWSE_PENDING / "default"
        waiting.mkdir(parents=True)
        (waiting / "browser.db").write_bytes(b"not a database at all")
        with patch.dict(os.environ, {backup.BROWSE_ENV: str(browse)}):
            self.assertEqual(backup.apply_staged_browse(str(data)), [])
        self.assertFalse(waiting.exists(), "dropped, so the next start has nothing to retry")
        # and a pending zip carrying a bad export is refused and cleared at start
        bad = export_with(GOOD + "CREATE TABLE cookies (host TEXT);")
        with zipfile.ZipFile(bad, "a") as z:
            z.writestr("notes.json", "{}")
        result = self.restore(data, browse, bad)
        self.assertFalse(result["ok"])
        self.assertFalse((data / backup.RESTORE_DIR / backup.PENDING).exists())
        self.assertIsNone(backup.apply_pending_restore(str(data)))

    def test_s1_a_newer_restore_supersedes_an_older_staged_one(self):
        self.make()
        older = self.zip
        data, browse = self.target()
        busy = make_profile(browse / "default", "busy")
        staged = self.restore(data, browse)  # staged: default busy
        self.assertEqual(staged["browse_staged"], ["default"])
        busy.close()
        sqlite3.connect(self.browse / "default" / "browser.db").execute("UPDATE history SET title='NEWER'").connection.commit()
        self.make()  # backup B holds the edited history
        self.restore(data, browse)
        self.assertEqual(rows(browse / "default" / "browser.db", "SELECT DISTINCT title FROM history"), [("NEWER",)])
        self.assertFalse((data / backup.RESTORE_DIR / backup.BROWSE_PENDING).exists())

    def test_s2_a_deleted_accounts_browse_folder_is_not_backed_up(self):
        write_auth(self.data, {"david": ("local", True, 1)})  # bea has no account any more, her folder is still on disk
        manifest = self.make()
        self.assertEqual(manifest["browse_profiles"], 1)
        with zipfile.ZipFile(self.zip) as z:
            self.assertNotIn("browse-export/bea123456789/browser.db", z.namelist())

    def test_s3_a_default_profile_of_another_first_admin_is_replaced_whole(self):
        write_auth(self.data, {"david": ("davidacct001", True, 1)})
        manifest = self.make()
        self.assertEqual(manifest["browse_default_account"], "davidacct001")
        data, browse = self.target(())
        write_auth(data, {"someone": ("elseacct0001", True, 1)})  # this install's default was somebody else's
        old = make_profile(browse / "default", "else")
        old.close()
        result = self.restore(data, browse)
        self.assertEqual(result["browse_restored"], ["default"])
        db = browse / "default" / "browser.db"
        self.assertEqual(rows(db, "SELECT title FROM history ORDER BY id"), [("david page",), ("david page two",)])
        for table in ("site_settings", "downloads", "meta", "favicons"):
            self.assertEqual(rows(db, f"SELECT * FROM {table}") if table in {r[0] for r in rows(db, "SELECT name FROM sqlite_master")} else [], [],
                             f"none of the other person's {table} stays")
        self.assertEqual(rows(Path(result["safety_copy"] + "-browse") / "default" / "browser.db", "SELECT title FROM history ORDER BY id"),
                         [("else page",), ("else page two",)])

    def test_s3_the_same_first_admin_keeps_the_profiles_own_settings(self):
        write_auth(self.data, {"david": ("davidacct001", True, 1)})
        self.make()
        data, browse = self.target(())
        write_auth(data, {"david": ("davidacct001", True, 1)})
        old = make_profile(browse / "default", "old")
        old.close()
        self.restore(data, browse)
        self.assertEqual(rows(browse / "default" / "browser.db", "SELECT value FROM site_settings"), [("allow",)])

    def test_s3_a_staged_replace_whole_is_still_replace_whole_later(self):
        write_auth(self.data, {"david": ("davidacct001", True, 1)})
        self.make()
        data, browse = self.target(())
        write_auth(data, {"someone": ("elseacct0001", True, 1)})
        busy = make_profile(browse / "default", "else")
        self.assertEqual(self.restore(data, browse)["browse_staged"], ["default"])
        busy.close()
        with patch.dict(os.environ, {backup.BROWSE_ENV: str(browse)}):
            backup.apply_pending_restore(str(data))
        db = browse / "default" / "browser.db"
        self.assertEqual(rows(db, "SELECT title FROM history ORDER BY id"), [("david page",), ("david page two",)])
        self.assertNotIn("site_settings", {r[0] for r in rows(db, "SELECT name FROM sqlite_master")})

    def test_s4_accounts_are_judged_by_the_registry_not_by_folder(self):
        write_auth(self.data, {"david": ("local", True, 1), "bea": ("bea123456789", False, 2)})
        shutil.rmtree(self.data / "accounts" / "bea123456789")  # her folder is made lazily, so it may not exist yet
        self.make()
        data, browse = self.target(())
        write_auth(data, {"david": ("local", True, 1), "bea": ("bea123456789", False, 2)})
        result = self.restore(data, browse)
        self.assertEqual(sorted(result["browse_restored"]), ["bea123456789", "default"])
        # an id the registry doesn't know is skipped even though its folder exists
        data2, browse2 = self.target(())
        write_auth(data2, {"david": ("local", True, 1)})
        write_auth(self.data, {"david": ("local", True, 1)})
        (self.data / "accounts" / "bea123456789").mkdir(exist_ok=True)
        with zipfile.ZipFile(self.zip, "w") as z:  # a backup that carries bea's export but not her in the registry
            z.writestr(backup.MANIFEST, json.dumps({"version": 1}))
            z.write(self.browse / "account-bea123456789" / "browser.db", "x")
        export = Path(tempfile.mkdtemp(dir=_ROOT.name)) / "b.db"
        with closing(sqlite3.connect(export)) as db:
            db.executescript(GOOD)
        with zipfile.ZipFile(self.zip, "w") as z:
            z.writestr(backup.MANIFEST, json.dumps({"version": 1}))
            z.writestr("auth.json", (self.data / "auth.json").read_text())
            z.writestr("accounts/bea123456789/notes.json", "{}")
            z.write(export, "browse-export/bea123456789/browser.db")
        result = self.restore(data2, browse2)
        self.assertEqual(result["browse_skipped"], ["bea123456789"])
        self.assertFalse((browse2 / "account-bea123456789").exists())

    def test_n1_a_profile_name_with_a_trailing_newline_is_no_profile(self):
        self.assertIsNone(backup._browse_export_profile("browse-export/abc\n/browser.db"))
        self.assertIsNone(backup._browse_target("abc\n"))
        with self.assertRaises(backup.BackupRefused):
            backup.check_backup(export_with(GOOD, "browse-export/abc\n/browser.db"))

    def test_n2_rows_are_cleaned_like_browse_writes_them(self):
        with closing(sqlite3.connect(self.browse / "default" / "browser.db")) as db:
            db.execute("INSERT INTO history VALUES (3, 'javascript:alert(1)', 'x', 5)")
            db.execute("INSERT INTO history VALUES (4, 'https://long.example/', ?, 6)", ("t" * 900,))
            db.execute("INSERT INTO pinned VALUES (2, 'https://b.example/', 'b', 1, 'http://evil/pic', 99)")
            db.commit()
        self.make()
        with zipfile.ZipFile(self.zip) as z:
            export = Path(tempfile.mkdtemp(dir=_ROOT.name)) / "d.db"
            export.write_bytes(z.read("browse-export/default/browser.db"))
        self.assertEqual(rows(export, "SELECT COUNT(*) FROM history WHERE url LIKE 'javascript:%'"), [(0,)])
        self.assertEqual(rows(export, "SELECT MAX(LENGTH(title)) FROM history"), [(500,)])
        self.assertEqual(rows(export, "SELECT thumb, folder_id FROM pinned WHERE id = 2"), [(None, None)])

    def test_n3_the_in_use_check_never_moves_the_file(self):
        busy_path = self.browse / "default" / "browser.db"  # held open by setUp
        with patch("os.replace", side_effect=AssertionError("renamed")), patch("os.rename", side_effect=AssertionError("renamed")):
            self.assertTrue(backup._file_in_use(str(busy_path)))
            self.assertFalse(backup._file_in_use(str(self.browse / "nothing" / "browser.db")))
        free = self.browse / "free"
        make_profile(free, "free").close()
        self.assertFalse(backup._file_in_use(str(free / "browser.db")))

    def test_n4_the_safety_copy_cannot_land_in_a_data_folder_entry_called_browse(self):
        self.make()
        data, browse = self.target()
        (data / "browse").mkdir()
        (data / "browse" / "mine.txt").write_text("data")
        old = make_profile(browse / "default", "old")
        old.close()
        result = self.restore(data, browse)
        self.assertTrue(result["ok"])
        moved = Path(result["safety_copy"]) / "browse"
        self.assertEqual(sorted(p.name for p in moved.iterdir()), ["mine.txt"], "the moved data entry holds only what was there")
        self.assertTrue((Path(result["safety_copy"] + "-browse") / "default" / "browser.db").exists())

    def test_n5_account_default_is_no_profile_and_a_nested_browse_export_folder_is_still_backed_up(self):
        shutil.copytree(self.browse / "default", self.browse / "account-default", ignore=shutil.ignore_patterns("*-wal", "*-shm"))
        nested = self.data / "accounts" / "bea123456789" / "browse-export"
        nested.mkdir()
        (nested / "mine.txt").write_text("a user's own folder")
        manifest = self.make()
        self.assertEqual(manifest["browse_profiles"], 2)
        backup.check_backup(self.zip)  # no duplicate default entry
        with zipfile.ZipFile(self.zip) as z:
            self.assertIn("accounts/bea123456789/browse-export/mine.txt", z.namelist())


    # -- the second review (.kairos-notes/verify.md) ---------------------------------------------------------------

    def test_must1_a_trailing_dot_restore_junction_is_refused_and_nothing_outside_is_deleted(self):
        victim = Path(tempfile.mkdtemp(dir=_ROOT.name)) / "victim"
        (victim / "sub").mkdir(parents=True)
        (victim / "sub" / "precious.txt").write_text("keep")
        for rel in (".restore./browse-pending", ".restore /browse-pending", "RESTOR~1/browse-pending", ".RESTORE./x"):
            with self.assertRaises(backup.BackupRefused, msg=rel):
                backup.check_backup(zip_with(links=[{"path": rel, "target": str(victim), "kind": "junction"}]))
        # and if such a link is there anyway (a junction as .restore\browse-pending), nothing is listed or deleted
        data, browse = self.target()
        (data / backup.RESTORE_DIR).mkdir()
        junction(data / backup.RESTORE_DIR / backup.BROWSE_PENDING, victim)
        with patch.dict(os.environ, {backup.BROWSE_ENV: str(browse)}):
            self.assertEqual(backup.apply_staged_browse(str(data)), [])
        self.assertEqual((victim / "sub" / "precious.txt").read_text(), "keep")

    def test_must1_a_link_inside_the_staging_area_is_unlinked_not_followed(self):
        victim = Path(tempfile.mkdtemp(dir=_ROOT.name)) / "victim"
        victim.mkdir()
        (victim / "precious.txt").write_text("keep")
        data, browse = self.target()
        waiting = data / backup.RESTORE_DIR / backup.BROWSE_PENDING
        waiting.mkdir(parents=True)
        junction(waiting / "evil", victim)
        (waiting / "not-a-profile").mkdir()
        (waiting / "not-a-profile" / "x.txt").write_text("x")
        with patch.dict(os.environ, {backup.BROWSE_ENV: str(browse)}):
            backup.apply_staged_browse(str(data))
        self.assertEqual((victim / "precious.txt").read_text(), "keep")
        self.assertFalse((waiting / "evil").exists())
        self.assertFalse((waiting / "not-a-profile").exists())

    def test_must_pending_json_cannot_be_planted_with_a_trailing_dot(self):
        for name in (".restore./pending.json", ".restore /pending.json", ".Restore./pending.json", "RESTOR~1/pending.json",
                     "accounts/x./notes.json", "accounts/x /notes.json"):
            with self.assertRaises(backup.BackupRefused, msg=name):
                backup.check_backup(zip_with(name))
        backup.check_backup(zip_with("accounts/x/notes.json", "my.notes/a.txt"))  # ordinary names still pass
        # end to end: the planted options never take effect (disable_automations stays off)
        self.make()
        bad = zip_with(".restore./pending.json")
        data, browse = self.target()
        result = self.restore(data, browse, bad)
        self.assertFalse(result["ok"])
        self.assertFalse((data / backup.RESTORE_DIR / backup.PENDING_OPTIONS).exists())

    def test_must2_only_the_exact_schema_is_accepted(self):
        hidden = ("CREATE TABLE history (id INTEGER PRIMARY KEY, url TEXT NOT NULL, title TEXT, visited_at INTEGER NOT NULL, "
                  "hidden INTEGER GENERATED ALWAYS AS (visited_at) VIRTUAL);"
                  "CREATE INDEX history_time ON history (visited_at); CREATE INDEX history_url ON history (url);"
                  + GOOD.split("CREATE TABLE IF NOT EXISTS pinned_folders", 1)[1].join(["CREATE TABLE IF NOT EXISTS pinned_folders", ""]))
        cases = {"a hidden generated column": hidden,
                 "an extra index": GOOD + "CREATE INDEX extra ON history (title);",
                 "a changed definition": GOOD.replace("url TEXT NOT NULL, title TEXT, visited_at", "url TEXT NOT NULL DEFAULT 'x', title TEXT, visited_at", 1)}
        for label, sql in cases.items():
            with self.assertRaises(backup.BackupRefused, msg=label):
                backup.check_backup(export_with(sql))
        backup.check_backup(export_with(GOOD))

    def test_must2_the_number_of_profiles_and_the_total_time_are_capped(self):
        two = Path(tempfile.mkdtemp(dir=_ROOT.name)) / "two.zip"
        with zipfile.ZipFile(two, "w") as z, closing(sqlite3.connect(Path(two).with_suffix(".db"))) as db:
            db.executescript(GOOD)
            db.commit()
            z.writestr(backup.MANIFEST, json.dumps({"version": 1}))
            for profile in ("default", "bea123456789"):
                z.write(Path(two).with_suffix(".db"), f"browse-export/{profile}/browser.db")
        backup.check_backup(str(two))
        with patch.object(backup, "MAX_BROWSE_PROFILES", 1), self.assertRaises(backup.BackupRefused):
            backup.check_backup(str(two))
        with patch.object(backup, "BROWSE_SECONDS", -1), patch.object(backup, "BROWSE_PROGRESS", 1), self.assertRaises(backup.BackupRefused):
            backup.check_backup(str(two))

    def stage_busy(self, tag="busy"):
        self.make()
        data, browse = self.target()
        busy = make_profile(browse / "default", tag)
        self.assertEqual(self.restore(data, browse)["browse_staged"], ["default"])
        return data, browse, busy

    def test_should3_a_busy_or_slow_staged_file_stays_and_an_invalid_one_is_set_aside_and_noted(self):
        data, browse, busy = self.stage_busy()
        waiting = data / backup.RESTORE_DIR / backup.BROWSE_PENDING / "default"
        with patch.dict(os.environ, {backup.BROWSE_ENV: str(browse)}):
            self.assertEqual(backup.apply_staged_browse(str(data)), [])
            self.assertTrue(waiting.exists(), "still open: stays")
            busy.close()
            with patch.object(backup, "BROWSE_SECONDS", -1), patch.object(backup, "BROWSE_PROGRESS", 1):
                self.assertEqual(backup.apply_staged_browse(str(data)), [])
            self.assertTrue((waiting / "browser.db").exists(), "out of time is not a verdict: stays")
            (waiting / "browser.db").write_bytes(b"garbage")
            self.assertEqual(backup.apply_staged_browse(str(data)), [])
        self.assertFalse(waiting.exists())
        rejected = list((data / backup.RESTORE_DIR).glob("browse-rejected-*/default/browser.db"))
        self.assertEqual(len(rejected), 1, "moved aside, not deleted")
        self.assertEqual(json.loads((data / backup.RESTORE_DIR / backup.LAST).read_text())["browse_rejected"], ["default"])

    def test_should3_what_a_later_start_applied_is_noted_in_last_json(self):
        data, browse, busy = self.stage_busy()
        busy.close()
        with patch.dict(os.environ, {backup.BROWSE_ENV: str(browse)}):
            self.assertEqual(backup.apply_staged_browse(str(data)), ["default"])
        self.assertEqual(json.loads((data / backup.RESTORE_DIR / backup.LAST).read_text())["browse_applied_later"], ["default"])

    def test_should4_a_start_time_check_that_blows_up_sets_the_zip_aside_instead_of_crashing(self):
        self.make()
        data, browse = self.target()
        (data / backup.RESTORE_DIR).mkdir()
        os.replace(self.zip, data / backup.RESTORE_DIR / backup.PENDING)
        for error in (OSError("disk"), MemoryError("big")):
            with patch("core.backup.check_backup", side_effect=error):
                result = backup.apply_pending_restore(str(data))
            self.assertFalse(result["ok"])
            self.assertFalse((data / backup.RESTORE_DIR / backup.PENDING).exists(), "no loop at the next start")
            aside = next((data / backup.RESTORE_DIR).glob("refused-*.zip"))
            os.replace(aside, data / backup.RESTORE_DIR / backup.PENDING)

    def test_nit_a_failed_restore_brings_back_what_an_earlier_restore_staged(self):
        data, browse, busy = self.stage_busy()
        self.make()
        (data / backup.RESTORE_DIR / backup.PENDING_OPTIONS).write_text(json.dumps({"disable_automations": True}))
        with patch("core.backup.disable_restored_automations", side_effect=OSError("boom")):
            result = self.restore(data, browse)
        self.assertFalse(result["ok"])
        self.assertTrue((data / backup.RESTORE_DIR / backup.BROWSE_PENDING / "default" / "browser.db").exists())
        # a restore that fails after the Browse step began (zip can't be removed) also brings it back
        self.make()
        journal_zip = self.zip
        real_remove = os.remove

        def stuck(path, *a, **k):
            if os.path.basename(str(path)) == backup.PENDING:
                raise OSError("stuck")
            return real_remove(path, *a, **k)

        with patch("core.backup.os.remove", side_effect=stuck):
            result = self.restore(data, browse, journal_zip)
        self.assertFalse(result["ok"])
        self.assertTrue((data / backup.RESTORE_DIR / backup.BROWSE_PENDING / "default" / "browser.db").exists())
        self.assertFalse((data / backup.RESTORE_DIR / (backup.BROWSE_PENDING + ".old")).exists())

    def test_nit_a_failure_part_way_leaves_the_profile_as_it_was_even_when_replacing_whole(self):
        self.make()
        data, browse = self.target()
        old = make_profile(browse / "default", "old")
        old.close()
        export = Path(tempfile.mkdtemp(dir=_ROOT.name)) / "e.db"
        with zipfile.ZipFile(self.zip) as z:
            export.write_bytes(z.read("browse-export/default/browser.db"))
        with patch("core.backup._write_browse_rows", side_effect=sqlite3.OperationalError("disk")):
            with self.assertRaises(sqlite3.OperationalError):
                backup._put_browse(str(export), str(browse / "default" / "browser.db"), str(data / "copy" / "browser.db"), fresh=True)
        self.assertEqual(rows(browse / "default" / "browser.db", "SELECT title FROM history ORDER BY id"), [("old page",), ("old page two",)])
        self.assertEqual(rows(browse / "default" / "browser.db", "SELECT value FROM site_settings"), [("allow",)])

    def test_nit_the_backups_own_first_admin_note_is_used_and_an_unknown_one_replaces_whole(self):
        write_auth(self.data, {"david": ("davidacct001", True, 1)})
        users = json.loads((self.data / "auth.json").read_text())
        del users["users"]["david"]["account_id"]  # an old account that has no folder id yet
        (self.data / "auth.json").write_text(json.dumps(users))
        self.assertEqual(self.make()["browse_default_account"], "?")
        data, browse = self.target(())
        write_auth(data, {"david": ("davidacct001", True, 1)})
        old = make_profile(browse / "default", "old")
        old.close()
        self.restore(data, browse)
        tables = {r[0] for r in rows(browse / "default" / "browser.db", "SELECT name FROM sqlite_master")}
        self.assertNotIn("site_settings", tables, "nobody can say whose it was, so none of it is kept")

    def test_ordinary_names_with_a_tilde_number_deeper_down_are_fine_but_restore_aliases_are_refused(self):
        (self.data / "Notes").mkdir()
        (self.data / "Notes" / "notes~1.md").write_text("n")
        (self.data / "accounts" / "bea123456789" / "draft~2").mkdir()
        (self.data / "accounts" / "bea123456789" / "draft~2" / "x.md").write_text("x")
        self.make()
        backup.check_backup(self.zip)
        with zipfile.ZipFile(self.zip) as z:
            self.assertIn("Notes/notes~1.md", z.namelist())
            self.assertIn("accounts/bea123456789/draft~2/x.md", z.namelist())
        backup.check_backup(zip_with("Notes/notes~1.md", "vault/draft~2/x.md"))
        data, browse = self.target()
        self.assertTrue(self.restore(data, browse)["ok"])
        self.assertEqual((data / "Notes" / "notes~1.md").read_text(), "n")
        self.assertEqual((data / "accounts" / "bea123456789" / "draft~2" / "x.md").read_text(), "x")
        for bad in ("RESTOR~1/pending.json", "restor~1/x"):
            with self.assertRaises(backup.BackupRefused, msg=bad):
                backup.check_backup(zip_with(bad))
        with self.assertRaises(backup.BackupRefused):
            backup.check_backup(zip_with(links=[{"path": "RESTOR~1/browse-pending", "target": str(self.data), "kind": "junction"}]))


if __name__ == "__main__":
    unittest.main()
