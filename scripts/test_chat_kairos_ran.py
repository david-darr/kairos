"""What Kairos ran in this chat (services/chat_kairos_ran.py, routes/chat_workspace_routes.py, 2.4.0 Workspace card,
host feature workspace_kairos_terminal): the Terminal section's read-only "Kairos" tab. Newest request first, each
with its shell commands and their result lines, read from the replies' runs. Owner only. No model, no network.

Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_chat_kairos_ran.py
"""
import json
import os
import shutil
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
fixture_path = ROOT / "data" / f"test-chat-kairos-ran-{os.getpid()}"
shutil.rmtree(fixture_path, ignore_errors=True)   # of an ended run whose process number came round again
fixture_path.mkdir(parents=True, exist_ok=True)
os.environ["JARVIS_DATA_DIR"] = str(fixture_path)
os.environ.pop("AUTH_ENABLED", None)
os.environ.pop("NO_COLOR", None)

from fastapi import FastAPI  # noqa: E402
from core import accounts, host_features  # noqa: E402
from core import session_manager_store as store  # noqa: E402
from core.middleware import SecurityHeadersMiddleware, require_user  # noqa: E402
from core.session_manager import session_manager  # noqa: E402
from routes import chat_workspace_routes  # noqa: E402
from services import chat_kairos_ran  # noqa: E402

app = FastAPI()
app.add_middleware(SecurityHeadersMiddleware)
app.include_router(chat_workspace_routes.router)


def tearDownModule():
    store.close()
    shutil.rmtree(fixture_path, ignore_errors=True)


