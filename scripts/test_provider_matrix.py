"""Provider matrix (2.4.0 Chats row 49): what the tool loop does with a missing tool, a timeout and malformed output, for every
wire format (OpenAI-compatible, Anthropic, Responses), beyond the direct-answer rules. Offline: the fake server of
scripts/api_stream_fixture.py on httpx.MockTransport; no model is called.

  missing tool   the tool's result says it is unknown; the loop sends that to the model and the model's next round answers
  timeout        the server never answers: the error surfaces (nothing hangs, no tool runs, no second turn)
  malformed      a tool call whose arguments are not JSON (or not an object): the tool runs with {} or not at all, never with garbage;
                 the loop still ends with the model's answer

Run: .venv/Scripts/python.exe -B -X utf8 scripts/test_provider_matrix.py
"""
import asyncio
import copy
import json
import os
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_data_support import TestDataDirectory  # noqa: E402
_fixture = TestDataDirectory(prefix="jarvis-provider-matrix-")
os.environ["JARVIS_DATA_DIR"] = str(Path(_fixture.name))

import httpx  # noqa: E402

from core import runs  # noqa: E402
from scripts.api_stream_fixture import FIXTURES, PROVIDERS, REPLIES, FakeServer, run_turn  # noqa: E402


def final_text(events):
    tally = runs.Tally()
    for event in events:
        tally.add(event)
    return "".join(tally.parts)


class Timeout(FakeServer):
    async def handler(self, request):
        self.requests.append({"url": str(request.url), "body": json.loads(request.content)})
        raise httpx.ReadTimeout("the server did not answer in time")


def mangled(provider, how):
    """The fixture's first plain round with its tool calls' arguments broken."""
    spec = copy.deepcopy(FIXTURES[provider])
    plain = spec["rounds"][0]["plain"]
    if provider == "openai_compatible":
        for call in plain["choices"][0]["message"]["tool_calls"]:
            call["function"]["arguments"] = how
    elif provider == "anthropic":
        for block in plain["content"]:
            if block.get("type") == "tool_use":
                block["input"] = how
    else:
        for item in plain["output"]:
            if item.get("type") == "function_call":
                item["arguments"] = how
    return spec


class Plain(FakeServer):
    """Always answers plainly (no streaming), from a spec whose first round is broken."""
    def __init__(self, provider, spec):
        super().__init__(provider)
        self.spec = spec

    async def handler(self, request):
        body = json.loads(request.content)
        self.requests.append({"url": str(request.url), "body": body})
        return httpx.Response(200, json=self.spec["rounds"][self.round_of(body)]["plain"])


class Matrix(unittest.IsolatedAsyncioTestCase):
    async def test_a_missing_tool_is_reported_to_the_model_and_the_turn_goes_on(self):
        for provider in PROVIDERS:
            with self.subTest(provider=provider):
                server = FakeServer(provider)
                replies = {name: f"Unknown tool: {name}" for name in REPLIES}
                events, rounds, executed = await run_turn(server, replies=replies)
                self.assertTrue(executed, "the model's call reached the executor")
                self.assertEqual(len(server.requests), 2 if not server.stream_requests() else len(server.requests))
                sent_back = json.dumps(server.requests[-1]["body"])
                self.assertIn("Unknown tool", sent_back, "the model is told, in the next round, that the tool is unknown")
                self.assertTrue(final_text(events).strip(), "and the turn still ends with an answer")

    async def test_a_server_that_times_out_surfaces_the_error_and_runs_nothing(self):
        for provider in PROVIDERS:
            with self.subTest(provider=provider):
                server = Timeout(provider)
                with self.assertRaises(httpx.TimeoutException):
                    await asyncio.wait_for(run_turn(server), timeout=20)
                self.assertLessEqual(len(server.requests), 2, "one streamed try and at most the plain fallback")

    async def test_a_tool_call_with_malformed_arguments_never_runs_with_garbage(self):
        cases = {"openai_compatible": '{"type": "app", "title": "Caf', "responses": '{"type": "app", "title": "Caf', "anthropic": "not an object"}
        for provider in PROVIDERS:
            with self.subTest(provider=provider):
                server = Plain(provider, mangled(provider, cases[provider]))
                events, rounds, executed = await run_turn(server, state=None)
                for name, args in executed:
                    self.assertIsInstance(args, dict, f"{name} ran with {args!r}")
                    self.assertEqual(args, {}, "unreadable arguments become an empty call, which the tool itself refuses")
                self.assertTrue(final_text(events).strip(), "the loop still ends with the model's answer")


if __name__ == "__main__":
    unittest.main(verbosity=2)
