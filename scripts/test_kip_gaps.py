"""2.4.0 Kip audit gaps (rows 5, 7, 8, 10, 11, 13, 14, 15, 18, 19, 23, 24, 25, 26, 33, 34), all behind off-by-default host
features; fake transports only, nothing reaches a person.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_kip_gaps.py"""
import asyncio
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory

DATA = TestDataDirectory(prefix="kip-gaps-test-")
os.environ["JARVIS_DATA_DIR"] = DATA.name
from core import front_desk_tick, permissions, reach_me as core_reach  # noqa: E402
from services import front_desk_watch as store, kip_contact, kip_flow, kip_opportunities, kip_prep, reach_me  # noqa: E402

FREE = {"held": None, "channel": "app"}
NOW = 1_800_000_000.0     # a fixed instant


def run(coro):
    return asyncio.run(coro)


class Base(unittest.TestCase):
    flags = {"kip_contact_intents", "kip_shadow", "kip_private_prep", "kip_flow", "kip_tick_lateness"}

    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix="kairos-kip-gaps-")
        self.addCleanup(folder.cleanup)
        self.live = False
        self.sent = AsyncMock(return_value="Sent to the person: SMS.")
        self.rang = AsyncMock(return_value="Called the person.")
        self.gate = AsyncMock(return_value=permissions.Decision("allow"))
        self.preview = {"value": FREE}
        self.allowed = {"value": True}
        for p in (patch.object(store, "DIRECTORY", folder.name),
                  patch("core.host_features.enabled", side_effect=lambda n: n in self.flags | ({"kip_outreach_live"} if self.live else set())),
                  patch.object(store, "bot_id", lambda: "kip"), patch.object(store, "main_thread_id", lambda: "t1"),
                  patch.object(store, "owner", lambda: "david"),
                  patch.object(permissions, "decide", self.gate), patch.object(permissions, "finish_bot_call", lambda *a: None),
                  patch.object(kip_opportunities, "preview", lambda *a, **k: self.preview["value"]),
                  patch.object(reach_me, "message_me", self.sent), patch.object(reach_me, "call_me", self.rang),
                  patch.object(reach_me, "_owner", lambda account: "david"),
                  patch.object(kip_prep, "_source_allowed", lambda f: self.allowed["value"]),
                  patch.object(reach_me, "message_status", lambda account=None: [{"id": "sms", "ready": True}, {"id": "app", "ready": True}]),
                  patch("core.front_desk_watch_adapter.post_card", MagicMock()) ):
            p.start()
            self.addCleanup(p.stop)

    def opportunity(self, ident="o1", occurrence="f1", due=None, state="observed"):
        with store.LOCK:
            data = kip_opportunities._read()
            row = data.setdefault("items", {})[ident] = {"id": ident, "occurrence": occurrence, "source_revision": "r1",
                "state": state, "reason": "calendar_clash", "counts": {"drafted": 0, "delivered": 0, "acted": 0}, "due_at": due}
            store.write("opportunities", data)
        return row


class Lateness(Base):
    def test_row5_lateness_is_measured_against_the_due_time(self):
        front_desk_tick._lateness.clear()
        times = iter([1000.0,              # the loop's first due time
                      1000.0, 1000.5,      # pass 1 starts on time, ends 0.5 s later
                      1075.0, 1076.0])     # pass 2 is due at 1060, starts 15 s late
        sleeps = []

        async def sleep(seconds):
            sleeps.append(seconds)

        async def noop():
            return None
        with patch.object(front_desk_tick, "tick", noop):
            run(front_desk_tick._loop(clock=lambda: next(times), sleep=sleep, passes=2))
        info = front_desk_tick.lateness()
        self.assertEqual(info["passes"], 2)
        self.assertEqual(info["last"], 15.0)
        self.assertEqual(info["worst"], 15.0)
        self.assertEqual(sleeps, [60.0, 60.0], "the cadence is unchanged: lateness is measured, not corrected")

    def test_row5_off_means_not_measured(self):
        front_desk_tick._lateness.clear()
        self.flags = set()
        times = iter([0.0, 0.0, 1.0, 61.0, 62.0])

        async def noop():
            return None

        async def sleep(seconds):
            return None
        with patch.object(front_desk_tick, "tick", noop):
            run(front_desk_tick._loop(clock=lambda: next(times), sleep=sleep, passes=2))
        self.assertEqual(front_desk_tick.lateness()["passes"], 0)


