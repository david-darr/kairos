"""The Makes tools, the same for every model (Makes unit B, 2026-11-29): make_create, make_update and make_read.

Registered once in core/tool_registry.py's table (it imports this module at its end, as it does core/design_tools.py),
so Claude, Codex, API and local models all get identical tools; none is agent-only, so an ordinary chat can make a
running app. They change only Kairos's own data: ordinary audited writes with no prompt. The chat and its owner come
from the trusted tool context, never from the arguments, and a chat reaches only the makes it made.

Small edits are the point, as with design_edit: make_update takes find/replace edits so a fix is a few lines, not a
whole page written again (cheap, and small models manage it). A bad call changes nothing and says why.
"""
from __future__ import annotations

from typing import Optional

from core import chat_makes
from core.tool_registry import ALL, CLAUDE, CODEX, OPENAI, READ, WRITE, ToolContext, _object, _str, register
from core.untrusted import wrap_untrusted

MAX_READ = 64 * 1024
_ID = _str("The make id from make_create (optional when this chat has one make)")

APP_HELP = (
    "An app is one whole HTML document (inline CSS and JavaScript, up to 256 KB) that runs beside the chat in a sandbox: "
    "no network at all (no CDN, no fetch), no browser storage (localStorage throws), no alert/confirm/prompt, no popups. "
    "Offline libraries Kairos provides: React 18 and ReactDOM (globals React, ReactDOM; write the UI in "
    "<script type=\"text/jsx\"> and Kairos adds React and the JSX transform; import from 'react' works there), and "
    "KairosChart for SVG charts (KairosChart.bar|line|pie(element, {labels, values | series:[{name, values}], title, unit})). "
    "Style with the theme variables --k-bg, --k-surface, --k-text, --k-text-dim, --k-accent, --k-border so it matches "
    "the app. In the page, window.kairos.send(text) offers the person a message marked as the app's (they decide to send it) and "
    "window.kairos.open(url) offers a link; window.kairos.storage keeps the app's own data across visits (await "
    "kairos.storage.get(key), set(key, value), remove(key), keys(), clear(); values are plain JSON, 5 MB per app). Errors "
    "the app throws are shown to the person with Try fixing.")


def _by(ctx: ToolContext) -> str:
    if ctx.model:
        return str(ctx.model)[:60]
    return {CLAUDE: "Claude", CODEX: "Codex", OPENAI: "Model"}.get(ctx.surface, "Model")


def _owner(ctx: ToolContext) -> str:
    from core.auth import SINGLE_USER
    from core.session_manager import session_manager
    session = session_manager.get_session(ctx.session_id) if ctx.session_id else None
    return (session or {}).get("owner_user") or ctx.owner_user or SINGLE_USER


def _make(args: dict, ctx: ToolContext) -> dict:
    if not ctx.session_id:
        raise LookupError("Makes belong to a chat; this call has none.")
    make_id = args.get("make_id")
    if not make_id:
        mine = chat_makes.for_session(ctx.session_id)
        if not mine:
            raise LookupError("This chat has no make yet. Call make_create first.")
        if len(mine) > 1:
            listing = ", ".join(f"{d['id']} \"{d['title']}\" ({d['type']})" for d in mine[:8])
            raise LookupError(f"This chat has {len(mine)} makes; pass make_id. Makes: {listing}.")
        return mine[0]
    try:
        return chat_makes.require_chat(str(make_id), ctx.session_id)
    except LookupError:
        raise LookupError(f"No make `{make_id}` in this chat.") from None


def _link(data: dict) -> str:
    title = data["title"].replace("[", "").replace("]", "")[:60]
    return f"[Make: {title}](/makes/{data['id']})"


def _notes(notes: list[str]) -> str:
    return ("\nNotes:\n" + "\n".join(f"- {n}" for n in notes[:8])) if notes else ""


def _guard(handler):
    async def run(args, ctx):
        try:
            return await handler(args or {}, ctx)
        except (LookupError, ValueError) as error:
            return f"Not run: {str(error).strip(chr(39) + chr(34))}"
    run.__name__ = handler.__name__
    return run


