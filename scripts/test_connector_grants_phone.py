"""The connector card answered on the owner's own paired iPhone (host feature connector_grants_on_phone, on;
routes/connector_grant_routes.py). The real app and its sign-in on a throwaway folder; made-up tasks, no model, no network.

What this proves: only a paired phone of the account the card belongs to may answer, never a browser (also not through the
public address), a paired Mac or another desktop, a model's tool token or nobody; it runs the same checks and the same Undo;
the card says which device answered; Allow is sent twice, the second time with a one-time code; and /api/connector-grants stays closed to every device, as before.
A bot's level (Full access) is raised on the computer only, and the card is no way around that (`PhoneBots`).
It also writes down what another device may already do without this card (`test_what_is_open_today`).

    .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_connector_grants_phone.py
"""
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import test_phone_api as base  # noqa: E402
from core import accounts, approval_confirm, bot_policy, host_features, integrations, phone_devices, remote_tunnel, route_access, tool_access  # noqa: E402
from services import bot_grants, connector_grants  # noqa: E402
from services.agent_service import agent_service  # noqa: E402
from services.task_service import task_service  # noqa: E402

PATH, AWAY, PUBLIC = "/api/phone/connector-grants", ("100.64.0.9", 1), "made-up-k7q2.kairos-agents.com"
FLAG = "connector_grants_on_phone"
TOKENS = {}


def setUpModule():
    base.setUpModule()
    TOKENS["ana"] = base.pair("ana", device_name="Ana's phone")[0]
    TOKENS["ben"] = base.pair("ben")[0]


tearDownModule = base.tearDownModule


def allow(client, batch, **more):
    """Allow as the iPhone app sends it: once, and again with the code of the first answer."""
    first = client.post(f"{PATH}/{batch}/apply", json=more)
    if first.status_code != 428:
        return first
    return client.post(f"{PATH}/{batch}/apply", json={**more, "confirm": first.json()["confirm"]})


