"""A bot that answers in an ordinary project chat follows its own model list (core/chat_bot.py with
services/bot_model_choice.py; host features `chat_bot` and `bot_model_choice`, both set here).

- It picks a model for each message, the reply says which and why, and "Ask Kairos" uses the chat's own model.
- Never a model off its list: not from the header, not as a backup, at any approval level.
- None connected: the message is refused at once. Lost during the turn: it waits, starts once, or is cancelled.
- Another bot, or none, takes the person's model, the last pick and the waiting message away. Off: exactly as before.

Fake providers only; throwaway data folder.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_chat_bot_models.py
"""
import asyncio
import sys
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_bots_model_choice as base  # noqa: E402  (sets the throwaway data folder)

from fastapi import HTTPException  # noqa: E402

from core import chat_bot, helpers, session_manager_store as store, settings  # noqa: E402
from core.auth import auth_manager  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes import chat_routes, session_routes  # noqa: E402
from services import (agent_calls, bot_model_choice as choice, bot_model_holds as holds, bot_spend, chat_bot_service as service,  # noqa: E402
                      chat_controls, chat_family, chat_handoff, chat_live, chat_service, kip_full_access)
from services.agent_service import agent_service  # noqa: E402

OWNER, SONNET, Refused = base.OWNER, base.SONNET, base.Refused
OFF_LIST = "other"


class World(base.World):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        settings.update_settings(host_features={"chat_bot": True, "bot_model_choice": True, "chat_calls": True})
        self.addCleanup(settings.update_settings, host_features={})
        self.addCleanup(chat_bot._kairos_turns.clear)
        self.put(patch.object(auth_manager, "is_admin", return_value=True))
        self.put(patch.object(chat_service, "_resolve_endpoint", side_effect=lambda sid: self.eps.get(
            chat_service._turn_session(sid).get("model_endpoint_id"))))
        self.packets = []
        self.put(patch.object(chat_live, "broadcast_owner", side_effect=self.packets.append))
        # The harness swaps the connection layer; what each turn connects with is still what the turn's own session says.
        self.sid = self.chat()
        await service.change(self.sid, self.bot["id"], OWNER)

    def chat(self, title="Orbit launch"):
        sid = session_manager.create_session(title, owner_user=OWNER)["id"]
        self.h.threads.append(sid)
        store.update_document(sid, lambda d: d.update(model_endpoint_id=OFF_LIST))   # Kairos's model here is not on Pia's list
        return sid

    def doc(self, sid=None):
        return session_manager.get_session(sid or self.sid)

    def thread(self, sid=None):
        return self.doc(sid).get("thread") or {}

    def state(self, sid=None):
        return service.state(self.doc(sid), OWNER)

    def replies(self, sid=None):
        return [m for m in self.doc(sid)["messages"] if m["role"] == "assistant" and not m.get("display_only")]

    async def idle(self):
        for _ in range(3):
            await self.h.idle(30.0)   # a busy machine is slow, not stuck
            while service._tasks:
                await asyncio.sleep(.005)

    async def say(self, text="hello", sid=None, **more):
        request = SimpleNamespace(state=SimpleNamespace(), headers={}, cookies={}, scope={})
        body = chat_routes.ChatRequest(session_id=sid or self.sid, message=text, **more)
        with patch.object(chat_routes, "phone_device", return_value=None), \
                patch.object(chat_routes.cli_access, "current", return_value=None):
            result = await chat_routes.start_live_chat(body, request, OWNER)
        return result

    async def ask(self, text="hello", sid=None, **more):
        result = await self.say(text, sid, **more)
        await self.idle()
        return result

    async def lose_midway(self, text="write it"):
        """Every model was there when the message was sent, and none when its turn began."""
        real = chat_service._refresh_bot_prompt

        async def lose(sid):
            await real(sid)
            self.lose_all()
        with patch.object(chat_service, "_refresh_bot_prompt", lose):
            return await self.ask(text)

    async def refused(self, work):
        with self.assertRaises(HTTPException) as caught:
            await work
        return caught.exception


class PickTests(World):
    async def test_it_picks_and_the_reply_says_so(self):
        self.full()
        self.answer = '{"model":"m3","reason":"quick check","work":"quick"}'
        await self.ask()
        self.assertEqual(self.ran, [("work", "gpt-mini")])
        made = self.replies()[-1]
        self.assertEqual((made["model_pick"]["reason"], made["model_pick"]["by"], made["answered_by"]["name"]), ("quick check", "bot", "Pia"))
        shown = self.state()
        self.assertEqual((shown["model"]["name"], shown["model"]["connected"], shown["model_choice"]["count"], shown["model_choice"]["pinned"]),
                         ("4 models", True, 4, None))

    async def test_two_picks_in_a_row_are_not_the_persons_choice(self):
        self.full()
        self.answer = '{"model":"m3","reason":"quick check","work":"quick"}'
        await self.ask("hello")
        self.answer = '{"model":"m1","reason":"everyday work","work":"everyday"}'
        await self.ask("Write a long report about the launch, with every risk and what we do about each of them")
        self.assertEqual([r[0] for r in self.ran][0], "work")
        self.assertEqual([m["model_pick"]["by"] == "you" for m in self.replies()], [False, False])
        self.assertIsNone(self.state()["model_choice"]["pinned"])
        self.assertNotIn("model_pin", self.thread())

    async def test_ask_kairos_uses_the_chats_own_model_and_leaves_no_pick(self):
        self.full()
        self.answer = '{"model":"m3","reason":"quick check","work":"quick"}'
        await self.ask()
        await self.ask("and you?", answer_by="kairos")
        await self.ask("and again")
        self.assertEqual([r[0] for r in self.ran], ["work", OFF_LIST, "work"])
        self.assertEqual(["model_pick" in m for m in self.replies()], [True, False, True])

    async def test_the_persons_model_wins_until_they_give_it_back(self):
        self.full()
        self.answer = '{"model":"m3","reason":"quick check","work":"quick"}'
        await chat_controls.set_model(self.sid, "home", None, None)
        await self.ask()
        self.assertEqual((self.ran, self.replies()[-1]["model_pick"]["reason"]), ([("home", "qwen3")], "you picked it"))
        self.assertEqual(self.state()["model_choice"]["pinned"], self.key("home", "qwen3"))
        await chat_controls.set_model(self.sid, None, None, None)
        await self.ask("again")
        self.assertEqual(self.ran[-1][0], "work")

    async def test_run_again_with_uses_that_model_once(self):
        self.full()
        self.answer = '{"model":"m3","reason":"quick check","work":"quick"}'
        await self.ask(model_key=self.key("home", "qwen3"))
        await self.ask("next")
        self.assertEqual([r[0] for r in self.ran], ["home", "work"])
        self.assertEqual((await self.refused(self.say(model_key=self.key(OFF_LIST, "never")))).status_code, 409)
        self.assertEqual(len(self.ran), 2)
        await self.ask("you then", model_key=self.key("home", "qwen3"), answer_by="kairos")
        await self.ask("and Pia")
        self.assertEqual([r[0] for r in self.ran[2:]], [OFF_LIST, "work"], "a model for Kairos's answer is not kept for hers")


    async def test_a_picked_model_of_this_computer_is_accepted_as_the_page_sends_it(self):
        """A local connection has one model and takes no version (static/js/chatBotModel.js choiceGroups)."""
        self.full()
        row = next(m for m in self.state()["model_choice"]["models"] if m["endpoint_id"] == "home")
        self.assertEqual((row["kind"], row["model"]), ("local", "qwen3"))
        refused = await self.refused(chat_controls.set_model(self.sid, "home", row["model"], None))
        self.assertEqual(refused.status_code, 400)
        await chat_controls.set_model(self.sid, "home", None, None)
        self.assertEqual(self.state()["model_choice"]["pinned"], row["key"])


