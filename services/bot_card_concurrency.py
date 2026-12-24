"""Independent reads side by side, overlapping writes one at a time by artifact revision (2.4.0, Bots §2; host
feature `card_write_serialize`, off by default).

A delegating bot may name the artifacts a card will write (`writes` on coordinate_bots: full paths of files or
folders). Cards that name none only read, and run side by side within the board's lanes and the one-card-per-bot
rule (core/task_scheduler.py), so nothing changes for them. A card whose writes overlap a running card's writes waits
until that card finishes (`startable`).

Each written artifact has a revision in a small ledger (the assignment database, table `artifact_revisions`). A
claim records the revisions it starts from; a finish whose artifacts moved on since (another writer, or the person
through `note_write`) is refused, and the card goes back to Ready to redo its change on the new revision instead of
overwriting it. A finish that is accepted bumps each artifact's revision.
"""
import os
import time
from typing import Optional

FEATURE = "card_write_serialize"
MAX_WRITES = 20
RUNNING = ("running",)


class Refused(ValueError):
    pass


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def _norm(path: str) -> str:
    return os.path.normcase(os.path.realpath(path))


def writes_for(value) -> Optional[list[str]]:
    """The normalized artifact list for a new card, None when there is none or the feature is off."""
    if not enabled() or value in (None, "", []):
        return None
    if not isinstance(value, (list, tuple)) or len(value) > MAX_WRITES:
        raise Refused(f"name up to {MAX_WRITES} files or folders the work writes.")
    out = []
    for item in value:
        if not isinstance(item, str) or not os.path.isabs(item.strip()) or len(item) > 1000:
            raise Refused("each artifact the work writes must be a full path.")
        out.append(_norm(item.strip()))
    return list(dict.fromkeys(out))


def overlap(a, b) -> bool:
    for x in a or []:
        for y in b or []:
            if x == y or x.startswith(y.rstrip(os.sep) + os.sep) or y.startswith(x.rstrip(os.sep) + os.sep):
                return True
    return False


def startable(card: dict, cards=None) -> bool:
    """Whether this card may start now: True for a card that writes nothing, or while the feature is off."""
    if not enabled() or not card.get("writes"):
        return True
    if cards is None:
        from services.task_service import task_service
        cards = task_service.list_tasks()
    for other in cards:
        if other.get("id") == card.get("id") or other.get("schedule_kind") != "card":
            continue
        if other.get("status") in RUNNING and overlap(card["writes"], other.get("writes")):
            return False
    return True


def _table(db) -> None:
    db.execute("CREATE TABLE IF NOT EXISTS artifact_revisions (path TEXT PRIMARY KEY, revision INTEGER NOT NULL, "
               "by TEXT, at REAL NOT NULL)")


def revision(path: str) -> int:
    from core import bot_assignments
    with bot_assignments._db() as db:
        _table(db)
        row = db.execute("SELECT revision FROM artifact_revisions WHERE path=?", (_norm(path),)).fetchone()
    return int(row[0]) if row else 0


def revisions(paths) -> dict:
    return {p: revision(p) for p in paths or []}


def note_write(path: str, by: str, *, now: Optional[float] = None) -> int:
    """An artifact changed (a card's accepted finish, or a person): its revision goes up by one."""
    from core import bot_assignments
    now = time.time() if now is None else now
    path = _norm(path)
    with bot_assignments._db() as db:
        _table(db)
        db.execute("INSERT INTO artifact_revisions VALUES(?,1,?,?) ON CONFLICT(path) DO UPDATE SET "
                   "revision=revision+1, by=excluded.by, at=excluded.at", (path, by, now))
        return int(db.execute("SELECT revision FROM artifact_revisions WHERE path=?", (path,)).fetchone()[0])


def note_claim(card: dict) -> None:
    if enabled() and card.get("writes"):
        card["write_base"] = revisions(card["writes"])


def finish_conflict(card: dict) -> Optional[str]:
    """Why this finish would overwrite a newer revision, or None. With no conflict the card's artifacts move on."""
    if not enabled() or not card.get("writes"):
        return None
    base = card.get("write_base") or {}
    now = revisions(card["writes"])
    moved = [p for p in card["writes"] if now.get(p, 0) != base.get(p, 0)]
    if moved:
        return ("These changed after this card started, so its result was not taken: "
                + ", ".join(os.path.basename(p) or p for p in moved) + ". Redo the change on the new version.")
    for path in card["writes"]:
        note_write(path, f"card:{card.get('id')}")
    card.pop("write_base", None)
    return None
