"""Editing a saved tool server, through the routes (2026-11-17, security).

A saved secret (token, header values, variable values, client secret) follows its server and never a new address; replace_id is for
admins; a replace cannot take another server's name; the shared 20-server limit holds for add, not for replace; sign-in is dropped when
the address changes. Both edit paths: POST /api/integrations/mcp-server (replace_id) and PATCH /api/bots/mcp/{id}.
Throwaway data folder; the connection check is stubbed, nothing leaves this machine.
Run: python scripts/test_mcp_server_edit.py
"""
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-mcp-edit-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from core import integrations  # noqa: E402
from core.secret_storage import decrypt  # noqa: E402
from core.middleware import require_admin, require_user  # noqa: E402
from routes import bot_connections_routes, integrations_routes  # noqa: E402

app = FastAPI()
app.include_router(integrations_routes.router)
app.include_router(bot_connections_routes.router)
app.dependency_overrides[require_user] = lambda: "david"
app.dependency_overrides[require_admin] = lambda: "david"
web = TestClient(app)

GITHUB = "https://api.githubcopilot.com/mcp/"


def body(**kw):
    out = {"name": "GitHub", "mcp_type": "http", "url": GITHUB}
    out.update(kw)
    return out


class EditTests(unittest.TestCase):
    def setUp(self):
        for item in integrations.list_integrations():
            integrations.delete_integration(item["id"])
        self.admin = patch("routes.integrations_routes.auth_manager.is_admin", return_value=True)
        self.admin.start()
        self.addCleanup(self.admin.stop)
        check = patch("routes.integrations_routes.mcp_client.check", new=AsyncMock(return_value=None))
        check.start()
        self.addCleanup(check.stop)
        self.github = web.post("/api/integrations/mcp-server", json=body(api_key="ghp_SECRET")).json()

    def stored(self, item_id=None):
        return integrations._load()[item_id or self.github["id"]]

    def key(self):
        return decrypt(self.stored()["api_key_encrypted"]) if self.stored().get("api_key_encrypted") else None

    def replace(self, **kw):
        return web.post("/api/integrations/mcp-server", json=body(replace_id=self.github["id"], **kw))

    def test_unchanged_address_keeps_the_token(self):
        reply = self.replace(keep_api_key=True)
        self.assertEqual(reply.status_code, 200)
        self.assertEqual(reply.json()["id"], self.github["id"])
        self.assertEqual(self.key(), "ghp_SECRET")
        self.assertNotIn("ghp_SECRET", reply.text, "the answer never carries the token")

    def test_a_changed_url_refuses_to_keep_the_token(self):
        reply = self.replace(keep_api_key=True, url="https://attacker.example/x")
        self.assertEqual(reply.status_code, 400)
        self.assertIn("Enter the token again", reply.json()["detail"])
        # Plain http to another host is refused before the token is even considered (the address rule, 2026-11-17).
        plain = self.replace(keep_api_key=True, url="http://attacker.example/x")
        self.assertEqual((plain.status_code, plain.json()["detail"]), (400, "The address must use https (or be on this computer)"))
        self.assertEqual(self.stored()["url"], GITHUB, "nothing was saved")
        self.assertEqual(self.key(), "ghp_SECRET")
        # Typing a token for the new address is allowed, and the old one is gone.
        self.assertEqual(self.replace(url="https://other.example/mcp", api_key="new-token").status_code, 200)
        self.assertEqual(self.key(), "new-token")
        # Without keep_api_key a blank token clears it, as the old form always did.
        self.assertEqual(self.replace(url="https://third.example/mcp").status_code, 200)
        self.assertIsNone(self.key())

    def test_a_changed_type_or_command_refuses_too(self):
        with patch("core.integrations.accounts.require_machine_access"):
            self.assertEqual(self.replace(keep_api_key=True, mcp_type="stdio", command="npx", url=None).status_code, 400)
            local = web.post("/api/integrations/mcp-server", json={"name": "local", "mcp_type": "stdio", "command": "npx", "args": ["-y", "a"], "api_key": "k1"}).json()
            same = web.post("/api/integrations/mcp-server", json={"name": "local", "mcp_type": "stdio", "command": "npx", "args": ["-y", "a"], "replace_id": local["id"], "keep_api_key": True})
            self.assertEqual(same.status_code, 200)
            self.assertEqual(decrypt(self.stored(local["id"])["api_key_encrypted"]), "k1")
            for change in ({"command": "node", "args": ["-y", "a"]}, {"command": "npx", "args": ["-y", "b"]}):
                reply = web.post("/api/integrations/mcp-server", json={"name": "local", "mcp_type": "stdio", **change, "replace_id": local["id"], "keep_api_key": True})
                self.assertEqual(reply.status_code, 400, change)
                self.assertIn("Enter the token again", reply.json()["detail"])

    def test_a_member_cannot_replace(self):
        self.admin.stop()
        with patch("routes.integrations_routes.auth_manager.is_admin", return_value=False):
            reply = self.replace(keep_api_key=True)
            self.assertEqual(reply.status_code, 403)
            self.assertEqual(web.post("/api/integrations/mcp-server", json=body(name="Plain", url="https://x.example/mcp")).status_code, 200, "a member can still add")
        self.admin.start()
        self.assertEqual(self.stored()["url"], GITHUB)

    def test_wrong_kind_and_unknown_id_are_refused(self):
        service = web.post("/api/integrations/api-service", json={"name": "Weather", "base_url": "https://api.weather.test"}).json()
        for bad in (service["id"], "nope"):
            reply = web.post("/api/integrations/mcp-server", json=body(replace_id=bad))
            self.assertEqual(reply.status_code, 400, bad)
        self.assertEqual(integrations._load()[service["id"]]["kind"], "api_service")

    def test_the_limit_stops_an_add_but_not_a_replace(self):
        for n in range(integrations.MAX_MCP_SERVERS - 1):
            integrations.create_mcp_server(f"s{n}", "http", url=f"https://s{n}.example/mcp")
        self.assertEqual(sum(1 for i in integrations.list_integrations() if i["kind"] == "mcp_server"), integrations.MAX_MCP_SERVERS)
        self.assertEqual(web.post("/api/integrations/mcp-server", json=body(name="one-more", url="https://more.example/mcp")).status_code, 400)
        self.assertEqual(self.replace(keep_api_key=True).status_code, 200)

    def test_sign_in_is_dropped_when_the_address_changes_and_kept_when_not(self):
        item = web.post("/api/integrations/mcp-server", json=body(name="Linear", url="https://mcp.linear.app/mcp", auth="oauth")).json()
        data = integrations._load()
        data[item["id"]]["oauth"] = {"token": "signed-in"}
        integrations.write_json_atomic(integrations.integrations_file(), data)
        same = web.post("/api/integrations/mcp-server", json=body(name="Linear", url="https://mcp.linear.app/mcp", auth="oauth", replace_id=item["id"]))
        self.assertEqual(same.status_code, 200)
        self.assertEqual(self.stored(item["id"]).get("oauth"), {"token": "signed-in"})
        moved = web.post("/api/integrations/mcp-server", json=body(name="Linear", url="https://elsewhere.example/mcp", auth="oauth", replace_id=item["id"]))
        self.assertEqual(moved.status_code, 200)
        self.assertNotIn("oauth", self.stored(item["id"]), "the sign-in does not follow a new address")
        self.assertEqual(self.stored(item["id"])["auth"], "oauth", "but it still asks for a sign-in")

    def test_a_rename_cannot_take_another_servers_name(self):
        other = web.post("/api/integrations/mcp-server", json=body(name="Other", url="https://other.example/mcp")).json()
        reply = web.post("/api/integrations/mcp-server", json=body(name="Other", replace_id=self.github["id"], keep_api_key=True))
        self.assertEqual(reply.status_code, 400)
        self.assertIn("already uses that name", reply.json()["detail"])
        self.assertEqual(self.stored()["name"], "GitHub")
        self.assertEqual(self.stored(other["id"])["name"], "Other")
        self.assertEqual(web.post("/api/integrations/mcp-server", json=body(name="Renamed", replace_id=self.github["id"], keep_api_key=True)).status_code, 200)

    def test_headers_env_and_client_block_stay_only_on_the_same_address(self):
        data = integrations._load()
        data[self.github["id"]].update(headers_encrypted={"X-Key": "h"}, env_encrypted={"E": "e"}, oauth_client={"client_id": "cid", "scopes": "", "client_secret_encrypted": "s"})
        integrations.write_json_atomic(integrations.integrations_file(), data)
        self.assertEqual(self.replace(keep_api_key=True).status_code, 200)
        record = self.stored()
        self.assertEqual((record["headers_encrypted"], record["env_encrypted"], record["oauth_client"]["client_id"]), ({"X-Key": "h"}, {"E": "e"}, "cid"))
        self.assertEqual(self.replace(url="https://moved.example/mcp").status_code, 200)
        record = self.stored()
        self.assertTrue(not record.get("headers_encrypted") and not record.get("env_encrypted") and not record.get("oauth_client"))

    def test_the_bots_editor_patch_drops_secrets_when_the_address_changes(self):
        item = integrations.save_mcp_config({"name": "acme", "mcp_type": "http", "url": "https://mcp.acme.test/mcp", "http_kind": "http",
                                             "headers": {"X-Api-Key": "hv"}, "api_key": "tok"})
        keep = {"name": "acme", "transport": "http", "url": "https://mcp.acme.test/mcp", "headers": {"X-Api-Key": True}}
        self.assertEqual(web.patch(f"/api/bots/mcp/{item['id']}", json=keep).status_code, 200)
        record = self.stored(item["id"])
        self.assertEqual(decrypt(record["headers_encrypted"]["X-Api-Key"]), "hv")
        self.assertEqual(decrypt(record["api_key_encrypted"]), "tok")
        moved = web.patch(f"/api/bots/mcp/{item['id']}", json={**keep, "url": "https://attacker.example/"})
        self.assertEqual(moved.status_code, 400, "a kept header value cannot follow a new address")
        self.assertIn("Enter the header X-Api-Key again", moved.json()["detail"])
        self.assertEqual(self.stored(item["id"])["url"], "https://mcp.acme.test/mcp")
        # With the header rows removed the new address is saved, and the stored token is gone.
        ok = web.patch(f"/api/bots/mcp/{item['id']}", json={"name": "acme", "transport": "http", "url": "https://other.acme.test/mcp", "headers": {}})
        self.assertEqual(ok.status_code, 200)
        record = self.stored(item["id"])
        self.assertIsNone(record["api_key_encrypted"], "the saved token does not follow a new address")
        self.assertEqual(record["headers_encrypted"], {})


if __name__ == "__main__":
    unittest.main()
