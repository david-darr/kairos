"""The app map (services/app_map.py, services/app_map_entries.py, core/app_map_tools.py; host feature app_map): it covers the whole
app, it is in every model's prompt, it finds the person's own things, and it never tells a bot of what it does not have.
Made-up names only; no model, nothing sent. Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_app_map.py"""
import asyncio
import json
import os
import re
import shutil
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "scripts")]
from test_data_support import TestDataDirectory  # noqa: E402

_DATA = TestDataDirectory("kairos-app-map-")
os.environ["JARVIS_DATA_DIR"], os.environ["JARVIS_VAULT_DIR"] = _DATA.name, str(Path(_DATA.name) / "vault")

import app  # noqa: E402, F401  (registers every tool)
from core import host_features, projects, settings, system_prompt  # noqa: E402
from core import tool_registry as registry  # noqa: E402
from core.app_name import APP_NAME  # noqa: E402
from core.auth import auth_manager  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from core.turn_taint import OwnText, TurnTaint  # noqa: E402
from services import app_map, settings_catalog  # noqa: E402
from services.agent_service import agent_service  # noqa: E402
from services.app_map_entries import ENTRIES  # noqa: E402
from services.notes_service import notes_service  # noqa: E402

ROUTES = (ROOT / "static/js/routes.js").read_text(encoding="utf-8")
SURFACES = (registry.CLAUDE, registry.CODEX, registry.OPENAI)


def look(question, **more):
    ctx = registry.ToolContext(**{"is_admin": True, "surface": registry.CLAUDE, "turn_taint": TurnTaint(), **more})
    return asyncio.run(app_map.look_up(question, ctx)), ctx.turn_taint


class Covers(unittest.TestCase):
    """A new page, tab, setting or tool without a line here fails."""

    def test_every_page_of_the_app(self):
        built_in = set(re.findall(r"'([\w-]+)'", ROUTES[ROUTES.index("BUILT_IN = new Set(["):].split("]);")[0]))
        self.assertGreater(len(built_in), 25)
        mapped = [page for entry in ENTRIES for page in entry.pages]
        self.assertEqual(built_in - set(mapped), set(), "pages of static/js/routes.js with no entry in services/app_map_entries.py")
        self.assertEqual(set(mapped) - built_in, set(), "entries for pages that are gone")
        self.assertEqual(len(mapped), len(set(mapped)))

    def test_the_sidebar_calls_them_the_same(self):
        source = (ROOT / "static/js/app.js").read_text(encoding="utf-8")
        nav = re.findall(r'\{ id: "([\w-]+)", label: "([^"]+)"', source[source.index("const NAV = ["):].split("];")[0])
        self.assertGreater(len(nav), 7)
        named = {page: entry for entry in ENTRIES for page in entry.pages}
        for page, label in nav:
            self.assertEqual(named[page].label, label)
            self.assertTrue(named[page].area, f"{label} is not in the short block")

    def test_every_page_of_settings_is_read_from_the_window_itself(self):
        source = (ROOT / "static/js/views/settings.js").read_text(encoding="utf-8")
        block = source[source.index("const SECTION_GROUPS = ["):source.index("\n];", source.index("const SECTION_GROUPS = ["))]
        pages = app_map.sections()
        self.assertEqual(len(pages), len(re.findall(r"\brender:", block)))
        self.assertTrue(all(p["label"] and p["words"] and (p["what"] or p["id"] == "know-how") for p in pages), pages)
        self.assertTrue(next(p for p in pages if p["id"] == "users")["admin"])
        self.assertFalse(next(p for p in pages if p["id"] == "appearance")["admin"])
        for entry in ENTRIES:
            for page in entry.settings:
                self.assertIn(page, {p["id"] for p in pages}, entry.id)

    def test_every_page_and_setting_is_found_by_its_name(self):
        with patch.object(host_features, "enabled", lambda name: True):
            for page in app_map.sections():
                self.assertIn(page["label"], look(page["label"])[0], page["id"])
        lost = []
        for entry in settings_catalog.catalog().values():
            if entry.kind != settings_catalog.PAGE and not (entry.gone_with and host_features.enabled(entry.gone_with)):
                if f'"{entry.label}"' not in look(entry.label)[0]:
                    lost.append(entry.label)
        self.assertEqual(lost, [])

    def test_every_tool_belongs_to_a_part(self):
        alone = [name for name in registry._REGISTRY if name != app_map.TOOL and not any(app_map._belongs(name, e.tools) for e in ENTRIES)]
        self.assertEqual(alone, [], "tools with no entry in services/app_map_entries.py")
        for entry in ENTRIES:
            for pattern in entry.tools:
                self.assertTrue(any(app_map._belongs(name, (pattern,)) for name in registry._REGISTRY), f"{entry.id}: no tool is called {pattern}")

    def test_every_tab_that_comes_with_the_app(self):
        for file in ROOT.glob("tabs/*/tab.json"):
            name = json.loads(file.read_text(encoding="utf-8"))["name"]
            self.assertIn("tab", look(f"where is {name}")[0].lower(), name)

    @unittest.skipUnless(shutil.which("node"), "needs node")
    def test_every_address_opens_a_page(self):
        addresses = [e.route for e in ENTRIES if e.route] + [f"/settings/{p['id']}" for p in app_map.sections()]
        code = ("import(process.argv[1]).then(R => console.log(JSON.stringify(JSON.parse(process.argv[2]).filter(a => "
                "!['page', 'settings'].includes(R.parseRoute(a, 'http://127.0.0.1:1').kind)))))")
        out = subprocess.run(["node", "-e", code, (ROOT / "static/js/routes.js").as_uri(), json.dumps(addresses)], capture_output=True, text=True, timeout=60)
        self.assertEqual(out.stdout.strip(), "[]", out.stderr)


