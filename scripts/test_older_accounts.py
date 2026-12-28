"""Google, Microsoft and Email tab accounts connected before sign-in was turned on (core/accounts.py own_accounts).

Their person has them again. Nothing is read or sent by itself because of that: a run nobody started by hand, the daily
brief, the backup contact's email and Kip's watch leave such an account alone until its person signs in to it again (for
Kip: until they set his switch). An account connected since stays the default and stands for an older one of the same
address, with its own switches. Made-up accounts only; nothing goes over the network.

Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_older_accounts.py
"""
import asyncio
import contextlib
import contextvars
import dataclasses
import json
import sys
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.test_owner_stores import google_account, mailbox, microsoft_account  # noqa: E402
from scripts.test_chat_bot import Base  # noqa: E402

from core import (accounts, email_read, email_send, google_workspace as google, job_origin, microsoft_graph as graph,  # noqa: E402
                  older_accounts, tool_registry)
from core import session_manager_store as store, task_scheduler  # noqa: E402
from core.auth import auth_manager  # noqa: E402
from core.secret_storage import encrypt  # noqa: E402
from services import front_desk_access, front_desk_watch, home_overview, watchdog  # noqa: E402
from services.task_service import task_service  # noqa: E402


def addresses(rows):
    return [row["email"] for row in rows]


