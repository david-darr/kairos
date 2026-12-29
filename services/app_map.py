"""The app map: how a model knows the app it lives in (host feature `app_map`).

Two layers, because every word of a prompt is paid for:
  block()    a short text that is always there: the app's name, its areas, and "look it up before you say it cannot be done".
             The same for a whole conversation, so the cached start of the prompt stays as it is.
  look_up()  what the read tool `app_map` (core/app_map_tools.py) answers to "where is", "can you" and "how do I": the place in
             the app, whether it is on here, and the tool that does it, only when this caller really has that tool.

Read from the app itself: the tools the caller is offered (core/tool_registry.py), the settings (services/settings_catalog.py) and
their pages (the page list the Settings window draws, static/js/views/settings.js), the added tabs (core/custom_tabs.py), what is
connected and on. Only the one-line purposes and the words people use are written by hand (services/app_map_entries.py).

A question the app does not answer goes on to the person's own things (their chats, projects, bots, notes and so on): "my
capstone chat" is searched for, not asked back. Those names are data: they are fenced (core/untrusted.py) and mark the turn, and
none of them is ever in block(). A bot is shown only kinds whose own read tool it has.
"""
import asyncio
import difflib
import logging
import math
import os
import re
import time
from functools import lru_cache
from typing import Optional

from core.app_name import APP_NAME, EARLIER_NAMES
from core.turn_taint import OwnText
from services import app_map_entries
from services.app_map_entries import BY_ID, ENTRIES, Entry

logger = logging.getLogger(__name__)
FEATURE = "app_map"
TOOL = "app_map"
SETTINGS_JS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "static", "js", "views", "settings.js")
MOST_FACTS = 8
HINTS = 60
# What a found thing marks the turn with ("mark") is what the tool that lists the same thing marks it with today: chats as
# search_sessions and kip_list_chats, vault text as search_vault, an event only when it was synced as list_upcoming_events, and
# notes, tasks, documents, contacts and bots not at all as their lists. No tool lists the last two kinds. A chat project counts as
# a note does, unless a model named it after outside content (core/projects.py name_from_outside). An added tab marks: it can
# come from somebody else.
TAB_MARK = "the name of an added tab"
PROJECT_MARK = "a project's name from outside content"


def enabled() -> bool:
    from core import host_features
    return host_features.enabled(FEATURE)


# -- the short block -----------------------------------------------------------------------------------------------------

def _tabs() -> list[dict]:
    """The added tabs that are on: id, name, what for, and whether they came with the app."""
    from core import custom_tabs
    try:
        return [{"id": t["slug"], "name": t["name"], "what": t.get("description") or "", "ours": t["kind"] == "prebuilt"}
                for t in custom_tabs.list_tabs() if t["status"] == "on"
                and (t["format"] != "legacy" or custom_tabs._is_first_admins_account())]
    except Exception:
        logger.exception("the added tabs could not be read")
        return []


def _left_out() -> set:
    """The areas this install or this account does not have at all, so no text names them. (A tab a person only hid from the
    sidebar is known to that one device, static/js/layout.js, and still opens: it is not left out.)"""
    from core import accounts, business_brand
    try:
        if business_brand.load():                            # static/js/businessBrand.js BUSINESS_HIDDEN_TABS and _MODES
            return {"cookbook", "forge"}
        return set() if accounts.has_machine_access() else {"forge"}
    except Exception:
        logger.exception("could not tell which areas are off here")
        return set()


def block(kind: str = "chat", look_ups: bool = False) -> str:
    """The always-there text. kind: "chat" (any model with tools) or "call" (the talking model); look_ups: that model has quick
    look-ups of its own in the call."""
    if not enabled():
        return ""
    off = _left_out()
    areas = "\n".join(f"- {e.label}: {e.area}" for e in ENTRIES if e.area and e.id not in off)
    ours = [t["name"] for t in _tabs() if t["ours"]]
    earlier = f" (earlier {', '.join(EARLIER_NAMES)})" if EARLIER_NAMES else ""
    start = (f"The app you are in is {APP_NAME}{earlier}, on this person's computer and phone. "
             f"\"The app\", \"here\", or a word that only sounds like {APP_NAME} means it. Its areas:\n{areas}\n"
             f"- Added tabs: {', '.join(ours + ['any the person added' + ('' if kind == 'call' else f' ({TOOL} lists them)')])}\n")
    if kind == "call":
        reach = "with your own quick look-ups in this call, and by handing over the rest" if look_ups else "by handing the work over"
        return start + (f"You reach all of it {reach}: finding a chat or note, changing a setting, opening or explaining any part. "
                        "Never say you cannot, that you do not know the app, or ask which one is meant, before that work came back empty.")
    return start + (f"Before you say something is not possible, not there, or ask which one is meant, call {TOOL} with a few words: it says "
                    "where a thing is in the app, whether it is on, which of your tools does it or that you have none, and finds the person's own chats, "
                    "projects, bots, tabs and notes by name.")


