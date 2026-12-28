"""Work a bot handed on and the person reviews: every way the app lets the person decide on it, through the real routes
(the room's Work card, the board, the Inbox, a reply on a channel). Each settles the step itself, not only its card (AR51),
and a result the asking bot had accepted is no longer accepted once the person sends it back (AR52).
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_person_review_doors.py"""
import asyncio
import json
import sys
import time
import unittest
import unittest.mock
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from scripts.test_person_review_turns import ME, RESULT, Brain, Case as Reviews, agent_handoff, agent_service, bot_assignments, \
    session_manager, settle, task_service  # noqa: E402
from scripts import test_bot_run_made as made  # noqa: E402
from core import host_features  # noqa: E402
from core.channels import agent_routing  # noqa: E402
from core.middleware import require_user  # noqa: E402
from services import bot_room_work  # noqa: E402
from routes import agent_routes, bot_attention_routes, bot_gaps_routes, bot_peer_routes, task_routes  # noqa: E402

app = FastAPI()
for routes in (bot_peer_routes, bot_gaps_routes, bot_attention_routes, task_routes, agent_routes):
    app.include_router(routes.router)
app.dependency_overrides[require_user] = lambda: ME
web = TestClient(app)
SECOND, NOTE = "A lantern for every road.", "Shorter, and no light."


