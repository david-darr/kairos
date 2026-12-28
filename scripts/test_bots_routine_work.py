"""Routines that work over several steps, resume after the person answers, and tell the incident feed when they
fail (Bots B3a, B3b and the routine half of B3c, 2026-11-17). A fake clock-free model scripted step by step.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_bots_routine_work.py
"""
import asyncio
import json
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bots_routine_test_support as support  # noqa: E402,F401
from bots_routine_test_support import FakeBrain, RoutineCase  # noqa: E402

from core import bot_routine_runner as runner, events, runs, safety_controls, store_writer, task_scheduler  # noqa: E402
from core.channels import agent_routing  # noqa: E402
from core.turn_taint import TurnTaint  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from services import bot_incidents, bot_routines, bot_spend, bot_threads  # noqa: E402
from services.agent_service import agent_service, code_for  # noqa: E402
from services.task_service import task_service  # noqa: E402
from feature_isolation import without  # noqa: E402

without("routine_access_check")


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

    async def test_a_stepped_run_closes_the_notebooks_turn_once_for_the_whole_run(self):
        # Merge of the two Bots B branches (2026-11-17): each step's prompt is a plain string, so complete() skips the
        # per-run bookkeeping and the stepped run does it once at its end; a single-shot run still does it in complete().
        from unittest.mock import patch
        from services import bot_turn_context
        calls = []
        with patch.object(bot_turn_context, "background_done", side_effect=lambda scope, **kw: calls.append((scope, kw))):
            FakeBrain.script = [step("One."), step("Two."), step("Three.", "completed", detail="done")]
            await self.run_once("Stepper close")
            self.assertEqual(FakeBrain.started, 3)
            self.assertEqual(len(calls), 1, "one closing bookkeeping for the whole stepped run")
            scope, kw = calls[0]
            self.assertEqual(scope.get("bot_id"), self.bot["id"])
            self.assertEqual(kw["status"], "done")
            self.assertEqual(kw["reply"], "Three.")
            self.assertIsNotNone(kw["run_id"])
            calls.clear()
            FakeBrain.reset()
            FakeBrain.script = ["A single answer."]
            await self.run_once("Single close", multi_step=False)
            self.assertEqual(len(calls), 1, "a single-shot run still closes once, in complete()")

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

    async def test_a_failed_step_that_may_have_acted_outside_is_not_tried_again(self):
        """Neither in place nor by the routine's own later retry: it could post the same thing twice (F176)."""
        for tool, started in (("Read", 3), ("mcp__linkedin__create_post", 2)):
            with self.subTest(tool):
                FakeBrain.reset()
                FakeBrain.script = [step("One."), (tool, RuntimeError("connection reset by peer")), "Recovered.\n" + step("", "completed")]
                task = await self.run_once("Stops at " + tool)
                self.assertEqual(FakeBrain.started, started)
                self.assertEqual(bot_routines.run_view(self.runs_of(task["id"])[0])["status"], "completed" if started == 3 else "failed")
                self.assertIsNone(task_service.get_task(task["id"])["routine"]["status"].get("retry"))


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
        self.assertIsNotNone(row, "the owner's inbox lists the question")
        FakeBrain.script = [step("Done with it.", "completed")]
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

    def nothing_may_start(self):
        return ((patch.object(bot_spend, "check", side_effect=bot_spend.SpendCap()), "This month's spend cap is reached, so the bot cannot start."),
                (patch.object(safety_controls, "halted", lambda *_: "Everything is stopped."), "Everything is stopped."))

    async def test_at_the_cap_or_with_everything_stopped_the_answer_is_not_taken(self):
        for n, (held, words) in enumerate(self.nothing_may_start()):
            task, first, item = await self.ask(f"Held {n}")
            started = FakeBrain.started
            with held:
                with self.assertRaises(ValueError) as said:
                    agent_service.answer_item(item["id"], "reply", "Blue.")
                await self.settle(task["id"])
            self.assertIn(words, str(said.exception))
            self.assertIn("The question keeps waiting.", str(said.exception))
            self.assertEqual((item["status"], FakeBrain.started), ("open", started))
            FakeBrain.script = [step("Done with blue.", "completed")]
            self.assertIn("carrying on", agent_service.answer_item(item["id"], "reply", "Blue."), "the same answer works afterwards")
            await self.settle(task["id"])
            self.assertEqual((item["status"], self.runs_of(task["id"])[0]["trigger_type"]), ("answered", "resume"))

    async def test_a_reply_from_a_phone_or_a_channel_says_the_same_and_its_code_still_works(self):
        for n, (held, words) in enumerate(self.nothing_may_start()):
            task, first, item = await self.ask(f"Texted {n}")
            message = f"Which list? {code_for(self.bot, item['id'])}"
            with held:
                said = agent_routing.answer_reply(message, "Blue.")
            self.assertIn("Couldn't do that: " + words, said)
            self.assertTrue(said.endswith("The question keeps waiting."), said)
            self.assertEqual(item["status"], "open")
            FakeBrain.script = [step("Done with blue.", "completed")]
            self.assertIn("carrying on", agent_routing.answer_reply(message, "Blue."))
            await self.settle(task["id"])

    async def test_at_the_cap_an_answer_that_starts_nothing_is_still_kept(self):
        task, first, item = await self.ask("Paused at the cap")
        bot_routines.patch("local", True, task["id"], {"enabled": False})
        with self.nothing_may_start()[0][0]:
            self.assertIn("paused", agent_service.answer_item(item["id"], "reply", "Blue."))
        self.assertEqual(item["status"], "answered")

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