class PictureTests(World):
    """Who answers decides which model a picture is checked against, not the model the chat used last."""
    def picture(self):
        from core import attachments
        return attachments.stage_file("board.png", base.PictureTests.PNG)["id"]

    async def test_kairos_s_model_here_takes_no_pictures_but_the_bot_s_does(self):
        self.full()
        session_manager.set_model_endpoint(self.sid, "work", None, None)
        await self.ask("What is in this?", attachment_ids=[self.picture()])
        self.assertEqual([e for e, _ in self.ran], ["claude"])

    async def test_kairos_answers_with_a_model_that_takes_none(self):
        self.full()
        caught = await self.refused(self.say("What is in this?", attachment_ids=[self.picture()], answer_by="kairos"))
        self.assertEqual((caught.status_code, self.ran), (422, []))
        self.assertIn("not marked as accepting images", caught.detail)
        self.assertEqual([m for m in self.doc()["messages"] if m["role"] == "user"], [], "refused before it is kept, not after")

    async def test_run_again_with_a_model_that_takes_none(self):
        self.full()
        caught = await self.refused(self.say("What is in this?", attachment_ids=[self.picture()], model_key=self.key("work", "gpt-mini")))
        self.assertEqual(caught.status_code, 422)
        self.assertEqual([m for m in self.doc()["messages"] if m["role"] == "user"], [])

    async def test_the_check_before_sending_asks_about_the_model_that_will_answer(self):
        """The page asks this first and keeps the draft when it is refused, so it must judge as the turn does."""
        from routes import chat_routes

        async def check(**choice):
            body = chat_routes.ValidateAttachmentsRequest(session_id=self.sid, attachment_ids=[self.picture()], **choice)
            return await chat_routes.validate_attachments(body, "owner")
        self.full()
        self.assertEqual(await check(), {"ok": True})
        for choice in ({"model_key": self.key("work", "gpt-mini")}, {"answer_by": "kairos"}):
            with self.subTest(choice):
                self.assertEqual((await self.refused(check(**choice))).status_code, 422)
        session_manager.set_model_endpoint(self.sid, "work", None, None)
        self.assertEqual(await check(), {"ok": True}, "the bot answers, whatever Kairos's own model here is")