class Doors(Reviews):
    # -- the doors: each is what one button (or one reply) sends -------------------------------------------------------

    def room(self, approve, note=NOTE):
        aid = self.node()["id"]
        return web.post(f"/api/bot-assignments/{aid}/review", json={"verdict": "approve"} if approve else {"verdict": "feedback", "text": note})

    def room_send_back(self, approve, note=NOTE):
        if approve:
            return self.room(True)
        return web.post(f"/api/bot-assignments/{self.node()['id']}/decline", json={"feedback": note})

    def board(self, approve, note=NOTE, **more):
        return web.post(f"/api/tasks/{self.cards(self.cole)['id']}/status",
                        json={"status": "done" if approve else "ready", "note": None if approve else note, **more})

    def inbox(self, approve, note=NOTE):
        row = self.row()
        return web.post(f"/api/bot-attention/inbox/{row['id']}/respond", json={
            "action": "approve" if approve else "reply", "text": "" if approve else note, "expected_revision": row["revision"]})

    def channel(self, approve, note=NOTE):
        code = f"Reply 'approve', or say what should change. [C-{self.cards(self.cole)['id'][:6]}]"
        self.said = agent_routing.answer_reply(code, "Approve." if approve else note)

    DOORS = ("room", "room_send_back", "board", "inbox", "channel")

    def cards(self, bot):
        return next(t for t in task_service.list_tasks() if t["agent_id"] == bot)

    # -- what they see -------------------------------------------------------------------------------------------------

    def row(self):
        return next((r for r in web.get("/api/bot-attention/inbox").json()["rows"] if r["id"] == "review:" + self.cards(self.cole)["id"]), None)

    def state(self):
        return web.get(f"/api/bot-assignments/{self.node()['id']}/state").json()

    def chip(self):
        return next(m["handoff_status"] for m in session_manager.get_session(self.chat())["messages"] if m.get("type") == "handoff")

    def press(self, door, approve, **more):
        out = getattr(self, door)(approve, **more)
        if out is not None:
            self.assertEqual(out.status_code, 200, out.text)
        return out

    def fresh(self, door):
        """The same job again for the next door."""
        self.anew()
        asyncio.run(self.start("I wait.", cole=(RESULT, SECOND)))
        self.assertEqual((self.node()["status"], self.node()["review"]["state"]), ("needs_input", "awaiting_person"), door)

    def again(self):
        asyncio.run(self.run_card(self.cole))

    # -- the tests ----------------------------------------------------------------------------------------------------

    def test_while_it_waits_the_person_is_the_one_to_act(self):
        self.fresh("")
        self.assertEqual(self.node()["origin"], "routine", "Nora's own work, not asked for in a chat")
        said = self.state()
        self.assertEqual((said["state"], said.get("blocked"), said.get("party")), ("review", None, {"kind": "person"}))
        drawn = bot_room_work._assignment(self.node())
        self.assertEqual((drawn["state"], drawn["blocked"]), ("review", None), "the room's Work card draws Approve for this")
        row = self.row()
        self.assertIsNotNone(row, "in the Inbox, whoever asked for the work")
        self.assertEqual((row["status"], row["bucket"], row["actions"]), ("open", "needs-you", ["approve", "reply", "open"]))
        self.assertIn(RESULT, row["body"])
        self.assertIn((self.cole, "agent.review"), [call.args[:2] for call in agent_service._announce.call_args_list], "and the person is told")

    def test_it_stays_in_the_inbox_as_long_as_it_waits(self):
        self.fresh("")
        card = self.cards(self.cole)
        card["created_at"] = card["updated_at"] = time.time() - 40 * 86400
        self.assertIsNotNone(self.row())

    def test_approve_settles_the_step(self):
        for door in self.DOORS:
            with self.subTest(door):
                self.fresh(door)
                self.press(door, True)
                node = self.node()
                self.assertEqual((node["status"], node["outcome"], node["review"]["state"], node["review"].get("by_person")),
                                 ("completed", "done", "accepted", True))
                self.assertEqual((self.cards(self.cole)["status"], self.chip(), self.state()["state"]), ("done", "done", "accepted"))
                self.assertEqual((self.row() or {}).get("status"), "resolved")
                self.assertIn("approved by the person", self.said_on_card().lower())

    def test_sent_back_the_second_result_comes_for_review_again(self):
        for door in self.DOORS:
            with self.subTest(door):
                self.fresh(door)
                self.press(door, False)
                node, card = self.node(), self.cards(self.cole)
                self.assertEqual((node["review"]["state"], node["review"]["rounds"], node["review"]["notes"]), ("revising", 1, [NOTE]))
                self.assertEqual((card["status"], self.chip()), ("ready", "revising"))
                self.assertIn(NOTE, next(c["text"] for c in reversed(card["comments"]) if c["kind"] == "feedback"))
                self.again()
                node = self.node()
                self.assertEqual((node["status"], node["review"]["state"], node["result"]), ("needs_input", "awaiting_person", SECOND))
                self.assertEqual((self.state()["state"], self.chip()), ("review", "needs_you"))
                self.assertIn(SECOND, self.row()["body"])
                self.press(door, True)
                self.assertEqual((self.node()["status"], self.row()["status"]), ("completed", "resolved"))

    def said_on_card(self):
        return " ".join(c["text"] for c in self.cards(self.cole)["comments"] if c["kind"] == "note")

    def test_a_note_from_the_board_or_the_inbox_is_still_a_correction_he_keeps(self):
        for door in ("board", "inbox", "channel"):
            with self.subTest(door):
                self.fresh(door)
                note = f"No light, says the {door}."
                self.press(door, False, note=note)
                self.assertIn(note, agent_service.read_memory(self.cole))

    def test_only_one_of_two_devices_decides(self):
        self.fresh("board")
        self.assertEqual(self.board(True, expect_status="blocked").status_code, 409, "it is not as this device saw it")
        self.assertEqual(self.node()["review"]["state"], "awaiting_person")
        self.press("board", False, expect_status="review")
        late = self.board(True, expect_status="review")
        self.assertEqual(late.status_code, 409)
        self.assertEqual((self.node()["review"]["state"], self.node()["status"]), ("revising", "revising"))

    def test_sending_back_from_the_board_needs_a_word(self):
        self.fresh("board")
        out = self.board(False, note="")
        self.assertEqual((out.status_code, "what to change" in out.text), (422, True), out.text)
        self.assertEqual((self.node()["review"]["state"], self.cards(self.cole)["status"]), ("awaiting_person", "review"))

    def test_put_aside_on_the_board_it_comes_back_for_review(self):
        self.fresh("board")
        self.assertEqual(web.post(f"/api/tasks/{self.cards(self.cole)['id']}/status", json={"status": "backlog"}).status_code, 200)
        self.assertNotEqual(self.node()["review"].get("state"), "awaiting_person")
        self.assertEqual(self.state()["state"], "ready")
        self.assertEqual(web.post(f"/api/tasks/{self.cards(self.cole)['id']}/status", json={"status": "ready"}).status_code, 200)
        self.again()
        self.assertEqual((self.node()["review"]["state"], self.node()["result"]), ("awaiting_person", SECOND))

    def test_put_aside_and_then_done_on_the_board_is_a_yes(self):
        self.fresh("board")
        web.post(f"/api/tasks/{self.cards(self.cole)['id']}/status", json={"status": "backlog"})
        self.press("board", True)
        self.assertEqual((self.node()["status"], self.node()["outcome"], self.chip()), ("completed", "done", "done"))

    def test_work_the_asking_bot_reviews_stays_its_own(self):
        """Not marked for the person: no Inbox row, no word to them, and the state names the bot."""
        async def go():
            await self.start("REVIEW: ACCEPT", person=False)
        with unittest.mock.patch.object(agent_handoff, "schedule_review"):
            agent_service._announce.reset_mock()
            asyncio.run(go())
        self.assertEqual(self.node()["status"], "reviewing")
        self.assertIsNone(self.row())
        self.assertNotIn((self.cole, "agent.review"), [call.args[:2] for call in agent_service._announce.call_args_list])
        self.assertEqual((self.state()["state"], self.state()["party"]), ("review", {"kind": "bot", "bot_id": self.nora}))


