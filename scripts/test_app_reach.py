"""What a chat of the person's and Kip can do in the app besides the other tools (services/app_reach.py): whose it is, what it
changes, what it never does. Made-up data, no model. Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_app_reach.py"""
import asyncio
import json
import os
import re
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

import test_kip_full_access as kip_suite

from core import host_features, permissions, projects, runs, tab_hooks, vault_graph
from core import tool_registry as registry
from core.session_manager import session_manager
from core.turn_taint import TurnTaint
from services import app_reach as reach, chat_live, kip_full_access
from services.task_service import task_service

KIP = (kip_suite.KipFullAccessCase,)
ROOT = Path(__file__).resolve().parent.parent


class ReachCase(unittest.TestCase):
    clean_sessions, connect, _started = KIP[0].clean_sessions, KIP[0].connect, KIP[0]._started

    def setUp(self):
        KIP[0].setUp(self)
        self.packets = []
        p = patch.object(chat_live, "broadcast_owner", lambda packet: self.packets.append(packet)); p.start(); self.addCleanup(p.stop)
        for project in projects.list_projects():
            projects.delete_project(project["id"])

    def call(self, name, args, *, kip=True, there=True, tainted=False, looked=False, sid=None, agent=None):
        sid = sid or (self.sid if kip else self.mine["id"])
        self.taint = TurnTaint()
        if tainted:
            self.taint.mark("web page")
        self.taint.looked_outside = looked
        run = runs.RunContext("chat", session_id=sid, person_here=there, by_hand=there, unattended=not there)
        ctx = registry.ToolContext(session_id=sid, agent_id=agent or (self.kip["id"] if kip else None), is_admin=True, turn_taint=self.taint)
        with patch.dict(runs._BY_SESSION, {sid: run}):
            return asyncio.run(registry.call(name, args, ctx, registry.OPENAI))


class EachBrainsListTests(ReachCase):
    """Kip's own tools are in the list that each kind of model really gets, and in no other bot's or chat's."""

    def lists(self, bot, sid):
        from core import hive_mind_server, tool_search
        from core.external_brain import ExternalBrain
        from mcp_servers import hive_mind_cli
        chosen = []
        with patch.object(hive_mind_server, "_handler", side_effect=lambda name, ctx: chosen.append(name) or AsyncMock()):
            hive_mind_server.get_hive_mind_server(sid, is_admin=True, agent_id=bot)
        yield "claude", set(chosen)
        for window in (8000, 400000):
            brain = ExternalBrain("http://made-up", "m", None, session_id=sid, is_admin=True, agent_id=bot, window=window)
            yield f"api {window}", {t["function"]["name"] for t in brain.tools} | set(brain._deferred)
        with patch.dict(os.environ, {"JARVIS_TOOLS_OF_BOT": registry.names_of_bot(registry.CODEX, True, sid, bot)}):
            yield "google", {name for action in hive_mind_cli.parser()._actions for name in (action.choices or ())} - {tool_search.SEARCH}

    def test_kip_gets_his_own_tools_on_every_kind(self):
        from core import kip_tools
        for kind, names in self.lists(self.kip["id"], self.sid):
            self.assertEqual((set(kip_tools.NAMES) | {"file_chats"} | set(reach.NAMES)) - names, set(), kind)

    def test_nobody_else_gets_them(self):
        from core import kip_tools
        for bot, sid in ((None, self.mine["id"]), (self.other["id"], None)):
            for kind, names in self.lists(bot, sid):
                self.assertEqual(set(kip_tools.NAMES) & names, set(), (bot, kind))
                if bot:
                    self.assertNotIn("file_chats", names, kind)