class RunAgainTests(World):
    """`replace_from`: the message asked again in one request (F124)."""

    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.full()
        self.answer = '{"model":"m3","reason":"quick check","work":"quick"}'
        await self.ask("first")
        await self.ask("write it")
        self.keep = max(i for i, m in enumerate(self.doc()["messages"]) if m["role"] == "user")

    async def test_it_takes_the_place_of_the_old_reply(self):
        self.assertTrue(self.state()["replace_from"], "the page and the phone can ask whether it is here")
        old = self.replies()[-1]["run_id"]
        await self.ask("write it", replace_from=self.keep, model_key=self.key("home", "qwen3"))
        self.assertEqual([m["content"] for m in self.doc()["messages"] if m["role"] == "user"], ["first", "write it"])
        self.assertEqual((len(self.replies()), self.replies()[-1]["run_id"] == old, self.ran[-1][0]), (2, False, "home"))

    async def test_a_turn_that_cannot_start_leaves_the_old_reply(self):
        before = self.doc()
        self.assertEqual((await self.refused(self.say("write it", replace_from=self.keep, model_key=self.key(OFF_LIST, "never")))).status_code, 409)
        self.assertEqual(self.doc()["messages"], before["messages"], "refused before anything was cut")
        seen = []

        def start(*_args, **_kwargs):
            seen.append(len(self.doc()["messages"]))
            raise HTTPException(409, "busy")
        with patch.object(chat_live, "start", side_effect=start):
            self.assertEqual((await self.refused(self.say("write it", replace_from=self.keep))).detail, "busy")
        self.assertEqual(seen, [self.keep + 1], "the question stood in place of the old pair when the start was refused")
        after = self.doc()
        self.assertEqual(after["messages"], before["messages"], "cut, then put back")
        self.assertEqual({k: v for k, v in after.items() if k != "updated_at"}, {k: v for k, v in before.items() if k != "updated_at"})

    async def stopped_while_choosing(self, *, error=False, **more):
        """The turn ends while its model is being chosen: by Stop, or by an error there."""
        begun = asyncio.Event()

        async def pick(*_args, **_kwargs):
            begun.set()
            if error:
                raise RuntimeError("the choice broke")
            await asyncio.Event().wait()
        with patch.object(choice, "pick", side_effect=pick):
            await self.say("write it", **more)
            await asyncio.wait_for(begun.wait(), 30)
            self.assertEqual([m["content"] for m in self.doc()["messages"] if m["role"] == "user"], ["first", "write it"],
                             "saved before the choice, so a crash there keeps it too")
            if not error:
                chat_live.stop(self.sid)
            await self.idle()

    async def test_a_turn_that_ends_while_its_model_is_chosen_keeps_the_question(self):
        for error in (False, True):
            with self.subTest(error=error):
                self.ran.clear()
                await self.stopped_while_choosing(error=error, replace_from=self.keep, model_key=self.key("home", "qwen3"))
                saved = self.doc()["messages"]
                self.assertEqual((saved[self.keep]["role"], saved[self.keep]["content"], len([m for m in saved if m["role"] == "user"])),
                                 ("user", "write it", 2))
                self.assertEqual(self.ran, [], "no model had been started")
                self.assertNotIn("model_once", self.thread(), "the chosen model was for that answer only")
                await self.ask("write it", replace_from=self.keep)      # and it can be asked again from there
                self.assertEqual(([r[0] for r in self.ran], self.doc()["messages"][-1]["role"]), (["work"], "assistant"))

    async def test_a_refusal_leaves_no_model_for_the_next_message(self):
        busy = HTTPException(409, "busy")
        home = self.key("home", "qwen3")
        with patch.object(chat_live, "start", side_effect=busy):
            for more in ({}, {"replace_from": self.keep}):
                await self.refused(self.say("write it", model_key=home, **more))
        with patch.object(chat_live.mobile_activity, "create_run", side_effect=busy):
            for more in ({}, {"replace_from": self.keep}):
                await self.refused(self.say("write it", model_key=home, **more))
        await self.refused(self.say("write it", model_key=home, replace_from=self.keep + 9))
        self.assertNotIn("model_once", self.thread())
        self.ran.clear()
        await self.ask("next")
        self.assertEqual([r[0] for r in self.ran], ["work"], "the bot's own choice")

    async def test_a_chat_that_changes_during_the_wait_is_not_cut(self):
        real = chat_service.close_session_brain

        async def closing(sid):
            await real(sid)
            session_manager.append_message(sid, "user", "from another window")
        with patch.object(chat_service, "close_session_brain", closing):
            self.assertEqual((await self.refused(self.say("write it", replace_from=self.keep))).status_code, 409)
        self.assertEqual([m["content"] for m in self.doc()["messages"] if m["role"] == "user"], ["first", "write it", "from another window"])

    async def test_a_busy_bot_keeps_the_question_and_its_model(self):
        with patch.object(service, "before_send", return_value="wait"):
            held = await self.say("write it", replace_from=self.keep, model_key=self.key("home", "qwen3"))
        self.assertEqual((held["queued"], held["message_index"], len(self.doc()["messages"])), (True, self.keep, self.keep + 1))
        self.ran.clear()
        await service.release_wait(self.sid)
        await self.idle()
        self.assertEqual(([r[0] for r in self.ran], "model_once" in self.thread()), (["home"], False))

    async def waits_for_a_busy_bot(self):
        with patch.object(service, "before_send", return_value="wait"):
            await self.say("write it", replace_from=self.keep, model_key=self.key("home", "qwen3"))
        self.assertNotIn("model_once", self.thread(), "kept with its message")
        self.ran.clear()

    async def next_is_the_bots_own_choice(self):
        self.assertNotIn("model_once", self.thread())
        self.ran.clear()
        await self.ask("next")
        self.assertEqual([r[0] for r in self.ran], ["work"])

    async def test_a_message_that_waited_and_is_stopped_early_leaves_no_model(self):
        await self.waits_for_a_busy_bot()
        begun = asyncio.Event()

        async def pick(*_args, **kwargs):
            begun.set()
            self.assertEqual(kwargs["wanted"], self.key("home", "qwen3"))
            await asyncio.Event().wait()
        with patch.object(choice, "pick", side_effect=pick):
            await service.release_wait(self.sid)
            await asyncio.wait_for(begun.wait(), 30)
            chat_live.stop(self.sid)
            await self.idle()
        self.assertEqual(self.ran, [])
        await self.next_is_the_bots_own_choice()

    async def test_a_message_that_waited_and_went_to_kairos_or_another_bot_leaves_no_model(self):
        await self.waits_for_a_busy_bot()
        await service.release_wait(self.sid, by_kairos=True)
        await self.idle()
        self.assertEqual([r[0] for r in self.ran], [OFF_LIST], "Kairos answers on the chat's own model")
        await self.next_is_the_bots_own_choice()

        self.keep = max(i for i, m in enumerate(self.doc()["messages"]) if m["role"] == "user")
        await self.waits_for_a_busy_bot()
        service._set(self.sid, self.bot)   # the person chose who answers here again: a choice among the models goes with it
        self.assertIsNone(self.doc()["attached_wait"]["model_key"])

    async def test_a_message_that_waits_for_a_model_or_the_limit_keeps_the_chosen_one_with_it(self):
        home = self.key("home", "qwen3")
        real = chat_service._refresh_bot_prompt

        async def lose(sid):
            await real(sid)
            self.lose_all()
        for by_kairos in (False, True):
            with self.subTest(by_kairos=by_kairos):
                self.ran.clear()
                with patch.object(chat_service, "_refresh_bot_prompt", lose):
                    await self.ask("write it", model_key=home)
                row = holds.find(session_id=self.sid)
                self.assertEqual((self.ran, row["payload"]["model_key"]), ([], home))
                self.assertNotIn("model_once", self.thread())
                self.lost.clear()
                self.answering |= {"work", "home"}
                holds.clear_down("work")
                choice._probes.clear()
                if by_kairos:
                    await service.release_wait(self.sid, by_kairos=True)
                else:
                    self.assertEqual(await holds.tick(time.time() + 60), 1)
                await self.idle()
                self.assertEqual([r[0] for r in self.ran], [OFF_LIST if by_kairos else "home"])
                await self.next_is_the_bots_own_choice()
        self.keep = max(i for i, m in enumerate(self.doc()["messages"]) if m["role"] == "user")
        await self.waits_for_a_busy_bot()
        with patch.object(service, "_over_limit", return_value=True):
            await service.release_wait(self.sid)
        row = holds.find(session_id=self.sid)
        self.assertEqual((row["reason"], row["payload"]["model_key"]), ("spend", home))
        self.assertIsNone(holds.hand_over(row, "another")["payload"]["model_key"], "another bot has a list of its own")

    async def test_only_the_last_question_and_only_what_is_there(self):
        before = self.doc()["messages"]
        for keep in (0, self.keep + 1, len(before) + 4):
            with self.subTest(keep):
                self.assertEqual((await self.refused(self.say("write it", replace_from=keep))).status_code, 409)
        self.assertEqual(self.doc()["messages"], before)

    async def test_a_running_reply_is_not_cut(self):
        async with chat_service.session_operation(self.sid):
            self.assertEqual((await self.refused(self.say("write it", replace_from=self.keep))).status_code, 409)

    async def test_the_same_request_twice_cuts_once(self):
        found = {"turn_id": "t1"}
        with patch.object(chat_routes.mobile_activity, "find_request", return_value=found), \
                patch.object(chat_live, "start", return_value=found), \
                patch.object(session_manager, "rewind", side_effect=AssertionError("cut again")):
            self.assertEqual(await self.say("write it", replace_from=self.keep, request_id="abcdefgh-1"), found)


