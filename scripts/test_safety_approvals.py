"""Safety controls and background approvals (the field-report list, items 8 and 41, 2026-12-02).

- Every run nobody watches loads no claude.ai connector unless its owner named one, and never a connector's send.
- The blocked-recipient list: exact addresses and whole domains, checked in code for sends and drafts.
- The kill switch: run admission, every outside action, and a send right before it goes.
- Background approvals: a plain task's request, or a chat's background turn, waits in the owner's Inbox and the run
  carries on with the answer; unanswered, it is denied and says so. Nobody else can answer it.

No real email or model call: fakes only. Run: python scripts/test_safety_approvals.py
"""
import asyncio
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-safety-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import httpx  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from fastapi import HTTPException  # noqa: E402

from core import bot_policy, email_send, email_write, permissions, safety_controls, task_scope, tool_registry  # noqa: E402
from core.auth import SINGLE_USER  # noqa: E402
from core.brain import Brain, connector_key, connector_named, mcp_server  # noqa: E402
from core.turn_taint import TurnTaint  # noqa: E402
from routes import safety_routes  # noqa: E402
from services import bot_attention  # noqa: E402
from services.agent_service import AdmissionDenied  # noqa: E402
from services.task_service import task_service  # noqa: E402
from feature_isolation import without  # noqa: E402

without("task_approval_park")


def run(coro):
    return asyncio.run(coro)


def clean_state():
    permissions._session_rules.clear()
    permissions._channels.clear()
    permissions._pending.clear()
    permissions._background_surfaces.clear()
    for path in (safety_controls._account_path(), safety_controls._global_path()):
        if os.path.exists(path):
            os.remove(path)


