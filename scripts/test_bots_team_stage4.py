"""2.4.0 stage 4, the rest of Bots §§1 to 4 and Token §5: dispatch checks, card input scope, checked review verdicts,
reconciling a lost card run, and input reservations against a job's ceiling. Every piece is behind its own host
feature, off by default; each group also checks that off is the 2.3 behaviour.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_bots_team_stage4.py
"""
import asyncio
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

from core import bot_assignments, host_features, permissions, runs, task_scheduler
from services import agent_handoff, bot_team_dispatch
from services.agent_service import agent_service
from services.task_service import task_service


def flags(*names):
    return patch.object(host_features, "enabled", side_effect=lambda name: name in names)


class DispatchChecks(Base):
    def assign(self, **extra):
        return agent_handoff.assign_typed(self.boss["id"], self.peer["id"], "Do the work", self.thread, "run-d",
                                          approved=True, **extra)

    def test_off_a_tool_list_is_ignored_as_before(self):
        with flags():
            self.assertEqual(self.assign(needs_tools=["no_such_tool"])["outcome"], "assigned")

    def test_a_tool_that_does_not_exist_is_refused_before_anything_is_admitted(self):
        with flags("dispatch_checks"):
            result = self.assign(needs_tools=["no_such_tool"])
        self.assertEqual(result["outcome"], "refused")
        self.assertIn("no_such_tool", result["text"])
        self.assertEqual(bot_assignments.tree(bot_id=self.peer["id"]), [], "nothing admitted")

    def test_a_tool_outside_the_assignees_ceiling_is_named(self):
        from services import bot_grants
        with flags("dispatch_checks"), patch.object(bot_grants, "ceiling_denial",
                                                     side_effect=lambda bot, tool, args: "no" if tool == "send_email" else None):
            result = self.assign(needs_tools=["send_email", "list_peers"])
        self.assertEqual(result["outcome"], "refused")
        self.assertIn("not allowed to use send_email", result["text"])
        self.assertNotIn("list_peers", result["text"])

    def test_a_room_assignment_needs_a_member(self):
        from core import bot_rooms_store
        with flags("dispatch_checks"), patch.object(bot_rooms_store, "member", return_value=None):
            with self.assertRaises(bot_team_dispatch.Refused) as caught:
                bot_team_dispatch.check(self.boss["id"], self.peer, room_id="room-1")
        self.assertIn("not a member of this room", str(caught.exception))

    def test_a_job_with_no_input_left_takes_no_more_work(self):
        with flags("dispatch_checks"), patch.object(bot_assignments, "ceiling_left", return_value=0):
            with self.assertRaises(bot_team_dispatch.Refused):
                bot_team_dispatch.check(self.boss["id"], self.peer, root_id="root")

    def cycle(self):
        first = bot_assignments.admit({"kind": "bot", "bot_id": self.boss["id"], "run_id": "r1", "session_id": self.thread},
                                      self.peer["id"], "Part one", approved=True)
        with self.assertRaises(bot_assignments.Refused) as caught:
            bot_assignments.admit({"kind": "bot", "bot_id": self.peer["id"], "run_id": "r2", "session_id": self.thread},
                                  self.boss["id"], "Back to you", parent_id=first["id"], approved=True)
        return str(caught.exception)

    def test_a_cycle_names_its_edges(self):
        with flags("dispatch_checks"):
            self.assertEqual(self.cycle(), "This would create a bot delegation cycle: Boss -> Peer -> Boss.")

    def test_off_a_cycle_reads_as_before(self):
        with flags():
            self.assertEqual(self.cycle(), "This would create a bot delegation cycle.")


