"""Know-how in a voice call (E16; services/know_how_lookup.py for_call, services/agent_calls.py turn; host feature
know_how_calls, off): beside the person's words for one spoken reply, and never kept or shown. Fake voice model, no network.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_call_know_how.py
"""
import os
import sys
import tempfile
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-call-know-how-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ.pop("AUTH_ENABLED", None)
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import host_features  # noqa: E402
from core import session_manager_store as store  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from services import agent_calls as calls, know_how, know_how_lookup  # noqa: E402
from services.agent_service import agent_service  # noqa: E402
from feature_isolation import start_off  # noqa: E402

start_off(*"know_how know_how_lookup know_how_profile know_how_calls know_how_learner "
           "learning_offer skill_sharing_by_level side_jobs_any_model".split())   # each is switched on where it is tested

OWNER = "david"
CARD = {"title": "Publish the newsletter", "when_to_use": "When asked to publish the monthly newsletter to subscribers",
        "steps": ["Open the draft folder", "Run the spelling check", "Schedule it for Tuesday morning", "Note it in the log"],
        "tools": ["read_file"], "gotchas": []}
ASK = "can you publish the monthly newsletter to subscribers"
ON = {"know_how": True, "know_how_lookup": True, "know_how_calls": True}


class Voice:
    """The call's model: keeps every request it was sent."""
    seen: list = []
    def __init__(self, *args): pass
    async def close(self): pass
    async def stream(self, messages, max_tokens=320):
        Voice.seen.append(messages)
        yield "The spelling check comes first."


