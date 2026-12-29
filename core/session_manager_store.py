"""SQLite storage behind core/session_manager.py's facade — the durable half
of chat session persistence, plus the FTS5 index that makes cross-session
search a real query instead of a substring scan.

Why this replaced the JSON files (2026-09-22)
---------------------------------------------
The previous store wrote each session to its own file and maintained a
separate `sessions_index.json` for listing. That meant every mutation was
TWO independent writes, and `list_sessions`/`get_session`/search all gated
on membership in the index. So a crash — or any second process holding a
stale in-memory index — between the two writes produced a session whose
file existed but which nothing could reach, with no repair path. That was
not hypothetical: the dev data directory had 20 session files against 17
index entries when this was written, three real chats unreachable.

One transaction per mutation removes the failure mode structurally rather
than narrowing the window. There is no longer an index to disagree with.

Why `sessions` keeps a JSON document column
-------------------------------------------
A session dict is not a fixed schema. Fields have accreted with features
(`model_override`, `model_effort`, `context_state`, `artifact_urls`,
`compactions`, `open_mic_started_at`), several of them written by a setter
without ever appearing in create_session()'s initial record. Normalising
that into columns would mean every future field needs a migration, and any
field this module didn't know about would be silently dropped on write.

So the document is the record — but the transcript is NOT part of it.
`sessions.doc` holds the session's own fields only, and each message is its
own row carrying its own dict. get_session() reassembles the two into the
shape callers have always received, so an unknown field on either a session
or a message still round-trips untouched.

Messages were originally kept inside `sessions.doc` and that was a mistake,
caught by measurement rather than review: every append rewrote the whole
document, so a turn's storage cost grew with the length of the conversation
(66 ms per append at 800 messages, against 6 ms for the JSON store this
replaced). With the transcript out of the document, the document is a
roughly constant ~1 KB and append_message() writes one message row plus that
small document — O(1) in transcript length. Reassembling on read is O(n),
but that is inherent in returning a conversation and only paid when one is
actually needed.

Concurrency
-----------
One connection, `check_same_thread=False`, every operation under `_LOCK`.
The backend is a single process, but FastAPI runs handlers across a thread
pool and the Discord channel adapter runs its own loop in-process, so the
lock is load-bearing rather than defensive. WAL mode is set so an external
reader (a debugging shell, a future export script) can read while the app
writes.

Runs (schema v4, roadmap phase 3, 2026-10-05)
---------------------------------------------
`runs` keeps one row per model run (core/runs.py): what kind, for which chat,
agent or task, on which model, when, how it ended (a stop with whether it was
confirmed), its tool calls and tokens, and the run that started it. A saved
reply carries its `run_id`. Capped at RUNS_KEPT rows; a deleted chat takes
its runs with it.

Deliveries (schema v5, roadmap phase 4, 2026-10-06)
---------------------------------------------------
`deliveries` is the outbox for messages to a comms channel (core/outbox.py):
one row per message, sent and retried from here, so a failed send or a
restart neither loses it nor sends it twice.

Helpers (schema v6, roadmap phase 5, 2026-10-06)
------------------------------------------------
`helpers` keeps each short-lived helper a chat or task handed a job to
(core/helpers.py): its job, its connection, how it ended and what it found,
so a result outlives the turn that asked for it and a restart. A deleted chat
takes its helpers with it.

Run timelines (schema v7, roadmap phase 8, 2026-10-06)
-------------------------------------------------------
`run_events` keeps each run's steps (core/runs.py Tally): tools started and
finished, quota readings, checkpoints and how it ended, at most
runs.TIMELINE_LIMIT per run. They go when their run goes.

Usage tracking (schema v10, 2026-11-07)
---------------------------------------
`runs` gains a side call's `purpose` (a compaction, Open Mic summary, chat Summary or model Test leaves a
labelled run of its own), its error class and retries, tool-call quality, cost priced when recorded, and a
compaction's record (RUN_V10_COLUMNS). Spec: the vault note "Session Usage and Model Tracking - Hermes Study
(Build Spec)".

Nested chats (schema v11, 2026-12-02)
-------------------------------------
`sessions` mirrors each chat's `parent_id` (the chat that started it) and `root_id` (the top of its family) out
of its document (services/chat_family.py). Older chats keep null: none of them has a parent.

Token usage (schema v12, 2026-12-02)
------------------------------------
`runs` keeps `usage_status` (backfilled or unverified), `fresh_input_tokens` and `legacy_usage` (the numbers as
first recorded, kept when the check replaced or withheld them); `verified_usage_history` holds
Codex usage confirmed from its own traces (core/usage_upgrade.py, once, by a meta marker).

Recently deleted chats (2026-12-06)
-----------------------------------
Deleting a chat sets `trashed_at` (and `trashed_by`, `trash_group`: the chats that went in one act share a group) on
its row instead of removing it (core/chat_trash.py). The row, its messages, runs and search rows stay exactly as they
were, so a restore is one UPDATE and a backup carries it with the rest of the database. Every reader here skips a
trashed chat unless it says `include_trashed`; the columns are never part of the chat's document, so no whole-document
save can bring a chat back or send it to the trash.

Upgrades
--------
Before an older database is upgraded, it is copied whole with SQLite's backup
API to `sessions.db.pre-v<N>` (N = the version it was), and the log says so.
Rolling an upgrade back is putting that file back.
"""
import contextlib
import glob
import json
import logging
import os
import shutil
import sqlite3
import threading
import time
from typing import Any, Optional

from core import accounts
from core.atomic_io import read_json
from core.constants import DATA_DIR

logger = logging.getLogger(__name__)

DB_FILE: Optional[str] = None  # a test can point the store at its own file


def db_file() -> str:
    """The current account's chat database (Multi-Account group 3): every account has its own, so
    each sees only its own chats, runs and bot conversations."""
    return DB_FILE or accounts.path("sessions.db")


def _legacy_owner(path: str) -> bool:
    """Only the first admin's database (or the shared one before the move) imports the old JSON chats,
    which were all theirs: another account's new database must never pick them up."""
    if DB_FILE:
        return True
    folder = os.path.normcase(os.path.realpath(os.path.dirname(path)))
    mine = {os.path.normcase(os.path.realpath(DATA_DIR)),
            os.path.normcase(os.path.realpath(accounts.account_dir(accounts.local_account(), create=False)))}
    return folder in mine

# Legacy JSON locations, read once by migrate_from_json() and then left alone.
LEGACY_SESSIONS_DIR = os.path.join(DATA_DIR, "sessions")
LEGACY_INDEX_FILE = os.path.join(DATA_DIR, "sessions_index.json")
LEGACY_CHANNEL_FILE = os.path.join(DATA_DIR, "channel_sessions.json")
LEGACY_BACKUP_DIR = os.path.join(DATA_DIR, "sessions.pre-sqlite-backup")

SCHEMA_VERSION = 12
# Columns schema v8 added to `runs`, for upgrading an older database.
RUN_V8_COLUMNS = (("input_tokens", "INTEGER"), ("output_tokens", "INTEGER"), ("cache_write_tokens", "INTEGER"),
                  ("first_output_at", "REAL"), ("last_output_at", "REAL"))
# Columns schema v10 added to `runs` (Session Usage and Model Tracking, 2026-11-07), each null when unknown:
# purpose (a side call's label, unit 2), error_class and retries (unit 3), tool_quality (unit 3, JSON counts),
# cost_usd / cost_status / cost_source / priced_as_of (unit 4, priced when the run is recorded) and compaction
# (unit 6, JSON: trigger, method, tokens before and after).
RUN_V10_COLUMNS = (("purpose", "TEXT"), ("error_class", "TEXT"), ("retries", "INTEGER"), ("tool_quality", "TEXT"),
                   ("cost_usd", "REAL"), ("cost_status", "TEXT"), ("cost_source", "TEXT"), ("priced_as_of", "TEXT"),
                   ("compaction", "TEXT"))
RUNS_KEPT = 5000

# meta key written as the import's last step; see _legacy_import_done().
LEGACY_IMPORT_MARKER = "legacy_json_import_completed_at"

_LOCK = threading.RLock()

# The columns mirrored out of `doc` on every write. Kept in one place so
# _projection() and the CREATE TABLE below cannot drift apart.
_SESSION_COLUMNS = (
    "title", "starred", "created_at", "updated_at",
    "message_count", "model_endpoint_id", "project_id", "open_mic", "agent_id",
    "parent_id", "root_id",
)

# A nested chat's place in its family is set when the chat is made and changed only by set_family(), at row level:
# a later save of a whole document someone read earlier can never put an old link back (review N2, 2026-12-02).
# Reads take these two from the columns.
FAMILY_COLUMNS = ("parent_id", "root_id")


def _family_from_row(doc: dict, row) -> dict:
    for name in FAMILY_COLUMNS:
        if row[name] is not None or name in doc:
            doc[name] = row[name]
    return doc


_SCHEMA = """
-- Bots acceptance and queue share the transcript's transaction (schema v9).
CREATE TABLE IF NOT EXISTS bot_send_receipts (
    owner TEXT NOT NULL,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    send_id TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    result TEXT NOT NULL,
    PRIMARY KEY (owner, session_id, send_id)
);
CREATE TABLE IF NOT EXISTS bot_followups (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    owner TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    send_id TEXT NOT NULL,
    payload TEXT NOT NULL,
    state TEXT NOT NULL,
    generation TEXT,
    message_id TEXT,
    created_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bot_followups_pending ON bot_followups(bot_id, state, sequence);
CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
    id                TEXT PRIMARY KEY,
    doc               TEXT NOT NULL,
    title             TEXT,
    starred           INTEGER NOT NULL DEFAULT 0,
    created_at        REAL,
    updated_at        REAL,
    message_count     INTEGER NOT NULL DEFAULT 0,
    model_endpoint_id TEXT,
    project_id        TEXT,
    open_mic          INTEGER NOT NULL DEFAULT 0,
    agent_id          TEXT,
    parent_id         TEXT,
    root_id           TEXT,
    -- Recently deleted chats (2026-12-06): see TRASH_COLUMNS. Null on a live chat.
    trashed_at        REAL,
    trashed_by        TEXT,
    trash_group       TEXT,
    -- Archived chats (2026-12-22): see ARCHIVE_COLUMNS. Null on a chat that is not archived.
    archived_at       REAL,
    archived_by       TEXT,
    archive_group     TEXT,
    archive_waiting   TEXT,
    archive_waiting_by TEXT
);

-- list_sessions() orders starred-first then newest-updated; this is that
-- ordering, so the sidebar's query never sorts in Python.
CREATE INDEX IF NOT EXISTS idx_sessions_order
    ON sessions (starred DESC, updated_at DESC);

CREATE TABLE IF NOT EXISTS messages (
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    idx        INTEGER NOT NULL,
    role       TEXT,
    content    TEXT,
    ts         REAL,
    -- The message's own dict, for the same forward-compatibility reason the
    -- session keeps one: `status` and `archived` were added after the fact
    -- and the next field will be too. role/content/ts beside it are
    -- projections used for ordering and for feeding FTS.
    doc        TEXT,
    PRIMARY KEY (session_id, idx)
);

CREATE INDEX IF NOT EXISTS idx_messages_session ON messages (session_id);

-- Contentless-delete FTS: `content=''` would forbid the DELETE we need when
-- a session's messages are rewritten, so this is an ordinary FTS5 table with
-- session_id/role carried UNINDEXED (retrievable, not searchable) so a hit
-- can be attributed without joining back.
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5 (
    content,
    session_id UNINDEXED,
    idx        UNINDEXED,
    role       UNINDEXED,
    tokenize = 'unicode61'
);

CREATE TABLE IF NOT EXISTS channel_sessions (
    channel_key TEXT PRIMARY KEY,
    session_id  TEXT NOT NULL
);

-- One row per model run (schema v4). No foreign key to sessions: tasks and
-- agent goals have no chat, and a run outlives nothing but its chat, which
-- deletes it explicitly.
CREATE TABLE IF NOT EXISTS runs (
    id                TEXT PRIMARY KEY,
    parent_id         TEXT,
    surface           TEXT NOT NULL,
    session_id        TEXT,
    agent_id          TEXT,
    task_id           TEXT,
    endpoint_id       TEXT,
    model             TEXT,
    started_at        REAL,
    ended_at          REAL,
    outcome           TEXT NOT NULL,
    stop_confirmed    INTEGER,
    tool_calls        INTEGER NOT NULL DEFAULT 0,
    total_tokens      INTEGER,
    cache_read_tokens INTEGER,
    usage_complete    INTEGER NOT NULL DEFAULT 0,
    detail            TEXT,
    -- Schema v8 (2026-10-22): the reply's own tokens and timing, each null
    -- when the provider did not report it. input_tokens is the whole input
    -- the requests carried, cached part included (Usage.prompt_tokens).
    input_tokens       INTEGER,
    output_tokens      INTEGER,
    cache_write_tokens INTEGER,
    first_output_at    REAL,
    last_output_at     REAL,
    -- Schema v10 (2026-11-07): see RUN_V10_COLUMNS.
    purpose            TEXT,
    error_class        TEXT,
    retries            INTEGER,
    tool_quality       TEXT,
    cost_usd           REAL,
    cost_status        TEXT,
    cost_source        TEXT,
    priced_as_of       TEXT,
    compaction         TEXT,
    usage_status       TEXT,
    fresh_input_tokens INTEGER,
    legacy_usage       TEXT
);

CREATE INDEX IF NOT EXISTS idx_runs_session ON runs (session_id, started_at);
CREATE INDEX IF NOT EXISTS idx_runs_started ON runs (started_at);

CREATE TABLE IF NOT EXISTS verified_usage_history (
    endpoint_id TEXT NOT NULL,
    day TEXT NOT NULL,
    fresh_tokens INTEGER NOT NULL,
    cache_read_tokens INTEGER NOT NULL,
    PRIMARY KEY (endpoint_id, day)
);

-- The channel outbox (schema v5, core/outbox.py). `key` says what a message
-- is (which run, which channel), so the same message queued twice is one row.
CREATE TABLE IF NOT EXISTS deliveries (
    id          TEXT PRIMARY KEY,
    key         TEXT NOT NULL UNIQUE,
    channel     TEXT NOT NULL,
    text        TEXT NOT NULL,
    label       TEXT,
    status      TEXT NOT NULL,
    attempts    INTEGER NOT NULL DEFAULT 0,
    next_try_at REAL,
    last_error  TEXT,
    created_at  REAL NOT NULL,
    finished_at REAL
);

CREATE INDEX IF NOT EXISTS idx_deliveries_due ON deliveries (status, next_try_at);

-- Helpers (schema v6, core/helpers.py). `parent` is who asked: chat:<id>,
-- task:<id>, agent:<id> or detached.
CREATE TABLE IF NOT EXISTS helpers (
    id            TEXT PRIMARY KEY,
    batch_id      TEXT NOT NULL,
    parent        TEXT NOT NULL,
    parent_run_id TEXT,
    goal          TEXT NOT NULL,
    context       TEXT,
    endpoint_id   TEXT,
    model         TEXT,
    status        TEXT NOT NULL,
    result        TEXT,
    error         TEXT,
    tokens        INTEGER,
    created_at    REAL NOT NULL,
    started_at    REAL,
    ended_at      REAL
);

CREATE INDEX IF NOT EXISTS idx_helpers_batch ON helpers (batch_id);
CREATE INDEX IF NOT EXISTS idx_helpers_parent ON helpers (parent, created_at);

-- A run's timeline (schema v7, core/runs.py): kind is tool_started,
-- tool_finished, quota, checkpoint, stopped, failed or truncated.
CREATE TABLE IF NOT EXISTS run_events (
    run_id  TEXT NOT NULL,
    seq     INTEGER NOT NULL,
    at      REAL NOT NULL,
    kind    TEXT NOT NULL,
    name    TEXT,
    ok      INTEGER,
    detail  TEXT,
    seconds REAL,
    PRIMARY KEY (run_id, seq)
);

-- The steps of a run that has no row in `runs` yet (host feature rerun_guard), saved as each begins and gone once the run
-- is recorded: what is left belongs to a run that Kairos was closed or killed in.
CREATE TABLE IF NOT EXISTS live_steps (
    run_id     TEXT NOT NULL,
    seq        INTEGER NOT NULL,
    at         REAL NOT NULL,
    kind       TEXT NOT NULL,
    name       TEXT,
    detail     TEXT,
    session_id TEXT,
    task_id    TEXT,
    parent_id  TEXT,
    started_at REAL NOT NULL,
    PRIMARY KEY (run_id, seq)
);

-- A run's provider calls (2.4.0, Token and Context §1; core/runs.py attempts): one row per call whose usage the
-- provider reported, numbers only. id is run id plus the provider's response id, or plus the call's number when it
-- gave none, so a run recorded again replaces its rows. Every token count is null when not reported. Added by
-- name, not by a version number, so an older build that opens this database ignores it.
CREATE TABLE IF NOT EXISTS run_attempts (
    id                 TEXT PRIMARY KEY,
    run_id             TEXT NOT NULL,
    seq                INTEGER NOT NULL,
    response_id        TEXT,
    at                 REAL,
    model              TEXT,
    transport          TEXT,
    input_tokens       INTEGER,
    fresh_input_tokens INTEGER,
    output_tokens      INTEGER,
    cache_read_tokens  INTEGER,
    cache_write_tokens INTEGER,
    reasoning_tokens   INTEGER,
    total_tokens       INTEGER
);

CREATE INDEX IF NOT EXISTS idx_run_attempts_run ON run_attempts (run_id, seq);
"""