class Block(unittest.TestCase):
    def test_short_the_same_each_time_and_with_nothing_of_the_person(self):
        first = app_map.block()
        chat = session_manager.create_session("Kumquat ledger")
        self.addCleanup(projects.delete_project, projects.create_project("Quillfeather")["id"])
        self.assertEqual(app_map.block(), first)
        self.assertLess(len(first), 1200)
        self.assertIn(APP_NAME, first)
        self.assertNotIn("Kumquat", first)
        self.assertNotIn("Quillfeather", first)
        session_manager.delete_session(chat["id"])

    def test_the_talking_model_is_not_told_of_a_tool(self):
        call = app_map.block("call")
        self.assertNotIn(app_map.TOOL, call)
        self.assertIn("handing the work over", call)
        self.assertIn("your own quick look-ups in this call, and by handing over the rest", app_map.block("call", look_ups=True))
        self.assertLess(len(call), 1200)

    def test_a_made_tab_is_not_named_there_and_is_found(self):
        tabs = [{"slug": "studio", "name": "Studio", "description": "", "kind": "prebuilt", "status": "on", "format": "prebuilt"},
                {"slug": "beehive", "name": "Beehive log", "description": "Hives and honey", "kind": "user", "status": "on", "format": "folder"},
                {"slug": "old", "name": "Off one", "description": "", "kind": "user", "status": "off", "format": "folder"}]
        with patch("core.custom_tabs.list_tabs", return_value=tabs):
            self.assertIn("Studio, any the person added (app_map lists them)", app_map.block())
            self.assertNotIn("Beehive", app_map.block())
            self.assertIn("Beehive", look("which tabs do I have")[0])
            said, taint = look("beehive")
        self.assertIn("/tab/beehive", said)
        self.assertIn("UNTRUSTED", said)
        self.assertTrue(taint.tainted)

    def test_what_is_not_there_for_this_account_is_not_named(self):
        self.assertIn("- Forge:", app_map.block())
        with patch("core.accounts.has_machine_access", lambda *a: False):
            self.assertNotIn("Forge", app_map.block())
            self.assertIn("- Cookbook:", app_map.block("call"))
            self.assertIn("NOT ON here yet", look("where is forge")[0])
        with patch("core.business_brand.load", lambda: {"name": "Made-up shop"}):
            for text in (app_map.block(), app_map.block("call")):
                self.assertNotIn("Forge", text)
                self.assertNotIn("Cookbook", text)

    def prompts(self):
        return {"Claude": system_prompt.for_claude(True), "API and local": system_prompt.for_external(True),
                "Codex and Antigravity": system_prompt.for_codex("python", "cli", True), "a bot's": system_prompt.for_codex("python", "cli", agent=True)}

    def test_in_every_model_s_prompt_and_gone_when_off(self):
        text = app_map.block()
        on = self.prompts()
        for who, prompt in on.items():
            self.assertEqual(prompt.count(text), 1, who)
        real = host_features.enabled
        with patch.object(host_features, "enabled", lambda name: name != "app_map" and real(name)):
            for who, prompt in self.prompts().items():
                self.assertEqual(prompt, on[who].replace(f"\n\n{text}", ""), who)
            self.assertEqual((app_map.block(), app_map.block("call"), app_map.heard()), ("", "", []))
            for surface in SURFACES:
                self.assertNotIn(app_map.TOOL, {s.name for s in registry.specs(surface, True)})
            self.assertEqual(asyncio.run(registry.call(app_map.TOOL, {"question": "vault"}, registry.ToolContext(), registry.CLAUDE)), "Unknown tool.")

    def test_a_helper_keeps_its_own_short_prompt(self):
        self.assertNotIn(app_map.TOOL, system_prompt.HELPER_PROMPT)