class OlderAccounts(Base):
    def setUp(self):
        super().setUp()
        self.addCleanup(patch.stopall)
        patch.dict(auth_manager._users["users"]["rowan"], {"account_id": accounts.LOCAL_ID}).start()
        inside = accounts.as_account(accounts.LOCAL_ID)
        inside.__enter__()
        self.addCleanup(inside.__exit__, None, None, None)
        for path in (google._accounts_file(), graph._accounts_file()):
            self.addCleanup(Path(path).unlink, missing_ok=True)
        patch.object(front_desk_watch, "owner", return_value="rowan").start()
        patch.object(front_desk_watch, "require_owner").start()
        self.kip = {}
        patch.object(front_desk_watch, "read", lambda name, default=None: json.loads(json.dumps(self.kip.get(name, default or {})))).start()
        patch.object(front_desk_watch, "write", self.kip.__setitem__).start()

    def all_three(self, owner="local"):
        google_account(owner)
        microsoft_account(owner)
        mailbox(owner)

    ALL = ["me@example.com", "me@example.org", "me@example.net"]

    # -- a run nobody started by hand --------------------------------------------------------------------------------

    def test_their_person_has_them_and_a_run_of_its_own_does_not(self):
        self.all_three()
        self.assertEqual(addresses(email_read.readable_accounts("rowan")), self.ALL)
        self.assertEqual(addresses(email_send.accounts("rowan")), self.ALL)
        with accounts.by_itself():
            self.assertEqual((email_read.readable_accounts("rowan"), email_send.accounts("rowan")), ([], []))
            self.assertEqual(email_read.mailboxes("rowan", "any"), [])
            self.assertFalse(google.owns("rowan", "g1") or graph.owns("rowan", "m1"))
            with self.assertRaises(google.GoogleError):
                google.resolve_own_account("rowan", "me@example.com", admin=True)
            with self.assertRaises(google.GoogleError):
                google.resolve_own_account("rowan", calendar=True, admin=True)
            with self.assertRaises(graph.MicrosoftError):
                graph.resolve_account("rowan", "m1")
            self.assertEqual(addresses(email_send.accounts("local")), self.ALL, "work that was theirs under that name goes on as it did")

    def test_an_account_connected_since_is_there_for_every_run(self):
        self.all_three("rowan")
        with accounts.by_itself():
            self.assertEqual(addresses(email_send.accounts("rowan")), self.ALL)

    # -- who started the job (core/job_origin.py) ----------------------------------------------------------------------

    def bot_here(self):
        """The base's bot is in the account the person had before this class gave them the first one's folder."""
        from core import model_endpoints
        from services.agent_service import agent_service
        self.bots_model = model_endpoints.create_endpoint("Bot model", "http://127.0.0.1:9", "bot-1", kind="local")["id"]
        self.pia = self.bot("Pia")
        self.addCleanup(agent_service.delete, self.pia)
        chat = self.chat()
        agent_service.make_agent_chat(chat, agent_service.get(self.pia))
        return chat

    def ask(self, ctx, inside=None):
        """Whether this tool call is told of its older accounts, from the context it is made in."""
        async def call():
            with accounts.as_account(accounts.LOCAL_ID), patch.object(tool_registry, "_grant_refusal", return_value=None):
                return str(await tool_registry.call("list_email_accounts", {}, ctx, "claude"))

        async def run():
            return await asyncio.get_running_loop().create_task(call(), context=inside or contextvars.Context())
        return run()

    def test_the_owners_own_message_on_a_channel_opens_no_older_account(self):
        """What the owner writes to Kip or to a bot on Telegram or Discord lets Kip do it without asking (services/kip_full_access.py),
        and nothing else: that turn is still no work started by hand, as Claude's tools and a command line's token see it."""
        from core import runs, tool_access
        from core.channels import agent_routing
        from routes import tool_routes
        from services import chat_service, front_desk
        from services.agent_service import agent_service
        self.all_three()
        self.bot_here()
        kip, told = front_desk.ensure()["id"], []
        case, answering = self, []

        class Brain:
            async def ask(self, *_, **__):
                sid = answering[-1]
                request = SimpleNamespace(client=SimpleNamespace(host="127.0.0.1"), headers={"X-JARVIS-Tool-Token": tool_access.issue(sid, True)})
                for ctx in (tool_registry.ToolContext(session_id=sid, is_admin=True), tool_routes._context(request)):
                    told.append((await case.ask(ctx), job_origin.of_call(ctx), runs.person_started_it(sid, ctx.assignment_run_id)))
                return "Done."

            async def events(self, *_, **__):
                yield runs.text(await self.ask())
                yield runs.result(True)

        async def brain(sid, *_, **__):
            answering.append(sid)
            store.update_document(sid, lambda doc: doc.update(owner_user="rowan"))     # as with one person: this test has several
            return Brain(), False
        with patch.object(chat_service, "_get_brain", brain), patch.object(agent_service, "chat_endpoint", return_value="e"), \
                patch.object(chat_service, "_resolve_endpoint", return_value={"id": "e", "name": "E", "kind": "local", "model": "m"}):
            for who, bot in (("Kip", kip), ("another bot", self.pia)):
                for key, label in (("conn:made-up", "Telegram"), ("discord:made-up", "Discord")):
                    for theirs in (True, False):
                        with self.subTest(who, channel=label, theirs=theirs):
                            told.clear()
                            asyncio.run(agent_routing.direct(agent_service.get(bot), "which mail accounts?", key, label, theirs=theirs))
                            self.assertEqual(len(told), 2, "asked in both ways")
                            for said, by_hand, asked in told:
                                self.assertRegex(said, "connected before sign-in was turned on|does not use them yet")
                                self.assertFalse(by_hand)
                                self.assertEqual(asked, theirs, "Kip's own rule reads it")

    def turns(self):
        """Every live turn runs this in place of a model: it lists its mail accounts as Claude's tools do, in a connection kept
        from a turn of the other kind, and as a command line does, with its token, and notes what it could use."""
        from core import runs, tool_access
        from routes import tool_routes
        from services import chat_family, chat_live, chat_service
        seen, self.starts = [], None
        kept = {}
        for by_hand in (True, False):
            with job_origin.job(by_hand):
                kept[by_hand] = contextvars.copy_context()

        async def turn(sid, text, *_, **__):
            run = chat_service._run_context(sid, {"id": "e", "kind": "local", "model": "m"}, True)
            runs.enter(run)
            try:
                token = tool_access.issue(sid, True)
                request = SimpleNamespace(client=SimpleNamespace(host="127.0.0.1"), headers={"X-JARVIS-Tool-Token": token})
                ctx = tool_registry.ToolContext(session_id=sid, is_admin=True)
                told = [await self.ask(ctx, kept[not run.by_hand]), await self.ask(ctx), await self.ask(tool_routes._context(request))]
                self.assertEqual(len({"does not use them yet" in one for one in told}), 1, told)
                seen.append((text.split(" ")[0], "older" if "does not use them yet" not in told[0] else "none"))
                if text == "Go":
                    with job_origin.job(job_origin.of_call(ctx)):
                        chat_family.start_child(sid, "Brief")
                yield "Done."
            finally:
                runs.leave(run)
        patch.object(chat_service, "stream_message", turn).start()

        def go(sid, text="Hello", **how):
            async def whole():
                chat_live.start(sid, text, [], True, "", [], user="rowan", **how)
                for _ in range(300):
                    if not chat_live._tasks and not chat_family._delivering:
                        break
                    await asyncio.sleep(0.02)
            seen.clear()
            asyncio.run(whole())
            return list(seen)
        return go

    def test_a_turn_of_a_chat_whoever_answers_and_however_its_tools_come_back(self):
        self.all_three()
        go, chat = self.turns(), self.chat()
        self.assertEqual(go(chat, by_hand=True), [("Hello", "older")])
        self.assertEqual(go(chat, unattended=True), [("Hello", "none")], "a turn nobody typed, in the same chat")
        self.assertEqual(go(chat, from_phone=True), [("Hello", "older")])
        self.assertEqual(go(chat), [("Hello", "none")], "not known")
        self.assertEqual(go(chat, unattended=True, persons_job=True), [("Hello", "older")])

    def test_a_nested_chat_and_the_way_back_go_with_the_job(self):
        self.all_three()
        go = self.turns()
        self.assertEqual(go(self.chat(), "Go", by_hand=True), [("Go", "older"), ("Brief", "older"), ("Report", "older")])
        self.assertEqual(go(self.chat(), "Go"), [("Go", "none"), ("Brief", "none"), ("Report", "none")])

    def test_a_chat_kip_starts_goes_with_his_job(self):
        from services import chat_live, kip_full_access
        self.bot_here()     # with a local model, which his new chat runs on
        for by_hand in (True, False, job_origin.STEP):
            with self.subTest(by_hand), patch.object(chat_live, "start", return_value={"turn_id": "t"}) as start, \
                    patch.object(kip_full_access, "owner", return_value="rowan"), patch.object(kip_full_access, "record"), job_origin.job(by_hand):
                kip_full_access.prompt_chat(SimpleNamespace(agent_id="kip", session_id="s", turn_taint=None), "Look at this")
                self.assertIs(start.call_args.kwargs["persons_job"], by_hand is True)
                from services import chat_service
                chat_service._busy.clear()

    def test_a_message_that_waited_in_a_chat_keeps_whose_job_it_is(self):
        from services import bot_model_holds, chat_bot_service
        self.bot_here()
        for persons in (True, False, job_origin.STEP):
            chat = self.chat()
            store.update_document(chat, lambda doc: doc.update(attached_agent_id=self.pia))
            with self.subTest(persons), patch.object(chat_bot_service, "busy_elsewhere", return_value=True), \
                    patch.object(chat_bot_service, "_later"), patch.object(bot_model_holds, "hold") as hold:
                self.assertTrue(chat_bot_service.hold_back(self.doc(chat), text="Brief", index=0, owner="rowan", context="", turn_note="",
                                                           report_to=None, is_admin=False, persons_job=persons))
                self.assertIs(hold.call_args.kwargs["payload"]["persons_job"], persons)
            run = {"prompt": "Brief", "_agent_id": self.pia, "_owner": "rowan", "_persons_job": persons, "_model_hold": {"index": 0, "states": []}}
            with self.subTest(persons), patch.object(chat_bot_service, "_tell"), patch.object(bot_model_holds, "hold") as hold:
                self.assertTrue(chat_bot_service.hold_turn(chat, run, is_admin=False, attachment_ids=[], references=[], context="", turn_note=""))
                self.assertIs(hold.call_args.kwargs["payload"]["persons_job"], persons, "its turn found no model")

    def test_messages_to_a_bot(self):
        from core import bot_chat_store as door
        from services import bot_chat_service, chat_live
        clean = lambda **how: bot_chat_service._clean_payload({"text": "Hi", "send_id": "send-1234", **how})
        typed, phone, sent = clean(by_hand=True), clean(by_phone=True), clean()
        merged = lambda *payloads: door.merged_payload([{"payload": p} for p in payloads])
        cases = {"typed": (typed, True), "typed on the phone": (phone, True), "sent by Kairos": (sent, False),
                 "an approved step": (clean(send_id="parked-1234"), job_origin.STEP), "queued before the update": ({**sent, "by_hand": True}, True),
                 "two typed ones": (merged(typed, phone), True), "joined with one of Kairos's": (merged(typed, sent), False),
                 "a step of their goal": ({**sent, "persons_job": True}, True), "a step of another": ({**sent, "persons_job": False}, False)}
        for name, (payload, expected) in cases.items():
            with self.subTest(name), patch.object(chat_live, "start") as start, patch.object(bot_chat_service, "_runtime"):
                bot_chat_service._launch("rowan", "s", {"id": "b"}, payload, 0, "g", "")
                self.assertIs(start.call_args.kwargs["persons_job"], expected)

    def test_a_message_kip_sends_one_of_his_chats_goes_with_his_job(self):
        from core import bot_chat_store
        from services import bot_chat_service, front_desk_tasks
        chat = self.bot_here()
        store.update_document(chat, lambda doc: doc.update(owner_user="rowan"))
        for by_hand in (True, False, job_origin.STEP):
            with self.subTest(by_hand), patch.object(front_desk_tasks, "front_context", return_value=({"id": self.pia}, "rowan")), \
                    patch.object(bot_chat_service, "require"), patch.object(bot_chat_service, "_check_send"), \
                    patch.object(bot_chat_service, "_admit") as admit, job_origin.job(by_hand):
                front_desk_tasks.send_internal(chat, "Look at this", send_id="send-1234")
                self.assertIs(bot_chat_store.persons_job(admit.call_args.args[3]), by_hand is True)

    def test_every_step_of_a_goal_is_as_its_first(self):
        from services import bot_chat_service, bot_goal_runs
        self.bot_here()
        for how, expected in (({"by_hand": True}, True), ({}, False), ({"persons_job": job_origin.STEP}, False)):
            with self.subTest(how):
                payload = {**bot_chat_service._clean_payload({"text": "Clean up", "send_id": "send-1234", "mode": "goal"}), **how}
                run = bot_goal_runs.begin("rowan", "s", self.pia, payload, "g")
                self.addCleanup(bot_goal_runs._RUNS.pop, "s", None)
                with patch.object(bot_chat_service, "_admit", return_value={"turn_id": "t", "message_id": "m"}) as admit, \
                        patch.object(bot_goal_runs, "_frame"):
                    asyncio.run(bot_goal_runs._next_step(run, "Go on"))
                self.assertEqual(admit.call_args.args[3]["mode"], "goal-step")
                from core import bot_chat_store
                self.assertIs(bot_chat_store.persons_job(admit.call_args.args[3]), expected)

    def test_what_a_colleague_does_and_the_way_back(self):
        from core import task_scheduler
        from services import agent_handoff, chat_service
        from services.task_service import task_service
        chat = self.bot_here()
        for by_hand in (True, False):
            with self.subTest(by_hand):
                with job_origin.job(by_hand):
                    event = agent_handoff.hand_off(self.pia, "Look it up", chat, [])
                    asked = agent_handoff._persons_job()
                card = task_service.get_task(event["card_id"])
                self.addCleanup(task_service.delete_task, card["id"])
                self.assertIs(job_origin.of_task(card["id"]), by_hand)
                ran, said = [], []

                async def run(task, source):
                    ran.append((job_origin.by_hand(), accounts.alone()))

                async def send(*_, **__):
                    said.append((job_origin.by_hand(), accounts.alone()))
                    return "Done."
                with patch.object(task_scheduler, "_run_task_tagged", run), job_origin.job(not by_hand):    # whoever wakes it
                    asyncio.run(task_scheduler._run_task(card, "event"))
                with patch.object(chat_service, "send_message", send), job_origin.job(not by_hand):
                    asyncio.run(agent_handoff._resume({"session_id": chat, "agent_id": self.pia, **asked}, "They are back"))
                self.assertEqual((ran, said), ([(by_hand, not by_hand)], [(by_hand, not by_hand)]))

    def test_tasks_and_cards(self):
        for task, expected in (({"schedule_kind": "daily"}, False), ({"schedule_kind": "daily", "requester": {"by_hand": True}}, False),
                               ({"schedule_kind": "card"}, False), ({"schedule_kind": "card", "by_hand_on": None}, True),
                               ({"schedule_kind": "card", "requester": {"by_hand": True}}, True), ({"schedule_kind": "card", "reply_to": "s"}, False)):
            with self.subTest(task):
                self.assertIs(job_origin.of_task(task), expected)
        self.assertFalse(job_origin.of_task("gone"))
        context = tool_registry.ToolContext
        self.assertFalse(job_origin.of_call(context(owner_user="rowan")) or job_origin.of_call(context(session_id="gone")))

    def test_a_command_lines_token_says_it_where_no_chat_can(self):
        from core import tool_access
        from routes import tool_routes
        for by_hand in (True, False):
            with job_origin.job(by_hand):
                token = tool_access.issue(None, False)
            request = SimpleNamespace(client=SimpleNamespace(host="127.0.0.1"), headers={"X-JARVIS-Tool-Token": token})
            self.assertIs(job_origin.of_call(tool_routes._context(request)), by_hand)
            tool_access.revoke(token)

    def test_a_yes_to_a_step_of_work_that_ran_by_itself(self):
        """That turn is the person's; what it starts or hands on is not."""
        from core import runs, tool_access
        from routes import tool_routes
        from services import agent_handoff, kip_full_access
        self.all_three()
        go = self.turns()
        self.assertEqual(go(self.chat(), "Go", unattended=True, persons_job=job_origin.STEP), [("Go", "older"), ("Brief", "none"), ("Report", "none")])
        parent = self.chat()
        self.assertEqual(go(self.chat(), unattended=True, persons_job=job_origin.STEP, report_to=parent), [("Hello", "older"), ("Report", "none")],
                         "a nested chat's own approved step, and its answer")
        with job_origin.job(job_origin.STEP):
            self.assertEqual((job_origin.by_hand(), accounts.alone(), agent_handoff._persons_job()), (True, False, {}))
            self.assertEqual(runs.RunContext("chat", session_id="s").by_hand, job_origin.STEP)
            token = tool_access.issue(None, False)
            self.assertEqual(job_origin.of_call(tool_registry.ToolContext(task_id="gone")), job_origin.STEP, "the run of a task that goes on")
        self.addCleanup(tool_access.revoke, token)
        request = SimpleNamespace(client=SimpleNamespace(host="127.0.0.1"), headers={"X-JARVIS-Tool-Token": token})
        self.assertEqual(job_origin.of_call(tool_routes._context(request)), job_origin.STEP)

    def test_a_step_keeps_whose_job_it_stopped(self):
        """However it was put away, and after a restart: the row says it."""
        from core import runs
        from services import bot_chat_service, chat_card_inbox, chat_live, parked_steps, task_park
        from services.task_service import task_service
        bots, step = self.bot_here(), {"tool": "made_up_tool", "arguments": {"to": "x"}, "title": "Send it"}
        for persons, expected in ((True, True), (job_origin.STEP, job_origin.STEP), (False, job_origin.STEP)):
            with self.subTest(persons):
                chat = self.chat()
                with job_origin.job(persons):
                    run = runs.RunContext("chat", session_id=chat)
                with patch.dict(runs._BY_SESSION, {chat: run}):     # asked for in the connection's own context
                    row = chat_card_inbox.keep(session_id=chat, **step)
                with patch.object(chat_live, "start", return_value={"turn_id": "t"}) as start:
                    chat_card_inbox.answer(row["id"], True, "rowan")
                self.assertEqual(start.call_args.kwargs["persons_job"], expected)
                from services import chat_service
                chat_service._busy.clear()

                with job_origin.job(persons):
                    row = parked_steps.park(owner="rowan", bot_id=self.pia, thread_id=bots, row_id="r", description="", **{**step, "arguments": {"to": str(persons)}})[0]
                with patch.object(parked_steps, "_goes_on_here", return_value=False), patch.object(bot_chat_service, "_admit") as admit:
                    self.assertTrue(parked_steps._carry_on(row))
                from core import bot_chat_store
                self.assertEqual(bot_chat_store.persons_job(admit.call_args.args[3]), expected)
                self.assertEqual(bot_chat_store.persons_job(bot_chat_store.merged_payload([{"payload": admit.call_args.args[3]}, {"payload": {"send_id": "typed-123", "text": "Hi", "by_hand": True}}])),
                                 expected, "answered together with a typed one")

                task = task_service.create_task("Brief", "Write it.", "daily", run_time="08:00")
                self.addCleanup(task_service.delete_task, task["id"])
                with job_origin.job(persons):
                    row = task_park.park(task_id=task["id"], owner="rowan", **step)
                self.assertEqual(self.goes_on(task_park._resume, row), [(expected, False)])

    def goes_on(self, start, *args):
        """What the run is that this starts in the background."""
        from core import task_scheduler
        ran = []

        async def begun(task, source):
            ran.append((job_origin.now(), accounts.alone()))

        async def whole():
            before = asyncio.all_tasks()
            start(*args)
            await asyncio.gather(*(asyncio.all_tasks() - before))
        with patch.object(task_scheduler, "_run_begun", begun):
            asyncio.run(whole())
        return ran

    def test_a_card_whose_words_others_changed_is_no_longer_the_persons_job(self):
        from services.task_service import task_service
        for kind, who, kept in (("their turn", True, True), ("work of its own", False, False), ("a step they allowed", job_origin.STEP, False)):
            with self.subTest(kind):
                card = task_service.create_task("Draft", "Draft it.", "card", status="ready", requester={"kind": "bot", "by_hand": True})
                self.addCleanup(task_service.delete_task, card["id"])
                task_service._tasks[card["id"]]["by_hand_on"] = "a-key"
                with job_origin.job(who):
                    task_service.update_task(card["id"], name="Draft two", prompt="Draft it.")
                    self.assertTrue(job_origin.of_task(card["id"]), "the same words")
                    task_service.update_task(card["id"], prompt="Send it to everybody.")
                self.assertIs(job_origin.of_task(card["id"]), kept)
                self.assertIs("by_hand_on" in task_service.get_task(card["id"]), kept)
                self.assertEqual(task_service.get_task(card["id"])["requester"]["kind"], "bot")
        with job_origin.job(False):
            task_service.update_task(card["id"], as_person=True, prompt="Their own words.")

    def test_a_report_has_its_own_mark_whoever_delivers_it(self):
        from services import chat_family, chat_live, chat_service
        for persons in (True, False, None):
            parent = self.chat()
            report = {"id": "c", "title": "Brief", "status": "done", "line": "Done.", "at": time.time(), "text": "Done.", "clipped": False,
                      "parent_id": parent, **({} if persons is None else {"persons_job": persons})}
            with self.subTest(persons), patch.object(chat_live, "start", return_value={"turn_id": "t"}) as start, \
                    patch.object(chat_family, "_delivered"), job_origin.job(not persons):
                asyncio.run(chat_family._deliver(parent, report))
                self.assertIs(start.call_args.kwargs["persons_job"], persons is True)
            chat_service._busy.clear()

    def test_a_rooms_round_is_the_persons_job(self):
        from services import bot_room_turns
        seen, rows = [], [[{"id": "q", "payload": {}}], []]

        async def round_(*_):
            seen.append((job_origin.by_hand(), accounts.alone()))
        with patch.object(bot_room_turns, "store") as kept, patch.object(bot_room_turns, "_queue_frame"), \
                patch.object(bot_room_turns, "_round", round_), accounts.by_itself():
            kept.queue_list.side_effect = rows
            asyncio.run(bot_room_turns._drain("r", "t"))
        self.assertEqual(seen, [(True, False)])

    def test_the_chats_own_run_counts_before_a_task_it_was_started_from(self):
        """A typed message that waited may start where a scheduled run ends, and its tools then still carry that task."""
        from core import runs
        ctx = tool_registry.ToolContext(session_id="s", task_id="gone")
        for by_hand in (True, False):
            with job_origin.job(by_hand):
                run = runs.RunContext("chat", session_id="s")
            with self.subTest(by_hand), patch.object(job_origin, "of_task", return_value=not by_hand), \
                    patch.dict(runs._BY_SESSION, {"s": run}):
                self.assertIs(job_origin.of_call(ctx), by_hand)

    def test_an_incident_is_work_of_its_own(self):
        from services import bot_incidents, chat_service
        said, chat = [], self.bot_here()

        async def send(*_, **__):
            said.append((job_origin.by_hand(), accounts.alone()))
            return "Done."
        from services import agent_handoff, bot_threads
        with patch.object(chat_service, "send_message", send), patch.object(agent_handoff, "go_on_here", send), \
                job_origin.job(True):    # met during a turn the person typed
            for here in (False, True):
                with patch.object(bot_threads, "goes_on_here", return_value=here):
                    asyncio.run(bot_incidents._dispatch(self.pia, chat, "It failed", f"i{here}"))
        self.assertEqual(said, [(False, True)] * 2)

    def test_the_two_places_outside_a_tool_call(self):
        """A code for somebody the person invited goes out; the look for bounced mail does not open an older inbox."""
        from routes import share_routes
        from services import email_checks, send_guard
        self.all_three()
        seen = []

        async def send(*_):
            seen.append(len(email_send.accounts("rowan")))
        grant = {"scope": "person", "owner_account": accounts.LOCAL_ID, "owner_user": "rowan", "kind": "chat", "item_id": "x", "email": "lee@example.com"}
        body = SimpleNamespace(token="t", install="i")
        with patch.object(share_routes, "_enter", return_value=None), patch.object(share_routes, "_json", AsyncMock(return_value=body)), \
                patch.object(share_routes.share_store, "resolve", return_value=grant), patch.object(share_routes.share_mail, "send", send), \
                patch.object(share_routes.share_store, "issue_code", return_value="123"), patch.object(share_routes, "_sharer", return_value="R"), \
                patch.object(share_routes.share_view, "title_of", return_value="T"), accounts.by_itself():
            self.assertEqual(asyncio.run(share_routes.request_code(None)).status_code, 200)
        self.assertEqual(seen, [3])
        row = {"outcome": "sent", "at": time.time(), "from": "me@example.com", "to": ["lee@example.com"], "owner": "rowan"}
        rows = AsyncMock(side_effect=lambda *_, **__: seen.append(accounts.alone()) or [])
        with patch.object(send_guard, "_ledger", return_value=[row]), patch.object(email_checks, "_rows", rows):
            asyncio.run(email_checks.bounce_sweep())
        self.assertEqual(seen, [3, True])

    def test_their_chat_from_before_sign_in_opens_when_they_are_no_longer_an_admin(self):
        from fastapi import HTTPException
        from services import chat_live
        chat = self.chat(owner="local")
        with patch.object(auth_manager, "is_admin", return_value=False):
            self.assertEqual(chat_live.require_session(chat, "rowan")["id"], chat)
            for who in ("bea", "cass", "guest"):
                with self.subTest(who), self.assertRaises(HTTPException):
                    chat_live.require_session(chat, who)

    def test_the_daily_brief_reads_none_of_them(self):
        self.all_three()
        with patch.object(email_read, "watch_headers", new=AsyncMock(return_value=[])) as read:
            self.assertEqual(asyncio.run(email_read.brief_unread("rowan", 0)), ([], []))
            read.assert_not_awaited()
            asyncio.run(email_read.brief_unread("local", 0))
            self.assertEqual(read.await_count, 3)

    def test_the_backup_contact_gets_no_email_from_them(self):
        self.all_three()
        with patch.object(email_send, "send", new=AsyncMock()) as sent, patch("core.auth.owner_or_default", return_value="rowan"):
            self.assertFalse(asyncio.run(watchdog._email_backup("kin@example.com", {"id": "a", "text": "x", "at": 0}, time.time())))
        sent.assert_not_awaited()

    # -- a draft from before sign-in, approved by hand ---------------------------------------------------------------

    def test_an_older_draft_goes_once_for_its_person_and_for_nobody_else(self):
        from core import send_rules
        from services import email_batches, send_guard, send_queue
        self.all_three()
        for module in (email_batches, send_queue, send_guard):
            Path(module._file()).unlink(missing_ok=True)
            self.addCleanup(Path(module._file()).unlink, missing_ok=True)
        sent = AsyncMock(return_value={"id": "m1"})
        patch.object(send_rules, "refusal", AsyncMock(return_value=None)).start()
        patch.object(send_rules, "after_allow", return_value=None).start()
        for module in (email_batches, send_queue):
            patch.object(module, "enabled", return_value=True).start()
        drafts = []
        for number, address in enumerate(self.ALL):
            message = {"from": address, "to": [f"maya{number}@example.com"], "cc": [], "subject": "Hello", "body": "Hi"}
            drafts.append(send_queue.add("local", message, send_queue._hash(message)))
        for who in ("bea", "cass", "guest", ""):    # a member, a second admin, a guest, nobody
            with self.subTest(who):
                self.assertEqual(send_queue.list_for(who), [])
                self.assertEqual(send_queue.approve(who, drafts)["approved"], [])
        self.assertEqual(email_batches._load(), [])
        self.assertEqual(send_queue.approve("rowan", drafts), {"approved": [d["id"] for d in drafts], "refused": []})
        with patch.object(email_send, "send", sent):
            for _ in range(2):
                asyncio.run(email_batches.send_due(time.time() + 120))
        self.assertEqual(sorted(call.args[0]["from"] for call in sent.await_args_list), sorted(self.ALL))
        self.assertEqual({row["status"] for row in send_queue.list_for("rowan")}, {"sent"})

    # -- what such a run is told, and says ---------------------------------------------------------------------------

    WHY = ("connected before sign-in was turned on, so work that runs by itself does not use", "To let scheduled work use")

    def says(self, text, *addresses):
        for part in (*self.WHY, *addresses):
            self.assertIn(part, text)

    def refusal(self, call):
        try:
            call()
        except (google.GoogleError, graph.MicrosoftError, email_read.ReadRefused, ValueError) as problem:
            return str(problem)
        self.fail("not refused")

    def asks(self):
        draft = {"to": "a@example.com", "subject": "Hello", "body": "Hi"}
        return {
            "Google": (lambda: google.resolve_own_account("rowan", admin=True), "me@example.com"),
            "Google by address": (lambda: google.resolve_own_account("rowan", "me@example.com", admin=True), "me@example.com"),
            "calendar": (lambda: google.resolve_own_account("rowan", calendar=True, admin=True), "me@example.com"),
            "Microsoft": (lambda: graph.require("rowan", None, "mail_read"), "me@example.org"),
            "Microsoft by address": (lambda: graph.require("rowan", "me@example.org", "mail_read"), "me@example.org"),
            "read": (lambda: email_read._pick("rowan", None), "me@example.com"),
            "read by address": (lambda: email_read._pick("rowan", "me@example.net"), "me@example.net"),
            "send": (lambda: email_send.validate({**draft, "from_account": "me@example.org"}, "rowan"), "me@example.org"),
        }

    def test_the_refusal_names_the_account_and_what_to_do(self):
        self.all_three()
        for name, (call, address) in self.asks().items():
            with self.subTest(name), accounts.afresh(True) as notes:
                said = self.refusal(call)       # it may go into a run's error, a card, a log
                self.assertNotIn("@", said)
                self.assertRegex(said, self.PLAIN)
                self.says(notes[-1], address)
                notes.others = lambda: False
                self.says(self.refusal(call), address)
        with accounts.afresh(True) as notes:
            notes.others = lambda: False
            self.assertIn("add it again once in the Email tab", self.refusal(self.asks()["read by address"][0]))
            self.assertIn("sign in to it again once in Library", self.refusal(self.asks()["send"][0]))
            self.assertNotIn("me@example.com", self.refusal(lambda: email_read._pick("rowan", "other@example.com")))

    PLAIN = "connected before sign-in was turned on is not used by work that runs by itself yet.*in Library"

    def test_nobody_else_is_told_of_it(self):
        self.all_three()
        for who in ("bea", "cass"):
            with accounts.by_itself():
                self.assertNotIn("@", self.refusal(lambda: google.resolve_own_account(who, "g1")) + self.refusal(lambda: graph.resolve_account(who, "m1")))
                self.assertEqual(email_send.left_out(who), "")

    def test_an_account_connected_since_is_no_such_case(self):
        self.all_three("rowan")
        with accounts.by_itself() as notes:
            self.assertEqual(email_send.left_out("rowan"), "")
        self.assertEqual(notes, [])

    def test_work_under_the_older_name_may_use_one_connected_since(self):
        self.all_three("rowan")
        with accounts.by_itself():
            self.assertEqual(addresses(email_send.accounts("local")), self.ALL)

    def test_the_model_is_told_and_the_result_says_it(self):
        self.all_three()
        spec_call = tool_registry.call("list_email_accounts", {}, tool_registry.ToolContext(task_id="t1", owner_user="rowan", is_admin=True), "claude")
        with patch.object(tool_registry, "_tab_task_owner", return_value="rowan"), patch.object(tool_registry, "_grant_refusal", return_value=None):
            told = asyncio.run(spec_call)
        self.assertNotIn("@", str(told), "what its model writes is handed on")
        self.assertRegex(str(told), self.PLAIN)
        self.says(older_accounts.once("t1", []), *self.ALL)
        older_accounts.keep("t1", ["why"])
        self.assertEqual((older_accounts.once("t1", [{}]), older_accounts.once("t1", [])), ("why", ""))
        older_accounts.keep("t1", ["why", "and another"])
        self.assertEqual(older_accounts.once("t1", [{"accounts_note": "before\nwhy"}]), "and another")
        for run, where in (({"output": "Done."}, "output"), ({"output": "", "error": "It broke."}, "error")):
            self.assertEqual(older_accounts.shown({**run, "accounts_note": "why"})[where], f"why\n\n{run[where]}")

    def test_where_others_read_the_turn_is_told_without_an_address(self):
        """A turn nobody started, in a conversation: with its person alone it hears which account, elsewhere only that there is one."""
        from core import turn_taint
        self.all_three()
        alone, channel, group, copy_of_it, room = (self.chat() for _ in range(5))
        store.set_channel_session("discord:made-up", channel)
        store.set_channel_session("conn:made-up:general", group)
        nested, seat_child = self.chat(), self.chat()
        store.update_document(copy_of_it, lambda doc: doc.update(untrusted_context=store.OUTSIDERS))
        store.update_document(room, lambda doc: doc.update(thread={"opened_by": "room"}))
        store.set_family(nested, channel, channel)
        store.set_family(seat_child, room, room)
        clean, read = turn_taint.TurnTaint(), turn_taint.TurnTaint()
        read.mark("a page")
        looked = turn_taint.TurnTaint(looked_outside=True)
        for name, chat, taint, told in (
                ("its person's chat", alone, clean, True), ("the same, nothing known of what it read", alone, None, True),
                ("it read outside text", alone, read, False), ("its own program looked outside", alone, looked, False),
                ("a channel", channel, clean, False), ("a group", group, clean, False), ("copied from one", copy_of_it, clean, False),
                ("nested in one", nested, clean, False), ("a room", room, clean, False), ("nested in a room", seat_child, clean, False),
                ("a chat that is gone", "gone", clean, False), ("no chat", None, clean, False)):
            ctx = tool_registry.ToolContext(session_id=chat, turn_taint=taint, owner_user="rowan", is_admin=True, by_hand=False)
            with self.subTest(name), patch.object(tool_registry, "_tab_task_owner", return_value="rowan"):
                said = asyncio.run(self.ask(ctx))
                if told:
                    self.says(said, *self.ALL)
                else:
                    self.assertNotIn("@", said)
                    self.assertRegex(said, self.PLAIN)
                self.assertIn("me@example.com", asyncio.run(self.ask(dataclasses.replace(ctx, by_hand=True))), "asked for by the person, it is simply used")

    # -- what a run hands on has no address in it ---------------------------------------------------------------------

    def runs_twice(self, task, reply="Two bills are due."):
        """Two runs of it whose model asks for the mail accounts. What went to the channel and to the hooks."""
        from core import outbox, task_scope
        from services import task_service as tasks
        self.all_three()
        sent, hooked = [], []

        async def model(brain, prompt, row, surface, used=None):
            told = await self.ask(tool_registry.ToolContext(task_id=row["id"], owner_user="rowan", is_admin=True), contextvars.copy_context())
            self.assertRegex(told, self.PLAIN)
            return reply
        brain = SimpleNamespace(connect=AsyncMock(), disconnect=AsyncMock())
        with patch.object(task_scheduler.file_checkpoints, "around_turn", lambda *_, **__: contextlib.nullcontext()), \
                patch.object(task_scheduler, "complete", model), patch.object(task_scheduler, "_task_brain", return_value=brain), \
                patch.object(outbox, "enqueue", lambda key, channel, text, **_: sent.append(text) or "d1"), patch.object(outbox, "get", return_value=None), \
                patch.object(tasks, "_hook", lambda name, data: hooked.append(data.get("output"))), \
                patch.object(tool_registry, "_tab_task_owner", return_value="rowan"), patch.object(task_scope, "owner_for", return_value="rowan"):
            for _ in range(2):
                asyncio.run(task_scheduler._run_task_tagged(task_service.get_task(task["id"]), "manual"))
        for text in [*sent, *hooked]:
            self.assertNotIn("example", text)
        self.assertTrue(hooked)
        return sent

    def read(self, task_id):
        """The run history page, newest first."""
        from routes import task_routes
        with patch.object(task_service, "visible_to", return_value=True):
            return [run["output"] for run in asyncio.run(task_routes.list_task_runs(task_id, "rowan"))]

    def test_a_repeating_task_that_reports_to_a_group_channel(self):
        task = task_service.create_task("Bills", "Look.", "interval", interval_seconds=3600, deliver_to_channel="group")
        self.addCleanup(task_service.delete_task, task["id"])
        sent = self.runs_twice(task)
        self.assertEqual(sent, ["**Bills**\nTwo bills are due."] * 2)
        second, first = self.read(task["id"])
        self.assertEqual(second, "Two bills are due.", "said once")
        self.says(first, *self.ALL)
        self.assertTrue(first.endswith("\n\nTwo bills are due."))
        self.assertEqual([run["output"] for run in task_service.list_runs(task["id"])], ["Two bills are due."] * 2, "for a model, a tab, the next run")

    def test_a_busy_task_says_it_again_once_its_history_no_longer_does(self):
        from services import task_service as tasks
        note = "me@example.com was left alone."
        task = task_service.create_task("Bills", "Look.", "interval", interval_seconds=300)
        self.addCleanup(task_service.delete_task, task["id"])
        for turn in range(2 * tasks.MAX_RUNS_PER_TASK + 1):
            older_accounts.keep(task["id"], [note])
            task_service.record_run(task["id"], output="Done.")
            self.assertEqual(sum(note in text for text in self.read(task["id"])[:tasks.MAX_RUNS_PER_TASK]), 1, f"the history after run {turn + 1} says it once")
        self.assertEqual(len(self.read(task["id"])), tasks.MAX_RUNS_PER_TASK)
        self.assertNotIn("example", json.dumps(task_service.get_task(task["id"])))

    def test_a_card_done_for_another_bot(self):
        from services import agent_handoff
        chat = self.bot_here()
        card = task_service.create_task("Bills", "Look.", "card", status="ready", agent_id=self.pia,
                                        requester={"kind": "bot", "agent_id": "x", "session_id": chat, "run_id": "r", "created_at": time.time()})
        self.addCleanup(task_service.delete_task, card["id"])
        task_service.claim_next_card(card_id=card["id"], source="trigger")
        with patch.object(agent_handoff, "finished") as back, patch.object(agent_handoff, "route_for_card", return_value=None), \
                patch.object(task_service, "mark_running"):
            self.runs_twice(card)
        self.assertEqual({call.args[1] for call in back.call_args_list}, {"Two bills are due."})
        self.assertNotIn("example", json.dumps(task_service.get_task(card["id"])), "nor anything on the card, which others read")
        self.says(self.read(card["id"])[-1], *self.ALL)

    def test_a_mail_check_that_does_not_run_says_it(self):
        from core import task_scope
        from services import routine_access
        self.all_three()
        task = {"id": "t1", "name": "Mail", "routine": {"checks": ["mail"]}}
        with patch.object(task_scope, "owner_for", return_value="rowan"):
            found = [p for p in routine_access.check(task)["problems"] if p["what"] == "your inbox"]
            page = routine_access.for_person(task, {"problems": found}, "rowan")["problems"]
        self.assertNotIn("@", str(found))
        self.assertRegex(f"{found[0]['why']} {found[0]['fix']}", self.PLAIN)
        self.says(f"{page[0]['why']} {page[0]['fix']}", *self.ALL)

    def test_a_routine_that_does_not_run_for_it_names_them_only_where_its_person_reads(self):
        """Its only check is mail. The run's error goes to the feed, hooks, the task's record, tools and other readers of the list."""
        from core import events, task_scope
        from routes import bot_gaps_routes, bot_routine_routes, task_routes
        from services import bot_routines, field_alerts, routine_access, task_service as tasks
        self.all_three()
        self.bot_here()
        made = bot_routines.create_for_owner("rowan", self.pia, {"name": "Mail", "instructions": "Look.", "checks": ["mail"], "enabled": False,
                                                                 "schedule": {"kind": "interval", "every_minutes": 60}}, as_person=True)
        self.addCleanup(task_service.delete_task, made["id"])
        task_service._tasks[made["id"]]["enabled"] = True
        out = []
        note = lambda *a, **k: out.append(str((a, k)))
        with patch.object(task_scope, "owner_for", return_value="rowan"), patch.object(events, "emit", note), patch.object(tasks, "_hook", note), \
                patch.object(field_alerts, "tell_owner_soon", note):
            asyncio.run(task_scheduler._run_task_tagged(task_service.get_task(made["id"]), "trigger"))
            self.assertTrue(any("task.refused" in one for one in out) and any("access:" in one for one in out) and any("finished" in one for one in out), out)
            out += [json.dumps(task_service.get_task(made["id"])), str(bot_routines.list_routines("rowan", True)),
                    str(bot_routines.list_runs("rowan", True, made["id"])), str(bot_routines.routine_summaries("rowan", True)),
                    *(run["error"] for run in task_service.list_runs(made["id"])),
                    str(asyncio.run(tool_registry._list_task_runs({}, tool_registry.ToolContext())))]
            for one in out:
                self.assertNotIn("example", one)
            self.assertIn("connected before sign-in was turned on is not used by work", task_service.list_runs(made["id"])[0]["error"])
            admin = lambda *_: True
            with patch.object(bot_routine_routes, "_is_admin", admin), patch.object(task_service, "visible_to", return_value=True), \
                    patch.object(bot_gaps_routes, "_need"), patch.object(bot_gaps_routes.auth_manager, "is_admin", admin), patch.object(routine_access, "enabled", return_value=True):
                row = asyncio.run(bot_routine_routes.list_routines(bot_id=None, start=None, end=None, user="rowan"))["routines"][0]
                joined = next(r for r in asyncio.run(bot_routine_routes.automations(user="rowan")) ["automations"] if r["id"] == made["id"])
                task = next(t for t in asyncio.run(task_routes.list_tasks("rowan")) if t["id"] == made["id"])
                again = asyncio.run(task_routes.check_task_access_again(made["id"], "rowan"))
                tried = bot_gaps_routes.routine_dry_run(made["id"], bot_gaps_routes.DryRun(), "rowan")
                changed = bot_routines.patch("rowan", True, made["id"], {"enabled": True}, person=True)
            for name, page in (("Routines", row["access_check"]), ("Automations", joined["routine"]["access_check"]), ("Tasks", task["access_check"]),
                               ("Check again", again), ("its task", again["task"]["access_check"]), ("Try it", tried), ("turned on", changed["access_check"])):
                with self.subTest(name):
                    problem = next(p for p in page["problems"] if p["what"] == "your inbox")
                    self.says(f"{problem['why']} {problem['fix']}", *self.ALL)
            self.says(row["last_run"]["error"], *self.ALL)
            # another admin may open all of it, and is not its person
            from routes import agent_routes
            with patch.object(bot_routine_routes, "_is_admin", admin), patch.object(task_routes.auth_manager, "is_admin", admin), \
                    patch.object(bot_gaps_routes, "_need"), patch.object(routine_access, "enabled", return_value=True):
                for user in ("rowan", "cass"):
                    pages = {"Routines": asyncio.run(bot_routine_routes.list_routines(bot_id=None, start=None, end=None, user=user)),
                             "a routine": asyncio.run(bot_routine_routes.get_routine(made["id"], user=user)),
                             "its runs": asyncio.run(bot_routine_routes.routine_runs(made["id"], 30, user)),
                             "Automations": asyncio.run(bot_routine_routes.automations(user=user)),
                             "Tasks": asyncio.run(task_routes.list_tasks(user)), "a task's runs": asyncio.run(task_routes.list_task_runs(made["id"], user)),
                             "Check again": asyncio.run(task_routes.check_task_access_again(made["id"], user)),
                             "Try it": bot_gaps_routes.routine_dry_run(made["id"], bot_gaps_routes.DryRun(), user),
                             "the bot's runs": asyncio.run(agent_routes.get_agent(self.pia, user))["runs"],
                             "turned on": bot_routines.patch(user, True, made["id"], {"enabled": True}, person=True),
                             "Tasks, turned on": asyncio.run(task_routes.update_task(made["id"], task_routes.UpdateTaskRequest(enabled=True), user)),
                             "Tasks, another model": asyncio.run(task_routes.update_task(made["id"], task_routes.UpdateTaskRequest(endpoint_id=""), user))}
                    for name, page in pages.items():
                        with self.subTest(name, user=user):
                            self.assertEqual("me@example.com" in str(page), user == "rowan")
                self.runs_it_now(made["id"])
                turned_on = asyncio.run(task_routes.update_task(made["id"], task_routes.UpdateTaskRequest(enabled=True), "rowan"))
                self.says(str(turned_on["access_check"]), "me@example.com")
                patched = asyncio.run(bot_routine_routes.patch_routine(made["id"], bot_routine_routes.PatchBody(enabled=True), "rowan"))
                self.says(str(patched["access_check"]), "me@example.com")
            self.assertNotIn("example", json.dumps(task_service.get_task(made["id"])), "reading it keeps nothing on the task")

    def runs_it_now(self, ident):
        """The answer of Run now, both ways it is given."""
        from types import SimpleNamespace
        from routes import task_routes
        at_once = SimpleNamespace(headers={"prefer": "respond-async"})

        async def answered(request, user):
            said = await task_routes.run_task_now(ident, request, user)
            if not request:
                return said
            said = json.loads(said.body)
            if said["outcome"] != "running":
                return said
            # It may answer while the run still goes on; the page then reads the list, as the same person.
            await asyncio.gather(*task_routes._async_runs)
            return next(r for r in await task_routes.list_task_runs(ident, user) if r["id"] == said["id"])

        for name, request in (("waits for it", None), ("at once", at_once)):
            for user in ("cass", "rowan"):
                with self.subTest(name, user=user):
                    task_service._runs[:] = [r for r in task_service._runs if r["task_id"] != ident]
                    said = asyncio.run(answered(request, user))
                    self.assertIn("connected before sign-in", said["error"])
                    self.assertEqual("me@example.com" in str(said), user == "rowan")

    def test_an_inbox_item_keeps_what_one_person_reads_also_when_it_is_brought_up_to_date(self):
        from services.agent_service import agent_service
        self.bot_here()
        for page in ("first", "second"):
            item = agent_service.add_item(self.pia, "report", "T", "plain", topic="made-up", for_person=("rowan", page))
            self.assertEqual((item["body"], item["for_person"]), ("plain", ("rowan", page)))
        self.assertEqual(item["run_count"], 2)

    def test_a_tasks_run_in_its_persons_own_chat_is_told_without_an_address(self):
        """What it writes is handed on, wherever it runs; its record has the note."""
        from core import turn_taint
        self.all_three()
        ctx = tool_registry.ToolContext(session_id=self.chat(), task_id="t9", turn_taint=turn_taint.TurnTaint(), owner_user="rowan", is_admin=True, by_hand=False)
        with patch.object(tool_registry, "_tab_task_owner", return_value="rowan"):
            said = asyncio.run(self.ask(ctx))
        self.assertNotIn("@", said)
        self.assertRegex(said, self.PLAIN)
        self.says(older_accounts.once("t9", []), *self.ALL)

    def test_the_daily_brief_says_it_once(self):
        self.all_three()
        task = task_service.create_task("Brief", "", "interval", interval_seconds=3600)
        self.addCleanup(task_service.delete_task, task["id"])
        prompts = []

        async def model(task, prompt, job):
            prompts.append(str(prompt))
            return "Good morning."
        from core import builtin_tasks
        with patch.dict(task_scheduler.BUILTIN_TASKS, {"daily_brief": {**task_scheduler.BUILTIN_TASKS["daily_brief"], "tool_free": True}}), \
                patch.object(task_scheduler, "_tool_free_builtin", model), patch.object(builtin_tasks, "_owner_user", return_value="rowan"):
            for _ in range(2):
                asyncio.run(task_scheduler._run_builtin_task(task_service.get_task(task["id"]), "daily_brief"))
        self.assertEqual([run["output"] for run in task_service.list_runs(task["id"])], ["Good morning."] * 2)
        second, first = self.read(task["id"])
        self.says(first, *self.ALL)
        self.assertEqual((first.count("\n\n"), second), (1, "Good morning."))
        self.assertNotIn("No new unread mail", prompts[0])

    def test_the_backup_contacts_person_reads_it_in_the_inbox_once(self):
        from services import field_alerts, front_desk
        from services.agent_service import agent_service
        self.all_three()
        told, rows, alerts = [], [], []
        with patch("core.auth.owner_or_default", return_value="rowan"), patch.object(front_desk, "bot_id", return_value="kip"), \
                patch.object(agent_service.current(), "get", return_value={"id": "kip"}), \
                patch.object(agent_service.current(), "add_item", lambda *a, **k: rows.append((a, k["for_person"]))), \
                patch.object(field_alerts, "sent", lambda key: key in told), \
                patch.object(field_alerts, "tell_owner_soon", lambda key, text, **_: (told.append(key), alerts.append(text))):
            for _ in range(2):
                self.assertFalse(asyncio.run(watchdog._email_backup("kin@example.com", {"id": "a", "text": "x", "at": 0}, time.time())))
        self.assertEqual((len(told), len(rows)), (1, 1))
        body, (whose, page) = rows[0][0][3], rows[0][1]
        self.assertEqual(whose, "rowan")
        self.assertEqual(alerts, [body])
        self.assertNotIn("example", body)
        self.assertRegex(body, self.PLAIN)
        self.says(page, *self.ALL)
        from services import bot_attention
        from routes import agent_routes
        item = {"id": "x", "title": "t", "body": body, "for_person": [whose, page]}
        for user, read in (("rowan", page), ("cass", body)):
            row = bot_attention._row(user, "item:x", "report", item, {"id": "kip", "name": "Kip"}, actions=[], sessions={})
            self.assertEqual((row["body"], "example" in row["snippet"]), (read, False))
        self.assertNotIn("example", str(agent_routes._items([item])), "the list of all bots' items is for every account")

    # -- beside an account connected since ---------------------------------------------------------------------------

    def test_an_account_connected_since_stays_the_default(self):
        held = google_account("local")
        held["default_account"] = "g1"
        google_account("rowan", "g2", "new@example.com", more=held)
        microsoft_account("rowan", "m2", "new@example.org", more=microsoft_account("local"))
        mailbox("local"), mailbox("rowan", "i2", "new@example.net", more=True)
        self.assertEqual((google.resolve_account("rowan"), graph.resolve_account("rowan")), ("g2", "m2"))
        self.assertEqual(google.status("rowan")["default_account"], "g2")
        self.assertFalse(google.status("rowan")["calendar_connected"], "as before: no calendar was chosen")
        self.assertEqual(google.resolve_own_account("rowan", calendar=True, admin=True), "g2")
        new = ["new@example.com", "new@example.org", "new@example.net"]
        self.assertEqual(addresses(email_read.readable_accounts("rowan")), new + self.ALL)
        self.assertEqual(addresses(email_send.accounts("rowan")), new + self.ALL)

    def test_the_older_one_can_be_made_the_default(self):
        held = google_account("local")
        google_account("rowan", "g2", "new@example.com", more=held)
        microsoft_account("rowan", "m2", "new@example.org", more=microsoft_account("local"))
        google.set_default("g1", user="rowan"), google.set_default("g1", "calendar", user="rowan"), graph.set_default("m1", "rowan")
        self.assertEqual((google.resolve_account("rowan"), google.resolve_calendar_account("rowan"), graph.resolve_account("rowan")),
                         ("g1", "g1", "m1"))

    def test_with_only_older_ones_the_choice_from_then_holds(self):
        held = google_account("local")
        held.update(library_defaults={"local": "g2"}, calendar_defaults={"local": "g2"}, default_account="g1")
        google_account("local", "g2", "two@example.com", more=held)
        held = microsoft_account("local")
        held["defaults"] = {"local": "m2"}
        microsoft_account("local", "m2", "two@example.org", more=held)
        self.assertEqual((google.resolve_account("rowan"), google.resolve_calendar_account("rowan"), graph.resolve_account("rowan")),
                         ("g2", "g2", "m2"))

    def test_the_same_address_connected_since_stands_for_both(self):
        google_account("rowan", "g2", more=google_account("local"))
        microsoft_account("rowan", "m2", more=microsoft_account("local"))
        self.assertEqual([a["id"] for a in google.status("rowan")["accounts"]], ["g2"])
        self.assertEqual([a["id"] for a in graph.status("rowan")["accounts"]], ["m2"])
        google.disconnect("g2", "rowan"), graph.disconnect("m2", "rowan")
        self.assertEqual((google.status("rowan")["accounts"], graph.status("rowan")["accounts"]), ([], []), "the older one does not come back")

    def test_a_switch_turned_off_since_is_not_got_round_by_the_older_one(self):
        held = google_account("rowan", "g2")
        held["accounts"]["g2"].update(email_read_off=True, email_send_off=True)
        write = google_account("rowan", "g2", more={"accounts": {}})
        write["accounts"]["g2"].update(email_read_off=True, email_send_off=True)
        google._save(write)
        mailbox("local", email="me@example.com")
        self.assertEqual(email_read.readable_accounts("rowan"), [])
        self.assertEqual([(a["via"], a["can_send"]) for a in email_send.accounts("rowan")], [("Google", False)])

    # -- signing in again --------------------------------------------------------------------------------------------

    def test_signing_in_again_hands_it_to_every_run(self):
        google._save({**google_account("local"), "client_id": "x.apps.googleusercontent.com"})
        graph_app = {"client_id": "0" * 8}
        microsoft_account("local")

        def http(request):
            if request.url.host == "oauth2.googleapis.com":
                return httpx.Response(200, json={"refresh_token": "new", "access_token": "a", "scope": google.GMAIL_READ_SCOPE + " " + google.GMAIL_SEND_SCOPE})
            if request.url.host == "graph.microsoft.com":
                return httpx.Response(200, json={"id": "u", "mail": "me@example.org"})
            return httpx.Response(200, json={"email": "me@example.com"})
        client = httpx.AsyncClient
        pending = {"verifier": "v", "expires": time.time() + 60, "owner": "rowan", "add": True, "account": None, "extra_scopes": [],
                   "client_id": "x.apps.googleusercontent.com"}
        with patch.object(google.httpx, "AsyncClient", lambda **kw: client(**{**kw, "transport": httpx.MockTransport(http)})), \
                patch.object(graph, "TRANSPORT", httpx.MockTransport(http)), patch.object(graph, "_app", return_value=graph_app):
            google._pending["s"] = pending
            asyncio.run(google.finish_sign_in("s", "code", "http://127.0.0.1:1/api/google/oauth/callback"))
            asyncio.run(graph._save_sign_in({"owner": "rowan", "account": None, "capabilities": ["mail_read"], **graph_app},
                                            {"refresh_token": "r", "access_token": "a", "scope": "Mail.Read"}))
        held = {**google._load()["accounts"], **graph._load()["accounts"]}
        self.assertEqual({ident: row["owner"] for ident, row in held.items()}, {"g1": "local", "m1": "local"}, "the same accounts, their owner as it was")
        with accounts.by_itself():
            self.assertEqual(addresses(email_read.readable_accounts("rowan")), ["me@example.com", "me@example.org"])

    def test_connecting_only_youtube_or_kips_look_is_not_signing_in_again(self):
        def http(request):
            if request.url.host == "oauth2.googleapis.com":
                return httpx.Response(200, json={"refresh_token": "new", "access_token": "a", "scope": scope})
            return httpx.Response(200, json={"email": "me@example.com"})
        client = httpx.AsyncClient
        youtube, kip = list(google.YOUTUBE_UPLOAD_SCOPES), next(iter(google.KIP_SCOPES))
        for name, scope, asked, again in (("YouTube", " ".join(youtube), {"extra_scopes": youtube}, False),
                                          ("Kip", google.KIP_SCOPES[kip], {"kip_reads": [kip]}, False),
                                          ("Gmail", google.GMAIL_READ_SCOPE, {"extra_scopes": [google.GMAIL_READ_SCOPE]}, True)):
            google._save({**google_account("local"), "client_id": "x.apps.googleusercontent.com"})
            google._pending["s"] = {"verifier": "v", "expires": time.time() + 60, "owner": "rowan", "add": True, "account": None,
                                    "extra_scopes": [], "client_id": "x.apps.googleusercontent.com", **asked}
            with self.subTest(name), patch.object(google.httpx, "AsyncClient", lambda **kw: client(**{**kw, "transport": httpx.MockTransport(http)})):
                asyncio.run(google.finish_sign_in("s", "code", "http://127.0.0.1:1/api/google/oauth/callback"))
                self.assertIs("again" in google._load()["accounts"]["g1"], again)
                with accounts.by_itself():
                    self.assertEqual(addresses(email_read.readable_accounts("rowan")), ["me@example.com"] if again else [])

    # -- Kip's watch -------------------------------------------------------------------------------------------------

    def switches(self, user="rowan"):
        return {row["id"]: [kind for kind in row["switches"] if front_desk_access.enabled(row, kind)]
                for row in front_desk_access.sources(user) if row["provider"] != "local"}

    def test_kip_does_not_start_to_watch_them(self):
        self.all_three()
        self.kip["access"] = {name: {ident: {"mail": True, "calendar": True}} for name, ident in (("google", "g1"), ("microsoft", "m1"), ("imap", "i1"))}
        off = {"g1": [], "m1": [], "i1": []}
        self.assertEqual(self.switches(), off, "his switches are from before sign-in")
        self.kip["access"] = {}
        self.assertEqual(self.switches(), off, "nor by the calendar's usual default")
        front_desk_access.migrate_legacy_imap("rowan")
        self.assertEqual(self.switches(), off)
        front_desk_access.set_switches("rowan", "imap", "i1", {"mail": True})
        front_desk_access.set_switches("rowan", "google", "g1", {"mail": True})
        self.assertEqual(self.switches(), {"g1": ["mail"], "m1": [], "i1": ["mail"]}, "his switch, set now, holds")

    def test_kip_goes_on_with_what_he_watches_and_they_can_turn_it_off(self):
        """His conversation is from before sign-in too, so he has watched these all along."""
        self.all_three()
        self.kip["access"] = {"imap": {"i1": {"mail": True}}}
        front_desk_watch.owner.return_value = "local"
        self.assertEqual((self.switches("local")["i1"], self.switches("rowan")["i1"]), (["mail"], ["mail"]))
        front_desk_access.set_switches("rowan", "imap", "i1", {"mail": False})
        self.assertEqual((self.switches("local")["i1"], self.switches("rowan")["i1"]), ([], []))

    # -- the Email tab and Home --------------------------------------------------------------------------------------

    def test_a_person_who_is_no_admin_has_theirs(self):
        """bea has the "local" folder here; as rowan and cass are admins, only a member shows this."""
        from routes import email_routes
        mailbox("local")
        with patch.dict(auth_manager._users["users"]["rowan"], {"account_id": "0123456789ab"}), \
                patch.dict(auth_manager._users["users"]["bea"], {"account_id": accounts.LOCAL_ID}), \
                patch("core.email_triage.load", return_value={"generated_at": 1, "items": [{"account": "me@example.net"}]}):
            self.assertEqual(home_overview._mail("bea")["flagged"], 1)
            self.assertTrue(email_routes._can_see({"owner": "local"}, "bea"))
            self.assertFalse(email_routes._can_see({"owner": "rowan"}, "bea"))


if __name__ == "__main__":
    unittest.main(verbosity=1)
