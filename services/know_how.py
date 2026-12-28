"""Shared know-how: small how-to cards every chat, bot, Kip and routine of one owner can find (specs/know-how.md).

One SQLite file per account, `accounts/<id>/know-how/cards.sqlite`: a `cards` table, an FTS5 index (own rowids, rebuilt
from the table), and a `forgotten` table of fingerprints so a forgotten card is not learned again. Nothing here calls
a model. The learner (know_how_learner.py) writes cards, lookup reads them, the routes edit them.

Statuses: `active` (found by everyone of the owner), `waiting` (learned from a turn that read outside text; nobody
finds it until the person approves), `private` (kept by one bot; only that bot finds it), `retired` (kept, never found).
A card is data. It cannot grant a tool, approve a send or raise access, and it never holds a secret or a message body.
"""
import hashlib
import json
import os
import re
import sqlite3
import threading
import time
import uuid
from contextlib import contextmanager
from typing import Optional

from core import host_features

FEATURE, LOOKUP, LEARNER, PROFILE = "know_how", "know_how_lookup", "know_how_learner", "know_how_profile"
STATUSES = ("active", "waiting", "private", "retired")
LIVE = ("active", "waiting", "private")
MODES = ("shared", "private", "off")        # a bot's own setting for what it learns and finds
RESULTS = ("worked", "failed", "corrected")
MAX_LIVE, MAX_RETIRED = 200, 200
TITLE, WHEN, STEP, GOTCHA, TOOL = 80, 240, 220, 220, 60
MAX_STEPS, MAX_GOTCHAS, MAX_TOOLS, CARD_CHARS = 10, 6, 12, 3000
SCHEMA_VERSION = 1
SIMILAR = 0.6
DB_FILE: Optional[str] = None               # a test can point it at its own file
_LOCK = threading.RLock()


class KnowHowError(ValueError):
    status = 400


class NotFound(KnowHowError):
    status = 404


def enabled() -> bool:
    return host_features.enabled(FEATURE)


def db_file() -> str:
    from core import accounts
    # The account's own folder, whatever the data layout's version, so deleting an account takes its cards with it
    # and a later account of the same name starts empty.
    return DB_FILE or os.path.join(accounts.account_dir(), "know-how", "cards.sqlite")


@contextmanager
def _db():
    path = db_file()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with _LOCK:
        conn = sqlite3.connect(path, timeout=10)
        conn.row_factory = sqlite3.Row
        try:
            _schema(conn)
            yield conn
            conn.commit()
        except BaseException:
            conn.rollback()
            raise
        finally:
            conn.close()