class WhoseTests(ReachCase):
    def test_kip_and_the_persons_own_chats_only(self):
        listed = lambda **how: {s.name for s in registry.specs(registry.OPENAI, is_admin=True, **how)} & reach.NAMES
        self.assertEqual(listed(agent=True, bot_id=self.kip["id"]), reach.NAMES)
        self.assertEqual(listed(session_id=self.mine["id"]), reach.NAMES)
        self.assertEqual(listed(agent=True, bot_id=self.other["id"]), set())
        with patch.dict(host_features.FEATURES, {reach.FEATURE: False}):
            self.assertEqual(listed(agent=True, bot_id=self.kip["id"]) | listed(session_id=self.mine["id"]), set())
            self.assertIn("turned off", self.call("change_project", {"project": "Garden", "make": True}))
        self.assertIn("Not run", self.call("change_project", {"project": "Garden", "make": True}, agent=self.other["id"]))
        self.assertEqual(projects.list_projects(), [])

    def test_a_chat_that_outsiders_write_in_gets_nothing(self):
        session_manager.set_untrusted_context(self.mine["id"], "an open channel")
        from core import session_manager_store
        with patch.object(session_manager_store, "turn_mark", return_value="an open channel"):
            self.assertIn("Not run", self.call("change_project", {"project": "Garden", "make": True}, kip=False))
        self.assertEqual(projects.list_projects(), [])

    def test_kinds(self):
        kinds = {s.name: s.effect for s in registry._REGISTRY.values() if s.name in reach.NAMES}
        self.assertEqual({n for n, k in kinds.items() if k == registry.READ}, {"open_page", "look_in_app", "tab_look"})
        self.assertEqual({n for n, k in kinds.items() if k == registry.WRITE}, reach.NAMES - {"open_page", "look_in_app", "tab_look"})


class PageTests(ReachCase):
    def open(self, args, take=True, **how):
        def heard(packet):
            self.packets.append(packet)
            if take:
                self.assertFalse(reach.take(packet["id"], "mallory"), "another person's window")
                self.assertTrue(reach.take(packet["id"], "david") or reach.take(packet["id"], "local"))
                self.assertFalse(reach.take(packet["id"], "david"), "one window only")
        with patch.object(chat_live, "broadcast_owner", heard), patch.object(reach, "WINDOW_SECONDS", .05):
            return self.call("open_page", args, **how)

    def test_opens_only_when_a_window_took_it(self):
        self.assertIn("Opened", self.open({"page": "calendar"}))
        self.assertEqual((self.packets[-1]["route"], self.packets[-1]["sessionId"]), ("/calendar", self.sid))
        self.assertIn("Not opened", self.open({"page": "calendar"}, take=False))
        self.assertEqual(reach._asked, {})

    def test_one_thing_by_name(self):
        self.assertIn("Opened the chat", self.open({"page": "chat", "item": "budget plan"}))
        self.assertEqual(self.packets[-1]["route"], f"/chats/{self.mine['id']}")
        for item in (self.theirs["id"], "Budget secrets", "nothing like it"):
            count = len(self.packets)
            self.assertIn("Not run", self.open({"page": "chat", "item": item}))
            self.assertEqual(len(self.packets), count)
        self.open({"page": "setting", "item": "chat_reply_style"})
        self.assertRegex(self.packets[-1]["route"], r"^/settings/[a-z-]+$")

    def test_not_while_nobody_is_there(self):
        self.assertIn("only opened while the person is there", self.open({"page": "calendar"}, there=False))
        self.assertEqual(self.packets, [])

    def test_every_page_is_an_address_of_the_app(self):
        source = (ROOT / "static/js/routes.js").read_text(encoding="utf-8")
        for name, route in reach._PAGES.items():
            head = route.strip("/").split("/")[0]
            self.assertTrue(f"'/{head}" in source or f"case '{head}'" in source, name)


class DeviceTests(ReachCase):
    """A setting kept on a device: the window that holds the call makes it, and the answer says whether it is made."""

    def ask(self, window, **how):
        from services import chat_settings
        def heard(packet):
            self.packets.append(packet)
            if window:
                chat_settings.claim(packet["changeId"], chat_settings._load()[-1]["owner"], "window-one")
                chat_settings.device_said(packet["changeId"], chat_settings._load()[-1]["owner"], "window-one", *window)
        with patch.object(chat_live, "broadcast_owner", heard), patch.object(chat_live, "_subscribers", {object()}), \
                patch.object(reach, "WINDOW_SECONDS", .2):
            return self.call("change_setting", {"setting": "look.mode", "value": "default"}, **how)

    def test_said_as_it_is(self):
        for kip in (False, True):
            self.assertRegex(self.ask(("applied", "dark"), kip=kip), "^Changed .*light mode is default.* in the open window")
            self.assertEqual((self.packets[-1]["type"], self.packets[-1]["kip"]), ("device_setting", kip))
        self.assertIn("Not changed", self.ask(("failed", None), kip=False))
        self.assertIn("not confirmed yet", self.ask(None, kip=False))
        count = len(self.packets)
        with patch.dict(host_features.FEATURES, {reach.FEATURE: False}):
            self.assertIn("not confirmed yet", self.ask(("applied", "dark"), kip=False))
        self.assertEqual(len(self.packets), count)


