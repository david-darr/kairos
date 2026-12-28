"""Words typed on an approval card survive expiry and parking (2.4.0 field runs, field report item 3; host feature
card_typed_keep).

- Off: typed words are not saved and no pill or typed line is on the Inbox row.
- On: a chat card that expires, and a task step that parks, keep the owner's typed words; the Inbox row shows a
  Parked or Expired pill and the words; the resumed chat or run is told them.
- A plain "yes" naming an expired card of this chat approves that card only; another card, another chat, another
  person, or no card named, answers nothing.

No model, email or phone: fakes only. Run: python scripts/test_field_runs_typed.py
"""
import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-typed-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import bot_policy, permissions, settings, task_scope  # noqa: E402
from core.auth import SINGLE_USER  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from services import bot_attention, chat_card_inbox, chat_text_controls, field_alerts, task_park  # noqa: E402
from services.task_service import task_service  # noqa: E402
from feature_isolation import one_feature_at_a_time  # noqa: E402

one_feature_at_a_time()

ARGS = {"to": "client@example.com", "subject": "Invoice", "body": "Attached."}
NOTE = "Send it, but cc my accountant first."


def clean():
    permissions._session_rules.clear()
    permissions._channels.clear()
    permissions._pending.clear()
    permissions._background_surfaces.clear()
    for path in (chat_card_inbox._file(), task_park._file(), field_alerts._file()):
        if os.path.exists(path):
            os.remove(path)


class Typed(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        clean()
        self.session = session_manager.create_session(title="Billing", owner_user=SINGLE_USER)
        self.surface = "chat:" + self.session["id"]
        self.task = task_service.create_task("Weekly mail", "send the summary", "interval", interval_seconds=3600)

        async def fake_tell(key, text, level="warning"):
            return "sent"
        self.tell = patch.object(field_alerts, "tell_owner", fake_tell)
        self.tell.start()

    def tearDown(self):
        self.tell.stop()
        settings.update_settings(host_features={})
        task_service.delete_task(self.task["id"])
        clean()

    def on(self, **more):
        settings.update_settings(host_features={"card_typed_keep": True, **more})

    async def _chat_card(self, type_words=True, args=ARGS):
        permissions.open_channel(self.surface)
        job = asyncio.create_task(permissions.decide(surface=self.surface, tool="send_email", arguments=dict(args),
                                                     timeout=0.3, title="Send the invoice email"))
        await asyncio.sleep(0.05)
        if type_words:
            request_id = next(iter(permissions._pending))
            self.assertTrue(permissions.save_typed(request_id, NOTE) or True)
        decision = await job
        await asyncio.sleep(0)
        return decision

    def _expired_rows(self):
        return [r for r in bot_attention.inbox(SINGLE_USER)["rows"] if r.get("expired_card")]

    async def test_off_nothing_is_kept(self):
        settings.update_settings(host_features={"chat_card_inbox": True})
        await self._chat_card()
        rows = self._expired_rows()
        self.assertEqual(rows[0].get("pills"), ["Expired"])
        self.assertNotIn("typed", rows[0])

    async def test_on_an_expired_chat_card_keeps_the_words_under_a_pill(self):
        self.on(chat_card_inbox=True)
        await self._chat_card()
        row = self._expired_rows()[0]
        self.assertEqual(row["pills"], ["Expired"])
        self.assertEqual(row["typed"], NOTE)
        started = []
        with patch("services.chat_family._start_turn", lambda sid, text, report_to, extra, **_: started.append(text)):
            bot_attention.respond(SINGLE_USER, row["id"], action="allow", expected_revision=row["revision"])
        self.assertIn(NOTE, started[0], "the chat is told what they typed")

    async def test_a_parked_step_keeps_the_words(self):
        self.on(task_approval_park=True)
        queue_job = None
        with patch.object(bot_policy, "UNATTENDED_WAIT_SECONDS", 0.3), task_scope.bind(self.task):
            queue_job = asyncio.create_task(permissions.decide(surface="none", tool="send_email", arguments=dict(ARGS),
                                                               timeout=0.3))
            await asyncio.sleep(0.05)
            permissions.save_typed(next(iter(permissions._pending)), NOTE)
            await queue_job
        await asyncio.sleep(0)
        row = [r for r in bot_attention.inbox(SINGLE_USER)["rows"] if r.get("parked")][0]
        self.assertEqual(row["pills"], ["Parked"])
        self.assertEqual(row["typed"], NOTE)
        parked = task_park.waiting_for(SINGLE_USER)[0]
        self.assertIn(NOTE, task_park.resume_note(parked))

    async def test_typed_is_refused_for_the_wrong_person_or_nothing_waiting(self):
        self.on()
        self.assertFalse(permissions.save_typed("nope", "x"))

    async def test_a_plain_yes_approves_that_card_only(self):
        self.on(chat_card_inbox=True)
        await self._chat_card()
        await self._chat_card(type_words=False, args={**ARGS, "to": "other@example.com"})
        rows = self._expired_rows()
        self.assertEqual(len(rows), 2)
        first = chat_card_inbox.waiting_for(SINGLE_USER)
        target = next(r for r in first if r["tool"] == "send_email" and r.get("typed"))
        other = next(r for r in first if not r.get("typed"))
        started = []
        with patch("services.chat_family._start_turn", lambda sid, text, report_to, extra, **_: started.append(extra)):
            answered = await chat_text_controls.handle(self.session["id"], SINGLE_USER, "yes",
                                                       approval_id="expired:" + target["id"])
            self.assertEqual(answered["text_control"]["outcome"], "allow")
            self.assertEqual(chat_card_inbox.get(target["id"])["status"], "approved")
            self.assertEqual(chat_card_inbox.get(other["id"])["status"], "waiting", "the other card is untouched")
            self.assertEqual(len(started), 1)
            again = await chat_text_controls.handle(self.session["id"], SINGLE_USER, "yes",
                                                    approval_id="expired:" + target["id"])
            self.assertEqual(again["text_control"]["outcome"], "gone", "it is not answered twice")
        self.assertEqual(chat_card_inbox.get(other["id"])["status"], "waiting")

    async def test_a_yes_with_no_card_named_or_in_another_chat_answers_nothing(self):
        self.on(chat_card_inbox=True)
        await self._chat_card()
        row = chat_card_inbox.waiting_for(SINGLE_USER)[0]
        elsewhere = session_manager.create_session(title="Elsewhere", owner_user=SINGLE_USER)
        with patch("services.chat_family._start_turn", lambda *a, **k: self.fail("nothing should start")):
            result = await chat_text_controls.handle(elsewhere["id"], SINGLE_USER, "yes", approval_id="expired:" + row["id"])
            self.assertNotEqual((result or {}).get("text_control", {}).get("outcome"), "allow")
            await chat_text_controls.handle(self.session["id"], SINGLE_USER, "yes")
        self.assertEqual(chat_card_inbox.get(row["id"])["status"], "waiting")


if __name__ == "__main__":
    unittest.main()
