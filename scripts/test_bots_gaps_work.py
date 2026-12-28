"""2.4.0 audit gaps, Bots and Teams, the work side (rows 4, 6, 9, 10, 12, 13, 14, 15, 24, 26, 27, 28 and the routes):
the job read model's fields, shared source access at dispatch, serialized writes by artifact revision, the card state
flow and declining, partial finish, the money ceiling, review evidence and its format checks, queued access revoked at
removal, the profile card and outward switches, a routine's dry run and what a bot edit reaches. Every piece is behind
its own host feature, off by default; each group also checks that off is the 2.3 behaviour.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_bots_gaps_work.py
"""
import asyncio
import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_bots_delegation_review import Base, Brain  # sets JARVIS_DATA_DIR to its own temp folder

from core import bot_assignments, host_features, permissions, task_scheduler
from services import (agent_handoff, bot_access_revoke, bot_card_concurrency, bot_card_states, bot_cost_ceiling,
                      bot_edit_impact, bot_handoff_recovery, bot_outward, bot_profile_card, bot_review_evidence, bot_routine_dry_run,
                      bot_team_dispatch, bot_team_work)
from services.agent_service import agent_service
from services.task_service import task_service


def flags(*names):
    return patch.object(host_features, "enabled", side_effect=lambda name: name in names)


class Tmp(Base):
    def setUp(self):
        super().setUp()
        self.tmp = tempfile.TemporaryDirectory(prefix="kairos-gaps-")
        self.addCleanup(self.tmp.cleanup)

    def folder(self, name):
        path = os.path.join(self.tmp.name, name)
        os.makedirs(path, exist_ok=True)
        return path

    def assign(self, work="Do the work", run="run-g", **extra):
        return agent_handoff.assign_typed(self.boss["id"], self.peer["id"], work, self.thread, run, approved=True, **extra)


class JobReadModel(Tmp):
    """Row 4: account, team, room, goal, due time and cost ceiling on every job row."""

    def test_off_the_rows_are_as_before(self):
        card = self.delegate()
        with flags("team_work_view"):
            row = bot_team_work.work(card["assignment_id"])["rows"][0]
        self.assertNotIn("cost_ceiling_usd", row)
        self.assertNotIn("flow_state", row)

    def test_on_the_rows_carry_the_new_fields(self):
        card = self.delegate()
        node = bot_assignments.get(card["assignment_id"])
        with flags("team_work_view", "team_work_fields", "team_cost_ceiling", "card_state_flow"):
            bot_cost_ceiling.set_ceiling(node["root_id"], 5)
            bot_assignments.update(node["id"], due_at=1_900_000_000.0)
            row = bot_team_work.work(node["id"])["rows"][0]
        self.assertEqual(row["cost_ceiling_usd"], 5.0)
        self.assertEqual(row["due_at"], 1_900_000_000.0)
        self.assertEqual(row["flow_state"], "ready")
        for key in ("account", "room_id", "goal", "team"):
            self.assertIn(key, row)


class SourceAccess(Tmp):
    """Row 6: dispatch checks the folders a card is given against what the assignee may read."""

    def test_off_nothing_is_checked(self):
        with flags():
            self.assertIsNone(bot_team_dispatch.source_denial(self.peer, [os.path.join(self.tmp.name, "nope")]))

    def test_a_missing_folder_is_refused_before_admission(self):
        with flags("dispatch_source_access"):
            result = self.assign(input_folders=[os.path.join(self.tmp.name, "nope")])
        self.assertEqual(result["outcome"], "refused")
        self.assertIn("is not a folder on this computer", result["text"])
        self.assertEqual(bot_assignments.tree(bot_id=self.peer["id"]), [])

    def test_a_folder_the_grant_ceiling_forbids_is_refused(self):
        from services import bot_grants
        inside = self.folder("shared")
        with flags("dispatch_source_access"), patch.object(bot_grants, "ceiling_denial", return_value="no reading here"):
            result = self.assign(input_folders=[inside])
        self.assertEqual(result["outcome"], "refused")
        self.assertIn("not allowed to read", result["text"])

    def test_a_room_assignment_stays_inside_the_rooms_folder(self):
        from core import bot_rooms_store
        inside, outside = self.folder("room"), self.folder("other")
        with flags("dispatch_source_access"), patch.object(bot_rooms_store, "get_room", return_value={"cwd": inside}):
            self.assertIsNone(bot_team_dispatch.source_denial(self.peer, [inside], room_id="r"))
            self.assertIn("outside this room's folder", bot_team_dispatch.source_denial(self.peer, [outside], room_id="r"))

    def test_a_readable_folder_passes(self):
        with flags("dispatch_source_access"):
            self.assertEqual(self.assign(input_folders=[self.folder("ok")])["outcome"], "assigned")


