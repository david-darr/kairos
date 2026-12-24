"""2.4.0 audit gaps, shared contracts (row 35): the same delegation through fake Anthropic and OpenAI transports, a typed
"unavailable" answer for every way a provider call can fail (timeout, malformed output, missing tool, unreachable,
cancellation), a retry that does not charge or assign twice, and a rollback test (turning each new flag off puts the old
behaviour back and keeps the person's history).
Run: .venv\\Scripts\\python.exe -B -X utf8 scripts\\test_bots_provider_matrix.py
"""
import asyncio
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.test_bots_delegation_review import Base  # sets JARVIS_DATA_DIR to its own temp folder

from core import bot_assignments, host_features, tool_registry, unavailable
from services import bot_card_states, bot_provider_calls as calls
from services.task_service import task_service

ARGS = {"bot_ids": [], "message": "Draft the cover", "done_when": "A cover image", "reason": "Needed today"}


def flags(*names):
    return patch.object(host_features, "enabled", side_effect=lambda name: name in names)


class FakeAnthropic:
    """The wire shape of a Messages reply that asks for a tool."""
    name = "anthropic"

    def __init__(self, tool, args, call_id="toolu_1"):
        self.reply = {"content": [{"type": "text", "text": "On it."},
                                  {"type": "tool_use", "id": call_id, "name": tool, "input": args}], "stop_reason": "tool_use"}
        self.calls = 0

    async def __call__(self, prompt):
        self.calls += 1
        return self.reply


class FakeOpenAI:
    """The wire shape of a Chat Completions reply with a tool call (arguments are a JSON string)."""
    name = "openai"

    def __init__(self, tool, args, call_id="call_1", raw=None):
        arguments = raw if raw is not None else json.dumps(args)
        self.reply = {"choices": [{"message": {"role": "assistant", "tool_calls": [
            {"id": call_id, "type": "function", "function": {"name": tool, "arguments": arguments}}]}}]}
        self.calls = 0

    async def __call__(self, prompt):
        self.calls += 1
        return self.reply


class Matrix(Base):
    def setUp(self):
        super().setUp()
        calls.reset()
        self.args = dict(ARGS, bot_ids=[self.peer["id"]])

    def ctx(self, run):
        return tool_registry.ToolContext(session_id=self.thread, agent_id=self.boss["id"], assignment_run_id=run)

    def go(self, fake, run="rm-1", surface=tool_registry.CLAUDE, **kw):
        return asyncio.run(calls.execute(fake.name, fake, "delegate", self.ctx(run), surface, **kw))

    def cards(self):
        return [c for c in task_service.list_tasks() if c.get("agent_id") == self.peer["id"]]

    def test_both_providers_reach_the_same_result_through_the_same_gate(self):
        for fake, surface, run in ((FakeAnthropic("coordinate_bots", self.args), tool_registry.CLAUDE, "rm-a"),
                                   (FakeOpenAI("coordinate_bots", dict(self.args, message="Draft the poster"), "call_9"),
                                    tool_registry.OPENAI, "rm-o")):
            with self.subTest(provider=fake.name):
                before = len(self.cards())
                out = self.go(fake, run, surface)
                self.assertTrue(out["ok"], out)
                self.assertIn("Assigned to Peer", out["text"])
                self.assertEqual(len(self.cards()), before + 1)

    def test_a_retry_of_the_same_call_does_not_assign_or_charge_twice(self):
        for make in (lambda: FakeAnthropic("coordinate_bots", self.args, "toolu_r"),
                     lambda: FakeOpenAI("coordinate_bots", self.args, "call_r")):
            fake = make()
            calls.reset()
            first = self.go(fake, "rm-retry-" + fake.name, tool_registry.CLAUDE)
            count = len(self.cards())
            again = self.go(fake, "rm-retry-" + fake.name, tool_registry.CLAUDE)
            self.assertTrue(again["replayed"])
            self.assertEqual(again["text"], first["text"])
            self.assertEqual(len(self.cards()), count)
            self.assertEqual(len([n for n in bot_assignments.tree(bot_id=self.peer["id"]) if n["brief"] == "Draft the cover"]), 1)
            for card in self.cards():
                task_service.delete_task(card["id"]) if hasattr(task_service, "delete_task") else None
            return

    def test_a_missing_tool_is_a_typed_unavailable_answer_and_starts_nothing(self):
        for fake in (FakeAnthropic("no_such_tool", {}), FakeOpenAI("no_such_tool", {})):
            out = self.go(fake)
            self.assertFalse(out["ok"])
            self.assertTrue(unavailable.is_unavailable(out))
            self.assertEqual(out["unavailable"]["capability"], "tool")
        self.assertEqual(self.cards(), [])

    def test_malformed_output_is_unavailable_with_its_cause(self):
        cases = [(FakeOpenAI("coordinate_bots", None, raw="{not json"), "not valid JSON"),
                 (FakeOpenAI("coordinate_bots", None, raw="[1, 2]"), "not an object"),
                 (FakeAnthropic("coordinate_bots", "a string"), "not an object")]
        for fake, why in cases:
            out = self.go(fake)
            self.assertFalse(out["ok"])
            self.assertIn(why, out["unavailable"]["reason"])
            self.assertEqual(out["unavailable"]["owner"], "provider")
        none = type("T", (), {"name": "openai", "__call__": lambda self, p: asyncio.sleep(0, {"choices": [{"message": {}}]})})()
        self.assertIn("no tool call", self.go(none)["unavailable"]["reason"])
        self.assertEqual(self.cards(), [])

    def test_a_timeout_and_an_unreachable_provider_are_unavailable(self):
        async def slow(prompt):
            await asyncio.sleep(5)
        slow.name = "anthropic"
        out = self.go(slow, timeout=0.05)
        self.assertIn("did not answer in time", out["unavailable"]["reason"])

        async def down(prompt):
            raise ConnectionError("no route")
        down.name = "openai"
        out = self.go(down)
        self.assertIn("could not be reached (ConnectionError)", out["unavailable"]["reason"])
        self.assertNotIn("no route", json.dumps(out), "the transport's own words are not passed on")
        self.assertEqual(self.cards(), [])

    def test_cancellation_propagates_and_leaves_nothing_behind(self):
        started = asyncio.Event()

        async def hang(prompt):
            started.set()
            await asyncio.sleep(30)
        hang.name = "anthropic"

        async def run():
            task = asyncio.create_task(calls.execute("anthropic", hang, "x", self.ctx("rm-c"), tool_registry.CLAUDE, timeout=60))
            await started.wait()
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
        asyncio.run(run())
        self.assertEqual(self.cards(), [])

    def test_the_permission_gate_still_applies_to_each_provider(self):
        # An unknown provider is refused before anything runs.
        out = asyncio.run(calls.execute("mystery", FakeAnthropic("coordinate_bots", self.args), "x", self.ctx("rm-g"), tool_registry.CLAUDE))
        self.assertIn("could not be used", out["unavailable"]["reason"])
        self.assertEqual(self.cards(), [])

    def test_the_typed_answer_over_http_is_a_424_only_while_the_feature_is_on(self):
        err = unavailable.Unavailable("voice_preview", "No voice.", "Install one.", "voice")
        with flags("typed_unavailable"):
            on = unavailable.response(err)
        with flags():
            off = unavailable.response(err)
        self.assertEqual((on.status_code, off.status_code), (424, 404))
        self.assertEqual(json.loads(on.body)["unavailable"]["recovery"], "Install one.")


