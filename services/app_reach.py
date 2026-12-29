"""The rest of what a person can do in the app, for a chat of theirs and for Kip (host feature `app_reach`; tools in
core/app_reach_tools.py).

Each function is the same change or read as the page's own route, for the turn's own owner only. Nothing here deletes, sends or
spends, and what a person alone may do stays on its page: open_page brings them there. Another bot does not get these tools: a
person's chats, projects and pages are theirs and Kip's.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import time
import uuid

logger = logging.getLogger(__name__)
FEATURE = "app_reach"
NAMES = frozenset({"open_page", "look_in_app", "change_chat", "change_project", "run_task", "write_vault_note", "tab_look", "tab_change"})
AREAS = ("home", "inbox", "usage", "chats", "chat", "projects", "videos", "designs", "makes", "models", "connectors", "forge")
WINDOW_SECONDS = 3.0        # how long an open window has to take a page or a setting


class Refused(ValueError):
    """Said to the model as it is."""


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


def hidden_names(session_id, bot_id) -> set:
    """What a tool list leaves out: all of these unless it is Kip's, or a chat of the person's own."""
    from services import kip_full_access as kip
    if enabled() and (kip.enabled() and kip.is_kip(bot_id) if bot_id else True):
        return set()
    return set(NAMES)


def person(ctx) -> str:
    """The owner of the chat this turn is in. Refused for another bot, a helper, a task and a chat that outsiders write in."""
    from core import session_manager_store
    from core.session_manager import session_manager
    from services import chat_settings, kip_full_access as kip
    if not enabled():
        raise Refused("Not run: this is turned off.")
    session = session_manager.get_session(ctx.session_id) if ctx.session_id else None
    if session is None or ctx.helper or ctx.task_id or ctx.source_card_id:
        raise Refused("Not run: only from one of the person's own chats, or by Kip.")
    if ctx.agent_id and not (kip.enabled() and kip.is_kip(ctx.agent_id)):
        raise Refused("Not run: this belongs to the person and to Kip.")
    if session_manager_store.turn_mark(session):
        raise Refused("Not run: people outside write in this chat.")
    if ctx.agent_id:
        return kip.owner(ctx)
    return chat_settings.trusted_user(ctx)


def _chats(ctx, owner: str) -> list[dict]:
    """The owner's plain chats. A plain chat lists those of the owner it has itself, as file_chats does."""
    from core.session_manager import session_manager
    who = owner if ctx.agent_id else (session_manager.get_session(ctx.session_id) or {}).get("owner_user")
    return [s for s in session_manager.list_sessions(owner_user=who) if not s.get("agent_id") and not s.get("is_forge")]


def _tainted(ctx) -> bool:
    from services import chat_settings
    return chat_settings.tainted(ctx)      # a command line's own web look and a missing record count too


async def _yes_after_outside(ctx, tool: str, args: dict, title: str, description: str = "", whole=None) -> None:
    """A plain chat's turn that read outside content asks first, as file_chats does; for a project's words an earlier turn of the
    conversation counts too. Kip's calls passed the gate already."""
    from core import full_autonomy
    if not ctx.agent_id and (_tainted(ctx) or full_autonomy.read_outside(tool, ctx)):
        await _yes(ctx, tool, args, title, description, whole)


async def _yes(ctx, tool: str, args: dict, title: str, description: str = "", whole=None, hold: str = "") -> None:
    """`hold`: why this waits for the person at every level, Auto and Full too."""
    from core import permissions
    decision = await permissions.decide(surface=ctx.permission_surface, tool=tool, arguments=args, title=title, description=description, whole=whole,
                                        is_admin=ctx.is_admin, force_prompt=True, agent_id=ctx.agent_id or None,
                                        bot_context={"hold": hold, "tainted": _tainted(ctx)} if hold else None)
    if decision.behavior != "allow":
        raise Refused(f"Not run: {decision.reason or 'not approved'}")


def _outside(ctx, label: str, value) -> str:
    from core.untrusted import wrap_untrusted
    if ctx.turn_taint:
        ctx.turn_taint.mark(label)
    return wrap_untrusted(label, value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, default=str))