_conns: dict = {}  # database path -> its connection, one per account (all under _LOCK)
_conn: Optional[sqlite3.Connection] = None  # the connection _connect() last handed out
# Result of the JSON import performed by this process's first connection,
# kept so callers (and tests) can see what the boot-time migration did.
_last_migration: Optional[dict] = None


def _connect() -> sqlite3.Connection:
    global _conn
    path = db_file()
    conn = _conns.get(path)
    if conn is not None:
        _conn = conn
        return conn
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    conn = sqlite3.connect(path, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    # ON DELETE CASCADE on messages is only honoured with this pragma on, and
    # it is per-connection rather than stored in the file.
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    # Before anything below touches an older database - even the CREATE IF
    # NOT EXISTS of a newer table - keep a copy of it as it was.
    _snapshot_before_upgrade(conn, path)
    conn.executescript(_SCHEMA)
    conn.execute(
        "INSERT OR IGNORE INTO meta (key, value) VALUES ('schema_version', ?)",
        (str(SCHEMA_VERSION),),
    )
    # Since when a run's steps are kept while it runs (live_steps): what an older version was closed in left none.
    conn.execute("INSERT OR IGNORE INTO meta (key, value) VALUES ('live_steps_since', ?)", (str(time.time()),))
    conn.commit()
    # Assigned BEFORE the upgrade/migration run, so the save_session() calls
    # inside them re-enter _connect() and get this same connection instead of
    # recursing into a second one.
    _conns[path] = _conn = conn
    _upgrade_schema(conn)
    _ensure_family_columns(conn)
    _ensure_trash_columns(conn)
    _ensure_archive_columns(conn)
    _ensure_usage_columns(conn)
    _ensure_chain_columns(conn)
    if _legacy_owner(path):
        _migrate_if_needed(conn)
    _migrate_compaction_data(conn)
    _mark_channel_families(conn)
    _bring_back_used(conn)
    return conn


USAGE_UPGRADE_MARKER = "usage_upgrade_v12"


USAGE_COLUMNS = (("usage_status", "TEXT"), ("fresh_input_tokens", "INTEGER"), ("legacy_usage", "TEXT"))


def _ensure_usage_columns(conn: sqlite3.Connection) -> None:
    """Token usage's columns (schema v12) by what the runs table has, and the marker for its one-time check of older
    CLI runs, not the version number: a database another branch stamped 12 or later still gets both. The marker is
    set here, in the same step, to "1" when there is nothing to check (a new install, a new account) and "pending"
    otherwise. The check itself (core/usage_upgrade.py, reading trace files) runs after startup from the
    background migration, never inside _connect() and never holding the store lock while it reads files."""
    columns = {r["name"] for r in conn.execute("PRAGMA table_info(runs)").fetchall()}
    marker = conn.execute("SELECT value FROM meta WHERE key = ?", (USAGE_UPGRADE_MARKER,)).fetchone()
    missing = [(name, kind) for name, kind in USAGE_COLUMNS if name not in columns]
    if marker and not missing:
        return
    with _atomic(conn):
        for name, kind in missing:
            conn.execute(f"ALTER TABLE runs ADD COLUMN {name} {kind}")
        if not marker:
            pending = conn.execute("SELECT 1 FROM runs LIMIT 1").fetchone() is not None
            conn.execute("INSERT INTO meta (key, value) VALUES (?, ?)", (USAGE_UPGRADE_MARKER, "pending" if pending else "1"))


# The run's chain, trigger and transport (2.4.0, Token and Context §1), each null when unknown, as every run
# recorded before it is. By what the table has, like the usage columns, so no version bump and no upgrade copy.
CHAIN_COLUMNS = (("root_id", "TEXT"), ("trigger_kind", "TEXT"), ("transport", "TEXT"))
# Each provider call's outcome, duration and purpose (2.4.0 Token §1), null on rows recorded before them.
ATTEMPT_DETAIL_COLUMNS = (("status", "TEXT"), ("seconds", "REAL"), ("purpose", "TEXT"))


def _ensure_chain_columns(conn: sqlite3.Connection) -> None:
    columns = {r["name"] for r in conn.execute("PRAGMA table_info(runs)").fetchall()}
    missing = [(name, kind) for name, kind in CHAIN_COLUMNS if name not in columns]
    if missing:
        with _atomic(conn):
            for name, kind in missing:
                conn.execute(f"ALTER TABLE runs ADD COLUMN {name} {kind}")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_runs_root ON runs (root_id)")
    have = {r["name"] for r in conn.execute("PRAGMA table_info(run_attempts)").fetchall()}
    gaps = [(name, kind) for name, kind in ATTEMPT_DETAIL_COLUMNS if name not in have]
    if gaps:
        with _atomic(conn):
            for name, kind in gaps:
                conn.execute(f"ALTER TABLE run_attempts ADD COLUMN {name} {kind}")
    # A build older than 2.4.0 that opened this database deleted runs without knowing their attempts: those go now,
    # once per connection.
    conn.execute("DELETE FROM run_attempts WHERE run_id NOT IN (SELECT id FROM runs)")
    conn.commit()


def usage_upgrade_pending() -> bool:
    with _LOCK:
        row = _connect().execute("SELECT value FROM meta WHERE key = ?", (USAGE_UPGRADE_MARKER,)).fetchone()
        return bool(row) and row["value"] == "pending"


def usage_upgrade_snapshot() -> dict:
    from core import usage_upgrade
    with _LOCK:
        return usage_upgrade.snapshot(_connect())


def apply_usage_upgrade(plan: dict) -> bool:
    """Writes a plan made outside the lock, once: only if the check is still pending, and only to rows and readings
    that have not changed since the snapshot. Sets the marker in the same transaction."""
    from core import usage_upgrade
    with _LOCK:
        conn = _connect()
        row = conn.execute("SELECT value FROM meta WHERE key = ?", (USAGE_UPGRADE_MARKER,)).fetchone()
        if not row or row["value"] != "pending":
            return False
        with _atomic(conn):
            usage_upgrade.apply(conn, plan)
            conn.execute("UPDATE meta SET value = '1' WHERE key = ?", (USAGE_UPGRADE_MARKER,))
        return True


def _ensure_family_columns(conn: sqlite3.Connection) -> None:
    """Nested chats' columns (schema v11), by what the table has, not by the version number: a database another
    branch already stamped 11 or later (its own v11 block, review M1, 2026-12-02) still gets them. Older chats keep
    null. The index is made only once the column is there."""
    columns = {r["name"] for r in conn.execute("PRAGMA table_info(sessions)").fetchall()}
    missing = [name for name in ("parent_id", "root_id") if name not in columns]
    if missing:
        with _atomic(conn):
            for name in missing:
                conn.execute(f"ALTER TABLE sessions ADD COLUMN {name} TEXT")
        logger.info("session store: added %s to sessions (nested chats)", ", ".join(missing))
    conn.execute("CREATE INDEX IF NOT EXISTS idx_sessions_parent ON sessions (parent_id)")
    conn.commit()


TRASH_COLUMNS = (("trashed_at", "REAL"), ("trashed_by", "TEXT"), ("trash_group", "TEXT"))


def _ensure_trash_columns(conn: sqlite3.Connection) -> None:
    """Recently deleted chats' columns, by what the table has (as with the family columns, not by the version number).
    Every chat already stored keeps null: none is in the trash."""
    columns = {r["name"] for r in conn.execute("PRAGMA table_info(sessions)").fetchall()}
    missing = [(name, kind) for name, kind in TRASH_COLUMNS if name not in columns]
    if missing:
        with _atomic(conn):
            for name, kind in missing:
                conn.execute(f"ALTER TABLE sessions ADD COLUMN {name} {kind}")
        logger.info("session store: added %s to sessions (recently deleted chats)", ", ".join(n for n, _ in missing))
    conn.execute("CREATE INDEX IF NOT EXISTS idx_sessions_trashed ON sessions (trashed_at)")
    conn.commit()


ARCHIVE_COLUMNS = (("archived_at", "REAL"), ("archived_by", "TEXT"), ("archive_group", "TEXT"),
                   ("archive_waiting", "TEXT"), ("archive_waiting_by", "TEXT"))


def _ensure_archive_columns(conn: sqlite3.Connection) -> None:
    """Archived chats' columns (core/chat_archive.py), by what the table has, like the trash's. `archive_waiting` holds
    the group a chat will be archived in once its reply ends. Every chat already stored keeps null."""
    columns = {r["name"] for r in conn.execute("PRAGMA table_info(sessions)").fetchall()}
    missing = [(name, kind) for name, kind in ARCHIVE_COLUMNS if name not in columns]
    if missing:
        with _atomic(conn):
            for name, kind in missing:
                conn.execute(f"ALTER TABLE sessions ADD COLUMN {name} {kind}")
        logger.info("session store: added %s to sessions (archived chats)", ", ".join(n for n, _ in missing))
    conn.execute("CREATE INDEX IF NOT EXISTS idx_sessions_archived ON sessions (archived_at)")
    conn.commit()


def _stored_version(conn: sqlite3.Connection) -> Optional[int]:
    """The schema version an existing database was written at; None for a
    new, empty one."""
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'").fetchone():
        return None
    row = conn.execute("SELECT value FROM meta WHERE key = 'schema_version'").fetchone()
    return int(row["value"]) if row else None


def _snapshot_before_upgrade(conn: sqlite3.Connection, path: Optional[str] = None) -> Optional[str]:
    """Copy an older database whole before it is upgraded, with SQLite's
    backup API (consistent even under WAL). Kept once per version: a second
    start that finds the copy already there leaves it alone."""
    version = _stored_version(conn)
    if version is None or version >= SCHEMA_VERSION:
        return None
    target = f"{path or db_file()}.pre-v{version}"
    if os.path.exists(target):
        return target
    copy = sqlite3.connect(target)
    try:
        conn.backup(copy)
    finally:
        copy.close()
    logger.info("session store: kept a copy of the v%d database at %s before upgrading to v%d",
                version, target, SCHEMA_VERSION)
    return target


def _upgrade_schema(conn: sqlite3.Connection) -> None:
    """Bring an older database up to SCHEMA_VERSION.

    A fresh database is stamped with the current version above and skips
    this. Only a database written by an earlier build takes the work.
    """
    row = conn.execute("SELECT value FROM meta WHERE key = 'schema_version'").fetchone()
    version = int(row["value"]) if row else SCHEMA_VERSION
    if version >= SCHEMA_VERSION:
        return

    if version < 2:
        # v1 kept the transcript inside `sessions.doc` and had no per-message
        # document. Add the column, then move every transcript out into rows.
        columns = {r["name"] for r in conn.execute("PRAGMA table_info(messages)").fetchall()}
        if "doc" not in columns:
            conn.execute("ALTER TABLE messages ADD COLUMN doc TEXT")
        rows = conn.execute("SELECT id, doc FROM sessions").fetchall()
        with _atomic(conn):
            for r in rows:
                doc = json.loads(r["doc"])
                messages = doc.get("messages") or []
                conn.execute(
                    "UPDATE sessions SET doc = ?, message_count = ? WHERE id = ?",
                    (json.dumps(_document_only(doc), ensure_ascii=False), len(messages), r["id"]),
                )
                _write_messages(conn, r["id"], messages, ALL_MESSAGES)
        logger.info("session store: upgraded %d session(s) from schema v1 to v2 "
                    "(transcripts moved out of the session document)", len(rows))

    if version < 3:
        # v3 mirrors a session's agent out of its document (agent chats live
        # in the Agents tab, 2026-10-05).
        columns = {r["name"] for r in conn.execute("PRAGMA table_info(sessions)").fetchall()}
        with _atomic(conn):
            if "agent_id" not in columns:
                conn.execute("ALTER TABLE sessions ADD COLUMN agent_id TEXT")
            conn.execute("UPDATE sessions SET agent_id = json_extract(doc, '$.agent_id')")

    # v4 adds only the runs table, v5 only the deliveries table, v6 only the
    # helpers table and v7 only run_events, all created by _SCHEMA above.

    if version < 8:
        # v8 keeps each run's input, output and cache-write tokens and when
        # its first and last output arrived (David, 2026-10-22: in/out and
        # tok/s in the CLI). Older runs keep null: nothing is back-filled.
        columns = {r["name"] for r in conn.execute("PRAGMA table_info(runs)").fetchall()}
        with _atomic(conn):
            for name, kind in RUN_V8_COLUMNS:
                if name not in columns:
                    conn.execute(f"ALTER TABLE runs ADD COLUMN {name} {kind}")

    if version < 10:
        # v10 labels side calls and keeps each run's error class, retries, tool-call quality, cost and
        # compaction record (Session Usage and Model Tracking). Older runs keep null.
        columns = {r["name"] for r in conn.execute("PRAGMA table_info(runs)").fetchall()}
        with _atomic(conn):
            for name, kind in RUN_V10_COLUMNS:
                if name not in columns:
                    conn.execute(f"ALTER TABLE runs ADD COLUMN {name} {kind}")

    # v12 (token usage, on top of nested chats' v11) runs from _ensure_usage_columns(), by what the table and
    # meta hold rather than the version number.

    with _atomic(conn):
        conn.execute(
            "INSERT INTO meta (key, value) VALUES ('schema_version', ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (str(SCHEMA_VERSION),),
        )


CHANNEL_MARKER = "channel_families_marked_v1"
NOTICE_MIGRATION_MARKER = "compaction_notices_display_only_v1"
TOOL_INDEX_MIGRATION_MARKER = "search_index_tool_text_v1"
COMPACTION_NOTICE_HEAD = "**Conversation compacted**"


def is_legacy_compaction_notice(message: dict, index: int, compactions: list) -> bool:
    """A notice stored by an older build, recognised exactly as compact_session's
    caller wrote it: an assistant message whose whole text is the heading, a
    blank line and one of the chat's own checkpoint summaries, sitting at or
    after that checkpoint's boundary. Ordinary text never matches."""
    if message.get("role") != "assistant" or message.get("display_only"):
        return False
    content = message.get("content")
    if not isinstance(content, str) or not content.startswith(COMPACTION_NOTICE_HEAD):
        return False
    return any(
        content == f"{COMPACTION_NOTICE_HEAD}{chr(10)}{chr(10)}{c.get('summary')}" and index >= c.get("through_index", 0)
        for c in compactions
    )


def _migrate_compaction_data(conn: sqlite3.Connection) -> None:
    """One-time, idempotent fixes for chats written before the compaction
    changes, each guarded by its own meta marker (set last, so an interrupted
    run simply repeats; every step is safe to repeat):

    1. flag stored "Conversation compacted" notices display-only (inline, at
       connect: it reads only the messages after each chat's first checkpoint);
    2. add tool-result text to the search index of messages that have saved
       tool rounds. That one is NOT done here: on a large store it is minutes
       of work and this runs under the store lock during app startup, where it
       kept /api/health from answering. migrate_tool_text_index() does it in
       small batches from a background thread (start_background_migration);
       here it is only marked done for a store with no messages at all.
    """
    done = {r["key"] for r in conn.execute(
        "SELECT key FROM meta WHERE key IN (?, ?)", (NOTICE_MIGRATION_MARKER, TOOL_INDEX_MIGRATION_MARKER))}
    if NOTICE_MIGRATION_MARKER not in done:
        flagged = 0
        chats = conn.execute(
            "SELECT id, json_extract(doc, '$.compactions') AS c FROM sessions "
            "WHERE json_extract(doc, '$.compactions') IS NOT NULL").fetchall()
        # One commit per 200 chats: a commit per chat was over half the cost.
        for start in range(0, len(chats), 200):
            with _atomic(conn):
                for r in chats[start:start + 200]:
                    try:
                        compactions = json.loads(r["c"]) or []
                    except (TypeError, ValueError):
                        continue
                    first = min((c.get("through_index", 0) for c in compactions), default=0)
                    for m in conn.execute(
                            "SELECT idx, doc FROM messages WHERE session_id = ? AND idx >= ? AND role = 'assistant' "
                            "AND content LIKE ?", (r["id"], first, COMPACTION_NOTICE_HEAD + "%")).fetchall():
                        doc = json.loads(m["doc"])
                        if is_legacy_compaction_notice(doc, m["idx"], compactions):
                            doc["display_only"] = True
                            conn.execute("UPDATE messages SET doc = ? WHERE session_id = ? AND idx = ?",
                                         (json.dumps(doc, ensure_ascii=False), r["id"], m["idx"]))
                            flagged += 1
        with _atomic(conn):
            conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES (?, '1')", (NOTICE_MIGRATION_MARKER,))
        if flagged:
            logger.info("session store: flagged %d legacy compaction notice(s) display-only", flagged)
    if TOOL_INDEX_MIGRATION_MARKER not in done and conn.execute("SELECT 1 FROM messages LIMIT 1").fetchone() is None:
        with _atomic(conn):
            conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES (?, '1')", (TOOL_INDEX_MIGRATION_MARKER,))


TOOL_INDEX_BATCH = 200       # messages re-indexed per transaction (one lock hold)
_FTS_MAP_CHUNK = 5000        # FTS rows read per lock hold while mapping (session, idx) -> rowid
_tool_index_thread: Optional[threading.Thread] = None
_tool_index_stop = threading.Event()


def _reindex_tool_message(conn: sqlite3.Connection, sid: str, idx: int, rowids: dict, extras: dict,
                          map_end: int) -> bool:
    """Re-index one message's search text, by rowid, under the caller's lock and
    transaction. Re-reads the row first, so a message edited, replaced or
    deleted since it was chosen is judged as it is now: a row written after
    the rowid map was taken (rowid > map_end) was indexed by current code
    already and is left alone."""
    row = conn.execute("SELECT role, doc FROM messages WHERE session_id = ? AND idx = ?", (sid, idx)).fetchone()
    if row is None:
        return False
    try:
        message = json.loads(row["doc"])
    except (TypeError, ValueError):
        return False
    if not isinstance(message, dict) or not message.get("tool_rounds"):
        return False
    old = rowids.get((sid, idx))
    if old is None:
        if conn.execute("SELECT 1 FROM messages_fts WHERE rowid > ? AND session_id = ? AND idx = ?",
                        (map_end, sid, idx)).fetchone():
            return False  # indexed after the map was taken
        new_rowid = None  # no index row at all: add one
    else:
        if conn.execute("SELECT 1 FROM messages_fts WHERE rowid = ? AND session_id = ? AND idx = ?",
                        (old, sid, idx)).fetchone() is None:
            return False  # replaced since the map was taken; the replacement is current
        for r in [old, *extras.get((sid, idx), ())]:
            conn.execute("DELETE FROM messages_fts WHERE rowid = ? AND session_id = ? AND idx = ?", (r, sid, idx))
        new_rowid = old  # keep the rowid so the table does not grow a tail
    conn.execute("INSERT INTO messages_fts (rowid, content, session_id, idx, role) VALUES (?, ?, ?, ?, ?)",
                 (new_rowid, search_text(message), sid, idx, row["role"]))
    return True


def migrate_tool_text_index(stop: Optional[threading.Event] = None, batch: int = TOOL_INDEX_BATCH) -> bool:
    """Step 2 of the compaction data migration, in small batches.

    messages_fts has no index on session_id/idx (UNINDEXED columns), so a
    DELETE per message scanned the whole table each time - hours at 20k tool
    messages. This reads the FTS table once, in chunks, into a (session, idx)
    -> rowid map, then replaces rows by rowid, `batch` messages per
    transaction. The store's lock is taken per chunk or batch, so requests
    interleave. Idempotent and resumable: the marker is set only after the
    last batch; an interrupted run is simply redone. Returns True when the
    marker is set, False if stopped early (or the store was closed)."""
    stop = stop or threading.Event()
    with _LOCK:
        conn = _connect()
        path = db_file()
        if conn.execute("SELECT 1 FROM meta WHERE key = ?", (TOOL_INDEX_MIGRATION_MARKER,)).fetchone():
            return True
        sessions = [r["id"] for r in conn.execute("SELECT id FROM sessions ORDER BY id")]

    rowids: dict = {}
    extras: dict = {}
    last = 0
    while True:
        with _LOCK:
            if stop.is_set() or _conns.get(path) is not conn:
                return False
            rows = conn.execute("SELECT rowid, session_id, idx FROM messages_fts WHERE rowid > ? "
                                "ORDER BY rowid LIMIT ?", (last, _FTS_MAP_CHUNK)).fetchall()
        if not rows:
            break
        for r in rows:
            key = (r[1], r[2])
            if key in rowids:
                extras.setdefault(key, []).append(r[0])
            else:
                rowids[key] = r[0]
        last = rows[-1][0]
        stop.wait(0.001)
    map_end = last

    pending: list = []
    count = 0

    def flush(items: list) -> bool:
        nonlocal count
        with _LOCK:
            if stop.is_set() or _conns.get(path) is not conn:
                return False
            with _atomic(conn):
                count += sum(_reindex_tool_message(conn, sid, idx, rowids, extras, map_end) for sid, idx in items)
        stop.wait(0.001)
        return True

    for sid in sessions:
        with _LOCK:
            if stop.is_set() or _conns.get(path) is not conn:
                return False
            pending.extend((sid, r[0]) for r in conn.execute(
                "SELECT idx FROM messages WHERE session_id = ? AND doc LIKE '%\"tool_rounds\"%' ORDER BY idx", (sid,)))
        while len(pending) >= batch:
            if not flush(pending[:batch]):
                return False
            del pending[:batch]
        stop.wait(0.0005)
    if pending and not flush(pending):
        return False
    with _LOCK:
        if stop.is_set() or _conns.get(path) is not conn:
            return False
        with _atomic(conn):
            conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES (?, '1')", (TOOL_INDEX_MIGRATION_MARKER,))
    if count:
        logger.info("session store: re-indexed tool results of %d message(s)", count)
    return True


def _run_tool_index_migration(stop: threading.Event) -> None:
    for account_id in ([None] if DB_FILE else accounts.all_accounts()):  # a test's own file, or each account's
        if stop.is_set():
            return
        try:
            if account_id is None:
                migrate_tool_text_index(stop)
            else:
                with accounts.as_account(account_id):
                    migrate_tool_text_index(stop)
        except Exception:
            # Not fatal: the marker stays unset, so the next start tries again.
            logger.exception("session store: background tool-text re-index failed")
        try:
            from core import usage_upgrade
            if account_id is None:
                usage_upgrade.run_pending(stop)
            else:
                with accounts.as_account(account_id):
                    usage_upgrade.run_pending(stop)
        except Exception:
            # Not fatal: the marker stays "pending", so the next start tries again.
            logger.exception("session store: background check of older CLI usage failed")
        from core import app_results, context_results  # expired and orphaned saved tool results and app files (never raise)
        if account_id is None:
            context_results.sweep()
            app_results.sweep()
        else:
            with accounts.as_account(account_id):
                context_results.sweep()
                app_results.sweep()


def start_background_migration() -> Optional[threading.Thread]:
    """Start the step-2 re-index in a daemon thread, unless one is running.
    Called once by the app after startup; never from _connect(), so it cannot
    hold the store lock against startup. A store already indexed (or empty)
    finishes in one marker lookup. Stop it with stop_background_migration()."""
    global _tool_index_thread, _tool_index_stop
    with _LOCK:
        if _tool_index_thread is not None and _tool_index_thread.is_alive():
            return _tool_index_thread
        _tool_index_stop = threading.Event()
        _tool_index_thread = threading.Thread(target=_run_tool_index_migration, args=(_tool_index_stop,),
                                              name="session-store-reindex", daemon=True)
        _tool_index_thread.start()
        return _tool_index_thread


def stop_background_migration(timeout: float = 30.0) -> None:
    """Ask the re-index thread to stop and wait for it (it checks between
    batches, so this takes at most one batch). Safe when none ever started."""
    thread = _tool_index_thread
    _tool_index_stop.set()
    if thread is not None and thread is not threading.current_thread():
        thread.join(timeout)


def connection() -> sqlite3.Connection:
    with _LOCK:
        return _connect()


@contextlib.contextmanager
def _atomic(conn):
    """Savepoints compose facade writes into an acceptance transaction.

    sqlite's connection context commits even inside another context. A nested
    message append must never commit its outer send receipt prematurely.
    """
    import uuid
    name = "write_" + uuid.uuid4().hex
    conn.execute("SAVEPOINT " + name)
    try:
        yield conn
    except BaseException:
        conn.execute("ROLLBACK TO " + name)
        conn.execute("RELEASE " + name)
        raise
    else:
        conn.execute("RELEASE " + name)


@contextlib.contextmanager
def transaction():
    """The store's connection inside one transaction, under the store's lock,
    for a module that keeps its own table here (core/outbox.py)."""
    with _LOCK:
        conn = _connect()
        with _atomic(conn):
            yield conn


def _document_only(doc: dict) -> dict:
    """The session's own fields, without the transcript. What actually goes
    in the `doc` column; the messages are rows."""
    return {k: v for k, v in doc.items() if k != "messages"}


def _projection(doc: dict) -> tuple:
    """The derived column values for a session document. `message_count`
    counts real stored messages rather than trusting a caller-supplied
    number — the old index tracked this separately and was exactly the sort
    of thing that could disagree with the body it described."""
    return (
        doc.get("title"),
        1 if doc.get("starred") else 0,
        doc.get("created_at"),
        doc.get("updated_at"),
        len(doc.get("messages") or []),
        doc.get("model_endpoint_id"),
        doc.get("project_id"),
        1 if doc.get("open_mic") else 0,
        # A chat with an agent (services/agent_service.py) lives in the
        # Agents tab; the column lets the Chats list leave it out cheaply.
        doc.get("agent_id"),
        doc.get("parent_id"),
        doc.get("root_id"),
    )


# Passed as `rebuild_messages_from` to mean "this edit changed no message
# row at all", which is true of every metadata setter and of compaction (it
# sets an `archived` flag, and that flag is not part of either derived row).
MESSAGES_UNCHANGED = None

# The default: re-derive every message row. Always correct, and the value a
# caller gets by forgetting to think about it.
ALL_MESSAGES = 0


# ---------------------------------------------------------------- tool evidence

def tool_round_entries(message: dict) -> list[tuple[str, str]]:
    """(tool name, result text) for each tool call a reply made, from its saved
    `tool_rounds` (OpenAI-style messages). Evidence that lives only there is
    invisible to the reply text, so search and compaction read it from here."""
    rounds = (message.get("tool_rounds") or {}).get("messages") or []
    names: dict = {}
    entries: list[tuple[str, str]] = []
    for r in rounds:
        if not isinstance(r, dict):
            continue
        for call in r.get("tool_calls") or []:
            fn = (call or {}).get("function") or {}
            names[(call or {}).get("id")] = fn.get("name") or "tool"
        if r.get("role") == "tool":
            content = r.get("content")
            if not isinstance(content, str):
                content = json.dumps(content, ensure_ascii=False)
            entries.append((names.get(r.get("tool_call_id"), "tool"), content))
    return entries


def search_text(message: dict) -> str:
    """What the full-text index holds for a message: its text plus its tool
    results, so a fact only a tool returned can still be found."""
    content = message.get("content") or ""
    extra = chr(10).join(f"{name}: {text}" for name, text in tool_round_entries(message))
    return f"{content}{chr(10)}{extra}" if extra else content


def _write_messages(conn: sqlite3.Connection, session_id: str, messages: list,
                    start: int = ALL_MESSAGES) -> None:
    """Re-derive a session's message and FTS rows from `start` onward.

    Only rows at or after `start` are touched, because rewriting all of them
    on every append made the cost of a turn grow with the length of the
    conversation. Measured before this existed, appending one message to an
    800-message chat took 255 ms and was still climbing — worse than the
    JSON store it replaced, and worst for a channel session that appends
    forever. An append now writes one row.

    The caller says what it changed rather than this function inferring it,
    because the three shapes of edit are not distinguishable from the
    document alone: append adds a row at the end, replace_messages()
    truncates and splices, and compaction changes no indexed field. Getting
    that wrong would leave the search index quietly describing an older
    version of the transcript, so `ALL_MESSAGES` is the default and
    test_incremental_writes_match_a_full_rebuild pins the equivalence.

    Runs inside save_session()'s transaction, so the derived rows can never
    be committed describing a different document than the one beside them.
    """
    if start is MESSAGES_UNCHANGED:
        return
    messages = messages or []
    # `>= start` rather than a plain delete-all, and it is what makes a
    # shrinking transcript correct: replace_messages() can leave fewer rows
    # than were there before, and the stale tail has to go.
    conn.execute("DELETE FROM messages WHERE session_id = ? AND idx >= ?", (session_id, start))
    conn.execute("DELETE FROM messages_fts WHERE session_id = ? AND idx >= ?", (session_id, start))
    rows, fts_rows = [], []
    for i in range(start, len(messages)):
        m = messages[i]
        content = m.get("content") or ""
        rows.append((session_id, i, m.get("role"), content, m.get("ts"),
                     json.dumps(m, ensure_ascii=False)))
        # An archived message stays searchable on purpose: compaction folds
        # it out of what the model is sent, not out of the user's history,
        # and "search my past chats" should still find it.
        fts_rows.append((search_text(m), session_id, i, m.get("role")))
    if rows:
        conn.executemany(
            "INSERT INTO messages (session_id, idx, role, content, ts, doc) VALUES (?, ?, ?, ?, ?, ?)",
            rows,
        )
        conn.executemany(
            "INSERT INTO messages_fts (content, session_id, idx, role) VALUES (?, ?, ?, ?)",
            fts_rows,
        )


def _live(include_trashed: bool = False, alias: str = "") -> str:
    """The clause that leaves a chat in Recently deleted out of a query on `sessions` (appended to a WHERE)."""
    return "" if include_trashed else f" AND {alias}trashed_at IS NULL"


def save_session(doc: dict, rebuild_messages_from: Optional[int] = ALL_MESSAGES, include_trashed: bool = False) -> dict:
    """Persist a whole session document and its derived rows in one
    transaction. Every facade mutation funnels through here, which is what
    makes "the listing and the body disagree" unrepresentable.

    A chat in Recently deleted is refused (KeyError) unless `include_trashed`: only core/chat_trash.py and the removal
    of a deleted bot's chats write to one.

    `rebuild_messages_from` is the index from which message rows actually
    changed: `MESSAGES_UNCHANGED` for an edit that touched no message,
    `ALL_MESSAGES` (the default) to re-derive everything. The session
    document and its projected columns are always written in full — they are
    one row, so there is nothing to save by being clever about them.
    """
    session_id = doc["id"]
    # The transcript lives in `messages`, not in the document — see the
    # module docstring on why keeping it here made every append cost grow
    # with the length of the chat.
    payload = json.dumps(_document_only(doc), ensure_ascii=False)
    with _LOCK:
        conn = _connect()
        with _atomic(conn):  # BEGIN/COMMIT, rollback on exception
            if not include_trashed and conn.execute("SELECT 1 FROM sessions WHERE id = ? AND trashed_at IS NOT NULL",
                                                    (session_id,)).fetchone():
                raise KeyError(f"no such session: {session_id}")     # a chat in Recently deleted is never written to
            conn.execute(
                f"""INSERT INTO sessions (id, doc, {', '.join(_SESSION_COLUMNS)})
                    VALUES (?, ?, {', '.join('?' * len(_SESSION_COLUMNS))})
                    ON CONFLICT(id) DO UPDATE SET
                        doc = excluded.doc,
                        {', '.join(f'{c} = excluded.{c}' for c in _SESSION_COLUMNS if c not in FAMILY_COLUMNS)}""",
                (session_id, payload, *_projection(doc)),
            )
            _write_messages(conn, session_id, doc.get("messages") or [], rebuild_messages_from)
    return doc


def get_session(session_id: str, include_trashed: bool = False) -> Optional[dict]:
    """The full session, transcript included — the shape every caller has
    always received. Assembled from the session document plus its message
    rows, which is O(n) in the length of the conversation and paid only when
    a caller genuinely wants the conversation. A chat in Recently deleted is
    not there for any caller unless it asks for it (core/chat_trash.py only)."""
    with _LOCK:
        conn = _connect()
        row = conn.execute(f"SELECT doc, parent_id, root_id FROM sessions WHERE id = ?{_live(include_trashed)}",
                           (session_id,)).fetchone()
        if row is None:
            return None
        doc = _family_from_row(json.loads(row["doc"]), row)
        rows = conn.execute(
            "SELECT doc FROM messages WHERE session_id = ? ORDER BY idx", (session_id,)
        ).fetchall()
    doc["messages"] = [json.loads(r["doc"]) for r in rows]
    return doc


def get_session_header(session_id: str, include_trashed: bool = False) -> Optional[tuple[dict, int]]:
    """The session document WITHOUT its transcript, plus how many messages
    it has. Constant cost however long the chat is, which is what lets
    append_message() avoid loading a conversation in order to add one line
    to it."""
    with _LOCK:
        conn = _connect()
        row = conn.execute(
            f"SELECT doc, message_count, parent_id, root_id FROM sessions WHERE id = ?{_live(include_trashed)}", (session_id,)
        ).fetchone()
    if row is None:
        return None
    return _family_from_row(json.loads(row["doc"]), row), row["message_count"]


def append_message(session_id: str, index: int, message: dict, doc: dict, include_trashed: bool = False) -> None:
    """Add one message: one message row, one FTS row, and the session's own
    small document. Nothing here scales with the length of the transcript.

    `index` is the position the message takes, which the caller already knows
    from get_session_header()'s count — reading it again here would reopen
    exactly the read this method exists to avoid.
    """
    content = message.get("content") or ""
    with _LOCK:
        conn = _connect()
        with _atomic(conn):
            # First, and only on a chat that is not in Recently deleted (unless asked: a child's report to a parent that
            # was deleted meanwhile): nothing else is written to one (KeyError, as for a chat that is gone).
            changed = conn.execute(
                f"""UPDATE sessions
                      SET doc = ?, title = ?, updated_at = ?, message_count = ?
                    WHERE id = ?{_live(include_trashed)}""",
                (json.dumps(_document_only(doc), ensure_ascii=False),
                 doc.get("title"), doc.get("updated_at"), index + 1, session_id),
            ).rowcount
            if not changed:
                raise KeyError(f"no such session: {session_id}")
            conn.execute(
                "INSERT INTO messages (session_id, idx, role, content, ts, doc) VALUES (?, ?, ?, ?, ?, ?)",
                (session_id, index, message.get("role"), content, message.get("ts"),
                 json.dumps(message, ensure_ascii=False)),
            )
            conn.execute(
                "INSERT INTO messages_fts (content, session_id, idx, role) VALUES (?, ?, ?, ?)",
                (search_text(message), session_id, index, message.get("role")),
            )


def update_message_fields(session_id: str, index: int, fields: dict) -> None:
    """Merge extra fields into one stored message: one row read, one row
    written, whatever the length of the chat. For fields beside the message
    rather than the message itself (see SessionManager.record_sent_text), so
    role and content - and with them the search index - cannot change here."""
    if {"role", "content"} & set(fields):
        raise ValueError("role and content are not changed through update_message_fields")
    with _LOCK:
        conn = _connect()
        with _atomic(conn):
            row = conn.execute("SELECT m.doc FROM messages m JOIN sessions s ON s.id = m.session_id "
                               "WHERE m.session_id = ? AND m.idx = ? AND s.trashed_at IS NULL",
                               (session_id, index)).fetchone()
            if row is None:
                raise KeyError(f"no message {index} in session {session_id}")
            message = {**json.loads(row["doc"]), **fields}
            conn.execute("UPDATE messages SET doc = ? WHERE session_id = ? AND idx = ?",
                         (json.dumps(message, ensure_ascii=False), session_id, index))


def get_message(session_id: str, index: int) -> Optional[dict]:
    """One stored message by its row index, without loading the transcript."""
    with _LOCK:
        row = _connect().execute(
            "SELECT m.doc FROM messages m JOIN sessions s ON s.id = m.session_id "
            "WHERE m.session_id = ? AND m.idx = ? AND s.trashed_at IS NULL", (session_id, index)).fetchone()
    return json.loads(row["doc"]) if row else None


def reply_for_run(session_id: str, run_id: str, scan: int = 400) -> Optional[tuple[int, dict]]:
    """The saved assistant reply a run wrote, with its row index, looked for among the chat's last `scan` rows only
    (2.4.0 Chat §1, gap fill for an earlier turn). None when it is not there."""
    if not run_id:
        return None
    with _LOCK:
        rows = _connect().execute(
            "SELECT m.idx, m.doc FROM messages m JOIN sessions s ON s.id = m.session_id "
            "WHERE m.session_id = ? AND s.trashed_at IS NULL AND m.doc LIKE ? ORDER BY m.idx DESC LIMIT ?",
            (session_id, f"%{run_id}%", scan)).fetchall()
    for row in rows:
        message = json.loads(row["doc"])
        if message.get("role") == "assistant" and message.get("run_id") == run_id:
            return row["idx"], message
    return None


def reply_containing(session_id: str, words: str) -> Optional[dict]:
    """The newest assistant reply of a chat whose stored row holds `words` (an id, never the person's text)."""
    found = reply_row_containing(session_id, words)
    return found[1] if found else None


def reply_row_containing(session_id: str, words: str) -> Optional[tuple[int, dict]]:
    """The same with its row index, for update_message_fields."""
    with _LOCK:
        row = _connect().execute(
            "SELECT m.idx, m.doc FROM messages m JOIN sessions s ON s.id = m.session_id WHERE m.session_id = ? AND s.trashed_at IS NULL "
            "AND m.role = 'assistant' AND instr(m.doc, ?) > 0 ORDER BY m.idx DESC LIMIT 1", (session_id, words)).fetchone()
    return (row["idx"], json.loads(row["doc"])) if row else None


def update_document(session_id: str, mutate, include_trashed: bool = False) -> Optional[dict]:
    """Change the session document alone (never its message rows) under one
    savepoint: for metadata edits that must stay cheap and compose with a
    surrounding transaction. `mutate` receives the document without its
    transcript and edits it in place. Returns None for an unknown session."""
    with _LOCK:
        conn = _connect()
        with _atomic(conn):
            row = conn.execute(f"SELECT doc FROM sessions WHERE id = ?{_live(include_trashed)}", (session_id,)).fetchone()
            if row is None:
                return None
            doc = json.loads(row["doc"])
            mutate(doc)
            conn.execute("UPDATE sessions SET doc = ?, title = ?, updated_at = ? WHERE id = ?",
                         (json.dumps(_document_only(doc), ensure_ascii=False),
                          doc.get("title"), doc.get("updated_at"), session_id))
            return doc


def session_exists(session_id: str, include_trashed: bool = False) -> bool:
    with _LOCK:
        conn = _connect()
        row = conn.execute(f"SELECT 1 FROM sessions WHERE id = ?{_live(include_trashed)}", (session_id,)).fetchone()
    return row is not None


def _thread_json(value) -> Optional[dict]:
    """json_extract hands an object back as JSON text; anything else is no thread."""
    if not isinstance(value, str):
        return None
    try:
        parsed = json.loads(value)
    except ValueError:
        return None
    return parsed if isinstance(parsed, dict) else None


def chat_marks() -> list[dict]:
    """Every chat that is not in Recently deleted, with what tells whether it changed (updated_at, message_count) and who
    may open it. No message is read (services/finished_videos.py)."""
    with _LOCK:
        rows = _connect().execute(
            "SELECT id, title, agent_id, created_at, updated_at, message_count, json_extract(doc, '$.owner_user') AS owner_user, "
            "json_extract(doc, '$.forge') IS NOT NULL AS forge FROM sessions WHERE trashed_at IS NULL").fetchall()
    return [dict(row) for row in rows]


def replies_containing(session_ids: list[str], text: str) -> list[dict]:
    """The saved answers in these chats that contain `text`, oldest first in each: {session_id, idx, ts, content}."""
    if not session_ids:
        return []
    with _LOCK:
        rows = _connect().execute(
            f"SELECT session_id, idx, ts, content FROM messages WHERE session_id IN ({', '.join('?' * len(session_ids))}) "
            "AND role = 'assistant' AND instr(content, ?) ORDER BY session_id, idx", (*session_ids, text)).fetchall()
    return [dict(row) for row in rows]


def agent_session_ids(agent_id: str, include_trashed: bool = True) -> list[str]:
    """Every chat of one agent, those in Recently deleted too by default: what changes with the agent (it is deleted,
    its approval level is reset) must reach a chat that is restored later."""
    with _LOCK:
        rows = _connect().execute(f"SELECT id FROM sessions WHERE agent_id = ?{_live(include_trashed)}",
                                  (agent_id,)).fetchall()
    return [r["id"] for r in rows]


def attached_session_ids(agent_id: str, include_trashed: bool = False) -> list[str]:
    """The ordinary chats a bot answers in (core/chat_bot.py), newest first."""
    with _LOCK:
        rows = _connect().execute("SELECT id FROM sessions WHERE agent_id IS NULL AND json_extract(doc, '$.attached_agent_id') = ?"
                                  f"{_live(include_trashed)} ORDER BY updated_at DESC", (agent_id,)).fetchall()
    return [r["id"] for r in rows]


def pending_attach_ids(agent_id: str) -> list[str]:
    """Chats waiting for a reply to end before this bot joins them."""
    with _LOCK:
        rows = _connect().execute("SELECT id FROM sessions WHERE json_extract(doc, '$.attached_pending.agent_id') = ?",
                                  (agent_id,)).fetchall()
    return [r["id"] for r in rows]


def attach_waiting_ids() -> list[str]:
    """Chats with a change of who answers, or a message for a busy bot, still waiting (after a restart)."""
    with _LOCK:
        rows = _connect().execute("SELECT id FROM sessions WHERE trashed_at IS NULL AND (json_type(doc, '$.attached_pending') "
                                  "IS NOT NULL OR json_type(doc, '$.attached_wait') IS NOT NULL)").fetchall()
    return [r["id"] for r in rows]


def run_of_trashed_chat(run_id: str) -> bool:
    """Whether a run belongs to a chat in Recently deleted (its steps are the chat's own and stay out of sight)."""
    with _LOCK:
        # The run's own chat, or for a run with none (a helper's) the nearest chat above it, and no further: work done
        # in a chat that is still there is that chat's, whoever asked for it.
        return _connect().execute(
            "WITH RECURSIVE up(id, parent_id, session_id) AS (SELECT id, parent_id, session_id FROM runs WHERE id = ? "
            "UNION SELECT r.id, r.parent_id, r.session_id FROM runs r JOIN up ON r.id = up.parent_id "
            "WHERE up.session_id IS NULL) "
            "SELECT 1 FROM up JOIN sessions s ON s.id = up.session_id WHERE s.trashed_at IS NOT NULL LIMIT 1",
            (run_id,)).fetchone() is not None


def first_user_messages(session_ids) -> dict:
    """{session id: its first user message's text} for these chats, in one read (Kip's chat search, 2.3.2). Text
    only: a message whose content is not a string (attachment blocks) gives ''. Never filters by owner: the caller
    has already chosen ids the person owns."""
    ids = [str(i) for i in session_ids or [] if i]
    if not ids:
        return {}
    found = {}
    with _LOCK:
        conn = _connect()
        for start in range(0, len(ids), 500):
            chunk = ids[start:start + 500]
            rows = conn.execute(
                f"""SELECT m.session_id AS id, m.content AS first FROM messages AS m
                     WHERE m.session_id IN ({",".join("?" * len(chunk))}) AND m.role = 'user'
                       AND m.idx = (SELECT MIN(f.idx) FROM messages AS f
                                     WHERE f.session_id = m.session_id AND f.role = 'user')""", chunk).fetchall()
            found.update({r["id"]: r["first"] if isinstance(r["first"], str) else "" for r in rows})
    return found


def list_sessions(agent_id: Optional[str] = None, include_agents: bool = False,
                  owner_user: Optional[str] = None, archived: Optional[bool] = False) -> list[dict]:
    """Sidebar metadata only — never message bodies. Field set matches what
    the old `sessions_index.json` carried, because static/js reads these keys
    by name. Chats with agents are left out unless asked for: agent_id lists
    one agent's chats, include_agents lists every chat. Archived chats (core/chat_archive.py) are left out unless asked
    for: archived=True lists only those, archived=None lists both. With archiving switched off there is no page to find them
    on, so they are listed like any chat."""
    if archived is False:
        from core import host_features
        if not host_features.enabled("chat_archive"):
            archived = None
    where, params = ("WHERE trashed_at IS NULL AND agent_id = ?", (agent_id,)) if agent_id else \
        ("WHERE trashed_at IS NULL", ()) if include_agents else ("WHERE trashed_at IS NULL AND agent_id IS NULL", ())
    if archived is not None:
        where += f" AND archived_at IS {'NOT ' if archived else ''}NULL"
    if owner_user is not None:  # a member's list: only the chats they own
        where += " AND json_extract(doc, '$.owner_user') = ?"
        params += (owner_user,)
    with _LOCK:
        conn = _connect()
        rows = conn.execute(
            f"""SELECT id, title, starred, created_at, updated_at, message_count,
                       model_endpoint_id, project_id, open_mic, agent_id, parent_id, root_id,
                       archived_at, archive_waiting,
                       json_extract(doc, '$.forge') AS forge,
                       json_extract(doc, '$.launch_dir') AS launch_dir,
                       json_extract(doc, '$.attached_agent_id') AS attached_agent_id,
                       json_extract(doc, '$.thread') AS thread
                FROM sessions {where}
                ORDER BY starred DESC, updated_at DESC""", params
        ).fetchall()
    from core import chat_bot
    bots = any(r["attached_agent_id"] for r in rows) and chat_bot.enabled()
    return [
        {
            "id": r["id"],
            "title": r["title"],
            "starred": bool(r["starred"]),
            "created_at": r["created_at"],
            "updated_at": r["updated_at"],
            "message_count": r["message_count"],
            "model_endpoint_id": r["model_endpoint_id"],
            "project_id": r["project_id"],
            "open_mic": bool(r["open_mic"]),
            "agent_id": r["agent_id"],
            # The bot that answers in this ordinary chat (core/chat_bot.py); null when Kairos does.
            "attached_agent_id": r["attached_agent_id"] if bots else None,
            # A nested chat's parent and family root (services/chat_family.py); null on a top-level chat.
            "parent_id": r["parent_id"],
            "root_id": r["root_id"],
            # When it was archived (null: not), and whether it archives once its reply ends (core/chat_archive.py).
            "archived_at": r["archived_at"],
            "archive_waiting": bool(r["archive_waiting"]),
            "is_forge": bool(r["forge"]),
            "launch_dir": r["launch_dir"],
            # A bot's conversation-list record (services/bot_threads.py); null on a chat that has none.
            "thread": _thread_json(r["thread"]),
        }
        for r in rows
    ]


def family_rows(root_id: str) -> list[dict]:
    """Every chat of one family (the root and all it started), without message bodies: id, title, parent, root,
    owner, when it changed and how many messages it has. Oldest first, so a parent precedes its children."""
    with _LOCK:
        rows = _connect().execute(
            """SELECT id, title, parent_id, root_id, created_at, updated_at, message_count,
                      json_extract(doc, '$.owner_user') AS owner_user
                 FROM sessions WHERE (id = ? OR root_id = ?) AND trashed_at IS NULL
                 ORDER BY created_at, id""", (root_id, root_id)).fetchall()
    return [dict(r) for r in rows]


def children_of(session_id: str, include_trashed: bool = False) -> list[str]:
    """The chats this chat started directly, oldest first. Those in Recently deleted are not its children until
    they are restored (core/chat_trash.py asks for them with include_trashed)."""
    with _LOCK:
        rows = _connect().execute(f"SELECT id FROM sessions WHERE parent_id = ?{_live(include_trashed)} "
                                  "ORDER BY created_at, id", (session_id,)).fetchall()
    return [r["id"] for r in rows]


def set_family(session_id: str, parent_id: Optional[str], root_id: Optional[str]) -> None:
    """Move a chat within (or out of) a family: its document and both mirrored columns in one statement."""
    with _LOCK:
        conn = _connect()
        with _atomic(conn):
            row = conn.execute("SELECT doc FROM sessions WHERE id = ?", (session_id,)).fetchone()
            if row is None:
                return
            doc = json.loads(row["doc"])
            _mark_leaving(conn, doc, root_id)
            doc["parent_id"], doc["root_id"] = parent_id, root_id
            conn.execute("UPDATE sessions SET doc = ?, parent_id = ?, root_id = ? WHERE id = ?",
                         (json.dumps(doc, ensure_ascii=False), parent_id, root_id, session_id))


def session_count() -> int:
    with _LOCK:
        conn = _connect()
        return conn.execute("SELECT COUNT(*) AS n FROM sessions WHERE trashed_at IS NULL").fetchone()["n"]


def _delete_rows(conn: sqlite3.Connection, session_id: str) -> None:
    """Everything the store holds for one chat, inside the caller's transaction."""
    conn.execute("DELETE FROM messages_fts WHERE session_id = ?", (session_id,))
    conn.execute("DELETE FROM sessions WHERE id = ?", (session_id,))
    conn.execute("DELETE FROM live_steps WHERE session_id = ?", (session_id,))
    conn.execute("DELETE FROM run_events WHERE run_id IN (SELECT id FROM runs WHERE session_id = ?)",
                 (session_id,))
    conn.execute("DELETE FROM run_attempts WHERE run_id IN (SELECT id FROM runs WHERE session_id = ?)",
                 (session_id,))
    conn.execute("DELETE FROM runs WHERE session_id = ?", (session_id,))
    conn.execute("DELETE FROM helpers WHERE parent = ?", (f"chat:{session_id}",))
    # messages goes via ON DELETE CASCADE; channel mappings are left
    # to resolve themselves the way they always did — see
    # get_channel_session_id(), which treats a mapping to a missing
    # session as absent rather than erroring.


def delete_session(session_id: str) -> None:
    """Removes a chat for good, live or in Recently deleted."""
    with _LOCK:
        conn = _connect()
        with _atomic(conn):
            _delete_rows(conn, session_id)


# ------------------------------------------------------------------ archived

def archive_sessions(session_ids: list[str], now: float, by: str, group: str) -> list[str]:
    """Archive these chats in one transaction, sharing `group`. One already archived, trashed or gone is left as it is.
    Returns the ids archived now. Nothing but the row's own archive columns changes."""
    with _LOCK:
        conn = _connect()
        with _atomic(conn):
            return [i for i in dict.fromkeys(session_ids) if conn.execute(
                "UPDATE sessions SET archived_at = ?, archived_by = ?, archive_group = ?, archive_waiting = NULL, "
                "archive_waiting_by = NULL WHERE id = ? AND archived_at IS NULL AND trashed_at IS NULL",
                (now, str(by or "")[:80], group, i)).rowcount]


def unarchive_sessions(session_ids: list[str]) -> list[str]:
    """Bring archived chats back, in one transaction. Returns the ids that were archived."""
    with _LOCK:
        conn = _connect()
        with _atomic(conn):
            return [i for i in dict.fromkeys(session_ids) if conn.execute(
                "UPDATE sessions SET archived_at = NULL, archived_by = NULL, archive_group = NULL "
                "WHERE id = ? AND archived_at IS NOT NULL AND trashed_at IS NULL", (i,)).rowcount]


def _bring_back_used(conn: sqlite3.Connection) -> None:
    """At each start: an archived chat the person wrote in afterwards comes back. Here their message does that at once
    (core/chat_archive.py person_wrote), but a Kairos from before archiving shows those chats as ordinary ones and never
    takes the mark off, so what they wrote there would be hidden. Messages Kairos wrote for itself do not count."""
    try:
        with _atomic(conn):
            conn.execute("""UPDATE sessions SET archived_at = NULL, archived_by = NULL, archive_group = NULL
                WHERE archived_at IS NOT NULL AND trashed_at IS NULL AND EXISTS (SELECT 1 FROM messages m
                    WHERE m.session_id = sessions.id AND m.role = 'user' AND m.ts > sessions.archived_at AND NOT CASE
                        WHEN json_valid(m.doc) THEN COALESCE(json_extract(m.doc, '$.from_parent'), json_extract(m.doc, '$.child_report'),
                            json_extract(m.doc, '$.from_kip')) IS NOT NULL ELSE 0 END)""")
    except sqlite3.Error:
        logger.exception("session store: archived chats written in since could not be brought back; tried again at the next start")


def set_archive_waiting(session_ids: list[str], group: Optional[str], by: str = "") -> list[str]:
    """Mark live chats to be archived in `group` once their replies end, or (None) take the mark off."""
    with _LOCK:
        conn = _connect()
        with _atomic(conn):
            return [i for i in dict.fromkeys(session_ids) if conn.execute(
                "UPDATE sessions SET archive_waiting = ?, archive_waiting_by = ? WHERE id = ? AND trashed_at IS NULL "
                "AND archived_at IS NULL" + (" AND archive_waiting IS NOT NULL" if group is None else ""),
                (group, str(by or "")[:80] if group else None, i)).rowcount]


def archive_rows(session_ids: Optional[list[str]] = None, group: Optional[str] = None,
                 waiting: bool = False) -> list[dict]:
    """The archive columns of chats not in the trash, without message bodies: those named, those of one group (archived
    or waiting), those waiting, or with no argument every archived chat, newest first."""
    where, params = "archived_at IS NOT NULL", []
    if session_ids is not None:
        where, params = f"id IN ({','.join('?' * len(session_ids))})", list(session_ids)
    elif group is not None:
        where, params = "(archive_group = ? OR archive_waiting = ?)", [group, group]
    elif waiting:
        where = "archive_waiting IS NOT NULL"
    with _LOCK:
        rows = _connect().execute(
            f"""SELECT id, title, starred, created_at, updated_at, message_count, project_id, agent_id, parent_id, root_id,
                       archived_at, archived_by, archive_group, archive_waiting, archive_waiting_by,
                       json_extract(doc, '$.attached_agent_id') AS attached_agent_id,
                       model_endpoint_id, json_extract(doc, '$.owner_user') AS owner_user, json_extract(doc, '$.forge') AS forge
                  FROM sessions WHERE {where} AND trashed_at IS NULL
                 ORDER BY archived_at DESC, updated_at DESC, id""", params).fetchall()
    return [{**dict(r), "forge": bool(r["forge"]), "starred": bool(r["starred"])} for r in rows]


# ---------------------------------------------------------- Recently deleted

def trash_sessions(session_ids: list[str], now: float, by: str, group: str) -> list[str]:
    """Move live chats to Recently deleted, all or none, in one transaction: the chats that went together share
    `group`. The first id must be live (KeyError, nothing changed, otherwise); others already trashed are left as they
    are. Returns the ids that are now trashed."""
    done = []
    with _LOCK:
        conn = _connect()
        with _atomic(conn):
            for session_id in dict.fromkeys(session_ids):
                changed = conn.execute(
                    "UPDATE sessions SET trashed_at = ?, trashed_by = ?, trash_group = ?, archive_waiting = NULL "
                    "WHERE id = ? AND trashed_at IS NULL", (now, str(by or "")[:80], group, session_id)).rowcount
                if changed:
                    done.append(session_id)
                elif not done:
                    # The first is the chat being deleted: if it is gone (trashed or removed meanwhile) nothing goes,
                    # so the chats below it are never trashed without it.
                    raise KeyError(f"no such session: {session_id}")
    return done


def trash_info(session_id: str) -> Optional[dict]:
    """When, by whom and with which group a chat was trashed; None for a live or missing chat."""
    with _LOCK:
        row = _connect().execute("SELECT trashed_at, trashed_by, trash_group FROM sessions "
                                 "WHERE id = ? AND trashed_at IS NOT NULL", (session_id,)).fetchone()
    return dict(row) if row else None


def list_trashed() -> list[dict]:
    """Every chat in Recently deleted, newest first, without message bodies."""
    with _LOCK:
        rows = _connect().execute(
            """SELECT id, title, created_at, updated_at, message_count, agent_id, parent_id, root_id,
                      trashed_at, trashed_by, trash_group,
                      json_extract(doc, '$.owner_user') AS owner_user,
                      json_extract(doc, '$.forge') AS forge
                 FROM sessions WHERE trashed_at IS NOT NULL ORDER BY trashed_at DESC, id""").fetchall()
    return [{**dict(r), "forge": bool(r["forge"])} for r in rows]


def expired_trashed(cutoff: float) -> list[str]:
    """Chats trashed at or before `cutoff`."""
    with _LOCK:
        rows = _connect().execute("SELECT id FROM sessions WHERE trashed_at IS NOT NULL AND trashed_at <= ? "
                                  "ORDER BY trashed_at, id", (cutoff,)).fetchall()
    return [r["id"] for r in rows]


def restore_sessions(session_ids: list[str], top: Optional[str] = None, detach: bool = False,
                     root: Optional[str] = None, below: Optional[list[str]] = None,
                     below_root: Optional[str] = None) -> list[str]:
    """Bring chats back from Recently deleted, all or none, in one transaction. `top` is the chat being restored: with
    `detach` it comes back as a top-level chat (its parent is gone or in the trash); otherwise it keeps its parent and
    takes `root` as its family root. Every chat in `below` (the ones under it, trashed or live) takes `below_root` as
    theirs. The document and both mirrored columns change together, as set_family() does, so a family never keeps a
    root that no longer fits. Returns the ids that were trashed and are live again."""
    back = []
    with _LOCK:
        conn = _connect()
        with _atomic(conn):
            for session_id in dict.fromkeys(session_ids):
                changed = conn.execute(
                    "UPDATE sessions SET trashed_at = NULL, trashed_by = NULL, trash_group = NULL "
                    "WHERE id = ? AND trashed_at IS NOT NULL", (session_id,)).rowcount
                if changed:
                    back.append(session_id)
            moves = ([(top, detach, None if detach else root)] if top else []) + [(under, False, below_root) for under in below or []]
            for session_id, to_top_level, root_id in moves:
                row = conn.execute("SELECT doc, parent_id FROM sessions WHERE id = ?", (session_id,)).fetchone()
                if row is None:
                    continue
                doc = json.loads(row["doc"])
                parent = None if to_top_level else row["parent_id"]
                _mark_leaving(conn, doc, root_id)
                doc["parent_id"], doc["root_id"] = parent, root_id
                conn.execute("UPDATE sessions SET doc = ?, parent_id = ?, root_id = ? WHERE id = ?",
                             (json.dumps(doc, ensure_ascii=False), parent, root_id, session_id))
    return back


def purge_trashed(session_id: str, cutoff: Optional[float] = None) -> bool:
    """Remove a chat for good only while it is in Recently deleted (and, with `cutoff`, trashed at or before it), the
    check and the removal in one transaction: a chat restored a moment before is never removed. True when it went."""
    with _LOCK:
        conn = _connect()
        with _atomic(conn):
            row = conn.execute("SELECT trashed_at FROM sessions WHERE id = ? AND trashed_at IS NOT NULL",
                               (session_id,)).fetchone()
            if row is None or (cutoff is not None and row["trashed_at"] > cutoff):
                return False
            _delete_rows(conn, session_id)
    return True


def delete_all_sessions() -> None:
    """Backs the admin "wipe chats" action."""
    with _LOCK:
        conn = _connect()
        from core import chat_tasks
        for row in conn.execute('SELECT id FROM sessions').fetchall():
            chat_tasks.forget(row['id'])
        with _atomic(conn):
            conn.execute("DELETE FROM messages_fts")
            conn.execute("DELETE FROM messages")
            conn.execute("DELETE FROM sessions")
            conn.execute("DELETE FROM channel_sessions")
            conn.execute("DELETE FROM live_steps WHERE session_id IS NOT NULL")
            conn.execute("DELETE FROM run_events WHERE run_id IN (SELECT id FROM runs WHERE session_id IS NOT NULL)")
            conn.execute("DELETE FROM run_attempts WHERE run_id IN (SELECT id FROM runs WHERE session_id IS NOT NULL)")
            conn.execute("DELETE FROM runs WHERE session_id IS NOT NULL")
            conn.execute("DELETE FROM helpers WHERE parent LIKE 'chat:%'")


# -------------------------------------------------------------------- runs

_RUN_COLUMNS = ("id", "parent_id", "surface", "session_id", "agent_id", "task_id", "endpoint_id", "model",
                "started_at", "ended_at", "outcome", "stop_confirmed", "tool_calls", "total_tokens",
                "cache_read_tokens", "usage_complete", "detail", "input_tokens", "output_tokens",
                "cache_write_tokens", "first_output_at", "last_output_at", "usage_status", "fresh_input_tokens", *(name for name, _ in RUN_V10_COLUMNS),
                *(name for name, _ in CHAIN_COLUMNS))
_ATTEMPT_COLUMNS = ("id", "run_id", "seq", "response_id", "at", "model", "transport", "input_tokens",
                    "fresh_input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "reasoning_tokens",
                    "total_tokens", *(name for name, _ in ATTEMPT_DETAIL_COLUMNS))


def write_attempt(attempt: dict) -> None:
    """One provider call's row, saved as it happens (2.4.0 Token §1, attempt_rows_live). The same id replaces it, so
    the run's final record (record_run) rewrites it rather than adding a second."""
    with _LOCK:
        conn = _connect()
        with _atomic(conn):
            conn.execute(f"INSERT OR REPLACE INTO run_attempts ({', '.join(_ATTEMPT_COLUMNS)}) "
                         f"VALUES ({', '.join('?' for _ in _ATTEMPT_COLUMNS)})",
                         tuple(attempt.get(c) for c in _ATTEMPT_COLUMNS))


LIVE_STEPS_DAYS = 7


def write_live_step(run: dict, seq: int, step: dict) -> None:
    """One step of a run still going (host feature rerun_guard). `run`: id, session_id, task_id, parent_id, started_at."""
    with _LOCK:
        conn = _connect()
        with _atomic(conn):
            conn.execute("DELETE FROM live_steps WHERE at < ?", (step["at"] - LIVE_STEPS_DAYS * 86400,))
            conn.execute("INSERT OR REPLACE INTO live_steps (run_id, seq, at, kind, name, detail, session_id, task_id, parent_id, started_at) "
                         "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                         (run["id"], seq, step["at"], step["kind"], step.get("name"), step.get("detail") or "", run.get("session_id"),
                          run.get("task_id"), run.get("parent_id"), run["started_at"]))