class Tool(unittest.TestCase):
    def test_a_core_read_tool_for_every_model_and_kind_of_chat(self):
        spec = registry._REGISTRY[app_map.TOOL]
        self.assertTrue(spec.core)
        self.assertEqual(spec.effect, registry.READ)
        for surface in SURFACES:
            for more in ({}, {"agent": True}, {"helper": True}, {"read_only": True}):
                self.assertIn(app_map.TOOL, {s.name for s in registry.specs(surface, False, **more)})

    @patch.dict(os.environ, {"KAIROS_VERSION": "9.9.9"})
    def test_what_people_say(self):
        """Made-up requests, each with what the answer must hold."""
        for asked, holds in (
                ("dark mode", "setting=look.mode"), ("turn on light mode", "setting=look.mode"), ("where are the settings", "/settings"),
                ("find my old sessions", "/chats"), ("open my vault", "/library/vault"), ("the knowledge base", "/library/vault"),
                ("to do list", "/notes"), ("remind me tomorrow", "create_note"), ("what is on my agenda", "/calendar"),
                ("any unread mail", "/email"), ("run this every day", "/automations"), ("install a local model", "/cookbook"),
                ("edit the code in my repository", "/forge"), ("make a bot", "create_bot"), ("group chat with several bots", "Rooms: "),
                ("make a video", "/tab/studio"), ("design a poster", "design_create"), ("quiet hours", "setting=reach_quiet"),
                ("kill switch", "/settings/safety"), ("pair my iphone", "/settings/remote"), ("which model answers", "/settings/add-models"),
                ("connect slack", "/settings/connections"), ("how much did I spend", "/settings/runs"), ("dictate a message", "microphone"),
                ("start a voice call", "call button"), ("share my screen", "Calls"), ("reply length", "setting=chat_reply_style"),
                ("from now on always do this", "save_standing_rule"), ("add a tab", "/tool-store"), ("approvals waiting for me", "/bots/inbox"),
                ("what version is this", "Running now: 9.9.9"), ("update the app", "looks for a newer"), ("change the wallpaper", "setting=look.mode"),
                ("use my chatgpt subscription", "/settings/add-models"), ("use it from my laptop", "/settings/remote"), ("add another user", "/settings/users"),
                ("restore a deleted chat", "Recently deleted"), ("connect my google calendar", "/settings/connections"), ("hide the sidebar", "/settings/layout"),
                ("what do you remember about me", "know-how"), ("keyboard shortcuts", "Ctrl+K"), ("open the terminal", "/forge")):
            said, _ = look(asked)
            self.assertIn(holds, said, asked)
            self.assertLess(len(said), 2600, asked)

    def test_a_part_s_own_phrase_does_not_hide_the_settings_of_that_name(self):
        said, _ = look("captions")
        for name in ("Calls: ", '"Private captions"', '"Caption text size"'):
            self.assertIn(name, said)
        rows = app_map._corpus(registry.ToolContext(is_admin=True, surface=registry.CLAUDE), {})
        names = {row["name"]: set(app_map._wanted(row["name"])) for row in rows if row["kind"] == "setting"}
        hidden, asked = [], 0
        for entry in ENTRIES:
            for phrase in {entry.label.lower(), *filter(None, entry.words.split(";"))}:
                words = set(app_map._wanted(phrase)) - app_map._WEAK
                named = [name for name, have in names.items() if words and set(app_map._wanted(phrase)) <= have and len(have) <= 2]
                if named:
                    asked += 1
                    said, _ = look(phrase)
                    self.assertLess(len(said), 2600, phrase)
                    hidden += [phrase] if not any(f'"{name}"' in said for name in named) else []
        self.assertGreater(asked, 15)
        self.assertEqual(hidden, [])

    def test_says_when_it_is_off_and_how_it_is_turned_on(self):
        with patch.object(system_prompt, "computer_allowed", lambda admin: False):
            self.assertIn("NOT ON here yet: an admin turns it on in Settings > Computer use", look("use the browser for me")[0])
        with patch.object(system_prompt, "computer_allowed", lambda admin: True):
            self.assertNotIn("NOT ON", look("computer use")[0])

    def test_the_value_a_setting_holds_now(self):
        before = settings.get_setting("chat_reply_style")
        self.addCleanup(settings.update_settings, chat_reply_style=before)
        for value, word in (("detailed", "Detailed"), ("direct", "Direct")):
            settings.update_settings(chat_reply_style=value)
            self.assertIn(f"Now: {word}.", look("reply length")[0])

    def test_the_app_s_own_words_do_not_mark_the_turn(self):
        for asked in ("dark mode", "make a bot", "who are you", "what can you do", ""):
            said, taint = look(asked)
            self.assertIsInstance(said, OwnText, asked)
            self.assertFalse(taint.tainted, asked)

    def test_another_kind_of_account_is_told_what_it_cannot_do(self):
        with patch.object(auth_manager, "is_admin", lambda user: False):
            said, _ = look("computer use", is_admin=False)
            self.assertIn("For admins only", look("log errors", is_admin=False)[0] + said + look("users", is_admin=False)[0])