class NeverOffTheListTests(World):
    async def test_the_header_refuses_at_every_level(self):
        self.full()
        for level in ("ask", "edits", "auto", "full"):
            agent_service._agents[self.bot["id"]]["approval_mode"] = level
            refused = await self.refused(chat_controls.set_model(self.sid, OFF_LIST, None, None))
            self.assertEqual((level, refused.status_code), (level, 409))
        self.assertEqual(self.doc()["model_endpoint_id"], "claude")

    async def test_a_model_set_before_the_list_is_not_used_after_it(self):
        await chat_controls.set_model(self.sid, OFF_LIST, None, None)   # allowed: the bot does not pick yet
        self.full()
        await self.ask()
        self.assertEqual([r[0] for r in self.ran], ["claude"])

    async def test_no_backup_off_the_list_at_full(self):
        self.full()
        agent_service._agents[self.bot["id"]].update(approval_mode="full", fallback=[{"endpoint_id": OFF_LIST, "model_override": None}])
        self.script["claude"] = Refused(401)
        self.answer = '{"model":"m1","reason":"everyday work"}'
        await self.ask()
        made = self.replies()[-1]["model_pick"]
        self.assertEqual((made["by"], made["endpoint_id"] in ("work", "home")), ("fallback", True))
        self.assertNotIn(OFF_LIST, [r[0] for r in self.ran])

    async def test_another_model_after_a_failure_is_refused_too(self):
        self.full()
        session_manager.append_message(self.sid, "user", "hello")
        index = session_manager.append_message(self.sid, "assistant", "", status="failed", extra={
            "failure_kind": "model_error", "failure_model_endpoint_id": "claude"})
        body = session_routes.FallbackRequest(model_endpoint_id=OFF_LIST, failed_index=index)
        refused = await self.refused(session_routes.retry_with_model(self.sid, body, user=OWNER))
        self.assertEqual((refused.status_code, "list" in refused.detail), (409, True))
        self.assertEqual(self.doc()["model_endpoint_id"], "claude")
        body = session_routes.FallbackRequest(model_endpoint_id="home", failed_index=index)
        await session_routes.retry_with_model(self.sid, body, user=OWNER)
        await self.ask("hello")
        self.assertEqual(([r[0] for r in self.ran], self.replies()[-1]["model_pick"]["by"]), (["home"], "you"))

    async def test_its_helpers_and_the_chats_it_starts(self):
        self.full()
        ctx = SimpleNamespace(agent_id=None, session_id=self.sid)
        self.assertTrue(helpers._off_the_list(ctx, self.eps[OFF_LIST]))
        self.assertFalse(helpers._off_the_list(ctx, self.eps["work"]))
        chat_bot.kairos_turn(self.sid, True)
        self.assertFalse(helpers._off_the_list(ctx, self.eps[OFF_LIST]), "a message given to Kairos is Kairos's")
        chat_bot.kairos_turn(self.sid, False)
        with self.assertRaises(chat_family.Refused):
            chat_family.start_child(self.sid, "Do it", model=OFF_LIST)
        child = chat_family.start_child(self.sid, "Do it", model="home")["id"]
        self.h.threads.append(child)
        await self.idle()
        self.assertEqual([r[0] for r in self.ran if r[0] != "claude"], ["home"])

    async def test_work_asked_for_in_a_call(self):
        self.full()
        call = {"id": "c1", "parent_id": self.sid, "owner": OWNER, "messages": [], "jobs": [], "started_at": time.time(), "chat_call": True}
        with patch.object(agent_calls, "_save"), patch.object(agent_calls, "_keep", side_effect=lambda work: work.close()):
            agent_calls._delegate_to_chat(call, "Draw", "Draw it", "k1")
            await self.idle()
            self.assertEqual([r[0] for r in self.ran], ["claude"])
            self.lose_all()
            with self.assertRaises(HTTPException) as refused:
                agent_calls._delegate_to_chat(call, "Draw", "Draw it", "k2")
        self.assertEqual((refused.exception.status_code, refused.exception.detail), (409, "None of Pia's models is connected."))
        self.assertEqual(len(self.ran), 1)