class Clock(Doors):
    """A job is stopped when nothing has moved for four hours, and a queued step after a day. The person's own time does not
    count (AR50)."""

    def later(self, hours):
        """That much time goes by."""
        with bot_assignments._db() as db:
            db.execute("UPDATE budgets SET progress_at=progress_at-?", (hours * 3600,))
            for row in bot_assignments._rows(db):
                row["created_at"] -= hours * 3600
                db.execute("UPDATE assignments SET payload=? WHERE id=?", (json.dumps({**row, "updated_at": row["updated_at"] - hours * 3600}), row["id"]))

    def one_pass(self):
        async def go():
            await agent_handoff.wake_batches()
            await settle()
        asyncio.run(go())

    def budget(self):
        root = self.node()["root_id"]
        with bot_assignments._db() as db:
            return dict(db.execute("SELECT * FROM budgets WHERE root_id=?", (root,)).fetchone())

    def test_sent_back_after_a_long_wait_the_job_goes_on(self):
        for hours in (5, 30):
            for door in self.DOORS:
                with self.subTest(door, hours=hours):
                    self.fresh(door)
                    self.later(hours)
                    self.one_pass()
                    before = self.budget()
                    self.press(door, False)
                    self.one_pass()
                    self.assertEqual((self.node()["status"], self.cards(self.cole)["status"]), ("revising", "ready"))
                    self.assertEqual([self.budget()[k] for k in ("requests", "executions", "wakes")],
                                     [before[k] for k in ("requests", "executions", "wakes")], "time, not more turns")
                    self.again()
                    self.assertEqual(self.node()["review"]["state"], "awaiting_person")

    def test_nobody_decides_and_nothing_moves_still_stops_it(self):
        self.fresh("")
        self.press("board", False)
        self.later(5)
        self.one_pass()
        self.assertEqual((self.node()["status"], self.node()["outcome"]), ("cancelled", "stalled"))

    def test_given_to_another_bot_after_a_long_wait_the_job_goes_on(self):
        ada = agent_service.create("Ada", role="Ada")["id"]
        self.addCleanup(lambda: (task_service.delete_agent_work(ada), agent_service.delete(ada)))
        self.fresh("")
        self.later(30)
        out = web.post(f"/api/bot-assignments/{self.node()['id']}/reassign", json={"to_bot_id": ada, "review_handoff": True})
        self.assertEqual(out.status_code, 200, out.text)
        self.one_pass()
        self.assertEqual((self.node(ada)["status"], self.cards(ada)["status"]), ("queued", "ready"))

    def asks(self, nora):
        """Cole asks; `nora` is what she does with the question."""
        async def question(call):
            await call("agent_ask", {"question": "Which town?", "context": "Two were named."})
            return "I wait for the town."

        async def go():
            await self.start(nora, "Done.", cole=(question, RESULT), person=False)
            await agent_handoff.wake_questions()
            await settle()
        asyncio.run(go())
        self.assertEqual((self.node()["status"], self.node()["question"]), ("needs_input", "Which town?"))

    def item(self):
        return next(i for i in agent_service.inbox(self.cole) if i["kind"] == "question")

    def test_a_question_answered_after_a_long_wait_the_job_goes_on(self):
        async def passes_on(call):
            await call("agent_answer_assignment", {"question_id": self.item()["id"], "escalate": True})
        for hours in (5, 30):
            for door in ("inbox", "agents", "channel"):
                with self.subTest(door, hours=hours):
                    for bot in (self.nora, self.cole):
                        task_service.delete_agent_work(bot)
                        agent_service._inbox[:] = [i for i in agent_service._inbox if i["agent_id"] != bot]
                    self.asks(passes_on)
                    up = next(i for i in agent_service.inbox(self.nora) if i.get("escalates_item_id"))
                    self.later(hours)
                    self.one_pass()
                    if door == "inbox":
                        row = next(r for r in web.get("/api/bot-attention/inbox").json()["rows"] if r["id"] == "item:" + up["id"])
                        out = web.post(f"/api/bot-attention/inbox/{row['id']}/respond",
                                       json={"action": "reply", "text": "Harbour.", "expected_revision": row["revision"]})
                        self.assertEqual(out.status_code, 200, out.text)
                    elif door == "agents":
                        self.assertEqual(web.post(f"/api/agents/inbox/{up['id']}/answer", json={"choice": "reply", "text": "Harbour."}).status_code, 200)
                    else:
                        agent_routing.answer_reply(f"Reply. [N-{up['id'][:6]}]", "Harbour.")
                    self.one_pass()
                    self.assertEqual((self.node()["status"], self.cards(self.cole)["status"]), ("queued", "ready"))

    def test_a_bots_own_answer_does_not_renew_the_job(self):
        """Bots that only talk to each other must not keep a job alive."""
        self.asks("I think about it.")
        self.later(3)
        before = self.budget()["progress_at"]
        self.assertIn("run again", agent_handoff.answer_question(self.nora, self.item()["id"], "Harbour."))
        self.assertEqual(self.budget()["progress_at"], before)