class Prep(Base):
    def test_row7_two_open_slots_clash_with_nothing_and_keep_local_time_across_a_clock_change(self):
        # Monday 2026-03-09 in New York (the day after the spring-forward Sunday): 09:00 local is 13:00 UTC.
        from datetime import datetime
        from zoneinfo import ZoneInfo
        tz = ZoneInfo("America/New_York")
        start = datetime(2026, 3, 9, 8, 0, tzinfo=tz).timestamp()
        nine = datetime(2026, 3, 9, 9, 0, tzinfo=tz).timestamp()
        busy = [(nine, nine + 3600), (nine + 3600, nine + 7200)]
        slots = kip_prep.open_slots(busy, duration=3600, after=start, zone="America/New_York")
        self.assertEqual(len(slots), 2)
        for slot in slots:
            self.assertFalse(any(a < slot["end"] and b > slot["start"] for a, b in busy))
        self.assertEqual(datetime.fromtimestamp(slots[0]["start"], tz).hour, 11)
        self.assertLess(slots[0]["end"], slots[1]["start"] + 1)

    def test_row7_a_conflict_is_prepared_with_two_slots_and_nothing_is_sent(self):
        events = [{"key": "a", "start_at": NOW + 7200, "end_at": NOW + 10800},
                  {"key": "b", "start_at": NOW + 7200, "end_at": NOW + 10800}]
        finding = {"id": "f1", "kind": "calendar_clash", "source": "calendar", "title": "A / B", "signals": ["overlapping meetings"],
                   "original_id": ("a", "b"), "due_at": NOW + 7200, "ref": "a"}
        made = run(kip_prep.prepare(finding, NOW, events=events))
        self.assertEqual((made["kind"], made["state"], len(made["slots"])), ("slots", "ready", 2))
        self.assertTrue(made["private"])
        self.sent.assert_not_called()

    def test_row7_a_missing_agenda_gets_a_one_page_brief_with_evidence(self):
        events = [{"key": "m1", "start_at": NOW + 3600, "end_at": NOW + 7200, "guests": 3, "location": "Room 4"}]
        finding = {"id": "f2", "kind": "meeting_prep", "source": "calendar", "title": "Review", "signals": ["meeting today with no prep"],
                   "original_id": "m1", "due_at": NOW + 3600, "ref": "m1"}
        made = run(kip_prep.prepare(finding, NOW, events=events))
        self.assertEqual(made["kind"], "brief")
        self.assertLessEqual(sum(len(l["text"]) for l in made["lines"]), kip_prep.PAGE)
        self.assertTrue(all(l["evidence"] for l in made["lines"][:4]))
        self.assertIn("event:m1", made["evidence"])

    def test_row7_a_reply_draft_is_tied_to_its_thread(self):
        finding = {"id": "f3", "kind": "reply_mail", "source": "mail", "title": "Question", "signals": ["direct question"],
                   "original_id": "m9", "due_at": None, "ref": "thread-9"}

        async def ask(prompt, taint):
            return json.dumps({"summary": "Answer the question", "evidence_ids": ["thread:thread-9"],
                               "proposed_action": "draft_reply", "artifact_ref": None, "needed_permission": "send_message",
                               "draft": "Thanks, yes: Tuesday works."})
        made = run(kip_prep.prepare(finding, NOW, ask=ask))
        self.assertEqual((made["kind"], made["state"], made["thread_ref"]), ("reply", "ready", "thread-9"))
        self.assertEqual(made["evidence"], ["thread:thread-9"])
        self.sent.assert_not_called()

    def test_row8_every_evidence_id_is_checked_and_there_is_one_bounded_repair(self):
        good = {"summary": "s", "evidence_ids": ["a"], "proposed_action": "remind", "artifact_ref": None, "needed_permission": "none"}
        self.assertEqual(kip_prep.validate(good, ["a"])[1], [])
        clean, problems = kip_prep.validate({**good, "evidence_ids": ["a", "invented"]}, ["a"])
        self.assertIsNone(clean)
        self.assertIn("invented", problems[0])
        self.assertIsNone(kip_prep.validate("not json", ["a"])[0])
        calls = []

        async def bad_then_good(prompt, taint):
            calls.append(prompt)
            return json.dumps({**good, "evidence_ids": ["x"]} if len(calls) == 1 else good)
        result, count = run(kip_prep.helper_result("t", {"a": {}}, ask=bad_then_good))
        self.assertEqual((count, result["evidence_ids"]), (2, ["a"]))
        self.assertIn("unknown evidence ids", calls[1], "the repair says what was wrong")

        async def always_bad(prompt, taint):
            calls.append(prompt)
            return "{}"
        calls.clear()
        result, count = run(kip_prep.helper_result("t", {"a": {}}, ask=always_bad))
        self.assertEqual((result, count), (None, 2), "one repair, then stop")

    def test_a_reply_is_drafted_with_an_api_key_only_when_the_person_chose_it(self):
        from services import bot_side_jobs, front_desk_proactive as proactive
        rows = {"key": {"id": "key", "name": "Key", "kind": "api", "model": "m"}, "sub": {"id": "sub", "name": "Sign-in", "kind": "claude_cli", "model": "m"}}
        said = json.dumps({"summary": "They ask about Tuesday.", "evidence_ids": ["thread:t9"], "proposed_action": "draft_reply",
                           "artifact_ref": None, "needed_permission": "send_message", "draft": "Tuesday works."})
        stats = {"endpoints": {"key": {"ttft_median_s": 0.1, "enough_data": True}, "sub": {"ttft_median_s": 9.0, "enough_data": True}}}
        here = {"id": None, "name": "Claude Code", "kind": "claude_cli", "model": None}      # signed in on this computer, without a connection
        for number, (connected, choice, claude_here, used) in enumerate((
                (("key", "sub"), None, None, "sub"), (("key", "sub"), "key", None, "key"), (("key",), "key", here, "key"),
                (("key",), None, here, "this computer"), (("key",), None, None, None))):
            with self.subTest(connected=connected, choice=choice, claude_here=bool(claude_here)):
                call = AsyncMock(return_value=MagicMock(text=said))
                settings = {**store.settings(), "model_endpoint_id": choice}
                with patch.object(proactive, "model_choices", lambda: {k: rows[k] for k in connected}), patch("core.model_stats.stats", lambda: stats), \
                        patch("core.model_endpoints.get_endpoint", rows.get), patch("core.default_model.for_tasks", lambda: claude_here), \
                        patch("core.model_endpoints.list_endpoints", lambda: [rows[k] for k in connected]), patch.object(store, "settings", lambda **k: settings), \
                        patch.object(bot_side_jobs, "generate", call):
                    made = run(kip_prep.prepare({"id": f"k{number}", "kind": "reply_mail", "source": "mail", "title": "Q", "signals": ["x"], "ref": "t9"}, NOW))
                asked = [c.kwargs["engine"]["endpoint"]["id"] or "this computer" for c in call.await_args_list]
                self.assertEqual((asked, made["state"]), ([used], "ready") if used else ([], "reminder"))
                self.assertEqual(any("costs money" in line for line in made["lines"]), used is None)

    def test_row8_when_the_helper_fails_a_source_only_reminder_stays_and_attempts_are_bounded(self):
        finding = {"id": "f4", "kind": "reply_mail", "source": "mail", "title": "Q", "signals": ["direct question"],
                   "original_id": "m1", "ref": "t1"}

        async def broken(prompt, taint):
            raise RuntimeError("model down")
        made = run(kip_prep.prepare(finding, NOW, ask=broken))
        self.assertEqual(made["state"], "reminder")
        self.assertNotIn("draft", made)
        self.assertIsNone(run(kip_prep.prepare({**finding, "title": "Q2"}, NOW + 10, ask=broken)), "backoff holds")

    def test_row26_a_revoked_source_discards_what_was_prepared(self):
        finding = {"id": "f5", "kind": "meeting_prep", "source": "calendar", "title": "T", "signals": ["x"], "original_id": "m", "ref": "m"}
        run(kip_prep.prepare(finding, NOW, events=[]))
        self.assertIsNotNone(kip_prep.get("f5"))
        self.allowed["value"] = False
        self.assertEqual(kip_prep.sweep(), 1)
        self.assertIsNone(kip_prep.get("f5"))
        self.assertIsNone(run(kip_prep.prepare(finding, NOW + 1, events=[])))