def _schema(conn) -> None:
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE IF NOT EXISTS cards(rid INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, owner TEXT NOT NULL,
            title TEXT NOT NULL, when_to_use TEXT NOT NULL, steps TEXT NOT NULL, tools TEXT NOT NULL, gotchas TEXT NOT NULL,
            source TEXT NOT NULL, status TEXT NOT NULL, bot_id TEXT, used INTEGER NOT NULL DEFAULT 0, last_result TEXT,
            last_used REAL, created REAL NOT NULL, updated REAL NOT NULL, tainted INTEGER NOT NULL DEFAULT 0,
            revision INTEGER NOT NULL DEFAULT 1, was TEXT);
        CREATE INDEX IF NOT EXISTS cards_owner ON cards(owner, status);
        CREATE VIRTUAL TABLE IF NOT EXISTS cards_fts USING fts5(text, tokenize='unicode61 remove_diacritics 2');
        CREATE TABLE IF NOT EXISTS forgotten(owner TEXT NOT NULL, fp TEXT NOT NULL, at REAL NOT NULL, PRIMARY KEY(owner, fp));
        CREATE TABLE IF NOT EXISTS spend(owner TEXT NOT NULL, day TEXT NOT NULL, calls INTEGER NOT NULL, PRIMARY KEY(owner, day));
        CREATE TABLE IF NOT EXISTS bot_modes(owner TEXT NOT NULL, bot_id TEXT NOT NULL, mode TEXT NOT NULL, PRIMARY KEY(owner, bot_id));
    """)
    if conn.execute("SELECT value FROM meta WHERE key='version'").fetchone() is None:
        conn.execute("INSERT INTO meta(key, value) VALUES('version', ?)", (str(SCHEMA_VERSION),))


# -- text hygiene ---------------------------------------------------------------------------------------------

_EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
_URL_QUERY = re.compile(r"(https?://[^\s?#]+)[?#]\S*")
_LONG_TOKEN = re.compile(r"(?<![\w/])(?=[A-Za-z0-9_\-+/=]*\d)(?=[A-Za-z0-9_\-+/=]*[A-Za-z])[A-Za-z0-9_\-+/=]{24,}")
_DIGITS = re.compile(r"\b\d[\d\s().-]{8,}\d\b")
_BEARER = re.compile(r"(?i)\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}")
_KEYWORD = re.compile(r"(?i)\b(password|passwd|secret|token|api[_ -]?key|apikey|authorization)\b\s*[:=]\s*\S+")


def scrub(text) -> str:
    """Secrets, addresses, long numbers and tracking queries out of anything that goes into a card."""
    from core import logs
    value = " ".join(str(text or "").split())
    value = logs.scrub_credentials(value)
    value = _BEARER.sub(r"\1 [secret]", value)
    value = _KEYWORD.sub(lambda m: m.group(1) + " [secret]", value)
    value = _EMAIL.sub("[email]", value)
    value = _URL_QUERY.sub(r"\1", value)
    value = _LONG_TOKEN.sub("[secret]", value)
    return _DIGITS.sub("[number]", value)


def _clip(text, limit) -> str:
    return scrub(text)[:limit].strip()


def _list(values, limit, count) -> list:
    out = []
    for item in values if isinstance(values, (list, tuple)) else []:
        clean = _clip(item, limit)
        if clean and clean not in out:
            out.append(clean)
    return out[:count]


_STOP = None


def terms(text: str) -> list:
    """Searchable words, no stop words, in order, once each."""
    global _STOP
    if _STOP is None:
        from services import bot_memory_recall
        _STOP = bot_memory_recall.STOP_WORDS
    seen, out = set(), []
    for word in re.findall(r"[^\W_]{2,}", (text or "").casefold()):
        if word not in _STOP and word not in seen:
            seen.add(word)
            out.append(word)
    return out[:40]


def fingerprint(title: str) -> str:
    return hashlib.sha256(" ".join(sorted(terms(title))).encode("utf-8")).hexdigest()[:20]


def _text_of(card: dict) -> str:
    return " ".join([card["title"], card["when_to_use"], *card["steps"], *card["tools"], *card["gotchas"]])


def _size(card: dict) -> int:
    return len(_text_of(card))


def _row(r) -> dict:
    return {"id": r["id"], "title": r["title"], "when_to_use": r["when_to_use"], "steps": json.loads(r["steps"]),
            "tools": json.loads(r["tools"]), "gotchas": json.loads(r["gotchas"]), "source": json.loads(r["source"]),
            "status": r["status"], "bot_id": r["bot_id"], "times_used": r["used"], "last_result": r["last_result"],
            "last_used": r["last_used"], "created_at": r["created"], "updated_at": r["updated"],
            "needs_approval": bool(r["tainted"]) and r["status"] == "waiting", "revision": r["revision"]}


def _owner(owner) -> str:
    if not isinstance(owner, str) or not owner.strip():
        raise KnowHowError("no signed-in owner")
    return owner


def _index(conn, rid: int, card: dict) -> None:
    conn.execute("DELETE FROM cards_fts WHERE rowid=?", (rid,))
    conn.execute("INSERT INTO cards_fts(rowid, text) VALUES(?, ?)", (rid, _text_of(card)))


def _clean(fields: dict) -> dict:
    card = {"title": _clip(fields.get("title"), TITLE), "when_to_use": _clip(fields.get("when_to_use"), WHEN),
            "steps": _list(fields.get("steps"), STEP, MAX_STEPS), "tools": _list(fields.get("tools"), TOOL, MAX_TOOLS),
            "gotchas": _list(fields.get("gotchas"), GOTCHA, MAX_GOTCHAS)}
    if not card["title"] or not card["steps"]:
        raise KnowHowError("A card needs a title and at least one step.")
    while _size(card) > CARD_CHARS and card["gotchas"]:
        card["gotchas"].pop()
    while _size(card) > CARD_CHARS and len(card["steps"]) > 1:
        card["steps"].pop()
    if _size(card) > CARD_CHARS:
        raise KnowHowError("That card is too large.")
    return card


def _source(source: Optional[dict]) -> dict:
    source = source if isinstance(source, dict) else {}
    return {"kind": source.get("kind") if source.get("kind") in ("chat", "bot", "kip", "routine", "person") else "chat",
            "ref": _clip(source.get("ref"), 80), "name": _clip(source.get("name"), 60),
            "date": source.get("date") or time.strftime("%Y-%m-%d")}


# -- the person's own switches (they work only while the host feature is on) --------------------------------------

def _meta(conn, key: str) -> Optional[str]:
    row = conn.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
    return row["value"] if row else None


def on(owner: str) -> bool:
    """Whether this person turned know-how on. Off until they do."""
    if not enabled():
        return False
    with _db() as conn:
        return _meta(conn, f"on:{_owner(owner)}") == "1"


def learns(owner: str) -> bool:
    """Know-how is on and "Learn from finished work" was not switched off."""
    if not on(owner):
        return False
    with _db() as conn:
        return _meta(conn, f"learn:{owner}") != "0"


def any_on() -> bool:
    """Whether anyone using this account's store turned it on: what decides if the read tool is listed at all."""
    if not enabled():
        return False
    with _db() as conn:
        return conn.execute("SELECT 1 FROM meta WHERE key LIKE 'on:%' AND value='1' LIMIT 1").fetchone() is not None


