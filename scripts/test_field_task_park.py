"""A scheduled task's unanswered approval parks the run instead of losing the step (2.4.0, a user's field report;
host feature task_approval_park, services/task_park.py).

- Off: an unanswered step is denied and the run goes on, as before.
- On: it parks, the model is told to stop and leave a note, the run record says parked, the owner is told once.
- The parked step is in the owner's Inbox only; nobody else can see or answer it.
- Approving starts a resumed run carrying the earlier note (wrapped as outside text, the turn marked), and the gate
  allows that exact step once; other arguments or a second call still ask.
- Denying closes it and nothing runs.

No model, email or phone: fakes only. Run: python scripts/test_field_task_park.py
"""
import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-park-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi import HTTPException  # noqa: E402

from core import bot_policy, permissions, settings, task_scope  # noqa: E402
from core.auth import SINGLE_USER  # noqa: E402
from services import bot_attention, field_alerts, task_park  # noqa: E402
from services.task_service import task_service  # noqa: E402

ARGS = {"to": "someone@example.com", "subject": "Weekly summary", "body": "Here it is."}


def clean():
    permissions._session_rules.clear()
    permissions._channels.clear()
    permissions._pending.clear()
    permissions._background_surfaces.clear()
    for path in (task_park._file(), field_alerts._file()):
        if os.path.exists(path):
            os.remove(path)


class Parking(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        clean()
        self.task = task_service.create_task("Weekly mail", "send the weekly summary", "interval", interval_seconds=3600)
        self.told = []

        async def fake_tell(key, text, level="warning"):
            self.told.append((key, text))
            return "sent"
        self.tell = patch.object(field_alerts, "tell_owner", fake_tell)
        self.tell.start()

    def tearDown(self):
        self.tell.stop()
        settings.update_settings(host_features={})
        task_service.delete_task(self.task["id"])
        clean()

    async def _ask(self, args=ARGS):
        with patch.object(bot_policy, "UNATTENDED_WAIT_SECONDS", 0.1), task_scope.bind(self.task):
            return await permissions.decide(surface="none", tool="send_email", arguments=dict(args), timeout=0.05)

    async def test_off_the_step_is_denied_and_nothing_parks(self):
        decision = await self._ask()
        self.assertEqual(decision.behavior, "deny")
        self.assertIn("Nobody answered", decision.reason)
        self.assertEqual(task_park.waiting_for(SINGLE_USER), [])
        self.assertFalse(any(r.get("parked") for r in bot_attention.inbox(SINGLE_USER)["rows"]))

    async def test_on_the_step_parks_and_the_owner_alone_sees_it(self):
        settings.update_settings(host_features={"task_approval_park": True})
        decision = await self._ask()
        await asyncio.sleep(0)
        self.assertEqual(decision.behavior, "deny")
        self.assertIn("parked, not lost", decision.reason)
        self.assertIn("Stop here", decision.reason)
        parked = task_park.waiting_for(SINGLE_USER)
        self.assertEqual(len(parked), 1)
        self.assertEqual(parked[0]["task_id"], self.task["id"])
        self.assertEqual(parked[0]["hash"], task_park.action_hash("send_email", ARGS))
        self.assertEqual(task_park.waiting_for("someone-else"), [])
        self.assertEqual(task_service._tasks[self.task["id"]]["run_extra"]["parked"], parked[0]["id"],
                         "the run record will say it parked")
        self.assertEqual(len(self.told), 1, "the owner is told once")
        self.assertIn("Weekly mail", self.told[0][1])
        again = await self._ask()
        self.assertEqual(len(task_park.waiting_for(SINGLE_USER)), 1, "the same step parks once")
        self.assertIn("parked", again.reason)
        rows = [r for r in bot_attention.inbox(SINGLE_USER)["rows"] if r.get("parked")]
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["actions"], ["allow", "deny"])
        self.assertEqual(rows[0]["bucket"], "needs-you")
        self.assertFalse([r for r in bot_attention.inbox("intruder")["rows"] if r.get("parked")])
        with self.assertRaises(HTTPException) as caught:
            bot_attention.respond("intruder", rows[0]["id"], action="allow", expected_revision=rows[0]["revision"])
        self.assertEqual(caught.exception.status_code, 404)

    async def test_approving_resumes_with_the_earlier_note_and_allows_that_step_once(self):
        settings.update_settings(host_features={"task_approval_park": True})
        await self._ask()
        task_service.record_run(self.task["id"], output="Drafted the summary; sending is left.")
        row = [r for r in bot_attention.inbox(SINGLE_USER)["rows"] if r.get("parked")][0]
        started = []
        with patch("core.task_scheduler.start_in_background", lambda task, source: started.append((task, source))):
            bot_attention.respond(SINGLE_USER, row["id"], action="allow", expected_revision=row["revision"])
        self.assertEqual(len(started), 1)
        resumed, source = started[0]
        self.assertEqual(source, "answer")
        self.assertIn("Drafted the summary", resumed["resume_note"])
        self.assertIn("UNTRUSTED", resumed["resume_note"], "the earlier note is wrapped as data")
        self.assertTrue(resumed["taint"], "the resumed turn is marked")
        self.assertFalse([r for r in bot_attention.inbox(SINGLE_USER)["rows"] if r.get("parked")], "answered")
        other = await self._ask({**ARGS, "to": "else@example.com"})
        self.assertEqual(other.behavior, "deny", "other arguments are not the approved step")
        with task_scope.bind(self.task):
            first = await permissions.decide(surface="none", tool="send_email", arguments=dict(ARGS), timeout=0.05)
        self.assertEqual(first.behavior, "allow")
        self.assertTrue(any(e.get("source") == "parked-approval" for e in permissions.audit()))
        second = await self._ask()
        self.assertEqual(second.behavior, "deny", "once only")

    async def test_denying_closes_it_and_nothing_runs(self):
        settings.update_settings(host_features={"task_approval_park": True})
        await self._ask()
        row = [r for r in bot_attention.inbox(SINGLE_USER)["rows"] if r.get("parked")][0]
        started = []
        with patch("core.task_scheduler.start_in_background", lambda task, source: started.append(task)):
            bot_attention.respond(SINGLE_USER, row["id"], action="deny", expected_revision=row["revision"])
        self.assertEqual(started, [])
        self.assertEqual(task_park.get(row["id"].split(":", 1)[1])["status"], "denied")
        self.assertFalse(task_park.consume(self.task["id"], "send_email", ARGS))

    async def test_an_old_parked_step_is_no_longer_offered(self):
        settings.update_settings(host_features={"task_approval_park": True})
        await self._ask()
        later = __import__("time").time() + (task_park.PARK_DAYS + 1) * 86400
        with patch("services.task_park.time.time", lambda: later):
            self.assertEqual(task_park.waiting_for(SINGLE_USER), [])

    def test_the_resumed_run_carries_the_note_in_its_prompt(self):
        import inspect
        from core import task_scheduler
        self.assertIn('task.get("resume_note")', inspect.getsource(task_scheduler._run_task_tagged))


if __name__ == "__main__":
    unittest.main()