class InputScope(Base):
    def setUp(self):
        super().setUp()
        self.tmp = tempfile.TemporaryDirectory(prefix="kairos-scope-")
        self.addCleanup(self.tmp.cleanup)
        self.inside = os.path.join(self.tmp.name, "inside")
        self.outside = os.path.join(self.tmp.name, "outside")
        os.makedirs(self.inside)
        os.makedirs(self.outside)

    def scoped_card(self, folders):
        with flags("card_input_scope"):
            result = agent_handoff.assign_typed(self.boss["id"], self.peer["id"], "Read the notes", self.thread, "run-s",
                                                approved=True, input_folders=folders)
        self.assertEqual(result["outcome"], "assigned", result["text"])
        return task_service.get_task(result["card_id"])

    def test_the_card_reads_and_writes_inside_its_folders_only(self):
        card = self.scoped_card([self.inside])
        self.assertEqual(card["input_scope"]["folders"], [os.path.realpath(self.inside)])
        with flags("card_input_scope"):
            deny = lambda tool, args: bot_team_dispatch.scope_denial(self.peer["id"], tool, args, card=card)
            self.assertIsNone(deny("read_file", {"path": os.path.join(self.inside, "a.md")}))
            self.assertIsNone(deny("web_search", {"query": "anything"}), "tools without a path are not touched")
            self.assertIn("outside", deny("read_file", {"path": os.path.join(self.outside, "a.md")}))
            self.assertIn("outside", deny("read_file", {"path": os.path.join(self.inside, "..", "outside", "a.md")}))
            self.assertIn("full path", deny("write_file", {"path": "notes/a.md"}))
            self.assertIn("working folder", deny("run_shell", {"command": "cat /etc/hosts"}))
            self.assertIsNone(deny("run_shell", {"command": "ls", "cwd": self.inside}))
            self.assertIn("outside", deny("read_files", {"paths": [os.path.join(self.inside, "a"), os.path.join(self.outside, "b")]}))
            self.assertIsNone(bot_team_dispatch.scope_denial(self.boss["id"], "read_file",
                                                             {"path": os.path.join(self.outside, "a")}, card=card),
                              "the scope binds the card's own bot only")
        with flags():
            self.assertIsNone(bot_team_dispatch.scope_denial(self.peer["id"], "read_file",
                                                             {"path": os.path.join(self.outside, "a")}, card=card))

    def test_the_one_permission_gate_refuses_a_read_outside_the_scope(self):
        card = self.scoped_card([self.inside])
        ctx = SimpleNamespace(agent_id=self.peer["id"], permission_surface=f"agent:{self.peer['id']}", is_admin=False,
                              turn_taint=None, invocation_id=None)
        token = agent_service._current.set({"agent_id": self.peer["id"], "card_id": card["id"]})
        try:
            with flags("card_input_scope"):
                decision = asyncio.run(permissions.gate_bot_call(ctx, "read_file", {"path": os.path.join(self.outside, "x")}))
            self.assertEqual(decision.behavior, "deny")
            with flags():
                decision = asyncio.run(permissions.gate_bot_call(ctx, "read_file", {"path": os.path.join(self.outside, "x")}))
            self.assertEqual(decision.behavior, "allow", "off: a read passes as before")
        finally:
            agent_service._current.reset(token)

    def test_a_scope_only_narrows_down_the_chain(self):
        parent = {"input_scope": {"folders": [self.inside]}}
        with flags("card_input_scope"):
            with self.assertRaises(bot_team_dispatch.Refused):
                bot_team_dispatch.scope_for([self.outside], parent_card=parent)
            self.assertEqual(bot_team_dispatch.scope_for(None, parent_card=parent)["folders"], [self.inside],
                             "a teammate's teammate inherits the scope")
            with self.assertRaises(bot_team_dispatch.Refused):
                bot_team_dispatch.scope_for(["relative/folder"])
            with self.assertRaises(bot_team_dispatch.Refused):
                bot_team_dispatch.scope_for([os.path.join(self.tmp.name, "missing")])

    def test_off_folders_are_ignored_and_the_card_has_no_scope(self):
        with flags():
            result = agent_handoff.assign_typed(self.boss["id"], self.peer["id"], "Read", self.thread, "run-o",
                                                approved=True, input_folders=["not even a path"])
        self.assertEqual(result["outcome"], "assigned")
        self.assertNotIn("input_scope", task_service.get_task(result["card_id"]))


