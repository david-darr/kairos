"""Keep the vault's task list and the app's Notes store as one memory.

David hit this live (2026-09-03): he asked the packaged app "any priorities?"
and it answered "none" from Notes/Calendar/Tasks — while his connected vault's
Active Priorities.md was full of real open work. Both halves were correct in
isolation and useless together. The model has vault file access, but the
structured stores every other feature reads (Notes tab, Home stats, the Daily
Brief, list_notes) knew nothing about the vault's contents.

This closes that gap at the data layer rather than by prompting harder:
Active Priorities.md is parsed on launch and its checkbox items become real
Notes, so every existing code path sees them with no further changes.

Mapping (the vault's own conventions, not a new format imposed on it):
    ## Heading          ->  note.project
    - [ ] item text     ->  note.text, completed=False
    - [x] item text     ->  note.text, completed=True

Safety properties, because this touches a user's real memory:
  - Reading is the default. The only write is flipping a single checkbox
    character on a line whose full text still matches exactly what was
    imported; if the line changed or moved, the write is skipped rather
    than guessed at.
  - Notes created here carry a `vault_source`. App-native notes are never
    touched by sync, and vault-sourced notes are never edited by the app
    except through that one checkbox write-back.
  - Re-running is idempotent: items are matched on (file, heading, line text
    with the checkbox ignored), so a second sync updates rather than
    duplicates, a tick made in the vault keeps the note, and the same line
    under two headings is two tasks.
  - A note the user deletes in the app stays hidden (not re-imported) for as
    long as its line is in the vault.
  - An item deleted from the vault removes its imported note, because the
    vault is the source of truth for anything it owns. App-native notes
    are unaffected. But only when the vault really is the one the note came
    from and was read properly: a missing, empty, unreadable or different
    folder never deletes anything (2026-11-06: a profile pointed at an empty
    folder, which the app seeds with a blank Active Priorities.md, lost 90
    notes this way; v2.2.0 has the same hole). Such notes are only marked
    `vault_source.unsynced` and come back to normal when their vault does.
"""
import logging
import os
import re
import time
from typing import Optional

from core.vault import resolve_vault_dir
from core.vault_graph import NoteRefused
from services.notes_service import notes_service

logger = logging.getLogger(__name__)

# Active Priorities.md describes itself as "the single master task list", so
# it's the one file synced by default. Kept as a list because a user whose
# vault splits tasks across a couple of files is a plausible next step.
TASK_FILES = ["Active Priorities.md"]

_CHECKBOX_RE = re.compile(r"^\s*[-*]\s+\[([ xX])\]\s+(.*)$")
_HEADING_RE = re.compile(r"^##\s+(.+?)\s*$")
_BOX_RE = re.compile(r"\[[ xX]\]")

# Placeholder text the seeded vault (and David's own file) uses for an empty
# section — never import it as a real task.
_EMPTY_MARKERS = {"nothing tracked yet.", "nothing tracked yet"}

DISPLAY_MAX = 180


def _display_text(raw: str) -> str:
    """Vault task lines can run to full paragraphs (David's own file has
    several hundred-word entries). Notes cards show text verbatim, so keep a
    readable summary for display while `vault_source.line` retains the exact
    original for matching and write-back."""
    text = raw.strip()
    if len(text) <= DISPLAY_MAX:
        return text
    cut = text[:DISPLAY_MAX]
    # Prefer breaking at a sentence end, then a word boundary.
    for sep in (". ", " — ", ", "):
        idx = cut.rfind(sep)
        if idx > DISPLAY_MAX // 2:
            return cut[:idx + (1 if sep == ". " else 0)].strip() + "…"
    idx = cut.rfind(" ")
    return (cut[:idx] if idx > 0 else cut).strip() + "…"


def parse_task_file(path: str, strict: bool = False) -> Optional[list[dict]]:
    """[{heading, line, text, completed}] for every checkbox item. An unreadable
    file is [] (None when strict, so the caller can tell it from an empty one)."""
    try:
        with open(path, "rb") as f:
            text = f.read().decode("utf-8")
    except (OSError, UnicodeDecodeError):
        return None if strict else []
    return _items(text)


def _items(text: str) -> list[dict]:
    """The checkbox items of a note's text. `at` is where the line starts, `nth` its place among equal lines under
    the same heading, so that of two equal tasks each keeps its own card and its own tick."""
    items: list[dict] = []
    equal: dict[tuple, int] = {}
    heading, at = "General", 0
    for whole in text.splitlines(keepends=True):
        start, line = at, whole.splitlines()[0]
        at += len(whole)
        heading_match = _HEADING_RE.match(line)
        if heading_match:
            heading = heading_match.group(1).strip()
            continue
        box = _CHECKBOX_RE.match(line)
        if not box:
            continue
        body = box.group(2).strip()
        if not body or body.lower() in _EMPTY_MARKERS:
            continue
        key = (heading, _norm_line(line))
        equal[key] = equal.get(key, -1) + 1
        items.append({
            "heading": heading,
            "line": line,          # exact original, for write-back matching
            "text": _display_text(body),
            "completed": box.group(1).lower() == "x",
            "nth": equal[key],
            "at": start,
        })
    return items