class SerializedWrites(Tmp):
    """Row 9: cards that write the same artifact run one at a time; a write on an old revision is refused."""

    def test_off_a_writes_list_is_ignored(self):
        with flags():
            card = task_service.get_task(self.assign(writes=[self.folder("a")])["card_id"])
        self.assertNotIn("writes", card)

    def test_overlapping_writers_wait_and_readers_do_not(self):
        target = self.folder("doc")
        with flags("card_write_serialize"):
            one = task_service.get_task(self.assign("First", "r1", writes=[target])["card_id"])
            two = task_service.get_task(self.assign("Second", "r2", writes=[os.path.join(target, "inner")])["card_id"])
            reader = task_service.get_task(self.assign("Read only", "r3")["card_id"])
            self.assertTrue(bot_card_concurrency.startable(one))
            task_service.claim_next_card(card_id=one["id"])
            cards = task_service.list_tasks()
            self.assertFalse(bot_card_concurrency.startable(task_service.get_task(two["id"]), cards), "same artifact: waits")
            self.assertTrue(bot_card_concurrency.startable(task_service.get_task(reader["id"]), cards), "reads run beside it")

    def test_a_finish_on_a_moved_revision_is_refused_and_the_card_goes_back(self):
        target = self.folder("doc")
        with flags("card_write_serialize"):
            card = task_service.get_task(self.assign(writes=[target])["card_id"])
            claimed = task_service.claim_next_card(card_id=card["id"])
            self.assertEqual(claimed["write_base"], {os.path.normcase(os.path.realpath(target)): 0})
            bot_card_concurrency.note_write(target, "person")   # someone else changed it meanwhile
            self.assertIsNone(task_service.finish_card(card["id"], "done"))
            moved = task_service.get_task(card["id"])
            self.assertEqual(moved["status"], "ready")
            self.assertIn("changed after this card started", moved["comments"][-1]["text"])
            task_service.claim_next_card(card_id=card["id"])
            self.assertIsNotNone(task_service.finish_card(card["id"], "redone"))
            self.assertEqual(bot_card_concurrency.revision(target), 2, "the accepted finish moved it on")


class StateFlow(Tmp):
    """Row 10: proposed, ready, working, review, accepted; blocked has a reason and party; decline bumps the generation."""

    def test_the_states_follow_the_work(self):
        with flags("card_state_flow"):
            card = self.delegate()
            self.assertEqual(bot_card_states.state(self.node(card), card)["state"], "ready")
            claimed = task_service.claim_next_card(card_id=card["id"])
            bot_assignments.update(card["assignment_id"], status="running")
            self.assertEqual(bot_card_states.state(self.node(card), claimed)["state"], "working")

    def test_blocked_carries_reason_and_party(self):
        with flags("card_state_flow"):
            card = self.delegate()
            bot_assignments.update(card["assignment_id"], status="needs_input", question="Which venue?")
            out = bot_card_states.state(self.node(card), card)
            self.assertEqual(out["state"], "blocked")
            self.assertEqual(out["blocked"]["reason"], "Which venue?")
            self.assertEqual(out["blocked"]["party"], {"kind": "bot", "bot_id": self.boss["id"]})

    def test_declining_goes_back_to_ready_with_a_new_generation_and_drops_the_stale_finish(self):
        with flags("card_state_flow"):
            card = self.delegate()
            self.run_card(card)
            bot_assignments.update(card["assignment_id"], status="reviewing",
                                   review={"rounds": 0, "state": "awaiting_person"})
            out = bot_card_states.decline(card["assignment_id"], "Only change the cover.")
            self.assertEqual(out["state"], "ready")
            self.assertEqual(out["generation"], 1)
            ready = task_service.get_task(card["id"])
            self.assertEqual(ready["status"], "ready")
            self.assertIn("Only change the cover.", ready["comments"][-1]["text"])
            claimed = task_service.claim_next_card(card_id=card["id"])
            self.assertEqual(claimed["claim_generation"], 1)
            claimed["claim_generation"] = 0   # a run claimed before the decline finishes late: it changes nothing
            self.assertIsNone(task_service.finish_card(card["id"], "late"))
            claimed["claim_generation"] = 1
            self.assertIsNotNone(task_service.finish_card(card["id"], "fresh"))

    def test_only_a_result_waiting_for_review_can_be_declined_and_off_it_is_refused(self):
        card = self.delegate()
        with flags("card_state_flow"):
            with self.assertRaises(bot_card_states.Refused):
                bot_card_states.decline(card["assignment_id"], "no")
        with flags():
            with self.assertRaises(bot_card_states.Refused):
                bot_card_states.decline(card["assignment_id"], "no")


