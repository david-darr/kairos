"""A yes from the Inbox really starts what it is for (AR1, AR2, AR3, AR13, AR14): through POST /api/bot-attention/inbox/{ident}/respond,
in a conversation that already has messages. The route was a plain def, which runs where no turn can start: the yes left
"I approved the step..." with no turn, the queue paused and a "running" entry on the phone. Only the model is a stand-in.

Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_inbox_answers_start.py
"""
import asyncio
import sys
import types
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi import FastAPI, HTTPException

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_full_autonomy_gate as base  # noqa: E402

from core import mobile_activity, safety_controls, task_scheduler  # noqa: E402
from core.middleware import require_user  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes import bot_attention_routes, bot_card_routes  # noqa: E402
from services import (bot_attention, bot_chat_service, bot_spend, chat_card_inbox, chat_live, chat_service, parked_steps,  # noqa: E402
                      swarm_service, task_park)
from services.agent_service import agent_service  # noqa: E402
from services.task_service import task_service  # noqa: E402

NOTE = {"note_id": "n1"}
CARRY_ON = parked_steps._carry_on       # the shared fixture puts a stand-in in its place


class InboxCase(base.GateCase):
    def setUp(self):
        super().setUp()
        self.turns = []

        async def turn(sid, run, *_):
            run["_started"] = True
            self.turns.append((sid, run["prompt"]))
            chat_service.release_session(sid)
            mobile_activity.publish(run["turnId"], {}, "completed")
            chat_live._finish(sid, run, "done")
        for item in (patch.object(parked_steps, "_carry_on", CARRY_ON), patch.object(chat_live, "_run", turn)):
            item.start()
            self.addCleanup(item.stop)
        self.app = FastAPI()
        self.app.include_router(bot_attention_routes.router)
        self.app.include_router(bot_card_routes.router)
        self.app.dependency_overrides[require_user] = lambda: "local"

    async def post(self, path, body):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app, raise_app_exceptions=False), base_url="http://kairos") as client:
            answer = await client.post(path, json=body)
        for _ in range(20):     # what the answer started gets its turn on the loop
            await asyncio.sleep(0)
        return answer

    def row(self, ident):
        return next((r for r in bot_attention.inbox("local")["rows"] if r["id"] == ident and r["status"] == "open"), None)

    async def yes(self, ident, action="allow", **more):
        row = self.row(ident)
        self.assertIsNotNone(row, "it waits in the Inbox")
        return await self.post(f"/api/bot-attention/inbox/{ident}/respond", {"action": action, "expected_revision": row["revision"], **more})

    def talk(self, sid):
        session_manager.append_message(sid, "user", "Tidy up my notes")
        session_manager.append_message(sid, "assistant", "One of them needs your OK.")

    def park(self):
        self.talk(self.sid)
        row, _ = parked_steps.park(owner="local", bot_id=self.bot, thread_id=self.sid, tool="delete_note", arguments=dict(NOTE),
                                   title="Delete a note", description="", row_id="delete")
        return row["id"]

    def settled(self, sid):
        """Nothing is left paused, running or held."""
        self.assertFalse((session_manager.get_session(sid).get("thread") or {}).get("queue_paused"), "the queue is not paused")
        self.assertEqual(mobile_activity.list_runs("local", session_id=sid), [], "no running entry on the phone")
        self.assertFalse(chat_service.is_busy(sid))


def at_the_cap():
    def check(bot_id, now=None):
        if bot_id:      # the cap is on what bots spend
            raise bot_spend.SpendCap()
    return patch.object(bot_spend, "check", check)


def cannot_start():
    """The turn itself cannot be created, after the message was saved."""
    def refuse(coroutine, *_, **__):
        coroutine.close()
        raise OSError("no room")
    return patch.object(chat_live, "asyncio", types.SimpleNamespace(**{**vars(asyncio), "create_task": refuse}))