def _vault_tag(vault_dir: str) -> str:
    """Which vault a note was imported from, comparable across runs and spellings of the path."""
    return os.path.normcase(os.path.abspath(vault_dir))


def sync_from_vault() -> dict:
    """Import/refresh vault task items into Notes. Returns a summary dict."""
    vault_dir = resolve_vault_dir()
    tag = _vault_tag(vault_dir)
    summary = {"imported": 0, "updated": 0, "removed": 0, "unsynced": 0, "files": 0, "vault_dir": vault_dir}

    # Existing vault notes by (file, heading, line with the box ignored). Hidden
    # (dismissed) notes are included so a deleted item is not imported again.
    index: dict[tuple, list[dict]] = {}
    for note in notes_service.list_notes(include_dismissed=True):
        if note.get("vault_source"):
            index.setdefault(_note_key(note), []).append(note)
    # Equal lines: the first card belongs to the first line, and so on. Cards from before the place was kept go by age.
    for same in index.values():
        same.sort(key=lambda n: (n["vault_source"].get("nth", 0), n["created_at"]))
    matched: set[str] = set()
    legacy_matched = False   # a note imported before notes carried their vault matched this vault
    sources: dict[str, dict] = {}   # note id -> vault_source to store (tag, line, unsynced)
    good_files: set[str] = set()    # read fine and not empty: only these may remove notes
    for filename in TASK_FILES:
        path = os.path.join(vault_dir, filename)
        if not os.path.isfile(path):
            continue
        items = parse_task_file(path, strict=True)
        if items is None:
            logger.warning("vault_sync: %s is unreadable; leaving its notes alone", filename)
            continue
        summary["files"] += 1
        if items:
            good_files.add(filename)
        for item in items:
            candidates = index.get((filename, item["heading"], _norm_line(item["line"])))
            existing = candidates.pop(0) if candidates else None
            if existing is None:
                created = notes_service.create_note(
                    text=item["text"],
                    project=item["heading"],
                    vault_source={"file": filename, "line": item["line"], "heading": item["heading"], "vault": tag,
                                  **_place(item)},
                    completed=item["completed"],
                )
                matched.add(created["id"])
                summary["imported"] += 1
            else:
                matched.add(existing["id"])
                source = existing["vault_source"]
                if source.get("vault") is None:
                    legacy_matched = True
                # A tick made in the vault changes the line: keep the stored
                # original in step so the app's write-back still matches. The
                # vault tag follows the note to wherever its line was found.
                new_source = {k: v for k, v in source.items() if k not in ("unsynced", "nth")}
                new_source.update(line=item["line"], heading=item["heading"], vault=tag, **_place(item))
                if new_source != source:
                    sources[existing["id"]] = new_source
                if existing.get("dismissed"):
                    continue
                changed = {}
                if existing["text"] != item["text"]:
                    changed["text"] = item["text"]
                if existing["project"] != item["heading"]:
                    changed["project"] = item["heading"]
                if existing["completed"] != item["completed"]:
                    changed["completed"] = item["completed"]
                if changed:
                    # write_back=False: the vault already says this, echoing
                    # it back would be a redundant rewrite of the user's file.
                    notes_service.update_note(existing["id"], write_back=False, **changed)
                    summary["updated"] += 1

    # Anything previously imported that's no longer in the vault is gone from
    # the source of truth, so it goes here too, but only with evidence that
    # this is that vault and it was read properly. App-native notes (no
    # vault_source) are never considered. A note from a missing, unreadable or
    # empty file, from a different folder, or (older notes, which don't record
    # their vault) with nothing else matching this vault, is kept and marked
    # unsynced instead: a moved vault, or a setting pointing at an empty folder
    # (which the app seeds with a blank Active Priorities.md), must not wipe
    # them (2026-11-06; it did, in a rehearsal).
    for note in list(notes_service.list_notes(include_dismissed=True)):
        source = note.get("vault_source")
        if not source or note["id"] in matched:
            continue
        own = source.get("vault")
        belongs = own == tag or (own is None and legacy_matched)
        if source.get("file") in good_files and belongs:
            notes_service.delete_note(note["id"])
            summary["removed"] += 1
        elif not source.get("unsynced"):
            sources[note["id"]] = {**source, "unsynced": True}
            summary["unsynced"] += 1
    if sources:
        notes_service.set_vault_sources(sources)

    logger.info(
        "vault_sync: %d imported, %d updated, %d removed, %d unsynced from %d file(s)",
        summary["imported"], summary["updated"], summary["removed"], summary["unsynced"], summary["files"],
    )
    return summary