# -- words -----------------------------------------------------------------------------------------------------------------

_STOP = frozenset("""a an and any are as at be been but by can could did do does for from get give go has have he her hey hi him his how i if in into
is it its just kann let lets like may me mean mine my need of on once one open or our please see she should show so some take tell than that
the their them then there these they thing this those to turn us use using want was we were what when where whether which who why will with
would you your yours off find look switch enable disable change set put name named called about here app only also not no yes ok okay
much many more less very own tomorrow tonight today now later again something anything everything""".split())
# Words nearly every request has: they count little beside another word.
_WEAK = frozenset({"make", "create", "build", "add", "new", "mode", "page", "work", "start", "stop", "write", "read", "send", "see", "list"})
# A word that says which kind of thing of the person's is meant.
_KINDS = {"chat": "chat", "chats": "chat", "conversation": "chat", "session": "chat", "thread": "chat", "project": "project", "bot": "bot", "agent": "bot",
          "room": "room", "note": "note", "todo": "note", "task": "task", "automation": "task", "job": "task", "document": "document", "file": "document",
          "tab": "tab", "contact": "contact", "vault": "vault", "design": "design", "event": "event", "meeting": "event", "appointment": "event", "mini": "make", "artifact": "make"}


def _stem(word: str) -> str:
    for end, least in (("ies", 5), ("ing", 6), ("ed", 5), ("es", 6), ("s", 4)):
        if word.endswith(end) and len(word) >= least and not word.endswith("ss"):
            return word[:-len(end)] + ("y" if end == "ies" else "")
    return word


def _tokens(text) -> list[str]:
    """Every word, in one written form."""
    plain = re.sub(r"['’]s\b", "", str(text or "").casefold()).replace("-", " ")
    return [_stem(w) for w in re.findall(r"[^\W_]+", plain)]


def _wanted(text) -> list[str]:
    plain = re.sub(r"['’]s\b", "", str(text or "").casefold()).replace("-", " ")
    return [_stem(w) for w in re.findall(r"[^\W_]+", plain) if w not in _STOP]


def _sound(word: str) -> str:
    """A rough written form of how a word sounds, to compare a misheard name with."""
    w = re.sub(r"[^a-z]", "", word.casefold())
    for old, new in (("ch", "k"), ("ph", "f"), ("gh", ""), ("ck", "k"), ("qu", "k"), ("c", "k"), ("q", "k"), ("x", "ks"), ("z", "s"),
                     ("ai", "i"), ("ay", "i"), ("ei", "i"), ("ey", "i"), ("ie", "i"), ("y", "i"), ("ou", "o"), ("au", "o"), ("u", "o")):
        w = w.replace(old, new)
    return re.sub(r"(.)\1+", r"\1", re.sub(r"(?<=[aeiou])h\b", "", w))


@lru_cache(maxsize=512)
def is_app_name(word: str) -> bool:
    """Whether a word, or two words heard for one, is the app's name or sounds like it. Only a guess for the second: ask it when
    nothing else fits."""
    heard = _sound(word)
    if len(heard) < 3:
        return False
    for name in (APP_NAME, *EARLIER_NAMES):
        if word.casefold().strip() == name.casefold():
            return True
    mine = _sound(APP_NAME)
    return heard[0] == mine[0] and heard[-1] == mine[-1] and difflib.SequenceMatcher(None, heard, mine).ratio() >= 0.72


def heard(limit: int = HINTS) -> list[str]:
    """Names worth telling a speech recognizer: the app, its areas, and this person's own tabs, bots, rooms and projects."""
    if not enabled():
        return []
    names = [APP_NAME] + [e.label for e in ENTRIES if e.area] + ["vault", "light mode", "dark mode"] + [t["name"] for t in _tabs()]
    for read in (_bots, _projects):
        try:
            names += [row["name"] for row in read(None)]
        except Exception:
            logger.exception("names for the recognizer could not be read")
    clean = (re.sub(r"[^\w' &-]", " ", str(n)).strip()[:40] for n in names)
    return list(dict.fromkeys(n for n in clean if n))[:limit]


# -- the Settings pages, from the list the window draws ------------------------------------------------------------------------

_ROW = re.compile(r"""\{\s*id:\s*(["'])(?P<id>[a-z0-9-]+)\1,\s*label:\s*(["'])(?P<label>.*?)\3,""")