class PartialFinish(Tmp):
    """Row 12: a failed handoff finishes with what is done, and nothing is charged or re-run."""

    def test_finish_with_partial_results_names_done_and_missing_parts(self):
        third = self.make("Third")
        agent_service.update(self.peer["id"], peers=[self.boss["id"], third["id"]])
        agent_service.update(third["id"], peers=[self.peer["id"]])
        top = bot_assignments.admit({"kind": "bot", "bot_id": self.boss["id"], "run_id": "r-top", "session_id": self.thread},
                                    self.peer["id"], "Whole job", approved=True, title="Whole job")
        one = bot_assignments.admit({"kind": "bot", "bot_id": self.peer["id"], "run_id": "r-one", "session_id": self.thread},
                                    third["id"], "Part one", parent_id=top["id"], approved=True, title="Part one")
        two = bot_assignments.admit({"kind": "bot", "bot_id": self.peer["id"], "run_id": "r-two", "session_id": self.thread},
                                    third["id"], "Part two", parent_id=top["id"], approved=True, title="Part two")
        bot_assignments.settle(one["id"], "done", "Venue is the harbour hall.")
        bot_assignments.update(two["id"], status="failed", outcome="provider_error", last_error="the model timed out")
        with flags():
            with self.assertRaises(bot_handoff_recovery.Refused):
                bot_handoff_recovery.finish_partial(two["id"])
        with flags("handoff_partial_finish"):
            options = bot_handoff_recovery.options(bot_assignments.get(two["id"]))
            self.assertTrue(options["finish_partial"])
            self.assertEqual(options["completed_parts"], 1)
            out = bot_handoff_recovery.finish_partial(two["id"])
        parent = bot_assignments.get(top["id"])
        self.assertEqual((parent["status"], parent["outcome"]), ("completed", "partial"))
        self.assertIn("Done: Part one", out["partial"]["text"])
        self.assertIn("Venue is the harbour hall.", out["partial"]["text"])
        self.assertIn("Not done: Part two (the model timed out)", out["partial"]["text"])
        self.assertEqual([p["done"] for p in out["partial"]["parts"]], [True, False])

    def test_a_healthy_job_is_not_finished_early(self):
        card = self.delegate()
        with flags("handoff_partial_finish"):
            with self.assertRaises(bot_handoff_recovery.Refused):
                bot_handoff_recovery.finish_partial(card["assignment_id"])


