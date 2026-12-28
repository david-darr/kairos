"""The Token and Context screens' server side: which screens are on (GET /api/usage-screens/features, host feature
usage_screens) and the saved-result groups the result strip reads (services/chat_context_inspect.py). No model, no network.
Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_usage_screens_routes.py"""
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

_DATA = tempfile.TemporaryDirectory(prefix="kairos-usage-screens-", ignore_cleanup_errors=True)
os.environ["JARVIS_DATA_DIR"] = _DATA.name
os.environ.pop("AUTH_ENABLED", None)
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import httpx  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from core import host_features  # noqa: E402
from core import session_manager_store as store  # noqa: E402
from routes import run_routes, usage_screens_routes  # noqa: E402
from services import chat_context_inspect  # noqa: E402

app = FastAPI()
app.include_router(usage_screens_routes.router)
app.include_router(run_routes.router)


def on(*names):
    return patch.object(host_features, "enabled", side_effect=lambda n: n in names)


class Features(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)

    async def test_off_and_empty(self):
        with on():
            self.assertEqual((await self.client.get("/api/usage-screens/features")).json(), {"on": []})

    async def test_on_lists_the_screen_and_only_the_data_features_that_are_on(self):
        with on("usage_screens", "context_inspector", "kip_outreach_live"):
            got = (await self.client.get("/api/usage-screens/features")).json()["on"]
        with on("usage_screens", "context_rebuild_queue"):
            self.assertIn("context_rebuild_queue", (await self.client.get("/api/usage-screens/features")).json()["on"])
        self.assertEqual(got, ["usage_screens", "context_inspector"])

    async def test_data_features_alone_do_not_turn_the_screens_on(self):
        with on("context_inspector", "team_work_view"):
            self.assertEqual((await self.client.get("/api/usage-screens/features")).json(), {"on": []})


class LastTurn(unittest.IsolatedAsyncioTestCase):
    async def test_the_last_turn_is_found_behind_any_amount_of_side_work(self):
        from core.middleware import require_user
        app.dependency_overrides[require_user] = lambda: "someone"
        self.addCleanup(app.dependency_overrides.clear)
        client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(client.aclose)

        def run(name, at, surface="chat", purpose=None, chat="c-last-turn"):
            store.record_run({"id": name, "session_id": chat, "surface": surface, "purpose": purpose, "outcome": "finished",
                              "started_at": at, "ended_at": at + 1})
        run("older", 100.0)
        run("turn", 200.0)
        run("another-chat", 900.0, chat="c-other")
        for n in range(60):
            run(f"side-{n}", 300.0 + n, *(("side", "compact") if n % 2 else ("chat", "chat_summary")))
        ask = "/api/runs?session_id=c-last-turn"
        newest = (await client.get(ask + "&limit=50")).json()
        self.assertFalse(any(r["id"] == "turn" for r in newest), "what the screen asked for before")
        found = (await client.get(ask + "&turns=true&limit=1")).json()
        self.assertEqual([r["id"] for r in found], ["turn"])


class ResultGroups(unittest.TestCase):
    def test_top_three_by_count_with_counts_only(self):
        saved = [{"name": n} for n in ("bash-1.txt", "bash-2.txt", "bash-3.txt", "read_file-1", "read_file-2", "grep-1", "web-1")]
        groups = chat_context_inspect._result_groups(saved)
        self.assertEqual(groups, [{"label": "bash", "count": 3}, {"label": "read", "count": 2}, {"label": "grep", "count": 1}])
        self.assertTrue(all(set(g) == {"label", "count"} for g in groups), "no path, size or text leaves the server")

    def test_nothing_saved_is_an_empty_list(self):
        self.assertEqual(chat_context_inspect._result_groups([]), [])


if __name__ == "__main__":
    unittest.main()