def settings(owner: str) -> dict:
    owner = _owner(owner)
    with _db() as conn:
        return {"on": _meta(conn, f"on:{owner}") == "1", "learn": _meta(conn, f"learn:{owner}") != "0"}


def key_agreed(owner: str) -> bool:
    """Whether this person said yes to learning with an API key, on a screen that said it costs money."""
    with _db() as conn:
        return _meta(conn, f"key:{_owner(owner)}") == "1"


def set_settings(owner: str, *, turned_on: Optional[bool] = None, learn: Optional[bool] = None,
                 use_key: Optional[bool] = None) -> dict:
    """`use_key`: the screen said that learning uses an API key and costs money. Turning learning on without that is no
    yes to a key, and ends an earlier one."""
    owner = _owner(owner)
    if use_key is None and (turned_on or learn):
        use_key = False
    with _db() as conn:
        if use_key is not None:
            conn.execute("INSERT OR REPLACE INTO meta(key, value) VALUES(?, ?)", (f"key:{owner}", "1" if use_key else "0"))
        for key, value in ((f"on:{owner}", turned_on), (f"learn:{owner}", learn)):
            if value is not None:
                conn.execute("INSERT OR REPLACE INTO meta(key, value) VALUES(?, ?)", (key, "1" if value else "0"))
    return settings(owner)


# -- the offer to turn it on (host feature learning_offer) --------------------------------------------------

OFFER = "learning_offer"
ANSWERS = ("yes", "no")


def offer(owner: str) -> dict:
    """Whether learning may still be offered to this person. One answer, kept with the account, ends it on every device.
    Someone who already used the switch in Settings has answered too."""
    owner = _owner(owner)
    with _db() as conn:
        said, chose = _meta(conn, f"offer:{owner}"), _meta(conn, f"on:{owner}")
    return {"answered": said is not None or chose is not None, "answer": said, "on": chose == "1"}