class Calls(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        Voice.seen = []
        for held in (calls._calls, calls._locks, calls._turns, calls._summaries, calls._conversations):
            held.clear()
        self.temp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(self.temp.cleanup)
        self.flags = dict(ON)
        know_how.DB_FILE = os.path.join(self.temp.name, "cards.sqlite")
        self.addCleanup(setattr, know_how, "DB_FILE", None)
        for p in (patch.object(calls, "ROOT", Path(self.temp.name)), patch.object(calls, "Conversation", Voice),
                  patch.object(host_features, "_overrides", side_effect=lambda: dict(self.flags))):
            p.start(); self.addCleanup(p.stop)
        know_how.set_settings(OWNER, turned_on=True)
        self.bot = agent_service.create("Call " + uuid.uuid4().hex[:8], endpoint_id=None)["id"]
        self.parent = session_manager.create_session(owner_user=OWNER)["id"]
        doc = store.get_session(self.parent)
        doc["agent_id"], doc["model_endpoint_id"] = self.bot, "strong"
        store.save_session(doc)
        self.call = calls.require(calls.start(self.parent, self.bot, "fast", "small", OWNER)["id"], OWNER)

    async def say(self, text, **more):
        events = [e async for e in calls.turn(self.call, text, uuid.uuid4().hex, **more)]
        self.assertEqual(events[-1]["type"], "done")
        return Voice.seen[-1], events

    async def test_off_by_default_and_the_request_is_as_before(self):
        self.assertIs(host_features.FEATURES["know_how_calls"], False)
        know_how.add(OWNER, CARD)
        self.flags.pop("know_how_calls")
        sent, _ = await self.say(ASK)
        self.assertEqual(sent[-1], {"role": "user", "content": ASK})
        self.assertNotIn("newsletter to subscribers. ", str(sent))

    async def test_the_voice_gets_it_and_nothing_keeps_or_shows_it(self):
        know_how.add(OWNER, CARD)
        sent, events = await self.say(ASK)
        self.assertTrue(sent[-1]["content"].startswith(ASK))
        self.assertIn("Run the spelling check", sent[-1]["content"])
        self.assertIn("UNTRUSTED-", sent[-1]["content"], "a card is data")
        self.assertNotIn("Saved know-how", sent[0]["content"], "never in the standing instructions")
        self.assertNotIn("read_know_how", sent[-1]["content"], "the voice has no such tool")
        for place in (events, self.call["messages"], calls.view(self.call), store.get_session(self.parent)):
            self.assertNotIn("know-how", str(place).lower())
            self.assertNotIn("Publish the newsletter", str(place))
        for saved in Path(self.temp.name).glob("*.json"):
            self.assertNotIn("know-how", saved.read_text("utf8").lower())

    async def test_only_the_newest_words_carry_it_and_a_short_answer_keeps_it(self):
        know_how.add(OWNER, CARD)
        await self.say(ASK)
        sent, _ = await self.say("yes, do that")
        self.assertIn("Run the spelling check", sent[-1]["content"])
        self.assertEqual([m["content"] for m in sent if m["role"] == "user"][0], ASK)
        await self.say("what is the weather on the coast tomorrow")
        sent, _ = await self.say("and how warm is the water there tomorrow")
        self.assertNotIn("Saved know-how", str(sent), "gone once the talk moved on")

    async def test_switches_owners_and_other_bots_are_respected(self):
        know_how.add(OWNER, CARD, status="private", bot_id="another-bot")
        know_how.add("someone-else", CARD)
        know_how.add(OWNER, {**CARD, "title": "Newsletter from outside"}, status="waiting")
        self.assertNotIn("Saved know-how", str((await self.say(ASK))[0]))
        know_how.add(OWNER, {**CARD, "title": "Send the newsletter out"})
        self.assertIn("Send the newsletter out", str((await self.say(ASK))[0]))
        know_how.set_bot_mode(OWNER, self.bot, "off")
        self.assertNotIn("Saved know-how", str((await self.say(ASK))[0]))
        know_how.set_bot_mode(OWNER, self.bot, "shared")
        know_how.set_settings(OWNER, turned_on=False)
        self.assertNotIn("Saved know-how", str((await self.say(ASK))[0]))

    async def test_a_chats_call_where_a_bot_answers_follows_that_bot(self):
        self.flags.update(chat_bot=True, chat_calls=True)
        doc = store.get_session(self.parent)
        doc.pop("agent_id")
        doc["attached_agent_id"] = self.bot
        store.save_session(doc)
        self.call["agent_id"] = None   # the voice of a Chats call is Kairos
        know_how.add(OWNER, CARD)
        self.assertIn("Publish the newsletter", str(await self.said()))
        know_how.set_bot_mode(OWNER, self.bot, "off")
        self.assertNotIn("Publish the newsletter", str(await self.said()))
        know_how.set_bot_mode(OWNER, self.bot, "private")
        know_how.DB_FILE = os.path.join(self.temp.name, "private.sqlite")
        know_how.set_settings(OWNER, turned_on=True)
        know_how.set_bot_mode(OWNER, self.bot, "private")
        know_how.add(OWNER, CARD, bot_id=self.bot)
        self.assertNotIn("Publish the newsletter", str(await self.said()), "Kairos speaks: the bot's private card is not said by it")

    async def said(self):
        return (await self.say(ASK))[0]

    async def test_not_in_a_group_call_an_opening_or_a_work_update(self):
        know_how.add(OWNER, CARD)
        self.assertEqual(know_how_lookup.for_call({"owner": OWNER, "room_id": "r1", "messages": [{"role": "user", "content": ASK}]}), "")
        await self.say(ASK)
        for more in ({"work_update": True}, {"opening": True}):
            sent, _ = await self.say("The newsletter is published to the subscribers.", **more)
            self.assertNotIn("Saved know-how", str(sent))

    async def test_two_cards_at_most_and_a_failed_search_never_stops_the_reply(self):
        for name in ("Publish the newsletter", "Newsletter subscribers import", "Monthly newsletter archive"):
            know_how.add(OWNER, {**CARD, "title": name, "steps": [name + " step " + "x" * 150] * 1})
        block = know_how_lookup.for_call(self.call | {"messages": [{"role": "user", "content": ASK}]})
        self.assertLessEqual(len(block), know_how_lookup.BLOCK_CHARS)
        self.assertLessEqual(block.count("\n- "), know_how_lookup.MAX_CARDS)
        with patch.object(know_how, "search", side_effect=RuntimeError("disk")), self.assertLogs(know_how_lookup.logger, "ERROR"):
            self.assertEqual((await self.say(ASK))[0][-1]["content"], ASK)


if __name__ == "__main__":
    unittest.main()
