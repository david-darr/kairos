"""2.4.0 Kip §1 to §4 backend: fair ticks across accounts, the morning window across clock changes, ranking with
exclusions first, contact intents (dry run while outreach is off), approval bound to a payload digest, receipts and
follow-ups, plans persisted before dispatch, and Kip's job correlation id. No model, no network, nothing sent.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_kip_followthrough.py"""
import asyncio
import os
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory

DATA = TestDataDirectory(prefix="kip-follow-test-")
os.environ["JARVIS_DATA_DIR"] = DATA.name
from core import front_desk_tick  # noqa: E402
from services import front_desk_proactive as proactive, front_desk_watch as store  # noqa: E402
from services import kip_contact, kip_jobs, kip_opportunities, kip_plans  # noqa: E402

NY = "America/New_York"


def at(*parts, zone=NY):
    return datetime(*parts, tzinfo=ZoneInfo(zone)).timestamp()


class Stored(unittest.TestCase):
    flags: set = set()

    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix="kairos-kip-follow-")
        self.addCleanup(folder.cleanup)
        for p in (patch.object(store, "DIRECTORY", folder.name),
                  patch("core.host_features.enabled", side_effect=lambda n: n in self.flags)):
            p.start()
            self.addCleanup(p.stop)


class FairTick(unittest.TestCase):
    def test_rotates_skips_a_running_account_and_does_not_wait_for_a_slow_one(self):
        order, release = [], asyncio.Event()

        async def one():
            from core import accounts
            name = accounts.effective_account()
            order.append(name)
            if name == "slow":
                await release.wait()

        async def run():
            with patch.object(front_desk_tick, "_tick_one", one):
                first = await front_desk_tick._fair_pass(["slow", "b", "c"], budget=0.2)
                second = await front_desk_tick._fair_pass(["slow", "b", "c"], budget=0.2)
                release.set()
                await asyncio.sleep(0.05)
                return first, second
        front_desk_tick._rotation = 0
        first, second = asyncio.run(run())
        self.assertEqual(first, ["slow", "b", "c"])
        self.assertEqual(second, ["b", "c"], "rotated, and slow's pass still running is not doubled")
        self.assertEqual(order.count("slow"), 1)


class MorningWindow(unittest.TestCase):
    def test_ordinary_day(self):
        start, end = proactive.morning_window(at(2026, 12, 16, 7, 0), "08:00", NY)
        self.assertEqual(start, at(2026, 12, 16, 8, 0))
        self.assertEqual(end - start, 4 * 3600)

    def test_spring_forward_skipped_time_starts_after_the_gap(self):
        start, _ = proactive.morning_window(at(2026, 3, 8, 1, 0), "02:30", NY)
        self.assertEqual(start, at(2026, 3, 8, 3, 0))   # 02:00-03:00 never happens that night

    def test_fall_back_repeated_time_starts_once_at_its_first_occurrence(self):
        start, _ = proactive.morning_window(at(2026, 11, 1, 0, 30), "01:30", NY)
        first = datetime(2026, 11, 1, 1, 30, tzinfo=ZoneInfo(NY), fold=0).timestamp()
        self.assertEqual(start, first)

    def test_eight_oclock_is_eight_on_the_wall_both_sides_of_the_change(self):
        for day in ((2026, 3, 7), (2026, 3, 8), (2026, 11, 1), (2026, 11, 2)):
            start, _ = proactive.morning_window(at(*day, 6, 0), "08:00", NY)
            self.assertEqual(datetime.fromtimestamp(start, ZoneInfo(NY)).strftime("%H:%M"), "08:00")


