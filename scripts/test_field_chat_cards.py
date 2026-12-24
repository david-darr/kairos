"""A live chat's approval card that expires moves to the Inbox instead of vanishing (2.4.0, a user's field report;
host feature chat_card_inbox, services/chat_card_inbox.py).

- Off: the card expires and is gone, as before.
- On: the turn is still denied (a late OK never runs a call the model was told failed), the exact step goes to the
  chat owner's Inbox, and they are told once.
- Nobody else sees or answers it. Approving starts the chat's next turn and the gate allows that exact step once;
  other arguments, a second call, and another chat still ask. Denying closes it. A bot's conversation is not covered.

No model, email or phone: fakes only. Run: python scripts/test_field_chat_cards.py
"""
import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-cards-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi import HTTPException  # noqa: E402

from core import permissions, settings  # noqa: E402
from core.auth import SINGLE_USER  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from services import bot_attention, chat_card_inbox, field_alerts  # noqa: E402

ARGS = {"to": "client@example.com", "subject": "Invoice", "body": "Attached."}


def clean():
    permissions._session_rules.clear()
    permissions._channels.clear()
    permissions._pending.clear()
    permissions._background_surfaces.clear()
    for path in (chat_card_inbox._file(), field_alerts._file()):
        if os.path.exists(path):
            os.remove(path)


class ExpiredCards(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        clean()
        self.session = session_manager.create_session(title="Billing", owner_user=SINGLE_USER)
        self.surface = "chat:" + self.session["id"]
        self.told = []

        async def fake_tell(key, text, level="warning"):
            self.told.append(text)
            return "sent"
        self.tell = patch.object(field_alerts, "tell_owner", fake_tell)
        self.tell.start()

    def tearDown(self):
        self.tell.stop()
        settings.update_settings(host_features={})
        clean()

    async def _expire(self, args=ARGS, surface=None):
        surface = surface or self.surface
        queue = permissions.open_channel(surface)
        decision = await permissions.decide(surface=surface, tool="send_email", arguments=dict(args), timeout=0.05,
                                            title="Send the invoice email")
        await asyncio.sleep(0)
        return decision, queue

    def _rows(self, user=SINGLE_USER):
        return [r for r in bot_attention.inbox(user)["rows"] if r.get("expired_card")]

    async def test_off_the_card_is_gone(self):
        decision, _ = await self._expire()
        self.assertEqual(decision.behavior, "deny")
        self.assertEqual(self._rows(), [])
        self.assertEqual(self.told, [])

    async def test_on_it_moves_to_the_owners_inbox_and_they_are_told(self):
        settings.update_settings(host_features={"chat_card_inbox": True})
        decision, queue = await self._expire()
        self.assertEqual(decision.behavior, "deny", "the turn itself never waits past its card")
        self.assertIn("moved to the person's Inbox", decision.reason)
        packets = []
        while not queue.empty():
            packets.append(queue.get_nowait())
        self.assertTrue(any("permission_closed" in p for p in packets), "the card leaves the chat")
        rows = self._rows()
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["subject"], "Send the invoice email")
        self.assertEqual(rows[0]["target"], {"tab": "chat", "sessionId": self.session["id"]})
        self.assertEqual(rows[0]["bucket"], "needs-you")
        self.assertEqual(len(self.told), 1)
        self.assertIn("Billing", self.told[0])
        await self._expire()
        self.assertEqual(len(self._rows()), 1, "the same step is kept once")
        self.assertEqual(self._rows("intruder"), [])
        with self.assertRaises(HTTPException) as caught:
            bot_attention.respond("intruder", rows[0]["id"], action="allow", expected_revision=rows[0]["revision"])
        self.assertEqual(caught.exception.status_code, 404)

    async def test_approving_carries_the_chat_on_and_allows_that_step_once(self):
        settings.update_settings(host_features={"chat_card_inbox": True})
        await self._expire()
        row = self._rows()[0]
        started = []
        with patch("services.chat_family._start_turn",
                   lambda sid, text, report_to, extra: started.append((sid, text, extra))):
            bot_attention.respond(SINGLE_USER, row["id"], action="allow", expected_revision=row["revision"])
        self.assertEqual(len(started), 1)
        self.assertEqual(started[0][0], self.session["id"])
        self.assertIn("send_email", started[0][1])
        self.assertEqual(self._rows(), [])
        other = await permissions.decide(surface="chat:another", tool="send_email", arguments=dict(ARGS), timeout=0.01)
        self.assertEqual(other.behavior, "deny", "another chat is not allowed it")
        changed, _ = await self._expire({**ARGS, "to": "else@example.com"})
        self.assertEqual(changed.behavior, "deny", "other arguments still ask")
        permissions.open_channel(self.surface)
        allowed = await permissions.decide(surface=self.surface, tool="send_email", arguments=dict(ARGS), timeout=0.05)
        self.assertEqual(allowed.behavior, "allow")
        self.assertTrue(any(e.get("source") == "inbox-approval" for e in permissions.audit()))
        again, _ = await self._expire()
        self.assertEqual(again.behavior, "deny", "once only")

    async def test_a_busy_chat_is_not_approved_yet(self):
        settings.update_settings(host_features={"chat_card_inbox": True})
        await self._expire()
        row = self._rows()[0]
        from services import chat_service
        chat_service._busy.add(self.session["id"])
        try:
            with self.assertRaises(HTTPException) as caught:
                bot_attention.respond(SINGLE_USER, row["id"], action="allow", expected_revision=row["revision"])
            self.assertEqual(caught.exception.status_code, 409)
            self.assertIn("busy", caught.exception.detail)
        finally:
            chat_service._busy.discard(self.session["id"])
        self.assertEqual(len(self._rows()), 1, "still waiting")

    async def test_denying_closes_it(self):
        settings.update_settings(host_features={"chat_card_inbox": True})
        await self._expire()
        row = self._rows()[0]
        with patch("services.chat_family._start_turn", lambda *a, **k: self.fail("nothing runs")):
            bot_attention.respond(SINGLE_USER, row["id"], action="deny", expected_revision=row["revision"])
        self.assertEqual(self._rows(), [])
        self.assertFalse(chat_card_inbox.consume(self.session["id"], "send_email", ARGS))

    async def test_a_bots_conversation_keeps_its_own_cards(self):
        settings.update_settings(host_features={"chat_card_inbox": True})
        self.assertIsNone(chat_card_inbox.keep(session_id="missing", tool="send_email", arguments=ARGS, title="x"))
        with patch.object(chat_card_inbox, "owner_of", lambda sid: None):
            await self._expire()
        self.assertEqual(self._rows(), [])


if __name__ == "__main__":
    unittest.main()
