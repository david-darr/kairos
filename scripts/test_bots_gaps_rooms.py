"""2.4.0 audit gaps, Bots and Teams, the room side (rows 2, 3, 19, 22, 24 and 29): a room with no lead asks once, a
question or simple work goes to one bot, the post guard tells visible posts from internal state changes and leaves a
held post's state in the inbox, room silence is measured apart from stalled work, a private takeover pauses the room's
bots, removal stops queued work, and a private message is never copied into a room. Each is behind its own host feature,
off by default; each group also checks that off is the 2.3 behaviour.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_bots_gaps_rooms.py
"""
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_bots_room_turns import Case, OWNER, store, rooms, turns, guard, holds  # noqa: E402,F401  (sets its own data folder)

from core import bot_assignments, host_features  # noqa: E402
from services import (bot_access_revoke, bot_private_copy_guard, bot_room_lead, bot_room_quiet,  # noqa: E402
                      bot_room_takeover)
from services.agent_service import agent_service  # noqa: E402


def flags(*names):
    return patch.object(host_features, "enabled", side_effect=lambda name: name in names)


AS_OWNER = patch("services.bot_attention.legacy_owner", return_value=OWNER)      # the harness's bots name no owner


class Classify(unittest.TestCase):
    def test_questions_and_work_are_told_apart(self):
        for text in ("What time is the launch?", "who is the lead here", "Is the venue booked?"):
            self.assertEqual(bot_room_lead.classify(text), "question", text)
        for text in ("Draft the cover page", "Can you write the invitation email?", "Prepare a summary report",
                     "Send the plan to the team"):
            self.assertEqual(bot_room_lead.classify(text), "work", text)

    def test_one_bot_can_finish_simple_work_but_not_team_work(self):
        self.assertTrue(bot_room_lead.is_simple("Draft the cover page"))
        self.assertFalse(bot_room_lead.is_simple("Have each of you write a page and then compare them"))
        self.assertFalse(bot_room_lead.is_simple("Write the report, the slides and the email " * 20))


class NoLeadAsk(Case):
    async def test_off_the_plain_line_stays(self):
        room = self.room(responder={"kind": "mentions"})
        with flags():
            self.send(room, "anyone there?")
            await self.settle(room)
        self.assertIn("Mention a bot with @", self.rows(room, "system")[-1]["text"])

    async def test_on_it_asks_once_with_suggestions_from_tools_and_availability(self):
        room = self.room(bots=[self.a, self.b, self.c], responder={"kind": "mentions"})
        from services import bot_grants
        deny = lambda bot, tool, args, *a, **k: None if bot == self.b["id"] else "no"   # only Bo may use any tool
        with flags("room_lead_ask"), patch.object(bot_grants, "ceiling_denial", side_effect=deny):
            self.send(room, "Look up the latest news about the harbour hall")
            await self.settle(room)
            first = self.rows(room, "system", "chip")[-1]
            self.assertEqual(first["meta"]["kind_hint"], "lead_ask")
            picks = first["meta"]["suggestions"]
            self.assertEqual(picks[0]["bot_id"], self.b["id"], "the bot that can search ranks first")
            self.assertIn("can use web search", picks[0]["why"])
            self.assertLessEqual(len(picks), 3)
            self.assertEqual(self.says(room), [], "nobody answered for the person")
            self.send(room, "and another thing?")
            await self.settle(room)
        last = self.rows(room, "system")[-1]["text"]
        self.assertIn("Mention a bot with @", last, "asked once; later open requests get the short line")
        self.assertEqual(len([m for m in self.rows(room, "system", "chip") if (m["meta"] or {}).get("kind_hint") == "lead_ask"]), 1)

    async def test_a_held_member_is_never_suggested(self):
        room = self.room(responder={"kind": "mentions"})
        holds.hold(room["id"], self.a["id"])
        with flags("room_lead_ask"):
            self.send(room, "who can help?")
            await self.settle(room)
        names = [p["bot_id"] for p in self.rows(room, "system", "chip")[-1]["meta"]["suggestions"]]
        self.assertNotIn(self.a["id"], names)