def _one(rows: list[dict], wanted: str, name: str, what: str) -> dict:
    """The one row of that id or exact name, else the one whose name has all the words. Several: refused with their ids, not names."""
    wanted = " ".join(str(wanted or "").split())
    if not wanted:
        raise Refused(f"Not run: say which {what}.")
    words = set(re.findall(r"\w+", wanted.casefold()))
    for test in (lambda r: r["id"] == wanted, lambda r: str(r.get(name) or "").strip().casefold() == wanted.casefold(),
                 lambda r: words and words <= set(re.findall(r"\w+", str(r.get(name) or "").casefold()))):
        found = [row for row in rows if test(row)]
        if len(found) == 1:
            return found[0]
        if found:
            raise Refused(f"Not run: {len(found)} {what}s are called that. Ids: {', '.join(row['id'] for row in found[:6])}. Ask which one.")
    raise Refused(f"Not run: there is no {what} called that.")


# -- a window of the app does it ------------------------------------------------------------------------------------------

_asked: dict[str, dict] = {}        # request id -> {owner, done}: a page to open, taken by one window


async def in_a_window(owner: str, packet: dict) -> bool:
    """Ask the owner's open windows; the first that takes it does it (static/js/appReach.js). False when none did in time."""
    from services import chat_live
    ident, done = uuid.uuid4().hex, asyncio.get_running_loop().create_future()
    _asked[ident] = {"owner": owner, "done": done}
    try:
        chat_live.broadcast_owner({**packet, "id": ident})
        return await asyncio.wait_for(done, WINDOW_SECONDS)
    except asyncio.TimeoutError:
        return False
    finally:
        _asked.pop(ident, None)


def take(ident: str, owner: str) -> bool:
    """A window says it can do this now. True for the first one of the same person, only while it is asked for."""
    asked = _asked.get(ident)
    if asked is None or str(asked["owner"]) != str(owner) or asked["done"].done():
        return False
    asked["done"].set_result(True)
    return True


_PAGES = {"home": "/", "chats": "/chats", "kip": "/kip", "bots": "/bots", "inbox": "/bots/inbox", "routines": "/bots/automations", "notes": "/notes",
          "calendar": "/calendar", "email": "/email", "automations": "/automations", "library": "/library", "documents": "/library/documents",
          "vault": "/library/vault", "makes": "/library/makes", "designs": "/library/designs", "forge": "/forge", "studio": "/tab/studio",
          "tool store": "/tool-store", "cookbook": "/cookbook", "browse": "/browse", "teams": "/teams", "settings": "/settings"}
_ITEMS = ("chat", "project", "bot", "design", "make", "document", "video", "vault note", "tab", "setting", "day")


def _tabs() -> list[dict]:
    from core import custom_tabs
    return [{"id": t["slug"], "name": t["name"]} for t in custom_tabs.list_tabs() if t["status"] == "on"]


async def _route(ctx, owner: str, page: str, item: str) -> tuple[str, str]:
    """(address, what it is) of a page by its name, or of one thing by its id or name."""
    page, item = " ".join(page.casefold().split()), " ".join(item.split())
    if not item:
        tab = next((t for t in _tabs() if page in (t["id"].casefold(), t["name"].casefold())), None)
        address = _PAGES.get(page) or _PAGES.get(page + "s") or (f"/tab/{tab['id']}" if tab else None)
        if address:
            return address, page
        raise Refused(f"Not opened: there is no page called that. Pages: {', '.join(_PAGES)}" + "".join(f", {t['name']}" for t in _tabs()) + ".")
    admin = ctx.is_admin
    if page == "chat":
        row = _one(_chats(ctx, owner), item, "title", "chat")
        return f"/chats/{row['id']}", "the chat"
    if page == "project":
        from core import projects
        return f"/projects/{_one(projects.list_projects(), item, 'name', 'project')['id']}", "the project"
    if page == "bot":
        from services import bot_attention
        from services.agent_service import agent_service
        mine = [a for a in agent_service.list_agents() if not bot_attention.owner_of(a) or bot_attention.owns(a, owner)]
        return f"/bots/{_one(mine, item, 'name', 'bot')['id']}", "the bot"
    if page == "design":
        from core import design_store
        rows = [d for d in design_store.list_designs() if design_store.visible_to(d, owner, admin)]
        return f"/library/designs/{_one(rows, item, 'title', 'design')['id']}", "the design"
    if page == "make":
        from core import chat_makes
        return f"/library/makes/{_one([m for m in chat_makes.list_all() if chat_makes.visible(m, owner, admin)], item, 'title', 'make')['id']}", "the make"
    if page == "video":
        from core import video_store
        return f"/tab/studio/{_one(video_store.list_for_user(owner, admin), item, 'title', 'video')['id']}", "the video"
    if page == "document":
        from core import memory_tools
        return f"/library/documents?doc={_one(memory_tools.list_documents(), item, 'title', 'document')['id']}", "the document"
    if page == "vault note":
        from urllib.parse import urlencode
        from core import vault_graph
        if vault_graph.read_vault_note_full(item) is None:
            raise Refused("Not opened: there is no vault note at that path. search_vault finds it.")
        return "/library/vault?" + urlencode({"note": item}), "the vault note"
    if page == "tab":
        return f"/tab/{_one(_tabs(), item, 'name', 'tab')['id']}", "the tab"
    if page == "setting":
        from services import settings_catalog
        entry = settings_catalog.get(item)
        section = entry.page if entry else item.casefold().replace(" ", "-")
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,47}", section):
            raise Refused("Not opened: give the setting's id from find_settings.")
        return f"/settings/{section}", "its page in Settings"
    if page == "day" and re.fullmatch(r"\d{4}-\d{2}-\d{2}", item):
        return f"/calendar/{item}", "that day in the calendar"
    raise Refused(f"Not opened: with an item, page is one of {', '.join(_ITEMS)}.")