def answer_offer(owner: str, answer: str, use_key: bool = False) -> dict:
    """The first answer stands. A yes turns learning on; a no changes nothing else. `use_key`: the offer said that it uses
    an API key, which costs money."""
    if answer not in ANSWERS:
        raise KnowHowError("Answer yes or no.")
    owner = _owner(owner)
    with _db() as conn:
        first = _meta(conn, f"offer:{owner}") is None and _meta(conn, f"on:{owner}") is None
        if first:
            conn.execute("INSERT INTO meta(key, value) VALUES(?, ?)", (f"offer:{owner}", answer))
            if answer == "yes":
                conn.execute("INSERT OR REPLACE INTO meta(key, value) VALUES(?, '1')", (f"on:{owner}",))
                conn.execute("INSERT OR REPLACE INTO meta(key, value) VALUES(?, '1')", (f"learn:{owner}",))
                conn.execute("INSERT OR REPLACE INTO meta(key, value) VALUES(?, ?)", (f"key:{owner}", "1" if use_key else "0"))
    return {**offer(owner), "first": first}


# -- bot settings ---------------------------------------------------------------------------------------------

def bot_mode(owner: str, bot_id: Optional[str]) -> str:
    if not bot_id:
        return "shared"
    with _db() as conn:
        row = conn.execute("SELECT mode FROM bot_modes WHERE owner=? AND bot_id=?", (owner, bot_id)).fetchone()
    return row["mode"] if row else "shared"


def set_bot_mode(owner: str, bot_id: str, mode: str) -> str:
    if mode not in MODES:
        raise KnowHowError("A bot's know-how is shared, private or off.")
    with _db() as conn:
        conn.execute("INSERT OR REPLACE INTO bot_modes(owner, bot_id, mode) VALUES(?,?,?)", (_owner(owner), str(bot_id)[:120], mode))
    return mode


def calls_today(owner: str) -> int:
    with _db() as conn:
        row = conn.execute("SELECT calls FROM spend WHERE owner=? AND day=?", (_owner(owner), time.strftime("%Y-%m-%d"))).fetchone()
    return row["calls"] if row else 0


def count_call(owner: str) -> None:
    with _db() as conn:
        day = time.strftime("%Y-%m-%d")
        conn.execute("INSERT INTO spend(owner, day, calls) VALUES(?,?,1) ON CONFLICT(owner, day) DO UPDATE SET calls=calls+1", (_owner(owner), day))


# -- cards ----------------------------------------------------------------------------------------------------

def similarity(a: str, b: str) -> float:
    left, right = set(terms(a)), set(terms(b))
    return len(left & right) / len(left | right) if left and right else 0.0


def _live_count(conn, owner) -> int:
    return conn.execute("SELECT COUNT(*) FROM cards WHERE owner=? AND status IN ('active','waiting','private')", (owner,)).fetchone()[0]


def _make_room(conn, owner) -> None:
    """Over the cap: retire the least useful live card, then drop the oldest retired ones."""
    while _live_count(conn, owner) >= MAX_LIVE:
        worst = conn.execute("SELECT rid FROM cards WHERE owner=? AND status IN ('active','waiting','private') "
                             "ORDER BY used ASC, COALESCE(last_used, created) ASC LIMIT 1", (owner,)).fetchone()
        conn.execute("UPDATE cards SET was=status, status='retired', updated=? WHERE rid=?", (time.time(), worst["rid"]))
        conn.execute("DELETE FROM cards_fts WHERE rowid=?", (worst["rid"],))
    old = conn.execute("SELECT rid FROM cards WHERE owner=? AND status='retired' ORDER BY updated DESC LIMIT -1 OFFSET ?",
                       (owner, MAX_RETIRED)).fetchall()
    for r in old:
        conn.execute("DELETE FROM cards WHERE rid=?", (r["rid"],))


