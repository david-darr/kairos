"""Routines that work over several steps, resume after the person answers, and tell the incident feed when they
fail (Bots B3a, B3b and the routine half of B3c, 2026-11-17). A fake clock-free model scripted step by step.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_bots_routine_work.py
"""
import asyncio
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bots_routine_test_support as support  # noqa: E402,F401
from bots_routine_test_support import FakeBrain, RoutineCase  # noqa: E402

from core import bot_routine_runner as runner, events  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from services import bot_incidents, bot_routines  # noqa: E402
from services.agent_service import agent_service  # noqa: E402
from services.task_service import task_service  # noqa: E402


def step(text, status="continue", instruction="Do the next part.", detail="progress"):
    line = json.dumps({"status": status, "instruction": instruction, "detail": detail})
    return f"{text}\n<kairos-goal>{line}</kairos-goal>"


def reports(bot_id):
    return [i for i in agent_service.inbox(bot_id, status=None) if i["kind"] == "report"]


class MultiStep(RoutineCase):
    async def run_once(self, name="Stepper", **extra):
        task = self.routine(name, {"kind": "interval", "every_minutes": 60}, **extra)
        self.make_due(task["id"])
        await self.tick(task_id=task["id"])
        return task

    async def test_a_multi_step_routine_runs_more_than_one_step_and_posts_one_report(self):
        FakeBrain.script = [step("Found two leads."), step("Drafted both emails."),
                            step("Drafted both emails and filed them.", "completed", detail="all done")]
        task = await self.run_once()
        self.assertEqual(FakeBrain.started, 3, "one model call per step")
        self.assertIn("Do the next part.", FakeBrain.prompts[1], "the next step carries the bot's own instruction")
        self.assertEqual(len(self.runs_of(task["id"])), 1, "one run, however many steps")
        run = bot_routines.run_view(self.runs_of(task["id"])[0])
        self.assertEqual((run["status"], run["steps"]), ("completed", 3))
        posted = reports(self.bot["id"])
        self.assertEqual(len(posted), 1, "one report for the run, not one a step")
        self.assertEqual(posted[0]["body"], "Drafted both emails and filed them.")
        self.assertNotIn("kairos-goal", posted[0]["body"], "the control line is private")
        thread = session_manager.get_session(run["execution_thread_id"])
        said = [m["content"] for m in thread["messages"] if m["role"] == "assistant"]
        self.assertEqual(said[-1], "Drafted both emails and filed them.")
        self.assertEqual(len(said), 3, "the run's own conversation keeps every step once")

    async def test_the_same_step_three_times_stops_the_run_and_the_step_cap_holds(self):
        FakeBrain.script = [step("Trying.", instruction="Check again.") for _ in range(6)]
        task = await self.run_once("Repeater")
        self.assertEqual(FakeBrain.started, 3, "the repeat stop is the goal loop's own")
        self.assertIn("Blocked", reports(self.bot["id"])[0]["body"])
        self.assertEqual(bot_routines.run_view(self.runs_of(task["id"])[0])["status"], "completed")
        FakeBrain.reset()
        FakeBrain.script = [step(f"Part {n}.", instruction=f"Part {n + 1}.") for n in range(20)]
        await self.run_once("Long")
        from core import bot_routine_steps
        self.assertEqual(FakeBrain.started, bot_routine_steps.MAX_STEPS, "a routine has its own step cap")
        self.assertIn("Step limit reached", reports(self.bot["id"])[0]["body"])

    async def test_a_reply_with_no_control_line_is_just_the_final_reply(self):
        FakeBrain.script = ["Nothing special, here is the report."]
        await self.run_once("Plain")
        self.assertEqual(FakeBrain.started, 1)
        self.assertEqual(reports(self.bot["id"])[0]["body"], "Nothing special, here is the report.")

    async def test_nothing_new_still_posts_nothing(self):
        FakeBrain.script = [step("NOTHING NEW", "completed")]
        task = await self.run_once("Quiet")
        self.assertEqual(reports(self.bot["id"]), [])
        self.assertEqual(bot_routines.run_view(self.runs_of(task["id"])[0])["report_state"], "quiet")

    async def test_every_step_runs_inside_the_routines_trusted_context(self):
        FakeBrain.script = [step("One."), step("Two.", "completed")]
        await self.run_once("Confined", access="read-and-draft")
        self.assertEqual(len(FakeBrain.contexts), 2)
        for context in FakeBrain.contexts:
            self.assertIsNotNone(context)
            self.assertEqual((context["access"], context["unattended"]), ("read-and-draft", True))

    async def test_a_new_routine_is_multi_step_and_a_saved_one_stays_single_shot(self):
        fresh = self.routine("Fresh", {"kind": "interval", "every_minutes": 60})
        self.assertIs(bot_routines.config_of(fresh)["multi_step"], True)
        old = self.routine("Old", {"kind": "interval", "every_minutes": 60})
        del task_service.get_task(old["id"])["routine"]["multi_step"]   # as saved before this setting existed
        old = task_service.get_task(old["id"])
        self.assertIs(bot_routines.config_of(old)["multi_step"], False)
        self.assertIs(bot_routines.view(old)["multi_step"], False)
        off = self.routine("Off", {"kind": "interval", "every_minutes": 60}, multi_step=False)
        self.assertIs(bot_routines.config_of(off)["multi_step"], False, "the person can turn it off")

    async def test_an_existing_routine_stays_single_shot(self):
        task = self.routine("Old", {"kind": "interval", "every_minutes": 60})
        del task_service.get_task(task["id"])["routine"]["multi_step"]
        self.make_due(task["id"])
        FakeBrain.script = [step("Part one.")]   # a control line asking for more: a single call ignores it
        await self.tick(task_id=task["id"])
        self.assertEqual(FakeBrain.started, 1)
        self.assertNotIn("Work in steps", FakeBrain.prompts[0])
        self.assertNotIn("kairos-goal", FakeBrain.prompts[0])
        self.assertIsNone(bot_routines.run_view(self.runs_of(task["id"])[0])["steps"])

    async def test_the_whole_run_counts_once_against_the_daily_cap(self):
        agent_service.update(self.bot["id"], daily_run_cap=1)
        FakeBrain.script = [step("A."), step("B."), step("C.", "completed")]
        task = await self.run_once("Capped")
        self.assertEqual(FakeBrain.started, 3)
        self.assertEqual(agent_service._runs_today(self.bot["id"]), 1, "three steps are one run")
        self.assertFalse(agent_service.can_run(self.bot["id"])[0], "and that one run used the cap")
        agent_service.update(self.bot["id"], daily_run_cap=2)
        self.assertTrue(agent_service.can_run(self.bot["id"])[0], "so a cap of two still has a run left")
        self.assertEqual(len(self.runs_of(task["id"])), 1)

    async def test_a_failed_step_is_tried_once_more_and_a_second_failure_is_the_routines_failure(self):
        FakeBrain.script = [step("One."), RuntimeError("connection reset by peer"), "Recovered.\n" + step("", "completed")]
        task = await self.run_once("Flaky step")
        self.assertEqual(FakeBrain.started, 3, "the failed middle step was retried in place")
        self.assertEqual(bot_routines.run_view(self.runs_of(task["id"])[0])["status"], "completed")
        FakeBrain.reset()
        FakeBrain.script = [step("One."), RuntimeError("connection reset by peer"), RuntimeError("connection reset by peer")]
        task = await self.run_once("Broken step")
        latest = bot_routines.run_view(self.runs_of(task["id"])[0])
        self.assertEqual(latest["status"], "failed")
        self.assertEqual(task_service.get_task(task["id"])["routine"]["status"]["retry"]["cause"], "transient",
                         "the routine's own classes decide what happens next")