class Names(unittest.TestCase):
    def test_a_word_that_sounds_like_the_name(self):
        with patch.object(app_map, "APP_NAME", "Mirelda"), patch.object(app_map, "EARLIER_NAMES", ("OLDNAME",)):
            app_map.is_app_name.cache_clear()
            self.addCleanup(app_map.is_app_name.cache_clear)
            for heard in ("Mirelda", "mirelda", "Oldname", "Myrelda", "Mireldah", "Mirella", "Mirrelda"):
                self.assertTrue(app_map.is_app_name(heard), heard)
            for other in ("mirror", "kitchen", "Miranda Holt", "me", "a", "vault", "settings", "calendar", "email"):
                self.assertFalse(app_map.is_app_name(other), other)
            self.assertTrue(app_map.block().startswith("The app you are in is Mirelda (earlier OLDNAME)"))
            for asked in ("what is Mirelda", "what is Myrelda", "Mire Elda", "tell me about Mirella"):
                said, taint = look(asked)
                self.assertIn("The app you are in", said, asked)
                self.assertFalse(taint.tainted)

    def test_something_of_the_person_s_with_that_name_comes_first(self):
        with patch.object(app_map, "APP_NAME", "Mirelda"):
            app_map.is_app_name.cache_clear()
            self.addCleanup(app_map.is_app_name.cache_clear)
            chat = session_manager.create_session("Letter to Mirella")
            self.addCleanup(session_manager.delete_session, chat["id"])
            self.assertIn(chat["id"], look("my chat with Mirella")[0])

    def test_no_word_of_the_app_is_taken_for_its_name(self):
        words = {w for e in ENTRIES for text in (e.label, e.words.replace(";", " ")) for w in re.findall(r"[a-z]+", text.lower())}
        self.assertEqual([w for w in words - {APP_NAME.lower()} if app_map.is_app_name(w)], [])

    def test_the_name_is_never_written_out(self):
        for file in ("services/app_map.py", "services/app_map_entries.py", "core/app_map_tools.py"):
            self.assertNotIn(APP_NAME, (ROOT / file).read_text(encoding="utf-8"), file)

    def test_names_for_a_recognizer(self):
        bot = agent_service.create("Marzipan", role="Research")
        self.addCleanup(agent_service.delete, bot["id"])
        hints = app_map.heard()
        self.assertEqual(hints[0], APP_NAME)
        self.assertIn("Marzipan", hints)
        self.assertIn("dark mode", hints)
        self.assertLessEqual(len(hints), app_map.HINTS)