class Contact(Base):
    def test_rules_default_off_and_only_the_owner_changes_them(self):
        self.assertEqual(kip_contact.rules(), {"sms": False, "urgent_call": False})
        self.assertEqual(kip_contact.way_for(), "app")
        kip_contact.save_rules({"sms": True})
        self.assertEqual(kip_contact.way_for(), "sms")
        with self.assertRaises(ValueError):
            kip_contact.save_rules({"sms": "yes"})
        with self.assertRaises(ValueError):
            kip_contact.save_rules({"kip_outreach_live": True})
        shown = kip_contact.rule_preview(account="david", now=NOW)
        self.assertEqual(shown["first_way"], "sms")
        self.assertFalse(shown["live"])
        self.assertTrue(any("Nothing is sent" in (l or "") for l in shown["lines"]))

    def test_row14_stop_cancels_queued_contacts_and_nothing_dials(self):
        opp = self.opportunity()
        key = kip_contact.intent(opp, urgent=True)["key"]
        core_reach._cancel_kip("david")
        self.assertEqual(kip_contact._rows(kip_contact.INTENTS)[key]["state"], "cancelled")
        self.assertEqual(run(kip_contact.dispatch(key, "x", account="david"))["state"], "cancelled")
        self.sent.assert_not_called()
        self.rang.assert_not_called()

    def test_row14_a_resolved_source_cancels_its_own_contacts_only(self):
        a, b = self.opportunity("o1", "f1"), self.opportunity("o2", "f2")
        ka, kb = kip_contact.intent(a)["key"], kip_contact.intent(b)["key"]
        kip_opportunities.mark(["f1"], "resolved", NOW)
        rows = kip_contact._rows(kip_contact.INTENTS)
        self.assertEqual((rows[ka]["state"], rows[kb]["state"]), ("cancelled", "planned"))

    def test_row24_approval_binds_to_the_exact_preview_and_recipients(self):
        card = kip_contact.decision("r1", "Send the reply", "Yes, Tuesday.", ["a@x.test", "b@x.test"], ["Sends one email"], "david", now=NOW)
        stale = kip_contact.decide(card["id"], True, preview="Yes, Tuesday.", recipients=["a@x.test", "c@x.test"], actor="david", now=NOW + 5)
        self.assertEqual((stale["ok"], stale["reason"], stale["state"]), (False, "recipients_changed", "stale"))
        again = kip_contact.decide(card["id"], True, preview="Yes, Tuesday.", recipients=["a@x.test", "b@x.test"], actor="david", now=NOW + 6)
        self.assertFalse(again["ok"], "a stale decision needs a fresh card")
        fresh = kip_contact.decision("r1", "Send the reply", "Yes, Tuesday.", ["a@x.test", "b@x.test"], ["Sends one email"], "david", now=NOW)
        ok = kip_contact.decide(fresh["id"], True, preview="Yes, Tuesday.", recipients=["B@x.test", "a@x.test"], actor="david", now=NOW + 5)
        self.assertEqual((ok["ok"], ok["state"]), (True, "approved"))
        self.assertEqual(kip_contact.decide(fresh["id"], True, preview="Yes, Tuesday.", recipients=["a@x.test", "b@x.test"], actor="david")["reason"], "approved")
        late = kip_contact.decision("r2", "t", "p", ["a"], [], "david", now=NOW, ttl=10)
        self.assertEqual(kip_contact.decide(late["id"], True, preview="p", recipients=["a"], actor="david", now=NOW + 11)["reason"], "expired")
        no = kip_contact.decision("r3", "t", "p", ["a"], [], "david", now=NOW)
        self.assertEqual(kip_contact.decide(no["id"], False, preview="p", recipients=["a"], actor="david")["state"], "declined")

    def test_row25_reopening_restores_the_evidence_and_receipt(self):
        opp = self.opportunity("o1", "f1")
        events = [{"key": "m1", "start_at": NOW + 3600, "end_at": NOW + 7200, "guests": 2}]
        run(kip_prep.prepare({"id": "f1", "kind": "meeting_prep", "source": "calendar", "title": "T", "signals": ["x"], "original_id": "m1", "ref": "m1"}, NOW, events=events))
        key = kip_contact.intent(opp)["key"]
        kip_contact.receipt(key, "a note", verified=False, remaining=["delivery"], follow_up_at=NOW + 60, now=NOW)
        found = kip_contact.reopen(key)
        self.assertEqual(found["receipt"]["state"], "partial")
        self.assertEqual(found["thread_ref"], "m1")
        self.assertIn("event:m1", found["evidence"])
        self.assertIsNone(kip_contact.reopen("nope"))

    def test_row19_voicemail_missed_call_and_ambiguous_reply_keep_the_draft_private(self):
        opp = self.opportunity("o1", "f1")
        for kind, words in (("voicemail", ""), ("missed", ""), ("reply", "hmm maybe, what about thursday?"), ("answered", "")):
            key = kip_contact.intent({**opp, "id": f"o-{kind}", "source_revision": kind})["key"] if False else kip_contact.intent(opp, "reminder" if kind == "reply" else "first")["key"]
            out = kip_contact.answer(key, kind=kind, words=words, now=NOW)
            self.assertTrue(out["private"], kind)
        self.assertEqual(kip_opportunities._read()["items"]["o1"]["state"], "observed", "nothing was acted on")

    def test_row19_a_clear_yes_routes_to_its_own_opportunity_and_a_no_drops_it(self):
        a, b = self.opportunity("o1", "f1"), self.opportunity("o2", "f2")
        self.assertEqual(kip_contact.classify("Yes, please do."), "yes")
        self.assertIsNone(kip_contact.classify("yes but no"))
        out = kip_contact.answer(kip_contact.intent(a)["key"], kind="reply", words="yes", now=NOW)
        self.assertEqual((out["opportunity"], out["private"]), ("o1", False))
        items = kip_opportunities._read()["items"]
        self.assertEqual((items["o1"]["state"], items["o2"]["state"]), ("acted", "observed"))
        kip_contact.answer(kip_contact.intent(b)["key"], kind="reply", words="no", now=NOW)
        self.assertEqual(kip_opportunities._read()["items"]["o2"]["state"], "resolved")

    def test_row19_a_reply_on_a_channel_goes_to_the_last_contact_there(self):
        opp = self.opportunity("o1", "f1")
        key = kip_contact.intent(opp)["key"]
        kip_contact._set(key, NOW, state="sent", channel="sms")
        out = kip_contact.answer_for_reply("yes", "sms", now=NOW + 60)
        self.assertEqual(out["key"], key)
        self.assertIsNone(kip_contact.answer_for_reply("yes", "sms", now=NOW + 120), "an answer is used once")
        self.assertIsNone(kip_contact.answer_for_reply("yes", "telegram", now=NOW + 60))

    def test_row19_a_text_from_the_verified_mobile_reaches_the_contact_not_a_chat(self):
        from services import phone_calls
        opp = self.opportunity("o1", "f1")
        key = kip_contact.intent(opp)["key"]
        kip_contact._set(key, NOW, state="sent", channel="sms", updated_at=__import__("time").time())
        with patch.object(phone_calls.connection, "same_number", lambda a, b: True):
            phone_calls._stop_or_start("david", {"user_number": "+1"}, "+1", "yes please")
        self.assertEqual(kip_opportunities._read()["items"]["o1"]["state"], "acted")
        self.assertEqual(kip_contact._rows(kip_contact.INTENTS)[key]["answer"], "yes")

    def test_row34_rollback_cancels_unsent_work_leaves_handed_on_work_and_keeps_history(self):
        a, b, c = self.opportunity("o1", "f1"), self.opportunity("o2", "f2"), self.opportunity("o3", "f3")
        planned, queued, sent = (kip_contact.intent(x)["key"] for x in (a, b, c))
        kip_contact._set(queued, NOW, state="queued")
        kip_contact._set(sent, NOW, state="sent")
        kip_contact.receipt(sent, "a note", verified=True, now=NOW)
        card = kip_contact.decision("r", "t", "p", ["a"], [], "david", now=NOW)
        self.flags = self.flags - {"kip_contact_intents"}      # the rollback
        report = kip_contact.rollback_reconcile(now=NOW + 1)
        rows = kip_contact._rows(kip_contact.INTENTS)
        self.assertEqual((rows[planned]["state"], rows[queued]["state"], rows[sent]["state"]), ("cancelled", "queued", "sent"))
        self.assertEqual(report["cancelled"], [planned])
        self.assertEqual(report["left_to_settle"], [queued])
        self.assertEqual(len(kip_contact.receipts()), 1)
        self.assertEqual(kip_contact.decisions()[0]["id"], card["id"])
        self.assertIsNone(kip_contact.rollback_reconcile(now=NOW + 2), "once per rollback")
        self.flags = self.flags | {"kip_contact_intents"}
        self.assertIsNone(kip_contact.rollback_reconcile(now=NOW + 3))
        self.assertEqual(kip_contact._rows(kip_contact.ROLLBACK), {}, "turning it back on re-arms the next rollback")
        self.sent.assert_not_called()