class Resume(RoutineCase):
    async def ask(self, name="Asker", **extra):
        FakeBrain.script = [step("Looked at the lists.\nNeeds input: which list should I use?", "needs-input", detail="Which list?")]
        task = self.routine(name, {"kind": "interval", "every_minutes": 60}, **extra)
        self.make_due(task["id"])
        await self.tick(task_id=task["id"])
        first = bot_routines.run_view(self.runs_of(task["id"])[0])
        item = next(i for i in reports(self.bot["id"]) if i.get("resume"))
        return task, first, item

    async def test_a_question_keeps_its_context_and_the_answer_resumes_the_same_thread(self):
        task, first, item = await self.ask()
        self.assertEqual((first["status"], first["attention"]), ("completed", "needs_you"))
        kept = task_service.get_task(task["id"])["routine"]["status"]["resume"]
        self.assertEqual(kept["session_id"], first["execution_thread_id"])
        self.assertIn("which list", kept["question"].lower())
        self.assertEqual(item["resume"]["task_id"], task["id"])
        FakeBrain.script = [step("Used the blue list. Done.", "completed")]
        before = len(FakeBrain.prompts)
        said = agent_service.answer_item(item["id"], "reply", "The blue list, please.")
        self.assertIn("carrying on", said)
        await self.settle(task["id"])
        runs = [bot_routines.run_view(r) for r in self.runs_of(task["id"])]
        self.assertEqual(len(runs), 2, "the answer started one resumed run")
        resumed = runs[0]
        self.assertEqual((resumed["trigger_type"], resumed["status"]), ("resume", "completed"))
        self.assertEqual(resumed["execution_thread_id"], first["execution_thread_id"], "the same thread")
        prompt = FakeBrain.prompts[before]
        self.assertIn("The blue list, please.", prompt)
        self.assertIn("which list should I use", prompt, "what it had asked and done so far comes back with it")
        thread = session_manager.get_session(first["execution_thread_id"])["messages"]
        self.assertTrue(any("The blue list, please." in m["content"] for m in thread))
        self.assertNotIn("resume", task_service.get_task(task["id"])["routine"]["status"], "used once")
        self.assertEqual(task_service.get_task(task["id"])["routine"]["status"]["failure_streak"], 0)
        self.assertEqual(reports(self.bot["id"])[0]["body"], "Used the blue list. Done.")

    async def test_the_inbox_answer_path_resumes_too(self):
        from services import bot_attention
        task, first, item = await self.ask("Inbox asker")
        owner = task.get("owner_user") or "local"
        rows = {r["id"]: r for r in bot_attention.inbox(owner)["rows"]}
        row = rows.get("item:" + item["id"])
        if row is None:
            self.skipTest("the attention inbox does not list this owner's items in this harness")
        FakeBrain.script = [step("Done with it.", "completed")]
        with patch.object(bot_attention, "owns", lambda session, user: True):
            result = bot_attention.respond(owner, row["id"], action="reply", text="Use the red one.",
                                           expected_revision=row["revision"])
        self.assertIn("carrying on", result["result"])
        await self.settle(task["id"])
        self.assertEqual(self.runs_of(task["id"])[0]["trigger_type"], "resume")
        self.assertIn("Use the red one.", FakeBrain.prompts[-1])

    async def test_a_paused_routine_does_not_resume_and_says_so_in_the_thread(self):
        task, first, item = await self.ask("Pausable")
        bot_routines.patch("local", True, task["id"], {"enabled": False})
        said = agent_service.answer_item(item["id"], "reply", "Go ahead.")
        await self.settle(task["id"])
        self.assertIn("paused", said)
        self.assertEqual(len(self.runs_of(task["id"])), 1, "no second run")
        thread = session_manager.get_session(first["execution_thread_id"])["messages"]
        self.assertTrue(any("Not resumed: the routine is paused" in m["content"] for m in thread))
        self.assertNotIn("resume", task_service.get_task(task["id"])["routine"]["status"])

    async def test_a_deleted_routine_does_not_resume_and_says_so_in_the_thread(self):
        task, first, item = await self.ask("Deletable")
        task_service.delete_task(task["id"])
        said = agent_service.answer_item(item["id"], "reply", "Go ahead.")
        await self.settle()
        self.assertIn("deleted", said)
        self.assertEqual(FakeBrain.started, 1, "the model was not called again")
        thread = session_manager.get_session(first["execution_thread_id"])["messages"]
        self.assertTrue(any("Not resumed: the routine was deleted" in m["content"] for m in thread))

    async def test_a_resumed_run_still_respects_the_daily_cap(self):
        task, first, item = await self.ask("Capped asker")
        agent_service.update(self.bot["id"], daily_run_cap=1)   # the question's own run already used it
        said = agent_service.answer_item(item["id"], "reply", "Go ahead.")
        await self.settle(task["id"])
        self.assertIn("did not carry on", said)
        self.assertEqual(FakeBrain.started, 1)
        thread = session_manager.get_session(first["execution_thread_id"])["messages"]
        self.assertTrue(any("Not resumed" in m["content"] and "runs for today" in m["content"] for m in thread))

    async def test_a_single_shot_routine_resumes_after_an_answer_too(self):
        FakeBrain.script = ["Which one?\nNeeds input: red or blue?"]
        task = self.routine("Single", {"kind": "interval", "every_minutes": 60}, multi_step=False)
        self.make_due(task["id"])
        await self.tick(task_id=task["id"])
        item = next(i for i in reports(self.bot["id"]) if i.get("resume"))
        FakeBrain.script = ["Blue it is."]
        agent_service.answer_item(item["id"], "reply", "Blue.")
        await self.settle(task["id"])
        self.assertEqual(self.runs_of(task["id"])[0]["trigger_type"], "resume")
        self.assertEqual(FakeBrain.started, 2)

    async def test_a_later_finished_run_ends_an_older_questions_resume(self):
        task, first, item = await self.ask("Superseded")
        FakeBrain.script = [step("All fine.", "completed")]
        self.make_due(task["id"])
        await self.tick(task_id=task["id"])
        self.assertNotIn("resume", task_service.get_task(task["id"])["routine"]["status"])
        started = FakeBrain.started
        said = agent_service.answer_item(item["id"], "reply", "Blue.")
        await self.settle(task["id"])
        self.assertEqual(FakeBrain.started, started, "an old question no longer starts a run")
        self.assertIn("next run", said)


