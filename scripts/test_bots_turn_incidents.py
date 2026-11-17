"""A bot's turn that a watchdog stopped for going quiet, or that could not begin, tells the incident feed (Bots B3c,
2026-11-17): `bot.turn.stalled` and `bot.turn.could_not_start`, on the same event bus as `bot.turn_failed`, and
`bot_incidents.ingest_event` files each under its own kind. Real turn handling, a scripted model.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_bots_turn_incidents.py
"""
import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-bots-turn-incidents-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from bots_chat_harness import Harness  # noqa: E402
from core import accounts  # noqa: E402
from services import bot_incidents, chat_service  # noqa: E402


class Classifiers(unittest.TestCase):
    def test_only_a_watchdog_stop_counts_as_a_stall(self):
        self.assertTrue(chat_service.stall_error(RuntimeError(
            "Codex produced no output for 10 minutes and its session log stopped growing, so it was stopped.")))
        self.assertTrue(chat_service.stall_error(RuntimeError("Codex ran over 2 hours without finishing a message, so it was stopped.")))
        self.assertTrue(chat_service.stall_error(RuntimeError("Claude Code timed out waiting for a response")))
        self.assertFalse(chat_service.stall_error(RuntimeError("scripted failure")))
        self.assertFalse(chat_service.stall_error(RuntimeError("429 too many requests")))

    def test_a_refusal_the_person_can_fix_is_named_in_coarse_words(self):
        said = chat_service.start_refusal(accounts.MachineAccessDenied("Forge: secret path C:\\x"))
        self.assertIn("machine access", said)
        self.assertNotIn("secret", said)
        self.assertIn("usage limit", chat_service.start_refusal(RuntimeError("You have reached your usage limit")))
        self.assertIsNone(chat_service.start_refusal(RuntimeError("scripted failure")))


class TurnEvents(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.h = Harness(self)
        self.bot = self.h.bot("Scout")
        self.sid = self.h.thread(self.bot)

    def kinds(self):
        return [e["type"] for e in self.h.events if e["type"].startswith("bot.turn")]

    async def filed(self, *types):
        """What the incident feed would do with these events (delivery stubbed): the kinds it reports."""
        with patch.object(bot_incidents, "report", new=AsyncMock(return_value={})) as report, \
                patch.object(bot_incidents, "drain", new=AsyncMock()):
            for event in self.h.events:
                if event["type"] in types:
                    bot_incidents.ingest_event(event)
            await asyncio.sleep(0.05)
        return report

    async def test_a_turn_stopped_for_stalling_emits_stalled_before_its_failure(self):
        sent = await self.h.send(self.sid, "work on it [stall]")
        await self.h.idle()
        kinds = self.kinds()
        self.assertEqual(kinds.count("bot.turn.stalled"), 1)
        self.assertLess(kinds.index("bot.turn.stalled"), kinds.index("bot.turn_failed"), "the exact kind is filed first")
        event = next(e for e in self.h.events if e["type"] == "bot.turn.stalled")
        self.assertEqual((event["agent_id"], event["session_id"], event["turn_id"]), (self.bot["id"], self.sid, sent["turn_id"]))
        self.assertNotIn("Codex", repr(event), "no raw provider text")
        report = await self.filed("bot.turn.stalled", "bot.turn_failed")
        self.assertEqual(report.await_args_list[0].args[:3], (self.bot["id"], self.sid, "stalled"))

    async def test_an_ordinary_failure_is_not_a_stall(self):
        await self.h.send(self.sid, "break [fail]")
        await self.h.idle()
        self.assertNotIn("bot.turn.stalled", self.kinds())
        self.assertNotIn("bot.turn.could_not_start", self.kinds())
        self.assertIn("bot.turn_failed", self.kinds())

    async def test_a_turn_refused_for_machine_access_emits_could_not_start(self):
        await self.h.send(self.sid, "open the folder [refuse]")
        await self.h.idle()
        self.assertEqual(self.kinds().count("bot.turn.could_not_start"), 1)
        event = next(e for e in self.h.events if e["type"] == "bot.turn.could_not_start")
        self.assertIn("machine access", event["message"])
        self.assertEqual((event["agent_id"], event["session_id"]), (self.bot["id"], self.sid))
        report = await self.filed("bot.turn.could_not_start", "bot.turn_failed")
        self.assertEqual(report.await_args_list[0].args[:3], (self.bot["id"], self.sid, "could-not-start"))

    async def test_a_turn_with_no_model_emits_could_not_start(self):
        with patch.object(chat_service, "_resolve_endpoint", return_value=None):
            await self.h.send(self.sid, "hello")
            await self.h.idle()
        self.assertEqual(self.kinds().count("bot.turn.could_not_start"), 1)
        event = next(e for e in self.h.events if e["type"] == "bot.turn.could_not_start")
        self.assertIn("No model", event["message"])
        self.assertEqual(chat_service.START_REFUSED, {}, "the flag is cleared once read")
        report = await self.filed("bot.turn.could_not_start")
        self.assertEqual(report.await_args.args[2], "could-not-start")

    async def test_a_turn_chat_live_does_not_run_leaves_no_stale_refusal_behind(self):
        with patch.object(chat_service, "_resolve_endpoint", return_value=None):
            async for _ in chat_service.stream_message(self.sid, "hello", claimed=True):
                pass
        self.assertEqual(chat_service.START_REFUSED, {}, "only chat_live's own turns set the flag it clears")

    async def test_a_normal_turn_emits_neither(self):
        await self.h.send(self.sid, "hi [reply:fine]")
        await self.h.idle()
        self.assertEqual([k for k in self.kinds() if k in ("bot.turn.stalled", "bot.turn.could_not_start")], [])


if __name__ == "__main__":
    unittest.main()