class TaintBrain(FakeBrain):
    """A model that behaves like the real brains: each turn resets its taint, then takes the pending mark. Records the
    taint each step started with. `reads_web` marks the numbered steps as having read outside content."""
    starts: list = []
    reads_web: set = set()

    def __init__(self):
        self.turn_taint = TurnTaint()
        self.pending_reference_taint = False

    async def events(self, prompt, stream=True):
        self.turn_taint.reset()
        if self.pending_reference_taint:
            self.turn_taint.mark(self.pending_reference_taint if isinstance(self.pending_reference_taint, str) else "outside content")
            self.pending_reference_taint = False
        TaintBrain.starts.append(self.turn_taint.tainted)
        if len(TaintBrain.starts) in TaintBrain.reads_web:
            self.turn_taint.mark("web page")
        async for item in FakeBrain.events(self, prompt, stream):
            yield item


class Hardening(RoutineCase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        TaintBrain.starts, TaintBrain.reads_web = [], set()
        brain = patch.object(task_scheduler, "_task_brain", lambda task: TaintBrain())
        brain.start()
        self.addCleanup(brain.stop)

    async def run_once(self, name, **extra):
        task = self.routine(name, {"kind": "interval", "every_minutes": 60}, **extra)
        self.make_due(task["id"])
        await self.tick(task_id=task["id"])
        return task

    async def test_a_run_that_starts_tainted_keeps_every_step_tainted(self):
        FakeBrain.script = ["First report."]
        task = await self.run_once("Remembers", continuity=True)
        TaintBrain.starts.clear()
        FakeBrain.script = [step("Two."), step("Three."), step("Four.", "completed")]
        self.make_due(task["id"])
        await self.tick(task_id=task["id"])   # the previous report is outside content: the run starts tainted
        self.assertEqual(TaintBrain.starts, [True, True, True])

    async def test_a_step_that_reads_outside_content_taints_the_steps_after_it(self):
        TaintBrain.reads_web = {2}
        FakeBrain.script = [step("One."), step("Two read the web."), step("Three.", "completed")]
        await self.run_once("Reads")
        self.assertEqual(TaintBrain.starts, [False, False, True])

    async def test_a_clean_run_stays_clean(self):
        FakeBrain.script = [step("One."), step("Two.", "completed")]
        await self.run_once("Clean")
        self.assertEqual(TaintBrain.starts, [False, False])

    async def test_the_spend_cap_is_checked_before_every_step(self):
        real = bot_spend.check

        def capped(bot_id):
            if FakeBrain.started >= 1:
                raise bot_spend.SpendCap()
            return real(bot_id)
        FakeBrain.script = [step("One."), step("Two.", "completed")]
        with patch.object(bot_spend, "check", capped):
            task = await self.run_once("Spender")
        self.assertEqual(FakeBrain.started, 1, "step two never ran")
        run = bot_routines.run_view(self.runs_of(task["id"])[0])
        self.assertEqual(run["status"], "failed")
        self.assertIn(bot_spend.CAP_TEXT, run["error"])

    async def test_a_run_without_a_limit_gets_twenty_minutes_and_a_set_limit_is_kept(self):
        seen = []
        real = runner._guarded

        async def spy(work, task_id, minutes):
            seen.append(minutes)
            return await real(work, task_id, minutes)
        FakeBrain.script = [step("One."), step("Two.", "completed")]
        with patch.object(runner, "_guarded", spy):
            await self.run_once("Unlimited")
            FakeBrain.script = ["Done."]
            await self.run_once("Limited", timeout_minutes=45)
        self.assertEqual(seen, [20, 20, 45])

    async def test_a_routines_steps_do_not_post_goal_events(self):
        collected = []
        events.subscribe(collected.append)
        self.addCleanup(lambda: events._subscribers.remove(collected.append))
        FakeBrain.script = [step("One."), step("Two.", "completed")]
        await self.run_once("Quiet events")
        self.assertEqual([e for e in collected if e["type"] == "bot.goal_finished"], [])

    async def test_a_continue_after_reset_routine_is_single_shot(self):
        thread = bot_threads.create_thread(self.bot, "local", "Stopped chat")
        made = bot_routines.continue_after_reset("local", self.bot["id"], thread["id"], "ep-test", "Stopped chat")
        self.assertIs(made["multi_step"], False)

    async def test_a_question_posted_to_a_thread_keeps_no_resume_state(self):
        thread = bot_threads.create_thread(self.bot, "local", "Results here")
        FakeBrain.script = [step("Which?\nNeeds input: red or blue?", "needs-input")]
        task = await self.run_once("To a thread", results_thread_id=thread["id"])
        self.assertNotIn("resume", task_service.get_task(task["id"])["routine"]["status"])


class ResumeRaces(RoutineCase):
    async def ask(self, name):
        FakeBrain.script = [step("Looked.\nNeeds input: which list should I use?", "needs-input", detail="Which list?")]
        task = self.routine(name, {"kind": "interval", "every_minutes": 60})
        self.make_due(task["id"])
        await self.tick(task_id=task["id"])
        return task, next(i for i in reports(self.bot["id"]) if (i.get("resume") or {}).get("task_id") == task["id"])

    async def answer_while_a_scheduled_run_holds_the_lock(self, task, item, script):
        FakeBrain.gate = asyncio.Event()
        FakeBrain.script = list(script)
        self.make_due(task["id"])
        started = FakeBrain.started
        await runner.tick()
        await self.until(lambda: FakeBrain.started == started + 1)
        agent_service.answer_item(item["id"], "reply", "The blue list.")
        FakeBrain.gate.set()
        await self.settle(task["id"])

    async def test_a_scheduled_run_that_reports_does_not_drop_a_waiting_answer(self):
        task, item = await self.ask("Race report")
        await self.answer_while_a_scheduled_run_holds_the_lock(task, item, [step("All fine.", "completed"), step("Used blue.", "completed")])
        resumed = [r for r in self.runs_of(task["id"]) if r["trigger_type"] == "resume"]
        self.assertEqual(len(resumed), 1, "the answered question still resumed, after the scheduled run")
        self.assertIn("The blue list.", FakeBrain.prompts[-1])
        self.assertIn("which list should I use", FakeBrain.prompts[-1])
        self.assertNotIn("resume", task_service.get_task(task["id"])["routine"]["status"], "used once it succeeded")

    async def test_a_scheduled_run_that_asks_again_does_not_replace_the_answered_question(self):
        task, item = await self.ask("Race question")
        again = step("New one.\nNeeds input: which colour?", "needs-input", detail="Colour?")
        await self.answer_while_a_scheduled_run_holds_the_lock(task, item, [again, step("Used blue.", "completed")])
        prompt = FakeBrain.prompts[-1]
        self.assertIn("The blue list.", prompt)
        self.assertIn("which list should I use", prompt)
        self.assertNotIn("which colour", prompt, "the answer went with its own question")

    async def test_a_transient_failure_in_the_resumed_run_retries_with_the_answer(self):
        task, item = await self.ask("Race retry")
        t0 = 1_900_000_000.0
        FakeBrain.script = [RuntimeError("connection reset by peer")]
        with patch.object(runner, "_now", lambda: t0):
            agent_service.answer_item(item["id"], "reply", "The blue list.")
            await self.settle(task["id"])
        status = task_service.get_task(task["id"])["routine"]["status"]
        self.assertTrue(status["retry"]["resume"], "the retry carries the answer")
        self.assertEqual(status["resume"]["answer"], "The blue list.", "kept until a run succeeds")
        FakeBrain.script = [step("Used blue.", "completed")]
        with patch.object(runner, "_now", lambda: t0 + 30):
            await self.tick(now=t0 + 30, task_id=task["id"])
        self.assertIn("The blue list.", FakeBrain.prompts[-1])
        self.assertNotIn("resume", task_service.get_task(task["id"])["routine"]["status"])

    async def test_a_crash_during_the_resumed_run_requeues_it_with_the_answer(self):
        task, item = await self.ask("Race crash")
        FakeBrain.script = [RuntimeError("something odd")]
        agent_service.answer_item(item["id"], "reply", "The blue list.")
        await self.settle(task["id"])
        status = task_service.get_task(task["id"])["routine"]["status"]
        self.assertTrue(status["resume"].get("failed"), "a final failure spends the answer")
        status["resume"].pop("failed")   # as if the process died before it could record that
        status.pop("retry", None)
        self.assertEqual(runner.recover([task_service.get_task(task["id"])]), 1)
        self.assertTrue(status["retry"]["resume"])

    def told(self):
        said = []
        emit = patch.object(events, "emit", lambda kind, text, **more: said.append(text) if kind == "routine.failed" else None)
        emit.start()
        self.addCleanup(emit.stop)
        return said

    def reports(self, task):
        return len([i for i in agent_service.inbox(status=None) if i["title"] == task["name"] and "It had already used: create post." in (i.get("body") or "")])

    async def test_a_resumed_run_that_may_have_acted_is_not_started_again_after_a_crash(self):
        """It could post, send or hand on the same thing twice (AR508). One that only read goes again with the answer."""
        for tool, again in (("Read", 1), ("mcp__linkedin__create_post", 0)):
            with self.subTest(tool):
                task, item = await self.ask("Crash after " + tool)
                FakeBrain.script = [(tool, RuntimeError("something odd"))]
                agent_service.answer_item(item["id"], "reply", "The blue list.")
                await self.settle(task["id"])
                status = task_service.get_task(task["id"])["routine"]["status"]
                status["resume"].pop("failed")   # as if the process died before it could record that
                status.pop("retry", None)
                thread = status["resume"]["session_id"]
                said, stopped = self.told(), {}
                self.assertEqual(runner.recover([task_service.get_task(task["id"])], stopped), again)
                runner._requeue_answers()
                self.assertEqual("retry" in status, bool(again))
                if not again:
                    self.assertEqual((len(said), stopped), (1, {task["id"]: ["create post"]}), "once, in the feed")
                    self.assertIn("Kairos closing stopped it part-way", said[0])
                    self.assertIn("It had already used: create post.", said[0])
                    notes = [m["content"] for m in session_manager.get_session(thread)["messages"] if m["content"].startswith("Not resumed:")]
                    self.assertEqual(len(notes), 1, "and once in the run's conversation")
                    self.assertEqual(self.reports(task), 1, "and the person in their Inbox")

    async def test_nor_after_the_next_occurrence_took_its_place(self):
        for tool, again in (("Read", True), ("mcp__linkedin__create_post", False)):
            with self.subTest(tool):
                task, item = await self.ask("Replaced after " + tool)
                began, said = asyncio.Event(), self.told()

                async def works_on(brain, prompt, stream=True):
                    yield runs.tool_started("1", tool, {})
                    began.set()
                    await asyncio.Event().wait()
                with patch.object(FakeBrain, "events", works_on):
                    agent_service.answer_item(item["id"], "reply", "The blue list.")
                    await self.until(began.is_set)
                    self.assertTrue(runner.cancel(task["id"], None, "superseded"))
                    await self.settle(task["id"])
                status = task_service.get_task(task["id"])["routine"]["status"]
                self.assertEqual(((status.get("retry") or {}).get("resume", False), len(said)), (again, 0 if again else 1))
                self.assertEqual(self.reports(task), len(said))


class OneNotice(RoutineCase):
    """A routine that failed says so, once: its report and its incident are one failure (AR496)."""

    async def told(self, error, name, *, thread=None, feed=lambda event: True):
        """Fail a routine with the live subscribers behind it; the bot's feed rows and the device pushes it made."""
        from core import bot_attention_store as store
        from services import bot_push
        collected, pushed = [], []
        events.subscribe(collected.append)
        self.addCleanup(lambda: events._subscribers.remove(collected.append))
        task = self.routine(name, {"kind": "interval", "every_minutes": 60})
        if thread:
            task["routine"]["results_thread_id"] = thread
            task_service._save_tasks()
        self.make_due(task["id"])
        FakeBrain.script = [RuntimeError(error)]
        await self.tick(task_id=task["id"])
        with patch.object(bot_push.mobile_activity, "enqueue_bot", lambda kind, *a, **k: pushed.append(kind)), \
                patch.object(bot_incidents.bot_chief, "chief_for", lambda *a, **k: None):
            for event in filter(feed, collected):
                bot_push.on_event(event)
                bot_incidents.ingest_event(event)
            while bot_incidents._tasks:
                await asyncio.sleep(0.02)
        self.assertEqual(len(bot_incidents.listing("local", self.bot["id"])), 1, "the incident itself is always kept")
        return [r for r in store.notifications("local") if r["agent_id"] == self.bot["id"]], pushed

    async def test_a_routine_that_failed_is_one_problem_not_a_result(self):
        rows, pushed = await self.told("something odd", "Odd")
        self.assertEqual([(r["kind"], r["inbox_id"]) for r in rows], [("incident", "item:" + reports(self.bot["id"])[0]["id"])])
        self.assertEqual(pushed, ["failed"])

    async def test_a_routine_that_could_not_start_is_one_problem_too(self):
        rows, pushed = await self.told("Please sign in again to continue", "Signed out")
        self.assertEqual([(r["kind"], bool(r.get("inbox_id"))) for r in rows], [("incident", True)])
        self.assertEqual(pushed, ["failed"])

    async def test_results_that_go_to_a_conversation_keep_the_incidents_notice(self):
        thread = bot_threads.create_thread(self.bot, "local", "Results")["id"]
        rows, _pushed = await self.told("something odd", "Posted", thread=thread)
        self.assertEqual(reports(self.bot["id"]), [])
        self.assertEqual([(r["kind"], r.get("inbox_id")) for r in rows], [("incident", None)])

    async def test_a_report_that_reached_nobody_does_not_silence_the_incident(self):
        rows, _pushed = await self.told("something odd", "Unheard", feed=lambda event: event["type"] != "agent.inbox")
        self.assertEqual([(r["kind"], r.get("inbox_id")) for r in rows], [("incident", None)])

    async def test_a_result_is_still_a_result(self):
        task = self.routine("Fine", {"kind": "interval", "every_minutes": 60})
        self.make_due(task["id"])
        await self.tick(task_id=task["id"])
        self.assertNotIn("problem", reports(self.bot["id"])[0])


class RepeatedOwnerFailures(RoutineCase):
    async def test_a_signed_out_routine_files_one_incident_not_one_a_run(self):
        collected = []
        events.subscribe(collected.append)
        self.addCleanup(lambda: events._subscribers.remove(collected.append))
        task = self.routine("Cycle", {"kind": "interval", "every_minutes": 5})
        for _ in range(3):
            self.make_due(task["id"])
            FakeBrain.script = [RuntimeError("Please sign in again to continue")]
            await self.tick(task_id=task["id"])
        self.assertEqual(len([e for e in collected if e["type"] == "bot.turn.could_not_start"]), 1)
        FakeBrain.script = []   # a good run clears the memory of it
        self.make_due(task["id"])
        await self.tick(task_id=task["id"])
        self.make_due(task["id"])
        FakeBrain.script = [RuntimeError("Please sign in again to continue")]
        await self.tick(task_id=task["id"])
        self.assertEqual(len([e for e in collected if e["type"] == "bot.turn.could_not_start"]), 2)

    async def test_a_failure_part_way_says_which_step_and_a_start_failure_says_so(self):
        collected = []
        events.subscribe(collected.append)
        self.addCleanup(lambda: events._subscribers.remove(collected.append))
        mid = self.routine("Mid", {"kind": "interval", "every_minutes": 60})
        self.make_due(mid["id"])
        FakeBrain.script = [step("One."), step("Two."), RuntimeError("Please sign in again to continue")]
        await self.tick(task_id=mid["id"])
        said = [e["message"] for e in collected if e["type"] == "bot.turn.could_not_start"]
        self.assertEqual(len(said), 1)
        self.assertIn("stopped at step 3", said[0])
        self.assertNotIn("could not start", said[0])
        start = self.routine("Start", {"kind": "interval", "every_minutes": 60})
        self.make_due(start["id"])
        FakeBrain.script = [RuntimeError("Please sign in again to continue")]
        await self.tick(task_id=start["id"])
        said = [e["message"] for e in collected if e["type"] == "bot.turn.could_not_start"]
        self.assertIn("could not start", said[-1])

    async def test_the_real_incident_path_files_a_routine_failure(self):
        collected = []
        events.subscribe(collected.append)
        self.addCleanup(lambda: events._subscribers.remove(collected.append))
        task = self.routine("Real path", {"kind": "interval", "every_minutes": 60})
        self.make_due(task["id"])
        FakeBrain.script = [RuntimeError("something odd")]
        await self.tick(task_id=task["id"])
        failed = [e for e in collected if e["type"] == "routine.failed"]
        with patch.object(bot_incidents, "_deliver", new=AsyncMock(side_effect=lambda row: row)), \
                patch.object(bot_incidents, "drain", new=AsyncMock()):
            bot_incidents.ingest_event(failed[0])
            await asyncio.sleep(0.1)
        rows = [r for r in bot_incidents.listing("local", self.bot["id"]) if r["kind"] == "routine-failed"]
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["thread_id"], failed[0]["session_id"])