class Ranking(Stored):
    flags = {"kip_schedule_rules"}

    def test_exclusions_first_then_score_urgency_recency_id(self):
        now = at(2026, 12, 16, 9, 0)
        rows = [
            {"id": "b", "expires_at": now + 99, "due_at": None, "observed_at": now - 10},
            {"id": "a", "expires_at": now + 99, "due_at": None, "observed_at": now - 10},
            {"id": "new", "expires_at": now + 99, "due_at": None, "observed_at": now - 1},
            {"id": "soon", "expires_at": now + 99, "due_at": now + 60, "observed_at": now - 99},
            {"id": "gone", "expires_at": now - 1, "due_at": None},
            {"id": "off", "expires_at": now + 99, "due_at": None},
        ]
        with patch.object(proactive, "score", lambda row, *a: 5), \
                patch.object(proactive, "visible", lambda row, allowed: row["id"] != "off"):
            got = [r["id"] for r in proactive.candidates({"findings": rows}, set(), now)]
        self.assertEqual(got, ["soon", "new", "a", "b"])


class Intents(Stored):
    flags = {"kip_contact_intents", "kip_shadow"}

    def opp(self, state="observed"):
        with store.LOCK:
            data = kip_opportunities._read()
            data.setdefault("items", {})["o1"] = {"id": "o1", "occurrence": "f1", "source_revision": "r1",
                                                  "state": state, "counts": {"drafted": 0, "delivered": 0, "acted": 0}}
            store.write("opportunities", data)
        return data["items"]["o1"]

    def test_one_intent_per_occurrence_revision_and_step(self):
        o = self.opp()
        a = kip_contact.intent(o, "first", now=1)
        b = kip_contact.intent(o, "first", now=2)
        self.assertEqual((a["key"], b["created_at"]), ("kip:o1:r1:first", 1))
        self.assertNotEqual(kip_contact.intent(o, "reminder")["key"], a["key"])

    def test_dispatch_rechecks_and_never_sends_while_outreach_is_off(self):
        o = self.opp()
        key = kip_contact.intent(o)["key"]
        free = {"held": None, "channel": "app"}
        with patch.object(kip_opportunities, "preview", lambda *a, **k: free), \
                patch("services.reach_me.message_me", AsyncMock()) as sent:
            row = asyncio.run(kip_contact.dispatch(key, "hello"))
        self.assertEqual(row["state"], "dry_run")
        sent.assert_not_called()

    def test_live_sends_once_with_the_intent_key_and_waits_on_unknown(self):
        self.flags = {"kip_contact_intents", "kip_shadow", "kip_outreach_live"}
        o = self.opp()
        key = kip_contact.intent(o)["key"]
        with patch.object(kip_opportunities, "preview", lambda *a, **k: {"held": None, "channel": "app"}), \
                patch.object(store, "bot_id", lambda: "kip"), patch.object(store, "main_thread_id", lambda: None), \
                patch("core.permissions.decide", AsyncMock(return_value=SimpleNamespace(behavior="allow"))), \
                patch("core.permissions.finish_bot_call", lambda *a: None), \
                patch("services.reach_me.message_me", AsyncMock(side_effect=TimeoutError)) as sent:
            first = asyncio.run(kip_contact.dispatch(key, "hello"))
            again = asyncio.run(kip_contact.dispatch(key, "hello"))
        self.assertEqual((first["state"], again["state"]), ("unknown", "unknown"))
        self.assertEqual(sent.await_count, 1, "an unknown delivery is never sent again")
        self.assertEqual(sent.await_args.args[3], key)

    def test_held_resolved_and_stop(self):
        o = self.opp()
        key = kip_contact.intent(o)["key"]
        with patch.object(kip_opportunities, "preview", lambda *a, **k: {"held": "Quiet hours", "channel": "app"}):
            self.assertEqual(asyncio.run(kip_contact.dispatch(key, "x"))["state"], "held")
        self.assertEqual(kip_contact.cancel_for(stop=True), 1)
        self.assertEqual(kip_contact.listing()[0]["state"], "cancelled")
        o2 = self.opp(state="resolved")
        key2 = kip_contact.intent({**o2, "source_revision": "r2"})["key"]
        self.assertEqual(asyncio.run(kip_contact.dispatch(key2, "x"))["state"], "cancelled")

    def test_call_rule_needs_an_unanswered_urgent_text_and_time_left(self):
        o = self.opp()
        key = kip_contact.intent(o, "first", urgent=True, now=0)["key"]
        kip_contact._set(key, 100, state="sent")
        self.assertFalse(kip_contact.call_rule(key, now=200)["allowed"])          # under five minutes
        self.assertTrue(kip_contact.call_rule(key, now=500, due_at=2000)["allowed"])
        self.assertFalse(kip_contact.call_rule(key, now=500, due_at=700)["allowed"])
        kip_contact.acknowledge(key, now=450)
        self.assertEqual(kip_contact.call_rule(key, now=900)["reason"], "the person already saw it")