def _text_after(source: str, field: str) -> str:
    found = re.search(field + r""":\s*(["'`])(.*?)(?<!\\)\1""", source, re.S)
    return re.sub(r"\\(.)", r"\1", found.group(2)) if found else ""


@lru_cache(maxsize=2)
def _sections_at(path: str, stamp: float) -> tuple:
    with open(path, encoding="utf-8") as handle:
        source = handle.read()
    start = source.index("const SECTION_GROUPS = [")
    source = source[start:source.index("\n];", start)]
    rows, group_admin = [], False
    found = list(_ROW.finditer(source))
    for at, match in enumerate(found):
        body = source[match.end():found[at + 1].start() if at + 1 < len(found) else len(source)]
        head = body[:80]
        if "sections:" in head:      # a group, not a page
            group_admin = "admin: true" in head
            continue
        words = re.search(r"keywords:\s*\[(.*?)\]", body, re.S)
        feature = re.search(r"\bfeature:\s*[\"']([a-z_]+)[\"']", body)
        rows.append({"id": match["id"], "label": match["label"], "admin": group_admin or bool(re.search(r"\badmin:\s*true", body)),
                     "feature": feature.group(1) if feature else "",
                     "what": _text_after(body, "description"),
                     "words": ";".join(re.findall(r"""["'](.*?)["']""", words.group(1))) if words else ""})
    return tuple(rows)


def sections() -> tuple:
    """Every page of Settings: id, name, what it says about itself, its search words, who sees it."""
    try:
        return _sections_at(SETTINGS_JS, os.path.getmtime(SETTINGS_JS))
    except (OSError, ValueError):
        logger.exception("the pages of Settings could not be read")
        return ()


def _page_name(page: str) -> str:
    return next((s["label"] for s in sections() if s["id"] == page), page)


# -- what is on here -----------------------------------------------------------------------------------------------------------

def _need(need: str, ctx, offered: set) -> tuple[bool, str]:
    """(is it on for this person, how it is turned on)"""
    from core import accounts, settings
    if need == "machine":
        return accounts.has_machine_access(), "it needs access to this computer, which an admin gives in Settings > Users."
    if need == "computer":
        from core import system_prompt
        return system_prompt.computer_allowed(ctx.is_admin), "an admin turns it on in Settings > Computer use."
    if need == "desktop":
        return True, ""
    if need == "email":
        from core import email_send, tool_registry
        owner = tool_registry._tab_task_owner(ctx)
        return bool(owner and email_send.accounts(owner)), "connect a mail account in the Email page or in Settings > Connectors."
    if need == "model":
        from core import model_endpoints
        return bool(model_endpoints.list_endpoints()), "add one in Settings > Add Models."
    if need == "mac":
        return any(name.startswith("mac_") for name in offered), "pair the Mac in Settings > Remote access and turn its sources on."
    if need.startswith("tab:"):
        slug = need[4:]
        return any(t["id"] == slug for t in _tabs()), "its tab is added in Tool Store > Tabs."
    raise ValueError(need)


def _belongs(name: str, patterns: tuple) -> bool:
    return any(name == p or (p.endswith("*") and name.startswith(p[:-1])) for p in patterns)


def _offered(ctx) -> dict:
    """The tools this caller really has, name -> spec: its surface, its account, its bot's own grants."""
    from core import tool_registry
    rows = tool_registry.specs(ctx.surface or tool_registry.CLAUDE, ctx.is_admin, agent=bool(ctx.agent_id), helper=ctx.helper,
                               read_only=ctx.read_only, session_id=ctx.session_id, bot_id=ctx.agent_id)
    return {s.name: s for s in rows}


# -- finding a part of the app -------------------------------------------------------------------------------------------------

def _corpus(ctx, offered: dict) -> list[dict]:
    """Everything of the app a question may mean, each with a name, the words for it, and its text."""
    from core import business_brand
    from services import chat_settings, settings_catalog
    rows = [{"kind": "area", "ref": e, "name": e.label, "words": e.words, "text": e.what} for e in ENTRIES
            if e.id not in _left_out() or e.id == "forge" and not business_brand.load()]      # Forge without access: told as not on
    from core import host_features
    rows += [{"kind": "page", "ref": s, "name": s["label"], "words": s["words"], "text": s["what"]}
             for s in sections() if not s["feature"] or host_features.enabled(s["feature"])]
    rows += [{"kind": "setting", "ref": s, "name": s.label, "words": s.words, "text": f"{s.id} {_page_name(s.page)}", "loose": True}
             for s in settings_catalog.catalog().values() if s.kind != settings_catalog.PAGE and chat_settings._on_its_page(s)]
    rows += [{"kind": "tool", "ref": s, "name": s.name.replace("_", " "), "words": "", "text": s.description[:240]} for s in offered.values() if s.name != TOOL]
    rows += [{"kind": "tab", "ref": t, "name": t["name"], "words": t["id"], "text": t["what"]} for t in _tabs() if t["ours"]]
    for row in rows:
        row["n"], row["t"] = set(_tokens(row["name"])), set(_tokens(row["text"]))
        phrases = [_tokens(p) for p in (row["words"].split(";") if not row.get("loose") else []) if p.strip()]
        row["p"] = phrases + [_tokens(row["name"])]
        row["w"] = {w for p in phrases for w in p} | (set(_tokens(row["words"])) if row.get("loose") else set())
    return rows


