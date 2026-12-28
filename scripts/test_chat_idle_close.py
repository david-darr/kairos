"""An idle chat's Claude Code process closes, and the next message resumes it (host feature chat_idle_close;
services/chat_idle_close.py). A stand-in for the Claude Code client: no process, no network, no model call.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_chat_idle_close.py
"""
import asyncio
import contextlib
import os
import sys
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory  # noqa: E402

fixture = TestDataDirectory(prefix="kairos-idle-close-")
os.environ["JARVIS_DATA_DIR"] = fixture.name
os.environ.pop("AUTH_ENABLED", None)

from claude_agent_sdk import AssistantMessage, ResultMessage, ToolUseBlock  # noqa: E402
from core import account_migration, accounts, bot_rooms_store, chat_tasks, host_features, permissions, safety_controls, task_scheduler  # noqa: E402
from core import session_manager_store as store  # noqa: E402
from core.auth import auth_manager  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from services import (agent_calls, background_tasks, bot_attention, bot_cards, bot_chat_service, bot_goal_runs,  # noqa: E402
                      bot_model_holds, bot_room_turns, chat_card_inbox, chat_family, chat_idle_close as idle, chat_live,
                      chat_service, outbound_calls, parked_steps)
from services.task_service import task_service  # noqa: E402

# As a start of the app does: every account keeps its chats, cards and lists in its own folder.
account_migration.run(fixture.name, account=accounts.LOCAL_ID, safety=lambda *args, **kwargs: None)

CLAUDE = {"id": "claude", "name": "Claude", "kind": "claude_cli", "model": "sonnet"}
API = {"id": "api", "name": "API", "kind": "api", "model": "gpt-test", "base_url": "http://x"}
HOUR = 3600


class Client:
    """Stands in for the Claude Code process: what it was opened to resume, what it was sent, and when it ended."""
    all: list = []
    slow = None         # an asyncio.Event a closing process waits for
    broken = False
    uses: list = []     # tools the next reply calls

    def __init__(self, options):
        self.resume, self.sent, self.ended = options.resume, [], False
        Client.all.append(self)
        self.session = self.resume or f"cli-{len(Client.all)}"
        self.open_before = [c for c in Client.all if c is not self and c.session == self.session and not c.ended]

    async def connect(self):
        pass

    async def query(self, text):
        if not isinstance(text, str):
            text = "".join([part["message"]["content"] async for part in text])
        self.sent.append(text)

    async def receive_response(self):
        blocks = [ToolUseBlock(f"t{n}", name, {}) for n, name in enumerate(Client.uses)]
        yield AssistantMessage(content=blocks, model="test", message_id="m1", usage={"input_tokens": 3})
        yield ResultMessage(subtype="success", duration_ms=1, duration_api_ms=1, is_error=False, num_turns=1,
                            session_id=self.session, usage={"input_tokens": 3})

    async def disconnect(self):
        if Client.slow is not None:
            await Client.slow.wait()
        self.ended = True
        if Client.broken:
            raise RuntimeError("the process would not end")