class Approvals(Stored):
    def test_bound_to_payload_recipients_actor_expiry_and_used_once(self):
        payload, people = {"subject": "Dinner", "body": "7pm"}, ["a@x.org", "B@x.org"]
        ap = kip_contact.bind(payload, people, "david", ttl=60, now=0)
        self.assertEqual(kip_contact.check(ap["id"], {**payload, "body": "8pm"}, people, "david", now=1)["reason"], "changed")
        self.assertTrue(kip_contact.check(ap["id"], payload, people + ["c@x.org"], "david", now=1)["fresh_review"])
        self.assertEqual(kip_contact.check(ap["id"], payload, people, "kip", now=1)["reason"], "actor")
        self.assertTrue(kip_contact.check(ap["id"], payload, ["b@x.org", "a@x.org"], "david", now=1)["ok"])
        self.assertEqual(kip_contact.check(ap["id"], payload, people, "david", now=2)["reason"], "used")
        late = kip_contact.bind(payload, people, "david", ttl=60, now=0)
        self.assertEqual(kip_contact.check(late["id"], payload, people, "david", now=61)["reason"], "expired")


class ContactNames(Stored):
    """The name shown beside a number on a decision card: from the owner's own contacts, or none."""

    def names(self, contacts, recipients):
        with patch("core.contacts_store.list_contacts", return_value=contacts):
            return kip_contact.contact_names([{"recipients": recipients}])

    def test_only_an_unambiguous_match_names_a_number(self):
        sam = {"name": "Sam  Ortiz", "phone": "+1 (555) 010-0100"}
        self.assertEqual(self.names([sam], ["+1 555 010 0100", "555-010-0100"]),
                         {"+1 555 010 0100": "Sam Ortiz", "555-010-0100": "Sam Ortiz"})
        self.assertEqual(self.names([sam], ["+1 555 010 0199", "you", "sam@x.org", "Sam Ortiz"]), {})
        self.assertEqual(self.names([sam, {"name": "Lee", "phone": "15550100100"}], ["+1 555 010 0100"]), {},
                         "two people share it: the number alone")
        self.assertEqual(self.names([{"name": "", "phone": "+1 555 010 0100"}, {"name": "Lee", "phone": None}],
                                    ["+1 555 010 0100"]), {})
        self.assertEqual(self.names([{"name": "Abroad", "phone": "+44 20 7946 0100"}], ["+1 20 7946 0100"]), {},
                         "another country code is another number")

    def test_the_name_is_beside_the_card_and_approval_still_binds_the_number(self):
        card = kip_contact.decision("r", "Text the caterer", "Hello", ["+1 555 010 0100"], [], "david", now=0)
        with patch("core.contacts_store.list_contacts", return_value=[{"name": "Sam", "phone": "+15550100100"}]):
            names = kip_contact.contact_names(kip_contact.decisions())
        self.assertEqual(names, {"+1 555 010 0100": "Sam"})
        self.assertNotIn("Sam", str(kip_contact.decisions()))
        self.assertEqual(kip_contact.decide(card["id"], True, preview="Hello", recipients=["Sam"], actor="david", now=1)["reason"],
                         "recipients_changed")