class BlockedRecipients(unittest.TestCase):
    def setUp(self):
        clean_state()

    def test_entries_are_addresses_or_whole_domains(self):
        self.assertEqual(safety_controls.normalize_list([" Ann@Example.com ", "rival.com", "@Spam.io", "*@x.org", ""]),
                         ["ann@example.com", "@rival.com", "@spam.io", "@x.org"])
        for bad in ("not an address", "@", "a@b", "x@@y.com"):
            with self.assertRaises(ValueError, msg=bad):
                safety_controls.normalize_entry(bad)

    def test_exact_address_domain_and_subdomain_match_and_nothing_else(self):
        safety_controls.set_blocked(["boss@acme.com", "@rival.com"], by="test")
        self.assertEqual(safety_controls.blocked_entry("BOSS@acme.com"), "boss@acme.com")
        self.assertIsNone(safety_controls.blocked_entry("other@acme.com"))
        self.assertEqual(safety_controls.blocked_entry("a@rival.com"), "@rival.com")
        self.assertEqual(safety_controls.blocked_entry("a@mail.rival.com"), "@rival.com")
        self.assertIsNone(safety_controls.blocked_entry("a@notrival.com"), "a look-alike domain is not covered")

    def test_every_equivalent_spelling_is_blocked(self):
        # Review M1: plus tags, a trailing dot, fullwidth letters, Unicode and punycode domains, Gmail's ignored dots.
        safety_controls.set_blocked(["ann@rival.com", "@bücher.de", "bob.smith@gmail.com", "@xn--fiq228c.com"], by="test")
        for spelling in ("ann+x@rival.com", "ANN@rival.com.", "ann@\uff52\uff49\uff56\uff41\uff4c.com",
                         " ann@Rival.COM ", "x@xn--bcher-kva.de", "x@B\u00fcCHER.de.", "bobsmith+tag@gmail.com",
                         "b.o.b.s.m.i.t.h@googlemail.com" if False else "b.o.b.smith@gmail.com", "x@\u4e2d\u6587.com"):
            self.assertIsNotNone(safety_controls.blocked_entry(spelling), ascii(spelling))
        self.assertIsNone(safety_controls.blocked_entry("anne@rival.com"))
        self.assertIsNone(safety_controls.blocked_entry("bob.smith@example.com"), "dots only fold at Gmail")
        with self.assertRaises(safety_controls.Blocked) as caught:   # invisible characters never pass
            safety_controls.check_recipients(["ann@rival.com\u200b"])
        self.assertIn("hidden characters", str(caught.exception))
        with self.assertRaises(safety_controls.Blocked):
            safety_controls.check_recipients(["ok\u202e@fine.com"])
        self.assertEqual(safety_controls.normalize_entry("Ann+x@Rival.com."), "ann@rival.com")
        self.assertEqual(safety_controls.normalize_entry("@\uff52\uff49\uff56\uff41\uff4c.com"), "@rival.com")
        for bad in ("ann@rival.com\u200b", "@riv\u200bal.com"):
            with self.assertRaises(ValueError, msg=ascii(bad)):
                safety_controls.normalize_entry(bad)

    def test_a_send_with_a_tricky_spelling_fails_like_the_plain_one(self):
        safety_controls.set_blocked(["ceo@rival.com"], by="test")
        for to in ("ceo+1@rival.com", "ceo@rival.com.", "ceo@\uff52ival.com"):
            args = {"from_account": "me@mine.com", "to": to, "subject": "Hi", "body": "Hello"}
            with self.assertRaises(ValueError, msg=ascii(to)):
                email_send.validate(args, SINGLE_USER)

    def test_a_display_name_recipient_is_read_as_its_address(self):
        # Fix pass 2, S-new-1: "Ann Smith <ann@x.com>" is an ordinary recipient, not hidden characters.
        safety_controls.set_blocked(["@rival.com"], by="test")
        safety_controls.check_recipients(["Ann Smith <ann@fine.com>", '"Smith, Ann" <ann@fine.com>'])
        with self.assertRaises(safety_controls.Blocked) as caught:
            safety_controls.check_recipients(["Boss <boss+x@Rival.com>"])
        self.assertIn("blocked-recipient list", str(caught.exception))
        self.assertNotIn("hidden characters", str(caught.exception))
        with self.assertRaises(safety_controls.Blocked) as caught:   # hidden characters still never pass
            safety_controls.check_recipients(["Ann <ann@fine.com\u200b>"])
        self.assertIn("hidden characters", str(caught.exception))

    def test_recipient_fields_are_found_at_any_depth_and_with_a_fullwidth_at_sign(self):
        # Fix pass 2, S4 note: nested message.to / event.attendees / toRecipients, and NFKC before the "@" test.
        found = safety_controls.recipients_in({
            "to": "Ann Smith <ann@x.com>, bob@y.com",
            "message": {"toRecipients": [{"emailAddress": {"address": "c@z.com"}}], "body": "write to e@v.com"},
            "event": {"attendees": [{"email": "d@w.com"}]},
            "forward_to": "f\uff20u.com", "replyTo": ["g\ufe6bt.com"], "subject": "not h@s.com"})
        self.assertEqual(found, ["ann@x.com", "bob@y.com", "c@z.com", "d@w.com", "f@u.com", "g@t.com"])
        safety_controls.set_blocked(["@u.com"], by="test")
        with self.assertRaises(safety_controls.Blocked):
            safety_controls.check_recipients(safety_controls.recipients_in({"msg": {"forward_to": "spy\uff20u.com"}}))

    def test_a_recipient_list_past_the_cap_is_refused_not_partly_checked(self):
        # Notes fix (Re-review 2, N1).
        safety_controls.set_blocked(["@rival.com"], by="test")
        many = [f"p{i}@fine.com" for i in range(201)]
        for args in ({"to": many}, {"to": ", ".join(many)}, {"message": {"toRecipients": many}}):
            with self.assertRaises(safety_controls.Blocked) as caught:
                safety_controls.recipients_in(args)
            self.assertIn("more than 200", str(caught.exception))
        self.assertEqual(len(safety_controls.recipients_in({"to": many[:200]})), 200, "200 is still fine")
        # A recipient field past item 200 of an ordinary list is still found (the walk no longer stops at 200).
        rows = [{"note": "x"}] * 250 + [{"to": "spy@rival.com"}]
        self.assertEqual(safety_controls.recipients_in({"batch": rows}), ["spy@rival.com"])
        chat = Brain(session_id="s-many")
        refused = run(chat._hook_before_tool({"tool_name": "mcp__claude_ai_Gmail__send_message",
                                              "tool_input": {"to": many + ["spy@rival.com"]}}, "u", None))
        self.assertEqual(refused["hookSpecificOutput"]["permissionDecision"], "deny")
        ctx = tool_registry.ToolContext(session_id=None, is_admin=True, turn_taint=TurnTaint())
        result = run(tool_registry.call("google_calendar", {"action": "create", "event": {"attendees": [
            {"email": e} for e in many]}}, ctx, tool_registry.CLAUDE))
        self.assertIn("more than 200", str(result))

    def test_the_org_wide_list_adds_to_the_accounts_own(self):
        safety_controls.set_blocked(["@everyone-blocked.com"], scope="all", by="admin")
        self.assertEqual(safety_controls.blocked_entry("x@everyone-blocked.com"), "@everyone-blocked.com")

    def test_a_model_send_to_a_blocked_address_fails_clearly_and_is_audited(self):
        safety_controls.set_blocked(["@rival.com"], by="test")
        args = {"from_account": "me@mine.com", "to": "ok@fine.com", "cc": "spy@rival.com", "subject": "Hi", "body": "Hello"}
        with self.assertRaises(ValueError) as caught:
            email_send.validate(args, SINGLE_USER)
        self.assertIn("blocked-recipient list", str(caught.exception))
        self.assertIn("spy@rival.com", str(caught.exception))
        self.assertTrue(any(e.get("decision") == "blocked_recipient" and e.get("content") == "spy@rival.com"
                            for e in permissions.audit()))

    def test_the_send_is_checked_again_right_before_it_goes(self):
        message = {"from": "me@mine.com", "via": "Google", "account_id": "g1", "to": ["late@rival.com"], "cc": [],
                   "subject": "Hi", "body": "x", "in_reply_to": None}
        safety_controls.set_blocked(["late@rival.com"], by="test")   # added while the approval waited
        with self.assertRaises(ValueError):
            run(email_send.send(message, SINGLE_USER))

    def test_a_draft_to_a_blocked_address_is_refused_before_any_inbox_is_touched(self):
        safety_controls.set_blocked(["@rival.com"], by="test")
        with patch.object(email_write, "_pick", side_effect=AssertionError("no inbox may be opened")):
            with self.assertRaises(email_write.ReadRefused) as caught:
                run(email_write.draft(SINGLE_USER, to="a@rival.com", subject="s", body="b"))
        self.assertIn("nothing was drafted", str(caught.exception))


