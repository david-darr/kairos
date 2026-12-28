"""Kip's reorganised Settings backend (services/kip_settings.py, host feature kip_settings_v2): Custom rules
per kind and the safety switches, judged inside the real approval gate (core/bot_policy.authorize_operation); the
owner-only routes; export and forget; watch sources and cadence. Run:
.venv\\Scripts\\python.exe -B -X utf8 scripts\\test_kip_settings.py"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bots_approvals_harness import ApprovalCase, bot_policy, make_bot, make_thread, set_mode, patch  # noqa: E402

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from core import accounts, front_desk_checks, full_autonomy, host_features  # noqa: E402
from routes import front_desk_watch_routes as routes  # noqa: E402
from services import front_desk, front_desk_access, front_desk_proactive, front_desk_watch, kip_settings  # noqa: E402
from services.agent_service import agent_service  # noqa: E402


class Case(ApprovalCase):
    on = True

    def setUp(self):
        super().setUp()
        self.kip = make_bot("Kip")
        self.other = make_bot("Scout")
        self.sid = make_thread(self.kip)
        self.state = {"full_access": True}         # as front_desk.read_state gives it until the owner turns it off
        real = host_features.enabled
        for p in (patch.object(host_features, "enabled", side_effect=lambda n: self.on if n == "kip_settings_v2" else real(n)),
                  patch.object(front_desk, "bot_id", lambda: self.kip),
                  patch.object(front_desk, "read_state", lambda: dict(self.state)),
                  patch.object(front_desk, "update_state", lambda fields: self.state.update(fields) or dict(self.state))):
            p.start(); self.addCleanup(p.stop)

    def ask(self, bot, tool, args):
        return bot_policy.authorize_operation(bot_id=bot, tool=tool, arguments=args, surface=f"chat:{self.sid}"
                                              if bot == self.kip else "")


class Gate(Case):
    async def test_watch_state_has_sources_and_cadence_before_the_first_save(self):
        saved = {}
        with patch.object(front_desk_watch, "read", lambda name, default=None: saved.get(name, {} if default is None else default)), \
                patch.object(front_desk_watch, "connected", lambda: {}), \
                patch("core.front_desk_watch_adapter.available", lambda: True):
            state = front_desk_watch.state()
            self.assertEqual((state["sources"], state["cadence"]),
                             ({"mail": True, "calendar": True, "files": True}, "live"))
            saved["watch-settings"] = {"on": True, "time": "08:00", "zone": "UTC", "sources": {"files": False},
                                       "cadence": "hourly"}
            state = front_desk_watch.state()
            self.assertEqual((state["sources"]["files"], state["sources"]["mail"], state["cadence"]), (False, True, "hourly"))
            self.on = False
            self.assertNotIn("cadence", front_desk_watch.state(), "off: the shape is as before")

    async def test_custom_rules_auto_ask_and_never(self):
        set_mode(self.kip, "custom")
        kip_settings.save_rules({"run_commands": "auto"})
        self.assertEqual(self.ask(self.kip, "Bash", {"command": "git status"}).action, "allow")
        kip_settings.save_rules({"run_commands": "never"})
        outcome = self.ask(self.kip, "Bash", {"command": "git status"})
        self.assertEqual((outcome.action, outcome.source), ("deny", "kip-settings"))
        kip_settings.save_rules({"run_commands": "ask"})
        self.assertEqual(self.ask(self.kip, "Bash", {"command": "git status"}).action, "ask")

    async def test_switches_hold_at_full_and_only_for_kip(self):
        set_mode(self.kip, "full")
        self.assertEqual(self.ask(self.kip, "Bash", {"command": "rm -rf build"}).action, "ask",
                         "at Full the table asks until the person chooses Never")
        kip_settings.save_safety({"never_delete": True})
        outcome = self.ask(self.kip, "Bash", {"command": "rm -rf build"})
        self.assertEqual((outcome.action, outcome.source), ("deny", "kip-settings"), "never delete for good")
        kip_settings.save_safety({"never_delete": False})
        self.assertEqual(self.ask(self.kip, "Bash", {"command": "rm -rf build"}).action, "ask", "a delete for good asks at Full (full_autonomy)")
        self.enterContext(patch.dict(host_features.FEATURES, {"full_autonomy": False}))     # this switch on its own, from here
        self.assertEqual(self.ask(self.kip, "Bash", {"command": "rm -rf build"}).action, "allow")
        self.assertEqual(kip_settings.kind_of(bot_policy.classify("buy_ticket", {})), "spend_money")
        set_mode(self.other, "full")
        self.assertEqual(self.ask(self.other, "Bash", {"command": "rm -rf build"}).action, "allow", "another bot: unchanged")

    async def test_the_never_switches_hold_from_the_start_below_full(self):
        self.assertEqual({k: kip_settings.safety()[k] for k in ("never_spend", "never_delete")}, {"never_spend": False, "never_delete": False},
                         "Kip as he is made works at Full")
        for lower in ("auto", "edits", "ask"):
            bot_policy.change_mode(self.kip, lower, user="local")
            self.assertEqual({k: kip_settings.safety()[k] for k in ("never_spend", "never_delete")},
                             {"never_spend": True, "never_delete": True}, lower)
        self.enterContext(patch.dict(host_features.FEATURES, {"full_autonomy": False}))
        self.assertTrue(all(kip_settings.safety().values()), "without the table every switch holds until the person turns it off")

    async def test_bad_rules_are_refused(self):
        with self.assertRaises(ValueError):
            kip_settings.save_rules({"fly": "auto"})
        with self.assertRaises(ValueError):
            kip_settings.save_safety({"never_spend": "yes"})


class Level(Case):
    """The level Kip's pages show is the one in force, and picking a lower one really lowers him."""

    def setUp(self):
        super().setUp()
        from routes import agent_routes
        self.routes = agent_routes
        app = FastAPI()
        app.include_router(agent_routes.router)
        app.dependency_overrides[agent_routes.require_user] = lambda: "local"
        self.web = TestClient(app)
        agent_service._agents[self.kip]["builtin"] = "front_desk"
        self.addCleanup(agent_service._agents[self.kip].pop, "builtin", None)
        set_mode(self.kip, front_desk.FRONT_DESK_APPROVAL)

    def shown(self, bot):
        return self.routes._summary(agent_service.get(bot), "local").get("approval_in_force")

    async def test_full_until_the_person_picks_one_and_then_that_one(self):
        self.assertEqual((self.shown(self.kip), full_autonomy.on_for(self.kip)), ("full", True))
        self.assertIsNone(self.shown(self.other), "only Kip starts at a level nobody chose")
        answer = self.web.patch(f"/api/agents/{self.kip}", json={"approval_mode": "edits"})
        self.assertEqual(answer.status_code, 200, answer.text)
        self.assertEqual((self.shown(self.kip), full_autonomy.on_for(self.kip)), ("edits", False), "Edits, the level he was made at, is a choice now")
        self.assertEqual(self.ask(self.kip, "Bash", {"command": "npm ci"}).action, "ask")

    async def test_his_own_level_route_lowers_him_too(self):
        bot_policy.change_mode(self.kip, "edits", user="local")
        self.assertEqual((self.shown(self.kip), full_autonomy.on_for(self.kip)), ("edits", False))

    async def test_another_setting_is_no_choice_of_level(self):
        self.assertEqual(self.web.patch(f"/api/agents/{self.kip}", json={"memory_enabled": True}).status_code, 200)
        self.assertEqual(self.shown(self.kip), "full")