class Receipts(Stored):
    def test_done_only_when_verified_partial_says_what_remains_follow_up_due(self):
        self.assertEqual(kip_contact.receipt("p1:s1", "invite sent", verified=True, now=0)["state"], "done")
        partial = kip_contact.receipt("p1:s2", "booked", verified=True, remaining=["confirm the room"], follow_up_at=100, now=0)
        self.assertEqual((partial["state"], partial["remaining"]), ("partial", ["confirm the room"]))
        self.assertEqual(kip_contact.receipt("p1:s3", "sent", verified=False, now=0)["state"], "partial")
        self.assertEqual([r["ref"] for r in kip_contact.due_follow_ups(now=99)], [])
        self.assertEqual([r["ref"] for r in kip_contact.due_follow_ups(now=100)], ["p1:s2"])
        kip_contact.followed_up("p1:s2", now=101)
        self.assertEqual(kip_contact.due_follow_ups(now=200), [])


class Plans(Stored):
    flags = {"kip_plans"}

    def test_step_persisted_before_dispatch_and_a_repeat_is_answered_from_the_record(self):
        step, fresh = kip_plans.begin("pl_1", "s", "bot-milo", "Check the venue")
        self.assertTrue(fresh)
        self.assertEqual(kip_plans.get("pl_1")["steps"]["bot-milo"]["state"], "dispatching")
        kip_plans.finish("pl_1", "bot-milo", {"outcome": "assigned", "assignment_id": "as1", "card_id": "c1", "root_id": "as1"})
        again, fresh = kip_plans.begin("pl_1", "s", "bot-milo", "Check the venue")
        self.assertFalse(fresh)
        self.assertEqual((again["assignment_id"], again["correlation_id"]), ("as1", "as1"))
        changed, fresh = kip_plans.begin("pl_1", "s", "bot-milo", "Check the venue and the date")
        self.assertEqual((fresh, changed["revision"]), (True, 2))

    def test_cancel_stops_future_steps_cancels_running_and_reports_finished(self):
        kip_plans.begin("pl_2", "s", "pending-bot", "a")
        for target, aid in (("run-bot", "r1"), ("done-bot", "d1")):
            kip_plans.begin("pl_2", "s", target, "b")
            kip_plans.finish("pl_2", target, {"outcome": "assigned", "assignment_id": aid})
        nodes = {"r1": {"id": "r1", "status": "running"}, "d1": {"id": "d1", "status": "completed", "outcome": "done"}}
        fake = SimpleNamespace(get=nodes.get, TERMINAL=frozenset({"completed", "failed", "cancelled", "escalated"}),
                               cancel=lambda aid, *a, **k: nodes[aid].update(status="cancelled"))
        with patch.dict(sys.modules, {"core.bot_assignments": fake}), patch("core.bot_assignments", fake, create=True):
            import core
            with patch.object(core, "bot_assignments", fake, create=True):
                report = kip_plans.cancel("pl_2")
        self.assertEqual(report["not_started"], ["pending-bot"])
        self.assertEqual(report["cancelled"], ["run-bot"])
        self.assertEqual(report["already_finished"][0]["target"], "done-bot")
        self.assertEqual(nodes["r1"]["status"], "cancelled")
        self.assertEqual(kip_plans.begin("pl_2", "s", "late", "c")[1], False, "a cancelled plan starts nothing")