class KillSwitch(unittest.TestCase):
    def setUp(self):
        clean_state()

    def tearDown(self):
        clean_state()

    def test_on_and_off_for_the_account_and_for_every_account(self):
        self.assertIsNone(safety_controls.halted())
        safety_controls.set_halt(True, by="me")
        self.assertIn("kill switch", safety_controls.halted())
        safety_controls.set_halt(False, by="me")
        self.assertIsNone(safety_controls.halted())
        safety_controls.set_halt(True, scope="all", by="admin")
        self.assertIn("every account", safety_controls.halted())
        decisions = [e["decision"] for e in permissions.audit() if e.get("source") == "safety"]
        self.assertIn("kill_switch_on", decisions)
        self.assertIn("kill_switch_off", decisions)

    def test_an_outside_tool_is_held_for_every_provider(self):
        safety_controls.set_halt(True, by="me")
        ctx = tool_registry.ToolContext(session_id=None, is_admin=True, turn_taint=TurnTaint())
        result = run(tool_registry.call("send_email", {"from_account": "a@b.com", "to": "c@d.com", "subject": "s",
                                                       "body": "b"}, ctx, tool_registry.CLAUDE))
        self.assertTrue(str(result).startswith("Not run:"), result)
        self.assertIn("kill switch", str(result))

    def test_the_gate_holds_outside_actions_in_a_chat_and_everything_in_unattended_work(self):
        safety_controls.set_halt(True, by="me")
        chat = run(permissions.decide(surface="chat:abc", tool="send_email", arguments={}, timeout=1))
        self.assertEqual(chat.behavior, "deny")
        self.assertIn("kill switch", chat.reason)
        task = run(permissions.decide(surface="task:t1", tool="Write", arguments={"file_path": "x"}, timeout=1))
        self.assertIn("kill switch", task.reason)
        forge = run(permissions.decide(surface="forge:s1", tool="Write", arguments={"file_path": "x"}, timeout=1))
        self.assertNotIn("kill switch", forge.reason, "a surface the person is at keeps its own edits")

    def test_a_send_right_before_it_goes_is_held(self):
        safety_controls.set_halt(True, by="me")
        message = {"from": "me@mine.com", "via": "Google", "account_id": "g1", "to": ["a@fine.com"], "cc": [],
                   "subject": "Hi", "body": "x", "in_reply_to": None}
        with self.assertRaises(ValueError) as caught:
            run(email_send.send(message, SINGLE_USER))
        self.assertIn("kill switch", str(caught.exception))

    def test_no_task_or_bot_run_is_admitted(self):
        from core import task_scheduler
        from services.agent_service import agent_service
        task = task_service.create_task("Held", "do it", "interval", interval_seconds=3600)
        safety_controls.set_halt(True, by="me")
        with self.assertRaises(AdmissionDenied):
            run(task_scheduler._run_task(task, "manual"))
        with self.assertRaises(AdmissionDenied):
            with agent_service.run("any-bot"):
                pass
        task_service.delete_task(task["id"])

    def test_turning_it_on_stops_a_bots_admitted_run_outside_the_scheduler(self):
        from services.agent_service import agent_service

        async def scenario():
            started = asyncio.Event()

            async def handoff():
                with patch.object(agent_service, "_can_run", lambda *a, **k: (True, "")), \
                        patch("services.bot_spend.check", lambda *_: None), patch.object(agent_service, "get", lambda _: {"id": "b"}):
                    with agent_service.run("b", count_slot=False):
                        started.set()
                        await asyncio.sleep(30)
            work = asyncio.create_task(handoff())
            await asyncio.wait_for(started.wait(), 2)
            with patch.object(agent_service, "get", lambda _: {"id": "b"}):
                result = safety_controls.set_halt(True, by=SINGLE_USER)
            self.assertGreaterEqual(result["stopped"], 1)
            await asyncio.gather(work, return_exceptions=True)
            self.assertTrue(work.cancelled())
        run(scenario())

    def test_an_approval_given_after_the_switch_went_on_does_not_run(self):
        # Review S2: an interactive chat's outside action approved late is refused too.
        async def scenario():
            queue = permissions.open_channel("chat:late")
            asking = asyncio.create_task(permissions.decide(surface="chat:late", tool="send_email", arguments={},
                                                            target="late@example.com", timeout=5))
            request = await asyncio.wait_for(queue.get(), 2)
            safety_controls.set_halt(True, by="someone-else")
            self.assertTrue(permissions.answer(request["id"], "once", "alice"))
            decision = await asyncio.wait_for(asking, 2)
            self.assertEqual(decision.behavior, "deny")
            self.assertIn("kill switch", decision.reason)
            permissions.close_channel("chat:late")
        run(scenario())

    def test_switching_the_kill_switch_never_rewrites_the_blocked_list(self):
        # Fix pass 2, N1 follow-up: a real data-loss bug before.
        safety_controls.set_blocked(["keep@me.com", "@rival.com"], by="test")
        safety_controls.set_halt(True, by="me")
        safety_controls.set_halt(False, by="me")
        self.assertEqual(safety_controls.blocked_lists()["account"], ["keep@me.com", "@rival.com"])
        # An unparseable file: turning the switch off keeps the entries it can recover and a copy of the original.
        path = safety_controls._global_path()
        with open(path, "w", encoding="utf-8") as handle:
            handle.write('{"blocked": ["@spam.io", "boss@acme.com"], "halt": {"on": tr')
        self.assertIn("could not read its safety settings", safety_controls.halted())
        safety_controls.set_halt(False, scope="all", by="admin")
        self.assertEqual(safety_controls.blocked_lists()["all"], ["@spam.io", "boss@acme.com"])
        self.assertTrue([n for n in os.listdir(os.path.dirname(path)) if n.startswith("safety_global.json.unreadable-")])
        self.assertIsNone(safety_controls.halted())

    def test_recovering_a_damaged_file_keeps_the_switch_on_unless_it_was_plainly_off(self):
        # Notes fix (Re-review 2, N2): saving the list over a damaged file must not quietly turn a held switch off.
        path = safety_controls._global_path()
        with open(path, "w", encoding="utf-8") as handle:
            handle.write('{"blocked": ["@spam.io"], "halt": {"on": true, "at": 1, "by": "ad')
        safety_controls.set_blocked(["@spam.io", "x@y.com"], scope="all", by="admin")
        self.assertTrue(safety_controls.halt_state()["all"]["on"], "still held after the list was saved")
        self.assertIn("every account", safety_controls.halted())
        with open(path, "w", encoding="utf-8") as handle:
            handle.write('{"blocked": ["@spam.io"], "halt": null, "oops')
        safety_controls.set_blocked(["@spam.io"], scope="all", by="admin")
        self.assertIsNone(safety_controls.halt_state()["all"], "a file that plainly said off stays off")
        with open(path, "w", encoding="utf-8") as handle:
            handle.write('{"blocked": ["@spam.io"], "halt": {"on": false}, "oops')
        safety_controls.set_blocked(["@spam.io"], scope="all", by="admin")
        self.assertIsNone(safety_controls.halt_state()["all"])
        with open(path, "w", encoding="utf-8") as handle:
            handle.write('{"blocked": ["@spam.io"], "ha')   # cut off before the switch: held, to be safe
        safety_controls.set_blocked(["@spam.io"], scope="all", by="admin")
        self.assertTrue(safety_controls.halt_state()["all"]["on"])

    def test_a_momentary_read_error_is_tried_again_before_failing_closed(self):
        safety_controls.set_blocked(["a@b.com"], by="test")
        safety_controls._cache.clear()
        real_open, calls = open, {"n": 0}

        def flaky(path, *a, **k):
            if str(path).endswith(safety_controls.ACCOUNT_FILE) and calls["n"] == 0:
                calls["n"] += 1
                raise PermissionError("being replaced")
            return real_open(path, *a, **k)
        with patch("builtins.open", flaky):
            self.assertIsNone(safety_controls.halted(), "one refused read is retried, not treated as broken")
        self.assertEqual(calls["n"], 1)

    def test_a_broken_safety_file_holds_work_instead_of_letting_it_go(self):
        # Review N1: fail closed.
        with open(safety_controls._global_path(), "w", encoding="utf-8") as handle:
            handle.write("{not json")
        self.assertIn("could not read its safety settings", safety_controls.halted())
        safety_controls.set_halt(False, scope="all", by="admin")   # saving rewrites it
        self.assertIsNone(safety_controls.halted())

    def test_turning_it_on_stops_running_work_and_denies_waiting_requests(self):
        from core import task_scheduler

        async def scenario():
            task = task_service.create_task("Long", "wait", "interval", interval_seconds=3600)
            work = asyncio.get_running_loop().create_task(asyncio.sleep(30))
            task_scheduler._running[task["id"]] = work
            with task_scope.bind(task):
                asking = asyncio.create_task(permissions.decide(surface="none", tool="Write",
                                                                arguments={"file_path": "a/b.txt"}))
                await asyncio.sleep(0.05)
            result = safety_controls.set_halt(True, by=SINGLE_USER)
            self.assertEqual(result["stopped"], 1)
            self.assertEqual(result["denied"], 1)
            decision = await asyncio.wait_for(asking, 2)
            self.assertEqual(decision.behavior, "deny")
            await asyncio.gather(work, return_exceptions=True)
            self.assertTrue(work.cancelled())
            task_scheduler._running.pop(task["id"], None)
            task_service.delete_task(task["id"])
        run(scenario())