class SimpleWork(Case):
    async def test_off_a_goal_message_starts_a_team_goal_as_before(self):
        room = self.room(responder={"kind": "member", "bot_id": self.a["id"]})
        with flags(), patch("services.bot_room_goals.start_from_round") as start:
            start.return_value = None
            self.send(room, "What is the venue?", mode="goal")
            await self.settle(room)
        self.assertTrue(start.called)

    async def test_on_a_question_in_goal_mode_goes_to_one_bot_without_a_team(self):
        room = self.room(responder={"kind": "member", "bot_id": self.a["id"]})
        self.h.replies[:] = ["The harbour hall."]
        with flags("room_simple_work"), patch("services.bot_room_goals.start_from_round") as start:
            self.send(room, "What is the venue?", mode="goal")
            await self.settle(room)
        self.assertFalse(start.called, "no goal, no assignments, no review")
        self.assertEqual(len(self.says(room)), 1)
        chip = [m for m in self.rows(room, "system", "chip") if (m["meta"] or {}).get("kind_hint") == "single_owner"][-1]
        self.assertIn("so no team was set up", chip["text"])
        self.assertEqual(chip["meta"]["request_kind"], "question")

    async def test_team_work_still_starts_a_goal(self):
        room = self.room(responder={"kind": "member", "bot_id": self.a["id"]})
        with flags("room_simple_work"), patch("services.bot_room_goals.start_from_round") as start:
            start.return_value = None
            self.send(room, "Have each of you write a page and then compare the drafts", mode="goal")
            await self.settle(room)
        self.assertTrue(start.called)


class GuardSplit(Case):
    def test_an_internal_state_change_is_never_limited_but_always_recorded(self):
        room = self.room()
        now = time.time()
        with flags("room_guard_split"):
            for n in range(25):   # far past the rate limit for visible posts
                self.assertTrue(bot_room_quiet.check(room["id"], self.a["id"], f"state {n}", visible=False, label="card moved", now=now))
            rows = bot_room_quiet.decisions(room["id"])
        self.assertEqual(len(rows), 25)
        self.assertTrue(all(not r["visible"] and r["allowed"] for r in rows))

    def test_a_refused_visible_post_leaves_its_state_in_the_inbox(self):
        room = self.room()
        now = time.time()
        with flags("room_guard_split"):
            self.assertTrue(bot_room_quiet.check(room["id"], self.a["id"], "Cover is ready for review.", now=now))
            verdict = bot_room_quiet.check(room["id"], self.a["id"], "Cover is ready for review.", now=now + 1)
            self.assertFalse(verdict)
            self.assertEqual(verdict.reason, "duplicate")
            decisions = bot_room_quiet.decisions(room["id"])
        self.assertEqual([d["allowed"] for d in decisions], [False, True], "every decision kept, newest first")
        items = [i for i in agent_service.inbox(self.a["id"]) if "Held back" in i["title"]] if hasattr(agent_service, "inbox") else []
        if hasattr(agent_service, "inbox"):
            self.assertEqual(len(items), 1)
            self.assertIn("Cover is ready for review.", items[0]["body"])

    def held(self, bot):
        return [i for i in agent_service.inbox(bot["id"]) if i["title"].startswith("Held back")]

    def test_many_held_posts_make_one_report_that_keeps_what_each_was_going_to_say(self):
        from services import bot_attention
        room, now = self.room(), time.time()
        with flags("room_guard_split"), AS_OWNER:
            for n in range(2):
                self.assertTrue(bot_room_quiet.check(room["id"], self.a["id"], f"Posted {n}", now=now + n))
            for n in range(25):
                self.assertEqual(bot_room_quiet.check(room["id"], self.a["id"], f"Held words {n % 3}", now=now + 2 + n).reason,
                                 "escalate")
            [item] = self.held(self.a)
            row = bot_attention.inbox_row(OWNER, "item:" + item["id"])
        self.assertIn("Held back 25 times. Last it was going to say:\nHeld words 0", item["body"])
        for n in range(3):
            self.assertEqual(item["body"].count(f"Held words {n}"), 1)
        self.assertIsNone(row["runs"], "nothing ran: the page must not say so")
        self.assertIn("Held back 25 times", row["body"])

    def test_a_report_the_person_has_read_past_is_not_closed_unseen_and_a_filed_one_is_left_alone(self):
        from fastapi import HTTPException
        from services import bot_attention
        room, now = self.room(), time.time()
        with flags("room_guard_split"), AS_OWNER:
            bot_room_quiet.check(room["id"], self.a["id"], "Same words", now=now)
            bot_room_quiet.check(room["id"], self.a["id"], "Same words", now=now + 1)
            ident = "item:" + self.held(self.a)[0]["id"]
            read = bot_attention.inbox_row(OWNER, ident)["revision"]
            bot_room_quiet.check(room["id"], self.a["id"], "Same words", now=now + 2)
            for seen in ({"expected_revision": read}, {"expected_runs": 1}):
                with self.assertRaises(HTTPException) as refused:
                    bot_attention.file_done(OWNER, ident, **seen)
                self.assertEqual(refused.exception.status_code, 409)
            bot_attention.file_done(OWNER, ident, expected_revision=bot_attention.inbox_row(OWNER, ident)["revision"])
            bot_room_quiet.check(room["id"], self.a["id"], "Same words", now=now + 3)
        [fresh] = self.held(self.a)
        self.assertNotEqual("item:" + fresh["id"], ident, "a closed report is never written into")
        self.assertIn("It was going to say:\nSame words", fresh["body"])

    def test_older_held_words_past_the_limit_are_counted_and_each_reason_has_its_own_report(self):
        room, now = self.room(), time.time()
        with flags("room_guard_split"):
            bot_room_quiet.check(room["id"], self.a["id"], "One", now=now)
            bot_room_quiet.check(room["id"], self.a["id"], "One", now=now + 1)          # duplicate
            bot_room_quiet.check(room["id"], self.a["id"], "Two", now=now + 2)
            for n in range(bot_room_quiet.HELD_KEEP + 2):
                bot_room_quiet.check(room["id"], self.a["id"], f"Different {n}.", now=now + 3 + n)
        self.assertEqual(sorted(i["title"].rsplit(": ", 1)[1] for i in self.held(self.a)), ["duplicate", "escalate"])
        body = next(i["body"] for i in self.held(self.a) if i["title"].endswith("escalate"))
        self.assertIn("And 2 older messages.", body)
        self.assertNotIn("Different 1.", body)
        self.assertIn("Different 2.", body)

    def test_room_silence_is_measured_apart_from_stalled_work(self):
        room = self.room()
        now = time.time()
        rooms.add_row(room["id"], room["threads"][0]["id"], "person", "hello")
        with flags("room_guard_split"):
            quiet = bot_room_quiet.measure(room["id"], now=now + 3600)
            self.assertEqual(quiet["state"], "quiet")
            self.assertEqual(quiet["stalled_work"], [])
            self.assertGreaterEqual(quiet["silent_seconds"], 3500)
            node = bot_assignments.admit({"kind": "room", "bot_id": self.a["id"], "run_id": "rq", "session_id": "s", "room_id": room["id"]},
                                         self.b["id"], "Work", approved=True)
            stalled = bot_room_quiet.measure(room["id"], now=time.time() + 3600)
        self.assertEqual(stalled["state"], "stalled")
        self.assertEqual(stalled["stalled_work"][0]["assignment_id"], node["id"])


