"""Where an inline comment on a file points, and whether it still points there (2.4.0, stage 3, Chat §2).

A comment is made on lines of one version of a file. Its anchor keeps that version's blob id (the same id the
workspace's changes use, file_checkpoints.blob_oid), the line range, the selected lines' text and up to three lines
on each side. Before the comment is sent with a request, check() compares the anchor with the file as it is now:

- "same": the file is the version the comment was made on;
- "moved": the file changed, and the selected lines with their context occur exactly once elsewhere, so the range
  follows them (the comment can go as is, with its new line numbers);
- "changed": the selected lines are gone, changed, or occur more than once with that context. Nothing is guessed:
  the person re-anchors or dismisses the comment.

The anchor and check functions are pure; for_file() and check_files() read through chat_workspace.read_file
(owner only, confined to the chat's roots) for the two routes in routes/chat_workspace_routes.py, behind the host
feature `line_comment_anchors` (on by default). Nothing here writes a file. The blob id is of the file's text as
the workspace decodes it, so it equals the workspace's revision for a UTF-8 file.
"""
import hashlib
from typing import Optional

CONTEXT = 3
MAX_LINES = 400


def blob_id(text: str) -> str:
    from core import file_checkpoints
    return file_checkpoints.blob_oid(text.encode("utf-8"))


def _lines(text: str) -> list[str]:
    return text.splitlines()


def anchor(text: str, start: int, end: int, *, path: str) -> dict:
    """The anchor of lines start..end (1-based, inclusive) of this version of the file."""
    lines = _lines(text)
    if not (1 <= start <= end <= len(lines)) or end - start + 1 > MAX_LINES:
        raise ValueError("The lines are outside the file or too many.")
    selected = lines[start - 1:end]
    return {"path": path, "base": blob_id(text), "start": start, "end": end,
            "selected": selected, "before": lines[max(start - 1 - CONTEXT, 0):start - 1],
            "after": lines[end:end + CONTEXT],
            "digest": hashlib.sha256("\n".join(selected).encode("utf-8")).hexdigest()[:16]}


def _matches(lines: list[str], found: dict) -> list[int]:
    block = found["before"] + found["selected"] + found["after"]
    offset = len(found["before"])
    width = len(block)
    return [i + offset for i in range(len(lines) - width + 1) if lines[i:i + width] == block]


def check(found: dict, text: str) -> dict:
    """"same", "moved" with the new range, or "changed" (never a guess)."""
    if blob_id(text) == found.get("base"):
        return {"status": "same", "start": found["start"], "end": found["end"]}
    lines = _lines(text)
    hits = _matches(lines, found)
    if len(hits) == 1:
        start = hits[0] + 1
        return {"status": "moved", "start": start, "end": start + len(found["selected"]) - 1}
    reason = "more than one place matches" if hits else "the lines or the lines around them changed"
    return {"status": "changed", "reason": reason}


def batch(anchors: list[dict], read) -> list[dict]:
    """Check several comments for one request. read(path) gives the file's text now, or None when it is gone."""
    out = []
    for found in anchors:
        text: Optional[str] = read(found["path"])
        out.append({"status": "changed", "reason": "the file is gone"} if text is None else check(found, text))
    return out


def _text_of(session, root_id, path) -> Optional[str]:
    from services import chat_workspace
    try:
        found = chat_workspace.read_file(session, root_id, path)
    except (FileNotFoundError, KeyError, ValueError, OSError):
        return None
    if found.get("binary") or found.get("too_large"):
        return None
    return found.get("content", "")


def _same_folder(session, root_id, folder) -> None:
    from services import chat_workspace
    if folder is not None:
        with chat_workspace._root(session, root_id) as root:
            chat_workspace.same_folder(root, folder)


def for_file(session, root_id, path: str, start: int, end: int, folder=None) -> dict:
    """The anchor of lines start..end of the file as it is now (the server makes it; a client never supplies one)."""
    _same_folder(session, root_id, folder)
    text = _text_of(session, root_id, path)
    if text is None:
        raise ValueError("This file cannot take line comments (missing, binary or too large).")
    return anchor(text, start, end, path=path)


def check_files(session, root_id, anchors: list[dict], folder=None) -> list[dict]:
    _same_folder(session, root_id, folder)
    return batch(anchors, lambda path: _text_of(session, root_id, path))