async def open_page(ctx, page: str, item: str = "") -> str:
    from services import chat_settings
    owner = person(ctx)
    if not chat_settings.watched(ctx):
        raise Refused("Not opened: a page is only opened while the person is there and asks for it.")
    address, what = await _route(ctx, owner, page, item)
    if await in_a_window(owner, {"type": "open_page", "sessionId": ctx.session_id, "kip": bool(ctx.agent_id), "route": address}):
        return f"Opened {what}."
    return f"Not opened: no window of the app that shows this chat or call took it. The page is {address}."


# -- looking ----------------------------------------------------------------------------------------------------------------

def _pick(row: dict, *names) -> dict:
    return {name: row[name] for name in names if row.get(name) not in (None, "", [], {})}


def _found_chats(ctx, owner: str, query: str) -> str:
    """The person's chats, newest first: those whose name has the words, then those where they were said."""
    from core import session_manager_store as store
    rows = _chats(ctx, owner)
    words = set(re.findall(r"\w+", query.casefold())) - {"a", "about", "chat", "my", "of", "the"}
    if words:
        named = [r for r in rows if words <= set(re.findall(r"\w+", str(r.get("title") or "").casefold()))]
        said = {h["session_id"]: h.get("snippet") or "" for h in store.search_messages(query, max_results=30)}
        rows = named + [{**r, "said": said[r["id"]][:200]} for r in rows if r["id"] in said and r not in named]
    shown = [{"id": r["id"], "title": r.get("title"), "when": time.strftime("%Y-%m-%d %H:%M", time.localtime(r.get("updated_at") or 0)),
              **_pick(r, "starred", "said")} for r in rows[:20]]
    return _outside(ctx, "the person's chats", {"count": len(rows), "chats": shown}) if rows else "No chat of theirs fits those words."


def _read_chat(ctx, owner: str, which: str) -> str:
    from core.session_manager import session_manager
    row = _one(_chats(ctx, owner), which, "title", "chat")
    kept, room = [], 8000
    for message in reversed((session_manager.get_session(row["id"]) or {}).get("messages") or []):
        text = message.get("content")
        if message.get("role") not in ("user", "assistant") or not isinstance(text, str) or not text.strip():
            continue
        text = text if len(text) <= 1500 else text[:1500] + "..."
        room -= len(text)
        if room < 0:
            break
        kept.append(f"{'The person' if message['role'] == 'user' else 'Answer'}: {text}")
    return _outside(ctx, "another chat", f"{row.get('title')} (id {row['id']}), its newest messages:\n" + "\n".join(reversed(kept)))


