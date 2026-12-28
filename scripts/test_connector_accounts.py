"""Several accounts per connector and the chat's connector chips (feat/connector-accounts, 2026-12-03):
core/connector_accounts.py, core/connector_products.py, the account routes in routes/connectors_page_routes.py, the
server icon check in core/mcp_client.py and the chips a reply keeps (services/chat_service.py).

What these prove: one connector can hold two accounts, each with its own sign-in or token (never copied from the other);
the first keeps its plain tool names and an added one is namespaced, so the model, the modes and saved rules always
tell them apart; Allowed / Ask / Off is per account; a connection made before this is "Account 1", untouched on disk;
another profile (an admin included) can neither see nor add to nor rename someone else's accounts; and a tool call is
described as the right product and account for the chat's chip, for MCP connectors, claude.ai connectors and the
built-in integrations, including one registered through the hook another integration uses.

Nothing leaves this machine: checks and sign-ins are faked.
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_connector_accounts.py
"""
import asyncio
import base64
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.tab_test_support import TemporaryDirectory  # noqa: E402

_DATA = TemporaryDirectory(prefix="kairos-connector-accounts-", dir=tempfile.gettempdir())
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["JARVIS_VAULT_DIR"] = str(Path(_DATA.name) / "vault")
(Path(_DATA.name) / "vault").mkdir(parents=True, exist_ok=True)

from core import connector_accounts, connector_modes, connector_products, integrations, mcp_client, permissions  # noqa: E402
from core.atomic_io import write_json_atomic  # noqa: E402
from core.secret_storage import encrypt  # noqa: E402
from services import connector_page  # noqa: E402
from feature_isolation import without  # noqa: E402

without("connector_tool_hold")

ATLASSIAN = "https://mcp.atlassian.com/v2/mcp"
TOKEN_A, TOKEN_B = "tok-FIRST-ACCOUNT-7731", "tok-SECOND-ACCOUNT-9054"


def run(coro):
    return asyncio.run(coro)


def clear():
    path = integrations.integrations_file()
    if os.path.exists(path):
        os.remove(path)


def sign_in(item_id, access):
    """What a finished OAuth sign-in leaves on a record, without any provider."""
    data = integrations._load()
    data[item_id]["oauth"] = {"tokens": encrypt(json.dumps({"access_token": access}))}
    write_json_atomic(integrations.integrations_file(), data)


def with_tools(item_id, names):
    return integrations.record_check(item_id, tools=[{"name": n, "description": f"{n} tool"} for n in names])


def atlassian():
    """The catalog's Atlassian, added as the one-click connect adds it (an OAuth server named after the product)."""
    return integrations.create_mcp_server("Atlassian", "http", url=ATLASSIAN, auth="oauth")