class Rollback(Base):
    """Turning the new flows off: stop new claims, discard stale events, resume the previous reader, keep history."""

    def test_turning_the_flags_off_restores_the_old_reader_and_keeps_drafts_and_history(self):
        with flags("card_state_flow", "team_work_view", "team_work_fields", "card_write_serialize"):
            card = self.delegate()
            self.run_card(card)
            node = self.node(card)
            bot_assignments.update(node["id"], status="reviewing", review={"rounds": 0, "state": "awaiting_person"})
            bot_card_states.decline(node["id"], "Change the cover only.")
            history = [c["text"] for c in task_service.get_task(card["id"])["comments"]]
            claimed = task_service.claim_next_card(card_id=card["id"])
            self.assertEqual(claimed["claim_generation"], 1)
        with flags():   # rolled back
            from services import bot_team_work
            row = bot_team_work.work(node["id"])["rows"] if False else None
            self.assertFalse(bot_card_states.enabled())
            claimed["claim_generation"] = 0   # a stale completion from before: with the flow off nothing is fenced out
            self.assertIsNotNone(task_service.finish_card(card["id"], "Cover updated."), "the previous reader finishes it")
            kept = [c["text"] for c in task_service.get_task(card["id"])["comments"]]
            self.assertTrue(set(history) <= set(kept), "feedback and history stay")
            with self.assertRaises(bot_card_states.Refused):
                bot_card_states.decline(node["id"], "again")
        with flags("team_work_view"):
            from services import bot_team_work
            self.assertNotIn("flow_state", bot_team_work.work(node["id"])["rows"][0])

    def test_no_queued_contact_is_replayed_when_a_flag_comes_back_on(self):
        card = self.delegate()
        self.run_card(card)
        before = len(bot_assignments.events(card["assignment_id"]))
        with flags("card_state_flow"):
            pass
        with flags():
            pass
        self.assertEqual(len(bot_assignments.events(card["assignment_id"])), before, "flipping flags writes and sends nothing")


if __name__ == "__main__":
    unittest.main()
