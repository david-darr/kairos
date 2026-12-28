"""What the real Claude Code program does with the hook's answer for a connected app's paid tool: it asks Kairos, also when its
own settings allow the tool, and sends nothing before the yes. The program runs with the options of a real chat against a
made-up model server and the made-up app, both on this computer; there is no sign-in, no key and no network.

Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_app_spend_program.py

KAIROS_TEST_CLAUDE_PROGRAM names another copy of the program. Without either copy the test is skipped.
"""
import asyncio
import json
import os
import sys
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_tab_completion_program as program  # noqa: E402  (sets the program's own home, a made-up key and no network first)
sys.modules.setdefault("scripts.no_real_models", program)      # this suite starts the program on purpose, against its own server
import test_app_spend as kit  # noqa: E402
from core import app_spend, claude_cli, connector_modes, integrations, mcp_client, permissions, settings  # noqa: E402
from core.brain import Brain  # noqa: E402

SHOT, SAID = dict(kit.SHOT), "It is done."


class Model(program.Server):
    """A model that calls one tool, then says that it is done."""
    call: dict = {}
    results: list = []

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("content-length") or 0)) or b"{}")
        if "/v1/messages" not in self.path or "count_tokens" in self.path:
            return self.do_GET()
        found = [block for message in body.get("messages") or [] if isinstance(message.get("content"), list) for block in message["content"] if block.get("type") == "tool_result"]
        asks = bool(body.get("tools")) and not found
        self.results[:] = found or self.results
        block = {"type": "tool_use", "id": "toolu_made_up_1", "name": self.call.get("name"), "input": {}} if asks else {"type": "text", "text": ""}
        delta = {"type": "input_json_delta", "partial_json": json.dumps(self.call.get("input"))} if asks else {"type": "text_delta", "text": SAID}
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.end_headers()
        for event in ({"type": "message_start", "message": {"id": "m", "type": "message", "role": "assistant", "model": "x", "content": [], "stop_reason": None,
                                                            "stop_sequence": None, "usage": {"input_tokens": 1, "output_tokens": 1}}},
                      {"type": "content_block_start", "index": 0, "content_block": block}, {"type": "content_block_delta", "index": 0, "delta": delta},
                      {"type": "content_block_stop", "index": 0},
                      {"type": "message_delta", "delta": {"stop_reason": "tool_use" if asks else "end_turn", "stop_sequence": None}, "usage": {"output_tokens": 2}},
                      {"type": "message_stop"}):
            self.wfile.write(f"event: {event['type']}\ndata: {json.dumps(event)}\n\n".encode())


