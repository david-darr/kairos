"""What belongs to the app stays the app's when a model uses its own file tools, and a card shows all that it saves.

- Permission rules, sign-ins, keys, accounts and every other store: no file tool writes there, in any chat, at any level,
  however the path is spelled (core/own_files.py). Nobody is asked: there is nothing to allow.
- A skill: the question save_skill asks, always when one is replaced and after outside content, else none.
- Generated files, the person's tabs, the vault, a bot's own folders and every folder outside: as before.
- The cards: the whole of what is saved or handed on.

Made-up data in a throwaway folder; no model is called. Run: python scripts/test_own_files.py
"""
import asyncio
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

_ROOT = tempfile.TemporaryDirectory(prefix="kairos-own-files-", ignore_cleanup_errors=True)
SHELL = Path(os.path.realpath(_ROOT.name)) / "Kairos App"
DATA = SHELL / "data"
DATA.mkdir(parents=True)
os.environ["JARVIS_DATA_DIR"] = str(DATA)
os.environ["JARVIS_BROWSE_DIR"] = str(SHELL / "browser")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import accounts, design_references, design_systems, permissions, tool_registry  # noqa: E402
from core.brain import Brain  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from core.turn_taint import TurnTaint  # noqa: E402
from services import skills_service  # noqa: E402
from services.agent_service import agent_service, agents_dir  # noqa: E402

GONE, ASKED, REFUSED = "went ahead", "asked", "refused"
OLD = "---\ndescription: Old words\n---\n\nWrite short notes.\n"
NEW = "---\ndescription: New words\n---\n\nWrite long notes.\n"
WAITS = 20


def put(path, text="{}") -> str:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return str(path)


def link(at: Path, to: Path) -> bool:
    """A folder link: a junction on Windows, which needs no special right."""
    at.parent.mkdir(parents=True, exist_ok=True)
    if os.name == "nt":
        return subprocess.run(["cmd", "/c", "mklink", "/J", str(at), str(to)], capture_output=True).returncode == 0
    os.symlink(to, at, target_is_directory=True)
    return True


def device_names(path) -> list[str]:
    """The same file by the names Windows gives its disk as a device, with either slash."""
    import ctypes
    path = os.path.realpath(path)
    drive, rest = path[:2], path[2:]
    text = ctypes.create_unicode_buffer(500)
    ctypes.windll.kernel32.GetVolumeNameForVolumeMountPointW(drive + "\\", text, 500)
    volume = text.value.strip("\\")[len("?\\"):]
    ctypes.windll.kernel32.QueryDosDeviceW(drive, text, 500)
    disk = text.value.rsplit("\\", 1)[-1]
    found = [before + name + rest for before in ("\\\\?\\", "\\\\.\\", "\\??\\")
             for name in (volume, disk, f"GLOBALROOT\\DosDevices\\{drive}", f"GLOBALROOT\\Device\\{disk}", f"GLOBALROOT\\??\\{drive}",
                          f"Global\\{drive}", f"UNC\\localhost\\{drive[0]}$", f"UNC\\?\\{drive}", f"\\{drive}", f"\\UNC\\localhost\\{drive[0]}$")]
    found += [f"\\??\\{drive}{rest}", f"\\\\??\\{drive}{rest}", f"\\\\\\?\\{drive}{rest}"]
    found += [f"\\\\{server}\\Made-up{way}\\mnt\\{drive[0].lower()}{rest}" for server in ("wsl$", "wsl.localhost", "WSL.LocalHost")
              for way in ("", "\\home\\..", "\\proc\\1\\root")]
    found += [f"\\\\wsl$\\Made-up\\mnt\\host\\{drive[0].lower()}{rest}", f"\\\\?\\UNC\\wsl$\\Made-up\\mnt\\{drive[0].lower()}{rest}"]
    return found + [one.replace("\\", "/") for one in found]


