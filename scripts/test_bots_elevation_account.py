"""Raising a bot's level in a packaged build, where approval state lives inside each account (2026-11-16).

Chris (2.3.0-beta.5): every raise failed with "authentication required". The page's prepare step carries the
sign-in, but the desktop shell's confirm, activate and commit calls carry only the desktop secret, so the
request had no account and reading the per-account approval state raised NoAccount (401). The desktop steps
now run in the account the request was prepared in. This test uses the real account middleware, a UI secret
(as a packaged build has), and a state file that needs an account to be found.
Run: python scripts/test_bots_elevation_account.py
"""
import os
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bots_approvals_harness import ApprovalCase, agent_service, bot_policy, make_bot, patch  # noqa: E402

from fastapi import FastAPI  # noqa: E402
from fastapi.responses import JSONResponse  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from core import accounts, auth as auth_module  # noqa: E402
from core.middleware import AccountContextMiddleware  # noqa: E402
from routes import bot_approval_routes, permission_routes  # noqa: E402

app = FastAPI()
app.add_middleware(AccountContextMiddleware)


@app.exception_handler(accounts.NoAccount)
async def _no_account(request, exc):  # the same answer app.py gives
    return JSONResponse({"detail": "authentication required"}, status_code=401)

app.include_router(permission_routes.router)
SECRET = "desktop-secret-for-tests"
UI = "ui-secret-for-tests"


class ElevationInAnAccount(ApprovalCase):
    def setUp(self):
        super().setUp()
        root = self.dir.name

        def per_account_state():
            # Like a migrated install: the file is inside the account's folder, so nobody signed in means NoAccount.
            folder = os.path.join(root, accounts.effective_account())
            os.makedirs(folder, exist_ok=True)
            return os.path.join(folder, "bot_approval_state.json")

        for patcher in (patch.object(bot_policy, "STATE_FILE", None),
                        patch.object(bot_policy, "state_file", per_account_state),
                        patch.object(bot_approval_routes, "DESKTOP_SECRET", SECRET),
                        patch.object(auth_module, "UI_SECRET", UI)):
            patcher.start()
            self.addCleanup(patcher.stop)
        bot_approval_routes._ELEVATION_ACCOUNTS.clear()
        self.page = TestClient(app, client=("127.0.0.1", 50000), cookies={auth_module.UI_COOKIE_NAME: UI})
        self.desktop = TestClient(app, client=("127.0.0.1", 50001))   # the shell's fetch: no cookie at all
        self.bot = make_bot("Raise")
        self.page.post(f"/api/bots-approvals/{self.bot}/mode", json={"mode": "ask"})

    def step(self, name, body):
        return self.desktop.post(f"/api/internal/bots-approvals/{name}", json=body,
                                 headers={"X-Kairos-Desktop": SECRET})

    def prepare(self, mode="edits"):
        prepared = self.page.post(f"/api/bots-approvals/{self.bot}/elevate", json={"mode": mode})
        self.assertEqual(prepared.status_code, 200, prepared.text)
        data = prepared.json()
        return {"request_id": data["request_id"], "bot_id": self.bot, "mode": mode, "revision": data["revision"]}

    async def test_the_desktop_steps_work_without_a_sign_in_of_their_own(self):
        body = self.prepare()
        for name in ("confirm", "activate", "commit"):
            answer = self.step(name, body)
            self.assertEqual(answer.status_code, 200, f"{name}: {answer.text}")
        self.assertEqual(agent_service.get(self.bot)["approval_mode"], "edits")
        self.assertNotIn(body["request_id"], bot_approval_routes._ELEVATION_ACCOUNTS, "forgotten once committed")

    async def test_cancel_revokes_in_the_right_account(self):
        body = self.prepare()
        answer = self.step("revoke", {"request_id": body["request_id"]})
        self.assertEqual((answer.status_code, answer.json()), (200, {"revoked": True}))
        self.assertEqual(self.step("confirm", body).status_code, 404, "a revoked request is gone")
        self.assertEqual(agent_service.get(self.bot)["approval_mode"], "ask")

    async def test_an_unknown_request_is_refused_without_touching_any_account(self):
        body = {"request_id": "f" * 32, "bot_id": self.bot, "mode": "full", "revision": 0}
        self.assertEqual(self.step("confirm", body).status_code, 404)
        self.assertEqual(self.step("revoke", {"request_id": "f" * 32}).json(), {"revoked": False})

    async def test_the_secret_is_still_required(self):
        body = self.prepare()
        refused = self.desktop.post("/api/internal/bots-approvals/confirm", json=body)
        self.assertEqual(refused.status_code, 404)
        self.assertEqual(agent_service.get(self.bot)["approval_mode"], "ask")


if __name__ == "__main__":
    unittest.main()