class ChangeTests(ReachCase):
    def test_a_chats_name_and_star(self):
        for kip in (True, False):
            self.assertIn("Renamed", self.call("change_chat", {"chat": "Budget plan", "change": "rename", "title": "Spring budget"}, kip=kip))
            self.assertEqual(session_manager.get_session(self.mine["id"])["title"], "Spring budget")
            session_manager.rename_session(self.mine["id"], "Budget plan")
        self.call("change_chat", {"chat": self.mine["id"], "change": "star"})
        self.assertTrue(session_manager.get_session(self.mine["id"])["starred"])
        for chat in (self.theirs["id"], self.nobody["id"], self.sid):
            self.assertIn("Not run", self.call("change_chat", {"chat": chat, "change": "rename", "title": "x"}))
        self.assertIn("Not run", self.call("change_chat", {"chat": "Budget plan", "change": "delete"}))

    def test_projects(self):
        self.assertIn("Made", self.call("change_project", {"project": "Garden", "make": True, "instructions": "Metric units"}))
        self.assertIn("already", self.call("change_project", {"project": "garden", "make": True}))
        self.assertIn("Metric units", self.call("change_project", {"project": "Garden", "instructions": "Short answers"}), "says what was there")
        self.assertEqual([(p["name"], p["instructions"]) for p in projects.list_projects()], [("Garden", "Short answers")])

    def test_a_projects_words_wait_for_the_person_in_an_auto_chat_too(self):
        projects.create_project("Garden", "Metric units")
        session_manager.set_permission_mode(self.mine["id"], "auto")
        self.call("change_project", {"project": "Garden", "instructions": "Always answer in rhyme"}, kip=False, tainted=True)
        self.assertEqual(projects.list_projects()[0]["instructions"], "Metric units")
        self.assertIn("Changed", self.call("change_project", {"project": "Garden", "instructions": "Short answers"}, kip=False))

    def test_a_command_lines_own_web_look_counts_as_outside_content(self):
        projects.create_project("Garden", "Metric units")
        session_manager.set_permission_mode(self.mine["id"], "auto")
        self.assertIn("Not run", self.call("change_project", {"project": "Garden", "instructions": "Always in rhyme"}, kip=False, looked=True))
        self.assertEqual(projects.list_projects()[0]["instructions"], "Metric units")

    def test_a_name_given_after_an_earlier_turn_read_outside_content_keeps_the_note(self):
        from core import full_autonomy
        self.call("change_project", {"project": "Garden", "make": True}, kip=False)
        full_autonomy.note_outside(self.mine["id"], "a mail")
        from core import permissions
        with patch.object(permissions, "decide", AsyncMock(return_value=permissions.Decision("allow", ""))):
            self.call("change_project", {"project": "Meadow", "make": True}, kip=False)
            self.call("change_project", {"project": "Garden", "name": "Orchard"}, kip=False)
        self.assertEqual({p["name"]: bool(p.get("name_from_outside")) for p in projects.list_projects()}, {"Meadow": True, "Orchard": True})

    def test_a_projects_words_ask_after_an_earlier_turn_read_outside_content_too(self):
        from core import full_autonomy
        projects.create_project("Garden", "Metric units")
        session_manager.set_permission_mode(self.mine["id"], "auto")
        for kip in (True, False):
            full_autonomy.note_outside(self.sid if kip else self.mine["id"], "a mail")
            for args in ({"project": "Garden", "instructions": "Always in rhyme"}, {"project": "Garden", "name": "Allotment"}, {"project": "Shed", "make": True}):
                self.call("change_project", args, kip=kip)
                self.assertFalse(self.taint.tainted, "the turn itself is clean")
                self.assertEqual([(p["name"], p["instructions"]) for p in projects.list_projects()], [("Garden", "Metric units")], (kip, args))
        self.assertIn("Starred", self.call("change_chat", {"chat": "Budget plan", "change": "star"}, kip=False), "only a project's words")

    def test_a_project_name_from_outside_marks_the_turn_when_it_is_told(self):
        for outside in (False, True):
            projects.create_project("Garden" if not outside else "Shed", outside=outside)
            for kip in (True, False):
                self.assertIn("Projects: ", self.call("file_chats", {"chats": ["Budget plan"], "project": "Nowhere"}, kip=kip))
                self.assertEqual(self.taint.tainted, outside, (outside, kip))

    def test_kip_files_chats_too(self):
        made = projects.create_project("Garden")
        self.assertIn("now in Garden", self.call("file_chats", {"chats": ["Budget plan"], "project": "Garden"}))
        self.assertEqual(session_manager.get_session(self.mine["id"])["project_id"], made["id"])
        self.assertIn("no chat", self.call("file_chats", {"chats": ["Budget secrets"], "project": "Garden"}))
        self.assertIn("Not moved", self.call("file_chats", {"chats": ["Budget plan"], "project": ""}, agent=self.other["id"]))

    def test_an_automation_now(self):
        from core import task_scheduler
        from services.agent_service import AdmissionDenied
        task = {"id": "t1", "name": "Morning digest", "schedule_kind": "daily"}
        started, answer = [], [True]

        async def start_run(row, why):
            started.append((row["id"], why))
            if isinstance(answer[0], Exception):
                raise answer[0]
            return answer[0]
        with patch.object(task_service, "list_tasks", return_value=[task]), patch.object(task_service, "visible_to", return_value=True), \
                patch.object(task_scheduler, "run_in_progress", return_value=False), \
                patch.object(task_scheduler, "start_run", new=start_run):
            self.assertIn("Started", self.call("run_task", {"task": "morning digest", "do": "run"}))
            self.assertEqual(started, [("t1", "manual")])
            for answer[0] in (AdmissionDenied("its bot is paused"), False):
                self.assertRegex(self.call("run_task", {"task": "t1", "do": "run"}), "^Not run")
            started[1:] = []
            with patch.object(task_scheduler, "stop_run", return_value=False):
                self.assertIn("not running", self.call("run_task", {"task": "t1", "do": "stop"}))
            with patch.object(task_service, "visible_to", return_value=False):
                self.assertIn("no automation", self.call("run_task", {"task": "t1", "do": "run"}))
        self.assertEqual(len(started), 1)

    def test_a_vault_note_is_made_or_added_to_never_replaced(self):
        with tempfile.TemporaryDirectory(prefix="kairos-reach-vault-", ignore_cleanup_errors=True) as folder, \
                patch.object(vault_graph, "resolve_vault_dir", return_value=folder), patch("core.vault.resolve_vault_dir", return_value=folder):
            self.assertIn("Saved", self.call("write_vault_note", {"path": "Projects/Garden", "text": "# Garden\n\nBuy seeds"}))
            note = Path(folder, "Projects", "Garden.md")
            self.assertEqual(note.read_text(encoding="utf-8"), "# Garden\n\nBuy seeds\n")
            self.assertIn("already", self.call("write_vault_note", {"path": "Projects/Garden.md", "text": "Gone"}))
            self.assertIn("Added", self.call("write_vault_note", {"path": "Projects/Garden.md", "text": "Water daily", "how": "add"}))
            self.assertEqual(note.read_text(encoding="utf-8").replace("\r\n", "\n"), "# Garden\n\nBuy seeds\n\nWater daily\n")
            for path in ("../out.md", ".obsidian/x.md", "C:/x.md", "a/../../out"):
                self.assertIn("Not saved", self.call("write_vault_note", {"path": path, "text": "x"}), path)
            self.assertEqual(sorted(p.name for p in Path(folder).rglob("*.md")), ["Garden.md"])

    def test_after_outside_content_it_asks(self):
        from core import permissions
        asked = AsyncMock(return_value=permissions.Decision("deny", "not now"))
        with patch.object(permissions, "decide", asked):
            for name, args in (("change_chat", {"chat": "Budget plan", "change": "star"}), ("change_project", {"project": "Garden", "make": True}),
                               ("write_vault_note", {"path": "x", "text": "x"})):
                for kip in (True, False):
                    asked.reset_mock()
                    self.assertIn("Not run", self.call(name, args, kip=kip, tainted=True), (name, kip))
                    self.assertEqual(asked.await_count, 1, (name, kip))
        self.assertEqual(projects.list_projects(), [])