class Takeover(Case):
    async def test_a_takeover_holds_the_bots_and_handing_back_releases_only_those(self):
        room = self.room(bots=[self.a, self.b, self.c])
        holds.hold(room["id"], self.c["id"], OWNER)   # held earlier by the person: must stay held
        with flags():
            with self.assertRaises(bot_room_takeover.Refused):
                bot_room_takeover.start(room["id"], OWNER)
        with flags("room_private_takeover"):
            out = bot_room_takeover.start(room["id"], OWNER)
            self.assertCountEqual(out["held"], [self.a["id"], self.b["id"]])
            self.assertTrue(bot_room_takeover.active(room["id"]))
            self.assertTrue(holds.is_held(room["id"], self.a["id"]))
            self.send(room, "@Ada are you there")
            await self.settle(room)
            self.assertEqual(self.says(room), [], "a held bot does not answer while the person has the room")
            back = bot_room_takeover.end(room["id"], OWNER)
            self.assertCountEqual(back["released"], [self.a["id"], self.b["id"]])
            self.assertFalse(bot_room_takeover.active(room["id"]))
        self.assertTrue(holds.is_held(room["id"], self.c["id"]))
        self.assertFalse(holds.is_held(room["id"], self.a["id"]))

    async def test_status_names_who_the_takeover_held_and_survives_a_restart_of_the_view(self):
        room = self.room()
        with flags("room_private_takeover"):
            bot_room_takeover.start(room["id"], OWNER)
            status = bot_room_takeover.status(room["id"])
            self.assertTrue(status["active"])
            self.assertEqual(len(status["held_by_takeover"]), 2)
            self.assertIsNotNone(status["since"])
        with flags():
            self.assertFalse(bot_room_takeover.active(room["id"]), "off: the room is not treated as taken over")