class Jobs(Stored):
    flags = {"kip_job_correlation"}

    def test_summary_reads_the_one_job_model_by_correlation_id(self):
        kip_jobs.remember("root1", "root1", "card1", "s", "fd:route:card1")
        view = {"rows": [{"id": "root1", "parent_id": None, "state": "running", "blocked": False, "outcome": None,
                          "assignee_bot_id": "milo", "updated_at": 5},
                         {"id": "c", "parent_id": "root1", "state": "needs_input", "blocked": True}],
                "usage": {"runs": 2}}
        with patch("services.bot_team_work.work", lambda rid: view):
            got = kip_jobs.summary("root1")
        self.assertEqual((got["state"], got["step_count"], got["steps"]), ("needs_you", 2, {"running": 1, "needs_input": 1}))
        self.assertIsNone(kip_jobs.summary("someone-elses"))

    def test_root_ending_updates_kips_card_once(self):
        kip_jobs.remember("root1", "root1", "card1", "s", "fd:route:card1")
        updates = []
        view = {"rows": [{"id": "root1", "parent_id": None, "state": "completed", "outcome": "done", "blocked": False}],
                "usage": {}}
        with patch("services.bot_team_work.work", lambda rid: view), \
                patch("core.accounts.all_accounts", lambda: ["local"]), \
                patch("services.front_desk_cards.card", lambda s, k: {"fd_data": {"bot_id": "m", "bot_name": "Milo", "card_id": "card1"}}), \
                patch("services.front_desk_cards.update_card", lambda s, k, f: updates.append(f)):
            node = {"id": "root1", "root_id": "root1", "parent_id": None, "status": "completed"}
            kip_jobs.on_assignment(node)
            kip_jobs.on_assignment(node)
        self.assertEqual(len(updates), 1)
        self.assertEqual((updates[0]["fd_status"], updates[0]["fd_data"]["job"]["state"]), ("done", "done"))


    def test_the_card_waits_for_every_step_and_for_the_last_turn_with_the_results(self):
        """F69 check 01: the first bot's own part ends as soon as it has handed work on."""
        nodes = [{"id": "root1", "root_id": "root1", "parent_id": None, "status": "completed"},
                 {"id": "c", "root_id": "root1", "parent_id": "root1", "status": "running"}]
        card = {"assignment_id": "c", "requester": {"kind": "bot", "agent_id": "milo", "run_id": "r"}}
        bot, updates = {"enabled": True}, []

        def started():
            kip_jobs.remember("root1", "root1", "card1", "s", "fd:route:card1")
            updates.clear()
        view = {"rows": [{"id": n["id"], "parent_id": n["parent_id"], "state": "completed", "blocked": False} for n in nodes],
                "usage": {}}
        with patch("services.bot_team_work.work", lambda rid: view), \
                patch("core.accounts.all_accounts", lambda: ["local"]), \
                patch("core.bot_assignments.tree", lambda rid: nodes), \
                patch("core.bot_assignments.get", lambda rid: nodes[0]), \
                patch("services.task_service.task_service.list_tasks", lambda: [card]), \
                patch("services.agent_service.agent_service.get", lambda ident: bot), \
                patch("services.front_desk_cards.card", lambda s, k: {"fd_data": {}}), \
                patch("services.front_desk_cards.update_card", lambda s, k, f: updates.append(f)):
            started()
            kip_jobs.on_assignment(nodes[0])
            self.assertEqual(updates, [], "a step still runs")
            nodes[1]["status"] = "completed"
            kip_jobs.on_assignment(nodes[1])
            kip_jobs.sweep()
            self.assertEqual(updates, [], "Milo has not gone on with the results yet")
            for over in ("batch_resumed_at", "batch_dropped_at"):     # it did, or the job had no turns left for it
                started()
                card[over] = 1
                kip_jobs.sweep()
                kip_jobs.sweep()
                self.assertEqual(len(updates), 1, over)
                card.pop(over)
            started()
            bot["enabled"] = False                                    # turned off: that turn will not come
            kip_jobs.sweep()
            self.assertEqual(len(updates), 1)

    def test_a_job_with_work_still_out_is_not_done(self):
        rows = [{"parent_id": None, "state": "completed"}, {"parent_id": "r", "state": "queued", "blocked": False}]
        self.assertEqual(kip_jobs._state(rows), "working")
        rows[1].update(state="needs_input", blocked=True)
        self.assertEqual(kip_jobs._state(rows), "needs_you")
        rows[1].update(state="completed", blocked=False)
        self.assertEqual(kip_jobs._state(rows), "done")