def _holds(line: list, phrase: list) -> bool:
    return bool(phrase) and any(line[i:i + len(phrase)] == phrase for i in range(len(line) - len(phrase) + 1))


_WEIGHT = {"area": 1.25, "page": 1.05, "setting": 1.0, "tab": 1.2, "tool": 0.6}


def _ranked(question: str, rows: list[dict]) -> tuple[list[tuple[float, dict]], set, set]:
    """(the parts that fit, best first; the words no part knows; those of them that only sound like the app's name)"""
    line, wanted = _tokens(question), list(dict.fromkeys(_wanted(question)))
    said = re.findall(r"[^\W_]+", question.casefold())
    raw = {_stem(w): w for w in said}
    known: dict = {}
    for row in rows:
        for word in row["n"] | row["w"] | row["t"]:
            known[word] = known.get(word, 0) + 1
    names = {_stem(n.casefold()) for n in (APP_NAME, *EARLIER_NAMES)}
    unknown = {w for w in wanted if w not in known and w not in names}
    heard_so = {w for w in unknown if is_app_name(raw.get(w, w))}     # a word nothing here knows, that sounds like the app's name
    for one, two in zip(said, said[1:]):       # the name heard as two words
        if {_stem(one), _stem(two)} <= unknown | set(_STOP) and unknown & {_stem(one), _stem(two)} and is_app_name(one + two):
            heard_so |= {_stem(one), _stem(two)}
    unknown = unknown - heard_so
    wanted = [w for w in wanted if w not in heard_so]
    if wanted and set(wanted) <= names:                       # the app itself
        return [], set(), set()
    wanted = [w for w in wanted if w not in names]
    rare = {w: math.log(1 + len(rows) / (1 + known[w])) * (0.3 if w in _WEAK and len(wanted) > 1 else 1) for w in wanted if w in known}
    scored = []
    for row in rows:
        score, hit = 0.0, 0
        for word, worth in rare.items():
            part = 3.0 if word in row["n"] else 2.2 if word in row["w"] else 0.8 if word in row["t"] else 0.0
            score += part * worth
            hit += part >= 2
        if line in row["p"]:                                  # asked for by its very name, whatever words that is made of
            score, hit = score + 8.0, max(1, len(wanted))
        if not score:
            continue
        if row["kind"] == "tool" and not any(w not in _WEAK and w in row["n"] for w in rare):
            continue                                          # a tool that only shares "update" or a word of its description
        spoken = max((len(p) for p in row["p"] if _holds(line, p)), default=0)
        score += 5.0 * spoken if spoken > 1 else 3.0 * spoken
        score *= (0.4 + 0.6 * hit / max(1, len(wanted))) * _WEIGHT[row["kind"]]
        scored.append((score, row))
    scored.sort(key=lambda pair: -pair[0])
    return scored, unknown, heard_so


def _named_so(question: str, scored: list, chosen: list) -> list[dict]:
    """The one or two settings that a part's own phrase names too ("captions": Calls, and the captions' own settings): the phrase puts the
    part so far ahead that they would be left out. The phrase must be a third of the setting's name, so "bot" does not bring them all."""
    words = set(_wanted(question))
    if not words - _WEAK:
        return []
    share = {id(row): len(words) / len(have) for _, row in scored if row["kind"] == "setting" and words <= (have := set(_wanted(row["name"])))}
    rows = [row for _, row in scored if share.get(id(row), 0) >= 1 / 3]
    return [row for row in sorted(rows, key=lambda r: -share[id(r)])[:2] if not any(row is c for c in chosen)]