class CheckedVerdicts(Base):
    ON = ("review_verdict_checks",)

    def reviewed(self, *replies, before=None):
        with flags(*self.ON):
            card = self.delegate()
            self.run_card(card)
            if before:
                before(card)
            self.review_with(*replies)
        return card, self.node(card)

    def test_a_decision_that_names_its_card_and_round_lands(self):
        with flags(*self.ON):
            card = self.delegate()
            self.run_card(card)
            self.review_with(f"REVIEW: ACCEPT\nFOR: {card['id']} ROUND 1\nAll good.")
        node = self.node(card)
        self.assertEqual((node["status"], node["outcome"]), ("completed", "done"))
        self.assertIn(f"FOR: {card['id']} ROUND 1", self.prompts[0][0], "the reviewer is told the line to write")

    def test_a_decision_without_its_card_line_is_held(self):
        _, node = self.reviewed("REVIEW: ACCEPT\nLooks fine.")
        self.assertEqual(node["status"], "reviewing")
        self.assertEqual(node["review"]["failures"], 1)

    def test_a_decision_for_another_round_is_held(self):
        with flags(*self.ON):
            card = self.delegate()
            self.run_card(card)
            self.review_with(f"REVIEW: ACCEPT\nFOR: {card['id']} ROUND 2")
        self.assertEqual(self.node(card)["status"], "reviewing")
        with flags(*self.ON):
            self.review_with(f"REVIEW: ACCEPT\nFOR: other-card ROUND 1")
        self.assertEqual(self.node(card)["review"]["failures"], 2)

    def test_revise_without_a_reason_is_held(self):
        with flags(*self.ON):
            card = self.delegate()
            self.run_card(card)
            self.review_with(f"REVIEW: REVISE\nFOR: {card['id']} ROUND 1")
        self.assertEqual(self.node(card)["status"], "reviewing")
        self.assertEqual(task_service.get_task(card["id"])["status"], "review", "the card did not go back")

    def test_another_bots_accept_of_outside_actions_goes_to_the_person(self):
        with flags(*self.ON):
            card = self.delegate()
            self.run_card(card)
            node = self.node(card)
            bot_assignments.update(node["id"], evidence={**(node.get("evidence") or {}),
                                                        "outward_actions": [{"tool": "send_email", "detail": "x"}]})
            self.review_with(f"REVIEW: ACCEPT\nFOR: {card['id']} ROUND 1\nSent.")
        self.assertEqual(self.node(card)["status"], "escalated")

    def test_no_result_is_held_for_the_person_without_a_model_turn(self):
        with flags(*self.ON):
            card = self.delegate()
            self.run_card(card)
            bot_assignments.update(self.node(card)["id"], result="")
            self.review_with()
        self.assertEqual(self.prompts, [], "no review turn was spent")
        self.assertEqual(self.node(card)["status"], "escalated")

    def test_off_the_first_line_alone_decides_as_before(self):
        with flags():
            card = self.delegate()
            self.run_card(card)
            self.review_with("REVIEW: ACCEPT\nfine")
        self.assertEqual(self.node(card)["status"], "completed")
        self.assertNotIn("FOR:", self.prompts[0][0])


