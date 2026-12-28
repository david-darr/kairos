"""Higgsfield as an ordinary connector: what the move carries over, once, and what stays as it was with the feature off
(F229: core/creative_move.py). Made-up data; nothing leaves this computer.

Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_creative_move.py
"""
import asyncio
import hashlib
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import patch
from urllib.parse import parse_qsl

import httpx2

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
_DATA = tempfile.TemporaryDirectory(prefix="creative-move-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(_DATA.name) / "vault")
from core import accounts, addons, app_spend, connector_products, creative_move, integrations, mcp_oauth, settings, tool_registry  # noqa: E402
for _ident in ("blender", "higgsfield"):
    addons.change(_ident, "install")
from core import creative_tools as creative  # noqa: E402
from core.auth import SINGLE_USER  # noqa: E402
from core.secret_storage import encrypt  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from services.agent_service import agent_service  # noqa: E402

TOKENS = {"access_token": "made-up-access", "refresh_token": "made-up-refresh", "token_type": "Bearer"}
TOOLS = [{"name": "generate_image", "description": "Makes an image", "schema": {"type": "object"}, "read_only": False},
         {"name": "balance", "description": "Credits", "schema": {}, "read_only": True},
         {"name": "changed", "description": "Now something else", "schema": {}, "read_only": True}]
ON = {"higgsfield_connector": True, "connector_paid_calls": True, "chat_app_results": True}


class Move(unittest.TestCase):
    def setUp(self):
        settings.update_settings(host_features={"higgsfield_connector": False})      # as before the move
        for path in (integrations.integrations_file(), accounts.path("creative-connections.json"), app_spend._file()):
            Path(path).unlink(missing_ok=True)
        epoch = "e1"
        creative._update(SINGLE_USER, "higgsfield", epoch=epoch, status="Connected", tools=TOOLS,
                         pins={**{t["name"]: hashlib.sha256(json.dumps(t, sort_keys=True).encode()).hexdigest() for t in TOOLS}, "changed": "as it was"},
                         oauth={"tokens": encrypt(json.dumps(TOKENS)), "client": encrypt(json.dumps({"client_id": "made-up"})),
                                "redirect_uri": "http://127.0.0.1:1/x", "token_endpoint": "https://made-up.example/token", "expires_at": 9e12})
        self.plain = integrations.create_mcp_server("Plain", "http", url="https://plain.example/mcp")["id"]
        self.chosen, self.other, self.every, self.never = (session_manager.create_session()["id"] for _ in range(4))
        for sid in (self.chosen, self.other):
            session_manager.set_integrations(sid, [])
        for sid in (self.chosen, self.every):
            creative.select(SINGLE_USER, ["higgsfield"], sid=sid)
        self.with_it, self.without = (agent_service.create(name=name, role="Helper")["id"] for name in ("With", "Without"))
        agent_service.update(self.with_it, integration_ids=[])
        creative.select(SINGLE_USER, ["higgsfield"], agent_id=self.with_it)
        self.job = creative._job(SINGLE_USER, "higgsfield", "generate_image", {"prompt": "a cat"}, "pending")
        creative._job(SINGLE_USER, "higgsfield", "generate_image", {"prompt": "a cat"}, "uncertain", self.job)

    def tearDown(self):
        for ident in (self.with_it, self.without):
            agent_service.delete(ident)

    def on(self, **more):
        settings.update_settings(host_features={**ON, **more})

    def test_off_nothing_moves_and_creative_tools_stays(self):
        self.assertIsNone(creative_move.carry_over())
        self.assertEqual([item["name"] for item in integrations.list_integrations()], ["Plain"])
        self.assertTrue(addons.tool_available("creative_tools"))
        self.assertIn("higgsfield", [c["id"] for c in creative.catalog(SINGLE_USER)])
        self.assertNotIn("higgsfield", [s["id"] for s in integrations.mcp_catalog()])

    def test_the_sign_in_the_accepted_tools_and_the_choices_come_along_once(self):
        old = json.loads(Path(creative.file()).read_text(encoding="utf-8"))
        self.on()
        ident = creative_move.carry_over()
        item = integrations.get_integration(ident)
        self.assertEqual((item["name"], item["url"], item["auth"]), ("Higgsfield", "https://mcp.higgsfield.ai/mcp", "oauth"))
        self.assertEqual(integrations.list_mcp_servers_runtime([ident])["Higgsfield"]["headers"], {"Authorization": "Bearer made-up-access"})
        self.assertEqual(mcp_oauth._token_request(item["oauth"], TOKENS)[0]["client_id"], "made-up")
        # Its next check offers what was accepted and holds what changed or is new: nothing is accepted by the move.
        integrations.record_check(ident, tools=[*TOOLS, {"name": "app_only", "description": "", "schema": {}}])
        self.assertEqual(set(integrations.get_integration(ident)["held_tools"]), {"changed", "app_only"})
        # The chats and bots it was chosen for, and no bot more.
        self.assertEqual([session_manager.get_session(s)["enabled_integration_ids"] for s in (self.chosen, self.other, self.every, self.never)],
                         [[ident], [], [self.plain, ident], None])
        self.assertEqual(agent_service.get(self.with_it)["integration_ids"], [ident])
        self.assertIsNone(agent_service.get(self.without)["integration_ids"])
        # Whoever uses every connector does not get it by the move: only once the person says "Use in every chat".
        self.assertEqual(list(integrations.list_mcp_servers_runtime(None)), ["Plain"])
        self.assertEqual(sorted(integrations.list_mcp_servers_runtime([self.plain, ident])), ["Higgsfield", "Plain"])
        # A request that never got an answer is still known by its very arguments.
        self.assertIn("got no answer", app_spend.unanswered("Higgsfield", "generate_image", {"prompt": "a cat"}))
        self.assertEqual(app_spend.unanswered("Higgsfield", "generate_image", {"prompt": "a dog"}), "")
        # The old store keeps everything but the sign-in itself, which is in one place only.
        now = json.loads(Path(creative.file()).read_text(encoding="utf-8"))
        row, was = (data["accounts"][creative._key(SINGLE_USER, "higgsfield")] for data in (now, old))
        self.assertEqual((row["carried_over"], "tokens" in row["oauth"], row["pins"], now["bindings"], now["jobs"]),
                         (ident, False, was["pins"], old["bindings"], old["jobs"]))
        self.assertEqual(creative_move.carried(), ident)
        # Once: a connector the person removed does not come back at the next start.
        integrations.delete_integration(ident)
        self.assertIsNone(creative_move.carry_over())
        self.assertEqual([item["name"] for item in integrations.list_integrations()], ["Plain"])
        self.assertEqual(connector_products.catalog_entry("https://mcp.higgsfield.ai/mcp")["id"], "higgsfield")

    def renewing(self):
        """A made-up sign-in server whose refresh tokens are good for one use: a second use ends the whole sign-in."""
        self.good, self.renewals = "made-up-refresh", 0

        def answer(request):
            given = dict(parse_qsl(request.content.decode()))["refresh_token"]
            if given != self.good:
                self.good = None
                return httpx2.Response(400, json={"error": "invalid_grant"})
            self.renewals += 1
            self.good = f"refresh-{self.renewals}"
            return httpx2.Response(200, json={"access_token": f"access-{self.renewals}", "refresh_token": self.good, "token_type": "Bearer", "expires_in": 3600})
        real = httpx2.AsyncClient
        one = patch.object(httpx2, "AsyncClient", lambda *args, **more: real(transport=httpx2.MockTransport(answer)))
        one.start(), self.addCleanup(one.stop)

    def late(self, where):
        """The access token is over: the next use renews it."""
        if where == "store":
            row = creative._account(SINGLE_USER, "higgsfield")
            creative._update(SINGLE_USER, "higgsfield", oauth={**row["oauth"], "expires_at": 1})
        else:
            data = integrations._load()
            data[where]["oauth"]["expires_at"] = 1
            integrations.write_json_atomic(integrations.integrations_file(), data)

    def test_there_and_back_with_refresh_tokens_that_are_good_once(self):
        self.renewing()
        self.late("store")
        self.assertEqual(asyncio.run(creative._config(SINGLE_USER))["headers"], {"Authorization": "Bearer access-1"})
        self.on()
        ident = creative_move.carry_over()
        self.late(ident)
        asyncio.run(mcp_oauth.refresh_due())
        self.assertEqual(integrations.list_mcp_servers_runtime([ident])["Higgsfield"]["headers"], {"Authorization": "Bearer access-2"})
        with self.assertRaises(ValueError):         # the old way renews nothing meanwhile
            asyncio.run(creative._config(SINGLE_USER))
        app_spend._OUT.clear()
        app_spend.ended(app_spend.going_out("Higgsfield", "generate_image", {"prompt": "a fox"}), False)
        session_manager.set_integrations(self.chosen, [])       # turned off here while it was a connector
        # Switched off while Kairos runs: the old way has no sign-in yet, so it cannot use up the connector's.
        settings.update_settings(host_features={"higgsfield_connector": False})
        with self.assertRaises(ValueError):
            asyncio.run(creative._config(SINGLE_USER))
        self.assertEqual(creative_move.carry_over(), ident)     # the next start
        self.late("store")
        self.assertEqual(asyncio.run(creative._config(SINGLE_USER))["headers"], {"Authorization": "Bearer access-3"})
        item = integrations._load()[ident]
        self.assertEqual((item["enabled"], "tokens" in item["oauth"]), (False, False))
        asyncio.run(mcp_oauth.refresh_due())
        self.assertEqual((self.renewals, self.good), (3, "refresh-3"), "one place renews at a time")
        with self.assertRaisesRegex(ValueError, "may already be running"):      # the request without an answer came back too
            creative._job(SINGLE_USER, "higgsfield", "generate_image", {"prompt": "a fox"}, "pending")
        self.assertIsNone(creative_move.carry_over())
        # And on again: the same connector, with the sign-in as it is now, and off where it was turned off.
        self.on()
        self.assertEqual(creative_move.carry_over(), ident)
        self.late(ident)
        asyncio.run(mcp_oauth.refresh_due())
        self.assertEqual(integrations.list_mcp_servers_runtime([ident])["Higgsfield"]["headers"], {"Authorization": "Bearer access-4"})
        self.assertEqual(session_manager.get_session(self.chosen)["enabled_integration_ids"], [])

    def test_a_sign_in_that_is_gone_by_then_is_said(self):
        self.on()
        ident = creative_move.carry_over()
        mcp_oauth.sign_out(ident)
        settings.update_settings(host_features={"higgsfield_connector": False})
        self.assertEqual(creative_move.carry_over(), ident)
        row = creative._account(SINGLE_USER, "higgsfield")
        self.assertEqual((row["status"], row["oauth"].get("tokens")), ("Sign in to Higgsfield again", None))

    def test_creative_tools_keeps_blender_and_says_where_higgsfield_is(self):
        self.on()
        self.assertEqual([c["id"] for c in creative.catalog(SINGLE_USER)], ["blender"])
        self.assertEqual(creative.principal(self.chosen), (SINGLE_USER, []))
        self.assertTrue(addons.tool_available("creative_tools"))
        said = asyncio.run(tool_registry._creative_tools({"action": "call", "provider": "higgsfield", "name": "generate_image"}, NS(
            session_id=self.chosen, agent_id=None, turn_taint=None)))
        self.assertIn("connector of its own now", said)
        addons.change("blender", "disable")
        try:
            self.assertFalse(addons.tool_available("creative_tools"))
        finally:
            addons.change("blender", "enable")
        self.assertTrue(addons.skill_available("higgsfield-creation"))
        self.assertIn("higgsfield", [s["id"] for s in integrations.mcp_catalog()])

    def test_one_already_there_keeps_its_own_sign_in(self):
        there = integrations.create_mcp_server("My studio", "http", url="https://mcp.higgsfield.ai/mcp", auth="oauth")["id"]
        self.on()
        self.assertEqual(creative_move.carry_over(), there)
        self.assertNotIn("oauth", integrations.get_integration(there))
        self.assertEqual(session_manager.get_session(self.chosen)["enabled_integration_ids"], [there])

    def test_switched_off_while_it_runs_nothing_of_it_is_offered_or_called(self):
        """Without the price question a tool of its on Allowed would spend unasked until the next start."""
        from core import connector_modes
        self.on()
        ident = creative_move.carry_over()
        integrations.record_check(ident, tools=TOOLS)
        connector_modes.set_modes(ident, {"generate_image": "allow"})
        shown = lambda: ([name for name in integrations.list_mcp_servers_runtime([ident])], connector_modes.mode_of(integrations.get_integration(ident), "generate_image"))
        self.assertEqual(shown(), (["Higgsfield"], "allow"))
        for gone in ("higgsfield_connector", "connector_paid_calls", "chat_app_results"):
            with self.subTest(gone):
                self.on(**{gone: False})
                self.assertEqual(shown(), ([], "off"))
        self.on()
        self.assertEqual(shown(), (["Higgsfield"], "allow"))

    def stored(self):
        return {item["name"]: item["kind"] for item in json.loads(Path(integrations.integrations_file()).read_text(encoding="utf-8")).values()}

    def test_an_older_kairos_passes_over_it(self):
        """2.3.5 knows no question with the price: in Auto, or for a bot at Full, it would spend unasked. It uses only "mcp_server"."""
        self.on()
        ident = creative_move.carry_over()
        new = {"Plain": "mcp_server", "Higgsfield": integrations.SINCE_2_4}
        self.assertEqual(self.stored(), new)
        # Whatever writes these records next keeps it so, and here it is a server like any other.
        from core import connector_modes
        integrations.record_check(ident, tools=TOOLS)
        connector_modes.set_modes(ident, {"generate_image": "allow"})
        app_spend._keep(ident, lambda item: item.update(paid_seen=["generate_image"]) or True)
        self.assertEqual(self.stored(), new)
        self.assertEqual((integrations.get_integration(ident)["kind"], list(integrations.list_mcp_servers_runtime([ident]))), ("mcp_server", ["Higgsfield"]))
        self.on(higgsfield_connector=False)
        self.assertEqual(creative_move.carry_over(), ident)
        self.assertEqual(self.stored(), new, "also on the way back")

    def test_one_the_person_added_by_its_address_before_stays_theirs_everywhere(self):
        there = integrations.create_mcp_server("My studio", "http", url="https://mcp.higgsfield.ai/mcp", auth="oauth")["id"]
        self.assertEqual(self.stored()["My studio"], integrations.SINCE_2_4, "made by this Kairos")
        data = integrations._load()     # as an older one wrote it
        Path(integrations.integrations_file()).write_text(json.dumps(data), encoding="utf-8")
        self.on()
        self.assertEqual(creative_move.carry_over(), there)
        integrations.record_check(there, tools=TOOLS)
        self.assertEqual(self.stored()["My studio"], "mcp_server")

    def test_a_restore_judges_it_like_any_server(self):
        from core import restore_access
        self.on()
        ident = creative_move.carry_over()
        now = json.loads(Path(integrations.integrations_file()).read_text(encoding="utf-8"))
        now[ident].pop("enabled", None)
        restore_access._servers(now, {})
        self.assertIs(now[ident]["enabled"], False, "removed since the backup: it comes back switched off")

    def test_the_tool_store_leads_to_the_connector(self):
        row = lambda: next(one for one in addons.catalog() if one["id"] == "higgsfield")
        self.assertNotIn("connector", row())
        self.on()
        self.assertEqual(row()["connector"], "higgsfield")
        self.on(higgsfield_connector=False)
        self.assertNotIn("connector", row())

    def test_after_a_restore_or_with_the_add_on_off_nothing_is_carried(self):
        self.on()
        addons.change("higgsfield", "disable")
        try:
            self.assertIsNone(creative_move.carry_over())
        finally:
            addons.change("higgsfield", "enable")
        self.assertIsNone(creative_move.carry_over(restored=True))
        self.assertIsNone(creative_move.carry_over())
        self.assertEqual([item["name"] for item in integrations.list_integrations()], ["Plain"])


if __name__ == "__main__":
    unittest.main()