class Base(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        Client.all, Client.slow, Client.broken, Client.uses = [], None, False, []
        self.on = True
        real = host_features.enabled
        for p in (patch("core.brain.ClaudeSDKClient", Client),
                  patch.object(chat_service.file_checkpoints, "around_turn", side_effect=lambda *a, **k: contextlib.nullcontext()),
                  patch.object(chat_service, "_resolve_endpoint", return_value=CLAUDE),
                  patch.object(host_features, "enabled", side_effect=lambda n: self.on if n == idle.FEATURE else real(n))):
            p.start()
            self.addCleanup(p.stop)
        chat_service._brains.clear()
        idle._closing.clear()

    async def asyncTearDown(self):
        if Client.slow is not None:
            Client.slow.set()
        Client.broken = False
        await idle.finish()
        chat_service._brains.clear()
        chat_service._busy.clear()

    async def chat(self, text="remember amber-falcon", **kwargs):
        sid = session_manager.create_session("idle", **kwargs)["id"]
        await chat_service.send_message(sid, text)
        return sid

    def open(self, sid):
        return sid in chat_service._brains

    def tick(self, later):
        return idle.tick(now=time.monotonic() + later)


class CloseAndResumeTests(Base):
    async def test_it_closes_after_an_hour_and_the_next_message_resumes_the_same_session(self):
        sid = await self.chat()
        self.assertEqual(self.tick(HOUR - 60), [])
        self.assertTrue(self.open(sid))
        self.assertEqual(self.tick(HOUR + 60), [sid])
        self.assertFalse(self.open(sid))
        await idle.finish()
        self.assertTrue(Client.all[0].ended)
        await chat_service.send_message(sid, "what was the word?")
        self.assertEqual(len(Client.all), 2)
        self.assertEqual(Client.all[1].resume, "cli-1")
        self.assertEqual(Client.all[1].sent, ["what was the word?"], "nothing is replayed")

    async def test_off_it_never_closes(self):
        self.on = False
        sid = await self.chat()
        self.assertEqual(self.tick(HOUR * 100), [])
        self.assertTrue(self.open(sid))

    async def test_a_turn_starts_the_hour_again(self):
        sid = await self.chat()
        chat_service._brains[sid].last_used -= 2 * HOUR
        await chat_service.send_message(sid, "still here")
        self.assertEqual(self.tick(60), [])
        self.assertEqual(len(Client.all), 1)

    async def test_over_six_the_longest_unused_go_first_but_never_within_ten_minutes(self):
        chats = [await self.chat() for _ in range(9)]
        now = time.monotonic()
        for minutes, sid in zip((5, 50, 20, 40, 8, 30, 9, 11, 1), chats):
            chat_service._brains[sid].last_used = now - minutes * 60
        self.assertEqual(idle.tick(now=now), [chats[1], chats[3], chats[5]])
        self.assertEqual(sum(map(self.open, chats)), 6)
        for sid in chats[:1] + chats[2:3] + chats[4:5] + chats[6:]:
            chat_service._brains[sid].last_used = now - 9 * 60
        more = [await self.chat() for _ in range(3)]
        self.assertEqual(idle.tick(now=now), [], "all nine were used in the last ten minutes")
        self.assertTrue(all(map(self.open, more)))

    async def test_a_chat_that_works_does_not_count_among_the_six(self):
        chats = [await self.chat() for _ in range(7)]
        now = time.monotonic()
        for sid in chats:
            chat_service._brains[sid].last_used = now - 1200
        chat_service.claim_session(chats[0])
        self.assertEqual(idle.tick(now=now), [])

    async def test_a_message_that_comes_while_it_closes_waits_for_it_and_resumes(self):
        sid = await self.chat()
        Client.slow = asyncio.Event()
        self.assertEqual(self.tick(HOUR + 60), [sid])
        message = asyncio.create_task(chat_service.send_message(sid, "and now?"))
        await asyncio.sleep(0.05)
        self.assertFalse(message.done(), "it is accepted, not refused as busy")
        self.assertEqual(len(Client.all), 1, "no second process shares the session with the closing one")
        Client.slow.set()
        await message
        self.assertEqual((Client.all[1].resume, Client.all[1].sent), ("cli-1", ["and now?"]))
        self.assertEqual(Client.all[1].open_before, [])

    async def test_a_message_stopped_while_it_waits_does_not_stop_the_closing(self):
        sid = await self.chat()
        Client.slow = asyncio.Event()
        self.tick(HOUR + 60)
        message = asyncio.create_task(chat_service.send_message(sid, "and now?"))
        await asyncio.sleep(0.05)
        message.cancel()
        await asyncio.gather(message, return_exceptions=True)
        Client.slow.set()
        await idle.finish()
        self.assertTrue(Client.all[0].ended)

    async def test_a_message_that_came_first_keeps_it_open(self):
        sid = await self.chat()
        chat_service._brains[sid].last_used -= 2 * HOUR
        message = asyncio.create_task(chat_service.send_message(sid, "quick"))
        await asyncio.sleep(0)
        self.assertEqual(self.tick(0), [])
        await message
        self.assertEqual(len(Client.all), 1)

    async def test_a_process_that_will_not_end_cleanly_does_not_hold_the_chat(self):
        sid = await self.chat()
        Client.broken = True
        with self.assertLogs("services.chat_idle_close", "ERROR"):
            self.tick(HOUR + 60)
            await idle.finish()
        Client.broken = False
        await chat_service.send_message(sid, "go on")
        self.assertEqual(Client.all[1].resume, "cli-1")

    async def test_kairos_closing_waits_for_a_process_on_its_way_out(self):
        await self.chat()
        self.tick(HOUR + 60)
        await chat_service.shutdown()
        self.assertTrue(Client.all[0].ended)
        self.assertEqual(idle._closing, {})

    async def test_the_scheduler_tick_closes_it(self):
        sid = await self.chat()
        chat_service._brains[sid].last_used -= 2 * HOUR
        idle._looked = 0.0
        with patch.object(accounts, "all_accounts", return_value=[accounts.effective_account()]), \
                patch.object(task_scheduler, "_tick_account", new=AsyncMock()), \
                patch.object(task_scheduler, "_youtube_daily"), patch.object(task_scheduler, "_social_daily"), \
                patch.object(task_scheduler, "_hands_off_due"), patch.object(task_scheduler, "_page_reads_due"), \
                patch.object(task_scheduler, "_check_mcp_servers"):
            await task_scheduler._tick()
        self.assertFalse(self.open(sid))

    async def test_it_looks_once_a_minute(self):
        sid = await self.chat()
        idle._looked = 0.0
        self.assertEqual(idle.tick(), [])
        chat_service._brains[sid].last_used -= 2 * HOUR
        self.assertEqual(idle.tick(), [])
        idle._looked -= 61
        self.assertEqual(idle.tick(), [sid])

    async def test_a_model_without_a_process_is_left_alone(self):
        sid = session_manager.create_session("api")["id"]
        brain = SimpleNamespace(disconnect=None)
        chat_service._brains[sid] = brain
        self.assertEqual(self.tick(HOUR * 9), [])
        self.assertIs(chat_service._brains[sid], brain)


class KeptOpenTests(Base):
    """Each reason alone keeps the process open; when it ends the hour starts again."""

    async def held(self, sid, start, stop):
        start()
        try:
            self.assertEqual(self.tick(2 * HOUR), [], "kept open")
            self.assertTrue(self.open(sid))
        finally:
            stop()
        self.assertEqual(self.tick(2 * HOUR + 60), [], "the hour starts when the reason ends")
        self.assertEqual(self.tick(4 * HOUR), [sid], "nothing else kept it open")

    async def key(self, table, key, value):
        sid = await self.chat()
        await self.held(sid, lambda: table.__setitem__(key(sid), value(sid)), lambda: table.pop(key(sid)))

    async def test_a_turn(self):
        sid = await self.chat()
        await self.held(sid, lambda: chat_service.claim_session(sid), lambda: chat_service._busy.discard(sid))

    async def test_a_live_turn_whose_reply_is_not_finished(self):
        await self.key(chat_live._runs, lambda sid: sid, lambda sid: {"status": "processing"})

    async def test_a_compaction(self):
        await self.key(chat_service._native_jobs, lambda sid: sid, lambda sid: SimpleNamespace(done=lambda: False))

    async def test_a_summary_written_ahead(self):
        await self.key(chat_service._ahead, lambda sid: sid, lambda sid: {"task": SimpleNamespace(cancel=lambda: None)})

    def rows(self, sql, *args):
        with store.transaction() as conn:
            conn.execute(sql, args)

    async def test_a_message_queued_for_a_bot(self):
        sid = await self.chat()
        for state in ("pending", "interrupted", "dispatching"):
            with self.subTest(state):
                self.rows("INSERT INTO bot_followups(id,owner,bot_id,session_id,send_id,payload,state,created_at) "
                          "VALUES(?,?,?,?,?,?,?,?)", state, "o", "b1", sid, state, "{}", state, time.time())
                self.assertEqual(self.tick(2 * HOUR), [])
                self.rows("DELETE FROM bot_followups WHERE id=?", state)
        self.assertEqual(self.tick(4 * HOUR), [sid])

    async def test_a_message_being_steered_in(self):
        sid = await self.chat()
        await self.held(sid, lambda: bot_chat_service._HOLDS.add(sid), lambda: bot_chat_service._HOLDS.discard(sid))

    async def test_a_message_that_waits_for_a_model(self):
        sid, made = await self.chat(), {}
        await self.held(sid, lambda: made.update(bot_model_holds.open_hold({"id": "b1"}, "chat", {}, session_id=sid,
                                                                           facts={"reason": "limit"})[0]),
                        lambda: bot_model_holds.drop(made["id"]))

    def document(self, sid, **fields):
        store.update_document(sid, lambda doc: doc.update(fields))

    async def test_a_message_that_waits_for_its_bot_a_queued_rebuild_and_voice_mode(self):
        for fields in ({"attached_wait": {"index": 0}}, {"context_rebuild": {"id": "x"}}, {"open_mic": True}):
            with self.subTest(fields):
                sid = await self.chat()
                await self.held(sid, lambda: self.document(sid, **fields), lambda: self.document(sid, **dict.fromkeys(fields)))
                await idle.finish()

    async def test_a_nested_chats_report_on_its_way(self):
        sid = await self.chat()
        with patch.object(chat_family, "pending_reports", return_value=[{"parent_id": sid}]):
            self.assertEqual(self.tick(2 * HOUR), [])
        self.assertEqual(self.tick(4 * HOUR), [sid])

    async def test_a_nested_chat_that_works_at_any_depth(self):
        sid = await self.chat()
        child, grandchild = (session_manager.create_session("child")["id"] for _ in range(2))
        self.rows("UPDATE sessions SET parent_id=? WHERE id=?", sid, child)
        self.rows("UPDATE sessions SET parent_id=? WHERE id=?", child, grandchild)
        await self.held(sid, lambda: chat_service.claim_session(grandchild), lambda: chat_service.release_session(grandchild))

    async def test_an_approval_and_a_question(self):
        for kind in ("permission", "question"):
            with self.subTest(kind):
                sid = await self.chat()
                request = permissions.Request("r-" + kind, f"chat:{sid}", "Bash", None, {}, "Run it", "", [], kind=kind,
                                              expires_at=time.time() + 600)
                await self.held(sid, lambda: permissions._pending.__setitem__(request.id, request),
                                lambda: permissions._pending.pop(request.id))
                await idle.finish()

    async def test_a_bots_card(self):
        sid, made = await self.chat(), {}
        await self.held(sid, lambda: made.update(bot_cards.store().open_card(
            owner=bot_attention.legacy_owner(), bot_id="b1", thread_id=sid, kind="question", title="Which one?",
            questions=[{"question": "Which one?", "header": "Pick", "options": [{"label": "A"}, {"label": "B"}]}])),
            lambda: bot_cards.store().settle(made["id"], "cancelled"))

    async def test_an_approval_that_moved_to_the_inbox(self):
        sid = await self.chat()
        row = {"session_id": sid, "status": "waiting", "created_at": time.time()}
        await self.held(sid, lambda: chat_card_inbox._save([row]), lambda: chat_card_inbox._save([{**row, "status": "denied"}]))

    async def test_a_bots_parked_step(self):
        sid = await self.chat()
        row = {"id": "p1", "thread_id": sid, "status": "waiting"}
        await self.held(sid, lambda: parked_steps._save([row]), lambda: parked_steps._save([{**row, "status": "denied"}]))

    async def test_a_command_and_a_subagent_left_running(self):
        for task_type in ("local_bash", "local_agent"):
            with self.subTest(task_type):
                sid = await self.chat()
                brain = chat_service._brains[sid]

                def tell(name, **data):
                    message = type(name, (), {})()
                    message.task_id, message.data = "one", data
                    chat_tasks.claude_message(sid, message)
                self.assertIsNone(idle._process(sid, brain))
                await self.held(sid, lambda: tell("TaskStartedMessage", task_type=task_type, is_backgrounded=True),
                                lambda: tell("TaskNotificationMessage", status="completed"))
                await idle.finish()

    async def test_what_the_process_does_by_itself(self):
        for name, busy, free in (("_self_turn", True, False), ("_pending_followups", {"a": 1}, {}),
                                 ("_pending_notifications", {"a"}, set()), ("_background", {"a"}, set())):
            with self.subTest(name):
                sid = await self.chat()
                brain = chat_service._brains[sid]
                await self.held(sid, lambda: setattr(brain, name, busy), lambda: setattr(brain, name, free))
                await idle.finish()

    async def test_a_timer_claude_code_set_for_itself(self):
        for tool in ("CronCreate", "ScheduleWakeup"):
            with self.subTest(tool):
                Client.uses = ["Read"]
                sid = await self.chat()
                brain = chat_service._brains[sid]
                self.assertEqual(brain.timer_until, 0.0)
                Client.uses = [tool]
                await chat_service.send_message(sid, "look again later")
                self.assertGreater(brain.timer_until, time.time() + HOUR)
                await self.held(sid, lambda: None, lambda: setattr(brain, "timer_until", time.time() - 1))
                await idle.finish()

    async def test_a_helper(self):
        sid = await self.chat()
        await self.held(sid, lambda: self.rows(
            "INSERT INTO helpers(id,batch_id,parent,goal,status,created_at) VALUES(?,?,?,?,?,?)",
            "h1", "b", "chat:" + sid, "Look", "running", time.time()), lambda: self.rows("DELETE FROM helpers"))

    async def test_a_computer_or_a_running_app(self):
        real = background_tasks._source_groups
        for part, row in (("computers", {"started_at": 5}), ("apps", {"running": True, "started_at": 5, "chat_preview": True,
                                                                     "url": "http://localhost:1", "port": 1})):
            with self.subTest(part):
                sid = await self.chat()
                row["owner"] = f"chat:{sid}"

                def groups():
                    found = real()
                    found[sid][part].append(row)
                    return found
                with patch.object(background_tasks, "_source_groups", groups), \
                        patch.object(background_tasks, "_app_item_id", lambda app: "chat-app:1"):
                    self.assertEqual(self.tick(2 * HOUR), [])
                self.assertEqual(self.tick(4 * HOUR), [sid])
                await idle.finish()

    async def test_a_card_it_gave_to_a_bot(self):
        sid = await self.chat()
        card = task_service.create_task("Look it up", "look", "card", status="ready", origin_session_id=sid)
        self.assertEqual(self.tick(2 * HOUR), [])
        task_service.delete_task(card["id"])
        self.assertEqual(self.tick(4 * HOUR), [sid])

    async def test_a_goal(self):
        now = time.time()
        await self.key(bot_goal_runs._RUNS, lambda sid: sid, lambda sid: {
            "root_id": "g", "session_id": sid, "status": "working", "goal": "g", "turn": 1, "detail": "", "started_at": now,
            "updated_at": now, "current_turn_id": None, "owner": "o", "run_ids": [], "seen": {}})

    async def test_a_call_in_the_chat_and_a_phone_call_it_made(self):
        await self.key(agent_calls._calls, lambda sid: "c1", lambda sid: {"id": "c1", "parent_id": sid, "ended": False})
        await idle.finish()
        sid, account = await self.chat(), accounts.effective_account()
        await self.held(sid, lambda: outbound_calls._save(account, {"calls": [{"thread_id": sid, "status": "live"}], "blocked": []}),
                        lambda: outbound_calls._save(account, {"calls": [{"thread_id": sid, "status": "ended"}], "blocked": []}))

    async def test_a_bots_call_and_routine(self):
        sid = await self.chat()
        self.document(sid, agent_id="b9")
        await self.held(sid, lambda: agent_calls._calls.__setitem__("c2", {"id": "c2", "parent_id": "x", "agent_id": "b9"}),
                        lambda: agent_calls._calls.pop("c2"))
        await idle.finish()
        for fields in ({"agent_id": "b8"}, {"routine": {"results_thread_id": None}}, {"routine": {"source_thread_id": None}}):
            with self.subTest(fields):
                sid = await self.chat()
                self.document(sid, agent_id="b8")
                task = {"id": "t1", "agent_id": "other", **{k: dict.fromkeys(v, sid) if isinstance(v, dict) else v
                                                          for k, v in fields.items()}}
                with patch.object(task_service.current(), "get_task", side_effect=lambda ident: task if ident == "t1" else None):
                    await self.held(sid, lambda: task_scheduler._running.__setitem__("t1", None),
                                    lambda: task_scheduler._running.pop("t1"))
                await idle.finish()

    async def test_a_rooms_work(self):
        sid = await self.chat()
        room = bot_rooms_store.create_room("o", "Room", default_responder="b1")["id"]
        bot_rooms_store.set_members(room, ["b1"])
        bot_rooms_store.update_member(room, "b1", seat_session_id=sid)
        await self.held(sid, lambda: bot_room_turns._ACTIVE.__setitem__("t", {"room_id": room, "bot_id": "b1", "thread_id": "x"}),
                        lambda: bot_room_turns._ACTIVE.pop("t"))

    async def test_stop_everything(self):
        sid = await self.chat()
        with patch.object(safety_controls, "halted", return_value="held"):
            self.assertEqual(self.tick(2 * HOUR), [])
        self.assertEqual(self.tick(4 * HOUR), [sid])

    async def test_a_session_that_could_not_be_resumed(self):
        sid = await self.chat()
        for other in (None, "another-session"):
            session_manager.set_claude_session(sid, other)
            self.assertEqual(self.tick(2 * HOUR), [], "closing it would replay the whole chat")
        session_manager.set_claude_session(sid, "cli-1", 2)
        self.assertEqual(self.tick(4 * HOUR), [sid])

    async def test_a_check_that_fails_keeps_it_open_and_the_others_still_close(self):
        first, second = await self.chat(), await self.chat()
        real = idle._message

        def broken(sid, session):
            if sid == first:
                raise RuntimeError("no store")
            return real(sid, session)
        with patch.object(idle, "_message", broken), self.assertLogs("services.chat_idle_close", "ERROR"):
            self.assertEqual(self.tick(2 * HOUR), [second])
        self.assertTrue(self.open(first))


class TwoAccountsTests(Base):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        users = auth_manager._users
        self.addCleanup(setattr, auth_manager, "_users", users)
        auth_manager._users = {"users": {}}
        auth_manager.create_user("ana", "password-one-1", is_admin=True)
        auth_manager.create_user("bea", "password-two-2")
        self.ana, self.bea = auth_manager.account_id("ana"), auth_manager.account_id("bea")

    async def test_each_chat_is_judged_in_its_own_account(self):
        with accounts.as_account(self.ana):
            hers = await self.chat("ana's word", owner_user="ana")
        with accounts.as_account(self.bea):
            other = await self.chat("bea's word", owner_user="bea")
            chat_card_inbox._save([{"session_id": other, "status": "waiting", "created_at": time.time()}])
            self.assertFalse(store.session_exists(hers), "each account has its own chats")
        self.assertEqual(self.tick(2 * HOUR), [hers], "bea's approval keeps bea's open, and only bea's")
        self.assertTrue(self.open(other))
        with accounts.as_account(self.bea):
            chat_card_inbox._save([])
        self.assertEqual(self.tick(4 * HOUR), [other])
        await idle.finish()
        with accounts.as_account(self.bea):
            await chat_service.send_message(other, "and?")
        self.assertEqual((Client.all[-1].resume, Client.all[-1].sent), ("cli-2", ["and?"]))
        with accounts.as_account(self.ana):
            await chat_service.send_message(hers, "and?")
        self.assertEqual((Client.all[-1].resume, Client.all[-1].sent), ("cli-1", ["and?"]))

    async def test_six_counts_every_account_together(self):
        chats = []
        for account, name in ((self.ana, "ana"), (self.bea, "bea")):
            with accounts.as_account(account):
                chats += [await self.chat(owner_user=name) for _ in range(4)]
        now = time.monotonic()
        for n, sid in enumerate(chats):
            chat_service._brains[sid].last_used = now - 1200 - n
        self.assertEqual(idle.tick(now=now), [chats[7], chats[6]])


def tearDownModule():
    bot_rooms_store.close()
    store.close()


if __name__ == "__main__":
    unittest.main()