class TakenBack(Doors):
    """Nora accepted Cole's cover; before her last turn (another teammate still works) the person sends the card back."""
    cover, show = made.AcceptedResults.cover, made.AcceptedResults.show

    def setUp(self):
        super().setUp()
        for patcher in (unittest.mock.patch.dict(host_features.FEATURES, {made.bot_run_made.FEATURE: True}),
                        unittest.mock.patch.object(agent_handoff, "schedule_wake")):       # her last turn comes when `last_turn` says so
            patcher.start()
            self.addCleanup(patcher.stop)

    def accepted(self):
        self.anew()
        for design in made.design_store.designs_for_chat(f"agent:{self.cole}"):
            made.design_store.delete(design["id"])

        async def last(call):
            self.prompt = Brain.prompt
            self.said = await call("video_add_image", {"video_id": made.AcceptedResults.made(self)[0],
                                                       "source": {"design_id": self.design, "asset": self.first}})

        async def go():
            Brain.turns = {self.nora: [self.make_and_ask, made.ACCEPT, last], self.cole: [self.cover, "Here it is again."]}
            self.card = task_service.create_task("Launch film", "Make it.", "card", status="ready", agent_id=self.nora, owner_user=ME)
            await self.run_card(self.nora)
            await self.run_card(self.cole)
            await agent_handoff.review_pending()
            await settle()
        asyncio.run(go())
        self.assertEqual((self.node()["status"], self.node()["review"]["state"]), ("completed", "accepted"))
        self.assertTrue(self.node()["review"]["handed_in"])

    def last_turn(self):
        async def go():
            await agent_handoff.wake_batches(time.time() + 31 * 60)     # it does not wait for the others longer than that
            await settle()
        self.said = None
        asyncio.run(go())
        self.assertIsNotNone(self.said, "she had her last turn")

    def test_left_alone_the_picture_may_be_copied(self):
        self.accepted()
        self.last_turn()
        self.assertIn("Image copied", self.said)
        self.assertIn(self.first, self.prompt)

    def test_sent_back_the_picture_may_not_be_copied(self):
        for again in (False, True):
            for door in ("board", "inbox", "channel"):
                with self.subTest(door, finished_again=again):
                    self.accepted()
                    if door == "inbox":
                        # Only a card's own job lets its bot copy, and the Inbox shows such a result to nobody while a bot
                        # reviews it. Shown all the same, it takes the yes back like the others.
                        card = self.cards(self.cole)["id"]
                        self.assertIsNone(self.row())
                        self.assertEqual(web.post(f"/api/bot-attention/inbox/review:{card}/respond", json={
                            "action": "reply", "text": NOTE, "expected_revision": "as it was"}).status_code, 404)
                        with unittest.mock.patch.object(agent_handoff, "delegated_by_bot", return_value=False):
                            self.press(door, False)
                    else:
                        self.press(door, False)
                    self.assertEqual(self.cards(self.cole)["status"], "ready")
                    if again:
                        self.again()
                        self.assertEqual(self.cards(self.cole)["status"], "review")
                    self.last_turn()
                    self.assertIn("Not run", self.said)
                    self.assertNotIn(self.first, self.prompt, "nor is she told of it")

    def test_sent_back_during_her_last_turn_it_may_not_be_copied(self):
        self.accepted()
        turns, at = Brain.turns[self.nora], []

        async def last(call, planned=turns[-1]):
            at.append(await asyncio.to_thread(self.press, "board", False))
            await planned(call)
        turns[-1] = last
        self.last_turn()
        self.assertTrue(at)
        self.assertIn("Not run", self.said)

    def test_approved_by_the_person_too_it_may_be_copied(self):
        self.accepted()
        self.press("board", True)
        self.last_turn()
        self.assertIn("Image copied", self.said)


# The doors themselves are tested once, above.
for group in (Clock, TakenBack):
    for name in [n for n in dir(Doors) if n.startswith("test_") and n not in vars(group)]:
        setattr(group, name, None)
del group       # or its tests would be found twice

if __name__ == "__main__":
    unittest.main(verbosity=1)