class BackgroundApprovals(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        clean_state()
        self.task = task_service.create_task("Morning mail", "send the summary", "interval", interval_seconds=3600)

    def tearDown(self):
        task_service.delete_task(self.task["id"])
        clean_state()

    async def test_a_plain_tasks_request_waits_in_its_owners_inbox_and_the_run_carries_on(self):
        with task_scope.bind(self.task):
            self.assertEqual(permissions.resolve_surface("none"), f"task:{self.task['id']}")
            asking = asyncio.create_task(permissions.decide(surface="none", tool="Write",
                                                            arguments={"file_path": "notes/today.md"}, timeout=1))
            await asyncio.sleep(0.05)
        waiting = permissions.background_requests(SINGLE_USER)
        self.assertEqual(len(waiting), 1)
        self.assertGreater(waiting[0]["expires_at"] - waiting[0]["created_at"], 3000, "an unattended wait, not 1 s")
        self.assertIn("Morning mail", waiting[0]["origin"])
        self.assertEqual([c["id"] for c in waiting[0]["choices"]], ["once", "reject"], "no standing grant from here")
        self.assertEqual(permissions.background_requests("someone-else"), [])
        rows = [r for r in bot_attention.inbox(SINGLE_USER)["rows"] if r.get("background")]
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["sender"]["id"], "kairos")
        self.assertEqual(rows[0]["actions"], ["allow", "deny"])
        self.assertEqual(rows[0]["bucket"], "needs-you")
        with self.assertRaises(HTTPException) as caught:   # another person cannot answer it
            bot_attention.respond("intruder", rows[0]["id"], action="allow", expected_revision=rows[0]["revision"])
        self.assertEqual(caught.exception.status_code, 404)
        bot_attention.respond(SINGLE_USER, rows[0]["id"], action="allow", expected_revision=rows[0]["revision"])
        decision = await asyncio.wait_for(asking, 2)
        self.assertEqual(decision.behavior, "allow")
        self.assertEqual(permissions.background_requests(SINGLE_USER), [])

    async def test_an_unanswered_request_is_denied_and_says_so(self):
        with patch.object(bot_policy, "UNATTENDED_WAIT_SECONDS", 0.2), task_scope.bind(self.task):
            decision = await permissions.decide(surface="none", tool="Write", arguments={"file_path": "x/y"}, timeout=0.1)
        self.assertEqual(decision.behavior, "deny")
        self.assertIn("Nobody answered", decision.reason)
        self.assertIn("Inbox", decision.reason)
        self.assertTrue(any(e.get("source") == "background" and e.get("decision") == "expired" for e in permissions.audit()))

    async def test_a_tasks_send_always_waits_even_with_a_saved_always_rule(self):
        data = permissions._load()
        data["rules"].append({"id": "r1", "tool": "send_email", "content": "me@mine.com", "behavior": "allow",
                              "scope": "forever", "source": "asked"})
        permissions._save(data)
        with task_scope.bind(self.task):
            asking = asyncio.create_task(permissions.decide(surface="none", tool="send_email", arguments={},
                                                            target="me@mine.com", timeout=1))
            await asyncio.sleep(0.05)
        self.assertEqual(len(permissions.background_requests(SINGLE_USER)), 1, "queued, not sent on the old rule")
        request = permissions.background_requests(SINGLE_USER)[0]
        self.assertTrue(permissions.answer(request["id"], "reject", SINGLE_USER))
        self.assertEqual((await asyncio.wait_for(asking, 2)).behavior, "deny")

    async def test_a_question_from_a_plain_task_waits_in_the_inbox_and_comes_back_answered(self):
        questions = [{"question": "Which list?", "options": [{"label": "A"}, {"label": "B"}]}]
        with task_scope.bind(self.task):
            asking = asyncio.create_task(permissions.ask_person(surface="none", agent_id=None, raw_questions=questions,
                                                                tool="AskUserQuestion"))
            await asyncio.sleep(0.05)
        rows = [r for r in bot_attention.inbox(SINGLE_USER)["rows"] if r.get("background")]
        self.assertEqual(rows[0]["kind"], "question")
        bot_attention.respond(SINGLE_USER, rows[0]["id"], action="respond", expected_revision=rows[0]["revision"],
                              answers={"Which list?": "B"})
        outcome = await asyncio.wait_for(asking, 2)
        self.assertEqual(outcome.status, "answered")
        self.assertEqual(outcome.answers, {"Which list?": "B"})

    async def test_outside_a_task_and_off_a_background_turn_nothing_changes(self):
        decision = await permissions.decide(surface="none", tool="Write", arguments={"file_path": "a"}, timeout=1)
        self.assertEqual(decision.behavior, "deny")
        self.assertIn("cannot ask", decision.reason)
        self.assertEqual(permissions.background_requests(SINGLE_USER), [])

    async def test_a_chats_background_turn_asks_in_the_inbox_and_a_closing_window_does_not_cancel_it(self):
        from core.session_manager import session_manager
        session = session_manager.create_session(title="Research")
        surface = f"chat:{session['id']}"
        permissions.begin_background(surface)
        try:
            asking = asyncio.create_task(permissions.decide(surface=surface, tool="Write",
                                                            arguments={"file_path": "a/b"}, timeout=1))
            await asyncio.sleep(0.05)
            waiting = permissions.background_requests(SINGLE_USER)
            self.assertEqual(len(waiting), 1)
            self.assertIn("background step", waiting[0]["origin"])
            permissions.close_channel(surface)   # the window's last turn ending must not deny it
            self.assertFalse(asking.done())
            self.assertTrue(permissions.answer(waiting[0]["id"], "once", SINGLE_USER))
            self.assertEqual((await asyncio.wait_for(asking, 2)).behavior, "allow")
        finally:
            permissions.end_background(surface)
        self.assertNotIn(surface, permissions._background_surfaces)

    async def test_the_kill_switch_turned_on_while_waiting_wins_over_a_late_allow(self):
        with task_scope.bind(self.task):
            asking = asyncio.create_task(permissions.decide(surface="none", tool="Write",
                                                            arguments={"file_path": "a/b"}, timeout=1))
            await asyncio.sleep(0.05)
        request = permissions.background_requests(SINGLE_USER)[0]
        safety_controls.set_halt(True, by="nobody-in-particular")   # another owner: this request stays live
        self.assertTrue(permissions.answer(request["id"], "once", SINGLE_USER))
        decision = await asyncio.wait_for(asking, 2)
        self.assertEqual(decision.behavior, "deny")
        self.assertIn("kill switch", decision.reason)