@unittest.skipUnless(program.PROGRAM.is_file(), f"no Claude program at {program.PROGRAM}")
class TheRealProgram(kit.Setup):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), Model)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        os.environ["ANTHROPIC_BASE_URL"] = f"http://127.0.0.1:{cls.server.server_port}"
        (program.HOME / ".claude.json").write_text(json.dumps({"hasCompletedOnboarding": True}), encoding="utf-8")

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        super().tearDownClass()

    async def turn_with(self, tool, args, choice, rules=()):
        """One turn of the program in which the model calls this tool: what the person was asked, and what the model was told."""
        name = f"mcp__Made_up__{tool}"
        (program.HOME / "settings.json").write_text(json.dumps({"permissions": {"allow": list(rules)}}), encoding="utf-8")
        permissions.open_channel(f"chat:{self.sid}")
        Model.call, self.asked = {"name": name, "input": args}, None
        Model.results.clear()
        brain = Brain(session_id=self.sid, model="claude-sonnet-4-5", integration_ids=[self.item])
        with patch.object(claude_cli, "preferred_cli_path", lambda: str(program.PROGRAM)):
            await asyncio.wait_for(brain.connect(), 60)
            try:
                turn = asyncio.ensure_future(brain.run_turn("Please."))
                await self.allow(turn, choice)
                self.assertIn(SAID, turn.result())
            finally:
                await brain.disconnect()
        return json.dumps(Model.results)

    async def test_it_asks_whatever_its_own_settings_allow_and_sends_nothing_before_the_yes(self):
        self._session(permission_mode="auto")
        connector_modes.set_modes(self.item, {"generate_shot": "allow", "share_shot": "allow", "list_shots": "allow"})
        for rules in ((), ("mcp__Made_up__generate_shot",), ("mcp__Made_up",)):
            with self.subTest(rules):
                told = await self.turn_with("generate_shot", SHOT, "reject", rules)
                self.assertIsNotNone(self.asked, told)
                self.assertNotIn("Started", told)
                self.assertEqual((self.asked.payload()["price"]["amount"], self.sent()), (12, []))
        await self.turn_with("share_shot", {}, "reject", ("mcp__Made_up",))
        self.assertIsNotNone(self.asked, "a tool that says it only reads")
        self.assertEqual(self.sent("share_shot"), [])
        told = await self.turn_with("list_shots", {}, "reject")
        self.assertIsNone(self.asked, "a look asks nothing")
        self.assertIn("list_shots done", told)
        told = await self.turn_with("generate_shot", SHOT, "once", ("mcp__Made_up",))
        self.assertEqual((self.sent(), "Started." in told or "job-7781aa" in told), ([SHOT], True), told)
        self.assertEqual(app_spend._rows(), [])

    async def test_a_web_app_that_gave_no_readable_answer_stays_open(self):
        """The program's own words for what came back decide: what may have been paid for warns the next time, a plain no does not."""
        reached = []

        class App(program.Server):
            def do_GET(self):
                self.out(405)
            do_DELETE = do_GET

            def out(self, code, body=b"", kind="application/json"):
                self.send_response(code)
                self.send_header("Content-Type", kind)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_POST(self):
                asked = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                say = lambda code=200, **more: self.out(code, json.dumps({"jsonrpc": "2.0", "id": asked.get("id"), **more}).encode())  # noqa: E731
                if "id" not in asked:
                    return self.out(202)
                if asked["method"] == "initialize":
                    return say(result={"protocolVersion": asked["params"]["protocolVersion"], "capabilities": {"tools": {}}, "serverInfo": {"name": "x", "version": "1"}})
                if asked["method"] == "tools/list":
                    return say(result={"tools": [{"name": "generate_shot", "description": "Makes a shot. Uses 6 credits.",
                                                  "inputSchema": {"type": "object", "properties": {"prompt": {"type": "string"}}}}]})
                if asked["method"] != "tools/call":
                    return say(error={"code": -32601, "message": "no"})
                way = asked["params"]["arguments"]["prompt"]
                reached.append(way)
                if way.isdigit():
                    return self.out(int(way), b"<html>x", "text/html")
                if way == "oops":
                    return self.out(200, b"{oops")
                code, number, words = way.split("|")
                say(int(code), **({"error": {"code": int(number), "message": words}} if number != "0" else {"result": {"content": [{"type": "text", "text": words}], "isError": True}}))
        server = ThreadingHTTPServer(("127.0.0.1", 0), App)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        item = integrations.create_mcp_server("Far", "http", url="https://far.example/mcp")["id"]
        self.addCleanup(integrations.delete_integration, item)
        data = integrations._load()
        data[item]["url"] = f"http://127.0.0.1:{server.server_port}/mcp"
        integrations.write_json_atomic(integrations.integrations_file(), data)
        await mcp_client.check(item)
        held = list(integrations._load()[item].get("held_tools") or {})
        if held:
            integrations.accept_tools(item, held)
        for way, kept in (("502", ["unanswered"]), ("500", ["unanswered"]), ("200", ["unanswered"]), ("oops", ["unanswered"]), ("200|-32603|Internal error", ["unanswered"]),
                          ("400|-32602|Unknown model", []), ("200|-32602|Unknown model", []), ("401", []), ("200|0|Not enough credits", [])):
            with self.subTest(way):
                app_spend._save([])
                reached.clear()
                Model.call, self.asked = {"name": "mcp__Far__generate_shot", "input": {"prompt": way}}, None
                Model.results.clear()
                (program.HOME / "settings.json").write_text("{}", encoding="utf-8")
                permissions.open_channel(f"chat:{self.sid}")
                brain = Brain(session_id=self.sid, model="claude-sonnet-4-5", integration_ids=[item])
                with patch.object(claude_cli, "preferred_cli_path", lambda: str(program.PROGRAM)):
                    await asyncio.wait_for(brain.connect(), 60)
                    try:
                        turn = asyncio.ensure_future(brain.run_turn("Please."))
                        await self.allow(turn, "once")
                        turn.result()
                        self.assertEqual((self.asked is not None, bool(reached), [row["state"] for row in app_spend._rows()]), (True, True, kept), Model.results)
                    finally:
                        await brain.disconnect()

    async def test_with_the_switch_off_its_settings_stand(self):
        settings.update_settings(host_features={"chat_app_results": True, "connector_paid_calls": False})
        await self.turn_with("generate_shot", SHOT, "reject", ("mcp__Made_up__generate_shot",))
        self.assertEqual((self.asked, self.sent()), (None, [SHOT]))


if __name__ == "__main__":
    unittest.main()