async def _setting_line(ctx, entry, offered: dict) -> str:
    from services import chat_settings, settings_catalog as catalog
    place = entry.place or f"Settings > {_page_name(entry.page)}"
    line = f"Setting \"{entry.label}\": {place}."
    try:
        user = chat_settings.trusted_user(ctx)
        if not chat_settings._allowed(entry, user):
            return line + " Only an admin changes it."
        if not (entry.kind == catalog.DEVICE or entry.per_bot or entry.people):
            value = await catalog.read(entry, user, "")
            if catalog.own_words(entry, value):
                line += f" Now: {catalog.words_of(entry, value)}."
    except Exception:       # what it holds is extra: the place and the way to change it still help
        logger.debug("a setting could not be read for the map", exc_info=True)
    if entry.type == "choice" and len(entry.choices) <= 8:
        line += f" Takes: {', '.join(map(str, entry.choices))}."
    if entry.help and len(entry.help) < 90:
        line += f" {entry.help}"
    if chat_settings.CHANGE in offered:
        return line + f" You change it: {chat_settings.CHANGE} setting={entry.id}" + (" with the bot's name." if entry.per_bot else ".")
    if "kip_change_setting" in offered:
        return line + " You may have it in kip_change_setting."
    return line + " You have no tool for it here: the person changes it there."


def _tool_names(entry: Entry, question: list, offered: dict) -> list[str]:
    mine = [s for s in offered.values() if _belongs(s.name, entry.tools)]
    wanted = set(question)
    return [s.name for s in sorted(mine, key=lambda s: -len(wanted & set(_tokens(s.name.replace("_", " ") + " " + s.description[:160]))))][:5]


def _area_line(entry: Entry, ctx, question: list, offered: dict) -> str:
    where = f" Where: {entry.place}{f' ({entry.route})' if entry.route else ''}." if entry.place else ""
    line = f"{entry.label}: {entry.what}{where}"
    if entry.id == "version":
        from services import remote_update
        line += f" Running now: {remote_update.current_version()}."
    for need in entry.needs:
        try:
            on, how = _need(need, ctx, set(offered))
        except Exception:
            logger.exception("could not tell whether %s is on", need)
            continue
        if not on:
            line += f" NOT ON here yet: {how}"
    tools = _tool_names(entry, question, offered)
    if tools:
        line += f" Your tools: {', '.join(tools)}."
    elif entry.id == "vault" and _may(ctx, "search_vault"):
        line += " Your own file tools open it: it is your working folder."
    elif entry.tools:
        line += " You have no tool for it in this conversation: tell the person where it is."
    pages = [f"Settings > {_page_name(p)}" for p in entry.settings if _page_name(p) not in entry.place]
    return line + (f" Its settings: {'; '.join(pages)}." if pages and entry.id != "settings" else "")


async def _line(row: dict, ctx, question: list, offered: dict) -> str:
    ref = row["ref"]
    if row["kind"] == "area":
        return _area_line(ref, ctx, question, offered)
    if row["kind"] == "page":
        return f"Settings > {ref['label']} (/settings/{ref['id']}): {ref['what'][:220]}" + (" For admins only." if ref["admin"] else "")
    if row["kind"] == "setting":
        return await _setting_line(ctx, ref, offered)
    if row["kind"] == "tab":
        return f"{ref['name']}, an added tab in the sidebar (/tab/{ref['id']}): {ref['what'][:160]}"
    return f"Your tool {ref.name}: {re.split(r'(?<=[.;])\s', ref.description)[0][:200]}"


# -- the person's own things --------------------------------------------------------------------------------------------------

def _owners(ctx) -> Optional[list]:
    """The names this person's chats are saved under; None when the app has only one person."""
    from core import accounts
    from core.auth import SINGLE_USER, owner_or_default
    from services import chat_settings
    user = chat_settings.trusted_user(ctx)
    return None if user == SINGLE_USER or owner_or_default(None) == user else accounts.names_of(user)


def _chat_rows(ctx) -> list[dict]:
    from core.session_manager import session_manager
    names = _owners(ctx)
    return [h for name in (names if names is not None else [None])
            for h in session_manager.list_sessions(include_agents=not ctx.agent_id, owner_user=name, archived=None)]


def _chats(ctx) -> list[dict]:
    from core import chat_bot
    from core import projects
    from services.agent_service import agent_service
    here = bool(ctx.agent_id and chat_bot.answering_here(ctx.session_id))   # a bot in a project's chat: not other projects' chats
    named = {p["id"]: f"in the project {p['name']}" for p in projects.list_projects()}
    if not ctx.agent_id:
        named |= {b["id"]: f"with the bot {b['name']}" for b in agent_service.list_agents()}

    def where(h) -> str:
        return ", ".join(filter(None, (named.get(h.get("agent_id") or h.get("project_id")), "archived" if h.get("archived_at") else "")))
    return [{"name": h["title"], "at": f"/bots/{h['agent_id']}/chats/{h['id']}" if h.get("agent_id") else f"/chats/{h['id']}",
             "when": h.get("updated_at"), "id": h["id"], "more": where(h), "mark": "chat history"}
            for h in _chat_rows(ctx) if h["id"] != ctx.session_id and h.get("title")
            and not (here and chat_bot.other_project(ctx.session_id, h["id"]))]