def steps_kept_since() -> float:
    """A run that began before this and has no steps here may have had some: an older version ran it, or they were too old to keep."""
    oldest = time.time() - LIVE_STEPS_DAYS * 86400
    with _LOCK:
        row = _connect().execute("SELECT value FROM meta WHERE key = 'live_steps_since'").fetchone()
        return max(oldest, float(row["value"])) if row else time.time()


def live_steps(run_id: str) -> list[dict]:
    with _LOCK:
        return [{**dict(r), "ok": None, "seconds": None} for r in _connect().execute(
            "SELECT at, kind, name, detail FROM live_steps WHERE run_id = ? ORDER BY seq", (run_id,))]


def live_runs(*, session_id: Optional[str] = None, task_id: Optional[str] = None, parent_id: Optional[str] = None) -> list[dict]:
    """The runs with steps and no record, newest first, by exactly one of chat, task or parent."""
    column, value = next((c, v) for c, v in (("session_id", session_id), ("task_id", task_id), ("parent_id", parent_id)) if v)
    with _LOCK:
        return [dict(r) for r in _connect().execute(
            f"SELECT run_id AS id, session_id, task_id, parent_id, started_at FROM live_steps WHERE {column} = ? "
            "GROUP BY run_id ORDER BY started_at DESC", (value,))]