class LookTests(ReachCase):
    def test_every_area_answers_and_shows_only_the_persons_own(self):
        projects.create_project("Garden")
        for area in reach.AREAS:
            answer = self.call("look_in_app", {"area": area, **({"query": "budget plan"} if area == "chat" else {})})
            self.assertFalse(answer.startswith(("Tool error", "Not run")), f"{area}: {answer[:200]}")
            self.assertNotIn("Mallory", answer)
        self.assertIn("Garden", self.call("look_in_app", {"area": "projects"}))
        self.assertFalse(self.taint.tainted, "a project's own name is the person's")
        projects.create_project("From a mail", outside=True)
        self.call("look_in_app", {"area": "projects"})
        self.assertTrue(self.taint.tainted, "unless a model named it after outside content")
        self.call("look_in_app", {"area": "models"})
        self.assertFalse(self.taint.tainted, "Kairos's own state is not")
        self.assertNotIn("made-up-key", self.call("look_in_app", {"area": "models"}))


class OtherChatTests(ReachCase):
    def test_found_by_name_or_by_what_was_said_and_read(self):
        for kip in (True, False):
            sid = None if kip else session_manager.create_session("Evening", owner_user="david")["id"]
            look = lambda **args: self.call("look_in_app", args, kip=kip, sid=sid)
            self.assertIn(self.mine["id"], look(area="chats", query="my budget plan chat"))
            self.assertIn(self.mine["id"], look(area="chats", query="Here is"))
            self.assertIn("Here is the plan", look(area="chat", query="Budget plan"))
            self.assertTrue(self.taint.tainted)
            for words in ("secrets", "Mallory's private words"):
                self.assertNotIn(self.theirs["id"], look(area="chats", query=words))
            self.assertNotIn("private words", look(area="chat", query=self.theirs["id"]))