async def look(ctx, area: str, query: str = "") -> str:
    """What a page shows, short. Titles and texts other people or models wrote are data and mark the turn; Kairos's own state does not."""
    owner, admin = person(ctx), ctx.is_admin
    if area == "chats":
        return _found_chats(ctx, owner, query)
    if area == "chat":
        return _read_chat(ctx, owner, query)
    if area == "home":
        from core import tab_hooks
        from services import bot_attention
        cards = [_pick(c, "title", "value", "text", "detail", "subtitle") for c in await tab_hooks.home_cards(owner)]
        waiting = bot_attention.needs_you(owner)["rows"]
        return _outside(ctx, "the Home page", {"waits_for_the_person": len(waiting), "count": len(cards), "cards_from_tabs": cards[:30],
                                               "also": "list_upcoming_events has today's events, list_notes the to-dos, list_tasks the automations"})
    if area == "inbox":
        from services import bot_attention
        rows = bot_attention.needs_you(owner)["rows"]
        shown = [_pick(r, "id", "kind", "title", "text", "summary", "bot_name", "created_at") for r in rows[:15]]
        return _outside(ctx, "the Inbox", {"waiting": len(rows), "rows": shown}) if rows else "Nothing waits in the Inbox."
    if area == "usage":
        from services import phone_home
        plans = await phone_home._usage()
        from core import token_usage
        return json.dumps({"plans": plans, "tokens": token_usage.get_usage_summary()}, ensure_ascii=False, default=str)[:4000]
    if area == "models":
        from core import default_model, model_endpoints
        default = (default_model.standing() or {}).get("id")
        return json.dumps([{**_pick(e, "id", "name", "kind", "model", "provider"), "default": e["id"] == default}
                           for e in model_endpoints.list_endpoints()], ensure_ascii=False) + "\nThe person adds one on the page add-models: open_page with page setting, item add-models."
    if area == "connectors":
        from core import connector_use, google_workspace, integrations
        if not admin:
            raise Refused("Not run: connectors are an admin's page.")
        rows = [{"product": r.get("product"), "accounts": [_pick(a, "name", "email", "status", "state") for a in r.get("accounts") or []]}
                for r in connector_use.overview()]
        google = google_workspace.status(owner)
        return _outside(ctx, "the connected apps", {"apps": rows, "google_calendar": bool(google.get("calendar_connected"))})
    if area == "projects":
        from core import projects
        found = projects.list_projects()
        rows = [{**_pick(p, "id", "name"), "documents": len(p.get("document_ids") or [])} for p in found]
        if rows and not any(p.get("name_from_outside") for p in found):      # the person's own names, as in services/app_map.py
            return json.dumps({"count": len(rows), "newest": rows[:30]}, ensure_ascii=False)
    elif area == "videos":
        from core import video_store
        rows = [_pick(v, "id", "title", "status", "updated") for v in video_store.list_for_user(owner, admin)]
    elif area == "designs":
        from core import design_store
        rows = [_pick(design_store.summary(d), "id", "title", "updated_at") for d in design_store.list_designs() if design_store.visible_to(d, owner, admin)]
    elif area == "makes":
        from core import chat_makes
        rows = [_pick(chat_makes.gallery_row(m), "id", "title", "kind", "session_id", "updated_at") for m in chat_makes.list_all()
                if chat_makes.visible(m, owner, admin)]
    elif area == "forge":
        if not admin:
            raise Refused("Not run: Forge is an admin's page.")
        from core.session_manager import session_manager
        from services.forge_projects import forge_projects
        rows = [{"project": p.get("name"), "id": p["id"]} for p in forge_projects.list()] + \
            [{"session": s["title"], "id": s["id"]} for s in session_manager.list_sessions(owner_user=owner, include_agents=True) if s.get("is_forge")]
    else:
        raise Refused(f"Not run: area is one of {', '.join(AREAS)}.")
    return _outside(ctx, f"the person's {area}", {"count": len(rows), "newest": rows[:30]}) if rows else f"There are no {area} yet."


# -- changing ---------------------------------------------------------------------------------------------------------------

async def change_chat(ctx, args: dict) -> str:
    from core import chat_archive
    from core.session_manager import session_manager
    from services import chat_live
    owner, what = person(ctx), args.get("change")
    if what == "restore":
        rows = [{"id": r["id"], "title": r.get("title")} for r in chat_archive.list_archive(owner).get("chats") or []]
        row = _one(rows, args.get("chat"), "title", "archived chat")
        await _yes_after_outside(ctx, "change_chat", args, "Bring a chat back from the archive", str(row["title"]))
        chat_archive.restore([row["id"]], owner)
        return "Brought the chat back from the archive."
    own = session_manager.get_session(ctx.session_id)
    row = own if str(args.get("chat") or "").strip().casefold() == "this" and not ctx.agent_id else \
        _one(_chats(ctx, owner), args.get("chat"), "title", "chat")
    if what == "rename":
        title = " ".join(str(args.get("title") or "").split())
        if not 1 <= len(title) <= 120:
            raise Refused("Not run: title is 1 to 120 characters.")
        await _yes_after_outside(ctx, "change_chat", args, "Rename a chat", f"{row.get('title')} becomes {title}")
        session_manager.rename_session(row["id"], title)
        chat_live.renamed(row["id"])
        return f"Renamed the chat to {title}. Its id is {row['id']}."
    if what in ("star", "unstar"):
        await _yes_after_outside(ctx, "change_chat", args, "Star a chat" if what == "star" else "Take the star off a chat", str(row.get("title")))
        session_manager.set_starred(row["id"], what == "star")
        chat_live.renamed(row["id"])
        return "Starred the chat." if what == "star" else "Took the star off the chat."
    raise Refused("Not run: change is rename, star, unstar or restore. archive_chats archives, file_chats files in a project.")