class MoneyCeiling(Tmp):
    """Row 13: a money ceiling per job beside the token ceiling."""

    def test_off_nothing_is_refused(self):
        card = self.delegate()
        root = bot_assignments.get(card["assignment_id"])["root_id"]
        with flags():
            self.assertFalse(bot_cost_ceiling.over(root))

    def test_a_job_at_its_ceiling_takes_no_more_work_and_its_cards_wait(self):
        card = self.delegate()
        root = bot_assignments.get(card["assignment_id"])["root_id"]
        with flags("team_cost_ceiling", "dispatch_checks"):
            bot_cost_ceiling.set_ceiling(root, 1.0)
            with patch.object(bot_cost_ceiling, "spent", return_value={"cost_usd": 1.25, "unpriced_runs": 0}):
                self.assertTrue(bot_cost_ceiling.over(root))
                with self.assertRaises(bot_team_dispatch.Refused) as caught:
                    bot_team_dispatch.check(self.boss["id"], self.peer, root_id=root)
                self.assertIn("$1.25 of its $1.00 ceiling", str(caught.exception))
                self.assertFalse(task_scheduler._card_startable(task_service.get_task(card["id"]), "local"))
            with patch.object(bot_cost_ceiling, "spent", return_value={"cost_usd": 0.2, "unpriced_runs": 1}):
                self.assertFalse(bot_cost_ceiling.over(root))
                self.assertTrue(bot_cost_ceiling.view(root)["floor"], "an unpriced run makes the spend a floor")
            self.assertIsNone(bot_cost_ceiling.set_ceiling(root, None))
            self.assertIsNone(bot_cost_ceiling.ceiling(root))

    def test_a_bad_amount_is_refused(self):
        card = self.delegate()
        root = bot_assignments.get(card["assignment_id"])["root_id"]
        for bad in (0, -1, True, "5", 10 ** 9):
            with self.assertRaises(bot_cost_ceiling.Refused):
                bot_cost_ceiling.set_ceiling(root, bad)


class ReviewEvidence(Tmp):
    """Rows 14 and 15: evidence names artifact id and revision, sources and open items; format checks precede the model."""

    def test_v3_names_artifact_id_revision_sources_and_unresolved_items(self):
        card = self.delegate()
        timeline = [{"kind": "tool_started", "name": "read_file", "detail": "C:/notes/brief.md"},
                    {"kind": "tool_started", "name": "web_fetch", "detail": "https://example.com/a?token=abc123def456"}]
        task_service.get_task(card["id"])["comments"].append({"at": 1, "kind": "result", "by": "jarvis",
                                                              "text": "Venue found.\nUnresolved: parking\n- TODO: confirm date"})
        with flags("review_evidence_v3"), patch.object(bot_assignments, "_artifacts", return_value=[
                {"root": "site", "path": "index.html", "before": "a", "after": "b", "checkpoint": "c"}]):
            proof = bot_review_evidence.v3(timeline, card["id"])
        self.assertEqual(proof["evidence_version"], 3)
        ref = proof["artifact_refs"][0]
        self.assertTrue(ref["artifact_id"].startswith("art_"))
        self.assertEqual((ref["path"], ref["revision"]), ("index.html", 1))
        self.assertEqual([s["tool"] for s in proof["sources"]], ["read_file", "web_fetch"])
        self.assertEqual(len(proof["unresolved"]), 2)
        with flags():
            self.assertEqual(bot_review_evidence.v3(timeline, card["id"]), {})

    def test_the_reviewer_is_shown_the_new_parts(self):
        card = self.delegate()
        node = self.node(card)
        bot_assignments.update(node["id"], evidence={"artifact_refs": [{"artifact_id": "art_1", "path": "a.md", "revision": 2}],
                                                     "unresolved": ["Unresolved: parking"],
                                                     "sources": [{"tool": "read_file", "target": "x"}]})
        text = agent_handoff.review_prompt(self.node(card), task_service.get_task(card["id"]))
        for needle in ("art_1", "Unresolved: parking", "read_file"):
            self.assertIn(needle, text)

    def finished(self, name, content):
        card = self.delegate(done_when="A plan.json file with the plan")
        path = os.path.join(self.tmp.name, name)
        Path(path).write_text(content, encoding="utf-8")
        self.run_card(card)
        bot_assignments.update(self.node(card)["id"], result="Plan written.",
                               evidence={"artifact_refs": [{"path": path, "revision": 1}]})
        return self.node(card), task_service.get_task(card["id"])

    def test_format_and_emptiness_are_checked_before_a_model_is_asked(self):
        node, card = self.finished("plan.json", "{not json")
        with flags("review_format_checks"):
            self.assertIn("is not valid JSON", agent_handoff._review_precheck(node, card))
        with flags():
            self.assertEqual(agent_handoff._review_precheck(node, card), "")

    def test_an_empty_file_is_named(self):
        node, card = self.finished("empty.json", "")
        with flags("review_format_checks"):
            self.assertIn("is empty", agent_handoff._review_precheck(node, card))

    def test_a_good_file_passes(self):
        node, card = self.finished("ok.json", "{\"a\": 1}")
        with flags("review_format_checks"):
            self.assertEqual(agent_handoff._review_precheck(node, card), "")

    def test_the_wrong_kind_of_file_is_named(self):
        node, card = self.finished("notes.txt", "hello")
        with flags("review_format_checks"):
            self.assertIn("asked for .json", agent_handoff._review_precheck(node, card))


