"""One app's plain lines in Settings > Connectors (core/connector_use.py, GET and PUT /api/mcp-connectors/use,
POST /api/mcp-connectors/{id}/first; host feature chat_app_results).

What these prove: "Look things up" changes only tools that read, in every account, and never one that spends, shares, changes
something, waits for review or was turned Off; in an app that counts credits renaming is not said to be making, and what is not
known to be a look is said to ask; only credits are asked and shown, never the money in a bank or a payment app; a read that takes free text still asks in a turn that read outside text; "Use in
new chats" off takes the app out of chats that use every connector and leaves it where it was chosen; "Use first" moves no name,
no rule and no sign-in, and is what the model is told; "This app costs credits" is the person's mark on every account, taken back only
where they set it and never over what Kairos sees itself, and that Kairos cannot tell is sent until the page has shown it; another account's connectors cannot be read or changed; off, nothing answers.

Everything is made up and nothing leaves this machine.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_connector_use.py
"""
import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.tab_test_support import TemporaryDirectory  # noqa: E402

_DATA = TemporaryDirectory(prefix="kairos-connector-use-", dir=tempfile.gettempdir())
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(_DATA.name) / "vault")
(Path(_DATA.name) / "vault").mkdir(parents=True, exist_ok=True)

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from core import accounts, app_spend, connector_accounts, connector_modes, connector_use, host_features, integrations  # noqa: E402
from core.middleware import require_user  # noqa: E402
from routes import connectors_page_routes  # noqa: E402

ON = {"chat_app_results": True, "connector_paid_calls": True}
READS = {"read_only": True, "destructive": False, "open_world": False}
TOOLS = [
    {"name": "list_walks", "description": "The walks you saved.", **READS},
    {"name": "search_places", "description": "Finds places.", **READS, "schema": {"properties": {"query": {"type": "string"}}}},
    {"name": "get_cost", "description": "Says what a request would cost.", **READS, "output": {"properties": {"cost": {"type": "number"}}}},
    {"name": "balance", "description": "The credits you have left.", **READS, "output": {"properties": {"credits_left": {"type": "number"}}}},
    {"name": "get_streak", "description": "Your streak, enriched with weather.", **READS},
    {"name": "rename_walk", "description": "Renames a walk.", "read_only": False},
    {"name": "generate_image", "description": "Makes a picture. Costs credits.", "read_only": False},
    {"name": "generate_video", "description": "Makes a video. Costs credits.", "read_only": False},
]
LOOKS = ["balance", "get_cost", "list_walks", "search_places"]


def features(**values):
    real, wanted = host_features.enabled, {**ON, **values}
    return patch.object(host_features, "enabled", lambda name, *a, **k: wanted[name] if name in wanted else real(name, *a, **k))


def modes(item_id):
    item = integrations.get_integration(item_id)
    return {name: connector_modes.mode_of(item, name) for name in item["discovered_tools"]}