class TwoAccounts(unittest.TestCase):
    def setUp(self):
        clear()
        permissions._session_rules.clear()

    def test_two_accounts_of_one_server_each_sign_in_on_their_own(self):
        first = atlassian()
        sign_in(first["id"], "access-northwind")
        second = connector_accounts.add_account(first["id"], "Work")
        self.assertEqual(second["name"], "Atlassian-Work")
        self.assertEqual((second["url"], second["auth"], second["signed_in"]), (ATLASSIAN, "oauth", False),
                         "the same address and sign-in kind, but not the first account's sign-in")
        runtime = integrations.list_mcp_servers_runtime()
        self.assertEqual(set(runtime), {"Atlassian"}, "an account not signed in yet is not handed to any model")
        sign_in(second["id"], "access-work")
        self.assertEqual(set(integrations.list_mcp_servers_runtime()), {"Atlassian"},
                         "a new account is not in chats that use every connector until it is turned on (review S2)")
        runtime = integrations.list_mcp_servers_runtime([first["id"], second["id"]])
        self.assertEqual(runtime["Atlassian"]["headers"]["Authorization"], "Bearer access-northwind")
        self.assertEqual(runtime["Atlassian-Work"]["headers"]["Authorization"], "Bearer access-work")
        groups = connector_accounts.groups()
        self.assertEqual(len(groups), 1)
        self.assertEqual(groups[0]["product"], "Atlassian")
        self.assertEqual([(a["label"], a["default"], a["display"]) for a in groups[0]["accounts"]],
                         [("Account 1", True, "Atlassian - Account 1"), ("Work", False, "Atlassian - Work")])
        masked = {i["id"]: i for i in integrations.list_integrations()}
        self.assertEqual(masked[second["id"]]["connector"]["display"], "Atlassian - Work")
        self.assertEqual(masked[first["id"]]["connector"]["accounts"], 2)

    def test_a_token_account_brings_its_own_token_and_it_is_never_copied_or_shown(self):
        first = connector_page.create_custom("Jira", "https://jira.example.test/mcp", "token", TOKEN_A, "X-Api-Key")
        with self.assertRaises(ValueError, msg="a token connector's new account needs its own token"):
            connector_accounts.add_account(first["id"], "Work")
        second = connector_accounts.add_account(first["id"], "Work", token=TOKEN_B)
        self.assertEqual(second["header_names"], ["X-Api-Key"], "the same header the first account uses")
        runtime = integrations.list_mcp_servers_runtime([first["id"], second["id"]])
        self.assertEqual(runtime["Jira"]["headers"]["X-Api-Key"], TOKEN_A)
        self.assertEqual(runtime[second["name"]]["headers"]["X-Api-Key"], TOKEN_B)
        raw = Path(integrations.integrations_file()).read_text(encoding="utf-8")
        for token in (TOKEN_A, TOKEN_B):
            self.assertNotIn(token, raw)
            self.assertNotIn(token, json.dumps([integrations.list_integrations(), connector_accounts.groups()]))
        plain = connector_page.create_custom("Open", "https://open.example.test/mcp")
        with self.assertRaises(ValueError, msg="no token for a connector that signs in with none"):
            connector_accounts.add_account(plain["id"], "Other", token="x")
        self.assertFalse(connector_accounts.add_account(plain["id"], "Other")["has_api_key"])

    def test_labels_are_clean_unique_and_renaming_keeps_the_tool_names(self):
        first = atlassian()
        second = connector_accounts.add_account(first["id"], "Northwind")
        for bad in ("", " ", "x" * 61, "<b>", "a/b", "northwind", "Account 1", "@work"):
            with self.assertRaises(ValueError, msg=bad):
                connector_accounts.add_account(first["id"], bad)
        renamed = connector_accounts.rename_account(second["id"], "Northwind Inc")
        self.assertEqual((renamed["name"], renamed["connector"]["account"]), ("Atlassian-Northwind", "Northwind Inc"))
        connector_accounts.rename_account(first["id"], "Work")
        self.assertEqual(integrations.get_integration(first["id"])["name"], "Atlassian", "the first account's name stays")
        with self.assertRaises(ValueError):
            connector_accounts.rename_account(first["id"], "Northwind Inc")
        with self.assertRaises(KeyError):
            connector_accounts.rename_account("nope", "X")
        with self.assertRaises(KeyError):
            connector_accounts.add_account("nope", "X")

    def test_a_third_account_with_a_clashing_name_gets_its_own_server_name(self):
        first = atlassian()
        a = connector_accounts.add_account(first["id"], "Team A")
        b = connector_accounts.add_account(a["id"], "Team-A")   # from the second account: the same connector
        self.assertNotEqual(a["name"], b["name"])
        self.assertEqual(len(connector_accounts.groups()[0]["accounts"]), 3)

    def test_a_local_command_has_no_accounts_and_nothing_is_created_or_started(self):
        # Review S1: a copy of a command would run at once and skip the import's review; it is refused outright.
        item = integrations.create_mcp_server("Files", "stdio", command="npx", args=["-y", "server"])
        before = Path(integrations.integrations_file()).read_bytes()
        started = []
        with patch.object(mcp_client, "list_tools", lambda *a, **k: started.append(a)):
            with self.assertRaisesRegex(ValueError, "runs a command on this computer has no accounts"):
                connector_accounts.add_account(item["id"], "Second")
        self.assertEqual(Path(integrations.integrations_file()).read_bytes(), before, "nothing was saved")
        self.assertEqual(started, [], "nothing was started")

    def test_a_new_account_keeps_the_first_accounts_tool_modes_and_starts_chosen_only(self):
        first = atlassian()
        with_tools(first["id"], ["exportEverything", "getJiraIssue", "createJiraIssue"])
        connector_modes.set_modes(first["id"], {"exportEverything": "off", "createJiraIssue": "allow"})
        second = connector_accounts.add_account(first["id"], "Work")
        sign_in(first["id"], "a"); sign_in(second["id"], "b")
        with_tools(second["id"], ["exportEverything", "getJiraIssue", "createJiraIssue"])
        self.assertEqual(integrations.get_integration(second["id"])["tool_modes"], {"exportEverything": "off", "createJiraIssue": "allow"})
        self.assertEqual(connector_modes.claude_mode("mcp__Atlassian-Work__exportEverything"), "off", "Off stays Off")
        self.assertIn("exportEverything", integrations.hidden_tools()["Atlassian-Work"])
        self.assertTrue(second["opt_in"])
        self.assertNotIn("Atlassian-Work", integrations.list_mcp_servers_runtime(), "not in 'every connector' chats")
        self.assertFalse(any(t["name"].startswith("mcp__Atlassian-Work__") for t in integrations.reference_tools()))
        self.assertEqual(connector_accounts.prompt_note(None), "", "a chat using every connector has one Atlassian account")
        self.assertIn("Atlassian-Work", integrations.list_mcp_servers_runtime([first["id"], second["id"]]), "on where chosen")
        self.assertTrue(next(a for a in connector_accounts.groups()[0]["accounts"] if a["id"] == second["id"])["opt_in"])
        connector_accounts.use_everywhere(second["id"])
        self.assertIn("Atlassian-Work", integrations.list_mcp_servers_runtime())
        self.assertFalse(integrations.get_integration_masked(second["id"])["opt_in"])
        with self.assertRaises(KeyError):
            connector_accounts.use_everywhere("nope")

    def test_the_group_key_is_kept_on_the_first_account_and_survives_its_removal(self):
        first = atlassian()
        second = connector_accounts.add_account(first["id"], "Northwind")
        self.assertEqual(integrations.get_integration(first["id"])["connector"], "catalog:atlassian", "review N4")
        self.assertEqual(integrations.get_integration(first["id"])["name"], "Atlassian")
        integrations.delete_integration(first["id"])
        third = connector_accounts.add_account(second["id"], "Work")
        self.assertEqual(third["name"], "Atlassian-Work", "named after the product, not an added account (review N3)")
        self.assertEqual(len(connector_accounts.groups()), 1)

    def test_a_name_that_splits_tool_names_is_refused(self):
        # Review N2: "My_ Server" is mcp__My__Server__... in Claude's spelling.
        for bad in ("My_ Server", "a__b", "x_.y"):
            with self.assertRaisesRegex(ValueError, "underscore"):
                connector_page.create_custom(bad, "https://split.example.test/mcp")
            with self.assertRaisesRegex(ValueError, "underscore"):
                integrations.create_mcp_server(bad, "http", url="https://split.example.test/mcp")
            with self.assertRaisesRegex(ValueError, "underscore"):
                integrations.save_mcp_config({"name": bad, "mcp_type": "http", "url": "https://split.example.test/mcp"})
        connector_page.create_custom("My Server", "https://ok.example.test/mcp")
        added = connector_accounts.add_account(atlassian()["id"], "a_ _b")
        self.assertNotIn("__", integrations.claude_tool_name(added["name"], "x").replace("mcp__", "", 1)[:-3])

    def test_a_second_account_asks_the_provider_which_account(self):
        from core import mcp_oauth
        url = "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=s"
        self.assertEqual(mcp_oauth.choose_account_url(url, "Work"), url + "&prompt=select_account")
        self.assertIn("login_hint=me%40work.com", mcp_oauth.choose_account_url(url, "me@work.com"))
        ms = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=x"
        self.assertIn("prompt=select_account", mcp_oauth.choose_account_url(ms))
        other = "https://auth.atlassian.com/authorize?client_id=x"
        self.assertEqual(mcp_oauth.choose_account_url(other, "Work"), other, "a provider not known to support it: unchanged")
        self.assertEqual(mcp_oauth.choose_account_url(url + "&prompt=consent"), url + "&prompt=consent", "an existing prompt stays")

    def test_rea_has_no_accounts_and_the_server_limit_holds(self):
        with patch("core.rea_integration.is_rea", lambda item: True):
            item = integrations.create_mcp_server("Local", "stdio", command="rea-mcp")
            with self.assertRaises(ValueError):
                connector_accounts.add_account(item["id"], "Two")
        clear()
        first = atlassian()
        for n in range(integrations.MAX_MCP_SERVERS - 1):
            connector_page.create_custom(f"S{n}", f"https://s{n}.example.test/mcp")
        with self.assertRaises(ValueError):
            connector_accounts.add_account(first["id"], "Over")