class Flow(Base):
    def test_row18_a_text_says_only_that_something_is_ready(self):
        self.assertEqual(kip_flow.outgoing_text("sms", "Dentist at 3 with Dr Who"),
                         "Kip has something ready for you in Kairos. Open it to see the details.")
        self.assertNotIn("Dentist", kip_flow.outgoing_text("sms", "Dentist"))
        self.assertIn("Dentist", kip_flow.outgoing_text("app", "Dentist"))

    def test_row10_the_digest_lists_only_what_is_still_useful_after_an_offline_gap(self):
        live, gone = self.opportunity("o1", "f1", due=NOW + 7200), self.opportunity("o2", "f2", due=NOW - 100)
        for ident, due in (("f1", NOW + 7200), ("f2", NOW - 100)):
            run(kip_prep.prepare({"id": ident, "kind": "meeting_prep", "source": "calendar", "title": ident, "signals": ["x"],
                                  "original_id": "m", "ref": "m", "due_at": due}, NOW - 5000, events=[]))
        found = kip_flow.digest(NOW, NOW - 3 * 3600)
        self.assertEqual((found["count"], found["expired"]), (1, 1))
        self.assertEqual(found["items"][0]["id"], "f1")

    def test_row10_the_pass_posts_one_digest_after_a_gap_and_none_without_one(self):
        self.opportunity("o1", "f1", due=NOW + 7200)
        run(kip_prep.prepare({"id": "f1", "kind": "meeting_prep", "source": "calendar", "title": "T", "signals": ["x"],
                              "original_id": "m", "ref": "m", "due_at": NOW + 7200}, NOW - 5000, events=[]))
        with patch.object(kip_flow, "_candidates", lambda now: []):
            first = run(kip_flow.run(NOW - 7200))
            self.assertIsNone(first["digest"])
            soon = run(kip_flow.run(NOW - 7200 + 60))
            self.assertIsNone(soon["digest"], "no gap, no digest")
            late = run(kip_flow.run(NOW))
        self.assertEqual(late["digest"], 1)

    def test_a_pass_that_breaks_after_a_gap_leaves_the_digest_to_the_next_one(self):
        self.opportunity("o1", "f1", due=NOW + 7200)
        run(kip_prep.prepare({"id": "f1", "kind": "meeting_prep", "source": "calendar", "title": "T", "signals": ["x"],
                              "original_id": "m", "ref": "m", "due_at": NOW + 7200}, NOW - 5000, events=[]))
        with patch.object(kip_flow, "_candidates", lambda now: []):
            run(kip_flow.run(NOW - 7200))
            with patch.object(kip_flow, "_contact", side_effect=RuntimeError("no network")), self.assertRaises(RuntimeError):
                run(kip_flow.run(NOW))
            self.assertEqual(run(kip_flow.run(NOW + 60))["digest"], 1)
            self.assertIsNone(run(kip_flow.run(NOW + 120))["digest"], "told once")

    def test_everything_off_the_pass_does_nothing_and_writes_nothing(self):
        self.flags = set()
        self.assertEqual(run(kip_flow.run(NOW))["prepared"], [])
        self.assertIsNone(store.read(kip_flow.STATE) or None)