def record_run(run: dict, timeline: Optional[list] = None, attempts: Optional[list] = None) -> None:
    """Save one finished run (core/runs.py record), its timeline and its provider calls, keeping
    the newest RUNS_KEPT runs; an older run's timeline and calls go with it. Recording a run again
    replaces both, so a replay never adds a second set."""
    with _LOCK:
        conn = _connect()
        with _atomic(conn):
            conn.execute(f"INSERT OR REPLACE INTO runs ({', '.join(_RUN_COLUMNS)}) "
                         f"VALUES ({', '.join('?' for _ in _RUN_COLUMNS)})",
                         tuple(run.get(c) for c in _RUN_COLUMNS))
            conn.execute("DELETE FROM live_steps WHERE run_id = ?", (run["id"],))
            conn.execute("DELETE FROM run_events WHERE run_id = ?", (run["id"],))
            conn.executemany("INSERT INTO run_events (run_id, seq, at, kind, name, ok, detail, seconds) "
                             "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                             [(run["id"], n, e["at"], e["kind"], e.get("name"),
                               None if e.get("ok") is None else int(bool(e["ok"])), e.get("detail") or "",
                               e.get("seconds")) for n, e in enumerate(timeline or [])])
            conn.execute("DELETE FROM run_attempts WHERE run_id = ?", (run["id"],))
            conn.executemany(f"INSERT OR REPLACE INTO run_attempts ({', '.join(_ATTEMPT_COLUMNS)}) "
                             f"VALUES ({', '.join('?' for _ in _ATTEMPT_COLUMNS)})",
                             [tuple({**a, "run_id": run["id"]}.get(c) for c in _ATTEMPT_COLUMNS)
                              for a in attempts or []])
            old = [r["id"] for r in conn.execute("SELECT id FROM runs ORDER BY started_at DESC LIMIT -1 OFFSET ?",
                                                 (RUNS_KEPT,))]
            if old:
                marks = ", ".join("?" for _ in old)
                conn.execute(f"DELETE FROM run_events WHERE run_id IN ({marks})", old)
                conn.execute(f"DELETE FROM run_attempts WHERE run_id IN ({marks})", old)
                conn.execute(f"DELETE FROM runs WHERE id IN ({marks})", old)