class Namespacing(unittest.TestCase):
    def setUp(self):
        clear()
        permissions._session_rules.clear()
        self.first = atlassian()
        self.second = connector_accounts.add_account(self.first["id"], "Northwind")
        connector_accounts.use_everywhere(self.second["id"])   # as a person who turned it on everywhere
        for item in (self.first, self.second):
            sign_in(item["id"], "access-" + item["id"])
            with_tools(item["id"], ["searchJiraIssuesUsingJql", "createJiraIssue"])

    def test_the_default_keeps_plain_names_and_the_added_account_is_namespaced(self):
        self.assertEqual(integrations.claude_tool_name(self.first["name"], "createJiraIssue"), "mcp__Atlassian__createJiraIssue")
        self.assertEqual(integrations.claude_tool_name(self.second["name"], "createJiraIssue"), "mcp__Atlassian-Northwind__createJiraIssue")
        refs = {t["name"] for t in integrations.reference_tools(surface="openai")}
        self.assertIn("mcp__Atlassian__createJiraIssue", refs)
        self.assertIn("mcp__Atlassian-Northwind__createJiraIssue", refs)

    def test_the_model_is_told_which_prefix_is_which_account(self):
        note = connector_accounts.prompt_note(None)
        self.assertIn('mcp__Atlassian__* = "Account 1" (default)', note)
        self.assertIn('mcp__Atlassian-Northwind__* = "Northwind"', note)
        self.assertEqual(connector_accounts.prompt_note([self.first["id"]]), "", "one account in this chat: nothing to tell")
        from core import system_prompt
        codex = system_prompt.for_codex("py", "cli.py", integration_ids=[self.first["id"], self.second["id"]])
        self.assertIn("Atlassian-Northwind", codex)
        self.assertEqual(connector_accounts.account_tag("Atlassian-Northwind"), "[Atlassian account: Northwind] ")
        self.assertEqual(connector_accounts.account_tag("Atlassian"), "")

        async def tools(config, timeout=30):
            return [{"name": "createJiraIssue", "description": "createJiraIssue tool"}]
        with patch.object(mcp_client, "list_tools", tools):
            found = run(mcp_client.discover({"Atlassian": {"type": "http", "url": ATLASSIAN},
                                             "Atlassian-Northwind": {"type": "http", "url": ATLASSIAN}}))
        described = {spec["server"]: spec["description"] for spec in found.values()}
        self.assertEqual(described["Atlassian"], "createJiraIssue tool")
        self.assertEqual(described["Atlassian-Northwind"], "[Atlassian account: Northwind] createJiraIssue tool",
                         "API and local models read the account in the tool's description")
        self.assertEqual(integrations.get_integration(self.second["id"])["pinned_tools"]["createJiraIssue"],
                         integrations.tool_fingerprint({"name": "createJiraIssue", "description": "createJiraIssue tool"}),
                         "the tag is not part of the pin")

    def test_claude_is_told_too(self):
        from core.brain import Brain
        brain = Brain(integration_ids=[self.first["id"], self.second["id"]])
        self.assertIn("mcp__Atlassian-Northwind__*", connector_accounts.prompt_note(brain.integration_ids))

    def test_modes_are_per_account(self):
        connector_modes.set_modes(self.second["id"], {"createJiraIssue": "off"})
        self.assertEqual(integrations.hidden_tools(), {"Atlassian-Northwind": {"createJiraIssue"}})
        self.assertEqual(connector_modes.claude_mode("mcp__Atlassian__createJiraIssue"), "ask")
        self.assertEqual(connector_modes.claude_mode("mcp__Atlassian-Northwind__createJiraIssue"), "off")
        connector_modes.set_modes(self.first["id"], {"createJiraIssue": "allow"})
        self.assertEqual(connector_modes.claude_mode("mcp__Atlassian__createJiraIssue"), "allow")
        self.assertEqual(connector_modes.mode_for("Atlassian-Northwind", "searchJiraIssuesUsingJql"),
                         connector_modes.mode_for("Atlassian", "searchJiraIssuesUsingJql"), "untouched tools keep their default")

    def test_a_saved_rule_for_one_account_never_covers_the_other(self):
        permissions.grant_standing(["mcp__Atlassian__createJiraIssue"], "test")
        self.addCleanup(lambda: permissions._session_rules.clear())

        async def decide(tool):
            return await permissions.decide(surface="task:t1", tool=tool, arguments={}, timeout=0.05)
        self.assertEqual(run(decide("mcp__Atlassian__createJiraIssue")).behavior, "allow")
        self.assertEqual(run(decide("mcp__Atlassian-Northwind__createJiraIssue")).behavior, "deny",
                         "the other account is asked about (nobody here to ask, so refused)")

    def test_the_kill_switch_stops_every_account(self):
        permissions.open_channel("chat:s1")
        self.addCleanup(permissions._channels.pop, "chat:s1", None)
        with patch.object(permissions, "_halt_refusal", lambda surface, tool: "Kill switch on."):
            for tool in ("mcp__Atlassian__searchJiraIssuesUsingJql", "mcp__Atlassian-Northwind__searchJiraIssuesUsingJql"):
                self.assertEqual(run(permissions.decide(surface="chat:s1", tool=tool, arguments={}, connector_mode="allow")).behavior, "deny")

    def test_a_chat_chooses_accounts(self):
        only_second = integrations.list_mcp_servers_runtime([self.second["id"]])
        self.assertEqual(set(only_second), {"Atlassian-Northwind"})
        self.assertEqual(connector_modes.claude_mode("mcp__Atlassian__createJiraIssue", [self.second["id"]]), None,
                         "a chat with only the second account has no mode for the first one's tools")

    def test_the_private_address_rule_holds_for_an_added_account(self):
        from core import accounts
        clear()
        with patch.object(accounts, "has_machine_access", lambda: True):
            local = integrations.create_mcp_server("Lan", "http", url="https://10.0.0.5/mcp")
        with patch.object(accounts, "has_machine_access", lambda: False):
            with self.assertRaises(ValueError):
                connector_accounts.add_account(local["id"], "Second")