@register("make_create",
          "Make something the person can use or read beside the chat, in the Makes pane: type app (a small working "
          "interactive tool: a calculator, a tracker, a game, a dashboard, a form), document (Markdown), diagram (one "
          "SVG) or code (a file with its language). " + APP_HELP + " Returns the make id and a link to include in your "
          "reply. Change it later with make_update (a new version each time), never by making a new one.",
          _object({"type": {"type": "string", "enum": list(chat_makes.TYPES)},
                   "title": _str("A short title, e.g. Tip calculator"),
                   "content": _str("app: the whole HTML document; document: Markdown; diagram: an <svg> document; code: the source"),
                   "language": _str("code only: the language, e.g. python")}, ("type", "title", "content")),
          surfaces=ALL, effect=WRITE)
@_guard
async def _make_create(args, ctx):
    if not ctx.session_id:
        return "Not run: a make is created from a chat."
    data, notes = chat_makes.create(ctx.session_id, _owner(ctx), args.get("type"), args.get("title"), args.get("content"),
                                    by=_by(ctx), language=args.get("language"))
    return (f"Created {data['type']} make {data['id']} \"{data['title']}\" (version 1). It is open beside the chat."
            f"{_notes(notes)}\nInclude this exact markdown link in your reply so it shows as a card: {_link(data)}\n"
            "Next: make_update with find/replace edits to change it; make_read to see it.")


@register("make_update",
          "Change a make from this chat as a new version (the person can step back through versions). Prefer edits: a "
          "list of {find, replace}, each find the exact text copied from make_read and matching once (up to 20, applied "
          "in order, all or nothing). Pass content only to replace the whole thing. title renames it.",
          _object({"make_id": _ID,
                   "edits": {"type": "array", "description": "Find/replace edits, applied in order",
                             "items": {"type": "object", "properties": {"find": {"type": "string"}, "replace": {"type": "string"}},
                                       "required": ["find", "replace"]}},
                   "content": _str("The whole new content, instead of edits"),
                   "title": _str("A new title")}),
          surfaces=ALL, effect=WRITE)
@_guard
async def _make_update(args, ctx):
    data = _make(args, ctx)
    result = chat_makes.update(data["id"], ctx.session_id, text=args.get("content"), edits=args.get("edits"),
                               title=args.get("title"), by=_by(ctx))
    if result["unchanged"]:
        return "Nothing changed: the make is already like that."
    if result["renamed"]:
        return (f"Make {data['id']} is now called \"{result['make']['title']}\" (still version {result['version']}: "
                "its content did not change).")
    return (f"Make {data['id']} \"{result['make']['title']}\" is now version {result['version']}; the pane shows it."
            f"{_notes(result['notes'])}")


@register("make_read",
          "Read a make from this chat: its type, title, versions and the content of one version (the latest unless "
          "version is given), 64 KB at a time: pass offset (a character position) to read on. Read before editing so "
          "each find is exact.",
          _object({"make_id": _ID, "version": {"type": "integer", "description": "A kept version number"},
                   "offset": {"type": "integer", "description": "Start at this character (default 0)"}}),
          surfaces=ALL, effect=READ)
@_guard
async def _make_read(args, ctx):
    data = _make(args, ctx)
    # 0 or empty counts as "the latest", as strict models fill every field (review M2).
    version: Optional[int] = args.get("version") or None
    if version is not None and (isinstance(version, bool) or not isinstance(version, int)):
        raise ValueError("version is a whole number.")
    offset = args.get("offset") or 0
    if isinstance(offset, bool) or not isinstance(offset, int) or offset < 0:
        raise ValueError("offset is a character position, 0 or more.")
    whole = chat_makes.content(data["id"], version)
    if ctx.turn_taint:
        ctx.turn_taint.mark("make content")
    # 64 KB at a time of a make that can be 256 KB, so a long app can be read in parts (review L4).
    text = whole[offset:offset + MAX_READ]
    while len(text.encode("utf-8")) > MAX_READ:
        text = text[:-1024]
    end = offset + len(text)
    part = ""
    if offset or end < len(whole):
        part = f" Characters {offset} to {end} of {len(whole)}" + (f"; read on with offset={end}." if end < len(whole) else ".")
    kept = ", ".join(str(v["n"]) for v in data["versions"][-12:])
    head = (f"Make {data['id']} \"{data['title']}\", type {data['type']}"
            + (f" ({data['language']})" if data.get("language") else "")
            + f", version {version or data['latest']} of {data['latest']} (kept: {kept})." + part)
    return head + "\n" + wrap_untrusted("make content", text)
