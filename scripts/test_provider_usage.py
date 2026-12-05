"""Provider usage and compaction protocol fixtures. No provider CLI or network."""
import asyncio
import io
import json
import re
import os
from pathlib import Path
from types import SimpleNamespace
import sqlite3
import sys
import unittest
from unittest.mock import AsyncMock, patch

from test_data_support import TestDataDirectory

data = TestDataDirectory("kairos-provider-usage-")
os.environ["JARVIS_DATA_DIR"] = data.name
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import httpx

from claude_agent_sdk import AssistantMessage, ResultMessage, StreamEvent, SystemMessage
from core import codex_compaction, compaction_limits, provider_usage, runs, session_usage, token_usage, usage_upgrade
from core import context_results, session_manager_store, tool_registry
from core.session_manager import session_manager
from core.turn_taint import TurnTaint
from core.providers import native_api
from core.brain import Brain
from core.codex_brain import CodexBrain
from core.codex_compaction import compact_thread
from services import chat_service

THREAD = "8f41417f-4cc8-4242-896b-ba8ed8340f48"
CLAUDE_MODEL = "claude-sonnet-5-5"


def usage(inp, out, read, write=0):
    return {"input_tokens": inp, "output_tokens": out, "cached_input_tokens": read,
            "cache_write_input_tokens": write, "total_tokens": inp + out}


def claude_tokens(fresh, read, write, output):
    return {"input_tokens": fresh, "cache_read_input_tokens": read,
            "cache_creation_input_tokens": write, "output_tokens": output}


def claude_model_usage(*requests):
    return {CLAUDE_MODEL: {wire: sum(raw[key] for raw in requests)
                           for wire, key in provider_usage.CLAUDE_MODEL_TOKEN_FIELDS.items()}}