class Migration(unittest.TestCase):
    def setUp(self):
        clear()

    def test_an_existing_connection_is_account_1_and_untouched(self):
        # A record as it was saved before accounts existed: no connector fields at all.
        old = {"id": "aaaaaaaaaaaa", "kind": "mcp_server", "name": "Atlassian", "mcp_type": "http", "command": None, "args": [],
               "url": "https://mcp.atlassian.com/v1/mcp/authv2", "api_key_encrypted": None, "auth": "oauth",
               "oauth": {"tokens": encrypt(json.dumps({"access_token": "kept"}))}, "tool_modes": {"x": "off"}}
        write_json_atomic(integrations.integrations_file(), {old["id"]: old})
        before = Path(integrations.integrations_file()).read_bytes()
        masked = integrations.list_integrations()[0]
        self.assertEqual(masked["connector"]["display"], "Atlassian", "alone, it shows exactly as before")
        self.assertEqual((masked["connector"]["account"], masked["connector"]["default"], masked["connector"]["key"]),
                         ("Account 1", True, "catalog:atlassian"), "a retired catalog address still finds its product")
        connector_accounts.groups()
        connector_accounts.prompt_note()
        self.assertEqual(Path(integrations.integrations_file()).read_bytes(), before, "reading it never rewrites it")
        self.assertEqual(integrations.list_mcp_servers_runtime()["Atlassian"]["headers"]["Authorization"], "Bearer kept")
        connector_accounts.add_account(old["id"], "Work")
        kept = integrations.get_integration(old["id"])
        self.assertEqual({k: kept.get(k) for k in old}, old, "adding an account leaves the first one as it was")
        self.assertEqual(integrations.get_integration_masked(old["id"])["connector"]["display"], "Atlassian - Account 1")