def find_similar(owner: str, title: str, when_to_use: str = "", *, accept=None) -> Optional[dict]:
    """The existing card this one would only duplicate (same fingerprint, or a title and use that overlap enough)."""
    owner = _owner(owner)
    mine, query = fingerprint(title), f"{title} {when_to_use}"
    best, score = None, 0.0
    with _db() as conn:
        for r in conn.execute("SELECT * FROM cards WHERE owner=?", (owner,)):
            if r["status"] == "retired":
                continue
            card = _row(r)
            if accept is not None and not accept(card):
                continue
            if fingerprint(card["title"]) == mine:
                return card
            value = similarity(query, f"{card['title']} {card['when_to_use']}")
            if value > score:
                best, score = card, value
    return best if best is not None and score >= SIMILAR else None


def was_forgotten(owner: str, title: str) -> bool:
    with _db() as conn:
        return conn.execute("SELECT 1 FROM forgotten WHERE owner=? AND fp=?", (_owner(owner), fingerprint(title))).fetchone() is not None


def same_audience(card: dict, status: str, bot_id: Optional[str]) -> bool:
    """Whether a draft of this status from this bot may be folded into the card without changing who sees what."""
    return card["status"] == status and (status == "active" or card["bot_id"] == bot_id)


def add(owner: str, fields: dict, *, source: Optional[dict] = None, status: str = "active", bot_id: Optional[str] = None,
        tainted: bool = False, merge: bool = True, by_person: bool = False) -> dict:
    """Save a card. A near duplicate is merged into the card it repeats (never a second copy). A waiting or private
    state is forced by `tainted` and by the bot's own setting, so a caller cannot widen a card's audience."""
    owner = _owner(owner)
    card = _clean(fields)
    if status not in LIVE:
        raise KnowHowError("A new card is active, waiting or private.")
    if tainted:
        status = "waiting"
    elif bot_id and bot_mode(owner, bot_id) == "private":
        status = "private"
    if by_person:
        # Forgetting stops Kairos relearning it; the person writing it themselves takes that back.
        with _db() as conn:
            conn.execute("DELETE FROM forgotten WHERE owner=? AND fp=?", (owner, fingerprint(card["title"])))
    if was_forgotten(owner, card["title"]):
        raise KnowHowError("The person asked Kairos to forget this one.")
    if merge:
        # Only a card seen by exactly the same people: a private or unapproved draft never edits a shared card.
        twin = find_similar(owner, card["title"], card["when_to_use"], accept=lambda c: same_audience(c, status, bot_id))
        if twin is not None:
            return merge_into(owner, twin["id"], card, source=source)
    now = time.time()
    with _db() as conn:
        _make_room(conn, owner)
        cid = uuid.uuid4().hex[:16]
        cur = conn.execute("INSERT INTO cards(id, owner, title, when_to_use, steps, tools, gotchas, source, status, bot_id, created, updated, tainted)"
                           " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                           (cid, owner, card["title"], card["when_to_use"], json.dumps(card["steps"]), json.dumps(card["tools"]),
                            json.dumps(card["gotchas"]), json.dumps(_source(source)), status, bot_id, now, now, int(tainted)))
        _index(conn, cur.lastrowid, card)
    return get(owner, cid)


def get(owner: str, card_id: str) -> dict:
    with _db() as conn:
        r = conn.execute("SELECT * FROM cards WHERE owner=? AND id=?", (_owner(owner), str(card_id))).fetchone()
    if r is None:
        raise NotFound("No such card.")
    return _row(r)


def list_cards(owner: str, status: Optional[str] = None, query: str = "") -> list:
    owner = _owner(owner)
    with _db() as conn:
        rows = [_row(r) for r in conn.execute("SELECT * FROM cards WHERE owner=? ORDER BY updated DESC", (owner,))]
    if status:
        rows = [r for r in rows if r["status"] == status]
    if query.strip():
        wanted = set(terms(query))
        rows = [r for r in rows if wanted & set(terms(_text_of(r)))]
    return rows