def write_back_completion(note: dict, completed: bool) -> bool:
    """Flip a single checkbox in the vault file to match the app.

    Deliberately narrow: it finds the line the card was imported from (of
    equal lines, the one in its place) and writes one character into the file that is there. Nothing
    else in it is touched (line endings, encoding, rights, links), no new
    file and no space is needed, and a program that keeps the note open does
    not stand in the way. If the line can't be found (the user edited or
    moved it in Obsidian), nothing is written and the next sync_from_vault()
    will reconcile from the vault instead of guessing.

    Raises vault_graph.NoteRefused when the note is there but cannot be
    written, after about half a second."""
    source = note.get("vault_source") or {}
    filename, original = source.get("file"), source.get("line")
    if not filename or not original:
        return False

    path = os.path.join(resolve_vault_dir(), filename)
    if not os.path.isfile(path):
        return False
    if not os.access(path, os.W_OK):
        raise NoteRefused(path, f"{filename} is read-only, so the tick was not saved.")
    for attempt in range(10):
        try:
            updated = _set_box(path, note, completed)
            break
        except PermissionError as problem:
            if attempt == 9:
                raise NoteRefused(path, f"{filename} is in use by another program, so the tick was not saved. "
                                        "Try again in a moment.") from problem
            time.sleep(0.05)
        except UnicodeDecodeError as problem:
            raise NoteRefused(path, f"{filename} is not saved as UTF-8 text, so the tick was not saved. "
                                    "Save the note as UTF-8, then tick it again.") from problem
        except NoteRefused:
            raise
        except OSError as problem:
            raise NoteRefused(path, f"{filename} could not be written, so the tick was not saved.") from problem
    if updated is None:
        logger.info("vault_sync: nothing to change in %s, skipping write-back", filename)
        return False

    # Keep the stored original in step, so a later toggle still matches.
    source["line"] = updated
    notes_service.update_note(note["id"], write_back=False, vault_source=source)
    logger.info("vault_sync: wrote a tick back to %s", filename)
    return True


def _set_box(path: str, note: dict, completed: bool) -> Optional[str]:
    """Put x or a space in the box of this card's line, in place, and return the line as it is now. None: no such line,
    or it already says so."""
    with open(path, "r+b", buffering=0) as f:
        text = f.read().decode("utf-8")
        item = _find(_items(text), note, path)
        if item is None or item["completed"] == completed:
            return None
        line = item["line"]
        box, mark = _BOX_RE.search(line).start() + 1, "x" if completed else " "
        f.seek(len((text[:item["at"]] + line[:box]).encode("utf-8")))
        f.write(mark.encode("ascii"))
        return line[:box] + mark + line[box + 1:]


def _find(items: list[dict], note: dict, path: str) -> Optional[dict]:
    """The card's own line: by its place among equal ones under its heading. Under another heading by now (renamed or
    moved in Obsidian): the only such line, and never one of several by guessing."""
    _, heading, line = _note_key(note)
    same = [i for i in items if _norm_line(i["line"]) == line]
    here = [i for i in same if i["heading"] == heading]
    if here:
        nth = note["vault_source"].get("nth", 0)
        return here[nth] if nth < len(here) else None
    if len(same) > 1:
        raise NoteRefused(path, f"{os.path.basename(path)} has this task more than once, under other headings than "
                                "before, so the tick was not saved. Sync the vault, then tick it again.")
    return same[0] if same else None


def _place(item: dict) -> dict:
    return {"nth": item["nth"]} if item["nth"] else {}


def _norm_line(line: str) -> str:
    return _BOX_RE.sub("[ ]", line, count=1)


def _note_key(note: dict) -> tuple:
    source = note["vault_source"]
    # Notes imported before the heading was stored carry it as their project.
    return (source.get("file"), source.get("heading", note.get("project")), _norm_line(source.get("line") or ""))


def sync_on_startup() -> None:
    """Called once from app.py's lifespan, for every account: each one's own
    vault into its own notes. Never raises: a malformed or unreadable vault
    must not stop the app from booting."""
    from core import accounts
    for account_id in accounts.all_accounts():
        try:
            with accounts.as_account(account_id):
                sync_from_vault()
        except Exception:
            logger.exception("vault_sync: startup sync failed for account %s", account_id)