def _projects(ctx) -> list[dict]:
    from core import projects
    return [{"name": p["name"], "at": f"/projects/{p['id']}", "when": p.get("updated_at"),
             "mark": PROJECT_MARK if p.get("name_from_outside") else ""} for p in projects.list_projects()]


def _bots(ctx) -> list[dict]:
    from services.agent_service import agent_service
    from services import bot_peers
    asks = ctx.agent_id if ctx else None
    seen = bot_peers.reach(asks) | {asks} if asks else None      # a bot: those list_peers tells it of
    return [{"name": b["name"], "at": f"/bots/{b['id']}"} for b in agent_service.list_agents()
            if not b.get("hidden") and (seen is None or b["id"] in seen)]


def _notes(ctx) -> list[dict]:
    from services.notes_service import notes_service
    return [{"name": str(n.get("text") or "")[:90], "at": "/notes", "when": n.get("updated_at"), "more": f"due {n['due_date']}" if n.get("due_date") else ""}
            for n in notes_service.list_notes(include_completed=False)]


def _tasks(ctx) -> list[dict]:
    from services.task_service import task_service
    return [{"name": t["name"], "at": "/automations", "more": "" if t.get("enabled", True) else "paused"} for t in task_service.list_tasks()]


def _documents(ctx) -> list[dict]:
    from core import chat_bot
    from services import documents_service
    hidden = chat_bot.hidden_documents(ctx.session_id) if ctx.agent_id else ()
    return [{"name": d["title"], "at": f"/library/documents?doc={d['id']}", "when": d.get("updated_at")}
            for d in documents_service.list_documents() if d["id"] not in hidden]


def _contacts(ctx) -> list[dict]:
    from core.contacts_store import list_contacts
    return [{"name": c.get("name") or c.get("email") or "", "at": "", "more": c.get("email") or ""} for c in list_contacts()]


def _designs(ctx) -> list[dict]:
    from core import design_store
    from services import chat_settings
    user = chat_settings.trusted_user(ctx)
    return [{"name": d.get("title") or "", "at": f"/library/designs/{d['id']}", "mark": "design content"} for d in design_store.list_designs()
            if design_store.visible_to(d, user if isinstance(user, str) else None, ctx.is_admin)]


def _makes(ctx) -> list[dict]:
    from core import chat_makes
    from services import chat_settings
    user = str(chat_settings.trusted_user(ctx))
    return [{"name": m.get("title") or "", "at": f"/library/makes/{m['id']}", "when": m.get("updated"), "mark": "make content"} for m in chat_makes.list_all()
            if chat_makes.visible(m, user, ctx.is_admin)]


def _events(ctx) -> list[dict]:
    from datetime import datetime, timedelta, timezone
    from services.calendar_service import calendar_service
    now = datetime.now(timezone.utc)
    return [{"name": e.get("title") or "", "at": f"/calendar/{e['start'][:10]}", "more": e["start"][:16].replace("T", " "),
             "mark": "synced calendar events" if e.get("sync_id") else ""}
            for e in calendar_service.list_range((now - timedelta(days=30)).isoformat(), (now + timedelta(days=180)).isoformat())]


def _own_tabs(ctx) -> list[dict]:
    return [{"name": t["name"], "at": f"/tab/{t['id']}", "more": t["what"][:80], "mark": TAB_MARK} for t in _tabs() if not t["ours"]]


# kind -> (its reader, the read tool a bot must have to be told of it)
_READERS = {"chat": (_chats, "search_sessions"), "project": (_projects, "search_sessions"), "bot": (_bots, "list_peers"), "tab": (_own_tabs, "list_tab_tasks"),
            "note": (_notes, "list_notes"), "task": (_tasks, "list_tasks"), "document": (_documents, "list_documents"),
            "contact": (_contacts, "list_contacts"), "design": (_designs, "design_read"),
            "make": (_makes, "make_read"), "event": (_events, "list_upcoming_events")}
_ONLY_ASKED = {"contact", "design", "make", "event"}       # read only when the question names the kind: slower, or rarely meant


def _may(ctx, tool: str) -> bool:
    """Whether this caller may be told: a bot only what its own grants let it read."""
    if not tool:
        return not ctx.helper
    if not ctx.agent_id:
        return True
    from services import bot_grants
    asked = [tool, "Read"] if tool == "search_vault" else [tool]
    return not bot_grants.native_hidden(bot_grants.Scope(ctx.agent_id, None, ctx.is_admin), asked)