class RemovalAndBulk(Tmp):
    """Row 24: removal revokes queued access at once; pending cards are rechecked; Undo shows what it restores."""

    def room_card(self):
        card = self.delegate()
        node = self.node(card)
        requester = dict(node["requester"], room_id="room-x")
        with bot_assignments._db() as db:
            payload = dict(bot_assignments._get(db, node["id"]), requester=requester)
            bot_assignments._put(db, payload, "changed", time.time())
        task_service.get_task(card["id"])["requester"] = requester
        return card

    def test_removal_stops_queued_work_and_blocks_its_card(self):
        card = self.room_card()
        with flags():
            self.assertEqual(bot_access_revoke.on_removed("room-x", self.peer["id"])["cancelled"], [])
        with flags("removal_revokes_queued"):
            out = bot_access_revoke.on_removed("room-x", self.peer["id"])
        self.assertEqual(out["cancelled"], [card["assignment_id"]])
        self.assertEqual(self.node(card)["status"], "cancelled")
        self.assertEqual(task_service.get_task(card["id"])["status"], "blocked")
        self.assertEqual(task_service.get_task(card["id"])["blocker"]["kind"], "access_revoked")

    def test_an_in_flight_call_of_a_removed_bot_is_refused_at_the_gate(self):
        card = self.room_card()
        from core import bot_rooms_store
        with flags("removal_revokes_queued"), patch.object(bot_rooms_store, "member", return_value=None):
            reason = bot_access_revoke.denial(self.peer["id"], task_service.get_task(card["id"]))
            self.assertIn("no longer in the room", reason)
            token = agent_service._current.set({"agent_id": self.peer["id"], "card_id": card["id"]})
            try:
                ctx = SimpleNamespace(agent_id=self.peer["id"], permission_surface=f"agent:{self.peer['id']}", is_admin=False,
                                      turn_taint=None, invocation_id=None)
                decision = asyncio.run(permissions.gate_bot_call(ctx, "read_file", {"path": "x"}))
            finally:
                agent_service._current.reset(token)
        self.assertEqual(decision.behavior, "deny")
        with flags(), patch.object(bot_rooms_store, "member", return_value=None):
            self.assertIsNone(bot_access_revoke.denial(self.peer["id"], task_service.get_task(card["id"])))

    def test_pending_cards_are_checked_again_after_a_bulk_change(self):
        card = self.delegate()
        from services import bot_grants
        with flags("removal_revokes_queued", "dispatch_checks"), patch.object(
                bot_grants, "ceiling_denial",
                side_effect=lambda bot, tool, args, *a, **k: "no" if tool == "send_email" else None):
            task_service.get_task(card["id"])["needs_tools"] = ["send_email"]
            out = bot_access_revoke.recheck_pending([self.peer["id"]])
        self.assertEqual(out[0]["card_id"], card["id"])
        self.assertEqual(task_service.get_task(card["id"])["status"], "blocked")
        self.assertIn("Checked again", task_service.get_task(card["id"])["comments"][-1]["text"])

    def test_undo_names_the_scopes_it_restores(self):
        change = {"id": "c1", "state": "applied", "ops": [
            {"bot_id": self.peer["id"], "after_revision": agent_service.get(self.peer["id"]).get("revision", 0),
             "before": {"role": "x", "model_override": None}},
            {"bot_id": self.boss["id"], "after_revision": 999, "before": {"name": "y"}}]}
        out = bot_access_revoke.undo_scopes(change)
        self.assertEqual(out["restores"][0]["scopes"], ["model_override", "role"])
        self.assertEqual(out["cannot_restore"][0]["bot_id"], self.boss["id"])
        self.assertFalse(out["can_undo"])