class PhoneGrants(unittest.TestCase):
    def setUp(self):
        base.reset_limits()
        self.addCleanup(base.reset_limits)
        self.switch(True)
        with accounts.as_account(accounts.account_for_owner("ana")):
            self.task = task_service.create_task("Morning mail", "read", "interval", interval_seconds=3600, owner_user="ana")
            self.batch = connector_grants.plan([{"task": self.task["id"], "connectors": ["Gmail"]}], session_id="s1",
                                               owner="ana", is_admin=True)["id"]
        self.addCleanup(self.forget)

    def forget(self):
        with accounts.as_account(accounts.account_for_owner("ana")):
            task_service.delete_task(self.task["id"])

    def switch(self, on):
        flag = patch.dict(host_features.FEATURES, {FLAG: on})
        flag.start()
        self.addCleanup(flag.stop)

    def held(self):
        with accounts.as_account(accounts.account_for_owner("ana")):
            return task_service.get_task(self.task["id"]).get("allowed_connectors")

    def phone(self, name="ana"):
        return base.phone(TOKENS[name], AWAY)

    def refused(self, client, status, label):
        self.assertEqual(client.get(f"{PATH}/{self.batch}").status_code, status, label)
        for action in ("apply", "cancel", "undo"):
            self.assertEqual(client.post(f"{PATH}/{self.batch}/{action}").status_code, status, (label, action))
        self.assertIsNone(self.held(), label)
        self.assertEqual(self.phone().get(f"{PATH}/{self.batch}").json()["state"], "preview", label)

    def test_the_owners_phone_allows_and_undoes_and_the_card_names_it(self):
        self.assertEqual(self.phone().get(f"{PATH}/{self.batch}").json()["state"], "preview")
        done = allow(self.phone(), self.batch)
        self.assertEqual((done.status_code, done.json()["state"], done.json()["answered_on"]), (200, "applied", "on Ana's phone"))
        self.assertEqual(self.held(), ["Gmail"])
        # The card in the desktop window reads the same record, and a press there comes too late.
        seen = base.BROWSERS["ana"].get(f"/api/connector-grants/{self.batch}").json()
        self.assertEqual((seen["state"], seen["answered_on"]), ("applied", "on Ana's phone"))
        self.assertEqual(base.BROWSERS["ana"].post(f"/api/connector-grants/{self.batch}/apply").status_code, 409)
        back = self.phone().post(f"{PATH}/{self.batch}/undo").json()
        self.assertEqual((back["state"], back["undone_on"]), ("undone", "on Ana's phone"))
        self.assertIsNone(self.held())

    def test_allow_is_sent_twice_with_the_code(self):
        press = lambda client=None, batch=None, **body: (client or self.phone()).post(f"{PATH}/{batch or self.batch}/apply", json=body)
        first = self.phone().post(f"{PATH}/{self.batch}/apply")      # no body at all, as an older build would send it
        self.assertEqual((first.status_code, first.json()["code"], first.headers["cache-control"]), (428, "confirm_required", "no-store"))
        self.assertIsInstance(first.json()["detail"], str)
        self.assertEqual((self.held(), self.phone().get(f"{PATH}/{self.batch}").json()["state"]), (None, "preview"), "nothing is allowed yet")
        wrong = press(confirm="00000000")
        self.assertEqual((wrong.status_code, press(confirm=first.json()["confirm"]).status_code), (428, 428), "a made-up code ends the real one")
        with accounts.as_account(accounts.account_for_owner("ana")):
            other = connector_grants.plan([{"task": self.task["id"], "connectors": ["Drive"]}], session_id="s1", owner="ana", is_admin=True)["id"]
        code = press().json()["confirm"]
        self.assertEqual(press(batch=other, confirm=code).status_code, 428, "a code is for one card")
        token, device_id = base.pair("ana", device_name="Ana's second phone")
        self.addCleanup(phone_devices.revoke, "ana", device_id)
        self.assertEqual(press(base.phone(token, AWAY), confirm=code).status_code, 428, "and for one phone")
        with patch.object(approval_confirm, "TTL_SECONDS", -1):
            late = press().json()["confirm"]
        self.assertEqual(press(confirm=late).status_code, 428, "and not for long")
        self.assertIsNone(self.held())
        code = press().json()["confirm"]
        self.assertEqual((press(confirm=code).status_code, self.held()), (200, ["Gmail"]))
        self.assertEqual(press(confirm=code).status_code, 409, "answered already: no new code")
        self.assertEqual(self.phone().post(f"{PATH}/{self.batch}/undo").status_code, 200, "taking away needs none")

    def test_the_computers_press_is_named_too(self):
        near = base.browser("ana", ("127.0.0.1", 50000))
        self.assertEqual(near.post(f"/api/connector-grants/{self.batch}/apply").json()["answered_on"], "on the computer")
        self.assertEqual(self.phone().post(f"{PATH}/{self.batch}/apply").status_code, 409, "answered already")
        away = base.browser("ana", AWAY).post(f"/api/connector-grants/{self.batch}/undo")
        self.assertEqual((away.status_code, away.json()["undone_on"]), (200, "in a browser"))

    def test_the_same_check_as_on_the_computer(self):
        with accounts.as_account(accounts.account_for_owner("ana")):
            task_service.update_task(self.task["id"], as_person=True, allowed_connectors=["Drive"])
        done = allow(self.phone(), self.batch).json()
        self.assertIn("left alone", done["items"][0]["result"])
        self.assertEqual(self.held(), ["Drive"])

    def test_cancel(self):
        self.assertEqual(self.phone().post(f"{PATH}/{self.batch}/cancel").json()["state"], "cancelled")
        self.assertEqual(self.phone().post(f"{PATH}/{self.batch}/apply").status_code, 409)
        self.assertIsNone(self.held())

    def test_nobody_else(self):
        self.refused(self.phone("ben"), 404, "another account's phone")
        self.refused(base.browser(), 401, "nobody signed in")
        self.refused(base.phone("kph_made-up", AWAY), 401, "a made-up token")
        self.refused(base.BROWSERS["ana"], 403, "the owner's browser: it has the desktop address")
        self.refused(base.browser("ana", AWAY), 403, "the owner's browser on another device")
        with accounts.as_account(accounts.account_for_owner("ana")):
            token = tool_access.issue("s1", True)
        self.addCleanup(tool_access.revoke, token)
        model = base.Client(base.kairos.app, headers={"X-JARVIS-Tool-Token": token})
        self.refused(model, 401, "a model's tool token")
        self.refused(base.Client(base.kairos.app, headers={"Authorization": f"Bearer {token}"}), 401, "the same as a sign-in")

    def test_a_paired_mac_and_another_desktop_are_not_a_phone(self):
        real = phone_devices.device_for
        for kind in ("mac", "desktop"):
            with patch.object(phone_devices, "device_for", lambda request, kind=kind: {**real(request), "kind": kind}):
                for method, path in (("GET", ""), ("POST", "/apply"), ("POST", "/cancel"), ("POST", "/undo")):
                    self.assertEqual(self.phone().request(method, f"{PATH}/{self.batch}{path}").status_code, 403, (kind, path))
        self.assertIsNone(self.held())

    def test_a_browser_through_the_public_address(self):
        cookie = base.BROWSERS["ana"].cookies.get(base.SESSION_COOKIE_NAME)
        self.assertTrue(cookie)
        origin = f"https://{PUBLIC}"
        # As with two-step sign-in on: without it an administrator's session counts as nobody there (core/remote_tunnel.py, item 9).
        with patch.object(remote_tunnel, "accounts_ready", return_value=True), \
                patch.object(remote_tunnel.auth_manager, "totp_enabled", return_value=True):
            public = base.TestClient(remote_tunnel.TunnelGate(base.kairos.app, hosts=[PUBLIC]), base_url=origin, headers={
                "CF-Connecting-IP": "203.0.113.7", "Sec-Fetch-Site": "same-origin", "Origin": origin,
                "Cookie": f"__Host-{base.SESSION_COOKIE_NAME}={cookie}"})
            public.portal = base._PORTAL
            self.assertEqual(public.get("/api/tasks").status_code, 200, "signed in as the owner there, or the 403 below proves nothing")
            for path in (PATH, "/api/connector-grants"):
                self.assertEqual(public.get(f"{path}/{self.batch}").status_code, 403, path)
                self.assertEqual(public.post(f"{path}/{self.batch}/apply").status_code, 403, path)
        self.assertIsNone(self.held())

    def test_on_by_default_and_off_is_not_there(self):
        source = Path(host_features.__file__).read_text(encoding="utf-8")
        self.assertIn(f'"{FLAG}": True,', source)
        for flag in (FLAG, connector_grants.FEATURE):
            with patch.dict(host_features.FEATURES, {flag: False}):
                self.assertEqual(self.phone().get(f"{PATH}/{self.batch}").status_code, 404, flag)
                self.assertEqual(self.phone().post(f"{PATH}/{self.batch}/apply").status_code, 404, flag)
        self.assertIsNone(self.held())
        with patch.dict(host_features.FEATURES, {FLAG: False}):
            done = base.BROWSERS["ana"].post(f"/api/connector-grants/{self.batch}/apply").json()
            self.assertEqual(done["state"], "applied")
            self.assertNotIn("answered_on", done, "off: the card reads as it did")

    def test_the_desktop_address_stays_closed_to_devices(self):
        for method, path in (("GET", ""), ("POST", "/apply"), ("POST", "/cancel"), ("POST", "/undo")):
            self.assertEqual(self.phone().request(method, f"/api/connector-grants/{self.batch}{path}").status_code, 403, path)
            self.assertEqual(route_access.classify(f"/api/connector-grants/{self.batch}{path}", method), route_access.DESKTOP_ONLY)
        self.assertEqual(self.phone().post(f"{PATH}/{self.batch}/anything").status_code, 404)

    def test_what_is_open_today(self):
        """Without the card: the signed-in owner may already change a task's connectors and a bot's Access from another device."""
        with patch.dict(host_features.FEATURES, {FLAG: False}):
            changed = self.phone().patch(f"/api/tasks/{self.task['id']}", json={"allowed_connectors": ["Calendar"]})
            self.assertEqual(changed.status_code, 200, changed.text)
        self.assertEqual(self.held(), ["Calendar"])
        for method, path in (("PATCH", "/api/tasks/t1"), ("PUT", "/api/bots/b1/access")):
            self.assertTrue(phone_devices.device_may_open(path, method), path)
            self.assertTrue(route_access.allowed_on_tunnel(path, method), path)


