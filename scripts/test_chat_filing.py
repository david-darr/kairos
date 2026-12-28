"""file_chats: chats into and out of projects from a chat (host feature chat_filing_from_chat, core/chat_filing_tools.py).

- Off: not listed, and unknown when called. Never for a bot, a helper or a task.
- By title or id, several at once; each line says where the chat was. Someone else's chat is not found.
- A chat that is answering is left alone; the asking chat moves once its reply has ended.

Fakes only. Run: python scripts/test_chat_filing.py
"""
import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-filing-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import chat_filing_tools, permissions, projects, settings, tool_registry  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from core.turn_taint import TurnTaint  # noqa: E402
from services import chat_service  # noqa: E402
from feature_isolation import one_feature_at_a_time  # noqa: E402

one_feature_at_a_time()


class Filing(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        settings.update_settings(host_features={"chat_filing_from_chat": True})
        self.project = projects.create_project("School Sales")
        self.here = self.chat("Planning")
        self.a, self.b = self.chat("Sales Hive"), self.chat("Poker")

    def tearDown(self):
        settings.update_settings(host_features={})
        projects.delete_project(self.project["id"])
        for ident in (self.here, self.a, self.b):
            session_manager.delete_session(ident)

    def chat(self, title, owner="owner"):
        return session_manager.create_session(title, owner_user=owner)["id"]

    def at(self, ident):
        return session_manager.get_session(ident).get("project_id")

    async def call(self, chats, project="School Sales", **ctx):
        context = tool_registry.ToolContext(session_id=self.here, owner_user="owner", **ctx)
        return await tool_registry.call("file_chats", {"chats": chats, "project": project}, context, tool_registry.OPENAI)

    async def test_moves_in_and_out_and_says_where_each_was(self):
        text = await self.call(["sales hive", self.b])
        self.assertEqual((self.at(self.a), self.at(self.b)), (self.project["id"],) * 2)
        self.assertIn("Sales Hive: now in School Sales (was in no project)", text)
        self.assertIn("already", await self.call(["Poker"]))
        self.assertIn("(was in School Sales)", await self.call(["Poker"], ""))
        self.assertIsNone(self.at(self.b))

    async def test_after_outside_content_it_asks_and_a_no_moves_nothing(self):
        asked = []

        async def decide(**kw):
            asked.append(kw)
            return permissions.Decision("allow" if len(asked) > 1 else "deny", "not approved")
        clean, tainted = TurnTaint(), TurnTaint()
        tainted.mark("a web page")
        with patch.object(permissions, "decide", decide):
            self.assertIn("Not moved", await self.call(["sales hive", "Nobody"], turn_taint=tainted))
            self.assertIsNone(self.at(self.a))
            self.assertTrue(asked[0]["force_prompt"])
            self.assertIn("Sales Hive", asked[0]["description"])
            self.assertIn("School Sales", asked[0]["title"])
            self.assertIn("now in School Sales", await self.call(["sales hive"], turn_taint=tainted))
            await self.call([self.b], turn_taint=clean)
        self.assertEqual((len(asked), self.at(self.b)), (2, self.project["id"]), "a clean turn does not ask")

    async def test_what_it_will_not_do(self):
        other = self.chat("Private", owner="someone")
        twin = self.chat("Poker")
        self.assertIn("no chat has that title", await self.call(["Private"]))
        self.assertIn("no chat has that title", await self.call([other]))
        self.assertIn("several chats", await self.call(["Poker"]))
        self.assertIn("Projects: School Sales", await self.call([self.a], "Nope"))
        self.assertTrue((await self.call([self.a], agent_id="bot1")).startswith("Not"))
        settings.update_settings(host_features={})
        self.assertEqual(await self.call([self.a]), "Unknown tool.")
        self.assertEqual([self.at(i) for i in (other, twin, self.a, self.b)], [None] * 4)
        for ident in (other, twin):
            session_manager.delete_session(ident)

    async def test_a_busy_chat_stays_and_the_asking_chat_moves_after_its_reply(self):
        chat_service.claim_session(self.a)
        chat_service.claim_session(self.here)
        real, naps = asyncio.sleep, []

        async def nap(_seconds):
            naps.append(1)
            await real(0)
        try:
            with patch.object(chat_filing_tools.asyncio, "sleep", nap):
                text = await self.call(["Sales Hive", "this"])
                self.assertIn("answering right now", text)
                self.assertIn("once this reply ends", text)
                while len(naps) < 3:
                    await real(0)
                self.assertIsNone(self.at(self.here), "not while it is answering")
                chat_service.release_session(self.here)
                await asyncio.gather(*chat_filing_tools._waiting)
        finally:
            chat_service.release_session(self.a)
            chat_service.release_session(self.here)
        self.assertEqual(self.at(self.here), self.project["id"])
        self.assertIsNone(self.at(self.a))

    async def test_listed_only_for_a_plain_chat_with_the_feature_on(self):
        def listed(**how):
            return "file_chats" in {t.name for t in tool_registry.specs(tool_registry.OPENAI, is_admin=True, **how)}
        self.assertTrue(listed())
        self.assertFalse(listed(helper=True))
        self.assertFalse(listed(agent=True, bot_id="bot1"))
        settings.update_settings(host_features={})
        self.assertFalse(listed())


if __name__ == "__main__":
    unittest.main()