class ProviderUsageTests(unittest.IsolatedAsyncioTestCase):
    def test_claude_recorded_cost_state_counts_hidden_calls_and_seeds_a_resume(self):
        # Standalone A1: the retained transcript's last cost-state and the sum of its assistant entries.
        model_usage = {CLAUDE_MODEL: {"inputTokens": 185_382, "cacheReadInputTokens": 3_066_804,
                                     "cacheCreationInputTokens": 1_557_931, "outputTokens": 88_974}}
        visible = claude_model_usage(claude_tokens(90, 1_637_530, 1_286_009, 16_288))
        trace = Path(data.name) / "claude-cost-state.jsonl"
        trace.write_text(json.dumps({"type": "cost-state", "sessionId": THREAD, "modelUsage": model_usage}) + "\n",
                         encoding="utf-8")
        snapshot = provider_usage.claude_resume_snapshot(trace, THREAD)
        hidden = provider_usage.claude_model_delta(provider_usage.claude_model_snapshot(visible), snapshot)
        self.assertEqual((hidden.prompt_tokens, hidden.uncached_input_tokens, hidden.cache_read_tokens,
                          hidden.cache_write_tokens, hidden.output_tokens),
                         (1_886_488, 185_292, 1_429_274, 271_922, 72_686))
        resumed = claude_model_usage(claude_tokens(185_384, 3_128_804, 1_557_931, 89_074))
        result = ResultMessage("success", 1, 1, False, 1, THREAD, model_usage=resumed)
        brain = Brain(vault_dir=data.name, resume_session_id=THREAD)
        self.assertIsNone(brain._result_model_usage(result), "an unverified resume must not recount history")
        brain._model_usage_snapshot = snapshot
        self.assertEqual(brain._result_model_usage(result).prompt_tokens, 62_002)
        self.assertIsNone(brain._result_model_usage(result), "an unchanged snapshot carries no new spend")

    async def test_claude_compacting_turn_reconciles_usage_and_measures_each_boundary(self):
        # Kairos C's first boundary: 22,523 message tokens and a real request at 60,321.
        # The synthetic SDK envelopes model the observed A1 compaction costs.
        before = claude_tokens(3, 65_000, 1_652, 271)
        first = claude_tokens(2, 20_000, 40_319, 370)
        second = claude_tokens(2, 63_502, 2, 401)
        hidden = claude_tokens(7_000, 53_000, 10_000, 2_700)
        sid = session_manager.create_session("claude compacting turn")["id"]
        brain = Brain(vault_dir=data.name, session_id=sid)
        endpoint = {"id": "claude-test", "kind": "claude_cli", "model": CLAUDE_MODEL}

        async def previous():
            yield AssistantMessage([], CLAUDE_MODEL, message_id="before", usage=before)
            yield ResultMessage("success", 1, 1, False, 1, THREAD, usage=before, model_usage=claude_model_usage(before))

        async def compacting(reported):
            yield SystemMessage("compact_boundary", {"compact_metadata": {
                "trigger": "auto", "pre_tokens": 66_988, "post_tokens": 22_523}})
            yield StreamEvent("first", THREAD, {"type": "message_start", "message": {
                "id": "first", "model": CLAUDE_MODEL, "usage": first}})
            for _ in range(2):
                yield AssistantMessage([], CLAUDE_MODEL, message_id="first", usage=first)
            yield SystemMessage("compact_boundary", {"compact_metadata": {
                "trigger": "auto", "pre_tokens": 67_825, "post_tokens": 23_724}})
            yield AssistantMessage([], CLAUDE_MODEL, message_id="second", usage=second)
            yield ResultMessage("success", 1, 1, False, 2, THREAD, usage=reported,
                                model_usage=claude_model_usage(before, first, second, hidden, hidden))

        for reported_calls in ((first, second), (first, second, hidden, hidden)):
            _ = [event async for event in brain._message_events(previous())]
            reported = {key: sum(raw[key] for raw in reported_calls) for key in first}
            events = [event async for event in brain._message_events(compacting(reported))]
            billed = events[-2].data["usage"]
            self.assertEqual((billed.prompt_tokens, billed.cache_read_tokens, billed.cache_write_tokens, billed.output_tokens),
                             (263_827, 189_502, 60_321, 6_171))
            self.assertEqual(billed.requests, 4)
            self.assertTrue(events[-1].data["usage_complete"])
            self.assertEqual(token_usage.extract_context_tokens(brain.last_usage), 63_506)
            tally = runs.Tally()
            for event in events:
                tally.add(event)
            runs.record(runs.RunContext("chat", session_id=sid, model_kind="claude_cli", model=CLAUDE_MODEL),
                        tally, "finished")
            chat_service._record_turn_telemetry(sid, endpoint, brain, billed)
        rows = session_manager_store.session_runs(sid)
        records = session_usage.compaction_records(rows)
        self.assertCountEqual([(record["tokens_before"], record["tokens_after"]) for record in records],
                              [(66_988, 60_321), (67_825, 63_506)] * 2)
        self.assertEqual(session_usage.totals(rows)["input_tokens"], 2 * 263_827,
                         "the boundary records do not repeat tokens billed in the turn")

    async def test_claude_multi_call_counts_duplicate_blocks_once(self):
        # Report B: 290,210 input across six calls, with a 54,332-token final request.
        request_usage = [
            {"input_tokens": 4, "cache_creation_input_tokens": 30_287, "cache_read_input_tokens": 0, "output_tokens": 349},
            *[{"input_tokens": 2, "cache_creation_input_tokens": 0, "cache_read_input_tokens": 51_395,
               "output_tokens": 400} for _ in range(3)],
            {"input_tokens": 2, "cache_creation_input_tokens": 0, "cache_read_input_tokens": 51_394, "output_tokens": 400},
            {"input_tokens": 2, "cache_creation_input_tokens": 0, "cache_read_input_tokens": 54_330, "output_tokens": 400},
        ]
        expected = {key: sum(raw[key] for raw in request_usage) for key in request_usage[0]}

        async def messages():
            for n, raw in enumerate(request_usage):
                for _ in range(2):
                    yield AssistantMessage([], "claude-sonnet-5-5", message_id=f"msg-{n}", usage=raw)
            yield ResultMessage("success", 1, 1, False, 6, "test-session", usage=expected)

        brain = Brain(vault_dir=data.name)
        events = [event async for event in brain._message_events(messages())]
        billed = events[-2].data["usage"]
        self.assertEqual((billed.prompt_tokens, billed.cache_read_tokens, billed.cache_write_tokens, billed.output_tokens),
                         (290_210, 259_909, 30_287, 2_349))
        self.assertEqual(billed.requests, 6)
        self.assertEqual(token_usage.extract_context_tokens(brain.last_usage), 54_332)
        self.assertTrue(events[-1].data["usage_complete"])

    async def test_summary_only_claude_usage_cannot_supply_context(self):
        async def messages():
            yield ResultMessage("success", 1, 1, False, 1, "test-session", usage={"input_tokens": 54_332})

        brain = Brain(vault_dir=data.name)
        events = [event async for event in brain._message_events(messages())]
        self.assertIsNone(brain.last_usage)
        self.assertFalse(events[-1].data["usage_complete"])

    def test_codex_resumed_one_call_with_cold_or_warm_cache(self):
        for inp, out, read in [(273_996, 210, 0), (272_022, 1_539, 271_232)]:
            per_request = usage(inp, out, read)
            payload = {"thread_id": THREAD, "turn_id": "new-turn", "response_id": "resp_one", "usage": per_request,
                       "turn_token_usage": per_request, "thread_token_usage": usage(15_528_052, 200_000, 12_000_000)}
            frame = {"type": "token_usage_record", "payload": payload}
            records = list(provider_usage.codex_requests([frame, frame], THREAD))
            measured = provider_usage.codex_total(records)
            self.assertEqual((measured.prompt_tokens, measured.total_tokens, measured.cache_read_tokens),
                             (inp, inp + out, read))
            self.assertEqual(measured.requests, 1)
            self.assertIsNone(provider_usage.codex_total(list(provider_usage.codex_requests([frame], "different-thread"))))
            self.assertIsNone(provider_usage.codex_total([{**payload, "turn_token_usage": payload["thread_token_usage"]}]))

    def test_resumed_codex_read_starts_at_the_invocation_boundary(self):
        def row(ident, raw):
            return {"type": "token_usage_record", "payload": {
                "thread_id": THREAD, "turn_id": ident, "response_id": ident, "usage": raw, "turn_token_usage": raw,
                "thread_token_usage": usage(15_528_052, 500_000, 12_000_000)}}

        path = Path(data.name) / "resumed.jsonl"
        first = (json.dumps(row("older", usage(272_022, 1539, 271_232))) + "\n").encode()
        current = row("last", usage(273_996, 210, 0))
        token_count = {"type": "event_msg", "payload": {"type": "token_count", "info": {"model_context_window": 475_000}}}
        path.write_bytes(first + ("\n".join(map(json.dumps, [current, token_count])) + "\n").encode())
        brain = CodexBrain(vault_dir=data.name)
        brain.thread_id = THREAD
        brain._rollout_file = str(path)
        brain._rollout_start = (THREAD, str(path), len(first))
        with patch.object(brain, "_rollout_progress", return_value=(path.stat().st_size, 0)):
            brain._read_turn_usage(fresh=False)
        self.assertEqual(brain.context_window, 475_000)
        self.assertEqual(token_usage.extract_context_tokens(brain.last_usage), 273_996)
        self.assertEqual(brain.last_turn_usage.total_tokens, 274_206)

    def test_unverified_history_never_enters_session_totals(self):
        rows = [{"id": "one", "surface": "chat", "outcome": "finished", "input_tokens": 15_528_052,
                 "usage_status": "unverified"}, {"id": "two", "surface": "chat", "outcome": "finished",
                 "started_at": 3, "input_tokens": 273_996, "cache_read_tokens": 0, "cache_write_tokens": 0,
                 "output_tokens": 210, "total_tokens": 274_206}]
        result = session_usage.summarize({}, rows)
        self.assertEqual(result["unverified_runs"], 1)
        self.assertEqual(result["fresh_input_tokens"], 273_996)
        self.assertEqual(result["last_reply"]["output_tokens"], 210)

    def test_backfill_only_reconciled_historical_rollouts(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        self.addCleanup(conn.close)
        conn.executescript(session_manager_store._SCHEMA)
        session = {"id": "s1", "model_endpoint_id": "codex", "codex_thread_id": THREAD,
                   "context_state": {"used_tokens": 15_528_052, "model": "gpt-6.1-sol"}}
        conn.execute("INSERT INTO sessions (id, doc) VALUES (?, ?)", ("s1", json.dumps(session)))
        before = usage(15_528_052, 200_000, 12_000_000)
        conn.executemany(
            "INSERT INTO runs (id, surface, session_id, endpoint_id, started_at, ended_at, outcome, "
            "input_tokens, output_tokens, total_tokens, cache_read_tokens) VALUES (?, 'chat', 's1', 'codex', ?, ?, 'finished', ?, ?, ?, ?)",
            [(run, start, end, before["input_tokens"], before["output_tokens"], before["total_tokens"], before["cached_input_tokens"])
             for run, start, end in [("known", 100, 120), ("unknown", 10, 20)]],
        )
        one = usage(273_996, 210, 0)
        trace = Path(data.name) / "history.jsonl"
        trace.write_text(json.dumps({"timestamp": "1970-01-01T00:01:50Z", "type": "token_usage_record",
                         "payload": {"thread_id": THREAD, "turn_id": "matched", "response_id": "r1",
                         "usage": one, "turn_token_usage": one, "thread_token_usage": before}}), encoding="utf-8")
        with patch.object(usage_upgrade.model_endpoints, "list_endpoints", return_value=[{"id": "codex", "kind": "codex_cli"}]), \
                patch.object(provider_usage, "find_rollout", return_value=trace):
            usage_upgrade.upgrade(conn)
        rows = {row["id"]: row for row in conn.execute("SELECT * FROM runs")}
        self.assertEqual(rows["known"]["total_tokens"], 274_206)
        self.assertEqual(rows["known"]["usage_status"], "backfilled")
        self.assertIsNone(rows["unknown"]["total_tokens"])
        self.assertEqual(rows["unknown"]["usage_status"], "unverified")
        self.assertEqual(conn.execute("SELECT fresh_tokens FROM verified_usage_history").fetchone()[0], 274_206)
        self.assertEqual(json.loads(conn.execute("SELECT doc FROM sessions").fetchone()[0])["context_state"]["used_tokens"], 273_996)

    def test_codex_snapshot_fallback_only_within_one_thread(self):
        brain = CodexBrain(vault_dir=data.name)
        brain.thread_id = THREAD
        brain._snapshot_fallback({"input_tokens": 1000, "cached_input_tokens": 800, "output_tokens": 50}, True)
        self.assertEqual(brain.last_turn_usage.total_tokens, 1050)
        brain.last_turn_usage = None
        brain._snapshot_fallback({"input_tokens": 3000, "cached_input_tokens": 2500, "output_tokens": 80}, False)
        self.assertEqual((brain.last_turn_usage.prompt_tokens, brain.last_turn_usage.output_tokens), (2000, 30))
        brain.last_turn_usage, brain.thread_id = None, "another-thread"
        brain._snapshot_fallback({"input_tokens": 9000, "cached_input_tokens": 0, "output_tokens": 9}, False)
        self.assertIsNone(brain.last_turn_usage, "a snapshot of another thread is never subtracted")
        self.assertIsNone(brain.last_usage, "a summed figure is never a context reading")

    def test_claude_history_keeps_its_already_correct_turn_totals(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        self.addCleanup(conn.close)
        conn.executescript(session_manager_store._SCHEMA)
        session = {"id": "s1", "model_endpoint_id": "claude", "claude_session_id": THREAD,
                   "context_state": {"used_tokens": 290_210, "model": "claude-opus-5-5"}}
        conn.execute("INSERT INTO sessions (id, doc) VALUES (?, ?)", ("s1", json.dumps(session)))
        conn.execute("INSERT INTO runs (id, surface, session_id, endpoint_id, model, started_at, ended_at, outcome, "
                     "input_tokens, output_tokens, total_tokens, cache_read_tokens, usage_complete) "
                     "VALUES ('r', 'chat', 's1', 'claude', 'claude-opus-5-5', 1, 2, 'finished', 290210, 2349, 292559, 259909, 1)")
        with patch.object(usage_upgrade.model_endpoints, "list_endpoints",
                          return_value=[{"id": "claude", "kind": "claude_cli"}]), \
                patch.object(provider_usage, "find_claude_log", return_value=None):
            usage_upgrade.upgrade(conn)
        row = conn.execute("SELECT * FROM runs").fetchone()
        self.assertEqual((row["total_tokens"], row["usage_complete"], row["usage_status"]), (292_559, 1, None))
        self.assertEqual(conn.execute("SELECT COUNT(*) FROM verified_usage_history").fetchone()[0], 0)
        # The footer's old reading was the whole reply's input, not one request: it is cleared, never kept.
        self.assertIsNone(json.loads(conn.execute("SELECT doc FROM sessions").fetchone()[0])["context_state"])
        # The footer measures a Claude Code chat against the window Claude Code compacts in, not the model's 1M.
        with patch.object(compaction_limits, "override", return_value=None):
            self.assertEqual(usage_upgrade._claude_capacity("claude-opus-5-5")["effective"], 400_000)

    async def test_native_compaction_replays_signed_and_encrypted_payloads(self):
        messages = [{"role": "system", "content": "Stable instructions"}, {"role": "user", "content": "Please remember."}]
        signed = {"type": "compaction", "content": "Remembered", "signature": "sig"}
        encrypted = {"type": "compaction", "encrypted_content": "encrypted"}
        requests = []

        def respond(request):
            requests.append((request, json.loads(request.content)))
            if request.url.host == "api.anthropic.com":
                return httpx.Response(200, json={"stop_reason": "compaction", "content": [signed],
                                               "usage": {"iterations": [{"type": "compaction", "input_tokens": 100,
                                                                         "output_tokens": 10}]}})
            return httpx.Response(200, json={"output": [{"role": "user", "content": "Please remember."}, encrypted],
                                            "usage": {"input_tokens": 100, "output_tokens": 10}})
        tally = []
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            anthropic = await native_api.compact(client, "anthropic", "fixture", "fake", messages, [], tally.append)
            openai = await native_api.compact(client, "openai", "fixture", "fake", messages, [], tally.append)

        body = native_api._anthropic_body("fixture", [messages[0], anthropic["message"], messages[1]], [], None)
        self.assertEqual(body["messages"][0]["content"], [signed])
        self.assertEqual(body["system"][0]["cache_control"], {"type": "ephemeral"})
        self.assertEqual(native_api._anthropic_headers("fake", body)["anthropic-beta"], "compact-2026-09-04")
        self.assertEqual(native_api._responses_input([openai["message"], messages[1]])[1], encrypted)
        self.assertEqual(requests[-1][0].url.path, "/v1/responses/compact")
        self.assertEqual(requests[-1][1]["instructions"], "Stable instructions")
        self.assertEqual(sum(runs.normalize_usage(x).total_tokens for x in tally), 220)

    def test_tool_result_excerpts_retain_chat_scoped_originals(self):
        from PIL import Image

        session_id = session_manager.create_session("tool output")["id"]
        other_id = session_manager.create_session("another chat")["id"]
        ctx = tool_registry.ToolContext(session_id=session_id, turn_taint=TurnTaint())
        other = tool_registry.ToolContext(session_id=other_id, turn_taint=TurnTaint())
        original = "A" * context_results.TEXT_LIMIT + "second page"
        excerpt = context_results.bounded(original, ctx, name="fixture")
        reference = re.search(r"/chat-files/[a-f0-9]+", excerpt)[0]
        self.assertNotIn("second page", excerpt)
        self.assertIn("second page", context_results.read(ctx, reference, context_results.TEXT_LIMIT, None))
        self.assertIn("unavailable", context_results.read(other, reference, 0, None))

        stream = io.BytesIO()
        Image.new("RGB", (1600, 1200), "blue").save(stream, "PNG")
        image = stream.getvalue()
        preview = context_results.bounded(tool_registry.ToolResult("A picture", [image]), ctx, name="fixture")
        reference = re.search(r"/chat-files/[a-f0-9]+", preview.text)[0]
        from core.chat_files import resolve_local
        self.assertEqual(resolve_local(session_id, reference.split("/")[-1]).read_bytes(), image)
        with Image.open(io.BytesIO(preview.images[0])) as resized:
            self.assertEqual(resized.size, (1280, 960))
        # A computer screenshot keeps its 1280x800 pixel grid however busy it is, so clicks land where the model points.
        busy = Image.frombytes("RGB", (1280, 800), os.urandom(1280 * 800 * 3))
        stream = io.BytesIO()
        busy.save(stream, "PNG")
        shot = context_results.bounded(tool_registry.ToolResult("screen", [stream.getvalue()]), ctx, name="computer")
        with Image.open(io.BytesIO(shot.images[0])) as seen:
            self.assertEqual(seen.size, (1280, 800))
        crop = context_results.read(ctx, reference, 0, [1400, 1000, 200, 200])
        with Image.open(io.BytesIO(crop.images[0])) as detail:
            self.assertEqual(detail.size, (200, 200))

    def test_limits(self):
        meta = {"id": "gpt-test", "context_window": 500_000, "auto_compact_token_limit": 400_000}
        with patch.object(compaction_limits, "override", return_value=None), \
                patch.object(compaction_limits.model_catalog, "get_model", side_effect=lambda kind, model:
                             meta if model == meta["id"] and kind == "codex_cli" else
                             {"context_window": 1_000_000} if model == "sonnet" and kind == "claude_cli" else None):
            self.assertEqual(compaction_limits.claude_window("sonnet"), 400_000)
            self.assertEqual(compaction_limits.claude_idle_threshold(400_000), 340_000)
            self.assertEqual(compaction_limits.codex_threshold("gpt-test", 475_000), 400_000)
            self.assertEqual(compaction_limits.codex_idle_threshold("gpt-test", 475_000), 340_000)
            self.assertEqual(compaction_limits.external_threshold("gpt-test", 500_000), 400_000)
            self.assertEqual(compaction_limits.external_threshold("local", 16_384), 13_926)
        with patch.object(compaction_limits.settings, "get_setting", return_value=100_000):
            self.assertEqual(compaction_limits.claude_window("sonnet"), 150_000)
            self.assertEqual(compaction_limits.claude_idle_threshold(150_000), 110_000)
            self.assertEqual(compaction_limits.codex_args(), ["-c", "model_auto_compact_token_limit=100000"])
            self.assertEqual(compaction_limits.external_threshold("gpt-test", 500_000), 100_000)
            self.assertEqual(compaction_limits.external_threshold("local", 16_384), 13_926)
        with patch.object(compaction_limits, "override", return_value=180_000):
            self.assertEqual(compaction_limits.claude_window("sonnet"), 180_000)
            self.assertEqual(compaction_limits.claude_idle_threshold(180_000), 140_000)

    async def test_ahead_result_is_applied_only_to_its_original_branch(self):
        fold = {"prior_through": 0, "compactions": [], "through_index": 2, "key": "original"}
        job = {"task": asyncio.get_running_loop().create_future(), "selection": ("api", None), "leaf": "branch-1"}
        job["task"].set_result({"fold": fold, "summary": "remember this", "endpoint_id": "api"})
        with patch.object(chat_service, "_fold_view", return_value={**fold, "messages": [{"bot_message_id": "branch-1"}]}) as current, \
                patch.object(chat_service, "_fold_key", return_value="original"), \
                patch.object(chat_service.session_manager, "get_session",
                             return_value={"model_endpoint_id": "api"}):
            self.assertEqual(chat_service._ready_fold("chat", job)["summary"], "remember this")
            current.return_value["messages"] = [{"bot_message_id": "branch-2"}]
            self.assertIsNone(chat_service._ready_fold("chat", job))
            failed = asyncio.get_running_loop().create_future()
            failed.set_exception(RuntimeError("Provider failure"))
            self.assertIsNone(chat_service._ready_fold("chat", {**job, "task": failed}))

    async def test_codex_compaction_requires_same_thread_and_completed_item(self):
        async def drive(applied, status):
            events = [
                {"id": 1, "result": {}},
                {"id": 2, "result": {"thread": {"id": THREAD}}},
                {"id": 3, "result": {}},
                {"method": "turn/started", "params": {"threadId": THREAD, "turn": {"id": "compact"}}},
                {"method": "item/completed", "params": {"threadId": THREAD if applied else "other",
                                                        "turnId": "compact", "item": {"type": "contextCompaction"}}},
                {"method": "thread/tokenUsage/updated", "params": {"threadId": THREAD, "turnId": "compact",
                                                                  "tokenUsage": {"last": {"inputTokens": 0, "outputTokens": 0, "totalTokens": 6_100}}}},
                {"method": "turn/completed", "params": {"threadId": THREAD, "turn": {"id": "compact", "status": status}}},
            ]
            reader = asyncio.StreamReader()
            reader.feed_data("\n".join(map(json.dumps, events)).encode() + b"\n")
            reader.feed_eof()
            sent = []

            async def drain():
                pass

            proc = SimpleNamespace(stdin=SimpleNamespace(write=lambda raw: sent.append(json.loads(raw)), drain=drain),
                                   stdout=reader)
            result = await compact_thread(proc, THREAD, data.name)
            self.assertEqual(sent[-1], {"method": "thread/compact/start", "id": 3, "params": {"threadId": THREAD}})
            return result

        self.assertEqual(await drive(True, "completed"), (6_100, "compact"))
        for applied, status in [(False, "completed"), (True, "failed")]:
            with self.assertRaises(RuntimeError):
                await drive(applied, status)


    async def test_claude_idle_compaction_uses_claude_codes_own_compact(self):
        hidden = claude_tokens(7_000, 53_000, 10_000, 2_700)

        class Client:
            def __init__(self):
                self.prompts = []

            async def query(self, text):
                self.prompts.append(text)

            async def receive_response(self):
                yield SystemMessage("compact_boundary", {"compact_metadata": {
                    "trigger": "manual", "pre_tokens": 110_000, "post_tokens": 22_523}})
                yield ResultMessage("success", 1, 1, False, 1, "cli-1",
                                    usage=claude_tokens(0, 0, 0, 0), model_usage=claude_model_usage(hidden))

        sid = session_manager.create_session("idle claude")["id"]
        brain = Brain(vault_dir=data.name, session_id=sid)
        brain._client = Client()
        state = {"used_tokens": 109_999, "capacity_tokens": 150_000, "measurement": "request",
                 "model": "claude-opus-5-5"}
        session_manager.set_context_state(sid, state)
        chat_service._brains[sid] = brain
        self.addCleanup(chat_service._brains.pop, sid, None)
        with patch.object(compaction_limits, "override", return_value=100_000):
            chat_service.prepare_native_compaction(sid)
            self.assertNotIn(sid, chat_service._native_jobs)
            session_manager.set_context_state(sid, {**state, "used_tokens": 110_000})
            chat_service.prepare_native_compaction(sid)
            await chat_service._native_jobs[sid]
        self.assertEqual(brain._client.prompts, ["/compact"])
        self.assertIsNone(session_manager.get_session(sid).get("context_state"), "re-measured on the next reply")
        row = next(r for r in session_manager_store.session_runs(sid) if r.get("compaction"))
        record = json.loads(row["compaction"])
        self.assertEqual((record["by"], record["tokens_before"], record["written_ahead"]), ("Claude Code", 110_000, True))
        self.assertIsNone(record["tokens_after"])
        self.assertEqual((row["input_tokens"], row["output_tokens"]), (70_000, 2_700))

        async def reply():
            yield AssistantMessage([], CLAUDE_MODEL, message_id="first", usage=claude_tokens(1, 60_000, 320, 100))
            yield AssistantMessage([], CLAUDE_MODEL, message_id="last", usage=claude_tokens(1, 65_000, 0, 100))
            yield ResultMessage("success", 1, 1, False, 2, "cli-1")

        _ = [event async for event in brain._message_events(reply())]
        chat_service._record_turn_telemetry(sid, {"id": "claude-test", "kind": "claude_cli"}, brain, brain.last_turn_usage)
        record = json.loads(session_manager_store.get_run(row["id"])["compaction"])
        self.assertEqual(record["tokens_after"], 60_321)
        self.assertEqual(session_manager.get_session(sid)["context_state"]["used_tokens"], 65_001)

    async def test_codex_idle_compacts_below_provider_limit_and_footer_uses_that_limit(self):
        from routes.session_routes import get_session_context, get_session_usage

        sid = session_manager.create_session("idle codex")["id"]
        session_manager.set_model_endpoint(sid, "codex-test")
        session_manager.set_codex_thread_id(sid, THREAD)
        brain = CodexBrain(vault_dir=data.name)
        brain.thread_id = THREAD
        chat_service._brains[sid] = brain
        self.addCleanup(chat_service._brains.pop, sid, None)
        state = {"used_tokens": 84_999, "capacity_tokens": 475_000, "percent": 17.9, "measurement": "request",
                 "model": "gpt-6.1-sol", "capacity_source": "provider_thread"}
        session_manager.set_context_state(sid, state)
        with patch.object(compaction_limits, "override", return_value=100_000), \
                patch.object(codex_compaction, "compact", new=AsyncMock(return_value=(25_400, None))) as compact, \
                patch("routes.session_routes.model_endpoints.get_endpoint", return_value={"id": "codex-test", "kind": "codex_cli"}), \
                patch("services.chat_live.require_session", side_effect=lambda session_id, _user: session_manager.get_session(session_id)):
            chat_service.prepare_native_compaction(sid)
            self.assertNotIn(sid, chat_service._native_jobs)
            session_manager.set_context_state(sid, {**state, "used_tokens": 85_000})
            reading = await get_session_context(sid, "local")
            self.assertEqual((reading["capacity_tokens"], reading["percent"]), (100_000, 85.0))
            details = await get_session_usage(sid, "local")
            # /context also says when the chat compacts itself (R2, 2026-12-05): at Codex's limit, 15k from here.
            when = ("kind", "compact_at_tokens", "reserved_tokens", "until_compact_tokens")
            self.assertEqual([reading[key] for key in when], ["codex_cli", 100_000, 0, 15_000])
            self.assertEqual(details["context"], {key: value for key, value in reading.items() if key != "available" and key not in when})
            self.assertEqual(details["model"]["context_window"], 100_000)
            chat_service.prepare_native_compaction(sid)
            await chat_service._native_jobs[sid]
            compact.assert_awaited_once_with(brain)
            reading = await get_session_context(sid, "local")
        self.assertEqual((reading["used_tokens"], reading["capacity_tokens"], reading["percent"]),
                         (25_400, 100_000, 25.4))
        self.assertEqual(session_manager.get_session(sid)["context_state"]["capacity_tokens"], 475_000)

    async def test_a_new_message_never_waits_for_an_idle_compaction(self):
        sid = session_manager.create_session("busy codex")["id"]
        started, stopped = asyncio.Event(), asyncio.Event()

        async def endless():
            started.set()
            try:
                await asyncio.Event().wait()
            finally:
                stopped.set()
                chat_service._native_jobs.pop(sid, None)
        chat_service._native_jobs[sid] = asyncio.create_task(endless())
        await started.wait()
        async with asyncio.timeout(2):
            async with chat_service.session_operation(sid):
                self.assertTrue(stopped.is_set(), "the compaction is stopped before the message starts")
        self.assertNotIn(sid, chat_service._native_jobs)

    def test_a_deleted_codex_connections_old_counter_stays_out_of_the_totals(self):
        token_usage.write_json_atomic(token_usage.usage_file(), {"gone": {"fresh_tokens": 13_000_000}, "api": {"fresh_tokens": 50}})
        with patch("core.model_endpoints.list_endpoints", return_value=[{"id": "api", "kind": "api"}]),                 patch.object(session_manager_store, "unverified_endpoints", return_value={"gone"}):
            summary = token_usage.get_usage_summary()
        self.assertEqual(summary["gone"]["total_tokens"], 0)
        self.assertTrue(summary["gone"]["has_unverified_history"])
        self.assertEqual(summary["api"]["total_tokens"], 50)

    async def test_a_message_during_claudes_compact_reconnects_instead_of_waiting(self):
        sid = session_manager.create_session("claude mid compact")["id"]
        brain = Brain(vault_dir=data.name, session_id=sid)
        brain._client = object()
        entered, closed = asyncio.Event(), []

        async def slow_compact():
            entered.set()
            await asyncio.Event().wait()

        async def disconnect():
            closed.append(True)
        brain.compact, brain.disconnect = slow_compact, disconnect
        chat_service._brains[sid] = brain
        self.addCleanup(chat_service._brains.pop, sid, None)
        session_manager.set_context_state(sid, {"used_tokens": 390_000, "capacity_tokens": 400_000, "percent": 97.5,
                                                "measurement": "request", "model": "claude-opus-5-5"})
        with patch.object(compaction_limits, "override", return_value=None):
            chat_service.prepare_native_compaction(sid)
        await entered.wait()
        async with asyncio.timeout(2):
            async with chat_service.session_operation(sid):
                pass
        self.assertEqual(closed, [True], "the half-answered connection is closed")
        self.assertNotIn(sid, chat_service._brains, "the message reconnects and resumes the session")
        self.assertFalse([r for r in session_manager_store.session_runs(sid) if r.get("compaction")],
                         "a stopped compaction records nothing")

    def test_a_new_database_never_runs_the_check_over_its_own_codex_runs(self):
        """Review M1: the marker is set when a database starts empty, so a later reconnect never treats the account's
        own correctly measured runs as older history."""
        path = Path(data.name) / "fresh-account.db"
        self.addCleanup(setattr, session_manager_store, "DB_FILE", session_manager_store.DB_FILE)
        session_manager_store.close()
        session_manager_store.DB_FILE = str(path)
        self.addCleanup(session_manager_store.close)
        self.assertFalse(session_manager_store.usage_upgrade_pending())
        conn = session_manager_store.connection()
        self.assertEqual(conn.execute("SELECT value FROM meta WHERE key = ?",
                                      (session_manager_store.USAGE_UPGRADE_MARKER,)).fetchone()[0], "1")
        conn.execute("INSERT INTO runs (id, surface, endpoint_id, model, started_at, ended_at, outcome, cost_source, "
                     "input_tokens, output_tokens, total_tokens) VALUES ('r1', 'chat', 'codex', 'gpt-6.1-sol', 1, 2, "
                     "'finished', 'subscription', 273996, 210, 274206)")
        conn.commit()
        session_manager_store.close()
        with patch.object(usage_upgrade.model_endpoints, "list_endpoints", return_value=[{"id": "codex", "kind": "codex_cli"}]):
            self.assertFalse(usage_upgrade.run_pending())
        row = session_manager_store.connection().execute("SELECT total_tokens, usage_status FROM runs").fetchone()
        self.assertEqual((row[0], row[1]), (274_206, None))

    def test_older_history_is_checked_after_startup_and_never_erased(self):
        """Review S1: a database with older runs is marked pending and checked by the background step, which reads
        each connection's own sign-in home and keeps the recorded numbers when it withholds them."""
        path = Path(data.name) / "older-account.db"
        seed = sqlite3.connect(path)
        seed.executescript(session_manager_store._SCHEMA)
        seed.execute("INSERT INTO meta (key, value) VALUES ('schema_version', '12')")
        seed.execute("INSERT INTO runs (id, surface, endpoint_id, model, started_at, ended_at, outcome, cost_source, "
                     "input_tokens, output_tokens, total_tokens) VALUES ('old', 'chat', 'work-codex', 'gpt-6.1-sol', 1, 2, "
                     "'finished', 'subscription', 15528052, 210, 15528262)")
        seed.commit()
        seed.close()
        self.addCleanup(setattr, session_manager_store, "DB_FILE", session_manager_store.DB_FILE)
        session_manager_store.close()
        session_manager_store.DB_FILE = str(path)
        self.addCleanup(session_manager_store.close)
        self.assertTrue(session_manager_store.usage_upgrade_pending(), "the check waits for the background step")
        self.assertEqual(session_manager_store.connection().execute("SELECT total_tokens FROM runs").fetchone()[0],
                         15_528_262, "nothing changes at connect time")
        endpoint = {"id": "work-codex", "kind": "codex_cli", "cli_sign_in": "work"}
        homes = []
        with patch.object(usage_upgrade.model_endpoints, "list_endpoints", return_value=[endpoint]),                 patch.object(usage_upgrade.cli_env, "account_for_endpoint", return_value="work-home") as who,                 patch.object(usage_upgrade.cli_env, "codex_dir", side_effect=lambda w: homes.append(w) or data.name):
            snap = session_manager_store.usage_upgrade_snapshot()
            snap["sessions"] = {"s": {"model_endpoint_id": "work-codex", "codex_thread_id": THREAD}}
            snap["runs"][0]["session_id"] = "s"
            self.assertTrue(session_manager_store.apply_usage_upgrade(usage_upgrade.plan(snap)))
        who.assert_called_with(endpoint)
        self.assertEqual(homes, ["work-home"], "the trace is looked for in the connection's own sign-in")
        row = dict(session_manager_store.connection().execute("SELECT * FROM runs").fetchone())
        self.assertEqual((row["usage_status"], row["total_tokens"]), ("unverified", None))
        self.assertEqual(json.loads(row["legacy_usage"])["total_tokens"], 15_528_262, "kept, not erased")
        self.assertFalse(session_manager_store.usage_upgrade_pending())
        self.assertFalse(session_manager_store.apply_usage_upgrade({"withheld": set(), "backfills": [], "history": {},
                                                                     "readings": {}}), "applied once")

    async def test_idle_compaction_waits_while_the_kill_switch_is_on(self):
        """Review N4: no Claude, Codex or API background compaction while work is held."""
        sid = session_manager.create_session("held chat")["id"]
        brain = Brain(vault_dir=data.name, session_id=sid)
        brain._client = object()
        chat_service._brains[sid] = brain
        self.addCleanup(chat_service._brains.pop, sid, None)
        session_manager.set_context_state(sid, {"used_tokens": 390_000, "capacity_tokens": 400_000, "percent": 97.5,
                                                "measurement": "request", "model": "claude-opus-5-5"})
        from core import safety_controls
        with patch.object(safety_controls, "halted", return_value="held"), \
                patch.object(compaction_limits, "override", return_value=None), \
                patch.object(chat_service, "_auto_due", side_effect=AssertionError("not even checked")):
            chat_service.prepare_native_compaction(sid)
            chat_service.prepare_compaction_ahead(sid)
        self.assertNotIn(sid, chat_service._native_jobs)
        # A job that was already queued checks again before it calls the provider.
        called = []

        async def compact():
            called.append(True)
            return {}, None
        brain.compact = compact
        with patch.object(compaction_limits, "override", return_value=None):
            chat_service.prepare_native_compaction(sid)
        job = chat_service._native_jobs[sid]
        with patch.object(safety_controls, "halted", return_value="held"):
            await job
        self.assertEqual(called, [])

    async def test_saved_tool_results_stay_out_of_files_and_expire(self):
        """Review N1: originals are the model's, not the person's files; they go with their chat or after 30 days."""
        import time as clock
        sid = session_manager.create_session("tool output kept")["id"]
        ctx = tool_registry.ToolContext(session_id=sid, turn_taint=TurnTaint())
        excerpt = context_results.bounded("B" * context_results.TEXT_LIMIT + "tail", ctx, name="fixture")
        reference = re.search(r"/chat-files/[a-f0-9]+", excerpt)[0]
        from core import chat_files
        self.assertEqual([f for f in chat_files.list_for_session(sid) if f["name"].startswith("Tool result")], [],
                         "not listed in Files")
        self.assertIn("tail", context_results.read(ctx, reference, context_results.TEXT_LIMIT, None))
        path = chat_files.resolve_local(sid, reference.split("/")[-1])
        old = clock.time() - context_results.RETENTION_SECONDS - 60
        session = session_manager.get_session(sid)
        for entry in session["chat_files"]:
            entry["created_at"] = old
        session_manager_store.save_session(session, rebuild_messages_from=session_manager_store.MESSAGES_UNCHANGED)
        self.assertIn("expired", context_results.read(ctx, reference, 0, None))
        os.utime(path, (old, old))
        self.assertGreaterEqual(context_results.sweep(), 1)
        self.assertFalse(path.exists(), "expired after 30 days")
        # Deleting a chat takes its results with it, but never bytes another chat also saved.
        keep_sid = session_manager.create_session("keeps its copy")["id"]
        gone_sid = session_manager.create_session("deleted")["id"]
        same = "C" * (context_results.TEXT_LIMIT + 10)
        for chat in (keep_sid, gone_sid):
            context_results.bounded(same, tool_registry.ToolContext(session_id=chat, turn_taint=TurnTaint()), name="fixture")
        only = context_results.bounded("D" * (context_results.TEXT_LIMIT + 10),
                                       tool_registry.ToolContext(session_id=gone_sid, turn_taint=TurnTaint()), name="fixture")
        shared_path = chat_files.resolve_local(keep_sid, re.search(r"/chat-files/([a-f0-9]+)", context_results.bounded(
            same, tool_registry.ToolContext(session_id=keep_sid, turn_taint=TurnTaint()), name="fixture"))[1])
        only_path = chat_files.resolve_local(gone_sid, re.search(r"/chat-files/([a-f0-9]+)", only)[1])
        for item in (shared_path, only_path):
            os.utime(item, (clock.time() - 3600, clock.time() - 3600))
        session_manager.delete_session(gone_sid)
        self.assertTrue(shared_path.exists(), "another chat still has it")
        self.assertFalse(only_path.exists(), "went with its chat")

    async def test_an_openai_checkpoint_keeps_a_text_summary_for_a_model_switch(self):
        """Review N2: the encrypted checkpoint replays on its own model; a text summary beside it carries the
        context to any other model."""
        sid = session_manager.create_session("openai chat")["id"]
        for index in range(4):
            session_manager.append_message(sid, "user" if index % 2 == 0 else "assistant", f"message {index}")
        endpoint = {"id": "oa", "kind": "api", "model": "gpt-6.1-sol", "base_url": "https://api.openai.com/v1"}
        session = session_manager.get_session(sid)
        session["model_endpoint_id"] = "oa"
        session_manager_store.save_session(session, rebuild_messages_from=session_manager_store.MESSAGES_UNCHANGED)
        from core.external_brain import ExternalBrain
        live = ExternalBrain("https://api.openai.com/v1", "gpt-6.1-sol", "fake", session_id=sid)
        chat_service._brains[sid] = live
        self.addCleanup(chat_service._brains.pop, sid, None)
        selection = ["oa", "gpt-6.1-sol", "https://api.openai.com/v1"]
        native = {"message": {"role": "assistant", "content": "", "_response_items": [{"type": "compaction"}]},
                  "summary": "", "selection": selection}

        async def native_call(*_):
            return native, "r-native"

        async def text_call(*_):
            return "We agreed on the plan.", "r-text"
        fold = {"compactions": [], "to_fold_in": [], "through_index": 2}
        with patch.object(chat_service, "_write_native_summary", side_effect=native_call), \
                patch.object(chat_service, "_write_text_summary", side_effect=text_call):
            summary, run_id = await chat_service._write_summary(sid, endpoint, fold)
        self.assertEqual((summary, run_id, fold["native"]), ("We agreed on the plan.", "r-text", native))
        session_manager.compact_session(sid, 2, summary, native=native)
        same = session_manager.effective_messages(sid, native_model=tuple(selection))
        self.assertEqual(same[0]["native_compaction"], native["message"], "its own model replays the checkpoint")
        other = session_manager.effective_messages(sid, native_model=("an", "claude-opus-5-5", "https://api.anthropic.com"))
        self.assertIn("We agreed on the plan.", other[0]["content"], "another model gets the text summary")
        self.assertNotIn("native_compaction", other[0])
        # If the text summary fails, the checkpoint still serves its own model.
        async def broken(*_):
            raise RuntimeError("summariser down")
        with patch.object(chat_service, "_write_native_summary", side_effect=native_call), \
                patch.object(chat_service, "_write_text_summary", side_effect=broken):
            self.assertEqual(await chat_service._write_summary(sid, endpoint, dict(fold)), ("", "r-native"))

if __name__ == "__main__":
    unittest.main()
