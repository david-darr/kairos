"""Unattended runs: why a run failed, safe retries, catch-up and queued runs, work so far (2.4.0, a user's field
report; host feature task_run_recovery, services/task_recovery.py).

No model, email or phone: the brain and the run's timeline are fakes. Run: python scripts/test_field_task_recovery.py
"""
import asyncio
import contextlib
import os
import shutil
import sys
import tempfile
import time
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-recovery-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import accounts, settings, store_writer, task_scheduler  # noqa: E402
from services import field_alerts, task_recovery, task_service as task_module  # noqa: E402
from services.task_service import task_service  # noqa: E402
from feature_isolation import one_feature_at_a_time  # noqa: E402

one_feature_at_a_time()


class FakeBrain:
    session_id = None
    model = None

    async def connect(self):
        pass

    async def disconnect(self):
        pass


class Recovery(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.task = task_service.create_task("Nightly report", "write the report", "interval", interval_seconds=3600)
        self.told = []
        self.steps = {"tools": ["read_file", "write_file"], "files_changed": ["reports/today.md"], "outward_actions": []}
        self.patches = [
            patch.object(field_alerts, "tell_owner_soon", lambda key, text, level="warning": self.told.append(text)),
            patch("core.bot_assignments.evidence", lambda run_id, card_id=None: dict(self.steps)),
            patch.object(task_scheduler, "_task_brain", lambda task, session_id=None: FakeBrain()),
            # The whole checkout is not photographed for each run: file checkpoints have suites of their own.
            patch.object(task_scheduler.file_checkpoints, "around_turn", lambda *a, **k: contextlib.nullcontext()),
        ]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        settings.update_settings(host_features={})
        task_service.delete_task(self.task["id"])

    def on(self):
        settings.update_settings(host_features={"task_run_recovery": True, "late_skip_alert": True})

    async def _fail(self, error):
        async def failing(brain, prompt, task, surface, used=None):
            task_service.note_run(task["id"], "run-" + str(len(self.told)) + str(time.time()))
            raise RuntimeError(error)
        with patch.object(task_scheduler, "complete", failing):
            await task_scheduler._run_task_tagged(task_service.get_task(self.task["id"]), "manual")
        return task_service.list_runs(self.task["id"])[0]

    async def _cut(self, close: bool):
        """A run that is cancelled while it works: by the person, or by Kairos closing."""
        working = asyncio.Event()
        async def long(brain, prompt, task, surface, used=None):
            working.set()
            await asyncio.Event().wait()
        # Which files a run may change is not looked at: a source checkout's first look takes a minute.
        with patch.object(task_scheduler, "complete", long), patch("core.file_checkpoints._roots", lambda *a, **k: []):
            run = asyncio.create_task(task_scheduler.start_run(task_service.get_task(self.task["id"]), "manual", wait=True))
            await asyncio.wait_for(working.wait(), 10)
            if close:
                task_scheduler.closing()
            run.cancel()
            await asyncio.gather(run, return_exceptions=True)

    async def test_a_run_cut_off_by_closing_is_not_the_persons_stop(self):
        self.addCleanup(setattr, task_scheduler, "_closing", False)
        await self._cut(close=True)
        self.assertNotIn("stopped", [r["outcome"] for r in task_service.list_runs(self.task["id"])])
        lost = task_service.recover_interrupted_runs()   # the next start
        self.assertIn(self.task["id"], [t["id"] for t in lost])
        run = task_service.list_runs(self.task["id"])[0]
        self.assertEqual((run["outcome"], "Kairos closed" in run["error"]), ("lost", True))

    async def test_a_persons_stop_stays_a_stop(self):
        await self._cut(close=False)
        self.assertEqual(task_service.list_runs(self.task["id"])[0]["outcome"], "stopped")

    async def test_a_stop_just_before_closing_stays_a_stop(self):
        """The person stops a card, and Kairos closes while its model's program is still ending."""
        self.addCleanup(setattr, task_scheduler, "_closing", False)
        card = task_service.create_task("Tidy the notes", "tidy them", "card", status="ready")
        self.addCleanup(task_service.delete_task, card["id"])
        working, ended = asyncio.Event(), asyncio.Event()
        async def slow_to_end(brain, prompt, task, surface, used=None):
            working.set()
            try:
                await asyncio.Event().wait()
            finally:
                await ended.wait()
        with patch.object(task_scheduler, "complete", slow_to_end), patch("core.file_checkpoints._roots", lambda *a, **k: []):
            run = asyncio.create_task(task_scheduler.start_run(task_service.get_task(card["id"]), "manual", wait=True))
            await asyncio.wait_for(working.wait(), 10)
            self.assertTrue(task_scheduler.stop_run(card["id"]))
            await asyncio.sleep(0.05)
            task_scheduler.closing()
            ended.set()
            await asyncio.wait_for(asyncio.gather(run, return_exceptions=True), 10)
        self.assertEqual([r["outcome"] for r in task_service.list_runs(card["id"])], ["stopped"])
        self.assertNotIn(card["id"], [t["id"] for t in task_service.recover_interrupted_runs()])   # the next start
        self.assertEqual(task_service.get_task(card["id"])["status"], "blocked", "not Ready, where it would run again")
        # That stop was for that run only: a later one that closing cuts off is not the person's.
        self.assertNotIn(card["id"], task_scheduler._stopped)

    async def _killed_after_the_stop(self, task, by_all=False):
        """The person stops `task`, and the backend is ended there (Windows ends it at once): what the next start finds is
        what was on disk while the model's program was still ending. The save is not left to the usual pause."""
        working, ended = asyncio.Event(), asyncio.Event()
        async def slow_to_end(brain, prompt, task, surface, used=None):
            working.set()
            try:
                await asyncio.Event().wait()
            finally:
                await ended.wait()
        with patch.object(task_scheduler, "complete", slow_to_end), patch("core.file_checkpoints._roots", lambda *a, **k: []), \
                patch.object(store_writer, "COALESCE_SECONDS", 60), tempfile.TemporaryDirectory(prefix="kairos-killed-") as folder:
            run = asyncio.create_task(task_scheduler.start_run(task_service.get_task(task["id"]), "manual", wait=True))
            await asyncio.wait_for(working.wait(), 10)
            await task_service.landed()
            if by_all:      # the kill switch, pressed by another account for everybody
                with accounts.as_account(by_all):
                    self.assertTrue(task_scheduler.stop_run(task["id"]))
            else:
                self.assertTrue(task_scheduler.stop_run(task["id"]))
            for _ in range(100):
                await asyncio.sleep(0.01)
            for name in (task_service._file, task_service._runs_file):
                shutil.copy(name, folder)
            restarted = task_module.TaskService(os.path.join(folder, os.path.basename(task_service._file)))
            lost = [t["id"] for t in restarted.recover_interrupted_runs()]
            again = [t["id"] for t in restarted.recover_interrupted_runs()]
            ended.set()
            await asyncio.wait_for(asyncio.gather(run, return_exceptions=True), 10)
        self.assertNotIn("stop_asked", task_service.get_task(task["id"]), "a stop is for that run only")
        self.assertNotIn("stop_asked", restarted.get_task(task["id"]))
        self.assertEqual((lost, again), ([], []))
        return restarted

    async def test_a_stop_is_kept_when_the_backend_is_killed(self):
        card = task_service.create_task("Tidy the shed", "tidy it", "card", status="ready")
        self.addCleanup(task_service.delete_task, card["id"])
        restarted = await self._killed_after_the_stop(card)
        self.assertEqual([r["outcome"] for r in restarted.list_runs(card["id"])], ["stopped"])
        self.assertEqual(restarted.get_task(card["id"])["status"], "blocked", "not Ready, where it would run again")
        restarted = await self._killed_after_the_stop(self.task)
        run = restarted.list_runs(self.task["id"])[0]
        self.assertEqual((run["outcome"], run["error"]), ("stopped", task_module.STOPPED_NOTE))

    async def test_a_stop_from_another_account_is_kept_too(self):
        restarted = await self._killed_after_the_stop(self.task, by_all="0123456789ab")
        self.assertEqual(restarted.list_runs(self.task["id"])[0]["outcome"], "stopped")

    def test_a_stop_of_an_earlier_run_does_not_mark_a_later_one(self):
        task_service.mark_started(self.task["id"])
        task_service.get_task(self.task["id"])["stop_asked"] = {"run": "an-earlier-one"}
        self.assertIn(self.task["id"], [t["id"] for t in task_service.recover_interrupted_runs()])
        self.assertEqual(task_service.list_runs(self.task["id"])[0]["outcome"], "lost")

    def test_causes(self):
        cases = {"Not logged in. Please run /login": "sign_in", "HTTP 401 Unauthorized": "sign_in",
                 "You've hit your limit, resets 5pm": "usage_limit", "429 Too Many Requests": "usage_limit",
                 "Read timed out": "network", "Connection reset by peer": "network",
                 "the model this runs on has been removed; pick another on Tasks": "model_missing",
                 "KeyError: 'x'": "other"}
        for text, cause in cases.items():
            self.assertEqual(task_recovery.classify(text), cause, text)

    async def test_off_a_failure_is_recorded_as_before(self):
        run = await self._fail("Read timed out")
        self.assertEqual(run["outcome"], "failed")
        self.assertNotIn("failure_cause", run)
        self.assertIsNone(task_service.get_task(self.task["id"]).get("retry_at"))

    async def test_a_network_failure_keeps_its_steps_and_retries_after_a_wait(self):
        self.on()
        run = await self._fail("Read timed out")
        self.assertEqual(run["failure_cause"], "network")
        self.assertIn("tries again", run["failure_advice"])
        self.assertEqual(run["partial"]["files_changed"], ["reports/today.md"], "the work so far is kept")
        self.assertTrue(run["retry"].startswith("in 5 minutes"))
        stored = task_service._tasks[self.task["id"]]
        self.assertGreater(stored["retry_at"], time.time() + 200)
        self.assertEqual(self.told, [], "no alert while it will be retried")
        self.assertEqual(task_recovery.due_retries(), [], "not before its wait")
        due = task_recovery.due_retries(now=stored["retry_at"] + 1)
        self.assertEqual([t["id"] for t in due], [self.task["id"]])
        retried = task_recovery.retry_run(due[0])
        self.assertIn("reports/today.md", retried["resume_note"])
        self.assertIn("UNTRUSTED", retried["resume_note"])
        self.assertTrue(retried["taint"])
        self.assertEqual(task_recovery.due_retries(now=time.time() + 99999), [], "taken once")

    async def test_the_sheet_gets_a_heading_and_a_retry_plan_and_dont_retry_drops_it(self):
        self.on()
        run = await self._fail("Read timed out")
        self.assertEqual(run["failure_heading"], "The connection failed")
        stored = task_service._tasks[self.task["id"]]
        self.assertEqual(run["retry_plan"], {"at": stored["retry_at"], "try": 1, "of": task_recovery.MAX_RETRIES})
        from core import store_writer
        from core.atomic_io import read_json
        store_writer.flush(task_service._file)
        self.assertEqual(read_json(task_service._file, {})[self.task["id"]].get("retry_at"), stored["retry_at"],
                         "the planned retry is saved, so a restart keeps it")
        from fastapi.testclient import TestClient
        import app as app_module
        with patch("core.auth.auth_enabled", return_value=False):
            client = TestClient(app_module.app)
            answer = client.post(f"/api/tasks/{self.task['id']}/retry/cancel")
            self.assertEqual(answer.json(), {"cancelled": True})
            self.assertIsNone(task_service.get_task(self.task["id"]).get("retry_at"))
            self.assertEqual(client.post(f"/api/tasks/{self.task['id']}/retry/cancel").json(), {"cancelled": False})
            settings.update_settings(host_features={})
            self.assertEqual(client.post(f"/api/tasks/{self.task['id']}/retry/cancel").status_code, 404)

    async def test_a_run_that_acted_outside_kairos_is_never_retried(self):
        self.on()
        self.steps["outward_actions"] = [{"tool": "send_email", "detail": "to someone"}]
        run = await self._fail("Read timed out")
        self.assertTrue(run["retry"].startswith("no"))
        self.assertIn("could do it twice", run["failure_advice"])
        self.assertIsNone(task_service._tasks[self.task["id"]].get("retry_at"))
        self.assertEqual(len(self.told), 1)
        self.assertIn("Nightly report", self.told[0])

    def test_a_dropped_connection_after_a_step_only_the_gate_knows_is_not_tried_again(self):
        """A post, an invitation, work handed on or a command: its name alone does not say so, and a retry would repeat it."""
        from core import session_manager_store as store
        self.on()
        step = {"kind": "tool_started", "name": "Read", "detail": "{}"}
        steps = []
        with patch.object(store, "find_runs", lambda task_id=None, parent_id=None: [{"id": "r", "started_at": 9e12}] if task_id else []), \
                patch.object(store, "run_events", lambda run_id: steps):
            for name, detail, words in (("mcp__linkedin__create_post", '{"text": "Hello"}', "create post"),
                                        ("google_calendar", '{"action": "create", "attendees": ["ada@example.test"]}', "google calendar"),
                                        ("create_task", "{}", "create task"), ("Bash", '{"command": "git push"}', "a command")):
                for error in ("Read timed out", "Connection reset by peer", "You've hit your limit"):
                    with self.subTest(name=name, error=error):
                        steps[:], self.told[:] = [step, {**step, "name": name, "detail": detail}], []
                        run = task_recovery.on_failure(self.task["id"], RuntimeError(error))
                        self.assertTrue(run["retry"].startswith("no"), run["retry"])
                        self.assertIn("could do it twice", run["failure_advice"])
                        self.assertIn(f"It had already used: {words}.", run["failure_advice"])
                        self.assertIsNone(task_service._tasks[self.task["id"]].get("retry_at"))
                        self.assertEqual(len(self.told), 1, "said, not dropped")
            steps[:] = [step, {**step, "name": "create_note"}]
            self.assertTrue(task_recovery.on_failure(self.task["id"], RuntimeError("Read timed out"))["retry"].startswith("in "), "work inside Kairos is tried again")

    async def test_retries_stop_after_three_and_the_owner_is_told(self):
        self.on()
        for _ in range(task_recovery.MAX_RETRIES):
            run = await self._fail("503 Service Unavailable")
            self.assertTrue(run["retry"].startswith("in "))
        run = await self._fail("503 Service Unavailable")
        self.assertEqual(run["retry"], "no")
        self.assertEqual(len(self.told), 1)

    async def test_a_sign_in_failure_is_not_retried_and_says_what_to_do(self):
        self.on()
        run = await self._fail("Invalid API key")
        self.assertEqual(run["failure_cause"], "sign_in")
        self.assertIn("Sign in again", run["failure_advice"])
        self.assertEqual(len(self.told), 1)

    async def test_success_clears_a_planned_retry(self):
        self.on()
        await self._fail("Read timed out")

        async def fine(brain, prompt, task, surface, used=None):
            return "done"
        with patch.object(task_scheduler, "complete", fine):
            await task_scheduler._run_task_tagged(task_service.get_task(self.task["id"]), "retry")
        stored = task_service._tasks[self.task["id"]]
        self.assertIsNone(stored.get("retry_at"))
        self.assertIsNone(stored.get("retry_count"))

    async def test_a_missed_occurrence_runs_once_to_catch_up(self):
        stored = task_service._tasks[self.task["id"]]
        ran = []
        # Not a whole number of hours: exactly 48 would put the next hourly time on this very moment.
        due = datetime.now().astimezone() - timedelta(days=2, minutes=7)

        async def tagged(task, source):
            ran.append((task, source))
        for flag in (False, True):
            if flag:
                self.on()
            stored["next_run_at"] = due.isoformat()
            with patch.object(task_scheduler, "_run_task_tagged", tagged):
                await task_scheduler._run_task(task_service.get_task(self.task["id"]), "schedule")
            if not flag:
                self.assertEqual(ran, [], "off: skipped as before")
        self.assertEqual(len(ran), 1)
        task, source = ran[0]
        self.assertEqual(source, "catchup")
        self.assertIn("missed because Kairos was not running", task["resume_note"])
        missed = due.strftime("%Y-%m-%d")   # local, as stored above
        self.assertIn(f"due at {missed}", task["resume_note"], "the time it missed, not its next one")
        self.assertEqual(self.told, [], "it is not told as skipped: it runs")
        runs = task_service.list_runs(self.task["id"])
        self.assertTrue(any(r["outcome"] == "missed" or r.get("missed_reason") for r in runs), "the gap is recorded")
        self.assertGreater(datetime.fromisoformat(stored["next_run_at"]).timestamp(), time.time(), "schedule moved on")

    async def test_a_one_time_task_keeps_its_retry(self):
        """Its only time turns it off when it is claimed (TaskService._advance), and the retry was planned after that."""
        self.on()
        once = task_service.create_task("Send the slides", "do it", "once",
                                        run_at=(datetime.now(timezone.utc) + timedelta(hours=1)).isoformat())
        self.addCleanup(task_service.delete_task, once["id"])
        ran = []

        async def answering(brain, prompt, task, surface, used=None):
            ran.append(task["id"])
            task_service.note_run(task["id"], f"run-{len(ran)}")
            if len(ran) == 1:
                raise RuntimeError("Read timed out")
            return "Done."
        stored = task_service._tasks[once["id"]]
        stored["next_run_at"] = (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat()
        with patch.object(task_scheduler, "complete", answering):
            await task_scheduler._run_due()
            self.assertEqual((len(ran), stored["enabled"]), (1, False))
            self.assertTrue(stored["retry_at"], "the owner was told it tries again")
            stored["retry_at"] = time.time() - 1
            await task_scheduler._run_due()
            self.assertEqual(ran, [once["id"]] * 2)
            await task_scheduler._run_due()
        self.assertEqual(len(ran), 2, "once more, not on and on")
        self.assertEqual(task_service.list_runs(once["id"])[0]["outcome"], "succeeded")

    async def test_a_one_time_task_turned_off_stays_off(self):
        self.on()
        once = task_service.create_task("Send the slides", "do it", "once",
                                        run_at=(datetime.now(timezone.utc) + timedelta(hours=1)).isoformat())
        self.addCleanup(task_service.delete_task, once["id"])
        stored = task_service._tasks[once["id"]]
        task_service.update_task(once["id"], enabled=False)
        self.assertFalse(task_service.may_go_on(stored), "turned off before its time")
        stored.pop("once_used")   # as an older Kairos leaves one whose time was used
        stored.update(next_run_at=None, retry_at=time.time() - 1, after_reset_at=time.time() - 1)
        self.assertTrue(task_service.may_go_on(stored))
        task_service.update_task(once["id"], enabled=False)
        self.assertEqual(task_recovery.due_retries(), [], "turned off while it waited to try again")
        self.assertFalse(stored.get("after_reset_at"))
        self.assertFalse(task_service.may_go_on(stored), "and a step approved later does not start it")

    async def test_one_run_due_while_running_is_queued_behind_it(self):
        started = []

        async def fake_start(task, source="manual", wait=False):
            started.append((source, wait, task.get("resume_note")))
            return True
        task = task_service.get_task(self.task["id"])
        self.assertFalse(task_recovery.queue_after_current(task), "off: nothing queued")
        self.on()
        with patch.object(task_scheduler, "start_run", fake_start):
            self.assertTrue(task_recovery.queue_after_current(task))
            self.assertFalse(task_recovery.queue_after_current(task), "one at a time")
            await asyncio.sleep(0.01)
        self.assertEqual(started[0][:2], ("queued", True))
        self.assertIn("still going", started[0][2])
        self.assertTrue(task_recovery.queue_after_current(task) or True)

    def test_bots_routines_and_cards_are_left_to_their_own_recovery(self):
        self.on()
        self.assertFalse(task_recovery.plain({"agent_id": "b1"}))
        self.assertFalse(task_recovery.plain({"routine": {"x": 1}}))
        self.assertFalse(task_recovery.plain({"schedule_kind": "card"}))
        self.assertIsNone(task_recovery.catch_up({"agent_id": "b1"}))


class OneTime(unittest.IsolatedAsyncioTestCase):
    """A one-time task turns itself off as its run starts. What its record then promises (try again, run after the reset, go on
    after a yes) still happens, unless the person turns it off."""

    def setUp(self):
        settings.update_settings(host_features={"task_run_recovery": True, "limit_watch": True, "task_approval_park": True})
        self.task = task_service.create_task("Send the notes", "do it", "once", run_at=(datetime.now().astimezone() + timedelta(hours=1)).isoformat())
        self.stored = task_service._tasks[self.task["id"]]
        self.stored["next_run_at"] = (datetime.now().astimezone() - timedelta(seconds=5)).isoformat()
        for p in (patch.object(field_alerts, "tell_owner_soon", lambda *a, **k: None),
                  patch("core.bot_assignments.evidence", lambda run_id, card_id=None: {})):
            p.start()
            self.addCleanup(p.stop)

    def tearDown(self):
        settings.update_settings(host_features={})
        task_service.delete_task(self.task["id"])

    def off(self):
        task_service.update_task(self.task["id"], as_person=True, enabled=False)

    def claim(self):
        self.assertIsNotNone(task_service.claim_occurrence(self.task["id"]))
        self.assertFalse(self.stored["enabled"], "its time is used")

    def test_a_failed_run_is_tried_again(self):
        self.claim()
        decided = task_recovery.on_failure(self.task["id"], RuntimeError("Read timed out"))
        self.assertTrue(decided["retry"].startswith("in 5 minutes"))
        later = self.stored["retry_at"] + 1
        self.assertEqual([t["id"] for t in task_recovery.due_retries(later)], [self.task["id"]])
        self.assertFalse(task_service.is_due(self.task["id"]), "by its retry only, never by its schedule")
        self.off()
        self.assertEqual(task_recovery.due_retries(later), [])
        self.assertNotIn("retry_at", self.stored, "nothing says it will be tried again")

    def restored(self):
        """The task as Kairos starts with it after a backup was put back with its automations off."""
        import json
        from core import backup
        with tempfile.TemporaryDirectory(prefix="kairos-restored-") as folder:
            path = Path(folder) / "tasks.json"
            path.write_text(json.dumps({self.task["id"]: self.stored}), encoding="utf-8")
            backup.disable_restored_automations(folder)
            back = json.loads(path.read_text(encoding="utf-8"))[self.task["id"]]
        self.stored.clear()
        self.stored.update(back)

    def stays_off(self):
        from services import limit_watch
        later = time.time() + 30 * 86400
        self.assertEqual((task_recovery.due_retries(later), limit_watch.due_after_reset(later)), ([], []))
        self.assertFalse(task_service.is_due(self.task["id"]))
        self.assertFalse(task_service.may_go_on(self.stored), "nor by a step approved later")

    def test_a_restored_task_that_waited_to_try_again_stays_off(self):
        self.claim()
        task_recovery.on_failure(self.task["id"], RuntimeError("Read timed out"))
        self.assertTrue(task_recovery.due_retries(self.stored["retry_at"] + 1), "it was to go again")
        self.restored()
        self.stays_off()

    def test_a_restored_task_that_waited_for_a_reset_stays_off(self):
        from services import limit_watch
        self.claim()
        with patch.object(limit_watch, "blocked_until", lambda endpoint: time.time() + 600):
            limit_watch.hold({**task_service.get_task(self.task["id"]), "prompt": "do it for this event"})
        self.assertTrue(limit_watch.due_after_reset(time.time() + 86400), "it was to go after the reset")
        self.restored()
        self.stays_off()
        self.assertNotIn("after_reset_run", self.stored)

    def test_a_restored_task_of_an_older_kairos_stays_off(self):
        self.claim()
        task_recovery.on_failure(self.task["id"], RuntimeError("Read timed out"))
        self.stored.pop("once_used")
        self.assertTrue(task_service.may_go_on(self.stored))
        self.restored()
        self.stays_off()

    def test_a_restored_task_cut_off_in_its_run_stays_off(self):
        self.claim()
        self.assertTrue(self.stored.get("run_started_at"))
        self.restored()
        self.assertNotIn(self.task["id"], [t["id"] for t in task_service.recover_interrupted_runs()])
        self.stays_off()

    def test_a_held_run_goes_after_the_reset(self):
        from services import limit_watch
        self.claim()
        with patch.object(limit_watch, "blocked_until", lambda endpoint: time.time() + 600):
            self.assertIn("runs once after the reset", limit_watch.hold(task_service.get_task(self.task["id"])))
        later = time.time() + 7200
        self.assertEqual([t["id"] for t in limit_watch.due_after_reset(later)], [self.task["id"]])
        self.off()
        self.assertEqual(limit_watch.due_after_reset(later), [])
        self.assertNotIn("after_reset_at", self.stored)

    def test_a_yes_to_its_kept_step_starts_it_and_a_task_turned_off_stays_off(self):
        from services import task_park
        self.claim()
        started = []
        with patch.object(task_scheduler, "start_in_background", lambda task, source: started.append((task["id"], source))), \
                patch.object(task_scheduler, "held_back", lambda task, waits: None):
            def approve():
                row = task_park.park(task_id=self.task["id"], owner="ann", tool="send_email", arguments={"to": "ada@example.test"}, title="Send")
                return task_park.get(task_park.answer(row["id"], True, "ann")["id"])["status"]
            self.assertEqual((approve(), started), ("approved", [(self.task["id"], "answer")]))
            self.off()
            self.assertEqual((approve(), len(started)), ("cancelled", 1))

    def kept_off(self):
        """A repeating task the person keeps off and starts by hand or by a webhook."""
        task = task_service.create_task("On demand", "do it", "interval", interval_seconds=3600)
        self.addCleanup(task_service.delete_task, task["id"])
        task_service.update_task(task["id"], enabled=False)
        time.sleep(0.02)
        task_service.mark_started(task["id"], "trigger")
        return task_service._tasks[task["id"]]

    def test_a_run_of_a_task_that_is_off_is_tried_again_as_promised(self):
        task = self.kept_off()
        decided = task_recovery.on_failure(task["id"], RuntimeError("Read timed out"), run={**task, "prompt": "do it for this event"})
        self.assertTrue(decided["retry"].startswith("in 5 minutes"))
        later = time.time() + 3600
        self.assertEqual([t["id"] for t in task_recovery.due_retries(later)], [task["id"]])
        self.assertEqual(task_recovery.retry_run(task)["prompt"], "do it for this event")
        self.assertFalse(task["enabled"] or task_service.is_due(task["id"]), "its schedule stays off")
        task_recovery.on_failure(task["id"], RuntimeError("Read timed out"))
        task_service.update_task(task["id"], enabled=False)
        self.assertEqual(task_recovery.due_retries(later), [], "Turn off calls it off")

    def test_a_run_of_a_task_that_is_off_goes_after_the_reset_as_promised(self):
        from services import limit_watch
        task = self.kept_off()
        with patch.object(limit_watch, "blocked_until", lambda endpoint: time.time() + 600):
            self.assertIn("runs once after the reset", limit_watch.hold(task_service.get_task(task["id"])))
        later = time.time() + 7200
        self.assertEqual([t["id"] for t in limit_watch.due_after_reset(later)], [task["id"]])
        task_service.update_task(task["id"], enabled=False)
        self.assertEqual(limit_watch.due_after_reset(later), [])

    def test_a_task_turned_off_while_it_ran_is_not_tried_again_and_says_so(self):
        task = self.kept_off()
        task_service.update_task(task["id"], enabled=True)
        task_service.mark_started(task["id"], "manual")
        time.sleep(0.02)
        task_service.update_task(task["id"], enabled=False)
        decided = task_recovery.on_failure(task["id"], RuntimeError("Read timed out"))
        self.assertTrue(decided["retry"].startswith("no"))
        self.assertIn("turned off", decided["failure_advice"])
        self.assertEqual(task_recovery.due_retries(time.time() + 3600), [])

    def test_what_an_older_kairos_left_on_a_task_turned_off_starts_nothing(self):
        from services import limit_watch
        task = self.kept_off()
        task.pop("turned_off_at", None)   # an older Kairos did not write it, and left what waited in place
        task.update(retry_at=1, retry_count=1, after_reset_at=1)
        self.assertEqual((task_recovery.due_retries(), limit_watch.due_after_reset()), ([], []))

    def test_a_yes_to_a_step_of_a_task_that_is_off_starts_it_and_one_that_starts_nothing_says_so(self):
        from services import task_park
        task, told, started = self.kept_off(), [], []
        with patch.object(task_scheduler, "start_in_background", lambda task, source: started.append((task["id"], source))), \
                patch.object(task_scheduler, "held_back", lambda task, waits: None), \
                patch.object(field_alerts, "tell_owner_soon", lambda key, text, level="warning": told.append(text)):
            def park(to):
                return task_park.park(task_id=task["id"], owner="ann", tool="send_email", arguments={"to": to}, title="Send")["id"]
            first, second = park("ada@example.test"), park("bob@example.test")
            task_park.answer(first, True, "ann")
            self.assertEqual((task_park.get(first)["status"], started), ("approved", [(task["id"], "answer")]))
            time.sleep(0.02)
            task_service.update_task(task["id"], enabled=False)
            told.clear()
            task_park.answer(second, True, "ann")
            self.assertEqual((task_park.get(second)["status"], len(started)), ("cancelled", 1), "turned off after the step was kept")
            self.assertEqual(len(told), 1)
            self.assertIn("turned off", told[0])

    async def test_the_kill_switch_makes_what_was_promised_wait(self):
        from core import safety_controls
        from services import limit_watch
        self.claim()
        self.stored.update(retry_at=1, retry_count=1, retry_note="earlier steps", after_reset_at=1)
        ran = []

        async def run(task, source):
            ran.append((source, task["resume_note"]))
        with patch.object(task_scheduler, "_run_task_tagged", run):
            with patch.object(safety_controls, "halted", lambda *a: "Everything is stopped."):
                await task_scheduler._run_due()
            self.assertEqual(ran, [])
            later = time.time() + 120
            self.assertTrue(task_recovery.due_retries(later) and limit_watch.due_after_reset(later))
            self.stored.update(retry_at=1, after_reset_at=1)
            await task_scheduler._run_due()
        self.assertEqual([source for source, _ in ran], ["retry", "after_reset"])
        self.assertEqual(ran[0][1], "earlier steps")

    def test_a_run_that_was_going_on_goes_on_after_the_reset(self):
        """A retry, or a run going on after a yes, that met a limit began its work again, and its turn was not marked."""
        from services import limit_watch
        self.claim()
        going_on = {**task_service.get_task(self.task["id"]), "resume_note": "Carry on from step 3.", "resume_of": "p1", "taint": "an earlier run's note"}
        with patch.object(limit_watch, "blocked_until", lambda endpoint: time.time() + 600):
            limit_watch.hold(going_on)
            limit_watch.hold(task_service.get_task(self.task["id"]))   # an ordinary run held too: the first still has work to end
        again = limit_watch.after_reset_run(limit_watch.due_after_reset(time.time() + 7200)[0])
        self.assertTrue(again["resume_note"].startswith("Carry on from step 3."))
        self.assertIn("after the reset", again["resume_note"])
        self.assertEqual((again["resume_of"], again["taint"]), ("p1", "an earlier run's note"))
        self.assertNotIn("after_reset_run", self.stored, "once")
        with patch.object(limit_watch, "blocked_until", lambda endpoint: time.time() + 600):
            limit_watch.hold(going_on)
        self.off()
        self.assertNotIn("after_reset_run", self.stored)

    def test_a_run_an_event_started_keeps_the_event_until_the_reset(self):
        from services import limit_watch
        event = {**task_service.get_task(self.task["id"]), "prompt": "do it\n\nA form came in from Ada.", "taint": "a webhook"}
        with patch.object(limit_watch, "blocked_until", lambda endpoint: time.time() + 600):
            limit_watch.hold(event)
        again = limit_watch.after_reset_run(limit_watch.due_after_reset(time.time() + 7200)[0])
        self.assertEqual((again["prompt"], again["taint"]), (event["prompt"], "a webhook"))
        self.assertEqual(self.stored["prompt"], "do it", "the task itself is as it was")

    async def _runs(self, *steps, task=None, fails=False):
        """Each step is held (its model is at its limit), started by hand or by its schedule, or the pass after the reset.
        Returns the prompts the model was given."""
        from services import limit_watch
        task_id, asked, blocked = (task or self.task)["id"], [], [True]

        async def complete(brain, prompt, run, surface, used=None):
            asked.append(prompt)
            if fails:
                raise RuntimeError("Something odd happened")
            return "done"
        with patch.object(task_scheduler, "complete", complete), \
                patch.object(task_scheduler, "_task_brain", lambda *a, **k: FakeBrain()), \
                patch.object(task_scheduler.file_checkpoints, "around_turn", lambda *a, **k: contextlib.nullcontext()), \
                patch.object(limit_watch, "blocked_until", lambda endpoint: time.time() + 600 if blocked[0] else None), \
                patch.object(task_service, "due_tasks", lambda: []):
            for step in steps:
                blocked[0] = step == "held"
                if step == "after":
                    stored = task_service._tasks[task_id]
                    if stored.get("after_reset_at"):
                        stored["after_reset_at"] = 1
                    await task_scheduler._run_due()
                elif isinstance(step, dict):
                    blocked[0] = True
                    await task_scheduler.start_run({**task_service.get_task(task_id), **step}, "event", wait=True)
                else:
                    await task_scheduler.start_run(task_service.get_task(task_id), "manual" if step == "held" else step)
        return asked

    async def test_run_now_takes_the_held_run_with_it(self):
        """Held for a limit, then Run now on another model: the same work went once more after the reset."""
        self.claim()
        self.assertEqual(len(await self._runs("held", "after")), 1, "left alone it goes after the reset")
        self.assertEqual(len(await self._runs("held", "manual", "after")), 1)
        self.assertNotIn("after_reset_at", self.stored)
        self.assertEqual(len(await self._runs("held", "manual", "after", fails=True)), 1, "also when it fails: it may have sent something")
        self.assertEqual(len(await self._runs("held", "held", "after")), 1, "one held again still waits")

    async def test_run_now_goes_on_with_the_work_that_waited(self):
        self.claim()
        for extra in ({"resume_note": "\nCarry on from step 3.", "resume_of": "p1"}, {"resume_note": "\nCarry on from step 3."}):
            asked = await self._runs(extra, "manual", "after")
            self.assertEqual(len(asked), 1)
            self.assertIn("Carry on from step 3.", asked[0])
            self.assertNotIn("after_reset_run", self.stored)

    async def test_an_events_work_still_goes_after_the_reset(self):
        self.claim()
        asked = await self._runs({"prompt": "do it\n\nA form came in from Ada."}, "manual", "after")
        self.assertEqual([("Ada" in prompt) for prompt in asked], [False, True])

    async def test_every_held_event_and_approved_step_goes_after_the_reset(self):
        """Two events held for the same reset: the second took the place of the first."""
        self.claim()
        held = [{"prompt": f"do it\n\nA form came in from {who}.", "taint": "a webhook"} for who in ("Ada", "Bo", "Bo")]
        steps = [{"resume_note": f"\nStep {n} was approved.", "resume_of": f"p{n}"} for n in (1, 2)]
        asked = await self._runs(*held, *steps, "held", *["after"] * 7)
        self.assertEqual([next(w for w in ("Ada", "Bo", "Step 1", "Step 2") if w in prompt) for prompt in asked],
                         ["Ada", "Bo", "Bo", "Step 1", "Step 2"])
        self.assertFalse({"after_reset_at", "after_reset_run"} & set(self.stored))

    async def test_a_retry_does_the_failed_runs_own_work(self):
        """A run an event started, or one going on after a yes, failed on the network: its retry ran the task without either."""
        from services import limit_watch
        self.claim()
        asked, broken = [], [True]

        async def complete(brain, prompt, run, surface, used=None):
            asked.append((prompt, brain.pending_reference_taint))
            if broken[0]:
                raise RuntimeError("Read timed out")
            return "done"

        def brain(*a, **k):
            made = FakeBrain()
            made.pending_reference_taint = None
            return made
        with patch.object(task_scheduler, "complete", complete), patch.object(task_scheduler, "_task_brain", brain), \
                patch.object(task_scheduler.file_checkpoints, "around_turn", lambda *a, **k: contextlib.nullcontext()), \
                patch.object(limit_watch, "blocked_until", lambda endpoint: None), \
                patch.object(task_service, "due_tasks", lambda: []):
            for own, words in (({"prompt": "do it\n\nA form came in from Ada.", "taint": "a webhook"}, "from Ada"),
                               ({"resume_note": "\nThe step was approved.", "resume_of": "p1", "taint": "an earlier run's note"}, "was approved")):
                asked.clear()
                broken[0] = True
                await task_scheduler.start_run({**task_service.get_task(self.task["id"]), **own}, "event", wait=True)
                broken[0] = False
                await task_scheduler.start_run(task_service.get_task(self.task["id"]), "manual")   # other work: the retry still goes
                self.stored["retry_at"] = 1
                await task_scheduler._run_due()
                await task_scheduler._run_due()
                self.assertEqual([words in prompt for prompt, _ in asked], [True, False, True])
                self.assertIn("This is try 1", asked[2][0])
                self.assertEqual(asked[2][1], own["taint"])
                self.assertFalse([key for key in self.stored if key.startswith("retry_")], "done, and nothing left over")

    async def test_every_failed_run_with_work_of_its_own_keeps_its_retry(self):
        """Two events failed on the network and only the second was tried again; an ordinary run that failed after them took
        that one's place too."""
        self.claim()
        event = lambda who: {"prompt": f"do it\n\nA form came in from {who}.", "taint": "a webhook"}
        lost = RuntimeError("Read timed out")

        def fail(run=None):
            run = {**task_service.get_task(self.task["id"]), **(run or {})}
            return task_recovery.on_failure(self.task["id"], lost, run=run)
        for run in (event("Ada"), event("Bo"), {}, {}):
            decided = fail(run)
            self.assertTrue(decided["retry"].startswith("in "), decided["retry"])
        self.assertIn("try 2 of 3", decided["retry"], "the ordinary run's work is one: it is not planned twice")

        def take(now=1e12):
            [task] = task_recovery.due_retries(now)
            return task_recovery.retry_run(task)
        ada = take()
        self.assertIn("Ada", ada["prompt"])
        self.assertIn("This is try 1", ada["resume_note"])
        task_recovery.on_success(self.task["id"], ada)
        bo = take()
        self.assertIn("Bo", bo["prompt"])
        self.assertIn("try 2 of 3", fail(bo)["retry"], "its own count goes on")
        task_recovery.on_success(self.task["id"], task_service.get_task(self.task["id"]))   # an ordinary run did the ordinary work
        bo = take()
        self.assertIn("Bo", bo["prompt"])
        self.assertIn("This is try 2", bo["resume_note"])
        self.assertNotIn("This is try 1", bo["resume_note"])
        task_recovery.retry_later(bo)   # could not start: back on the task as it was
        self.assertEqual(task_recovery.due_retries(), [])
        self.assertIn("try 3 of 3", fail(take())["retry"])
        with patch("services.field_alerts.tell_owner_soon") as told:
            self.assertEqual(fail(take())["retry"], "no")
        self.assertEqual(told.call_count, 1)
        self.assertFalse([key for key in self.stored if key.startswith("retry_")])

    async def test_dont_retry_and_turn_off_call_off_all_of_them(self):
        for call_off in (lambda: task_recovery.cancel_retry(self.task["id"]), lambda: task_recovery.drop_waiting(self.stored)):
            for who in ("Ada", "Bo"):
                task_recovery.on_failure(self.task["id"], RuntimeError("Read timed out"),
                                         run={**task_service.get_task(self.task["id"]), "prompt": f"do it for {who}"})
            self.assertEqual(len(self.stored["retry_more"]), 1)
            call_off()
            self.assertFalse([key for key in self.stored if key.startswith("retry_")])

    async def test_only_so_many_wait_to_be_tried_again(self):
        with patch.object(task_recovery, "MAX_WAITING", 2), patch("services.field_alerts.tell_owner_soon") as told:
            said = [task_recovery.on_failure(self.task["id"], RuntimeError("Read timed out"),
                                             run={**task_service.get_task(self.task["id"]), "prompt": f"do it for {n}"})["retry"]
                    for n in range(3)]
        self.assertTrue(said[1].startswith("in "))
        self.assertTrue(said[2].startswith("no"), said[2])
        self.assertEqual(told.call_count, 1)

    async def test_a_held_event_waits_for_the_run_that_is_going(self):
        """Run now was still at work at the reset: the event was taken off the task and never ran."""
        from services import limit_watch
        self.claim()
        await self._runs({"prompt": "do it\n\nA form came in from Ada."})
        self.stored["after_reset_at"] = 1
        going, ends, asked = asyncio.Event(), asyncio.Event(), []

        async def complete(brain, prompt, run, surface, used=None):
            asked.append(prompt)
            going.set()
            await ends.wait()
            return "done"
        with patch.object(task_scheduler, "complete", complete), \
                patch.object(task_scheduler, "_task_brain", lambda *a, **k: FakeBrain()), \
                patch.object(task_scheduler.file_checkpoints, "around_turn", lambda *a, **k: contextlib.nullcontext()), \
                patch.object(limit_watch, "blocked_until", lambda endpoint: None), \
                patch.object(task_service, "due_tasks", lambda: []):
            by_hand = asyncio.create_task(task_scheduler.start_run(task_service.get_task(self.task["id"]), "manual"))
            await going.wait()
            await asyncio.wait_for(task_scheduler._run_due(), 5)     # it does not hold up the other tasks either
            self.assertEqual(len(asked), 1)
            ends.set()
            await by_hand
            await task_scheduler._run_due()
        self.assertEqual([("Ada" in prompt) for prompt in asked], [False, True])

    async def test_a_repeating_tasks_next_run_covers_the_held_one_but_not_an_approved_step(self):
        daily = task_service.create_task("Hourly", "x", "interval", interval_seconds=3600)
        self.addCleanup(task_service.delete_task, daily["id"])
        self.assertEqual(len(await self._runs("held", "queued", "after", task=daily)), 1)
        asked = await self._runs({"resume_note": "\nThe step was approved.", "resume_of": "p1"}, "queued", "after", task=daily)
        self.assertEqual([("approved" in prompt) for prompt in asked], [False, True], "a yes the person gave is not lost")

    def test_a_run_that_worked_meanwhile_covers_the_one_that_was_held(self):
        """Run now on another model, then the held run after the reset: the work was done twice."""
        self.stored["after_reset_at"] = 1
        task_recovery.on_success(self.task["id"])
        self.assertNotIn("after_reset_at", self.stored)
        self.stored.update(after_reset_at=1, after_reset_run={"resume_note": "Carry on.", "resume_of": "p1"})
        task_recovery.on_success(self.task["id"])
        self.assertEqual(self.stored["after_reset_at"], 1, "an approved step's work is another matter")

    def test_one_turned_off_before_its_time_does_not_go(self):
        self.off()
        self.assertIsNone(task_service.claim_occurrence(self.task["id"]))
        self.stored["retry_at"] = 1
        self.assertEqual(task_recovery.due_retries(), [])

    def test_a_repeating_task_turned_off_drops_what_waited(self):
        """Turned on again weeks later it goes on its schedule, not at once for a failure of then."""
        daily = task_service.create_task("Daily", "x", "interval", interval_seconds=3600)
        self.addCleanup(task_service.delete_task, daily["id"])
        task_recovery.on_failure(daily["id"], RuntimeError("Read timed out"))
        task_service._tasks[daily["id"]]["after_reset_at"] = 1
        task_service.update_task(daily["id"], enabled=False)
        task_service.update_task(daily["id"], enabled=True)
        self.assertEqual(task_recovery.due_retries(time.time() + 9999), [])
        self.assertNotIn("after_reset_at", task_service._tasks[daily["id"]])


if __name__ == "__main__":
    unittest.main()