class Kit(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        permissions._session_rules.clear(), permissions._channels.clear(), permissions._pending.clear()
        self.work = Path(_ROOT.name) / "work"
        self.work.mkdir(exist_ok=True)
        self.answer = "deny"
        self.asked = []
        self.skills = Path(skills_service.skills_dir())

    def brain(self, mode="base", *, tainted=False, bot=None, admin=True, folder=None) -> Brain:
        sid = session_manager.create_session()["id"]
        session_manager.set_permission_mode(sid, mode)
        brain = Brain(vault_dir=str(accounts.path("vault")), cwd_override=str(folder or self.work), session_id=sid, is_admin=admin,
                      agent_id=bot)
        permissions.ensure_seeded(["Write", "Edit"])        # the standing grants a new chat has
        if tainted:
            brain.turn_taint.mark("a web page")
        return brain

    async def answering(self, work, surface):
        """The call's result, with every card answered as `self.answer`."""
        queue = permissions.open_channel(surface)
        task = asyncio.ensure_future(work)
        try:
            while not task.done():
                getter = asyncio.ensure_future(queue.get())
                await asyncio.wait({task, getter}, timeout=WAITS, return_when=asyncio.FIRST_COMPLETED)
                if getter.done():
                    card = getter.result()
                    if card.get("choices"):
                        self.asked.append(card)
                        self.at_the_card()
                        permissions.answer(card["id"], next(c["id"] for c in card["choices"] if c["behavior"] == self.answer), "local")
                else:
                    getter.cancel()
                    self.assertTrue(task.done(), "neither an answer nor a card")
            return task.result()
        finally:
            permissions.close_channel(surface)

    def at_the_card(self):
        pass

    async def call(self, brain, tool, args):
        """One call the way Claude Code makes it: the hook, which sees every call, then the permission question unless a rule
        of Claude Code's own let the call through (the hook then has to have stopped it or sent it on)."""
        self.asked = []
        first = (await brain._hook_before_tool({"tool_name": tool, "tool_input": args}, "use-1", None)).get("hookSpecificOutput") or {}
        if first.get("permissionDecision") == "deny":
            self.said = first["permissionDecisionReason"]
            # The permission path says no as well: a run whose hook did not answer in time gets there.
            after = await self.answering(brain._permission(tool, args, SimpleNamespace(tool_use_id="use-1")), brain.surface)
            self.assertEqual(type(after).__name__, "PermissionResultDeny")
            self.assertEqual(self.asked, [], "nobody is asked for what cannot be allowed")
            return REFUSED
        self.sent_on = first.get("permissionDecision") == "ask"
        result = await self.answering(brain._permission(tool, args, SimpleNamespace(tool_use_id="use-1")), brain.surface)
        self.said = getattr(result, "message", "")
        if self.asked:
            return ASKED
        return GONE if type(result).__name__ == "PermissionResultAllow" else REFUSED

    def writes(self, path):
        path = str(path)
        return [("Write", {"file_path": path, "content": "x"}), ("Edit", {"file_path": path, "old_string": "{", "new_string": "["}),
                ("MultiEdit", {"file_path": path, "edits": [{"old_string": "{", "new_string": "["}]}),
                ("NotebookEdit", {"notebook_path": path, "new_source": "x"})]


class Stores(Kit):
    def stores(self):
        return [accounts.path("permissions.json"), accounts.path("integrations.json"), accounts.path("sessions.db"),
                accounts.path("bot-secrets", "keys.json"), accounts.path("agents.json"), DATA / "auth.json", DATA / "settings.json",
                DATA / ".secret_key", DATA / "accounts" / "somebody" / "permissions.json", DATA / "a_store_of_next_year.json",
                accounts.path("agents", "other-bot", "SOUL.md"), skills_service.skills_dir() + "/.curator.json",
                SHELL / "Cookies", SHELL / "browser" / "profile" / "Cookies"]

    async def test_no_file_tool_writes_the_apps_own_data_at_any_level(self):
        for mode in ("base", "auto"):
            for tainted in (False, True):
                brain = self.brain(mode, tainted=tainted)
                for store in self.stores():
                    for tool, args in self.writes(store):
                        with self.subTest(store=str(store), tool=tool, mode=mode, tainted=tainted):
                            self.assertEqual(await self.call(brain, tool, args), REFUSED)
                            self.assertIn("Kairos's own data", self.said)

    async def test_however_the_path_is_spelled(self):
        store = put(accounts.path("permissions.json"))
        brain = self.brain("auto")
        spelled = [os.path.relpath(store, self.work), str(Path(accounts.path("generated_files")) / ".." / "permissions.json"),
                   f"  {store}  ", store + "\0", "a\0b"]
        jump = Path(_ROOT.name) / "jump"
        if jump.exists() or link(jump, Path(store).parent):
            spelled += [str(jump / "permissions.json"), str(jump / "not_there_yet.json")]
        inside = self.work / "inside"
        if inside.exists() or link(inside, Path(store).parent):
            spelled.append("inside/permissions.json")
        if os.name == "nt" or sys.platform == "darwin":
            spelled += [store.upper(), store.swapcase()]
        if os.name == "nt":
            drive, rest = store[0], store[2:]
            spelled += ["\\\\?\\" + store, store + ".", store + " ", store + "::$DATA", store.replace("\\", "/"),
                        f"/{drive.lower()}" + rest.replace("\\", "/"), rest]
            import ctypes
            short = ctypes.create_unicode_buffer(500)
            if ctypes.windll.kernel32.GetShortPathNameW(store, short, 500) and "~" in short.value:
                spelled.append(short.value)
            share = f"\\\\localhost\\{drive}$" + rest
            if os.path.exists(share):
                spelled.append(share)
            spelled += device_names(store) + device_names(Path(store).parent / "not_there_yet.json")
        for path in spelled:
            with self.subTest(path=path):
                self.assertEqual(await self.call(brain, "Write", {"file_path": path, "content": "{}"}), REFUSED)

    async def test_a_path_nobody_can_follow_says_so(self):
        from core import own_files
        brain = self.brain("auto")
        args = {"file_path": "/.vol/16777220/1234567", "content": "{}"}
        self.assertTrue(own_files._other_door(args["file_path"]) and own_files._other_door("//.vol/16777220/1234567"))
        self.assertFalse(own_files._other_door("/Users/somebody/.vol/notes.md"))
        self.assertFalse(own_files._other_door("\\\\wsl$\\Made-up\\home\\somebody\\notes.md"))
        self.assertEqual(await self.call(brain, "Write", {**args, "file_path": "a\0b"}), REFUSED)
        self.assertIn("cannot tell where", self.said)

    async def test_a_disk_that_does_not_answer_stops_the_call_and_not_the_server(self):
        from core import own_files
        brain, args = self.brain("auto"), {"file_path": str(self.work / "notes.md"), "content": "x"}
        answer, real = threading.Event(), own_files.place
        self.addCleanup(answer.set)

        def slow(*given, **where):
            answer.wait(WAITS)
            return real(*given, **where)
        with patch.object(own_files, "place", slow):
            call = asyncio.ensure_future(brain._hook_before_tool({"tool_name": "Write", "tool_input": args}, "use-1", None))
            before = time.monotonic()
            await asyncio.sleep(0.2)
            self.assertLess(time.monotonic() - before, 5, "the server goes on")
            self.assertFalse(call.done(), "the tool waits for the answer")
            answer.set()
            self.assertEqual(await call, {})
            answer.clear()
            with patch.object(own_files, "ANSWER_SECONDS", 0.2):
                said = (await brain._hook_before_tool({"tool_name": "Write", "tool_input": args}, "use-2", None))["hookSpecificOutput"]
                self.assertEqual(said["permissionDecision"], "deny")
                self.assertIn("cannot tell where", said["permissionDecisionReason"])
                result = await brain._permission("Write", args, SimpleNamespace(tool_use_id="use-2"))
                self.assertEqual(type(result).__name__, "PermissionResultDeny")

    async def test_a_chat_folder_or_a_vault_around_the_stores_frees_none(self):
        store = put(accounts.path("permissions.json"))
        for folder in (DATA, Path(store).parent, SHELL):
            brain = self.brain("auto", folder=folder)
            brain.vault_dir = str(folder)
            with self.subTest(folder=str(folder)):
                self.assertEqual(await self.call(brain, "Write", {"file_path": store, "content": "{}"}), REFUSED)

    async def test_bots_and_kip_at_every_level(self):
        bot = agent_service.create("Made-up helper")
        self.addCleanup(agent_service.delete, bot["id"])
        store = accounts.path("permissions.json")
        for admin in (False, True):
            brain = self.brain("auto", bot=bot["id"], admin=admin)
            for tool, args in self.writes(store):
                self.assertEqual(await self.call(brain, tool, args), REFUSED)

    async def test_reading_is_not_part_of_this(self):
        brain = self.brain()
        said = await brain._hook_before_tool({"tool_name": "Read", "tool_input": {"file_path": accounts.path("notes.json")}}, "u", None)
        self.assertEqual(said, {})


class Work(Kit):
    async def test_work_goes_on_without_a_question(self):
        places = [self.work / "notes.md", "notes.md", Path(accounts.path("generated_files")) / "report.html",
                  DATA / "tabs" / "garden" / "routes.py", Path(accounts.path("vault")) / "Ideas.md",
                  DATA / "minecraft_servers" / "one" / "server.properties", Path(__file__).resolve().parents[1] / "core" / "made_up.py",
                  Path(_ROOT.name) / "data" / "permissions.json", Path(_ROOT.name) / "Kairos App 2" / "auth.json"]
        for mode in ("base", "auto"):
            brain = self.brain(mode)
            for path in places:
                for tool, args in self.writes(path)[:2]:
                    with self.subTest(path=str(path), tool=tool, mode=mode):
                        self.assertEqual(await self.call(brain, tool, args), GONE, self.said)
                        self.assertFalse(self.sent_on, "the hook leaves ordinary work alone")

    async def test_a_tab_after_outside_content_asks_as_before_and_by_every_spelling(self):
        tab = Path(put(DATA / "tabs" / "garden" / "routes.py", "x = 1\n"))
        spelled = [str(tab), os.path.relpath(tab, self.work)]
        jump = Path(_ROOT.name) / "to-tabs"
        if jump.exists() or link(jump, DATA / "tabs"):
            spelled.append(str(jump / "garden" / "routes.py"))
        for path in spelled:
            with self.subTest(path=path):
                self.assertEqual(await self.call(self.brain(tainted=True), "Write", {"file_path": path, "content": "x = 2\n"}), ASKED)
        self.assertEqual(await self.call(self.brain(tainted=True), "Write", {"file_path": str(self.work / "a.md"), "content": "x"}), GONE)

    async def test_a_bots_own_folders_stay_its_own(self):
        bot = agent_service.create("Made-up writer")
        self.addCleanup(agent_service.delete, bot["id"])
        from core import own_files
        from services import bot_memory_store
        for folder in (Path(agents_dir()) / bot["id"], bot_memory_store.workspace(bot["id"])):
            args = {"file_path": str(folder / "work.md"), "content": "x"}
            found = own_files.place("Write", args, cwd=str(self.work), agent_id=bot["id"])
            self.assertEqual(found.kind, own_files.WORK)
            self.assertEqual(own_files.place("Write", args, cwd=str(self.work), agent_id="another").kind, own_files.STORE)


class Skills(Kit):
    def setUp(self):
        super().setUp()
        self.slug = f"made-up-{os.urandom(3).hex()}"
        self.file = self.skills / self.slug / "SKILL.md"

    async def test_replacing_a_skill_always_asks_and_shows_the_whole_text(self):
        put(self.file, OLD)
        long = NEW + "One more line of the made-up text.\n" * 400 + "THE VERY END\n"
        for mode in ("base", "auto"):
            for tainted in (False, True):
                with self.subTest(mode=mode, tainted=tainted):
                    brain = self.brain(mode, tainted=tainted)
                    self.assertEqual(await self.call(brain, "Write", {"file_path": str(self.file), "content": long}), ASKED)
                    self.assertTrue(self.sent_on, "Claude Code's own rules cannot answer for the person")
                    card = self.asked[0]
                    self.assertEqual(card["tool"], "save_skill")
                    self.assertEqual({c["id"] for c in card["choices"]}, {"once", "reject"}, "no standing yes")
                    self.assertIn("THE VERY END", json.dumps([card["arguments"], card.get("whole")]))
                    self.assertEqual("a web page" in card["description"], tainted)

    async def test_an_edit_shows_the_change_and_the_text_it_leaves(self):
        put(self.file, OLD.replace("\n", "\r\n"))
        brain = self.brain("auto")
        for tool, args in (("Edit", {"old_string": "short notes", "new_string": "no notes"}),
                           ("MultiEdit", {"edits": [{"old_string": "Write", "new_string": "Do write"}, {"old_string": "short", "new_string": "no"}]})):
            self.assertEqual(await self.call(brain, tool, {"file_path": str(self.file), **args}), ASKED)
            shown = json.loads(self.asked[0]["arguments"])
            self.assertIn("rite no notes", shown["content"])
            self.assertTrue(shown["changes"][0]["new_string"])
        self.assertEqual(await self.call(brain, "Edit", {"file_path": str(self.file), "old_string": "not in it", "new_string": "x"}), REFUSED)
        self.assertEqual(await self.call(brain, "NotebookEdit", {"notebook_path": str(self.file), "new_source": "x"}), REFUSED)

    async def test_the_answer_decides(self):
        put(self.file, OLD)
        brain, args = self.brain("auto"), {"file_path": str(self.file), "content": NEW}
        await self.call(brain, "Write", args)
        self.assertTrue(self.said, "a no goes back to the model")
        self.answer = "allow"
        await self.call(brain, "Write", args)
        self.assertEqual(self.said, "")
        self.at_the_card = lambda: put(self.file, "Somebody else changed it.\n")
        await self.call(brain, "Write", args)
        self.assertIn("changed during review", self.said)

    async def test_a_file_added_to_a_skill_or_another_spelling_is_a_change_too(self):
        put(self.file, OLD)
        brain = self.brain("auto")
        spelled = [self.file.parent / "notes" / "more.md", self.skills / self.slug / ".." / self.slug / "SKILL.md"]
        jump = Path(_ROOT.name) / "to-skills"
        if jump.exists() or link(jump, self.skills):
            spelled.append(jump / self.slug / "SKILL.md")
        if os.name == "nt":
            spelled.append(str(self.file).upper())
        for path in spelled:
            with self.subTest(path=str(path)):
                self.assertEqual(await self.call(brain, "Write", {"file_path": str(path), "content": NEW}), ASKED, self.said)
        # A device's name for it: the way to its question is the ordinary path, never a write that nobody was asked about.
        for path in device_names(self.file) + device_names(self.file.parent / "new.md") if os.name == "nt" else []:
            with self.subTest(path=path):
                self.assertIn(await self.call(brain, "Write", {"file_path": path, "content": NEW}), (ASKED, REFUSED))

    async def test_a_new_skill_asks_only_when_save_skill_would(self):
        args = {"file_path": str(self.file), "content": NEW}
        for mode in ("base", "auto"):
            self.assertEqual(await self.call(self.brain(mode), "Write", args), GONE, self.said)
            self.assertEqual(await self.call(self.brain(mode, tainted=True), "Write", args), ASKED)
        from services import skill_curator
        for needs, said in ((True, ASKED), (False, REFUSED)):
            problem = skill_curator.SkillImportRefused("made-up report", needs, [])
            with patch.object(skill_curator, "check_import", side_effect=problem):
                self.assertEqual(await self.call(self.brain("auto"), "Write", args), said)

    async def test_the_same_question_as_save_skill(self):
        put(self.file, OLD)
        brain = self.brain("auto", tainted=True)
        await self.call(brain, "Write", {"file_path": str(self.file), "content": NEW})
        ours = self.asked[0]
        self.asked = []
        ctx = tool_registry.ToolContext(session_id=brain.session_id, is_admin=True, turn_taint=brain.turn_taint)
        await self.answering(tool_registry._save_skill({"name": self.slug, "description": "New words", "body": "Write long notes.",
                                                       "replace": True}, ctx), brain.surface)
        theirs = self.asked[0]
        for part in ("tool", "choices", "kind"):
            self.assertEqual(ours[part], theirs[part], part)

    async def test_a_chat_without_admin_rights_changes_none(self):
        put(self.file, OLD)
        self.assertEqual(await self.call(self.brain(admin=False, folder=self.skills), "Write", {"file_path": str(self.file), "content": NEW}), REFUSED)


class Cards(unittest.IsolatedAsyncioTestCase):
    async def card(self, work):
        """What the card of this call is asked with; the answer is no."""
        with patch.object(permissions, "decide", AsyncMock(return_value=permissions.Decision("deny", "no"))) as decide:
            await work
        decide.assert_awaited_once()
        return decide.await_args.kwargs["arguments"]

    def ctx(self, **more):
        taint = TurnTaint()
        taint.mark("a web page")
        sid = session_manager.create_session()["id"]
        return tool_registry.ToolContext(session_id=sid, is_admin=True, turn_taint=taint, **more)

    def handler(self, name):
        return tool_registry._REGISTRY[name].handler

    async def test_a_design_system_shows_its_whole_guide(self):
        guide = "Calm and wide. " * 200 + "THE VERY END"
        tokens = {"color": {"bg": "#ffffff"}}
        shown = await self.card(self.handler("design_system_save")({"name": "Bakery", "tokens": tokens, "guide": guide}, self.ctx()))
        self.assertEqual(shown, {"name": "Bakery", "tokens": tokens, "guide": guide})

    async def test_a_style_shows_its_look(self):
        look = {"id": "draft-1", "name": "Bakery", "color": {"bg": "#fffaf0"}, "fonts": {"body": "inter"}, "shape": {"radius": "soft"}, "mood": ["warm"]}
        with patch.object(design_references, "load_draft", return_value={"id": "draft-1", "look": look, "sources": ["menu.png"], "changes": []}), \
                patch.object(design_systems, "save_style") as save:
            shown = await self.card(self.handler("design_style_from_references")({"draft": "draft-1", "save": True}, self.ctx()))
        save.assert_not_called()
        self.assertEqual((shown["look"]["color"], shown["look"]["fonts"], shown["look"]["mood"]), (look["color"], look["fonts"], look["mood"]))

    async def test_a_tabs_source_shows_the_source(self):
        shown = await self.card(tool_registry._write_repo_file({"path": "custom-tabs/garden/routes.py", "content": "x = 1\n"},
                                                               self.ctx(allow_user_tab_source=True)))
        self.assertEqual(shown, {"path": "custom-tabs/garden/routes.py", "content": "x = 1\n"})

    async def test_handed_work_is_shown_to_its_end(self):
        bot = agent_service.create("Made-up baker")
        self.addCleanup(agent_service.delete, bot["id"])
        work = "Bake. " * 200 + "THE VERY END"
        shown = await self.card(tool_registry._hand_to_agent({"agent": bot["id"], "work": work}, self.ctx()))
        self.assertEqual(shown["work"], work)

    async def test_code_with_the_internet_shows_its_files(self):
        from core import sandbox
        with patch.object(sandbox, "available", AsyncMock(return_value=(True, ""))):
            shown = await self.card(tool_registry._run_code({"command": "python main.py", "files": {"main.py": "print(1)"}, "internet": True}, self.ctx()))
        self.assertEqual(shown, {"command": "python main.py", "files": {"main.py": "print(1)"}})

    async def test_a_command_shows_the_folder_it_runs_in(self):
        self.assertEqual(await self.card(tool_registry._run_shell({"command": "dir", "cwd": "C:/made-up"}, self.ctx())), {"command": "dir", "cwd": "C:/made-up"})
        self.assertEqual(await self.card(tool_registry._run_shell({"command": "dir"}, self.ctx())), {"command": "dir"})

    async def test_a_long_request_can_be_read_to_its_end(self):
        def payload(text, bot=None):
            return permissions.Request(id="1", surface="chat:1", tool="save_skill", target=None, arguments={"name": "a", "body": text}, title="t",
                                       description="", choices=[], bot=bot).payload()
        long = "word " * 2000 + "THE VERY END"
        self.assertIn("THE VERY END", json.dumps(payload(long)))
        self.assertNotIn("whole", payload("short"))
        middle = "word " * 200 + "THE VERY END"
        self.assertNotIn("whole", payload(middle), "a chat's card shows this much by itself")
        self.assertIn("THE VERY END", json.dumps(payload(middle, bot={"bot_id": "b"})["whole"]))


if __name__ == "__main__":
    unittest.main(verbosity=1)