def session_docs(include_trashed: bool = False) -> list[dict]:
    """Every chat document of this account, read under the lock and parsed after it. A chat in Recently deleted is
    left out unless asked for: the saved tool results it still owns must be kept (core/context_results.py)."""
    with _LOCK:
        raw = [row[0] for row in _connect().execute(
            "SELECT doc FROM sessions" + ("" if include_trashed else " WHERE trashed_at IS NULL"))]
    docs = []
    for text in raw:
        try:
            docs.append(json.loads(text))
        except ValueError:
            continue
    return docs


def backfilled_usage() -> list[dict]:
    with _LOCK:
        return [dict(row) for row in _connect().execute("SELECT * FROM verified_usage_history")]


def unverified_endpoints() -> set[str]:
    """Connections whose older runs the v12 check could not verify: Codex ones, including deleted connections."""
    with _LOCK:
        return {row[0] for row in _connect().execute(
            "SELECT DISTINCT endpoint_id FROM runs WHERE usage_status = 'unverified' AND endpoint_id IS NOT NULL")}


def run_events(run_id: str) -> list[dict]:
    with _LOCK:
        rows = _connect().execute("SELECT at, kind, name, ok, detail, seconds FROM run_events WHERE run_id = ? "
                                  "ORDER BY seq", (run_id,)).fetchall()
    return [{**dict(r), "ok": None if r["ok"] is None else bool(r["ok"])} for r in rows]