def _fit(name: str, wanted: list[str], as_written=frozenset()) -> float:
    have = set(_tokens(name))
    hit = sum(1 for w in wanted if w in have or (len(w) > 4 and w not in as_written and difflib.get_close_matches(w, have, 1, 0.84)))
    return hit / len(wanted) if hit else 0.0


def _day(when: float) -> str:
    """The day as people say it, so that "the one from today" can be picked."""
    then, now = time.localtime(when), time.localtime()
    if then[:3] == now[:3]:
        return time.strftime("today %H:%M", then)
    return "yesterday" if then[:3] == time.localtime(time.time() - 86400)[:3] else time.strftime("%Y-%m-%d", then)


def _facts(ctx, question: str, heard_so=frozenset(), only_whole: bool = False) -> tuple[list[tuple[str, str]], list[str]]:
    """(the person's own things that fit the question, likeliest first and then newest, each a line and its mark; the kinds that were looked through). heard_so: words that may
    only be the app's name misheard, so a thing must be called exactly that. only_whole: the app knows every word itself, so a thing counts only when it is of
    the kind asked for and has all of them ("the budget chat"), and not when it shares one ("call me when a task fails")."""
    said = _tokens(question)
    kinds = {_KINDS[w] for w in said if w in _KINDS}
    wanted = [w for w in dict.fromkeys(_wanted(question)) if w not in _KINDS and w != _stem(APP_NAME.casefold())]
    listed = kinds & {"tab", "project"} if not wanted else set()      # "my tabs": no other tool lists these two
    if not wanted and not listed:
        return [], []
    found, looked = [], []

    def through(names) -> None:
        for kind in names:
            read, tool = _READERS[kind]
            if not _may(ctx, tool):
                continue
            try:
                rows = read(ctx)
            except Exception:
                logger.exception("the map could not read this person's %ss", kind)
                continue
            looked.append(kind)
            if listed:
                found.extend((1.0, kind, r) for r in rows)
                continue
            fits = sorted(((f, r) for r in rows if (f := _fit(r["name"], wanted, heard_so)) >= (1 if only_whole else 0.5 if len(wanted) < 4 else 0.4)),
                          key=lambda p: (-p[0], -(p[1].get("when") or 0)))
            best = fits[0][0] if fits else 0
            found.extend((f + (0.2 if kind in kinds else 0), kind, r) for f, r in fits[:4] if f >= best - 0.01)

    first = [k for k in _READERS if k in kinds]
    through(first)
    if not found and not only_whole and not listed:
        through([k for k in _READERS if k not in kinds and k not in _ONLY_ASKED])
    if not heard_so and not only_whole and not listed and (not found or max(f for f, _, _ in found) < 1) and (not kinds or kinds & {"chat", "vault", "note", "document"}):
        found += _inside(ctx, " ".join(wanted), kinds, looked)
    found.sort(key=lambda p: (-p[0], -(p[2].get("when") or 0)))
    lines = []
    for _, kind, row in found[:MOST_FACTS]:
        when = f", {_day(row['when'])}" if row.get("when") else ""
        more = f", {row['more']}" if row.get("more") else ""
        lines.append((f"- {kind}: {row['name'][:120]}{more}{when}{' at ' + row['at'] if row['at'] else ''}", row.get("mark", "")))
    return lines, looked


def _inside(ctx, words: str, kinds: set, looked: list) -> list:
    """What was said in a chat, or stands in a vault note, when no name fits."""
    from core import chat_bot, memory_tools
    out = []
    if (not kinds or "chat" in kinds) and _may(ctx, "search_sessions"):
        names = _owners(ctx)
        here = bool(ctx.agent_id and chat_bot.answering_here(ctx.session_id))
        hits = [h for name in (names if names is not None else [None])
                for h in memory_tools.search_sessions(words, exclude_session_id=ctx.session_id, max_results=3, owner_user=name)]
        out += [(0.45, "chat that says it", {"name": h["session_title"], "at": f"/chats/{h['session_id']}", "when": h.get("ts"), "more": h["snippet"][:110], "mark": "chat history"})
                for h in hits if not (here and chat_bot.other_project(ctx.session_id, h["session_id"]))]
        looked.append("what was said in chats")
    if (not kinds or kinds & {"vault", "note", "document"}) and _may(ctx, "search_vault"):
        try:
            out += [(0.4, "vault note", {"name": h["path"], "at": "/library/vault", "more": h["snippet"][:110], "mark": "vault content"})
                    for h in memory_tools.search_vault(words, max_results=3) if _fit(f"{h['path']} {h['snippet']}", words.split()) > 0.6]
            looked.append("vault")
        except Exception:
            logger.exception("the map could not search the vault")
    return out