def project_card(args: dict) -> tuple[str, str, list | None]:
    """A question about a project: which one, its new name, and the instructions, all of them on the card."""
    from core import email_attachments
    args = args if isinstance(args, dict) else {}
    old, new, words = (str(args.get(key) or "") for key in ("project", "name", "instructions"))
    lines = [f"New name: {new[:120]}" if new else "",
             ("Its instructions, which every chat in it follows:\n" + words[:email_attachments.CARD_TEXT]) if words else
             "Its instructions are taken away." if args.get("instructions") is not None and args.get("make") is not True else ""]
    return f"{'Make' if args.get('make') is True else 'Change'} the project {old[:120]}", "\n".join(filter(None, lines)), email_attachments.whole_text(words)


async def change_project(ctx, args: dict) -> str:
    from core import full_autonomy, projects
    person(ctx)
    name, new = " ".join(str(args.get("project") or "").split()), " ".join(str(args.get("name") or "").split())
    instructions = args.get("instructions")
    if instructions is not None and (not isinstance(instructions, str) or len(instructions) > 8000):
        raise Refused("Not run: instructions is text up to 8,000 characters.")
    if len(new) > 120 or len(name) > 120:
        raise Refused("Not run: a project's name is up to 120 characters.")
    if args.get("make") is True:
        if not name:
            raise Refused("Not run: give the new project's name.")
        if any(p["name"].strip().casefold() == name.casefold() for p in projects.list_projects()):
            raise Refused("Not run: there is a project called that already.")
        await _yes_after_outside(ctx, "change_project", args, *project_card(args))
        return f"Made the project {name}. Its id is {projects.create_project(name, instructions or '', outside=full_autonomy.read_outside("change_project", ctx))['id']}."
    row = _one(projects.list_projects(), name, "name", "project")
    if not new and instructions is None:
        raise Refused("Not run: give a new name or new instructions. file_chats puts chats in it.")
    await _yes_after_outside(ctx, "change_project", args, *project_card({**args, "project": row["name"]}))
    before = row.get("instructions") or ""
    projects.update_project(row["id"], new or None, instructions, outside=full_autonomy.read_outside("change_project", ctx))
    return f"Changed the project {new or row['name']}." + (f" It was called {row['name']}. Its instructions were: {before or 'empty'}" if instructions is not None else "")


_started: set = set()


def _run_ended(work) -> None:
    _started.discard(work)
    if not work.cancelled():
        work.exception()        # its own record says what went wrong


async def run_task(ctx, task: str, what: str) -> str:
    from services.agent_service import AdmissionDenied
    from core import bot_routine_runner, task_scheduler
    from services.task_service import task_service
    owner = person(ctx)
    rows = [t for t in task_service.list_tasks() if task_service.visible_to(t, owner, ctx.is_admin) and t.get("schedule_kind") != "card"]
    row = _one(rows, task, "name", "automation")
    await _yes_after_outside(ctx, "run_task", {"task": task, "do": what}, "Run an automation now" if what == "run" else "Stop an automation", str(row["name"]))
    if what == "stop":
        bot_routine_runner.note_stop(row["id"], "user")
        if not task_scheduler.stop_run(row["id"]):
            bot_routine_runner._stop_reasons.pop((task_service.get_task(row["id"]) or {}).get("active_run_id"), None)
            raise Refused("Not stopped: it is not running.")
        return "Stopping it."
    if what != "run":
        raise Refused("Not run: do is run or stop.")
    if task_scheduler.run_in_progress(row["id"]):
        raise Refused("Not run: it is running already.")
    started = asyncio.ensure_future(task_scheduler.start_run(row, "manual"))      # what Run now does, with its refusals
    _started.add(started)
    started.add_done_callback(_run_ended)
    await asyncio.wait({started}, timeout=0.5)
    if started.done() and not started.cancelled():
        if isinstance(started.exception(), AdmissionDenied):
            raise Refused(f"Not run: {started.exception()}.")
        if started.exception() or not started.result():
            raise Refused("Not run: it did not start. list_task_runs may say why.")
    return "Started it. It runs by itself, with its own permissions, and nobody tells you when it ends: list_task_runs says so when asked."