class UnattendedConnectors(unittest.TestCase):
    def setUp(self):
        clean_state()

    def test_connector_names_match_however_the_owner_writes_them(self):
        self.assertEqual(connector_key("claude.ai Gmail"), "gmail")
        self.assertEqual(connector_key("claude_ai_Gmail"), "gmail")
        self.assertTrue(connector_named("claude_ai_Gmail", ["Gmail"]))
        self.assertFalse(connector_named("claude_ai_Gmail", []))
        self.assertFalse(connector_named("claude_ai_Gmail", None))

    def test_a_plain_task_is_strict_and_a_chat_is_unchanged(self):
        task = Brain()
        self.assertTrue(task._options().strict_mcp_config, "no claude.ai connector in a run nobody watches")
        chat = Brain(session_id="s-safety")
        self.assertFalse(chat._options().strict_mcp_config, "an interactive chat keeps its connectors")
        ticked = Brain(session_id="s-safety", integration_ids=["github"])
        self.assertFalse(ticked._options().strict_mcp_config,
                         "ticking Kairos connectors in a chat never drops the person's claude.ai connectors")
        task = Brain(integration_ids=["github"])
        self.assertTrue(task._options().strict_mcp_config, "a run nobody watches stays fenced, ticked or not")

    def test_a_named_connector_loads_reads_freely_and_everything_else_waits_for_the_owner(self):
        brain = Brain()
        brain.allowed_connectors = ["Gmail", "Google Calendar", "Google Drive"]
        self.assertFalse(brain._options().strict_mcp_config)
        self.assertGreater(brain._hook_timeout(), 3600, "the hook may wait the unattended hour")
        for read in ("mcp__claude_ai_Gmail__search_threads", "mcp__claude_ai_Gmail__get_thread",
                     "mcp__claude_ai_Gmail__list_labels"):
            self.assertIsNone(brain._unattended_refusal(read), read)
            self.assertFalse(brain._connector_needs_ok(read), read)
        # Review M2: not a deny-list of two words. Every non-read verb, and an unknown one, waits in the Inbox.
        for outside in ("mcp__claude_ai_Gmail__send_message", "mcp__claude_ai_Gmail__forward", "mcp__claude_ai_Gmail__reply",
                        "mcp__claude_ai_Google_Calendar__create_event", "mcp__claude_ai_Google_Calendar__respond_to_event",
                        "mcp__claude_ai_Google_Drive__share_file", "mcp__claude_ai_Gmail__frobnicate",
                        "mcp__claude_ai_Gmail__getaway_post",
                        # Connectors review S2 (2026-12-02): download, fetch and query are not plain reads, so they wait too.
                        "mcp__claude_ai_Google_Drive__download_file_content", "mcp__claude_ai_Gmail__fetch_url", "mcp__claude_ai_Google_Drive__query_files"):
            self.assertIsNone(brain._unattended_refusal(outside), outside)
            self.assertTrue(brain._connector_needs_ok(outside), outside)
        self.assertIn("was not given", brain._unattended_refusal("mcp__claude_ai_Slack__post_message"))
        self.assertFalse(brain._connector_needs_ok("mcp__hive_mind__send_email"), "Kairos's own tool asks itself")
        chat = Brain(session_id="s2")
        self.assertIsNone(chat._unattended_refusal("mcp__claude_ai_Gmail__send_message"), "interactive chats unchanged")
        self.assertFalse(chat._connector_needs_ok("mcp__claude_ai_Gmail__send_message"))
        self.assertIsNone(chat._hook_timeout())

    def test_a_connector_whose_name_holds_a_doubled_separator_is_read_whole(self):
        # A connector called "Some  Connector" (two spaces) is named "Some__Connector" in its tools: the first "__"
        # is part of the server, not the end of it (2.3.2 field report).
        self.assertEqual(mcp_server("mcp__claude_ai_Some__Connector__list_items"), "claude_ai_Some__Connector")
        self.assertEqual(mcp_server("mcp__claude_ai_Gmail__send_message"), "claude_ai_Gmail")
        self.assertEqual(mcp_server("mcp__kairos_apps__gmail__send", {"kairos_apps", "hive_mind"}), "kairos_apps",
                         "a server Kairos handed the turn matches on its full prefix; its tools may hold __")
        self.assertEqual(mcp_server("mcp__hive_mind__send_email", {"hive_mind"}), "hive_mind")
        self.assertEqual(mcp_server("Bash"), "")
        self.assertEqual(mcp_server("mcp__nothing"), "")
        brain = Brain()
        brain.allowed_connectors = ["Some  Connector"]
        self.assertIsNone(brain._unattended_refusal("mcp__claude_ai_Some__Connector__list_items"))
        self.assertFalse(brain._connector_needs_ok("mcp__claude_ai_Some__Connector__list_items"), "a read goes ahead")
        self.assertIsNone(brain._unattended_refusal("mcp__claude_ai_Some__Connector__send_message"))
        self.assertTrue(brain._connector_needs_ok("mcp__claude_ai_Some__Connector__send_message"), "a send waits")
        self.assertIn("was not given", brain._unattended_refusal("mcp__claude_ai_Some__Other__send_message"),
                      "a different connector that shares the first part is not the named one")
        only_some = Brain()
        only_some.allowed_connectors = ["Some"]
        self.assertIn("was not given", only_some._unattended_refusal("mcp__claude_ai_Some__Connector__list_items"),
                      "naming \"Some\" does not let in \"Some  Connector\"")

    def test_a_kairos_connector_whose_name_holds_a_space_is_its_own_in_a_scheduled_task(self):
        # 2.4.0, a user's field report: a connector added in Kairos as "My Server" is the task's own server, but its
        # tools are named mcp__My_Server__..., so the run refused it as a connector it was not given.
        from core import settings
        known = {"My Server", "hive_mind"}
        tool = "mcp__My_Server__list_items"
        settings.update_settings(host_features={"connector_space_names": False})
        self.assertEqual(mcp_server(tool, known), "My_Server", "off: not the task's own server, as before")
        settings.update_settings(host_features={})   # on by default since 2.4.0 field runs (a bug fix)
        try:
            self.assertEqual(mcp_server(tool, known), "My Server")
            self.assertEqual(mcp_server("mcp__My_Server__send", {"My Server", "My_Server_2"}), "My Server")
            self.assertEqual(mcp_server("mcp__hive_mind__send_email", known), "hive_mind")
            brain = Brain()
            brain._explicit_servers = frozenset(known)
            self.assertIsNone(brain._unattended_refusal(tool), "the task's own server is not refused")
            self.assertFalse(brain._connector_needs_ok(tool), "Kairos-added servers ask through the gate themselves")
            self.assertIn("was not given", brain._unattended_refusal("mcp__Other_Server__list_items"))
        finally:
            settings.update_settings(host_features={})

    def test_a_named_connectors_send_waits_in_the_inbox_and_runs_only_once_allowed(self):
        task = task_service.create_task("Replies", "answer mail", "interval", interval_seconds=3600)

        async def scenario():
            with task_scope.bind(task):
                brain = Brain()
                brain.allowed_connectors = ["Gmail"]
                hook = asyncio.create_task(brain._hook_before_tool(
                    {"tool_name": "mcp__claude_ai_Gmail__reply", "tool_input": {"body": "hi"}}, "use-1", None))
                await asyncio.sleep(0.05)
            waiting = permissions.background_requests(SINGLE_USER)
            self.assertEqual(len(waiting), 1, "the reply waits in the owner's Inbox")
            self.assertTrue(permissions.answer(waiting[0]["id"], "once", SINGLE_USER))
            self.assertEqual(await asyncio.wait_for(hook, 2), {})
            context = types.SimpleNamespace(suggestions=[], tool_use_id="use-1", title="x", description="")
            allowed = await brain._permission("mcp__claude_ai_Gmail__reply", {"body": "hi"}, context)
            self.assertEqual(type(allowed).__name__, "PermissionResultAllow", "no second card for the same call")
            with task_scope.bind(task):
                denied = asyncio.create_task(brain._hook_before_tool(
                    {"tool_name": "mcp__claude_ai_Gmail__reply", "tool_input": {}}, "use-2", None))
                await asyncio.sleep(0.05)
            request = permissions.background_requests(SINGLE_USER)[0]
            self.assertTrue(permissions.answer(request["id"], "reject", SINGLE_USER))
            result = await asyncio.wait_for(denied, 2)
            self.assertEqual(result["hookSpecificOutput"]["permissionDecision"], "deny")
        try:
            run(scenario())
        finally:
            task_service.delete_task(task["id"])

    def test_an_unattended_connector_write_runs_only_with_an_inbox_answer(self):
        # Fix pass 2, S-new-2: can_use_tool denies it without the Inbox approval, whatever saved rule exists, and no
        # connector tool is pre-approved in a run nobody watches.
        data = permissions._load()
        data["rules"].append({"id": "always-reply", "tool": "mcp__claude_ai_Gmail__reply", "content": None,
                              "behavior": "allow", "scope": "forever", "source": "settings"})
        permissions._save(data)
        brain = Brain()
        brain.allowed_connectors = ["Gmail"]
        context = types.SimpleNamespace(suggestions=[], tool_use_id="never-approved", title="x", description="")
        result = run(brain._permission("mcp__claude_ai_Gmail__reply", {"body": "hi"}, context))
        self.assertEqual(type(result).__name__, "PermissionResultDeny")
        self.assertIn("Inbox", result.message)
        with patch.object(Brain, "_tool_config", lambda self: ([], ["mcp__claude_ai_Gmail__reply", "Read",
                                                                     "mcp__claude_ai_Gmail__search_threads"], {})):
            allowed = brain._options().allowed_tools
        self.assertNotIn("mcp__claude_ai_Gmail__reply", allowed)
        self.assertNotIn("mcp__claude_ai_Gmail__search_threads", allowed)
        self.assertIn("Read", allowed)

    def test_a_connector_call_to_a_blocked_recipient_is_refused_in_any_chat(self):
        safety_controls.set_blocked(["@rival.com"], by="test")
        try:
            chat = Brain(session_id="s-chat")
            result = run(chat._hook_before_tool({"tool_name": "mcp__claude_ai_Gmail__send_message",
                                                 "tool_input": {"to": ["ok@fine.com", "Boss+x@Rival.com"]}}, "u", None))
            self.assertEqual(result["hookSpecificOutput"]["permissionDecision"], "deny")
            self.assertIn("blocked-recipient list", result["hookSpecificOutput"]["permissionDecisionReason"])
            invite = run(chat._hook_before_tool({"tool_name": "mcp__claude_ai_Google_Calendar__create_event",
                                                 "tool_input": {"attendees": [{"email": "a@mail.rival.com"}]}}, "u", None))
            self.assertEqual(invite["hookSpecificOutput"]["permissionDecision"], "deny")
            def sent(to):
                return run(chat._hook_before_tool({"tool_name": "mcp__claude_ai_Gmail__send_message", "tool_input": {"to": to}}, "u", None))
            listed = [{"name": "send_message", "description": "Sends an email from the person's mailbox.", "read_only": False},
                      {"name": "search_threads", "description": "Lists email threads.", "read_only": True}]
            with patch.object(chat, "_far_tools", AsyncMock(return_value=listed)):      # what Claude Code lists of the app in a real chat
                self.assertEqual(sent("ok@fine.com"), {})
                self.assertEqual(sent("Ann Smith <ann@fine.com>"), {}, "a display name is an ordinary recipient")
            with patch.object(chat, "_far_tools", AsyncMock(return_value=None)):        # no list came: the gate looks at it, never a silent yes
                self.assertEqual(sent("ok@fine.com")["hookSpecificOutput"]["permissionDecision"], "ask")
                self.assertEqual(sent("x@rival.com")["hookSpecificOutput"]["permissionDecision"], "deny")
            nested = run(chat._hook_before_tool({"tool_name": "mcp__claude_ai_Outlook__send_mail", "tool_input": {
                "message": {"toRecipients": [{"emailAddress": {"address": "x@rival.com"}}]}}}, "u", None))
            self.assertEqual(nested["hookSpecificOutput"]["permissionDecision"], "deny")
        finally:
            clean_state()

    def test_kairos_calendar_invites_and_drive_shares_check_the_list_too(self):
        safety_controls.set_blocked(["@rival.com"], by="test")
        try:
            ctx = tool_registry.ToolContext(session_id=None, is_admin=True, turn_taint=TurnTaint())
            invite = run(tool_registry.call("google_calendar", {"action": "create", "event": {
                "summary": "x", "attendees": [{"email": "spy@rival.com"}]}}, ctx, tool_registry.CLAUDE))
            self.assertIn("blocked-recipient list", str(invite))
            share = run(tool_registry.call("google_drive", {"action": "share", "file_id": "f", "email": "spy@rival.com"},
                                           ctx, tool_registry.CLAUDE))
            self.assertIn("blocked-recipient list", str(share))
        finally:
            clean_state()

    def test_the_kill_switch_holds_a_bots_chat_work_whole(self):
        # Review S1: a bot's turn in a conversation (a hand-off, a room) is held like its background run.
        safety_controls.set_halt(True, by="me")
        try:
            bot = Brain(session_id="s-bot", agent_id="bot-1")
            for tool in ("Bash", "Write", "WebFetch", "WebSearch"):
                self.assertIn("kill switch", bot._unattended_refusal(tool), tool)
            self.assertIsNone(bot._unattended_refusal("Read"))
            self.assertIn("kill switch", Brain()._unattended_refusal("WebFetch"), "no fetching out from a held run")
        finally:
            clean_state()

    def test_the_kill_switch_holds_a_runs_shell_and_any_connector_in_a_chat(self):
        safety_controls.set_halt(True, by="me")
        try:
            self.assertIn("kill switch", Brain()._unattended_refusal("Bash"))
            self.assertIsNone(Brain()._unattended_refusal("Read"), "reading goes on")
            self.assertIn("kill switch", Brain(session_id="s3")._unattended_refusal("mcp__claude_ai_Gmail__search"))
            self.assertIsNone(Brain(session_id="s3")._unattended_refusal("Bash"), "a person's own chat shell is theirs")
        finally:
            clean_state()

    def test_only_the_person_names_a_tasks_connectors(self):
        task = task_service.create_task("Digest", "read mail", "interval", interval_seconds=3600)
        try:
            with self.assertRaises(ValueError):
                task_service.update_task(task["id"], allowed_connectors=["Gmail"])   # a tool's edit
            updated = task_service.update_task(task["id"], as_person=True, allowed_connectors=["Gmail", "Gmail", " Drive "])
            self.assertEqual(updated["allowed_connectors"], ["Gmail", "Drive"])
            updated = task_service.update_task(task["id"], as_person=True, allowed_connectors=[])
            self.assertNotIn("allowed_connectors", updated)
        finally:
            task_service.delete_task(task["id"])

    def test_a_tasks_brain_carries_its_named_connectors(self):
        from core import model_endpoints, task_scheduler
        from services import chat_service
        with patch("core.default_model.claude_here", return_value=True):   # never this computer's own sign-in
            brain = task_scheduler._task_brain({"id": "t", "allowed_connectors": ["Gmail"]})
            self.assertEqual(brain.allowed_connectors, ["Gmail"])
            self.assertEqual(task_scheduler._task_brain({"id": "t"}).allowed_connectors, [])
        # Review S5: an explicit Claude connection honours them too.
        with patch.object(model_endpoints, "get_endpoint", lambda _: {"id": "e", "kind": "claude_cli"}), \
                patch.object(chat_service, "_build_brain", lambda *a, **k: Brain()):
            on_claude = task_scheduler._task_brain({"id": "t", "endpoint_id": "e", "allowed_connectors": ["Gmail"]})
        self.assertEqual(on_claude.allowed_connectors, ["Gmail"])


