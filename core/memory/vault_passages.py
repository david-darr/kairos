"""The vault by passage: what search_vault answers with (host feature `vault_passages`).

core/memory/vault.py ranks whole notes and gives a snippet, so a model has to read the note: up to 60,000 characters for one
sentence. Here the index holds passages (a heading's section, long ones in pieces), each with its note's name, aliases, tags and
date, and an answer is the passages themselves with their source, under LIMIT characters whatever was asked.

The links between notes are used twice. A passage often answers half a question and links to the note with the other half ("the
electrician is [[...]]"): the best passage of a linked note comes along when it has words the first one lacks. And the answer
names the notes one step away, which a second look (`note=`) opens.

A file of its own beside the note index, in the account's memory folder; it can be deleted and is made again. It is brought up
to date on a thread of its own: by the scheduler (`tick`), and by each look, which waits for it WAIT seconds at most and then
answers with what is there. Reading never changes the vault. No model and no download: words, their stems (English), and nothing cleverer. scripts/vault_exam.py measures it.
"""
import contextvars
import hashlib
import logging
import math
import os
import re
import sqlite3
import threading
import time
from contextlib import closing
from datetime import date
from typing import Optional

from core import vault_graph
from core.memory.vault import VaultMemory, index_dir

logger = logging.getLogger(__name__)

LIMIT = 2_850        # characters of one answer; with the fence around it (core/vault_tools.py) 3,200, about 800 tokens
PIECE = 700          # a longer section is cut at a paragraph or a sentence
MOST = 5             # passages in one answer
PER_NOTE = 2
FOLLOWED = 2         # passages that came along a link
FEW_LINKS = 2        # a passage with more links than this is a list, and no one of them is meant
CLOSE = 0.34         # the share of what was asked (rare words count more) that a passage must have, or the answer says it is unsure
UNSURE = 3           # passages in an unsure answer
FAINT = 0.45         # a passage this much weaker than the best one is left out
OTHER = 0.5          # what one of the other words is worth beside one of the question's
NOTE = 0.25          # what a word is worth that stands elsewhere in the passage's note
TIE = 0.1            # how much the usual text rank (bm25: where the word stands, how long the passage is) adds
LINKS = 300          # characters of linked names
WAIT = 0.1           # seconds a look waits for the notes changed since; 5,000 notes compare in 0.02
FIRST_WAIT = 3.0     # the same while the index is still empty: just installed, or a new vault
EVERY = 60.0         # seconds between two looks of the scheduler at the folder, longer for a slow one
BATCH = 40           # notes read before the others may look
_SCHEMA = """
CREATE TABLE IF NOT EXISTS notes (path TEXT PRIMARY KEY, mtime REAL NOT NULL, size INTEGER NOT NULL, names TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS passages (id INTEGER PRIMARY KEY, path TEXT NOT NULL, heading TEXT NOT NULL, body TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS passages_path ON passages (path);
CREATE TABLE IF NOT EXISTS links (path TEXT NOT NULL, passage INTEGER NOT NULL, target TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS links_path ON links (path);
CREATE VIRTUAL TABLE IF NOT EXISTS words USING fts5 (title, names, heading, body, tokenize = 'porter unicode61');
"""
_RANK = "bm25(words, 4.0, 3.0, 3.0, 1.0)"
_SMALL = frozenset("""a about an and any are as at be been before but by can could did do does for from had has have how i if in into is it its
just made make me my no not note notes of on or our should so some than that the their them then there these they this those to up us was we were what
when where which who whose why will with would you your""".split())
_HEADING = re.compile(r"^#{1,6}[ \t]+(.+?)[ \t#]*$")
_FENCE = re.compile(r"^\s*(```|~~~)")
_DAY = re.compile(r"(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)")


def _names(path: str, front: dict) -> str:
    """What else a note is called: its aliases and tags, and a date in its name as people say it."""
    said = [v for key in ("aliases", "alias", "tags", "tag") for v in (front.get(key) if isinstance(front.get(key), list) else [front.get(key)]) if v]
    found = _DAY.search(path.rsplit("/", 1)[-1])
    if found:
        try:
            day = date(*map(int, found.groups()))
            said.append(f"{day.day} {day:%B %b %Y %A}")
        except ValueError:
            pass
    return " ".join(map(str, said))


