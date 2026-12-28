"""What one change request in a chat may touch, per kind of thing Kairos made (2.4.0 Chats §4, host feature
chat_scoped_edits; Designs/Chats spec "Asking for a change in it": "Only this paragraph changes").

The person points at a part and asks for a change. The scope says which part, and it is checked AFTER the model's
change is built and BEFORE it is saved: a change outside the part is refused, naming what it would have touched, and
nothing is saved.

    document   a paragraph, as lines `a-b` of the Markdown; the lines before and after it stay exactly as they were
    design     a layer (a board element's data-kd id), held when the person selects one layer in a design comment:
               only it and what is inside it change (and its parent's child list)
    video      shots or a range of a Studio project: core/video_scope.py's own scope, resolved and checked there
    code       a version (Run v4): the change becomes the next version; the shown one stays as it is

A scope comes from the person's request (the composer's make_change or design_comment reference), never from a model
argument. The turn owns it (`turn`): what that message's own references ask for is held in memory and lifted when the
turn ends, so the next message is free again and reading a reference (a preview, a size estimate) holds
nothing. It binds the model's changes only, never the person's own save or restore. A message with two or more requests
about the same thing is not limited to one of them.
"""
from __future__ import annotations

import threading
from contextlib import contextmanager
from typing import Optional

KINDS = ("paragraph", "layer", "shots", "version")
MAX_LINES = 400
_lock = threading.Lock()
_held: dict[tuple[str, str], dict] = {}   # (session id, make or design id) -> scope, for this chat's current turn


class ScopeError(ValueError):
    """A change outside what the person pointed at: the text says what and where. Nothing was saved."""


def validate(kind: str, scope) -> dict:
    """The scope as stored, from what a client sent. Raises ValueError for anything not exact."""
    if not isinstance(scope, dict):
        raise ValueError("Invalid scope")
    what = scope.get("kind")
    if what == "paragraph":
        a, b = scope.get("start"), scope.get("end")
        if kind != "document" or any(isinstance(n, bool) or not isinstance(n, int) for n in (a, b)) \
                or not 1 <= a <= b or b - a >= MAX_LINES:
            raise ValueError("Invalid paragraph scope")
        return {"kind": "paragraph", "start": a, "end": b}
    if what == "layer":
        layer, board = scope.get("layer"), scope.get("board")
        if kind != "design" or not isinstance(layer, str) or not 1 <= len(layer) <= 80 \
                or not isinstance(board, str) or len(board) > 80:
            raise ValueError("Invalid layer scope")
        return {"kind": "layer", "layer": layer, "board": board}
    if what == "version":
        base = scope.get("base")
        if kind not in ("code", "app") or isinstance(base, bool) or not isinstance(base, int) or not 1 <= base <= 1_000_000:
            raise ValueError("Invalid version scope")
        return {"kind": "version", "base": base}
    raise ValueError("Invalid scope")


def describe(scope: dict) -> str:
    """The line in the person's request that names the limit, in Kairos's own words (no page text)."""
    what = scope["kind"]
    if what == "paragraph":
        return (f"Only lines {scope['start']} to {scope['end']} (one paragraph) change. Every other line stays exactly "
                "as it is; a change outside them is refused.")
    if what == "layer":
        return (f"Only the layer {scope['layer']} on board {scope['board'] or 'the open board'} changes (and what is "
                "inside it). No other layer changes; a change outside it is refused.")
    return (f"Version {scope['base']} stays as it is. The change becomes version {scope['base'] + 1} (or the next free "
            "one): edit a copy of what version " + str(scope["base"]) + " holds.")


def point_out(scope: dict) -> str:
    """The same part named without a limit: the message also asks for something else in the same thing."""
    if scope["kind"] == "paragraph":
        return f"This request is about lines {scope['start']} to {scope['end']} (one paragraph)."
    return describe(scope)


def outside(scope: dict, before: str, after: str) -> list[str]:
    """Plain-words lines for every part of `after` the scope does not allow (none when the change stays inside)."""
    what = scope["kind"]
    if what == "version":
        return []
    if what == "paragraph":
        return _outside_lines(scope, before, after)
    return _outside_layer(scope, before, after)


def _outside_lines(scope, before: str, after: str) -> list[str]:
    old, new = before.split("\n"), after.split("\n")
    a, b = scope["start"] - 1, scope["end"]
    out = []
    head_same = old[:a] == new[:a]
    tail_same = not old[b:] or (len(new) >= len(old[b:]) and new[len(new) - len(old[b:]):] == old[b:])
    if not head_same:
        first = next(i for i, (x, y) in enumerate(zip(old[:a], new[:a])) if x != y) if len(new) >= a else min(len(new), a)
        out.append(f"Line {first + 1} is before the selected paragraph (lines {scope['start']} to {scope['end']}).")
    # The parts before and after may not run into each other (a line lost between two equal ones), but for the blank line
    # that goes when the whole paragraph does.
    overlap = a + len(old[b:]) - len(new)
    if head_same and tail_same and overlap > 0 and any(line.strip() for line in old[b:][:overlap]):
        tail_same = False
    if not tail_same:
        out.append(f"Lines after line {scope['end']} are after the selected paragraph.")
    return out