class LostRunReconcile(Base):
    @staticmethod
    def did(card, proof):
        """The run's own record holds the steps the proof names: the judgement is made on them, not on the proof."""
        context, tally = runs.RunContext("card", task_id=card["id"], agent_id=card["agent_id"], run_id="run-" + card["id"]), runs.Tally()
        for n, step in enumerate(proof.get("outward_actions") or []):
            tally.add(runs.tool_started(f"c{n}", step["tool"], {}))
        runs.record(context, tally, "failed")
        card["run_id"] = context.run_id

    def lost(self, proof, *flag_names):
        card = task_service.create_task("Write", "write it", "card", status="ready", agent_id=self.peer["id"])
        claimed = task_service.claim_next_card(card_id=card["id"])
        self.did(claimed, proof)
        with flags(*flag_names), patch.object(bot_assignments, "evidence", return_value=proof):
            task_service.reclaim_stale_cards(now=time.time() + 10 ** 6)
        return task_service.get_task(card["id"])

    def test_actions_outside_kairos_block_the_card_for_the_person(self):
        card = self.lost({"outward_actions": [{"tool": "send_email", "detail": "to x"}], "files_changed": []},
                         "card_heartbeat_reconcile")
        self.assertEqual(card["status"], "blocked", "a retry could send it twice")
        self.assertEqual((card["blocker"]["party"], card["blocker"]["actions"]), ("person", ["send email"]))
        task_service.set_card_status(card["id"], "ready")
        self.assertNotIn("blocker", task_service.get_task(card["id"]), "the person moved it on")

    def test_changed_files_are_named_to_the_retry(self):
        card = self.lost({"outward_actions": [], "files_changed": ["notes/plan.md"]}, "card_heartbeat_reconcile")
        self.assertEqual(card["status"], "ready")
        prompt = task_service.card_prompt(card)
        self.assertTrue(prompt.startswith("Restart note:"))
        self.assertIn("notes/plan.md", prompt)

    def test_off_a_lost_run_is_retried_as_before(self):
        card = self.lost({"outward_actions": [{"tool": "send_email"}], "files_changed": ["a"]})
        self.assertEqual(card["status"], "ready")
        self.assertNotIn("blocker", card)
        self.assertNotIn("restart_note", card)

    def test_a_delegated_card_blocked_this_way_ends_its_assignment_as_interrupted(self):
        card = self.delegate()
        claimed = task_service.claim_next_card(card_id=card["id"])
        proof = {"outward_actions": [{"tool": "post_to_room"}]}
        self.did(claimed, proof)
        with flags("card_heartbeat_reconcile"), patch.object(bot_assignments, "evidence", return_value=proof):
            task_service.reclaim_stale_cards(now=time.time() + 10 ** 6)
        self.assertEqual(self.node(card)["outcome"], "interrupted")


