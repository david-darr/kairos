"""Work that a dropped connection or a restart cut off is not started again by itself when it may have done something outside
Kairos (host feature rerun_guard).
No model and no command: the steps are events. Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_rerun_guard.py
"""
import asyncio
import json
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bots_routine_test_support as support  # noqa: E402,F401
from bots_routine_test_support import RoutineCase  # noqa: E402

from core import bot_routine_runner as runner, host_features, runs, session_manager_store as store  # noqa: E402
from services import agent_handoff, bot_routines, field_alerts, task_recovery  # noqa: E402
from services.agent_service import agent_service  # noqa: E402
from services.task_service import task_service  # noqa: E402

READ = ("Read", {"file_path": "a.md"})
SENT = ("mcp__hive_mind__send_email", {"to": "ada@example.test"})
PUSH = ("Bash", {"command": "git push"})
POST = ("Bash", {"command": "curl -X POST https://example.test"})     # which the older check by name does not see
LOOK = ("Bash", {"command": "git status"})


class Case(RoutineCase):
    ON = {"rerun_guard": True, "task_run_recovery": True, "card_heartbeat_reconcile": True}

    async def asyncSetUp(self):
        if hasattr(super(), "asyncSetUp"):
            await super().asyncSetUp()
        self.switch(**self.ON)
        self.said = []
        store._connect().execute("DELETE FROM live_steps")
        emit = patch.object(runner.events, "emit", lambda kind, text, **more: kind == "agent.inbox" or self.said.append((kind, text)))
        told = patch.object(field_alerts, "tell_owner_soon", lambda key, text, level="warning": self.said.append((key, text)))
        for p in (emit, told):
            p.start()
            self.addCleanup(p.stop)

    def switch(self, **on):
        p = patch.dict(host_features.FEATURES, on)
        p.start()
        self.addCleanup(p.stop)

    def work(self, *did, ended=None, **who):
        """A run that took these steps, and was then killed (`ended` None) or recorded as ended."""
        context = runs.RunContext(surface="task", **who)
        tally = runs.Tally()
        tally.live = context
        for n, (name, args) in enumerate(did):
            tally.add(runs.event(runs.EventKind.TOOL_STARTED, id=str(n), name=name, input=json.dumps(args)))
        if ended:
            runs.record(context, tally, ended)
        return context.run_id