class PhoneBots(unittest.TestCase):
    """A bot's connectors may be allowed on the phone; its level may not be raised there, by the card or beside it."""
    TOOLS = [{"name": "list_shifts", "description": "List shifts.", "schema": {}},
             {"name": "create_shift", "description": "Create a shift.", "schema": {}}]

    def setUp(self):
        base.reset_limits()
        self.addCleanup(base.reset_limits)
        flag = patch.dict(host_features.FEATURES, {FLAG: True})
        flag.start()
        self.addCleanup(flag.stop)
        self.as_ana = lambda: accounts.as_account(accounts.account_for_owner("ana"))
        with self.as_ana():
            self.server = integrations.create_mcp_server("shifts", "http", url="https://shifts.example/mcp")["id"]
            integrations.record_check(self.server, tools=self.TOOLS)
            integrations.accept_tools(self.server, [t["name"] for t in self.TOOLS])      # a new connector's are held until then
            self.bot = agent_service.create("Scout", approval_mode="ask")["id"]
            agent_service.update(self.bot, connector_tools={}, connector_scopes={}, integration_ids=[])
            bot_grants.reset_cache()
        self.addCleanup(self.forget)

    def forget(self):
        with self.as_ana():
            agent_service.delete(self.bot)
            integrations.delete_integration(self.server)
            bot_grants.reset_cache()

    def record(self):
        with self.as_ana():
            return dict(agent_service.get(self.bot))

    def level(self):
        with self.as_ana():
            return bot_policy.effective_policy(self.bot).mode

    def card(self, **more):
        with self.as_ana():
            return connector_grants.plan([{"bot": self.bot, "connectors": ["shifts"], **more}], session_id="s1", owner="ana",
                                         is_admin=True)["id"]

    def phone(self):
        return base.phone(TOKENS["ana"], AWAY)

    def test_the_card_gives_the_named_connector_and_never_a_level(self):
        before, batch = self.record(), self.card()
        self.assertEqual(self.level(), "ask")
        # What a phone sends with its press is not read: the card alone says what is given.
        done = allow(self.phone(), batch, level="write", approval_mode="full", always_allow=["shifts"])
        self.assertEqual((done.status_code, done.json()["items"][0]["result"]), (200, "done"), done.text)
        after = self.record()
        changed = {key for key in {*before, *after} if before.get(key) != after.get(key)}
        self.assertEqual(changed - {"updated_at", "revision", "grants_version"}, set(connector_grants._ACCESS) & changed)
        self.assertTrue(changed & set(connector_grants._ACCESS), "the connector was given")
        self.assertEqual(self.level(), "ask", "the bot still asks as before")
        self.assertEqual(after["connector_scopes"][self.server], "read", "read only, as the card said")
        self.assertEqual(after["connector_tools"][self.server]["tools"], ["list_shifts"])
        self.assertEqual(self.phone().post(f"{PATH}/{batch}/undo").json()["items"][0]["result"], "undone")
        self.assertEqual(self.record()["connector_tools"], {})

    def test_a_card_that_names_a_level_of_approval_cannot_be_made(self):
        for more in ({"level": "full"}, {"approval_mode": "full"}, {"always_allow": ["shifts"]}):
            with self.assertRaises(connector_grants.Refused, msg=str(more)):
                self.card(**more)

    def test_the_level_is_raised_on_the_computer_only(self):
        phone = self.phone()
        for raised in ("edits", "auto", "full", "custom"):
            self.assertEqual(phone.post(f"/api/bots-approvals/{self.bot}/mode", json={"mode": raised}).status_code, 409, raised)
            self.assertEqual(phone.patch(f"/api/agents/{self.bot}", json={"approval_mode": raised}).status_code, 409, raised)
            # Asking to raise changes nothing by itself: the desktop app's own confirmation is refused to a phone.
            asked = phone.post(f"/api/bots-approvals/{self.bot}/elevate", json={"mode": raised})
            body = {"bot_id": self.bot, "mode": raised, "revision": 0, "request_id": (asked.json() or {}).get("request_id") or "none"}
            for step in ("confirm", "activate", "commit"):
                self.assertIn(phone.post(f"/api/internal/bots-approvals/{step}", json=body).status_code, (403, 404), (raised, step))
            self.assertEqual(self.level(), "ask", raised)


if __name__ == "__main__":
    unittest.main()