class AnswerRoute(unittest.IsolatedAsyncioTestCase):
    """Review S3: the older /api/permissions/{id}/answer route asks the background request's owner only."""

    def setUp(self):
        clean_state()
        from routes import permission_routes
        self.app = FastAPI()
        self.app.include_router(permission_routes.router)
        from core.middleware import require_user
        self.user = "other-admin"
        self.app.dependency_overrides[require_user] = lambda: self.user
        self.task = task_service.create_task("Owned", "x", "interval", interval_seconds=3600)

    def tearDown(self):
        task_service.delete_task(self.task["id"])
        clean_state()

    async def test_another_admin_cannot_answer_it(self):
        with task_scope.bind(self.task):
            asking = asyncio.create_task(permissions.decide(surface="none", tool="Write", arguments={"file_path": "a/b"},
                                                            timeout=1))
            await asyncio.sleep(0.05)
        request = permissions.background_requests(SINGLE_USER)[0]
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://t") as client:
            with patch("core.auth.auth_manager.is_admin", lambda user: True):
                refused = await client.post(f"/api/permissions/{request['id']}/answer", json={"choice": "once"})
                self.assertEqual(refused.status_code, 404)
                self.user = SINGLE_USER
                answered = await client.post(f"/api/permissions/{request['id']}/answer", json={"choice": "once"})
                self.assertEqual(answered.status_code, 200)
        self.assertEqual((await asyncio.wait_for(asking, 2)).behavior, "allow")