class ProfileAndSwitches(Tmp):
    """Row 26: last verified result, spend and outward switches."""

    def test_the_card_reads_last_verified_spend_and_switches(self):
        card = self.delegate()
        self.run_card(card)
        node = self.node(card)
        bot_assignments.update(node["id"], review={**node["review"], "state": "accepted"})
        bot_assignments.settle(node["id"], "done", "All three topics, sourced.")
        with flags("bot_profile_v2"):
            out = bot_profile_card.card(self.peer["id"])
        self.assertEqual(out["last_verified"]["assignment_id"], node["id"])
        self.assertEqual(out["last_verified"]["verified_by"], "reviewer")
        self.assertIn("All three topics", out["last_verified"]["excerpt"])
        self.assertEqual(set(out["outward"]), {"post", "spend", "delete"})
        self.assertIn("note", out["spend_this_month"])
        with flags():
            with self.assertRaises(ValueError):
                bot_profile_card.card(self.peer["id"])

    def test_the_one_gate_refuses_a_call_in_a_switched_off_group(self):
        ctx = SimpleNamespace(agent_id=self.peer["id"], permission_surface=f"agent:{self.peer['id']}", is_admin=False,
                              turn_taint=None, invocation_id=None)
        # Which calls a switch holds, and how switches start: scripts/test_bot_outward.py.
        with flags("bot_outward_switches"):
            bot_outward.write(self.peer["id"], {"spend": False})
            decision = asyncio.run(permissions.gate_bot_call(ctx, "pay_invoice", {"amount": 1}))
        self.assertEqual(decision.behavior, "deny")
        self.assertIn("Spend money is off", decision.reason)


class RoutineDryRun(Tmp):
    """Row 27: a routine is tried with sample inputs before its schedule is on."""

    def routine(self):
        from services import bot_routines
        made = bot_routines.create_for_owner("local", self.peer["id"], {
            "name": "Daily brief", "instructions": "Summarise {topic} for {audience}.", "enabled": False,
            "schedule": {"kind": "daily", "time": "08:00"}})
        return task_service.get_task(made["id"])

    def test_a_dry_run_fills_the_prompt_and_calls_no_model(self):
        task = self.routine()
        with flags("routine_dry_run"):
            out = bot_routine_dry_run.dry_run(task, {"topic": "the launch", "audience": "the team"})
            missing = bot_routine_dry_run.dry_run(task, {"topic": "x"})
        self.assertEqual(out["prompt"], "Summarise the launch for the team.")
        self.assertFalse(out["model_called"])
        self.assertEqual(out["slots"], ["topic", "audience"])
        self.assertFalse(missing["ok"])
        self.assertIn("audience", json.dumps(missing["problems"]))

    def test_turning_the_schedule_on_needs_a_clean_dry_run_of_the_current_revision(self):
        from services import bot_routines
        task = self.routine()
        with flags("routine_dry_run"):
            with self.assertRaises(bot_routines.RoutineError) as caught:
                bot_routines._check_once_enable({"enabled": True}, task)
            self.assertEqual(caught.exception.code, "dry_run_required")
            bot_routine_dry_run.dry_run(task, {"topic": "a", "audience": "b"})
            bot_routines._check_once_enable({"enabled": True}, task)   # now allowed
            bot_routines._apply(task, {"prompt": "Different {topic}"})   # an edit makes the dry run stale
            with self.assertRaises(bot_routines.RoutineError):
                bot_routines._check_once_enable({"enabled": True}, task)
        with flags():
            bot_routines._check_once_enable({"enabled": True}, task)

    def test_pausing_and_turning_on_again_needs_no_second_try(self):
        from services import bot_routines
        task = self.routine()
        with flags("routine_dry_run"):
            bot_routine_dry_run.dry_run(task, {"topic": "a", "audience": "b"})
            for change in ({"enabled": True}, {"enabled": False}):
                bot_routines._apply(task, change)
            bot_routines._check_once_enable({"enabled": True}, task)

    def test_a_routine_with_nothing_to_fill_in_turns_on_from_anywhere(self):
        from services import bot_routines
        task = self.routine()
        bot_routines._apply(task, {"prompt": "Tidy my notes."})
        with flags("routine_dry_run"):
            bot_routines._check_once_enable({"enabled": True}, task)


