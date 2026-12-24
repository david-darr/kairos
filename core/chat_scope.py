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

A scope comes from the person's request (the composer's make_change reference), never from a model argument. It is held
for the turn in memory (set when the reference resolves, replaced by the next turn's, dropped with the chat).
"""
from __future__ import annotations

import threading
from typing import Optional

KINDS = ("paragraph", "layer", "shots", "version")
MAX_LINES = 400
_lock = threading.Lock()
_held: dict[tuple[str, str], dict] = {}   # (session id, make id) -> scope, for this chat's current turn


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
        for key in [k for k in _held if k[0] == session_id]:
            del _held[key]                      # a new request replaces the earlier turn's scope for this chat
        _held[(session_id, make_id)] = dict(scope)


def release(session_id: str) -> None:
    with _lock:
        for key in [k for k in _held if k[0] == session_id]:
            del _held[key]


def held(session_id: Optional[str], make_id: str) -> Optional[dict]:
    with _lock:
        return dict(_held[(session_id or "", make_id)]) if (session_id or "", make_id) in _held else None
