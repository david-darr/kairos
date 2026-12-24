"""Kip's reorganised Settings backend (services/kip_settings.py, host feature kip_settings_v2, off): Custom rules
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

from core import host_features  # noqa: E402
from routes import front_desk_watch_routes as routes  # noqa: E402
from services import front_desk, kip_settings  # noqa: E402


class Case(ApprovalCase):
    on = True

    def setUp(self):
        super().setUp()
        self.kip = make_bot("Kip")
        self.other = make_bot("Scout")
        self.sid = make_thread(self.kip)
        self.state = {}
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
        from services import front_desk_watch
        saved = {}
        with patch.object(front_desk_watch, "read", lambda name, default=None: saved.get(name, {} if default is None else default)), \
                patch.object(front_desk_watch, "connected", lambda: {}), \
                patch("core.front_desk_watch_adapter.available", lambda: True):
            state = front_desk_watch.state()
            self.assertEqual((state["sources"], state["cadence"]),
                             ({"mail": True, "calendar": True, "files": True, "chats": True}, "live"))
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
        outcome = self.ask(self.kip, "Bash", {"command": "rm -rf build"})
        self.assertEqual((outcome.action, outcome.source), ("deny", "kip-settings"), "never delete for good")
        kip_settings.save_safety({"never_delete": False})
        self.assertEqual(self.ask(self.kip, "Bash", {"command": "rm -rf build"}).action, "allow")
        self.assertEqual(kip_settings.kind_of(bot_policy.classify("buy_ticket", {})), "spend_money")
        set_mode(self.other, "full")
        self.assertEqual(self.ask(self.other, "Bash", {"command": "rm -rf build"}).action, "allow", "another bot: unchanged")

    async def test_bad_rules_are_refused(self):
        with self.assertRaises(ValueError):
            kip_settings.save_rules({"fly": "auto"})
        with self.assertRaises(ValueError):
            kip_settings.save_safety({"never_spend": "yes"})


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
        self.assertEqual(self.ask(self.kip, "Bash", {"command": "rm -rf build"}).action, "allow", "off: as before")


if __name__ == "__main__":
    unittest.main(verbosity=2)