class AYesStarts(InboxCase):
    async def test_a_bots_parked_step(self):
        ident = self.park()
        answer = await self.yes("step:" + ident)
        self.assertEqual(answer.status_code, 200, answer.text)
        self.assertEqual([sid for sid, _ in self.turns], [self.sid])
        self.assertIn("I approved the step you parked: Delete a note", self.turns[0][1])
        self.settled(self.sid)
        self.assertIsNone(self.row("step:" + ident))

    async def busy_yes(self):
        """A yes while the bot is replying there: taken, and queued behind that reply."""
        ident = self.park()
        chat_service.claim_session(self.sid)
        answer = await self.yes("step:" + ident)
        self.assertEqual(answer.status_code, 200, answer.text)
        self.assertEqual(self.turns, [], "nothing starts over the reply that is going")
        self.assertIsNone(self.row("step:" + ident))
        chat_service.release_session(self.sid)

    def queue(self):
        return bot_chat_service.queue_view("local", self.sid)

    async def drained(self):
        await bot_chat_service.drain(self.bot)      # what the end of that reply does
        for _ in range(20):
            await asyncio.sleep(0)

    async def test_a_yes_while_the_conversation_is_busy_starts_after_that_reply(self):
        await self.busy_yes()
        self.assertEqual(len(self.queue()["items"]), 1)
        await self.drained()
        self.assertEqual([sid for sid, _ in self.turns], [self.sid])
        self.assertIn("I approved the step you parked: Delete a note", self.turns[0][1])
        self.assertTrue(parked_steps.approved(self.bot, "delete_note", NOTE))
        await self.drained()
        self.assertEqual(len(self.turns), 1, "once")

    async def test_what_was_queued_before_the_cap_waits_with_the_reason(self):
        await self.busy_yes()
        with at_the_cap():
            for _ in range(2):
                await self.drained()
            self.assertEqual(self.turns, [])
            queue = self.queue()
            self.assertEqual((len(queue["items"]), queue["paused"]), (1, True), "it is still there, with Resume")
            said = [m for m in session_manager.get_session(self.sid)["messages"] if "spend cap is reached" in m["content"]]
            self.assertEqual([bool(m.get("display_only")) for m in said], [True], "said once, and not to the model")
            with self.assertRaises(HTTPException) as early:
                await bot_chat_service.queue_resume("local", self.sid)
            self.assertEqual(early.exception.status_code, 409)
            self.assertTrue(self.queue()["paused"])
            with self.assertRaises(HTTPException):
                await bot_chat_service.queue_steer("local", self.sid, queue["items"][0]["id"], {"queue_revision": queue["revision"]})
        await bot_chat_service.queue_resume("local", self.sid)
        await self.drained()
        self.assertEqual([sid for sid, _ in self.turns], [self.sid])

    async def test_an_expired_card_of_a_chat(self):
        sid = session_manager.create_session(title="Billing", owner_user="local")["id"]
        self.talk(sid)
        kept = chat_card_inbox.keep(session_id=sid, tool="send_email", arguments={"to": "a@example.com"}, title="Send the invoice")
        answer = await self.yes("expired:" + kept["id"])
        self.assertEqual(answer.status_code, 200, answer.text)
        self.assertEqual([s for s, _ in self.turns], [sid])
        self.settled(sid)

    async def test_a_parked_task(self):
        task = task_service.create_task("Weekly mail", "Send it", "interval", interval_seconds=3600)
        ran = []

        async def run(started, source, wait=False):
            ran.append((started["id"], source))
            return True
        kept = task_park.park(task_id=task["id"], owner="local", tool="send_email", arguments={"to": "a@example.com"}, title="Send it")
        with patch.object(task_scheduler, "start_run", run):
            answer = await self.yes("parked:" + kept["id"])
        self.assertEqual(answer.status_code, 200, answer.text)
        self.assertEqual(ran, [(task["id"], "answer")])

    async def test_a_goals_question(self):
        goal = task_service.create_task("Watch prices", "Look", "interval", interval_seconds=3600)
        item = agent_service.add_item(self.bot, "question", "Which list?", "Blue or red?")
        item["task_id"] = goal["id"]
        ran = []

        async def run(started, source, wait=False):
            ran.append((started["id"], source))
            return True
        with patch.object(task_scheduler, "start_run", run), patch.object(task_scheduler, "agent_may_run", lambda _: True):
            answer = await self.yes("item:" + item["id"], "reply", text="Blue")
        self.assertEqual(answer.status_code, 200, answer.text)
        self.assertEqual(ran, [(goal["id"], "answer")])

    async def test_a_teams_question(self):
        told = []

        async def deliver(team_id, text):
            told.append((team_id, text))
        team = types.SimpleNamespace(status=lambda: {"available": True}, store=types.SimpleNamespace(get_system=lambda _: {}), answer=deliver)
        item = agent_service.add_item(self.bot, "question", "Which list?", "Blue or red?", team_id="t1")
        with patch.object(swarm_service, "current", team):
            answer = await self.yes("item:" + item["id"], "reply", text="Blue")
        self.assertEqual(answer.status_code, 200, answer.text)
        self.assertEqual(told, [("t1", "Blue")])

    async def test_two_presses_start_it_once(self):
        ident = "step:" + self.park()
        revision = self.row(ident)["revision"]
        path, body = f"/api/bot-attention/inbox/{ident}/respond", {"action": "allow", "expected_revision": revision}
        codes = sorted(a.status_code for a in await asyncio.gather(self.post(path, body), self.post(path, body)))
        self.assertEqual(codes, [200, 409])
        self.assertEqual(len(self.turns), 1)

    async def test_a_report_that_changed_while_it_was_read_is_not_answered(self):
        item = agent_service.add_item(self.bot, "report", "Prices", "Same as before", routine_id="r1")
        real = bot_attention._open_row

        def slow(*args):
            row = real(*args)
            item["run_count"] = 2       # its routine ran again between the look and the answer
            return row
        with patch.object(bot_attention, "_open_row", slow):
            answer = await self.yes("item:" + item["id"], "reply", text="Thanks")
        self.assertEqual(answer.status_code, 409)
        self.assertEqual(item["status"], "open")