def run_attempts(run_id: str) -> list[dict]:
    """A run's provider calls in order (2.4.0). Empty for a run recorded before 2.4.0, or one whose provider
    reported no usage: read with the run's usage_complete, never as "no calls"."""
    with _LOCK:
        rows = _connect().execute(f"SELECT {', '.join(c for c in _ATTEMPT_COLUMNS if c != 'run_id')} "
                                  "FROM run_attempts WHERE run_id = ? ORDER BY seq", (run_id,)).fetchall()
    return [dict(r) for r in rows]


# A run of a chat in Recently deleted is not listed or opened (its tool inputs and results are the chat's own). It still
# counts in runs_since: what the model cost was spent whether or not the chat is kept.
_NOT_TRASHED_RUN = "(session_id IS NULL OR session_id NOT IN (SELECT id FROM sessions WHERE trashed_at IS NOT NULL))"


def find_runs(session_id: Optional[str] = None, task_id: Optional[str] = None, agent_id: Optional[str] = None,
              outcome: Optional[str] = None, parent_id: Optional[str] = None, limit: int = 100,
              purpose: Optional[str] = None, turns: bool = False) -> list[dict]:
    """Newest first, filtered by any of chat, task, agent, outcome, parent. `turns`: a chat's own turns only, no summary
    or other side work, however much of that came after them."""
    where, params = [], []
    for column, value in (("session_id", session_id), ("task_id", task_id), ("agent_id", agent_id),
                          ("outcome", outcome), ("parent_id", parent_id), ("purpose", purpose)):
        if value:
            where.append(f"{column} = ?")
            params.append(value)
    if turns:
        where.append("surface = 'chat' AND COALESCE(purpose, '') = ''")
    where.append(_NOT_TRASHED_RUN)
    clause = f"WHERE {' AND '.join(where)}"
    with _LOCK:
        rows = _connect().execute(f"SELECT * FROM runs {clause} ORDER BY started_at DESC LIMIT ?",
                                  (*params, max(1, min(limit, 500)))).fetchall()
    return [dict(r) for r in rows]