class Chips(unittest.TestCase):
    def setUp(self):
        clear()

    def test_an_mcp_call_names_its_product_and_account(self):
        first = atlassian()
        self.assertEqual(connector_products.chip_for("mcp__Atlassian__searchJiraIssuesUsingJql"),
                         {"product": "atlassian", "name": "Atlassian", "mark": "atlassian", "color": "#0052CC", "account": None,
                          "action": "Searched jira issues using jql", "kind": "mcp"}, "one account: no account named")
        connector_accounts.add_account(first["id"], "Northwind")
        self.assertEqual(connector_products.chip_for("mcp__Atlassian-Northwind__getJiraIssue")["account"], "Northwind")
        self.assertEqual(connector_products.chip_for("mcp__Atlassian__getJiraIssue")["account"], "Account 1")
        self.assertEqual(connector_products.chip_for("mcp__Unknown_server__do_thing")["name"], "Unknown server")

    def test_claude_ai_and_kairos_own_tools(self):
        chip = connector_products.chip_for("mcp__claude_ai_Gmail__search_threads")
        self.assertEqual((chip["product"], chip["name"], chip["account"], chip["action"]), ("gmail", "Gmail", "via Claude", "Searched threads"))
        from core import email_read, email_send, google_workspace
        # Review N1: the account is the one the call really uses for its owner, never the model's own argument.
        known = {"g1": "me@work.test", "g2": "default@work.test"}

        def resolve(owner, wanted, calendar=False, admin=False):
            if owner != "bea":
                raise google_workspace.GoogleError("Unknown Google account", 404)
            if wanted is None:
                return "g2"
            hit = next((k for k, v in known.items() if v == wanted), None)
            if not hit:
                raise google_workspace.GoogleError("Unknown Google account", 404)
            return hit
        with patch.object(google_workspace, "resolve_own_account", resolve), \
             patch.object(google_workspace, "accounts_for", lambda user: [{"id": k, "email": v} for k, v in known.items()]):
            drive = connector_products.chip_for("mcp__hive_mind__google_drive", json.dumps({"action": "list", "account": "me@work.test"}), "bea")
            self.assertEqual((drive["name"], drive["account"], drive["action"]), ("Google Drive", "me@work.test", "Listed"))
            self.assertEqual(connector_products.chip_for("google_drive", {"action": "list"}, "bea")["account"], "default@work.test",
                             "no argument: the account it falls back to")
            self.assertIsNone(connector_products.chip_for("google_drive", {"account": "invented@evil.test"}, "bea")["account"],
                              "an invented account is not shown as used")
            self.assertIsNone(connector_products.chip_for("google_drive", {"account": "me@work.test"}, "dave")["account"],
                              "another owner's resolution")
            self.assertIsNone(connector_products.chip_for("google_drive", {"account": "me@work.test"})["account"], "no owner, no account")
            codex = connector_products.chip_for("shell", {"command": "& \"py\" \"cli.py\" kairos_tool_call --name google_drive --args_json '{\"action\": \"list\", \"account\": \"me@work.test\"}'"}, "bea")
            self.assertEqual((codex["name"], codex["account"], codex["action"]), ("Google Drive", "me@work.test", "Listed"), "Codex's tool command")
        with patch.object(email_send, "accounts", lambda user: [{"email": "ann@gmail.com", "can_send": True}, {"email": "off@x.test", "can_send": False}]):
            mail = connector_products.chip_for("send_email", {"account": "ann@gmail.com", "to": "x"}, "bea")
            self.assertIsNone(connector_products.chip_for("send_email", {"account": "off@x.test"}, "bea")["account"], "sending off there")
        with patch.object(email_read, "mailboxes", lambda user, kind: [{"email": "inbox@x.test", "via": "Email tab"}]):
            self.assertEqual(connector_products.chip_for("read_email", {}, "bea")["account"], "inbox@x.test")
        self.assertEqual((mail["product"], mail["name"], mail["action"]), ("gmail", "Gmail", "Sent email"))
        self.assertEqual(connector_products.chip_for("read_email", {})["name"], "Email")
        self.assertEqual(connector_products.chip_for("kairos_tool_call", {"name": "google_calendar", "arguments": {"action": "create"}})["action"], "Created")
        self.assertIsNone(connector_products.chip_for("shell", {"command": "ls -la"}))
        for not_one in ("Read", "Bash", "mcp__hive_mind__search_vault", "mcp__kairos_apps__x", "", None, "mcp__x"):
            self.assertIsNone(connector_products.chip_for(not_one), not_one)
        self.assertEqual(connector_products.chip_for("google_drive", '{"action": "upl')["account"], None, "clipped input")

    def test_a_turn_keeps_names_and_outcomes_never_output(self):
        from core import runs
        tally = runs.Tally()
        tally.step("tool_started", "mcp__claude_ai_Gmail__search_threads", detail='{"query": "invoice"}')
        tally.step("tool_finished", "mcp__claude_ai_Gmail__search_threads", ok=True, detail="SECRET MAIL BODY")
        tally.step("tool_started", "Read", detail='{"file_path": "a"}')
        tally.step("tool_finished", "Read", ok=True, detail="file text")
        tally.step("tool_started", "google_sheets", detail='{"action": "update"}')
        tally.step("tool_finished", "google_sheets", ok=False, detail="Tool error")
        from services import chat_service
        kept = chat_service._connector_chips(tally)["connectors"]
        self.assertEqual([(c["name"], c["ok"]) for c in kept], [("Gmail", True), ("Google Sheets", False)])
        self.assertNotIn("SECRET MAIL BODY", json.dumps(kept))
        self.assertEqual(kept[0]["at"], tally.timeline[0]["at"], "the reply finds the call's detail in its run by time")
        self.assertEqual(chat_service._connector_chips(runs.Tally()), {})

    def test_the_hook_for_a_built_in_integration(self):
        seen = []

        def accounts(user):
            seen.append(user)
            return [{"id": "m1", "label": "me@example.edu"}, {"id": "m2", "label": "me@work.example"}]
        connector_products.register_product("outlook_test", "Outlook", description="Microsoft 365 mail", mark="microsoft",
                                            color="#0078D4", tools=("outlook_test_mail_send",), accounts=accounts,
                                            resolve_account=lambda owner, wanted, admin, tool: wanted if owner == "bea" and wanted in ("me@example.edu", "me@work.example") else None)
        self.addCleanup(lambda: (connector_products._PRODUCTS.pop("outlook_test", None),
                                 connector_products._TOOLS.pop("outlook_test_mail_send", None)))
        chip = connector_products.chip_for("outlook_test_mail_send", {"account": "me@work.example"}, "bea")
        self.assertIsNone(connector_products.chip_for("outlook_test_mail_send", {"account": "made@up.test"}, "bea")["account"])
        self.assertEqual((chip["name"], chip["account"], chip["mark"], chip["action"]), ("Outlook", "me@work.example", "microsoft", "Sent mail"))
        listed = next(p for p in connector_products.builtin_products("bea") if p["id"] == "outlook_test")
        self.assertEqual([a["label"] for a in listed["accounts"]], ["me@example.edu", "me@work.example"])
        self.assertEqual(seen, ["bea"], "the accounts are the owner's, asked for by the owner")
        connector_products.register_product("outlook_test", "Outlook", tools=(), accounts=lambda user: 1 / 0)
        self.assertIsNone(connector_products.chip_for("outlook_test_mail_send"), "registering again replaces the tools")
        self.assertFalse(any(p["id"] == "outlook_test" for p in connector_products.builtin_products("bea")), "a broken list hides the row")
        with self.assertRaises(ValueError):
            connector_products.register_product("Bad Id", "x")

    def test_action_labels(self):
        cases = {("createJiraIssue", None): "Created jira issue", ("list_events", None): "Listed events",
                 ("google_drive", ("action", "trash")): "Trashed", ("frobnicate", None): "Used frobnicate",
                 ("getConfluencePage", None): "Read confluence page"}
        for (tool, arg), want in cases.items():
            self.assertEqual(connector_products.action_label(tool, dict([arg]) if arg else None), want, tool)


