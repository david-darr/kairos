"""What a delete by id is about, in the item's own title, for the card and the Inbox row that ask (F127).

The model gives an id only. Kairos reads the title itself, from the owner's own store, so neither the model nor its
arguments can name the item. A title may have come from outside (a synced calendar, a note a bot wrote), so it is one
line in quotation marks it cannot close: it never reads as the card's own words. No title: the card shows the id."""
from __future__ import annotations

import unicodedata

# Each reader gives (title, [(label, what else the person must know)]).
_ITEMS = {"delete_note": ("Note", "note_id"), "delete_task": ("Task", "task_id"), "delete_event": ("Event", "event_id")}


def _note(ident: str, owner) -> tuple:
    from services.notes_service import notes_service
    return (notes_service.get_note(ident) or {}).get("text"), []


def _task(ident: str, owner) -> tuple:
    from services.task_service import task_service
    task = task_service.get_task(ident)
    if not task or not task_service.visible_to(task, owner):
        return None, []
    kind = (((task.get("routine") or {}).get("schedule") or {}).get("kind")) or task.get("schedule_kind")
    return task.get("name"), [] if kind in ("once", "card") else [
        ("Deletes", "the whole task: every coming run, and the history of past ones")]


def _event(ident: str, owner) -> tuple:
    from services.calendar_service import calendar_service
    event = calendar_service.get_event(ident)       # one date of a repeating event has its own id and start
    when = str(event.get("start") or "")[:16].replace("T", " ")
    if event.get("recurrence") and not event.get("occurrence_date"):
        return event.get("title"), [("Deletes", "every date of this repeating event, past and coming"), ("First date", when)]
    return event.get("title"), ([("Deletes", "only this date of a repeating event")] if event.get("recurrence") else []) + [("When", when)]


_READ = {"delete_note": _note, "delete_task": _task, "delete_event": _event}


def quoted(title) -> str:
    """The title on one line, nothing invisible or secret in it, in quotation marks only the card can write."""
    from services.parked_steps import _clean
    text = _clean(title) if isinstance(title, str) else ""
    text = "".join("'" if c == '"' or unicodedata.category(c) in ("Pi", "Pf") else c for c in text)
    return f"“{text}”" if text else ""


def _own(tool) -> str:
    return str(tool or "").removeprefix("mcp__hive_mind__")


def lines(tool: str, arguments, owner=None) -> list[dict]:
    """[{label, value}] for a step that deletes a note, a task or an event, with how much of a repeating one goes; [] for
    any other step, or without a title."""
    name = _own(tool)
    if name not in _ITEMS or not isinstance(arguments, dict):
        return []
    label, key = _ITEMS[name]
    try:
        title, more = _READ[name](str(arguments.get(key) or ""), owner)
    except (KeyError, ValueError):
        return []
    value = quoted(title)
    return [{"label": name, "value": said} for name, said in [(label, value), *more] if said] if value else []


def named(tool: str, shown: list) -> bool:
    """Whether these lines already name the item."""
    return bool(shown) and _own(tool) in _ITEMS and shown[0].get("label") == _ITEMS[_own(tool)][0]


def in_words(tool: str, arguments, owner=None) -> str:
    return "\n".join(f"{line['label']}: {line['value']}" for line in lines(tool, arguments, owner))