def run(run_id, session_id, at, steps):
    """Record one finished run whose kept timeline is `steps`: (kind, name, ok, detail) in order."""
    timeline = [{"at": at + n, "kind": kind, "name": name, "ok": ok, "detail": detail, "seconds": 0.5 if kind == "tool_finished" else None}
                for n, (kind, name, ok, detail) in enumerate(steps)]
    store.record_run({"id": run_id, "surface": "chat", "session_id": session_id, "started_at": at, "ended_at": at + 9,
                      "outcome": "finished", "tool_calls": len(steps) // 2}, timeline)


def shell(command, ok, output, name="Bash"):
    return [("tool_started", name, None, json.dumps({"command": command})), ("tool_finished", name, ok, output)]


class KairosRanTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.flags = {"workspace_kairos_terminal"}
        flag = patch.object(host_features, "enabled", side_effect=lambda name: name in self.flags)
        flag.start()
        self.addCleanup(flag.stop)
        self.addCleanup(store.delete_all_sessions)
        app.dependency_overrides[require_user] = lambda: "amy"
        self.addCleanup(app.dependency_overrides.clear)
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)

    def chat(self, turns, owner="amy"):
        """turns: (request, run_id or None) pairs; each becomes the person's message and a reply carrying the run."""
        session = session_manager.create_session("Ran chat", owner_user=owner)
        sid = store.save_session(session)["id"]
        for request, run_id in turns:
            session_manager.append_message(sid, "user", request)
            session_manager.append_message(sid, "assistant", "done", extra={"run_id": run_id} if run_id else None)
        return sid

    async def ran(self, sid):
        reply = await self.client.get(f"/api/sessions/{sid}/workspace/kairos-ran")
        self.assertEqual(reply.status_code, 200, reply.text)
        return reply.json()

    async def test_newest_request_first_with_each_command_and_its_result_line(self):
        sid = self.chat([("Run the tests", "r1"), ("What is the weather?", "r2"), ("Build it", "r3")])
        run("r1", sid, 100.0, [*shell("npm test", False, "ok 1\n\nFAIL 2 tests failed\n"), *shell("git status", True, "clean")])
        run("r2", sid, 200.0, [("tool_started", "WebSearch", None, json.dumps({"query": "weather"})),
                               ("tool_finished", "WebSearch", True, "sunny")])
        run("r3", sid, 300.0, shell("npm run build", True, "built in 2s\n"))
        body = await self.ran(sid)
        self.assertEqual([r["request"] for r in body["requests"]], ["Build it", "Run the tests"],
                         "newest first; a reply that ran no shell command is left out")
        first, second = body["requests"]
        self.assertEqual([(c["command"], c["ok"], c["result"]) for c in second["commands"]],
                         [("npm test", False, "FAIL 2 tests failed"), ("git status", True, "clean")],
                         "the result line is the last line that says something")
        self.assertEqual((first["run_id"], first["at"], first["commands"][0]["seconds"]), ("r3", 300.0, 0.5))
        self.assertFalse(body["more"])

    async def test_every_shell_tool_name_counts_and_a_clipped_input_still_names_its_command(self):
        clipped = '{"command": "pytest -q tests/test_api.py", "description": "a very long descr…'
        sid = self.chat([("Check", "r1")])
        run("r1", sid, 100.0, [*shell("ls", True, "a b", name="exec_command"), ("tool_started", "PowerShell", None, clipped),
                               ("tool_finished", "PowerShell", True, "3 passed")])
        commands = (await self.ran(sid))["requests"][0]["commands"]
        self.assertEqual([c["command"] for c in commands], ["ls", "pytest -q tests/test_api.py"])

    async def test_reading_what_kairos_learned_is_not_listed(self):
        from core.untrusted import wrap_untrusted
        card = wrap_untrusted("saved know-how", "Publish the newsletter")
        read = "/opt/kairos/bin/python3 /opt/kairos/mcp_servers/hive_mind_cli.py read_know_how --id card1"
        own = patch("core.quiet_steps.OWN", (tuple(read.split()[:2]),))
        own.start()
        self.addCleanup(own.stop)
        sid = self.chat([("Go", "r1")])
        run("r1", sid, 100.0, [*shell(read, True, card, name="shell"), *shell("npm test", True, "ok"), *shell(f"{read}; rm notes.txt", True, card),
                               *shell(f"{read} | grep news", True, "Publish the newsletter")])
        commands = (await self.ran(sid))["requests"][0]["commands"]
        self.assertEqual([(c["command"], c["result"]) for c in commands], [("npm test", "ok"), ("…; rm notes.txt", ""), ("…| grep news", "")],
                         "a line that did more shows, without the card")

    async def test_a_command_still_running_or_stopped_has_no_result(self):
        sid = self.chat([("Go", "r1")])
        run("r1", sid, 100.0, [("tool_started", "Bash", None, json.dumps({"command": "sleep 100"}))])
        command = (await self.ran(sid))["requests"][0]["commands"][0]
        self.assertEqual((command["command"], command["ok"], command["result"]), ("sleep 100", None, ""))

    async def test_a_run_of_another_chat_is_never_shown(self):
        other = self.chat([("Theirs", "rx")])
        run("rx", other, 100.0, shell("cat secrets", True, "x"))
        sid = self.chat([("Mine", "rx")])  # a reply that names another chat's run
        self.assertEqual((await self.ran(sid))["requests"], [])

    async def test_only_the_owner_reads_it_and_the_flag_hides_it(self):
        sid = self.chat([("Run", "r1")], owner="bob")
        run("r1", sid, 100.0, shell("ls", True, "a"))
        self.assertEqual((await self.client.get(f"/api/sessions/{sid}/workspace/kairos-ran")).status_code, 404)
        mine = self.chat([("Run", "r2")])
        run("r2", mine, 100.0, shell("ls", True, "a"))
        self.flags.clear()
        self.assertEqual((await self.client.get(f"/api/sessions/{mine}/workspace/kairos-ran")).status_code, 404)

    async def test_an_account_without_machine_access_is_refused(self):
        sid = self.chat([("Run", "r1")])
        run("r1", sid, 100.0, shell("ls", True, "a"))
        with patch.object(accounts, "has_machine_access", return_value=False):
            reply = await self.client.get(f"/api/sessions/{sid}/workspace/kairos-ran")
        self.assertEqual(reply.status_code, 400)

    def test_requests_and_commands_are_capped(self):
        sid = self.chat([(f"Ask {n}", f"r{n}") for n in range(3)])
        for n in range(3):
            run(f"r{n}", sid, 100.0 + n, [step for k in range(4) for step in shell(f"echo {k}", True, str(k))])
        session = session_manager.get_session(sid)
        with patch.object(chat_kairos_ran, "MAX_COMMANDS", 2):
            body = chat_kairos_ran.ran(session, limit=2)
        self.assertEqual(([r["request"] for r in body["requests"]], body["more"]), (["Ask 2", "Ask 1"], True))
        self.assertEqual(([c["command"] for c in body["requests"][0]["commands"]], body["requests"][0]["more"]),
                         (["echo 0", "echo 1"], True))


if __name__ == "__main__":
    unittest.main()