def _where_kept(ctx, entry_ids: set) -> str:
    """The person's own vault folder, told when the vault was asked for."""
    if "vault" not in entry_ids or not _may(ctx, "search_vault"):
        return ""
    from core import vault
    return f"- the vault folder: {vault.chosen_vault_dir()}"


# -- the answer ----------------------------------------------------------------------------------------------------------------

def find(words: str, ctx, limit: int = 3) -> list[dict]:
    """The places in the app that fit, best first, for a tool that opens one: {id, kind, label, place, route}. Only places that have
    an address; nothing of the person's own."""
    if not enabled():
        return []
    out = []
    scored, _, _ = _ranked(str(words or "")[:300], _corpus(ctx, {}))
    for score, row in scored:
        if len(out) >= limit or score < scored[0][0] * 0.55:
            break
        ref, kind = row["ref"], row["kind"]
        if kind == "area":
            hit = {"id": ref.id, "place": ref.place, "route": ref.route}
        elif kind == "tab":
            hit = {"id": ref["id"], "place": "a tab in the sidebar", "route": f"/tab/{ref['id']}"}
        else:                                                # a Settings page, or the page a setting is on
            page = ref["id"] if kind == "page" else ref.page
            hit = {"id": page, "place": f"Settings > {_page_name(page)}", "route": f"/settings/{page}" if any(s["id"] == page for s in sections()) else ""}
        if hit["route"] and hit["route"] not in {h["route"] for h in out}:
            out.append({**hit, "kind": kind, "label": row["name"]})
    return out


async def look_up(question: str, ctx, limit: int = 4) -> str:
    """The tool's answer. OwnText while it holds only the app's own words; the person's things come fenced and mark the turn."""
    question = str(question or "").strip()[:300]
    offered = await asyncio.to_thread(_offered, ctx)
    rows = _corpus(ctx, offered)
    scored, unknown, heard_so = _ranked(question, rows)
    spoken = _tokens(question)
    best = scored[0][0] if scored else 0.0
    chosen, seen = [], set()
    for score, row in scored:
        if score < best * 0.55 or len(chosen) >= limit:
            break
        ref = row["ref"]
        if row["kind"] == "tool" and any(_belongs(ref.name, BY_ID[i].tools) for i in seen if i in BY_ID):
            continue          # already named with its area
        if row["kind"] == "page" and any(ref["id"] in BY_ID[i].settings for i in seen if i in BY_ID):
            continue
        chosen.append(row)
        seen.add(ref.id if row["kind"] in ("area", "setting") else ref["id"] if row["kind"] in ("page", "tab") else ref.name)
    if chosen and chosen[0]["kind"] == "area" and spoken in chosen[0]["p"]:
        chosen += _named_so(question, scored, chosen)
    facts, looked = [], []
    if unknown or heard_so or any(w in _KINDS for w in spoken):
        facts, looked = await asyncio.to_thread(_facts, ctx, question, heard_so, not unknown and not heard_so)
    if not chosen and not unknown and not facts:
        return OwnText(block() or "Unknown tool.")
    if facts:                    # the question is about something of the person's: the app part is only a hint
        chosen = chosen[:1]
    lines = [await _line(row, ctx, spoken, offered) for row in chosen]
    kept = _where_kept(ctx, {chosen[0]["ref"].id} if chosen and chosen[0]["kind"] == "area" else set())
    facts += [(kept, "the text in Vault folder")] if kept else []      # a typed value, as find_settings marks one
    parts = ["In the app:\n" + "\n".join(f"- {line}" for line in lines)] if lines else []
    if looked and not facts and (unknown or not lines):
        parts.append(f"Nothing of the person's is called that (looked through: {', '.join(dict.fromkeys(looked))}). Not looked in: "
                     + ("mail (list_email searches it), " if "list_email" in offered else "") + "other connected services. Look there before you ask.")
    if not facts:
        return OwnText("\n".join(parts) or f"Nothing in {APP_NAME} is called that. Try other words, or your other search tools, before you say it is not there.")
    from core.untrusted import wrap_untrusted
    if ctx.turn_taint:
        for mark in dict.fromkeys(mark for _, mark in facts if mark):
            ctx.turn_taint.mark(mark)
    names = [line for line, _ in facts if line != kept]
    if len(names) > 1:
        parts.append("Several of the person's things fit, the likeliest first, then the newest. Pick by what the request says (its place, its day), "
                     "else take the first; ask only when nothing tells them apart and it matters.")
    parts.append(wrap_untrusted("names of this person's own things", "\n".join(line for line, _ in facts)))
    return "\n".join(parts)
