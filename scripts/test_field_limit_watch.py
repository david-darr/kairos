"""Sign-in expiry and usage limits for scheduled work: warn early, alert, re-run after the reset, never repeat work
(2.4.0, a user's field report; host feature limit_watch, services/limit_watch.py).

No provider, model or phone is reached: usage windows, sign-ins and the alert are fakes. Run:
python scripts/test_field_limit_watch.py
"""
import contextlib
import inspect
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-limits-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core import settings, task_scheduler  # noqa: E402
from services import field_alerts, limit_watch, task_recovery  # noqa: E402
from services.task_service import task_service  # noqa: E402
import claude_limit_support as claude_code  # noqa: E402
from feature_isolation import one_feature_at_a_time  # noqa: E402

one_feature_at_a_time()


def row(blocked=False, near=False, used=50, resets=None):
    resets = resets or time.time() + 3600
    return {"endpoint_id": "ep1", "name": "Claude", "blocked": blocked, "near_limit": near, "resets_at": resets,
            "windows": [{"name": "5-hour", "used_percent": used, "resets_at": resets, "near_limit": near,
                         "blocked": blocked}]}


class Limits(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.task = task_service.create_task("Morning brief", "write the brief", "interval", interval_seconds=3600)
        self.told, self.keys = [], set()
        self.rows = []
        self.blocked = None

        async def fake_tell(key, text, level="warning"):
            if key in self.keys:
                return None
            self.keys.add(key)
            self.told.append(text)
            return "sent"
        self.patches = [
            patch.object(field_alerts, "tell_owner", fake_tell),
            patch.object(task_scheduler, "task_endpoint_id", lambda task: "ep1"),
            patch.object(limit_watch, "windows", lambda: self.rows),
            patch.object(limit_watch, "blocked_until", lambda endpoint: self.blocked),
            patch.object(limit_watch, "sign_in_problem", lambda endpoint: None),
            # The whole checkout is not photographed for each run: file checkpoints have suites of their own.
            patch.object(task_scheduler.file_checkpoints, "around_turn", lambda *a, **k: contextlib.nullcontext()),
        ]
        for p in self.patches:
            p.start()
        limit_watch._last_sweep.clear()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        settings.update_settings(host_features={})
        task_service.delete_task(self.task["id"])

    def on(self, *more):
        settings.update_settings(host_features={"limit_watch": True, **{m: True for m in more}})

    async def test_off_nothing_is_told_or_held(self):
        self.rows = [row(blocked=True, near=True, used=100)]
        self.blocked = time.time() + 600
        self.assertEqual(await limit_watch.sweep(), [])
        self.assertIsNone(limit_watch.hold(task_service.get_task(self.task["id"])))
        self.assertFalse(limit_watch.sweep_due("acct"))

    async def test_warns_early_once_then_alerts_when_blocked(self):
        self.on()
        self.rows = [row(near=True, used=92)]
        await limit_watch.sweep()
        await limit_watch.sweep()
        self.assertEqual(len(self.told), 1, "once per window")
        self.assertIn("92%", self.told[0])
        self.assertIn("Morning brief", self.told[0])
        self.rows = [row(blocked=True, near=True, used=100)]
        await limit_watch.sweep()
        self.assertEqual(len(self.told), 2)
        self.assertIn("reached its usage limit", self.told[1])

    async def test_a_lost_sign_in_is_told(self):
        self.on()
        with patch.object(limit_watch, "sign_in_problem", lambda endpoint: "its sign-in has run out"):
            await limit_watch.sweep()
        self.assertEqual(len(self.told), 1)
        self.assertIn("sign in again", self.told[0])

    async def test_work_that_events_start_and_runs_still_to_come_are_warned_about(self):
        """A webhook or an app event starts its work by itself, and a task that is off can still have a run to come."""
        from core import bot_event_receipts
        from services.trigger_service import trigger_service
        self.on()
        self.rows = [row(near=True, used=96)]
        stored = task_service._tasks[self.task["id"]]
        stored["enabled"] = False
        hook = {"id": "h", "name": "New order", "created_at": 1, "enabled": True, "auto_run": True, "action": "card", "agent_id": None}
        form = {"id": "f", "name": "New form", "enabled": True, "auto_run": True, "agent_id": None}
        for made, waits, names in (({}, {}, []), ({"enabled": False}, {}, []), ({"auto_run": False}, {}, []), (None, {}, ["New order"]),
                                   ({}, {"after_reset_at": 1e12, "begun_off": True}, ["Morning brief"]),
                                   ({}, {"after_reset_at": 1e12}, []), (None, {"access_runs": [{}], "begun_off": True}, ["Morning brief", "New order"])):
            hooks = {} if made == {} else {"h": {**hook, **(made or {})}}
            for key in ("after_reset_at", "begun_off", "access_runs"):
                stored.pop(key, None)
            stored.update(waits)
            with self.subTest(made=made, waits=waits), patch.object(trigger_service.current(), "_triggers", hooks):
                self.assertEqual(limit_watch._scheduled_endpoints().get("ep1", []), names)
        with patch.object(type(bot_event_receipts.store()), "list_subscriptions", lambda *a, **k: [form, {**form, "enabled": False, "name": "Off"}]):
            await limit_watch.sweep()
        self.assertEqual(len(self.told), 1)
        self.assertIn("New form", self.told[0])
        self.assertNotIn("Off", self.told[0])

    async def test_a_store_that_cannot_be_read_leaves_the_other_warnings(self):
        import sqlite3
        from core import bot_event_receipts
        from services.trigger_service import trigger_service
        hook = {"id": "h", "name": "New order", "created_at": 1, "enabled": True, "auto_run": True, "action": "card", "agent_id": None}
        form = {"id": "f", "name": "New form", "enabled": True, "auto_run": True, "agent_id": None}

        def broken(*args, **kwargs):
            raise sqlite3.DatabaseError("database disk image is malformed")
        events, triggers = type(bot_event_receipts.store()), type(trigger_service.current())
        for name, hooks, forms, named in (("events", lambda *a: [hook], broken, ["Morning brief", "New order"]),
                                          ("events store itself", lambda *a: [hook], None, ["Morning brief", "New order"]),
                                          ("triggers", broken, lambda *a, **k: [form], ["Morning brief", "New form"]),
                                          ("both", broken, broken, ["Morning brief"])):
            with self.subTest(name):
                self.on()
                self.told.clear()
                self.keys.clear()
                self.rows = [row(near=True, used=96)]
                store = patch.object(events, "list_subscriptions", forms) if forms else patch.object(bot_event_receipts, "store", broken)
                with patch.object(triggers, "triggers", hooks), store, \
                        self.assertLogs("services.limit_watch", "ERROR") as logged:
                    await limit_watch.sweep()
                self.assertEqual(len(self.told), 1)
                for work in named:
                    self.assertIn(work, self.told[0])
                self.assertEqual(len(logged.records), 2 if name == "both" else 1)

    async def test_no_scheduled_work_no_alert(self):
        self.on()
        task_service._tasks[self.task["id"]]["enabled"] = False
        self.rows = [row(blocked=True, used=100)]
        self.assertEqual(await limit_watch.sweep(), [])

    def test_sweeps_are_spaced(self):
        self.on()
        self.assertTrue(limit_watch.sweep_due("acct", now=1000))
        self.assertFalse(limit_watch.sweep_due("acct", now=1000 + 60))
        self.assertTrue(limit_watch.sweep_due("acct", now=1000 + limit_watch.SWEEP_SECONDS + 1))

    async def test_a_blocked_run_is_held_and_runs_once_after_the_reset(self):
        self.on()
        self.blocked = time.time() + 1800
        ran = []

        async def fake_complete(brain, prompt, task, surface, used=None):
            ran.append(prompt)
            return "done"
        with patch.object(task_scheduler, "complete", fake_complete), \
                patch.object(task_scheduler, "_task_brain", lambda task, session_id=None: _Brain()):
            await task_scheduler._run_task_tagged(task_service.get_task(self.task["id"]), "manual")
            self.assertEqual(ran, [], "nothing started while blocked")
            run = task_service.list_runs(self.task["id"])[0]
            self.assertIn("Held", run["error"])
            stored = task_service._tasks[self.task["id"]]
            self.assertAlmostEqual(stored["after_reset_at"], self.blocked + limit_watch.AFTER_RESET, delta=1)
            self.assertEqual(limit_watch.due_after_reset(), [])
            stored.update(schedule_kind="once", enabled=False, next_run_at=None)   # a one-time task: its time was claimed
            due = limit_watch.due_after_reset(now=stored["after_reset_at"] + 1)
            self.assertEqual([t["id"] for t in due], [self.task["id"]])
            again = limit_watch.after_reset_run(due[0])
            self.assertEqual(limit_watch.due_after_reset(now=time.time() + 99999), [], "taken once")
            await task_scheduler._run_task_tagged(again, "after_reset")
        self.assertEqual(len(ran), 1, "the after-reset run is not held again")
        self.assertIn("after the reset", ran[0])

    def test_a_usage_limit_failure_retries_at_the_reset(self):
        self.on("task_run_recovery")
        reset = time.time() + 5 * 3600
        with patch.object(limit_watch, "reset_at", lambda endpoint: reset), \
                patch("core.bot_assignments.evidence", lambda run_id, card_id=None: {}):
            decided = task_recovery.on_failure(self.task["id"], "You've hit your limit")
        self.assertEqual(decided["failure_cause"], "usage_limit")
        stored = task_service._tasks[self.task["id"]]
        self.assertAlmostEqual(stored["retry_at"], reset + limit_watch.AFTER_RESET, delta=2)

    async def test_what_claude_code_calls_a_limit_and_what_not(self):
        """AR66: every end was the bare "unsuccessful turn", so a limit read as any other fault."""
        LIMIT, BUSY, OTHER = "usage limit reached", "too many requests", None
        ends = [("You've hit your session limit \u00b7 resets 3pm", 429, False, LIMIT),
                ("You\u2019ve hit your weekly limit", None, False, LIMIT),
                ("You've reached your Fable limit. Fable requires usage credits.", None, False, LIMIT),
                ("You've hit your org's monthly spend limit", 429, False, LIMIT),
                ("Claude AI usage limit reached|1798120000", None, False, LIMIT),
                ("You're out of usage credits", None, False, LIMIT),
                ("API Error: Request rejected (429)", 429, True, LIMIT),
                ("API Error: Request rejected (429) \u00b7 this may be a temporary capacity issue", 429, False, BUSY),
                ("API Error: Server is temporarily limiting requests (not your usage limit)", None, False, BUSY),
                ("", 429, False, BUSY), (None, 429, False, BUSY),
                ("API Error: 529 overloaded_error", 529, False, OTHER), ("API Error: 500 Internal server error", 500, True, OTHER),
                ("Reached maximum number of turns", None, False, OTHER), ("Credit balance is too low", 400, False, OTHER),
                ("Not logged in \u00b7 Please run /login", None, False, OTHER), ("The word limit of your essay was reached", None, False, OTHER),
                (None, None, True, OTHER)]
        from core import bot_routine_runner
        for text, status, rejected, words in ends:
            with self.subTest(text=text, status=status, rejected=rejected):
                with self.assertRaises(RuntimeError) as failed:
                    await claude_code.turn(text, status, rejected)
                self.assertEqual(str(failed.exception), "Claude Code reported an unsuccessful turn" + (f": {words}" if words else ""),
                                 "our own words, never the provider's")
                self.assertEqual(task_recovery.classify(failed.exception) == "usage_limit", words is not None)
                self.assertEqual(bot_routine_runner.classify_failure(failed.exception),
                                 {LIMIT: ("owner", "usage_limit"), BUSY: ("retry", "rate_limit"), OTHER: ("final", "failed")}[words])

    async def test_a_scheduled_task_that_meets_claudes_limit_mid_run_is_retried_at_the_reset(self):
        self.on("task_run_recovery")
        reset = time.time() + 5 * 3600
        with patch.object(limit_watch, "reset_at", lambda endpoint: reset), \
                patch.object(task_scheduler, "_task_brain", lambda task, session_id=None: claude_code.ClaudeCode()):
            await task_scheduler._run_task_tagged(task_service.get_task(self.task["id"]), "manual")
        run = task_service.list_runs(self.task["id"])[0]
        self.assertEqual((run["outcome"], run["failure_cause"]), ("failed", "usage_limit"))
        self.assertNotIn("session limit", str(run))
        self.assertAlmostEqual(task_service._tasks[self.task["id"]]["retry_at"], reset + limit_watch.AFTER_RESET, delta=2)

    async def test_a_task_that_posted_before_claudes_limit_is_not_retried(self):
        """Its name alone does not say that a post or a share went out; the approval gate's classes do."""
        self.on("task_run_recovery")
        for did, retried in (([("mcp__linkedin__create_post", {"text": "Hello"})], False),
                             ([("mcp__hive_mind__send_email", {"to": "ada@example.test"}), ("mcp__linkedin__create_post", {})], False),
                             ([("Read", {"file_path": "a.md"}), ("mcp__hive_mind__create_note", {"title": "t"})], True)):
            with self.subTest(did=did), patch.object(limit_watch, "reset_at", lambda endpoint: time.time() + 3600), \
                    patch.object(task_scheduler, "_task_brain", lambda task, session_id=None: claude_code.ClaudeCode(did=did)):
                await task_scheduler._run_task_tagged(task_service.get_task(self.task["id"]), "manual")
                self.assertEqual(bool(task_service._tasks[self.task["id"]].pop("retry_at", None)), retried)
                time.sleep(1.1)     # the runs of the pass before are not this one's

    def test_retries_and_held_runs_wake_the_lane_on_their_own(self):
        source = inspect.getsource(task_scheduler._tick_account)
        self.assertIn("recovery.due_retries()", source)
        self.assertIn("limit_watch.due_after_reset()", source)


class _Brain:
    session_id = None
    model = None

    async def connect(self):
        pass

    async def disconnect(self):
        pass


if __name__ == "__main__":
    unittest.main()