class EndToEnd(Base):
    """Row 26, stage 7: one thread, task, decision and receipt, plus a recipient change, a missed call and a revoked
    permission, with fakes. A live run is not made: kip_outreach_live is on only against fake transports."""

    def test_the_whole_path(self):
        self.live = True
        kip_contact.save_rules({"sms": True, "urgent_call": True})
        finding = {"id": "f1", "kind": "reply_mail", "source": "mail", "title": "Can you confirm Tuesday?", "signals": ["direct question", "known contact"],
                   "original_id": "m1", "due_at": NOW + 600, "ref": "thread-1", "expires_at": NOW + 3600, "observed_at": NOW, "sender": ""}

        async def ask(prompt, taint):
            return json.dumps({"summary": "Confirm Tuesday", "evidence_ids": ["thread:thread-1"], "proposed_action": "draft_reply",
                               "artifact_ref": None, "needed_permission": "send_message", "draft": "Tuesday works."})
        with store.LOCK:
            store.write("proactive", {"findings": [finding]})
        kip_opportunities.observe([finding], NOW)
        # 1. the tick prepares privately (the one thread), makes the contact intent and records a live send by text
        did = run(kip_flow.run(NOW, ask=ask))
        self.assertEqual(did["prepared"], ["f1"])
        self.assertEqual(len(did["contacted"]), 1)
        sent_text = self.sent.await_args.args[2]
        self.assertEqual(sent_text, "Kip has something ready for you in Kairos. Open it to see the details.", "the text carries no details")
        self.assertEqual(self.sent.await_args.kwargs.get("via"), "sms")
        key = did["contacted"][0]["key"]
        self.assertEqual(kip_contact._rows(kip_contact.INTENTS)[key]["state"], "sent")
        self.assertEqual(kip_contact.receipts()[0]["state"], "done")
        # the same thread opens its details only through the owner route, with the draft and its evidence
        opp = next(iter(kip_opportunities._read()["items"].values()))
        self.assertEqual(kip_flow.details(opp["id"])["preparation"]["thread_ref"], "thread-1")
        # 2. a decision card for sending the reply, bound to the recipients
        card = kip_contact.decision("thread-1", "Send this reply", "Tuesday works.", ["pat@x.test"], ["Sends one email"], "david", now=NOW)
        # a recipient change means a fresh review
        changed = kip_contact.decide(card["id"], True, preview="Tuesday works.", recipients=["pat@x.test", "lee@x.test"], actor="david", now=NOW + 1)
        self.assertEqual(changed["reason"], "recipients_changed")
        card = kip_contact.decision("thread-1", "Send this reply", "Tuesday works.", ["pat@x.test", "lee@x.test"], ["Sends one email"], "david", now=NOW + 2)
        approved = kip_contact.decide(card["id"], True, preview="Tuesday works.", recipients=["lee@x.test", "pat@x.test"], actor="david", now=NOW + 3)
        self.assertTrue(approved["ok"])
        # 3. unread after five minutes with more than five remaining: one call, missed. No other way follows.
        self.rang.return_value = "Pat did not answer."
        later = NOW + 301
        with store.LOCK:
            data = kip_opportunities._read()
            for row in data["items"].values():
                row["due_at"] = later + 900
            store.write("opportunities", data)
        did = run(kip_flow.run(later, ask=ask))
        self.assertEqual(len(did["called"]), 1)
        row = kip_contact._rows(kip_contact.INTENTS)[key]
        self.assertEqual(row["call_state"], "missed")
        missed = kip_contact.answer(key, kind="missed", now=later + 5)
        self.assertTrue(missed["private"])
        again = run(kip_flow.run(later + 120, ask=ask))
        self.assertEqual(again["called"], [], "a call is made at most once")
        self.assertEqual(self.rang.await_count, 1)
        # 4. the follow-up the receipt asked for comes back once
        kip_contact.receipt("task-1", "Booked the room", verified=True, remaining=["send the invite"], follow_up_at=later + 200, now=later)
        self.assertEqual(run(kip_flow.run(later + 300))["followed_up"], ["task-1"])
        self.assertEqual(run(kip_flow.run(later + 400))["followed_up"], [])
        # 5. a permission revoked mid-brief: the preparation goes and nothing more is offered
        self.allowed["value"] = False
        run(kip_flow.run(later + 500, ask=ask))
        self.assertIsNone(kip_prep.get("f1"))
        # reopening shows the receipt; the revoked source's draft is gone from it
        self.assertEqual(kip_contact.reopen("task-1")["receipt"]["state"], "partial")
        self.assertIsNone(kip_contact.reopen(key)["preparation"])