class Reservations(Base):
    ON = ("team_token_reservations",)

    def job(self):
        card = self.delegate()
        return card, self.node(card)

    def test_off_nothing_is_reserved_or_paused(self):
        card, node = self.job()
        with flags():
            self.assertIsNone(bot_assignments.reserve(node["id"], 10 ** 9))
            self.assertFalse(bot_team_dispatch.would_pause(card))

    def test_a_start_reserves_within_the_ceiling_and_pauses_past_it(self):
        _, node = self.job()
        with flags(*self.ON), patch.object(bot_assignments, "_observed", return_value=1000):
            self.assertIsNone(bot_assignments.reserve(node["id"], 500), "no ceiling: observe only")
            bot_assignments.set_ceiling(node["root_id"], 5000)
            first = bot_assignments.reserve(node["id"], 3000)
            self.assertTrue(first)
            with self.assertRaises(bot_assignments.Paused):
                bot_assignments.reserve(node["id"], 1500)   # 1000 used + 3000 held + 1500 > 5000
            view = bot_assignments.budget_view(node["root_id"])
            self.assertEqual((view["reserved"], view["left"], view["estimate"]), (3000, 1000, True))
            bot_assignments.release(first, 2800)
            self.assertTrue(bot_assignments.reserve(node["id"], 1500), "a released hold gives its room back")
            self.assertFalse(bot_assignments.release(first, 1), "release is idempotent")

    def test_a_hold_from_a_lost_process_expires(self):
        _, node = self.job()
        with flags(*self.ON), patch.object(bot_assignments, "_observed", return_value=0):
            bot_assignments.set_ceiling(node["root_id"], 1000)
            bot_assignments.reserve(node["id"], 900, now=time.time() - 2 * bot_assignments.RESERVATION_SECONDS)
            self.assertTrue(bot_assignments.reserve(node["id"], 900))

    def test_one_override_lets_one_step_through_and_a_second_device_cannot_approve_it_again(self):
        _, node = self.job()
        with flags(*self.ON), patch.object(bot_assignments, "_observed", return_value=0):
            bot_assignments.set_ceiling(node["root_id"], 100)
            with self.assertRaises(bot_assignments.Refused):
                bot_assignments.approve_override(node["id"], revision=3)   # a round the person never saw
            bot_assignments.approve_override(node["id"], revision=0)
            with self.assertRaises(bot_assignments.Refused):
                bot_assignments.approve_override(node["id"], revision=0)
            self.assertTrue(bot_assignments.reserve(node["id"], 500))
            with self.assertRaises(bot_assignments.Paused):
                bot_assignments.reserve(node["id"], 500)   # single use

    def test_a_paused_card_is_not_claimed_and_says_so_once(self):
        card, node = self.job()
        with flags(*self.ON), patch.object(bot_assignments, "_observed", return_value=0):
            bot_assignments.set_ceiling(node["root_id"], 10)
            self.assertTrue(bot_team_dispatch.would_pause(card))
            self.assertFalse(task_scheduler._card_startable(card, "local"))
            asyncio.run(task_scheduler.start_run(task_service.get_task(card["id"]), "schedule"))
            asyncio.run(task_scheduler.start_run(task_service.get_task(card["id"]), "schedule"))
        self.assertEqual(Brain.total, 0, "no model call")
        self.assertEqual(task_service.get_task(card["id"])["status"], "ready")
        self.assertIn("input ceiling", self.node(card)["paused"]["reason"])
        changes = [e for e in bot_assignments.events(node["id"]) if (e["detail"].get("paused") or {})]
        self.assertEqual(len({str(e["detail"]["paused"]) for e in changes}), 1)

    def test_a_run_releases_its_hold_with_what_it_used(self):
        card, node = self.job()
        with flags(*self.ON), patch.object(bot_assignments, "_observed", return_value=0):
            bot_assignments.set_ceiling(node["root_id"], 10 ** 6)
            with patch.object(agent_handoff, "schedule_review"):
                asyncio.run(task_scheduler.start_run(task_service.get_task(card["id"]), "schedule"))
            rows = bot_assignments.reservations(node["root_id"])
        self.assertEqual(Brain.total, 1)
        self.assertEqual([r["state"] for r in rows], ["released"])

    def client(self, user):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from core.middleware import require_user
        from routes import bot_peer_routes
        app = FastAPI()
        app.include_router(bot_peer_routes.router)
        app.dependency_overrides[require_user] = lambda: user
        return TestClient(app)

    def test_the_routes_are_owner_only_and_off_by_default(self):
        _, node = self.job()
        web = self.client("david")
        with flags():
            self.assertEqual(web.get(f"/api/bot-assignments/{node['id']}/budget").status_code, 404)
        with flags(*self.ON), patch.object(bot_assignments, "_observed", return_value=0):
            self.assertEqual(web.put(f"/api/bot-assignments/{node['id']}/ceiling", json={"input_tokens": 50}).json()["ceiling"], 50)
            self.assertEqual(web.get(f"/api/bot-assignments/{node['id']}/budget").json()["left"], 50)
            self.assertEqual(web.post(f"/api/bot-assignments/{node['id']}/override", json={"revision": 0}).status_code, 200)
            self.assertEqual(web.post(f"/api/bot-assignments/{node['id']}/override", json={"revision": 0}).status_code, 409)
            from core.session_manager import session_manager
            from core import session_manager_store as store
            session = session_manager.get_session(self.thread)
            session["owner_user"] = "amy"
            store.save_session(session)
            self.assertEqual(self.client("bea").get(f"/api/bot-assignments/{node['id']}/budget").status_code, 404)


if __name__ == "__main__":
    unittest.main()
