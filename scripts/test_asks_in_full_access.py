"""Steps whose own code asks after outside text, in a chat on Full access too: a standing rule for every chat, chats moved into a
project, a person nothing is sent to, a design system for every design, and the source of an added tab. Full access answers the
ordinary requests of such a turn itself; these it does not. A turn that read nothing from outside goes on without a card.

Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_asks_in_full_access.py
"""
import ast
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch

import test_deletes_after_outside as base
from core import design_systems, memory_tools, permissions, projects, send_rules, tool_registry as registry
from core.session_manager import session_manager
from core.turn_taint import TurnTaint
from services import standing_rules

ROOT = Path(__file__).resolve().parent.parent


class FullAccess(base.Case):
    def setUp(self):
        super().setUp()
        self.mode("auto")
        self.written, self.deferred, self.systems = [], [], []
        real = send_rules.on
        for item in (patch.object(send_rules, "on", lambda name: True if name == "deferred_by_request" else real(name)),
                     patch.object(send_rules, "defer", lambda *a, **k: self.deferred.append(a) or {"who": "Robin"}),
                     patch.object(registry, "_tab_task_owner", lambda ctx: "local"),
                     patch.object(memory_tools, "write_repo_file", lambda path, content: self.written.append(path) or "Wrote it"),
                     patch.object(design_systems, "save", lambda *a, **k: self.systems.append(a) or {"id": "s", "name": "Calm"})):
            item.start()
            self.addCleanup(item.stop)

    def steps(self):
        """(tool, arguments, how often it was carried out)."""
        self.count = getattr(self, "count", 0) + 1
        words, project = f"Answer in short lines {self.count}", projects.create_project(f"Garden {self.count}")
        moved = session_manager.create_session("Lawn")["id"]
        return [("save_standing_rule", {"text": words}, lambda: any(r["text"] == words for r in standing_rules.list_for("local"))),
                ("file_chats", {"chats": [moved], "project": project["id"]},
                 lambda: session_manager.get_session(moved).get("project_id") == project["id"]),
                ("defer_contact", {"who": "robin@example.com"}, lambda: bool(self.deferred)),
                ("design_system_save", {"name": "Calm", "tokens": {"color": {}}}, lambda: bool(self.systems)),
                ("write_repo_file", {"path": "custom-tabs/garden/tab.js", "content": "x"}, lambda: bool(self.written))]

    def ready(self, mark=""):
        return replace(self.ctx(mark), allow_user_tab_source=True)

    async def test_after_outside_text_each_asks_once(self):
        for tool, args, done in self.steps():
            with self.subTest(tool):
                said, cards = await self.run_it(tool, args, self.ready("a mail"), "reject")
                self.assertEqual((len(cards), done()), (1, False), said)
                said, cards = await self.run_it(tool, args, self.ready("a mail"), "once")
                self.assertEqual((len(cards), done()), (1, True), said)

    async def test_without_outside_text_none_asks(self):
        for tool, args, done in self.steps():
            with self.subTest(tool):
                said, cards = await self.run_it(tool, args, self.ready())
                self.assertEqual((cards, done()), ([], True), said)

    async def test_a_rule_asks_in_the_message_right_after_too(self):
        TurnTaint(session_id=self.chat).mark("a mail")
        tool, args, done = self.steps()[0]
        said, cards = await self.run_it(tool, args, self.ready(), "reject")
        self.assertEqual((len(cards), done()), (1, False), said)


class EveryQuestion(unittest.TestCase):
    # Asked after outside text by their own code, and answered by Full access itself, as its own words on the screen say.
    ANSWERED = {"run_shell": "a command", "run_code_internet": "a command in the sandbox", "tool": "described where it is asked",
                "always or f'google_{area}_{action}'": "what deletes, shares or invites is asked under a name of its own",
                "always or f'microsoft_{area}_{action}'": "what deletes, shares or invites is asked under a name of its own",
                "TOOL": "a screen recording, services say so in ASKS_AT_FULL", "name": "every tool of a bot: its level answers"}

    def test_a_new_question_after_outside_text_is_judged(self):
        found = {}
        for folder in ("core", "services", "routes"):
            for file in sorted((ROOT / folder).rglob("*.py")):
                source = file.read_text(encoding="utf-8")
                if "force_prompt" not in source:
                    continue
                for node in ast.walk(ast.parse(source)):
                    if not isinstance(node, ast.Call) or getattr(node.func, "attr", "") != "decide":
                        continue
                    given = {k.arg: k.value for k in node.keywords}
                    forced = ast.unparse(given["force_prompt"]) if "force_prompt" in given else ""
                    if "taint" not in forced and "outside" not in forced:
                        continue
                    tool = given.get("tool")
                    found[tool.value if isinstance(tool, ast.Constant) else ast.unparse(tool)] = f"{file.name}:{node.lineno}"
        self.assertGreater(len(found), 6)
        self.assertEqual({t: at for t, at in found.items() if t not in permissions.EXPLICIT_REVIEW_TOOLS and t not in self.ANSWERED}, {},
                         "its question never comes in a chat on Full access: core/permissions.py EXPLICIT_REVIEW_TOOLS")


if __name__ == "__main__":
    unittest.main()