def _pieces(text: str) -> list[str]:
    """A section in pieces of PIECE characters at most, cut where a paragraph, a line, a sentence or at worst a word ends."""
    out = []
    text = text.strip()
    while len(text) > PIECE:
        cut = next((at + len(end) for end in ("\n\n", "\n", ". ", " ") if (at := text.rfind(end, PIECE // 3, PIECE)) > 0), PIECE)
        out.append(text[:cut].strip())
        text = text[cut:].strip()
    return [p for p in [*out, text] if p]


def split(text: str) -> list[tuple[str, str]]:
    """[(heading, piece)] of a note's body; the words before the first heading have none."""
    sections, fence = [("", [])], ""
    for line in text.splitlines():
        mark = _FENCE.match(line)
        if mark and fence in ("", mark.group(1)):
            fence = "" if fence else mark.group(1)
        head = None if fence or mark else _HEADING.match(line)
        if head:
            sections.append((head.group(1).strip(), []))
        else:
            sections[-1][1].append(line)
    # A heading with nothing under it still says something, so it stays as a passage of its own.
    return [(head, piece) for head, lines in sections for piece in (_pieces("\n".join(lines)) or ([head] if head else []))]


def _terms(words: str) -> list[str]:
    found = [re.sub(r"^(\d{1,2})(?:st|nd|rd|th)$", r"\1", w) for w in re.findall(r"\w+", re.sub(r"['’]s\b", "", words.lower()))]
    return list(dict.fromkeys([w for w in found if w not in _SMALL and (len(w) > 1 or w.isdigit() or ord(w) > 127)] or found))[:16]


class _Connection(sqlite3.Connection):
    """With what one look has found out about its words, which it asks again for each linked note."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.having: dict[str, set] = {}


class VaultPassages:
    _instances: dict = {}
    _instances_lock = threading.Lock()

    @classmethod
    def for_dir(cls, vault_dir: str) -> "VaultPassages":
        key = (os.path.realpath(vault_dir), index_dir())
        with cls._instances_lock:
            if key not in cls._instances:
                cls._instances[key] = cls(*key)
            return cls._instances[key]

    def __init__(self, vault_dir: str, folder: str):
        self.notes = VaultMemory(vault_dir, folder)   # the same notes, the same folders left out
        self.vault_dir = self.notes.vault_dir
        digest = hashlib.sha1(self.vault_dir.lower().encode("utf-8")).hexdigest()[:12]
        self.db_path = os.path.join(folder, f"vault-passages-{digest}.db")
        self._lock = threading.Lock()
        self._thread: Optional[threading.Thread] = None
        self._links: Optional[tuple] = None
        self.seen_at, self.took = float("-inf"), 0.0    # when the folder was last compared, and how long that took
        self.behind = 0                                 # notes not read yet

    # -- keeping up with the folder --

    def _connect(self) -> sqlite3.Connection:
        os.makedirs(os.path.dirname(self.db_path), exist_ok=True)
        conn = sqlite3.connect(self.db_path, factory=_Connection)
        try:
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA journal_mode = WAL")   # a look and the catching up do not wait for each other
            conn.executescript(_SCHEMA)
        except sqlite3.Error:
            conn.close()
            raise
        return conn

    def _start(self) -> threading.Thread:
        """The thread that catches up: the one that runs, or a new one."""
        with self._lock:
            if self._thread is None or not self._thread.is_alive():
                self._thread = threading.Thread(target=self._catch_up, name="vault-passages", daemon=True)
                self._thread.start()
            return self._thread

    def _catch_up(self) -> None:
        for last in (False, True):
            try:
                began = time.monotonic()
                with closing(self._connect()) as conn:
                    self.refresh(conn)
                self.seen_at, self.took = time.monotonic(), time.monotonic() - began
                return
            except Exception as e:  # noqa: BLE001  a thread's own end: the next look tries again
                if last or not self._throw_away(e):
                    logger.warning("the vault's passage index could not be brought up to date (%s)", e)
                    return

    def _throw_away(self, error: Exception) -> bool:
        """A damaged index holds nothing that is not in the notes, so it is made again. Anything else, a busy file say, is not damage."""
        if getattr(error, "sqlite_errorcode", None) not in (sqlite3.SQLITE_CORRUPT, sqlite3.SQLITE_NOTADB):
            return False
        logger.warning("the vault's passage index is damaged and made again (%s)", error)
        self._links = None
        try:
            for end in ("", "-wal", "-shm"):
                if os.path.exists(self.db_path + end):
                    os.remove(self.db_path + end)
        except OSError:
            return False
        return True

    def keep_up(self) -> None:
        """For the scheduler: look at the folder again when it is time. A folder that takes long to list (a network drive) is asked less."""
        if self.notes.is_available() and time.monotonic() - self.seen_at >= max(EVERY, 200 * self.took):
            self._start()

    def _forget(self, conn, path: str) -> None:
        conn.execute("DELETE FROM words WHERE rowid IN (SELECT id FROM passages WHERE path = ?)", (path,))
        for table in ("passages", "links", "notes"):
            conn.execute(f"DELETE FROM {table} WHERE path = ?", (path,))

    def _learn(self, conn, path: str, meta: tuple) -> None:
        try:
            with open(os.path.join(self.vault_dir, path), encoding="utf-8-sig", errors="ignore") as f:
                text = f.read()
        except OSError:
            return          # held by a sync tool, say: what was known of it stays, and the next look tries again
        self._forget(conn, path)
        block, body = vault_graph.split_frontmatter(text)
        title, names = os.path.basename(path)[:-3], _names(path, vault_graph.parse_frontmatter(block))
        for heading, piece in split(body) or [("", "")]:
            row = conn.execute("INSERT INTO passages (path, heading, body) VALUES (?, ?, ?)", (path, heading, piece)).lastrowid
            conn.execute("INSERT INTO words (rowid, title, names, heading, body) VALUES (?, ?, ?, ?, ?)", (row, title, names, heading, piece))
            targets = {vault_graph.parse_wikilink(m.group(2))[0] for m in vault_graph._WIKILINK_RE.finditer(vault_graph._link_text(piece))}
            conn.executemany("INSERT INTO links (path, passage, target) VALUES (?, ?, ?)", [(path, row, t) for t in sorted(targets) if t])
        conn.execute("INSERT INTO notes (path, mtime, size, names) VALUES (?, ?, ?, ?)", (path, *meta, names))

    def refresh(self, conn) -> None:
        on_disk, unseen = self.notes._notes_on_disk()
        known = {r["path"]: (r["mtime"], r["size"]) for r in conn.execute("SELECT path, mtime, size FROM notes")}
        gone = self.notes.gone(known, on_disk, unseen)
        changed = sorted((p for p, meta in on_disk.items() if known.get(p) != meta), key=lambda p: -on_disk[p][0])   # the newest first
        self.behind = len(changed)
        for at in range(0, max(len(changed), 1 if gone else 0), BATCH):
            with conn:
                for path in gone if not at else []:
                    self._forget(conn, path)
                for path in changed[at:at + BATCH]:
                    self._learn(conn, path, on_disk[path])
                conn.execute(f"PRAGMA user_version = {conn.execute('PRAGMA user_version').fetchone()[0] % 2_000_000_000 + 1}")
            self.behind = max(len(changed) - at - BATCH, 0)
            if self.behind:
                time.sleep(0.01)

    def _link_maps(self, conn) -> tuple:
        """(the notes' names, note -> the notes that link to it), kept until the index changes."""
        version = conn.execute("PRAGMA user_version").fetchone()[0]
        held = self._links
        if held is None or held[0] != version:
            index, back = vault_graph.LinkIndex([r["path"] for r in conn.execute("SELECT path FROM notes")]), {}
            for r in conn.execute("SELECT DISTINCT path, target FROM links"):
                back.setdefault(index.resolve(r["target"])[1], []).append(r["path"])
            held = self._links = (version, index, back)
        return held[1], held[2]

    # -- looking --

    def _ranked(self, conn, words: str, other: str = "", only: Optional[str] = None) -> list[dict]:
        """Passages with any of the words, best first, each with `share`: how much of what was asked it has. A rare word is worth
        more; the other words are worth half, and one the vault does not know at all counts against nothing. What the rest of
        its note has counts a little too: a passage says "it", the note said what."""
        asked = _terms(words)
        terms = {**{t: OTHER for t in _terms(other)}, **{t: 1.0 for t in asked}}
        total = conn.execute("SELECT count(*) FROM passages").fetchone()[0]
        quoted = {t: '"' + t.replace('"', '""') + '"' for t in terms}
        for t, q in quoted.items():
            if t not in conn.having:
                conn.having[t] = {r[0] for r in conn.execute("SELECT rowid FROM words WHERE words MATCH ?", (q,))}
        having = conn.having
        worth = {t: terms[t] * math.log(1 + (total - len(rows) + 0.5) / (len(rows) + 0.5)) for t in terms for rows in (having[t],) if rows or t in asked}
        whole = sum(worth[t] for t in asked)
        found = {t for t in worth if having[t]}
        if not whole or not found:
            return []
        # Ranked first and only then joined: the text of every match would be fetched otherwise.
        rows = conn.execute(f"""SELECT p.id, p.path, p.heading, p.body, best.score AS rank FROM (
                                    SELECT rowid AS id, {_RANK} AS score FROM words WHERE words MATCH ?
                                    {'AND rowid IN (SELECT id FROM passages WHERE path = ?)' if only else ''} ORDER BY score LIMIT 200) best
                                JOIN passages p ON p.id = best.id ORDER BY best.score""",
                            (" OR ".join(quoted[t] for t in found), *([only] if only else []))).fetchall()
        in_note: dict[str, set] = {}
        for r in rows:
            in_note.setdefault(r["path"], set()).update(t for t in found if r["id"] in having[t])
        out = []
        for r in rows:
            has = {t for t in found if r["id"] in having[t]}
            mine, near = sum(worth[t] for t in has), sum(worth[t] for t in in_note[r["path"]] - has)
            out.append({"id": r["id"], "path": r["path"], "heading": r["heading"], "body": r["body"], "share": mine / whole,
                        "score": mine + NOTE * near - r["rank"] * TIE, "has": frozenset(has), "missing": [t for t in terms if t in found and t not in has]})
        # Asked for a whole note ("what did I do on 21 May") all its passages have the same words: then it is read from the top.
        same: dict[tuple, list] = {}
        for p in out:
            same.setdefault((p["path"], p["has"]), []).append(p)
        for group in same.values():
            for p, score in zip(sorted(group, key=lambda p: p["id"]), sorted((p["score"] for p in group), reverse=True)):
                p["score"] = score
        return sorted(out, key=lambda p: (-p["score"], p["id"]))

    def _targets(self, conn, index, where: str, value) -> list[str]:
        found = [index.resolve(r["target"])[1] for r in conn.execute(f"SELECT DISTINCT target FROM links WHERE {where} = ?", (value,))]
        return [p for p in dict.fromkeys(found) if p]

    def _along_links(self, conn, index, first: list[dict], query: str, other: str) -> list[dict]:
        """For the two best passages, the passage of a linked note that has words they lack. The very best one's link says enough by
        itself, when it has not a whole list of them: there a passage with any of the words will do, or else the note's first."""
        out = []
        for source in first[:2]:
            linked = [t for t in self._targets(conn, index, "passage", source["id"]) if t != source["path"]]
            best = [hit for path in linked if source["missing"] for hit in self._ranked(conn, " ".join(source["missing"]), only=path)[:1]]
            if not best and source is first[0] and len(linked) <= FEW_LINKS:
                best = [hit for path in linked for hit in (self._ranked(conn, query, other, only=path) or self._of_note(conn, path))[:1]]
            for hit in sorted(best, key=lambda p: -p.get("share", 0))[:1]:
                out.append({**hit, "after": source["id"]})
        return out[:FOLLOWED]

    def _of_note(self, conn, path: str) -> list[dict]:
        return [dict(r) for r in conn.execute("SELECT id, path, heading, body FROM passages WHERE path = ? ORDER BY id", (path,))]

    def _neighbours(self, conn, index, paths: list[str]) -> list[str]:
        """The notes one step from these, there and back."""
        out = [t for path in paths for t in self._targets(conn, index, "path", path)]
        back = self._link_maps(conn)[1]
        for path in paths:
            out += back.get(path, [])
        return [p for p in dict.fromkeys(out) if p not in paths]

    def _find_note(self, conn, index, name: str) -> Optional[str]:
        wanted = name.strip().strip("[]").replace("\\", "/")
        found = index.resolve(wanted)[1]
        if found:
            return found
        for r in conn.execute("SELECT path, names FROM notes ORDER BY path"):
            if wanted and wanted.casefold() in r["names"].casefold():
                return r["path"]
        return None

    def answer(self, query: str, other_words: str = "", note: str = "", wait: Optional[float] = None) -> str:
        """What a model reads: passages with their source, then the names of the linked notes. Never over LIMIT characters.
        `wait`: how long it may wait for notes changed since the last look; 0 answers from the index as it is."""
        if not self.notes.is_available():
            return ""
        for last in (False, True):
            try:
                return self._answer(query, other_words, note, wait)
            except sqlite3.DatabaseError as e:
                if last or not self._throw_away(e):
                    raise
        return ""

    def _answer(self, query: str, other_words: str, note: str, wait: Optional[float]) -> str:
        with closing(self._connect()) as conn:
            if wait is None:
                wait = WAIT if conn.execute("SELECT 1 FROM notes LIMIT 1").fetchone() else FIRST_WAIT
            thread = self._start()
            if wait:
                thread.join(wait)
            index = self._link_maps(conn)[0]
            late = f"({self.behind:,} notes are not read yet; look again in a moment.)" if self.behind else ""
            text = self._found(conn, index, query, other_words, note)
            return "\n\n".join(t for t in (text[:LIMIT - len(late) - 2] if late else text, late) if t)

    def _found(self, conn, index, query: str, other_words: str, note: str) -> str:
        if note:
            path = self._find_note(conn, index, note)
            return self._one_note(conn, index, path, query, other_words) if path else f"No note is called {note[:120]!r}. Search without `note`."
        return self._everywhere(conn, index, query, other_words)

    def _everywhere(self, conn, index, query: str, other_words: str) -> str:
        order = self._ranked(conn, query, other_words)
        if not order:
            return ""
        sure = max(p["share"] for p in order[:MOST]) >= CLOSE
        shown, per_note = [], {}
        for hit in order:
            if hit["score"] < FAINT * order[0]["score"] or len(shown) == (MOST if sure else UNSURE):
                break
            if per_note.get(hit["path"], 0) < PER_NOTE:
                per_note[hit["path"]] = per_note.get(hit["path"], 0) + 1
                shown.append(hit)
        for hit in self._along_links(conn, index, shown, query, other_words):
            shown = [p for p in shown if p["id"] != hit["id"]]
            at = next((i for i, p in enumerate(shown) if p["id"] == hit["after"]), 0)
            shown.insert(at + 1, hit)
        return self._told(conn, index, shown, "" if sure else "No note clearly has this. The nearest:")

    def _one_note(self, conn, index, path: str, query: str, other_words: str) -> str:
        rows = self._of_note(conn, path)
        best = self._ranked(conn, query, other_words, only=path) if query.strip() else []
        ids = {p["id"] for p in best}
        heads = list(dict.fromkeys(r["heading"] for r in rows if r["heading"]))
        outline = f"{path} has: " + "; ".join(heads)[:400] if len(heads) > 1 else ""
        return self._told(conn, index, best + [r for r in rows if r["id"] not in ids], outline)

    def _told(self, conn, index, shown: list[dict], first: str = "") -> str:
        paths = list(dict.fromkeys(p["path"] for p in shown))
        names, used = [], 0
        for path in self._neighbours(conn, index, paths[:3]):
            name = os.path.basename(path)[:-3]
            if used + len(name) + 2 > LINKS:
                break
            names.append(name)
            used += len(name) + 2
        last = "Linked notes: " + ", ".join(names) if names else ""
        out, room = [first] if first else [], LIMIT - len(first) - len(last) - 4
        for p in shown:
            text = f"[{p['path']}" + (f" > {p['heading']}" if p["heading"] else "") + f"]\n{p['body']}"
            if len(text) + 2 > room:
                if out[1 if first else 0:]:
                    break
                text = text[:max(room - 5, 0)] + "..."
            out.append(text)
            room -= len(text) + 2
        return "\n\n".join([*out, last] if last else out)


def vault_passages(vault_dir: Optional[str] = None) -> VaultPassages:
    from core.vault import resolve_vault_dir
    return VaultPassages.for_dir(vault_dir or resolve_vault_dir())


_passes: dict[str, threading.Thread] = {}      # account -> its look at the folder that runs, or ran last


def tick() -> None:
    """The scheduler's: the current account's index follows its vault, so that no question has to wait for it. Everything that asks
    the disk is on a thread of its own, one at a time for each account: a share that is away takes long to say so."""
    from core import accounts, vault_tools
    if not vault_tools.enabled():
        return
    account = accounts.effective_account()
    if account in _passes and _passes[account].is_alive():
        return
    _passes[account] = threading.Thread(target=contextvars.copy_context().run, args=(_pass,), name="vault-look", daemon=True)
    _passes[account].start()


def _pass() -> None:
    try:
        from core.vault import chosen_vault_dir   # not resolve_vault_dir: that makes and fills a vault where there is none yet
        folder = chosen_vault_dir()
        if folder and os.path.isdir(folder):
            VaultPassages.for_dir(folder).keep_up()
    except Exception:  # noqa: BLE001  a thread's own end: the next tick tries again
        logger.exception("the vault's passage index could not be looked at")