class Watch(Case):
    """What Kip watches and how often: what the person chose is what the watch does."""
    HOUR = 3600

    def setUp(self):
        super().setUp()
        self.files, self.looked = {}, []
        self.now = 1_800_003_600.0          # a full hour, UTC

        async def rows(*_, **__):
            self.looked.append("mail")
            return []
        account = {"id": "a", "provider": "google"}
        for p in (patch.object(front_desk_watch, "read", lambda name, default=None: self.files.get(name, {} if default is None else default)),
                  patch.object(front_desk_watch, "write", lambda name, value: self.files.__setitem__(name, value)),
                  patch.object(front_desk_watch, "owner", lambda: "local"),
                  patch.object(front_desk_access, "sources", lambda user: [account]),
                  patch.object(front_desk_access, "enabled", lambda row, kind: True),
                  patch.object(front_desk_checks, "sources", lambda kind, user=None: []),
                  patch.object(front_desk_checks, "read_mail", rows)):
            p.start(); self.addCleanup(p.stop)

    async def look(self, *minutes):
        self.looked.clear()
        for minute in minutes:
            await front_desk_proactive.observe("mail", self.now + 60 * minute)
        return len(self.looked)

    async def test_as_things_happen_looks_at_every_wake(self):
        self.assertEqual(await self.look(0, 15, 30, 45), 4)

    async def test_every_hour_looks_once_an_hour_and_check_now_still_does(self):
        front_desk_watch.settings(cadence="hourly")
        self.assertEqual(await self.look(0, 15, 30, 45, 59.9, 75), 2)
        self.files["checks"]["last_manual_run_at"] = self.now + 80 * 60
        self.assertEqual(await self.look(80), 1, "the person's own Check now")

    async def test_morning_only_looks_around_the_note_and_writes_no_other_note(self):
        at = front_desk_proactive.local_time(self.now).strftime("%H:%M")
        front_desk_watch.settings(cadence="morning", morning_time=at)
        self.assertEqual(await self.look(-90, -61), 0)
        self.assertEqual(await self.look(-59), 1, "in time for the note")
        self.assertEqual(await self.look(5 * 60, 12 * 60), 0)
        row = {"id": "f", "source": "mail", "kind": "reply_mail", "title": "Rent", "signals": [], "watch_sources": ["mail:google:a"],
               "due_at": self.now + 6 * self.HOUR, "expires_at": self.now + 9 * self.HOUR}
        with patch.object(front_desk_proactive, "candidates", lambda *_: [row]):
            noon = self.now + 5 * self.HOUR
            self.assertEqual(front_desk_proactive.choose_note({}, [], set(), noon), (None, []))
            front_desk_watch.settings(cadence="live")
            self.assertEqual(front_desk_proactive.choose_note({}, [], set(), noon)[0], "nudge")

    async def test_a_source_switched_off_is_not_read_and_its_findings_go(self):
        keep = {"id": "c", "source": "calendar", "expires_at": self.now + self.HOUR, "watch_sources": []}
        self.files["proactive"] = {"findings": [{"id": "m", "source": "mail", "expires_at": self.now + self.HOUR, "watch_sources": []}, keep]}
        front_desk_watch.settings(sources={"mail": False})
        self.assertEqual(self.files["proactive"]["findings"], [keep])
        self.assertEqual(await self.look(0), 0)
        front_desk_watch.settings(sources={"mail": True})
        self.assertEqual(await self.look(15), 1)

    async def test_off_the_saved_choices_change_nothing(self):
        front_desk_watch.settings(cadence="hourly", sources={"mail": False})
        self.on = False
        self.assertEqual(await self.look(0, 15), 2)