class NothingConnectedTests(World):
    async def test_refused_at_once_with_nothing_sent(self):
        self.full()
        self.lose_all()
        before = len(self.doc()["messages"])
        refused = await self.refused(self.say("write it"))
        self.assertEqual((refused.status_code, refused.detail, refused.headers["X-Reason"]),
                         (409, "None of Pia's models is connected.", "no_model"))
        self.assertEqual((len(self.doc()["messages"]), holds.every(), self.ran), (before, [], []))
        shown = self.state()
        self.assertEqual((shown["status"], shown["model"]["name"], shown["model"]["connected"]), ("no_model", "Not connected", False))
        await self.ask("then you", answer_by="kairos")
        self.assertEqual([r[0] for r in self.ran], [OFF_LIST])

    async def test_one_usable_model_is_enough(self):
        self.full()
        self.lost.add("claude")   # its default is signed out; another on the list answers
        await self.ask()
        self.assertEqual(self.state()["status"], "ready")
        self.assertIn(self.ran[-1][0], ("work", "home"))

    async def test_lost_midway_waits_and_starts_once(self):
        self.full()
        await self.lose_midway()
        self.assertEqual((self.ran, [m["role"] for m in self.doc()["messages"] if not m.get("display_only")]), ([], ["user"]))
        hold = self.state()["model_hold"]
        self.assertEqual((hold["kind"], hold["title"]), ("chat", "None of Pia's models is connected"))
        self.assertEqual((await self.refused(self.say("and this"))).headers["X-Reason"], "waiting")
        self.assertEqual(await holds.tick(time.time() + 60), 0)
        self.lost.clear()
        self.assertEqual(await holds.tick(time.time() + 120), 1)
        await self.idle()
        self.assertEqual(await holds.tick(time.time() + 180), 0)
        self.assertEqual([r[0] for r in self.ran], ["claude"])
        self.assertEqual([m["content"] for m in self.doc()["messages"] if m["role"] == "user"], ["write it"])
        self.assertEqual((self.replies()[-1]["answered_by"]["name"], self.state()["model_hold"]), ("Pia", None))
        self.assertNotIn("active_leaf_id", self.thread(), "it stays an ordinary chat")

    async def test_it_waits_on_while_the_bot_has_no_room(self):
        self.full()
        await self.lose_midway()
        self.lost.clear()
        self.packets.clear()
        with patch.object(service, "busy_elsewhere", return_value=1):
            self.assertEqual(await holds.tick(time.time() + 60), 0)
        self.assertEqual([(p["hold"]["state"], p["hold"]["title"]) for p in self.packets if p["type"] == "bot_model_hold"],
                         [("waiting", "Pia is busy in other chats")], "it does not say it is starting")
        self.assertEqual(await holds.tick(time.time() + 120), 1)
        await self.idle()
        self.assertEqual(len(self.ran), 1)

    async def test_a_second_turn_that_finds_none_leaves_the_first_waiting(self):
        self.full()
        await self.lose_midway("the person's own")
        self.lost.clear()
        with patch.object(service, "can_answer", return_value=True):   # there when it was sent, gone when it began
            self.lose_all()
            chat_family._start_turn(self.sid, "a report", report_to=None, extra={})
            await self.idle()
        row = holds.find(session_id=self.sid)
        self.assertEqual((len(holds.every()), row["payload"]["text"], row["payload"]["is_admin"]), (1, "the person's own", True))

    async def test_turning_the_choice_off_starts_it_on_the_bots_one_model(self):
        self.full()
        await self.lose_midway()
        self.lost.clear()
        choice.change(self.bot["id"], "off")
        self.assertEqual(await holds.tick(time.time() + 60), 1)
        await self.idle()
        self.assertEqual(([r[0] for r in self.ran], "model_pick" in self.replies()[-1]), (["claude"], False))

    async def test_cancel_leaves_the_message(self):
        self.full()
        await self.lose_midway()
        self.assertTrue(await holds.cancel(holds.find(session_id=self.sid)["id"]))
        self.lost.clear()
        self.assertEqual(await holds.tick(time.time() + 60), 0)
        self.assertEqual((self.ran, [m["content"] for m in self.doc()["messages"] if m["role"] == "user"]), ([], ["write it"]))
        await self.ask("next")
        self.assertEqual(len(self.ran), 1)

    async def test_kairos_can_take_the_waiting_message(self):
        self.full()
        await self.lose_midway()
        rows = holds.every()
        self.assertEqual(self.state()["model_hold"]["index"], rows[0]["index"])
        self.assertTrue((await service.release_wait(self.sid, by_kairos=True))["turn_id"])
        await self.idle()
        self.assertEqual(([r[0] for r in self.ran], self.replies()[-1]["answered_by"]["name"], holds.every()), ([OFF_LIST], "Kairos", []))
        self.lost.clear()
        self.assertFalse(await service.resume_held(rows[0]), "a start that was already on its way does not answer it twice")
        self.assertEqual((len(self.ran), self.state()["bot"]["name"]), (1, "Pia"))
        self.assertIsNone(await service.release_wait(self.sid, by_kairos=True))

    async def test_a_message_cut_from_the_chat_waits_no_more(self):
        self.full()
        await self.lose_midway()
        index = holds.find(session_id=self.sid)["index"]
        session_manager.rewind(self.sid, index)
        self.lost.clear()
        await self.ask("said better")
        self.assertEqual((len(self.ran), holds.every()), (1, []))

    async def test_a_nested_chat_keeps_its_limits_and_reports_once(self):
        """A turn nobody typed runs without the person's rights; waiting must not give it them."""
        self.full()
        reports, starts, real = [], [], chat_live.start

        def start(*args, **kwargs):
            starts.append((args[3], kwargs.get("unattended"), kwargs.get("report_to")))
            return real(*args, **kwargs)
        refresh = chat_service._refresh_bot_prompt

        async def lose(sid):
            await refresh(sid)
            self.lose_all()
        with patch.object(chat_live, "start", side_effect=start), \
                patch.object(chat_family, "_schedule", side_effect=lambda report: reports.append(report["status"])):
            with patch.object(chat_service, "_refresh_bot_prompt", lose):
                child = chat_family.start_child(self.sid, "Do it")["id"]
                self.h.threads.append(child)
                await self.idle()
            self.assertEqual((reports, self.ran), ([], []))
            self.lost.clear()
            self.assertEqual(await holds.tick(time.time() + 60), 1)
            await self.idle()
        self.assertEqual(starts, [(False, True, self.sid)] * 2)
        self.assertEqual((reports, len(self.ran)), (["done"], 1))


class NobodyTypedTests(World):
    """A turn nobody typed (a report, a follow-up, a first brief, a message from Kip) when no model was there from the start."""
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.full()
        self.child = chat_family.start_child(self.sid, "First job")["id"]
        self.h.threads.append(self.child)
        await self.idle()
        while chat_family._delivering:
            await asyncio.sleep(.01)
        await self.idle()
        self.ran.clear()
        self.lose_all()

    def held(self):
        return sorted(row["session_id"] for row in holds.every())

    def report(self, key="r", text="All found"):
        return {"key": key, "parent_id": self.sid, "id": self.child, "title": "First job", "status": "done", "line": text,
                "text": text, "clipped": False, "at": time.time()}

    async def test_a_report_waits(self):
        await chat_family._deliver(self.sid, self.report())
        await self.idle()
        self.assertEqual((self.ran, self.held()), ([], [self.sid]))
        self.lost.clear()
        self.assertEqual(await holds.tick(time.time() + 60), 1)
        await self.idle()
        self.assertEqual(([r[0] for r in self.ran], self.held()), (["claude"], []))

    async def test_a_new_child_and_a_follow_up_wait(self):
        made = chat_family.start_child(self.sid, "Second job")["id"]
        self.h.threads.append(made)
        chat_family.message_child(self.sid, self.child, "And the prices")
        await self.idle()
        self.assertEqual((self.ran, self.held()), ([], sorted([made, self.child])))
        with self.assertRaises(chat_family.Refused):   # the first one waits: a second is not lost behind it
            chat_family.message_child(self.sid, self.child, "And the dates")
        self.assertEqual((self.ran, self.held()), ([], sorted([made, self.child])))

    async def test_a_chat_kip_writes_in_waits(self):
        kip = SimpleNamespace(agent_id="kip", session_id="kip-thread", turn_taint=None)
        with patch.object(kip_full_access, "owner", return_value=OWNER), patch.object(kip_full_access, "halted", return_value=None), \
                patch.object(kip_full_access, "record"):
            kip_full_access.prompt_chat(kip, "Check the header", chat_id=self.sid)
            await self.idle()
            self.assertEqual((self.ran, self.held()), ([], [self.sid]))
            with self.assertRaises(kip_full_access.Refused):
                kip_full_access.prompt_chat(kip, "And the footer", chat_id=self.sid)

    async def test_a_second_report_is_delivered_after_the_first_ran(self):
        await chat_family._deliver(self.sid, self.report())
        await self.idle()
        second = asyncio.create_task(chat_family._deliver(self.sid, self.report("r2", "More found"), poll=.001))
        await asyncio.sleep(.1)
        self.assertFalse(second.done())
        self.lost.clear()
        await holds.tick(time.time() + 60)
        await self.idle()
        await asyncio.wait_for(second, 10)
        await self.idle()
        self.assertEqual((len(self.ran), self.held()), (2, []))

    async def test_a_bot_that_is_off_still_gives_way_to_kairos(self):
        agent_service.update(self.bot["id"], enabled=False)
        await chat_family._deliver(self.sid, self.report())
        await self.idle()
        self.assertEqual(([r[0] for r in self.ran], self.held()), ([OFF_LIST], []))


