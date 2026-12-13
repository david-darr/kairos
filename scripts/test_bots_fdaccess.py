"""Kip's access API with two real owners and local-only OAuth fixtures."""
import asyncio
import json
import os
import sys
import tempfile
import time
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.tab_test_support import TemporaryDirectory

_DATA = TemporaryDirectory(prefix="kairos-kip-access-", dir=tempfile.gettempdir())
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ["AUTH_ENABLED"] = "1"

import httpx
from fastapi import FastAPI
from core import account_migration, accounts, google_workspace as google, microsoft_graph as graph, session_manager_store
from core.auth import auth_manager
from core.middleware import require_user
from core.secret_storage import encrypt
from routes import front_desk_watch_routes
from services import front_desk, front_desk_access as access, front_desk_watch as store


class AccessAPI(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        account_migration.run(_DATA.name)

    async def asyncSetUp(self):
        self.addCleanup(session_manager_store.close)
        self.addCleanup(google._pending.clear)
        self.addCleanup(graph._pending.clear)
        if not auth_manager.account_id("ada"):
            auth_manager.create_user("ada", "long-password-1", is_admin=True)
            auth_manager.create_user("bea", "long-password-2")
        self.ada, self.bea = (auth_manager.account_id(name) for name in ("ada", "bea"))
        with patch.object(front_desk, "connections", return_value={}):
            front_desk.ensure_all()
        self.app = FastAPI()
        self.app.include_router(front_desk_watch_routes.router)
        self.data = {"client_id": "fake-client.apps.googleusercontent.com",
                     "accounts": {"g-bea": {"id": "g-bea", "owner": "bea", "email": "beatrice@example.com",
                                            "refresh_token": encrypt("provider-refresh-fixture"),
                                            "granted_scopes": [google.KIP_SCOPES["mail"]]}}}
        for mock in (patch.object(google, "_load", lambda: self.data),
                     patch.object(google, "_save", lambda data: setattr(self, "data", data)),
                     patch.object(graph, "_app", return_value={"client_id": "fixture-id"}),
                     patch.object(google, "_reaching_google", side_effect=AssertionError("Provider network forbidden")),
                     patch.object(graph, "_reaching_microsoft", side_effect=AssertionError("Provider network forbidden"))):
            mock.start()
            self.addCleanup(mock.stop)

    async def call(self, user, method, path, body=None):
        self.app.dependency_overrides[require_user] = lambda: user
        with accounts.as_account(self.ada if user == "ada" else self.bea):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(self.app), base_url="http://test") as client:
                return await client.request(method, "/api/front-desk" + path, json=body)

    async def test_exact_google_and_microsoft_consent_and_validation(self):
        for provider, scopes, callback in (
            ("google", {"openid", "email", google.KIP_SCOPES["calendar"]}, "/api/google/oauth/callback"),
            ("microsoft", {*graph.BASE_SCOPES, "Calendars.Read"}, "/api/microsoft/oauth/callback"),
        ):
            res = await self.call("ada", "POST", f"/access/{provider}/start", {"reads": ["calendar"]})
            self.assertEqual(res.status_code, 200, res.text)
            query = parse_qs(urlsplit(res.json()["url"]).query)
            self.assertEqual(set(query["scope"][0].split()), scopes)
            self.assertEqual(urlsplit(query["redirect_uri"][0]).path, callback)
            for reads in ([], ["mail_send"], ["write"]):
                res = await self.call("ada", "POST", f"/access/{provider}/start", {"reads": reads})
                self.assertEqual(res.status_code, 422)

    async def test_google_setup_hint_only_for_admin(self):
        self.data.pop("client_id")
        for user in ("ada", "bea"):
            res = await self.call(user, "GET", "/access")
            google_status = res.json()["providers"]["google"]
            self.assertEqual(google_status["message"], "Google needs a one-time setup")
            self.assertEqual(bool(google_status["setup"]), user == "ada")

    async def test_owner_only_switches_and_disconnect_cleanup(self):
        with accounts.as_account(self.bea):
            access.connected("bea", "google", "g-bea", ("mail",))
        mine = await self.call("bea", "GET", "/access")
        row, = mine.json()["providers"]["google"]["accounts"]
        self.assertTrue(row["switches"]["mail"])
        self.assertNotIn("provider-refresh-fixture", json.dumps(mine.json()))
        admin = await self.call("ada", "GET", "/access")
        self.assertNotIn("g-bea", admin.text)
        refused = await self.call("ada", "PATCH", "/access/google/g-bea", {"mail": False})
        self.assertEqual(refused.status_code, 404)
        changed = await self.call("bea", "PATCH", "/access/google/g-bea", {"mail": False})
        self.assertEqual(changed.status_code, 200, changed.text)
        self.assertFalse(changed.json()["switches"]["mail"])
        self.assertTrue(changed.json()["read"]["mail"])
        with accounts.as_account(self.bea):
            google.disconnect("g-bea", "bea")
            self.assertNotIn("g-bea", store.read("access").get("google", {}))

    async def test_imap_missing_consent_stays_off_through_migration(self):
        from services.email_service import email_service

        boxes = [{"id": ident, "email": f"{ident}@example.com", "owner": "bea", **flags}
                 for ident, flags in (("new", {}), ("legacy-opted-in", {"read_enabled": True}),
                                      ("legacy-off", {"read_enabled": False}))]
        with accounts.as_account(self.bea), patch.object(email_service, "list_accounts", return_value=boxes):
            store.write("access", {"imap": {"legacy-off": {"mail": True}, "new": {"mail": True}}})
            access.migrate_legacy_imap("bea")
            rows = {r["id"]: r for r in access.status("bea")["local_accounts"]}
            self.assertFalse(access.enabled(rows["new"], "mail"))
            self.assertFalse(rows["new"]["read"]["mail"])
            self.assertFalse(access.enabled(rows["legacy-off"], "mail"))
            self.assertTrue(access.enabled(rows["legacy-opted-in"], "mail"))
            self.assertTrue(store.read("access")["imap"]["legacy-opted-in"]["mail"])

    async def test_do_it_dispatches_on_the_app_loop_and_recovers_a_saved_unadmitted_task(self):
        from services import chat_live, front_desk_cards, front_desk_proactive as daily, front_desk_tasks as tasks
        from services.agent_service import AgentService

        with accounts.as_account(self.bea):
            row = daily.finding("reply_mail", uuid.uuid4().hex, {"watch_source": "mail:google:g-bea", "ref": "g.fixture"},
                                "Can you review?", ["direct question"], source="mail")
            row.update(expires_at=time.time() + 3600, status="open", why="A question")
            note = {"key": "note-" + row["id"], "kind": "morning", "day": "2026-12-06", "items": [row]}
            store.write("proactive", {"notes": [note]})
            front_desk_cards.post_card(store.main_thread_id(), "proactive", daily.card_data(note), key=note["key"])
        loop = asyncio.get_running_loop()
        path = f"/daily/notes/{note['key']}/items/{row['id']}/do-it"
        admitted = []

        def start(sid, *args, **kwargs):
            self.assertIs(asyncio.get_running_loop(), loop)
            admitted.append(sid)
            return {"turn_id": kwargs["turn_id"]}

        with (patch.object(daily, "available_sources", return_value={"mail:google:g-bea"}),
              patch.object(AgentService, "chat_endpoint", return_value="fake-endpoint"),
              patch.object(chat_live, "start", side_effect=start),
              patch.object(chat_live, "is_processing", side_effect=lambda sid: sid in admitted)):
            with patch.object(tasks, "send_internal", side_effect=RuntimeError("failed before admission")):
                with self.assertRaisesRegex(RuntimeError, "before admission"):
                    await self.call("bea", "POST", path)
            self.assertEqual(admitted, [])
            result = await self.call("bea", "POST", path)
            self.assertEqual(result.status_code, 200, result.text)
            self.assertTrue(result.json()["task_id"])
            again = await self.call("bea", "POST", path)
            self.assertEqual(again.json(), result.json())
        self.assertEqual(len(admitted), 1)

    async def test_do_it_retry_does_not_claim_a_failed_dispatch_started(self):
        from services import chat_live, front_desk_cards, front_desk_proactive as daily
        from services.agent_service import AgentService

        with accounts.as_account(self.bea):
            row = daily.finding("reply_mail", uuid.uuid4().hex, {"watch_source": "mail:google:g-bea", "ref": "g.fixture"},
                                "Can you review?", ["direct question"], source="mail")
            row.update(expires_at=time.time() + 3600, status="open", why="A question")
            note = {"key": "note-" + row["id"], "kind": "morning", "day": "2026-12-06", "items": [row]}
            store.write("proactive", {"notes": [note]})
            front_desk_cards.post_card(store.main_thread_id(), "proactive", daily.card_data(note), key=note["key"])
        path = f"/daily/notes/{note['key']}/items/{row['id']}/do-it"
        with (patch.object(daily, "available_sources", return_value={"mail:google:g-bea"}),
              patch.object(AgentService, "chat_endpoint", return_value="fake-endpoint"),
              patch.object(chat_live, "start", side_effect=RuntimeError("dispatch failed")) as start):
            with self.assertRaisesRegex(RuntimeError, "dispatch failed"):
                await self.call("bea", "POST", path)
            again = await self.call("bea", "POST", path)
            self.assertEqual(again.status_code, 409, again.text)
            self.assertIn("resume", again.json()["detail"])
            start.assert_called_once()
        with accounts.as_account(self.bea):
            self.assertEqual(store.read("proactive")["notes"][0]["items"][0]["status"], "open")


if __name__ == "__main__":
    unittest.main()