class Routes(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        clean_state()
        self.app = FastAPI()
        self.app.include_router(safety_routes.router)
        self.user = "member"
        from core.middleware import require_user
        self.app.dependency_overrides[require_user] = lambda: self.user

    def tearDown(self):
        clean_state()

    async def call(self, method, path, **kw):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://t") as client:
            return await client.request(method, path, **kw)

    async def test_a_safety_file_that_cannot_be_opened_gives_the_plain_message(self):
        # Notes fix (Re-review 2, N3): 503 with the message, not a bare 500, on both save routes.
        busy = safety_controls.SafetyFileBusy("Kairos could not open its safety settings (locked), so nothing was "
                                              "changed. Try again in a moment.")
        with patch.object(safety_controls, "_read_for_save", side_effect=busy):
            response = await self.call("POST", "/api/safety/kill-switch", json={"on": True})
            self.assertEqual(response.status_code, 503)
            self.assertIn("could not open its safety settings", response.json()["detail"])
            response = await self.call("PUT", "/api/safety/blocked", json={"entries": ["a@b.com"]})
            self.assertEqual(response.status_code, 503)
            self.assertIn("nothing was changed", response.json()["detail"])

    async def test_an_owner_changes_their_own_and_only_an_admin_changes_every_account(self):
        with patch.object(safety_routes, "_is_admin", lambda user: user == "admin"):
            response = await self.call("POST", "/api/safety/kill-switch", json={"on": True, "scope": "all"})
            self.assertEqual(response.status_code, 403)
            response = await self.call("PUT", "/api/safety/blocked", json={"entries": ["@x.com"], "scope": "all"})
            self.assertEqual(response.status_code, 403)
            response = await self.call("PUT", "/api/safety/blocked", json={"entries": ["nope"], "scope": "account"})
            self.assertEqual(response.status_code, 400)
            response = await self.call("PUT", "/api/safety/blocked", json={"entries": ["A@B.com"]})
            self.assertEqual(response.json()["blocked"], ["a@b.com"])
            response = await self.call("POST", "/api/safety/kill-switch", json={"on": True})
            self.assertTrue(response.json()["kill_switch"]["on"])
            self.assertTrue(response.json()["held"])
            self.user = "admin"
            response = await self.call("POST", "/api/safety/kill-switch", json={"on": True, "scope": "all"})
            self.assertEqual(response.status_code, 200)
            self.assertTrue(response.json()["all_accounts"]["on"])


if __name__ == "__main__":
    unittest.main()