class LimitTests(World):
    """F47: the spend limit and the bot's own limit of chats at once hold for a turn nobody typed too."""
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.full()
        self.child = chat_family.start_child(self.sid, "First job")["id"]
        self.h.threads.append(self.child)
        await self.settled()
        self.ran.clear()
        self.capped, self.full_up = False, 0
        self.put(patch.object(bot_spend, "check", side_effect=self.check))
        self.put(patch.object(service, "busy_elsewhere", side_effect=lambda bot, sid: self.full_up))

    def check(self, bot_id, now=None):
        if self.capped:
            raise bot_spend.SpendCap()

    async def settled(self):
        await self.idle()
        while chat_family._delivering:
            await asyncio.sleep(.01)
        await self.idle()

    report = NobodyTypedTests.report
    held = NobodyTypedTests.held

    def kip(self, text, sid):
        kip = SimpleNamespace(agent_id="kip", session_id="kip-thread", turn_taint=None)
        with patch.object(kip_full_access, "owner", return_value=OWNER), patch.object(kip_full_access, "halted", return_value=None), \
                patch.object(kip_full_access, "record"):
            return kip_full_access.prompt_chat(kip, text, chat_id=sid)

    def items(self):
        return [i for i in agent_service.inbox(status="open") if i.get("model_hold")]

    async def test_over_the_spend_limit_new_work_is_refused_with_the_reason(self):
        self.capped = True
        chats, turns = len(store.children_of(self.sid)), dict(chat_family._load()["budget"])
        for ask in (lambda: chat_family.start_child(self.sid, "Second job"),
                    lambda: chat_family.message_child(self.sid, self.child, "And the prices"), lambda: self.kip("Check it", self.sid)):
            with self.assertRaises((chat_family.Refused, kip_full_access.Refused)) as refused:
                ask()
            self.assertIn("spend cap is reached. An admin can raise it", str(refused.exception))
        await self.settled()
        self.assertEqual((self.ran, self.held(), len(store.children_of(self.sid)), chat_family._load()["budget"]), ([], [], chats, turns))

    async def test_over_the_spend_limit_a_report_waits_and_is_not_lost(self):
        self.capped = True
        await chat_family._deliver(self.sid, self.report())
        await self.settled()
        self.assertEqual((self.ran, self.held()), ([], [self.sid]), "not the bot, and not Kairos")
        card = self.state()["model_hold"]
        self.assertEqual((card["reason"], card["title"], card["body"]), ("spend", "This month's bot spend cap is reached", bot_spend.CAP_TEXT))
        self.assertEqual((await holds.tick(time.time() + 60), self.held(), self.ran), (0, [self.sid], []))
        self.assertIn("waiting", (await self.refused(self.say("hello"))).detail)
        self.capped = False   # raised, or a new month
        self.assertEqual(await holds.tick(time.time() + 120), 1)
        await self.settled()
        self.assertEqual(([r[0] for r in self.ran], self.held(), await holds.tick(time.time() + 180)), (["claude"], [], 0))
        self.assertIn("All found", self.prompts[-1], "with the child's whole answer")

    async def test_ask_kairos_and_cancel_work_there(self):
        self.capped = True
        await chat_family._deliver(self.sid, self.report())
        await self.settled()
        self.assertTrue(await service.release_wait(self.sid, by_kairos=True))
        await self.settled()
        self.assertEqual(([r[0] for r in self.ran], self.held(), self.state()["bot"]["name"]), ([OFF_LIST], [], "Pia"))
        await chat_family._deliver(self.sid, self.report("r2"))
        await self.settled()
        self.assertTrue(await holds.cancel(holds.find(session_id=self.sid)["id"]))
        self.capped = False
        self.assertEqual((await holds.tick(time.time() + 60), len(self.ran), self.held()), (0, 1, []))

    async def test_turned_on_or_restored_from_the_card_the_waiting_message_starts(self):
        """The card's Turn on and Restore (botsModelChoice.js wake): the bot is changed, then the job is tried again at once."""
        self.h.bot("Rex")   # the last bot in view cannot be archived
        for picks in (True, False):
            for off, on, words in (({"enabled": False}, {"enabled": True}, "is off"), ({"hidden": True}, {"hidden": False}, "is archived")):
                with self.subTest(picks=picks, off=off):
                    if not picks:
                        choice.change(self.bot["id"], "off")
                    self.full_up = 3
                    await self.ask("write it")
                    self.full_up, self.capped = 0, True
                    await service.drain(self.bot["id"])
                    agent_service.update(self.bot["id"], **off)
                    await holds.advance(holds.find(session_id=self.sid))
                    self.capped = False
                    row = holds.find(session_id=self.sid)
                    self.assertIn(words, holds.view(row)["title"])
                    self.assertEqual(self.ran, [])
                    agent_service.update(self.bot["id"], **on)
                    self.assertNotEqual((await holds.retry(row["id"]) or {}).get("state"), "failed")
                    await self.settled()
                    self.assertEqual((len(self.ran), self.held()), (1, []))
                    self.ran.clear()

    async def test_a_message_that_waited_for_something_else_waits_for_the_limit_too(self):
        self.full_up = 3
        self.assertTrue((await self.ask("write it"))["queued"])
        self.full_up, self.capped = 0, True
        await service.drain(self.bot["id"])
        await self.settled()
        self.assertEqual((self.ran, self.state()["waiting"], self.state()["model_hold"]["reason"]), ([], None, "spend"))
        self.capped = False
        await holds.tick(time.time() + 60)
        await self.settled()
        self.assertEqual(len(self.ran), 1)
        await self.lose_midway("and this")
        self.lost.clear()
        self.capped = True
        self.assertEqual((await holds.tick(time.time() + 120), self.state()["model_hold"]["reason"], len(self.ran)), (0, "spend", 1))

    async def test_a_report_for_a_busy_bot_waits_its_turn_once(self):
        self.full_up = 3
        await chat_family._deliver(self.sid, self.report())
        await self.settled()
        self.assertEqual((self.ran, self.held()), ([], [self.sid]))
        self.assertEqual(self.state()["model_hold"]["title"], "Pia is busy in other chats")
        await service.drain(self.bot["id"])
        self.assertEqual((self.ran, self.held()), ([], [self.sid]))
        self.full_up = 0
        await service.drain(self.bot["id"])
        await self.settled()
        await service.drain(self.bot["id"])
        await self.settled()
        self.assertEqual(([r[0] for r in self.ran], self.held()), (["claude"], []))

    async def test_new_work_for_a_busy_bot_waits_too(self):
        self.full_up = 3
        made = chat_family.start_child(self.sid, "Second job")["id"]
        self.h.threads.append(made)
        chat_family.message_child(self.sid, self.child, "And the prices")
        self.kip("Check the header", self.sid)
        await self.settled()
        self.assertEqual((self.ran, self.held()), ([], sorted([made, self.child, self.sid])))
        self.full_up = 0
        await holds.tick(time.time() + 60)   # its place may come free without a chat's turn ending
        await self.settled()
        self.assertEqual(self.held(), [])
        self.assertGreaterEqual(len(self.ran), 3)

    async def test_a_report_goes_behind_a_message_that_already_waits(self):
        other = self.chat("Shop")
        await service.change(other, self.bot["id"], OWNER)
        self.full_up = 3
        await self.ask("the person's", sid=other)
        self.full_up = 0   # a place is free, and the drain has not come to it yet
        order, real = [], chat_live.start
        with patch.object(chat_live, "start", side_effect=lambda sid, *a, **k: (order.append(sid), real(sid, *a, **k))[1]):
            await chat_family._deliver(self.sid, self.report())
            await self.settled()
        self.assertEqual((order[-2:], len(self.ran), self.held()), ([other, self.sid], 2, []))

    async def test_a_waiting_job_nobody_typed_is_in_the_inbox_once_and_waiting_in_the_rail(self):
        self.capped = True
        await chat_family._deliver(self.child, {**self.report(), "parent_id": self.child})
        await self.settled()
        await holds.tick(time.time() + 60)
        self.assertEqual([(i["title"], i["session_id"]) for i in self.items()], [("“First job” is waiting", self.child)])
        from services import bot_attention
        bot = agent_service._agents[self.items()[0]["agent_id"]]
        bot["owner_user"] = "david"
        own = session_manager.create_session("Her own", owner_user="david")["id"]
        session_manager.set_agent(own, bot["id"], "")
        self.addCleanup(session_manager.delete_session, own)
        row = next(r for r in bot_attention.inbox("david")["rows"] if r["kind"] == "model-hold")
        self.assertEqual((row["model_hold"]["title"], row["model_hold"]["kind"], row["model_hold"]["session_id"]),
                         ("“First job” is waiting", "chat", self.child), "the card there says which chat")
        self.assertEqual(row["target"], {"tab": "chat", "sessionId": self.child}, "and Open chat opens it")
        self.assertTrue(row["model_hold"]["body"].startswith("This month's bot spend cap is reached. "))
        node = chat_family.family(self.sid)["self"]["children"][0]
        self.assertEqual((node["status"], node["held"], node["line"]), ("waiting", True, "This month's bot spend cap is reached"))
        self.capped = False
        await holds.tick(time.time() + 120)
        await self.settled()
        self.assertEqual(self.items(), [])

    async def test_stop_in_the_rail_gives_it_up_and_leaves_the_persons_own(self):
        self.capped = True
        await chat_family._deliver(self.sid, self.report())
        await self.settled()
        self.assertTrue(await service.stop_waiting(self.sid))
        self.assertEqual(self.held(), [])
        self.capped = False
        await self.lose_midway()
        self.assertFalse(await service.stop_waiting(self.sid))
        self.assertEqual(self.held(), [self.sid])

    async def test_a_waiting_chat_in_recently_deleted_is_not_in_the_inbox_until_it_is_restored(self):
        """2026-12-23: its item stayed and opened the bot's own conversation, for the chat was gone."""
        from core import chat_trash
        from services import bot_attention
        from services.agent_handoff import person_inbox
        def rows():
            return [r for r in bot_attention.inbox("david")["rows"] if r["kind"] == "model-hold" and r["status"] == "open"]
        self.capped = True
        await chat_family._deliver(self.child, {**self.report(), "parent_id": self.child})
        await self.settled()
        bot = agent_service._agents[self.items()[0]["agent_id"]]
        bot["owner_user"] = "david"
        own = session_manager.create_session("Her own", owner_user="david")["id"]
        session_manager.set_agent(own, bot["id"], "")
        self.addCleanup(session_manager.delete_session, own)
        self.assertEqual(len(rows()), 1)
        await chat_trash.trash(self.child, OWNER)
        self.assertEqual((rows(), [i for i in person_inbox() if i.get("model_hold")]), ([], []))
        await holds.advance(holds.every()[0])
        self.assertEqual((rows(), len(self.items())), ([], 1), "and it is not told again")
        chat_trash.restore(self.child, OWNER)
        self.assertEqual([r["target"].get("sessionId") for r in rows()], [self.child], "back, and it opens the chat")

    async def test_the_persons_own_waiting_message_is_not_in_the_inbox(self):
        await self.lose_midway()
        self.assertEqual((len(self.held()), self.items()), (1, []))