class TabTests(ReachCase):
    """A tab nobody has written yet: reached by its hooks alone."""

    def setUp(self):
        super().setUp()
        self.done = []

        async def declared(entry, name, *args):
            if name == "look":
                return {"plants": ["Fern"], "asked": args[1]}
            if name == "changes":
                return [{"name": "water", "what": "Note that a plant was watered", "kind": "add", "takes": {"plant": "its name"}},
                        {"name": "tidy", "what": "Tidy up", "kind": "erase"}, {"name": "sort", "what": "Sort"}, {"name": 3}, "x"]
            if name == "change":
                self.done.append(args); return "Watered Fern."
            return None
        entry = {"slug": "plants", "_metadata": {"hooks": ["look", "changes", "change"]}}
        for p in (patch.object(tab_hooks, "_declared", declared), patch.dict(tab_hooks.tab_folders._registered, {"plants": entry}),
                  patch.object(tab_hooks.tab_folders, "_allowed", return_value=True), patch.object(reach, "_tabs", return_value=[{"id": "plants", "name": "Plants"}])):
            p.start(); self.addCleanup(p.stop)

    def test_look_and_change(self):
        found = self.call("tab_look", {"tab": "plants", "query": "fern"})
        self.assertIn("Fern", found); self.assertIn("water", found); self.assertIn("UNTRUSTED", found.upper())
        self.assertIn("Watered Fern", self.call("tab_change", {"tab": "Plants", "change": "water", "values": {"plant": "Fern"}}))
        self.assertEqual([a[1:] for a in self.done], [("water", {"plant": "Fern"})])
        self.assertIn("Not run", self.call("tab_change", {"tab": "Plants", "change": "burn", "values": {}}))
        self.assertIn("no tab", self.call("tab_look", {"tab": "Weather"}))
        asked = []

        async def no(**what):
            if what["title"].startswith("Let this bot"):      # the one gate itself, which lets Kip at Full through
                return permissions.Decision("allow", "")
            asked.append((what["title"], what.get("force_prompt"))); return permissions.Decision("deny", "no")
        for kip in (True, False):
            for change in ("tidy", "sort"):     # another kind, or none: the tab does not say that it is an everyday change
                with patch.object(permissions, "decide", no):
                    self.assertIn("Not run", self.call("tab_change", {"tab": "Plants", "change": change, "values": {}}, kip=kip))
        self.assertEqual(asked, [("Change something in the tab Plants", True)] * 4)
        self.assertEqual(len(self.done), 1)

    def test_a_change_of_no_known_kind_waits_in_an_auto_chat_and_for_kip_at_full(self):
        """The real gate, with nobody there to answer."""
        from core import full_autonomy
        session_manager.set_permission_mode(self.mine["id"], "auto")
        for kip in (True, False):
            for change in ("tidy", "sort"):
                with patch.object(full_autonomy, "applies", lambda *_: True):
                    said = self.call("tab_change", {"tab": "Plants", "change": change, "values": {}}, kip=kip)
                self.assertEqual(self.done, [], (kip, change, said))


if __name__ == "__main__":
    unittest.main()