def merge_into(owner: str, card_id: str, fields: dict, *, source: Optional[dict] = None) -> dict:
    """Fold a newer draft into an existing card: its steps replace the old ones, tools and gotchas are joined
    (capped). The caller picks a card of the same audience (same_audience)."""
    owner = _owner(owner)
    old = get(owner, card_id)
    new = _clean(fields)
    merged = {"title": old["title"], "when_to_use": new["when_to_use"] or old["when_to_use"], "steps": new["steps"],
              "tools": _list(old["tools"] + new["tools"], TOOL, MAX_TOOLS),
              "gotchas": _list(old["gotchas"] + new["gotchas"], GOTCHA, MAX_GOTCHAS)}
    return _write(owner, card_id, merged, source=source)


def _write(owner, card_id, fields, *, source=None, status=None, bump=True) -> dict:
    card = _clean(fields)
    with _db() as conn:
        r = conn.execute("SELECT * FROM cards WHERE owner=? AND id=?", (owner, card_id)).fetchone()
        if r is None:
            raise NotFound("No such card.")
        new_source = json.dumps(_source(source)) if source else r["source"]
        conn.execute("UPDATE cards SET title=?, when_to_use=?, steps=?, tools=?, gotchas=?, source=?, status=?, updated=?, revision=revision+? WHERE rid=?",
                     (card["title"], card["when_to_use"], json.dumps(card["steps"]), json.dumps(card["tools"]), json.dumps(card["gotchas"]),
                      new_source, status or r["status"], time.time(), 1 if bump else 0, r["rid"]))
        if (status or r["status"]) == "retired":
            conn.execute("DELETE FROM cards_fts WHERE rowid=?", (r["rid"],))
        else:
            _index(conn, r["rid"], card)
    return get(owner, card_id)


def edit(owner: str, card_id: str, fields: dict, *, expected_revision: Optional[int] = None) -> dict:
    """The person edits a card. Their own edit is trusted text (still scrubbed); it does not change who can find it."""
    owner = _owner(owner)
    old = get(owner, card_id)
    if expected_revision is not None and expected_revision != old["revision"]:
        err = KnowHowError("This card changed since you opened it.")
        err.status = 409
        raise err
    merged = {k: fields.get(k, old[k]) for k in ("title", "when_to_use", "steps", "tools", "gotchas")}
    return _write(owner, card_id, merged, source={**old["source"], "kind": old["source"].get("kind", "chat")})


def set_status(owner: str, card_id: str, status: str) -> dict:
    owner = _owner(owner)
    if status not in STATUSES:
        raise KnowHowError("Unknown status.")
    old = get(owner, card_id)
    if status == "active":
        with _db() as conn:
            conn.execute("UPDATE cards SET tainted=0 WHERE owner=? AND id=?", (owner, card_id))
    if status in LIVE:
        with _db() as conn:
            if old["status"] == "retired":
                _make_room(conn, owner)
    return _write(owner, card_id, old, status=status, bump=False)


def approve(owner: str, card_id: str) -> dict:
    """The person lets a waiting card be found. A card whose bot keeps its learning private becomes private. When it
    repeats a card already visible to the same people, it updates that card instead of standing beside it."""
    owner = _owner(owner)
    old = get(owner, card_id)
    if old["status"] != "waiting":
        return old
    status = "private" if old["bot_id"] and bot_mode(owner, old["bot_id"]) == "private" else "active"
    twin = find_similar(owner, old["title"], old["when_to_use"],
                        accept=lambda c: c["id"] != card_id and same_audience(c, status, old["bot_id"]))
    if twin is not None:
        out = merge_into(owner, twin["id"], old, source=old["source"])
        _drop(owner, card_id)
        return out
    return set_status(owner, card_id, status)