class CallWorkTests(World):
    """Work asked for in a call follows the rules of a typed message."""
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.full()
        self.call = {"id": "c1", "parent_id": self.sid, "owner": OWNER, "messages": [], "jobs": [], "started_at": time.time(),
                     "chat_call": True, "ended": False}
        self.put(patch.object(agent_calls, "_save"))
        self.put(patch.object(agent_calls, "_keep", side_effect=lambda work: work.close()))

    async def refuse(self, words, status=409):
        with self.assertRaises(HTTPException) as refused:
            agent_calls.delegate(self.call, "Draw", "Draw it", "k")
        await self.idle()
        self.assertEqual(refused.exception.status_code, status)
        self.assertIn(words, refused.exception.detail)
        self.assertEqual((self.ran, self.call["jobs"], self.call["silent_tools"]), ([], [], 0))

    async def test_a_bot_that_is_off_or_archived(self):
        agent_service.update(self.bot["id"], enabled=False)
        await self.refuse("Pia is off.")
        self.h.bot("Scout")   # one bot must stay in view
        agent_service.update(self.bot["id"], enabled=True, hidden=True)
        await self.refuse("Pia is archived.")

    async def test_over_the_spend_limit(self):
        with patch.object(bot_spend, "check", side_effect=bot_spend.SpendCap()):
            await self.refuse("")

    async def test_busy_in_other_chats(self):
        with patch.object(service, "busy_elsewhere", return_value=3):
            await self.refuse("Pia is busy")

    async def test_a_message_already_waits(self):
        store.update_document(self.sid, lambda d: d.update(attached_wait={"index": 0, "at": 1}))
        await self.refuse("waiting")

    async def test_someone_who_may_not_use_bots(self):
        with patch.object(auth_manager, "is_admin", return_value=False):
            await self.refuse("owner", 403)

    async def test_a_ready_bot_does_it(self):
        agent_calls.delegate(self.call, "Draw", "Draw it", "k")
        await self.idle()
        self.assertEqual([r[0] for r in self.ran], ["claude"])