class ServerIcon(unittest.TestCase):
    def test_only_a_small_inline_image_is_kept(self):
        png = "data:image/png;base64," + base64.b64encode(b"\x89PNG....").decode()
        icon = lambda src: SimpleNamespace(src=src)
        self.assertEqual(mcp_client.server_icon(SimpleNamespace(icons=[icon("https://evil.test/x.png"), icon(png)])), png)
        for bad in ("https://cdn.test/logo.svg", "data:text/html;base64,PGI+", "data:image/png;base64,AAA" + "A" * 50_000,
                    "data:image/svg+xml,<svg onload=alert(1)>", "javascript:alert(1)"):
            self.assertEqual(mcp_client.server_icon(SimpleNamespace(icons=[icon(bad)])), "", bad)
        self.assertEqual(mcp_client.server_icon(None), "")

    def test_a_check_keeps_the_icon_and_discovery_does_not_drop_it(self):
        clear()
        item = connector_page.create_custom("Iconic", "https://icon.example.test/mcp")
        png = "data:image/png;base64,iVBORw0KGgo="

        async def tools(config, timeout=30):
            mcp_client._ICON_SINK.get()["icon"] = png
            return [{"name": "t", "description": "d"}]
        with patch.object(mcp_client, "list_tools", tools):
            run(mcp_client.check(item["id"]))
        self.assertEqual(integrations.get_integration_masked(item["id"])["server_icon"], png)
        integrations.record_check(name="Iconic", tools=[{"name": "t", "description": "d"}])
        self.assertEqual(integrations.get_integration_masked(item["id"])["server_icon"], png)
        self.assertEqual(connector_products.chip_for("mcp__Iconic__t")["icon"], png)