class Incidents(RoutineCase):
    """A routine's failures reach bot_incidents.ingest_event through the same event bus as bot.turn_failed."""

    async def feed(self, seen):
        """Hand every captured event to the incident feed, as the live subscriber does, with delivery stubbed."""
        with patch.object(bot_incidents, "report", new=AsyncMock(return_value={})) as report, \
                patch.object(bot_incidents, "drain", new=AsyncMock()):
            for event in seen:
                bot_incidents.ingest_event(event)
            await asyncio.sleep(0.05)
        return report

    async def test_a_routine_that_fails_after_its_retries_emits_routine_failed(self):
        collected = []
        events.subscribe(collected.append)
        self.addCleanup(lambda: events._subscribers.remove(collected.append))
        task = self.routine("Doomed", {"kind": "interval", "every_minutes": 60})
        self.make_due(task["id"])
        FakeBrain.script = [RuntimeError("something odd")]   # not a retry class: final at once
        await self.tick(task_id=task["id"])
        failed = [e for e in collected if e["type"] == "routine.failed"]
        self.assertEqual(len(failed), 1)
        run = bot_routines.run_view(self.runs_of(task["id"])[0])
        self.assertEqual((failed[0]["agent_id"], failed[0]["session_id"]), (self.bot["id"], run["execution_thread_id"]))
        report = await self.feed(failed)
        report.assert_awaited_once()
        args = report.await_args
        self.assertEqual((args.args[0], args.args[1], args.args[2]), (self.bot["id"], run["execution_thread_id"], "routine-failed"))

    async def test_a_transient_failure_waiting_for_its_retry_says_nothing_yet(self):
        collected = []
        events.subscribe(collected.append)
        self.addCleanup(lambda: events._subscribers.remove(collected.append))
        task = self.routine("Retrying", {"kind": "interval", "every_minutes": 60})
        self.make_due(task["id"])
        FakeBrain.script = [RuntimeError("connection reset by peer")]
        await self.tick(task_id=task["id"])
        self.assertEqual([e["type"] for e in collected if e["type"] in ("routine.failed", "bot.turn.could_not_start")], [])

    async def test_a_run_that_could_not_start_emits_could_not_start(self):
        collected = []
        events.subscribe(collected.append)
        self.addCleanup(lambda: events._subscribers.remove(collected.append))
        task = self.routine("Signed out", {"kind": "interval", "every_minutes": 60})
        self.make_due(task["id"])
        FakeBrain.script = [RuntimeError("Please sign in again to continue")]
        await self.tick(task_id=task["id"])
        refused = [e for e in collected if e["type"] == "bot.turn.could_not_start"]
        self.assertEqual(len(refused), 1)
        self.assertNotIn("sign in again", refused[0]["message"], "coarse words, never the raw error")
        self.assertEqual([e for e in collected if e["type"] == "routine.failed"], [], "one event, not two")
        report = await self.feed(refused)
        self.assertEqual(report.await_args.args[2], "could-not-start")


if __name__ == "__main__":
    unittest.main()