class LeavingTests(World):
    """F48: whoever answers from now on takes the waiting message. It was dropped before, without a word."""
    async def test_another_bot_or_none_takes_the_waiting_message(self):
        self.full()
        rex = agent_service.create("Rex", role="Tests", endpoint_id="home")["id"]
        for other, model, name in ((rex, "home", "Rex"), (None, OFF_LIST, "Kairos")):
            await service.change(self.sid, self.bot["id"], OWNER)
            self.lost.clear()
            await self.ask("pick one")
            await self.lose_midway()
            await chat_controls.set_model(self.sid, "home", None, None)
            self.assertTrue(self.thread().get("model_pin"))
            self.assertIsNotNone(holds.find(session_id=self.sid))
            self.packets.clear()
            ran = len(self.ran)
            with patch.object(choice, "_reachable", return_value=True):
                await service.change(self.sid, other, OWNER)
            await self.idle()
            self.assertEqual([k for k in self.thread() if k.startswith("model_")], [])
            self.assertIsNone(holds.find(session_id=self.sid))
            self.assertIn(None, [p.get("hold") for p in self.packets if p["type"] == "bot_model_hold"])
            self.assertEqual([r[0] for r in self.ran[ran:]], [model], name)
            self.assertEqual((self.replies()[-1].get("answered_by") or {"name": "Kairos"})["name"], name)
        self.assertEqual(self.doc()["model_endpoint_id"], OFF_LIST, "Kairos has the chat's own model back")
        self.lost.clear()
        ran = len(self.ran)
        self.assertEqual(await holds.tick(time.time() + 60), 0)
        self.assertEqual(len(self.ran), ran)

    async def test_a_deleted_bot_leaves_its_waiting_message_to_kairos(self):
        self.full()
        await self.lose_midway()
        self.assertIsNotNone(holds.find(session_id=self.sid))
        service.released(self.bot["id"])
        agent_service.delete(self.bot["id"])
        await self.idle()
        self.assertIsNone(holds.find(session_id=self.sid))
        self.assertEqual((self.doc()["model_endpoint_id"], [r[0] for r in self.ran]), (OFF_LIST, [OFF_LIST]))

    async def test_and_the_message_that_waited_for_its_turn(self):
        self.full()
        with patch.object(service, "busy_elsewhere", return_value=3):
            await self.ask("write it")
        service.released(self.bot["id"])
        agent_service.delete(self.bot["id"])
        await self.idle()
        self.assertEqual(([r[0] for r in self.ran], self.doc().get("attached_wait")), ([OFF_LIST], None))

    async def test_a_new_bot_that_cannot_answer_yet_keeps_it_waiting_and_says_why(self):
        self.full()
        await self.lose_midway()
        rex = agent_service.create("Rex", role="Tests", endpoint_id="home")["id"]
        agent_service.update(rex, enabled=False)
        await service.change(self.sid, rex, OWNER)
        await self.idle()
        self.assertEqual((self.ran, self.state()["model_hold"]["title"]), ([], "Rex is off"))
        agent_service.update(rex, enabled=True)
        await holds.tick(time.time() + 60)
        await self.idle()
        self.assertEqual([r[0] for r in self.ran], ["home"])

    async def test_switched_off_while_a_nested_chat_waits_the_parent_hears_of_it(self):
        self.full()
        with patch.object(service, "busy_elsewhere", return_value=3):
            child = chat_family.start_child(self.sid, "Do it")["id"]
            self.h.threads.append(child)
            await self.idle()
        self.assertEqual(self.ran, [])
        settings.update_settings(host_features={"chat_bot": False, "bot_model_choice": True})
        reports = []
        with patch.object(chat_family, "_schedule", side_effect=lambda report: reports.append(report["status"])):
            await holds.tick(time.time() + 60)
            await self.idle()
        self.assertEqual((reports, len(self.ran), holds.every()), (["done"], 1, []))


class OffTests(World):
    async def test_without_the_choice_nothing_is_new(self):
        await self.ask()
        await chat_controls.set_model(self.sid, OFF_LIST, None, None)   # the person's own pick, as in any chat
        await self.ask("again")
        self.assertEqual([r[0] for r in self.ran], ["claude", OFF_LIST])
        self.assertEqual([m for m in self.replies() if "model_pick" in m], [])
        self.assertEqual([k for k in self.state() if k in ("model_choice", "model_hold")], [])
        self.assertEqual((self.asked, self.thread()), ([], {}))
        settings.update_settings(host_features={"chat_bot": True, "bot_model_choice": False})
        agent_service._agents[self.bot["id"]]["model_choice"] = "on"
        await self.ask("and again")
        self.assertEqual([m for m in self.replies() if "model_pick" in m], [])

    async def test_turning_it_off_follows_the_bot_again_and_hides_the_lines(self):
        self.full()
        self.answer = '{"model":"m3","reason":"quick check","work":"quick"}'
        await self.ask()
        read = lambda: session_routes.get_session(self.sid, user=OWNER)
        self.assertTrue(any("model_pick" in m for m in (await read())["messages"]))
        choice.change(self.bot["id"], "off")
        self.eps.pop("work")   # the model it had picked is gone; its one model answers
        self.assertEqual(self.state()["status"], "ready")
        self.assertFalse(any("model_pick" in m for m in (await read())["messages"]))
        await self.ask("again")
        await self.ask("once more")
        self.assertEqual([r[0] for r in self.ran], ["work", "claude", "claude"])
        self.assertTrue(service._follows(self.doc(), agent_service.get(self.bot["id"])))

    async def test_a_model_the_person_had_set_stays_when_it_is_turned_on(self):
        await chat_controls.set_model(self.sid, "home", None, None)
        self.full()
        self.assertEqual(self.state()["model_choice"]["pinned"], self.key("home", "qwen3"))


if __name__ == "__main__":
    unittest.main(verbosity=1, defaultTest=[c.__name__ for c in (PickTests, PictureTests, RunAgainTests, NeverOffTheListTests, NothingConnectedTests, NobodyTypedTests, LimitTests, CallWorkTests,
                                                                       LeavingTests, OffTests)])
