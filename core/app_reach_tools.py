"""Tools for what a person does in the app that no other tool covers (services/app_reach.py, host feature `app_reach`): open a page,
look at a page's content, a chat's name and star, projects, an automation now, a vault note, and any tab through its contract."""
import logging

from core.tool_registry import READ, WRITE, _object, _str, register
from services import app_reach as reach

logger = logging.getLogger(__name__)


def _text(args, name, limit=400, needed=True) -> str:
    value = args.get(name, "")
    if not isinstance(value, str) or len(value) > limit or (needed and not value.strip()):
        raise reach.Refused(f"Not run: {name} is text up to {limit:,} characters.")
    return value


def _run(fn):
    async def handler(args, ctx):
        try:
            return await fn(dict(args or {}), ctx)
        except reach.Refused as problem:
            return str(problem)
    return handler


async def _open(args, ctx):
    return await reach.open_page(ctx, _text(args, "page", 80), _text(args, "item", 400, False))


async def _look(args, ctx):
    return await reach.look(ctx, _text(args, "area", 40), _text(args, "query", 300, False))


async def _chat(args, ctx):
    return await reach.change_chat(ctx, args)


async def _project(args, ctx):
    return await reach.change_project(ctx, args)


async def _task(args, ctx):
    return await reach.run_task(ctx, _text(args, "task", 200), _text(args, "do", 10))


async def _note(args, ctx):
    how = args.get("how") or "new"
    if how not in ("new", "add"):
        raise reach.Refused("Not run: how is new or add.")
    return await reach.write_vault_note(ctx, _text(args, "path", 400), _text(args, "text", 60_000), how)


async def _tab_look(args, ctx):
    return await reach.tab_look(ctx, _text(args, "tab", 120), _text(args, "query", 300, False))


async def _tab_change(args, ctx):
    values = args.get("values") or {}
    if not isinstance(values, dict):
        raise reach.Refused("Not run: values is an object.")
    return await reach.tab_change(ctx, _text(args, "tab", 120), _text(args, "change", 80), values)


for _name, _description, _schema, _effect, _handler in (
    ("open_page", "Open a page of the app for the person, in the window they are using, when they ask to see or go to something. "
     "page alone is a page's or tab's name, such as calendar, inbox or vault. With item, page is what it is (chat, project, bot, design, make, "
     "document, video, vault note, tab, setting, day) and item its id or name.",
     _object({"page": _str("A page's name, or what kind of thing the item is"), "item": _str("The one thing to open: its id or name; a date for day")},
             ("page",)), READ, _open),
    ("look_in_app", "See what a page of the app shows: inbox (what needs the person or waits for their answer), home (today's cards), usage (plans, limits, "
     "tokens), chats (query: words of a name or of what was said), chat (query: the id or name of the one to read), projects, videos, designs, makes, models, connectors or forge.",
     _object({"area": {"type": "string", "enum": list(reach.AREAS)}, "query": _str("For chats and chat")}, ("area",)), READ, _look),
    ("change_chat", "Rename, star or unstar one of the person's chats, or restore one from the archive, when they ask. chat is its exact title "
     "or id, or 'this'.",
     _object({"chat": _str("Its title or id, or 'this'"), "change": {"type": "string", "enum": ["rename", "star", "unstar", "restore"]},
              "title": _str("The new name, for rename")}, ("chat", "change")), WRITE, _chat),
    ("change_project", "Make a project, or change a project's name or instructions, when the person asks. file_chats puts chats in it.",
     _object({"project": _str("Its name or id; for a new one, its name"), "make": {"type": "boolean", "description": "true makes a new project"},
              "name": _str("A new name"), "instructions": _str("What every chat in it follows; takes the place of what is there")}, ("project",)),
     WRITE, _project),
    ("run_task", "Run one of the person's automations now, or stop one that is running, when they ask. list_tasks has them.",
     _object({"task": _str("Its name or id"), "do": {"type": "string", "enum": ["run", "stop"]}}, ("task", "do")), WRITE, _task),
    ("write_vault_note", "Save a new note in the person's vault, or add words at the end of one. It never replaces what is there. For to-dos and "
     "reminders use create_note.",
     _object({"path": _str("The note's path in the vault, such as Projects/Garden.md"), "text": _str("Markdown"),
              "how": {"type": "string", "enum": ["new", "add"], "description": "new (default) or add to the end of an existing note"}},
             ("path", "text")), WRITE, _note),
    ("tab_look", "Look inside one of the app's added tabs, also one the person made: what it holds that fits the words, and which changes it offers.",
     _object({"tab": _str("The tab's name"), "query": _str("What to look for; leave out for an overview")}, ("tab",)), READ, _tab_look),
    ("tab_change", "Make one of the changes a tab offers (tab_look lists them with what each takes), when the person asks.",
     _object({"tab": _str("The tab's name"), "change": _str("The change's name from tab_look"), "values": {"type": "object", "description": "What the change takes"}}, ("tab", "change")),
     WRITE, _tab_change),
):
    register(_name, _description, _schema, effect=_effect)(_run(_handler))