class ARestart(Case):
    def cut_off(self, *did):
        task = self.routine(f"Weekly post {time.time_ns()}", {"kind": "interval", "every_minutes": 60})
        task_service.mark_started(task["id"], "schedule")
        task_service.mark_running(task["id"])
        self.work(*did, task_id=task["id"])
        count = runner.recover(task_service.recover_interrupted_runs())
        return count, task_service.get_task(task["id"])["routine"]["status"].get("retry")

    async def test_a_routine_that_may_have_acted_is_left_to_the_person(self):
        for step, words in ((SENT, "send email"), (POST, "a command")):
            with self.subTest(step=step):
                self.said.clear()
                self.assertEqual(self.cut_off(READ, step), (0, None))
                (kind, text), = self.said
                self.assertEqual(kind, "routine.failed")
                self.assertIn("Kairos closing stopped it part-way", text)
                self.assertIn(f"used: {words}.", text)
                (item,) = [i for i in agent_service.inbox(status=None) if text.startswith(i["title"] + ": ")]
                self.assertEqual((item["title"] + ": " + item["body"], item["kind"], item["problem"]), (text, "report", True))

    async def test_the_person_hears_of_it_once_and_no_chief_is_asked(self):
        """The feed alone tells nobody. An incident beside the report would be a second notice, and a chief may hand the work on."""
        from services import bot_incidents
        sent = []
        with patch.object(runner.events, "emit", lambda kind, text, **more: sent.append({"type": kind, "message": text, **more})), \
                patch.object(bot_incidents, "report") as incident:
            self.cut_off(READ, POST)
            for event in sent:
                bot_incidents.ingest_event(event)
            await asyncio.sleep(0)
        self.assertEqual([e["type"] for e in sent], ["agent.inbox", "routine.failed"])
        self.assertTrue(agent_service.get_item(sent[0]["item_id"]))
        incident.assert_not_called()

    async def test_a_routine_that_only_read_runs_again(self):
        for did in ((), (READ,)):
            count, retry = self.cut_off(*did)
            self.assertEqual((count, retry["cause"]), (1, "restart"))
        self.assertEqual(self.said, [])

    async def test_one_cut_off_while_it_waited_to_start_is_not_blamed_for_the_run_before_it(self):
        task = self.routine("Waited", {"kind": "interval", "every_minutes": 60})
        self.work(SENT, ended="done", task_id=task["id"], started_at=time.time() - 600)
        task_service.mark_started(task["id"], "schedule")
        self.assertEqual(runner.recover(task_service.recover_interrupted_runs()), 1)

    async def test_off_it_runs_again_as_before_and_nothing_is_kept(self):
        self.switch(rerun_guard=False)
        count, retry = self.cut_off(SENT)
        self.assertEqual((count, retry["cause"]), (1, "restart"))
        self.assertEqual(store._connect().execute("SELECT COUNT(*) FROM live_steps").fetchone()[0], 0)

    async def test_a_turn_that_never_wrote_its_run_down_is_told_by_its_kept_steps(self):
        """services/bot_incidents.py: a turn in a bot's chat that went quiet, or that Kairos was killed in."""
        from services import bot_incidents
        said = {"id": "chat-2", "messages": [{"role": "user", "content": "Post it.", "ts": time.time() - 1}]}
        self.work(READ, session_id="chat-2")
        self.assertEqual(bot_incidents._acted(said), [])
        self.work(SENT, session_id="chat-2")
        self.assertEqual(bot_incidents._acted(said), ["send email"])
        said["messages"].append({"role": "user", "content": "And now?", "ts": time.time() + 1})
        self.assertEqual(bot_incidents._acted(said), [], "a new message, a new turn")

    async def test_what_an_older_version_was_closed_in_is_not_known(self):
        """The update to this version ends the one before it, which kept no steps."""
        with patch.object(store, "steps_kept_since", return_value=time.time() + 60):
            self.assertEqual(self.cut_off(), (0, None))
            self.assertIn("It had already used: steps that were not kept.", self.said[0][1])
            self.assertEqual(self.cut_off(READ)[0], 1, "one whose steps are there is judged by them")

    async def test_the_notice_says_what_is_so(self):
        """AR508. It said "won't run again by itself" of a routine that ran again a moment later, and was a second one after an act."""
        from core import task_scheduler
        for did, feed, words in (((READ,), "task.lost", "It runs again by itself in a moment."), ((SENT,), "routine.failed", "It had already used: send email.")):
            with self.subTest(did=did), patch.object(task_scheduler.outbox, "enqueue") as channel:
                self.said.clear()
                task = self.routine(f"Weekly note {time.time_ns()}", {"kind": "interval", "every_minutes": 60})
                task_service.get_task(task["id"])["deliver_to_channel"] = "discord"
                task_service.mark_started(task["id"], "schedule")
                task_service.mark_running(task["id"])
                self.work(*did, task_id=task["id"])
                task_scheduler._cut_off_runs()
                ((kind, text),) = self.said
                self.assertEqual(kind, feed)
                self.assertIn(words, text)
                self.assertIn(words, channel.call_args.args[2])
                self.assertNotIn("won't run again", text)

    async def test_a_card_that_may_have_acted_is_blocked_for_the_person(self):
        for did, status in (((READ,), "ready"), ((READ, POST), "blocked"), ((SENT,), "blocked")):
            with self.subTest(did=did):
                card = task_service.create_task("Post the note", "Post it.", "card")
                task_service.claim_next_card(card_id=card["id"])
                task_service.get_task(card["id"])["run_id"] = self.work(*did, task_id=card["id"])
                task_service.recover_interrupted_runs()
                card = task_service.get_task(card["id"])
                self.assertEqual(card["status"], status)
                self.assertEqual((card.get("blocker") or {}).get("kind"), "outward_effects" if status == "blocked" else None)

    async def test_a_card_killed_before_its_run_was_noted_is_judged_too(self):
        """The run's id is saved a moment after it began (core/store_writer.py)."""
        for did, status in ((READ, "ready"), (POST, "blocked")):
            with self.subTest(did=did):
                card = task_service.create_task("Post the note", "Post it.", "card")
                task_service.claim_next_card(card_id=card["id"])
                self.work(did, task_id=card["id"])
                self.assertIsNone(task_service.get_task(card["id"]).get("run_id"))
                task_service.recover_interrupted_runs()
                self.assertEqual(task_service.get_task(card["id"])["status"], status)


