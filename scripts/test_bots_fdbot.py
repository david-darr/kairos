"""Phase 5 U1: once-only lifecycle, real stores, admin routes and card ownership."""
import concurrent.futures
import json
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory

_DATA = TestDataDirectory("kairos-fdbot-")
os.environ["JARVIS_DATA_DIR"] = _DATA.name
from fastapi import FastAPI
from fastapi.testclient import TestClient
from core.middleware import require_admin, require_user
from core.session_manager import session_manager
from core import session_manager_store as store
from routes import agent_routes, front_desk_routes, front_desk_watch_routes
from services import front_desk, front_desk_cards as cards, bot_record
from services import agent_service as svc
from services.agent_service import agent_service
from services.task_service import task_service
REAL_CONNECTIONS = front_desk.connections

app = FastAPI()
app.include_router(front_desk_routes.router)
app.include_router(front_desk_watch_routes.router)
app.include_router(agent_routes.router)
app.dependency_overrides[require_admin] = lambda: "david"; app.dependency_overrides[require_user] = lambda: "david"
web = TestClient(app)


class FrontDeskCase(unittest.TestCase):
    def setUp(self):
        self.state_file = Path(_DATA.name) / (self.id().split(".")[-1] + ".json")
        for p in (patch.object(front_desk, "STATE_FILE", self.state_file),
                  patch.dict(agent_service._agents, {}, clear=True),
                  patch.dict(task_service._tasks, {}, clear=True),
                  patch("core.model_endpoints.list_endpoints", return_value=[]),
                  patch("services.front_desk.connections", return_value={"mail": False, "calendar": False, "forge_projects": 0}),
                  patch("services.bot_attention.legacy_owner", return_value="david")):
            p.start()
            self.addCleanup(p.stop)
        self.addCleanup(self.clean_sessions)

    def clean_sessions(self):
        for header in session_manager.list_sessions(include_agents=True):
            session_manager.delete_session(header["id"])

    def test_seed_once_twice_and_concurrently(self):
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            agents = list(pool.map(lambda _: front_desk.ensure(), range(8)))
        self.assertEqual(len({a["id"] for a in agents}), 1)
        bot = agents[0]
        self.assertEqual((bot["name"], bot["role"], bot["builtin"], bot["order"], bot["daily_run_cap"], bot["approval_mode"]),
                         ("Kip", "Assistant", "front_desk", -1, 100, "edits"))
        self.assertEqual(bot["outbound"], bot_record.new_defaults()["outbound"])
        self.assertEqual(len(session_manager.list_sessions(agent_id=bot["id"])), 1)
        sid = front_desk.main_thread_id()
        session = session_manager.get_session(sid)
        self.assertEqual(session["owner_user"], "david")
        self.assertEqual([m["fd_kind"] for m in session["messages"]], ["welcome", "reach", "onboarding"])
        self.assertEqual(len(session["messages"][0]["fd_data"]["examples"]), 3, "the welcome offers things to try")
        self.assertEqual(len(front_desk.read_state()["morning"]), 3)
        self.assertTrue(front_desk.read_state()["welcome_posted"])

    def test_kip_sits_outside_the_bot_cap(self):
        # 100-bot scale test, 2026-11-10: with a full roster Kip could not be made and every start logged an error.
        # Decided by Kairos under David's trust: the system front desk does not count toward the cap.
        with patch.object(bot_record, "MAX_BOTS", 3):
            for n in range(3):
                web.post("/api/agents", json={"name": f"Own {n}"}).raise_for_status()
            with self.assertNoLogs("services.front_desk", level="ERROR"):
                front_desk.ensure_all()
            kip = agent_service.get(front_desk.bot_id())
            self.assertIsNotNone(kip, "Kip is made beside a full roster")
            self.assertEqual(kip["builtin"], "front_desk")
            self.assertEqual(len(agent_service.list_agents()), 4)
            # Kip takes no seat: the person's own cap is unchanged either way.
            full = web.post("/api/agents", json={"name": "One too many"})
            self.assertEqual(full.status_code, 409, full.text)
            own = next(a for a in agent_service.list_agents() if a["name"] == "Own 0")
            agent_service._agents.pop(own["id"])
            self.assertEqual(web.post("/api/agents", json={"name": "Room again"}).status_code, 200)
            self.assertEqual(bot_record.capped_count(agent_service.list_agents()), 3)

    def test_seed_uses_first_claude_connection(self):
        with patch("core.model_endpoints.list_endpoints", return_value=[
                {"id": "api", "kind": "openai"}, {"id": "claude-one", "kind": "claude_cli"},
                {"id": "claude-two", "kind": "claude_cli"}]):
            bot = front_desk.ensure()
            self.assertEqual(session_manager.get_session(front_desk.main_thread_id())["model_endpoint_id"], "claude-one")
            self.assertEqual(agent_service.chat_endpoint(bot), "claude-one")

    def test_no_recreation_or_read_side_effect_after_stamp(self):
        bot = front_desk.ensure()
        stamp = front_desk.read_state()["seeded_at"]
        agent_service._agents.pop(bot["id"])
        self.assertIsNone(front_desk.ensure())
        self.assertIsNone(front_desk.bot_id())
        self.assertEqual(front_desk.main_thread_id(), "")
        self.assertIsNone(web.get("/api/front-desk/state").json()["bot_id"])
        self.assertEqual(len(agent_service.list_agents()), 0)
        restored = web.post("/api/front-desk/ensure", json={}).json()
        self.assertNotEqual(restored["bot_id"], bot["id"])
        self.assertEqual(front_desk.read_state()["seeded_at"], stamp)
        self.assertEqual(web.post("/api/front-desk/ensure").json()["bot_id"], restored["bot_id"])

    def test_recover_interrupted_stamp_and_intro(self):
        bot = front_desk.ensure()
        self.state_file.unlink()
        self.assertEqual(front_desk.ensure()["id"], bot["id"])
        self.assertEqual(len(agent_service.list_agents()), 1)
        self.assertEqual(len(session_manager.get_session(front_desk.main_thread_id())["messages"]), 3)

    def test_an_earlier_kip_becomes_the_team_lead_once(self):
        # 2026-11-02: Kip asks before anything leaves Kairos, hands work to teammates without asking, and greets
        # once with what it can do now. A Kip the person set back to Full afterwards stays at Full.
        from services import bot_peers
        bot = front_desk.ensure()
        agent_service.mutate_bot(bot["id"], lambda a: a.update(approval_mode="full", soul=front_desk._FIRST_SOUL, blurb=front_desk.LEGACY_BLURBS[0], role="Front desk"))
        front_desk.update_state({"lead_v1": False, "welcome_v2": False})
        front_desk.ensure()
        moved = agent_service.get(bot["id"])
        self.assertEqual((moved["approval_mode"], moved["soul"], moved["blurb"], moved["role"]), ("edits", front_desk.FRONT_DESK_SOUL, front_desk.FRONT_DESK_BLURB, "Assistant"))
        self.assertFalse(bot_peers.state()["approve_peer_comms"][bot["id"]])
        kinds = [m.get("fd_kind") for m in session_manager.get_session(front_desk.main_thread_id())["messages"]]
        self.assertEqual(kinds.count("welcome"), 2, "one greeting, plus one saying what Kip does now")
        agent_service.mutate_bot(bot["id"], lambda a: a.update(approval_mode="full"))
        front_desk.ensure()
        self.assertEqual(agent_service.get(bot["id"])["approval_mode"], "full", "the migration runs once")

    def test_corrupt_stamp_fails_closed(self):
        self.state_file.write_text("{bad json", encoding="utf-8")
        with self.assertRaises(json.JSONDecodeError):
            front_desk.ensure()
        self.assertEqual(agent_service.list_agents(), [])

    def test_state_defaults_and_other_units_fields_survive(self):
        front_desk.update_state({"morning": {"on": False}, "last_presence_at": 12})
        self.assertEqual(front_desk.read_state()["morning"], {"on": False, "time": "08:00", "zone": "UTC"})
        front_desk.ensure()
        self.assertEqual(front_desk.read_state()["last_presence_at"], 12)
        self.assertFalse(front_desk.read_state()["morning"]["on"])

    def test_front_desk_folder_is_covered_by_backup(self):
        from core import backup
        with patch.object(front_desk, "STATE_FILE", Path(_DATA.name) / "front_desk" / "state.json"):
            front_desk.ensure()
            with patch.object(backup, "_vaults_inside", return_value=set()):
                names = {relative for _, relative in backup._files(_DATA.name)}
            self.assertIn("front_desk/state.json", names)

    def test_peers_archive_restore_and_delete_409(self):
        bot = front_desk.ensure()
        one = agent_service.create("Planner")
        two = agent_service.create("Writer")
        agent_service.update(two["id"], hidden=True)
        front_desk.sync_peers()
        self.assertEqual(bot["peers"], [one["id"]])
        routine = task_service.create_task("Check", "Read", "interval", interval_seconds=900, agent_id=bot["id"])
        original = dict(routine)
        self.assertEqual(web.delete(f"/api/agents/{bot['id']}").status_code, 409)
        self.assertEqual(web.patch(f"/api/agents/{bot['id']}", json={"hidden": True}).status_code, 200)
        front_desk.ensure()
        self.assertTrue(bot["hidden"])
        self.assertEqual(task_service.get_task(routine["id"]), original)
        agent_service.update(bot["id"], hidden=False)
        agent_service.update(two["id"], hidden=False)
        agent_service.update(one["id"], hidden=True)
        front_desk.sync_peers()
        self.assertEqual(bot["peers"], [two["id"]])

    def test_name_collision_order_and_personal_changes_survive(self):
        agent_service.create("Kip")
        bot = front_desk.ensure()
        self.assertEqual(bot["name"], "Kip, front desk")
        self.assertEqual(sorted(agent_service.list_agents(), key=bot_record.sort_key)[0]["id"], bot["id"])
        agent_service.update(bot["id"], name="My helper", daily_run_cap=12)
        agent_service.reorder([a["id"] for a in reversed(agent_service.list_agents())])
        snapshot = dict(bot)
        front_desk.ensure()
        self.assertEqual(dict(bot), snapshot)

    def test_soul_and_scripted_routing_rubric(self):
        soul = front_desk.FRONT_DESK_SOUL
        self.assertLess(len(soul.encode()), 24000)
        self.assertNotIn(chr(0x2014), soul)
        for banned in ("openmausbot", "mausbot", "openduet", "duet"):
            self.assertNotIn(banned, soul.lower())
        for ask, expected in [("named bot", "fd_route"), ("existing conversation", "fd_find_chat"),
                              ("code work", "fd_forge_propose"), ("larger work", "fd_start_task"),
                              ("keep or read", "fd_make"), ("one question", "fd_chips")]:
            with self.subTest(ask=ask):
                self.assertIn(ask, soul)
                self.assertIn(expected, soul)

    def test_routes_admin_and_extra_fields(self):
        for route in front_desk_routes.router.routes:
            self.assertIn(require_user, [d.call for d in route.dependant.dependencies])
        self.assertEqual(web.post("/api/front-desk/ensure", json={"owner": "other"}).status_code, 422)
        front_desk.ensure()
        hidden = agent_service.create("Hidden")
        agent_service.update(hidden["id"], hidden=True)
        self.assertNotIn(hidden["id"], [a["id"] for a in web.get("/api/front-desk/roster").json()])
        self.assertEqual(web.get("/api/front-desk/state").json()["needs_input_count"], 0)

    def test_live_connections(self):
        with patch("services.email_service.email_service.list_accounts", return_value=[{"id": "mail"}]), \
             patch("core.google_workspace.status", return_value={"calendar_connected": True}), \
             patch("services.forge_projects.forge_projects.list", return_value=[{"id": "p"}]):
            # Call the real function despite the setup stand-in.
            self.assertEqual(REAL_CONNECTIONS(), {"mail": True, "calendar": True, "forge_projects": 1})

    def test_cards_idempotent_and_server_only(self):
        front_desk.ensure()
        sid = front_desk.main_thread_id()
        first = cards.post_card(sid, "task_link", {"task_id": "t"}, key="task:t")
        self.assertEqual(cards.post_card(sid, "task_link", {"task_id": "other"}, key="task:t"), first)
        updated = cards.update_card(sid, "task:t", {"fd_status": "done", "fd_data": {"task_id": "t"}})
        self.assertEqual(updated["fd_status"], "done")
        for fields in ({"role": "user"}, {"fd_server": False}, {"content": "edit"}, {"fd_kind": "forge"}):
            with self.assertRaises(ValueError):
                cards.update_card(sid, "task:t", fields)
        with self.assertRaises(ValueError):
            cards.post_card(sid, "forge", {}, key="task:t")
        index = session_manager.append_message(sid, "assistant", "", extra={"type": "fd_card", "fd_key": "fake",
                                                "fd_kind": "task_link", "fd_data": {"task_id": "fake"}})
        with self.assertRaises(KeyError):
            cards.update_card(sid, "fake", {"fd_status": "done"})
        self.assertIsNone(store.get_message(sid, index).get("fd_server"))

    def test_notification_once(self):
        front_desk.ensure()
        with patch("core.mobile_activity.enqueue_bot") as push:
            cards.post_card(front_desk.main_thread_id(), "checkin", {"at": 1, "summary": "One new idea"}, key="notify")
            for _ in range(2):
                cards.post_card(front_desk.main_thread_id(), "checkin", {"at": 1, "summary": "One new idea"}, key="notify", notify=True)
            self.assertEqual(push.call_count, 1)

    def test_cards_publish_full_owner_filtered_frames(self):
        front_desk.ensure()
        sid = front_desk.main_thread_id()
        with patch("services.chat_live.broadcast_owner") as publish:
            cards.post_card(sid, "task_link", {"task_id": "t"}, key="frame")
            cards.post_card(sid, "task_link", {"task_id": "t"}, key="frame")
            cards.update_card(sid, "frame", {"fd_status": "done"})
        self.assertEqual(publish.call_count, 2)
        first, second = [call.args[0] for call in publish.call_args_list]
        self.assertEqual(first["type"], "bot.fd_card")
        self.assertEqual(first["sessionId"], sid)
        self.assertEqual(second["message"]["fd_status"], "done")

    def test_shared_wire_samples_through_real_store(self):
        source = (Path(__file__).parent / "fixtures" / "bots-fdbot-backend.cjs").read_text(encoding="utf-8")
        samples = json.loads(source.split("const CARD_SAMPLES = JSON.parse(String.raw`", 1)[1].split("`);", 1)[0])
        front_desk.ensure()
        self.assertEqual(set(samples), cards.KINDS - {"proactive"})
        for kind, data in samples.items():
            message = cards.post_card(front_desk.main_thread_id(), kind, data, key=f"wire:{kind}")
            self.assertEqual(message["fd_data"], data, kind)
            self.assertTrue(message["fd_server"])

    def test_brief_caps_order_and_safe_links(self):
        value = cards.clean_data("brief", {"date_label": "Today", "greeting": "Hi", "sections": [
            {"id": "ideas", "label": "Ideas", "rows": []}, {"id": "needs", "label": "Needs you", "rows": [
                {"id": str(i), "text": "hello", "actions": [{"kind": "open_url", "arg": url}]}
                for i, url in enumerate(["https://ok.example/path", "https://u:p@bad.example", "javascript:alert(1)",
                                         "http://bad.example", "https://ok.example/\npath", "https://[broken", "https://last.example"])]}]})
        self.assertEqual([s["id"] for s in value["sections"]], ["needs", "ideas"])
        self.assertEqual(len(value["sections"][0]["rows"]), 6)
        self.assertEqual(value["sections"][0]["more"], 1)
        self.assertEqual(sum(len(r["actions"]) for r in value["sections"][0]["rows"]), 1)
        self.assertNotIn("join_url", cards.clean_data("prep", {"title": "Meet", "when_label": "Now", "lines": [], "join_url": "javascript:bad"}))

    # -- Kip's identity (Kip companion update K1) -------------------------------------------------------

    def test_a_new_kip_is_unnamed_and_has_the_ink_look(self):
        bot = front_desk.ensure()
        state = front_desk.read_state()
        self.assertFalse(state["named"])
        self.assertEqual((state["onboarding"]["step"], state["onboarding"]["done_at"], state["onboarding"]["mode"]), ("start", None, "new"))
        self.assertEqual(bot["avatar"], svc.validate_avatar(front_desk.DEFAULT_LOOK, kip=True))
        self.assertEqual((bot["avatar"]["color"], bot["avatar"]["shape"]), ("ink", "round"))
        companion = front_desk.companion("david")
        self.assertEqual((companion["name"], companion["named"], companion["display_name"], companion["subtitle"]),
                         ("Kip", False, "Your Kip", ""))
        self.assertEqual(companion["look"], front_desk.DEFAULT_LOOK)
        self.assertEqual((companion["status"], companion["unread"], companion["needs_count"], companion["picture"]), ("idle", 0, 0, None))
        self.assertEqual(companion["bot_id"], bot["id"])
        self.assertEqual(companion["main_thread_id"], front_desk.main_thread_id())

    def test_an_existing_kip_keeps_its_name_and_gets_the_ink_look_once(self):
        bot = front_desk.ensure()
        # An earlier install: stamped long ago, no identity fields, a stored pastel look it never showed.
        old = {k: v for k, v in front_desk.read_state().items() if k not in ("named", "onboarding", "look_v1")}
        self.state_file.write_text(json.dumps(old), encoding="utf-8")
        agent_service.mutate_bot(bot["id"], lambda a: a.update(avatar={"version": 3, "character": "ajar", "shape": "tall",
                                                                       "color": "#D9B260", "acc": "scarf", "finish": "flat"}))
        self.assertTrue(front_desk.read_state()["named"], "an existing Kip counts as named: it keeps 'Kip'")
        front_desk.ensure()
        self.assertEqual(agent_service.get(bot["id"])["avatar"]["color"], "ink")
        self.assertEqual(agent_service.get(bot["id"])["name"], "Kip")
        self.assertEqual(front_desk.companion("david")["display_name"], "Kip")
        # Once: a look the person chose afterwards is not put back.
        web.post("/api/front-desk/companion", json={"look": {"version": 4, "shape": "dome", "color": "#A9C9C2"}}).raise_for_status()
        front_desk.ensure()
        self.assertEqual(agent_service.get(bot["id"])["avatar"]["shape"], "dome")

    def test_the_companion_routes_save_name_and_look(self):
        bot = front_desk.ensure()
        got = web.get("/api/front-desk/companion")
        self.assertEqual(got.status_code, 200)
        self.assertEqual(got.json()["display_name"], "Your Kip")
        look = {"version": 4, "character": "ajar", "shape": "dome", "color": "#A9C9C2", "eyes": "wide", "glasses": "half",
                "extra": "wings", "texture": "grain"}
        saved = web.post("/api/front-desk/companion", json={"look": look, "name": "  Pip  "})
        self.assertEqual(saved.status_code, 200, saved.text)
        body = saved.json()
        self.assertEqual((body["name"], body["named"], body["display_name"], body["subtitle"]), ("Pip", True, "Pip", "Your Kip"))
        self.assertEqual(body["look"], look)
        self.assertEqual(agent_service.get(bot["id"])["name"], "Pip")
        self.assertEqual(agent_service.get(bot["id"])["color"], bot["color"], "Kip's colour field is not a chip colour")
        self.assertTrue(front_desk.read_state()["named"])
        # Only what the body names changes.
        web.post("/api/front-desk/companion", json={"name": "Pippa"}).raise_for_status()
        self.assertEqual(web.get("/api/front-desk/companion").json()["look"], look)

    def test_a_rename_updates_the_first_line_of_the_instructions_unless_edited(self):
        bot = front_desk.ensure()
        web.post("/api/front-desk/companion", json={"name": "Pip"}).raise_for_status()
        soul = agent_service.get(bot["id"])["soul"]
        self.assertEqual(soul.split("\n")[0], "You are Pip, the person's Kip (assistant) in Kairos.")
        self.assertEqual(soul.split("\n")[1:], front_desk.FRONT_DESK_SOUL.split("\n")[1:], "only the first line changes")
        web.post("/api/front-desk/companion", json={"name": "Pippa"}).raise_for_status()
        self.assertTrue(agent_service.get(bot["id"])["soul"].startswith("You are Pippa, the person's Kip"))
        # The person edits the instructions: a rename leaves them alone.
        edited = agent_service.get(bot["id"])["soul"] + "\nAlways answer in French."
        agent_service.update(bot["id"], soul=edited)
        web.post("/api/front-desk/companion", json={"name": "Wren"}).raise_for_status()
        self.assertEqual(agent_service.get(bot["id"])["soul"], edited)
        self.assertEqual(agent_service.get(bot["id"])["name"], "Wren")

    def test_names_are_cleaned_and_limited_and_bad_looks_refused(self):
        bot = front_desk.ensure()
        for bad in ("", "   ", "x" * 41):
            self.assertEqual(web.post("/api/front-desk/companion", json={"name": bad}).status_code, 400, repr(bad))
        self.assertEqual(web.post("/api/front-desk/companion", json={"name": "A\u0000B\u0007C\n\td"}).json()["name"], "A B C d")
        self.assertEqual(web.post("/api/front-desk/companion", json={"name": "y" * 40}).json()["name"], "y" * 40)
        for look in ({"version": 4, "shape": "round", "color": "#123456"}, {"version": 4, "shape": "round", "color": "ink", "bite": False},
                     {"version": 4, "shape": "round", "color": "ink", "eyes": "x"}, {"form": "round"}):
            self.assertEqual(web.post("/api/front-desk/companion", json={"look": look}).status_code, 400, str(look))
        self.assertEqual(agent_service.get(bot["id"])["avatar"]["color"], "ink", "a refused look changes nothing")
        self.assertEqual(web.post("/api/front-desk/companion", json={}).status_code, 400, "nothing to save")
        other = agent_service.create("Taken")
        self.assertEqual(web.post("/api/front-desk/companion", json={"name": "taken"}).status_code, 409)
        self.assertEqual(agent_service.get(bot["id"])["name"], "y" * 40)

    def test_someone_else_cannot_read_or_change_kip(self):
        front_desk.ensure()
        before = web.get("/api/front-desk/companion").json()
        app.dependency_overrides[require_user] = lambda: "mallory"
        self.addCleanup(app.dependency_overrides.__setitem__, require_user, lambda: "david")
        for call in (lambda: web.get("/api/front-desk/companion"),
                     lambda: web.post("/api/front-desk/companion", json={"name": "Hijacked"})):
            self.assertIn(call().status_code, (403, 404))
        app.dependency_overrides[require_user] = lambda: "david"
        self.assertEqual(web.get("/api/front-desk/companion").json(), before)

    def test_the_details_panel_read_is_the_owners_alone_and_read_only(self):
        # Kip K4 (2026-12-04): GET /api/front-desk/panel feeds the Details panel; nothing writes through it.
        front_desk.ensure()
        with patch("services.front_desk_panel.accounts", return_value=[]), patch("services.front_desk_panel.devices", return_value=[]):
            body = web.get("/api/front-desk/panel")
            self.assertEqual(body.status_code, 200)
            self.assertEqual(set(body.json()), {"active_at", "accounts", "setup", "quiet", "devices", "activity", "daily"})
            for method in (web.post, web.put, web.patch, web.delete):
                self.assertEqual(method("/api/front-desk/panel").status_code, 405)
            app.dependency_overrides[require_user] = lambda: "mallory"
            self.addCleanup(app.dependency_overrides.__setitem__, require_user, lambda: "david")
            self.assertIn(web.get("/api/front-desk/panel").status_code, (403, 404), "someone else is refused")

    def test_an_owner_in_the_body_is_refused(self):
        front_desk.ensure()
        for body in ({"name": "X", "owner": "someone"}, {"user": "bea"}, {"owner_user": "bea"}):
            self.assertEqual(web.post("/api/front-desk/companion", json=body).status_code, 422)

    def test_the_status_follows_the_kill_switch_waiting_questions_and_work(self):
        bot = front_desk.ensure()
        with patch("core.safety_controls.halted", return_value="held"):
            self.assertEqual(front_desk.companion("david")["status"], "paused")
        with patch("services.front_desk_work.needs_input_count", return_value=2):
            c = front_desk.companion("david")
            self.assertEqual((c["status"], c["needs_count"]), ("needs", 2))
        with patch("services.task_service.task_service.list_tasks", return_value=[{"agent_id": bot["id"], "status": "running"}]):
            self.assertEqual(front_desk.companion("david")["status"], "working")
        agent_service.update(bot["id"], enabled=False)
        self.assertEqual(front_desk.companion("david")["status"], "paused")

    def test_unread_counts_the_notes_since_the_read_cursor(self):
        front_desk.ensure()
        sid = front_desk.main_thread_id()
        self.assertEqual(front_desk.companion("david")["unread"], 0)
        session_manager.update_thread(sid, lambda t: t.update(unread=True, last_read_index=len(session_manager.get_session(sid)["messages"]) - 1))
        session_manager.append_message(sid, "assistant", "Left you a note")
        session_manager.append_message(sid, "assistant", "And another")
        self.assertEqual(front_desk.companion("david")["unread"], 2)

    def test_a_picture_is_allowed_and_shown(self):
        bot = front_desk.ensure()
        asset = "a" * 32
        with patch("services.bot_avatar_service.exists", return_value=True):
            agent_service.update(bot["id"], avatar_image={"asset_id": asset, "shape": "circle", "zoom": 1, "focus_x": .5, "focus_y": .5})
        picture = front_desk.companion("david")["picture"]
        self.assertEqual(picture["asset_id"], asset)
        self.assertEqual(picture["url"], f"/api/agents/{bot['id']}/avatar-image/{asset}")


if __name__ == "__main__":
    unittest.main()
