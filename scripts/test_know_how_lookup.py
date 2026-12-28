"""Automatic lookup at turn start: found across chats and bots, nothing for unrelated requests, private and waiting
cards hidden, byte-identical when off. Offline: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_know_how_lookup.py
"""
import asyncio
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
_DATA = tempfile.TemporaryDirectory(prefix="know-how-lookup-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ.pop("AUTH_ENABLED", None)

from core import chat_bot, host_features, session_manager_store as store, tool_registry
from core.auth import SINGLE_USER
from core.session_manager import session_manager
from services import chat_service, know_how, know_how_lookup
from services.agent_service import agent_service
from feature_isolation import start_off  # noqa: E402

start_off(*"know_how know_how_lookup know_how_profile know_how_calls know_how_learner "
           "learning_offer skill_sharing_by_level side_jobs_any_model".split())   # each is switched on where it is tested

CARD = {"title": "Publish the newsletter", "when_to_use": "When asked to publish the monthly newsletter to subscribers",
        "steps": ["Open the draft folder", "Run the spelling check", "Schedule it for Tuesday morning", "Note it in the log"],
        "tools": ["read_file"], "gotchas": ["The footer link must be updated"]}
ASK = "can you publish the monthly newsletter to subscribers"
ON = {"know_how": True, "know_how_lookup": True}


def flags(value=ON):
    return patch.object(host_features, "_overrides", return_value=dict(value))


class LookupTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        know_how.DB_FILE = os.path.join(self.tmp.name, "cards.sqlite")
        know_how.set_settings(SINGLE_USER, turned_on=True)    # the person turned it on
        know_how_lookup._SHOWN.clear()
        roster = patch.dict(agent_service._agents, {}, clear=True)
        roster.start()
        self.addCleanup(roster.stop)
        self.bot_a = agent_service.create("Scout")["id"]
        self.bot_b = agent_service.create("Archivist")["id"]

    def tearDown(self):
        know_how.DB_FILE = None
        self.tmp.cleanup()

    def chat(self, agent_id=None):
        sid = session_manager.create_session("t")["id"]
        if agent_id:
            session_manager.set_agent(sid, agent_id, "Bot chat")
        return sid

    def sent(self, sid, text):
        session_manager.append_message(sid, "user", text)
        index = len(session_manager.get_session(sid)["messages"]) - 1
        return chat_service._prepare_sent_text(sid, index, text, None)

    def test_learned_in_chat_found_in_bot_and_reverse(self):
        know_how.add(SINGLE_USER, CARD, source={"kind": "chat", "ref": "c1"})
        know_how.add(SINGLE_USER, {**CARD, "title": "Water the roof garden", "when_to_use": "watering the roof garden plants",
                                   "steps": ["Fill the can", "Water each bed"]}, source={"kind": "bot"}, bot_id=self.bot_a)
        with flags():
            out = self.sent(self.chat(self.bot_b), ASK)
            self.assertIn("Publish the newsletter", out)
            self.assertIn("UNTRUSTED-", out)
            self.assertTrue(out.startswith(ASK))
            out = self.sent(self.chat(), "please water the roof garden plants today")
            self.assertIn("Water the roof garden", out)

    def test_unrelated_adds_zero_bytes_and_off_is_identical(self):
        know_how.add(SINGLE_USER, CARD)
        with flags():
            sid = self.chat()
            self.assertEqual(self.sent(sid, "what is the capital of France"), "what is the capital of France")
        for off in ({}, {"know_how": True}, {"know_how_lookup": True}):
            with flags(off):
                self.assertEqual(self.sent(self.chat(), ASK), ASK)

    def test_shown_once_per_conversation_and_capped(self):
        for i in range(4):
            know_how.add(SINGLE_USER, {"title": f"Publish newsletter variant{i} zzz{i}", "when_to_use": "publish monthly newsletter subscribers " + "x " * 200,
                                       "steps": ["s " * 200] * 6}, merge=False)
        with flags():
            sid = self.chat()
            first = self.sent(sid, ASK)
            added = len(first) - len(ASK)
            self.assertGreater(added, 0)
            self.assertLessEqual(added, know_how_lookup.BLOCK_CHARS)
            self.assertEqual(len(know_how_lookup.shown(sid)), 2)
            shown = list(know_how_lookup.shown(sid))
            again = self.sent(sid, ASK)
            for card_id in shown:
                self.assertNotIn(card_id, again)

    def test_private_and_waiting_and_off_bot(self):
        know_how.set_bot_mode(SINGLE_USER, self.bot_a, "private")
        know_how.add(SINGLE_USER, CARD, bot_id=self.bot_a)
        know_how.add(SINGLE_USER, {**CARD, "title": "Water the garden", "when_to_use": "water the roof garden plants"}, tainted=True)
        with flags():
            self.assertIn("Publish the newsletter", self.sent(self.chat(self.bot_a), ASK))
            self.assertEqual(self.sent(self.chat(self.bot_b), ASK), ASK)
            self.assertEqual(self.sent(self.chat(), ASK), ASK)
            text = "water the roof garden plants"
            self.assertEqual(self.sent(self.chat(), text), text)
            know_how.set_bot_mode(SINGLE_USER, self.bot_b, "off")
            know_how.add(SINGLE_USER, {**CARD, "title": "Close the books", "when_to_use": "close the quarterly books"})
            self.assertEqual(self.sent(self.chat(self.bot_b), "close the quarterly books now"), "close the quarterly books now")

    def test_task_and_routine_block(self):
        know_how.add(SINGLE_USER, CARD)
        with flags():
            self.assertIn("Publish", know_how_lookup.block(know_how_lookup.task_owner({}), ASK))
        self.assertEqual(know_how_lookup.block(SINGLE_USER, ASK), "")

    def test_read_tool_listed_only_when_on_and_enforces_visibility(self):
        know_how.set_bot_mode(SINGLE_USER, self.bot_a, "private")
        card = know_how.add(SINGLE_USER, CARD, bot_id=self.bot_a)
        def listed():
            return {s.name for s in tool_registry.specs(tool_registry.OPENAI, is_admin=True)}
        with flags():
            self.assertIn("read_know_how", listed())
        self.assertNotIn("read_know_how", listed())
        spec = tool_registry._REGISTRY["read_know_how"]
        ctx = types.SimpleNamespace(session_id=None, owner_user=None, agent_id=self.bot_a)
        with flags():
            out = asyncio.run(spec.handler({"id": card["id"]}, ctx))
            self.assertIn("Watch out for", out)
            ctx.agent_id = self.bot_b
            self.assertIn("Not found", asyncio.run(spec.handler({"id": card["id"]}, ctx)))
        self.assertIn("off", asyncio.run(spec.handler({"id": card["id"]}, ctx)))

    # -- a bot that answers in an ordinary chat (host feature chat_bot) --
    def with_bot(self, bot_id):
        sid = self.chat()
        store.update_document(sid, lambda d: d.update(attached_agent_id=bot_id))
        return sid

    def kairos_turn(self, sid, on=True):
        chat_bot.kairos_turn(sid, on)
        self.addCleanup(chat_bot.kairos_turn, sid, False)

    def test_a_bot_in_an_ordinary_chat_that_is_off_gets_nothing(self):
        know_how.add(SINGLE_USER, CARD)
        know_how.set_bot_mode(SINGLE_USER, self.bot_a, "off")
        with flags({**ON, "chat_bot": True}):
            sid = self.with_bot(self.bot_a)
            self.assertEqual(self.sent(sid, ASK), ASK)
            self.kairos_turn(sid)
            self.assertIn("Publish the newsletter", self.sent(sid, ASK), "Ask Kairos follows Kairos's own setting")

    def test_a_private_card_is_its_own_bots_in_an_ordinary_chat_too(self):
        know_how.set_bot_mode(SINGLE_USER, self.bot_a, "private")
        know_how.add(SINGLE_USER, CARD, bot_id=self.bot_a)
        with flags({**ON, "chat_bot": True}):
            sid = self.with_bot(self.bot_a)
            self.assertIn("Publish the newsletter", self.sent(sid, ASK))
            self.kairos_turn(sid)
            self.assertEqual(self.sent(sid, ASK), ASK, "not for Kairos in the same chat")
            chat_bot.kairos_turn(sid, False)
            for other in (self.bot_b, None):
                store.update_document(sid, lambda d: d.update(attached_agent_id=other))
                self.assertEqual(self.sent(sid, ASK), ASK, "nor for another bot that answers there later, or none")
        with flags({**ON, "chat_bot": False}):   # Kairos answers
            self.assertEqual(self.sent(self.with_bot(self.bot_a), ASK), ASK)

    def test_what_one_speaker_was_shown_is_new_to_the_next(self):
        card = know_how.add(SINGLE_USER, CARD)
        with flags({**ON, "chat_bot": True}):
            sid = self.with_bot(self.bot_a)
            self.assertIn(card["id"], self.sent(sid, ASK))
            self.assertEqual(self.sent(sid, ASK), ASK)
            self.kairos_turn(sid)
            self.assertIn(card["id"], self.sent(sid, ASK), "Kairos does not remember the bot's turn")
            self.assertEqual((know_how_lookup.shown(sid), know_how_lookup.shown(sid, self.bot_a)), ([card["id"]], [card["id"]]))
            know_how_lookup.forget_session(sid)
            self.assertEqual((know_how_lookup.shown(sid), know_how_lookup.shown(sid, self.bot_a)), ([], []))

    def test_the_read_tool_follows_the_bots_off(self):
        card = know_how.add(SINGLE_USER, CARD)
        know_how.set_bot_mode(SINGLE_USER, self.bot_a, "off")
        spec = tool_registry._REGISTRY["read_know_how"]
        with flags():
            for bot_id, words in ((self.bot_a, "off for this bot"), (self.bot_b, "Watch out for"), (None, "Watch out for")):
                ctx = types.SimpleNamespace(session_id=None, owner_user=None, agent_id=bot_id)
                self.assertIn(words, asyncio.run(spec.handler({"id": card["id"]}, ctx)))


if __name__ == "__main__":
    unittest.main()