def _outside_layer(scope, before: str, after: str) -> list[str]:
    from core import design_html
    old_root, new_root = design_html.parse(before), design_html.parse(after)
    old_index, new_index = design_html.index(old_root), design_html.index(new_root)
    layer = scope["layer"]
    if layer not in old_index and layer not in new_index:
        return [f"The layer {layer} is not on this board."]
    allowed = set()
    for index in (old_index, new_index):
        node = index.get(layer)
        if node is not None:
            allowed.add(layer)
            allowed.update(child.kd for child in node.elements() if child.kd)
    for root in (old_root, new_root):          # its parent's list of children changes when a layer is added or removed
        for parent in [root, *root.elements()]:
            if any(getattr(child, "kd", None) == layer for child in parent.children if hasattr(child, "kd")) and parent.kd:
                allowed.add(parent.kd)
    return [f"{kd} is not the selected layer ({layer})." for kd in design_html.changed_ids(before, after) if kd not in allowed]


def check(scope: Optional[dict], before: str, after: str) -> None:
    """Raise ScopeError naming what is outside the scope; return when the change stays inside it."""
    if not scope:
        return
    problems = outside(scope, before, after)
    if problems:
        raise ScopeError("That change reaches outside what was selected, so nothing was saved. "
                         + " ".join(problems[:3]) + " Change only the selected part.")


# -- video: Studio's own scope ----------------------------------------------------------------------------------------

def video_scope(project: dict, kind: str, selection: dict) -> dict:
    """A scope for a video's shots from the person's selection (a shot, a range or the whole film), exactly as Studio's
    own scoped edits resolve it. Raises ValueError (video_scope's words) when nothing usable is selected."""
    from core import video_scope as studio
    return studio.resolve(project, kind, selection)


def video_outside(scope: dict, changes: list, after: Optional[dict] = None) -> list[str]:
    from core import video_scope as studio
    return studio.outside(scope, changes, after)


# -- the turn's held scope --------------------------------------------------------------------------------------------

def hold(session_id: str, make_id: str, scope: dict) -> None:
    with _lock:
        _held[(session_id, make_id)] = dict(scope)


def _target(reference: dict) -> Optional[str]:
    return {"make_change": reference.get("make_id"), "design_comment": reference.get("design_id")}.get(reference.get("kind"))


def limits(reference: dict, references: Optional[list]) -> bool:
    """Whether this request's part is the limit: not when the same message asks for something else in the same thing."""
    return sum(isinstance(ref, dict) and _target(ref) == _target(reference) for ref in references or [reference]) == 1


def layer_of(reference: dict, found: list) -> Optional[dict]:
    """A design comment's limit: the one layer it selects, while that layer is on the board; none for a point or several."""
    if len(found) != 1 or reference.get("point"):
        return None
    return {"kind": "layer", "layer": found[0], "board": reference["board"]}


def start_turn(session_id: str, references: Optional[list]) -> None:
    """Hold what this turn's own message asks for, and nothing an earlier message did."""
    from core import host_features
    release(session_id)
    if not references or not host_features.enabled("chat_scoped_edits"):
        return
    for ref in references:
        if not isinstance(ref, dict) or _target(ref) is None or not limits(ref, references):
            continue
        scope = None
        if ref["kind"] == "make_change":
            scope = ref.get("scope")
            if scope and scope["kind"] == "paragraph":
                scope = dict(scope, at=ref["version"])      # the version its line numbers are of
        elif len(ref.get("element_ids") or []) >= 1:
            from core import design_html, design_store
            try:
                nodes = design_html.index(design_html.parse(design_store.board_html(ref["design_id"], ref["board"])))
            except (LookupError, OSError, ValueError):
                continue
            scope = layer_of(ref, [i for i in ref["element_ids"] if i in nodes])
        if scope:
            hold(session_id, _target(ref), scope)


@contextmanager
def turn(session_id: str, references: Optional[list]):
    """One turn's limit: held from its own message, lifted however the turn ends."""
    start_turn(session_id, references)
    try:
        yield
    finally:
        release(session_id)


def check_make(session_id: str, make_id: str, latest: int, before: str, after: str) -> None:
    """The model's change to a make, before it is saved."""
    scope = held(session_id, make_id)
    if scope and scope.get("at") not in (None, latest):
        raise ScopeError("This changed since the paragraph was picked, so nothing was saved. Ask the person to pick it again.")
    check(scope, before, after)


def saved(session_id: str, make_id: str, version: int, before: str, after: str) -> None:
    """A change inside the paragraph was saved: the lines the scope means move with it, for the turn's next change."""
    with _lock:
        scope = _held.get((session_id, make_id))
        if scope and scope["kind"] == "paragraph":
            grown = after.count("\n") - before.count("\n")
            scope.update(end=max(scope["start"] - 1, scope["end"] + grown), at=version)


def release(session_id: str) -> None:
    with _lock:
        for key in [k for k in _held if k[0] == session_id]:
            del _held[key]


def held(session_id: Optional[str], make_id: str) -> Optional[dict]:
    with _lock:
        return dict(_held[(session_id or "", make_id)]) if (session_id or "", make_id) in _held else None
