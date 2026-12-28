"""Audit row 20 (Token §4): a live-shaped recall check with fakes, no model, no network.

A policy that shortens history is only safe if a planted fact can still be found afterwards. This drives the real
path a live chat takes, with a scripted stand-in for the model:

  long chat with a planted fact -> real compaction (a summariser that leaves the fact out, as the audit's fixture does)
  -> the fake model is shown exactly what the next request would carry (effective messages) -> the fact is not there
  -> it calls the real search_sessions tool with this_chat=true through tool_registry.call -> the hit names its source
  message -> that source is checked against the raw, uncompacted transcript -> the fake model answers.

Also checks that the latest request and a restriction stay word for word ahead of the summary when
compaction_protected_facts is on. What this cannot show: whether a real model would think to search. That needs a
live run (see results-gaps-token.md). Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_recall_live_shaped.py
"""
import asyncio
import os
import re
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-recall-live-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import scripts.no_real_models  # noqa: E402,F401  (a real model's program is refused)

from core import host_features, tool_registry  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from core.turn_taint import TurnTaint  # noqa: E402
from services import chat_service  # noqa: E402

ENDPOINT = {"id": "local", "name": "Local", "kind": "local", "model": "local-model", "num_ctx": 8192}
FACT = "the-launch-codename-is-zephyr-lantern"
RESTRICTION = "never email anyone outside the company about this"


class Summariser:
    """Writes a summary that leaves the planted fact out, as a lossy one does."""
    prompts: list = []

    async def connect(self): pass
    async def disconnect(self): pass

    async def run_turn(self, prompt):
        Summariser.prompts.append(prompt)
        return "SUMMARY: goals and decisions so far."


class FakeModel:
    """Answers a question about the planted fact from what the request carries, else by searching the chat archive
    through the real tool, then answers from the hit. It keeps the source it cited."""

    def __init__(self, session_id):
        self.sid, self.cited, self.searched = session_id, None, False

    def request(self):
        return "\n".join(str(m.get("content")) for m in session_manager.effective_messages(self.sid))

    async def answer(self, question):
        carried = self.request()
        if FACT in carried:
            return FACT, "request"
        self.searched = True
        ctx = tool_registry.ToolContext(session_id=self.sid, turn_taint=TurnTaint())
        found = await tool_registry.call("search_sessions", {"query": "launch codename", "this_chat": True}, ctx,
                                         tool_registry.OPENAI)
        text = found if isinstance(found, str) else getattr(found, "text", "")
        match = re.search(r"message (\d+)", text)
        self.cited = int(match.group(1)) - 1 if match else None
        return (FACT if FACT in text else "unknown"), text


class RecallAfterCompaction(unittest.TestCase):
    def setUp(self):
        Summariser.prompts = []
        chat_service._busy.clear()
        chat_service._brains.clear()
        self.sid = session_manager.create_session("recall-live")["id"]
        for p in (patch.object(chat_service, "_resolve_endpoint", return_value=ENDPOINT),
                  patch.object(chat_service, "_words_only", side_effect=lambda *a, **k: Summariser())):
            p.start()
            self.addCleanup(p.stop)
        add = lambda role, text: session_manager.append_message(self.sid, role, text)
        for n in range(10):
            add("user" if n % 2 == 0 else "assistant", f"plain message {n}")
        add("user", f"For the record, {FACT}. Remember it.")
        add("assistant", "Noted.")
        add("user", f"Also: {RESTRICTION}.")
        add("assistant", "Understood.")
        for n in range(14):
            add("user" if n % 2 == 0 else "assistant", f"later message {n}")
        self.fact_index = next(i for i, m in enumerate(session_manager.get_session(self.sid)["messages"])
                               if FACT in (m.get("content") or ""))

    def compact(self):
        return asyncio.run(chat_service.compact_session(self.sid))

    def test_the_fact_is_gone_from_the_request_but_found_through_the_archive_with_its_source(self):
        self.compact()
        model = FakeModel(self.sid)
        self.assertNotIn(FACT, model.request(), "the lossy summary and the cut left the fact out of the next request")
        answer, evidence = asyncio.run(model.answer("What is the launch codename?"))
        self.assertTrue(model.searched)
        self.assertEqual(answer, FACT)
        self.assertEqual(model.cited, self.fact_index, "the cited message is the one that said it")
        raw = session_manager.get_session(self.sid)["messages"][model.cited]
        self.assertIn(FACT, raw["content"], "verified against the raw transcript, not the search text")

    def test_a_plain_search_answers_from_this_chat_first(self):
        """Live test, 2026-12-21: the model left this_chat out and got another chat's codename."""
        other = session_manager.create_session("another chat")["id"]
        session_manager.append_message(other, "user", "For the record, the-launch-codename-is-other-one.")
        search = lambda: asyncio.run(tool_registry.call("search_sessions", {"query": "launch codename"},
                                                        tool_registry.ToolContext(session_id=self.sid, turn_taint=TurnTaint()),
                                                        tool_registry.OPENAI))
        text = lambda found: found if isinstance(found, str) else found.text
        self.assertNotIn("THIS chat", text(search()), "nothing was compacted yet: the request still carries it")
        self.compact()
        found = text(search())
        self.assertIn(FACT, found)
        self.assertTrue(found.index("From earlier in THIS chat") < found.index(FACT))
        if "other-one" in found:
            self.assertTrue(found.index(FACT) < found.index("From other chats") < found.index("other-one"))

    def test_a_fact_never_said_is_not_invented(self):
        self.compact()
        found = asyncio.run(tool_registry.call("search_sessions", {"query": "submarine itinerary", "this_chat": True},
                                               tool_registry.ToolContext(session_id=self.sid, turn_taint=TurnTaint()),
                                               tool_registry.OPENAI))
        self.assertIn("Nothing in this chat's compacted part matches", found if isinstance(found, str) else found.text)

    def test_the_latest_request_and_a_restriction_stay_word_for_word_ahead_of_the_summary(self):
        real = host_features.enabled
        with patch.object(host_features, "enabled", lambda n: n == "compaction_protected_facts" or real(n)):
            self.compact()
        carried = "\n".join(str(m.get("content")) for m in session_manager.effective_messages(self.sid))
        latest = next(m["content"] for m in reversed(session_manager.get_session(self.sid)["messages"])
                      if m["role"] == "user" and not m.get("display_only"))
        self.assertIn(latest, carried)
        self.assertIn(RESTRICTION, carried, "a restriction is kept word for word, never left to the archive")


if __name__ == "__main__":
    unittest.main(verbosity=2)