class Routes(Case):
    def client(self, owner_ok=True):
        app = FastAPI()
        app.include_router(routes.router)
        app.dependency_overrides[routes.owner] = (lambda: "david") if owner_ok else (lambda: (_ for _ in ()).throw(
            routes.HTTPException(403, "no")))
        return TestClient(app)

    async def test_owner_routes_and_off(self):
        web = self.client()
        self.assertEqual(web.patch("/api/front-desk/rules", json={"kinds": {"browse_web": "never"}}).json()["kinds"]["browse_web"], "never")
        self.assertEqual(web.patch("/api/front-desk/rules", json={"kinds": {"browse_web": "maybe"}}).status_code, 422)
        safety = web.patch("/api/front-desk/safety", json={"ask_before_send": False}).json()
        self.assertEqual((safety["ask_before_send"], safety["outside_text_is_data"]), (False, True))
        self.assertEqual(web.post("/api/front-desk/forget", json={"confirm": "yes"}).status_code, 422)
        with patch.object(kip_settings, "forget", return_value={"forgotten": 2}):
            self.assertEqual(web.post("/api/front-desk/forget", json={"confirm": "forget"}).json(), {"forgotten": 2})
        with patch.object(kip_settings, "export", return_value={"notebook": []}):
            got = web.get("/api/front-desk/export")
        self.assertIn("attachment", got.headers["content-disposition"])
        self.assertEqual(self.client(owner_ok=False).get("/api/front-desk/rules").status_code, 403)
        with patch("services.front_desk_watch.settings", lambda **kw: kw):
            self.assertEqual(web.patch("/api/front-desk/watch/settings", json={"cadence": "hourly",
                             "sources": {"files": False}}).json()["cadence"], "hourly")
        self.on = False
        self.assertEqual(web.get("/api/front-desk/rules").status_code, 404)
        self.assertEqual(web.patch("/api/front-desk/watch/settings", json={"cadence": "hourly"}).status_code, 404)
        set_mode(self.kip, "full")
        self.enterContext(patch.dict(host_features.FEATURES, {"full_autonomy": False}))     # it would ask for its own reason
        self.assertEqual(self.ask(self.kip, "Bash", {"command": "rm -rf build"}).action, "allow", "off: as before")


if __name__ == "__main__":
    unittest.main(verbosity=2)