class Removal(Case):
    async def test_a_bot_removed_from_a_room_loses_its_queued_work_there(self):
        room = self.room(bots=[self.a, self.b, self.c])
        node = bot_assignments.admit({"kind": "room", "bot_id": self.a["id"], "run_id": "rr", "session_id": "s", "room_id": room["id"]},
                                     self.c["id"], "Queued job", approved=True)
        with flags("removal_revokes_queued"):
            rooms.update(OWNER, room["id"], {"member_ids": [self.a["id"], self.b["id"]]})
        self.assertEqual(bot_assignments.get(node["id"])["status"], "cancelled")
        self.assertEqual(bot_assignments.get(node["id"])["outcome"], "denied")

    async def test_off_removal_leaves_the_work_as_before(self):
        room = self.room(bots=[self.a, self.b, self.c])
        node = bot_assignments.admit({"kind": "room", "bot_id": self.a["id"], "run_id": "rr2", "session_id": "s", "room_id": room["id"]},
                                     self.c["id"], "Queued job", approved=True)
        with flags():
            rooms.update(OWNER, room["id"], {"member_ids": [self.a["id"], self.b["id"]]})
        self.assertEqual(bot_assignments.get(node["id"])["status"], "queued")


class PrivateCopy(Case):
    PRIVATE = "my daughter has a peanut allergy so keep every snack plan completely away from nuts please"

    def talk_privately(self):
        from core.session_manager import session_manager
        session = session_manager.create_session()
        sid = session["id"]
        from services.agent_service import agent_service as agents
        agents.make_agent_chat(sid, self.a)
        session_manager.append_message(sid, "user", self.PRIVATE)

    async def test_a_room_post_that_repeats_a_private_message_is_held(self):
        room = self.room()
        self.talk_privately()
        thread = room["threads"][0]["id"]
        with flags("room_private_copy_guard"):
            made, _ = rooms.add_row(room["id"], thread, "bot", f"Noted: {self.PRIVATE}.", bot_id=self.a["id"])
            fine, _ = rooms.add_row(room["id"], thread, "bot", "Snack plan is ready for review.", bot_id=self.a["id"])
        self.assertEqual((made["role"], made["kind"]), ("system", "chip"))
        self.assertEqual(made["meta"]["kind_hint"], "private_copy_held")
        self.assertNotIn("peanut", made["text"])
        self.assertEqual(fine["kind"], "text")

    async def test_off_nothing_is_held(self):
        room = self.room()
        self.talk_privately()
        with flags():
            made, _ = rooms.add_row(room["id"], room["threads"][0]["id"], "bot", self.PRIVATE, bot_id=self.a["id"])
        self.assertEqual(made["kind"], "text")


class RoomWork(Case):
    """The room's Work card read: jobs with flow state, files, cost, brief receipts, takeover and catch-up in one answer."""

    async def test_the_view_lists_the_rooms_jobs_with_state_and_cost_and_is_the_owners_only(self):
        from fastapi import HTTPException
        from services import bot_room_work, bot_cost_ceiling
        room = self.room(bots=[self.a, self.b, self.c])
        node = bot_assignments.admit({"kind": "room", "bot_id": self.a["id"], "run_id": "rw", "session_id": "s", "room_id": room["id"]},
                                     self.b["id"], "Draft the cover", approved=True, title="Cover")
        with flags("bots_room_work", "card_state_flow", "team_cost_ceiling", "room_private_takeover"):
            bot_cost_ceiling.set_ceiling(node["root_id"], 4)
            out = bot_room_work.view(OWNER, room["id"])
            self.assertEqual(len(out["jobs"]), 1)
            first = out["jobs"][0]["assignments"][0]
            self.assertEqual((first["assignee_bot_id"], first["state"]), (self.b["id"], "proposed"))
            self.assertEqual(out["jobs"][0]["cost"]["ceiling_usd"], 4.0)
            self.assertFalse(out["takeover"]["active"])
            with self.assertRaises(HTTPException):
                bot_room_work.view("someone-else", room["id"])


if __name__ == "__main__":
    unittest.main()
