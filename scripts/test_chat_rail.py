"""The Session Rail's data (services/chat_rail.py, GET /api/sessions/{id}/rail, 2026-12-04).

Owner only; the folder is the pinned folder or the vault; a branch only inside a git repo; connectors as the chat's
+ > Connectors popup decides them. No model, no network.

Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_chat_rail.py
"""
import os
import shutil
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
fixture_path = ROOT / "data" / f"test-chat-rail-{os.getpid()}"
shutil.rmtree(fixture_path, ignore_errors=True)   # of an ended run whose process number came round again
fixture_path.mkdir(parents=True, exist_ok=True)
os.environ["JARVIS_DATA_DIR"] = str(fixture_path)
os.environ.pop("AUTH_ENABLED", None)

from fastapi import FastAPI  # noqa: E402
from core import session_manager_store as store  # noqa: E402
from core.middleware import require_user  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes import session_routes  # noqa: E402
from services import chat_rail  # noqa: E402
from test_data_support import TestDataDirectory  # noqa: E402

app = FastAPI()
app.include_router(session_routes.router)


def tearDownModule():
    store.close()
    shutil.rmtree(fixture_path, ignore_errors=True)


def group(key, product, accounts):
    return {"key": key, "product": product, "product_id": key, "description": "", "mark": key, "color": "", "accounts": accounts}


def account(ident, state="working", enabled=True, rea=False, opt_in=False):
    return {"id": ident, "label": ident, "display": ident, "default": True, "name": ident, "enabled": enabled, "auth": "oauth",
            "state": state, "rea": rea, "opt_in": opt_in, "icon": None}


class RailTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = TestDataDirectory("chat-rail-")
        self.addCleanup(self.temp.cleanup)
        base = Path(self.temp.name)
        self.vault, self.folder = base / "vault", base / "project"
        self.vault.mkdir()
        self.folder.mkdir()
        patcher = patch.object(chat_rail, "chosen_vault_dir", return_value=str(self.vault))
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(store.delete_all_sessions)
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)
        self.addCleanup(app.dependency_overrides.clear)

    def chat(self, owner=None, **fields):
        session = session_manager.create_session("Rail chat", owner_user=owner)
        session.update(fields)
        return store.save_session(session)["id"]

    async def read(self, session_id):
        response = await self.client.get(f"/api/sessions/{session_id}/rail")
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def git(self, *args):
        subprocess.run(["git", "-C", str(self.folder), *args], check=True, capture_output=True,
                       env={**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_SYSTEM": os.devnull})

    async def test_no_folder_is_the_vault_with_no_branch(self):
        data = await self.read(self.chat())
        self.assertEqual((data["folder"]["kind"], data["folder"]["name"]), ("vault", "Vault"))
        self.assertIsNone(data["branch"])
        self.assertEqual((data["where"], data["permission"], data["project"], data["model"]), ("This computer", "Base", None, None))

    async def test_a_pinned_folder_that_is_not_a_repo_has_no_branch(self):
        data = await self.read(self.chat(workspace_dir=str(self.folder)))
        self.assertEqual((data["folder"]["kind"], data["folder"]["name"]), ("pinned", "project"))
        self.assertIsNone(data["branch"])

    async def test_a_pinned_repo_shows_its_branch_and_a_detached_head_says_so(self):
        self.git("init", "-q", "-b", "feature/enrollments")
        self.git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "first")
        sid = self.chat(workspace_dir=str(self.folder))
        self.assertEqual((await self.read(sid))["branch"], "feature/enrollments")
        self.git("checkout", "-q", "--detach")
        self.assertEqual((await self.read(sid))["branch"], "Detached HEAD")

    async def test_the_family_comes_with_it_so_an_open_rail_makes_one_request(self):
        parent = self.chat()
        child = session_manager.create_session("Child", owner_user=None)
        store.save_session(child)
        store.set_family(child["id"], parent, parent)
        data = await self.read(parent)
        self.assertEqual(data["family"]["self"]["id"], parent)
        self.assertEqual([c["id"] for c in data["family"]["self"]["children"]], [child["id"]])

    async def test_the_rail_and_the_family_say_whether_the_chat_has_a_workspace(self):
        plain, pinned = self.chat(), self.chat(workspace_dir=str(self.folder))
        made = self.chat(chat_files=[dict(id="b", origin="created")])
        self.assertEqual((await self.read(plain))["workspace"], dict(show=False, why=[], made=0))
        self.assertEqual((await self.read(pinned))["workspace"], dict(show=True, why=["folder"], made=0))
        self.assertEqual((await self.read(made))["workspace"], dict(show=True, why=["files"], made=1))
        for sid, show in ((plain, False), (pinned, True), (made, True)):
            family = (await self.client.get(f"/api/sessions/{sid}/family")).json()
            self.assertEqual(family["workspace"]["show"], show)
            self.assertEqual(family["self"]["id"], sid, "the family answer is otherwise as it was")

    async def test_the_rail_carries_the_chats_own_context_reading(self):
        self.assertIsNone((await self.read(self.chat()))["context"], "no reading before a turn reports one")
        full = self.chat(context_state=dict(used_tokens=48200, capacity_tokens=258400, percent=18.7, model="x"))
        context = (await self.read(full))["context"]
        self.assertEqual({k: context[k] for k in ("used_tokens", "capacity_tokens", "percent")}, dict(used_tokens=48200, capacity_tokens=258400, percent=18.7))
        # When it compacts itself (R2, 2026-12-05): unknown for a connection with no rule here, never 0.
        self.assertEqual([context[k] for k in ("parts", "compact_at_tokens", "reserved_tokens", "until_compact_tokens")], [None, None, None, None])

    async def test_a_missing_pinned_folder_is_not_an_error(self):
        data = await self.read(self.chat(workspace_dir=str(self.folder / "gone")))
        self.assertIsNone(data["branch"])

    async def test_permission_project_and_model(self):
        with patch.object(chat_rail.projects, "get_project", return_value={"id": "p1", "name": "Work"}), \
                patch.object(chat_rail.model_endpoints, "get_endpoint", return_value={"name": "Claude", "model": "opus"}):
            data = await self.read(self.chat(permission_mode="auto", project_id="p1", model_endpoint_id="m1", model_override="sonnet"))
        self.assertEqual((data["permission"], data["project"], data["model"]),
                         ("Auto", {"id": "p1", "name": "Work"}, {"name": "Claude", "model": "sonnet"}))

    async def test_connectors_follow_the_chats_choice_and_count_the_ones_to_reconnect(self):
        groups = [group("atlassian", "Atlassian", [account("a1"), account("a2", "signed_out")]),
                  group("google", "Google Drive", [account("g1", "signed_out")]),
                  group("off", "Switched off", [account("o1", enabled=False)]),
                  group("rea", "REA", [account("r1", rea=True)])]
        with patch.object(chat_rail.connector_accounts, "groups", return_value=groups):
            everything = (await self.read(self.chat()))["connectors"]
            chosen = (await self.read(self.chat(enabled_integration_ids=["r1", "g1"])))["connectors"]
            none = (await self.read(self.chat(enabled_integration_ids=[])))["connectors"]
        self.assertEqual([i["product"] for i in everything["items"]], ["Atlassian", "Google Drive"], "ordinary and enabled ones only")
        self.assertEqual((everything["on"], everything["reconnect"]), (2, 2))
        self.assertEqual([i["accounts"] for i in everything["items"]], [2, 1])
        self.assertEqual([i["product"] for i in chosen["items"]], ["Google Drive", "REA"], "only what the chat chose")
        self.assertEqual((chosen["on"], chosen["reconnect"]), (2, 1))
        self.assertEqual((none["on"], none["items"]), (0, []))

    async def test_a_member_gets_404_on_another_accounts_chat_and_an_unknown_chat(self):
        sid = self.chat(owner="amy")
        app.dependency_overrides[require_user] = lambda: "bea"
        with patch("core.auth.auth_manager.is_admin", return_value=False):
            self.assertEqual((await self.client.get(f"/api/sessions/{sid}/rail")).status_code, 404)
        app.dependency_overrides[require_user] = lambda: "amy"
        self.assertEqual((await self.client.get(f"/api/sessions/{sid}/rail")).status_code, 200)
        self.assertEqual((await self.client.get("/api/sessions/nope/rail")).status_code, 404)

    async def test_no_secret_or_token_field_is_returned(self):
        groups = [group("atlassian", "Atlassian", [account("a1")])]
        with patch.object(chat_rail.connector_accounts, "groups", return_value=groups):
            text = (await self.client.get(f"/api/sessions/{self.chat()}/rail")).text
        for word in ("token", "secret", "api_key"):
            self.assertNotIn(word, text)


if __name__ == "__main__":
    unittest.main()