class EditImpact(Tmp):
    """Row 28: editing a bot shows the jobs it affects."""

    def test_the_change_lists_the_jobs_routines_and_rooms_it_reaches(self):
        self.delegate()
        with flags("bot_edit_impact"):
            out = bot_edit_impact.impact(self.peer["id"], {"model_override": "other-model", "name": self.peer["name"]})
            nothing = bot_edit_impact.impact(self.peer["id"], {})
            sends = bot_edit_impact.impact(self.peer["id"], {"outbound": {"policy": "allow", "daily_cap": 25}})
        self.assertEqual(([d["field"] for d in sends["changes"]], sends["needs_care"]), (["outbound"], True), "sending without asking reaches running work")
        self.assertEqual([d["field"] for d in out["changes"]], ["model_override"], "an unchanged field is not listed")
        self.assertEqual(len(out["jobs"]), 1)
        self.assertTrue(out["needs_care"])
        self.assertFalse(out["affects_nothing"])
        self.assertEqual(nothing["changes"], [])
        with self.assertRaises(KeyError):
            bot_edit_impact.impact("no-such-bot", {})


class Routes(Tmp):
    ON = ("card_state_flow", "handoff_partial_finish", "team_cost_ceiling", "team_work_fields", "bot_profile_v2",
          "bot_outward_switches", "bot_edit_impact", "routine_dry_run", "bots_archived_counts", "removal_revokes_queued",
          "bot_voice_preview", "typed_unavailable")

    def client(self, user="david"):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from core.middleware import require_user
        from routes import bot_gaps_routes
        app = FastAPI()
        app.include_router(bot_gaps_routes.router)
        app.dependency_overrides[require_user] = lambda: user
        return TestClient(app)

    def test_every_route_is_a_404_while_off(self):
        card = self.delegate()
        web = self.client()
        aid = card["assignment_id"]
        with flags():
            self.assertEqual(web.post(f"/api/bot-assignments/{aid}/decline", json={"feedback": "x"}).status_code, 404)
            self.assertEqual(web.get(f"/api/bot-assignments/{aid}/recovery").status_code, 404)
            self.assertEqual(web.get(f"/api/bot-assignments/{aid}/cost-ceiling").status_code, 404)
            self.assertEqual(web.get(f"/api/agents/{self.peer['id']}/profile-card").status_code, 404)
            self.assertEqual(web.put(f"/api/agents/{self.peer['id']}/outward-switches", json={"post": True}).status_code, 404)
            self.assertEqual(web.get(f"/api/agents/{self.peer['id']}/outward-switches").status_code, 404)
            self.assertEqual(web.post(f"/api/agents/{self.peer['id']}/edit-impact", json={"changes": {}}).status_code, 404)
            self.assertEqual(web.get("/api/agents/archived-counts").status_code, 404)
            self.assertEqual(web.post("/api/bot-voice/preview", json={"voice": "x"}).status_code, 404)

    def test_the_routes_work_for_the_owner_and_hide_the_job_from_others(self):
        card = self.delegate()
        aid = card["assignment_id"]
        web = self.client()
        with flags(*self.ON):
            self.assertEqual(web.get(f"/api/bot-assignments/{aid}/state").json()["state"], "ready")
            self.assertEqual(web.put(f"/api/bot-assignments/{aid}/cost-ceiling", json={"usd": 2.5}).json()["ceiling_usd"], 2.5)
            self.assertEqual(web.get(f"/api/bot-assignments/{aid}/cost-ceiling").json()["ceiling_usd"], 2.5)
            self.assertEqual(web.put(f"/api/bot-assignments/{aid}/due", json={"due_at": 1900000000}).json()["due_at"], 1900000000)
            self.assertEqual(web.post(f"/api/bot-assignments/{aid}/decline", json={"feedback": "x"}).status_code, 409)
            self.assertEqual(web.get(f"/api/bot-assignments/{aid}/recovery").json()["finish_partial"], False)
            self.assertEqual(web.get(f"/api/agents/{self.peer['id']}/profile-card").status_code, 200)
            self.assertEqual(web.put(f"/api/agents/{self.peer['id']}/outward-switches",
                                     json={"spend": True}).json()["switches"]["spend"], True)
            # The Access page (static/js/botsPageAccess.js) and the profile read answer from the one stored value.
            web.put(f"/api/agents/{self.peer['id']}/outward-switches", json={"post": False})
            seen = web.get(f"/api/agents/{self.peer['id']}/outward-switches").json()
            self.assertEqual(seen, {"switches": {"post": False, "spend": True, "delete": True}, "chosen": ["post", "spend"]})
            card = web.get(f"/api/agents/{self.peer['id']}/profile-card").json()
            self.assertEqual({key: row["on"] for key, row in card["outward"].items()}, seen["switches"])
            self.assertEqual(web.post(f"/api/agents/{self.peer['id']}/edit-impact",
                                      json={"changes": {"role": "Z"}}).status_code, 200)
            from core.session_manager import session_manager
            from core import session_manager_store as store
            session = session_manager.get_session(self.thread)
            session["owner_user"] = "amy"
            store.save_session(session)
            self.assertEqual(self.client("bea").get(f"/api/bot-assignments/{aid}/state").status_code, 404)

    def test_the_profile_card_names_the_voice_the_bot_speaks_with(self):
        web = self.client()
        path = f"/api/agents/{self.peer['id']}/profile-card"
        with flags(*self.ON):
            self.assertEqual(web.get(path).json()["voice"], {"id": None}, "none chosen: it speaks with the default voice")
            agent_service.update(self.peer["id"], voice_id="af_heart")
            self.assertEqual(web.get(path).json()["voice"], {"id": "af_heart"})
            agent_service._agents[self.peer["id"]].pop("voice_id")      # a bot saved before bots had a voice
            self.assertEqual(web.get(path).json()["voice"], {"id": None})

    def test_hear_it_plays_the_voice_the_bot_speaks_with(self):
        import io
        import wave
        from core import call_voices
        said = []

        async def catalog():
            return {"voices": [{"id": "eve"}, {"id": "af_heart"}, {"id": "EXAVITQu4vr4xnSDxMaL" * 4}], "models": ["m"]}

        async def pcm(text, model, voice, **kw):
            said.append(voice)
            yield {"sample_rate": 24000}
            yield {"audio": b"\1\0" * 2400}
        web = self.client()
        with flags(*self.ON), patch.object(call_voices, "configuration", lambda: {"url": "pocket://local", "protocol": "pocket"}), \
                patch.object(call_voices, "catalog", catalog), patch.object(call_voices, "pcm", pcm):
            for asked, heard in (("af_heart", "af_heart"), (None, "eve"), ("gone", "eve"), ("EXAVITQu4vr4xnSDxMaL" * 4,) * 2):
                out = web.post("/api/bot-voice/preview", json={"voice": asked})
                self.assertEqual((out.status_code, out.headers["content-type"]), (200, "audio/wav"), asked)
                self.assertEqual(said[-1], heard)
                with wave.open(io.BytesIO(out.content)) as sound:
                    self.assertEqual((sound.getframerate(), sound.getnframes()), (24000, 2400))

            with patch.object(call_voices, "configuration", lambda: {"url": call_voices.ELEVENLABS_URL, "protocol": "elevenlabs"}):
                before, out = len(said), web.post("/api/bot-voice/preview", json={"voice": None})
            self.assertEqual((out.status_code, len(said)), (424, before), "a sample never costs money")
            self.assertIn("ElevenLabs", out.json()["unavailable"]["reason"])

            async def broken(text, model, voice, **kw):
                raise ValueError("no")
                yield
            with patch.object(call_voices, "pcm", broken):
                out = web.post("/api/bot-voice/preview", json={"voice": "eve"})
            self.assertEqual((out.status_code, out.json()["unavailable"]["capability"]), (424, "voice_preview"))

    def test_voice_preview_with_no_local_voice_is_a_typed_unavailable_answer(self):
        from core import kokoro_voice
        web = self.client()
        with flags(*self.ON), patch.object(kokoro_voice, "ready", return_value=(False, "No local voice here.")):
            out = web.post("/api/bot-voice/preview", json={"voice": "x"})
        self.assertEqual(out.status_code, 424)
        self.assertEqual(out.json()["unavailable"]["capability"], "voice_preview")
        self.assertEqual(out.json()["unavailable"]["owner"], "voice")
        with flags("bot_voice_preview"), patch.object(kokoro_voice, "ready", return_value=(False, "No local voice here.")):
            self.assertEqual(web.post("/api/bot-voice/preview", json={"voice": "x"}).status_code, 404,
                             "typed result off: as before")


if __name__ == "__main__":
    unittest.main()