def retire(owner: str, card_id: str) -> dict:
    owner = _owner(owner)
    old = get(owner, card_id)
    if old["status"] == "retired":
        return old
    out = set_status(owner, card_id, "retired")
    with _db() as conn:
        conn.execute("UPDATE cards SET was=? WHERE owner=? AND id=?", (old["status"], owner, card_id))
    return out


def restore(owner: str, card_id: str) -> dict:
    """A retired card goes back to what it was: a private one to its own bot, one never approved to waiting. Restoring
    never shares a card with more chats and bots than could find it before; a card that is not retired is unchanged."""
    owner = _owner(owner)
    old = get(owner, card_id)
    if old["status"] != "retired":
        return old
    with _db() as conn:
        r = conn.execute("SELECT was, tainted FROM cards WHERE owner=? AND id=?", (owner, card_id)).fetchone()
    was = r["was"] if r["was"] in LIVE else "private" if old["bot_id"] else "active"
    if r["tainted"]:
        was = "waiting"
    elif was == "active" and old["bot_id"] and bot_mode(owner, old["bot_id"]) == "private":
        was = "private"
    return set_status(owner, card_id, was)


def forget(owner: str, card_id: str) -> dict:
    """Remove the card and its index row for good, and remember its fingerprint so it is not learned again."""
    owner = _owner(owner)
    with _db() as conn:
        r = conn.execute("SELECT rid, title FROM cards WHERE owner=? AND id=?", (owner, card_id)).fetchone()
        if r is None:
            raise NotFound("No such card.")
        conn.execute("DELETE FROM cards_fts WHERE rowid=?", (r["rid"],))
        conn.execute("DELETE FROM cards WHERE rid=?", (r["rid"],))
        conn.execute("INSERT OR REPLACE INTO forgotten(owner, fp, at) VALUES(?,?,?)", (owner, fingerprint(r["title"]), time.time()))
    return {"forgotten": card_id}


def forget_all(owner: str) -> int:
    owner = _owner(owner)
    with _db() as conn:
        rows = conn.execute("SELECT rid, title FROM cards WHERE owner=?", (owner,)).fetchall()
        for r in rows:
            conn.execute("DELETE FROM cards_fts WHERE rowid=?", (r["rid"],))
            conn.execute("INSERT OR REPLACE INTO forgotten(owner, fp, at) VALUES(?,?,?)", (owner, fingerprint(r["title"]), time.time()))
        conn.execute("DELETE FROM cards WHERE owner=?", (owner,))
    return len(rows)


def _drop(owner: str, card_id: str) -> None:
    """Delete a row and its index entry without a forgotten mark (a merged-away card)."""
    with _db() as conn:
        r = conn.execute("SELECT rid FROM cards WHERE owner=? AND id=?", (owner, card_id)).fetchone()
        if r is not None:
            conn.execute("DELETE FROM cards_fts WHERE rowid=?", (r["rid"],))
            conn.execute("DELETE FROM cards WHERE rid=?", (r["rid"],))


def merge_cards(owner: str, keep_id: str, drop_id: str) -> dict:
    """The person says two cards are one: the kept card takes the other's tools and gotchas and its use count."""
    owner = _owner(owner)
    if keep_id == drop_id:
        raise KnowHowError("Pick two different cards.")
    keep, drop = get(owner, keep_id), get(owner, drop_id)
    if not same_audience(drop, keep["status"], keep["bot_id"]):
        # Merging would show one card's words to chats and bots that cannot find it now, or skip its approval.
        raise KnowHowError("These two are not shared with the same chats and bots. Approve or restore one first.")
    merged = {"title": keep["title"], "when_to_use": keep["when_to_use"], "steps": keep["steps"],
              "tools": _list(keep["tools"] + drop["tools"], TOOL, MAX_TOOLS),
              "gotchas": _list(keep["gotchas"] + drop["gotchas"], GOTCHA, MAX_GOTCHAS)}
    _write(owner, keep_id, merged)
    with _db() as conn:
        conn.execute("UPDATE cards SET used=used+? WHERE owner=? AND id=?", (drop["times_used"], owner, keep_id))
    _drop(owner, drop_id)
    return get(owner, keep_id)