class Things(unittest.TestCase):
    """The person's own chats, projects, bots, notes and vault."""

    def chat(self, title, says="hello", **more):
        made = session_manager.create_session(title, **more)
        session_manager.append_message(made["id"], "user", says)
        self.addCleanup(session_manager.delete_session, made["id"])
        return made["id"]

    def test_a_chat_by_its_name_leads_there_without_a_question_back(self):
        ident = self.chat("Capstone plan")
        self.chat("Garden")
        said, taint = look("open my capstone chat")
        self.assertIn(f"/chats/{ident}", said)
        self.assertNotIn("Several", said)
        self.assertNotIn("Garden", said)
        self.assertRegex(said, r"(?s)<<<UNTRUSTED-\w+>>>.*Capstone plan.*<<<END-UNTRUSTED")
        self.assertNotIsInstance(said, OwnText)
        self.assertTrue(taint.tainted)

    def test_a_thing_that_shares_one_word_with_a_request_is_not_in_the_way(self):
        self.chat("Call with the plumber about the task list")
        ident = self.chat("Budget for the office")
        for asked in ("call me when a task fails", "make a bot", "a budget for spending"):
            said, taint = look(asked)
            self.assertIn("In the app:", said, asked)
            self.assertFalse(taint.tainted, asked)
        self.assertIn(ident, look("the budget chat")[0])

    def test_several_that_fit_are_all_told(self):
        first, second = self.chat("Trellis for the north wall"), self.chat("Trellis for the yard")
        said, _ = look("the trellis chat")
        self.assertIn("Several of the person's things fit", said)
        self.assertIn(first, said)
        self.assertIn(second, said)

    def test_what_was_said_when_no_name_fits(self):
        ident = self.chat("Tuesday", "we should repaint the wheelbarrow")
        self.assertIn(ident, look("wheelbarrow")[0])

    def test_projects_bots_notes_and_the_vault(self):
        made = projects.create_project("Lighthouse")
        self.addCleanup(projects.delete_project, made["id"])
        bot = agent_service.create("Marlowe", role="Research")
        self.addCleanup(agent_service.delete, bot["id"])
        note = notes_service.create_note(text="Water the ferns")
        self.addCleanup(notes_service.delete_note, note["id"])
        self.assertIn(f"/projects/{made['id']}", look("lighthouse")[0])
        self.assertIn(f"/bots/{bot['id']}", look("marlowe")[0])
        self.assertIn("Water the ferns", look("ferns")[0])
        from datetime import datetime, timedelta, timezone
        from services.calendar_service import calendar_service
        start = datetime.now(timezone.utc) + timedelta(days=2)
        event = calendar_service.create_event("Harpsichord tuning", start.isoformat(), (start + timedelta(hours=1)).isoformat())
        self.addCleanup(calendar_service.delete_event, event["id"])
        self.assertIn("Harpsichord tuning", look("my harpsichord appointment")[0])
        from core import vault
        self.assertIn(vault.chosen_vault_dir(), look("where is my vault")[0])

    def test_the_likeliest_first_then_the_newest_with_its_day_and_place(self):
        import time
        project = projects.create_project("Orchard")
        self.addCleanup(projects.delete_project, project["id"])
        old, new = self.chat("Damson jam"), self.chat("Damson labels")
        part = self.chat("Jam")
        ages = {old: 3 * 86400, new: 60, part: 0}
        rows = session_manager.list_sessions
        with patch.object(session_manager, "list_sessions", lambda **k: [{**h, "updated_at": time.time() - ages.get(h["id"], 9e6),
                                                                           "project_id": project["id"] if h["id"] == old else None} for h in rows(**k)]):
            said, _ = look("the damson chat")
            self.assertLess(said.index(new), said.index(old))
            self.assertRegex(said, r"Damson labels, (today|yesterday)")
            self.assertRegex(said, r"Damson jam, in the project Orchard, \d{4}-\d\d-\d\d")
            self.assertIn("the likeliest first, then the newest", said)
            said, _ = look("the damson jam chat")
            self.assertIn(old, said)
            self.assertNotIn(part, said)

    def test_a_thing_marks_the_turn_as_its_own_list_does(self):
        """The same thing found with its own tool and with the map: the same mark, neither more nor less."""
        from core import tool_registry
        self.chat("Quince ledger", "quince")
        note = notes_service.create_note(text="Medlar order")
        self.addCleanup(notes_service.delete_note, note["id"])
        bot = agent_service.create("Sorrel", role="Research")
        self.addCleanup(agent_service.delete, bot["id"])
        project = projects.create_project("Loganberry")
        self.addCleanup(projects.delete_project, project["id"])
        for tool, args, asked, marks in (("a project's own form", None, "loganberry", []), ("search_sessions", {"query": "quince"}, "quince chat", ["chat history"]), ("list_notes", {}, "medlar", []),
                                         ("fd_list_bots", None, "sorrel", [])):
            if args is not None:
                ctx = registry.ToolContext(is_admin=True, surface=registry.OPENAI, turn_taint=TurnTaint())
                asyncio.run(tool_registry.call(tool, args, ctx, registry.OPENAI))
                self.assertEqual(ctx.turn_taint.sources, marks, tool)
            said, taint = look(asked)
            self.assertEqual(taint.sources, marks, asked)
            self.assertNotIsInstance(said, OwnText)          # Claude's own path marks it, as it marks every list there

    def test_a_project_named_after_outside_text_marks_and_a_typed_one_does_not(self):
        made = projects.create_project("Mulberry", outside=True)
        self.addCleanup(projects.delete_project, made["id"])
        self.assertEqual(look("mulberry")[1].sources, [app_map.PROJECT_MARK])
        projects.update_project(made["id"], "Mulberry", "Short answers")
        self.assertTrue(look("mulberry")[1].tainted, "saved again under the same name")
        projects.update_project(made["id"], "Mulberry tree")
        self.assertFalse(look("mulberry")[1].tainted, "the person typed a new name")
        projects.update_project(made["id"], "Mulberry bush", outside=True)
        self.assertTrue(look("mulberry")[1].tainted)
        projects.update_project(made["id"], None, "Long answers")
        self.assertTrue(look("mulberry")[1].tainted)

    def test_whoever_names_a_project_says_where_the_name_is_from(self):
        """Only the person's own form may leave `outside` out; a tool passes what its turn has read."""
        calls = re.compile(r"projects\.(?:create_project|update_project)\((.*)")
        silent = {str(f.relative_to(ROOT)).replace("\\", "/") for folder in ("core", "services", "routes", "tabs", "mcp_servers", "cli")
                  for f in (ROOT / folder).rglob("*.py") for line in calls.findall(f.read_text(encoding="utf-8")) if "outside=" not in line}
        self.assertEqual(silent, {"routes/project_routes.py"})

    def test_places_for_a_tool_that_opens_one(self):
        ctx = registry.ToolContext(is_admin=True, surface=registry.CLAUDE)
        for words, route in (("vault", "/library/vault"), ("notes", "/notes"), ("dark mode", "/settings/appearance"), ("permissions", "/settings/permissions")):
            self.assertEqual(app_map.find(words, ctx)[0]["route"], route, words)
        self.assertEqual(app_map.find("zebra", ctx), [])

    def test_nothing_found_says_where_it_looked_and_where_not(self):
        said, taint = look("zebra invoice")
        self.assertIn("Nothing of the person's is called that", said)
        self.assertIn("list_email", said)
        self.assertFalse(taint.tainted)

    def test_another_person_s_chats_are_never_told(self):
        theirs = self.chat("Persimmon secret", "persimmon", owner_user="bea")
        mine = self.chat("Persimmon mine", "persimmon", owner_user="ann")
        here = self.chat("Here", owner_user="ann")
        with patch("services.chat_settings.trusted_user", lambda ctx: "ann"), patch("core.auth.owner_or_default", lambda owner: owner), \
                patch("core.accounts.names_of", lambda user: [user]):
            for asked in ("persimmon", "the persimmon chat"):
                said, _ = look(asked, session_id=here)
                self.assertIn(mine, said)
                self.assertNotIn(theirs, said)
                self.assertNotIn("secret", said)