class Routing(Stored):
    flags = {"kip_plans", "kip_job_correlation"}

    def test_route_persists_the_step_first_hands_on_once_and_stamps_the_correlation_id(self):
        from services import front_desk_routing as routing
        seen, posted = [], []

        def assign(*a, **k):
            seen.append(kip_plans.get("pl_x")["steps"]["milo"]["state"])   # written before the handoff ran
            return {"outcome": "assigned", "text": "Assigned.", "card_id": "c1", "assignment_id": "a1", "root_id": "a1"}
        ctx = SimpleNamespace(agent_id="kip", session_id="s", assignment_run_id=None, source_card_id=None)
        with patch.object(routing, "exact_bot", lambda b: {"id": "milo", "name": "Milo"}), \
                patch("services.front_desk.sync_peers", lambda: None), \
                patch("services.agent_handoff.assign_typed", assign), \
                patch.object(kip_plans, "plan_id_for", lambda ctx: "pl_x"), \
                patch("services.task_service.task_service.get_task", lambda cid: {"id": cid}), \
                patch("services.front_desk_cards.post_card", lambda sid, kind, data, key: posted.append(data)):
            first = routing.route("Milo", "Check the venue", "", "", ctx)
            again = routing.route("Milo", "Check the venue", "", "", ctx)
        self.assertEqual((first, seen), ("Assigned.", ["dispatching"]))
        self.assertTrue(again.startswith("Already handed to Milo"), again)
        self.assertEqual(posted, [{"bot_id": "milo", "bot_name": "Milo", "card_id": "c1", "assignment_id": "a1",
                                   "correlation_id": "a1"}])
        self.assertEqual(kip_jobs.known("a1")["card_key"], "fd:route:c1")

    def test_a_broken_handoff_may_be_asked_again_and_a_cancel_midway_stops_it(self):
        from services import front_desk_routing as routing
        ctx = SimpleNamespace(agent_id="kip", session_id="s", assignment_run_id=None, source_card_id=None)
        made, stopped, posted = [], [], []

        def broken(*a, **k):
            raise RuntimeError("disk full")

        def assign(*a, **k):
            made.append(1)
            if len(made) == 2:
                kip_plans.cancel("pl_y")     # the person cancels while the second step is being handed on
            return {"outcome": "assigned", "text": "Assigned.", "card_id": "c1", "assignment_id": f"a{len(made)}", "root_id": "a1"}
        with patch.object(routing, "exact_bot", lambda b: {"id": b.lower(), "name": b}), \
                patch("services.front_desk.sync_peers", lambda: None), \
                patch.object(kip_plans, "plan_id_for", lambda ctx: "pl_y"), \
                patch("services.task_service.task_service.get_task", lambda cid: {"id": cid}), \
                patch("core.bot_assignments.get", lambda aid: None), \
                patch("core.bot_assignments.cancel", lambda aid, *a, **k: stopped.append(aid)), \
                patch("services.front_desk_cards.post_card", lambda sid, kind, data, key: posted.append(data["bot_id"])):
            with patch("services.agent_handoff.assign_typed", broken), self.assertRaises(RuntimeError):
                routing.route("Milo", "Check the venue", "", "", ctx)
            with patch("services.agent_handoff.assign_typed", assign):
                self.assertEqual(routing.route("Milo", "Check the venue", "", "", ctx), "Assigned.")
                self.assertIn("cancelled", routing.route("Ada", "Book it", "", "", ctx))
                self.assertIn("cancelled", routing.route("Bo", "Pay it", "", "", ctx))
        self.assertEqual((made, stopped, posted), ([1, 1], ["a2"], ["milo"]))


class Routes(Stored):
    def client(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from core import middleware
        from routes import front_desk_watch_routes as routes
        app = FastAPI()
        app.include_router(routes.router)
        app.dependency_overrides[routes.owner] = lambda: "david"
        return TestClient(app)

    def test_off_is_404_and_on_answers(self):
        http = self.client()
        for path in ("/api/front-desk/contacts", "/api/front-desk/receipts", "/api/front-desk/plans",
                     "/api/front-desk/jobs/x"):
            self.assertEqual(http.get(path).status_code, 404, path)
        self.flags = {"kip_contact_intents", "kip_plans", "kip_job_correlation"}
        self.assertEqual(http.get("/api/front-desk/contacts").json()["live"], False)
        self.assertEqual(http.get("/api/front-desk/plans").json(), {"items": []})
        self.assertEqual(http.get("/api/front-desk/jobs/unknown").status_code, 404)
        self.assertEqual(http.post("/api/front-desk/plans/nope/cancel").status_code, 404)


if __name__ == "__main__":
    unittest.main()