class Solo(Base):
    def test_row23_delegation_unavailable_offers_solo_once_and_widens_nothing(self):
        from services import front_desk_routing as routing
        self.flags = self.flags | {"kip_solo"}
        target = {"id": "bot2", "name": "Pia"}
        text = routing.solo_offer("Assignment refused: the bot is off.", target, {}, None, "work", None)
        self.assertIn("do this yourself", text)
        self.assertIn("same permissions", text)
        self.assertIn("one gate", text)
        self.flags = self.flags - {"kip_solo"}
        self.assertEqual(routing.solo_offer("Assignment refused: x", target, {}, None, "work", None), "Assignment refused: x")


class Preview(Base):
    def test_row33_a_routine_is_shown_before_it_is_enabled(self):
        from services import bot_routines, kip_routine_preview
        agent = {"daily_run_cap": 12}
        with patch("services.agent_service.agent_service.get", return_value=agent), patch.object(store, "settings", lambda: {"zone": "America/New_York"}):
            shown = kip_routine_preview.preview({"name": "Review brief", "instructions": "Prepare my review brief.",
                "schedule": {"kind": "daily", "weekdays": [1], "time": "08:00", "time_zone": "America/New_York"},
                "checks": ["calendar", "mail"]}, now=NOW)
            self.assertFalse(shown["enabled"])
            self.assertEqual([s["id"] for s in shown["sources"]], ["calendar", "mail"])
            self.assertEqual(shown["time_zone"], "America/New_York")
            self.assertEqual(shown["limits"]["daily_runs"], 12)
            self.assertEqual(len(shown["next_runs"]), 5)
            self.assertIn("No end date", shown["expires_note"])
            self.assertIn("Tuesday", shown["rule"])
            with self.assertRaises(bot_routines.RoutineError):
                kip_routine_preview.preview({"name": "x", "instructions": "y", "schedule": {"kind": "nonsense"}}, now=NOW)


