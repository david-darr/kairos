import asyncio
import time
import unittest
from unittest.mock import AsyncMock, patch
from test_bots_departments import TeamsCase, teams, HTTPException, agent_service
from core.session_manager import session_manager
from services import bot_incidents as incidents, bot_chat_service, bot_attention


class IncidentTests(TeamsCase):
    def setUp(self):
        super().setUp()
        incidents._path().unlink(missing_ok=True)
        self.owns_patch = patch.object(bot_attention, "owns", side_effect=lambda s, u: s.get("owner_user") == u)
        self.owns_patch.start()
        self.addCleanup(self.owns_patch.stop)
        self.notifications = patch.object(incidents, "_notify")
        self.notify = self.notifications.start()
        self.addCleanup(self.notifications.stop)

    def conversation(self, bot):
        s = session_manager.create_session("Failed job", owner_user="local")
        agent_service.make_agent_chat(s["id"], bot)
        session_manager.append_message(s["id"], "user", "Check totals")
        session_manager.append_message(s["id"], "assistant", "Provider failed", status="failed")
        return s["id"]

    def test_suppression_redaction_person_and_idempotence(self):
        bot, _ = self.team()
        sid = self.conversation(bot)
        with patch.object(incidents, "_dispatch", new=AsyncMock(return_value={"accepted": True})):
            first = asyncio.run(incidents.report(bot["id"], sid, "failed", "password=secret", event_id="evt"))
            second = asyncio.run(incidents.report(bot["id"], sid, "failed", "duplicate", event_id="evt"))
        self.assertEqual(first["id"], second["id"])
        self.assertEqual(first["delivery"], "person")
        session_manager.set_thread(sid, opened_by="handoff")
        with patch.object(incidents, "_assigned", return_value=True):
            self.assertTrue(asyncio.run(incidents.report(bot["id"], sid))["suppressed"])
        with patch.object(incidents, "_session", return_value=(bot, {"id": sid, "quiet": True})):
            self.assertTrue(asyncio.run(incidents.report(bot["id"], sid))["suppressed"])

    def test_ledger_retry_two_mute_above_five_and_exclusions(self):
        bot, _ = self.team()
        sid = self.conversation(bot)
        with patch.object(incidents, "_dispatch", new=AsyncMock(return_value={"accepted": True})) as dispatch:
            rows = [asyncio.run(incidents.report(bot["id"], sid, "failed", "failed", event_id=str(n))) for n in range(6)]
            self.assertEqual(dispatch.await_count, 2)
        self.assertEqual(rows[-1]["delivery"], "muted")
        self.assertEqual(incidents._bucket(incidents._read(), sid)["retries"], 2)
        with self.assertRaises(HTTPException):
            asyncio.run(incidents.retry_thread(rows[0]["id"], user="local"))
        other = self.conversation(bot)
        row = asyncio.run(incidents.report(bot["id"], other, "stalled", "stuck"))
        with self.assertRaises(HTTPException):
            asyncio.run(incidents.retry_thread(row["id"], user="local"))

    def test_chief_notice_and_refused_start_row(self):
        chief, team = self.team()
        bot = self.bot("Worker", section="Research")
        teams.set_chief(team["id"], chief["id"])
        sid = self.conversation(bot)
        with patch.object(incidents, "_dispatch", new=AsyncMock(side_effect=ValueError("No provider"))):
            row = asyncio.run(incidents.report(bot["id"], sid, "stalled", "Failure details"))
        self.assertEqual(row["delivery"], "refused")
        messages = session_manager.get_session(row["chief_thread_id"])["messages"]
        self.assertTrue(any(m.get("kind") == "incident" for m in messages))
        self.assertTrue(any("could not reach" in m["content"] for m in messages))
        self.notify.assert_called()

    def test_a_stalled_turn_gets_the_same_automatic_retry_a_failed_one_does(self):
        bot, _ = self.team()
        sid = self.conversation(bot)
        with patch.object(incidents, "_dispatch", new=AsyncMock(return_value={"accepted": True})) as dispatch:
            row = asyncio.run(incidents.report(bot["id"], sid, "stalled", "went quiet", event_id="s1"))
            self.assertEqual(dispatch.await_count, 1, "the real retry line ran and sent the last message again")
            self.assertTrue(dispatch.await_args.kwargs["retry"])
            self.assertEqual(dispatch.await_args.args[2], "Check totals")
            other = self.conversation(bot)
            asyncio.run(incidents.report(bot["id"], other, "could-not-start", "no model", event_id="s2"))
            self.assertEqual(dispatch.await_count, 1, "a turn that never began is not retried")
        with self.assertRaises(HTTPException):   # a person still cannot retry a stalled row by hand
            asyncio.run(incidents.retry_thread(row["id"], user="local"))

    # F176: a turn that stopped after it may have posted, sent or handed something on is not sent again by itself.

    ACTS = (("post", "mcp__linkedin__create_post", "{}", "create post"), ("share", "mcp__drive__share_file", "{}", "share file"),
            ("upload", "mcp__drive__upload_file", "{}", "upload file"), ("command", "Bash", '{"command": "git push"}', "a command"),
            ("hand-off", "coordinate_bots", "{}", "coordinate bots"), ("not kept", None, "2 more steps were not kept", "steps that were not kept"))
    LOOKS = (("Read", "{}"), ("Bash", '{"command": "git status"}'), ("Write", '{"file_path": "a.md"}'))

    def after(self, sid, *steps):
        """The runs of the turn that failed, newest first, one step (name, detail) each; the turn before it sent an email."""
        from core import session_manager_store as store
        now = time.time()
        rows = [{"id": str(n), "started_at": now + n} for n in range(len(steps), 0, -1)] + [{"id": "before", "started_at": now - 600}]
        kept = {str(n): step for n, step in enumerate(steps, 1)} | {"before": ("send_email", "{}")}
        for target, name, new in (
                (store, "find_runs", lambda session_id=None, **_: rows if session_id == sid else []),
                (store, "run_events", lambda run: [{"kind": "tool_started" if kept[run][0] else "truncated", "name": kept[run][0], "detail": kept[run][1]}])):
            patcher = patch.object(target, name, new)
            patcher.start()
            self.addCleanup(patcher.stop)
        dispatch = patch.object(incidents, "_dispatch", new=AsyncMock(return_value={"accepted": True}))
        self.addCleanup(dispatch.stop)
        return dispatch.start()

    def test_a_turn_that_may_have_acted_outside_is_not_sent_again_by_itself(self):
        bot, _ = self.team()
        for what, name, detail, words in self.ACTS:
            for kind in ("failed", "stalled"):
                with self.subTest(what, kind=kind):
                    sid = self.conversation(bot)
                    dispatch = self.after(sid, (name, detail))
                    row = asyncio.run(incidents.report(bot["id"], sid, kind, "The connection was lost."))
                    dispatch.assert_not_awaited()
                    self.assertIn(f"It had already used: {words}.", row["detail"])
                    self.assertEqual(row["delivery"], "person")

    def test_one_that_only_looked_or_worked_in_kairos_is_sent_again_as_before(self):
        bot, _ = self.team()
        for name, detail in self.LOOKS:
            with self.subTest(name):
                sid = self.conversation(bot)
                dispatch = self.after(sid, (name, detail))
                asyncio.run(incidents.report(bot["id"], sid, "failed", "The connection was lost."))
                dispatch.assert_awaited_once()

    def test_one_that_never_began_is_not_blamed_for_the_turn_before_it(self):
        bot, _ = self.team()
        sid = self.conversation(bot)
        dispatch = self.after(sid)
        asyncio.run(incidents.report(bot["id"], sid, "failed", "No connection."))
        dispatch.assert_awaited_once()

    def test_every_run_of_the_turn_counts(self):
        """The first model posted and failed; the one that went on only read."""
        bot, _ = self.team()
        sid = self.conversation(bot)
        dispatch = self.after(sid, ("mcp__linkedin__create_post", "{}"), ("Read", "{}"))
        row = asyncio.run(incidents.report(bot["id"], sid, "failed", "The connection was lost."))
        dispatch.assert_not_awaited()
        self.assertIn("create post", row["detail"])

    def test_a_chief_cannot_have_a_turn_that_acted_go_on(self):
        """AR515. The person can (the next check); a chief can where it only read."""
        chief, team = self.team()
        teams.set_chief(team["id"], chief["id"])
        for step, allowed in (("Read", True), ("mcp__linkedin__create_post", False)):
            with self.subTest(step):
                bot = self.bot("Worker " + step, section="Research")
                sid = self.conversation(bot)
                dispatch = self.after(sid, (step, "{}"))
                row = asyncio.run(incidents.report(bot["id"], sid, "failed", "The connection was lost."))
                dispatch.reset_mock()
                with patch.object(incidents.bot_chief, "authorize"):
                    if allowed:
                        asyncio.run(incidents.retry_thread(row["id"], user="local", chief_id=chief["id"]))
                        dispatch.assert_awaited_once()
                        continue
                    with self.assertRaises(HTTPException) as refused:
                        asyncio.run(incidents.retry_thread(row["id"], user="local", chief_id=chief["id"]))
                self.assertIn("only the person", refused.exception.detail)
                dispatch.assert_not_awaited()

    def test_the_person_can_have_it_go_on(self):
        bot, _ = self.team()
        sid = self.conversation(bot)
        dispatch = self.after(sid, ("mcp__linkedin__create_post", "{}"))
        row = asyncio.run(incidents.report(bot["id"], sid, "failed", "The connection was lost."))
        dispatch.assert_not_awaited()
        self.notify.assert_called_once()
        asyncio.run(incidents.retry_thread(row["id"], user="local"))
        dispatch.assert_awaited_once()

    def test_the_person_hears_of_it_once(self):
        """The feed's entry for the failed turn takes the words; there is no second one."""
        from core import bot_attention_store as store
        self.notifications.stop()
        bot, _ = self.team()
        for told_before in (True, False):
            with self.subTest(told_before=told_before):
                sid = self.conversation(bot)
                self.after(sid, ("mcp__linkedin__create_post", "{}"))
                if told_before:
                    store.publish("local", f"turn:{sid}:turn-1:turn-failed", {"kind": "turn-failed", "title": "Bot turn failed", "body": "",
                                                                              "target": {"sessionId": sid}})
                asyncio.run(incidents.report(bot["id"], sid, "failed", "Bot turn failed", event_id="turn-1"))
                (entry,) = [n for n in store.notifications("local") if (n.get("target") or {}).get("sessionId") == sid]
                self.assertEqual(entry["title"], "A bot needs help")
                self.assertIn("It had already used: create post.", entry["body"])
                self.assertIn("tell it to go on", entry["body"])
        self.notifications.start()

    def test_a_chiefs_turn_cut_off_by_a_restart_is_not_started_again(self):
        chief, team = self.team()
        bot = self.bot("Worker", section="Research")
        teams.set_chief(team["id"], chief["id"])
        sid = self.conversation(bot)
        with patch.object(incidents, "_dispatch", new=AsyncMock(side_effect=asyncio.CancelledError)):
            with self.assertRaises(asyncio.CancelledError):
                asyncio.run(incidents.report(bot["id"], sid, "could-not-start", "Signed out."))
        with patch.object(incidents, "_dispatch", new=AsyncMock(return_value={"accepted": True})) as dispatch:
            asyncio.run(incidents.drain())
            asyncio.run(incidents.drain())
        dispatch.assert_not_awaited()
        self.notify.assert_called_once()

    def test_retry_refuses_changed_busy_queued_and_last_retry(self):
        bot, _ = self.team()
        sid = self.conversation(bot)
        with patch.object(incidents, "retry_thread", new=AsyncMock(side_effect=HTTPException(409))):
            row = asyncio.run(incidents.report(bot["id"], sid, "failed", "Failure"))
        session_manager.append_message(sid, "user", "New instructions")
        with self.assertRaises(HTTPException):
            asyncio.run(incidents.retry_thread(row["id"], user="local"))
        with patch.object(bot_chat_service, "_reason", return_value="busy"), self.assertRaises(HTTPException):
            asyncio.run(incidents.retry_thread(row["id"], user="local"))
        with patch.object(bot_chat_service, "_reason", return_value="queued-ahead"), self.assertRaises(HTTPException):
            asyncio.run(incidents.retry_thread(row["id"], user="local"))

    def test_adapter_never_promotes_to_admin(self):
        bot, _ = self.team()
        sid = self.conversation(bot)
        from services import chat_service
        with patch.object(chat_service, "send_message", new=AsyncMock(return_value="Fixed")) as send:
            asyncio.run(incidents._dispatch(bot["id"], sid, "Try again", "safe-id", retry=True))
        self.assertIs(send.await_args.kwargs["is_admin"], False)
        self.assertTrue(send.await_args.kwargs["claimed"])
        self.assertFalse(chat_service.is_busy(sid))

    def test_escalations_off_and_corrupt_ledger_blocks(self):
        bot, _ = self.team()
        sid = self.conversation(bot)
        self.assertTrue(asyncio.run(incidents.report(bot["id"], sid, "needs-input"))["suppressed"])
        incidents._path().parent.mkdir(parents=True, exist_ok=True)
        incidents._path().write_text("broken", encoding="utf-8")
        with self.assertRaises(HTTPException):
            asyncio.run(incidents.report(bot["id"], sid))


if __name__ == "__main__":
    unittest.main()