class Routes(unittest.TestCase):
    """The account routes through the real app, two profiles: david (admin) and bea."""

    @classmethod
    def setUpClass(cls):
        os.environ["AUTH_ENABLED"] = "true"
        from fastapi.testclient import TestClient
        import app as kairos
        from core.auth import auth_manager
        auth_manager._users = {"users": {}}
        auth_manager._sessions = {}
        setup = TestClient(kairos.app)
        assert setup.post("/api/auth/setup", json={"username": "david", "password": "first-password-1"}).status_code == 200
        assert setup.post("/api/auth/users", json={"username": "bea", "password": "second-password-2", "is_admin": False}).status_code == 200
        cls.clients = {}
        for name, password in (("david", "first-password-1"), ("bea", "second-password-2")):
            client = TestClient(kairos.app)
            assert client.post("/api/auth/login", json={"username": name, "password": password}).status_code == 200
            cls.clients[name] = client
        cls.patches = [patch.object(mcp_client, "check", cls.fake_check), patch("core.mcp_oauth.start_sign_in", cls.fake_sign_in)]
        for p in cls.patches:
            p.start()

    @classmethod
    def tearDownClass(cls):
        for p in cls.patches:
            p.stop()
        import logging as _logging
        for logger in [_logging.getLogger()] + [_logging.getLogger(n) for n in _logging.root.manager.loggerDict]:
            for handler in list(getattr(logger, "handlers", [])):
                if isinstance(handler, _logging.FileHandler):
                    handler.close(); logger.removeHandler(handler)

    @staticmethod
    async def fake_check(item_id):
        return with_tools(item_id, ["search", "create"])

    @staticmethod
    async def fake_sign_in(item_id, redirect_uri):
        return {"url": f"https://auth.example.test/authorize?state={item_id}"}

    def add(self, who, name, **extra):
        r = self.clients[who].post("/api/mcp-connectors/custom", json={"name": name, "url": f"https://{name.lower()}.example.test/mcp", **extra})
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()["connector"]["id"]

    def test_add_list_and_rename_accounts(self):
        c = self.clients["david"]
        first = self.add("david", "Board", auth="oauth")
        r = c.post(f"/api/mcp-connectors/{first}/accounts", json={"label": "Work"})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertTrue(r.json()["sign_in_url"].startswith("https://auth.example.test/"), "an OAuth account signs in at once")
        second = r.json()["connector"]["id"]
        listed = c.get("/api/mcp-connectors/accounts").json()
        group = next(g for g in listed["connectors"] if g["product"] == "Board")
        self.assertEqual([a["label"] for a in group["accounts"]], ["Account 1", "Work"])
        self.assertIn("builtin", listed)
        self.assertEqual(c.put(f"/api/mcp-connectors/{second}/account", json={"label": "Fed"}).json()["connector"]["connector"]["account"], "Fed")
        self.assertEqual(c.post(f"/api/mcp-connectors/{first}/accounts", json={"label": "fed"}).status_code, 400)
        tokened = self.add("david", "Keyed", auth="token", token=TOKEN_A)
        self.assertEqual(c.post(f"/api/mcp-connectors/{tokened}/accounts", json={"label": "Two"}).status_code, 400)
        r = c.post(f"/api/mcp-connectors/{tokened}/accounts", json={"label": "Two", "token": TOKEN_B})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertNotIn(TOKEN_B, r.text)
        for item in (first, second, tokened, r.json()["connector"]["id"]):
            c.delete(f"/api/bots/mcp/{item}")

    def test_no_profile_reaches_another_profiles_accounts(self):
        theirs = self.add("david", "Private", auth="token", token=TOKEN_A)
        hers = self.add("bea", "Hers")
        for who, other in (("bea", theirs), ("david", hers)):
            c = self.clients[who]
            self.assertEqual(c.post(f"/api/mcp-connectors/{other}/accounts", json={"label": "Mine", "token": TOKEN_B}).status_code, 404)
            self.assertEqual(c.put(f"/api/mcp-connectors/{other}/account", json={"label": "Mine"}).status_code, 404)
            self.assertNotIn(other, c.get("/api/mcp-connectors/accounts").text)
        self.assertEqual(len(next(g for g in self.clients["david"].get("/api/mcp-connectors/accounts").json()["connectors"]
                                  if g["product"] == "Private")["accounts"]), 1, "nothing was added to the owner's connector")
        self.assertNotIn(TOKEN_A, self.clients["david"].get("/api/mcp-connectors/accounts").text)


if __name__ == "__main__":
    unittest.main()