class CodexLike(FakeBrain):
    """Shaped like Codex and Antigravity: no turn_taint on the brain. `tools` are the steps (1-based) that use a tool;
    `reports` maps a step to the taint sources the broker reports for it (absent: the brain says nothing)."""
    starts: list = []
    tools: set = set()
    reports: dict = {}

    def __init__(self):
        self.pending_reference_taint = False

    async def events(self, prompt, stream=True):
        n = len(CodexLike.starts) + 1
        CodexLike.starts.append(bool(self.pending_reference_taint))
        self.pending_reference_taint = False
        if n in CodexLike.tools:
            yield runs.tool_started(f"c{n}", "web_fetch", {})
            yield runs.tool_finished(f"c{n}", True, "a page")
        if n in CodexLike.reports:
            self.last_turn_taint_sources = CodexLike.reports[n]
        async for item in FakeBrain.events(self, prompt, stream):
            yield item


class CodexTaint(RoutineCase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        CodexLike.starts, CodexLike.tools, CodexLike.reports = [], set(), {}
        brain = patch.object(task_scheduler, "_task_brain", lambda task: CodexLike())
        brain.start()
        self.addCleanup(brain.stop)

    async def run_three(self, name):
        FakeBrain.script = [step("One."), step("Two."), step("Three.", "completed")]
        task = self.routine(name, {"kind": "interval", "every_minutes": 60})
        self.make_due(task["id"])
        await self.tick(task_id=task["id"])

    async def test_a_brain_that_reports_nothing_is_distrusted_after_a_step_that_used_tools(self):
        CodexLike.tools = {2}
        await self.run_three("Unknown")
        self.assertEqual(CodexLike.starts, [False, False, True])

    async def test_a_brain_that_reports_nothing_and_used_no_tools_stays_clean(self):
        await self.run_three("No tools")
        self.assertEqual(CodexLike.starts, [False, False, False])

    async def test_the_codex_broker_report_is_read_when_present(self):
        CodexLike.tools = {2}
        CodexLike.reports = {2: []}   # the broker says the tools returned nothing from outside
        await self.run_three("Reported clean")
        self.assertEqual(CodexLike.starts, [False, False, False])
        CodexLike.starts, CodexLike.reports = [], {2: ["web page"]}
        await self.run_three("Reported dirty")
        self.assertEqual(CodexLike.starts, [False, False, True])


class StuckResume(ResumeRaces):
    """A held answer never blocks a routine for good."""

    def state(self, task):
        return task_service.get_task(task["id"])["routine"]["status"]

    def notes(self, task_id_thread):
        return [m["content"] for m in session_manager.get_session(task_id_thread)["messages"]]

    async def test_stopping_the_resumed_run_spends_the_answer(self):
        task, item = await self.ask("Stop me")
        thread = bot_routines.run_view(self.runs_of(task["id"])[0])["execution_thread_id"]
        FakeBrain.gate = asyncio.Event()
        FakeBrain.script = ["Working."]
        agent_service.answer_item(item["id"], "reply", "Blue.")
        await self.until(lambda: FakeBrain.started == 2)
        self.assertTrue(runner.cancel(task["id"], reason="user"))
        await self.settle(task["id"])
        self.assertNotIn("resume", self.state(task))
        self.assertTrue(any("you stopped the run" in n for n in self.notes(thread)))

    async def test_a_start_that_is_refused_spends_the_answer_and_says_so(self):
        task, item = await self.ask("Refused")
        thread = bot_routines.run_view(self.runs_of(task["id"])[0])["execution_thread_id"]
        with patch.object(task_scheduler, "start_run", AsyncMock(return_value=False)):
            agent_service.answer_item(item["id"], "reply", "Blue.")
            await self.settle(task["id"])
        self.assertNotIn("resume", self.state(task))
        self.assertTrue(any("Not resumed" in n for n in self.notes(thread)))

    async def test_a_start_that_raises_spends_the_answer(self):
        task, item = await self.ask("Raises")
        with patch.object(task_scheduler, "start_run", AsyncMock(side_effect=RuntimeError("boom"))):
            agent_service.answer_item(item["id"], "reply", "Blue.")
            await self.settle(task["id"])
        self.assertNotIn("resume", self.state(task))

    async def test_a_restart_before_the_resumed_run_began_starts_it_again(self):
        task, item = await self.ask("Restarted")
        with patch.object(runner, "_spawn", lambda t, s: None):   # the app went down before it could start
            agent_service.answer_item(item["id"], "reply", "Blue.")
        self.assertEqual(len(self.runs_of(task["id"])), 1)
        runner._started_up.clear()   # a fresh process
        FakeBrain.script = [step("Used blue.", "completed")]
        await self.tick(task_id=task["id"])
        self.assertIn("Blue.", FakeBrain.prompts[-1])
        self.assertNotIn("resume", self.state(task))

    async def test_an_answer_nothing_used_within_a_day_is_dropped_and_the_thread_says_so(self):
        task, item = await self.ask("Expires")
        thread = bot_routines.run_view(self.runs_of(task["id"])[0])["execution_thread_id"]
        with patch.object(runner, "_spawn", lambda t, s: None):
            agent_service.answer_item(item["id"], "reply", "Blue.")
        self.state(task)["resume"]["answered_at"] -= 25 * 3600
        await self.tick(task_id=task["id"])
        self.assertNotIn("resume", self.state(task))
        self.assertTrue(any("within a day" in n for n in self.notes(thread)))
        # and a later question resumes again
        FakeBrain.script = [step("Looked.\nNeeds input: which colour?", "needs-input", detail="Colour?")]
        self.make_due(task["id"])
        await self.tick(task_id=task["id"])
        self.assertIn("resume", self.state(task))

    async def test_a_final_failure_does_not_hand_its_answer_to_an_unrelated_retry(self):
        task, item = await self.ask("Unrelated retry")
        self.state(task)["retry"] = {"at": time.time() + 3600, "first_at": time.time(), "count": 1, "cause": "transient"}
        FakeBrain.script = [RuntimeError("something odd")]
        agent_service.answer_item(item["id"], "reply", "Blue.")
        await self.settle(task["id"])
        self.assertNotIn("resume", self.state(task)["retry"])
        self.assertTrue(self.state(task)["resume"]["failed"])


class Starvation(RoutineCase):
    async def test_two_answers_waiting_on_their_routines_do_not_stop_another_routine_starting(self):
        asked = []
        for name in ("Wait one", "Wait two"):
            FakeBrain.script = [step("Looked.\nNeeds input: which?", "needs-input")]
            task = self.routine(name, {"kind": "interval", "every_minutes": 60})
            self.make_due(task["id"])
            await self.tick(task_id=task["id"])
            asked.append((task, next(i for i in reports(self.bot["id"]) if (i.get("resume") or {}).get("task_id") == task["id"])))
        other = self.routine("Unrelated", {"kind": "interval", "every_minutes": 60})
        base = FakeBrain.started
        FakeBrain.gate = asyncio.Event()
        for task, _ in asked:
            self.make_due(task["id"])
        await runner.tick()
        await self.until(lambda: FakeBrain.started == base + 2)   # both are mid-run, holding their locks
        for task, item in asked:
            agent_service.answer_item(item["id"], "reply", "Blue.")   # both resumes now wait for the locks
        await asyncio.sleep(0.2)
        self.make_due(other["id"])
        await runner.tick()
        await self.until(lambda: FakeBrain.started == base + 3, seconds=5)
        FakeBrain.gate.set()
        await self.settle()


class Wording(RoutineCase):
    async def test_a_spend_cap_stop_names_the_cap_and_a_start_failure_has_its_comma(self):
        collected = []
        events.subscribe(collected.append)
        self.addCleanup(lambda: events._subscribers.remove(collected.append))
        real = bot_spend.check

        def capped(bot_id):
            if FakeBrain.started >= 1:
                raise bot_spend.SpendCap()
            return real(bot_id)
        FakeBrain.script = [step("One."), step("Two.", "completed")]
        task = self.routine("Capped words", {"kind": "interval", "every_minutes": 60})
        self.make_due(task["id"])
        with patch.object(bot_spend, "check", capped):
            await self.tick(task_id=task["id"])
        said = [e["message"] for e in collected if e["type"] == "routine.failed"]
        self.assertEqual(len(said), 1)
        self.assertIn("spending cap", said[0])
        self.assertNotIn("after its retries", said[0])
        start = self.routine("Comma", {"kind": "interval", "every_minutes": 60})
        self.make_due(start["id"])
        FakeBrain.reset()
        FakeBrain.script = [RuntimeError("Please sign in again to continue")]
        await self.tick(task_id=start["id"])
        self.assertIn("It is signed out, so the run could not start.",
                      [e["message"] for e in collected if e["type"] == "bot.turn.could_not_start"][-1])

    async def test_the_time_cap_report_says_what_the_finished_steps_did(self):
        class SlowSecond(FakeBrain):
            async def events(self, prompt, stream=True):
                if FakeBrain.started >= 1:
                    FakeBrain.started += 1
                    await asyncio.Event().wait()
                async for item in FakeBrain.events(self, prompt, stream):
                    yield item
        FakeBrain.script = [step("Found two leads and drafted both emails.")]
        task = self.routine("Slow", {"kind": "interval", "every_minutes": 60})
        self.make_due(task["id"])
        with patch.object(task_scheduler, "_task_brain", lambda t: SlowSecond()), \
                patch.object(runner, "WATCH_POLL_SECONDS", 0.05), \
                patch.object(runner, "active_seconds", lambda state: 10 ** 6 if FakeBrain.started >= 2 else 0):
            await self.tick(task_id=task["id"])
        run = bot_routines.run_view(self.runs_of(task["id"])[0])
        self.assertEqual(run["status"], "failed")
        body = reports(self.bot["id"])[0]["body"]
        self.assertIn("What it did before it stopped", body)
        self.assertIn("Found two leads and drafted both emails.", body)
        self.assertLess(len(body), 4001)


class ResumeEdges(StuckResume):
    """Pass 3: who may spend an answer, when it may expire, and how often it may be tried."""

    async def hold_a_resume(self, task, item):
        FakeBrain.gate = asyncio.Event()
        FakeBrain.script = [step("Used blue.", "completed")]
        agent_service.answer_item(item["id"], "reply", "Blue.")
        await self.until(lambda: FakeBrain.started == 2)

    async def test_a_supersede_or_a_shutdown_keeps_the_answer_and_a_restart_runs_it(self):
        for how in ("superseded", "shutdown"):
            FakeBrain.reset()
            task, item = await self.ask(f"Keep {how}")
            await self.hold_a_resume(task, item)
            if how == "superseded":
                self.assertTrue(runner.cancel(task["id"], reason="superseded"))
            else:
                self.assertTrue(task_scheduler.stop_run(task["id"]))   # loop teardown: nobody noted a reason
            FakeBrain.gate.set()
            await self.settle(task["id"])
            held = self.state(task)["resume"]
            self.assertTrue(held["answer"] and not held.get("failed"), how)
            if how == "shutdown":
                runner._started_up.clear()   # a supersede needs no restart: it is queued while the app is up
            FakeBrain.script = [step("Used blue.", "completed")]
            await self.tick(task_id=task["id"])
            self.assertIn("Blue.", FakeBrain.prompts[-1], how)
            self.assertNotIn("resume", self.state(task), how)

    async def test_the_sweep_never_drops_an_answer_a_live_run_holds(self):
        task, item = await self.ask("Live")
        await self.hold_a_resume(task, item)
        self.state(task)["resume"]["answered_at"] -= 25 * 3600
        await runner.tick()
        self.assertIn("resume", self.state(task), "the run is going: the answer stays")
        FakeBrain.gate.set()
        await self.settle(task["id"])
        self.assertIn("Blue.", FakeBrain.prompts[-1])
        self.assertNotIn("resume", self.state(task))

    async def test_the_sweep_never_drops_an_answer_whose_resume_is_queued(self):
        task, item = await self.ask("Queued")
        with patch.object(runner, "_spawn", lambda t, s: None):
            agent_service.answer_item(item["id"], "reply", "Blue.")
        state = self.state(task)
        state["resume"]["answered_at"] -= 25 * 3600
        state["retry"] = {"at": time.time() + 7200, "first_at": time.time(), "count": 0, "cause": "usage_limit", "resume": True}
        from core import bot_routine_resume
        bot_routine_resume.sweep(task_service.get_task(task["id"]))
        self.assertIn("resume", self.state(task), "parked past a day, but still queued")

    async def test_an_answer_gets_one_requeue_then_is_set_aside(self):
        from core import bot_routine_resume
        task, item = await self.ask("Loops")
        thread = bot_routines.run_view(self.runs_of(task["id"])[0])["execution_thread_id"]
        with patch.object(runner, "_spawn", lambda t, s: None):
            agent_service.answer_item(item["id"], "reply", "Blue.")
        live = task_service.get_task(task["id"])
        self.assertEqual(bot_routine_resume.requeue(live), "queued")
        self.assertEqual(bot_routine_resume.requeue(live), "queued", "asked again in the same launch: no second count")
        self.assertEqual(self.state(task)["resume"]["requeues"], 1)
        self.state(task).pop("retry")   # the run it queued took the app down
        with patch.object(runner, "LAUNCH_ID", "the-next-launch"):
            self.assertEqual(runner.recover([live]), 0)
        self.assertTrue(self.state(task)["resume"]["failed"])
        self.assertTrue(any("set aside" in n for n in self.notes(thread)))
        self.assertNotIn("retry", self.state(task))

    async def test_a_retry_of_a_resumed_run_counts_against_the_daily_cap(self):
        task, item = await self.ask("Capped retry")
        thread = bot_routines.run_view(self.runs_of(task["id"])[0])["execution_thread_id"]
        t0 = 1_900_000_000.0
        FakeBrain.script = [RuntimeError("connection reset by peer")]
        with patch.object(runner, "_now", lambda: t0):
            agent_service.answer_item(item["id"], "reply", "Blue.")
            await self.settle(task["id"])
        self.assertTrue(self.state(task)["retry"]["resume"])
        agent_service.update(self.bot["id"], daily_run_cap=1)
        started = FakeBrain.started
        with patch.object(runner, "_now", lambda: t0 + 30):
            await self.tick(now=t0 + 30, task_id=task["id"])
        self.assertEqual(FakeBrain.started, started, "refused at the door")
        self.assertNotIn("resume", self.state(task))
        self.assertNotIn("retry", self.state(task))
        self.assertTrue(any("Not resumed" in n for n in self.notes(thread)))

    async def test_a_restart_queues_the_answer_behind_an_unrelated_retry(self):
        task, item = await self.ask("Behind a retry")
        with patch.object(runner, "_spawn", lambda t, s: None):
            agent_service.answer_item(item["id"], "reply", "Blue.")
        now = time.time()
        self.state(task)["retry"] = {"at": now - 1, "first_at": now - 1, "count": 1, "cause": "transient"}
        runner._started_up.clear()
        FakeBrain.script = ["The unrelated retry finished.", step("Used blue.", "completed")]
        await self.tick(task_id=task["id"])    # the unrelated retry runs first
        self.assertEqual(self.runs_of(task["id"])[0]["trigger_type"], "retry")
        self.assertIn("resume", self.state(task))
        await self.tick(task_id=task["id"])    # then the answer
        self.assertIn("Blue.", FakeBrain.prompts[-1])
        self.assertNotIn("resume", self.state(task))


class StaleStop(StuckResume):
    async def test_a_stop_is_kept_when_the_backend_is_killed(self):
        """Windows ends the backend at once: the next start has only what was on disk when Stop was pressed. The run the
        person stopped is not started again, with its answer or without; any other cut-off run is, once."""
        for name, stop in (("Killed after a stop", lambda task: runner.cancel(task["id"], reason="user")),
                           ("Killed after a stop on Tasks", lambda task: (runner.note_stop(task["id"], "user"), task_scheduler.stop_run(task["id"]))),
                           ("Stopped, by nobody", lambda task: task_scheduler.stop_run(task["id"])),
                           ("Killed", None)):
            with self.subTest(name), patch.object(store_writer, "COALESCE_SECONDS", 60):
                FakeBrain.started, FakeBrain.gate = 0, None
                task, item = await self.ask(name)
                FakeBrain.gate, FakeBrain.script = asyncio.Event(), ["Working."]
                agent_service.answer_item(item["id"], "reply", "Blue.")
                await self.until(lambda: FakeBrain.started == 2)
                await task_service.landed()
                read = lambda path: json.loads(Path(path).read_text(encoding="utf-8"))
                before = read(task_service._file)
                if stop:
                    stop(task)
                    try:
                        await self.until(lambda: read(task_service._file) != before, 3)
                    except AssertionError:
                        pass    # nothing was written: the outcome below says so
                stored, history = read(task_service._file), read(task_service._runs_file)
                FakeBrain.gate.set()
                await self.settle(task["id"])
                live = task_service.current()
                live._tasks, live._runs = stored, history       # the next start
                FakeBrain.gate, FakeBrain.script, FakeBrain.started = None, [step("Used blue.", "completed")], 0
                runner._started_up.clear()
                runner.recover(task_service.recover_interrupted_runs())
                last = self.runs_of(task["id"])[0]["outcome"]
                await self.tick(task_id=task["id"])
                user = stop is not None and "nobody" not in name
                self.assertEqual((last, FakeBrain.started), ("stopped" if stop else "lost", 0 if user else 1))
                self.assertNotIn("resume", self.state(task))

    async def test_a_stop_that_lands_before_the_run_starts_cannot_mark_a_later_run(self):
        task, item = await self.ask("Stale stop")
        thread = bot_routines.run_view(self.runs_of(task["id"])[0])["execution_thread_id"]

        async def stopped_while_landing():
            runner.note_stop(task["id"], "user")   # the person pressed Stop before the run's own code began
            raise asyncio.CancelledError()
        with patch.object(task_service, "landed", stopped_while_landing):
            agent_service.answer_item(item["id"], "reply", "Blue.")
            await self.settle(task["id"])
        self.assertTrue(self.state(task)["resume"]["answer"], "that run never began, so it spent nothing")
        FakeBrain.gate = asyncio.Event()
        FakeBrain.script = [step("Used blue.", "completed")]
        runner._started_up.clear()
        await runner.tick()
        await self.until(lambda: FakeBrain.started == 2)
        task_scheduler.stop_run(task["id"])   # a shutdown of the run that carries the answer
        FakeBrain.gate.set()
        await self.settle(task["id"])
        self.assertTrue(self.state(task)["resume"]["answer"], "kept: nobody stopped this run")
        self.assertFalse(any("you stopped the run" in n for n in self.notes(thread)))


class OlderAccounts(RoutineCase):
    async def test_a_report_says_which_account_the_run_left_alone(self):
        """Beside the result, where its person reads it: the result goes to a channel, a conversation and the next run (AR253)."""
        from core import older_accounts, outbox
        for name, reply in (("Report", "Two bills are due."), ("Quiet", runner.QUIET_REPLY)):
            with self.subTest(name):
                task = self.routine(name, {"kind": "interval", "every_minutes": 60})
                task_service.get_task(task["id"])["deliver_to_channel"] = "group"
                finish, sent, posted = runner._finish_ok, [], []

                async def told(row, *args, **kwargs):
                    older_accounts.keep(row["id"], ["me@example.com was left alone."])
                    return await finish(row, *args, **kwargs)

                async def result(row, config, run_id, text, *args, **kwargs):
                    posted.append(text)
                    return {}
                FakeBrain.script = [reply, reply]
                with patch.object(runner, "_finish_ok", told), patch.object(runner, "_deliver_result", result), \
                        patch.object(outbox, "enqueue", lambda key, channel, text, **_: sent.append(text) or "d1"):
                    for _ in range(2):
                        await bot_routines.run_now("local", True, task["id"])
                        await self.settle(task["id"])
                self.assertEqual([len(sent), len(posted)], [2, 2] if name == "Report" else [0, 0])
                self.assertNotIn("example", " ".join(sent + posted + [run["output"] for run in self.runs_of(task["id"])]))
                read = [run["output"] for run in bot_routines.list_runs("local", True, task["id"], person=True)]
                self.assertEqual(read, [reply, f"me@example.com was left alone.\n\n{reply}"], "the first run says it, once")
                self.assertNotIn("example", str(bot_routines.list_runs("local", True, task["id"])), "Kip's watch reads these")
                from routes import bot_routine_routes as pages
                day = {"start": time.time(), "end": time.time() + 86400}
                for page in ({"start": None, "end": None}, day):      # the bot's Routines page and Last runs; the calendar
                    with patch.object(pages, "_is_admin", return_value=True):
                        row = next(r for r in (await pages.list_routines(bot_id=None, user="local", **page))["routines"] if r["id"] == task["id"])
                    self.assertEqual([run["output"] for run in row["recent_runs"]], read)
                self.assertNotIn("example", str(bot_routines.list_routines("local", True)), "the Content Studio and Kip read this one")


class StartupClock(RoutineCase):
    async def test_the_first_pass_after_a_restart_starts_the_answer_it_requeues_with_a_clock_that_moved(self):
        # The flake (2026-12-02): the pass read the time before the start-up sweep requeued the answer "now", so the
        # requeue was due a hair later than the pass's time and waited a whole tick. A coarse clock hid it most runs.
        task, item = await ResumeRaces.ask(self, "Fine clock")
        with patch.object(runner, "_spawn", lambda t, s: None):
            agent_service.answer_item(item["id"], "reply", "Blue.")
        runner._started_up.clear()
        clock = iter(range(10 ** 6))
        FakeBrain.script = [step("Used blue.", "completed")]
        with patch.object(runner, "_now", lambda: time.time() + next(clock) * 1e-3):
            await self.tick(task_id=task["id"])
        self.assertEqual(FakeBrain.started, 2, "the requeued answer ran in the same pass")
        self.assertIn("Blue.", FakeBrain.prompts[-1])


class StartSlotWindow(RoutineCase):
    async def test_a_run_that_takes_the_lock_while_a_resume_waits_for_a_slot_leaves_the_slot_free(self):
        FakeBrain.script = [step("Looked.\nNeeds input: which?", "needs-input")]
        task = self.routine("Window", {"kind": "interval", "every_minutes": 60})
        self.make_due(task["id"])
        await self.tick(task_id=task["id"])
        item = next(i for i in reports(self.bot["id"]) if i.get("resume"))
        with patch.object(runner, "START_CONCURRENCY", 1), patch.object(runner, "START_JITTER_SECONDS", 0.3):
            runner._gates.clear()
            gate = runner._start_gate()
            await gate.acquire()                       # every slot is in use, so the resume will wait, and jitter first
            FakeBrain.script = [step("Used blue.", "completed")]
            agent_service.answer_item(item["id"], "reply", "Blue.")
            await asyncio.sleep(0.05)
            lock = task_scheduler._lock(task["id"])
            await lock.acquire()                       # a scheduled run takes the routine's lock in the gap
            await asyncio.sleep(0.4)                   # the jitter is over; the resume is waiting for a slot
            gate.release()
            await asyncio.sleep(0.15)                  # it takes the slot, sees the lock held, and gives the slot back
            self.assertEqual(gate._value, 1, "the slot is free while the resume waits behind the lock")
            lock.release()
            await self.settle(task["id"])
        runner._gates.clear()
        self.assertIn("Blue.", FakeBrain.prompts[-1])


if __name__ == "__main__":
    unittest.main()