def record_use(owner: str, card_id: str, result: Optional[str] = None) -> None:
    with _db() as conn:
        conn.execute("UPDATE cards SET used=used+?, last_used=?, last_result=COALESCE(?, last_result) WHERE owner=? AND id=?",
                     (1 if result in (None, "worked") else 0, time.time(), result if result in RESULTS else None, _owner(owner), card_id))


def record_result(owner: str, card_id: str, result: str) -> None:
    if result not in RESULTS:
        raise KnowHowError("Unknown result.")
    with _db() as conn:
        conn.execute("UPDATE cards SET last_result=?, updated=? WHERE owner=? AND id=?", (result, time.time(), _owner(owner), card_id))


def export(owner: str) -> dict:
    """Everything the person has taught Kairos, as plain data they can keep."""
    cards = list_cards(owner)
    return {"format": "kairos-know-how", "version": 1, "exported_at": time.time(), "cards": cards}


def stats(owner: str) -> dict:
    cards = list_cards(owner)
    counts = {s: sum(1 for c in cards if c["status"] == s) for s in STATUSES}
    return {"counts": counts, "limits": {"live": MAX_LIVE, "card_chars": CARD_CHARS}}


# -- finding --------------------------------------------------------------------------------------------------

MIN_SHARED, MIN_SCORE = 2, 0.5


def visible_to(card: dict, viewer: Optional[dict]) -> bool:
    """Who may be shown a card: an active one by anyone of the owner, a private one by its own bot only; waiting and
    retired ones by nobody."""
    viewer = viewer or {}
    if card["status"] == "active":
        return True
    return card["status"] == "private" and bool(viewer.get("bot_id")) and card["bot_id"] == viewer["bot_id"]


_FILE_NAME = re.compile(r"(?<![\w.])[\w-]+\.[a-z][a-z0-9]{1,4}(?!\w)", re.IGNORECASE)


def _other_files(query: str, card: dict) -> bool:
    """The request names files and the card is about different ones: "run stock.py" is not the card for prices.py,
    however many everyday words the two share (live test, 2026-12-21)."""
    asked = {f.casefold() for f in _FILE_NAME.findall(query or "")}
    known = {f.casefold() for f in _FILE_NAME.findall(_text_of(card))}
    return bool(asked and known and not asked & known)


def search(owner: str, query: str, viewer: Optional[dict] = None, limit: int = 2, min_score: float = MIN_SCORE) -> list:
    """Local search only. A card matches when it shares at least two words with the request and at least half of the
    request's words. Returns (card, score) best first."""
    owner = _owner(owner)
    wanted = terms(query)
    if len(wanted) < MIN_SHARED:
        return []
    match = " OR ".join(f'"{w}"' for w in wanted[:12])
    out = []
    with _db() as conn:
        try:
            rids = [r[0] for r in conn.execute("SELECT rowid FROM cards_fts WHERE cards_fts MATCH ? ORDER BY bm25(cards_fts) LIMIT 12", (match,))]
        except sqlite3.OperationalError:
            return []
        for rid in rids:
            r = conn.execute("SELECT * FROM cards WHERE rid=? AND owner=?", (rid, owner)).fetchone()
            if r is None:
                continue
            card = _row(r)
            if not visible_to(card, viewer) or _other_files(query, card):
                continue
            have = set(terms(_text_of(card)))
            shared = len([w for w in wanted if w in have])
            score = shared / len(wanted)
            if shared >= MIN_SHARED and score >= min_score:
                out.append((card, score))
    out.sort(key=lambda x: (-x[1], -x[0]["times_used"]))
    return out[:limit]