async def write_vault_note(ctx, path: str, text: str, how: str) -> str:
    """A new note, or words added at the end of one. Never replaces what is there, and each write has a checkpoint."""
    import os
    from core import file_checkpoints, vault_graph
    from core.vault import resolve_vault_dir
    owner = person(ctx)
    path = str(path or "").strip().replace("\\", "/").lstrip("/")
    if not path.endswith(".md"):
        path += ".md"
    if not text.strip() or len(text) > 60_000:
        raise Refused("Not saved: text is 1 to 60,000 characters.")
    if any(part.startswith(".") for part in path.split("/")):
        raise Refused("Not saved: hidden folders are not notes.")
    await _yes_after_outside(ctx, "write_vault_note", {"path": path, "how": how}, f"Write the vault note {path}", text[:1500])
    if how == "add":
        note = vault_graph.read_vault_note_full(path)
        if note is None:
            raise Refused("Not saved: there is no vault note at that path. search_vault finds it, or make a new one.")
        if not note.get("editable"):
            raise Refused("Not saved: this note cannot be changed here.")
        try:
            saved = vault_graph.save_vault_note(path, note["content"].rstrip("\n") + "\n\n" + text.strip() + "\n", note["version"], owner)
        except vault_graph.VersionConflict:
            raise Refused("Not saved: the note changed just now. Read it and try again.") from None
        except ValueError as problem:
            raise Refused(f"Not saved: {problem}") from None
        if saved is None:
            raise Refused("Not saved: the note is gone.")
        return f"Added it to {path}."
    root, real = os.path.realpath(resolve_vault_dir()), vault_graph._vault_real_path(path)
    if not real:
        raise Refused("Not saved: that path is not in the vault.")
    data = (text.strip() + "\n").encode("utf-8")

    def write():
        os.makedirs(os.path.dirname(real), exist_ok=True)
        with os.fdopen(os.open(real, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0)), "wb") as f:
            f.write(data)

    def save():
        with vault_graph._write_lock:
            file_checkpoints.record_file_write(f"library:{owner}", root, path, None, data, write)
    try:
        if os.path.exists(real):
            raise FileExistsError
        await asyncio.to_thread(save)
    except FileExistsError:
        raise Refused("Not saved: a note is at that path already. Use how=add, or another name.") from None
    return f"Saved the vault note {path}."


# -- a tab, through its contract ----------------------------------------------------------------------------------------------

def _tab(wanted: str) -> str:
    return _one(_tabs(), wanted, "name", "tab")["id"]


async def tab_look(ctx, tab: str, query: str) -> str:
    from core import tab_hooks
    owner, slug = person(ctx), _tab(tab)
    found = await tab_hooks.look(owner, slug, query)
    changes = await tab_hooks.changes(owner, slug)
    if found is None:
        tasks = await tab_hooks.task_items(owner, query, slug)
        found = {"open_tasks": tasks} if tasks else None
    if found is None and not changes:
        return "This tab offers nothing to read here. open_page shows it to the person."
    return _outside(ctx, "what a tab holds", {"tab": slug, "found": found or "nothing", "changes_you_can_make": changes})


async def tab_change(ctx, tab: str, change: str, args: dict) -> str:
    from core import tab_hooks
    owner, slug = person(ctx), _tab(tab)
    offered = {row["name"]: row for row in await tab_hooks.changes(owner, slug)}
    if change not in offered:
        raise Refused(f"Not run: this tab offers {', '.join(offered) or 'no changes here'}.")
    # The tab says itself what a change does. One that does not say it is an everyday one asks each time, at every level.
    title = next((t["name"] for t in _tabs() if t["id"] == slug), slug)
    values = json.dumps(args, ensure_ascii=False)
    card = ({"tab": slug, "change": change, "values": args}, f"Change something in the tab {title}",
            f"The tab calls it: {offered[change]['what']}\n{values[:1200]}", [{"label": "All of the values", "value": values}] if len(values) > 1200 else None)
    if offered[change]["kind"] in tab_hooks.CHANGE_KINDS:
        await _yes_after_outside(ctx, "tab_change", *card)
    else:
        await _yes(ctx, "tab_change", *card, hold="The tab does not say what kind of change this is.")
    result = await tab_hooks.change(owner, slug, change, args)
    if result is None:
        raise Refused("Not done: the tab did not confirm it. Look again before you say it is done.")
    return _outside(ctx, "what a tab answered", result)