def list_runs(session_id: Optional[str] = None, limit: int = 50) -> list[dict]:
    """Newest first; one chat's, or every run's."""
    with _LOCK:
        conn = _connect()
        if session_id:
            rows = conn.execute(f"SELECT * FROM runs WHERE session_id = ? AND {_NOT_TRASHED_RUN} "
                                "ORDER BY started_at DESC LIMIT ?", (session_id, limit)).fetchall()
        else:
            rows = conn.execute(f"SELECT * FROM runs WHERE {_NOT_TRASHED_RUN} ORDER BY started_at DESC LIMIT ?",
                                (limit,)).fetchall()
    return [dict(r) for r in rows]


def session_runs(session_id: str) -> list[dict]:
    """Every run recorded for one chat, oldest first: its own turns and side work (session_id), and the runs
    they started that carry no chat of their own (parent_id). Bounded by RUNS_KEPT."""
    with _LOCK:
        rows = _connect().execute(
            f"SELECT * FROM runs WHERE session_id = ? AND {_NOT_TRASHED_RUN} UNION "
            "SELECT * FROM runs WHERE session_id IS NULL AND parent_id IN (SELECT id FROM runs WHERE session_id = ?) "
            f"AND {_NOT_TRASHED_RUN} ORDER BY started_at", (session_id, session_id)).fetchall()
    return [dict(r) for r in rows]


def annotate_run(run_id: str, **fields) -> None:
    """Set v10 fields on a run already recorded (a compaction's record once its result is known)."""
    allowed = {name for name, _ in RUN_V10_COLUMNS}
    fields = {k: v for k, v in fields.items() if k in allowed}
    if not fields:
        return
    with _LOCK:
        conn = _connect()
        with _atomic(conn):
            conn.execute(f"UPDATE runs SET {', '.join(f'{k} = ?' for k in fields)} WHERE id = ?", (*fields.values(), run_id))


def runs_since(since: float, limit: int = RUNS_KEPT) -> list[dict]:
    """Every run started at or after `since`, newest first (core/model_stats.py)."""
    with _LOCK:
        rows = _connect().execute("SELECT * FROM runs WHERE started_at >= ? ORDER BY started_at DESC LIMIT ?",
                                  (since, limit)).fetchall()
    return [dict(r) for r in rows]


def get_run(run_id: str) -> Optional[dict]:
    with _LOCK:
        row = _connect().execute(f"SELECT * FROM runs WHERE id = ? AND {_NOT_TRASHED_RUN}", (run_id,)).fetchone()
    return dict(row) if row else None


# ---------------------------------------------------------------- channels

def get_channel_session(channel_key: str) -> Optional[str]:
    with _LOCK:
        conn = _connect()
        row = conn.execute(
            "SELECT session_id FROM channel_sessions WHERE channel_key = ?", (channel_key,)
        ).fetchone()
    return row["session_id"] if row else None


def is_channel_session(session_id: str) -> bool:
    """Whether a channel (Discord, Telegram ...) reaches this session (chat_auto_handoff never moves one)."""
    with _LOCK:
        conn = _connect()
        row = conn.execute("SELECT 1 FROM channel_sessions WHERE session_id = ? LIMIT 1", (session_id,)).fetchone()
    return row is not None


OUTSIDERS = "messages that came through a channel"   # the untrusted_context of a chat that holds them: true for a person's own texts too


def outsiders_write_here(session_id: str) -> bool:
    """Whether people outside Kairos reach this session: Discord or a messaging connector. A tab's own chat, which has a
    channel key too, is not one (core/tab_api.py marks it itself when it holds outside text)."""
    with _LOCK:
        rows = _connect().execute("SELECT channel_key FROM channel_sessions WHERE session_id = ?", (session_id,)).fetchall()
    return any(str(row["channel_key"]).startswith(("discord:", "conn:")) for row in rows)


def outside_mark(session: dict) -> Optional[str]:
    """The mark for outside text a chat made from this one must carry (a copy, a nested chat, a continuation): its own, or
    that people outside write in it or in the chat at the top of its family, which carries no mark itself."""
    return session.get("untrusted_context") or (
        OUTSIDERS if any(outsiders_write_here(i) for i in {session.get("id"), session.get("root_id")} if i) else None)


def turn_mark(session: dict) -> Optional[str]:
    """Why a turn in this chat starts as one that read outside text, or None. The same mark as `outside_mark`: never read
    `untrusted_context` alone to decide what asks. One chat differs: a bot's own chat with its owner on a channel
    (core/channels/agent_routing.py direct) is reached only by the senders the owner trusts to direct bots, so what they
    ask the bot for there is not a stranger's text. The bot is checked too: a channel's name cannot pass for one."""
    if session.get("untrusted_context"):
        return session["untrusted_context"]
    if session.get("agent_id") and not session.get("root_id"):
        with _LOCK:
            keys = [str(row["channel_key"]) for row in _connect().execute(
                "SELECT channel_key FROM channel_sessions WHERE session_id = ?", (session.get("id"),))]
        if keys and all(key.endswith(f":agent:{session['agent_id']}") for key in keys):
            return None
    return outside_mark(session)


def _mark_leaving(conn: sqlite3.Connection, doc: dict, root_id: Optional[str]) -> None:
    """A chat about to leave the family it was in takes that family's mark with it: until now the chat at the top said it.
    The top may be in Recently deleted, and its channel may have another chat by now; then the top's own mark says it."""
    old = doc.get("root_id")
    if not old or old == root_id or doc.get("untrusted_context"):
        return
    row = conn.execute("SELECT json_extract(doc, '$.untrusted_context') AS mark FROM sessions WHERE id = ?", (old,)).fetchone()
    if outsiders_write_here(old) or (row and row["mark"] == OUTSIDERS):
        doc["untrusted_context"] = OUTSIDERS


def _channel_descendants(conn: sqlite3.Connection) -> list[str]:
    """The older chats without a mark that hold what came through a channel, each way a record can tell. The chats a channel
    had before were never written down: they are the older chats with the very title its chat has now, for the same bot (one
    renamed since is not found). From those and the channels' chats on: what is nested below, copied from it (`forked_from`)
    or continued from it (`thread.continued_from`), and so on. A record that is not valid JSON is passed over."""
    keys = conn.execute("SELECT channel_key, session_id FROM channel_sessions").fetchall()
    any_channels = {row["session_id"] for row in keys}         # a tab's own chat has a key too
    channels = {row["session_id"] for row in keys if str(row["channel_key"]).startswith(("discord:", "conn:"))}
    if not channels:
        return []
    # One read of the table: a chat's record can be large. CASE, not AND: SQLite may take the parts of an AND in any order,
    # and json_extract fails on a damaged record.
    rows = conn.execute(
        """SELECT id, title, agent_id, created_at, parent_id, project_id, root_id,
                  CASE WHEN json_valid(doc) THEN json_extract(doc, '$.forked_from.session_id') END AS copied,
                  CASE WHEN json_valid(doc) THEN json_extract(doc, '$.thread.continued_from') END AS continued,
                  CASE WHEN json_valid(doc) THEN json_type(doc) = 'object' AND json_extract(doc, '$.untrusted_context') IS NULL
                       ELSE 0 END AS unmarked FROM sessions""").fetchall()
    newest = {}                                                # (title, bot) -> when the channel's chat of that name was made
    for row in rows:
        if row["id"] in channels and row["title"] is not None:
            named = (row["title"], row["agent_id"])
            newest[named] = max(newest.get(named, 0), row["created_at"] or 0)
    before, made_from, unmarked = set(), {}, set()
    for row in rows:
        if row["id"] not in any_channels and row["parent_id"] is None and row["project_id"] is None and \
                row["created_at"] is not None and row["created_at"] < newest.get((row["title"], row["agent_id"]), 0):
            before.add(row["id"])
        if row["unmarked"]:
            unmarked.add(row["id"])
        for source in {row["root_id"], row["copied"], row["continued"]} - {None}:
            made_from.setdefault(source, []).append(row["id"])
    found, queue = channels | before, list(channels | before)
    while queue:
        for made in made_from.get(queue.pop(), ()):
            if made not in found:
                found.add(made)
                queue.append(made)
    return sorted((found - channels) & unmarked)


def _mark_channel_families(conn: sqlite3.Connection) -> None:
    """Chats made before a channel's outside text was marked get the mark new ones have (`_channel_descendants`), when
    this Kairos first opens the database and again when a channel's chat is another one than at the last look (2026-12-24):
    a Kairos from before the mark may have used the same data since. Nothing else in a chat is touched. A failure is logged and tried again at the next start: it
    must never keep the person's chats from opening."""
    try:
        chats_now = json.dumps([list(row) for row in conn.execute(
            "SELECT channel_key, session_id FROM channel_sessions ORDER BY channel_key")])
        looked = conn.execute("SELECT value FROM meta WHERE key = ?", (CHANNEL_MARKER,)).fetchone()
        if looked and looked["value"] == chats_now:
            return
        with _atomic(conn):
            chats = _channel_descendants(conn)
            conn.executemany("UPDATE sessions SET doc = json_set(doc, '$.untrusted_context', ?) WHERE id = ?",
                             [(OUTSIDERS, session_id) for session_id in chats])
            conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", (CHANNEL_MARKER, chats_now))
        if chats:
            logger.info("session store: marked %d older chat(s) as holding what came through a channel", len(chats))
    except sqlite3.Error:
        logger.exception("session store: older chats of a channel could not be marked; tried again at the next start")


def channel_chats(channel_key: str, without: tuple = ()) -> list[str]:
    """The everyday chats of one Discord bot or connector, then the chats those started. Left out: a bot's own chat there
    (":agent:"), the guests' and the person's new chats ("|"), and the conversations named in `without`."""
    with _LOCK:
        conn = _connect()
        chats = [row["session_id"] for row in conn.execute("SELECT channel_key, session_id FROM channel_sessions")
                 if (row["channel_key"] == channel_key or str(row["channel_key"]).startswith(channel_key + ":"))
                 and ":agent:" not in row["channel_key"] and not str(row["channel_key"]).endswith("|person")
                 and str(row["channel_key"])[len(channel_key) + 1:] not in without]
        marks = ", ".join("?" for _ in chats)
        below = conn.execute(f"SELECT id FROM sessions WHERE root_id IN ({marks})", chats).fetchall() if chats else []
    return list(dict.fromkeys([*chats, *(row["id"] for row in below)]))


def tool_results(chats: list[str]) -> list[dict]:
    """Every finished tool call in these chats, with what it answered and the call itself."""
    if not chats:
        return []
    marks = ", ".join("?" for _ in chats)
    with _LOCK:
        rows = _connect().execute(
            f"""SELECT e.at, e.name, e.detail, (SELECT s.detail FROM run_events s WHERE s.run_id = e.run_id AND s.seq < e.seq
                    AND s.kind = 'tool_started' AND s.name IS e.name ORDER BY s.seq DESC LIMIT 1) AS call
                FROM run_events e JOIN runs r ON r.id = e.run_id
                WHERE e.kind = 'tool_finished' AND r.session_id IN ({marks})""", chats).fetchall()
    return [{"at": row["at"], "name": row["name"] or "", "detail": row["detail"] or "", "call": row["call"] or ""} for row in rows]