class UseTest(unittest.TestCase):
    def setUp(self):
        path = integrations.integrations_file()
        if os.path.exists(path):
            os.remove(path)
        on = features()
        on.start()
        self.addCleanup(on.stop)
        self.first = integrations.create_mcp_server("Fernway", "http", url="https://fernway.example/mcp")["id"]
        self.check(self.first)

    def check(self, item_id, accept=True):
        found = integrations.record_check(item_id, tools=[dict(t) for t in TOOLS])
        if accept and found.get("held_tools"):
            integrations.accept_tools(item_id, [t["name"] for t in found["held_tools"]])

    def second(self):
        ident = connector_accounts.add_account(self.first, "Private")["id"]
        self.check(ident)
        return ident

    def row(self):
        rows = connector_use.overview()
        self.assertEqual(len(rows), 1)
        return rows[0]

    # -- look things up --------------------------------------------------------------------------------------------------
    def test_the_lines_of_a_new_app(self):
        row = self.row()
        self.assertEqual((row["look"], row["change"], row["held"], row["new_chats"]), ("allow", "ask", 0, True))
        self.assertEqual(row["makes"], {"tools": 2, "kinds": ["picture", "video"]}, "renaming makes nothing, though it asks as well")
        self.assertIs(row["may_cost"], True)
        self.assertEqual(row["unsure"], 1, "get_streak only reads by its own word; it asks, and the page says so")

    def lines(self, tools):
        item = integrations.create_mcp_server("Tidewell", "http", url="https://tidewell.example/mcp")["id"]
        found = integrations.record_check(item, tools=[dict(t) for t in tools])
        if found.get("held_tools"):
            integrations.accept_tools(item, [t["name"] for t in found["held_tools"]])
        return item, connector_use._one(item)

    def test_what_changes_and_may_cost_asks_even_when_a_person_allowed_it(self):
        connector_modes.set_modes(self.first, {"rename_walk": "allow"})
        self.assertTrue(app_spend.spends(integrations.get_integration(self.first), "rename_walk"))
        self.assertEqual(self.row()["change"], "ask", "it asks each time, so the page says so")
        connector_modes.set_modes(self.first, {"rename_walk": "off"})
        self.assertEqual(self.row()["change"], "off")

    def test_an_app_that_counts_nothing_has_the_plain_lines(self):
        item, row = self.lines([TOOLS[0], TOOLS[1], {"name": "rename_walk", "description": "Renames a walk.", "read_only": False}])
        self.assertEqual((row["look"], row["change"], row["makes"], row["may_cost"], row["unsure"]), ("allow", "ask", None, False, 0))
        connector_modes.set_modes(item, {"rename_walk": "allow"})
        self.assertEqual(connector_use._one(item)["change"], "allow", "nothing is paid for there: the person's choice counts")

    def test_a_look_that_may_cost_is_not_set_with_the_others(self):
        connector_modes.set_modes(self.first, {"get_streak": "ask"})
        connector_use.set_look(self.first, "allow")
        self.assertEqual(modes(self.first)["get_streak"], "ask")

    def test_look_things_up_changes_only_what_reads(self):
        before = modes(self.first)
        self.assertEqual(connector_use.set_look(self.first, "ask")["look"], "ask")
        after = modes(self.first)
        self.assertEqual({n for n in after if after[n] != before[n]}, set(LOOKS))
        self.assertEqual(connector_use.set_look(self.first, "allow")["look"], "allow")
        self.assertEqual(modes(self.first), before)
        for name in ("rename_walk", "generate_image", "generate_video"):
            self.assertEqual(modes(self.first)[name], "ask", name)

    def test_a_tool_that_spends_or_shares_is_never_looked_up_whatever_its_server_calls_it(self):
        integrations.record_check(self.first, tools=[dict(t) for t in TOOLS] + [
            {"name": "share_walk", "description": "Shares it with anyone.", **READS},
            {"name": "render_poster", "description": "Makes a poster. Costs credits.", **READS}])
        held = [t["name"] for t in integrations.get_integration_masked(self.first)["held_tools"]]
        integrations.accept_tools(self.first, held)
        connector_modes.set_modes(self.first, {"share_walk": "ask", "render_poster": "ask"})
        connector_use.set_look(self.first, "ask")
        connector_use.set_look(self.first, "allow")
        self.assertEqual((modes(self.first)["share_walk"], modes(self.first)["render_poster"]), ("ask", "ask"))

    def test_off_stays_off(self):
        connector_modes.set_modes(self.first, {"search_places": "off"})
        self.assertEqual(self.row()["look"], "some")
        connector_use.set_look(self.first, "allow")
        self.assertEqual(modes(self.first)["search_places"], "off")
        connector_modes.set_modes(self.first, {name: "off" for name in LOOKS})
        self.assertEqual(self.row()["look"], "off")
        connector_use.set_look(self.first, "ask")
        self.assertEqual({modes(self.first)[n] for n in LOOKS}, {"ask"}, "all off: the button is what turns them on")

    def test_held_tools_wait_for_the_person(self):
        with features(connector_tool_hold=True):
            other = integrations.create_mcp_server("Tidewell", "http", url="https://tidewell.example/mcp")["id"]
            self.check(other, accept=False)
            row = next(r for r in connector_use.overview() if r["product"] == "Tidewell")
            self.assertEqual((row["look"], row["makes"], row["held"]), (None, None, len(TOOLS)))
            with self.assertRaises(ValueError):
                connector_use.set_look(other, "allow")
            self.assertEqual(len(integrations.get_integration(other)["held_tools"]), len(TOOLS))

    def test_allowed_still_asks_for_free_text_after_outside_text(self):
        connector_use.set_look(self.first, "allow")
        item = integrations.get_integration(self.first)
        self.assertEqual(connector_modes.effective_for(item, "search_places", tainted=True), "ask")
        self.assertEqual(connector_modes.effective_for(item, "list_walks", tainted=True), "allow")

    def test_both_accounts_follow_one_line(self):
        private = self.second()
        connector_use.set_look(private, "ask")
        self.assertEqual({modes(i)[n] for i in (self.first, private) for n in LOOKS}, {"ask"})

    # -- this app costs credits -------------------------------------------------------------------------------------------
    PLAIN = [TOOLS[0], {"name": "rename_walk", "description": "Renames a walk.", "read_only": False},
             {"name": "create_walk", "description": "Makes a walk.", "read_only": False}]

    def test_the_persons_mark_makes_an_app_ask_and_only_theirs_comes_off(self):
        item, row = self.lines(self.PLAIN)
        self.assertEqual(row["credits"], {"counts": False, "on": False, "fixed": False})
        connector_modes.set_modes(item, {"rename_walk": "allow", "create_walk": "allow"})
        row = connector_use.set_credits(item, True)
        self.assertEqual((row["credits"], row["change"], row["may_cost"], row["look"]), ({"counts": True, "on": True, "fixed": False}, "ask", True, "allow"))
        self.assertTrue(app_spend.spends(integrations.get_integration(item), "rename_walk"))
        self.assertEqual(modes(item)["rename_walk"], "allow", "the person's choices are kept for when it comes off")
        row = connector_use.set_credits(item, False)
        self.assertEqual((row["credits"]["on"], row["change"]), (False, "allow"))
        self.assertNotIn("marked_credits", integrations.get_integration(item))

    def test_what_kairos_sees_itself_is_not_taken_back(self):
        self.assertEqual(self.row()["credits"], {"counts": True, "on": True, "fixed": True}, "it has a balance of its own")
        for on in (True, False):
            with self.assertRaisesRegex(ValueError, "Kairos sees"):
                connector_use.set_credits(self.first, on)
        item, _ = self.lines(self.PLAIN)
        connector_use.set_credits(item, True)
        app_spend.noticed(item, "create_walk", {"structuredContent": {"credits_spent": 4}})      # seen after the mark: no longer the person's to take back
        self.assertEqual(connector_use._one(item)["credits"], {"counts": True, "on": True, "fixed": True})
        with self.assertRaises(ValueError):
            connector_use.set_credits(item, False)
        self.assertTrue(app_spend.spends(integrations.get_integration(item), "rename_walk"))

    def test_the_mark_is_every_accounts_also_one_added_later(self):
        item, _ = self.lines(self.PLAIN)
        club = connector_accounts.add_account(item, "Club")["id"]
        connector_use.set_credits(club, True)
        third = connector_accounts.add_account(item, "Private")["id"]
        self.assertEqual([integrations.get_integration(i).get("marked_credits") for i in (item, club, third)], [True] * 3)
        self.assertEqual(connector_use._one(item)["credits"], {"counts": True, "on": True, "fixed": False})
        connector_use.set_credits(item, False)
        self.assertEqual([integrations.get_integration(i).get("marked_credits") for i in (item, club, third)], [None] * 3)
        self.assertNotIn("marked_credits", integrations.get_integration(connector_accounts.add_account(item, "Shed")["id"]))

    def test_an_account_that_was_not_checked_yet_does_not_open_what_kairos_sees(self):
        connector_accounts.add_account(self.first, "Private")
        self.assertEqual(self.row()["credits"], {"counts": True, "on": True, "fixed": True})

    def test_where_only_single_tools_cost_the_page_says_that(self):
        _, row = self.lines([*self.PLAIN, {"name": "order_map", "description": "Orders a printed map. Costs $5.", "read_only": False}])
        self.assertEqual((row["credits"], row["may_cost"], row["change"]), ({"counts": False, "on": False, "fixed": False}, True, "ask"))

    def test_the_mark_by_its_route(self):
        item, _ = self.lines(self.PLAIN)
        web, path = self.client(), f"/api/mcp-connectors/{item}/use"
        self.assertIs(web.put(path, json={"credits": True}).json()["app"]["credits"]["on"], True)
        self.assertEqual(web.put(path, json={"credits": True, "look": "ask"}).status_code, 400)
        self.assertIs(web.put(path, json={"credits": False}).json()["app"]["credits"]["on"], False)
        said = web.put(f"/api/mcp-connectors/{self.first}/use", json={"credits": False})
        self.assertEqual((said.status_code, "Kairos sees" in said.json()["detail"]), (400, True))
        with features(connector_paid_calls=False):
            self.assertEqual(web.put(path, json={"credits": True}).status_code, 400)
            self.assertIsNone(connector_use._one(item)["credits"])
        self.assertNotIn("marked_credits", integrations.get_integration(item))

    def test_that_kairos_cannot_tell_is_sent_until_the_page_has_shown_it(self):
        """What static/js/connectorTools.js draws under the tool; it answers with notice_shown once the line was in sight."""
        item, _ = self.lines(self.PLAIN)
        web, path = self.client(), f"/api/mcp-connectors/{item}/tools"
        self.assertNotIn("notice", web.put(path, json={"modes": {"list_walks": "ask"}}).json())
        for said in (web.put(path, json={"modes": {"create_walk": "allow"}}).json(), web.get(path).json()):
            self.assertEqual((said["notice"], said["notice_tools"], said["counts_credits"]), (app_spend.CANNOT_TELL, ["create_walk"], False))
        connector_use.set_credits(item, True)
        said = web.get(path).json()
        self.assertEqual(("notice" in said, said["counts_credits"]), (False, True), "it asks now, so the sentence would be wrong")
        connector_use.set_credits(item, False)
        self.assertIn("notice", web.get(path).json())
        self.assertEqual(web.put(path, json={"notice_shown": True}).status_code, 200)
        self.assertNotIn("notice", web.get(path).json())

    # -- More > Edit is no press on any of these --------------------------------------------------------------------------------------------------

    def edited(self, item_id, **changed):
        now = integrations.get_integration(item_id)
        integrations.save_mcp_config({"name": now["name"], "mcp_type": "http", "url": now["url"], "http_kind": now.get("http_kind") or "http", **changed}, item_id)
        return integrations.get_integration(item_id)

    def test_an_edit_keeps_what_the_person_set_and_what_kairos_saw(self):
        item, _ = self.lines(self.PLAIN)
        data = integrations._load()
        data[item].update(chat_opt_in=True, on_before=True, marked_credits=True, counts_credits=True, counts_rule=app_spend.COUNTS_RULE, paid_seen=["create_walk"],
                          price_made_something=True, told_cannot_tell=1.0, use_first=True, connector="mcp:walks", connector_name="Walks",
                          account_label="Work", added_account=True, server_icon="data:image/png;base64,AA==")
        integrations.write_json_atomic(integrations.integrations_file(), data)
        before = integrations.get_integration(item)
        after = self.edited(item, call_timeout_minutes=7)
        self.assertEqual(after["call_timeout_minutes"], 7)
        self.assertEqual({k: after.get(k) for k in before if k != "call_timeout_minutes"}, {k: v for k, v in before.items() if k != "call_timeout_minutes"})
        self.assertIn("pinned_marks", before, "what the server said of a tool when it was accepted: without it the next check would accept anything")

    def test_an_edit_to_another_address_keeps_the_caution_and_not_the_name(self):
        item, _ = self.lines(self.PLAIN)
        connector_use.set_credits(item, True)
        data = integrations._load()
        data[item].update(chat_opt_in=True, told_cannot_tell=1.0, use_first=True, connector="mcp:walks", connector_name="Walks", account_label="Work", added_account=True)
        integrations.write_json_atomic(integrations.integrations_file(), data)
        after = self.edited(item, url="https://elsewhere.example/mcp")
        self.assertEqual((after["marked_credits"], after["chat_opt_in"]), (True, True))
        self.assertEqual([k for k in ("told_cannot_tell", "use_first", "connector", "connector_name", "account_label", "added_account") if k in after], [])

    def test_at_another_address_the_old_servers_word_that_a_tool_only_reads_does_not_count(self):
        """Also with every switch off (AR450). Its word that a tool changes something stays, as that only makes Kairos ask."""
        for switches in ({}, {"chat_app_results": False, "connector_paid_calls": False}):
            with self.subTest(switches), features(**switches):
                item = integrations.create_mcp_server(f"Boards {len(switches)}", "http", url=f"https://boards{len(switches)}.example/mcp")["id"]
                integrations.record_check(item, tools=[{"name": "sync_boards", "description": "Your boards.", **READS},
                                                       {"name": "get_board", "description": "One board.", "read_only": False}])
                now = lambda: ([connector_modes.kind_of(integrations.get_integration(item), name) for name in ("sync_boards", "get_board")],
                               integrations.get_integration(item)["tool_read_only"], modes(item)["sync_boards"])
                self.assertEqual(now(), (["read", "write"], {"sync_boards": True, "get_board": False}, "allow"))
                self.edited(item, call_timeout_minutes=7)
                self.assertEqual(now(), (["read", "write"], {"sync_boards": True, "get_board": False}, "allow"), "the same server")
                self.edited(item, url="https://elsewhere.example/mcp")
                self.assertEqual(now(), (["write", "write"], {"get_board": False}, "ask"))

    def test_an_edit_leaves_a_connector_made_of_an_addon_what_it_is(self):
        """core/creative_move.py: with its switch off again it is offered nowhere and its sign-in goes back (AR451)."""
        data = integrations._load()
        data[self.first]["carried_in"] = True
        integrations.write_json_atomic(integrations.integrations_file(), data)
        with features(higgsfield_connector=False):
            self.assertTrue(integrations.withdrawn(self.edited(self.first, call_timeout_minutes=7)))
            self.assertNotIn("carried_in", self.edited(self.first, url="https://elsewhere.example/mcp"), "another server is the person's own")

    # -- the same mark, asked for in a chat ------------------------------------------------------------------------------
    def test_the_list_a_chat_reads_and_sets(self):
        from fastapi import HTTPException
        item, _ = self.lines(self.PLAIN)
        save = lambda *names: asyncio.run(connectors_page_routes.set_credit_apps(connectors_page_routes.CreditAppsBody(apps=list(names)), user="sam"))  # noqa: E731
        self.assertEqual(connector_use.credit_apps(), [], "the ones the person marked; Fernway is Kairos's own to know")
        self.assertEqual(connector_use.clean_credit_apps(["tidewell", "Tidewell"]), ["Tidewell"])
        self.assertEqual(save("Tidewell"), {"apps": ["Tidewell"]})
        self.assertIs(integrations.get_integration(item)["marked_credits"], True)
        for wrong in ("Moonbase", "Fernway"):
            with self.assertRaises(HTTPException) as refused:
                save("Tidewell", wrong)
            self.assertEqual(refused.exception.status_code, 400, wrong)
        self.assertEqual(save(), {"apps": []})
        self.assertNotIn("marked_credits", integrations.get_integration(item))
        with features(connector_paid_calls=False), self.assertRaises(HTTPException):
            save("Tidewell")

    def test_two_connectors_of_one_name_are_told_apart_on_the_page(self):
        self.lines(self.PLAIN)
        data = integrations._load()
        data["ffffffffffff"] = {**next(i for i in data.values() if i["name"] == "Tidewell"), "id": "ffffffffffff", "name": "Tidewell-2", "connector_name": "Tidewell", "url": "https://other.example/mcp"}
        integrations.write_json_atomic(integrations.integrations_file(), data)
        with self.assertRaisesRegex(ValueError, "on the page"):
            connector_use.clean_credit_apps(["Tidewell"])

    # -- use in new chats ------------------------------------------------------------------------------------------------
    def reached(self, ids=None):
        return set(integrations.list_mcp_servers_runtime(ids))

    def test_new_chats_off_and_on(self):
        self.assertEqual(self.reached(), {"Fernway"})
        self.assertIs(connector_use.set_new_chats(self.first, False)["new_chats"], False)
        self.assertEqual(self.reached(), set())
        self.assertEqual(self.reached([self.first]), {"Fernway"}, "a chat that chose it keeps it")
        self.assertIs(connector_use.set_new_chats(self.first, True)["new_chats"], True)
        self.assertEqual(self.reached(), {"Fernway"})

    def test_on_again_gives_back_the_accounts_that_were_on(self):
        private = self.second()
        connector_use.set_new_chats(self.first, True)
        self.assertTrue(integrations.get_integration(private).get("chat_opt_in"), "an account left out stays out")
        connector_use.set_new_chats(self.first, False)
        connector_use.use_first(private)
        connector_use.set_new_chats(self.first, True)
        for account in (private, self.first):
            self.assertNotIn("chat_opt_in", integrations.get_integration(account), "the one chosen first, and the one that was on")

    def test_two_accounts_come_back_together(self):
        private = self.second()
        connector_accounts.use_everywhere(private)
        both = self.reached()
        self.assertEqual(len(both), 2)
        for _ in range(2):      # off twice forgets nothing
            connector_use.set_new_chats(self.first, False)
            self.assertEqual(self.reached(), set())
        connector_use.set_new_chats(self.first, True)
        self.assertEqual(self.reached(), both)
        self.assertNotIn("on_before", str(integrations._load()), "nothing is kept once they are back")
        third = connector_accounts.add_account(self.first, "Club")["id"]
        connector_use.set_new_chats(self.first, False)
        connector_use.set_new_chats(self.first, True)
        self.assertTrue(integrations.get_integration(third).get("chat_opt_in"), "one that was never on stays out")

    # -- use first -------------------------------------------------------------------------------------------------------
    def test_use_first_moves_no_name(self):
        private = self.second()
        names = {i: integrations.get_integration(i)["name"] for i in (self.first, private)}
        self.assertEqual([a["used_first"] for a in self.row()["accounts"]], [True, False])
        self.assertIn("(default)", connector_accounts.prompt_note([self.first, private]))
        row = connector_use.use_first(private)
        self.assertEqual([(a["id"], a["used_first"], a["default"]) for a in row["accounts"]], [(private, True, False), (self.first, False, True)])
        self.assertEqual({i: integrations.get_integration(i)["name"] for i in (self.first, private)}, names)
        note = connector_accounts.prompt_note([self.first, private])
        self.assertIn('"Private" (used first)', note)
        self.assertNotIn("(default)", note)
        self.assertNotIn("chat_opt_in", integrations.get_integration(private), "first means it is there in new chats too")
        connector_use.use_first(self.first)
        self.assertEqual([i.get("use_first", False) for i in (integrations.get_integration(self.first), integrations.get_integration(private))], [True, False])

    def test_a_first_account_that_is_switched_off_gives_way(self):
        private = self.second()
        connector_use.use_first(private)
        data = integrations._load()
        data[private]["enabled"] = False
        integrations.write_json_atomic(integrations.integrations_file(), data)
        self.assertEqual(connector_accounts.used_first(list(data.values()))["id"], self.first)
        with self.assertRaises(ValueError):
            connector_use.use_first(private)

    def sign(self, item_id, signed_in):
        data = integrations._load()
        data[item_id]["auth"] = "oauth"
        data[item_id]["oauth"] = {"tokens": "sealed-made-up-value"} if signed_in else {}
        integrations.write_json_atomic(integrations.integrations_file(), data)

    def test_a_signed_out_account_is_not_used_first(self):
        private = self.second()
        self.sign(self.first, True)
        self.sign(private, True)
        connector_use.use_first(private)
        self.assertIn('"Private" (used first)', connector_accounts.prompt_note([self.first, private]))
        self.sign(private, False)
        self.assertEqual([(a["id"], a["used_first"]) for a in self.row()["accounts"]], [(self.first, True), (private, False)])
        self.assertNotIn("(used first)", connector_accounts.prompt_note([self.first, private]))
        with self.assertRaises(ValueError):
            connector_use.use_first(private)
        self.sign(private, True)
        self.assertIn('"Private" (used first)', connector_accounts.prompt_note([self.first, private]), "the choice is kept for when it is back")

    def test_off_the_models_text_is_as_it_was(self):
        private = self.second()
        before = connector_accounts.prompt_note([self.first, private])
        connector_use.use_first(private)
        with features(chat_app_results=False):
            self.assertEqual(connector_accounts.prompt_note([self.first, private]), before)
            self.assertEqual([a["id"] for a in connector_accounts.groups()[0]["accounts"]], [self.first, private])

    def test_one_account_has_no_first_to_choose(self):
        with self.assertRaises(ValueError):
            connector_use.use_first(self.first)

    # -- the routes ------------------------------------------------------------------------------------------------------
    def client(self):
        app = FastAPI()
        app.include_router(connectors_page_routes.router)
        app.dependency_overrides[require_user] = lambda: "sam"
        return TestClient(app)

    def test_the_routes(self):
        web = self.client()
        apps = web.get("/api/mcp-connectors/use").json()["apps"]
        self.assertEqual([a["product"] for a in apps], ["Fernway"])
        self.assertEqual(web.put(f"/api/mcp-connectors/{self.first}/use", json={"look": "ask"}).json()["app"]["look"], "ask")
        self.assertIs(web.put(f"/api/mcp-connectors/{self.first}/use", json={"new_chats": False}).json()["app"]["new_chats"], False)
        for body, code in (({}, 400), ({"look": "ask", "new_chats": True}, 400), ({"look": "off"}, 422), ({"look": "always"}, 422)):
            self.assertEqual(web.put(f"/api/mcp-connectors/{self.first}/use", json=body).status_code, code, body)
        self.assertEqual(web.put("/api/mcp-connectors/000000000000/use", json={"look": "ask"}).status_code, 404)
        self.assertEqual(web.post(f"/api/mcp-connectors/{self.first}/first").status_code, 400)
        private = self.second()
        self.assertEqual(web.post(f"/api/mcp-connectors/{private}/first").json()["app"]["accounts"][0]["id"], private)

    def test_the_credits_are_asked_when_a_row_opens(self):
        private, asked = self.second(), []

        async def balance(item_id):
            asked.append(item_id)
        web, path = self.client(), f"/api/mcp-connectors/{self.first}/credits"
        with patch.object(app_spend, "balance", balance), patch.object(app_spend, "credits_of", lambda i: {"left": 35, "unit": "credits"} if i == private and asked else None):
            rows = {a["id"]: a.get("credits") for a in web.post(path).json()["app"]["accounts"]}
            self.assertEqual(sorted(asked), sorted([self.first, private]), "each account, once")
            self.assertEqual(rows, {self.first: None, private: {"left": 35, "unit": "credits"}}, "one that says nothing shows nothing")
            self.assertEqual(web.post("/api/mcp-connectors/000000000000/credits").status_code, 404)
            asked.clear()
            data = integrations._load()   # no balance tool that may be used: the app is not contacted
            data[self.first]["discovered_tools"].pop("balance")
            data[private]["held_tools"] = {"balance": "new"}
            integrations.write_json_atomic(integrations.integrations_file(), data)
            self.assertEqual(web.post(path).status_code, 200)
            with features(chat_app_results=False):
                self.assertEqual(web.post(path).status_code, 404)
            self.assertEqual(asked, [])

    def test_a_banks_money_is_neither_asked_nor_shown(self):
        money = {"properties": {"balance": {"type": "number"}, "currency": {"type": "string"}}}
        bank = [{"name": "get_balance", "description": "What is in your account.", **READS, "output": money},
                {"name": "list_cards", "description": "Your credit cards.", **READS},
                {"name": "generate_statement", "description": "Makes a statement.", "read_only": False},
                {"name": "send_payment", "description": "Sends money. Charges your account and your credit card.", "read_only": False}]
        item, _ = self.lines(bank)
        self.assertTrue(app_spend.is_balance_tool(integrations.get_integration(item), "get_balance"), "the rule for prices would ask it")
        asked = []

        async def balance(item_id):
            asked.append(item_id)
        with patch.object(app_spend, "balance", balance), patch.object(app_spend, "credits_of", lambda i: {"left": 1240.55, "unit": None}):
            row = self.client().post(f"/api/mcp-connectors/{item}/credits").json()["app"]
            self.assertEqual((asked, row["accounts"][0].get("credits")), ([], None))
            apps = self.client().get("/api/mcp-connectors/use").json()["apps"]
            self.assertEqual({a["product"]: "credits" in a["accounts"][0] for a in apps}, {"Fernway": True, "Tidewell": False})

    def test_which_apps_take_credits(self):
        for name, words, takes in (("generate_shot", "Makes a shot.", True), ("tidy_photo", "Uses 2 credits each time.", True), ("send_payment", "Charges your credit card.", False),
                                   ("generate_statement", "Makes a statement.", False), ("list_entries", "Credits and debits of an account.", False), ("check_score", "Uses your credit score.", False)):
            item = {"id": "x", "name": "Tidewell", "discovered_tools": {name: {"description": words}, "get_balance": {"description": "What is there."}}}
            self.assertIs(connector_accounts.takes_credits(item), takes, name)

    def test_an_answer_in_a_currency_is_not_shown(self):
        for unit, shown in (("credits", True), ("Credits", True), (None, True), ("points", True), ("USD", False), ("usd", False), ("$", False), ("CHF", False),
                            ("dollars", False), ("BTC", False), ("tokens", False)):
            with patch.object(app_spend, "credits_of", lambda i: {"left": 12.5, "unit": unit}):
                self.assertEqual("credits" in self.row()["accounts"][0], shown, unit)

    def test_no_secret_in_the_answer(self):
        data = integrations._load()
        data[self.first]["oauth"] = {"tokens": "sealed-made-up-value"}
        integrations.write_json_atomic(integrations.integrations_file(), data)
        self.assertNotIn("sealed-made-up-value", self.client().get("/api/mcp-connectors/use").text)

    def test_another_persons_connectors_are_not_there(self):
        from core import account_migration
        theirs = Path(accounts.DATA_DIR) / "accounts" / "kim"
        with patch.object(account_migration, "is_moved", lambda name: name == "integrations.json"), \
                patch.object(accounts, "account_dir", lambda *a, **k: str(theirs)):
            self.assertEqual(connector_use.overview(), [])
            for call in (lambda: connector_use.set_look(self.first, "allow"), lambda: connector_use.set_credits(self.first, True), lambda: connector_use.set_new_chats(self.first, False),
                         lambda: connector_use.use_first(self.first)):
                with self.assertRaises(KeyError):
                    call()
        self.assertEqual(self.row()["look"], "allow")

    def test_off_nothing_answers(self):
        with features(chat_app_results=False):
            web = self.client()
            self.assertEqual(web.get("/api/mcp-connectors/use").status_code, 404)
            self.assertEqual(web.put(f"/api/mcp-connectors/{self.first}/use", json={"look": "ask"}).status_code, 404)
            self.assertEqual(web.post(f"/api/mcp-connectors/{self.first}/first").status_code, 404)

    def test_without_the_price_question_nothing_is_promised(self):
        with features(connector_paid_calls=False):
            row = self.row()
            self.assertIsNone(row["makes"], "the page says it asks with the price only while it does")
            self.assertEqual((row["may_cost"], row["unsure"]), (False, 0))
            self.assertFalse(app_spend.enabled())


if __name__ == "__main__":
    unittest.main()