class Bots(unittest.TestCase):
    def bot(self, name="Pelican", **scope):
        made = agent_service.create(name, role="Research", tool_scope={"allow": [], "deny": [], **scope})
        self.addCleanup(agent_service.delete, made["id"])
        return made["id"]

    def test_a_bot_is_told_only_of_tools_it_has(self):
        self.assertIn("create_note", look("to do list", agent_id=self.bot())[0])
        held = self.bot("Heron", deny=["native:create_note", "native:list_notes", "native:update_note", "native:delete_note"])
        said, _ = look("to do list", agent_id=held)
        self.assertNotIn("create_note", said)
        self.assertIn("You have no tool for it in this conversation", said)

    def test_a_bot_is_not_told_of_things_it_may_not_read(self):
        chat = session_manager.create_session("Persimmon plan")
        session_manager.append_message(chat["id"], "user", "persimmon")
        self.addCleanup(session_manager.delete_session, chat["id"])
        note = notes_service.create_note(text="Persimmon pie")
        self.addCleanup(notes_service.delete_note, note["id"])
        held = self.bot(deny=["native:search_sessions", "native:list_notes", "native:Read", "native:search_vault"])
        with patch("services.chat_settings.trusted_user", side_effect=lambda ctx: "local"):
            said, taint = look("persimmon", agent_id=held)
            self.assertNotIn("plan", said)
            self.assertNotIn("pie", said)
            self.assertNotIn("the vault folder", look("the vault", agent_id=held)[0])
        self.assertFalse(taint.tainted)

    def test_a_bot_is_told_only_of_bots_it_may_reach(self):
        near, far = self.bot("Curlew"), self.bot("Dunlin")
        asks = self.bot("Heron")
        agent_service.mutate_bot(asks, lambda b: b.update(peers=[near]))
        self.assertIn(near, look("curlew", agent_id=asks)[0])
        self.assertNotIn(far, look("dunlin", agent_id=asks)[0])
        self.assertNotIn(near, look("curlew", agent_id=self.bot("Plover", deny=["native:list_peers"]))[0])

    def test_a_narrowed_bot_still_has_the_map(self):
        held = self.bot(allow=["native:list_contacts"])
        self.assertIn(app_map.TOOL, {s.name for s in registry.specs(registry.CLAUDE, True, agent=True, bot_id=held)})


if __name__ == "__main__":
    unittest.main()