class PreparedScreen(Base):
    """What "Prepared for you" in Kip's Today reads (static/js/kipPrepared.js)."""

    def client(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from routes import front_desk_watch_routes as routes
        app = FastAPI()
        app.include_router(routes.router)
        app.dependency_overrides[routes.owner] = lambda: "david"
        return TestClient(app)

    def test_one_opens_whole_with_its_dry_run_and_done_keeps_it_away(self):
        async def ask(prompt, taint):
            return json.dumps({"summary": "They ask for a day.", "evidence_ids": ["thread:t9"], "proposed_action": kip_prep.ACTIONS[0],
                               "artifact_ref": None, "needed_permission": kip_prep.PERMISSIONS[0], "draft": "Tuesday works."})
        kind = next(k for k, v in kip_prep.KINDS.items() if v == "reply")
        finding = {"id": "f9", "kind": kind, "source": "mail", "title": "Which day?", "signals": ["x"], "ref": "t9"}
        run(kip_prep.prepare(finding, NOW, ask=ask))
        self.opportunity("o9", "f9")
        http = self.client()
        listed = http.get("/api/front-desk/prepared").json()["items"][0]
        self.assertNotIn("draft", listed, "the list never carries the words")
        found = http.get("/api/front-desk/prepared/f9").json()
        self.assertEqual((found["item"]["draft"], found["dry_run"]), ("Tuesday works.", FREE))
        self.assertEqual(http.post("/api/front-desk/prepared/f9/done").status_code, 200)
        self.assertEqual(kip_prep.get("f9")["state"], "closed")
        self.assertEqual(run(kip_prep.prepare(finding, NOW + 9, ask=ask))["state"], "closed", "the same one is not prepared again")
        self.assertEqual(http.get("/api/front-desk/prepared/none").status_code, 404)
        self.sent.assert_not_awaited()
        self.rang.assert_not_awaited()

    def test_off_there_is_nothing_and_without_shadow_no_dry_run(self):
        run(kip_prep.prepare({"id": "f1", "kind": "meeting_prep", "source": "calendar", "title": "T", "signals": ["x"], "original_id": "m1", "ref": "m1"}, NOW, events=[]))
        http = self.client()
        self.flags = {"kip_private_prep"}
        self.assertIsNone(http.get("/api/front-desk/prepared/f1").json()["dry_run"])
        self.flags = set()
        for call in (http.get("/api/front-desk/prepared/f1"), http.post("/api/front-desk/prepared/f1/done")):
            self.assertEqual(call.status_code, 404)
        self.assertNotEqual(kip_prep.get("f1")["state"], "closed")

    def test_a_phone_token_opens_none_of_it_whole(self):
        from core import phone_devices
        for path in ("/api/front-desk/prepared/f1", "/api/front-desk/prepared/f1/done", "/api/front-desk/opportunities/o1/details"):
            self.assertTrue(any(rule.fullmatch(path) for rule in phone_devices.DESKTOP_ONLY), path)


if __name__ == "__main__":
    unittest.main()