class AYesThatCannotStart(InboxCase):
    async def test_a_bots_step_waits_again_and_the_next_yes_works(self):
        ident = self.park()
        with cannot_start(), self.assertLogs("services.parked_steps", "ERROR"):
            answer = await self.yes("step:" + ident)
        self.assertEqual(answer.status_code, 409)
        self.assertIn("nothing ran", answer.json()["detail"])
        self.settled(self.sid)
        self.assertFalse(parked_steps.approved(self.bot, "delete_note", NOTE), "no yes is left behind")
        last = session_manager.get_session(self.sid)["messages"][-1]
        self.assertIn("could not start", last["content"])
        self.assertTrue(last["display_only"])
        self.assertEqual((await self.yes("step:" + ident)).status_code, 200)
        self.assertEqual([sid for sid, _ in self.turns], [self.sid])
        self.assertIn("n1", parked_steps.details(self.bot, {"send_id": f"parked-{ident}.1"}), "the step's own details go with it")

    async def test_the_card_in_the_conversation_says_so_too(self):
        ident = self.park()
        with cannot_start(), self.assertLogs("services.parked_steps", "ERROR"):
            answer = await self.post(f"/api/bot-cards/{parked_steps.CARD}{ident}/respond", {"action": "allow"})
        self.assertEqual(answer.status_code, 409)
        self.assertEqual([c["status"] for c in parked_steps.cards_for("local", self.sid)], ["pending"])
        self.settled(self.sid)

    async def test_an_expired_card_waits_again(self):
        sid = session_manager.create_session(title="Billing", owner_user="local")["id"]
        self.talk(sid)
        kept = chat_card_inbox.keep(session_id=sid, tool="send_email", arguments={"to": "b@example.com"}, title="Send the invoice")
        with cannot_start(), self.assertLogs("services.chat_card_inbox", "ERROR"):
            answer = await self.yes("expired:" + kept["id"])
        self.assertEqual(answer.status_code, 409)
        self.settled(sid)
        self.assertIn("could not start", session_manager.get_session(sid)["messages"][-1]["content"])
        self.assertFalse(chat_card_inbox.consume(sid, "send_email", {"to": "b@example.com"}))
        self.assertEqual((await self.yes("expired:" + kept["id"])).status_code, 200)

    async def test_a_parked_task_waits_again(self):
        task = task_service.create_task("Weekly mail", "Send it", "interval", interval_seconds=3600)
        kept = task_park.park(task_id=task["id"], owner="local", tool="send_email", arguments={"to": "b@example.com"}, title="Send it")
        with patch.object(task_scheduler, "start_in_background", side_effect=RuntimeError("closing")), \
                self.assertLogs("services.task_park", "ERROR"):
            answer = await self.yes("parked:" + kept["id"])
        self.assertEqual(answer.status_code, 409)
        self.assertIsNotNone(self.row("parked:" + kept["id"]))
        self.assertFalse(task_park.consume(task["id"], "send_email", {"to": "b@example.com"}))

    async def test_at_the_months_spend_cap_nothing_starts_and_the_step_waits(self):
        ident = self.park()
        with at_the_cap():
            answer = await self.yes("step:" + ident)
            self.assertEqual(answer.status_code, 409)
            self.assertIn("spend cap", answer.json()["detail"])
            self.assertEqual(self.turns, [])
            self.assertIsNotNone(self.row("step:" + ident))
            self.assertEqual((await self.yes("step:" + ident, "deny")).status_code, 200, "a no needs no money")