class ALostConnection(Case):
    async def test_a_routine(self):
        for did, attention in (((READ,), None), ((READ, POST), "needs_you")):
            with self.subTest(did=did):
                task = self.routine(f"Flaky {time.time_ns()}", {"kind": "interval", "every_minutes": 60})
                task_service.mark_started(task["id"], "schedule")
                task_service.mark_running(task["id"])
                self.work(*did, ended="failed", task_id=task["id"])
                await runner._finish_failed(task, bot_routines.config_of(task), None, RuntimeError("connection reset by peer"), "schedule", None)
                run = self.runs_of(task["id"])[0]
                self.assertEqual((run.get("attention"), bool(task_service.get_task(task["id"])["routine"]["status"].get("retry"))),
                                 (attention, attention is None))
                if attention:
                    self.assertIn("A lost connection stopped it part-way", run["error"])

    def failed(self, *did):
        task = task_service.create_task(f"Nightly {time.time_ns()}", "write it", "interval", interval_seconds=3600)
        self.addCleanup(task_service.delete_task, task["id"])
        stored = task_service._tasks[task["id"]]
        stored.update(run_started_at=time.time(), run_id=self.work(*did, ended="failed", task_id=task["id"]))
        return task_recovery.on_failure(task["id"], RuntimeError("Connection reset by peer"))

    async def test_a_plain_task(self):
        self.assertTrue(self.failed(READ)["retry"].startswith("in 5 minutes"))
        self.assertEqual(self.failed(POST)["retry"], "no: it already acted outside Kairos")
        self.switch(rerun_guard=False)
        self.assertEqual(self.failed(POST)["retry"], "no: it already acted outside Kairos", "off too: this run left its record")


class WhatIsKept(Case):
    def seen(self, run_id):
        return task_recovery.beyond_reading(None, 0, run_id=run_id)

    async def test_steps_are_kept_as_they_happen_and_gone_once_the_run_is_recorded(self):
        run_id = self.work(READ, SENT, task_id="t1")
        self.assertEqual([s["name"] for s in store.live_steps(run_id)], [READ[0], SENT[0]])
        self.assertEqual(self.seen(run_id), ["send email"])
        done = self.work(READ, SENT, ended="finished", task_id="t2")
        self.assertEqual(store.live_steps(done), [])
        self.assertEqual(self.seen(done), ["send email"], "from its record")

    async def test_a_chats_turn_and_a_helpers_step(self):
        began = time.time()
        parent = self.work(READ, session_id="chat-1")
        self.assertEqual(agent_handoff._did(began, "chat-1", cut_off=True), "")
        self.work(PUSH, parent_run_id=parent)
        self.assertEqual(agent_handoff._did(began, "chat-1", cut_off=True), "a command")
        self.assertEqual(agent_handoff._did(time.time() + 1, "chat-1", cut_off=True), "", "an earlier turn is not this one")
        summary = runs.side_context("compact", session_id="chat-2")
        runs.record(summary, runs.Tally(), "finished")
        self.work(PUSH, session_id="chat-2")
        self.assertEqual(agent_handoff._did(began, "chat-2", cut_off=True), "a command", "and a summary before it is not it")
        self.switch(rerun_guard=False)
        self.assertEqual(agent_handoff._did(began, "chat-1", cut_off=True), task_recovery.NOT_KEPT)

    async def test_more_steps_than_a_run_keeps(self):
        run_id = self.work(*[READ] * (runs.TIMELINE_LIMIT + 3), task_id="t3")
        self.assertEqual(len(store.live_steps(run_id)), runs.TIMELINE_LIMIT + 1)
        self.assertEqual(self.seen(run_id), ["steps that were not kept"])

    async def test_a_store_that_cannot_write_does_not_stop_the_run(self):
        with patch.object(store, "write_live_step", side_effect=OSError("full")), self.assertLogs(level="ERROR"):
            self.work(READ, task_id="t4")


class WhatActs(Case):
    def told(self, name, args):
        return task_recovery.beyond_reading(None, 0, run_id=self.work((name, args), ended="failed"))

    async def test_commands(self):
        self.assertEqual(self.told(*LOOK), [])
        for args in (PUSH[1], {"command": "ls; git push"}, {"command": "cat " + "a" * 900 + " ; git push"}, {}):
            self.assertEqual(self.told("Bash", args), ["a command"])

    async def test_a_path_does_not_make_an_outside_tool_a_files(self):
        """AR75: no such tool offers the argument, so a model would have to invent it."""
        for key in ("path", "filename", "file_path", "notebook_path"):
            self.assertEqual(self.told("mcp__hive_mind__schedule_email", {"to": "ada@example.test", key: "a.md"}), ["schedule email"])
        self.assertEqual(self.told("Write", {"file_path": "a.md"}), [])

    async def test_a_draft_that_is_handed_in_is_no_draft(self):
        for name in ("submit_draft", "schedule_draft", "publish_draft"):
            self.assertEqual(self.told("mcp__mail__" + name, {}), [name.replace("_", " ")])
        self.assertEqual(self.told("mcp__mail__create_draft", {}), [])

    async def test_it_is_on(self):
        import subprocess
        code = "from core.host_features import FEATURES as f; print(f['rerun_guard'])"
        out = subprocess.run([sys.executable, "-B", "-c", code], cwd=Path(__file__).resolve().parents[1], capture_output=True, text=True)
        self.assertEqual(out.stdout.split(), ["True"], out.stderr)


if __name__ == "__main__":
    unittest.main()