def set_channel_session(channel_key: str, session_id: str) -> None:
    """The channel's chat from now on. One it had before still holds what people outside wrote, so that one is marked, in
    Recently deleted too: it may be restored."""
    with _LOCK:
        conn = _connect()
        with _atomic(conn):
            before = get_channel_session(channel_key)
            if before and before != session_id and outsiders_write_here(before):
                update_document(before, lambda doc: doc.get("untrusted_context") or doc.update(untrusted_context=OUTSIDERS), include_trashed=True)
            conn.execute(
                """INSERT INTO channel_sessions (channel_key, session_id) VALUES (?, ?)
                   ON CONFLICT(channel_key) DO UPDATE SET session_id = excluded.session_id""",
                (channel_key, session_id),
            )


# ------------------------------------------------------------------ search

def _fts_query(query: str, joiner: str = " AND ") -> str:
    """Turn a user phrase into an FTS5 MATCH expression.

    Every bare word becomes a quoted term ANDed with the rest, so "swarm
    budget" finds a message containing both words in any order and at any
    distance — the thing the previous substring search could not do. Quoting
    each term is also what keeps FTS5 operators (NOT, NEAR, ^, *, parens)
    in user text from being parsed as syntax, which would otherwise raise
    sqlite3.OperationalError on an ordinary question mid-turn.
    """
    terms = [t for t in "".join(c if c.isalnum() or c in "_'" else " " for c in query).split() if t]
    return joiner.join('"' + t.replace('"', '""') + '"' for t in terms)


def search_archive(session_id: str, query: str, before_index: int, max_results: int = 5) -> list[dict]:
    """Ranked search within one chat's messages before `before_index` - the
    part a compaction folded into its summary. Several hits from the one chat
    are the point here, unlike search_messages' one per chat.

    Every word must match first; if nothing does, any word may, ranked by how
    many and how rare. A model's keywords often include one the message never
    used ("job queue chosen" against "we are using NATS for the job queue"),
    and over a single chat's archive the looser search is still small."""
    if before_index <= 0:
        return []
    rows = []
    for joiner in (" AND ", " OR "):
        match = _fts_query(query, joiner)
        if not match:
            return []
        with _LOCK:
            conn = _connect()
            try:
                rows = conn.execute(
                    """SELECT f.idx, f.role, snippet(messages_fts, 0, '', '', '...', 32) AS snippet,
                              bm25(messages_fts) AS rank, m.ts AS ts
                       FROM messages_fts f
                       LEFT JOIN messages m ON m.session_id = f.session_id AND m.idx = f.idx
                       WHERE messages_fts MATCH ? AND f.session_id = ? AND f.idx < ?
                         AND f.session_id NOT IN (SELECT id FROM sessions WHERE trashed_at IS NOT NULL)
                         AND COALESCE(json_extract(m.doc, '$.display_only'), 0) = 0
                       ORDER BY rank
                       LIMIT ?""",
                    (match, session_id, before_index, max_results),
                ).fetchall()
            except sqlite3.OperationalError as e:
                logger.error("search_archive: FTS query failed for %r (%s)", query, e)
                return []
        if rows:
            break
    return [{"index": r["idx"], "role": r["role"], "snippet": r["snippet"], "ts": r["ts"]} for r in rows]


def search_messages(query: str, exclude_session_id: Optional[str] = None,
                    max_results: int = 5, owner_user: Optional[str] = None) -> list[dict]:
    """Ranked full-text search across every stored message.

    Ordered by bm25 relevance rather than recency-of-session, and capped at
    one hit per session so five results mean five different conversations to
    look at rather than five hits in the same one. `snippet()` builds the
    excerpt in SQLite with the matched terms marked by the same "..."
    ellipsis convention the previous Python snippet helper used.
    """
    match = _fts_query(query)
    if not match:
        return []
    # owner_user=None searches every chat; a name limits it to that owner's.
    owner_clause = "" if owner_user is None else "AND json_extract(s.doc, '$.owner_user') = ?"
    params = (match,) if owner_user is None else (match, owner_user)
    with _LOCK:
        conn = _connect()
        try:
            rows = conn.execute(
                f"""SELECT f.session_id, f.role, f.idx, s.title AS session_title, s.archived_at AS archived_at,
                          snippet(messages_fts, 0, '', '', '...', 24) AS snippet,
                          bm25(messages_fts) AS rank, m.ts AS ts
                   FROM messages_fts f
                   JOIN sessions s ON s.id = f.session_id
                   LEFT JOIN messages m ON m.session_id = f.session_id AND m.idx = f.idx
                   WHERE messages_fts MATCH ? AND s.trashed_at IS NULL {owner_clause}
                   ORDER BY rank
                   LIMIT 500""",
                params,
            ).fetchall()
        except sqlite3.OperationalError as e:
            # A MATCH expression this module built should always parse; if it
            # somehow doesn't, a failed search must not take down the turn
            # that asked for it.
            logger.error("search_messages: FTS query failed for %r (%s)", query, e)
            return []

    results = []
    seen: set[str] = set()
    for r in rows:
        sid = r["session_id"]
        if sid == exclude_session_id or sid in seen:
            continue
        seen.add(sid)
        results.append({
            "session_id": sid,
            "session_title": r["session_title"],
            "role": r["role"],
            "snippet": r["snippet"],
            "index": r["idx"],
            "ts": r["ts"],
            **({"archived_at": r["archived_at"]} if r["archived_at"] else {}),
        })
        if len(results) >= max_results:
            break
    return results


def chats_named(query: str, exclude_session_id: Optional[str] = None, max_results: int = 3, owner_user: Optional[str] = None) -> list[dict]:
    """Chats whose NAME has every word of the query, the newest first, with the first and last thing said in each: a chat
    called "Boat trip plan" in which nobody ever said "boat". Same owner rule as search_messages."""
    def words(text):
        return "".join(c if c.isalnum() else " " for c in str(text or "").casefold()).split()

    def alike(asked, word):      # "voyages" and "voyage", not "car" and "carpet"
        return asked == word or min(len(asked), len(word)) > 3 and asked.rstrip("s") == word.rstrip("s")
    asked = words(query)
    if not asked:
        return []
    owner_clause = "" if owner_user is None else "AND json_extract(doc, '$.owner_user') = ?"
    with _LOCK:
        conn = _connect()
        rows = conn.execute(f"SELECT id, title, updated_at, archived_at FROM sessions WHERE trashed_at IS NULL {owner_clause} ORDER BY updated_at DESC",
                            () if owner_user is None else (owner_user,)).fetchall()
        found = []
        for row in rows:
            title = words(row["title"])
            if row["id"] == exclude_session_id or not all(any(alike(a, w) for w in title) for a in asked):
                continue
            said = [(conn.execute(f"""SELECT json_extract(doc, '$.content') AS said FROM messages WHERE session_id = ? AND json_extract(doc, '$.role') = ?
                                      AND COALESCE(json_extract(doc, '$.display_only'), 0) = 0 ORDER BY idx {order} LIMIT 1""", (row["id"], role)).fetchone() or {"said": ""})["said"]
                    for role, order in (("user", "ASC"), ("assistant", "DESC"))]
            found.append({"session_id": row["id"], "session_title": row["title"], "ts": row["updated_at"],
                          "first": " ".join(str(said[0] or "").split())[:200], "last": " ".join(str(said[1] or "").split())[:400]})
            if len(found) >= max_results:
                break
    return found


# --------------------------------------------------------------- migration

def _legacy_session_ids() -> list[str]:
    """Every session file present on disk, whichever the old index believed
    in. Globbing rather than reading `sessions_index.json` is the point: a
    file the index had lost is exactly what the JSON store could no longer
    reach, and the migration is the one chance to recover it."""
    return sorted(
        os.path.splitext(os.path.basename(p))[0]
        for p in glob.glob(os.path.join(LEGACY_SESSIONS_DIR, "*.json"))
    )


def _migrate_if_needed(conn: sqlite3.Connection) -> None:
    """Run the JSON import on the first connection that finds work to do.

    Triggered from _connect() rather than from SessionManager's constructor
    so the migration cannot be missed depending on which module imported
    what first — any code path that touches the store at all gets a migrated
    database. Uses the passed connection directly for its precondition
    checks because the public helpers would re-enter _connect().
    """
    global _last_migration
    if _legacy_import_done(conn):
        return
    if not os.path.isdir(LEGACY_SESSIONS_DIR):
        return
    if not _legacy_session_ids():
        return
    _last_migration = _import_legacy_json(conn)


def _legacy_import_done(conn: sqlite3.Connection) -> bool:
    """Whether a JSON import has run to completion.

    The gate is this marker rather than "the database is empty": each session
    is saved in its own transaction, so an import interrupted part-way leaves
    a non-empty database, and an emptiness check would then skip the rest for
    good — the chats not yet copied stranded in a directory nothing reads.
    """
    return conn.execute(
        "SELECT 1 FROM meta WHERE key = ?", (LEGACY_IMPORT_MARKER,)
    ).fetchone() is not None


def last_migration() -> Optional[dict]:
    """What the boot-time JSON import did, or None if there was nothing to
    import. This is the migration's real entry point in production — nothing
    calls migrate_from_json() directly — so it is also what to assert on."""
    with _LOCK:
        _connect()
        return _last_migration


def migrate_from_json() -> dict:
    """Import the JSON store into SQLite, once.

    Safe to call at any time: it returns immediately once an import has
    completed or when there are no legacy files. An interrupted run resumes
    rather than restarting — sessions already in the database are skipped,
    and since each one was saved in a single transaction, one that is there
    is there whole. The legacy files are MOVED to a backup directory and
    never deleted, so reverting this change means moving them back.

    In practice the first _connect() has already done this; the explicit
    call is here for a manual re-run and returns the same shape.
    """
    if not os.path.isdir(LEGACY_SESSIONS_DIR):
        return {"migrated": 0, "skipped": "no legacy sessions directory"}
    if not _legacy_session_ids():
        return {"migrated": 0, "skipped": "no legacy session files"}
    with _LOCK:
        conn = _connect()
        if _legacy_import_done(conn):
            return {"migrated": 0, "skipped": "import already completed"}
        return _import_legacy_json(conn)


def _import_legacy_json(conn: sqlite3.Connection) -> dict:
    """The import itself. Preconditions are the caller's job."""
    legacy_ids = _legacy_session_ids()
    indexed = set(read_json(LEGACY_INDEX_FILE, {}) or {})
    migrated, recovered, unreadable, resumed = 0, [], [], 0

    for sid in legacy_ids:
        if conn.execute("SELECT 1 FROM sessions WHERE id = ?", (sid,)).fetchone():
            # Copied by an earlier run that was interrupted before finishing.
            resumed += 1
            continue
        path = os.path.join(LEGACY_SESSIONS_DIR, f"{sid}.json")
        doc = read_json(path, None)
        if not isinstance(doc, dict):
            # read_json already logged and preserved a copy. Skip rather than
            # invent a record; the file stays in the backup either way.
            unreadable.append(sid)
            continue
        # A file whose body lost its own id still has one in its filename.
        doc.setdefault("id", sid)
        doc["id"] = doc.get("id") or sid
        doc.setdefault("title", "New Chat")
        doc.setdefault("messages", [])
        now = time.time()
        doc.setdefault("created_at", now)
        doc.setdefault("updated_at", doc.get("created_at", now))
        save_session(doc)
        migrated += 1
        if sid not in indexed:
            recovered.append(sid)

    for channel_key, sid in (read_json(LEGACY_CHANNEL_FILE, {}) or {}).items():
        if isinstance(sid, str):
            set_channel_session(channel_key, sid)

    os.makedirs(LEGACY_BACKUP_DIR, exist_ok=True)
    for src in (LEGACY_SESSIONS_DIR, LEGACY_INDEX_FILE, LEGACY_CHANNEL_FILE):
        if not os.path.exists(src):
            continue
        dest = os.path.join(LEGACY_BACKUP_DIR, os.path.basename(src))
        if os.path.exists(dest):
            # A previous run already parked a copy here. Keep the older
            # backup — it is closer to the pre-migration truth.
            continue
        shutil.move(src, dest)

    # Last, so any interruption above leaves the import to be resumed.
    with _atomic(conn):
        conn.execute(
            "INSERT INTO meta (key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (LEGACY_IMPORT_MARKER, str(time.time())),
        )

    result = {
        "migrated": migrated,
        "resumed_from_earlier_run": resumed,
        "recovered_orphans": recovered,
        "unreadable": unreadable,
        "backup_dir": LEGACY_BACKUP_DIR,
    }
    logger.info(
        "session store: migrated %d session(s) from JSON to SQLite (%d already "
        "copied by an interrupted earlier run); recovered %d not present in the "
        "old index (%s); %d unreadable. Backup: %s",
        migrated, resumed, len(recovered), ", ".join(recovered) or "none",
        len(unreadable), LEGACY_BACKUP_DIR,
    )
    return result


def _row_search_text(row) -> str:
    try:
        return search_text(json.loads(row["doc"]))
    except (TypeError, ValueError):
        return row["content"]


def rebuild_search_index() -> int:
    """Re-derive every message and FTS row from the stored documents.

    Not used in the normal path — the derived rows are written in the same
    transaction as their document — but a search index is the one thing here
    that can be thrown away and recomputed, so having the recovery exist
    beats needing it later and not having it.
    """
    with _LOCK:
        conn = _connect()
        rows = conn.execute("SELECT id FROM sessions").fetchall()
        with _atomic(conn):
            conn.execute("DELETE FROM messages_fts")
            for r in rows:
                msgs = conn.execute(
                    "SELECT doc, content, idx, role FROM messages WHERE session_id = ? ORDER BY idx",
                    (r["id"],),
                ).fetchall()
                conn.executemany(
                    "INSERT INTO messages_fts (content, session_id, idx, role) VALUES (?, ?, ?, ?)",
                    [(_row_search_text(m), r["id"], m["idx"], m["role"]) for m in msgs],
                )
    return len(rows)


def close() -> None:
    """Release the database file. Called at interpreter shutdown in tests so
    a temp data directory can actually be removed — Windows refuses to
    delete a file that still has an open handle."""
    global _conn, _last_migration
    stop_background_migration()  # before the lock: it takes the lock per batch
    with _LOCK:
        for conn in _conns.values():
            conn.close()
        _conns.clear()
        _conn = None
        _last_migration = None


# Test-facing alias; the name says what a caller means by it.
_reset_for_tests = close