class NothingMayStart(InboxCase):
    """AR13: said before the answer is taken, which waits on; and the same answer works afterwards."""
    async def refused_then_taken(self, ident, action, held, words, waits, **more):
        ran = []

        async def run(started, source, wait=False):
            ran.append(source)
            return True
        with patch.object(task_scheduler, "start_run", run):
            with held:
                answer = await self.yes(ident, action, **more)
                self.assertEqual(answer.status_code, 409, answer.text)
                self.assertIn(words, answer.json()["detail"])
                self.assertIn(waits, answer.json()["detail"])
                self.assertIsNotNone(self.row(ident))
                self.assertEqual(ran, [])
            self.assertEqual((await self.yes(ident, action, **more)).status_code, 200)
        self.assertEqual(ran, ["answer"])

    def parked_task(self, agent=None):
        task = task_service.create_task("Weekly mail", "Send it", "interval", interval_seconds=3600)
        task["agent_id"] = agent
        kept = task_park.park(task_id=task["id"], owner="local", tool="send_email", arguments={"to": task["id"]}, title="Send it")
        return "parked:" + kept["id"]

    def question(self, **more):
        goal = task_service.create_task("Watch prices", "Look", "interval", interval_seconds=3600)
        goal["agent_id"] = self.bot
        item = agent_service.add_item(self.bot, "question", "Which list?", "Blue or red?")
        item["task_id"] = goal["id"]
        return item

    def stopped(self):
        return patch.object(safety_controls, "halted", lambda *_: "Everything is stopped.")

    async def test_a_parked_task(self):
        await self.refused_then_taken(self.parked_task(self.bot), "allow", at_the_cap(), "This month's spend cap is reached, so the bot cannot start.",
                                      "The step keeps waiting.")
        await self.refused_then_taken(self.parked_task(), "allow", self.stopped(), "Everything is stopped.", "The step keeps waiting.")
        off = patch.object(agent_service, "can_run", lambda *_: (False, "Pia is turned off"))
        await self.refused_then_taken(self.parked_task(self.bot), "allow", off, "Nothing ran: Pia is turned off.", "The step keeps waiting.")

    async def test_a_plain_task_has_no_bot_and_no_cap(self):
        ran = []

        async def run(started, source, wait=False):
            ran.append(source)
        with at_the_cap(), patch.object(task_scheduler, "start_run", run):
            self.assertEqual((await self.yes(self.parked_task())).status_code, 200)
        self.assertEqual(ran, ["answer"])

    async def test_a_goals_question(self):
        for held, words in ((at_the_cap(), "This month's spend cap is reached, so the bot cannot start."), (self.stopped(), "Everything is stopped.")):
            await self.refused_then_taken("item:" + self.question()["id"], "reply", held, words, "The question keeps waiting.", text="Blue")

    async def test_a_question_another_bot_passed_on(self):
        below = self.question()
        above = agent_service.add_item(self.bot, "question", "Which list?", "Blue or red?")
        above["escalates_item_id"] = below["id"]
        await self.refused_then_taken("item:" + above["id"], "reply", at_the_cap(), "spend cap", "The question keeps waiting.", text="Blue")
        self.assertEqual((above["status"], below["status"]), ("answered", "answered"))

    async def test_a_goal_whose_bot_is_off_says_that_nothing_runs_now(self):
        item = self.question()
        with patch.object(agent_service, "can_run", lambda *_: (False, "Pia is turned off")):
            answer = await self.yes("item:" + item["id"], "reply", text="Blue")
        self.assertEqual((answer.status_code, item["status"]), (200, "answered"), "the answer is kept for its next run")
        self.assertIn("did not carry on (Pia is turned off)", answer.json()["result"])

    async def test_a_dismissal_and_a_no_need_nothing(self):
        with at_the_cap():
            self.assertEqual((await self.yes(self.parked_task(self.bot), "deny")).status_code, 200)
            item = self.question()
            self.assertEqual((await self.yes("item:" + item["id"], "close")).status_code, 200)
        self.assertEqual(item["status"], "dismissed")


if __name__ == "__main__":
    unittest.main(verbosity=2)
